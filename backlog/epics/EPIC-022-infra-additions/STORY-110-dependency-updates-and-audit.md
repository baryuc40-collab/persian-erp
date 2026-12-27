---
id: STORY-110
epic: EPIC-022
title: به‌روزرسانی خودکار و بررسی امنیتی وابستگی‌ها
status: todo
model: sonnet   # پیکربندی GitHub با الگوی روشن
---

# STORY-110: به‌روزرسانی خودکار و بررسی امنیتی وابستگی‌ها

## روایت
به‌عنوان نگه‌دارنده‌ی پروژه، می‌خواهم به‌روزرسانی وابستگی‌ها با PR خودکار برسد و وابستگی آسیب‌پذیر یا رمز جاافتاده پیش از ادغام دیده شود، تا امنیت به یاد کسی وابسته نباشد.

## آنچه از قبل هست
- مخزن عمومی است. GitHub برای آن secret scanning و push protection را روشن دارد، پس رمزهای شناخته‌شده‌ی سرویس‌ها همین امروز در push رد می‌شوند. این بخش کار تازه نمی‌خواهد.
- Dependabot security updates خاموش است و فایل `.github/dependabot.yml` نیست.
- `nocobase-release-watch.yml` ([STORY-003](../EPIC-001-license-and-version/STORY-003-release-watch.md)) برای نسخه‌ی تازه‌ی NocoBase issue باز می‌کند و ابزار ارتقا ([STORY-061](../EPIC-014-distribution/STORY-061-upgrade-process.md)) نسخه‌ها را عوض می‌کند.
- Code scanning (CodeQL) پیکربندی نشده است.

## معیار پذیرش
- **Given** `.github/dependabot.yml` **When** هفته‌ای یک بار اجرا شود **Then** برای npm (ریشه و `packages/plugins/@persian-erp/*`)، GitHub Actions و ایمیج‌های Docker در Compose PR گروه‌بندی‌شده باز می‌کند.
- **Given** بسته‌های `@nocobase/*` و ایمیج `nocobase/nocobase` و `camunda/camunda` **When** Dependabot اجرا شود **Then** برایشان PR باز نمی‌کند، چون فقط با ابزار ارتقا و [تصمیم ۰۰۰۲](../../../docs/decisions/0002-version-policy.md) عوض می‌شوند.
- **Given** PR که وابستگی تازه با آسیب‌پذیری high یا critical بیاورد **When** CI اجرا شود **Then** کار «بررسی وابستگی‌ها» (`actions/dependency-review-action`) شکست می‌خورد.
- **Given** مخزن **When** کار هفتگی اجرا شود **Then** `yarn audit` (یا معادل) گزارشی در خلاصه‌ی کار می‌نویسد. آسیب‌پذیری‌های وابستگی‌های NocoBase فقط گزارش می‌شوند و CI را نمی‌شکنند.
- **Given** تنظیمات مخزن **When** این استوری تمام شود **Then** Dependabot alerts و security updates روشن‌اند. اگر روشن کردنشان دسترسی صاحب مخزن را می‌خواهد، گام آن در `docs/plan/03-owner-tasks.md` آمده است.
- **Given** کد پلاگین‌های `@persian-erp` **When** PR باز شود **Then** CodeQL default setup برای JavaScript و TypeScript آن را می‌سنجد.

## یادداشت فنی
- فایل‌ها: `.github/dependabot.yml`، `.github/workflows/ci.yml` (کار `dependency-review`)، یک workflow هفتگی `security-audit.yml`، `docs/dev/getting-started.md`.
- وابسته به [STORY-109](STORY-109-yarn-lock.md): بی lock، Dependabot برای npm PR معناداری نمی‌سازد.
- برچسب PRهای Dependabot: `dependencies`. پرسش ادغام خودکار آن‌ها را پایین ببینید.

## آزمون
- آزمون خودکار: PR آزمایشی که بسته‌ای با آسیب‌پذیری شناخته‌شده اضافه کند و کار بررسی را بشکند (ادغام نمی‌شود).
- بررسی دستی: فهرست PRهای Dependabot پس از اولین اجرا.

## سود و هزینه
- **سود: متوسط.** پروژه‌ی عمومی با چند پلاگین سرور؛ وابستگی‌های مستقیم ما کم‌اند و بیشتر وابستگی‌ها از NocoBase می‌آیند.
- **هزینه: کم.** فقط پیکربندی. هزینه‌ی ماندگار، بازبینی PRهای هفتگی است.
- **مدل پیشنهادی:** Sonnet، تلاش medium.

## پرسش‌های باز
- **ادغام خودکار PRهای Dependabot:** پیش‌فرض: فقط به‌روزرسانی patch وابستگی‌های dev و Actions، پس از سبز شدن CI.
- **رمزهای غیرسرویسی:** secret scanning فقط الگوهای شناخته‌شده را می‌گیرد. پیش‌فرض: gitleaks اضافه نمی‌شود، مگر صاحب پروژه بخواهد.

## تعریف انجام‌شده
- [ ] کد و آزمون در یک PR
- [ ] PR به این استوری لینک دارد
- [ ] بازبینی شد و ادغام شد
