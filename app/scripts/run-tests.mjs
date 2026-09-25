// Every app suite, one after another: `npm test`.
//
// Runs each scripts/*.test.mjs in its own node process (the suites stub
// modules and set globals, so they must not share one), prints a one-line
// result per suite and exits non-zero if any failed. Suites that need the
// emulators (accounts.e2e.mjs) are not *.test.mjs and are run from the repo
// root instead; see README.md.

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = fileURLToPath(new URL('.', import.meta.url));
const only = process.argv.slice(2);
const suites = readdirSync(here)
  .filter((f) => f.endsWith('.test.mjs'))
  .filter((f) => !only.length || only.some((o) => f.includes(o)))
  .sort();

const failed = [];
const t0 = Date.now();
for (const f of suites) {
  const r = spawnSync(process.execPath, [join(here, f)], { encoding: 'utf8', cwd: join(here, '..') });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const lines = out.trim().split('\n').filter(Boolean);
  const tally = [...lines].reverse().find((l) => /\d+\s+passed/.test(l) || /PASS|FAIL/.test(l)) || lines[lines.length - 1] || '';
  const good = r.status === 0;
  console.log(`${good ? '✓' : '✗'} ${f.replace('.test.mjs', '').padEnd(24)} ${tally.trim().slice(0, 90)}`);
  if (!good) failed.push({ f, out });
}

console.log(`\n${suites.length - failed.length}/${suites.length} suites green in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
if (failed.length) {
  for (const { f, out } of failed) {
    console.log(`\n──── ${f} ────`);
    console.log(out.trim().split('\n').slice(-30).join('\n'));
  }
  process.exit(1);
}
