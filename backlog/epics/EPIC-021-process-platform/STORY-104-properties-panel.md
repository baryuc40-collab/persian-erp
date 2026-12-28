---
id: STORY-104
epic: EPIC-021
title: پنل ویژگی‌های فارسی و آگاه از NocoBase
status: in-progress
model: sonnet
---

# STORY-104: پنل ویژگی‌های فارسی و آگاه از NocoBase

## روایت
به‌عنوان طراح فرایند بدون‌کد، می‌خواهم مسئول، فرم، گردش‌کار و مهلت هر مرحله را از فهرست‌های NocoBase انتخاب کنم، تا نام فنی نقش یا عبارت FEEL ننویسم.

## معیار پذیرش
- **Given** یک کار انسانی انتخاب‌شده **When** طراح پنل را باز کند **Then** می‌تواند این‌ها را انتخاب کند:
  - مسئول: نقش، کاربر، درخواست‌دهنده یا مسئول مرحله‌ی قبل
  - نوع واگذاری: گروهی و برداشتن، یا مستقیم
  - فرم NocoBase روی مجموعه‌ی فرایند
  - مهلت روی تقویم کاری و کار پس از مهلت
  - دکمه‌های تصمیم
- **Given** یک کار سرویس **When** طراح گردش‌کاری از نوع «کار سرویس BPMN» انتخاب کند **Then** نوع کار از آن گردش‌کار در مدل نوشته می‌شود.
- **Given** یک دروازه **When** طراح شرط مسیر را از فهرست تصمیم‌ها انتخاب کند (مثلاً «تأیید شد») **Then** عبارت FEEL درست (`=approved = true`) در مدل نوشته می‌شود.
- **Given** پنل **When** مدل ذخیره شود **Then** فایل BPMN استاندارد می‌ماند و در Camunda Modeler هم باز می‌شود. این افزونه‌ها در آن هستند:
  - `zeebe:userTask`
  - `zeebe:assignmentDefinition`
  - `zeebe:formDefinition` با `externalReference`
  - `zeebe:taskDefinition`
- **Given** نقشی که بعداً تغییر نام دهد یا حذف شود **When** «بررسی مدل» اجرا شود **Then** هشدار فارسی «نقش این مرحله دیگر نیست» دیده می‌شود.

## یادداشت فنی
- `PropertiesProvider` سفارشی یا element template برای Camunda 8، روی `bpmn-js-properties-panel`.
- فهرست‌ها از APIهای خود NocoBase: `roles:list`، فرم‌های مجموعه، و `workflows:list` با نوع «کار سرویس BPMN».
- نام فنی نقش همان `candidateGroups` است (قاعده‌ی [تصمیم ۰۰۰۷](../../../docs/decisions/0007-bpmn-engine.md)).
- نگاشت افزونه‌ها در بخش ۵ [تصمیم ۰۰۰۸](../../../docs/decisions/0008-camunda8-and-two-builders.md#۵-مدل-bpmn) آمده است.

## آزمون
- آزمون خودکار: آزمون کلاینت برای هر فهرست و خروجی XML؛ باز کردن خروجی با `zeebe-bpmn-moddle` و مقایسه؛ استقرار خروجی روی Camunda در e2e.
- بررسی دستی/تصویری: تصویر مرجع پنل در RTL.

## پیاده‌سازی
- مدل: [`client/designer/zeebe.ts`](../../../packages/plugins/@persian-erp/plugin-bpm/src/client/designer/zeebe.ts) انتخاب‌های پنل را روی شیءهای `bpmn-moddle` با `zeebe-bpmn-moddle` می‌نویسد و می‌خواند:
  - نقش: `zeebe:assignmentDefinition candidateGroups="<نام نقش>"` (گروهی و برداشتن).
  - کاربر: `assignee="<شناسه‌ی کاربر>"`؛ درخواست‌دهنده: `assignee="=requesterId"`؛ مسئول مرحله‌ی قبل: `assignee="=assignee_<شناسه‌ی مرحله>"` (مستقیم).
  - فرم: `zeebe:formDefinition externalReference="nocobase:<مجموعه>/<uid قالب فرم>"`.
  - مهلت، کار پس از مهلت و دکمه‌های تصمیم: `zeebe:property` با نام‌های `persian-erp:deadline`، `persian-erp:afterDeadline` و `persian-erp:decisions` (JSON). Camunda آن‌ها را نگه می‌دارد و کاری با آن‌ها ندارد.
  - کار سرویس: `zeebe:taskDefinition type="<موضوع گردش‌کار>" retries="3"`.
  - مسیر دروازه: `=approved = true` از تصمیم‌های کارهای انسانیِ پیش از دروازه.
  - `deadlinesOf` مهلت‌ها را برای `bpmProcesses.deadlines` (STORY-102) و `checkReferences` هشدارهای «بررسی مدل» را می‌دهد، از جمله «نقش این مرحله دیگر نیست».
- فهرست‌ها: [`client/designer/sources.ts`](../../../packages/plugins/@persian-erp/plugin-bpm/src/client/designer/sources.ts) از `roles:list`، `users:list`، `flowModelTemplates:list` (فرم‌های ویرایش و ساخت مجموعه که قالب شده‌اند) و `workflows:list` با رویداد `bpm-service-task`.
- پنل: [`client/designer/PropertiesPanel.tsx`](../../../packages/plugins/@persian-erp/plugin-bpm/src/client/designer/PropertiesPanel.tsx)، یک جزء antd که ویرایشگر STORY-103 (`BpmnEditor.tsx`) کنار بوم، بالای پنل bpmn-js، برای شکل انتخاب‌شده نشان می‌دهد. بی‌انتخاب، پنل فرایند است و «مجموعه‌ی فرایند» (`zeebe:property` با نام `persian-erp:collection` روی `bpmn:Process`) در آن انتخاب می‌شود؛ فرم‌های کارهای انسانی از همین مجموعه‌اند.
- «بررسی مدل»: هشدارهای `checkReferences` (نقش یا گردش‌کاری که دیگر نیست) کنار یافته‌های سرور (`bpmDesigns:validate`) در صفحه‌ی طراح می‌آیند. هشدارند و استقرار را نمی‌بندند.
- استقرار: مهلت‌های `persian-erp:deadline` مدل در `bpmProcesses.deadlines` نوشته می‌شوند (`server/designer.ts`). مدلی که هیچ مهلتی ندارد، مهلت‌هایی را که با API گذاشته شده‌اند دست نمی‌زند.
- سرور: شروع فرایند متغیر `requesterId` را می‌گذارد و انجام کار در کارتابل `assignee_<مرحله>` را ([`common/process-variables.ts`](../../../packages/plugins/@persian-erp/plugin-bpm/src/common/process-variables.ts)).

## پرسش‌های باز
- **برگرداندن (undo).** پنل مدل را مستقیم می‌نویسد و تغییرهایش در پشته‌ی برگرداندن bpmn-js نیستند. اگر لازم شد، همین تابع‌ها پشت `modeling.updateModdleProperties` می‌روند.
- **«کار پس از مهلت».** فعلاً دو گزینه دارد: «فرستادن هشدار دیرکرد» (قاعده‌ی `overdue` در STORY-099، پیش‌فرض) و «فقط نشان دادن دیرکرد». خواندن `persian-erp:afterDeadline` در پایش و گزینه‌ی «تشدید به نقش دیگر» کار بعدی است.
- **واگذاری گروهی به کاربر.** کاربر، درخواست‌دهنده و مسئول مرحله‌ی قبل فقط مستقیم واگذار می‌شوند، چون کارتابل امروز `candidateUsers` را نمی‌خواند.
- **فرم‌ها.** فهرست فرم‌ها قالب‌های فرم مجموعه (`flowModelTemplates`، پلاگین ui-templates) است. باز کردن همان فرم در کارتابل کار STORY-101 است.

## تعریف انجام‌شده
- [ ] کد و آزمون در یک PR
- [ ] PR به این استوری لینک دارد
- [ ] بازبینی شد و ادغام شد
