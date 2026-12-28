// The properties panel of the process designer (STORY-104): the selected step's assignee, form, deadline, decisions,
// workflow or condition, picked from NocoBase lists and written into the model by ./zeebe.ts. The BPMN editor of
// STORY-103 shows it beside the canvas for the selected shape and calls onChange to redraw and mark the model as
// changed. Right to left with logical CSS properties; technical names (roles, topics, FEEL) are shown left to right.

import { Alert, Button, Empty, Form, Input, InputNumber, Radio, Select, Space, Typography } from 'antd';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
// @ts-ignore
import pkg from '../../../package.json';
import { listCollections, listForms, listRoles, listServiceWorkflows, listUsers, Option, PanelApi } from './sources';
import {
  AfterDeadline,
  Assignment,
  AssigneeKind,
  assignmentMode,
  Decision,
  decisionsBefore,
  DEFAULT_DECISIONS,
  getFlowDecision,
  getProcessCollection,
  getServiceTaskTopic,
  getUserTask,
  is,
  isVariableName,
  Moddle,
  ModdleElement,
  setFlowDecision,
  setProcessCollection,
  setServiceTaskTopic,
  setUserTask,
  stepsOf,
  UserTaskSettings,
} from './zeebe';

export interface PropertiesPanelProps {
  api: PanelApi;
  moddle: Moddle;
  /** The model's bpmn:Definitions, for the earlier steps of an assignee. */
  definitions: ModdleElement;
  /** The selected element's business object; nothing selected shows a hint. */
  element: ModdleElement | null;
  /** The collection of the process's records, whose forms a human task can open; by default the model's own. */
  collection?: string;
  onChange?: (element: ModdleElement) => void;
}

/** A deadline of whole days and hours as an ISO 8601 duration, null for none. */
export function toDuration(days?: number | null, hours?: number | null) {
  const d = Math.max(0, Math.floor(Number(days) || 0));
  const h = Math.max(0, Math.floor(Number(hours) || 0));
  if (!d && !h) return null;
  return `P${d ? `${d}D` : ''}${h ? `T${h}H` : ''}`;
}

export function fromDuration(duration: string | null) {
  const match = duration ? /^P(?:(\d+)D)?(?:T(?:(\d+)H)?)?/.exec(duration) : null;
  return { days: match?.[1] ? Number(match[1]) : null, hours: match?.[2] ? Number(match[2]) : null };
}

const ltr = { direction: 'ltr' as const };

function useT() {
  const { t } = useTranslation([pkg.name, 'client']);
  return t;
}

function useList(load: () => Promise<Option[]>, deps: unknown[]) {
  const [options, setOptions] = useState<Option[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    load()
      .then((list) => alive && setOptions(list))
      .catch(() => alive && setOptions([]))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, deps);
  return { options, loading };
}

function UserTaskProperties({ api, moddle, definitions, element, collection: given, onChange }: PropertiesPanelProps) {
  const t = useT();
  const collection = given ?? getProcessCollection(definitions) ?? undefined;
  const steps = useMemo(() => stepsOf(definitions), [definitions]);
  const [settings, setSettings] = useState<UserTaskSettings>(() => getUserTask(element, steps));
  useEffect(() => setSettings(getUserTask(element, steps)), [element, steps]);

  const roles = useList(() => listRoles(api, (key) => t(key)), [api]);
  const [userSearch, setUserSearch] = useState('');
  const users = useList(() => listUsers(api, userSearch), [api, userSearch]);
  const forms = useList(() => listForms(api, collection || ''), [api, collection]);

  const update = useCallback(
    (change: Partial<UserTaskSettings>) => {
      setUserTask(moddle, element, change);
      setSettings(getUserTask(element, steps));
      onChange?.(element);
    },
    [moddle, element, steps, onChange],
  );

  const assignment = settings.assignment;
  const kind = assignment?.kind;
  const setKind = (next: AssigneeKind) => {
    // A kind that needs a choice is written once the choice is made.
    if (next === 'requester') update({ assignment: { kind: next } });
    else setSettings({ ...settings, assignment: { kind: next } as Assignment });
  };
  const earlier = steps.filter((step) => step !== element && is(step, 'bpmn:UserTask'));
  const { days, hours } = fromDuration(settings.deadline);
  const decisions = settings.decisions;

  return (
    <Form layout="vertical" size="small">
      <Form.Item label={t('Assignee')}>
        <Radio.Group value={kind} onChange={(e) => setKind(e.target.value)}>
          <Space direction="vertical">
            <Radio value="role">{t('A role')}</Radio>
            <Radio value="user">{t('A user')}</Radio>
            <Radio value="requester">{t('The requester')}</Radio>
            <Radio value="previous">{t('The assignee of an earlier step')}</Radio>
          </Space>
        </Radio.Group>
      </Form.Item>
      {kind === 'role' && (
        <Form.Item label={t('Role')}>
          <Select
            showSearch
            optionFilterProp="label"
            loading={roles.loading}
            options={roles.options}
            value={assignment?.role}
            onChange={(role) => update({ assignment: { kind: 'role', role } })}
            aria-label={t('Role')}
          />
        </Form.Item>
      )}
      {kind === 'user' && (
        <Form.Item label={t('User')}>
          <Select
            showSearch
            filterOption={false}
            onSearch={setUserSearch}
            loading={users.loading}
            options={users.options}
            value={assignment?.userId}
            onChange={(userId) => update({ assignment: { kind: 'user', userId } })}
            aria-label={t('User')}
          />
        </Form.Item>
      )}
      {kind === 'previous' && (
        <Form.Item label={t('Earlier step')}>
          <Select
            options={earlier.map((step) => ({ value: step.id, label: step.name || step.id }))}
            value={assignment?.step}
            onChange={(step) => update({ assignment: { kind: 'previous', step } })}
            aria-label={t('Earlier step')}
          />
        </Form.Item>
      )}
      {assignment && (
        <Form.Item label={t('How the task is given')}>
          <Radio.Group value={assignmentMode(assignment)} disabled>
            <Radio value="claim">{t('To the group, and one member claims it')}</Radio>
            <Radio value="direct">{t('Directly to one person')}</Radio>
          </Radio.Group>
        </Form.Item>
      )}

      <Form.Item label={t('Form')} extra={collection ? undefined : t('Choose the collection of the process first')}>
        <Select
          allowClear
          disabled={!collection}
          loading={forms.loading}
          options={forms.options}
          value={settings.form?.form}
          onChange={(form) => update({ form: form && collection ? { collection, form } : null })}
          aria-label={t('Form')}
        />
      </Form.Item>

      <Form.Item label={t('Deadline')} extra={t('Counted in working days and hours of the working calendar')}>
        <Space wrap>
          <InputNumber
            min={0}
            value={days}
            addonAfter={t('working days')}
            onChange={(value) => update({ deadline: toDuration(value as number, hours) })}
            aria-label={t('working days')}
          />
          <InputNumber
            min={0}
            value={hours}
            addonAfter={t('working hours')}
            onChange={(value) => update({ deadline: toDuration(days, value as number) })}
            aria-label={t('working hours')}
          />
        </Space>
      </Form.Item>
      {settings.deadline && (
        <Form.Item label={t('After the deadline')}>
          <Radio.Group
            value={settings.afterDeadline}
            onChange={(e) => update({ afterDeadline: e.target.value as AfterDeadline })}
          >
            <Radio value="alert">{t('Send the overdue alert')}</Radio>
            <Radio value="none">{t('Only show the task as overdue')}</Radio>
          </Radio.Group>
        </Form.Item>
      )}

      <Form.Item label={t('Decision buttons')}>
        <DecisionList
          decisions={decisions}
          onChange={(next) => update({ decisions: next })}
          onDefaults={() => update({ decisions: DEFAULT_DECISIONS.map((item) => ({ ...item, label: t(item.label) })) })}
        />
      </Form.Item>
    </Form>
  );
}

function DecisionList({
  decisions,
  onChange,
  onDefaults,
}: {
  decisions: Decision[];
  onChange: (decisions: Decision[]) => void;
  onDefaults: () => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState<{ label: string; variable: string; value: string }>({
    label: '',
    variable: 'approved',
    value: 'true',
  });
  const valueOf = (text: string): boolean | string => (text === 'true' ? true : text === 'false' ? false : text);
  const valid = draft.label.trim() && isVariableName(draft.variable) && draft.value !== '';
  return (
    <Space direction="vertical" style={{ inlineSize: '100%' }}>
      {decisions.map((decision, index) => (
        <Space key={`${decision.variable}-${index}`} style={{ justifyContent: 'space-between', inlineSize: '100%' }}>
          <span>
            {decision.label}{' '}
            <Typography.Text type="secondary" code style={ltr}>
              {decision.variable} = {String(decision.value)}
            </Typography.Text>
          </span>
          <Button size="small" type="link" danger onClick={() => onChange(decisions.filter((_, i) => i !== index))}>
            {t('Remove')}
          </Button>
        </Space>
      ))}
      {!decisions.length && (
        <Button size="small" onClick={onDefaults}>
          {t('Add approve and reject')}
        </Button>
      )}
      <Space.Compact>
        <Input
          placeholder={t('Button label')}
          value={draft.label}
          onChange={(e) => setDraft({ ...draft, label: e.target.value })}
          aria-label={t('Button label')}
        />
        <Input
          style={ltr}
          placeholder="approved"
          value={draft.variable}
          onChange={(e) => setDraft({ ...draft, variable: e.target.value })}
          aria-label={t('Variable')}
        />
        <Input
          style={ltr}
          placeholder="true"
          value={draft.value}
          onChange={(e) => setDraft({ ...draft, value: e.target.value })}
          aria-label={t('Value')}
        />
        <Button
          disabled={!valid}
          onClick={() => {
            onChange([...decisions, { label: draft.label.trim(), variable: draft.variable, value: valueOf(draft.value) }]);
            setDraft({ ...draft, label: '' });
          }}
        >
          {t('Add')}
        </Button>
      </Space.Compact>
    </Space>
  );
}

function ServiceTaskProperties({ api, moddle, element, onChange }: PropertiesPanelProps) {
  const t = useT();
  const [topic, setTopic] = useState(() => getServiceTaskTopic(element));
  useEffect(() => setTopic(getServiceTaskTopic(element)), [element]);
  const workflows = useList(() => listServiceWorkflows(api), [api]);
  const options = workflows.options.map((option) => ({
    value: option.value,
    label: (option as Option & { enabled?: boolean }).enabled
      ? option.label
      : `${option.label} (${t('Off')})`,
  }));
  return (
    <Form layout="vertical" size="small">
      <Form.Item
        label={t('Workflow')}
        extra={t('Workflows with the event «BPMN service task»; the task waits for the workflow to finish')}
      >
        <Select
          allowClear
          showSearch
          optionFilterProp="label"
          loading={workflows.loading}
          options={options}
          value={topic ?? undefined}
          onChange={(value) => {
            setServiceTaskTopic(moddle, element, value || null);
            setTopic(getServiceTaskTopic(element));
            onChange?.(element);
          }}
          aria-label={t('Workflow')}
        />
      </Form.Item>
      {topic && (
        <Typography.Text type="secondary">
          {t('Topic')}: <Typography.Text code style={ltr}>{topic}</Typography.Text>
        </Typography.Text>
      )}
    </Form>
  );
}

function FlowProperties({ moddle, element, onChange }: PropertiesPanelProps) {
  const t = useT();
  const gateway = element.sourceRef;
  const found = useMemo(() => decisionsBefore(gateway), [gateway]);
  const [current, setCurrent] = useState(() => getFlowDecision(element));
  useEffect(() => setCurrent(getFlowDecision(element)), [element]);
  const key = (decision: Pick<Decision, 'variable' | 'value'>) => `${decision.variable}=${JSON.stringify(decision.value)}`;
  const isDefault = gateway?.default === element;
  if (isDefault) return <Alert type="info" showIcon message={t('This is the default path of the gateway')} />;
  return (
    <Form layout="vertical" size="small">
      <Form.Item
        label={t('Take this path when')}
        extra={found.length ? undefined : t('The steps before this gateway have no decision buttons')}
      >
        <Select
          allowClear
          options={found.map(({ task, decision }) => ({
            value: key(decision),
            label: `${task.name || task.id}: ${decision.label}`,
          }))}
          value={current ? key(current) : undefined}
          onChange={(value) => {
            const picked = found.find(({ decision }) => key(decision) === value)?.decision ?? null;
            setFlowDecision(moddle, element, picked);
            setCurrent(getFlowDecision(element));
            onChange?.(element);
          }}
          aria-label={t('Take this path when')}
        />
      </Form.Item>
      {element.conditionExpression?.body && (
        <Typography.Text code style={ltr}>
          {element.conditionExpression.body}
        </Typography.Text>
      )}
    </Form>
  );
}

function ProcessProperties({ api, moddle, definitions, element, onChange }: PropertiesPanelProps) {
  const t = useT();
  const [collection, setCollection] = useState(() => getProcessCollection(definitions));
  useEffect(() => setCollection(getProcessCollection(definitions)), [definitions, element]);
  const collections = useList(() => listCollections(api, (key) => t(key)), [api]);
  return (
    <Form layout="vertical" size="small">
      <Form.Item
        label={t('Collection of the process')}
        extra={t('Each instance belongs to one record of this collection; its human tasks open the forms of it')}
      >
        <Select
          allowClear
          showSearch
          optionFilterProp="label"
          loading={collections.loading}
          options={collections.options}
          value={collection ?? undefined}
          onChange={(value) => {
            setProcessCollection(moddle, definitions, value || null);
            setCollection(getProcessCollection(definitions));
            onChange?.(element);
          }}
          aria-label={t('Collection of the process')}
        />
      </Form.Item>
    </Form>
  );
}

export function PropertiesPanel(props: PropertiesPanelProps) {
  const t = useT();
  const { element } = props;
  let body: React.ReactNode;
  if (!element) body = <Empty description={t('Select a step to see its properties')} />;
  else if (is(element, 'bpmn:Process')) body = <ProcessProperties {...props} />;
  else if (is(element, 'bpmn:UserTask')) body = <UserTaskProperties {...props} />;
  else if (is(element, 'bpmn:ServiceTask')) body = <ServiceTaskProperties {...props} />;
  else if (is(element, 'bpmn:SequenceFlow') && is(element.sourceRef, 'bpmn:ExclusiveGateway')) {
    body = <FlowProperties {...props} />;
  } else body = <Empty description={t('This element has no properties to set here')} />;
  return (
    <div className="persian-erp-properties-panel" style={{ paddingInline: 12, paddingBlock: 8 }}>
      {element && (
        <Typography.Title level={5} style={{ marginBlockStart: 0 }}>
          {element.name || element.id}
        </Typography.Title>
      )}
      {body}
    </div>
  );
}

export default PropertiesPanel;
