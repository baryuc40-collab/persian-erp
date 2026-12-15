import { createMockServer, MockServer } from '@nocobase/test';
import { addWorkingTime, parseDuration } from '../calendar';
import { BpmEngine, InstanceState } from '../engine';
import PluginBpmServer from '../plugin';

// The working calendars, the holidays and the deadlines of STORY-102, with a NocoBase workflow and a stand-in engine.

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const errorOf = (res) => res.body.errors?.[0]?.message as string;

// A task made on Wednesday 16 December 2026 at 10:00 in Tehran, which the model gives two calendar days: Friday.
// Thursday and Friday are not working days, so two working days later is Sunday at 10:00.
const CREATED = '2026-12-16T06:30:00.000Z';
const ENGINE_DUE = '2026-12-18T06:30:00.000Z';
const SUNDAY = '2026-12-20T06:30:00.000Z';
// With Saturday 19 December a holiday, the second working day is Monday.
const MONDAY = '2026-12-21T06:30:00.000Z';
const STOCK_DUE = '2026-12-23T06:30:00.000Z';

const engineState = (instanceId: string, more: Partial<InstanceState> = {}): InstanceState => ({
  instanceId,
  processKey: 'purchase_request',
  version: 1,
  businessKey: 'purchase_requests:1',
  status: 'active',
  startedAt: CREATED,
  endedAt: null,
  steps: [
    { id: 'approve', name: 'تأیید مدیر' },
    { id: 'stock', name: 'بررسی انبار' },
  ],
  tasks: [
    {
      id: 't-1',
      name: 'تأیید مدیر',
      taskKey: 'approve',
      assignee: null,
      candidateGroups: ['purchase_manager'],
      created: CREATED,
      dueAt: ENGINE_DUE,
    },
    {
      id: 't-2',
      name: 'بررسی انبار',
      taskKey: 'stock',
      assignee: null,
      candidateGroups: ['storekeeper'],
      created: CREATED,
      dueAt: STOCK_DUE,
    },
  ],
  ...more,
});

describe('bpm working calendars and deadlines', () => {
  let app: MockServer;
  let bpm: PluginBpmServer;
  let states: Map<string, InstanceState>;
  let written: { id: string; dueAt: string | null }[];
  let failing: boolean;
  let user;
  let manager;

  const root = async () => {
    const admin = await app.db.getRepository('users').findOne({ filter: { 'roles.name': 'root' } });
    return app.agent().login(admin, 'root');
  };
  const rows = async (collection: string, filter = {}) =>
    (await app.db.getRepository(collection).find({ filter, sort: ['id'] })).map((row) => row.toJSON());
  // A change of the calendars counts once the open instances are read again, a moment after it is saved.
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 100 && !done(); i++) await sleep(50);
    await bpm.registry.idle();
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
        'workflow',
        'workflow-manual',
        PluginBpmServer,
      ],
      acl: true,
    });
    app.db.collection({
      name: 'purchase_requests',
      createdBy: true,
      fields: [{ type: 'string', name: 'title' }],
    });
    await app.db.sync();
    bpm = app.pm.get(PluginBpmServer) as PluginBpmServer;
    bpm.deadlines.recountDelay = 0;

    states = new Map();
    written = [];
    failing = false;
    const engine: Partial<BpmEngine> = {
      // A copy, as each read of the engine gives.
      getInstance: async (id) => (states.has(id) ? structuredClone(states.get(id)) : null),
      changedInstances: async () => [],
      activeInstances: async (keys) =>
        [...states.values()]
          .filter((s) => keys.includes(s.processKey) && s.status === 'active')
          .map((s) => s.instanceId),
      setTaskDueDate: async (id, dueAt) => {
        if (failing) throw new Error('The engine is down');
        written.push({ id, dueAt });
        for (const state of states.values()) {
          for (const task of state.tasks) if (task.id === id) task.dueAt = dueAt;
        }
      },
    };
    bpm.createEngine = () => engine as BpmEngine;
    await app.db
      .getRepository('bpmSettings')
      .create({ values: { id: 1, engine: 'camunda8', url: 'http://camunda:8080' } });

    user = await app.db.getRepository('users').create({ values: { nickname: 'درخواست‌دهنده', roles: ['member'] } });
    manager = await app.db.getRepository('users').create({ values: { nickname: 'مدیر', roles: ['member'] } });
  });

  afterEach(async () => {
    delete process.env.BPM_WORKER;
    await app.destroy();
  });

  it('makes the default working calendar on the first start, and keeps one calendar the default', async () => {
    const [first] = await rows('bpmCalendars');
    expect(first).toMatchObject({
      isDefault: true,
      timeZone: 'Asia/Tehran',
      workingDays: [6, 0, 1, 2, 3],
      workStart: '08:00',
      workEnd: '16:00',
    });
    expect(first.title).toBeTruthy();
    // The next start makes none.
    await bpm.deadlines.ensureDefault();
    expect(await rows('bpmCalendars')).toHaveLength(1);
    expect((await bpm.deadlines.calendar()).timeZone).toBe('Asia/Tehran');

    const agent = await root();
    const res = await agent.resource('bpmCalendars').create({
      values: {
        title: 'شعبه‌ی برلین',
        isDefault: true,
        timeZone: 'Europe/Berlin',
        workingDays: [5, 1, 2, 3, 4, 4],
        workStart: '9:00',
        workEnd: '17:00',
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ workingDays: [1, 2, 3, 4, 5], workStart: '09:00', workEnd: '17:00' });
    expect((await rows('bpmCalendars')).map((row) => [row.title, row.isDefault])).toEqual([
      [first.title, false],
      ['شعبه‌ی برلین', true],
    ]);
    // A change of the calendars is read at once, not after the cache's minute.
    expect((await bpm.deadlines.calendar()).timeZone).toBe('Europe/Berlin');
    expect((await bpm.deadlines.calendar(first.id)).timeZone).toBe('Asia/Tehran');

    // An install in Persian names it in Persian, though no request has loaded the language yet. An install loads the
    // plugin by its package, which is where NocoBase finds its texts; this test adds it as a class, without one.
    bpm.options.packageName = '@persian-erp/plugin-bpm';
    const settings = await app.db.getRepository('systemSettings').findOne();
    await settings.update({ appLang: 'fa-IR', enabledLanguages: ['fa-IR'] });
    await app.db.getRepository('bpmCalendars').destroy({ filter: { id: { $gt: 0 } } });
    await bpm.deadlines.ensureDefault();
    expect((await rows('bpmCalendars')).map((row) => [row.title, row.isDefault])).toEqual([['تقویم کاری', true]]);
  });

  it('checks the working week of a calendar and the dates of the holidays', async () => {
    const agent = await root();
    const [calendar] = await rows('bpmCalendars');
    const cases: [Record<string, unknown>, string][] = [
      [{ timeZone: 'Mars/Olympus' }, 'There is no time zone Mars/Olympus'],
      [{ workingDays: [] }, 'Choose at least one working day'],
      [{ workingDays: [1, 7] }, 'Choose at least one working day'],
      [{ workStart: '8' }, 'The working hours must be times such as 08:00'],
      [{ workEnd: '25:00' }, 'The working hours must be times such as 08:00'],
      // An update keeps what it leaves out: a start checked against the end already saved.
      [{ workStart: '16:00' }, 'The working day must end after it starts'],
    ];
    for (const [values, message] of cases) {
      const res = await agent.resource('bpmCalendars').update({ filterByTk: calendar.id, values });
      expect(res.status).toBe(400);
      expect(errorOf(res)).toBe(message);
    }
    const res = await agent
      .resource('bpmCalendars')
      .update({ filterByTk: calendar.id, values: { workStart: '7:30', workingDays: [3, 6, 0, 0, 1, 2] } });
    expect(res.status).toBe(200);
    expect((await rows('bpmCalendars'))[0]).toMatchObject({
      workStart: '07:30',
      workEnd: '16:00',
      workingDays: [0, 1, 2, 3, 6],
    });

    const holidays = agent.resource('bpmHolidays');
    for (const values of [{}, { date: '1405/10/01' }, { date: '2026-02-30' }]) {
      const wrong = await holidays.create({ values });
      expect(wrong.status).toBe(400);
      expect(errorOf(wrong)).toBe('Enter the date of the holiday');
    }
    const holiday = await holidays.create({ values: { date: '2026-12-22', title: ' تعطیل آزمون ' } });
    expect(holiday.status).toBe(200);
    expect(holiday.body.data).toMatchObject({ date: '2026-12-22', title: 'تعطیل آزمون' });
    expect(errorOf(await holidays.create({ values: { date: '2026-12-22' } }))).toBe('This day is a holiday already');
    // The same day may be a holiday of one calendar only.
    const factory = await agent
      .resource('bpmCalendars')
      .create({ values: { title: 'کارخانه', workingDays: [6, 0, 1, 2, 3, 4] } });
    const own = await holidays.create({ values: { date: '2026-12-22', calendarId: factory.body.data.id } });
    expect(own.status).toBe(200);
    // An update that moves a holiday onto another one of its calendar is refused too.
    const next = await holidays.create({ values: { date: '2026-12-23' } });
    const moved = await holidays.update({ filterByTk: next.body.data.id, values: { date: '2026-12-22' } });
    expect(errorOf(moved)).toBe('This day is a holiday already');
    expect((await holidays.update({ filterByTk: next.body.data.id, values: { title: 'روز دوم' } })).status).toBe(200);

    // The holidays of every calendar count in each one, and a calendar's own only in it.
    const holidaysOf = async (id?: unknown) => [...(await bpm.deadlines.calendar(id)).holidays].sort();
    expect(await holidaysOf()).toEqual(['2026-12-22', '2026-12-23']);
    expect(await holidaysOf(factory.body.data.id)).toEqual(['2026-12-22', '2026-12-23']);
    await holidays.destroy({ filterByTk: holiday.body.data.id });
    expect(await holidaysOf()).toEqual(['2026-12-23']);
    expect(await holidaysOf(factory.body.data.id)).toEqual(['2026-12-22', '2026-12-23']);
  });

  it('writes the deadline of a task to the engine in working days, and follows a new holiday', async () => {
    const agent = await root();
    const processes = agent.resource('bpmProcesses');
    const wrong: [unknown, string][] = [
      [['P2D'], 'The deadlines must be the steps with their durations'],
      ['P2D', 'The deadlines must be the steps with their durations'],
      [{ approve: 'P1W' }, 'The deadline of approve is not a duration such as P2D or PT4H'],
      [{ approve: '2 days' }, 'The deadline of approve is not a duration such as P2D or PT4H'],
    ];
    for (const [deadlines, message] of wrong) {
      const res = await processes.create({ values: { builder: 'camunda', key: 'purchase_request', deadlines } });
      expect(res.status).toBe(400);
      expect(errorOf(res)).toBe(message);
    }

    // Marked, the process's running instance is read: the step with a deadline has it in the engine, the other one
    // keeps the engine's.
    states.set('pi-1', engineState('pi-1'));
    const created = await processes.create({
      values: { builder: 'camunda', key: 'purchase_request', deadlines: { approve: ' p2d ', stock: '' } },
    });
    expect(created.status).toBe(200);
    expect(created.body.data.deadlines).toEqual({ approve: 'P2D' });
    await until(() => written.length > 0);
    expect(written).toEqual([{ id: 't-1', dueAt: SUNDAY }]);
    const instance = async () => (await rows('bpmInstances', { instanceId: 'pi-1' }))[0];
    expect(await instance()).toMatchObject({ status: 'active', dueAt: new Date(SUNDAY) });
    const logged = () => rows('bpmEvents', { event: 'task.deadline' });
    expect(await logged()).toEqual([
      expect.objectContaining({
        direction: 'out',
        status: 'ok',
        processKey: 'purchase_request',
        businessKey: 'purchase_requests:1',
        instanceId: 'pi-1',
        taskId: 't-1',
        detail: { task: 'approve', dueAt: SUNDAY, before: ENGINE_DUE },
      }),
    ]);
    // Read again, the engine has it already.
    await bpm.registry.refreshEngineInstance('pi-1');
    expect(written).toHaveLength(1);

    // A holiday on Saturday moves it to Monday at once, without a new deployment; taken back, to Sunday again.
    const holiday = await agent.resource('bpmHolidays').create({ values: { date: '2026-12-19', title: 'تعطیل' } });
    expect(holiday.status).toBe(200);
    await until(() => written.length > 1);
    expect(written.slice(1)).toEqual([{ id: 't-1', dueAt: MONDAY }]);
    expect(await instance()).toMatchObject({ dueAt: new Date(MONDAY) });
    expect((await agent.resource('bpmHolidays').destroy({ filterByTk: holiday.body.data.id })).status).toBe(200);
    await until(() => written.length > 2);
    expect(written.slice(2)).toEqual([{ id: 't-1', dueAt: SUNDAY }]);
    expect(await instance()).toMatchObject({ dueAt: new Date(SUNDAY) });

    // Changed in the engine while the engine cannot take it back: the row keeps the deadline, and the next read writes
    // it again.
    states.get('pi-1').tasks[0].dueAt = ENGINE_DUE;
    failing = true;
    await bpm.registry.refreshEngineInstance('pi-1');
    expect(written).toHaveLength(3);
    expect(await instance()).toMatchObject({ dueAt: new Date(SUNDAY) });
    expect((await logged()).pop()).toMatchObject({ status: 'error', taskId: 't-1', error: 'The engine is down' });
    failing = false;
    await bpm.registry.refreshEngineInstance('pi-1');
    expect(written.slice(3)).toEqual([{ id: 't-1', dueAt: SUNDAY }]);

    // Only the open instances of processes with deadlines are read again after a change of the calendars.
    await app.db
      .getRepository('bpmProcesses')
      .create({ values: { builder: 'camunda', key: 'leave_request', title: 'مرخصی' } });
    states.set('pi-2', engineState('pi-2', { processKey: 'leave_request', businessKey: 'leaves:1' }));
    await bpm.registry.refreshEngineInstance('pi-2');
    expect(await bpm.registry.recountDeadlines()).toBe(1);
    await bpm.registry.idle();
    expect(written).toHaveLength(4);
  });

  it('gives the row of a NocoBase workflow the deadline of the node it waits at', async () => {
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
    await app.db.getRepository('bpmProcesses').create({
      values: {
        builder: 'nocobase',
        key: workflow.get('key'),
        title: 'درخواست خرید',
        deadlines: { [node.get('key')]: 'PT4H' },
      },
    });
    await app.db
      .getRepository('purchase_requests')
      .create({ values: { title: 'لپ‌تاپ' }, context: { state: { currentUser: user } } });
    await sleep(500);
    await bpm.registry.idle();

    const job = await app.db.getRepository('jobs').findOne({ filter: { nodeId: node.get('id') } });
    const due = addWorkingTime(job.get('createdAt'), parseDuration('PT4H'), await bpm.deadlines.calendar());
    expect(due).toBeInstanceOf(Date);
    expect(await rows('bpmInstances')).toEqual([
      expect.objectContaining({ builder: 'nocobase', currentStepId: node.get('key'), dueAt: due }),
    ]);
  });
});
