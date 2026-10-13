// The AI quote writer — the pure half (tested in node).
//
// The owner types what the job is ("two-storey, 22 windows both sides,
// gutters front and back") and gets quote lines from THEIR price book. The
// model only chooses which price-book services and how many; every price
// comes from the price book here, never from the model. Anything it can't
// match becomes a line marked "needs a price", and anything it needs to know
// comes back as a question for the owner.

'use strict';

const MAX_TEXT = 1500;
const MAX_LINES = 12;
const MAX_QTY = 100000;

const RATE_ONLY = /^(per\s+)?(hour|hr|hourly|day|daily|half[\s-]?day)$/i;
const FIXED = /^(flat|per\s+(visit|job|home|house|property|season|month|year|trip|install|service|clean|cut|push)|each\s+visit)$/i;

/** The price book as the model sees it: key, name, unit, price (or null). Hidden services left out. */
function catalogForAi(settings) {
  const pricing = (settings && settings.pricing) || {};
  const cat = pricing.catalog && typeof pricing.catalog === 'object' ? pricing.catalog : {};
  const order = Array.isArray(pricing.order) ? pricing.order : Object.keys(cat);
  const seen = new Set();
  const out = [];
  for (const key of [...order, ...Object.keys(cat)]) {
    if (seen.has(key)) continue;
    seen.add(key);
    const row = cat[key];
    if (!row || typeof row !== 'object' || row.hidden === true || key === 'custom') continue;
    const rate = typeof row.rate === 'number' && Number.isFinite(row.rate) && row.rate >= 0 ? Math.round(row.rate * 100) / 100 : null;
    out.push({ key: String(key), label: String(row.label || key).slice(0, 80), unit: String(row.unit || 'flat').slice(0, 24), rate });
    if (out.length >= 80) break;
  }
  return out;
}

/**
 * The price book the app sent — its live book, which includes the trade's
 * built-in services the settings only hold overrides for. It is the owner's
 * own quote, so their own numbers are trusted; the point is that the MODEL
 * never sets one. Same shape as catalogForAi.
 */
function catalogFromBook(book) {
  const seen = new Set();
  const out = [];
  for (const r of Array.isArray(book) ? book : []) {
    if (!r || typeof r !== 'object' || r.hidden === true) continue;
    const key = String(r.key || '').slice(0, 60);
    if (!key || key === 'custom' || seen.has(key)) continue;
    seen.add(key);
    const rate = r.priced !== false && typeof r.rate === 'number' && Number.isFinite(r.rate) && r.rate >= 0 && r.rate < 1e6
      ? Math.round(r.rate * 100) / 100 : null;
    out.push({ key, label: String(r.label || key).slice(0, 80), unit: String(r.unit || 'flat').slice(0, 24), rate });
    if (out.length >= 80) break;
  }
  return out;
}

/** The JSON schema the model must answer in (strict: only these keys, only these shapes). */
function draftSchema(keys) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['lines', 'questions'],
    properties: {
      lines: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['key', 'qty', 'description'],
          properties: {
            key: { type: 'string', enum: [...keys, 'custom'] },
            qty: { type: 'number' },
            description: { type: 'string' }
          }
        }
      },
      questions: { type: 'array', items: { type: 'string' } }
    }
  };
}

/** What the model is told. Stable text (the cacheable part) — the job itself goes in the user turn. */
function systemPrompt(tradeName) {
  return [
    `You draft quote lines for a ${tradeName || 'home services'} business from the owner's short description of a job.`,
    'Use the business\'s price book, given as JSON. For each part of the job, pick the matching service by its key and give the quantity in that service\'s unit (for "per window", the number of windows; for a flat or per-visit service, 1).',
    'Only use quantities the description states or clearly implies. If something needed for a quantity is missing, leave that line out and ask for it in questions instead of guessing.',
    'If part of the job matches nothing in the price book, add a line with key "custom" and a short description; the owner will price it.',
    'description: a short line for the customer, e.g. "Windows, both sides — 22". Never include prices. Keep questions short and only ask what changes the quote.',
    'If photos of the property are attached, count what the price book\'s units need from them — windows on each side you can see, storeys, screens, the length of gutter runs from the width of the house, the area of a driveway or deck — and say what you counted in the line description ("Windows, both sides — 22, counted from the photos"). Where a side isn\'t shown or a count is uncertain, give your best count and ask the owner to confirm it in questions. Never count what you can\'t see as if you saw it.'
  ].join('\n');
}

/** The user turn: the price book, then the job. */
function userPrompt(catalog, text, { photos = 0 } = {}) {
  const book = catalog.map((c) => ({ key: c.key, service: c.label, unit: c.unit }));
  const job = String(text || '').slice(0, MAX_TEXT).trim() || (photos ? 'Quote what you see in the photos.' : '');
  return `Price book:\n${JSON.stringify(book)}\n\n${photos ? `Photos of the property: ${photos}, attached above.\n\n` : ''}The job:\n${job}`;
}

const MAX_PHOTOS = 4;
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_PHOTO_B64 = 3 * 1024 * 1024;
/** Photos the app sent, as image blocks — or an error word. */
function photoBlocks(images) {
  if (images == null) return { blocks: [] };
  if (!Array.isArray(images) || images.length > MAX_PHOTOS) return { error: 'too-many-photos' };
  const blocks = [];
  for (const im of images) {
    if (!im || !PHOTO_TYPES.has(im.media_type) || typeof im.data !== 'string' || !im.data || im.data.length > MAX_PHOTO_B64 || !/^[A-Za-z0-9+/=]+$/.test(im.data.slice(0, 200))) return { error: 'bad-photo' };
    blocks.push({ type: 'image', source: { type: 'base64', media_type: im.media_type, data: im.data } });
  }
  return { blocks };
}

const kindOf = (unit) => (FIXED.test(String(unit || 'flat').trim()) || !String(unit || '').trim() ? 'fixed' : RATE_ONLY.test(String(unit).trim()) ? 'rate' : 'count');

/**
 * The model's answer, checked against the price book and priced from it.
 * @returns {{ lines: Array<{key, description, qty, rate, amount, priced}>, questions: string[] }}
 */
function priceDraft(raw, catalog) {
  const byKey = new Map(catalog.map((c) => [c.key, c]));
  const lines = [];
  for (const l of (raw && Array.isArray(raw.lines) ? raw.lines : []).slice(0, MAX_LINES * 2)) {
    if (!l || typeof l !== 'object') continue;
    const desc = String(l.description || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    let qty = Math.round(Number(l.qty) * 100) / 100;
    if (!Number.isFinite(qty) || qty <= 0 || qty > MAX_QTY) qty = 1;
    if (l.key === 'custom') {
      if (!desc) continue;
      lines.push({ key: null, description: desc, qty, rate: 0, amount: 0, priced: false });
    } else {
      const c = byKey.get(String(l.key));
      if (!c) continue;
      if (kindOf(c.unit) === 'fixed') qty = Math.max(1, Math.round(qty));
      const rate = c.rate == null ? 0 : c.rate;
      lines.push({ key: c.key, description: desc || c.label, qty, rate, amount: Math.round(rate * qty * 100) / 100, priced: c.rate != null });
    }
    if (lines.length >= MAX_LINES) break;
  }
  const questions = (raw && Array.isArray(raw.questions) ? raw.questions : [])
    .map((q) => String(q || '').replace(/\s+/g, ' ').trim().slice(0, 160)).filter(Boolean).slice(0, 4);
  return { lines, questions };
}

module.exports = { MAX_TEXT, MAX_LINES, MAX_PHOTOS, photoBlocks, catalogForAi, catalogFromBook, draftSchema, systemPrompt, userPrompt, priceDraft, kindOf };
