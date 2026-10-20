<script>
  // WIN-BACK — the people who replied STOP, and the two channels that can
  // still reach them.
  //
  // WHY THIS SCREEN EXISTS. On 2026-08-23 a blast went to the whole book by
  // accident and ~20 people replied STOP. That is a CARRIER-level block:
  // Twilio refuses every message to those numbers with error 21610, so no
  // text — not a campaign, not a booking confirmation, not an apology — can
  // reach them from our line again. The ONLY thing that lifts it is the
  // customer texting START themselves.
  //
  // So this panel deliberately offers NO send-text button. It offers the two
  // channels that are not blocked:
  //   CALL  — voice is a different network path entirely, and it is how Sam
  //           already reached ~90% of them.
  //   EMAIL — a different channel from SMS; for an existing customer CASL's
  //           existing-business-relationship covers it. The template carries
  //           the apology, the START instructions and the winter interest
  //           question together, so nobody is contacted twice.
  //
  // Each row keeps a local "done" mark (this device only, on purpose — it is
  // a worklist, not a business record) so a long call session can be worked
  // through without losing the place.
  import { store } from './store.svelte.js';
  import { formatPhone } from './comms.svelte.js';
  import { gmailCompose, EMAIL_TEMPLATES } from './emailTemplates.js';
  import { toast } from './toast.svelte.js';
  import Icon from './Icon.svelte';

  const digits = (p) => String(p || '').replace(/\D/g, '');
  const telHref = (p) => {
    const d = digits(p);
    return d.length === 10 ? '+1' + d : (d ? '+' + d : '');
  };

  // Both books. Opt-out belongs to the NUMBER, so the same person on a client
  // card and a lead card is one row here, keyed by last-10.
  const rows = $derived.by(() => {
    const byPhone = new Map();
    const take = (r, kind) => {
      if (!r?.smsOptOut) return;
      const key = digits(r.phone).slice(-10);
      if (!key) return;
      const prev = byPhone.get(key);
      // Prefer the record that actually has an email — that is the one channel
      // still open, so it decides which card represents this person.
      if (prev && !(!prev.email && r.email)) return;
      byPhone.set(key, {
        key,
        kind,
        id: r.id ?? null,
        name: r.name || 'Unknown',
        phone: r.phone || '',
        email: r.email || '',
        at: r.smsOptOutAt || null
      });
    };
    for (const c of store.clients || []) take(c, 'client');
    for (const l of store.leads || []) take(l, 'lead');
    return [...byPhone.values()].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  });

  const withEmail = $derived(rows.filter((r) => r.email));
  const pendingEmail = $derived(withEmail.filter((r) => !done.has(r.key)));

  let done = $state(new Set());
  const isDone = (k) => done.has(k);
  function toggle(k) {
    const next = new Set(done);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    done = next;
  }

  function emailOne(r) {
    if (!r.email) return;
    gmailCompose({ to: r.email, ...EMAIL_TEMPLATES.winBack({ name: r.name }) });
    if (!isDone(r.key)) toggle(r.key);
  }

  // Opens one Gmail draft per person — deliberately NOT a bulk blind send.
  // Each one is a real apology going to a real person who is owed it, and Sam
  // reads it before it leaves. Capped per press so a popup blocker does not
  // eat the tail of the run silently.
  // `bulkOpening` exists because this runs for THREE AND A HALF SECONDS. Five
  // drafts open 700ms apart, five rows tick themselves done one at a time, and
  // the button that started it stayed fully lit and fully pressable the whole
  // way — so a second press queued five more tabs on top of the first five,
  // and the list appeared to be animating itself for no stated reason. The
  // button now says what is happening and refuses until the run is over.
  let bulkOpening = $state(0);
  function emailAll() {
    if (bulkOpening) return;
    const todo = pendingEmail;
    if (!todo.length) {
      toast.info('Every address here already has a draft opened.');
      return;
    }
    const batch = todo.slice(0, 5);
    bulkOpening = batch.length;
    batch.forEach((r, i) => setTimeout(() => {
      emailOne(r);
      bulkOpening = Math.max(0, bulkOpening - 1);
    }, i * 700));
    if (todo.length > 5) toast.info('Opening 5 drafts. Run it again for the next ' + (todo.length - 5) + '.');
  }
</script>

<div class="wb">
  <div class="wb-head">
    <div>
      <p class="wb-count">
        <strong>{rows.length}</strong>
        {rows.length === 1 ? 'person has' : 'people have'} texts turned off
      </p>
      <p class="wb-sub">
        Their phone is blocked at the carrier, so no text can reach them from your number — only they
        can undo it, by texting <b>START</b> to you. Calling or emailing still works.
      </p>
    </div>
    {#if withEmail.length > 0}
      <button
        class="wb-all"
        type="button"
        disabled={!!bulkOpening}
        aria-live="polite"
        title={bulkOpening ? 'Opening Gmail drafts one at a time — give it a few seconds.' : 'Open a Gmail draft for each person, five at a time'}
        onclick={emailAll}
      >
        <Icon name="mail" size={13} />
        {#if bulkOpening}Opening {bulkOpening}…{:else}Draft an email to each ({pendingEmail.length}){/if}
      </button>
    {/if}
  </div>

  {#if rows.length === 0}
    <p class="wb-empty">Nobody has opted out. Nothing to do here.</p>
  {:else}
    <ul class="wb-list">
      {#each rows as r (r.key)}
        <li class="wb-row" class:is-done={isDone(r.key)}>
          <button
            class="wb-check"
            type="button"
            onclick={() => toggle(r.key)}
            aria-pressed={isDone(r.key)}
            aria-label={isDone(r.key) ? 'Mark not done' : 'Mark done'}
          >
            {#if isDone(r.key)}<Icon name="check" size={13} />{/if}
          </button>
          <span class="wb-who">
            <strong>{r.name}</strong>
            <span class="wb-meta">
              {formatPhone(r.phone) || 'no number'}{r.email ? ' · ' + r.email : ' · no email'}
            </span>
          </span>
          <span class="wb-acts">
            {#if r.phone}
              <a class="wb-btn" href={'tel:' + telHref(r.phone)}><Icon name="phone" size={13} /> Call</a>
            {/if}
            {#if r.email}
              <button class="wb-btn wb-btn-mail" type="button" onclick={() => emailOne(r)}>
                <Icon name="mail" size={13} /> Email
              </button>
            {/if}
          </span>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .wb { display: flex; flex-direction: column; gap: var(--s-3); }
  .wb-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--s-3);
    flex-wrap: wrap;
  }
  .wb-count { margin: 0; font-size: var(--t-sm); color: var(--ink-1); }
  .wb-count strong { color: var(--ink-0); font-variant-numeric: tabular-nums; }
  .wb-sub {
    margin: 4px 0 0;
    font-size: var(--t-xs);
    color: var(--ink-3);
    line-height: 1.5;
    max-width: 62ch;
  }
  .wb-sub b { color: var(--ink-1); }
  .wb-all {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 44px;
    padding: 0 16px;
    border-radius: var(--r-md);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 700;
    cursor: pointer;
    color: var(--ink-1);
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid var(--line-2);
    flex-shrink: 0;
  }
  .wb-all { transition: background-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out); }
  .wb-all:hover { background: rgba(255, 255, 255, 0.07); color: var(--ink-0); }
  /* Draft-apology opens Gmail tabs — a side effect that happens somewhere
     else. On touch there is no hover, so without a pressed fill the only
     on-screen answer to "did that register" is the global 0.85 opacity dip,
     which against a 0.04 background is nothing. Paint on contact
     (transition-duration 0s), ease back out on release. */
  .wb-all:active { transition-duration: 0s; background: rgba(255, 255, 255, 0.12); color: var(--ink-0); }
  .wb-all:disabled { opacity: 0.6; cursor: progress; }
  .wb-empty { font-size: var(--t-sm); color: var(--ink-3); font-style: italic; margin: 0; }
  .wb-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .wb-row {
    display: grid;
    grid-template-columns: 32px minmax(0, 1fr) auto;
    gap: var(--s-3);
    align-items: center;
    padding: 8px 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-sm);
    background: rgba(255, 255, 255, 0.02);
  }
  /* Marking a row done used to be an instant 50% snap of the whole row. On a
     worklist you tick your way down, that reads as the row glitching rather
     than as the mark you just made landing. Opacity only — nothing moves, so
     the rows below never shift under the finger mid-run. */
  .wb-row { transition: opacity var(--d-fast) var(--ease-out), background-color var(--d-fast) var(--ease-out); }
  .wb-row.is-done { opacity: 0.5; }
  .wb-check {
    appearance: none;
    width: 28px;
    height: 28px;
    min-height: 28px;
    border-radius: 50%;
    cursor: pointer;
    border: 1px solid var(--line-2);
    background: rgba(255, 255, 255, 0.03);
    color: var(--green);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    /* The explicit min-height: 28px defeats app.css's touch floor, and the
       phone block below never bumped it — so the per-row done toggle on a
       PHONE-CALL worklist, the control you press once per person while
       holding the phone to your ear, was 28px. The disc stays 28 (it sits in
       a 32px grid column and a 44px circle would shove the name sideways);
       the halo takes the real target to 44 square. Same idiom as .know-x and
       .ts-clear. */
    position: relative;
    transition: background-color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .wb-check::after {
    content: '';
    position: absolute;
    top: 50%; left: 50%;
    width: 44px; height: 44px;
    transform: translate(-50%, -50%);
  }
  /* Done reads at a glance down the column, not as a 13px tick in a dark
     disc — the whole point of this list is working through it and seeing
     where you are. */
  .wb-check[aria-pressed="true"] { background: rgba(255,255,255,0.10); border-color: var(--green); }
  .wb-check:active { transition-duration: 0s; background: rgba(255,255,255,0.14); }
  .wb-who { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .wb-who strong { font-size: var(--t-sm); color: var(--ink-0); font-weight: 700; }
  .wb-meta {
    font-size: var(--t-xs);
    color: var(--ink-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .wb-acts { display: flex; gap: 6px; flex-shrink: 0; }
  .wb-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 44px;
    padding: 0 12px;
    border-radius: var(--r-sm);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 700;
    cursor: pointer;
    text-decoration: none;
    color: var(--ink-1);
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid var(--line-2);
  }
  .wb-btn { transition: background-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out); }
  .wb-btn:hover { background: rgba(255, 255, 255, 0.08); color: var(--ink-0); }
  /* Call is a tel: link and Email opens a Gmail tab — both hand off to
     something OUTSIDE this app, and on a phone the handoff takes a beat. A
     press that paints on contact is the only thing that says the tap landed
     before the other app takes the screen. */
  .wb-btn:active { transition-duration: 0s; background: rgba(255, 255, 255, 0.14); color: var(--ink-0); }
  .wb-btn-mail { color: var(--cwc-cobalt-2); }
  @media (max-width: 560px) {
    .wb-row { grid-template-columns: 32px minmax(0, 1fr); row-gap: 8px; }
    .wb-acts { grid-column: 1 / -1; }
    .wb-btn { flex: 1; justify-content: center; }
  }
</style>
