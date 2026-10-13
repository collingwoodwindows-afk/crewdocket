// Every deep link the app or the server hands out opens the record it names.
//
// Push notifications, the calendar feed and in-app alerts link with
// `#/<list>?id=<n>`; DrillsHost opens the record for that list. A link to a
// list it doesn't map would land on the list and leave the owner hunting.
//
//   node scripts/deep-links.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
let pass = 0;
const failures = [];
const ok = (c, n) => { if (c) pass++; else failures.push(n); };

const host = read('app/src/lib/DrillsHost.svelte');
const routes = new Map([...host.matchAll(/'(\/[a-z]+)': '([a-z]+)'/g)].map((m) => [m[1], m[2]]));
ok(routes.get('/jobs') === 'job' && routes.get('/leads') === 'lead' && routes.get('/quotes') === 'quote' && routes.get('/invoices') === 'invoice' && routes.get('/clients') === 'client', 'the drill host opens ?id= on each list\'s own route');

// Every `#/<route>?id=` built anywhere points at one of those routes.
const files = [
  ...readdirSync(join(ROOT, 'functions')).filter((f) => f.endsWith('.js')).map((f) => 'functions/' + f),
  ...readdirSync(join(ROOT, 'functions/lib')).filter((f) => f.endsWith('.js')).map((f) => 'functions/lib/' + f),
  'app/src/lib/notify.js'
];
let links = 0;
for (const f of files) {
  for (const m of read(f).matchAll(/#\/([a-z]+)\?id=/g)) {
    links++;
    ok(routes.has('/' + m[1]), `${f}: #/${m[1]}?id= opens a record`);
  }
}
ok(links >= 8, `the links were found (${links})`);

// The notification ids the server stamps all map to a page.
const notify = read('app/src/lib/notify.js');
for (const key of ['lead', 'quote', 'invoice', 'ask', 'quote-view', 'thread']) ok(new RegExp(`key === '${key}'`).test(notify), `a "${key}:" notification opens its page`);

console.log(`deep links: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
