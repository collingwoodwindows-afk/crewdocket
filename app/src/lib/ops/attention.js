/**
 * THE CONTROL PLANE — attention().
 *
 * CROSS-SCOPE CONTRACT #3 (docs/control-plane.md §7): `attention(tenant) →
 * {score, top}`. CP-3 (this console) defines it; CP-6 (alerts + digest)
 * consumes it. It lives in lib/ and not in a route for exactly that reason —
 * "one definition of 'who needs me,' used by both the sort and the alerts, or
 * they will disagree and Sam will believe the wrong one."
 *
 * ── WHAT THIS FUNCTION IS FOR ─────────────────────────────────────────────
 * docs/crewdocket-readiness.md §5.3 said sort the fleet by `docBytes`
 * descending. docs/control-plane.md §3.1 refines that: the ceiling is one of
 * at least eight ways a tenant breaks, so the sort is a score over all of
 * them — AND THE ROW RENDERS THE TOP CONTRIBUTING SIGNAL IN WORDS. That last
 * clause is not a nicety. An unexplained ranking is one Sam stops trusting
 * the first time it puts a healthy tenant on top, and a ranking he does not
 * trust is a list he reads top-to-bottom, which is the list he had before.
 *
 * So every signal below returns a `phrase` written the way he would say it
 * out loud, and the score is the max of the signals rather than a sum: a
 * tenant at the document ceiling is not "more urgent" because they are also
 * three days past due. The worst thing wrong is the thing that needs him.
 *
 * ── THE ABSENCE RULE ──────────────────────────────────────────────────────
 * A tenant that has stopped reporting is scored 100 and flagged `stale`, and
 * `compareAttention` sorts every stale tenant above every reporting one
 * regardless of score. This is the classic monitoring bug written the right
 * way round: MISSING DATA IS THE LOUDEST SIGNAL, NOT THE QUIETEST. A console
 * that renders a dark tenant as "ok" because none of its numbers are alarming
 * is worse than no console, because it is actively reassuring.
 *
 * ── ENVELOPE GAPS, NAMED RATHER THAN PAPERED OVER ─────────────────────────
 * Two signals in §3.1 need a field `TenantReport@1` does not carry. Both are
 * implemented against the field they SHOULD have, fall back to a cruder
 * reading, and set `approx: true` so a screen can say so:
 *   · silence   — wants hours since the last *owner* write. The envelope has
 *                 `lastWriteAt` + `lastWriteByRole`, which only answers it
 *                 when the most recent write happened to be the owner's.
 *                 Asks for `health.lastOwnerWriteAt`.
 *   · money     — wants AR-over-45 as a share of TRAILING REVENUE. The
 *                 envelope has no revenue field at all. Asks for
 *                 `health.revenue90dCents`; falls back to a dollar ladder.
 * Neither is invented here, because a score that quietly makes up its own
 * denominator is the same failure as a formatter that renders null as zero.
 */

import { hoursSince, daysSince, moneyShort, count, hours as fmtHours, share } from './format.js';

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * THE DUPLICATE, RESOLVED 2026-08-03 — READ THIS BEFORE ADDING A SECOND ONE
 * ═══════════════════════════════════════════════════════════════════════════
 * `docs/WIRING.md` §6 named TWO independent console data layers that never
 * imported each other and both answered "is this tenant healthy":
 * `v2/src/lib/tenantRegistry.svelte.js` (`staleness`, `darkSignal`, `figure`,
 * `normalizeTenantRecord`, `consoleLinks`) and `v2/src/lib/ops/`
 * (`attention.js`'s own `STALE_HOURS`, `registry.svelte.js`'s own
 * `consoleLinks`).
 *
 * TWO SOURCES OF TRUTH FOR "IS THIS TENANT HEALTHY" IS HOW A CONSOLE TELLS
 * SAM A DARK TENANT IS FINE. It was never a style problem.
 *
 * ── THE RESOLUTION: `tenantRegistry.svelte.js` WINS, AND lib/ops READS IT ──
 * One direction of flow instead of two opinions. This file no longer declares
 * a threshold, a ladder or a staleness function; it imports them, re-exports
 * them for the screens, and spends its own lines on the thing only it does —
 * turning a record into a SCORE and a PHRASE.
 *
 * Three reasons that direction and not the other, in the order they decide it:
 *
 *   1. THE PIN CAN NEVER IMPORT ANYTHING. `v2/scripts/tenantRegistry.test.mjs`
 *      asserts `!/^\s*import\s/m` against that file, because it must stay
 *      copyable into `control/` with no tenant bundle behind it. A module that
 *      can only ever be a leaf can only ever be the source, never the reader.
 *      `attention()` needs `format.js`; it could not live there if it tried.
 *   2. IT IS THE HALF THAT IS ALREADY PROVEN. Its 83 assertions read
 *      `functions/controlPlane.js` and it, pin `CONTRACT_VERSION`,
 *      `REPORT_CADENCE_MS`, `STALE_THRESHOLDS`, `TENANT_ID_RE` and the whole
 *      field list, and run BOTH staleness implementations over one table
 *      asserting they agree state for state and label for label. Duplicating
 *      that here would have created a third copy with no guard on it.
 *   3. THE BUILD NOW ALLOWS EXACTLY THIS IMPORT AND NOTHING ELSE.
 *      `v2/vite.config.js`'s `opsBoundary` fails the ops build on anything
 *      resolving into `v2/src` outside `lib/ops/`, `routes/ops/`, `ops-main.js`
 *      — and `lib/tenantRegistry.svelte.js`, one named exception admitted for
 *      this purpose. It has zero imports, so admitting it admits nothing else.
 *
 * ── WHAT EACH FILE ANSWERS NOW ────────────────────────────────────────────
 *   tenantRegistry.svelte.js  the contract, the ladder, normalisation, trust
 *   attention.js (here)       score, phrase, verdict, sort, fleet roll-up
 *   registry.svelte.js        the live feed, the state, the deep links
 *
 * If you find yourself writing a threshold in either of the last two, it
 * belongs in the first. `contract.test.mjs` in this directory asserts that
 * mechanically — it fails if `lib/ops` grows a ladder of its own:
 *
 *     node v2/src/lib/ops/contract.test.mjs
 *     node v2/scripts/tenantRegistry.test.mjs
 */
export {
  /** THE LADDER, and the only one on the client. Pinned byte-for-byte against
   *  `functions/controlPlane.js` by both suites above. */
  STALE_THRESHOLDS,
  /**
   * THE ABSENCE RULE, IN ONE FUNCTION — fresh / late / stale / dark / never.
   *
   * Computed from the console's own clock on EVERY render, never read off the
   * record. A staleness state stored at write time is only correct at write
   * time, and a tenant that goes dark stops writing — so a stored state
   * freezes at "fresh" exactly when it needed to change. That is the entire
   * bug this console is built around.
   *
   * `never` is its own state and not a very old report. A tenant provisioned
   * an hour ago whose emitter was never deployed and a tenant whose app died
   * three days ago are different problems with different fixes, and collapsing
   * them costs an operator the first ten minutes of every such call.
   * Northshore is in the first state right now.
   */
  staleness as stalenessOf,
  /**
   * THE ACCESSOR EVERY SCREEN USES TO READ A NUMBER. There is no supported way
   * to pull a health or usage figure off a record except through this, because
   * there is no supported way to render one without its trust state.
   *
   *   figureOf(t, 'health.docPct')
   *     → { value: 74,   trusted: true,  state: 'fresh', reason: null }
   *     → { value: 74,   trusted: false, state: 'dark',  reason: 'no report · 3d' }
   *     → { value: null, trusted: false, state: 'never', reason: 'no report yet' }
   *
   * Renderer's contract: `value === null` → an em dash, NEVER a `0`.
   * `trusted === false` → muted, with `reason` beside it, or not shown at all.
   * `unmeasured === true` → the blank means nobody counted, not "none". Never
   * a bare figure.
   */
  figure as figureOf,
  darkSignal
} from '../tenantRegistry.svelte.js';

import { STALE_THRESHOLDS as LADDER, staleness } from '../tenantRegistry.svelte.js';

/** A tenant that has not reported in this many hours is dark. §3.1. DERIVED
 *  from the ladder rather than declared beside it, so the two cannot part —
 *  this constant is what the old second opinion was made of. */
export const STALE_HOURS = LADDER.stale / 3600000;

/** Hours before "quiet" starts scoring — a business is allowed a weekend. */
const SILENCE_FLOOR_H = 48;

const clamp = (n) => Math.max(0, Math.min(100, n));
const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null);

/**
 * @param {object} t      a registry tenant record (§2.2 shape, health/usage denormalized on)
 * @param {number} now    ms — passed in so the whole fleet scores against ONE clock
 * @returns {{score:number, stale:boolean, verdict:string, top:object|null, signals:object[]}}
 */
export function attention(t, now = Date.now()) {
  const signals = [];
  const h = t?.health || {};
  const u = t?.usage || {};
  const e = t?.errors || {};
  const f = t?.flags || {};
  const b = t?.billing || {};
  const p = t?.provisioning || {};

  // ── dark ────────────────────────────────────────────────────────────────
  // Always first, always 100. The one signal computed from the ABSENCE of a
  // report rather than its contents — and it reads `stalenessOf()` rather than
  // re-deriving a threshold, so the sort, the row label and (when it lands)
  // CP-6's alerting cannot disagree about what dark means.
  const age = staleness(t, now);
  const stale = age.sortsFirst;              // 'never' or 'dark'
  if (stale) {
    signals.push({
      signal: 'dark',
      score: 100,
      tone: 'negative',
      phrase: age.state === 'never' ? 'never reported' : age.label,
      detail: age.state === 'never'
        ? 'this tenant has never sent a report — the emitter may not be deployed'
        : 'every number below is from the last report and may no longer be true'
    });
  } else if (age.state === 'stale') {
    // Between 6h and 24h the row is not dark, but its figures are already
    // untrusted (`stalenessOf().trusted === false`). Scoring it 40 is what
    // keeps a quietly-drifting tenant above a healthy one in the sort without
    // claiming an outage that has not happened.
    signals.push({
      signal: 'quiet',
      score: 40,
      tone: 'warning',
      phrase: age.label,
      detail: 'the last report is over six hours old — the figures below are not current'
    });
  }

  // ── unmetered ───────────────────────────────────────────────────────────
  // THE ZERO THAT MEANS "WE DID NOT MEASURE". `usage.meterCoverage` is the
  // share of the usage block that arrived as a real number; below 100 the
  // blanks on this tenant's screen are not evidence of an idle business, and
  // no cost or margin computed from them is a fact. A business finding out its
  // margin is negative a year late is what this signal exists to prevent, so
  // it scores — quietly, because it is a defect in the instrument rather than
  // in the tenant.
  const cover = num(u.meterCoverage);
  if (cover !== null && cover < 100) {
    signals.push({
      signal: 'unmetered',
      score: cover <= 50 ? 30 : 15,
      tone: 'muted',
      phrase: `meter ${Math.round(cover)}%`,
      detail: 'part of what this tenant costs is not being counted — the blanks in usage ' +
        'are unmeasured, not zero, and no total here is a total'
    });
  }

  // ── ceiling ─────────────────────────────────────────────────────────────
  // The 1 MiB Firestore document limit. When it lands, EVERY write in the
  // tenant's app fails at once — it is the only signal here that ends the
  // business the same afternoon.
  const docPct = num(h.docPct);
  if (docPct !== null) {
    const wkRate = num(h.docBytesPerWeek);
    const remaining = num(h.docBytes) !== null ? 1048576 - h.docBytes : null;
    const wksLeft = wkRate && wkRate > 0 && remaining !== null ? remaining / wkRate : null;
    signals.push({
      signal: 'ceiling',
      score: clamp(docPct),
      tone: docPct >= 90 ? 'negative' : docPct >= 75 ? 'warning' : 'muted',
      phrase: wksLeft !== null && wksLeft < 26
        ? `document ${Math.round(docPct)}% · full in ~${Math.max(1, Math.round(wksLeft))} wks`
        : `document ${Math.round(docPct)}%`,
      detail: 'the 1 MiB document ceiling — at 100% every write in their app fails'
    });
  }

  // ── conversation decay ──────────────────────────────────────────────────
  // docs/crewdocket-doctrine.md §5's PRIMARY metric. Because of the covenant
  // every outbound message is a human press, so each one is evidence of a
  // human choosing this tool over the phone in his pocket. When it drops the
  // work has moved back to the personal phone, and churn follows in 4-8
  // weeks. MAU would not catch this; nothing else here would either.
  const w7 = num(h.convosAnswered7d);
  const w28 = num(h.convosAnswered28d);
  const mean = w28 !== null ? w28 / 4 : null;
  if (w7 !== null && mean !== null && mean >= 3) {
    const drop = share(mean - w7, mean);
    if (drop !== null && drop > 0) {
      signals.push({
        signal: 'decay',
        score: clamp(drop * 1.2),
        tone: drop >= 50 ? 'negative' : 'warning',
        phrase: `conversations ${Math.round(mean)} → ${w7} /wk`,
        detail: 'answered inside CrewDocket per week, against the 4-week mean'
      });
    }
  }

  // ── covenant stall ──────────────────────────────────────────────────────
  // The doctrine's COUNTER-metric: the human-in-the-loop has become the
  // bottleneck. This is the specific way this product fails its own thesis,
  // and it is the churn cause Sam would otherwise never see.
  const staged = num(h.stagedSendOldestHours);
  if (staged !== null && staged > 4) {
    signals.push({
      signal: 'stall',
      score: clamp(staged / 2),
      tone: staged >= 48 ? 'negative' : 'warning',
      phrase: `staged send waiting ${fmtHours(staged)}`,
      detail: 'a message is queued behind a human press that has not happened'
    });
  }

  // ── owner silence ───────────────────────────────────────────────────────
  // Crew-only usage means the owner has left the tool. The person who signed
  // is the person who cancels.
  const ownerAt = h.lastOwnerWriteAt
    ?? (h.lastWriteByRole === 'owner' ? h.lastWriteAt : null);
  const ownerQuietH = hoursSince(ownerAt, now);
  if (ownerQuietH !== null && ownerQuietH > SILENCE_FLOOR_H) {
    signals.push({
      signal: 'silence',
      score: clamp(ownerQuietH / 3),
      tone: ownerQuietH > 24 * 14 ? 'negative' : 'warning',
      phrase: `owner quiet ${fmtHours(ownerQuietH)}`,
      approx: !h.lastOwnerWriteAt,
      detail: h.lastOwnerWriteAt
        ? 'time since the owner themselves last wrote anything'
        : 'approximate — the envelope carries no lastOwnerWriteAt, so this is '
          + 'only exact when the most recent write was the owner’s'
    });
  }

  // ── money ───────────────────────────────────────────────────────────────
  // Their business hurting is how they cancel software. Note this is a fact
  // about the TENANT'S receivables, not about what they owe Sam — that is
  // `billing` below, and conflating the two would have the console chasing a
  // customer whose only problem is that their own customers are slow.
  const arOld = num(h.arOver45Cents);
  if (arOld !== null && arOld > 0) {
    const rev = num(h.revenue90dCents);
    const sh = rev ? share(arOld, rev / 3) : null;   // vs a monthly revenue run-rate
    signals.push({
      signal: 'money',
      score: sh !== null
        ? clamp(sh * 1.5)
        : clamp(arOld >= 100000 ? 45 : arOld >= 50000 ? 30 : arOld >= 20000 ? 18 : 8),
      tone: 'warning',
      phrase: `AR over 45d ${moneyShort(arOld)}`,
      approx: sh === null,
      detail: sh === null
        ? 'approximate — scored on the amount alone; the envelope carries no '
          + 'revenue figure to take a share of'
        : 'aged receivable as a share of their monthly revenue run-rate'
    });
  }

  // ── onboarding stall ────────────────────────────────────────────────────
  // The doctrine's SECONDARY metric: the first invoice is setup, the second
  // is a habit replacing whatever came before. Target is inside 14 days.
  const ageD = daysSince(t?.identity?.createdAt, now);
  if (ageD !== null && ageD > 14 && !h.secondPaidInvoiceAt) {
    signals.push({
      signal: 'onboarding',
      score: clamp((ageD - 14) * 5),
      tone: ageD > 45 ? 'negative' : 'warning',
      phrase: `no 2nd paid invoice · day ${Math.round(ageD)}`,
      detail: 'target is inside 14 days — the second invoice is the habit forming'
    });
  }

  // ── blocked ─────────────────────────────────────────────────────────────
  // A2P not approved means carriers are filtering their sends. The tenant
  // does not see an error; they see a product that does not work, and they
  // will not necessarily tell you.
  const a2p = f.a2pState;
  if (a2p && a2p !== 'approved') {
    const waitD = ageD;
    if (a2p === 'rejected' || (waitD !== null && waitD > 10)) {
      signals.push({
        signal: 'blocked',
        score: a2p === 'rejected' ? 75 : 60,
        tone: 'negative',
        phrase: a2p === 'rejected'
          ? 'texting blocked · a2p rejected'
          : `texting blocked · a2p ${a2p} ${Math.round(waitD)}d`,
        detail: 'sends are being silently filtered — they think the product is broken'
      });
    }
  }

  // ── billing ─────────────────────────────────────────────────────────────
  const pastDueD = daysSince(b.pastDueSince, now);
  if (b.state === 'past_due' && pastDueD !== null) {
    signals.push({
      signal: 'billing',
      score: clamp(pastDueD * 10),
      tone: pastDueD > 14 ? 'negative' : 'warning',
      phrase: `past due ${Math.round(pastDueD)}d`,
      detail: 'read and export stay open regardless — suspension gates writes only'
    });
  }

  // ── errors ──────────────────────────────────────────────────────────────
  // A wipe-guard trip is the highest-signal event in the system: something
  // tried to delete a live array. It outranks nearly everything.
  const trips = num(e.wipeGuardTrips7d);
  if (trips !== null && trips > 0) {
    signals.push({
      signal: 'wipeguard',
      score: 90,
      tone: 'negative',
      phrase: trips === 1 ? 'wipe guard tripped' : `wipe guard tripped ×${trips}`,
      detail: 'a write tried to drop a live array and was refused — read the log'
    });
  }
  const errs = num(e.count24h);
  if (errs !== null && errs > 25) {
    signals.push({
      signal: 'errors',
      score: clamp(30 + errs / 10),
      tone: 'warning',
      phrase: `errors ${count(errs)} in 24h`,
      detail: e.topCode ? `most common: ${e.topCode}` : 'above the tenant baseline'
    });
  }

  // ── setup incomplete ────────────────────────────────────────────────────
  // Not in §3.1's table, but §3.8 says `provisioning.blockedOn[]` is what the
  // fleet row shows for a tenant still in setup — and a tenant who cannot run
  // yet must not be scored on metrics that assume they are running.
  const blockedOn = Array.isArray(p.blockedOn) ? p.blockedOn.filter(Boolean) : [];
  if (blockedOn.length) {
    signals.push({
      signal: 'setup',
      score: 55,
      tone: 'warning',
      phrase: `setup blocked · ${blockedOn[0]}`,
      detail: blockedOn.length > 1
        ? `${blockedOn.length} items outstanding on the provisioning checklist`
        : 'one item outstanding on the provisioning checklist'
    });
  }

  signals.sort((a, z) => z.score - a.score);
  const score = signals.length ? signals[0].score : 0;

  return {
    score,
    stale,
    verdict: verdictOf(score, stale),
    top: signals[0] || null,
    second: signals[1] || null,
    signals,
    // The full ladder reading, carried out so a row never has to recompute it
    // against a second clock. `age.state` distinguishes `never` from `dark`,
    // which `stale` alone cannot, and a row that says "never reported" when a
    // tenant has never reported is the difference between "go fix the emitter"
    // and "go find out what happened".
    age,
    // 0–100, or null when the tenant has not reported one. Rendered wherever a
    // usage figure is rendered.
    meterCoverage: cover
  };
}

/**
 * ONE WORD. The fleet row shows a verdict, not a score, because a number
 * between 0 and 100 invites the question "what is 61?" every single time.
 *
 * 'unknown' is not a fifth severity — it is the honest answer for a tenant
 * that is dark, and it is deliberately NOT 'ok'. See the absence rule above.
 */
export function verdictOf(score, stale) {
  if (stale) return 'unknown';
  if (score >= 85) return 'critical';
  if (score >= 60) return 'risk';
  if (score >= 25) return 'watch';
  return 'ok';
}

export function verdictTone(verdict) {
  switch (verdict) {
    case 'critical': return 'negative';
    case 'risk': return 'negative';
    case 'watch': return 'warning';
    case 'ok': return 'positive';
    default: return 'muted';
  }
}

/**
 * The fleet sort. Stale first — unconditionally, above a 99-scoring healthy
 * tenant — then score descending, then name so the order is stable between
 * renders (an unstable list re-orders under the finger on a phone).
 */
export function compareAttention(a, b) {
  if (a.attn.stale !== b.attn.stale) return a.attn.stale ? -1 : 1;
  if (b.attn.score !== a.attn.score) return b.attn.score - a.attn.score;
  const an = a.identity?.businessName || a.tenantId || '';
  const bn = b.identity?.businessName || b.tenantId || '';
  return an.localeCompare(bn);
}

/**
 * Fleet-level roll-up for the header line: how many need him, how many are
 * dark, and — the number the alerting heartbeat exists to make meaningful —
 * how many actually reported. §6.3: "a monitoring system that only speaks
 * when something is wrong is indistinguishable from a broken one."
 */
export function fleetSummary(rows) {
  const total = rows.length;
  let dark = 0, critical = 0, watch = 0, ok = 0;
  for (const r of rows) {
    if (r.attn.stale) { dark++; continue; }
    if (r.attn.verdict === 'critical' || r.attn.verdict === 'risk') critical++;
    else if (r.attn.verdict === 'watch') watch++;
    else ok++;
  }
  return { total, dark, critical, watch, ok, reporting: total - dark };
}
