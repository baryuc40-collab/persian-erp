import os from 'os';
import { BpmEngine, BpmEngineError, ServiceTask } from './engine';
import { SERVICE_TASK_TRIGGER } from './service-task-trigger';
import type PluginBpmServer from './plugin';

// EXECUTION_STATUS.RESOLVED of plugin-workflow.
const RESOLVED = 1;

type WorkflowRow = { id: number; key: string; config: { topic?: string }; get(name: string): unknown };
interface WorkflowPlugin {
  trigger(workflow: unknown, context: object): Promise<{ execution: { id: number; status: number } } | null> | void;
}

export interface WorkerOptions {
  /** Milliseconds between two polls when there was nothing to do. */
  interval: number;
  /**
   * How long a fetched task stays locked to this worker. The worker locks the tasks of its batch again every half of
   * it until they are done, so it bounds how soon another worker gets a task after this one stopped, not how long a
   * workflow may run.
   */
  lockMs: number;
  maxTasks: number;
  /** Retries a task gets when its first run fails, and the wait before the next one. */
  retries: number;
  retryMs: number;
}

const DEFAULTS: WorkerOptions = { interval: 2000, lockMs: 60000, maxTasks: 10, retries: 3, retryMs: 10000 };

/**
 * Takes the service tasks of the engine (Camunda 8 jobs, Operaton external tasks) whose topic has an enabled «BPMN
 * service task» workflow, runs that workflow with the task, and completes the task or reports the failure (decision
 * 0007, section 6). Each app instance has its own worker ID, so in a cluster the engine gives each task to one of them.
 */
export class ServiceTaskWorker {
  readonly workerId = `nocobase-${os.hostname()}-${process.pid}`;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private lastError: string | null = null;
  /** For the monitoring page (STORY-099): the last poll, the last fetch the engine answered, the topics polled. */
  lastPollAt: Date | null = null;
  lastFetchAt: Date | null = null;
  topics = 0;
  options: WorkerOptions;

  constructor(private bpm: PluginBpmServer, options: Partial<WorkerOptions> = {}) {
    const given = Object.entries(options).filter(([, value]) => value !== undefined);
    this.options = { ...DEFAULTS, ...Object.fromEntries(given) };
  }

  private get logger() {
    return this.bpm.app.logger;
  }

  status() {
    return {
      running: this.running,
      workerId: this.workerId,
      topics: this.topics,
      lastPollAt: this.lastPollAt,
      lastFetchAt: this.lastFetchAt,
      error: this.lastError,
    };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.schedule(0);
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(ms: number) {
    if (!this.running) return;
    this.timer = setTimeout(() => this.loop(), ms);
  }

  private async loop() {
    let handled = 0;
    try {
      handled = await this.runOnce();
      if (this.lastError) this.logger.info('bpm worker: the engine answers again');
      this.lastError = null;
    } catch (error) {
      // The translation reads the database, which may be what failed: the English message then, as a rejection here
      // would stop the worker and, unhandled, the server.
      const message =
        error instanceof BpmEngineError
          ? await this.bpm.translate(error.message, error.values).catch(() => error.message)
          : (error as Error).message;
      // Once per outage, not on every poll while the engine is down.
      if (message !== this.lastError) {
        this.logger.warn(`bpm worker: ${message}`);
        await this.bpm.events.fail('serviceTask.fetch', {}, error);
      }
      this.lastError = message;
    }
    // Right away when there may be more tasks, else after the interval.
    this.schedule(handled >= this.options.maxTasks ? 0 : this.options.interval);
  }

  /** The current, enabled workflows of each topic. */
  private async workflowsByTopic() {
    const rows = ((await this.bpm.db.getRepository('workflows').find({
      filter: { type: SERVICE_TASK_TRIGGER, enabled: true, current: true },
    })) as unknown) as WorkflowRow[];
    const byTopic = new Map<string, WorkflowRow[]>();
    for (const row of rows) {
      const topic = String((row.get('config') as { topic?: string })?.topic || '').trim();
      if (!topic) continue;
      byTopic.set(topic, [...(byTopic.get(topic) || []), row]);
    }
    return byTopic;
  }

  /** Fetches and handles one batch of tasks; returns how many it handled. */
  async runOnce() {
    this.lastPollAt = new Date();
    const byTopic = await this.workflowsByTopic();
    this.topics = byTopic.size;
    if (!byTopic.size) return 0;
    const settings = await this.bpm.settings();
    if (!settings.url) return 0;
    const engine = await this.bpm.getEngine();
    const tasks = await engine.fetchServiceTasks(
      this.workerId,
      [...byTopic.keys()].map((name) => ({ name, lockMs: this.options.lockMs })),
      this.options.maxTasks,
    );
    this.lastFetchAt = new Date();
    // The tasks of the batch stay locked while it runs: the ones that wait for their turn as well as the one whose
    // workflows run now, however long those take.
    const held = new Map(tasks.map((task) => [task.id, task]));
    const renewal = setInterval(() => this.renew(engine, held), Math.max(Math.floor(this.options.lockMs / 2), 1));
    try {
      for (const task of tasks) {
        try {
          await this.handle(engine, task, byTopic.get(task.topic) || []);
        } catch (error) {
          // One task the engine would not take back, such as one whose instance was cancelled meanwhile, must not hold
          // up the others of the batch until their locks run out, nor read as the engine being down. The connection log
          // already has the failed exchange.
          this.logger.warn(`bpm worker: the service task ${task.id} was not finished: ${(error as Error).message}`, {
            module: 'bpm',
            taskId: task.id,
          });
        } finally {
          held.delete(task.id);
        }
      }
    } finally {
      clearInterval(renewal);
    }
    return tasks.length;
  }

  /**
   * Locks the tasks still held for another lockMs. A task whose lock cannot be kept, such as one whose instance was
   * cancelled, is let go and logged; its workflows still run, and the engine refuses the report if another worker has
   * it by then.
   */
  private async renew(engine: BpmEngine, held: Map<string, ServiceTask>) {
    await Promise.all(
      [...held.values()].map(async (task) => {
        try {
          await engine.extendServiceTaskLock(this.workerId, task.id, this.options.lockMs);
        } catch (error) {
          // Finished meanwhile: the engine no longer knows the task, which is no failure.
          if (!held.has(task.id)) return;
          held.delete(task.id);
          const message = (error as Error).message;
          this.logger.warn(`bpm worker: the lock of the service task ${task.id} was not kept: ${message}`, {
            module: 'bpm',
            taskId: task.id,
          });
          await this.bpm.events
            .fail(
              'serviceTask.extendLock',
              {
                processKey: task.processKey,
                businessKey: task.businessKey,
                instanceId: task.processInstanceId,
                taskId: task.id,
              },
              error,
            )
            .catch(() => undefined);
        }
      }),
    );
  }

  // One correlation ID from receiving the task to reporting on it; the workflows get it in their context too.
  private handle(engine: BpmEngine, task: ServiceTask, workflows: WorkflowRow[]) {
    return this.bpm.events.trace((correlationId) => this.run(engine, task, workflows, correlationId));
  }

  private async run(engine: BpmEngine, task: ServiceTask, workflows: WorkflowRow[], correlationId: string) {
    const fields = {
      processKey: task.processKey,
      businessKey: task.businessKey,
      instanceId: task.processInstanceId,
      taskId: task.id,
    };
    await this.bpm.events.note('serviceTask.received', { ...fields, detail: { topic: task.topic } }, 'in');
    const workflowPlugin = (this.bpm.app.pm.get('workflow') as unknown) as WorkflowPlugin;
    const [collection, recordId] = splitBusinessKey(task.businessKey);
    const context = {
      task: {
        id: task.id,
        topic: task.topic,
        processKey: task.processKey,
        businessKey: task.businessKey,
        correlationId,
      },
      collection,
      recordId,
      variables: task.variables,
    };
    const failures: string[] = [];
    for (const workflow of workflows) {
      const processor = await workflowPlugin.trigger(workflow, context);
      if (!processor || processor.execution.status !== RESOLVED) {
        // The engine shows this as the incident's message: short, in the app's language, with the execution to look up.
        failures.push(
          await this.bpm.translate('The workflow "{{title}}" did not succeed (execution {{execution}}).', {
            title: workflow.get('title') || workflow.get('key'),
            execution: processor ? processor.execution.id : '-',
          }),
        );
      }
    }
    if (!failures.length) {
      await this.bpm.events.track('serviceTask.complete', fields, () =>
        engine.completeServiceTask(this.workerId, task.id),
      );
      return;
    }
    // The first failure sets the number of retries; after that the engine counts them down.
    const retries = Math.max((task.retries ?? this.options.retries) - (task.retries === null ? 0 : 1), 0);
    const message = failures.join(' ');
    await this.bpm.events.track('serviceTask.fail', { ...fields, detail: { retries, message } }, () =>
      engine.failServiceTask(this.workerId, task.id, { message, retries, retryMs: this.options.retryMs }),
    );
  }
}

/**
 * "<collection>:<id>" (decision 0007, section 4); a number when the ID is one that a number keeps exactly. A string key
 * with leading zeros, such as a national ID, or an integer past Number.MAX_SAFE_INTEGER stays a string.
 */
export function splitBusinessKey(businessKey: string | null): [string | null, string | number | null] {
  const match = /^([^:]+):(.+)$/.exec(businessKey || '');
  if (!match) return [null, null];
  const id = match[2];
  return [match[1], /^(0|[1-9]\d*)$/.test(id) && Number.isSafeInteger(Number(id)) ? Number(id) : id];
}

export default ServiceTaskWorker;
