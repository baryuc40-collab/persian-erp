// Jalali dates for the pages of this plugin, with the Persian calendar of Intl: no library, and the same calendar the
// pages show dates in. The database keeps Gregorian dates (YYYY-MM-DD); the pages show and take Jalali ones.

const DAY_MS = 24 * 60 * 60 * 1000;
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

const persian = new Intl.DateTimeFormat('en-US-u-ca-persian', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

/** The Jalali year, month and day of a Gregorian date YYYY-MM-DD, or of the UTC date of an instant. */
export function toJalali(date: string | number | Date) {
  const parts: Record<string, string> = {};
  for (const part of persian.formatToParts(new Date(date))) parts[part.type] = part.value;
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day) };
}

/** The Gregorian date YYYY-MM-DD of a Jalali date; null when the Jalali calendar has no such day. */
export function fromJalali(year: number, month: number, day: number): string | null {
  if (![year, month, day].every(Number.isInteger) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Farvardin 1 falls on the 20th, 21st or 22nd of March of the Gregorian year 621 after.
  for (const march of [21, 20, 22]) {
    const nowruz = Date.UTC(year + 621, 2, march);
    const first = toJalali(nowruz);
    if (first.year !== year || first.month !== 1 || first.day !== 1) continue;
    const before = month <= 6 ? (month - 1) * 31 : 186 + (month - 7) * 30;
    const date = new Date(nowruz + (before + day - 1) * DAY_MS);
    const check = toJalali(date);
    return check.year === year && check.month === month && check.day === day ? date.toISOString().slice(0, 10) : null;
  }
  return null;
}

/**
 * A Jalali date typed as 1405/01/01, also with - or . and Persian digits, as a Gregorian date; null otherwise, also for
 * a year outside 1300 to 1599, such as a Gregorian date typed by mistake.
 */
export function parseJalaliDate(text: string): string | null {
  const latin = text.trim().replace(/[۰-۹٠-٩]/g, (digit) => {
    const persianDigit = PERSIAN_DIGITS.indexOf(digit);
    return String(persianDigit >= 0 ? persianDigit : ARABIC_DIGITS.indexOf(digit));
  });
  const match = /^(1[3-5]\d{2})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(latin);
  return match ? fromJalali(Number(match[1]), Number(match[2]), Number(match[3])) : null;
}

/** The Gregorian dates of the first day of a Jalali year and of the year after it. */
export function jalaliYearRange(year: number): [string, string] {
  return [fromJalali(year, 1, 1) as string, fromJalali(year + 1, 1, 1) as string];
}

/** A date YYYY-MM-DD with its weekday in the user's language; in Persian, on the Jalali calendar. */
export function formatDay(date: string, language: string) {
  const locale = language === 'fa-IR' ? 'fa-IR-u-ca-persian' : language;
  return new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(new Date(date));
}
