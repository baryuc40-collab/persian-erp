import { createMockServer, MockServer } from '@nocobase/test';
import { BpmEngine, BpmEngineError, MigrationPlan, MigrationResult, ProcessDefinition } from '../engine';
import { autoMapping, enginePairs, instanceProblems, mappingProblems, parseModel } from '../migration';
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

  it('reads the name of a message that comes after the process, as bpmn-js writes it', () => {
    const after = model(false)
      .replace('  <bpmn:message id="m1" name="payment-received" />\n', '')
      .replace('</bpmn:process>', '</bpmn:process>\n  <bpmn:message id="m1" name="payment-received" />');
    expect(after.indexOf('<bpmn:message ')).toBeGreaterThan(after.indexOf('</bpmn:process>'));
    expect(parseModel(after, 'purchase_request').find((e) => e.id === 'paid')).toMatchObject({
      messageName: 'payment-received',
    });
  });

  it("gives the engine the pairs without a problem, and with them the ones inside them; Operaton's need it", () => {
    const pairs = [
      ...autoMapping(source, target),
      // A problem: the target runs one after another.
      { source: 'inventory', target: 'stock' },
    ];
    const problems = mappingProblems(source, target, pairs, 2);
    // The boundary event's step has no pair, so its own pair has a problem; the sub-process is fine.
    expect(enginePairs(source, pairs, problems).map((pair) => pair.source)).toEqual([
      'start',
      'check',
      'check_start',
      'paid',
      'end',
    ]);
    // A sub-process left out takes the pairs inside it along.
    const noCheck = mappingProblems(source, target, pairs, 2);
    noCheck.set('check', [{ message: 'x', values: {} }]);
    expect(enginePairs(source, pairs, noCheck).map((pair) => pair.source)).toEqual(['start', 'end']);
    // A boundary event goes with its step; a multi-instance pair says so.
    const both = [
      { source: 'approve', target: 'manager_approval' },
      { source: 'late', target: 'late' },
    ];
    expect(enginePairs(source, both, mappingProblems(source, target, both, 2))).toEqual(both);
    const list = [
      { source: 'check', target: 'check' },
      { source: 'inventory', target: 'inventory' },
    ];
    expect(enginePairs(source, list, new Map())).toEqual([
      { source: 'check', target: 'check' },
      { source: 'inventory', target: 'inventory', multiInstance: true },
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
  // Instances the engine shows on version 2, suspended ones and one it does not answer for.
  let onTarget: string[];
  let suspended: Set<string>;
  let unanswered: string | null;
  let migrateWith: (
    plan: MigrationPlan,
    ids: string[],
    progress?: (results: MigrationResult[]) => Promise<void>,
  ) => Promise<{ batchId: string | null; results: MigrationResult[] }>;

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
    onTarget = [];
    suspended = new Set();
    unanswered = null;
    migrateWith = async () => ({ batchId: 'batch-1', results: [] });
    // Four open instances of version 1: three wait at the manager's approval, one inside the check.
    active = new Map([
      ['pi-1', ['purchase_request', 'approve']],
      ['pi-2', ['approve']],
      ['pi-3', ['approve']],
      ['pi-4', ['check', 'inventory']],
    ]);
    const engine: Partial<BpmEngine> = {
      listVersions: async () => definitions,
      getModel: async (id) => model(id === 'def-2'),
      versionInstances: async (id) =>
        (id === 'def-1' ? [...active.keys()].filter((key) => !onTarget.includes(key)) : onTarget).map((instanceId) => ({
          instanceId,
          suspended: suspended.has(instanceId),
        })),
      activeElements: async (id) => {
        if (id === unanswered)
          throw new BpmEngineError('The BPMN engine cannot be reached: {{reason}}', { reason: 'timeout' });
        return active.get(id) ?? [];
      },
      migrate: async (plan, ids, progress) => {
        migrated.push({ plan, ids });
        return migrateWith(plan, ids, progress);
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
    await bpm.versions.idle();
    await app.destroy();
  });

  const migration = async (id: number) =>
    (await app.db.getRepository('bpmMigrations').findOne({ filterByTk: id })).toJSON();
  const pairsOf = (planned) => [...planned.body.data.mappings, { source: 'approve', target: 'manager_approval' }];
  const move = async (agent, values: Record<string, unknown> = {}) => {
    const planned = await agent
      .resource('bpm')
      .migrationPlan({ values: { processId, source: 'def-1', target: 'def-2' } });
    return agent
      .resource('bpm')
      .migrate({ values: { processId, source: 'def-1', target: 'def-2', mappings: pairsOf(planned), ...values } });
  };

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
    // The answer comes first; the engine's part goes on after it.
    expect(run.body.data).toMatchObject({ status: 'running', total: 4, skipped: 1 });
    await bpm.versions.idle();
    expect(migrated).toHaveLength(1);
    expect(migrated[0].ids).toEqual(['pi-1', 'pi-2', 'pi-3']);
    expect(migrated[0].plan).toMatchObject({ sourceDefinitionId: 'def-1', targetDefinitionId: 'def-2' });
    expect(migrated[0].plan.mappings).toContainEqual({ source: 'approve', target: 'manager_approval' });
    expect((await migration(run.body.data.id)).batchId).toBe('batch-1');
    // A second move of the same version waits for this one.
    const again = await agent
      .resource('bpm')
      .migrate({ values: { processId, source: 'def-1', target: 'def-2', mappings } });
    expect(again.status).toBe(409);
    expect(errorOf(again)).toBe('Instances of version 1 are moving now; wait until that move ends');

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

    // The history of each instance says who moved it, or why it stayed.
    const history = await app.db.getRepository('bpmHistory').find({ filter: { kind: 'migrate' }, sort: ['id'] });
    expect(history.map((entry) => [entry.get('instanceId'), entry.get('detail').ok])).toEqual([
      ['pi-1', true],
      ['pi-2', true],
      ['pi-3', false],
    ]);
    expect(history[0].get('userId')).toBeTruthy();
    expect(history[2].get('reason')).toBe('Expected to migrate process instance but it has an incident');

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

    // Two at once: neither is lost.
    await Promise.all([
      agent.resource('bpm').stopVersion({ values: { processId, version: 2, stopped: true } }),
      agent.resource('bpm').stopVersion({ values: { processId, version: 1, stopped: false } }),
    ]);
    const after = await app.db.getRepository('bpmProcesses').findOne({ filterByTk: processId });
    expect(after.get('stoppedVersions')).toEqual([2]);
  });

  it('lets a role with the BPM snippet see the versions, stop one and move instances', async () => {
    await app.db.getRepository('roles').create({ values: { name: 'process_admin', snippets: ['pm.bpm'] } });
    const user = await app.db.getRepository('users').create({ values: { nickname: 'pm', roles: ['process_admin'] } });
    const pm = await app.agent().login(user, 'process_admin');
    expect((await pm.resource('bpm').versions({ values: { processId } })).status).toBe(200);
    const planned = await pm.resource('bpm').migrationPlan({ values: { processId, source: 'def-1', target: 'def-2' } });
    expect(planned.status).toBe(200);
    const values = { processId, source: 'def-1', target: 'def-2', mappings: pairsOf(planned) };
    expect((await pm.resource('bpm').migrationPreview({ values })).status).toBe(200);
    expect((await pm.resource('bpm').migrate({ values })).status).toBe(200);
    expect((await pm.resource('bpm').stopVersion({ values: { processId, version: 1, stopped: true } })).status).toBe(
      200,
    );
    expect((await pm.resource('bpmMigrations').list()).status).toBe(200);
    // A member without it sees none of it.
    const member = await app
      .agent()
      .login(await app.db.getRepository('users').create({ values: { nickname: 'm' } }), 'member');
    expect((await member.resource('bpm').versions({ values: { processId } })).status).toBe(403);
  });

  it('moves the instances one by one on Operaton, after the answer, leaving out the pairs with a problem', async () => {
    await app.db.getRepository('bpmSettings').update({ filterByTk: 1, values: { engine: 'operaton' } });
    let halfway = null;
    migrateWith = async (plan, ids, progress) => {
      await progress([{ instanceId: 'pi-1', ok: true, error: null }]);
      halfway = await migration(1);
      return {
        batchId: null,
        results: [
          { instanceId: 'pi-1', ok: true, error: null },
          { instanceId: 'pi-2', ok: true, error: null },
          { instanceId: 'pi-3', ok: false, error: 'ENGINE-23001 the plan is not valid' },
        ],
      };
    };
    const agent = await root();
    // «inventory» runs for a list another way in version 2: its pair has a problem.
    const planned = await agent
      .resource('bpm')
      .migrationPlan({ values: { processId, source: 'def-1', target: 'def-2' } });
    const mappings = [...pairsOf(planned), { source: 'inventory', target: 'stock' }];
    const run = await agent
      .resource('bpm')
      .migrate({ values: { processId, source: 'def-1', target: 'def-2', mappings } });
    expect(run.body.data).toMatchObject({ id: 1, status: 'running', batchId: null });
    await bpm.versions.idle();
    expect(halfway).toMatchObject({ status: 'running', migrated: 1 });
    expect(migrated[0].plan.mappings.map((pair) => pair.source)).not.toContain('inventory');
    expect(migrated[0].plan.mappings.map((pair) => pair.source)).toContain('check_start');
    expect(await migration(1)).toMatchObject({ status: 'partial', migrated: 2, failed: 1, skipped: 1 });
    const left = (await migration(1)).results.find((item) => item.instanceId === 'pi-4');
    expect(left.error).toMatch(/parallel or one after another/);
    expect((await events('instance.migrate')).map((e) => e.instanceId)).toEqual(['pi-1', 'pi-2', 'pi-3']);
  });

  it('looks at the versions of the instances after an unclear answer of Camunda 8', async () => {
    migrateWith = async () => {
      throw new BpmEngineError('The BPMN engine cannot be reached: {{reason}}', { reason: 'timeout' });
    };
    const agent = await root();
    const run = await move(agent);
    await bpm.versions.idle();
    // The engine may be moving them: none failed yet.
    let row = await migration(run.body.data.id);
    expect(row).toMatchObject({
      status: 'running',
      migrated: 0,
      failed: 0,
      error: 'The BPMN engine cannot be reached: timeout',
    });
    expect(row.results.filter((item) => item.status === 'pending')).toHaveLength(3);

    bpm.versions.options.staleMs = 0;
    onTarget = ['pi-1', 'pi-2'];
    await new Promise((resolve) => setTimeout(resolve, 5));
    await bpm.versions.poll();
    row = await migration(run.body.data.id);
    expect(row).toMatchObject({ status: 'running', migrated: 2, failed: 0 });
    expect(row.checkedAt).toBeTruthy();

    // After the deadline the one still on version 1 did not move.
    bpm.versions.options.deadlineMs = 0;
    await new Promise((resolve) => setTimeout(resolve, 5));
    await bpm.versions.poll();
    row = await migration(run.body.data.id);
    expect(row).toMatchObject({ status: 'partial', migrated: 2, failed: 1 });
    expect(row.results.find((item) => item.instanceId === 'pi-3')).toMatchObject({
      status: 'failed',
      error: 'The BPMN engine cannot be reached: timeout',
    });
    expect((await events('instance.migrate')).map((e) => [e.instanceId, e.status])).toEqual([
      ['pi-1', 'ok'],
      ['pi-2', 'ok'],
      ['pi-3', 'error'],
    ]);
  });

  it('ends a move on Operaton that the app stopped in, by the versions of its instances', async () => {
    await app.db.getRepository('bpmSettings').update({ filterByTk: 1, values: { engine: 'operaton' } });
    migrateWith = async (plan, ids, progress) => {
      await progress([{ instanceId: 'pi-1', ok: true, error: null }]);
      throw new Error('the app stopped');
    };
    const agent = await root();
    const run = await move(agent);
    await bpm.versions.idle();
    expect(await migration(run.body.data.id)).toMatchObject({ status: 'running', migrated: 1 });
    // Nothing writes to it any more; Operaton is not eventual, so what its versions say now is final.
    bpm.versions.options.staleMs = 0;
    onTarget = ['pi-1', 'pi-2'];
    await new Promise((resolve) => setTimeout(resolve, 5));
    await bpm.versions.poll();
    const row = await migration(run.body.data.id);
    expect(row).toMatchObject({ status: 'partial', migrated: 2, failed: 1 });
    expect(row.results.find((item) => item.instanceId === 'pi-3').error).toBe('the app stopped');
  });

  it('leaves the migrations to the app instance that holds their lease, and writes each result once', async () => {
    const agent = await root();
    const run = await move(agent);
    await bpm.versions.idle();
    await bpm.versions.poll();
    await app.db
      .getModel('bpmLeases')
      .update(
        { holder: 'another-app-instance', expiresAt: new Date(Date.now() + 60000) },
        { where: { name: 'bpm-migrations' } },
      );
    batchDone = true;
    await bpm.versions.poll();
    expect(await migration(run.body.data.id)).toMatchObject({ status: 'running' });

    // Two writers at once: each instance is written once.
    const row = await app.db.getRepository('bpmMigrations').findOne({ filterByTk: run.body.data.id });
    const results = ['pi-1', 'pi-2'].map((instanceId) => ({ instanceId, ok: true, error: null }));
    const versions = bpm.versions as any;
    await Promise.all([versions.note(row, results), versions.note(row, results)]);
    expect((await events('instance.migrate')).map((e) => e.instanceId)).toEqual(['pi-1', 'pi-2']);

    await app.db.getModel('bpmLeases').update({ expiresAt: new Date(0) }, { where: { name: 'bpm-migrations' } });
    await bpm.versions.poll();
    expect(await migration(run.body.data.id)).toMatchObject({ status: 'partial', migrated: 2, failed: 1 });
    expect(await events('migration.finish')).toHaveLength(1);
  });

  it('tells why a suspended instance or one the engine does not answer for stays, and checks the first of many', async () => {
    suspended = new Set(['pi-2']);
    unanswered = 'pi-3';
    bpm.versions.options.maxInstances = 3;
    const agent = await root();
    const planned = await agent
      .resource('bpm')
      .migrationPlan({ values: { processId, source: 'def-1', target: 'def-2' } });
    const values = { processId, source: 'def-1', target: 'def-2', mappings: pairsOf(planned) };
    const preview = (await agent.resource('bpm').migrationPreview({ values })).body.data;
    expect(preview.total).toBe(3);
    expect(preview.notes[0]).toBe('Only the first 3 of 4 open instances are checked; move them, then preview the rest');
    expect(preview.migratable.map((item) => item.instanceId)).toEqual(['pi-1']);
    expect(preview.blocked).toEqual([
      expect.objectContaining({ instanceId: 'pi-2', reasons: ['The instance is suspended; resume it, then move it'] }),
      expect.objectContaining({
        instanceId: 'pi-3',
        reasons: ['The engine did not say where the instance waits: The BPMN engine cannot be reached: timeout'],
      }),
    ]);
    // The move takes the instances the page chose, and no more than the limit.
    const many = await agent
      .resource('bpm')
      .migrate({ values: { ...values, instanceIds: ['pi-1', 'pi-2', 'pi-3', 'pi-4'] } });
    expect(many.status).toBe(400);
    expect(errorOf(many)).toBe('At most 3 instances move at once; choose fewer');
    const run = await agent.resource('bpm').migrate({ values: { ...values, instanceIds: ['pi-1'] } });
    expect(run.body.data).toMatchObject({ total: 1, skipped: 0 });
    await bpm.versions.idle();
    expect(migrated.map((call) => call.ids)).toEqual([['pi-1']]);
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
