// Settings > BPMN engine > Connect to a menu (STORY-100): the wizard that puts a process in the menu of its business,
// such as «خرید», with the pages «New request», «My requests» and the menu's inbox. It saves who may start the process
// and the collection of its start form first, as the new pages need both. The page only talks to the server through
// `api`, so the v1 and v2 clients both use it.

import { Alert, App, Button, Card, Form, Input, List, Select, Tag, Typography } from 'antd';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
// @ts-ignore
import pkg from '../../package.json';
import type { BpmApi } from './BpmSettings';

interface ProcessRow {
  id: number;
  builder: string;
  key: string;
  title: string;
  collection: string | null;
  startRoles?: { name: string }[];
}

interface Option {
  value: string;
  label: string;
}

export interface ConnectResult {
  menu: string;
  pages: { key: string; title: string; result: 'made' | 'kept' }[];
}

const errorMessage = (error: any) =>
  error?.response?.data?.errors?.map((e: { message: string }) => e.message).join('\n') ||
  error?.message ||
  String(error);

// Collection and role titles may be translation templates like {{t("Admin")}}.
const plain = (text: string | null | undefined, t: (key: string, options?: object) => string) => {
  const match = /^\{\{\s*t\(\s*["'](.+?)["']/.exec(text || '');
  return match ? t(match[1], { ns: 'client' }) : text || '';
};

export const ConnectMenuPage = ({ api }: { api: BpmApi }) => {
  const { t } = useTranslation([pkg.name, 'client']);
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [processes, setProcesses] = useState<ProcessRow[]>([]);
  const [roles, setRoles] = useState<Option[]>([]);
  const [collections, setCollections] = useState<Option[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<ConnectResult | null>(null);
  const processId = Form.useWatch('processId', form);
  const process = processes.find((row) => row.id === processId);

  useEffect(() => {
    Promise.all([
      api.request({ url: 'bpmProcesses:list', params: { paginate: false, appends: ['startRoles'], sort: ['title'] } }),
      api.request({ url: 'roles:list', params: { paginate: false } }),
      api.request({ url: 'collections:list', params: { paginate: false } }),
    ])
      .then(([p, r, c]) => {
        setProcesses(p.data?.data || []);
        setRoles(
          (r.data?.data || [])
            .filter((role) => !['root', 'anonymous'].includes(role.name))
            .map((role) => ({ value: role.name, label: plain(role.title, t) || role.name })),
        );
        setCollections(
          (c.data?.data || []).map((row) => ({ value: row.name, label: plain(row.title, t) || row.name })),
        );
      })
      .catch((e) => setError(errorMessage(e)));
  }, [api, t]);

  // The saved values of the chosen process.
  useEffect(() => {
    if (!process) return;
    const startRoles = (process.startRoles || []).map((role) => role.name);
    form.setFieldsValue({ collection: process.collection || undefined, startRoles, inboxRoles: startRoles });
    setResult(null);
  }, [process, form]);

  const submit = async () => {
    let values: Record<string, any>;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setSaving(true);
    try {
      await api.request({
        url: 'bpmProcesses:update',
        method: 'post',
        params: { filterByTk: values.processId },
        data: { collection: values.collection || null, startRoles: values.startRoles || [] },
      });
      const res = await api.request({
        url: 'bpm:connectMenu',
        method: 'post',
        data: { processId: values.processId, menu: values.menu, inboxRoles: values.inboxRoles || [] },
      });
      setResult(res.data?.data);
      message.success(t('The process is connected to the menu'));
    } catch (e) {
      message.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title={t('Connect to a menu')}>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} />}
      <Typography.Paragraph type="secondary">
        {t(
          'Makes the pages «New request», «My requests» and the inbox of the menu, which show only this process. Each role sees the pages that are for it.',
        )}
      </Typography.Paragraph>
      <Form form={form} layout="vertical" style={{ maxWidth: 560 }} requiredMark>
        <Form.Item
          name="processId"
          label={t('Process')}
          rules={[{ required: true, message: t('Choose the process to connect') }]}
        >
          <Select
            showSearch
            optionFilterProp="label"
            options={processes.map((row) => ({ value: row.id, label: row.title }))}
          />
        </Form.Item>
        <Form.Item
          name="collection"
          label={t('Collection of the start form')}
          extra={
            process?.builder === 'nocobase'
              ? t("Empty: the workflow's own collection")
              : t('The new record gives the process its business key <collection>:<id>')
          }
          rules={
            process?.builder === 'camunda'
              ? [{ required: true, message: t('Choose the collection of the start form') }]
              : []
          }
        >
          <Select allowClear showSearch optionFilterProp="label" options={collections} />
        </Form.Item>
        <Form.Item name="startRoles" label={t('Roles that may start it')}>
          <Select mode="multiple" optionFilterProp="label" options={roles} />
        </Form.Item>
        <Form.Item
          name="menu"
          label={t('Menu')}
          extra={t('A top menu of this title is made when there is none')}
          rules={[{ required: true, message: t('Enter the title of the menu') }]}
        >
          <Input placeholder={t('For example Purchasing')} />
        </Form.Item>
        <Form.Item name="inboxRoles" label={t('Roles that see the inbox')}>
          <Select mode="multiple" optionFilterProp="label" options={roles} />
        </Form.Item>
        <Button type="primary" loading={saving} onClick={submit}>
          {t('Connect to the menu')}
        </Button>
      </Form>
      {result && (
        <List
          style={{ marginTop: 24, maxWidth: 560 }}
          size="small"
          header={result.menu}
          dataSource={result.pages}
          renderItem={(page) => (
            <List.Item>
              <span>{page.title}</span>
              <Tag color={page.result === 'made' ? 'success' : 'default'}>
                {page.result === 'made' ? t('Made') : t('There already')}
              </Tag>
            </List.Item>
          )}
        />
      )}
    </Card>
  );
};

export default ConnectMenuPage;
