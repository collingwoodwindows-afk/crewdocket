// Referrals — the app's half (functions/lib/referrals.js is the server's;
// referralConfig is parity-tested against it).
//
// On: every customer's page carries a "send a friend" link; a request through
// it lands as "Referred by Priya"; once the friend's first job is done, the
// office is nudged to thank Priya — a text, and the thank-you sits on her
// record until it comes off her next bill.

const MAX_REWARD = 500;

/** The program's settings, cleaned: { on, reward, friendReward } (whole dollars). */
export function referralConfig(settings) {
  const r = (settings && typeof settings.referrals === 'object' && settings.referrals) || {};
  const dollars = (v) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= 0 && n <= MAX_REWARD ? n : 0;
  };
  return { on: r.on === true, reward: dollars(r.reward), friendReward: dollars(r.friendReward) };
}

const doneJob = (j) => !!j && (j.status === 'done' || j.status === 'completed' || !!j.completedAt);

/**
 * Referrals to thank: the friend became a client and their first job is done,
 * and nobody has thanked the referrer yet. Oldest first.
 * @returns {Array<{ lead: any, referrer: any, friend: any }>}
 */
export function pendingThanks(leads, clients, jobs) {
  const byId = new Map((clients || []).map((c) => [String(c.id), c]));
  const doneFor = new Set((jobs || []).filter(doneJob).map((j) => String(j.clientId)));
  const out = [];
  for (const l of leads || []) {
    if (!l || !l.referredBy || l.referralThankedAt || l.deletedAt) continue;
    const friendId = l._convertedTo ?? l.clientId;
    if (friendId == null || !doneFor.has(String(friendId))) continue;
    const referrer = byId.get(String(l.referredBy.clientId));
    if (!referrer) continue;
    out.push({ lead: l, referrer, friend: byId.get(String(friendId)) || null });
  }
  return out.sort((a, b) => String(a.lead.createdAt || '').localeCompare(String(b.lead.createdAt || '')));
}

/** The thank-you text to the customer who sent the friend. */
export function thanksText({ name, friend, reward, business }) {
  const who = String(friend || '').trim().split(/\s+/)[0] || 'your friend';
  const gift = reward > 0 ? ` As a thank-you, $${reward} comes off your next visit.` : '';
  const sign = String(business || '').trim();
  return `Hi ${name || 'there'}, thanks for sending ${who} our way!${gift}${sign ? ' — ' + sign : ''}`;
}

/** The thank-you still owed on a client's record, in dollars. */
export function creditOf(client) {
  const n = Number(client && client.referralCredit);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}

/** The discount line a thank-you becomes on their bill. */
export function creditLine(amount) {
  return { kind: 'discount', description: 'Referral thank-you', percent: false, qty: 1, rate: amount, amount };
}
