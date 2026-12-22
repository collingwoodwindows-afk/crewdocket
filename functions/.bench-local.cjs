// Runs the ambient bench locally with the real model. Key read from Secret Manager per run, never stored. Not committed.
const { execSync } = require('child_process');
const key = execSync('XDG_CONFIG_HOME=$HOME/.fbconfig npx firebase functions:secrets:access ANTHROPIC_API_KEY --project crewdocket --account collingwoodwindows@gmail.com', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const Anthropic = require('@anthropic-ai/sdk');
const client = new (Anthropic.default || Anthropic)({ apiKey: key, timeout: 45000 });
const { runBench } = require('./eval/run.js');
const ids = process.argv.slice(2);
(async () => {
  const out = await runBench(client, { model: 'claude-haiku-5-5', ids: ids.length ? ids : null });
  console.log(JSON.stringify({ ...out.card, failed: undefined }));
  for (const f of out.card.failed) console.log('FAIL', f.id, '|', f.misses.join('; '), '|', f.reason);
  for (const r of out.rows.filter((r) => /^real-/.test(r.id))) console.log('real:', r.id, r.decision, r.stage, r.pass ? 'PASS' : 'FAIL');
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
