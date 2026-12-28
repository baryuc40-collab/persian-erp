import { createMockServer, MockServer } from '@nocobase/test';
import {
  BpmEngine,
  BpmEngineError,
  FormField,
  InstanceAction,
  InstancePath,
  InstanceState,
  UserTask,
  Variables,
} from '../engine';
import PluginBpmServer from '../plugin';

// The page of one instance and the work of a process manager on it (STORY-098), with a stand-in engine and a
// NocoBase workflow: the path, the history, the connection log, and assign, suspend, resume, cancel and move with the
// snippet «manage instances».

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const errorOf = (res) => res.body.errors?.[0]?.message as string;

const MODEL = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d">
  <bpmn:process id="purchase_request" name="درخواست خرید" isExecutable="true">
    <bpmn:startEvent id="start" name="ثبت درخواست" />
    <bpmn:userTask id="approve" name="تأیید مدیر" />
    <bpmn:exclusiveGateway id="big" name="مبلغ زیاد؟" />
    <bpmn:userTask id="approveFinance" name="تأیید مالی" />
    <bpmn:serviceTask id="order" name="ثبت سفارش" />
    <bpmn:endEvent id="end" name="پایان" />
  </bpmn:process>
</bpmn:definitions>`;

const form: FormField[] = [
  { id: 'approved', label: 'تأیید می‌شود؟', type: 'boolean', required: true, defaultValue: null, options: [] },
  { id: 'managerNote', label: 'یادداشت مدیر', type: 'string', required: false, defaultValue: null, options: [] },
];

describe('bpm instance page and process manager work', () => {
  let app: MockServer;
  let bpm: PluginBpmServer;
  let states: Map<string, InstanceState>;
  let paths: Map<string, InstancePath>;
  let tasks: UserTask[];
  let calls: { action: string; args: unknown[] }[];
  let actions: InstanceAction[];
  let manager;
  let viewer;
  let member;
  let approver;

  const rows = async (collection: string, filter = {}) =>
    (await app.db.getRepository(collection).find({ filter, sort: ['id'] })).map((row) => row.toJSON());
  const as = (user, role: string) => app.agent().login(user, role);

  const state = (id: string, more: Partial<InstanceState> = {}): InstanceState => ({
    instanceId: id,
    processKey: 'purchase_request',
    version: 2,
    businessKey: 'purchase_requests:32',
    status: 'active',
    startedAt: '2026-10-24T05:44:00.000Z',
    endedAt: null,
    steps: [{ id: 'approveFinance', name: 'تأیید مالی' }],
    tasks: [
      {
        id: 'ut-2',
        name: 'تأیید مالی',
        taskKey: 'approveFinance',
        assignee: null,
        candidateGroups: ['purchase_finance'],
        created: '2026-10-24T11:00:00.000Z',
        dueAt: '2026-10-26T11:00:00.000Z',
      },
    ],
    ...more,
  });

  const userTask = (id: string, more: Partial<UserTask> = {}): UserTask => ({
    id,
    name: 'تأیید مدیر',
    taskKey: 'approve',
    processKey: 'purchase_request',
    processName: 'درخواست خرید',
    processDefinitionId: '22',
    processInstanceId: 'pi-1',
    businessKey: 'purchase_requests:32',
    assignee: null,
    candidateGroups: ['purchase_manager'],
    created: '2026-10-24T06:00:00.000Z',
    dueAt: null,
    ...more,
  });

  const record = (calledWith: string) => calls.filter((call) => call.action === calledWith).map((call) => call.args);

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
        'workflow-manual',
        PluginBpmServer,
      ],
      acl: true,
    });
    app.db.collection({ name: 'purchase_requests', createdBy: true, fields: [{ type: 'string', name: 'title' }] });
    await app.db.sync();
    bpm = app.pm.get(PluginBpmServer) as PluginBpmServer;

    states = new Map([['pi-1', state('pi-1')]]);
    paths = new Map([
      [
        'pi-1',
        {
          elements: [
            {
              id: 'e1',
              elementId: 'start',
              name: 'ثبت درخواست',
              type: 'START_EVENT',
              state: 'completed',
              startedAt: '2026-10-24T05:44:00.000Z',
              endedAt: '2026-10-24T05:44:00.000Z',
            },
            {
              id: 'e2',
              elementId: 'approve',
              name: 'تأیید مدیر',
              type: 'USER_TASK',
              state: 'completed',
              startedAt: '2026-10-24T05:44:01.000Z',
              endedAt: '2026-10-24T11:00:00.000Z',
            },
            {
              id: 'e3',
              elementId: 'big',
              name: 'مبلغ زیاد؟',
              type: 'EXCLUSIVE_GATEWAY',
              state: 'completed',
              startedAt: '2026-10-24T11:00:00.000Z',
              endedAt: '2026-10-24T11:00:00.000Z',
            },
            {
              id: 'e4',
              elementId: 'approveFinance',
              name: 'تأیید مالی',
              type: 'USER_TASK',
              state: 'active',
              startedAt: '2026-10-24T11:00:00.000Z',
              endedAt: null,
            },
          ],
          flows: ['f1', 'f2', 'f3'],
        },
      ],
    ]);
    tasks = [
      userTask('ut-1'),
      userTask('ut-2', { name: 'تأیید مالی', taskKey: 'approveFinance', candidateGroups: ['purchase_finance'] }),
    ];
    calls = [];
    actions = ['assign', 'suspend', 'resume', 'cancel', 'move'];
    const track = (action: string) => async (...args: unknown[]) => {
      calls.push({ action, args });
    };
    const engine: Partial<BpmEngine> = {
      get instanceActions() {
        return actions;
      },
      getInstance: async (id) => (states.has(id) ? structuredClone(states.get(id)) : null),
      getInstanceModel: async (id) => (states.has(id) ? MODEL : null),
      getInstancePath: async (id) => structuredClone(paths.get(id) ?? { elements: [], flows: [] }),
      getUserTask: async (id) => tasks.find((task) => task.id === id) ?? null,
      getTaskForm: async () => form,
      completeUserTask: track('complete'),
      listUserTasks: async () => tasks,
      assignUserTask: track('assign'),
      suspendInstance: track('suspend'),
      resumeInstance: track('resume'),
      cancelInstance: async (...args: unknown[]) => {
        calls.push({ action: 'cancel', args });
        return { canceled: true };
      },
      moveInstance: track('move'),
      changedInstances: async () => [],
      activeInstances: async () => [],
      setTaskDueDate: async () => undefined,
    };
    bpm.createEngine = () => engine as BpmEngine;
    await app.db
      .getRepository('bpmSettings')
      .create({ values: { id: 1, engine: 'camunda8', url: 'http://camunda:8080' } });
    await app.db
      .getRepository('bpmProcesses')
      .create({ values: { builder: 'camunda', key: 'purchase_request', title: 'درخواست خرید' } });

    const roles = app.db.getRepository('roles');
    await roles.create({ values: { name: 'process_manager', title: 'مدیر فرایند', snippets: ['pm.bpm.instances'] } });
    await roles.create({ values: { name: 'bpm_admin', title: 'مدیر فنی', snippets: ['pm.bpm'] } });
    await roles.create({ values: { name: 'purchase_manager', title: 'مدیر واحد' } });
    const users = app.db.getRepository('users');
    manager = await users.create({ values: { nickname: 'مدیر فرایند', roles: ['process_manager'] } });
    viewer = await users.create({ values: { nickname: 'مدیر فنی', roles: ['bpm_admin'] } });
    member = await users.create({ values: { nickname: 'سارا احمدی', roles: ['member'] } });
    approver = await users.create({ values: { nickname: 'علی رضایی', roles: ['purchase_manager'] } });
    await bpm.registry.noteStarted({
      processKey: 'purchase_request',
      businessKey: 'purchase_requests:32',
      instanceId: 'pi-1',
      created: true,
      userId: member.get('id'),
    });
    await bpm.registry.refreshEngineInstance('pi-1');
  });

  afterEach(async () => {
    delete process.env.BPM_WORKER;
    await app.destroy();
  });

  const instanceRow = async () =>
    (
      await app.db.getRepository('bpmInstances').findOne({ filter: { builder: 'camunda', instanceId: 'pi-1' } })
    ).toJSON();

  it('shows the path, the history with the decision and comment, and the work the engine does', async () => {
    // A task done in the inbox keeps who did it, with the decision and comment, for the history.
    const done = await (await as(approver, 'purchase_manager'))
      .resource('bpmTasks')
      .complete({ filterByTk: 'ut-1', values: { approved: true, managerNote: 'برای خط ۲ تولید لازم است' } });
    expect(done.status).toBe(200);
    expect(await rows('bpmHistory')).toEqual([
      expect.objectContaining({
        builder: 'camunda',
        instanceId: 'pi-1',
        kind: 'task',
        stepId: 'approve',
        taskId: 'ut-1',
        userId: approver.get('id'),
        decision: [{ field: 'approved', label: 'تأیید می‌شود؟', type: 'boolean', value: true }],
        comment: 'برای خط ۲ تولید لازم است',
      }),
    ]);
    // The connection log keeps the field names only, with the variable of who did the step (STORY-104).
    const [completed] = await rows('bpmEvents', { event: 'task.complete' });
    expect(completed.detail).toEqual({ task: 'approve', fields: ['approved', 'managerNote', 'assignee_approve'] });

    const { id } = await instanceRow();
    const res = await (await as(manager, 'process_manager')).resource('bpmInstances').detail({ filterByTk: id });
    expect(res.status).toBe(200);
    const body = res.body.data;
    expect(body.instance).toMatchObject({ processKey: 'purchase_request', requester: { nickname: 'سارا احمدی' } });
    expect(body.diagram).toEqual({ kind: 'bpmn', xml: MODEL });
    expect(body.path.flows).toEqual(['f1', 'f2', 'f3']);
    expect(body.actions).toEqual(['assign', 'suspend', 'cancel', 'move']);
    expect(body.steps.map((step) => step.id)).toEqual(['approve', 'approveFinance', 'order', 'end']);
    expect(body.history).toEqual([
      expect.objectContaining({ kind: 'start', user: expect.objectContaining({ nickname: 'سارا احمدی' }) }),
      expect.objectContaining({
        kind: 'task',
        stepId: 'approve',
        at: '2026-10-24T11:00:00.000Z',
        user: expect.objectContaining({ nickname: 'علی رضایی' }),
        decision: [expect.objectContaining({ value: true })],
        comment: 'برای خط ۲ تولید لازم است',
      }),
      expect.objectContaining({
        kind: 'current',
        stepId: 'approveFinance',
        candidateGroups: ['purchase_finance'],
        dueAt: '2026-10-26T11:00:00.000Z',
      }),
    ]);

    // By the engine's instance, as the monitoring page links to it.
    const byKey = await (await as(manager, 'process_manager'))
      .resource('bpmInstances')
      .detail({ builder: 'camunda', instanceId: 'pi-1' });
    expect(byKey.body.data.instance.id).toBe(id);

    // A button the engine has no work for is hidden.
    actions = ['cancel'];
    const fewer = await (await as(manager, 'process_manager')).resource('bpmInstances').detail({ filterByTk: id });
    expect(fewer.body.data.actions).toEqual(['cancel']);
  });

  it('shows what NocoBase keeps when the engine cannot be read', async () => {
    bpm.createEngine = () =>
      (({
        instanceActions: ['cancel'],
        getInstanceModel: async () => {
          throw new BpmEngineError('The BPMN engine cannot be reached: {{reason}}', { reason: 'refused' });
        },
        getInstancePath: async () => ({ elements: [], flows: [] }),
        getInstance: async () => null,
      } as unknown) as BpmEngine);
    const { id } = await instanceRow();
    const res = await (await as(manager, 'process_manager')).resource('bpmInstances').detail({ filterByTk: id });
    expect(res.status).toBe(200);
    expect(res.body.data.engineError).toMatch(/refused/);
    expect(res.body.data.actions).toEqual([]);
    expect(res.body.data.history[0]).toMatchObject({ kind: 'start' });
  });

  it('assigns, suspends, resumes, moves and cancels with the name, time and reason', async () => {
    const { id } = await instanceRow();
    const agent = await as(manager, 'process_manager');
    const instances = agent.resource('bpmInstances');

    const assigned = await instances.assign({
      filterByTk: id,
      values: { taskId: 'ut-2', userId: approver.get('id'), reason: 'مدیر مالی در مرخصی است' },
    });
    expect(assigned.status).toBe(200);
    expect(record('assign')).toEqual([['ut-2', String(approver.get('id'))]]);
    expect(assigned.body.data).toMatchObject({ assigneeId: approver.get('id') });
    // A task of another instance is not this instance's.
    tasks.push(userTask('ut-9', { processInstanceId: 'pi-9' }));
    const other = await instances.assign({ filterByTk: id, values: { taskId: 'ut-9', userId: approver.get('id') } });
    expect(other.status).toBe(400);

    expect((await instances.suspend({ filterByTk: id, values: {} })).status).toBe(400);
    const suspended = await instances.suspend({ filterByTk: id, values: { reason: 'تا روشن شدن بودجه' } });
    expect(suspended.status).toBe(200);
    expect(suspended.body.data.status).toBe('suspended');
    expect(record('suspend')).toEqual([['pi-1']]);
    // A suspended instance is resumed before it is moved.
    expect((await instances.move({ filterByTk: id, values: { to: 'order', reason: 'x' } })).status).toBe(400);
    const resumed = await instances.resume({ filterByTk: id, values: {} });
    expect(resumed.body.data.status).toBe('active');

    const unknownStep = await instances.move({ filterByTk: id, values: { to: 'nowhere', reason: 'x' } });
    expect(unknownStep.status).toBe(400);
    expect(errorOf(unknownStep)).toMatch(/nowhere/);
    const moved = await instances.move({
      filterByTk: id,
      values: { to: 'order', reason: 'تأیید مالی بیرون انجام شد' },
    });
    expect(moved.status).toBe(200);
    expect(record('move')).toEqual([['pi-1', { from: [], to: 'order', reason: 'تأیید مالی بیرون انجام شد' }]]);
    expect(moved.body.data).toMatchObject({ currentStepId: 'order', currentStep: 'ثبت سفارش' });

    expect((await instances.cancel({ filterByTk: id, values: { reason: '  ' } })).status).toBe(400);
    const canceled = await instances.cancel({ filterByTk: id, values: { reason: 'درخواست تکراری' } });
    expect(canceled.status).toBe(200);
    expect(record('cancel')).toEqual([['pi-1', 'درخواست تکراری']]);
    expect(canceled.body.data).toMatchObject({ status: 'canceled', currentStep: null });
    expect((await instances.cancel({ filterByTk: id, values: { reason: 'دوباره' } })).status).toBe(400);

    const history = await rows('bpmHistory');
    expect(history.map((row) => [row.kind, row.userId, row.reason])).toEqual([
      ['assign', manager.get('id'), 'مدیر مالی در مرخصی است'],
      ['suspend', manager.get('id'), 'تا روشن شدن بودجه'],
      ['resume', manager.get('id'), null],
      ['move', manager.get('id'), 'تأیید مالی بیرون انجام شد'],
      ['cancel', manager.get('id'), 'درخواست تکراری'],
    ]);
    expect(history[0]).toMatchObject({
      stepId: 'approveFinance',
      detail: { from: null, to: String(approver.get('id')) },
    });
    expect(history[3]).toMatchObject({ stepId: 'order', stepName: 'ثبت سفارش' });

    const events = await rows('bpmEvents', { event: { $like: 'instance.%' } });
    const work = events.filter((row) => row.event !== 'instance.sync');
    expect(work.map((row) => [row.event, row.status, row.userId])).toEqual([
      ['instance.assign', 'ok', manager.get('id')],
      ['instance.assign', 'error', manager.get('id')],
      ['instance.suspend', 'ok', manager.get('id')],
      ['instance.resume', 'ok', manager.get('id')],
      ['instance.move', 'error', manager.get('id')],
      ['instance.move', 'ok', manager.get('id')],
      ['instance.cancel', 'ok', manager.get('id')],
    ]);
    expect(work.at(-1)).toMatchObject({ instanceId: 'pi-1', detail: { reason: 'درخواست تکراری' } });
    expect(work.every((row) => row.correlationId)).toBe(true);

    // The page shows each piece of work in the history.
    const detail = await instances.detail({ filterByTk: id });
    const kinds = detail.body.data.history.map((entry) => entry.kind);
    expect(kinds).toEqual(expect.arrayContaining(['assign', 'suspend', 'resume', 'move', 'cancel']));
    expect(detail.body.data.actions).toEqual([]);
  });

  it('refuses the work without the snippet «manage instances» (403)', async () => {
    const { id } = await instanceRow();
    for (const [user, role] of [
      [member, 'member'],
      [viewer, 'bpm_admin'],
    ]) {
      const instances = (await as(user, role as string)).resource('bpmInstances');
      expect((await instances.detail({ filterByTk: id })).status).toBe(403);
      expect((await instances.cancel({ filterByTk: id, values: { reason: 'x' } })).status).toBe(403);
      expect((await instances.suspend({ filterByTk: id, values: { reason: 'x' } })).status).toBe(403);
      expect((await instances.move({ filterByTk: id, values: { to: 'order', reason: 'x' } })).status).toBe(403);
      expect(
        (await instances.assign({ filterByTk: id, values: { taskId: 'ut-2', userId: member.get('id') } })).status,
      ).toBe(403);
    }
    expect(calls).toEqual([]);
    // The history is written by the plugin alone, also for the root role.
    const root = await app.db.getRepository('users').findOne({ filter: { 'roles.name': 'root' } });
    const write = await (await as(root, 'root')).resource('bpmHistory').create({ values: { kind: 'cancel' } });
    expect(write.status).toBe(403);
  });

  it('cancels a NocoBase workflow and shows only the work it has', async () => {
    const workflow = await app.db.getRepository('workflows').create({
      values: {
        title: 'مرخصی',
        enabled: true,
        type: 'collection',
        config: { mode: 1, collection: 'purchase_requests' },
      },
    });
    const node = await app.db.getRepository('flow_nodes').create({
      values: {
        workflowId: workflow.get('id'),
        type: 'manual',
        title: 'تأیید مدیر',
        config: { assignees: [approver.get('id')], forms: {}, mode: 0 },
      },
    });
    await app.db.getRepository('bpmProcesses').create({ values: { builder: 'nocobase', key: workflow.get('key') } });
    await app.db
      .getRepository('purchase_requests')
      .create({ values: { title: 'لپ‌تاپ' }, context: { state: { currentUser: member } } });
    let row;
    for (let i = 0; i < 100 && !row?.get('currentStepId'); i++) {
      await sleep(50);
      await bpm.registry.idle();
      row = await app.db.getRepository('bpmInstances').findOne({ filter: { builder: 'nocobase' } });
    }
    expect(row.get('currentStepId')).toBe(node.get('key'));

    const instances = (await as(manager, 'process_manager')).resource('bpmInstances');
    const detail = await instances.detail({ filterByTk: row.get('id') });
    expect(detail.status).toBe(200);
    expect(detail.body.data.actions).toEqual(['cancel']);
    expect(detail.body.data.diagram).toMatchObject({
      kind: 'workflow',
      nodes: [expect.objectContaining({ title: 'تأیید مدیر' })],
    });
    expect(detail.body.data.path.elements).toEqual([
      expect.objectContaining({ elementId: node.get('key'), state: 'active' }),
    ]);
    expect(detail.body.data.history.at(-1)).toMatchObject({
      kind: 'current',
      assignees: [expect.objectContaining({ nickname: 'علی رضایی' })],
    });

    // A workflow cannot be suspended or moved.
    expect((await instances.suspend({ filterByTk: row.get('id'), values: { reason: 'x' } })).status).toBe(400);
    const canceled = await instances.cancel({ filterByTk: row.get('id'), values: { reason: 'اشتباه ثبت شد' } });
    expect(canceled.status).toBe(200);
    expect(canceled.body.data.status).toBe('canceled');
    const execution = await app.db.getRepository('executions').findOne({ filterByTk: row.get('instanceId') });
    expect(execution.get('status')).toBe(-3);
    await bpm.registry.idle();
    expect((await app.db.getRepository('bpmInstances').findOne({ filterByTk: row.get('id') })).get('status')).toBe(
      'canceled',
    );
    expect(await rows('bpmEvents', { event: 'instance.cancel' })).toEqual([
      expect.objectContaining({
        status: 'ok',
        userId: manager.get('id'),
        detail: { builder: 'nocobase', reason: 'اشتباه ثبت شد' },
      }),
    ]);
    const after = await instances.detail({ filterByTk: row.get('id') });
    expect(after.body.data.history).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'cancel', reason: 'اشتباه ثبت شد' })]),
    );
  });
});
