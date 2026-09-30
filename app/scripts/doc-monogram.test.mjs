// Customer documents carry the business's own mark.
//
//   node app/scripts/doc-monogram.test.mjs
//
// The quote, the invoice and the proposal bundle headed every business's
// documents with the forked app's window-pane glyph — a window-cleaning logo
// on a lawn company's quote. They show the business's initials now.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib');
const read = (f) => fs.readFileSync(path.join(LIB, f), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name) { if (cond) pass++; else failures.push(name); }

for (const [file, cls] of [['QuotePublic.svelte', 'doc-mark'], ['InvoicePublic.svelte', 'doc-mark'], ['BundlePublic.svelte', 'brand-mark']]) {
  const src = read(file);
  ok(src.includes(`<span class="${cls}" aria-hidden="true">{BIZ.name ? initials(BIZ.name) : ''}</span>`), `${file}: the business's initials`);
  ok(!src.includes(`.${cls}::before`), `${file}: no window-pane cross`);
}

console.log(`doc monogram: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
