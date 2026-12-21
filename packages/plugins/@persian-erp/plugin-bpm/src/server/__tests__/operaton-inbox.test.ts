import http from 'http';
import { AddressInfo } from 'net';
import { OperatonEngine } from '../operaton';

// The task inbox on Operaton reads a list of tasks in a fixed number of requests, however many tasks there are; it
// asked for the candidate groups and the instance of each task on its own before. A stand-in for Operaton's REST API
// counts them.

const TASKS = 25;
let server: http.Server;
let url: string;
let requests: string[];

const task = (i: number) => ({
  id: `task-${i}`,
  name: 'تأیید مدیر',
  taskDefinitionKey: 'approve',
  processDefinitionId: `purchase_request:${(i % 2) + 1}:def`,
  processInstanceId: `pi-${i}`,
  assignee: i % 5 === 0 ? '7' : null,
  created: '2026-12-20T08:00:00.000+0000',
  due: null,
});
// Odd tasks are the manager's, even ones finance's; every third one is the clerk's too.
const groupsOf = (i: number) => [i % 2 ? 'purchase_manager' : 'purchase_finance', ...(i % 3 ? [] : ['clerk'])];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const path = (req.url || '').replace(/^\/engine-rest/, '');
      requests.push(`${req.method} ${path.replace(/\?.*$/, '')}`);
      const body = raw ? JSON.parse(raw) : {};
      const all = Array.from({ length: TASKS }, (_, i) => i);
      let answer: unknown = null;
      let match: RegExpExecArray | null;
      if (req.method === 'POST' && path === '/task') {
        let found = all;
        if (body.taskIdIn) found = found.filter((i) => body.taskIdIn.includes(`task-${i}`));
        if (body.candidateGroup) {
          found = found.filter((i) => groupsOf(i).includes(body.candidateGroup));
          if (!body.includeAssignedTasks) found = found.filter((i) => !task(i).assignee);
        }
        answer = found.map(task);
      } else if (req.method === 'POST' && path === '/process-instance') {
        answer = (body.processInstanceIds as string[]).map((id) => ({
          id,
          businessKey: `purchase_requests:${id.slice(3)}`,
        }));
      } else if ((match = /^\/process-definition\/([^/?]+)$/.exec(path))) {
        const id = decodeURIComponent(match[1]);
        answer = { id, key: 'purchase_request', name: 'درخواست خرید', version: Number(id.split(':')[1]) };
      } else if ((match = /^\/task\/task-(\d+)\/identity-links/.exec(path))) {
        answer = groupsOf(Number(match[1])).map((groupId) => ({ type: 'candidate', groupId, userId: null }));
      } else if ((match = /^\/task\/task-(\d+)$/.exec(path)) && Number(match[1]) < TASKS) {
        answer = task(Number(match[1]));
      }
      res.writeHead(answer === null ? 404 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(answer ?? { message: 'not found' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  requests = [];
});

describe('Operaton task inbox', () => {
  it('lists the tasks of a user in a few requests, not some for each task', async () => {
    const engine = new OperatonEngine({ url });
    const tasks = await engine.listUserTasks({ candidateGroups: ['purchase_manager', 'clerk'], assignee: '7' });
    expect(tasks).toHaveLength(TASKS);
    // The list, the instances, two definitions, and one query for each of the two groups.
    expect(requests.sort()).toEqual(
      [
        'POST /task',
        'POST /process-instance',
        'GET /process-definition/purchase_request%3A1%3Adef',
        'GET /process-definition/purchase_request%3A2%3Adef',
        'POST /task',
        'POST /task',
      ].sort(),
    );
    const byId = new Map(tasks.map((t) => [t.id, t]));
    expect(byId.get('task-3')).toMatchObject({
      processKey: 'purchase_request',
      processName: 'درخواست خرید',
      businessKey: 'purchase_requests:3',
      candidateGroups: ['purchase_manager', 'clerk'],
    });
    // Of the groups asked for, the ones the task has; an assigned task keeps its groups.
    expect(byId.get('task-4').candidateGroups).toEqual([]);
    expect(byId.get('task-5')).toMatchObject({ assignee: '7', candidateGroups: ['purchase_manager'] });
    expect(byId.get('task-6').candidateGroups).toEqual(['clerk']);

    // The definitions are kept: a second list needs no more of them.
    requests = [];
    await engine.listUserTasks({ candidateGroups: ['purchase_manager'] });
    expect(requests.filter((r) => r.includes('/process-definition/'))).toEqual([]);
    expect(requests).toHaveLength(3);
  });

  it('reads one task with all its candidate groups', async () => {
    const engine = new OperatonEngine({ url });
    expect(await engine.getUserTask('task-3')).toMatchObject({
      id: 'task-3',
      businessKey: 'purchase_requests:3',
      candidateGroups: ['purchase_manager', 'clerk'],
    });
    expect(await engine.getUserTask('task-99')).toBeNull();
  });

  it('lists the tasks of a business key with all their candidate groups', async () => {
    const engine = new OperatonEngine({ url });
    const tasks = await engine.listUserTasks({ businessKey: 'purchase_requests:3' });
    expect(tasks.find((t) => t.id === 'task-6').candidateGroups).toEqual(['purchase_finance', 'clerk']);
  });
});
