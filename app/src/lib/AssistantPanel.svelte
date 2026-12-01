<script>
  // THE ASSISTANT — CARBON skin. Two surfaces, one panel:
  //
  //   ANSWERS  A local answer engine that runs entirely off the live store.
  //            Nine questions Sam actually asks — who owes me money, what's
  //            on tomorrow, who hasn't booked in a while — each answered with
  //            real rows that open the right drill. No network, no key, no
  //            latency. This is the default surface because it always works.
  //
  //   CHAT     The agentic assistant, wired to the aiChat cloud function.
  //            That function is INERT until a real ANTHROPIC_API_KEY is set
  //            (owner task). Rather than pretend, we detect the un-keyed
  //            failure and say so in plain words — and point at Answers,
  //            which covers the read-side of what chat would have done.
  //
  // Chat mutations (createClient, scheduleJob, markPaid, ...) come back as
  // Confirm cards — user taps Confirm to actually execute. Reads execute
  // immediately. See lib/ai.svelte.js + functions/ai.js for the protocol.
  //
  // The Answers engine is READ-ONLY. Every derivation below is copied from
  // the surface that already owns it (ChaseQueue / Dashboard radar / DaySheet)
  // so this panel can never disagree with them about money or overdue-ness.
  //
  // HOW IT OPENS. Three ways, all of them AuthedRoot's — this file is fetched
  // BY the press, so it cannot be the thing that hears it:
  //   the disc         desktop only; below 960px the stylesheet hides it so a
  //                    phone carries ONE cobalt disc, not two stacked ones.
  //   Cmd/Ctrl+I       everywhere, unchanged.
  //   `assistant:open` a window CustomEvent. QuickAddFab's menu carries an
  //                    "Ask the assistant" row on a phone and dispatches it;
  //                    AuthedRoot listens. Neither imports the other, the same
  //                    rail 'open:daysheet' and 'open:chasequeue' already ride.
  // Each of those sets the bound `open` prop, and the disc stands down from
  // two body-class contracts the routes set: `comms-convo` (a conversation's
  // bottom-right button is Send) and `floating-bar` (a route has pinned its
  // own bar in the thumb corner).

  import { ai } from './ai.svelte.js';
  import { jobNoun } from './trades.js';
  import { store, canManage } from './store.svelte.js';
  import {
    money, daysSince, invoiceDue, todayISO, isoOffsetDays,
    relativeDay, fmtTime, displayCleaner, quoteValue, inDays } from './format.js';
  import {
    isInvoicePaid, isJobDone, normCleaner,
    avgGapDays, isClientOverdue, activeThresholds
  } from './pay.js';
  import { openJob, openClient, openInvoice, openQuote, openLead, openCleaner } from './drills.svelte.js';
  import { tick, untrack } from 'svelte';
  // The overlay kernel's stack + Tab trap. The panel keeps its OWN scroll
  // lock (a body class, deliberately — see the note on it below), so it takes
  // a stack ticket with lock:false: it joins the dismissal order without
  // taking a second scroll-lock ticket the kernel would have to balance.
  import { acquireSheet, isTopSheet, trapTab } from './Modal.svelte';
  import Icon from './Icon.svelte';

  // THE PARENT OWNS THE WAYS IN. AuthedRoot draws the desktop launcher disc,
  // listens for Cmd/Ctrl+I and for the `assistant:open` event the quick-add
  // menu fires on a phone, and mounts this file on the first of those — so 80
  // KB of panel and its stylesheet are not on the boot path of a login
  // screen. `open` is the parent's state, bound, so there is no second copy
  // to fall out of step with the disc's aria-expanded. Once mounted the panel
  // STAYS mounted for the session: a half-typed question, the chat thread and
  // the chat-reachability state survive a close exactly as they did when this
  // was an always-mounted overlay. Escape stays here, because Escape belongs
  // to whichever layer is on top and only this file knows if that is us.
  let { open = $bindable(false), fabEl = null } = $props();
  // CHAT IS OFFERED WHEN AI IS SWITCHED ON. aiChat (functions/assistant-fns.js)
  // answers a probe; until it says yes — no key on the deployment, or the
  // operator has paused AI — the assistant is Answers alone, and nothing on
  // screen mentions keys or servers.
  const CHAT_OFFERED = $derived(ai.configured === true);
  let mode      = $state('ask');       // 'ask' | 'chat'
  let input     = $state('');
  let textareaEl = $state(null);
  let scrollEl   = $state(null);
  let askScrollEl = $state(null);
  let askInputEl  = $state(null);
  let panelEl     = $state(null);
  // Whatever held focus when the panel opened. Below 960px this launcher has
  // no disc of its own, so `fabEl.focus()` on close is a no-op on a display:none
  // node and focus would fall to <body> — the reader loses their place. The
  // phone opens this panel from the quick-add menu, and ActionMenu returns
  // focus to that disc BEFORE it runs the row, so this captures exactly the
  // control the operator came from. Plain let: nothing renders off it.
  let opener = null;
  let attachedImages = $state([]); // [{ dataUrl, name, size }]
  let dragging  = $state(false);

  // Only admins/owners/sales get the assistant (server enforces chat too).
  const visible = $derived(canManage());

  // ─────────────────────────────────────────────────────────────────────────
  // Chat reachability — honest, not hopeful.
  // 'unknown' until we've tried; 'live' once a reply lands; 'offline' when the
  // failure reads as a missing/rejected API key. Remembered for the tab so a
  // reopen doesn't re-advertise a box we already know is dead.
  // ─────────────────────────────────────────────────────────────────────────
  const CHAT_STATE_KEY = 'cwc_ai_chat_state_v1';
  function loadChatState() {
    try { return sessionStorage.getItem(CHAT_STATE_KEY) || 'unknown'; } catch (_) { return 'unknown'; }
  }
  function saveChatState(v) {
    try { sessionStorage.setItem(CHAT_STATE_KEY, v); } catch (_) {}
  }
  let chatState = $state(loadChatState());

  // The un-keyed signature: the function's own guard message, or Anthropic's
  // 401 coming back through the 500 the function wraps it in.
  const NO_KEY_RE = /ANTHROPIC_API_KEY|not configured|api[\s_-]?key|authentication_error|invalid x-api-key|\b401\b/i;

  // Ask the function once whether chat is switched on, the first time the
  // panel opens — the honest state before anyone types a word.
  $effect(() => {
    if (!open) return;
    ai.probe().then((on) => {
      const next = on ? (chatState === 'offline' ? 'unknown' : chatState) : 'offline';
      if (next !== chatState) { chatState = next; saveChatState(next); }
    });
  });

  $effect(() => {
    const err = ai.error;
    if (!err) return;
    if (NO_KEY_RE.test(String(err)) && chatState !== 'offline') {
      chatState = 'offline';
      saveChatState('offline');
    }
  });
  $effect(() => {
    const n = ai.messages.length;
    if (n === 0) return;
    const last = ai.messages[n - 1];
    // A real assistant turn (not one of our locally-pushed outcome notes)
    // proves the key is live.
    if (last?.role === 'assistant' && !last.cancelled && !last.confirmedAction && chatState !== 'live') {
      chatState = 'live';
      saveChatState('live');
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // THE ANSWER ENGINE
  // ─────────────────────────────────────────────────────────────────────────
  const today     = $derived(todayISO());
  const tomorrow  = $derived(isoOffsetDays(today, 1));
  const clientById = $derived(new Map((store.clients || []).map(c => [c.id, c])));

  function plural(n, one, many) { return n === 1 ? one : (many || one + 's'); }

  // Minutes-from-midnight sort key; undated/blank times sink to the bottom.
  function timeKey(t) {
    const [h, m] = String(t || '').split(':');
    const hh = parseInt(h, 10);
    const mm = parseInt(m, 10);
    if (!Number.isFinite(hh)) return 99999;
    return hh * 60 + (Number.isFinite(mm) ? mm : 0);
  }

  // Open a record and get out of the way. The panel and the drills share the
  // --z-modal tier, so the panel MUST close or it sits on top of the thing it
  // just opened. `restore: false` — focus belongs to the drill now, not the FAB.
  function go(fn) {
    close(false);
    fn();
  }

  // One job → one row. Shared by today / tomorrow / week / unconfirmed.
  function jobRow(j, { showDay = false } = {}) {
    const c = j.clientId != null ? clientById.get(j.clientId) : null;
    const done = isJobDone(j);
    const bits = [];
    if (showDay) bits.push(relativeDay(j.date));
    bits.push(fmtTime(j.time) || 'no time set');
    bits.push(displayCleaner(j.cleaner) || 'unassigned');
    const amt = Number(j.total) || 0;
    return {
      key: 'job:' + j.id,
      title: c?.name || j.clientName || j.service || 'Job',
      meta: bits.join(' · '),
      right: amt > 0 ? money(amt) : '',
      tone: done ? 'green' : null,
      _amt: amt,
      _done: done,
      open: () => go(() => openJob(j.id))
    };
  }

  function jobsOn(iso, opts) {
    return (store.jobs || [])
      .filter(j => j.date === iso)
      .sort((a, b) => timeKey(a.time) - timeKey(b.time))
      .map(j => jobRow(j, opts));
  }

  function dayAnswer(iso, label) {
    const rows = jobsOn(iso);
    const total = rows.reduce((s, r) => s + r._amt, 0);
    const done  = rows.filter(r => r._done).length;
    if (rows.length === 0) {
      return { headline: 'Nothing booked', sub: `${label} is clear.`, rows: [] };
    }
    const parts = [`${money(total)} on the board`];
    if (done > 0) parts.push(`${done} already done`);
    return {
      headline: `${rows.length} ${plural(rows.length, 'job')}`,
      sub: parts.join(' · '),
      rows
    };
  }

  // ── Money · unpaid invoices. Amount is invoiceDue() — the same rule the AR
  //    KPIs, the chase queue and the customer share links use.
  function answerOwed() {
    const rows = [];
    let total = 0;
    for (const inv of (store.invoices || [])) {
      if (isInvoicePaid(inv)) continue;
      const due = invoiceDue(inv);
      if (due <= 0) continue;
      const age = daysSince(inv.date);
      const c = inv.clientId != null ? clientById.get(inv.clientId) : null;
      const name = c?.name || inv.billToName || ('Invoice #' + (inv.num ?? inv.id));
      total += due;
      rows.push({
        key: 'inv:' + (inv.id ?? inv.num),
        title: name,
        meta: `#${inv.num ?? inv.id} · ${Number.isFinite(age) ? inDays(age) + ' old' : 'no date'}`,
        right: money(due),
        tone: Number.isFinite(age) ? (age >= 30 ? 'red' : age >= 14 ? 'amber' : null) : null,
        _amt: due,
        open: () => go(() => openInvoice(inv.id))
      });
    }
    rows.sort((a, b) => b._amt - a._amt);
    if (rows.length === 0) {
      return { headline: 'Nothing outstanding', sub: 'Every invoice on the book is paid.', rows: [] };
    }
    const old = rows.filter(r => r.tone === 'red').length;
    return {
      headline: money(total),
      sub: `${rows.length} unpaid ${plural(rows.length, 'invoice')}${old ? ` · ${old} past 30 days` : ''}`,
      rows
    };
  }

  // ── Book · regulars whose cadence has lapsed with nothing on the calendar.
  //    Same single-pass bucketing + avgGapDays/isClientOverdue thresholds as
  //    the dashboard radar and the chase queue, so all three agree.
  function answerRebook() {
    const doneByClient = new Map();
    const hasUpcoming  = new Set();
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
    const rows = [];
    for (const c of (store.clients || [])) {
      if (c?.type === 'lead') continue;
      if (hasUpcoming.has(c.id)) continue;
      const dates = doneByClient.get(c.id);
      if (!dates || dates.length < 2) continue;
      const avgGap = avgGapDays(dates);
      if (!avgGap) continue;
      const lastDate = dates.reduce((mx, d) => d > mx ? d : mx, '');
      const sinceLast = daysSince(lastDate + 'T12:00:00');
      if (!isClientOverdue(sinceLast, avgGap)) continue;
      const over = sinceLast - avgGap;
      rows.push({
        key: 'client:' + c.id,
        title: c.name || 'Client #' + c.id,
        meta: `${inDays(sinceLast)} since the last ${jobNoun()} · usually every ${inDays(avgGap)}`,
        right: `${inDays(over)} over`,
        tone: over > avgGap ? 'red' : 'amber',
        _amt: sinceLast,
        open: () => go(() => openClient(c.id))
      });
    }
    rows.sort((a, b) => b._amt - a._amt);
    if (rows.length === 0) {
      return { headline: 'Everyone is current', sub: 'No regular is past their usual rhythm.', rows: [] };
    }
    const capped = rows.slice(0, 12);
    return {
      headline: `${rows.length} ${plural(rows.length, 'regular')} due`,
      sub: rows.length > capped.length
        ? `Showing the ${capped.length} furthest past their rhythm.`
        : 'Past their own rhythm, nothing on the books.',
      rows: capped
    };
  }

  // ── Pipeline · quotes sent or viewed with no decision, by value.
  function answerQuotes() {
    const rows = [];
    let total = 0;
    for (const q of (store.quotes || [])) {
      const s = String(q.status || '').toLowerCase();
      if (s !== 'sent' && s !== 'viewed') continue;
      // format.quoteValue is THE precedence for what a proposal is worth
      // (override → stamped grand → computed from the lines). This used to
      // hand-roll `Number(q.grand) || Number(q.totalOverride) || 0`, which
      // reads $0 for a quote whose grand was never stamped — and `val <= 0`
      // then dropped it out of this answer entirely.
      const val = quoteValue(q);
      if (val <= 0) continue;
      const c = q.clientId != null ? clientById.get(Number(q.clientId)) : null;
      const name = q.contactName || q.clientName || c?.name || ('Quote #' + (q.num ?? q.id));
      const age = daysSince(q.sentAt || q.date);
      total += val;
      rows.push({
        key: 'quote:' + (q.id ?? q.num),
        title: name,
        meta: `${Number.isFinite(age) ? 'sent ' + inDays(age) + ' ago' : 'sent'} · ${s === 'viewed' ? 'viewed, no reply' : 'not opened yet'}`,
        right: money(val),
        tone: Number.isFinite(age) && age >= 21 ? 'amber' : null,
        _amt: val,
        open: () => go(() => openQuote(q.id))
      });
    }
    rows.sort((a, b) => b._amt - a._amt);
    if (rows.length === 0) {
      return { headline: 'No open quotes', sub: 'Nothing is waiting on a customer decision.', rows: [] };
    }
    return {
      headline: money(total),
      sub: `${rows.length} open ${plural(rows.length, 'quote')} awaiting a yes or no`,
      rows
    };
  }

  // ── Pipeline · leads with no touch in STALE_LEAD_DAYS+.
  function answerLeads() {
    const rows = [];
    for (const l of (store.leads || [])) {
      const stage = String(l.status || 'new').toLowerCase();
      if (stage === 'booked' || stage === 'lost') continue;
      const age = daysSince(l.lastContacted || l.createdAt);
      if (!Number.isFinite(age) || age < activeThresholds().staleLeadDays) continue;
      rows.push({
        key: 'lead:' + l.id,
        title: l.name || l.phone || 'Lead',
        meta: `${inDays(age)} since you were in touch · ${stage}`,
        right: '',
        tone: age >= 21 ? 'red' : age >= 14 ? 'amber' : null,
        _amt: age,
        open: () => go(() => openLead(l.id))
      });
    }
    rows.sort((a, b) => b._amt - a._amt);
    if (rows.length === 0) {
      return { headline: 'Pipeline is warm', sub: `No lead has gone ${activeThresholds().staleLeadDays}+ days without a touch.`, rows: [] };
    }
    return {
      headline: `${rows.length} going cold`,
      sub: `No contact in ${activeThresholds().staleLeadDays}+ days.`,
      rows
    };
  }

  // ── Day-of · tomorrow's jobs that nobody has confirmed yet.
  function answerUnconfirmed() {
    const rows = (store.jobs || [])
      .filter(j => j.date === tomorrow && !isJobDone(j) && j.status !== 'confirmed')
      .sort((a, b) => timeKey(a.time) - timeKey(b.time))
      .map(j => {
        const r = jobRow(j);
        r.tone = 'amber';
        return r;
      });
    const booked = (store.jobs || []).filter(j => j.date === tomorrow).length;
    if (booked === 0) {
      return { headline: 'Nothing booked', sub: 'Tomorrow is clear — nothing to confirm.', rows: [] };
    }
    if (rows.length === 0) {
      return { headline: 'All confirmed', sub: `All ${booked} of tomorrow's ${plural(booked, 'job')} are confirmed.`, rows: [] };
    }
    return {
      headline: `${rows.length} unconfirmed`,
      sub: `of ${booked} booked for tomorrow`,
      rows
    };
  }

  // ── Crew · who is out today, and what they're carrying.
  function answerCrew() {
    const byKey = new Map();
    for (const j of (store.jobs || [])) {
      if (j.date !== today) continue;
      const key = normCleaner(j.cleaner);
      const label = displayCleaner(j.cleaner) || 'Unassigned';
      let e = byKey.get(key || '');
      if (!e) byKey.set(key || '', e = { key, label, n: 0, done: 0, amt: 0 });
      e.n += 1;
      e.amt += Number(j.total) || 0;
      if (isJobDone(j)) e.done += 1;
    }
    const rows = [...byKey.values()]
      .sort((a, b) => b.n - a.n)
      .map(e => ({
        key: 'crew:' + (e.key || 'none'),
        title: e.label,
        meta: `${e.n} ${plural(e.n, 'job')} · ${e.done} done`,
        right: e.amt > 0 ? money(e.amt) : '',
        tone: e.key ? (e.done === e.n ? 'green' : null) : 'amber',
        _amt: e.n,
        open: e.key ? () => go(() => openCleaner(e.key)) : null
      }));
    if (rows.length === 0) {
      return { headline: 'Nobody is out', sub: 'No jobs on the board today.', rows: [] };
    }
    const heads = rows.filter(r => r.key !== 'crew:none').length;
    return {
      headline: `${heads} ${plural(heads, 'person', 'people')} out`,
      sub: `${rows.reduce((s, r) => s + r._amt, 0)} jobs across the day`,
      rows
    };
  }

  // ── Schedule · the rest of the week, day by day.
  function answerWeek() {
    const rows = [];
    let total = 0;
    for (let d = 1; d <= 7; d++) {
      const iso = isoOffsetDays(today, d);
      for (const r of jobsOn(iso, { showDay: true })) {
        total += r._amt;
        rows.push(r);
      }
    }
    if (rows.length === 0) {
      return { headline: 'Next 7 days are clear', sub: 'Nothing booked between tomorrow and next week.', rows: [] };
    }
    return {
      headline: `${rows.length} ${plural(rows.length, 'job')}`,
      sub: `${money(total)} booked over the next 7 days`,
      rows
    };
  }

  // The catalogue. `kw` is match fodder for typed questions — deliberately
  // over-inclusive; a wrong answer is cheap here, a dead end is not.
  const ANSWERS = [
    { id: 'owed',        group: 'Money',    q: 'Who owes me money?',
      kw: 'owe owes owed money outstanding unpaid receivable invoice invoices balance due collect cash ar' },
    { id: 'quotes',      group: 'Money',    q: 'Which quotes are still open?',
      kw: 'quote quotes open sent pending estimate estimates decision waiting proposal' },
    { id: 'today',       group: 'Schedule', q: "What's on today?",
      kw: 'today now board schedule jobs day today\'s current' },
    { id: 'tomorrow',    group: 'Schedule', q: "What's on tomorrow?",
      kw: 'tomorrow next day schedule jobs morning' },
    { id: 'week',        group: 'Schedule', q: "What's on the next 7 days?",
      kw: 'week upcoming next seven days ahead coming schedule forecast' },
    { id: 'unconfirmed', group: 'Schedule', q: "What's not confirmed for tomorrow?",
      kw: 'confirm confirmed unconfirmed tomorrow reminder remind text night before' },
    { id: 'crew',        group: 'Crew',     q: "Who's working today?",
      kw: 'crew cleaner cleaners working who team staff out today assigned' },
    { id: 'rebook',      group: 'Book',     q: "Who hasn't booked in a while?",
      kw: 'rebook lapsed overdue regular regulars stale client clients while due cadence rhythm dormant follow up' },
    { id: 'leads',       group: 'Book',     q: 'Which leads are going cold?',
      kw: 'lead leads cold stale new inquiry inquiries enquiry follow up chase pipeline' }
  ];

  const RUNNERS = {
    owed:        answerOwed,
    quotes:      answerQuotes,
    today:       () => dayAnswer(today, 'Today'),
    tomorrow:    () => dayAnswer(tomorrow, 'Tomorrow'),
    week:        answerWeek,
    unconfirmed: answerUnconfirmed,
    crew:        answerCrew,
    rebook:      answerRebook,
    leads:       answerLeads
  };

  const GROUPS = $derived.by(() => {
    const out = [];
    for (const a of ANSWERS) {
      let g = out.find(x => x.label === a.group);
      if (!g) out.push(g = { label: a.group, items: [] });
      g.items.push(a);
    }
    return out;
  });

  // ── Ask state ──────────────────────────────────────────────────────────
  let askQuery  = $state('');
  let selectedId = $state(null);
  let noMatch   = $state(null);   // the query string we couldn't place

  const selected = $derived(selectedId ? ANSWERS.find(a => a.id === selectedId) || null : null);
  const answer   = $derived.by(() => (selected ? RUNNERS[selected.id]() : null));

  // Word-overlap scorer. Longer matched words weigh more, so "who owes me
  // money" beats a stray "who" hit on "who's working today".
  // Question words carry no meaning here: every question in the list starts
  // with one, so "what is the weather on mars" scored "what" + "the" against
  // "What's on the next 7 days?" and got answered with the schedule.
  const STOP = new Set(['what', "what's", 'whats', 'the', 'who', "who's", 'whos', 'are', 'and', 'for',
    'any', 'how', 'has', 'have', 'was', 'were', 'you', 'your', 'there', 'this', 'that', 'with',
    'which', 'does', 'did', 'can', 'get', 'all', 'show', 'tell', 'list', 'give', 'about', 'from',
    'much', 'many', 'still', 'going', 'been', 'will', 'want', 'need', 'know', 'please']);
  function matchAnswer(q) {
    const words = String(q).toLowerCase().split(/[^a-z0-9']+/).filter(w => w.length >= 3 && !STOP.has(w));
    if (words.length === 0) return null;
    let best = null;
    let bestScore = 0;
    let bestHits = 0;
    for (const a of ANSWERS) {
      const hay = (a.q + ' ' + a.kw).toLowerCase();
      let score = 0;
      let hits = 0;
      for (const w of words) if (hay.includes(w)) { score += w.length; hits++; }
      if (score > bestScore) { bestScore = score; bestHits = hits; best = a; }
    }
    // Two gates. Enough matched letters that a stray short word isn't a match,
    // AND enough of the sentence accounted for that we don't confidently answer
    // a question we mostly didn't understand — "book a flight to Lisbon" hits
    // "rebook" on four letters and would otherwise sail through.
    if (bestScore < 4) return null;
    if (bestHits / words.length < 0.4) return null;
    return best;
  }

  function pickAnswer(a) {
    selectedId = a.id;
    noMatch = null;
    askQuery = '';
    tick().then(() => { if (askScrollEl) askScrollEl.scrollTop = 0; });
  }

  function askSubmit(e) {
    e?.preventDefault();
    const q = askQuery.trim();
    if (!q) return;
    const m = matchAnswer(q);
    if (m) { pickAnswer(m); return; }
    noMatch = q;
    selectedId = null;
    tick().then(() => { if (askScrollEl) askScrollEl.scrollTop = 0; });
  }

  function backToCatalogue() {
    selectedId = null;
    noMatch = null;
    tick().then(() => { askInputEl?.focus?.(); });
  }

  // Hand an unmatched question to the chat box, prefilled.
  function handToChat(q) {
    setMode('chat');
    input = q;
    tick().then(() => {
      autoGrow();
      textareaEl?.focus?.();
      textareaEl?.setSelectionRange?.(textareaEl.value.length, textareaEl.value.length);
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Panel open / close / focus
  // ─────────────────────────────────────────────────────────────────────────
  const MODE_KEY = 'cwc_ai_mode_v1';
  function setMode(m) {
    if (m === 'chat' && !CHAT_OFFERED) m = 'ask';
    mode = m;
    dragging = false;   // a drop target that no longer exists can't stay lit
    try { sessionStorage.setItem(MODE_KEY, m); } catch (_) {}
  }

  function isDesktop() {
    return typeof window !== 'undefined' && window.matchMedia('(min-width: 721px)').matches;
  }

  // Runs when the parent flips `open` true — including on the very first
  // mount, which is the press that fetched this chunk. Same body the old
  // in-file toggle() ran: remember the launcher to hand focus back to, pick
  // the surface, then put focus inside the dialog.
  function onOpened() {
    try {
      const a = document.activeElement;
      opener = (a && a !== document.body && typeof a.focus === 'function') ? a : null;
    } catch (_) { opener = null; }
    // A known-dead chat box is never the right thing to land on.
    let saved = 'ask';
    try { saved = sessionStorage.getItem(MODE_KEY) || 'ask'; } catch (_) {}
    mode = (chatState === 'offline' || !CHAT_OFFERED) ? 'ask' : saved;
    tick().then(() => {
      if (mode === 'chat') scrollToBottom();
      // Focus must land INSIDE the dialog or the trap has nothing to hold and
      // Tab walks straight out into the page behind the backdrop. On mobile we
      // focus the panel itself — focusing a text field there throws the soft
      // keyboard over the sheet before the user has read a word of it.
      if (isDesktop()) {
        (mode === 'chat' ? textareaEl : askInputEl)?.focus?.();
      } else {
        panelEl?.focus?.();
      }
    });
  }

  // Runs when the parent flips `open` false. BOTH edges have to live here,
  // not just the opening one: the parent owns the disc and Cmd/Ctrl+I now, so
  // a close can arrive as a bare `open = false` that never passes through
  // close() below. Without this, Cmd/Ctrl+I-to-close left focus on a node
  // that had just been removed and a keyboard user landed on <body> — the
  // exact "reader loses their place" failure the fabEl note above exists for.
  function onClosed() {
    dragging = false;
    // Closing to get out of a drill's way hands focus to the drill, not back
    // to the launcher (see go()).
    const restore = !skipRestore;
    skipRestore = false;
    if (!restore) return;
    // Focus returns to the launcher that opened it. getClientRects(), not
    // offsetParent: this disc is position:fixed, so offsetParent is null even
    // when it is on screen. An empty rect list is the honest test for the
    // display:none the phone band paints on it.
    tick().then(() => {
      const back = (fabEl && fabEl.getClientRects().length) ? fabEl : opener;
      back?.focus?.();
    });
  }

  // Edge-triggered on the prop, not level-triggered: re-running the focus
  // dance on an unrelated re-render would yank the caret out of the composer.
  let wasOpen = false;
  let skipRestore = false;
  $effect(() => {
    const now = open;
    if (now === wasOpen) return;
    wasOpen = now;
    untrack(() => (now ? onOpened() : onClosed()));
  });

  // Every in-panel route out — the ×, the backdrop, Escape, go() — lands
  // here. It only flips the flag; the edge effect above does the work, so the
  // parent's disc and chord take exactly the same path.
  function close(restore = true) {
    if (!open) return;
    skipRestore = !restore;
    open = false;
  }

  function scrollToBottom() {
    if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;
  }
  // Don't yank a reader who has scrolled up to re-read an earlier turn.
  function nearBottom() {
    if (!scrollEl) return true;
    return scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 140;
  }

  // Escape belongs to whoever is on TOP — unconditional, one press closed
  // this panel AND any kernel layer a drill had opened over it. It stays in
  // this file because only this file holds the stack ticket that answers
  // "am I the top layer". Cmd/Ctrl+I is AuthedRoot's: the chord has to work
  // before this chunk exists.
  $effect(() => {
    function onGlobalKey(e) {
      if (!visible) return;
      if (e.key === 'Escape' && open && isTopSheet(sheetToken)) close();
    }
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  });

  // Stack ticket only — the scroll lock below is this component's own, so
  // lock:false keeps the kernel's counter honest.
  let sheetToken = $state(null);
  $effect(() => {
    if (!open || typeof window === 'undefined') return;
    const sheet = acquireSheet({ lock: false });
    sheetToken = sheet.token;
    return () => { sheetToken = null; sheet.release(); };
  });

  // Focus trap. Without it, Tab from the composer walks into the page behind
  // an opaque backdrop — the user is typing into a control they can't see.
  // The kernel's trapTab replaces the hand-rolled querySelectorAll this used
  // to run: focusablesIn() filters by getClientRects() plus aria-hidden and
  // inert subtrees, so Tab can no longer land on a control inside the
  // collapsed surface (the ask catalogue while chat is showing, and back),
  // and it reclaims focus that has fallen out onto the page behind.
  function onPanelKeydown(e) {
    if (e.key !== 'Tab' || !panelEl) return;
    trapTab(e, panelEl);
  }

  // Body scroll lock. Deliberately a CLASS on <body>, not an inline style on
  // <html>: the shared Modal locks <html> with its own counter, and two
  // components writing the same inline property is how a drill ends up with a
  // scrollable page behind it. Different element, no collision.
  $effect(() => {
    if (typeof document === 'undefined' || !open) return;
    document.body.classList.add('ai-panel-locked');
    return () => document.body.classList.remove('ai-panel-locked');
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Chat composer
  // ─────────────────────────────────────────────────────────────────────────
  async function onSubmit(e) {
    e?.preventDefault();
    const text = input.trim();
    const imgs = attachedImages.slice();
    if (!text && imgs.length === 0) return;
    if (ai.busy) return;
    input = '';
    attachedImages = [];
    if (textareaEl) textareaEl.style.height = '';
    // Kick the send, then scroll immediately so the user bubble + thinking
    // tile are in view while the round-trip runs — not only after it lands.
    const inFlight = ai.send(text, imgs.map(i => i.dataUrl));
    await tick();
    scrollToBottom();
    await inFlight;
    await tick();
    scrollToBottom();
  }

  function onKey(e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      onSubmit(e);
    }
  }

  // Composer grows with the draft up to its 180px rail, then scrolls.
  function autoGrow() {
    if (!textareaEl) return;
    textareaEl.style.height = 'auto';
    textareaEl.style.height = Math.min(textareaEl.scrollHeight, 180) + 'px';
  }

  // Image paste — listens on the textarea. Convert blob → data URL, push to
  // attachedImages. Max 4 per turn so we don't blow context.
  function onPaste(e) {
    const items = (e.clipboardData || e.originalEvent?.clipboardData)?.items;
    if (!items) return;
    for (const it of items) {
      if (it.kind === 'file' && /^image\//.test(it.type)) {
        const file = it.getAsFile();
        if (!file) continue;
        if (attachedImages.length >= 4) { break; }
        const reader = new FileReader();
        reader.onload = () => {
          attachedImages.push({ dataUrl: String(reader.result), name: file.name || 'screenshot.png', size: file.size });
        };
        reader.readAsDataURL(file);
      }
    }
  }

  // Drag-drop on the panel — same handling as paste. Chat only; dropping an
  // image on the Answers surface has nowhere to go. We still preventDefault on
  // both surfaces: without it the browser navigates the whole app away to the
  // dropped file, which on a PWA is a genuinely destructive miss.
  function onDragOver(e) {
    e.preventDefault();
    if (mode === 'chat') dragging = true;
  }
  function onDragLeave(e) { e.preventDefault(); dragging = false; }
  function onDrop(e) {
    e.preventDefault();
    dragging = false;
    if (mode !== 'chat') return;
    const files = e.dataTransfer?.files || [];
    for (const f of files) {
      if (!/^image\//.test(f.type)) continue;
      if (attachedImages.length >= 4) break;
      const reader = new FileReader();
      reader.onload = () => {
        attachedImages.push({ dataUrl: String(reader.result), name: f.name || 'image.png', size: f.size });
      };
      reader.readAsDataURL(f);
    }
  }

  function detachImage(idx) {
    attachedImages.splice(idx, 1);
  }

  async function confirmPreview(id) {
    const stick = nearBottom();
    const out = await ai.confirmAction(id);
    if (out?.message) {
      const { toast } = await import('./toast.svelte.js');
      toast.success(out.message, out.open ? { actionLabel: 'Open', action: () => { open = false; out.open(); } } : {});
    }
    await tick();
    if (stick) scrollToBottom();
  }
  function cancelPreview(id) {
    ai.cancelPreview(id);
  }

  // Helper — pull the text out of an assistant message's structured content.
  function textOf(msg) {
    return (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
  }
  function linesOf(msg) {
    return textOf(msg).split('\n').filter(l => l.trim().length > 0);
  }
  function imagesOf(msg) {
    return (msg.content || []).filter(b => b.type === 'image').map(b => {
      const src = b.source || {};
      return src.type === 'base64' ? `data:${src.media_type};base64,${src.data}` : null;
    }).filter(Boolean);
  }

  // "schedule_job" → "Schedule job" — action names read as sentences, not code.
  function sentence(s) {
    const t = String(s || '').replace(/_/g, ' ').trim();
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
  }

  // Confirmed/cancelled actions arrive from the store as glyph-prefixed text
  // ("✓ …" / "✗ Cancelled: …"). Rendered here as quiet system notes — tone
  // lives in the dot, the glyph is stripped from display. Store text is
  // untouched, so the model still sees the outcome in the thread.
  function noteParts(msg) {
    const t = textOf(msg).replace(/^[✓✗]\s*/, '');
    if (msg.cancelled) return { label: 'Cancelled', body: t.replace(/^Cancelled:\s*/i, '') };
    return { label: 'Done', body: t };
  }

  const statusLabel = $derived(
    ai.busy ? 'Thinking…' :
    mode === 'ask' ? 'Reading your live book' :
    chatState === 'offline' ? 'Chat not connected' :
    'Ready'
  );
</script>

{#if visible && open}
    <!-- Backdrop. A <button> so the click handler is legitimate, but taken out
         of the tab order and hidden from AT — Esc and the × are the real
         affordances; a full-viewport "Close" button in the trap is noise. -->
    <button class="ai-backdrop" type="button" tabindex="-1" aria-hidden="true" onclick={() => close()}></button>

    <!-- A plain <div role="dialog">, matching the house Modal. <aside> carries
         an implicit `complementary` role that can't legally become a dialog. -->
    <div
      bind:this={panelEl}
      class="ai-panel"
      class:dragging
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-panel-title"
      tabindex="-1"
      onkeydown={onPanelKeydown}
      ondragover={onDragOver}
      ondragleave={onDragLeave}
      ondrop={onDrop}
    >
      <header class="ai-head">
        <div class="ai-head-id">
          <svg class="ai-glyph" viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="5" />
            <path d="M12 2v3M12 19v3M2 12h3M19 12h3" opacity="0.6" />
          </svg>
          <div class="ai-head-text">
            <h3 id="ai-panel-title">Assistant</h3>
            <p class="ai-status" data-tone={ai.busy ? 'busy' : (mode === 'chat' && chatState === 'offline') ? 'off' : 'ok'}>
              <span class="ai-status-dot"></span>
              <span class="ai-status-text">{statusLabel}</span>
            </p>
          </div>
        </div>
        <div class="ai-head-actions">
          {#if mode === 'chat'}
            <button class="ai-icon-btn" type="button" onclick={() => ai.reset()} title="Clear conversation" aria-label="Clear conversation">
              <Icon name="trash" size={14} />
            </button>
          {/if}
          <button class="ai-icon-btn" type="button" onclick={() => close()} title="Close (Esc)" aria-label="Close assistant">
            <Icon name="close" size={16} />
          </button>
        </div>
      </header>

      <!-- Surface switch. Plain buttons with aria-pressed rather than a
           tablist: no roving-tabindex contract to get wrong, same meaning. -->
      {#if CHAT_OFFERED}
      <div class="ai-modes" role="group" aria-label="Assistant surface">
        <button type="button" class="ai-mode" class:on={mode === 'ask'} aria-pressed={mode === 'ask'} onclick={() => setMode('ask')}>
          Answers
        </button>
        <button type="button" class="ai-mode" class:on={mode === 'chat'} aria-pressed={mode === 'chat'} onclick={() => setMode('chat')}>
          Chat
          <!-- The dot's whole meaning used to live in a title tooltip, which
               is invisible to a keyboard and to a screen reader. The state is
               part of the button's accessible name now; the dot is decor. -->
          {#if chatState === 'offline'}<span class="ai-mode-dot" aria-hidden="true"></span><span class="sr-only">— not connected</span>{/if}
        </button>
      </div>
      {/if}

      {#if mode === 'ask'}
        <!-- ─── ANSWERS ─────────────────────────────────────────────────── -->
        <div class="ai-ask" bind:this={askScrollEl}>
          {#if answer && selected}
            <button class="ai-back" type="button" onclick={backToCatalogue}>
              <Icon name="arrow-left" size={12} /> All questions
            </button>
            <h4 class="ai-ask-q">{selected.q}</h4>
            <p class="ai-ask-headline">{answer.headline}</p>
            <p class="ai-ask-sub">{answer.sub}</p>

            {#if answer.rows.length > 0}
              <ul class="ai-rows">
                {#each answer.rows as r (r.key)}
                  <li>
                    {#if r.open}
                      <button class="ai-row" type="button" onclick={r.open}>
                        <span class="ai-row-dot" data-tone={r.tone || null}></span>
                        <span class="ai-row-main">
                          <span class="ai-row-title">{r.title}</span>
                          <span class="ai-row-meta">{r.meta}</span>
                        </span>
                        {#if r.right}<span class="ai-row-right num">{r.right}</span>{/if}
                      </button>
                    {:else}
                      <!-- No record behind it (unassigned work) — a fact, not a link. -->
                      <div class="ai-row static">
                        <span class="ai-row-dot" data-tone={r.tone || null}></span>
                        <span class="ai-row-main">
                          <span class="ai-row-title">{r.title}</span>
                          <span class="ai-row-meta">{r.meta}</span>
                        </span>
                        {#if r.right}<span class="ai-row-right num">{r.right}</span>{/if}
                      </div>
                    {/if}
                  </li>
                {/each}
              </ul>
            {/if}
          {:else if noMatch}
            <p class="ai-ask-headline">No local answer for that</p>
            <p class="ai-ask-sub">
              “{noMatch}” isn’t one of the questions this panel can work out on its own.
            </p>
            {#if !CHAT_OFFERED}
              <!-- Nothing to hand off to: the list below is the way on. -->
            {:else if chatState === 'offline'}
              <p class="ai-ask-note">
                <span class="ai-row-dot" data-tone="amber"></span>
                The full assistant would handle it, but it isn’t connected yet.
              </p>
            {:else}
              <button class="ai-btn ai-btn-primary ai-handoff" type="button" onclick={() => handToChat(noMatch)}>
                Ask the assistant instead
              </button>
            {/if}
            <p class="ai-ask-label">Or pick one of these</p>
            {@render catalogue()}
          {:else}
            <p class="ai-ask-headline">Ask the book a question</p>
            <p class="ai-ask-sub">
              Answered here and now, straight off your live data — no waiting, no connection needed.
              Every row opens the record behind it.
            </p>
            {@render catalogue()}
          {/if}
        </div>

        <form class="ai-input-row" onsubmit={askSubmit}>
          <div class="ai-input-wrap ai-ask-wrap">
            <span class="ai-ask-icon" aria-hidden="true"><Icon name="search" size={15} /></span>
            <input
              bind:this={askInputEl}
              bind:value={askQuery}
              class="ai-ask-input"
              type="text"
              autocomplete="off"
              autocapitalize="none"
              spellcheck="false"
              enterkeyhint="search"
              aria-label="Ask a question about your business"
              placeholder="Who owes me money?"
            />
            <button class="ai-send" type="submit" disabled={!askQuery.trim()} aria-label="Get answer">
              <Icon name="arrow-right" size={16} />
            </button>
          </div>
          <p class="ai-input-hint">Reads your live book · nothing leaves this device</p>
        </form>

      {:else}
        <!-- ─── CHAT ────────────────────────────────────────────────────── -->
        <div class="ai-thread" bind:this={scrollEl} role="log" aria-label="Conversation">
          {#if chatState === 'offline'}
            <!-- The honest state. No pretending, no spinner that never ends. -->
            <div class="ai-offline">
              <p class="ai-offline-head">
                <span class="ai-row-dot" data-tone="amber"></span>
                Chat isn’t available right now
              </p>
              <p class="ai-offline-body">
                Answers still works — your day, who owes you, who’s due — straight
                from your own book.
              </p>
              <button class="ai-btn ai-btn-primary" type="button" onclick={() => setMode('ask')}>
                Use Answers instead
              </button>
            </div>
          {/if}

          {#if ai.messages.length === 0}
            {#if chatState !== 'offline'}
              <div class="ai-empty">
                <p class="ai-empty-line">Ask anything about the business — or tell it what to do.</p>
                <p class="ai-empty-sub">“Who owes me over 30 days?” · “Book Priya for aeration Tuesday at 9” · “Move Friday to Monday” · “What did gutters make in September?” It can read a photo too. Nothing changes until you tap Confirm.</p>
              </div>
            {/if}
          {:else}
            {#each ai.messages as msg, idx (idx)}
              {@const imgs = imagesOf(msg)}
              {@const lines = linesOf(msg)}
              {#if msg.confirmedAction || msg.cancelled}
                <!-- Outcome note — quiet system row, tone as a dot. -->
                {@const note = noteParts(msg)}
                <div class="ai-note" data-ok={msg.confirmedAction ? '' : null}>
                  <span class="ai-note-dot"></span>
                  <span class="ai-note-label">{note.label}</span>
                  <span class="ai-note-body">{note.body}</span>
                </div>
              {:else}
                <div class="ai-msg" data-role={msg.role}>
                  {#if imgs.length > 0}
                    <div class="ai-msg-images">
                      {#each imgs as src, ii (ii)}
                        <img class="ai-msg-img" src={src} alt="Attached image {ii + 1}" />
                      {/each}
                    </div>
                  {/if}
                  {#if lines.length > 0}
                    <div class="ai-bubble" class:out={msg.role === 'user'}>
                      {#each lines as line, i (i)}
                        <p>{line}</p>
                      {/each}
                    </div>
                  {/if}
                  {#if msg.toolEvents && msg.toolEvents.length > 0}
                    <div class="ai-tool-trace">
                      {#each msg.toolEvents as te, i (i)}
                        <span class="ai-trace-chip" class:err={te.result?.error} class:prop={/^propose_/.test(te.name)} title={JSON.stringify(te.input || {}, null, 2)}>
                          <span class="ai-trace-dot"></span>
                          {sentence(te.name.replace(/^propose_/, ''))}
                        </span>
                      {/each}
                    </div>
                  {/if}
                </div>
              {/if}
            {/each}
          {/if}

          {#if ai.busy}
            <!-- Thinking — quiet inbound-voice tile, three breathing dots. -->
            <div class="ai-thinking" role="status" aria-label="Thinking">
              <i></i><i></i><i></i>
            </div>
          {/if}

          <!-- Pending confirm cards — rendered AT THE BOTTOM regardless of
               which message produced them, so the user sees the action and
               can decide. -->
          {#if ai.pendingPreviews.length > 0}
            {#each ai.pendingPreviews as p (p.id)}
              <div class="ai-preview">
                <div class="ai-preview-head">
                  <span class="ai-preview-tag">Confirm</span>
                  <span class="ai-preview-action">{sentence(p.action)}</span>
                </div>
                <p class="ai-preview-summary">{p.summary}</p>
                <div class="ai-preview-actions">
                  <button class="ai-btn ai-btn-primary" type="button" disabled={ai.busy} onclick={() => confirmPreview(p.id)}>
                    <Icon name="check" size={12} /> Confirm
                  </button>
                  <button class="ai-btn ai-btn-ghost" type="button" onclick={() => cancelPreview(p.id)}>
                    Cancel
                  </button>
                </div>
              </div>
            {/each}
          {/if}

          {#if ai.error}
            <div class="ai-error" role="alert">
              <strong>Couldn’t send · </strong>{ai.error}
              <button type="button" class="ai-error-x" onclick={() => ai.clearError()} aria-label="Dismiss error">×</button>
            </div>
          {/if}
        </div>

        <form class="ai-input-row" onsubmit={onSubmit}>
          {#if attachedImages.length > 0}
            <div class="ai-attach-strip">
              {#each attachedImages as a, i (i)}
                <span class="ai-attach-chip">
                  <Icon name="image" size={11} />
                  <span class="ai-attach-name">{a.name.slice(0, 24)}</span>
                  <button type="button" class="ai-attach-x" onclick={() => detachImage(i)} aria-label="Remove {a.name}">×</button>
                </span>
              {/each}
            </div>
          {/if}
          <div class="ai-input-wrap">
            <!-- Stays live while a round-trip runs — disabling would drop focus
                 (and the mobile keyboard); onSubmit guards the actual send. -->
            <textarea
              bind:this={textareaEl}
              bind:value={input}
              onkeydown={onKey}
              onpaste={onPaste}
              oninput={autoGrow}
              aria-label="Message the assistant"
              placeholder={attachedImages.length > 0 ? 'Anything to add about the attached image?' : 'Ask anything — or paste a screenshot.'}
              rows="2"
            ></textarea>
            <button class="ai-send" type="submit" disabled={ai.busy || (!input.trim() && attachedImages.length === 0)} aria-label="Send message">
              {#if ai.busy}
                <span class="ai-spin"></span>
              {:else}
                <Icon name="arrow-right" size={16} />
              {/if}
            </button>
          </div>
          <p class="ai-input-hint"><span>Enter to send</span> · <span>Shift+Enter for a new line</span> · <span>paste an image to attach</span></p>
        </form>
      {/if}
    </div>
{/if}

{#snippet catalogue()}
  <div class="ai-cat">
    {#each GROUPS as g (g.label)}
      <p class="ai-cat-label">{g.label}</p>
      <ul class="ai-cat-list">
        {#each g.items as a (a.id)}
          <li>
            <button type="button" class="ai-cat-item" onclick={() => pickAnswer(a)}>
              <span class="ai-cat-text">{a.q}</span>
              <Icon name="chevron-right" size={13} />
            </button>
          </li>
        {/each}
      </ul>
    {/each}
  </div>
{/snippet}

<style>
  /* Body scroll lock while the panel is open. Scoped to a class only this
     component sets, on <body> — the shared Modal locks <html>, so the two
     can never clobber each other's restore. */
  :global(body.ai-panel-locked) { overflow: hidden; }

  /* The launcher disc, the phone's quick-add row and Cmd/Ctrl+I all live in
     AuthedRoot now — this file is fetched by the press, so it cannot also be
     the thing that listens for it. The disc's styles moved with the markup. */
  .ai-glyph { display: block; }

  .ai-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    background: rgba(7, 7, 10, 0.60);
    border: none;
    cursor: pointer;
    /* Stops touch-scroll chaining to the page behind on iOS, where the body
       class alone doesn't always hold a fixed overlay. */
    touch-action: none;
    animation: fadeIn var(--d-fast) var(--ease-out);
  }
  @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }

  /* ─── Panel — slide-in column on desktop, bottom sheet on mobile.
     Flat bg-1 + hairline; the shadow belongs to the overlay tier. */
  .ai-panel {
    position: fixed;
    z-index: var(--z-modal);
    background: var(--bg-1);
    border-left: 1px solid var(--line-2);
    box-shadow: -32px 0 80px rgba(15, 23, 42, 0.09);
    display: flex;
    flex-direction: column;
    color: var(--ink-0);
    right: 0;
    top: 0;
    bottom: 0;
    width: min(440px, 100vw);
    animation: slideIn var(--d-norm) var(--ease-out);
    outline: none;
  }
  @keyframes slideIn {
    from { transform: translateX(100%); opacity: 0; }
    to   { transform: translateX(0);    opacity: 1; }
  }
  .ai-panel.dragging {
    outline: 2px dashed var(--accent);
    outline-offset: -8px;
  }
  /* The band between the two system breakpoints is where a phone held
     SIDEWAYS lives (812-932px wide) and where a portrait tablet lives. The
     panel keeps its desktop form there — pinned to top:0, bottom:0 and the
     right edge — so all three of those edges are physical screen edges and
     all three need the inset. The ≤720 sheet form below is portrait-only
     (its own gap clears the notch, the bar carries the indicator) and takes
     the bottom inset alone, so nothing is inset twice. */
  @media (min-width: 721px) and (max-width: 960px) {
    .ai-panel {
      padding-top: env(safe-area-inset-top, 0px);
      padding-right: env(safe-area-inset-right, 0px);
      padding-bottom: env(safe-area-inset-bottom, 0px);
    }
  }
  @media (max-width: 720px) {
    .ai-panel {
      width: 100%;
      top: auto;
      height: calc(100dvh - max(48px, env(safe-area-inset-top, 0px) + 32px));
      border-left: none;
      border-top: 1px solid var(--line-2);
      border-top-left-radius: var(--r-xl);
      border-top-right-radius: var(--r-xl);
      box-shadow: 0 -12px 40px rgba(15, 23, 42, 0.11);
      animation: sheetUp 320ms var(--ease-out);
      padding-bottom: env(safe-area-inset-bottom, 0px);
    }
    @keyframes sheetUp {
      from { transform: translateY(100%); }
      to   { transform: translateY(0); }
    }
    /* Sheet grabber — same pill as the house Modal. */
    .ai-panel::before {
      content: '';
      position: absolute;
      top: 8px;
      left: 50%;
      transform: translateX(-50%);
      width: 36px;
      height: 4px;
      border-radius: var(--r-pill);
      background: rgba(15, 23, 42, 0.216);
      pointer-events: none;
    }
    .ai-head { padding-top: calc(var(--s-3) + 10px); }
  }
  @media (prefers-reduced-motion: reduce) {
    .ai-backdrop, .ai-panel { animation: none; }
  }

  /* ─── Header — quiet identity + status dot, hairline rule below ─── */
  .ai-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    padding: var(--s-3) var(--s-4);
    border-bottom: 1px solid var(--line);
    flex-shrink: 0;
  }
  .ai-head-id {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--accent-2);
    min-width: 0;
  }
  .ai-head-text { min-width: 0; }
  .ai-head h3 {
    margin: 0;
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.015em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ai-status {
    margin: 2px 0 0;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .ai-status-text {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ai-status-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--green);
    flex: none;
  }
  .ai-status[data-tone="off"]  .ai-status-dot { background: var(--amber); }
  .ai-status[data-tone="busy"] .ai-status-dot {
    background: var(--accent);
    animation: statusPulse 1.2s ease-in-out infinite;
  }
  @keyframes statusPulse {
    0%, 100% { opacity: 0.4; }
    50%      { opacity: 1; }
  }
  .ai-head-actions { display: inline-flex; gap: 4px; flex: none; }
  .ai-icon-btn {
    appearance: none;
    background: transparent;
    border: 1px solid transparent;
    color: var(--ink-2);
    width: 36px;
    height: 36px;
    border-radius: var(--r-sm);
    cursor: pointer;
    display: inline-flex; align-items: center; justify-content: center;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .ai-icon-btn:hover {
      background: var(--bg-3);
      border-color: var(--line);
      color: var(--ink-0);
    }
  }
  .ai-icon-btn:active {
    background: var(--bg-3);
    border-color: var(--line);
    color: var(--ink-0);
  }

  /* ─── Surface switch — two flat segments on a hairline rail ─── */
  .ai-modes {
    display: flex;
    gap: 2px;
    padding: var(--s-2) var(--s-4);
    border-bottom: 1px solid var(--line);
    flex-shrink: 0;
  }
  .ai-mode {
    appearance: none;
    background: transparent;
    border: none;
    border-bottom: 2px solid transparent;
    color: var(--ink-3);
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    letter-spacing: 0.01em;
    padding: 7px 12px 6px;
    min-height: 34px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .ai-mode:hover { color: var(--ink-1); }
  }
  .ai-mode:active { color: var(--ink-1); }
  .ai-mode.on {
    color: var(--ink-0);
    border-bottom-color: var(--cwc-cobalt);
  }
  .ai-mode-dot {
    width: 5px; height: 5px;
    border-radius: 50%;
    background: var(--amber);
    flex: none;
  }

  /* ─── ANSWERS surface ─────────────────────────────────────────────────── */
  .ai-ask {
    flex: 1;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: var(--s-4) var(--s-4) var(--s-3);
    min-height: 0;
  }
  .ai-back {
    appearance: none;
    background: transparent;
    border: none;
    color: var(--ink-3);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 4px 6px 4px 0;
    margin: 0 0 var(--s-3);
    min-height: 32px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    transition: color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .ai-back:hover { color: var(--ink-0); }
  }
  .ai-back:active { color: var(--ink-0); }
  .ai-ask-q {
    margin: 0 0 var(--s-4);
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0.01em;
    padding-bottom: var(--s-2);
    border-bottom: 1px solid var(--line);
  }
  /* Ink-first headline. Money and counts read as the answer; nothing tints. */
  .ai-ask-headline {
    margin: 0;
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.02em;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
  }
  .ai-ask-sub {
    margin: 6px 0 var(--s-4);
    font-size: var(--t-sm);
    color: var(--ink-3);
    line-height: 1.5;
  }
  .ai-ask-note {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin: 0 0 var(--s-4);
    font-size: var(--t-sm);
    line-height: 1.5;
    color: var(--ink-2);
  }
  .ai-handoff { margin-bottom: var(--s-5); }
  .ai-ask-label {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0.01em;
    margin: 0 0 var(--s-2);
    padding-bottom: var(--s-2);
    border-bottom: 1px solid var(--line);
  }

  /* Answer rows — hairline-ruled list, not cards. Truncation rails. */
  .ai-rows { list-style: none; padding: 0; margin: 0; }
  .ai-rows li + li { border-top: 1px solid var(--line); }
  .ai-row {
    appearance: none;
    width: 100%;
    background: transparent;
    border: none;
    color: inherit;
    font: inherit;
    text-align: left;
    display: flex;
    align-items: flex-start;
    gap: 9px;
    padding: 11px 8px 11px 2px;
    min-height: 44px;
    border-radius: var(--r-sm);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .ai-row:hover { background: var(--bg-2); }
    .ai-row.static:hover { background: transparent; }
  }
  .ai-row:active { background: var(--bg-2); }
  .ai-row.static { cursor: default; }
  .ai-row.static:active { background: transparent; }
  .ai-row-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ink-4);
    flex: none;
    margin-top: 6px;
  }
  .ai-row-dot[data-tone="green"] { background: var(--green); }
  .ai-row-dot[data-tone="amber"] { background: var(--amber); }
  .ai-row-dot[data-tone="red"]   { background: var(--red); }
  .ai-row-main { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; }
  .ai-row-title {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ai-row-meta {
    font-size: var(--t-xs);
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ai-row-right {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    flex: none;
    white-space: nowrap;
    margin-top: 1px;
  }

  /* Catalogue — grouped, hairline-ruled, one tap each. */
  .ai-cat-label {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0.01em;
    margin: var(--s-4) 0 var(--s-1);
    padding-bottom: 6px;
    border-bottom: 1px solid var(--line);
  }
  .ai-cat-label:first-child { margin-top: 0; }
  .ai-cat-list { list-style: none; padding: 0; margin: 0; }
  .ai-cat-item {
    appearance: none;
    width: 100%;
    background: transparent;
    border: none;
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-sm);
    text-align: left;
    padding: 10px 6px 10px 2px;
    min-height: 44px;
    border-radius: var(--r-sm);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .ai-cat-item :global(svg) { color: var(--ink-4); flex: none; }
  .ai-cat-text {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  @media (hover: hover) {
    .ai-cat-item:hover { background: var(--bg-2); color: var(--ink-0); }
    .ai-cat-item:hover :global(svg) { color: var(--accent-2); }
  }
  .ai-cat-item:active { background: var(--bg-2); color: var(--ink-0); }
  .ai-cat-item:active :global(svg) { color: var(--accent-2); }

  /* Ask composer — single line, same well as the chat composer. */
  .ai-ask-wrap { align-items: center; }
  .ai-ask-icon {
    display: inline-flex;
    align-items: center;
    padding-left: 11px;
    color: var(--ink-4);
    flex: none;
  }
  .ai-ask-input {
    flex: 1;
    min-width: 0;
    background: transparent;
    border: none;
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-sm);
    padding: 12px 10px;
    outline: none;
    min-height: 44px;
  }
  .ai-ask-input::placeholder { color: var(--ink-3); }

  /* ─── Thread — the open middle. Comms grouping rhythm: same-side runs
     ride the tight 5px track; a direction change (or an outcome note,
     confirm card, error) opens breathing room. ─── */
  .ai-thread {
    flex: 1;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: var(--s-3) var(--s-4) var(--s-2);
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-height: 0;
  }
  .ai-msg[data-role="user"] + .ai-msg[data-role="assistant"],
  .ai-msg[data-role="assistant"] + .ai-msg[data-role="user"],
  .ai-msg + .ai-note,
  .ai-note + .ai-msg,
  .ai-thread .ai-thinking,
  .ai-thread .ai-preview,
  .ai-thread .ai-error { margin-top: var(--s-2); }
  /* Followers in a same-side run square their inner corner — the run
     reads as one designed column, exactly the Comms voice. */
  .ai-msg[data-role="assistant"] + .ai-msg[data-role="assistant"] .ai-bubble:not(.out) { border-top-left-radius: 5px; }
  .ai-msg[data-role="user"] + .ai-msg[data-role="user"] .ai-bubble.out { border-top-right-radius: 5px; }

  /* The honest un-keyed state — an open ruled block, not a card pretending
     to be an error. */
  .ai-offline {
    padding: var(--s-2) 0 var(--s-4);
    border-bottom: 1px solid var(--line);
    margin-bottom: var(--s-2);
  }
  .ai-offline-head {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin: 0 0 8px;
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.015em;
    line-height: 1.3;
  }
  .ai-offline-head .ai-row-dot { margin-top: 8px; }
  .ai-offline-body {
    margin: 0 0 8px;
    font-size: var(--t-sm);
    color: var(--ink-3);
    line-height: 1.55;
  }

  /* Empty state — headline + capability whisper. */
  .ai-empty {
    padding: var(--s-4) 0 0;
    color: var(--ink-2);
  }
  .ai-empty-line {
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    margin: 0;
    letter-spacing: -0.015em;
    line-height: 1.35;
  }
  .ai-empty-sub {
    font-size: var(--t-sm);
    color: var(--ink-3);
    margin: 6px 0 0;
    line-height: 1.5;
  }

  /* ─── Messages — the Comms voice. Inbound = flat quiet tile, left;
     outbound = solid cobalt, right. 18/5 corner asymmetry, no gradients. ─── */
  .ai-msg { display: flex; flex-direction: column; gap: 6px; }
  .ai-msg[data-role="user"] { align-items: flex-end; }
  .ai-bubble {
    max-width: 88%;
    padding: 9px 14px;
    border-radius: 18px 18px 18px 5px;
    background: var(--bg-2);
    border: 1px solid var(--line);
    color: var(--ink-0);
    font-size: var(--t-sm);
    line-height: 1.5;
    word-break: break-word;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.07);
  }
  .ai-bubble p { margin: 0; }
  .ai-bubble p + p { margin-top: 6px; }
  /* --accent-solid, not --accent: white type on #059669 measures 3.68:1. */
  .ai-bubble.out {
    background: var(--accent-solid);
    border-color: transparent;
    color: #fff;
    border-radius: 18px 18px 5px 18px;
  }
  .ai-msg-images { display: flex; gap: 6px; flex-wrap: wrap; }
  .ai-msg-img {
    max-width: 180px;
    max-height: 140px;
    border-radius: var(--r-sm);
    border: 1px solid var(--line);
    object-fit: cover;
  }

  /* Tool trace — quiet chips under the reply; tone lives in the dot. */
  .ai-tool-trace {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    max-width: 88%;
  }
  .ai-trace-chip {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    background: var(--bg-2);
    border: 1px solid var(--line);
    padding: 2px 8px;
    border-radius: var(--r-sm);
    display: inline-flex;
    align-items: center;
    gap: 5px;
    letter-spacing: 0.01em;
    max-width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ai-trace-chip.err { color: var(--ink-1); }
  .ai-trace-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--green);
    flex: none;
  }
  /* Dot semantics: green = read ran, amber = proposal awaiting confirm,
     red = errored. The label stays ink — tone never colors text. */
  .ai-trace-chip.prop .ai-trace-dot { background: var(--amber); }
  .ai-trace-chip.err .ai-trace-dot { background: var(--red); }

  /* Outcome notes — confirmed/cancelled actions as quiet system rows,
     not bubbles. Dot carries the tone; text stays ink. */
  .ai-note {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    padding: 2px var(--s-1);
    font-size: var(--t-xs);
    line-height: 1.5;
    color: var(--ink-2);
  }
  .ai-note-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ink-3);
    flex: none;
    margin-top: 5px;
  }
  .ai-note[data-ok] .ai-note-dot { background: var(--green); }
  .ai-note-label {
    font-weight: 600;
    color: var(--ink-1);
    white-space: nowrap;
    flex: none;
  }
  .ai-note-body {
    min-width: 0;
    word-break: break-word;
  }

  /* Thinking — inbound-voice tile, three breathing dots. */
  .ai-thinking {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    width: max-content;
    padding: 13px 16px;
    border-radius: 18px 18px 18px 5px;
    background: var(--bg-2);
    border: 1px solid var(--line);
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.07);
  }
  .ai-thinking i {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ink-3);
    animation: thinkDot 1.2s ease-in-out infinite;
  }
  .ai-thinking i:nth-child(2) { animation-delay: 0.15s; }
  .ai-thinking i:nth-child(3) { animation-delay: 0.3s; }
  @keyframes thinkDot {
    0%, 60%, 100% { opacity: 0.35; transform: translateY(0); }
    30%           { opacity: 1;    transform: translateY(-2px); }
  }
  @media (prefers-reduced-motion: reduce) {
    .ai-thinking i { animation: none; opacity: 0.6; }
    .ai-status[data-tone="busy"] .ai-status-dot { animation: none; opacity: 1; }
  }

  /* ─── Confirm cards — flat amber wash, sentence case, cobalt commit ─── */
  .ai-preview {
    padding: var(--s-3) var(--s-4);
    border-radius: var(--r-md);
    border: 1px solid rgba(212,160,76,0.30);
    background: rgba(212,160,76,0.06);
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
  }
  .ai-preview-head {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    min-width: 0;
  }
  .ai-preview-tag {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-1);
    background: transparent;
    border: none;
    padding: 2px 0;
    border-radius: 0;
    flex: none;
    white-space: nowrap;
  }
  .ai-preview-tag::before { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 6px; vertical-align: 1px; background: var(--amber); }
  .ai-preview-action {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    letter-spacing: 0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ai-preview-summary {
    margin: 0;
    font-size: var(--t-sm);
    color: var(--ink-0);
    font-weight: 600;
    line-height: 1.45;
    word-break: break-word;
  }
  .ai-preview-details summary {
    font-size: var(--t-xs);
    color: var(--ink-3);
    cursor: pointer;
    font-weight: 600;
    letter-spacing: 0.01em;
  }
  .ai-preview-details pre {
    margin: 6px 0 0;
    padding: var(--s-2);
    background: rgba(15, 23, 42, 0.18);
    border: 1px solid var(--line);
    border-radius: var(--r-sm);
    color: var(--ink-2);
    font-size: var(--t-xs);
    overflow-x: auto;
  }
  .ai-preview-actions { display: flex; gap: var(--s-2); }
  .ai-btn {
    appearance: none;
    background: var(--bg-3);
    border: 1px solid var(--line);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 8px 14px;
    min-height: 36px;
    border-radius: var(--r-md);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .ai-btn:hover { border-color: var(--line-2); color: var(--ink-0); }
    .ai-btn-primary:hover { background: var(--accent-solid-hover); color: #fff; }
    .ai-btn-ghost:hover { color: var(--ink-1); border-color: var(--line); background: transparent; }
  }
  .ai-btn:active { border-color: var(--line-2); color: var(--ink-0); }
  .ai-btn-primary {
    background: var(--accent-solid);
    border-color: transparent;
    color: #fff;
  }
  .ai-btn-primary:active { background: var(--accent-solid-press); }
  .ai-btn-ghost {
    background: transparent;
    border-color: transparent;
    color: var(--ink-3);
  }
  .ai-btn-ghost:active { color: var(--ink-1); border-color: var(--line); background: transparent; }
  .ai-btn:disabled { opacity: 0.5; cursor: not-allowed; }

  /* ─── Error — flat red wash, muted tokens ─── */
  .ai-error {
    position: relative;
    padding: 10px 40px 10px 12px;
    /* Mixed from the token rather than frozen as a literal — the wash tracks
       --red wherever the palette moves. */
    background: color-mix(in srgb, var(--red) 8%, transparent);
    border: 1px solid color-mix(in srgb, var(--red) 35%, transparent);
    color: var(--ink-1);
    border-radius: var(--r-md);
    font-size: var(--t-xs);
    line-height: 1.5;
    word-break: break-word;
  }
  .ai-error strong { color: var(--red); font-weight: 600; }
  .ai-error-x {
    position: absolute;
    right: 4px;
    top: 4px;
    appearance: none;
    background: transparent;
    border: none;
    color: var(--ink-3);
    cursor: pointer;
    font-size: var(--t-md);
    line-height: 1;
    width: 32px;
    height: 32px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--r-sm);
  }
  @media (hover: hover) {
    .ai-error-x:hover { color: var(--ink-0); background: var(--bg-3); }
  }
  .ai-error-x:active { color: var(--ink-0); background: var(--bg-3); }

  /* ─── Composer — hairline rule above, flat input well ─── */
  .ai-input-row {
    border-top: 1px solid var(--line);
    background: var(--bg-1);
    padding: var(--s-3) var(--s-4);
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    flex-shrink: 0;
  }
  .ai-attach-strip { display: flex; flex-wrap: wrap; gap: 4px; }
  .ai-attach-chip {
    font-size: var(--t-xs);
    color: var(--ink-2);
    background: var(--bg-3);
    border: 1px solid var(--line);
    padding: 3px 4px 3px 8px;
    border-radius: var(--r-sm);
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 100%;
  }
  .ai-attach-name {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ai-attach-x {
    appearance: none;
    background: transparent;
    border: none;
    color: var(--ink-3);
    cursor: pointer;
    font-size: var(--t-base);
    line-height: 1;
    width: 22px;
    height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 50%;
    flex: none;
    position: relative;
  }
  /* Invisible hit rail — 28px visual on mobile + 16px halo = 44px target
     without ballooning the chip. */
  .ai-attach-x::before {
    content: '';
    position: absolute;
    inset: -8px;
  }
  @media (hover: hover) {
    .ai-attach-x:hover { color: var(--red); background: color-mix(in srgb, var(--red) 10%, transparent); }
  }
  .ai-attach-x:active { color: var(--red); background: color-mix(in srgb, var(--red) 10%, transparent); }

  .ai-input-wrap {
    position: relative;
    display: flex;
    align-items: stretch;
    background: var(--bg-2);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    overflow: hidden;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .ai-input-wrap:focus-within { border-color: var(--accent-edge); }
  .ai-input-wrap textarea {
    flex: 1;
    min-width: 0;
    background: transparent;
    border: none;
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-sm);
    line-height: 1.5;
    padding: 10px 12px;
    resize: none;
    outline: none;
    max-height: 180px;
  }
  .ai-input-wrap textarea::placeholder { color: var(--ink-3); }
  .ai-send {
    appearance: none;
    background: var(--accent-solid);
    border: none;
    color: #fff;
    width: 44px;
    min-height: 44px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    flex: none;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .ai-send:hover:not(:disabled) { background: var(--accent-solid-hover); }
  }
  .ai-send:active:not(:disabled) { background: var(--accent-solid-press); }
  .ai-send:disabled { opacity: 0.4; cursor: not-allowed; }
  .ai-spin {
    width: 16px;
    height: 16px;
    border: 2px solid rgba(15, 23, 42, 0.3);
    border-top-color: #fff;
    border-radius: 50%;
    animation: spin 700ms linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) {
    .ai-spin { animation-duration: 2s; }
  }
  .ai-input-hint {
    margin: 0;
    font-size: var(--t-xs);
    color: var(--ink-3);
    text-align: center;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ai-input-hint span { white-space: nowrap; }

  /* ─── 375px — sheet ergonomics: 44px targets, no iOS focus-zoom ─── */
  @media (max-width: 720px) {
    .ai-icon-btn { width: 44px; height: 44px; }
    .ai-mode { min-height: 44px; padding: 10px 14px 9px; }
    .ai-btn { min-height: 44px; padding: 10px 16px; }
    .ai-attach-x { width: 28px; height: 28px; }
    .ai-error-x { width: 44px; height: 44px; top: 0; right: 0; }
    .ai-error { padding-right: 48px; }
    /* 16px kills Safari's focus-zoom jump inside the sheet. */
    .ai-input-wrap textarea,
    .ai-ask-input { font-size: var(--t-md); }
    .ai-send { width: 48px; }
    /* Soft keyboards make the shortcut hint noise — reclaim the row. */
    .ai-input-hint { display: none; }
  }

  /* ─── Touch floors, keyed on the INPUT not the width ──────────────────
     The bumps above live in a WIDTH query, so a touch tablet wider than
     720px got the 36px desktop icon buttons and a 32px "All questions" back
     link. This block repeats the floors for any pointer that cannot hover,
     at any width, and is placed last so it wins the cascade. */
  @media (hover: none), (any-pointer: coarse) {
    .ai-icon-btn { width: 44px; height: 44px; }
    .ai-mode { min-height: 44px; }
    .ai-btn { min-height: 44px; }
    .ai-error-x { width: 44px; height: 44px; top: 0; right: 0; }
    .ai-error { padding-right: 48px; }
    /* The back link out of an answer keeps its 12px type; the rail under it
       grows to a thumb. */
    .ai-back { min-height: 44px; padding-right: 10px; }
    /* 28px glyph + an 8px invisible halo = 44. The chip stays small. */
    .ai-attach-x { width: 28px; height: 28px; }
    .ai-attach-x::before { inset: -8px; }
  }
</style>
