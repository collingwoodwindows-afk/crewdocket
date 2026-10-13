// Quote templates — the pure half (tested in node).
//
// The jobs a business quotes again and again (a spring cleanup package, the
// condo's monthly windows) saved once, then dropped onto any quote in a tap:
// the lines (packages and extras included), the "what's included" list, the
// customer notes, the terms and the deposit. Stored in the business's
// settings at quoteTemplates.<id> (owner saves; the whole office uses).

export const MAX_TEMPLATES = 30;
export const MAX_TEMPLATE_ITEMS = 40;
const ITEM_KEYS = ['kind', 'description', 'qty', 'rate', 'amount', 'unit', 'serviceKey', 'percent', 'tier', 'optional', 'selected', 'optRate'];
const clip = (v, n) => String(v == null ? '' : v).slice(0, n);
const num = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : 0);

/** A line as a template keeps it (no row identity, no stray fields). */
function cleanItem(it) {
  if (!it || typeof it !== 'object') return null;
  const out = {};
  for (const k of ITEM_KEYS) if (it[k] !== undefined && it[k] !== null) out[k] = it[k];
  out.kind = out.kind === 'discount' ? 'discount' : 'item';
  out.description = clip(out.description, 160);
  for (const k of ['qty', 'rate', 'amount', 'optRate']) if (k in out) out[k] = num(out[k]);
  if ('unit' in out) out.unit = clip(out.unit, 24);
  if ('serviceKey' in out) out.serviceKey = clip(out.serviceKey, 60);
  for (const k of ['percent', 'optional', 'selected']) if (k in out) out[k] = out[k] === true;
  if ('tier' in out && !/^[a-z]{1,12}$/.test(String(out.tier))) delete out.tier;
  return out.description || out.kind === 'discount' ? out : null;
}

/** A new template id: t + 10 base-36 characters (a valid settings key). */
export function newTemplateId(rand = Math.random) {
  let s = 't';
  for (let i = 0; i < 10; i++) s += Math.floor(rand() * 36).toString(36);
  return s;
}

/** A template from a quote as it stands. */
export function templateFromQuote(q, items, name, { id, nowIso }) {
  const lines = (Array.isArray(items) ? items : []).map(cleanItem).filter(Boolean).slice(0, MAX_TEMPLATE_ITEMS);
  const bullets = Array.isArray(q && q.bullets) ? q.bullets.map((b) => clip(b, 200).trim()).filter(Boolean).slice(0, 20) : [];
  return {
    id,
    name: clip(String(name || '').trim() || (q && (q.title || q.service)) || 'Template', 60),
    items: lines,
    bullets,
    bulletsTitle: clip(q && q.bulletsTitle, 60),
    notes: clip(q && q.notes, 1000),
    terms: clip(q && q.terms, 1000),
    depositPct: Math.max(0, Math.min(100, num(q && q.depositPct))),
    selectedTier: q && typeof q.selectedTier === 'string' && /^[a-z]{1,12}$/.test(q.selectedTier) ? q.selectedTier : null,
    savedAt: nowIso
  };
}

/** The business's templates, newest first, junk dropped. */
export function listTemplates(settings) {
  const map = settings && typeof settings.quoteTemplates === 'object' && settings.quoteTemplates ? settings.quoteTemplates : {};
  return Object.entries(map)
    .filter(([id, t]) => /^t[a-z0-9]{6,20}$/.test(id) && t && typeof t === 'object' && Array.isArray(t.items) && t.items.length)
    .map(([id, t]) => ({ ...t, id }))
    .sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')))
    .slice(0, MAX_TEMPLATES);
}

/** What using a template does to a quote: its lines appended (fresh row keys), and — on an empty quote — the rest. */
export function applyTemplate(t, existingItems, newKey) {
  const lines = (Array.isArray(t && t.items) ? t.items : []).map(cleanItem).filter(Boolean).map((it) => ({ _key: newKey(), ...it }));
  const empty = !(Array.isArray(existingItems) && existingItems.length);
  const patch = { items: [...(existingItems || []), ...lines] };
  if (empty) {
    if (t.bullets && t.bullets.length) { patch.bullets = t.bullets.slice(); patch.bulletsTitle = t.bulletsTitle || null; }
    if (t.notes) patch.notes = t.notes;
    if (t.terms) patch.terms = t.terms;
    if (Number(t.depositPct) > 0) patch.depositPct = Number(t.depositPct);
    if (t.selectedTier) patch.selectedTier = t.selectedTier;
  }
  return { patch, added: lines.length };
}

/** What the template holds, in a few words: "4 lines · 3 packages · $480". */
export function templateSummary(t) {
  const items = Array.isArray(t && t.items) ? t.items : [];
  const tiers = new Set(items.map((i) => i.tier).filter(Boolean));
  const base = items.filter((i) => i.kind !== 'discount' && !i.tier && !i.optional).reduce((s, i) => s + (Number(i.amount) || 0), 0);
  const parts = [`${items.length} line${items.length === 1 ? '' : 's'}`];
  if (tiers.size) parts.push(`${tiers.size} package${tiers.size === 1 ? '' : 's'}`);
  if (base > 0) parts.push('$' + (Math.round(base * 100) / 100).toLocaleString('en-CA'));
  return parts.join(' · ');
}
