# راهنمای اجرا و توسعه

## روش ۱: Docker (پیشنهادی)

پیش‌نیاز: Docker و Docker Compose.

```bash
git clone https://github.com/baryuc40-collab/persian-erp.git
cd persian-erp
cp .env.example .env
# در .env مقدار APP_KEY را عوض کنید: openssl rand -base64 64 | tr -d '\n'
docker compose up -d
docker compose logs -f app
```

بار اول نصب وابستگی‌ها و پایگاه داده چند دقیقه طول می‌کشد. وقتی در لاگ نشانی برنامه آمد، http://localhost:13000 را باز کنید و با `INIT_ROOT_EMAIL` و `INIT_ROOT_PASSWORD` از `.env` وارد شوید.

| کار | دستور |
| --- | --- |
| توقف | `docker compose down` |
| پاک کردن کامل داده‌ها | `docker compose down -v` |
| اجرای دستور داخل برنامه | `docker compose exec app yarn <دستور>` |

## روش ۲: بدون Docker

پیش‌نیاز: Node 22 یا بالاتر، Yarn 1، PostgreSQL 16.

```bash
cp .env.example .env            # APP_KEY را عوض کنید و تنظیمات DB_* را با PostgreSQL خودتان یکی کنید
yarn install --ignore-engines
yarn dev --quickstart           # بار اول نصب، بعد از آن فقط اجرا
```

## دستورهای پرکاربرد

| کار | دستور |
| --- | --- |
| اجرای توسعه | `yarn dev --quickstart` |
| build پلاگین | `yarn build @persian-erp/plugin-fa --no-dts` |
| آزمون پلاگین‌ها | `yarn test --server packages/plugins/@persian-erp --run` |
| آزمون کلاینت پلاگین‌ها | `yarn test --client packages/plugins/@persian-erp --run` |
| آزمون e2e فارسی و RTL (برنامه باید روی پورت 13000 بالا باشد) | `yarn test:e2e` |
| بررسی نسخه‌ی NocoBase | `yarn check:version` |
| بررسی قالب واژه‌نامه | `yarn check:glossary` |
| بررسی ترجمه‌ها با واژه‌نامه | `yarn check:i18n` |
| گزارش پوشش ترجمه | `yarn i18n:report` (گزینه‌ها: `--missing`، `--package <namespace>`، `--json`، `--min <درصد>`) |
| ترجمه‌ی کلیدهای جاافتاده‌ی یک پکیج | `yarn i18n:translate <namespace>` (جزئیات پایین) |
| آزمون ابزارها | `yarn test:tools` |
| بررسی هم‌خوانی `yarn.lock` با `package.json`ها | `node tools/check-lockfile` ([وابستگی‌ها](#وابستگیها)) |
| ارتقا به وصله‌ی تازه‌ی NocoBase | `yarn upgrade:nocobase <نسخه>` ([فهرست کار](upgrade.md)) |
| انتشار نسخه | برچسب `v<نسخه>-fa.<شماره>` ([راهنمای انتشار](release.md)) |

### آزمون تصویری

`yarn test:e2e` آزمون‌های تصویری `e2e/visual/` را هم اجرا می‌کند. این آزمون‌ها ۱۳ صفحه‌ی کلیدی را به فارسی (`rtl-visual-fa.e2e.ts`) و انگلیسی (`rtl-visual-en.e2e.ts`) عکس‌برداری می‌کنند و با تصویرهای مرجع `e2e/__screenshots__/` می‌سنجند. فهرست صفحه‌ها از [فهرست مشکلات RTL](../research/rtl-audit.md) آمده است. داده‌های لازم (دو گردش‌کار، یکی با شرط و یکی با حلقه، و یک صفحه با بلوک جدول) را خود آزمون می‌سازد.

- تصویرهای مرجع در CI ساخته می‌شوند، چون مرورگر و فونت‌های هر سیستم کمی متفاوت رسم می‌کنند. اگر در یک PR تصویری وجود نداشته باشد، CI آن را می‌سازد و در همان شاخه commit می‌کند.
- اگر تغییری عمداً ظاهر را عوض کرده، برچسب `update-snapshots` را به PR بزنید. CI همه‌ی تصویرهای تغییرکرده را بازنویسی و commit می‌کند و برچسب را برمی‌دارد. تصویرهای جدید را در بخش Files changed همان PR ببینید.
- اگر اختلاف بیش از ۰٫۲ درصد پیکسل‌ها باشد، آزمون شکست می‌خورد. تصویر واقعی، تصویر مرجع و تصویر اختلاف در artifact همان بخش (shard) با نام `e2e-results-<شماره>` ذخیره می‌شوند.
- در CI آزمون‌های e2e فارسی به پنج بخش موازی (`--shard`) تقسیم می‌شوند و هر بخش NocoBase و پایگاه داده‌ی خودش را دارد. Playwright بر پایه‌ی فایل تقسیم می‌کند، پس هر فایل آزمون باید داده‌ی لازمش را خودش بسازد و به آزمون فایل دیگری تکیه نکند. کار «E2E (Persian and RTL)» نتیجه‌ی همه‌ی بخش‌ها را جمع می‌کند و تصویرهای مرجع تازه‌ی همه‌ی بخش‌ها را در یک commit می‌گذارد.
- برای اجرای محلی، اول با `yarn test:e2e --update-snapshots` تصویرهای مرجع محلی بسازید. این تصویرها را commit نکنید.

برای آزمون، فایل `.env.test` لازم است: `sed 's#^APP_ENV=.*#APP_ENV=test#' .env > .env.test`

### زبان فارسی

plugin-fa و plugin-modules با `APPEND_PRESET_BUILT_IN_PLUGINS` در `.env` هنگام نصب فعال می‌شوند. برای اینکه فارسی از همان نصب اول زبان پیش‌فرض باشد، پیش از نصب در `.env` بگذارید `INIT_APP_LANG=fa-IR`.

روی برنامه‌ای که پیش‌تر نصب شده:

1. اگر `@persian-erp/plugin-fa` در «مدیریت پلاگین‌ها» (Plugin manager) فعال نیست، فعالش کنید.
2. در «تنظیمات سیستم» (System settings)، «فارسی (fa-IR)» را به «زبان‌های فعال» اضافه کنید.
3. از منوی کاربر، زبان را فارسی کنید.

ترجمه‌ای که در «مدیریت ترجمه» (Localization) وارد کنید بر ترجمه‌ی plugin-fa برنده است.

وقتی `yarn dev` در حال اجراست، دستورهای CLI مثل `yarn pm enable` را اجرا نکنید. این دستورها `index.html` حالت توسعه را بازنویسی می‌کنند و کلاینت پلاگین‌های محلی دیگر بارگذاری نمی‌شود (صفحه‌ی سفید). اگر اجرا کردید، `yarn dev` را دوباره راه بیندازید. اگر صفحه باز هم سفید ماند، الگوی `index.html` هم بازنویسی شده است. آن را از بسته‌ی اصلی برگردانید و `yarn dev` را دوباره اجرا کنید:

```bash
cp node_modules/@nocobase/app/dist/client/index.html.tpl storage/.app-dev/dist/client/index.html.tpl
```
 جزئیات در [ADR 0003](../decisions/0003-i18n-delivery.md).

### ترجمه‌ی یک پکیج

`yarn i18n:translate <namespace>` کلیدهای ترجمه‌نشده‌ی یک پکیج را با Claude API ترجمه می‌کند و در `plugin-fa/locales/fa-IR/<namespace>.json` می‌نویسد. `<namespace>` همان نامی است که `yarn i18n:report` نشان می‌دهد، مثل `client` یا `workflow`.

- کلید API فقط از متغیر محیطی `ANTHROPIC_API_KEY` خوانده می‌شود. مدل پیش‌فرض را با `--model` یا `I18N_TRANSLATE_MODEL` عوض کنید.
- واژه‌نامه و راهنمای سبک در بخش ثابت پرامپت هستند و cache می‌شوند.
- هر ترجمه با همان قواعد `check:i18n` سنجیده می‌شود. ترجمه‌ی خطادار یک بار دوباره خواسته می‌شود و اگر باز خطا داشت، نوشته نمی‌شود و در خروجی با `REJECTED` می‌آید.
- ترجمه‌های موجود عوض نمی‌شوند، مگر با `--force`. گزینه‌های دیگر: `--limit <n>`، `--batch-size <n>`، `--dry-run`.

بدون کلید API (مثلاً وقتی خود عامل در جلسه ترجمه می‌کند):

```bash
yarn i18n:translate client --export todo.json   # کلیدهای ترجمه‌نشده با متن انگلیسی
# مقدارهای todo.json را فارسی کنید
yarn i18n:translate client --import todo.json   # ادغام، با همان بررسی‌ها
```

## موتور فرایند (اختیاری)

پلاگین `@persian-erp/plugin-bpm` به یک موتور فرایند BPMN وصل می‌شود. موتور پیش‌فرض Camunda 8 است ([تصمیم ۰۰۰۸](../decisions/0008-camunda8-and-two-builders.md)) و پشت profile `bpm` بالا می‌آید:

```bash
docker compose --profile bpm up -d
docker/camunda/check.sh   # سلامت، نسخه، رمز و پایگاه داده‌ی موتور را می‌سنجد
```

- **مجوز:** Camunda 8 با Camunda License 1.0 فقط برای محیط غیرعملیاتی (توسعه و آزمون) آزاد است. برای استفاده‌ی واقعی یا کلید مجوز لازم است (`CAMUNDA_LICENSE_KEY`) یا موتور Operaton ([مجوز Camunda 8](../decisions/0008-camunda8-and-two-builders.md#مجوز-camunda-8)).
- **منابع:** موتور حدود ۲ گیگابایت حافظه می‌گیرد (`CAMUNDA_HEAP`). کل محیط با NocoBase و PostgreSQL دست‌کم ۴ گیگابایت حافظه می‌خواهد. بار اول بالا آمدن موتور حدود یک دقیقه طول می‌کشد.
- **داده:** وضعیت موتور در volume `camunda-data` است و تاریخچه‌ی آن (جست‌وجو، Operate و Tasklist) در پایگاه داده‌ی `camunda` همان PostgreSQL. سرویس `camunda-init` پیش از هر بار بالا آمدن موتور، این پایگاه داده و کاربرش را اگر نباشند می‌سازد. نمونه‌های تمام‌شده پس از `CAMUNDA_HISTORY_TTL` (پیش‌فرض ۱۸۰ روز) از تاریخچه پاک می‌شوند.
- **شبکه:** هیچ درگاهی از موتور بیرون نمی‌آید. برنامه با `http://camunda:8080` به آن وصل می‌شود.
- **کاربرها:** پلاگین با کاربر سرویس (`BPM_ENGINE_USERNAME` و `BPM_ENGINE_PASSWORD` در `.env`) وصل می‌شود که فقط نقش `bpm_service` را دارد ([کمترین دسترسی](../decisions/0008-camunda8-and-two-builders.md#۶-هویت-دسترسی-و-ممیزی)). Operate و Tasklist با کاربر مدیر (`CAMUNDA_ADMIN_USERNAME` و `CAMUNDA_ADMIN_PASSWORD`) باز می‌شوند؛ برای دیدنشان در توسعه، درگاه 8080 موتور را با یک فایل override بیرون بیاورید و `http://localhost:<درگاه>/operate` را باز کنید. موتور کاربرها و نقش را فقط بار اول می‌سازد. برای عوض کردن رمز بعد از آن، [راهنمای نصب](../install/README.md#عوض-کردن-رمزهای-موتور) را ببینید.
- **Operaton:** موتور جایگزین پشت profile `bpm-operaton` است: `docker compose --profile bpm-operaton up -d`، با `BPM_ENGINE=operaton` و `BPM_ENGINE_URL=http://operaton:8080` در `.env`.
- پلاگین را در «مدیر پلاگین» فعال کنید. «تنظیمات ← موتور BPMN» موتور و اتصال را نشان می‌دهد، «آزمون اتصال» دارد و فایل `.bpmn` را مستقر می‌کند. با Camunda 8 فایل فرم (`.form`) کارهای انسانی هم همان‌جا مستقر می‌شود. `bpm:deploy` چند فایل را هم با `values.files` در یک استقرار می‌گیرد.
- **مدل‌های مستقرشده (STORY-106):** هر استقرار فایل‌هایش را با نام فایل در `bpmModels` نگه می‌دارد. خروجی ماژول مدل فرایند BPMN و فرم‌هایی را که مدل به آن‌ها وصل است از همین‌جا برمی‌دارد ([تصمیم ۰۰۰۵](../decisions/0005-erp-module-format.md#فرایندها)).
- **لاگ اتصال:** هر تبادل پلاگین با موتور که چیزی را عوض می‌کند، و هر تبادل ناموفق، در مجموعه‌ی `bpmEvents` و لاگ سرور با یک شناسه‌ی پیگیری نوشته می‌شود. همین شناسه با سربرگ `X-Correlation-Id` به موتور می‌رود و در پاسخ API به صفحه برمی‌گردد. خواندن `bpmEvents` با تکه‌ی دسترسی `pm.bpm` است و نوشتن با API بسته است. `BPM_EVENTS_RETENTION_DAYS` مدت نگهداری است (پیش‌فرض ۹۰ روز).
- **صف ارسال:** نود «شروع فرایند BPMN» و نود «فرستادن پیام BPMN» اول مستقیم به موتور می‌فرستند. اگر موتور در دسترس نباشد، مورد در مجموعه‌ی `bpmOutbox` می‌ماند و گردش‌کار منتظرش می‌ماند. گردش‌کار هم‌زمان (sync) منتظر نمی‌ماند و نتیجه‌ی نود `queued: true` است. اگر موتور درخواست را رد کند (مثلاً فرایند مستقر نشده)، نود ناموفق می‌شود و مورد «ناموفق» در صف می‌ماند تا کسی آن را دوباره بفرستد (`bpmOutbox:resend`) یا کنار بگذارد (`bpmOutbox:discard`). `BPM_OUTBOX_INTERVAL` و `BPM_OUTBOX_MAX_ATTEMPTS` صف را تنظیم می‌کنند و `BPM_WORKER=off` آن را هم خاموش می‌کند.
- **پیام:** نود «فرستادن پیام BPMN» پیام را با کلید کسب‌وکار می‌فرستد. Camunda 8 پیامی را که هنوز نمونه‌ای منتظرش نیست تا «مدت انتظار» (پیش‌فرض ۶۰ دقیقه) نگه می‌دارد. Operaton نگه نمی‌دارد و صف ارسال تا همان مدت دوباره می‌فرستد. در مدل Camunda 8، کلید همبستگی پیام را `=businessKey` بگذارید؛ آداپتور کلید کسب‌وکار را با همین نام به متغیرهای نمونه می‌دهد. در Operaton پیام خودش با کلید کسب‌وکار نمونه جفت می‌شود.
- **فهرست فرایندها و نمونه‌ها:** گردش‌کار NocoBase یا فرایند موتور با یک ردیف در `bpmProcesses` «فرایند» می‌شود (سازنده‌ی `nocobase` با کلید گردش‌کار، یا `camunda` با شناسه‌ی فرایند در مدل). هر اجرای آن‌ها یک ردیف در `bpmInstances` دارد: وضعیت، مرحله‌ی فعلی، مسئول، گروه‌های مجاز، مهلت، درخواست‌دهنده و زمان‌ها.
  - گردش‌کار NocoBase همان لحظه با رویدادهای پایگاه داده‌ی اجرا، job و کار انسانی به‌روز می‌شود.
  - نمونه‌ی موتور پس از هر کار پلاگین، هر `BPM_SYNC_INTERVAL` میلی‌ثانیه (پیش‌فرض ۵۰۰۰) با جست‌وجوی نمونه‌ها و کارهای تغییرکرده، و هر شب ساعت ۳ با بازبینی همه‌ی نمونه‌های باز به‌روز می‌شود. تغییری که پلاگین نکرده (مثلاً لغو در Operate) با رویداد `instance.sync` یا `instance.reconcile` در `bpmEvents` می‌آید.
  - `bpmInstances` فقط‌خواندنی است. نقشی که تکه‌ی `pm.bpm` را دارد همه را می‌بیند و بقیه فقط نمونه‌هایی را که خودشان شروع کرده‌اند. `bpmInstances:refresh` یک نمونه را همان لحظه با منبعش مقایسه می‌کند.
- **تقویم کاری و مهلت (STORY-102):** `bpmProcesses.deadlines` مدت هر مرحله را می‌دهد (`{"approve": "P2D"}`، با شناسه‌ی عنصر BPMN یا کلید نود) و `bpmProcesses.calendarId` تقویم آن را، که خالی یعنی تقویم پیش‌فرض. `BpmDeadlines` ([`deadlines.ts`](../../packages/plugins/@persian-erp/plugin-bpm/src/server/deadlines.ts)) مهلت را روی `bpmCalendars` و `bpmHolidays` حساب می‌کند و حساب خودش در [`calendar.ts`](../../packages/plugins/@persian-erp/plugin-bpm/src/server/calendar.ts) بدون پایگاه داده است. رجیستری مهلت را در `dueAt` ردیف `bpmInstances` می‌گذارد و در کار موتور با `setTaskDueDate` می‌نویسد. تغییر تقویم یا تعطیلات پس از `bpm.deadlines.recountDelay` میلی‌ثانیه (پیش‌فرض ۵۰۰۰، در آزمون‌ها ۰) نمونه‌های باز را دوباره می‌خواند.
- Worker کارهای سرویس در هر نمونه‌ی برنامه اجرا می‌شود و کار هر موضوع را به گردش‌کار با رویداد «کار سرویس BPMN» می‌دهد. `BPM_WORKER=off` آن را خاموش می‌کند و `BPM_WORKER_INTERVAL` فاصله‌ی پرسش از موتور را به میلی‌ثانیه تعیین می‌کند (پیش‌فرض ۲۰۰۰). Worker هر کار را ۶۰ ثانیه قفل می‌کند و تا گردش‌کارهایش تمام نشده، کارهای دسته‌ی خود را هر ۳۰ ثانیه دوباره قفل می‌کند (`extendServiceTaskLock`)؛ پس گردش‌کار طولانی باعث نمی‌شود موتور همان کار را به نمونه‌ی دیگری بدهد. قفلی که نگه داشته نشود در `bpmEvents` با رویداد `serviceTask.extendLock` ثبت می‌شود.
- **پایش و هشدارها (STORY-099):** `BpmMonitor` هر `BPM_MONITOR_INTERVAL` میلی‌ثانیه (پیش‌فرض ۳۰۰۰۰) موتور را می‌سنجد و قاعده‌های `bpmAlertRules` را بررسی می‌کند. هر مشکل یک ردیف باز در `bpmAlerts` است و هشدارهای تازه با پلاگین اعلان NocoBase به نقش‌های قاعده می‌روند. اکشن‌های `bpm:monitor`، `bpm:failures` و `bpm:retryIncident` برای صفحه‌ی پایش‌اند و `bpm:metrics` با `BPM_METRICS_KEY` متریک Prometheus می‌دهد. پایش همراه Worker با `BPM_WORKER=off` خاموش می‌شود، و جدا با `BPM_MONITOR=off`. در آزمون‌ها `bpm.monitor.runOnce(now)` یک دور را اجرا می‌کند. آزمون موتورها با `CAMUNDA_HEALTH_URL` بررسی سلامت Camunda را هم می‌سنجد.
- **چند نمونه‌ی برنامه (کلاستر):** نگاه دوره‌ای رجیستری به نمونه‌های تغییرکرده، دور پایش و کار شبانه (پاک‌سازی و بررسی نمونه‌های باز) هر کدام فقط در یک نمونه‌ی برنامه اجرا می‌شوند: نمونه‌ای که «نوبت» آن کار را در مجموعه‌ی `bpmLeases` (در همان پایگاه داده‌ی مشترک) دارد و هر دور تمدیدش می‌کند. اگر آن نمونه بایستد، نوبتش را آزاد می‌کند و اگر از کار بیفتد، پس از پایان مهلت (سه برابر فاصله‌ی دور، دست‌کم ۳۰ ثانیه) نمونه‌ی دیگری کار را برمی‌دارد. کار شبانه را اولین نمونه‌ای که زمان‌سنجش برسد ۱۲ ساعت نگه می‌دارد. Worker کارهای سرویس و صف ارسال نوبت ندارند: موتور هر کار را به یک worker قفل می‌کند و صف ارسال هر ردیف را پیش از فرستادن ادعا می‌کند.
- کارهای انسانی فرایند در بلوک «کارتابل» صفحه‌ی مدرن دیده و کامل می‌شوند (افزودن بلوک ← بلوک‌های دیگر ← کارتابل). candidate group کار باید نام فنی نقش NocoBase باشد. فرم کار در Camunda 8 یک فرم Camunda در فایل `.form` است که کار با `zeebe:formDefinition formId` به آن وصل است، مثل [`bpmn/purchase-approve.form`](../../bpmn/purchase-approve.form)، و در Operaton با `operaton:formField` در مدل تعریف می‌شود. آزمون e2e آن (`e2e/bpm/`) فقط با `BPM_E2E=1` و موتور بالا اجرا می‌شود.
- آزمون قرارداد موتورها (`plugin-bpm/src/server/__tests__/engines.test.ts`) هر آداپتوری را که موتورش داده شده اجرا می‌کند: Camunda 8 با `CAMUNDA_URL` و `CAMUNDA_PASSWORD`، و Operaton با `OPERATON_URL`. دستور اجرای موتورهای آزمایشی در بالای همان فایل آمده است.

## وابستگی‌ها

نسخه‌ی همه‌ی وابستگی‌ها در `yarn.lock` قفل است (STORY-109). `yarn install` همان نسخه‌ها را نصب می‌کند و CI و انتشار با `yarn install --frozen-lockfile` نصب می‌کنند، پس lock ناهمخوان کار را می‌شکند.

- اگر وابستگی‌ای را در `package.json` ریشه یا یک پلاگین اضافه، حذف یا عوض کردید، `yarn install --ignore-engines` را اجرا کنید و `yarn.lock` را در همان commit بگذارید.
- `node tools/check-lockfile` پیش از نصب می‌سنجد که lock همه‌ی وابستگی‌های `package.json`ها را دارد و اگر نه، فایل و وابستگی را نام می‌برد. کار «Lightweight checks» در CI همین را اجرا می‌کند.
- اگر سیستم شما به همه‌ی میزبان‌های بسته‌ها نمی‌رسد (مثلاً جلسه‌ی ابری بدون `cdn.sheetjs.com`)، برچسب `update-lockfile` را به PR بزنید. گردش‌کار `lockfile.yml` lock را از روی `package.json`ها می‌سازد، در همان شاخه commit می‌کند، CI را دوباره اجرا می‌کند و برچسب را برمی‌دارد.
- اگر lock تازه آزمونی را شکست، آن را با `resolutions` در `package.json` یا اصلاح کد رفع کنید، نه با پاک کردن lock.
- نسخه‌ی NocoBase را با `yarn upgrade:nocobase` عوض کنید ([فهرست کار](upgrade.md))؛ این ابزار lock را هم به‌روز می‌کند.

## هشدارهای امنیتی

سه بررسی وابستگی و کد ناامن را پیش از ادغام نشان می‌دهند (STORY-110):

| بررسی | کجا دیده می‌شود | با آن چه کنید |
| --- | --- | --- |
| کار «Dependency review» در CI | روی PR؛ اگر شکست بخورد، خلاصه‌اش در یک نظر روی PR می‌آید | PR وابستگی تازه یا ارتقایافته‌ای با آسیب‌پذیری high یا critical آورده است. نسخه‌ی سالم را بگذارید یا وابستگی را حذف کنید. |
| CodeQL (`codeql.yml`) روی هر PR، main و هر شنبه | Security ← Code scanning، و روی خط‌های همان PR | یافته‌ی درست را در همان PR رفع کنید. اگر یافته نادرست است، در Code scanning با دلیل Dismiss کنید. |
| Dependabot alerts روی `yarn.lock` | Security ← Dependabot | وابستگی‌ها بیشتر از `@nocobase/*` می‌آیند، پس اول ببینید وصله‌ی تازه‌ی NocoBase آن را رفع کرده یا نه ([ارتقا](upgrade.md)). اگر نه، نسخه‌ی سالم را در `resolutions` در `package.json` بگذارید، lock را به‌روز کنید ([وابستگی‌ها](#وابستگیها)) و CI کامل را ببینید. |

Dependabot فقط ماهی یک PR برای نسخه‌ی GitHub Actionها باز می‌کند (`.github/dependabot.yml`). برای npm و ایمیج‌های Docker PR خودکار نمی‌سازد، چون نسخه‌ی آن‌ها با `NOCOBASE_VERSION` و `CAMUNDA_VERSION` عوض می‌شود ([تصمیم ۰۰۰۲](../decisions/0002-version-policy.md)). Dependabot security updates هم خاموش می‌ماند، چون PRهایش وابستگی‌های درونی NocoBase را جابه‌جا می‌کنند.

## پلاگین جدید

```bash
yarn pm create @persian-erp/plugin-<نام>
```

پلاگین در `packages/plugins/@persian-erp/` ساخته می‌شود. برای اینکه CI آن را build کند، نامش را به مرحله‌ی «Build plugins» در `.github/workflows/ci.yml` اضافه کنید.

## جلسه‌های ابری Claude

`.claude/hooks/session-start.sh` در شروع هر جلسه‌ی ابری Claude Code روی این مخزن اجرا می‌شود. این hook فایل‌های `.env` و `.env.test` را می‌سازد، یک PostgreSQL محلی راه می‌اندازد و وابستگی‌ها را نصب می‌کند. برنامه‌ی توسعه از پایگاه داده‌ی `nocobase_dev` و آزمون‌ها از `nocobase` استفاده می‌کنند، چون آزمون‌ها پایگاه داده‌ی خود را پاک می‌کنند. روی سیستم خودتان کاری نمی‌کند.

نصب وابستگی‌ها به دامنه‌ی `cdn.sheetjs.com` نیاز دارد (کتابخانه‌ی xlsx که NocoBase استفاده می‌کند). اگر محیط ابری آن را مسدود کند، نصب ناموفق می‌شود و پیامش در `/tmp/persian-erp-install.log` می‌آید. برای رفع آن، این دامنه را در تنظیمات شبکه‌ی محیط ابری پروژه به فهرست دامنه‌های مجاز اضافه کنید.
