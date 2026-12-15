import {
  addWorkingTime,
  isDateOnly,
  localDate,
  parseDuration,
  parseTimeOfDay,
  timeZoneName,
  WorkingCalendar,
} from '../calendar';

// The arithmetic of deadlines on the working calendar (STORY-102): the default week of Saturday to Wednesday, 08:00 to
// 16:00 in Tehran. Times are written in Tehran's local time (+03:30) and checked as UTC instants.

const tehran = (holidays: string[] = []): WorkingCalendar => ({
  timeZone: 'Asia/Tehran',
  workingDays: [6, 0, 1, 2, 3],
  start: 8 * 60,
  end: 16 * 60,
  holidays: new Set(holidays),
});
const at = (local: string) => new Date(`${local}+03:30`);
const due = (from: string, duration: string, calendar = tehran()) =>
  addWorkingTime(at(from), parseDuration(duration), calendar)?.toISOString() ?? null;
const utc = (local: string) => at(local).toISOString();

// 16 December 2026 is a Wednesday, 25 Azar 1405.
const WEDNESDAY = '2026-12-16';
const THURSDAY = '2026-12-17';
const SATURDAY = '2026-12-19';

// The holidays of Nowruz 1405: 29 Esfand 1404 (20 March 2026, a Friday), 1 to 4 Farvardin (21 to 24 March), and 12 and
// 13 Farvardin (1 and 2 April).
const NOWRUZ = ['2026-03-20', '2026-03-21', '2026-03-22', '2026-03-23', '2026-03-24', '2026-04-01', '2026-04-02'];

describe('working calendar', () => {
  it('counts two working days from Wednesday at 10:00 to Sunday at 10:00, over Thursday and Friday', () => {
    expect(due(`${WEDNESDAY}T10:00:00`, 'P2D')).toBe(utc('2026-12-20T10:00:00'));
    expect(due(`${WEDNESDAY}T10:00:00`, 'P1D')).toBe(utc(`${SATURDAY}T10:00:00`));
    expect(due(`${WEDNESDAY}T10:00:00`, 'P5D')).toBe(utc(`2026-12-23T10:00:00`));
  });

  it('moves a deadline that falls on a holiday to the next working day', () => {
    expect(due(`${WEDNESDAY}T10:00:00`, 'P1D', tehran([SATURDAY]))).toBe(utc('2026-12-20T10:00:00'));
    expect(due(`${WEDNESDAY}T10:00:00`, 'P2D', tehran([SATURDAY, '2026-12-20']))).toBe(utc('2026-12-22T10:00:00'));
  });

  it('skips the holidays of Nowruz', () => {
    // From Wednesday 27 Esfand 1404: 5, 8 and 9 Farvardin are the first working days after it.
    expect(due('2026-03-18T10:00:00', 'P1D', tehran(NOWRUZ))).toBe(utc('2026-03-25T10:00:00'));
    expect(due('2026-03-18T10:00:00', 'P3D', tehran(NOWRUZ))).toBe(utc('2026-03-29T10:00:00'));
    // Made during Nowruz, it has whole working days from the first one after it.
    expect(due('2026-03-22T11:00:00', 'P1D', tehran(NOWRUZ))).toBe(utc('2026-03-25T16:00:00'));
    expect(due('2026-03-22T11:00:00', 'PT4H', tehran(NOWRUZ))).toBe(utc('2026-03-25T12:00:00'));
  });

  it('gives work made outside working hours whole working days, until the end of the last one', () => {
    expect(due(`${THURSDAY}T10:00:00`, 'P2D')).toBe(utc('2026-12-20T16:00:00'));
    expect(due(`${WEDNESDAY}T18:00:00`, 'P1D')).toBe(utc(`${SATURDAY}T16:00:00`));
    expect(due(`${SATURDAY}T07:00:00`, 'P1D')).toBe(utc(`${SATURDAY}T16:00:00`));
    expect(due(`${SATURDAY}T08:00:00`, 'P1D')).toBe(utc(`${SATURDAY}T16:00:00`));
    expect(due(`${SATURDAY}T08:01:00`, 'P1D')).toBe(utc('2026-12-20T08:01:00'));
  });

  it('counts hours in working hours only, from one working day into the next', () => {
    expect(due(`${WEDNESDAY}T12:00:00`, 'PT4H')).toBe(utc(`${WEDNESDAY}T16:00:00`));
    expect(due(`${WEDNESDAY}T14:00:00`, 'PT4H')).toBe(utc(`${SATURDAY}T10:00:00`));
    expect(due(`${THURSDAY}T10:00:00`, 'PT4H')).toBe(utc(`${SATURDAY}T12:00:00`));
    expect(due(`${WEDNESDAY}T10:00:00`, 'PT30M')).toBe(utc(`${WEDNESDAY}T10:30:00`));
    expect(due(`${WEDNESDAY}T10:00:00`, 'P1DT4H')).toBe(utc(`${SATURDAY}T14:00:00`));
  });

  it('keeps the local working hours across a change of daylight saving time', () => {
    const berlin: WorkingCalendar = {
      timeZone: 'Europe/Berlin',
      workingDays: [1, 2, 3, 4, 5],
      start: 9 * 60,
      end: 17 * 60,
      holidays: new Set(),
    };
    // Friday 27 March 2026 at 10:00 CET; summer time starts on Sunday, so Monday at 10:00 is 08:00 UTC.
    const friday = new Date('2026-03-27T10:00:00+01:00');
    expect(addWorkingTime(friday, { days: 1, ms: 0 }, berlin).toISOString()).toBe('2026-03-30T08:00:00.000Z');
    expect(addWorkingTime(friday, { days: 0, ms: 9 * 3600 * 1000 }, berlin).toISOString()).toBe(
      '2026-03-30T09:00:00.000Z',
    );
  });

  it('gives no deadline for a calendar without working time', () => {
    expect(addWorkingTime(at(`${WEDNESDAY}T10:00:00`), { days: 1, ms: 0 }, { ...tehran(), workingDays: [] })).toBeNull();
    expect(addWorkingTime(at(`${WEDNESDAY}T10:00:00`), { days: 1, ms: 0 }, { ...tehran(), end: 8 * 60 })).toBeNull();
    expect(addWorkingTime('not a date', { days: 1, ms: 0 }, tehran())).toBeNull();
  });

  it('reads a deadline as a duration of working days, hours and minutes', () => {
    expect(parseDuration('P2D')).toEqual({ days: 2, ms: 0 });
    expect(parseDuration(' pt4h ')).toEqual({ days: 0, ms: 4 * 3600 * 1000 });
    expect(parseDuration('P1DT4H30M')).toEqual({ days: 1, ms: 4.5 * 3600 * 1000 });
    for (const text of ['', 'P', 'PT', 'P2DT', 'P0D', 'PT0M', 'P1W', 'P1M', 'PT1S', 'P1Y', 'P400D', '2', '۲ روز']) {
      expect(parseDuration(text)).toBeNull();
    }
    expect(parseDuration(2)).toBeNull();
    expect(parseDuration(null)).toBeNull();
  });

  it('reads times of day, dates and time zones', () => {
    expect(parseTimeOfDay('08:00')).toBe(480);
    expect(parseTimeOfDay('8:30')).toBe(510);
    expect(parseTimeOfDay('16:00:00')).toBe(960);
    expect(parseTimeOfDay('24:00')).toBe(1440);
    for (const text of ['25:00', '23:60', '16:30:15', 'noon', null]) expect(parseTimeOfDay(text)).toBeNull();

    expect(isDateOnly('2026-03-21')).toBe(true);
    expect(isDateOnly('2028-02-29')).toBe(true);
    for (const text of ['2026-02-29', '2026-13-01', '2026-04-31', '1405-01-01', '2026-03-21T00:00:00Z', 20260321]) {
      expect(isDateOnly(text)).toBe(false);
    }

    expect(timeZoneName('asia/tehran')).toBe('Asia/Tehran');
    expect(timeZoneName('Asia/Nowhere')).toBeNull();
    expect(timeZoneName('')).toBeNull();
    // The local date in Tehran changes at 20:30 UTC.
    expect(localDate('2026-03-20T20:30:00.000Z', 'Asia/Tehran')).toBe('2026-03-21');
    expect(localDate('2026-03-20T20:29:59.000Z', 'Asia/Tehran')).toBe('2026-03-20');
  });
});
