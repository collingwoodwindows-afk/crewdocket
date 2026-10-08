// Job checklists: what "done" means for a service, ticked off on the job.
//
// The steps belong to the SERVICE, in the price book
// (settings.pricing.catalog.<key>.checklist — a short list of strings), so
// every Mow carries the same steps without anyone copying them onto each
// job. The ticks belong to the JOB (job.checks[<step key>] = { by, at }), so
// a step the owner rewords later simply shows as not ticked on old jobs
// rather than ticking the wrong thing.
//
// Pure: no store, no Firestore. jobChecks.js writes; JobChecklist.svelte draws.

export const MAX_STEPS = 12;
export const MAX_STEP_LEN = 80;

/** Trim, drop empties and repeats (ignoring case), clip length and count. */
export function cleanSteps(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    if (typeof raw !== 'string') continue;
    const t = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_STEP_LEN);
    const k = t.toLowerCase();
    if (!t || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= MAX_STEPS) break;
  }
  return out;
}

/**
 * The key a step's tick is stored under on the job: lower case, letters and
 * digits joined by dashes — a safe Firestore field name that survives a
 * change of capitals or spacing in the step.
 */
export function stepKey(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The price-book entries a job's service names: an exact label (or key)
 * match first; otherwise each part of a combined service ("Mow + Edging").
 * @param {string} service the job's service text
 * @param {object} catalog settings.pricing.catalog
 * @returns {Array<{key: string, label: string, steps: string[]}>}
 */
export function servicesForJob(service, catalog) {
  const cat = catalog && typeof catalog === 'object' ? catalog : {};
  const entries = Object.entries(cat)
    .filter(([, v]) => v && typeof v === 'object' && v.hidden !== true)
    .map(([key, v]) => ({ key, label: typeof v.label === 'string' ? v.label : key, steps: cleanSteps(v.checklist) }));
  const find = (name) => entries.find((e) => norm(e.label) === norm(name) || norm(e.key) === norm(name)) || null;
  const whole = find(service);
  if (whole) return [whole];
  const parts = String(service || '').split(/\s+\+\s+|,\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return [];
  const out = [];
  for (const p of parts) {
    const e = find(p);
    if (e && !out.some((o) => o.key === e.key)) out.push(e);
  }
  return out;
}

/**
 * The job's checklist as it should be drawn: each step with whether it is
 * ticked, by whom and when, plus the count.
 * @returns {{ steps: Array<{text, key, done, by, at}>, done: number, total: number, services: Array }}
 */
export function jobChecklist(job, catalog) {
  const services = servicesForJob(job?.service, catalog);
  const checks = job && job.checks && typeof job.checks === 'object' ? job.checks : {};
  const steps = [];
  const seen = new Set();
  for (const s of services) {
    for (const text of s.steps) {
      const key = stepKey(text);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const c = checks[key];
      const done = !!(c && typeof c === 'object' && c.at);
      steps.push({ text, key, done, by: done ? String(c.by || '') : '', at: done ? String(c.at) : '' });
    }
  }
  return { steps, done: steps.filter((s) => s.done).length, total: steps.length, services };
}

/** A job's checks with one step ticked or unticked. Never mutates. */
export function withCheck(checks, key, on, stamp) {
  const next = { ...(checks && typeof checks === 'object' ? checks : {}) };
  if (!key) return next;
  if (on) next[key] = { by: String(stamp?.by || ''), at: String(stamp?.at || new Date().toISOString()) };
  else delete next[key];
  return next;
}
