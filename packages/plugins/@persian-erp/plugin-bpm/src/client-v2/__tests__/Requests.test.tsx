import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from 'antd';
import React from 'react';
import { TaskApi } from '../TaskInbox';
import { MyRequests, RequestView, StartCard, StartCatalog, waited } from '../Requests';

// «Start a process» and «My requests» (STORY-100). Without translations loaded the test sees the English keys.

const t = (key: string, options?: Record<string, unknown>) => key.replace('{{count}}', String(options?.count ?? ''));

const card: StartCard = {
  id: 7,
  title: 'درخواست خرید',
  description: 'خرید کالا و خدمات',
  category: 'خرید',
  builder: 'camunda',
  key: 'purchase_request',
  collection: 'purchase_requests',
  collectionTitle: 'درخواست‌ها',
  fields: [{ name: 'title', title: 'شرح کالا', interface: 'input', required: true, options: null }],
};

const request = (more: Partial<RequestView>): RequestView => ({
  id: 1,
  builder: 'camunda',
  processId: 7,
  processTitle: 'درخواست خرید',
  processKey: 'purchase_request',
  status: 'active',
  businessKey: 'purchase_requests:1',
  record: { collection: 'purchase_requests', collectionTitle: 'درخواست‌ها', id: '1', title: 'لپ‌تاپ' },
  currentStep: 'تأیید مدیر',
  assignee: null,
  candidateGroups: ['مدیر خرید'],
  withMe: false,
  waitingSince: '2026-12-27T08:00:00.000Z',
  dueAt: '2026-12-29T08:00:00.000Z',
  startedAt: '2026-12-27T08:00:00.000Z',
  endedAt: null,
  steps: [
    { id: 'approve', name: 'تأیید مدیر', state: 'current', startedAt: '2026-12-27T08:00:00.000Z', endedAt: null },
    { id: 'finance', name: 'تأیید مالی', state: 'next', startedAt: null, endedAt: null },
  ],
  diagramUrl: null,
  ...more,
});

describe('bpm requests', () => {
  it('says how long a request has waited', () => {
    const now = new Date('2026-12-27T12:00:00.000Z').getTime();
    expect(waited('2026-12-25T11:00:00.000Z', t, now)).toBe('2 days');
    expect(waited('2026-12-27T09:00:00.000Z', t, now)).toBe('3 hours');
    expect(waited('2026-12-27T11:30:00.000Z', t, now)).toBe('Less than an hour');
  });

  it('starts a process from its card with the fields of its form', async () => {
    const api: TaskApi = {
      request: vi.fn(async ({ url }) => {
        if (url === 'bpmRequests:catalog') return { data: { data: [card] } };
        return { data: { data: { instanceId: 'pi-1', queued: false } } };
      }),
    };
    render(
      <App>
        <StartCatalog api={api} processId={7} />
      </App>,
    );
    expect(await screen.findByText('خرید کالا و خدمات')).toBeTruthy();
    expect(api.request).toHaveBeenCalledWith({ url: 'bpmRequests:catalog', params: { processId: 7 } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'لپ‌تاپ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Submit' }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith({
        url: 'bpmRequests:start',
        method: 'post',
        params: { filterByTk: 7 },
        data: { title: 'لپ‌تاپ' },
      }),
    );
  });

  it('shows each request with where it is, with whom and its steps', async () => {
    const api: TaskApi = {
      request: vi.fn(async () => ({
        data: {
          data: [
            request({
              id: 2,
              withMe: true,
              currentStep: 'اصلاح درخواست',
              candidateGroups: [],
              assignee: { id: 3, nickname: 'کارمند' },
            }),
            request({}),
          ],
        },
      })),
    };
    render(
      <App>
        <MyRequests api={api} />
      </App>,
    );
    expect(await screen.findByText('Waiting for you')).toBeTruthy();
    expect(screen.getByText('کارمند')).toBeTruthy();
    expect(screen.getByText('مدیر خرید')).toBeTruthy();
    expect(screen.getAllByText('تأیید مالی')).toHaveLength(2);
    expect(api.request).toHaveBeenCalledWith({ url: 'bpmRequests:mine', params: {} });
  });
});
