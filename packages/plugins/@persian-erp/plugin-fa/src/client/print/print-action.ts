// The Print button of details blocks on modern pages (STORY-116). @nocobase/plugin-action-print registers
// PrintActionModel with a "print" click flow that copies the block into an iframe; this replaces that flow with one
// that prints through print-document.ts, and adds the button's own print settings (signature boxes, paper size).
//
// The flow registry of a model class is keyed by flow key, so registering "print" again replaces the plugin's flow
// without a patch. The settings live on the button, next to its title and icon, so each document can have its own.

import type { FlowEngine } from '@nocobase/flow-engine';
// @ts-ignore
import pkg from '../../../package.json';
import { PaperSize, PrintHeader, printElement } from './print-document';

export const PRINT_SETTINGS_FLOW = 'persianErpPrintSettings';

type AnyModel = any;

const tExpr = (key: string) => `{{t(${JSON.stringify(key)}, { ns: ${JSON.stringify(pkg.name)} })}}`;

// Set by the client plugin from Settings > Persian.
let printHeader: PrintHeader = {};
export const setPrintHeader = (header: PrintHeader | null | undefined) => {
  printHeader = header || {};
};
export const getPrintHeader = () => printHeader;

const asElement = (value: unknown): HTMLElement | null =>
  value && typeof value === 'object' && (value as Node).nodeType === 1 ? (value as HTMLElement) : null;

/** The element plugin-action-print would print: the block's field grid, or the whole block. */
export function printableElement(block: AnyModel): HTMLElement | null {
  const container = asElement(block?.subModels?.grid?.gridContainerRef?.current);
  if (container) return (container.querySelector('[data-grid-root]') as HTMLElement) || container;
  return asElement(block?.context?.ref?.current);
}

/** The block's models and the forks they render through, depth first. */
function eachModel(model: AnyModel, visit: (model: AnyModel) => void) {
  if (!model) return;
  visit(model);
  model.forks?.forEach?.((fork: AnyModel) => visit(fork));
  for (const sub of Object.values(model.subModels || {})) {
    for (const child of Array.isArray(sub) ? sub : [sub]) eachModel(child, visit);
  }
}

const nextFrames = () =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 50))));

/**
 * Shows every row of the block's sub-tables (DisplaySubTableFieldModel pages its rows in the browser), runs `work`,
 * and puts the page sizes back.
 */
export async function withAllRows<T>(block: AnyModel, work: () => Promise<T> | T): Promise<T> {
  const changed: [AnyModel, unknown][] = [];
  eachModel(block, (model) => {
    if (typeof model.getFlow !== 'function' || !model.getFlow('TableAssociation')) return;
    const current = model.props?.pageSize;
    changed.push([model, current]);
    model.setProps('pageSize', Number.MAX_SAFE_INTEGER);
  });
  if (!changed.length) return work();
  try {
    await nextFrames();
    return await work();
  } finally {
    for (const [model, pageSize] of changed.reverse()) model.setProps('pageSize', pageSize);
  }
}

function blockTitle(block: AnyModel): string {
  const title = block?.getStepParams?.('cardSettings', 'titleDescription')?.title || block?.collection?.title || '';
  return title && typeof block?.translate === 'function' ? block.translate(title) : title;
}

export async function printBlock(block: AnyModel, settings: { signatures?: boolean; paperSize?: PaperSize } = {}) {
  if (!block) return;
  const t = (key: string, options: Record<string, unknown> = {}) =>
    block.flowEngine?.translate ? block.flowEngine.translate(key, { ns: [pkg.name, 'client'], ...options }) : key;
  await withAllRows(block, async () => {
    const content = printableElement(block);
    if (!content) return;
    await printElement(content, {
      header: printHeader,
      title: blockTitle(block),
      paperSize: settings.paperSize || 'A4',
      signatures: settings.signatures ? [t('Prepared by'), t('Approved by'), t('Received by')] : [],
      // The counters are drawn by CSS (print-document.ts), so the placeholders are handed back as they are.
      pageLabel: t('Page {{page}} of {{pages}}', { page: '{{page}}', pages: '{{pages}}' }),
    });
  });
}

/** Replaces the print flow of PrintActionModel; false if plugin-action-print has not registered it (yet). */
export function registerPrintAction(flowEngine: FlowEngine): boolean {
  const PrintActionModel = flowEngine.getModelClass('PrintActionModel') as AnyModel;
  if (!PrintActionModel || PrintActionModel.__persianErpPrint) return !!PrintActionModel;
  PrintActionModel.__persianErpPrint = true;

  PrintActionModel.registerFlow({
    key: PRINT_SETTINGS_FLOW,
    title: tExpr('Print layout'),
    sort: 900,
    steps: {
      signatures: {
        title: tExpr('Signature boxes'),
        uiSchema: {
          enabled: {
            type: 'boolean',
            'x-decorator': 'FormItem',
            'x-component': 'Switch',
            'x-decorator-props': { tooltip: tExpr('Prepared by, approved by and received by, below the last page') },
          },
        },
        defaultParams: { enabled: false },
        handler() {},
      },
      paperSize: {
        title: tExpr('Paper size'),
        uiSchema: {
          size: {
            type: 'string',
            'x-decorator': 'FormItem',
            'x-component': 'Select',
            enum: [
              { label: 'A4', value: 'A4' },
              { label: 'A5', value: 'A5' },
            ],
          },
        },
        defaultParams: { size: 'A4' },
        handler() {},
      },
    },
  });

  PrintActionModel.registerFlow({
    key: 'print',
    title: tExpr('Print'),
    on: 'click',
    steps: {
      print: {
        async handler(ctx: AnyModel) {
          const block = ctx?.blockModel || ctx?.model?.context?.blockModel;
          const model = ctx?.model;
          await printBlock(block, {
            signatures: !!model?.getStepParams?.(PRINT_SETTINGS_FLOW, 'signatures')?.enabled,
            paperSize: model?.getStepParams?.(PRINT_SETTINGS_FLOW, 'paperSize')?.size,
          });
        },
      },
    },
  });
  return true;
}
