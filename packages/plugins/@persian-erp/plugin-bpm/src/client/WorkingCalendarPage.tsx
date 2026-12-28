// Settings > BPMN engine > Working calendar (STORY-102): the working days and hours of the default calendar, and the
// holidays of each year on the Jalali calendar. The server counts the deadlines of tasks on them. Talks to the server
// only through `api`, so the v1 and v2 clients both use it (see client/plugin.tsx and client-v2/plugin.tsx).

import {
  Alert,
  App,
  Button,
  Card,
  Checkbox,
  DatePicker,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  TimePicker,
  Tooltip,
  Typography,
} from 'antd';
import type { Dayjs } from 'dayjs';
import dayjs from 'dayjs';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
// @ts-ignore
import pkg from '../../package.json';
import { formatDay, jalaliYearRange, toJalali } from './jalali';

export interface CalendarApi {
  request(config: Record<string, unknown>): Promise<{ data: any }>;
}

export interface CalendarRow {
  id: number;
  title: string | null;
  isDefault: boolean;
  timeZone: string;
  workingDays: number[];
  workStart: string;
  workEnd: string;
}

export interface HolidayRow {
  id: number;
  date: string;
  title: string | null;
  calendarId: number | null;
}

export interface OfficialHolidayRow {
  date: string;
  jalali: string;
  title: string;
  kind: 'solar' | 'lunar';
  /** A holiday of every calendar on that day is entered already, and is left as it is. */
  entered: boolean;
}

export interface OfficialYearList {
  year: number;
  available: boolean;
  source?: { title: string; url: string; checkedAt: string };
  holidays: OfficialHolidayRow[];
}

// The days of the Iranian week, from Saturday, by their number in Date.getUTCDay.
const WEEK: [number, string][] = [
  [6, 'Saturday'],
  [0, 'Sunday'],
  [1, 'Monday'],
  [2, 'Tuesday'],
  [3, 'Wednesday'],
  [4, 'Thursday'],
  [5, 'Friday'],
];
const DEFAULT_WEEK = { timeZone: 'Asia/Tehran', workingDays: [6, 0, 1, 2, 3], workStart: '08:00', workEnd: '16:00' };

const errorMessage = (error: any) =>
  error?.response?.data?.errors?.map((e: { message: string }) => e.message).join('\n') ||
  error?.message ||
  String(error);

// A time of day HH:mm as the value of a TimePicker, without parsing it in a format.
const timeValue = (text: string) => {
  const [hours, minutes] = text.split(':').map(Number);
  return dayjs().startOf('day').hour(hours).minute(minutes);
};

// The Jalali year of the user's own date today.
const thisJalaliYear = () => toJalali(dayjs().format('YYYY-MM-DD')).year;

const timeZones = (): string[] => {
  const supported = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  return supported ? supported('timeZone') : [];
};

export const WorkingCalendarPage = ({ api }: { api: CalendarApi }) => {
  const { t, i18n } = useTranslation([pkg.name, 'client']);
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [holidayForm] = Form.useForm();
  const [calendar, setCalendar] = useState<CalendarRow | null>(null);
  // The holidays are read once the calendar is, as the calendar's own holidays are listed too.
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [year, setYear] = useState(thisJalaliYear);
  const [holidays, setHolidays] = useState<HolidayRow[]>([]);
  const [holidaysLoading, setHolidaysLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  // The official holidays of the year in the plugin (STORY-119), their preview and their loading.
  const [official, setOfficial] = useState<OfficialYearList | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [importing, setImporting] = useState(false);
  const zones = useMemo(timeZones, []);

  const show = (row: CalendarRow | null) => {
    setCalendar(row);
    const week = row || DEFAULT_WEEK;
    form.setFieldsValue({
      workingDays: week.workingDays,
      hours: [timeValue(week.workStart), timeValue(week.workEnd)],
      timeZone: week.timeZone,
    });
  };

  const loadCalendar = useCallback(async () => {
    try {
      const { data } = await api.request({ url: 'bpmCalendars:list', params: { sort: ['id'], paginate: false } });
      const rows: CalendarRow[] = data?.data || [];
      show(rows.find((row) => row.isDefault) || rows[0] || null);
      setLoadError('');
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setReady(true);
    }
  }, [api]);

  const loadHolidays = useCallback(async () => {
    if (!ready) return;
    setHolidaysLoading(true);
    try {
      const [from, to] = jalaliYearRange(year);
      const own = calendar ? [{ calendarId: calendar.id }] : [];
      const { data } = await api.request({
        url: 'bpmHolidays:list',
        params: {
          filter: { $and: [{ date: { $gte: from } }, { date: { $lt: to } }, { $or: [{ calendarId: null }, ...own] }] },
          sort: ['date'],
          paginate: false,
        },
      });
      setHolidays(data?.data || []);
    } catch (error) {
      setHolidays([]);
      message.error(errorMessage(error));
    } finally {
      setHolidaysLoading(false);
    }
  }, [api, year, ready, calendar?.id]);

  const loadOfficial = useCallback(async () => {
    setOfficial(null);
    try {
      const { data } = await api.request({ url: 'bpmHolidays:official', params: { year } });
      setOfficial(data?.data || null);
    } catch {
      setOfficial({ year, available: false, holidays: [] });
    }
  }, [api, year]);

  useEffect(() => {
    loadCalendar();
  }, [loadCalendar]);

  useEffect(() => {
    loadOfficial();
  }, [loadOfficial]);

  useEffect(() => {
    loadHolidays();
  }, [loadHolidays]);

  const save = async () => {
    let values: { workingDays: number[]; hours: [Dayjs, Dayjs]; timeZone: string };
    try {
      values = await form.validateFields();
    } catch {
      return; // The form shows what is wrong.
    }
    const [start, end] = values.hours;
    const week = {
      workingDays: values.workingDays,
      workStart: start.format('HH:mm'),
      workEnd: end.format('HH:mm'),
      timeZone: values.timeZone,
    };
    setSaving(true);
    try {
      const { data } = calendar
        ? await api.request({ url: 'bpmCalendars:update', method: 'post', params: { filterByTk: calendar.id }, data: week })
        : await api.request({
            url: 'bpmCalendars:create',
            method: 'post',
            data: { ...week, title: t('Working calendar'), isDefault: true },
          });
      const saved = Array.isArray(data?.data) ? data.data[0] : data?.data;
      if (saved) show(saved);
      message.success(t('Saved'));
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const addHoliday = async () => {
    let values: { date: Dayjs; title?: string };
    try {
      values = await holidayForm.validateFields();
    } catch {
      return; // The form shows what is wrong.
    }
    // The picker is Jalali where plugin-fa makes it so, and gives Gregorian dates either way.
    const date = values.date.format('YYYY-MM-DD');
    setAdding(true);
    try {
      await api.request({
        url: 'bpmHolidays:create',
        method: 'post',
        data: { date, title: values.title?.trim() || null },
      });
      holidayForm.resetFields();
      message.success(t('Saved'));
      // The list shows the year of the new holiday.
      const added = toJalali(date).year;
      if (added === year) loadHolidays();
      else setYear(added);
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setAdding(false);
    }
  };

  const deleteHoliday = async (holiday: HolidayRow) => {
    setDeletingId(holiday.id);
    try {
      await api.request({ url: 'bpmHolidays:destroy', method: 'post', params: { filterByTk: holiday.id } });
      loadHolidays();
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setDeletingId(null);
    }
  };

  const importOfficial = async () => {
    setImporting(true);
    try {
      const { data } = await api.request({ url: 'bpmHolidays:importOfficial', method: 'post', data: { year } });
      message.success(t('{{count}} official holidays were entered', { count: data?.data?.added ?? 0 }));
      setPreviewing(false);
      loadHolidays();
      loadOfficial();
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setImporting(false);
    }
  };

  const officialReady = official?.year === year && official.available;
  const officialButton = (
    <Button onClick={() => setPreviewing(true)} disabled={!officialReady} loading={!official}>
      {t('Load official holidays')}
    </Button>
  );

  const thisYear = thisJalaliYear();
  const years = [...new Set([thisYear - 1, thisYear, thisYear + 1, thisYear + 2, year])].sort((a, b) => a - b);

  return (
    <Space direction="vertical" style={{ width: '100%' }} size="middle">
      <Alert
        type="info"
        showIcon
        message={t(
          'Task deadlines are worked out in working days and hours of this calendar. A new holiday applies to new tasks at once, and the deadlines of tasks still waiting follow it in a few seconds.',
        )}
      />
      {loadError && <Alert type="error" showIcon message={loadError} />}
      <Card title={t('Working week')} variant="borderless">
        <Form form={form} layout="vertical" style={{ maxWidth: 640 }}>
          <Form.Item
            name="workingDays"
            label={t('Working days')}
            rules={[{ required: true, message: t('Choose at least one working day') }]}
          >
            <Checkbox.Group options={WEEK.map(([day, name]) => ({ value: day, label: t(name) }))} />
          </Form.Item>
          <Form.Item
            name="hours"
            label={t('Working hours')}
            rules={[
              { required: true, message: t('The working hours must be times such as 08:00') },
              {
                validator: (_, value?: [Dayjs, Dayjs]) =>
                  value && value[0] && value[1] && !value[0].isBefore(value[1])
                    ? Promise.reject(new Error(t('The working day must end after it starts')))
                    : Promise.resolve(),
              },
            ]}
          >
            <TimePicker.RangePicker format="HH:mm" minuteStep={15} order={false} />
          </Form.Item>
          <Form.Item name="timeZone" label={t('Time zone')} rules={[{ required: true }]}>
            {zones.length ? (
              <Select showSearch options={zones.map((zone) => ({ value: zone, label: zone }))} style={{ maxWidth: 320 }} />
            ) : (
              <Input dir="ltr" style={{ maxWidth: 320 }} />
            )}
          </Form.Item>
          <Button type="primary" loading={saving} onClick={save}>
            {t('Save')}
          </Button>
        </Form>
      </Card>
      <Card
        title={t('Holidays')}
        variant="borderless"
        extra={
          <Select
            aria-label={t('Year')}
            value={year}
            onChange={setYear}
            options={years.map((value) => ({ value, label: formatYear(value, i18n.language) }))}
            style={{ minWidth: 100 }}
          />
        }
      >
        <Form form={holidayForm} layout="inline" style={{ marginBlockEnd: 16, rowGap: 8 }}>
          <Form.Item name="date" label={t('Date')} rules={[{ required: true, message: t('Enter the date of the holiday') }]}>
            <DatePicker defaultPickerValue={dayjs(jalaliYearRange(year)[0])} />
          </Form.Item>
          <Form.Item name="title" label={t('Title')}>
            <Input style={{ width: 240 }} />
          </Form.Item>
          <Button onClick={addHoliday} loading={adding}>
            {t('Add holiday')}
          </Button>
          {officialReady || !official ? (
            officialButton
          ) : (
            <Tooltip
              title={t('The official holidays of {{year}} are not ready yet', { year: formatYear(year, i18n.language) })}
            >
              {/* A disabled button gives the tooltip no mouse events; the span does. */}
              <span>{officialButton}</span>
            </Tooltip>
          )}
        </Form>
        {official?.year === year && !official.available && (
          <Typography.Paragraph type="secondary">
            {t('The official holidays of {{year}} are not ready yet', { year: formatYear(year, i18n.language) })}
          </Typography.Paragraph>
        )}
        <Modal
          open={previewing && officialReady}
          title={t('Official holidays of {{year}}', { year: formatYear(year, i18n.language) })}
          okText={t('Enter these holidays')}
          cancelText={t('Cancel')}
          confirmLoading={importing}
          onOk={importOfficial}
          onCancel={() => setPreviewing(false)}
          width={720}
        >
          {official?.source && (
            <Typography.Paragraph>
              {t('Source')}:{' '}
              <Typography.Link href={official.source.url} target="_blank" rel="noopener noreferrer">
                {official.source.title}
              </Typography.Link>{' '}
              ({t('reviewed on {{date}}', { date: formatDay(official.source.checkedAt, i18n.language) })})
            </Typography.Paragraph>
          )}
          <Table<OfficialHolidayRow>
            rowKey="date"
            size="small"
            pagination={false}
            dataSource={official?.holidays || []}
            columns={[
              { key: 'date', title: t('Date'), render: (_, row) => formatDay(row.date, i18n.language) },
              { key: 'title', title: t('Title'), render: (_, row) => row.title },
              {
                key: 'kind',
                title: t('Calendar'),
                render: (_, row) => (row.kind === 'lunar' ? t('Lunar') : t('Solar')),
              },
              {
                key: 'entered',
                title: '',
                render: (_, row) => (row.entered ? <Tag>{t('Entered already')}</Tag> : null),
              },
            ]}
          />
          <Typography.Paragraph type="secondary" style={{ marginBlockStart: 12, marginBlockEnd: 0 }}>
            {t(
              'Lunar holidays are those of the approved calendar and may move by a day if the moon is seen otherwise; such a day can be changed here afterwards. Days entered already are left as they are.',
            )}
          </Typography.Paragraph>
        </Modal>
        <Table<HolidayRow>
          rowKey="id"
          size="middle"
          loading={holidaysLoading}
          dataSource={holidays}
          pagination={false}
          locale={{
            emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No holidays are entered for the year')} />,
          }}
          columns={[
            { key: 'date', title: t('Date'), render: (_, holiday) => formatDay(holiday.date, i18n.language) },
            { key: 'title', title: t('Title'), render: (_, holiday) => holiday.title },
            {
              key: 'actions',
              title: t('Actions'),
              width: 120,
              render: (_, holiday) => (
                <Popconfirm
                  title={t('Delete this holiday?')}
                  okText={t('Delete')}
                  okButtonProps={{ danger: true }}
                  cancelText={t('Cancel')}
                  onConfirm={() => deleteHoliday(holiday)}
                >
                  <Button danger size="small" loading={deletingId === holiday.id}>
                    {t('Delete')}
                  </Button>
                </Popconfirm>
              ),
            },
          ]}
        />
        <Typography.Paragraph type="secondary" style={{ marginBlockStart: 12, marginBlockEnd: 0 }}>
          {t('The days that are not working days of the week need not be entered as holidays.')}
        </Typography.Paragraph>
      </Card>
    </Space>
  );
};

// A Jalali year in the user's digits, as the dates of the page show it.
function formatYear(year: number, language?: string) {
  return language === 'fa-IR' ? new Intl.NumberFormat('fa-IR', { useGrouping: false }).format(year) : String(year);
}

export default WorkingCalendarPage;
