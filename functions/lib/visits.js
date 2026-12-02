// Website visit counts for crewdocket.com — no cookies, no IPs, no person.
// The site's pages load /hit?p=&r=&s=&c=&n= as a 1x1 image; siteHit adds one
// to a few counters on that day's doc (siteDays/YYYY-MM-DD). The platform
// console reads the last 30 days. Everything here is pure, for the tests.
'use strict';

const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse|pingdom|monitor|curl|wget|python|axios|node-fetch|go-http/i;

/** A counter key Firestore accepts: lowercase letters, digits and dashes, ≤ 60. */
function keyOf(raw, fallback) {
  const s = String(raw || '').toLowerCase().trim()
    .replace(/^https?:\/\//, '').replace(/^www\./, '')
    .replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return s || fallback;
}

/** What one hit adds, or null to drop it (a bot, or nothing usable). */
function hitOf(query, userAgent) {
  if (!userAgent || BOT.test(String(userAgent))) return null;
  const q = query || {};
  const path = String(q.p || '/').split('?')[0].split('#')[0];
  if (path.length > 120 || !path.startsWith('/')) return null;
  return {
    page: path === '/' ? 'home' : keyOf(path, 'other'),
    ref: keyOf(q.r, 'direct'),
    source: keyOf(q.s, ''),
    campaign: keyOf(q.c, ''),
    newSession: String(q.n) === '1'
  };
}

/** The YYYY-MM-DD the hit is counted under, in Ontario time. */
function dayKey(now = Date.now()) {
  return new Date(now).toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
}

/**
 * The console's view of the last 30 days: visits per day (oldest first),
 * totals, and the top pages, referrers and sources by visits.
 * docs: [{ day, data }] as read from siteDays.
 */
function summarizeVisits(docs, now = Date.now()) {
  const byDay = new Map(docs.map((d) => [d.day, d.data || {}]));
  const days = [];
  const top = { page: {}, ref: {}, source: {}, campaign: {} };
  let visits = 0, views = 0, visits7 = 0;
  for (let i = 29; i >= 0; i--) {
    const day = dayKey(now - i * 86400000);
    const d = byDay.get(day) || {};
    const v = Number(d.sessions) || 0;
    days.push({ day, n: v, views: Number(d.views) || 0 });
    visits += v; views += Number(d.views) || 0;
    if (i < 7) visits7 += v;
    for (const k of Object.keys(top)) {
      const m = d[k] && typeof d[k] === 'object' ? d[k] : {};
      for (const [name, n] of Object.entries(m)) top[k][name] = (top[k][name] || 0) + (Number(n) || 0);
    }
  }
  const list = (m, n = 8) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, n]) => ({ key, n }));
  return { visits, views, visits7, byDay: days, pages: list(top.page), refs: list(top.ref), sources: list(top.source), campaigns: list(top.campaign) };
}

module.exports = { hitOf, keyOf, dayKey, summarizeVisits, BOT };
