// Read-only audit of the ambient engine for Sam's business. Not committed.
const fs = require('fs'), os = require('os'), path = require('path'), { execSync } = require('child_process');
const cfg = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.fbconfig/configstore/firebase-tools.json'), 'utf8'));
const acct = [{ user: cfg.user, tokens: cfg.tokens }, ...(cfg.additionalAccounts || [])].find((x) => x.user && x.user.email === 'collingwoodwindows@gmail.com');
const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
const api = require(path.join(root, 'firebase-tools/lib/api.js'));
const file = path.join(os.tmpdir(), `adc-${process.pid}.json`);
fs.writeFileSync(file, JSON.stringify({ type: 'authorized_user', client_id: api.clientId(), client_secret: api.clientSecret(), refresh_token: acct.tokens.refresh_token }), { mode: 0o600 });
process.env.GOOGLE_APPLICATION_CREDENTIALS = file;
process.on('exit', () => { try { fs.rmSync(file); } catch {} });
const admin = require('firebase-admin');
admin.initializeApp({ projectId: 'crewdocket' });
const db = admin.firestore();
const when = (ms) => ms ? new Date(ms).toLocaleString('en-CA', { timeZone: 'America/Toronto' }) : '-';
(async () => {
  const devs = await db.collection('ambientDevices').get();
  console.log('DEVICES');
  devs.docs.forEach((d) => console.log(' ', d.get('org'), d.get('label'), 'lastSeen', when(d.get('lastSeen')), 'access', d.get('access'), 'alerted', !!d.get('accessAlertAt')));
  const orgs = [...new Set(devs.docs.map((d) => d.get('org')))];
  for (const org of orgs) {
    const meta = (await db.doc(`orgs/${org}/meta/ambient`).get()).data() || {};
    const subs = await db.collection(`orgs/${org}/pushSubs`).get();
    console.log('\nORG', org, 'live=', meta.live === true, 'pushSubs=', subs.size);
    subs.docs.forEach((s) => { const x = s.data(); console.log('  sub', s.id.slice(0, 10), x.ua ? String(x.ua).slice(0, 60) : '', when(x.updatedAt || x.createdAt), x.categories || ''); });
    const since = Date.now() - 21 * 86400000;
    const ts = await db.collection(`orgs/${org}/ambientThreads`).where('updatedAt', '>', since).orderBy('updatedAt', 'desc').limit(60).get();
    console.log('  threads (21 days):', ts.size);
    const tally = {};
    for (const d of ts.docs) {
      const x = d.data();
      const js = await d.ref.collection('judgements').orderBy('at', 'desc').limit(3).get();
      const last = js.docs[0] ? js.docs[0].data() : {};
      const k = last.gate === 'judged' ? 'judged:' + last.decision : last.gate;
      tally[k] = (tally[k] || 0) + 1;
      if (process.argv[2] === 'full') {
        console.log('\n  ==', x.title, when(x.updatedAt), '| gate', last.gate, '| decision', last.decision || '', '| stage', last.report?.stage || '', '| action', last.report?.action || '', '| conf', last.report?.confidence ?? '');
        console.log('     summary:', last.report?.summary || last.error || '');
        (x.msgs || []).slice(-6).forEach((m) => console.log('     ', m.me ? 'ME ' : 'THEM', String(m.text).replace(/\s+/g, ' ').slice(0, 140)));
      }
    }
    console.log('  last-judgement tally:', tally);
  }
  const bench = await db.collection('platformBench').orderBy('at', 'desc').limit(4).get();
  console.log('\nBENCH'); bench.docs.forEach((b) => console.log(' ', when(b.get('at')), b.get('model'), JSON.stringify(b.get('card'))));
  process.exit(0);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
