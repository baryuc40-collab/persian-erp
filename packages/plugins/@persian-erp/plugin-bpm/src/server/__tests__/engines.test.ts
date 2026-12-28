import fs from 'fs';
import path from 'path';
import { Camunda8Engine } from '../camunda8';
import { BpmEngine, BpmEngineError } from '../engine';
import { EngineSettings, engineRequest } from '../http';
import { autoMapping, enginePairs, mappingProblems, parseModel } from '../migration';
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

// Two versions of one process for the migration (STORY-105): the second adds a step after «بررسی». Both go on with
// a service task, then one that runs for each item of a list, so Operaton needs the pair of its multi-instance body
// too. The run's own token makes each file new, so every run deploys two new versions.
const STAMP_TOPIC = 'migration-stamp';
const MIGRATION_TOPIC = 'migration-notify';
const migrationModel = (camunda8: boolean, run: string, second: boolean) => {
  const userTask = camunda8 ? '<bpmn:extensionElements><zeebe:userTask /></bpmn:extensionElements>' : '';
  const stamp = camunda8
    ? `<bpmn:serviceTask id="stamp" name="مهر">
      <bpmn:extensionElements><zeebe:taskDefinition type="${STAMP_TOPIC}" /></bpmn:extensionElements>
    </bpmn:serviceTask>`
    : `<bpmn:serviceTask id="stamp" name="مهر" operaton:type="external" operaton:topic="${STAMP_TOPIC}" />`;
  const notify = camunda8
    ? `<bpmn:serviceTask id="notify" name="خبر">
      <bpmn:extensionElements><zeebe:taskDefinition type="${MIGRATION_TOPIC}" /></bpmn:extensionElements>
      <bpmn:multiInstanceLoopCharacteristics>
        <bpmn:extensionElements><zeebe:loopCharacteristics inputCollection="=[1,2]" /></bpmn:extensionElements>
      </bpmn:multiInstanceLoopCharacteristics>
    </bpmn:serviceTask>`
    : `<bpmn:serviceTask id="notify" name="خبر" operaton:type="external" operaton:topic="${MIGRATION_TOPIC}">
      <bpmn:multiInstanceLoopCharacteristics><bpmn:loopCardinality>2</bpmn:loopCardinality></bpmn:multiInstanceLoopCharacteristics>
    </bpmn:serviceTask>`;
  const steps = second
    ? `<bpmn:userTask id="review" name="بررسی">${userTask}</bpmn:userTask>
    <bpmn:sequenceFlow id="f2" sourceRef="review" targetRef="approve" />
    <bpmn:userTask id="approve" name="تأیید">${userTask}</bpmn:userTask>
    <bpmn:sequenceFlow id="f3" sourceRef="approve" targetRef="stamp" />`
    : `<bpmn:userTask id="review" name="بررسی">${userTask}</bpmn:userTask>
    <bpmn:sequenceFlow id="f2" sourceRef="review" targetRef="stamp" />`;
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
    ${stamp}
    <bpmn:sequenceFlow id="f5" sourceRef="stamp" targetRef="notify" />
    ${notify}
    <bpmn:sequenceFlow id="f4" sourceRef="notify" targetRef="end" />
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
  /** Camunda 8 says since when an instance waits at a step; Operaton's activity instance tree does not (STORY-097). */
  stepsStart: boolean;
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
    stepsStart: false,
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
    files: [
      read('purchase-request.bpmn'),
      read('purchase-approve.form'),
      read('purchase-approve-finance.form'),
      read('purchase-receive.form'),
      read('purchase-followup.form'),
    ],
    eventual: true,
    workerOwnsLock: false,
    keepsMessages: true,
    unknownInstance: '2251799813000001',
    health: process.env.CAMUNDA_HEALTH_URL ? 'UP' : null,
    stepsStart: true,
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
    // Asked for with groups it does not have as well, it still shows the group it has.
    expect(
      await engine.listUserTasks({ candidateGroups: ['clerk', 'purchase_manager'], businessKey: key(1) }),
    ).toEqual([task]);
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
    // Ordered, then the storekeeper confirms the delivery (STORY-108) and «ثبت تحویل» ends the instance.
    const receive = await later(async () => {
      const [found] = await engine.listUserTasks({ candidateGroups: ['purchase_storekeeper'], businessKey: key(1) });
      expect(found).toBeTruthy();
      return found;
    });
    await engine.completeUserTask(receive.id, { received: true });
    const received = await later(async () => {
      const found = (
        await engine.fetchServiceTasks('test-worker', [{ name: 'purchase-received', lockMs: 10000 }], 10)
      ).find((t) => t.businessKey === key(1));
      expect(found).toBeTruthy();
      return found;
    });
    await engine.completeServiceTask('test-worker', received.id);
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
    // A workflow that runs long: the worker keeps the lock, and the task still is not the second worker's.
    await engine.extendServiceTaskLock('worker-a', order.id, 60000);
    expect(mine(await engine.fetchServiceTasks('worker-b', topics, 10))).toEqual([]);
    if (engineCase.workerOwnsLock) {
      // Only the worker that holds the lock can report on it, or keep it.
      await expect(engine.completeServiceTask('worker-b', order.id)).rejects.toBeInstanceOf(BpmEngineError);
      await expect(engine.extendServiceTaskLock('worker-b', order.id, 60000)).rejects.toBeInstanceOf(BpmEngineError);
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
      // Past the order: waiting for the storekeeper to confirm the delivery (STORY-108).
      expect((await engine.getInstance(order.processInstanceId))?.steps.map((step) => step.id)).toEqual(['receive']);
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
    const { instanceId } = await engine.start('purchase_request', key(21), {
      recordId: 21,
      amount: 10,
      needsFinance: false,
    });
    const state = await later(async () => {
      const found = await engine.getInstance(instanceId);
      expect(found).toMatchObject({
        instanceId,
        status: 'active',
        processKey: 'purchase_request',
        businessKey: key(21),
      });
      expect(found.steps.map(({ id, name }) => ({ id, name }))).toEqual([{ id: 'approve', name: 'تأیید مدیر' }]);
      expect(found.tasks).toEqual([
        expect.objectContaining({ name: 'تأیید مدیر', assignee: null, candidateGroups: ['purchase_manager'] }),
      ]);
      return found;
    });
    expect(state.version).toBeGreaterThan(0);
    expect(new Date(state.startedAt).getTime()).toBeGreaterThan(since.getTime());
    expect(state.endedAt).toBeNull();
    // Since when it waits at the step, where the engine says (STORY-097).
    if (engineCase.stepsStart) {
      expect(new Date(state.steps[0].startedAt).getTime()).toBeGreaterThanOrEqual(new Date(state.startedAt).getTime());
    } else {
      expect(state.steps[0].startedAt ?? null).toBeNull();
    }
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

  it('counts the running instances of a process as its searches see them (STORY-096)', async () => {
    const { instanceId } = await engine.start('purchase_request', key(30), { recordId: 30, needsFinance: false });
    await later(async () => {
      const running = await engine.activeInstances(['purchase_request']);
      expect(running).toContain(instanceId);
      const [count] = await engine.processStatistics(['purchase_request']);
      expect(count).toMatchObject({ processKey: 'purchase_request', running: running.length });
      expect(count.incidents).toBeGreaterThanOrEqual(0);
      expect(count.incidents).toBeLessThanOrEqual(count.running);
    });
    expect(await engine.processStatistics(['nothing_like_it'])).toEqual([]);
    expect(await engine.processStatistics([])).toEqual([]);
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

  it('pages the inbox, counts it, and lets one user take a group task and give it back (STORY-101)', async () => {
    // Users of this run only, so the tasks of other tests and earlier runs stay out of the counts.
    const ana = `ana-${run}`;
    const bob = `bob-${run}`;
    const tasks = [];
    for (const id of [30, 31, 32]) {
      await engine.start('purchase_request', key(id), { recordId: id, needsFinance: false });
      tasks.push(await openTask(key(id)));
    }
    const mine = { scope: 'mine' as const, assignee: ana, candidateGroups: [] };
    const free = { scope: 'group' as const, assignee: ana, candidateGroups: ['purchase_manager'], unassigned: true };
    const freeBefore = await later(async () => {
      const count = await engine.countUserTasks(free);
      expect(count).toBeGreaterThanOrEqual(3);
      return count;
    });

    for (const task of tasks) await engine.claimUserTask(task.id, ana);
    const claimed = await later(async () => {
      const page = await engine.searchUserTasks(mine, { offset: 0, limit: 2 });
      expect(page.total).toBe(3);
      return page;
    });
    // Newest first, two to a page.
    expect(claimed.items.map((t) => t.id)).toEqual([tasks[2].id, tasks[1].id]);
    expect(claimed.items[0]).toMatchObject({ assignee: ana, candidateGroups: ['purchase_manager'] });
    expect((await engine.searchUserTasks(mine, { offset: 2, limit: 2 })).items.map((t) => t.id)).toEqual([tasks[0].id]);
    expect(await engine.countUserTasks(mine)).toBe(3);
    await later(async () => expect(await engine.countUserTasks(free)).toBe(freeBefore - 3));
    // A task one user took is still the group's, but nobody else can take it.
    const group = await engine.searchUserTasks(
      { scope: 'any', assignee: bob, candidateGroups: ['purchase_manager'] },
      { offset: 0, limit: 1000 },
    );
    expect(group.items.map((t) => t.id)).toEqual(expect.arrayContaining(tasks.map((t) => t.id)));
    await expect(engine.claimUserTask(tasks[0].id, bob)).rejects.toMatchObject({ code: 'TAKEN' });

    // Late: due before now.
    await engine.setTaskDueDate(tasks[1].id, '2026-01-01T08:00:00.000Z');
    const late = { ...mine, dueBefore: new Date().toISOString() };
    await later(async () => {
      expect((await engine.searchUserTasks(late, { offset: 0, limit: 10 })).items.map((t) => t.id)).toEqual([
        tasks[1].id,
      ]);
      expect(await engine.countUserTasks(late)).toBe(1);
    });

    await engine.unclaimUserTask(tasks[0].id);
    await later(async () => {
      expect(await engine.countUserTasks(mine)).toBe(2);
      expect((await engine.getUserTask(tasks[0].id)).assignee).toBeNull();
    });
    await engine.claimUserTask(tasks[0].id, bob);
    await later(async () => expect((await engine.getUserTask(tasks[0].id)).assignee).toBe(bob));
    for (const task of tasks) await engine.completeUserTask(task.id, { approved: false });
    expect(await engine.searchUserTasks(mine, { offset: 0, limit: 10 })).toMatchObject({ items: [] });
    // The rejections end with a service task each, done here so they do not crowd the fetches of the next tests.
    const keys = new Set([30, 31, 32].map(key));
    const topics = [{ name: 'reject-request', lockMs: 10000 }];
    await later(async () => {
      for (const job of await engine.fetchServiceTasks('test-worker', topics, 100)) {
        if (keys.has(job.businessKey)) {
          await engine.completeServiceTask('test-worker', job.id, {});
          keys.delete(job.businessKey);
        }
      }
      expect([...keys]).toEqual([]);
    });
  }, 90000);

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

  /** Waits for a check that depends on a timer of the engine, which neither engine fires to the second. */
  async function waitFor<T>(check: () => Promise<T>, timeout = 120000): Promise<T> {
    const until = Date.now() + timeout;
    for (;;) {
      try {
        return await check();
      } catch (error) {
        if (Date.now() > until) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }

  const taskOf = (group: string, businessKey: string, taskKey?: string) =>
    later(async () => {
      const found = (await engine.listUserTasks({ candidateGroups: [group], businessKey })).find(
        (t) => !taskKey || t.taskKey === taskKey,
      );
      expect(found).toBeTruthy();
      return found;
    });

  const serviceTaskOf = (topic: string, businessKey: string) =>
    later(async () => {
      const found = (await engine.fetchServiceTasks('test-worker', [{ name: topic, lockMs: 10000 }], 10)).find(
        (t) => t.businessKey === businessKey,
      );
      expect(found).toBeTruthy();
      return found;
    });

  /** Approves a small request and runs «ثبت سفارش», so the instance waits for the storekeeper. */
  async function order(id: number) {
    const started = await engine.start('purchase_request', key(id), { recordId: id, needsFinance: false });
    await engine.completeUserTask((await openTask(key(id))).id, { approved: true });
    await engine.completeServiceTask('test-worker', (await serviceTaskOf('place-order', key(id))).id);
    return started;
  }

  it('asks the storekeeper to confirm the delivery after the order, then records it (STORY-108)', async () => {
    const { instanceId } = await order(30);
    const receive = await taskOf('purchase_storekeeper', key(30));
    expect(receive).toMatchObject({
      name: 'تأیید تحویل کالا',
      taskKey: 'receive',
      candidateGroups: ['purchase_storekeeper'],
      businessKey: key(30),
    });
    expect(await engine.listUserTasks({ candidateGroups: ['purchase_manager'], businessKey: key(30) })).toEqual([]);
    expect(await engine.getTaskForm(receive)).toEqual([
      {
        id: 'received',
        label: 'کالا کامل و سالم تحویل شد؟',
        type: 'boolean',
        required: true,
        defaultValue: null,
        options: [],
      },
      {
        id: 'receiveNote',
        label: 'یادداشت انباردار (کسری، آسیب یا شماره‌ی رسید)',
        type: 'string',
        required: false,
        defaultValue: null,
        options: [],
      },
    ]);
    // No cancel after the order: the message reaches nothing that waits for it, and the task stays.
    expect(await engine.sendMessage('purchase_request_cancel', key(30))).toEqual({ delivered: false });
    expect(await engine.getUserTask(receive.id)).toMatchObject({ id: receive.id });

    await engine.completeUserTask(receive.id, { received: true, receiveNote: 'رسید ۱۲۳' });
    const received = await serviceTaskOf('purchase-received', key(30));
    expect(received).toMatchObject({
      topic: 'purchase-received',
      processInstanceId: instanceId,
      variables: { recordId: 30, received: true },
    });
    await engine.completeServiceTask('test-worker', received.id);
    await later(async () => expect((await engine.getInstance(instanceId)).status).toBe('completed'));
  }, 120000);

  it('sends a short or damaged delivery to the purchase manager, then back to the storekeeper (STORY-108)', async () => {
    const { instanceId } = await order(31);
    const first = await taskOf('purchase_storekeeper', key(31));
    await engine.completeUserTask(first.id, { received: false, receiveNote: 'دو کارتن کم است' });

    const followup = await taskOf('purchase_manager', key(31), 'followup');
    expect(followup).toMatchObject({ name: 'پیگیری مغایرت با تأمین‌کننده', candidateGroups: ['purchase_manager'] });
    expect(await engine.getTaskForm(followup)).toEqual([
      {
        id: 'followupNote',
        label: 'نتیجه‌ی پیگیری با تأمین‌کننده',
        type: 'string',
        required: true,
        defaultValue: null,
        options: [],
      },
    ]);
    // Nothing is recorded as received while the delivery is followed up.
    expect(
      (await engine.fetchServiceTasks('test-worker', [{ name: 'purchase-received', lockMs: 1000 }], 10)).filter(
        (t) => t.businessKey === key(31),
      ),
    ).toEqual([]);

    await engine.completeUserTask(followup.id, { followupNote: 'تأمین‌کننده کسری را فردا می‌فرستد' });
    const second = await later(async () => {
      const found = await taskOf('purchase_storekeeper', key(31));
      expect(found.id).not.toBe(first.id);
      return found;
    });
    expect(second).toMatchObject({ taskKey: 'receive' });
    await engine.completeUserTask(second.id, { received: true });
    await engine.completeServiceTask('test-worker', (await serviceTaskOf('purchase-received', key(31))).id);
    await later(async () => expect((await engine.getInstance(instanceId)).status).toBe('completed'));
  }, 120000);

  it('reminds the approvers of a task left open, and leaves the task open (STORY-108)', async () => {
    // The two days of the model, shortened by the process variable reminderAfter.
    await engine.start('purchase_request', key(32), { recordId: 32, needsFinance: true, reminderAfter: 'PT1S' });
    const manager = await openTask(key(32));
    const remind = await waitFor(() => serviceTaskOf('purchase-remind', key(32)));
    expect(remind).toMatchObject({ topic: 'purchase-remind', variables: { recordId: 32, reminderFor: 'approve' } });
    await engine.completeServiceTask('test-worker', remind.id);
    expect(await engine.getUserTask(manager.id)).toMatchObject({ id: manager.id, taskKey: 'approve' });

    // The same for «تأیید مالی».
    await engine.completeUserTask(manager.id, { approved: true });
    const finance = await taskOf('purchase_finance', key(32));
    const remindFinance = await waitFor(async () => {
      const found = await serviceTaskOf('purchase-remind', key(32));
      expect(found.variables.reminderFor).toBe('approveFinance');
      return found;
    });
    await engine.completeServiceTask('test-worker', remindFinance.id);
    expect(await engine.getUserTask(finance.id)).toMatchObject({ id: finance.id, taskKey: 'approveFinance' });
  }, 300000);

  it('sends no reminder for a task done before its time (STORY-108)', async () => {
    // Time enough for Camunda 8's searches to show the task, so it is always done before the reminder is due.
    const dueAt = Date.now() + 15000;
    const { instanceId } = await engine.start('purchase_request', key(33), {
      recordId: 33,
      needsFinance: false,
      reminderAfter: 'PT15S',
    });
    await engine.completeUserTask((await openTask(key(33))).id, { approved: false });
    expect(Date.now()).toBeLessThan(dueAt);
    await new Promise((resolve) => setTimeout(resolve, dueAt + 3000 - Date.now()));
    // Only the rejection is left to run: the timer went away with its task.
    await later(async () =>
      expect((await engine.getInstance(instanceId)).steps.map((step) => step.id)).toEqual(['reject']),
    );
    expect(
      (await engine.fetchServiceTasks('test-worker', [{ name: 'purchase-remind', lockMs: 1000 }], 10)).filter(
        (t) => t.businessKey === key(33),
      ),
    ).toEqual([]);
  }, 60000);

  it('lists the versions of a process, reads their models and moves instances between them (STORY-105)', async () => {
    const camunda8 = engineCase.name === 'Camunda 8';
    const first = await engine.deploy('migration-contract', [migrationModel(camunda8, run, false)]);
    const migrationKey = (i: number) => `migration:${run}-${i}`;
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push((await engine.start('bpm_migration_contract', migrationKey(i))).instanceId);

    // An instance stuck on an incident at «مهر» still waits there: Camunda 8 counts it under incidents, not active.
    const stuck = (await engine.start('bpm_migration_contract', migrationKey(9))).instanceId;
    await engine.completeUserTask((await openTask(migrationKey(9))).id, {});
    const job = await later(async () => {
      const [found] = (
        await engine.fetchServiceTasks('test-worker', [{ name: STAMP_TOPIC, lockMs: 60000 }], 10)
      ).filter((task) => task.businessKey === migrationKey(9));
      expect(found).toBeTruthy();
      return found;
    });
    await engine.failServiceTask('test-worker', job.id, { message: 'خطای مهر', retries: 0, retryMs: 0 });
    await later(async () =>
      expect(await engineCase.incidentMessages(engineCase.settings, stuck)).toEqual(['خطای مهر']),
    );
    await later(async () => expect(await engine.activeElements(stuck)).toEqual(['stamp']));
    await engine.cancelInstance(stuck, 'contract');

    // A suspended instance is one of the version's too, and says so: Camunda 8 does not move it.
    const paused = (await engine.start('bpm_migration_contract', migrationKey(8))).instanceId;
    await later(async () => expect((await engine.getInstance(paused))?.status).toBe('active'));
    await engine.suspendInstance(paused);
    await later(async () =>
      expect((await engine.versionInstances(first.processes[0].id)).find((i) => i.instanceId === paused)).toEqual({
        instanceId: paused,
        suspended: true,
      }),
    );
    await engine.resumeInstance(paused);
    await engine.cancelInstance(paused, 'contract');

    const second = await engine.deploy('migration-contract', [migrationModel(camunda8, run, true)]);
    const [from] = first.processes;
    const [to] = second.processes;
    expect(to.version).toBe(from.version + 1);

    const versions = await later(async () => {
      const found = await engine.listVersions('bpm_migration_contract');
      expect(found[0]).toMatchObject({ id: to.id, version: to.version });
      return found;
    });
    expect(versions.map((v) => v.version)).toEqual([...versions.map((v) => v.version)].sort((a, b) => b - a));
    expect(versions.find((v) => v.id === from.id)).toMatchObject({ version: from.version });

    const sourceElements = parseModel(await engine.getModel(from.id), 'bpm_migration_contract');
    const targetElements = parseModel(await engine.getModel(to.id), 'bpm_migration_contract');
    expect(targetElements.filter((e) => e.type === 'userTask').map((e) => e.id)).toEqual(['review', 'approve']);
    expect(targetElements.find((e) => e.id === 'review')).toMatchObject({ userTask: camunda8 ? 'camunda' : 'job' });
    expect(targetElements.find((e) => e.id === 'notify')).toMatchObject({ multiInstance: 'parallel' });

    const running = async () => (await engine.versionInstances(from.id)).map((i) => i.instanceId).sort();
    await later(async () => expect(await running()).toEqual([...ids].sort()));
    for (const id of ids) await later(async () => expect(await engine.activeElements(id)).toContain('review'));
    expect(await engine.activeElements(engineCase.unknownInstance)).toEqual([]);

    // The pairs the plugin makes: every step of the same ID, «خبر» with its multi-instance body on Operaton.
    const pairs = autoMapping(sourceElements, targetElements);
    const mappings = enginePairs(
      sourceElements,
      pairs,
      mappingProblems(sourceElements, targetElements, pairs, to.version),
    );
    expect(mappings).toContainEqual({ source: 'notify', target: 'notify', multiInstance: true });
    const plan = { sourceDefinitionId: from.id, targetDefinitionId: to.id, mappings };
    // One instance at once, and a pair to a step the target does not have, refused for that instance alone.
    expect(await engine.migrate(plan, [ids[0]])).toEqual({
      batchId: null,
      results: [{ instanceId: ids[0], ok: true, error: null }],
    });
    const refused = await engine.migrate({ ...plan, mappings: [{ source: 'review', target: 'nothing' }] }, [ids[1]]);
    expect(refused.results).toEqual([{ instanceId: ids[1], ok: false, error: expect.any(String) }]);

    // Several at once: a batch operation of Camunda 8, followed until the engine has seen to each of them; Operaton
    // tells its results as they come.
    const told: string[] = [];
    const many = await engine.migrate(plan, ids.slice(1), async (results) => {
      told.push(...results.map((result) => result.instanceId));
    });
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
      expect(told.sort()).toEqual(ids.slice(1).sort());
      expect(await engine.migrationBatch('none')).toMatchObject({ done: true, results: [] });
    }
    expect(results.sort((a, b) => a.instanceId.localeCompare(b.instanceId))).toEqual(
      ids
        .slice(1)
        .sort()
        .map((instanceId) => ({ instanceId, ok: true, error: null })),
    );
    for (const id of ids) {
      await later(async () =>
        expect(await engine.getInstance(id)).toMatchObject({ version: to.version, status: 'active' }),
      );
    }
    await later(async () => expect(await running()).toEqual([]));
    expect((await engine.versionInstances(to.id)).map((i) => i.instanceId).sort()).toEqual(expect.arrayContaining(ids));
  }, 180000);

  // Operaton's model has no due date on its approval tasks (documented limitation, decision left open in STORY-107).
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

  it('gives the versions and model of a process and the numbers at each of its elements (STORY-097)', async () => {
    const versions = await later(async () => {
      const found = await engine.listVersions('purchase_request');
      expect(found.length).toBeGreaterThan(0);
      return found;
    });
    const latest = (await engine.listProcesses()).find((p) => p.key === 'purchase_request');
    expect(versions[0]).toMatchObject({ id: latest.id, key: 'purchase_request', version: latest.version });
    expect(versions.map((v) => v.version)).toEqual([...versions.map((v) => v.version)].sort((a, b) => b - a));
    expect(await engine.listVersions('nothing_like_it')).toEqual([]);
    const definitionId = versions[0].id;
    const xml = await engine.getModel(definitionId);
    expect(xml).toContain('id="purchase_request"');
    expect(xml).toContain('id="approve"');

    const at = async (elementId: string) =>
      (await engine.elementCounts(definitionId)).find((c) => c.elementId === elementId) ?? {
        elementId,
        active: 0,
        incidents: 0,
      };
    // Other tests leave instances running, so the numbers are compared with those before.
    const before = { approve: await at('approve'), order: await at('order') };
    for (const id of [30, 31]) await engine.start('purchase_request', key(id), { recordId: id, needsFinance: false });
    await later(async () => expect((await at('approve')).active).toBe(before.approve.active + 2));

    // Late: the open tasks past their due date as of a moment, by element; one of the two is past its due date.
    const lateAt = async (now: Date) =>
      (await engine.lateTasks(definitionId, now)).find((l) => l.elementId === 'approve')?.count ?? 0;
    const early = new Date('2026-01-01T07:00:00.000Z');
    const lateBefore = { now: await lateAt(new Date()), early: await lateAt(early) };
    await engine.setTaskDueDate((await openTask(key(30))).id, '2026-01-01T08:00:00.000Z');
    await later(async () => expect(await lateAt(new Date())).toBe(lateBefore.now + 1));
    expect(await lateAt(early)).toBe(lateBefore.early);

    // One of them goes on to the order and fails there for good: an incident at «order», not a running one.
    const task = await openTask(key(31));
    await engine.completeUserTask(task.id, { approved: true });
    const topics = [{ name: 'place-order', lockMs: 60000 }];
    const order = await later(async () => {
      const found = (await engine.fetchServiceTasks('test-worker', topics, 10)).find((t) => t.businessKey === key(31));
      expect(found).toBeTruthy();
      return found;
    });
    await engine.failServiceTask('test-worker', order.id, { message: 'خطای نمودار', retries: 0, retryMs: 0 });
    await later(async () => {
      expect(await at('approve')).toMatchObject({ active: before.approve.active + 1 });
      expect(await at('order')).toMatchObject({
        active: before.order.active,
        incidents: before.order.incidents + 1,
      });
    });

    // The approvals done in this run took some time each.
    const durations = await later(async () => {
      const found = await engine.elementDurations(definitionId, new Date(Date.now() - 60 * 60 * 1000));
      expect(found.find((d) => d.elementId === 'approve')?.count).toBeGreaterThan(0);
      return found;
    });
    expect(durations.find((d) => d.elementId === 'approve').averageMs).toBeGreaterThanOrEqual(0);
  }, 120000);

  it('shows the path and model of an instance, and assigns, suspends, resumes, moves and cancels it (STORY-098)', async () => {
    const { instanceId } = await engine.start('purchase_request', key(40), { recordId: 40, needsFinance: false });
    const task = await openTask(key(40));
    expect(await engine.getInstanceModel(instanceId)).toContain('id="approveFinance"');
    expect(await engine.getInstanceModel(engineCase.unknownInstance)).toBeNull();
    await later(async () => {
      const path = await engine.getInstancePath(instanceId);
      expect(path.elements.map((e) => [e.elementId, e.state])).toEqual([
        ['start', 'completed'],
        ['approve', 'active'],
      ]);
      expect(path.elements[1]).toMatchObject({ name: 'تأیید مدیر', endedAt: null });
      // Camunda 8 keeps the flows taken; Operaton does not, and the page infers them.
      expect(path.flows).toEqual(engineCase.eventual ? ['f1'] : null);
    });

    await engine.assignUserTask(task.id, '42');
    await later(async () => expect(await engine.getUserTask(task.id)).toMatchObject({ assignee: '42' }));

    await engine.suspendInstance(instanceId);
    await later(async () => expect(await engine.getInstance(instanceId)).toMatchObject({ status: 'suspended' }));
    await engine.resumeInstance(instanceId);
    await later(async () => expect(await engine.getInstance(instanceId)).toMatchObject({ status: 'active' }));

    await engine.moveInstance(instanceId, { from: [], to: 'approveFinance', reason: 'آزمون' });
    await later(async () => {
      const found = await engine.getInstance(instanceId);
      expect(found.steps.map((step) => step.id)).toEqual(['approveFinance']);
      const path = await engine.getInstancePath(instanceId);
      expect(path.elements.find((e) => e.elementId === 'approve').state).toBe('terminated');
    });

    await engine.cancelInstance(instanceId, 'آزمون');
    await later(async () => expect(await engine.getInstance(instanceId)).toMatchObject({ status: 'canceled' }));
  }, 120000);
});
