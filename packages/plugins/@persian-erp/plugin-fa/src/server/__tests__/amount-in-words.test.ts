import { Handlebars } from '@nocobase/utils';
import { amountInWords, numberToWords } from '../../shared/amount-in-words';
import { registerAmountInWordsHelper } from '../amount-handlebars';

// Checked once against numberToWords of @persian-tools/persian-tools 5. The differences are on purpose, in the style
// of financial documents: «یکصد» for «صد», «نهصد» for «نه صد», and «هزار میلیارد» for «تریلیون».
const NUMBERS: [number | string, string][] = [
  [0, 'صفر'],
  [1, 'یک'],
  [9, 'نه'],
  [10, 'ده'],
  [11, 'یازده'],
  [16, 'شانزده'],
  [18, 'هجده'],
  [19, 'نوزده'],
  [20, 'بیست'],
  [21, 'بیست و یک'],
  [99, 'نود و نه'],
  [100, 'یکصد'],
  [101, 'یکصد و یک'],
  [110, 'یکصد و ده'],
  [120, 'یکصد و بیست'],
  [200, 'دویست'],
  [300, 'سیصد'],
  [405, 'چهارصد و پنج'],
  [999, 'نهصد و نود و نه'],
  [1000, 'یک هزار'],
  [1001, 'یک هزار و یک'],
  [1100, 'یک هزار و یکصد'],
  [12345, 'دوازده هزار و سیصد و چهل و پنج'],
  [100000, 'یکصد هزار'],
  [999999, 'نهصد و نود و نه هزار و نهصد و نود و نه'],
  [1000000, 'یک میلیون'],
  [1000001, 'یک میلیون و یک'],
  [1200000, 'یک میلیون و دویست هزار'],
  [10000000, 'ده میلیون'],
  [123456789, 'یکصد و بیست و سه میلیون و چهارصد و پنجاه و شش هزار و هفتصد و هشتاد و نه'],
  [1000000000, 'یک میلیارد'],
  [1000000001, 'یک میلیارد و یک'],
  [2500000000, 'دو میلیارد و پانصد میلیون'],
  [1000000000000, 'یک هزار میلیارد'],
  [
    1234567890123,
    'یک هزار و دویست و سی و چهار میلیارد و پانصد و شصت و هفت میلیون و هشتصد و نود هزار و یکصد و بیست و سه',
  ],
  [1000000000000000, 'یک میلیون میلیارد'],
  [
    Number.MAX_SAFE_INTEGER,
    'نه میلیون و هفت هزار و یکصد و نود و نه میلیارد و دویست و پنجاه و چهار میلیون و هفتصد و چهل هزار و نهصد و نود و یک',
  ],
  // Past MAX_SAFE_INTEGER, as the string a bigInt field gives.
  [
    '9007199254740993',
    'نه میلیون و هفت هزار و یکصد و نود و نه میلیارد و دویست و پنجاه و چهار میلیون و هفتصد و چهل هزار و نهصد و نود و سه',
  ],
  ['۱۲۰۰', 'یک هزار و دویست'],
  ['-42', 'منفی چهل و دو'],
];

describe('amounts in words', () => {
  it.each(NUMBERS)('%s', (value, words) => {
    expect(numberToWords(value)).toBe(words);
  });

  it('names the unit', () => {
    expect(amountInWords(0)).toBe('صفر ریال');
    expect(amountInWords(1000000)).toBe('یک میلیون ریال');
    expect(amountInWords(1200000, 'toman')).toBe('یکصد و بیست هزار تومان');
    expect(amountInWords(1000000000000)).toBe('یک هزار میلیارد ریال');
    expect(amountInWords('1200000', 'rial')).toBe('یک میلیون و دویست هزار ریال');
    expect(amountInWords(0, 'toman')).toBe('صفر تومان');
  });

  it('says negative amounts', () => {
    expect(amountInWords(-5000)).toBe('منفی پنج هزار ریال');
    expect(amountInWords(-150, 'toman')).toBe('منفی پانزده تومان');
    expect(amountInWords('-0')).toBe('صفر ریال');
  });

  it('keeps rials left over from tomans', () => {
    expect(amountInWords(15, 'toman')).toBe('یک تومان و پنج ریال');
    expect(amountInWords(5, 'toman')).toBe('پنج ریال');
    expect(amountInWords(125005, 'toman')).toBe('دوازده هزار و پانصد تومان و پنج ریال');
  });

  it('gives nothing for empty or invalid amounts', () => {
    expect(amountInWords(null)).toBe('');
    expect(amountInWords(undefined)).toBe('');
    expect(amountInWords('')).toBe('');
    expect(amountInWords('abc')).toBe('');
    expect(amountInWords(12.5)).toBe('');
    expect(amountInWords(Number.MAX_SAFE_INTEGER + 2)).toBe('');
  });
});

describe('{{amountInWords}} in message templates', () => {
  beforeAll(() => {
    registerAmountInWordsHelper();
  });

  const render = (template: string, data: any) => Handlebars.compile(template)(data);
  const data = { $context: { data: { total: '1200000' } } };

  it('writes the amount in rials or tomans', () => {
    expect(render('{{amountInWords $context.data.total}}', data)).toBe('یک میلیون و دویست هزار ریال');
    expect(render('{{amountInWords $context.data.total "toman"}}', data)).toBe('یکصد و بیست هزار تومان');
  });

  it('leaves an empty amount empty', () => {
    expect(render('[{{amountInWords $context.data.missing "toman"}}]', data)).toBe('[]');
  });
});
