// Customer sign-off: the record a job keeps, the part the customer's invoice
// shows, and the wiring from the crew's phone to that page.
//
//   node app/scripts/signoff.test.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { signoffRecord, shareSignoff, SIGNOFF_STATEMENT } from '../src/lib/signoff.js';

let pass = 0, fail = 0;
const failures = [];
const ok = (c, name, detail = '') => { if (c) pass++; else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); } };
const eq = (got, want, name) => ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);

const AT = '2026-10-13T20:38:06.943Z';
const URL_ = 'https://firebasestorage.googleapis.com/v0/b/x/o/a.png?alt=media&token=t';
const PATH = 'photos/signoffs/42/signoff-1791923886906.png';

// ── The record ────────────────────────────────────────────────────────────
const r = signoffRecord({ name: '  Hal   Whitmore ', at: AT, by: 'Dana', url: URL_, path: PATH });
eq(r, { name: 'Hal Whitmore', at: AT, by: 'Dana', statement: SIGNOFF_STATEMENT, url: URL_, path: PATH }, 'name tidied; who took it; the statement they signed under; the file');
eq(signoffRecord({ name: 'x'.repeat(200), at: AT }).name.length, 80, 'a name is kept to 80');
ok(!('url' in signoffRecord({ name: 'Hal', at: AT, url: 'javascript:alert(1)' })), 'only a web link is kept as the signature');
ok(!('url' in signoffRecord({ name: 'Hal', at: AT, url: '' })), 'no link, no signature image (demo)');
ok(!('path' in signoffRecord({ name: 'Hal', at: AT, path: '../../photos/jobs/1/a.jpg' })), 'the file path has to be a sign-off file');
ok(!('path' in signoffRecord({ name: 'Hal', at: AT, path: 'photos/signoffs/a/b/signoff-1.png' })), 'not one in some other folder');
eq(signoffRecord({ name: 'Hal', at: AT, by: null }).by, '', 'no viewer name is fine');
eq(SIGNOFF_STATEMENT, 'The work is done to my satisfaction.', 'what they sign under');

// ── What the invoice shows ────────────────────────────────────────────────
eq(shareSignoff({ signoff: r }), { name: 'Hal Whitmore', at: AT, statement: SIGNOFF_STATEMENT, url: URL_ }, 'who, when, the words, the signature — not who took it or the file path');
eq(shareSignoff({ signoff: { name: 'Hal', at: AT } }), { name: 'Hal', at: AT, statement: SIGNOFF_STATEMENT }, 'an older record without the words gets them');
eq(shareSignoff({ signoff: { name: '', at: AT } }), null, 'no name, nothing shown');
eq(shareSignoff({ signoff: { name: 'Hal' } }), null, 'no time, nothing shown');
eq(shareSignoff({}), null, 'not signed');
eq(shareSignoff(null), null, 'no job');

// ── Wiring ────────────────────────────────────────────────────────────────
const here = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(here, '..', rel), 'utf8');
const store = read('src/lib/store.svelte.js');
const mint = store.slice(store.indexOf('export async function mintInvoiceShare'), store.indexOf('export async function mintBundleShare'));
ok(/signoff: \(\(\) => \{/.test(mint) && /store\.jobs\.find\(\(x\) => x\.id === inv\.jobId\)\?\.signoff/.test(mint), 'the invoice share carries the job\'s sign-off');
ok(/s && s\.name && s\.at \? \{ name: s\.name, at: s\.at, statement: s\.statement \|\| '', \.\.\.\(s\.url \? \{ url: s\.url \} : \{\}\) \} : null/.test(mint), 'the same shape as shareSignoff (who, when, words, signature) — never the path or who took it');
const drill = read('src/lib/JobDrill.svelte');
ok(/import SignOff from '\.\/SignOff\.svelte'/.test(drill) && /\{#if hasStarted \|\| isDone \|\| job\.signoff\}\s*<SignOff \{job\} client=\{c\} \/>/.test(drill), 'the job sheet offers it once the work has started');
const so = read('src/lib/SignOff.svelte');
ok(/await uploadSignoff\(job\.id, blob\)/.test(so) && /updateJob\(job\.id, \{ signoff: rec \}\)/.test(so), 'saving uploads the signature then keeps the record on the job');
ok(/mintInvoiceShare\(inv\.num \?\? inv\.id\)/.test(so), 'a bill already out gets the sign-off too');
ok(/disabled=\{empty \|\| name\.trim\(\)\.length < 2\}/.test(so), 'no saving without a name and a signature');
const pub = read('src/lib/InvoicePublic.svelte');
ok(/\{#if inv\?\.signoff && inv\.signoff\.name\}/.test(pub) && /class="doc-signoff"/.test(pub), 'the customer\'s invoice shows it');
const photos = read('src/lib/photos.js');
ok(/export async function uploadSignoff/.test(photos) && /photoPrefix\('signoffs', jobId\)/.test(photos) && /\^image\\\/png\$/.test(photos), 'signatures are PNGs in their own folder');
const pad = read('src/lib/SignaturePad.svelte');
ok(/touch-action: none/.test(pad) && /setPointerCapture/.test(pad) && /devicePixelRatio/.test(pad), 'the pad holds the finger and draws sharp');

console.log(`sign-off: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
