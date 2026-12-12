<script module>
  // ═══ THE TUNING WIRE ══════════════════════════════════════════════════
  // AutomationSettings ships two dials that decide how the brain reads a
  // thread — how old is too old (14 days) and how confident is confident
  // enough (0.5) — and until now they moved nothing. `insightTuning()` was
  // exported and never called; all five reading surfaces (ThreadList,
  // ThreadIntel, CampaignDrill, inboundNotifier, and the drills behind them)
  // called `threadInsight(thread)` bare, so the owner could drag a dial and
  // watch the inbox not care.
  //
  // Rather than thread a tuning object through five call sites — five edits
  // that rot apart the moment a sixth surface appears — smartParse takes ONE
  // registration and every call site picks the dials up for free. This is
  // that registration. It is deliberately a READER, not a snapshot:
  // insightTuning() reads `store.settings` (which is `$state`) at call time,
  // so threadInsight invoking it inside a caller's `$derived` makes moving a
  // dial re-render the chips. A pushed-in VALUE would be settings.svelte.js's
  // forbidden option (c) — a plain module variable no `$derived` depends on.
  //
  // The import is dynamic for two reasons: AutomationSettings is a ~1800-line
  // settings SCREEN and a static import would drag it (and its stylesheet)
  // into every drill chunk, and a dynamic edge cannot participate in a cycle
  // (AutomationSettings already imports INSIGHT_DEFAULTS from smartParse).
  // Until it lands — and forever, if it fails — smartParse falls back to the
  // shipped defaults, which is exactly today's behaviour.
  import { setInsightTuningSource } from './comms/smartParse.js';

  const insightTuningWired = import('./AutomationSettings.svelte')
    .then(m => setInsightTuningSource(m.insightTuning))
    .catch(() => false);
</script>

<script>
  // ThreadIntel — the brain, mounted inside a drill.
  //
  // One reusable panel that connects any record (client / lead / job /
  // invoice / quote) to its SMS conversation and to smartParse: shows the
  // last message with the parsed read on it, and offers the ONE action that
  // message calls for — book the mentioned slot, confirm this job, move
  // this job to the day they asked for, log a payment promise on this
  // invoice, or jump into the conversation.
  //
  // Contexts:
  //   'general' (ClientDrill)  — book parsed slots, open thread
  //   'job'     (JobDrill)     — confirm / move THIS job from their words
  //   'invoice' (InvoiceDrill) — payment-promise detection + tracking
  //   'quote'   (QuoteDrill)   — reply insight while chasing the quote
  //
  // Silent when there's nothing to say (no thread and nothing to suggest)
  // except for clients, where a quiet "no texts yet" row keeps the surface
  // honest. Works in the sandbox via the seeded demo conversations.

  import {
    comms, startThreadsSubscription, threadForClient, threadForLead,
    threadForPhone, formatPhone, normalizePhone, threadIdForPhone, stageCompose
  } from './comms.svelte.js';
  import { threadInsight, parseMessage, draftReply } from './comms/smartParse.js';
  import { ts } from './comms/ui.js';
  import { toGsm7 } from './sms-encoding.js';
  import { store, updateJob, updateInvoice, addClientKnowledge } from './store.svelte.js';
  import { actionFailed } from './firestore.js';
  import { reviewUrl } from './business.js';
  import QuickScheduleModal from './QuickScheduleModal.svelte';
  import Icon from './Icon.svelte';
  import { toast } from './toast.svelte.js';

  let {
    clientId = null,
    leadId = null,
    phone = null,
    context = 'general',    // general | job | invoice | quote
    job = null,             // the drill's job (context 'job')
    invoice = null,         // the drill's invoice (context 'invoice')
    // A sheet that already offers call / text up top (the job sheet's reach
    // strip) asks for nothing until there is a conversation to show.
    quietWhenEmpty = false
  } = $props();

  // Live threads — idempotent; sandbox builds seeded conversations.
  $effect(() => { startThreadsSubscription(); });

  const client = $derived(clientId != null
    ? store.clients.find(c => c.id === clientId) || null : null);
  const lead = $derived(leadId != null
    ? (store.leads || []).find(l => l.id === leadId) || null : null);

  const thread = $derived.by(() => {
    if (clientId != null) { const t = threadForClient(clientId); if (t) return t; }
    if (leadId != null)   { const t = threadForLead(leadId);     if (t) return t; }
    const p = phone || client?.phone;
    return p ? threadForPhone(p) : null;
  });

  // The number this panel is about, whether or not a thread exists yet. Used
  // for the no-thread state: a record with a phone on file is one tap from a
  // conversation, and the panel used to render NOTHING AT ALL in the job /
  // invoice / quote contexts when no thread had been created — a silent dead
  // end on the surface whose whole job is connecting a record to its texts.
  const subjectPhone = $derived(phone || client?.phone || lead?.phone || '');
  const subjectE164 = $derived(subjectPhone ? normalizePhone(subjectPhone) : '');
  const subjectName = $derived(client?.name || lead?.name || '');

  // Flips once the tuning reader above is registered. Reading it inside the
  // derivation makes a panel that is already on screen recompute its read
  // under the owner's dials instead of keeping the one it took under the
  // shipped defaults a tick earlier.
  let tuningWired = $state(false);
  insightTuningWired.then(ok => { tuningWired = !!ok; });

  const insight = $derived.by(() => {
    void tuningWired;
    return thread ? threadInsight(thread) : null;
  });
  const cand = $derived(insight?.cand || null);

  // ── The second ask ──
  // threadInsight names one kind and reports every OTHER intent genuinely
  // present as `secondaryKinds`. The prose ladder below renders exactly one
  // line, so until now "the screen is smashed — and can we move friday?"
  // showed as "Damage reported" and the reschedule request vanished from the
  // one panel a drill has for reading the conversation.
  //
  // It renders as a trailing clause, not a second sentence: one read, one
  // line, the second ask in quieter ink at the end of it.
  const ALSO_PHRASE = {
    damage:     'also reports damage',
    complaint:  'also unhappy',
    cancel:     'also wants to cancel',
    reschedule: 'also wants to move it',
    eta:        'also asking when you arrive',
    book:       'also wants to book',
    price:      'also asking price',
    referral:   'also a referral',
    payment:    'also about payment',
    recurring:  'also wants a regular schedule',
    praise:     'also happy',
    service:    'also asking what you offer'
  };
  const alsoPhrase = $derived.by(() => {
    const k = insight?.secondaryKinds?.[0];
    return k ? (ALSO_PHRASE[k] || null) : null;
  });
  // Every ask in the message, primary first. The action gates read THIS
  // instead of `insight.kind` alone, so a date offered as the second half of
  // a damage report still gets its one-tap move. For a single-intent thread
  // this is `[kind]` and every gate behaves exactly as it did.
  const asks = $derived(insight ? [insight.kind, ...(insight.secondaryKinds || [])] : []);

  // Full parse of the last INBOUND text — surfaces the entities the brain now
  // scrapes (access instructions, pets, add-on services) + the urgency flag,
  // which threadInsight only summarizes. Dispatcher gets the facts without
  // reading the thread.
  const parsed = $derived(thread && thread.lastMsgDirection === 'in' && thread.lastMsgPreview
    ? parseMessage(thread.lastMsgPreview, thread.lastMsgAt?.toMillis?.() ?? Date.now())
    : null);
  const isUrgent = $derived(!!parsed?.urgent);
  // Address first — it is the one fact that unblocks a quote, and it is the
  // thing Sam asks for in almost every first reply. Presence sits next to
  // access because they answer the same question from two sides: how to get
  // in, and whether anyone will be there. Both of the new chips stay in the
  // NEUTRAL chip style on purpose — access/pet/add-on already spend the three
  // semantic tints this panel is allowed, and a fact is not a warning.
  const entChips = $derived.by(() => {
    const e = parsed?.entities;
    if (!e) return [];
    const out = [];
    for (const v of e.address || []) out.push({ t: 'addr',   label: 'Address', v });
    for (const v of e.access || []) out.push({ t: 'access', label: 'Access', v });
    for (const v of e.presence || []) out.push({ t: 'state', label: 'On site', v });
    for (const v of e.pets   || []) out.push({ t: 'pet',    label: 'Pet',    v });
    for (const v of e.addOns || []) out.push({ t: 'add',    label: 'Add-on', v });
    for (const v of e.windows || []) out.push({ t: 'window', label: 'Window', v });
    return out.slice(0, 6);
  });

  // Suppress "book" suggestions for dates that already have a job.
  // Also suppress it once ANY job has been booked for this client since the
  // text arrived: book Thursday, mark it done today, and the Thursday chip
  // came back offering a second job off the same message.
  const candIsBooked = $derived.by(() => {
    if (!cand || clientId == null) return false;
    const sentAt = thread?.lastMsgAt?.toMillis?.() ?? 0;
    return store.jobs.some(j => j.clientId === clientId && j.status !== 'cancelled' && (
      j.date === cand.dateISO ||
      (sentAt && Date.parse(j.createdAt || j._createdAt || '') >= sentAt)));
  });

  // Dismissal — keyed to the thread's last message so a NEW text resurfaces.
  let dismissedKey = $state(null);
  const dismissKey = $derived(thread ? thread.id + '|' + (thread.lastMsgAt?.toMillis?.() ?? '') : null);
  const dismissed = $derived(dismissedKey != null && dismissedKey === dismissKey);

  // ── Actions ──
  let qsOpen = $state(false);
  let qsDate = $state('');
  let qsTime = $state('');
  function bookCand() {
    if (!cand || clientId == null) return;
    qsDate = cand.dateISO;
    qsTime = cand.time || '';
    qsOpen = true;
  }
  // ── One tap means ONE write ──
  // moveJob rewrites the date and the time on a live job; confirmJob changes a
  // status the crew reads off the day sheet. Every one of these buttons stayed
  // tappable while its first transaction was still in flight, so a double tap
  // on a slow connection queued a second write of the same fact — and where
  // the parse names a different date on the second read, two different facts.
  // `acting` holds the key of the action in flight; every button in the panel
  // goes disabled until it settles, and the failure sentence comes from the
  // one error voice rather than a raw exception. JobDrill's runStep is the
  // same pattern.
  let acting = $state(null);
  async function runAct(key, verb, fn) {
    if (acting) return;
    acting = key;
    try {
      await fn();
    } catch (e) {
      if (!e?.toasted) toast.error(actionFailed(verb, e));
    } finally {
      acting = null;
    }
  }

  function confirmJob() {
    if (!job) return;
    return runAct('confirm', 'confirm that job', async () => {
      await updateJob(job.id, { status: 'confirmed' });
      toast.success('Job confirmed — from their text');
    });
  }
  function moveJob() {
    if (!job || !cand) return;
    const label = cand.label;
    return runAct('move', 'move the job to ' + label, async () => {
      await updateJob(job.id, { date: cand.dateISO, ...(cand.time ? { time: cand.time } : {}) });
      toast.success('Job moved to ' + label + ' — from their text');
    });
  }
  function logPromise() {
    if (!invoice || !cand) return;
    return runAct('promise', 'log the payment promise', async () => {
      await updateInvoice(invoice.id, { promisedAt: cand.dateISO });
      toast.success('Payment promise logged · ' + cand.label);
    });
  }
  function clearPromise() {
    if (!invoice) return;
    // A one-tap delete with no confirm step earns a way back. The promise date
    // is a fact somebody read off a text: losing it to a mis-tap on a phone
    // means re-reading the conversation to find it again.
    const prev = invoice.promisedAt ?? null;
    const invId = invoice.id;
    return runAct('clear', 'clear the promise', async () => {
      await updateInvoice(invId, { promisedAt: null });
      toast.undo('Promise cleared', () => updateInvoice(invId, { promisedAt: prev }),
        { undoVerb: 'put the promise back' });
    });
  }
  function openThread() {
    // With no thread yet, the deep link still resolves: thread ids are derived
    // from the number, so Comms opens (or creates) the right conversation.
    const id = thread?.id || (subjectE164 ? threadIdForPhone(subjectE164) : '');
    if (!id) return;
    location.hash = '#/comms?t=' + encodeURIComponent(id);
  }

  // ── Copy — the facts people retype ──
  // An address scraped out of a text gets retyped into the client record, into
  // maps, into the quote. A phone number gets retyped into a dialer. Both are
  // one tap now.
  let copiedKey = $state(null);
  let copyTimer = null;
  async function copy(text, key, label) {
    const v = String(text || '').trim();
    if (!v) return;
    try {
      await navigator.clipboard.writeText(v);
      copiedKey = key;
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { copiedKey = null; }, 1600);
      toast.success(label + ' copied');
    } catch { toast.error('Could not copy'); }
  }

  // ── The drafted reply — STAGED, never sent ──
  // smartParse can already write the reply this message deserves. It was
  // exported and this panel never used it, so the one-tap path stopped at
  // "here's what they want" and left the operator to type the answer from
  // scratch in another screen. The covenant is untouched: this STAGES the
  // draft into the conversation's composer and opens it. The clipboard is out
  // of the path — a staged compose survives the trip, where a copy can be lost
  // to anything else that writes to the clipboard on the way. A human still
  // edits it there and presses send. Nothing leaves the app from here.
  const draftCtx = $derived({
    firstName: String(subjectName || '').trim().split(/\s+/)[0] || '',
    jobDate: job?.date || '',
    jobTime: job?.time || '',
    hasUpcoming: !!job && String(job.status || '') !== 'cancelled',
    reviewUrl: reviewUrl()
  });
  const draft = $derived(parsed ? draftReply(parsed, draftCtx) : null);
  let draftOpen = $state(false);
  function toggleDraft() { draftOpen = !draftOpen; }
  async function copyDraft() {
    if (!draft) return;
    await copy(draft, 'draft', 'Reply draft');
  }
  function draftAndOpen() {
    const id = thread?.id || (subjectE164 ? threadIdForPhone(subjectE164) : '');
    // Plain text in the box: the suggestion's em dash would bill at 70 a part.
    if (draft && id) stageCompose(id, toGsm7(draft));
    openThread();
  }

  // ── Awaiting a reply ──
  // The single most common failure on a busy day: a customer texted, nobody
  // answered, and the record it concerns shows no sign of it. When the last
  // message in the thread came IN, this panel now says so and how long ago.
  const waitingDays = $derived.by(() => {
    if (!thread || thread.lastMsgDirection !== 'in') return null;
    const ms = thread.lastMsgAt?.toMillis?.() ?? null;
    if (!ms) return 0;
    return Math.max(0, Math.floor((Date.now() - ms) / 86_400_000));
  });
  const waitingLabel = $derived(waitingDays == null ? ''
    : waitingDays === 0 ? 'Waiting on a reply'
    : waitingDays === 1 ? 'Waiting on a reply · 1 day'
    : `Waiting on a reply · ${waitingDays} days`);

  // Brain WRITES — persist detected access/pet facts onto the client so the
  // crew sees them on every future job. Add-ons are job-specific, not durable,
  // so they're never saved here — and neither is `presence`: "we won't be home
  // Thursday" is true for one visit and would sit on the profile as a
  // permanent lie. `address` is durable but belongs on the client's address
  // field, not in the access notes, so it stays read-only here too.
  // Keyed to the message so a new text re-offers.
  let savedKey = $state(null);
  const savedNotes = $derived(savedKey != null && savedKey === dismissKey);
  const hasClientFacts = $derived(clientId != null &&
    ((parsed?.entities?.access?.length || 0) + (parsed?.entities?.pets?.length || 0)) > 0);
  function saveKnowledge() {
    if (clientId == null || !parsed?.entities) return;
    return runAct('save', 'save that to the profile', async () => {
      const n = await addClientKnowledge(clientId, {
        access: parsed.entities.access || [],
        pets: parsed.entities.pets || []
      });
      savedKey = dismissKey;
      toast.success(n > 0 ? `Saved to profile · ${n} note${n === 1 ? '' : 's'}` : 'Already on file');
    });
  }

  // What to render. A thread always renders. With no thread, the panel still
  // renders whenever there is a NUMBER to start from — previously job /
  // invoice / quote drills showed nothing, so "text them about this" had no
  // affordance anywhere on the record it concerned.
  const hasContent = $derived(!!thread || (!quietWhenEmpty && (context === 'general' || !!subjectE164)));
</script>

{#if hasContent}
  <section class="ti" data-context={context}>
    <header class="ti-head">
      <span class="ti-eye"><Icon name="messages" size={11} /> Conversation</span>
      {#if thread}
        <button class="ti-open" type="button" onclick={openThread}>
          Open in Comms <Icon name="arrow-right" size={10} />
        </button>
      {/if}
    </header>

    {#if thread}
      <button class="ti-last" type="button" onclick={openThread} title="Open the conversation">
        <span class="ti-dir" class:in={thread.lastMsgDirection === 'in'} aria-hidden="true">
          <Icon name={thread.lastMsgDirection === 'in' ? 'forward' : 'reply'} size={11} />
        </span>
        <span class="ti-preview">{thread.lastMsgPreview || '—'}</span>
        <span class="ti-ts">{ts(thread.lastMsgAt)}</span>
      </button>

      {#if invoice?.promisedAt}
        <div class="ti-promise">
          <Icon name="check-circle" size={11} />
          Payment promised · {invoice.promisedAt}
          <button
            class="ti-x" type="button" title="Clear promise" onclick={clearPromise}
            disabled={!!acting} aria-busy={acting === 'clear'}
          >
            <Icon name="close" size={10} />
          </button>
        </div>
      {/if}

      {#if waitingLabel}
        <p class="ti-wait">
          <span class="ti-wd" aria-hidden="true"></span>{waitingLabel}
        </p>
      {/if}

      {#if isUrgent || entChips.length}
        <div class="ti-facts">
          {#if isUrgent}<span class="ti-fact urgent"><Icon name="bell" size={10} /> Urgent</span>{/if}
          <!-- Every scraped fact is copyable. An address lifted out of a text
               gets retyped into the client record, into maps and into the
               quote; a gate code gets retyped onto the day sheet. -->
          {#each entChips as e (e.t + '|' + e.v)}
            <button
              class="ti-fact ti-copy" type="button" data-t={e.t}
              onclick={() => copy(e.v, e.t + '|' + e.v, e.label)}
              title="Copy {e.label.toLowerCase()}"
            >
              <b>{e.label}</b><span class="ti-v">{e.v}</span>
              <Icon name={copiedKey === (e.t + '|' + e.v) ? 'check' : 'copy'} size={9} />
            </button>
          {/each}
          {#if hasClientFacts}
            {#if savedNotes}
              <span class="ti-fact saved"><Icon name="check" size={10} /> Saved to profile</span>
            {:else}
              <button
                class="ti-save" type="button" onclick={saveKnowledge}
                disabled={!!acting} aria-busy={acting === 'save'}
                title="Save access + pet notes to this client's permanent profile"
              >
                <Icon name="pin" size={10} /> Save to profile
              </button>
            {/if}
          {/if}
        </div>
      {/if}

      {#if insight && !dismissed}
        <div class="ti-suggest">
          <span class="ti-read">
            {#if insight.kind === 'book' && cand && candIsBooked}Booked · reply owed
            {:else if insight.kind === 'book' && cand}Mentions {cand.label}
            {:else if insight.kind === 'book'}Wants booking
            {:else if insight.kind === 'confirm'}Sounds like a yes
            {:else if insight.kind === 'reschedule'}Wants to move it
            {:else if insight.kind === 'cancel'}Cancel request
            {:else if insight.kind === 'price'}Asking price
            {:else if insight.kind === 'complaint'}Sounds unhappy
            {:else if insight.kind === 'damage'}Damage reported
            {:else if insight.kind === 'eta'}Asking when you'll arrive
            {:else if insight.kind === 'referral'}Referral opportunity
            {:else if insight.kind === 'payment'}Payment / invoice
            {:else if insight.kind === 'recurring'}Wants a regular schedule
            {:else if insight.kind === 'service'}Asking what you offer
            {:else if insight.kind === 'praise'}Happy — ask for a review
            {/if}
            {#if alsoPhrase}<span class="ti-also">· {alsoPhrase}</span>{/if}
          </span>

          {#if context === 'job' && job}
            {#if insight.kind === 'confirm' && job.status !== 'confirmed'}
              <button
                class="ti-act primary" type="button" onclick={confirmJob}
                disabled={!!acting} aria-busy={acting === 'confirm'}
              >
                <Icon name="check" size={11} /> Confirm this job
              </button>
            {/if}
            <!-- Reads every ask in the message, not just the first one the
                 priority order named: "the screen is smashed, can we move to
                 friday" is a damage report AND a reschedule, and the date is
                 still one tap from being applied to this job. -->
            {#if cand && (asks.includes('reschedule') || asks.includes('book')) && cand.dateISO !== job.date}
              <button
                class="ti-act primary" type="button" onclick={moveJob}
                disabled={!!acting} aria-busy={acting === 'move'}
              >
                <Icon name="calendar" size={11} /> Move job to {cand.label}
              </button>
            {/if}
          {:else if context === 'invoice' && invoice}
            {#if cand && !invoice.promisedAt}
              <button
                class="ti-act primary" type="button" onclick={logPromise}
                disabled={!!acting} aria-busy={acting === 'promise'}
              >
                <Icon name="check" size={11} /> Log promise · {cand.label}
              </button>
            {/if}
          {:else if context === 'quote'}
            <!-- The quote context was documented and never implemented: it fell
                 through to the general branch, which needs a clientId a quote
                 on a lead does not have, so a quote drill's brain panel offered
                 NOTHING. A reply while chasing a quote is either a slot to book
                 or a question to answer, and both now have a button. -->
            {#if cand && clientId != null && !candIsBooked}
              <button class="ti-act primary" type="button" onclick={bookCand}>
                <Icon name="jobs" size={11} /> Book {cand.label}
              </button>
            {/if}
          {:else if cand && clientId != null && !candIsBooked}
            <button class="ti-act primary" type="button" onclick={bookCand}>
              <Icon name="jobs" size={11} /> Book {cand.label}
            </button>
          {/if}

          <!-- STAGED, never sent. Writes the reply this message deserves into
               the conversation's composer; a human edits it there and presses
               send. -->
          {#if draft}
            <button class="ti-act" type="button" onclick={toggleDraft} aria-expanded={draftOpen} title="Show a suggested reply — nothing sends from here">
              <Icon name="reply" size={11} /> Draft a reply
            </button>
          {/if}

          <button class="ti-x" type="button" title="Dismiss" onclick={() => dismissedKey = dismissKey}>
            <Icon name="close" size={10} />
          </button>
        </div>
      {/if}

      {#if draft && draftOpen && !dismissed}
        <div class="ti-draft">
          <p class="ti-draft-body">{draft}</p>
          <div class="ti-draft-act">
            <span class="ti-draft-note">Nothing sends from here — it lands in the composer for you to send.</span>
            <button class="ti-act" type="button" onclick={copyDraft}>
              <Icon name={copiedKey === 'draft' ? 'check' : 'copy'} size={11} /> {copiedKey === 'draft' ? 'Copied' : 'Copy'}
            </button>
            <button class="ti-act primary" type="button" onclick={draftAndOpen}>
              <Icon name="messages" size={11} /> Open thread with this draft
            </button>
          </div>
        </div>
      {/if}
    {:else}
      <!-- No thread. Name the number, make it copyable, and offer the one
           action that starts the conversation instead of dead-ending. -->
      <div class="ti-start">
        <p class="ti-none">
          No texts with {subjectName?.split(' ')[0] || 'them'} yet{subjectPhone ? ' · ' + formatPhone(subjectPhone) : ''}.
        </p>
        {#if subjectE164}
          <div class="ti-start-act">
            <button class="ti-act" type="button" onclick={() => copy(formatPhone(subjectPhone), 'phone', 'Number')}>
              <Icon name={copiedKey === 'phone' ? 'check' : 'copy'} size={11} /> {copiedKey === 'phone' ? 'Copied' : 'Copy number'}
            </button>
            <button class="ti-act primary" type="button" onclick={openThread}>
              <Icon name="messages" size={11} /> Start a conversation
            </button>
          </div>
        {/if}
      </div>
    {/if}
  </section>

  <QuickScheduleModal
    bind:open={qsOpen}
    clientId={clientId}
    suggestedTotal={Number(client?.total) || 0}
    suggestedService={client?.service || ''}
    suggestedDate={qsDate}
    suggestedTime={qsTime}
    title="Book from their text"
    subtitle="Date and time pulled from the conversation — adjust anything before saving."
  />
{/if}

<style>
  /* An open section inside the drill, not a box inside the sheet: one
     hairline above, the drill's own padding either side. Every other block
     in a drill (facts, lifecycle, line items) is open; this one was the
     framed exception. */
  .ti {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: var(--s-3) 0 0;
    border: none;
    border-top: 1px solid var(--line);
    border-radius: 0;
    background: transparent;
  }
  .ti-head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-2); }
  .ti-eye {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: var(--t-xs); font-weight: 600;
    text-transform: none; letter-spacing: 0.01em;
    color: var(--ink-3);
  }
  .ti-open {
    appearance: none; background: none; border: none; padding: 0;
    font: inherit; font-size: var(--t-xs); font-weight: 600;
    color: var(--ink-3); cursor: pointer;
    display: inline-flex; align-items: center; gap: 4px;
    transition: color var(--d-fast) var(--ease-out);
  }
  .ti-open:hover { color: var(--ink-0); }

  .ti-last {
    appearance: none; text-align: left; font: inherit; cursor: pointer;
    display: grid;
    grid-template-columns: 16px 1fr auto;
    gap: 8px; align-items: center;
    padding: 7px 9px;
    border: 1px solid var(--line);
    border-radius: var(--r-sm);
    background: rgba(15, 23, 42, 0.108);
    color: inherit;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .ti-last:hover { border-color: var(--line-2); }
  .ti-dir { color: var(--ink-3); display: inline-flex; }
  .ti-dir.in { color: var(--ink-1); }
  .ti-preview {
    font-size: var(--t-xs); color: var(--ink-1);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    min-width: 0;
  }
  .ti-ts { font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; flex: none; }

  /* A promise to pay is a dot and a sentence, not a green capsule. */
  .ti-promise {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: var(--t-xs); font-weight: 600;
    color: var(--ink-1);
    padding: 2px 0;
    width: fit-content;
  }
  .ti-promise::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--positive); flex: none; }

  /* Facts strip — address / access / on-site / pet / add-on notes + an urgent
     flag the brain scraped from the last text. Read without opening.
     Only three chip types carry a tint (access, pet, add-on); address and
     on-site are deliberately left on the neutral base — the panel has spent
     its colour budget, and a volunteered fact is not a warning. */
  .ti-facts { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  /* FACTS ARE WORDS, NOT CANDY. Each scraped fact was a capsule, and three
     of them were tinted — access cobalt, pets amber, add-ons teal — with an
     urgent flag glowing red: four hues and a glow in a card about one text.
     A fact is its label in ink-3 and its value in ink-1, on a hairline
     capsule-free row. Urgent keeps a red DOT, and saved a green one. */
  .ti-fact {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: var(--t-xs); font-weight: 500; color: var(--ink-1);
    padding: 2px 0; border-radius: 0;
    background: none;
    border: none;
    max-width: 100%; min-width: 0;
  }
  .ti-fact + .ti-fact::before { content: '·'; color: var(--ink-4); margin-right: 4px; }
  .ti-fact b { font-weight: 600; font-size: var(--t-xs); text-transform: none; letter-spacing: 0.01em; color: var(--ink-3); flex: none; }
  /* Scraped values are verbatim customer text and can run long ("the side gate
     will be unlocked"). One line, ellipsised, so a 375px strip stays a strip. */
  .ti-v { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* The dot replaces the glyph (and the middot, when it follows a fact). */
  .ti-fact.urgent { color: var(--ink-0); font-weight: 600; }
  .ti-fact.saved { color: var(--ink-1); font-weight: 600; }
  .ti-fact.urgent :global(svg), .ti-fact.saved :global(svg) { display: none; }
  .ti-fact.urgent::before, .ti-fact.saved::before {
    content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%;
    margin-right: 1px; flex: none;
  }
  .ti-fact.urgent::before { background: var(--red); }
  .ti-fact.saved::before { background: var(--green); }
  /* Save-to-profile — the brain writing back to the record. Dashed until used,
     so it reads as an offer, not a committed chip. */
  /* Save-to-profile is a control, so it is the one thing here in the accent —
     as words, not a dashed cobalt capsule that flooded solid on hover. */
  .ti-save {
    appearance: none; cursor: pointer;
    display: inline-flex; align-items: center; gap: 5px;
    font: inherit; font-size: var(--t-xs); font-weight: 600;
    color: var(--accent);
    padding: 2px 0; border-radius: var(--r-sm);
    background: none;
    border: none;
    transition: color var(--d-fast) var(--ease-out);
  }
  .ti-save:not(:disabled):hover { color: var(--ink-0); text-decoration: underline; text-underline-offset: 3px; }

  /* Copyable fact chips — same chip, now a button. The trailing glyph is the
     only thing that changes, so the strip reads identically at a glance. */
  .ti-copy {
    appearance: none; cursor: pointer; font: inherit;
    font-size: var(--t-xs); font-weight: 600;
    transition: border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .ti-copy:hover { border-color: var(--line-2); background: rgba(15, 23, 42, 0.084); }
  .ti-copy :global(svg) { flex: none; opacity: 0.55; }
  .ti-copy:hover :global(svg) { opacity: 1; }

  /* Awaiting a reply — the fact that a busy day buries. Ink text, one dot. */
  .ti-wait {
    margin: 0; display: inline-flex; align-items: center; gap: 6px;
    font-size: var(--t-xs); font-weight: 600; color: var(--ink-2);
  }
  .ti-wd { width: 6px; height: 6px; border-radius: 50%; background: var(--amber); flex: none; }

  /* The staged draft. Deliberately NOT styled as an outbound bubble: it is
     not a message, it is text on its way to the clipboard. */
  .ti-draft {
    display: flex; flex-direction: column; gap: 8px;
    padding: 9px 11px;
    border: 1px dashed var(--line-2);
    border-radius: var(--r-sm);
    background: rgba(15, 23, 42, 0.108);
  }
  .ti-draft-body {
    margin: 0; font-size: var(--t-xs); line-height: 1.55; color: var(--ink-1);
    white-space: pre-wrap; word-break: break-word;
  }
  .ti-draft-act { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .ti-draft-note { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); margin-right: auto; }

  .ti-start { display: flex; flex-direction: column; gap: 8px; }
  .ti-start-act { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

  .ti-suggest { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .ti-read { font-size: var(--t-xs); font-weight: 600; color: var(--ink-2); }
  /* The second ask trails the first in quieter ink — one read, one line. */
  .ti-also { color: var(--ink-3); font-weight: 500; margin-left: 4px; }
  .ti-act {
    appearance: none;
    display: inline-flex; align-items: center; gap: 5px;
    /* The house control (G4): a rectangle, panel step, hairline, ink. */
    background: var(--bg-2);
    border: 1px solid var(--line-2);
    color: var(--ink-1);
    padding: 5px 12px;
    border-radius: var(--r-md);
    font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .ti-act:not(:disabled):hover { color: var(--ink-0); background: var(--bg-3); }
  /* NOT a second filled cobalt button. This panel lives inside drills whose
     sheet already carries the one primary ("On my way", "Record payment"),
     and a rounded cobalt capsule here made two primaries on one screen. The
     preferred action in the pair is marked by ink and weight. */
  .ti-act.primary {
    color: var(--ink-0);
    background: var(--bg-3);
    border-color: var(--line-3);
  }
  /* An action in flight holds every button in the panel. The disabled look is
     one step of ink, not a state colour: the button is still readable, it just
     is not the thing to press right now. The hover treatments above are gated
     on :not(:disabled) rather than restated here, so the resting colours are
     written once. */
  .ti-act:disabled,
  .ti-save:disabled,
  .ti-x:disabled { opacity: 0.55; cursor: default; }
  .ti-x {
    appearance: none; background: none; border: none; padding: 3px;
    color: var(--ink-3); cursor: pointer; display: inline-flex;
    margin-left: auto;
    transition: color var(--d-fast) var(--ease-out);
  }
  .ti-x:not(:disabled):hover { color: var(--ink-0); }

  .ti-none { margin: 0; font-size: var(--t-xs); color: var(--ink-3); }

  /* hover:none is the input gate — thumbs get 44px on every control here. */
  @media (hover: none), (any-pointer: coarse) {
    .ti-act, .ti-copy { min-height: 44px; }
    .ti-x { min-width: 44px; min-height: 44px; justify-content: center; }
  }
</style>
