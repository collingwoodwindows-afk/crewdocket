// A business's request form: what it offers, where it lives, and that the old
// Formspree front door is gone.
//
//   node app/scripts/lead-form.test.mjs
//
// The form itself runs end to end in leads.e2e.mjs (emulators) and its
// server rules in functions/test/leads.test.cjs. This pins the app side:
// the service list a customer picks from, the /?form= route, and the Leads
// page pointing at the form instead of at Formspree.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { formServicesFrom } from '../src/lib/leadFormServices.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..', 'src');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');
const L = createRequire(import.meta.url)(path.resolve(HERE, '..', '..', 'functions', 'lib', 'leads.js'));

let pass = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else failures.push(name + (detail ? ' — ' + detail : ''));
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

// ─── 1. What the form offers ──────────────────────────────────────────────
eq(formServicesFrom([
  { label: 'Gutter cleaning · per foot' }, { label: 'Gutter cleaning · standard home' },
  { label: 'Downspout clearing' }, { label: 'Minimum visit charge' }, { label: 'Travel fee' },
  { label: 'Window cleaning - exterior' }, { label: 'Window cleaning - interior' }, { label: '' }, null
]), ['Gutter cleaning', 'Downspout clearing', 'Window cleaning'],
'unit variants become one choice; charges and blanks are not choices');
eq(formServicesFrom(Array.from({ length: 40 }, (_, i) => ({ label: 'Service ' + i }))).length, 24, 'at most 24 choices');
eq(formServicesFrom(undefined), [], 'no price book, no choices');
ok(formServicesFrom([{ label: 'Hand-washed screens' }])[0] === 'Hand-washed screens', 'a hyphen inside a word is not a split');

// Every label the app publishes passes the server's own check on submit.
{
  const offered = formServicesFrom([{ label: 'Gutter cleaning · per foot' }, { label: 'Seam and corner resealing' }]);
  const r = L.validateRequest({ name: 'Dana Whitfield', phone: '705-555-0142', services: offered }, { services: offered });
  eq(r.value && r.value.services, offered, 'the server accepts exactly what the form offers');
}

// ─── 2. Where it lives ────────────────────────────────────────────────────
{
  const app = read('PublicApp.svelte');
  const main = read('main.js');
  const html = fs.readFileSync(path.resolve(SRC, '..', 'index.html'), 'utf8');
  ok(/hasForm \? 'form' :/.test(app) && /<LeadFormPublic \{formId\}/.test(app), '/?form= renders the request form');
  ok(/onbusiness=\{\(b\) => \{ business = b \|\| null; \}\}/.test(app.slice(app.indexOf('<LeadFormPublic'))), "…under the business's own letterhead");
  ok(/isFormLocation\(\) \|\| isShareLocation\(\)/.test(main), 'main.js boots the public page for a form link (never the sign-in screen)');
  ok(/const hasForm = isFormLocation\(\);/.test(app) && /const formId = formIdFromLocation\(\);/.test(app), 'the page reads /r/<id> and the older /?form=<id> alike');
  ok(/`\$\{appOrigin\(\)\}\/r\/\$\{id\}`/.test(read('lib/leadForm.js')), 'the link the office copies is /r/<id> (it previews with the business name)');
  ok(/\/\[sr\]\\\//.test(html), '…and the first paint stays off /r/ links too');
  ok(/\(share\|form\|inv\)=/.test(html), 'the first paint shows no sign-in card for a form link either');
  const form = read('lib/LeadFormPublic.svelte');
  ok(/fnUrl\('leadSubmit'\)/.test(form) && /website: website_/.test(form) && /elapsedMs:/.test(form), 'it posts to leadSubmit with the bot checks');
  ok(/class="lf-hp" aria-hidden="true"/.test(form) && /tabindex="-1"/.test(form), 'the bot field is hidden from people and keyboards');
  for (const id of ['lf-name', 'lf-phone', 'lf-email', 'lf-address', 'lf-message']) {
    ok(form.includes(`for="${id}"`) && form.includes(`id="${id}"`), `${id} has a linked label`);
  }
}

// ─── 3. The Leads page points at the form ─────────────────────────────────
{
  const leads = read('routes/Leads.svelte');
  ok(/<LeadFormPanel bind:open=\{formOpen\}/.test(leads), 'the Leads page has the request-form panel');
  ok(/onclick=\{\(\) => formOpen = true\}/.test(leads) && />Request form</.test(leads), '…one tap from the header');
  ok(!/Formspree —|isn't connected/.test(leads), 'no Formspree banner');
  ok(/formHasDelivered\(store\.leads\)/.test(leads), 'the "get the link" notice retires once a request has come in');
  const panel = read('lib/LeadFormPanel.svelte');
  ok(/publishLeadForm\(\)/.test(panel), 'opening the panel makes or refreshes the form');
  const lf = read('lib/leadForm.js');
  ok(/business: publicBusinessSnapshot\(\)/.test(lf) && /services: formServicesFrom\(book\)/.test(lf) && /\.\.\.formPayload\(\)/.test(lf) && /active: true/.test(lf), 'the published form carries the letterhead and the services');
}

console.log(`lead form: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
