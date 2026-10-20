// A word space at the edge of an inline {#if} never goes missing.
//
//   node app/scripts/inline-spaces.test.mjs
//
// Svelte trims whitespace at the start and end of a block's content. Inline,
// that eats the word space: `$0.07{#if n > 1} to {n} crew{/if}` rendered
// "$0.07to 2 crew", and Crew's header read "Owed to the crew now· $240 cash".
// A space that must survive is written as an expression — `{' to '}` — which
// Svelte keeps. This walks every component for the two shapes that lose it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.svelte')) files.push(p);
  }
})(SRC);

// Text glued to the left of the block, content opening with a space:
//   "now{#if x} · …"   "date.{:else} Get …"
const LEAD = /[^\s>]\{(?:#if [^}]+|:else(?: if [^}]+)?)\} [A-Za-z·—(,$“]/g;
// Content closing with a space right before the block ends: "and {/if}"
const TRAIL = /[A-Za-z,] \{\/if\}/g;
// An inline element whose text opens with a space: Svelte 5 drops whitespace
// at the start of an element's children too, so `{label}<span> · $6</span>`
// rendered "interior· $6" on every price-book chip.
const ELEM = /<(?:span|b|strong|em|i|small|a)\b[^>]*> [·—–(,]/g;

const failures = [];
for (const f of files) {
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (/^\s*(\/\/|\*|<!--)/.test(line)) return;
    for (const re of [LEAD, TRAIL, ELEM]) {
      re.lastIndex = 0;
      const m = re.exec(line);
      if (m) failures.push(`${path.relative(SRC, f)}:${i + 1}  …${line.slice(Math.max(0, m.index - 20), m.index + 30).trim()}…`);
    }
  });
}

console.log(`inline spaces: ${files.length - failures.length} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
