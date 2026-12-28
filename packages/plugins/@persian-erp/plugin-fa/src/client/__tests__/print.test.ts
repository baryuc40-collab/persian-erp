import {
  buildPrintDocument,
  pageCounterContent,
  PRINT_CLASS,
  PRINT_SETTINGS_FLOW,
  printStyles,
  registerPrintAction,
  withAllRows,
} from '../print';

const blankDocument = () => document.implementation.createHTMLDocument('');

function sourcePage() {
  const page = document.implementation.createHTMLDocument('سفارش');
  page.documentElement.setAttribute('dir', 'rtl');
  page.documentElement.setAttribute('lang', 'fa-IR');
  const style = page.createElement('style');
  style.textContent = "html[dir='rtl'] .x { margin-inline-start: 4px; }";
  page.head.appendChild(style);
  page.body.innerHTML = `
    <div id="block"><div data-grid-root>
      <div class="ant-form-item">شماره: 1405-00012</div>
      <div class="ant-table-wrapper"><div class="ant-table"><div class="ant-table-container">
        <div class="ant-table-header"><table><thead><tr><th>کالا</th></tr></thead></table></div>
        <div class="ant-table-body" style="max-height: 300px; overflow-y: scroll"><table><tbody><tr><td>پیچ</td></tr></tbody></table></div>
      </div></div><ul class="ant-pagination"><li>1</li></ul></div>
      <button class="ant-btn">ویرایش</button>
      <input value="" />
    </div></div>`;
  (page.querySelector('input') as HTMLInputElement).value = 'تایپ‌شده';
  return page;
}

describe('the print document', () => {
  it('keeps the direction, language and stylesheets of the page', () => {
    const page = sourcePage();
    const doc = buildPrintDocument(blankDocument(), page.getElementById('block'), { source: page });
    expect(doc.documentElement.getAttribute('dir')).toBe('rtl');
    expect(doc.documentElement.getAttribute('lang')).toBe('fa-IR');
    expect(doc.head.textContent).toContain("html[dir='rtl'] .x");
    expect(doc.body.classList.contains(PRINT_CLASS)).toBe(true);
    expect(doc.body.textContent).toContain('شماره: 1405-00012');
  });

  it('puts the letterhead in a repeated table header and the signature boxes at the end', () => {
    const page = sourcePage();
    const doc = buildPrintDocument(blankDocument(), page.getElementById('block'), {
      source: page,
      header: { companyName: 'شرکت نمونه', logoUrl: '/logo.png' },
      title: 'سفارش خرید',
      signatures: ['تهیه‌کننده', 'تأییدکننده', 'گیرنده'],
    });
    const layout = doc.querySelector(`.${PRINT_CLASS}-layout`) as HTMLTableElement;
    expect(layout.tHead.textContent).toContain('شرکت نمونه');
    expect(layout.tHead.textContent).toContain('سفارش خرید');
    expect(layout.tHead.querySelector('img').getAttribute('src')).toBe('/logo.png');
    const boxes = Array.from(doc.querySelectorAll(`.${PRINT_CLASS}-signature`)).map((box) => box.textContent);
    expect(boxes).toEqual(['تهیه‌کننده', 'تأییدکننده', 'گیرنده']);
    // After the block, in the body of the layout.
    const body = layout.tBodies[0];
    expect(body.lastElementChild.querySelector(`.${PRINT_CLASS}-signatures`)).toBeTruthy();
  });

  it('leaves the letterhead and signatures out when there are none', () => {
    const page = sourcePage();
    const doc = buildPrintDocument(blankDocument(), page.getElementById('block'), { source: page });
    expect(doc.querySelector('thead.' + PRINT_CLASS)).toBeNull();
    expect((doc.querySelector(`.${PRINT_CLASS}-layout`) as HTMLTableElement).tHead).toBeNull();
    expect(doc.querySelector(`.${PRINT_CLASS}-signatures`)).toBeNull();
  });

  it('gives a scrolled sub-table its header back, so the header repeats on every page', () => {
    const page = sourcePage();
    const doc = buildPrintDocument(blankDocument(), page.getElementById('block'), { source: page });
    const bodyTable = doc.querySelector('.ant-table-body table');
    expect(bodyTable.querySelector('thead').textContent).toBe('کالا');
    expect(printStyles({})).toContain('.ant-table-header { display: none !important; }');
  });

  it('keeps what was typed into inputs', () => {
    const page = sourcePage();
    const doc = buildPrintDocument(blankDocument(), page.getElementById('block'), { source: page });
    expect(doc.querySelector('input').getAttribute('value')).toBe('تایپ‌شده');
  });

  it('counts pages in Persian digits on Persian pages', () => {
    expect(pageCounterContent('صفحه {{page}} از {{pages}}', true)).toBe(
      '"صفحه " counter(page, persian) " از " counter(pages, persian)',
    );
    expect(pageCounterContent('Page {{page}} of {{pages}}', false)).toBe('"Page " counter(page) " of " counter(pages)');
    expect(printStyles({ paperSize: 'A5', pageLabel: '{{page}}' })).toContain('size: A5 portrait');
  });
});

describe('the Print button', () => {
  const model = (pageSize?: number, flows: string[] = []) => {
    const m: any = {
      props: { pageSize },
      forks: new Set(),
      subModels: {},
      getFlow: (key: string) => (flows.includes(key) ? {} : undefined),
      setProps(key: string, value: unknown) {
        m.props = { ...m.props, [key]: value };
      },
    };
    return m;
  };

  it('prints every row of the sub-tables and puts their page size back', async () => {
    const table = model(10, ['TableAssociation']);
    const fork = model(10);
    fork.getFlow = table.getFlow;
    table.forks.add(fork);
    const other = model(5);
    const block = model();
    block.subModels = { grid: model() };
    block.subModels.grid.subModels = { items: [table, other] };
    const seen = await withAllRows(block, () => [table.props.pageSize, fork.props.pageSize, other.props.pageSize]);
    expect(seen).toEqual([Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, 5]);
    expect([table.props.pageSize, fork.props.pageSize]).toEqual([10, 10]);
  });

  it('replaces the print flow of plugin-action-print and adds its print settings', () => {
    const flows: Record<string, any> = {};
    const PrintActionModel: any = { registerFlow: (def: any) => (flows[def.key] = def) };
    const engine: any = {
      getModelClass: (name: string) => (name === 'PrintActionModel' ? PrintActionModel : undefined),
    };
    expect(registerPrintAction(engine)).toBe(true);
    expect(flows.print.on).toBe('click');
    expect(Object.keys(flows[PRINT_SETTINGS_FLOW].steps)).toEqual(['signatures', 'paperSize']);
    // Only once, and false while plugin-action-print is not loaded.
    expect(registerPrintAction(engine)).toBe(true);
    expect(registerPrintAction({ getModelClass: () => undefined } as any)).toBe(false);
  });
});
