// Is this quote an untouched draft — opened from New quote and left with
// nothing on it? Pure, so the rule is testable without the store.
//
// Every tap of New quote writes a quote straight away (the builder edits a
// real record). Closed without a client, a line or a word, it used to stay in
// the list for good: "Unnamed #1002 · Nothing on it yet · $0". A quote like
// that never left the building, so closing it throws it away.
//
// Anything a person put there keeps it: a client or lead, a line, a price,
// notes, bullets, terms, a status past draft, a link minted or sent.

export function isEmptyDraft(q, { shareId = '' } = {}) {
  if (!q || (q.status && q.status !== 'draft')) return false;
  if (q.clientId != null || q.leadId != null) return false;
  if (String(q.clientName || q.contactName || q.clientPhone || q.clientEmail || '').trim()) return false;
  if ((Array.isArray(q.items) && q.items.length) || (Array.isArray(q.lines) && q.lines.length)) return false;
  if (Number(q.subtotal) || Number(q.grand) || Number(q.total) || Number(q.deposit) || Number(q.depositPct)) return false;
  if (String(q.notes || q.internalNotes || q.terms || q.service || q.title || '').trim()) return false;
  if (Array.isArray(q.bullets) && q.bullets.length) return false;
  if (q.shareId || shareId || q.sentAt || q.viewedAt || q.acceptedAt) return false;
  return true;
}

// A New quote left blank when the app closed or reloaded — the sheet's close,
// which throws it away, never ran — is the same untouched draft, found later.
// The Quotes list tidies these away once they're half an hour old and not
// open, so "Nothing on it yet · $0" doesn't sit in the list for good.
export const STALE_DRAFT_MS = 30 * 60 * 1000;
export function staleEmptyDrafts(quotes, { now = Date.now(), openId = null, shareIdFor = () => '' } = {}) {
  const out = [];
  for (const q of quotes || []) {
    const id = q && (q.id ?? q.num);
    if (id == null || String(id) === String(openId ?? '')) continue;
    const made = typeof q.createdAt === 'number' ? q.createdAt : Date.parse(q.createdAt || '');
    if (!Number.isFinite(made) || now - made < STALE_DRAFT_MS) continue;
    if (isEmptyDraft(q, { shareId: shareIdFor(q) })) out.push(id);
  }
  return out;
}
