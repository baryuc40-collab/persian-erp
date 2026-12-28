// The task inbox: the user tasks of the BPMN engine that are the current user's (STORY-082), a page at a time from the
// server, with the tabs «All», «Assigned to me», «My groups» and «Overdue», a green, yellow or red deadline label,
// taking a group task and giving it back, and the NocoBase form of a task (STORY-101). Everything goes through the
// bpmTasks actions, which check the user's roles. The task center of both clients (taskCenter.tsx) and the «Task
// inbox» block share these parts.

import {
  Alert,
  App,
  Button,
  Card,
  DatePicker,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Radio,
  Result,
  Segmented,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
} from 'antd';
import type { Dayjs } from 'dayjs';
import dayjs from 'dayjs';
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
// @ts-ignore
import pkg from '../../package.json';

export interface TaskApi {
  request(config: Record<string, unknown>): Promise<{ data: any }>;
}

export interface TaskRecord {
  collection: string;
  collectionTitle: string | null;
  id: string | number;
  title: string | null;
}

export type DueState = 'onTime' | 'atRisk' | 'overdue';
export type TaskScope = 'all' | 'mine' | 'group' | 'overdue';
export const TASK_SCOPES: TaskScope[] = ['all', 'mine', 'group', 'overdue'];

export interface TaskRow {
  id: string;
  name: string | null;
  processKey: string;
  processName: string | null;
  businessKey: string | null;
  created: string;
  /** When it is due, on the working calendar of its process (STORY-102); null when it has no deadline. */
  dueAt: string | null;
  /** Green, yellow or red (STORY-101). */
  dueState?: DueState | null;
  record: TaskRecord | null;
  /** Who took it; null while it waits for its group. */
  assignee?: { id: string; nickname: string | null } | null;
  canTake?: boolean;
  canGiveBack?: boolean;
  canComplete?: boolean;
}

export interface TaskFormField {
  id: string;
  label: string | null;
  type: 'string' | 'long' | 'boolean' | 'date' | 'enum';
  required: boolean;
  defaultValue: string | null;
  options: { id: string; name: string | null }[];
}

export interface TaskRecordField {
  name: string;
  title: string | null;
  interface: string;
  value: unknown;
  /** In a NocoBase form: whether this step edits the field and must give it. */
  readOnly?: boolean;
  required?: boolean;
  options?: { value: unknown; label: string | null }[];
}

export interface TaskDetail extends TaskRow {
  form: TaskFormField[];
  /** nocobase when the model links the task to a NocoBase form, whose fields are edited here. */
  formType?: 'nocobase' | 'engine';
  fields: TaskRecordField[];
}

export interface TaskCounts {
  all: number;
  mine: number;
  group: number;
  overdue: number;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

const DATE_INTERFACES = ['date', 'datetime', 'datetimeNoTz', 'dateOnly', 'createdAt', 'updatedAt', 'unixTimestamp'];
const DAY_INTERFACES = ['dateOnly', 'date'];
const TEXT_INTERFACES = ['input', 'email', 'phone', 'url', 'uuid', 'nanoid'];
const LONG_TEXT_INTERFACES = ['textarea', 'markdown', 'richText', 'vditor'];
const NUMBER_INTERFACES = ['integer', 'number', 'percent'];
const CHOICE_INTERFACES = ['select', 'radioGroup'];
const EDIT_DATE_INTERFACES = ['date', 'datetime', 'datetimeNoTz', 'dateOnly'];
/** Fields of a record that the NocoBase form of a task can edit; the rest are shown only. */
export const EDITABLE_INTERFACES = [
  ...TEXT_INTERFACES,
  ...LONG_TEXT_INTERFACES,
  ...NUMBER_INTERFACES,
  ...CHOICE_INTERFACES,
  ...EDIT_DATE_INTERFACES,
  'checkbox',
];

const errorMessage = (error: any) =>
  error?.response?.data?.errors?.map((e: { message: string }) => e.message).join('\n') ||
  error?.message ||
  String(error);

/** A date in the user's language; in Persian, on the Jalali calendar. The database and the engine keep UTC. */
export function formatDate(value: string | number | Date, language: string, withTime = true) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const locale = language === 'fa-IR' ? 'fa-IR-u-ca-persian' : language;
  return new Intl.DateTimeFormat(
    locale,
    withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' },
  ).format(date);
}

// Collection, field and role titles may be translation templates like {{t("Title")}}.
export const templateTitle = (text: string | null | undefined, t: Translate) => {
  const match = /^\{\{\s*t\(\s*["'](.+?)["']/.exec(text || '');
  return match ? t(match[1], { ns: 'client' }) : text || '';
};

function fieldValue(field: TaskRecordField, t: Translate, language: string): React.ReactNode {
  const { value } = field;
  if (value === null || value === undefined || value === '') return '';
  if (DATE_INTERFACES.includes(field.interface) && (typeof value === 'string' || typeof value === 'number')) {
    return formatDate(value, language, !DAY_INTERFACES.includes(field.interface));
  }
  if (typeof value === 'boolean') return value ? t('Yes') : t('No');
  const choice = field.options?.find((option) => option.value === value);
  if (choice) return templateTitle(choice.label, t) || String(value);
  if (Array.isArray(value)) return value.filter((v) => typeof v !== 'object').join('، ');
  if (typeof value === 'object') return '';
  return String(value);
}

const initialValue = (field: TaskFormField) => {
  if (field.defaultValue === null) return undefined;
  if (field.type === 'boolean') return field.defaultValue === 'true';
  if (field.type === 'long') return Number(field.defaultValue);
  if (field.type === 'date') return dayjs(field.defaultValue);
  return field.defaultValue;
};

const recordInitialValue = (field: TaskRecordField) => {
  if (field.value === null || field.value === undefined) return undefined;
  if (EDIT_DATE_INTERFACES.includes(field.interface)) return dayjs(field.value as string);
  return field.value;
};

/** The deadline as a label: green on time, yellow at risk (24 hours by default), red overdue. */
export function DueTag({ task }: { task: Pick<TaskRow, 'dueAt' | 'dueState'> }) {
  const { t, i18n } = useTranslation([pkg.name, 'client']);
  if (!task.dueAt) return null;
  const color = task.dueState === 'overdue' ? 'error' : task.dueState === 'atRisk' ? 'warning' : 'success';
  const label = task.dueState === 'overdue' ? t('Overdue') : task.dueState === 'atRisk' ? t('At risk') : t('On time');
  return (
    <Tag color={color} data-due-state={task.dueState || 'onTime'}>
      {label}: {formatDate(task.dueAt, i18n.language)}
    </Tag>
  );
}

/** Who took a group task, for the members who did not. */
export function AssigneeNote({ task }: { task: Pick<TaskRow, 'assignee' | 'canGiveBack'> }) {
  const { t } = useTranslation([pkg.name, 'client']);
  if (!task.assignee) return null;
  if (task.canGiveBack) return <Tag color="processing">{t('Taken by you')}</Tag>;
  return <Tag>{t('Taken by {{name}}', { name: task.assignee.nickname || task.assignee.id })}</Tag>;
}

// Form.Item gives its child the value and onChange, which go on to the input.
function FormInput({
  field,
  t,
  ...props
}: {
  field: TaskFormField;
  t: Translate;
  value?: unknown;
  onChange?: unknown;
}) {
  const input = props as Record<string, never>;
  switch (field.type) {
    case 'boolean':
      return (
        <Radio.Group
          {...input}
          options={[
            { value: true, label: t('Yes') },
            { value: false, label: t('No') },
          ]}
        />
      );
    case 'long':
      return <InputNumber {...input} precision={0} style={{ width: '100%' }} />;
    case 'date':
      return <DatePicker {...input} style={{ width: '100%' }} />;
    case 'enum':
      return (
        <Select
          {...input}
          options={field.options.map((option) => ({ value: option.id, label: option.name || option.id }))}
        />
      );
    default:
      return <Input.TextArea {...input} autoSize={{ minRows: 1, maxRows: 6 }} />;
  }
}

// An editable field of the record in a NocoBase form, by its interface.
function RecordInput({
  field,
  t,
  ...props
}: {
  field: TaskRecordField;
  t: Translate;
  value?: unknown;
  onChange?: unknown;
}) {
  const input = props as Record<string, never>;
  if (NUMBER_INTERFACES.includes(field.interface)) return <InputNumber {...input} style={{ width: '100%' }} />;
  if (LONG_TEXT_INTERFACES.includes(field.interface)) {
    return <Input.TextArea {...input} autoSize={{ minRows: 2, maxRows: 8 }} />;
  }
  if (CHOICE_INTERFACES.includes(field.interface)) {
    return (
      <Select
        {...input}
        allowClear
        options={(field.options || []).map((option) => ({
          value: option.value as string,
          label: templateTitle(option.label, t) || String(option.value),
        }))}
      />
    );
  }
  if (EDIT_DATE_INTERFACES.includes(field.interface)) {
    return <DatePicker {...input} showTime={!DAY_INTERFACES.includes(field.interface)} style={{ width: '100%' }} />;
  }
  if (field.interface === 'checkbox') {
    return (
      <Radio.Group
        {...input}
        options={[
          { value: true, label: t('Yes') },
          { value: false, label: t('No') },
        ]}
      />
    );
  }
  return <Input {...input} />;
}

const toPlain = (value: unknown, dayOnly = false) =>
  dayjs.isDayjs(value) ? (dayOnly ? (value as Dayjs).format('YYYY-MM-DD') : (value as Dayjs).toISOString()) : value;

/**
 * One task: its process, deadline and record, its form, and the buttons «Take», «Give back» and «Submit». `footer`
 * places the buttons, so a drawer can put them in its own footer. `onChange` is told when the task changes hands or
 * is done.
 */
export function TaskPanel({
  api,
  taskId,
  onChange,
  onCancel,
  children,
}: {
  api: TaskApi;
  taskId: string | null;
  onChange?: (event: 'claimed' | 'unclaimed' | 'completed') => void;
  onCancel?: () => void;
  children?: (parts: { body: React.ReactNode; footer: React.ReactNode; task: TaskDetail | null }) => React.ReactElement;
}) {
  const { t, i18n } = useTranslation([pkg.name, 'client']);
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [task, setTask] = useState<TaskDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const load = useCallback(() => {
    setTask(null);
    setError(null);
    setDone(false);
    form.resetFields();
    if (!taskId) return;
    api
      .request({ url: 'bpmTasks:get', params: { filterByTk: taskId } })
      .then((res) => setTask(res.data?.data))
      .catch((e) => setError(errorMessage(e)));
  }, [api, taskId, form]);

  useEffect(load, [load]);

  const hand = async (action: 'claim' | 'unclaim') => {
    setBusy(action);
    try {
      const res = await api.request({ url: `bpmTasks:${action}`, method: 'post', params: { filterByTk: taskId } });
      const changed = res.data?.data;
      setTask((current) => (current && changed ? { ...current, ...changed } : current));
      message.success(action === 'claim' ? t('You took the task') : t('The task is back with its group'));
      onChange?.(action === 'claim' ? 'claimed' : 'unclaimed');
    } catch (e) {
      message.error(errorMessage(e));
      load();
    } finally {
      setBusy(null);
    }
  };

  const submit = async () => {
    let values: Record<string, unknown>;
    try {
      values = await form.validateFields();
    } catch {
      return; // The form shows what is missing.
    }
    const { record, ...decisions } = values as { record?: Record<string, unknown> };
    const data: Record<string, unknown> = Object.fromEntries(
      Object.entries(decisions).map(([key, value]) => [key, toPlain(value)]),
    );
    if (task?.formType === 'nocobase') {
      const days = new Set(task.fields.filter((f) => DAY_INTERFACES.includes(f.interface)).map((f) => f.name));
      data.record = Object.fromEntries(
        Object.entries(record || {}).map(([key, value]) => [key, toPlain(value, days.has(key))]),
      );
    }
    setBusy('complete');
    try {
      await api.request({ url: 'bpmTasks:complete', method: 'post', params: { filterByTk: taskId }, data });
      message.success(t('The task is done'));
      setDone(true);
      onChange?.('completed');
    } catch (e) {
      message.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const nocobase = task?.formType === 'nocobase';
  const editable = (field: TaskRecordField) =>
    nocobase && !field.readOnly && EDITABLE_INTERFACES.includes(field.interface);
  let body: React.ReactNode;
  if (error) body = <Alert type="error" showIcon message={error} />;
  else if (done) body = <Result status="success" title={t('The task is done')} />;
  else if (!task) body = <Spin />;
  else {
    const shown = task.fields.filter((field) => !editable(field));
    body = (
      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        <Descriptions column={1} size="small" bordered>
          <Descriptions.Item label={t('Process')}>{task.processName || task.processKey}</Descriptions.Item>
          <Descriptions.Item label={t('Created at')}>{formatDate(task.created, i18n.language)}</Descriptions.Item>
          {task.dueAt && (
            <Descriptions.Item label={t('Deadline')}>
              <DueTag task={task} />
            </Descriptions.Item>
          )}
          {task.assignee && (
            <Descriptions.Item label={t('Assignee')}>
              <AssigneeNote task={task} />
            </Descriptions.Item>
          )}
        </Descriptions>
        {task.record && shown.length > 0 && (
          <Descriptions
            title={templateTitle(task.record.collectionTitle, t) || task.record.collection}
            column={1}
            size="small"
            bordered
          >
            {shown.map((field) => (
              <Descriptions.Item key={field.name} label={templateTitle(field.title, t) || field.name}>
                {fieldValue(field, t, i18n.language)}
              </Descriptions.Item>
            ))}
          </Descriptions>
        )}
        <Form form={form} layout="vertical" requiredMark disabled={task.canComplete === false}>
          {task.fields.filter(editable).map((field) => {
            const label = templateTitle(field.title, t) || field.name;
            return (
              <Form.Item
                key={`record.${field.name}`}
                name={['record', field.name]}
                label={label}
                initialValue={recordInitialValue(field)}
                rules={field.required ? [{ required: true, message: t('Fill in {{label}}', { label }) }] : []}
              >
                <RecordInput field={field} t={t} />
              </Form.Item>
            );
          })}
          {task.form.map((field) => (
            <Form.Item
              key={field.id}
              name={field.id}
              label={field.label || field.id}
              initialValue={initialValue(field)}
              rules={
                field.required
                  ? [{ required: true, message: t('Fill in {{label}}', { label: field.label || field.id }) }]
                  : []
              }
            >
              <FormInput field={field} t={t} />
            </Form.Item>
          ))}
        </Form>
      </Space>
    );
  }

  const footer =
    task && !done ? (
      <Space style={{ display: 'flex', justifyContent: 'flex-end' }} wrap>
        {onCancel && <Button onClick={onCancel}>{t('Cancel')}</Button>}
        {task.canTake && (
          <Button loading={busy === 'claim'} onClick={() => hand('claim')}>
            {t('Take the task')}
          </Button>
        )}
        {task.canGiveBack && (
          <Button loading={busy === 'unclaim'} onClick={() => hand('unclaim')}>
            {t('Give back')}
          </Button>
        )}
        {task.canComplete !== false && (
          <Button type="primary" loading={busy === 'complete'} onClick={submit}>
            {t('Submit')}
          </Button>
        )}
      </Space>
    ) : null;

  if (children) return children({ body, footer, task });
  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      {body}
      {footer}
    </Space>
  );
}

export function TaskDrawer({
  api,
  taskId,
  onClose,
}: {
  api: TaskApi;
  taskId: string | null;
  /** done is true when the task changed, so the list is read again. */
  onClose: (done: boolean) => void;
}) {
  const { t } = useTranslation([pkg.name, 'client']);
  const [changed, setChanged] = useState(false);
  useEffect(() => setChanged(false), [taskId]);
  const close = () => onClose(changed);
  return (
    <TaskPanel
      api={api}
      taskId={taskId}
      onCancel={close}
      onChange={(event) => (event === 'completed' ? onClose(true) : setChanged(true))}
    >
      {({ body, footer, task }) => (
        <Drawer
          open={!!taskId}
          width={560}
          title={task?.name || t('Task')}
          onClose={close}
          destroyOnClose
          footer={footer}
        >
          {body}
        </Drawer>
      )}
    </TaskPanel>
  );
}

/** The tabs of the inbox with their counts from bpmTasks:stats. */
export function ScopeTabs({
  api,
  value,
  onChange,
  version = 0,
  processKey,
}: {
  api: TaskApi;
  value: TaskScope;
  /** Only the tasks of this process (STORY-100). */
  processKey?: string;
  onChange: (scope: TaskScope) => void;
  /** Read the counts again when it changes. */
  version?: number;
}) {
  const { t } = useTranslation([pkg.name, 'client']);
  const [counts, setCounts] = useState<TaskCounts | null>(null);
  useEffect(() => {
    let live = true;
    api
      .request({ url: 'bpmTasks:stats', params: processKey ? { processKey } : {} })
      .then((res) => live && setCounts(res.data?.data || null))
      .catch(() => live && setCounts(null));
    return () => {
      live = false;
    };
  }, [api, version, processKey]);
  const labels: Record<TaskScope, string> = {
    all: t('All tasks'),
    mine: t('Assigned to me'),
    group: t('My groups'),
    overdue: t('Overdue'),
  };
  return (
    <Segmented<TaskScope>
      value={value}
      onChange={onChange}
      options={TASK_SCOPES.map((scope) => ({
        value: scope,
        label: counts ? `${labels[scope]} (${counts[scope].toLocaleString()})` : labels[scope],
      }))}
    />
  );
}

/** A task as a card of the task center's list. */
export function TaskCard({ task }: { task: TaskRow }) {
  const { t, i18n } = useTranslation([pkg.name, 'client']);
  return (
    <Card
      size="small"
      hoverable
      title={task.name || t('Task')}
      extra={<Tag color="purple">{task.processName || task.processKey}</Tag>}
    >
      <Space direction="vertical" size={4} style={{ width: '100%' }}>
        {task.record && (
          <Typography.Text>
            {`${templateTitle(task.record.collectionTitle, t) || task.record.collection}: ${
              task.record.title ?? task.record.id
            }`}
          </Typography.Text>
        )}
        <Space wrap size={4}>
          <Typography.Text type="secondary">
            {t('Created at')}: {formatDate(task.created, i18n.language)}
          </Typography.Text>
          <DueTag task={task} />
          <AssigneeNote task={task} />
        </Space>
      </Space>
    </Card>
  );
}

const PAGE_SIZE = 20;

export function TaskInbox({ api, processKey }: { api: TaskApi; processKey?: string }) {
  const { t, i18n } = useTranslation([pkg.name, 'client']);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [scope, setScope] = useState<TaskScope>('all');
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.request({
        url: 'bpmTasks:list',
        params: { page, pageSize: PAGE_SIZE, scope, ...(processKey ? { processKey } : {}) },
      });
      setTasks(res.data?.data || []);
      setTotal(res.data?.meta?.count ?? (res.data?.data || []).length);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [api, page, scope, processKey]);

  useEffect(() => {
    load();
  }, [load, version]);

  const refresh = () => setVersion((v) => v + 1);
  const close = (done: boolean) => {
    setOpen(null);
    if (done) refresh();
  };

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Space style={{ display: 'flex', justifyContent: 'space-between' }} wrap>
        <ScopeTabs
          api={api}
          value={scope}
          version={version}
          processKey={processKey}
          onChange={(value) => {
            setScope(value);
            setPage(1);
          }}
        />
        <Button onClick={refresh} loading={loading}>
          {t('Refresh')}
        </Button>
      </Space>
      {error && <Alert type="error" showIcon message={error} />}
      <Table<TaskRow>
        rowKey="id"
        size="middle"
        loading={loading}
        dataSource={tasks}
        pagination={
          total > PAGE_SIZE
            ? { current: page, pageSize: PAGE_SIZE, total, onChange: setPage, showSizeChanger: false }
            : false
        }
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No tasks for you')} /> }}
        columns={[
          {
            key: 'name',
            title: t('Task'),
            render: (_, task) => (
              <Button type="link" style={{ padding: 0 }} onClick={() => setOpen(task.id)}>
                {task.name || task.id}
              </Button>
            ),
          },
          { key: 'process', title: t('Process'), render: (_, task) => task.processName || task.processKey },
          {
            key: 'record',
            title: t('Record'),
            render: (_, task) =>
              task.record
                ? `${templateTitle(task.record.collectionTitle, t) || task.record.collection}: ${
                    task.record.title ?? task.record.id
                  }`
                : '',
          },
          { key: 'created', title: t('Created at'), render: (_, task) => formatDate(task.created, i18n.language) },
          { key: 'dueAt', title: t('Deadline'), render: (_, task) => <DueTag task={task} /> },
          { key: 'assignee', title: t('Assignee'), render: (_, task) => <AssigneeNote task={task} /> },
        ]}
      />
      <TaskDrawer api={api} taskId={open} onClose={close} />
    </Space>
  );
}

export default TaskInbox;
