import { createMockServer, MockServer } from '@nocobase/test';
import fs from 'fs';
import path from 'path';
import { checkOfficialYear, FIXED_SOLAR_HOLIDAYS, jalaliOf, OFFICIAL_YEARS, OfficialYear } from '../official-holidays';
import PluginBpmServer from '../plugin';

// The official holidays of each year and their loading into the working calendar (STORY-119).

const HOLIDAYS_DIR = path.resolve(__dirname, '../holidays');
const DAY_MS = 24 * 60 * 60 * 1000;

// The Gregorian date of a Jalali date, by walking the days of the Gregorian year it falls in.
const gregorianOf = (jalali: string) => {
  const year = Number(jalali.slice(0, 4)) + 621;
  for (let time = Date.UTC(year, 0, 1); time < Date.UTC(year + 2, 0, 1); time += DAY_MS) {
    const date = new Date(time).toISOString().slice(0, 10);
    if (jalaliOf(date) === jalali) return date;
  }
  throw new Error(`No day ${jalali}`);
};
const pad = (n: number) => String(n).padStart(2, '0');

// A made-up year for the tests, with only the fixed solar holidays and one lunar one: not the official list.
const fixture = (year: number): OfficialYear => {
  const days = [...FIXED_SOLAR_HOLIDAYS.map(([m, d]) => ({ m, d, kind: 'solar' as const })), { m: 2, d: 26, kind: 'lunar' as const }];
  return {
    year,
    source: { title: 'Test calendar', url: 'https://example.org/calendar.pdf', checkedAt: '2026-12-28' },
    holidays: days
      .map(({ m, d, kind }) => {
        const jalali = `${year}-${pad(m)}-${pad(d)}`;
        return { date: gregorianOf(jalali), jalali, title: `Holiday ${m}/${d}`, kind };
      })
      .sort((a, b) => a.date.localeCompare(b.date)),
  };
};

describe('the files of official holidays', () => {
  const files = fs.existsSync(HOLIDAYS_DIR) ? fs.readdirSync(HOLIDAYS_DIR).filter((name) => name.endsWith('.json')) : [];

  it('loads every file of the folder', () => {
    expect(OFFICIAL_YEARS.map((file) => `${file.year}.json`).sort()).toEqual([...files].sort());
  });

  it.each(files.length ? files : ['(none)'])('%s is right and loaded by the plugin', (name) => {
    if (name === '(none)') return;
    const file = JSON.parse(fs.readFileSync(path.join(HOLIDAYS_DIR, name), 'utf8')) as OfficialYear;
    expect(name).toBe(`${file.year}.json`);
    expect(checkOfficialYear(file)).toEqual([]);
    expect(OFFICIAL_YEARS.find((loaded) => loaded.year === file.year)).toEqual(file);
  });

  it('accepts a right year, and a lunar occasion twice in one Jalali year on two days', () => {
    const year = fixture(1406);
    expect(checkOfficialYear(year)).toEqual([]);
    const again = { ...year.holidays[0], date: gregorianOf('1406-12-20'), jalali: '1406-12-20', kind: 'lunar' as const };
    again.title = year.holidays.find((h) => h.kind === 'lunar').title;
    const twice = [...year.holidays, again].sort((a, b) => a.date.localeCompare(b.date));
    expect(checkOfficialYear({ ...year, holidays: twice })).toEqual([]);
  });

  it('finds a wrong Jalali date, a day twice, a day of another year and a missing fixed holiday', () => {
    const year = fixture(1406);
    const [nowruz, ...rest] = year.holidays;
    expect(nowruz.jalali).toBe('1406-01-01');
    expect(nowruz.date).toBe('2027-03-21');
    expect(checkOfficialYear({ ...year, holidays: [{ ...nowruz, jalali: '1406-01-02' }, ...rest] })).toContain(
      '1406: 2027-03-21 is 1406-01-01, not 1406-01-02',
    );
    expect(checkOfficialYear({ ...year, holidays: [nowruz, nowruz, ...rest] })).toContain('1406: 2027-03-21 is there twice');
    const before = { date: '2027-03-20', jalali: '1405-12-29', title: 'Before', kind: 'solar' as const };
    expect(checkOfficialYear({ ...year, holidays: [before, ...year.holidays] })).toContain(
      '1406: 2027-03-20 is in the year 1405',
    );
    expect(checkOfficialYear({ ...year, holidays: rest })).toContain('1406: the solar holiday 1406-01-01 is missing');
    expect(checkOfficialYear({ ...year, source: { title: '', url: 'http://x', checkedAt: '' } })).toEqual([
      '1406: the source has no title',
      '1406: the source has no https link',
      '1406: the source has no date of review YYYY-MM-DD',
    ]);
  });
});

describe('bpm official holidays', () => {
  let app: MockServer;
  let bpm: PluginBpmServer;

  const root = async () => {
    const admin = await app.db.getRepository('users').findOne({ filter: { 'roles.name': 'root' } });
    return app.agent().login(admin, 'root');
  };
  const holidays = async () =>
    (await app.db.getRepository('bpmHolidays').find({ sort: ['date'] })).map((row) => ({
      date: String(row.get('date')).slice(0, 10),
      title: row.get('title'),
      calendarId: row.get('calendarId') ?? null,
    }));

  beforeEach(async () => {
    process.env.BPM_WORKER = 'off';
    app = await createMockServer({
      plugins: [
        'error-handler',
        'field-sort',
        'users',
        'auth',
        'acl',
        'data-source-main',
        'data-source-manager',
        'system-settings',
        'workflow',
        'workflow-manual',
        PluginBpmServer,
      ],
      acl: true,
    });
    bpm = app.pm.get(PluginBpmServer) as PluginBpmServer;
    bpm.deadlines.recountDelay = 0;
    bpm.officialHolidays.years = new Map([[1406, fixture(1406)]]);
  });

  afterEach(async () => {
    await app?.destroy();
  });

  it('says when there is no list for a year, and refuses to load it', async () => {
    const agent = await root();
    const res = await agent.get('/bpmHolidays:official?year=1407');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ year: 1407, available: false, holidays: [] });
    const load = await agent.post('/bpmHolidays:importOfficial').send({ year: 1407 });
    expect(load.status).toBe(400);
    expect(load.body.errors[0].message).toBe('The official holidays of 1407 are not ready yet');
    expect(await holidays()).toEqual([]);
  });

  it('shows the list, loads it once and leaves the holidays already entered as they are', async () => {
    const agent = await root();
    // The administrator's own holiday on Nowruz, and one of another calendar on 12 Farvardin.
    const own = await agent.resource('bpmHolidays').create({ values: { date: '2027-03-21', title: 'نوروز ما' } });
    expect(own.status).toBe(200);
    const factory = await agent.resource('bpmCalendars').create({ values: { title: 'کارخانه' } });
    await agent.resource('bpmHolidays').create({ values: { date: '2027-04-01', calendarId: factory.body.data.id } });

    const preview = await agent.get('/bpmHolidays:official?year=1406');
    expect(preview.status).toBe(200);
    const list = preview.body.data;
    expect(list).toMatchObject({ year: 1406, available: true, source: fixture(1406).source });
    expect(list.holidays).toHaveLength(11);
    expect(list.holidays[0]).toEqual({
      date: '2027-03-21',
      jalali: '1406-01-01',
      title: 'Holiday 1/1',
      kind: 'solar',
      entered: true,
    });
    // A holiday of one calendar only is not one of every calendar.
    expect(list.holidays.find((h) => h.date === '2027-04-01').entered).toBe(false);

    const load = await agent.post('/bpmHolidays:importOfficial').send({ year: 1406 });
    expect(load.status).toBe(200);
    expect(load.body.data).toEqual({ year: 1406, added: 10, skipped: 1 });
    const after = await holidays();
    expect(after.filter((h) => h.calendarId === null)).toHaveLength(11);
    expect(after.find((h) => h.date === '2027-03-21')).toEqual({ date: '2027-03-21', title: 'نوروز ما', calendarId: null });
    expect(after.filter((h) => h.date === '2027-04-01')).toHaveLength(2);

    // Again: nothing more.
    const again = await agent.post('/bpmHolidays:importOfficial').send({ year: 1406 });
    expect(again.body.data).toEqual({ year: 1406, added: 0, skipped: 11 });
    expect(await holidays()).toHaveLength(after.length);
    // The deadlines count the loaded days.
    expect((await bpm.deadlines.calendar()).holidays.has('2027-06-04')).toBe(true);
  });

  it('is behind the BPMN snippet', async () => {
    const user = await app.db.getRepository('users').create({ values: { nickname: 'کاربر', roles: ['member'] } });
    const agent = await app.agent().login(user, 'member');
    expect((await agent.get('/bpmHolidays:official?year=1406')).status).toBe(403);
    expect((await agent.post('/bpmHolidays:importOfficial').send({ year: 1406 })).status).toBe(403);
    expect(await holidays()).toEqual([]);
  });
});
