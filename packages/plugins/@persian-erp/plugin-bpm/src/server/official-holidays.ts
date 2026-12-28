import type { Context, Next } from '@nocobase/actions';
import { isDateOnly } from './calendar';
import { HOLIDAYS_COLLECTION } from './deadlines';

// The official holidays of each Jalali year (STORY-119), from the approved calendar of the Calendar Center of the
// Institute of Geophysics, University of Tehran. One file a year in ./holidays, added by a small PR each year; the
// page «Working calendar» shows one and enters it in bpmHolidays with one button. Dates are Gregorian, as the database
// keeps them, with the Jalali date beside each for review.

export type HolidayKind = 'solar' | 'lunar';

export interface OfficialHoliday {
  /** The Gregorian date YYYY-MM-DD. */
  date: string;
  /** The same day on the Jalali calendar, YYYY-MM-DD, for review; it must match `date`. */
  jalali: string;
  title: string;
  /** Solar holidays fall on the same Jalali day each year; lunar ones about 11 days earlier. */
  kind: HolidayKind;
}

export interface OfficialYear {
  year: number;
  source: { title: string; url: string; checkedAt: string };
  holidays: OfficialHoliday[];
}

// The fixed solar holidays that every year has, as Jalali month and day: Nowruz (1 to 4 Farvardin), the Day of the
// Islamic Republic and Sizdah Bedar (12 and 13 Farvardin), 14 and 15 Khordad, 22 Bahman, and 29 Esfand.
export const FIXED_SOLAR_HOLIDAYS: [number, number][] = [
  [1, 1],
  [1, 2],
  [1, 3],
  [1, 4],
  [1, 12],
  [1, 13],
  [3, 14],
  [3, 15],
  [11, 22],
  [12, 29],
];

const persian = new Intl.DateTimeFormat('en-US-u-ca-persian', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

/** The Jalali date YYYY-MM-DD of a Gregorian date YYYY-MM-DD. */
export function jalaliOf(date: string) {
  const parts: Record<string, string> = {};
  for (const part of persian.formatToParts(new Date(`${date}T00:00:00Z`))) parts[part.type] = part.value;
  return [parts.year, parts.month.padStart(2, '0'), parts.day.padStart(2, '0')].join('-');
}

/**
 * What is wrong with the file of a year, as English sentences; none when it is right. Every date is a Gregorian date
 * whose Jalali date is the one written beside it and falls in that year; no day is there twice (a lunar occasion may
 * come twice in one Jalali year, on two days); and the fixed solar holidays are all there.
 */
export function checkOfficialYear(file: OfficialYear): string[] {
  const problems: string[] = [];
  const year = file?.year;
  if (!Number.isInteger(year) || year < 1400 || year > 1500) return [`The year ${year} is not a Jalali year`];
  const source = file.source || ({} as OfficialYear['source']);
  if (!source.title?.trim()) problems.push(`${year}: the source has no title`);
  if (!/^https:\/\/\S+$/.test(source.url || '')) problems.push(`${year}: the source has no https link`);
  if (!isDateOnly(source.checkedAt)) problems.push(`${year}: the source has no date of review YYYY-MM-DD`);
  const holidays = Array.isArray(file.holidays) ? file.holidays : [];
  if (!holidays.length) problems.push(`${year}: there are no holidays`);
  const seen = new Set<string>();
  let last = '';
  for (const holiday of holidays) {
    const { date, jalali, title, kind } = holiday || ({} as OfficialHoliday);
    if (!isDateOnly(date)) {
      problems.push(`${year}: ${date} is not a date YYYY-MM-DD`);
      continue;
    }
    const actual = jalaliOf(date);
    if (actual !== jalali) problems.push(`${year}: ${date} is ${actual}, not ${jalali}`);
    if (!actual.startsWith(`${year}-`)) problems.push(`${year}: ${date} is in the year ${actual.slice(0, 4)}`);
    if (seen.has(date)) problems.push(`${year}: ${date} is there twice`);
    if (date < last) problems.push(`${year}: ${date} comes after ${last}`);
    if (typeof title !== 'string' || !title.trim()) problems.push(`${year}: ${date} has no title`);
    if (kind !== 'solar' && kind !== 'lunar') problems.push(`${year}: ${date} is neither solar nor lunar`);
    seen.add(date);
    last = date;
  }
  const solar = new Set(holidays.filter((h) => h?.kind === 'solar').map((h) => h.jalali));
  for (const [month, day] of FIXED_SOLAR_HOLIDAYS) {
    const jalali = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (!solar.has(jalali)) problems.push(`${year}: the solar holiday ${jalali} is missing`);
  }
  return problems;
}

// The files of the years there are; a new year is one import more, which the test of the files asks for.
export const OFFICIAL_YEARS: OfficialYear[] = [];

/** The holidays of the approved calendar of each year, read by the page «Working calendar». */
export class BpmOfficialHolidays {
  /** The years there are, by number; tests give their own. */
  years = new Map<number, OfficialYear>(OFFICIAL_YEARS.map((file) => [file.year, file]));

  constructor(
    private plugin: {
      db: { getRepository(name: string): any; sequelize: { transaction<T>(fn: (t: any) => Promise<T>): Promise<T> } };
      tr(ctx: Context, message: string, values?: Record<string, unknown>): string;
    },
  ) {}

  /** The holidays of every calendar on the days of a year, by date. */
  private async entered(file: OfficialYear, transaction?: unknown) {
    const rows = await this.plugin.db.getRepository(HOLIDAYS_COLLECTION).find({
      filter: { calendarId: null, date: { $in: file.holidays.map((holiday) => holiday.date) } },
      transaction,
    });
    return new Set<string>(rows.map((row: any) => String(row.get('date')).slice(0, 10)));
  }

  private file(ctx: Context) {
    const year = Number(ctx.action.params.year ?? ctx.action.params.values?.year);
    if (!Number.isInteger(year)) ctx.throw(400, this.plugin.tr(ctx, 'Choose a year'));
    return { year, file: this.years.get(year) || null };
  }

  /**
   * `bpmHolidays:official?year=1406`: the official holidays of a year, each with whether that day is a holiday of
   * every calendar already; `available: false` when the plugin has no list for the year yet.
   */
  previewAction = async (ctx: Context, next: Next) => {
    const { year, file } = this.file(ctx);
    if (!file) {
      ctx.body = { year, available: false, holidays: [] };
      return next();
    }
    const entered = await this.entered(file);
    ctx.body = {
      year,
      available: true,
      source: file.source,
      holidays: file.holidays.map((holiday) => ({ ...holiday, entered: entered.has(holiday.date) })),
    };
    await next();
  };

  /**
   * `bpmHolidays:importOfficial` with `{ year }`: enters the official holidays of a year as holidays of every calendar.
   * A day that is one already is left as it is, also with the administrator's own title.
   */
  importAction = async (ctx: Context, next: Next) => {
    const { year, file } = this.file(ctx);
    if (!file) ctx.throw(400, this.plugin.tr(ctx, 'The official holidays of {{year}} are not ready yet', { year }));
    const userId = (ctx as any).state?.currentUser?.id ?? null;
    const added = await this.plugin.db.sequelize.transaction(async (transaction) => {
      const entered = await this.entered(file, transaction);
      const values = file.holidays
        .filter((holiday) => !entered.has(holiday.date))
        .map((holiday) => ({
          date: holiday.date,
          title: holiday.title,
          calendarId: null,
          createdById: userId,
          updatedById: userId,
        }));
      if (values.length) await this.plugin.db.getRepository(HOLIDAYS_COLLECTION).createMany({ records: values, transaction });
      return values.length;
    });
    ctx.body = { year, added, skipped: file.holidays.length - added };
    await next();
  };
}
