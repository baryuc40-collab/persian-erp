import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from 'antd';
import React from 'react';
import { namesOf, stepOf } from '../bpmnElements';
import { ProcessPage, ProcessPageApi } from '../ProcessPage';
import { chain } from '../WorkflowCanvas';

// Settings > BPMN engine > Process diagram (STORY-097). bpmn-js needs a real browser to draw, so its viewer is a
// stand-in here that shows the badges it is given and lets a step be clicked. Without translations loaded the test
// sees the English keys.

vi.mock('../BpmnViewer', () => ({
  default: ({ steps, onSelect, selected }) => (
    <div data-testid="bpmn">
      {Object.entries(steps).map(([id, count]: [string, any]) => (
        <button key={id} data-selected={selected === id} onClick={() => onSelect(id)}>
          {`${id}:${count.active}/${count.late}/${count.incidents}`}
        </button>
      ))}
    </div>
  ),
}));

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="defs">
  <bpmn:process id="purchase_request" name="درخواست خرید">
    <bpmn:userTask id="approve" name="تأیید مدیر" />
    <bpmn:serviceTask id="order" />
  </bpmn:process>
</bpmn:definitions>`;
const processes = [
  { id: 1, title: 'درخواست خرید', key: 'purchase_request', builder: 'camunda' },
  { id: 2, title: 'مرخصی', key: 'wf-leave', builder: 'nocobase' },
];
const bpmnDiagram = (version: number) => ({
  process: { id: 1, title: 'درخواست خرید', builder: 'camunda', key: 'purchase_request' },
  versions: [
    { version: 2, id: 'def-2', current: true },
    { version: 1, id: 'def-1', current: false },
  ],
  version,
  bpmn: { xml: XML, hasLayout: version === 2 },
  nodes: null,
  steps:
    version === 2
      ? {
          approve: { active: 3, late: 1, incidents: 0, averageMs: 3600000 },
          order: { active: 0, late: 0, incidents: 2, averageMs: null },
        }
      : {},
  engineError: null,
});
const row = (id: number, step: string, more = {}) => ({
  id,
  instanceId: `pi-${id}`,
  businessKey: `purchase_requests:${id}`,
  requester: { id: 1, nickname: 'زهرا' },
  assignee: null,
  candidateGroups: [
    { name: 'purchase_manager', title: 'مدیر خرید' },
    { name: 'admin', title: '{{t("Admin")}}' },
  ],
  status: 'active',
  currentStep: step,
  currentStepId: step,
  startedAt: '2026-12-20T08:00:00.000Z',
  waitingMs: 2 * 3600000 + 5 * 60000,
  late: false,
  ...more,
});

function fakeApi(diagram: (params: any) => any) {
  const calls: { url: string; params: any }[] = [];
  const api: ProcessPageApi = {
    request: vi.fn(async ({ url, params }: { url: string; params?: any }) => {
      calls.push({ url, params });
      if (url === 'bpmProcesses:list') return { data: { data: processes } };
      if (url === 'bpm:processDiagram') return { data: { data: await diagram(params) } };
      if (url === 'bpm:processInstances') {
        const all = [
          row(1, 'approve', { late: true, assignee: { id: 2, nickname: 'مدیر' } }),
          row(2, 'order', { status: 'incident' }),
        ];
        const items = params.step ? all.filter((r) => r.currentStepId === params.step) : all;
        return { data: { data: { total: items.length, page: 1, pageSize: 20, items } } };
      }
      return { data: { data: null } };
    }),
  };
  return { api, calls };
}

const renderPage = (api: ProcessPageApi) =>
  render(
    <App>
      <ProcessPage api={api} />
    </App>,
  );

describe('Settings > BPMN engine > Process diagram', () => {
  beforeEach(() => window.history.replaceState(null, '', '/admin/settings/bpm/process'));

  it('shows the badges of the current version and the open instances of a clicked step', async () => {
    const { api, calls } = fakeApi((params) => bpmnDiagram(Number(params.version) || 2));
    renderPage(api);
    expect(await screen.findByText('approve:3/1/0')).toBeTruthy();
    expect(screen.getByText('order:0/0/2')).toBeTruthy();
    expect(calls.find((c) => c.url === 'bpm:processDiagram').params).toEqual({ processId: 1 });
    // The address names the process, so the page can be linked to.
    expect(window.location.search).toContain('process=1');

    // All open instances first, with the requester, the waiting time and the status.
    expect(await screen.findByText('purchase_requests:1')).toBeTruthy();
    expect(screen.getByText('purchase_requests:2')).toBeTruthy();
    expect(screen.getAllByText('زهرا').length).toBe(2);
    expect(screen.getAllByText('{{hours}} h {{minutes}} m').length).toBeGreaterThan(0);
    expect(screen.getByText('Late')).toBeTruthy();
    // Who it waits for: the person who took the task, else the titles of the roles that may take it.
    expect(screen.getByText('مدیر')).toBeTruthy();
    expect(screen.getByText('مدیر خرید، Admin')).toBeTruthy();

    fireEvent.click(screen.getByText('order:0/0/2'));
    await waitFor(() => expect(screen.queryByText('purchase_requests:1')).toBeNull());
    expect(screen.getByText('purchase_requests:2')).toBeTruthy();
    expect(calls.filter((c) => c.url === 'bpm:processInstances').pop().params).toMatchObject({
      processId: 1,
      version: 2,
      step: 'order',
    });
    expect(screen.getByText('Open instances at {{step}}')).toBeTruthy();
    // «order» has no average time; «approve» has one, shown by the title of its list.
    expect(screen.queryByText('Average time: {{time}}')).toBeNull();
    fireEvent.click(screen.getByText('approve:3/1/0'));
    expect(await screen.findByText('Average time: {{time}}')).toBeTruthy();

    fireEvent.click(screen.getByText('All steps'));
    expect(await screen.findByText('purchase_requests:2')).toBeTruthy();
    expect(screen.getByText('purchase_requests:1')).toBeTruthy();
  });

  it('lists the instances of the diagram on the page while another process loads', async () => {
    let answer: (value: unknown) => void;
    const { api, calls } = fakeApi((params) =>
      Number(params.processId) === 1
        ? bpmnDiagram(2)
        : new Promise((resolve) => {
            answer = () =>
              resolve({
                process: { id: 2, title: 'مرخصی', builder: 'nocobase', key: 'wf-leave' },
                versions: [{ version: 1, id: '10', current: true }],
                version: 1,
                bpmn: null,
                nodes: [{ id: '1', key: 'n1', title: 'تأیید مدیر', type: 'manual', upstreamId: null, branchIndex: null }],
                steps: {},
                engineError: null,
              });
          }),
    );
    renderPage(api);
    await screen.findByText('approve:3/1/0');
    await screen.findByText('purchase_requests:1');
    const process = screen.getAllByLabelText('Process')[0].closest('.ant-select').querySelector('.ant-select-selector');
    fireEvent.mouseDown(process);
    fireEvent.click(await screen.findByText('مرخصی (NocoBase workflow)', { selector: '.ant-select-item-option-content' }));
    // The diagram of the first process is gone, and so is its list.
    await waitFor(() => expect(screen.queryByTestId('bpmn')).toBeNull());
    await waitFor(() => expect(screen.queryByText('purchase_requests:1')).toBeNull());
    answer(null);
    await screen.findByTestId('workflow-node-n1');
    await waitFor(() =>
      expect(calls.filter((c) => c.url === 'bpm:processInstances').pop().params).toMatchObject({
        processId: 2,
        version: 1,
      }),
    );
    // Never the second process with the version of the first.
    expect(
      calls.filter((c) => c.url === 'bpm:processInstances' && c.params.processId === 2 && c.params.version !== 1),
    ).toEqual([]);
  });

  it('shows another version with its own numbers, and says when its model has no diagram', async () => {
    const { api, calls } = fakeApi((params) => bpmnDiagram(Number(params.version) || 2));
    renderPage(api);
    await screen.findByText('approve:3/1/0');
    const version = screen.getAllByLabelText('Version')[0].closest('.ant-select').querySelector('.ant-select-selector');
    fireEvent.mouseDown(version);
    fireEvent.click(await screen.findByText('Version {{version}}', { selector: '.ant-select-item-option-content' }));
    expect(
      await screen.findByText('This model has no diagram layout; open it in the process designer and save it'),
    ).toBeTruthy();
    expect(screen.queryByTestId('bpmn')).toBeNull();
    expect(calls.filter((c) => c.url === 'bpm:processDiagram').pop().params).toEqual({ processId: 1, version: 1 });
    expect(calls.filter((c) => c.url === 'bpm:processInstances').pop().params).toMatchObject({ version: 1 });
    expect(window.location.search).toContain('version=1');
  });

  it('shows the nodes of a NocoBase workflow with their badges, from the address', async () => {
    window.history.replaceState(null, '', '/admin/settings/bpm/process?process=2');
    const { api } = fakeApi(() => ({
      process: { id: 2, title: 'مرخصی', builder: 'nocobase', key: 'wf-leave' },
      versions: [{ version: 1, id: '10', current: true }],
      version: 1,
      bpmn: null,
      nodes: [
        { id: '1', key: 'n1', title: 'تأیید مدیر', type: 'manual', upstreamId: null, branchIndex: null },
        { id: '2', key: 'n2', title: 'ثبت', type: 'create', upstreamId: '1', branchIndex: null },
      ],
      steps: { n1: { active: 4, late: 2, incidents: 1, averageMs: null } },
      engineError: null,
    }));
    renderPage(api);
    const node = await screen.findByTestId('workflow-node-n1');
    expect(within(node).getByText('تأیید مدیر')).toBeTruthy();
    expect(node.querySelector('[data-kind="active"]').textContent).toBe('4');
    expect(node.querySelector('[data-kind="late"]').textContent).toBe('2');
    expect(node.querySelector('[data-kind="incidents"]').textContent).toBe('1');
    expect(screen.getByTestId('workflow-node-n2').querySelector('[data-kind]')).toBeNull();
    fireEvent.click(node);
    expect(await screen.findByText('Open instances at {{step}}')).toBeTruthy();
  });

  it('says when the engine does not answer, with the last numbers', async () => {
    const { api, calls } = fakeApi(() => ({
      ...bpmnDiagram(2),
      bpmn: null,
      engineError: 'The BPMN engine cannot be reached: ECONNREFUSED',
      names: { approve: 'تأیید مدیر' },
    }));
    renderPage(api);
    expect(await screen.findByText('The engine is not available; the numbers are from the last sync')).toBeTruthy();
    expect(screen.getByText('The BPMN engine cannot be reached: ECONNREFUSED')).toBeTruthy();
    // Each step with its name and badges, without the diagram; a step without a name shows its ID.
    const approve = screen.getByTestId('step-approve');
    expect(within(approve).getByText('تأیید مدیر')).toBeTruthy();
    expect(approve.querySelector('[data-kind="active"]').textContent).toBe('3');
    expect(approve.querySelector('[data-kind="late"]').textContent).toBe('1');
    expect(approve.querySelector('[data-kind="incidents"]')).toBeNull();
    const order = screen.getByTestId('step-order');
    expect(within(order).getByText('order')).toBeTruthy();
    expect(order.querySelector('[data-kind="incidents"]').textContent).toBe('2');
    fireEvent.click(order);
    await waitFor(() => expect(screen.queryByText('purchase_requests:1')).toBeNull());
    expect(calls.filter((c) => c.url === 'bpm:processInstances').pop().params).toMatchObject({ step: 'order' });
  });

  it('reads the steps and their names from the model', () => {
    expect(namesOf(XML).get('approve')).toBe('تأیید مدیر');
    expect(namesOf(XML).has('order')).toBe(false);
    expect(namesOf('<not xml').size).toBe(0);
    expect(stepOf({ id: 'approve', type: 'bpmn:UserTask' })).toBe('approve');
    expect(stepOf({ id: 'gw', type: 'bpmn:ExclusiveGateway' })).toBe('gw');
    expect(stepOf({ id: 'start', type: 'bpmn:StartEvent' })).toBe('start');
    // A label stands for its element; a pool, a lane, a flow or the background for none.
    expect(stepOf({ id: 'start_label', type: 'label', labelTarget: { id: 'start', type: 'bpmn:StartEvent' } })).toBe(
      'start',
    );
    expect(stepOf({ id: 'flow_label', type: 'label', labelTarget: { id: 'flow', type: 'bpmn:SequenceFlow' } })).toBe(
      null,
    );
    for (const type of ['bpmn:Participant', 'bpmn:Lane', 'bpmn:SequenceFlow', 'bpmn:Process', 'bpmn:TextAnnotation']) {
      expect(stepOf({ id: 'x', type })).toBeNull();
    }
    expect(stepOf(null)).toBeNull();
  });

  it('orders the nodes of a workflow as its canvas does, with their branches', () => {
    const nodes = [
      { id: '3', key: 'c', title: null, type: 'end', upstreamId: '1', branchIndex: null },
      { id: '1', key: 'a', title: null, type: 'condition', upstreamId: null, branchIndex: null },
      { id: '2', key: 'b', title: null, type: 'manual', upstreamId: '1', branchIndex: 1 },
    ];
    expect(chain(nodes, null, null).map((n) => n.key)).toEqual(['a', 'c']);
    expect(chain(nodes, '1', 1).map((n) => n.key)).toEqual(['b']);
  });
});
