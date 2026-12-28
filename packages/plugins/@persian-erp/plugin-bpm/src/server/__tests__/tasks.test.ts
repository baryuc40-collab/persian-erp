import http from 'http';
import { AddressInfo } from 'net';
import { createMockServer, MockServer } from '@nocobase/test';
import { Camunda8Engine } from '../camunda8';
import { BpmEngine, BpmEngineError, FormField, TaskQuery, UserTask, Variables } from '../engine';
import PluginBpmServer from '../plugin';

// The task inbox on the server (STORY-082), with a stand-in engine: who sees and completes which task.

const errorOf = (res) => res.body.errors?.[0]?.message as string;

const task = (id: string, extra: Partial<UserTask> = {}): UserTask => ({
  id,
  name: 'تأیید مدیر',
  taskKey: 'approve',
  processKey: 'purchase_request',
  processName: 'درخواست خرید',
  processDefinitionId: 'purchase_request:1',
  processInstanceId: `i-${id}`,
  businessKey: 'purchase_requests:1',
  assignee: null,
  candidateGroups: ['purchase_manager'],
  created: '2026-10-14T08:00:00.000Z',
  dueAt: null,
  ...extra,
});

const form: FormField[] = [
  { id: 'approved', label: 'تأیید', type: 'boolean', required: true, defaultValue: null, options: [] },
  { id: 'amount', label: 'مبلغ', type: 'long', required: false, defaultValue: null, options: [] },
  {
    id: 'priority',
    label: 'اولویت',
    type: 'enum',
    required: false,
    defaultValue: null,
    options: [
      { id: 'low', name: 'کم' },
      { id: 'high', name: 'زیاد' },
    ],
  },
];

describe('bpm task inbox', () => {
  let app: MockServer;
  let tasks: UserTask[];
  let completed: { id: string; variables: Variables }[];
  let asked: { candidateGroups?: string[]; assignee?: string }[];

  const login = async (roles: string[]) => {
    for (const name of roles) {
      if (!(await app.db.getRepository('roles').findOne({ filterByTk: name }))) {
        await app.db.getRepository('roles').create({ values: { name, title: name } });
      }
    }
    const user = await app.db.getRepository('users').create({ values: { nickname: roles.join('-'), roles } });
    return { agent: await app.agent().login(user, roles[0]), id: String(user.id) };
  };

  beforeEach(async () => {
    app = await createMockServer({
      plugins: [
        'error-handler',
        'field-sort',
        'users',
        'auth',
        'acl',
        'data-source-main',
        'data-source-manager',
        'workflow',
        PluginBpmServer,
      ],
      acl: true,
    });
    await app.db.getRepository('collections').create({
      values: {
        name: 'purchase_requests',
        title: 'درخواست خرید',
        titleField: 'title',
        fields: [
          { name: 'title', type: 'string', interface: 'input', uiSchema: { title: 'عنوان' } },
          { name: 'secret', type: 'password', interface: 'password', uiSchema: { title: 'رمز' } },
          { name: 'amount', type: 'bigInt', interface: 'integer', uiSchema: { title: 'مبلغ' } },
          { name: 'note', type: 'text', interface: 'textarea', uiSchema: { title: 'یادداشت' } },
        ],
      },
      context: {},
    });
    await app.db.getRepository('purchase_requests').create({ values: { title: 'لپ‌تاپ', secret: 'x' } });

    tasks = [
      task('t1'),
      task('t2', { candidateGroups: ['accounting', 'purchase_manager'], businessKey: 'gone:5' }),
      task('t3', { candidateGroups: ['accounting'] }),
      task('t6', { businessKey: 'purchase_requests:not-a-number' }),
      task('t5', { candidateGroups: [], assignee: 'nobody' }),
    ];
    completed = [];
    asked = [];
    // Like the engine: open tasks of the query, newest first in the order of the list.
    const matches = (q: TaskQuery) => (t: UserTask) => {
      const mine = !!q.assignee && t.assignee === q.assignee;
      const group = t.candidateGroups.some((g) => q.candidateGroups.includes(g));
      const scoped = q.scope === 'mine' ? mine : q.scope === 'group' ? group : mine || group;
      return (
        scoped &&
        (!q.unassigned || !t.assignee) &&
        (!q.dueBefore || (!!t.dueAt && t.dueAt < q.dueBefore)) &&
        (!q.processKey || t.processKey === q.processKey)
      );
    };
    const engine: Partial<BpmEngine> = {
      searchUserTasks: async (q, page) => {
        asked.push({ candidateGroups: q.candidateGroups, assignee: q.assignee ?? undefined });
        const found = tasks.filter(matches(q));
        return { items: found.slice(page.offset, page.offset + page.limit), total: found.length };
      },
      countUserTasks: async (q) => tasks.filter(matches(q)).length,
      claimUserTask: async (id, assignee) => {
        const found = tasks.find((t) => t.id === id);
        if (found.assignee && found.assignee !== assignee) {
          const error = new BpmEngineError('Someone else has taken this task', {}, 409);
          error.code = 'TAKEN';
          throw error;
        }
        found.assignee = assignee;
      },
      unclaimUserTask: async (id) => {
        tasks.find((t) => t.id === id).assignee = null;
      },
      getUserTask: async (id) => tasks.find((t) => t.id === id) ?? null,
      getTaskForm: async () => form,
      completeUserTask: async (id, variables) => {
        completed.push({ id, variables });
        tasks = tasks.filter((t) => t.id !== id);
      },
    };
    const bpm = app.pm.get(PluginBpmServer) as PluginBpmServer;
    bpm.createEngine = () => engine as BpmEngine;
    process.env.BPM_ENGINE_URL = 'http://engine';
  });

  afterEach(async () => {
    delete process.env.BPM_ENGINE_URL;
    await app.destroy();
  });

  it('lists the tasks of the user’s roles and the ones assigned to them, with their records', async () => {
    const manager = await login(['purchase_manager']);
    tasks.push(task('t4', { candidateGroups: [], assignee: manager.id }));
    const res = await manager.agent.resource('bpmTasks').list();
    expect(res.status).toBe(200);
    expect(res.body.data.map((t) => t.id)).toEqual(['t1', 't2', 't6', 't4']);
    expect(res.body.data[0]).toMatchObject({
      name: 'تأیید مدیر',
      processName: 'درخواست خرید',
      created: '2026-10-14T08:00:00.000Z',
      record: { collection: 'purchase_requests', collectionTitle: 'درخواست خرید', id: 1, title: 'لپ‌تاپ' },
    });
    // A business key whose record or collection is gone gives no record, not an error.
    expect(res.body.data[1].record).toBeNull();
    expect(res.body.data[2].record).toBeNull();
    expect(asked[0]).toEqual({ candidateGroups: ['purchase_manager'], assignee: manager.id });
  });

  it('gives a task the deadline of its step in working days when its process has one, else the engine’s (STORY-102)', async () => {
    tasks = [
      task('t1', { dueAt: '2026-10-16T08:00:00.000Z' }),
      task('t2', { taskKey: 'check', dueAt: '2026-10-15T08:00:00.000Z' }),
      task('t3', { processKey: 'leave_request' }),
    ];
    await app.db.getRepository('bpmProcesses').create({
      values: { builder: 'camunda', key: 'purchase_request', title: 'درخواست خرید', deadlines: { approve: 'P2D' } },
    });
    const { agent } = await login(['purchase_manager']);
    const res = await agent.resource('bpmTasks').list();
    // Made on Wednesday 14 October 2026 at 11:30 in Tehran: two working days later is Sunday, past Thursday and Friday.
    expect(res.body.data.map((t) => [t.id, t.dueAt])).toEqual([
      ['t1', '2026-10-18T08:00:00.000Z'],
      ['t2', '2026-10-15T08:00:00.000Z'],
      ['t3', null],
    ]);
  });

  it('shows the task with its form and the fields of its record, but not hidden ones', async () => {
    const { agent } = await login(['purchase_manager']);
    const res = await agent.resource('bpmTasks').get({ filterByTk: 't1' });
    expect(res.status).toBe(200);
    expect(res.body.data.form).toEqual(form);
    const fields = res.body.data.fields.map((f) => [f.name, f.title, f.value]);
    expect(fields).toContainEqual(['title', 'عنوان', 'لپ‌تاپ']);
    expect(fields.map(([name]) => name)).not.toContain('secret');
  });

  it('keeps a user without the role out of the task, with a 403', async () => {
    const { agent } = await login(['clerk']);
    expect((await agent.resource('bpmTasks').list()).body.data).toEqual([]);
    const get = await agent.resource('bpmTasks').get({ filterByTk: 't1' });
    expect(get.status).toBe(403);
    const complete = await agent.resource('bpmTasks').complete({ filterByTk: 't1', values: { approved: true } });
    expect(complete.status).toBe(403);
    expect(completed).toEqual([]);
    expect((await app.agent().resource('bpmTasks').list()).status).toBe(401);
  });

  it('completes the task with the form’s values only, each as its type', async () => {
    const { agent, id } = await login(['purchase_manager']);
    const missing = await agent.resource('bpmTasks').complete({ filterByTk: 't1', values: { amount: 5 } });
    expect(missing.status).toBe(400);
    expect(errorOf(missing)).toBe('Fill in تأیید');
    const wrong = await agent.resource('bpmTasks').complete({
      filterByTk: 't1',
      values: { approved: true, priority: 'urgent' },
    });
    expect(errorOf(wrong)).toBe('The value of اولویت is not valid');

    const res = await agent.resource('bpmTasks').complete({
      filterByTk: 't1',
      values: { approved: 'true', amount: '1200', priority: 'high', status: 'paid' },
    });
    expect(res.status).toBe(200);
    // With who did the step, for a later step given to the same person (STORY-104).
    expect(completed).toEqual([
      { id: 't1', variables: { approved: true, amount: 1200, priority: 'high', assignee_approve: id } },
    ]);
    // Done tasks are gone.
    expect((await agent.resource('bpmTasks').complete({ filterByTk: 't1', values: { approved: true } })).status).toBe(
      404,
    );
  });

  it('pages the tasks on the server and keeps the order of the engine (STORY-101)', async () => {
    tasks = Array.from({ length: 55 }, (_, i) => task(`p${i}`));
    const { agent } = await login(['purchase_manager']);
    const first = await agent.resource('bpmTasks').listMine({ page: 1, pageSize: 20 });
    expect(first.body.data.map((t) => t.id)).toEqual(tasks.slice(0, 20).map((t) => t.id));
    expect(first.body.meta).toMatchObject({ count: 55, page: 1, pageSize: 20, totalPage: 3 });
    const last = await agent.resource('bpmTasks').listMine({ page: 3, pageSize: 20 });
    expect(last.body.data.map((t) => t.id)).toEqual(tasks.slice(40).map((t) => t.id));
    // At most 100 a page; «Completed» has none, as the inbox reads open tasks only.
    expect((await agent.resource('bpmTasks').list({ pageSize: 1000 })).body.meta.pageSize).toBe(100);
    expect((await agent.resource('bpmTasks').listMine({ status: 'completed' })).body).toMatchObject({
      data: [],
      meta: { count: 0 },
    });
  });

  it('labels each deadline green, yellow or red and counts the tabs (STORY-101)', async () => {
    const hour = 3600 * 1000;
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const manager = await login(['purchase_manager']);
    tasks = [
      task('late', { dueAt: at(-hour), processKey: 'other' }),
      task('soon', { dueAt: at(5 * hour), processKey: 'other' }),
      task('fine', { dueAt: at(72 * hour), processKey: 'other', assignee: manager.id }),
      task('none', { processKey: 'other' }),
    ];
    const res = await manager.agent.resource('bpmTasks').list();
    expect(res.body.data.map((t) => [t.id, t.dueState])).toEqual([
      ['late', 'overdue'],
      ['soon', 'atRisk'],
      ['fine', 'onTime'],
      ['none', null],
    ]);
    const overdue = await manager.agent.resource('bpmTasks').list({ scope: 'overdue' });
    expect(overdue.body.data.map((t) => t.id)).toEqual(['late']);
    expect((await manager.agent.resource('bpmTasks').list({ scope: 'mine' })).body.data.map((t) => t.id)).toEqual([
      'fine',
    ]);
    expect((await manager.agent.resource('bpmTasks').stats()).body.data).toEqual({
      all: 4,
      mine: 1,
      group: 4,
      overdue: 1,
    });
  });

  it('lets a member take a group task, shows the others who took it, and lets them give it back (STORY-101)', async () => {
    const ana = await login(['purchase_manager']);
    const bob = await login(['purchase_manager']);
    const take = await ana.agent.resource('bpmTasks').claim({ filterByTk: 't1' });
    expect(take.status).toBe(200);
    expect(take.body.data).toMatchObject({ assignee: { id: ana.id }, canGiveBack: true, canComplete: true });
    expect(tasks.find((t) => t.id === 't1').assignee).toBe(ana.id);

    const seen = (await bob.agent.resource('bpmTasks').list()).body.data.find((t) => t.id === 't1');
    expect(seen).toMatchObject({
      assignee: { id: ana.id, nickname: 'purchase_manager' },
      canTake: false,
      canComplete: false,
    });
    const again = await bob.agent.resource('bpmTasks').claim({ filterByTk: 't1' });
    expect(again.status).toBe(409);
    expect(errorOf(again)).toBe('This task has been taken by purchase_manager');
    expect(
      (await bob.agent.resource('bpmTasks').complete({ filterByTk: 't1', values: { approved: true } })).status,
    ).toBe(409);
    expect((await bob.agent.resource('bpmTasks').unclaim({ filterByTk: 't1' })).status).toBe(403);

    const back = await ana.agent.resource('bpmTasks').unclaim({ filterByTk: 't1' });
    expect(back.body.data).toMatchObject({ assignee: null, canTake: true });
    expect((await bob.agent.resource('bpmTasks').claim({ filterByTk: 't1' })).status).toBe(200);
    // A user outside the groups cannot take it.
    const clerk = await login(['clerk']);
    expect((await clerk.agent.resource('bpmTasks').claim({ filterByTk: 't3' })).status).toBe(403);
  });

  it('counts the engine tasks in the task center’s menu: assigned ones and group tasks nobody took (STORY-101)', async () => {
    const ana = await login(['purchase_manager']);
    tasks.push(task('t7', { assignee: 'someone-else' }));
    const bpm = app.pm.get(PluginBpmServer) as PluginBpmServer;
    // The menu reads userWorkflowTasks:listMine; the user's row of the bpm type is fresh by then.
    const menu = await ana.agent.resource('userWorkflowTasks').listMine();
    expect(menu.status).toBe(200);
    // t1, t2 and t6 wait for the group; t7 someone took.
    expect(menu.body.data.find((row) => row.type === 'bpm')?.stats).toMatchObject({ pending: 3 });

    await ana.agent.resource('bpmTasks').claim({ filterByTk: 't1' });
    await ana.agent.resource('bpmTasks').complete({ filterByTk: 't1', values: { approved: true } });
    await bpm.inbox.flush();
    const row = await app.db
      .getRepository('userWorkflowTasks')
      .findOne({ filter: { userId: Number(ana.id), type: 'bpm' } });
    expect(row.get('stats')).toMatchObject({ pending: 2 });
  });

  it('opens a task linked to a NocoBase form with its fields, saves the record and sends only the decisions (STORY-101)', async () => {
    tasks = [
      task('f1', {
        formReference:
          'nocobase:purchase_requests?fields=title,amount,note&required=amount&readonly=title' +
          '&decisions=approved:boolean!:' +
          encodeURIComponent('تأیید می‌شود؟') +
          ';reason:string',
      }),
      task('f2', { formReference: 'nocobase:?fields=' }),
    ];
    const { agent, id } = await login(['purchase_manager']);
    const res = await agent.resource('bpmTasks').get({ filterByTk: 'f1' });
    expect(res.status).toBe(200);
    expect(res.body.data.formType).toBe('nocobase');
    expect(res.body.data.fields.map((f) => [f.name, f.readOnly, f.required])).toEqual([
      ['title', true, false],
      ['amount', false, true],
      ['note', false, false],
    ]);
    expect(res.body.data.form.map((f) => [f.id, f.type, f.required, f.label])).toEqual([
      ['approved', 'boolean', true, 'تأیید می‌شود؟'],
      ['reason', 'string', false, null],
    ]);

    const missing = await agent.resource('bpmTasks').complete({ filterByTk: 'f1', values: { approved: true } });
    expect(errorOf(missing)).toBe('Fill in مبلغ');
    expect(completed).toEqual([]);

    const done = await agent.resource('bpmTasks').complete({
      filterByTk: 'f1',
      values: { approved: true, record: { amount: 1200, note: 'فوری', title: 'دست نزن' } },
    });
    expect(done.status).toBe(200);
    // The decisions, with who did the step (STORY-104); the record's fields stay in NocoBase.
    expect(completed).toEqual([{ id: 'f1', variables: { approved: true, assignee_approve: id } }]);
    const saved = await app.db.getRepository('purchase_requests').findOne({ filterByTk: 1 });
    expect([saved.get('title'), Number(saved.get('amount')), saved.get('note')]).toEqual(['لپ‌تاپ', 1200, 'فوری']);

    expect(errorOf(await agent.resource('bpmTasks').get({ filterByTk: 'f2' }))).toMatch(
      /^The form of this task is not valid/,
    );
  });

  it('keeps the record as it was when the engine refuses the decisions (STORY-101)', async () => {
    tasks = [task('f3', { formReference: 'nocobase:purchase_requests?fields=note&decisions=approved:boolean!' })];
    const bpm = app.pm.get(PluginBpmServer) as PluginBpmServer;
    const engine = await bpm.getEngine();
    engine.completeUserTask = async () => {
      throw new BpmEngineError('The BPMN engine answered {{status}}: {{message}}', { status: 500, message: 'down' });
    };
    const { agent } = await login(['purchase_manager']);
    const res = await agent.resource('bpmTasks').complete({
      filterByTk: 'f3',
      values: { approved: false, record: { note: 'نباید بماند' } },
    });
    expect(res.status).toBe(400);
    expect((await app.db.getRepository('purchase_requests').findOne({ filterByTk: 1 })).get('note')).toBeNull();
  });

  it('hides a task completed in the inbox while the search of Camunda 8 still has it (decision 0008)', async () => {
    // Camunda 8's searches read its secondary storage, which follows a completion by a second or two; this stand-in of
    // its REST API never catches up.
    const key = '2251799813688841';
    const row = {
      userTaskKey: key,
      name: 'تأیید مدیر',
      elementId: 'approve',
      processDefinitionId: 'purchase_request',
      processName: 'درخواست خرید',
      processDefinitionKey: '2251799813685249',
      processInstanceKey: '2251799813688830',
      businessId: 'purchase_requests:1',
      candidateGroups: ['purchase_manager'],
      state: 'CREATED',
      creationDate: '2026-12-14T08:00:00.000Z',
    };
    const calls: string[] = [];
    const server = http.createServer((req, res) => {
      calls.push(`${req.method} ${req.url}`);
      const answer = (status: number, body?: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(body === undefined ? '' : JSON.stringify(body));
      };
      if (req.url === '/v2/user-tasks/search') return answer(200, { items: [row], page: { totalItems: 1 } });
      if (req.url === `/v2/user-tasks/${key}`) return answer(200, row);
      if (req.url === `/v2/user-tasks/${key}/completion`) return answer(204);
      answer(404, { title: 'NOT_FOUND', detail: `${req.url} not found` });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const bpm = app.pm.get(PluginBpmServer) as PluginBpmServer;
      bpm.createEngine = (settings) => new Camunda8Engine(settings);
      process.env.BPM_ENGINE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const { agent } = await login(['purchase_manager']);
      expect((await agent.resource('bpmTasks').list()).body.data.map((t) => t.id)).toEqual([key]);
      expect((await agent.resource('bpmTasks').complete({ filterByTk: key, values: {} })).status).toBe(200);
      expect(calls).toContain(`POST /v2/user-tasks/${key}/completion`);
      // The next requests use the adapter that completed the task, which knows to leave it out.
      expect((await agent.resource('bpmTasks').list()).body.data).toEqual([]);
      expect((await agent.resource('bpmTasks').get({ filterByTk: key })).status).toBe(404);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
