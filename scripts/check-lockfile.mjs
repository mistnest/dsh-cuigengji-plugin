// Verify package-lock.json is cross-platform complete and npm ci ready before pushing.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

const root = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const lock = JSON.parse(await readFile(resolve(root, 'package-lock.json'), 'utf8'));
const packages = lock.packages || {};
const rootEntry = packages[''];

assert.equal(lock.version, pkg.version, `package-lock.json version (${lock.version}) != package.json (${pkg.version})`);
assert.equal(rootEntry?.version, pkg.version, `package-lock.json root entry version != package.json (${pkg.version})`);

const badRegistries = [];
const missingOptionals = [];
const resolvedNames = new Set(
  Object.keys(packages)
    .filter(k => k.includes('node_modules/'))
    .map(k => k.slice(k.lastIndexOf('node_modules/') + 'node_modules/'.length)),
);

for (const [key, entry] of Object.entries(packages)) {
  if (typeof entry.resolved === 'string' && !entry.resolved.startsWith('https://registry.npmjs.org/')) {
    badRegistries.push(`${key} -> ${entry.resolved}`);
  }
  if (entry.optionalDependencies && typeof entry.optionalDependencies === 'object') {
    for (const optName of Object.keys(entry.optionalDependencies)) {
      if (!resolvedNames.has(optName)) {
        missingOptionals.push(`${optName} (optional dep of ${key || 'root'})`);
      }
    }
  }
}

assert.equal(
  badRegistries.length,
  0,
  `package-lock.json contains non-npmjs registry URLs (regenerate with --registry=https://registry.npmjs.org):\n${badRegistries.slice(0, 10).join('\n')}`,
);
assert.equal(
  missingOptionals.length,
  0,
  `package-lock.json is missing cross-platform optionalDependencies (regenerate with: npm install --package-lock-only --registry=https://registry.npmjs.org):\n${missingOptionals.slice(0, 15).join('\n')}`,
);

console.log(`Verified package-lock.json: ${Object.keys(packages).length} entries, npmjs URLs only, all cross-platform optionalDependencies present.`);
