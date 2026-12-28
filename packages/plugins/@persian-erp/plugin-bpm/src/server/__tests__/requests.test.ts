import { createMockServer, MockServer } from '@nocobase/test';
import { BpmEngine, BpmEngineError, InstanceState } from '../engine';
import PluginBpmServer from '../plugin';
import { withHistory } from '../registry';

// Processes in the menus of their users (STORY-100): the start permission, starting from a card with both builders,
// «My requests» with its stepper, the process status of a record and the wizard «Connect to a menu».

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const errorOf = (res) => res.body.errors?.[0]?.message as string;

describe('bpm requests', () => {
  let app: MockServer;
  let bpm: PluginBpmServer;
  let states: Map<string, InstanceState>;
  let starts: [string, string][];
  let requester;
  let stranger;
  let manager;

  const settle = async () => {
    await sleep(500);
    await bpm.registry.idle();
  };
  const as = (user, role: string) => app.agent().login(user, role);
  const root = async () => {
    const admin = await app.db.getRepository('users').findOne({ filter: { 'roles.name': 'root' } });
    return app.agent().login(admin, 'root');
  };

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
        'ui-schema-storage',
        'flow-engine',
        'client',
        'workflow',
        'workflow-manual',
        'workflow-action-trigger',
        PluginBpmServer,
      ],
      acl: true,
    });
    app.db.collection({
      name: 'purchase_requests',
      title: 'درخواست خرید',
      titleField: 'title',
      createdBy: true,
      fields: [
        { type: 'string', name: 'title', interface: 'input', uiSchema: { title: 'شرح کالا', required: true } },
        { type: 'bigInt', name: 'amount', interface: 'number', uiSchema: { title: 'مبلغ' } },
        { type: 'string', name: 'status', interface: 'select', uiSchema: { title: 'وضعیت', enum: [] } },
      ],
    });
    app.db.collection({
      name: 'leave_requests',
      createdBy: true,
      fields: [{ type: 'string', name: 'reason', interface: 'input', uiSchema: { title: 'دلیل' } }],
    });
    await app.db.sync();
    bpm = app.pm.get(PluginBpmServer) as PluginBpmServer;

    states = new Map();
    starts = [];
    const engine: Partial<BpmEngine> = {
      start: async (processKey, businessKey) => {
        const id = `pi-${starts.push([processKey, businessKey])}`;
        states.set(id, {
          instanceId: id,
          processKey,
          version: 1,
          businessKey,
          status: 'active',
          startedAt: new Date().toISOString(),
          endedAt: null,
          steps: [{ id: 'approve', name: 'تأیید مدیر' }],
          tasks: [
            {
              id: `t-${id}`,
              name: 'تأیید مدیر',
              taskKey: 'approve',
              assignee: null,
              candidateGroups: ['purchase_manager'],
              created: '2026-12-27T08:00:00.000Z',
              dueAt: '2026-12-29T08:00:00.000Z',
            },
          ],
        });
        return { instanceId: id, created: true };
      },
      getInstance: async (id) => states.get(id) ?? null,
      changedInstances: async () => [],
      activeInstances: async () => [],
    };
    bpm.createEngine = () => engine as BpmEngine;
    await app.db
      .getRepository('bpmSettings')
      .create({ values: { id: 1, engine: 'camunda8', url: 'http://camunda:8080' } });

    const roles = app.db.getRepository('roles');
    await roles.create({ values: { name: 'purchase_requester', title: 'درخواست‌دهنده‌ی خرید' } });
    await roles.create({ values: { name: 'purchase_manager', title: 'مدیر خرید' } });
    requester = await app.db
      .getRepository('users')
      .create({ values: { nickname: 'کارمند', roles: ['member', 'purchase_requester'] } });
    stranger = await app.db.getRepository('users').create({ values: { nickname: 'مهمان', roles: ['member'] } });
    manager = await app.db
      .getRepository('users')
      .create({ values: { nickname: 'مدیر', roles: ['member', 'purchase_manager'] } });
  });

  afterEach(async () => {
    delete process.env.BPM_WORKER;
    await app.destroy();
  });

  const camundaProcess = () =>
    app.db.getRepository('bpmProcesses').create({
      values: {
        builder: 'camunda',
        key: 'purchase_request',
        title: 'درخواست خرید',
        description: 'خرید کالا و خدمات',
        category: 'خرید',
        collection: 'purchase_requests',
        startRoles: ['purchase_requester'],
      },
    });

  // A NocoBase workflow on the «after action» event of leave requests, with the manager's approval.
  const workflowProcess = async () => {
    const workflow = await app.db.getRepository('workflows').create({
      values: {
        title: 'مرخصی',
        enabled: true,
        type: 'action',
        config: { collection: 'leave_requests' },
      },
    });
    const manual = await app.db.getRepository('flow_nodes').create({
      values: {
        workflowId: workflow.get('id'),
        type: 'manual',
        title: 'تأیید مدیر',
        config: { assignees: [manager.get('id')], forms: {}, mode: 0 },
      },
    });
    await app.db.getRepository('flow_nodes').create({
      values: {
        workflowId: workflow.get('id'),
        type: 'manual',
        title: 'تأیید منابع انسانی',
        upstreamId: manual.get('id'),
        config: { assignees: [manager.get('id')], forms: {}, mode: 0 },
      },
    });
    await manual.update({
      downstreamId: (await app.db.getRepository('flow_nodes').findOne({ filter: { title: 'تأیید منابع انسانی' } })).get(
        'id',
      ),
    });
    const process = await app.db.getRepository('bpmProcesses').create({
      values: { builder: 'nocobase', key: workflow.get('key'), title: 'مرخصی', startRoles: ['member'] },
    });
    return { workflow, process };
  };

  it('shows the cards of the processes the user may start, with the fields of their forms', async () => {
    const process = await camundaProcess();
    const { process: leave } = await workflowProcess();
    const cards = (await (await as(requester, 'purchase_requester')).resource('bpmRequests').catalog()).body.data;
    expect(cards.map((card) => card.id)).toEqual([process.get('id')]);
    expect(cards[0]).toMatchObject({
      title: 'درخواست خرید',
      description: 'خرید کالا و خدمات',
      builder: 'camunda',
      collection: 'purchase_requests',
      collectionTitle: 'درخواست خرید',
    });
    expect(cards[0].fields.map((field) => [field.name, field.title, field.required])).toEqual([
      ['title', 'شرح کالا', true],
      ['amount', 'مبلغ', false],
      ['status', 'وضعیت', false],
    ]);
    // The workflow's own collection when the process names none.
    const member = (await (await as(stranger, 'member')).resource('bpmRequests').catalog()).body.data;
    expect(member).toEqual([expect.objectContaining({ id: leave.get('id'), collection: 'leave_requests' })]);
  });

  it('refuses a start by a user whose roles may not start the process, and makes nothing', async () => {
    const process = await camundaProcess();
    const res = await (await as(stranger, 'member'))
      .resource('bpmRequests')
      .start({ filterByTk: process.get('id'), values: { title: 'لپ‌تاپ' } });
    expect(res.status).toBe(403);
    expect(errorOf(res)).toBe('You may not start this process');
    expect(await app.db.getRepository('purchase_requests').count()).toBe(0);
    expect(starts).toEqual([]);
    const missing = await (await as(stranger, 'member')).resource('bpmRequests').start({ filterByTk: 999 });
    expect(missing.status).toBe(404);
  });

  it('starts a BPMN process from its card with the business key of the new record', async () => {
    const process = await camundaProcess();
    const res = await (await as(requester, 'purchase_requester'))
      .resource('bpmRequests')
      .start({ filterByTk: process.get('id'), values: { title: 'لپ‌تاپ', amount: 45000000, createdById: 1 } });
    expect(res.status).toBe(200);
    const [record] = await app.db.getRepository('purchase_requests').find();
    expect(record.toJSON()).toMatchObject({ title: 'لپ‌تاپ', amount: 45000000, createdById: requester.get('id') });
    const businessKey = `purchase_requests:${record.get('id')}`;
    expect(res.body.data).toMatchObject({ builder: 'camunda', businessKey, instanceId: 'pi-1', queued: false });
    expect(starts).toEqual([['purchase_request', businessKey]]);
    const row = await app.db.getRepository('bpmInstances').findOne({ filter: { instanceId: 'pi-1' } });
    expect(row.toJSON()).toMatchObject({ requesterId: requester.get('id'), businessKey, status: 'active' });

    // The engine's searches find where it waits; «My requests» shows it with the role that has the task.
    await bpm.registry.refresh('camunda', 'pi-1');
    const mine = (await (await as(requester, 'purchase_requester')).resource('bpmRequests').mine()).body.data;
    expect(mine).toEqual([
      expect.objectContaining({
        processTitle: 'درخواست خرید',
        status: 'active',
        currentStep: 'تأیید مدیر',
        candidateGroups: ['مدیر خرید'],
        withMe: false,
        waitingSince: '2026-12-27T08:00:00.000Z',
        dueAt: '2026-12-29T08:00:00.000Z',
        record: expect.objectContaining({ collection: 'purchase_requests', title: 'لپ‌تاپ' }),
        steps: [expect.objectContaining({ id: 'approve', name: 'تأیید مدیر', state: 'current' })],
      }),
    ]);
  });

  it('waits in the outbox when the engine is away, and keeps the record', async () => {
    const process = await camundaProcess();
    bpm.createEngine = () =>
      (({
        start: async () => {
          throw new BpmEngineError('The BPMN engine did not answer');
        },
      } as unknown) as BpmEngine);
    const res = await (await as(requester, 'purchase_requester'))
      .resource('bpmRequests')
      .start({ filterByTk: process.get('id'), values: { title: 'میز' } });
    expect(res.status).toBe(200);
    expect(await app.db.getRepository('purchase_requests').count()).toBe(1);
    expect(res.body.data).toMatchObject({ queued: true, instanceId: null });
    const [row] = await app.db.getRepository('bpmOutbox').find();
    expect(row.toJSON()).toMatchObject({ kind: 'start', status: 'pending', userId: requester.get('id') });
  });

  it('runs a NocoBase workflow with the event of the action, and shows its steps in «My requests»', async () => {
    const { workflow, process } = await workflowProcess();
    const agent = await as(stranger, 'member');
    const res = await agent.resource('bpmRequests').start({ filterByTk: process.get('id'), values: { reason: 'سفر' } });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ builder: 'nocobase', triggered: true });
    await settle();
    const [execution] = await app.db.getRepository('executions').find({ filter: { workflowId: workflow.get('id') } });
    expect(execution.get('context')).toMatchObject({ data: { reason: 'سفر' }, user: { id: stranger.get('id') } });

    const mine = (await agent.resource('bpmRequests').mine()).body.data;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      builder: 'nocobase',
      currentStep: 'تأیید مدیر',
      assignee: { id: manager.get('id'), nickname: 'مدیر' },
      withMe: false,
      diagramUrl: `/admin/workflow/workflows/${workflow.get('id')}`,
    });
    expect(mine[0].waitingSince).toEqual(expect.any(String));
    expect(mine[0].steps.map((step) => [step.name, step.state])).toEqual([
      ['تأیید مدیر', 'current'],
      ['تأیید منابع انسانی', 'next'],
    ]);
  });

  it('puts a request that waits for the requester at the top of «My requests»', async () => {
    const process = await camundaProcess();
    const agent = await as(requester, 'purchase_requester');
    for (const title of ['اول', 'دوم']) {
      await agent.resource('bpmRequests').start({ filterByTk: process.get('id'), values: { title } });
    }
    await bpm.registry.refresh('camunda', 'pi-1');
    // The first one is sent back to the requester to fix.
    const first = states.get('pi-1');
    states.set('pi-1', {
      ...first,
      steps: [{ id: 'fix', name: 'اصلاح درخواست' }],
      tasks: [
        {
          ...first.tasks[0],
          id: 't-fix',
          name: 'اصلاح درخواست',
          taskKey: 'fix',
          assignee: String(requester.get('id')),
          candidateGroups: [],
        },
      ],
    });
    await bpm.registry.refresh('camunda', 'pi-1');
    await bpm.registry.refresh('camunda', 'pi-2');
    const mine = (await agent.resource('bpmRequests').mine()).body.data;
    expect(mine.map((view) => [view.record.title, view.withMe])).toEqual([
      ['اول', true],
      ['دوم', false],
    ]);
    expect(mine[0].steps.map((step) => [step.id, step.state])).toEqual([
      ['approve', 'done'],
      ['fix', 'current'],
    ]);
    expect(mine[0].assignee).toMatchObject({ id: requester.get('id') });
  });

  it('shows the process status of a record to who may see it', async () => {
    const process = await camundaProcess();
    await (await as(requester, 'purchase_requester'))
      .resource('bpmRequests')
      .start({ filterByTk: process.get('id'), values: { title: 'لپ‌تاپ' } });
    const [record] = await app.db.getRepository('purchase_requests').find();
    const params = { collection: 'purchase_requests', recordId: record.get('id') };
    const own = (await (await as(requester, 'purchase_requester')).resource('bpmRequests').status(params)).body.data;
    expect(own).toHaveLength(1);
    const other = (await (await as(stranger, 'member')).resource('bpmRequests').status(params)).body.data;
    expect(other).toEqual([]);
    const admin = (await (await root()).resource('bpmRequests').status(params)).body.data;
    expect(admin).toHaveLength(1);
    const bad = await (await as(stranger, 'member')).resource('bpmRequests').status({});
    expect(bad.status).toBe(400);
  });

  it('connects a process to a menu with three pages that show only this process', async () => {
    const process = await camundaProcess();
    const agent = await root();
    const res = await agent.resource('bpm').connectMenu({
      values: { processId: process.get('id'), menu: 'خرید', inboxRoles: ['purchase_manager', 'nothing'] },
    });
    expect(res.status).toBe(200);
    expect(res.body.data.pages.map((page) => [page.key, page.title, page.result])).toEqual([
      ['new', 'New request', 'made'],
      ['mine', 'My requests', 'made'],
      ['inbox', 'خرید inbox', 'made'],
    ]);
    const routes = app.db.getRepository('desktopRoutes');
    const group = await routes.findOne({ filter: { type: 'group', title: 'خرید' } });
    const pages = await routes.find({ filter: { parentId: group.get('id') }, sort: ['id'] });
    expect(pages.map((page) => page.get('type'))).toEqual(['flowPage', 'flowPage', 'flowPage']);

    const models = app.db.getRepository('flowModels') as any;
    const blocks = [];
    for (const page of pages) {
      const [tab] = await routes.find({ filter: { parentId: page.get('id') } });
      const grid = await models.findModelByParentId(tab.get('schemaUid'), { subKey: 'grid', includeAsyncNode: true });
      blocks.push([grid.subModels.items[0].use, grid.subModels.items[0].props]);
    }
    expect(blocks).toEqual([
      ['BpmStartBlockModel', { processId: process.get('id') }],
      ['BpmMyRequestsBlockModel', { processId: process.get('id') }],
      ['BpmTaskInboxBlockModel', { processKey: 'purchase_request', builder: 'camunda' }],
    ]);

    // The requesters see the menu with the new and mine pages, the manager with the inbox.
    const seen = async (role: string) =>
      (await app.db.getRepository('roles.desktopRoutes', role).find())
        // Each page's hidden tab comes with it.
        .filter((route) => !route.get('hidden'))
        .map((route) => route.get('title'))
        .sort();
    expect(await seen('purchase_requester')).toEqual(['My requests', 'New request', 'خرید'].sort());
    expect(await seen('purchase_manager')).toEqual(['خرید', 'خرید inbox'].sort());

    // Again: the pages of this process are kept, not made twice.
    const again = await agent.resource('bpm').connectMenu({ values: { processId: process.get('id'), menu: 'خرید' } });
    expect(again.body.data.pages.map((page) => page.result)).toEqual(['kept', 'kept', 'kept']);
    expect(await routes.count({ filter: { parentId: group.get('id') } })).toBe(3);

    // The wizard is for the process managers only.
    const refused = await (await as(requester, 'purchase_requester'))
      .resource('bpm')
      .connectMenu({ values: { processId: process.get('id'), menu: 'خرید' } });
    expect(refused.status).toBe(403);
  });

  it('keeps the steps an instance went through', () => {
    const now = new Date('2026-12-27T10:00:00.000Z');
    const row = (values: Record<string, unknown>) => ({ get: (name: string) => values[name], toJSON: () => values });
    const first = withHistory(null, { status: 'active', currentStepId: 'a', currentStep: 'الف' }, now);
    expect(first.history).toEqual([{ id: 'a', name: 'الف', startedAt: now.toISOString(), endedAt: null }]);
    expect(first.stepStartedAt).toBe(now.toISOString());
    const later = new Date('2026-12-27T11:00:00.000Z');
    const second = withHistory(row(first), { status: 'active', currentStepId: 'b', currentStep: 'ب' }, later);
    expect(second.history).toEqual([
      { id: 'a', name: 'الف', startedAt: now.toISOString(), endedAt: later.toISOString() },
      { id: 'b', name: 'ب', startedAt: later.toISOString(), endedAt: null },
    ]);
    const same = withHistory(row(second), { status: 'active', currentStepId: 'b', currentStep: 'ب' }, now);
    expect(same.history).toEqual(second.history);
    const done = withHistory(
      row(second),
      { status: 'completed', currentStepId: null, endedAt: '2026-12-27T12:00:00.000Z' },
      now,
    );
    expect((done.history as any[])[1].endedAt).toBe('2026-12-27T12:00:00.000Z');
    expect(done.stepStartedAt).toBeNull();
  });
});
