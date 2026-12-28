import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from 'antd';
import dayjs from 'dayjs';
import React from 'react';
import { formatDay, jalaliYearRange, toJalali } from '../jalali';
import { CalendarApi, CalendarRow, HolidayRow, OfficialYearList, WorkingCalendarPage } from '../WorkingCalendarPage';

// Settings > BPMN engine > Working calendar (STORY-102). Without translations loaded the test sees the English keys,
// and without plugin-fa the date picker is the Gregorian one of antd.

const calendar: CalendarRow = {
  id: 1,
  title: 'تقویم کاری',
  isDefault: true,
  timeZone: 'Asia/Tehran',
  workingDays: [6, 0, 1, 2, 3],
  workStart: '08:00',
  workEnd: '16:00',
};
const holiday: HolidayRow = { id: 7, date: '2026-12-19', title: 'تعطیل آزمون', calendarId: null };

const renderPage = (api: CalendarApi) =>
  render(
    <App>
      <WorkingCalendarPage api={api} />
    </App>,
  );

describe('Settings > BPMN engine > Working calendar', () => {
  it('shows the working week of the default calendar and the holidays of this Jalali year', async () => {
    const api: CalendarApi = {
      request: vi.fn(async ({ url }) => {
        if (url === 'bpmCalendars:list') return { data: { data: [{ ...calendar, id: 2, isDefault: false }, calendar] } };
        return { data: { data: [holiday] } };
      }),
    };
    renderPage(api);
    expect(await screen.findByText('تعطیل آزمون')).toBeTruthy();
    expect(screen.getByText(formatDay(holiday.date))).toBeTruthy();
    // The holidays of every calendar and those of the default one.
    const [from, to] = jalaliYearRange(toJalali(dayjs().format('YYYY-MM-DD')).year);
    expect(api.request).toHaveBeenCalledWith({
      url: 'bpmHolidays:list',
      params: {
        filter: { $and: [{ date: { $gte: from } }, { date: { $lt: to } }, { $or: [{ calendarId: null }, { calendarId: 1 }] }] },
        sort: ['date'],
        paginate: false,
      },
    });
    expect((screen.getByLabelText('Saturday') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Wednesday') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Thursday') as HTMLInputElement).checked).toBe(false);
    expect(screen.getByDisplayValue('08:00')).toBeTruthy();
    expect(screen.getByDisplayValue('16:00')).toBeTruthy();
    expect(screen.getByText('Asia/Tehran')).toBeTruthy();
  });

  it('saves the working week, adds a holiday with its date and deletes one', async () => {
    let holidays = [holiday];
    const api: CalendarApi = {
      request: vi.fn(async ({ url, data }) => {
        if (url === 'bpmCalendars:list') return { data: { data: [calendar] } };
        if (url === 'bpmCalendars:update') return { data: { data: [{ ...calendar, ...data }] } };
        if (url === 'bpmHolidays:list') return { data: { data: holidays } };
        if (url === 'bpmHolidays:create') {
          holidays = [...holidays, { id: 8, calendarId: null, ...data }];
          return { data: { data: holidays[holidays.length - 1] } };
        }
        if (url === 'bpmHolidays:destroy') {
          holidays = holidays.filter((row) => row.id !== 7);
          return { data: { data: 1 } };
        }
        throw new Error(`Unexpected ${url}`);
      }),
    };
    renderPage(api);
    expect(await screen.findByText('تعطیل آزمون')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Wednesday'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith({
        url: 'bpmCalendars:update',
        method: 'post',
        params: { filterByTk: 1 },
        data: { workingDays: [6, 0, 1, 2], workStart: '08:00', workEnd: '16:00', timeZone: 'Asia/Tehran' },
      }),
    );

    // A holiday needs its date.
    fireEvent.click(screen.getByRole('button', { name: 'Add holiday' }));
    expect(await screen.findByText('Enter the date of the holiday')).toBeTruthy();
    const picker = screen.getByLabelText('Date');
    fireEvent.mouseDown(picker);
    fireEvent.change(picker, { target: { value: '2026-12-21' } });
    fireEvent.keyDown(picker, { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: ' شب یلدا ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add holiday' }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith({
        url: 'bpmHolidays:create',
        method: 'post',
        data: { date: '2026-12-21', title: 'شب یلدا' },
      }),
    );
    expect(await screen.findByText('شب یلدا')).toBeTruthy();

    const row = screen.getByText('تعطیل آزمون').closest('tr') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Delete' }));
    const confirm = (await screen.findByText('Delete this holiday?')).closest('.ant-popover') as HTMLElement;
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith({ url: 'bpmHolidays:destroy', method: 'post', params: { filterByTk: 7 } }),
    );
    await waitFor(() => expect(screen.queryByText('تعطیل آزمون')).toBeNull());
  });

  it('makes the default calendar on the first save, and shows what the server refuses', async () => {
    const api: CalendarApi = {
      request: vi.fn(async ({ url }) => {
        if (url === 'bpmCalendars:list' || url === 'bpmHolidays:list') return { data: { data: [] } };
        throw { response: { data: { errors: [{ message: 'There is no time zone Asia/Tehran' }] } } };
      }),
    };
    renderPage(api);
    expect(await screen.findByText('No holidays are entered for the year')).toBeTruthy();
    expect(api.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'bpmHolidays:list',
        params: expect.objectContaining({
          filter: { $and: [expect.anything(), expect.anything(), { $or: [{ calendarId: null }] }] },
        }),
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith({
        url: 'bpmCalendars:create',
        method: 'post',
        data: {
          workingDays: [6, 0, 1, 2, 3],
          workStart: '08:00',
          workEnd: '16:00',
          timeZone: 'Asia/Tehran',
          title: 'Working calendar',
          isDefault: true,
        },
      }),
    );
    expect(await screen.findByText('There is no time zone Asia/Tehran')).toBeTruthy();
  });

  it('previews the official holidays of the year and enters them with one button (STORY-119)', async () => {
    const year = toJalali(dayjs().format('YYYY-MM-DD')).year;
    const [from] = jalaliYearRange(year);
    const list: OfficialYearList = {
      year,
      available: true,
      source: { title: 'تقویم مصوب', url: 'https://example.org/calendar.pdf', checkedAt: '2026-12-28' },
      holidays: [
        { date: from, jalali: `${year}-01-01`, title: 'عید نوروز', kind: 'solar', entered: true },
        { date: dayjs(from).add(60, 'day').format('YYYY-MM-DD'), jalali: '', title: 'عید قربان', kind: 'lunar', entered: false },
      ],
    };
    const api: CalendarApi = {
      request: vi.fn(async ({ url }) => {
        if (url === 'bpmCalendars:list') return { data: { data: [calendar] } };
        if (url === 'bpmHolidays:list') return { data: { data: [] } };
        if (url === 'bpmHolidays:official') return { data: { data: list } };
        if (url === 'bpmHolidays:importOfficial') return { data: { data: { year, added: 1, skipped: 1 } } };
        throw new Error(`Unexpected ${url}`);
      }),
    };
    renderPage(api);
    const button = await screen.findByRole('button', { name: 'Load official holidays' });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    expect(api.request).toHaveBeenCalledWith({ url: 'bpmHolidays:official', params: { year } });
    fireEvent.click(button);
    const dialog = (await screen.findByText('عید قربان')).closest('.ant-modal') as HTMLElement;
    expect(within(dialog).getByText('عید نوروز')).toBeTruthy();
    expect(within(dialog).getByText('Lunar')).toBeTruthy();
    expect(within(dialog).getByText('Solar')).toBeTruthy();
    expect(within(dialog).getAllByText('Entered already')).toHaveLength(1);
    expect(within(dialog).getByText('تقویم مصوب').closest('a')?.getAttribute('href')).toBe(list.source?.url);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enter these holidays' }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith({ url: 'bpmHolidays:importOfficial', method: 'post', data: { year } }),
    );
    expect(await screen.findByText('{{count}} official holidays were entered')).toBeTruthy();
  });

  it('turns the button off for a year whose official holidays are not in the plugin', async () => {
    const api: CalendarApi = {
      request: vi.fn(async ({ url, params }) => {
        if (url === 'bpmCalendars:list') return { data: { data: [calendar] } };
        if (url === 'bpmHolidays:list') return { data: { data: [] } };
        if (url === 'bpmHolidays:official') return { data: { data: { year: params.year, available: false, holidays: [] } } };
        throw new Error(`Unexpected ${url}`);
      }),
    };
    renderPage(api);
    expect(await screen.findByText('The official holidays of {{year}} are not ready yet')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Load official holidays' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
