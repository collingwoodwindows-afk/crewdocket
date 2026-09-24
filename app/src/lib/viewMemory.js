// ═══════════════════════════════════════════════════════════════════════════
// viewMemory — the lists remember how you were looking at them
// ═══════════════════════════════════════════════════════════════════════════
//
// THE BUG THIS EXISTS FOR
// Every list route in the app is lazily mounted (`App.svelte:31-46`) and every
// control on it — search text, the filter chip, the sort key, kanban-vs-list,
// the focus lens — is component-local `$state`. Leaving the page UNMOUNTS the
// component, so all of it resets to the literal in the declaration. Sam filters
// Invoices to `overdue`, taps a row, the drill sends him to Comms to chase it,
// he comes back — and he is looking at `unpaid`, unsorted, unsearched, with the
// customer he was working on somewhere in three hundred rows.
//
// This is the highest-frequency irritation in the product because it is not a
// rare edge: it fires on every single round trip between a list and anywhere
// else, all day, for the whole crew.
//
// WHY THE EXISTING SCROLL FIX WAS NOT ENOUGH — AND WAS ARGUABLY MAKING IT WORSE
// `router.svelte.js` already remembers the page's scroll offset per pathname
// and restores it. That is the right instinct and half the mechanism. But
// restoring an offset onto a list whose FILTER just reset lands you at pixel
// 1,400 of a completely different set of rows: the memory was of the scrollbar,
// not of the view. Offset memory is only correct once the view that produced
// the offset is also remembered. The two belong together, and this module is
// the missing half.
//
// THE CONTRACT
//   recall(scope, key, fallback)   read at declaration time: `$state(recall(...))`
//   remember(scope, key, value)    write, usually from one `$effect` per route
//   forget(scope)                  drop a scope (nothing calls this yet; it is
//                                  here for sign-out, see the note below)
//
// DELIBERATELY A MODULE-LEVEL Map AND NOT sessionStorage — the same rule
// `router.svelte.js` states for `pageScroll`: a reload is a new session, and on
// a reload everyone should land on the default view. Persisting filters across
// a reload turns "let me start fresh" into "why is this page still filtered",
// which is a worse bug than the one being fixed. It also means nothing here
// ever touches disk, so no customer data leaks into storage.
//
// WHAT MUST NOT BE REMEMBERED — read this before adding a key
//   · Bulk selection (`selected = new Set()`). Coming back to a page with rows
//     still checked, then hitting a bulk action, is a destructive surprise.
//   · Any `busy` / `saving` / `dragging` flag. Those describe an in-flight
//     operation that did not survive the unmount; restoring one paints a
//     spinner that never stops or a disabled button that never re-enables.
//   · Anything derived. Remember the INPUT (`sortKey`), never the output.
//   · Anything holding a record — ids go stale, and a remembered object keeps
//     a deleted client alive in memory. Store scalars.
//
// SCOPES are plain strings, one per route, and they are the route's own name.
// Two routes must never share a scope: `q` means something different on every
// page, and a shared bag would leak Jobs' search into Clients'.

const bags = new Map();

function bagFor(scope) {
  let bag = bags.get(scope);
  if (!bag) { bag = Object.create(null); bags.set(scope, bag); }
  return bag;
}

/**
 * The remembered value for `key` in `scope`, or `fallback` on a first visit.
 *
 * `hasOwnProperty` and not a truthiness test on purpose: `''` (search cleared),
 * `0`, `false` and `null` are all legitimate remembered values. `q || ''` would
 * have quietly worked and then failed the day someone remembered a boolean.
 */
export function recall(scope, key, fallback) {
  const bag = bagFor(scope);
  return Object.prototype.hasOwnProperty.call(bag, key) ? bag[key] : fallback;
}

/**
 * Record `value` for `key` in `scope`. Called from a route's one `$effect`,
 * which means it fires on mount (writing back what it just read — a no-op) and
 * again on every change. The last write before unmount is what the next visit
 * reads.
 *
 * Guards against storing anything that is not a scalar: an object or array
 * here would either be a live proxy (mutating after the page is gone) or a
 * record snapshot that goes stale. Rejecting loudly in the console beats
 * shipping a subtly wrong restore.
 */
export function remember(scope, key, value) {
  if (value !== null && typeof value === 'object') {
    console.warn('[viewMemory] refusing to remember a non-scalar', scope, key);
    return;
  }
  bagFor(scope)[key] = value;
}

/** Convenience for the usual "one effect, several keys" shape. */
export function rememberAll(scope, entries) {
  for (const key of Object.keys(entries)) remember(scope, key, entries[key]);
}

/**
 * Drop everything remembered for a scope — or, with no scope, for every page.
 *
 * Not wired to anything yet, and that is a deliberate stopping point rather
 * than an oversight: the right caller is the sign-out path in
 * `store.svelte.js`, which another wave owns right now. Until then the risk is
 * bounded — this Map holds only filter strings and sort keys, never a record,
 * and a sign-out in this app is followed by a reload, which empties the module
 * anyway. See the hand-off note in the wave report.
 */
export function forget(scope) {
  if (scope === undefined) bags.clear();
  else bags.delete(scope);
}
