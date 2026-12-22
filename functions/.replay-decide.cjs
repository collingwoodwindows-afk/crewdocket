// Replays decide() (current code) over the stored real judgements. Read-only. Not committed.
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
const db = admin.firestore();
const EN = require('./lib/ambient-engine.js');
const ORG = 'YbX6PFH0WMQd6O6yIYX5';
(async () => {
  const ts = await db.collection(`orgs/${ORG}/ambientThreads`).where('updatedAt', '>', Date.now() - 21 * 86400000).get();
  let changed = 0, n = 0;
  for (const d of ts.docs) {
    const x = d.data();
    const js = await d.ref.collection('judgements').orderBy('at', 'desc').limit(10).get();
    const hit = js.docs.find((k) => k.get('gate') === 'judged');
    if (!hit) continue;
    const j = hit.data();
    if (!j.report) continue;
    n++;
    const today = new Date(j.at).toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
    const msgs = (x.msgs || []).slice(0, j.msgs || (x.msgs || []).length);
    const now = EN.decide(j.report, today, { msgs });
    if (now !== j.decision) { changed++; console.log(`${x.title}: ${j.decision} -> ${now} | ${j.report.stage} | ${j.report.summary || '(empty)'}`); }
  }
  console.log(`\n${n} judged conversations, ${changed} decisions changed`);
  process.exit(0);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
