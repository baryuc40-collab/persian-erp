import { createMockServer, MockServer } from '@nocobase/test';
import type { BpmEngine, ProcessDefinition } from '../../../../plugin-bpm/src/server/engine';
import PluginBpmServer from '../../../../plugin-bpm/src/server/plugin';
import { buildLabModule, MODULE_PLUGINS } from './lab-module';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { checkModule } = require('../../../../../../../tools/check-module');

// Processes in ERP modules (STORY-106): a NocoBase process and a BPMN process with its form go out with the lab module,
// come in on another install (the model deployed to its engine, or refused without one), are canceled with the
// module's removal and get a new model version on an upgrade. The engine is a stand-in.

const errorOf = (res) => res.body.errors?.[0]?.message as string;
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const bpmn = (comment = '') => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:zeebe="http://camunda.org/schema/zeebe/1.0" id="defs">
  <bpmn:process id="lab_request" name="درخواست آزمایش" isExecutable="true">${comment}
    <bpmn:startEvent id="start" />
    <bpmn:userTask id="approve" name="تأیید"><bpmn:extensionElements><zeebe:formDefinition formId="lab-approve" /></bpmn:extensionElements></bpmn:userTask>
  </bpmn:process>
</bpmn:definitions>`;
const FORM = JSON.stringify({ id: 'lab-approve', type: 'default', components: [{ type: 'checkbox', key: 'ok' }] });

/** A stand-in engine that records what it is asked. */
function fakeEngine() {
  const calls = { deploy: [] as { name: string; content: string }[][], cancel: [] as [string, string][] };
  const versions = new Map<string, string>();
  let version = 0;
  const active = new Set<string>();
  const engine: Partial<BpmEngine> = {
    version: async () => '8.10.0',
    deploy: async (name, files) => {
      calls.deploy.push(files);
      const model = files.find((f) => f.name.endsWith('.bpmn'));
      if (model && versions.get(model.name) !== model.content) {
        versions.set(model.name, model.content);
        version++;
      }
      const processes: ProcessDefinition[] = model
        ? [{ id: `pd-${version}`, key: 'lab_request', name: 'درخواست آزمایش', version, deploymentId: `d-${version}` }]
        : [];
      return { id: `d-${calls.deploy.length}`, processes };
    },
    activeInstances: async () => [...active],
    cancelInstance: async (id, reason) => {
      calls.cancel.push([id, reason]);
      return { canceled: active.delete(id) };
    },
    getInstance: async () => null,
    changedInstances: async () => [],
  };
  return { engine: engine as BpmEngine, calls, active };
}

async function createApp(options: { bpm?: boolean; engine?: boolean } = {}) {
  process.env.BPM_WORKER = 'off';
  const app = await createMockServer({
    plugins: options.bpm === false ? MODULE_PLUGINS : [...MODULE_PLUGINS, 'workflow-manual', PluginBpmServer],
    acl: true,
  });
  const fake = fakeEngine();
  if (options.bpm !== false) {
    const bpm = app.pm.get(PluginBpmServer) as PluginBpmServer;
    bpm.createEngine = () => fake.engine;
    if (options.engine !== false) {
      await app.db.getRepository('bpmSettings').create({ values: { id: 1, engine: 'camunda8', url: 'http://camunda' } });
    }
  }
  return { app, ...fake };
}

async function rootAgent(app: MockServer) {
  const user = await app.db.getRepository('users').findOne({ filter: { 'roles.name': 'root' } });
  return app.agent().login(user, 'root');
}

describe('processes in ERP modules', () => {
  let file: any;

  beforeAll(async () => {
    const { app: source, calls } = await createApp();
    await buildLabModule(source);
    const agent = await rootAgent(source);
    const deployed = await agent.resource('bpm').deploy({
      values: {
        files: [
          { name: 'lab-approve.form', content: FORM },
          { name: 'lab-request.bpmn', content: bpmn() },
        ],
      },
    });
    expect(deployed.status).toBe(200);
    expect(calls.deploy).toHaveLength(1);
    const processes = source.db.getRepository('bpmProcesses');
    await processes.create({
      values: { builder: 'camunda', key: 'lab_request', title: 'درخواست آزمایش', module: 'lab', startRoles: ['lab_clerk'] },
    });
    await processes.create({
      values: {
        builder: 'nocobase',
        key: 'labstatus01',
        title: 'وضعیت قلم',
        deadlines: { labnodecond: 'P2D' },
        startRoles: ['lab_clerk', 'member'],
        menuSchemaUid: 'labflowpage',
      },
    });
    // A process of no module stays out.
    await processes.create({ values: { builder: 'nocobase', key: 'otherwflow1', title: 'دیگر' } });
    const res = await agent.resource('erpModules').export({ filterByTk: 'lab' });
    expect(res.status).toBe(200);
    file = JSON.parse(res.text);
    await source.destroy();
  });

  afterAll(() => {
    delete process.env.BPM_WORKER;
  });

  it('exports the processes with the model, forms, version, start roles and menu item', () => {
    expect(file.requires.processBuilders).toEqual(['camunda', 'nocobase']);
    expect(file.bpmProcesses).toEqual([
      {
        builder: 'camunda',
        key: 'lab_request',
        title: 'درخواست آزمایش',
        category: null,
        description: '',
        enabled: true,
        deadlines: {},
        startRoles: ['lab_clerk'],
        menu: null,
        version: 1,
        model: {
          files: [
            { name: 'lab-request.bpmn', content: bpmn() },
            { name: 'lab-approve.form', content: FORM },
          ],
        },
      },
      {
        builder: 'nocobase',
        key: 'labstatus01',
        title: 'وضعیت قلم',
        category: null,
        description: '',
        enabled: true,
        deadlines: { labnodecond: 'P2D' },
        // Roles outside the module stay out of it.
        startRoles: ['lab_clerk'],
        menu: 'labflowpage',
        version: 1,
      },
    ]);
    const m009 = checkModule(file).filter((finding) => finding.rule === 'M009' || finding.rule === 'M007');
    expect(m009).toEqual([]);
  });

  describe('on another install', () => {
    let app: MockServer;
    let calls: ReturnType<typeof fakeEngine>['calls'];
    let active: Set<string>;

    afterEach(async () => {
      await app?.destroy();
      app = null;
    });

    const importFile = async (values = file) => (await rootAgent(app)).resource('erpModules').import({ values });

    it('imports a NocoBase process and deploys the BPMN model with its form to the engine', async () => {
      ({ app, calls } = await createApp());
      const res = await importFile();
      expect(res.status).toBe(200);
      expect(res.body.data.processes).toEqual([
        { builder: 'camunda', key: 'lab_request', version: 1 },
        { builder: 'nocobase', key: 'labstatus01' },
      ]);
      expect(calls.deploy).toEqual([file.bpmProcesses[0].model.files]);
      const rows = await app.db.getRepository('bpmProcesses').find({ appends: ['startRoles'], sort: ['builder'] });
      expect(rows.map((r) => [r.get('builder'), r.get('key'), r.get('module'), r.get('menuSchemaUid')])).toEqual([
        ['camunda', 'lab_request', 'lab', null],
        ['nocobase', 'labstatus01', 'lab', 'labflowpage'],
      ]);
      expect(rows[0].get('startRoles').map((role) => role.get('name'))).toEqual(['lab_clerk']);
      expect((await app.db.getRepository('bpmModels').find()).map((m) => m.get('name')).sort()).toEqual([
        'lab-approve.form',
        'lab-request.bpmn',
      ]);
      // The deployment is in the connection log.
      expect(await app.db.getRepository('bpmEvents').count({ filter: { event: 'deploy', status: 'ok' } })).toBe(1);
      // Exported again, the module is the same file.
      const again = JSON.parse((await (await rootAgent(app)).resource('erpModules').export({ filterByTk: 'lab' })).text);
      expect(again.bpmProcesses).toEqual(file.bpmProcesses);
    });

    it('refuses a BPMN process on an install without an engine, and changes nothing', async () => {
      ({ app, calls } = await createApp({ engine: false }));
      const res = await importFile();
      expect(res.status).toBe(400);
      expect(errorOf(res)).toContain('This install has no BPMN engine, so the BPMN process lab_request');
      expect(await app.db.getRepository('erpModules').count()).toBe(0);
      expect(calls.deploy).toEqual([]);
      // The preview says the same before anything is tried.
      const preview = await (await rootAgent(app)).resource('erpModules').import({ values: file, dryRun: true });
      expect(preview.body.data.problems.join()).toContain('lab_request');
    });

    it('always imports a NocoBase process, which needs no engine', async () => {
      ({ app, calls } = await createApp({ engine: false }));
      const nocobaseOnly = copy(file);
      nocobaseOnly.bpmProcesses = nocobaseOnly.bpmProcesses.filter((p) => p.builder === 'nocobase');
      expect((await importFile(nocobaseOnly)).status).toBe(200);
      expect(await app.db.getRepository('bpmProcesses').count({ filter: { module: 'lab' } })).toBe(1);
    });

    it('refuses processes without the BPMN engine plugin', async () => {
      ({ app } = await createApp({ bpm: false }));
      const res = await importFile();
      expect(res.status).toBe(400);
      expect(errorOf(res)).toContain('but the BPMN engine plugin is not enabled');
    });

    it('rolls the import back when the engine refuses the model', async () => {
      ({ app, calls } = await createApp());
      (app.pm.get(PluginBpmServer) as PluginBpmServer).createEngine = () =>
        (({
          version: async () => '8.10.0',
          deploy: async () => {
            throw new Error('bad model');
          },
        } as unknown) as BpmEngine);
      const res = await importFile();
      expect(res.status).toBe(400);
      expect(errorOf(res)).toContain('The BPMN model of the process lab_request could not be deployed: bad model');
      expect(await app.db.getRepository('erpModules').count()).toBe(0);
      expect(await app.db.getRepository('bpmProcesses').count()).toBe(0);
      expect(app.db.hasCollection('lab_items')).toBe(false);
    });

    it('shows the open instances in the removal preview and cancels them with the removal', async () => {
      ({ app, calls, active } = await createApp());
      expect((await importFile()).status).toBe(200);
      const workflow = await app.db.getRepository('workflows').findOne({ filter: { key: 'labstatus01', current: true } });
      const execution = await app.db.getRepository('executions').create({
        values: { key: 'labstatus01', workflowId: workflow.get('id'), status: 0, context: {} },
      });
      active.add('pi-1');
      active.add('pi-2');
      const process = await app.db.getRepository('bpmProcesses').findOne({ filter: { key: 'lab_request' } });
      await app.db.getRepository('bpmInstances').create({
        values: { builder: 'camunda', instanceId: 'pi-1', processId: process.get('id'), processKey: 'lab_request', status: 'active' },
      });
      const agent = await rootAgent(app);
      const preview = await agent.resource('erpModules').remove({ filterByTk: 'lab', dryRun: true });
      expect(preview.body.data.processes).toEqual([
        { builder: 'camunda', key: 'lab_request', title: 'درخواست آزمایش', open: 2 },
        { builder: 'nocobase', key: 'labstatus01', title: 'وضعیت قلم', open: 1 },
      ]);
      // A preview cancels nothing.
      expect(calls.cancel).toEqual([]);

      const res = await agent.resource('erpModules').remove({ filterByTk: 'lab', confirm: 'lab' });
      expect(res.status).toBe(200);
      expect(res.body.data.canceled).toBe(3);
      expect(calls.cancel.map(([id]) => id).sort()).toEqual(['pi-1', 'pi-2']);
      expect(calls.cancel[0][1]).toBe('Module removal');
      expect((await app.db.getRepository('executions').findOne({ filterByTk: execution.get('id') }))?.get('status')).not.toBe(0);
      const logged = await app.db.getRepository('bpmEvents').find({ filter: { event: 'instance.cancel' } });
      expect(logged).toHaveLength(3);
      expect(logged[0].get('detail')).toMatchObject({ reason: 'Module removal', module: 'lab' });
      expect(await app.db.getRepository('bpmProcesses').count()).toBe(0);
      // The instance row stays for the reports, canceled.
      expect((await app.db.getRepository('bpmInstances').findOne({ filter: { instanceId: 'pi-1' } })).get('status')).toBe(
        'canceled',
      );
    });

    it('keeps the module when the engine cannot cancel its open instances', async () => {
      ({ app, calls, active } = await createApp());
      expect((await importFile()).status).toBe(200);
      active.add('pi-1');
      (app.pm.get(PluginBpmServer) as PluginBpmServer).createEngine = () =>
        (({
          activeInstances: async () => ['pi-1'],
          cancelInstance: async () => {
            throw new Error('engine down');
          },
        } as unknown) as BpmEngine);
      const res = await (await rootAgent(app)).resource('erpModules').remove({ filterByTk: 'lab', confirm: 'lab' });
      expect(res.status).toBe(400);
      expect(errorOf(res)).toContain('engine down');
      expect(await app.db.getRepository('erpModules').count()).toBe(1);
    });

    it('deploys a new model version on an upgrade, leaves running instances alone and turns off a dropped process', async () => {
      ({ app, calls, active } = await createApp());
      expect((await importFile()).status).toBe(200);
      active.add('pi-1');
      const next = copy(file);
      next.module.version = '1.1.0';
      next.bpmProcesses[0].model.files[0].content = bpmn('<!-- v2 -->');
      next.bpmProcesses = next.bpmProcesses.filter((p) => p.builder === 'camunda');
      const agent = await rootAgent(app);
      const preview = await agent.resource('erpModules').upgrade({ values: next, dryRun: true });
      expect(preview.body.data.plan.processes).toEqual({
        added: [],
        updated: [],
        redeployed: ['lab_request'],
        disabled: ['labstatus01'],
      });
      const res = await agent.resource('erpModules').upgrade({ values: next });
      expect(res.status).toBe(200);
      expect(calls.deploy).toHaveLength(2);
      expect(calls.deploy[1][0].content).toContain('v2');
      expect(calls.cancel).toEqual([]);
      const model = await app.db.getRepository('bpmModels').findOne({ filter: { name: 'lab-request.bpmn' } });
      expect(model.get('versions')).toEqual({ lab_request: 2 });
      const dropped = await app.db.getRepository('bpmProcesses').findOne({ filter: { key: 'labstatus01' } });
      expect(dropped.get('enabled')).toBe(false);
    });
  });
});
