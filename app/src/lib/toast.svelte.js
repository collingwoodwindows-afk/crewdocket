// Toast queue — call toast(msg) from anywhere.
//
// FIELD RESILIENCE: on a phone in a driveway on rural cell signal, this is
// the ONLY channel that says "that didn't save". Four things had to change:
//
//   1. A failure has to be able to STAY. `duration: 0` never auto-dismisses
//      — a 6-second toast for a lost write is a toast you scroll past.
//   2. It has to be able to carry a Retry that actually re-runs the write
//      (see firestore.js). The action is awaited: it only dismisses if the
//      retry SUCCEEDS, so a second failure doesn't look like a success.
//   3. Duplicates have to collapse. firestore.js reports a write failure in
//      human copy and re-throws; the call site then usually toasts its own
//      `'Failed: ' + e.message` on top of it. Both are honest, one is enough.
//      Substring-equivalent messages of the same tone fold into one toast
//      with a count — which also stops a bulk action from stacking five
//      identical failures over the whole screen at 375px.
//   4. A BURST of *different* failures has to collapse too, and it must
//      collapse by MERGING, never by deleting. The old overflow rule silently
//      spliced the oldest toast out to make room: five distinct failed writes
//      left four on screen and one that was never seen by anyone. Now the
//      stack folds — the survivor carries "+N more" and the full count — and
//      eviction is the last resort, only when there is nothing left to fold.

export const toasts = $state([]);

// Hard cap on rows. A stack taller than this covers the app on a phone, and
// a phone gets one row fewer: four wrapped sentences at 375px reach past the
// top of the thumb zone with the bottom nav underneath.
const MAX_DESKTOP = 4;
const MAX_NARROW = 3;
function maxVisible() {
  if (typeof window === 'undefined' || !window.matchMedia) return MAX_DESKTOP;
  return window.matchMedia('(max-width: 960px)').matches ? MAX_NARROW : MAX_DESKTOP;
}

// Burst rule: at most this many LIVE rows per fold group. The third
// simultaneous error folds instead of starting a third row.
const BURST_LIMIT = 2;
const BURST_MS = 4000; // "simultaneous" — anything older is a separate event

// Only toasts in the same FOLD GROUP ever merge. The group defaults to the
// tone, which is right for the failure traffic this queue was built for, but
// it must be overridable: an inbound customer text and a failed write are
// both `warn`, and collapsing them into "Couldn't save… +1 more" would erase
// the customer entirely. Callers whose toasts are a domain of their own pass
// `group` and stay in their own lane.
const groupOf = (t) => t.group || t.type;

// Tone severity. Used for two things: never letting a dedupe hit QUIETEN a
// row that is already on screen, and knowing which tone a fold belongs to.
const RANK = { info: 0, success: 0, warn: 1, error: 2 };
const rank = (type) => RANK[type] ?? 0;

let counter = 0;

// Pending auto-dismiss timers, keyed by toast id. Tracked (rather than
// fire-and-forget) so a collapsed duplicate can restart its host's clock and
// a manual dismiss doesn't leave a timer pointing at a recycled id.
const timers = new Map();

function clearTimer(id) {
  const h = timers.get(id);
  if (h) { clearTimeout(h); timers.delete(id); }
}

function startTimer(t) {
  clearTimer(t.id);
  if (t.duration > 0) {
    timers.set(t.id, setTimeout(() => dismiss(t.id), t.duration));
  }
}

// Normalize for duplicate detection: case, whitespace and trailing
// punctuation are noise.
function norm(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!…]+$/, '')
    .trim();
}

// How two messages relate.
//   'exact' — the same message twice = two real failures. Worth counting.
//   'echo'  — one contains the other. That's the SAME failure reported by two
//             layers: firestore.js reports "Couldn't save…" and re-throws,
//             then the call site toasts "Failed: Couldn't save…" on top. One
//             event, so it must NOT bump the count — a solitary write failure
//             showing "×2" reads as if it failed twice.
// The length floor keeps short unrelated messages ("Saved", "Sent") from
// swallowing each other.
// Matched against a toast's ALIASES, not just its current message: once a
// collapsed toast rewrites itself into a summary ("2 changes didn't save…"),
// the call-site echo of the original single-failure copy would no longer
// resemble it, and would open a second, contradictory toast beside it. The
// original wording stays on file so late echoes still land on the right one.
function matchToast(t, message) {
  const y = norm(message);
  if (!y) return null;
  let echo = null;
  for (const x of t.aliases) {
    if (!x) continue;
    if (x === y) return 'exact';
    if (x.length >= 12 && y.includes(x)) echo = 'echo';
    else if (y.length >= 12 && x.includes(y)) echo = 'echo';
  }
  return echo;
}

// Aliases are capped — a toast only ever picks up a couple of phrasings.
// The cap drops the SECOND-oldest, never the first: alias[0] is the original
// wording, and that's the one a late call-site echo (`'Failed: ' + message`)
// will resemble. Shifting it out sent those echoes to a new, contradictory
// toast beside the one they belonged to.
function addAlias(t, message) {
  const n = norm(message);
  if (!n || t.aliases.includes(n)) return;
  t.aliases.push(n);
  if (t.aliases.length > 3) t.aliases.splice(1, 1);
}

// Merge a group of toasts into their newest member.
//
// Nothing is lost: the survivor keeps the freshest wording (the one the user
// most likely hasn't read yet), inherits the whole group's event count as
// `+N more`, inherits the right to persist if ANY member was sticky, and
// inherits the loudest tone and screen-reader urgency in the group.
//
// The action goes. Same rule the countLabel path already states: one Retry
// button cannot honestly stand for N separate failed writes, because there is
// no write queue behind it. Better no button than a button that fixes one of
// four things and looks like it fixed all four.
function fold(group) {
  if (group.length < 2) return group[0] || null;
  const host = group[group.length - 1]; // newest — the one still unread
  let extra = 0;
  let count = 0;
  let sticky = false;
  let loud = false;
  let topType = host.type;

  for (const t of group) {
    count += t.count || 1;
    if (t.duration === 0) sticky = true;
    if (t.assertive) loud = true;
    // A group can span tones (an inbound "thanks" and an inbound damage
    // report). The merged row speaks at the loudest tone in it — folding
    // must never quieten something.
    if (rank(t.type) > rank(topType)) topType = t.type;
    if (t === host) continue;
    // Each folded row stands for itself plus whatever it had already folded.
    extra += 1 + (t.overflow || 0);
    for (const a of t.aliases) addAlias(host, a);
    clearTimer(t.id);
    const i = toasts.indexOf(t);
    if (i >= 0) toasts.splice(i, 1);
  }

  host.count = count;
  host.overflow = (host.overflow || 0) + extra;
  host.type = topType;
  // Escalating the tone escalates the announcement with it, or a merged row
  // could read red and still wait politely behind whatever is being spoken.
  host.assertive = loud || host.assertive || rank(topType) >= 1;
  host.summarized = true;
  host.action = null;
  host.actionLabel = null;
  if (sticky) { host.duration = 0; clearTimer(host.id); }
  else startTimer(host);
  return host;
}

// Fold the largest group on screen. Used only when we're out of room —
// folding across a longer time span than a burst is still far better than
// deleting a row nobody read.
function foldLargest() {
  const byGroup = new Map();
  for (const t of toasts) {
    const k = groupOf(t);
    const g = byGroup.get(k);
    if (g) g.push(t); else byGroup.set(k, [t]);
  }
  // Folding costs the group its Retry buttons (one button can't honestly
  // stand for N writes), so spend the cheapest group first: prefer one where
  // nothing has a way out to lose, and only then the largest.
  let best = null;
  let bestCost = Infinity;
  for (const g of byGroup.values()) {
    if (g.length < 2) continue;
    const cost = g.reduce((n, t) => n + (t.action ? 1 : 0), 0);
    if (cost < bestCost || (cost === bestCost && best && g.length > best.length)) {
      best = g; bestCost = cost;
    }
  }
  if (!best) return false;
  fold(best);
  return true;
}

// Which of two rows we'd rather lose. Anything that will time out on its own
// goes before anything sticky; within that, the quietest tone goes before the
// loudest. Ties keep the earlier index, so the oldest of equals goes first.
function cheaper(a, b) {
  const at = a.duration > 0 ? 0 : 1;
  const bt = b.duration > 0 ? 0 : 1;
  if (at !== bt) return at < bt;
  return rank(a.type) < rank(b.type);
}

// Make room for one more row. Fold first — a folded row still says it
// happened, a deleted one never existed. Only when every row on screen is in
// a group of its own does anything actually get dropped, and then it's the
// most expendable one: a "Saved" before a warning, a warning before a red
// row, and an auto-dismissing row before anything sticky.
function makeRoom() {
  const cap = maxVisible();
  let guard = 0;
  while (toasts.length >= cap && guard++ < 16) {
    if (foldLargest()) continue;
    let i = 0;
    for (let j = 1; j < toasts.length; j++) if (cheaper(toasts[j], toasts[i])) i = j;
    clearTimer(toasts[i].id);
    toasts.splice(i, 1);
  }
}

// After a push: if this group now has more than BURST_LIMIT rows that all
// landed within a few seconds of each other, that's one event storm, not N
// things worth N rows. Merge them.
function foldBurst(key) {
  const now = Date.now();
  const live = toasts.filter((t) => groupOf(t) === key && now - t.bornAt <= BURST_MS);
  if (live.length <= BURST_LIMIT) return;
  fold(live);
}

/**
 * Show a toast.
 *
 * opts:
 *   type          'info' | 'success' | 'warn' | 'error'
 *   duration      ms; 0 = persistent until dismissed or a retry succeeds
 *   icon          Icon name override (tone is stated once, by the icon)
 *   onclick       fires when the message body is tapped, then dismisses
 *   actionLabel   inline button label (e.g. 'Retry', 'Undo')
 *   action        handler for that button. May return a promise — the toast
 *                 stays open while it runs, dismisses on resolve, and STAYS
 *                 (with the button re-enabled) on reject.
 *   key           explicit dedupe key; same key replaces rather than stacks
 *   dedupe        set false to force a distinct toast
 *   group         fold lane. Under a burst, rows only merge with rows in the
 *                 same group. Defaults to the tone; pass your own when your
 *                 toasts are a domain of their own (inbound texts) and must
 *                 not be swallowed by unrelated traffic wearing the same tone.
 *   countLabel    copy used once this toast has collapsed more than one REAL
 *                 failure, with `{n}` substituted. Supplying it also declares
 *                 "one Retry can no longer stand for all of these" — the
 *                 action is dropped when it fires.
 *   assertive     screen-reader urgency; defaults on for error/warn
 */
export function toast(message, opts = {}) {
  const type = opts.type || 'info'; // info | success | error | warn
  const duration = opts.duration ?? 3500;
  const key = opts.key || null;

  if (opts.dedupe !== false) {
    let hit = null;
    let mode = null;
    if (key) {
      hit = toasts.find((t) => t.key === key) || null;
      if (hit) mode = 'exact';            // same key = same failure kind, again
    } else {
      for (const t of toasts) {
        if (t.type !== type) continue;
        const m = matchToast(t, message);
        if (m) { hit = t; mode = m; break; }
      }
    }

    if (hit) {
      // Adopt an action the incumbent doesn't have (the raw call-site toast
      // has no Retry; the firestore-level one does — keep whichever offers a
      // way out), and prefer the newer one so Retry targets the latest write.
      if (typeof opts.action === 'function') {
        hit.action = opts.action;
        hit.actionLabel = opts.actionLabel || hit.actionLabel || 'Retry';
      }

      // A dedupe hit must never QUIETEN what's already on screen. Keyed
      // toasts match on the key alone, so the second event on a key can
      // legitimately arrive louder than the first (a chatty message thread
      // whose next text is a damage report). Take the louder of the two.
      if (rank(type) > rank(hit.type)) {
        hit.type = type;
        hit.assertive = true;
        if (opts.icon) hit.icon = opts.icon;
      } else if (opts.icon && !hit.icon) {
        hit.icon = opts.icon;
      }
      // Newer summary copy wins — the caller knows more now than it did.
      if (opts.countLabel) hit.countLabel = opts.countLabel;

      if (mode === 'echo') {
        // Keep the more human of the two — the shorter one is the one
        // without a `Failed: ` / `Save failed: ` call-site prefix bolted on.
        // Never against a summary though: the trailing echo of failure #2
        // arrives AFTER the toast has become "2 changes didn't save…", and
        // letting it win would quietly walk the count back to one event.
        const nm = norm(message);
        if (!hit.summarized && nm && nm.length < norm(hit.message).length) {
          addAlias(hit, hit.message);
          hit.message = message;
        }
      } else {
        hit.count = (hit.count || 1) + 1;
        // A toast that carries a countLabel becomes a SUMMARY once it
        // collapses: one Retry button cannot honestly stand for N separate
        // failed writes (there's no write queue), so the button goes and the
        // copy states the real scope instead of implying a one-tap fix.
        if (hit.countLabel) {
          hit.message = hit.countLabel.replace('{n}', String(hit.count));
          hit.summarized = true;
          hit.action = null;
          hit.actionLabel = null;
        }
      }

      // Stickiness is contagious: if either wants to persist, persist.
      if (duration === 0 || hit.duration === 0) {
        hit.duration = 0;
        clearTimer(hit.id);
      } else {
        hit.duration = Math.max(hit.duration, duration);
        startTimer(hit);
      }
      return hit.id;
    }
  }

  makeRoom();

  const id = ++counter;
  const t = {
    id,
    key,
    message,
    // Every wording this toast has answered to (see matchToast).
    aliases: [norm(message)],
    type,
    group: opts.group || null,
    duration,
    count: 1,
    // Distinct OTHER events merged into this row by fold(). Rendered as a
    // quiet "+N more" rail — the count of things the user is not reading.
    overflow: 0,
    // Wall-clock birth, so a burst can be told apart from three unrelated
    // problems that happened to be on screen together.
    bornAt: Date.now(),
    icon: opts.icon || null,
    onclick: typeof opts.onclick === 'function' ? opts.onclick : null,
    // Optional inline action button (e.g. Undo, Retry).
    actionLabel: opts.actionLabel || null,
    action: typeof opts.action === 'function' ? opts.action : null,
    // What the button says while its action is in flight ('Undoing…');
    // Toaster falls back to 'Retrying…', the historical default.
    busyLabel: opts.busyLabel || null,
    // For an Undo row: the verb Toaster names when the restore itself fails
    // ("Couldn't put that template back — you're offline…").
    undoVerb: opts.undoVerb || null,
    countLabel: opts.countLabel || null,
    // Set once countLabel or a fold has rewritten this toast into a
    // multi-event summary — from then on its wording is authoritative.
    summarized: false,
    // Set while an async action is in flight, so the button can't be
    // double-fired and the row can say it's working.
    busy: false,
    assertive: opts.assertive ?? (type === 'error' || type === 'warn')
  };
  toasts.push(t);
  startTimer(t);
  foldBurst(groupOf(t));
  return id;
}

export function dismiss(id) {
  clearTimer(id);
  const i = toasts.findIndex((t) => t.id === id);
  if (i >= 0) toasts.splice(i, 1);
}

// Dismiss by dedupe key — lets a recovery path clear the failure it fixed.
export function dismissKey(key) {
  if (!key) return;
  for (const t of toasts.filter((x) => x.key === key)) dismiss(t.id);
}

export function dismissAll() {
  for (const t of [...toasts]) dismiss(t.id);
}

// Convenience helpers
toast.success = (msg, opts) => toast(msg, { ...opts, type: 'success' });
toast.error   = (msg, opts) => toast(msg, { ...opts, type: 'error', duration: opts?.duration ?? 6000 });
toast.warn    = (msg, opts) => toast(msg, { ...opts, type: 'warn' });
toast.info    = (msg, opts) => toast(msg, { ...opts, type: 'info' });

// A failure the user must acknowledge — never auto-dismisses. Use for
// anything where the app showed an optimistic result that did NOT persist.
toast.blocking = (msg, opts) => toast(msg, { ...opts, type: opts?.type || 'error', duration: 0 });

// ─── Undo ─────────────────────────────────────────────────────────────────
// ONE undo window for the whole app. It was five different numbers (7, 8, 9
// and 10 seconds) across six drills, and one delete rendered as a warn toast
// whose undo lived on the message body, where a thumb dismisses it by
// accident. Every destructive write now offers its way back through this one
// primitive, so the window, the tone, the label and the failure sentence are
// decided once.
//
//   toast.undo('Removed — you can put it back', restore, { undoVerb: 'put that template back' })
//
// `restore` is awaited by Toaster: the row clears only when the restore
// lands, and on a rejection it STAYS with Undo re-enabled and one sentence
// under it naming `undoVerb` ("Couldn't put that template back — you're
// offline. Try again when you have signal."). A restore that has already
// toasted its own failure sets `e.toasted = true` before rethrowing so the
// row is not explained twice.
export const UNDO_MS = 8000;
toast.undo = (msg, restore, opts = {}) => toast(msg, {
  type: 'success',
  duration: UNDO_MS,
  actionLabel: 'Undo',
  busyLabel: 'Undoing…',
  ...opts,
  action: restore,
  undoVerb: opts.undoVerb || 'put that back'
});
