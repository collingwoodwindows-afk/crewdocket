// Firestore with Sam's own Google login (the one the Firebase CLI holds), so
// no service-account key ever sits on disk. Shared by the agent and its tools.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const OWNER_EMAIL = 'collingwoodwindows@gmail.com';

function credentials() {
  const cfgPath = path.join(os.homedir(), '.fbconfig/configstore/firebase-tools.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const acct = [{ user: cfg.user, tokens: cfg.tokens }, ...(cfg.additionalAccounts || [])].find((x) => x.user && x.user.email === OWNER_EMAIL);
  if (!acct) throw new Error(`Firebase CLI isn't signed in as ${OWNER_EMAIL}`);
  const root = execSync('npm root -g', { encoding: 'utf8', env: { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH}` } }).trim();
  const api = require(path.join(root, 'firebase-tools/lib/api.js'));
  const file = path.join(os.tmpdir(), `hq-adc-${process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify({ type: 'authorized_user', client_id: api.clientId(), client_secret: api.clientSecret(), refresh_token: acct.tokens.refresh_token }), { mode: 0o600 });
  process.on('exit', () => { try { fs.rmSync(file); } catch {} });
  return file;
}

process.env.GOOGLE_APPLICATION_CREDENTIALS = credentials();
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp({ projectId: 'crewdocket' });
export { admin };
export const db = admin.firestore();
export const FieldValue = admin.firestore.FieldValue;

let ownerUid = null;
export async function uid() {
  if (!ownerUid) ownerUid = (await admin.auth().getUserByEmail(OWNER_EMAIL)).uid;
  return ownerUid;
}

export const SANDBOX = 'hq-rehearsal';

export const hqRef = async () => db.collection('hq').doc(await uid());

/** Rehearsal mode: the agent sees only the sandbox and every text goes to Sam. */
export async function rehearsal() {
  return (await (await hqRef()).collection('state').doc('settings').get()).get('rehearsal') === true;
}

/**
 * Every business Sam owns: one CrewDocket org each. In rehearsal mode, ONLY the
 * sandbox, so nothing real can be read into a proposal or changed; otherwise
 * never the sandbox.
 */
export async function businesses() {
  const u = await uid();
  const s = await db.collection('orgs').where('ownerUid', '==', u).get();
  const all = s.docs.map((d) => ({ org: d.id, name: d.get('name') || d.id, trade: d.get('trade') || '', sandbox: d.get('sandbox') === true }));
  const practice = await rehearsal();
  return all.filter((b) => b.sandbox === practice).map(({ sandbox, ...b }) => b);
}
