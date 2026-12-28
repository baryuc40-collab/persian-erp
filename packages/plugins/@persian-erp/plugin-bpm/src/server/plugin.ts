import type { Context, Next } from '@nocobase/actions';
import { Plugin } from '@nocobase/server';
import { randomUUID, timingSafeEqual } from 'crypto';
import type { Transaction } from 'sequelize';
import bpmAlertRulesCollection from './bpm-alert-rules-collection';
import bpmAlertsCollection from './bpm-alerts-collection';
import bpmCalendarsCollection from './bpm-calendars-collection';
import bpmEventsCollection from './bpm-events-collection';
import bpmHistoryCollection from './bpm-history-collection';
import bpmHolidaysCollection from './bpm-holidays-collection';
import bpmInstancesCollection from './bpm-instances-collection';
import bpmDesignsCollection from './bpm-designs-collection';
import bpmLeasesCollection from './bpm-leases-collection';
import bpmModelsCollection from './bpm-models-collection';
import bpmMigrationsCollection from './bpm-migrations-collection';
import bpmOutboxCollection from './bpm-outbox-collection';
import bpmProcessesCollection from './bpm-processes-collection';
import bpmSettingsCollection from './bpm-settings-collection';
import { DEFAULT_WEEK, isDateOnly, parseDuration, parseTimeOfDay, timeZoneName } from './calendar';
import { Camunda8Engine } from './camunda8';
import { BpmDeadlines, CALENDARS_COLLECTION, HOLIDAYS_COLLECTION } from './deadlines';
import { BpmDesigner, DEPLOY_SNIPPET, DESIGNS_COLLECTION } from './designer';
import { BpmEngine, BpmEngineError, EngineKind, ENGINES } from './engine';
import { BpmEvents, EventFields, EVENTS_COLLECTION, TrackOptions } from './events';
import { EngineSettings } from './http';
import { BpmInstances, HISTORY_COLLECTION, INSTANCES_SNIPPET, MANAGER_ACTIONS } from './instances';
import { BpmLeases, LEASES_COLLECTION } from './leases';
import { BpmMenu } from './menu';
import { MESSAGE_INSTRUCTION, SendMessageInstruction } from './message-instruction';
import {
  BpmModels,
  isDeployable,
  isFormName,
  isModelName,
  MAX_MODEL_BYTES,
  ModelFile,
  MODELS_COLLECTION,
} from './models';
import { BpmModuleProcesses } from './module-processes';
import { ALERT_RULES_COLLECTION, ALERTS_COLLECTION, BpmMonitor } from './monitor';
import { OperatonEngine } from './operaton';
import { BpmOutbox, OUTBOX_COLLECTION } from './outbox';
import { BpmMenus } from './menus';
import { BpmRequests, REQUESTS_RESOURCE } from './requests';
import { BpmProcessStats } from './processes';
import { BpmProcessPage } from './process-page';
import { BpmRegistry, BUILDERS, INSTANCES_COLLECTION, PROCESSES_COLLECTION } from './registry';
import { SERVICE_TASK_TRIGGER, ServiceTaskTrigger } from './service-task-trigger';
import { START_INSTRUCTION, StartProcessInstruction } from './start-instruction';
import { traces } from './trace';
import { TaskInbox, TASKS_RESOURCE } from './tasks';
import { BpmVersions, MIGRATIONS_COLLECTION } from './versions';
import { ServiceTaskWorker } from './worker';

export const BPM_RESOURCE = 'bpm';
export const BPM_SNIPPET = 'pm.bpm';
const NAMESPACE = '@persian-erp/plugin-bpm';
const SETTINGS_ID = 1;
// The actions of the resource bpm for administrators; bpm:deploy needs the snippet pm.bpm.deploy (STORY-103) and
// bpm:metrics a key of its own. The versions and their migration are STORY-105's.
const BPM_ACTIONS = [
  'getSettings',
  'saveSettings',
  'test',
  'processes',
  'monitor',
  'failures',
  'retryIncident',
  'connectMenu',
  'versions',
  'stopVersion',
  'migrationPlan',
  'migrationPreview',
  'migrate',
];
// The connection log and the outbox can be read, never changed through the API; outbox rows only by «send again» and
// «put aside».
const READ_ACTIONS = ['list', 'get', 'count', 'export'];
const API_ACTIONS: Record<string, string[]> = {
  [EVENTS_COLLECTION]: READ_ACTIONS,
  [OUTBOX_COLLECTION]: [...READ_ACTIONS, 'resend', 'discard'],
  // Kept by the plugin from the engine and the executions; «read again» compares one with its source now. The page
  // of one instance and the work of a process manager on it (STORY-098) are behind the snippet «manage instances».
  [INSTANCES_COLLECTION]: [...READ_ACTIONS, 'refresh', ...MANAGER_ACTIONS],
  // Written by the inbox and the work of a process manager (STORY-098).
  [HISTORY_COLLECTION]: READ_ACTIONS,
  // Opened and resolved by the monitor (STORY-099).
  [ALERTS_COLLECTION]: READ_ACTIONS,
  // One rule for each kind of alert, made by the plugin; an administrator changes them.
  [ALERT_RULES_COLLECTION]: [...READ_ACTIONS, 'update'],
  // Drafts of the process designer (STORY-103); «deploy» needs the snippet pm.bpm.deploy.
  [DESIGNS_COLLECTION]: [...READ_ACTIONS, 'create', 'update', 'destroy', 'validate', 'deploy'],
  // Taken and renewed by the app instances of a cluster.
  [LEASES_COLLECTION]: READ_ACTIONS,
  // The files of each deployment, kept by the plugin (STORY-106).
  [MODELS_COLLECTION]: READ_ACTIONS,
  // Made by «move to another version» (STORY-105) and completed from the engine's batch.
  [MIGRATIONS_COLLECTION]: READ_ACTIONS,
};
// Of these, the snippet pm.bpm leaves out what needs another one.
const DEPLOY_ACTIONS: Record<string, string[]> = { [DESIGNS_COLLECTION]: ['deploy'] };
const READ_ONLY_MESSAGES: Record<string, string> = {
  [EVENTS_COLLECTION]: 'The connection log is read-only',
  [OUTBOX_COLLECTION]: 'An outbox item can only be sent again or put aside',
  [INSTANCES_COLLECTION]: 'The process instances are kept by the plugin and are read-only',
  [HISTORY_COLLECTION]: 'The history of an instance is kept by the plugin and is read-only',
  [ALERTS_COLLECTION]: 'The alerts are kept by the monitor and are read-only',
  [ALERT_RULES_COLLECTION]: 'There is one alert rule for each kind; a rule can only be changed',
  [DESIGNS_COLLECTION]: 'A process model is saved, checked and deployed in the process designer',
  [LEASES_COLLECTION]: 'The leases of the timed work are kept by the plugin and are read-only',
  [MODELS_COLLECTION]: 'The deployed models are kept by the plugin and are read-only',
  [MIGRATIONS_COLLECTION]: 'The migrations are kept by the plugin and are read-only',
};
// «Try again» of an incident gives the service task this many tries at most.
const MAX_RETRIES = 10;
// The lease of the nightly work in a cluster: longer than the night's run, shorter than a day.
const NIGHTLY_LEASE = 'nightly';
const NIGHTLY_LEASE_MS = 12 * 60 * 60 * 1000;

export interface BpmConnection extends EngineSettings {
  engine: EngineKind;
}

const engineOf = (value: unknown): EngineKind | null =>
  ENGINES.includes(value as EngineKind) ? (value as EngineKind) : null;

export class PluginBpmServer extends Plugin {
  /** Builds the engine of the saved settings; another adapter can take its place in tests. */
  createEngine: (settings: BpmConnection) => BpmEngine = (settings) =>
    settings.engine === 'operaton'
      ? new OperatonEngine(settings)
      : new Camunda8Engine({ ...settings, healthUrl: process.env.BPM_ENGINE_HEALTH_URL || undefined });

  /**
   * The engine of the saved settings while they stay the same. Its caches must outlive a request: process names, and
   * the tasks completed here, which Camunda 8 keeps hidden while its searches catch up (decision 0008).
   */
  private current: { key: string; build: PluginBpmServer['createEngine']; engine: BpmEngine } | null = null;

  /** Runs the service tasks of the engine (STORY-081); off with BPM_WORKER=off. */
  /** Which app instance of a cluster runs the timed work: the look for changes, the monitoring, the nightly cleanup. */
  leases = new BpmLeases(this);

  worker = new ServiceTaskWorker(this, { interval: Number(process.env.BPM_WORKER_INTERVAL) || undefined });

  /** The connection log bpmEvents (STORY-093). */
  events = new BpmEvents(this);

  /** The outbox bpmOutbox for starts and messages the engine could not take (STORY-094). */
  outbox = new BpmOutbox(this, {
    interval: Number(process.env.BPM_OUTBOX_INTERVAL) || undefined,
    maxAttempts: Number(process.env.BPM_OUTBOX_MAX_ATTEMPTS) || undefined,
  });

  /** The processes and their instances, bpmProcesses and bpmInstances (STORY-095). */
  registry = new BpmRegistry(this, { interval: Number(process.env.BPM_SYNC_INTERVAL) || undefined });

  /** The monitoring, the alerts and the metrics (STORY-099); off with BPM_MONITOR=off. */
  monitor = new BpmMonitor(this, { interval: Number(process.env.BPM_MONITOR_INTERVAL) || undefined });

  /** The versions of a process and the migration of its instances, bpmMigrations (STORY-105). */
  versions = new BpmVersions(this, { interval: Number(process.env.BPM_MIGRATION_INTERVAL) || undefined });

  /** The deadlines of tasks on the working calendars and holidays, bpmCalendars and bpmHolidays (STORY-102). */
  deadlines = new BpmDeadlines(this);

  /** The task inbox, and the counter of its tasks in the task center of plugin-workflow (STORY-082, STORY-101). */
  inbox = new TaskInbox(this);

  /** The BPMN models of the process designer, bpmDesigns, and their deployment (STORY-103). */
  designer = new BpmDesigner(this);

  /** «Start a process», «My requests» and the process status of a record (STORY-100). */
  requests = new BpmRequests(this);

  /** The wizard «Connect to a menu» (STORY-100). */
  menus = new BpmMenus(this);

  /** The page of one instance and the work of a process manager on it, with bpmHistory (STORY-098). */
  instances = new BpmInstances(this);

  /** The model and form files deployed from this install, bpmModels (STORY-106). */
  models = new BpmModels(this);

  /** The processes of ERP modules, for plugin-modules to export, import, upgrade and remove (STORY-106). */
  moduleProcesses = new BpmModuleProcesses(this);

  /** The page of one process: its diagram with the numbers of each step, and its open instances (STORY-097). */
  processPage = new BpmProcessPage(this);

  /** The «Processes» menu, made on install, and the counts of its process management page (STORY-096). */
  menu = new BpmMenu(this);
  processStats = new BpmProcessStats(this);

  async install() {
    try {
      await this.menu.ensure();
    } catch (error) {
      this.app.logger.warn(`bpm: the processes menu could not be made: ${(error as Error).message}`, { module: 'bpm' });
    }
  }

  async beforeLoad() {
    this.db.collection(bpmSettingsCollection);
    this.db.collection(bpmEventsCollection);
    this.db.collection(bpmOutboxCollection);
    this.db.collection(bpmCalendarsCollection);
    this.db.collection(bpmHolidaysCollection);
    this.db.collection(bpmProcessesCollection);
    this.db.collection(bpmInstancesCollection);
    this.db.collection(bpmHistoryCollection);
    this.db.collection(bpmAlertRulesCollection);
    this.db.collection(bpmAlertsCollection);
    this.db.collection(bpmLeasesCollection);
    this.db.collection(bpmModelsCollection);
    this.db.collection(bpmDesignsCollection);
    this.db.collection(bpmMigrationsCollection);
    this.app.acl.registerSnippet({
      name: BPM_SNIPPET,
      actions: [
        ...BPM_ACTIONS.map((action) => `${BPM_RESOURCE}:${action}`),
        `${PROCESSES_COLLECTION}:*`,
        `${CALENDARS_COLLECTION}:*`,
        `${HOLIDAYS_COLLECTION}:*`,
        ...Object.entries(API_ACTIONS).flatMap(([name, actions]) =>
          actions
            .filter((action) => !DEPLOY_ACTIONS[name]?.includes(action))
            .filter((action) => !(name === INSTANCES_COLLECTION && MANAGER_ACTIONS.includes(action)))
            .map((action) => `${name}:${action}`),
        ),
      ],
    });
    // «Deploy processes»: a model or a file goes to the engine only with it (STORY-103). Roles with pm.* have it.
    this.app.acl.registerSnippet({
      name: DEPLOY_SNIPPET,
      actions: [
        `${BPM_RESOURCE}:deploy`,
        ...Object.entries(DEPLOY_ACTIONS).flatMap(([name, actions]) => actions.map((action) => `${name}:${action}`)),
      ],
    });
    // «Manage instances» (STORY-098): the page of one instance, with its history and connection log, and the work of a
    // process manager. A role without it gets 403 from these actions, also with the snippet above.
    this.app.acl.registerSnippet({
      name: INSTANCES_SNIPPET,
      actions: [
        ...MANAGER_ACTIONS.map((action) => `${INSTANCES_COLLECTION}:${action}`),
        ...READ_ACTIONS.map((action) => `${INSTANCES_COLLECTION}:${action}`),
        ...READ_ACTIONS.map((action) => `${HISTORY_COLLECTION}:${action}`),
        ...READ_ACTIONS.map((action) => `${EVENTS_COLLECTION}:${action}`),
      ],
    });
    // Open to every signed-in user; the actions return and accept only the user's own tasks (STORY-082).
    this.app.acl.allow(
      TASKS_RESOURCE,
      ['list', 'listMine', 'stats', 'get', 'claim', 'unclaim', 'complete'],
      'loggedIn',
    );
    // The same for the requests: each action checks the start roles of the process or who may see the instance.
    this.app.acl.allow(REQUESTS_RESOURCE, ['catalog', 'start', 'mine', 'status'], 'loggedIn');
    // For Prometheus, with the key of BPM_METRICS_KEY instead of a user; off while it is not set.
    this.app.acl.allow(BPM_RESOURCE, 'metrics', 'public');
    // A user whose roles may not read bpmInstances still reads the instances they started (STORY-095).
    this.app.acl.use(
      async (ctx: Context, next: Next) => {
        const { resourceName, actionName } = ctx.permission || {};
        const userId = ctx.state.currentUser?.id;
        if (
          resourceName === INSTANCES_COLLECTION &&
          ['list', 'get', 'count'].includes(actionName) &&
          !ctx.permission.can &&
          userId !== undefined &&
          userId !== null
        ) {
          ctx.permission.skip = true;
          ctx.action.mergeParams({ filter: { requesterId: userId } }, { filter: 'andMerge' });
        }
        await next();
      },
      { tag: 'bpm-own-instances', before: 'core' },
    );
  }

  async load() {
    // The workflow node of STORY-080 and the event of STORY-081, when the workflow plugin is on.
    const workflow = (this.app.pm.get('workflow') as unknown) as
      | {
          registerInstruction(type: string, instruction: unknown): void;
          registerTrigger(type: string, trigger: unknown): void;
        }
      | undefined;
    if (workflow) {
      workflow.registerInstruction(START_INSTRUCTION, new StartProcessInstruction(workflow as never, this));
      workflow.registerInstruction(MESSAGE_INSTRUCTION, new SendMessageInstruction(workflow as never, this));
      workflow.registerTrigger(SERVICE_TASK_TRIGGER, ServiceTaskTrigger);
      this.registry.listen();
      if (process.env.BPM_WORKER !== 'off') {
        for (const runner of [this.worker, this.outbox, this.registry]) {
          this.app.on('afterStart', () => runner.start());
          this.app.on('beforeStop', () => runner.stop());
          this.app.on('beforeDestroy', () => runner.stop());
        }
      }
    }
    // The migrations of STORY-105 are followed with or without the workflow plugin.
    if (process.env.BPM_WORKER !== 'off') {
      this.app.on('afterStart', () => this.versions.start());
      this.app.on('beforeStop', () => this.versions.stop());
      this.app.on('beforeDestroy', () => this.versions.stop());
    }

    // The rules and the in-app channel of the alerts on every start, then the monitoring round, which needs no workflow.
    this.app.on('afterStart', async () => {
      try {
        await this.monitor.ensureRules();
        await this.monitor.ensureChannel();
      } catch (error) {
        this.app.logger.warn(`bpm: the alert rules could not be set up: ${(error as Error).message}`, {
          module: 'bpm',
        });
      }
    });
    // The default working calendar on the first start, and its changes followed by the deadlines (STORY-102).
    this.deadlines.listen();
    this.app.on('afterStart', async () => {
      try {
        await this.deadlines.ensureDefault();
      } catch (error) {
        this.app.logger.warn(`bpm: the default working calendar could not be made: ${(error as Error).message}`, {
          module: 'bpm',
        });
      }
    });
    this.app.on('beforeStop', () => this.deadlines.stop());
    this.app.on('beforeDestroy', () => this.deadlines.stop());
    if (process.env.BPM_WORKER !== 'off' && process.env.BPM_MONITOR !== 'off') {
      this.app.on('afterStart', () => this.monitor.start());
      this.app.on('beforeStop', () => this.monitor.stop());
      this.app.on('beforeDestroy', () => this.monitor.stop());
    }

    this.app.on('afterStart', () => this.events.startCleanup());
    this.app.on('beforeStop', () => this.events.stopCleanup());
    this.app.on('beforeDestroy', () => this.events.stopCleanup());
    // Rows are written by the plugin alone, also for the root role.
    this.app.resourceManager.use(
      async (ctx: Context, next: Next) => {
        const { resourceName, actionName } = ctx.action || {};
        if (API_ACTIONS[resourceName] && !API_ACTIONS[resourceName].includes(actionName)) {
          ctx.throw(403, this.tr(ctx, READ_ONLY_MESSAGES[resourceName]));
        }
        if (resourceName === PROCESSES_COLLECTION && ['create', 'update'].includes(actionName)) {
          await this.checkProcess(ctx);
        }
        if (resourceName === CALENDARS_COLLECTION && ['create', 'update'].includes(actionName)) {
          await this.checkCalendar(ctx);
        }
        if (resourceName === HOLIDAYS_COLLECTION && ['create', 'update'].includes(actionName)) {
          await this.checkHoliday(ctx);
        }
        if (resourceName === ALERT_RULES_COLLECTION && actionName === 'update') this.checkAlertRule(ctx);
        if (resourceName === DESIGNS_COLLECTION && ['create', 'update'].includes(actionName)) {
          await this.designer.checkModel(ctx);
        }
        await next();
      },
      { tag: 'bpm-read-only', before: 'acl' },
    );
    // `bpmProcesses:list?stats=true`: each process with the counts of the process management page (STORY-096).
    this.app.resourceManager.use(
      async (ctx: Context, next: Next) => {
        await next();
        const { resourceName, actionName, params } = ctx.action || {};
        if (resourceName !== PROCESSES_COLLECTION || actionName !== 'list') return;
        if (![true, 'true', '1', 1].includes(params?.stats)) return;
        await this.addProcessStats(ctx);
      },
      { tag: 'bpm-process-stats', after: 'acl' },
    );
    this.app.resourceManager.registerActionHandlers({
      [`${OUTBOX_COLLECTION}:resend`]: (ctx: Context, next: Next) => this.outboxAction(ctx, next, 'resend'),
      [`${OUTBOX_COLLECTION}:discard`]: (ctx: Context, next: Next) => this.outboxAction(ctx, next, 'discard'),
      [`${INSTANCES_COLLECTION}:refresh`]: (ctx: Context, next: Next) => this.refreshInstanceAction(ctx, next),
      [`${DESIGNS_COLLECTION}:validate`]: (ctx: Context, next: Next) => this.designer.validateAction(ctx, next),
      [`${DESIGNS_COLLECTION}:deploy`]: (ctx: Context, next: Next) => this.designer.deployAction(ctx, next),
      ...Object.fromEntries(
        Object.entries(this.instances.actions).map(([name, action]) => [`${INSTANCES_COLLECTION}:${name}`, action]),
      ),
    });

    // Not a collection, so the resource is defined here with its actions.
    this.app.resourceManager.define({
      name: BPM_RESOURCE,
      actions: {
        getSettings: (ctx: Context, next: Next) => this.getSettingsAction(ctx, next),
        saveSettings: (ctx: Context, next: Next) => this.saveSettingsAction(ctx, next),
        test: (ctx: Context, next: Next) => this.testAction(ctx, next),
        processes: (ctx: Context, next: Next) => this.processesAction(ctx, next),
        deploy: (ctx: Context, next: Next) => this.deployAction(ctx, next),
        monitor: (ctx: Context, next: Next) => this.monitorAction(ctx, next),
        failures: (ctx: Context, next: Next) => this.failuresAction(ctx, next),
        retryIncident: (ctx: Context, next: Next) => this.retryIncidentAction(ctx, next),
        metrics: (ctx: Context, next: Next) => this.metricsAction(ctx, next),
        processDiagram: (ctx: Context, next: Next) => this.processDiagramAction(ctx, next),
        processInstances: (ctx: Context, next: Next) => this.processInstancesAction(ctx, next),
        connectMenu: async (ctx: Context, next: Next) => {
          ctx.body = await this.menus.connect(ctx, ctx.action.params.values || {});
          await next();
        },
        versions: (ctx: Context, next: Next) => this.versionsAction(ctx, next),
        stopVersion: (ctx: Context, next: Next) => this.stopVersionAction(ctx, next),
        migrationPlan: (ctx: Context, next: Next) => this.migrationAction(ctx, next, 'plan'),
        migrationPreview: (ctx: Context, next: Next) => this.migrationAction(ctx, next, 'preview'),
        migrate: (ctx: Context, next: Next) => this.migrationAction(ctx, next, 'migrate'),
      },
    });
    this.app.resourceManager.define({ name: TASKS_RESOURCE, actions: this.inbox.actions });
    this.app.resourceManager.define({ name: REQUESTS_RESOURCE, actions: this.requests.actions });
    this.listenTasks();
  }

  /**
   * Keeps the counter of the task center (STORY-101) fresh: when the menu reads it, the signed-in user's count of
   * engine tasks is read first, waiting 3 seconds at most; and when an instance's open tasks change, its groups and
   * assignees are counted again.
   */
  private listenTasks() {
    this.app.resourceManager.use(
      async (ctx: Context, next: Next) => {
        const { resourceName, actionName } = ctx.action || {};
        const userId = ctx.state.currentUser?.id;
        if (resourceName === 'userWorkflowTasks' && actionName === 'listMine' && userId) {
          await this.inbox.freshStats(String(userId));
        }
        await next();
      },
      { tag: 'bpm-task-stats', after: 'acl' },
    );
    this.db.on(`${INSTANCES_COLLECTION}.afterSave`, (model: any) => {
      if (model.get('builder') !== 'camunda') return;
      if (!model.changed('assigneeId') && !model.changed('candidateGroups') && !model.changed('status')) return;
      const groups = [...(model.get('candidateGroups') || []), ...(model.previous('candidateGroups') || [])];
      const users = [model.get('assigneeId'), model.previous('assigneeId')].filter(Boolean).map(String);
      this.inbox.afterChange(users, [...new Set(groups)] as string[]).catch(() => undefined);
    });
    this.app.on('beforeStop', () => this.inbox.stop());
    this.app.on('beforeDestroy', () => this.inbox.stop());
  }

  /**
   * The connection settings: what the administrator saved, else BPM_ENGINE, BPM_ENGINE_URL, BPM_ENGINE_USERNAME and
   * BPM_ENGINE_PASSWORD from the environment (docker-compose.yml sets them for the bpm profile). The engine is Camunda 8
   * unless set otherwise; a connection saved before there was a choice (no engine in the row) is Operaton's.
   */
  async settings(): Promise<BpmConnection & { fromEnv: boolean }> {
    const row = await this.db.getRepository('bpmSettings').findOne({ filterByTk: SETTINGS_ID });
    const url = (row?.get('url') as string) || '';
    if (url) {
      return {
        engine: engineOf(row.get('engine')) || 'operaton',
        url,
        username: (row.get('username') as string) || '',
        password: (row.get('password') as string) || '',
        fromEnv: false,
      };
    }
    return {
      engine: engineOf(process.env.BPM_ENGINE) || 'camunda8',
      url: process.env.BPM_ENGINE_URL || '',
      username: process.env.BPM_ENGINE_USERNAME || '',
      password: process.env.BPM_ENGINE_PASSWORD || '',
      fromEnv: true,
    };
  }

  /** The engine to use, for this plugin and the ones built on it (STORY-080 and after). */
  async getEngine(): Promise<BpmEngine> {
    const settings = await this.settings();
    if (!settings.url) throw new BpmEngineError('The BPMN engine is not set up');
    const key = JSON.stringify([settings.engine, settings.url, settings.username, settings.password]);
    if (this.current?.key !== key || this.current.build !== this.createEngine) {
      this.current = { key, build: this.createEngine, engine: this.createEngine(settings) };
    }
    return this.current.engine;
  }

  /** A message in the language of the install (system settings), for results that are stored, not answered. */
  async translate(message: string, values: Record<string, unknown> = {}) {
    const settings = await this.db.getRepository('systemSettings')?.findOne();
    const lng = (settings?.get('appLang') as string) || (settings?.get('enabledLanguages') as string[])?.[0] || 'en-US';
    // NocoBase loads the texts of a language on the first request in it. Work that no request started, such as what the
    // plugin makes on start or the alerts of the monitor, loads them here, or the install's first messages are English.
    await this.app.localeManager.loadResourcesByLang(lng);
    return this.app.i18n.t(message, { ns: NAMESPACE, lng, ...values, interpolation: { escapeValue: false } });
  }

  // The messages go to the page as text and to logs, never into HTML, so values such as the engine's own message are
  // not escaped («'CREATE'», not «&#39;CREATE&#39;»).
  tr(ctx: Context, message: string, values: Record<string, unknown> = {}) {
    return ctx.t(message, { ns: NAMESPACE, ...values, interpolation: { escapeValue: false } });
  }

  /**
   * An exchange with the engine for a request: logged in bpmEvents with the user and a correlation ID, which the
   * answer carries as X-Correlation-Id (STORY-093). Engine errors become a 400 with the translated message; anything
   * else is a server error.
   */
  async withEngine<T>(
    ctx: Context,
    event: string,
    run: (engine: BpmEngine) => Promise<T>,
    fields: EventFields = {},
    options: TrackOptions<T> = {},
  ) {
    // One correlation ID for all the exchanges of a request.
    const correlationId: string = (ctx.state.bpmCorrelationId ||= randomUUID());
    ctx.set('X-Correlation-Id', correlationId);
    const userId = ctx.state.currentUser?.id ?? null;
    try {
      return await traces.run({ correlationId }, () =>
        this.events.track(event, { ...fields, userId }, async () => run(await this.getEngine()), options),
      );
    } catch (error) {
      if (error instanceof BpmEngineError) ctx.throw(400, this.tr(ctx, error.message, error.values));
      throw error;
    }
  }

  /**
   * The nightly work, by one app instance of a cluster: the first one whose timer fires takes the lease for half a day
   * and keeps it, so the others skip this night. Returns whether this instance ran it.
   */
  async nightly(now = new Date()) {
    if (!(await this.leases.hold(NIGHTLY_LEASE, NIGHTLY_LEASE_MS))) return false;
    await this.cleanup(now);
    return true;
  }

  /** Every night: the old rows of the connection log and the outbox, and the check of the open instances. */
  async cleanup(now = new Date()) {
    await this.events.cleanup(now);
    await this.outbox.cleanup(now);
    try {
      await this.registry.reconcile();
    } catch (error) {
      this.app.logger.warn(`bpm: the nightly check of the instances failed: ${(error as Error).message}`, {
        module: 'bpm',
      });
    }
  }

  /**
   * A process is a workflow of NocoBase, by the key all its versions share, or a process of the engine, by its ID in
   * the model; each one once. The title is the workflow's when none is given.
   */
  private async checkProcess(ctx: Context) {
    const values = (ctx.action.params.values || {}) as Record<string, unknown>;
    const current =
      ctx.action.actionName === 'update' && ctx.action.params.filterByTk
        ? await this.db.getRepository(PROCESSES_COLLECTION).findOne({ filterByTk: ctx.action.params.filterByTk })
        : null;
    const builder = (values.builder ?? current?.get('builder')) as string;
    const key = String(values.key ?? current?.get('key') ?? '').trim();
    if (!BUILDERS.includes(builder as never)) ctx.throw(400, this.tr(ctx, 'Choose NocoBase or BPMN as the builder'));
    if (!key) ctx.throw(400, this.tr(ctx, 'Choose the workflow or the BPMN process'));
    if (builder === 'nocobase') {
      const [workflow] = await this.db
        .getRepository('workflows')
        .find({ filter: { key }, sort: ['-current', '-id'], limit: 1 });
      if (!workflow) ctx.throw(400, this.tr(ctx, 'There is no workflow with the key {{key}}', { key }));
      if (!values.title && !current?.get('title')) values.title = workflow.get('title');
    } else if (!values.title && !current?.get('title')) {
      values.title = key;
    }
    const twin = await this.db.getRepository(PROCESSES_COLLECTION).findOne({ filter: { builder, key } });
    if (twin && String(twin.get('id')) !== String(current?.get('id'))) {
      ctx.throw(400, this.tr(ctx, 'This process is in the list already'));
    }
    values.key = key;
    // Stopped versions change only through «stop» and «let start again», which log who did it (STORY-105).
    delete values.stoppedVersions;
    if (typeof values.collection === 'string') values.collection = values.collection.trim() || null;
    if (values.collection && !this.db.getCollection(values.collection as string)) {
      ctx.throw(400, this.tr(ctx, 'There is no collection {{collection}}', { collection: String(values.collection) }));
    }
    if (values.deadlines !== undefined && values.deadlines !== null)
      values.deadlines = this.checkDeadlines(ctx, values);
    ctx.action.params.values = values;
  }

  /**
   * The deadlines of a process's steps: the ID of each step with a duration of working days and hours (STORY-102),
   * kept as P2D or PT4H; a step with an empty duration has none.
   */
  private checkDeadlines(ctx: Context, values: Record<string, unknown>) {
    const deadlines = values.deadlines;
    if (typeof deadlines !== 'object' || Array.isArray(deadlines)) {
      ctx.throw(400, this.tr(ctx, 'The deadlines must be the steps with their durations'));
    }
    const checked: Record<string, string> = {};
    for (const [step, duration] of Object.entries(deadlines as Record<string, unknown>)) {
      if (duration === null || duration === undefined || duration === '') continue;
      if (!step.trim() || !parseDuration(duration)) {
        ctx.throw(400, this.tr(ctx, 'The deadline of {{step}} is not a duration such as P2D or PT4H', { step }));
      }
      checked[step.trim()] = String(duration).trim().toUpperCase();
    }
    return checked;
  }

  /**
   * A working calendar has a time zone, at least one working day (0 for Sunday to 6 for Saturday) and a working day
   * that ends after it starts, at times HH:mm; an update keeps what it leaves out.
   */
  private async checkCalendar(ctx: Context) {
    const values = { ...(ctx.action.params.values || {}) } as Record<string, unknown>;
    const current =
      ctx.action.actionName === 'update' && ctx.action.params.filterByTk
        ? await this.db.getRepository(CALENDARS_COLLECTION).findOne({ filterByTk: ctx.action.params.filterByTk })
        : null;
    if (values.timeZone !== undefined) {
      const zone = timeZoneName(values.timeZone);
      if (!zone) ctx.throw(400, this.tr(ctx, 'There is no time zone {{zone}}', { zone: String(values.timeZone) }));
      values.timeZone = zone;
    }
    if (values.workingDays !== undefined) {
      const days = Array.isArray(values.workingDays) ? values.workingDays.map(Number) : [];
      if (!days.length || days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
        ctx.throw(400, this.tr(ctx, 'Choose at least one working day'));
      }
      values.workingDays = [...new Set(days)].sort((a, b) => a - b);
    }
    const minutes: Record<string, number> = {};
    for (const name of ['workStart', 'workEnd'] as const) {
      const given = values[name] !== undefined;
      const time = parseTimeOfDay(given ? values[name] : current?.get(name) ?? DEFAULT_WEEK[name]);
      if (time === null) ctx.throw(400, this.tr(ctx, 'The working hours must be times such as 08:00'));
      minutes[name] = time;
      if (given) values[name] = [Math.floor(time / 60), time % 60].map((n) => String(n).padStart(2, '0')).join(':');
    }
    if (minutes.workStart >= minutes.workEnd) ctx.throw(400, this.tr(ctx, 'The working day must end after it starts'));
    if (typeof values.title === 'string') values.title = values.title.trim();
    ctx.action.params.values = values;
  }

  /** A holiday is a date YYYY-MM-DD of the Gregorian calendar, once for each calendar (STORY-102). */
  private async checkHoliday(ctx: Context) {
    const values = { ...(ctx.action.params.values || {}) } as Record<string, unknown>;
    const repository = this.db.getRepository(HOLIDAYS_COLLECTION);
    const current =
      ctx.action.actionName === 'update' && ctx.action.params.filterByTk
        ? await repository.findOne({ filterByTk: ctx.action.params.filterByTk })
        : null;
    if (values.date !== undefined || !current) {
      const date = typeof values.date === 'string' ? values.date.trim() : '';
      if (!isDateOnly(date)) ctx.throw(400, this.tr(ctx, 'Enter the date of the holiday'));
      values.date = date;
    }
    if (typeof values.title === 'string') values.title = values.title.trim();
    const calendarId = values.calendarId !== undefined ? values.calendarId ?? null : current?.get('calendarId') ?? null;
    const twin = await repository.findOne({ filter: { date: values.date ?? current?.get('date'), calendarId } });
    if (twin && String(twin.get('id')) !== String(current?.get('id'))) {
      ctx.throw(400, this.tr(ctx, 'This day is a holiday already'));
    }
    ctx.action.params.values = values;
  }

  /**
   * A rule keeps its kind; its limits are whole numbers of 1 or more (empty means the default of its kind), its roles
   * and channels lists of names. A limit of 0 would make the rule fire at once and for good.
   */
  private checkAlertRule(ctx: Context) {
    const values = { ...(ctx.action.params.values || {}) } as Record<string, unknown>;
    delete values.kind;
    for (const name of ['minutes', 'count']) {
      const value = values[name];
      if (value === undefined || value === null) continue;
      if (!Number.isInteger(Number(value)) || Number(value) < 1) {
        ctx.throw(400, this.tr(ctx, 'The limits of a rule must be whole numbers, 1 or more'));
      }
      values[name] = Number(value);
    }
    for (const name of ['roleNames', 'channels']) {
      const value = values[name];
      if (value === undefined) continue;
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
        ctx.throw(400, this.tr(ctx, 'The roles and channels of a rule must be lists of names'));
      }
      values[name] = [...new Set((value as string[]).map((item) => item.trim()))];
    }
    ctx.action.params.values = values;
  }

  private async addProcessStats(ctx: Context) {
    const body = ctx.body as { rows?: unknown[] } | unknown[] | null;
    const rows = (Array.isArray(body) ? body : body?.rows) as { get(name: string): any; toJSON?(): object }[];
    if (!Array.isArray(rows) || !rows.length) return;
    const { stats } = await this.processStats.compute(rows, new Date(), (error) =>
      error instanceof BpmEngineError
        ? this.tr(ctx, error.message, error.values)
        : (error as Error)?.message || String(error),
    );
    const withStats = rows.map((row) => ({
      ...(typeof row.toJSON === 'function' ? row.toJSON() : row),
      stats: stats.get(String(row.get('id'))) ?? null,
    }));
    if (Array.isArray(body)) ctx.body = withStats;
    else ctx.body = { ...body, rows: withStats };
  }

  /** An action whose errors of the plugin are answered in the user's language, with their status or 400. */
  private async answer(ctx: Context, next: Next, run: () => Promise<unknown>) {
    try {
      ctx.body = await run();
    } catch (error) {
      if (error instanceof BpmEngineError) ctx.throw(error.status || 400, this.tr(ctx, error.message, error.values));
      throw error;
    }
    await next();
  }

  /**
   * The page of one process (STORY-097): params processId and version, the current version when it is left out. The
   * engine's reads are logged when they fail, under the correlation ID the answer carries (STORY-093), and a message of
   * an engine that does not answer is in the user's language.
   */
  async processDiagramAction(ctx: Context, next: Next) {
    const { processId, version } = ctx.action.params;
    const correlationId: string = (ctx.state.bpmCorrelationId ||= randomUUID());
    ctx.set('X-Correlation-Id', correlationId);
    const userId = ctx.state.currentUser?.id ?? null;
    return this.answer(ctx, next, () =>
      traces.run({ correlationId }, () =>
        this.processPage.diagram(processId, version, {
          translate: (message, values) => this.tr(ctx, message, values),
          track: (event, fields, run) => this.events.track(event, { ...fields, userId }, run, { readOnly: true }),
        }),
      ),
    );
  }

  // The open instances under the diagram: params processId, version, step (the ID of a step), page and pageSize.
  async processInstancesAction(ctx: Context, next: Next) {
    const { processId, version, step, page, pageSize } = ctx.action.params;
    return this.answer(ctx, next, () =>
      this.processPage.instances(processId, version, step, Number(page) || 1, Number(pageSize) || 20),
    );
  }

  // The monitoring page (STORY-099): the engine, the worker, the outbox, the nightly check and the open alerts.
  async monitorAction(ctx: Context, next: Next) {
    ctx.body = await this.monitor.snapshot();
    await next();
  }

  // The failures of both builders: incidents of the engine, failed executions and outbox items that ran out.
  async failuresAction(ctx: Context, next: Next) {
    ctx.body = await this.monitor.failures();
    await next();
  }

  /**
   * «Try again» of an incident: values {id, retries}, one more try by default. The service task gets the tries, the
   * incident is resolved and the instance goes on; the incident leaves the list when its task succeeds.
   */
  async retryIncidentAction(ctx: Context, next: Next) {
    const values = (ctx.action.params.values || {}) as Record<string, unknown>;
    const id = String(ctx.action.params.filterByTk ?? values.id ?? '').trim();
    if (!id) ctx.throw(400, this.tr(ctx, 'Choose the incident'));
    const retries = values.retries === undefined || values.retries === null ? 1 : Number(values.retries);
    if (!Number.isInteger(retries) || retries < 1 || retries > MAX_RETRIES) {
      ctx.throw(400, this.tr(ctx, 'The tries must be a whole number from 1 to {{max}}', { max: MAX_RETRIES }));
    }
    const incident = await this.withEngine(
      ctx,
      'incident.retry',
      async (engine) => {
        const found = await engine.getIncident(id);
        if (!found) throw new BpmEngineError('There is no open incident {{id}}', { id }, 404);
        await engine.retryIncident(found, retries);
        return found;
      },
      { detail: { incidentId: id, retries } },
      {
        after: (found) => ({
          processKey: found.processKey,
          instanceId: found.instanceId,
          taskId: found.jobId,
          detail: { element: found.elementId, type: found.type },
        }),
      },
    );
    this.registry.later('camunda', incident.instanceId);
    ctx.body = incident;
    await next();
  }

  /** The plugin's counts for Prometheus, with the key of BPM_METRICS_KEY as a bearer token or ?key=. */
  async metricsAction(ctx: Context, next: Next) {
    const key = process.env.BPM_METRICS_KEY || '';
    if (!key) ctx.throw(404);
    const given = String(
      (ctx.get('Authorization') || '').replace(/^Bearer\s+/i, '') || ctx.action.params.key || ctx.query?.key || '',
    );
    const same =
      Buffer.byteLength(given) === Buffer.byteLength(key) && timingSafeEqual(Buffer.from(given), Buffer.from(key));
    if (!same) ctx.throw(401);
    ctx.withoutDataWrapping = true;
    ctx.type = 'text/plain; version=0.0.4; charset=utf-8';
    ctx.body = await this.monitor.metrics();
    await next();
  }

  /** The versions of a process (STORY-105): values or query {processId}. */
  async versionsAction(ctx: Context, next: Next) {
    const params = { ...(ctx.action.params || {}), ...(ctx.action.params.values || {}) } as Record<string, unknown>;
    ctx.body = await this.withVersions(ctx, async () => {
      const process = await this.versions.process(params.processId ?? params.filterByTk);
      return this.versions.versions(process);
    });
    await next();
  }

  /** «Stop» or «let start again» of a version of a BPMN process: values {processId, version, stopped}. */
  async stopVersionAction(ctx: Context, next: Next) {
    const values = (ctx.action.params.values || {}) as Record<string, unknown>;
    const version = Number(values.version);
    if (!Number.isInteger(version) || version < 1) ctx.throw(400, this.tr(ctx, 'Choose the version'));
    ctx.body = await this.withVersions(ctx, async () => {
      const process = await this.versions.process(values.processId);
      const stoppedVersions = await this.versions.setStopped(
        process,
        version,
        values.stopped !== false,
        ctx.state.currentUser?.id ?? null,
      );
      return { stoppedVersions };
    });
    await next();
  }

  /**
   * «Move to another version» (STORY-105): values {processId, source, target} give the pairs of the same IDs (plan);
   * with {mappings} and optional {instanceIds}, which instances can move and why the others cannot (preview); and
   * the move itself (migrate).
   */
  async migrationAction(ctx: Context, next: Next, step: 'plan' | 'preview' | 'migrate') {
    const values = (ctx.action.params.values || {}) as Record<string, unknown>;
    const source = String(values.source ?? '').trim();
    const target = String(values.target ?? '').trim();
    // The reasons and notes are in the language of the page that asks.
    const tr = (message: string, more?: Record<string, unknown>) => this.tr(ctx, message, more);
    ctx.body = await this.withVersions(ctx, async () => {
      const process = await this.versions.process(values.processId);
      if (step === 'plan') return this.versions.plan(process, source, target, tr);
      if (step === 'preview') {
        return this.versions.preview(process, source, target, values.mappings, values.instanceIds, tr);
      }
      return this.versions.migrate(
        process,
        source,
        target,
        values.mappings,
        values.instanceIds,
        ctx.state.currentUser?.id ?? null,
        tr,
      );
    });
    await next();
  }

  /** The versions work with one correlation ID per request; its engine errors become a 400 or 404 in words. */
  private async withVersions<T>(ctx: Context, run: () => Promise<T>) {
    const correlationId: string = (ctx.state.bpmCorrelationId ||= randomUUID());
    ctx.set('X-Correlation-Id', correlationId);
    try {
      return await traces.run({ correlationId }, run);
    } catch (error) {
      if (error instanceof BpmEngineError) {
        // 409: a move of the same version runs now.
        ctx.throw([404, 409].includes(error.status) ? error.status : 400, this.tr(ctx, error.message, error.values));
      }
      throw error;
    }
  }

  // «Read again» of an instance on its page: compared with the engine or the execution now (STORY-095, STORY-098).
  async refreshInstanceAction(ctx: Context, next: Next) {
    const row = await this.db.getRepository(INSTANCES_COLLECTION).findOne({ filterByTk: ctx.action.params.filterByTk });
    if (!row) ctx.throw(404);
    const instanceId = row.get('instanceId');
    if (row.get('builder') === 'nocobase') {
      await this.registry.refreshExecution(instanceId);
    } else {
      await this.withEngine(
        ctx,
        'instance.refresh',
        () => this.registry.refreshEngineInstance(instanceId, 'instance.sync'),
        { processKey: row.get('processKey'), businessKey: row.get('businessKey'), instanceId },
        { readOnly: true },
      );
    }
    ctx.body = await this.db.getRepository(INSTANCES_COLLECTION).findOne({ filterByTk: row.get('id') });
    await next();
  }

  // «Send again» and «put aside» of an outbox row, on the monitoring page (STORY-094, STORY-099).
  async outboxAction(ctx: Context, next: Next, action: 'resend' | 'discard') {
    let row: unknown;
    try {
      row = await this.outbox[action](ctx.action.params.filterByTk, ctx.state.currentUser?.id ?? null);
    } catch (error) {
      if (error instanceof BpmEngineError) ctx.throw(400, this.tr(ctx, error.message, error.values));
      throw error;
    }
    if (!row) ctx.throw(404);
    ctx.body = row;
    await next();
  }

  async getSettingsAction(ctx: Context, next: Next) {
    const { engine, url, username, password, fromEnv } = await this.settings();
    ctx.body = { engine, url, username, hasPassword: !!password, fromEnv };
    await next();
  }

  async saveSettingsAction(ctx: Context, next: Next) {
    const values = ctx.action.params.values || {};
    const url = typeof values.url === 'string' ? values.url.trim() : '';
    if (url && !/^https?:\/\/[^\s]+$/.test(url))
      ctx.throw(400, this.tr(ctx, 'The engine address must start with http:// or https://'));
    const engine = values.engine === undefined ? 'camunda8' : engineOf(values.engine);
    if (!engine) ctx.throw(400, this.tr(ctx, 'Choose Camunda 8 or Operaton as the engine'));
    const repository = this.db.getRepository('bpmSettings');
    const update: Record<string, unknown> = {
      engine,
      url,
      username: typeof values.username === 'string' ? values.username.trim() : '',
    };
    // An empty password keeps the saved one, since the page never sees it.
    if (typeof values.password === 'string' && values.password) update.password = values.password;
    if (await repository.findOne({ filterByTk: SETTINGS_ID })) {
      await repository.update({ filterByTk: SETTINGS_ID, values: update });
    } else {
      await repository.create({ values: { id: SETTINGS_ID, ...update } });
    }
    return this.getSettingsAction(ctx, next);
  }

  async testAction(ctx: Context, next: Next) {
    ctx.body = { version: await this.withEngine(ctx, 'version', (engine) => engine.version(), {}, { readOnly: true }) };
    await next();
  }

  async processesAction(ctx: Context, next: Next) {
    ctx.body = await this.withEngine(ctx, 'processes', (engine) => engine.listProcesses(), {}, { readOnly: true });
    await next();
  }

  /**
   * Deploys a .bpmn file, or a .form file of a Camunda form that user tasks link to (Camunda 8 only), given as text:
   * values {name, content}; or several of them as one deployment: values {files: [{name, content}]}. The file name
   * stays the same across versions, so the same file again makes no new one. The files are kept in bpmModels, so an
   * ERP module can carry them (STORY-106).
   */
  async deployAction(ctx: Context, next: Next) {
    const values = ctx.action.params.values || {};
    const given: unknown[] = Array.isArray(values.files)
      ? values.files
      : [{ name: values.name, content: values.content }];
    const files: ModelFile[] = given.map((file) => {
      const { name, content } = (file || {}) as Record<string, unknown>;
      return { name: typeof name === 'string' ? name.trim() : '', content: typeof content === 'string' ? content : '' };
    });
    if (!files.length || files.some((file) => !isDeployable(file))) {
      ctx.throw(400, this.tr(ctx, 'This is not a BPMN or form file'));
    }
    if (files.some((file) => Buffer.byteLength(file.content) > MAX_MODEL_BYTES)) {
      ctx.throw(400, this.tr(ctx, 'The BPMN file is too large'));
    }
    if (files.some((file) => isFormName(file.name)) && (await this.settings()).engine !== 'camunda8') {
      ctx.throw(400, this.tr(ctx, 'Only Camunda 8 takes form files'));
    }
    const deployment = await this.withEngine(
      ctx,
      'deploy',
      (engine) => engine.deploy(deploymentName(files), files),
      { detail: { file: files.map((file) => file.name).join(', ') } },
      { after: deployedFields },
    );
    await this.models.record(files, deployment);
    ctx.body = deployment;
    await next();
  }

  /**
   * Deploys the files of a process for work no request started, such as the import of an ERP module: logged in
   * bpmEvents and kept in bpmModels, inside the transaction when there is one (STORY-106).
   */
  async deployFiles(files: ModelFile[], options: { transaction?: Transaction; userId?: unknown } = {}) {
    const engine = await this.getEngine();
    const deployment = await this.events.track(
      'deploy',
      {
        userId: (options.userId as string) ?? null,
        detail: { file: files.map((file) => file.name).join(', ') },
      },
      () => engine.deploy(deploymentName(files), files),
      { after: deployedFields },
    );
    await this.models.record(files, deployment, { transaction: options.transaction });
    return deployment;
  }
}

/** A deployment is named by its model, or its first file, without the extension. */
const deploymentName = (files: ModelFile[]) =>
  (files.find((file) => isModelName(file.name)) || files[0]).name.replace(/\.(bpmn|form)$/i, '');

const deployedFields = (deployment: { id: string; processes: { key: string; version: number }[] }) => ({
  processKey: deployment.processes.length === 1 ? deployment.processes[0].key : null,
  detail: {
    deploymentId: deployment.id,
    processes: deployment.processes.map((process) => `${process.key}:${process.version}`),
  },
});

export default PluginBpmServer;
