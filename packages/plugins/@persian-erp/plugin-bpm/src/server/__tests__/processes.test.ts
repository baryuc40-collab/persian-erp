import { createMockServer, MockServer } from '@nocobase/test';
import { BpmEngine, BpmEngineError } from '../engine';
import { managesProcesses, MENU_GROUP_UID, MENU_SECTIONS, sectionUids } from '../menu';
import PluginBpmServer from '../plugin';

// The «Processes» menu and the process management page (STORY-096), with a stand-in engine.

const HOUR_MS = 60 * 60 * 1000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('bpm processes menu and process management', () => {
  let app: MockServer;
  let bpm: PluginBpmServer;
  let engine: Partial<BpmEngine>;

  const login = async (role: string) => {
    const user =
      role === 'root'
        ? await app.db.getRepository('users').findOne({ filter: { 'roles.name': 'root' } })
        : await app.db.getRepository('users').create({ values: { nickname: role, roles: [role] } });
    return app.agent().login(user, role);
  };
  const instance = (values: Record<string, unknown>) =>
    app.db.getRepository('bpmInstances').create({ values: { status: 'active', ...values } });
  const statsOf = async () => {
    const res = await (await login('root')).resource('bpmProcesses').list({ stats: true, paginate: false });
    expect(res.status).toBe(200);
    return Object.fromEntries(res.body.data.map((row) => [row.builder === 'nocobase' ? 'nocobase' : row.key, row]));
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
        'client',
        'flow-engine',
        'workflow',
        'workflow-manual',
        PluginBpmServer,
      ],
      acl: true,
    });
    bpm = app.pm.get(PluginBpmServer) as PluginBpmServer;
    engine = {
      activeInstances: async () => [],
      processStatistics: async (keys) =>
        keys.includes('purchase_request') ? [{ processKey: 'purchase_request', running: 5, incidents: 1 }] : [],
      listProcesses: async () => [
        { id: '1', key: 'purchase_request', name: 'درخواست خرید', version: 3, deploymentId: '' },
      ],
    };
    bpm.createEngine = () => engine as BpmEngine;
    await app.db
      .getRepository('bpmSettings')
      .create({ values: { id: 1, engine: 'camunda8', url: 'http://camunda:8080' } });
  });

  afterEach(async () => {
    delete process.env.BPM_WORKER;
    await app.destroy();
  });

  it('makes the menu on install, with its pages and blocks, and makes it once', async () => {
    const routes = app.db.getRepository('desktopRoutes');
    const group = await routes.findOne({ filter: { schemaUid: MENU_GROUP_UID } });
    expect(group).toBeTruthy();
    expect(group.get('type')).toBe('group');
    const pages = await routes.find({ filter: { parentId: group.get('id') }, sort: ['sort'] });
    expect(pages.map((page) => page.get('schemaUid'))).toEqual(MENU_SECTIONS.map((s) => sectionUids(s.key).page));
    expect(pages.every((page) => page.get('type') === 'flowPage')).toBe(true);

    const models = app.db.getRepository('flowModels') as any;
    const inbox = await models.findModelById(sectionUids('inbox').grid);
    expect(inbox.subModels.items.map((item) => item.use)).toEqual(['BpmTaskInboxBlockModel']);
    const start = await models.findModelById(sectionUids('start').grid);
    expect(start.subModels.items.map((item) => item.use)).toEqual(['BpmStartBlockModel']);
    const requests = await models.findModelById(sectionUids('requests').grid);
    expect(requests.subModels.items.map((item) => item.use)).toEqual(['BpmMyRequestsBlockModel']);
    const manage = await models.findModelById(sectionUids('manage').grid);
    expect(manage.subModels.items.map((item) => item.use)).toEqual(['BpmProcessesBlockModel']);
    const root = await models.findModelById(sectionUids('manage').root);
    expect(root.props.routeId).toBe(pages.find((p) => p.get('schemaUid') === sectionUids('manage').page).get('id'));

    // Made once: a menu the administrator changed or deleted is left as it is.
    const count = await routes.count();
    expect(await bpm.menu.ensure()).toBe(false);
    expect(await routes.count()).toBe(count);
  });

  it('shows each section to the roles that may see it', async () => {
    // The routes each role is given (roles.desktopRoutes), which is what the menu of a role shows.
    const pages = MENU_SECTIONS.map((s) => sectionUids(s.key).page);
    const accessible = async (role: string) => {
      const routes = await app.db.getRepository<any>('roles.desktopRoutes', role).find();
      const uids = routes.map((route) => route.get('schemaUid'));
      expect(uids).toContain(MENU_GROUP_UID);
      return pages.filter((uid) => uids.includes(uid));
    };
    const page = (key: string) => sectionUids(key).page;
    expect(await accessible('member')).toEqual([page('inbox'), page('start'), page('requests')]);
    expect(await accessible('admin')).toEqual(pages);
    // The tabs go with their pages.
    const memberRoutes = await app.db.getRepository<any>('roles.desktopRoutes', 'member').find();
    expect(memberRoutes.map((route) => route.get('schemaUid'))).toContain(sectionUids('inbox').tab);
    expect(memberRoutes.map((route) => route.get('schemaUid'))).not.toContain(sectionUids('manage').tab);

    expect(managesProcesses(['ui.*', 'pm', 'pm.*'])).toBe(true);
    expect(managesProcesses(['pm.bpm'])).toBe(true);
    expect(managesProcesses(['pm.*', '!pm.bpm'])).toBe(false);
    expect(managesProcesses(['!ui.*', '!pm', '!pm.*'])).toBe(false);
  });

  it('counts the processes of both builders: the engine for its own, bpmInstances for the rest', async () => {
    const workflow = await app.db.getRepository('workflows').create({
      values: { title: 'مرخصی', enabled: true, type: 'collection', config: { mode: 1, collection: 'users' } },
    });
    const processes = app.db.getRepository('bpmProcesses');
    const leave = await processes.create({ values: { builder: 'nocobase', key: workflow.get('key'), title: 'مرخصی' } });
    const purchase = await processes.create({
      values: { builder: 'camunda', key: 'purchase_request', title: 'درخواست خرید', module: 'purchase' },
    });
    await processes.create({ values: { builder: 'camunda', key: 'gone', title: 'حذف‌شده' } });
    await sleep(300);
    await bpm.registry.idle();

    const now = Date.now();
    const at = (hours: number) => new Date(now + hours * HOUR_MS);
    // The workflow: two running, one waiting for a person past its deadline, one incident; one done in 2 hours, one
    // in 4; one failed yesterday, one failed long ago.
    const nocobase = { builder: 'nocobase', processId: leave.get('id'), processKey: workflow.get('key'), version: 1 };
    await instance({ ...nocobase, instanceId: '1', assigneeId: 1, dueAt: at(-1) });
    await instance({ ...nocobase, instanceId: '2', status: 'incident' });
    await instance({ ...nocobase, instanceId: '3', status: 'completed', startedAt: at(-5), endedAt: at(-3) });
    await instance({ ...nocobase, instanceId: '4', status: 'completed', startedAt: at(-6), endedAt: at(-2) });
    await instance({ ...nocobase, instanceId: '5', status: 'failed', endedAt: at(-24) });
    await instance({ ...nocobase, instanceId: '6', status: 'failed', endedAt: at(-24 * 30) });
    // The BPMN process: what the last sync saw, which the engine's own counts replace.
    const camunda = { builder: 'camunda', processId: purchase.get('id'), processKey: 'purchase_request', version: 2 };
    await instance({ ...camunda, instanceId: 'a', candidateGroups: ['purchase_manager'], dueAt: at(1) });
    await instance({ ...camunda, instanceId: 'b', candidateGroups: [], dueAt: at(-2) });
    await instance({ ...camunda, instanceId: 'c', status: 'incident', syncedAt: at(-1) });

    // A module's processes are in the menu group of the module.
    app.db.collection({
      name: 'erpModules',
      fields: [
        { type: 'string', name: 'key', primaryKey: true },
        { type: 'string', name: 'groupSchemaUid' },
      ],
    });
    await app.db.getCollection('erpModules').sync();
    await app.db.getRepository('desktopRoutes').create({ values: { type: 'group', title: 'خرید', schemaUid: 'buy' } });
    await app.db.getRepository('erpModules').create({ values: { key: 'purchase', groupSchemaUid: 'buy' } });

    const stats = await statsOf();
    expect(stats.nocobase.stats).toMatchObject({
      activeVersion: 1,
      status: 'enabled',
      running: 2,
      openTasks: 1,
      incidents: 2,
      overdue: 1,
      averageMs: 3 * HOUR_MS,
      menu: null,
      source: 'live',
      engineError: null,
    });
    expect(stats.purchase_request).toMatchObject({ key: 'purchase_request', title: 'درخواست خرید' });
    expect(stats.purchase_request.stats).toMatchObject({
      activeVersion: 3,
      status: 'enabled',
      running: 5,
      openTasks: 2,
      incidents: 1,
      overdue: 1,
      averageMs: null,
      menu: 'خرید',
      source: 'live',
    });
    expect(stats.gone.stats).toMatchObject({ status: 'notDeployed', running: 0, activeVersion: null });

    // A list without stats is the plain list.
    const plain = await (await login('root')).resource('bpmProcesses').list({ paginate: false });
    expect(plain.body.data.every((row) => row.stats === undefined)).toBe(true);

    // A disabled workflow shows as off.
    await app.db.getRepository('workflows').update({ filterByTk: workflow.get('id'), values: { enabled: false } });
    expect((await statsOf()).nocobase.stats.status).toBe('inactive');
  });

  it('shows the last synced numbers of the engine processes while the engine is down', async () => {
    engine.processStatistics = async () => {
      throw new BpmEngineError('The BPMN engine at {{url}} did not answer', { url: 'http://camunda:8080' });
    };
    const workflow = await app.db.getRepository('workflows').create({
      values: { title: 'مرخصی', enabled: true, type: 'collection', config: { mode: 1, collection: 'users' } },
    });
    const processes = app.db.getRepository('bpmProcesses');
    const leave = await processes.create({ values: { builder: 'nocobase', key: workflow.get('key') } });
    const purchase = await processes.create({ values: { builder: 'camunda', key: 'purchase_request' } });
    await sleep(300);
    await bpm.registry.idle();
    const syncedAt = new Date(Date.now() - HOUR_MS);
    const camunda = { builder: 'camunda', processId: purchase.get('id'), processKey: 'purchase_request', syncedAt };
    await instance({ ...camunda, instanceId: 'a', version: 2 });
    await instance({ ...camunda, instanceId: 'b', version: 1, status: 'incident' });
    await instance({ builder: 'nocobase', processId: leave.get('id'), instanceId: '1' });

    const stats = await statsOf();
    expect(stats.purchase_request.stats).toMatchObject({
      running: 2,
      incidents: 1,
      activeVersion: 2,
      status: 'enabled',
      source: 'lastSync',
      engineError: 'The BPMN engine at http://camunda:8080 did not answer',
    });
    expect(new Date(stats.purchase_request.stats.syncedAt).getTime()).toBe(syncedAt.getTime());
    expect(stats.nocobase.stats).toMatchObject({ running: 1, source: 'live', engineError: null });
  });
});
