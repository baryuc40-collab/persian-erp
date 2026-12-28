// Settings > Persian: the system's default calendar (STORY-048) and the letterhead of printed documents (STORY-116).
// Stored on the server, see server/settings.ts.

import { useAPIClient } from '@nocobase/client';
import { App, Button, Card, Form, Input, Radio, Space } from 'antd';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
// @ts-ignore
import pkg from '../../package.json';
import { PrintHeader, setPrintHeader } from './print';

type Calendar = 'jalali' | 'gregory' | 'auto';

export const PersianSettings = () => {
  const { t } = useTranslation([pkg.name, 'client']);
  const api = useAPIClient();
  const { message } = App.useApp();
  const [form] = Form.useForm<{ calendar: Calendar }>();
  const [printForm] = Form.useForm<PrintHeader>();
  const [saving, setSaving] = useState<'calendar' | 'print' | null>(null);

  useEffect(() => {
    api
      .request({ url: 'persianErp:getSettings' })
      .then(({ data }) => {
        form.setFieldsValue({ calendar: data?.data?.calendar || 'auto' });
        printForm.setFieldsValue(data?.data?.print || {});
      })
      .catch(() => form.setFieldsValue({ calendar: 'auto' }));
  }, [api, form, printForm]);

  const save = async (kind: 'calendar' | 'print', values: object) => {
    setSaving(kind);
    try {
      const { data } = await api.request({ url: 'persianErp:setSettings', method: 'post', data: values });
      if (kind === 'print') {
        printForm.setFieldsValue(data?.data?.print || {});
        setPrintHeader(data?.data?.print);
      }
      message.success(t('Saved successfully'));
    } finally {
      setSaving(null);
    }
  };

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Card bordered={false}>
        <Form
          form={form}
          layout="vertical"
          onFinish={({ calendar }) => save('calendar', { calendar: calendar === 'auto' ? null : calendar })}
        >
          <Form.Item
            name="calendar"
            label={t('Default calendar')}
            extra={t('Used for users who have not chosen a calendar, and for workflows.')}
          >
            <Radio.Group>
              <Radio value="auto">{t('By language (Jalali in Persian)')}</Radio>
              <Radio value="jalali">{t('Jalali')}</Radio>
              <Radio value="gregory">{t('Gregorian')}</Radio>
            </Radio.Group>
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={saving === 'calendar'}>
            {t('Save')}
          </Button>
        </Form>
      </Card>
      <Card bordered={false} title={t('Print letterhead')}>
        <Form form={printForm} layout="vertical" onFinish={(print) => save('print', { print })}>
          <Form.Item name="companyName" label={t('Company name')}>
            <Input />
          </Form.Item>
          <Form.Item
            name="logoUrl"
            label={t('Logo address')}
            extra={t('A web address, or a path on this server such as /storage/uploads/logo.png')}
          >
            <Input dir="ltr" />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={saving === 'print'}>
            {t('Save')}
          </Button>
        </Form>
      </Card>
    </Space>
  );
};
