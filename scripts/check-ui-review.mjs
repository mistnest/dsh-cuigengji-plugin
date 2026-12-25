// Use the same module filters, isolation and failure status as npm run test:ui.
import {runUI} from '../tests/run-ui.mjs';

const results = await runUI();
console.log(JSON.stringify({ok: results.every(r => r.ok), total: results.length,
  passed: results.filter(r => r.ok).length, results}));
