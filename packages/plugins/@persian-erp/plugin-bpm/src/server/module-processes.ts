import { Op } from '@nocobase/database';
import { abortExecution, EXECUTION_STATUS, getExecutionLockKey } from '@nocobase/plugin-workflow';
import type { Transaction } from 'sequelize';
import { BpmEngineError } from './engine';
import { formIdOf, isFormName, isModelName, ModelFile, processIdsOf } from './models';
import type { PluginBpmServer } from './plugin';
import { Builder, BUILDERS, INSTANCES_COLLECTION, OPEN_STATUSES, PROCESSES_COLLECTION } from './registry';

/**
 * A process of an ERP module (STORY-106), as plugin-modules reads and writes it: a row of bpmProcesses, with the
 * model and forms of a BPMN process. The workflow of a NocoBase process travels in the module's own workflows.
 */
export interface ModuleProcess {
  builder: Builder;
  key: string;
  title: string;
  category: string | null;
  description: string;
  enabled: boolean;
  deadlines: Record<string, string>;
  /** The roles that may start it; plugin-modules keeps only the module's own. */
  startRoles: string[];
  /** The schemaUid of its menu item; plugin-modules turns it into the ref of a route of the module. */
  menuSchemaUid: string | null;
  /** The version of the model on the install it was read from: the engine's, or the number of workflow versions. */
  version: number | null;
  /** The BPMN model and the Camunda forms it links to; BPMN processes only. */
  model?: { files: ModelFile[] };
}

/** A problem as a message of plugin-modules and its values, which plugin-modules translates. */
export interface ModuleProcessProblem {
  message: string;
  values?: Record<string, string | number>;
}

/** Stops an import, upgrade or removal of a module with the problems found, before or instead of a change. */
export class ModuleProcessError extends Error {
  constructor(public readonly problems: ModuleProcessProblem[]) {
    super(problems.map((problem) => problem.message).join('; '));
  }
}

/** An instance still open, by what ran it. */
export interface OpenInstance {
  builder: Builder;
  key: string;
  title: string;
  open: number;
}

type Row = { get(name: string): any; toJSON(): Record<string, any> };

// An execution of NocoBase in one of these still runs.
const OPEN_EXECUTION = { [Op.or]: [EXECUTION_STATUS.QUEUEING, EXECUTION_STATUS.STARTED].map((status) => ({ status })) };
// What NocoBase keeps as the reason of an execution aborted with its module.
const EXECUTION_REASON = 'module_remove';

const id = (process: { builder: string; key: string }) => `${process.builder}:${process.key}`;

/**
 * The processes of ERP modules (STORY-106, decisions 0005 and 0006): what a module export carries, the checks and
 * writes of an import or upgrade, the deployment of BPMN models, and the open instances a removal cancels. A process
 * belongs to a module when its row names the module, or when it is a NocoBase process of one of the module's
 * workflows.
 */
export class BpmModuleProcesses {
  constructor(private bpm: PluginBpmServer) {}

  private get db() {
    return this.bpm.db;
  }

  private get repository() {
    return this.db.getRepository(PROCESSES_COLLECTION);
  }

  async rows(moduleKey: string, workflowKeys: string[], transaction?: Transaction): Promise<Row[]> {
    return this.repository.find({
      filter: {
        $or: [
          { module: moduleKey },
          ...(workflowKeys.length ? [{ builder: 'nocobase', key: { $in: workflowKeys } }] : []),
        ],
      },
      appends: ['startRoles'],
      sort: ['builder', 'key'],
      transaction,
    });
  }

  /** The processes of a module for its export; a BPMN process whose model was not deployed from here stops it. */
  async read(moduleKey: string, workflowKeys: string[]) {
    const processes: ModuleProcess[] = [];
    const problems: ModuleProcessProblem[] = [];
    for (const row of await this.rows(moduleKey, workflowKeys)) {
      const key = row.get('key') as string;
      const builder = row.get('builder') as Builder;
      const process: ModuleProcess = {
        builder,
        key,
        title: row.get('title') || key,
        category: row.get('category') || null,
        description: row.get('description') || '',
        enabled: row.get('enabled') !== false,
        deadlines: row.get('deadlines') || {},
        startRoles: ((row.get('startRoles') || []) as Row[]).map((role) => role.get('name') as string).sort(),
        menuSchemaUid: row.get('menuSchemaUid') || null,
        version: null,
      };
      if (builder === 'nocobase') {
        if (!workflowKeys.includes(key)) {
          problems.push({ message: 'The process {{key}} runs a workflow that is not part of the module', values: { key } });
          continue;
        }
        process.version = await this.db.getRepository('workflows').count({ filter: { key } });
      } else {
        const found = await this.bpm.models.filesOf(key);
        if (!found) {
          problems.push({
            message: 'The BPMN model of the process {{key}} was not deployed from this install; deploy it again',
            values: { key },
          });
          continue;
        }
        for (const form of found.missingForms) {
          problems.push({
            message: 'The form {{form}} of the process {{key}} was not deployed from this install; deploy it again',
            values: { key, form },
          });
        }
        process.version = found.version;
        process.model = { files: found.files };
      }
      processes.push(process);
    }
    return { processes, problems };
  }

  /** The text of an engine error in the language of the install. */
  private async reason(error: unknown) {
    if (error instanceof BpmEngineError) return this.bpm.translate(error.message, error.values);
    return (error as Error)?.message || String(error);
  }

  /**
   * Checks the processes of a module file before anything is written: their shape, the processes already on this
   * install (other than `owned`, the module's own on an upgrade), and for the BPMN models in `deploy` (all of them
   * when not given) an engine that answers and takes them. Without an engine a BPMN process is refused; a NocoBase
   * process needs none.
   */
  async check(
    processes: ModuleProcess[],
    options: { workflowKeys: string[]; owned?: Set<string>; deploy?: Set<string> },
  ) {
    const problems: ModuleProcessProblem[] = [];
    const conflicts: string[] = [];
    const seen = new Set<string>();
    for (const process of processes) {
      const key = typeof process?.key === 'string' ? process.key : '';
      if (!BUILDERS.includes(process?.builder) || !key) {
        problems.push({ message: 'A process of the module file has no builder or key' });
        continue;
      }
      if (seen.has(id(process))) problems.push({ message: 'The process {{key}} is twice in the module file', values: { key } });
      seen.add(id(process));
      if (process.builder === 'nocobase' && !options.workflowKeys.includes(key)) {
        problems.push({ message: 'The process {{key}} runs a workflow that is not part of the module', values: { key } });
      }
      if (process.builder === 'camunda') {
        const files = process.model?.files || [];
        const models = files.filter((file) => isModelName(file?.name) && typeof file.content === 'string');
        if (!models.some((file) => processIdsOf(file.content).includes(key))) {
          problems.push({ message: 'The module file has no BPMN model of the process {{key}}', values: { key } });
        }
        if (files.some((file) => isFormName(file?.name) && formIdOf(file.content) === null)) {
          problems.push({ message: 'A form of the process {{key}} is not a Camunda form', values: { key } });
        }
      }
    }
    if (problems.length) return { problems, conflicts };

    const existing = processes.length
      ? await this.repository.find({
          filter: { $or: processes.map((process) => ({ builder: process.builder, key: process.key })) },
        })
      : [];
    for (const row of existing) {
      const name = id({ builder: row.get('builder'), key: row.get('key') });
      if (!options.owned?.has(name)) conflicts.push(row.get('key'));
    }

    const deploy = processes.filter(
      (process) => process.builder === 'camunda' && (!options.deploy || options.deploy.has(process.key)),
    );
    if (deploy.length) {
      const keys = deploy.map((process) => process.key).join(', ');
      const settings = await this.bpm.settings();
      if (!settings.url) {
        problems.push({
          message: 'This install has no BPMN engine, so the BPMN process {{keys}} of the module cannot be imported',
          values: { keys },
        });
      } else {
        const forms = deploy.filter((process) => process.model.files.some((file) => isFormName(file.name)));
        if (forms.length && settings.engine !== 'camunda8') {
          problems.push({
            message: 'The process {{keys}} has Camunda forms, which only Camunda 8 takes; this install runs {{engine}}',
            values: { keys: forms.map((process) => process.key).join(', '), engine: settings.engine },
          });
        }
        try {
          await (await this.bpm.getEngine()).version();
        } catch (error) {
          problems.push({
            message: 'The BPMN engine cannot be reached, so the BPMN process {{keys}} cannot be deployed: {{reason}}',
            values: { keys, reason: await this.reason(error) },
          });
        }
      }
    }
    return { problems, conflicts };
  }

  /**
   * Writes the rows of the processes of a module: new ones are made, the module's own are updated by builder and key.
   * Only start roles this install has are linked, so a role left out of the file is no error.
   */
  async write(moduleKey: string, processes: ModuleProcess[], transaction: Transaction) {
    for (const process of processes) {
      const roles = process.startRoles?.length
        ? (
            await this.db
              .getRepository('roles')
              .find({ filter: { name: { $in: process.startRoles } }, fields: ['name'], transaction })
          ).map((role: Row) => role.get('name') as string)
        : [];
      const values = {
        builder: process.builder,
        key: process.key,
        title: process.title || process.key,
        category: process.category ?? null,
        description: process.description ?? '',
        enabled: process.enabled !== false,
        deadlines: process.deadlines || {},
        menuSchemaUid: process.menuSchemaUid ?? null,
        module: moduleKey,
        startRoles: roles,
      };
      const row = await this.repository.findOne({ filter: { builder: process.builder, key: process.key }, transaction });
      if (row) await this.repository.update({ filterByTk: row.get('id'), values, transaction });
      else await this.repository.create({ values, transaction });
    }
  }

  /**
   * Deploys the BPMN models of these processes, each with its forms. The engine makes a new version only for a model
   * that changed; instances that run keep their own version. A deployment the engine refuses stops the import with
   * its reason; the files are kept in bpmModels inside the transaction.
   */
  async deploy(processes: ModuleProcess[], options: { transaction?: Transaction; userId?: unknown } = {}) {
    const deployed: { key: string; version: number | null }[] = [];
    for (const process of processes.filter((p) => p.builder === 'camunda')) {
      try {
        const deployment = await this.bpm.deployFiles(process.model.files, options);
        const version = deployment.processes.find((p) => p.key === process.key)?.version ?? null;
        deployed.push({ key: process.key, version });
      } catch (error) {
        throw new ModuleProcessError([
          {
            message: 'The BPMN model of the process {{key}} could not be deployed: {{reason}}',
            values: { key: process.key, reason: await this.reason(error) },
          },
        ]);
      }
    }
    return deployed;
  }

  /** Turns off processes a new version of the module no longer has; they keep their instances (decision 0006). */
  async disable(processes: { builder: string; key: string }[], transaction: Transaction) {
    for (const process of processes) {
      await this.repository.update({
        filter: { builder: process.builder, key: process.key },
        values: { enabled: false },
        transaction,
      });
    }
  }

  private async openExecutions(key: string) {
    return this.db.getModel('executions').findAll({ where: { key, ...OPEN_EXECUTION } });
  }

  /** The engine's running instances of a process with the rows still open, which may be ahead of a slow search. */
  private async openEngineInstances(row: Row, engineIds?: string[]) {
    const rows = await this.db.getRepository(INSTANCES_COLLECTION).find({
      filter: { builder: 'camunda', processKey: row.get('key'), status: { $in: OPEN_STATUSES } },
      fields: ['instanceId'],
    });
    return [...new Set([...(engineIds || []), ...rows.map((r: Row) => r.get('instanceId') as string)])];
  }

  /**
   * The open instances of the module's processes, for the preview of a removal: executions of NocoBase that run, and
   * running instances of the engine. When the engine cannot be asked, the instance table counts and `engineError`
   * says why.
   */
  async openInstances(moduleKey: string, workflowKeys: string[]) {
    const processes: OpenInstance[] = [];
    let engineError: string | null = null;
    for (const row of await this.rows(moduleKey, workflowKeys)) {
      const builder = row.get('builder') as Builder;
      const key = row.get('key') as string;
      let open: number;
      if (builder === 'nocobase') {
        open = (await this.openExecutions(key)).length;
      } else {
        let ids: string[] | undefined;
        try {
          ids = await (await this.bpm.getEngine()).activeInstances([key]);
        } catch (error) {
          engineError ||= await this.reason(error);
        }
        open = (await this.openEngineInstances(row, ids)).length;
      }
      processes.push({ builder, key, title: row.get('title') || key, open });
    }
    return { processes, engineError };
  }

  /**
   * Cancels the open instances of the module's processes before its removal, each logged in bpmEvents with the
   * reason «حذف ماژول»: executions of NocoBase are aborted as «cancel» of the execution page does, instances of the
   * engine are canceled there. Any failure stops the removal with how many were canceled so far.
   */
  async cancelOpen(moduleKey: string, workflowKeys: string[], options: { userId?: unknown } = {}) {
    const reason = await this.bpm.translate('Module removal');
    const detail = { reason, module: moduleKey };
    const userId = (options.userId as string) ?? null;
    let canceled = 0;
    const rows = await this.rows(moduleKey, workflowKeys);
    const workflow = this.bpm.app.pm.get('workflow') as any;
    for (const row of rows.filter((r) => r.get('builder') === 'nocobase')) {
      for (const execution of await this.openExecutions(row.get('key'))) {
        await this.bpm.app.lockManager.runExclusive(
          getExecutionLockKey(execution.get('id')),
          () => abortExecution(workflow, execution as any, { reason: EXECUTION_REASON }),
          60 * 1000,
        );
        await this.bpm.events.note('instance.cancel', {
          processKey: row.get('key'),
          instanceId: String(execution.get('id')),
          userId,
          detail,
        });
        canceled++;
      }
    }
    const engineRows = rows.filter((r) => r.get('builder') === 'camunda');
    if (!engineRows.length) return { canceled };
    const failed = async (error: unknown) =>
      new ModuleProcessError([
        {
          message: 'The open instances of the module could not be canceled: {{reason}}. {{count}} were canceled.',
          values: { reason: await this.reason(error), count: canceled },
        },
      ]);
    let engine;
    try {
      engine = await this.bpm.getEngine();
    } catch (error) {
      throw await failed(error);
    }
    for (const row of engineRows) {
      const key = row.get('key') as string;
      let ids: string[];
      try {
        ids = await this.openEngineInstances(row, await engine.activeInstances([key]));
      } catch (error) {
        throw await failed(error);
      }
      for (const instanceId of ids) {
        const instance = await this.db
          .getRepository(INSTANCES_COLLECTION)
          .findOne({ filter: { builder: 'camunda', instanceId } });
        try {
          await this.bpm.events.track(
            'instance.cancel',
            { processKey: key, businessKey: instance?.get('businessKey') ?? null, instanceId, userId, detail },
            () => engine.cancelInstance(instanceId, reason),
          );
        } catch (error) {
          throw await failed(error);
        }
        if (instance && OPEN_STATUSES.includes(instance.get('status'))) {
          await this.bpm.registry.upsert('camunda', instanceId, { status: 'canceled', endedAt: new Date() });
        }
        canceled++;
      }
    }
    return { canceled };
  }

  /** Deletes the rows of the module's processes with its removal; their instance rows stay for the reports. */
  async remove(moduleKey: string, workflowKeys: string[], transaction: Transaction) {
    const ids = (await this.rows(moduleKey, workflowKeys, transaction)).map((row) => row.get('id'));
    if (ids.length) await this.repository.destroy({ filterByTk: ids, transaction });
  }
}
