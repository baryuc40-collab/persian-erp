// Bundles the checks of «Check the model» (lint/index.ts) with bpmn-moddle, bpmnlint and zeebe-bpmn-moddle into
// dist/lint-bundle.js, which src/server/lint.ts loads in a built plugin (STORY-103).
const path = require('path');

module.exports = {
  afterBuild: async (log) => {
    const { build } = require('esbuild');
    const outfile = path.join(__dirname, 'dist', 'lint-bundle.js');
    await build({
      entryPoints: [path.join(__dirname, 'lint', 'index.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node18',
      outfile,
      logLevel: 'warning',
    });
    log(`lint: bundled into ${path.relative(__dirname, outfile)}`);
  },
};
