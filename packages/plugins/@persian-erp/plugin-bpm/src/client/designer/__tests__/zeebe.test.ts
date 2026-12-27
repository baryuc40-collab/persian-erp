import { BpmnModdle } from 'bpmn-moddle';
import zeebe from 'zeebe-bpmn-moddle/resources/zeebe.json';
import {
  checkReferences,
  deadlinesOf,
  decisionCondition,
  decisionsBefore,
  DEFAULT_DECISIONS,
  getFlowDecision,
  getServiceTaskTopic,
  getUserTask,
  parseDecisionCondition,
  setFlowDecision,
  setServiceTaskTopic,
  setUserTask,
  stepsOf,
} from '../zeebe';

// The properties panel of STORY-104 as changes to the model: what it writes is the Camunda 8 of decision 0008,
// section 5, read back the same by zeebe-bpmn-moddle, as Camunda Modeler reads it.

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" xmlns:zeebe="http://camunda.org/schema/zeebe/1.0" id="defs" targetNamespace="https://persian-erp.example/bpmn">
  <bpmn:process id="leave_request" name="درخواست مرخصی" isExecutable="true">
    <bpmn:startEvent id="start" />
    <bpmn:sequenceFlow id="f1" sourceRef="start" targetRef="approve" />
    <bpmn:userTask id="approve" name="تأیید مدیر" />
    <bpmn:sequenceFlow id="f2" sourceRef="approve" targetRef="gw" />
    <bpmn:exclusiveGateway id="gw" name="تأیید شد؟" />
    <bpmn:sequenceFlow id="yes" sourceRef="gw" targetRef="hr" />
    <bpmn:sequenceFlow id="no" sourceRef="gw" targetRef="notify" />
    <bpmn:userTask id="hr" name="ثبت در منابع انسانی" />
    <bpmn:sequenceFlow id="f3" sourceRef="hr" targetRef="done" />
    <bpmn:serviceTask id="notify" name="خبر به درخواست‌دهنده" />
    <bpmn:sequenceFlow id="f4" sourceRef="notify" targetRef="done" />
    <bpmn:endEvent id="done" />
  </bpmn:process>
  <bpmndi:BPMNDiagram id="d1"><bpmndi:BPMNPlane id="p1" bpmnElement="leave_request">
    <bpmndi:BPMNShape id="start_di" bpmnElement="start"><dc:Bounds x="100" y="100" width="36" height="36" /></bpmndi:BPMNShape>
    <bpmndi:BPMNShape id="approve_di" bpmnElement="approve"><dc:Bounds x="180" y="78" width="100" height="80" /></bpmndi:BPMNShape>
    <bpmndi:BPMNEdge id="f1_di" bpmnElement="f1"><di:waypoint x="136" y="118" /><di:waypoint x="180" y="118" /></bpmndi:BPMNEdge>
  </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
</bpmn:definitions>`;

const moddle = () => new BpmnModdle({ zeebe });

async function load(xml = XML) {
  const m = moddle();
  const { rootElement: definitions, elementsById } = await m.fromXML(xml);
  return { m, definitions, byId: (id: string) => elementsById[id] as any };
}

async function roundTrip(m: any, definitions: any) {
  const { xml } = await m.toXML(definitions, { format: true });
  return { xml: xml as string, ...(await load(xml)) };
}

describe('the properties panel’s model (STORY-104)', () => {
  it('writes a role, a NocoBase form, a deadline and decisions as standard Camunda 8 extensions', async () => {
    const { m, definitions, byId } = await load();
    setUserTask(m, byId('approve'), {
      assignment: { kind: 'role', role: 'hr_manager' },
      form: { collection: 'leave_requests', form: 'k3x9form' },
      deadline: 'P2D',
      afterDeadline: 'none',
      decisions: [
        { label: 'تأیید', variable: 'approved', value: true },
        { label: 'رد', variable: 'approved', value: false },
      ],
    });
    const { xml, byId: read } = await roundTrip(m, definitions);
    expect(xml).toContain('<zeebe:userTask />');
    expect(xml).toContain('<zeebe:assignmentDefinition candidateGroups="hr_manager" />');
    expect(xml).toContain('<zeebe:formDefinition externalReference="nocobase:leave_requests/k3x9form" />');
    expect(xml).toContain('<zeebe:property name="persian-erp:deadline" value="P2D" />');
    expect(getUserTask(read('approve'))).toEqual({
      assignment: { kind: 'role', role: 'hr_manager' },
      form: { collection: 'leave_requests', form: 'k3x9form' },
      deadline: 'P2D',
      afterDeadline: 'none',
      decisions: [
        { label: 'تأیید', variable: 'approved', value: true },
        { label: 'رد', variable: 'approved', value: false },
      ],
    });
    // The diagram is kept.
    expect(xml).toContain('<bpmndi:BPMNShape id="approve_di" bpmnElement="approve">');
  });

  it('gives a step to a user, the requester or the assignee of an earlier step, and back to a role', async () => {
    const { m, definitions, byId } = await load();
    const steps = stepsOf(definitions);
    const hr = byId('hr');
    setUserTask(m, hr, { assignment: { kind: 'user', userId: '42' } });
    expect(hr.extensionElements.values.find((v: any) => v.$type === 'zeebe:AssignmentDefinition').assignee).toBe('42');
    expect(getUserTask(hr, steps).assignment).toEqual({ kind: 'user', userId: '42' });

    setUserTask(m, hr, { assignment: { kind: 'requester' } });
    expect(getUserTask(hr, steps).assignment).toEqual({ kind: 'requester' });

    setUserTask(m, hr, { assignment: { kind: 'previous', step: 'approve' } });
    let { xml, byId: read } = await roundTrip(m, definitions);
    expect(xml).toContain('<zeebe:assignmentDefinition assignee="=assignee_approve" />');
    expect(getUserTask(read('hr'), steps).assignment).toEqual({ kind: 'previous', step: 'approve' });

    setUserTask(m, hr, { assignment: { kind: 'role', role: 'hr' } });
    ({ xml } = await roundTrip(m, definitions));
    expect(xml).toContain('<zeebe:assignmentDefinition candidateGroups="hr" />');
    expect(xml).not.toContain('assignee=');
  });

  it('removes what is cleared and keeps the other properties', async () => {
    const { m, definitions, byId } = await load();
    const approve = byId('approve');
    setUserTask(m, approve, { deadline: 'PT4H', decisions: DEFAULT_DECISIONS, form: { collection: 'c', form: 'f' } });
    setUserTask(m, approve, { deadline: null, form: null });
    const { xml, byId: read } = await roundTrip(m, definitions);
    expect(xml).not.toContain('persian-erp:deadline');
    expect(xml).not.toContain('formDefinition');
    expect(getUserTask(read('approve')).decisions).toEqual(DEFAULT_DECISIONS);
    expect(() => setUserTask(m, approve, { deadline: 'P1W' })).toThrow();
    expect(() => setUserTask(m, byId('notify'), { deadline: 'P1D' })).toThrow();
  });

  it('runs the workflow «BPMN service task» of a topic at a service task', async () => {
    const { m, definitions, byId } = await load();
    setServiceTaskTopic(m, byId('notify'), 'notify-requester');
    const { xml, byId: read } = await roundTrip(m, definitions);
    expect(xml).toContain('<zeebe:taskDefinition type="notify-requester" retries="3" />');
    expect(getServiceTaskTopic(read('notify'))).toBe('notify-requester');
    setServiceTaskTopic(m, byId('notify'), null);
    expect(getServiceTaskTopic(byId('notify'))).toBeNull();
  });

  it('writes the FEEL condition of a gateway’s path from a decision of the step before it', async () => {
    const { m, definitions, byId } = await load();
    setUserTask(m, byId('approve'), { decisions: DEFAULT_DECISIONS });
    const found = decisionsBefore(byId('gw'));
    expect(found.map(({ task, decision }) => [task.id, decision.value])).toEqual([
      ['approve', true],
      ['approve', false],
    ]);
    setFlowDecision(m, byId('yes'), found[0].decision);
    setFlowDecision(m, byId('no'), found[1].decision);
    const { xml, byId: read } = await roundTrip(m, definitions);
    expect(read('yes').conditionExpression.body).toBe('=approved = true');
    expect(read('no').conditionExpression.body).toBe('=approved = false');
    expect(xml).toContain('xsi:type="bpmn:tFormalExpression"');
    expect(getFlowDecision(read('yes'))).toEqual({ variable: 'approved', value: true });
  });

  it('quotes text values in FEEL and reads them back', () => {
    expect(decisionCondition({ variable: 'result', value: 'نیاز به "اصلاح"' })).toBe('=result = "نیاز به \\"اصلاح\\""');
    expect(parseDecisionCondition('=result = "نیاز به \\"اصلاح\\""')).toEqual({ variable: 'result', value: 'نیاز به "اصلاح"' });
    expect(parseDecisionCondition('=amount > 1000')).toBeNull();
    expect(() => decisionCondition({ variable: 'not a name', value: true })).toThrow();
  });

  it('lists the deadlines for the process and warns about a role or a workflow that is gone', async () => {
    const { m, definitions, byId } = await load();
    setUserTask(m, byId('approve'), { assignment: { kind: 'role', role: 'old_role' }, deadline: 'P2D' });
    setUserTask(m, byId('hr'), { assignment: { kind: 'previous', step: 'approve' }, deadline: 'P1DT4H' });
    setServiceTaskTopic(m, byId('notify'), 'gone-topic');
    expect(deadlinesOf(definitions)).toEqual({ approve: 'P2D', hr: 'P1DT4H' });
    expect(checkReferences(definitions, { roles: ['hr_manager'], topics: ['notify-requester'] })).toEqual([
      {
        elementId: 'approve',
        name: 'تأیید مدیر',
        message: 'The role of this step no longer exists',
        params: { role: 'old_role' },
      },
      {
        elementId: 'notify',
        name: 'خبر به درخواست‌دهنده',
        message: 'The workflow of this step no longer exists',
        params: { topic: 'gone-topic' },
      },
    ]);
    expect(checkReferences(definitions, { roles: ['old_role'] })).toEqual([]);
  });

  it('opens the purchase request of the repository as it is', async () => {
    // The model of decision 0008 that runs on Camunda 8.10.7, written by hand before the panel.
    const fs = await import('fs');
    const path = await import('path');
    const file = path.resolve(__dirname, '../../../../../../../../bpmn/purchase-request.bpmn');
    const { definitions, byId } = await load(fs.readFileSync(file, 'utf8'));
    expect(getUserTask(byId('approve')).assignment).toEqual({ kind: 'role', role: 'purchase_manager' });
    expect(getServiceTaskTopic(byId('order'))).toBe('place-order');
    expect(getFlowDecision(byId('yes'))).toEqual({ variable: 'approved', value: true });
    const roles = ['purchase_manager', 'purchase_finance', 'purchase_storekeeper'];
    expect(checkReferences(definitions, { roles })).toEqual([]);
    expect(checkReferences(definitions, { roles: roles.slice(1) }).map((issue) => issue.elementId)).toEqual([
      'approve',
      'followup',
    ]);
  });
});
