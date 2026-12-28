// The system's default calendar (STORY-048), kept as one column on NocoBase's systemSettings record.
//
// - unset (a new install): Persian users see Jalali, and work that runs without a user (workflows) uses Gregorian;
//   this is how the plugin behaved before the setting existed.
// - 'jalali': as unset, and work without a user also uses Jalali.
// - 'gregory': Persian users who did not pick a calendar themselves see Gregorian too.

import type { Context, Next } from '@nocobase/actions';

export const CALENDAR_FIELD = 'persianErpCalendar';
// The letterhead of printed documents (STORY-116): { companyName, logoUrl }.
export const PRINT_FIELD = 'persianErpPrint';
export const SETTINGS_RESOURCE = 'persianErp';
export const SETTINGS_SNIPPET = 'pm.persian-erp';

export type CalendarSetting = 'jalali' | 'gregory' | null;

export interface PrintSetting {
  companyName: string;
  logoUrl: string;
}

const MAX_TEXT = 500;

/** The letterhead as stored: trimmed text, and a logo address that is a web address or a path on this server. */
export function toPrintSetting(value: unknown): PrintSetting {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, MAX_TEXT) : '');
  const logoUrl = text(raw.logoUrl);
  return {
    companyName: text(raw.companyName),
    logoUrl: /^(https?:\/\/|\/(?!\/))/i.test(logoUrl) ? logoUrl : '',
  };
}

const CALENDARS = ['jalali', 'gregory'];

interface SettingsDb {
  getCollection(name: string): unknown;
  getRepository(
    name: string,
  ): {
    findOne(options: object): Promise<{ get(key: string): unknown } | null>;
    update(options: object): Promise<unknown>;
  };
}

export function toCalendarSetting(value: unknown): CalendarSetting {
  return CALENDARS.includes(value as string) ? (value as CalendarSetting) : null;
}

async function readSettings(db: SettingsDb) {
  // plugin-system-settings is a core plugin, but tests and odd setups can run without it.
  if (!db.getCollection('systemSettings')) return null;
  return db.getRepository('systemSettings').findOne({ filterByTk: 1 });
}

export async function getCalendarSetting(db: SettingsDb): Promise<CalendarSetting> {
  const settings = await readSettings(db);
  return toCalendarSetting(settings?.get(CALENDAR_FIELD));
}

export async function getPrintSetting(db: SettingsDb): Promise<PrintSetting> {
  const settings = await readSettings(db);
  return toPrintSetting(settings?.get(PRINT_FIELD));
}

/** The calendar of work that runs without a user, such as workflows (used by STORY-049). */
export async function defaultCalendar(db: SettingsDb): Promise<'jalali' | 'gregory'> {
  return (await getCalendarSetting(db)) === 'jalali' ? 'jalali' : 'gregory';
}

export function settingsActions(db: SettingsDb) {
  return {
    // Public, like systemSettings:get: the client needs it before anyone signs in.
    async getSettings(ctx: Context, next: Next) {
      const settings = await readSettings(db);
      ctx.body = {
        calendar: toCalendarSetting(settings?.get(CALENDAR_FIELD)),
        print: toPrintSetting(settings?.get(PRINT_FIELD)),
      };
      await next();
    },
    // Changes only the settings sent: { calendar } from the calendar form, { print } from the letterhead form.
    async setSettings(ctx: Context, next: Next) {
      const input = ctx.action.params.values || {};
      const values: Record<string, unknown> = {};
      if ('calendar' in input || !('print' in input)) {
        const calendar = input.calendar ?? null;
        if (calendar !== null && !CALENDARS.includes(calendar)) ctx.throw(400, 'Invalid calendar');
        values[CALENDAR_FIELD] = calendar;
      }
      if ('print' in input) values[PRINT_FIELD] = toPrintSetting(input.print);
      // Only these columns: systemSettings:put would also rewrite the title.
      await db.getRepository('systemSettings').update({ filterByTk: 1, values });
      const settings = await readSettings(db);
      ctx.body = {
        calendar: toCalendarSetting(settings?.get(CALENDAR_FIELD)),
        print: toPrintSetting(settings?.get(PRINT_FIELD)),
      };
      await next();
    },
  };
}
