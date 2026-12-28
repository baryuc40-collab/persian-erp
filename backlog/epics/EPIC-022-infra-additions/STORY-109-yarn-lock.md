---
id: STORY-109
epic: EPIC-022
title: قفل نسخه‌ی وابستگی‌ها با yarn.lock
status: done
model: sonnet   # کار CI روشن و مکانیکی
---

# STORY-109: قفل نسخه‌ی وابستگی‌ها با yarn.lock

## روایت
به‌عنوان نگه‌دارنده‌ی پروژه، می‌خواهم هر نصب دقیقاً همان نسخه‌های وابستگی را بگیرد، تا CI فقط با تغییر خود ما بشکند و هر شکست قابل بازتولید باشد.

## آنچه از قبل هست
- `.github/workflows/ci.yml` پس از `yarn install` یک `yarn.lock` می‌سازد و آن را artifact `yarn-lock` می‌کند، ولی فایل در مخزن نیست.
- کلید cache کارها از قبل `hashFiles('yarn.lock')` را دارد، پس با آمدن فایل درست کار می‌کند.
- `resolutions` در `package.json` چند وابستگی را دستی قفل کرده است.
- نسخه‌ی NocoBase فقط در `NOCOBASE_VERSION` است و `yarn check:version` آن را با `package.json` می‌سنجد ([تصمیم ۰۰۰۲](../../../docs/decisions/0002-version-policy.md)).

## معیار پذیرش
- **Given** مخزن **When** شاخه‌ی اصلی خوانده شود **Then** `yarn.lock` در ریشه هست و از نصب سبز CI ساخته شده است.
- **Given** هر کار CI و `release.yml` **When** وابستگی‌ها نصب شوند **Then** با `yarn install --frozen-lockfile` نصب می‌شوند و lock ناهمخوان کار را می‌شکند.
- **Given** PR که `package.json` یک پلاگین را عوض کند ولی `yarn.lock` را نه **When** CI اجرا شود **Then** با پیامی روشن شکست می‌خورد که می‌گوید lock را به‌روز کنید.
- **Given** `yarn upgrade:nocobase 2.2.x` ([STORY-061](../EPIC-014-distribution/STORY-061-upgrade-process.md)) **When** اجرا شود **Then** `yarn.lock` را هم به‌روز می‌کند و `docs/dev/upgrade.md` این را می‌گوید.
- **Given** `release.yml` **When** ایمیج و فایل پلاگین ساخته شوند **Then** نصب پیش از `docker/build.sh` با `--frozen-lockfile` است، پس وابستگی‌هایی که build در پلاگین‌ها می‌بندد از همان lock می‌آیند.

## یادداشت فنی
- فایل‌ها: `yarn.lock`، `.github/workflows/ci.yml`، `.github/workflows/release.yml`، `tools/upgrade-nocobase/` و آزمونش، `docs/dev/getting-started.md`، `docs/dev/upgrade.md`.
- مخزن با Yarn 1 نصب می‌شود (`--ignore-engines` و `--network-timeout`)، پس `--frozen-lockfile` همان رفتار بالا را دارد.
- گام artifact `yarn-lock` در CI دیگر لازم نیست و حذف می‌شود.
- `--ignore-engines` و `--network-timeout` می‌مانند.
- اگر lock تازه آزمونی را شکست، همان PR آن را با `resolutions` یا اصلاح کد رفع می‌کند، نه با برداشتن lock.

## آزمون
- آزمون خودکار: CI کامل روی PR با lock؛ یک کامیت آزمایشی که lock را خراب کند و CI را بشکند (پیش از ادغام برگردانده می‌شود).
- بررسی دستی: `yarn install --frozen-lockfile` روی نسخه‌ی تازه‌ی مخزن.

## سود و هزینه
- **سود: زیاد.** شکست‌های تصادفی CI از بین می‌روند و پایه‌ی STORY-110 است.
- **هزینه: کم.** یک PR کوچک بدون کد اجرایی. هزینه‌ی ماندگار: هر تغییر وابستگی باید lock را هم به‌روز کند.
- **مدل پیشنهادی:** Sonnet، تلاش low یا medium.

## پرسش‌های باز
- هیچ.

## تعریف انجام‌شده
- [x] کد و آزمون در یک PR
- [x] PR به این استوری لینک دارد
- [ ] بازبینی شد و ادغام شد
