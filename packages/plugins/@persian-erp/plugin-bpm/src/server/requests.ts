// Processes in the menus of their users (STORY-100): the cards of «Start a process» for the processes a user's roles
// may start, the start itself (a NocoBase record, then the BPMN process for its business key or the NocoBase workflow
// with the event of that action), «My requests» with the steps of each request, and the «Process status» block of a
// record. Open to every signed-in user; each action checks the user's roles and returns only what they may see.

import type { Context, Next } from '@nocobase/actions';
import { BpmEngineError } from './engine';
import type { PluginBpmServer } from './plugin';
import { HistoryStep, INSTANCES_COLLECTION, OPEN_STATUSES, PROCESSES_COLLECTION } from './registry';

export const REQUESTS_RESOURCE = 'bpmRequests';

const ASSOCIATIONS = ['belongsTo', 'hasOne', 'hasMany', 'belongsToMany', 'belongsToArray'];
// What NocoBase fills in itself, and what a start form never asks for.
const SYSTEM_INTERFACES = ['id', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'sort', 'password', 'snowflakeId'];
// The workflow events that run with the record of an action, which a start triggers itself (STORY-100). A collection
// event runs on its own when the start makes the record.
const ACTION_TRIGGERS = ['action', 'custom-action'];
// The human steps of a NocoBase workflow that the stepper shows before the request gets to them.
const HUMAN_NODES = ['manual', 'approval'];
const MAX_REQUESTS = 200;

type Row = { get(name: string): any; toJSON(): any };

export interface StartField {
  name: string;
  title: string | null;
  interface: string;
  required: boolean;
  /** The choices of a select field. */
  options: { value: string | number | boolean; label: string }[] | null;
}

export interface StartCard {
  id: number;
  title: string;
  description: string | null;
  category: string | null;
  builder: string;
  key: string;
  collection: string | null;
  collectionTitle: string | null;
  fields: StartField[];
}

export interface StepView {
  id: string;
  name: string | null;
  /** done: it went through it; current: it waits there; next: a step of the model it has not got to yet. */
  state: 'done' | 'current' | 'next';
  startedAt: string | null;
  endedAt: string | null;
}

export interface RequestView {
  id: number;
  builder: string;
  processId: number | null;
  processTitle: string | null;
  processKey: string;
  status: string;
  businessKey: string | null;
  record: { collection: string; collectionTitle: string | null; id: string; title: string | null } | null;
  currentStep: string | null;
  assignee: { id: number; nickname: string | null } | null;
  /** The roles that may take the open task, by title. */
  candidateGroups: string[];
  /** The task waits for the requester: assigned to them, or sent back to one of their roles. */
  withMe: boolean;
  waitingSince: string | null;
  dueAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  steps: StepView[];
  /** The page of its diagram, when there is one. */
  diagramUrl: string | null;
}

const isoOrNull = (value: unknown) => (value ? new Date(value as string).toISOString() : null);

/** The collection name of a workflow's collection, which may carry its data source: `main:posts`. */
const mainCollection = (name: unknown) => {
  if (typeof name !== 'string' || !name) return null;
  const [source, collection] = name.includes(':') ? name.split(':') : ['main', name];
  return source === 'main' ? collection : null;
};

export class BpmRequests {
  constructor(private bpm: PluginBpmServer) {}

  get actions() {
    return {
      catalog: (ctx: Context, next: Next) => this.catalog(ctx, next),
      start: (ctx: Context, next: Next) => this.start(ctx, next),
      mine: (ctx: Context, next: Next) => this.mine(ctx, next),
      status: (ctx: Context, next: Next) => this.status(ctx, next),
    };
  }

  private get db() {
    return this.bpm.db;
  }

  private roles(ctx: Context): string[] {
    return Array.isArray(ctx.state.currentRoles) ? ctx.state.currentRoles : [ctx.state.currentRole].filter(Boolean);
  }

  private userId(ctx: Context) {
    const id = ctx.state.currentUser?.id;
    return id === undefined || id === null ? null : id;
  }

  /** A process may be started by the roles it names; root starts any. */
  canStart(ctx: Context, process: Row) {
    const roles = this.roles(ctx);
    if (roles.includes('root')) return true;
    return ((process.get('startRoles') as Row[]) || []).some((role) => roles.includes(role.get('name')));
  }

  /** The current version of a NocoBase workflow, by the key all its versions share. */
  private async workflowOf(key: string) {
    const [workflow] = await this.db
      .getRepository('workflows')
      .find({ filter: { key }, sort: ['-current', '-enabled', '-id'], limit: 1 });
    return (workflow as Row) || null;
  }

  /** The collection a start writes its record to: the process's, else its workflow's own. */
  async collectionOf(process: Row) {
    if (process.get('collection')) return process.get('collection') as string;
    if (process.get('builder') !== 'nocobase') return null;
    const workflow = await this.workflowOf(process.get('key'));
    return mainCollection(workflow?.get('config')?.collection);
  }

  private collectionTitle(name: string) {
    return (this.db.getCollection(name)?.options.title as string) || null;
  }

  /** The fields a start form asks for: the collection's own fields with an interface, without what NocoBase fills. */
  fieldsOf(name: string): StartField[] {
    const collection = this.db.getCollection(name);
    if (!collection) return [];
    const fields: StartField[] = [];
    for (const field of collection.fields.values()) {
      const options = field.options as Record<string, any>;
      if (!options.interface || options.hidden || SYSTEM_INTERFACES.includes(options.interface)) continue;
      if (ASSOCIATIONS.includes(field.type) || options.primaryKey || options.autoIncrement) continue;
      const uiSchema = options.uiSchema || {};
      fields.push({
        name: field.name,
        title: uiSchema.title ?? null,
        interface: options.interface,
        required: !!uiSchema.required || options.allowNull === false,
        options: Array.isArray(uiSchema.enum)
          ? uiSchema.enum.map((item: any) =>
              typeof item === 'object' ? { value: item.value, label: String(item.label ?? item.value) } : item,
            )
          : null,
      });
    }
    return fields;
  }

  private async processes(filter: Record<string, unknown> = {}) {
    return (await this.db.getRepository(PROCESSES_COLLECTION).find({
      filter: { enabled: true, ...filter },
      appends: ['startRoles'],
      sort: ['category', 'title', 'id'],
    })) as Row[];
  }

  /** The cards of «Start a process»: the processes the user may start; `processId` keeps one of them. */
  async catalog(ctx: Context, next: Next) {
    const { processId } = ctx.action.params;
    const rows = await this.processes(processId ? { id: processId } : {});
    const cards: StartCard[] = [];
    for (const process of rows.filter((row) => this.canStart(ctx, row))) {
      const collection = await this.collectionOf(process);
      cards.push({
        id: process.get('id'),
        title: process.get('title'),
        description: process.get('description') ?? null,
        category: process.get('category') ?? null,
        builder: process.get('builder'),
        key: process.get('key'),
        collection,
        collectionTitle: collection ? this.collectionTitle(collection) : null,
        fields: collection ? this.fieldsOf(collection) : [],
      });
    }
    ctx.body = cards;
    await next();
  }

  /**
   * Starts the process of filterByTk with the values of its form: makes the record as the user, then starts the BPMN
   * process for `<collection>:<id>`, or runs the NocoBase workflow with the event of that action. A user whose roles
   * may not start the process gets a 403 and nothing is made.
   */
  async start(ctx: Context, next: Next) {
    const { filterByTk } = ctx.action.params;
    const [process] = filterByTk ? await this.processes({ id: filterByTk }) : [];
    if (!process) ctx.throw(404, this.bpm.tr(ctx, 'There is no such process to start'));
    if (!this.canStart(ctx, process)) ctx.throw(403, this.bpm.tr(ctx, 'You may not start this process'));
    const collection = await this.collectionOf(process);
    if (!collection || !this.db.getCollection(collection)) {
      ctx.throw(400, this.bpm.tr(ctx, 'This process has no collection for its start form'));
    }
    // Only the fields of the form are written; anything else in the request is dropped.
    const given = (ctx.action.params.values || {}) as Record<string, unknown>;
    const values = Object.fromEntries(
      this.fieldsOf(collection)
        .filter((field) => given[field.name] !== undefined)
        .map((field) => [field.name, given[field.name]]),
    );
    const repository = this.db.getRepository(collection);
    const record = (await repository.create({ values, context: ctx })) as Row;
    const primaryKey = (this.db.getCollection(collection).filterTargetKey as string) || 'id';
    const recordId = record.get(primaryKey);
    const businessKey = `${collection}:${recordId}`;
    const result: Record<string, unknown> = {
      builder: process.get('builder'),
      record: { collection, id: recordId },
      businessKey,
    };
    if (process.get('builder') === 'camunda') {
      Object.assign(result, await this.startEngine(ctx, process.get('key'), businessKey));
    } else {
      Object.assign(result, await this.runWorkflow(ctx, process.get('key'), record, collection));
    }
    ctx.body = result;
    await next();
  }

  /**
   * The BPMN process for the business key, as the node «Start a BPMN process» starts it: at once, or through the
   * outbox when the engine is away (STORY-094). The record stays when the engine refuses the start; the outbox keeps
   * the start to be sent again from the monitoring page.
   */
  private async startEngine(ctx: Context, processKey: string, businessKey: string) {
    const userId = this.userId(ctx);
    const item = { kind: 'start' as const, processKey, businessKey, variables: {} };
    return this.bpm.events.trace(async (correlationId) => {
      ctx.set('X-Correlation-Id', correlationId);
      const sent = await this.bpm.outbox.attempt(item, { userId });
      if (sent.ok) return { instanceId: (sent.result.instanceId as string) ?? null, queued: false };
      if (!(sent.error instanceof BpmEngineError)) throw sent.error;
      await this.bpm.outbox.enqueue(item, {
        status: sent.retry ? 'pending' : 'failed',
        attempts: 1,
        lastError: sent.message,
        userId,
        correlationId,
      });
      return sent.retry
        ? { instanceId: null, queued: true }
        : { instanceId: null, queued: false, error: this.bpm.tr(ctx, sent.message) };
    });
  }

  /**
   * The NocoBase workflow of the process with the event of this action: an «after action» or «custom action» event
   * gets the new record and the user, as a button bound to it would give them. A collection event has run already,
   * when the record was made.
   */
  private async runWorkflow(ctx: Context, key: string, record: Row, collection: string) {
    const workflow = await this.workflowOf(key);
    if (!workflow?.get('enabled') || !ACTION_TRIGGERS.includes(workflow.get('type'))) return { triggered: false };
    if (mainCollection(workflow.get('config')?.collection) !== collection) return { triggered: false };
    const plugin = (this.bpm.app.pm.get('workflow') as unknown) as {
      trigger(workflow: unknown, context: object, options?: object): Promise<unknown> | void;
    };
    const appends = (workflow.get('config')?.appends as string[]) || [];
    const primaryKey = (this.db.getCollection(collection).filterTargetKey as string) || 'id';
    const data = appends.length
      ? await this.db.getRepository(collection).findOne({ filterByTk: record.get(primaryKey), appends })
      : record;
    const { model: UserModel } = this.db.getCollection('users') as any;
    await plugin.trigger(
      workflow,
      {
        data: (data as Row).toJSON(),
        user: UserModel.build(ctx.state.currentUser).desensitize().toJSON(),
        roleName: ctx.state.currentRole,
      },
      { httpContext: ctx },
    );
    return { triggered: true };
  }

  /**
   * «My requests»: the instances the user started, the ones waiting for the user first, then the open ones, the newest
   * first; `processId` keeps the requests of one process.
   */
  async mine(ctx: Context, next: Next) {
    const userId = this.userId(ctx);
    if (userId === null) ctx.throw(401);
    const { processId } = ctx.action.params;
    const rows = (await this.db.getRepository(INSTANCES_COLLECTION).find({
      filter: { requesterId: userId, ...(processId ? { processId } : {}) },
      appends: ['assignee', 'process'],
      sort: ['-startedAt', '-id'],
      limit: MAX_REQUESTS,
    })) as Row[];
    const views = await this.views(ctx, rows);
    const rank = (view: RequestView) => (view.withMe ? 0 : OPEN_STATUSES.includes(view.status) ? 1 : 2);
    ctx.body = views
      .map((view, index) => ({ view, index }))
      .sort((a, b) => rank(a.view) - rank(b.view) || a.index - b.index)
      .map(({ view }) => view);
    await next();
  }

  /**
   * The «Process status» block of a record: its instances, the newest first, for a user who may view the record,
   * reads the instances, or started them.
   */
  async status(ctx: Context, next: Next) {
    const { collection, recordId } = ctx.action.params;
    if (!collection || recordId === undefined || recordId === null || recordId === '') {
      ctx.throw(400, this.bpm.tr(ctx, 'Name the record of the process status'));
    }
    const filter: Record<string, unknown> = { recordCollection: String(collection), recordId: String(recordId) };
    const roles = this.roles(ctx);
    const can = (resource: string, action: string) =>
      roles.includes('root') || !!this.bpm.app.acl.can({ roles, resource, action });
    if (!can(String(collection), 'view') && !can(INSTANCES_COLLECTION, 'list')) {
      filter.requesterId = this.userId(ctx);
    }
    const rows = (await this.db.getRepository(INSTANCES_COLLECTION).find({
      filter,
      appends: ['assignee', 'process'],
      sort: ['-startedAt', '-id'],
      limit: 20,
    })) as Row[];
    ctx.body = await this.views(ctx, rows);
    await next();
  }

  private async views(ctx: Context, rows: Row[]): Promise<RequestView[]> {
    const roles = this.roles(ctx);
    const userId = this.userId(ctx);
    const roleTitles = new Map<string, string>();
    const groups = [...new Set(rows.flatMap((row) => (row.get('candidateGroups') as string[]) || []))];
    if (groups.length) {
      for (const role of (await this.db.getRepository('roles').find({ filter: { name: { $in: groups } } })) as Row[]) {
        roleTitles.set(role.get('name'), role.get('title') || role.get('name'));
      }
    }
    const workflows = await this.workflowsOf(rows.filter((row) => row.get('builder') === 'nocobase'));
    const records = new Map<string, string | null>();
    const views: RequestView[] = [];
    for (const row of rows) {
      const status = row.get('status') as string;
      const open = OPEN_STATUSES.includes(status);
      const assignee = row.get('assignee') as Row | null;
      const candidateGroups = ((row.get('candidateGroups') as string[]) || []).filter(Boolean);
      const collection = row.get('recordCollection') as string | null;
      const recordId = row.get('recordId') as string | null;
      const workflow = workflows.get(String(row.get('instanceId')));
      views.push({
        id: row.get('id'),
        builder: row.get('builder'),
        processId: row.get('processId') ?? null,
        processTitle: (row.get('process') as Row | null)?.get('title') ?? null,
        processKey: row.get('processKey'),
        status,
        businessKey: row.get('businessKey') ?? null,
        record:
          collection && recordId !== null
            ? {
                collection,
                collectionTitle: this.collectionTitle(collection),
                id: recordId,
                title: await this.recordTitle(records, collection, recordId),
              }
            : null,
        currentStep: open ? row.get('currentStep') ?? null : null,
        assignee: open && assignee ? { id: assignee.get('id'), nickname: assignee.get('nickname') ?? null } : null,
        candidateGroups: open ? candidateGroups.map((name) => roleTitles.get(name) || name) : [],
        withMe:
          open &&
          ((userId !== null && String(row.get('assigneeId')) === String(userId)) ||
            candidateGroups.some((group) => roles.includes(group) && group !== 'root')),
        waitingSince: open ? isoOrNull(row.get('stepStartedAt')) : null,
        dueAt: open ? isoOrNull(row.get('dueAt')) : null,
        startedAt: isoOrNull(row.get('startedAt')),
        endedAt: isoOrNull(row.get('endedAt')),
        steps: this.steps(row, workflow?.nodes || []),
        diagramUrl: workflow ? `/admin/workflow/workflows/${workflow.id}` : null,
      });
    }
    return views;
  }

  /** The title of a record by its collection's title field, read once for each record. */
  private async recordTitle(cache: Map<string, string | null>, name: string, id: string) {
    const key = `${name}:${id}`;
    if (cache.has(key)) return cache.get(key);
    const collection = this.db.getCollection(name);
    let title: string | null = null;
    if (collection) {
      const field = (collection.options.titleField as string) || collection.filterTargetKey || 'id';
      const record = (await this.db
        .getRepository(name)
        .findOne({ filterByTk: id })
        .catch((): null => null)) as Row | null;
      const value = record?.get(field as string);
      title = value === null || value === undefined ? null : String(value);
    }
    cache.set(key, title);
    return title;
  }

  /** The workflow version that each NocoBase execution runs, with its human steps in the order of the flow. */
  private async workflowsOf(rows: Row[]) {
    const result = new Map<string, { id: unknown; nodes: { key: string; title: string | null }[] }>();
    if (!rows.length) return result;
    const executions = (await this.db.getRepository('executions').find({
      filter: { id: { $in: rows.map((row) => row.get('instanceId')) } },
      fields: ['id', 'workflowId'],
    })) as Row[];
    const nodesOf = new Map<string, { key: string; title: string | null }[]>();
    for (const execution of executions) {
      const workflowId = String(execution.get('workflowId'));
      if (!nodesOf.has(workflowId)) {
        const nodes = (await this.db
          .getRepository('flow_nodes')
          .find({ filter: { workflowId: execution.get('workflowId') } })) as Row[];
        nodesOf.set(workflowId, orderNodes(nodes));
      }
      result.set(String(execution.get('id')), { id: execution.get('workflowId'), nodes: nodesOf.get(workflowId) });
    }
    return result;
  }

  /**
   * The stepper of a request: the steps it went through, the one it waits at, then the human steps of its workflow
   * it has not got to. An engine's model is not read here, so a BPMN request shows the steps it has seen.
   */
  steps(row: Row, nodes: { key: string; title: string | null }[]): StepView[] {
    const history = ((row.get('history') as HistoryStep[]) || []).filter((step) => step?.id);
    const open = OPEN_STATUSES.includes(row.get('status'));
    const steps: StepView[] = history.map((step) => ({
      id: step.id,
      name: step.name,
      state: !step.endedAt && open ? 'current' : 'done',
      startedAt: step.startedAt,
      endedAt: step.endedAt,
    }));
    if (!open) return steps;
    const seen = new Set(history.map((step) => step.id));
    const current = history.length ? nodes.findIndex((node) => node.key === history[history.length - 1].id) : -1;
    for (const node of nodes.slice(current + 1)) {
      if (!seen.has(node.key)) {
        steps.push({ id: node.key, name: node.title, state: 'next', startedAt: null, endedAt: null });
      }
    }
    return steps;
  }
}

/** The human steps of a workflow in the order of its flow: each node, then its branches, then what follows it. */
export function orderNodes(nodes: Row[]) {
  const byId = new Map(nodes.map((node) => [String(node.get('id')), node]));
  const branches = new Map<string, Row[]>();
  const inBranch = (node: Row) => node.get('branchIndex') !== null && node.get('branchIndex') !== undefined;
  for (const node of nodes) {
    const upstream = node.get('upstreamId');
    if (upstream && inBranch(node)) branches.set(String(upstream), [...(branches.get(String(upstream)) || []), node]);
  }
  const ordered: { key: string; title: string | null }[] = [];
  const visited = new Set<string>();
  const walk = (node: Row | undefined) => {
    while (node && !visited.has(String(node.get('id')))) {
      visited.add(String(node.get('id')));
      if (HUMAN_NODES.includes(node.get('type'))) {
        ordered.push({ key: node.get('key'), title: node.get('title') || null });
      }
      const children = (branches.get(String(node.get('id'))) || []).sort(
        (a, b) => Number(a.get('branchIndex')) - Number(b.get('branchIndex')),
      );
      for (const child of children) walk(child);
      const downstream = node.get('downstreamId');
      node = downstream ? byId.get(String(downstream)) : undefined;
    }
  };
  walk(nodes.find((node) => !node.get('upstreamId') && !inBranch(node)));
  return ordered;
}

export default BpmRequests;
