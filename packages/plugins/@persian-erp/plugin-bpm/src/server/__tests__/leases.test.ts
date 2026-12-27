import { createMockServer, MockServer } from '@nocobase/test';
import { BpmEngine } from '../engine';
import { BpmLeases } from '../leases';
import PluginBpmServer from '../plugin';

// The timed work of the plugin in a cluster: the look for changed instances, the monitoring round and the nightly
// cleanup each run on one app instance, the one that holds its lease in bpmLeases. A second BpmLeases with its own
// holder stands for a second app instance on the same database.

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('bpm leases', () => {
  let app: MockServer;
  let bpm: PluginBpmServer;
  let other: BpmLeases;
  let looks: Date[];
  let versions: number;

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
    other = new BpmLeases(bpm);
    looks = [];
    versions = 0;
    const engine: Partial<BpmEngine> = {
      changedInstances: async (keys, since) => {
        looks.push(since);
        return [];
      },
      version: async () => {
        versions++;
        return '8.8.0';
      },
      health: async () => 'UP',
      listIncidents: async () => [],
    };
    bpm.createEngine = () => engine as BpmEngine;
    await app.db
      .getRepository('bpmSettings')
      .create({ values: { id: 1, engine: 'camunda8', url: 'http://camunda:8080' } });
    await app.db.getRepository('bpmProcesses').create({
      values: { builder: 'camunda', key: 'purchase_request', title: 'purchase_request' },
    });
  });

  afterEach(async () => {
    delete process.env.BPM_WORKER;
    await app.destroy();
  });

  it('gives a lease to one instance until it runs out or is given up', async () => {
    expect(other.holder).not.toBe(bpm.leases.holder);
    expect(await bpm.leases.hold('job', 60000)).toBe(true);
    // Kept by its holder, refused to the other one.
    expect(await bpm.leases.hold('job', 60000)).toBe(true);
    expect(await other.hold('job', 60000)).toBe(false);
    await bpm.leases.release('job');
    expect(await other.hold('job', 50)).toBe(true);
    expect(await bpm.leases.hold('job', 60000)).toBe(false);
    // The holder stopped renewing it: the lease runs out and the next instance takes it.
    await sleep(100);
    expect(await bpm.leases.hold('job', 60000)).toBe(true);
    // Two instances that ask at once for a lease nobody has: one gets it.
    const both = await Promise.all([bpm.leases.hold('new', 60000), other.hold('new', 60000)]);
    expect(both.filter(Boolean)).toHaveLength(1);
  });

  it('can only be read through the API', async () => {
    const admin = await app.db.getRepository('users').findOne({ filter: { 'roles.name': 'root' } });
    const agent = await app.agent().login(admin, 'root');
    await bpm.leases.hold('job', 60000);
    const list = await agent.resource('bpmLeases').list();
    expect(list.status).toBe(200);
    const res = await agent.resource('bpmLeases').destroy({ filterByTk: 'job' });
    expect(res.status).toBe(403);
  });

  it('looks for changed instances on the instance that holds the lease, and the next one takes over', async () => {
    expect(await other.hold('registry.sync', bpm.registry.leaseMs)).toBe(true);
    const now = new Date();
    expect(await bpm.registry.round(now)).toBeNull();
    expect(looks).toEqual([]);

    // The holder stops: the look moves here, back over the time its lease may have run out.
    await other.release('registry.sync');
    const later = new Date(now.getTime() + 5000);
    expect(await bpm.registry.round(later)).toBe(0);
    expect(looks).toHaveLength(1);
    expect(looks[0].getTime()).toBe(now.getTime() - bpm.registry.leaseMs - bpm.registry.options.overlapMs);
    expect(await other.hold('registry.sync', bpm.registry.leaseMs)).toBe(false);
  });

  it('runs the monitoring round on one instance, so the alerts are raised once', async () => {
    expect(await bpm.monitor.round()).toBe(true);
    const asked = versions;
    expect(asked).toBeGreaterThan(0);
    // A second instance with its own monitor leaves the round alone while the lease is held.
    const leases = bpm.leases;
    bpm.leases = other;
    try {
      expect(await bpm.monitor.round()).toBe(false);
    } finally {
      bpm.leases = leases;
    }
    expect(versions).toBe(asked);
  });

  it('runs the nightly work on the first instance whose timer fires, once a night', async () => {
    let reconciled = 0;
    bpm.registry.reconcile = async () => {
      reconciled++;
      return { read: 0, missing: 0 };
    };
    expect(await bpm.nightly()).toBe(true);
    const leases = bpm.leases;
    bpm.leases = other;
    try {
      expect(await bpm.nightly()).toBe(false);
    } finally {
      bpm.leases = leases;
    }
    expect(reconciled).toBe(1);
  });
});
