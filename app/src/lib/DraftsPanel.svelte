<script>
  // DRAFTS — texts written, read, and sent one press at a time.
  //
  // The screen this replaces was 26 threads opened by hand with the price list
  // held in your head. The screen this is NOT is a blast composer: there is no
  // path here that sends something a person has not seen on the way past.
  //
  // TWO DELIBERATE FRICTIONS:
  //   The run button says how many and to whom, and sends them a second apart
  //   rather than all at once (see sendDrafts for why the pacing matters).
  //   Nothing is selected when the panel opens. Select-all is one press away,
  //   but it is a press — the default state of this screen cannot send anyone.
  //
  // The character count is not decoration. An em dash pasted into a body drops
  // the segment size from 153 to 67 and the same message quietly costs double,
  // so the meter names the offending character rather than just going red.
  import { untrack } from 'svelte';
  import {
    allDrafts, draftsForCampaign, editDraftBody, deleteDraft, deleteDrafts,
    sendDraft, sendDrafts, buildCampaignReplyDrafts, measure, gsmSafe,
    // WHO WOULD GET A DRAFT, computed the one way. This tab and the "What came
    // back" tab describe the same people, and the only way they can never
    // print two different answers is to partition through one function. See
    // replyDraftPlan in drafts.svelte.js.
    replyDraftPlan
  } from './drafts.svelte.js';
  // THE HOUR IS A SEND RAIL, and this is a send surface. The composer has
  // carried it since the 9pm Friday accident; this screen fires twenty-six
  // texts a second apart, which is the same buzzing phone at the same hour,
  // and it shipped without one. One rule, one file — see sendTimeWarning.
  import { sendTimeWarning } from './campaigns.svelte.js';
  // Sending someone their answer IS working them. The "What came back" tab
  // keeps a per-person worked mark and used to be the only writer of it, so a
  // finished texting run left that list reading "26 still to call" — and the
  // operator then rings people he texted four minutes ago. One shared key.
  import { markWorked } from './workedMarks.js';
  import { formatPhone, selectThread, handoffSentence } from './comms.svelte.js';
  import { navigate } from './router.svelte.js';
  import { toast } from './toast.svelte.js';
  import Icon from './Icon.svelte';

  let {
    campaign = null,
    // Back to the tally these drafts were written from. The two tabs are one
    // job — read what came back, answer it — and a one-way door between them
    // makes the operator hunt the tab strip to check a number mid-run.
    onback = null,
    // Whether this panel states its own count.
    //
    // Inside a campaign tab it must: nothing else on that screen says how many
    // drafts exist. On the /drafts route the page header already opens with
    // "5 ready to send, 1 still to write", and printing "6 drafts - 1 still
    // blank" directly beneath it cost 44 vertical pixels to say the same thing
    // in different words. On a 375x812 phone that was measured at 323px of
    // chrome above the first row — 40% of the screen before a single draft.
    showSummary = true
  } = $props();

  const rows = $derived(campaign ? draftsForCampaign(campaign.id) : allDrafts());

  let picked = $state(new Set());
  let openId = $state(null);
  let busy = $state(false);
  let progress = $state('');
  let confirmRun = $state(false);
  // WHERE A RUN STOPPED, kept on screen rather than in a toast that fades.
  // sendDrafts halts on the first failure; a toast that says "stopped on Ruth"
  // is gone in four seconds and the operator is left looking at a list of
  // twenty-six identical rows with no idea which one is the problem.
  let failed = $state(null);   // { id, name, message } | null

  const sendable = $derived(rows.filter((r) => String(r.body || '').trim()));
  const chosen = $derived(sendable.filter((r) => picked.has(r.id)));
  const blanks = $derived(rows.filter((r) => !String(r.body || '').trim()));

  // ── THE OTHER TAB'S ARITHMETIC, READ FROM THE SAME FUNCTION ─────────────
  // What this panel would write if Rebuild were pressed right now, and — the
  // part that matters — who it would NOT write, and why. The empty state, the
  // rebuild button's label and the stale flag below all read off this, so the
  // count on the button is the count of rows that appear when it is pressed.
  const plan = $derived(campaign ? replyDraftPlan(campaign) : null);

  const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);

  // ── ALREADY ANSWERED, AND STILL SITTING HERE ────────────────────────────
  // A draft is written on Monday; on Tuesday the operator answers that person
  // by hand in Comms. The draft knows nothing about it, so the row still sits
  // in this list looking sendable — and sending it is the SECOND message that
  // person gets from us about the same thing, which on this list is exactly
  // the noise the accidental blast made them sick of.
  //
  // The evidence is the thread: the newest message on it is one we sent, which
  // is what `ourWordsLast` means and what puts them in the plan's `answered`
  // bucket. Computed live rather than stamped on the draft, so it is true the
  // moment the thread moves and does not need a rebuild to catch up.
  //
  // FLAGGED, NEVER AUTO-DELETED. The draft may still be worth sending — they
  // may have been answered about something else entirely — so the row says so,
  // is held out of Select all, and can still be sent by a deliberate press.
  const answeredKeys = $derived(new Set((plan?.answered || []).map((r) => last10(r.phone))));
  const isStale = (r) => answeredKeys.has(last10(r.toPhone));
  const staleRows = $derived(rows.filter(isStale));
  // Select all takes the ones nothing argues against. Everything held out of
  // it is still one tap away on its own row.
  const bulkable = $derived(sendable.filter((r) => !isStale(r)));

  const totalSegments = $derived(
    chosen.reduce((n, r) => n + measure(r.body).segments, 0)
  );

  function toggle(id) {
    if (busy) return;
    const next = new Set(picked);
    if (next.has(id)) next.delete(id); else next.add(id);
    picked = next;
    confirmRun = false;
  }
  const allPicked = $derived(bulkable.length > 0 && bulkable.every((r) => picked.has(r.id)));
  function selectAll() {
    if (busy) return;
    picked = allPicked ? new Set() : new Set(bulkable.map((r) => r.id));
    confirmRun = false;
  }

  // ══════════════════════════════════════════════════════════════════════
  // THE ARM GATE, and why a count is not enough to hold it
  // ══════════════════════════════════════════════════════════════════════
  // The composer learned this the expensive way and the note is worth
  // repeating here, because this screen sends to the same people: a gate armed
  // against a HEAD COUNT can be walked through with a different list. Untick
  // Bob and tick Alice between the two presses and the count is unchanged, so
  // the confirmation the operator read no longer describes what the button
  // does. On this screen the store can do it without anybody touching
  // anything — a draft sent from another device disappears out of `chosen`
  // mid-confirmation, and a second one edited into existence takes its place.
  //
  // So the gate is armed against IDENTITY: the exact ids, sorted, as a string.
  // Any change at all disarms and the operator reads the new number.
  const runSignature = $derived(JSON.stringify(chosen.map((r) => r.id).slice().sort()));
  let armSig = $state('');
  $effect(() => {
    const sig = runSignature;
    untrack(() => {
      if (confirmRun && sig !== armSig) { confirmRun = false; armSig = ''; }
    });
  });

  // ── THE HOUR ───────────────────────────────────────────────────────────
  // Ticks only while the confirmation is showing. A panel left open on a
  // Tuesday afternoon must not re-render every thirty seconds for nothing, and
  // a warning frozen at the hour the tab was opened is the exact failure the
  // composer's guard had: armed at 21:30 on a screen opened at 19:50, told
  // "evening sends draw more opt-outs", never shown the 9pm sentence.
  let clockMs = $state(Date.now());
  $effect(() => {
    if (!confirmRun) return;
    clockMs = Date.now();
    const t = setInterval(() => { clockMs = Date.now(); }, 30_000);
    return () => clearInterval(t);
  });
  const hourWarning = $derived(confirmRun ? sendTimeWarning(clockMs) : '');

  const digits = (p) => String(p || '').replace(/\D/g, '');
  const telHref = (p) => { const d = digits(p); return d.length === 10 ? '+1' + d : (d ? '+' + d : ''); };

  function openThread(r) {
    if (!r.threadId) return;
    selectThread(r.threadId);
    navigate('/comms');
  }

  async function onEdit(r, value) {
    const clean = gsmSafe(value);
    if (clean === r.body) return;
    try { await editDraftBody(r.id, clean); }
    catch (e) { toast.error(e?.message || 'Could not save that edit.'); }
  }

  async function onSendOne(r) {
    if (busy) return;
    busy = true;
    try {
      const res = await sendDraft(r.id);
      markWorked(r.campaignId, r.kind, r.recordId, r.threadId);
      if (res?.handedOff) toast.info(handoffSentence(res, res.toPhone));
      else toast.success('Sent to ' + r.toName);
      if (failed?.id === r.id) failed = null;
      const next = new Set(picked); next.delete(r.id); picked = next;
    } catch (e) {
      // The reason lands ON the row as well as in the toast. A per-row send is
      // usually the retry after a run stopped, and losing the reason a second
      // time is what turns "her number is a landline" into three more presses.
      failed = { id: r.id, name: r.toName, message: e?.message || 'That did not send.' };
      openId = r.id;
      toast.error(e?.message || 'That did not send.');
    } finally { busy = false; }
  }

  async function onRun() {
    if (busy || !chosen.length) return;
    // Two presses: the first turns the button into what it is about to do, and
    // arms the gate against the exact ids on screen (see runSignature).
    if (!confirmRun) { confirmRun = true; armSig = runSignature; return; }
    // Belt and braces, and it does NOT depend on effect scheduling. The disarm
    // above is reactive, and reactive means "eventually"; this is a plain
    // comparison at the instant of the press. It refuses a synthetic click and
    // it refuses a gate whose list changed in the last few milliseconds.
    if (runSignature !== armSig) { armSig = runSignature; return; }
    busy = true;
    failed = null;
    confirmRun = false;
    armSig = '';
    // Snapshot the rows BEFORE the run. `chosen` is derived from the store and
    // every successful send deletes its own draft, so by the time this awaits
    // its way back the list has emptied underneath it — reading identities off
    // it afterwards would mark nobody.
    const queued = chosen.map((r) => ({ id: r.id, campaignId: r.campaignId, kind: r.kind, recordId: r.recordId, threadId: r.threadId }));
    const ids = queued.map((r) => r.id);
    try {
      const res = await sendDrafts(ids, (p) => { progress = `Sending ${p.done} of ${p.total}...`; });
      progress = '';
      // sendDrafts is sequential and stops on the first failure, so the first
      // `res.sent` of them are exactly the ones that went.
      for (const r of queued.slice(0, res.sent)) markWorked(r.campaignId, r.kind, r.recordId, r.threadId);
      if (res.failed) {
        // ── RESUMING IS PRESSING THE BUTTON AGAIN ──
        // The selection used to be wiped on the way out, failure or not, so a
        // run that stopped at 6 of 26 left twenty rows unsent, nothing ticked
        // and no record of where it got to. Everything that did NOT go stays
        // selected — the sent ones deleted themselves, so what is left in the
        // set is exactly the remainder — and the gate is disarmed, so carrying
        // on is still two deliberate presses.
        picked = new Set(queued.slice(res.sent).map((r) => r.id));
        failed = res.failed;
        openId = res.failed.id;
        toast.error(
          `Sent ${res.sent}, then stopped on ${res.failed.name}: ${res.failed.message} ` +
          `The rest are still selected.`
        );
      } else {
        picked = new Set();
        failed = null;
        toast.success(`Sent ${res.sent} ${res.sent === 1 ? 'reply' : 'replies'}.`);
      }
    } catch (e) {
      progress = '';
      toast.error(e?.message || 'The run stopped.');
    } finally { busy = false; }
  }

  // What Rebuild is about to do, in the label, before it is pressed. "Rebuild
  // from replies" said nothing about how many rows would appear or whether any
  // would — pressing it on a campaign nobody has answered yet produced a
  // success toast and an unchanged empty screen, which reads as broken.
  const rebuildLabel = $derived(
    !plan ? 'Rebuild from replies'
    : plan.write.length ? `Write ${plan.write.length} ${plan.write.length === 1 ? 'reply' : 'replies'}`
    : plan.refresh.length ? `Refresh ${plan.refresh.length} ${plan.refresh.length === 1 ? 'draft' : 'drafts'}`
    : 'Rebuild from replies'
  );
  const canRebuild = $derived(!!plan && (plan.write.length > 0 || plan.refresh.length > 0));

  async function onRegenerate() {
    if (!campaign || busy) return;
    busy = true;
    try {
      const r = await buildCampaignReplyDrafts(campaign);
      const bits = [];
      if (r.created) bits.push(`${r.created} written`);
      if (r.updated) bits.push(`${r.updated} refreshed`);
      if (r.kept) bits.push(`${r.kept} left alone (you edited them)`);
      // The three buckets that are deliberately NOT drafted. Silence on these
      // reads as "the rebuild missed people"; naming them is the difference
      // between a gap and a decision. `answered` in particular is the whole
      // reason a finished run no longer regenerates itself as blank rows.
      if (r.answered.length) bits.push(`${r.answered.length} already answered`);
      if (r.tapbacks.length) bits.push(`${r.tapbacks.length} were just a thumbs-up`);
      if (r.blocked.length) bits.push(`${r.blocked.length} skipped - texts turned off`);
      toast.success(
        bits.length ? bits.join(', ')
        : r.total === 0 ? 'Nothing has come back on this campaign yet.'
        : 'Everyone who answered already has a draft.'
      );
    } catch (e) {
      toast.error(e?.message || 'Could not build the drafts.');
    } finally { busy = false; }
  }

  // Discard used to call deleteDraft() bare from the template. Two things went
  // wrong with that and both are invisible until they bite: the promise was
  // unhandled, so a delete that failed on a dead-zone connection threw into
  // the console and left the row sitting there looking undeleted with NOTHING
  // said; and even on success the only acknowledgement was a row vanishing —
  // which on a list of twenty near-identical rows reads as "did I just discard
  // the wrong one?". The name goes in the toast so the answer is on screen.
  async function onDiscard(r) {
    try {
      await deleteDraft(r.id);
      if (openId === r.id) openId = null;
      toast.success('Discarded the draft for ' + r.toName);
    } catch (e) {
      toast.error(e?.message || "Couldn't discard that draft — try again.");
    }
  }

  // WHY THE DISABLED BUTTONS EXPLAIN THEMSELVES. Every gate on this screen is
  // a send-safety rail, and a rail the operator cannot see is indistinguishable
  // from a broken button: the run button greys out with nothing selected, the
  // per-row send greys out on a blank body, and the header actions grey out
  // mid-run. Three different reasons, one identical grey. Each one now names
  // its reason in a title/aria-label, so a hover on desktop and a long-press
  // on a phone both answer "why can't I press this".
  const runWhy = $derived(
    busy ? 'A send run is going right now — wait for it to finish.'
         : !chosen.length ? 'Nothing is selected yet. Tick a draft, or press Select all.'
         : confirmRun ? `Press again to text ${chosen.length} ${chosen.length === 1 ? 'person' : 'people'}, one a second.`
         : `Send the ${chosen.length} selected ${chosen.length === 1 ? 'draft' : 'drafts'}`
  );

  async function onClearBlanks() {
    if (!blanks.length) return;
    try {
      await deleteDrafts(blanks.map((b) => b.id));
      toast.success(`Cleared ${blanks.length} empty ${blanks.length === 1 ? 'draft' : 'drafts'}.`);
    } catch (e) { toast.error(e?.message || 'Could not clear those.'); }
  }
</script>

<div class="df">
  <div class="df-head" class:df-head-tail={!showSummary && !campaign}>
    <div class="df-lede">
      {#if showSummary}
        <p class="df-count">
          <strong>{rows.length}</strong> {rows.length === 1 ? 'draft' : 'drafts'}
          {#if blanks.length}
            <span class="df-warn">· {blanks.length} still blank</span>
          {/if}
          {#if staleRows.length}
            <span class="df-warn">· {staleRows.length} already answered</span>
          {/if}
        </p>
      {:else if staleRows.length}
        <!-- The one thing the route header cannot know: some of these people
             have been answered since the draft was written. That is a reason
             not to press send, so it survives the summary being suppressed. -->
        <p class="df-count"><span class="df-warn">{staleRows.length} already answered since these were written</span></p>
      {/if}
      <p class="df-sub">
        Nothing here sends on its own. Read one, fix it if it needs fixing, then send it.
      </p>
    </div>
    <div class="df-headacts">
      {#if onback}
        <!-- The tally these came from. Same job, two tabs — the door goes both
             ways so checking a number mid-run is a tap, not a hunt. -->
        <button class="df-ghost" type="button" onclick={onback} title="Back to the tally these were written from">
          <Icon name="arrow-left" size={13} /> What came back
        </button>
      {/if}
      {#if campaign}
        <button
          class="df-ghost"
          type="button"
          onclick={onRegenerate}
          disabled={busy || !canRebuild}
          title={busy ? 'Busy — wait for the run in progress to finish.'
                : !plan?.total ? 'Nobody has replied to this campaign yet, so there is nothing to write.'
                : !canRebuild ? 'Everyone who answered already has a draft, and edited ones are never overwritten.'
                : 'Write a reply draft for everyone who answered and does not have one yet'}
        >
          <Icon name="refresh" size={13} /> {rebuildLabel}
        </button>
      {/if}
      {#if blanks.length}
        <button
          class="df-ghost"
          type="button"
          onclick={onClearBlanks}
          disabled={busy}
          title={busy ? 'Busy — wait for the run in progress to finish.' : 'Delete the ' + blanks.length + ' drafts with an empty body'}
        >
          <Icon name="trash" size={13} /> Clear blanks
        </button>
      {/if}
    </div>
  </div>

  {#if rows.length === 0}
    <!-- ── THE EMPTY STATES, AND THERE ARE FOUR OF THEM ────────────────────
         "No drafts" was one sentence for four situations that need different
         things done about them, and the one it described best — a campaign
         with answers waiting to be written — was the only one where the next
         press was obvious. The other three read as a screen that is broken:
         nothing has come back yet, everyone is answered, or every reply is
         from somebody who has texts turned off. Each says which. -->
    {#if !campaign}
      <p class="df-empty">No drafts. Replies you write and hold before sending show up here.</p>
    {:else if !plan?.total}
      <p class="df-empty">
        Nothing has come back on this campaign yet. As people answer, their replies land under
        <b>What came back</b> — and every one of them can be written from here in one press.
      </p>
    {:else if plan.write.length}
      <p class="df-empty">
        <b class="num">{plan.write.length}</b> of the {plan.total} who replied have no answer written yet.
        <button class="df-inline" type="button" onclick={onRegenerate} disabled={busy}>
          Write {plan.write.length === 1 ? 'it' : `all ${plan.write.length}`} →
        </button>
      </p>
    {:else if plan.answered.length}
      <p class="df-empty">
        Nothing left to write — all <b class="num">{plan.answered.length}</b> of these
        {plan.answered.length === 1 ? 'person has' : 'people have'} had an answer from us since they replied.
      </p>
    {:else}
      <p class="df-empty">
        Nothing to write. Of the {plan.total} who replied,
        {#if plan.blocked.length}<b class="num">{plan.blocked.length}</b> have texts turned off{/if}{#if plan.blocked.length && plan.tapbacks.length}{' and '}{/if}{#if plan.tapbacks.length}<b class="num">{plan.tapbacks.length}</b> just sent a thumbs-up{/if}{#if !plan.blocked.length && !plan.tapbacks.length}every one already has a draft or an answer{/if}.
      </p>
    {/if}
  {:else}
    <div class="df-bar">
      <button
        class="df-chip"
        type="button"
        onclick={selectAll}
        disabled={busy || !bulkable.length}
        title={busy ? 'A send run is going right now — the selection is locked until it finishes.'
              : !bulkable.length ? 'Nothing here can be bulk-selected. Blank drafts and ones already answered are sent one at a time, on purpose.'
              : allPicked ? 'Untick everything' : `Tick all ${bulkable.length}`}
      >
        <Icon name={allPicked ? 'check-circle' : 'check'} size={13} />
        {allPicked ? 'Clear selection' : 'Select all ' + bulkable.length}
      </button>
      {#if chosen.length}
        <span class="df-meta">
          {chosen.length} selected · {totalSegments} {totalSegments === 1 ? 'text' : 'texts'}
        </span>
      {/if}
      <span class="df-spacer"></span>
      {#if progress}
        <!-- Announced, not just painted. A run is a minute of a phone in a
             hand doing nothing visible; a screen reader gets the count too. -->
        <span class="df-prog" role="status" aria-live="polite">{progress}</span>
      {/if}
      <button
        class="df-send"
        class:is-confirm={confirmRun}
        type="button"
        onclick={onRun}
        disabled={busy || !chosen.length}
        title={runWhy}
        aria-label={runWhy}
      >
        <Icon name="send" size={13} />
        {#if confirmRun}
          Yes - send {chosen.length}
        {:else}
          Send {chosen.length || ''} selected
        {/if}
      </button>
    </div>

    {#if confirmRun}
      <p class="df-confirm">
        This texts {chosen.length} {chosen.length === 1 ? 'person' : 'people'} for real, one a second.
        Press again to go.
        <!-- THE HOUR, INSIDE THE GATE. Not a separate notice further up the
             screen where it can be scrolled past: the accidental blast went out
             at 9pm on a Friday and ~20 of 200 answered STOP, and a STOP is a
             carrier-level block only the customer can lift. It is a warning and
             not a block on purpose — a storm-morning note at 5am to paying
             customers is a legitimate send — so it states the risk beside the
             button and leaves the judgement where it belongs. -->
        {#if hourWarning}
          <span class="df-when"><Icon name="clock" size={12} /> {hourWarning}</span>
        {/if}
      </p>
    {/if}

    <!-- ── WHERE THE RUN STOPPED ──
         sendDrafts is sequential and halts on the first failure, which is the
         right behaviour — a line that has started refusing usually refuses
         everything, and finding that out at 26 costs the whole list. What was
         missing is the half after: which one, why, and what to press. The
         reason stays on screen until it is dealt with rather than fading with
         the toast. -->
    {#if failed}
      <p class="df-fail" role="status">
        <Icon name="flag" size={12} />
        <span>
          Stopped on <b>{failed.name}</b> — {failed.message}
          Everything that did not go is still selected, so fixing this one and pressing
          <b>Send</b> again carries on from here.
          <button class="df-inline" type="button" onclick={() => { openId = failed.id; }}>
            Open that draft →
          </button>
        </span>
      </p>
    {/if}

    <ul class="df-list">
      {#each rows as r (r.id)}
        {@const m = measure(r.body)}
        {@const empty = !String(r.body || '').trim()}
        {@const stale = isStale(r)}
        {@const stopped = failed?.id === r.id}
        <li class="df-row" class:is-open={openId === r.id} class:is-empty={empty}
            class:is-stale={stale} class:is-failed={stopped}>
          <div class="df-top">
            <button
              class="df-check"
              type="button"
              disabled={empty || busy}
              aria-pressed={picked.has(r.id)}
              aria-label={empty
                ? r.toName + ' has no message yet — open the row and write one before you can select it'
                : (picked.has(r.id) ? 'Deselect ' + r.toName : 'Select ' + r.toName)}
              title={empty ? 'Nothing written for this one yet — a blank draft cannot be sent.'
                   : busy ? 'A send run is going right now — the selection is locked until it finishes.'
                   : null}
              onclick={() => toggle(r.id)}
            >
              {#if picked.has(r.id)}<Icon name="check" size={13} />{/if}
            </button>

            <button class="df-who" type="button" onclick={() => openId = openId === r.id ? null : r.id}>
              <span class="df-name">
                <span class="df-nametext">{r.toName}</span>
                <span class="df-tag" class:is-no={r.tag === 'declined'} class:is-todo={empty}>
                  {empty ? 'needs you' : r.tag}
                </span>
                {#if r.edited}<span class="df-edited">edited</span>{/if}
                <!-- ALREADY ANSWERED SINCE THIS WAS WRITTEN. The newest message
                     on their thread is one we sent, so this draft would be the
                     second thing they hear from us about the same question. Not
                     deleted — it may still be worth sending — but off Select
                     all, and never sendable by accident. -->
                {#if stale}
                  <span class="df-tag is-stale" title="The newest message in this conversation is one you sent, so they have already had an answer since they replied">answered since</span>
                {/if}
              </span>
              {#if r.saidPreview}
                <span class="df-said">they said "{r.saidPreview}"</span>
              {/if}
            </button>

            <span class="df-acts">
              <!-- CALL AND OPEN-THREAD ARE SECONDARY, AND ON A PHONE THEY COST
                   THE NAME. Three buttons on a 375px row left about 130px for
                   the name column, so "Annabelle White" rendered as "Annabelle
                   W..." on every row. This screen exists to send; send is the
                   one action that earns a permanent slot. The other two are
                   still one tap away — the row opens — and they stay visible
                   from 561px up, where the width is not being fought over. -->
              {#if r.toPhone}
                <a class="df-btn df-btn-2nd" href={'tel:' + telHref(r.toPhone)} title={'Call ' + (formatPhone(r.toPhone) || '')}>
                  <Icon name="phone" size={12} />
                </a>
              {/if}
              <button class="df-btn df-btn-2nd" type="button" title="Open the conversation" onclick={() => openThread(r)}>
                <Icon name="messages" size={12} />
              </button>
              <button
                class="df-btn df-btn-go"
                type="button"
                title={empty ? 'Nothing written for this one yet — write a message first.'
                     : busy ? 'Busy — wait for the send in progress to finish.'
                     : 'Send to ' + r.toName}
                aria-label={'Send to ' + r.toName}
                disabled={busy || empty}
                onclick={() => onSendOne(r)}
              >
                <Icon name="send" size={12} />
              </button>
            </span>
          </div>

          {#if stale}
            <p class="df-rownote">
              You have already texted {r.toName} since they replied. Sending this makes it two
              messages about the same thing — open the conversation and read it first.
            </p>
          {/if}
          {#if stopped}
            <p class="df-rownote is-bad">This is the one the run stopped on: {failed.message}</p>
          {/if}

          {#if openId === r.id}
            <div class="df-edit">
              <textarea
                rows="5"
                value={r.body}
                placeholder="Nothing generated for this one - they said something we don't have a stock answer for. Write it here."
                onblur={(e) => onEdit(r, e.currentTarget.value)}
              ></textarea>
              <div class="df-foot">
                <span class="df-meter" class:is-bad={m.encoding === 'UCS-2'}>
                  {m.chars} chars · {m.segments} {m.segments === 1 ? 'segment' : 'segments'} · {m.encoding}
                  {#if m.unicodeChars.length}
                    <b>— {m.unicodeChars.slice(0, 4).join(' ')} {m.unicodeChars.length > 4 ? '…' : ''}
                    {m.unicodeChars.length === 1 ? 'is not' : 'are not'} plain text, so this costs double</b>
                  {/if}
                </span>
                <button class="df-drop" type="button" onclick={() => onDiscard(r)}>
                  <Icon name="trash" size={12} /> Discard
                </button>
              </div>
            </div>
          {:else if !empty}
            <p class="df-preview">{r.body}</p>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .df { display: flex; flex-direction: column; gap: var(--s-3); }
  .df-head { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--s-3); flex-wrap: wrap; }
  .df-count { margin: 0; font-size: var(--t-sm); color: var(--ink-1); }
  .df-count strong { color: var(--ink-0); font-variant-numeric: tabular-nums; }
  .df-warn { color: var(--ink-0); font-weight: 600; }
  .df-sub { margin: 4px 0 0; font-size: var(--t-xs); color: var(--ink-3); line-height: 1.5; max-width: 60ch; }
  .df-empty { margin: 0; font-size: var(--t-sm); color: var(--ink-3); font-style: italic; }
  .df-headacts { display: flex; gap: 6px; flex-wrap: wrap; }

  .df-ghost, .df-chip {
    appearance: none; cursor: pointer; font: inherit;
    display: inline-flex; align-items: center; gap: 6px;
    min-height: 44px; padding: 0 14px; border-radius: var(--r-md);
    font-size: var(--t-xs); font-weight: 700; color: var(--ink-2);
    background: rgba(15, 23, 42, 0.036); border: 1px solid var(--line-2);
  }
  .df-ghost:hover, .df-chip:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.072); }
  /* A press has to look different from a hover, and on a phone the hover
     rule never runs at all — so without this pair the only feedback for
     "Rebuild from replies" (a button that then thinks for a second or two)
     was the global 0.85 opacity dip, which is invisible against a 0.03
     background. The fill goes UP on press and the transition-duration drops
     to 0 so it paints on contact; the release eases back out through the
     resting transition. Same trick app.css uses for the touch row dip. */
  .df-ghost, .df-chip { transition: background-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out); }
  .df-ghost:not(:disabled):active,
  .df-chip:active { background: rgba(15, 23, 42, 0.12); color: var(--ink-0); transition-duration: 0s; }
  .df-ghost:disabled { opacity: 0.45; cursor: default; }

  .df-bar { display: flex; align-items: center; gap: var(--s-2); flex-wrap: wrap; }
  .df-spacer { flex: 1 1 auto; }
  .df-meta, .df-prog { font-size: var(--t-xs); color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .df-prog { color: var(--cwc-cobalt-2); font-weight: 700; }
  .df-send {
    appearance: none; cursor: pointer; font: inherit;
    display: inline-flex; align-items: center; gap: 7px;
    min-height: 44px; padding: 0 18px; border-radius: var(--r-md);
    font-size: var(--t-xs); font-weight: 800; color: var(--ink-0);
    background: var(--accent-fill); border: 1px solid var(--accent-edge);
  }
  .df-send:disabled { opacity: 0.4; cursor: default; }
  /* The send button changes IDENTITY between presses (cobalt "Send 12
     selected" → gold "Yes - send 12"). That swap used to be instant, which on
     a screen whose whole job is "you are about to text real people" read as a
     glitch rather than a deliberate second gate. Easing the colour across
     --d-fast makes the arming legible as a state change. Colour only: no
     geometry moves, so nothing reflows under the thumb mid-press. */
  .df-send { transition: background-color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out); }
  .df-send:not(:disabled):active { transition-duration: 0s; background: var(--accent-edge); }
  .df-send.is-confirm { background: rgba(251,191,36,0.16); border-color: rgba(251,191,36,0.50); color: var(--cwc-gold); }
  .df-confirm {
    margin: 0; padding: 10px 14px; border-radius: var(--r-sm);
    font-size: var(--t-xs); line-height: 1.5; color: var(--cwc-gold);
    background: rgba(251,191,36,0.08); border: 1px solid rgba(251,191,36,0.28);
    /* Arrives with the arming, so it must not just BE there — a warning that
       blinks into existence is read as a rendering artefact. Opacity +
       transform only (never height): the row below it settles in one paint
       instead of being animated through a reflow. app.css's global
       reduced-motion block zeroes this for anyone who asked for no motion. */
    animation: dfRise 180ms var(--ease-out) both;
  }
  @keyframes dfRise {
    from { opacity: 0; transform: translateY(-4px); }
    to   { opacity: 1; transform: none; }
  }
  /* The hour sits on its own line inside the gate — the same treatment the
     composer's arm gate gives it, so the two send surfaces read alike. */
  .df-when {
    display: flex; align-items: flex-start; gap: 6px; margin-top: 6px;
    color: var(--ink-2); font-weight: 600;
  }
  .df-when :global(svg) { flex-shrink: 0; margin-top: 2px; color: var(--amber); }

  .df-fail {
    margin: 0; display: flex; gap: 8px; align-items: flex-start;
    padding: 10px 12px; border-radius: var(--r-sm);
    font-size: var(--t-xs); line-height: 1.55; color: var(--ink-2);
    background: rgba(248,113,113,0.07); border: 1px solid rgba(248,113,113,0.30);
    animation: dfRise 180ms var(--ease-out) both;
  }
  .df-fail :global(svg) { flex-shrink: 0; margin-top: 2px; color: var(--red); }
  .df-fail b { color: var(--ink-0); }

  /* A verb inside a sentence, not a button drawn beside one. The 44px comes
     from the padding so the phrase itself is the target — a 13px link in a
     paragraph is the classic thing you cannot hit on a phone. */
  .df-inline {
    appearance: none; background: none; border: 0; font: inherit; cursor: pointer;
    padding: 11px 4px; margin-left: 2px; min-height: 44px;
    /* The empty states are italic; a control set in the same italic reads as
       more prose rather than as the thing to press. */
    font-style: normal;
    font-size: var(--t-xs); font-weight: 700; color: var(--accent-2);
  }
  .df-inline:hover { text-decoration: underline; }
  .df-inline:disabled { opacity: 0.45; cursor: default; text-decoration: none; }
  .df-inline:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: var(--r-sm); }

  .df-rownote {
    margin: 0 0 0 40px; padding: 7px 10px; border-radius: var(--r-sm);
    font-size: var(--t-xs); line-height: 1.5; color: var(--ink-2);
    background: rgba(251,191,36,0.07); border: 1px solid rgba(251,191,36,0.26);
  }
  .df-rownote.is-bad { color: var(--ink-1); background: rgba(248,113,113,0.07); border-color: rgba(248,113,113,0.30); }

  .df-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .df-row {
    display: flex; flex-direction: column; gap: 6px; padding: 10px 12px;
    border: 1px solid var(--line); border-radius: var(--r-sm);
    background: rgba(15, 23, 42, 0.024);
  }
  .df-row { transition: background-color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out); }
  .df-row.is-open { border-color: var(--line-2); background: rgba(15, 23, 42, 0.048); }
  .df-row.is-empty { border-color: rgba(251,191,36,0.30); }
  .df-row.is-stale { border-color: rgba(251,191,36,0.30); }
  .df-row.is-failed { border-color: rgba(248,113,113,0.40); background: rgba(248,113,113,0.04); }
  .df-top { display: grid; grid-template-columns: 28px minmax(0,1fr) auto; gap: var(--s-3); align-items: center; }

  .df-check {
    appearance: none; width: 26px; height: 26px; min-height: 26px; border-radius: 50%;
    cursor: pointer; border: 1px solid var(--line-2); background: rgba(15, 23, 42, 0.036);
    color: var(--green); display: inline-flex; align-items: center; justify-content: center;
    /* The tick is the only control on this row that decides who gets texted,
       and it was a 26px disc — a third of a fingertip. The disc STAYS 26px
       (a 44px circle in a 28px grid column would swallow the name beside it);
       the ::after below grows the hit rectangle to 44×44 around it, which is
       what the finger actually aims at. Growing the box instead of the paint
       is the only way to hit the touch floor without redesigning the row. */
    position: relative;
    transition: background-color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .df-check::after {
    content: '';
    position: absolute;
    top: 50%; left: 50%;
    width: 44px; height: 44px;
    transform: translate(-50%, -50%);
  }
  /* Selected has to be readable at a glance across twenty rows — a 13px green
     tick inside a near-black disc is not. The whole disc fills cobalt, so the
     selection reads as a column of lit dots from arm's length, which is how an
     operator checks "did I actually pick the right twelve" before pressing a
     button that texts them. */
  .df-check[aria-pressed="true"] { background: var(--accent-fill); border-color: var(--accent-edge); }
  .df-check:not(:disabled):active { transition-duration: 0s; background: rgba(15, 23, 42, 0.144); }
  .df-check:disabled { opacity: 0.3; cursor: default; }

  .df-who {
    appearance: none; cursor: pointer; font: inherit; text-align: left;
    background: none; border: 0; padding: 0; min-width: 0;
    display: flex; flex-direction: column; gap: 2px;
  }
  /* ONE LINE, ALWAYS. `flex-wrap: wrap` put the tag on its own line the moment
     the name got long, which on a phone measured 42px where 21 was needed —
     a wasted line on every row of a list whose only job is getting through
     twenty-six of them. The name truncates instead: a clipped surname is
     recoverable (the row opens), a doubled row height is not. */
  .df-name {
    display: flex; align-items: center; gap: 7px; flex-wrap: nowrap;
    font-size: var(--t-sm); font-weight: 700; color: var(--ink-0);
    min-width: 0;
  }
  .df-nametext { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .df-tag, .df-edited { flex: 0 0 auto; }
  /* What the reply is about, as a neutral tag — the same chip step the
     campaign replies use. It was a brass capsule on every row (and amber for
     to-do / stale); the two states that want attention keep an amber dot. */
  .df-tag {
    font-size: var(--t-xs); font-weight: 600; letter-spacing: 0.01em;
    padding: 2px 7px; border-radius: var(--r-sm);
    color: var(--ink-2); background: var(--bg-3); border: 1px solid var(--line);
  }
  .df-tag.is-no { color: var(--ink-3); background: rgba(15, 23, 42, 0.048); border-color: var(--line); }
  .df-tag.is-todo, .df-tag.is-stale { color: var(--ink-1); }
  .df-tag.is-todo::before, .df-tag.is-stale::before { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 5px; vertical-align: 1px; background: var(--amber); }
  .df-edited { font-size: var(--t-xs); font-weight: 600; color: var(--cwc-cobalt-2); letter-spacing: 0.04em; }
  .df-said { font-size: var(--t-xs); color: var(--ink-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .df-acts { display: flex; gap: 4px; flex-shrink: 0; }
  .df-btn {
    appearance: none; cursor: pointer; text-decoration: none;
    width: 44px; min-height: 44px; display: inline-flex; align-items: center; justify-content: center;
    border-radius: var(--r-sm); color: var(--ink-2);
    background: rgba(15, 23, 42, 0.048); border: 1px solid var(--line-2);
  }
  .df-btn { transition: background-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out); }
  .df-btn:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.096); }
  .df-btn:not(:disabled):active { transition-duration: 0s; background: rgba(15, 23, 42, 0.168); color: var(--ink-0); }
  .df-btn:disabled { opacity: 0.35; cursor: default; }
  .df-btn-go { color: var(--cwc-cobalt-2); }

  .df-preview {
    margin: 0 0 0 40px; font-size: var(--t-xs); color: var(--ink-2); line-height: 1.55;
    display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  }
  .df-edit {
    display: flex; flex-direction: column; gap: 6px; margin-left: 40px;
    /* The editor used to appear with zero transition — one frame the row is a
       two-line preview, the next it is a 5-row textarea and everything below
       has jumped. Fading + a 4px settle gives the eye the half-beat it needs
       to follow where the list went. Deliberately NOT a height animation:
       animating height on a textarea reflows the whole list every frame and
       janks on a phone, which is the exact failure this pass is about. */
    animation: dfRise 160ms var(--ease-out) both;
  }
  .df-edit textarea {
    width: 100%; resize: vertical; font: inherit; font-size: var(--t-sm); line-height: 1.55;
    padding: 10px 12px; border-radius: var(--r-sm); color: var(--ink-0);
    background: rgba(15, 23, 42, 0.132); border: 1px solid var(--line-2);
  }
  /* `textarea:focus { outline: none }` used to sit here, and because a class
     selector outranks app.css's `textarea:focus-visible` rule it deleted the
     cobalt ring for KEYBOARD focus too — on the one field in this panel where
     a keyboard user is guaranteed to land. Split the two: a pointer focus gets
     the quiet accent border it always had, a keyboard focus gets the ring
     back. Nothing here is clipped — .df-row has no overflow rule, so the 2px
     outline-offset has room to draw. */
  .df-edit textarea:focus { border-color: var(--accent-edge); }
  .df-edit textarea:focus:not(:focus-visible) { outline: none; }
  .df-foot { display: flex; justify-content: space-between; align-items: center; gap: var(--s-2); flex-wrap: wrap; }
  .df-meter { font-size: var(--t-xs); color: var(--ink-4); font-variant-numeric: tabular-nums; }
  .df-meter.is-bad { color: var(--ink-0); font-weight: 600; }
  .df-meter b { font-weight: 700; }
  .df-drop {
    appearance: none; cursor: pointer; font: inherit;
    display: inline-flex; align-items: center; gap: 5px;
    /* 36px was under the 44px touch floor, and this is a DESTRUCTIVE control
       sitting a thumb's width from the character meter — the one button on
       the row where a near-miss costs you the message you just wrote. */
    min-height: 44px; padding: 0 12px; border-radius: var(--r-sm);
    font-size: var(--t-xs); font-weight: 700; color: var(--ink-3);
    background: none; border: 1px solid var(--line);
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), background-color var(--d-fast) var(--ease-out);
  }
  .df-drop:hover { color: var(--red); border-color: rgba(248,113,113,0.35); }
  .df-drop:active { transition-duration: 0s; color: var(--red); border-color: rgba(248,113,113,0.45); background: rgba(248,113,113,0.10); }

  @media (max-width: 560px) {
    /* ═══ ROW DENSITY IS THE WHOLE SCREEN ═══════════════════════════════
       This block used to drop the three action buttons onto their own
       full-width row (`grid-column: 1 / -1; flex: 1`). Each row then stood
       about 130px tall and TWO AND A HALF drafts fit on a 375x812 phone —
       for a list whose entire job is working through twenty-six of them.
       The verdict on trying to use it was "I can't see the drafts".

       So the actions stay on the title line, icon-sized, and the row keeps
       one purpose per line. Call and open-thread are secondary here — this
       screen is for sending, and both are still one tap away — so only SEND
       keeps full contrast; the other two recede. Five rows now fit. */
    .df-top { grid-template-columns: 26px minmax(0, 1fr) auto; gap: var(--s-2); }
    .df-acts { grid-column: auto; gap: 2px; }
    .df-btn { width: 40px; min-height: 40px; flex: 0 0 auto; }
    .df-btn:not(.df-btn-go) { color: var(--ink-3); background: none; border-color: var(--line); }
    /* Collapsed: send only. Opened: the full set, because the row is now the
       thing being worked and there is room for it. */
    .df-btn-2nd { display: none; }
    .df-row.is-open .df-btn-2nd { display: inline-flex; }
    .df-row { padding: 8px 10px; gap: 4px; }
    /* The theme toggle and the quick-add FAB float over the bottom-right of
       every screen. Without this the last two rows sit under them and cannot
       be pressed at all — the send button is exactly where the FAB is. */
    .df-list { padding-bottom: 96px; }
    /* WHERE A HOUSEKEEPING BUTTON BELONGS.
       On the /drafts route this header holds nothing but "Clear blanks" — the
       count moved to the page header — and it was taking a 55px band across
       the top of a phone, above the list it acts on, competing for attention
       with Send. It is a tidy-up you reach for after reading the list, not
       before, so on a phone it follows the list instead of leading it.
       Inside a campaign tab the header carries Rebuild and the count, which
       are genuinely first, so this only applies to the standalone route. */
    .df-head-tail { order: 3; margin-top: calc(var(--s-2) * -1); }
    .df-preview, .df-edit, .df-rownote { margin-left: 0; }
    /* One line of preview on a phone, not two: the body is read in full the
       moment the row is opened, and two lines of it here cost a whole row. */
    .df-preview { -webkit-line-clamp: 1; line-clamp: 1; }
    .df-name { gap: 5px; }
    /* The panel's own count line repeats the route header verbatim
       ("4 ready to send, 1 still to write" / "5 drafts - 1 still blank").
       On a phone that duplication is 40px of the list. */
    .df-sub { display: none; }
  }
</style>
