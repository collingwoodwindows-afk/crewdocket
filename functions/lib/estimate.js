// Instant estimates on the request form — the server's half.
//
// A business can let its request form show prices from its price book. The
// app publishes the priced rows with the form (publicForms/{id}.pricing, by
// app/src/lib/leadEstimate.js buildFormPricing); the customer picks a service,
// a variant and a quantity and sees "about $216 before HST". This file is the
// SAME arithmetic as app/src/lib/leadEstimate.js (scripts/lead-estimate.test.mjs
// runs both on the same cases) and it is the one that counts: the customer's
// numbers are never trusted — leadSubmit recomputes every line from the
// form's own published prices.

'use strict';

const MAX_QTY = 100000;
const MAX_LINES = 8;

// Units a customer can't size themselves: a rate is shown, nothing is added.
const RATE_ONLY = /^(per\s+)?(hour|hr|hourly|day|daily|half[\s-]?day)$/i;
// Units that are one price for the job.
const FIXED = /^(flat|per\s+(visit|job|home|house|property|season|month|year|trip|install|service|clean|cut|push)|each\s+visit)$/i;

/** How a unit is sized: 'fixed' (one price), 'count' (a quantity), or 'rate' (shown only). */
function unitKind(unit) {
  const u = String(unit || 'flat').trim().toLowerCase();
  if (!u || FIXED.test(u)) return 'fixed';
  if (RATE_ONLY.test(u)) return 'rate';
  return 'count';
}

/** The thing being counted, plural: 'per window' → 'windows', 'per sq ft' → 'sq ft'. */
function unitNoun(unit) {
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

/**
 * Recompute an estimate from the form's published prices.
 * @param {{ services?: Object<string, Array<{key,variant,rate,unit}>>, minimum?: number }} pricing
 * @param {Array<{service: string, key: string, qty?: number}>} picks
 * @returns {{ lines: Array, subtotal: number, total: number, minimum: number, minimumApplied: boolean, rateOnly: Array }}
 */
function computeEstimate(pricing, picks) {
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

/** The line a lead's notes carry: "Estimate shown: $216.00 before HST (18 windows · Window cleaning, both sides)." */
function estimateNote(est, taxLabel = 'tax') {
  if (!est || !est.lines || !est.lines.length) return '';
  const money = (n) => '$' + Number(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const parts = est.lines.map((l) => {
    const what = l.service + (l.variant ? ', ' + l.variant : '');
    return unitKind(l.unit) === 'count' ? `${l.qty} ${unitNoun(l.unit)} · ${what}` : what;
  });
  return `Estimate shown: ${money(est.total)} before ${taxLabel}` + (est.minimumApplied ? ' (minimum charge)' : '') + ` — ${parts.join('; ')}.`;
}

module.exports = { MAX_QTY, MAX_LINES, unitKind, unitNoun, computeEstimate, estimateNote };
