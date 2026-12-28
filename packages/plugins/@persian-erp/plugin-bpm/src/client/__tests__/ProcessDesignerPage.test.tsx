import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from 'antd';
import React, { forwardRef, useImperativeHandle } from 'react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { BpmnModdle } from 'bpmn-moddle';
import zeebe from 'zeebe-bpmn-moddle/resources/zeebe.json';
import { translateFor } from '../designer/translate';
import { DesignerApi, hasSnippet, ProcessDesignerPage } from '../ProcessDesignerPage';

// Settings > BPMN engine > Process design (STORY-103). bpmn-js needs a real browser, so the editor is a stand-in
// here that keeps the file it was given; e2e/bpm/designer.e2e.ts runs the real one. Without translations loaded the
// test sees the English keys.

const editor = vi.hoisted(() => ({
  marked: [] as unknown[],
  simulate: vi.fn(),
  changed: null as null | (() => void),
  definitions: null as unknown,
}));

vi.mock('../designer/BpmnEditor', () => ({
  default: forwardRef(function StandIn(
    { xml, onChange, onReady }: { xml: string; onChange: () => void; onReady: () => void },
    ref,
  ) {
    editor.changed = onChange;
    React.useEffect(() => onReady(), [xml]);
    useImperativeHandle(ref, () => ({
      getXml: async () => xml,
      mark: (findings: unknown[]) => (editor.marked = findings),
      select: () => undefined,
      simulate: editor.simulate,
      resized: () => undefined,
      definitions: () => editor.definitions,
      elements: () => [
        {
          id: 'task',
          name: 'تأیید',
          type: 'bpmn:UserTask',
          assignee: null,
          candidateGroups: 'manager',
          userTask: true,
          formId: null,
          taskType: null,
          defaultFlow: null,
          outgoing: 1,
        },
      ],
    }));
    return <div data-testid="bpmn-canvas">{xml.length}</div>;
  }),
}));

const Workflow = () => <div>workflow {useParams().id}</div>;

const renderPage = (api: DesignerApi) =>
  render(
    <App>
      <MemoryRouter initialEntries={['/admin/settings/bpm/designer']}>
        <Routes>
          <Route path="/admin/settings/bpm/designer" element={<ProcessDesignerPage api={api} />} />
          <Route path="/admin/workflow/workflows/:id" element={<Workflow />} />
        </Routes>
      </MemoryRouter>
    </App>,
  );

const stubApi = (snippets: string[], more: (config: any) => unknown = () => undefined) =>
  ({
    request: vi.fn(async (config: any) => {
      const answer = more(config);
      if (answer !== undefined) return { data: { data: answer } };
      if (config.url === 'roles:check') return { data: { data: { snippets, allowAll: false } } };
      if (config.url === 'bpmDesigns:list') return { data: { data: [] } };
      return { data: { data: {} } };
    }),
  } as DesignerApi & { request: ReturnType<typeof vi.fn> });

const calls = (api: { request: ReturnType<typeof vi.fn> }, url: string) =>
  api.request.mock.calls.map(([config]) => config).filter((config) => config.url === url);

describe('process designer page', () => {
  it('reads the snippets of a role with their wildcards and exclusions', () => {
    expect(hasSnippet(['pm.bpm.deploy'], 'pm.bpm.deploy')).toBe(true);
    expect(hasSnippet(['pm.*'], 'pm.bpm.deploy')).toBe(true);
    expect(hasSnippet(['pm.bpm'], 'pm.bpm.deploy')).toBe(false);
    expect(hasSnippet(['pm.*', '!pm.bpm.deploy'], 'pm.bpm.deploy')).toBe(false);
    expect(hasSnippet(['pm.*', '!pm.bpm.*'], 'pm.bpm.deploy')).toBe(false);
  });

  it('translates bpmn-js into Persian and keeps its placeholders', () => {
    const fa = translateFor('fa-IR');
    expect(fa('Create start event')).toBe('افزودن رویداد آغاز');
    expect(fa('Open {element}', { element: 'تأیید' })).toBe('باز کردن تأیید');
    expect(fa('Something new')).toBe('Something new');
    expect(translateFor('en-US')('Create start event')).toBe('Create start event');
  });

  it('offers both builders; the NocoBase card makes a workflow, puts it in the process list and opens its canvas', async () => {
    const api = stubApi(['pm.bpm'], ({ url }) =>
      url === 'workflows:create' ? { id: 7, key: 'wf-key', title: 'مرخصی' } : undefined,
    );
    renderPage(api);
    fireEvent.click(await screen.findByText('New process'));
    const nocobase = await screen.findByTestId('builder-nocobase');
    expect(within(nocobase).getByText('NocoBase workflow (simple)')).toBeTruthy();
    expect(within(screen.getByTestId('builder-bpmn')).getByText('BPMN process (advanced)')).toBeTruthy();

    fireEvent.click(within(nocobase).getByText('Make a workflow'));
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: ' مرخصی ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make a workflow' }));
    expect(await screen.findByText('workflow 7')).toBeTruthy();
    expect(calls(api, 'workflows:create')[0].data).toEqual({
      title: 'مرخصی',
      type: 'collection',
      sync: false,
      enabled: false,
    });
    expect(calls(api, 'bpmProcesses:create')[0].data).toEqual({ builder: 'nocobase', key: 'wf-key', title: 'مرخصی' });
  });

  it('opens a new BPMN process in the editor, saves it as a draft, checks it and deploys it', async () => {
    let findings = [
      { id: 'task', name: 'تأیید', rule: 'bpm/user-task-assignee', category: 'error', message: 'No assignee' },
    ];
    const api = stubApi(['pm.bpm', 'pm.bpm.deploy'], ({ url, data }) => {
      if (url === 'bpmDesigns:create') return { id: 3, processId: 'leave_request', title: data.title, status: 'draft' };
      if (url === 'bpmDesigns:update')
        return [{ id: 3, processId: 'leave_request', title: data.title, status: 'draft' }];
      if (url === 'bpmDesigns:validate') return { findings, errors: findings.length };
      if (url === 'bpmDesigns:deploy') return { id: 3, status: 'deployed', version: 1 };
      return undefined;
    });
    renderPage(api);
    fireEvent.click(await screen.findByText('New process'));
    fireEvent.click(within(await screen.findByTestId('builder-bpmn')).getByText('Open the BPMN editor'));
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'درخواست مرخصی' } });
    fireEvent.change(screen.getByLabelText('Process ID'), { target: { value: 'leave_request' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open the BPMN editor' }));
    await screen.findByTestId('bpmn-canvas');
    for (const tab of ['Model', 'Data', 'Forms', 'Assignees', 'Rules and deadlines', 'Menu']) {
      expect(screen.getByRole('tab', { name: tab })).toBeTruthy();
    }

    // Not deployed before it is saved and checked.
    const deploy = () => screen.getByRole('button', { name: 'Deploy a new version' }) as HTMLButtonElement;
    await waitFor(() => expect(deploy()).toBeTruthy());
    expect(deploy().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(calls(api, 'bpmDesigns:create')).toHaveLength(1));
    const saved = calls(api, 'bpmDesigns:create')[0].data;
    expect(saved.title).toBe('درخواست مرخصی');
    expect(saved.xml).toContain('<bpmn:process id="leave_request" name="درخواست مرخصی" isExecutable="true">');
    expect(saved.xml).toContain('<zeebe:userTask />');
    expect(saved.xml).toContain('<bpmndi:BPMNDiagram');

    fireEvent.click(screen.getByRole('button', { name: 'Check the model' }));
    const finding = await screen.findByTestId('bpm-finding');
    expect(finding.textContent).toContain('تأیید');
    expect(finding.textContent).toContain('No assignee');
    expect(editor.marked).toEqual(findings);
    expect(deploy().disabled).toBe(true);

    findings = [];
    fireEvent.click(screen.getByRole('button', { name: 'Check the model' }));
    await waitFor(() => expect(deploy().disabled).toBe(false));
    fireEvent.click(deploy());
    await waitFor(() =>
      expect(calls(api, 'bpmDesigns:deploy')).toEqual([expect.objectContaining({ params: { filterByTk: 3 } })]),
    );
    expect(await screen.findByText('Deployed, version {{version}}')).toBeTruthy();

    // A change makes it a draft that needs saving and checking again.
    act(() => editor.changed?.());
    await waitFor(() => expect(deploy().disabled).toBe(true));
    fireEvent.click(screen.getByRole('tab', { name: 'Assignees' }));
    expect(await screen.findByText('manager')).toBeTruthy();
  });

  it('warns about a role or a workflow of the model that NocoBase no longer has (STORY-104)', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:zeebe="http://camunda.org/schema/zeebe/1.0" id="d" targetNamespace="x">
  <bpmn:process id="leave_request" isExecutable="true">
    <bpmn:userTask id="task" name="تأیید"><bpmn:extensionElements><zeebe:userTask /><zeebe:assignmentDefinition candidateGroups="old_role" /></bpmn:extensionElements></bpmn:userTask>
    <bpmn:serviceTask id="notify" name="خبر"><bpmn:extensionElements><zeebe:taskDefinition type="notify" /></bpmn:extensionElements></bpmn:serviceTask>
  </bpmn:process>
</bpmn:definitions>`;
    editor.definitions = (await new BpmnModdle({ zeebe }).fromXML(xml)).rootElement;
    const api = stubApi(['pm.bpm'], ({ url, params }) => {
      if (url === 'bpmDesigns:list') {
        return [{ id: 1, processId: 'leave_request', title: 'مرخصی', status: 'draft', version: null, deployedAt: null }];
      }
      if (url === 'bpmDesigns:get' && params.filterByTk === 1) {
        return { id: 1, processId: 'leave_request', title: 'مرخصی', status: 'draft', version: null, xml };
      }
      if (url === 'bpmDesigns:validate') return { findings: [], errors: 0 };
      if (url === 'roles:list') return [{ name: 'manager', title: 'مدیر' }];
      if (url === 'workflows:list') return [{ id: 1, title: 'خبر', config: { topic: 'notify' }, enabled: true }];
      return undefined;
    });
    renderPage(api);
    fireEvent.click(await screen.findByText('مرخصی'));
    await screen.findByTestId('bpmn-canvas');
    fireEvent.click(screen.getByRole('button', { name: 'Check the model' }));
    const finding = await screen.findByTestId('bpm-finding');
    expect(finding.textContent).toContain('تأیید');
    expect(finding.textContent).toContain('The role of this step no longer exists');
    expect(screen.getAllByTestId('bpm-finding')).toHaveLength(1);
    editor.definitions = null;
  });

  it('shows no deploy button without the snippet «Deploy processes»', async () => {
    const api = stubApi(['pm.bpm'], ({ url, params }) =>
      url === 'bpmDesigns:list'
        ? [
            {
              id: 1,
              processId: 'purchase_request',
              title: 'درخواست خرید',
              status: 'draft',
              version: null,
              deployedAt: null,
            },
          ]
        : url === 'bpmDesigns:get' && params.filterByTk === 1
        ? { id: 1, processId: 'purchase_request', title: 'درخواست خرید', status: 'draft', version: null, xml: '<x/>' }
        : undefined,
    );
    renderPage(api);
    fireEvent.click(await screen.findByText('درخواست خرید'));
    await screen.findByTestId('bpmn-canvas');
    expect(screen.getByRole('button', { name: 'Check the model' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Deploy a new version' })).toBeNull();
  });
});
