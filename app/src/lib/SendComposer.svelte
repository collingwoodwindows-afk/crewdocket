<script>
  /* SendComposer — the send surface mounted inside every drill (client, job,
   * invoice, quote, lead).
   *
   * HONESTY CONTRACT: this component has exactly two outcomes and it says
   * which one it is at every step.
   *   • Send now       → hits the twilioSend function; the text leaves.
   *   • Save reminder  → writes a note-to-self into the Scheduled folder.
   *                      NOTHING fires it. There is no backend cron (see
   *                      comms.svelte.js sendSMS → the scheduledFor branch),
   *                      so the UI must never use the word "Schedule" in a
   *                      way that implies the app will do it for you.
   * If a real scheduler ever ships, this is the file that gets to change its
   * language — not before.
   */
  import { sendSMS, handoffSentence, getTemplates, renderTemplate, formatPhone, threadForPhone, reminderLabel, inAppTexting } from './comms.svelte.js';
  import { smsSegments } from './campaigns.svelte.js';
  // CONSENT, BEFORE THE KEYSTROKE. consent.js is the one reader of the STOP
  // stamp — the thread doc first (a cold number that replied STOP has no CRM
  // record at all), the client/lead row second. Until this import existed the
  // pane refused a blocked number and every drill mounting this composer sent
  // to it anyway: same customer, two rules.
  import { consentOf, consentSentence } from './consent.js';
  import { store } from './store.svelte.js';
  // The multi-tenant seam — identity tokens ({business}, {owner},
  // {etransfer}, …) resolve through the owner's saved settings with the
  // compiled literals as fallback. See fillIdentity below.
  import { identity } from './business.js';
  import { MOD_KEY, fmtWhen } from './format.js';
  import { toast } from './toast.svelte.js';
  import TextArea from './TextArea.svelte';
  import TemplatesEditor from './TemplatesEditor.svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';

  let {
    toPhone = '',
    toName = '',
    context = {},     // { name, date, time, service, total } for template rendering
    clientId = null, leadId = null, jobId = null, invoiceId = null,
    onSent = null,
    compact = false,  // when true, use a more inline layout (for drills)
    initialBody = ''  // optional pre-filled message body (e.g. invoice/quote link)
  } = $props();

  // body is owned by this component; initialBody is the seed prop. Use
  // an effect that watches initialBody so opening a different drill
  // (which passes a different initialBody) re-seeds the textarea — but
  // only if the user hasn't started typing yet. Track the last seen seed
  // so we don't accidentally re-clobber on every re-render.
  let body = $state('');
  let _lastSeed = $state('');
  $effect(() => {
    if (initialBody !== _lastSeed) {
      _lastSeed = initialBody;
      if (!body) body = initialBody || '';
    }
  });
  let pickerOpen = $state(false);
  let remindOpen = $state(false);
  let scheduleAt = $state('');
  let sending = $state(false);
  let templatesOpen = $state(false);

  // Popover roots — used by the dismiss effect below.
  let pickerEl = $state(null);
  let remindEl = $state(null);

  // Live templates. This used to read the frozen DEFAULT_TEMPLATES export, so
  // anything Sam wrote in the templates editor was invisible from a drill —
  // the editor saved to store.templates and this menu never looked there.
  const templates = $derived(getTemplates());

  // Live char / SMS-segment counter — same math as the campaign composer,
  // so a single text warns about unicode cost creep the same way a blast does.
  const seg = $derived(smsSegments(body));

  const isReminder = $derived(!!scheduleAt);
  // Without a business texting number this composer hands the text to the
  // phone's Messages app. Then a reminder can't be saved (sendSMS refuses it —
  // the button only ever led to an error), segments aren't billed to anyone,
  // and the button says where the text goes.
  const appTexting = $derived(inAppTexting());
  const remindMs = $derived(scheduleAt ? new Date(scheduleAt).getTime() : null);
  const remindIsPast = $derived(Number.isFinite(remindMs) && remindMs !== null && remindMs < Date.now());

  // ─── CAN THIS PERSON BE TEXTED AT ALL ──────────────────────────────────
  // The thread carries the server's STOP stamp; the CRM row carries the
  // operator's own opt-out and the carrier's "this number is dead" mark.
  // consentOf() reconciles the two — one rule, the same one the conversation
  // pane refuses on — so a drill can no longer send where the pane would not.
  const thread = $derived(threadForPhone(toPhone));
  const record = $derived(
    clientId != null ? (store.clients || []).find(x => x.id === clientId) || null
      : leadId != null ? (store.leads || []).find(x => x.id === leadId) || null
      : null
  );
  const consent = $derived(consentOf(thread, record));
  const unreachSentence = $derived(
    consent.unreachable
      ? 'The carrier refused this number'
        + (consent.unreachable.why ? ' — ' + consent.unreachable.why : '')
        + '. Call them instead.'
      : ''
  );

  // Identity first, context second: a template saying {business} or
  // {etransfer} lands in the textarea already carrying the real name and the
  // real address, so what's on screen IS the outbound string — the preview
  // can't be more honest than that. A token identity() can't fill survives
  // visibly, a bug the operator sees before the customer does.
  function fillIdentity(text) {
    const ids = identity();
    return String(text || '').replace(/\{([a-z][a-z0-9_]*)\}/g, (m, t) =>
      Object.prototype.hasOwnProperty.call(ids, t) ? ids[t] : m);
  }
  function renderFull(tplBody, ctxName) {
    return renderTemplate(fillIdentity(tplBody), { name: ctxName, ...context });
  }

  function applyTemplate(tpl) {
    body = renderFull(tpl.body, toName);
    pickerOpen = false;
  }

  // One-tap reminder presets — fill the datetime-local input without the
  // fiddly native picker. Always tomorrow, so a preset can never land in
  // the past.
  function presetAt(dayOffset, hour) {
    const d = new Date();
    d.setDate(d.getDate() + dayOffset);
    d.setHours(hour, 0, 0, 0);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function clearReminder() {
    scheduleAt = '';
    remindOpen = false;
  }

  // Dismiss popovers on outside click / Escape. Only bound while one is up.
  $effect(() => {
    if (!pickerOpen && !remindOpen) return;
    const onDown = (e) => {
      if (pickerOpen && pickerEl && !pickerEl.contains(e.target)) pickerOpen = false;
      if (remindOpen && remindEl && !remindEl.contains(e.target)) remindOpen = false;
    };
    const onEsc = (e) => {
      if (e.key !== 'Escape') return;
      // Consume it here so an open popover doesn't also close the drill.
      e.stopPropagation();
      pickerOpen = false;
      remindOpen = false;
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onEsc, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onEsc, true);
    };
  });

  async function doSend() {
    if (sending) return;
    // The refusal is a sentence, not a disabled button nobody can explain:
    // the keyboard shortcut reaches here too.
    if (consent.blocked) { toast.error(consentSentence(consent)); return; }
    sending = true;
    const scheduledMs = scheduleAt ? new Date(scheduleAt).getTime() : null;
    try {
      const result = await sendSMS({
        toPhone, body,
        clientId, leadId, jobId, invoiceId,
        sender: 'v2-app',
        scheduledFor: scheduledMs,
        handoff: true
      });
      // Say what actually happened. "Scheduled" read as "the app will send
      // this" — it won't, and a customer never getting the text is the exact
      // failure that phrasing produced. reminderLabel() is that sentence in
      // one place: the pane's pending row, the Scheduled folder and this
      // toast all say the same six words.
      if (result?.handedOff) {
        toast.info(handoffSentence(result, toPhone));
      } else if (result?.queued) {
        toast.info("No signal — it'll send by itself when you're back in range.");
      } else {
        toast.success(scheduledMs ? reminderLabel(scheduledMs) : 'Sent');
      }
      body = '';
      scheduleAt = '';
      remindOpen = false;
      // WHAT HAPPENED, not just THAT something happened. A saved reminder is
      // not contact: the lead drill stamped "contacted" on a text nobody has
      // sent yet, which is how a lead goes quiet and looks handled.
      onSent?.({ scheduled: !!scheduledMs, at: scheduledMs });
    } catch (e) {
      // e.message is already the human sentence — sendSMS attaches it (see
      // comms.svelte.js sendError → firestore.js sendFailed).
      toast.error(e.message);
    } finally {
      sending = false;
    }
  }

  function onKey(e) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (body.trim() && !sending) doSend();
    }
  }
</script>

<div class="composer" class:compact role="region" aria-label="Write a text">
  {#if toName || toPhone}
    <div class="recipient">
      <span class="recipient-label">To</span>
      <span class="recipient-value">
        {#if toName}<strong>{toName}</strong>{/if}
        {#if toPhone}<span class="recipient-phone">{formatPhone(toPhone)}</span>{/if}
      </span>
    </div>
  {/if}

  <!-- The one thing this surface must say before a word is typed. Dot for the
       judgement, sentence in ink — the same mark vocabulary the conversation
       header uses, so "Stopped" means the same thing in both places. -->
  {#if consent.blocked}
    <div class="consent-row">
      <span class="cv-mark" data-kind="stopped">
        <span class="cv-mark-dot" aria-hidden="true"></span>Stopped
      </span>
      <span class="consent-say">{consentSentence(consent)}</span>
    </div>
  {:else if consent.unreachable}
    <div class="consent-row">
      <span class="cv-mark" data-kind="unreachable">
        <span class="cv-mark-dot" aria-hidden="true"></span>Number unreachable
      </span>
      <span class="consent-say">{unreachSentence}</span>
    </div>
  {/if}

  <div class="editor">
    <TextArea bind:value={body} placeholder="Write a message…" maxLength={1600} onkeydown={onKey} />
    {#if body && appTexting}
      <div class="seg-row">
        <span class="seg-info" class:warn={seg.segments > 2}>
          {seg.chars} chars · {seg.segments} SMS segment{seg.segments === 1 ? '' : 's'}{#if seg.unicode}{' · '}emoji/unicode — costs more{/if}
        </span>
      </div>
    {/if}
  </div>

  <!-- The honest banner. Persistent whenever a reminder time is set — not a
       footnote inside a popover the user has already dismissed. -->
  {#if isReminder}
    <div class="rem-banner" class:past={remindIsPast}>
      <span class="rem-dot" aria-hidden="true"></span>
      <span class="rem-copy">
        <strong>Reminder only · {fmtWhen(scheduleAt)}</strong>
        <span class="rem-sub">
          {#if remindIsPast}That time has already passed. {/if}Saved to the Scheduled folder — nothing sends on its own, you fire it from there.
        </span>
      </span>
      <button class="rem-clear" type="button" onclick={clearReminder}>Send now instead</button>
    </div>
  {/if}

  <div class="row">
    <div class="row-left">
      <div class="picker" bind:this={pickerEl}>
        <Button variant="ghost" size="sm" onclick={() => { pickerOpen = !pickerOpen; remindOpen = false; }}>
          {#snippet icon()}<Icon name="messages" size={14} />{/snippet}
          {#snippet children()}Templates{/snippet}
        </Button>
        {#if pickerOpen}
          <div class="picker-menu" role="menu" aria-label="Message templates">
            {#each templates as t (t.key)}
              {@const pv = renderFull(t.body, toName || 'there')}
              <button class="picker-item" type="button" role="menuitem" onclick={() => applyTemplate(t)}>
                <span class="picker-label">{t.label}</span>
                <!-- The preview is the exact string apply inserts; the
                     ellipsis only appears when something was actually cut. -->
                <span class="picker-preview">{pv.length > 80 ? pv.slice(0, 80) + '…' : pv}</span>
              </button>
            {/each}
            <button class="picker-manage" type="button" role="menuitem" onclick={() => { pickerOpen = false; templatesOpen = true; }}>
              <Icon name="edit" size={11} /> Edit templates
            </button>
          </div>
        {/if}
      </div>

      {#if appTexting}
      <div class="sched" bind:this={remindEl}>
        <Button variant="ghost" size="sm" onclick={() => { remindOpen = !remindOpen; pickerOpen = false; }}>
          {#snippet icon()}<Icon name="clock" size={14} />{/snippet}
          {#snippet children()}{isReminder ? 'Reminder set' : 'Remind me'}{/snippet}
        </Button>

        {#if remindOpen}
          <div class="rem-pop">
            <div class="rp-head">
              <span class="rp-title">Remind me to send this</span>
              <button class="rp-close" type="button" onclick={() => remindOpen = false} aria-label="Close"><Icon name="close" size={12} /></button>
            </div>
            <!-- The truth, stated first — auto-send is deliberately OFF (no
                 backend cron). Buried at the bottom, this read as fine print
                 under something that looked like a scheduler. -->
            <p class="rp-note">
              This does <strong>not</strong> send the text. It files the draft in your
              Scheduled folder at the time you pick, and you send it from there.
            </p>
            <div class="rp-presets">
              <button class="rp-chip" type="button" onclick={() => scheduleAt = presetAt(1, 8)}>Tomorrow 8am</button>
              <button class="rp-chip" type="button" onclick={() => scheduleAt = presetAt(1, 12)}>Tomorrow noon</button>
              <button class="rp-chip" type="button" onclick={() => scheduleAt = presetAt(1, 18)}>Tomorrow 6pm</button>
              <button class="rp-chip" type="button" onclick={() => scheduleAt = presetAt(3, 9)}>In 3 days</button>
            </div>
            <div class="rp-row">
              <label class="rp-label" for="remind-at">Or pick a time</label>
              <input id="remind-at" type="datetime-local" bind:value={scheduleAt} class="rp-input" />
            </div>
            {#if isReminder}
              <div class="rp-cta">
                <button class="rp-clear" type="button" onclick={clearReminder}>Clear reminder</button>
              </div>
            {/if}
          </div>
        {/if}
      </div>
      {/if}
    </div>

    <div class="row-right">
      {#if !toPhone}
        <span class="no-phone">No number on file</span>
      {:else}
        <span class="kbd-hint">{MOD_KEY}+Return to {isReminder ? 'save' : 'send'}</span>
      {/if}
      <Button
        variant="primary"
        size="md"
        disabled={!body.trim() || !toPhone || consent.blocked}
        title={consent.blocked ? consentSentence(consent) : null}
        loading={sending}
        onclick={doSend}
      >
        {#snippet icon()}<Icon name={isReminder ? 'clock' : 'send'} size={14} />{/snippet}
        {#snippet children()}{isReminder ? 'Save reminder' : appTexting ? 'Send now' : 'Text from my phone'}{/snippet}
      </Button>
    </div>
  </div>
</div>

<TemplatesEditor bind:open={templatesOpen} />

<style>
  /* An open section inside the drill, not a card around a field: the
     message box is the one frame here, and a bordered panel around it was a
     box in a box in a sheet. */
  .composer {
    border: none;
    border-top: 1px solid var(--line);
    border-radius: 0;
    background: transparent;
    padding: var(--s-3) 0 0;
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    position: relative;
  }
  .composer.compact { padding: var(--s-2) 0 0; gap: var(--s-2); }

  .editor { display: flex; flex-direction: column; gap: 4px; }
  .seg-row { display: flex; justify-content: flex-end; }
  .seg-info { font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; white-space: nowrap; }
  .seg-info.warn { color: var(--ink-2); font-weight: 600; }

  .recipient {
    display: flex;
    align-items: baseline;
    gap: var(--s-2);
    font-size: var(--t-sm);
    padding: 0 var(--s-1);
  }
  .recipient-label {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    text-transform: none;
    letter-spacing: 0;
  }
  .recipient-value strong { font-weight: 600; }
  .recipient-phone { color: var(--ink-2); margin-left: 6px; font-size: var(--t-xs); font-variant-numeric: tabular-nums; }

  /* ───────── Consent mark ─────────
     Verbatim vocabulary from the conversation header: a 6px semantic dot, a
     sentence-case word in ink, no capsule and no wash. The reason sits beside
     it at --ink-3 so the operator reads WHY the Send button is off without
     hovering anything (a hover title is an accelerator here, never the only
     path — the sentence is on the page). */
  .consent-row {
    display: flex;
    align-items: baseline;
    gap: var(--s-2);
    flex-wrap: wrap;
    padding: 0 var(--s-1);
  }
  .cv-mark {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    --tone: var(--ink-3);
  }
  .cv-mark-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--tone);
    flex: none;
  }
  .cv-mark[data-kind="stopped"]     { --tone: var(--red);   color: var(--ink-1); font-weight: 600; }
  .cv-mark[data-kind="unreachable"] { --tone: var(--amber); color: var(--ink-2); }
  .consent-say { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); line-height: 1.45; min-width: 0; }

  /* ───────── Reminder banner ─────────
     An open hairline strip, not a tinted alert: the amber lives in one dot,
     the sentence does the work. It stays up for as long as the reminder is
     set, so the send button's label is never the only clue. */
  .rem-banner {
    display: flex;
    align-items: flex-start;
    gap: var(--s-2);
    padding: var(--s-2) var(--s-2) var(--s-2) var(--s-3);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: transparent;
  }
  .rem-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--amber);
    flex: none;
    margin-top: 5px;
  }
  .rem-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
  .rem-copy strong {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rem-sub { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); line-height: 1.45; }
  .rem-banner.past { border-left-color: var(--red); }
  .rem-banner.past .rem-dot { background: var(--red); }
  .rem-clear {
    appearance: none;
    flex: none;
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-2);
    font: inherit; font-size: var(--t-label); font-weight: 500;
    padding: 5px 10px;
    cursor: pointer;
    white-space: nowrap;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .rem-clear:hover { color: var(--ink-0); border-color: var(--line-2); background: var(--fill-hover); }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-2);
    flex-wrap: wrap;
  }
  .row-left, .row-right { display: flex; align-items: center; gap: var(--s-2); flex-wrap: wrap; }

  .picker, .sched { position: relative; }
  .picker-menu {
    position: absolute;
    bottom: calc(100% + 6px);
    left: 0;
    z-index: 10;
    background: var(--bg-2);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    box-shadow: var(--shadow-3);
    padding: var(--s-2);
    width: min(360px, 80vw);
    max-height: 320px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 2px;
    animation: dropIn var(--d-norm) var(--ease-out);
  }
  @keyframes dropIn { from { opacity:0; transform: translateY(4px); } to { opacity:1; transform: translateY(0); } }
  .picker-item {
    appearance: none;
    background: transparent;
    border: 1px solid transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
    padding: 8px 10px;
    border-radius: var(--r-sm);
    display: flex;
    flex-direction: column;
    gap: 2px;
    transition: background var(--d-fast) var(--ease-out);
  }
  .picker-item:hover { background: var(--fill-hover); }
  .picker-label { font-weight: 600; font-size: var(--t-sm); }
  .picker-preview { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* Escape hatch to the editor — same menu, ruled off from the templates so
     it never reads as one of them. */
  .picker-manage {
    appearance: none;
    margin-top: 4px;
    padding-top: 8px;
    border: none;
    border-top: 1px solid var(--line);
    background: transparent;
    color: var(--ink-3);
    font: inherit; font-size: var(--t-label); font-weight: 500;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    text-align: left;
    transition: color var(--d-fast) var(--ease-out);
  }
  .picker-manage:hover { color: var(--cwc-cobalt-2); }

  /* ───────── Reminder popover ───────── */
  .rem-pop {
    position: absolute;
    bottom: calc(100% + 6px);
    left: 0;
    background: var(--bg-2);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    padding: var(--s-3);
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    box-shadow: var(--shadow-3);
    z-index: 10;
    width: min(320px, 84vw);
    animation: dropIn var(--d-norm) var(--ease-out);
  }
  .rp-head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-2); }
  .rp-title { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .rp-close {
    appearance: none;
    width: 26px; height: 26px;
    display: inline-flex; align-items: center; justify-content: center;
    background: transparent; border: none; border-radius: var(--r-md);
    color: var(--ink-3); cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .rp-close:hover { color: var(--ink-0); background: var(--fill-hover); }
  .rp-note { margin: 0; font-size: var(--t-label); font-weight: 500; line-height: 1.5; color: var(--ink-2); }
  .rp-note strong { color: var(--ink-0); font-weight: 600; }
  .rp-presets { display: flex; gap: 5px; flex-wrap: wrap; }
  .rp-chip {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line);
    color: var(--ink-2);
    padding: 5px 10px;
    border-radius: var(--r-md);
    font: inherit; font-size: var(--t-label); font-weight: 500; cursor: pointer;
    white-space: nowrap;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .rp-chip:hover { color: var(--ink-0); border-color: var(--line-2); background: var(--fill-hover); }
  .rp-row { display: flex; flex-direction: column; gap: 4px; }
  .rp-label { font-size: var(--t-label); color: var(--ink-3); font-weight: 500; letter-spacing: 0; }
  .rp-input {
    background: var(--bg-0);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-sm);
    padding: 8px 10px;
    outline: none;
    color-scheme: light;
    transition: border-color var(--d-fast) var(--ease-out), box-shadow var(--d-fast) var(--ease-out);
  }
  .rp-input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-fill); }
  .rp-cta { display: flex; justify-content: flex-end; }
  .rp-clear {
    appearance: none; background: transparent; border: none; padding: 4px 0;
    color: var(--ink-3); font: inherit; font-size: var(--t-label); font-weight: 500;
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out);
  }
  .rp-clear:hover { color: var(--ink-0); }

  .kbd-hint {
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-weight: 500;
    white-space: nowrap;
  }
  .no-phone {
    font-size: var(--t-label);
    color: var(--ink-3);
    font-weight: 500;
    white-space: nowrap;
  }

  /* ── Mobile: 44px targets; keyboard hint is desktop-only noise ── */
  @media (max-width: 720px) {
    .kbd-hint { display: none; }
    .rp-input { min-height: 44px; }
    .rp-chip { min-height: 40px; padding: 8px 12px; }
    .rp-close { width: 44px; height: 44px; }
    .rem-clear { min-height: 44px; }
    .picker-item { min-height: 44px; justify-content: center; }
    .picker-manage { min-height: 44px; align-items: center; }
    /* Popovers span the composer on a phone rather than a 320px card
       floating off the left edge. */
    .picker-menu, .rem-pop { left: 0; right: 0; width: auto; }
    .rem-banner { flex-wrap: wrap; }
    .rem-clear { width: 100%; text-align: center; justify-content: center; }
  }

  /* Popover entrances are the only motion here — honour the preference
     locally as well as globally. */
  @media (prefers-reduced-motion: reduce) {
    .picker-menu, .rem-pop { animation: none; }
  }
</style>
