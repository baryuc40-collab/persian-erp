// The document the Print button of a details block prints (STORY-116).
//
// @nocobase/plugin-action-print copies the block into an empty iframe, `<html>` without `dir` or `lang`, so the
// rules of rtl-styles.ts (scoped to html[dir='rtl']) and the page's direction are lost, the toolbar buttons and the
// pagination of sub-tables are printed, and a long table is cut where the screen scrolled. This builds the iframe
// document itself:
//
//   <html dir lang>               copied from the page, with all of its stylesheets (fonts, RTL rules, antd)
//     <table class="…-layout">    a table, so the browser repeats <thead> (the letterhead) on every page
//       <thead>  logo, company name, document title
//       <tbody>  the block, then the signature boxes
//
// Page numbers are drawn by @page margin boxes, the only way CSS can count pages; Chrome and Edge print them,
// browsers without margin boxes (Firefox in 2026) leave the footer out. The print itself is the browser's, so
// "Save as PDF" gives text, not an image.

export type PaperSize = 'A4' | 'A5';

export interface PrintHeader {
  companyName?: string;
  logoUrl?: string;
}

export interface PrintOptions {
  header?: PrintHeader;
  /** Shown under the company name, usually the block's title. */
  title?: string;
  /** Labels of the signature boxes at the end of the document; none if empty. */
  signatures?: string[];
  paperSize?: PaperSize;
  /** The footer, with {{page}} and {{pages}}: «صفحه {{page}} از {{pages}}». */
  pageLabel?: string;
  /** The page whose direction, language and stylesheets are copied. */
  source?: Document;
}

export const PRINT_FRAME_ATTRIBUTE = 'data-persian-erp-print';
export const PRINT_CLASS = 'persian-erp-print';

const PAPER: Record<PaperSize, string> = { A4: 'A4 portrait', A5: 'A5 portrait' };

/** A CSS string literal. */
const cssString = (text: string) => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')}"`;

/**
 * The CSS `content` of the page footer: «صفحه {{page}} از {{pages}}» becomes
 * "صفحه " counter(page, persian) " از " counter(pages, persian). Persian pages count in Persian digits.
 */
export function pageCounterContent(label: string, persianDigits: boolean): string {
  const style = persianDigits ? ', persian' : '';
  const parts = label.split(/(\{\{\s*pages?\s*\}\})/).filter(Boolean);
  return parts
    .map((part) => {
      const counter = /^\{\{\s*(pages?)\s*\}\}$/.exec(part);
      return counter ? `counter(${counter[1]}${style})` : cssString(part);
    })
    .join(' ');
}

export function printStyles(options: { paperSize?: PaperSize; pageLabel?: string; persianDigits?: boolean }) {
  const { paperSize = 'A4', pageLabel, persianDigits = false } = options;
  const footer = pageLabel
    ? `@bottom-center { content: ${pageCounterContent(pageLabel, persianDigits)}; font-size: 9pt; color: #555; }`
    : '';
  const P = `.${PRINT_CLASS}`;
  return `
@page { size: ${PAPER[paperSize] || PAPER.A4}; margin: 12mm 12mm 14mm; ${footer} }
html, body { margin: 0; padding: 0; background: #fff; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
${P}-layout { width: 100%; border-collapse: collapse; }
${P}-layout > thead { display: table-header-group; }
${P}-layout > thead > tr > td, ${P}-layout > tbody > tr > td { padding: 0; vertical-align: top; }
${P}-header {
  display: flex; align-items: center; gap: 12px;
  padding-block-end: 8px; margin-block-end: 12px; border-block-end: 1px solid #999;
}
${P}-logo { max-height: 56px; max-width: 160px; object-fit: contain; }
${P}-company { font-size: 14pt; font-weight: 700; }
${P}-title { font-size: 11pt; color: #444; }

/* The block, as on paper: no toolbars, buttons or pagination; every row of a table, with its header on each page. */
${P}-body .ant-btn, ${P}-body .ant-pagination, ${P}-body .ant-table-pagination,
${P}-body .ant-dropdown-trigger, ${P}-body [role='toolbar'] { display: none !important; }
${P}-body .ant-table-body, ${P}-body .ant-table-content, ${P}-body .ant-table-container {
  max-height: none !important; overflow: visible !important;
}
${P}-body .ant-table-header { display: none !important; }
${P}-body .ant-table-cell-fix-left, ${P}-body .ant-table-cell-fix-right,
${P}-body .ant-table-cell-fix-start, ${P}-body .ant-table-cell-fix-end { position: static !important; }
${P}-body table { width: 100% !important; }
${P}-body thead { display: table-header-group; }
${P}-body tr, ${P}-body .ant-formily-item, ${P}-body .ant-form-item { break-inside: avoid; }
${P}-body [data-grid-root] { padding-top: 0 !important; }

${P}-signatures {
  display: grid; grid-template-columns: repeat(var(--persian-erp-signature-count, 3), 1fr); gap: 16px;
  margin-block-start: 32px; break-inside: avoid;
}
${P}-signature { border: 1px solid #999; min-height: 28mm; padding: 6px 10px; font-size: 10pt; }
`;
}

/** Copies the page's stylesheets into the print document, as plugin-action-print does. */
function copyStyles(from: Document, to: Document) {
  from.querySelectorAll('link[rel="stylesheet"], style').forEach((node) => {
    to.head.appendChild(to.importNode(node, true));
  });
}

/**
 * A copy of the block without what has no use on paper. A sub-table that keeps only its body table (antd's sticky
 * header is a second table) gets its header back from the hidden one.
 */
function printableCopy(content: HTMLElement, doc: Document): HTMLElement {
  const copy = doc.importNode(content, true) as HTMLElement;
  copy.querySelectorAll('.ant-table-container').forEach((container) => {
    const child = (className: string) =>
      Array.from(container.children).find((node) => node.classList.contains(className));
    const thead = child('ant-table-header')?.querySelector('thead');
    const bodyTable = child('ant-table-body')?.querySelector('table');
    if (bodyTable && thead && !bodyTable.querySelector('thead')) {
      bodyTable.insertBefore(thead.cloneNode(true), bodyTable.firstChild);
    }
  });
  // Inputs keep what was typed only as a property; the copy needs it as an attribute.
  const inputs = content.querySelectorAll('input');
  copy.querySelectorAll('input').forEach((input, i) => {
    const value = (inputs[i] as HTMLInputElement | undefined)?.value;
    if (value !== undefined) input.setAttribute('value', value);
  });
  return copy;
}

/** Fills an empty document (the print iframe's) with the letterhead, the block and the signature boxes. */
export function buildPrintDocument(doc: Document, content: HTMLElement, options: PrintOptions = {}) {
  const source = options.source || content.ownerDocument;
  const html = doc.documentElement;
  const dir = source.documentElement.getAttribute('dir');
  const lang = source.documentElement.getAttribute('lang');
  if (dir) html.setAttribute('dir', dir);
  if (lang) html.setAttribute('lang', lang);
  doc.title = options.title || source.title;
  copyStyles(source, doc);
  const persianDigits = (lang || '').toLowerCase().startsWith('fa');
  const style = doc.createElement('style');
  style.setAttribute(PRINT_FRAME_ATTRIBUTE, '');
  style.textContent = printStyles({ paperSize: options.paperSize, pageLabel: options.pageLabel, persianDigits });
  doc.head.appendChild(style);
  // The body keeps the classes of the page's body, so styles scoped to them still apply.
  doc.body.className = source.body.className;
  doc.body.classList.add(PRINT_CLASS);

  const layout = doc.createElement('table');
  layout.className = `${PRINT_CLASS}-layout`;
  const { header = {}, title } = options;
  if (header.companyName || header.logoUrl || title) {
    const thead = layout.createTHead();
    const cell = thead.insertRow().insertCell();
    const box = doc.createElement('div');
    box.className = `${PRINT_CLASS}-header`;
    if (header.logoUrl) {
      const logo = doc.createElement('img');
      logo.className = `${PRINT_CLASS}-logo`;
      logo.src = header.logoUrl;
      logo.alt = '';
      box.appendChild(logo);
    }
    const names = doc.createElement('div');
    if (header.companyName) {
      const company = doc.createElement('div');
      company.className = `${PRINT_CLASS}-company`;
      company.textContent = header.companyName;
      names.appendChild(company);
    }
    if (title) {
      const titleNode = doc.createElement('div');
      titleNode.className = `${PRINT_CLASS}-title`;
      titleNode.textContent = title;
      names.appendChild(titleNode);
    }
    box.appendChild(names);
    cell.appendChild(box);
  }
  const body = layout.createTBody().insertRow().insertCell();
  body.className = `${PRINT_CLASS}-body`;
  body.appendChild(printableCopy(content, doc));

  const signatures = (options.signatures || []).filter(Boolean);
  if (signatures.length) {
    const row = doc.createElement('div');
    row.className = `${PRINT_CLASS}-signatures`;
    row.style.setProperty('--persian-erp-signature-count', String(signatures.length));
    for (const label of signatures) {
      const box = doc.createElement('div');
      box.className = `${PRINT_CLASS}-signature`;
      box.textContent = label;
      row.appendChild(box);
    }
    body.appendChild(row);
  }
  doc.body.appendChild(layout);
  return doc;
}

/** Waits for the images (the logo) and fonts of the print document, but not forever. */
async function whenLoaded(doc: Document, timeout = 3000) {
  const images = Array.from(doc.images)
    .filter((img) => !img.complete)
    .map(
      (img) =>
        new Promise((resolve) => {
          img.addEventListener('load', resolve, { once: true });
          img.addEventListener('error', resolve, { once: true });
        }),
    );
  const fonts = (doc as Document & { fonts?: { ready: Promise<unknown> } }).fonts?.ready;
  await Promise.race([
    Promise.all(fonts ? [...images, fonts] : images),
    new Promise((resolve) => setTimeout(resolve, timeout)),
  ]);
}

let lastFrame: HTMLIFrameElement | null = null;

/**
 * Prints `content` through a hidden iframe. The iframe stays until the next print, or until the browser says
 * printing is done, so a test can read what was printed.
 */
export async function printElement(content: HTMLElement, options: PrintOptions = {}) {
  lastFrame?.remove();
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute(PRINT_FRAME_ATTRIBUTE, '');
  Object.assign(frame.style, {
    position: 'fixed',
    insetInlineEnd: '0',
    insetBlockEnd: '0',
    width: '0',
    height: '0',
    border: '0',
    visibility: 'hidden',
  });
  document.body.appendChild(frame);
  lastFrame = frame;
  const win = frame.contentWindow;
  const doc = frame.contentDocument || win?.document;
  if (!win || !doc) {
    frame.remove();
    window.print();
    return;
  }
  doc.open();
  doc.write('<!doctype html><html><head><meta charset="utf-8" /></head><body></body></html>');
  doc.close();
  buildPrintDocument(doc, content, { ...options, source: document });
  await whenLoaded(doc);
  win.addEventListener(
    'afterprint',
    () => {
      if (lastFrame === frame) lastFrame = null;
      frame.remove();
    },
    { once: true },
  );
  win.focus();
  win.print();
}
