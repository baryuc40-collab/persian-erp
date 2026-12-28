---
id: STORY-101
epic: EPIC-021
title: کارتابل یکپارچه در مرکز کار NocoBase
status: done
model: sonnet
---

# STORY-101: کارتابل یکپارچه در مرکز کار NocoBase

## روایت
به‌عنوان کاربر، می‌خواهم کارهای گردش‌کار NocoBase و کارهای Camunda را در یک کارتابل ببینم، کار گروهی را بردارم، مهلت هر کار را ببینم و رکورد را در فرم همان کار ویرایش کنم، تا کارها را به‌موقع و بدون رفتن به صفحه‌ی دیگر تمام کنم.

## معیار پذیرش
- **Given** کاربری با یک کار نود «کار انسانی» NocoBase و یک کار Camunda **When** مرکز کار NocoBase را باز کند **Then** هر دو کار را با برچسب فرایند می‌بیند و شمارنده‌ی منوی کارها هر دو را می‌شمارد.
- **Given** کار گروهی Camunda **When** یکی از اعضا «برداشتن کار» را بزند **Then** کار به او سپرده می‌شود و برای بقیه «برداشته‌شده به دست …» نشان داده می‌شود. او می‌تواند کار را پس بدهد.
- **Given** کارهای با مهلت **When** کارتابل باز شود **Then** هر کار برچسب سبز (به‌موقع)، زرد (کمتر از آستانه‌ی خطر، پیش‌فرض ۲۴ ساعت) یا قرمز (دیرکرد) دارد و زبانه‌ی «دیرکرد» شمار درست دارد.
- **Given** بیش از ۵۰ کار **When** کارتابل باز شود **Then** فهرست صفحه‌بندی سمت سرور دارد و زمان پاسخ با شمار کارها رشد نمی‌کند.
- **Given** کاری که در طراح به یک فرم NocoBase وصل شده **When** کاربر آن را باز کند **Then** همان فرم با فیلدهای الزامی و فقط‌خواندنی همان مرحله باز می‌شود. ثبت، رکورد را ذخیره و فقط تصمیم‌ها را به موتور می‌فرستد.

## یادداشت فنی
- ماکاپ: صفحه‌ی ۵ [ماکاپ سکوی فرایند](https://claude.ai/artifact/3aWuw9aWzVPFMCX85L9Dwf).
- کارهای Camunda با `registerTaskType` در کلاینت و `updateTasksStats` در سرور `plugin-workflow` به مرکز کار اضافه می‌شوند. هر دو در NocoBase 2.2.24 هستند.
- کارهای Camunda از `/v2/user-tasks/search` با `candidateGroups` و `assignee` صریح خوانده می‌شوند. برداشتن با `/v2/user-tasks/{key}/assignment`.
- فرم کار از `zeebe:formDefinition` با `externalReference` می‌آید که به فرم NocoBase اشاره می‌کند.
- این‌ها پرسش‌های باز [STORY-082](../EPIC-016-bpmn-engine/STORY-082-task-inbox.md) را می‌بندند: برداشتن، صفحه‌بندی، فرم ویرایش رکورد. بلوک `TaskInbox` امروز تا پایان این استوری می‌ماند.

## آزمون
- آزمون خودکار: آزمون سرور برای برداشتن، پس دادن، صفحه‌بندی و شمارنده؛ e2e برای کار هر دو سازنده و فرم NocoBase در کار Camunda.
- بررسی دستی/تصویری: تصویر مرجع کارتابل با سه رنگ مهلت.

## پیاده‌سازی
- **کارتابل در مرکز کارها.** کارهای موتور نوع کار `bpm` با عنوان «کارهای فرایند» در مرکز کارهای `plugin-workflow` هستند، در هر دو کلاینت ([`taskCenter.tsx`](../../../packages/plugins/@persian-erp/plugin-bpm/src/client-v2/taskCenter.tsx)):
  - کلاینت جدید با `registerTaskType` و `useWorkflowTaskRecord`، کلاینت قدیمی با `registerTaskType` و `registerCollectionsToDataSource`.
  - `bpmTasks` جدول پایگاه داده نیست و سرور آن را نمی‌فرستد. پس در کلاینت قدیمی در منبع داده‌ی `main` خود کلاینت هم اضافه می‌شود، و پس از هر بارگذاری دوباره‌ی آن هم ([`client/plugin.tsx`](../../../packages/plugins/@persian-erp/plugin-bpm/src/client/plugin.tsx)).
  - هر کارت نام مرحله، برچسب فرایند، عنوان رکورد، زمان ساخت، برچسب مهلت و «برداشته‌شده به دست …» دارد. کلیک، کشوی همان کار را باز می‌کند و نشانی `/admin/workflow/tasks/bpm/pending/<کلید کار>` دارد.
  - بالای فهرست چهار گزینه با شمار هر کدام است: «همه‌ی کارها»، «به من»، «گروه من» و «دیرکرد». گزینه‌ی انتخاب‌شده در `sessionStorage` می‌ماند.
- **شمارنده‌ی منو.** سرور شمار هر کاربر را با `updateTasksStats(userId, 'bpm', {pending, all})` در `userWorkflowTasks` می‌نویسد، پس نشان بالای صفحه کارهای گردش‌کار NocoBase و موتور را با هم می‌شمارد ([`tasks.ts`](../../../packages/plugins/@persian-erp/plugin-bpm/src/server/tasks.ts) و [`plugin.ts`](../../../packages/plugins/@persian-erp/plugin-bpm/src/server/plugin.ts)):
  - `pending` کارهای سپرده به کاربر به‌علاوه‌ی کارهای بی‌مسئول گروه‌هایش است.
  - شمار با باز شدن مرکز کارها (`userWorkflowTasks:listMine`) تازه می‌شود، اگر بیش از ۳۰ ثانیه از قبلی گذشته باشد. منتظر موتور حداکثر ۳ ثانیه می‌ماند.
  - هر تغییر مسئول، گروه یا وضعیت در `bpmInstances` (همگام‌سازی STORY-095) شمار کاربران آن کار را ۲ ثانیه بعد تازه می‌کند: مسئول قبلی و تازه، و اعضای گروه‌های قبلی و تازه، حداکثر ۵۰۰ کاربر.
  - هر برداشتن، پس دادن و ثبت کار هم همین را می‌کند.
- **صفحه‌بندی سمت سرور.** `bpmTasks:list` و `bpmTasks:listMine` پارامتر `page`، `pageSize` (پیش‌فرض ۲۰، سقف ۱۰۰) و `scope` (`all`، `mine`، `group`، `overdue`) می‌گیرند و `{rows, count, page, pageSize, totalPage}` می‌دهند. موتور فقط همان صفحه را می‌فرستد:
  - `BpmEngine` متدهای تازه‌ی `searchUserTasks(query, {offset, limit})` و `countUserTasks(query)` دارد ([`engine.ts`](../../../packages/plugins/@persian-erp/plugin-bpm/src/server/engine.ts)).
  - Camunda 8 با `/v2/user-tasks/search`، فیلتر `$or` روی `assignee` و `candidateGroup: {$in}`، `assignee: {$exists: false}`، `dueDate: {$lt}` و `page: {from, limit}`، و شمار از `page.totalItems` ([`camunda8.ts`](../../../packages/plugins/@persian-erp/plugin-bpm/src/server/camunda8.ts)).
  - Operaton با `/task?firstResult=&maxResults=` و `/task/count`، `orQueries` و `includeAssignedTasks` ([`operaton.ts`](../../../packages/plugins/@persian-erp/plugin-bpm/src/server/operaton.ts)).
  - `bpmTasks:stats` شمار چهار گزینه را می‌دهد. زبانه‌ی «تکمیل‌شده» خالی است (پرسش‌های باز).
- **برداشتن و پس دادن.** `bpmTasks:claim` و `bpmTasks:unclaim`، با `claimUserTask` و `unclaimUserTask` در هر دو آداپتور:
  - فقط عضو یکی از گروه‌های کار آن را برمی‌دارد (۴۰۳). اگر کس دیگری برداشته باشد، ۴۰۹ با «این کار را {{name}} برداشته است».
  - فقط کسی که کار را برداشته آن را پس می‌دهد، و فقط کاری که گروه دارد.
  - Camunda 8 کار را برای کاربر دیگر «claim» نمی‌کند (۴۰۳ برای کاربر سرویسی). پس آداپتور اول کار را می‌خواند و اگر مسئول ندارد، با `allowOverride: true` و `action: "assign"` می‌سپارد. Operaton با `/task/{id}/claim`، که کار برداشته را نمی‌پذیرد.
  - کاری که کس دیگری برداشته، برای بقیه بی‌دکمه‌ی «ثبت» است و سرور هم ثبتش را نمی‌پذیرد.
- **برچسب مهلت.** هر ردیف `dueState` دارد: `onTime` سبز، `atRisk` زرد وقتی کمتر از `BPM_TASK_RISK_HOURS` ساعت (پیش‌فرض ۲۴) مانده، `overdue` قرمز. مهلت همان مهلت STORY-102 است و با تاریخ جلالی نشان داده می‌شود.
- **فرم NocoBase در کار موتور** ([`nocobase-form.ts`](../../../packages/plugins/@persian-erp/plugin-bpm/src/server/nocobase-form.ts)):
  - نشانی فرم کار (`externalFormReference` در Camunda 8، `formKey` در Operaton) اگر با `nocobase:` شروع شود، فرم NocoBase است: `nocobase:<collection>?fields=a,b&required=b&readonly=a&decisions=approved:boolean!:تأیید`. شکل کامل در [راهنمای نصب](../../../docs/install/README.md#کارتابل-در-مرکز-کارها).
  - `bpmTasks:get` فیلدهای رکورد را به ترتیب فرم با برچسب، نوع، گزینه‌ها، الزامی و فقط‌خواندنی می‌دهد، و `formType: "nocobase"`.
  - ثبت (`bpmTasks:complete`) فقط فیلدهای ویرایش‌پذیر `values.record` را می‌پذیرد، فیلدهای الزامی را بررسی می‌کند و رکورد را در یک تراکنش با تکمیل کار در موتور ذخیره می‌کند. اگر موتور نپذیرد، رکورد برمی‌گردد. فقط تصمیم‌ها به موتور می‌روند، به‌علاوه‌ی کسی که مرحله را انجام داد (`assignee_<مرحله>`، STORY-104).
  - نشانی خراب خطای «فرم این کار درست نیست» می‌دهد. نشانی که با `nocobase:` شروع نشود، مثل قبل فرم موتور است.
- **بلوک «کارتابل»** (STORY-082) می‌ماند و همین‌ها را دارد: صفحه‌بندی سرور، گزینه‌ها، برچسب مهلت، مسئول، برداشتن و فرم NocoBase ([`TaskInbox.tsx`](../../../packages/plugins/@persian-erp/plugin-bpm/src/client-v2/TaskInbox.tsx)).

![کارتابل با سه رنگ مهلت](../../../docs/bpm/images/task-center.png)

### آزمون
- [`tasks.test.ts`](../../../packages/plugins/@persian-erp/plugin-bpm/src/server/__tests__/tasks.test.ts)، ۱۲ آزمون سرور با موتور جایگزین: صفحه‌بندی ۵۵ کار (شمار ۵۵، ۳ صفحه، سقف ۱۰۰)، برچسب مهلت و شمار چهار گزینه، برداشتن و پس دادن و کار برداشته به دست دیگری، شمارنده‌ی منو پیش و پس از ثبت، فرم NocoBase (ذخیره‌ی رکورد و فرستادن فقط تصمیم‌ها، فیلد فقط‌خواندنی دست‌نخورده، نشانی خراب)، و برگشت رکورد وقتی موتور نپذیرد.
- [`engines.test.ts`](../../../packages/plugins/@persian-erp/plugin-bpm/src/server/__tests__/engines.test.ts)، آزمون قرارداد روی Camunda 8 و Operaton واقعی: صفحه‌بندی، شمار، برداشتن، رد برداشتن کار برداشته، دیرکرد، پس دادن و برداشتن به دست نفر دوم.
- [`TaskInbox.test.tsx`](../../../packages/plugins/@persian-erp/plugin-bpm/src/client-v2/__tests__/TaskInbox.test.tsx): رنگ برچسب‌ها، درخواست صفحه و گزینه، برداشتن و ثبت فرم NocoBase، و کار برداشته به دست دیگری.
- [`task-center.e2e.ts`](../../../e2e/bpm/task-center.e2e.ts)، e2e روی Camunda 8: کار «کار انسانی» NocoBase و کار Camunda در مرکز کارها با شمارنده‌ی هر دو، برداشتن به دست یک عضو و «برداشته‌شده به دست آنا» برای دیگری، برچسب قرمز دیرکرد، و فرم NocoBase با فیلد الزامی که رکورد را ذخیره می‌کند. [`purchase.e2e.ts`](../../../e2e/bpm/purchase.e2e.ts) هم با بلوک تازه سبز است.

## پرسش‌های باز
- **زبانه‌ی «تکمیل‌شده».** مرکز کارها برای کارهای موتور در «تکمیل‌شده» چیزی نشان نمی‌دهد، چون موتور کار تمام‌شده را با شرط گروه جست‌وجو نمی‌کند و تاریخچه در Operate است. پیش‌فرض: خالی، تا صفحه‌ی نمونه ([STORY-098](STORY-098-instance-page.md)) تاریخچه را نشان دهد.
- **فرم نشانی‌دار.** نشانی فرم NocoBase فعلاً دستی در مدل نوشته می‌شود. انتخاب فرم و فیلدها در پنل ویژگی‌ها ([STORY-104](STORY-104-properties-panel.md)) می‌آید و همین نشانی را می‌سازد.
- **همزمانی برداشتن در Camunda 8.** میان خواندن کار و سپردن آن چند میلی‌ثانیه فاصله است. اگر دو نفر درست همزمان بردارند، دومی برنده می‌شود. Operaton این را خودش جلوگیری می‌کند. پیش‌فرض: همین، چون پس از آن هر کس کار را می‌بیند صاحبش را هم می‌بیند.
- **گروه‌ها.** گروه‌های کاربر همه‌ی نقش‌های او در NocoBase‌اند، نه فقط نقش فعلی، چون کار برای هر نقش او منتظر اوست.
- **کاربر حذف‌شده.** اگر مسئول کار در NocoBase نباشد، به‌جای نام، شناسه‌ی کاربر نشان داده می‌شود.

## تعریف انجام‌شده
- [x] کد و آزمون در یک PR ([#153](https://github.com/baryuc40-collab/persian-erp/pull/153))
- [x] PR به این استوری لینک دارد
- [x] بازبینی شد و ادغام شد
