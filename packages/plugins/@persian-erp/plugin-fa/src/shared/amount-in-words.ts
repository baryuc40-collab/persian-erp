// Amounts in Persian words, for financial documents (STORY-115):
//
//   amountInWords(1200000)            یک میلیون و دویست هزار ریال
//   amountInWords(1200000, 'toman')   یکصد و بیست هزار تومان
//   amountInWords(15, 'toman')        یک تومان و پنج ریال
//
// The style follows Iranian financial documents: «یکصد» rather than «صد», «یک هزار» rather than «هزار», and no scale
// past «میلیارد»: 10^12 is «یک هزار میلیارد». Numbers are read as digit strings, so a bigInt amount sent as a string
// is exact past Number.MAX_SAFE_INTEGER, and no BigInt (ES2020) is needed on the ES6 server build.

import type { CurrencyUnit } from './iranian-currency';
import { toLatinDigits } from './latin-digits';

const ONES = ['', 'یک', 'دو', 'سه', 'چهار', 'پنج', 'شش', 'هفت', 'هشت', 'نه'];
const TEENS = ['ده', 'یازده', 'دوازده', 'سیزده', 'چهارده', 'پانزده', 'شانزده', 'هفده', 'هجده', 'نوزده'];
const TENS = ['', '', 'بیست', 'سی', 'چهل', 'پنجاه', 'شصت', 'هفتاد', 'هشتاد', 'نود'];
const HUNDREDS = ['', 'یکصد', 'دویست', 'سیصد', 'چهارصد', 'پانصد', 'ششصد', 'هفتصد', 'هشتصد', 'نهصد'];
// The scale of each three-digit group below a billion; larger amounts are counted in billions.
const SCALES = ['', 'هزار', 'میلیون'];
const BILLION = 'میلیارد';
const AND = ' و ';

export const ZERO_WORD = 'صفر';
export const NEGATIVE_WORD = 'منفی';
export const UNIT_WORDS: Record<CurrencyUnit, string> = { rial: 'ریال', toman: 'تومان' };

/** 0..999 in words; '' for 0. */
function groupInWords(group: number): string {
  const parts: string[] = [];
  const hundreds = Math.floor(group / 100);
  const rest = group % 100;
  if (hundreds) parts.push(HUNDREDS[hundreds]);
  if (rest >= 10 && rest < 20) {
    parts.push(TEENS[rest - 10]);
  } else {
    if (rest >= 20) parts.push(TENS[Math.floor(rest / 10)]);
    if (rest % 10) parts.push(ONES[rest % 10]);
  }
  return parts.join(AND);
}

/** Splits a digit string into groups of three, least significant first. */
function toGroups(digits: string): number[] {
  const groups: number[] = [];
  for (let end = digits.length; end > 0; end -= 3) {
    groups.push(Number(digits.slice(Math.max(0, end - 3), end)));
  }
  return groups;
}

/** A positive whole number, as three-digit groups least significant first, in words; '' for 0. */
function groupsInWords(groups: number[]): string {
  const parts: string[] = [];
  if (groups.length > 3) {
    // Everything from 10^9 up is a count of billions: 10^12 is «یک هزار میلیارد», 10^15 «یک میلیون میلیارد».
    const billions = groupsInWords(groups.slice(3));
    if (billions) parts.push(`${billions} ${BILLION}`);
  }
  for (let i = Math.min(groups.length, 3) - 1; i >= 0; i--) {
    const words = groupInWords(groups[i]);
    if (words) parts.push(SCALES[i] ? `${words} ${SCALES[i]}` : words);
  }
  return parts.join(AND);
}

/** A whole number in Persian words: «صفر», «منفی دو هزار». Takes a number, or a digit string for large amounts. */
export function numberToWords(value: number | string): string {
  const parsed = parseWhole(value);
  if (!parsed) return '';
  const words = groupsInWords(toGroups(parsed.digits));
  if (!words) return ZERO_WORD;
  return parsed.negative ? `${NEGATIVE_WORD} ${words}` : words;
}

/** The sign and digits of a whole number, without leading zeros; null if it isn't one. */
function parseWhole(value: unknown): { negative: boolean; digits: string } | null {
  if (value === null || value === undefined || value === '') return null;
  let text: string;
  if (typeof value === 'number') {
    // Past MAX_SAFE_INTEGER a number has already lost digits; such amounts come as strings (bigInt).
    if (!Number.isSafeInteger(value)) return null;
    text = String(value);
  } else if (typeof value === 'string' || typeof value === 'bigint') {
    text = toLatinDigits(String(value)).trim().replace(/[,،٬\s]/g, '');
  } else {
    return null;
  }
  const match = /^([+-]?)(\d+)$/.exec(text);
  if (!match) return null;
  const digits = match[2].replace(/^0+(?=\d)/, '');
  return { negative: match[1] === '-' && digits !== '0', digits };
}

/**
 * A stored rial amount in words, in the given unit:
 * «یک میلیون ریال», «یکصد و بیست هزار تومان», and for a toman amount with rials left over «یک تومان و پنج ریال».
 * '' for an empty or invalid amount.
 */
export function amountInWords(rial: unknown, unit: CurrencyUnit = 'rial'): string {
  const parsed = parseWhole(rial);
  if (!parsed) return '';
  const sign = parsed.negative ? `${NEGATIVE_WORD} ` : '';
  if (unit !== 'toman') {
    const words = groupsInWords(toGroups(parsed.digits));
    return words ? `${sign}${words} ${UNIT_WORDS.rial}` : `${ZERO_WORD} ${UNIT_WORDS.rial}`;
  }
  const tomanDigits = parsed.digits.length > 1 ? parsed.digits.slice(0, -1) : '0';
  const rest = Number(parsed.digits.slice(-1));
  const tomans = groupsInWords(toGroups(tomanDigits));
  const parts: string[] = [];
  if (tomans) parts.push(`${tomans} ${UNIT_WORDS.toman}`);
  if (rest) parts.push(`${ONES[rest]} ${UNIT_WORDS.rial}`);
  if (!parts.length) return `${ZERO_WORD} ${UNIT_WORDS.toman}`;
  return sign + parts.join(AND);
}
