// The working calendar of STORY-102: deadlines in working days and working hours, on a week of working days with
// working hours and holidays, in the local time of the calendar's time zone. Instants are UTC and holidays Gregorian
// dates, as the database keeps them; the Jalali calendar is only for display and input.

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
// How far a deadline is looked for, so a calendar whose days are all holidays cannot loop for ever.
const MAX_DAYS = 3660;
const MAX_DURATION_DAYS = 366;
const MAX_DURATION_HOURS = 2000;

export interface WorkingCalendar {
  /** An IANA time zone, such as Asia/Tehran; working hours and holidays are in its local time. */
  timeZone: string;
  /** The working days of the week: 0 for Sunday to 6 for Saturday. */
  workingDays: number[];
  /** The working hours of a working day, as minutes after midnight. */
  start: number;
  end: number;
  /** The holidays, as local dates YYYY-MM-DD of the Gregorian calendar. */
  holidays: ReadonlySet<string>;
}

/** A deadline of whole working days, then working hours and minutes (in ms). */
export interface Duration {
  days: number;
  ms: number;
}

/** Saturday to Wednesday, 08:00 to 16:00 in Tehran, until an administrator changes it. */
export const DEFAULT_WEEK = {
  timeZone: 'Asia/Tehran',
  workingDays: [6, 0, 1, 2, 3],
  workStart: '08:00',
  workEnd: '16:00',
};

const DURATION = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/;

/**
 * A deadline as an ISO 8601 duration of days, hours and minutes, all counted on the working calendar: P2D is two
 * working days, PT4H four working hours, P1DT4H both. Weeks, months and seconds are not deadlines; null for anything
 * that is not one, or that is zero.
 */
export function parseDuration(text: unknown): Duration | null {
  if (typeof text !== 'string') return null;
  const value = text.trim().toUpperCase();
  const match = DURATION.exec(value);
  if (!match || value.endsWith('T')) return null;
  const [days, hours, minutes] = match.slice(1).map((part) => Number(part || 0));
  if (days > MAX_DURATION_DAYS || hours + minutes / 60 > MAX_DURATION_HOURS) return null;
  const ms = (hours * 60 + minutes) * MINUTE_MS;
  return days || ms ? { days, ms } : null;
}

/** Minutes after midnight of a time of day HH:mm (or HH:mm:ss); null when it is not one. 24:00 is the end of a day. */
export function parseTimeOfDay(text: unknown): number | null {
  const match = typeof text === 'string' ? /^(\d{1,2}):(\d{2})(?::00)?$/.exec(text.trim()) : null;
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return Number(match[2]) < 60 && minutes <= 24 * 60 ? minutes : null;
}

/** A date YYYY-MM-DD that the Gregorian calendar has, from 1900 to 2199. */
export function isDateOnly(text: unknown) {
  if (typeof text !== 'string' || !/^(19|20|21)\d{2}-\d{2}-\d{2}$/.test(text)) return false;
  const time = Date.parse(`${text}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(text);
}

/** The canonical name of an IANA time zone, such as Asia/Tehran for asia/tehran; null when there is no such zone. */
export function timeZoneName(text: unknown): string | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: text.trim() }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** The local time of an instant in a time zone, as the ms of that time read as if it were UTC. */
function wallClock(ms: number, timeZone: string) {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formats.set(timeZone, format);
  }
  const parts: Record<string, number> = {};
  for (const part of format.formatToParts(new Date(ms))) parts[part.type] = Number(part.value);
  const seconds = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return seconds + (((ms % 1000) + 1000) % 1000);
}

/** The instant of a local time of a time zone, given as the ms of that time read as if it were UTC. */
function fromWallClock(wall: number, timeZone: string) {
  const guess = wall - (wallClock(wall, timeZone) - wall);
  return wall - (wallClock(guess, timeZone) - guess);
}

/** The local date YYYY-MM-DD of an instant in a time zone. */
export function localDate(instant: Date | string | number, timeZone: string) {
  return new Date(wallClock(new Date(instant).getTime(), timeZone)).toISOString().slice(0, 10);
}

/**
 * The deadline of work that starts at `from` and takes `duration` on the calendar; null when the calendar has no
 * working time for it.
 *
 * Days are counted as working days: the deadline is on the n-th working day after the start, at the same time of day,
 * so a task made on Wednesday at 10:00 with two working days is due on Sunday at 10:00 (with Thursday and Friday off).
 * A start outside working hours counts from the end of the working day before it: a task made on a Thursday or before
 * work on Saturday has two whole working days, until the end of Sunday. Hours and minutes are then counted in working
 * hours alone, from one working day into the next.
 */
export function addWorkingTime(from: Date | string | number, duration: Duration, calendar: WorkingCalendar) {
  const instant = new Date(from).getTime();
  const start = calendar.start * MINUTE_MS;
  const end = calendar.end * MINUTE_MS;
  if (Number.isNaN(instant) || !(start < end) || !calendar.workingDays.length) return null;
  const working = (day: number) =>
    calendar.workingDays.includes(new Date(day * DAY_MS).getUTCDay()) &&
    !calendar.holidays.has(new Date(day * DAY_MS).toISOString().slice(0, 10));
  const next = (day: number, by: 1 | -1) => {
    for (let i = 0; i < MAX_DAYS; i++) {
      day += by;
      if (working(day)) return day;
    }
    return null;
  };

  const wall = wallClock(instant, calendar.timeZone);
  let day: number | null = Math.floor(wall / DAY_MS);
  let time = wall - day * DAY_MS;
  if (duration.days) {
    if (!working(day) || time <= start) {
      day = next(day, -1);
      time = end;
    } else if (time > end) {
      time = end;
    }
    for (let i = 0; i < duration.days && day !== null; i++) day = next(day, 1);
  }
  let remaining = duration.ms;
  while (remaining > 0 && day !== null) {
    if (!working(day) || time >= end) {
      day = next(day, 1);
      time = start;
      continue;
    }
    time = Math.max(time, start);
    const used = Math.min(remaining, end - time);
    time += used;
    remaining -= used;
  }
  return day === null ? null : new Date(fromWallClock(day * DAY_MS + time, calendar.timeZone));
}
