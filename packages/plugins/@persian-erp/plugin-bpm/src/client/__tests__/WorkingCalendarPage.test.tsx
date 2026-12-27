import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from 'antd';
import dayjs from 'dayjs';
import React from 'react';
import { formatDay, jalaliYearRange, toJalali } from '../jalali';
import { CalendarApi, CalendarRow, HolidayRow, WorkingCalendarPage } from '../WorkingCalendarPage';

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
});
