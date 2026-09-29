// Hopping from one record to another keeps working: capture, then close.
//
//   node app/scripts/drill-hops.test.mjs
//
// A drill's links to other records ("Casey Morgan →" on an invoice, "Open
// linked job", "Add their phone or email") ran `close(); onClient?.(c.id)`.
// `c` is DERIVED from the drill's own id — and close() nulls that id — so by
// the time `c.id` was read it was undefined, the handler threw, and the tap
// closed the invoice and opened nothing. Every such hop must read its target
// BEFORE closing. Loop variables ({#each … as j}) are safe; the drill's own
// derived records are not, and those are what this scans for.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib');

// Each drill, and the names in it that are derived from its own open id.
const DERIVED = {
  'InvoiceDrill.svelte': ['c', 'inv'],
  'JobDrill.svelte': ['c', 'job', 'linkedInvoice'],
  'QuoteDrill.svelte': ['c', 'q', 'l'],
  'CleanerDrill.svelte': ['upcomingJobs', 'todayJobs', 'theirJobs'],
  'ClientDrill.svelte': ['c', 'client'],
  'LeadDrill.svelte': ['lead', 'l'],
  'SalesDrill.svelte': ['theirJobs']
};

let pass = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else failures.push(name + (detail ? ' — ' + detail : ''));
}

for (const [file, names] of Object.entries(DERIVED)) {
  const p = path.join(LIB, file);
  if (!fs.existsSync(p)) continue;
  const src = fs.readFileSync(p, 'utf8');
  const bad = new RegExp(`close\\(\\);\\s*(?:on[A-Z]\\w*\\?\\.|open[A-Z]\\w*)\\((?:${names.join('|')})\\b`, 'g');
  const hits = src.match(bad) || [];
  ok(hits.length === 0, `${file}: every hop reads its target before closing`, hits.join(' | '));
}

// And the fixed shape is the one in use.
const inv = fs.readFileSync(path.join(LIB, 'InvoiceDrill.svelte'), 'utf8');
ok(/const to = c\.id; close\(\); onClient\?\.\(to\);/.test(inv), 'the invoice → customer hop captures the id first');

console.log(`drill hops: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
