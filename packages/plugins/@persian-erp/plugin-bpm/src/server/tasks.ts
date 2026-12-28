// The task inbox: the user tasks of the engine, shown and completed through NocoBase (STORY-082), and since STORY-101
// in the task center of NocoBase beside the tasks of its own workflows, a page at a time, with taking a group task,
// deadline labels and NocoBase forms. Users never talk to the engine; these actions read it as the service user and let
// a user see only the tasks of their roles or the ones assigned to them (decision 0007, section 5).

import type { Context, Next } from '@nocobase/actions';
import { assigneeVariable } from '../common/process-variables';
import type { FormField, TaskQuery, UserTask, Variables } from './engine';
import { BpmEngineError } from './engine';
import { decisionOf, HISTORY_COLLECTION } from './instances';
import { NocoBaseForm, parseNocoBaseForm } from './nocobase-form';
import type { PluginBpmServer } from './plugin';
import { splitBusinessKey } from './worker';

export const TASKS_RESOURCE = 'bpmTasks';
/** The task type of the BPMN engine in the task center of plugin-workflow. */
export const TASK_TYPE = 'bpm';
export const TASK_SCOPES = ['all', 'mine', 'group', 'overdue'] as const;
export type TaskScope = typeof TASK_SCOPES[number];

const ASSOCIATIONS = ['belongsTo', 'hasOne', 'hasMany', 'belongsToMany', 'belongsToArray'];
const HIDDEN_INTERFACES = ['password'];
const PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
/** Hours before the deadline when a task turns yellow (BPM_TASK_RISK_HOURS). */
const RISK_HOURS = 24;
// The counter of a user is read again at most this often when the menu asks, and given up on after this long, so a
// slow engine never holds up the menu.
const STATS_TTL_MS = 30 * 1000;
const STATS_WAIT_MS = 3000;
// Changes of instances are counted for their users together, at most this many users at a time.
const STATS_DEBOUNCE_MS = 2000;
const STATS_MAX_USERS = 500;

export interface RecordField {
  name: string;
  title: string | null;
  interface: string;
  value: unknown;
  /** In a NocoBase form (STORY-101): whether the step edits it and must give it. */
  readOnly?: boolean;
  required?: boolean;
  /** The choices of a select, radio or checkbox group field. */
  options?: { value: unknown; label: string | null }[];
}

export interface TaskRecord {
  collection: string;
  collectionTitle: string | null;
  id: string | number;
  title: string | null;
}

export type DueState = 'onTime' | 'atRisk' | 'overdue';

export interface TaskRow {
  id: string;
  name: string | null;
  processKey: string;
  processName: string | null;
  businessKey: string | null;
  created: string;
  /** The same as created, under the name the task center sorts and shows by. */
  createdAt: string;
  /** When it is due, an ISO date in UTC; null when it has no deadline. */
  dueAt: string | null;
  /** Green, yellow or red in the inbox (STORY-101); null without a deadline. */
  dueState: DueState | null;
  record: TaskRecord | null;
  /** Who took the task; null while it waits for its group. */
  assignee: { id: string; nickname: string | null } | null;
  /** What the user may do with it now. */
  canTake: boolean;
  canGiveBack: boolean;
  canComplete: boolean;
}

interface CurrentUser {
  roles: string[];
  userId: string | null;
}

const riskHours = () => {
  const hours = Number(process.env.BPM_TASK_RISK_HOURS);
  return Number.isFinite(hours) && hours >= 0 ? hours : RISK_HOURS;
};

/** Green before the risk window, yellow inside it, red once it has passed. */
export function dueStateOf(dueAt: string | null, now = new Date(), hours = riskHours()): DueState | null {
  if (!dueAt) return null;
  const left = new Date(dueAt).getTime() - now.getTime();
  if (Number.isNaN(left)) return null;
  if (left < 0) return 'overdue';
  return left < hours * 3600 * 1000 ? 'atRisk' : 'onTime';
}

const positive = (value: unknown, fallback: number, max = Infinity) => {
  const number = Math.floor(Number(value));
  return Number.isFinite(number) && number >= 1 ? Math.min(number, max) : fallback;
};

export class TaskInbox {
  private statsAt = new Map<string, number>();
  private pending = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private plugin: PluginBpmServer) {}

  get actions() {
    return {
      list: (ctx: Context, next: Next) => this.list(ctx, next),
      // The action the task center of plugin-workflow lists a task type with.
      listMine: (ctx: Context, next: Next) => this.list(ctx, next),
      stats: (ctx: Context, next: Next) => this.stats(ctx, next),
      get: (ctx: Context, next: Next) => this.get(ctx, next),
      claim: (ctx: Context, next: Next) => this.claim(ctx, next),
      unclaim: (ctx: Context, next: Next) => this.unclaim(ctx, next),
      complete: (ctx: Context, next: Next) => this.complete(ctx, next),
    };
  }

  private user(ctx: Context): CurrentUser {
    const roles: string[] = Array.isArray(ctx.state.currentRoles)
      ? ctx.state.currentRoles
      : [ctx.state.currentRole].filter(Boolean);
    const userId = ctx.state.currentUser?.id;
    return { roles, userId: userId === undefined || userId === null ? null : String(userId) };
  }

  /** A task is the user's when one of their current roles is a candidate group of it, or it is assigned to them. */
  private allowed(user: CurrentUser, task: UserTask) {
    return (
      (user.userId !== null && task.assignee === user.userId) ||
      task.candidateGroups.some((group) => user.roles.includes(group))
    );
  }

  private query(user: CurrentUser, scope: TaskScope, now = new Date(), processKey?: string): TaskQuery {
    return {
      scope: scope === 'mine' ? 'mine' : scope === 'group' ? 'group' : 'any',
      assignee: user.userId,
      candidateGroups: user.roles,
      ...(scope === 'overdue' ? { dueBefore: now.toISOString() } : {}),
      // A block of one process's inbox (STORY-100) keeps its tasks.
      ...(processKey ? { processKey } : {}),
    };
  }

  private collectionTitle(name: string) {
    const collection = this.plugin.db.getCollection(name);
    return (collection?.options.title as string) || null;
  }

  // The record of the task's business key `<collection>:<id>`; seeing the task lets the user see this record.
  private async findRecord(businessKey: string | null) {
    const [name, id] = splitBusinessKey(businessKey);
    const collection = name ? this.plugin.db.getCollection(name) : null;
    if (!collection || id === null) return null;
    // A key the collection cannot hold, like text for a numeric ID, means no record rather than a broken inbox.
    const record = await this.plugin.db
      .getRepository(name)
      .findOne({ filterByTk: id })
      .catch((): null => null);
    return record ? { collection, record, name, id } : null;
  }

  // The plugin's deadline on the working calendar when the task's process gives its step one (STORY-102), else the
  // engine's due date. The registry writes the same deadline to the engine a few seconds after the task is made.
  private async dueAt(task: UserTask) {
    const process = await this.plugin.registry.processOf('camunda', task.processKey);
    const due = await this.plugin.deadlines.deadline(process, task.taskKey, task.created);
    return due ? due.toISOString() : task.dueAt ?? null;
  }

  // The nicknames of the users who took tasks; an assignee that is not a NocoBase user keeps its ID.
  private async assignees(tasks: UserTask[]) {
    const ids = [...new Set(tasks.map((task) => task.assignee).filter((id) => id && /^\d+$/.test(id)))];
    const names = new Map<string, string | null>();
    if (ids.length) {
      const users = await this.plugin.db
        .getRepository('users')
        .find({ filter: { id: { $in: ids.map(Number) } }, fields: ['id', 'nickname', 'username'] });
      for (const user of users) {
        names.set(String(user.get('id')), (user.get('nickname') as string) || (user.get('username') as string) || null);
      }
    }
    return names;
  }

  private async summary(user: CurrentUser, task: UserTask, names?: Map<string, string | null>): Promise<TaskRow> {
    const found = await this.findRecord(task.businessKey);
    let record: TaskRecord | null = null;
    if (found) {
      const titleField = (found.collection.options.titleField as string) || found.collection.filterTargetKey || 'id';
      const title = found.record.get(titleField as string);
      record = {
        collection: found.name,
        collectionTitle: this.collectionTitle(found.name),
        id: found.id,
        title: title === null || title === undefined ? null : String(title),
      };
    }
    const dueAt = await this.dueAt(task);
    const mine = user.userId !== null && task.assignee === user.userId;
    const inGroup = task.candidateGroups.some((group) => user.roles.includes(group));
    const nickname = task.assignee ? (names ?? (await this.assignees([task]))).get(task.assignee) ?? null : null;
    return {
      id: task.id,
      name: task.name,
      processKey: task.processKey,
      processName: task.processName,
      businessKey: task.businessKey,
      created: task.created,
      createdAt: task.created,
      dueAt,
      dueState: dueStateOf(dueAt),
      record,
      assignee: task.assignee ? { id: task.assignee, nickname } : null,
      canTake: !task.assignee && inGroup && user.userId !== null,
      canGiveBack: mine && task.candidateGroups.length > 0,
      canComplete: mine || (!task.assignee && inGroup),
    };
  }

  /**
   * One page of the user's open tasks: params page and pageSize (20, at most 100), and scope all, mine (assigned to
   * them), group (of their roles, also when someone took them) or overdue. The engine pages them (STORY-101).
   * The task center's «Completed» shows none: the engine's history of done tasks is not read here.
   */
  async list(ctx: Context, next: Next) {
    const user = this.user(ctx);
    const params = ctx.action.params;
    const page = positive(params.page, 1);
    const pageSize = positive(params.pageSize, PAGE_SIZE, MAX_PAGE_SIZE);
    const scope: TaskScope = TASK_SCOPES.includes(params.scope) ? params.scope : 'all';
    const processKey = typeof params.processKey === 'string' && params.processKey ? params.processKey : undefined;
    if (params.status === 'completed') {
      ctx.body = { rows: [], count: 0, page, pageSize, totalPage: 0 };
      return next();
    }
    const { items, total } = await this.plugin.withEngine(
      ctx,
      'task.list',
      (engine) =>
        engine.searchUserTasks(this.query(user, scope, new Date(), processKey), {
          offset: (page - 1) * pageSize,
          limit: pageSize,
        }),
      {},
      { readOnly: true },
    );
    const tasks = items.filter((task) => this.allowed(user, task));
    const names = await this.assignees(tasks);
    const rows = await Promise.all(tasks.map((task) => this.summary(user, task, names)));
    ctx.body = { rows, count: total, page, pageSize, totalPage: Math.ceil(total / pageSize) };
    await next();
  }

  /** The counts of the inbox's tabs, and the user's counter in the menu of the task center made fresh. */
  async stats(ctx: Context, next: Next) {
    const user = this.user(ctx);
    const now = new Date();
    const { processKey } = ctx.action.params;
    const counts = await this.plugin.withEngine(
      ctx,
      'task.stats',
      async (engine) => {
        const [all, mine, group, overdue] = await Promise.all(
          TASK_SCOPES.map((scope) => engine.countUserTasks(this.query(user, scope, now, processKey))),
        );
        return { all, mine, group, overdue };
      },
      {},
      { readOnly: true },
    );
    if (user.userId !== null) await this.refreshStats(user.userId).catch((): null => null);
    ctx.body = counts;
    await next();
  }

  // The task of filterByTk, or a 404 when it is done and a 403 when it is not the user's.
  private async task(ctx: Context) {
    const taskId = String(ctx.action.params.filterByTk || '');
    const task = taskId
      ? await this.plugin.withEngine(
          ctx,
          'task.get',
          (engine) => engine.getUserTask(taskId),
          { taskId },
          { readOnly: true },
        )
      : null;
    if (!task) ctx.throw(404, this.plugin.tr(ctx, 'The task is no longer open'));
    if (!this.allowed(this.user(ctx), task)) ctx.throw(403, this.plugin.tr(ctx, 'This task is not yours'));
    return task;
  }

  // The NocoBase form of a task, or a 400 naming what is wrong in its reference.
  private nocobaseForm(ctx: Context, task: UserTask) {
    try {
      return parseNocoBaseForm(task.formReference);
    } catch (error) {
      ctx.throw(
        400,
        this.plugin.tr(ctx, 'The form of this task is not valid: {{message}}', {
          message: (error as Error).message,
        }),
      );
    }
  }

  // The task's form: the decisions of its NocoBase form, else the form of the engine, a read that is logged only when
  // it fails.
  private async form(ctx: Context, task: UserTask, nocobase: NocoBaseForm | null): Promise<FormField[]> {
    if (nocobase) return nocobase.decisions;
    return this.plugin.withEngine(ctx, 'task.form', (engine) => engine.getTaskForm(task), this.fields(task), {
      readOnly: true,
    });
  }

  private fields(task: UserTask) {
    return {
      processKey: task.processKey,
      businessKey: task.businessKey,
      instanceId: task.processInstanceId,
      taskId: task.id,
    };
  }

  private recordField(field: { name: string; type: string; options: Record<string, any> }, value: unknown) {
    const options = field.options;
    const choices = Array.isArray(options.uiSchema?.enum)
      ? options.uiSchema.enum.map((item: any) => ({ value: item?.value ?? item, label: item?.label ?? null }))
      : undefined;
    return {
      name: field.name,
      title: options.uiSchema?.title ?? null,
      interface: options.interface,
      value: value ?? null,
      ...(choices ? { options: choices } : {}),
    } as RecordField;
  }

  async get(ctx: Context, next: Next) {
    const task = await this.task(ctx);
    const nocobase = this.nocobaseForm(ctx, task);
    const form = await this.form(ctx, task, nocobase);
    const found = await this.findRecord(task.businessKey);
    const fields: RecordField[] = [];
    if (found && nocobase) {
      // The fields the form names, in its order, as this step edits them.
      for (const item of nocobase.fields) {
        const field = found.collection.getField(item.name);
        const options = field?.options as Record<string, any>;
        if (!field || HIDDEN_INTERFACES.includes(options.interface) || ASSOCIATIONS.includes(field.type)) continue;
        fields.push({
          ...this.recordField(field, found.record.get(field.name)),
          readOnly: item.readOnly,
          required: item.required,
        });
      }
    } else if (found) {
      for (const field of found.collection.fields.values()) {
        const options = field.options as Record<string, any>;
        if (!options.interface || options.hidden || HIDDEN_INTERFACES.includes(options.interface)) continue;
        if (ASSOCIATIONS.includes(field.type)) continue;
        fields.push(this.recordField(field, found.record.get(field.name)));
      }
    }
    ctx.body = {
      ...(await this.summary(this.user(ctx), task)),
      form,
      formType: nocobase ? 'nocobase' : 'engine',
      fields,
    };
    await next();
  }

  /** Takes a group task for the user; another member then sees who took it and cannot do it (STORY-101). */
  async claim(ctx: Context, next: Next) {
    const user = this.user(ctx);
    const task = await this.task(ctx);
    if (user.userId === null || !task.candidateGroups.some((group) => user.roles.includes(group))) {
      ctx.throw(403, this.plugin.tr(ctx, 'This task is not yours'));
    }
    if (task.assignee && task.assignee !== user.userId) await this.throwTaken(ctx, task);
    if (task.assignee !== user.userId) {
      // Taken by someone else in the meantime: the log has it with taken, and the user is told by whom.
      const taken = await this.plugin.withEngine(
        ctx,
        'task.claim',
        async (engine) => {
          try {
            await engine.claimUserTask(task.id, user.userId as string);
            return false;
          } catch (error) {
            if (error instanceof BpmEngineError && error.code === 'TAKEN') return true;
            throw error;
          }
        },
        { ...this.fields(task), detail: { task: task.taskKey, assignee: user.userId } },
      );
      if (taken) await this.throwTaken(ctx, await this.reread(task));
    }
    await this.afterChange([user.userId as string], task.candidateGroups);
    ctx.body = await this.summary(user, { ...task, assignee: user.userId });
    await next();
  }

  /** Gives a task the user took back to its groups. */
  async unclaim(ctx: Context, next: Next) {
    const user = this.user(ctx);
    const task = await this.task(ctx);
    if (task.assignee !== user.userId)
      ctx.throw(403, this.plugin.tr(ctx, 'Only the one who took this task can give it back'));
    if (!task.candidateGroups.length) ctx.throw(400, this.plugin.tr(ctx, 'This task has no group to give it back to'));
    await this.plugin.withEngine(ctx, 'task.unclaim', (engine) => engine.unclaimUserTask(task.id), {
      ...this.fields(task),
      detail: { task: task.taskKey },
    });
    await this.afterChange([user.userId as string], task.candidateGroups);
    ctx.body = await this.summary(user, { ...task, assignee: null });
    await next();
  }

  private async reread(task: UserTask) {
    try {
      return (await (await this.plugin.getEngine()).getUserTask(task.id)) || task;
    } catch {
      return task;
    }
  }

  private async throwTaken(ctx: Context, task: UserTask): Promise<never> {
    const name = task.assignee ? (await this.assignees([task])).get(task.assignee) ?? task.assignee : null;
    ctx.throw(
      409,
      name
        ? this.plugin.tr(ctx, 'This task has been taken by {{name}}', { name })
        : this.plugin.tr(ctx, 'Someone else has taken this task'),
    );
  }

  /**
   * Completes the task: values are the variables of its form, each as its type. With a NocoBase form, values.record
   * holds the fields of the record the step edits, which are saved in NocoBase in the same transaction; only the
   * decisions go to the engine.
   */
  async complete(ctx: Context, next: Next) {
    const user = this.user(ctx);
    const task = await this.task(ctx);
    if (task.assignee && task.assignee !== user.userId) await this.throwTaken(ctx, task);
    const nocobase = this.nocobaseForm(ctx, task);
    const form = await this.form(ctx, task, nocobase);
    const values = ctx.action.params.values || {};
    const variables = this.formValues(ctx, form, values);
    // Who did the step, for a later step given to the same person in the properties panel (STORY-104).
    if (user.userId !== null) variables[assigneeVariable(task.taskKey)] = user.userId;
    const finish = () =>
      // The names of the fields go in the log, never their values.
      this.plugin.withEngine(ctx, 'task.complete', (engine) => engine.completeUserTask(task.id, variables), {
        ...this.fields(task),
        detail: { task: task.taskKey, fields: Object.keys(variables) },
      });
    if (nocobase) {
      const found = await this.findRecord(task.businessKey);
      if (!found || found.name !== nocobase.collection) {
        ctx.throw(
          400,
          this.plugin.tr(ctx, 'The record of this task is not in {{collection}}', {
            collection: nocobase.collection,
          }),
        );
      }
      const record = this.recordValues(ctx, nocobase, found.record, values.record);
      // The record is saved only when the engine takes the decisions, and the other way round.
      await this.plugin.db.sequelize.transaction(async (transaction) => {
        if (Object.keys(record).length) {
          await this.plugin.db
            .getRepository(found.name)
            .update({ filterByTk: found.id, values: record, transaction, context: ctx });
        }
        await finish();
      });
    } else {
      await finish();
    }
    // Who did it, with the decision and comment, for the instance's history (STORY-098).
    // The task is done in the engine by now, so a history row that is not saved is logged, not answered as an error.
    const { decision, comment } = decisionOf(form, variables);
    await this.plugin.db
      .getRepository(HISTORY_COLLECTION)
      .create({
        values: {
          builder: 'camunda',
          instanceId: task.processInstanceId,
          kind: 'task',
          stepId: task.taskKey,
          stepName: task.name,
          taskId: task.id,
          userId: ctx.state.currentUser?.id ?? null,
          decision,
          comment,
        },
      })
      .catch((error: Error) =>
        this.plugin.app.logger.warn(`bpm: the history of task ${task.id} was not saved: ${error.message}`, {
          module: 'bpm',
        }),
      );
    // The next step shows in bpmInstances once the engine's searches have it (STORY-095).
    this.plugin.registry.later('camunda', task.processInstanceId);
    await this.afterChange([user.userId, task.assignee].filter(Boolean) as string[], task.candidateGroups);
    ctx.body = { id: task.id };
    await next();
  }

  // Only the fields the step edits; a required one must have a value, given now or already in the record.
  private recordValues(ctx: Context, form: NocoBaseForm, record: { get(name: string): unknown }, given: unknown) {
    const input = given && typeof given === 'object' ? (given as Record<string, unknown>) : {};
    const values: Record<string, unknown> = {};
    const collection = this.plugin.db.getCollection(form.collection);
    for (const field of form.fields) {
      const options = collection?.getField(field.name)?.options as Record<string, any> | undefined;
      if (!options || field.readOnly || ASSOCIATIONS.includes(options.type)) continue;
      if (HIDDEN_INTERFACES.includes(options.interface)) continue;
      const empty = (value: unknown) => value === undefined || value === null || value === '';
      if (field.name in input) values[field.name] = input[field.name] === '' ? null : input[field.name];
      const value = field.name in input ? input[field.name] : record.get(field.name);
      if (field.required && empty(value)) {
        const label = (options.uiSchema?.title as string) || field.name;
        ctx.throw(400, this.plugin.tr(ctx, 'Fill in {{label}}', { label }));
      }
    }
    return values;
  }

  // Only the fields of the task's form go to the engine, each as its type; anything else in the request is dropped.
  private formValues(ctx: Context, form: FormField[], values: Record<string, unknown>): Variables {
    const variables: Variables = {};
    for (const field of form) {
      const value = values[field.id];
      const label = field.label || field.id;
      if (value === undefined || value === null || value === '') {
        if (field.required) ctx.throw(400, this.plugin.tr(ctx, 'Fill in {{label}}', { label }));
        continue;
      }
      const invalid = () => ctx.throw(400, this.plugin.tr(ctx, 'The value of {{label}} is not valid', { label }));
      switch (field.type) {
        case 'boolean':
          if (value !== true && value !== false && value !== 'true' && value !== 'false') invalid();
          variables[field.id] = value === true || value === 'true';
          break;
        case 'long':
          if (!Number.isSafeInteger(Number(value))) invalid();
          variables[field.id] = Number(value);
          break;
        case 'date': {
          const date = new Date(String(value));
          if (Number.isNaN(date.getTime())) invalid();
          variables[field.id] = date.toISOString();
          break;
        }
        case 'enum':
          if (!field.options.some((option) => option.id === String(value))) invalid();
          variables[field.id] = String(value);
          break;
        default:
          variables[field.id] = String(value);
      }
    }
    return variables;
  }

  // ---- The counter of the task center (STORY-101) ----

  private get workflow() {
    return (this.plugin.app.pm.get('workflow') as unknown) as
      | {
          updateTasksStats?(
            userId: number,
            type: string,
            stats: { pending: number; all: number },
            options: Record<string, unknown>,
          ): Promise<void>;
        }
      | undefined;
  }

  /**
   * The user's row of the task center's counter: pending is what waits for them, the tasks assigned to them and the
   * group tasks nobody took. The user's roles come from the database, so it is the same whoever asks.
   */
  async refreshStats(userId: string) {
    const workflow = this.workflow;
    if (!workflow?.updateTasksStats || !/^\d+$/.test(userId)) return null;
    const roles = (
      await this.plugin.db
        .getRepository('rolesUsers')
        .find({ filter: { userId: Number(userId) }, fields: ['roleName'] })
    ).map((row) => row.get('roleName') as string);
    const engine = await this.plugin.getEngine();
    const base = { assignee: userId, candidateGroups: roles };
    const [mine, free, group] = await Promise.all([
      engine.countUserTasks({ ...base, scope: 'mine' }),
      roles.length ? engine.countUserTasks({ ...base, scope: 'group', unassigned: true }) : 0,
      roles.length ? engine.countUserTasks({ ...base, scope: 'group' }) : 0,
    ]);
    // all only tells the task center to show the type; a group task the user took is in mine and group both.
    const stats = { pending: mine + free, all: Math.max(mine + free, group) };
    await workflow.updateTasksStats(Number(userId), TASK_TYPE, stats, {});
    this.statsAt.set(userId, Date.now());
    return stats;
  }

  /** The counter of the signed-in user, when the menu reads it and it is older than 30 seconds. */
  async freshStats(userId: string) {
    if (Date.now() - (this.statsAt.get(userId) ?? 0) < STATS_TTL_MS) return;
    // Marked first, so a menu that asks again while the engine is down does not wait each time.
    this.statsAt.set(userId, Date.now());
    let timer: NodeJS.Timeout | undefined;
    const wait = new Promise((resolve) => (timer = setTimeout(resolve, STATS_WAIT_MS)));
    const run = this.refreshStats(userId).catch((error) => {
      this.plugin.app.logger.debug(`bpm: the task counter was not read: ${(error as Error).message}`, {
        module: 'bpm',
      });
    });
    await Promise.race([run, wait]);
    clearTimeout(timer);
  }

  /** Counts again, a moment later and together, for these users and the members of these roles. */
  async afterChange(userIds: string[], roles: string[] = []) {
    for (const id of userIds) this.pending.add(id);
    if (roles.length) {
      const members = await this.plugin.db
        .getRepository('rolesUsers')
        .find({ filter: { roleName: { $in: roles } }, fields: ['userId'], limit: STATS_MAX_USERS });
      for (const row of members) this.pending.add(String(row.get('userId')));
    }
    if (this.timer || !this.pending.size) return;
    this.timer = setTimeout(() => this.flush(), STATS_DEBOUNCE_MS);
  }

  /** Counts the waiting users now; the tests call it instead of waiting. */
  async flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const users = [...this.pending].slice(0, STATS_MAX_USERS);
    this.pending.clear();
    for (const userId of users) {
      try {
        await this.refreshStats(userId);
      } catch (error) {
        this.plugin.app.logger.debug(`bpm: the task counter was not read: ${(error as Error).message}`, {
          module: 'bpm',
        });
      }
    }
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
  }
}

export default TaskInbox;
