// Settings > BPMN engine > Process instances (STORY-098): the list of instances of both builders, and the page of one
// instance: its path on the diagram (done green, current blue, the rest grey), its history with names, decisions and
// Jalali times, its connection log with correlation IDs, and the work of a process manager. The page talks to the
// server only through `api`, so the v1 and v2 clients both use it; everything checks the snippet «manage instances».

import {
  Alert,
  App,
  Button,
  Card,
  Empty,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
// @ts-ignore
import pkg from '../../package.json';
import { formatDate } from '../client-v2/TaskInbox';
import { Diagram, parseDiagram, PathElement, pathStates, ShapeState, workflowOrder } from './bpmnDiagram';

export interface InstanceApi {
  request(config: Record<string, unknown>): Promise<{ data: any }>;
}

/** An instance by the ID of its row, or by its builder and its ID there (as the monitoring page links to it). */
export type InstanceRef = { id: string } | { builder: string; instanceId: string };

const byRow = (instance: InstanceRef): instance is { id: string } => 'id' in instance;

interface Person {
  id: number | string;
  nickname: string | null;
}

interface HistoryEntry {
  kind: string;
  at: string | null;
  stepId: string | null;
  stepName: string | null;
  state: string | null;
  user: Person | null;
  decision: { field: string; label: string | null; type: string; value: unknown }[] | null;
  comment: string | null;
  reason: string | null;
  assignees: Person[] | null;
  candidateGroups: string[] | null;
  dueAt: string | null;
  detail: Record<string, any> | null;
}

interface WorkflowNode {
  id: number;
  key: string;
  title: string | null;
  type: string;
  upstreamId: number | null;
  downstreamId: number | null;
  branchIndex: number | null;
}

export interface InstanceDetail {
  instance: Record<string, any>;
  engineError: string | null;
  status: string;
  actions: string[];
  diagram: { kind: 'bpmn'; xml: string } | { kind: 'workflow'; nodes: WorkflowNode[] } | null;
  path: { elements: PathElement[]; flows: string[] | null };
  steps: { id: string; name: string | null; type: string }[];
  tasks: { id: string; name: string | null; stepId: string; assignee: Person | null; candidateGroups: string[] }[];
  history: HistoryEntry[];
}

interface EventRow {
  id: number;
  createdAt: string;
  direction: string;
  event: string;
  correlationId: string;
  durationMs: number | null;
  status: string;
  error: string | null;
}

const errorMessage = (error: any) =>
  error?.response?.data?.errors?.map((e: { message: string }) => e.message).join('\n') ||
  error?.message ||
  String(error);

const STATUS_COLORS: Record<string, string> = {
  active: 'blue',
  suspended: 'gold',
  incident: 'red',
  failed: 'red',
  rejected: 'orange',
  completed: 'green',
  canceled: 'default',
};

const COLORS: Record<ShapeState, { stroke: string; fill: string; width: number; text: string }> = {
  done: { stroke: '#1f7a44', fill: '#e8f5ee', width: 2, text: '#1f2937' },
  current: { stroke: '#1458c4', fill: '#eaf2ff', width: 3, text: '#1f2937' },
  terminated: { stroke: '#a7afbd', fill: '#f3f4f6', width: 1.4, text: '#5b6475' },
  none: { stroke: '#a7afbd', fill: '#ffffff', width: 1.4, text: '#5b6475' },
};

type Translate = (key: string, options?: Record<string, unknown>) => string;

const labelsOf = (t: Translate) => ({
  status: (status: string) =>
    (({
      active: t('Active'),
      suspended: t('Suspended'),
      incident: t('Incident'),
      failed: t('Failed'),
      rejected: t('Rejected'),
      completed: t('Completed'),
      canceled: t('Canceled'),
    } as Record<string, string>)[status] ?? status),
  action: (action: string) =>
    (({
      assign: t('Give the task to someone else'),
      suspend: t('Suspend'),
      resume: t('Resume'),
      move: t('Move to another step'),
      cancel: t('Call off the instance, with a reason'),
    } as Record<string, string>)[action] ?? action),
  event: (event: string) =>
    (({
      start: t('Start of the instance'),
      message: t('Message'),
      'task.complete': t('Task done'),
      'task.deadline': t('Deadline of a task'),
      'instance.sync': t('Read from the engine'),
      'instance.reconcile': t('Nightly check'),
      'instance.refresh': t('Read again'),
      'instance.assign': t('Task given to someone else'),
      'instance.suspend': t('Suspended'),
      'instance.resume': t('Resumed'),
      'instance.cancel': t('Canceled'),
      'instance.move': t('Moved to another step'),
      'incident.retry': t('Try again'),
      'serviceTask.received': t('Service task received'),
      'serviceTask.complete': t('Service task done'),
      'serviceTask.fail': t('Service task failed'),
    } as Record<string, string>)[event] ?? event),
});

const name = (person: Person | null | undefined, t: Translate) =>
  person ? person.nickname || t('User {{id}}', { id: person.id }) : t('The system');

// --- the path on the diagram -----------------------------------------------------------------------------------------

const Legend = () => {
  const { t } = useTranslation([pkg.name, 'client']);
  const item = (state: ShapeState, label: string) => (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <span
        style={{
          width: 14,
          height: 10,
          border: `2px ${state === 'none' ? 'dashed' : 'solid'} ${COLORS[state].stroke}`,
          background: COLORS[state].fill,
          boxSizing: 'border-box',
        }}
      />
      {label}
    </span>
  );
  return (
    <Space size="large" wrap style={{ fontSize: 13 }}>
      {item('done', t('Done'))}
      {item('current', t('It is here now'))}
      {item('none', t('Not reached'))}
    </Space>
  );
};

/** The model's own layout with the path of the instance; the canvas stays left to right, as it was drawn. */
export const BpmnPath = ({
  diagram,
  elements,
  flows,
}: {
  diagram: Diagram;
  elements: PathElement[];
  flows: string[] | null;
}) => {
  const { t } = useTranslation([pkg.name, 'client']);
  const { states, taken } = pathStates(diagram, elements, flows);
  const { box } = diagram;
  const current = diagram.shapes.filter((shape) => states.get(shape.id) === 'current').map((s) => s.name || s.id);
  return (
    <div style={{ overflowX: 'auto', direction: 'ltr' }}>
      <svg
        viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`}
        width="100%"
        style={{ minWidth: Math.min(box.width, 760), maxHeight: 420, display: 'block' }}
        role="img"
        aria-label={t('The path of this instance; it is now at {{steps}}', { steps: current.join('، ') || '—' })}
        data-testid="bpm-instance-diagram"
      >
        <defs>
          {(['done', 'none'] as const).map((state) => (
            <marker
              key={state}
              id={`bpm-arrow-${state}`}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill={state === 'done' ? COLORS.done.stroke : '#b9c0cc'} />
            </marker>
          ))}
        </defs>
        {diagram.edges.map((edge) => {
          const done = taken.has(edge.id);
          const middle = edge.points[Math.floor((edge.points.length - 1) / 2)];
          return (
            <g key={edge.id} data-flow={edge.id} data-state={done ? 'done' : 'none'}>
              <polyline
                points={edge.points.map((p) => `${p.x},${p.y}`).join(' ')}
                fill="none"
                stroke={done ? COLORS.done.stroke : '#b9c0cc'}
                strokeWidth={done ? 2.4 : 1.3}
                strokeDasharray={done ? undefined : '5 4'}
                markerEnd={`url(#bpm-arrow-${done ? 'done' : 'none'})`}
              />
              {edge.name ? (
                <text x={middle.x + 4} y={middle.y - 6} fontSize={11} fill="#5b6475">
                  {edge.name}
                </text>
              ) : null}
            </g>
          );
        })}
        {diagram.shapes.map((shape) => {
          const state = states.get(shape.id) ?? 'none';
          const color = COLORS[state];
          const cx = shape.x + shape.width / 2;
          const cy = shape.y + shape.height / 2;
          const props = { fill: color.fill, stroke: color.stroke, strokeWidth: color.width };
          let figure: React.ReactNode;
          if (shape.kind === 'event') {
            figure = (
              <circle
                cx={cx}
                cy={cy}
                r={Math.min(shape.width, shape.height) / 2}
                {...props}
                strokeWidth={shape.end ? 3 : color.width}
              />
            );
          } else if (shape.kind === 'gateway') {
            figure = (
              <polygon
                points={`${cx},${shape.y} ${shape.x + shape.width},${cy} ${cx},${shape.y + shape.height} ${
                  shape.x
                },${cy}`}
                {...props}
              />
            );
          } else {
            figure = <rect x={shape.x} y={shape.y} width={shape.width} height={shape.height} rx={10} {...props} />;
          }
          // Tasks carry their name inside; events and gateways under them.
          const inside = shape.kind === 'task' || shape.kind === 'other';
          return (
            <g key={shape.id} data-element={shape.id} data-state={state}>
              {state === 'current' && shape.kind === 'task' ? (
                <rect
                  x={shape.x - 6}
                  y={shape.y - 6}
                  width={shape.width + 12}
                  height={shape.height + 12}
                  rx={14}
                  fill="none"
                  stroke={COLORS.current.stroke}
                  strokeDasharray="4 3"
                />
              ) : null}
              {figure}
              {shape.name ? (
                <text
                  x={cx}
                  y={inside ? cy + 4 : shape.y + shape.height + 16}
                  textAnchor="middle"
                  fontSize={12}
                  fill={color.text}
                  fontWeight={state === 'current' ? 700 : 400}
                  style={{ direction: 'rtl', unicodeBidi: 'plaintext' } as React.CSSProperties}
                >
                  {shape.name}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

/** A workflow of NocoBase: its nodes in the order they run, each coloured by where the execution has been. */
export const WorkflowPath = ({ nodes, elements }: { nodes: WorkflowNode[]; elements: PathElement[] }) => {
  const { states } = pathStates(null, elements, []);
  const order = workflowOrder(nodes);
  if (!order.length) return <Empty />;
  return (
    <ol
      style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexWrap: 'wrap', gap: 8 }}
      data-testid="bpm-instance-diagram"
    >
      {order.map(({ node, depth }, index) => {
        const state = states.get(node.key) ?? 'none';
        const color = COLORS[state];
        return (
          <li
            key={node.id}
            data-element={node.key}
            data-state={state}
            style={{ display: 'flex', alignItems: 'center', gap: 8 }}
          >
            {index ? <span aria-hidden="true">←</span> : null}
            <span
              style={{
                border: `${color.width}px ${state === 'none' ? 'dashed' : 'solid'} ${color.stroke}`,
                background: color.fill,
                color: color.text,
                borderRadius: 8,
                padding: '6px 12px',
                marginInlineStart: depth * 12,
                fontWeight: state === 'current' ? 700 : 400,
              }}
            >
              {node.title || node.type}
            </span>
          </li>
        );
      })}
    </ol>
  );
};

// --- the history -----------------------------------------------------------------------------------------------------

const HistoryList = ({ entries }: { entries: HistoryEntry[] }) => {
  const { t, i18n } = useTranslation([pkg.name, 'client']);
  const date = (value: string | null) => (value ? formatDate(value, i18n.language) : '—');
  const step = (entry: HistoryEntry) => entry.stepName || entry.stepId || '—';
  const decisionText = (item: NonNullable<HistoryEntry['decision']>[number]) => {
    if (item.type === 'status')
      return item.value === 'resolved' ? t('Approved') : item.value === 'rejected' ? t('Rejected') : String(item.value);
    const value = typeof item.value === 'boolean' ? (item.value ? t('Yes') : t('No')) : String(item.value);
    return item.label ? `${item.label} ${value}` : value;
  };
  const text = (entry: HistoryEntry) => {
    const user = name(entry.user, t);
    switch (entry.kind) {
      case 'start':
        return entry.user ? t('{{user}} started it', { user }) : t('It started');
      case 'task':
        return t('{{user}} did «{{step}}»', { user, step: step(entry) });
      case 'step':
        return entry.state === 'terminated'
          ? t('«{{step}}» was stopped', { step: step(entry) })
          : t('«{{step}}» was done', { step: step(entry) });
      case 'assign':
        return t('{{user}} gave «{{step}}» to {{to}}', {
          user,
          step: step(entry),
          to: entry.detail?.toUser ? name(entry.detail.toUser, t) : t('User {{id}}', { id: entry.detail?.to }),
        });
      case 'suspend':
        return t('{{user}} suspended it', { user });
      case 'resume':
        return t('{{user}} resumed it', { user });
      case 'cancel':
        return t('{{user}} canceled it', { user });
      case 'move':
        return t('{{user}} moved it to «{{step}}»', { user, step: step(entry) });
      case 'migrate':
        return entry.detail?.ok
          ? t('{{user}} moved it to version {{version}}', { user, version: entry.detail?.to })
          : t('{{user}} could not move it to version {{version}}', { user, version: entry.detail?.to });
      case 'current':
        return t('It waits at «{{step}}»', { step: step(entry) });
      default:
        return entry.kind;
    }
  };
  if (!entries.length) return <Empty />;
  return (
    <ol style={{ listStyle: 'none', margin: 0, padding: 0 }} data-testid="bpm-instance-history">
      {entries.map((entry, index) => {
        const current = entry.kind === 'current';
        const last = index === entries.length - 1;
        return (
          <li key={index} style={{ display: 'flex', gap: 10 }} data-kind={entry.kind}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              <span
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: '50%',
                  marginBlockStart: 4,
                  background: current
                    ? COLORS.current.stroke
                    : entry.state === 'terminated'
                    ? '#a7afbd'
                    : COLORS.done.stroke,
                  boxShadow: current ? '0 0 0 4px #d6e6ff' : undefined,
                }}
              />
              {last ? null : <span style={{ width: 2, flexGrow: 1, background: '#d5dbe4' }} />}
            </div>
            <div style={{ paddingBlockEnd: 14, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {current ? t('Since {{date}}', { date: date(entry.at) }) : date(entry.at)}
              </Typography.Text>
              <span>{text(entry)}</span>
              {entry.decision?.length ? (
                <span>
                  {entry.decision.map((item) => (
                    <Tag key={item.field} color="green">
                      {decisionText(item)}
                    </Tag>
                  ))}
                </span>
              ) : null}
              {entry.comment ? <Typography.Text type="secondary">«{entry.comment}»</Typography.Text> : null}
              {entry.reason ? (
                <Typography.Text type="secondary">{t('Reason: {{reason}}', { reason: entry.reason })}</Typography.Text>
              ) : null}
              {current && entry.assignees?.length ? (
                <span>{t('With {{names}}', { names: entry.assignees.map((p) => name(p, t)).join('، ') })}</span>
              ) : null}
              {current && !entry.assignees?.length && entry.candidateGroups?.length ? (
                <span>
                  {t('For the roles {{roles}}; no one has taken it yet', { roles: entry.candidateGroups.join('، ') })}
                </span>
              ) : null}
              {current && entry.dueAt ? (
                <Typography.Text type="warning">{t('Due {{date}}', { date: date(entry.dueAt) })}</Typography.Text>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
};

// --- the connection log ----------------------------------------------------------------------------------------------

const ConnectionLog = ({ api, instanceId, version }: { api: InstanceApi; instanceId: string; version: number }) => {
  const { t, i18n } = useTranslation([pkg.name, 'client']);
  const labels = labelsOf(t);
  const [rows, setRows] = useState<EventRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .request({
        url: 'bpmEvents:list',
        params: { filter: { instanceId }, sort: ['createdAt', 'id'], pageSize: 200 },
      })
      .then(({ data }) => alive && (setRows(data?.data ?? []), setError('')))
      .catch((e) => alive && setError(errorMessage(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [api, instanceId, version]);
  if (error) return <Alert type="error" showIcon message={error} />;
  return (
    <Table<EventRow>
      rowKey="id"
      size="small"
      loading={loading}
      dataSource={rows}
      pagination={false}
      scroll={{ x: true }}
      data-testid="bpm-instance-log"
      columns={[
        { title: t('Time'), dataIndex: 'createdAt', render: (value) => formatDate(value, i18n.language) },
        {
          title: t('Direction'),
          dataIndex: 'direction',
          render: (value) => (value === 'in' ? t('From the engine') : t('To the engine')),
        },
        { title: t('Event'), dataIndex: 'event', render: (value) => labels.event(value) },
        {
          title: t('Correlation ID'),
          dataIndex: 'correlationId',
          render: (value) => (
            <Typography.Text code style={{ direction: 'ltr', unicodeBidi: 'isolate' }}>
              {value}
            </Typography.Text>
          ),
        },
        {
          title: t('Duration'),
          dataIndex: 'durationMs',
          render: (value) => (value === null || value === undefined ? '—' : t('{{ms}} ms', { ms: value })),
        },
        {
          title: t('Result'),
          dataIndex: 'status',
          render: (value, row) =>
            value === 'ok' ? (
              <Tag color="green">{t('Succeeded')}</Tag>
            ) : (
              <Tag color="red" title={row.error ?? ''}>
                {row.error || t('Failed')}
              </Tag>
            ),
        },
      ]}
    />
  );
};

// --- the work of a process manager -----------------------------------------------------------------------------------

const ManagerActions = ({ api, detail, onDone }: { api: InstanceApi; detail: InstanceDetail; onDone: () => void }) => {
  const { t } = useTranslation([pkg.name, 'client']);
  const labels = labelsOf(t);
  const { message } = App.useApp();
  const [action, setAction] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [people, setPeople] = useState<Person[]>([]);
  const [form] = Form.useForm();

  const searchPeople = useCallback(
    async (q = '') => {
      try {
        const { data } = await api.request({ url: 'bpmInstances:people', params: { q } });
        setPeople(data?.data ?? []);
      } catch (e) {
        message.error(errorMessage(e));
      }
    },
    [api, message],
  );

  const open = (name: string) => {
    form.resetFields();
    if (name === 'assign') {
      searchPeople();
      if (detail.tasks.length === 1) form.setFieldsValue({ taskId: detail.tasks[0].id });
    }
    setAction(name);
  };

  const submit = async () => {
    let values: Record<string, unknown>;
    try {
      values = await form.validateFields();
    } catch {
      // The form shows what is missing.
      return;
    }
    setSaving(true);
    try {
      await api.request({
        url: `bpmInstances:${action}`,
        method: 'post',
        params: { filterByTk: detail.instance.id },
        data: values,
      });
      message.success(t('Done'));
      setAction(null);
      onDone();
    } catch (e) {
      message.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  if (!detail.actions.length) {
    return <Typography.Text type="secondary">{t('There is no work to do on this instance now')}</Typography.Text>;
  }
  const reasonRequired = action === 'cancel' || action === 'suspend' || action === 'move';
  return (
    <>
      <Space wrap>
        {detail.actions.map((name) => (
          <Button key={name} danger={name === 'cancel'} onClick={() => open(name)} data-action={name}>
            {labels.action(name)}
          </Button>
        ))}
      </Space>
      <Modal
        open={!!action}
        title={action ? labels.action(action) : ''}
        okText={t('Confirm')}
        cancelText={t('Back')}
        okButtonProps={{ danger: action === 'cancel', loading: saving }}
        onOk={submit}
        onCancel={() => setAction(null)}
        destroyOnClose
      >
        <Form form={form} layout="vertical" preserve={false}>
          {action === 'assign' ? (
            <>
              <Form.Item name="taskId" label={t('Task')} rules={[{ required: true, message: t('Choose the task') }]}>
                <Select options={detail.tasks.map((task) => ({ value: task.id, label: task.name || task.stepId }))} />
              </Form.Item>
              <Form.Item
                name="userId"
                label={t('Give it to')}
                rules={[{ required: true, message: t('Choose the user to give the task to') }]}
              >
                <Select
                  showSearch
                  filterOption={false}
                  onSearch={(q) => searchPeople(q)}
                  options={people.map((person) => ({ value: person.id, label: name(person, t) }))}
                />
              </Form.Item>
            </>
          ) : null}
          {action === 'move' ? (
            <Form.Item
              name="to"
              label={t('Step to move to')}
              rules={[{ required: true, message: t('Choose the step to move to') }]}
            >
              <Select options={detail.steps.map((step) => ({ value: step.id, label: step.name || step.id }))} />
            </Form.Item>
          ) : null}
          <Form.Item
            name="reason"
            label={t('Reason')}
            rules={reasonRequired ? [{ required: true, whitespace: true, message: t('Write the reason') }] : []}
          >
            <Input.TextArea rows={3} maxLength={2000} />
          </Form.Item>
        </Form>
        <Typography.Text type="secondary">
          {t('Each piece of work stays in the history with the name, time and reason.')}
        </Typography.Text>
      </Modal>
    </>
  );
};

// --- one instance ----------------------------------------------------------------------------------------------------

export const InstancePage = ({
  api,
  instance,
  onBack,
}: {
  api: InstanceApi;
  instance: InstanceRef;
  onBack?: () => void;
}) => {
  const { t, i18n } = useTranslation([pkg.name, 'client']);
  const labels = labelsOf(t);
  const { message } = App.useApp();
  const [detail, setDetail] = useState<InstanceDetail | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = byRow(instance)
        ? { filterByTk: instance.id }
        : (instance as { builder: string; instanceId: string });
      const { data } = await api.request({ url: 'bpmInstances:detail', params });
      setDetail(data?.data ?? null);
      setError('');
      setVersion((v) => v + 1);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [api, instance]);

  useEffect(() => {
    load();
  }, [load]);

  const refresh = async () => {
    try {
      await api.request({ url: 'bpmInstances:refresh', method: 'post', params: { filterByTk: detail?.instance.id } });
      await load();
    } catch (e) {
      message.error(errorMessage(e));
    }
  };

  const diagram = useMemo(() => (detail?.diagram?.kind === 'bpmn' ? parseDiagram(detail.diagram.xml) : null), [detail]);

  if (!detail) {
    return loading ? (
      <Spin />
    ) : (
      <Alert type="error" showIcon message={error || t('There is no such process instance')} />
    );
  }
  const row = detail.instance;
  const date = (value: string | null | undefined) => (value ? formatDate(value, i18n.language) : '—');
  const title = row.process?.title || row.processKey;
  const current = detail.history
    .filter((entry) => entry.kind === 'current')
    .map((entry) => entry.stepName || entry.stepId);
  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }} data-testid="bpm-instance-page">
      {onBack ? (
        <Button type="link" onClick={onBack} style={{ paddingInline: 0 }}>
          {t('Back to the instances')}
        </Button>
      ) : null}
      <Space wrap align="center" style={{ justifyContent: 'space-between', width: '100%' }}>
        <Space direction="vertical" size={2}>
          <Space wrap align="center">
            <Typography.Title level={4} style={{ margin: 0 }}>
              {title} {row.recordId ? <bdi>{row.recordId}</bdi> : null}
            </Typography.Title>
            <Tag color={STATUS_COLORS[detail.status] ?? 'default'} data-testid="bpm-instance-status">
              {labels.status(detail.status)}
            </Tag>
            {current.length ? <Tag color="blue">{t('Waits at {{steps}}', { steps: current.join('، ') })}</Tag> : null}
          </Space>
          <Typography.Text type="secondary">
            {t('Started {{date}} by {{user}}', { date: date(row.startedAt), user: name(row.requester, t) })}
            {row.version ? ` · ${t('Version {{version}}', { version: row.version })}` : ''}
            {row.businessKey ? ' · ' : ''}
            {row.businessKey ? (
              <Typography.Text code style={{ direction: 'ltr', unicodeBidi: 'isolate' }}>
                {row.businessKey}
              </Typography.Text>
            ) : null}
          </Typography.Text>
        </Space>
        <Button onClick={refresh} loading={loading}>
          {t('Read again')}
        </Button>
      </Space>
      {detail.engineError ? (
        <Alert
          type="warning"
          showIcon
          message={t('The engine could not be read; the page shows what NocoBase keeps')}
          description={detail.engineError}
        />
      ) : null}
      <Card size="small" title={t('The path of this instance')} extra={<Legend />}>
        {detail.diagram?.kind === 'workflow' ? (
          <WorkflowPath nodes={detail.diagram.nodes} elements={detail.path.elements} />
        ) : diagram ? (
          <BpmnPath diagram={diagram} elements={detail.path.elements} flows={detail.path.flows} />
        ) : (
          <Empty description={t('The model has no diagram to show')} />
        )}
      </Card>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
        <Card size="small" title={t('History')} style={{ flex: '1 1 320px', maxWidth: 460 }}>
          <HistoryList entries={detail.history} />
        </Card>
        <Card size="small" style={{ flex: '999 1 460px', minWidth: 0 }}>
          <Tabs
            items={[
              {
                key: 'log',
                label: t('Connection log'),
                children: <ConnectionLog api={api} instanceId={row.instanceId} version={version} />,
              },
            ]}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('Each request to the engine has a correlation ID, also in the server log of NocoBase.')}
          </Typography.Text>
        </Card>
      </div>
      <Card size="small" title={t('Work of the process manager')}>
        <ManagerActions api={api} detail={detail} onDone={load} />
      </Card>
    </Space>
  );
};

// --- the list --------------------------------------------------------------------------------------------------------

/** The instance in the address: ?id=<row> or ?builder=camunda&instanceId=<key>. */
export function instanceFromLocation(search: string): InstanceRef | null {
  const params = new URLSearchParams(search);
  const id = params.get('id');
  if (id) return { id };
  const builder = params.get('builder');
  const instanceId = params.get('instanceId');
  return builder && instanceId ? { builder, instanceId } : null;
}

const setLocation = (instance: InstanceRef | null) => {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  for (const name of ['id', 'builder', 'instanceId']) url.searchParams.delete(name);
  if (instance && byRow(instance)) url.searchParams.set('id', instance.id);
  else if (instance) {
    const { builder, instanceId } = instance as { builder: string; instanceId: string };
    url.searchParams.set('builder', builder);
    url.searchParams.set('instanceId', instanceId);
  }
  window.history.pushState(window.history.state, '', url.toString());
};

export const InstancesPage = ({ api }: { api: InstanceApi }) => {
  const { t, i18n } = useTranslation([pkg.name, 'client']);
  const labels = labelsOf(t);
  const [selected, setSelected] = useState<InstanceRef | null>(() =>
    typeof window === 'undefined' ? null : instanceFromLocation(window.location.search),
  );
  const [rows, setRows] = useState<Record<string, any>[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const back = () => setSelected(instanceFromLocation(window.location.search));
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);

  useEffect(() => {
    if (selected) return;
    let alive = true;
    setLoading(true);
    api
      .request({
        url: 'bpmInstances:list',
        params: {
          appends: ['process', 'requester'],
          sort: ['-startedAt', '-id'],
          page,
          pageSize: 20,
          filter: status ? { status } : {},
        },
      })
      .then(({ data }) => {
        if (!alive) return;
        setRows(data?.data ?? []);
        setTotal(data?.meta?.count ?? 0);
        setError('');
      })
      .catch((e) => alive && setError(errorMessage(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [api, selected, page, status]);

  const open = (instance: InstanceRef | null) => {
    setLocation(instance);
    setSelected(instance);
  };

  if (selected) return <InstancePage api={api} instance={selected} onBack={() => open(null)} />;
  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Select
        allowClear
        placeholder={t('Status')}
        style={{ minWidth: 200 }}
        value={status}
        onChange={(value) => (setStatus(value), setPage(1))}
        options={Object.keys(STATUS_COLORS).map((value) => ({ value, label: labels.status(value) }))}
      />
      {error ? <Alert type="error" showIcon message={error} /> : null}
      <Table<Record<string, any>>
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={rows}
        scroll={{ x: true }}
        pagination={{ current: page, pageSize: 20, total, onChange: setPage, showSizeChanger: false }}
        onRow={(row) => ({ onClick: () => open({ id: String(row.id) }), style: { cursor: 'pointer' } })}
        columns={[
          {
            title: t('Process'),
            dataIndex: 'process',
            render: (process, row) => (
              <Button type="link" style={{ paddingInline: 0 }} onClick={() => open({ id: String(row.id) })}>
                {process?.title || row.processKey}
              </Button>
            ),
          },
          {
            title: t('Business key'),
            dataIndex: 'businessKey',
            render: (value) => (value ? <bdi>{value}</bdi> : '—'),
          },
          {
            title: t('Status'),
            dataIndex: 'status',
            render: (value) => <Tag color={STATUS_COLORS[value] ?? 'default'}>{labels.status(value)}</Tag>,
          },
          { title: t('Step'), dataIndex: 'currentStep', render: (value) => value || '—' },
          { title: t('Requester'), dataIndex: 'requester', render: (value) => (value ? name(value, t) : '—') },
          {
            title: t('Started'),
            dataIndex: 'startedAt',
            render: (value) => (value ? formatDate(value, i18n.language) : '—'),
          },
        ]}
      />
    </Space>
  );
};
