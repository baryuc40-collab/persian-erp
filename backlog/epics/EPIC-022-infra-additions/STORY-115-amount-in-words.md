---
id: STORY-115
epic: EPIC-022
title: مبلغ به حروف
status: done
model: sonnet   # تابع خالص با آزمون جدولی
---

# STORY-115: مبلغ به حروف

## روایت
به‌عنوان کاربر ERP، می‌خواهم مبلغ هر سند به حروف هم دیده و چاپ شود («یک میلیون و دویست هزار ریال»)، تا سند مالی مثل نمونه‌ی کاغذی معتبر باشد.

## آنچه از قبل هست
- فیلد «مبلغ» plugin-fa با واحد ریال یا تومان، ذخیره به ریال ([STORY-054](../EPIC-012-persian-digits-and-text/STORY-054-currency-field.md)، [`shared/iranian-currency.ts`](../../../packages/plugins/@persian-erp/plugin-fa/src/shared/iranian-currency.ts)).
- [EPIC-012](../EPIC-012-persian-digits-and-text/epic.md) تبدیل به حروف را بیرون گذاشته است.
- helper جلالی Handlebars برای متن اعلان‌ها ([`jalali-handlebars.ts`](../../../packages/plugins/@persian-erp/plugin-fa/src/server/jalali-handlebars.ts)) الگوی افزودن helper است.
- کتابخانه‌ی `@persian-tools/persian-tools` (MIT) تابع `numberToWords` دارد، ولی ده‌ها ابزار دیگر را هم با خود می‌آورد و واحد ریال و تومان ندارد. پیش‌فرض: تابع کوچک خودمان، بی وابستگی تازه؛ آزمون جدولی آن با خروجی همان کتابخانه مقایسه می‌شود.

## معیار پذیرش
- **Given** تابع مشترک `amountInWords(rial, unit)` **When** این مقدارها داده شوند **Then** خروجی‌ها این‌اند:
  - `0` → «صفر ریال»
  - `1000000` → «یک میلیون ریال»
  - `1200000` با تومان → «یکصد و بیست هزار تومان»
  - `1000000000000` → «یک هزار میلیارد ریال»
  - منفی → «منفی ...»
  - کسر تومان (`15` ریال با تومان) → «یک تومان و پنج ریال» (پرسش باز را ببینید)
- **Given** فیلد مبلغ **When** طراح در تنظیمات نمایش «به حروف» را روشن کند **Then** زیر مبلغ (یا در فیلد جدا) متن به حروف می‌آید.
- **Given** متن اعلان یا ایمیل **When** `{{amountInWords $context.data.total "toman"}}` نوشته شود **Then** مبلغ به حروف چاپ می‌شود.
- **Given** واژه‌ها **When** با [راهنمای سبک](../../../docs/style-guide-fa.md) سنجیده شوند **Then** «یکصد»، «دویست»، «سیصد» و فاصله‌ی «و» یکدست‌اند و `yarn check:glossary` سبز است.

## یادداشت فنی
- فایل‌ها: `plugin-fa/src/shared/amount-in-words.ts`، `plugin-fa/src/server/jalali-handlebars.ts` (یا فایل helper تازه)، تنظیم نمایش فیلد مبلغ در `plugin-fa/src/client/currency/`.
- مقدار ریال تا `Number.MAX_SAFE_INTEGER`؛ ورودی رشته (bigint) هم پذیرفته شود.

## آزمون
- آزمون خودکار: آزمون جدولی دست‌کم ۳۰ عدد از ۰ تا ۱۰^۱۵، و آزمون helper.
- بررسی دستی: فیلد مبلغ در فرم سفارش خرید.

## سود و هزینه
- **سود: متوسط.** پیش‌نیاز چاپ سند مالی (STORY-116).
- **هزینه: کم.** یک تابع خالص با آزمون.
- **مدل پیشنهادی:** Sonnet، تلاش medium.

## آنچه ساخته شد
- **تابع مشترک** [`shared/amount-in-words.ts`](../../../packages/plugins/@persian-erp/plugin-fa/src/shared/amount-in-words.ts): `amountInWords(rial, unit)` و `numberToWords(value)`. عدد را رشته‌ی رقم می‌خواند، پس رشته‌ی bigInt بالاتر از `Number.MAX_SAFE_INTEGER` هم دقیق است، و رقم فارسی و جداکننده‌ی هزارگان را می‌پذیرد. ورودی خالی، اعشاری یا نامعتبر متن خالی می‌دهد.
- **helper Handlebars** [`server/amount-handlebars.ts`](../../../packages/plugins/@persian-erp/plugin-fa/src/server/amount-handlebars.ts): `{{amountInWords $context.data.total}}` به ریال و `{{amountInWords $context.data.total "toman"}}` به تومان.
- **فیلد مبلغ:** در تنظیمات فیلد، زیر «واحد نمایش»، گزینه‌ی «مبلغ به حروف» آمده است. اگر روشن باشد، در جدول و جزئیات (صفحه‌های قدیمی و مدرن) زیر مبلغ، متن به حروف می‌آید. متن به حروف در هر زبان رابط فارسی است، چون همان چیزی است که سند فارسی چاپ می‌کند.
- **آزمون:** ۴۰ عدد جدولی از ۰ تا بیش از `Number.MAX_SAFE_INTEGER`، واحدها، منفی، کسر تومان، ورودی نامعتبر، helper، و نمایش در کلاینت. جدول یک بار با `numberToWords` کتابخانه‌ی `@persian-tools/persian-tools` سنجیده شد؛ تفاوت‌ها عمدی‌اند: «یکصد» به‌جای «صد»، «نهصد» به‌جای «نه صد» و «یک هزار میلیارد» به‌جای «یک تریلیون».

## پرسش‌های باز
- **کسر تومان:** «یک تومان و پنج ریال»؛ فقط کسر: «پنج ریال».
- **«یکصد» یا «صد»:** «یکصد»، رایج در اسناد مالی. «هزار» هم «یک هزار» است.
- **۱۰^۱۲:** «یک هزار میلیارد»، نه «یک تریلیون». مقیاس بالاتر از «میلیارد» نیست: ۱۰^۱۵ «یک میلیون میلیارد» است.

## تعریف انجام‌شده
- [x] کد و آزمون در یک PR ([#160](https://github.com/baryuc40-collab/persian-erp/pull/160))
- [x] PR به این استوری لینک دارد
- [x] بازبینی شد و ادغام شد
