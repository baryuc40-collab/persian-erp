import { createMockServer, MockServer } from '@nocobase/test';
import fs from 'fs';
import path from 'path';
import { BpmEngine } from '../engine';
import PluginBpmServer from '../plugin';

// The process designer on the server (STORY-103): drafts in bpmDesigns, «Check the model» and «Deploy a new
// version» with the snippet pm.bpm.deploy, against a stand-in engine.

const errorOf = (res) => res.body.errors?.[0]?.message as string;
const PURCHASE = fs.readFileSync(path.resolve(__dirname, '../../../../../../../bpmn/purchase-request.bpmn'), 'utf8');

/** A small process with its diagram: start, a user task for a role, an end; parts can be left out or changed. */
export function simpleModel({
  id = 'leave_request',
  name = 'درخواست مرخصی',
  task = '<zeebe:userTask /><zeebe:assignmentDefinition candidateGroups="manager" />',
  diagram = true,
} = {}) {
  const shapes = diagram
    ? `<bpmndi:BPMNDiagram id="d"><bpmndi:BPMNPlane id="p" bpmnElement="${id}">
      <bpmndi:BPMNShape id="s1" bpmnElement="start"><dc:Bounds x="100" y="100" width="36" height="36" /></bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="s2" bpmnElement="approve"><dc:Bounds x="200" y="80" width="100" height="80" /></bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="s3" bpmnElement="end"><dc:Bounds x="360" y="100" width="36" height="36" /></bpmndi:BPMNShape>
      <bpmndi:BPMNEdge id="e1" bpmnElement="f1"><di:waypoint x="136" y="118" /><di:waypoint x="200" y="118" /></bpmndi:BPMNEdge>
      <bpmndi:BPMNEdge id="e2" bpmnElement="f2"><di:waypoint x="300" y="118" /><di:waypoint x="360" y="118" /></bpmndi:BPMNEdge>
    </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
  xmlns:di="http://www.omg.org/spec/DD/20100524/DI" xmlns:zeebe="http://camunda.org/schema/zeebe/1.0"
  id="defs" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="${id}" name="${name}" isExecutable="true">
    <bpmn:startEvent id="start" name="ثبت درخواست"><bpmn:outgoing>f1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:userTask id="approve" name="تأیید مدیر">
      <bpmn:extensionElements>${task}</bpmn:extensionElements>
      <bpmn:incoming>f1</bpmn:incoming><bpmn:outgoing>f2</bpmn:outgoing>
    </bpmn:userTask>
    <bpmn:endEvent id="end" name="پایان"><bpmn:incoming>f2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="f1" sourceRef="start" targetRef="approve" />
    <bpmn:sequenceFlow id="f2" sourceRef="approve" targetRef="end" />
  </bpmn:process>
  ${shapes}
</bpmn:definitions>`;
}

describe('bpm process designer', () => {
  let app: MockServer;
  let deployed: { name: string; files: { name: string; content: string }[] }[];
  let versions: Map<string, number>;

  const root = async () => {
    const admin = await app.db.getRepository('users').findOne({ filter: { 'roles.name': 'root' } });
    return app.agent().login(admin, 'root');
  };
  const withRole = async (name: string, snippets: string[]) => {
    await app.db.getRepository('roles').create({ values: { name, snippets } });
    const user = await app.db.getRepository('users').create({ values: { nickname: name, roles: [name] } });
    return { user, agent: await app.agent().login(user, name) };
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
        PluginBpmServer,
      ],
      acl: true,
    });
    process.env.BPM_ENGINE_URL = 'http://camunda:8080';
    deployed = [];
    versions = new Map();
    // Like Camunda 8: the same file under the same name makes no new version.
    const contents = new Map<string, string>();
    const engine: Partial<BpmEngine> = {
      deploy: async (name, files) => {
        deployed.push({ name, files });
        const [file] = files;
        if (contents.get(file.name) !== file.content) {
          versions.set(name, (versions.get(name) || 0) + 1);
          contents.set(file.name, file.content);
        }
        return {
          id: `d-${deployed.length}`,
          processes: [{ id: `p-${name}`, key: name, name: null, version: versions.get(name), deploymentId: 'd' }],
        };
      },
    };
    (app.pm.get(PluginBpmServer) as PluginBpmServer).createEngine = () => engine as BpmEngine;
  });

  afterEach(async () => {
    delete process.env.BPM_ENGINE_URL;
    delete process.env.BPM_WORKER;
    await app.destroy();
  });

  it('saves a draft with its diagram and never sends it to the engine', async () => {
    const agent = await root();
    const res = await agent.resource('bpmDesigns').create({ values: { xml: simpleModel(), status: 'deployed' } });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ processId: 'leave_request', title: 'درخواست مرخصی', status: 'draft' });
    expect(res.body.data.version).toBeFalsy();
    expect(deployed).toEqual([]);

    const changed = await agent.resource('bpmDesigns').update({
      filterByTk: res.body.data.id,
      values: { xml: simpleModel({ name: 'مرخصی' }), title: ' مرخصی ' },
    });
    expect(changed.body.data[0]).toMatchObject({ title: 'مرخصی', status: 'draft' });

    for (const [values, message] of [
      [{ xml: '' }, 'The model has no BPMN file'],
      [{ xml: '<notes />' }, 'This is not a BPMN or form file'],
      [{ xml: simpleModel({ diagram: false }) }, 'The model has no diagram (BPMN DI)'],
      [
        { xml: simpleModel({ id: 'leave.request' }) },
        'The process ID may only have English letters, digits, _ and -, and must start with a letter',
      ],
      [{ xml: simpleModel() }, 'There is a model of the process leave_request already'],
    ] as const) {
      const refused = await agent.resource('bpmDesigns').create({ values });
      expect(refused.status).toBe(400);
      expect(errorOf(refused)).toBe(message);
    }
    expect(await app.db.getRepository('bpmDesigns').count()).toBe(1);
  });

  it('checks a model with bpmnlint and the rules of the plugin, by step name', async () => {
    const agent = await root();
    const ok = await agent.resource('bpmDesigns').validate({ values: { xml: simpleModel() } });
    expect(ok.body.data).toEqual({ findings: [], errors: 0 });

    const bare = await agent.resource('bpmDesigns').validate({ values: { xml: simpleModel({ task: '' }) } });
    expect(bare.body.data.errors).toBe(2);
    expect(bare.body.data.findings).toEqual([
      expect.objectContaining({
        id: 'approve',
        name: 'تأیید مدیر',
        rule: 'bpm/user-task-zeebe',
        category: 'error',
        message: 'This user task is not a Camunda user task (zeebe:userTask)',
      }),
      expect.objectContaining({
        id: 'approve',
        rule: 'bpm/user-task-assignee',
        message: 'This user task has no assignee or candidate role',
      }),
    ]);

    // «درخواست خرید»: two gateways without a default flow, and service tasks with no workflow yet.
    const { body } = await agent.resource('bpmDesigns').validate({ values: { xml: PURCHASE } });
    const rules = (rule: string) => body.data.findings.filter((f) => f.rule === rule).map((f) => f.name);
    expect(rules('bpm/gateway-default')).toEqual(['تأیید شد؟', 'تأیید شد؟']);
    expect(rules('bpm/service-task-workflow')).toEqual([
      'یادآوری به تأییدکننده',
      'یادآوری به تأییدکننده',
      'ثبت سفارش',
      'ثبت تحویل',
      'ثبت رد',
      'ثبت لغو',
    ]);
    expect(body.data.findings.find((f) => f.id === 'order').message).toBe(
      'No enabled workflow «BPMN service task» takes the type place-order',
    );
    // A warning does not keep the model from being deployed.
    expect(rules('bpmnlint/fake-join').length).toBeGreaterThan(0);
    expect(body.data.errors).toBe(8);

    for (const topic of ['purchase-remind', 'place-order', 'purchase-received', 'reject-request', 'cancel-request']) {
      await app.db.getRepository('workflows').create({
        values: { title: topic, type: 'bpm-service-task', enabled: true, sync: true, config: { topic } },
      });
    }
    const after = await agent.resource('bpmDesigns').validate({ values: { xml: PURCHASE } });
    expect(after.body.data.errors).toBe(2);
  });

  it('deploys only with the snippet «Deploy processes», as <processId>.bpmn, and logs who did it', async () => {
    const { agent: designer } = await withRole('designer', ['pm.bpm']);
    const { user: owner, agent: deployer } = await withRole('process_owner', ['pm.bpm', 'pm.bpm.deploy']);
    const created = await designer.resource('bpmDesigns').create({ values: { xml: simpleModel() } });
    expect(created.status).toBe(200);
    const { id } = created.body.data;

    expect((await designer.resource('bpmDesigns').deploy({ filterByTk: id })).status).toBe(403);
    expect((await designer.resource('bpm').deploy({ values: { name: 'x.bpmn', content: simpleModel() } })).status).toBe(
      403,
    );
    expect(deployed).toEqual([]);

    const res = await deployer.resource('bpmDesigns').deploy({ filterByTk: id });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'deployed', version: 1, deploymentId: 'd-1' });
    expect(res.body.data.deployedBy).toMatchObject({ id: owner.get('id') });
    expect(deployed).toEqual([
      { name: 'leave_request', files: [{ name: 'leave_request.bpmn', content: simpleModel() }] },
    ]);
    const [event] = (await app.db.getRepository('bpmEvents').find({ filter: { event: 'deploy' } })).map((r) =>
      r.toJSON(),
    );
    expect(event).toMatchObject({
      status: 'ok',
      userId: owner.get('id'),
      processKey: 'leave_request',
      detail: { file: 'leave_request.bpmn', modelId: id, deploymentId: 'd-1', processes: ['leave_request:1'] },
    });
    // The file is kept with the deployed models, for the ERP modules (STORY-106).
    const kept = await app.db.getRepository('bpmModels').findOne({ filter: { name: 'leave_request.bpmn' } });
    expect(kept.toJSON()).toMatchObject({ kind: 'bpmn', processKeys: ['leave_request'], deploymentId: 'd-1' });
    expect(kept.get('versions')).toEqual({ leave_request: 1 });
    // The process is in the process list once.
    const processes = async () =>
      (await app.db.getRepository('bpmProcesses').find({ filter: { builder: 'camunda' } })).map((r) => r.toJSON());
    expect(await processes()).toEqual([
      expect.objectContaining({ key: 'leave_request', title: 'درخواست مرخصی', enabled: true }),
    ]);

    // A changed draft is a draft again; its next deployment is a new version. Its process ID stays.
    await designer.resource('bpmDesigns').update({ filterByTk: id, values: { xml: simpleModel({ name: 'مرخصی' }) } });
    expect((await app.db.getRepository('bpmDesigns').findOne({ filterByTk: id })).get('status')).toBe('draft');
    const again = await deployer.resource('bpmDesigns').deploy({ filterByTk: id });
    expect(again.body.data).toMatchObject({ status: 'deployed', version: 2 });
    expect(await processes()).toHaveLength(1);
    const renamed = await designer
      .resource('bpmDesigns')
      .update({ filterByTk: id, values: { xml: simpleModel({ id: 'leave' }) } });
    expect(errorOf(renamed)).toBe('The process ID of a deployed model cannot change');
    // The plugin keeps the deployment fields.
    await designer.resource('bpmDesigns').update({ filterByTk: id, values: { version: 9, status: 'draft' } });
    expect((await app.db.getRepository('bpmDesigns').findOne({ filterByTk: id })).get('version')).toBe(2);
  });

  it('puts the deadlines of the properties panel in the process list on deploying (STORY-104)', async () => {
    const agent = await root();
    const task =
      '<zeebe:userTask /><zeebe:assignmentDefinition candidateGroups="manager" />' +
      '<zeebe:properties><zeebe:property name="persian-erp:deadline" value="P2D" /></zeebe:properties>';
    const { id } = (await agent.resource('bpmDesigns').create({ values: { xml: simpleModel({ task }) } })).body.data;
    expect((await agent.resource('bpmDesigns').deploy({ filterByTk: id })).status).toBe(200);
    const process = await app.db.getRepository('bpmProcesses').findOne({ filter: { key: 'leave_request' } });
    expect(process.get('deadlines')).toEqual({ approve: 'P2D' });
  });

  it('keeps a model with errors from the engine', async () => {
    const agent = await root();
    const { id } = (await agent.resource('bpmDesigns').create({ values: { xml: simpleModel({ task: '' }) } })).body.data;
    const res = await agent.resource('bpmDesigns').deploy({ filterByTk: id });
    expect(res.status).toBe(400);
    expect(errorOf(res)).toBe('The model has 2 errors; fix them before deploying it');
    expect(deployed).toEqual([]);
    expect(await app.db.getRepository('bpmEvents').count()).toBe(0);
  });
});
