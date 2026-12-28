# بک‌لاگ

اولویت از بالا به پایین. اپیک‌ها فعلاً پیش‌نویس‌اند تا صاحب پروژه تأیید کند. اپیک‌های فاز ۰ تا ۲ و EPIC-010 تا EPIC-022 با استوری‌هایشان نوشته شده‌اند (STORY-001 تا STORY-120، بی STORY-117 که حذف شد)؛ بقیه را عامل اپیک‌نویس با قالب [epic.md](templates/epic.md) می‌سازد.

ترتیب پیشنهادی اجرای فاز ۰: STORY-011 (بازبینی واژه‌نامه، کار شما) هم‌زمان با STORY-001 و STORY-002، سپس STORY-004 تا STORY-008، سپس STORY-010، STORY-012 و STORY-003.

| شناسه | عنوان | فاز | وضعیت |
| --- | --- | --- | --- |
| [EPIC-001](epics/EPIC-001-license-and-version/epic.md) | تصمیم مجوز و قفل نسخه‌ی NocoBase v2.2.22 | 0 | done |
| [EPIC-002](epics/EPIC-002-dev-environment/epic.md) | محیط توسعه (Docker Compose، PostgreSQL، CI) | 0 | done |
| [EPIC-003](epics/EPIC-003-glossary/epic.md) | واژه‌نامه و راهنمای سبک فارسی | 0 | in-progress |
| [EPIC-004](epics/EPIC-004-i18n-infrastructure/epic.md) | زیرساخت ترجمه: بارگذاری، گزارش و خط لوله | 1 | done |
| [EPIC-005](epics/EPIC-005-core-translation/epic.md) | ترجمه‌ی هسته‌ی کلاینت (legacy و modern) | 1 | in-progress |
| [EPIC-006](epics/EPIC-006-data-blocks-translation/epic.md) | ترجمه‌ی پلاگین‌های داده، فیلد، بلوک و اکشن | 1 | done |
| [EPIC-007](epics/EPIC-007-workflow-rest-upstream/epic.md) | ترجمه‌ی گردش‌کار و بقیه‌ی پلاگین‌ها و ارسال به NocoBase | 1 | in-progress |
| [EPIC-008](epics/EPIC-008-rtl-and-font/epic.md) | پلاگین plugin-fa: جهت RTL و فونت Vazirmatn | 2 | done |
| [EPIC-009](epics/EPIC-009-core-rtl-fixes/epic.md) | اصلاح استایل‌های هسته برای RTL + آزمون تصویری | 2 | in-progress |
| [EPIC-010](epics/EPIC-010-jalali-calendar/epic.md) | تقویم جلالی در ورود و نمایش تاریخ | 3 | done |
| [EPIC-011](epics/EPIC-011-jalali-everywhere/epic.md) | جلالی در فیلترها، خروجی اکسل، نمودار، تقویم، گانت و گردش‌کار | 3 | in-progress |
| [EPIC-012](epics/EPIC-012-persian-digits-and-text/epic.md) | ارقام فارسی، یکسان‌سازی ی و ک، و پول ریال و تومان | 3 | done |
| [EPIC-013](epics/EPIC-013-iranian-fields/epic.md) | فیلدهای ایرانی (کد ملی، شبا، کد پستی، تلفن همراه، تقسیمات کشوری) | 3 | done |
| [EPIC-014](epics/EPIC-014-distribution/epic.md) | ایمیج Docker فارسی، راهنمای نصب و فرایند ارتقا | 4 | in-progress |
| [EPIC-015](epics/EPIC-015-erp-modules/epic.md) | قالب ماژول ERP: خروجی و ورودی ماژول و استاندارد کیفیت | 5 | in-progress |
| [EPIC-016](epics/EPIC-016-bpmn-engine/epic.md) | اتصال موتور BPMN (اثبات مفهوم) | 6 | in-progress |
| [EPIC-017](epics/EPIC-017-module-catalog/epic.md) | کاتالوگ ماژول‌ها، راهنمای ساخت و بازبینی ماژول کاربران | 5 | in-progress |
| [EPIC-018](epics/EPIC-018-module-upgrade/epic.md) | ارتقا و حذف ماژول نصب‌شده | 5 | in-progress |
| [EPIC-019](epics/EPIC-019-inventory-module/epic.md) | ماژول مرجع انبار | 5 | in-progress |
| [EPIC-020](epics/EPIC-020-purchasing-module/epic.md) | ماژول مرجع سفارش خرید | 5 | in-progress |
| [EPIC-021](epics/EPIC-021-process-platform/epic.md) | سکوی فرایند: طراحی، مدیریت و پایش فرایند در NocoBase | 6 | in-progress |
| [EPIC-022](epics/EPIC-022-infra-additions/epic.md) | افزودنی‌های زیرساخت: وابستگی‌ها، پشتیبان، آزمون ارتقا، سند ایرانی، پیامک و پایش | 4 | approved |
