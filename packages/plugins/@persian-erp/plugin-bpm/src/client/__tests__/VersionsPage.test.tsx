import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from 'antd';
import React from 'react';
import { VersionsApi, VersionsPage } from '../VersionsPage';

// Settings > BPMN engine > Versions and migration (STORY-105). Without translations loaded the test sees the English
// keys.

const versions = {
  builder: 'camunda',
  migratable: true,
  versions: [
    { definitionId: 'def-2', version: 2, name: 'درخواست خرید', latest: true, stopped: false, open: 0 },
    { definitionId: 'def-1', version: 1, name: 'درخواست خرید', latest: false, stopped: false, open: 4 },
  ],
};

const element = (id: string, name: string, type = 'userTask', parent: string | null = null) => ({
  id,
  name,
  type,
  parent,
});

const plan = {
  source: {
    definitionId: 'def-1',
    version: 1,
    elements: [
      element('start', 'شروع', 'startEvent'),
      element('approve', 'تأیید مدیر'),
      element('archive', 'بایگانی', 'serviceTask'),
    ],
  },
  target: {
    definitionId: 'def-2',
    version: 2,
    elements: [
      element('start', 'شروع', 'startEvent'),
      element('manager_approval', 'تأیید مدیر'),
      element('archive', 'بایگانی', 'serviceTask'),
    ],
  },
  mappings: [
    { source: 'start', target: 'start' },
    { source: 'archive', target: 'archive' },
  ],
  problems: {},
};

const preview = {
  total: 4,
  migratable: [1, 2, 3].map((n) => ({
    instanceId: `pi-${n}`,
    businessKey: `purchase_requests:${n}`,
    steps: ['تأیید مدیر'],
    reasons: [],
  })),
  blocked: [
    {
      instanceId: 'pi-4',
      businessKey: 'purchase_requests:4',
      steps: ['موجودی'],
      reasons: ['مرحله‌ی «موجودی» در نسخه‌ی ۲ جفت ندارد'],
    },
  ],
  problems: {},
  notes: ['مسئول فعلی نگه داشته نمی‌شود'],
};

const renderPage = (api: VersionsApi) =>
  render(
    <App>
      <VersionsPage api={api} />
    </App>,
  );

const makeApi = (more: (config: any) => any = () => undefined) => {
  const api: VersionsApi = {
    request: vi.fn(async (config: any) => {
      const answer = more(config);
      if (answer !== undefined) return { data: { data: answer } };
      if (config.url === 'bpmProcesses:list') {
        return { data: { data: [{ id: 1, builder: 'camunda', key: 'purchase_request', title: 'درخواست خرید' }] } };
      }
      if (config.url === 'bpm:versions') return { data: { data: versions } };
      if (config.url === 'bpmMigrations:list') return { data: { data: [] } };
      if (config.url === 'bpm:migrationPlan') return { data: { data: plan } };
      if (config.url === 'bpm:migrationPreview') return { data: { data: preview } };
      return { data: { data: {} } };
    }),
  };
  return api;
};

describe('Settings > BPMN engine > Versions and migration', () => {
  it('lists the versions and stops one after a confirmation', async () => {
    const api = makeApi();
    renderPage(api);
    expect(await screen.findByText('Latest')).toBeTruthy();
    expect(screen.getAllByText('Takes new requests')).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Stop' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'OK' }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'bpm:stopVersion',
          method: 'post',
          data: { processId: 1, version: 2, stopped: true },
        }),
      ),
    );
  });

  it('pairs a step by hand, previews the move with reasons and moves the instances', async () => {
    const api = makeApi();
    renderPage(api);
    await screen.findByText('Latest');
    fireEvent.click(screen.getAllByRole('button', { name: 'Move to another version' })[1]);
    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith(
        expect.objectContaining({ url: 'bpm:migrationPlan', data: { processId: 1, source: 'def-1', target: 'def-2' } }),
      ),
    );
    // Start and end events are not where an instance waits; the manager's approval has a new ID, so no pair yet.
    expect(await within(dialog).findByText('بایگانی')).toBeTruthy();
    expect(within(dialog).queryByText('شروع')).toBeNull();
    expect(within(dialog).getAllByText('No pair').length).toBeGreaterThan(0);

    // Without translations the label keeps its placeholder; the first one is the manager's approval.
    const pair = within(dialog).getAllByRole('combobox', { name: 'Pair of {{step}}' })[0];
    fireEvent.mouseDown(pair);
    fireEvent.click(await screen.findByTitle('تأیید مدیر (manager_approval)'));
    // A pair changed by hand is checked by the preview, not by the old plan.
    expect((await within(dialog).findAllByText('Check with the preview')).length).toBe(2);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Preview' }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'bpm:migrationPreview',
          data: {
            processId: 1,
            source: 'def-1',
            target: 'def-2',
            mappings: [
              { source: 'start', target: 'start' },
              { source: 'archive', target: 'archive' },
              { source: 'approve', target: 'manager_approval' },
            ],
          },
        }),
      ),
    );
    expect(await within(dialog).findByText('مرحله‌ی «موجودی» در نسخه‌ی ۲ جفت ندارد')).toBeTruthy();
    expect(within(dialog).getByText('مسئول فعلی نگه داشته نمی‌شود')).toBeTruthy();
    expect(within(dialog).getByText('Will move')).toBeTruthy();

    // The move takes the instances the preview showed as movable, and no other.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    fireEvent.click(await screen.findByRole('button', { name: 'OK' }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'bpm:migrate',
          method: 'post',
          data: expect.objectContaining({ source: 'def-1', target: 'def-2', instanceIds: ['pi-1', 'pi-2', 'pi-3'] }),
        }),
      ),
    );
  });

  it('keeps the plan of the version chosen last, when an earlier answer comes after it', async () => {
    let answerFirst: (value: unknown) => void = () => undefined;
    const api = makeApi((config) => {
      if (config.url === 'bpm:versions') {
        return {
          ...versions,
          versions: [
            { definitionId: 'def-3', version: 3, name: 'درخواست خرید', latest: true, stopped: false, open: 0 },
            ...versions.versions.map((v) => ({ ...v, latest: false })),
          ],
        };
      }
      return undefined;
    });
    const request = api.request as any;
    const plain = request.getMockImplementation();
    request.mockImplementation(async (config: any) => {
      // The plan for version 3, asked first, answers last.
      if (config.url === 'bpm:migrationPlan' && config.data.target === 'def-3') {
        await new Promise((resolve) => (answerFirst = resolve));
        return {
          data: { data: { ...plan, target: { ...plan.target, definitionId: 'def-3', version: 3 }, mappings: [] } },
        };
      }
      return plain(config);
    });
    renderPage(api);
    await screen.findByText('Latest');
    fireEvent.click(screen.getAllByRole('button', { name: 'Move to another version' })[2]);
    const dialog = await screen.findByRole('dialog');
    fireEvent.mouseDown(within(dialog).getByRole('combobox', { name: 'Move to version' }));
    fireEvent.click(await screen.findByTitle('2'));
    expect(await within(dialog).findByText('بایگانی')).toBeTruthy();
    await waitFor(() => expect(within(dialog).getAllByText('Paired').length).toBeGreaterThan(0));
    answerFirst(undefined);
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Still the pairs of version 2: the plan for version 3 has none.
    expect(within(dialog).getAllByText('Paired').length).toBeGreaterThan(0);
  });

  it('offers no move for a NocoBase workflow', async () => {
    const api = makeApi((config) =>
      config.url === 'bpm:versions'
        ? {
            builder: 'nocobase',
            migratable: false,
            versions: [{ definitionId: '3', version: 1, name: 'مرخصی', latest: true, stopped: false, open: 2 }],
          }
        : undefined,
    );
    renderPage(api);
    expect(
      await screen.findByText('This process is a NocoBase workflow: its runs end on their own version and cannot move'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Move to another version' })).toBeNull();
  });
});
