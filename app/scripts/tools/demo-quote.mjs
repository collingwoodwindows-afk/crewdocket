// A quote link to try the customer's page locally.
//
//   node app/scripts/tools/demo-quote.mjs
//
// With the emulators running (and `npm run dev:local` for the page), this
// signs a throwaway business up, saves a sent quote with three packages and an
// add-on, publishes its share link the way the app does, and prints the URL a
// customer would open. Nothing leaves this machine.

import crypto from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { initializeFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, terminate } from 'firebase/firestore';
import { installBusinessResolvers, publicBusinessSnapshot } from '../../src/lib/business.js';

const PROJECT = 'demo-crewdocket';
const FN = `http://127.0.0.1:5001/${PROJECT}/us-central1`;
const PAGE = process.env.PAGE_ORIGIN || 'http://localhost:5321';

const run = Date.now().toString(36);
const owner = {
  businessName: 'Harbour Window Co', ownerName: 'Sasha Reid', phone: '(705) 555-0100', trade: 'window-cleaning',
  email: `demo.quote.${run}@example.com`, password: crypto.randomBytes(12).toString('base64url')
};
const r = await fetch(`${FN}/createOrg`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: PAGE }, body: JSON.stringify(owner) });
const { org } = await r.json();
if (!org) { console.error('signup failed — are the emulators running?'); process.exit(1); }

const app = initializeApp({ apiKey: 'demo', projectId: PROJECT, authDomain: `${PROJECT}.firebaseapp.com` }, 'demo-quote');
const auth = getAuth(app);
connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
const db = initializeFirestore(app, {});
connectFirestoreEmulator(db, '127.0.0.1', 8080);
await signInWithEmailAndPassword(auth, owner.email, owner.password);
await auth.currentUser.getIdToken(true);

// The letterhead the share carries — built by the app's own snapshot function
// from the settings signup wrote, exactly as the store's mint does.
const settings = (await getDoc(doc(db, 'orgs', org, 'meta', 'shared'))).data()?.settings || {};
installBusinessResolvers({
  rawOverride: (path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), settings),
  reviewUrl: () => ''
});
const business = publicBusinessSnapshot();

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(new Date());
const plus30 = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
const tier = (t, description, rate, on) => ({ description, qty: 1, tier: t, optRate: rate, rate: on ? rate : 0, amount: on ? rate : 0, _key: 'k-' + t });
const items = [
  tier('good', 'Exterior windows', 300, true),
  tier('better', 'Exterior + interior windows', 420, false),
  tier('best', 'Windows, screens and tracks — inside and out', 560, false),
  { description: 'Eavestrough clean', qty: 1, optional: true, optRate: 145, selected: false, rate: 0, amount: 0, _key: 'k-eaves', key: 'eaves' }
];
const quote = {
  id: 1001, num: 1001, status: 'sent', title: 'Spring window clean', clientName: 'Dana Whitfield', contactName: 'Dana Whitfield',
  clientAddress: '14 Birch Lane', date: today, expires: plus30, includeHst: true, depositPct: 25, selectedTier: 'good', items,
  bullets: ['Hand-washed glass, frames and sills', 'Drop cloths under every interior window'], terms: ''
};
const grand = Math.round(300 * 1.13 * 100) / 100;
const token = 'quote_1001_' + Array.from(crypto.randomBytes(12), (b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b & 31]).join('');
await setDoc(doc(db, 'orgs', org, 'quotes', '1001'), { ...quote, shareId: token, subtotal: 300, hst: 39, grand });
await setDoc(doc(db, 'publicShares', token), {
  org, num: 1001, clientName: quote.clientName, clientEmail: '', clientAddress: quote.clientAddress, contactName: quote.contactName,
  service: quote.title, title: quote.title, items, selectedTier: 'good', lines: [], bullets: quote.bullets, bulletsTitle: null, terms: '',
  subtotal: 300, hst: 39, grand, deposit: 0, depositPct: 25, balance: 0, includeHst: true, date: today, expires: plus30, notes: '',
  status: 'sent', business, updatedAt: Date.now()
});
console.log(`${PAGE}/?share=${token}`);
await terminate(db); await deleteApp(app);
process.exit(0);
