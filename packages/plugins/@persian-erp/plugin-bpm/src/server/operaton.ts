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

export type OperatonSettings = EngineSettings;

type Row = Record<string, any>;

// A migration one instance at a time (STORY-105) tells its results this often, so the plugin's row shows how it goes.
const PROGRESS_EVERY = 50;
const PROGRESS_MS = 5000;
// Answers in a row that do not come before a migration gives up on the engine.
const GIVE_UP_AFTER = 3;
const MULTI_INSTANCE_BODY = '#multiInstanceBody';

// Variables of Operaton's REST API: {name: {value, type}}. Only the simple types of decision 0007 go in or come out.
const toOperaton = (variables: Variables = {}) =>
  Object.fromEntries(
    Object.entries(variables).map(([name, value]) => {
      if (value === null) return [name, { value: null, type: 'Null' }];
      if (typeof value === 'boolean') return [name, { value, type: 'Boolean' }];
      if (typeof value === 'number') return [name, { value, type: Number.isInteger(value) ? 'Long' : 'Double' }];
      return [name, { value: String(value), type: 'String' }];
    }),
  );

const fromOperaton = (variables: Row = {}): Variables =>
  Object.fromEntries(
    Object.entries(variables)
      .filter(
        ([, v]) => v && ['Null', 'Boolean', 'Integer', 'Long', 'Short', 'Double', 'String', 'Date'].includes(v.type),
      )
      .map(([name, v]) => [name, v.value ?? null]),
  );

// Dates of Operaton's REST API: 2026-10-27T22:07:55.616+0000.
const toOperatonDate = (date: Date) => date.toISOString().replace('Z', '+0000');
const fromOperatonDate = (text: string | null | undefined) =>
  text ? new Date(text.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')).toISOString() : null;
// Pages of the history queries; a page that comes back full is followed by the next one.
const PAGE = 500;
// The fields of a task that an update (PUT /task/{id}) sets, besides its due date.
const TASK_FIELDS = [
  'name',
  'description',
  'priority',
  'assignee',
  'owner',
  'delegationState',
  'followUp',
  'parentTaskId',
  'caseInstanceId',
  'tenantId',
];
// Where an instance waits is a task or event inside it, not the process or a container around them.
const CONTAINERS = ['processDefinition', 'subProcess', 'eventSubProcess', 'multiInstanceBody', 'transaction'];

/** The innermost activities of an activity instance tree. */
function waitingActivities(tree: Row): { id: string; name: string | null }[] {
  const children: Row[] = tree?.childActivityInstances || [];
  const transitions: Row[] = tree?.childTransitionInstances || [];
  const own = CONTAINERS.includes(tree?.activityType) ? [] : [{ id: tree.activityId, name: tree.activityName ?? null }];
  const inner = [
    ...children.flatMap(waitingActivities),
    ...transitions.map((t) => ({ id: t.activityId, name: t.activityName ?? null })),
  ];
  return inner.length ? inner : own;
}

/** Every activity of an activity instance tree but the process itself: what a migration has to pair. */
function activeActivities(tree: Row): string[] {
  const own = tree?.activityType === 'processDefinition' ? [] : [tree?.activityId];
  const inner = [
    ...(tree?.childActivityInstances || []).flatMap(activeActivities),
    ...(tree?.childTransitionInstances || []).map((t: Row) => t.activityId),
  ];
  // A multi-instance body is the activity's own ID with #multiInstanceBody; its pair is the activity's.
  return [...own, ...inner].filter(Boolean).map((id: string) => id.replace(MULTI_INSTANCE_BODY, ''));
}

/** The cancel instructions for the innermost activity and transition instances of a tree, which a move ends. */
function cancelInstructions(tree: Row): Row[] {
  const children: Row[] = tree?.childActivityInstances || [];
  const transitions: Row[] = tree?.childTransitionInstances || [];
  const inner = [
    ...children.flatMap(cancelInstructions),
    ...transitions.map((t) => ({ type: 'cancel', transitionInstanceId: t.id })),
  ];
  return inner.length || CONTAINERS.includes(tree?.activityType)
    ? inner
    : [{ type: 'cancel', activityInstanceId: tree.id }];
}

const definition = (row: Row): ProcessDefinition => ({
  id: row.id,
  key: row.key,
  name: row.name ?? null,
  version: row.version,
  deploymentId: row.deploymentId,
});

const decode = (text: string) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, '&');

const attributes = (text: string) =>
  Object.fromEntries(
    Array.from(text.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g), ([, name, value]) => [name, decode(value)]),
  );

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const FORM_TYPES = ['string', 'long', 'boolean', 'date', 'enum'];

/** The name of an element of a BPMN model, by its ID. */
export function elementName(xml: string, id: string): string | null {
  const element = new RegExp(`<(?:[\\w-]+:)?\\w+\\b([^>]*\\bid="${escapeRegExp(id)}"[^>]*)>`).exec(xml);
  return (element && attributes(element[1]).name) || null;
}

// The elements of a model an instance can wait at, and so be moved to (STORY-098).
const STEP_ELEMENTS = [
  'task',
  'userTask',
  'serviceTask',
  'sendTask',
  'receiveTask',
  'scriptTask',
  'businessRuleTask',
  'manualTask',
  'callActivity',
  'subProcess',
  'intermediateCatchEvent',
  'intermediateThrowEvent',
  'endEvent',
];

/** The steps of a BPMN model, in the order of the file: the elements an instance can be moved to. */
export function modelSteps(xml: string): { id: string; name: string | null; type: string }[] {
  const steps: { id: string; name: string | null; type: string }[] = [];
  for (const [, type, attrs] of xml.matchAll(/<(?:[\w-]+:)?(\w+)\b([^>]*)>/g)) {
    if (!STEP_ELEMENTS.includes(type)) continue;
    const values = attributes(attrs);
    if (values.id) steps.push({ id: values.id, name: values.name || null, type });
  }
  return steps;
}

/**
 * The form fields of a user task in a BPMN model (operaton:formField, as Camunda Modeler writes them). The models are
 * the ones an administrator deployed, so a small reader of these elements is enough.
 */
export function parseFormFields(xml: string, taskKey: string): FormField[] {
  const task = new RegExp(
    `<(?:[\\w-]+:)?userTask\\b[^>]*\\bid="${escapeRegExp(taskKey)}"[^>]*?(?:/>|>([\\s\\S]*?)</(?:[\\w-]+:)?userTask>)`,
  ).exec(xml);
  const body = task?.[1] || '';
  return Array.from(body.matchAll(/<(?:[\w-]+:)?formField\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w-]+:)?formField>)/g)).map(
    ([, attrs, inner = '']) => {
      const field = attributes(attrs);
      const constraints = Array.from(inner.matchAll(/<(?:[\w-]+:)?constraint\b([^>]*?)\/?>/g), ([, a]) =>
        attributes(a),
      );
      return {
        id: field.id,
        label: field.label || null,
        type: (FORM_TYPES.includes(field.type) ? field.type : 'string') as FormField['type'],
        required: constraints.some((c) => c.name === 'required' && c.config !== 'false'),
        defaultValue: field.defaultValue ?? null,
        options: Array.from(inner.matchAll(/<(?:[\w-]+:)?value\b([^>]*?)\/?>/g), ([, a]) => {
          const value = attributes(a);
          return { id: value.id, name: value.name || null };
        }),
      };
    },
  );
}

/** The engine of decision 0007: Operaton (a Camunda 7 fork) through its REST API at <url>/engine-rest. */
export class OperatonEngine implements BpmEngine {
  readonly instanceActions = INSTANCE_ACTIONS;
  private base: string;
  // Process definitions and their models never change once deployed, so they are kept by ID.
  private definitions = new Map<string, Promise<Row>>();
  private models = new Map<string, Promise<string>>();

  constructor(private settings: OperatonSettings) {
    this.base = `${settings.url.replace(/\/+$/, '')}/engine-rest`;
  }

  private call<T = any>(method: string, path: string, body?: unknown, form?: FormData): Promise<T> {
    return engineRequest<T>(this.settings, `${this.base}${path}`, { method, body, form });
  }

  async version() {
    return (await this.call<{ version: string }>('GET', '/version')).version;
  }

  async deploy(name: string, files: { name: string; content: string }[]) {
    const form = new FormData();
    form.append('deployment-name', name);
    // The same files again make no new version (checked in decision 0007).
    form.append('enable-duplicate-filtering', 'true');
    form.append('deploy-changed-only', 'true');
    for (const file of files) form.append(file.name, new Blob([file.content], { type: 'application/xml' }), file.name);
    const result = await this.call<Row>('POST', '/deployment/create', undefined, form);
    const processes = Object.values(result.deployedProcessDefinitions || {}).map(definition);
    return { id: result.id as string, processes };
  }

  async listProcesses() {
    const rows = await this.call<Row[]>('GET', '/process-definition?latestVersion=true&sortBy=key&sortOrder=asc');
    return rows.map(definition);
  }

  async listVersions(processKey: string) {
    const rows = await this.call<Row[]>(
      'GET',
      `/process-definition?key=${encodeURIComponent(processKey)}&sortBy=version&sortOrder=desc`,
    );
    return rows.map(definition);
  }

  getModel(definitionId: string) {
    return this.model(definitionId);
  }

  // Operaton counts an activity instance with an incident among the running ones too; here it counts as an incident
  // only, as Camunda 8 and Operate count it (STORY-097).
  async elementCounts(definitionId: string): Promise<ElementCount[]> {
    const rows = await this.call<Row[]>(
      'GET',
      `/process-definition/${encodeURIComponent(definitionId)}/statistics?incidents=true`,
    );
    return rows
      .map((row) => {
        const incidents = (row.incidents || []).reduce((sum: number, item: Row) => sum + (item.incidentCount || 0), 0);
        return { elementId: row.id, active: Math.max(0, (row.instances || 0) - incidents), incidents };
      })
      .filter((row) => row.active || row.incidents);
  }

  async elementDurations(definitionId: string, since: Date) {
    const rows = await this.all(
      'GET',
      `/history/activity-instance?processDefinitionId=${encodeURIComponent(
        definitionId,
      )}&finished=true&startedAfter=${encodeURIComponent(toOperatonDate(since))}&sortBy=startTime&sortOrder=desc`,
      undefined,
      DURATION_ROWS,
    );
    return averageDurations(
      rows
        .filter((row) => !CONTAINERS.includes(row.activityType) && row.startTime && row.endTime)
        .map((row) => ({
          elementId: row.activityId,
          startedAt: fromOperatonDate(row.startTime),
          endedAt: fromOperatonDate(row.endTime),
        })),
    );
  }

  async lateTasks(definitionId: string, now: Date): Promise<ElementLate[]> {
    const rows = await this.all(
      'GET',
      `/task?processDefinitionId=${encodeURIComponent(definitionId)}&dueBefore=${encodeURIComponent(
        toOperatonDate(now),
      )}&sortBy=id&sortOrder=asc`,
    );
    return tally(rows.map((row) => row.taskDefinitionKey));
  }

  async start(processKey: string, businessKey: string, variables?: Variables) {
    // The engine does not keep business keys unique (decision 0007, section 6).
    const running = await this.call<Row[]>(
      'GET',
      `/process-instance?processDefinitionKey=${encodeURIComponent(processKey)}&businessKey=${encodeURIComponent(
        businessKey,
      )}`,
    );
    if (running.length) return { instanceId: running[0].id as string, created: false };
    const instance = await this.call<Row>('POST', `/process-definition/key/${encodeURIComponent(processKey)}/start`, {
      businessKey,
      variables: toOperaton(variables),
    });
    return { instanceId: instance.id as string, created: true };
  }

  async sendMessage(name: string, businessKey: string, variables?: Variables) {
    try {
      await this.call('POST', '/message', { messageName: name, businessKey, processVariables: toOperaton(variables) });
      return { delivered: true };
    } catch (error) {
      // Operaton answers 400 "Cannot correlate message" when no instance waits for it.
      if (error instanceof BpmEngineError && error.status === 400 && /correlate/i.test(String(error.values.message))) {
        return { delivered: false };
      }
      throw error;
    }
  }

  // Operaton keeps no message for later: it is delivered to an instance waiting now, or not at all. Correlating a
  // message twice delivers it twice, so the outbox sends it again only when the first one was not delivered.
  publishMessage(name: string, businessKey: string, variables: Variables = {}) {
    return this.sendMessage(name, businessKey, variables);
  }

  private definition(id: string) {
    if (!this.definitions.has(id)) {
      const row = this.call<Row>('GET', `/process-definition/${encodeURIComponent(id)}`);
      row.catch(() => this.definitions.delete(id));
      this.definitions.set(id, row);
    }
    return this.definitions.get(id);
  }

  private model(id: string) {
    if (!this.models.has(id)) {
      const xml = this.call<Row>('GET', `/process-definition/${encodeURIComponent(id)}/xml`).then(
        (row) => row.bpmn20Xml as string,
      );
      xml.catch(() => this.models.delete(id));
      this.models.set(id, xml);
    }
    return this.models.get(id);
  }

  async getTaskForm(task: UserTask) {
    return parseFormFields(await this.model(task.processDefinitionId), task.taskKey);
  }

  private userTask(row: Row, definitionRow: Row, businessKey: string | null, candidateGroups: string[]): UserTask {
    return {
      id: row.id,
      name: row.name ?? null,
      taskKey: row.taskDefinitionKey,
      processKey: definitionRow.key,
      processName: definitionRow.name ?? null,
      processDefinitionId: row.processDefinitionId,
      processInstanceId: row.processInstanceId,
      businessKey,
      assignee: row.assignee ?? null,
      candidateGroups,
      created: row.created,
      dueAt: fromOperatonDate(row.due),
      formReference: row.formKey ?? null,
    };
  }

  /** The candidate groups of one task, from its identity links. */
  private async candidateGroupsOf(taskId: string) {
    const links = await this.call<Row[]>('GET', `/task/${encodeURIComponent(taskId)}/identity-links?type=candidate`);
    return links.filter((l) => l.groupId).map((l) => l.groupId as string);
  }

  /**
   * The user tasks of a list in a fixed number of requests, not a few for each task: the business keys of their
   * instances in one query, the process definitions from the cache, and the candidate groups by one query for each
   * group asked for (Operaton's task list does not carry them). Without groups asked for, each task's links are read.
   */
  private async userTasks(rows: Row[], groups: string[] = []): Promise<UserTask[]> {
    if (!rows.length) return [];
    const ids = rows.map((row) => row.id as string);
    const instanceIds = [...new Set(rows.map((row) => row.processInstanceId).filter(Boolean))];
    const definitionIds = [...new Set(rows.map((row) => row.processDefinitionId as string))];
    const [instances, definitions, candidates] = await Promise.all([
      instanceIds.length
        ? this.call<Row[]>('POST', '/process-instance', { processInstanceIds: instanceIds })
        : Promise.resolve([]),
      Promise.all(definitionIds.map(async (id) => [id, await this.definition(id)] as const)),
      groups.length ? this.tasksOfGroups(ids, groups) : null,
    ]);
    const businessKeys = new Map(instances.map((row) => [row.id as string, (row.businessKey as string) ?? null]));
    const definitionOf = new Map(definitions);
    return Promise.all(
      rows.map(async (row) =>
        this.userTask(
          row,
          definitionOf.get(row.processDefinitionId),
          businessKeys.get(row.processInstanceId) ?? null,
          candidates ? candidates.get(row.id) || [] : await this.candidateGroupsOf(row.id),
        ),
      ),
    );
  }

  /** Which of these groups are candidates of each of these tasks: one task query for each group. */
  private async tasksOfGroups(taskIds: string[], groups: string[]) {
    const byTask = new Map<string, string[]>();
    const found = await Promise.all(
      [...new Set(groups)].map(async (group) => {
        // A task with an assignee keeps its candidate groups; the query leaves it out unless asked to include it.
        const rows = await this.call<Row[]>('POST', '/task', {
          taskIdIn: taskIds,
          candidateGroup: group,
          includeAssignedTasks: true,
        });
        return [group, rows] as const;
      }),
    );
    for (const [group, rows] of found) {
      for (const row of rows) byTask.set(row.id, [...(byTask.get(row.id) || []), group]);
    }
    return byTask;
  }

  /**
   * The open tasks of a business key, or of candidate groups or an assignee. When the filter names candidate groups, a
   * task's `candidateGroups` are those of them it has, which is what the inbox checks.
   */
  async listUserTasks(filter: { candidateGroups?: string[]; assignee?: string; businessKey?: string }) {
    const query: Row = { sorting: [{ sortBy: 'created', sortOrder: 'desc' }] };
    if (filter.businessKey) query.processInstanceBusinessKey = filter.businessKey;
    const or: Row = {};
    if (filter.candidateGroups?.length) or.candidateGroups = filter.candidateGroups;
    if (filter.assignee) or.assignee = filter.assignee;
    if (Object.keys(or).length) query.orQueries = [or];
    const rows = await this.call<Row[]>('POST', '/task', query);
    return this.userTasks(rows, filter.candidateGroups);
  }

  // The task query of an inbox query. A query by candidate groups leaves out the tasks someone took unless
  // includeAssignedTasks is set; in an OR query each of its criteria is enough.
  private taskQuery(query: TaskQuery): Row | null {
    const body: Row = {};
    const mine = query.assignee ? { assignee: query.assignee } : null;
    const group = query.candidateGroups.length ? { candidateGroups: query.candidateGroups } : null;
    if (query.scope === 'mine') {
      if (!mine) return null;
      Object.assign(body, mine);
    } else if (query.scope === 'group') {
      if (!group) return null;
      Object.assign(body, group, query.unassigned ? {} : { includeAssignedTasks: true });
    } else {
      if (!mine && !group) return null;
      body.orQueries = [{ ...mine, ...group, ...(group ? { includeAssignedTasks: true } : {}) }];
    }
    if (query.unassigned) body.unassigned = true;
    if (query.dueBefore) body.dueBefore = toOperatonDate(new Date(query.dueBefore));
    if (query.processKey) body.processDefinitionKey = query.processKey;
    return body;
  }

  async searchUserTasks(query: TaskQuery, page: { offset: number; limit: number }) {
    const body = this.taskQuery(query);
    if (!body) return { items: [] as UserTask[], total: 0 };
    const [rows, count] = await Promise.all([
      this.call<Row[]>('POST', `/task?firstResult=${page.offset}&maxResults=${page.limit}`, {
        ...body,
        sorting: [{ sortBy: 'created', sortOrder: 'desc' }],
      }),
      this.call<Row>('POST', '/task/count', body),
    ]);
    return { items: await this.userTasks(rows, query.candidateGroups), total: Number(count?.count ?? 0) };
  }

  async countUserTasks(query: TaskQuery) {
    const body = this.taskQuery(query);
    if (!body) return 0;
    return Number((await this.call<Row>('POST', '/task/count', body))?.count ?? 0);
  }

  async claimUserTask(taskId: string, assignee: string) {
    try {
      await this.call('POST', `/task/${encodeURIComponent(taskId)}/claim`, { userId: assignee });
    } catch (error) {
      // Tested on 2.1.5: a task someone else has claimed is a 500 TaskAlreadyClaimedException.
      if (error instanceof BpmEngineError && /already claimed/i.test(String(error.values.message ?? ''))) {
        const taken = new BpmEngineError('Someone else has taken this task', {}, 409);
        taken.code = 'TAKEN';
        throw taken;
      }
      throw error;
    }
  }

  async unclaimUserTask(taskId: string) {
    await this.call('POST', `/task/${encodeURIComponent(taskId)}/unclaim`);
  }

  async getUserTask(taskId: string) {
    try {
      const [task] = await this.userTasks([await this.call<Row>('GET', `/task/${encodeURIComponent(taskId)}`)]);
      return task;
    } catch (error) {
      if (error instanceof BpmEngineError && error.status === 404) return null;
      throw error;
    }
  }

  async completeUserTask(taskId: string, variables?: Variables) {
    await this.call('POST', `/task/${encodeURIComponent(taskId)}/complete`, { variables: toOperaton(variables) });
  }

  async setTaskDueDate(taskId: string, dueAt: string | null) {
    const id = encodeURIComponent(taskId);
    let task: Row;
    try {
      task = await this.call<Row>('GET', `/task/${id}`);
    } catch (error) {
      if (error instanceof BpmEngineError && error.status === 404) return;
      throw error;
    }
    // The API changes a task only as a whole: PUT sets each of these fields, so the ones that stay are sent as they are.
    const kept = TASK_FIELDS.map((name) => [name, task[name] ?? null]);
    await this.call('PUT', `/task/${id}`, {
      ...Object.fromEntries(kept),
      due: dueAt ? toOperatonDate(new Date(dueAt)) : null,
    });
  }

  async fetchServiceTasks(workerId: string, topics: { name: string; lockMs: number }[], max: number) {
    const rows = await this.call<Row[]>('POST', '/external-task/fetchAndLock', {
      workerId,
      maxTasks: max,
      topics: topics.map((topic) => ({ topicName: topic.name, lockDuration: topic.lockMs })),
    });
    return rows.map(
      (row): ServiceTask => ({
        id: row.id,
        topic: row.topicName,
        processKey: row.processDefinitionKey,
        processInstanceId: row.processInstanceId,
        businessKey: row.businessKey ?? null,
        variables: fromOperaton(row.variables),
        retries: row.retries ?? null,
      }),
    );
  }

  /** Every page of a query, up to `max` rows. */
  private async all(method: 'GET' | 'POST', path: string, body?: Row, max = 100 * PAGE): Promise<Row[]> {
    const rows: Row[] = [];
    const join = path.includes('?') ? '&' : '?';
    for (let first = 0; rows.length < max; first += PAGE) {
      const page = await this.call<Row[]>(method, `${path}${join}firstResult=${first}&maxResults=${PAGE}`, body);
      rows.push(...page);
      if (page.length < PAGE) break;
    }
    return rows;
  }

  async getInstance(instanceId: string): Promise<InstanceState | null> {
    let row: Row;
    try {
      row = await this.call<Row>('GET', `/history/process-instance/${encodeURIComponent(instanceId)}`);
    } catch (error) {
      if (error instanceof BpmEngineError && error.status === 404) return null;
      throw error;
    }
    const running = row.state === 'ACTIVE' || row.state === 'SUSPENDED';
    const id = encodeURIComponent(instanceId);
    const [tree, incidents, tasks] = running
      ? await Promise.all([
          this.call<Row>('GET', `/process-instance/${id}/activity-instances`),
          this.call<Row[]>('GET', `/incident?processInstanceId=${id}`),
          this.all('GET', `/task?processInstanceId=${id}`),
        ])
      : [null, [], []];
    let status: InstanceState['status'] = 'completed';
    if (/TERMINATED/.test(row.state)) status = 'canceled';
    else if (running) status = incidents.length ? 'incident' : row.state === 'SUSPENDED' ? 'suspended' : 'active';
    return {
      instanceId: row.id,
      processKey: row.processDefinitionKey,
      version: row.processDefinitionVersion ?? null,
      businessKey: row.businessKey ?? null,
      status,
      startedAt: fromOperatonDate(row.startTime),
      endedAt: fromOperatonDate(row.endTime),
      steps: tree ? waitingActivities(tree) : [],
      tasks: await Promise.all(
        tasks.map(async (task) => {
          const links = await this.call<Row[]>('GET', `/task/${task.id}/identity-links?type=candidate`);
          return {
            id: task.id,
            name: task.name ?? null,
            taskKey: task.taskDefinitionKey,
            assignee: task.assignee ?? null,
            candidateGroups: links.filter((l) => l.groupId).map((l) => l.groupId),
            created: fromOperatonDate(task.created),
            dueAt: fromOperatonDate(task.due),
          };
        }),
      ),
    };
  }

  async changedInstances(processKeys: string[], since: Date) {
    if (!processKeys.length) return [];
    const after = toOperatonDate(since);
    const keys = { processDefinitionKeyIn: processKeys };
    const incidents = `processDefinitionKeyIn=${processKeys.map(encodeURIComponent).join(',')}`;
    // The task history takes one process key, not a list.
    const tasks = processKeys.flatMap((processDefinitionKey) => [
      this.all('POST', '/history/task', { processDefinitionKey, startedAfter: after }),
      this.all('POST', '/history/task', { processDefinitionKey, finishedAfter: after }),
    ]);
    const searches = await Promise.all([
      this.all('POST', '/history/process-instance', { ...keys, startedAfter: after }),
      this.all('POST', '/history/process-instance', { ...keys, finishedAfter: after }),
      ...tasks,
      this.all('GET', `/history/incident?${incidents}&createTimeAfter=${encodeURIComponent(after)}`),
      this.all('GET', `/history/incident?${incidents}&endTimeAfter=${encodeURIComponent(after)}`),
    ]);
    return [...new Set(searches.flat().map((row) => String(row.processInstanceId ?? row.id)))];
  }

  async activeInstances(processKeys: string[]) {
    if (!processKeys.length) return [];
    const rows = await this.all('POST', '/process-instance', { processDefinitionKeyIn: processKeys });
    return rows.map((row) => String(row.id));
  }

  /** The same counts as Camunda 8's: running instances of every version, and those of them with an incident. */
  async processStatistics(processKeys: string[]) {
    const counts = await Promise.all(
      processKeys.map(async (processKey): Promise<ProcessStatistics> => {
        const [running, incidents] = await Promise.all([
          this.call<Row>('POST', '/process-instance/count', { processDefinitionKey: processKey }),
          this.call<Row>('POST', '/process-instance/count', { processDefinitionKey: processKey, withIncident: true }),
        ]);
        return { processKey, running: Number(running?.count) || 0, incidents: Number(incidents?.count) || 0 };
      }),
    );
    return counts.filter((count) => count.running);
  }

  async versionInstances(definitionId: string) {
    const rows = await this.all('POST', '/process-instance', { processDefinitionId: definitionId });
    return rows.map((row) => ({ instanceId: String(row.id), suspended: !!row.suspended }));
  }

  async activeElements(instanceId: string) {
    let tree: Row;
    try {
      tree = await this.call<Row>('GET', `/process-instance/${encodeURIComponent(instanceId)}/activity-instances`);
    } catch (error) {
      if (error instanceof BpmEngineError && error.status === 404) return [];
      throw error;
    }
    return [...new Set(activeActivities(tree))];
  }

  // Operaton has batches too, but their failures are failed jobs to dig out; one instance at a time answers for
  // itself, and a refused one leaves the others to move. Operaton checks the whole plan for each instance, so the pair
  // of an activity that runs for each item of a list takes the pair of its multi-instance body with it.
  async migrate(plan: MigrationPlan, instanceIds: string[], progress?: (results: MigrationResult[]) => Promise<void>) {
    const instructions = plan.mappings.flatMap((pair) => [
      ...(pair.multiInstance
        ? [
            {
              sourceActivityIds: [`${pair.source}${MULTI_INSTANCE_BODY}`],
              targetActivityIds: [`${pair.target}${MULTI_INSTANCE_BODY}`],
            },
          ]
        : []),
      { sourceActivityIds: [pair.source], targetActivityIds: [pair.target] },
    ]);
    const migrationPlan = {
      sourceProcessDefinitionId: plan.sourceDefinitionId,
      targetProcessDefinitionId: plan.targetDefinitionId,
      instructions,
    };
    const results: MigrationResult[] = [];
    let told = 0;
    let toldAt = Date.now();
    // Answers in a row that did not come; after a few the engine is away, and the rest are not tried one by one.
    let unanswered = 0;
    let lastError: string | null = null;
    const tell = async (all: boolean) => {
      if (!progress || told === results.length) return;
      if (!all && results.length - told < PROGRESS_EVERY && Date.now() - toldAt < PROGRESS_MS) return;
      const fresh = results.slice(told);
      told = results.length;
      toldAt = Date.now();
      await progress(fresh);
    };
    for (const instanceId of instanceIds) {
      if (unanswered >= GIVE_UP_AFTER) {
        results.push({ instanceId, ok: false, error: lastError });
        continue;
      }
      try {
        await this.call('POST', '/migration/execute', { migrationPlan, processInstanceIds: [instanceId] });
        results.push({ instanceId, ok: true, error: null });
        unanswered = 0;
      } catch (error) {
        const message = String(
          (error instanceof BpmEngineError ? error.values.message ?? error.values.reason : null) ??
            (error as Error).message,
        );
        // A clear no is this instance's; after no answer it may have moved, which the plugin looks at later.
        if (refused(error)) {
          results.push({ instanceId, ok: false, error: message });
          unanswered = 0;
        } else {
          results.push({ instanceId, ok: false, error: message, unsure: true });
          unanswered++;
          lastError = message;
        }
      }
      await tell(false);
    }
    await tell(true);
    return { batchId: null, results };
  }

  async migrationBatch() {
    return { done: true, results: [] as MigrationResult[], error: null };
  }

  private async incident(row: Row): Promise<EngineIncident> {
    const elementId = row.failedActivityId || row.activityId || null;
    const [definition, xml] = await Promise.all([
      this.definition(row.processDefinitionId).catch((): Row => null),
      elementId ? this.model(row.processDefinitionId).catch((): string => '') : '',
    ]);
    return {
      id: row.id,
      processKey: definition?.key ?? String(row.processDefinitionId).split(':')[0],
      instanceId: row.processInstanceId,
      elementId,
      elementName: elementId && xml ? elementName(xml, elementId) : null,
      // The external task of a failedExternalTask incident, the job of a failedJob one.
      jobId: ['failedExternalTask', 'failedJob'].includes(row.incidentType) ? row.configuration ?? null : null,
      type: row.incidentType ?? null,
      message: row.incidentMessage ?? null,
      createdAt: fromOperatonDate(row.incidentTimestamp),
    };
  }

  async listIncidents(max: number) {
    const rows = await this.call<Row[]>(
      'GET',
      `/incident?sortBy=incidentTimestamp&sortOrder=desc&firstResult=0&maxResults=${max}`,
    );
    return Promise.all(rows.map((row) => this.incident(row)));
  }

  async getIncident(incidentId: string) {
    const [row] = await this.call<Row[]>('GET', `/incident?incidentId=${encodeURIComponent(incidentId)}`);
    return row ? this.incident(row) : null;
  }

  async cancelInstance(instanceId: string, reason: string) {
    const query = new URLSearchParams({ deleteReason: reason, skipCustomListeners: 'true', skipIoMappings: 'true' });
    try {
      await this.call('DELETE', `/process-instance/${encodeURIComponent(instanceId)}?${query}`);
      return { canceled: true };
    } catch (error) {
      // Gone, or ended meanwhile: nothing is left to cancel.
      if (error instanceof BpmEngineError && error.status === 404) return { canceled: false };
      throw error;
    }
  }

  // New retries resolve the incident of a failed external task or job; Operaton has no other retry.
  async retryIncident(incident: EngineIncident, retries: number) {
    const path =
      incident.type === 'failedExternalTask' ? '/external-task' : incident.type === 'failedJob' ? '/job' : null;
    if (!path || !incident.jobId) throw new BpmEngineError('This incident cannot be tried again');
    await this.call('PUT', `${path}/${encodeURIComponent(incident.jobId)}/retries`, { retries });
  }

  async getInstanceModel(instanceId: string) {
    let row: Row;
    try {
      row = await this.call<Row>('GET', `/history/process-instance/${encodeURIComponent(instanceId)}`);
    } catch (error) {
      if (error instanceof BpmEngineError && error.status === 404) return null;
      throw error;
    }
    return this.model(row.processDefinitionId);
  }

  // Operaton's history keeps the activities, not the sequence flows between them.
  async getInstancePath(instanceId: string): Promise<InstancePath> {
    const rows = await this.all(
      'GET',
      `/history/activity-instance?processInstanceId=${encodeURIComponent(instanceId)}&sortBy=startTime&sortOrder=asc`,
    );
    return {
      elements: rows
        .filter((row) => !CONTAINERS.includes(row.activityType))
        .map(
          (row): ElementRun => ({
            id: row.id,
            elementId: row.activityId,
            name: row.activityName ?? null,
            type: row.activityType ?? null,
            state: !row.endTime ? 'active' : row.canceled ? 'terminated' : 'completed',
            startedAt: fromOperatonDate(row.startTime),
            endedAt: fromOperatonDate(row.endTime),
          }),
        )
        // Steps of one moment share a start time (in milliseconds), and Operaton orders those by chance: the one that
        // ended came first.
        .sort(
          (a, b) => String(a.startedAt).localeCompare(String(b.startedAt)) || Number(!a.endedAt) - Number(!b.endedAt),
        ),
      flows: null,
    };
  }

  async assignUserTask(taskId: string, assignee: string) {
    await this.call('POST', `/task/${encodeURIComponent(taskId)}/assignee`, { userId: assignee });
  }

  async suspendInstance(instanceId: string) {
    await this.call('PUT', `/process-instance/${encodeURIComponent(instanceId)}/suspended`, { suspended: true });
  }

  async resumeInstance(instanceId: string) {
    await this.call('PUT', `/process-instance/${encodeURIComponent(instanceId)}/suspended`, { suspended: false });
  }

  async moveInstance(instanceId: string, move: { from: string[]; to: string; reason: string }) {
    const id = encodeURIComponent(instanceId);
    const cancels = move.from.length
      ? move.from.map((activityInstanceId) => ({ type: 'cancel', activityInstanceId }))
      : cancelInstructions(await this.call<Row>('GET', `/process-instance/${id}/activity-instances`));
    await this.call('POST', `/process-instance/${id}/modification`, {
      skipCustomListeners: false,
      skipIoMappings: false,
      instructions: [{ type: 'startBeforeActivity', activityId: move.to }, ...cancels],
      annotation: move.reason,
    });
  }

  // Operaton has no health check of its own; version() tells whether it answers.
  async health(): Promise<string | null> {
    return null;
  }

  async extendServiceTaskLock(workerId: string, taskId: string, lockMs: number) {
    await this.call('POST', `/external-task/${encodeURIComponent(taskId)}/extendLock`, {
      workerId,
      newDuration: lockMs,
    });
  }

  async completeServiceTask(workerId: string, taskId: string, variables?: Variables) {
    await this.call('POST', `/external-task/${encodeURIComponent(taskId)}/complete`, {
      workerId,
      variables: toOperaton(variables),
    });
  }

  async failServiceTask(
    workerId: string,
    taskId: string,
    error: { message: string; retries: number; retryMs: number },
  ) {
    await this.call('POST', `/external-task/${encodeURIComponent(taskId)}/failure`, {
      workerId,
      errorMessage: error.message,
      retries: error.retries,
      retryTimeout: error.retryMs,
    });
  }
}
