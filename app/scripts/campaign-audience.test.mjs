// ═══════════════════════════════════════════════════════════════════════════
// CAMPAIGN AUDIENCES — THE COUNT ON THE CHIP IS THE NUMBER OF PEOPLE TEXTED
// ═══════════════════════════════════════════════════════════════════════════
//
// WHY THIS EXISTS
// ───────────────
// A campaign is the one action in this app that cannot be undone. The number
// on an audience chip is what an operator reads immediately before pressing a
// button that texts that many real customers, so it is not a UI detail — it is
// the last honest thing between Sam and 181 people. It had drifted from the
// truth three separate ways, and every one of them was invisible:
//
//   1. OPTED OUT — counted by the chip, dropped at send.  (fixed before this)
//   2. THE SAME TAG TWICE on one client — counted twice.  (fixed before this)
//   3. THE SAME NUMBER ON TWO RECORDS — two family members sharing a phone, a
//      client who is also a lead — counted twice by the chip and texted once
//      by the runner, because deduplication lived only in planCampaign.
//   4. AN UNSENDABLE NUMBER — a seven-digit local number, or one with an
//      extension glued on — counted as a recipient by the chip and dropped by
//      planCampaign at send time.
//
// So the invariant this file exists to pin is ONE sentence:
//
//        buildAudience(key).recipients.length
//          === planCampaign({ recipients }).queued.length
//
// for EVERY audience the product offers — canned, tag and segment. planCampaign
// is the reduction runCampaign performs immediately before it sends, so the
// right-hand side is literally the head count of the blast. If those two
// numbers can ever differ, the chip is lying.
//
// WHAT ELSE IS PINNED
//   §3  opted out is never counted, by RECORD and by NUMBER, across both books
//   §4  duplicates collapse to one, and the dropped one comes back NAMED
//   §5  the property classifier, against the shapes the real book actually has
//   §6  combined conditions are the intersection you would expect
//   §7  segment keys round-trip (they are persisted on campaign records)
//   §8  blast-fatigue cooldown reads the campaign history, and reads it 's'-only
//   §9  the audience code's copy of the 's' outcome byte still matches the runner
//
// HOW IT RUNS
// ───────────
// campaigns.svelte.js is a runes module that imports the store, which imports
// Firebase. Plain node cannot load it, and a suite that re-implemented the
// audience logic to get around that would be grading a copy against itself and
// would be worth less than no suite at all. So this boots a real vite SSR
// server with Firebase stubbed out and loads THE ACTUAL MODULE — the same
// technique adversarial-data.test.mjs uses for the store.
//
// Run: node v2/scripts/campaign-audience.test.mjs
// ═══════════════════════════════════════════════════════════════════════════

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V2_ROOT = path.join(HERE, '..');

let pass = 0, fail = 0;
const failures = [];
const say = (s = '') => console.log(s);

function ok(name, cond, detail = '') {
  if (cond) { pass++; return true; }
  fail++;
  failures.push(name + (detail ? ' — ' + detail : ''));
  return false;
}
function eq(name, got, want) {
  return ok(name, got === want, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}
function section(label) {
  say('');
  say('─'.repeat(76));
  say(label);
  say('─'.repeat(76));
}

// ═══════════════════════════════════════════════════════════════════════════
// The Firebase stub — nothing here talks to a network, and the store must be
// able to import without one.
// ═══════════════════════════════════════════════════════════════════════════
const FB_ID = '\0cwc-aud-firebase-stub';
const FB_SRC = `
const noop = () => {};
export const initializeApp = () => ({});
export const getApps = () => [];
export const getApp = () => ({});
export const getFirestore = () => ({});
export const initializeFirestore = () => ({});
export const persistentLocalCache = () => ({});
export const persistentMultipleTabManager = () => ({});
export const memoryLocalCache = () => ({});
export const doc = () => ({});
export const collection = () => ({});
export const getDoc = async () => ({ exists: () => false, data: () => ({}) });
export const getDocs = async () => ({ docs: [], forEach: noop });
export const setDoc = async () => {};
export const updateDoc = async () => {};
export const deleteDoc = async () => {};
export const addDoc = async () => ({ id: 'stub' });
export const onSnapshot = () => noop;
export const writeBatch = () => ({ set: noop, update: noop, delete: noop, commit: async () => {} });
export const runTransaction = async () => {};
export const deleteField = () => ({ _delete: true });
export const serverTimestamp = () => new Date().toISOString();
export const query = (...a) => a[0];
export const where = () => ({});
export const orderBy = () => ({});
export const limit = () => ({});
export const getAuth = () => ({ currentUser: null });
export const setPersistence = async () => {};
export const browserLocalPersistence = {};
export const signInWithEmailAndPassword = async () => { throw new Error('stub'); };
export const signOut = async () => {};
export const onAuthStateChanged = () => noop;
export const onIdTokenChanged = () => noop;
export const getStorage = () => ({});
export const ref = () => ({});
export const uploadBytesResumable = () => ({ on: noop, snapshot: {} });
export const getDownloadURL = async () => '';
export const getMetadata = async () => ({});
export const deleteObject = async () => {};
export const listAll = async () => ({ items: [], prefixes: [] });
`;
const firebaseStub = {
  name: 'cwc-aud-firebase-stub', enforce: 'pre',
  resolveId: (id) => /^firebase\/(app|firestore|auth|storage)$/.test(id) ? FB_ID : null,
  load: (id) => id === FB_ID ? FB_SRC : null
};

function installGlobals() {
  if (!globalThis.location) {
    globalThis.location = { hash: '#/', pathname: '/', search: '', host: 'localhost', origin: 'http://localhost', href: 'http://localhost/' };
  }
  if (!globalThis.window) {
    const noop = () => {};
    globalThis.window = {
      addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
      matchMedia: () => ({ matches: false, media: '', addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop }),
      clearInterval: (id) => clearInterval(id), clearTimeout: (id) => clearTimeout(id),
      get location() { return globalThis.location; }
    };
  }
  if (!globalThis.navigator) globalThis.navigator = { onLine: true, userAgent: 'node' };
}

// ═══════════════════════════════════════════════════════════════════════════
// THE FIXTURE — one small book carrying every shape that has ever lied
// ═══════════════════════════════════════════════════════════════════════════
// Ids are deliberately overlapping between the two books (client 60 and lead
// 60 both exist, on different numbers) because client ids and lead ids are
// separate sequences and a classifier that tests a lead's id against a set of
// CLIENT ids would silently mark a stranger commercial.
const DAY = 86_400_000;
const isoDaysAgo = (n) => {
  const d = new Date(Date.now() - n * DAY);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};

const SHARED_PHONE = '705-555-0110';     // Bob AND Dave
const OPTED_PHONE  = '705-555-0150';     // Olive (client) AND Lead Otto

const CLIENTS = [
  { id: 10, name: 'Acme Plaza',     type: 'commercial', service: '',                              phone: '705-555-0100', address: '12 Hurontario St, Collingwood, ON' },
  { id: 11, name: 'Bob Hill',       type: 'recurring',  service: 'Exterior windows',              phone: SHARED_PHONE,   address: '44 Oak St, Collingwood, ON' },
  { id: 12, name: 'Cara Lane',      type: 'one-time',   service: 'Window Cleaning — Residential', phone: '705-555-0120', address: '9 Beach Dr, Wasaga Beach, ON' },
  { id: 13, name: 'Dave Twin',      type: 'recurring',  service: 'Exterior windows',              phone: SHARED_PHONE,   address: '44 Oak St, Collingwood, ON' },
  { id: 14, name: 'Olive Out',      type: 'recurring',  service: '',                              phone: OPTED_PHONE,    address: '3 Pine Rd, Collingwood, ON', smsOptOut: true },
  { id: 15, name: 'Ned NoPhone',    type: 'recurring',  service: '',                              phone: '',             address: '7 Elm St, Collingwood, ON' },
  { id: 16, name: 'Bill BadNumber', type: 'recurring',  service: '',                              phone: '555-1234',     address: '8 Elm St, Collingwood, ON' },
  { id: 17, name: 'Lucy Enquiry',   type: 'lead',       service: '',                              phone: '705-555-0170', address: '5 Maple Ln, Stayner, ON' },
  { id: 18, name: 'Sam Storefront', type: 'recurring',  service: 'Window Cleaning — Commercial',  phone: '705-555-0180', address: '20 Hurontario St, Collingwood, ON' },
  { id: 19, name: 'Uma Unknown',    type: '',           service: '',                              phone: '705-555-0190', address: '1 Ridge Rd, Thornbury, ON' },
  { id: 20, name: 'Bev Business',   type: 'recurring',  service: '',                              phone: '705-555-0200', address: '2 Ridge Rd, Thornbury, ON', businessName: 'Bev Co' },
  { id: 60, name: 'Pete Project',   type: 'recurring',  service: '',                              phone: '705-555-0600', address: '99 Mountain Rd, Collingwood, ON' }
];

const LEADS = [
  { id: 50, name: 'Larry Lot',   service: 'Window Cleaning — Commercial',  phone: '705-555-0500', address: '31 Hurontario St, Collingwood, ON', status: 'new' },
  { id: 51, name: 'Lisa House',  service: 'Window Cleaning — Residential', phone: '705-555-0510', address: '61 Oak St, Collingwood, ON',        status: 'quoted' },
  { id: 52, name: 'Otto Out',    service: 'Window Cleaning — Residential', phone: OPTED_PHONE,    address: '3 Pine Rd, Collingwood, ON',        status: 'new' },
  // Same numeric id as client 60 (Pete, who HAS a commercial project). A
  // classifier that ignores which book a record came from marks this lead
  // commercial. It is a residential lead and must read as one.
  { id: 60, name: 'Nora Namesake', service: 'Window Cleaning — Residential', phone: '705-555-0610', address: '4 Birch Way, Wasaga Beach, ON',   status: 'new' }
];

const JOBS = [
  { id: 900, clientId: 11, date: isoDaysAgo(30),  service: 'Exterior windows', status: 'done', total: 200 },
  { id: 901, clientId: 12, date: isoDaysAgo(500), service: 'Full service',     status: 'done', total: 300 },
  { id: 902, clientId: 10, date: isoDaysAgo(45),  service: 'Storefront glass', status: 'done', total: 800 },
  { id: 903, clientId: 60, date: isoDaysAgo(700), service: 'Exterior windows', status: 'done', total: 250 }
];

const INVOICES = [
  { id: 700, num: 1001, clientId: 12, total: 300, payStatus: 'unpaid', date: isoDaysAgo(20) },
  { id: 701, num: 1002, clientId: 11, total: 200, payStatus: 'paid',   date: isoDaysAgo(28) }
];

const COMMERCIAL_JOBS = [
  { id: 1, projectName: 'Windfall Phase 6', clientId: 60 },     // links Pete
  { id: 2, projectName: 'Hospital glass',   clientId: null }    // the real book's shape: no client link
];

// One blast, five days ago, that actually reached Bob (outcome 's') and failed
// on Cara (outcome 'f'). Cooldown must exclude Bob and NOT Cara.
const CAMPAIGNS = [
  {
    id: 'cmp-old', name: 'Fall cleaning', status: 'sent',
    sentAt: new Date(Date.now() - 5 * DAY).toISOString(),
    audienceKey: 'all',
    recipientRefs: [{ id: 11 }, { id: 12 }],
    results: { total: 2, attempted: 2, sent: 1, failed: 1, outcomes: 'sf' }
  }
];

// ═══════════════════════════════════════════════════════════════════════════
// RUN
// ═══════════════════════════════════════════════════════════════════════════
say('═'.repeat(76));
say('CAMPAIGN AUDIENCES — the chip count IS the head count');
say('═'.repeat(76));

installGlobals();
process.env.VITE_DEMO_SEED = 'empty';

const server = await createServer({
  root: V2_ROOT, configFile: false, logLevel: 'silent', appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  plugins: [firebaseStub, svelte()]
});

try {
  const storeMod = await server.ssrLoadModule('/src/lib/store.svelte.js');
  const C = await server.ssrLoadModule('/src/lib/campaigns.svelte.js');
  const { store } = storeMod;

  store.clients = CLIENTS.map(c => ({ ...c }));
  store.leads = LEADS.map(l => ({ ...l }));
  store.jobs = JOBS.map(j => ({ ...j }));
  store.invoices = INVOICES.map(i => ({ ...i }));
  store.commercialJobs = COMMERCIAL_JOBS.map(x => ({ ...x }));
  store.campaigns = CAMPAIGNS.map(x => ({ ...x }));
  store.quotes = [];
  store.payments = [];

  const BODY = 'Hi {first}, snow clearing is open this winter. Reply YES. Reply STOP to opt out.';
  const names = (list) => list.map(r => r.name).sort();
  const has = (list, name) => list.some(r => r.name === name);
  const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);

  // The audiences under test: every canned key, every shipped preset, and a
  // matrix of hand-built segments.
  const CANNED = C.AUDIENCES.map(a => a.key);
  const PRESETS = C.SEGMENT_PRESETS.map(p => p.key);
  const MATRIX = [
    'seg:book=all',
    'seg:book=all;prop=commercial',
    'seg:book=all;prop=residential',
    'seg:book=all;prop=unknown',
    'seg:book=leads',
    'seg:prop=residential;rhythm=recurring',
    'seg:prop=residential;rhythm=onetime',
    'seg:prop=residential;seen=w365',
    'seg:prop=residential;seen=o365',
    'seg:prop=residential;seen=never',
    'seg:money=unpaid',
    'seg:money=clear',
    'seg:area=collingwood',
    'seg:book=all;prop=commercial;area=collingwood',
    'seg:book=all;cool=30',
    'seg:tag=snow'
  ];
  const ALL_KEYS = [...CANNED, ...PRESETS, ...MATRIX, 'tag:snow', 'tag:nobody-has-this'];

  // ══════════════════════════════════════════════════════════════════════════
  section('§1 · THE INVARIANT — chip count === planCampaign head count');
  // ══════════════════════════════════════════════════════════════════════════
  // planCampaign is the reduction runCampaign performs immediately before the
  // first text leaves the building. If it drops anyone the chip counted, the
  // chip lied.
  for (const key of ALL_KEYS) {
    const a = C.buildAudience(key);
    const plan = C.planCampaign({ body: BODY, name: 'test', audienceKey: key, recipients: a.recipients });
    const label = `[${key}]`;
    eq(`${label} count === recipients.length`, C.audienceCount(key), a.recipients.length);
    eq(`${label} recipients === queued`, plan.queued.length, a.recipients.length);
    ok(`${label} the plan drops nobody`, plan.excluded === 0,
       `plan dropped ${plan.excluded}: ` +
       `${plan.skipped.optedOut.length} opted out, ${plan.skipped.duplicate.length} dup, ${plan.skipped.noPhone.length} bad number`);
    // And the same people, not just the same number of them.
    ok(`${label} queued is the SAME list`,
       JSON.stringify(names(plan.queued)) === JSON.stringify(names(a.recipients)),
       `${JSON.stringify(names(a.recipients))} vs ${JSON.stringify(names(plan.queued))}`);
  }
  say(`  ${ALL_KEYS.length} audiences checked · canned ${CANNED.length} · presets ${PRESETS.length} · segments ${MATRIX.length}`);

  // ══════════════════════════════════════════════════════════════════════════
  section('§2 · SANITY — the fixture reaches the people it should');
  // ══════════════════════════════════════════════════════════════════════════
  const all = C.buildAudience('all');
  // 12 clients: Ned has no number, Bill's is unsendable, Olive opted out,
  // Dave shares Bob's number. 12 - 4 = 8.
  eq('all clients → 8 reachable of 12 records', all.recipients.length, 8);
  ok('all: Bob is in', has(all.recipients, 'Bob Hill'));
  ok('all: legacy type:lead record is still in the client book', has(all.recipients, 'Lucy Enquiry'));

  const everyone = C.buildAudience('seg:book=all');
  // + leads Larry, Lisa, Nora (Otto shares Olive's opted-out number).
  eq('book=all → 11', everyone.recipients.length, 11);

  // ══════════════════════════════════════════════════════════════════════════
  section('§3 · OPT-OUT is never counted — by record and by number, both books');
  // ══════════════════════════════════════════════════════════════════════════
  for (const key of ALL_KEYS) {
    const a = C.buildAudience(key);
    ok(`[${key}] Olive (record-level opt-out) is not a recipient`, !has(a.recipients, 'Olive Out'));
    ok(`[${key}] Otto (a LEAD on Olive's opted-out number) is not a recipient`, !has(a.recipients, 'Otto Out'));
    ok(`[${key}] no recipient carries an opted-out number`,
       !a.recipients.some(r => last10(r.phone) === last10(OPTED_PHONE)));
  }
  eq('all: opted-out count is reported, not silent', all.optedOut, 1);
  ok('all: the opted-out person is NAMED', has(all.excluded.optedOut, 'Olive Out'));
  ok('book=all: both records on the opted-out number are named',
     has(everyone.excluded.optedOut, 'Olive Out') && has(everyone.excluded.optedOut, 'Otto Out'));

  // ══════════════════════════════════════════════════════════════════════════
  section('§4 · DUPLICATES collapse, and unsendable numbers are not recipients');
  // ══════════════════════════════════════════════════════════════════════════
  const bobOrDave = all.recipients.filter(r => last10(r.phone) === last10(SHARED_PHONE));
  eq('two records sharing a number produce ONE recipient', bobOrDave.length, 1);
  eq('the dropped twin is reported', all.duplicate, 1);
  ok('the dropped twin is NAMED', has(all.excluded.duplicate, 'Dave Twin'));
  ok('the dropped twin says who it collided with',
     all.excluded.duplicate[0]?.dupeOf === 'Bob Hill', JSON.stringify(all.excluded.duplicate[0]));

  eq('no-number + unsendable-number are both reported as noPhone', all.noPhone, 2);
  ok('Ned (no number) is named', has(all.excluded.noPhone, 'Ned NoPhone'));
  ok('Bill (7-digit number) is named — the old builder counted him as a recipient',
     has(all.excluded.noPhone, 'Bill BadNumber'));
  ok('Bill is NOT a recipient', !has(all.recipients, 'Bill BadNumber'));

  // A tag carried TWICE by one client is one person.
  store.clients = store.clients.map(c => c.id === 11 ? { ...c, tags: ['snow', 'snow'] } : c);
  store.clients = store.clients.map(c => c.id === 13 ? { ...c, tags: ['snow'] } : c);
  store.clients = store.clients.map(c => c.id === 14 ? { ...c, tags: ['snow'] } : c);
  const tagged = C.buildAudience('tag:snow');
  eq('a duplicated tag on one client counts once', tagged.recipients.length, 1);
  ok('the tag audience is Bob, not Bob+Bob+Dave+Olive', has(tagged.recipients, 'Bob Hill'));
  const tagChips = C.clientTagAudiences();
  const snowChip = tagChips.find(t => t.tag === 'snow');
  ok('the tag chip exists', !!snowChip);
  eq('the tag CHIP count === the tag audience', snowChip?.n, tagged.recipients.length);
  eq('the tag chip count === the plan head count',
     C.planCampaign({ body: BODY, recipients: tagged.recipients }).queued.length, snowChip?.n);
  ok('a tag nobody carries produces no chip', !tagChips.some(t => t.tag === 'nobody-has-this'));
  // put the book back
  store.clients = CLIENTS.map(c => ({ ...c }));

  // ══════════════════════════════════════════════════════════════════════════
  section('§5 · PROPERTY CLASS — measured against the shapes the real book has');
  // ══════════════════════════════════════════════════════════════════════════
  const commIds = new Set([60]);
  const cls = (rec, kind = 'client') => C.propertyClassOf(rec, { commercialIds: commIds, kind });
  eq("type: 'commercial' → commercial",         cls(CLIENTS[0]).kind, 'commercial');
  ok("type: 'commercial' is EXPLICIT",          cls(CLIENTS[0]).explicit);
  eq('service saying Commercial → commercial',  cls(CLIENTS[8]).kind, 'commercial');
  eq('businessName on file → commercial',       cls(CLIENTS[10]).kind, 'commercial');
  eq('a linked commercial project → commercial', cls(CLIENTS[11]).kind, 'commercial');
  eq('service saying Residential → residential', cls(CLIENTS[2]).kind, 'residential');
  ok('service saying Residential is EXPLICIT',   cls(CLIENTS[2]).explicit);
  eq("type: 'recurring' → residential",          cls(CLIENTS[1]).kind, 'residential');
  ok("type: 'recurring' is INFERRED, not explicit — it is a billing rhythm",
     !cls(CLIENTS[1]).explicit);
  eq('no type and no service → unknown',         cls(CLIENTS[9]).kind, 'unknown');
  // The id-collision guard.
  eq('a LEAD whose id matches a commercial client is NOT commercial',
     cls(LEADS[3], 'lead').kind, 'residential');

  const census = C.propertyCensus();
  // THE DENOMINATOR AND THE CHIP MUST DESCRIBE THE SAME BOOK.
  // The census is rendered directly under the property chips as "N of TOTAL
  // records say what kind of property they are". If a `book=all` segment can
  // reach a record the census never counted, those two lines contradict each
  // other on one screen — and the contradiction lands exactly on the chip an
  // operator uses to decide the field is worth filling in.
  //
  // The five legacy enquiry rows in the REAL book (clients carrying
  // type:'lead', measured 2026-08-20 on scripts/_recovery/current.json) are
  // where it drifted: segmentCandidates routes them to the leads side and
  // counts them, so "Property type not on file" reached people the census's
  // `unknown` figure did not mention.
  eq('census counts every record a book=all segment can consider',
     census.total, CLIENTS.length + LEADS.length);
  const censusReach = C.buildAudience('seg:book=all;prop=unknown');
  ok('nobody is reachable under a property class the census does not count',
     censusReach.recipients.length + censusReach.excludedTotal <= census.unknown,
     `prop=unknown reaches ${censusReach.recipients.length} of ${censusReach.recipients.length + censusReach.excludedTotal} records, census says ${census.unknown}`);
  eq('census totals reconcile',
     census.commercial + census.residential + census.unknown, census.total);
  ok('census separates what the record SAID from what we inferred',
     census.marked > 0 && census.inferred > 0,
     `marked ${census.marked}, inferred ${census.inferred}`);

  // ══════════════════════════════════════════════════════════════════════════
  section('§6 · COMBINED CONDITIONS are the intersection you would expect');
  // ══════════════════════════════════════════════════════════════════════════
  const seg = (k) => names(C.buildAudience(k).recipients);
  const same = (name, got, want) =>
    ok(name, JSON.stringify(got) === JSON.stringify([...want].sort()),
       `want ${JSON.stringify([...want].sort())}, got ${JSON.stringify(got)}`);

  same('commercial, both books',
       seg('seg:book=all;prop=commercial'),
       ['Acme Plaza', 'Sam Storefront', 'Bev Business', 'Pete Project', 'Larry Lot']);

  same('commercial AND in Collingwood — Bev (Thornbury) drops out',
       seg('seg:book=all;prop=commercial;area=collingwood'),
       ['Acme Plaza', 'Sam Storefront', 'Pete Project', 'Larry Lot']);

  same('residential clients only (no leads)',
       seg('seg:prop=residential'),
       ['Bob Hill', 'Cara Lane']);

  same('residential AND recurring — Cara is one-time',
       seg('seg:prop=residential;rhythm=recurring'),
       ['Bob Hill']);

  same('residential AND served in the last year — Cara was 500 days ago',
       seg('seg:prop=residential;seen=w365'),
       ['Bob Hill']);

  same('residential AND quiet over a year',
       seg('seg:prop=residential;seen=o365'),
       ['Cara Lane']);
  // Dave shares Bob's number and has no job history of his own. Judged per
  // RECORD he is a customer we have not seen in years; judged per PHONE — the
  // household — we were there 30 days ago. "Quiet 12 months" must not text
  // that number a message saying we have not seen them.
  ok('a twin card with no history inherits the household\'s recency',
     !seg('seg:prop=residential;seen=o365').includes('Dave Twin'));
  ok('and the household is still reachable by the recent-work segment',
     seg('seg:prop=residential;seen=w365').includes('Bob Hill'));

  same('owing money',
       seg('seg:money=unpaid'),
       ['Cara Lane']);

  same('commercial AND owing — nobody, and the empty intersection is empty',
       seg('seg:book=all;prop=commercial;money=unpaid'),
       []);

  same('property type not on file',
       seg('seg:book=all;prop=unknown'),
       ['Uma Unknown', 'Lucy Enquiry']);

  // Adding a condition can only ever shrink the list.
  const wide = C.audienceCount('seg:book=all;prop=commercial');
  const narrow = C.audienceCount('seg:book=all;prop=commercial;area=collingwood');
  ok('a condition added never grows the audience', narrow <= wide, `${narrow} > ${wide}`);

  // ══════════════════════════════════════════════════════════════════════════
  section('§7 · SEGMENT KEYS round-trip — they are persisted on the record');
  // ══════════════════════════════════════════════════════════════════════════
  const roundTrips = [
    { book: 'all', prop: 'commercial', rhythm: 'any', seen: 'w365', money: 'any', area: 'collingwood', tag: '', cool: 30 },
    { book: 'clients', prop: 'residential', rhythm: 'onetime', seen: 'never', money: 'unpaid', area: '', tag: 'snow', cool: 0 },
    { book: 'leads', prop: 'any', rhythm: 'any', seen: 'any', money: 'clear', area: 'wasaga', tag: '', cool: 7 }
  ];
  for (const f of roundTrips) {
    const key = C.segmentKey(f);
    const back = C.parseSegment(key);
    ok(`round-trip ${key}`, JSON.stringify(back) === JSON.stringify({ ...C.SEGMENT_DEFAULTS, ...f }),
       `got ${JSON.stringify(back)}`);
  }
  ok('an unknown condition key decays to the default rather than throwing',
     C.parseSegment('seg:whoKnows=yes;prop=commercial').prop === 'commercial');
  ok('an unknown VALUE decays to any',
     C.parseSegment('seg:prop=nonsense').prop === 'any');
  ok('a value carrying the encoding characters cannot break the key',
     C.segmentKey({ area: 'a;b=c' }) === 'seg:area=a b c', C.segmentKey({ area: 'a;b=c' }));
  ok('cooldown is clamped to a year', C.parseSegment('seg:cool=99999').cool === 365);
  ok('a negative cooldown is off, not backwards', C.parseSegment('seg:cool=-5').cool === 0);

  // The label is what History, the campaign name and the confirmation show.
  for (const key of [...PRESETS, ...MATRIX]) {
    const label = C.audienceLabel(key);
    ok(`[${key}] renders in English`, !!label && !label.startsWith('seg:'), label);
  }
  eq('a segment reads as a sentence',
     C.audienceLabel('seg:book=all;prop=commercial;seen=w365;cool=30'),
     'Commercial · + leads · served in 1y · not texted in 30d');

  // ══════════════════════════════════════════════════════════════════════════
  section('§8 · BLAST FATIGUE — the cooldown reads the campaign history');
  // ══════════════════════════════════════════════════════════════════════════
  const noCool = C.buildAudience('seg:book=all');
  const cooled = C.buildAudience('seg:book=all;cool=30');
  ok('without a cooldown, Bob (texted 5 days ago) is in', has(noCool.recipients, 'Bob Hill'));
  ok('with a 30-day cooldown, Bob is out', !has(cooled.recipients, 'Bob Hill'));
  ok('the cooldown exclusion is NAMED, not silent', has(cooled.excluded.recentlyMessaged, 'Bob Hill'));
  ok('Cara, whose send FAILED, was never actually texted and stays in',
     has(cooled.recipients, 'Cara Lane'));
  eq('a 3-day cooldown does not reach a 5-day-old blast',
     C.buildAudience('seg:book=all;cool=3').recipients.length, noCool.recipients.length);
  eq('messagedSince() agrees with the cooldown',
     C.messagedSince(noCool.recipients, 30).length, cooled.recentlyMessaged);
  // A draft is not a send.
  store.campaigns = [{ ...CAMPAIGNS[0], id: 'cmp-draft', status: 'draft' }];
  eq('a DRAFT never counts as having texted anyone',
     C.buildAudience('seg:book=all;cool=30').recipients.length, noCool.recipients.length);
  // A CONFIRMED delivery ('d', written when Twilio's receipt lands) is still a
  // text that reached the person. A cooldown that only knew 's' would re-blast
  // exactly the people it is most certain heard from us last week.
  store.campaigns = [{ ...CAMPAIGNS[0], results: { ...CAMPAIGNS[0].results, outcomes: 'du' } }];
  const receipted = C.buildAudience('seg:book=all;cool=30');
  ok("a CONFIRMED delivery ('d') still triggers the cooldown", !has(receipted.recipients, 'Bob Hill'));
  ok("an UNDELIVERED message ('u') never wore anybody out — Cara stays in",
     has(receipted.recipients, 'Cara Lane'));
  // A legacy record with no outcome string is treated as "we texted them all".
  store.campaigns = [{ ...CAMPAIGNS[0], results: { total: 2, sent: 2 } }];
  const legacyCooled = C.buildAudience('seg:book=all;cool=30');
  ok('a record with no outcome bytes excludes everyone on it — over-exclude, never double-text',
     !has(legacyCooled.recipients, 'Bob Hill') && !has(legacyCooled.recipients, 'Cara Lane'));
  store.campaigns = CAMPAIGNS.map(x => ({ ...x }));

  // Cooldown must not break the §1 invariant either.
  for (const key of ['seg:book=all;cool=30', 'seg:prop=residential;cool=7', 'seg:book=all;prop=commercial;cool=90']) {
    const a = C.buildAudience(key);
    const plan = C.planCampaign({ body: BODY, recipients: a.recipients });
    eq(`[${key}] cooled count === plan head count`, plan.queued.length, a.recipients.length);
  }

  // ══════════════════════════════════════════════════════════════════════════
  section('§9 · THE OUTCOME BYTE — the audience code and the runner must agree');
  // ══════════════════════════════════════════════════════════════════════════
  // The cooldown reads results.outcomes looking for 's'. The runner writes it.
  // They are deliberately separate constants (the audience code holds no
  // reference into the send path), so the agreement is asserted here instead.
  const SRC = fs.readFileSync(path.join(V2_ROOT, 'src', 'lib', 'campaigns.svelte.js'), 'utf8');
  eq("the send path still writes 's' for a successful send", C.OUTCOME?.SENT, 's');
  eq("and 'd' for a confirmed delivery", C.OUTCOME?.DELIVERED, 'd');
  eq("and 'u' for one that never arrived", C.OUTCOME?.UNDELIVERED, 'u');
  ok("the audience code's copy of the sent byte is still 's'",
     /OUTCOME_SENT\s*=\s*'s'/.test(SRC),
     'the cooldown would read the wrong byte and re-blast people it just texted');
  // The outcome alphabet grew when delivery receipts landed: an 's' becomes
  // 'd' once the receipt confirms it reached the handset. Fatigue is about
  // phones that RECEIVED something, so both bytes must count — a cooldown that
  // only knew 's' would re-blast every CONFIRMED delivery.
  ok("a CONFIRMED delivery ('d') counts as having been texted",
     /TEXTED_OUTCOMES\s*=\s*new Set\(\[\s*OUTCOME_SENT\s*,\s*'d'\s*\]\)/.test(SRC),
     'the cooldown no longer counts delivered messages');
  // And nothing in the audience region may count an audience independently.
  ok('no surface counts an audience except through buildAudience',
     !/recipients\.length\s*\+\s*1/.test(SRC));

  // ══════════════════════════════════════════════════════════════════════════
  section('§10 · EMPTY AND HOSTILE — an audience that finds nobody says nobody');
  // ══════════════════════════════════════════════════════════════════════════
  eq('a segment matching nobody is empty, not undefined',
     C.buildAudience('seg:area=zzzzz').recipients.length, 0);
  ok('an empty segment still returns the full ledger shape',
     !!C.buildAudience('seg:area=zzzzz').excluded.optedOut);
  store.clients = [];
  store.leads = [];
  store.jobs = [];
  store.invoices = [];
  store.campaigns = [];
  store.commercialJobs = [];
  for (const key of ALL_KEYS) {
    const a = C.buildAudience(key);
    ok(`[${key}] survives an empty book`, Array.isArray(a.recipients) && a.recipients.length === 0);
  }
  eq('the census of an empty book is zero, not NaN', C.propertyCensus().total, 0);
  eq('area suggestions on an empty book are an empty list', C.addressAreas().length, 0);
  store.clients = CLIENTS.map(c => ({ ...c }));
  store.leads = LEADS.map(l => ({ ...l }));
  const areas = C.addressAreas(2);
  ok('area suggestions come from the addresses the book actually has',
     areas.some(a => a.token === 'collingwood'), JSON.stringify(areas.slice(0, 6)));
  ok('street SUFFIXES are not offered as areas', !areas.some(a => /^(street|road|drive)$/.test(a.token)));

  // ══════════════════════════════════════════════════════════════════════════
  section('§11 · THE RACK PRICES THE PRESS — a number inside a combining UI');
  // ══════════════════════════════════════════════════════════════════════════
  // The condition rack COMBINES, so a number rendered beside one of its options
  // is only honest if it is the head count of PRESSING that option — the
  // intersection with every condition already set. Two numbers used to sit in
  // that rack that were not:
  //
  //   addressAreas().n        how often a word appears in the book's addresses.
  //                           A record frequency: it counts a client and a lead
  //                           at the same address twice, and it counts people
  //                           with no usable number, an opt-out, or a shared
  //                           phone as if they were all reachable.
  //   clientTagAudiences().n  the tag audience ON ITS OWN — correct for the
  //                           standalone tag chip row below the rack, wrong
  //                           inside it, where the tag is one condition of many.
  //
  // Both rendered identically to a head count. The composer now prices every
  // rack option as audienceCount(segmentKey({...filter, [field]: value})), and
  // the assertions below are the arithmetic that makes the difference concrete
  // rather than theoretical.
  //
  // §10 emptied the store and put back only clients and leads, so the whole
  // fixture goes back first — a commercial PROJECT link and a job history are
  // both conditions under test here.
  store.jobs = JOBS.map(j => ({ ...j }));
  store.invoices = INVOICES.map(i => ({ ...i }));
  store.commercialJobs = COMMERCIAL_JOBS.map(x => ({ ...x }));
  store.campaigns = CAMPAIGNS.map(x => ({ ...x }));

  const collingwood = C.addressAreas(2).find(a => a.token === 'collingwood');
  // Eight client records and three lead records carry the word.
  eq('addressAreas counts RECORDS that mention the word', collingwood?.n, 11);
  // Of those eleven: Olive opted out, Otto is a lead on Olive's number, Ned has
  // no number, Bill's is seven digits, and Dave shares Bob's phone.
  eq('pressing it reaches the people, not the records',
     C.audienceCount('seg:book=all;area=collingwood'), 6);
  eq('and pressing it with Commercial already set reaches fewer still',
     C.audienceCount('seg:book=all;prop=commercial;area=collingwood'), 4);
  ok('so the frequency is never the head count — it overstated by 5 here',
     collingwood.n !== C.audienceCount('seg:book=all;area=collingwood'));

  // The same shape for tags. Bob and Dave share a phone; Olive opted out.
  store.clients = CLIENTS.map(c => (
    [10, 11, 13, 14].includes(c.id) ? { ...c, tags: ['snow'] } : { ...c }
  ));
  const snowChip2 = C.clientTagAudiences().find(t => t.tag === 'snow');
  eq('the standalone tag chip is a head count of the tag alone', snowChip2?.n, 2);
  eq('but inside the rack the same tag intersects, and reaches one',
     C.audienceCount('seg:prop=commercial;tag=snow'), 1);
  ok('a standalone count shown inside the rack would have doubled the truth',
     snowChip2.n !== C.audienceCount('seg:prop=commercial;tag=snow'));

  // THE PRICED NUMBER IS THE NUMBER YOU LAND ON. This is the composer's exact
  // formula, asserted against the audience it produces, for every option in
  // every row of the rack — including the ones that reach nobody, because a 0
  // an operator can read beforehand is the whole point of pricing the press.
  const RACK = {
    book:   ['clients', 'leads', 'all'],
    prop:   ['any', 'commercial', 'residential', 'unknown'],
    rhythm: ['any', 'recurring', 'onetime'],
    money:  ['any', 'unpaid', 'clear'],
    seen:   ['any', 'w365', 'o365', 'never'],
    cool:   [0, 7, 14, 30, 60],
    area:   ['collingwood', 'wasaga', 'thornbury'],
    tag:    ['snow']
  };
  const BASES = [
    { ...C.SEGMENT_DEFAULTS },
    { ...C.SEGMENT_DEFAULTS, book: 'all', prop: 'commercial' },
    { ...C.SEGMENT_DEFAULTS, book: 'all', seen: 'o365', cool: 30 }
  ];
  let priced = 0, zeros = 0;
  for (const base of BASES) {
    for (const [field, values] of Object.entries(RACK)) {
      for (const value of values) {
        const key = C.segmentKey({ ...base, [field]: value });
        const shown = C.audienceCount(key);
        const built = C.buildAudience(key);
        const plan = C.planCampaign({ body: BODY, recipients: built.recipients });
        priced++;
        if (shown === 0) zeros++;
        ok(`[${field}=${value}] priced number === people reached`,
           shown === built.recipients.length && shown === plan.queued.length,
           `shown ${shown}, built ${built.recipients.length}, queued ${plan.queued.length}`);
      }
    }
  }
  say(`  ${priced} rack options priced across ${BASES.length} starting filters · ${zeros} of them reach nobody and say so`);
  store.clients = CLIENTS.map(c => ({ ...c }));
} finally {
  await server.close();
}

say('');
say('═'.repeat(76));
if (fail) {
  say(`FAIL — ${fail} of ${pass + fail}`);
  for (const f of failures) say('  ✗ ' + f);
  say('═'.repeat(76));
  process.exit(1);
}
say(`PASS — ${pass} assertions`);
say('═'.repeat(76));
