// A throwaway business on the emulators, to sign in to locally.
//
//   node app/scripts/tools/local-owner.mjs [phone] [trade]
//   node app/scripts/tools/local-owner.mjs 403-555-0100 pressure-washing
//
// Signs a business up through the real createOrg (so the phone's area code
// picks its province, tax and time zone, and the trade its price list), then
// saves the login to .emulator-local/local-owners.json — gitignored, emulator
// only — and prints the email. Sign in at http://localhost:5321 with
// `npm run dev:local`. Nothing leaves this machine.

import crypto from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const FN = 'http://127.0.0.1:5001/demo-crewdocket/us-central1';
const STORE = fileURLToPath(new URL('../../../.emulator-local/local-owners.json', import.meta.url));

const phone = process.argv[2] || '403-555-0100';
const trade = process.argv[3] || 'window-cleaning';
const run = Date.now().toString(36);
const owner = {
  businessName: `Local Test Co ${run.slice(-4).toUpperCase()}`,
  ownerName: 'Robin Test',
  phone,
  trade,
  email: `owner.${run}@local.test`,
  password: crypto.randomBytes(12).toString('base64url')
};

const r = await fetch(`${FN}/createOrg`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5321' },
  body: JSON.stringify(owner)
});
const out = await r.json().catch(() => ({}));
if (!out.org) { console.error('signup failed — are the emulators running?', JSON.stringify(out)); process.exit(1); }

let saved = [];
try { saved = JSON.parse(readFileSync(STORE, 'utf8')); } catch { /* first one */ }
saved.push({ org: out.org, email: owner.email, password: owner.password, phone, trade, at: new Date().toISOString() });
mkdirSync(dirname(STORE), { recursive: true });
writeFileSync(STORE, JSON.stringify(saved, null, 2));
console.log(`${owner.email}  (org ${out.org}; login saved in .emulator-local/local-owners.json)`);
