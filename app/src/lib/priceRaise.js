// Raising prices — the pure half (tested in node).
//
// Once a season the whole price book goes up a few percent. Rounded the way
// a person would price ($55 → $58, not $57.75): cents under $10 to the
// quarter, under $100 to the dollar, above that to five dollars. The price
// book takes it as a draft the owner reviews and saves; standing plans
// (regulars on a fixed price) can go up by the same percent in one write.

/** A price rounded the way it would be written on a quote. */
export function neatRound(n) {
  const v = Number(n) || 0;
  if (v <= 0) return 0;
  if (v < 10) return Math.round(v * 4) / 4;
  if (v < 100) return Math.round(v);
  return Math.round(v / 5) * 5;
}

/** The new price: up `pct` percent, rounded neatly (or to the cent), never lower than it was. */
export function raiseRate(rate, pct, { neat = true } = {}) {
  const r = Number(rate) || 0;
  const p = Number(pct) || 0;
  if (r <= 0 || p <= 0) return r;
  const raw = r * (1 + p / 100);
  const out = neat ? neatRound(raw) : Math.round(raw * 100) / 100;
  return Math.max(out, Math.round(r * 100) / 100);
}

/** A percent the owner typed, or NaN: 0.5–50, one decimal. */
export function parsePct(v) {
  const n = Number(String(v ?? '').replace(/[%\s]/g, ''));
  if (!Number.isFinite(n) || n < 0.5 || n > 50) return NaN;
  return Math.round(n * 10) / 10;
}

/**
 * Which price-book rows go up: priced, not removed. `rows` are the price
 * book's draft rows ({ id, label, rate: '55', priced, hidden }).
 * @returns {Array<{ id: string, label: string, from: number, to: number }>}
 */
export function bookRaise(rows, pct, opts) {
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => r && !r.hidden && String(r.rate ?? '').trim() !== '' && Number(r.rate) > 0)
    .map((r) => ({ id: r.id, label: r.label, from: Number(r.rate), to: raiseRate(r.rate, pct, opts) }))
    .filter((r) => r.to !== r.from);
}

// A plan counts while it's running (recurring.js: `active` truthy; paused otherwise).
const activePlan = (s) => !!(s && s.active && !s.deletedAt && Number(s.total) > 0);

/** Standing plans that would go up, and to what. */
export function plansRaise(series, pct, opts) {
  return (Array.isArray(series) ? series : [])
    .filter(activePlan)
    .map((s) => ({ id: s.id, from: Number(s.total), to: raiseRate(s.total, pct, opts) }))
    .filter((s) => s.to !== s.from);
}

/** The recurring list with the raise applied (or undone: back = true restores `from`). */
export function applyPlans(series, changes, { back = false, at = '' } = {}) {
  const byId = new Map((changes || []).map((c) => [String(c.id), c]));
  return (Array.isArray(series) ? series : []).map((s) => {
    const c = s && byId.get(String(s.id));
    if (!c) return s;
    const want = back ? c.to : c.from;   // only touch a plan still at the price we saw
    if (Number(s.total) !== want) return s;
    return { ...s, total: back ? c.from : c.to, lastEditedAt: at };
  });
}

/** "+$214 a year" — what the plans' raise adds over a year, given visits a year per plan. */
export function yearlyGain(changes, series, perYear) {
  const byId = new Map((Array.isArray(series) ? series : []).map((s) => [String(s.id), s]));
  let sum = 0;
  for (const c of changes || []) {
    const s = byId.get(String(c.id));
    sum += (c.to - c.from) * (Number(perYear(s && s.frequency)) || 0);
  }
  return Math.round(sum);
}
