import { createMockServer, MockServer } from '@nocobase/test';
import { BpmEngine, MigrationPlan, MigrationResult, ProcessDefinition } from '../engine';
import { autoMapping, instanceProblems, mappingProblems, parseModel } from '../migration';
import PluginBpmServer from '../plugin';

// The versions of a process and the migration of its instances (STORY-105), with two versions of a model and a
// stand-in engine whose batch moves all but one instance.

const errorOf = (res) => res.body.errors?.[0]?.message as string;

const model = (second: boolean) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:zeebe="http://camunda.org/schema/zeebe/1.0" id="defs">
  <bpmn:message id="m1" name="payment-received" />
  <bpmn:process id="purchase_request" name="درخواست خرید" isExecutable="true">
    <bpmn:startEvent id="start" />
    <bpmn:sequenceFlow id="f1" sourceRef="start" targetRef="${second ? 'manager_approval' : 'approve'}" />
    <bpmn:userTask id="${second ? 'manager_approval' : 'approve'}" name="تأیید مدیر">
      <bpmn:extensionElements><zeebe:userTask /></bpmn:extensionElements>
    </bpmn:userTask>
    <bpmn:boundaryEvent id="late" name="دیرکرد" attachedToRef="${second ? 'manager_approval' : 'approve'}">
      <bpmn:timerEventDefinition><bpmn:timeDuration>P2D</bpmn:timeDuration></bpmn:timerEventDefinition>
    </bpmn:boundaryEvent>
    <bpmn:sequenceFlow id="f2" sourceRef="${second ? 'manager_approval' : 'approve'}" targetRef="check" />
    <bpmn:subProcess id="check" name="بررسی">
      <bpmn:startEvent id="check_start" />
      <bpmn:serviceTask id="${second ? 'stock' : 'inventory'}" name="موجودی">
        <bpmn:multiInstanceLoopCharacteristics isSequential="${second ? 'true' : 'false'}" />
      </bpmn:serviceTask>
      <bpmn:intermediateCatchEvent id="paid" name="پرداخت">
        <bpmn:messageEventDefinition messageRef="m1" />
      </bpmn:intermediateCatchEvent>
    </bpmn:subProcess>
    ${second ? '<bpmn:userTask id="archive" name="بایگانی" />' : '<bpmn:serviceTask id="archive" name="بایگانی" />'}
    <!-- <bpmn:userTask id="commented" /> -->
    <bpmn:endEvent id="end" />
  </bpmn:process>
</bpmn:definitions>`;

describe('bpm migration pairs', () => {
  const source = parseModel(model(false), 'purchase_request');
  const target = parseModel(model(true), 'purchase_request');

  it('reads the elements of a model with their kind, scope and events', () => {
    expect(source.map((e) => e.id)).toEqual([
      'start',
      'approve',
      'late',
      'check',
      'check_start',
      'inventory',
      'paid',
      'archive',
      'end',
    ]);
    expect(source.find((e) => e.id === 'approve')).toMatchObject({
      type: 'userTask',
      name: 'تأیید مدیر',
      userTask: 'camunda',
      incoming: 1,
    });
    expect(source.find((e) => e.id === 'late')).toMatchObject({ attachedTo: 'approve', event: 'timer' });
    expect(source.find((e) => e.id === 'inventory')).toMatchObject({ parent: 'check', multiInstance: 'parallel' });
    expect(source.find((e) => e.id === 'paid')).toMatchObject({ event: 'message', messageName: 'payment-received' });
  });

  it('pairs the same IDs of the same kind, and tells what a pair by hand breaks', () => {
    const auto = autoMapping(source, target);
    // archive changed its kind and approve its ID, so neither is paired.
    expect(auto.map((pair) => pair.source)).toEqual(['start', 'late', 'check', 'check_start', 'paid', 'end']);
    const problems = mappingProblems(
      source,
      target,
      [...auto, { source: 'inventory', target: 'stock' }, { source: 'archive', target: 'archive' }],
      2,
    );
    // The boundary event is on approve, whose pair is missing.
    expect(problems.get('late')[0].message).toMatch(/boundary event/);
    expect(problems.get('inventory')[0].message).toMatch(/parallel or one after another/);
    expect(problems.get('archive')[0].message).toMatch(/not the same kind of step/);
    expect(problems.has('paid')).toBe(false);

    const fixed = [...auto, { source: 'approve', target: 'manager_approval' }];
    const fixedProblems = mappingProblems(source, target, fixed, 2);
    expect(fixedProblems.size).toBe(0);
    expect(instanceProblems(['approve'], source, target, fixed, fixedProblems, 2)).toEqual([]);
    expect(instanceProblems(['check', 'inventory'], source, target, fixed, fixedProblems, 2)).toEqual([
      { message: 'The step «{{step}}» has no pair in version {{version}}', values: { step: 'موجودی', version: 2 } },
    ]);
  });
});

describe('bpm versions and migration', () => {
  let app: MockServer;
  let bpm: PluginBpmServer;
  let processId: number;
  let migrated: { plan: MigrationPlan; ids: string[] }[];
  let batchDone: boolean;
  let starts: string[];
  let active: Map<string, string[]>;

  const definitions: ProcessDefinition[] = [
    { id: 'def-2', key: 'purchase_request', name: 'درخواست خرید', version: 2, deploymentId: '' },
    { id: 'def-1', key: 'purchase_request', name: 'درخواست خرید', version: 1, deploymentId: '' },
  ];
  const events = async (event: string) =>
    (await app.db.getRepository('bpmEvents').find({ filter: { event }, sort: ['id'] })).map((row) => row.toJSON());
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
        'workflow',
        PluginBpmServer,
      ],
      acl: true,
    });
    bpm = app.pm.get(PluginBpmServer) as PluginBpmServer;
    migrated = [];
    batchDone = false;
    starts = [];
    // Four open instances of version 1: three wait at the manager's approval, one inside the check.
    active = new Map([
      ['pi-1', ['purchase_request', 'approve']],
      ['pi-2', ['approve']],
      ['pi-3', ['approve']],
      ['pi-4', ['check', 'inventory']],
    ]);
    const engine: Partial<BpmEngine> = {
      processVersions: async () => definitions,
      getModel: async (id) => model(id === 'def-2'),
      versionInstances: async (id) => (id === 'def-1' ? [...active.keys()] : []),
      activeElements: async (id) => active.get(id) ?? [],
      migrate: async (plan, ids) => {
        migrated.push({ plan, ids });
        return { batchId: 'batch-1', results: [] };
      },
      // The engine moves all but pi-3, whose task has an incident.
      migrationBatch: async () => ({
        done: batchDone,
        results: (batchDone ? migrated[0].ids : migrated[0].ids.slice(0, 1)).map(
          (instanceId): MigrationResult =>
            instanceId === 'pi-3'
              ? { instanceId, ok: false, error: 'Expected to migrate process instance but it has an incident' }
              : { instanceId, ok: true, error: null },
        ),
      }),
      start: async (processKey, businessKey) => {
        starts.push(businessKey);
        return { instanceId: `new-${starts.length}`, created: true };
      },
      getInstance: async () => null,
    };
    bpm.createEngine = () => engine as BpmEngine;
    await app.db
      .getRepository('bpmSettings')
      .create({ values: { id: 1, engine: 'camunda8', url: 'http://camunda:8080' } });
    const row = await app.db
      .getRepository('bpmProcesses')
      .create({ values: { builder: 'camunda', key: 'purchase_request', title: 'درخواست خرید' } });
    processId = row.get('id');
    for (const [instanceId, version] of [
      ['pi-1', 1],
      ['pi-2', 1],
      ['pi-3', 1],
      ['pi-4', 1],
      ['pi-9', 2],
    ] as const) {
      await app.db.getRepository('bpmInstances').create({
        values: {
          builder: 'camunda',
          processId,
          processKey: 'purchase_request',
          instanceId,
          version,
          businessKey: `purchase_requests:${instanceId}`,
          status: 'active',
        },
      });
    }
  });

  afterEach(async () => {
    delete process.env.BPM_WORKER;
    await app.destroy();
  });

  it('lists the versions with their open instances', async () => {
    const agent = await root();
    const res = await agent.resource('bpm').versions({ values: { processId } });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      builder: 'camunda',
      migratable: true,
      versions: [
        { definitionId: 'def-2', version: 2, name: 'درخواست خرید', latest: true, stopped: false, open: 1 },
        { definitionId: 'def-1', version: 1, name: 'درخواست خرید', latest: false, stopped: false, open: 4 },
      ],
    });
  });

  it('pairs the steps, previews with reasons and moves the instances in a batch', async () => {
    const agent = await root();
    const plan = await agent.resource('bpm').migrationPlan({ values: { processId, source: 'def-1', target: 'def-2' } });
    expect(plan.status).toBe(200);
    // The manager's approval has a new ID, so it is not paired; its boundary event cannot stay on it.
    expect(plan.body.data.mappings.map((pair) => pair.source)).not.toContain('approve');
    expect(plan.body.data.problems.late).toHaveLength(1);

    const mappings = [...plan.body.data.mappings, { source: 'approve', target: 'manager_approval' }];
    const preview = await agent
      .resource('bpm')
      .migrationPreview({ values: { processId, source: 'def-1', target: 'def-2', mappings } });
    expect(preview.status).toBe(200);
    expect(preview.body.data.total).toBe(4);
    expect(preview.body.data.migratable.map((item) => item.instanceId)).toEqual(['pi-1', 'pi-2', 'pi-3']);
    expect(preview.body.data.migratable[0]).toMatchObject({ businessKey: 'purchase_requests:pi-1', reasons: [] });
    expect(preview.body.data.blocked).toEqual([
      {
        instanceId: 'pi-4',
        businessKey: 'purchase_requests:pi-4',
        steps: ['بررسی', 'موجودی'],
        reasons: ['The step «موجودی» has no pair in version 2'],
      },
    ]);
    expect(preview.body.data.notes).toHaveLength(2);

    const run = await agent
      .resource('bpm')
      .migrate({ values: { processId, source: 'def-1', target: 'def-2', mappings } });
    expect(run.status).toBe(200);
    expect(run.body.data).toMatchObject({ status: 'running', batchId: 'batch-1', total: 4, skipped: 1 });
    expect(migrated).toHaveLength(1);
    expect(migrated[0].ids).toEqual(['pi-1', 'pi-2', 'pi-3']);
    expect(migrated[0].plan).toMatchObject({ sourceDefinitionId: 'def-1', targetDefinitionId: 'def-2' });
    expect(migrated[0].plan.mappings).toContainEqual({ source: 'approve', target: 'manager_approval' });

    // The batch runs: the first result comes, then the rest.
    await bpm.versions.poll();
    let row = (await app.db.getRepository('bpmMigrations').findOne({ filterByTk: run.body.data.id })).toJSON();
    expect(row).toMatchObject({ status: 'running', migrated: 1, failed: 0 });
    batchDone = true;
    await bpm.versions.poll();
    row = (await app.db.getRepository('bpmMigrations').findOne({ filterByTk: run.body.data.id })).toJSON();
    expect(row).toMatchObject({ status: 'partial', migrated: 2, failed: 1, skipped: 1 });
    expect(row.finishedAt).toBeTruthy();
    expect(row.results.find((item) => item.instanceId === 'pi-4')).toMatchObject({
      status: 'skipped',
      error: 'The step «موجودی» has no pair in version 2',
    });

    // Each instance once in the connection log, the failed one with the engine's message.
    const logged = await events('instance.migrate');
    expect(logged.map((e) => [e.instanceId, e.status])).toEqual([
      ['pi-1', 'ok'],
      ['pi-2', 'ok'],
      ['pi-3', 'error'],
    ]);
    expect(logged[0].userId).toBeTruthy();
    expect(logged[2]).toMatchObject({
      businessKey: 'purchase_requests:pi-3',
      error: 'Expected to migrate process instance but it has an incident',
      detail: { from: 1, to: 2, batchId: 'batch-1' },
    });
    expect(await events('migration.finish')).toHaveLength(1);

    // The failure shows on the monitoring page.
    const failures = await agent.resource('bpm').failures();
    expect(failures.body.data.items).toContainEqual(
      expect.objectContaining({
        kind: 'migration',
        instanceId: 'pi-3',
        processTitle: 'درخواست خرید',
        message: 'Expected to migrate process instance but it has an incident',
      }),
    );

    // The rows are the plugin's.
    const write = await agent.resource('bpmMigrations').destroy({ filterByTk: row.id });
    expect(write.status).toBe(403);
  });

  it('refuses a move with no instance to move, or two pairs for one step', async () => {
    const agent = await root();
    const none = await agent
      .resource('bpm')
      .migrate({ values: { processId, source: 'def-1', target: 'def-2', mappings: [] } });
    expect(none.status).toBe(400);
    expect(errorOf(none)).toBe('No instance of version 1 can move with these pairs');
    const twice = await agent.resource('bpm').migrationPreview({
      values: {
        processId,
        source: 'def-1',
        target: 'def-2',
        mappings: [
          { source: 'approve', target: 'manager_approval' },
          { source: 'approve', target: 'archive' },
        ],
      },
    });
    expect(twice.status).toBe(400);
    const same = await agent.resource('bpm').migrationPlan({ values: { processId, source: 'def-1', target: 'def-1' } });
    expect(errorOf(same)).toBe('Choose two different versions of the process');
    expect(migrated).toHaveLength(0);
  });

  it('stops a version: no new start while it is the latest, its open instances run on', async () => {
    const agent = await root();
    const stop = await agent.resource('bpm').stopVersion({ values: { processId, version: 2, stopped: true } });
    expect(stop.status).toBe(200);
    expect(stop.body.data).toEqual({ stoppedVersions: [2] });
    const refused = await bpm.outbox.attempt({
      kind: 'start',
      processKey: 'purchase_request',
      businessKey: 'purchase_requests:7',
      variables: {},
    });
    expect(refused).toMatchObject({ ok: false, retry: false });
    expect(refused.message).toBe('Version 2 of درخواست خرید is stopped; it takes no new request');
    expect(starts).toEqual([]);

    // The stop stays out of an ordinary update of the process, and is logged with who did it.
    await agent.resource('bpmProcesses').update({ filterByTk: processId, values: { stoppedVersions: [] } });
    const versions = await agent.resource('bpm').versions({ values: { processId } });
    expect(versions.body.data.versions[0]).toMatchObject({ version: 2, stopped: true, open: 1 });
    expect((await events('version.stop'))[0]).toMatchObject({ processKey: 'purchase_request', detail: { version: 2 } });

    // Stopping only an older version leaves the starts alone.
    await agent.resource('bpm').stopVersion({ values: { processId, version: 2, stopped: false } });
    await agent.resource('bpm').stopVersion({ values: { processId, version: 1, stopped: true } });
    expect(
      await bpm.outbox.attempt({
        kind: 'start',
        processKey: 'purchase_request',
        businessKey: 'purchase_requests:8',
        variables: {},
      }),
    ).toMatchObject({ ok: true });
    expect(starts).toEqual(['purchase_requests:8']);
    const unknown = await agent.resource('bpm').stopVersion({ values: { processId, version: 9, stopped: true } });
    expect(unknown.status).toBe(404);
  });

  it('offers no move for a workflow of NocoBase: its runs end on their own version', async () => {
    const workflow = await app.db.getRepository('workflows').create({
      values: { title: 'مرخصی', enabled: true, type: 'collection', config: { mode: 1, collection: 'users' } },
    });
    const marked = await app.db
      .getRepository('bpmProcesses')
      .create({ values: { builder: 'nocobase', key: workflow.get('key'), title: 'مرخصی' } });
    const agent = await root();
    const res = await agent.resource('bpm').versions({ values: { processId: marked.get('id') } });
    expect(res.body.data).toMatchObject({
      builder: 'nocobase',
      migratable: false,
      versions: [{ version: 1, latest: true, stopped: false }],
    });
    const move = await agent.resource('bpm').migrationPlan({
      values: { processId: marked.get('id'), source: String(workflow.get('id')), target: 'x' },
    });
    expect(move.status).toBe(400);
    expect(errorOf(move)).toBe('A workflow of NocoBase cannot move its runs; each one ends on its own version');
  });
});
