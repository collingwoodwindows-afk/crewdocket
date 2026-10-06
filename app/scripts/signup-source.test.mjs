// Where a new business came from: tags read off the signup link.
//
//   node app/scripts/signup-source.test.mjs
import { sourceFromUrl } from '../src/lib/signupSource.js';

let pass = 0;
const failures = [];
const eq = (got, want, name) => { if (JSON.stringify(got) === JSON.stringify(want)) pass++; else failures.push(`${name} — want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); };
const at = (search, hash = '', referrer = '') => sourceFromUrl({ search, hash }, referrer);

eq(at('', '#/signup?ref=site-hero'), { ref: 'site-hero' }, 'a ref on the hash route is read');
eq(at('?utm_source=Reddit&utm_campaign=launch', '#/signup'), { utm_source: 'reddit', utm_campaign: 'launch' }, 'utm tags on the query are read and lowercased');
eq(at('?ref=a', '#/signup?ref=b'), { ref: 'a' }, 'the query string wins over the hash');
eq(at('', '#/signup?ref=<b>hi'), null, 'a junk tag is dropped');
eq(at('', '#/signup', 'https://www.google.com/search?q=x'), { referrer: 'google.com' }, 'the referring site is kept by host only');
eq(at('', '#/signup', 'https://crewdocket.com/'), null, 'our own site is not a referrer');
eq(at('', '#/signup', 'not a url'), null, 'a broken referrer is ignored');
eq(at('', '#/signup'), null, 'no tags, no source');

console.log(`signup source: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
