import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from 'antd';
import React from 'react';
import { DueTag, formatDate, TaskApi, TaskDetail, TaskInbox, TaskPanel, TaskRow } from '../TaskInbox';

// The task inbox (STORY-082). Without translations loaded the test sees the English keys.

const row: TaskRow = {
  id: 't1',
  name: 'تأیید مدیر',
  processKey: 'purchase_request',
  processName: 'درخواست خرید',
  businessKey: 'purchase_requests:1',
  created: '2026-10-14T08:00:00.000Z',
  dueAt: '2027-01-05T08:00:00.000Z',
  record: { collection: 'purchase_requests', collectionTitle: 'درخواست‌ها', id: 1, title: 'لپ‌تاپ' },
};

const detail: TaskDetail = {
  ...row,
  form: [
    { id: 'approved', label: 'تأیید می‌شود؟', type: 'boolean', required: true, defaultValue: null, options: [] },
    { id: 'note', label: 'یادداشت', type: 'string', required: false, defaultValue: null, options: [] },
  ],
  fields: [
    { name: 'title', title: 'عنوان', interface: 'input', value: 'لپ‌تاپ' },
    { name: 'createdAt', title: '{{t("Created at")}}', interface: 'createdAt', value: '2026-03-20T12:00:00.000Z' },
  ],
};

describe('task inbox', () => {
  it('writes dates on the Jalali calendar in Persian', () => {
    // Nowruz 1405 is 21 March 2026.
    expect(formatDate('2026-03-20T12:00:00.000Z', 'fa-IR', false)).toBe('۲۹ اسفند ۱۴۰۴');
    expect(formatDate('2026-03-22T12:00:00.000Z', 'fa-IR', false)).toBe('۲ فروردین ۱۴۰۵');
    expect(formatDate('2026-03-20T12:00:00.000Z', 'en-US', false)).toContain('2026');
  });

  it('lists the tasks, opens one with its record and completes it with its form', async () => {
    let tasks = [row];
    const api: TaskApi = {
      request: vi.fn(async ({ url }) => {
        if (url === 'bpmTasks:list') return { data: { data: tasks, meta: { count: tasks.length } } };
        if (url === 'bpmTasks:stats')
          return { data: { data: { all: tasks.length, mine: 0, group: tasks.length, overdue: 0 } } };
        if (url === 'bpmTasks:get') return { data: { data: detail } };
        tasks = [];
        return { data: { data: { id: 't1' } } };
      }),
    };
    render(
      <App>
        <TaskInbox api={api} />
      </App>,
    );
    const cells = (await screen.findByText('درخواست خرید')).closest('tr') as HTMLElement;
    expect(within(cells).getByText('درخواست‌ها: لپ‌تاپ')).toBeTruthy();
    // The deadline on the working calendar (STORY-102).
    expect(screen.getByRole('columnheader', { name: 'Deadline' })).toBeTruthy();
    expect(within(cells).getByText(/2027/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'تأیید مدیر' }));
    expect(await screen.findByText('یادداشت')).toBeTruthy();
    expect(api.request).toHaveBeenCalledWith({ url: 'bpmTasks:get', params: { filterByTk: 't1' } });
    expect(within(document.querySelector('.ant-drawer') as HTMLElement).getByText('Deadline')).toBeTruthy();
    // The record's fields, with a translated title template.
    expect(screen.getByText('عنوان')).toBeTruthy();
    expect(screen.getAllByText('Created at').length).toBeGreaterThan(0);

    // The decision is required.
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(await screen.findByText('Fill in {{label}}')).toBeTruthy();
    fireEvent.click(screen.getByText('Yes'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'خوب است' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith({
        url: 'bpmTasks:complete',
        method: 'post',
        params: { filterByTk: 't1' },
        data: { approved: true, note: 'خوب است' },
      }),
    );
    expect(await screen.findByText('No tasks for you')).toBeTruthy();
  });

  it('labels a deadline green, yellow or red (STORY-101)', () => {
    const { container, rerender } = render(<DueTag task={{ dueAt: row.dueAt, dueState: 'overdue' }} />);
    expect(container.querySelector('[data-due-state="overdue"]').className).toContain('error');
    rerender(<DueTag task={{ dueAt: row.dueAt, dueState: 'atRisk' }} />);
    expect(container.querySelector('[data-due-state="atRisk"]').className).toContain('warning');
    rerender(<DueTag task={{ dueAt: row.dueAt, dueState: 'onTime' }} />);
    expect(container.querySelector('[data-due-state="onTime"]').className).toContain('success');
    rerender(<DueTag task={{ dueAt: null }} />);
    expect(container.querySelector('.ant-tag')).toBeNull();
  });

  it('asks the server for one page and one tab at a time, with the counts of the tabs (STORY-101)', async () => {
    const api: TaskApi = {
      request: vi.fn(async ({ url, params }) => {
        if (url === 'bpmTasks:stats') return { data: { data: { all: 45, mine: 2, group: 43, overdue: 3 } } };
        const page = (params as { page: number }).page;
        return {
          data: { data: [{ ...row, id: `t${page}`, name: `کار ${page}` }], meta: { count: 45 } },
        };
      }),
    };
    render(
      <App>
        <TaskInbox api={api} />
      </App>,
    );
    expect(await screen.findByText('کار 1')).toBeTruthy();
    expect(api.request).toHaveBeenCalledWith({ url: 'bpmTasks:list', params: { page: 1, pageSize: 20, scope: 'all' } });
    expect(await screen.findByText('Overdue (3)')).toBeTruthy();
    fireEvent.click(screen.getByText('Overdue (3)'));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith({
        url: 'bpmTasks:list',
        params: { page: 1, pageSize: 20, scope: 'overdue' },
      }),
    );
    fireEvent.click(screen.getByTitle('3'));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith({
        url: 'bpmTasks:list',
        params: { page: 3, pageSize: 20, scope: 'overdue' },
      }),
    );
  });

  it('takes a group task, shows who took one, and edits the record in a NocoBase form (STORY-101)', async () => {
    const nocobase: TaskDetail = {
      ...row,
      canTake: true,
      canComplete: true,
      formType: 'nocobase',
      form: [
        { id: 'approved', label: 'تأیید می‌شود؟', type: 'boolean', required: true, defaultValue: null, options: [] },
      ],
      fields: [
        { name: 'title', title: 'عنوان', interface: 'input', value: 'لپ‌تاپ', readOnly: true },
        { name: 'amount', title: 'مبلغ', interface: 'integer', value: null, required: true },
      ],
    };
    const api: TaskApi = {
      request: vi.fn(async ({ url }) => {
        if (url === 'bpmTasks:get') return { data: { data: nocobase } };
        if (url === 'bpmTasks:claim') {
          return { data: { data: { canTake: false, canGiveBack: true, assignee: { id: '1', nickname: 'من' } } } };
        }
        return { data: { data: { id: 't1' } } };
      }),
    };
    render(
      <App>
        <TaskPanel api={api} taskId="t1" />
      </App>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Take the task' }));
    expect(await screen.findByText('Taken by you')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Give back' })).toBeTruthy();
    // The read-only field is shown, the editable one is an input and required.
    expect(screen.getByText('لپ‌تاپ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(screen.getAllByText('Fill in {{label}}').length).toBe(2));
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '1200' } });
    fireEvent.click(screen.getByText('Yes'));
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith({
        url: 'bpmTasks:complete',
        method: 'post',
        params: { filterByTk: 't1' },
        data: { approved: true, record: { amount: 1200 } },
      }),
    );
  });

  it('shows the members who did not take a task who did, without the buttons to do it', async () => {
    const taken: TaskDetail = {
      ...detail,
      assignee: { id: '7', nickname: 'سارا' },
      canTake: false,
      canComplete: false,
    };
    const api: TaskApi = { request: vi.fn(async () => ({ data: { data: taken } })) };
    render(
      <App>
        <TaskPanel api={api} taskId="t1" />
      </App>,
    );
    expect(await screen.findByText('Taken by {{name}}')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Submit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Take the task' })).toBeNull();
  });
});
