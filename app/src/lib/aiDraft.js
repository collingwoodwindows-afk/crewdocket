// The AI quote writer, the app's half: what is sent, what comes back as
// quote lines, the sentence for each failure, and the demo's stand-in.
// The function (functions/ai-fns.js) prices every line from the price book;
// these lines go onto the quote as they are.

/** The live price book as the function wants it — hidden services left out. */
export function bookForAi(book) {
  return (Array.isArray(book) ? book : [])
    .filter((s) => s && s.key && s.hidden !== true)
    .slice(0, 80)
    .map((s) => ({ key: s.key, label: s.label, unit: s.unit, rate: Number(s.rate) || 0, priced: s.priced !== false }));
}

/** The function's lines as quote line items (the builder's shape). */
export function draftItems(lines, book, newKey) {
  const byKey = new Map((Array.isArray(book) ? book : []).map((s) => [s.key, s]));
  const out = [];
  for (const l of Array.isArray(lines) ? lines : []) {
    if (!l || !String(l.description || '').trim()) continue;
    const qty = Number(l.qty) > 0 ? Number(l.qty) : 1;
    const rate = Number(l.rate) >= 0 ? Number(l.rate) : 0;
    const svc = l.key ? byKey.get(l.key) : null;
    out.push({
      _key: newKey(),
      kind: 'item',
      description: String(l.description).trim(),
      qty,
      rate,
      amount: Math.round(qty * rate * 100) / 100,
      ...(svc ? { unit: svc.unit, serviceKey: svc.key } : {})
    });
  }
  return out;
}

/** What a lead asked for, as the description to start from. */
export function leadSeed(lead) {
  if (!lead) return '';
  const notes = String(lead.notes || '')
    // The date a note was written: "[2026-10-13] " (older) or "Oct 13, 2026 — ".
    .replace(/\[\d{4}-\d{2}-\d{2}\]\s*|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, \d{4} — /g, '')
    .replace(/Estimate shown:[^.]*\.(\s*[^.]*·[^.]*\.)*/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const service = String(lead.service || '').trim();
  const text = notes || (service ? `Asked about: ${service}.` : '');
  return text.slice(0, 1500);
}

const SAY = {
  'not-configured': "The AI writer isn't switched on for this account yet.",
  'daily-cap': "That's today's limit of AI drafts — it resets tomorrow.",
  busy: 'The AI is busy right now — try again in a minute.',
  'no-price-book': 'Add your services to the price book first — drafts use your prices.',
  'too-many-photos': 'Four photos at a time is the most it reads.',
  'bad-photo': "One of those photos couldn't be read — try another.",
  'ai-paused': 'The AI writer is paused for a moment — try again shortly.'
};
/** The sentence for a failed draft. */
export function aiErrorText(err) {
  const reason = (err && err.details && err.details.reason) || String((err && err.message) || '').trim();
  if (SAY[reason]) return SAY[reason];
  if (/permission/i.test(String(err && err.code))) return 'Only the office can draft quotes.';
  if (/invalid-argument/.test(String(err && err.code))) return 'Say what the job is first.';
  return "Couldn't draft that — try again, or add the lines by hand.";
}

// The demo has no AI behind it: match the description against the price
// book's service names, with a number before a word as its quantity.
const STOP = new Set(['and', 'the', 'of', 'for', 'per', 'with', 'a', 'cleaning', 'service', 'supply']);
export function demoDraft(text, book) {
  const job = ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9.\s-]/g, ' ') + ' ';
  const lines = [];
  const questions = [];
  for (const s of bookForAi(book)) {
    const words = String(s.label || '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2 && !STOP.has(w));
    const stem = (w) => w.replace(/(ing|s)$/, '');
    const hit = words.map(stem).find((w) => w.length > 2 && job.includes(' ' + w));
    if (!hit || lines.some((l) => l.description.toLowerCase().startsWith(String(s.label).toLowerCase().split(' ')[0]))) continue;
    const m = job.match(new RegExp('(\\d+(?:\\.\\d+)?)\\s+(?:[a-z-]+\\s+){0,3}' + hit));
    const fixed = /^(flat|per (visit|season|job|month))$/.test(String(s.unit || 'flat'));
    if (!fixed && !m) { questions.push(`How many for ${s.label.toLowerCase()} (${s.unit})?`); continue; }
    const qty = fixed ? 1 : Number(m[1]);
    lines.push({ key: s.key, description: s.label + (fixed ? '' : ' — ' + qty), qty, rate: s.priced ? s.rate : 0, amount: (s.priced ? s.rate : 0) * qty, priced: s.priced });
    if (lines.length >= 8) break;
  }
  return { lines, questions: questions.slice(0, 3) };
}
