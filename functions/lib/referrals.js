// Referrals — the pure half, server side (tested in node; app/src/lib/
// referrals.js mirrors referralConfig and is parity-tested against it).
//
// The owner turns the program on (Settings → Referrals) and says what the
// customer who sends a friend gets ($ off their next visit) and, optionally,
// what the friend gets. Every customer's page then carries their own link to
// the request form (?ref=<code>); a request through it lands in Leads as
// "Referred by Priya"; once the friend's first job is done the office is
// nudged to thank Priya, and the thank-you comes off her next bill.

'use strict';

const REF_RE = /^[a-z0-9]{8}$/;
const MAX_REWARD = 500;

/** The program's settings, cleaned: { on, reward, friendReward } (whole dollars). */
function referralConfig(settings) {
  const r = (settings && typeof settings.referrals === 'object' && settings.referrals) || {};
  const dollars = (v) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= 0 && n <= MAX_REWARD ? n : 0;
  };
  return { on: r.on === true, reward: dollars(r.reward), friendReward: dollars(r.friendReward) };
}

/** A customer's referral code: 8 base-36 characters. */
function newRefCode(rand) {
  let s = '';
  for (const b of rand(8)) s += (b % 36).toString(36);
  return s;
}

/** The friend's link (path only — the page adds its own origin). */
function refLink(formId, code) {
  return /^[a-z0-9]{12,40}$/.test(String(formId || '')) && REF_RE.test(String(code || '')) ? `/r/${formId}?ref=${code}` : '';
}

/** A ref code off a request, or ''. */
function readRef(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return REF_RE.test(s) ? s : '';
}

module.exports = { REF_RE, MAX_REWARD, referralConfig, newRefCode, refLink, readRef };
