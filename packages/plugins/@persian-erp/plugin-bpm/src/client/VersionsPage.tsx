// Settings > BPMN engine > Versions and migration (STORY-105): the versions of a process with their open instances,
// «stop» and «let start again» of a version, and «move to another version»: the pairs of steps, made from the same
// IDs and changed by hand, a preview of which instances move and why the others do not, the move, and the past
// migrations with each instance's result. A workflow of NocoBase lists its versions and offers no move. Talks to the
// server only through `api`, so the v1 and v2 clients both use it (see client/plugin.tsx and client-v2/plugin.tsx).

import {
  Alert,
  App,
  Button,
  Card,
  Empty,
  Modal,
  Popconfirm,
  Select,
  Space,
  Statistic,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
// @ts-ignore
import pkg from '../../package.json';
import { formatDate } from '../client-v2/TaskInbox';

export interface VersionsApi {
  request(config: Record<string, unknown>): Promise<{ data: any }>;
}

interface ProcessRow {
  id: number;
  builder: 'nocobase' | 'camunda';
  key: string;
  title: string | null;
}

interface VersionRow {
  definitionId: string;
  version: number;
  name: string | null;
  latest: boolean;
  stopped: boolean;
  open: number;
}

interface ModelElement {
  id: string;
  name: string | null;
  type: string;
  parent: string | null;
}

interface Pair {
  source: string;
  target: string;
}

interface Plan {
  source: { definitionId: string; version: number; elements: ModelElement[] };
  target: { definitionId: string; version: number; elements: ModelElement[] };
  mappings: Pair[];
  problems: Record<string, string[]>;
}

interface PreviewItem {
  instanceId: string;
  businessKey: string | null;
  steps: string[];
  reasons: string[];
}

interface Preview {
  total: number;
  migratable: PreviewItem[];
  blocked: PreviewItem[];
  problems: Record<string, string[]>;
  notes: string[];
}

interface MigrationItem {
  instanceId: string;
  businessKey: string | null;
  status: 'pending' | 'migrated' | 'failed' | 'skipped';
  error: string | null;
}

interface Migration {
  id: number;
  sourceVersion: number;
  targetVersion: number;
  status: 'running' | 'completed' | 'partial' | 'failed';
  total: number;
  migrated: number;
  failed: number;
  skipped: number;
  results: MigrationItem[];
  error: string | null;
  createdAt: string;
}

// Start and end events are where an instance comes in or goes out, never where it waits.
const NOT_WAITING = ['startEvent', 'endEvent'];

const errorMessage = (error: any) =>
  error?.response?.data?.errors?.map((e: { message: string }) => e.message).join('\n') ||
  error?.message ||
  String(error);

const STATUS_COLORS: Record<string, string> = {
  running: 'processing',
  completed: 'success',
  partial: 'warning',
  failed: 'error',
  pending: 'processing',
  migrated: 'success',
  skipped: 'default',
};

export const VersionsPage = ({ api }: { api: VersionsApi }) => {
  const { t, i18n } = useTranslation([pkg.name, 'client']);
  const { message } = App.useApp();
  const [processes, setProcesses] = useState<ProcessRow[]>([]);
  const [processId, setProcessId] = useState<number | null>(null);
  const [versions, setVersions] = useState<{ builder: string; migratable: boolean; versions: VersionRow[] } | null>(
    null,
  );
  const [versionsError, setVersionsError] = useState('');
  const [loading, setLoading] = useState(false);
  const [stopping, setStopping] = useState<number | null>(null);
  const [migrations, setMigrations] = useState<Migration[]>([]);
  // The window of «move to another version».
  const [source, setSource] = useState<VersionRow | null>(null);
  const [targetId, setTargetId] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [pairs, setPairs] = useState<Record<string, string | null>>({});
  const [onlyUnpaired, setOnlyUnpaired] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<'plan' | 'preview' | 'migrate' | null>(null);
  const [edited, setEdited] = useState(false);
  const planRequest = useRef(0);

  const typeLabel = (type: string) =>
    (({
      userTask: t('User task'),
      serviceTask: t('Service task'),
      sendTask: t('Send task'),
      receiveTask: t('Receive task'),
      scriptTask: t('Script task'),
      businessRuleTask: t('Business rule task'),
      manualTask: t('Manual task'),
      task: t('Task'),
      callActivity: t('Call activity'),
      subProcess: t('Sub-process'),
      eventSubProcess: t('Event sub-process'),
      adHocSubProcess: t('Ad-hoc sub-process'),
      transaction: t('Transaction'),
      intermediateCatchEvent: t('Catch event'),
      intermediateThrowEvent: t('Throw event'),
      boundaryEvent: t('Boundary event'),
      exclusiveGateway: t('Exclusive gateway'),
      parallelGateway: t('Parallel gateway'),
      inclusiveGateway: t('Inclusive gateway'),
      eventBasedGateway: t('Event-based gateway'),
      complexGateway: t('Complex gateway'),
    } as Record<string, string>)[type] ?? type);

  const statusLabel = (status: string) =>
    (({
      running: t('Running'),
      completed: t('Completed'),
      partial: t('Partly done'),
      failed: t('Failed'),
      pending: t('Waiting'),
      migrated: t('Moved'),
      skipped: t('Left on its version'),
    } as Record<string, string>)[status] ?? status);

  useEffect(() => {
    api
      .request({ url: 'bpmProcesses:list', params: { paginate: false, sort: 'title', filter: { enabled: true } } })
      .then(({ data }) => {
        const rows: ProcessRow[] = data?.data ?? [];
        setProcesses(rows);
        if (rows.length) setProcessId((current) => current ?? rows[0].id);
      })
      .catch((error) => message.error(errorMessage(error)));
  }, [api, message]);

  const loadVersions = useCallback(async () => {
    if (!processId) return;
    setLoading(true);
    try {
      const { data } = await api.request({ url: 'bpm:versions', params: { processId } });
      setVersions(data?.data ?? null);
      setVersionsError('');
    } catch (error) {
      setVersions(null);
      setVersionsError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [api, processId]);

  const loadMigrations = useCallback(async () => {
    if (!processId) return;
    try {
      const { data } = await api.request({
        url: 'bpmMigrations:list',
        params: { filter: { processId }, sort: '-id', pageSize: 20 },
      });
      setMigrations(data?.data ?? []);
    } catch (error) {
      message.error(errorMessage(error));
    }
  }, [api, processId, message]);

  useEffect(() => {
    loadVersions();
    loadMigrations();
  }, [loadVersions, loadMigrations]);

  // A batch of the engine finishes after the answer, so the list is read again while one runs.
  const running = migrations.some((row) => row.status === 'running');
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => {
      loadMigrations();
      loadVersions();
    }, 3000);
    return () => clearInterval(timer);
  }, [running, loadMigrations, loadVersions]);

  const setStopped = async (row: VersionRow, stopped: boolean) => {
    setStopping(row.version);
    try {
      await api.request({
        url: 'bpm:stopVersion',
        method: 'post',
        data: { processId, version: row.version, stopped },
      });
      message.success(stopped ? t('The version is stopped') : t('The version takes new requests again'));
      await loadVersions();
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setStopping(null);
    }
  };

  const loadPlan = async (from: VersionRow, to: string) => {
    // Only the answer for the versions chosen last fills the window.
    const asked = ++planRequest.current;
    setBusy('plan');
    setPlan(null);
    setPreview(null);
    try {
      const { data } = await api.request({
        url: 'bpm:migrationPlan',
        method: 'post',
        data: { processId, source: from.definitionId, target: to },
      });
      if (asked !== planRequest.current) return;
      const next: Plan = data?.data;
      setPlan(next);
      setEdited(false);
      setPairs(Object.fromEntries(next.mappings.map((pair) => [pair.source, pair.target])));
    } catch (error) {
      if (asked === planRequest.current) message.error(errorMessage(error));
    } finally {
      if (asked === planRequest.current) setBusy(null);
    }
  };

  const openMove = (row: VersionRow) => {
    const others = (versions?.versions || []).filter((v) => v.definitionId !== row.definitionId);
    // The newest other version that takes requests, else the newest other one.
    const to = others.find((v) => !v.stopped) || others[0];
    setSource(row);
    setOnlyUnpaired(false);
    setTargetId(to?.definitionId ?? null);
    setPlan(null);
    setPreview(null);
    if (to) loadPlan(row, to.definitionId);
  };

  const closeMove = () => {
    planRequest.current++;
    setSource(null);
    setPlan(null);
    setPreview(null);
    setBusy(null);
  };

  const mappings = useMemo(
    () =>
      Object.entries(pairs)
        .filter(([, target]) => !!target)
        .map(([sourceId, target]) => ({ source: sourceId, target: target as string })),
    [pairs],
  );

  const runPreview = async () => {
    if (!source || !targetId) return;
    setBusy('preview');
    try {
      const { data } = await api.request({
        url: 'bpm:migrationPreview',
        method: 'post',
        data: { processId, source: source.definitionId, target: targetId, mappings },
      });
      setPreview(data?.data ?? null);
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const runMigrate = async () => {
    if (!source || !targetId || !preview) return;
    setBusy('migrate');
    try {
      // The instances the preview showed as movable, and no other: the server checks each of them again.
      await api.request({
        url: 'bpm:migrate',
        method: 'post',
        data: {
          processId,
          source: source.definitionId,
          target: targetId,
          mappings,
          instanceIds: preview.migratable.map((item) => item.instanceId),
        },
      });
      message.success(t('The move has started'));
      closeMove();
      await Promise.all([loadMigrations(), loadVersions()]);
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const targetVersion = versions?.versions.find((v) => v.definitionId === targetId) ?? null;
  const elementRows = (plan?.source.elements || []).filter(
    (element) => !NOT_WAITING.includes(element.type) && (!onlyUnpaired || !pairs[element.id]),
  );
  const elementName = (element: ModelElement) => element.name || element.id;
  const process = processes.find((row) => row.id === processId);

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Card
        title={t('Process versions')}
        extra={
          <Space wrap>
            <Select
              style={{ minWidth: 240 }}
              placeholder={t('Choose a process')}
              value={processId ?? undefined}
              onChange={(value: number) => setProcessId(value)}
              options={processes.map((row) => ({ value: row.id, label: row.title || row.key }))}
              aria-label={t('Process')}
            />
            <Button onClick={() => Promise.all([loadVersions(), loadMigrations()])}>{t('Refresh')}</Button>
          </Space>
        }
      >
        {!processes.length && <Empty description={t('No process is in the list yet')} />}
        {versionsError && <Alert type="error" showIcon message={versionsError} style={{ marginBlockEnd: 16 }} />}
        {versions && !versions.migratable && (
          <Alert
            type="info"
            showIcon
            style={{ marginBlockEnd: 16 }}
            message={t('This process is a NocoBase workflow: its runs end on their own version and cannot move')}
          />
        )}
        {versions && (
          <Table<VersionRow>
            rowKey="definitionId"
            loading={loading}
            dataSource={versions.versions}
            pagination={false}
            columns={[
              {
                title: t('Version'),
                dataIndex: 'version',
                render: (version: number, row) => (
                  <Space>
                    <span>{version}</span>
                    {row.latest && <Tag color="blue">{t('Latest')}</Tag>}
                  </Space>
                ),
              },
              { title: t('Name'), dataIndex: 'name', render: (name: string | null) => name || process?.title || '-' },
              { title: t('Open instances'), dataIndex: 'open' },
              {
                title: t('Status'),
                dataIndex: 'stopped',
                render: (stopped: boolean) =>
                  stopped ? <Tag color="red">{t('Stopped')}</Tag> : <Tag color="green">{t('Takes new requests')}</Tag>,
              },
              ...(versions.migratable
                ? [
                    {
                      title: t('Actions'),
                      key: 'actions',
                      render: (_: unknown, row: VersionRow) => (
                        <Space wrap>
                          {row.stopped ? (
                            <Button
                              size="small"
                              loading={stopping === row.version}
                              onClick={() => setStopped(row, false)}
                            >
                              {t('Let it start again')}
                            </Button>
                          ) : (
                            <Popconfirm
                              title={t('New requests will not start on this version; its open instances run on')}
                              onConfirm={() => setStopped(row, true)}
                            >
                              <Button size="small" danger loading={stopping === row.version}>
                                {t('Stop')}
                              </Button>
                            </Popconfirm>
                          )}
                          <Button
                            size="small"
                            type="primary"
                            disabled={versions.versions.length < 2}
                            onClick={() => openMove(row)}
                          >
                            {t('Move to another version')}
                          </Button>
                        </Space>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        )}
      </Card>

      {versions?.migratable && (
        <Card title={t('Migrations')}>
          <Table<Migration>
            rowKey="id"
            dataSource={migrations}
            pagination={false}
            locale={{ emptyText: t('No instance has moved yet') }}
            expandable={{
              rowExpandable: (row) => (row.results || []).some((item) => item.status !== 'migrated'),
              expandedRowRender: (row) => (
                <Table<MigrationItem>
                  rowKey="instanceId"
                  size="small"
                  pagination={false}
                  dataSource={(row.results || []).filter((item) => item.status !== 'migrated')}
                  columns={[
                    { title: t('Instance'), dataIndex: 'instanceId' },
                    { title: t('Business key'), dataIndex: 'businessKey', render: (key) => key || '-' },
                    {
                      title: t('Status'),
                      dataIndex: 'status',
                      render: (status: string) => <Tag color={STATUS_COLORS[status]}>{statusLabel(status)}</Tag>,
                    },
                    {
                      title: t('Reason'),
                      dataIndex: 'error',
                      render: (error: string | null) => (
                        <Typography.Text style={{ whiteSpace: 'pre-line' }}>{error || '-'}</Typography.Text>
                      ),
                    },
                  ]}
                />
              ),
            }}
            columns={[
              {
                title: t('Date'),
                dataIndex: 'createdAt',
                render: (value: string) => formatDate(value, i18n.language),
              },
              {
                title: t('From version'),
                dataIndex: 'sourceVersion',
              },
              { title: t('To version'), dataIndex: 'targetVersion' },
              {
                title: t('Status'),
                dataIndex: 'status',
                render: (status: string) => <Tag color={STATUS_COLORS[status]}>{statusLabel(status)}</Tag>,
              },
              { title: t('Moved'), dataIndex: 'migrated' },
              { title: t('Failed'), dataIndex: 'failed' },
              { title: t('Left on its version'), dataIndex: 'skipped' },
            ]}
          />
        </Card>
      )}

      <Modal
        open={!!source}
        width={960}
        title={source ? t('Move the instances of version {{version}}', { version: source.version }) : ''}
        onCancel={closeMove}
        destroyOnClose
        footer={
          <Space>
            <Button onClick={closeMove}>{t('Cancel')}</Button>
            <Button onClick={runPreview} loading={busy === 'preview'} disabled={!plan}>
              {t('Preview')}
            </Button>
            <Popconfirm
              title={t('Move {{count}} instances to version {{version}}?', {
                count: preview?.migratable.length ?? 0,
                version: targetVersion?.version ?? '',
              })}
              onConfirm={runMigrate}
              disabled={!preview?.migratable.length}
            >
              <Button type="primary" loading={busy === 'migrate'} disabled={!preview?.migratable.length}>
                {t('Move')}
              </Button>
            </Popconfirm>
          </Space>
        }
      >
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Space wrap>
            <span>{t('Move to version')}</span>
            <Select
              style={{ minWidth: 160 }}
              value={targetId ?? undefined}
              aria-label={t('Move to version')}
              onChange={(value: string) => {
                setTargetId(value);
                if (source) loadPlan(source, value);
              }}
              options={(versions?.versions || [])
                .filter((v) => v.definitionId !== source?.definitionId)
                .map((v) => ({
                  value: v.definitionId,
                  label: v.stopped ? `${v.version} (${t('Stopped')})` : String(v.version),
                }))}
            />
            <Switch checked={onlyUnpaired} onChange={setOnlyUnpaired} aria-label={t('Only steps without a pair')} />
            <span>{t('Only steps without a pair')}</span>
          </Space>
          <Typography.Text type="secondary">
            {t('Steps with the same ID are paired already; pair the others by hand or leave them without a pair')}
          </Typography.Text>
          <Table<ModelElement>
            rowKey="id"
            size="small"
            loading={busy === 'plan'}
            dataSource={elementRows}
            pagination={false}
            scroll={{ y: 360 }}
            columns={[
              {
                title: t('Step in version {{version}}', { version: plan?.source.version ?? source?.version ?? '' }),
                dataIndex: 'id',
                render: (_: string, element) => (
                  <Space direction="vertical" size={0}>
                    <span>{elementName(element)}</span>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {typeLabel(element.type)} · <bdi>{element.id}</bdi>
                    </Typography.Text>
                  </Space>
                ),
              },
              {
                title: t('Pair in version {{version}}', { version: plan?.target.version ?? '' }),
                key: 'target',
                render: (_: unknown, element) => (
                  <Select
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    style={{ width: '100%' }}
                    placeholder={t('No pair')}
                    aria-label={t('Pair of {{step}}', { step: elementName(element) })}
                    value={pairs[element.id] ?? undefined}
                    onChange={(value?: string) => {
                      setPairs((current) => ({ ...current, [element.id]: value ?? null }));
                      setPreview(null);
                      setEdited(true);
                    }}
                    options={(plan?.target.elements || [])
                      .filter((other) => other.type === element.type)
                      .map((other) => ({ value: other.id, label: `${elementName(other)} (${other.id})` }))}
                  />
                ),
              },
              {
                title: t('Check'),
                key: 'check',
                width: 260,
                render: (_: unknown, element) => {
                  if (!pairs[element.id]) return <Tag>{t('No pair')}</Tag>;
                  // A pair changed by hand is checked again by the preview.
                  const checked = preview ? preview.problems : edited ? null : plan?.problems;
                  if (!checked) return <Tag color="gold">{t('Check with the preview')}</Tag>;
                  const problems = checked[element.id] || [];
                  if (!problems.length) return <Tag color="green">{t('Paired')}</Tag>;
                  return (
                    <Space direction="vertical" size={0}>
                      {problems.map((problem) => (
                        <Typography.Text key={problem} type="danger" style={{ fontSize: 12 }}>
                          {problem}
                        </Typography.Text>
                      ))}
                    </Space>
                  );
                },
              },
            ]}
          />
          {preview && (
            <Card size="small" title={t('Preview')}>
              <Space size="large" wrap>
                <Statistic
                  title={t('Open instances of version {{version}}', { version: source?.version })}
                  value={preview.total}
                />
                <Statistic title={t('Will move')} value={preview.migratable.length} valueStyle={{ color: '#389e0d' }} />
                <Statistic
                  title={t('Will not move')}
                  value={preview.blocked.length}
                  valueStyle={{ color: '#cf1322' }}
                />
              </Space>
              {preview.notes.map((note) => (
                <Alert key={note} type="info" showIcon message={note} style={{ marginBlockStart: 12 }} />
              ))}
              {!!preview.blocked.length && (
                <Table<PreviewItem>
                  style={{ marginBlockStart: 12 }}
                  rowKey="instanceId"
                  size="small"
                  pagination={{ pageSize: 10, hideOnSinglePage: true }}
                  dataSource={preview.blocked}
                  columns={[
                    { title: t('Instance'), dataIndex: 'instanceId' },
                    { title: t('Business key'), dataIndex: 'businessKey', render: (key) => key || '-' },
                    {
                      title: t('Current step'),
                      dataIndex: 'steps',
                      render: (steps: string[]) => steps.join('، ') || '-',
                    },
                    {
                      title: t('Reason'),
                      dataIndex: 'reasons',
                      render: (reasons: string[]) => (
                        <Space direction="vertical" size={0}>
                          {reasons.map((reason) => (
                            <span key={reason}>{reason}</span>
                          ))}
                        </Space>
                      ),
                    },
                  ]}
                />
              )}
            </Card>
          )}
        </Space>
      </Modal>
    </Space>
  );
};
