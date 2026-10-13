// tidyName: lower-case names get capitals; names typed with capitals don't change.
//   node app/scripts/names.test.mjs
import { tidyName } from '../src/lib/names.js';
import { readFileSync } from 'node:fs';
let pass = 0, fail = 0;
const failures = [];
const eq = (got, want, name) => { if (got === want) pass++; else { fail++; failures.push(`${name} — want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); } };
eq(tidyName('hal smith'), 'Hal Smith', 'lower case → capitals');
eq(tidyName("o'brien"), "O'Brien", 'after an apostrophe');
eq(tidyName('anne-marie roy'), 'Anne-Marie Roy', 'after a hyphen');
eq(tidyName('  hal   smith '), 'Hal Smith', 'spaces tidied');
eq(tidyName('élise côté'), 'Élise Côté', 'accents');
eq(tidyName('McKay'), 'McKay', 'typed capitals kept');
eq(tidyName('ABC Property Mgmt'), 'ABC Property Mgmt', 'a company typed as it is');
eq(tidyName('hal Smith'), 'hal Smith', 'any capital means it was typed on purpose');
eq(tidyName(''), '', 'empty');
eq(tidyName(null), '', 'nothing');
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
for (const f of ['QuoteDrill', 'InvoiceDrill']) {
  const s = read(`../src/lib/${f}.svelte`);
  eq(/createClient\(\{ name: tidyName\(name\) \}\)/.test(s), true, `${f}: a client added from the picker gets a tidy name`);
}
console.log(`names: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
