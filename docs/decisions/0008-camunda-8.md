# ۰۰۰۸: Camunda 8.10 به‌عنوان موتور BPMN، کنار گردش‌کار NocoBase

- **وضعیت:** پیشنهادی (تا تأیید صاحب پروژه)
- **تاریخ:** ۵ آبان ۱۴۰۵ (۲۷ اکتبر ۲۰۲۶)
- **جایگزین بخشی از:** [تصمیم ۰۰۰۷](0007-bpmn-engine.md). بند «موتور و نسخه» عوض می‌شود. رابط `BpmEngine`، مالکیت داده، هویت و تکرار امن همان می‌مانند.
- **طرح:** [میز کار فرایند](../plan/05-process-workbench.md)

## زمینه

صاحب پروژه در ۵ آبان ۱۴۰۵ خواست:
- موتور BPMN **آخرین نسخه‌ی پایدار Camunda 8 (۸٫۹ به بالا)** باشد.
- استفاده **تجاری نیست**.
- گردش‌کار خود NocoBase هم کار کند. کاربر برای هر فرایند انتخاب می‌کند که با سازنده‌ی NocoBase ساخته شود یا با Camunda.

تصمیم ۰۰۰۷، Camunda 8 را به دلیل مجوز و سنگینی رد کرده بود. سنگینی از ۸٫۹ به بعد کمتر شده است: پایگاه داده‌ی رابطه‌ای به جای Elasticsearch. مجوز در بخش «پیامدها» آمده است.

## یافته‌ها روی موتور آزمایشی

`camunda/camunda:8.10.7` (آخرین وصله‌ی پایدار در Docker Hub در روز آزمون)، تک‌کانتینر، احراز هویت basic، `authorizations.enabled: true` و `unprotectedApi: false`، با پایگاه داده‌ی ثانویه‌ی H2. همه‌ی موارد زیر با REST API نسخه‌ی ۲ (`/v2`) اجرا شد:

| مورد | API | نتیجه |
| --- | --- | --- |
| استقرار مدل با بخش نمودار | `POST /v2/deployments` | نسخه‌ی ۱، `processDefinitionKey` |
| شروع نمونه | `POST /v2/process-instances` | ۲۰۰، با `tags` و `businessId` |
| **یکتایی `businessId`** | دو شروع با `purchase_requests:7` | **دو نمونه ساخته شد.** در پیکربندی پیش‌فرض، یکتایی را تضمین نمی‌کند. قفل پلاگین روی کلید کسب‌وکار (تصمیم ۰۰۰۷، بخش ۶) می‌ماند |
| کار انسانی | `POST /v2/user-tasks/search` با `candidateGroup`؛ `.../assignment`؛ `.../completion` | کار با `candidateGroups: [purchase_manager]` و `dueDate` محاسبه‌شده از FEEL (`now() + P2D`) |
| کار سرویس (Job Worker) | `POST /v2/jobs/activation` با `requestTimeout` (long polling)؛ `.../completion`؛ `.../failure` با `retries: 0` | شکست با صفر تلاش، incident از نوع `JOB_NO_RETRIES` ساخت |
| تلاش دوباره | `PATCH /v2/jobs/{key}` با `retries: 1` و `POST /v2/incidents/{key}/resolution` | incident بسته شد و کار دوباره قابل گرفتن بود |
| **تعداد نمونه‌ی هر فرایند** | `POST /v2/process-definitions/statistics/process-instances` | `activeInstancesWithoutIncidentCount: 6`، `activeInstancesWithIncidentCount: 1` |
| **تعداد روی هر گره** (فعال، تمام‌شده، incident) | `POST /v2/process-definitions/{key}/statistics/element-instances` | `approve: active 5, completed 3`؛ `order: incidents 1`. شامل تمام‌شده‌ها، پس نقشه‌ی حرارتی بدون نسخه‌ی تجاری ممکن است |
| گام فعلی یک نمونه | `POST /v2/element-instances/search` با `processInstanceKey` | `order: ACTIVE`، بقیه `COMPLETED` |
| لاگ ممیزی | `POST /v2/audit-logs/search` (از ۸٫۹) | `actorId` همیشه کاربر سرویس است. پس لاگ ممیزی NocoBase (`bpm_events`) لازم می‌ماند |
| سلامت و متریک | `:9600/actuator/health/status`؛ `:9600/actuator/prometheus` | `UP`؛ بیش از ۳۶۰۰ خط متریک `zeebe_*` |
| رابط‌ها | `/operate`، `/tasklist`، `/admin` | هر سه بالا آمدند. Operate روی نمودار تعداد را نشان می‌دهد ([تصویر](../bpm/images/operate-processes.png)) و نمای نمونه، مسیر طی‌شده و متغیرها را ([تصویر](../bpm/images/operate-instance.png)) |
| مصرف حافظه | `docker stats` | حدود ۵۵۰ مگابایت در بیکاری. Compose رسمی سقف ۱ گیگابایت می‌گذارد |

## تصمیم

### ۱. موتور و نسخه
- **Camunda 8.10** (Orchestration Cluster: Zeebe، Operate، Tasklist و Admin در یک ایمیج `camunda/camunda`). وصله‌ی دقیق، مثل `NOCOBASE_VERSION`، در یک جا قفل می‌شود: امروز `8.10.7`. ارتقای minor باید پله‌پله باشد (۸٫۱۰ ← ۸٫۱۱) و PR جدا دارد.
- **پایگاه داده‌ی ثانویه:** PostgreSQL، در یک **پایگاه داده‌ی جدا** (`camunda`) روی همان سرور PostgreSQL پروژه. ۸٫۱۰ PostgreSQL 14 را کنار گذاشته است. نسخه‌ی ۱۶ پروژه پشتیبانی می‌شود. Elasticsearch لازم نیست.
- **Connectors:** فعلاً نه. کار سرویس با Worker پلاگین و گردش‌کار NocoBase انجام می‌شود (همان الگوی EPIC-016).
- **Operaton** به‌عنوان adapter دوم در کد می‌ماند. نصبی که مجوز Camunda ندارد، با تعویض adapter روی Operaton اجرا می‌شود.

### ۲. اتصال
- فقط REST API نسخه‌ی ۲ (`/v2`). Tasklist API نسخه‌ی ۱ در ۸٫۱۰ حذف شده است و gRPC لازم نیست، چون `jobs/activation` long polling دارد.
- `Camunda8Adapter` همان رابط `BpmEngine` تصمیم ۰۰۰۷ را پیاده می‌کند. نگاشت:

| `BpmEngine` | Camunda 8 |
| --- | --- |
| `deploy` | `POST /v2/deployments` |
| `start` | جست‌وجوی نمونه‌ی فعال با `businessId` + قفل پلاگین، سپس `POST /v2/process-instances` با `businessId` |
| `sendMessage` | `POST /v2/messages/correlation` |
| `listUserTasks` / `completeUserTask` | `POST /v2/user-tasks/search` / `POST /v2/user-tasks/{key}/completion` |
| `fetchServiceTasks` / `completeServiceTask` / `failServiceTask` | `POST /v2/jobs/activation` / `.../completion` / `.../failure` |

- نوع کار سرویس (job type) `nocobase.<موضوع>` است، تا با Connectorهای خود Camunda قاطی نشود.
- **سازگاری نهایی (eventual consistency):** جست‌وجوها از پایگاه داده‌ی ثانویه می‌خوانند و دستورها در لاگ Zeebe ثبت می‌شوند. فاصله‌ی آن‌ها کم است (`flushInterval` نیم ثانیه)، ولی صفر نیست. پس رابط کاربر بعد از هر دستور نتیجه را از پاسخ همان دستور نشان می‌دهد، نه از جست‌وجوی بلافاصله.

### ۳. امنیت
- `authentication.method: basic` و `authorizations.enabled: true`. هیچ API بی‌احراز هویت باز نیست (`unprotectedApi: false`).
- دو کاربر Camunda:
  - **کاربر سرویس پلاگین**، با دسترسی لازم.
  - **کاربر مدیر فنی** برای Operate، Tasklist و Admin.
  - کاربران NocoBase در Camunda ساخته نمی‌شوند (مثل تصمیم ۰۰۰۷).
- درگاه‌های ۸۰۸۰، ۲۶۵۰۰ و ۹۶۰۰ بیرون نمی‌آیند. Operate برای مدیر فنی از طریق reverse proxy با TLS و فهرست IP مجاز باز می‌شود.

### ۴. پشتیبان‌گیری
برخلاف Operaton، وضعیت Camunda 8 در دو جاست: **لاگ Zeebe روی دیسک** (volume `/usr/local/camunda/data`) و **پایگاه داده‌ی ثانویه**. پشتیبان NocoBase به‌تنهایی کافی نیست. پشتیبان با API پشتیبان‌گیری خود Camunda (پشتیبان زمان‌بندی‌شده از ۸٫۹) گرفته می‌شود و در راهنمای نصب می‌آید.

## گزینه‌های ردشده

- **فقط Operaton (تصمیم ۰۰۰۷):** صاحب پروژه Camunda 8 را خواست. Operaton به‌عنوان جایگزین در کد می‌ماند.
- **Elasticsearch به‌عنوان پایگاه داده‌ی ثانویه:** چند گیگابایت حافظه‌ی بیشتر، بدون نیاز در این اندازه.
- **Kubernetes و Helm (توصیه‌ی Camunda برای محیط عملیاتی):** برای سرور تک‌ماشینی پروژه سنگین است. ایمیج Docker خودش برای محیط عملیاتی پشتیبانی می‌شود. فقط فایل Compose نمونه‌ی Camunda برای توسعه است، پس Compose خودمان را با تنظیمات امن می‌نویسیم.

## پیامدها

- **خوب:**
  - Operate و Tasklist رسمی برای مدیر فنی.
  - آمار هر گره همراه با تمام‌شده‌ها.
  - موعد کار با FEEL.
  - لاگ ممیزی و پشتیبان‌گیری داخلی.
  - API نسخه‌ی ۲ یکدست.
  - بدون Elasticsearch.
- **بد:**
  - پشتیبان دوتکه.
  - حدود ۵۵۰ مگابایت تا ۱ گیگابایت حافظه.
  - مدل‌ها با Camunda 7 و Operaton سازگار نیستند (فضای نام `zeebe`، شرط FEEL). مدل نمونه‌ی `purchase-request.bpmn` نسخه‌ی Camunda 8 جدا لازم دارد.
- **مجوز (مهم):**
  - Camunda 8 Self-Managed از ۸٫۶ زیر **Camunda License 1.0** است. شرایط رایگان آن ([Non-Production Terms](https://legal.camunda.com/licensing-and-other-legal-terms)) فقط محیط **غیرعملیاتی** را می‌پذیرد: توسعه، آزمون و ارزیابی. اجرای فرایندهای واقعی کسب‌وکار را حتی بدون درآمد نمی‌پذیرد.
  - Operate روی موتور آزمایشی خودش برچسب‌های «Non-production license» و «Non-commercial license» را نشان داد.
  - برای استفاده‌ی واقعی غیرتجاری، Camunda «مجوز غیرتجاری» را **با درخواست** می‌دهد.
  - همان شرایط، کاربر را متعهد می‌کند که «Prohibited Entity» (هدف تحریم کشوری) نباشد. پس دریافت مجوز از ایران محل تردید است.
  - تصمیم با صاحب پروژه است. فنی‌اش این است: چون رابط `BpmEngine` دو adapter دارد، تعویض به Operaton در هر زمان فقط تغییر تنظیمات و مدل‌هاست، نه کد.

## پرسش‌های باز
- **مجوز:** صاحب پروژه مجوز غیرتجاری از Camunda درخواست می‌کند، یا نصب عملیاتی روی Operaton می‌ماند و Camunda 8 فقط در توسعه است؟
- **یکتایی `businessId`:** Camunda 8.9 گزینه‌ای برای یکتا کردن business id در پیکربندی دارد یا نه؟ تا روشن شدن، قفل پلاگین می‌ماند.
- **محدودیت‌های Operate روی پایگاه داده‌ی رابطه‌ای:** سند Helm از محدودیت Operate روی RDBMS در ۸٫۹ آلفا نوشته بود. روی ۸٫۱۰ با H2 چیزی ندیدیم. با PostgreSQL در استوری اول دوباره سنجیده شود.
