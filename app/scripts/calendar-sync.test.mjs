// Calendar sync, the app's half: the button, the links it offers, the
// hosting route and the service worker staying out of the way.
//
//   node scripts/calendar-sync.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
let pass = 0;
const failures = [];
const ok = (c, n) => { if (c) pass++; else failures.push(n); };

const cal = read('app/src/routes/Calendar.svelte');
ok(/<CalendarSubscribe \/>/.test(cal), 'the calendar page has Phone calendar');
const box = read('app/src/lib/CalendarSubscribe.svelte');
ok(/callFunction\('calendarLink'/.test(box), 'the link comes from calendarLink');
ok(/href=\{link\.webcal\}/.test(box), 'Apple Calendar opens the webcal: link');
ok(/calendar\.google\.com\/calendar\/r\?cid=' \+ encodeURIComponent\(link\.webcal\)/.test(box), 'Google Calendar subscribes by cid');
ok(/copyText\(link\.url/.test(box), 'and the plain link can be copied');
ok(/reset: true/.test(box) && /old one stops working/.test(box), 'a leaked link can be replaced');
const fb = JSON.parse(read('firebase.json'));
const app = fb.hosting.find((h) => h.site === 'crewdocket');
const i = app.rewrites.findIndex((r) => r.source === '/cal/**' && r.function?.functionId === 'calendarFeed');
ok(i >= 0 && i < app.rewrites.findIndex((r) => r.source === '**'), '/cal/ reaches the feed, before the app shell catch-all');
ok(/url\.pathname\.startsWith\('\/cal\/'\)\) return;/.test(read('app/public/sw.js')), 'the service worker never answers a feed with the app');
const idx = read('functions/index.js');
ok(/exports\.calendarLink = /.test(idx) && /exports\.calendarFeed = /.test(idx), 'both functions are exported');

console.log(`calendar sync: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
