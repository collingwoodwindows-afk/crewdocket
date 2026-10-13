// Crew spotted work — the pure half (tested in node).
//
// The crew is at the house; they see the overflowing gutters, the stained
// deck, the screens that need doing. One line from them on the job, and the
// office gets "Crew spotted work" with the quote one tap away — its lines
// matched from the price book by name (the AI quote writer refines them
// where it's on). The best upsell lead a business has is its own crew.

import { demoDraft } from './aiDraft.js';

const MAX = 280;

/** A spotted note as the job keeps it. */
export function spottedNote(text, who, nowIso) {
  const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX);
  return t.length >= 3 ? { text: t, by: String(who || '').slice(0, 60), at: nowIso } : null;
}

/** Jobs with spotted work the office hasn't turned into a quote or set aside — newest first, last 45 days. */
export function openSpotted(jobs, today) {
  const since = new Date(Date.parse(today + 'T12:00:00Z') - 45 * 86400000).toISOString().slice(0, 10);
  return (Array.isArray(jobs) ? jobs : [])
    .filter((j) => j && !j.deletedAt && j.spotted && j.spotted.text && j.spotted.quoteNum == null && !j.spotted.dismissed && String(j.spotted.at || '').slice(0, 10) >= since)
    .sort((a, b) => String(b.spotted.at).localeCompare(String(a.spotted.at)));
}

/**
 * The quote it starts: lines from the price book the note names (priced
 * from the book; anything per-unit without a number comes in to price), the
 * crew's words kept for the office.
 */
export function quoteFromSpotted(job, client, book, newKey) {
  const draft = demoDraft(job.spotted.text, book);
  const byKey = new Map((book || []).map((b) => [b.key, b]));
  const items = draft.lines.map((l) => {
    const svc = byKey.get(l.key);
    const qty = Number(l.qty) > 0 ? Number(l.qty) : 1;
    const rate = svc && svc.priced !== false ? Number(svc.rate) || 0 : 0;
    return { _key: newKey(), kind: 'item', description: svc ? svc.label : l.description, qty, rate, amount: Math.round(qty * rate * 100) / 100, ...(svc ? { unit: svc.unit, serviceKey: svc.key } : {}) };
  });
  return {
    items,
    fields: {
      clientId: client ? client.id : (job.clientId ?? null),
      clientName: client?.name || job.clientName || '',
      clientPhone: client?.phone || '',
      clientEmail: client?.email || '',
      clientAddress: client?.address || '',
      service: items.map((i) => i.description).join(', ').slice(0, 120),
      internalNotes: `Crew spotted on job #${job.id}${job.spotted.by ? ' (' + job.spotted.by + ')' : ''}: ${job.spotted.text}`,
      spottedJobId: job.id,
      spottedNote: job.spotted.text
    }
  };
}
