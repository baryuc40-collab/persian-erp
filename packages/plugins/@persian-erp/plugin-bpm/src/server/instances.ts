// The page of one instance and the work of a process manager on it (STORY-098): where it has been on its model,
// its history with names, decisions and Jalali times, and assign, suspend, resume, cancel and move. Each piece of work
// goes to the engine or the workflow plugin, and is kept with the user, time and reason in bpmHistory and bpmEvents.

import type { Context, Next } from '@nocobase/actions';
import {
  abortExecution,
  EXECUTION_REASON,
  EXECUTION_STATUS,
  getExecutionLockKey,
  isLockAcquireError,
  JOB_STATUS,
} from '@nocobase/plugin-workflow';
import type {
  BpmEngine,
  ElementRun,
  FormField,
  InstanceAction,
  InstancePath,
  InstanceState,
  Variables,
} from './engine';
import { BpmEngineError } from './engine';
import { modelSteps } from './operaton';
import type { PluginBpmServer } from './plugin';
import { INSTANCES_COLLECTION, OPEN_STATUSES } from './registry';

export const HISTORY_COLLECTION = 'bpmHistory';
/** The ACL snippet «manage instances»: the instance page and the work of a process manager. */
export const INSTANCES_SNIPPET = 'pm.bpm.instances';
/** The actions of bpmInstances behind the snippet. */
export const MANAGER_ACTIONS = ['detail', 'people', 'assign', 'suspend', 'resume', 'cancel', 'move'];
const MAX_REASON = 2000;
const MAX_PEOPLE = 20;

type Row = { get(name: string): any; toJSON(): any };
type Values = Record<string, unknown>;

/** A step of the history, oldest first; `current` is where the instance waits now. */
export interface HistoryEntry {
  kind: 'start' | 'step' | 'task' | 'current' | InstanceAction;
  at: string | null;
  stepId: string | null;
  stepName: string | null;
  /** completed or terminated for a step that ended, active for where it waits. */
  state: ElementRun['state'] | null;
  user: Person | null;
  decision: { field: string; label: string | null; type: string; value: unknown }[] | null;
  comment: string | null;
  reason: string | null;
  /** For the current step: who has it, the roles that may take it and when it is due. */
  assignees: Person[] | null;
  candidateGroups: string[] | null;
  dueAt: string | null;
  detail: Values | null;
}

export interface Person {
  id: number | string;
  nickname: string | null;
}

// An element that is not a step a person sees: gateways, flows and the start, which the history shows on its own.
const NOT_A_STEP = /gateway|sequence_?flow|start_?event/i;
const DECISION_TYPES = ['boolean', 'enum'];

const iso = (value: unknown) => {
  if (value === undefined || value === null || value === '') return null;
  const date = new Date(value as string);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/** The decision and comment of a user task done: its yes-or-no and choice fields, and its text fields. */
export function decisionOf(form: FormField[], variables: Variables) {
  const decision: HistoryEntry['decision'] = [];
  const comments: string[] = [];
  for (const field of form) {
    const value = variables[field.id];
    if (value === undefined || value === null || value === '') continue;
    if (DECISION_TYPES.includes(field.type)) {
      const option = field.options.find((item) => item.id === String(value));
      decision.push({ field: field.id, label: field.label, type: field.type, value: option?.name ?? value });
    } else if (field.type === 'string') {
      comments.push(String(value));
    }
  }
  return { decision: decision.length ? decision : null, comment: comments.join('\n') || null };
}

export class BpmInstances {
  constructor(private bpm: PluginBpmServer) {}

  get actions() {
    const actions: Record<string, (ctx: Context, next: Next) => Promise<void>> = {
      detail: (ctx, next) => this.detail(ctx, next),
      people: (ctx, next) => this.people(ctx, next),
      assign: (ctx, next) => this.assign(ctx, next),
      suspend: (ctx, next) => this.suspend(ctx, next),
      resume: (ctx, next) => this.resume(ctx, next),
      cancel: (ctx, next) => this.cancel(ctx, next),
      move: (ctx, next) => this.move(ctx, next),
    };
    return actions;
  }

  private get db() {
    return this.bpm.db;
  }

  private get instances() {
    return this.db.getRepository(INSTANCES_COLLECTION);
  }

  private get history() {
    return this.db.getRepository(HISTORY_COLLECTION);
  }

  /** The instance of filterByTk (the row's ID), or of values or params {builder, instanceId}; else a 404. */
  private async row(ctx: Context): Promise<Row> {
    const params = ctx.action.params as Values;
    const values = (params.values || {}) as Values;
    const builder = values.builder ?? params.builder;
    const instanceId = values.instanceId ?? params.instanceId;
    let row: Row | null = null;
    if (params.filterByTk !== undefined && params.filterByTk !== null && params.filterByTk !== '') {
      row = await this.instances.findOne({ filterByTk: params.filterByTk as string });
    } else if (builder && instanceId) {
      row = await this.instances.findOne({ filter: { builder: String(builder), instanceId: String(instanceId) } });
    }
    if (!row) ctx.throw(404, this.bpm.tr(ctx, 'There is no such process instance'));
    return row;
  }

  private fields(row: Row) {
    return {
      processKey: row.get('processKey'),
      businessKey: row.get('businessKey'),
      instanceId: row.get('instanceId'),
    };
  }

  private async usersById(ids: unknown[]): Promise<Map<string, Person>> {
    const keys = [...new Set(ids.filter((id) => id !== null && id !== undefined && /^\d+$/.test(String(id))))];
    if (!keys.length) return new Map();
    const users = await this.db.getRepository('users').find({
      filter: { id: { $in: keys.map(String) } },
      fields: ['id', 'nickname', 'username'],
    });
    return new Map(
      users.map((user: Row) => [
        String(user.get('id')),
        { id: user.get('id'), nickname: user.get('nickname') || user.get('username') || null },
      ]),
    );
  }

  /** The users to give a task to, for the assign field: those whose name or user name has `q`, up to MAX_PEOPLE. */
  async people(ctx: Context, next: Next) {
    const q = String((ctx.action.params as Values).q ?? '').trim();
    const filter = q ? { $or: [{ nickname: { $includes: q } }, { username: { $includes: q } }] } : {};
    const users = await this.db.getRepository('users').find({
      filter,
      fields: ['id', 'nickname', 'username'],
      sort: ['id'],
      limit: MAX_PEOPLE,
    });
    ctx.body = users.map((user: Row) => ({
      id: user.get('id'),
      nickname: user.get('nickname') || user.get('username') || null,
    }));
    await next();
  }

  // --- the page ---------------------------------------------------------------------------------------------------

  async detail(ctx: Context, next: Next) {
    const row = await this.row(ctx);
    const instance = await this.instances.findOne({
      filterByTk: row.get('id'),
      appends: ['process', 'requester', 'assignee'],
    });
    const notes: Row[] = await this.history.find({
      filter: { builder: row.get('builder'), instanceId: row.get('instanceId') },
      appends: ['user'],
      sort: ['createdAt', 'id'],
    });
    const result =
      row.get('builder') === 'nocobase'
        ? await this.workflowDetail(row, notes)
        : await this.engineDetail(ctx, row, notes);
    // The user a task was given to, by name.
    const targets = await this.usersById(result.history.map((entry) => entry.kind === 'assign' && entry.detail?.to));
    for (const entry of result.history) {
      if (entry.kind === 'assign' && entry.detail?.to) {
        entry.detail = { ...entry.detail, toUser: targets.get(String(entry.detail.to)) ?? null };
      }
    }
    ctx.body = { instance: instance.toJSON(), ...result };
    await next();
  }

  private note(row: Row): HistoryEntry {
    const user = row.get('user') as Row | null;
    return {
      kind: row.get('kind'),
      at: iso(row.get('createdAt')),
      stepId: row.get('stepId') ?? null,
      stepName: row.get('stepName') ?? null,
      state: null,
      user: user
        ? { id: user.get('id'), nickname: user.get('nickname') || user.get('username') || null }
        : row.get('userId')
        ? { id: row.get('userId'), nickname: null }
        : null,
      decision: row.get('decision') ?? null,
      comment: row.get('comment') ?? null,
      reason: row.get('reason') ?? null,
      assignees: null,
      candidateGroups: null,
      dueAt: null,
      detail: row.get('detail') ?? null,
    };
  }

  private entry(values: Partial<HistoryEntry> & Pick<HistoryEntry, 'kind'>): HistoryEntry {
    return {
      at: null,
      stepId: null,
      stepName: null,
      state: null,
      user: null,
      decision: null,
      comment: null,
      reason: null,
      assignees: null,
      candidateGroups: null,
      dueAt: null,
      detail: null,
      ...values,
    };
  }

  /**
   * The history: the start, each step that ended (a user task done through NocoBase with its user, decision and
   * comment), each piece of a manager's work, oldest first, and then the steps it waits at now.
   */
  private timeline(row: Row, requester: Person | null, steps: ElementRun[], notes: Row[], current: HistoryEntry[]) {
    const entries: HistoryEntry[] = [
      this.entry({ kind: 'start', at: iso(row.get('startedAt')), user: requester, state: 'completed' }),
    ];
    const tasks = notes.filter((note) => note.get('kind') === 'task');
    const used = new Set<Row>();
    for (const step of steps) {
      if (step.state === 'active' || NOT_A_STEP.test(step.type || '')) continue;
      // The task done through NocoBase at this step, the first one not yet shown.
      const task = tasks.find((note) => !used.has(note) && note.get('stepId') === step.elementId);
      if (task) used.add(task);
      const base = task ? this.note(task) : this.entry({ kind: 'step' });
      entries.push({
        ...base,
        kind: task ? 'task' : 'step',
        at: iso(step.endedAt) ?? base.at,
        stepId: step.elementId,
        stepName: step.name ?? base.stepName,
        state: step.state,
      });
    }
    for (const note of notes) if (!used.has(note)) entries.push(this.note(note));
    entries.sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
    return [...entries, ...current];
  }

  private async engineDetail(ctx: Context, row: Row, notes: Row[]) {
    let engineError: string | null = null;
    let data: {
      xml: string | null;
      path: InstancePath;
      state: InstanceState | null;
      actions: readonly InstanceAction[];
    } | null = null;
    try {
      data = await this.bpm.withEngine(
        ctx,
        'instance.detail',
        async (engine) => {
          const instanceId = row.get('instanceId');
          const [xml, path, state] = await Promise.all([
            engine.getInstanceModel(instanceId),
            engine.getInstancePath(instanceId),
            engine.getInstance(instanceId),
          ]);
          return { xml, path, state, actions: engine.instanceActions };
        },
        this.fields(row),
        { readOnly: true },
      );
    } catch (error) {
      // The page still shows what NocoBase keeps when the engine cannot be read.
      if ((error as { status?: number }).status !== 400) throw error;
      engineError = (error as Error).message;
    }
    const state = data?.state ?? null;
    // An instance that ended here stays ended while the engine's reads catch up with the change.
    const status = OPEN_STATUSES.includes(row.get('status')) ? state?.status ?? row.get('status') : row.get('status');
    const tasks = state?.tasks ?? [];
    const people = await this.usersById([row.get('requesterId'), ...tasks.map((task) => task.assignee)]);
    const current = (data?.path.elements ?? [])
      .filter((step) => step.state === 'active')
      .map((step) => {
        const stepTasks = tasks.filter((task) => task.taskKey === step.elementId);
        return this.entry({
          kind: 'current',
          at: iso(step.startedAt),
          stepId: step.elementId,
          stepName: step.name,
          state: 'active',
          assignees: stepTasks
            .map((task) => task.assignee)
            .filter(Boolean)
            .map((id) => people.get(String(id)) ?? { id: id as string, nickname: null }),
          candidateGroups: [...new Set(stepTasks.flatMap((task) => task.candidateGroups))],
          dueAt:
            stepTasks
              .map((task) => task.dueAt)
              .filter(Boolean)
              .sort()[0] ?? null,
          detail: stepTasks.length ? { tasks: stepTasks.map((task) => task.id) } : null,
        });
      });
    return {
      engineError,
      status,
      actions: data ? this.allowed(data.actions, status, tasks.length > 0) : [],
      diagram: data?.xml ? { kind: 'bpmn', xml: data.xml } : null,
      path: data?.path ?? { elements: [], flows: [] },
      steps: data?.xml ? modelSteps(data.xml) : [],
      tasks: tasks.map((task) => ({
        id: task.id,
        name: task.name,
        stepId: task.taskKey,
        assignee: task.assignee ? people.get(String(task.assignee)) ?? { id: task.assignee, nickname: null } : null,
        candidateGroups: task.candidateGroups,
        dueAt: task.dueAt,
      })),
      history: this.timeline(
        row,
        people.get(String(row.get('requesterId'))) ?? null,
        data?.path.elements ?? [],
        notes,
        current,
      ),
    };
  }

  /** The work that fits the instance now, of what its engine does. */
  private allowed(actions: readonly InstanceAction[], status: string, hasTasks: boolean): InstanceAction[] {
    if (!OPEN_STATUSES.includes(status)) return [];
    return actions.filter((action) => {
      if (action === 'assign') return hasTasks && status !== 'suspended';
      if (action === 'suspend') return status !== 'suspended';
      if (action === 'resume') return status === 'suspended';
      if (action === 'move') return status !== 'suspended';
      return true;
    });
  }

  private async workflowDetail(row: Row, notes: Row[]) {
    const executionId = row.get('instanceId');
    const execution = await this.db.getRepository('executions').findOne({ filterByTk: executionId });
    const nodes: Row[] = execution
      ? await this.db
          .getRepository('flow_nodes')
          .find({ filter: { workflowId: execution.get('workflowId') }, sort: ['id'] })
      : [];
    const jobs: Row[] = execution
      ? await this.db.getRepository('jobs').find({ filter: { executionId }, sort: ['id'] })
      : [];
    const manual: Row[] =
      execution && this.db.getCollection('workflowManualTasks')
        ? await this.db.getRepository('workflowManualTasks').find({ filter: { executionId }, sort: ['id'] })
        : [];
    const nodeOf = new Map(nodes.map((node) => [String(node.get('id')), node]));
    const people = await this.usersById([row.get('requesterId'), ...manual.map((task) => task.get('userId'))]);
    const elements: ElementRun[] = jobs.map((job) => {
      const node = nodeOf.get(String(job.get('nodeId')));
      const status = job.get('status');
      return {
        id: String(job.get('id')),
        elementId: node?.get('key') ?? String(job.get('nodeId')),
        name: node?.get('title') ?? null,
        type: node?.get('type') ?? null,
        state: status === JOB_STATUS.PENDING ? 'active' : status === JOB_STATUS.RESOLVED ? 'completed' : 'terminated',
        startedAt: iso(job.get('createdAt')),
        endedAt: status === JOB_STATUS.PENDING ? null : iso(job.get('updatedAt')),
      };
    });
    const history: HistoryEntry[] = [
      this.entry({
        kind: 'start',
        at: iso(row.get('startedAt')),
        user: people.get(String(row.get('requesterId'))) ?? null,
        state: 'completed',
      }),
    ];
    const current: HistoryEntry[] = [];
    for (const [index, job] of jobs.entries()) {
      const element = elements[index];
      const tasks = manual.filter((task) => String(task.get('jobId')) === String(job.get('id')));
      if (element.state === 'active') {
        current.push(
          this.entry({
            kind: 'current',
            at: element.startedAt,
            stepId: element.elementId,
            stepName: element.name,
            state: 'active',
            assignees: tasks
              .filter((task) => task.get('status') === JOB_STATUS.PENDING)
              .map((task) => people.get(String(task.get('userId'))) ?? { id: task.get('userId'), nickname: null }),
            dueAt: iso(row.get('dueAt')),
          }),
        );
        continue;
      }
      // A manual node shows who decided and how; others only that they ran.
      const done = tasks.filter((task) => task.get('status') !== JOB_STATUS.PENDING);
      if (!done.length) {
        history.push(
          this.entry({
            kind: 'step',
            at: element.endedAt,
            stepId: element.elementId,
            stepName: element.name,
            state: element.state,
          }),
        );
      }
      for (const task of done) {
        history.push(
          this.entry({
            kind: 'task',
            at: iso(task.get('updatedAt')) ?? element.endedAt,
            stepId: element.elementId,
            stepName: element.name,
            state: element.state,
            user: people.get(String(task.get('userId'))) ?? { id: task.get('userId'), nickname: null },
            decision: [
              {
                field: 'status',
                label: null,
                type: 'status',
                value:
                  task.get('status') === JOB_STATUS.RESOLVED
                    ? 'resolved'
                    : task.get('status') === JOB_STATUS.REJECTED
                    ? 'rejected'
                    : String(task.get('status')),
              },
            ],
          }),
        );
      }
    }
    history.push(...notes.map((note) => this.note(note)));
    history.sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
    const status = row.get('status');
    return {
      engineError: null,
      status,
      // A workflow's manual task goes only to the users its node names, so it is not handed to another (see the story).
      actions: OPEN_STATUSES.includes(status) && execution && !execution.get('status') ? ['cancel'] : [],
      diagram: {
        kind: 'workflow',
        nodes: nodes.map((node) => ({
          id: node.get('id'),
          key: node.get('key'),
          title: node.get('title'),
          type: node.get('type'),
          upstreamId: node.get('upstreamId'),
          downstreamId: node.get('downstreamId'),
          branchIndex: node.get('branchIndex'),
        })),
      },
      path: { elements, flows: null },
      steps: [],
      tasks: [],
      history: [...history, ...current],
    };
  }

  // --- the work of a process manager ------------------------------------------------------------------------------

  private reason(ctx: Context, required: boolean) {
    const values = (ctx.action.params.values || {}) as Values;
    const reason = typeof values.reason === 'string' ? values.reason.trim() : '';
    if (required && !reason) ctx.throw(400, this.bpm.tr(ctx, 'Write the reason'));
    if (reason.length > MAX_REASON) ctx.throw(400, this.bpm.tr(ctx, 'The reason is too long'));
    return reason || null;
  }

  /** The instance for a piece of work, refused when it has ended or its builder or engine does not do it. */
  private async open(ctx: Context, action: InstanceAction) {
    const row = await this.row(ctx);
    if (!OPEN_STATUSES.includes(row.get('status'))) {
      ctx.throw(400, this.bpm.tr(ctx, 'This process instance has ended'));
    }
    if (row.get('builder') === 'nocobase' && action !== 'cancel') {
      ctx.throw(400, this.bpm.tr(ctx, 'A NocoBase workflow cannot do this'));
    }
    return row;
  }

  private async keep(ctx: Context, row: Row, kind: InstanceAction, values: Values) {
    await this.history.create({
      values: {
        builder: row.get('builder'),
        instanceId: row.get('instanceId'),
        kind,
        userId: ctx.state.currentUser?.id ?? null,
        ...values,
      },
    });
  }

  /** The row at once, as the engine's searches follow it by a moment; the registry reads it again after. */
  private async update(row: Row, values: Values) {
    await this.instances.update({ filterByTk: row.get('id'), values: { ...values, syncedAt: new Date() } });
    if (row.get('builder') === 'camunda') this.bpm.registry.later('camunda', row.get('instanceId'));
    return this.instances.findOne({ filterByTk: row.get('id') });
  }

  private engineAction<T>(
    ctx: Context,
    row: Row,
    action: InstanceAction,
    run: (engine: BpmEngine) => Promise<T>,
    detail: Values,
  ) {
    return this.bpm.withEngine(
      ctx,
      `instance.${action}`,
      async (engine) => {
        if (!engine.instanceActions.includes(action)) throw new BpmEngineError('The BPMN engine cannot do this');
        return run(engine);
      },
      { ...this.fields(row), detail },
    );
  }

  /** Gives an open user task of the instance to another user: values {taskId, userId, reason}. */
  async assign(ctx: Context, next: Next) {
    const row = await this.open(ctx, 'assign');
    const values = (ctx.action.params.values || {}) as Values;
    const reason = this.reason(ctx, false);
    const taskId = String(values.taskId ?? '').trim();
    const userId = String(values.userId ?? '').trim();
    if (!taskId) ctx.throw(400, this.bpm.tr(ctx, 'Choose the task'));
    const user = /^\d+$/.test(userId) ? await this.db.getRepository('users').findOne({ filterByTk: userId }) : null;
    if (!user) ctx.throw(400, this.bpm.tr(ctx, 'Choose the user to give the task to'));
    const task = await this.engineAction(
      ctx,
      row,
      'assign',
      async (engine) => {
        const found = await engine.getUserTask(taskId);
        if (!found || String(found.processInstanceId) !== String(row.get('instanceId'))) {
          throw new BpmEngineError('The task is no longer open', {}, 404);
        }
        await engine.assignUserTask(taskId, userId);
        return found;
      },
      { taskId, to: userId, reason },
    );
    await this.keep(ctx, row, 'assign', {
      stepId: task.taskKey,
      stepName: task.name,
      taskId,
      reason,
      detail: { from: task.assignee, to: userId },
    });
    ctx.body = await this.update(row, { assigneeId: userId });
    await next();
  }

  async suspend(ctx: Context, next: Next) {
    const row = await this.open(ctx, 'suspend');
    if (row.get('status') === 'suspended')
      ctx.throw(400, this.bpm.tr(ctx, 'This process instance is suspended already'));
    const reason = this.reason(ctx, true);
    await this.engineAction(ctx, row, 'suspend', (engine) => engine.suspendInstance(row.get('instanceId')), { reason });
    await this.keep(ctx, row, 'suspend', { reason });
    ctx.body = await this.update(row, { status: 'suspended' });
    await next();
  }

  async resume(ctx: Context, next: Next) {
    const row = await this.open(ctx, 'resume');
    if (row.get('status') !== 'suspended') ctx.throw(400, this.bpm.tr(ctx, 'This process instance is not suspended'));
    const reason = this.reason(ctx, false);
    await this.engineAction(ctx, row, 'resume', (engine) => engine.resumeInstance(row.get('instanceId')), { reason });
    await this.keep(ctx, row, 'resume', { reason });
    ctx.body = await this.update(row, { status: 'active' });
    await next();
  }

  /** Ends the instance with a reason: in the engine, or the workflow execution of NocoBase. */
  async cancel(ctx: Context, next: Next) {
    const row = await this.open(ctx, 'cancel');
    const reason = this.reason(ctx, true);
    if (row.get('builder') === 'nocobase') {
      await this.cancelExecution(ctx, row, reason);
    } else {
      await this.engineAction(
        ctx,
        row,
        'cancel',
        async (engine) => {
          const { canceled } = await engine.cancelInstance(row.get('instanceId'), reason);
          if (canceled) return;
          // It ended in the engine meanwhile: the row follows the engine, not this call.
          this.bpm.registry.later(row.get('builder'), row.get('instanceId'));
          throw new BpmEngineError('This process instance has ended');
        },
        { reason },
      );
    }
    await this.keep(ctx, row, 'cancel', { reason, stepId: row.get('currentStepId'), stepName: row.get('currentStep') });
    ctx.body = await this.update(row, {
      status: 'canceled',
      endedAt: new Date(),
      currentStep: null,
      currentStepId: null,
      assigneeId: null,
      candidateGroups: null,
      dueAt: null,
    });
    await next();
  }

  // As the workflow plugin's own executions:cancel, under the same lock, and logged like an exchange with the engine.
  private async cancelExecution(ctx: Context, row: Row, reason: string) {
    const workflow = this.bpm.app.pm.get('workflow') as any;
    const execution = await this.db.getRepository('executions').findOne({ filterByTk: row.get('instanceId') });
    if (!workflow || !execution) ctx.throw(404, this.bpm.tr(ctx, 'There is no such process instance'));
    if (execution.get('status') !== EXECUTION_STATUS.STARTED && execution.get('status') !== EXECUTION_STATUS.QUEUEING) {
      ctx.throw(400, this.bpm.tr(ctx, 'This process instance has ended'));
    }
    const fields = {
      ...this.fields(row),
      userId: ctx.state.currentUser?.id ?? null,
      detail: { builder: 'nocobase', reason },
    };
    try {
      const lock = await this.bpm.app.lockManager.tryAcquire(getExecutionLockKey(execution.get('id')));
      await lock.runExclusive(
        () => abortExecution(workflow, execution, { reason: EXECUTION_REASON.MANUAL_CANCEL }),
        60 * 1000,
      );
    } catch (error) {
      await this.bpm.events.fail('instance.cancel', fields, error);
      if (isLockAcquireError(error))
        ctx.throw(409, this.bpm.tr(ctx, 'The workflow is running this instance now; try again'));
      throw error;
    }
    await this.bpm.events.note('instance.cancel', fields);
  }

  /** Moves the instance to another step of its model: values {to, from?, reason}; `from` the element runs to end. */
  async move(ctx: Context, next: Next) {
    const row = await this.open(ctx, 'move');
    if (row.get('status') === 'suspended') ctx.throw(400, this.bpm.tr(ctx, 'Resume the process instance first'));
    const values = (ctx.action.params.values || {}) as Values;
    const reason = this.reason(ctx, true);
    const to = String(values.to ?? '').trim();
    const from = Array.isArray(values.from) ? values.from.map(String).filter(Boolean) : [];
    if (!to) ctx.throw(400, this.bpm.tr(ctx, 'Choose the step to move to'));
    const step = await this.engineAction(
      ctx,
      row,
      'move',
      async (engine) => {
        const xml = await engine.getInstanceModel(row.get('instanceId'));
        const target = xml ? modelSteps(xml).find((item) => item.id === to) : null;
        if (!target) throw new BpmEngineError('There is no step {{step}} in the model', { step: to });
        await engine.moveInstance(row.get('instanceId'), { from, to, reason });
        return target;
      },
      { to, from, reason },
    );
    await this.keep(ctx, row, 'move', {
      stepId: step.id,
      stepName: step.name,
      reason,
      detail: { from, fromSteps: row.get('currentStepId') },
    });
    ctx.body = await this.update(row, { currentStep: step.name || step.id, currentStepId: step.id });
    await next();
  }
}
