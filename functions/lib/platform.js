// The platform view: every business on CrewDocket, for the people who run
// CrewDocket. Pure — platform-fns.js gathers the raw facts with the admin SDK
// and this file turns them into rows and totals, so it is tested in node.
//
// "Active" is read off what already exists rather than a new write on every
// save: the owner's last token refresh (the app refreshes hourly while open),
// their last sign-in, and the last write to the business's meta documents
// (meta/counters moves every time a record is created).

const DAY = 86400e3;

/** Allow-list check: a comma/space-separated list of uids. Empty = nobody. */
function isPlatformAdmin(uid, list) {
  if (!uid || typeof uid !== 'string') return false;
  const ids = String(list || '').split(/[\s,]+/).filter(Boolean);
  return ids.includes(uid);
}

const ms = (v) => {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v.toMillis === 'function') return v.toMillis();
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : 0;
};

/** Services in the price book that carry a price (hidden ones don't count). */
function pricedServices(pricing) {
  const cat = pricing && typeof pricing === 'object' ? pricing.catalog : null;
  if (!cat || typeof cat !== 'object') return { priced: 0, total: 0 };
  let priced = 0, total = 0;
  for (const row of Object.values(cat)) {
    if (!row || typeof row !== 'object' || row.hidden === true) continue;
    total++;
    if (typeof row.rate === 'number' && Number.isFinite(row.rate)) priced++;
  }
  return { priced, total };
}

/** The furthest step a business has reached, in the order the guide teaches. */
const STAGES = ['signed up', 'set prices', 'first client', 'first job', 'first invoice', 'first payment'];
function stageOf(r) {
  if (r.paidInvoices > 0) return 5;
  if (r.invoices > 0) return 4;
  if (r.jobs > 0) return 3;
  if (r.clients > 0) return 2;
  if (r.priced > 0) return 1;
  return 0;
}

/**
 * One row per business from its raw facts.
 * raw: { id, org, owner, members, counts, shared, metaTimes }
 */
function businessRow(raw, now = Date.now()) {
  const org = raw.org || {};
  const owner = raw.owner || {};
  const counts = raw.counts || {};
  const settings = (raw.shared && raw.shared.settings) || {};
  const biz = settings.business || {};
  const { priced, total } = pricedServices(settings.pricing);
  const lastActive = Math.max(
    ms(owner.lastRefreshTime), ms(owner.lastSignInTime),
    ...(raw.metaTimes || []).map(ms)
  );
  const row = {
    id: raw.id,
    name: org.name || biz.name || '(no name)',
    trade: org.trade || (settings.trade && settings.trade.key) || '',
    status: org.status || '',
    createdAt: ms(org.createdAt) || ms(owner.creationTime),
    trialEndsAt: ms(org.trialEndsAt),
    ownerEmail: owner.email || '',
    ownerName: biz.ownerName || owner.displayName || '',
    phone: biz.phone || '',
    region: biz.regionCode || '',
    city: biz.city || '',
    source: org.source && typeof org.source === 'object' ? (org.source.ref || org.source.utm_source || org.source.referrer || '') : '',
    campaign: org.source?.utm_campaign || '',
    activeSubscription: org.billing?.status === 'active' && !!org.billing.subscriptionId && org.billing.free !== true,
    billingStatus: org.billing && typeof org.billing.status === 'string' ? org.billing.status : '',
    priceCents: Number.isFinite(Number(org.billing?.priceCents)) && Number(org.billing.priceCents) > 0 ? Number(org.billing.priceCents) : 0,
    cancelling: org.billing?.cancelAtPeriodEnd === true,
    members: Number(raw.members) || 0,
    priced, services: total,
    clients: Number(counts.clients) || 0,
    jobs: Number(counts.jobs) || 0,
    quotes: Number(counts.quotes) || 0,
    acceptedQuotes: Number(counts.acceptedQuotes) || 0,
    invoices: Number(counts.invoices) || 0,
    paidInvoices: Number(counts.paidInvoices) || 0,
    leads: Number(counts.leads) || 0,
    texting: !!(settings.texting && settings.texting.number),
    textingAccount: textingAccountRow(raw.textingAcct, raw.textingMonth),
    lastActive
  };
  row.stage = stageOf(row);
  row.stageLabel = STAGES[row.stage];
  row.activeThisWeek = lastActive > 0 && now - lastActive < 7 * DAY;
  return row;
}

/**
 * What the console shows about a business's texting number: whether the team
 * let it have one, whether it is paused, whether the owner asked, and the
 * month's use. Never the subaccount id.
 */
function textingAccountRow(acct, month) {
  const a = acct && typeof acct === 'object' ? acct : {};
  const m = month && typeof month === 'object' ? month : {};
  return {
    number: typeof a.number === 'string' && a.status === 'active' ? a.number : '',
    allowed: a.allowed === true,
    suspended: a.suspended === true,
    requestedAt: ms(a.requestedAt),
    requestedArea: typeof a.requestedArea === 'string' ? a.requestedArea : '',
    dailyCap: Number(a.dailyCap) || 0,
    textsMonth: Number(m.textsOut) || 0,
    segmentsMonth: Number(m.segmentsOut) || 0
  };
}

/** Totals across every business, for the cards at the top of the panel. */
function summarize(rows, now = Date.now()) {
  const within = (t, days) => t > 0 && now - t < days * DAY;
  const tally = (key) => {
    const out = {};
    for (const r of rows) { const k = r[key] || '—'; out[k] = (out[k] || 0) + 1; }
    return Object.entries(out).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ key: k, n }));
  };
  // How many reached AT LEAST each step — the activation funnel.
  const funnel = STAGES.map((label, i) => ({ label, n: rows.filter((r) => r.stage >= i).length }));
  const campaigns = new Map();
  for (const row of rows) {
    if (!row.campaign) continue;
    const counts = campaigns.get(row.campaign) || { name: row.campaign, signups: 0, quoted: 0, accepted: 0, active: 0 };
    counts.signups++;
    if (row.quotes > 0) counts.quoted++;
    if (row.acceptedQuotes > 0) counts.accepted++;
    if (row.activeSubscription) counts.active++;
    campaigns.set(row.campaign, counts);
  }
  // Signups per day for the last 30 days, oldest first.
  const days = [];
  for (let i = 29; i >= 0; i--) {
    const start = new Date(now - i * DAY); start.setHours(0, 0, 0, 0);
    const s = start.getTime(), e = s + DAY;
    days.push({ day: start.toISOString().slice(0, 10), n: rows.filter((r) => r.createdAt >= s && r.createdAt < e).length });
  }
  return {
    businesses: rows.length,
    paying: rows.filter((r) => r.activeSubscription).length,
    trialing: rows.filter((r) => r.billingStatus === 'trialing').length,
    pastDue: rows.filter((r) => r.billingStatus === 'past_due' || r.billingStatus === 'unpaid').length,
    cancelling: rows.filter((r) => r.cancelling && (r.activeSubscription || r.billingStatus === 'trialing')).length,
    // Monthly recurring revenue in cents: what the paying businesses are on.
    mrrCents: rows.filter((r) => r.activeSubscription && !r.cancelling).reduce((t, r) => t + (r.priceCents || 4900), 0),
    new7: rows.filter((r) => within(r.createdAt, 7)).length,
    new30: rows.filter((r) => within(r.createdAt, 30)).length,
    active7: rows.filter((r) => r.activeThisWeek).length,
    quotes: rows.reduce((s, r) => s + r.quotes, 0),
    invoices: rows.reduce((s, r) => s + r.invoices, 0),
    paidInvoices: rows.reduce((s, r) => s + r.paidInvoices, 0),
    clients: rows.reduce((s, r) => s + r.clients, 0),
    crew: rows.reduce((s, r) => s + Math.max(0, r.members - 1), 0),
    numbers: rows.filter((r) => r.textingAccount && r.textingAccount.number).length,
    numberRequests: rows.filter((r) => r.textingAccount && r.textingAccount.requestedAt && !r.textingAccount.number && !r.textingAccount.allowed).length,
    segmentsMonth: rows.reduce((s, r) => s + ((r.textingAccount && r.textingAccount.segmentsMonth) || 0), 0),
    funnel,
    byTrade: tally('trade'),
    byRegion: tally('region'),
    bySource: tally('source'),
    campaigns: [...campaigns.values()].sort((a, b) => b.signups - a.signups || a.name.localeCompare(b.name)),
    signupsByDay: days
  };
}

module.exports = { isPlatformAdmin, pricedServices, businessRow, summarize, stageOf, STAGES, textingAccountRow };
