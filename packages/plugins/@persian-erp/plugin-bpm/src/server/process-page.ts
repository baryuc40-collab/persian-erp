import { EXECUTION_STATUS, JOB_STATUS } from '@nocobase/plugin-workflow';
import { BpmEngine, BpmEngineError, ElementCount, ElementDuration, ElementLate } from './engine';
import type { EventFields } from './events';
import type { PluginBpmServer } from './plugin';
import { INSTANCES_COLLECTION, OPEN_STATUSES, PROCESSES_COLLECTION } from './registry';

type Row = { get(name: string): any };

const DAY_MS = 24 * 60 * 60 * 1000;
/** «Time of each step» looks this far back (STORY-097). */
export const DURATION_DAYS = 30;
// The open instances of one version, the executions and the ended jobs that the page reads at most.
const MAX_ROWS = 10000;
const FAILED_JOBS = [JOB_STATUS.FAILED, JOB_STATUS.ERROR, JOB_STATUS.RETRY_NEEDED];

/** The badges of one step: instances waiting there, those of them past their deadline, and errors. */
export interface StepCount {
  active: number;
  late: number;
  incidents: number;
  /** The average time of the step over the last DURATION_DAYS days; null when none ended in that time. */
  averageMs: number | null;
}

export interface ProcessVersion {
  version: number;
  /** The process definition key of the engine, or the ID of the workflow version; empty while the engine is down. */
  id: string;
  current: boolean;
}

/** A node of a NocoBase workflow, for its canvas on the page. */
export interface WorkflowNode {
  id: string;
  key: string;
  title: string | null;
  type: string;
  upstreamId: string | null;
  branchIndex: number | null;
}

export interface ProcessDiagram {
  process: { id: number; title: string; builder: string; key: string };
  versions: ProcessVersion[];
  /** The version shown; null when nothing is deployed. */
  version: number | null;
  /** The BPMN XML of the version; `hasLayout` is false for a model without a diagram (no BPMN DI). */
  bpmn: { xml: string; hasLayout: boolean } | null;
  /** The nodes of the workflow version, for a process of NocoBase. */
  nodes: WorkflowNode[] | null;
  /** The badges by element ID of the model or key of the workflow's node. */
  steps: Record<string, StepCount>;
  /** Set when the engine did not answer: the counts are then those of bpmInstances alone. */
  engineError: string | null;
  /** The names of the steps while the engine does not answer, as bpmInstances last saw them: there is no model then. */
  names: Record<string, string>;
}

/** What the page needs of the request: the user's language, and the log of the engine's exchanges. */
export interface PageRequest {
  translate(message: string, values?: Record<string, unknown>): string | Promise<string>;
  /** Runs reads of the engine as one exchange, logged in bpmEvents when it fails (STORY-093). */
  track<T>(event: string, fields: EventFields, run: () => Promise<T>): Promise<T>;
}

/** A model has a layout when it has shapes of BPMN DI: a model written by hand or a tool without one has none. */
export const hasLayout = (xml: string) => /<(?:[\w-]+:)?BPMNShape\b/.test(xml);

/** The IDs of the steps an instance waits at: a comma-separated list for one that runs in parallel. */
export const stepsOf = (currentStepId: unknown) =>
  typeof currentStepId === 'string' && currentStepId ? currentStepId.split(',').filter(Boolean) : [];

const emptyStep = (): StepCount => ({ active: 0, late: 0, incidents: 0, averageMs: null });

/**
 * The page of one process (STORY-097): its diagram with the number of instances at each step, the late ones and the
 * errors, its versions, and the open instances of one step. The numbers of a BPMN process are the engine's, as Operate
 * shows them, and its late tasks those past the engine's due dates (which carry the deadlines of STORY-102). Those of a
 * NocoBase workflow come from its pending and failed jobs, and its late ones from bpmInstances. While the engine does
 * not answer, a BPMN process has the last numbers of bpmInstances.
 */
export class BpmProcessPage {
  constructor(private bpm: PluginBpmServer) {}

  private get db() {
    return this.bpm.db;
  }

  /** For work that no request started: the install's language, and the engine's reads logged when they fail. */
  private get standalone(): PageRequest {
    return {
      translate: (message, values) => this.bpm.translate(message, values),
      track: (event, fields, run) => this.bpm.events.track(event, fields, run, { readOnly: true }),
    };
  }

  async process(id: unknown) {
    if (id === undefined || id === null || id === '') throw new BpmEngineError('Choose the process', {}, 400);
    const row = await this.db.getRepository(PROCESSES_COLLECTION).findOne({ filterByTk: id as string });
    if (!row) throw new BpmEngineError('There is no process {{id}}', { id: String(id) }, 404);
    return row as Row;
  }

  /** The versions of a workflow: its versions in the order they were made, as bpmInstances numbers them. */
  private async workflowVersions(key: string) {
    const workflows: Row[] = await this.db.getRepository('workflows').find({ filter: { key }, sort: ['id'] });
    return workflows
      .map(
        (row, index): ProcessVersion => ({
          version: index + 1,
          id: String(row.get('id')),
          current: !!row.get('current'),
        }),
      )
      .reverse();
  }

  private async engineVersions(engine: BpmEngine, key: string) {
    const definitions = await engine.listVersions(key);
    return definitions.map(
      (row, index): ProcessVersion => ({ version: row.version, id: row.id, current: index === 0 }),
    );
  }

  /** The versions bpmInstances has rows of, newest first: what the page knows of a process while the engine is down. */
  private async knownVersions(process: Row) {
    const rows = ((await this.db.getModel(INSTANCES_COLLECTION).findAll({
      attributes: ['version'],
      where: { processId: process.get('id') },
      group: ['version'],
      order: [['version', 'DESC']],
      raw: true,
    })) as unknown) as { version: number | null }[];
    return rows
      .map((row) => row.version)
      .filter((version) => version !== null && version !== undefined)
      .map((version, index): ProcessVersion => ({ version: Number(version), id: '', current: index === 0 }));
  }

  /** The version asked for, else the current one, else the newest. */
  private pick(versions: ProcessVersion[], asked: unknown) {
    if (asked !== undefined && asked !== null && asked !== '') {
      const found = versions.find((item) => String(item.version) === String(asked));
      if (!found) throw new BpmEngineError('There is no version {{version}} of this process', { version: asked }, 404);
      return found;
    }
    return versions.find((item) => item.current) ?? versions[0] ?? null;
  }

  /** The open rows of bpmInstances of one version of a process, newest first, with only the fields asked for. */
  private openInstances(process: Row, version: number, fields: string[]) {
    return this.db.getRepository(INSTANCES_COLLECTION).find({
      filter: { processId: process.get('id'), version, status: { $in: OPEN_STATUSES } },
      fields,
      sort: ['-startedAt', '-id'],
      limit: MAX_ROWS,
    }) as Promise<Row[]>;
  }

  async diagram(
    processId: unknown,
    asked: unknown,
    request: PageRequest = this.standalone,
    now = new Date(),
  ): Promise<ProcessDiagram> {
    const process = await this.process(processId);
    const builder = process.get('builder') as string;
    const key = process.get('key') as string;
    const result: ProcessDiagram = {
      process: { id: process.get('id'), title: process.get('title') || key, builder, key },
      versions: [],
      version: null,
      bpmn: null,
      nodes: null,
      steps: {},
      engineError: null,
      names: {},
    };
    const step = (id: string) => (result.steps[id] ||= emptyStep());
    let counts: ElementCount[] = [];
    let late: ElementLate[] | null = null;
    let durations: ElementDuration[] = [];

    if (builder === 'nocobase') {
      result.versions = await this.workflowVersions(key);
      const picked = this.pick(result.versions, asked);
      if (!picked) return result;
      result.version = picked.version;
      const nodes: Row[] = await this.db.getRepository('flow_nodes').find({ filter: { workflowId: picked.id } });
      result.nodes = nodes.map((node) => ({
        id: String(node.get('id')),
        key: node.get('key'),
        title: node.get('title') ?? null,
        type: node.get('type'),
        upstreamId: node.get('upstreamId') === null ? null : String(node.get('upstreamId')),
        branchIndex: node.get('branchIndex') ?? null,
      }));
      if (!process.get('title')) {
        const workflow = await this.db.getRepository('workflows').findOne({ filterByTk: picked.id });
        result.process.title = workflow?.get('title') || key;
      }
      ({ counts, durations } = await this.workflowCounts(picked.id, nodes, now));
    } else {
      // The engine may be down: the page then shows bpmInstances alone, with the reason.
      try {
        const engine = await this.bpm.getEngine();
        const fields = { processKey: key };
        result.versions = await request.track('process.versions', fields, () => this.engineVersions(engine, key));
        const picked = this.pick(result.versions, asked);
        if (picked) {
          result.version = picked.version;
          const since = new Date(now.getTime() - DURATION_DAYS * DAY_MS);
          const [xml, elementCounts, lateTasks, elementDurations] = await request.track(
            'process.diagram',
            { ...fields, detail: { version: picked.version } },
            () =>
              Promise.all([
                engine.getModel(picked.id),
                engine.elementCounts(picked.id),
                engine.lateTasks(picked.id, now),
                // The times are an extra: without them the page still shows the numbers.
                engine.elementDurations(picked.id, since).catch((): ElementDuration[] => []),
              ]),
          );
          result.bpmn = { xml, hasLayout: hasLayout(xml) };
          counts = elementCounts;
          late = lateTasks;
          durations = elementDurations;
        }
      } catch (error) {
        if (!(error instanceof BpmEngineError) || error.status === 404) throw error;
        result.engineError = await request.translate(error.message, error.values);
        result.versions = await this.knownVersions(process);
        result.version = this.pick(result.versions, asked)?.version ?? null;
        result.bpmn = null;
        counts = [];
        late = null;
        durations = [];
      }
    }
    if (result.version === null) return result;

    // Late from bpmInstances where the engine did not say, and all the numbers of an engine that does not answer.
    if (late === null) {
      const fields = ['id', 'status', 'currentStep', 'currentStepId', 'dueAt'];
      for (const row of await this.openInstances(process, result.version, fields)) {
        const dueAt = row.get('dueAt');
        const ids = stepsOf(row.get('currentStepId'));
        // The names are joined as the IDs are (registry): they pair up unless a name has the separator in it.
        const names = String(row.get('currentStep') || '').split('، ');
        ids.forEach((id, index) => {
          if (dueAt && new Date(dueAt).getTime() < now.getTime()) step(id).late++;
          if (!result.engineError) return;
          if (names.length === ids.length && names[index] && !result.names[id]) result.names[id] = names[index];
          if (row.get('status') === 'incident') step(id).incidents++;
          else step(id).active++;
        });
      }
    }
    for (const count of counts) {
      step(count.elementId).active += count.active;
      step(count.elementId).incidents += count.incidents;
    }
    for (const item of late || []) step(item.elementId).late += item.count;
    for (const duration of durations) {
      if (duration.count) step(duration.elementId).averageMs = duration.averageMs;
    }
    return result;
  }

  /**
   * The numbers of a workflow version: the pending jobs of its running executions at each node; an error for each of
   * its executions that waits for a person to run it again, or that failed within the failure window of the monitoring
   * page, at the node that failed; and the time of the jobs that ended within DURATION_DAYS days.
   */
  private async workflowCounts(workflowId: string, nodes: Row[], now: Date) {
    const keyOf = new Map(nodes.map((node) => [String(node.get('id')), node.get('key') as string]));
    const executions = this.db.getRepository('executions');
    const jobs = this.db.getRepository('jobs');
    const idsOf = (rows: Row[]) => rows.map((row) => row.get('id'));
    const failedSince = new Date(now.getTime() - this.bpm.monitor.failureDays * DAY_MS);
    const [running, failed] = await Promise.all([
      executions
        .find({ filter: { workflowId, status: EXECUTION_STATUS.STARTED }, fields: ['id'], limit: MAX_ROWS })
        .then(idsOf),
      executions
        .find({
          filter: {
            workflowId,
            $or: [
              { status: EXECUTION_STATUS.RETRY_NEEDED },
              { status: { $in: [EXECUTION_STATUS.FAILED, EXECUTION_STATUS.ERROR] }, createdAt: { $gte: failedSince } },
            ],
          },
          fields: ['id'],
          sort: ['-id'],
          limit: MAX_ROWS,
        })
        .then(idsOf),
    ]);
    const byNode = new Map<string, ElementCount>();
    const count = (nodeId: unknown) => {
      const key = keyOf.get(String(nodeId));
      if (!key) return null;
      if (!byNode.has(key)) byNode.set(key, { elementId: key, active: 0, incidents: 0 });
      return byNode.get(key);
    };
    if (running.length) {
      for (const job of await jobs.find({
        filter: { executionId: { $in: running }, status: JOB_STATUS.PENDING },
        fields: ['id', 'nodeId'],
      })) {
        const item = count(job.get('nodeId'));
        if (item) item.active++;
      }
    }
    if (failed.length) {
      // One error for each execution, at the last node that failed.
      const seen = new Set<string>();
      for (const job of await jobs.find({
        filter: { executionId: { $in: failed }, status: { $in: FAILED_JOBS } },
        fields: ['id', 'nodeId', 'executionId'],
        sort: ['-id'],
      })) {
        if (seen.has(String(job.get('executionId')))) continue;
        seen.add(String(job.get('executionId')));
        const item = count(job.get('nodeId'));
        if (item) item.incidents++;
      }
    }
    const ended: Row[] = keyOf.size
      ? await jobs.find({
          filter: {
            nodeId: { $in: [...keyOf.keys()] },
            status: JOB_STATUS.RESOLVED,
            createdAt: { $gte: new Date(now.getTime() - DURATION_DAYS * DAY_MS) },
          },
          fields: ['id', 'nodeId', 'createdAt', 'updatedAt'],
          sort: ['-id'],
          limit: MAX_ROWS,
        })
      : [];
    const totals = new Map<string, { count: number; ms: number }>();
    for (const job of ended) {
      const key = keyOf.get(String(job.get('nodeId')));
      const ms = new Date(job.get('updatedAt')).getTime() - new Date(job.get('createdAt')).getTime();
      if (!key || !Number.isFinite(ms) || ms < 0) continue;
      const total = totals.get(key) || { count: 0, ms: 0 };
      total.count++;
      total.ms += ms;
      totals.set(key, total);
    }
    const durations = [...totals].map(([elementId, total]) => ({
      elementId,
      count: total.count,
      averageMs: Math.round(total.ms / total.count),
    }));
    return { counts: [...byNode.values()], durations };
  }

  /**
   * The open instances of one version, of one step when given, newest first: the list under the diagram. An instance
   * that waits at several steps at once is in the list of each. The steps are matched here, not in SQL, so a step
   * `approve` never matches `approveFinance`; only the rows of the page are read in full.
   */
  async instances(processId: unknown, version: unknown, stepId: unknown, page = 1, pageSize = 20, now = new Date()) {
    const process = await this.process(processId);
    const number = Number(version);
    if (version === undefined || version === null || version === '' || !Number.isInteger(number)) {
      throw new BpmEngineError('Choose the version', {}, 400);
    }
    const step = typeof stepId === 'string' && stepId ? stepId : null;
    const matching = (await this.openInstances(process, number, ['id', 'currentStepId'])).filter(
      (row) => !step || stepsOf(row.get('currentStepId')).includes(step),
    );
    const size = Math.min(Math.max(1, Math.floor(pageSize) || 20), 200);
    const first = (Math.max(1, Math.floor(page) || 1) - 1) * size;
    const ids = matching.slice(first, first + size).map((row) => row.get('id'));
    const rows: Row[] = ids.length
      ? await this.db
          .getRepository(INSTANCES_COLLECTION)
          .find({ filter: { id: { $in: ids } }, appends: ['requester', 'assignee'] })
      : [];
    const byId = new Map(rows.map((row) => [String(row.get('id')), row]));
    const groups = [...new Set(rows.flatMap((row) => (row.get('candidateGroups') || []) as string[]))];
    const roles: Row[] = groups.length
      ? await this.db.getRepository('roles').find({ filter: { name: { $in: groups } }, fields: ['name', 'title'] })
      : [];
    const roleTitles = new Map(roles.map((role) => [role.get('name') as string, (role.get('title') as string) ?? null]));
    const user = (row: Row | null) => (row ? { id: row.get('id'), nickname: row.get('nickname') ?? null } : null);
    // Not {rows, count}: NocoBase would answer those as a list of the rows, without the rest.
    return {
      total: matching.length,
      page: Math.floor(first / size) + 1,
      pageSize: size,
      items: ids
        .map((id) => byId.get(String(id)))
        .filter(Boolean)
        .map((row) => {
          // Since when it waits where it waits now, which the registry keeps for «My requests» too (STORY-100).
          const waitingSince = row.get('stepStartedAt');
          const dueAt = row.get('dueAt');
          return {
            id: row.get('id'),
            instanceId: row.get('instanceId'),
            businessKey: row.get('businessKey'),
            recordCollection: row.get('recordCollection'),
            recordId: row.get('recordId'),
            requester: user(row.get('requester')),
            assignee: user(row.get('assignee')),
            // The role names that may take the open task, with their titles for the page.
            candidateGroups: ((row.get('candidateGroups') || []) as string[]).map((name) => ({
              name,
              title: roleTitles.get(name) ?? null,
            })),
            status: row.get('status'),
            currentStep: row.get('currentStep'),
            currentStepId: row.get('currentStepId'),
            startedAt: row.get('startedAt'),
            waitingSince,
            waitingMs: waitingSince ? Math.max(0, now.getTime() - new Date(waitingSince).getTime()) : null,
            dueAt,
            late: !!dueAt && new Date(dueAt).getTime() < now.getTime(),
          };
        }),
    };
  }
}
