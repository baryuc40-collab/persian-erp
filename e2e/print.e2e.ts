import fs from 'fs';
import path from 'path';
import { expect, Page, test } from '@playwright/test';
import { Api, apiAs, enablePersian, openAs } from './helpers';
import { removeImportedModule } from './modules/remove-module';

// Right-to-left printing (STORY-116): a purchase order of the «سفارش خرید» reference module, with 30 lines, printed
// from its details with the Print button. The browser's print dialog cannot be driven, so the print call of the print
// iframe is stubbed and the iframe's document is printed to PDF by Playwright instead, as "Save as PDF" would.

test.describe.configure({ mode: 'serial' });

const MODULES = path.resolve(__dirname, '../modules');
const fileOf = (key: string) => JSON.parse(fs.readFileSync(path.join(MODULES, key, `${key}.erp-module.json`), 'utf8'));
const query = (filter: object) => `paginate=false&filter=${encodeURIComponent(JSON.stringify(filter))}`;
const LINES = 30;
const COMPANY = 'شرکت نمونه‌ی چاپ';
const imported: string[] = [];
const order = { number: '' };
// What beforeAll changed on a module that was already installed, put back by afterAll.
const restore = { totalUiSchema: null as any, printUid: '' };
const run = Date.now().toString(36);

type FlowModel = {
  uid: string;
  use: string;
  stepParams?: any;
  subModels?: Record<string, FlowModel | FlowModel[]>;
};

function findModels(model: FlowModel, use: string, found: FlowModel[] = []) {
  if (model?.use === use) found.push(model);
  for (const value of Object.values(model?.subModels || {})) {
    for (const child of Array.isArray(value) ? value : [value]) findModels(child, use, found);
  }
  return found;
}

// The details of an order, in the popup template its View button opens.
async function ordersDetailsBlock(api: Api) {
  const [route] = await api.call(`desktopRoutes:list?${query({ title: 'سفارش‌های خرید', type: 'tabs' })}`);
  const tab = await api.call(`flowModels:findOne?uid=${route.schemaUid}&includeAsyncNode=true`);
  const [view] = findModels(tab, 'ViewActionModel');
  const { popupTemplateUid } = view.stepParams.popupSettings.openView;
  const template = await api.call(`flowModelTemplates:get?filterByTk=${popupTemplateUid}`);
  const popup = await api.call(`flowModels:findOne?uid=${template.targetUid}&includeAsyncNode=true`);
  const [details] = findModels(popup, 'DetailsBlockModel');
  return details;
}

test.beforeAll(async ({ playwright, baseURL }) => {
  const api = await apiAs(playwright, baseURL as string);
  await enablePersian(api);
  const purchasing = fileOf('purchasing');
  for (const key of [...Object.keys(purchasing.requires.modules), 'purchasing']) {
    if ((await api.call(`erpModules:list?${query({ key })}`)).length) continue;
    await api.call('erpModules:import', key === 'purchasing' ? purchasing : fileOf(key));
    imported.push(key);
  }
  await api.call('persianErp:setSettings', { print: { companyName: COMPANY, logoUrl: '' } });
  // The total in words, as a designer would switch it on for the field.
  const total = await api.call('collections/purchasing_orders/fields:get?filterByTk=total');
  restore.totalUiSchema = total.uiSchema;
  await api.call('collections/purchasing_orders/fields:update?filterByTk=total', {
    uiSchema: {
      ...total.uiSchema,
      'x-component-props': { ...total.uiSchema['x-component-props'], inWords: true },
    },
  });
  // The Print button with signature boxes on the order's details, as a designer adds it.
  const details = await ordersDetailsBlock(api);
  if (!findModels(details, 'PrintActionModel').length) {
    restore.printUid = await api.call('flowModels:save', {
      use: 'PrintActionModel',
      parentId: details.uid,
      subKey: 'actions',
      subType: 'array',
      stepParams: { persianErpPrintSettings: { signatures: { enabled: true }, paperSize: { size: 'A4' } } },
    });
  }
  const supplier = await api.call('parties_companies:create', { name: `تأمین‌کننده‌ی چاپ ${run}` });
  const warehouse = await api.call('inventory_warehouses:create', { name: `انبار چاپ ${run}` });
  const item = await api.call('inventory_items:create', { code: `PR-${run}`, name: `کالای چاپ ${run}`, price: 40000 });
  const created = await api.call('purchasing_orders:create', {
    date: new Date().toISOString().slice(0, 10),
    supplier: supplier.id,
    warehouse: warehouse.id,
    lines: Array.from({ length: LINES }, (_, i) => ({ item: item.id, quantity: i + 1, unitPrice: 40000 })),
  });
  order.number = created.number;
  await api.request.dispose();
});

test.afterAll(async ({ playwright, baseURL }) => {
  const api = await apiAs(playwright, baseURL as string);
  await api.call('persianErp:setSettings', { print: { companyName: '', logoUrl: '' } });
  if (!imported.includes('purchasing')) {
    if (restore.printUid) await api.call(`flowModels:destroy?filterByTk=${restore.printUid}`);
    if (restore.totalUiSchema) {
      await api.call('collections/purchasing_orders/fields:update?filterByTk=total', {
        uiSchema: restore.totalUiSchema,
      });
    }
  }
  for (const key of imported.reverse()) {
    await removeImportedModule(api, { module: { key } });
  }
  await api.request.dispose();
});

// Keeps the print iframe open: its print() does nothing, so the test can read what would have been printed.
async function stubPrint(page: Page) {
  await page.addInitScript(() => {
    const get = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow')!.get!;
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      get() {
        const win = get.call(this);
        if (win && this.hasAttribute('data-persian-erp-print')) win.print = () => undefined;
        return win;
      },
    });
  });
}

test('a purchase order prints right to left with its letterhead, every line, the total in words and signatures', async ({
  page,
  context,
  baseURL,
}) => {
  expect(order.number).not.toBe('');
  await stubPrint(page);
  await openAs(page, 'fa-IR', '/admin');
  await page.locator('.ant-layout-header').getByText('خرید', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'سفارش‌های خرید' }).click();
  const row = page
    .locator('.ant-table-tbody tr.ant-table-row')
    .filter({ visible: true })
    .filter({ hasText: order.number });
  await row.getByText('مشاهده', { exact: true }).click();
  const dialog = page.locator('.ant-drawer-content:visible, .ant-modal-content:visible').last();
  await expect(dialog).toContainText(order.number);
  // The lines table pages its rows on screen.
  await expect(dialog.locator('.ant-pagination')).toBeVisible();
  await dialog.getByRole('button', { name: 'چاپ' }).click();

  const frame = page.frameLocator('iframe[data-persian-erp-print]');
  await expect(frame.locator('body')).toContainText(order.number);
  const html = await page
    .locator('iframe[data-persian-erp-print]')
    .evaluate((node: HTMLIFrameElement) => node.contentDocument!.documentElement.outerHTML);
  // Back on screen, the lines table pages its rows again.
  await expect(dialog.locator('.ant-pagination')).toBeVisible();

  // The printed document, in a page of its own on the same origin, so its stylesheets and fonts load.
  const printed = await context.newPage();
  await printed.goto(`${baseURL}/api/__health_check`);
  await printed.setContent(`<!doctype html>${html}`, { waitUntil: 'networkidle' });
  await printed.evaluate(() => document.fonts.ready);
  await printed.emulateMedia({ media: 'print' });
  const root = printed.locator('html');
  await expect(root).toHaveAttribute('dir', 'rtl');
  await expect(root).toHaveAttribute('lang', 'fa');
  expect(await printed.evaluate(() => getComputedStyle(document.body).direction)).toBe('rtl');
  expect(await printed.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain('Vazirmatn');
  await expect(printed.locator('.persian-erp-print-layout > thead')).toContainText(COMPANY);
  await expect(printed.locator('.persian-erp-print-body tr.ant-table-row')).toHaveCount(LINES);
  await expect(printed.locator('.persian-erp-print-body .ant-btn')).toBeHidden();
  await expect(printed.locator('.persian-erp-print-body .ant-pagination')).toBeHidden();
  await expect(printed.locator('.persian-erp-amount-in-words').first()).toContainText('ریال');
  await expect(printed.locator('.persian-erp-print-signature')).toHaveText(['تهیه‌کننده', 'تأییدکننده', 'گیرنده']);
  // "Save as PDF": the text is text, Persian included, not an image.
  const pdf = await printed.pdf({ preferCSSPageSize: true, displayHeaderFooter: false });
  // pdf-parse comes with NocoBase (a dependency of @nocobase/ai), so it is pinned by NOCOBASE_VERSION.
  const pdfParse = require('pdf-parse');
  const { text, numpages } = await pdfParse(pdf);
  expect(numpages).toBeGreaterThan(1);
  // pdf-parse gives the words of some lines in visual order, so a word may come out reversed.
  // Spaces and zero-width non-joiners are not kept the same way in PDF text.
  const flat = (value: string) => value.normalize('NFKC').replace(/[\s\u200c]/g, '');
  const plain = flat(text);
  const has = (word: string) => plain.includes(flat(word)) || plain.includes([...flat(word)].reverse().join(''));
  expect(plain).toContain(order.number);
  for (const word of ['ریال', 'گیرنده', 'شرکت']) expect(has(word), word).toBe(true);
  // The letterhead is on every page, and the footer counts the pages in Persian digits.
  expect(plain.split('شرکت').length - 1).toBe(numpages);
  expect(has('صفحه')).toBe(true);
  expect(plain).toMatch(/[۱-۹]/);
  // The names of this run, the order number and today's date are written the same way every time for the reference
  // image. This is the printed copy, so the page itself is not touched.
  await printed.evaluate(
    ({ run, number }) => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        node.textContent = node
          .textContent!.split(run)
          .join('run')
          .split(number)
          .join('00001')
          .replace(/\d{4}-\d{2}-\d{2}/g, '1405-01-01');
      }
    },
    { run, number: order.number },
  );
  await expect(printed).toHaveScreenshot('fa-IR-print-purchase-order.png', { fullPage: true });

  await printed.close();
});
