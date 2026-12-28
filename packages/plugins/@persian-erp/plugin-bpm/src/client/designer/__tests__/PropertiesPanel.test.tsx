import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BpmnModdle } from 'bpmn-moddle';
import zeebe from 'zeebe-bpmn-moddle/resources/zeebe.json';
import React from 'react';
import { PropertiesPanel, toDuration, fromDuration } from '../PropertiesPanel';
import { PanelApi } from '../sources';
import {
  DEFAULT_DECISIONS,
  getFlowDecision,
  getProcessCollection,
  getServiceTaskTopic,
  getUserTask,
  setUserTask,
} from '../zeebe';

// The properties panel of the process designer (STORY-104): lists from NocoBase's API, choices into the model.
// Without translations loaded the test sees the English keys.

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="defs" targetNamespace="https://persian-erp.example/bpmn">
  <bpmn:process id="leave_request" isExecutable="true">
    <bpmn:userTask id="approve" name="تأیید مدیر" />
    <bpmn:sequenceFlow id="f2" sourceRef="approve" targetRef="gw" />
    <bpmn:exclusiveGateway id="gw" />
    <bpmn:sequenceFlow id="yes" sourceRef="gw" targetRef="notify" />
    <bpmn:serviceTask id="notify" name="خبر به درخواست‌دهنده" />
  </bpmn:process>
</bpmn:definitions>`;

const api = (): PanelApi & { urls: string[] } => {
  const urls: string[] = [];
  const data: Record<string, unknown[]> = {
    'roles:list': [
      { name: 'root', title: '{{t("Root")}}' },
      { name: 'hr_manager', title: 'مدیر منابع انسانی' },
    ],
    'users:list': [{ id: 7, nickname: 'مریم' }],
    'flowModelTemplates:list': [{ uid: 'form1', name: 'فرم تأیید مرخصی' }],
    'collections:list': [
      { name: 'leave_requests', title: 'درخواست‌های مرخصی' },
      { name: 'hidden_one', title: 'پنهان', hidden: true },
    ],
    'workflows:list': [
      { id: 1, title: 'خبر دادن', config: { topic: 'notify-requester' }, enabled: true },
      { id: 2, title: 'تکراری', config: { topic: 'notify-requester' }, enabled: true },
    ],
  };
  return {
    urls,
    request: async ({ url }) => {
      urls.push(url);
      return { data: { data: data[url] || [] } };
    },
  };
};

async function load() {
  const moddle = new BpmnModdle({ zeebe });
  const { rootElement, elementsById } = await moddle.fromXML(XML);
  return { moddle, definitions: rootElement, byId: (id: string) => elementsById[id] as any };
}

// Opens an antd select by its label and picks an option by its text.
async function pick(label: string, option: string) {
  const select = screen.getByRole('combobox', { name: label });
  fireEvent.mouseDown(select);
  const item = await waitFor(() => {
    const found = Array.from(document.querySelectorAll('.ant-select-item-option')).find(
      (element) => element.textContent === option,
    );
    if (!found) throw new Error(`No option ${option}`);
    return found;
  });
  await act(async () => {
    fireEvent.click(item);
  });
}

describe('the properties panel (STORY-104)', () => {
  it('turns days and hours into a deadline and back', () => {
    expect(toDuration(2, 0)).toBe('P2D');
    expect(toDuration(0, 4)).toBe('PT4H');
    expect(toDuration(1, 4)).toBe('P1DT4H');
    expect(toDuration(0, 0)).toBeNull();
    expect(fromDuration('P1DT4H')).toEqual({ days: 1, hours: 4 });
  });

  it('gives a human task to a role from NocoBase’s roles and links a form of the process’s collection', { timeout: 30000 }, async () => {
    const { moddle, definitions, byId } = await load();
    const element = byId('approve');
    const changes: unknown[] = [];
    const client = api();
    render(
      <PropertiesPanel
        api={client}
        moddle={moddle}
        definitions={definitions}
        element={element}
        collection="leave_requests"
        onChange={(changed) => changes.push(changed)}
      />,
    );
    fireEvent.click(screen.getByLabelText('A role'));
    // root is never a step's role.
    await pick('Role', 'مدیر منابع انسانی');
    expect(getUserTask(element).assignment).toEqual({ kind: 'role', role: 'hr_manager' });
    expect(screen.getByLabelText('To the group, and one member claims it')).toBeTruthy();

    await pick('Form', 'فرم تأیید مرخصی');
    expect(getUserTask(element).form).toEqual({ collection: 'leave_requests', form: 'form1' });

    fireEvent.change(screen.getByRole('spinbutton', { name: 'working days' }), { target: { value: '2' } });
    await waitFor(() => expect(getUserTask(element).deadline).toBe('P2D'));
    fireEvent.click(screen.getByLabelText('Only show the task as overdue'));
    expect(getUserTask(element).afterDeadline).toBe('none');

    fireEvent.click(screen.getByRole('button', { name: 'Add approve and reject' }));
    expect(getUserTask(element).decisions).toEqual(DEFAULT_DECISIONS);
    expect(changes.length).toBeGreaterThan(0);
    expect(client.urls).toEqual(expect.arrayContaining(['roles:list', 'flowModelTemplates:list']));
  });

  it('gives a human task to the requester', async () => {
    const { moddle, definitions, byId } = await load();
    const element = byId('approve');
    render(<PropertiesPanel api={api()} moddle={moddle} definitions={definitions} element={element} />);
    fireEvent.click(screen.getByLabelText('The requester'));
    expect(getUserTask(element).assignment).toEqual({ kind: 'requester' });
    expect(screen.getByLabelText('Directly to one person')).toBeTruthy();
    // No collection, no forms to pick.
    expect(screen.getByText('Choose the collection of the process first')).toBeTruthy();
  });

  it('runs a workflow «BPMN service task» at a service task, each topic once', async () => {
    const { moddle, definitions, byId } = await load();
    const element = byId('notify');
    render(<PropertiesPanel api={api()} moddle={moddle} definitions={definitions} element={element} />);
    await pick('Workflow', 'خبر دادن');
    expect(getServiceTaskTopic(element)).toBe('notify-requester');
    expect(document.querySelectorAll('.ant-select-item-option')).toHaveLength(1);
  });

  it('takes a gateway’s path on a decision of the step before it', async () => {
    const { moddle, definitions, byId } = await load();
    setUserTask(moddle, byId('approve'), { decisions: [{ label: 'تأیید', variable: 'approved', value: true }] });
    render(<PropertiesPanel api={api()} moddle={moddle} definitions={definitions} element={byId('yes')} />);
    await pick('Take this path when', 'تأیید مدیر: تأیید');
    expect(getFlowDecision(byId('yes'))).toEqual({ variable: 'approved', value: true });
    expect(screen.getByText('=approved = true')).toBeTruthy();
  });

  it('chooses the collection of the process, whose forms its human tasks then open', async () => {
    const { moddle, definitions, byId } = await load();
    const { unmount } = render(
      <PropertiesPanel api={api()} moddle={moddle} definitions={definitions} element={byId('leave_request')} />,
    );
    await pick('Collection of the process', 'درخواست‌های مرخصی');
    expect(getProcessCollection(definitions)).toBe('leave_requests');
    expect(document.querySelectorAll('.ant-select-item-option')).toHaveLength(1);
    unmount();
    render(<PropertiesPanel api={api()} moddle={moddle} definitions={definitions} element={byId('approve')} />);
    await pick('Form', 'فرم تأیید مرخصی');
    expect(getUserTask(byId('approve')).form).toEqual({ collection: 'leave_requests', form: 'form1' });
  }, 30000);

  it('shows a hint without a selection', () => {
    render(<PropertiesPanel api={api()} moddle={{ create: () => ({}) }} definitions={{}} element={null} />);
    expect(screen.getByText('Select a step to see its properties')).toBeTruthy();
  });
});
