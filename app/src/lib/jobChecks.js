// Job checklists: the writers. Kept out of store.svelte.js (the store is on
// the boot path — scripts/mobile-standard.test.mjs boot-budget); the job
// sheet loads these. checklist.js holds the rules.
import { patchData, viewerName } from './store.svelte.js';
import { saveSettings } from './settings.svelte.js';
import { withCheck, cleanSteps, MAX_STEPS } from './checklist.js';

/**
 * Tick or untick one step on a job. Read-modify-write inside patchData's
 * transaction, so two people ticking different steps at once both land.
 * WRITES: jobs[id].checks
 */
export async function setJobStep(jobId, key, on) {
  if (jobId == null || !key) throw new Error('No step to tick');
  const at = new Date().toISOString();
  const by = viewerName();
  await patchData((raw) => ({
    jobs: (raw.jobs || []).map((j) => (j.id === jobId ? { ...j, checks: withCheck(j.checks, key, on, { by, at }) } : j))
  }));
}

/**
 * Replace a service's steps in the price book — every job of that service,
 * past and future, reads them from here. Owner only (saveSettings refuses
 * anyone else).
 * @returns {Promise<string[]>} the steps as saved
 */
export async function saveServiceSteps(serviceKey, steps, label = '') {
  const clean = cleanSteps(steps);
  if (!serviceKey) throw new Error('Which service?');
  if (Array.isArray(steps) && steps.filter((s) => String(s || '').trim()).length > MAX_STEPS) {
    throw new Error(`A checklist holds up to ${MAX_STEPS} steps.`);
  }
  await saveSettings([{
    path: `pricing.catalog.${serviceKey}.checklist`,
    value: clean.length ? clean : null,
    label: `Checklist · ${label || serviceKey}`
  }], { reason: 'Job checklist' });
  return clean;
}
