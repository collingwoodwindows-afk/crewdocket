// The preview a texted customer link shows.
//
//   node functions/test/share-page.test.cjs

'use strict';
const P = require('../lib/sharePage.js');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

const biz = { name: 'Northside Lawn Care' };

// ── What it says ───────────────────────────────────────────────────────────
eq(P.previewFor('quote_1001_ab12cd', { num: 1001, grand: 84, expires: '2026-10-29', status: 'sent', business: biz, clientName: 'Jordan Pike' }),
   { siteName: 'Northside Lawn Care', title: 'Quote #1001 from Northside Lawn Care', description: '$84.00 · Tap to view and accept · valid until Oct 29.' },
   'a quote: the business, the number, the amount, the deadline');
ok(!JSON.stringify(P.previewFor('quote_1001_ab12cd', { num: 1001, grand: 84, business: biz, clientName: 'Jordan Pike' })).includes('Jordan'),
   "never the customer's name (previews show on lock screens and in group chats)");
eq(P.previewFor('quote_1001_ab12cd', { num: 1001, grand: 84, status: 'accepted', business: biz }).description, '$84.00 · Accepted — thank you.', 'an accepted quote says so');
eq(P.previewFor('inv_0042_k3n8vq', { num: 42, grand: 1234.5, paid: false, business: biz }),
   { siteName: 'Northside Lawn Care', title: 'Invoice #42 from Northside Lawn Care', description: '$1,234.50 due. Tap to view and pay.' },
   'an invoice: what is due');
eq(P.previewFor('inv_0042_k3n8vq', { num: 42, grand: 80, paid: true, business: biz }).description, 'Paid — thank you.', 'a paid one says thank you');
eq(P.previewFor('bundle_7_ab12cd', { kind: 'bundle', quotes: [{ num: 1 }, { num: 2 }], business: biz }).title, '2 quotes from Northside Lawn Care', 'a proposal bundle');
eq(P.previewFor('quote_1001_ab12cd', { num: 1001, grand: 84 }).title, 'Quote #1001', 'no business name on file: still a sensible title');
eq(P.previewFor('quote_1001_ab12cd', { retired: true }), null, 'a retired link gets no preview');
eq(P.previewFor('lead_1', { num: 1 }), null, 'not a customer link');

// ── Putting it in the page ──────────────────────────────────────────────────
const shell = '<!doctype html><html><head><meta charset="utf-8"><title>CrewDocket</title><meta name="description" content="old"><meta property="og:title" content="old"></head><body><div id="app"></div></body></html>';
const p = P.previewFor('quote_1001_ab12cd', { num: 1001, grand: 84, business: { name: 'Bob & Sons <Lawns>' } });
const out = P.injectPreview(shell, p, 'https://crewdocket.web.app/s/quote_1001_ab12cd');
ok(out.includes('<title>Quote #1001 from Bob &amp; Sons &lt;Lawns&gt;</title>'), 'the title, escaped');
ok(out.includes('<meta property="og:title" content="Quote #1001 from Bob &amp; Sons &lt;Lawns&gt;">'), 'og:title, escaped');
ok(out.includes('<meta name="robots" content="noindex, nofollow">'), 'search engines stay out');
ok(!out.includes('content="old"'), "the shell's own description/og tags are replaced, not doubled");
ok(out.includes('<div id="app"></div>'), 'the app itself is untouched');
eq(P.injectPreview('<html>no head</html>', p, ''), '<html>no head</html>', 'no </head>: the shell as it was');

// ── The path ────────────────────────────────────────────────────────────────
eq(P.tokenFromPath('/s/quote_1001_e3ew9hjdvban'), 'quote_1001_e3ew9hjdvban', '/s/<token>');
eq(P.tokenFromPath('/s/inv_0042_k3n8vq2p9xrt/'), 'inv_0042_k3n8vq2p9xrt', 'a trailing slash is fine');
eq(P.tokenFromPath('/s/..%2Fsecrets'), '', 'anything that is not a token: nothing');
eq(P.tokenFromPath('/x/quote_1001_ab'), '', 'another path: nothing');

// ── The customer page ───────────────────────────────────────────────────────
eq(P.previewFor('hub_7_k3n8vq2p9xrtab12', { kind: 'hub', business: { name: 'Northside Lawn Care' }, totalDue: 124.3, upcoming: [{ date: '2026-10-09' }] }),
   { siteName: 'Northside Lawn Care', title: 'Your page with Northside Lawn Care', description: 'Your visits, bills and quotes in one place.' },
   'a customer page previews without amounts or dates');
eq(P.previewFor('hub_7_k3n8vq2p9xrtab12', { kind: 'retired', retired: true }), null, 'a stopped customer page has no preview');

// ── The request form: /r/<id> ───────────────────────────────────────────────
const form = { business: { name: 'Northside Lawn Care' }, services: ['Mow', 'Spring cleanup', 'Fall cleanup', 'Aeration'], active: true };
eq(P.formIdFromPath('/r/k3n8vq2p9xrtab12'), 'k3n8vq2p9xrtab12', '/r/<id>');
eq(P.formIdFromPath('/r/K3N8VQ2P9XRTAB12/'), 'k3n8vq2p9xrtab12', 'upper case and a trailing slash are fine');
eq(P.formIdFromPath('/r/short'), '', 'an id of the wrong shape: nothing');
eq(P.formIdFromPath('/r/..%2Fsecrets'), '', 'anything that is not an id: nothing');
eq(P.formIdFromPath('/s/k3n8vq2p9xrtab12'), '', 'a customer link is not a form');
eq(P.formPreviewFor('k3n8vq2p9xrtab12', form),
   { siteName: 'Northside Lawn Care', title: 'Request a quote from Northside Lawn Care', description: 'Mow · Spring cleanup · Fall cleanup and more. Tell us what you need — it takes a minute.' },
   'a form: the business and three of its services');
eq(P.formPreviewFor('k3n8vq2p9xrtab12', { ...form, services: ['Mow'] }).description, 'Mow. Tell us what you need — it takes a minute.', 'one service: no "and more"');
eq(P.formPreviewFor('k3n8vq2p9xrtab12', { business: {}, services: [] }).title, 'Request a quote', 'no name, no services: still sensible');
eq(P.formPreviewFor('k3n8vq2p9xrtab12', { ...form, active: false }), null, 'a form that is switched off gets no preview');
eq(P.formPreviewFor('k3n8vq2p9xrtab12', null), null, 'no such form: no preview');
eq(P.formPreviewFor('bad', form), null, 'a malformed id: no preview');

console.log(`share page: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
