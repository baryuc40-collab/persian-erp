import type { Context, Next } from '@nocobase/actions';
import { Finding, lintModel, parseModel, PROCESS_ID } from './lint';
import { MAX_MODEL_BYTES } from './models';
import type { PluginBpmServer } from './plugin';
import { PROCESSES_COLLECTION } from './registry';
import { SERVICE_TASK_TRIGGER } from './service-task-trigger';

export const DESIGNS_COLLECTION = 'bpmDesigns';
/** The ACL snippet «Deploy processes»: the only way to send a model to the engine (STORY-103). */
export const DEPLOY_SNIPPET = 'pm.bpm.deploy';
// Kept by the plugin: a draft is saved with its file, and deployed only by «Deploy a new version».
const KEPT_FIELDS = ['processId', 'status', 'version', 'deploymentId', 'deployedAt', 'deployedById', 'deployedBy'];

type Row = { get(name: string): any };

/** A finding as the designer shows it, with its message in the user's language. */
export type TranslatedFinding = Omit<Finding, 'values'>;

/**
 * The process designer of STORY-103 on the server: drafts of BPMN models in bpmDesigns, «Check the model» with
 * bpmnlint and the plugin's rules, and «Deploy a new version» for users with the snippet pm.bpm.deploy.
 */
export class BpmDesigner {
  constructor(private bpm: PluginBpmServer) {}

  private get designs() {
    return this.bpm.db.getRepository(DESIGNS_COLLECTION);
  }

  /** The types of the enabled «BPMN service task» workflows; null without the workflow plugin. */
  async serviceTaskTypes(): Promise<string[] | null> {
    if (!this.bpm.app.pm.get('workflow')) return null;
    const rows = await this.bpm.db.getRepository('workflows').find({
      filter: { type: SERVICE_TASK_TRIGGER, enabled: true, current: true },
    });
    return [
      ...new Set(
        rows.map((row: Row) => String((row.get('config') as { topic?: string })?.topic || '').trim()).filter(Boolean),
      ),
    ];
  }

  /** The findings of a model with their messages translated for the request. */
  async lint(ctx: Context, xml: string): Promise<TranslatedFinding[]> {
    const findings = await lintModel(xml, { serviceTaskTypes: await this.serviceTaskTypes() });
    return findings.map(({ values, ...finding }) => ({
      ...finding,
      message: this.bpm.tr(ctx, finding.message, values || {}),
    }));
  }

  /**
   * A draft is a BPMN file with one process and its diagram; the process ID comes from the file and is the model's
   * key, once. The status and the deployment are the plugin's: a changed file makes the model a draft again.
   */
  async checkModel(ctx: Context) {
    const values = { ...(ctx.action.params.values || {}) } as Record<string, unknown>;
    const current: Row | null =
      ctx.action.actionName === 'update' && ctx.action.params.filterByTk
        ? await this.designs.findOne({ filterByTk: ctx.action.params.filterByTk })
        : null;
    for (const name of KEPT_FIELDS) delete values[name];
    if (values.xml !== undefined || !current) {
      const xml = typeof values.xml === 'string' ? values.xml : '';
      if (!xml.trim()) ctx.throw(400, this.bpm.tr(ctx, 'The model has no BPMN file'));
      if (Buffer.byteLength(xml) > MAX_MODEL_BYTES) ctx.throw(400, this.bpm.tr(ctx, 'The BPMN file is too large'));
      const parsed = await parseModel(xml);
      if (!parsed) ctx.throw(400, this.bpm.tr(ctx, 'This is not a BPMN or form file'));
      if (parsed.processes.length !== 1) ctx.throw(400, this.bpm.tr(ctx, 'A model must have exactly one process'));
      const [{ id: processId, name }] = parsed.processes;
      if (!PROCESS_ID.test(processId)) {
        ctx.throw(
          400,
          this.bpm.tr(
            ctx,
            'The process ID may only have English letters, digits, _ and -, and must start with a letter',
          ),
        );
      }
      if (!parsed.hasDiagram) ctx.throw(400, this.bpm.tr(ctx, 'The model has no diagram (BPMN DI)'));
      if (current?.get('deployedAt') && current.get('processId') !== processId) {
        ctx.throw(400, this.bpm.tr(ctx, 'The process ID of a deployed model cannot change'));
      }
      const twin: Row | null = await this.designs.findOne({ filter: { processId } });
      if (twin && String(twin.get('id')) !== String(current?.get('id'))) {
        ctx.throw(400, this.bpm.tr(ctx, 'There is a model of the process {{id}} already', { id: processId }));
      }
      values.processId = processId;
      if (!current || current.get('xml') !== xml) values.status = 'draft';
      if (typeof values.title !== 'string' || !values.title.trim()) {
        values.title = (current?.get('title') as string) || name || processId;
      }
    }
    if (typeof values.title === 'string') values.title = values.title.trim();
    ctx.action.params.values = values;
  }

  /** «Check the model»: values {xml} of the editor, or the saved draft by filterByTk. */
  async validateAction(ctx: Context, next: Next) {
    const { values, filterByTk } = ctx.action.params;
    let xml = typeof values?.xml === 'string' ? values.xml : null;
    if (xml === null && filterByTk !== undefined) {
      const row: Row | null = await this.designs.findOne({ filterByTk });
      if (!row) ctx.throw(404);
      xml = row.get('xml') as string;
    }
    if (!xml) ctx.throw(400, this.bpm.tr(ctx, 'The model has no BPMN file'));
    if (Buffer.byteLength(xml) > MAX_MODEL_BYTES) ctx.throw(400, this.bpm.tr(ctx, 'The BPMN file is too large'));
    const findings = await this.lint(ctx, xml);
    ctx.body = { findings, errors: findings.filter((finding) => finding.category === 'error').length };
    await next();
  }

  /**
   * «Deploy a new version» of the saved draft: checked again here, then sent as `<processId>.bpmn` with
   * POST /v2/deployments, logged in bpmEvents with the user, and the process put in the process list.
   */
  async deployAction(ctx: Context, next: Next) {
    const row: Row | null = await this.designs.findOne({ filterByTk: ctx.action.params.filterByTk });
    if (!row) ctx.throw(404);
    const xml = row.get('xml') as string;
    const processId = row.get('processId') as string;
    const findings = await this.lint(ctx, xml);
    const errors = findings.filter((finding) => finding.category === 'error');
    if (errors.length) {
      ctx.throw(
        400,
        this.bpm.tr(ctx, 'The model has {{count}} errors; fix them before deploying it', { count: errors.length }),
      );
    }
    const file = `${processId}.bpmn`;
    const deployment = await this.bpm.withEngine(
      ctx,
      'deploy',
      (engine) => engine.deploy(processId, [{ name: file, content: xml }]),
      { processKey: processId, detail: { file, modelId: row.get('id') } },
      {
        after: (result) => ({
          detail: {
            deploymentId: result.id,
            processes: result.processes.map((process) => `${process.key}:${process.version}`),
          },
        }),
      },
    );
    // Kept with the files of every deployment, so an ERP module can carry the process (STORY-106).
    await this.bpm.models.record([{ name: file, content: xml }], deployment);
    const definition = deployment.processes.find((process) => process.key === processId);
    await this.designs.update({
      filterByTk: row.get('id'),
      values: {
        status: 'deployed',
        version: definition?.version ?? row.get('version') ?? null,
        deploymentId: deployment.id,
        deployedAt: new Date(),
        deployedById: ctx.state.currentUser?.id ?? null,
      },
      hooks: false,
    });
    await this.register(processId, row.get('title') as string);
    await this.recordDeadlines(processId, xml);
    ctx.body = await this.designs.findOne({ filterByTk: row.get('id'), appends: ['deployedBy'] });
    await next();
  }

  /**
   * The deadlines of the steps that the properties panel wrote in the model (STORY-104) go in bpmProcesses.deadlines,
   * where the working calendar counts them (STORY-102). A model with none leaves the deadlines set through the API.
   */
  private async recordDeadlines(key: string, xml: string) {
    const deadlines = (await parseModel(xml))?.deadlines || {};
    if (!Object.keys(deadlines).length) return;
    await this.bpm.db
      .getRepository(PROCESSES_COLLECTION)
      .update({ filter: { builder: 'camunda', key }, values: { deadlines } });
  }

  /** A deployed model is a process of the organisation: it goes in bpmProcesses once (STORY-095). */
  private async register(key: string, title: string) {
    const processes = this.bpm.db.getRepository(PROCESSES_COLLECTION);
    if (await processes.findOne({ filter: { builder: 'camunda', key } })) return;
    await processes.create({ values: { builder: 'camunda', key, title: title || key } });
  }
}
