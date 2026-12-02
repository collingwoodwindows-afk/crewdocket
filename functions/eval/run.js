// Runs the ambient engine over the test bench and returns the scorecard.
// Used by the ambientBench function (platform admins only) and by
// `node eval/bench-local.cjs` with a stand-in client.
'use strict';

const E = require('../lib/ambient-engine.js');
const S = require('../lib/ambient-score.js');
const CASES = require('./ambient-cases.js');

const TODAY = '2026-12-02';   // every case is written for Wednesday, December 2, 2026
const PHONE_APP = 'com.apple.MobileSMS';

function threadOf(c) {
  const title = c.context?.client?.name || c.title || 'Customer';
  const t0 = Date.parse(TODAY + 'T14:00:00Z');
  return { app: PHONE_APP, title, msgs: c.msgs.map(([who, text], i) => ({ me: who === 'me', text, ts: t0 + i * 60000 })) };
}

async function runBench(client, { model, ids, concurrency = 6 } = {}) {
  const cases = Array.isArray(ids) && ids.length ? CASES.filter((c) => ids.includes(c.id)) : CASES;
  const rows = new Array(cases.length);
  let next = 0;
  async function worker() {
    while (next < cases.length) {
      const i = next++;
      const c = cases[i];
      const t = Date.now();
      let report = null, usage = null, err = null;
      const thread = threadOf(c);
      try {
        ({ report, usage } = await E.judge(client, { thread, today: TODAY, previous: c.previous || null, context: c.context || {}, model }));
      } catch (e) { err = e && e.message; }
      const decision = E.decide(report, TODAY, thread);
      rows[i] = { ...S.scoreCase(c, report, decision), usage, ms: Date.now() - t, stage: report?.stage || null, reason: report?.reason || (err ? 'ERROR: ' + err : null), decision, report };
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, cases.length) }, worker));
  return { model, at: Date.now(), card: S.scorecard(rows), rows };
}

module.exports = { runBench, threadOf, CASES, TODAY };
