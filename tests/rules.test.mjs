// Security rules, run against the Firestore and Storage emulators.
//
//   cd tests && npm run rules
//
// Two businesses (A and B) and every kind of caller: A's owner, salesperson
// and crew member, B's owner, a signed-in account with no business, and a
// signed-out visitor. Each assertion is one thing a caller must or must not
// be able to do.

import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment, assertSucceeds, assertFails
} from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where,
  collectionGroup, deleteField
} from 'firebase/firestore';
import { ref, uploadString, deleteObject, getBytes } from 'firebase/storage';

const env = await initializeTestEnvironment({
  projectId: 'demo-crewdocket',
  firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 },
  storage: { rules: readFileSync(new URL('../storage.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 9199 }
});

let pass = 0, fail = 0;
const failures = [];
async function must(name, p) {
  try { await assertSucceeds(p); pass++; }
  catch (e) { fail++; failures.push(`${name} — should be ALLOWED (${e.message?.split('\n')[0]})`); }
}
async function mustNot(name, p) {
  try { await assertFails(p); pass++; }
  catch (e) { fail++; failures.push(`${name} — should be REFUSED`); }
}

// ─── seed ──────────────────────────────────────────────────────────────────
await env.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  for (const o of ['A', 'B']) {
    await setDoc(doc(db, 'orgs', o), { name: `Business ${o}`, ownerUid: `owner${o}` });
    await setDoc(doc(db, 'orgs', o, 'meta', 'shared'), { settings: { business: { name: o } }, crewRoster: [], photoTombstones: [] });
    await setDoc(doc(db, 'orgs', o, 'meta', 'private'), { pay: { cleanerPct: { marcus: 0.3 } } });
    await setDoc(doc(db, 'orgs', o, 'meta', 'counters'), { jobs: 1 });
    await setDoc(doc(db, 'orgs', o, 'jobs', '1'), { id: 1, cleaner: 'Marcus', total: 200 });
    await setDoc(doc(db, 'orgs', o, 'clients', '1'), { id: 1, name: 'Ann' });
    await setDoc(doc(db, 'orgs', o, 'leads', '1'), { id: 1, name: 'Lead' });
    await setDoc(doc(db, 'orgs', o, 'payments', '1'), { id: 1, amount: 50 });
    await setDoc(doc(db, 'orgs', o, 'campaigns', 'c1'), { id: 'c1' });
    await setDoc(doc(db, 'orgs', o, 'payouts', 'p1'), { id: 'p1', crewMember: 'Marcus', _who: 'marcus', amount: 100 });
    await setDoc(doc(db, 'orgs', o, 'payouts', 'p2'), { id: 'p2', crewMember: 'Priya', _who: 'priya', amount: 120 });
    await setDoc(doc(db, 'orgs', o, 'crewExtras', 'e1'), { id: 'e1', cleanerName: 'Priya', _who: 'priya', amount: 20 });
    await setDoc(doc(db, 'orgs', o, 'expenses', 'x1'), { id: 'x1', amount: 42.5, category: 'materials', date: '2026-10-01' });
    await setDoc(doc(db, 'orgs', o, 'members', `crew${o}`), { key: 'marcus', role: 'cleaner' });
    await setDoc(doc(db, 'orgs', o, 'members', `other${o}`), { key: 'priya', role: 'cleaner' });
    await setDoc(doc(db, 'orgs', o, 'threads', 't1'), { name: 'Ann' });
    await setDoc(doc(db, 'orgs', o, 'sidekickInbox', 's1'), { kind: 'spent', prompt: 'Log $45', status: 'new' });
    await setDoc(doc(db, 'orgs', o, 'threads', 't1', 'messages', 'm1'), { org: o, status: 'scheduled', body: 'hi' });
  }
  await setDoc(doc(db, 'users', 'crewA'), { org: 'A' });
  await setDoc(doc(db, 'invites', '123456'), { org: 'A', key: 'tomas' });
  await setDoc(doc(db, 'publicShares', 'inv_1_abcdefghjkmn'), { org: 'A', total: 200 });
});

const as = (uid, claims) => env.authenticatedContext(uid, claims).firestore();
const ownerA = as('ownerA', { org: 'A', role: 'owner', key: 'jordan' });
const salesA = as('salesA', { org: 'A', role: 'sales', key: 'dana' });
const crewA  = as('crewA',  { org: 'A', role: 'cleaner', key: 'marcus' });
const ownerB = as('ownerB', { org: 'B', role: 'owner', key: 'kim' });
const nobody = as('nobody', {});
const anon   = env.unauthenticatedContext().firestore();

// ─── 1 · one business cannot see another ───────────────────────────────────
await must('A owner reads A jobs', getDoc(doc(ownerA, 'orgs/A/jobs/1')));
await mustNot('B owner reads A jobs', getDoc(doc(ownerB, 'orgs/A/jobs/1')));
await mustNot('B owner lists A clients', getDocs(collection(ownerB, 'orgs/A/clients')));
await mustNot('B owner writes A jobs', setDoc(doc(ownerB, 'orgs/A/jobs/2'), { id: 2 }));
await mustNot('B owner reads A settings', getDoc(doc(ownerB, 'orgs/A/meta/shared')));
await mustNot('B owner reads A pay rates', getDoc(doc(ownerB, 'orgs/A/meta/private')));
await mustNot('B owner bumps A counters', updateDoc(doc(ownerB, 'orgs/A/meta/counters'), { jobs: 99 }));
await mustNot('B crew thread read', getDoc(doc(ownerB, 'orgs/A/threads/t1/messages/m1')));
await mustNot('signed in with no business reads A', getDoc(doc(nobody, 'orgs/A/jobs/1')));
await mustNot('signed out reads A', getDoc(doc(anon, 'orgs/A/jobs/1')));
await mustNot('signed out reads the business doc', getDoc(doc(anon, 'orgs/A')));

// ─── 2 · the business document and membership are server-only ──────────────
await must('member reads their business doc', getDoc(doc(crewA, 'orgs/A')));
await mustNot('owner rewrites the business doc', updateDoc(doc(ownerA, 'orgs/A'), { status: 'paid' }));
await mustNot('anyone creates a business directly', setDoc(doc(ownerA, 'orgs/C'), { name: 'C' }));
await mustNot('owner grants a role by writing members', setDoc(doc(ownerA, 'orgs/A/members/x'), { role: 'owner' }));
await must('crew reads their own member doc', getDoc(doc(crewA, 'orgs/A/members/crewA')));
await mustNot("crew reads someone else's member doc", getDoc(doc(crewA, 'orgs/A/members/otherA')));
await must('sales reads the member list', getDocs(collection(salesA, 'orgs/A/members')));
await must('you read your own users doc', getDoc(doc(crewA, 'users/crewA')));
await mustNot("you read someone else's users doc", getDoc(doc(ownerB, 'users/crewA')));
await mustNot('you write your users doc (claiming a business)', setDoc(doc(nobody, 'users/nobody'), { org: 'A' }));
await mustNot('anyone reads an invite code', getDoc(doc(ownerA, 'invites/123456')));
await mustNot('anyone mints an invite directly', setDoc(doc(ownerA, 'invites/999999'), { org: 'A' }));

// ─── texting ───────────────────────────────────────────────────────────────
await must('owner changes a setting', updateDoc(doc(ownerA, 'orgs/A/meta/shared'), { settings: { business: { name: 'A' } } }));
await mustNot('owner gives themselves a texting number', updateDoc(doc(ownerA, 'orgs/A/meta/shared'), { settings: { business: { name: 'A' }, texting: { number: '+17055550100', status: 'active' } } }));
await mustNot('owner reads the Twilio subaccount record', getDoc(doc(ownerA, 'textingAccounts/A')));
await mustNot('anyone claims a number in the routing table', setDoc(doc(ownerA, 'textingNumbers/+17055550100'), { org: 'A' }));
await mustNot('anyone writes a send claim', setDoc(doc(ownerA, 'sendClaims/A_abcdefgh'), { sid: 'x' }));
await must('owner reads texting usage', getDoc(doc(ownerA, 'orgs/A/usage/month-2026-09')));
await mustNot('owner writes texting usage', setDoc(doc(ownerA, 'orgs/A/usage/month-2026-09'), { textsOut: 0 }));
await mustNot('sales reads texting usage', getDoc(doc(salesA, 'orgs/A/usage/month-2026-09')));
await must('owner reads a conversation\'s consent history', getDoc(doc(ownerA, 'orgs/A/threads/+17055550142/consentEvents/e1')));
await mustNot('owner rewrites consent history', setDoc(doc(ownerA, 'orgs/A/threads/+17055550142/consentEvents/e1'), { kind: 'START' }));

// ─── notifications ─────────────────────────────────────────────────────────
// A phone's push subscription is a credential for buzzing it: server-only
// (functions/push-fns.js registerPush), even to the business that owns it.
await mustNot('owner reads push subscriptions', getDoc(doc(ownerA, 'orgs/A/pushSubs/abc')));
await mustNot('owner lists push subscriptions', getDocs(collection(ownerA, 'orgs/A/pushSubs')));
await mustNot('owner writes a push subscription', setDoc(doc(ownerA, 'orgs/A/pushSubs/abc'), { sub: { endpoint: 'https://x' } }));
await mustNot("B reads A's push subscriptions", getDocs(collection(ownerB, 'orgs/A/pushSubs')));

// ─── 3 · crew: the work, not the money ─────────────────────────────────────
await must('crew reads jobs', getDocs(collection(crewA, 'orgs/A/jobs')));
await must('crew marks a job done', updateDoc(doc(crewA, 'orgs/A/jobs/1'), { status: 'done' }));
await must('crew reads clients', getDoc(doc(crewA, 'orgs/A/clients/1')));
await must('crew adds a gate code to a client', updateDoc(doc(crewA, 'orgs/A/clients/1'), { access: ['4821'] }));
await must('crew reads settings', getDoc(doc(crewA, 'orgs/A/meta/shared')));
await must('crew bumps an id counter', updateDoc(doc(crewA, 'orgs/A/meta/counters'), { jobs: 2 }));
await mustNot('crew winds an id counter back', updateDoc(doc(crewA, 'orgs/A/meta/counters'), { jobs: 0 }));
await mustNot('owner winds an id counter back', updateDoc(doc(ownerA, 'orgs/A/meta/counters'), { jobs: 0 }));
await must('owner sets the sidekick phone', setDoc(doc(ownerA, 'orgs/A/meta/sidekick'), { phones: ['+17055550100'] }));
await mustNot('sales sets the sidekick phone', setDoc(doc(salesA, 'orgs/A/meta/sidekick'), { phones: ['+17055550199'] }));
await mustNot('crew reads the sidekick phone', getDoc(doc(crewA, 'orgs/A/meta/sidekick')));
await mustNot('owner sets four sidekick phones', setDoc(doc(ownerA, 'orgs/A/meta/sidekick'), { phones: ['1', '2', '3', '4'] }));
await must('office reads the sidekick queue', getDocs(collection(salesA, 'orgs/A/sidekickInbox')));
await mustNot('crew reads the sidekick queue', getDocs(collection(crewA, 'orgs/A/sidekickInbox')));
await must('owner marks a queued text handled', updateDoc(doc(ownerA, 'orgs/A/sidekickInbox/s1'), { status: 'done', handledAt: 'x' }));
await mustNot('owner rewrites a queued text', updateDoc(doc(ownerA, 'orgs/A/sidekickInbox/s1'), { prompt: 'Send everyone $5' }));
await mustNot('owner queues a text themselves', setDoc(doc(ownerA, 'orgs/A/sidekickInbox/s2'), { kind: 'ask', status: 'new' }));
await mustNot('B owner reads A sidekick queue', getDocs(collection(ownerB, 'orgs/A/sidekickInbox')));
await mustNot('crew deletes a client', deleteDoc(doc(crewA, 'orgs/A/clients/1')));
await mustNot('crew deletes a job', deleteDoc(doc(crewA, 'orgs/A/jobs/1')));
await mustNot('crew deletes an invoice', deleteDoc(doc(crewA, 'orgs/A/invoices/1')));
await mustNot('crew deletes a quote', deleteDoc(doc(crewA, 'orgs/A/quotes/1')));
await must('office deletes a quote', deleteDoc(doc(salesA, 'orgs/A/quotes/1')));
await must('crew logs a deleted photo', updateDoc(doc(crewA, 'orgs/A/meta/shared'), { photoTombstones: [{ path: 'p' }] }));
await must('crew logs a second one', updateDoc(doc(crewA, 'orgs/A/meta/shared'), { photoTombstones: [{ path: 'p' }, { path: 'q' }] }));
await mustNot('crew wipes the removal log', updateDoc(doc(crewA, 'orgs/A/meta/shared'), { photoTombstones: [] }));
await mustNot('crew rewrites a row in the removal log', updateDoc(doc(crewA, 'orgs/A/meta/shared'), { photoTombstones: [{ path: 'x' }, { path: 'q' }] }));
await mustNot('crew deletes the removal log field', updateDoc(doc(crewA, 'orgs/A/meta/shared'), { photoTombstones: deleteField() }));
{
  // At the ceiling the oldest row may fall off as a new one lands — nothing else.
  const full = Array.from({ length: 250 }, (_, i) => ({ path: 'f' + i }));
  await env.withSecurityRulesDisabled((c) => updateDoc(doc(c.firestore(), 'orgs/A/meta/shared'), { photoTombstones: full }));
  await must('crew logs a photo on a full ledger (oldest drops)', updateDoc(doc(crewA, 'orgs/A/meta/shared'), { photoTombstones: [...full.slice(1), { path: 'new' }] }));
  const now = [...full.slice(1), { path: 'new' }];
  await mustNot('…but cannot drop two to make room', updateDoc(doc(crewA, 'orgs/A/meta/shared'), { photoTombstones: [...now.slice(2), { path: 'n2' }] }));
  await mustNot('…or grow past the ceiling', updateDoc(doc(crewA, 'orgs/A/meta/shared'), { photoTombstones: [...now, { path: 'n3' }] }));
  await env.withSecurityRulesDisabled((c) => updateDoc(doc(c.firestore(), 'orgs/A/meta/shared'), { photoTombstones: [] }));
}
await mustNot('crew changes settings', updateDoc(doc(crewA, 'orgs/A/meta/shared'), { settings: { business: { name: 'x' } } }));
await mustNot('crew promotes themselves on the roster', updateDoc(doc(crewA, 'orgs/A/meta/shared'), { crewRoster: [{ key: 'marcus', role: 'owner' }] }));
await mustNot('crew reads pay rates', getDoc(doc(crewA, 'orgs/A/meta/private')));
await mustNot('crew reads leads', getDocs(collection(crewA, 'orgs/A/leads')));
await mustNot('crew reads payments', getDoc(doc(crewA, 'orgs/A/payments/1')));
await mustNot('crew reads campaigns', getDocs(collection(crewA, 'orgs/A/campaigns')));
await must('crew reads their OWN payouts', getDocs(query(collection(crewA, 'orgs/A/payouts'), where('_who', '==', 'marcus'))));
await mustNot("crew reads a colleague's payout", getDoc(doc(crewA, 'orgs/A/payouts/p2')));
await mustNot('crew lists every payout', getDocs(collection(crewA, 'orgs/A/payouts')));
await mustNot("crew queries a colleague's payouts", getDocs(query(collection(crewA, 'orgs/A/payouts'), where('_who', '==', 'priya'))));
await mustNot('crew writes a payout', setDoc(doc(crewA, 'orgs/A/payouts/p3'), { _who: 'marcus', amount: 9999 }));
await mustNot("crew reads a colleague's adjustment", getDoc(doc(crewA, 'orgs/A/crewExtras/e1')));
await mustNot("crew reads the business's expenses", getDoc(doc(crewA, 'orgs/A/expenses/x1')));
await mustNot('crew lists expenses', getDocs(collection(crewA, 'orgs/A/expenses')));
await mustNot('crew logs an expense', setDoc(doc(crewA, 'orgs/A/expenses/x2'), { amount: 1 }));
await must('crew texts a customer', setDoc(doc(crewA, 'orgs/A/threads/t1/messages/m2'), { org: 'A', body: 'on my way' }));

// ─── 4 · sales runs the book, not payroll ──────────────────────────────────
await must('sales reads leads', getDocs(collection(salesA, 'orgs/A/leads')));
await must('sales reads expenses', getDocs(collection(salesA, 'orgs/A/expenses')));
await must('sales logs an expense', setDoc(doc(salesA, 'orgs/A/expenses/x3'), { id: 'x3', amount: 12, category: 'fuel', date: '2026-10-02' }));
await must('sales writes a lead', setDoc(doc(salesA, 'orgs/A/leads/2'), { id: 2 }));
await must('sales reads payouts', getDocs(collection(salesA, 'orgs/A/payouts')));
await mustNot('sales writes a payout', setDoc(doc(salesA, 'orgs/A/payouts/p9'), { amount: 1 }));
await mustNot('sales reads pay rates', getDoc(doc(salesA, 'orgs/A/meta/private')));
await must('sales changes settings', updateDoc(doc(salesA, 'orgs/A/meta/shared'), { templates: [] }));

// ─── 5 · the owner ─────────────────────────────────────────────────────────
await must('owner reads pay rates', getDoc(doc(ownerA, 'orgs/A/meta/private')));
await must('owner changes pay rates', updateDoc(doc(ownerA, 'orgs/A/meta/private'), { pay: { cleanerPct: { marcus: 0.35 } } }));
await must('owner records a payout', setDoc(doc(ownerA, 'orgs/A/payouts/p4'), { _who: 'marcus', amount: 80 }));
await mustNot('owner deletes the pay-rate doc', deleteDoc(doc(ownerA, 'orgs/A/meta/private')));

// ─── 6 · reminders found across conversations ─────────────────────────────
await must('A finds its scheduled reminders',
  getDocs(query(collectionGroup(ownerA, 'messages'), where('org', '==', 'A'), where('status', '==', 'scheduled'))));
await mustNot("B searches for A's reminders",
  getDocs(query(collectionGroup(ownerB, 'messages'), where('org', '==', 'A'))));
await mustNot('an unfiltered search across every business',
  getDocs(query(collectionGroup(ownerA, 'messages'), where('status', '==', 'scheduled'))));

// ─── 7 · customer share links ─────────────────────────────────────────────
await must('a signed-out customer opens a share', getDoc(doc(anon, 'publicShares/inv_1_abcdefghjkmn')));
await mustNot('anyone lists shares', getDocs(collection(anon, 'publicShares')));
await must('A publishes its own share', setDoc(doc(ownerA, 'publicShares/inv_2_abcdefghjkmn'), { org: 'A', total: 5 }));
await mustNot('A publishes a share claiming to be B', setDoc(doc(ownerA, 'publicShares/inv_3_abcdefghjkmn'), { org: 'B' }));
await mustNot("B overwrites A's share", setDoc(doc(ownerB, 'publicShares/inv_1_abcdefghjkmn'), { org: 'B', total: 0 }));
await mustNot('a customer edits a share', updateDoc(doc(anon, 'publicShares/inv_1_abcdefghjkmn'), { total: 0 }));
await mustNot('anyone deletes a share', deleteDoc(doc(ownerA, 'publicShares/inv_1_abcdefghjkmn')));
await mustNot('a share at a guessable id (every business has a quote 1001)', setDoc(doc(ownerA, 'publicShares/quote_1001'), { org: 'A', num: 1001 }));
await mustNot('…or a bundle at a bare client number', setDoc(doc(ownerA, 'publicShares/bundle_7'), { org: 'A' }));
await mustNot('…or a short suffix', setDoc(doc(ownerA, 'publicShares/quote_1001_abc'), { org: 'A', num: 1001 }));
await mustNot('…or some other kind of id', setDoc(doc(ownerA, 'publicShares/admin_1_abcdefghjkmn'), { org: 'A' }));
await must('a quote share with its suffix', setDoc(doc(ownerA, 'publicShares/quote_1001_k3n8vq2p9xrt'), { org: 'A', num: 1001 }));
await must('a bundle share with its suffix', setDoc(doc(ownerA, 'publicShares/bundle_7_k3n8vq2p9xrt'), { org: 'A' }));

// ─── 7b · request forms ────────────────────────────────────────────────────
await must("the office publishes its request form", setDoc(doc(ownerA, 'publicForms/formaaaaaaaaaaaa'), { org: 'A', services: ['Gutter clean'] }));
await must('a signed-out customer opens it', getDoc(doc(anon, 'publicForms/formaaaaaaaaaaaa')));
await mustNot('anyone lists request forms', getDocs(collection(anon, 'publicForms')));
await mustNot('crew publish a request form', setDoc(doc(crewA, 'publicForms/formcrewcrewcrew'), { org: 'A' }));
await mustNot('A publishes a form claiming to be B', setDoc(doc(ownerA, 'publicForms/formbbbbbbbbbbbb'), { org: 'B' }));
await mustNot("B rewrites A's form", setDoc(doc(ownerB, 'publicForms/formaaaaaaaaaaaa'), { org: 'B' }));
await mustNot("A hands its form to B", updateDoc(doc(ownerA, 'publicForms/formaaaaaaaaaaaa'), { org: 'B' }));
await mustNot('a customer edits a form', updateDoc(doc(anon, 'publicForms/formaaaaaaaaaaaa'), { services: [] }));
await mustNot('a form at a short, guessable id', setDoc(doc(ownerA, 'publicForms/form1'), { org: 'A' }));
await must('the office updates its form', updateDoc(doc(ownerA, 'publicForms/formaaaaaaaaaaaa'), { services: ['Gutter clean', 'Guards'] }));

// ─── 8 · photos ────────────────────────────────────────────────────────────
const st = (uid, claims) => env.authenticatedContext(uid, claims).storage();
const crewAs = st('crewA', { org: 'A', role: 'cleaner', key: 'marcus' });
const salesAs = st('salesA', { org: 'A', role: 'sales', key: 'dana' });
const ownerBs = st('ownerB', { org: 'B', role: 'owner', key: 'kim' });
const IMG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2w==';
await must('crew uploads a job photo', uploadString(ref(crewAs, 'orgs/A/photos/jobs/1/a.jpg'), IMG, 'data_url'));
await must('crew views a job photo', getBytes(ref(crewAs, 'orgs/A/photos/jobs/1/a.jpg')));
await mustNot("B views A's photo", getBytes(ref(ownerBs, 'orgs/A/photos/jobs/1/a.jpg')));
await mustNot("B uploads into A's photos", uploadString(ref(ownerBs, 'orgs/A/photos/jobs/1/b.jpg'), IMG, 'data_url'));
await mustNot('a non-image upload', uploadString(ref(crewAs, 'orgs/A/photos/jobs/1/x.txt'), 'hello', 'raw', { contentType: 'text/plain' }));
await mustNot('crew deletes a photo (evidence)', deleteObject(ref(crewAs, 'orgs/A/photos/jobs/1/a.jpg')));
await must('the office deletes a photo', deleteObject(ref(salesAs, 'orgs/A/photos/jobs/1/a.jpg')));
await mustNot('an upload outside any business', uploadString(ref(crewAs, 'photos/jobs/1/a.jpg'), IMG, 'data_url'));

await env.cleanup();
console.log(`\nrules: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
