import type { Transaction } from 'sequelize';
import {
  addWorkingTime,
  DEFAULT_WEEK,
  parseDuration,
  parseTimeOfDay,
  timeZoneName,
  WorkingCalendar,
} from './calendar';
import type { PluginBpmServer } from './plugin';

export const CALENDARS_COLLECTION = 'bpmCalendars';
export const HOLIDAYS_COLLECTION = 'bpmHolidays';
// Another app instance of a cluster changes the calendars without this one seeing it, so they are read again after this.
const CALENDAR_TTL_MS = 60 * 1000;
// The open instances follow a change of the calendars after this pause, so holidays entered one by one count once.
const RECOUNT_DELAY_MS = 5 * 1000;

type Row = { get(name: string): any };

/** A date of a dateOnly field, YYYY-MM-DD, as the database gives it. */
const dateOnly = (value: unknown) =>
  value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? '').slice(0, 10);

/** The working calendar of a row of bpmCalendars and its holidays; the default week for what a row leaves out. */
export function toWorkingCalendar(row: Row | null, holidays: unknown[]): WorkingCalendar {
  const days = row?.get('workingDays');
  return {
    timeZone: timeZoneName(row?.get('timeZone')) || DEFAULT_WEEK.timeZone,
    workingDays: Array.isArray(days)
      ? days.map(Number).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
      : DEFAULT_WEEK.workingDays,
    start: parseTimeOfDay(row?.get('workStart')) ?? (parseTimeOfDay(DEFAULT_WEEK.workStart) as number),
    end: parseTimeOfDay(row?.get('workEnd')) ?? (parseTimeOfDay(DEFAULT_WEEK.workEnd) as number),
    holidays: new Set(holidays.map(dateOnly)),
  };
}

/**
 * The deadlines of STORY-102: the deadline of a step of a process, counted on the process's working calendar from
 * when the step started. The calendars and holidays are read from the database, so a new holiday counts without a
 * new deployment; after a change, the open instances are read again so their deadlines follow it.
 */
export class BpmDeadlines {
  /** How long after a change of the calendars the open instances are read again. */
  recountDelay = RECOUNT_DELAY_MS;
  private calendars = new Map<string, { at: number; calendar: Promise<WorkingCalendar> }>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private bpm: PluginBpmServer) {}

  private get db() {
    return this.bpm.db;
  }

  /** The database events of the calendars and holidays. */
  listen() {
    const changed = (options?: { transaction?: Transaction }) => {
      if (options?.transaction) options.transaction.afterCommit(() => this.changed());
      else this.changed();
    };
    for (const name of [CALENDARS_COLLECTION, HOLIDAYS_COLLECTION]) {
      this.db.on(`${name}.afterSave`, (row: Row, options) => changed(options));
      this.db.on(`${name}.afterDestroy`, (row: Row, options) => changed(options));
    }
    // One default calendar: a calendar saved as the default takes the mark from the others.
    this.db.on(`${CALENDARS_COLLECTION}.afterSave`, async (row: Row, options) => {
      if (!row.get('isDefault')) return;
      await this.db.getRepository(CALENDARS_COLLECTION).update({
        filter: { isDefault: true, id: { $ne: row.get('id') } },
        values: { isDefault: false },
        transaction: options?.transaction,
      });
    });
  }

  private changed() {
    this.calendars.clear();
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.bpm.registry.recountDeadlines().catch((error) =>
        this.bpm.app.logger.warn(`bpm: the deadlines of the open instances were not counted again: ${error.message}`, {
          module: 'bpm',
        }),
      );
    }, this.recountDelay);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** The working calendar of a row of bpmCalendars by its ID, or the default one: the row marked so, else the first. */
  calendar(id?: unknown): Promise<WorkingCalendar> {
    const key = id === undefined || id === null || id === '' ? 'default' : String(id);
    const cached = this.calendars.get(key);
    if (cached && Date.now() - cached.at < CALENDAR_TTL_MS) return cached.calendar;
    const calendar = this.load(key === 'default' ? null : key);
    this.calendars.set(key, { at: Date.now(), calendar });
    calendar.catch(() => this.calendars.delete(key));
    return calendar;
  }

  private async load(id: string | null) {
    const repository = this.db.getRepository(CALENDARS_COLLECTION);
    const row =
      (id && (await repository.findOne({ filterByTk: id }))) ||
      (await repository.findOne({ filter: { isDefault: true }, sort: ['id'] })) ||
      (await repository.findOne({ sort: ['id'] }));
    const holidays = await this.db.getRepository(HOLIDAYS_COLLECTION).find({
      filter: row ? { $or: [{ calendarId: null }, { calendarId: row.get('id') }] } : { calendarId: null },
      fields: ['date'],
    });
    return toWorkingCalendar(row, holidays.map((holiday: Row) => holiday.get('date')));
  }

  /**
   * The deadline of a step of a process that started at `startedAt`, when the process gives the step one
   * (bpmProcesses.deadlines); null otherwise, or when the calendar has no working time for it.
   */
  async deadline(process: Row | null, step: string | null | undefined, startedAt: Date | string | null | undefined) {
    const duration = process && step ? parseDuration(process.get('deadlines')?.[step]) : null;
    if (!duration || !startedAt) return null;
    return addWorkingTime(startedAt, duration, await this.calendar(process.get('calendarId')));
  }

  /** The default calendar, made on the first start: Saturday to Wednesday, 08:00 to 16:00 in Tehran. */
  async ensureDefault() {
    const repository = this.db.getRepository(CALENDARS_COLLECTION);
    if (await repository.count()) return;
    await repository.create({
      values: { title: await this.bpm.translate('Working calendar'), isDefault: true, ...DEFAULT_WEEK },
    });
  }
}

export default BpmDeadlines;
