<script>
  // Listens for global events: quickadd:job / quickadd:client / bulksms:open
  // and renders the corresponding modal. Mounted once via App.svelte.
  //
  // Both capture events accept an optional `detail` payload so any surface
  // can hand the form the context it already has:
  //   quickadd:job    { clientId, query, date, time, cleaner, service, total, notes }
  //   quickadd:client { name, phone, email, address }
  // Everything stays editable — a prefill is a starting point, never a lock.

  import { onMount, untrack } from 'svelte';
  import { isWholeJob, unitPlural, perLabel, countTotal } from './unitPrice.js';
  import { examplePhone } from './business.js';
  import { store, patchData, createJob, viewerName } from './store.svelte.js';
  import { phoneMatches } from './comms.svelte.js';
  import {
    parsePhone, parseEmail, parseMoney, parseName,
    findDuplicates, duplicateMessage, required
  } from './forms.js';
  import { openClient, openJob } from './drills.svelte.js';
  // moneyExact for a rate: $0.35 a square foot rounded to "$0" in the chips.
  import { todayISO, isoOffsetDays, relativeDay, money, moneyExact, displayCleaner } from './format.js';
  // `dur: 2` was a frozen window-cleaning afternoon. defaultJobHours() is the
  // trade seam's own answer — the price book's length for the service when it
  // knows one, the trade profile's otherwise, and exactly 2 with nothing
  // installed, so this install's numbers are unchanged.
  import { defaultJobHours, serviceTitleLabel } from './trades.js';
  import { livePriceBook } from './catalog.js';
  import { crewNames } from './people.js';
  import { nextId } from './data/core.js';
  import { actionFailed } from './firestore.js';
  import Modal from './Modal.svelte';
  import Button from './Button.svelte';
  import TextField from './TextField.svelte';
  import TextArea from './TextArea.svelte';
  import Icon from './Icon.svelte';
  import { toast } from './toast.svelte.js';

  let jobOpen = $state(false);
  let clientOpen = $state(false);
  let bulkOpen = $state(false);
  let bulkPreset = $state(null);
  // MOUNT-ONCE LATCH for the mass-SMS composer. It used to be a static
  // import mounted unconditionally, which put campaigns.svelte.js (106 KB
  // raw) and 36 KB of its stylesheet in the boot graph of a login screen.
  // It now arrives on the first `bulksms:open`. A plain {#if bulkOpen} would
  // have unmounted it on close and thrown away a half-written blast, which
  // survives a close today; this latch keeps it mounted for the rest of the
  // session, so the composer's own open/close effect behaves exactly as it
  // always has. Not precached by the service worker: a FULLY offline first
  // open of the composer will fail — sending a campaign needs the network
  // anyway, so this is not offline parity and is not claimed as such.
  let bulkEverOpened = $state(false);
  let bulkLoading = false;   // one in-flight fetch, not one per impatient tap

  // ─── New Job ───
  // `total` is a STRING seed (''), not 0 — it renders in a kind="money" text
  // field (the only input type that survives "$1,200"), and an empty field
  // beats a preloaded "0" the user has to select-and-delete.
  let nj = $state({
    clientId: null, clientQuery: '',
    date: todayISO(), time: '09:00', dur: defaultJobHours(),
    cleaner: '', service: '', total: '', notes: ''
  });
  let njSaving = $state(false);
  let njErr = $state({ total: '' });
  // The error clears the moment the field changes — a red border that
  // outlives the fix is a lie.
  $effect(() => { void nj.total; njErr.total = ''; });

  // Before a search: the houses booked most recently, which is who a new
  // job is usually for — not the first twenty of the book in storage order.
  // During a search: the best eight. Short lists, so the picker is part of
  // the sheet rather than a scroll box inside it.
  const njCandidates = $derived.by(() => {
    const term = nj.clientQuery.trim().toLowerCase();
    if (!term) {
      return [...store.clients]
        .sort((a, b) => String(jobsByClient.get(b.id)?.date || '').localeCompare(String(jobsByClient.get(a.id)?.date || '')))
        .slice(0, 5);
    }
    return store.clients.filter(c =>
      (c.name || '').toLowerCase().includes(term) ||
      phoneMatches(c.phone, term) ||
      (c.address || '').toLowerCase().includes(term)
    ).slice(0, 8);
  });
  const njClient = $derived(nj.clientId ? store.clients.find(c => c.id === nj.clientId) : null);
  // Picked = chosen and not being retyped. The search box then gives way to
  // the client itself — it used to stay, so the name sat there twice.
  const njPicked = $derived(!!nj.clientId && nj.clientQuery === (njClient?.name || ''));
  let njQueryEl = $state(null);

  // ─── Price + crew memory ─────────────────────────────────────────────
  // The client card carries `service` / `total` defaults that nobody
  // maintains after the first booking. What we ACTUALLY charged this house
  // last time is the honest default, so it wins; the card is the fallback.
  const jobsByClient = $derived.by(() => {
    const m = new Map();
    for (const j of store.jobs) {
      if (j.clientId == null) continue;
      const prev = m.get(j.clientId);
      if (!prev || String(j.date || '') > String(prev.date || '')) m.set(j.clientId, j);
    }
    return m;
  });
  const njLast = $derived(nj.clientId != null ? (jobsByClient.get(nj.clientId) || null) : null);

  function pickNJClient(c) {
    nj.clientId = c.id;
    nj.clientQuery = c.name || '';
    const last = jobsByClient.get(c.id);
    if (!nj.service)        nj.service = last?.service || c.service || '';
    // parseMoney, not Number(): a typed "1,200" is a real amount and must not
    // be clobbered by the client's default (Number("1,200") is NaN).
    if (!parseMoney(nj.total).value) {
      nj.total = Number(last?.total) || Number(c.total) || '';
      njAutoTotal = nj.total === '' ? null : Number(nj.total);
    }
    // Only fills an EMPTY crew slot — a cleaner you just picked (or the one
    // remembered from the last quick-add) is never overwritten.
    if (!nj.cleaner && last?.cleaner) nj.cleaner = last.cleaner;
  }

  // One-tap dates. The native date input is three taps deep on a phone and
  // ~95% of bookings land on one of these three.
  const njDayChips = $derived.by(() => {
    // nj.date is re-stamped from the clock by njReset on every open, so
    // reading it here re-reads "today" then too. Without the dependency a
    // tab left up overnight would keep offering yesterday as Today.
    void nj.date;
    const t = todayISO();
    return [
      { label: 'Today',     iso: t },
      { label: 'Tomorrow',  iso: isoOffsetDays(t, 1) },
      { label: 'Next week', iso: isoOffsetDays(t, 7) }
    ];
  });

  // Recently-used defaults — remember the last job's time / duration /
  // cleaner so back-to-back quick-adds (booking a day of routes) don't
  // re-enter the same three fields every time. Purely a default: every
  // field stays editable, nothing else is carried over.
  const NJ_LAST_KEY = 'v2.quickadd.lastJob';
  function njLastDefaults() {
    try {
      const d = JSON.parse(localStorage.getItem(NJ_LAST_KEY) || 'null');
      if (d && typeof d === 'object') return d;
    } catch (_) {}
    return {};
  }
  function njRemember() {
    try {
      localStorage.setItem(NJ_LAST_KEY, JSON.stringify({
        time: nj.time, dur: nj.dur, cleaner: nj.cleaner
      }));
    } catch (_) {}
  }
  // The total the SHEET put in the box (last time's price for this client,
  // or a priced service's rate) — as opposed to one the person typed. Picking
  // a different, unpriced service clears only a total the sheet chose: "Spring
  // cleanup" was booked at the $55 Hal paid for a mow.
  let njAutoTotal = null;
  function njReset() {
    njAutoTotal = null;
    const last = njLastDefaults();
    nj = {
      clientId: null, clientQuery: '',
      date: todayISO(),
      time: last.time || '09:00',
      dur: Number(last.dur) || defaultJobHours(),
      cleaner: typeof last.cleaner === 'string' ? last.cleaner : '',
      service: '', total: '', notes: ''
    };
  }
  async function njSave() {
    if (!nj.clientId) { toast.error('Pick a client'); return; }
    if (!nj.date)     { toast.error('Pick a day for the job.'); return; }
    // parseMoney refuses what it can't read instead of guessing 0 — the old
    // `Number(nj.total) || 0` turned a typed "1,200" into a $0 job, silently.
    const tot = parseMoney(nj.total);
    if (!tot.ok) { njErr.total = tot.error; return; }
    if (tot.warning) toast.info(tot.warning);
    njSaving = true;
    try {
      const newId = await createJob({
        clientId: nj.clientId,
        clientName: njClient?.name || '',
        date: nj.date, time: nj.time, dur: Number(nj.dur) || defaultJobHours(nj.service),
        cleaner: nj.cleaner, service: nj.service, total: tot.value,
        notes: nj.notes,
        // Booked by the count (and the total still is that count): the
        // invoice bills it as "20 × $6.00".
        ...(njPer && njQtyTotal != null && tot.value === njQtyTotal ? { qty: parseFloat(String(njQty).replace(/,/g, '')), unitRate: Number(njPer.rate), unit: njPer.unit } : {})
      }, { source: 'v2-quickadd' });
      njRemember();
      toast.success('Job created · ' + (njClient?.name || ''));
      jobOpen = false;
      njReset();
      setTimeout(() => openJob(newId), 100);
    } catch (e) {
      toast.error(actionFailed('create that job', e));
    } finally {
      njSaving = false;
    }
  }

  // ─── New Client ───
  let nc = $state({ name: '', phone: '', email: '', address: '', service: '', total: '', notes: '' });
  let ncSaving = $state(false);
  let ncErr = $state({ name: '', phone: '', email: '', total: '' });
  // Per-field: each error clears the moment ITS field changes, not when a
  // neighbouring one does — fixing the phone shouldn't absolve the email.
  $effect(() => { void nc.name;  ncErr.name  = ''; });
  $effect(() => { void nc.phone; ncErr.phone = ''; });
  $effect(() => { void nc.email; ncErr.email = ''; });
  $effect(() => { void nc.total; ncErr.total = ''; });

  // "sam@gmial.com" is well-formed enough to save and wrong enough to bounce
  // every invoice sent to it. The parser flags the known typo domains; this
  // chip offers the fix; the operator decides. Never auto-applied — silently
  // rewriting an email is how mail goes to a stranger.
  const ncEmailSuggest = $derived(clientOpen ? (parseEmail(nc.email).suggestion || '') : '');

  // Booking a brand-new customer is the most common move right after a lead
  // call, and the job form used to dead-end on it ("No matches. Use the New
  // client option from the command palette"). Now it hands off to the client
  // form and takes the saved client straight back — the date, time and crew
  // already chosen survive the round trip.
  let resumeJobAfterClient = $state(false);
  function njCreateClient() {
    const typed = nj.clientQuery.trim();
    ncReset();
    nc.name = typed;
    resumeJobAfterClient = true;
    jobOpen = false;
    clientOpen = true;
  }
  // Backing out of the handoff returns to the job form rather than dumping
  // the operator on whatever page is underneath.
  function ncClose() {
    clientOpen = false;
    if (resumeJobAfterClient) {
      resumeJobAfterClient = false;
      jobOpen = true;
    }
  }

  // Duplicate guard — a second card for the same phone number splits the job
  // history, detaches the SMS thread from half of it, and there is no cheap
  // merge. findDuplicates compares WHOLE normalised keys (phone → E.164,
  // email → sub-address-blind, name → accent/punctuation-blind), replacing
  // the old `digits.includes()` check that could match a half-typed number
  // against the MIDDLE of a stranger's and offer "Use them" on the wrong
  // client. Still a display-only nudge: saving is never blocked (two people
  // can genuinely share a landline).
  const ncDupe = $derived.by(() => {
    if (!clientOpen) return null;
    const d = findDuplicates(store.clients, { phone: nc.phone, email: nc.email, name: nc.name });
    return d.best ? d : null;
  });
  function ncOpenExisting() {
    if (!ncDupe?.best) return;
    const hit = ncDupe.best;
    clientOpen = false;
    // Mid-handoff the right answer isn't "open their card", it's "you
    // already have them — use them" and carry on booking.
    if (resumeJobAfterClient) {
      resumeJobAfterClient = false;
      ncReset();
      pickNJClient(hit);
      jobOpen = true;
      return;
    }
    setTimeout(() => openClient(hit.id), 100);
  }
  function ncReset() {
    nc = { name: '', phone: '', email: '', address: '', service: '', total: '', notes: '' };
    ncUsual = false;
  }
  // Their usual service and price — what a new job for them starts from.
  // Folded away until asked for: a first client is a name and a number,
  // and "Default service / Default total ($)" read as two more boxes to fill.
  let ncUsual = $state(false);
  const ncUsualShown = $derived(ncUsual || !!nc.service || !!nc.total);
  const usualChoices = $derived(serviceChoices.filter((r) => r.priced).slice(0, 6));
  function pickUsual(r) {
    nc.service = r.label;
    if (r.priced && isWholeJob(r.unit)) nc.total = String(r.rate);
  }
  async function ncSave() {
    // One parse per field, one rule per field — forms.js. A failure paints
    // the field's own error (role="alert" via TextField) and RETURNS: nothing
    // typed is lost, the fix is one correction away, and no half-validated
    // record ever reaches Firestore.
    const nm  = parseName(nc.name);
    const ph  = parsePhone(nc.phone);
    const em  = parseEmail(nc.email);
    const tot = parseMoney(nc.total);
    // Property writes, NEVER `ncErr = {...}`: the clearing effects above read
    // the ncErr binding (a property write starts with a read of the object),
    // so reassigning the whole object re-runs all four effects and wipes the
    // errors in the same tick they were set.
    ncErr.name  = nm.error || required(nm, 'A name');
    ncErr.phone = ph.error;
    ncErr.email = em.error;
    ncErr.total = tot.error;
    if (ncErr.name || ncErr.phone || ncErr.email || ncErr.total) return;
    ncSaving = true;
    try {
      const nowIso = new Date().toISOString();
      const who = viewerName();
      // An extension can't live inside the dialable number — its digits would
      // poison the digit-matching every thread/search path keys on — so it
      // rides along in notes instead of being silently dropped.
      const notes = [nc.notes.trim(), ph.ext ? `Phone ext ${ph.ext}` : '']
        .filter(Boolean).join('\n');
      let created = null;
      // The id is chosen INSIDE the transaction, from the freshest list.
      // Computing maxId from the local snapshot before the write raced a
      // concurrent add on another device into a duplicate id — and every
      // drill, job and invoice keys on that id.
      await patchData((raw) => {
        const list = raw.clients || [];
        const maxId = nextId(raw, 'clients') - 1;
        created = {
          id: maxId + 1,
          name: nm.value,                 // 'jane doe' → 'Jane Doe'; 'McDonald' untouched
          phone: ph.pretty,               // legacy book format — digit-matches everywhere
          email: em.value,                // lowercased, angle-brackets/mailto stripped
          address: nc.address.trim(),
          service: nc.service.trim(),
          total: tot.value,
          notes,
          type: 'client',
          createdAt: nowIso, createdBy: who,
          lastEditedAt: nowIso, lastEditedBy: who,
          _createdAt: nowIso, _createdBy: 'v2-quickadd'
        };
        return { clients: [...list, created] };
      });
      if (tot.warning) toast.info(tot.warning);
      toast.success('Client added · ' + created.name);
      clientOpen = false;
      const newClient = created;
      const newId = newClient.id;
      ncReset();
      // Handoff from the job form → go straight back to it with the new
      // client selected, instead of opening their (empty) client drill.
      if (resumeJobAfterClient) {
        resumeJobAfterClient = false;
        nj.clientId = newId;
        nj.clientQuery = newClient.name;
        if (!nj.service)                nj.service = newClient.service || '';
        if (!parseMoney(nj.total).value) nj.total  = Number(newClient.total) || '';
        jobOpen = true;
        return;
      }
      setTimeout(() => openClient(newId), 100);
    } catch (e) {
      toast.error(actionFailed('save that client', e));
    } finally {
      ncSaving = false;
    }
  }

  // ─── Bulk SMS → CampaignComposer ───
  // The composer owns audiences, templates, sending and history now; this
  // component just relays the global bulksms:open event into it.

  onMount(() => {
    // Optional prefill — see the header comment for the accepted payloads.
    // A plain FAB / topbar open carries no detail and starts blank.
    const onJobEvent = (e) => {
      njReset();
      const d = e?.detail || {};
      if (d.clientId != null) {
        const c = store.clients.find(x => String(x.id) === String(d.clientId));
        if (c) pickNJClient(c);
      }
      if (d.query && !nj.clientId) nj.clientQuery = d.query;
      if (d.date)    nj.date    = d.date;
      if (d.time)    nj.time    = d.time;
      if (d.cleaner) nj.cleaner = d.cleaner;
      if (d.service) nj.service = d.service;
      if (d.total != null) nj.total = Number(d.total) || '';
      if (d.notes)   nj.notes   = d.notes;
      resumeJobAfterClient = false;
      jobOpen = true;
    };
    const onClientEvent = (e) => {
      ncReset();
      const d = e?.detail || {};
      if (d.name)    nc.name    = d.name;
      // Prefills arrive as E.164 from threads ('+17055551234') — show the
      // book format so the field reads like every other phone in the app.
      if (d.phone)   nc.phone   = parsePhone(d.phone).pretty || d.phone;
      if (d.email)   nc.email   = d.email;
      if (d.address) nc.address = d.address;
      resumeJobAfterClient = false;
      clientOpen = true;
    };
    const openBulk = async (e) => {
      // Pass through ONLY what the caller specified — the composer treats
      // an empty preset as "plain open" and preserves any in-progress
      // compose. Injecting defaults here would wipe it on every reopen.
      const detail = e?.detail || {};
      bulkPreset = {
        audience: detail.audience || '',
        template: detail.template || '',
        name: detail.name || '',
        tab: detail.tab || '',
        draftId: detail.draftId || null
      };
      // FETCH FIRST, LATCH ON SUCCESS. The latch below arms an {#await} that
      // is created exactly once; arming it on a chunk that never arrived (a
      // phone that dropped signal, a deploy that swept the old hashes) would
      // leave the composer dead for the rest of the session, with a second
      // tap doing nothing at all. Awaiting the import here means a failure
      // costs one tap and the next one simply tries again. Already-loaded is
      // a module-cache hit, so a reopen is still instant.
      if (!bulkEverOpened) {
        if (bulkLoading) return;
        bulkLoading = true;
        try {
          await import('./CampaignComposer.svelte');
        } catch {
          bulkLoading = false;
          toast("Couldn't open the campaign composer — check your connection and try again.", { type: 'error' });
          return;
        }
        bulkLoading = false;
        bulkEverOpened = true;
      }
      bulkOpen = true;
    };
    window.addEventListener('quickadd:job', onJobEvent);
    window.addEventListener('quickadd:client', onClientEvent);
    window.addEventListener('bulksms:open', openBulk);
    return () => {
      window.removeEventListener('quickadd:job', onJobEvent);
      window.removeEventListener('quickadd:client', onClientEvent);
      window.removeEventListener('bulksms:open', openBulk);
    };
  });

  // ─── Keyboard flow ───
  // Enter on the client search takes the top hit — or, on a miss, jumps
  // straight into "add them as a client". The search field is the first
  // thing focused in the job modal; this makes the whole pick keyboard-only.
  function njSearchKey(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (nj.clientId && nj.clientQuery === (njClient?.name || '')) return;
    if (njCandidates.length > 0) pickNJClient(njCandidates[0]);
    else njCreateClient();
  }
  // Enter walks the client form field-to-field, matching the keyboards'
  // enterkeyhint="next"; on the last input it drops the keyboard instead,
  // revealing the footer buttons. It deliberately does NOT submit — the
  // primary button is the only thing that creates a client.
  function ncAdvance(e) {
    if (e.key !== 'Enter' || e.target?.tagName !== 'INPUT') return;
    e.preventDefault();
    const els = Array.from(e.currentTarget.querySelectorAll('input, textarea'))
      .filter(el => !el.disabled);
    const next = els[els.indexOf(e.target) + 1];
    if (next && next.tagName === 'INPUT') next.focus();
    else e.target.blur();
  }

  // Cleaner options for new-job assignment. Includes the remembered default
  // (nj.cleaner) so a recalled name always renders as a selectable pill even
  // if it has no job in the current store snapshot.
  // The crew to put on the job: everyone on the roster (so someone added
  // today is offered before they have ever had a job), plus any name older
  // jobs carry.
  const cleaners = $derived.by(() => {
    const seen = new Map();
    const add = (name) => {
      const n = String(name || '').trim();
      if (n && !seen.has(n.toLowerCase())) seen.set(n.toLowerCase(), n);
    };
    for (const n of crewNames()) add(n);
    for (const j of store.jobs) add(j.cleaner);
    add(nj.cleaner);
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
  });

  // The price book, one tap from the Service box. A service sold per visit,
  // per season or flat fills the total too. One sold per window or per foot
  // asks "How many?" and works the total out — it used to only name the
  // service, and a job booked from "$6" per window saved as $0, no charge.
  let njPer = $state(null);    // the per-unit service picked, while it is the service
  let njQty = $state('');
  const njQtyTotal = $derived(njPer ? countTotal(njQty, njPer.rate) : null);
  // The count sets the total; a total typed by hand afterwards stands.
  $effect(() => {
    const t = njQtyTotal;
    if (t == null) return;
    untrack(() => { nj.total = t; njAutoTotal = t; });
  });
  // Typing another service by hand drops the count.
  $effect(() => { if (njPer && nj.service !== njPer.label) { njPer = null; njQty = ''; } });
  const serviceChoices = $derived(
    livePriceBook().filter((r) => !r.hidden).sort((a, b) => Number(!!b.priced) - Number(!!a.priced)).slice(0, 10)
  );
  function pickService(r) {
    nj.service = r.label;
    njPer = null; njQty = '';
    if (r.priced && isWholeJob(r.unit)) { nj.total = r.rate; njAutoTotal = Number(r.rate); return; }
    if (njAutoTotal != null && parseMoney(nj.total).value === njAutoTotal) { nj.total = ''; njAutoTotal = null; }
    if (r.priced) {
      njPer = r;
      // Sold by the hour: the hours already on the job are the count.
      if (/hour/i.test(String(r.unit)) && Number(nj.dur) > 0) njQty = String(nj.dur);
    }
  }
</script>

<!-- ─────── New Job modal ─────── -->
<Modal bind:open={jobOpen} title="New job" size="md" onclose={() => jobOpen = false}>
  {#snippet children()}
    <div class="qa">
      <div class="client-pick">
        <label class="micro" for={njPicked ? undefined : 'qa-client-q'}>Client</label>
        {#if !njPicked}
        <input
          id="qa-client-q"
          class="qa-input"
          type="search"
          bind:this={njQueryEl}
          bind:value={nj.clientQuery}
          placeholder="Search name, phone, address…"
          autocomplete="off"
          autocapitalize="none"
          enterkeyhint="go"
          onkeydown={njSearchKey}
        />
        {/if}
        {#if !njPicked}
          <div class="qa-candidates">
            {#if !nj.clientQuery.trim() && njCandidates.length}<span class="qa-cand-head">{njCandidates.some((c) => jobsByClient.get(c.id)) ? 'Recently booked' : 'Your clients'}</span>{/if}
            {#each njCandidates as c (c.id)}
              <button class="qa-cand" type="button" onclick={() => pickNJClient(c)}>
                <span class="qa-cand-name">{c.name}</span>
                {#if c.address}<span class="qa-cand-meta">{c.address}</span>{/if}
              </button>
            {/each}
            {#if njCandidates.length === 0}
              <!-- A dead end used to live here ("use the command palette").
                   Now the miss is the entry point: add them, come back. -->
              <div class="qa-none">
                <p class="qa-none-txt">
                  {nj.clientQuery.trim() ? `No match for “${nj.clientQuery.trim()}”` : 'No clients yet'}
                </p>
                <button class="qa-none-cta" type="button" onclick={njCreateClient}>
                  {nj.clientQuery.trim() ? 'Add them as a client' : 'Add a client'}
                </button>
              </div>
            {/if}
          </div>
        {:else}
          <div class="qa-picked-wrap">
            <div class="qa-picked">
              <span class="qa-picked-who">
                <span class="qa-picked-name">{njClient.name}</span>
                {#if njClient.address}<span class="qa-picked-meta">{njClient.address}</span>{/if}
              </span>
              <button class="qa-clear" type="button" onclick={() => { nj.clientId = null; nj.clientQuery = ''; setTimeout(() => njQueryEl?.focus(), 0); }}>Change</button>
            </div>
            {#if njLast}
              <!-- The one line that answers "what do we charge them?" before
                   you have to go looking for it. -->
              <p class="qa-last">
                {String(njLast.date || '') >= todayISO() ? 'Booked' : 'Last'} · {relativeDay(njLast.date)}{njLast.service ? ' · ' + njLast.service : ''}{Number(njLast.total) ? ' · ' + moneyExact(njLast.total) : ''}{njLast.cleaner ? ' · ' + displayCleaner(njLast.cleaner) : ''}
              </p>
            {/if}
          </div>
        {/if}
      </div>

      <div class="row-2">
        <TextField label="Date" type="date" bind:value={nj.date} />
        <TextField label="Time" type="time" bind:value={nj.time} />
      </div>
      <div class="qa-days">
        {#each njDayChips as d (d.iso)}
          <button class="qa-day" class:active={nj.date === d.iso} type="button" onclick={() => nj.date = d.iso}>{d.label}</button>
        {/each}
      </div>
      <div class="row-2">
        <!-- kind="number"/"money" render text+decimal keypad — the only input
             shape that survives "$1,200" instead of reading it back as "". -->
        <!-- Same words as QuickScheduleModal's pair: "Hours", and a total
             that asks for a price rather than pre-asserting "0". -->
        <TextField label="Hours" kind="number" bind:value={nj.dur} />
        <TextField label="Total ($)" kind="money" bind:value={nj.total} error={njErr.total} placeholder="Price" />
      </div>
      <TextField label="Service" bind:value={nj.service} placeholder={serviceTitleLabel()} />
      {#if serviceChoices.length > 0}
        <div class="svc-chips" role="group" aria-label="Services from your price book">
          {#each serviceChoices as r (r.key)}
            <button type="button" class="cn-pill" class:active={nj.service === r.label} onclick={() => pickService(r)}>
              {r.label}{#if r.priced}<span class="svc-rate">{' · '}{moneyExact(r.rate)}{perLabel(r.unit)}</span>{/if}
            </button>
          {/each}
        </div>
        {#if njPer}
          <div class="svc-qty">
            <TextField label="How many {unitPlural(njPer.unit)}?" kind="number" bind:value={njQty} placeholder="0" onfocus={(e) => e.currentTarget.select()} />
            <span class="svc-qty-sum">× {moneyExact(njPer.rate)}{njQtyTotal != null ? ' = ' + money(njQtyTotal) : ''}</span>
          </div>
        {/if}
      {/if}

      <!-- Only with a crew to choose from (see QuickScheduleModal). -->
      {#if cleaners.length > 0}
      <div>
        <p class="micro">Crew</p>
        <div class="cleaner-pills">
          {#each cleaners as cn (cn)}
            <button class="cn-pill" class:active={nj.cleaner === cn} onclick={() => nj.cleaner = cn} type="button">{cn}</button>
          {/each}
          <button class="cn-pill" class:active={!nj.cleaner} onclick={() => nj.cleaner = ''} type="button">Unassigned</button>
        </div>
      </div>
      {/if}

      <TextArea label="Notes" bind:value={nj.notes} rows={2} placeholder="Optional internal notes…" />
    </div>
  {/snippet}
  {#snippet footer()}
    <Button variant="ghost" size="md" onclick={() => jobOpen = false}>{#snippet children()}Cancel{/snippet}</Button>
    <Button variant="primary" size="md" loading={njSaving} onclick={njSave} disabled={!nj.clientId}>{#snippet children()}Create job{/snippet}</Button>
  {/snippet}
</Modal>

<!-- ─────── New Client modal ─────── -->
<Modal bind:open={clientOpen} title={resumeJobAfterClient ? 'New client · then back to the job' : 'New client'} size="md" onclose={ncClose}>
  {#snippet children()}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <!-- Keyboard NAV only (Enter → next field); every control inside is
         natively focusable, so the container itself needs no role. -->
    <div class="qa" onkeydown={ncAdvance}>
      <!-- autocomplete="off" throughout: these are the CUSTOMER's details,
           and the browser's autofill only knows Sam's. The kind presets
           still supply the right keyboard per field (words / tel keypad /
           email layout / decimal). -->
      <TextField label="Name" kind="name" autocomplete="off" bind:value={nc.name} error={ncErr.name} placeholder="Full name" />
      <div class="row-2 row-contact">
        <TextField label="Phone" kind="phone" autocomplete="off" bind:value={nc.phone} error={ncErr.phone} placeholder={examplePhone('1234') || 'Their mobile'} />
        <TextField label="Email" kind="email" autocomplete="off" bind:value={nc.email} error={ncErr.email} placeholder="Their email" />
      </div>
      {#if ncEmailSuggest}
        <button class="qa-suggest" type="button" onclick={() => nc.email = ncEmailSuggest}>
          Did you mean <strong>{ncEmailSuggest}</strong>?
        </button>
      {/if}
      {#if ncDupe}
        <div class="qa-dupe" role="status">
          <span class="qa-dupe-txt">{duplicateMessage(ncDupe)}{ncDupe.best.address ? ' · ' + ncDupe.best.address : ''}</span>
          <button class="qa-dupe-open" type="button" onclick={ncOpenExisting}>{resumeJobAfterClient ? 'Use them' : 'Open instead'}</button>
        </div>
      {/if}
      <TextField label="Address" kind="address" autocomplete="off" bind:value={nc.address} placeholder="Street, City" />
      {#if ncUsualShown}
        <div class="row-2">
          <TextField label="Usual service" bind:value={nc.service} placeholder={serviceTitleLabel()} enterkeyhint="next" />
          <TextField label="Usual price" kind="money" bind:value={nc.total} error={ncErr.total} placeholder="Optional" />
        </div>
        {#if usualChoices.length > 0}
          <div class="svc-chips" role="group" aria-label="Services from your price book">
            {#each usualChoices as r (r.key)}
              <button type="button" class="cn-pill" class:active={nc.service === r.label} onclick={() => pickUsual(r)}>
                {r.label}{#if r.priced}<span class="svc-rate">{' · '}{moneyExact(r.rate)}{perLabel(r.unit)}</span>{/if}
              </button>
            {/each}
          </div>
        {/if}
      {/if}
      <TextArea label="Notes" bind:value={nc.notes} rows={2} placeholder="Gate code, the dog, where to park…" />
      {#if !ncUsualShown && !resumeJobAfterClient}
        <button class="qa-more" type="button" onclick={() => { ncUsual = true; }}>
          <Icon name="plus" size={13} /> Their usual service and price
        </button>
      {/if}
    </div>
  {/snippet}
  {#snippet footer()}
    <Button variant="ghost" size="md" onclick={ncClose}>{#snippet children()}{resumeJobAfterClient ? 'Back' : 'Cancel'}{/snippet}</Button>
    <Button variant="primary" size="md" loading={ncSaving} onclick={ncSave} disabled={!nc.name.trim()}>{#snippet children()}{resumeJobAfterClient ? 'Add & continue' : 'Add client'}{/snippet}</Button>
  {/snippet}
</Modal>

<!-- ─────── Campaigns (mass SMS) ─────── -->
{#if bulkEverOpened}
  {#await import('./CampaignComposer.svelte') then M}
    <M.default bind:open={bulkOpen} preset={bulkPreset} />
  {/await}
{/if}

<style>
  .svc-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: -4px; }
  .svc-rate { color: var(--ink-3); font-weight: 500; }
  .qa { display: flex; flex-direction: column; gap: var(--s-3); }
  .row-2 { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s-3); }
  /* A phone number and an email don't share a phone's width — "Their email"
     got 170px for an address that is usually twice that. */
  @media (max-width: 520px) { .row-contact { grid-template-columns: minmax(0, 1fr); } }
  .qa-more {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0;
    border: none;
    background: none;
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 500;
    cursor: pointer;
  }
  .qa-more:hover { color: var(--ink-0); }
  .qa-more:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 4px; }

  .qa-input {
    width: 100%;
    background: var(--bg-0, #fff);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit;
    padding: 10px 14px;
    margin-top: 6px;
    transition: border-color var(--d-fast) var(--ease-out), box-shadow var(--d-fast) var(--ease-out);
  }
  .qa-input:focus { border-color: var(--accent); background: var(--bg-0, #fff); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }
  /* A hairline list in the sheet, not a bordered box with its own
     scrollbar: a scroller inside a scrolling sheet is a gesture fight on a
     phone, and the list is short enough (5 recent, 8 matches) not to need one. */
  .qa-candidates {
    margin-top: 6px;
    display: flex;
    flex-direction: column;
  }
  .qa-cand-head { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); padding: 2px 2px 4px; }
  .qa-candidates .qa-cand { border-bottom: 1px solid var(--line); border-radius: 0; padding: 10px 2px; }
  .qa-candidates .qa-cand:last-of-type { border-bottom: none; }
  .qa-cand {
    appearance: none;
    background: transparent;
    border: none;
    text-align: left;
    cursor: pointer;
    padding: 8px 10px;
    border-radius: var(--r-sm);
    color: var(--ink-1);
    font: inherit;
    display: flex;
    flex-direction: column;
    gap: 1px;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .qa-cand:hover { background: rgba(15, 23, 42, 0.06); color: var(--ink-0); }
  }
  .qa-cand-name { font-weight: 600; font-size: var(--t-sm); }
  .qa-cand-meta { font-size: var(--t-xs); color: var(--ink-3); }

  .qa-picked-wrap { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  /* The chosen client stands where the search box was, the same height. */
  .qa-picked {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 48px;
    padding: 6px 6px 6px 14px;
    border-radius: var(--r-md);
    background: var(--accent-fill);
    border: 1px solid var(--accent-edge);
  }
  .qa-picked-who { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .qa-picked-name { font-weight: 600; font-size: var(--t-sm); }
  .qa-picked-meta { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .qa-clear {
    appearance: none; background: transparent; border: none; color: var(--cwc-cobalt-2); cursor: pointer;
    font: inherit; font-size: var(--t-xs); font-weight: 600; padding: 6px 10px; flex: none;
  }
  /* History line — one truncation rail, never a mid-phrase wrap. */
  .qa-last {
    margin: 0; padding-left: 2px;
    font-size: var(--t-xs); color: var(--ink-3);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }

  /* Miss → offer. Sentence-case label, quiet control; the cobalt stays on
     the modal's primary button. */
  .qa-none {
    display: flex; flex-direction: column; align-items: center; gap: var(--s-2);
    padding: var(--s-4) var(--s-3);
    text-align: center;
  }
  .qa-none-txt {
    margin: 0; font-size: var(--t-xs); color: var(--ink-3);
    max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .qa-none-cta {
    appearance: none;
    background: rgba(15, 23, 42, 0.048);
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    padding: 7px 14px;
    border-radius: var(--r-md);
    font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer;
    transition: all var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .qa-none-cta:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.096); }
  }

  /* Email typo fix — one tap applies it. Quiet accent chip; never automatic. */
  .qa-suggest {
    appearance: none;
    align-self: flex-start;
    margin-top: calc(var(--s-3) * -1 + 4px);
    background: var(--accent-fill);
    border: 1px solid var(--accent-edge);
    color: var(--cwc-cobalt-2);
    padding: 4px 12px;
    border-radius: var(--r-md);
    font: inherit; font-size: var(--t-xs); font-weight: 500; cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .qa-suggest:hover { background: rgba(15, 23, 42, 0.096); }
  }
  .qa-suggest strong { font-weight: 650; }

  /* Duplicate-client nudge — amber tone as short text, flat fill, hairline. */
  .qa-dupe {
    display: flex; align-items: center; justify-content: space-between; gap: var(--s-2);
    padding: 8px 12px;
    /* A possible duplicate is a notice, not an amber box: hairline, ink
       words, the amber dot. */
    border: 1px solid var(--line-2);
    background: transparent;
    border-radius: var(--r-md);
    min-width: 0;
  }
  .qa-dupe-txt {
    font-size: var(--t-xs); color: var(--ink-1);
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .qa-dupe-txt::before {
    content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%;
    background: var(--amber); margin-right: 6px; vertical-align: 1px;
  }
  .qa-dupe-open {
    appearance: none;
    background: rgba(15, 23, 42, 0.048);
    border: 1px solid var(--line);
    color: var(--ink-1);
    padding: 4px 10px;
    border-radius: var(--r-md);
    font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer;
    white-space: nowrap; flex: none;
    transition: all var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .qa-dupe-open:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.096); }
  }
  /* The same label every TextField above it wears (--t-xs / 600 / ink-2).
     At 10px and ink-3 the crew picker's label was the one field on the form
     that looked like a footnote. */
  .micro { margin: 0; font-size: var(--t-xs); font-weight: 600; color: var(--ink-2); text-transform: none; letter-spacing: 0.01em; }

  /* One-tap dates — sits directly under the date/time pair it fills in. */
  .qa-days { display: flex; gap: 4px; flex-wrap: wrap; margin-top: -4px; }
  .qa-day {
    appearance: none;
    background: rgba(15, 23, 42, 0.048);
    border: 1px solid var(--line);
    color: var(--ink-2);
    padding: 4px 12px;
    border-radius: var(--r-md);
    font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer;
    transition: all var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .qa-day:hover  { background: rgba(15, 23, 42, 0.096); color: var(--ink-0); }
  }
  .qa-day.active { color: var(--cwc-cobalt-2); background: var(--accent-fill); border-color: var(--accent-edge); }

  .cleaner-pills { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 6px; }
  .cn-pill {
    appearance: none;
    background: rgba(15, 23, 42, 0.048);
    border: 1px solid var(--line);
    color: var(--ink-1);
    padding: 4px 12px;
    border-radius: var(--r-md);
    font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer;
    transition: all var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .cn-pill:hover  { background: rgba(15, 23, 42, 0.096); }
  }
  /* Selected crew: the selected-control grammar every chip row in the app
     uses (accent wash + accent edge), not a solid cobalt capsule that read
     as a second primary button inside a form whose primary is Create job. */
  .cn-pill.active { color: var(--ink-0); background: var(--accent-fill); border-color: var(--accent-edge); }

  /* ── Mobile: 44px targets, 16px text (under 16px a focused input makes
        iOS zoom the whole viewport and leave it there) ── */
  @media (max-width: 720px) {
    .qa-input { min-height: 44px; font-size: var(--t-md); }
    /* Every control in this sheet clears the 44px thumb floor — the three
       below were 32–36px, found by the phone-wide touch audit. */
    .qa-suggest { min-height: 44px; }
    .qa-cand { min-height: 44px; justify-content: center; }
    .cn-pill { min-height: 44px; padding: 8px 14px; }
    .qa-day  { min-height: 44px; padding: 8px 16px; }
    .qa-clear { min-height: 44px; padding: 0 10px; }
    .qa-dupe-open { min-height: 44px; padding: 0 12px; }
    .qa-none-cta { min-height: 44px; padding: 10px 18px; }
  }
  .svc-qty { display: grid; grid-template-columns: minmax(0, 160px) auto; gap: 12px; align-items: end; }
  .svc-qty-sum { padding-bottom: 12px; font-size: var(--t-sm); color: var(--ink-2); font-variant-numeric: tabular-nums; }
</style>
