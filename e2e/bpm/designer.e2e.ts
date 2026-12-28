import { expect, Page, test } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { Api, apiAs, enablePersian, openAs } from '../helpers';

// The process designer of STORY-103 against a real engine: «New process» with both builders, the Persian BPMN
// editor, «Check the model» and «Deploy a new version» on Camunda 8, and the snippet «Deploy processes». Runs only
// where plugin-bpm and the engine are up (the "E2E (BPMN)" CI job sets BPM_E2E=1).

test.describe.configure({ mode: 'serial' });
test.skip(!process.env.BPM_E2E, 'Needs plugin-bpm and a BPMN engine (BPM_E2E=1)');

const PAGE = '/admin/settings/bpm/designer';
const run = Date.now().toString(36);
const PROCESS_ID = `e2e_designer_${run}`;
const WORKFLOW_TITLE = `مرخصی ساده ${run}`;
const PURCHASE = fs.readFileSync(path.resolve(__dirname, '../../bpmn/purchase-request.bpmn'), 'utf8');
const DESIGNER = { email: `designer-${run}@designer.e2e`, nickname: 'طراح فرایند', password: 'Designer-e2e-123' };
const query = (filter: object) => `paginate=false&filter=${encodeURIComponent(JSON.stringify(filter))}`;

let api: Api;
const cleanup: (() => Promise<unknown>)[] = [];

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await apiAs(playwright, baseURL as string);
  await enablePersian(api);
});

test.afterAll(async () => {
  for (const step of cleanup.reverse()) await step().catch(() => undefined);
  await api.request.dispose();
});

const newProcess = async (page: Page, card: 'builder-nocobase' | 'builder-bpmn') => {
  await page.getByRole('button', { name: 'فرایند تازه' }).click();
  const chosen = page.getByTestId(card);
  await expect(page.getByTestId('builder-nocobase')).toContainText('گردش‌کار NocoBase (ساده)');
  await expect(page.getByTestId('builder-bpmn')).toContainText('فرایند BPMN (پیشرفته)');
  await chosen.locator('.ant-card-actions button').click();
};

test('the NocoBase card makes a workflow, puts it in the process list and opens its canvas', async ({ page }) => {
  await openAs(page, 'fa-IR', PAGE);
  await newProcess(page, 'builder-nocobase');
  await page.getByLabel('عنوان').fill(WORKFLOW_TITLE);
  await page.getByRole('button', { name: 'ساختن گردش‌کار' }).click();
  await page.waitForURL(/\/admin\/workflow\/workflows\/\d+/);
  const [workflow] = await api.call(`workflows:list?${query({ title: WORKFLOW_TITLE })}`);
  expect(workflow).toMatchObject({ type: 'collection', enabled: false });
  cleanup.push(() => api.call(`workflows:destroy?filterByTk=${workflow.id}`));
  const processes = await api.call(`bpmProcesses:list?${query({ builder: 'nocobase', key: workflow.key })}`);
  expect(processes).toEqual([expect.objectContaining({ title: WORKFLOW_TITLE })]);
  cleanup.push(() => api.call(`bpmProcesses:destroy?filterByTk=${processes[0].id}`));
});

test('a BPMN process is drawn in Persian, checked and deployed as <processId>.bpmn', async ({ page }) => {
  test.setTimeout(180 * 1000);
  await openAs(page, 'fa-IR', PAGE);
  await newProcess(page, 'builder-bpmn');
  await page.getByLabel('عنوان').fill('درخواست مرخصی آزمایشی');
  await page.getByLabel('شناسه‌ی فرایند').fill(PROCESS_ID);
  await page.getByRole('button', { name: 'باز کردن ویرایشگر BPMN' }).click();

  // bpmn-js with its Persian tools, the bpmn.io logo, and the tabs of the designer.
  const canvas = page.getByTestId('bpmn-canvas');
  const palette = canvas.locator('.djs-palette');
  await expect(palette.getByRole('button', { name: 'افزودن رویداد آغاز' })).toBeVisible();
  await expect(palette.getByRole('button', { name: 'ابزار دست' })).toBeVisible();
  await expect(canvas.locator('.bjs-powered-by')).toBeVisible();
  for (const tab of ['مدل', 'داده', 'فرم‌ها', 'مسئول‌ها', 'قاعده و مهلت', 'منو']) {
    await expect(page.getByRole('tab', { name: tab })).toBeVisible();
  }
  await expect(canvas.locator('.djs-element[data-element-id="task"] text')).toHaveText('تأیید');

  await page.getByRole('button', { name: 'ذخیره‌ی پیش‌نویس' }).click();
  await expect(page.getByText('پیش‌نویس ذخیره شد')).toBeVisible();
  const [draft] = await api.call(`bpmDesigns:list?${query({ processId: PROCESS_ID })}`);
  expect(draft).toMatchObject({ status: 'draft', title: 'درخواست مرخصی آزمایشی' });
  cleanup.push(() => api.call(`bpmDesigns:destroy?filterByTk=${draft.id}`));

  // The user task of the template has no role yet: an error by the step's name, and no deployment.
  const deploy = page.getByRole('button', { name: 'استقرار نسخه‌ی تازه' });
  await page.getByRole('button', { name: 'بررسی مدل' }).click();
  await expect(page.getByTestId('bpm-finding')).toContainText('تأیید');
  await expect(page.getByTestId('bpm-finding')).toContainText('این کار انسانی مسئول یا نقش ندارد');
  await expect(canvas.locator('.djs-element.bpm-lint-error[data-element-id="task"]')).toBeVisible();
  await expect(deploy).toBeDisabled();

  // The role in the properties panel, in Persian, then save, check and deploy.
  await canvas.locator('.djs-element[data-element-id="task"]').click();
  const panel = page.locator('.bpm-designer-panel');
  await panel.locator('[data-group-id="group-assignmentDefinition"] .bio-properties-panel-group-header').click();
  await expect(panel.getByText('نقش‌های مسئول')).toBeVisible();
  // A FEEL-capable field of the panel: typed into, as a person does.
  await panel.getByLabel('نقش‌های مسئول').click();
  await page.keyboard.type('admin');
  await page.keyboard.press('Tab');
  await expect(deploy).toBeDisabled();
  await page.getByRole('button', { name: 'ذخیره‌ی پیش‌نویس' }).click();
  await expect(page.getByText('پیش‌نویس ذخیره شد').last()).toBeVisible();
  await page.getByRole('button', { name: 'بررسی مدل' }).click();
  await expect(page.getByText('مدل خطایی ندارد')).toBeVisible();
  await expect(deploy).toBeEnabled();
  await deploy.click();
  await expect(
    page.getByText('به‌صورت نسخه‌ی 1 مستقر شد').or(page.getByText('به‌صورت نسخه‌ی ۱ مستقر شد')),
  ).toBeVisible();

  const [deployed] = await api.call(`bpmDesigns:list?${query({ processId: PROCESS_ID })}`);
  expect(deployed).toMatchObject({ status: 'deployed', version: 1 });
  // Camunda 8's searches have a deployment a moment after it is made.
  await expect
    .poll(() => api.call('bpm:processes'), { timeout: 30000 })
    .toEqual(expect.arrayContaining([expect.objectContaining({ key: PROCESS_ID, version: 1 })]));
  const [event] = await api.call(`bpmEvents:list?${query({ event: 'deploy', processKey: PROCESS_ID })}`);
  expect(event).toMatchObject({ status: 'ok', detail: expect.objectContaining({ file: `${PROCESS_ID}.bpmn` }) });
  expect(event.userId).toBeTruthy();
  const registered = await api.call(`bpmProcesses:list?${query({ builder: 'camunda', key: PROCESS_ID })}`);
  expect(registered).toHaveLength(1);
  cleanup.push(() => api.call(`bpmProcesses:destroy?filterByTk=${registered[0].id}`));

  // «Test run» simulates tokens without the engine.
  await page.getByRole('switch').click();
  await expect(
    page.locator('.bpm-designer-canvas.simulation, .bpm-designer-canvas .simulation').first(),
  ).toBeAttached();
});

test('«درخواست خرید» opens with its Persian labels and the errors of its gateways', async ({ page }, testInfo) => {
  // The model of the purchase request, once: a draft left by an earlier run goes first.
  for (const old of await api.call(`bpmDesigns:list?${query({ processId: 'purchase_request' })}`)) {
    await api.call(`bpmDesigns:destroy?filterByTk=${old.id}`);
  }
  const draft = await api.call('bpmDesigns:create', { xml: PURCHASE, title: `درخواست خرید ${run}` });
  cleanup.push(() => api.call(`bpmDesigns:destroy?filterByTk=${draft.id}`));
  await openAs(page, 'fa-IR', PAGE);
  await page.getByText(`درخواست خرید ${run}`).click();
  const canvas = page.getByTestId('bpmn-canvas');
  await expect(canvas.locator('.djs-element[data-element-id="approve"] text')).toHaveText('تأیید مدیر');
  // The labels are right to left; the canvas itself stays left to right.
  expect(await canvas.getAttribute('dir')).toBe('ltr');
  expect(
    await canvas
      .locator('.djs-element[data-element-id="approve"] text tspan')
      .first()
      .evaluate((tspan) => getComputedStyle(tspan).direction),
  ).toBe('rtl');
  await expect(page.getByRole('button', { name: 'بررسی مدل' })).toBeEnabled();
  await page.getByRole('button', { name: 'بررسی مدل' }).click();
  const gateway = page.getByTestId('bpm-finding').filter({ hasText: 'این دروازه مسیر پیش‌فرض ندارد' });
  await expect(gateway.first()).toContainText('تأیید شد؟');
  await expect(page.getByRole('button', { name: 'استقرار نسخه‌ی تازه' })).toBeDisabled();
  await testInfo.attach('designer-purchase-request', {
    body: await page.screenshot({ fullPage: true }),
    contentType: 'image/png',
  });
});

test('without the snippet «Deploy processes» there is no deploy button and the API refuses', async ({
  browser,
  playwright,
  baseURL,
}) => {
  const role = `designer_${run}`;
  await api.call('roles:create', { name: role, title: 'طراح فرایند', snippets: ['pm.bpm'] });
  cleanup.push(() => api.call(`roles:destroy?filterByTk=${role}`));
  const user = await api.call('users:create', { ...DESIGNER, roles: [role] });
  cleanup.push(() => api.call(`users:destroy?filterByTk=${user.id}`));
  const [model] = await api.call(`bpmDesigns:list?${query({ processId: PROCESS_ID })}`);

  const request = await playwright.request.newContext({ baseURL });
  const signIn = await request.post('/api/auth:signIn', {
    headers: { 'X-Authenticator': 'basic' },
    data: { account: DESIGNER.email, password: DESIGNER.password },
  });
  const { token } = (await signIn.json()).data;
  const refused = await request.post(`/api/bpmDesigns:deploy?filterByTk=${model.id}`, {
    headers: { Authorization: `Bearer ${token}`, 'X-Role': role },
  });
  expect(refused.status()).toBe(403);
  await request.dispose();

  const page = await browser.newPage();
  await page.addInitScript(() => localStorage.setItem('NOCOBASE_LOCALE', 'fa-IR'));
  await page.goto('/signin');
  await page.locator('input[type="password"]').waitFor();
  await page.locator('input:not([type="password"])').first().fill(DESIGNER.email);
  await page.locator('input[type="password"]').fill(DESIGNER.password);
  await page.keyboard.press('Enter');
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'));
  await page.goto(PAGE);
  await page.getByText('درخواست مرخصی آزمایشی').click();
  await expect(page.getByRole('button', { name: 'بررسی مدل' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'استقرار نسخه‌ی تازه' })).toHaveCount(0);
  await page.close();
});
