<script>
  // DaySheet — the crew's auto-composed morning brief. One drill-style sheet
  // that answers "what does today look like?" in ten seconds: the weather
  // verdict, the run (every stop in drive order with the brain's field notes),
  // and the flags Sam should clear before wheels roll (unconfirmed stops,
  // clients on the route who owe money). Footer actions: copy the plain-text
  // sheet, or text it to the crew (per-cleaner SMS, human-confirmed inline).
  //
  // TODAY only, each stop also carries the OMW ladder — a quiet action row
  // (On my way → Start → Done) so a cleaner can drive their run straight
  // from the sheet on the PWA. Writes go through the store's idempotent
  // stamp helpers (omwJob/startJob/markJobDone); every SMS is rendered,
  // shown, and human-confirmed inline before it fires.
  //
  // THE RUN IS A DRIVE ORDER, NOT A BOOKING ORDER. The territory is
  // Collingwood / Blue Mountain / Thornbury / Wasaga — spread out enough
  // that windshield time is the real cost — so the owner can REORDER the
  // run (drag on desktop; up/down buttons that work on a phone and a
  // keyboard) and save it as `runOrder` on the jobs, one atomic patchData
  // write in the same shape bulkUpdateJobs uses. route.js owns the pure
  // parts: the sort, the customer-time-window warnings (warn, never
  // prevent), and the one-tap multi-stop Google Maps hand-off. No
  // geocoding, no optimizer — a human ordering eight stops is close to
  // optimal, and the deliberate scope is docs/rnd-field-ops finding 3.
  import Modal from './Modal.svelte';
  import ConfirmInline from './ConfirmInline.svelte';
  import CrewKnows from './CrewKnows.svelte';
  import StatusPill from './StatusPill.svelte';
  import Icon from './Icon.svelte';
  import {
    store, scopedJobs, scopedInvoices, canManage,
    omwJob, startJob, markJobDone, patchData, viewerName
  } from './store.svelte.js';
  import { weather, weatherFor, weatherWindow, loadWeather } from './weather.svelte.js';
  import {
    sendSMS, normalizePhone, formatPhone, getTemplates, renderTemplate,
    startThreadsSubscription, threadForClient
  } from './comms.svelte.js';
  import { parseMessage } from './comms/smartParse.js';
  // What a text actually costs, and the ASCII transliteration that keeps this
  // sheet inside GSM-7. SERVER_BODY_LIMIT mirrors twilioSend's own ceiling.
  import {
    smsParts, toGsm7, planMessageParts, formatSegmentCost, SERVER_BODY_LIMIT
  } from './sms-encoding.js';
  import { sortRun, runWarnings, mapsRunUrl, MAPS_MAX_STOPS } from './route.js';
  // The one place that knows which commercial projects are on site on a given
  // day AND which ones the legacy admin already decomposed into `_comm_*` day
  // blocks. Without it this sheet read store.jobs alone and a five-day office
  // job simply did not exist on the morning brief.
  import { commercialDayStops, commercialStageMeta } from './commercialLedger.js';
  import { openCommercial } from './drills.svelte.js';
  import { resolvePrefix, listPhotos, uploadPhotos, onPhotoQueueChange } from './photos.js';
  import { isOnline, onNetChange, actionFailed } from './firestore.js';
  import { money, moneyCents, fmtTime, todayISO, relativeDay, displayCleaner, invoiceBalance } from './format.js';
  import { isJobDone, isInvoicePaid, normCleaner, jobCut } from './pay.js';
  import { toast } from './toast.svelte.js';

  let { date = todayISO(), open = $bindable(false) } = $props();

  // Weather is cached for 3h and degrades silently — safe to poke on open.
  // Threads too: the window-warning pass reads each client's last inbound
  // text, and the subscription is idempotent (same poke ChaseQueue uses).
  $effect(() => { if (open) { loadWeather(); startThreadsSubscription(); } });

  // ─── The run ────────────────────────────────────────────────────────────
  // Same scoping rule as the Dashboard: managers see the whole board,
  // cleaners see their own day. Contractor sub-jobs (Dazzle/Northern) are
  // financial-only tracking — they never appear on day-of-dispatch surfaces.
  const jobs = $derived(
    (canManage() ? store.jobs : scopedJobs()).filter(j => !j.contractorId)
  );
  const clientById = $derived(new Map((store.clients || []).map(c => [c.id, c])));

  // Drive order first (route.js): a saved runOrder wins, everything else
  // falls back to the old sort — time, then a stable id tiebreak.
  // Commercial projects that were never dispatched into day blocks are real
  // crews on real sites, and this sheet could not see them. They join the run
  // as READ-ONLY rows: no price (a commercial project bills once for the whole
  // job, so a per-day dollar would be a lie), no OMW ladder, no camera, no
  // drag handle, and one action that opens the project. `_synthetic` is the
  // gate every mutation handler checks — nothing here may write a row that
  // does not exist in `jobs`.
  //
  // On a crew device the same scoping rule as the rest of the sheet: a cleaner
  // sees the sites they are on, folded by the same normCleaner the pay math
  // uses, and nobody else's.
  const myKey = $derived(normCleaner(viewerName()));
  const commercialRun = $derived.by(() => {
    const rows = commercialDayStops(store.commercialJobs || [], store.jobs || [], date);
    const mine = crewView
      ? rows.filter(r => (r.crew || []).some(n => normCleaner(n) === myKey))
      : rows;
    return mine.map(r => ({
      j: { ...r, clientName: r.client },
      // A commercial site's address lives on the project, not on a client
      // card, so the row carries its own stand-in when there is no record.
      c: clientById.get(r.clientId) || { name: r.client, address: r.address }
    }));
  });
  const run = $derived([
    ...sortRun(jobs.filter(j => j.date === date))
      .map(j => ({ j, c: clientById.get(j.clientId) || null })),
    ...commercialRun
  ]);
  const dayTotal = $derived(run.reduce((s, x) => s + (Number(x.j.total) || 0), 0));

  // ─── WHOSE MONEY IS ON THIS SHEET ────────────────────────────────────────
  // The sheet is scoped for a cleaner but its money never was: a crew member
  // drove all day looking at what the CUSTOMER pays and never once saw their
  // own cut, which sat three taps away in My Pay. On a crew device every
  // figure here is now THEIR figure — the run header, each stop, the plain
  // text sheet and the done confirmation.
  //
  // The math is not re-derived. jobCut() is the pay engine's own precedence
  // chain (flat override → bad-snapshot guard → done-time snapshot → live
  // pct); this file only decides which number to print.
  //
  // Owner view is untouched: canManage() still sees the customer totals it
  // always has, to the dollar, in the same places.
  const crewView = $derived(!canManage());
  // Synthetic commercial rows carry no per-day dollar and no payout, so they
  // are not in anybody's cut.
  const cutTotal = $derived(run.reduce((s, x) => s + (x.j._synthetic ? 0 : jobCut(x.j)), 0));
  // Pay crosses the payee boundary, so it is stated to the cent — a cut read
  // as $373 and transferred as $372.50 is how a pay dispute starts.
  function stopMoney(j) {
    if (j._synthetic) return '';
    return crewView ? moneyCents(jobCut(j)) : money(j.total);
  }

  // ─── Reorder the run (owner only) ────────────────────────────────────────
  // While ordering, the sheet renders the DRAFT order; Save writes runOrder
  // 1..N onto the day's jobs in ONE atomic patchData (same all-or-nothing
  // shape as bulkUpdateJobs — per-job values are the one thing that helper
  // can't carry, so the builder lives here, pure, stamped the same way).
  let ordering  = $state(false);
  let draftIds  = $state([]);
  let orderBusy = $state(false);
  let dragId    = $state(null);

  // What the list actually renders: the saved order, or the draft while
  // ordering. A stop booked mid-edit isn't lost — it appends at the end.
  const view = $derived.by(() => {
    if (!ordering) return run;
    const byId = new Map(run.map(x => [x.j.id, x]));
    const out = [];
    for (const id of draftIds) {
      const x = byId.get(id);
      if (x) { out.push(x); byId.delete(id); }
    }
    for (const x of byId.values()) out.push(x);
    return out;
  });
  // Read-only commercial rows sit after the run and cannot be dragged, so the
  // last MOVEABLE row is the last real one.
  const orderableCount = $derived(view.filter(x => !x.j._synthetic).length);
  const hasSavedOrder = $derived(run.some(x =>
    Number.isFinite(Number(x.j.runOrder)) && x.j.runOrderDate === x.j.date));

  function startOrdering() {
    etaFor = null; omwConfirm = null; doneOffer = null;
    draftIds = view.filter(x => !x.j._synthetic).map(x => x.j.id);
    ordering = true;
  }
  function cancelOrdering() {
    ordering = false;
    draftIds = [];
    dragId = null;
  }
  function moveStop(id, delta) {
    const i = draftIds.indexOf(id);
    const t = i + delta;
    if (i < 0 || t < 0 || t >= draftIds.length) return;
    const next = [...draftIds];
    [next[i], next[t]] = [next[t], next[i]];
    draftIds = next;
  }
  // Desktop drag — live preview: dragging over a row moves the dragged stop
  // to that row's slot. The up/down buttons remain the phone + keyboard path;
  // drag is an accelerant, never the only affordance.
  function onDragStart(e, id) {
    dragId = id;
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', String(id)); } catch {}
  }
  function onDragOver(e, overId) {
    if (!ordering || dragId == null || dragId === overId) return;
    e.preventDefault();
    const from = draftIds.indexOf(dragId);
    const to = draftIds.indexOf(overId);
    if (from < 0 || to < 0) return;
    const next = [...draftIds];
    next.splice(from, 1);
    next.splice(to, 0, dragId);
    draftIds = next;
  }
  function onDrop(e) { e.preventDefault(); dragId = null; }

  async function saveOrder() {
    if (orderBusy) return;
    orderBusy = true;
    // Captured OUTSIDE the builder — patchData runs it at least twice, so it
    // must be a pure function of (raw, these constants). `runOrderDate` is
    // stamped with the SHEET'S day, not the job's: if a concurrent edit just
    // moved a job to another date, the stale stamp makes its order inert
    // there instead of injecting itself into a day nobody ordered.
    const posById = new Map(draftIds.map((id, i) => [String(id), i + 1]));
    const nowIso = new Date().toISOString();
    const who = viewerName();
    try {
      await patchData((raw) => ({
        jobs: (raw.jobs || []).map(j => posById.has(String(j.id))
          ? { ...j, runOrder: posById.get(String(j.id)), runOrderDate: date,
              lastEditedBy: who, lastEditedAt: nowIso }
          : j)
      }));
      toast.success('Run order saved');
      cancelOrdering();
    } catch (e) {
      // House voice: "Couldn't <verb> <noun> — <reason>". A bare
      // "Failed: Missing or insufficient permissions" names no action and no
      // noun, which is exactly nothing to a cleaner on a driveway. The reason
      // clause is firestore.js's, so the crew never reads a raw exception.
      toast.error(actionFailed('save the run order', e));
    } finally {
      orderBusy = false;
    }
  }
  async function resetOrder() {
    if (orderBusy) return;
    orderBusy = true;
    const idSet = new Set(run.filter(x => !x.j._synthetic).map(x => String(x.j.id)));
    const nowIso = new Date().toISOString();
    const who = viewerName();
    try {
      await patchData((raw) => ({
        jobs: (raw.jobs || []).map(j =>
          (idSet.has(String(j.id)) || j.runOrderDate === date) && j.runOrder != null
            ? { ...j, runOrder: null, runOrderDate: null,
                lastEditedBy: who, lastEditedAt: nowIso }
            : j)
      }));
      toast.success('Back to time order');
      cancelOrdering();
    } catch (e) {
      toast.error(actionFailed('clear the run order', e));
    } finally {
      orderBusy = false;
    }
  }

  // ─── Customer time windows — warn, never prevent ─────────────────────────
  // The brain scrapes "after 2pm" / "before noon" / "between 9 and 11" out of
  // what customers actually text (smartParse WINDOW_RE). A stop carries a
  // window when one appears in the job's own notes (checked first — it was
  // written at booking time) or in the client's LAST INBOUND text. route.js
  // turns the phrase into a range and checks it against the slot this order
  // would visit at; a violated stop gets an amber line, and nothing is ever
  // blocked — Sam may know something the text doesn't.
  const stopWindows = $derived.by(() => {
    const m = new Map();
    for (const { j } of run) {
      let w = parseMessage(String(j.notes || '')).entities?.windows?.[0] || '';
      if (!w) {
        const t = threadForClient(j.clientId);
        if (t?.lastMsgDirection === 'in' && t.lastMsgPreview) {
          w = parseMessage(t.lastMsgPreview, t.lastMsgAt?.toMillis?.() ?? Date.now())
            .entities?.windows?.[0] || '';
        }
      }
      m.set(j.id, w);
    }
    return m;
  });
  const warnById = $derived.by(() => new Map(
    runWarnings(view.map(({ j, c }) => ({
      id: j.id, name: stopName(j, c), time: j.time, window: stopWindows.get(j.id)
    }))).map(w => [w.id, w])
  ));

  // ─── The Maps hand-off — the whole run in one link ───────────────────────
  // Addresses in drive order; stops with no address on file are named in the
  // hint rather than silently dropped, and a day past the URL scheme's
  // 10-address ceiling says exactly how many stops didn't fit.
  const mapsInfo = $derived.by(() => {
    const addrs = view.map(({ c }) => String(c?.address || '').trim()).filter(Boolean);
    return { ...mapsRunUrl(addrs), missing: view.length - addrs.length };
  });

  // ─── Weather verdict ─────────────────────────────────────────────────────
  // Daily fields only (open-meteo) — the one-line call is composed from
  // rating/why/precipProb/wind. Null when the date is beyond the 7-day
  // forecast, or when the fetch is down (weatherFor gates on status itself).
  const wx = $derived(weatherFor(date));
  // A silent hole is fine on the dashboard strip, but this sheet is the
  // MORNING BRIEF — with no chip at all a crew reads "no warning" as "clear",
  // which is the one wrong conclusion. Say the forecast is missing, once,
  // quietly, and only when the fetch actually failed.
  const wxDown = $derived(!wx && weather.status === 'error');
  // THE THIRD STATE. weatherFor() returns null for two unrelated reasons, and
  // this sheet only ever named one of them: a day sheet opened for next month
  // (or for last Tuesday) showed no chip at all, which reads exactly like a
  // clear forecast on a surface whose whole job is to warn. A day the week
  // doesn't reach is neither an outage nor a clear sky — it's out of range,
  // and it says so.
  const wxWindow = $derived(weatherWindow());
  const wxBeyond = $derived(
    !wx && !!wxWindow && (date > wxWindow.last || date < wxWindow.first)
  );
  // Rain phrasing falls back to millimetres because open-meteo returns a null
  // probability often enough that "showers possible — 0% chance" was a real
  // line: the precipitation SUM had triggered the rating, not the odds.
  function rainLine(lead) {
    return wx.precipProb > 0
      ? `${lead} — ${wx.precipProb}% chance`
      : `${lead} — ${wx.precip} mm expected`;
  }
  const wxLine = $derived.by(() => {
    if (!wx) return '';
    if (wx.rating === 'good') return 'clear window all day';
    if (wx.rating === 'fair') {
      return wx.why === 'breezy'
        ? `breezy — gusts to ${wx.wind} km/h`
        : rainLine('showers possible');
    }
    if (wx.why === 'high wind') return `high wind — ${wx.wind} km/h`;
    if (wx.why === 'freezing')  return 'freezing — exterior work is off';
    return rainLine(wx.why || 'rain likely');
  });

  // Guarded: toLocaleDateString on an Invalid Date throws RangeError, which
  // would tear the whole sheet down over a malformed `date` prop.
  const longDate = $derived.by(() => {
    const d = new Date(date + 'T12:00:00');
    return isNaN(d.getTime())
      ? String(date || '')
      : d.toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' });
  });

  // ─── Flags ───────────────────────────────────────────────────────────────
  // A commercial project's stage is not a booking confirmation, so a synthetic
  // row is never "not confirmed".
  const unconfirmed = $derived(
    run.filter(x => !x.j._synthetic && !isJobDone(x.j) && x.j.status !== 'confirmed')
  );
  // Clients on today's route with money outstanding — grouped per client so
  // the flag reads "Jane owes $340", not one row per invoice.
  //
  // Zero-dollar invoices are skipped. Sam's book carries unpaid $0 rows
  // (voided work, placeholder invoices, quote-converted shells), and counting
  // them raised a RED flag on the morning brief that read "Jane on today's
  // route owes $0" — the same `due <= 0` guard the chase queue already
  // applies, so the two surfaces agree on what "owes money" means.
  //
  // NOT ON A CREW DEVICE. Who on today's route is behind on their bill is the
  // owner's business and nobody else's — a cleaner standing on that driveway
  // does not need to know, and telling them is the in-app twin of the SMS
  // leak. The flag section keeps working for the owner exactly as before.
  const invoices = $derived(canManage() ? store.invoices : scopedInvoices());
  const unpaidOnRoute = $derived.by(() => {
    if (crewView) return [];
    const ids = new Set(run.map(x => x.j.clientId).filter(v => v != null));
    if (ids.size === 0) return [];
    const byClient = new Map();
    for (const i of invoices) {
      if (!ids.has(i.clientId) || isInvoicePaid(i)) continue;
      // Balance, not the face amount: a part-paid invoice owes what is left.
      const due = invoiceBalance(i);
      if (!(due > 0)) continue;
      const cur = byClient.get(i.clientId) || { amount: 0, count: 0 };
      cur.amount += due;
      cur.count += 1;
      byClient.set(i.clientId, cur);
    }
    return [...byClient.entries()]
      .map(([clientId, v]) => ({
        clientId,
        name: clientById.get(clientId)?.name || 'Client',
        ...v
      }))
      .sort((a, b) => b.amount - a.amount);
  });
  const hasFlags = $derived(unconfirmed.length > 0 || unpaidOnRoute.length > 0);
  // Flag ROWS, not flagged things — the unconfirmed stops collapse into a
  // single line, so counting them individually printed "Flags 4" above two
  // visible rows.
  const flagCount = $derived((unconfirmed.length > 0 ? 1 : 0) + unpaidOnRoute.length);

  // WHO IS ON THIS ROW. One folding rule for both row shapes, so crew identity
  // means the same thing on the screen, in the text and in the pay math.
  function rowCrew(j) {
    const names = j?._synthetic ? (j.crew || []) : [j?.cleaner];
    const out = [];
    for (const raw of names) {
      const v = String(raw || '').trim();
      // Folded before the dedupe: a project listing 'duk' under assignedCleaners
      // and 'Duk' under crew is one person, and rendering both is a duplicate
      // keyed-each key as well as a lie about who is on site.
      if (!v || out.some(x => normCleaner(x) === normCleaner(v))) continue;
      out.push(v);
    }
    return out;
  }
  function rowIsFor(x, key) {
    return rowCrew(x?.j).some(n => normCleaner(n) === key);
  }
  // A crew line prices a stop the only way it may: the cut this person earns
  // on it, to the cent, never the customer's price. A commercial project bills
  // once for the whole job and pays nothing per day, so its rows carry no
  // figure at all rather than a $0.00 that reads like an unpaid shift.
  function crewStopMoney(j) {
    return j._synthetic ? '' : moneyCents(jobCut(j));
  }

  // ─── Crew texting targets ────────────────────────────────────────────────
  // Distinct assigned cleaners on the run, matched against `store.cleaners` —
  // the merged roster the store builds from crewRoster (the phone book) laid
  // over the crew names discovered on jobs. Sam fills phones in on the Crew
  // page, one inline field per card (upsertCrewMember → crewRoster).
  //
  // MATCHING IS ALIAS-FOLDED. `j.cleaner` is free text with three generations
  // of spelling in it — 'duk', 'Duk', 'DUK', and Sam's own jobs as 'Me
  // (Owner)' / 'Me' / 'Owner'. The roster is keyed by the store's canonical
  // form. A raw lowercase compare therefore (a) failed to match Sam's roster
  // entry at all, and (b) counted 'duk' and 'Duk' as two people, which would
  // have texted the same crew member the same sheet twice. normCleaner is the
  // exact folding the pay math uses, so crew identity means one thing app-wide.
  const crewTargets = $derived.by(() => {
    const byKey = new Map();
    for (const r of (Array.isArray(store.cleaners) ? store.cleaners : [])) {
      const k = normCleaner(r?.name);
      if (k) byKey.set(k, r);
    }
    const out = new Map();
    for (const x of run) {
      // A house stop names ONE cleaner; a commercial day block names a crew,
      // and `cleaner` on a synthetic row is only the first of them. Reading
      // that field alone left everybody but the first name on a commercial
      // site out of the morning text entirely.
      for (const raw of rowCrew(x.j)) {
        const key = normCleaner(raw);
        if (!key || out.has(key)) continue;
        const rec = byKey.get(key);
        out.set(key, {
          key,
          name:  displayCleaner(rec?.name || raw),
          phone: normalizePhone(rec?.phone || '')
        });
      }
    }
    return [...out.values()];
  });
  const textable = $derived(crewTargets.filter(t => t.phone));
  const noPhone  = $derived(crewTargets.filter(t => !t.phone));

  // "Duk", "Duk and Chris", "Duk, Chris and Shiro".
  function nameList(names) {
    if (names.length <= 1) return names[0] || '';
    return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  }

  // The disabled/partial state has to be ACTIONABLE, not just apologetic —
  // the roster exists, so name who is missing and where to fix it. The
  // partial case is the dangerous one: with 2 of 3 crew reachable the button
  // lights up green and silently drops the third, so it gets said out loud
  // even though nothing is blocked.
  const textGap = $derived.by(() => {
    if (run.length === 0) return '';
    if (crewTargets.length === 0) return 'No cleaner assigned to these stops — assign one and the crew text unlocks.';
    if (noPhone.length === 0) return '';
    const who = nameList(noPhone.map(t => t.name));
    const has = noPhone.length === 1 ? 'has' : 'have';
    return textable.length === 0
      ? `${who} ${has} no phone on file — add one to unlock the crew text.`
      : `${who} ${has} no phone on file and won’t get this.`;
  });

  // Send-to line — always names the numbers before anything fires.
  const textTo = $derived(
    textable.map(t => `${t.name} ${formatPhone(t.phone)}`).join(' · ')
  );

  function openCrewPage() {
    open = false;
    location.hash = '#/crew';
  }

  // The one action a synthetic commercial row offers. The sheet closes first:
  // the project drill is where its stage, crew and money actually live.
  function goProject(j) {
    open = false;
    openCommercial(j.commercialId);
  }

  // A stop whose client record is missing or unnamed. "Unknown" read like a
  // failure the crew had to solve before driving; the stop is simply
  // unlabelled, and the time + service still tell them what it is.
  function stopName(j, c) {
    return c?.name || j.clientName || 'Unnamed stop';
  }

  // ─── Plain-text sheet (clipboard + SMS body) ─────────────────────────────
  //
  // ═══ THIS TEXT IS BILLED BY THE SEGMENT, AND IT WAS UCS-2 BY CONSTRUCTION ══
  // The sheet used to join every stop with an em dash, prefix access notes with
  // a middot and print the temperature with a degree sign. None of those three
  // characters exists in the GSM 03.38 alphabet, so the whole body dropped to
  // UCS-2 and each segment shrank from 160 characters to 70. A measured 8-stop
  // sheet billed 16 segments; the identical sheet in ASCII bills 8. The crew
  // text goes to every cleaner on the run, every working morning.
  //
  // Two defences, deliberately both:
  //   1. the LITERALS below are ASCII — auditable at rest, and locked by
  //      scripts/sms-encoding.test.mjs;
  //   2. toGsm7() runs over the composed lines, because half of this sheet is
  //      free text an operator typed or pasted (client names, addresses, access
  //      notes, service names) and a single smart quote out of a paste would
  //      undo defence 1. toGsm7 only rewrites characters whose meaning survives
  //      ASCII; anything it does not know is left alone and reported by
  //      smsParts() in the footer counter, where the operator can see it.
  //
  // BLOCKS, NOT LINES. The sheet is composed as [head][stop]…[stop][tail] so it
  // can be split at STOP BOUNDARIES when the day is too big for one text (see
  // sheetPlan below). Joining the blocks reproduces the exact same string the
  // clipboard has always carried.
  // ─── WHOSE SHEET IS THIS ─────────────────────────────────────────────────
  // `null` composes the sheet the VIEWER is looking at: the owner's full run,
  // or — on a crew device, where scopedJobs already narrowed the day — that
  // cleaner's own copy. It is what the Copy button puts on the clipboard.
  //
  // A cleaner KEY composes ONE PERSON'S sheet, and that is the whole point of
  // this split. The crew text used to send the owner's composition verbatim to
  // every cleaner on the run, which put the customer's full price on every
  // stop, every other cleaner's stops in the list, and a "- Jane owes $340"
  // line for each client on the route into a text message to a subcontractor.
  // A crew body now carries that person's stops, that person's cut, and the
  // count of stops still unconfirmed. Nothing else. Same head, same GSM-7
  // discipline, same stop-boundary split.
  function sheetBlocksFor(cleanerKey = null) {
    const rows = cleanerKey
      ? view.filter(x => rowIsFor(x, cleanerKey))
      : view;

    const head = [`Day sheet - ${longDate}`];
    if (wx) {
      // Celsius: open-meteo is queried with no temperature_unit, which is its
      // metric default. "24C" not "24°" — the degree sign is UCS-2 and the unit
      // letter is the part that was actually missing.
      head.push(`Weather: ${wx.label}${wx.tmax != null ? ` ${wx.tmax}C` : ''} - ${wxLine}`);
    } else if (wxDown) {
      head.push('Weather: forecast unavailable');
    } else if (wxBeyond) {
      head.push('Weather: outside the 7-day forecast');
    }
    head.push('');

    const stops = [];
    for (const { j, c } of rows) {
      const bits = [
        fmtTime(j.time) || 'anytime',
        stopName(j, c),
        c?.address || '',
        j.service || '',
        cleanerKey ? crewStopMoney(j) : stopMoney(j),
        // On a one-person sheet every stop carries the same name, so the
        // column is noise that costs segments. On the owner's copy a commercial
        // day block names its whole crew, not just the first of them.
        cleanerKey ? '' : rowCrew(j).map(displayCleaner).join(', ')
      ].filter(Boolean);
      const block = [bits.join(' - ')];
      const notes = [...(c?.access || []), ...(c?.pets || [])];
      if (notes.length) block.push('   - ' + notes.join(' - '));
      stops.push(block);
    }

    const tail = [];
    if (cleanerKey) {
      // Only the rows that pay. A day of nothing but a commercial site is not
      // a $0.00 day, so the line is withheld rather than stated wrong.
      const paid = rows.filter(x => !x.j._synthetic);
      if (paid.length > 0) {
        const cut = paid.reduce((s, x) => s + jobCut(x.j), 0);
        tail.push('', `Your cut today - ${moneyCents(cut)}`);
      }
      // The only flag a cleaner can act on standing in a driveway. Who owes
      // what is the owner's ledger and stays on the owner's screen.
      const openStops = paid.filter(x => !isJobDone(x.j) && x.j.status !== 'confirmed').length;
      if (openStops > 0) {
        tail.push('', 'Flags', `- ${openStops} stop${openStops === 1 ? '' : 's'} not confirmed`);
      }
    } else {
      // The crew copy states the day's own pay once, at the bottom of the run,
      // so a texted or pasted sheet answers "what's today worth to me?" without
      // opening the app. The owner's copy is unchanged.
      if (crewView && run.length > 0) {
        tail.push('', `Your cut today - ${moneyCents(cutTotal)}`);
      }
      if (hasFlags) {
        tail.push('', 'Flags');
        if (unconfirmed.length) {
          tail.push(`- ${unconfirmed.length} stop${unconfirmed.length === 1 ? '' : 's'} not confirmed`);
        }
        for (const u of unpaidOnRoute) {
          tail.push(`- ${u.name} owes ${money(u.amount)}${u.count > 1 ? ` (${u.count} invoices)` : ''}`);
        }
      }
    }
    return {
      rows,
      head: head.map(toGsm7),
      stops: stops.map(b => b.map(toGsm7)),
      tail: tail.map(toGsm7)
    };
  }
  // The viewer's own sheet: what the Copy button writes and what the counter
  // beside it measures. The crew bodies are composed per person, below.
  const viewerBlocks = $derived(sheetBlocksFor(null));

  const sheetText = $derived(
    [...viewerBlocks.head, ...viewerBlocks.stops.flat(), ...viewerBlocks.tail].join('\n')
  );

  // ─── THE DAY SHEET WAS SILENTLY REJECTED ON BUSY DAYS ────────────────────
  // twilioSend refuses any body over SERVER_BODY_LIMIT characters and answers
  // with a bare "Body too long (max 1600 chars)", which reached the crew as
  // "Send failed" and nothing else — on exactly the days the sheet matters
  // most. MEASURED, not estimated: a 12-stop day of real Collingwood /
  // Thornbury / Wasaga records with their access notes is 1,625 characters,
  // and it is already ASCII — the em-dash work saved 14 segments on this body
  // but not one character of its length. The 4-stop Tuesday that everybody
  // tested with is 680, which is why this shipped invisible for months.
  //
  // SPLIT, DO NOT REFUSE. That is the whole judgement call here, and the reason
  // is that the alternatives are worse: a truncated sheet loses a stop, which
  // is a missed job; and a refusal on a twelve-stop Saturday hands the crew
  // nothing at all on the busiest morning of the week. So the sheet is cut at
  // STOP BOUNDARIES — never inside one — into numbered parts, sent in order,
  // each one whole. Numbering is on the first line of every part because SMS
  // delivery order is not guaranteed and a crew member has to be able to see
  // that part 2 of 3 is not the whole day.
  //
  // The one case that CANNOT be split is a single stop whose own block is over
  // budget (a pathological address or a paragraph of access notes). That
  // refuses, by name, so the operator knows which record to shorten.
  //
  // THE SPLIT ITSELF LIVES IN sms-encoding.js, not here. It is arithmetic over
  // a limit the server owns, it has exactly one correct answer, and a $derived
  // inside a Svelte component cannot be imported by a plain-node test — so the
  // rule that keeps a twelve-stop Saturday deliverable was the one rule in this
  // file nothing could assert. `planMessageParts` is that same logic as a pure
  // function, and `scripts/daysheet-limits.test.mjs` drives it with a measured
  // twelve-stop sheet.
  function planFor(sheetBlocks) {
    return planMessageParts(
      { head: sheetBlocks.head, blocks: sheetBlocks.stops, tail: sheetBlocks.tail },
      {
        limit: SERVER_BODY_LIMIT,
        firstSuffix: (total) => ` (1 of ${total})`,
        partHeader: (n, total) => `Day sheet ${n} of ${total} - ${longDate}`
      }
    );
  }
  // Which stop refused, by the name the crew reads on the row — taken from the
  // rows the body was composed from rather than scraped back out of the line.
  function tooLongName(plan, rows) {
    if (plan.ok) return '';
    const x = plan.tooLongAt != null ? rows[plan.tooLongAt] : null;
    return x ? stopName(x.j, x.c) : '';
  }

  // ONE PLAN PER CLEANER. Each crew member's body is their own stops, so the
  // length, the split and therefore the price differ per person: a five-stop
  // day where one cleaner has four of them is not five identical texts. The
  // too-long refusal is per person too — one cleaner's pathological access
  // note must not silence the whole crew's morning.
  const crewPlans = $derived.by(() => textable.map((t) => {
    const blocks = sheetBlocksFor(t.key);
    const plan = planFor(blocks);
    return { ...t, plan, tooLong: tooLongName(plan, blocks.rows) };
  }));
  const crewBlocked = $derived(crewPlans.filter(p => !p.plan.ok));
  // The longest anybody's sheet arrives as. Parts are numbered, so a crew
  // member who gets two texts can see that part 2 of 2 is not the whole day.
  const crewSplit = $derived(crewPlans.reduce(
    (n, p) => Math.max(n, p.plan.ok ? p.plan.parts.length : 0), 0));
  // Why a sheet cannot be sent, as a CLAUSE. It follows a name in the toast and
  // it follows "Chris didn't get it — " in the send report, so it never opens
  // with a name of its own or the footer says the name twice.
  function tooLongWhy(stop) {
    return (stop ? `the stop for ${stop}` : 'one stop')
      + ' is longer than a whole message on its own. Trim its access notes or address and try again.';
  }
  function tooLongRefusal(name, stop) {
    return `${name}'s day sheet won't fit in a text — ${tooLongWhy(stop)}`;
  }

  // What the operator sees before they tap Send: what the sheet on this screen
  // costs, and — only when it matters — that it arrives as more than one text.
  const sheetSeg = $derived(smsParts(sheetText));
  const sheetPlan = $derived(planFor(viewerBlocks));
  // THE PRICE OF THE TAP, not the price of the body: the sheet goes to every
  // reachable cleaner, so a three-person crew pays three times, and a split day
  // pays for every part. It is a CEILING now, not an estimate — each crew body
  // carries only that person's stops and none of the owner's flag lines, so it
  // is at most as long as the sheet measured here. Said as "up to" rather than
  // quietly under-reported. All-in, Canadian carrier pass-through included.
  const sheetSpend = $derived.by(() => {
    const perPerson = sheetPlan.ok
      ? sheetPlan.parts.reduce((n, body) => n + smsParts(body).segments, 0)
      : sheetSeg.segments;
    return { perPerson, total: perPerson * Math.max(1, textable.length) };
  });

  // ─── Actions ─────────────────────────────────────────────────────────────
  async function copySheet() {
    try {
      await navigator.clipboard.writeText(sheetText);
      toast.success('Day sheet copied');
    } catch (e) {
      toast.error(actionFailed('copy the day sheet', e));
    }
  }

  let confirmText = $state(false);
  let sending    = $state(false);
  // Per-recipient outcome, rendered in the footer. One blanket "2 sends failed"
  // told a crew chief nothing actionable: which two, and did they get half a
  // sheet? Both answers live here.
  let sendReport = $state(null);   // { ok: [name], failed: [{name, why, got, of}] }

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  // Sequential, with a beat between requests. The old loop fired one fetch per
  // crew member with no gap and no cap; five cleaners meant five concurrent
  // twilioSend invocations, which is how a rate limit turns into a morning with
  // no day sheet. A ~250ms gap costs a five-person crew about a second.
  const SEND_GAP_MS = 250;
  // The offline outbox already took the text; say so in the same words the
  // composer uses, and never in red — nothing failed.
  const OFFLINE_QUEUED = "No signal — it'll send by itself when you're back in range.";

  async function textCrew() {
    if (sending || crewPlans.length === 0) return;
    // Nobody can be sent to at all: name the record that has to change. The
    // refusal the server gives ("Body too long (max 1600 chars)") names
    // nothing and reaches a cleaner on a driveway as "Send failed".
    if (crewBlocked.length === crewPlans.length) {
      toast.error(tooLongRefusal(crewBlocked[0].name, crewBlocked[0].tooLong), { duration: 10000 });
      return;
    }
    sending = true;
    sendReport = null;
    const ok = [], failed = [];
    let queued = false;
    for (const t of textable) {
      // Composed HERE, per person: this cleaner's stops, this cleaner's cut.
      // The old loop sent one body — the owner's, with every stop's customer
      // price and a line naming who on the route owes money — to all of them.
      const blocks = sheetBlocksFor(t.key);
      const plan = planFor(blocks);
      // One person's sheet refusing is that person's problem, reported by
      // name; the rest of the crew still gets their morning.
      if (!plan.ok) {
        failed.push({ name: t.name, why: tooLongWhy(tooLongName(plan, blocks.rows)), got: 0, of: 0 });
        continue;
      }
      const of = plan.parts.length;
      let got = 0, why = '';
      for (const body of plan.parts) {
        try {
          const r = await sendSMS({ toPhone: t.phone, body, sender: 'v2-daysheet' });
          if (r?.queued) queued = true;
          got++;
        } catch (e) {
          why = e?.message || actionFailed('send the day sheet', e);
          break;
        }
        if (got < of) await sleep(SEND_GAP_MS);
      }
      if (got === of) ok.push(t.name);
      else failed.push({ name: t.name, why, got, of });
      await sleep(SEND_GAP_MS);
    }
    sending = false;
    sendReport = { ok, failed };
    if (ok.length && !failed.length) {
      if (queued) toast.info(OFFLINE_QUEUED);
      else toast.success(crewSplit > 1
        ? `Day sheet texted to ${nameList(ok)} in ${crewSplit} parts`
        : `Day sheet texted to ${nameList(ok)}`);
    } else if (ok.length) {
      toast.warn(`Sent to ${nameList(ok)} — ${nameList(failed.map(f => f.name))} did not get it`);
    } else {
      toast.error(`Nobody got the day sheet — ${failed[0]?.why || 'send failed'}`);
    }
  }

  function statusMeta(j) {
    // A commercial day block carries no job stamps — its STAGE is its status,
    // and the stage vocabulary belongs to commercialLedger. Falling through to
    // the job ladder labelled a site the crew was standing on "Scheduled".
    if (j._synthetic) {
      const m = commercialStageMeta(j.status);
      return { label: m.label, tone: m.tone };
    }
    if (isJobDone(j))            return { label: 'Done',      tone: 'green' };
    if (j.status === 'confirmed') return { label: 'Confirmed', tone: 'cobalt' };
    return { label: 'Scheduled', tone: 'amber' };
  }

  // ─── OMW ladder — drive the run from the sheet (today only) ─────────────
  // Per-stop progress reads straight off the stamps the store helpers write
  // (omwAt/arrivedAt/startedAt/completedAt); the action row only offers the
  // steps that haven't happened yet. One flow open at a time — starting a
  // new one quietly folds any other stop's chips/confirms away.
  const isToday = $derived(date === todayISO());

  const ETA_OPTIONS = [
    { key: 'now', label: 'Now',     eta: 'now',          suffix: '' },
    { key: '20',  label: '~20 min', eta: 'about 20 min', suffix: ' Should be about 20 min.' },
    { key: '45',  label: '~45 min', eta: 'about 45 min', suffix: ' Should be about 45 min.' }
  ];

  let etaFor     = $state(null);  // job id currently picking an ETA chip
  let omwConfirm = $state(null);  // { jobId, clientId, phone, name, etaLabel, body }
  let doneOffer  = $state(null);  // { jobId, clientId, phone, name, body } — optional post-done text
  let stopBusy   = $state(null);  // `${jobId}:${action}` while a write is in flight

  // Transient flow state dies with the view that opened it. The sheet is not
  // destroyed on close and the `date` prop changes under it whenever Sam
  // scrubs the week strip, so a half-finished flow used to SURVIVE both: mark
  // a stop done, close the sheet, reopen it an hour later — and the wrap-up
  // SMS confirm was still sitting there, one tap from texting a customer about
  // a job they'd forgotten was even in progress. Worse across a date change,
  // where the pending confirm belonged to a different day entirely.
  $effect(() => {
    void open; void date;
    etaFor     = null;
    omwConfirm = null;
    doneOffer  = null;
    // A half-finished reorder dies with the day it was drawn for, same rule.
    ordering   = false;
    draftIds   = [];
    dragId     = null;
    // An armed-but-unpicked camera target too — an in-flight UPLOAD is left
    // alone on purpose: the crew closing the sheet must not lose the shot.
    photoTarget = null;
    // The crew-text confirm and its delivery report belong to ONE day's sheet.
    // An armed confirm surviving a date scrub is one tap from texting the crew
    // a different day's run, and a report reading "Duk didn't get it" over
    // Thursday's stops when it was Tuesday's send is worse than no report.
    confirmText = false;
    sendReport  = null;
  });

  function smsCtx(j, c) {
    return {
      name:    c?.name || j.clientName || '',
      date:    relativeDay(j.date),
      time:    fmtTime(j.time) || '',
      service: j.service || c?.service || '',
      // CUSTOMER BOUNDARY — stated to the cent. money() rounds to whole
      // dollars for in-app density, so an on-my-way text quoted $1,130 for a
      // job the card reader charges $1,130.45.
      total:   moneyCents(j.total)
    };
  }
  function templateBody(key) {
    return (getTemplates() || []).find(t => t.key === key)?.body || '';
  }
  function stampTime(iso) {
    const d = new Date(iso);
    return isNaN(d) ? '' : ' ' + d.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });
  }
  function stageText(j) {
    if (isJobDone(j) || j.completedAt) return 'Done' + stampTime(j.completedAt);
    if (j.startedAt) return 'Started' + stampTime(j.startedAt);
    if (j.arrivedAt) return 'On site' + stampTime(j.arrivedAt);
    if (j.omwAt) {
      const eta = j.omwEta && j.omwEta !== 'now' ? ' · ETA ' + j.omwEta : '';
      return 'On the way' + stampTime(j.omwAt) + eta;
    }
    // Before the first rung: say what hasn't happened, not the booking status
    // again — "Confirmed" sat right above a line that read "Scheduled".
    return 'Not started';
  }

  function openEta(jobId) {
    omwConfirm = null;
    doneOffer  = null;
    etaFor     = jobId;
  }
  function pickEta(j, c, opt) {
    etaFor = null;
    if (j._synthetic) return;
    const phone = normalizePhone(c?.phone || '');
    if (!phone) return;  // button is disabled without a phone; belt-and-braces
    omwConfirm = {
      jobId:    j.id,
      clientId: j.clientId ?? null,
      phone,
      name:     c?.name || j.clientName || 'client',
      etaLabel: opt.eta,
      body:     renderTemplate(templateBody('omw'), smsCtx(j, c)) + opt.suffix
    };
  }
  async function doSendOmw() {
    const o = omwConfirm;
    if (!o || stopBusy) return;
    omwConfirm = null;
    stopBusy = o.jobId + ':omw';
    try {
      const r = await sendSMS({ toPhone: o.phone, body: o.body, clientId: o.clientId, jobId: o.jobId, sender: 'v2-daysheet' });
      await omwJob(o.jobId, o.etaLabel);
      // Out of range the outbox took it and nothing failed, so it is not
      // announced as a success that already happened.
      if (r?.queued) toast.info(OFFLINE_QUEUED);
      else toast.success('On-my-way text sent');
    } catch (e) {
      toast.error(actionFailed('send the on-my-way text', e));
    } finally {
      stopBusy = null;
    }
  }

  async function doStart(j) {
    if (j._synthetic || j.startedAt || stopBusy) return;
    stopBusy = j.id + ':start';
    try { await startJob(j.id); toast.success('Job started'); }
    catch (e) { toast.error(actionFailed('start that job', e)); }
    finally { stopBusy = null; }
  }

  async function doDone(j, c) {
    // A synthetic commercial row has no job document to stamp; its stage moves
    // on the project itself, which is what "Open project" is for.
    if (j._synthetic || stopBusy) return;
    stopBusy = j.id + ':done';
    try {
      await markJobDone(j.id);
      // The moment the work is finished is the moment the number means
      // something. Plainly, once, and only on a crew device — the owner
      // marking a stop done is not being told what he owes himself.
      toast.success(crewView
        ? `Marked done — ${moneyCents(jobCut(j))} to you`
        : 'Marked done');
      // Optional follow-up: offer the 'done' template — only when there's a
      // phone to send it to, and always behind its own inline confirm.
      const phone = normalizePhone(c?.phone || '');
      if (phone) {
        doneOffer = {
          jobId:    j.id,
          clientId: j.clientId ?? null,
          phone,
          name:     c?.name || j.clientName || 'client',
          body:     renderTemplate(templateBody('done'), smsCtx(j, c))
        };
      }
    } catch (e) {
      toast.error(actionFailed('mark that job done', e));
    } finally {
      stopBusy = null;
    }
  }
  async function doSendDone() {
    const o = doneOffer;
    if (!o || stopBusy) return;
    doneOffer = null;
    stopBusy = o.jobId + ':donesms';
    try {
      const r = await sendSMS({ toPhone: o.phone, body: o.body, clientId: o.clientId, jobId: o.jobId, sender: 'v2-daysheet' });
      if (r?.queued) toast.info(OFFLINE_QUEUED);
      else toast.success('Wrap-up text sent');
    } catch (e) {
      toast.error(actionFailed('send the wrap-up text', e));
    } finally {
      stopBusy = null;
    }
  }

  // ─── Stop photos — capture AT the stop ───────────────────────────────────
  // photos.js already owns the whole pipeline (compress → EXIF-strip →
  // upload, offline queue in IndexedDB, honest failure copy); this surface
  // adds only the crew-side trigger it never had: one camera button per stop
  // that shoots straight into the job's `photos/jobs/{id}` prefix — the same
  // prefix JobDrill's PhotoStrip lists, so a photo taken from the sheet is
  // already on the job when Sam opens the drill. Nothing here writes
  // Firestore; the photos live in Storage under the path alone.
  let photoCounts    = $state(new Map());  // job id -> uploaded count (listPhotos)
  let queuedByPrefix = $state(new Map());  // storage prefix -> photos parked offline
  // Busy is PER STOP, not one lock over the whole run. With no signal an upload
  // does not resolve until the Storage SDK exhausts its own retry window —
  // minutes, not seconds — and a single shared flag meant the first shot taken
  // out of range killed the camera for every remaining stop, which is precisely
  // the drive the crew is on when they're out of range.
  let photoBusy      = $state(new Map());  // job id -> { pct, offline }
  let photoInput     = $state(null);
  let photoTarget    = null;               // job armed at tap, read on file pick
  // Known before the tap, so the button can say what will happen instead of
  // discovering it halfway through a stalled percentage.
  let netOnline      = $state(true);
  $effect(() => {
    if (!open) return;
    netOnline = isOnline();
    return onNetChange((s) => { netOnline = s.online; });
  });

  function jobPrefix(id) { return resolvePrefix(id, 'jobs'); }

  // The chip counts what the crew would see in the drill: real objects in the
  // bucket PLUS anything parked on this phone waiting for signal.
  function photoCountFor(id) {
    const prefix = jobPrefix(id);
    return (photoCounts.get(id) ?? 0) + (prefix ? (queuedByPrefix.get(prefix) || 0) : 0);
  }

  // Counts are fetched once per distinct day-of-stops, not on every store
  // tick — `run` recomputes on any store write, and a listAll per stop per
  // keystroke would hammer the bucket for a decoration.
  let countToken = 0;
  let countSig = '';
  async function refreshCounts() {
    const mine = ++countToken;
    const stops = run.filter(x => !x.j._synthetic).map(x => x.j.id).filter(id => id != null);
    const next = new Map(photoCounts);
    for (const id of stops) {
      const prefix = jobPrefix(id);
      if (!prefix) continue;
      try {
        const list = await listPhotos(prefix);
        if (mine !== countToken) return;
        next.set(id, list.length);
      } catch (_) {
        // Offline or a listing hiccup — the chip simply doesn't update. A
        // count is decoration; only an actual upload gets to speak about
        // failure, and it does, below.
      }
    }
    if (mine === countToken) photoCounts = next;
  }

  $effect(() => {
    if (!open) { countSig = ''; return; }
    const sig = date + '|' + run.map(x => x.j.id).filter(id => id != null).join(',');
    if (sig === countSig) return;
    countSig = sig;
    refreshCounts();
  });

  // Parked uploads, straight from the queue in photos.js — a photo taken
  // offline shows in the chip immediately, and when the radio returns and the
  // queue drains on its own, the re-count turns it into a real one instead of
  // letting the chip silently drop.
  let prevQueued = 0;
  $effect(() => {
    if (!open) return;
    return onPhotoQueueChange((all) => {
      const m = new Map();
      for (const q of all) m.set(q.prefix, (m.get(q.prefix) || 0) + 1);
      if (all.length < prevQueued) refreshCounts();
      prevQueued = all.length;
      queuedByPrefix = m;
    });
  });

  function setPhotoBusy(id, val) {
    const next = new Map(photoBusy);
    if (val) next.set(id, val); else next.delete(id);
    photoBusy = next;
  }

  function snapPhoto(j) {
    if (j._synthetic || photoBusy.has(j.id)) return;
    photoTarget = j;
    photoInput?.click();
  }

  async function onPhotoPick(e) {
    const input = e.currentTarget;
    const files = Array.from(input.files || []);
    // Clearing the input matters: picking the SAME file twice in a row fires
    // no change event the second time (same rule PhotoStrip states).
    try { input.value = ''; } catch {}
    const j = photoTarget;
    photoTarget = null;
    if (!j || files.length === 0) return;
    await runUpload(j, files);
  }

  async function runUpload(j, files) {
    const prefix = jobPrefix(j.id);
    if (!prefix || photoBusy.has(j.id)) return;
    // SAID UP FRONT, BEFORE ANYTHING SPINS. photos.js still compresses the shot
    // and parks it in IndexedDB, so nothing is lost — but the wire attempt
    // underneath burns the SDK's whole upload-retry window before it admits
    // there's no path, and a percentage frozen at 18% for that long is a lie a
    // cleaner acts on (they stand there waiting, or they close the app).
    const offline = !isOnline();
    if (offline) {
      toast.warn(
        "No signal — this photo can't go up yet. It's held on this phone and uploads by itself once you're back in range; keep the app open until it does.",
        { key: 'photo:nosignal', icon: 'cloud', duration: 9000 }
      );
    }
    setPhotoBusy(j.id, { pct: 0, offline });
    try {
      const res = await uploadPhotos(prefix, files, {
        uploadedBy: viewerName(),
        existingCount: photoCountFor(j.id),
        onProgress: (p) => setPhotoBusy(j.id, { pct: p.overallPct, offline })
      });
      if (res.uploaded.length) {
        photoCounts = new Map(photoCounts).set(
          j.id, (photoCounts.get(j.id) ?? 0) + res.uploaded.length
        );
      }
      if (res.queued.length) {
        // Offline is neither a failure nor a lie: photos.js compressed the
        // shot, parked it in IndexedDB, and sends it by itself when the radio
        // returns. Say exactly that (same copy PhotoStrip uses) — unless the
        // tap already said it, in which case this is the confirmation that it
        // actually landed in the parking spot, not a second copy of the notice.
        toast.warn(
          offline
            ? (res.queued.length === 1
              ? 'Photo held on this phone — it goes up by itself when the signal returns.'
              : `${res.queued.length} photos held on this phone — they go up by themselves when the signal returns.`)
            : (res.queued.length === 1
              ? "No signal — the photo is saved on this phone and uploads by itself when you're back in range."
              : `No signal — ${res.queued.length} photos are saved on this phone and upload by themselves when you're back in range.`),
          { key: offline ? 'photo:parked' : 'photo:queued', icon: 'cloud', duration: 9000 }
        );
        if (res.queued.some((q) => q.durable === false)) {
          toast.warn(
            'This browser can\'t hold photos while offline — keep the app open until they upload.',
            { key: 'photo:nodurable', icon: 'flag', duration: 10000 }
          );
        }
      }
      const bad = res.failed[0] || res.skipped[0];
      if (bad) {
        // Retry only where a second attempt can actually change the outcome —
        // a HEIC or too-large file fails identically forever, and the message
        // already names the real fix.
        const transient = bad.kind === 'unknown' || bad.kind === 'unauthenticated';
        toast.error(bad.message, {
          key: 'photo:' + bad.kind,
          ...(transient ? { actionLabel: 'Retry', action: () => runUpload(j, files) } : {})
        });
      } else if (res.uploaded.length && !res.queued.length) {
        toast.success(
          res.uploaded.length === 1 ? 'Photo added.' : `${res.uploaded.length} photos added.`,
          { key: 'photo:added' }
        );
      }
    } catch (err) {
      console.error('[DaySheet] photo upload failed', err);
      toast.error("Couldn't add that photo.", {
        key: 'photo:run',
        actionLabel: 'Retry',
        action: () => runUpload(j, files)
      });
    } finally {
      setPhotoBusy(j.id, null);
    }
  }
</script>

<Modal bind:open placement="right" size="md">
  <div class="ds">

    <!-- Header — the sheet's identity + the day's weather verdict. -->
    <header class="ds-head">
      <div class="ds-head-main">
        <span class="ds-eyebrow">Day sheet</span>
        <h2 class="ds-title">{relativeDay(date) || longDate}</h2>
        <p class="ds-date">{longDate}</p>
      </div>
      {#if wx}
        <span class="wx-chip" data-rating={wx.rating} title="Cleaning conditions: {wx.rating}">
          <span class="wx-dot" aria-hidden="true"></span>
          <span class="wx-main">{wx.label}{wx.tmax != null ? ` ${wx.tmax}°` : ''}</span>
          <span class="wx-line">{wxLine}</span>
        </span>
      {:else if wxDown}
        <span class="wx-chip" data-rating="none" title="The forecast service could not be reached">
          <span class="wx-dot" aria-hidden="true"></span>
          <span class="wx-line">Forecast unavailable</span>
        </span>
      {:else if wxBeyond}
        <span class="wx-chip" data-rating="none" title="The forecast only reaches seven days out">
          <span class="wx-dot" aria-hidden="true"></span>
          <span class="wx-line">Outside the 7-day forecast</span>
        </span>
      {/if}
    </header>

    {#if run.length === 0}
      <!-- Empty day — one quiet sentence and what would fill it. No boxed
           glyph: an empty day is a fact, not an error state. -->
      <div class="ds-empty">
        <p class="ds-empty-lead">No jobs on the board — enjoy it or go sell.</p>
        <p class="ds-empty-sub">Stops scheduled for {longDate} will compose themselves into the brief here.</p>
      </div>
    {:else}

      <!-- The run — every stop in drive order (saved order, else time). -->
      <section class="ds-sec">
        <header class="sec-head">
          <span class="sec-label">The run</span>
          <span class="sec-side">
            <!-- Whose money. A cleaner's header states their own day's pay;
                 the owner's states the day's revenue, exactly as before. -->
            <span class="sec-meta num">{run.length} stop{run.length === 1 ? '' : 's'} · {crewView ? 'your cut ' + moneyCents(cutTotal) : money(dayTotal)}</span>
            {#if canManage() && run.length > 1}
              {#if !ordering}
                <button class="ord-toggle" type="button" title="Reorder the run into drive order" onclick={startOrdering}>Reorder</button>
              {:else}
                {#if hasSavedOrder}
                  <button class="ds-link" type="button" disabled={orderBusy} title="Clear the saved order — back to plain time order" onclick={resetOrder}>Time order</button>
                {/if}
                <button class="ord-toggle" type="button" disabled={orderBusy} onclick={cancelOrdering}>Cancel</button>
                <button class="ord-toggle save" type="button" disabled={orderBusy} onclick={saveOrder}>{orderBusy ? 'Saving…' : 'Save order'}</button>
              {/if}
            {/if}
          </span>
        </header>
        <ol class="stops">
          {#each view as { j, c }, i (j.id ?? `${j.date}-${j.time}-${i}`)}
            {@const sm = statusMeta(j)}
            {@const warn = warnById.get(j.id)}
            <!-- Drag is a desktop accelerant only; the buttons in .ord-row are
                 the accessible path, so the row itself stays non-interactive. -->
            <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
            <li
              class="stop"
              class:dragging={dragId === j.id}
              class:orderable={ordering && !j._synthetic}
              draggable={ordering && !j._synthetic}
              ondragstart={(e) => onDragStart(e, j.id)}
              ondragover={(e) => onDragOver(e, j.id)}
              ondrop={onDrop}
              ondragend={() => (dragId = null)}
            >
              <div class="stop-time num">{fmtTime(j.time) || '—'}</div>
              <div class="stop-main">
                <div class="stop-name">{stopName(j, c)}</div>
                {#if j.service}
                  <div class="stop-service">{j.service}</div>
                {/if}
                {#if c?.address}
                  <div class="stop-addr"><Icon name="map-pin" size={11} /><span class="stop-addr-text">{c.address}</span></div>
                {/if}
                {#if c?.access?.length || c?.pets?.length}
                  <div class="stop-knows"><CrewKnows client={c} max={3} /></div>
                {/if}
                <!-- The customer said when they can take us. A violated window
                     WARNS — it never blocks: Sam may know something the text
                     doesn't. While ordering, a satisfied window is shown too,
                     so the constraint is visible before it's broken. -->
                {#if warn}
                  <div class="stop-win">
                    <span class="flag-dot amber" aria-hidden="true"></span>
                    <span class="stop-win-text">Asked “{warn.label}” — this order reaches them around {warn.estLabel}</span>
                  </div>
                {:else if ordering && stopWindows.get(j.id)}
                  <div class="stop-win">
                    <span class="flag-dot green" aria-hidden="true"></span>
                    <span class="stop-win-text">Asked “{stopWindows.get(j.id)}”</span>
                  </div>
                {/if}
              </div>
              <div class="stop-side">
                <!-- A commercial project bills once for the whole job, so its
                     day rows carry no dollar at all rather than a share of one
                     that would multiply the contract by its own day count. -->
                {#if !j._synthetic}
                  <div class="stop-total num">{stopMoney(j)}</div>
                  {#if crewView}
                    <!-- Said on every row, not just once at the top: the column
                         a cleaner glances at down a run has to be unambiguous
                         about whose money it is. -->
                    <div class="stop-cut-cap">your cut</div>
                  {/if}
                {/if}
                <div class="stop-pills">
                  {#if j.id != null && !j._synthetic}
                    <!-- Capture AT the stop — rear camera in one tap, straight
                         onto this job's photo prefix. The count chip rides
                         inside the button so the photo state costs the row one
                         object, not two. -->
                    {@const camN = photoCountFor(j.id)}
                    {@const camBusy = photoBusy.get(j.id) || null}
                    <button
                      class="cam-btn"
                      type="button"
                      disabled={!!camBusy}
                      aria-busy={!!camBusy}
                      title={camBusy
                             ? (camBusy.offline
                               ? 'No signal — this photo is held on the phone and goes up when you’re back in range'
                               : 'Uploading…')
                           : !netOnline ? 'No signal — a photo taken now is held on this phone until you’re back in range'
                           : camN > 0 ? `Add a photo — ${camN} already on this job`
                           : 'Take a photo of this job'}
                      aria-label="Take a photo of {stopName(j, c)}{camN > 0 ? ` — ${camN} on file` : ''}"
                      onclick={() => snapPhoto(j)}
                    >
                      {#if camBusy?.offline}
                        <!-- A percentage that cannot move is worse than no
                             percentage. Amber dot + the word, and the toast
                             already said what happens next. -->
                        <span class="flag-dot amber" aria-hidden="true"></span>
                        <span class="cam-wait">held</span>
                      {:else if camBusy}
                        <span class="cam-pct num">{camBusy.pct}%</span>
                      {:else}
                        <Icon name="image" size={14} />
                        {#if camN > 0}<span class="cam-n num">{camN}</span>{/if}
                      {/if}
                    </button>
                  {/if}
                  <!-- A commercial day block names a CREW; `cleaner` is only
                       the first of them, and a row that shows one name of three
                       reads like the other two are somewhere else today. -->
                  {#each rowCrew(j) as who (who)}
                    <span class="stop-cleaner">{displayCleaner(who)}</span>
                  {/each}
                  <StatusPill label={sm.label} tone={sm.tone} />
                </div>
              </div>

              {#if j._synthetic}
                <!-- A read-only row, and OWNER-ONLY beyond the row itself. The
                     project drill states the contract value, the bill and what
                     the customer still owes; a cleaner has no route into the
                     commercial world anywhere else in this app (Shell's
                     cleanerNav has no /commercial), and opening that door from
                     the morning sheet is the on-screen twin of the day-sheet
                     text leak. The crew keep the row — they are standing on
                     that site today — and nothing behind it. -->
                {#if !crewView}
                  <div class="stop-run">
                    <div class="stop-acts">
                      <button
                        class="act"
                        type="button"
                        aria-label="Open the commercial project for {stopName(j, c)}"
                        onclick={() => goProject(j)}
                      >Open project</button>
                      {#if j.projectValue > 0}
                        <span class="act-hint num">{money(j.projectValue)} contract</span>
                      {/if}
                    </div>
                  </div>
                {/if}
              {:else if ordering}
                <!-- Reorder controls — position, then up/down. Real buttons:
                     they work from a phone and a keyboard, drag is extra. -->
                <div class="ord-row">
                  <span class="ord-pos num" aria-hidden="true">{i + 1}</span>
                  <button
                    class="ord-btn"
                    type="button"
                    aria-label="Move {stopName(j, c)} earlier in the run"
                    disabled={i === 0 || orderBusy}
                    onclick={() => moveStop(j.id, -1)}
                  ><Icon name="chevron-up" size={14} /></button>
                  <button
                    class="ord-btn"
                    type="button"
                    aria-label="Move {stopName(j, c)} later in the run"
                    disabled={i === orderableCount - 1 || orderBusy}
                    onclick={() => moveStop(j.id, 1)}
                  ><Icon name="chevron-down" size={14} /></button>
                </div>
              {:else if isToday && j.id != null}
                <!-- OMW ladder — today only. Progress off the stamps, then the
                     quiet action row for whatever steps remain. -->
                {@const phone = normalizePhone(c?.phone || '')}
                {@const jobDone = isJobDone(j)}
                <div class="stop-run">
                  <!-- No role="status" here: it makes every stop on the run an
                       aria-live region, so one store update announces the whole
                       board. The stage is already visible text in .lad-text. -->
                  <!-- The stage in words, led by ONE mark: the accent dot while
                       the crew is out on this stop, the green dot once it is
                       done, nothing while it waits. It was a three-dot, two-rail
                       progress strip in cobalt — a progress bar by another name
                       (G3), in front of a word that already says the stage. -->
                  <div class="lad">
                    <span class="lad-dot" class:on={!jobDone && (!!j.omwAt || !!j.arrivedAt || !!j.startedAt)} class:done={jobDone} aria-hidden="true"></span>
                    <span class="lad-text">{stageText(j)}</span>
                  </div>

                  {#if etaFor === j.id}
                    <div class="eta-row">
                      <span class="eta-label">ETA</span>
                      {#each ETA_OPTIONS as opt (opt.key)}
                        <button class="eta-chip" type="button" onclick={() => pickEta(j, c, opt)}>{opt.label}</button>
                      {/each}
                      <button class="eta-chip eta-cancel" type="button" onclick={() => (etaFor = null)}>Cancel</button>
                    </div>
                  {:else if omwConfirm?.jobId === j.id}
                    <div class="sms-confirm">
                      <p class="sms-preview">{omwConfirm.body}</p>
                      <ConfirmInline
                        open={true}
                        danger={false}
                        label="Text {omwConfirm.name} {formatPhone(omwConfirm.phone)}?"
                        confirmLabel="Send"
                        onconfirm={doSendOmw}
                        oncancel={() => (omwConfirm = null)}
                      />
                    </div>
                  {:else if !jobDone}
                    <!-- Every action here is gated on a GLOBAL `stopBusy`
                         (`if (stopBusy) return`), but only the busy stop's own
                         button was disabled — so tapping Done on stop 3 while
                         stop 1 was writing did precisely nothing, silently, on
                         a surface a cleaner drives one-handed from a ladder.
                         The disabled state now matches the guard. -->
                    <div class="stop-acts">
                      {#if !j.omwAt}
                        <button
                          class="act"
                          type="button"
                          disabled={!phone || !!stopBusy}
                          title={phone ? "Text the client you're on the way" : (c ? 'No phone on file for this client' : 'This stop has no client record to text')}
                          onclick={() => openEta(j.id)}
                        >On my way</button>
                        <!-- Two different holes, two different fixes: add a
                             phone to a client, vs. link the stop to a client
                             at all. The old copy blamed the phone for both. -->
                        {#if !phone}<span class="act-hint">{c ? 'no phone on file' : 'no client record'}</span>{/if}
                      {/if}
                      {#if !j.startedAt}
                        <button
                          class="act"
                          type="button"
                          disabled={!!stopBusy}
                          onclick={() => doStart(j)}
                        >Start</button>
                      {/if}
                      <button
                        class="act"
                        type="button"
                        disabled={!!stopBusy}
                        onclick={() => doDone(j, c)}
                      >Done</button>
                    </div>
                  {/if}

                  {#if doneOffer?.jobId === j.id}
                    <div class="sms-confirm">
                      <p class="sms-preview">{doneOffer.body}</p>
                      <ConfirmInline
                        open={true}
                        danger={false}
                        label="Text {doneOffer.name} the wrap-up?"
                        confirmLabel="Send"
                        onconfirm={doSendDone}
                        oncancel={() => (doneOffer = null)}
                      />
                    </div>
                  {/if}
                </div>
              {/if}
            </li>
          {/each}
        </ol>
      </section>

      <!-- Flags — only when there's something to clear before wheels roll. -->
      {#if hasFlags}
        <section class="ds-sec">
          <header class="sec-head">
            <span class="sec-label">Flags</span>
            <span class="sec-meta num">{flagCount}</span>
          </header>
          <ul class="flags">
            {#if unconfirmed.length > 0}
              <li class="flag">
                <span class="flag-dot amber" aria-hidden="true"></span>
                <span class="flag-body">
                  <strong>{unconfirmed.length} stop{unconfirmed.length === 1 ? '' : 's'} not confirmed</strong>
                  <span class="flag-dim"> — text them?</span>
                </span>
              </li>
            {/if}
            {#each unpaidOnRoute as u (u.clientId)}
              <li class="flag">
                <span class="flag-dot red" aria-hidden="true"></span>
                <span class="flag-body">
                  <strong>{u.name}</strong>
                  <span class="flag-dim"> on today’s route owes </span>
                  <strong class="num">{money(u.amount)}</strong>
                  {#if u.count > 1}<span class="flag-dim"> ({u.count} invoices)</span>{/if}
                </span>
              </li>
            {/each}
          </ul>
        </section>
      {:else}
        <!-- The considered version of "no flags": silence here is a RESULT
             the crew earned, so say it once, quietly, instead of leaving a
             hole where a section was. -->
        <section class="ds-sec">
          <header class="sec-head">
            <span class="sec-label">Flags</span>
            <span class="sec-meta num">0</span>
          </header>
          <p class="ds-clear">
            <span class="flag-dot green" aria-hidden="true"></span>
            <!-- The crew sheet never checks the route's debts, so it must not
                 claim there are none. Same fact, only what was actually
                 looked at. -->
            {crewView ? 'Every stop confirmed.' : 'Every stop confirmed, nobody on the route owes money.'}
          </p>
        </section>
      {/if}
    {/if}

    <!-- One shared capture input for every stop row. `capture="environment"`
         opens the rear camera directly on a phone with no picker sheet in
         between (the same control PhotoStrip uses); which job it shoots into
         is whatever snapPhoto armed. -->
    <input
      bind:this={photoInput}
      class="cam-file"
      type="file"
      accept="image/*"
      capture="environment"
      onchange={onPhotoPick}
      tabindex="-1"
      aria-hidden="true"
    />
  </div>

  {#snippet footer()}
    <div class="ds-foot">
      <!-- Recipients and gaps are two separate facts and a partial roster has
           BOTH — the old either/or meant "2 of 3 crew are reachable" rendered
           as a clean send line with the third quietly dropped. -->
      {#if textTo || textGap || mapsInfo.missing > 0 || mapsInfo.skipped > 0}
        <div class="ds-foot-hint">
          {#if textTo}
            <span class="ds-foot-to">Texts {textTo}</span>
          {/if}
          {#if textGap}
            <span class="ds-foot-gap">
              <span class="flag-dot amber" aria-hidden="true"></span>
              <span class="ds-foot-gap-text">{textGap}</span>
              {#if noPhone.length > 0}
                <button class="ds-link" type="button" onclick={openCrewPage}>Crew page</button>
              {/if}
            </span>
          {/if}
          <!-- The Maps link never lies by omission: a stop it can't reach is
               named here, whether the hole is a missing address or the URL
               scheme's own 10-address ceiling. -->
          {#if mapsInfo.missing > 0}
            <span class="ds-foot-gap">
              <span class="flag-dot amber" aria-hidden="true"></span>
              <span class="ds-foot-gap-text">{mapsInfo.missing} stop{mapsInfo.missing === 1 ? ' has' : 's have'} no address on file — not in the Maps route.</span>
            </span>
          {/if}
          {#if mapsInfo.skipped > 0}
            <span class="ds-foot-gap">
              <span class="flag-dot amber" aria-hidden="true"></span>
              <span class="ds-foot-gap-text">Maps takes {MAPS_MAX_STOPS} stops per link — the last {mapsInfo.skipped} of this run {mapsInfo.skipped === 1 ? 'isn’t' : 'aren’t'} in it.</span>
            </span>
          {/if}
          <!-- WHO ACTUALLY GOT IT. One "2 sends failed" toast named nobody and
               said nothing about half-delivered sheets; a crew chief needs the
               name and, when the sheet went in parts, how many landed. -->
          {#if sendReport}
            {#each sendReport.failed as f (f.name)}
              <span class="ds-foot-gap">
                <span class="flag-dot red" aria-hidden="true"></span>
                <span class="ds-foot-gap-text">{f.name} didn’t get it{#if f.of > 1 && f.got > 0} — {f.got} of {f.of} parts arrived{/if} — {f.why}</span>
              </span>
            {/each}
            {#if sendReport.ok.length > 0}
              <span class="ds-foot-gap">
                <span class="flag-dot green" aria-hidden="true"></span>
                <span class="ds-foot-gap-text">Sent to {nameList(sendReport.ok)}.</span>
              </span>
            {/if}
          {/if}
        </div>
      {/if}
      <div class="ds-foot-actions">
        {#if mapsInfo.url}
          <a
            class="ds-btn ghost"
            href={mapsInfo.url}
            target="_blank"
            rel="noopener noreferrer"
            title="Turn-by-turn for the whole run, starting from your current location"
          >
            <Icon name="map-pin" size={14} /> Open run in Maps
          </a>
        {:else}
          <button
            class="ds-btn ghost"
            type="button"
            disabled
            title={run.length === 0 ? 'Nothing to map — no stops on this day' : 'No stop on this day has an address on file'}
          >
            <Icon name="map-pin" size={14} /> Open run in Maps
          </button>
        {/if}
        <button
          class="ds-btn ghost"
          type="button"
          disabled={run.length === 0}
          onclick={copySheet}
        >
          <Icon name="copy" size={14} /> Copy day sheet
        </button>
        <!-- WHAT THIS TEXT COSTS, beside the button that sends it. Information,
             not a warning: plain ink until the sheet genuinely won't fit in one
             message, and only then does it say how it will arrive.
             The dollar figure is ALL-IN (Canadian carrier pass-through
             included, sms-encoding.js SEGMENT_COST_CAD) and it prices the TAP,
             not the body — this sheet goes to every reachable cleaner, so a
             three-person crew pays three times. -->
        {#if run.length > 0 && textable.length > 0}
          <span class="seg-info" class:warn={crewBlocked.length > 0} title={crewBlocked.length === 0
              ? `${sheetSeg.chars} characters, ${sheetSeg.encoding}. Up to ${sheetSpend.total} billed segment${sheetSpend.total === 1 ? '' : 's'} across ${textable.length} crew — about ${formatSegmentCost(sheetSpend.total)} all-in. A ceiling: each cleaner's text carries only their own stops and their own cut, so the real bodies are shorter than this one.`
              : `${crewBlocked.map(p => p.name).join(', ')} can't be sent to: ${crewBlocked[0].tooLong ? 'the stop for ' + crewBlocked[0].tooLong : 'one stop'} is over the ${SERVER_BODY_LIMIT}-character limit on its own`}>
            <span class="num">{sheetSeg.chars}</span> chars · up to <span class="num">{formatSegmentCost(sheetSpend.total)}</span>{#if textable.length > 1} to <span class="num">{textable.length}</span> crew{/if}{#if crewSplit > 1}{' · '}longest arrives as <span class="num">{crewSplit}</span> texts{/if}{#if crewBlocked.length > 0}{' · '}<span class="num">{crewBlocked.length}</span> too long to send{/if}
          </span>
        {/if}
        {#if confirmText}
          <ConfirmInline
            bind:open={confirmText}
            danger={false}
            label={textable.length === 1
              ? `Text ${textable[0].name} the day sheet?`
              : `Text ${textable.length} crew members the day sheet?`}
            confirmLabel="Send"
            onconfirm={textCrew}
          />
        {:else}
          <button
            class="ds-btn primary"
            type="button"
            disabled={run.length === 0 || textable.length === 0 || sending}
            title={run.length === 0 ? 'Nothing to send — no stops on this day'
                 : textable.length === 0 ? textGap
                 : `Text this day sheet to ${textTo}`}
            onclick={() => (confirmText = true)}
          >
            <Icon name="send" size={14} /> {sending ? 'Sending…' : 'Text to crew'}
          </button>
        {/if}
      </div>
    </div>
  {/snippet}
</Modal>

<style>
  .ds { display: flex; flex-direction: column; gap: var(--s-6); }

  /* ─── Header ─── */
  .ds-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--s-4);
    flex-wrap: wrap;
  }
  .ds-head-main { min-width: 0; }
  .ds-eyebrow {
    display: block;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--ink-3);
  }
  .ds-title {
    margin: 4px 0 0;
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--ink-0);
  }
  .ds-date {
    margin: 3px 0 0;
    font-size: var(--t-sm);
    color: var(--ink-2);
  }
  /* Weather verdict — a line, not a capsule; tone lives in the dot only. */
  .wx-chip {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 4px 0;
    border: none;
    border-radius: 0;
    background: none;
    font-size: var(--t-xs);
    line-height: 1.35;
    max-width: 100%;
    min-width: 0;
  }
  /* Flat dots — the halo rings were the last glow left in this sheet. */
  .wx-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-3);
    flex: none;
  }
  .wx-chip[data-rating="good"] .wx-dot { background: var(--green); }
  .wx-chip[data-rating="fair"] .wx-dot { background: var(--amber); }
  .wx-chip[data-rating="poor"] .wx-dot { background: var(--red); }
  .wx-main { font-weight: 600; color: var(--ink-1); white-space: nowrap; }
  .wx-line { color: var(--ink-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  /* ─── Sections — open composition, hairline-ruled headers ─── */
  .ds-sec { min-width: 0; }
  .sec-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-3);
    padding-bottom: var(--s-2);
    border-bottom: 1px solid var(--line);
    margin-bottom: var(--s-2);
  }
  .sec-label {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0.01em;
  }
  .sec-meta {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
  }
  .num { font-variant-numeric: tabular-nums; }

  /* Right side of the run header — the count and the reorder controls. */
  .sec-side {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    flex-wrap: wrap;
    justify-content: flex-end;
    min-width: 0;
  }
  .ord-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 30px;
    padding: 0 var(--s-3);
    border-radius: var(--r-md);
    background: var(--fill-hover);
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out);
  }
  /* ─── HOVER IS A MOUSE TREATMENT ──────────────────────────────────────
     Every :hover in this sheet used to be ungated. On iOS a tap applies
     :hover and LEAVES IT LIT until the next touch somewhere else, so the
     stop you just marked Done stayed highlighted for the rest of the drive —
     the sticky-hover bug Shell.svelte:620-624 purged from its own styles.
     Every hover below now sits behind (hover: hover) with an :active twin
     that fires while the finger is down and releases cleanly. */
  @media (hover: hover) {
    .ord-toggle:hover:not(:disabled) {
      background: rgba(255,255,255,0.07);
      border-color: var(--line-3);
      color: var(--ink-0);
    }
    .ord-toggle.save:hover:not(:disabled) { background: var(--cwc-cobalt-2); }
  }
  .ord-toggle:active:not(:disabled) {
    background: rgba(255,255,255,0.07);
    border-color: var(--line-3);
    color: var(--ink-0);
  }
  .ord-toggle:disabled { opacity: 0.45; cursor: not-allowed; }
  /* The commit action carries the accent; Cancel stays ghost beside it. */
  .ord-toggle.save {
    background: var(--cwc-cobalt);
    border-color: transparent;
    color: #fff;
  }
  .ord-toggle.save:active:not(:disabled) { background: var(--cwc-cobalt-2); }

  /* ─── Stops — hairline-divided rows, not cards ─── */
  .stops { list-style: none; margin: 0; padding: 0; }
  .stop {
    display: grid;
    grid-template-columns: 62px minmax(0, 1fr) auto;
    gap: var(--s-3);
    align-items: start;
    padding: var(--s-3) 0;
    border-bottom: 1px solid var(--line);
  }
  .stop:last-child { border-bottom: none; }
  /* The time is a coordinate, not an accent — cobalt on every single row
     spent the page's one accent on nothing. Muted ink, tabular. */
  .stop-time {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-2);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    padding-top: 2px;
    white-space: nowrap;
  }
  .stop-main { min-width: 0; }
  .stop-name {
    font-size: var(--t-base);
    font-weight: 600;
    color: var(--ink-0);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .stop-service {
    margin-top: 2px;
    font-size: var(--t-xs);
    color: var(--ink-2);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .stop-addr {
    margin-top: 2px;
    font-size: var(--t-xs);
    color: var(--ink-3);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
    overflow: hidden;
  }
  .stop-addr-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .stop-knows { margin-top: 5px; }

  /* Customer time window — amber when the order violates it, green while
     ordering when it's visible-and-fine. Tone lives in the dot only. */
  .stop-win {
    margin-top: 5px;
    display: flex;
    align-items: baseline;
    gap: 7px;
    font-size: var(--t-xs);
    color: var(--ink-2);
    min-width: 0;
  }
  .stop-win-text { min-width: 0; overflow-wrap: anywhere; }

  /* Reorder mode — the whole row drags on desktop; buttons do the real work. */
  .stop.orderable { cursor: grab; }
  .stop.dragging { opacity: 0.45; }
  .ord-row {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    gap: var(--s-2);
    margin-top: 2px;
  }
  .ord-pos {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    min-width: 20px;
    text-align: center;
  }
  .ord-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    min-width: 44px;
    border-radius: var(--r-md);
    background: var(--fill-hover);
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    font: inherit;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .ord-btn:hover:not(:disabled) {
      background: rgba(255,255,255,0.07);
      border-color: var(--line-3);
      color: var(--ink-0);
    }
  }
  .ord-btn:active:not(:disabled) {
    background: rgba(255,255,255,0.07);
    border-color: var(--line-3);
    color: var(--ink-0);
  }
  .ord-btn:disabled { opacity: 0.45; cursor: not-allowed; }

  .stop-side {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 7px;
    min-width: 0;
  }
  /* Row money — INK, 600, tabular, on a fixed right measure so every stop's
     figure stacks by place value down the run. (Was brass: the design law is
     ink-first numbers, with tone reserved for dots.) */
  .stop-total {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    letter-spacing: -0.01em;
    min-width: 68px;
    text-align: right;
    white-space: nowrap;
  }
  /* Caption under a crew member's own figure. Quiet by design — the number
     is the object, this only says whose it is. Sits on the same right rail
     so it can never be mistaken for the stop's service line. */
  .stop-cut-cap {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0.01em;
    text-align: right;
    white-space: nowrap;
    margin-top: -4px;
  }
  .stop-pills {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  /* Truncation rail. The cluster is now camera + cleaner + status on one line;
     `cleaner` is free text ('Me (Owner)', a full name someone typed), and it
     was the one uncapped thing in the row — long enough and it pushed the
     status pill onto a second line at 375px. Capped and ellipsed, the row
     holds its rhythm at every width. */
  .stop-cleaner {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-1);
    /* A name, not a chip — the same call JobRow made. */
    background: none;
    border: none;
    padding: 3px 0;
    border-radius: 0;
    white-space: nowrap;
    max-width: 112px;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* ─── OMW ladder (today only) — spans the full stop row ─── */
  .stop-run {
    grid-column: 1 / -1;
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    min-width: 0;
    margin-top: 2px;
  }
  /* Tiny progress strip — cobalt dots for steps taken, green for done. */
  .lad {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }
  .lad-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: transparent;
    flex: none;
  }
  .lad-dot.on { background: var(--accent); }
  .lad-dot.done { background: var(--green); }
  .lad-dot:not(.on):not(.done) { display: none; }
  .lad-text {
    margin-left: 1px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    min-width: 0;
  }

  /* Quiet action row — ghost buttons, 44px targets. */
  .stop-acts {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    flex-wrap: wrap;
  }
  .act {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    padding: 0 var(--s-4);
    border-radius: var(--r-md);
    background: var(--fill-hover);
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .act:hover:not(:disabled) {
      background: rgba(255,255,255,0.07);
      border-color: var(--line-3);
      color: var(--ink-0);
    }
  }
  .act:active:not(:disabled) {
    background: rgba(255,255,255,0.07);
    border-color: var(--line-3);
    color: var(--ink-0);
  }
  .act:disabled { opacity: 0.45; cursor: not-allowed; }
  .act-hint {
    font-size: var(--t-xs);
    color: var(--ink-3);
  }

  /* ETA chips — pill row shown after tapping "On my way". */
  .eta-row {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    flex-wrap: wrap;
  }
  .eta-label {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
  }
  .eta-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    padding: 0 var(--s-4);
    border-radius: var(--r-md);
    background: var(--fill-hover);
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .eta-chip:hover {
      background: rgba(255,255,255,0.07);
      border-color: var(--line-3);
      color: var(--ink-0);
    }
    .eta-cancel:hover { border-color: var(--line-3); color: var(--ink-1); }
  }
  .eta-chip:active {
    background: rgba(255,255,255,0.07);
    border-color: var(--line-3);
    color: var(--ink-0);
  }
  .eta-cancel { color: var(--ink-3); }
  .eta-cancel:active { border-color: var(--line-3); color: var(--ink-1); }

  /* Rendered-SMS preview above its inline confirm. */
  .sms-confirm {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--s-2);
    min-width: 0;
    max-width: 100%;
  }
  .sms-preview {
    margin: 0;
    padding: var(--s-2) var(--s-3);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--fill-rest);
    font-size: var(--t-xs);
    line-height: 1.45;
    color: var(--ink-1);
    overflow-wrap: anywhere;
  }

  /* ─── Flags ─── */
  .flags { list-style: none; margin: 0; padding: 0; }
  .flag {
    display: flex;
    align-items: baseline;
    gap: 9px;
    padding: var(--s-2) 0;
    border-bottom: 1px solid var(--line);
    font-size: var(--t-sm);
    color: var(--ink-1);
  }
  .flag:last-child { border-bottom: none; }
  .flag-dot {
    width: 6px; height: 6px; border-radius: 50%;
    flex: none;
    transform: translateY(-1px);
  }
  .flag-dot.amber { background: var(--amber); }
  .flag-dot.red   { background: var(--red); }
  .flag-dot.green { background: var(--green); }
  .flag-body { min-width: 0; }
  .flag-body strong { font-weight: 600; color: var(--ink-0); }
  .flag-dim { color: var(--ink-3); }

  /* All-clear line — same anatomy as a flag row, one tone step calmer. */
  .ds-clear {
    display: flex;
    align-items: baseline;
    gap: 9px;
    margin: 0;
    padding: var(--s-2) 0;
    font-size: var(--t-sm);
    color: var(--ink-3);
  }

  /* ─── Empty day ─── */
  .ds-empty {
    padding: var(--s-8) var(--s-4);
    text-align: center;
    color: var(--ink-2);
  }
  .ds-empty-lead {
    margin: 0;
    font-size: var(--t-base);
    font-weight: 600;
    color: var(--ink-1);
  }
  .ds-empty-sub {
    margin: var(--s-2) 0 0;
    font-size: var(--t-sm);
    color: var(--ink-3);
  }

  /* ─── Footer actions ─── */
  .ds-foot {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--s-3);
    flex-wrap: wrap;
    width: 100%;
    min-width: 0;
  }
  /* Two stacked facts: who this goes to, and who it can't reach. */
  .ds-foot-hint {
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: var(--t-xs);
    color: var(--ink-3);
    margin-right: auto;
    min-width: 0;
    max-width: 100%;
  }
  .ds-foot-to {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ds-foot-gap {
    display: flex;
    align-items: baseline;
    gap: 7px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .ds-foot-gap-text { color: var(--ink-2); min-width: 0; }
  /* Text-weight affordance — a third solid button beside Copy and Send would
     compete with the action it's telling you to unblock. */
  .ds-link {
    appearance: none;
    background: none;
    border: none;
    padding: 0;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
    cursor: pointer;
    border-bottom: 1px solid transparent;
    white-space: nowrap;
  }
  @media (hover: hover) {
    .ds-link:hover { border-bottom-color: var(--accent-edge); }
  }
  .ds-link:active { border-bottom-color: var(--accent-edge); }
  .ds-link:disabled { opacity: 0.45; cursor: not-allowed; }
  .ds-link:focus-visible {
    outline: 2px solid var(--accent-edge);
    outline-offset: 2px;
    border-radius: 3px;
  }
  .ds-foot-actions {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  /* Segment cost — same anatomy as the campaign and send composers, so the
     price of a text reads identically wherever the app quotes one. Quiet ink;
     amber only when the sheet cannot be sent at all. */
  .seg-info {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
  }
  .seg-info.warn { color: var(--amber); font-weight: 600; }
  .ds-btn {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 38px;
    padding: 0 var(--s-4);
    border-radius: var(--r-md);
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    cursor: pointer;
    text-decoration: none;   /* the Maps action is an <a> wearing this class */
    transition: background var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out);
  }
  .ds-btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .ds-btn.ghost {
    background: transparent;
    border: 1px solid var(--line-2);
    color: var(--ink-1);
  }
  @media (hover: hover) {
    .ds-btn.ghost:hover:not(:disabled) {
      background: rgba(255,255,255,0.05);
      border-color: var(--line-3);
      color: var(--ink-0);
    }
    .ds-btn.primary:hover:not(:disabled) { background: var(--cwc-cobalt-2); }
  }
  .ds-btn.ghost:active:not(:disabled) {
    background: rgba(255,255,255,0.05);
    border-color: var(--line-3);
    color: var(--ink-0);
  }
  .ds-btn.primary {
    background: var(--cwc-cobalt);
    border: 1px solid transparent;
    color: #fff;
  }
  .ds-btn.primary:active:not(:disabled) { background: var(--cwc-cobalt-2); }

  /* ─── Stop photo capture ─── */
  /* One camera per stop, ghost like every other row action, 44px floor at
     every width — this is the control a cleaner hits with wet gloves. */
  .cam-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-height: 44px;
    min-width: 44px;
    padding: 0 10px;
    border-radius: var(--r-md);
    background: var(--fill-hover);
    border: 1px solid var(--line-2);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .cam-btn:hover:not(:disabled) {
      background: rgba(255,255,255,0.07);
      border-color: var(--line-3);
      color: var(--ink-0);
    }
  }
  .cam-btn:active:not(:disabled) {
    background: rgba(255,255,255,0.07);
    border-color: var(--line-3);
    color: var(--ink-0);
  }
  .cam-btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .cam-btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .cam-n, .cam-pct { color: var(--ink-1); }
  .cam-wait { color: var(--ink-3); font-weight: 600; }

  /* Visually gone, still a real input. `display:none` would make .click()
     unreliable in some engines — same rule PhotoStrip states. */
  .cam-file {
    position: absolute;
    width: 1px; height: 1px;
    padding: 0; margin: -1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }

  /* ─── Touch floors ────────────────────────────────────────────────────
     Keyed on the INPUT, not the width. The sheet's own 44px bumps used to
     live only in a width query, so a tablet in a van — 900px wide, still a
     gloved thumb — got 30px owner controls. (hover: none) is the honest
     test, and it composes with the width collapse below. */
  @media (hover: none), (any-pointer: coarse) {
    .ord-toggle { min-height: 44px; }
    .ds-btn { min-height: 44px; }
    .ds-link { display: inline-flex; align-items: center; min-height: 44px; }
  }

  /* ─── Sheet width (720 = the system sheets/floors breakpoint) ───────── */
  @media (max-width: 720px) {
    .stop {
      grid-template-columns: 56px minmax(0, 1fr);
      grid-template-areas:
        "time main"
        "side side";
      row-gap: var(--s-2);
    }
    .stop-time { grid-area: time; }
    .stop-main { grid-area: main; }
    .stop-side {
      grid-area: side;
      flex-direction: row;
      align-items: center;
      justify-content: space-between;
      width: 100%;
    }
    /* Money keeps the right edge on a phone too — the terminal column is the
       terminal column at every width. */
    .stop-total { order: 2; min-width: 0; }
    /* The side rail turns into a ROW here, so the crew caption would other-
       wise take the default order and jump to the far left, ahead of the
       status pills. Same order as the money and after it in source, so the
       phone reads "[pills] $112 your cut" on one line. */
    .stop-cut-cap { order: 2; margin-top: 0; align-self: center; }
    .stop-pills { order: 1; justify-content: flex-start; flex: 1 1 auto; min-width: 0; }
    /* 375px budget for the side row: 44px camera + status pill + money keeps
       the right edge, so the free-text pill takes what's left and no more. */
    .stop-cleaner { max-width: 84px; }
    .ds-btn { min-height: 44px; }
    /* Owner controls clear the touch floor on a phone too. */
    .ord-toggle { min-height: 44px; }
    .ds-foot-hint { flex-basis: 100%; margin-right: 0; }
    /* The one tappable thing in the hint block clears the touch floor. */
    .ds-link { display: inline-flex; align-items: center; min-height: 44px; }
    .wx-chip { order: 3; }
  }

  /* Drag is a MOUSE accelerant. `draggable` on a touch device does nothing
     but hand iOS a long-press it can turn into a text selection over the
     whole row — the up/down buttons in .ord-row are the real path, and they
     are the only one a thumb ever had. */
  @media (hover: none), (any-pointer: coarse) {
    .stop.orderable { cursor: default; -webkit-user-select: none; user-select: none; }
  }
</style>
