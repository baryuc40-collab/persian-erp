#!/usr/bin/env node
// Fails when yarn.lock is missing or lacks a dependency that package.json or a plugin's package.json asks for
// (STORY-109). CI installs with --frozen-lockfile, but Yarn 1 does not always notice a changed workspace manifest,
// so this check says it plainly, before the install.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'];
const HOWTO =
  'Run `yarn install --ignore-engines` and commit yarn.lock, or add the update-lockfile label to the pull request ' +
  '(docs/dev/getting-started.md#وابستگیها).';

/** The patterns (name@range) that yarn.lock has entries for. */
function lockPatterns(text) {
  const patterns = new Set();
  for (const line of text.split('\n')) {
    if (!line || /^[\s#]/.test(line) || !line.endsWith(':')) continue;
    for (const key of line.slice(0, -1).split(/,\s*/)) patterns.add(key.replace(/^"|"$/g, ''));
  }
  return patterns;
}

const nameOf = (pattern) => pattern.slice(0, pattern.indexOf('@', 1));

/**
 * Dependencies of the manifests ({ file: manifest }) that yarn.lock has no entry for. Workspace packages are not
 * locked; a package pinned in the root resolutions may be locked under any range.
 */
function missingEntries(manifests, lockText, resolutions = {}) {
  const patterns = lockPatterns(lockText);
  const lockedNames = new Set([...patterns].map(nameOf));
  const workspaces = new Set(Object.values(manifests).map((m) => m.name));
  const missing = [];
  for (const [file, manifest] of Object.entries(manifests)) {
    for (const field of FIELDS) {
      for (const [name, range] of Object.entries(manifest[field] || {})) {
        if (workspaces.has(name) || patterns.has(`${name}@${range}`)) continue;
        if (name in resolutions && lockedNames.has(name)) continue;
        missing.push(`${file}: ${field}.${name}@${range}`);
      }
    }
  }
  return missing;
}

/** package.json and the manifests of the workspace packages (packages/*\/*, packages/*\/*\/*). */
function readManifests(dir) {
  const manifests = { 'package.json': JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) };
  const walk = (rel, depth) => {
    const abs = path.join(dir, rel);
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'node_modules') continue;
      const child = path.posix.join(rel, entry.name);
      const file = path.join(dir, child, 'package.json');
      if (depth >= 1 && fs.existsSync(file))
        manifests[`${child}/package.json`] = JSON.parse(fs.readFileSync(file, 'utf8'));
      else if (depth < 2) walk(child, depth + 1);
    }
  };
  walk('packages', 0);
  return manifests;
}

function run(dir = root, { log = console.log, error = console.error } = {}) {
  const lockFile = path.join(dir, 'yarn.lock');
  if (!fs.existsSync(lockFile)) {
    error(`yarn.lock is missing. ${HOWTO}`);
    return 1;
  }
  const manifests = readManifests(dir);
  const missing = missingEntries(manifests, fs.readFileSync(lockFile, 'utf8'), manifests['package.json'].resolutions);
  if (missing.length) {
    error(`yarn.lock is out of date: it has no entry for\n${missing.map((m) => `  - ${m}`).join('\n')}\n${HOWTO}`);
    return 1;
  }
  log(`yarn.lock covers the dependencies of ${Object.keys(manifests).length} package.json files`);
  return 0;
}

module.exports = { lockPatterns, missingEntries, readManifests, run };

if (require.main === module) process.exitCode = run();
