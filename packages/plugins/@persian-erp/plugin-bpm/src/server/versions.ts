import { engineMessage } from './camunda8';
import {
  BpmEngine,
  BpmEngineError,
  MigrationMapping,
  MigrationPlan,
  MigrationResult,
  ProcessDefinition,
  refused,
  VersionInstance,
} from './engine';
import {
  autoMapping,
  enginePairs,
  instanceProblems,
  mappingProblems,
  ModelElement,
  parseModel,
  Problem,
} from './migration';
import type { PluginBpmServer } from './plugin';
import { HISTORY_COLLECTION } from './instances';
import { INSTANCES_COLLECTION, MIN_LEASE_MS, OPEN_STATUSES, PROCESSES_COLLECTION } from './registry';

export const MIGRATIONS_COLLECTION = 'bpmMigrations';
// The lease of following the migrations in a cluster: one app instance writes their results.
const MIGRATIONS_LEASE = 'bpm-migrations';

export interface VersionsOptions {
  /** Milliseconds between two looks at the migrations that still run. */
  interval: number;
  /** Instances asked about at the same time for a preview. */
  concurrency: number;
  /** The most instances one migration moves. */
  maxInstances: number;
  /**
   * A running migration that nothing was written to this long, and that has no batch to follow, is looked at by the
   * versions of its instances: the app instance that moved them stopped, or the engine gave no clear answer.
   */
  staleMs: number;
  /** How long Camunda 8 is given to move instances after an unclear answer, or to show a batch it made. */
  deadlineMs: number;
}

const DEFAULTS: VersionsOptions = {
  interval: 3000,
  concurrency: 8,
  maxInstances: 5000,
  staleMs: 2 * 60 * 1000,
  deadlineMs: 15 * 60 * 1000,
};

type Row = { get(name: string): any; toJSON(): Record<string, any> };
/** Puts a message into words: the language of the request when there is one, else the install's. */
export type Translate = (message: string, values?: Record<string, unknown>) => Promise<string> | string;

interface Item {
  instanceId: string;
  businessKey: string | null;
  /** pending also after an unclear answer of the engine, whose words are then in `error`. */
  status: 'pending' | 'migrated' | 'failed' | 'skipped';
  error: string | null;
}

/** An instance of the preview: the steps where it waits and, when it cannot move, why. */
export interface PreviewItem {
  instanceId: string;
  businessKey: string | null;
  steps: string[];
  reasons: string[];
}

/** One version of a process on the versions page. */
export interface VersionRow {
  definitionId: string;
  version: number;
  name: string | null;
  latest: boolean;
  stopped: boolean;
  /** Its open instances, as bpmInstances has them. */
  open: number;
}

/** An engine error in words: the plugin's own message translated, else the engine's. */
const wordsOf = async (error: unknown, tr: Translate) =>
  error instanceof BpmEngineError && error.values.message === undefined
    ? tr(error.message, error.values)
    : engineMessage(error);

const versionsOf = (row: Row): number[] =>
  (Array.isArray(row.get('stoppedVersions')) ? row.get('stoppedVersions') : []).map(Number);

/**
 * The versions of a process and the migration of open instances between them (STORY-105). A move runs after the
 * answer: Camunda 8 moves several instances in a batch operation of its own, which the plugin follows; Operaton moves
 * them one by one. Each result goes to the row of the migration, the history of the instance and bpmEvents. When the
 * engine gives no clear answer, or the app instance that moved them stops, the instances' versions tell later. A
 * stopped version is the plugin's own: the outbox refuses a start while the latest version is stopped.
 */
export class BpmVersions {
  options: VersionsOptions;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private polling: Promise<void> | null = null;
  /** The moves this app instance runs now. */
  private working = new Set<Promise<void>>();

  constructor(private bpm: PluginBpmServer, options: Partial<VersionsOptions> = {}) {
    const given = Object.entries(options).filter(([, value]) => value !== undefined && !Number.isNaN(value));
    this.options = { ...DEFAULTS, ...Object.fromEntries(given) };
  }

  private get db() {
    return this.bpm.db;
  }

  private get migrations() {
    return this.db.getRepository(MIGRATIONS_COLLECTION);
  }

  private get install(): Translate {
    return (message, values) => this.bpm.translate(message, values);
  }

  async process(processId: unknown) {
    const row: Row = processId
      ? await this.db.getRepository(PROCESSES_COLLECTION).findOne({ filterByTk: processId as string })
      : null;
    if (!row) throw new BpmEngineError('There is no process {{id}}', { id: processId }, 404);
    return row;
  }

  /** The versions of a process, newest first; a workflow of NocoBase lists its own versions and offers no move. */
  async versions(process: Row) {
    if (process.get('builder') === 'nocobase') {
      const workflows: Row[] = await this.db
        .getRepository('workflows')
        .find({ filter: { key: process.get('key') }, sort: ['id'] });
      const open = await this.openCounts(process);
      const versions = workflows
        .map((workflow, index) => ({
          definitionId: String(workflow.get('id')),
          version: index + 1,
          name: workflow.get('title') ?? null,
          latest: !!workflow.get('current'),
          stopped: !workflow.get('enabled'),
          open: open.get(index + 1) || 0,
        }))
        .reverse();
      return { builder: 'nocobase', migratable: false, versions };
    }
    const engine = await this.bpm.getEngine();
    const definitions = await engine.listVersions(process.get('key'));
    const stopped = versionsOf(process);
    const open = await this.openCounts(process);
    const versions: VersionRow[] = definitions.map((definition, index) => ({
      definitionId: definition.id,
      version: definition.version,
      name: definition.name,
      latest: index === 0,
      stopped: stopped.includes(definition.version),
      open: open.get(definition.version) || 0,
    }));
    return { builder: 'camunda', migratable: true, versions };
  }

  private async openCounts(process: Row) {
    const rows: Row[] = await this.db.getRepository(INSTANCES_COLLECTION).find({
      filter: { processId: process.get('id'), status: { $in: OPEN_STATUSES } },
      fields: ['id', 'version'],
    });
    const counts = new Map<number, number>();
    for (const row of rows) counts.set(Number(row.get('version')), (counts.get(Number(row.get('version'))) || 0) + 1);
    return counts;
  }

  /** Stops a version of a BPMN process, or lets it take new instances again; logged in bpmEvents. */
  async setStopped(process: Row, version: number, stopped: boolean, userId: unknown) {
    if (process.get('builder') !== 'camunda') {
      throw new BpmEngineError('A workflow of NocoBase is stopped by turning off its version');
    }
    const engine = await this.bpm.getEngine();
    const definitions = await engine.listVersions(process.get('key'));
    if (!definitions.some((definition) => definition.version === version)) {
      throw new BpmEngineError('There is no version {{version}} of this process', { version }, 404);
    }
    // Two stops at once each change the list as it is then, not as each of them read it.
    const stoppedVersions = await this.bpm.app.lockManager.runExclusive(
      `bpm-versions:${process.get('id')}`,
      async () => {
        const now = new Set(versionsOf(await this.process(process.get('id'))));
        if (stopped) now.add(version);
        else now.delete(version);
        const list = [...now].sort((a, b) => a - b);
        await this.db
          .getRepository(PROCESSES_COLLECTION)
          .update({ filterByTk: process.get('id'), values: { stoppedVersions: list } });
        return list;
      },
      10 * 1000,
    );
    await this.bpm.events.note(stopped ? 'version.stop' : 'version.resume', {
      processKey: process.get('key'),
      userId: (userId as string) ?? null,
      detail: { version, stoppedVersions },
    });
    return stoppedVersions;
  }

  /**
   * Refuses a start of a process whose latest version is stopped: Camunda 8 and Operaton always start the latest one.
   * A process with no stopped version costs no question to the engine.
   */
  async checkStart(engine: BpmEngine, processKey: string) {
    const process = await this.db
      .getRepository(PROCESSES_COLLECTION)
      .findOne({ filter: { builder: 'camunda', key: processKey } });
    if (!process || !versionsOf(process).length) return;
    const [latest] = await engine.listVersions(processKey);
    if (latest && versionsOf(process).includes(latest.version)) {
      throw new BpmEngineError(
        'Version {{version}} of {{process}} is stopped; it takes no new request',
        { version: latest.version, process: process.get('title') || processKey },
        409,
      );
    }
  }

  private async definitions(engine: BpmEngine, process: Row, sourceId: string, targetId: string) {
    if (process.get('builder') !== 'camunda') {
      throw new BpmEngineError('A workflow of NocoBase cannot move its runs; each one ends on its own version');
    }
    if (!sourceId || !targetId || sourceId === targetId) {
      throw new BpmEngineError('Choose two different versions of the process');
    }
    const all = await engine.listVersions(process.get('key'));
    const find = (id: string): ProcessDefinition => {
      const found = all.find((definition) => definition.id === id);
      if (!found) throw new BpmEngineError('There is no version {{version}} of this process', { version: id }, 404);
      return found;
    };
    return { source: find(sourceId), target: find(targetId) };
  }

  private async models(engine: BpmEngine, process: Row, source: ProcessDefinition, target: ProcessDefinition) {
    const [sourceXml, targetXml] = await Promise.all([engine.getModel(source.id), engine.getModel(target.id)]);
    return {
      sourceElements: parseModel(sourceXml, process.get('key')),
      targetElements: parseModel(targetXml, process.get('key')),
    };
  }

  /** The pairs the given ones leave as they are, and those the model's elements need checked. */
  private cleanMappings(mappings: unknown, sourceElements: ModelElement[]): MigrationMapping[] {
    if (!Array.isArray(mappings)) throw new BpmEngineError('The pairs must be a list of source and target steps');
    const ids = new Set(sourceElements.map((element) => element.id));
    const seen = new Set<string>();
    const result: MigrationMapping[] = [];
    for (const pair of mappings as Record<string, unknown>[]) {
      const source = String(pair?.source ?? '').trim();
      const target = String(pair?.target ?? '').trim();
      if (!source || !target || !ids.has(source)) continue;
      if (seen.has(source)) {
        throw new BpmEngineError('The step {{step}} has two pairs', { step: source });
      }
      seen.add(source);
      result.push({ source, target });
    }
    return result;
  }

  private async translated(problems: Map<string, Problem[]>, tr: Translate) {
    const result: Record<string, string[]> = {};
    for (const [id, list] of problems) {
      result[id] = await Promise.all(list.map((problem) => tr(problem.message, problem.values)));
    }
    return result;
  }

  /** The elements of both versions and the pairs made from the same IDs, which the manager may change. */
  async plan(process: Row, sourceId: string, targetId: string, tr: Translate = this.install) {
    const engine = await this.bpm.getEngine();
    const { source, target } = await this.definitions(engine, process, sourceId, targetId);
    const { sourceElements, targetElements } = await this.models(engine, process, source, target);
    const mappings = autoMapping(sourceElements, targetElements);
    const problems = mappingProblems(sourceElements, targetElements, mappings, target.version);
    return {
      source: { definitionId: source.id, version: source.version, elements: sourceElements },
      target: { definitionId: target.id, version: target.version, elements: targetElements },
      mappings,
      problems: await this.translated(problems, tr),
    };
  }

  private async pool<T, R>(items: T[], run: (item: T) => Promise<R>) {
    const results: R[] = new Array(items.length);
    let next = 0;
    const worker = async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await run(items[index]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.options.concurrency, items.length) }, worker));
    return results;
  }

  /**
   * Which open instances of the source version can move with these pairs, and why the others cannot: each element
   * where an instance waits now, read from the engine, needs a pair that follows the rules of the engine. Without a
   * choice of instances, the first maxInstances of a version with more are looked at, and a note says so.
   */
  private async check(
    process: Row,
    sourceId: string,
    targetId: string,
    givenMappings: unknown,
    instanceIds: unknown,
    tr: Translate,
  ) {
    const engine = await this.bpm.getEngine();
    const { source, target } = await this.definitions(engine, process, sourceId, targetId);
    const { sourceElements, targetElements } = await this.models(engine, process, source, target);
    const mappings = this.cleanMappings(givenMappings, sourceElements);
    const problems = mappingProblems(sourceElements, targetElements, mappings, target.version);
    const camunda8 = (await this.bpm.settings()).engine === 'camunda8';
    const max = this.options.maxInstances;
    const notes: string[] = [];
    let found: VersionInstance[] = await engine.versionInstances(source.id);
    if (Array.isArray(instanceIds) && instanceIds.length) {
      if (instanceIds.length > max) {
        throw new BpmEngineError('At most {{max}} instances move at once; choose fewer', { max });
      }
      const chosen = new Set(instanceIds.map(String));
      found = found.filter((instance) => chosen.has(instance.instanceId));
    } else if (found.length > max) {
      notes.push(
        await tr('Only the first {{max}} of {{count}} open instances are checked; move them, then preview the rest', {
          max,
          count: found.length,
        }),
      );
      found = found.slice(0, max);
    }
    const keys = await this.businessKeys(found.map((instance) => instance.instanceId));
    const names = new Map(sourceElements.map((element) => [element.id, element.name || element.id]));
    const items: PreviewItem[] = await this.pool(found, async ({ instanceId, suspended }) => {
      const item: PreviewItem = { instanceId, businessKey: keys.get(instanceId) ?? null, steps: [], reasons: [] };
      let active: string[];
      try {
        active = await engine.activeElements(instanceId);
      } catch (error) {
        // One instance the engine does not answer for stays where it is; the others are still looked at.
        item.reasons.push(
          await tr('The engine did not say where the instance waits: {{message}}', {
            message: await wordsOf(error, tr),
          }),
        );
        return item;
      }
      item.steps = active.filter((id) => names.has(id)).map((id) => names.get(id));
      if (!active.length) item.reasons.push(await tr('The instance no longer runs'));
      // Camunda 8 refuses to move a suspended instance; Operaton moves it, and it stays suspended.
      if (suspended && camunda8) item.reasons.push(await tr('The instance is suspended; resume it, then move it'));
      item.reasons.push(
        ...(await Promise.all(
          instanceProblems(active, sourceElements, targetElements, mappings, problems, target.version).map((p) =>
            tr(p.message, p.values),
          ),
        )),
      );
      return item;
    });
    if (camunda8) {
      notes.push(
        await tr('Open user tasks go to the assignee the new version gives them; the current assignee is not kept'),
        await tr('The instances that a call activity started stay on their own version'),
      );
    }
    return { source, target, sourceElements, mappings, problems, items, notes };
  }

  /** Which open instances of the source version can move with these pairs, and why the others cannot. */
  async preview(
    process: Row,
    sourceId: string,
    targetId: string,
    givenMappings: unknown,
    instanceIds?: unknown,
    tr: Translate = this.install,
  ) {
    const checked = await this.check(process, sourceId, targetId, givenMappings, instanceIds, tr);
    return {
      source: { definitionId: checked.source.id, version: checked.source.version },
      target: { definitionId: checked.target.id, version: checked.target.version },
      mappings: checked.mappings,
      problems: await this.translated(checked.problems, tr),
      total: checked.items.length,
      migratable: checked.items.filter((item) => !item.reasons.length),
      blocked: checked.items.filter((item) => item.reasons.length),
      notes: checked.notes,
    };
  }

  private async businessKeys(ids: string[]) {
    if (!ids.length) return new Map<string, string | null>();
    const rows: Row[] = await this.db
      .getRepository(INSTANCES_COLLECTION)
      .find({ filter: { builder: 'camunda', instanceId: { $in: ids } }, fields: ['instanceId', 'businessKey'] });
    return new Map(rows.map((row) => [String(row.get('instanceId')), row.get('businessKey') ?? null]));
  }

  /**
   * Moves the instances of the source version that can move with these pairs: the chosen ones, which the page sends
   * as the preview showed them, or all of them. The others stay where they are with their reasons. Returns the row of
   * the migration, which is still running: the move goes on after the answer. One move of a version runs at a time.
   */
  async migrate(
    process: Row,
    sourceId: string,
    targetId: string,
    mappings: unknown,
    instanceIds: unknown,
    userId: unknown,
    tr: Translate = this.install,
  ) {
    const checked = await this.check(process, sourceId, targetId, mappings, instanceIds, tr);
    const migratable = checked.items.filter((item) => !item.reasons.length);
    const blocked = checked.items.filter((item) => item.reasons.length);
    if (!migratable.length) {
      throw new BpmEngineError('No instance of version {{version}} can move with these pairs', {
        version: checked.source.version,
      });
    }
    const results: Item[] = [
      ...migratable.map((item) => ({
        instanceId: item.instanceId,
        businessKey: item.businessKey,
        status: 'pending' as const,
        error: null,
      })),
      ...blocked.map((item) => ({
        instanceId: item.instanceId,
        businessKey: item.businessKey,
        status: 'skipped' as const,
        error: item.reasons.join('\n'),
      })),
    ];
    // A second move of the same version at once would take the same instances.
    const row: Row = await this.bpm.app.lockManager.runExclusive(
      `bpm-migrate:${checked.source.id}`,
      async () => {
        const busy: Row = await this.migrations.findOne({
          filter: { sourceDefinitionId: checked.source.id, status: 'running' },
        });
        if (busy) {
          throw new BpmEngineError(
            'Instances of version {{version}} are moving now; wait until that move ends',
            { version: checked.source.version },
            409,
          );
        }
        return this.migrations.create({
          values: {
            processId: process.get('id'),
            processKey: process.get('key'),
            sourceDefinitionId: checked.source.id,
            sourceVersion: checked.source.version,
            targetDefinitionId: checked.target.id,
            targetVersion: checked.target.version,
            mappings: checked.mappings,
            status: 'running',
            total: results.length,
            migrated: 0,
            failed: 0,
            skipped: blocked.length,
            results,
          },
          // createdBy comes from the request's user.
          context: { state: { currentUser: userId ? { id: userId } : null } },
        });
      },
      10 * 1000,
    );
    const plan: MigrationPlan = {
      sourceDefinitionId: checked.source.id,
      targetDefinitionId: checked.target.id,
      mappings: enginePairs(checked.sourceElements, checked.mappings, checked.problems),
    };
    const ids = migratable.map((item) => item.instanceId);
    const work = this.run(row, plan, ids, userId, blocked.length, tr).catch((error) => {
      this.bpm.app.logger.warn(`bpm: the migration ${row.get('id')} stopped: ${engineMessage(error)}`, {
        module: 'bpm',
      });
    });
    this.working.add(work);
    work.finally(() => this.working.delete(work));
    return this.migrations.findOne({ filterByTk: row.get('id') });
  }

  /** The engine's part of a move, after the answer to the request. */
  private async run(row: Row, plan: MigrationPlan, ids: string[], userId: unknown, skipped: number, tr: Translate) {
    const engine = await this.bpm.getEngine();
    let answer: { batchId: string | null; results: MigrationResult[] };
    try {
      answer = await this.bpm.events.track(
        'migration.start',
        {
          processKey: row.get('processKey'),
          userId: (userId as string) ?? null,
          detail: {
            migrationId: row.get('id'),
            from: row.get('sourceVersion'),
            to: row.get('targetVersion'),
            instances: ids.length,
            skipped,
          },
        },
        // Operaton tells its results as they come, so the page shows how far it is.
        () =>
          engine.migrate(plan, ids, async (results) => {
            await this.note(row, results);
          }),
        { after: (result) => ({ detail: { migrationId: row.get('id'), batchId: result.batchId } }) },
      );
    } catch (error) {
      const message = await wordsOf(error, tr);
      if (refused(error)) {
        // A clear no: the engine took none of them, and each one failed with its word.
        await this.finish(
          row,
          ids.map((instanceId) => ({ instanceId, ok: false, error: message })),
          message,
        );
      } else {
        // No clear answer: the engine may be moving them, which their versions tell later.
        await this.note(
          row,
          ids.map((instanceId) => ({ instanceId, ok: false, error: message, unsure: true })),
          message,
        );
      }
      return;
    }
    if (answer.batchId) {
      await this.migrations.update({ filterByTk: row.get('id'), values: { batchId: answer.batchId } });
      await this.note(row, answer.results);
      this.poll().catch(() => undefined);
    } else if (answer.results.some((result) => result.unsure)) {
      await this.note(row, answer.results);
    } else {
      await this.finish(row, answer.results);
    }
  }

  /** Resolves when the moves this app instance runs now are done. */
  async idle() {
    while (this.working.size) await Promise.all([...this.working]);
  }

  /** One writer at a time for the row of a migration, across the app instances of a cluster. */
  private exclusive<T>(row: Row, run: () => Promise<T>) {
    return this.bpm.app.lockManager.runExclusive(`bpm-migration:${row.get('id')}`, run, 60 * 1000);
  }

  /** Writes the results that came so far to the row, the history and bpmEvents, once for each instance. */
  private note(row: Row, results: MigrationResult[], error?: string | null) {
    return this.exclusive(row, () => this.write(row, results, error));
  }

  /**
   * The writing of note(), by the one that holds the row: nothing once the migration is done. An unclear result
   * keeps the instance pending with the engine's words; `error` undefined keeps the row's own.
   */
  private async write(row: Row, results: MigrationResult[], error?: string | null, checked = false) {
    const fresh: Row = await this.migrations.findOne({ filterByTk: row.get('id') });
    if (!fresh || fresh.get('status') !== 'running') return null;
    const items: Item[] = (fresh.get('results') || []).map((item: Item) => ({ ...item }));
    const byId = new Map(items.map((item) => [item.instanceId, item]));
    const changed: Item[] = [];
    let dirty = checked || (error !== undefined && (error ?? null) !== (fresh.get('error') ?? null));
    for (const result of results) {
      const item = byId.get(result.instanceId);
      if (!item || item.status !== 'pending') continue;
      if (result.unsure) {
        if (item.error !== result.error) dirty = true;
        item.error = result.error;
        continue;
      }
      item.status = result.ok ? 'migrated' : 'failed';
      item.error = result.ok ? null : result.error || error || null;
      changed.push(item);
    }
    if (!changed.length && !dirty) return { fresh, items };
    const count = (status: Item['status']) => items.filter((item) => item.status === status).length;
    await this.migrations.update({
      filterByTk: row.get('id'),
      values: {
        results: items,
        migrated: count('migrated'),
        failed: count('failed'),
        ...(error !== undefined ? { error } : {}),
        ...(checked ? { checkedAt: new Date() } : {}),
      },
    });
    const fields = (item: Item) => ({
      processKey: fresh.get('processKey'),
      businessKey: item.businessKey,
      instanceId: item.instanceId,
      userId: fresh.get('createdById') ?? null,
      detail: {
        migrationId: fresh.get('id'),
        from: fresh.get('sourceVersion'),
        to: fresh.get('targetVersion'),
        batchId: fresh.get('batchId') ?? null,
      },
    });
    for (const item of changed) {
      // The history of the instance (STORY-098) tells who moved it, or why it stayed.
      await this.db.getRepository(HISTORY_COLLECTION).create({
        values: {
          builder: 'camunda',
          instanceId: item.instanceId,
          kind: 'migrate',
          userId: fresh.get('createdById') ?? null,
          reason: item.status === 'migrated' ? null : item.error,
          detail: {
            migrationId: fresh.get('id'),
            from: fresh.get('sourceVersion'),
            to: fresh.get('targetVersion'),
            ok: item.status === 'migrated',
          },
        },
      });
      if (item.status === 'migrated') {
        await this.bpm.events.note('instance.migrate', fields(item));
        // The row of the instance takes its new version and steps, once the engine's searches have the move.
        this.bpm.registry.later('camunda', item.instanceId);
      } else {
        await this.bpm.events.fail('instance.migrate', fields(item), new Error(item.error || '-'));
      }
    }
    return { fresh, items };
  }

  /** The last results, and the instances the engine said nothing of as failed; then the row is done. */
  private finish(row: Row, results: MigrationResult[], error?: string | null) {
    return this.exclusive(row, async () => {
      const written = await this.write(row, results, error);
      if (!written) return;
      let { items } = written;
      const left = items.filter((item) => item.status === 'pending');
      if (left.length) {
        const fallback = await this.bpm.translate('The engine did not move the instance');
        const last = await this.write(
          row,
          left.map((item) => ({ instanceId: item.instanceId, ok: false, error: item.error || error || fallback })),
        );
        items = last?.items ?? items;
      }
      const migrated = items.filter((item) => item.status === 'migrated').length;
      const status = migrated === items.length ? 'completed' : migrated ? 'partial' : 'failed';
      await this.migrations.update({ filterByTk: row.get('id'), values: { status, finishedAt: new Date() } });
      await this.bpm.events.note('migration.finish', {
        processKey: row.get('processKey'),
        userId: written.fresh.get('createdById') ?? null,
        detail: {
          migrationId: row.get('id'),
          status,
          migrated,
          failed: items.filter((item) => item.status === 'failed').length,
          skipped: items.filter((item) => item.status === 'skipped').length,
        },
      });
    });
  }

  /**
   * The instances of a migration that are still pending, by their versions now: on the target, they moved; still on
   * the source, they did not, which is final at once for Operaton and after deadlineMs for Camunda 8, whose batch may
   * still be moving them. One that ended is moved if it ended on the target.
   */
  private async verify(row: Row, final: boolean) {
    const engine = await this.bpm.getEngine();
    const pending = ((row.get('results') || []) as Item[]).filter((item) => item.status === 'pending');
    const results: MigrationResult[] = [];
    if (pending.length) {
      const [onSource, onTarget] = await Promise.all([
        engine.versionInstances(row.get('sourceDefinitionId')),
        engine.versionInstances(row.get('targetDefinitionId')),
      ]);
      const source = new Set(onSource.map((instance) => instance.instanceId));
      const target = new Set(onTarget.map((instance) => instance.instanceId));
      const ended = await this.bpm.translate('The instance ended before it moved');
      for (const item of pending) {
        if (target.has(item.instanceId)) {
          results.push({ instanceId: item.instanceId, ok: true, error: null });
        } else if (!source.has(item.instanceId)) {
          const found = await engine.getInstance(item.instanceId);
          if (found && Number(found.version) === Number(row.get('targetVersion'))) {
            results.push({ instanceId: item.instanceId, ok: true, error: null });
          } else if (final) {
            results.push({ instanceId: item.instanceId, ok: false, error: ended });
          }
        }
      }
    }
    if (final) await this.finish(row, results);
    else await this.exclusive(row, () => this.write(row, results, undefined, true));
  }

  /** One look at the migrations that still run; returns when it is done, a second call waits for the first. */
  poll() {
    if (!this.polling) {
      this.polling = this.pollOnce().finally(() => (this.polling = null));
    }
    return this.polling;
  }

  /** How long following the migrations stays with one app instance of a cluster without a round of it. */
  get leaseMs() {
    return Math.max(this.options.interval * 3, MIN_LEASE_MS);
  }

  private async pollOnce(now = Date.now()) {
    // In a cluster one app instance follows them, so each result is written once.
    if (!(await this.bpm.leases.hold(MIGRATIONS_LEASE, this.leaseMs))) return;
    const rows: Row[] = await this.migrations.find({ filter: { status: 'running' }, sort: ['id'] });
    if (!rows.length) return;
    const engine = await this.bpm.getEngine();
    const eventual = (await this.bpm.settings()).engine === 'camunda8';
    for (const row of rows) {
      try {
        const age = now - new Date(row.get('createdAt')).getTime();
        const idle = now - new Date(row.get('updatedAt')).getTime();
        if (row.get('batchId')) {
          const batch = await engine.migrationBatch(row.get('batchId'));
          if (batch.done) await this.finish(row, batch.results, batch.error ?? null);
          // A batch the engine never shows is looked at by the instances' versions.
          else if (batch.missing && age > this.options.deadlineMs) await this.verify(row, true);
          else await this.note(row, batch.results);
        } else if (idle > this.options.staleMs) {
          await this.verify(row, !eventual || age > this.options.deadlineMs);
        }
      } catch (error) {
        this.bpm.app.logger.warn(`bpm: the migration ${row.get('id')} could not be followed: ${engineMessage(error)}`, {
          module: 'bpm',
        });
      }
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.tick(0);
  }

  stop() {
    const wasRunning = this.running;
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    // Another app instance follows them at its next round, not once the lease runs out.
    if (wasRunning) this.bpm.leases.release(MIGRATIONS_LEASE).catch(() => undefined);
  }

  private tick(ms: number) {
    if (!this.running) return;
    this.timer = setTimeout(async () => {
      try {
        await this.poll();
      } catch (error) {
        this.bpm.app.logger.warn(`bpm: the migrations could not be followed: ${(error as Error).message}`, {
          module: 'bpm',
        });
      }
      this.tick(this.options.interval);
    }, ms);
    this.timer.unref?.();
  }
}
