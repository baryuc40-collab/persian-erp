import { createMockServer, MockServer } from '@nocobase/test';
import { BpmEngine, BpmEngineError, ServiceTask } from '../engine';
import PluginBpmServer from '../plugin';
import ServiceTaskWorker, { splitBusinessKey } from '../worker';

// The worker of the BPMN service tasks (STORY-081), with a stand-in engine.

describe('service task worker', () => {
  let app: MockServer;
  let bpm: PluginBpmServer;
  let queue: ServiceTask[];
  let completed: string[];
  let failed: { id: string; retries: number; message: string }[];
  let fetchedTopics: string[][];
  let extended: { id: string; lockMs: number }[];
  // Tasks whose lock the engine will not extend.
  let lost: Set<string>;
  // Tasks the engine will not take back, such as ones whose instance was cancelled meanwhile.
  let gone: Set<string>;

  const task = (id: string, extra: Partial<ServiceTask> = {}): ServiceTask => ({
    id,
    topic: 'place-order',
    processKey: 'purchase_request',
    processInstanceId: `pi-${id}`,
    businessKey: 'purchase_requests:1',
    variables: { recordId: 1, approved: true },
    retries: null,
    ...extra,
  });

  beforeEach(async () => {
    process.env.BPM_WORKER = 'off';
    app = await createMockServer({
      plugins: [
        'error-handler',
        'field-sort',
        'users',
        'auth',
        'acl',
        'data-source-main',
        'data-source-manager',
        'system-settings',
        'workflow',
        PluginBpmServer,
      ],
    });
    app.db.collection({
      name: 'purchase_requests',
      fields: [
        { type: 'string', name: 'title' },
        { type: 'string', name: 'status' },
      ],
    });
    await app.db.sync();
    await app.db.getRepository('purchase_requests').create({ values: { title: 'لپ‌تاپ', status: 'pending' } });

    queue = [];
    completed = [];
    failed = [];
    fetchedTopics = [];
    gone = new Set();
    extended = [];
    lost = new Set();
    const engine: Partial<BpmEngine> = {
      fetchServiceTasks: async (workerId, topics, max) => {
        fetchedTopics.push(topics.map((t) => t.name));
        return queue.splice(0, max).filter((t) => topics.some((topic) => topic.name === t.topic));
      },
      completeServiceTask: async (workerId, id) => {
        if (gone.has(id)) {
          throw new BpmEngineError(
            'The BPMN engine answered {{status}}: {{message}}',
            { status: 404, message: 'Job not found' },
            404,
          );
        }
        completed.push(id);
      },
      failServiceTask: async (workerId, id, error) => {
        failed.push({ id, retries: error.retries, message: error.message });
      },
      extendServiceTaskLock: async (workerId, id, lockMs) => {
        if (lost.has(id)) {
          throw new BpmEngineError(
            'The BPMN engine answered {{status}}: {{message}}',
            { status: 404, message: 'External task not found' },
            404,
          );
        }
        extended.push({ id, lockMs });
      },
    };
    bpm = app.pm.get(PluginBpmServer) as PluginBpmServer;
    bpm.createEngine = () => engine as BpmEngine;
    await app.db.getRepository('bpmSettings').create({ values: { id: 1, url: 'http://operaton:8080' } });
  });

  afterEach(async () => {
    delete process.env.BPM_WORKER;
    await app.destroy();
  });

  // A «BPMN service task» workflow that sets the status of the record of the task.
  async function serviceWorkflow(topic: string, status: string) {
    const workflow = await app.db.getRepository('workflows').create({
      values: { enabled: true, type: 'bpm-service-task', config: { topic } },
    });
    await app.db.getRepository('flow_nodes').create({
      values: {
        workflowId: workflow.get('id'),
        type: 'update',
        config: {
          collection: 'purchase_requests',
          params: { filter: { id: '{{$context.recordId}}' }, values: { status } },
        },
      },
    });
    return workflow;
  }

  const status = async () => (await app.db.getRepository('purchase_requests').findOne({ filterByTk: 1 })).get('status');

  it('asks only for the topics that have a workflow, and does nothing without one', async () => {
    expect(await bpm.worker.runOnce()).toBe(0);
    expect(fetchedTopics).toEqual([]);
    await serviceWorkflow('place-order', 'ordered');
    await app.db.getRepository('workflows').create({
      values: { enabled: false, type: 'bpm-service-task', config: { topic: 'off-topic' } },
    });
    await bpm.worker.runOnce();
    expect(fetchedTopics).toEqual([['place-order']]);
  });

  it('runs the workflow of the topic with the task, then completes the task', async () => {
    await serviceWorkflow('place-order', 'ordered');
    queue.push(task('t1'));
    expect(await bpm.worker.runOnce()).toBe(1);
    expect(await status()).toBe('ordered');
    expect(completed).toEqual(['t1']);
    expect(failed).toEqual([]);
    const [execution] = await app.db.getRepository('executions').find();
    expect(execution.get('context')).toMatchObject({
      task: { id: 't1', topic: 'place-order', processKey: 'purchase_request', businessKey: 'purchase_requests:1' },
      collection: 'purchase_requests',
      recordId: 1,
      variables: { recordId: 1, approved: true },
    });
  });

  it('reports a failed workflow to the engine with the retries left', async () => {
    const workflow = await app.db.getRepository('workflows').create({
      values: { enabled: true, type: 'bpm-service-task', config: { topic: 'place-order' } },
    });
    // A query on a collection that does not exist fails the execution.
    await app.db.getRepository('flow_nodes').create({
      values: { workflowId: workflow.get('id'), type: 'query', config: { collection: 'missing_things' } },
    });
    queue.push(task('first'), task('again', { retries: 2 }));
    await bpm.worker.runOnce();
    expect(completed).toEqual([]);
    expect(failed.map(({ id, retries }) => [id, retries])).toEqual([
      ['first', 3],
      ['again', 1],
    ]);
    expect(failed[0].message).toMatch(/^The workflow "\w+" did not succeed \(execution \d+\)\.$/);
  });

  it('finishes the rest of a batch when the engine will not take one task back', async () => {
    await serviceWorkflow('place-order', 'ordered');
    gone.add('gone');
    queue.push(task('gone'), task('t2'));
    expect(await bpm.worker.runOnce()).toBe(2);
    expect(completed).toEqual(['t2']);
    const rows = await app.db
      .getRepository('bpmEvents')
      .find({ filter: { event: 'serviceTask.complete' }, sort: ['id'] });
    expect(rows.map((row) => [row.get('taskId'), row.get('status')])).toEqual([
      ['gone', 'error'],
      ['t2', 'ok'],
    ]);
  });

  it('keeps polling after a failed poll, even when the database fails too', async () => {
    await serviceWorkflow('place-order', 'ordered');
    let polls = 0;
    const down: Partial<BpmEngine> = {
      fetchServiceTasks: async () => {
        polls++;
        throw new BpmEngineError('The BPMN engine cannot be reached: {{reason}}', { reason: 'ECONNREFUSED' });
      },
    };
    bpm.createEngine = () => down as BpmEngine;
    // The message of an engine error is translated from the database; here that fails as well.
    bpm.translate = async () => {
      throw new Error('sorry, too many clients already');
    };
    const worker = new ServiceTaskWorker(bpm, { interval: 10 });
    worker.start();
    try {
      for (let waited = 0; polls < 3 && waited < 5000; waited += 10) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    } finally {
      worker.stop();
    }
    expect(polls).toBeGreaterThanOrEqual(3);
    expect(worker.status().error).toBe('The BPMN engine cannot be reached: {{reason}}');
  });

  // Workflows that take `ms` each and succeed, in place of real ones.
  const slowWorkflows = (ms: number) => {
    const workflowPlugin = app.pm.get('workflow') as unknown as { trigger: (...args: unknown[]) => unknown };
    const trigger = workflowPlugin.trigger;
    workflowPlugin.trigger = async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return { execution: { id: 1, status: 1 } };
    };
    return () => (workflowPlugin.trigger = trigger);
  };

  it('keeps the tasks of a batch locked while workflows run longer than the lock', async () => {
    await serviceWorkflow('place-order', 'ordered');
    const restore = slowWorkflows(200);
    try {
      const worker = new ServiceTaskWorker(bpm, { lockMs: 60 });
      queue.push(task('t1'), task('t2'));
      expect(await worker.runOnce()).toBe(2);
    } finally {
      restore();
    }
    expect(completed).toEqual(['t1', 't2']);
    const times = (id: string) => extended.filter((e) => e.id === id).length;
    // Every 30 ms while it runs or waits for its turn: t1 for 200 ms, t2 for 400 ms.
    expect(times('t1')).toBeGreaterThanOrEqual(3);
    expect(times('t2')).toBeGreaterThan(times('t1'));
    expect(extended.every((e) => e.lockMs === 60)).toBe(true);
    // Nothing is locked again once the batch is done.
    const after = extended.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(extended.length).toBe(after);
  });

  it('lets go of a task whose lock the engine will not extend, and logs it once', async () => {
    await serviceWorkflow('place-order', 'ordered');
    const restore = slowWorkflows(150);
    try {
      const worker = new ServiceTaskWorker(bpm, { lockMs: 40 });
      lost.add('t1');
      queue.push(task('t1'));
      await worker.runOnce();
    } finally {
      restore();
    }
    expect(extended).toEqual([]);
    const rows = await app.db.getRepository('bpmEvents').find({ filter: { event: 'serviceTask.extendLock' } });
    expect(rows.map((row) => [row.get('taskId'), row.get('status')])).toEqual([['t1', 'error']]);
    // Its workflows still ran, and the report went to the engine, which decides whether it still takes it.
    expect(completed).toEqual(['t1']);
  });

  it('splits business keys into collection and record ID', () => {
    expect(splitBusinessKey('purchase_requests:12')).toEqual(['purchase_requests', 12]);
    expect(splitBusinessKey('purchase_requests:0')).toEqual(['purchase_requests', 0]);
    expect(splitBusinessKey('orders:PO-1')).toEqual(['orders', 'PO-1']);
    // A number would change these keys, so they stay text: leading zeros (a national ID), or past 2^53.
    expect(splitBusinessKey('people:0012345678')).toEqual(['people', '0012345678']);
    expect(splitBusinessKey('orders:9007199254740993')).toEqual(['orders', '9007199254740993']);
    expect(splitBusinessKey('no-key')).toEqual([null, null]);
    expect(splitBusinessKey(null)).toEqual([null, null]);
  });
});
