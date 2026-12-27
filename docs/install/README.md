# راهنمای نصب NocoBase فارسی

این راهنما برای مدیر سیستم است. با آن NocoBase فارسی را روی یک سرور لینوکس با Docker نصب می‌کنید، از آن پشتیبان می‌گیرید و آن را ارتقا می‌دهید. برای اجرای برنامه از روی کد (توسعه) [docs/dev/getting-started.md](../dev/getting-started.md) را ببینید.

نسخه‌ی فارسی همان NocoBase رسمی است و فقط پلاگین فارسی‌سازی (`@persian-erp/plugin-fa`) روی آن نصب و فعال شده است. نام هر نسخه دو بخش دارد: نسخه‌ی NocoBase و شماره‌ی انتشار فارسی، مثل `2.2.22-fa.1`.

## نصب

پیش‌نیاز: سرور لینوکس با Docker و Docker Compose (دستور `docker compose version` باید کار کند)، و دست‌کم ۲ گیگابایت حافظه.

```bash
mkdir -p /opt/persian-erp && cd /opt/persian-erp
curl -fsSLO https://raw.githubusercontent.com/baryuc40-collab/persian-erp/main/docker/docker-compose.yml
curl -fsSL -o .env https://raw.githubusercontent.com/baryuc40-collab/persian-erp/main/docker/.env.example
sed -i "s/^APP_KEY=.*/APP_KEY=$(openssl rand -hex 32)/; s/^DB_PASSWORD=.*/DB_PASSWORD=$(openssl rand -hex 16)/" .env
sed -i "s/^CAMUNDA_DB_PASSWORD=.*/CAMUNDA_DB_PASSWORD=$(openssl rand -hex 16)/; s/^BPM_ENGINE_PASSWORD=.*/BPM_ENGINE_PASSWORD=$(openssl rand -hex 16)/; s/^CAMUNDA_ADMIN_PASSWORD=.*/CAMUNDA_ADMIN_PASSWORD=$(openssl rand -hex 16)/" .env
nano .env
```

در `nano` این سه مقدار را عوض کنید و فایل را ذخیره کنید (Ctrl+O، Enter، Ctrl+X):
- `INIT_ROOT_EMAIL`: ایمیل مدیر سیستم
- `INIT_ROOT_PASSWORD`: رمز مدیر سیستم
- `IMAGE_TAG`: نسخه‌ای که نصب می‌کنید، از [صفحه‌ی انتشارها](https://github.com/baryuc40-collab/persian-erp/releases)

```bash
docker compose up -d
docker compose logs -f app
```

وقتی در لاگ عبارت `app has been started` آمد، Ctrl+C بزنید و `http://<نشانی سرور>:13000` را باز کنید. با `INIT_ROOT_EMAIL` و `INIT_ROOT_PASSWORD` وارد شوید. بار اول نصب پایگاه داده چند دقیقه طول می‌کشد.

نکته‌ها:
- `APP_KEY` نشست‌های کاربران را امضا می‌کند. آن را عوض نکنید و همراه پشتیبان نگه دارید.
- پورت را با `HTTP_PORT` در `.env` عوض کنید.
- همه‌ی داده‌ها در پوشه‌ی `storage` کنار `docker-compose.yml` است: پایگاه داده در `storage/db/postgres` و فایل‌های بارگذاری‌شده در `storage/uploads`.
- زبان، تقویم جلالی و منطقه‌ی زمانی تهران پیش‌فرض‌اند. برای تغییر، `INIT_APP_LANG` و `TZ` را پیش از اولین `up` در `.env` عوض کنید.

## HTTPS

ایمیج فقط HTTP دارد. برای HTTPS یک reverse proxy جلوی آن بگذارید که گواهی را بگیرد و درخواست‌ها را به `HTTP_PORT` بفرستد. ساده‌ترین راه Caddy است. Caddy گواهی Let's Encrypt را خودش می‌گیرد و این `Caddyfile` (با دامنه‌ی خودتان) برایش کافی است:

```
erp.example.com {
	reverse_proxy localhost:13000
}
```

جزئیات و نمونه‌ی nginx در [راهنمای استقرار NocoBase](https://docs.nocobase.com/get-started/deployment/production) است.

## موتور فرایند (اختیاری)

موتور فرایند Camunda 8 فرایندهای BPMN را اجرا می‌کند ([تصمیم ۰۰۰۸](../decisions/0008-camunda8-and-two-builders.md)). اگر فرایند BPMN ندارید، این بخش را رد کنید.

پیش از روشن کردن بدانید:
- **مجوز:** Camunda 8 با Camunda License 1.0 فقط برای محیط غیرعملیاتی (آزمون و آزمایش) آزاد است. برای کار واقعی سازمان یا کلید مجوز Camunda لازم است، که در `CAMUNDA_LICENSE_KEY` می‌نشیند، یا موتور جایگزین Operaton ([مجوز Camunda 8](../decisions/0008-camunda8-and-two-builders.md#مجوز-camunda-8)).
- **حافظه:** موتور حدود ۲ گیگابایت حافظه‌ی بیشتر می‌خواهد. سرور دست‌کم ۴ گیگابایت حافظه لازم دارد.

### روشن کردن

نصبی که با `.env.example` تازه ساخته شده، رمزهای موتور را از دستور `sed` بخش نصب گرفته است. در نصب قدیمی‌تر، اول فایل Compose تازه را بگیرید و رمزها را به `.env` اضافه کنید:

```bash
cd /opt/persian-erp
curl -fsSLO https://raw.githubusercontent.com/baryuc40-collab/persian-erp/main/docker/docker-compose.yml
grep -q '^CAMUNDA_DB_PASSWORD=' .env || printf 'CAMUNDA_DB_PASSWORD=%s\nBPM_ENGINE_USERNAME=nocobase\nBPM_ENGINE_PASSWORD=%s\nCAMUNDA_ADMIN_USERNAME=admin\nCAMUNDA_ADMIN_PASSWORD=%s\n' "$(openssl rand -hex 16)" "$(openssl rand -hex 16)" "$(openssl rand -hex 16)" >> .env
```

سپس موتور و پلاگین را روشن کنید:

```bash
sed -i 's/^#COMPOSE_PROFILES=bpm/COMPOSE_PROFILES=bpm/' .env
grep -q '^COMPOSE_PROFILES=bpm' .env || echo 'COMPOSE_PROFILES=bpm' >> .env
docker compose up -d
docker compose ps camunda
docker compose exec app yarn nocobase pm enable @persian-erp/plugin-bpm
```

`COMPOSE_PROFILES=bpm` در `.env` موتور را جزو همه‌ی دستورهای `docker compose` می‌کند. بار اول بالا آمدن موتور حدود یک دقیقه طول می‌کشد. وقتی `docker compose ps camunda` وضعیت `healthy` را نشان داد، موتور آماده است.

نکته‌ها:
- داده‌ی موتور در `storage/camunda` است و تاریخچه‌اش در پایگاه داده‌ی `camunda` همان PostgreSQL. سرویس `camunda-init` این پایگاه داده و کاربرش را می‌سازد. اگر یکی از سه رمز موتور در `.env` خالی یا `change-me` باشد، این سرویس با پیام روشن می‌ایستد و موتور بالا نمی‌آید.
- موتور دو کاربر دارد. برنامه با کاربر سرویس (`BPM_ENGINE_USERNAME`) وصل می‌شود، که فقط اجازه‌ی کار با فرایندها، کارها و پیام‌ها را دارد. نه کاربر می‌سازد و نه Operate را باز می‌کند. کاربر مدیر (`CAMUNDA_ADMIN_USERNAME`) برای Operate و Tasklist و عوض کردن رمزهاست.
- هیچ درگاهی از موتور بیرون نمی‌آید. فقط برنامه با `http://camunda:8080` به آن وصل می‌شود.
- نمونه‌های تمام‌شده‌ی فرایند پس از `CAMUNDA_HISTORY_TTL` از تاریخچه‌ی موتور پاک می‌شوند. پیش‌فرض `P180D` یعنی ۱۸۰ روز است. نمونه‌های باز هیچ‌وقت پاک نمی‌شوند.
- لاگ موتور با `docker compose logs -f camunda` دیده می‌شود. Docker آن را در پنج فایل ۵۰ مگابایتی نگه می‌دارد.
- هر تبادل برنامه با موتور که چیزی را عوض می‌کند (استقرار، شروع فرایند، انجام کار، کار سرویس) و هر تبادل ناموفق، با نام کاربر و یک شناسه‌ی پیگیری در جدول `bpmEvents` و لاگ برنامه (`docker compose logs app`) نوشته می‌شود. داده‌ی فرم و رمز در آن نیست. ردیف‌ها پس از `BPM_EVENTS_RETENTION_DAYS` روز (پیش‌فرض ۹۰) هر شب ساعت ۳ پاک می‌شوند.
- اگر موتور خاموش یا در حال راه‌اندازی باشد، ثبت رکورد خراب نمی‌شود. شروع فرایند و پیام در جدول `bpmOutbox` (صف ارسال) می‌مانند و برنامه آن‌ها را با فاصله‌ی رو به افزایش (از ۵ ثانیه تا ۱۵ دقیقه) دوباره می‌فرستد. گردش‌کار هم منتظر می‌ماند و پس از فرستاده شدن ادامه می‌دهد. پس از `BPM_OUTBOX_MAX_ATTEMPTS` تلاش (پیش‌فرض ۵۰، حدود ۱۱ ساعت)، مورد «ناموفق» می‌شود و منتظر مدیر فنی می‌ماند. موردهای منتظر را این‌طور ببینید:

  ```bash
  docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" "$POSTGRES_DB"' <<'SQL'
  select id, kind, status, "businessKey", attempts, "lastError" from "bpmOutbox" where status in ('pending', 'failed');
  SQL
  ```

  مورد «ناموفق» در فهرست «خطاها»ی صفحه‌ی «پایش و هشدارها» دو دکمه دارد: «فرستادن دوباره» آن را با شمار تلاش صفر به صف برمی‌گرداند، و «کنار گذاشتن» (پس از تأیید) آن را نمی‌فرستد و گردش‌کاری را که منتظرش است ناموفق می‌کند. همین دو کار با API هم هست: `POST /api/bpmOutbox:resend?filterByTk=<id>` یا `bpmOutbox:discard`، با کاربری که تکه‌ی دسترسی `pm.bpm` را دارد.
- سلامت موتور: `docker compose exec camunda wget -q -O - http://localhost:9600/actuator/health`.

### پایش و هشدارها

برنامه هر ۳۰ ثانیه (`BPM_MONITOR_INTERVAL`) موتور را می‌سنجد: پاسخ API و بررسی سلامت Camunda روی `http://camunda:9600/actuator/health` (`BPM_ENGINE_HEALTH_URL`). از کار افتادن و برگشتن موتور یک بار با `engine.down` و `engine.up` در `bpmEvents` نوشته می‌شود. در همان دور، قاعده‌های هشدار جدول `bpmAlertRules` بررسی می‌شوند و هر مشکل یک ردیف در `bpmAlerts` می‌شود که تا رفع مشکل باز می‌ماند:

| نوع (`kind`) | کی هشدار می‌دهد | پیش‌فرض |
|---|---|---|
| `engineDown` | موتور این مدت پاسخ ندهد یا سلامتش UP نباشد | ۲ دقیقه |
| `worker` | کارگر کار سرویس این مدت کاری دریافت نکند، با موتوری که پاسخ می‌دهد | ۵ دقیقه |
| `outbox` | بیش از این تعداد مورد در صف ارسال باشد یا قدیمی‌ترین بیش از این مدت مانده باشد | ۱۰ مورد یا ۱۰ دقیقه |
| `incident` | هر خطای تازه‌ی موتور یا اجرای ناموفق گردش‌کار NocoBase | هر مورد |
| `overdue` | هر نمونه‌ای که مهلت کار بازش گذشته | هر مورد |

هشدارهای تازه‌ی هر نوع در یک دور با یک اعلان به کاربرانِ نقش‌های `roleNames` قاعده (پیش‌فرض `admin`) می‌روند، از کانال‌های `channels` (پیش‌فرض کانال درون‌برنامه‌ی `bpm-alerts` که خود برنامه می‌سازد). رفع موتور، کارگر و صف ارسال هم اعلان «رفع شد» دارد. هر ارسال با `alert.sent` یا `alert.failed` در `bpmEvents` ثبت می‌شود. برای ایمیل، در «تنظیمات > اعلان‌ها» یک کانال ایمیل بسازید و نامش را به قاعده بدهید. کاربران باید ایمیل داشته باشند:

```bash
curl -X POST "https://<سرور>/api/bpmAlertRules:update?filter[kind]=engineDown" \
  -H "Authorization: Bearer <توکن کاربر با pm.bpm>" -H "Content-Type: application/json" \
  -d '{"channels": ["bpm-alerts", "<نام کانال ایمیل>"], "roleNames": ["admin"], "minutes": 2}'
```

تا صفحه‌ی «پایش و هشدارها» بیاید، همین‌ها با API هستند، برای کاربری که تکه‌ی دسترسی `pm.bpm` را دارد:
- `GET /api/bpm:monitor`: سلامت و نسخه‌ی موتور، آخرین دریافت کارگر، شمار صف ارسال، نتیجه‌ی آخرین بازبینی شبانه، حجم پایگاه داده‌ی `camunda` و هشدارهای باز.
- `GET /api/bpm:failures`: خطاهای موتور با فرایند، نمونه، مرحله، پیام و شمار تلاش‌ها، اجراهای ناموفق گردش‌کار در `BPM_FAILURES_DAYS` روز گذشته (پیش‌فرض ۷) با پیوند به اجرا، و موردهای ناموفق صف ارسال.
- `POST /api/bpm:retryIncident` با `{"id": "<شناسه‌ی خطا>", "retries": 1}`: کار سرویس را دوباره امتحان می‌کند و خطا را رفع می‌کند. خطا پس از اجرای موفق از فهرست می‌رود.

متریک Prometheus اختیاری و پیش‌فرض خاموش است. با `BPM_METRICS_KEY` در `.env` روشن می‌شود و با همین کلید خوانده می‌شود:

```yaml
scrape_configs:
  - job_name: persian-erp-bpm
    scheme: https
    metrics_path: /api/bpm:metrics
    authorization: { credentials: <BPM_METRICS_KEY> }
    static_configs: [{ targets: ['<سرور>'] }]
```

متریک‌های خود Camunda روی `http://camunda:9600/actuator/prometheus` است و از شبکه‌ی Docker بیرون نمی‌آید.

### تقویم کاری و مهلت کارها

مهلت کارهای فرایند بر حسب روز و ساعت کاری حساب می‌شود. «تنظیمات ← موتور BPMN ← تقویم کاری» هفته‌ی کاری تقویم پیش‌فرض را دارد: روزهای کاری، ساعت کاری و منطقه‌ی زمانی. نصب تازه با شنبه تا چهارشنبه، ساعت ۸ تا ۱۶ به وقت تهران شروع می‌کند.

تعطیلات رسمی هر سال شمسی را مدیر سامانه در همان صفحه وارد می‌کند. روزهایی که در هفته‌ی کاری نیستند، مثل پنجشنبه و جمعه، لازم نیست. تعطیل تازه بدون استقرار دوباره‌ی فرایند همان لحظه برای کارهای تازه حساب می‌شود، و مهلت کارهای باز چند ثانیه بعد با آن به‌روز می‌شود.

مهلت هر مرحله را فرایند می‌دهد، در ستون `deadlines` ردیف آن در `bpmProcesses`: شناسه‌ی مرحله و مدت آن. شناسه‌ی مرحله در فرایند موتور، شناسه‌ی عنصر کار در مدل BPMN است و در گردش‌کار NocoBase، کلید نود. مدت مثل `P2D` برای ۲ روز کاری، `PT4H` برای ۴ ساعت کاری یا `P1DT4H` است. مرحله‌ای که در `deadlines` نیست مهلت خود مدل را نگه می‌دارد، که مدت تقویمی است. تا فرم آن در طراحی فرایند بیاید، این ستون با API پر می‌شود، با کاربری که تکه‌ی دسترسی `pm.bpm` را دارد. شناسه‌ی هر فرایند را `GET /api/bpmProcesses:list` می‌دهد:

```bash
curl -X POST "https://<سرور>/api/bpmProcesses:update?filterByTk=<شناسه‌ی فرایند>" \
  -H "Authorization: Bearer <توکن کاربر با pm.bpm>" -H "Content-Type: application/json" \
  -d '{"deadlines": {"approve": "P2D", "approveFinance": "P2D"}}'
```

برنامه مهلت هر کار را در موتور هم می‌نویسد، پس Tasklist موتور همان مهلت را نشان می‌دهد. هر نوشتن با `task.deadline` در `bpmEvents` ثبت می‌شود. فرایندی که هفته‌ی کاری دیگری دارد، تقویم خودش را با `POST /api/bpmCalendars:create` می‌گیرد (`{"title": "...", "workingDays": [1, 2, 3, 4, 5], "workStart": "09:00", "workEnd": "17:00", "timeZone": "Europe/Berlin"}`، روزها با ۰ برای یکشنبه تا ۶ برای شنبه) و شناسه‌ی آن در `calendarId` فرایند می‌رود. تعطیلات خاص آن تقویم با `bpmHolidays:create` و `calendarId` ثبت می‌شوند.

### کارتابل در مرکز کارها

کارهای موتور در مرکز کارهای خود NocoBase (نشان تیک بالای صفحه) زبانه‌ی «کارهای فرایند» دارند، کنار کارهای گردش‌کار NocoBase، و شمارنده‌ی بالای صفحه هر دو را می‌شمارد. هر کاربر کارهای سپرده به خودش و کارهای بی‌مسئول گروه‌هایش (نقش‌هایش) را می‌بیند. کار گروهی را یکی از اعضا با «برداشتن کار» برمی‌دارد و می‌تواند «پس دادن» بزند. برچسب مهلت سبز است، کمتر از ۲۴ ساعت مانده زرد و پس از مهلت قرمز. این آستانه را `BPM_TASK_RISK_HOURS` در `.env` عوض می‌کند.

مرحله‌ای که فرمش در مدل BPMN به فرم NocoBase اشاره کند (`zeebe:formDefinition` با `externalReference`، یا `camunda:formKey` در Operaton)، رکورد کسب‌وکار را در همان کار ویرایش می‌کند. نشانی فرم این شکل را دارد، تا طراح فرایند آن را بسازد:

```text
nocobase:purchase_requests?fields=title,amount,description&required=description&readonly=title&decisions=approved:boolean!:تأیید
```

`fields` فیلدهای فرم به ترتیب، `required` فیلدهای الزامی و `readonly` فیلدهای فقط‌خواندنی‌اند. `decisions` متغیرهایی است که به موتور می‌روند، هر کدام `نام:نوع` با `!` برای الزامی و برچسب دلخواه، جدا با `;`. نوع‌ها `string`، `long`، `boolean`، `date` و `enum=الف|ب` هستند. رکورد همان رکورد نمونه است (`businessId` مثل `purchase_requests:12`). ثبت فرم، رکورد را ذخیره و فقط تصمیم‌ها را به موتور می‌فرستد. اگر موتور نپذیرد، رکورد هم ذخیره نمی‌شود.

### Operate و Tasklist

ابزار خود موتور برای دیدن نمونه‌ها و کارها و رفع خطا، فقط برای مدیر فنی است. چون درگاه موتور بیرون نیست، با تونل SSH باز می‌شود. اول روی سرور نشانی موتور را در شبکه‌ی Docker بگیرید:

```bash
cd /opt/persian-erp
docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(docker compose ps -q camunda)"
```

سپس روی رایانه‌ی خودتان تونل را باز کنید (`<نشانی>` خروجی دستور بالاست) و `http://localhost:8088/operate` را در مرورگر باز کنید. نام کاربر و رمز، `CAMUNDA_ADMIN_USERNAME` و `CAMUNDA_ADMIN_PASSWORD` در `.env` است.

```bash
ssh -N -L 8088:<نشانی>:8080 <کاربر>@<سرور>
```

### عوض کردن رمزهای موتور

موتور دو کاربرش را فقط بار اول از `.env` می‌سازد. پس برای عوض کردن رمز، اول رمز را با کاربر مدیر در خود موتور عوض کنید و بعد در `.env`. رمز تازه چند ثانیه بعد کار می‌کند. `<رمز تازه>` را با رمز تازه عوض کنید.

رمز کاربر سرویس:

```bash
cd /opt/persian-erp
NEW='<رمز تازه>'
docker compose exec -T -e NEW="$NEW" camunda sh -c 'u="$CAMUNDA_SECURITY_INITIALIZATION_USERS_0_USERNAME"; wget -q -O - --method=PUT --header="Content-Type: application/json" --body-data="{\"password\":\"$NEW\",\"name\":\"NocoBase\",\"email\":\"nocobase@example.com\"}" --user "$CAMUNDA_SECURITY_INITIALIZATION_USERS_1_USERNAME" --password "$CAMUNDA_SECURITY_INITIALIZATION_USERS_1_PASSWORD" --auth-no-challenge "http://localhost:8080/v2/users/$u"'
sed -i "s/^BPM_ENGINE_PASSWORD=.*/BPM_ENGINE_PASSWORD=$NEW/" .env
docker compose up -d
```

رمز کاربر مدیر:

```bash
cd /opt/persian-erp
NEW='<رمز تازه>'
docker compose exec -T -e NEW="$NEW" camunda sh -c 'u="$CAMUNDA_SECURITY_INITIALIZATION_USERS_1_USERNAME"; wget -q -O - --method=PUT --header="Content-Type: application/json" --body-data="{\"password\":\"$NEW\",\"name\":\"Camunda admin\",\"email\":\"admin@example.com\"}" --user "$u" --password "$CAMUNDA_SECURITY_INITIALIZATION_USERS_1_PASSWORD" --auth-no-challenge "http://localhost:8080/v2/users/$u"'
sed -i "s/^CAMUNDA_ADMIN_PASSWORD=.*/CAMUNDA_ADMIN_PASSWORD=$NEW/" .env
docker compose up -d
```

رمز `CAMUNDA_DB_PASSWORD` را فقط در `.env` عوض کنید و `docker compose up -d` بزنید. `camunda-init` رمز کاربر پایگاه داده را با آن یکی می‌کند.

## پشتیبان‌گیری

این دستورها یک فایل پشتیبان با تاریخ ساخت در پوشه‌ی `backups` می‌سازند. برنامه در این مدت کار می‌کند.

```bash
cd /opt/persian-erp
mkdir -p backups
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > backups/db.dump
tar czf "backups/persian-erp-$(date +%Y%m%d-%H%M).tar.gz" --exclude=storage/db .env backups/db.dump storage
rm backups/db.dump
```

فایل `tar.gz` را به جای دیگری (سرور دیگر یا فضای ابری) منتقل کنید. پشتیبانی که روی همان سرور بماند، با خراب شدن سرور از دست می‌رود. برای پشتیبان‌گیری خودکار شبانه، این دستورها را در یک فایل بگذارید و با `cron` اجرا کنید.

### پشتیبان با موتور فرایند

اگر موتور فرایند روشن است، پوشه‌ی `storage/camunda` و پایگاه داده‌ی `camunda` باید از یک لحظه باشند. پس موتور در زمان پشتیبان‌گیری چند ده ثانیه خاموش می‌شود. در این مدت شروع فرایند و کارتابل پیام «موتور در دسترس نیست» می‌دهند، پس پشتیبان را در ساعت کم‌کار بگیرید. این دستورها جای دستورهای بالا را می‌گیرند:

```bash
cd /opt/persian-erp
mkdir -p backups
docker compose stop camunda
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > backups/db.dump
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc camunda' > backups/camunda.dump
tar czf "backups/persian-erp-$(date +%Y%m%d-%H%M).tar.gz" --exclude=storage/db .env backups/db.dump backups/camunda.dump storage
docker compose start camunda
rm backups/db.dump backups/camunda.dump
```

موتور با `docker compose stop` مرتب بسته می‌شود، پس چیزی از کارهای باز از دست نمی‌رود. Camunda روش پشتیبان بدون خاموشی هم دارد که به فضای ذخیره‌ی پشتیبان (S3 یا مانند آن) نیاز دارد ([راهنمای Camunda](https://docs.camunda.io/docs/self-managed/operational-guides/backup-restore/rdbms/rdbms-backup/)). برای یک سرور، روش بالا ساده‌تر است.

### بازگردانی

روی سرور تازه (یا پس از پاک کردن نصب قبلی)، فایل پشتیبان را در `/opt/persian-erp` بگذارید. سپس `<file>` را با نام آن عوض کنید:

```bash
cd /opt/persian-erp
curl -fsSLO https://raw.githubusercontent.com/baryuc40-collab/persian-erp/main/docker/docker-compose.yml
tar xzf <file>.tar.gz
docker compose up -d postgres
docker compose exec -T postgres sh -c 'until pg_isready -q -h localhost; do sleep 1; done'
docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner' < backups/db.dump
docker compose up -d
```

`.env` از پشتیبان برمی‌گردد، پس `APP_KEY` و رمزها همان قبلی‌اند و کاربران با همان رمزها وارد می‌شوند.

اگر پشتیبان موتور فرایند دارد (`backups/camunda.dump`)، پیش از آخرین `docker compose up -d` پایگاه داده‌ی موتور را هم برگردانید:

```bash
docker compose run --rm camunda-init
docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d camunda --clean --if-exists' < backups/camunda.dump
```

پوشه‌ی `storage/camunda` با `tar` برگشته است. نمونه‌های باز فرایند و کارهایشان همان‌اند که در لحظه‌ی پشتیبان بودند.

## ارتقا

هر انتشار تازه در [صفحه‌ی انتشارها](https://github.com/baryuc40-collab/persian-erp/releases) یادداشتی دارد که می‌گوید چه چیزی عوض شده است. پیش از ارتقا پشتیبان بگیرید (بخش بالا). سپس `IMAGE_TAG` را در `.env` به نسخه‌ی تازه عوض کنید:

```bash
cd /opt/persian-erp
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=<نسخه‌ی تازه>/' .env
docker compose pull app
docker compose up -d
docker compose logs -f app
```

برنامه هنگام بالا آمدن پایگاه داده را خودش ارتقا می‌دهد و داده‌ها می‌مانند. اگر ارتقا شکست خورد، `IMAGE_TAG` قبلی را برگردانید و پشتیبان را بازگردانید. نسخه‌ی پایین‌تر روی پایگاه داده‌ی ارتقایافته اجرا نمی‌شود.

### ارتقای موتور فرایند

نسخه‌ی Camunda در فایل `docker-compose.yml` است و با فایل تازه عوض می‌شود. یادداشت انتشار می‌گوید که نسخه‌ی موتور عوض شده یا نه. Camunda نسخه‌ی فرعی را فقط یکی‌یکی ارتقا می‌دهد، مثلاً 8.10 به 8.11، و برگشت به نسخه‌ی پایین‌تر ندارد ([سازگاری نسخه‌ها](https://docs.camunda.io/docs/self-managed/components/orchestration-cluster/core-settings/concepts/version-compatibility)). اگر از چند انتشار عقب‌اید و یادداشت‌ها بیش از یک ارتقای نسخه‌ی فرعی موتور دارند، انتشارها را به‌ترتیب نصب کنید. پیش از ارتقا پشتیبان بگیرید، سپس:

```bash
cd /opt/persian-erp
curl -fsSLO https://raw.githubusercontent.com/baryuc40-collab/persian-erp/main/docker/docker-compose.yml
docker compose pull camunda
docker compose up -d
```

موتور هنگام بالا آمدن جدول‌های پایگاه داده‌ی `camunda` را خودش ارتقا می‌دهد.

## افزودن به NocoBase موجود

اگر NocoBase رسمی را از قبل دارید، لازم نیست ایمیج فارسی را نصب کنید. فقط پلاگین را اضافه کنید:

1. از [صفحه‌ی انتشارها](https://github.com/baryuc40-collab/persian-erp/releases) فایل `plugin-fa-<نسخه>.tgz` را دانلود کنید. نسخه‌ی NocoBase در نام انتشار باید با نسخه‌ی NocoBase شما یکی باشد.
2. در NocoBase به «Plugin manager» بروید. دکمه‌ی «Add & update» را بزنید و فایل را بارگذاری کنید. NocoBase شما هنوز انگلیسی است، پس نام‌ها انگلیسی‌اند.
3. پلاگین «فارسی‌سازی» (Persian localization) را فعال کنید.
4. در «System settings» زبان «فارسی» را به «Enabled languages» اضافه کنید و آن را زبان پیش‌فرض کنید. از این پس نام‌ها فارسی‌اند: «مدیریت پلاگین‌ها» و «تنظیمات سیستم».

کاربران می‌توانند از منوی کاربری، زبان، تقویم (جلالی یا میلادی) و ارقام (فارسی یا لاتین) را برای خودشان عوض کنند.
