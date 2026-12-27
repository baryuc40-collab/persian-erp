import { formatDay, fromJalali, jalaliYearRange, toJalali } from '../jalali';

// The Jalali years and dates of Settings > BPMN engine > Working calendar (STORY-102).

const DAY_MS = 24 * 60 * 60 * 1000;
const dateOf = (time: number) => new Date(time).toISOString().slice(0, 10);

describe('jalali dates', () => {
  it('turns Gregorian dates into Jalali ones and back', () => {
    // Nowruz 1405 is 21 March 2026; 1403 was a leap year with a 30th of Esfand, 1404 is not.
    expect(toJalali('2026-03-21')).toEqual({ year: 1405, month: 1, day: 1 });
    expect(toJalali('2026-03-20')).toEqual({ year: 1404, month: 12, day: 29 });
    expect(toJalali('2026-12-19')).toEqual({ year: 1405, month: 9, day: 28 });
    expect(fromJalali(1405, 9, 28)).toBe('2026-12-19');
    expect(fromJalali(1403, 12, 30)).toBe('2025-03-20');
    expect(fromJalali(1404, 12, 30)).toBeNull();
    expect(fromJalali(1405, 7, 31)).toBeNull();
    expect(fromJalali(1405, 13, 1)).toBeNull();
    expect(fromJalali(1405, 0, 1)).toBeNull();
    expect(jalaliYearRange(1405)).toEqual(['2026-03-21', '2027-03-21']);
  });

  it('finds the Nowruz of each year, with the 29th or 30th of Esfand the day before', () => {
    for (let year = 1330; year <= 1480; year++) {
      const nowruz = fromJalali(year, 1, 1) as string;
      expect(toJalali(nowruz)).toEqual({ year, month: 1, day: 1 });
      const eve = toJalali(Date.parse(nowruz) - DAY_MS);
      expect([eve.year, eve.month]).toEqual([year - 1, 12]);
      expect(fromJalali(year - 1, 12, eve.day)).toBe(dateOf(Date.parse(nowruz) - DAY_MS));
      expect(fromJalali(year - 1, 12, eve.day + 1)).toBeNull();
    }
  });

  it('comes back to the same day for each day of a leap year and of a common one', () => {
    for (const year of [1403, 1404]) {
      const [from, to] = jalaliYearRange(year);
      for (let time = Date.parse(from); time < Date.parse(to); time += DAY_MS) {
        const { year: y, month, day } = toJalali(dateOf(time));
        expect(y).toBe(year);
        expect(fromJalali(y, month, day)).toBe(dateOf(time));
      }
    }
  });

  it('writes a day with its weekday, on the Jalali calendar in Persian', () => {
    const persian = formatDay('2026-12-19', 'fa-IR');
    for (const part of ['شنبه', '۲۸', 'آذر', '۱۴۰۵']) expect(persian).toContain(part);
    expect(formatDay('2026-12-19', 'en-US')).toBe('Saturday, December 19, 2026');
  });
});
