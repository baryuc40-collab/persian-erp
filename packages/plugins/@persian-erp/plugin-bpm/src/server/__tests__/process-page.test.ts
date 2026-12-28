import { createMockServer, MockServer } from '@nocobase/test';
import { BpmEngine, BpmEngineError, ElementCount, ElementLate, InstanceState } from '../engine';
import PluginBpmServer from '../plugin';
import { hasLayout, stepsOf } from '../process-page';

// The page of one process (STORY-097): its diagram, versions and badges, and the open instances of a step, with a
// stand-in engine and a NocoBase workflow.

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const errorOf = (res) => res.body.errors?.[0]?.message as string;
const HOUR = 60 * 60 * 1000;

const MODEL = (layout: boolean) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" id="defs">
  <bpmn:process id="purchase_request" name="درخواست خرید"><bpmn:userTask id="approve" name="تأیید مدیر" /></bpmn:process>
  ${
    layout
      ? '<bpmndi:BPMNDiagram id="d"><bpmndi:BPMNPlane id="p" bpmnElement="purchase_request"><bpmndi:BPMNShape id="s" bpmnElement="approve" /></bpmndi:BPMNPlane></bpmndi:BPMNDiagram>'
      : ''
  }
</bpmn:definitions>`;

describe('bpm process page', () => {
  let app: MockServer;
  let bpm: PluginBpmServer;
  let counts: Record<string, ElementCount[]>;
  let late: Record<string, ElementLate[]>;
  let lateAsked: Date[];
  let down: boolean;
  let user;
  let manager;

  const root = async () => {
    const admin = await app.db.getRepository('users').findOne({ filter: { 'roles.name': 'root' } });
    return app.agent().login(admin, 'root');
  };
  const diagram = async (agent, params: Record<string, unknown>) => agent.resource('bpm').processDiagram(params);
  const instanceRow = (values: Record<string, unknown>) =>
    app.db.getRepository('bpmInstances').create({
      values: {
        builder: 'camunda',
        processKey: 'purchase_request',
        status: 'active',
        startedAt: new Date(Date.now() - 5 * HOUR),
        ...values,
      },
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
        'workflow-manual',
        PluginBpmServer,
      ],
      acl: true,
    });
    app.db.collection({ name: 'purchase_requests', createdBy: true, fields: [{ type: 'string', name: 'title' }] });
    await app.db.sync();
    bpm = app.pm.get(PluginBpmServer) as PluginBpmServer;

    down = false;
    // Version 2 is the newest; version 1 still has one instance at «approve».
    counts = {
      'def-2': [
        { elementId: 'approve', active: 3, incidents: 0 },
        { elementId: 'order', active: 0, incidents: 1 },
      ],
      'def-1': [{ elementId: 'approve', active: 1, incidents: 0 }],
    };
    // The open tasks past their due dates, as the engine counts them.
    late = { 'def-2': [{ elementId: 'approve', count: 2 }] };
    lateAsked = [];
    const up = <T>(value: T) => {
      if (down) throw new BpmEngineError('The BPMN engine cannot be reached: {{reason}}', { reason: 'ECONNREFUSED' });
      return value;
    };
    const engine: Partial<BpmEngine> = {
      listVersions: async (key) =>
        up(
          key === 'purchase_request'
            ? [
                { id: 'def-2', key, name: 'درخواست خرید', version: 2, deploymentId: '' },
                { id: 'def-1', key, name: 'درخواست خرید', version: 1, deploymentId: '' },
              ]
            : [],
        ),
      getModel: async (id) => up(MODEL(id === 'def-2')),
      elementCounts: async (id) => up(counts[id] || []),
      elementDurations: async (id) => up(id === 'def-2' ? [{ elementId: 'approve', count: 4, averageMs: 2 * HOUR }] : []),
      lateTasks: async (id, now) => {
        lateAsked.push(now);
        return up(late[id] || []);
      },
      getInstance: async () => null,
    };
    bpm.createEngine = () => engine as BpmEngine;
    await app.db.getRepository('bpmSettings').create({ values: { id: 1, engine: 'camunda8', url: 'http://camunda:8080' } });

    user = await app.db.getRepository('users').create({ values: { nickname: 'درخواست‌دهنده', roles: ['member'] } });
    manager = await app.db.getRepository('users').create({ values: { nickname: 'مدیر', roles: ['member'] } });
  });

  afterEach(async () => {
    delete process.env.BPM_WORKER;
    await app.destroy();
  });

  it('tells a model with a diagram from one without, and the steps of a parallel instance', () => {
    expect(hasLayout(MODEL(true))).toBe(true);
    expect(hasLayout(MODEL(false))).toBe(false);
    expect(stepsOf('approve,check')).toEqual(['approve', 'check']);
    expect(stepsOf(null)).toEqual([]);
  });

  it('shows the counts of the engine at each step of the current version, with the late ones', async () => {
    const process = await app.db
      .getRepository('bpmProcesses')
      .create({ values: { builder: 'camunda', key: 'purchase_request', title: 'درخواست خرید' } });
    const processId = process.get('id');
    // A row past its deadline at «approve» and «check» at once: the engine says which of its tasks is late, so the
    // rows of bpmInstances do not count while it answers.
    await instanceRow({
      processId,
      version: 2,
      instanceId: '2',
      currentStepId: 'approve,check',
      dueAt: new Date(Date.now() - HOUR),
    });

    const agent = await root();
    const before = Date.now();
    const res = await diagram(agent, { processId });
    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data).toMatchObject({
      process: { id: processId, title: 'درخواست خرید', builder: 'camunda', key: 'purchase_request' },
      versions: [
        { version: 2, id: 'def-2', current: true },
        { version: 1, id: 'def-1', current: false },
      ],
      version: 2,
      bpmn: { hasLayout: true },
      nodes: null,
      engineError: null,
    });
    expect(data.bpmn.xml).toContain('purchase_request');
    expect(data.steps).toEqual({
      approve: { active: 3, late: 2, incidents: 0, averageMs: 2 * HOUR },
      order: { active: 0, late: 0, incidents: 1, averageMs: null },
    });
    expect(data.names).toEqual({});
    // Late is as of the request.
    expect(lateAsked).toHaveLength(1);
    expect(lateAsked[0].getTime()).toBeGreaterThanOrEqual(before);

    // Another version: its own model and numbers. This one has no diagram.
    const first = (await diagram(agent, { processId, version: 1 })).body.data;
    expect(first).toMatchObject({ version: 1, bpmn: { hasLayout: false } });
    expect(first.steps).toEqual({ approve: { active: 1, late: 0, incidents: 0, averageMs: null } });

    const missing = await diagram(agent, { processId, version: 7 });
    expect(missing.status).toBe(404);
    expect(errorOf(missing)).toBe('There is no version 7 of this process');
    expect((await diagram(agent, { processId: 999 })).status).toBe(404);
  });

  it('shows the last numbers of bpmInstances with the reason when the engine does not answer', async () => {
    const process = await app.db
      .getRepository('bpmProcesses')
      .create({ values: { builder: 'camunda', key: 'purchase_request' } });
    const processId = process.get('id');
    await instanceRow({
      processId,
      version: 2,
      instanceId: '1',
      currentStep: 'تأیید مدیر',
      currentStepId: 'approve',
      dueAt: new Date(Date.now() - HOUR),
    });
    await instanceRow({
      processId,
      version: 2,
      instanceId: '2',
      currentStep: 'ثبت سفارش',
      currentStepId: 'order',
      status: 'incident',
    });
    await instanceRow({
      processId,
      version: 2,
      instanceId: '3',
      currentStep: 'تأیید مدیر، بررسی بودجه',
      currentStepId: 'approve,check',
    });
    await instanceRow({ processId, version: 2, instanceId: '4', currentStepId: 'approve', status: 'completed' });
    await instanceRow({ processId, version: 1, instanceId: '5', currentStepId: 'approve' });
    down = true;
    const res = await diagram(await root(), { processId });
    const data = res.body.data;
    expect(data).toMatchObject({
      versions: [
        { version: 2, current: true },
        { version: 1, current: false },
      ],
      version: 2,
      bpmn: null,
      engineError: 'The BPMN engine cannot be reached: ECONNREFUSED',
    });
    expect(data.steps).toEqual({
      approve: { active: 2, late: 1, incidents: 0, averageMs: null },
      order: { active: 0, late: 0, incidents: 1, averageMs: null },
      check: { active: 1, late: 0, incidents: 0, averageMs: null },
    });
    // No model to read the names from: those of the rows.
    expect(data.names).toEqual({ approve: 'تأیید مدیر', order: 'ثبت سفارش', check: 'بررسی بودجه' });

    // The failed read is in the log, under the correlation ID of the answer (STORY-093).
    const correlationId = res.headers['x-correlation-id'];
    expect(correlationId).toBeTruthy();
    const logged = await app.db.getRepository('bpmEvents').findOne({ filter: { event: 'process.versions' } });
    expect(logged.toJSON()).toMatchObject({
      correlationId,
      processKey: 'purchase_request',
      status: 'error',
    });
  });

  it('lists the open instances of one step, with whom they wait for and for how long', async () => {
    const process = await app.db
      .getRepository('bpmProcesses')
      .create({ values: { builder: 'camunda', key: 'purchase_request' } });
    const processId = process.get('id');
    const stepStartedAt = new Date(Date.now() - 3 * HOUR);
    await app.db.getRepository('roles').create({ values: { name: 'purchase_manager', title: 'مدیر خرید' } });
    await instanceRow({
      processId,
      version: 2,
      instanceId: '1',
      businessKey: 'purchase_requests:1',
      currentStep: 'تأیید مدیر',
      currentStepId: 'approve',
      requesterId: user.get('id'),
      assigneeId: manager.get('id'),
      stepStartedAt,
      dueAt: new Date(Date.now() - HOUR),
    });
    await instanceRow({
      processId,
      version: 2,
      instanceId: '2',
      currentStepId: 'approve,check',
      candidateGroups: ['purchase_manager', 'gone'],
    });
    // «approve» is not «approveFinance».
    await instanceRow({ processId, version: 2, instanceId: '3', currentStepId: 'approveFinance' });
    await instanceRow({ processId, version: 2, instanceId: '4', currentStepId: 'approve', status: 'canceled' });
    await instanceRow({ processId, version: 1, instanceId: '5', currentStepId: 'approve' });
    const agent = await root();
    const list = async (params: Record<string, unknown>) =>
      (await agent.resource('bpm').processInstances({ processId, version: 2, ...params })).body.data;

    const approve = await list({ step: 'approve' });
    expect(approve.total).toBe(2);
    expect(approve.items.map((row) => row.instanceId).sort()).toEqual(['1', '2']);
    const first = approve.items.find((row) => row.instanceId === '1');
    expect(first).toMatchObject({
      businessKey: 'purchase_requests:1',
      requester: { id: user.get('id'), nickname: 'درخواست‌دهنده' },
      assignee: { id: manager.get('id'), nickname: 'مدیر' },
      currentStep: 'تأیید مدیر',
      status: 'active',
      late: true,
    });
    expect(first.waitingMs).toBeGreaterThanOrEqual(3 * HOUR - 1000);
    expect(first.waitingMs).toBeLessThan(3 * HOUR + 60 * 1000);
    // No one took the second yet: the roles that may, with their titles.
    expect(approve.items.find((row) => row.instanceId === '2')).toMatchObject({
      assignee: null,
      candidateGroups: [
        { name: 'purchase_manager', title: 'مدیر خرید' },
        { name: 'gone', title: null },
      ],
      waitingMs: null,
      late: false,
    });
    expect((await list({ step: 'check' })).items.map((row) => row.instanceId)).toEqual(['2']);
    expect((await list({})).total).toBe(3);
    const paged = await list({ pageSize: 2, page: 2 });
    expect(paged).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect(paged.items).toHaveLength(1);
  });

  it('shows the pending jobs of a NocoBase workflow at its nodes', async () => {
    const workflow = await app.db.getRepository('workflows').create({
      values: {
        title: 'درخواست خرید',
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
        config: { assignees: [manager.get('id')], forms: {}, mode: 0 },
      },
    });
    const process = await app.db
      .getRepository('bpmProcesses')
      .create({ values: { builder: 'nocobase', key: workflow.get('key') } });
    await sleep(300);
    for (const title of ['لپ‌تاپ', 'میز']) {
      await app.db
        .getRepository('purchase_requests')
        .create({ values: { title }, context: { state: { currentUser: user } } });
    }
    await sleep(800);
    await bpm.registry.idle();

    const agent = await root();
    const data = (await diagram(agent, { processId: process.get('id') })).body.data;
    expect(data).toMatchObject({
      process: { builder: 'nocobase', title: 'درخواست خرید' },
      versions: [{ version: 1, id: String(workflow.get('id')), current: true }],
      version: 1,
      bpmn: null,
      engineError: null,
    });
    expect(data.nodes).toEqual([
      {
        id: String(node.get('id')),
        key: node.get('key'),
        title: 'تأیید مدیر',
        type: 'manual',
        upstreamId: null,
        branchIndex: null,
      },
    ]);
    expect(data.steps[node.get('key')]).toMatchObject({ active: 2, late: 0, incidents: 0 });

    // The list under it: the rows of bpmInstances, waiting since the job was made.
    const list = (
      await agent.resource('bpm').processInstances({ processId: process.get('id'), version: 1, step: node.get('key') })
    ).body.data;
    expect(list.total).toBe(2);
    for (const row of list.items) {
      expect(row).toMatchObject({ requester: { id: user.get('id') }, assignee: { id: manager.get('id') } });
      expect(row.waitingSince).toBeTruthy();
    }
  });

  it('keeps since when an engine instance waits at its step', async () => {
    const process = await app.db
      .getRepository('bpmProcesses')
      .create({ values: { builder: 'camunda', key: 'purchase_request' } });
    const base: InstanceState = {
      instanceId: 'pi-1',
      processKey: 'purchase_request',
      version: 2,
      businessKey: 'purchase_requests:1',
      status: 'active',
      startedAt: '2026-10-27T08:00:00.000Z',
      endedAt: null,
      steps: [{ id: 'approve', name: 'تأیید مدیر' }],
      tasks: [
        {
          id: 't-1',
          name: 'تأیید مدیر',
          taskKey: 'approve',
          assignee: null,
          candidateGroups: [],
          created: '2026-10-27T08:05:00.000Z',
          dueAt: null,
        },
      ],
    };
    let state = base;
    bpm.createEngine = () => (({ getInstance: async () => state } as Partial<BpmEngine>) as BpmEngine);
    const since = async () =>
      (await app.db.getRepository('bpmInstances').findOne({ filter: { instanceId: 'pi-1' } }))
        .get('stepStartedAt');
    await bpm.registry.refreshEngineInstance('pi-1');
    expect(new Date(await since()).toISOString()).toBe('2026-10-27T08:05:00.000Z');
    expect(process.get('id')).toBeTruthy();

    // An engine that says when the step started (Camunda 8): that time, before the task was made.
    state = { ...base, steps: [{ id: 'approve', name: 'تأیید مدیر', startedAt: '2026-10-27T08:01:00.000Z' }] };
    await bpm.registry.refreshEngineInstance('pi-1');
    expect(new Date(await since()).toISOString()).toBe('2026-10-27T08:01:00.000Z');

    // A service task: no user task, so the time it was first seen there; the same step later keeps it.
    state = { ...base, steps: [{ id: 'order', name: 'ثبت سفارش' }], tasks: [] };
    const before = Date.now();
    await bpm.registry.refreshEngineInstance('pi-1');
    const seen = new Date(await since()).getTime();
    expect(seen).toBeGreaterThanOrEqual(before - 1000);
    await sleep(20);
    await bpm.registry.refreshEngineInstance('pi-1');
    expect(new Date(await since()).getTime()).toBe(seen);

    state = { ...base, status: 'completed', steps: [], tasks: [], endedAt: '2026-10-28T08:00:00.000Z' };
    await bpm.registry.refreshEngineInstance('pi-1');
    expect(await since()).toBeNull();
  });

  it('is for the roles with the permission of the process engine', async () => {
    const process = await app.db
      .getRepository('bpmProcesses')
      .create({ values: { builder: 'camunda', key: 'purchase_request' } });
    const member = await app.agent().login(user, 'member');
    expect((await diagram(member, { processId: process.get('id') })).status).toBe(403);
    expect(
      (await member.resource('bpm').processInstances({ processId: process.get('id'), version: 2 })).status,
    ).toBe(403);
    const none = await diagram(await root(), {});
    expect(none.status).toBe(400);
    expect(errorOf(none)).toBe('Choose the process');
  });
});
