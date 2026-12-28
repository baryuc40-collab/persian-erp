import { expect, Page, test } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { Api, apiAs, enablePersian } from '../helpers';
import { removeImportedModule } from '../modules/remove-module';

// Processes in the menus of their users (STORY-100), end to end against a real engine: the wizard «وصل به منو» puts
// the BPMN process «درخواست خرید» and a NocoBase workflow in menus of their own; a requester starts each from its card
// on «درخواست تازه» and sees it in «درخواست‌های من» with its current step. Runs only where plugin-bpm and the engine
// are up (the "E2E (BPMN)" CI job sets BPM_E2E=1).

test.describe.configure({ mode: 'serial' });
test.skip(!process.env.BPM_E2E, 'Needs plugin-bpm and a BPMN engine (BPM_E2E=1)');

const FILE = path.resolve(__dirname, '../../modules/purchase/purchase.erp-module.json');
const BPMN = path.resolve(__dirname, '../../bpmn');
const MODELS: Record<string, string[]> = {
  camunda8: ['purchase-approve.form', 'purchase-approve-finance.form', 'purchase-request.bpmn'],
  operaton: ['operaton/purchase-request.bpmn'],
};
const run = Date.now().toString(36);
const PASSWORD = 'Requests-e2e-123';
const REQUESTER = { email: `requester-${run}@requests.e2e`, nickname: 'کارمند', roles: ['purchase_requester'] };
const LEAVES = `leave_requests_${run}`;
const PURCHASE_MENU = `خرید ${run}`;
const LEAVE_MENU = `مرخصی ${run}`;
const made: { processes: number[]; groups: number[]; workflows: number[]; users: number[] } = {
  processes: [],
  groups: [],
  workflows: [],
  users: [],
};

const query = (filter: object) => `paginate=false&filter=${encodeURIComponent(JSON.stringify(filter))}`;

test.beforeAll(async ({ playwright, baseURL }) => {
  test.setTimeout(180 * 1000);
  const api = await apiAs(playwright, baseURL as string);
  await enablePersian(api);
  const { engine } = await api.call('bpm:getSettings');
  for (const file of MODELS[engine]) {
    await api.call('bpm:deploy', {
      name: path.basename(file),
      content: fs.readFileSync(path.join(BPMN, file), 'utf8'),
    });
  }
  if (!(await api.call(`erpModules:list?${query({ key: 'purchase' })}`)).length) {
    await api.call('erpModules:import', JSON.parse(fs.readFileSync(FILE, 'utf8')));
  }
  const user = await api.call('users:create', { ...REQUESTER, password: PASSWORD });
  made.users.push(user.id);

  // The BPMN process, started on the module's own collection.
  const [purchase] = await api.call(`bpmProcesses:list?${query({ builder: 'camunda', key: 'purchase_request' })}`);
  const values = {
    title: 'درخواست خرید',
    description: 'خرید کالا و خدمات برای واحد شما',
    collection: 'purchase_requests',
    startRoles: ['purchase_requester'],
  };
  if (purchase) {
    await api.call(`bpmProcesses:update?filterByTk=${purchase.id}`, values);
  } else {
    made.processes.push(
      (await api.call('bpmProcesses:create', { builder: 'camunda', key: 'purchase_request', ...values })).id,
    );
  }

  // A NocoBase workflow on the «after action» event of a collection of its own, with one approval for root.
  await api.call('collections:create', {
    name: LEAVES,
    title: 'درخواست مرخصی',
    titleField: 'reason',
    createdBy: true,
    fields: [
      {
        name: 'reason',
        type: 'string',
        interface: 'input',
        uiSchema: { title: 'دلیل', type: 'string', 'x-component': 'Input', required: true },
      },
    ],
  });
  const workflow = await api.call('workflows:create', {
    title: `مرخصی ${run}`,
    type: 'action',
    enabled: true,
    config: { collection: LEAVES },
  });
  made.workflows.push(workflow.id);
  await api.call(`workflows/${workflow.id}/nodes:create`, {
    type: 'manual',
    title: 'تأیید مدیر',
    config: { assignees: [1], forms: {}, mode: 0 },
  });
  const leave = await api.call('bpmProcesses:create', {
    builder: 'nocobase',
    key: workflow.key,
    title: 'درخواست مرخصی',
    startRoles: ['purchase_requester'],
  });
  made.processes.push(leave.id);

  for (const [processId, menu] of [
    [purchase?.id ?? made.processes[0], PURCHASE_MENU],
    [leave.id, LEAVE_MENU],
  ]) {
    // The wizard names the pages in the language of whoever runs it, here Persian.
    const res = await api.request.post('/api/bpm:connectMenu', {
      headers: { ...api.headers, 'X-Locale': 'fa-IR' },
      data: { processId, menu },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    const result = (await res.json()).data;
    expect(result.pages.map((page) => page.result)).toEqual(['made', 'made', 'made']);
    made.groups.push(result.groupId);
  }
  await api.request.dispose();
});

test.afterAll(async ({ playwright, baseURL }) => {
  const api = await apiAs(playwright, baseURL as string);
  const destroy = (action: string) => api.request.post(`/api/${action}`, { headers: api.headers });
  for (const id of made.groups) await destroy(`desktopRoutes:destroy?filterByTk=${id}`);
  for (const id of made.processes) await destroy(`bpmProcesses:destroy?filterByTk=${id}`);
  for (const id of made.workflows) await destroy(`workflows:destroy?filterByTk=${id}`);
  for (const id of made.users) await destroy(`users:destroy?filterByTk=${id}`);
  await destroy(`collections:destroy?filterByTk=${LEAVES}`);
  await removeImportedModule(api, JSON.parse(fs.readFileSync(FILE, 'utf8')));
  await api.request.dispose();
});

async function signIn(page: Page) {
  await page.addInitScript(() => localStorage.setItem('NOCOBASE_LOCALE', 'fa-IR'));
  await page.goto('/signin');
  await page.locator('input[type="password"]').waitFor();
  await page.locator('input:not([type="password"])').first().fill(REQUESTER.email);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'));
}

async function openMenu(page: Page, menu: string, item: string) {
  await page.goto('/admin');
  await page.locator('.ant-layout-header').getByText(menu, { exact: true }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

async function start(page: Page, menu: string, card: string, fields: Record<string, string>) {
  await openMenu(page, menu, 'درخواست تازه');
  const startCard = page
    .locator('.bpm-start-card')
    .filter({ has: page.locator('.ant-card-head-title', { hasText: card }) });
  await startCard.getByRole('button', { name: 'شروع' }).click();
  const dialog = page.getByRole('dialog');
  for (const [label, value] of Object.entries(fields)) {
    await dialog
      .locator('.ant-form-item', { has: page.locator('label', { hasText: new RegExp(`^\\s*${label}\\s*:?\\s*$`) }) })
      .locator('input, textarea')
      .first()
      .fill(value);
  }
  const started = page.waitForResponse((res) => res.url().includes('bpmRequests:start'));
  await dialog.getByRole('button', { name: 'ثبت' }).click();
  expect((await started).ok()).toBeTruthy();
}

// The engine's searches follow a start by a few seconds, so the current step can take a moment to show.
async function seeRequest(page: Page, menu: string, title: string, step: string) {
  await openMenu(page, menu, 'درخواست‌های من');
  const request = page
    .locator('.bpm-request-card')
    .filter({ has: page.locator('.ant-card-head-title', { hasText: title }) });
  await expect(async () => {
    await page.getByRole('button', { name: 'تازه‌سازی' }).click();
    await expect(request.getByText(step).first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 60 * 1000 });
  return request;
}

test('a requester starts a BPMN process and a NocoBase workflow from their cards and follows them', async ({
  page,
}) => {
  test.setTimeout(300 * 1000);
  await signIn(page);

  const laptop = `لپ‌تاپ ${run}`;
  await start(page, PURCHASE_MENU, 'درخواست خرید', { 'شرح کالا': laptop, مبلغ: '45000000' });
  const purchase = await seeRequest(page, PURCHASE_MENU, laptop, 'تأیید مدیر');
  await expect(purchase).toContainText('در جریان');
  await expect(purchase).toContainText('مدیر خرید');

  const reason = `سفر ${run}`;
  await start(page, LEAVE_MENU, 'درخواست مرخصی', { دلیل: reason });
  const leave = await seeRequest(page, LEAVE_MENU, reason, 'تأیید مدیر');
  await expect(leave.getByRole('link', { name: 'نمودار' })).toBeVisible();

  // The cards of one menu show only its own process.
  await openMenu(page, LEAVE_MENU, 'درخواست تازه');
  // Pages opened before stay in the document, hidden, so only the visible cards count.
  await expect(page.locator('.bpm-start-card:visible', { hasText: 'درخواست مرخصی' })).toHaveCount(1);
  await expect(page.locator('.bpm-start-card:visible', { hasText: 'درخواست خرید' })).toHaveCount(0);
});
