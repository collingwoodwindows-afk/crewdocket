'use strict';
const assert = require('assert');
const E = require('../lib/ambient-engine.js');
const S = require('../lib/ambient-score.js');
const { runBench, CASES, threadOf, TODAY } = require('../eval/run.js');
let n = 0;
const t = (name, fn) => Promise.resolve().then(fn).then(() => { n++; }, (e) => { console.error('FAIL', name, e); process.exit(1); });

(async () => {
  await t('calendar names each day with its date', () => {
    const c = E.calendar('2026-12-02');
    assert.match(c, /Wed Dec 2 \(today\) = 2026-12-02/);
    assert.match(c, /Thu Dec 3 \(tomorrow\) = 2026-12-03/);
    assert.match(c, /Tue Dec 8 = 2026-12-08/);
  });
  await t('context shows the saved client, their jobs and the book', () => {
    const c = CASES.find((x) => x.id === 'move-existing');
    const b = E.contextBlock(c.context);
    assert.match(b, /Saved client: Michael Brown/);
    assert.match(b, /id j-41: Fri Dec 4 09:00/);
    assert.match(b, /never to fill in a price/);
  });
  await t('parseReport drops a job id that is not theirs and junk prices', () => {
    const r = E.parseReport({ stage: 'changed', action: 'reschedule', summary: 'x', existing_job_id: 'j-999', price: -5, date: 'Thursday', confidence: 2, missing: ['price', 'nope'] }, { jobs: [{ id: 'j-41' }] });
    assert.strictEqual(r.job, null); assert.strictEqual(r.price, null); assert.strictEqual(r.date, null);
    assert.strictEqual(r.confidence, 1); assert.deepStrictEqual(r.missing, ['price']);
  });
  await t('negotiating never asks the owner to act', () => {
    const r = E.parseReport({ stage: 'negotiating', action: 'book', summary: 'x', confidence: 0.9 });
    assert.strictEqual(r.action, 'none'); assert.strictEqual(E.decide(r, TODAY), 'quiet');
  });
  await t('decide: tomorrow or a cancellation interrupts, later waits, unsure stays quiet', () => {
    const base = { stage: 'agreed', action: 'book', summary: 'x', confidence: 0.9 };
    assert.strictEqual(E.decide({ ...base, date: '2026-12-03' }, TODAY), 'interrupt');
    assert.strictEqual(E.decide({ ...base, date: '2026-12-07' }, TODAY), 'card');
    assert.strictEqual(E.decide({ ...base, stage: 'cancelled', action: 'cancel' }, TODAY), 'interrupt');
    assert.strictEqual(E.decide({ ...base, confidence: 0.4 }, TODAY), 'quiet');
  });
  await t('decide: a question the owner already answered stays quiet', () => {
    const r = { stage: 'quote_requested', action: 'quote', summary: 'x', confidence: 0.9 };
    assert.strictEqual(E.decide(r, TODAY, { msgs: [{ me: false }, { me: true }] }), 'quiet');
    assert.strictEqual(E.decide(r, TODAY, { msgs: [{ me: true }, { me: false }] }), 'card');
    assert.strictEqual(E.decide({ ...r, stage: 'agreed', action: 'book' }, TODAY, { msgs: [{ me: true }] }), 'card');
  });
  await t('decide: an owner-made call-off waits as a card; a customer cancelling still buzzes', () => {
    const r = { stage: 'cancelled', action: 'cancel', summary: 'Jen: Wed eaves off, weather', confidence: 0.85 };
    const owner = { msgs: [{ me: false, text: 'Ok please go ahead' }, { me: true, text: 'Too cold for the machines today, I will get back to you' }, { me: false, text: 'Thank you for the update' }] };
    assert.strictEqual(E.decide(r, TODAY, owner), 'card');
    const tapback = { msgs: [{ me: true, text: 'Too cold today, will reschedule' }, { me: false, text: 'Liked “Too cold today, will reschedule”' }] };
    assert.strictEqual(E.decide(r, TODAY, tapback), 'card');
    const emoji = { msgs: [{ me: true, text: 'Have to move you, rain' }, { me: false, text: '👍' }] };
    assert.strictEqual(E.decide(r, TODAY, emoji), 'card');
    const theirs = { msgs: [{ me: true, text: 'See you Thursday' }, { me: false, text: 'Sorry we need to cancel Thursday, something came up' }] };
    assert.strictEqual(E.decide(r, TODAY, theirs), 'interrupt');
    const question = { msgs: [{ me: true, text: 'Too cold today' }, { me: false, text: 'Ok when can you come instead?' }] };
    assert.strictEqual(E.decide(r, TODAY, question), 'interrupt');
  });
  await t('parseReport builds a summary from the facts when the model leaves it out', () => {
    const r = E.parseReport({ stage: 'changed', action: 'reschedule', summary: '', date: '2026-12-07', time: 'afternoon', price: 280, confidence: 0.9 }, { client: { name: 'Sarah Mitchell' } });
    assert.strictEqual(r.summary, 'Sarah Mitchell: moved to Mon Dec 7, afternoon, $280');
    assert.strictEqual(E.decide(r, TODAY), 'card');
    const bare = E.parseReport({ stage: 'changed', action: 'reschedule', summary: '', confidence: 0.9 }, {});
    assert.strictEqual(bare.summary, ''); assert.strictEqual(E.decide(bare, TODAY), 'quiet');
  });
  await t('decide: an empty summary never makes a card', () => {
    assert.strictEqual(E.decide({ stage: 'changed', action: 'reschedule', summary: '', confidence: 0.85 }, TODAY), 'quiet');
    assert.strictEqual(E.decide({ stage: 'agreed', action: 'book', summary: '   ', confidence: 0.9, date: '2026-12-03' }, TODAY), 'quiet');
  });
  await t('scorer: false alarm, miss, invented price', () => {
    const quiet = CASES.find((x) => x.id === 'might-work');
    assert.strictEqual(S.scoreCase(quiet, { stage: 'agreed', action: 'book' }, 'card').kind, 'false_alarm');
    const book = CASES.find((x) => x.id === 'no-price-said');
    assert.strictEqual(S.scoreCase(book, null, 'quiet').kind, 'error');
    const s = S.scoreCase(book, { stage: 'agreed', action: 'book', price: 180, date: '2026-12-03' }, 'interrupt');
    assert.strictEqual(s.kind, 'wrong_detail'); assert.match(s.misses[0], /invented a price/);
  });
  await t('every case is well formed', () => {
    const ids = new Set();
    for (const c of CASES) {
      assert.ok(!ids.has(c.id), 'dup ' + c.id); ids.add(c.id);
      assert.ok(Array.isArray(c.msgs) && c.msgs.length, c.id);
      for (const [who] of c.msgs) assert.ok(who === 'me' || who === 'them', c.id);
      assert.ok(typeof c.expect.act === 'boolean', c.id);
      for (const st of [].concat(c.expect.stage || [])) assert.ok(E.STAGES.includes(st), c.id + ' stage ' + st);
      for (const a of [].concat(c.expect.action || [])) assert.ok(E.ACTIONS.includes(a), c.id + ' action ' + a);
    }
    assert.strictEqual(threadOf(CASES[0]).msgs[2].me, false);
  });
  await t('the bench runs end to end with a stand-in model', async () => {
    let sawTool = 0;
    const fake = { messages: { create: async (req) => {
      if (req.tool_choice?.name === 'report_deal' && req.tools[0].name === 'report_deal') sawTool++;
      return { content: [{ type: 'tool_use', name: 'report_deal', input: { stage: 'none', action: 'none', summary: '', confidence: 0.9, reason: 'x' } }], usage: { input_tokens: 900, output_tokens: 60 } };
    } } };
    const out = await runBench(fake, { model: 'claude-test' });
    assert.strictEqual(sawTool, CASES.length);
    assert.strictEqual(out.card.cases, CASES.length);
    assert.ok(out.card.misses > 0 && out.card.false_alarms === 0 && out.card.errors === 0);
    assert.ok(out.card.cost_usd > 0);
  });
  console.log(`ambient-engine: ${n} passed`);
})();
