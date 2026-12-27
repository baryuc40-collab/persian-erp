// Loads the checks of «Check the model» (STORY-103): dist/lint-bundle.js in a built plugin, which build.config.js
// makes from lint/index.ts with bpmn-moddle, bpmnlint and zeebe-bpmn-moddle in it, or lint/index.ts itself when
// the server runs from the sources (tests, yarn dev). The plugin's build gives each package a server imports a copy
// in dist/node_modules of its own, which does not work for these: zeebe-bpmn-moddle has no main file, and bpmnlint's
// rules need packages its own main file does not.
import type * as Checks from '../../lint';

export type { Finding, FindingCategory, LintOptions, ParsedModel } from '../../lint';

/** The process ID is also the file name on the engine, `<processId>.bpmn`, and an XML ID. */
export const PROCESS_ID = /^[A-Za-z][\w-]*$/;

let checks: Promise<typeof Checks> | null = null;
const load = () =>
  (checks ||= (async () => {
    try {
      // dist/server/lint.js next to dist/lint-bundle.js.
      return require('../lint-bundle.js') as typeof Checks;
    } catch {
      return import('../../lint');
    }
  })());

export const parseModel: typeof Checks.parseModel = async (...args) => (await load()).parseModel(...args);
export const lintModel: typeof Checks.lintModel = async (...args) => (await load()).lintModel(...args);
