import { render, screen, within } from '@testing-library/react';
import React from 'react';
import { formatDuration, ProcessApi, ProcessList, ProcessRow, ProcessStats } from '../ProcessList';

// The process management table (STORY-096). Without translations loaded the test sees the English keys.

const HOUR_MS = 60 * 60 * 1000;

const stats = (more: Partial<ProcessStats> = {}): ProcessStats => ({
  activeVersion: 3,
  status: 'enabled',
  running: 5,
  openTasks: 2,
  incidents: 1,
  overdue: 1,
  averageMs: 26 * HOUR_MS,
  menu: 'خرید',
  source: 'live',
  syncedAt: '2026-12-20T08:00:00.000Z',
  engineError: null,
  ...more,
});

const rows: ProcessRow[] = [
  {
    id: 1,
    builder: 'camunda',
    key: 'purchase_request',
    title: 'درخواست خرید',
    category: null,
    module: 'purchase',
    stats: stats(),
  },
  {
    id: 2,
    builder: 'nocobase',
    key: 'leave1',
    title: 'مرخصی',
    category: null,
    module: null,
    stats: stats({ activeVersion: 1, running: 0, openTasks: 0, incidents: 0, overdue: 0, averageMs: null, menu: null }),
  },
];

const apiOf = (data: ProcessRow[]): ProcessApi => ({
  request: vi.fn(async () => ({ data: { data } })),
});

describe('process management', () => {
  it('writes a mean time in days and hours, or hours and minutes', () => {
    const t = (key: string, values: Record<string, unknown> = {}) =>
      key.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name]));
    expect(formatDuration(26 * HOUR_MS, t, 'en-US')).toBe('1 d 2 h');
    expect(formatDuration(48 * HOUR_MS, t, 'en-US')).toBe('2 d');
    expect(formatDuration(90 * 60 * 1000, t, 'en-US')).toBe('1 h 30 min');
    expect(formatDuration(20 * 1000, t, 'en-US')).toBe('1 min');
    expect(formatDuration(3 * HOUR_MS, t, 'fa-IR')).toBe('۳ h');
  });

  it('lists the processes of both builders with their counts', async () => {
    const api = apiOf(rows);
    render(<ProcessList api={api} />);
    const purchase = (await screen.findByText('درخواست خرید')).closest('tr') as HTMLElement;
    expect(api.request).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'bpmProcesses:list', params: expect.objectContaining({ stats: true }) }),
    );
    for (const header of [
      'Process',
      'Builder',
      'Module',
      'Active version',
      'Status',
      'Running instances',
      'Open tasks',
      'Errors',
      'Overdue',
      'Mean time',
      'Place in menu',
    ]) {
      expect(screen.getByRole('columnheader', { name: header })).toBeTruthy();
    }
    expect(within(purchase).getByText('BPMN')).toBeTruthy();
    expect(within(purchase).getByText('purchase')).toBeTruthy();
    expect(within(purchase).getByText('Enabled')).toBeTruthy();
    expect(within(purchase).getByText('5')).toBeTruthy();
    // The test's i18n does not fill placeholders; formatDuration is checked above.
    expect(within(purchase).getByText(/^(1 d 2 h|\{\{days\}\} d \{\{hours\}\} h)$/)).toBeTruthy();
    expect(within(purchase).getByText('خرید')).toBeTruthy();
    const leave = screen.getByText('مرخصی').closest('tr') as HTMLElement;
    expect(within(leave).getByText('NocoBase workflow')).toBeTruthy();
    expect(screen.queryByText('The engine is not available; the numbers are from the last sync')).toBeNull();
  });

  it('says when the numbers of the engine processes are from the last sync', async () => {
    render(
      <ProcessList
        api={apiOf([{ ...rows[0], stats: stats({ source: 'lastSync', engineError: 'The engine did not answer' }) }])}
      />,
    );
    expect(await screen.findByText('The engine is not available; the numbers are from the last sync')).toBeTruthy();
    expect(screen.getByText(/Last sync/)).toBeTruthy();
  });
});
