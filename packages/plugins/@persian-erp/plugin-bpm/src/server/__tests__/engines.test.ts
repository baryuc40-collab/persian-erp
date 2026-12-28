import fs from 'fs';
import path from 'path';
import { Camunda8Engine } from '../camunda8';
import { BpmEngine, BpmEngineError } from '../engine';
import { EngineSettings, engineRequest } from '../http';
import { parseModel } from '../migration';
import { OperatonEngine } from '../operaton';

// The contract of BpmEngine (decision 0008, section 4) against real engines: each adapter whose engine is given runs
// the same purchase request. CI starts both; locally, for example:
//   docker run -d -p 18080:8080 -e OPERATON_BPM_RUN_AUTH_ENABLED=true -e OPERATON_BPM_RUN_EXAMPLE_ENABLED=false \
//     -e OPERATON_BPM_ADMIN_USER_ID=nocobase -e OPERATON_BPM_ADMIN_USER_PASSWORD=secret operaton/operaton:2.1.5
//   docker compose --profile bpm up -d camunda   (and publish its port 8080, e.g. with an override file)
//   OPERATON_URL=http://localhost:18080 CAMUNDA_URL=http://localhost:18088 CAMUNDA_PASSWORD=change-me \
//     yarn test --server packages/plugins/@persian-erp/plugin-bpm --run
const BPMN = path.resolve(__dirname, '../../../../../../../bpmn');
const read = (file: string) => ({ name: path.basename(file), content: fs.readFileSync(path.join(BPMN, file), 'utf8') });

// A process that waits for the message contract-paid of its business key, then for a person (STORY-094).
const messageModel = (camunda8: boolean) => ({
  name: 'message-contract.bpmn',
  content: `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:zeebe="http://camunda.org/schema/zeebe/1.0" xmlns:operaton="http://operaton.org/schema/1.0/bpmn" targetNamespace="https://persian-erp.example/bpmn" id="defs">
  <bpmn:message id="paid" name="contract-paid">${
    camunda8
      ? '<bpmn:extensionElements><zeebe:subscription correlationKey="=businessKey" /></bpmn:extensionElements>'
      : ''
  }</bpmn:message>
  <bpmn:process id="bpm_message_contract" name="پیام" isExecutable="true"${
    camunda8 ? '' : ' operaton:historyTimeToLive="1"'
  }>
    <bpmn:startEvent id="start" />
    <bpmn:sequenceFlow id="f1" sourceRef="start" targetRef="wait" />
    <bpmn:intermediateCatchEvent id="wait"><bpmn:messageEventDefinition messageRef="paid" /></bpmn:intermediateCatchEvent>
    <bpmn:sequenceFlow id="f2" sourceRef="wait" targetRef="check" />
    <bpmn:userTask id="check" name="بررسی پرداخت">${
      camunda8 ? '<bpmn:extensionElements><zeebe:userTask /></bpmn:extensionElements>' : ''
    }</bpmn:userTask>
    <bpmn:sequenceFlow id="f3" sourceRef="check" targetRef="end" />
    <bpmn:endEvent id="end" />
  </bpmn:process>
</bpmn:definitions>`,
});

// Two versions of one process for the migration (STORY-105): the second adds a step after «بررسی». The run's own token
// makes each file new, so every run deploys two new versions.
const migrationModel = (camunda8: boolean, run: string, second: boolean) => {
  const userTask = camunda8 ? '<bpmn:extensionElements><zeebe:userTask /></bpmn:extensionElements>' : '';
  const steps = second
    ? `<bpmn:userTask id="review" name="بررسی">${userTask}</bpmn:userTask>
    <bpmn:sequenceFlow id="f2" sourceRef="review" targetRef="approve" />
    <bpmn:userTask id="approve" name="تأیید">${userTask}</bpmn:userTask>
    <bpmn:sequenceFlow id="f3" sourceRef="approve" targetRef="end" />`
    : `<bpmn:userTask id="review" name="بررسی">${userTask}</bpmn:userTask>
    <bpmn:sequenceFlow id="f2" sourceRef="review" targetRef="end" />`;
  return {
    name: 'migration-contract.bpmn',
    content: `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:zeebe="http://camunda.org/schema/zeebe/1.0" xmlns:operaton="http://operaton.org/schema/1.0/bpmn" targetNamespace="https://persian-erp.example/bpmn" id="defs">
  <bpmn:process id="bpm_migration_contract" name="انتقال" isExecutable="true"${
    camunda8 ? '' : ' operaton:historyTimeToLive="1"'
  }>
    <bpmn:documentation>${run}-${second ? 2 : 1}</bpmn:documentation>
    <bpmn:startEvent id="start" />
    <bpmn:sequenceFlow id="f1" sourceRef="start" targetRef="review" />
    ${steps}
    <bpmn:endEvent id="end" />
  </bpmn:process>
</bpmn:definitions>`,
  };
};

interface EngineCase {
  name: string;
  settings: EngineSettings;
  create(settings: EngineSettings): BpmEngine;
  files: { name: string; content: string }[];
  /** Searches of Camunda 8 follow the commands by a moment. */
  eventual: boolean;
  /** Operaton lets only the worker that locked a service task report on it; Camunda 8 jobs take any client. */
  workerOwnsLock: boolean;
  /** Camunda 8 keeps a message no instance waits for yet; Operaton does not. */
  keepsMessages: boolean;
  /** An instance ID of the engine's form that no instance has. */
  unknownInstance: string;
  /** What health() says of an engine that is up: UP from Camunda's check, null from Operaton, which has none. */
  health: string | null;
  incidentMessages(settings: EngineSettings, instanceId: string): Promise<string[]>;
}

const CASES: EngineCase[] = [
  {
    name: 'Operaton',
    settings: {
      url: process.env.OPERATON_URL,
      username: process.env.OPERATON_USER || 'nocobase',
      password: process.env.OPERATON_PASSWORD || 'secret',
    },
    create: (settings) => new OperatonEngine(settings),
    files: [read('operaton/purchase-request.bpmn')],
    eventual: false,
    workerOwnsLock: true,
    keepsMessages: false,
    unknownInstance: '00000000-0000-0000-0000-000000000000',
    health: null,
    incidentMessages: async (settings, instanceId) =>
      (
        await engineRequest(settings, `${settings.url}/engine-rest/incident?processInstanceId=${instanceId}`, {
          method: 'GET',
        })
      ).map((row) => row.incidentMessage),
  },
  {
    name: 'Camunda 8',
    settings: {
      url: process.env.CAMUNDA_URL,
      username: process.env.CAMUNDA_USER || 'nocobase',
      password: process.env.CAMUNDA_PASSWORD || 'secret',
    },
    // The management port 9600 is published apart from the API, e.g. as localhost:18096 in CI.
    create: (settings) => new Camunda8Engine({ ...settings, healthUrl: process.env.CAMUNDA_HEALTH_URL }),
    files: [read('purchase-request.bpmn'), read('purchase-approve.form'), read('purchase-approve-finance.form')],
    eventual: true,
    workerOwnsLock: false,
    keepsMessages: true,
    unknownInstance: '2251799813000001',
    health: process.env.CAMUNDA_HEALTH_URL ? 'UP' : null,
    incidentMessages: async (settings, instanceId) =>
      (
        await engineRequest(settings, `${settings.url}/v2/incidents/search`, {
          method: 'POST',
          body: { filter: { processInstanceKey: instanceId } },
        })
      ).items.map((row) => row.errorMessage),
  },
];

/** Retries a check until it passes; at once for an engine whose searches are not eventual. */
async function eventually<T>(engineCase: EngineCase, check: () => Promise<T>, timeout = 30000): Promise<T> {
  const until = Date.now() + (engineCase.eventual ? timeout : 0);
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > until) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

const GIVEN = CASES.filter((c) => c.settings.url);

describe.skipIf(GIVEN.length)('BpmEngine contract', () => {
  it.skip('needs OPERATON_URL or CAMUNDA_URL', () => undefined);
});

describe.each(GIVEN)('BpmEngine contract: $name', (engineCase) => {
  const engine = engineCase.create(engineCase.settings);
  // Each run uses its own business keys, so reruns against the same engine do not see each other.
  const run = Date.now().toString(36);
  const key = (id: number) => `purchase_requests:${run}-${id}`;
  const later = <T>(check: () => Promise<T>) => eventually(engineCase, check);

  const openTask = (businessKey: string) =>
    later(async () => {
      const [task] = await engine.listUserTasks({ businessKey });
      expect(task).toBeTruthy();
      return task;
    });

  beforeAll(async () => {
    for (const file of engineCase.files) await engine.deploy('purchase-request', [file]);
    await engine.deploy('message-contract', [messageModel(engineCase.keepsMessages)]);
  }, 60000);

  it('reports its version, and a wrong password or address in words', async () => {
    expect(await engine.version()).toMatch(/^\d+\.\d+\.\d+/);
    // Another user: a wrong password for the service user would lock it for a while (Operaton's login delay).
    const wrong = engineCase.create({ ...engineCase.settings, username: 'nobody', password: 'wrong' });
    await expect(wrong.version()).rejects.toThrow('The BPMN engine did not accept the user name or password');
    const nowhere = engineCase.create({ url: 'http://127.0.0.1:9', timeout: 2000 });
    await expect(nowhere.version()).rejects.toBeInstanceOf(BpmEngineError);
  });

  it('deploys a model once: the same file again makes no new version', async () => {
    const before = await later(async () => {
      const found = (await engine.listProcesses()).find((p) => p.key === 'purchase_request');
      expect(found).toMatchObject({ name: 'درخواست خرید' });
      return found;
    });
    const again = await engine.deploy('purchase-request', [engineCase.files[0]]);
    for (const process of again.processes) expect(process.version).toBe(before.version);
    expect((await engine.listProcesses()).find((p) => p.key === 'purchase_request').version).toBe(before.version);
  });

  it('runs the purchase request: approval by the group, then the service task', async () => {
    const started = await engine.start('purchase_request', key(1), { recordId: 1, needsFinance: false });
    expect(started).toMatchObject({ created: true, instanceId: expect.any(String) });
    // The same business key again gives the running instance back.
    expect(await engine.start('purchase_request', key(1), { recordId: 1, needsFinance: false })).toEqual({
      instanceId: started.instanceId,
      created: false,
    });

    const task = await later(async () => {
      const [found] = await engine.listUserTasks({ candidateGroups: ['purchase_manager'], businessKey: key(1) });
      expect(found).toBeTruthy();
      return found;
    });
    expect(task).toMatchObject({
      name: 'تأیید مدیر',
      taskKey: 'approve',
      processKey: 'purchase_request',
      processName: 'درخواست خرید',
      processInstanceId: started.instanceId,
      businessKey: key(1),
      candidateGroups: ['purchase_manager'],
      assignee: null,
    });
    expect(await engine.listUserTasks({ candidateGroups: ['clerk'], businessKey: key(1) })).toEqual([]);
    expect(await engine.getUserTask(task.id)).toEqual(task);
    expect(await engine.getTaskForm(task)).toEqual([
      {
        id: 'approved',
        label: 'درخواست تأیید می‌شود؟',
        type: 'boolean',
        required: true,
        defaultValue: null,
        options: [],
      },
      { id: 'managerNote', label: 'یادداشت مدیر', type: 'string', required: false, defaultValue: null, options: [] },
    ]);
    await engine.completeUserTask(task.id, { approved: true });
    // Gone at once, also where the engine's search still has it for a moment.
    expect(await engine.getUserTask(task.id)).toBeNull();
    expect(await engine.listUserTasks({ businessKey: key(1) })).toEqual([]);

    const topics = [{ name: 'place-order', lockMs: 10000 }];
    const order = await later(async () => {
      const found = (await engine.fetchServiceTasks('test-worker', topics, 10)).find((t) => t.businessKey === key(1));
      expect(found).toBeTruthy();
      return found;
    });
    expect(order).toMatchObject({
      topic: 'place-order',
      processKey: 'purchase_request',
      processInstanceId: started.instanceId,
      variables: { recordId: 1, approved: true },
    });

    // A failure with retries left gives the task back after the retry time.
    await engine.failServiceTask('test-worker', order.id, { message: 'خطای آزمایشی', retries: 1, retryMs: 0 });
    const again = await later(async () => {
      const found = (await engine.fetchServiceTasks('test-worker', topics, 10)).find((t) => t.businessKey === key(1));
      expect(found).toBeTruthy();
      return found;
    });
    expect(again).toMatchObject({ id: order.id, retries: 1 });
    await engine.completeServiceTask('test-worker', again.id, { orderNumber: 'PO-1' });
    // The instance is done, so the key starts a new one.
    const next = await later(async () => {
      const result = await engine.start('purchase_request', key(1), { needsFinance: false });
      expect(result.created).toBe(true);
      return result;
    });
    expect(next.instanceId).not.toBe(started.instanceId);
  }, 120000);

  it('sends a rejected request to the reject task, not to the order', async () => {
    await engine.start('purchase_request', key(2), { recordId: 2 });
    const task = await openTask(key(2));
    await engine.completeUserTask(task.id, { approved: false });
    const topics = [
      { name: 'place-order', lockMs: 1000 },
      { name: 'reject-request', lockMs: 1000 },
    ];
    const fetched = await later(async () => {
      const mine = (await engine.fetchServiceTasks('test-worker', topics, 10)).filter((t) => t.businessKey === key(2));
      expect(mine.length).toBeGreaterThan(0);
      return mine;
    });
    expect(fetched.map((t) => t.topic)).toEqual(['reject-request']);
  }, 120000);

  it('locks a service task to one worker, and makes an incident after the last retry', async () => {
    await engine.start('purchase_request', key(3), { recordId: 3, needsFinance: false });
    const task = await openTask(key(3));
    await engine.completeUserTask(task.id, { approved: true });
    const topics = [{ name: 'place-order', lockMs: 60000 }];
    const mine = (tasks: { businessKey: string | null }[]) => tasks.filter((t) => t.businessKey === key(3));
    // Two app instances in a cluster: the second worker does not get the task the first one locked.
    const order = await later(async () => {
      const [found] = mine(await engine.fetchServiceTasks('worker-a', topics, 10));
      expect(found).toBeTruthy();
      return found;
    });
    expect(mine(await engine.fetchServiceTasks('worker-b', topics, 10))).toEqual([]);
    if (engineCase.workerOwnsLock) {
      // Only the worker that holds the lock can report on it.
      await expect(engine.completeServiceTask('worker-b', order.id)).rejects.toBeInstanceOf(BpmEngineError);
    }

    await engine.failServiceTask('worker-a', order.id, { message: 'خطای آخر', retries: 0, retryMs: 0 });
    expect(mine(await engine.fetchServiceTasks('worker-a', topics, 10))).toEqual([]);
    await later(async () => {
      expect(await engineCase.incidentMessages(engineCase.settings, order.processInstanceId)).toEqual(['خطای آخر']);
    });
  }, 120000);

  it('lists an incident and tries it again, which resolves it (STORY-099)', async () => {
    await engine.start('purchase_request', key(6), { recordId: 6, needsFinance: false });
    const task = await openTask(key(6));
    await engine.completeUserTask(task.id, { approved: true });
    const topics = [{ name: 'place-order', lockMs: 60000 }];
    const mine = async () =>
      (await engine.fetchServiceTasks('test-worker', topics, 10)).filter((t) => t.businessKey === key(6));
    const order = await later(async () => {
      const [found] = await mine();
      expect(found).toBeTruthy();
      return found;
    });
    await engine.failServiceTask('test-worker', order.id, { message: 'خطای پایش', retries: 0, retryMs: 0 });
    const incident = await later(async () => {
      const found = (await engine.listIncidents(1000)).find((i) => i.instanceId === order.processInstanceId);
      expect(found).toBeTruthy();
      return found;
    });
    expect(incident).toMatchObject({
      processKey: 'purchase_request',
      elementId: 'order',
      elementName: 'ثبت سفارش',
      jobId: order.id,
      message: 'خطای پایش',
      createdAt: expect.any(String),
    });
    expect(await engine.getIncident(incident.id)).toMatchObject({ id: incident.id, jobId: order.id });
    expect(await engine.getIncident(engineCase.unknownInstance)).toBeNull();

    // One more try: the same service task comes back, and once it is done the incident is gone.
    await engine.retryIncident(incident, 1);
    const again = await later(async () => {
      const [found] = await mine();
      expect(found).toBeTruthy();
      return found;
    });
    expect(again).toMatchObject({ id: order.id, retries: 1 });
    await engine.completeServiceTask('test-worker', again.id);
    await later(async () => {
      expect(await engine.getIncident(incident.id)).toBeNull();
      expect((await engine.listIncidents(1000)).map((i) => i.id)).not.toContain(incident.id);
      expect((await engine.getInstance(order.processInstanceId))?.status).toBe('completed');
    });
  }, 120000);

  it('says how its health check sees it (STORY-099)', async () => {
    expect(await engine.health()).toBe(engineCase.health);
  });

  it('says when a message reaches no instance', async () => {
    expect(await engine.sendMessage(`nothing-waits-${run}`, key(4))).toEqual({ delivered: false });
  });

  it('reads an instance: where it waits, its tasks, and whether the searches have it (STORY-095)', async () => {
    const since = new Date(Date.now() - 60000);
    const { instanceId } = await engine.start('purchase_request', key(6), {
      recordId: 6,
      amount: 10,
      needsFinance: false,
    });
    const state = await later(async () => {
      const found = await engine.getInstance(instanceId);
      expect(found).toMatchObject({
        instanceId,
        status: 'active',
        processKey: 'purchase_request',
        businessKey: key(6),
      });
      expect(found.steps).toEqual([{ id: 'approve', name: 'تأیید مدیر' }]);
      expect(found.tasks).toEqual([
        expect.objectContaining({ name: 'تأیید مدیر', assignee: null, candidateGroups: ['purchase_manager'] }),
      ]);
      return found;
    });
    expect(state.version).toBeGreaterThan(0);
    expect(new Date(state.startedAt).getTime()).toBeGreaterThan(since.getTime());
    expect(state.endedAt).toBeNull();
    await later(async () => {
      expect(await engine.changedInstances(['purchase_request'], since)).toContain(instanceId);
      expect(await engine.activeInstances(['purchase_request'])).toContain(instanceId);
    });
    expect(await engine.changedInstances(['nothing_like_it'], since)).toEqual([]);
    expect(await engine.getInstance(engineCase.unknownInstance)).toBeNull();

    // Approved: it waits at the order, a service task, with no user task.
    await engine.completeUserTask(state.tasks[0].id, { approved: true });
    await later(async () => {
      const found = await engine.getInstance(instanceId);
      expect(found.steps.map((step) => step.id)).toEqual(['order']);
      expect(found.tasks).toEqual([]);
    });
  }, 60000);

  it('sets and clears the due date of an open task, and leaves a done task alone (STORY-102)', async () => {
    const { instanceId } = await engine.start('purchase_request', key(20), {
      recordId: 20,
      amount: 10,
      needsFinance: false,
    });
    const task = await openTask(key(20));
    const dueAt = '2026-12-20T06:30:00.000Z';
    await engine.setTaskDueDate(task.id, dueAt);
    await later(async () => {
      expect((await engine.getInstance(instanceId)).tasks).toEqual([
        {
          id: task.id,
          name: 'تأیید مدیر',
          taskKey: 'approve',
          assignee: null,
          candidateGroups: ['purchase_manager'],
          created: expect.any(String),
          dueAt,
        },
      ]);
      expect((await engine.getUserTask(task.id)).dueAt).toBe(dueAt);
    });
    // The same moment as the inbox gives, in UTC.
    const { tasks } = await engine.getInstance(instanceId);
    expect(new Date(tasks[0].created).getTime()).toBe(new Date(task.created).getTime());

    await engine.setTaskDueDate(task.id, null);
    await later(async () => expect((await engine.getInstance(instanceId)).tasks[0].dueAt).toBeNull());
    await engine.completeUserTask(task.id, { approved: false });
    await expect(engine.setTaskDueDate(task.id, dueAt)).resolves.toBeUndefined();
  }, 60000);

  it('sends a message that may come before its instance waits, once for one message ID', async () => {
    const options = { ttlMs: 60000, messageId: `contract-${run}` };
    // Camunda 8 keeps it for the instance; Operaton says nobody took it, and the outbox sends it again later.
    const early = await engine.publishMessage('contract-paid', key(5), { paid: true }, options);
    expect(early).toEqual({ delivered: engineCase.keepsMessages });
    await engine.start('bpm_message_contract', key(5));
    // The same ID again, as after a lost answer: no error, and Camunda 8 does not take it a second time.
    expect(await engine.publishMessage('contract-paid', key(5), { paid: true }, options)).toEqual({ delivered: true });
    const task = await openTask(key(5));
    expect(task).toMatchObject({ taskKey: 'check', processKey: 'bpm_message_contract' });
    await engine.completeUserTask(task.id, {});
  }, 60000);

  it('runs the two-tier purchase request: finance approval too, then the service task (STORY-107)', async () => {
    await engine.start('purchase_request', key(7), { recordId: 7, needsFinance: true });
    const managerTask = await openTask(key(7));
    expect(managerTask).toMatchObject({ taskKey: 'approve', candidateGroups: ['purchase_manager'] });
    await engine.completeUserTask(managerTask.id, { approved: true });

    const financeTask = await later(async () => {
      const [found] = await engine.listUserTasks({ candidateGroups: ['purchase_finance'], businessKey: key(7) });
      expect(found).toBeTruthy();
      return found;
    });
    expect(financeTask).toMatchObject({
      name: 'تأیید مالی',
      taskKey: 'approveFinance',
      candidateGroups: ['purchase_finance'],
      businessKey: key(7),
    });
    expect(await engine.getTaskForm(financeTask)).toEqual([
      {
        id: 'approved',
        label: 'درخواست تأیید می‌شود؟',
        type: 'boolean',
        required: true,
        defaultValue: null,
        options: [],
      },
      { id: 'financeNote', label: 'یادداشت مالی', type: 'string', required: false, defaultValue: null, options: [] },
    ]);

    // Not ready for the order yet: still waiting on finance.
    const topics = [{ name: 'place-order', lockMs: 1000 }];
    expect((await engine.fetchServiceTasks('test-worker', topics, 10)).filter((t) => t.businessKey === key(7))).toEqual(
      [],
    );

    await engine.completeUserTask(financeTask.id, { approved: true });
    const order = await later(async () => {
      const found = (await engine.fetchServiceTasks('test-worker', topics, 10)).find((t) => t.businessKey === key(7));
      expect(found).toBeTruthy();
      return found;
    });
    expect(order).toMatchObject({
      topic: 'place-order',
      variables: { recordId: 7, needsFinance: true, approved: true },
    });
  }, 120000);

  it('sends a two-tier request that finance rejects to the reject task, not the order (STORY-107)', async () => {
    await engine.start('purchase_request', key(8), { recordId: 8, needsFinance: true });
    const managerTask = await openTask(key(8));
    await engine.completeUserTask(managerTask.id, { approved: true });
    const financeTask = await later(async () => {
      const [found] = await engine.listUserTasks({ candidateGroups: ['purchase_finance'], businessKey: key(8) });
      expect(found).toBeTruthy();
      return found;
    });
    await engine.completeUserTask(financeTask.id, { approved: false });
    const topics = [
      { name: 'place-order', lockMs: 1000 },
      { name: 'reject-request', lockMs: 1000 },
    ];
    const fetched = await later(async () => {
      const mine = (await engine.fetchServiceTasks('test-worker', topics, 10)).filter((t) => t.businessKey === key(8));
      expect(mine.length).toBeGreaterThan(0);
      return mine;
    });
    expect(fetched.map((t) => t.topic)).toEqual(['reject-request']);
  }, 120000);

  it('sends a request started without needsFinance to finance approval too, not to a stuck gateway (STORY-107)', async () => {
    // A start that does not say (a workflow made before STORY-107, or a start by hand) takes the default flow of the
    // gateway. Without one, the manager's «approve» would fail on Operaton and stop in an incident on Camunda 8.
    await engine.start('purchase_request', key(12), { recordId: 12 });
    const managerTask = await openTask(key(12));
    await engine.completeUserTask(managerTask.id, { approved: true });
    const financeTask = await later(async () => {
      const [found] = await engine.listUserTasks({ candidateGroups: ['purchase_finance'], businessKey: key(12) });
      expect(found).toBeTruthy();
      return found;
    });
    expect(financeTask).toMatchObject({ taskKey: 'approveFinance', businessKey: key(12) });
  }, 120000);

  it('cancels a purchase request the requester asked to cancel while it waits for the manager (STORY-107)', async () => {
    const started = await engine.start('purchase_request', key(9), { recordId: 9, needsFinance: false });
    const task = await openTask(key(9));
    expect(await engine.sendMessage('purchase_request_cancel', key(9))).toEqual({ delivered: true });
    await later(async () => {
      expect(await engine.getUserTask(task.id)).toBeNull();
    });
    const topics = [{ name: 'cancel-request', lockMs: 1000 }];
    const canceled = await later(async () => {
      const found = (await engine.fetchServiceTasks('test-worker', topics, 10)).find((t) => t.businessKey === key(9));
      expect(found).toBeTruthy();
      return found;
    });
    expect(canceled).toMatchObject({ topic: 'cancel-request', processInstanceId: started.instanceId });
  }, 120000);

  it('cancels a purchase request the requester asked to cancel while it waits for finance (STORY-107)', async () => {
    await engine.start('purchase_request', key(10), { recordId: 10, needsFinance: true });
    const managerTask = await openTask(key(10));
    await engine.completeUserTask(managerTask.id, { approved: true });
    const financeTask = await later(async () => {
      const [found] = await engine.listUserTasks({ candidateGroups: ['purchase_finance'], businessKey: key(10) });
      expect(found).toBeTruthy();
      return found;
    });
    expect(await engine.sendMessage('purchase_request_cancel', key(10))).toEqual({ delivered: true });
    await later(async () => {
      expect(await engine.getUserTask(financeTask.id)).toBeNull();
    });
    const topics = [{ name: 'cancel-request', lockMs: 1000 }];
    const canceled = await later(async () => {
      const found = (await engine.fetchServiceTasks('test-worker', topics, 10)).find((t) => t.businessKey === key(10));
      expect(found).toBeTruthy();
      return found;
    });
    expect(canceled).toMatchObject({ topic: 'cancel-request' });
  }, 120000);

  // Operaton's model has no due date on its approval tasks (documented limitation, decision left open in STORY-107).
  it('lists the versions of a process, reads their models and moves instances between them (STORY-105)', async () => {
    const camunda8 = engineCase.name === 'Camunda 8';
    const first = await engine.deploy('migration-contract', [migrationModel(camunda8, run, false)]);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      ids.push((await engine.start('bpm_migration_contract', `migration:${run}-${i}`)).instanceId);
    }
    const second = await engine.deploy('migration-contract', [migrationModel(camunda8, run, true)]);
    const [from] = first.processes;
    const [to] = second.processes;
    expect(to.version).toBe(from.version + 1);

    const versions = await later(async () => {
      const found = await engine.processVersions('bpm_migration_contract');
      expect(found[0]).toMatchObject({ id: to.id, version: to.version });
      return found;
    });
    expect(versions.map((v) => v.version)).toEqual([...versions.map((v) => v.version)].sort((a, b) => b - a));
    expect(versions.find((v) => v.id === from.id)).toMatchObject({ version: from.version });

    const elements = parseModel(await engine.getModel(to.id), 'bpm_migration_contract');
    expect(elements.filter((e) => e.type === 'userTask').map((e) => e.id)).toEqual(['review', 'approve']);
    expect(elements.find((e) => e.id === 'review')).toMatchObject({ userTask: camunda8 ? 'camunda' : 'job' });

    await later(async () => expect((await engine.versionInstances(from.id)).sort()).toEqual([...ids].sort()));
    for (const id of ids) await later(async () => expect(await engine.activeElements(id)).toContain('review'));
    expect(await engine.activeElements(engineCase.unknownInstance)).toEqual([]);

    const plan = { sourceDefinitionId: from.id, targetDefinitionId: to.id, mappings: [{ source: 'review', target: 'review' }] };
    // One instance at once, and a pair to a step the target does not have, refused for that instance alone.
    expect(await engine.migrate(plan, [ids[0]])).toEqual({
      batchId: null,
      results: [{ instanceId: ids[0], ok: true, error: null }],
    });
    const refused = await engine.migrate({ ...plan, mappings: [{ source: 'review', target: 'nothing' }] }, [ids[1]]);
    expect(refused.results).toEqual([{ instanceId: ids[1], ok: false, error: expect.any(String) }]);

    // Several at once: a batch operation of Camunda 8, followed until the engine has seen to each of them.
    const many = await engine.migrate(plan, ids.slice(1));
    let results = many.results;
    if (many.batchId) {
      results = await eventually(
        engineCase,
        async () => {
          const batch = await engine.migrationBatch(many.batchId);
          expect(batch.done).toBe(true);
          return batch.results;
        },
        60000,
      );
    } else {
      expect(await engine.migrationBatch('none')).toMatchObject({ done: true, results: [] });
    }
    expect(results.sort((a, b) => a.instanceId.localeCompare(b.instanceId))).toEqual(
      ids
        .slice(1)
        .sort()
        .map((instanceId) => ({ instanceId, ok: true, error: null })),
    );
    for (const id of ids) {
      await later(async () => expect(await engine.getInstance(id)).toMatchObject({ version: to.version, status: 'active' }));
    }
    await later(async () => expect(await engine.versionInstances(from.id)).toEqual([]));
  }, 120000);

  it.runIf(engineCase.name === 'Camunda 8')(
    'schedules a due date on the manager approval task (STORY-107)',
    async () => {
      const { instanceId } = await engine.start('purchase_request', key(11), { recordId: 11, needsFinance: false });
      const state = await later(async () => {
        const found = await engine.getInstance(instanceId);
        expect(found.tasks.length).toBeGreaterThan(0);
        return found;
      });
      const dueAt = state.tasks[0].dueAt;
      expect(dueAt).not.toBeNull();
      const hours = (new Date(dueAt).getTime() - Date.now()) / (3600 * 1000);
      expect(hours).toBeGreaterThan(40);
      expect(hours).toBeLessThan(56);
    },
    60000,
  );
});
