import { Browser, expect, Locator, Page, test } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { Api, apiAs, enablePersian, openAs } from '../helpers';
import { removeImportedModule } from '../modules/remove-module';

// The purchase request of the BPMN proof of concept (STORY-083), end to end against a real engine: the «درخواست
// خرید» module and the model bpmn/purchase-request.bpmn with its forms on Camunda 8 (STORY-092), which the module
// carries (Operaton takes no Camunda forms, so this runs on Camunda 8 only). A requester writes a request, sees no
// task and cannot decide it; the purchase manager approves one request and rejects another in the Persian task inbox (STORY-082); the
// service tasks of the process write «سفارش داده شد» and «ردشده» back on the requests (STORY-081). After the order
// the purchase storekeeper confirms the delivery, or sends a short one to the manager's follow-up (STORY-108).
// Runs only where plugin-bpm and the engine are up (the "E2E (BPMN)" CI job sets BPM_E2E=1).

test.describe.configure({ mode: 'serial' });
test.skip(!process.env.BPM_E2E, 'Needs plugin-bpm and a BPMN engine (BPM_E2E=1)');

// The module carries the Camunda 8 model and its forms, and its import deploys them (STORY-106); nothing is deployed
// by hand here.
const FILE = path.resolve(__dirname, '../../modules/purchase/purchase.erp-module.json');
const COLLECTION = 'purchase_requests';
const PASSWORD = 'Purchase-e2e-123';
const REQUESTER = { email: 'requester@purchase.e2e', nickname: 'کارمند خرید', roles: ['purchase_requester'] };
const MANAGER = { email: 'manager@purchase.e2e', nickname: 'مدیر خرید', roles: ['purchase_manager'] };
const FINANCE = { email: 'finance@purchase.e2e', nickname: 'مدیر مالی', roles: ['purchase_finance'] };
const STOREKEEPER = { email: 'storekeeper@purchase.e2e', nickname: 'انباردار', roles: ['purchase_storekeeper'] };
const USERS = [REQUESTER, MANAGER, FINANCE, STOREKEEPER];

const query = (filter: object) => `paginate=false&filter=${encodeURIComponent(JSON.stringify(filter))}`;
const run = Date.now().toString(36);
// The block card renders its title with a leading space, and a regular expression sees the text as it is.
const INBOX_TITLE = /^\s*کارتابل\s*$/;

test.beforeAll(async ({ playwright, baseURL }) => {
  const api = await apiAs(playwright, baseURL as string);
  await enablePersian(api);
  // A fresh install imports the file, which deploys the model; a local rerun finds the module already there.
  if (!(await api.call(`erpModules:list?${query({ key: 'purchase' })}`)).length) {
    const result = await api.call('erpModules:import', JSON.parse(fs.readFileSync(FILE, 'utf8')));
    expect(result).toMatchObject({
      key: 'purchase',
      roles: ['purchase_finance', 'purchase_manager', 'purchase_requester', 'purchase_storekeeper'],
      processes: [{ builder: 'camunda', key: 'purchase_request' }],
    });
  }
  for (const user of USERS) {
    if (!(await api.call(`users:list?${query({ email: user.email })}`)).length) {
      await api.call('users:create', { ...user, password: PASSWORD });
    }
  }
  await api.request.dispose();
});

test.afterAll(async ({ playwright, baseURL }) => {
  const api = await apiAs(playwright, baseURL as string);
  for (const user of await api.call(`users:list?${query({ email: { $in: USERS.map((u) => u.email) } })}`)) {
    await api.call(`users:destroy?filterByTk=${user.id}`);
  }
  await removeImportedModule(api, JSON.parse(fs.readFileSync(FILE, 'utf8')));
  await api.request.dispose();
});

async function signIn(page: Page, email: string) {
  await page.addInitScript(() => localStorage.setItem('NOCOBASE_LOCALE', 'fa-IR'));
  await page.goto('/signin');
  await page.locator('input[type="password"]').waitFor();
  await page.locator('input:not([type="password"])').first().fill(email);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'));
}

async function openMenu(page: Page, item: string) {
  await page.goto('/admin');
  await page.locator('.ant-layout-header').getByText('خرید', { exact: true }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

async function writeRequest(page: Page, title: string, amount: string) {
  await page.getByRole('button', { name: /افزودن/ }).click();
  const form = page.locator('form').last();
  // The labels of a modern form are not tied to their inputs, so an input is found by its form item's label.
  const input = (label: string) =>
    form
      .locator('.ant-form-item', { has: page.locator('label', { hasText: new RegExp(`^\\s*${label}\\s*:?\\s*$`) }) })
      .locator('input, textarea')
      .first();
  await input('شرح کالا').fill(title);
  await input('مبلغ').fill(amount);
  await input('توضیح').fill('برای واحد مالی');
  const created = page.waitForResponse((res) => res.url().includes(`${COLLECTION}:create`));
  await form.getByRole('button', { name: 'ثبت' }).click();
  expect((await created).ok()).toBeTruthy();
}

// The process starts after the record is saved and a service task runs on the next poll, so both can take a moment.
async function eventually(check: () => Promise<void>) {
  await expect(check).toPass({ timeout: 30 * 1000 });
}

async function inboxRow(page: Page, title: string): Promise<Locator> {
  // The requests page opened before stays in the document with its own table and refresh button, so both are looked
  // for inside the inbox block.
  // «کارتابل» is also the name of NocoBase's own task center and part of the page title, so the block is found by its
  // card title.
  const inbox = page
    .locator('.ant-card')
    .filter({ has: page.locator('.ant-card-head-title', { hasText: INBOX_TITLE }) });
  const row = inbox.locator('tr', { hasText: title });
  await eventually(async () => {
    await inbox.getByRole('button', { name: 'تازه‌سازی' }).click();
    await expect(row).toBeVisible({ timeout: 2000 });
  });
  return row;
}

async function statusOf(api: Api, title: string) {
  const res = await api.request.get(`/api/${COLLECTION}:list?${query({ title })}`, {
    headers: { ...api.headers, 'X-Role': 'root' },
  });
  return (await res.json()).data[0]?.status;
}

test('a purchase request is approved or rejected by the purchase manager', async ({ browser, playwright, baseURL }) => {
  test.setTimeout(300 * 1000);
  const api = await apiAs(playwright, baseURL as string);
  const approved = `لپ‌تاپ ${run}`;
  const rejected = `مبل ${run}`;

  const requester = await browser.newPage();
  await signIn(requester, REQUESTER.email);
  await openMenu(requester, 'درخواست‌های خرید');
  await writeRequest(requester, approved, '45000000');
  await writeRequest(requester, rejected, '120000000');
  const requests = requester.locator('.ant-table-tbody tr.ant-table-row');
  await expect(requests.filter({ hasText: approved })).toContainText('در انتظار تأیید');

  // The requester has no role of the task: nothing in the inbox, and deciding through the API is refused.
  await openMenu(requester, 'کارتابل خرید');
  await expect(requester.locator('.ant-card-head-title', { hasText: INBOX_TITLE })).toBeVisible();
  await expect(requester.getByText('کاری برای شما نیست')).toBeVisible();

  const manager = await browser.newPage();
  await signIn(manager, MANAGER.email);
  await openMenu(manager, 'کارتابل خرید');
  const row = await inboxRow(manager, approved);
  await expect(row).toContainText('درخواست خرید');

  const managerToken = await manager.evaluate(() => localStorage.getItem('NOCOBASE_TOKEN'));
  const tasks = await (
    await api.request.get('/api/bpmTasks:list', { headers: { Authorization: `Bearer ${managerToken}` } })
  ).json();
  const taskId = tasks.data.find((t: { record: { title: string } | null }) => t.record?.title === approved).id;
  const requesterToken = await requester.evaluate(() => localStorage.getItem('NOCOBASE_TOKEN'));
  const refused = await api.request.post(`/api/bpmTasks:complete?filterByTk=${taskId}`, {
    headers: { Authorization: `Bearer ${requesterToken}` },
    data: { approved: true },
  });
  expect(refused.status()).toBe(403);

  // Approve the first request.
  await row.getByRole('button', { name: 'تأیید مدیر' }).click();
  const drawer = manager.getByRole('dialog');
  await expect(drawer.getByText(approved)).toBeVisible();
  await expect(drawer.getByText('شرح کالا')).toBeVisible();
  await drawer.locator('#approved').getByText('بله', { exact: true }).click();
  await drawer.locator('textarea').fill('از تأمین‌کننده‌ی همیشگی بخرید');
  await drawer.getByRole('button', { name: 'ثبت', exact: true }).click();
  await expect(manager.getByText('کار انجام شد')).toBeVisible();

  // Reject the second.
  await (await inboxRow(manager, rejected)).getByRole('button', { name: 'تأیید مدیر' }).click();
  await expect(drawer.getByText(rejected)).toBeVisible();
  await drawer.locator('#approved').getByText('خیر', { exact: true }).click();
  await drawer.getByRole('button', { name: 'ثبت', exact: true }).click();
  await expect(manager.getByText('کار انجام شد').last()).toBeVisible();

  await eventually(async () => expect(await statusOf(api, approved)).toBe('ordered'));
  await eventually(async () => expect(await statusOf(api, rejected)).toBe('rejected'));

  // The requester sees the decisions on their own requests.
  await openMenu(requester, 'درخواست‌های خرید');
  await expect(requests.filter({ hasText: approved })).toContainText('سفارش داده شد');
  await expect(requests.filter({ hasText: rejected })).toContainText('ردشده');
});

test('a large purchase request needs finance approval too, before it is ordered (STORY-107)', async ({
  browser,
  playwright,
  baseURL,
}) => {
  test.setTimeout(300 * 1000);
  const api = await apiAs(playwright, baseURL as string);
  const title = `سرور ${run}`;

  const requester = await browser.newPage();
  await signIn(requester, REQUESTER.email);
  await openMenu(requester, 'درخواست‌های خرید');
  await writeRequest(requester, title, '60000000');

  const manager = await browser.newPage();
  await signIn(manager, MANAGER.email);
  await openMenu(manager, 'کارتابل خرید');
  const managerDrawer = manager.getByRole('dialog');
  await (await inboxRow(manager, title)).getByRole('button', { name: 'تأیید مدیر' }).click();
  await expect(managerDrawer.getByText(title)).toBeVisible();
  await managerDrawer.locator('#approved').getByText('بله', { exact: true }).click();
  await managerDrawer.getByRole('button', { name: 'ثبت', exact: true }).click();
  await expect(manager.getByText('کار انجام شد')).toBeVisible();
  // Not ordered yet: still waiting on the finance manager.
  expect(await statusOf(api, title)).toBe('pending');

  const finance = await browser.newPage();
  await signIn(finance, FINANCE.email);
  await openMenu(finance, 'کارتابل خرید');
  const financeDrawer = finance.getByRole('dialog');
  await (await inboxRow(finance, title)).getByRole('button', { name: 'تأیید مالی' }).click();
  await expect(financeDrawer.getByText(title)).toBeVisible();
  await financeDrawer.locator('#approved').getByText('بله', { exact: true }).click();
  await financeDrawer.getByRole('button', { name: 'ثبت', exact: true }).click();
  await expect(finance.getByText('کار انجام شد')).toBeVisible();

  await eventually(async () => expect(await statusOf(api, title)).toBe('ordered'));
  await openMenu(requester, 'درخواست‌های خرید');
  const ordered = requester.locator('.ant-table-tbody tr.ant-table-row').filter({ hasText: title });
  await expect(ordered).toContainText('سفارش داده شد');
  // A decided request can no longer be canceled, so its row has no «لغو درخواست».
  await expect(ordered.getByRole('button', { name: 'لغو درخواست' })).toHaveCount(0);
});

test('a requester cancels a still-pending purchase request (STORY-107)', async ({ browser, playwright, baseURL }) => {
  test.setTimeout(300 * 1000);
  const api = await apiAs(playwright, baseURL as string);
  const title = `صندلی ${run}`;

  const requester = await browser.newPage();
  await signIn(requester, REQUESTER.email);
  await openMenu(requester, 'درخواست‌های خرید');
  await writeRequest(requester, title, '8000000');
  const row = requester.locator('.ant-table-tbody tr.ant-table-row').filter({ hasText: title });
  await expect(row).toContainText('در انتظار تأیید');

  const manager = await browser.newPage();
  await signIn(manager, MANAGER.email);
  await openMenu(manager, 'کارتابل خرید');
  await expect(await inboxRow(manager, title)).toContainText('درخواست خرید');

  await row.getByRole('button', { name: 'لغو درخواست' }).click();
  // The button asks first, then only stamps the time of the ask; the collection-trigger workflow that sends the
  // cancel message and the service task that writes «لغوشده» back run after it.
  const confirm = requester.getByRole('dialog').filter({ hasText: 'این درخواست خرید لغو شود؟' });
  const updated = requester.waitForResponse((res) => res.url().includes(`${COLLECTION}:update`));
  await confirm.getByRole('button', { name: 'تأیید' }).click();
  expect((await updated).ok()).toBeTruthy();
  // The table's own «تازه‌سازی» does not pick up the new status on an already-mounted row, so, as with the approved
  // and rejected requests above, the page is opened again.
  await eventually(async () => {
    await openMenu(requester, 'درخواست‌های خرید');
    await expect(row).toContainText('لغوشده');
  });
  expect(await statusOf(api, title)).toBe('canceled');
  await expect(row.getByRole('button', { name: 'لغو درخواست' })).toHaveCount(0);

  // The manager's own task for it is gone: canceled before any decision.
  const inbox = manager
    .locator('.ant-card')
    .filter({ has: manager.locator('.ant-card-head-title', { hasText: INBOX_TITLE }) });
  await eventually(async () => {
    await inbox.getByRole('button', { name: 'تازه‌سازی' }).click();
    await expect(inbox.locator('tr', { hasText: title })).toHaveCount(0);
  });
});

/** Writes a small request as the requester and has the manager approve it, so it is ordered. */
async function orderRequest(browser: Browser, api: Api, title: string) {
  const requester = await browser.newPage();
  await signIn(requester, REQUESTER.email);
  await openMenu(requester, 'درخواست‌های خرید');
  await writeRequest(requester, title, '9000000');

  const manager = await browser.newPage();
  await signIn(manager, MANAGER.email);
  await openMenu(manager, 'کارتابل خرید');
  const drawer = manager.getByRole('dialog');
  await (await inboxRow(manager, title)).getByRole('button', { name: 'تأیید مدیر' }).click();
  await expect(drawer.getByText(title)).toBeVisible();
  await drawer.locator('#approved').getByText('بله', { exact: true }).click();
  await drawer.getByRole('button', { name: 'ثبت', exact: true }).click();
  await expect(manager.getByText('کار انجام شد')).toBeVisible();
  await eventually(async () => expect(await statusOf(api, title)).toBe('ordered'));
  return { requester, manager };
}

/** Opens the storekeeper's «تأیید تحویل کالا» of a request and records whether it arrived whole. */
async function confirmDelivery(storekeeper: Page, title: string, whole: boolean, note: string) {
  await openMenu(storekeeper, 'کارتابل خرید');
  await (await inboxRow(storekeeper, title)).getByRole('button', { name: 'تأیید تحویل کالا' }).click();
  const drawer = storekeeper.getByRole('dialog');
  await expect(drawer.getByText(title)).toBeVisible();
  await drawer
    .locator('#received')
    .getByText(whole ? 'بله' : 'خیر', { exact: true })
    .click();
  await drawer.locator('textarea').fill(note);
  await drawer.getByRole('button', { name: 'ثبت', exact: true }).click();
  await expect(storekeeper.getByText('کار انجام شد').last()).toBeVisible();
}

test('the storekeeper confirms an ordered request arrived whole, and it is received (STORY-108)', async ({
  browser,
  playwright,
  baseURL,
}) => {
  test.setTimeout(300 * 1000);
  const api = await apiAs(playwright, baseURL as string);
  const title = `کیبورد ${run}`;
  const { requester } = await orderRequest(browser, api, title);

  const storekeeper = await browser.newPage();
  await signIn(storekeeper, STOREKEEPER.email);
  await confirmDelivery(storekeeper, title, true, 'رسید انبار ۱۲۳');

  await eventually(async () => expect(await statusOf(api, title)).toBe('received'));
  await openMenu(requester, 'درخواست‌های خرید');
  const row = requester.locator('.ant-table-tbody tr.ant-table-row').filter({ hasText: title });
  await expect(row).toContainText('تحویل‌شده');
  await expect(row.getByRole('button', { name: 'لغو درخواست' })).toHaveCount(0);
});

test('a short delivery goes to the purchase manager to follow up, then back to the storekeeper (STORY-108)', async ({
  browser,
  playwright,
  baseURL,
}) => {
  test.setTimeout(300 * 1000);
  const api = await apiAs(playwright, baseURL as string);
  const title = `کاغذ ${run}`;
  const { manager } = await orderRequest(browser, api, title);

  const storekeeper = await browser.newPage();
  await signIn(storekeeper, STOREKEEPER.email);
  await confirmDelivery(storekeeper, title, false, 'دو بسته کم است');

  // The manager follows it up with the supplier; the note is required. The request stays ordered meanwhile.
  await openMenu(manager, 'کارتابل خرید');
  await (await inboxRow(manager, title)).getByRole('button', { name: 'پیگیری مغایرت با تأمین‌کننده' }).click();
  const drawer = manager.getByRole('dialog');
  await expect(drawer.getByText(title)).toBeVisible();
  expect(await statusOf(api, title)).toBe('ordered');
  await drawer.locator('textarea').fill('تأمین‌کننده کسری را فردا می‌فرستد');
  await drawer.getByRole('button', { name: 'ثبت', exact: true }).click();
  await expect(manager.getByText('کار انجام شد').last()).toBeVisible();

  // «تأیید تحویل کالا» is open for the storekeeper again.
  await confirmDelivery(storekeeper, title, true, 'کسری رسید');
  await eventually(async () => expect(await statusOf(api, title)).toBe('received'));
});

test('a process manager opens the page of a request, gives its task to someone else and cancels it (STORY-098)', async ({
  browser,
  playwright,
  baseURL,
}) => {
  test.setTimeout(300 * 1000);
  const api = await apiAs(playwright, baseURL as string);
  const title = `میز ${run}`;
  // The instances of a process are kept once it is in the process list (STORY-095).
  if (!(await api.call(`bpmProcesses:list?${query({ builder: 'camunda', key: 'purchase_request' })}`)).length) {
    await api.call('bpmProcesses:create', { builder: 'camunda', key: 'purchase_request', title: 'درخواست خرید' });
  }
  // A process manager: the settings of the engine and the snippet «manage instances».
  const role = `process_manager_${run}`;
  const pm = { email: `pm-${run}@purchase.e2e`, nickname: 'مدیر فرایند', roles: [role] };
  await api.call('roles:create', { name: role, title: 'مدیر فرایند', snippets: ['pm.bpm', 'pm.bpm.instances'] });
  await api.call('users:create', { ...pm, password: PASSWORD });

  const requester = await browser.newPage();
  await signIn(requester, REQUESTER.email);
  await openMenu(requester, 'درخواست‌های خرید');
  await writeRequest(requester, title, '9000000');
  const record = (await api.call(`${COLLECTION}:list?${query({ title })}`))[0];
  const businessKey = `${COLLECTION}:${record.id}`;
  const instance = await expect
    .poll(async () => (await api.call(`bpmInstances:list?${query({ businessKey })}`))[0]?.currentStepId, {
      timeout: 60 * 1000,
    })
    .toBe('approve')
    .then(async () => (await api.call(`bpmInstances:list?${query({ businessKey })}`))[0]);

  const page = await browser.newPage();
  await signIn(page, pm.email);
  await page.goto(`/admin/settings/bpm/instances?id=${instance.id}`);
  const view = page.getByTestId('bpm-instance-page');
  await expect(view.getByTestId('bpm-instance-status')).toHaveText('در جریان');
  // Done green, current blue, the rest grey.
  const diagram = view.getByTestId('bpm-instance-diagram');
  await expect(diagram.locator('[data-element="start"]')).toHaveAttribute('data-state', 'done');
  await expect(diagram.locator('[data-element="approve"]')).toHaveAttribute('data-state', 'current');
  await expect(diagram.locator('[data-element="order"]')).toHaveAttribute('data-state', 'none');
  const history = view.getByTestId('bpm-instance-history');
  await expect(history).toContainText('کارمند خرید آن را شروع کرد');
  await expect(history).toContainText('منتظر «تأیید مدیر»');
  await expect(view.getByTestId('bpm-instance-log')).toContainText('شروع نمونه');

  // Give the manager's task to the finance manager.
  await view.locator('[data-action="assign"]').click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('.ant-form-item', { hasText: 'واگذاری به' }).locator('.ant-select').click();
  await page.keyboard.type('مدیر مالی');
  await page.locator('.ant-select-item-option', { hasText: 'مدیر مالی' }).click();
  await dialog.locator('textarea').fill('مدیر خرید در مرخصی است');
  await dialog.getByRole('button', { name: 'تأیید' }).click();
  await expect(history).toContainText('مدیر فرایند «تأیید مدیر» را به مدیر مالی واگذار کرد');
  await expect(history).toContainText('دلیل: مدیر خرید در مرخصی است');

  // Cancel it with a reason: in the engine, in the history and in the connection log.
  await view.locator('[data-action="cancel"]').click();
  await dialog.locator('textarea').fill('درخواست تکراری است');
  await dialog.getByRole('button', { name: 'تأیید' }).click();
  await expect(view.getByTestId('bpm-instance-status')).toHaveText('لغوشده');
  await expect(history).toContainText('مدیر فرایند آن را لغو کرد');
  await expect(view.getByTestId('bpm-instance-log')).toContainText('لغوشده');
  const [canceled] = await api.call(
    `bpmEvents:list?${query({ instanceId: instance.instanceId, event: 'instance.cancel' })}`,
  );
  expect(canceled).toMatchObject({ status: 'ok', detail: { reason: 'درخواست تکراری است' } });
  expect(canceled.correlationId).toBeTruthy();
  await eventually(async () =>
    expect((await api.call(`bpmInstances:get?filterByTk=${instance.id}`)).status).toBe('canceled'),
  );

  for (const user of await api.call(`users:list?${query({ email: pm.email })}`)) {
    await api.call(`users:destroy?filterByTk=${user.id}`);
  }
  await api.call(`roles:destroy?filterByTk=${role}`);
  await api.request.dispose();
});

test('an approval left open reminds the users of its role, and stays open (STORY-108)', async ({
  playwright,
  baseURL,
}) => {
  test.setTimeout(180 * 1000);
  const api = await apiAs(playwright, baseURL as string);
  // Characters a message template would escape have to arrive as they were typed.
  const title = `مانیتور 24" & کابل ${run}`;
  const as = async (email: string) => {
    const signedIn = await api.request.post('/api/auth:signIn', {
      headers: { 'X-Authenticator': 'basic' },
      data: { account: email, password: PASSWORD },
    });
    const headers = { Authorization: `Bearer ${(await signedIn.json()).data.token}` };
    return async (action: string, data?: unknown) => {
      const res = await api.request.post(`/api/${action}`, { headers, data });
      expect(res.ok(), `${action}: ${await res.text()}`).toBeTruthy();
      return (await res.json()).data;
    };
  };
  const [requester, manager, finance] = await Promise.all([REQUESTER, MANAGER, FINANCE].map((u) => as(u.email)));
  type Call = typeof manager;
  const taskOf = async (call: Call) => {
    let task: { id: string; name: string } | undefined;
    await eventually(async () => {
      task = (await call('bpmTasks:list')).find((t: { record: { title: string } | null }) => t.record?.title === title);
      expect(task).toBeTruthy();
    });
    return task as { id: string; name: string };
  };
  const reminders = async (call: Call) =>
    (await call('myInAppMessages:list?limit=100')).messages.filter(
      (m: { content: string }) => m.content === `درخواست خرید «${title}» منتظر تأیید شماست`,
    ).length;

  // The module starts the process with the two days of the model. So this request is decided first, and then a workflow
  // of the test starts the process for it again with a reminder after two seconds.
  const { id } = await requester(`${COLLECTION}:create`, { title, amount: '1000' });
  await manager(`bpmTasks:complete?filterByTk=${(await taskOf(manager)).id}`, { approved: false });
  await eventually(async () => {
    const instances = await api.call(`bpmInstances:list?${query({ recordId: String(id) })}`);
    expect(instances.map((i: { status: string }) => i.status)).toEqual(['completed']);
  });
  const workflow = await api.call('workflows:create', {
    title: `یادآوری زود ${run}`,
    type: 'collection',
    enabled: true,
    config: { mode: 2, collection: COLLECTION, changed: ['description'] },
  });
  try {
    await api.call(`workflows/${workflow.id}/nodes:create`, {
      type: 'bpm-start',
      title: 'شروع',
      config: {
        processKey: 'purchase_request',
        businessKey: `${COLLECTION}:{{$context.data.id}}`,
        variables: [
          { name: 'recordId', value: '{{$context.data.id}}' },
          { name: 'needsFinance', value: true },
          { name: 'reminderAfter', value: 'PT2S' },
        ],
      },
    });
    await api.call(`${COLLECTION}:update?filterByTk=${id}`, { description: 'دوباره' });

    await eventually(async () => expect(await reminders(manager)).toBe(1));
    expect(await reminders(finance)).toBe(0);
    const approve = await taskOf(manager);
    expect(approve.name).toBe('تأیید مدیر');

    await manager(`bpmTasks:complete?filterByTk=${approve.id}`, { approved: true });
    await eventually(async () => expect(await reminders(finance)).toBe(1));
    expect(await reminders(manager)).toBe(1);
    expect((await taskOf(finance)).name).toBe('تأیید مالی');
  } finally {
    await api.call(`workflows:destroy?filterByTk=${workflow.id}`);
  }
});

// The page of one process (STORY-097): the badges on the diagram are the engine's own numbers, and a click on a step
// lists its open instances. Camunda 8 only: the model of Operaton has no diagram (no BPMN DI).
test('the process page shows the instances at each step of the purchase request (STORY-097)', async ({
  page,
  playwright,
  baseURL,
}) => {
  test.setTimeout(300 * 1000);
  const api = await apiAs(playwright, baseURL as string);
  const { engine } = await api.call('bpm:getSettings');
  test.skip(engine !== 'camunda8', 'The diagram of the purchase request is drawn for Camunda 8');
  let [bpmProcess] = await api.call(`bpmProcesses:list?${query({ builder: 'camunda', key: 'purchase_request' })}`);
  bpmProcess ||= await api.call('bpmProcesses:create', { builder: 'camunda', key: 'purchase_request' });
  for (const title of [`قفسه ${run}`, `کمد ${run}`]) {
    await api.call(`${COLLECTION}:create`, { title, amount: 5000000, description: 'آزمون صفحه‌ی فرایند' });
  }

  // The numbers of the page are those of the engine's statistics, which Operate shows too.
  const engineUrl = process.env.BPM_E2E_ENGINE_URL || 'http://localhost:18088';
  const auth = `Basic ${Buffer.from(`nocobase:${process.env.BPM_ENGINE_PASSWORD || 'secret'}`).toString('base64')}`;
  const diagramOf = () => api.call(`bpm:processDiagram?processId=${bpmProcess.id}`);
  const current = (await diagramOf()).versions.find((v: { current: boolean }) => v.current);
  const statistics = async (): Promise<{ elementId: string; active: number; incidents: number }[]> => {
    const res = await api.request.post(`${engineUrl}/v2/process-definitions/${current.id}/statistics/element-instances`, {
      headers: { Authorization: auth },
      data: {},
    });
    expect(res.ok()).toBeTruthy();
    return (await res.json()).items;
  };
  const approveOf = async () => (await statistics()).find((item) => item.elementId === 'approve')?.active ?? 0;
  await eventually(async () => {
    const [diagram, items] = await Promise.all([diagramOf(), statistics()]);
    expect(items.find((item) => item.elementId === 'approve')?.active).toBeGreaterThanOrEqual(2);
    for (const item of items.filter((i) => i.active || i.incidents)) {
      expect(diagram.steps[item.elementId]).toMatchObject({ active: item.active, incidents: item.incidents });
    }
  });

  // The page reads the engine as it opens, so its badge is the engine's number of that moment. Instances of other
  // runs may still come or go meanwhile, so the two are read again until they agree.
  await openAs(page, 'fa-IR', `/admin/settings/bpm/process?process=${bpmProcess.id}`);
  const badge = page.locator('.djs-overlays[data-container-id="approve"] .bpm-badge-active');
  await eventually(async () => {
    const expected = await approveOf();
    await page.reload();
    await expect(badge).toHaveText(String(expected), { timeout: 10000 });
  });
  await expect(page.locator('.bjs-powered-by')).toBeVisible();
  await page.locator('[data-element-id="approve"]').first().click();
  await expect(page.getByText('نمونه‌های باز در «تأیید مدیر»')).toBeVisible();
  const rows = page.locator('.ant-table-tbody tr.ant-table-row');
  await expect(rows.first()).toContainText('تأیید مدیر');
  await expect(rows.filter({ hasText: 'ثبت سفارش' })).toHaveCount(0);
  await api.request.dispose();
});
