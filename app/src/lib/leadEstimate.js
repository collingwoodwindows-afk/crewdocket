// Instant estimates on the request form — the app's half. Import-free, so
// the public form and the test suite can both run it.
//
// buildFormPricing() turns the price book into what the form publishes
// (publicForms/{id}.pricing); the form uses the rest to show a customer
// "about $216 before HST" as they pick. The arithmetic is the SAME as
// functions/lib/estimate.js, which recomputes every estimate on the server —
// scripts/lead-estimate.test.mjs runs both on the same cases.

export const MAX_QTY = 100000;
export const MAX_LINES = 8;

const RATE_ONLY = /^(per\s+)?(hour|hr|hourly|day|daily|half[\s-]?day)$/i;
const FIXED = /^(flat|per\s+(visit|job|home|house|property|season|month|year|trip|install|service|clean|cut|push)|each\s+visit)$/i;
const NOT_A_REQUEST = /\b(minimum|trip|travel|surcharge|fee|call-?out)\b/i;
const MINIMUM = /\bminimum\b/i;

/** How a unit is sized: 'fixed' (one price), 'count' (a quantity), or 'rate' (shown only). */
export function unitKind(unit) {
  const u = String(unit || 'flat').trim().toLowerCase();
  if (!u || FIXED.test(u)) return 'fixed';
  if (RATE_ONLY.test(u)) return 'rate';
  return 'count';
}

/** The thing being counted, plural: 'per window' → 'windows', 'per sq ft' → 'sq ft'. */
export function unitNoun(unit) {
  const u = String(unit || '').trim().toLowerCase().replace(/^per\s+/, '');
  if (!u || u === 'each') return 'items';
  if (/^(sq\.?\s*ft|square\s+feet|square\s+foot|sqft)$/.test(u)) return 'sq ft';
  if (/^(linear\s+(ft|foot|feet)|lin\.?\s*ft|foot|feet|ft)$/.test(u)) return 'feet';
  if (/^(metre|meter|m)$/.test(u)) return 'metres';
  if (/(s|sh|ch|x|z)$/.test(u)) return u + 'es';
  if (/[^aeiou]y$/.test(u)) return u.slice(0, -1) + 'ies';
  return u + 's';
}

const r2 = (n) => Math.round(n * 100) / 100;

/** Same split as leadFormServices.js: "Window cleaning · both sides" → ["Window cleaning", "both sides"]. */
function splitLabel(label) {
  const parts = String(label || '').split(/\s+[·•|–—-]\s+/);
  return [parts[0].trim(), parts.slice(1).join(' · ').trim()];
}

/**
 * What the form publishes: each service it offers (by the name the form
 * shows) with its priced variants, and the minimum visit charge if the book
 * has one. Unpriced and hidden rows are left out — the form never shows $0.
 * @param {Array<{key, label, rate, unit, priced, hidden}>} book catalog.livePriceBook()
 */
export function buildFormPricing(book) {
  const services = {};
  let minimum = 0;
  for (const row of Array.isArray(book) ? book : []) {
    if (!row || row.hidden || !row.priced || !(Number(row.rate) > 0)) continue;
    const [base, variant] = splitLabel(row.label);
    if (!base) continue;
    if (MINIMUM.test(base)) { if (!minimum) minimum = r2(Number(row.rate)); continue; }
    if (NOT_A_REQUEST.test(base)) continue;
    (services[base] ||= []).push({ key: String(row.key), variant, rate: r2(Number(row.rate)), unit: String(row.unit || 'flat') });
  }
  return { services, minimum };
}

/** Same as functions/lib/estimate.js computeEstimate — see there. */
export function computeEstimate(pricing, picks) {
  const services = pricing && typeof pricing.services === 'object' && pricing.services ? pricing.services : {};
  const lines = [];
  const rateOnly = [];
  const seen = new Set();
  for (const p of (Array.isArray(picks) ? picks : []).slice(0, MAX_LINES * 3)) {
    if (!p || typeof p !== 'object') continue;
    const service = String(p.service || '');
    const rows = Object.prototype.hasOwnProperty.call(services, service) && Array.isArray(services[service]) ? services[service] : null;
    if (!rows) continue;
    const row = rows.find((r) => r && r.key === p.key);
    if (!row || !(Number(row.rate) > 0) || seen.has(row.key)) continue;
    seen.add(row.key);
    const kind = unitKind(row.unit);
    if (kind === 'rate') { rateOnly.push({ service, variant: row.variant || '', key: row.key, rate: r2(Number(row.rate)), unit: row.unit }); continue; }
    let qty = 1;
    if (kind === 'count') {
      qty = Math.round(Number(p.qty) * 100) / 100;
      if (!Number.isFinite(qty) || qty <= 0 || qty > MAX_QTY) continue;
    }
    lines.push({ service, variant: row.variant || '', key: row.key, unit: row.unit || 'flat', rate: r2(Number(row.rate)), qty, amount: r2(Number(row.rate) * qty) });
    if (lines.length >= MAX_LINES) break;
  }
  const subtotal = r2(lines.reduce((s, l) => s + l.amount, 0));
  const minimum = Number(pricing && pricing.minimum) > 0 ? r2(Number(pricing.minimum)) : 0;
  const minimumApplied = lines.length > 0 && minimum > subtotal;
  return { lines, subtotal, total: minimumApplied ? minimum : subtotal, minimum, minimumApplied, rateOnly };
}

/**
 * A lead's estimate as quote line items (the quote builder's v2 shape), so
 * "Quote it" starts from what the customer already saw.
 */
export function estimateItems(est) {
  return (est && Array.isArray(est.lines) ? est.lines : []).map((l, i) => ({
    _key: 'est' + i + '-' + String(l.key || ''),
    kind: 'item',
    description: l.service + (l.variant ? ' · ' + l.variant : ''),
    qty: Number(l.qty) || 1,
    rate: Number(l.rate) || 0,
    amount: Number(l.amount) || 0
  }));
}
