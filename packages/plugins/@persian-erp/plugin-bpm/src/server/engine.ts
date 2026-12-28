// The engine interface of decision 0007, section 3, and decision 0008, section 4. The plugin talks to a BPMN engine
// only through it, so another engine needs another adapter and nothing else. IDs are text: the keys of Camunda 8 are
// 64-bit numbers.

/** The engines with an adapter: Camunda 8 (camunda8.ts) and Operaton (operaton.ts). */
export const ENGINES = ['camunda8', 'operaton'] as const;
export type EngineKind = typeof ENGINES[number];

/** Simple values only: text, numbers, booleans, and dates as ISO strings in UTC. */
export type Variables = Record<string, string | number | boolean | null>;

export interface ProcessDefinition {
  id: string;
  key: string;
  name: string | null;
  version: number;
  deploymentId: string;
}

export interface UserTask {
  id: string;
  name: string | null;
  /** The ID of the task in the model, like `approve`. */
  taskKey: string;
  processKey: string;
  processName: string | null;
  processDefinitionId: string;
  processInstanceId: string;
  businessKey: string | null;
  assignee: string | null;
  candidateGroups: string[];
  created: string;
  /** When it is due, an ISO date in UTC; null when it has no due date. */
  dueAt: string | null;
  /**
   * The form the model links to by reference instead of an engine form: zeebe:formDefinition externalReference of
   * Camunda 8, operaton:formKey of Operaton. A `nocobase:` reference is a NocoBase form (STORY-101).
   */
  formReference?: string | null;
}

/** A field of a user task's form, as the model declares it (operaton:formField, or a linked Camunda form). */
export interface FormField {
  id: string;
  label: string | null;
  type: 'string' | 'long' | 'boolean' | 'date' | 'enum';
  required: boolean;
  defaultValue: string | null;
  /** The choices of an enum field. */
  options: { id: string; name: string | null }[];
}

/**
 * Which open user tasks a search of the inbox gives (STORY-101): `mine` those assigned to the assignee, `group` those of
 * the candidate groups (also when someone took them), `any` either. `unassigned` keeps only tasks nobody took, and
 * `dueBefore` only tasks due before that ISO date.
 */
export interface TaskQuery {
  scope: 'mine' | 'group' | 'any';
  assignee: string | null;
  candidateGroups: string[];
  unassigned?: boolean;
  dueBefore?: string;
  /** Only the tasks of this process: its BPMN process id. */
  processKey?: string;
}

export interface ServiceTask {
  id: string;
  topic: string;
  processKey: string;
  processInstanceId: string;
  businessKey: string | null;
  variables: Variables;
  retries: number | null;
}

/** The state of a process instance in the engine, for the table bpmInstances (STORY-095). */
export interface InstanceState {
  instanceId: string;
  processKey: string;
  version: number | null;
  businessKey: string | null;
  /** An incident is shown before suspended, and both only while the instance runs. */
  status: 'active' | 'incident' | 'suspended' | 'completed' | 'canceled';
  /** ISO dates in UTC. */
  startedAt: string | null;
  endedAt: string | null;
  /**
   * Where it waits now, such as a user task, a service task or a message event, and since when (an ISO date in UTC)
   * where the engine says: Camunda 8 does, Operaton's activity instance tree does not.
   */
  steps: { id: string; name: string | null; startedAt?: string | null }[];
  /** Its open user tasks: `taskKey` is the ID of the task in the model, `created` and `dueAt` ISO dates in UTC. */
  tasks: {
    id: string;
    name: string | null;
    taskKey: string;
    assignee: string | null;
    candidateGroups: string[];
    created: string | null;
    dueAt: string | null;
  }[];
}

/** An open incident of the engine: where an instance stopped and waits for a person (STORY-099). */
export interface EngineIncident {
  id: string;
  processKey: string;
  instanceId: string;
  /** The element of the model where it stopped, and its name when the engine gives it. */
  elementId: string | null;
  elementName: string | null;
  /** The service task (Camunda 8 job, Operaton external task or job) whose retries ran out; null for other kinds. */
  jobId: string | null;
  /** The engine's own kind, such as JOB_NO_RETRIES of Camunda 8 or failedExternalTask of Operaton. */
  type: string | null;
  message: string | null;
  /** An ISO date in UTC. */
  createdAt: string | null;
}

/** The running instances of a process, all its versions together, as the engine counts them (STORY-096). */
export interface ProcessStatistics {
  processKey: string;
  /** Running instances, with an incident or not. */
  running: number;
  /** Running instances with at least one open incident. */
  incidents: number;
}

/** What runs at one element of a process version now (STORY-097): instances waiting there, and open incidents. */
export interface ElementCount {
  elementId: string;
  active: number;
  incidents: number;
}

/** How many open user tasks at one element of a process version are past their due date (STORY-097). */
export interface ElementLate {
  elementId: string;
  count: number;
}

/** How long one element of a process version took, over the element instances that ended since a time (STORY-097). */
export interface ElementDuration {
  elementId: string;
  /** The finished element instances it counts. */
  count: number;
  averageMs: number;
}

/** One run of an element of the model in an instance, for the path on the instance page (STORY-098). */
export interface ElementRun {
  /** The element instance of the engine. */
  id: string;
  /** The ID of the element in the model, like `approve`. */
  elementId: string;
  name: string | null;
  /** The engine's own kind, such as USER_TASK of Camunda 8 or userTask of Operaton. */
  type: string | null;
  state: 'active' | 'completed' | 'terminated';
  /** ISO dates in UTC. */
  startedAt: string | null;
  endedAt: string | null;
}

/** Where an instance has been: its element runs, oldest first, and the sequence flows it took. */
export interface InstancePath {
  elements: ElementRun[];
  /**
   * The IDs of the sequence flows taken; null when the engine does not keep them (Operaton), and the page infers them
   * from the elements on both ends.
   */
  flows: string[] | null;
}

/** The work of a process manager on an instance (STORY-098); each adapter lists the ones its engine does. */
export const INSTANCE_ACTIONS = ['assign', 'suspend', 'resume', 'cancel', 'move'] as const;
export type InstanceAction = typeof INSTANCE_ACTIONS[number];

/** A pair of a migration plan: the element of the instance's version and the one of the target version. */
export interface MigrationMapping {
  source: string;
  target: string;
  /** The two run once for each item of a list; Operaton pairs their multi-instance bodies too. */
  multiInstance?: boolean;
}

/** How instances of one version move to another (STORY-105): definition IDs of the engine and the element pairs. */
export interface MigrationPlan {
  sourceDefinitionId: string;
  targetDefinitionId: string;
  mappings: MigrationMapping[];
}

/**
 * What became of one instance of a migration; `error` is the engine's own message. `unsure` when the engine gave no
 * clear answer, such as a timeout or a 5xx: it may have moved the instance, so the plugin looks at its version later.
 */
export interface MigrationResult {
  instanceId: string;
  ok: boolean;
  error: string | null;
  unsure?: boolean;
}

/** A running instance of one version (STORY-105); Camunda 8 moves no suspended instance. */
export interface VersionInstance {
  instanceId: string;
  suspended: boolean;
}

/** A clear no of the engine (4xx), as opposed to no answer, a timeout or a 5xx, after which it may have done it. */
export const refused = (error: unknown) =>
  error instanceof BpmEngineError && !!error.status && error.status >= 400 && error.status < 500;

export interface BpmEngine {
  /** The work on instances this engine does; a button for any other is hidden. */
  readonly instanceActions: readonly InstanceAction[];
  version(): Promise<string>;
  deploy(
    name: string,
    files: { name: string; content: string }[],
  ): Promise<{ id: string; processes: ProcessDefinition[] }>;
  /** The latest version of each process. */
  listProcesses(): Promise<ProcessDefinition[]>;
  /** Every deployed version of a process, by its ID in the model, newest first (STORY-097). */
  listVersions(processKey: string): Promise<ProcessDefinition[]>;
  /** The BPMN XML of a process definition, by the definition's ID. */
  getModel(definitionId: string): Promise<string>;
  /**
   * Where the running instances of a process definition are: for each element with any, how many wait there and how
   * many incidents are open there. Camunda 8 gives these from statistics/element-instances, as Operate shows them.
   */
  elementCounts(definitionId: string): Promise<ElementCount[]>;
  /** The average time of each element of a process definition, over the element instances that ended since then. */
  elementDurations(definitionId: string, since: Date): Promise<ElementDuration[]>;
  /** The open user tasks of a process definition whose due date is before `now`, by element. */
  lateTasks(definitionId: string, now: Date): Promise<ElementLate[]>;
  /**
   * Starts a process for a business key, or returns the instance already running for it. The instance ID is null when
   * the engine refused a second instance but does not list the first one yet.
   */
  start(
    processKey: string,
    businessKey: string,
    variables?: Variables,
  ): Promise<{ instanceId: string | null; created: boolean }>;
  /** Correlates a message to the instance of a business key that waits for it; `delivered` is false when none does. */
  sendMessage(name: string, businessKey: string, variables?: Variables): Promise<{ delivered: boolean }>;
  /**
   * Sends a message that may come before its instance waits for it (STORY-094). Camunda 8 keeps it for ttlMs and
   * delivers it when an instance waits; Operaton only delivers it to one waiting now, else `delivered` is false. The
   * same messageId again does nothing, so a message sent twice after a lost answer arrives once.
   */
  publishMessage(
    name: string,
    businessKey: string,
    variables: Variables,
    options: { ttlMs: number; messageId: string },
  ): Promise<{ delivered: boolean }>;
  /**
   * The open user tasks of a business key, or of candidate groups or an assignee. When the filter names candidate groups,
   * a task's `candidateGroups` may hold only those of them it has (Operaton), which is what the inbox checks.
   */
  listUserTasks(filter: { candidateGroups?: string[]; assignee?: string; businessKey?: string }): Promise<UserTask[]>;
  /**
   * One page of the open user tasks of a query, newest first, and how many there are in all (STORY-101). The engine
   * pages them, so a page costs the same however many tasks there are.
   */
  searchUserTasks(
    query: TaskQuery,
    page: { offset: number; limit: number },
  ): Promise<{ items: UserTask[]; total: number }>;
  /** How many open user tasks a query has, without reading them. */
  countUserTasks(query: TaskQuery): Promise<number>;
  getUserTask(taskId: string): Promise<UserTask | null>;
  /** Gives an open task nobody has taken to the user; a BpmEngineError with code TAKEN when someone has (STORY-101). */
  claimUserTask(taskId: string, assignee: string): Promise<void>;
  /** Gives a taken task back to its candidate groups. */
  unclaimUserTask(taskId: string): Promise<void>;
  /** The form fields of the task in its model; none when the model declares no form. */
  getTaskForm(task: UserTask): Promise<FormField[]>;
  completeUserTask(taskId: string, variables?: Variables): Promise<void>;
  /** Sets the due date of an open user task, an ISO date, or clears it with null; a task no longer open is left alone. */
  setTaskDueDate(taskId: string, dueAt: string | null): Promise<void>;
  fetchServiceTasks(workerId: string, topics: { name: string; lockMs: number }[], max: number): Promise<ServiceTask[]>;
  /**
   * Keeps a fetched service task locked to the worker for `lockMs` more from now, so a workflow that runs longer than
   * the first lock does not let the engine give the task to another worker meanwhile.
   */
  extendServiceTaskLock(workerId: string, taskId: string, lockMs: number): Promise<void>;
  completeServiceTask(workerId: string, taskId: string, variables?: Variables): Promise<void>;
  failServiceTask(
    workerId: string,
    taskId: string,
    error: { message: string; retries: number; retryMs: number },
  ): Promise<void>;
  /** An instance as the engine has it now; null when the engine does not know it, or no longer. */
  getInstance(instanceId: string): Promise<InstanceState | null>;
  /**
   * Cancels a running instance, with a reason the engine keeps where it can (Operaton's delete reason; Camunda 8 keeps
   * none, so the plugin logs it in bpmEvents). An instance the engine does not know, or that ended, is left alone:
   * `canceled` is false then (STORY-106).
   */
  cancelInstance(instanceId: string, reason: string): Promise<{ canceled: boolean }>;
  /**
   * The instances of these processes that started or ended, or whose user tasks or incidents came or went, after a
   * time. Searches of Camunda 8 follow the engine by a moment, so callers look a little further back than they need.
   */
  changedInstances(processKeys: string[], since: Date): Promise<string[]>;
  /** The running instances of these processes, for the nightly check. */
  activeInstances(processKeys: string[]): Promise<string[]>;
  /** The running instances of one version, suspended ones included, by its definition ID (STORY-105). */
  versionInstances(definitionId: string): Promise<VersionInstance[]>;
  /**
   * The elements of the model where a running instance is now, containers such as sub-processes included, since a
   * migration needs a pair for each of them; none when it no longer runs.
   */
  activeElements(instanceId: string): Promise<string[]>;
  /**
   * Moves instances to another version. Camunda 8 moves one at once and several in a batch operation of its own,
   * whose results come from migrationBatch; an engine without batches moves them one by one, gives `progress` the
   * results as they come and answers with every one of them and no batch.
   */
  migrate(
    plan: MigrationPlan,
    instanceIds: string[],
    progress?: (results: MigrationResult[]) => Promise<void>,
  ): Promise<{ batchId: string | null; results: MigrationResult[] }>;
  /**
   * The results so far of a batch of migrate(); `done` once the engine has seen to every instance of it. `error` is
   * the engine's word for a batch that failed as a whole; `missing` while the engine does not show the batch.
   */
  migrationBatch(
    batchId: string,
  ): Promise<{ done: boolean; results: MigrationResult[]; error?: string | null; missing?: boolean }>;
  /** How many instances of these processes run, and how many of them have an incident; a process with none is left out. */
  processStatistics(processKeys: string[]): Promise<ProcessStatistics[]>;
  /** The open incidents of every process, newest first, up to `max`. */
  listIncidents(max: number): Promise<EngineIncident[]>;
  /** One open incident; null when the engine does not know it or it is resolved. */
  getIncident(incidentId: string): Promise<EngineIncident | null>;
  /** Gives the service task of an incident `retries` more tries and resolves the incident, so the instance goes on. */
  retryIncident(incident: EngineIncident, retries: number): Promise<void>;
  /**
   * The engine's own health, such as UP or DOWN of Camunda's /actuator/health; null when the engine has no such check
   * or it cannot be read. version() tells whether the API answers.
   */
  health(): Promise<string | null>;
  /** The BPMN model (XML) of the version an instance runs; null when the engine does not know the instance. */
  getInstanceModel(instanceId: string): Promise<string | null>;
  /** The elements an instance has run and runs now, and the flows it took (STORY-098). */
  getInstancePath(instanceId: string): Promise<InstancePath>;
  /** Gives an open user task to a user (the NocoBase user ID, as the inbox sets it), also when someone has it. */
  assignUserTask(taskId: string, assignee: string): Promise<void>;
  /** Pauses a running instance until it is resumed: its tasks stay, but nothing goes on. */
  suspendInstance(instanceId: string): Promise<void>;
  resumeInstance(instanceId: string): Promise<void>;
  /**
   * Moves a running instance to another element of its model: the element runs whose IDs are in `from` (all that
   * run now when empty) end, and the element `to` starts.
   */
  moveInstance(instanceId: string, move: { from: string[]; to: string; reason: string }): Promise<void>;
}

/** An engine error with a message the plugin translates; `values` fill its placeholders. */
export class BpmEngineError extends Error {
  /** The engine's own error code, such as ALREADY_EXISTS or NOT_FOUND of Camunda 8. */
  code?: string;

  constructor(message: string, public values: Record<string, unknown> = {}, public status?: number) {
    super(message);
  }
}

/** The finished element instances an average is taken over at most, so a busy process stays one quick read. */
export const DURATION_ROWS = 10000;

/** The average time of each element over its finished element instances, with ISO dates. */
export function averageDurations(rows: { elementId: string; startedAt: string; endedAt: string }[]) {
  const totals = new Map<string, { count: number; ms: number }>();
  for (const row of rows) {
    const ms = new Date(row.endedAt).getTime() - new Date(row.startedAt).getTime();
    if (!row.elementId || !Number.isFinite(ms) || ms < 0) continue;
    const total = totals.get(row.elementId) || { count: 0, ms: 0 };
    total.count++;
    total.ms += ms;
    totals.set(row.elementId, total);
  }
  return [...totals].map(
    ([elementId, total]): ElementDuration => ({
      elementId,
      count: total.count,
      averageMs: Math.round(total.ms / total.count),
    }),
  );
}

/** How many times each element ID comes in a list, such as the elements of the late tasks. */
export function tally(elementIds: (string | null | undefined)[]): ElementLate[] {
  const counts = new Map<string, number>();
  for (const id of elementIds) if (id) counts.set(id, (counts.get(id) || 0) + 1);
  return [...counts].map(([elementId, count]) => ({ elementId, count }));
}
