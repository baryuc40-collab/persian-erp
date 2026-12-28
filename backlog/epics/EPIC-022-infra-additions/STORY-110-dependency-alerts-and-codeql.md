---
id: STORY-110
epic: EPIC-022
title: هشدار امنیتی وابستگی‌ها، بررسی وابستگی در PR و CodeQL
status: done
model: sonnet   # پیکربندی GitHub با الگوی روشن
---

# STORY-110: هشدار امنیتی وابستگی‌ها، بررسی وابستگی در PR و CodeQL

## روایت
به‌عنوان نگه‌دارنده‌ی پروژه، می‌خواهم وابستگی آسیب‌پذیر و کد ناامن پیش از ادغام دیده شود، بی‌آنکه هر هفته چند PR به‌روزرسانی برای بازبینی و ادغام برسد.

## آنچه از قبل هست
- مخزن عمومی است. GitHub برای آن secret scanning و push protection را روشن دارد، پس رمزهای شناخته‌شده‌ی سرویس‌ها همین امروز در push رد می‌شوند. این بخش کار تازه نمی‌خواهد.
- Dependabot security updates خاموش است و فایل `.github/dependabot.yml` نیست. Code scanning (CodeQL) پیکربندی نشده است.
- بیشتر وابستگی‌ها از بسته‌های `@nocobase/*` می‌آیند. نسخه‌ی آن‌ها فقط با `nocobase-release-watch.yml` ([STORY-003](../EPIC-001-license-and-version/STORY-003-release-watch.md)) و ابزار ارتقا ([STORY-061](../EPIC-014-distribution/STORY-061-upgrade-process.md)) عوض می‌شود ([تصمیم ۰۰۰۲](../../../docs/decisions/0002-version-policy.md)). ایمیج انتشار هم بر پایه‌ی ایمیج رسمی همان نسخه است.

برای همین، PRهای هفتگی به‌روزرسانی npm در این مخزن سود کمی دارند و هر کدام CI کامل و تأیید ادغام صاحب پروژه را می‌خواهند. این استوری فقط هشدار و بررسی را روشن می‌کند و به‌روزرسانی را به GitHub Actions محدود می‌کند.

## معیار پذیرش
- **Given** تنظیمات مخزن **When** این استوری تمام شود **Then** Dependabot alerts روشن است و آسیب‌پذیری‌های `yarn.lock` ([STORY-109](STORY-109-yarn-lock.md)) در تب Security دیده می‌شوند. Dependabot security updates خاموش می‌ماند، چون PRهای خودکارش وابستگی‌های درونی NocoBase را جابه‌جا می‌کنند. هر هشدار با ارتقای NocoBase یا یک `resolutions` دستی رفع می‌شود.
- **Given** `.github/dependabot.yml` **When** ماهی یک بار اجرا شود **Then** فقط برای GitHub Actions یک PR گروه‌بندی‌شده باز می‌کند. npm و ایمیج‌های Docker در آن نیستند.
- **Given** PR که وابستگی تازه با آسیب‌پذیری high یا critical بیاورد **When** CI اجرا شود **Then** کار «بررسی وابستگی‌ها» (`actions/dependency-review-action`) شکست می‌خورد.
- **Given** کد پلاگین‌های `@persian-erp` **When** PR باز شود یا هفته‌ای یک بار **Then** CodeQL default setup برای JavaScript و TypeScript آن را می‌سنجد. ورود فایل ماژول کاربران (`erpModules:import`) و API موتور فرایند ورودی بیرونی دارند و بیشترین سود را می‌برند.
- **Given** راهنمای توسعه **When** خوانده شود **Then** می‌گوید هشدار امنیتی را کجا ببینید و با آن چه کنید.

## یادداشت فنی
- فایل‌ها: `.github/dependabot.yml`، `.github/workflows/ci.yml` (کار `dependency-review`)، `docs/dev/getting-started.md`.
- روشن کردن Dependabot alerts و CodeQL default setup دسترسی مدیر مخزن می‌خواهد. اگر توکن عامل آن را ندارد، صاحب پروژه این دو را در Settings ← Code security روشن می‌کند و گامش در `docs/plan/03-owner-tasks.md` می‌آید.
- وابسته به [STORY-109](STORY-109-yarn-lock.md): بی lock، هشدارها و بررسی وابستگی نسخه‌ی واقعی را نمی‌بینند.

## پیاده‌سازی
- CodeQL به‌جای default setup با گردش‌کار `.github/workflows/codeql.yml` (advanced setup) اجرا می‌شود، چون توکن عامل اجازه‌ی تنظیمات Code security را ندارد و این راه کار صاحب پروژه را کم می‌کند. همان زبان‌ها (JavaScript/TypeScript و Actions) و مجموعه‌ی پرسش default را دارد، روی PR، main و هر شنبه.
- روشن کردن Dependency graph و Dependabot alerts همچنان با صاحب پروژه است: بند ۹ [`docs/plan/03-owner-tasks.md`](../../../docs/plan/03-owner-tasks.md). تا Dependency graph خاموش است، کار «Dependency review» با هشدار می‌گذرد تا همه‌ی PRها را نبندد؛ پس از روشن شدن خودکار سختگیر می‌شود.

## آزمون
- آزمون خودکار: PR آزمایشی که بسته‌ای با آسیب‌پذیری شناخته‌شده اضافه کند و کار بررسی را بشکند (ادغام نمی‌شود).
- بررسی دستی: تب Security پس از روشن شدن هشدارها و اولین اجرای CodeQL.

## سود و هزینه
- **سود: متوسط.** آسیب‌پذیری تازه و کد ناامن پیش از ادغام دیده می‌شوند. سود به‌روزرسانی خودکار npm در این مخزن کم است، پس کنار گذاشته شد.
- **هزینه: کم.** فقط پیکربندی؛ هزینه‌ی ماندگار یک PR در ماه برای Actions.
- **مدل پیشنهادی:** Sonnet، تلاش medium.

## پرسش‌های باز
- **رمزهای غیرسرویسی:** secret scanning فقط الگوهای شناخته‌شده را می‌گیرد. پیش‌فرض: gitleaks اضافه نمی‌شود.

## تعریف انجام‌شده
- [x] کد و آزمون در یک PR
- [x] PR به این استوری لینک دارد
- [ ] بازبینی شد و ادغام شد
