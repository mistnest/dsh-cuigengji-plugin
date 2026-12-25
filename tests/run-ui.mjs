import {build} from 'esbuild';
import {chromium} from '@playwright/test';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {startWorkbench} from './helpers/ui-host.mjs';

// Schedule the longer flows first. A suite owns its context, HTTP listener and library.
const suites = [
  'standalone-window', 'creative-memory', 'canvas', 'chapters', 'settings-cleanup',
  'external-reader', 'transfer', 'pet-usage', 'core-workspace',
];

export async function runUI(filters = process.argv.slice(2)) {
  const selected = new Set(filters.map(name => name === 'standalone' ? 'standalone-window' : name));
  for (const name of selected) {
    if (!suites.includes(name)) throw Error('Unknown UI suite ' + name + '. Choose ' + suites.join(', '));
  }
  const queue = suites.filter(name => !selected.size || selected.has(name));
  const started = performance.now();
  const {outputFiles} = await build({
    entryPoints: [join(import.meta.dirname, 'fixtures/ui-entry.tsx')],
    bundle: true, write: false, loader: {'.png': 'dataurl'},
    define: {'process.env.NODE_ENV': '"production"'},
  });
  const bundle = outputFiles[0].text;
  const executablePath = process.env.CHROMIUM_EXECUTABLE ||
    (process.platform === 'win32' ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' : undefined);
  const browser = await chromium.launch({headless: true, executablePath});
  console.log('UI', browser.version(), executablePath || 'Chromium', queue.join(', '));
  const results = [];
  async function runSuite(name) {
    const suite = await import('./ui-' + name + '.mjs');
    const root = await mkdtemp(join(tmpdir(), 'cg-ui-' + name + '-'));
    const errors = [];
    let context, host;
    try {
      context = await browser.newContext({
        viewport: {width: 1440, height: 960}, reducedMotion: 'reduce', ...suite.options,
      });
      context.setDefaultTimeout(10000);
      context.on('page', page => page.on('pageerror', error => errors.push(error)));
      if (name !== 'standalone-window') host = await startWorkbench(root, bundle);
      await suite.default({root, context, bundle, ...host});
      if (errors.length) throw new AggregateError(errors, 'Uncaught browser errors');
    } finally {
      try {
        await context?.close();
      } finally {
        try { await host?.close(); }
        finally { await rm(root, {recursive: true, force: true, maxRetries: 6, retryDelay: 200}); }
      }
    }
  }
  async function worker() {
    while (queue.length) {
      const name = queue.shift(), start = performance.now();
      let ok = false;
      try {
        await runSuite(name);
        ok = true;
      } catch (error) {
        console.error(name, error);
      }
      const seconds = (performance.now() - start) / 1000;
      results.push({name, ok, seconds});
      console.log(ok ? 'PASS' : 'FAIL', name, seconds.toFixed(2) + 's');
    }
  }
  try {
    await Promise.all(Array.from({length: Math.min(4, queue.length)}, worker));
  } finally {
    await browser.close();
  }
  const passed = results.filter(result => result.ok).length;
  console.log('UI ' + passed + '/' + results.length + ' passed in ' + ((performance.now() - started) / 1000).toFixed(2) + 's');
  if (passed !== results.length) process.exitCode = 1;
  return results;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await runUI();
