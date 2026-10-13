// Job photos on the customer's invoice: which shares may show them, which
// files are shown, and the links handed out.
//
//   node functions/test/sharePhotos.test.cjs
'use strict';
const SP = require('../lib/sharePhotos.js');
const fs = require('node:fs');
const path = require('node:path');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') { if (cond) pass++; else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); } }
function eq(got, want, name) { ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }

const T = 'inv_1077_abcdef123456';
const share = { org: 'OrgAbc123', jobId: 42, showPhotos: true };
eq(SP.photoPrefix(T, share), 'orgs/OrgAbc123/photos/jobs/42/', 'an invoice that shows photos: its job\'s folder');
eq(SP.photoPrefix(T, { ...share, showPhotos: false }), null, 'hidden by the office');
eq(SP.photoPrefix(T, { ...share, showPhotos: 'yes' }), null, 'only a real true counts');
eq(SP.photoPrefix(T, { ...share, retired: true }), null, 'a retired link');
eq(SP.photoPrefix(T, { ...share, jobId: null }), null, 'no job, no photos');
eq(SP.photoPrefix(T, { ...share, jobId: '../7' }), null, 'a job id can\'t climb out of its folder');
eq(SP.photoPrefix(T, { ...share, org: 'a/b' }), null, 'nor can the business id');
eq(SP.photoPrefix('quote_1077_abcdef123456', share), null, 'quote links are not invoice links');
eq(SP.photoPrefix(T, null), null, 'no share');

const pre = 'orgs/OrgAbc123/photos/jobs/42/';
const tok = (t) => ({ firebaseStorageDownloadTokens: t });
const files = [
  { name: pre + 'z.jpg', contentType: 'image/jpeg', size: 9, meta: { ...tok('tok-after-0001'), uploadedAt: '2026-10-09T15:00:00Z', caption: 'After', w: '1600', h: '1200' } },
  { name: pre + 'a.jpg', contentType: 'image/jpeg', size: 9, meta: { ...tok('tok-before-001,second-token'), uploadedAt: '2026-10-09T13:00:00Z', caption: 'Before' } },
  { name: pre + 'note.txt', contentType: 'text/plain', size: 9, meta: tok('tok-text-00001') },
  { name: pre + 'thumbs/a.jpg', contentType: 'image/jpeg', size: 9, meta: tok('tok-thumb-0001') },
  { name: pre + 'empty.jpg', contentType: 'image/jpeg', size: 0, meta: tok('tok-empty-0001') },
  { name: pre + 'notoken.jpg', contentType: 'image/jpeg', size: 9, meta: {} },
  { name: 'orgs/OrgAbc123/photos/jobs/43/x.jpg', contentType: 'image/jpeg', size: 9, meta: tok('tok-other-0001') }
];
const picked = SP.pickPhotos(files, pre);
eq(picked.map((p) => [p.caption, p.token]), [['Before', 'tok-before-001'], ['After', 'tok-after-0001']], 'images of this job only, with a view token; oldest first; the first token');
eq([picked[1].w, picked[1].h], [1600, 1200], 'the size rides along for the page layout');
eq(SP.pickPhotos(Array.from({ length: 30 }, (_, i) => ({ name: pre + i + '.jpg', contentType: 'image/jpeg', size: 1, meta: tok('tok-many-' + String(i).padStart(4, '0')) })), pre).length, SP.MAX_SHOWN, 'at most twelve');

eq(SP.viewUrl('b.appspot.com', pre + 'a b.jpg', 'tok-1'), 'https://firebasestorage.googleapis.com/v0/b/b.appspot.com/o/orgs%2FOrgAbc123%2Fphotos%2Fjobs%2F42%2Fa%20b.jpg?alt=media&token=tok-1', 'the same link getDownloadURL hands out');
ok(SP.viewUrl('b', 'n', 't', '127.0.0.1:9199').startsWith('http://127.0.0.1:9199/v0/b/b/o/n'), 'the emulator\'s link locally');

// ── Wiring ────────────────────────────────────────────────────────────────
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');
const store = read('app/src/lib/store.svelte.js');
const mint = store.slice(store.indexOf('export async function mintInvoiceShare'), store.indexOf('export async function mintBundleShare'));
ok(/jobId: inv\.jobId \?\? null/.test(mint) && /showPhotos: inv\.jobId != null && inv\.jobId !== '' && inv\.hidePhotos !== true/.test(mint), 'the invoice share names its job and whether photos show (on unless hidden)');
ok(/<JobPhotosPublic enabled=\{inv\?\.showPhotos === true && inv\?\.jobId != null\} \/>/.test(read('app/src/lib/InvoicePublic.svelte')), 'the invoice page shows them');
ok(/hidePhotos: hide/.test(read('app/src/lib/InvoiceDrill.svelte')), 'the invoice sheet can hide them');
ok(/exports\.sharePhotos = require\('\.\/share-photos-fns\.js'\)\.sharePhotos/.test(read('functions/index.js')), 'the function is exported');

console.log(`share photos: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
