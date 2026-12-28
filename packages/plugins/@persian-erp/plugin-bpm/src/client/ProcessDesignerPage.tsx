// Settings > BPMN engine > Process design (STORY-103): «New process» with the choice of builder, and the BPMN editor
// with its tabs, «Save draft», «Check the model», «Deploy a new version» and «Test run». The NocoBase workflow card
// makes a workflow, puts it in the process list and opens the workflow canvas of NocoBase, which stays as it is.
// The editor (bpmn-js and its packages, about 1 MB) is loaded only when a model is opened. Talks to the server only
// through `api`, so the v1 and v2 clients both use it.

import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Empty,
  Form,
  Input,
  List,
  Modal,
  Row,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  Upload,
} from 'antd';
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
// @ts-ignore
import pkg from '../../package.json';
import { formatDate } from '../client-v2/TaskInbox';
import type { BpmnEditorHandle, ModelElement } from './designer/BpmnEditor';
import { listRoles, listServiceWorkflows } from './designer/sources';
import { newProcessXml, PROCESS_ID } from './designer/template';
import { checkReferences } from './designer/zeebe';

const BpmnEditor = React.lazy(() => import('./designer/BpmnEditor'));

export const DEPLOY_SNIPPET = 'pm.bpm.deploy';
// The events of NocoBase that a simple process starts from; the designer sets it up on the workflow canvas.
const TRIGGERS: [string, string][] = [
  ['collection', 'Collection event'],
  ['action', 'Post-action event'],
  ['request-interception', 'Pre-action event'],
  ['schedule', 'Schedule'],
];

export interface DesignerApi {
  request(config: Record<string, unknown>): Promise<{ data: any }>;
}

export interface ModelRow {
  id: number;
  processId: string;
  title: string;
  xml?: string;
  status: 'draft' | 'deployed';
  version: number | null;
  deployedAt: string | null;
}

export interface Finding {
  id: string | null;
  name: string | null;
  rule: string;
  category: 'error' | 'warn';
  message: string;
}

const errorMessage = (error: any) =>
  error?.response?.data?.errors?.map((e: { message: string }) => e.message).join('\n') ||
  error?.message ||
  String(error);

/** Whether the snippets of the user's role give a snippet, with the wildcards and the «!» of NocoBase. */
export function hasSnippet(snippets: string[], name: string) {
  const matches = (pattern: string) =>
    pattern === name || (pattern.endsWith('.*') && name.startsWith(pattern.slice(0, -1)));
  if (snippets.some((snippet) => snippet.startsWith('!') && matches(snippet.slice(1)))) return false;
  return snippets.some((snippet) => !snippet.startsWith('!') && matches(snippet));
}

interface Opened {
  /** null until the first «Save draft». */
  id: number | null;
  title: string;
  processId: string;
  xml: string;
  status: ModelRow['status'];
  version: number | null;
}

// The workflow canvas of NocoBase, the same path in both clients.
export const workflowPath = (id: number) => `/admin/workflow/workflows/${id}`;

export const ProcessDesignerPage = ({ api }: { api: DesignerApi }) => {
  const { t, i18n } = useTranslation([pkg.name, 'client']);
  const navigate = useNavigate();
  const { message } = App.useApp();
  const [models, setModels] = useState<ModelRow[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [canDeploy, setCanDeploy] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [builder, setBuilder] = useState<'nocobase' | 'bpmn' | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [creating, setCreating] = useState(false);
  const [form] = Form.useForm();

  const load = useCallback(async () => {
    try {
      const { data } = await api.request({
        url: 'bpmDesigns:list',
        params: {
          paginate: false,
          sort: ['title'],
          fields: ['id', 'processId', 'title', 'status', 'version', 'deployedAt'],
        },
      });
      setModels(data?.data || []);
      setLoadError('');
    } catch (error) {
      setModels([]);
      setLoadError(errorMessage(error));
    }
  }, [api]);

  useEffect(() => {
    load();
    api
      .request({ url: 'roles:check' })
      .then(({ data }) => {
        const role = data?.data || {};
        setCanDeploy(!!role.allowAll || hasSnippet(role.snippets || [], DEPLOY_SNIPPET));
      })
      .catch(() => setCanDeploy(false));
  }, [api, load]);

  const open = async (id: number) => {
    try {
      const { data } = await api.request({ url: 'bpmDesigns:get', params: { filterByTk: id } });
      const row: ModelRow = data?.data;
      setOpened({ ...row, xml: row.xml || '' });
    } catch (error) {
      message.error(errorMessage(error));
    }
  };

  const closeChoice = () => {
    setChoosing(false);
    setBuilder(null);
    form.resetFields();
  };

  // «NocoBase workflow (simple)»: a workflow, its row in the process list, then its canvas.
  const createWorkflow = async ({ title, trigger }: { title: string; trigger: string }) => {
    setCreating(true);
    try {
      const { data } = await api.request({
        url: 'workflows:create',
        method: 'post',
        data: { title: title.trim(), type: trigger, sync: false, enabled: false },
      });
      const workflow = data?.data;
      await api.request({
        url: 'bpmProcesses:create',
        method: 'post',
        data: { builder: 'nocobase', key: workflow.key, title: title.trim() },
      });
      closeChoice();
      navigate(workflowPath(workflow.id));
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setCreating(false);
    }
  };

  // «BPMN process (advanced)»: the editor with the template, saved on the first «Save draft».
  const createBpmn = ({ title, processId }: { title: string; processId: string }) => {
    const names = { start: t('Request made'), task: t('Approve'), end: t('Done') };
    setOpened({
      id: null,
      title: title.trim(),
      processId,
      xml: newProcessXml({ processId, title: title.trim(), ...names }),
      status: 'draft',
      version: null,
    });
    closeChoice();
  };

  // «Open a BPMN file»: a file from Camunda Modeler or another install becomes a draft.
  const importFile = async (file: File) => {
    try {
      const { data } = await api.request({ url: 'bpmDesigns:create', method: 'post', data: { xml: await file.text() } });
      message.success(t('The file is saved as a draft'));
      await load();
      await open(data.data.id);
    } catch (error) {
      message.error(errorMessage(error));
    }
    return false;
  };

  if (opened) {
    return (
      <ModelEditor
        api={api}
        model={opened}
        canDeploy={canDeploy}
        lang={i18n.language}
        onSaved={(row) => {
          setOpened((current) => (current ? { ...current, ...row } : current));
          load();
        }}
        onClose={() => {
          setOpened(null);
          load();
        }}
      />
    );
  }

  return (
    <Card
      title={t('Process design')}
      extra={
        <Space>
          <Upload accept=".bpmn,.xml" showUploadList={false} beforeUpload={importFile}>
            <Button>{t('Open a BPMN file')}</Button>
          </Upload>
          <Button type="primary" onClick={() => setChoosing(true)}>
            {t('New process')}
          </Button>
        </Space>
      }
    >
      {loadError ? <Alert type="error" showIcon message={loadError} style={{ marginBlockEnd: 16 }} /> : null}
      <Table<ModelRow>
        rowKey="id"
        loading={models === null}
        dataSource={models || []}
        pagination={false}
        locale={{ emptyText: <Empty description={t('No BPMN models yet')} /> }}
        onRow={(row) => ({ onClick: () => open(row.id), style: { cursor: 'pointer' } })}
        columns={[
          { title: t('Process'), dataIndex: 'title' },
          { title: t('Process ID'), dataIndex: 'processId', render: (id: string) => <code dir="ltr">{id}</code> },
          {
            title: t('Status'),
            dataIndex: 'status',
            render: (status: string) =>
              status === 'deployed' ? <Tag color="green">{t('Deployed')}</Tag> : <Tag>{t('Draft')}</Tag>,
          },
          { title: t('Version'), dataIndex: 'version', render: (version: number | null) => version ?? '—' },
          {
            title: t('Deployed at'),
            dataIndex: 'deployedAt',
            render: (at: string | null) => (at ? formatDate(at, i18n.language) : '—'),
          },
        ]}
      />
      <Modal open={choosing} title={t('New process')} width={760} footer={null} onCancel={closeChoice} destroyOnClose>
        {builder === null ? (
          <Row gutter={16}>
            <Col span={12}>
              <BuilderCard
                testId="builder-nocobase"
                title={t('NocoBase workflow (simple)')}
                points={[
                  t('For short processes inside NocoBase: approvals, notifications, updating records.'),
                  t('Drawn on the workflow canvas of NocoBase; needs no BPMN engine.'),
                  t('The assignee of each step is set in the «Manual» node.'),
                ]}
                action={t('Make a workflow')}
                onChoose={() => setBuilder('nocobase')}
              />
            </Col>
            <Col span={12}>
              <BuilderCard
                testId="builder-bpmn"
                title={t('BPMN process (advanced)')}
                points={[
                  t('For long processes with several roles, deadlines, messages and versions.'),
                  t('Drawn here as a standard BPMN model and run by Camunda 8.'),
                  t('The editor is bpmn-js; its bpmn.io logo stays on the canvas, as its license asks.'),
                ]}
                action={t('Open the BPMN editor')}
                onChoose={() => setBuilder('bpmn')}
              />
            </Col>
            <Col span={24}>
              <Typography.Paragraph type="secondary" style={{ marginBlockStart: 16, marginBlockEnd: 0 }}>
                {t('The builder of a process cannot be changed later.')}
              </Typography.Paragraph>
            </Col>
          </Row>
        ) : (
          <Form
            form={form}
            layout="vertical"
            initialValues={{ trigger: 'collection' }}
            onFinish={builder === 'nocobase' ? createWorkflow : createBpmn}
          >
            <Form.Item
              name="title"
              label={t('Title')}
              rules={[{ required: true, whitespace: true, message: t('Enter the title of the process') }]}
            >
              <Input autoFocus />
            </Form.Item>
            {builder === 'nocobase' ? (
              <Form.Item name="trigger" label={t('Trigger', { ns: 'workflow' })}>
                <Select options={TRIGGERS.map(([value, label]) => ({ value, label: t(label, { ns: 'workflow' }) }))} />
              </Form.Item>
            ) : (
              <Form.Item
                name="processId"
                label={t('Process ID')}
                extra={t('In English, such as leave_request; it is also the file name on the engine.')}
                rules={[
                  { required: true, message: t('Enter the process ID') },
                  {
                    pattern: PROCESS_ID,
                    message: t(
                      'The process ID may only have English letters, digits, _ and -, and must start with a letter',
                    ),
                  },
                  {
                    validator: async (_, value) => {
                      if (models?.some((model) => model.processId === value)) {
                        throw new Error(t('There is a model of the process {{id}} already', { id: value }));
                      }
                    },
                  },
                ]}
              >
                <Input dir="ltr" />
              </Form.Item>
            )}
            <Space>
              <Button onClick={() => setBuilder(null)}>{t('Back')}</Button>
              <Button type="primary" htmlType="submit" loading={creating}>
                {builder === 'nocobase' ? t('Make a workflow') : t('Open the BPMN editor')}
              </Button>
            </Space>
          </Form>
        )}
      </Modal>
    </Card>
  );
};

const BuilderCard = ({
  testId,
  title,
  points,
  action,
  onChoose,
}: {
  testId: string;
  title: string;
  points: string[];
  action: string;
  onChoose: () => void;
}) => (
  <Card
    data-testid={testId}
    title={title}
    style={{ blockSize: '100%' }}
    actions={[
      <Button key="choose" type="link" onClick={onChoose}>
        {action}
      </Button>,
    ]}
  >
    <ul style={{ paddingInlineStart: 20, margin: 0 }}>
      {points.map((point) => (
        <li key={point}>{point}</li>
      ))}
    </ul>
  </Card>
);

const TABS = ['model', 'data', 'forms', 'assignees', 'rules', 'menu'] as const;
type TabKey = typeof TABS[number];

const ModelEditor = ({
  api,
  model,
  canDeploy,
  lang,
  onSaved,
  onClose,
}: {
  api: DesignerApi;
  model: Opened;
  canDeploy: boolean;
  lang: string;
  onSaved: (row: Partial<Opened>) => void;
  onClose: () => void;
}) => {
  const { t } = useTranslation([pkg.name, 'client']);
  const { message } = App.useApp();
  const editor = useRef<BpmnEditorHandle>(null);
  const [tab, setTab] = useState<TabKey>('model');
  const [dirty, setDirty] = useState(model.id === null);
  const [title, setTitle] = useState(model.title);
  // The findings of the last «Check the model», for the model as it was then; a change of the model clears them.
  const [findings, setFindings] = useState<Finding[] | null>(null);
  const [busy, setBusy] = useState<'save' | 'check' | 'deploy' | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [openError, setOpenError] = useState('');
  const [elements, setElements] = useState<ModelElement[]>([]);
  // The editor and its file load after the page; until then its buttons wait.
  const [ready, setReady] = useState(false);
  // The file of the editor is set once per model; later changes stay in bpmn-js.
  const xml = useMemo(() => model.xml, [model.id, model.processId]);

  const errors = findings?.filter((finding) => finding.category === 'error').length ?? null;

  const onChange = useCallback(() => {
    setDirty(true);
    setFindings(null);
    editor.current?.mark([]);
  }, []);

  const save = async () => {
    setBusy('save');
    try {
      const values = { xml: await editor.current.getXml(), title };
      const { data } =
        model.id === null
          ? await api.request({ url: 'bpmDesigns:create', method: 'post', data: values })
          : await api.request({
              url: 'bpmDesigns:update',
              method: 'post',
              params: { filterByTk: model.id },
              data: values,
            });
      const row = Array.isArray(data?.data) ? data.data[0] : data?.data;
      setDirty(false);
      onSaved({ id: row.id, status: row.status, title: row.title, processId: row.processId });
      message.success(t('The draft is saved'));
      return true;
    } catch (error) {
      message.error(errorMessage(error));
      return false;
    } finally {
      setBusy(null);
    }
  };

  // The checks of the properties panel (STORY-104): the roles and workflows the model names are still in NocoBase.
  // A list the user may not read is not checked.
  const referenceFindings = async (): Promise<Finding[]> => {
    const definitions = editor.current?.definitions?.();
    if (!definitions) return [];
    const [roles, topics] = await Promise.all([
      listRoles(api).then((list) => list.map((role) => role.value)).catch((): undefined => undefined),
      listServiceWorkflows(api).then((list) => list.map((workflow) => workflow.value)).catch((): undefined => undefined),
    ]);
    return checkReferences(definitions, { roles, topics }).map((issue) => ({
      id: issue.elementId,
      name: issue.name,
      rule: 'persian-erp/references',
      category: 'warn',
      message: t(issue.message, issue.params),
    }));
  };

  const check = async () => {
    setBusy('check');
    try {
      const { data } = await api.request({
        url: 'bpmDesigns:validate',
        method: 'post',
        data: { xml: await editor.current.getXml() },
      });
      const found: Finding[] = [...(data?.data?.findings || []), ...(await referenceFindings())];
      setFindings(found);
      editor.current.mark(found);
      if (!found.length) message.success(t('The model has no errors'));
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const deploy = async () => {
    setBusy('deploy');
    try {
      const { data } = await api.request({ url: 'bpmDesigns:deploy', method: 'post', params: { filterByTk: model.id } });
      const row = data?.data;
      onSaved({ status: row.status, version: row.version });
      message.success(t('Deployed as version {{version}}', { version: row.version }));
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const download = async () => {
    const blob = new Blob([await editor.current.getXml()], { type: 'application/xml' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${model.processId}.bpmn`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const showTab = (key: string) => {
    setTab(key as TabKey);
    if (key === 'model') setTimeout(() => editor.current?.resized());
    else setElements(editor.current?.elements() || []);
  };

  // Deployed only as saved, and only once «Check the model» found no errors in it.
  const deployReason = dirty
    ? t('Save the draft first')
    : errors === null
    ? t('Check the model first')
    : errors > 0
    ? t('Fix the errors of the model first')
    : null;

  const tasks = elements.filter((element) => element.type === 'bpmn:UserTask');
  const tabLabels: Record<TabKey, string> = {
    model: t('Model'),
    data: t('Data'),
    forms: t('Forms'),
    assignees: t('Assignees'),
    rules: t('Rules and deadlines'),
    menu: t('Menu'),
  };

  return (
    <Card
      title={
        <Space>
          <Button onClick={onClose}>{t('Back')}</Button>
          <Input
            aria-label={t('Title')}
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              setDirty(true);
            }}
            style={{ inlineSize: 280 }}
          />
          {model.status === 'deployed' && !dirty ? (
            <Tag color="green">{t('Deployed, version {{version}}', { version: model.version })}</Tag>
          ) : (
            <Tag>{t('Draft')}</Tag>
          )}
        </Space>
      }
      extra={
        <Typography.Text type="secondary">
          {t('Process ID')}: <code dir="ltr">{model.processId}</code>
        </Typography.Text>
      }
    >
      <Space wrap style={{ marginBlockEnd: 16 }}>
        <Button onClick={save} loading={busy === 'save'} disabled={!ready || !dirty}>
          {t('Save draft')}
        </Button>
        <Button onClick={check} loading={busy === 'check'} disabled={!ready}>
          {t('Check the model')}
        </Button>
        {canDeploy ? (
          <Button
            type="primary"
            onClick={deploy}
            loading={busy === 'deploy'}
            disabled={!ready || !!deployReason || model.id === null}
            title={deployReason || undefined}
          >
            {t('Deploy a new version')}
          </Button>
        ) : null}
        <Button onClick={download} disabled={!ready}>
          {t('Download')}
        </Button>
        <Space>
          <Switch checked={simulating} disabled={!ready} onChange={(active) => editor.current?.simulate(active)} />
          <span>{t('Test run')}</span>
        </Space>
        {deployReason && canDeploy ? <Typography.Text type="secondary">{deployReason}</Typography.Text> : null}
      </Space>
      {openError ? <Alert type="error" showIcon message={openError} style={{ marginBlockEnd: 16 }} /> : null}
      {findings && findings.length ? (
        <Alert
          type={errors ? 'error' : 'warning'}
          showIcon
          style={{ marginBlockEnd: 16 }}
          message={t('Check the model: {{errors}} errors, {{warnings}} warnings', {
            errors,
            warnings: findings.length - errors,
          })}
          description={
            <List
              size="small"
              style={{ maxBlockSize: 240, overflowY: 'auto' }}
              dataSource={findings}
              renderItem={(finding) => (
                <List.Item
                  data-testid="bpm-finding"
                  style={{ cursor: finding.id ? 'pointer' : undefined }}
                  onClick={() => {
                    if (!finding.id) return;
                    showTab('model');
                    editor.current?.select(finding.id);
                  }}
                >
                  <Space>
                    <Tag color={finding.category === 'error' ? 'red' : 'orange'}>
                      {finding.category === 'error' ? t('Error') : t('Warning')}
                    </Tag>
                    {finding.name ? <strong>{finding.name}</strong> : null}
                    <span>{finding.message}</span>
                  </Space>
                </List.Item>
              )}
            />
          }
        />
      ) : null}
      <Tabs activeKey={tab} onChange={showTab} items={TABS.map((key) => ({ key, label: tabLabels[key] }))} />
      <div style={{ display: tab === 'model' ? undefined : 'none' }}>
        <Suspense fallback={<Spin />}>
          <BpmnEditor
            ref={editor}
            xml={xml}
            lang={lang}
            api={api}
            onChange={onChange}
            onError={(error) =>
              setOpenError(t('The BPMN file could not be opened: {{error}}', { error: error.message }))
            }
            onSimulate={setSimulating}
            onReady={() => setReady(true)}
          />
        </Suspense>
      </div>
      {tab === 'data' ? (
        <Typography.Paragraph>
          {t(
            'Each instance of the process belongs to one record of a NocoBase collection, by its business key «collection:id». The collection and its fields for the forms are chosen in the properties panel.',
          )}
        </Typography.Paragraph>
      ) : null}
      {tab === 'forms' ? (
        <Table<ModelElement>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={tasks}
          columns={[
            { title: t('Step'), dataIndex: 'name', render: (name, row) => name || row.id },
            {
              title: t('Camunda user task'),
              dataIndex: 'userTask',
              render: (on: boolean) => (on ? <Tag color="green">{t('Yes')}</Tag> : <Tag color="red">{t('No')}</Tag>),
            },
            { title: t('Form'), dataIndex: 'formId', render: (form) => form || '—' },
          ]}
        />
      ) : null}
      {tab === 'assignees' ? (
        <Table<ModelElement>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={tasks}
          columns={[
            { title: t('Step'), dataIndex: 'name', render: (name, row) => name || row.id },
            { title: t('Candidate roles'), dataIndex: 'candidateGroups', render: (groups) => groups || '—' },
            { title: t('Assignee'), dataIndex: 'assignee', render: (assignee) => assignee || '—' },
          ]}
        />
      ) : null}
      {tab === 'rules' ? (
        <Table<ModelElement>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={elements.filter((element) => /Gateway$|^bpmn:ServiceTask$/.test(element.type))}
          columns={[
            { title: t('Step'), dataIndex: 'name', render: (name, row) => name || row.id },
            {
              title: t('Rule'),
              render: (_, row) =>
                row.type === 'bpmn:ServiceTask'
                  ? t('Service task of type {{type}}', { type: row.taskType || '—' })
                  : row.outgoing > 1
                  ? row.defaultFlow
                    ? t('Default flow: {{flow}}', { flow: row.defaultFlow })
                    : t('No default flow')
                  : '—',
            },
          ]}
          footer={() => t('The deadlines of the steps are set in the process list after the process is deployed.')}
        />
      ) : null}
      {tab === 'menu' ? (
        <Typography.Paragraph>
          {t(
            'After it is deployed, the process can be started from a menu of NocoBase, with the «Start process» node of a workflow.',
          )}
        </Typography.Paragraph>
      ) : null}
    </Card>
  );
};
