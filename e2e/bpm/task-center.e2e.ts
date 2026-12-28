import { expect, Page, test } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { apiAs, enablePersian } from '../helpers';

// The unified inbox of STORY-101 against Camunda 8: a task of the «Manual» node of a NocoBase workflow and a user
// task of the engine in the same task center of NocoBase, both counted in the menu. The engine's task waits for a
// group: a member takes it, the other members see who took it, and its NocoBase form edits the purchase request
// itself while only the decision goes to the engine. The deadline label turns red once the task is overdue.
// Runs only where plugin-bpm and Camunda 8 are up (the "E2E (BPMN)" CI job sets BPM_E2E=1).

test.describe.configure({ mode: 'serial' });
test.skip(!process.env.BPM_E2E, 'Needs plugin-bpm and a BPMN engine (BPM_E2E=1)');

const ENGINE = (process.env.BPM_ENGINE_URL || 'http://localhost:18088').replace(/\/+$/, '');
const ENGINE_AUTH = `Basic ${Buffer.from(
  `${process.env.BPM_ENGINE_USERNAME || 'nocobase'}:${process.env.BPM_ENGINE_PASSWORD || 'secret'}`,
).toString('base64')}`;
const MODULE = path.resolve(__dirname, '../../modules/purchase/purchase.erp-module.json');
const PASSWORD = 'Inbox-e2e-123';
const ANA = { email: 'ana@inbox.e2e', nickname: 'آنا', roles: ['purchase_manager'] };
const BOB = { email: 'bob@inbox.e2e', nickname: 'بابک', roles: ['purchase_manager'] };
const USERS = [ANA, BOB];
const run = Date.now().toString(36);
const TITLE = `لپ‌تاپ کارتابل ${run}`;

// One user task for the purchase managers, with a NocoBase form on the purchase request: the title is shown, the
// description must be written, and «approved» goes to the engine.
const FORM =
  'nocobase:purchase_requests?fields=title,description&amp;required=description&amp;readonly=title' +
  `&amp;decisions=approved:boolean!:${encodeURIComponent('درخواست تأیید می‌شود؟')}`;
const MODEL = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:zeebe="http://camunda.org/schema/zeebe/1.0" targetNamespace="https://persian-erp.example/bpmn" id="inbox-e2e">
  <bpmn:process id="bpm_inbox_e2e" name="بررسی کارتابل" isExecutable="true">
    <bpmn:startEvent id="start" />
    <bpmn:sequenceFlow id="f1" sourceRef="start" targetRef="review" />
    <bpmn:userTask id="review" name="بررسی درخواست">
      <bpmn:extensionElements>
        <zeebe:userTask />
        <zeebe:formDefinition externalReference="${FORM}" />
        <zeebe:assignmentDefinition candidateGroups="purchase_manager" />
      </bpmn:extensionElements>
    </bpmn:userTask>
    <bpmn:sequenceFlow id="f2" sourceRef="review" targetRef="end" />
    <bpmn:endEvent id="end" />
  </bpmn:process>
</bpmn:definitions>`;

const query = (filter: object) => `paginate=false&filter=${encodeURIComponent(JSON.stringify(filter))}`;

async function engine(method: string, url: string, body?: unknown) {
  const res = await fetch(`${ENGINE}/v2${url}`, {
    method,
    headers: { Authorization: ENGINE_AUTH, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(res.ok, `${method} ${url}: ${res.status}`).toBeTruthy();
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

let recordId: string;
let taskKey: string;

test.beforeAll(async ({ playwright, baseURL }) => {
  const api = await apiAs(playwright, baseURL as string);
  await enablePersian(api);
  const { engine: kind } = await api.call('bpm:getSettings');
  test.skip(kind !== 'camunda8', 'The NocoBase form is linked with zeebe:formDefinition of Camunda 8');
  await api.call('bpm:deploy', { name: 'inbox-e2e.bpmn', content: MODEL });
  if (!(await api.call(`erpModules:list?${query({ key: 'purchase' })}`)).length) {
    await api.call('erpModules:import', JSON.parse(fs.readFileSync(MODULE, 'utf8')));
  }
  const ids: number[] = [];
  for (const user of USERS) {
    const [found] = await api.call(`users:list?${query({ email: user.email })}`);
    ids.push((found || (await api.call('users:create', { ...user, password: PASSWORD }))).id);
  }
  // The purchase request the engine's task is about, and an instance of the model for it.
  const record = await api.call('purchase_requests:create', { title: TITLE, amount: 1000 });
  recordId = String(record.id);
  await engine('POST', '/process-instances', {
    processDefinitionId: 'bpm_inbox_e2e',
    businessId: `purchase_requests:${recordId}`,
  });
  // A workflow of NocoBase with a «Manual» node for Ana: the other builder.
  const workflow = await api.call('workflows:create', {
    title: `کار دستی ${run}`,
    type: 'action',
    sync: false,
    enabled: true,
    config: { collection: 'users' },
  });
  await api.call(`workflows/${workflow.id}/nodes:create`, {
    type: 'manual',
    title: `تأیید دستی ${run}`,
    config: { assignees: [ids[0]], mode: 0, schema: {}, forms: {} },
  });
  await api.call(`workflows:execute?filterByTk=${workflow.id}`, { values: { data: { id: ids[0] } } });
  await api.request.dispose();
});

test.afterAll(async ({ playwright, baseURL }) => {
  const api = await apiAs(playwright, baseURL as string);
  for (const user of await api.call(`users:list?${query({ email: { $in: USERS.map((u) => u.email) } })}`)) {
    await api.call(`users:destroy?filterByTk=${user.id}`);
  }
  for (const workflow of await api.call(`workflows:list?${query({ title: `کار دستی ${run}` })}`)) {
    await api.call(`workflows:destroy?filterByTk=${workflow.id}`);
  }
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

test('shows the tasks of both builders in the task center and counts them in the menu', async ({ browser }) => {
  // The engine's search follows the start by a moment.
  await expect
    .poll(
      async () => {
        const found = await engine('POST', '/user-tasks/search', {
          filter: { processDefinitionId: 'bpm_inbox_e2e', businessId: `purchase_requests:${recordId}` },
        });
        taskKey = found.items[0]?.userTaskKey;
        return taskKey;
      },
      { timeout: 30000 },
    )
    .toBeTruthy();

  const page = await (await browser.newContext()).newPage();
  await signIn(page, ANA.email);
  await page.goto('/admin/workflow/tasks');
  // A tab for each builder: the manual tasks of NocoBase and the tasks of the engine.
  const bpmTab = page.getByText('کارهای فرایند').first();
  await expect(bpmTab).toBeVisible();
  await bpmTab.click();
  await expect(page).toHaveURL(/\/admin\/workflow\/tasks\/bpm\//);
  const card = page.locator('.ant-card', { hasText: 'بررسی درخواست' }).first();
  await expect(card).toBeVisible();
  await expect(card.getByText('بررسی کارتابل')).toBeVisible();
  await expect(page.getByText(/گروه من \(\d+\)/)).toBeVisible();

  // Both builders in the menu's counter: the manual task and at least the engine's task.
  const api = await page.request.get('/api/userWorkflowTasks:listMine', {
    headers: { Authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('NOCOBASE_TOKEN'))}` },
  });
  const rows: { type: string; stats: { pending: number } }[] = (await api.json()).data;
  expect(rows.find((row) => row.type === 'manual')?.stats.pending).toBeGreaterThan(0);
  expect(rows.find((row) => row.type === 'bpm')?.stats.pending).toBeGreaterThan(0);
  await page.context().close();
});

test('lets a member take the group task, shows the others who took it, and edits the record in its form', async ({
  browser,
  playwright,
  baseURL,
}) => {
  const ana = await (await browser.newContext()).newPage();
  await signIn(ana, ANA.email);
  await ana.goto(`/admin/workflow/tasks/bpm/pending/${taskKey}`);
  const drawer = ana.getByRole('dialog');
  await expect(drawer.getByText('بررسی درخواست').first()).toBeVisible();
  await drawer.getByRole('button', { name: 'برداشتن کار' }).click();
  await expect(drawer.getByText('برداشته‌شده به دست شما')).toBeVisible();

  const bob = await (await browser.newContext()).newPage();
  await signIn(bob, BOB.email);
  await bob.goto(`/admin/workflow/tasks/bpm/pending/${taskKey}`);
  await expect(bob.getByRole('dialog').getByText('برداشته‌شده به دست آنا')).toBeVisible();
  await expect(bob.getByRole('dialog').getByRole('button', { name: 'ثبت', exact: true })).toHaveCount(0);
  await bob.context().close();

  // An overdue task is red; the engine keeps the deadline in UTC.
  await engine('PATCH', `/user-tasks/${taskKey}`, { changeset: { dueDate: '2026-01-01T08:00:00.000Z' } });
  await ana.reload();
  await expect(ana.getByRole('dialog').locator('[data-due-state="overdue"]').first()).toBeVisible({ timeout: 30000 });

  // The form of the step: the title is shown, the description is required and goes to the record.
  const form = ana.getByRole('dialog');
  await expect(form.getByText(TITLE)).toBeVisible();
  await form.getByRole('button', { name: 'ثبت', exact: true }).click();
  await expect(form.getByText(/را پر کنید/).first()).toBeVisible();
  await form.getByRole('textbox').fill('برای تیم فروش');
  await form.getByText('بله', { exact: true }).click();
  await form.getByRole('button', { name: 'ثبت', exact: true }).click();
  await expect(ana.getByText('کار انجام شد').first()).toBeVisible();

  const api = await apiAs(playwright, baseURL as string);
  const record = await api.call(`purchase_requests:get?filterByTk=${recordId}`);
  expect(record.description).toBe('برای تیم فروش');
  await api.request.dispose();
  await ana.context().close();
});
