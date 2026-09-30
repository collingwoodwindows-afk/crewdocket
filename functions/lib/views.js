// "They opened it" — the rules behind shareViewed (view-fns.js), pure so they
// are tested without Firebase.
//
// A customer opening their quote or invoice link is the most useful fact the
// office never had: the quote's "Viewed" stage, the chase queue's "opened
// it, no answer" and the activity trail's "Client opened it" all read
// `viewedAt`, and nothing wrote it.

'use strict';

// Re-opening the same link in a burst (a refresh, the back button, a
// preview-then-open) is one look, not five.
const SAME_LOOK_MS = 30 * 60 * 1000;

/**
 * What kind of record a share token points at, from its prefix — the share
 * doc's own `kind` wins when it has one.
 *   quote_1001_x → 'quote'   inv_1001_x → 'invoice'   bundle_x → 'bundle'
 */
function shareKind(token, share) {
  const k = share && typeof share.kind === 'string' ? share.kind : '';
  if (k === 'bundle' || k === 'quote' || k === 'invoice') return k;
  const t = String(token || '');
  if (/^quote_/i.test(t)) return 'quote';
  if (/^inv_/i.test(t)) return 'invoice';
  if (/^bundle_/i.test(t)) return 'bundle';
  return '';
}

const TOKEN_RE = /^(quote|inv|bundle)_\w{1,120}$/i;

/**
 * The fields to write for one look at a record, or null for "nothing to
 * record". Settled records (an accepted/declined quote, a paid invoice) are
 * left alone: a customer re-reading a receipt is not news.
 *   viewedAt       first look, never moved
 *   lastViewedAt   latest look
 *   viewCount      looks (bursts count once)
 *   status         a draft or sent quote becomes 'viewed' (its pipeline stage)
 * `first` tells the caller this was the first look (worth a notification).
 */
function viewPatch(record, kind, nowIso) {
  if (!record || typeof record !== 'object') return null;
  if (kind === 'quote') {
    const s = String(record.status || 'draft').toLowerCase();
    if (s === 'accepted' || s === 'declined' || s === 'won' || s === 'lost') return null;
  }
  if (kind === 'invoice' && (record.paid === true || String(record.payStatus || '').toLowerCase() === 'paid')) return null;
  const now = Date.parse(nowIso);
  const last = Date.parse(record.lastViewedAt || '') || 0;
  if (last && Number.isFinite(now) && now - last < SAME_LOOK_MS) return null;
  const patch = {
    lastViewedAt: nowIso,
    viewCount: (Number(record.viewCount) || 0) + 1
  };
  const first = !record.viewedAt;
  if (first) patch.viewedAt = nowIso;
  if (kind === 'quote') {
    const s = String(record.status || 'draft').toLowerCase();
    if (s === 'draft' || s === 'sent') patch.status = 'viewed';
  }
  return { patch, first };
}

module.exports = { shareKind, viewPatch, TOKEN_RE, SAME_LOOK_MS };
