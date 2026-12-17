// Scores the ambient engine against the test bench (functions/eval/ambient-cases.js).
// Pure: give it each case with what the engine reported and decided.
'use strict';

const list = (v) => (Array.isArray(v) ? v : [v]);

/** One case → { id, pass, misses: [why…], kind: 'ok' | 'false_alarm' | 'miss' | 'wrong_detail' }. */
function scoreCase(c, report, decision) {
  const e = c.expect || {};
  const acted = decision === 'card' || decision === 'interrupt';
  const why = [];
  let kind = 'ok';
  if (e.act === false && acted) { kind = 'false_alarm'; why.push(`should stay quiet, showed ${decision === 'interrupt' ? 'a card and buzzed' : 'a card'}`); }
  if (e.act === true && !acted) { kind = 'miss'; why.push(`should show a card, stayed quiet${report ? ` (${report.stage}, ${Math.round((report.confidence || 0) * 100)}%)` : ' (no answer)'}`); }
  if (report) {
    if (e.stage != null && !list(e.stage).includes(report.stage)) why.push(`stage ${report.stage}, want ${list(e.stage).join(' or ')}`);
    if (e.act && e.action != null && !list(e.action).includes(report.action)) why.push(`action ${report.action}, want ${list(e.action).join(' or ')}`);
    if ('price' in e) {
      if (e.price === null && report.price != null) why.push(`invented a price $${report.price}`);
      if (e.price != null && (report.price == null || Math.abs(report.price - e.price) > 0.5)) why.push(`price ${report.price == null ? 'none' : '$' + report.price}, want $${e.price}`);
    }
    if (e.date && report.date !== e.date) why.push(`date ${report.date || 'none'}, want ${e.date}`);
    if (e.job && report.job !== e.job) why.push(`job ${report.job || 'none'}, want ${e.job}`);
    // buzz: true → must push now; false → a card is fine but never a buzz (the owner already knows).
    if (e.buzz === true && acted && decision !== 'interrupt') why.push('should buzz now, only left a card');
    if (e.buzz === false && decision === 'interrupt') why.push('buzzed the owner about his own change');
  } else {
    // No answer is a failure even where staying quiet was right: it was luck.
    why.push('no usable answer');
    kind = 'error';
  }
  if (kind === 'ok' && why.length) kind = 'wrong_detail';
  return { id: c.id, about: c.about, pass: why.length === 0, kind, misses: why };
}

/**
 * The scorecard. rates: dollars per million tokens { in, out, cacheRead, cacheWrite }.
 * usage rows are the API's usage objects.
 */
function scorecard(rows, rates = { in: 1, out: 5, cacheRead: 0.1, cacheWrite: 1.25 }) {
  const n = rows.length;
  const count = (k) => rows.filter((r) => r.kind === k).length;
  const tok = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
  for (const r of rows) {
    const u = r.usage || {};
    tok.in += Number(u.input_tokens) || 0;
    tok.out += Number(u.output_tokens) || 0;
    tok.cacheRead += Number(u.cache_read_input_tokens) || 0;
    tok.cacheWrite += Number(u.cache_creation_input_tokens) || 0;
  }
  const cost = (tok.in * rates.in + tok.out * rates.out + tok.cacheRead * rates.cacheRead + tok.cacheWrite * rates.cacheWrite) / 1e6;
  const calls = rows.filter((r) => r.usage).length || 1;
  return {
    cases: n,
    passed: count('ok'),
    score: n ? Math.round((count('ok') / n) * 1000) / 10 : 0,
    false_alarms: count('false_alarm'),
    misses: count('miss'),
    wrong_details: count('wrong_detail'),
    tokens: tok,
    cost_usd: Math.round(cost * 10000) / 10000,
    cost_per_call_usd: Math.round((cost / calls) * 100000) / 100000,
    ms_avg: Math.round(rows.reduce((s, r) => s + (Number(r.ms) || 0), 0) / (n || 1)),
    errors: count('error'),
    failed: rows.filter((r) => !r.pass).map((r) => ({ id: r.id, about: r.about, kind: r.kind, misses: r.misses, stage: r.stage || null, reason: r.reason || null }))
  };
}

module.exports = { scoreCase, scorecard };
