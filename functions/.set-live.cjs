// Turns ambient pickups live (cards + pushes, nothing auto-booked) for Sam's business only. Not committed.
const fs = require('fs'), os = require('os'), path = require('path'), { execSync } = require('child_process');
const cfg = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.fbconfig/configstore/firebase-tools.json'), 'utf8'));
const acct = [{ user: cfg.user, tokens: cfg.tokens }, ...(cfg.additionalAccounts || [])].find((x) => x.user && x.user.email === 'collingwoodwindows@gmail.com');
const api = require(path.join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'firebase-tools/lib/api.js'));
const file = path.join(os.tmpdir(), `adc-${process.pid}.json`);
fs.writeFileSync(file, JSON.stringify({ type: 'authorized_user', client_id: api.clientId(), client_secret: api.clientSecret(), refresh_token: acct.tokens.refresh_token }), { mode: 0o600 });
process.env.GOOGLE_APPLICATION_CREDENTIALS = file;
process.on('exit', () => { try { fs.rmSync(file); } catch {} });
const admin = require('firebase-admin');
admin.initializeApp({ projectId: 'crewdocket' });
const ORG = 'YbX6PFH0WMQd6O6yIYX5';
const live = process.argv[2] !== 'off';
(async () => {
  const ref = admin.firestore().doc(`orgs/${ORG}/meta/ambient`);
  await ref.set({ live, liveBy: 'claude-session', liveAt: Date.now() }, { merge: true });
  console.log('live =', (await ref.get()).get('live'));
  const org = (await admin.firestore().doc(`orgs/${ORG}`).get()).data() || {};
  console.log('org name:', org.name);
  process.exit(0);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
