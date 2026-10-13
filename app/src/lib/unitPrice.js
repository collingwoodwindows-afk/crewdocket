// Prices by the unit — "$6 / window", "$0.25 / sq ft" — in the sheets that
// book a job. A whole-job price (flat, each, per visit…) is the total; a
// per-unit price needs a count, so the sheet asks "How many windows?" and
// works it out. Shared by QuickAdds (New job) and QuickScheduleModal (Book).
// Tested in app/scripts/job-sheet.test.mjs.

export const WHOLE_JOB_UNITS = new Set(['flat', 'each', 'per visit', 'per season', 'per month']);

export const isWholeJob = (unit) => !unit || WHOLE_JOB_UNITS.has(String(unit).toLowerCase());

/** 'per window' → 'window'. */
export const unitWord = (unit) => String(unit || '').replace(/^per\s+/i, '');

/** 'per window' → 'windows', 'per sq ft' → 'sq ft', 'per linear foot' → 'linear feet'. */
export function unitPlural(unit) {
  const w = unitWord(unit);
  if (/(^|\s)(sq ft|ft)$/.test(w)) return w;
  if (/foot$/.test(w)) return w.replace(/foot$/, 'feet');
  return /s$/.test(w) ? w : w + 's';
}

/** What a chip shows after the price: '' for a whole job, ' / window' per unit. */
export const perLabel = (unit) => (isWholeJob(unit) ? '' : ' / ' + unitWord(unit));

/** count × rate to the cent, or null when the count isn't a positive number. */
export function countTotal(count, rate) {
  const n = parseFloat(String(count ?? '').replace(/,/g, ''));
  const r = Number(rate);
  return n > 0 && Number.isFinite(r) ? Math.round(n * r * 100) / 100 : null;
}
