import {
  averageDurations,
  BpmEngine,
  BpmEngineError,
  DURATION_ROWS,
  ElementCount,
  ElementLate,
  ElementRun,
  EngineIncident,
  INSTANCE_ACTIONS,
  InstancePath,
  FormField,
  InstanceState,
  MigrationPlan,
  MigrationResult,
  ProcessDefinition,
  ProcessStatistics,
  refused,
  ServiceTask,
  TaskQuery,
  tally,
  UserTask,
  Variables,
} from './engine';
import { EngineSettings, engineRequest } from './http';

export interface Camunda8Settings extends EngineSettings {
  /**
   * The engine's health check (BPM_ENGINE_HEALTH_URL). Camunda serves it on its management port, not the API's, so by
   * default it is the address of the API on port 9600: http://camunda:9600/actuator/health.
   */
  healthUrl?: string;
}

type Row = Record<string, any>;

// Open user tasks; COMPLETING, COMPLETED, CANCELING, CANCELED and FAILED are no longer the user's to do.
const OPEN_TASK_STATES = ['CREATED', 'ASSIGNING', 'UPDATING'];
// Searches read the engine's secondary storage, which follows the commands by a second or two (decision 0008).
// A task completed here stays hidden this long, so the inbox does not show it again in the meantime.
const COMPLETED_HIDE_MS = 60 * 1000;
const SEARCH_LIMIT = 1000;
// Where an instance waits is a task or event inside it, not the process or a container around them.
const CONTAINERS = ['PROCESS', 'SUB_PROCESS', 'EVENT_SUB_PROCESS', 'AD_HOC_SUB_PROCESS', 'MULTI_INSTANCE_BODY'];
// A running instance: SUSPENDED came with 8.10, where an instance can be paused (STORY-098).
const RUNNING_STATES = ['ACTIVE', 'SUSPENDED'];
const ELEMENT_STATES: Record<string, ElementRun['state']> = {
  ACTIVE: 'active',
  COMPLETED: 'completed',
  TERMINATED: 'terminated',
};

// A batch operation in one of these has seen to all its items, once none of them is still ACTIVE.
const BATCH_DONE = ['COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED', 'CANCELED'];

/** The engine's own words for a failed request, without the plugin's «The BPMN engine answered …» around them. */
export const engineMessage = (error: unknown) =>
  error instanceof BpmEngineError
    ? String(error.values.message ?? error.values.reason ?? error.message)
    : (error as Error)?.message || String(error);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Only the simple values of decision 0007 come out of the engine. */
const simpleVariables = (variables: Row = {}): Variables =>
  Object.fromEntries(
    Object.entries(variables).filter(
      ([, value]) => value === null || ['string', 'number', 'boolean'].includes(typeof value),
    ),
  );

const FORM_INPUTS: Record<string, FormField['type']> = {
  textfield: 'string',
  textarea: 'string',
  number: 'long',
  checkbox: 'boolean',
  datetime: 'date',
  select: 'enum',
  radio: 'enum',
};

/**
 * The fields of a Camunda form (form-js schema): inputs with a key, also inside groups. Inputs that hold more than one
 * value (checklist, taglist) and display-only components are left out, since only simple values go to the engine.
 */
export function parseCamundaForm(schema: string | Row | null | undefined): FormField[] {
  let form: Row | null = null;
  try {
    form = typeof schema === 'string' ? JSON.parse(schema) : schema || null;
  } catch {
    return [];
  }
  const fields: FormField[] = [];
  const walk = (components: Row[] = []) => {
    for (const component of components) {
      if (Array.isArray(component.components)) walk(component.components);
      const type = FORM_INPUTS[component.type];
      if (!type || !component.key) continue;
      const defaultValue = component.defaultValue;
      fields.push({
        id: component.key,
        label: component.label || null,
        type,
        // A checkbox always gives a value, false when left unchecked (and «required» in form-js means it must be
        // ticked); the inbox shows it as yes or no, so one of the two has to be chosen.
        required: component.type === 'checkbox' || !!component.validate?.required,
        defaultValue: defaultValue === undefined || defaultValue === null ? null : String(defaultValue),
        options: (Array.isArray(component.values) ? component.values : []).map((value: Row) => ({
          id: String(value.value),
          name: value.label ?? null,
        })),
      });
    }
  };
  walk(form?.components);
  return fields;
}

/** The name of a process in a model, for the deploy result; the engine's answer does not carry it. */
const processNames = (files: { name: string; content: string }[]) => {
  const names = new Map<string, string>();
  for (const file of files) {
    for (const [, attrs] of file.content.matchAll(/<(?:[\w-]+:)?process\b([^>]*)>/g)) {
      const id = /\bid="([^"]*)"/.exec(attrs)?.[1];
      const name = /\bname="([^"]*)"/.exec(attrs)?.[1];
      if (id && name) names.set(id, name);
    }
  }
  return names;
};

/**
 * The engine of decision 0008: Camunda 8 (the Orchestration Cluster) through its REST API v2 at <url>/v2. Business
 * keys are the engine's business IDs, which it keeps unique (BUSINESSIDUNIQUENESSENABLED); user tasks are Camunda user
 * tasks (zeebe:userTask) with a linked Camunda form; service tasks are jobs, whose type is the topic.
 */
export class Camunda8Engine implements BpmEngine {
  readonly instanceActions = INSTANCE_ACTIONS;
  private base: string;
  // Process definitions never change once deployed, so their names are kept by key.
  private definitions = new Map<string, Promise<Row | null>>();
  // The names of the elements of a process definition, by element ID; a name never changes within a definition.
  private elementNames = new Map<string, Promise<string | null>>();
  // The BPMN XML of each process definition read so far, by its key (STORY-097).
  private models = new Map<string, Promise<string>>();
  private completed = new Map<string, number>();

  constructor(private settings: Camunda8Settings) {
    this.base = `${settings.url.replace(/\/+$/, '')}/v2`;
  }

  private call<T = any>(method: string, path: string, body?: unknown, form?: FormData, text?: boolean): Promise<T> {
    return engineRequest<T>(this.settings, `${this.base}${path}`, { method, body, form, text });
  }

  private async search(path: string, body: Row): Promise<Row[]> {
    const result = await this.call<Row>('POST', path, { ...body, page: { limit: SEARCH_LIMIT, ...body.page } });
    return result?.items || [];
  }

  /** Every page of a search, up to `max` rows. */
  private async searchAll(path: string, body: Row, max = 100 * SEARCH_LIMIT): Promise<Row[]> {
    const rows: Row[] = [];
    let after: string | undefined;
    while (rows.length < max) {
      const result = await this.call<Row>('POST', path, { ...body, page: { limit: SEARCH_LIMIT, after } });
      const items: Row[] = result?.items || [];
      rows.push(...items);
      after = result?.page?.endCursor;
      if (items.length < SEARCH_LIMIT || !after) break;
    }
    return rows;
  }

  async version() {
    return (await this.call<Row>('GET', '/topology')).gatewayVersion as string;
  }

  async deploy(name: string, files: { name: string; content: string }[]) {
    const form = new FormData();
    for (const file of files) {
      const type = /\.form$/i.test(file.name) ? 'application/json' : 'application/xml';
      form.append('resources', new Blob([file.content], { type }), file.name);
    }
    // The same file under the same name makes no new version: the answer names the version already there.
    const result = await this.call<Row>('POST', '/deployments', undefined, form);
    const names = processNames(files);
    const processes = (result.deployments || [])
      .map((item: Row) => item.processDefinition)
      .filter(Boolean)
      .map(
        (row: Row): ProcessDefinition => ({
          id: String(row.processDefinitionKey),
          key: row.processDefinitionId,
          name: names.get(row.processDefinitionId) ?? null,
          version: row.processDefinitionVersion,
          deploymentId: String(result.deploymentKey),
        }),
      );
    return { id: String(result.deploymentKey), processes };
  }

  async listProcesses() {
    const rows = await this.search('/process-definitions/search', {
      filter: { isLatestVersion: true },
      sort: [{ field: 'processDefinitionId', order: 'asc' }],
    });
    return rows.map(
      (row): ProcessDefinition => ({
        id: String(row.processDefinitionKey),
        key: row.processDefinitionId,
        name: row.name ?? null,
        version: row.version,
        deploymentId: '',
      }),
    );
  }

  async listVersions(processKey: string) {
    const rows = await this.searchAll('/process-definitions/search', {
      filter: { processDefinitionId: processKey },
      sort: [{ field: 'version', order: 'desc' }],
    });
    return rows.map(
      (row): ProcessDefinition => ({
        id: String(row.processDefinitionKey),
        key: row.processDefinitionId,
        name: row.name ?? null,
        version: row.version,
        deploymentId: '',
      }),
    );
  }

  // A deployed definition never changes, so its model is read once.
  getModel(definitionId: string) {
    if (!this.models.has(definitionId)) {
      const path = `/process-definitions/${encodeURIComponent(definitionId)}/xml`;
      const xml = this.call<string>('GET', path, undefined, undefined, true);
      xml.catch(() => this.models.delete(definitionId));
      this.models.set(definitionId, xml);
    }
    return this.models.get(definitionId);
  }

  // The numbers of Operate's diagram: running instances only. Tested on 8.10.7.
  async elementCounts(definitionId: string): Promise<ElementCount[]> {
    const result = await this.call<Row>(
      'POST',
      `/process-definitions/${encodeURIComponent(definitionId)}/statistics/element-instances`,
      {},
    );
    return (result?.items || [])
      .map((row: Row) => ({ elementId: row.elementId, active: row.active || 0, incidents: row.incidents || 0 }))
      .filter((row: ElementCount) => row.active || row.incidents);
  }

  // The newest first, so DURATION_ROWS keeps the latest. Tested on 8.10.7.
  async elementDurations(definitionId: string, since: Date) {
    const rows = await this.searchAll(
      '/element-instances/search',
      {
        filter: { processDefinitionKey: definitionId, state: 'COMPLETED', startDate: { $gt: since.toISOString() } },
        sort: [{ field: 'startDate', order: 'desc' }],
      },
      DURATION_ROWS,
    );
    return averageDurations(
      rows
        .filter((row) => !CONTAINERS.includes(row.type) && row.startDate && row.endDate)
        .map((row) => ({ elementId: row.elementId, startedAt: row.startDate, endedAt: row.endDate })),
    );
  }

  // Tested on 8.10.7: the search takes an advanced date filter on dueDate.
  async lateTasks(definitionId: string, now: Date): Promise<ElementLate[]> {
    const rows = await this.searchAll('/user-tasks/search', {
      filter: {
        processDefinitionKey: definitionId,
        state: { $in: OPEN_TASK_STATES },
        dueDate: { $lt: now.toISOString() },
      },
    });
    return tally(rows.filter((row) => !this.hidden(String(row.userTaskKey))).map((row) => row.elementId));
  }

  private async runningInstance(processKey: string, businessKey: string) {
    const [row] = await this.search('/process-instances/search', {
      filter: { processDefinitionId: processKey, businessId: businessKey, state: { $in: RUNNING_STATES } },
      page: { limit: 1 },
    });
    return row ? String(row.processInstanceKey) : null;
  }

  async start(processKey: string, businessKey: string, variables: Variables = {}) {
    try {
      const instance = await this.call<Row>('POST', '/process-instances', {
        processDefinitionId: processKey,
        businessId: businessKey,
        // Also a variable, so a message event of the model correlates with =businessKey (STORY-094).
        variables: { ...variables, businessKey },
      });
      return { instanceId: String(instance.processInstanceKey), created: true };
    } catch (error) {
      if (!(error instanceof BpmEngineError && error.code === 'ALREADY_EXISTS')) throw error;
    }
    // The engine refused a second instance for the key. The first one may be too new for the search, so it is looked
    // for a few times before giving up on its ID.
    for (let attempt = 0; attempt < 6; attempt++) {
      const instanceId = await this.runningInstance(processKey, businessKey);
      if (instanceId) return { instanceId, created: false };
      await sleep(500 * (attempt + 1));
    }
    return { instanceId: null, created: false };
  }

  async sendMessage(name: string, businessKey: string, variables: Variables = {}) {
    try {
      await this.call('POST', '/messages/correlation', { name, correlationKey: businessKey, variables });
      return { delivered: true };
    } catch (error) {
      if (error instanceof BpmEngineError && error.code === 'NOT_FOUND') return { delivered: false };
      throw error;
    }
  }

  async publishMessage(
    name: string,
    businessKey: string,
    variables: Variables = {},
    options: { ttlMs: number; messageId: string },
  ) {
    try {
      await this.call('POST', '/messages/publication', {
        name,
        correlationKey: businessKey,
        timeToLive: options.ttlMs,
        messageId: options.messageId,
        variables,
      });
    } catch (error) {
      // Published before, by a send whose answer was lost.
      if (!(error instanceof BpmEngineError && error.code === 'ALREADY_EXISTS')) throw error;
    }
    return { delivered: true };
  }

  private definition(key: string) {
    if (!this.definitions.has(key)) {
      const row = this.call<Row>('GET', `/process-definitions/${encodeURIComponent(key)}`).catch((error) => {
        this.definitions.delete(key);
        if (error instanceof BpmEngineError && error.status === 404) return null;
        throw error;
      });
      this.definitions.set(key, row);
    }
    return this.definitions.get(key);
  }

  private hidden(taskId: string) {
    const until = this.completed.get(taskId);
    if (until && until < Date.now()) this.completed.delete(taskId);
    return !!until && until >= Date.now();
  }

  private async userTask(row: Row): Promise<UserTask> {
    const definition = row.processName ? null : await this.definition(String(row.processDefinitionKey));
    return {
      id: String(row.userTaskKey),
      name: row.name ?? null,
      taskKey: row.elementId,
      processKey: row.processDefinitionId,
      processName: row.processName ?? definition?.name ?? null,
      processDefinitionId: String(row.processDefinitionKey),
      processInstanceId: String(row.processInstanceKey),
      businessKey: row.businessId ?? null,
      assignee: row.assignee ?? null,
      candidateGroups: row.candidateGroups || [],
      created: row.creationDate,
      dueAt: row.dueDate ?? null,
      formReference: row.externalFormReference ?? null,
    };
  }

  async listUserTasks(filter: { candidateGroups?: string[]; assignee?: string; businessKey?: string }) {
    const query: Row = { state: { $in: OPEN_TASK_STATES } };
    if (filter.businessKey) query.businessId = filter.businessKey;
    const or: Row[] = [];
    if (filter.candidateGroups?.length) or.push({ candidateGroup: { $in: filter.candidateGroups } });
    if (filter.assignee) or.push({ assignee: filter.assignee });
    if (or.length) query.$or = or;
    const rows = await this.search('/user-tasks/search', {
      filter: query,
      sort: [{ field: 'creationDate', order: 'desc' }],
    });
    return Promise.all(rows.filter((row) => !this.hidden(String(row.userTaskKey))).map((row) => this.userTask(row)));
  }

  // The search filter of an inbox query. Tested on 8.10.7: $or takes a list of filters, and $exists false is a task
  // that nobody has taken.
  private taskFilter(query: TaskQuery): Row | null {
    const filter: Row = { state: { $in: OPEN_TASK_STATES } };
    const mine = query.assignee ? { assignee: query.assignee } : null;
    const group = query.candidateGroups.length ? { candidateGroup: { $in: query.candidateGroups } } : null;
    if (query.scope === 'mine') {
      if (!mine) return null;
      Object.assign(filter, mine);
    } else if (query.scope === 'group') {
      if (!group) return null;
      Object.assign(filter, group);
    } else {
      const either = [mine, group].filter(Boolean);
      if (!either.length) return null;
      if (either.length === 1) Object.assign(filter, either[0]);
      else filter.$or = either;
    }
    if (query.unassigned) filter.assignee = { $exists: false };
    if (query.dueBefore) filter.dueDate = { $lt: query.dueBefore };
    if (query.processKey) filter.processDefinitionId = query.processKey;
    return filter;
  }

  async searchUserTasks(query: TaskQuery, page: { offset: number; limit: number }) {
    const filter = this.taskFilter(query);
    if (!filter) return { items: [] as UserTask[], total: 0 };
    const result = await this.call<Row>('POST', '/user-tasks/search', {
      filter,
      sort: [{ field: 'creationDate', order: 'desc' }],
      page: { from: page.offset, limit: page.limit },
    });
    const rows: Row[] = (result?.items || []).filter((row: Row) => !this.hidden(String(row.userTaskKey)));
    // A task completed here a moment ago is still counted by the search; it is taken off the total too.
    const hidden = (result?.items || []).length - rows.length;
    const total = Math.max(0, Number(result?.page?.totalItems ?? rows.length) - hidden);
    return { items: await Promise.all(rows.map((row) => this.userTask(row))), total };
  }

  async countUserTasks(query: TaskQuery) {
    const filter = this.taskFilter(query);
    if (!filter) return 0;
    const result = await this.call<Row>('POST', '/user-tasks/search', { filter, page: { from: 0, limit: 1 } });
    return Number(result?.page?.totalItems ?? 0);
  }

  // Tested on 8.10.7: an assignment that may not override is a claim, which the engine lets a user do only for
  // themselves, not the service user for them. So the plugin assigns, after it looks whether someone took the task;
  // two users who take it in the same moment are not told apart.
  async claimUserTask(taskId: string, assignee: string) {
    const row = await this.call<Row>('GET', `/user-tasks/${encodeURIComponent(taskId)}`);
    if (row?.assignee && row.assignee !== assignee) {
      const taken = new BpmEngineError('Someone else has taken this task', {}, 409);
      taken.code = 'TAKEN';
      throw taken;
    }
    await this.call('POST', `/user-tasks/${encodeURIComponent(taskId)}/assignment`, {
      assignee,
      allowOverride: true,
      action: 'assign',
    });
  }

  async unclaimUserTask(taskId: string) {
    await this.call('DELETE', `/user-tasks/${encodeURIComponent(taskId)}/assignee`);
  }

  async getUserTask(taskId: string) {
    if (this.hidden(taskId)) return null;
    let row: Row;
    try {
      row = await this.call<Row>('GET', `/user-tasks/${encodeURIComponent(taskId)}`);
    } catch (error) {
      // 400 for a key that is not a number, 404 for one the engine does not know.
      if (error instanceof BpmEngineError && (error.status === 404 || error.status === 400)) return null;
      throw error;
    }
    return OPEN_TASK_STATES.includes(row.state) ? this.userTask(row) : null;
  }

  async getTaskForm(task: UserTask) {
    try {
      const form = await this.call<Row>('GET', `/user-tasks/${encodeURIComponent(task.id)}/form`);
      return parseCamundaForm(form?.schema);
    } catch (error) {
      // A task without a linked form.
      if (error instanceof BpmEngineError && error.status === 404) return [];
      throw error;
    }
  }

  async completeUserTask(taskId: string, variables: Variables = {}) {
    await this.call('POST', `/user-tasks/${encodeURIComponent(taskId)}/completion`, { variables });
    const now = Date.now();
    // The adapter lives as long as the connection settings, so the tasks whose time is up go now, not on a next look.
    for (const [id, until] of this.completed) if (until < now) this.completed.delete(id);
    this.completed.set(taskId, now + COMPLETED_HIDE_MS);
  }

  // Tested on 8.10.7: an empty date clears it, and a task that is done or gone is not found.
  async setTaskDueDate(taskId: string, dueAt: string | null) {
    try {
      await this.call('PATCH', `/user-tasks/${encodeURIComponent(taskId)}`, { changeset: { dueDate: dueAt ?? '' } });
    } catch (error) {
      if (error instanceof BpmEngineError && error.status === 404) return;
      throw error;
    }
  }

  async fetchServiceTasks(workerId: string, topics: { name: string; lockMs: number }[], max: number) {
    // One activation per type; no long polling, since the worker polls on its own interval.
    const tasks: ServiceTask[] = [];
    for (const topic of topics) {
      if (tasks.length >= max) break;
      const result = await this.call<Row>('POST', '/jobs/activation', {
        type: topic.name,
        worker: workerId,
        timeout: topic.lockMs,
        maxJobsToActivate: max - tasks.length,
        requestTimeout: -1,
      });
      for (const job of result?.jobs || []) {
        tasks.push({
          id: String(job.jobKey),
          topic: job.type,
          processKey: job.processDefinitionId,
          processInstanceId: String(job.processInstanceKey),
          businessKey: job.businessId ?? null,
          variables: simpleVariables(job.variables),
          retries: job.retries ?? null,
        });
      }
    }
    return tasks;
  }

  // Jobs are not bound to a worker for reports: any client may complete or fail an activated job.
  async getInstance(instanceId: string): Promise<InstanceState | null> {
    let row: Row;
    try {
      row = await this.call<Row>('GET', `/process-instances/${encodeURIComponent(instanceId)}`);
    } catch (error) {
      if (error instanceof BpmEngineError && error.status === 404) return null;
      throw error;
    }
    const running = RUNNING_STATES.includes(row.state);
    const [elements, tasks] = running
      ? await Promise.all([
          this.searchAll('/element-instances/search', { filter: { processInstanceKey: instanceId, state: 'ACTIVE' } }),
          this.searchAll('/user-tasks/search', {
            filter: { processInstanceKey: instanceId, state: { $in: OPEN_TASK_STATES } },
          }),
        ])
      : [[], []];
    let status: InstanceState['status'] = 'completed';
    if (row.state === 'TERMINATED') status = 'canceled';
    else if (running) status = row.hasIncident ? 'incident' : row.state === 'SUSPENDED' ? 'suspended' : 'active';
    return {
      instanceId: String(row.processInstanceKey),
      processKey: row.processDefinitionId,
      version: row.processDefinitionVersion ?? null,
      businessKey: row.businessId ?? null,
      status,
      startedAt: row.startDate ?? null,
      endedAt: row.endDate ?? null,
      steps: elements
        .filter((element) => !CONTAINERS.includes(element.type))
        .map((element) => ({
          id: element.elementId,
          name: element.elementName ?? null,
          startedAt: element.startDate ?? null,
        })),
      tasks: tasks
        .filter((task) => !this.hidden(String(task.userTaskKey)))
        .map((task) => ({
          id: String(task.userTaskKey),
          name: task.name ?? null,
          taskKey: task.elementId,
          assignee: task.assignee ?? null,
          candidateGroups: task.candidateGroups || [],
          created: task.creationDate ?? null,
          dueAt: task.dueDate ?? null,
        })),
    };
  }

  async changedInstances(processKeys: string[], since: Date) {
    if (!processKeys.length) return [];
    const after = { $gt: since.toISOString() };
    const processes = { processDefinitionId: { $in: processKeys } };
    const searches = await Promise.all([
      this.searchAll('/process-instances/search', { filter: { ...processes, startDate: after } }),
      this.searchAll('/process-instances/search', { filter: { ...processes, endDate: after } }),
      this.searchAll('/user-tasks/search', { filter: { ...processes, creationDate: after } }),
      this.searchAll('/user-tasks/search', { filter: { ...processes, completionDate: after } }),
      this.searchAll('/incidents/search', { filter: { ...processes, creationTime: after } }),
    ]);
    return [...new Set(searches.flat().map((row) => String(row.processInstanceKey)))];
  }

  async activeInstances(processKeys: string[]) {
    if (!processKeys.length) return [];
    const rows = await this.searchAll('/process-instances/search', {
      filter: { processDefinitionId: { $in: processKeys }, state: { $in: RUNNING_STATES } },
    });
    return rows.map((row) => String(row.processInstanceKey));
  }

  /**
   * The counts of Operate's process list, from /v2/process-definitions/statistics/process-instances: one row for each
   * process and tenant, with every version together. The endpoint pages by offset and takes no filter.
   */
  async processStatistics(processKeys: string[]) {
    if (!processKeys.length) return [];
    const wanted = new Set(processKeys);
    const counts = new Map<string, ProcessStatistics>();
    for (let from = 0; from < 100 * SEARCH_LIMIT; from += SEARCH_LIMIT) {
      const result = await this.call<Row>('POST', '/process-definitions/statistics/process-instances', {
        page: { from, limit: SEARCH_LIMIT },
      });
      const items: Row[] = result?.items || [];
      for (const item of items) {
        if (!wanted.has(item.processDefinitionId)) continue;
        const count = counts.get(item.processDefinitionId) || {
          processKey: item.processDefinitionId,
          running: 0,
          incidents: 0,
        };
        const incidents = Number(item.activeInstancesWithIncidentCount) || 0;
        count.running += (Number(item.activeInstancesWithoutIncidentCount) || 0) + incidents;
        count.incidents += incidents;
        counts.set(count.processKey, count);
      }
      if (items.length < SEARCH_LIMIT) break;
    }
    return [...counts.values()];
  }

  async versionInstances(definitionId: string) {
    const rows = await this.searchAll('/process-instances/search', {
      filter: { processDefinitionKey: definitionId, state: { $in: RUNNING_STATES } },
    });
    return rows.map((row) => ({ instanceId: String(row.processInstanceKey), suspended: row.state === 'SUSPENDED' }));
  }

  // The element statistics of one instance (8.8 and after): each element with how many of it run now. One stuck on an
  // incident is counted under incidents, not active, and still has to be paired.
  async activeElements(instanceId: string) {
    let result: Row;
    try {
      result = await this.call<Row>(
        'GET',
        `/process-instances/${encodeURIComponent(instanceId)}/statistics/element-instances`,
      );
    } catch (error) {
      if (error instanceof BpmEngineError && (error.status === 404 || error.status === 400)) return [];
      throw error;
    }
    return (result?.items || [])
      .filter((item: Row) => (Number(item.active) || 0) + (Number(item.incidents) || 0) > 0)
      .map((item: Row) => item.elementId as string);
  }

  async migrate(plan: MigrationPlan, instanceIds: string[]) {
    const migrationPlan = {
      targetProcessDefinitionKey: plan.targetDefinitionId,
      mappingInstructions: plan.mappings.map((pair) => ({
        sourceElementId: pair.source,
        targetElementId: pair.target,
      })),
    };
    if (instanceIds.length === 1) {
      // One instance moves at once and answers for itself.
      const [instanceId] = instanceIds;
      try {
        await this.call('POST', `/process-instances/${encodeURIComponent(instanceId)}/migration`, migrationPlan);
        return { batchId: null, results: [{ instanceId, ok: true, error: null }] };
      } catch (error) {
        // The engine refused this instance; no answer, a timeout or a 5xx may have moved it, which the caller checks.
        if (!refused(error)) throw error;
        return { batchId: null, results: [{ instanceId, ok: false, error: engineMessage(error) }] };
      }
    }
    const result = await this.call<Row>('POST', '/process-instances/migration', {
      filter: { processInstanceKey: { $in: instanceIds } },
      migrationPlan,
    });
    return { batchId: String(result.batchOperationKey), results: [] as MigrationResult[] };
  }

  async migrationBatch(batchId: string) {
    let batch: Row;
    try {
      batch = await this.call<Row>('GET', `/batch-operations/${encodeURIComponent(batchId)}`);
    } catch (error) {
      // A batch just made may not be in the searches yet.
      if (error instanceof BpmEngineError && error.status === 404) return { done: false, results: [], missing: true };
      throw error;
    }
    const items = await this.searchAll('/batch-operation-items/search', { filter: { batchOperationKey: batchId } });
    const results: MigrationResult[] = items
      .filter((item) => ['COMPLETED', 'FAILED', 'CANCELED', 'SKIPPED'].includes(item.state))
      .map((item) => ({
        instanceId: String(item.processInstanceKey ?? item.itemKey),
        ok: item.state === 'COMPLETED',
        error: item.state === 'COMPLETED' ? null : item.errorMessage || item.state,
      }));
    const done = BATCH_DONE.includes(batch.state) && !items.some((item) => item.state === 'ACTIVE');
    const errors = (batch.errors || []).map((error: Row) => error.message || error.type).filter(Boolean);
    return { done, results, error: errors.length ? errors.join('; ') : null };
  }

  /** The name of an element; the incident does not carry it, its element instance does. */
  private elementName(row: Row) {
    const key = `${row.processDefinitionKey}:${row.elementId}`;
    if (!this.elementNames.has(key)) {
      const name = this.call<Row>('GET', `/element-instances/${encodeURIComponent(row.elementInstanceKey)}`).then(
        (element) => element?.elementName ?? null,
        () => {
          this.elementNames.delete(key);
          return null;
        },
      );
      this.elementNames.set(key, name);
    }
    return this.elementNames.get(key);
  }

  private async incident(row: Row): Promise<EngineIncident> {
    return {
      id: String(row.incidentKey),
      processKey: row.processDefinitionId,
      instanceId: String(row.processInstanceKey),
      elementId: row.elementId ?? null,
      elementName: row.elementInstanceKey ? await this.elementName(row) : null,
      jobId: row.jobKey ? String(row.jobKey) : null,
      type: row.errorType ?? null,
      message: row.errorMessage ?? null,
      createdAt: row.creationTime ?? null,
    };
  }

  async listIncidents(max: number) {
    const rows = await this.searchAll(
      '/incidents/search',
      { filter: { state: 'ACTIVE' }, sort: [{ field: 'creationTime', order: 'desc' }] },
      max,
    );
    return Promise.all(rows.slice(0, max).map((row) => this.incident(row)));
  }

  async getIncident(incidentId: string) {
    let row: Row;
    try {
      row = await this.call<Row>('GET', `/incidents/${encodeURIComponent(incidentId)}`);
    } catch (error) {
      if (error instanceof BpmEngineError && (error.status === 404 || error.status === 400)) return null;
      throw error;
    }
    return row.state === 'ACTIVE' ? this.incident(row) : null;
  }

  // Tested on 8.10.7: the job gets its retries first, else the resolved incident comes straight back.
  async cancelInstance(instanceId: string, reason: string) {
    try {
      // Camunda 8 keeps no reason for a cancellation; the caller logs it.
      await this.call('POST', `/process-instances/${encodeURIComponent(instanceId)}/cancellation`, {});
      return { canceled: true };
    } catch (error) {
      // Gone, or ended meanwhile: nothing is left to cancel.
      if (error instanceof BpmEngineError && (error.status === 404 || error.status === 409)) return { canceled: false };
      throw error;
    }
  }

  async retryIncident(incident: EngineIncident, retries: number) {
    if (incident.jobId) {
      await this.call('PATCH', `/jobs/${encodeURIComponent(incident.jobId)}`, { changeset: { retries } });
    }
    await this.call('POST', `/incidents/${encodeURIComponent(incident.id)}/resolution`, {});
  }

  private get healthUrl() {
    if (this.settings.healthUrl) return this.settings.healthUrl;
    const url = new URL(this.settings.url);
    url.port = '9600';
    url.pathname = '/actuator/health';
    url.search = '';
    return url.toString();
  }

  async health() {
    try {
      const result = await engineRequest<Row>({ ...this.settings, username: '', timeout: 5000 }, this.healthUrl, {
        method: 'GET',
      });
      return (result?.status as string) ?? null;
    } catch (error) {
      // 503 is the answer of a check that is not UP; its body names the state.
      if (error instanceof BpmEngineError && error.status === 503) {
        try {
          return JSON.parse(String(error.values.message)).status || 'DOWN';
        } catch {
          return 'DOWN';
        }
      }
      return null;
    }
  }

  /** The instance, or a 404 the plugin translates: the work below needs one the engine knows. */
  private async instanceRow(instanceId: string): Promise<Row | null> {
    try {
      return await this.call<Row>('GET', `/process-instances/${encodeURIComponent(instanceId)}`);
    } catch (error) {
      if (error instanceof BpmEngineError && (error.status === 404 || error.status === 400)) return null;
      throw error;
    }
  }

  async getInstanceModel(instanceId: string) {
    const row = await this.instanceRow(instanceId);
    if (!row) return null;
    return this.getModel(String(row.processDefinitionKey));
  }

  async getInstancePath(instanceId: string): Promise<InstancePath> {
    const [elements, flows] = await Promise.all([
      this.searchAll('/element-instances/search', {
        filter: { processInstanceKey: instanceId },
        sort: [{ field: 'startDate', order: 'asc' }],
      }),
      this.call<Row>('GET', `/process-instances/${encodeURIComponent(instanceId)}/sequence-flows`).catch((error) => {
        if (error instanceof BpmEngineError && error.status === 404) return { items: [] };
        throw error;
      }),
    ]);
    return {
      elements: elements
        .filter((element) => !CONTAINERS.includes(element.type))
        .map(
          (element): ElementRun => ({
            id: String(element.elementInstanceKey),
            elementId: element.elementId,
            name: element.elementName ?? null,
            type: element.type ?? null,
            state: ELEMENT_STATES[element.state] ?? 'completed',
            startedAt: element.startDate ?? null,
            endedAt: element.endDate ?? null,
          }),
        ),
      flows: [...new Set<string>((flows?.items || []).map((flow: Row) => flow.elementId).filter(Boolean))],
    };
  }

  async assignUserTask(taskId: string, assignee: string) {
    await this.call('POST', `/user-tasks/${encodeURIComponent(taskId)}/assignment`, { assignee, allowOverride: true });
  }

  async suspendInstance(instanceId: string) {
    await this.call('POST', `/process-instances/${encodeURIComponent(instanceId)}/suspension`, {});
  }

  async resumeInstance(instanceId: string) {
    await this.call('POST', `/process-instances/${encodeURIComponent(instanceId)}/resumption`, {});
  }

  // The element runs to leave go by their keys, which every 8.x takes; terminating by element ID came with 8.9.
  async moveInstance(instanceId: string, move: { from: string[]; to: string }) {
    let from = move.from;
    if (!from.length) {
      const active = await this.searchAll('/element-instances/search', {
        filter: { processInstanceKey: instanceId, state: 'ACTIVE' },
      });
      from = active.filter((element) => !CONTAINERS.includes(element.type)).map((e) => String(e.elementInstanceKey));
    }
    await this.call('POST', `/process-instances/${encodeURIComponent(instanceId)}/modification`, {
      activateInstructions: [{ elementId: move.to }],
      terminateInstructions: from.map((elementInstanceKey) => ({ elementInstanceKey })),
    });
  }

  // The new timeout of a job counts from now (PATCH /v2/jobs/{jobKey}).
  async extendServiceTaskLock(workerId: string, taskId: string, lockMs: number) {
    await this.call('PATCH', `/jobs/${encodeURIComponent(taskId)}`, { changeset: { timeout: lockMs } });
  }

  async completeServiceTask(workerId: string, taskId: string, variables: Variables = {}) {
    await this.call('POST', `/jobs/${encodeURIComponent(taskId)}/completion`, { variables });
  }

  async failServiceTask(
    workerId: string,
    taskId: string,
    error: { message: string; retries: number; retryMs: number },
  ) {
    await this.call('POST', `/jobs/${encodeURIComponent(taskId)}/failure`, {
      errorMessage: error.message,
      retries: error.retries,
      retryBackOff: error.retryMs,
    });
  }
}
