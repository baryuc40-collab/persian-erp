// Processes in the menus of their users (STORY-100): the cards of «Start a process», «My requests» with the stepper of
// each request, and the «Process status» of a record. Everything goes through the bpmRequests actions, which check the
// user's roles; dates show on the Jalali calendar in Persian and stay UTC on the server.

import {
  Alert,
  App,
  Button,
  Card,
  Col,
  DatePicker,
  Descriptions,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
  Space,
  Spin,
  Steps,
  Switch,
  Tag,
  Typography,
} from 'antd';
import type { Dayjs } from 'dayjs';
import dayjs from 'dayjs';
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
// @ts-ignore
import pkg from '../../package.json';
import { formatDate, TaskApi } from './TaskInbox';

export interface StartField {
  name: string;
  title: string | null;
  interface: string;
  required: boolean;
  options: { value: string | number | boolean; label: string }[] | null;
}

export interface StartCard {
  id: number;
  title: string;
  description: string | null;
  category: string | null;
  builder: string;
  key: string;
  collection: string | null;
  collectionTitle: string | null;
  fields: StartField[];
}

export interface StepView {
  id: string;
  name: string | null;
  state: 'done' | 'current' | 'next';
  startedAt: string | null;
  endedAt: string | null;
}

export interface RequestView {
  id: number;
  builder: string;
  processId: number | null;
  processTitle: string | null;
  processKey: string;
  status: string;
  businessKey: string | null;
  record: { collection: string; collectionTitle: string | null; id: string; title: string | null } | null;
  currentStep: string | null;
  assignee: { id: number; nickname: string | null } | null;
  candidateGroups: string[];
  withMe: boolean;
  waitingSince: string | null;
  dueAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  steps: StepView[];
  diagramUrl: string | null;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

const NUMBER_INTERFACES = ['number', 'integer', 'percent'];
const DATE_INTERFACES = ['date', 'datetime', 'datetimeNoTz', 'dateOnly'];
const TEXT_INTERFACES = ['textarea', 'markdown', 'richText'];
const STATUS_COLORS: Record<string, string> = {
  active: 'processing',
  suspended: 'warning',
  incident: 'error',
  failed: 'error',
  rejected: 'error',
  completed: 'success',
  canceled: 'default',
};
const STATUS_TITLES: Record<string, string> = {
  active: 'In progress',
  suspended: 'Suspended',
  incident: 'Process error',
  failed: 'Failed',
  rejected: 'Rejected',
  completed: 'Completed',
  canceled: 'Canceled',
};
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const errorMessage = (error: any) =>
  error?.response?.data?.errors?.map((e: { message: string }) => e.message).join('\n') ||
  error?.message ||
  String(error);

// Collection and field titles may be translation templates like {{t("Title")}}.
const title = (text: string | null | undefined, t: Translate) => {
  const match = /^\{\{\s*t\(\s*["'](.+?)["']/.exec(text || '');
  return match ? t(match[1], { ns: 'client' }) : text || '';
};

/** How long a request has waited, in days or hours, from `since` to `now`. */
export function waited(since: string, t: Translate, now = Date.now()) {
  const ms = Math.max(now - new Date(since).getTime(), 0);
  if (ms >= DAY_MS) return t('{{count}} days', { count: Math.floor(ms / DAY_MS) });
  if (ms >= HOUR_MS) return t('{{count}} hours', { count: Math.floor(ms / HOUR_MS) });
  return t('Less than an hour');
}

function FieldInput({ field, ...props }: { field: StartField; value?: unknown; onChange?: unknown }) {
  const input = props as Record<string, never>;
  if (field.options?.length) {
    return <Select {...input} options={field.options.map((o) => ({ value: o.value, label: o.label }))} allowClear />;
  }
  if (NUMBER_INTERFACES.includes(field.interface) || field.interface.startsWith('currency'))
    return <InputNumber {...input} style={{ width: '100%' }} />;
  if (DATE_INTERFACES.includes(field.interface)) return <DatePicker {...input} style={{ width: '100%' }} />;
  if (field.interface === 'checkbox') return <Switch {...input} />;
  if (TEXT_INTERFACES.includes(field.interface)) return <Input.TextArea {...input} autoSize={{ minRows: 2 }} />;
  return <Input {...input} />;
}

/** The form of a start: the fields of the process's collection, written as the user's new record. */
export function StartModal({
  api,
  card,
  onClose,
}: {
  api: TaskApi;
  card: StartCard | null;
  onClose: (started: boolean) => void;
}) {
  const { t } = useTranslation([pkg.name, 'client']);
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);

  useEffect(() => form.resetFields(), [card, form]);

  const submit = async () => {
    let values: Record<string, unknown>;
    try {
      values = await form.validateFields();
    } catch {
      return; // The form shows what is missing.
    }
    const data = Object.fromEntries(
      Object.entries(values).map(([key, value]) => [
        key,
        dayjs.isDayjs(value) ? (value as Dayjs).toISOString() : value,
      ]),
    );
    setSaving(true);
    try {
      const res = await api.request({
        url: 'bpmRequests:start',
        method: 'post',
        params: { filterByTk: card.id },
        data,
      });
      const result = res.data?.data || {};
      if (result.error) message.warning(t('The request is saved, but its process did not start: {{error}}', result));
      else if (result.queued) message.info(t('The request is saved; its process starts once the engine answers'));
      else message.success(t('The request is sent'));
      onClose(true);
    } catch (e) {
      message.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={!!card}
      title={card?.title}
      onCancel={() => onClose(false)}
      onOk={submit}
      okText={t('Submit')}
      cancelText={t('Cancel')}
      confirmLoading={saving}
      destroyOnClose
    >
      {card && (
        <Form form={form} layout="vertical" requiredMark>
          {card.description && <Typography.Paragraph type="secondary">{card.description}</Typography.Paragraph>}
          {card.fields.map((field) => {
            const label = title(field.title, t) || field.name;
            return (
              <Form.Item
                key={field.name}
                name={field.name}
                label={label}
                valuePropName={field.interface === 'checkbox' ? 'checked' : 'value'}
                rules={field.required ? [{ required: true, message: t('Fill in {{label}}', { label }) }] : []}
              >
                <FieldInput field={field} />
              </Form.Item>
            );
          })}
        </Form>
      )}
    </Modal>
  );
}

/** «Start a process»: a card for each process the user may start; `processId` keeps one. */
export function StartCatalog({ api, processId }: { api: TaskApi; processId?: number | null }) {
  const { t } = useTranslation([pkg.name, 'client']);
  const [cards, setCards] = useState<StartCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<StartCard | null>(null);

  useEffect(() => {
    api
      .request({ url: 'bpmRequests:catalog', params: processId ? { processId } : {} })
      .then((res) => setCards(res.data?.data || []))
      .catch((e) => setError(errorMessage(e)));
  }, [api, processId]);

  if (error) return <Alert type="error" showIcon message={error} />;
  if (!cards) return <Spin />;
  if (!cards.length) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('There is no process for you to start')} />;
  }
  return (
    <>
      <Row gutter={[16, 16]}>
        {cards.map((card) => (
          <Col key={card.id} xs={24} md={12} xl={8}>
            <Card
              className="bpm-start-card"
              size="small"
              title={card.title}
              extra={card.category ? <Tag>{card.category}</Tag> : null}
              actions={[
                <Button key="start" type="primary" disabled={!card.collection} onClick={() => setOpen(card)}>
                  {t('Start')}
                </Button>,
              ]}
            >
              <Typography.Paragraph type="secondary" ellipsis={{ rows: 3 }} style={{ minHeight: 44, marginBottom: 0 }}>
                {card.description || title(card.collectionTitle, t)}
              </Typography.Paragraph>
            </Card>
          </Col>
        ))}
      </Row>
      <StartModal api={api} card={open} onClose={() => setOpen(null)} />
    </>
  );
}

/** The steps of a request: done in green, the current one in blue, the rest grey. */
export function RequestSteps({ request }: { request: RequestView }) {
  const { t, i18n } = useTranslation([pkg.name, 'client']);
  const current = request.steps.findIndex((step) => step.state === 'current');
  const ended = !['active', 'suspended', 'incident'].includes(request.status);
  const items = request.steps.map((step) => ({
    title: step.name || step.id,
    status: (step.state === 'done' ? 'finish' : step.state === 'current' ? 'process' : 'wait') as
      | 'finish'
      | 'process'
      | 'wait',
    description: step.startedAt && step.state !== 'next' ? formatDate(step.startedAt, i18n.language, false) : null,
  }));
  if (ended) {
    items.push({
      title: t(STATUS_TITLES[request.status] || request.status),
      status: request.status === 'completed' ? 'finish' : 'wait',
      description: request.endedAt ? formatDate(request.endedAt, i18n.language, false) : null,
    });
  }
  if (!items.length) return null;
  return <Steps size="small" current={current < 0 ? items.length - 1 : current} items={items} />;
}

/** One request: where it is, with whom, since when, until when, and its steps. */
export function RequestCard({ request }: { request: RequestView }) {
  const { t, i18n } = useTranslation([pkg.name, 'client']);
  const open = ['active', 'suspended', 'incident'].includes(request.status);
  const record = request.record
    ? `${title(request.record.collectionTitle, t) || request.record.collection}: ${
        request.record.title ?? request.record.id
      }`
    : request.businessKey;
  const holder = request.assignee?.nickname || request.candidateGroups.join('، ') || null;
  const late = request.dueAt && new Date(request.dueAt).getTime() < Date.now();
  return (
    <Card
      className="bpm-request-card"
      size="small"
      title={
        <Space wrap>
          <span>{record}</span>
          {request.withMe && <Tag color="orange">{t('Waiting for you')}</Tag>}
        </Space>
      }
      extra={
        <Space>
          <Tag color={STATUS_COLORS[request.status]}>{t(STATUS_TITLES[request.status] || request.status)}</Tag>
          {request.diagramUrl && (
            <Typography.Link href={request.diagramUrl} target="_blank">
              {t('Diagram')}
            </Typography.Link>
          )}
        </Space>
      }
    >
      <Space direction="vertical" style={{ width: '100%' }}>
        <Descriptions size="small" column={{ xs: 1, md: 2, xl: 4 }}>
          <Descriptions.Item label={t('Process')}>{request.processTitle || request.processKey}</Descriptions.Item>
          {open && request.currentStep && (
            <Descriptions.Item label={t('Current step')}>{request.currentStep}</Descriptions.Item>
          )}
          {open && holder && <Descriptions.Item label={t('With')}>{holder}</Descriptions.Item>}
          {open && request.waitingSince && (
            <Descriptions.Item label={t('Waiting for')}>{waited(request.waitingSince, t)}</Descriptions.Item>
          )}
          {open && request.dueAt && (
            <Descriptions.Item label={t('Deadline')}>
              <Typography.Text type={late ? 'danger' : undefined}>
                {formatDate(request.dueAt, i18n.language)}
              </Typography.Text>
            </Descriptions.Item>
          )}
          {request.startedAt && (
            <Descriptions.Item label={t('Started at')}>
              {formatDate(request.startedAt, i18n.language)}
            </Descriptions.Item>
          )}
        </Descriptions>
        <RequestSteps request={request} />
      </Space>
    </Card>
  );
}

function RequestList({
  api,
  url,
  params,
  empty,
}: {
  api: TaskApi;
  url: string;
  params: Record<string, unknown>;
  empty: string;
}) {
  const { t } = useTranslation([pkg.name, 'client']);
  const [requests, setRequests] = useState<RequestView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(params);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.request({ url, params: JSON.parse(key) });
      setRequests(res.data?.data || []);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [api, url, key]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Space style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button onClick={load} loading={loading}>
          {t('Refresh')}
        </Button>
      </Space>
      {error && <Alert type="error" showIcon message={error} />}
      {!loading && !error && !requests.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={empty} />}
      {requests.map((request) => (
        <RequestCard key={request.id} request={request} />
      ))}
    </Space>
  );
}

/** «My requests»: what the user started, the ones waiting for them first; `processId` keeps one process. */
export function MyRequests({ api, processId }: { api: TaskApi; processId?: number | null }) {
  const { t } = useTranslation([pkg.name, 'client']);
  return (
    <RequestList
      api={api}
      url="bpmRequests:mine"
      params={processId ? { processId } : {}}
      empty={t('You have no requests')}
    />
  );
}

/** «Process status» of a record: its process instances with their steps. */
export function ProcessStatus({
  api,
  collection,
  recordId,
}: {
  api: TaskApi;
  collection: string | null;
  recordId: string | number | null;
}) {
  const { t } = useTranslation([pkg.name, 'client']);
  if (!collection || recordId === null || recordId === undefined) {
    return <Alert type="info" showIcon message={t('Put this block on the details page of a record')} />;
  }
  return (
    <RequestList
      api={api}
      url="bpmRequests:status"
      params={{ collection, recordId }}
      empty={t('No process has run for this record')}
    />
  );
}
