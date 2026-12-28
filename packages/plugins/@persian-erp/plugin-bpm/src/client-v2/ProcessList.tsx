// Process management (STORY-096): every process of bpmProcesses, of either builder, with its running instances, open
// tasks, errors, overdue instances and mean time, from `bpmProcesses:list?stats=true`. While the engine cannot be
// reached the counts of its processes are of the last sync, and the page says so.

import { Alert, Button, Empty, Space, Table, Tag, Typography } from 'antd';
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
// @ts-ignore
import pkg from '../../package.json';
import { formatDate } from './TaskInbox';

export interface ProcessApi {
  request(config: Record<string, unknown>): Promise<{ data: any }>;
}

export interface ProcessStats {
  activeVersion: number | null;
  status: 'enabled' | 'disabled' | 'inactive' | 'notDeployed';
  running: number;
  openTasks: number;
  incidents: number;
  overdue: number;
  averageMs: number | null;
  menu: string | null;
  source: 'live' | 'lastSync';
  syncedAt: string | null;
  engineError: string | null;
}

export interface ProcessRow {
  id: number | string;
  builder: 'nocobase' | 'camunda';
  key: string;
  title: string | null;
  category: string | null;
  module: string | null;
  stats: ProcessStats | null;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const errorMessage = (error: any) =>
  error?.response?.data?.errors?.map((e: { message: string }) => e.message).join('\n') ||
  error?.message ||
  String(error);

/** A whole number in the user's language: Persian digits in Persian. */
export const formatNumber = (value: number, language: string) => new Intl.NumberFormat(language).format(value);

/** A length of time in days and hours, hours and minutes, or minutes. */
export function formatDuration(ms: number, t: Translate, language: string) {
  const n = (value: number) => formatNumber(value, language);
  if (ms >= DAY_MS) {
    const days = Math.floor(ms / DAY_MS);
    const hours = Math.round((ms - days * DAY_MS) / HOUR_MS);
    return hours ? t('{{days}} d {{hours}} h', { days: n(days), hours: n(hours) }) : t('{{days}} d', { days: n(days) });
  }
  if (ms >= HOUR_MS) {
    const hours = Math.floor(ms / HOUR_MS);
    const minutes = Math.round((ms - hours * HOUR_MS) / 60000);
    return minutes
      ? t('{{hours}} h {{minutes}} min', { hours: n(hours), minutes: n(minutes) })
      : t('{{hours}} h', { hours: n(hours) });
  }
  return t('{{minutes}} min', { minutes: n(Math.max(1, Math.round(ms / 60000))) });
}

const STATUS_COLORS: Record<ProcessStats['status'], string> = {
  enabled: 'green',
  disabled: 'default',
  inactive: 'orange',
  notDeployed: 'red',
};

const STATUS_TEXT: Record<ProcessStats['status'], string> = {
  enabled: 'Enabled',
  disabled: 'Disabled',
  inactive: 'Workflow off',
  notDeployed: 'Not deployed',
};

export function ProcessList({ api }: { api: ProcessApi }) {
  const { t, i18n } = useTranslation([pkg.name, 'client']);
  const [rows, setRows] = useState<ProcessRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const language = i18n.language;
  const n = (value: number) => formatNumber(value, language);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.request({
        url: 'bpmProcesses:list',
        params: { stats: true, paginate: false, sort: ['title'] },
      });
      setRows(res.data?.data || []);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    load();
  }, [load]);

  const stale = rows.filter((row) => row.stats?.source === 'lastSync');
  const syncedAt = stale
    .map((row) => row.stats?.syncedAt)
    .filter(Boolean)
    .sort()
    .pop();

  return (
    <Space direction="vertical" style={{ width: '100%' }}>
      <Space style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button onClick={load} loading={loading}>
          {t('Refresh')}
        </Button>
      </Space>
      {error && <Alert type="error" showIcon message={error} />}
      {stale.length > 0 && (
        <Alert
          type="warning"
          showIcon
          message={t('The engine is not available; the numbers are from the last sync')}
          description={
            syncedAt ? t('Last sync: {{at}}', { at: formatDate(syncedAt, language) }) : stale[0].stats?.engineError
          }
        />
      )}
      <Table<ProcessRow>
        rowKey="id"
        size="middle"
        loading={loading}
        dataSource={rows}
        scroll={{ x: 'max-content' }}
        pagination={rows.length > 20 ? { pageSize: 20 } : false}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No processes yet')} /> }}
        columns={[
          {
            key: 'title',
            title: t('Process'),
            render: (_, row) => (
              <Space direction="vertical" size={0}>
                <Typography.Text strong>{row.title || row.key}</Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {row.key}
                </Typography.Text>
              </Space>
            ),
          },
          {
            key: 'builder',
            title: t('Builder'),
            render: (_, row) =>
              row.builder === 'nocobase' ? (
                <Tag color="blue">{t('NocoBase workflow')}</Tag>
              ) : (
                <Tag color="purple">{t('BPMN')}</Tag>
              ),
          },
          { key: 'module', title: t('Module'), render: (_, row) => row.module || '' },
          {
            key: 'version',
            title: t('Active version'),
            render: (_, row) => (row.stats?.activeVersion ? n(row.stats.activeVersion) : ''),
          },
          {
            key: 'status',
            title: t('Status'),
            render: (_, row) =>
              row.stats ? <Tag color={STATUS_COLORS[row.stats.status]}>{t(STATUS_TEXT[row.stats.status])}</Tag> : '',
          },
          { key: 'running', title: t('Running instances'), render: (_, row) => n(row.stats?.running ?? 0) },
          { key: 'openTasks', title: t('Open tasks'), render: (_, row) => n(row.stats?.openTasks ?? 0) },
          {
            key: 'incidents',
            title: t('Errors'),
            render: (_, row) => (row.stats?.incidents ? <Tag color="red">{n(row.stats.incidents)}</Tag> : n(0)),
          },
          {
            key: 'overdue',
            title: t('Overdue'),
            render: (_, row) => (row.stats?.overdue ? <Tag color="orange">{n(row.stats.overdue)}</Tag> : n(0)),
          },
          {
            key: 'average',
            title: t('Mean time'),
            render: (_, row) =>
              row.stats?.averageMs !== null && row.stats?.averageMs !== undefined
                ? formatDuration(row.stats.averageMs, t, language)
                : '',
          },
          { key: 'menu', title: t('Place in menu'), render: (_, row) => row.stats?.menu || '' },
        ]}
      />
    </Space>
  );
}

export default ProcessList;
