import { engineMessage } from './camunda8';
import { BpmEngine, BpmEngineError, MigrationMapping, MigrationResult, ProcessDefinition } from './engine';
import { autoMapping, instanceProblems, mappingProblems, ModelElement, parseModel, Problem } from './migration';
import type { PluginBpmServer } from './plugin';
import { HISTORY_COLLECTION } from './instances';
import { INSTANCES_COLLECTION, OPEN_STATUSES, PROCESSES_COLLECTION } from './registry';

export const MIGRATIONS_COLLECTION = 'bpmMigrations';

export interface VersionsOptions {
  /** Milliseconds between two looks at the batch operations that still run. */
  interval: number;
  /** Instances asked about at the same time for a preview. */
  concurrency: number;
  /** The most instances one migration moves. */
  maxInstances: number;
}

const DEFAULTS: VersionsOptions = { interval: 3000, concurrency: 8, maxInstances: 5000 };

type Row = { get(name: string): any; toJSON(): Record<string, any> };
/** Puts a message into words: the language of the request when there is one, else the install's. */
export type Translate = (message: string, values?: Record<string, unknown>) => Promise<string> | string;

interface Item {
  instanceId: string;
  businessKey: string | null;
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

const versionsOf = (row: Row): number[] =>
  (Array.isArray(row.get('stoppedVersions')) ? row.get('stoppedVersions') : []).map(Number);

/**
 * The versions of a process and the migration of open instances between them (STORY-105). Camunda 8 moves several
 * instances in a batch operation of its own; the plugin follows it here and writes each result to bpmEvents and to the
 * row of the migration. A stopped version is the plugin's own: the outbox refuses a start while the latest version is
 * stopped.
 */
export class BpmVersions {
  options: VersionsOptions;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private polling: Promise<void> | null = null;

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
    const now = new Set(versionsOf(process));
    if (stopped) now.add(version);
    else now.delete(version);
    const stoppedVersions = [...now].sort((a, b) => a - b);
    await this.db
      .getRepository(PROCESSES_COLLECTION)
      .update({ filterByTk: process.get('id'), values: { stoppedVersions } });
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
   * where an instance waits now, read from the engine, needs a pair that follows the rules of the engine.
   */
  async preview(
    process: Row,
    sourceId: string,
    targetId: string,
    givenMappings: unknown,
    instanceIds?: unknown,
    tr: Translate = this.install,
  ) {
    const engine = await this.bpm.getEngine();
    const { source, target } = await this.definitions(engine, process, sourceId, targetId);
    const { sourceElements, targetElements } = await this.models(engine, process, source, target);
    const mappings = this.cleanMappings(givenMappings, sourceElements);
    const problems = mappingProblems(sourceElements, targetElements, mappings, target.version);
    let ids = await engine.versionInstances(source.id);
    if (Array.isArray(instanceIds) && instanceIds.length) {
      const chosen = new Set(instanceIds.map(String));
      ids = ids.filter((id) => chosen.has(id));
    }
    if (ids.length > this.options.maxInstances) {
      throw new BpmEngineError('At most {{max}} instances move at once; choose fewer', {
        max: this.options.maxInstances,
      });
    }
    const keys = await this.businessKeys(ids);
    const names = new Map(sourceElements.map((element) => [element.id, element.name || element.id]));
    const items: PreviewItem[] = await this.pool(ids, async (instanceId) => {
      const active = await engine.activeElements(instanceId);
      const reasons = active.length
        ? await Promise.all(
            instanceProblems(active, sourceElements, targetElements, mappings, problems, target.version).map((p) =>
              tr(p.message, p.values),
            ),
          )
        : [await tr('The instance no longer runs')];
      return {
        instanceId,
        businessKey: keys.get(instanceId) ?? null,
        steps: active.filter((id) => names.has(id)).map((id) => names.get(id)),
        reasons,
      };
    });
    const notes =
      (await this.bpm.settings()).engine === 'camunda8'
        ? [
            await tr('Open user tasks go to the assignee the new version gives them; the current assignee is not kept'),
            await tr('The instances that a call activity started stay on their own version'),
          ]
        : [];
    return {
      source: { definitionId: source.id, version: source.version },
      target: { definitionId: target.id, version: target.version },
      mappings,
      problems: await this.translated(problems, tr),
      total: items.length,
      migratable: items.filter((item) => !item.reasons.length),
      blocked: items.filter((item) => item.reasons.length),
      notes,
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
   * Moves the open instances of the source version that the preview lets move, now: the others stay where they are
   * with their reasons. Returns the row of the migration, which a batch of Camunda 8 completes later.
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
    const preview = await this.preview(process, sourceId, targetId, mappings, instanceIds, tr);
    if (!preview.migratable.length) {
      throw new BpmEngineError('No instance of version {{version}} can move with these pairs', {
        version: preview.source.version,
      });
    }
    const results: Item[] = [
      ...preview.migratable.map((item) => ({
        instanceId: item.instanceId,
        businessKey: item.businessKey,
        status: 'pending' as const,
        error: null,
      })),
      ...preview.blocked.map((item) => ({
        instanceId: item.instanceId,
        businessKey: item.businessKey,
        status: 'skipped' as const,
        error: item.reasons.join('\n'),
      })),
    ];
    const row: Row = await this.migrations.create({
      values: {
        processId: process.get('id'),
        processKey: process.get('key'),
        sourceDefinitionId: preview.source.definitionId,
        sourceVersion: preview.source.version,
        targetDefinitionId: preview.target.definitionId,
        targetVersion: preview.target.version,
        mappings: preview.mappings,
        status: 'running',
        total: results.length,
        migrated: 0,
        failed: 0,
        skipped: preview.blocked.length,
        results,
      },
      // createdBy comes from the request's user.
      context: { state: { currentUser: userId ? { id: userId } : null } },
    });
    const engine = await this.bpm.getEngine();
    const plan = {
      sourceDefinitionId: preview.source.definitionId,
      targetDefinitionId: preview.target.definitionId,
      mappings: preview.mappings,
    };
    const ids = preview.migratable.map((item) => item.instanceId);
    let answer: { batchId: string | null; results: MigrationResult[] };
    try {
      answer = await this.bpm.events.track(
        'migration.start',
        {
          processKey: process.get('key'),
          userId: (userId as string) ?? null,
          detail: {
            migrationId: row.get('id'),
            from: preview.source.version,
            to: preview.target.version,
            instances: ids.length,
            skipped: preview.blocked.length,
          },
        },
        () => engine.migrate(plan, ids),
        { after: (result) => ({ detail: { migrationId: row.get('id'), batchId: result.batchId } }) },
      );
    } catch (error) {
      // The engine took none of them: every one failed with its word.
      const message =
        error instanceof BpmEngineError && error.values.message === undefined
          ? await tr(error.message, error.values)
          : engineMessage(error);
      await this.finish(
        row,
        ids.map((instanceId) => ({ instanceId, ok: false, error: message })),
        message,
      );
      return this.migrations.findOne({ filterByTk: row.get('id') });
    }
    if (answer.batchId) {
      await this.migrations.update({ filterByTk: row.get('id'), values: { batchId: answer.batchId } });
      await this.note(row, answer.results);
      this.poll().catch(() => undefined);
    } else {
      await this.finish(row, answer.results);
    }
    return this.migrations.findOne({ filterByTk: row.get('id') });
  }

  /** Writes the results that came so far to the row and to bpmEvents, once for each instance. */
  private async note(row: Row, results: MigrationResult[], error: string | null = null) {
    const fresh: Row = await this.migrations.findOne({ filterByTk: row.get('id') });
    const items: Item[] = (fresh.get('results') || []).map((item: Item) => ({ ...item }));
    const byId = new Map(items.map((item) => [item.instanceId, item]));
    const changed: Item[] = [];
    for (const result of results) {
      const item = byId.get(result.instanceId);
      if (!item || item.status !== 'pending') continue;
      item.status = result.ok ? 'migrated' : 'failed';
      item.error = result.ok ? null : result.error || error;
      changed.push(item);
    }
    const count = (status: Item['status']) => items.filter((item) => item.status === status).length;
    await this.migrations.update({
      filterByTk: row.get('id'),
      values: { results: items, migrated: count('migrated'), failed: count('failed'), error },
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
        // The row of the instance takes its new version and steps.
        this.bpm.registry.later('camunda', item.instanceId, 1000);
      } else {
        await this.bpm.events.fail('instance.migrate', fields(item), new Error(item.error || '-'));
      }
    }
    return items;
  }

  /** The last results, and the instances the engine said nothing of as failed; then the row is done. */
  private async finish(row: Row, results: MigrationResult[], error: string | null = null) {
    let items = await this.note(row, results, error);
    const left = items.filter((item) => item.status === 'pending');
    if (left.length) {
      const message = error || (await this.bpm.translate('The engine did not move the instance'));
      items = await this.note(
        row,
        left.map((item) => ({ instanceId: item.instanceId, ok: false, error: message })),
        error,
      );
    }
    const migrated = items.filter((item) => item.status === 'migrated').length;
    const status = migrated === items.length ? 'completed' : migrated ? 'partial' : 'failed';
    await this.migrations.update({ filterByTk: row.get('id'), values: { status, finishedAt: new Date() } });
    await this.bpm.events.note('migration.finish', {
      processKey: row.get('processKey'),
      userId: row.get('createdById') ?? null,
      detail: {
        migrationId: row.get('id'),
        status,
        migrated,
        failed: items.filter((item) => item.status === 'failed').length,
        skipped: items.filter((item) => item.status === 'skipped').length,
      },
    });
  }

  /** One look at the batches that still run; returns when it is done, a second call waits for the first. */
  poll() {
    if (!this.polling) {
      this.polling = this.pollOnce().finally(() => (this.polling = null));
    }
    return this.polling;
  }

  private async pollOnce() {
    const rows: Row[] = await this.migrations.find({ filter: { status: 'running', batchId: { $ne: null } } });
    if (!rows.length) return;
    const engine = await this.bpm.getEngine();
    for (const row of rows) {
      try {
        const batch = await engine.migrationBatch(row.get('batchId'));
        if (batch.done) await this.finish(row, batch.results, batch.error ?? null);
        else await this.note(row, batch.results);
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
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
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
  }
}
