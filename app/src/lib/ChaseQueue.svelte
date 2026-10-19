<script>
  // CHASE QUEUE 2.0 — one prioritized money-and-bookings work queue with a
  // PERSISTED escalation ladder.
  //
  // Four kinds of chase, mixed into a single sheet, priority top-down:
  //   1. Invoices owing    (red)     — unpaid AR past a week, LATE FIRST then $ desc
  //   2. Stalled quotes    (amber)   — sent/viewed, no decision, by $ desc
  //   3. Regulars overdue  (cobalt)  — cadence lapsed, nothing on the books
  //   4. Leads cooling     (neutral) — no touch in STALE_LEAD_DAYS+
  //
  // Chase state lives ON the record (rec.chase, written via stampChase):
  //   { touches: [{ts, by, rung}], lastChasedAt, snoozeUntil, state, deadReason }
  // Rows hide while chase.snoozeUntil > today or chase.state is dead/closed.
  // "Mark chased" appends a touch AND snoozes till tomorrow — that persisted
  // pair replaces the old session-only cleared Set: the row melts from
  // today's queue (hero shrinks) and comes back tomorrow one rung firmer if
  // still unresolved. rung = touches.length, capped at 2:
  //   rung 0 — friendly nudge (the original drafts)
  //   rung 1 — firmer; invoices re-attach the money link (share + Stripe)
  //   rung 2 — final notice, then the row sleeps a WEEK, not a night, so the
  //            top rung can't re-draft the same final notice every morning
  // Invoices are additionally pinned to rung 0 until they are genuinely past
  // their net-14 due date — see NET_TERMS_DAYS below.
  // "Text all ready (N)" sends one text PER PERSON (rows are deduped on phone,
  // highest-priority row wins) via sendSMS behind ONE explicit ConfirmInline —
  // nothing auto-fires.
  //
  // Derivation logic is deliberately identical to Dashboard.svelte's radar
  // (regularsOverdue / staleLeads / AR aging) so the two surfaces can never
  // disagree about who's overdue. Only the quote threshold differs: the
  // dashboard flags quotes going cold at 21d; a work queue chases at 7d.

  import Modal from './Modal.svelte';
  import { jobNoun } from './trades.js';
  import Icon from './Icon.svelte';
  import ActionMenu from './ActionMenu.svelte';
  import ConfirmInline from './ConfirmInline.svelte';
  import { store, canManage, stampChase, viewerName, shareIdForInvoice, markInvoiceSent } from './store.svelte.js';
  import {
    isInvoicePaid, isJobDone, isJobPaid,
    avgGapDays, isClientOverdue, activeThresholds
  } from './pay.js';
  // invoiceBalance, not invoiceDue: a card payment can land against an
  // invoice without closing it, and chasing someone for the whole figure they
  // already part-paid is the worst text this queue can send.
  import { money, moneyCents, daysSince, invoiceBalance, todayISO, quoteValue, greetName, isoOffsetDays, relativeDay } from './format.js';
  import { openInvoice, openQuote, openClient, openLead } from './drills.svelte.js';
  // ensureThreadForPhone closes the queue's oldest dead end: a draft with
  // "no thread yet for +1…" and then nothing. The thread id is deterministic,
  // the creator already exists, and this sheet simply never called it.
  // stageCompose hands the body to that thread's composer.
  import { threadForPhone, formatPhone, startThreadsSubscription, sendSMS, ensureThreadForPhone, stageCompose, inAppTexting } from './comms.svelte.js';
  // What each draft costs. This sheet calls sendSMS directly and showed the
  // operator nothing about the price of the longest bodies the product sends.
  import { smsParts, formatSegmentCost } from './sms-encoding.js';
  import { ownerFirstName, businessName } from './business.js';
  import { appOrigin, shareLink } from './env.js';
  import { toast } from './toast.svelte.js';
  import { reachOf, reachAt } from './consent.js';
  import { actionFailed, sendFailed } from './firestore.js';
  import { ensurePaymentLink } from './stripeLink.js';
  import { invoiceCardLinks } from './features.js';

  let { open = $bindable(false) } = $props();

  // Chase thresholds (days).
  const INVOICE_CHASE_DAYS = 7;   // unpaid past a week = worth a nudge
  // An empty queue says when it next fills: the soonest unpaid invoice not
  // yet a week old, and the day it turns up here. "Queue's clear" alone,
  // over two invoices due next week, read as if nothing was owed.
  const nextUp = $derived.by(() => {
    let first = null, n = 0;
    for (const inv of (store.invoices || [])) {
      if (isInvoicePaid(inv) || invoiceBalance(inv) <= 0) continue;
      const age = daysSince(inv.date);
      if (!Number.isFinite(age) || age >= INVOICE_CHASE_DAYS) continue;
      n++;
      const on = isoOffsetDays(inv.date, INVOICE_CHASE_DAYS);
      if (!first || on < first.on) first = { on, who: inv.billToName || inv.clientName || '' };
    }
    return first ? { ...first, n } : null;
  });
  // "tomorrow", "on Thursday", "on Thu, Oct 22" — mid-sentence.
  function onDay(iso) {
    const d = relativeDay(iso);
    return d === 'Today' || d === 'Tomorrow' ? d.toLowerCase() : 'on ' + d;
  }
  const QUOTE_CHASE_DAYS   = 7;   // sent/viewed with no decision for a week

  // TWO CLOCKS ON AN INVOICE, AND ONLY ONE OF THEM IS "OVERDUE".
  // Every invoice this business issues is net-14 — InvoicePublic prints
  // "Payable by <date + 14>" on the copy the customer holds, and derives its
  // delinquency stamp from `age - 14` for exactly this reason. This queue was
  // measuring from the ISSUE date and then putting that number in the
  // customer's hand: an invoice sent 20 days ago is SIX days past due, but
  // rung 1 texted them "invoice #118 is now 20 days overdue", and at the
  // 7-day chase threshold the row could claim someone was overdue a week
  // before the bill was even payable. Wrong facts, in writing, about money.
  //
  // So: `age` (issue clock) still decides when a row is worth Sam's attention,
  // and `daysLate` (due clock) is the ONLY number that reaches the customer,
  // drives the SLA dot, and unlocks escalation. Inside terms the ladder is
  // pinned to rung 0 — the friendly "still open on my end" nudge, which reads
  // correctly on an invoice that isn't late yet.
  const NET_TERMS_DAYS = 14;

  // SLA aging — dots only, no text (design law: tone as dots).
  const SLA_AMBER_DAYS = 14;
  const SLA_RED_DAYS   = 30;

  const isAdmin = $derived(canManage());
  const today   = $derived(todayISO());

  // threadForPhone reads comms.threads — make sure the subscription is live
  // when the sheet opens (idempotent; App usually starts it on login).
  $effect(() => { if (open) startThreadsSubscription(); });

  const clientById = $derived(new Map((store.clients || []).map(c => [c.id, c])));

  // MAY WE TEXT THIS PERSON, AND IF NOT, WHO SAID SO. One rule, one file:
  // lib/consent.js. This sheet, the two drills and the composer all read it,
  // so a customer can never be opted out on one screen and textable on
  // another. The books are passed in because consent.js imports no store.

  function firstName(name) {
    return greetName(name);
  }

  // ─── Chase-state helpers ────────────────────────────────────────────────
  function chaseOf(rec) {
    const c = rec?.chase;
    return (c && typeof c === 'object') ? c : {};
  }
  function touchCount(chase) {
    return Array.isArray(chase.touches) ? chase.touches.length : 0;
  }
  // Ladder rung: one per touch, tops out at the final notice.
  function rungOf(chase) {
    return Math.min(touchCount(chase), 2);
  }
  // Hidden = snoozed into the future, or terminally resolved. 'closed' is
  // stamped by markInvoicePaid; paid invoices are filtered anyway, but honor
  // it so a closed chase can never resurface on any kind.
  function chaseHidden(chase) {
    if (chase.state === 'dead' || chase.state === 'closed') return true;
    return !!(chase.snoozeUntil && chase.snoozeUntil > today);
  }
  // 1 for a row that is merely SLEEPING, 0 for one that is terminally done
  // with. "Queue's clear" is a lie if eight rows are snoozed until Friday, and
  // it is the truth if eight rows were marked dead — the empty state has to be
  // able to tell those apart.
  function snoozeWeight(chase) {
    return (chase.state === 'dead' || chase.state === 'closed') ? 0 : 1;
  }
  // Shape every row derivation returns, so downstream reads are uniform.
  const EMPTY_CALC = { rows: [], snoozed: 0, trimmed: 0 };
  function slaOf(ageDays) {
    if (!Number.isFinite(ageDays)) return null;
    if (ageDays >= SLA_RED_DAYS)   return 'red';
    if (ageDays >= SLA_AMBER_DAYS) return 'amber';
    return null;
  }
  // The dot means a different clock per kind — for an invoice it counts days
  // PAST DUE, everywhere else days of plain age. A single "Aging 30d+" tooltip
  // on both was quietly wrong on the one kind where the number is a claim
  // about somebody's account.
  const dayWord = (n) => (n === 1 ? '1 day' : n + ' days');
  function slaTitle(row) {
    const n = row.sla === 'red' ? SLA_RED_DAYS : SLA_AMBER_DAYS;
    return row.kind === 'invoice' ? `${n}+ days past due` : `Waiting ${n}+ days`;
  }
  // 'today' / 'yesterday' / short weekday inside a week / 'Jul 21' beyond.
  // The same day language for a thread timestamp, which arrives as a
  // Firestore Timestamp rather than an ISO string.
  function fmtWhenMs(ms) {
    if (!Number.isFinite(ms)) return '';
    const d = new Date(ms);
    if (isNaN(d.getTime())) return '';
    return fmtChased(d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0'));
  }

  function fmtChased(iso) {
    if (!iso) return '';
    const day = String(iso).slice(0, 10);
    const n = daysSince(day);
    if (!Number.isFinite(n) || n <= 0) return 'today';
    if (n === 1) return 'yesterday';
    const d = new Date(day + 'T12:00:00');
    return n < 7
      ? d.toLocaleDateString('en-US', { weekday: 'short' })
      : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  // Local YYYY-MM-DD, n days out — same local-date shape todayISO() emits.
  function addDaysISO(n) {
    const d = new Date();
    d.setDate(d.getDate() + n);
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }
  function nextFridayISO() {
    const d = new Date();
    const delta = ((5 - d.getDay()) + 7) % 7 || 7;  // never today; Fri → next Fri
    d.setDate(d.getDate() + delta);
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  // ─── Escalating drafts — rung 0 friendly, 1 firmer + money link, 2 final ─
  // Operator identity (the sender's name and the trading name) comes from the
  // business.js resolvers, never from a literal — a second operator's chase
  // texts sign with THEIR name. The resolvers fall back to today's compiled
  // strings, so the current business's drafts are byte-identical.
  // Invoice money link: same customer-portal token InvoiceDrill.shareUrl()
  // builds, plus the Stripe card link when the invoice carries one. The token
  // must come from shareIdForInvoice — new shares carry a random suffix, so a
  // hand-rolled 'inv_' + pad4 would text the customer a dead link.
  function invoiceLinks(inv) {
    const id = shareIdForInvoice(inv);
    // appOrigin() is location.origin unless a build sets VITE_APP_ORIGIN (the app-subdomain-split case) — a share link lives in a customer's phone for months and must not point at whatever host happened to serve the app.
    const share = id ? shareLink(id) : '';
    const parts = [];
    if (share) parts.push(share);
    if (inv.stripeUrl) parts.push(`or pay by card: ${inv.stripeUrl}`);
    return parts.join(' ');
  }
  // `daysLate` is days past the NET-14 due date, never days since issue.
  // Rungs 1 and 2 are only ever reachable when daysLate >= 1 (see invoiceRows),
  // so the "N days overdue" sentence is always true when it is written.
  //
  // THE PAYMENT WORD — one spelling, everywhere a customer can read it:
  // `e-transfer`, hyphenated, lowercase t, treated as an ordinary common noun
  // and capitalised ONLY when it opens a sentence ("E-transfer works any
  // time."). That is the form business.js paymentLine() already ships, so the
  // chase ladder, the invoice/job drills, the comms templates and the email
  // templates all say the same word. Do NOT reintroduce "e-Transfer" or
  // "Interac e-Transfer" here — the trademark form is bank chrome, not how an
  // owner texts a neighbour, and mixing them made one debt arrive spelled
  // three ways.
  //
  // ═══ THE DASH IN THESE BODIES IS AN ASCII HYPHEN, AND IT HAS TO STAY ONE ══
  // Every draft below is billed by SEGMENT. A segment holds 160 characters only
  // while the WHOLE body fits the GSM 03.38 alphabet; U+2014 (—) is in neither
  // the basic table nor the extension table, so a single one flips the message
  // to UCS-2 and the segment drops to 70. All twelve drafts in this file were
  // UCS-2 — the longest money chase billed SIX segments for 336 characters that
  // fit in three. These are the longest texts the product sends and they go out
  // in batches, so this is the most expensive dash in the codebase.
  // sms-encoding.js does the counting; the row shows the operator the number.
  // Em dashes elsewhere in this file (comments, labels, toasts) cost nothing
  // and stay.
  // Never sent (no send recorded, never opened, never chased): "a friendly
  // nudge - still open on my end" would be the customer's first sight of it.
  // The first text is the invoice itself.
  const neverSent = (inv, chase) => !inv.sentAt && !inv.viewedAt && touchCount(chase) === 0;
  function invoiceSMS(inv, name, due, daysLate, rung, unsent = false) {
    const first = firstName(name);
    const num = inv.num ?? inv.id;
    const links = invoiceLinks(inv);
    const owner = ownerFirstName();
    const biz = businessName();
    if (unsent) return `Hi ${first}, it's ${owner} from ${biz} - here's your invoice #${num} for ${moneyCents(due)}${links ? ': ' + links : ''}. E-transfer is easiest. Any questions, just text back - thanks! - ${owner}`;
    if (rung === 0) return `Hi ${first}, it's ${owner} from ${biz}. Just a friendly nudge - invoice #${num} for ${moneyCents(due)} is still open on my end. E-transfer works any time, and if it's already on its way, ignore me and thanks! - ${owner}`;
    if (rung === 1) return `Hi ${first}, ${owner} from ${biz} again - invoice #${num} for ${moneyCents(due)} is now ${daysLate} days past due. Here it is so it's easy: ${links || 'reply here and I\'ll resend it'}. E-transfer works too. Can you let me know when it's on the way? - ${owner}`;
    // Both branches are whole sentences. The old fallback read "Please settle
    // this week: e-transfer or reply here." — a colon pointing at a fragment,
    // which is the one rung that lands when there is no link to point at.
    const settle = links
      ? `Please settle this week - here it is again: ${links}. E-transfer works too.`
      : `Please settle this week - e-transfer any time, or reply here and I'll resend it.`;
    return `Hi ${first}, final notice on invoice #${num} for ${moneyCents(due)} - it's ${daysLate} days past due now. ${settle} If something's off with the bill, call me and we'll sort it out. - ${owner}`;
  }
  // ONE FILE, ONE FORMATTER. The invoice ladder above already quotes the
  // customer to the cent via moneyCents; the quote ladder used the
  // whole-dollar money() three rungs running, so the same business texted one
  // customer "$1,130.45" and the next "$960" for a quote it will invoice at
  // $960.50. money() is in-app density only — it does not cross to a customer.
  function quoteSMS(name, val, rung) {
    const first = firstName(name);
    const owner = ownerFirstName();
    const biz = businessName();
    if (rung === 0) return `Hi ${first}, it's ${owner} from ${biz}. Just checking in on the quote for ${moneyCents(val)} I sent over - happy to answer any questions or adjust it if it's not quite right. Want me to grab you a spot on the calendar? - ${owner}`;
    if (rung === 1) return `Hi ${first}, ${owner} from ${biz} - circling back on the ${moneyCents(val)} quote. The calendar's filling up, so if you'd like the work done I'd grab a spot soon. Anything I can adjust to make it work? - ${owner}`;
    return `Hi ${first}, last check-in on the ${moneyCents(val)} quote - if I don't hear back this week I'll close it out and free up the slot. A quick yes or no is all I need. - ${owner}`;
  }
  // The queue measures cadence in days because that is what the job dates
  // give it, but "a roughly 43-day rhythm" is analytics talk arriving in a
  // customer's pocket. Say the span the way a person would: weeks when the
  // average lands within a few days of a week boundary, plain days otherwise.
  function cadenceSpan(avgGap) {
    const d = Math.round(Number(avgGap));
    if (!Number.isFinite(d) || d <= 0) return '';
    const w = Math.round(d / 7);
    return (w >= 2 && Math.abs(d - w * 7) <= 3) ? `${w} weeks` : `${d} days`;
  }
  function regularSMS(name, sinceLast, avgGap, rung) {
    const first = firstName(name);
    const owner = ownerFirstName();
    const biz = businessName();
    const span = cadenceSpan(avgGap);
    const jn = jobNoun();
    if (rung === 0) return `Hi ${first}, it's ${owner} from ${biz}. It's been about ${sinceLast} days since your last ${jn}${span ? ` - it's usually about every ${span} for you, so you're about due` : " and you're about due"}. Want me to set up your next visit? - ${owner}`;
    if (rung === 1) return `Hi ${first}, ${owner} from ${biz} again - you're a bit past your usual ${span || 'schedule'} and this week's filling up. Want me to lock in your next ${jn}? - ${owner}`;
    return `Hi ${first}, last nudge from me - if now's not the time for your regular ${jn}, no problem at all, just say the word and I'll check back later in the season. Otherwise I can fit you in this week. - ${owner}`;
  }
  function leadSMS(name, rung) {
    const first = firstName(name);
    const owner = ownerFirstName();
    const biz = businessName();
    if (rung === 0) return `Hi ${first}, it's ${owner} from ${biz}. Just circling back on your inquiry - still happy to get you a quote whenever you're ready. What day works for a quick look? - ${owner}`;
    if (rung === 1) return `Hi ${first}, ${owner} from ${biz} - following up one more time on your inquiry. I can usually get you a quote same-day. Still interested? - ${owner}`;
    return `Hi ${first}, last follow-up on your inquiry - if the timing's changed, no worries at all. If you'd still like a quote, reply any time and I'll take care of you. - ${owner}`;
  }

  // ─── Kind 1 · Invoices owing — late first, then by amount desc ─────────
  // Amount is invoiceBalance() — invoiceDue() (grand if stamped, else total
  // + 13% HST) minus anything already received — the same rule the AR KPIs
  // and the customer share links use.
  const invoiceCalc = $derived.by(() => {
    if (!isAdmin) return EMPTY_CALC;
    const out = [];
    let snoozed = 0;
    // ═══ THE JOB IS ALSO EVIDENCE OF PAYMENT ═══════════════════════════════
    // This guard read the INVOICE and only the invoice, and that is how a
    // customer who had already paid ended up being chased.
    //
    // Cindy on Beckwith Lane, 2026-06-09: Chris finished the job, took $170 in
    // cash at the door, and marked the JOB paid three seconds after marking it
    // done. Nothing wrote to invoice #95. Every AR surface funnels through
    // isInvoicePaid(), which never consults the linked job — so the invoice
    // stayed open and she sat in this queue for 83 days, batchable, with a
    // phone number on file, for $192.10 she had already handed over.
    //
    // Cash collected in the field is stamped on the job because that is the
    // record the crew touch. Refusing to look at it means the one payment
    // channel with no digital trail is also the one the chase ladder cannot
    // see. So: paid is paid, whichever record carries the stamp.
    const jobsById = new Map((store.jobs || []).map((j) => [String(j.id), j]));
    for (const inv of (store.invoices || [])) {
      if (isInvoicePaid(inv)) continue;
      if (inv.jobId != null && isJobPaid(jobsById.get(String(inv.jobId)))) continue;
      const age = daysSince(inv.date);
      if (!Number.isFinite(age) || age < INVOICE_CHASE_DAYS) continue;
      const due = invoiceBalance(inv);
      if (due <= 0) continue;
      // Hidden-check runs AFTER qualification so `snoozed` counts rows that
      // would otherwise be in the queue — the number the empty state needs.
      const chase = chaseOf(inv);
      if (chaseHidden(chase)) { snoozed += snoozeWeight(chase); continue; }
      const daysLate = age - NET_TERMS_DAYS;
      const late = daysLate >= 1;
      // Client ids are numbers everywhere they're written; legacy rows can
      // carry the string. Coerce like the quote path does — a missed lookup
      // silently costs the row its phone and drops it out of the batch send.
      const c = inv.clientId != null ? clientById.get(Number(inv.clientId)) : null;
      const name = c?.name || inv.billToName || ('Invoice #' + (inv.num ?? inv.id));
      // Escalation is gated on being genuinely late — an invoice inside its
      // net-14 window never gets a firmer-than-friendly draft.
      const rung = late ? rungOf(chase) : 0;
      const unsent = neverSent(inv, chase);
      out.push({
        key: 'inv:' + (inv.id ?? inv.num),
        kind: 'invoice',
        chaseKind: 'invoice',
        id: inv.id ?? inv.num,
        clientId: inv.clientId ?? null,
        name,
        fact: `${money(due)} · ${unsent ? 'never sent · ' : ''}${late ? dayWord(daysLate) + ' past due' : daysLate === 0 ? 'due today' : 'due in ' + dayWord(-daysLate)}`,
        phone: c?.phone || inv.billToPhone || '',
        sms: invoiceSMS(inv, name, due, daysLate, rung, unsent),
        unsent,
        rung,
        touches: touchCount(chase),
        lastChasedAt: chase.lastChasedAt || null,
        // Aging measures LATENESS. Keyed off issue age, a net-14 invoice lit
        // the amber 14d dot on the very day it became payable.
        sla: slaOf(daysLate),
        late,
        due,
        // Carried so the body can be recomposed at send time when a card link
        // is minted for it — the ladder's sentences need the same number.
        daysLate,
        drill: () => openInvoice(inv.id)
      });
    }
    // Two-tier: everything actually past due outranks everything still inside
    // terms, and within each tier the biggest balance leads. Sorting on money
    // alone floated a large not-yet-due invoice above a small 60-days-late one,
    // which is not the order a human works a collections list in.
    out.sort((a, b) => (a.late === b.late ? b.due - a.due : (a.late ? -1 : 1)));
    return { rows: out, snoozed };
  });
  const invoiceRows = $derived(invoiceCalc.rows);

  // ─── Kind 2 · Stalled quotes — by value desc ───────────────────────────
  // Same status + timestamp reads as Dashboard's staleQuotes; tighter cutoff.
  const quoteCalc = $derived.by(() => {
    if (!isAdmin) return EMPTY_CALC;
    const cutoff = Date.now() - QUOTE_CHASE_DAYS * 86_400_000;
    const out = [];
    let snoozed = 0;
    for (const q of (store.quotes || [])) {
      const s = String(q.status || '').toLowerCase();
      if (s !== 'sent' && s !== 'viewed') continue;
      const ts = Date.parse(q.sentAt || q.date || '');
      if (!Number.isFinite(ts) || ts >= cutoff) continue;
      // format.quoteValue is THE precedence: override → stamped grand →
      // computed from the lines. The hand-rolled `Number(q.grand) ||
      // Number(q.totalOverride) || 0` this replaces read $0 for any quote
      // with no stamped grand, and `val <= 0` then silently dropped that
      // quote out of the chase list — the amount here is the one that goes
      // into the chase SMS a customer receives.
      const val = quoteValue(q);
      if (val <= 0) continue;
      const chase = chaseOf(q);
      if (chaseHidden(chase)) { snoozed += snoozeWeight(chase); continue; }
      const c = q.clientId != null ? clientById.get(Number(q.clientId)) : null;
      const name = q.contactName || q.clientName || c?.name || ('Quote #' + (q.num ?? q.id));
      const age = daysSince(q.sentAt || q.date);
      const rung = rungOf(chase);
      out.push({
        key: 'quote:' + (q.id ?? q.num),
        kind: 'quote',
        chaseKind: 'quote',
        id: q.id ?? q.num,          // stampChase('quote', …) matches id-or-num
        clientId: c?.id ?? null,
        name,
        // "NEVER OPENED" WAS A CLAIM THE APP CANNOT MAKE. Nothing in the repo
        // writes `viewedAt` or `status:'viewed'` — the public pages perform
        // zero writes — so the absence of a view stamp means the app has no
        // idea, not that the customer ignored it. Sam read "never opened" on
        // a quote a customer had read twice on the drive home. Say only what
        // is known: they haven't replied.
        fact: `quote ${money(val)} · sent ${dayWord(age)} ago, ${s === 'viewed' ? 'viewed — no reply' : 'no reply'}`,
        phone: q.contactPhone || q.clientPhone || c?.phone || '',
        sms: quoteSMS(name, val, rung),
        rung,
        touches: touchCount(chase),
        lastChasedAt: chase.lastChasedAt || null,
        sla: slaOf(age),
        due: val,
        drill: () => openQuote(q.id)
      });
    }
    out.sort((a, b) => b.due - a.due);
    return { rows: out, snoozed };
  });
  const quoteRows = $derived(quoteCalc.rows);

  // ─── Kind 3 · Regulars overdue — cadence lapsed, nothing booked ────────
  // EXACT copy of Dashboard.svelte's regularsOverdue derivation (single-pass
  // job bucketing + shared avgGapDays/isClientOverdue thresholds) so this
  // queue and the dashboard radar always agree.
  const regularCalc = $derived.by(() => {
    if (!isAdmin) return EMPTY_CALC;
    const doneByClient = new Map();   // clientId → array of done job dates
    const hasUpcoming  = new Set();   // clientIds with a non-done future job
    for (const j of (store.jobs || [])) {
      if (!j.clientId) continue;
      const d = j.date || '';
      if (isJobDone(j) && d) {
        let a = doneByClient.get(j.clientId);
        if (!a) doneByClient.set(j.clientId, a = []);
        a.push(d);
      } else if (d > today) {
        hasUpcoming.add(j.clientId);
      }
    }
    const out = [];
    let snoozed = 0;
    for (const c of (store.clients || [])) {
      if (c?.type === 'lead') continue;
      if (hasUpcoming.has(c.id)) continue;
      const dates = doneByClient.get(c.id);
      if (!dates || dates.length < 2) continue;
      const avgGap = avgGapDays(dates);
      if (!avgGap) continue;
      const lastDate = dates.reduce((mx, d) => d > mx ? d : mx, '');
      const sinceLast = daysSince(lastDate + 'T12:00:00');
      if (isClientOverdue(sinceLast, avgGap)) {
        const chase = chaseOf(c);
        if (chaseHidden(chase)) { snoozed += snoozeWeight(chase); continue; }
        const rung = rungOf(chase);
        out.push({
          key: 'client:' + c.id,
          kind: 'regular',
          chaseKind: 'client',
          id: c.id,
          clientId: c.id,
          name: c.name || 'Client #' + c.id,
          fact: `${dayWord(sinceLast)} since the last ${jobNoun()} · usually every ${dayWord(avgGap)}`,
          phone: c.phone || '',
          sms: regularSMS(c.name, sinceLast, avgGap, rung),
          rung,
          touches: touchCount(chase),
          lastChasedAt: chase.lastChasedAt || null,
          sla: slaOf(sinceLast - avgGap),   // aging past cadence, not raw gap
          sinceLast,
          drill: () => openClient(c.id)
        });
      }
    }
    out.sort((a, b) => b.sinceLast - a.sinceLast);
    // Same cap as the dashboard radar — keeps the list workable, worst first.
    // Rows trimmed by the cap are NOT snoozed; they're just below the fold,
    // and the group rule's count says so.
    return { rows: out.slice(0, 12), snoozed, trimmed: Math.max(0, out.length - 12) };
  });
  const regularRows = $derived(regularCalc.rows);

  // ─── Kind 4 · Leads cooling — no touch in STALE_LEAD_DAYS+ ─────────────
  // EXACT copy of Dashboard.svelte's staleLeads derivation.
  const leadCalc = $derived.by(() => {
    if (!isAdmin) return EMPTY_CALC;
    const out = [];
    let snoozed = 0;
    for (const l of (store.leads || [])) {
      const stage = String(l.status || 'new').toLowerCase();
      if (stage === 'booked' || stage === 'lost') continue;
      const age = daysSince(l.lastContacted || l.createdAt);
      if (!Number.isFinite(age) || age < activeThresholds().staleLeadDays) continue;
      const chase = chaseOf(l);
      if (chaseHidden(chase)) { snoozed += snoozeWeight(chase); continue; }
      const rung = rungOf(chase);
      out.push({
        key: 'lead:' + l.id,
        kind: 'lead',
        chaseKind: 'lead',
        id: l.id,
        clientId: null,
        name: l.name || formatPhone(l.phone) || 'Lead',
        fact: `${dayWord(age)} since you were in touch`,
        phone: l.phone || '',
        sms: leadSMS(l.name, rung),
        rung,
        touches: touchCount(chase),
        lastChasedAt: chase.lastChasedAt || null,
        sla: slaOf(age),
        age,
        drill: () => openLead(l.id)
      });
    }
    out.sort((a, b) => b.age - a.age);
    return { rows: out, snoozed };
  });
  const leadRows = $derived(leadCalc.rows);

  // ═══════════════════════════════════════════════════════════════════════
  // THE QUEUE IS A COMMS SURFACE, AND IT WAS A LIST APART
  // ═══════════════════════════════════════════════════════════════════════
  // Every row here is a person with a phone number, and until now the sheet
  // knew nothing about the conversation attached to it. Two consequences, and
  // the second is the one that costs a customer:
  //
  //   1. No rung could reach the thread. `draftText` copied to the clipboard
  //      and asked the operator to carry the text across in their head. It
  //      stages the draft into the thread's composer now.
  //   2. THE QUEUE CHASED PEOPLE WHO HAD ALREADY ANSWERED. Somebody replies
  //      "paying it tonight" at 8pm, and at 9am the batch sends them a firmer
  //      notice — the single most embarrassing thing this app can do.
  //
  // `linkFor` resolves each row to its record, its thread and its consent in
  // one place rather than at four row builders that would drift apart. Rows
  // are RESOLVED, never dropped: an answered row moves to its own group at
  // the top of the sheet with the conversation one tap away. A queue that
  // silently hid a $2,000 invoice because somebody texted "ok" would be a
  // hole; this is the handoff.
  const leadById = $derived(new Map((store.leads || []).map(l => [l.id, l])));

  // How stale an UNREAD inbound may be and still pull a row out of the chase.
  // A reply that lands after the last chase is definitive at any age; an
  // unread message on a row nobody has ever chased is a "read this first"
  // signal, and bounding it stops one forgotten text from 2024 rerouting a
  // row forever.
  const UNREAD_PULLS_DAYS = 45;

  function linkFor(row) {
    const kind = row.kind === 'lead' ? 'lead' : 'client';
    const rec = kind === 'lead'
      ? (leadById.get(row.id) || null)
      : (row.clientId != null ? (clientById.get(Number(row.clientId)) || null) : null);
    const phone = row.phone || rec?.phone || '';
    const thread = phone ? threadForPhone(phone) : null;
    // No record on the row (an invoice with no client) still gets a real
    // verdict: reachStopOnNumber scans BOTH books for the number itself.
    const reach = reachOf({ record: rec, kind, phone, thread, clients: store.clients, leads: store.leads });
    const inboundMs = thread?.lastMsgDirection === 'in' ? reachAt(thread.lastMsgAt) : null;
    const chasedMs  = reachAt(row.lastChasedAt);
    const unread    = Number(thread?.unread?.any) || 0;
    const freshUnread = unread > 0 && inboundMs != null &&
      (Date.now() - inboundMs) <= UNREAD_PULLS_DAYS * 86_400_000;
    const answeredAfterChase = inboundMs != null && chasedMs != null && inboundMs > chasedMs;
    return {
      rec, kind, thread, reach, unread, inboundMs,
      answered: !!(answeredAfterChase || freshUnread),
      answeredAfterChase: !!answeredAfterChase
    };
  }

  const chaseLinks = $derived.by(() => {
    const m = new Map();
    for (const r of invoiceRows) m.set(r.key, linkFor(r));
    for (const r of quoteRows)   m.set(r.key, linkFor(r));
    for (const r of regularRows) m.set(r.key, linkFor(r));
    for (const r of leadRows)    m.set(r.key, linkFor(r));
    return m;
  });

  // "Invoices owing", not "Overdue invoices": the group reaches back to the
  // 7-day issue mark, so it legitimately holds rows that are still inside
  // their net-14 terms. Each row's own fact line says which it is.
  // `trimmed` is the count a group's own cap held back — disclosed in the rule
  // meta so "Regulars overdue 12" can't read as "there are exactly twelve".
  //
  // `money` is now computed per group rather than branched on the group key,
  // because the answered group draws rows from the two money groups and the
  // list has to keep proving the hero above it: every dollar in `recoverable`
  // is still visible in exactly one group rule.
  const groups = $derived.by(() => {
    const base = [
      { key: 'invoices', label: 'Invoices owing',   tone: 'var(--red)',        rows: invoiceRows, trimmed: 0 },
      { key: 'quotes',   label: 'Stalled quotes',   tone: 'var(--amber)',      rows: quoteRows,   trimmed: 0 },
      { key: 'regulars', label: 'Regulars overdue', tone: 'var(--cwc-cobalt)', rows: regularRows, trimmed: regularCalc.trimmed || 0 },
      { key: 'leads',    label: 'Leads cooling',    tone: 'var(--ink-3)',      rows: leadRows,    trimmed: 0 }
    ];
    const sumDue = (rows) => rows.reduce((s, r) => s + (Number(r.due) || 0), 0);
    const answered = [];
    const out = [];
    for (const g of base) {
      const keep = [];
      for (const r of g.rows) {
        if (chaseLinks.get(r.key)?.answered) answered.push(r);
        else keep.push(r);
      }
      if (keep.length > 0) out.push({ ...g, rows: keep, money: sumDue(keep) });
    }
    if (answered.length > 0) {
      out.unshift({
        key: 'answered',
        label: 'They answered — read it before you chase',
        tone: 'var(--cwc-cobalt)',
        rows: answered,
        trimmed: 0,
        money: sumDue(answered),
        answered: true
      });
    }
    return out;
  });

  // ─── WHAT EACH DRAFT COSTS ───────────────────────────────────────────────
  // This sheet sends the longest messages in the product — a rung-2 invoice
  // notice carrying a share link and a Stripe link runs past 330 characters —
  // and "Text all ready" fires one per person in a batch. It was the only send
  // surface with no segment counter at all: the composers quote a price for a
  // 40-character reply, and the queue quoted nothing for a three-segment
  // collections text going to fifteen people.
  //
  // Derived once per row rather than in the markup, so the count is computed
  // when the drafts change, not on every re-render of every row.
  const segByKey = $derived.by(() => {
    const m = new Map();
    for (const g of groups) for (const r of g.rows) m.set(r.key, smsParts(r.sms));
    return m;
  });

  // Rows that qualify but are sleeping off a snooze. The empty state must not
  // claim the queue is clear when the work was only deferred.
  const snoozedCount = $derived(
    invoiceCalc.snoozed + quoteCalc.snoozed + regularCalc.snoozed + leadCalc.snoozed
  );

  // ─── The dead ──────────────────────────────────────────────────────────
  // Every row derivation above drops a dead chase at the qualification gate,
  // and nothing in the app cleared the stamp — so a mis-tap was permanent and
  // invisible. This is the way back: one collapsed section listing what was
  // killed, with the reason it was killed for and a way to revive it.
  //
  // Deliberately UNFILTERED by the queue's own thresholds. A row is here
  // because a human said "dead", not because it still qualifies — an invoice
  // marked dead the day it was issued must still be findable.
  const DEAD_REASON_LABEL = { "won't pay": "won't pay", lost: 'lost', moved: 'moved away' };
  const deadRows = $derived.by(() => {
    if (!isAdmin) return [];
    const out = [];
    for (const inv of (store.invoices || [])) {
      const chase = chaseOf(inv);
      if (chase.state !== 'dead') continue;
      const c = inv.clientId != null ? clientById.get(Number(inv.clientId)) : null;
      out.push({
        key: 'dead-inv:' + (inv.id ?? inv.num), kind: 'invoice', chaseKind: 'invoice',
        id: inv.id ?? inv.num,
        name: c?.name || inv.billToName || ('Invoice #' + (inv.num ?? inv.id)),
        fact: moneyCents(invoiceBalance(inv)) + ' unpaid',
        reason: chase.deadReason || '',
        drill: () => openInvoice(inv.id)
      });
    }
    for (const q of (store.quotes || [])) {
      const chase = chaseOf(q);
      if (chase.state !== 'dead') continue;
      const c = q.clientId != null ? clientById.get(Number(q.clientId)) : null;
      const val = quoteValue(q);   // same canonical precedence as the live rows above
      out.push({
        key: 'dead-quote:' + (q.id ?? q.num), kind: 'quote', chaseKind: 'quote',
        id: q.id ?? q.num,
        name: q.contactName || q.clientName || c?.name || ('Quote #' + (q.num ?? q.id)),
        fact: val > 0 ? moneyCents(val) + ' quoted' : 'quote',
        reason: chase.deadReason || '',
        drill: () => openQuote(q.id)
      });
    }
    for (const c of (store.clients || [])) {
      const chase = chaseOf(c);
      if (chase.state !== 'dead') continue;
      out.push({
        key: 'dead-client:' + c.id, kind: 'regular', chaseKind: 'client', id: c.id,
        name: c.name || 'Client #' + c.id,
        fact: 'regular', reason: chase.deadReason || '',
        drill: () => openClient(c.id)
      });
    }
    for (const l of (store.leads || [])) {
      const chase = chaseOf(l);
      if (chase.state !== 'dead') continue;
      out.push({
        key: 'dead-lead:' + l.id, kind: 'lead', chaseKind: 'lead', id: l.id,
        name: l.name || formatPhone(l.phone) || 'Lead',
        fact: 'lead', reason: chase.deadReason || '',
        drill: () => openLead(l.id)
      });
    }
    return out;
  });
  let deadOpen = $state(false);

  const KIND_LABEL = { invoice: 'invoice', quote: 'quote', regular: 'regular', lead: 'lead' };

  const queueCount = $derived(groups.reduce((s, g) => s + g.rows.length, 0));

  // Chased today — persisted, so it survives reload (the old Set didn't).
  // Scans the raw arrays because chased rows are usually snoozed out of view.
  const chasedCount = $derived.by(() => {
    if (!isAdmin) return 0;
    let n = 0;
    const scan = (arr) => {
      for (const r of (arr || [])) {
        const ts = r?.chase?.lastChasedAt;
        if (ts && String(ts).slice(0, 10) === today) n++;
      }
    };
    scan(store.invoices); scan(store.quotes); scan(store.clients); scan(store.leads);
    return n;
  });

  // Hero: recoverable dollars still on the table — overdue invoice balances
  // + stalled quote values. Rows already exclude snoozed/dead chases, so the
  // number melts as Sam works the list (mark-chased snoozes till tomorrow).
  const recoverable = $derived(
    invoiceRows.reduce((s, r) => s + r.due, 0) +
    quoteRows.reduce((s, r) => s + r.due, 0)
  );

  // ONE TEXT PER PERSON. The four kinds are derived independently, so a
  // client with two overdue invoices, a stalled quote and a lapsed cadence
  // produces four rows — and the batch send fired four separate texts at the
  // same phone, back to back, in Sam's name. Dedupe on the normalized number
  // and keep the FIRST row, which group order guarantees is the highest-
  // priority one (money before bookings). The rest stay in the queue
  // untouched: they weren't chased, so nothing gets stamped for them.
  //
  // AND FOUR REASONS A ROW IS NOT IN THE BATCH, each counted separately so
  // the gap between "9 to chase" and "Text all ready (5)" is always accounted
  // for. Two of them are new and both were live defects: this loop used to
  // hand every ready row to sendSMS with no consent check whatsoever, and it
  // would happily text somebody who had replied an hour earlier.
  //
  // Dedupe now keys on the SAME last-ten rule campaigns.svelte.js uses rather
  // than every digit of the stored string, so "(705) 555-0331" and
  // "+17055550331" on two rows are finally one person.
  const readyCalc = $derived.by(() => {
    const seen = new Set();
    const rows = [];
    let dupes = 0, noPhone = 0, answered = 0, optedOut = 0, unreachable = 0;
    for (const g of groups) {
      for (const r of g.rows) {
        const link = chaseLinks.get(r.key);
        if (link?.answered)         { answered++;    continue; }
        if (!r.phone)               { noPhone++;     continue; }
        if (link?.reach?.blocked)   { optedOut++;    continue; }
        if (link?.reach?.dead)      { unreachable++; continue; }
        const key = link?.reach?.key || '';
        if (!key)                   { noPhone++;     continue; }
        if (seen.has(key))          { dupes++;       continue; }
        seen.add(key);
        rows.push(r);
      }
    }
    return { rows, dupes, noPhone, answered, optedOut, unreachable };
  });
  const readyRows = $derived(readyCalc.rows);

  // THE PRICE OF THE BATCH, before the batch. "Text all ready (9)" is nine
  // separate collections texts, and at rung 2 each one carries a share link
  // and a Stripe link and runs past three segments — so the button that reads
  // "9" can be a twenty-eight-segment tap. Stated in the same quiet register
  // CampaignComposer uses, because it is information, not a warning: the only
  // thing that earns emphasis is a draft that has gone UCS-2, which is always
  // a character that leaked in from a pasted name or address and is always
  // worth fixing at the record.
  //
  // AND WHAT THAT IS IN DOLLARS. A segment count is the billing UNIT, not the
  // bill — nobody taps a button because it costs eleven segments. The figure is
  // the ALL-IN Canadian rate (sms-encoding.js SEGMENT_COST_CAD): the $0.0083
  // sticker is a US list price and every Canadian carrier adds a pass-through
  // fee Twilio bills straight through, which puts Ontario mobile traffic at
  // $0.016-$0.018 a segment. Quoting the sticker halves the number an operator
  // is planning against, so this quotes the top of the measured band.
  const batchSeg = $derived.by(() => {
    let segments = 0, unicode = 0;
    for (const r of readyRows) {
      const p = segByKey.get(r.key);
      if (!p) continue;
      segments += p.segments;
      if (p.encoding !== 'GSM-7') unicode++;
    }
    return { segments, unicode, cost: formatSegmentCost(segments) };
  });

  // ─── Actions ───────────────────────────────────────────────────────────
  let busyKey    = $state(null);   // row currently being stamped
  let confirmAll = $state(false);  // ONE ConfirmInline for the batch send
  let sendingAll = $state(false);

  function openRow(row) {
    // Close the sheet first so the drill isn't buried under it (single-
    // active drill invariant lives in drills.svelte.js; the sheet is ours).
    open = false;
    row.drill();
  }

  // INTO THE CONVERSATION, FROM ANY RUNG. Every row on this sheet is a
  // person with a number, and the sheet could not reach one of their threads.
  // Where no thread exists yet the id is deterministic and the creator
  // already ships (comms.svelte.js ensureThreadForPhone) — the queue simply
  // never called it, so "no thread yet for +1…" was a full stop on the one
  // surface whose whole job is getting a message to somebody.
  let threadBusyKey = $state(null);
  async function openThread(row) {
    if (!row?.phone) { toast.warn('No phone on file for ' + row.name); return; }
    const existing = chaseLinks.get(row.key)?.thread || threadForPhone(row.phone);
    if (existing?.id) {
      open = false;
      location.hash = '#/comms?t=' + encodeURIComponent(existing.id);
      return;
    }
    threadBusyKey = row.key;
    try {
      const id = await ensureThreadForPhone(row.phone);
      if (!id) throw new Error('could not open a conversation');
      open = false;
      location.hash = '#/comms?t=' + encodeURIComponent(id);
    } catch (e) {
      toast.error(actionFailed('open a conversation for ' + formatPhone(row.phone), e));
    } finally {
      threadBusyKey = null;
    }
  }

  // THE DRAFT IS HANDED OVER, NOT COPIED. This used to write the body to the
  // clipboard and ask the operator to carry it across in their head: two taps,
  // a paste that silently loses to any other copy in between, and nothing on
  // the phone where the clipboard is a different animal. stageCompose puts the
  // text in the composer of the thread this opens. Nothing sends — the human
  // still reads it and presses send.
  async function draftText(row) {
    // A DRAFT TO SOMEBODY WHO SAID STOP IS A DRAFT THAT CANNOT BE SENT.
    // Staging it anyway invites the send, and Twilio answers it with a raw
    // 21610. Refuse here, name the reason. The sentence is verbatim what it
    // has always been, and comms-links.test.mjs pins it.
    const link = chaseLinks.get(row.key);
    if (link?.reach?.blocked) {
      toast.error(row.name + ' — ' + link.reach.label.toLowerCase() + '. Nothing was copied.');
      return;
    }
    if (!row.phone) {
      toast.warn('No phone on file for ' + row.name + ' — add one and the draft opens in their conversation.');
      return;
    }
    const t = link?.thread || threadForPhone(row.phone);
    if (t) {
      // Same deep-link ThreadIntel.openThread uses — Comms picks up ?t=.
      stageCompose(t.id, row.sms);
      open = false;
      location.hash = '#/comms?t=' + encodeURIComponent(t.id);
      toast.success('Opening conversation · draft ready');
      return;
    }
    // No thread yet: make one, then land in it. The old branch stopped here.
    try {
      const id = await ensureThreadForPhone(row.phone);
      if (!id) throw new Error('no conversation');
      stageCompose(id, row.sms);
      open = false;
      location.hash = '#/comms?t=' + encodeURIComponent(id);
      toast.success('Opening conversation · draft ready');
    } catch (e) {
      toast.error(actionFailed('open a conversation for ' + formatPhone(row.phone), e));
    }
  }

  // The persisted "chased" stamp: append a touch at the current rung, then
  // sleep the row. Shared by the check button and the batch send (a sent text
  // IS a touch).
  //
  // THE LADDER HAS TO END. rungOf caps at 2, so a row that reached the final
  // notice and came back tomorrow drafted the SAME final notice — every day,
  // forever, one tap away from being sent again. That isn't an escalation
  // ladder, it's a dunning loop. A row that has had its final notice sleeps a
  // week instead of a night; by then Sam either has the money or has a real
  // decision to make (snooze longer, or mark it dead).
  const FINAL_RUNG = 2;
  function nextSnooze(row) {
    return row.rung >= FINAL_RUNG ? addDaysISO(7) : addDaysISO(1);
  }
  async function stampTouched(row) {
    const nowIso = new Date().toISOString();
    await stampChase(row.chaseKind, row.id, {
      touches: [{ ts: nowIso, by: viewerName(), rung: row.rung }],
      lastChasedAt: nowIso,
      snoozeUntil: nextSnooze(row)
    });
    // A never-sent invoice's first text IS the invoice going out.
    if (row.kind === 'invoice' && row.unsent) {
      try { await markInvoiceSent(row.id, 'text'); } catch (e) { console.warn('[chase] sent stamp failed', e); }
    }
  }

  async function markChased(row) {
    if (busyKey) return;
    busyKey = row.key;
    try {
      await stampTouched(row);
      // The one action in this sheet that had NO feedback: the row simply
      // vanished. On a money queue a silent disappearance reads as a bug, and
      // the crucial fact — that it is coming back — was only ever in a
      // hover title nobody sees on a phone.
      toast.success(row.rung >= FINAL_RUNG
        ? `${row.name} chased — final notice logged, back in a week`
        : `${row.name} chased — back tomorrow, one rung firmer`);
    } catch (e) {
      toast.error(actionFailed('log that chase', e));
    } finally {
      busyKey = null;
    }
  }

  async function snoozeRow(row, until, label) {
    if (busyKey) return;
    busyKey = row.key;
    try {
      await stampChase(row.chaseKind, row.id, { snoozeUntil: until });
      toast.success(`${row.name} snoozed till ${label}`);
    } catch (e) {
      toast.error(actionFailed('snooze ' + row.name, e));
    } finally {
      busyKey = null;
    }
  }

  // THE ONE ACTION IN THIS SHEET THAT COULD NOT BE TAKEN BACK.
  // "Dead" writes state:'dead', and three surfaces read that as a permanent
  // silencer — this queue, the invoices radar and the quotes radar. It fired
  // from a bare menu row with no confirm, no undo and nowhere to find the row
  // again, in the same file where SENDING A TEXT is gated behind a confirm.
  // One mis-tap on a phone removed a real unpaid invoice from the business's
  // view of its own money, forever.
  //
  // Both halves of the app's grammar for destructive actions now apply: the
  // 7s Undo toast the drills use (reference: JobDrill's delete), and a
  // "Marked dead" section below the queue where a killed row can be found and
  // revived long after the toast is gone.
  async function markDead(row, reason) {
    if (busyKey) return;
    busyKey = row.key;
    const kind = row.chaseKind, id = row.id, name = row.name;
    try {
      await stampChase(kind, id, { state: 'dead', deadReason: reason });
      toast(`${name} marked dead — it won't come back on its own`, {
        type: 'success',
        duration: 7000,
        actionLabel: 'Undo',
        action: () => reviveChase(kind, id, name)
      });
    } catch (e) {
      toast.error(actionFailed('mark ' + name + ' dead', e));
    } finally {
      busyKey = null;
    }
  }

  // The exact inverse of the dead stamp: clear the state and the reason and
  // leave everything else (touches, last chased, any snooze) exactly as it
  // was. markDead only ever fires on a VISIBLE row, so the state it replaced
  // was always "no state" — nulling it is a true undo, not a guess.
  async function reviveChase(kind, id, name) {
    if (busyKey) return;
    busyKey = 'revive:' + kind + ':' + id;
    try {
      await stampChase(kind, id, { state: null, deadReason: null });
      toast.success(`${name} is back in the queue`);
    } catch (e) {
      toast.error(actionFailed('bring ' + name + ' back into the queue', e));
    } finally {
      busyKey = null;
    }
  }

  // Weekday name for a near-future snooze date, e.g. 'Thu'.
  function fmtDay(iso) {
    return new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short' });
  }

  function menuItems(row) {
    const link = chaseLinks.get(row.key);
    return [
      // THE THREAD, FROM EVERY RUNG. First item because it is the one that
      // answers "what did they last say to me" before any snooze decision.
      ...(row.phone
        ? [{
            key: 'thread',
            label: link?.thread ? 'Open conversation' : 'Start conversation',
            icon: 'messages',
            onclick: () => openThread(row)
          }]
        : []),
      { key: 'fri',   label: 'Snooze till Friday', icon: 'snooze', onclick: () => snoozeRow(row, nextFridayISO(), 'Friday') },
      { key: 'd3',    label: 'Snooze 3 days',      icon: 'snooze', onclick: () => snoozeRow(row, addDaysISO(3), fmtDay(addDaysISO(3))) },
      { key: 'd7',    label: 'Snooze 7 days',      icon: 'snooze', onclick: () => snoozeRow(row, addDaysISO(7), 'next ' + fmtDay(addDaysISO(7))) },
      { key: 'dead1', label: "Dead — won't pay",   icon: 'close', danger: true, onclick: () => markDead(row, "won't pay") },
      { key: 'dead2', label: 'Dead — lost',        icon: 'close', danger: true, onclick: () => markDead(row, 'lost') },
      { key: 'dead3', label: 'Dead — moved away',  icon: 'close', danger: true, onclick: () => markDead(row, 'moved') }
    ];
  }

  // Batch send — one text per PERSON (readyCalc dedupes by phone), each
  // carrying ITS OWN current-rung draft, sequentially, only after the single
  // ConfirmInline. Each success stamps the touch so the ladder advances and
  // the row snoozes out.
  async function sendAllReady() {
    if (sendingAll) return;
    sendingAll = true;
    let sent = 0, failed = 0;
    // WHO didn't get it, not just how many. "2 failed (still in queue)" over a
    // batch of nine names nobody, and the two rows it means have already
    // snoozed themselves out of sight by the time the toast is read.
    const missed = [];
    let firstWhy = '';
    // Snapshot BOTH the rows and the dedupe count — the derivation recomputes
    // under us as stamps land, so reading dupes afterwards would report zero.
    const { rows, dupes: skipped } = readyCalc;
    // REFUSED MID-BATCH, not just filtered before it. The Fall blast is the
    // reason: consent changed WHILE the run was going out, and a snapshot
    // taken before the first send cannot know that. `linkFor` re-reads the
    // live books and the live thread cache for every row, one row before it
    // is texted. Cheap, and it is the difference between "we checked" and "we
    // checked once, twenty minutes ago".
    const refused = [];
    for (const row of rows) {
      const live = linkFor(row);
      if (live.answered || !live.reach.batchable) {
        refused.push(row.name + (live.answered ? ' (replied)' : ' (' + live.reach.label.toLowerCase() + ')'));
        continue;
      }
      // A CARD LINK BEFORE THE SECOND ASK. From rung 1 the invoice bodies say
      // "or pay by card" — but only when the invoice already carries a Stripe
      // url, and nothing in this queue ever minted one. So the firmest texts
      // this product sends pointed at an e-transfer and a share page and left
      // off the one method that closes in a tap. Minting is idempotent, and
      // it is a bonus rather than a precondition: if it throws or the sandbox
      // declines it, the body goes out exactly as it was drafted.
      let body = row.sms;
      if (invoiceCardLinks(store.settings) && row.kind === 'invoice' && row.rung >= 1) {
        const inv = (store.invoices || []).find(i => String(i.id) === String(row.id));
        if (inv && !inv.stripeUrl) {
          try {
            await ensurePaymentLink(inv, { due: row.due, clientName: row.name });
            // Re-read: ensurePaymentLink patches the row through the store, and
            // invoiceLinks only sees the url on the fresh copy.
            const fresh = (store.invoices || []).find(i => String(i.id) === String(row.id));
            if (fresh?.stripeUrl) body = invoiceSMS(fresh, row.name, row.due, row.daysLate, row.rung, row.unsent);
          } catch (e) {
            console.warn('[chase] card link not minted', row.key, e);
          }
        }
      }
      try {
        await sendSMS({
          toPhone: row.phone,
          body,
          clientId: row.clientId,
          leadId: row.kind === 'lead' ? row.id : null,
          invoiceId: row.kind === 'invoice' ? row.id : null,
          sender: 'chase-queue'
        });
        try { await stampTouched(row); }
        catch (e) { console.warn('[chase] stamp after send failed', row.key, e); }
        sent++;
      } catch (e) {
        failed++;
        missed.push(row.name);
        // sendSMS's message IS the house sentence (firestore.js FAIL_REASON,
        // keyed by kind), so the tally quotes the translator rather than the
        // exception. sendFailed() is the same call every other send site makes.
        if (!firstWhy) firstWhy = sendFailed(e);
        console.warn('[chase] send failed', row.key, e);
      }
    }
    sendingAll = false;
    // A REFUSAL IS NEWS, EVEN ON A CLEAN RUN. Somebody the batch declined to
    // text is a person the operator was about to contact and now has not —
    // stated by name, ahead of the tally, because it is the more important
    // half of what just happened.
    if (refused.length || failed) {
      const name3 = (list) => list.slice(0, 3).join(', ') + (list.length > 3 ? ` and ${list.length - 3} more` : '');
      const parts = [];
      if (refused.length) parts.push(`held back ${refused.length}: ${name3(refused)}`);
      if (failed) parts.push(`${name3(missed)} did not get it`);
      // The reason stands as its own sentence: a house failure sentence ends in
      // what fixes it, and that instruction is unreadable inside parentheses
      // in the middle of a tally.
      const why = failed && firstWhy ? ' ' + firstWhy : '';
      toast.warn(`Sent ${sent} — ${parts.join('; ')}. Still in the queue.${why}`, { duration: 10000 });
    }
    else if (sent) {
      // Say out loud what the dedupe did, or "Sent 5" against a queue of 8
      // rows with phones looks like three silent failures.
      toast.success(skipped > 0
        ? `Sent ${sent} chase text${sent === 1 ? '' : 's'} — ${skipped} row${skipped === 1 ? '' : 's'} skipped, same phone`
        : `Sent ${sent} chase text${sent === 1 ? '' : 's'}`);
    }
  }
</script>

<Modal bind:open placement="right" size="lg">
  <div class="cq">
    <!-- Header — hero recoverable number, persisted chase counter -->
    <header class="cq-head">
      <div class="cq-head-top">
        <span class="cq-eyebrow">Chase queue</span>
        {#if chasedCount > 0}
          <span class="cq-chased">
            <Icon name="check" size={11} />
            {chasedCount} chased today
          </span>
        {/if}
      </div>
      <!-- The hero states whatever the queue is actually about. A queue made
           only of lapsed regulars and cooling leads carries no dollars, and
           rendering "$0" in 34px display type above six rows of real work read
           as a failure report. In that case the WORK is the headline. -->
      {#if recoverable > 0}
        <div class="cq-hero">{money(recoverable)}</div>
        <div class="cq-hero-sub">
          recoverable{#if queueCount > 0}&nbsp;· {queueCount} to chase{/if}
        </div>
      {:else if queueCount > 0}
        <div class="cq-hero">{queueCount}</div>
        <div class="cq-hero-sub">to chase&nbsp;· no money on the table</div>
      {/if}
      <!-- The batch goes out through the business number; without one each
           row's own button opens its conversation, whose Send hands the
           draft to the phone's Messages. -->
      {#if readyRows.length > 0 && inAppTexting()}
        <div class="cq-head-actions">
          {#if !confirmAll}
            <button
              class="cq-btn cq-btn-sendall"
              type="button"
              disabled={sendingAll}
              onclick={() => { confirmAll = true; }}
            >
              <Icon name="send" size={12} />
              {sendingAll ? 'Sending…' : `Text all ready (${readyRows.length})`}
            </button>
          {/if}
          <ConfirmInline
            bind:open={confirmAll}
            danger={false}
            label={`Text ${readyRows.length} ${readyRows.length === 1 ? 'person' : 'people'} their current draft?`}
            confirmLabel="Send all"
            onconfirm={sendAllReady}
          />
        </div>
        <!-- WHAT THE BATCH COSTS, beside the button that fires it. -->
        <p
          class="cq-seg"
          class:flagged={batchSeg.unicode > 0}
          title={batchSeg.unicode > 0
            ? 'A character outside the SMS alphabet (usually a curly quote or dash pasted into a name or address) drops a segment from 160 characters to 70 for the whole message — and doubles what this batch costs.'
            : 'A segment is what a carrier bills. Plain text fits 160 characters in one; a longer draft arrives as one text but bills as several. The estimate is all-in for Canada — carrier pass-through included, not the US list price.'}
        >
          <!-- What it costs, in the owner's words: "segments" is the
               carrier's billing unit (the title keeps the detail). -->
          Texting <span class="num">{readyRows.length}</span> {readyRows.length === 1 ? 'person' : 'people'} costs about <span class="num">{batchSeg.cost}</span>{#if batchSeg.unicode > 0}{' · '}<span class="num">{batchSeg.unicode}</span> {batchSeg.unicode === 1 ? 'draft has' : 'drafts have'} a curly quote or dash that doubles the price{/if}
        </p>
      {/if}
      <!-- THE GAP BETWEEN THE QUEUE AND THE BATCH, said out loud. Sam reads
           "Text all ready (5)" over a queue of nine and has to work out where
           the other four went. Two different answers, and the sheet only ever
           gave one of them:
             dupes   — same phone as a higher-priority row (deliberate: one
                       text per person, never four in a row from Sam)
             noPhone — nothing on file to text at all
           `noPhone` was computed and thrown away. It matters MOST in the case
           this block used to be nested inside and therefore never rendered:
           when NO row has a phone, the send button doesn't exist, and without
           this line the sheet simply omits the batch action with no reason
           given. Sits above the confirm, not in the toast after it. -->
      <!-- Two more answers since, and both are refusals rather than gaps:
             answered    — they replied; chasing them is the embarrassment
             optedOut    — a STOP on this number, from EITHER book or the
                           conversation itself
             unreachable — the carrier's verdict on the last campaign text -->
      {#if readyCalc.dupes > 0 || readyCalc.noPhone > 0 || readyCalc.answered > 0 || readyCalc.optedOut > 0 || readyCalc.unreachable > 0}
        <p class="cq-head-note">
          {#if readyCalc.answered > 0}<span class="num">{readyCalc.answered}</span> {readyCalc.answered === 1 ? 'person has' : 'people have'} already replied — read {readyCalc.answered === 1 ? 'it' : 'them'} first, up top.{/if}
          {#if readyCalc.answered > 0 && readyCalc.optedOut > 0}{' '}{/if}
          {#if readyCalc.optedOut > 0}<span class="num">{readyCalc.optedOut}</span> opted out of texts — the batch will not include {readyCalc.optedOut === 1 ? 'them' : 'them'}.{/if}
          {#if readyCalc.optedOut > 0 && readyCalc.unreachable > 0}{' '}{/if}
          {#if readyCalc.unreachable > 0}<span class="num">{readyCalc.unreachable}</span> {readyCalc.unreachable === 1 ? 'number is' : 'numbers are'} flagged unreachable by the carrier.{/if}
          {#if (readyCalc.answered > 0 || readyCalc.optedOut > 0 || readyCalc.unreachable > 0) && readyCalc.dupes > 0}{' '}{/if}
          {#if readyCalc.dupes > 0}{readyCalc.dupes} more {readyCalc.dupes === 1 ? 'row shares' : 'rows share'} those numbers — one text per person.{/if}
          {#if readyCalc.dupes > 0 && readyCalc.noPhone > 0}{' '}{/if}
          {#if readyCalc.noPhone > 0}{readyCalc.noPhone} {readyCalc.noPhone === 1 ? 'row has' : 'rows have'} no textable number on file — open {readyCalc.noPhone === 1 ? 'it' : 'them'} to add one.{/if}
        </p>
      {/if}
      <!-- THE COVENANT, on the surface that sends the most texts. It is a
           selling point, not a disclaimer: nothing here has ever fired on its
           own and nothing here ever will. -->
      {#if readyRows.length > 0}
        <p class="cq-head-note">Nothing sends until you press it.</p>
      {/if}
    </header>

    {#if queueCount === 0}
      <!-- Cleared, not blank. And DEFERRED is not the same as cleared: rows
           sleeping off a snooze are still owed work, so an empty sheet that
           says "nothing to chase" over eight snoozed invoices is the one lie
           this surface could tell. Green dot only when the board is genuinely
           empty; amber when it's just quiet for now. -->
      <div class="cq-empty">
        <p class="cq-empty-msg">
          <span class="cq-empty-dot" class:resting={snoozedCount > 0} aria-hidden="true"></span>
          {snoozedCount > 0 ? 'Nothing to chase right now.' : 'Queue’s clear — nothing to chase.'}
        </p>
        {#if snoozedCount > 0}
          <p class="cq-empty-sub">
            {snoozedCount} {snoozedCount === 1 ? 'row is' : 'rows are'} snoozed and will come back on {snoozedCount === 1 ? 'its' : 'their'} own.
          </p>
        {/if}
        {#if nextUp}
          <p class="cq-empty-sub">
            {nextUp.n === 1 ? (nextUp.who ? nextUp.who + '’s invoice comes' : 'One invoice comes') : nextUp.n + ' invoices start coming'} up here {onDay(nextUp.on)} if still unpaid.
          </p>
        {/if}
        {#if chasedCount > 0}
          <p class="cq-empty-sub">
            {chasedCount} chased today. Anything still unresolved comes back tomorrow, one rung firmer.
          </p>
        {/if}
      </div>
    {:else}
      {#each groups as g (g.key)}
        <section class="cq-group">
          <!-- Group rule with a right-aligned aggregate: the money groups sum
               to the hero above, so the list proves its own headline. -->
          <header class="cq-rule">
            <span class="cq-rule-dot" style="--dot: {g.tone}" aria-hidden="true"></span>
            <span class="cq-rule-label">{g.label}</span>
            <span class="cq-rule-meta">{g.rows.length}{#if g.trimmed > 0}{' of '}{g.rows.length + g.trimmed}{/if}{#if g.money > 0}{' · '}{money(g.money)}{/if}</span>
          </header>
          {#if g.answered}
            <p class="cq-group-note">
              Their last message is newer than your last chase, or nobody has read it yet.
              Nothing in the batch goes to these rows.
            </p>
          {/if}
          <ul class="cq-list">
            {#each g.rows as row (row.key)}
              {@const seg = segByKey.get(row.key)}
              {@const link = chaseLinks.get(row.key)}
              <!-- THREE ZONES: [kind dot] [identity + the one fact — the only
                   zone that truncates, and the open target] [action rail].
                   The old row carried four controls (Open / Draft text /
                   check / kebab); the row body is now the "open", which
                   retires one button per row across the whole queue. -->
              <li class="cq-row">
                <!-- ONE DOT, AND IT MEANS "LATE". The gutter used to carry a
                     KIND colour (invoices red, quotes amber, regulars cobalt)
                     and the fact line a second, SLA dot — two dots per row
                     meaning two different things, the first of them a category
                     the word beside the name already states. The gutter now
                     holds the SLA dot alone; a row inside its window has none. -->
                <span class="cq-dot" data-sla={row.sla || null} aria-hidden="true"></span>
                <button
                  class="cq-main"
                  type="button"
                  title="Open {row.name}"
                  onclick={() => openRow(row)}
                >
                  <span class="cq-name-line">
                    <span class="cq-name">{row.name}</span>
                    <span class="cq-kind">{KIND_LABEL[row.kind]}</span>
                  </span>
                  <span class="cq-fact">
                    {#if row.sla}
                      <!-- The dot (in the gutter) is the visual signal; the same
                           sentence rides inside the row button's accessible name. -->
                      <span class="sr-only">{slaTitle(row)}.</span>
                    {/if}
                    <span class="cq-fact-text">
                      {row.fact}{#if row.touches > 0}<span class="cq-touchmeta">{' · '}touch {row.touches}{#if row.lastChasedAt}{' · '}last chased {fmtChased(row.lastChasedAt)}{/if}{#if row.rung >= FINAL_RUNG}{' · '}final notice{/if}</span>{/if}{#if link?.answered}<span class="cq-touchmeta cq-answered"><span aria-hidden="true">{' · '}replied {fmtWhenMs(link.inboundMs)}</span><span class="sr-only">. They replied {fmtWhenMs(link.inboundMs)}{link.unread > 0 ? ', unread' : ''} — read it before chasing.</span></span>{/if}{#if link?.reach?.blocked}<span class="cq-touchmeta flagged"><span aria-hidden="true">{' · '}opted out</span><span class="sr-only">. This number opted out of texts; the batch excludes it.</span></span>{:else if link?.reach?.dead}<span class="cq-touchmeta flagged"><span aria-hidden="true">{' · '}unreachable</span><span class="sr-only">. The carrier flagged this number unreachable; the batch excludes it.</span></span>{/if}{#if !row.phone}<span class="cq-touchmeta">{' · '}no phone</span>{:else if seg && (seg.segments > 1 || seg.encoding !== 'GSM-7')}<span class="cq-touchmeta" class:flagged={seg.encoding !== 'GSM-7'}><span aria-hidden="true">{' · '}sends as {seg.segments} texts{#if seg.encoding !== 'GSM-7'}{' (a curly quote or dash)'}{/if}</span><span class="sr-only">. This draft bills {seg.segments} SMS segment{seg.segments === 1 ? '' : 's'}{#if seg.encoding !== 'GSM-7'}, unicode encoding{/if}.</span></span>{/if}
                    </span>
                  </span>
                  <span class="cq-chev" aria-hidden="true"><Icon name="arrow-right" size={13} /></span>
                </button>
                <div class="cq-actions">
                  <!-- ONE BUTTON, THREE STATES, SAME SLOT — the rail never
                       grows or shifts, so nothing moves under the cursor.
                         replied     → read what they said (the only sane
                                       next move; drafting a chase at somebody
                                       who just answered is the defect)
                         opted out   → the reason, not a live draft button
                         otherwise   → the draft it always was
                       Named with the row like its mark-chased neighbour, so a
                       screen-reader user working down the queue can tell which
                       person each button is about. -->
                  {#if link?.answered}
                    <button
                      class="cq-btn cq-btn-draft"
                      type="button"
                      aria-label="Read {row.name}’s reply"
                      disabled={threadBusyKey === row.key}
                      onclick={() => openThread(row)}
                    >
                      <Icon name="messages" size={12} />
                      <span class="cq-btn-label">Read reply</span>
                    </button>
                  {:else if link?.reach?.blocked}
                    <span class="cq-blocked" title={link.reach.label}>
                      <Icon name="close" size={12} />
                      <span class="cq-btn-label">Opted out</span>
                    </span>
                  {:else}
                    <button class="cq-btn cq-btn-draft" type="button" aria-label="Open the conversation with {row.name} with this text drafted" onclick={() => draftText(row)}>
                      <Icon name="comms" size={12} />
                      <span class="cq-btn-label">Draft text</span>
                    </button>
                  {/if}
                  <button
                    class="cq-clear"
                    type="button"
                    aria-label="Mark {row.name} chased"
                    title={row.rung >= FINAL_RUNG
                      ? 'Mark chased — final notice logged, back in a week'
                      : 'Mark chased — back tomorrow, one rung firmer'}
                    disabled={busyKey === row.key}
                    onclick={() => markChased(row)}
                  >
                    <Icon name="check" size={13} />
                  </button>
                  <ActionMenu label="Snooze or mark dead" items={menuItems(row)} />
                </div>
              </li>
            {/each}
          </ul>
        </section>
      {/each}
    {/if}

    <!-- MARKED DEAD — the way back from a one-tap kill.
         Collapsed by default: this is a recovery drawer, not part of the
         morning's work. It exists so "Dead" stops being a decision with no
         second half — the undo toast covers the next seven seconds, this
         covers the next seven months. -->
    {#if deadRows.length > 0}
      <section class="cq-dead">
        <button
          class="cq-dead-toggle"
          type="button"
          aria-expanded={deadOpen}
          onclick={() => (deadOpen = !deadOpen)}
        >
          <span class="cq-dead-label">
            {deadRows.length} marked dead
          </span>
          <span class="cq-dead-hint">{deadOpen ? 'Hide' : 'Show'}</span>
        </button>
        {#if deadOpen}
          <ul class="cq-list">
            {#each deadRows as row (row.key)}
              <li class="cq-row">
                <span class="cq-dot" style="--dot: var(--ink-4)" aria-hidden="true"></span>
                <button
                  class="cq-main"
                  type="button"
                  title="Open {row.name}"
                  onclick={() => openRow(row)}
                >
                  <span class="cq-name-line">
                    <span class="cq-name">{row.name}</span>
                    <span class="cq-kind">{KIND_LABEL[row.kind]}</span>
                  </span>
                  <span class="cq-fact">
                    <span class="cq-fact-text">
                      {row.fact}{#if row.reason}<span class="cq-touchmeta">{' · '}{DEAD_REASON_LABEL[row.reason] || row.reason}</span>{/if}
                    </span>
                  </span>
                  <span class="cq-chev" aria-hidden="true"><Icon name="arrow-right" size={13} /></span>
                </button>
                <div class="cq-actions">
                  <button
                    class="cq-btn cq-btn-draft"
                    type="button"
                    aria-label="Put {row.name} back in the chase queue"
                    title="Put this back in the queue"
                    disabled={busyKey === 'revive:' + row.chaseKind + ':' + row.id}
                    onclick={() => reviveChase(row.chaseKind, row.id, row.name)}
                  >
                    <Icon name="arrow-left" size={12} />
                    <span class="cq-btn-label">Bring back</span>
                  </button>
                </div>
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    {/if}
  </div>
</Modal>

<style>
  /* CARBON — flat panel already supplied by Modal; this sheet composes
     open sections with hairline rules, no cards, no gradients. */
  .cq {
    display: flex;
    flex-direction: column;
    gap: var(--s-5);
  }

  /* ─── Header ─── */
  .cq-head {
    display: flex;
    flex-direction: column;
    gap: 0;
    padding-bottom: var(--s-5);
    border-bottom: 1px solid var(--line);
  }
  .cq-head-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
  }
  .cq-eyebrow {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-2);
    letter-spacing: 0.01em;
  }
  .cq-chased {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-xs);
    font-weight: 600;
    /* A check and words in ink, not green letters in a capsule. */
    color: var(--ink-1);
    border: none;
    border-radius: 0;
    padding: 3px 0;
  }
  .cq-chased :global(svg) { color: var(--ink-3); }
  /* Display family, not mono: this is a headline figure, and every other
     hero number in the app (dashboard, metrics, drills) is set in Geist
     display at 600 with tight tracking. One idiom for "this is the number". */
  .cq-hero {
    font-family: var(--font-display);
    font-size: var(--t-3xl);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    letter-spacing: -0.035em;
    line-height: 1.05;
    margin-top: var(--s-3);
  }
  .cq-hero-sub {
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-3);
    margin-top: 4px;
  }
  .cq-head-actions {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    flex-wrap: wrap;
    padding-top: var(--s-2);
  }
  .cq-head-note {
    margin: var(--s-2) 0 0;
    font-size: var(--t-xs);
    color: var(--ink-3);
    max-width: 52ch;
  }

  /* What the batch costs. Same register as the composer's counter: a fact in
     quiet ink, never a colour. `flagged` only lifts it one step up the ink
     ladder — a unicode draft is expensive, not dangerous, and red on this
     sheet is reserved for money that is actually owed. */
  .cq-seg {
    margin: var(--s-2) 0 0;
    font-size: var(--t-xs);
    font-weight: 500;
    line-height: 1.45;
    color: var(--ink-3);
    max-width: 52ch;
  }
  .cq-seg.flagged { color: var(--ink-2); }

  /* ─── Group rules — quiet hairline headers with counts ─── */
  .cq-group {
    display: flex;
    flex-direction: column;
  }
  .cq-rule {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    padding-bottom: var(--s-2);
    border-bottom: 1px solid var(--line);
  }
  .cq-rule-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--dot);
    flex-shrink: 0;
  }
  .cq-rule-label {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0.01em;
  }
  .cq-rule-meta {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    margin-left: auto;
    white-space: nowrap;
  }

  /* ─── Rows ─── */
  .cq-list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .cq-row {
    display: grid;
    grid-template-columns: 6px minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--s-3);
    padding: 0;
    border-bottom: 1px solid var(--line);
  }
  .cq-row:last-child { border-bottom: none; }

  .cq-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: transparent;
    flex-shrink: 0;
  }
  .cq-dot[data-sla="amber"] { background: var(--amber); }
  .cq-dot[data-sla="red"]   { background: var(--red); }
  /* The identity zone IS the open target — a full-height, full-width button
     with no chrome of its own until the pointer lands on it. */
  .cq-main {
    appearance: none;
    background: transparent;
    border: none;
    border-radius: var(--r-md);
    font: inherit;
    color: inherit;
    text-align: left;
    cursor: pointer;
    min-width: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr) 16px;
    align-items: center;
    column-gap: var(--s-2);
    row-gap: 3px;
    padding: var(--s-3) var(--s-2);
    margin-left: calc(-1 * var(--s-2));
    min-height: 56px;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .cq-main:hover { background: var(--fill-hover); }
    .cq-main:hover .cq-chev { color: var(--ink-2); transform: translateX(2px); }
  }
  .cq-main:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1px var(--accent-edge);
    background: var(--fill-hover);
  }
  .cq-chev {
    grid-row: 1 / span 2;
    grid-column: 2;
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    color: var(--ink-4);
    transition: color var(--d-fast) var(--ease-out), transform var(--d-fast) var(--ease-out);
  }
  .cq-name-line {
    grid-column: 1;
    display: flex;
    align-items: baseline;
    gap: var(--s-2);
    min-width: 0;
  }
  .cq-name {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cq-kind {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    flex-shrink: 0;
  }
  .cq-fact {
    grid-column: 1;
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  /* SLA aging dot — 14d amber, 30d red. Dots only, no text. */
  .cq-fact-text {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cq-touchmeta { color: var(--ink-3); }
  /* A draft that went unicode costs 70 characters a segment instead of 160.
     One step up the ink ladder, no colour: it is a price, not an alarm. */
  .cq-touchmeta.flagged { color: var(--ink-2); }
  /* "replied Tue" is the loudest fact a chase row can carry, so it is the one
     clause in the fact line that goes full ink. Still no colour — the group
     it sits in is already the signal. */
  .cq-touchmeta.cq-answered { color: var(--ink-0); font-weight: 600; }

  /* The answered group's one line of explanation, in the same quiet register
     as the header notes. */
  .cq-group-note {
    margin: 0 0 var(--s-2);
    padding: 0 var(--s-3);
    font-size: var(--t-xs);
    line-height: 1.5;
    color: var(--ink-3);
    max-width: 56ch;
  }

  /* Not a button — a stated refusal that occupies the draft button's slot so
     the action rail keeps its exact width and nothing shifts between rows.
     Same box as .cq-btn, no hover, no cursor: there is nothing to press. */
  .cq-blocked {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 6px 12px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    border: 1px dashed var(--line-2);
    border-radius: var(--r-md);
    white-space: nowrap;
  }

  /* ─── Row actions — quiet ghost controls, 10px radius ─── */
  .cq-actions {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    flex-shrink: 0;
  }
  .cq-btn {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 6px 12px;
    min-height: 32px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    transition:
      background var(--d-fast) var(--ease-out),
      border-color var(--d-fast) var(--ease-out),
      color var(--d-fast) var(--ease-out);
  }
  .cq-btn:hover {
    background: rgba(255,255,255,0.05);
    color: var(--ink-0);
  }
  .cq-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  /* Accent economy: this button repeats on every row, so it stays ink and
     only picks up cobalt on intent. The ONE standing cobalt control in this
     sheet is the batch send in the header. */
  .cq-btn-draft {
    color: var(--ink-2);
  }
  .cq-btn-draft:hover {
    background: var(--accent-fill);
    border-color: var(--accent-edge);
    color: var(--cwc-cobalt-2);
  }
  .cq-btn-sendall {
    color: var(--cwc-cobalt-2);
  }
  .cq-btn-sendall:hover:not(:disabled) {
    background: var(--accent-fill);
    border-color: var(--accent-edge);
    color: var(--cwc-cobalt-2);
  }
  .cq-clear {
    appearance: none;
    background: transparent;
    border: none;
    border-radius: var(--r-md);
    color: var(--ink-3);
    width: 32px;
    height: 32px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition:
      background var(--d-fast) var(--ease-out),
      color var(--d-fast) var(--ease-out);
  }
  .cq-clear:hover {
    background: rgba(255,255,255,0.05);
    color: var(--green);
  }
  .cq-clear:disabled {
    opacity: 0.5;
    cursor: default;
  }

  /* ─── Marked dead — the recovery drawer ───
     Hairline-topped, no card. It has to be findable and it must not compete
     with the queue above it, so the toggle is text-weight and the whole
     section sits a tone quieter than a live group rule. */
  .cq-dead {
    border-top: 1px solid var(--line);
    padding-top: var(--s-2);
  }
  .cq-dead-toggle {
    appearance: none;
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    background: none;
    border: none;
    padding: 8px var(--s-1);
    min-height: 44px;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    cursor: pointer;
    text-align: left;
    transition: color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .cq-dead-toggle:hover { color: var(--ink-1); }
  }
  .cq-dead-toggle:active { color: var(--ink-1); }
  .cq-dead-toggle:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; border-radius: var(--r-sm); }
  .cq-dead-label { min-width: 0; }
  .cq-dead-hint { color: var(--ink-2); flex: none; }

  /* ─── Empty state ─── */
  .cq-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--s-2);
    padding: var(--s-8) var(--s-4);
    text-align: center;
  }
  .cq-empty-msg {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    font-size: var(--t-base);
    font-weight: 600;
    color: var(--ink-1);
    margin: 0;
  }
  .cq-empty-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--green);
    flex: none;
  }
  /* Deferred, not done — the dot has to disagree with the green one, because
     it is the only thing distinguishing "finished" from "put off". */
  .cq-empty-dot.resting { background: var(--amber); }
  .cq-empty-sub {
    margin: 0;
    font-size: var(--t-sm);
    color: var(--ink-3);
    max-width: 42ch;
  }

  /* ─── Mobile 375px ───
     The action rail stays a RAIL — three 44px squares hugging the right edge
     on their own line — rather than three stretched full-width bars, so the
     row still reads as identity-then-actions at phone width. ─── */
  @media (max-width: 720px) {
    .cq-row {
      grid-template-columns: 6px minmax(0, 1fr);
      align-items: start;
      row-gap: var(--s-1);
    }
    /* The row is two lines tall on a phone, so the kind dot pins to the name
       line instead of centring across both. */
    .cq-dot { margin-top: 19px; }
    .cq-main { min-height: 52px; }
    .cq-actions {
      grid-column: 2;
      justify-content: flex-end;
      padding-bottom: var(--s-3);
    }
    .cq-btn {
      min-height: 44px;
      padding: 0 14px;
    }
    .cq-clear {
      width: 44px;
      height: 44px;
    }
    .cq-hero { font-size: var(--t-2xl); }
    .cq-head-actions { flex-wrap: wrap; }
    .cq-btn-sendall { flex: 0 1 auto; min-height: 44px; }
  }
</style>
