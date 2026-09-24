<script>
  // ═══════════════════════════════════════════════════════════════════════
  // SupportAccessPanel — the tenant's side of the glass, rendered.
  // ═══════════════════════════════════════════════════════════════════════
  // `lib/supportAccess.svelte.js` has been finished, tested and unreachable
  // since the day it was written: the desk exists on the server
  // (`functions/index.js` exports `support`, routed to `makeSupportDesk`),
  // the module mirrors its vocabulary value-for-value, and nothing rendered
  // any of it. So a request for access to this workspace could be made, and
  // the owner had no screen on which to answer it.
  //
  // THIS FILE IS THE ONLY IMPORTER OF THAT MODULE, AND IT MUST STAY THAT WAY.
  // Its zero-import property is what lets `v2/scripts/support.test.mjs` load
  // it in plain node and compare every scope, duration and promise to
  // `functions/support.js` value by value. That comparison is the only thing
  // standing between what the owner is SHOWN and what the token can DO. A
  // second importer that dragged a store or a firebase edge into it would end
  // the comparison, so: no other file imports supportAccess.svelte.js. The
  // standing strip in Shell that a live grant deserves is deliberately NOT in
  // this pass for exactly that reason.
  //
  // ── WHERE THE ROWS COME FROM, AND WHY THE PANEL CAN SAY "NOT READABLE" ──
  // The desk writes `supportRequests`, `supportGrants` and `supportHistory` as
  // top-level collections. `firestore.rules` does not name them, so the
  // catch-all denies them: today this panel subscribes, is refused, and says
  // so. That is the correct behaviour and not a placeholder — the alternative
  // is a screen that renders an empty history as "nobody has ever looked",
  // which is the one lie this whole feature exists to not tell. The module's
  // own `historySummary(null)` was written for exactly this state.
  //
  // The rules clause that closes it belongs to whoever owns firestore.rules:
  //   match /supportRequests/{id} { allow read: if isStaff(); }
  //   match /supportGrants/{id}   { allow read: if isStaff(); }
  //   match /supportHistory/{id}  { allow read: if isStaff(); }
  // with writes left to the Admin SDK. Nothing here writes a document; every
  // change goes through the desk over HTTPS, where the ROLE IS READ OFF THE
  // VERIFIED TOKEN and the `role` this file sends is advisory only.
  //
  // ── STILLNESS ──
  // The countdown ticks once a second, and ONLY while a grant is live or a
  // request is pending. With nothing happening — which is every day — this
  // panel has no timer at all.
  import { onMount, untrack } from 'svelte';
  import { collection, onSnapshot, query, orderBy, limit } from 'firebase/firestore';
  import { db, getIdToken } from './firestore.js';
  import { fnUrl } from './env.js';
  import { store } from './store.svelte.js';
  import { toast } from './toast.svelte.js';
  import Button from './Button.svelte';
  import StatusPill from './StatusPill.svelte';
  import ConfirmInline from './ConfirmInline.svelte';

  import {
    configureSupportTransport,
    createSupportAccessState,
    // `countdownLabel` and `historyRows` are NOT imported here on purpose:
    // `bannerFor()` and `SupportAccessState.rows` already call them, and a
    // second call site is a second chance for the panel's clock and the
    // module's clock to disagree about the same grant.
    consentCopy, bannerFor, grantState,
    plainScopes, plainMinutes,
    GRANT_DURATIONS_MIN,
    grantAccess, declineRequest, revokeAccess, acknowledgeBreakGlass,
    canAnswerRequests, crewNotice
  } from './supportAccess.svelte.js';

  const st = createSupportAccessState();

  const role = $derived(String(store.currentUser?.role || '').toLowerCase());
  const canAnswer = $derived(canAnswerRequests(role));
  const notice = $derived(crewNotice(role));

  const pending = $derived(st.pending[0] || null);
  const grant = $derived(st.unacknowledgedBreakGlass || st.liveGrant);
  const banner = $derived(bannerFor(grant, st.now));
  const copy = $derived(pending ? consentCopy(pending, { now: st.now }) : null);
  const rows = $derived(st.rows);
  const summary = $derived(st.summary);

  // Which duration the owner is granting. Seeded from the request's own ask
  // (never from the longest option — a consent screen must not default to the
  // most permissive answer it can offer) and re-seeded when the request
  // changes underneath it.
  // ONE list, read by the buttons and by the seed below, and it is the
  // module's list UNCHANGED. `consentCopy()` narrows GRANT_DURATIONS_MIN to
  // what the scopes' own ceilings and the request's ask allow, and it can
  // narrow it to nothing — a request for less than the shortest grant this
  // app can open, or a scope capped below it.
  //
  // NO FALLBACK TO THE FULL LIST. Offering 30 / 2h / 8h there would put three
  // live-looking buttons under a request the server refuses every one of
  // (`functions/support.js` caps at `min(scope.maxMinutes, req.minutes)` and
  // REFUSES rather than trims), so every press would come back as an error.
  // A consent screen that offers more than it can grant is the one thing this
  // panel must never do; the empty case says so in words and leaves Decline.
  const durationChoices = $derived(copy ? copy.durationChoices : []);

  let minutes = $state(0);
  $effect(() => {
    const choices = durationChoices;
    // `minutes` is read UNTRACKED: this effect writes it, and tracking its own
    // write would make the effect re-run on every keystroke of its own
    // convergence. Same reason the price book reads `pbDirty` untracked.
    if (!choices.length) { untrack(() => { minutes = 0; }); return; }
    untrack(() => { if (!choices.includes(minutes)) minutes = choices[0]; });
  });

  let busy = $state('');
  let declining = $state(false);

  // ── The clock. One interval, only while something is running. ──
  $effect(() => {
    if (!pending && !grant) return;
    const id = setInterval(() => { st.now = Date.now(); }, 1000);
    return () => clearInterval(id);
  });

  onMount(() => {
    // The transport, configured ONCE and from `lib/env.js` alone — that is the
    // one file that knows the project and the region.
    configureSupportTransport({ endpoint: fnUrl('support'), getIdToken });

    const stops = [];
    let landed = 0;
    // EACH COLLECTION HAS ITS OWN TIMESTAMP FIELD, and getting this wrong is
    // silent: Firestore excludes a document that is MISSING the orderBy field
    // entirely, so ordering requests by `at` would return an empty list on a
    // workspace with a real pending request. The names are the desk's, read off
    // functions/support.js — requests carry `requestedAt`, grants `grantedAt`,
    // history `at`.
    const feeds = [
      ['supportRequests', 'requestedAt', (rowsIn) => { st.requests = rowsIn; }],
      ['supportGrants', 'grantedAt', (rowsIn) => { st.grants = rowsIn; }],
      ['supportHistory', 'at', (rowsIn) => { st.history = rowsIn; }]
    ];
    for (const [name, stampField, apply] of feeds) {
      try {
        // Capped: this is a record the owner scans, not an archive they page
        // through, and an unbounded listener on a collection the server
        // appends to is a cost with no ceiling. One field ordered, so no
        // composite index is needed.
        const q = query(collection(db, name), orderBy(stampField, 'desc'), limit(100));
        stops.push(onSnapshot(
          q,
          (snap) => {
            apply(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
            landed += 1;
            if (landed >= feeds.length) { st.loading = false; st.error = ''; }
          },
          (e) => {
            console.error('[support] ' + name + ' is not readable', e);
            // `loading` deliberately stays true: it is what keeps
            // historySummary() saying "has not loaded yet" instead of
            // "nobody has ever asked".
            st.error = "This device can't read the support access record yet. Nothing has been hidden — the record lives on the server and is still being written.";
          }
        ));
      } catch (e) {
        console.error('[support] could not subscribe to ' + name, e);
        st.error = "This device can't read the support access record yet. Nothing has been hidden — the record lives on the server and is still being written.";
      }
    }
    return () => { for (const stop of stops) { try { stop(); } catch { /* already gone */ } } };
  });

  async function answer(verb, fn) {
    if (busy) return;
    busy = verb;
    try {
      await fn();
    } catch (e) {
      console.error('[support] ' + verb + ' failed', e);
      // ONLY THE DESK'S OWN SENTENCE REACHES THE OWNER. `post()` tags a
      // refusal body's `error` as `ownerSentence` because that text is written
      // for this screen and says something actable ("capped at 30 minutes for
      // your messages"). Everything else that can land here — a dropped
      // connection, an unparseable response, a transport that was never
      // configured — carries a message written for a developer, and a raw
      // exception in a toast is the one thing the mobile standard forbids
      // outright. Nothing was changed either way, which is the fact that
      // matters, so that is what the fallback says.
      toast.error(e?.ownerSentence || "That didn't reach the support desk. Nothing was changed — try again.");
    } finally {
      busy = '';
      declining = false;
    }
  }

  const doGrant = () => answer('grant', () => grantAccess({
    requestId: pending?.id, minutes, scopes: copy?.scopes || [], role
  }).then(() => toast.success(`Access opened for ${plainMinutes(minutes)}`)));

  const doDecline = () => answer('decline', () => declineRequest({
    requestId: pending?.id, role
  }).then(() => toast.success('Declined. Nothing was opened.')));

  const doRevoke = () => answer('revoke', () => revokeAccess({
    grantId: grant?.id, role
  }).then(() => toast.success('Access revoked. It stops on their next request.')));

  const doAck = () => answer('ack', () => acknowledgeBreakGlass({
    grantId: grant?.id, role
  }).then(() => toast.success('Marked as read.')));

  const state = $derived(grant ? grantState(grant, st.now) : 'none');
</script>

<div class="sa">
  <!-- The vendor is NOT named here. `supportAccess.svelte.js` names it, in
       copy that is pinned value-for-value against `functions/support.js`, and
       a second literal in this file would be a twin that drifts the day the
       product is white-labelled — one sentence saying CrewDocket beside
       another saying whatever the build is called. So this paragraph states
       the rule and lets the module state whose rule it is. -->
  <p class="sa-lead">
    Nobody outside your business can open this workspace without you saying yes,
    in the moment, for a set number of minutes. When somebody asks, the request
    shows up here with their reason word for word. Everything they do while they
    are in is written down below, by the server, where nobody can edit it.
  </p>

  {#if st.error}
    <p class="sa-note sa-note-warn">
      <span class="wdot" aria-hidden="true"></span>{st.error}
    </p>
  {/if}

  <!-- ───────── A request waiting for an answer ───────── -->
  {#if copy}
    <section class="sa-req" aria-label="Support access request">
      <div class="sa-req-head">
        <span class="sa-eyebrow">Waiting on you</span>
        <h3 class="sa-req-title">{copy.who} is asking to look at your workspace</h3>
        {#if copy.lapsesIn}<span class="sa-meta">{copy.lapsesIn}</span>{/if}
      </div>

      {#if copy.reason}
        <p class="sa-quote">“{copy.reason}”{#if copy.ticket}<span class="sa-ticket">· {copy.ticket}</span>{/if}</p>
      {/if}

      <div class="sa-cols">
        <div class="sa-col">
          <p class="sa-col-head">What this opens</p>
          <ul class="sa-list">
            {#each copy.willSee as line, i (i)}
              <li class="sa-item"><span class="dot" aria-hidden="true"></span>{line}</li>
            {/each}
          </ul>
        </div>
        <div class="sa-col">
          <p class="sa-col-head">What it can never do</p>
          <ul class="sa-list">
            {#each copy.cannot as line, i (i)}
              <li class="sa-item"><span class="dot" aria-hidden="true"></span>{line}</li>
            {/each}
          </ul>
        </div>
      </div>

      {#if copy.thirdPartyWarning}
        <p class="sa-note sa-note-warn"><span class="wdot" aria-hidden="true"></span>{copy.thirdPartyWarning}</p>
      {/if}
      {#if copy.writeWarning}
        <p class="sa-note sa-note-warn"><span class="wdot" aria-hidden="true"></span>{copy.writeWarning}</p>
      {/if}

      <p class="sa-note">{copy.ifYouDoNothing}</p>
      <p class="sa-note">{copy.revokeNote}</p>

      {#if canAnswer}
        {#if durationChoices.length}
          <div class="sa-choose">
            <span class="sa-col-head" id="sa-mins">For how long</span>
            <div class="sa-mins" role="group" aria-labelledby="sa-mins">
              {#each durationChoices as m (m)}
                <button
                  type="button"
                  class="sa-min"
                  class:on={minutes === m}
                  aria-pressed={minutes === m}
                  onclick={() => (minutes = m)}
                >{plainMinutes(m)}</button>
              {/each}
            </div>
          </div>
        {:else}
          <p class="sa-note sa-note-warn">
            <span class="wdot" aria-hidden="true"></span>
            This one cannot be opened from here. The shortest access this app
            can grant is {plainMinutes(GRANT_DURATIONS_MIN[0])}, and what was
            asked for is shorter than that or capped below it. Decline it and
            they can ask again for something this screen can actually give.
          </p>
        {/if}

        <div class="sa-acts">
          {#if durationChoices.length}
            <Button variant="primary" size="md" loading={busy === 'grant'} disabled={!!busy || !minutes} onclick={doGrant}>
              {#snippet children()}Open it for {plainMinutes(minutes || 0)}{/snippet}
            </Button>
          {/if}
          {#if declining}
            <ConfirmInline
              bind:open={declining}
              label="Decline this request?"
              confirmLabel="Decline"
              danger={false}
              onconfirm={doDecline}
              oncancel={() => (declining = false)}
            />
          {:else}
            <Button variant="ghost" size="md" disabled={!!busy} onclick={() => (declining = true)}>
              {#snippet children()}Decline{/snippet}
            </Button>
          {/if}
        </div>
        <p class="sa-fine">{copy.ownerOnly}</p>
      {:else}
        <p class="sa-note">{notice}</p>
      {/if}
    </section>
  {/if}

  <!-- ───────── Somebody is in, or used emergency access ───────── -->
  {#if banner}
    <section class="sa-live" class:bg={!!grant?.breakGlass} aria-label="Support access in progress">
      <div class="sa-live-head">
        <StatusPill label={state === 'live' ? 'Open now' : state === 'idle' ? 'Idle' : 'Ended'} tone={banner.tone === 'negative' ? 'red' : 'cobalt'} />
        <span class="sa-live-title">{banner.title}</span>
        {#if banner.countdown}<span class="sa-count num">{banner.countdown}</span>{/if}
      </div>
      {#each banner.lines as line, i (i)}
        <p class="sa-note">{line}</p>
      {/each}
      {#if canAnswer}
        <div class="sa-acts">
          {#if banner.actions.some((a) => a.id === 'revoke')}
            <Button variant="danger" size="md" loading={busy === 'revoke'} disabled={!!busy} onclick={doRevoke}>
              {#snippet children()}Revoke now{/snippet}
            </Button>
          {/if}
          {#if banner.actions.some((a) => a.id === 'ack')}
            <Button variant="secondary" size="md" loading={busy === 'ack'} disabled={!!busy} onclick={doAck}>
              {#snippet children()}I have read this{/snippet}
            </Button>
          {/if}
        </div>
      {:else}
        <p class="sa-fine">{notice}</p>
      {/if}
    </section>
  {:else if !copy}
    <p class="sa-quiet">
      <span class="dot" aria-hidden="true"></span>
      Nobody has access to this workspace right now.
    </p>
  {/if}

  <!-- ───────── The record ───────── -->
  <section class="sa-hist" aria-label="Support access history">
    <div class="sa-hist-head">
      <span class="sa-col-head">What has happened</span>
      <span class="sa-meta">{summary.text}</span>
    </div>

    {#if rows.length > 0}
      <ul class="sa-rows">
        {#each rows.slice(0, 20) as r (r.id)}
          <li class="sa-row" class:neg={r.tone === 'negative'}>
            <span class="dot" class:dot-accent={r.tone === 'accent'} class:dot-neg={r.tone === 'negative'} aria-hidden="true"></span>
            <span class="sa-row-what">
              {r.summary || r.kind}
              {#if r.scopes.length}<span class="sa-row-scope">{plainScopes(r.scopes)}</span>{/if}
              {#if r.justification}<span class="sa-row-why">“{r.justification}”</span>{/if}
              {#each r.countLines as c, i (i)}<span class="sa-row-scope">{c}</span>{/each}
            </span>
            <span class="sa-row-who">{r.actor}</span>
            <span class="sa-row-when">{r.ago}</span>
          </li>
        {/each}
      </ul>
      {#if rows.length > 20}
        <p class="sa-fine">{rows.length - 20} older entries are on the server and go out with the full archive.</p>
      {/if}
    {/if}
  </section>
</div>

<style>
  .sa { display: flex; flex-direction: column; gap: var(--s-4); }

  .sa-lead {
    margin: 0;
    max-width: 68ch;
    font-size: var(--t-sm);
    font-weight: 500;
    line-height: 1.55;
    color: var(--ink-2);
  }

  .sa-eyebrow { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }
  .sa-col-head { font-size: var(--t-xs); font-weight: 600; color: var(--ink-2); }
  .sa-meta { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }

  /* ── A pending request. The one surface on this panel that is allowed to
       take up room: it is the moment the whole feature exists for. ── */
  .sa-req,
  .sa-live,
  .sa-hist {
    background: var(--bg-1);
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    padding: var(--s-3) var(--s-4);
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
  }
  .sa-live.bg { border-color: var(--line-2); }

  .sa-req-head { display: flex; flex-direction: column; gap: 3px; }
  .sa-req-title { margin: 0; font-size: var(--t-md); font-weight: 600; color: var(--ink-0); line-height: 1.35; }

  .sa-quote {
    margin: 0;
    padding-left: var(--s-3);
    border-left: 1px solid var(--line-2);
    font-size: var(--t-sm);
    font-weight: 500;
    line-height: 1.55;
    color: var(--ink-1);
  }
  .sa-ticket { padding-left: 6px; color: var(--ink-3); }

  .sa-cols { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--s-4); }
  .sa-col { display: flex; flex-direction: column; gap: var(--s-2); min-width: 0; }
  .sa-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 7px; }
  .sa-item {
    display: grid;
    grid-template-columns: 6px minmax(0, 1fr);
    align-items: start;
    gap: 9px;
    font-size: var(--t-xs);
    font-weight: 500;
    line-height: 1.5;
    color: var(--ink-2);
  }

  /* Tone as a dot, and only where a tone is a FACT. Both consent lists are
     neutral: the column heads say which is which, and a page of cobalt bullets
     spends the one accent on decoration. The history rows earn theirs — an
     emergency access or a write is not the same row as a read. */
  .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ink-4); flex: none; margin-top: 6px; }
  .dot-accent { background: var(--accent); }
  .dot-neg { background: var(--negative); }
  .wdot { width: 6px; height: 6px; border-radius: 50%; background: var(--warning); flex: none; margin-top: 6px; }

  .sa-note {
    margin: 0;
    max-width: 72ch;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    font-size: var(--t-xs);
    font-weight: 500;
    line-height: 1.55;
    color: var(--ink-2);
  }
  .sa-note-warn {
    grid-template-columns: 6px minmax(0, 1fr);
    gap: 9px;
    align-items: start;
    color: var(--ink-1);
  }
  .sa-fine { margin: 0; max-width: 72ch; font-size: var(--t-xs); font-weight: 500; line-height: 1.5; color: var(--ink-3); }

  .sa-quiet {
    margin: 0;
    display: inline-flex;
    align-items: center;
    gap: 9px;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
  }
  .sa-quiet .dot { margin-top: 0; }

  /* ── Duration. A closed list of three, not a box. ── */
  .sa-choose { display: flex; flex-direction: column; gap: var(--s-2); }
  .sa-mins { display: flex; flex-wrap: wrap; gap: 8px; }
  .sa-min {
    appearance: none;
    min-height: 34px;
    padding: 0 13px;
    border-radius: var(--r-md);
    border: 1px solid var(--panel-line);
    background: var(--bg-2);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    cursor: pointer;
  }
  .sa-min:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .sa-min.on { border-color: var(--accent); color: var(--ink-0); }

  .sa-acts { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }

  .sa-live-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }
  .sa-live-title { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .sa-count { margin-left: auto; font-size: var(--t-xs); font-weight: 600; color: var(--ink-1); font-variant-numeric: tabular-nums; }

  /* ── The record. Hairline rows, provenance in --ink-3. ── */
  .sa-hist-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
  }
  .sa-rows { list-style: none; margin: 0; padding: 0; }
  .sa-row {
    display: grid;
    grid-template-columns: 6px minmax(0, 1fr) auto auto;
    align-items: start;
    gap: 9px;
    padding: 8px 0;
    border-bottom: 1px solid var(--line);
    font-size: var(--t-xs);
  }
  .sa-row:last-child { border-bottom: none; }
  .sa-row-what { display: flex; flex-direction: column; gap: 3px; min-width: 0; color: var(--ink-1); font-weight: 500; line-height: 1.45; }
  .sa-row-scope { color: var(--ink-3); }
  .sa-row-why { color: var(--ink-2); }
  .sa-row-who { color: var(--ink-3); white-space: nowrap; }
  .sa-row-when { color: var(--ink-3); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .sa-row.neg .sa-row-what { color: var(--ink-0); }

  @media (hover: none), (any-pointer: coarse) {
    .sa-min { min-height: 44px; }
  }

  /* Page-local cosmetic collapse, same 560 step BackupPanel uses. */
  @media (max-width: 560px) {
    .sa-cols { grid-template-columns: minmax(0, 1fr); gap: var(--s-3); }
    .sa-row { grid-template-columns: 6px minmax(0, 1fr); }
    .sa-row-who, .sa-row-when { grid-column: 2; }
  }
</style>
