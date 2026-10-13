// Move the day — the writer. One patch moves every job; one patch puts them
// back. Kept out of store.svelte.js (the store is on the boot path).

import { patchData, viewerName } from './store.svelte.js';
import { planMoves, applyMoves } from './moveDay.js';

/**
 * Move the jobs to `to`. Returns the moves (with each job's old state) for
 * the undo.
 */
export async function moveJobs(jobs, ids, to, reason) {
  const moves = planMoves(jobs, ids, to).map((m) => ({
    ...m,
    wasConfirmed: (jobs.find((j) => String(j.id) === String(m.id)) || {}).status === 'confirmed'
  }));
  if (!moves.length) return [];
  const who = viewerName();
  const at = new Date().toISOString();
  await patchData((raw) => ({ jobs: applyMoves(raw.jobs, moves, { reason, who, at }) }));
  return moves;
}

/** Put moved jobs back on their old day (only those still where they were moved to). */
export async function unmoveJobs(moves) {
  if (!moves?.length) return;
  const who = viewerName();
  const at = new Date().toISOString();
  await patchData((raw) => ({ jobs: applyMoves(raw.jobs, moves, { who, at, back: true }) }));
}
