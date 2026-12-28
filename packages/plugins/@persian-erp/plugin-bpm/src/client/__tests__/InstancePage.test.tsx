import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from 'antd';
import fs from 'fs';
import path from 'path';
import React from 'react';
import { InstanceApi, InstanceDetail, instanceFromLocation, InstancePage } from '../InstancePage';

// The page of one instance (STORY-098). Without translations loaded the test sees the English keys.

const xml = fs.readFileSync(path.resolve(__dirname, '../../../../../../../bpmn/purchase-request.bpmn'), 'utf8');

const detail = (more: Partial<InstanceDetail> = {}): InstanceDetail => ({
  instance: {
    id: 7,
    builder: 'camunda',
    instanceId: '2251799813690001',
    processKey: 'purchase_request',
    process: { title: 'درخواست خرید' },
    businessKey: 'purchase_requests:32',
    recordId: '32',
    version: 2,
    requester: { id: 3, nickname: 'سارا احمدی' },
    startedAt: '2026-10-24T05:44:00.000Z',
  },
  engineError: null,
  status: 'active',
  actions: ['assign', 'suspend', 'cancel', 'move'],
  diagram: { kind: 'bpmn', xml },
  path: {
    elements: [
      {
        id: '1',
        elementId: 'start',
        name: 'ثبت درخواست',
        type: 'START_EVENT',
        state: 'completed',
        startedAt: null,
        endedAt: null,
      },
      {
        id: '2',
        elementId: 'approve',
        name: 'تأیید مدیر',
        type: 'USER_TASK',
        state: 'completed',
        startedAt: null,
        endedAt: null,
      },
      {
        id: '3',
        elementId: 'gw',
        name: null,
        type: 'EXCLUSIVE_GATEWAY',
        state: 'completed',
        startedAt: null,
        endedAt: null,
      },
      {
        id: '4',
        elementId: 'gwFinance',
        name: null,
        type: 'EXCLUSIVE_GATEWAY',
        state: 'completed',
        startedAt: null,
        endedAt: null,
      },
      {
        id: '5',
        elementId: 'approveFinance',
        name: 'تأیید مالی',
        type: 'USER_TASK',
        state: 'active',
        startedAt: null,
        endedAt: null,
      },
    ],
    flows: ['f1', 'f2', 'yes', 'needsFinance'],
  },
  steps: [
    { id: 'approve', name: 'تأیید مدیر', type: 'userTask' },
    { id: 'order', name: 'ثبت سفارش', type: 'serviceTask' },
  ],
  tasks: [
    { id: 'ut-2', name: 'تأیید مالی', stepId: 'approveFinance', assignee: null, candidateGroups: ['purchase_finance'] },
  ],
  history: [
    {
      kind: 'start',
      at: '2026-10-24T05:44:00.000Z',
      stepId: null,
      stepName: null,
      state: 'completed',
      user: { id: 3, nickname: 'سارا احمدی' },
      decision: null,
      comment: null,
      reason: null,
      assignees: null,
      candidateGroups: null,
      dueAt: null,
      detail: null,
    },
    {
      kind: 'task',
      at: '2026-10-24T11:00:00.000Z',
      stepId: 'approve',
      stepName: 'تأیید مدیر',
      state: 'completed',
      user: { id: 4, nickname: 'علی رضایی' },
      decision: [{ field: 'approved', label: 'تأیید می‌شود؟', type: 'boolean', value: true }],
      comment: 'برای خط ۲ تولید لازم است',
      reason: null,
      assignees: null,
      candidateGroups: null,
      dueAt: null,
      detail: null,
    },
    {
      kind: 'current',
      at: '2026-10-24T11:00:00.000Z',
      stepId: 'approveFinance',
      stepName: 'تأیید مالی',
      state: 'active',
      user: null,
      decision: null,
      comment: null,
      reason: null,
      assignees: [],
      candidateGroups: ['purchase_finance'],
      dueAt: '2026-10-26T11:00:00.000Z',
      detail: null,
    },
  ],
  ...more,
});

const events = [
  {
    id: 1,
    createdAt: '2026-10-24T05:44:02.000Z',
    direction: 'out',
    event: 'start',
    correlationId: '7f3a-02c1',
    durationMs: 84,
    status: 'ok',
    error: null,
  },
  {
    id: 2,
    createdAt: '2026-10-24T11:00:00.000Z',
    direction: 'out',
    event: 'task.complete',
    correlationId: 'a04e-1b9f',
    durationMs: 62,
    status: 'ok',
    error: null,
  },
];

const renderPage = (api: InstanceApi, instance = { id: '7' }) =>
  render(
    <App>
      <InstancePage api={api} instance={instance} />
    </App>,
  );

describe('The page of one process instance', () => {
  it('shows the path, the history with the decision and comment, and the connection log', async () => {
    const api: InstanceApi = {
      request: vi.fn(async ({ url }) => {
        if (url === 'bpmInstances:detail') return { data: { data: detail() } };
        if (url === 'bpmEvents:list') return { data: { data: events } };
        return { data: { data: {} } };
      }),
    };
    const { container } = renderPage(api);
    expect(await screen.findByText('Waits at {{steps}}')).toBeTruthy();
    // Done green, current blue, the rest grey.
    const diagram = screen.getByTestId('bpm-instance-diagram');
    expect(diagram.querySelector('[data-element="approve"]').getAttribute('data-state')).toBe('done');
    expect(diagram.querySelector('[data-element="approveFinance"]').getAttribute('data-state')).toBe('current');
    expect(diagram.querySelector('[data-element="order"]').getAttribute('data-state')).toBe('none');
    expect(diagram.querySelector('[data-flow="yes"]').getAttribute('data-state')).toBe('done');
    expect(diagram.querySelector('[data-flow="no"]').getAttribute('data-state')).toBe('none');

    const history = screen.getByTestId('bpm-instance-history');
    expect(within(history).getByText('{{user}} did «{{step}}»')).toBeTruthy();
    expect(within(history).getByText('تأیید می‌شود؟ Yes')).toBeTruthy();
    expect(within(history).getByText('«برای خط ۲ تولید لازم است»')).toBeTruthy();
    expect(history.querySelector('[data-kind="current"]')).toBeTruthy();

    expect(await screen.findByText('a04e-1b9f')).toBeTruthy();
    expect(api.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'bpmEvents:list',
        params: expect.objectContaining({ filter: { instanceId: '2251799813690001' } }),
      }),
    );
    // Only the work the instance and its engine have.
    expect(container.querySelector('[data-action="assign"]')).toBeTruthy();
    expect(container.querySelector('[data-action="resume"]')).toBeNull();
  });

  it('cancels with a reason and reads the instance again', async () => {
    let canceled = false;
    const api: InstanceApi = {
      request: vi.fn(async ({ url, method, params, data }) => {
        if (url === 'bpmInstances:detail') {
          return { data: { data: canceled ? detail({ status: 'canceled', actions: [] }) : detail() } };
        }
        if (url === 'bpmEvents:list') return { data: { data: [] } };
        if (url === 'bpmInstances:cancel' && method === 'post') {
          expect(params).toEqual({ filterByTk: 7 });
          expect(data).toEqual({ reason: 'درخواست تکراری' });
          canceled = true;
          return { data: { data: {} } };
        }
        return { data: { data: {} } };
      }),
    };
    const { container } = renderPage(api);
    await screen.findByText('Waits at {{steps}}');
    fireEvent.click(container.querySelector('[data-action="cancel"]'));
    const dialog = await screen.findByRole('dialog');
    // The reason is required.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(await within(dialog).findByText('Write the reason')).toBeTruthy();
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'درخواست تکراری' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.getByTestId('bpm-instance-status').textContent).toBe('Canceled'));
    expect(screen.getByText('There is no work to do on this instance now')).toBeTruthy();
  });

  it('shows a NocoBase workflow as its nodes, and what NocoBase keeps when the engine is down', async () => {
    const api: InstanceApi = {
      request: vi.fn(async ({ url }) => {
        if (url === 'bpmInstances:detail') {
          return {
            data: {
              data: detail({
                engineError: 'The BPMN engine cannot be reached: refused',
                actions: ['cancel'],
                diagram: {
                  kind: 'workflow',
                  nodes: [
                    {
                      id: 1,
                      key: 'a',
                      title: 'تأیید مدیر',
                      type: 'manual',
                      upstreamId: null,
                      downstreamId: 2,
                      branchIndex: null,
                    },
                    {
                      id: 2,
                      key: 'b',
                      title: 'اعلان',
                      type: 'notification',
                      upstreamId: 1,
                      downstreamId: null,
                      branchIndex: null,
                    },
                  ],
                },
                path: {
                  elements: [
                    {
                      id: '9',
                      elementId: 'a',
                      name: 'تأیید مدیر',
                      type: 'manual',
                      state: 'active',
                      startedAt: null,
                      endedAt: null,
                    },
                  ],
                  flows: null,
                },
              }),
            },
          };
        }
        return { data: { data: [] } };
      }),
    };
    renderPage(api);
    expect(await screen.findByText('The BPMN engine cannot be reached: refused')).toBeTruthy();
    const diagram = screen.getByTestId('bpm-instance-diagram');
    expect(diagram.querySelector('[data-element="a"]').getAttribute('data-state')).toBe('current');
    expect(diagram.querySelector('[data-element="b"]').getAttribute('data-state')).toBe('none');
  });

  it('reads the instance from the address, as the monitoring page links to it', () => {
    expect(instanceFromLocation('?id=7')).toEqual({ id: '7' });
    expect(instanceFromLocation('?builder=camunda&instanceId=225')).toEqual({ builder: 'camunda', instanceId: '225' });
    expect(instanceFromLocation('')).toBeNull();
  });
});
