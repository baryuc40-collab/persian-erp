// The task inbox of STORY-082: the user tasks of the engine, shown and completed through NocoBase. Users never talk to
// the engine; these actions read it as the service user and let a user see only the tasks of their roles or the ones
// assigned to them (decision 0007, section 5).

import type { Context, Next } from '@nocobase/actions';
import { assigneeVariable } from '../common/process-variables';
import type { FormField, UserTask, Variables } from './engine';
import { decisionOf, HISTORY_COLLECTION } from './instances';
import type { PluginBpmServer } from './plugin';
import { splitBusinessKey } from './worker';

export const TASKS_RESOURCE = 'bpmTasks';

const ASSOCIATIONS = ['belongsTo', 'hasOne', 'hasMany', 'belongsToMany', 'belongsToArray'];
const HIDDEN_INTERFACES = ['password'];

export interface RecordField {
  name: string;
  title: string | null;
  interface: string;
  value: unknown;
}

export interface TaskRecord {
  collection: string;
  collectionTitle: string | null;
  id: string | number;
  title: string | null;
}

export interface TaskRow {
  id: string;
  name: string | null;
  processKey: string;
  processName: string | null;
  businessKey: string | null;
  created: string;
  /** When it is due, an ISO date in UTC; null when it has no deadline. */
  dueAt: string | null;
  record: TaskRecord | null;
}

export class TaskInbox {
  constructor(private plugin: PluginBpmServer) {}

  get actions() {
    return {
      list: (ctx: Context, next: Next) => this.list(ctx, next),
      get: (ctx: Context, next: Next) => this.get(ctx, next),
      complete: (ctx: Context, next: Next) => this.complete(ctx, next),
    };
  }

  private user(ctx: Context) {
    const roles: string[] = Array.isArray(ctx.state.currentRoles)
      ? ctx.state.currentRoles
      : [ctx.state.currentRole].filter(Boolean);
    const userId = ctx.state.currentUser?.id;
    return { roles, userId: userId === undefined || userId === null ? null : String(userId) };
  }

  /** A task is the user's when one of their current roles is a candidate group of it, or it is assigned to them. */
  private allowed(ctx: Context, task: UserTask) {
    const { roles, userId } = this.user(ctx);
    return (userId !== null && task.assignee === userId) || task.candidateGroups.some((group) => roles.includes(group));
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

  private async summary(task: UserTask): Promise<TaskRow> {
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
    return {
      id: task.id,
      name: task.name,
      processKey: task.processKey,
      processName: task.processName,
      businessKey: task.businessKey,
      created: task.created,
      dueAt: await this.dueAt(task),
      record,
    };
  }

  async list(ctx: Context, next: Next) {
    const { roles, userId } = this.user(ctx);
    const tasks = await this.plugin.withEngine(
      ctx,
      'task.list',
      (engine) => engine.listUserTasks({ candidateGroups: roles, assignee: userId ?? undefined }),
      {},
      { readOnly: true },
    );
    // A block of one process's inbox (STORY-100) keeps its tasks.
    const { processKey } = ctx.action.params;
    const mine = tasks.filter((task) => this.allowed(ctx, task) && (!processKey || task.processKey === processKey));
    ctx.body = await Promise.all(mine.map((task) => this.summary(task)));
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
    if (!this.allowed(ctx, task)) ctx.throw(403, this.plugin.tr(ctx, 'This task is not yours'));
    return task;
  }

  // The task's form, a read that is logged only when it fails.
  private form(ctx: Context, task: UserTask) {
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

  async get(ctx: Context, next: Next) {
    const task = await this.task(ctx);
    const form = await this.form(ctx, task);
    const found = await this.findRecord(task.businessKey);
    const fields: RecordField[] = [];
    if (found) {
      for (const field of found.collection.fields.values()) {
        const options = field.options as Record<string, any>;
        if (!options.interface || options.hidden || HIDDEN_INTERFACES.includes(options.interface)) continue;
        if (ASSOCIATIONS.includes(field.type)) continue;
        fields.push({
          name: field.name,
          title: options.uiSchema?.title ?? null,
          interface: options.interface,
          value: found.record.get(field.name) ?? null,
        });
      }
    }
    ctx.body = { ...(await this.summary(task)), form, fields };
    await next();
  }

  async complete(ctx: Context, next: Next) {
    const task = await this.task(ctx);
    const form = await this.form(ctx, task);
    const variables = this.formValues(ctx, form, ctx.action.params.values || {});
    // Who did the step, for a later step given to the same person in the properties panel (STORY-104).
    const { userId } = this.user(ctx);
    if (userId !== null) variables[assigneeVariable(task.taskKey)] = userId;
    // The names of the fields go in the log, never their values.
    await this.plugin.withEngine(ctx, 'task.complete', (engine) => engine.completeUserTask(task.id, variables), {
      ...this.fields(task),
      detail: { task: task.taskKey, fields: Object.keys(variables) },
    });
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
    ctx.body = { id: task.id };
    await next();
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
}

export default TaskInbox;
