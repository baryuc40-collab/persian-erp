import { expect, Page, test } from '@playwright/test';
import { Api, apiAs, enablePersian, openAs } from '../helpers';

// Versions and migration (STORY-105) against Camunda 8: two versions of a small process, three open instances of the
// first one, «move to another version» with a pair made by hand, the preview and the move; then «stop» of a version.
// The window of pairs is kept as the reference image of the story. Runs only in the "E2E (BPMN)" CI job (BPM_E2E=1).

test.describe.configure({ mode: 'serial' });
// A sharp reference image of the window.
test.use({ deviceScaleFactor: 2 });
test.skip(!process.env.BPM_E2E, 'Needs plugin-bpm and a BPMN engine (BPM_E2E=1)');

const ENGINE = process.env.CAMUNDA_URL || 'http://localhost:18088';
const AUTH = `Basic ${Buffer.from(`nocobase:${process.env.BPM_ENGINE_PASSWORD || 'secret'}`).toString('base64')}`;
const PROCESS = 'bpm_versions_e2e';
const TITLE = 'درخواست تجهیزات';
const run = Date.now().toString(36);

// The second version renames the manager's step, so the window cannot pair it by its ID.
const model = (second: boolean) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:zeebe="http://camunda.org/schema/zeebe/1.0" targetNamespace="https://persian-erp.example/bpmn" id="defs">
  <bpmn:process id="${PROCESS}" name="${TITLE}" isExecutable="true">
    <bpmn:documentation>${run}-${second ? 2 : 1}</bpmn:documentation>
    <bpmn:startEvent id="start" name="ثبت درخواست" />
    <bpmn:sequenceFlow id="f1" sourceRef="start" targetRef="${second ? 'manager_approval' : 'approve'}" />
    <bpmn:userTask id="${second ? 'manager_approval' : 'approve'}" name="تأیید مدیر">
      <bpmn:extensionElements><zeebe:userTask /><zeebe:assignmentDefinition candidateGroups="purchase_manager" /></bpmn:extensionElements>
    </bpmn:userTask>
    <bpmn:sequenceFlow id="f2" sourceRef="${second ? 'manager_approval' : 'approve'}" targetRef="deliver" />
    <bpmn:userTask id="deliver" name="تحویل">
      <bpmn:extensionElements><zeebe:userTask /></bpmn:extensionElements>
    </bpmn:userTask>
    <bpmn:sequenceFlow id="f3" sourceRef="deliver" targetRef="end" />
    <bpmn:endEvent id="end" name="پایان" />
  </bpmn:process>
  <bpmndi:BPMNDiagram id="d"><bpmndi:BPMNPlane id="p" bpmnElement="${PROCESS}">
    <bpmndi:BPMNShape id="s1" bpmnElement="start"><dc:Bounds x="100" y="100" width="36" height="36" /></bpmndi:BPMNShape>
  </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
</bpmn:definitions>`;

const engine = async (path: string, init: RequestInit = {}) => {
  const res = await fetch(`${ENGINE}/v2${path}`, {
    ...init,
    headers: { Authorization: AUTH, ...(init.headers || {}) },
  });
  const text = await res.text();
  expect(res.ok, `${path}: ${text}`).toBeTruthy();
  return text ? JSON.parse(text) : null;
};

const deploy = async (second: boolean) => {
  const form = new FormData();
  form.append('resources', new Blob([model(second)], { type: 'application/xml' }), `${PROCESS}.bpmn`);
  const result = await engine('/deployments', { method: 'POST', body: form });
  return result.deployments[0].processDefinition.processDefinitionVersion as number;
};

/** Opens an antd select by its label and picks the option with this text, unless it shows it already. */
async function choose(page: Page, label: string, option: string) {
  const select = page.locator('.ant-select', { has: page.getByRole('combobox', { name: label }) });
  if (await select.locator('.ant-select-selection-item', { hasText: option }).count()) return;
  await select.click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option', { hasText: option }).first().click();
}

/** A version number as the page shows it: plugin-fa turns digits into Persian ones. */
const number = (n: number) =>
  new RegExp(`^\\s*(${n}|${String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)])})(\\s|$)`);

let api: Api;
let processId: number;
let first: number;
let second: number;
const instances: string[] = [];

test.beforeAll(async ({ playwright, baseURL }) => {
  api = await apiAs(playwright, baseURL as string);
  await enablePersian(api);
  first = await deploy(false);
  for (let i = 1; i <= 3; i++) {
    const started = await engine('/process-instances', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ processDefinitionId: PROCESS, businessId: `equipment:${run}-${i}` }),
    });
    instances.push(String(started.processInstanceKey));
  }
  second = await deploy(true);
  const [existing] = await api.call(
    `bpmProcesses:list?paginate=false&filter=${encodeURIComponent(
      JSON.stringify({ builder: 'camunda', key: PROCESS }),
    )}`,
  );
  processId =
    existing?.id ?? (await api.call('bpmProcesses:create', { builder: 'camunda', key: PROCESS, title: TITLE })).id;
});

test.afterAll(async () => {
  // The instances of this run end here, so a rerun starts with none open.
  for (const id of instances) {
    await fetch(`${ENGINE}/v2/process-instances/${id}/cancellation`, {
      method: 'POST',
      headers: { Authorization: AUTH, 'Content-Type': 'application/json' },
      body: '{}',
    }).catch(() => undefined);
  }
  await api?.request.dispose();
});

test('moves the open instances of the first version with a pair made by hand', async ({ page }) => {
  // The searches of the engine follow it by a moment: wait until the first version lists its three instances.
  await expect
    .poll(async () => (await api.call('bpm:versions', { processId })).versions.find((v) => v.version === first)?.open, {
      timeout: 60000,
    })
    .toBeGreaterThanOrEqual(3);

  await openAs(page, 'fa-IR', '/admin/settings/bpm/versions');
  await choose(page, 'فرایند', TITLE);
  const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: number(first) }) });
  await row.getByRole('button', { name: 'انتقال به نسخه‌ی دیگر' }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(`انتقال نمونه‌های نسخه‌ی ${first}`)).toBeVisible();
  await expect(dialog.getByText('تحویل').first()).toBeVisible();
  // «تأیید مدیر» has a new ID in the second version: pair it by hand.
  await choose(page, 'جفت تأیید مدیر', 'تأیید مدیر (manager_approval)');
  await dialog.getByRole('button', { name: 'پیش‌نمایش' }).click();
  await expect(dialog.getByText('منتقل می‌شوند')).toBeVisible();
  await expect(dialog.locator('.ant-statistic').nth(1)).toContainText('3');
  await dialog.screenshot({ path: 'storage/playwright/story-105-migration-window.png' });

  await dialog.getByRole('button', { name: 'انتقال', exact: true }).click();
  await page.locator('.ant-popconfirm:visible .ant-popconfirm-buttons .ant-btn-primary').click();
  await expect(page.getByText('انتقال آغاز شد')).toBeVisible();
  const migration = page.getByRole('row').filter({ hasText: 'انجام‌شده' }).first();
  await expect(migration).toBeVisible({ timeout: 90000 });

  for (const id of instances) {
    await expect
      .poll(async () => (await engine(`/process-instances/${id}`)).processDefinitionVersion, { timeout: 60000 })
      .toBe(second);
  }
});

test('stops a version and lets it start again', async ({ page }) => {
  await openAs(page, 'fa-IR', '/admin/settings/bpm/versions');
  await choose(page, 'فرایند', TITLE);
  const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: number(second) }) });
  await row.getByRole('button', { name: 'متوقف کن' }).click();
  await page.locator('.ant-popconfirm:visible .ant-popconfirm-buttons .ant-btn-primary').click();
  await expect(row.getByText('متوقف', { exact: true })).toBeVisible();
  await row.getByRole('button', { name: 'شروع دوباره را آزاد کن' }).click();
  await expect(row.getByText('درخواست تازه می‌گیرد')).toBeVisible();
});
