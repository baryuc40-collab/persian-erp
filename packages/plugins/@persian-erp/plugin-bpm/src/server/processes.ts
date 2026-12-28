import type { BpmEngine } from './engine';
import type { PluginBpmServer } from './plugin';
import { INSTANCES_COLLECTION, OPEN_STATUSES } from './registry';

// The counts of the process management page (STORY-096): what `bpmProcesses:list?stats=true` adds to each process.
// Running instances and incidents of the engine's processes come from the engine; everything else, and the engine's
// counts while it cannot be reached, from bpmInstances, which the registry keeps from the engine and the executions.

const DAY_MS = 24 * 60 * 60 * 1000;
/** The mean time is of the instances that completed in this many days. */
export const AVERAGE_DAYS = 30;
/** Failed NocoBase executions count as errors this many days, as on the monitoring page. */
const FAILURE_DAYS = 7;

type Row = { get(name: string): any };

export interface ProcessStats {
  /** The version new instances start on: the current workflow version, or the latest deployed BPMN version. */
  activeVersion: number | null;
  /**
   * enabled; disabled when it is off in the list; inactive when its current workflow is off; notDeployed when the
   * engine has no such process.
   */
  status: 'enabled' | 'disabled' | 'inactive' | 'notDeployed';
  running: number;
  /** Running instances that wait for a person: an open user task or manual task. */
  openTasks: number;
  /** Running instances with an incident, and for workflows also the executions that failed lately. */
  incidents: number;
  /** Running instances past the deadline of their open task. */
  overdue: number;
  /** The mean time from start to end of the instances completed in the last AVERAGE_DAYS days, in milliseconds. */
  averageMs: number | null;
  /** The title of the top menu group of the process's module, when the module is installed. */
  menu: string | null;
  /**
   * live: the counts are as of now (workflows update bpmInstances at once; the engine gave its own counts);
   * lastSync: the engine did not answer, so they are of bpmInstances, as of syncedAt.
   */
  source: 'live' | 'lastSync';
  /** When bpmInstances last compared one of its instances with the engine or the execution. */
  syncedAt: Date | null;
  /** Why the engine's counts are not there (source lastSync); null otherwise. */
  engineError: string | null;
}

export interface ProcessStatsResult {
  stats: Map<string, ProcessStats>;
  /** Why the engine's counts are not there; null when they are, or when there is no BPMN process. */
  engineError: string | null;
}

const time = (value: unknown) => (value ? new Date(value as string).getTime() : NaN);

export class BpmProcessStats {
  constructor(private bpm: PluginBpmServer) {}

  private get db() {
    return this.bpm.db;
  }

  /** `describe` gives the words of an engine error, such as its translation for the request. */
  async compute(
    processes: Row[],
    now = new Date(),
    describe: (error: unknown) => string = (error) => (error as Error)?.message || String(error),
  ): Promise<ProcessStatsResult> {
    const stats = new Map<string, ProcessStats>();
    if (!processes.length) return { stats, engineError: null };
    const ids = processes.map((process) => process.get('id'));
    const instances = this.db.getRepository(INSTANCES_COLLECTION);
    const [open, completed, failed, versions, menus] = await Promise.all([
      instances.find({
        filter: { processId: { $in: ids }, status: { $in: OPEN_STATUSES } },
        fields: ['processId', 'status', 'assigneeId', 'candidateGroups', 'dueAt', 'version', 'syncedAt'],
      }),
      instances.find({
        filter: {
          processId: { $in: ids },
          status: 'completed',
          endedAt: { $gte: new Date(now.getTime() - AVERAGE_DAYS * DAY_MS) },
        },
        fields: ['processId', 'startedAt', 'endedAt', 'version', 'syncedAt'],
      }),
      instances.find({
        filter: {
          processId: { $in: ids },
          builder: 'nocobase',
          status: 'failed',
          endedAt: { $gte: new Date(now.getTime() - FAILURE_DAYS * DAY_MS) },
        },
        fields: ['processId'],
      }),
      this.workflowVersions(processes),
      this.menus(processes),
    ]);
    const engine = await this.engineCounts(processes, describe);

    for (const process of processes) {
      const id = process.get('id');
      const key = process.get('key') as string;
      const builder = process.get('builder') as string;
      const mine = (rows: Row[]) => rows.filter((row) => String(row.get('processId')) === String(id));
      const running = mine(open);
      const done = mine(completed);
      const durations = done
        .map((row) => time(row.get('endedAt')) - time(row.get('startedAt')))
        .filter((ms) => Number.isFinite(ms) && ms >= 0);
      const synced = [...running, ...done].map((row) => time(row.get('syncedAt'))).filter(Number.isFinite);
      const seenVersions = [...running, ...done].map((row) => Number(row.get('version'))).filter(Number.isFinite);
      const row: ProcessStats = {
        activeVersion: null,
        status: process.get('enabled') === false ? 'disabled' : 'enabled',
        running: running.length,
        openTasks: running.filter((row) => !!row.get('assigneeId') || Array.isArray(row.get('candidateGroups'))).length,
        incidents: running.filter((row) => row.get('status') === 'incident').length,
        overdue: running.filter((row) => time(row.get('dueAt')) < now.getTime()).length,
        averageMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null,
        menu: menus.get(process.get('module')) ?? null,
        source: 'lastSync',
        syncedAt: synced.length ? new Date(Math.max(...synced)) : null,
        engineError: null,
      };
      if (builder === 'nocobase') {
        const workflow = versions.get(key);
        row.activeVersion = workflow?.version ?? null;
        if (row.status === 'enabled' && workflow && !workflow.enabled) row.status = 'inactive';
        row.incidents += mine(failed).length;
        row.source = 'live';
      } else if (engine.counts) {
        const count = engine.counts.get(key);
        row.running = count?.running ?? 0;
        row.incidents = count?.incidents ?? 0;
        row.activeVersion = engine.versions.get(key) ?? null;
        if (row.status === 'enabled' && !engine.versions.has(key)) row.status = 'notDeployed';
        row.source = 'live';
      } else {
        row.activeVersion = seenVersions.length ? Math.max(...seenVersions) : null;
        row.engineError = engine.error;
      }
      stats.set(String(id), row);
    }
    return { stats, engineError: engine.error };
  }

  /** The engine's counts and latest versions of the BPMN processes; the error instead when the engine does not answer. */
  private async engineCounts(processes: Row[], describe: (error: unknown) => string) {
    const keys = processes.filter((p) => p.get('builder') === 'camunda').map((p) => p.get('key') as string);
    if (!keys.length) return { counts: null, versions: new Map<string, number>(), error: null as string | null };
    try {
      const engine: BpmEngine = await this.bpm.getEngine();
      const [counts, definitions] = await Promise.all([engine.processStatistics(keys), engine.listProcesses()]);
      return {
        counts: new Map(counts.map((count) => [count.processKey, count])),
        versions: new Map(definitions.map((definition) => [definition.key, definition.version])),
        error: null as string | null,
      };
    } catch (error) {
      return {
        counts: null,
        versions: new Map<string, number>(),
        error: describe(error),
      };
    }
  }

  /** The current version of each workflow, counted as the registry counts it: the how-manieth version of its key. */
  private async workflowVersions(processes: Row[]) {
    const keys = processes.filter((p) => p.get('builder') === 'nocobase').map((p) => p.get('key') as string);
    const versions = new Map<string, { version: number; enabled: boolean }>();
    if (!keys.length || !this.db.getCollection('workflows')) return versions;
    const workflows = await this.db.getRepository('workflows').find({
      filter: { key: { $in: keys } },
      fields: ['id', 'key', 'current', 'enabled'],
      sort: ['id'],
    });
    for (const key of keys) {
      const all = workflows.filter((workflow: Row) => workflow.get('key') === key);
      const index = all.findIndex((workflow: Row) => workflow.get('current'));
      if (index >= 0) versions.set(key, { version: index + 1, enabled: !!all[index].get('enabled') });
    }
    return versions;
  }

  /** The title of the top menu group of each installed module (plugin-modules), by module key. */
  private async menus(processes: Row[]) {
    const menus = new Map<string, string>();
    const keys = [...new Set(processes.map((p) => p.get('module')).filter(Boolean))] as string[];
    if (!keys.length || !this.db.getCollection('erpModules') || !this.db.getCollection('desktopRoutes')) return menus;
    const modules = await this.db
      .getRepository('erpModules')
      .find({ filter: { key: { $in: keys } }, fields: ['key', 'groupSchemaUid'] });
    const uids = modules.map((module: Row) => module.get('groupSchemaUid')).filter(Boolean);
    if (!uids.length) return menus;
    const groups = await this.db
      .getRepository('desktopRoutes')
      .find({ filter: { schemaUid: { $in: uids } }, fields: ['schemaUid', 'title'] });
    const titles = new Map(groups.map((group: Row) => [group.get('schemaUid'), group.get('title') as string]));
    for (const module of modules) {
      const title = titles.get(module.get('groupSchemaUid'));
      if (title) menus.set(module.get('key'), title);
    }
    return menus;
  }
}
