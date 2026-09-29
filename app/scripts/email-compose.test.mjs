// "Email" buttons open a composer the owner can actually use.
//
//   node app/scripts/email-compose.test.mjs
//
// They opened Gmail's web composer pinned to the business email — right for
// the one Gmail-using business this came from, and a Gmail sign-in page for an
// owner on Outlook, a custom-domain inbox, or a phone. Now: the owner's choice
// (Settings → Business → Email opens in), else Gmail only for a gmail.com
// address on a computer, else the device's own mail app (mailto:).

import { loadStore } from './tools/ssr-store.mjs';

let pass = 0;
const failures = [];
function eq(got, want, name) {
  if (JSON.stringify(got) === JSON.stringify(want)) pass++;
  else failures.push(`${name} — want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

const { server } = await loadStore();
try {
  const E = await server.ssrLoadModule('/src/lib/emailTemplates.js');
  const B = await server.ssrLoadModule('/src/lib/business.js');
  const t = (app, address, touch) => E.composeTarget({ app, address, touch });
  eq(t('auto', 'owner@gmail.com', false), 'gmail', 'a Gmail address at a computer: Gmail');
  eq(t('auto', 'Owner@GoogleMail.com ', false), 'gmail', '…googlemail too, any case');
  eq(t('auto', 'owner@gmail.com', true), 'mail-app', 'on a phone: the mail app, even for Gmail');
  eq(t('auto', 'owner@ridgelinegutters.ca', false), 'mail-app', 'a custom-domain inbox: the mail app');
  eq(t('auto', 'owner@outlook.com', false), 'mail-app', 'Outlook: the mail app');
  eq(t('auto', '', false), 'mail-app', 'no email set: the mail app');
  eq(t('gmail', 'owner@ridgelinegutters.ca', true), 'gmail', 'the owner chose Gmail (Workspace): Gmail');
  eq(t('mail-app', 'owner@gmail.com', false), 'mail-app', 'the owner chose their mail app: the mail app');
  eq(B.EMAIL_APP_OPTIONS.map((o) => o.value), ['auto', 'gmail', 'mail-app'], 'three choices in Settings');
  eq(B.BUSINESS_SETTINGS_SPECS.find((s) => s.path === 'business.emailApp')?.default, 'auto', 'Automatic by default');
} catch (e) {
  failures.push('the suite itself could not run — ' + (e.stack || e.message));
} finally {
  await server.close();
}

console.log(`email compose: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
process.exit(0);
