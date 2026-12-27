// Settings > BPMN engine > Process diagram (STORY-097): the diagram of one process, of either builder, with the
// number of instances, late ones and errors at each step, the version to show, and the open instances of the step
// that is clicked. The process and version are in the address (?process=<id>&version=<n>), so the process list of
// STORY-096 can link here. Talks to the server only through `api`, so the v1 and v2 clients both use it.

import { Alert, App, Button, Card, Empty, Select, Space, Spin, Table, Tag, Typography } from 'antd';
import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
// @ts-ignore
import pkg from '../../package.json';
import { formatDate, templateTitle } from '../client-v2/TaskInbox';
import { namesOf } from './bpmnElements';
import { BADGE_COLORS, BadgeTitles, StepBadges, StepCount } from './StepBadges';
import { WorkflowCanvas, WorkflowNode } from './WorkflowCanvas';

// Loaded with the page only: bpmn-js is large, and the canvas needs a real browser.
const BpmnDiagram = React.lazy(() => import('./BpmnDiagram'));

export interface ProcessPageApi {
  request(config: Record<string, unknown>): Promise<{ data: any }>;
}

interface ProcessRow {
  id: number;
  title: string | null;
  key: string;
  builder: string;
}

interface Diagram {
  process: { id: number; title: string; builder: string; key: string };
  versions: { version: number; id: string; current: boolean }[];
  version: number | null;
  bpmn: { xml: string; hasLayout: boolean } | null;
  nodes: WorkflowNode[] | null;
  steps: Record<string, StepCount>;
  engineError: string | null;
  names?: Record<string, string>;
}

interface InstanceRow {
  id: number;
  instanceId: string;
  businessKey: string | null;
  requester: { id: number; nickname: string | null } | null;
  assignee: { id: number; nickname: string | null } | null;
  candidateGroups: { name: string; title: string | null }[];
  status: string;
  currentStep: string | null;
  startedAt: string | null;
  waitingMs: number | null;
  late: boolean;
}

const PAGE_SIZE = 20;
const STATUS_COLORS: Record<string, string> = { active: 'blue', suspended: 'default', incident: 'red' };

const errorMessage = (error: any) =>
  error?.response?.data?.errors?.map((e: { message: string }) => e.message).join('\n') ||
  error?.message ||
  String(error);

/** The process and version in the address. */
function fromAddress() {
  const params = new URLSearchParams(window.location.search);
  const process = Number(params.get('process'));
  const version = Number(params.get('version'));
  return {
    process: Number.isInteger(process) && process > 0 ? process : null,
    version: Number.isInteger(version) && version > 0 ? version : null,
  };
}

function toAddress(process: number | null, version: number | null) {
  const url = new URL(window.location.href);
  if (process) url.searchParams.set('process', String(process));
  else url.searchParams.delete('process');
  if (version) url.searchParams.set('version', String(version));
  else url.searchParams.delete('version');
  window.history.replaceState(window.history.state, '', url.toString());
}

export const ProcessPage = ({ api }: { api: ProcessPageApi }) => {
  const { t, i18n } = useTranslation([pkg.name, 'client']);
  const { message } = App.useApp();
  const start = useMemo(fromAddress, []);
  const [processes, setProcesses] = useState<ProcessRow[] | null>(null);
  const [processId, setProcessId] = useState<number | null>(start.process);
  const [version, setVersion] = useState<number | null>(start.version);
  const [diagram, setDiagram] = useState<Diagram | null>(null);
  const [diagramError, setDiagramError] = useState('');
  const [loading, setLoading] = useState(false);
  const [step, setStep] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [instances, setInstances] = useState<{ total: number; items: InstanceRow[] } | null>(null);
  const [instancesLoading, setInstancesLoading] = useState(false);

  const duration = useCallback(
    (ms: number) => {
      const minutes = Math.floor(ms / 60000);
      const days = Math.floor(minutes / (24 * 60));
      const hours = Math.floor((minutes % (24 * 60)) / 60);
      if (days) return t('{{days}} d {{hours}} h', { days, hours });
      if (hours) return t('{{hours}} h {{minutes}} m', { hours, minutes: minutes % 60 });
      return t('{{minutes}} m', { minutes });
    },
    [t],
  );

  const titles: BadgeTitles = useMemo(
    () => ({
      active: t('Instances at this step'),
      late: t('Past their deadline'),
      incidents: t('Errors'),
      average: (ms: number) => t('Average time: {{time}}', { time: duration(ms) }),
    }),
    [t, duration],
  );

  useEffect(() => {
    api
      .request({ url: 'bpmProcesses:list', params: { paginate: false, sort: ['title', 'id'], filter: { enabled: true } } })
      .then(({ data }) => {
        const rows: ProcessRow[] = data?.data ?? [];
        setProcesses(rows);
        setProcessId((current) => current ?? rows[0]?.id ?? null);
      })
      .catch((error) => {
        setProcesses([]);
        message.error(errorMessage(error));
      });
  }, [api, message]);

  useEffect(() => {
    if (!processId) return;
    let current = true;
    setLoading(true);
    setDiagramError('');
    api
      .request({ url: 'bpm:processDiagram', params: { processId, ...(version ? { version } : {}) } })
      .then(({ data }) => {
        if (!current) return;
        setDiagram(data?.data ?? null);
      })
      .catch((error) => {
        if (!current) return;
        setDiagram(null);
        setDiagramError(errorMessage(error));
      })
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [api, processId, version]);

  useEffect(() => {
    if (processId) toAddress(processId, version);
  }, [processId, version]);

  // The list is of the diagram on the page, so the two always show the same process and version.
  const shownProcess = diagram?.process.id ?? null;
  const shown = diagram?.version ?? null;
  useEffect(() => {
    if (!shownProcess || shown === null) {
      setInstances(null);
      return;
    }
    let current = true;
    setInstancesLoading(true);
    api
      .request({
        url: 'bpm:processInstances',
        params: { processId: shownProcess, version: shown, page, pageSize: PAGE_SIZE, ...(step ? { step } : {}) },
      })
      .then(({ data }) => current && setInstances(data?.data ?? null))
      .catch((error) => current && message.error(errorMessage(error)))
      .finally(() => current && setInstancesLoading(false));
    return () => {
      current = false;
    };
  }, [api, message, shownProcess, shown, step, page]);

  const chooseStep = useCallback((id: string | null) => {
    setStep(id);
    setPage(1);
  }, []);

  const statusLabel = (status: string) =>
    (({
      active: t('Active'),
      suspended: t('Suspended'),
      incident: t('Waiting for a fix'),
    } as Record<string, string>)[status] ?? status);

  const modelNames = useMemo(() => namesOf(diagram?.bpmn?.xml), [diagram?.bpmn?.xml]);
  const stepTitle = (id: string) => {
    const node = diagram?.nodes?.find((n) => n.key === id);
    if (node) return node.title || node.type;
    return modelNames.get(id) || diagram?.names?.[id] || id;
  };

  const legend = (
    <Space size="middle" wrap>
      {(['active', 'late', 'incidents'] as const).map((kind) => (
        <Space key={kind} size={4}>
          <span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 6, background: BADGE_COLORS[kind] }} />
          <Typography.Text type="secondary">{titles[kind]}</Typography.Text>
        </Space>
      ))}
    </Space>
  );

  const canvas = () => {
    if (!diagram) return null;
    if (diagram.version === null) return <Empty description={t('This process has no deployed version')} />;
    if (diagram.nodes) {
      return (
        <WorkflowCanvas
          nodes={diagram.nodes}
          steps={diagram.steps}
          selected={step}
          onSelect={chooseStep}
          titles={titles}
        />
      );
    }
    if (diagram.bpmn && !diagram.bpmn.hasLayout) {
      return (
        <Alert
          type="info"
          showIcon
          message={t('This model has no diagram layout; open it in the process designer and save it')}
        />
      );
    }
    if (diagram.bpmn) {
      return (
        <Suspense fallback={<Spin />}>
          <BpmnDiagram
            xml={diagram.bpmn.xml}
            steps={diagram.steps}
            selected={step}
            onSelect={chooseStep}
            titles={titles}
            onError={setDiagramError}
          />
        </Suspense>
      );
    }
    // The engine does not answer: the last numbers of each step, without the diagram.
    return (
      <Space wrap>
        {Object.entries(diagram.steps).map(([id, count]) => (
          <Tag.CheckableTag
            key={id}
            data-testid={`step-${id}`}
            checked={step === id}
            onChange={(on) => chooseStep(on ? id : null)}
          >
            <Space size={4}>
              {stepTitle(id)}
              <StepBadges count={count} titles={titles} />
            </Space>
          </Tag.CheckableTag>
        ))}
      </Space>
    );
  };

  const columns = [
    { title: t('Request'), dataIndex: 'businessKey', render: (value: string | null, row: InstanceRow) => value || row.instanceId },
    { title: t('Requester'), dataIndex: 'requester', render: (user: InstanceRow['requester']) => user?.nickname ?? '' },
    {
      title: t('Started'),
      dataIndex: 'startedAt',
      render: (value: string | null) => (value ? formatDate(value, i18n.language) : ''),
    },
    { title: t('Current step'), dataIndex: 'currentStep' },
    {
      title: t('Assignee'),
      dataIndex: 'assignee',
      // The person who took the task, else the roles that may take it.
      render: (user: InstanceRow['assignee'], row: InstanceRow) =>
        user?.nickname ??
        (row.candidateGroups || []).map((group) => templateTitle(group.title, t) || group.name).join('، '),
    },
    {
      title: t('Waiting for'),
      dataIndex: 'waitingMs',
      render: (value: number | null, row: InstanceRow) =>
        value === null ? '' : <span style={{ color: row.late ? BADGE_COLORS.late : undefined }}>{duration(value)}</span>,
    },
    {
      title: t('Status'),
      dataIndex: 'status',
      render: (status: string, row: InstanceRow) => (
        <Space size={4}>
          <Tag color={STATUS_COLORS[status]}>{statusLabel(status)}</Tag>
          {row.late && <Tag color="orange">{t('Late')}</Tag>}
        </Space>
      ),
    },
  ];

  const selectedAverage = (step && diagram?.steps[step]?.averageMs) ?? null;

  if (processes && !processes.length) {
    return <Empty description={t('No process is marked yet')} />;
  }

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap>
        <Select
          aria-label={t('Process')}
          style={{ minWidth: 240 }}
          loading={!processes}
          value={processId ?? undefined}
          onChange={(value: number) => {
            if (value === processId) return;
            setProcessId(value);
            setVersion(null);
            setDiagram(null);
            chooseStep(null);
          }}
          options={(processes || []).map((row) => ({
            value: row.id,
            label: `${row.title || row.key} (${row.builder === 'nocobase' ? t('NocoBase workflow') : 'BPMN'})`,
          }))}
        />
        {diagram && diagram.versions.length > 0 && (
          <Select
            aria-label={t('Version')}
            style={{ minWidth: 160 }}
            value={shown ?? undefined}
            onChange={(value: number) => {
              setVersion(value);
              chooseStep(null);
            }}
            options={diagram.versions.map((item) => ({
              value: item.version,
              label: item.current
                ? t('Version {{version}} (current)', { version: item.version })
                : t('Version {{version}}', { version: item.version }),
            }))}
          />
        )}
        {legend}
      </Space>
      {diagram?.engineError && (
        <Alert
          type="warning"
          showIcon
          message={t('The engine is not available; the numbers are from the last sync')}
          description={diagram.engineError}
        />
      )}
      {diagramError && <Alert type="error" showIcon message={diagramError} />}
      <Card size="small" loading={loading && !diagram}>
        <Spin spinning={loading && !!diagram}>{canvas()}</Spin>
      </Card>
      <Card
        size="small"
        title={
          step ? (
            <Space size="middle" wrap>
              {t('Open instances at {{step}}', { step: stepTitle(step) })}
              {selectedAverage !== null && (
                <Typography.Text type="secondary">{titles.average(selectedAverage)}</Typography.Text>
              )}
            </Space>
          ) : (
            t('Open instances')
          )
        }
        extra={step && <Button onClick={() => chooseStep(null)}>{t('All steps')}</Button>}
      >
        <Table
          rowKey="id"
          size="small"
          loading={instancesLoading}
          columns={columns}
          dataSource={instances?.items ?? []}
          pagination={{ current: page, pageSize: PAGE_SIZE, total: instances?.total ?? 0, onChange: setPage }}
        />
      </Card>
    </Space>
  );
};
