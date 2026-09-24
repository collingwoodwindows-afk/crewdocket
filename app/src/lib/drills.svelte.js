// Global drill state. Any component can open a drill by setting one of
// these ids; the DrillsHost component renders all the modals and clears
// the id when each closes.
//
// Single-active enforcement: setting any open* clears the others so two
// drills can never stack — the prior modal closes first.
//
// This module owns three invariants:
//   1. ONE drill at a time            (closeAllExcept)
//   2. A drill's record still exists  (the reconciler, below)
//   3. Back closes the sheet, not the page (the back-stop, below)
//
// ═══ REGISTRY CONTRACT — READ THIS BEFORE ADDING A DRILL ══════════════════
// A drill is not one declaration. It is SEVEN hand-maintained tables across
// two files, and there is no compiler check tying them together: miss one and
// the drill still opens, so the gap only shows up as a bug weeks later. The
// failure mode of each miss is listed so you can recognise it from a symptom.
//
// In THIS file:
//   1. `drills` state object (below)  — the slot itself.
//        Miss it: nothing works; Svelte will not add a property to $state.
//   2. `SLOTS`                        — [key, closedValue] pair.
//        Miss it: your drill never closes when another opens (two stacked
//        sheets), `anyDrillOpen()` reads false while it is up, so the
//        back-stop is never armed and hardware Back leaves the page.
//   3. an `openX()` export            — must call openDrill(), never assign
//        `drills.x` directly, or the back-stop misses the transition.
//        Miss it: callers reach in and set the slot, invariant 1 and 3 both
//        break silently.
//   4. `RESOLVERS`                    — RECORD-BACKED drills only. Its `hit`
//        must be the SAME expression the drill's own lookup uses, not a
//        looser equivalent, or the reconciler closes a sheet that was
//        rendering fine.
//        Miss it: a deleted record leaves a wedged, empty sheet; a dead deep
//        link opens a blank modal with no way out but the × .
//        Deliberately absent: cleanerKey / salesKey (keyed off a NAME, not a
//        record) and ownerOpen / reportsOpen / weekOpen / monthOpen (no
//        record at all). If your drill is one of those, skip this table and
//        say so in a comment beside it.
//
// In lib/DrillsHost.svelte:
//   5. a `loader(kind, () => import(...))` line + the `LABEL` entry it reads.
//        Miss it: no chunk, and the failure panel has no name for your drill.
//   6. the `{#if drills.x !== null}` render block, binding the slot back so
//        the drill can null its own id.
//        Miss it: opening the drill does nothing at all.
//   7. deep-linking, which is TWO lists that must agree: the `ops` table and
//        the key array inside `stripDrillParams()`.
//        Miss `ops`: `?yourdrill=7` is inert. Miss the strip list: the param
//        survives in the URL and the drill re-opens on every navigation, so
//        the user cannot get out of it.
//
// Also worth knowing: CommandPalette.svelte imports the `openX` functions by
// name to offer rows for them. A drill with no palette row is reachable only
// from whatever surface links it.
//
// To hand off to another drill call openX() directly; never close() first and
// never setTimeout — openDrill swaps the slot atomically.
// ══════════════════════════════════════════════════════════════════════════

import { store, isAdminView } from './store.svelte.js';
import { pendingWriteCount } from './firestore.js';
import { toast } from './toast.svelte.js';

export const drills = $state({
  jobId:        null,
  clientId:     null,
  invoiceId:    null,
  leadId:       null,
  quoteId:      null,
  commercialId: null, // multi-day commercial project
  cleanerKey:   null, // lowercased cleaner name, opens CleanerDrill
  salesKey:     null, // lowercased salesperson name (e.g. 'ian'), opens SalesDrill
  ownerOpen:    false, // when true, opens the OwnerDrill (admin financial cockpit)
  reportsOpen:  false, // when true, opens the ReportsDrill (owner-only)
  weekOpen:     false, // when true, opens WeekDrill — focused weekly cockpit
  weekAnchor:   0,     // week offset for WeekDrill (0 = this week, -1 = last)
  monthOpen:    false, // when true, opens MonthDrill — focused monthly cockpit
  monthAnchor:  0,     // month offset for MonthDrill
  contractorBatchId: null, // ContractorBatchDrill (Dazzle / Northern dispatches)
  campaignId:   null   // CampaignDrill (mass-SMS blast record — roster, replies, bookings)
});

// Every field that holds a drill's open state, paired with the value that
// means "closed". One list, so a new drill can't be added to `drills` and
// quietly miss out on single-active enforcement, the open check, or teardown.
const SLOTS = [
  ['jobId', null], ['clientId', null], ['invoiceId', null], ['leadId', null],
  ['quoteId', null], ['commercialId', null], ['cleanerKey', null], ['salesKey', null],
  ['ownerOpen', false], ['reportsOpen', false], ['weekOpen', false], ['monthOpen', false],
  ['contractorBatchId', null], ['campaignId', null]
];

function closeAllExcept(keepKey) {
  for (const [key, empty] of SLOTS) {
    if (key !== keepKey) drills[key] = empty;
  }
}

/** Is any drill currently open? Reads every slot, so it tracks in an effect. */
export function anyDrillOpen() {
  for (const [key, empty] of SLOTS) {
    if (drills[key] !== empty) return true;
  }
  return false;
}

function openSlotKey() {
  for (const [key, empty] of SLOTS) {
    if (drills[key] !== empty) return key;
  }
  return null;
}

// ─── "You were just here" ─────────────────────────────────────────────
// Every list route already marks the row whose drill is OPEN (`.is-open`,
// read off `drills` — see the import comment at the top of each route). The
// moment the sheet closes that mark vanishes, and the list goes back to being
// three hundred identical rows with no sign of the one you were working on.
//
// This is the other half of the lists-remember-your-place problem: the router
// restores the scroll offset and lib/viewMemory.js restores the filters, but
// neither of those puts your EYE back on the record. So the last-opened id per
// slot survives the close, and the lists paint it as a quiet marker.
//
// Same shape as `drills` — one key per slot, written in the one place every
// open funnels through, so a new drill cannot forget to participate. It is
// NOT cleared on close (that is the entire point) and it holds an id, never a
// record: a deleted client leaves an id that matches no row, which renders as
// nothing at all.
export const lastOpened = $state({
  jobId:        null,
  clientId:     null,
  invoiceId:    null,
  leadId:       null,
  quoteId:      null,
  commercialId: null,
  cleanerKey:   null,
  salesKey:     null,
  contractorBatchId: null,
  campaignId:   null
});

// ─── Open ─────────────────────────────────────────────────────────────
// All opens funnel through here so the back-stop is armed exactly once per
// "no sheet → sheet" transition, no matter which of the fourteen entry
// points the user came through.
function openDrill(key, value) {
  startWatchers();
  const wasOpen = anyDrillOpen();
  closeAllExcept(key);
  drills[key] = value;
  // Record-backed slots only. The boolean sheets (owner/reports/week/month)
  // have no row in any list to mark, so they are absent from `lastOpened`
  // and this guard keeps them out rather than storing `true` under a key
  // nothing reads.
  if (key in lastOpened) lastOpened[key] = value;
  // Announced for the search palette's "Recent" list, which used to know
  // only what was picked from the palette itself. What you open from a
  // row, a rail or a notification is what you were working on.
  try { window.dispatchEvent(new CustomEvent('drill:opened', { detail: { key, value } })); } catch (_) {}
  watchResolved = false;
  if (watchTimer != null) { clearTimeout(watchTimer); watchTimer = null; }
  if (!wasOpen) armBackStop();
}

export function openJob(id)        { openDrill('jobId', id); }
export function openClient(id)     { openDrill('clientId', Number(id)); }
export function openInvoice(id)    { openDrill('invoiceId', id); }
export function openLead(id)       { openDrill('leadId', id); }
export function openQuote(id)      { openDrill('quoteId', id); }
export function openCommercial(id) { openDrill('commercialId', id); }
export function openCleaner(key)   { openDrill('cleanerKey', key); }
export function openSales(key)     { openDrill('salesKey', key); }
// ─── Owner-money drills ───────────────────────────────────────────────
// The two owner-money sheets are the drill equivalents of /admin, and the
// ROUTE has always bounced a non-admin on mount. The drills did not: they
// open from `?owner=1` / `?reports=1`, DrillsHost fires those for whoever is
// holding the link, and neither sheet checks a role of its own — so a
// cleaner following a stale URL landed in the profit cockpit.
//
// The gate belongs here rather than in either sheet: every entry point (the
// deep link, the Crew page buttons, anything added later) funnels through
// these two functions, so one check covers all of them and can't be missed
// by the next caller.
//
// This is a CHROME gate, not a security boundary — the app reads one
// `cwc/data` doc, so the underlying numbers are already in every signed-in
// client's memory. Firestore rules remain the real boundary. What this fixes
// is the app showing someone a cockpit that isn't theirs.
function openOwnerMoney(key) {
  if (!isAdminView()) {
    toast.warn('That page is the owner’s.', { key: 'drill-denied', duration: 4000 });
    return;
  }
  openDrill(key, true);
}
export function openOwner()        { openOwnerMoney('ownerOpen'); }
export function openReports()      { openOwnerMoney('reportsOpen'); }
export function openWeek(offset = 0)  { drills.weekAnchor  = offset; openDrill('weekOpen', true); }
export function openMonth(offset = 0) { drills.monthAnchor = offset; openDrill('monthOpen', true); }
export function openContractorBatch(id) { openDrill('contractorBatchId', id); }
export function openCampaign(id)   { openDrill('campaignId', id); }

/**
 * Close every drill. The router calls this on page navigation so a drill
 * opened on one page never floats over the next.
 *
 * Navigation does NOT rewind the back-stop entry: by the time we get here the
 * browser has already pushed the new page on top of it, and popping would undo
 * the navigation the user just asked for. The stale entry sits harmlessly
 * behind them, pointing at the page they left.
 */
export function closeAllDrills() {
  backStopArmed = false;
  closeAllExcept(null);
  clearWatch();
}

/** Back was pressed and it belonged to the sheet, not the page. */
export function closeDrillsFromBack() {
  backStopArmed = false;   // the Back press itself consumed the entry
  backConsumedAt = Date.now();
  closeAllExcept(null);
  clearWatch();
}

// ─── The second-owner handshake ───────────────────────────────────────
// There IS a second popstate owner: Comms parks its own synthetic entry on a
// phone when a conversation opens (routes/Comms.svelte), and its listener is
// registered in onMount while the router registers at module load — so the
// router's handler, and therefore closeDrillsFromBack(), always runs FIRST on
// the same press. Reading `backStopEngaged()` from Comms is useless by then:
// this module has already cleared the flag, so Comms sees an idle drill stack
// and pops itself too, closing the drill AND the conversation on one press.
//
// A TIMESTAMP, not a flag cleared on a microtask: a microtask checkpoint runs
// between two popstate listeners, so a flag scheduled that way is gone before
// the second owner ever reads it. 300ms is far longer than the gap between
// two listeners on one event and far shorter than any two deliberate presses.
//
// Contract for the second owner: call this FIRST in its own popstate handler
// and return when it is true.
let backConsumedAt = 0;
export function drillConsumedBack() {
  return Date.now() - backConsumedAt < 300;
}

// ─── Back-stop ────────────────────────────────────────────────────────
// A drill is a full-screen sheet on a phone. The hardware Back button used to
// leave the page out from under it — the drill was closed on the way out (the
// router sees the page change), but the user asked to dismiss a sheet and lost
// their whole page instead. So opening the first drill pushes one synthetic
// history entry; Back pops that entry and the router hands the press to us.
//
// Exactly one entry exists at a time. It is normally balanced: popped by the
// Back press that consumed it, or rewound by `history.back()` when the sheet
// is dismissed some other way (the X, Escape, a tap on the scrim, the
// reconciler below). The one case we do NOT rewind is when somebody else's
// entry is standing on top of ours — see releaseBackStop(). Rewinding blind
// there would pop THEIR entry, which is worse than the one extra press a
// left-behind entry costs.
let backStopArmed = false;
let selfPopPending = false;
let selfPopTimer = null;

function armBackStop() {
  if (backStopArmed || typeof history === 'undefined') return;
  try {
    // The current entry may be the overlay kernel's own sheet marker — a
    // drill opened from INSIDE a sheet (an ActionMenu row, a picker). Spread
    // that marker onto our entry and the kernel's onSheetPop would read the
    // drill's stop as its own live entry and stand down on the very press
    // that belongs to it. The stop carries cwcDrillStop and nothing of
    // anyone else's.
    const { cwcSheet, ...rest } = history.state || {};
    history.pushState({ ...rest, cwcDrillStop: true }, '', location.href);
    backStopArmed = true;
  } catch {
    // Some embedded webviews refuse pushState. Back keeps its old behaviour;
    // nothing else about the drill changes.
    backStopArmed = false;
  }
}

function releaseBackStop() {
  if (!backStopArmed || typeof history === 'undefined') return;
  backStopArmed = false;
  // Rewind only an entry that is still OURS. The overlay kernel stacks its
  // own cwcSheet entry above this stop, and teardown order is not ours to
  // choose: a drill closed while a sheet above it is still unwinding would,
  // if we popped blind, eat the KERNEL's entry — firing its onBack on a
  // sheet that is already closing and leaving our own stop behind anyway.
  // So when the top entry is not ours we leave ours where it is: it carries
  // the same URL as the page under it, so a later Back lands on that page —
  // one extra press, never a dead one. The same rule the kernel takes in
  // Modal.svelte releaseBackEntry().
  let mine = false;
  try { const st = history.state; mine = !!(st && st.cwcDrillStop); } catch { mine = false; }
  if (!mine) return;
  markSelfPop();
  try {
    history.back();
  } catch {
    selfPopPending = false;
  }
}

// `history.back()` fires a popstate the router must ignore — the URL is
// unchanged and the drill is already closed. The timeout is the safety net: if
// the pop never arrives, the flag clears itself rather than swallowing the
// user's next real Back press.
function markSelfPop() {
  selfPopPending = true;
  clearTimeout(selfPopTimer);
  selfPopTimer = setTimeout(() => { selfPopPending = false; }, 600);
}

/** Router hook: true if this popstate was our own rewind and must be ignored. */
export function consumeDrillSelfPop() {
  if (!selfPopPending) return false;
  selfPopPending = false;
  clearTimeout(selfPopTimer);
  return true;
}

/** Router hook: true if a Back press on this page should close the sheet. */
export function backStopEngaged() {
  return backStopArmed && anyDrillOpen();
}

// ─── Record reconciler ────────────────────────────────────────────────
// A drill holds an id, not a record. Nothing kept the two honest, so three
// things all landed on the same blank sheet — every drill renders `{#if
// record}` with no else branch, so a missing record is a modal with a header,
// a scrim, and nothing inside it:
//
//   • the record is deleted by someone else while the drill is open
//   • a deep link (?job=42) names a record that no longer exists
//   • a stale search result or a notification points at a deleted row
//
// The id also outlives the sheet: with the drill wedged open on nothing, the
// close button is the only way out, and on a deep link the user never asked
// for the sheet in the first place.
//
// The match rules below MIRROR each drill's own lookup exactly. If one drifts,
// this closes a drill that was rendering perfectly well — so they are written
// as the same expression the drill uses, not a looser equivalent.
const RESOLVERS = {
  jobId:             { label: 'job',       list: () => store.jobs,              hit: (r, id) => r.id === id },
  clientId:          { label: 'client',    list: () => store.clients,           hit: (r, id) => r.id === Number(id) },
  invoiceId:         { label: 'invoice',   list: () => store.invoices,          hit: (r, id) => r.id === id },
  leadId:            { label: 'lead',      list: () => store.leads,             hit: (r, id) => r.id === id },
  quoteId:           { label: 'quote',     list: () => store.quotes,            hit: (r, id) => r.id === id },
  commercialId:      { label: 'project',   list: () => store.commercialJobs,    hit: (r, id) => r.id === id },
  contractorBatchId: { label: 'batch',     list: () => store.contractorBatches, hit: (r, id) => r.id === id },
  campaignId:        { label: 'campaign',  list: () => store.campaigns,         hit: (r, id) => r.id === id }
};
// cleanerKey / salesKey are deliberately absent: they key off a NAME, not a
// record, and a crew member with no jobs yet renders a legitimately empty
// page rather than a broken one. ownerOpen / reportsOpen / weekOpen /
// monthOpen have no record at all.

// A record must be missing continuously for this long before the sheet gives
// up. Deleting a record and re-rendering are not simultaneous, a snapshot can
// arrive mid-write without a row that is still on its way to the server, and
// the cwc/quotes doc loads on its own schedule. One beat of patience costs
// nothing and removes every one of those false positives.
const MISSING_GRACE_MS = 1200;

let watchResolved = false;  // did we ever actually find this drill's record?
let watchTimer = null;

function clearWatch() {
  watchResolved = false;
  if (watchTimer != null) { clearTimeout(watchTimer); watchTimer = null; }
}

function findRecord(key, id) {
  const r = RESOLVERS[key];
  if (!r) return undefined;
  const list = r.list();
  if (!Array.isArray(list)) return undefined;
  return list.find((row) => row && r.hit(row, id));
}

// An id missing from a collection only means the record is gone if we have
// reason to believe the collection is real. Two independent reasons qualify:
// the collection currently holds something, or this drill had the record in
// hand at some point and it has since left. An array that is empty and never
// resolved proves nothing — cwc/quotes loads on its own schedule, and closing
// a deep-linked quote against an undelivered array would break the exact case
// this reconciler exists to fix.
function collectionIsTrustworthy(key) {
  const list = RESOLVERS[key].list();
  return (Array.isArray(list) && list.length > 0) || watchResolved;
}

// Runs off a timer, outside any tracking scope, so it reads the freshest state
// without turning every collection into a dependency of the effect.
function confirmMissing() {
  watchTimer = null;
  const key = watchKeySignal();
  if (!key) return;
  // Still settling. A write in flight means the store is showing an optimistic
  // shadow, and a server snapshot arriving mid-write can legitimately be
  // missing a record that is still on its way up. Ask again shortly.
  if (store.loadState !== 'ready' || pendingWriteCount() > 0) {
    watchTimer = setTimeout(confirmMissing, MISSING_GRACE_MS);
    return;
  }
  const id = drills[key];
  if (findRecord(key, id) !== undefined) return;  // it came back
  if (!collectionIsTrustworthy(key)) return;      // can't tell "gone" from "not loaded"

  const label = RESOLVERS[key].label;
  const wasResolved = watchResolved;
  // Clear the slots directly and let the open→closed watcher rewind the
  // back-stop, exactly as it would for a tap on the X.
  closeAllExcept(null);
  // Two different events, and the difference is the whole point: one is news
  // about a record you were reading, the other is a link that was already dead
  // when you tapped it.
  if (wasResolved) {
    toast.info(`This ${label} was deleted, so it closed.`, { key: 'drill-gone:' + key, duration: 5000 });
  } else {
    toast.warn(`That ${label} no longer exists.`, { key: 'drill-gone:' + key, duration: 5000 });
  }
}

// ─── Watchers ─────────────────────────────────────────────────────────
// Armed on the first drill open rather than at import: until someone opens a
// sheet there is nothing to reconcile, and a root effect created during module
// evaluation would run before the app has mounted.
let rootStarted = false;

function startWatchers() {
  if (rootStarted || typeof window === 'undefined') return;
  rootStarted = true;
  // Deferred and caught. This is a safety net, not a feature the app rests on:
  // it is armed from inside an open handler that may itself be running during
  // an effect flush, and nothing about tapping a row should be able to fail
  // because the reconciler couldn't start.
  queueMicrotask(() => {
    try { installWatchers(); }
    catch (e) {
      rootStarted = false;
      console.warn('[drills] reconciler could not start', e);
    }
  });
}

function installWatchers() {
  $effect.root(() => {
    // Record presence. Re-runs whenever the watched collection changes.
    $effect(() => {
      const key = watchKeySignal();
      if (!key) return;
      const id = drills[key];
      const found = findRecord(key, id);
      if (found !== undefined) {
        watchResolved = true;
        if (watchTimer != null) { clearTimeout(watchTimer); watchTimer = null; }
        return;
      }
      if (watchTimer == null) watchTimer = setTimeout(confirmMissing, MISSING_GRACE_MS);
    });

    // Back-stop balance. Any close we didn't route through closeAllDrills or
    // closeDrillsFromBack — the X, Escape, the scrim, a drill nulling its own
    // id — still has to rewind the synthetic history entry.
    let lastOpen = false;
    $effect(() => {
      const open = anyDrillOpen();
      if (open === lastOpen) return;
      lastOpen = open;
      if (!open) { clearWatch(); releaseBackStop(); }
    });
  });
}

// The watched slot as a TRACKED read, so the effect above re-runs when the
// open drill changes and not merely when its collection does.
function watchKeySignal() {
  const key = openSlotKey();
  return key && RESOLVERS[key] ? key : null;
}
