<script>
  /* CrewDocket read your inbox — the landing hero's assistant, made real.
     It reads the same ranking the thread list sorts by (inboxIntel), says in
     a short checklist what it found, then lines up one card per person who
     needs you: their words, why they're on top, and the one move that fits.
     Every card opens the conversation, where the booking chips, drafts and
     send engine already live. */
  import Icon from '../Icon.svelte';
  import { colorFor, formatPhone } from '../format.js';
  import { initials } from './ui.js';


  let { items = [], total = 0, onOpen = () => {} } = $props();

  let hidden = $state(false);

  const nameOf = (t) => t.matchedName || formatPhone(t.phone) || 'Unknown';

  function ago(t) {
    const ms = t.lastMsgAt?.toMillis?.() ?? 0;
    if (!ms) return '';
    const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
    if (m < 60) return m + 'm';
    const h = Math.round(m / 60);
    if (h < 24) return h + 'h';
    return Math.round(h / 24) + 'd';
  }

  const MOVES = {
    damage:     { tone: 'hot',  why: 'Reported damage',    cta: 'Reply now' },
    complaint:  { tone: 'hot',  why: 'Unhappy',            cta: 'Make it right' },
    cancel:     { tone: 'warn', why: 'Wants to cancel',    cta: 'Save the job' },
    reschedule: { tone: 'warn', why: 'Wants to move it',   cta: 'Pick a new day' },
    eta:        { tone: 'ok',   why: 'Asking when',        cta: 'Send ETA' },
    payment:    { tone: 'ok',   why: 'About payment',      cta: 'Answer' },
    referral:   { tone: 'ok',   why: 'Sent a referral',    cta: 'Say thanks' },
    recurring:  { tone: 'ok',   why: 'Wants it regular',   cta: 'Set up a plan' },
    praise:     { tone: 'ok',   why: 'Happy customer',     cta: 'Ask for a review' }
  };

  function moveFor(it) {
    const f = it.intel?.facts || {};
    const base = MOVES[f.insightKind] || { tone: 'ok', why: 'Waiting on a reply', cta: 'Reply' };
    if (f.bookable && !['damage', 'complaint', 'cancel'].includes(f.insightKind)) {
      return { ...base, why: base.why === 'Waiting on a reply' ? 'Named a time' : base.why, cta: 'Book it' };
    }
    return base;
  }

  const cards = $derived(items.map(it => {
    const move = moveFor(it);
    const owed = it.intel?.facts?.owedLabel;
    return { ...it, move, line: owed ? `${move.why} · owes ${owed}` : move.why };
  }));

  const steps = $derived.by(() => {
    const out = [`Read ${total} conversation${total === 1 ? '' : 's'}`];
    const hot = cards.filter(c => c.move.tone === 'hot').length;
    const book = cards.filter(c => c.move.cta === 'Book it').length;
    const owed = cards.reduce((s, c) => s + (c.intel?.facts?.owed || 0), 0);
    if (hot) out.push(`${hot} need${hot === 1 ? 's' : ''} you first`);
    if (book) out.push(`${book} ready to book`);
    if (owed > 0) out.push(`$${Math.round(owed).toLocaleString()} owed by people waiting`);
    return out;
  });
</script>

{#if cards.length > 0}
  <section class="tri" aria-label="CrewDocket read your inbox">
    <header class="tri-head">
      <span class="tri-badge" aria-hidden="true"><Icon name="sparkle" size={15} /></span>
      <div class="tri-id">
        <p class="tri-title">CrewDocket read your inbox</p>
        <ul class="tri-steps">
          {#each steps as s, i (s)}
            <li style="--d:{i * 90}ms"><Icon name="check" size={12} />{s}</li>
          {/each}
        </ul>
      </div>
      <span class="tri-live"><span class="tri-dot" aria-hidden="true"></span>Live</span>
      <button class="tri-toggle" type="button" aria-expanded={!hidden} onclick={() => (hidden = !hidden)}>
        {hidden ? 'Show' : 'Hide'}
      </button>
    </header>

    {#if !hidden}
      <ol class="tri-rail">
        {#each cards as c, i (c.t.id)}
          <li class="tri-card" data-tone={c.move.tone} style="--d:{120 + i * 70}ms">
            <div class="tri-who">
              <span class="tri-av" style="--av:{colorFor(nameOf(c.t))}">{initials(nameOf(c.t))}</span>
              <div class="tri-name">
                <strong>{nameOf(c.t)}</strong>
                <span>{c.line}</span>
              </div>
              <time class="tri-ago">{ago(c.t)}</time>
            </div>
            <p class="tri-quote">{c.t.lastMsgPreview}</p>
            <button class="tri-cta" type="button" onclick={() => onOpen(c.t.id)}>
              {c.move.cta}<Icon name="arrow-right" size={14} />
            </button>
          </li>
        {/each}
      </ol>
    {/if}
  </section>
{/if}

<style>
  .tri {
    --ink: var(--v2-ink, var(--ink));
    --mut: var(--v2-muted, var(--ink-soft));
    --brand: var(--v2-brand, #0a8f5e);
    --soft: color-mix(in oklab, var(--brand) 12%, white);
    display: flex; flex-direction: column; gap: 14px;
    margin-top: 18px; padding: 16px;
    border: 1px solid color-mix(in oklab, var(--ink) 9%, transparent);
    border-radius: var(--r-lg);
    background: color-mix(in oklab, var(--ink) 3%, white);
  }
  .tri-head { display: flex; align-items: flex-start; gap: 12px; }
  .tri-badge {
    display: grid; place-items: center; flex: none;
    width: 34px; height: 34px; border-radius: var(--r-lg);
    background: var(--soft); color: var(--brand);
  }
  .tri-id { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
  .tri-title { margin: 0; font-size: 15px; font-weight: 700; letter-spacing: -.008em; color: var(--ink); }
  .tri-steps { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 4px 16px; }
  .tri-steps li {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: var(--t-sm); color: var(--mut);
    animation: tri-rise .4s both; animation-delay: var(--d);
  }
  .tri-steps li :global(svg) { color: var(--brand); }
  .tri-live {
    display: inline-flex; align-items: center; gap: 6px; flex: none;
    padding: 3px 9px; border-radius: var(--r-pill);
    background: var(--soft); color: var(--brand);
    font-size: var(--t-xs); font-weight: 600;
  }
  .tri-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--brand); animation: tri-pulse 2s infinite; }
  .tri-toggle {
    flex: none; border: 0; background: none; padding: 3px 4px;
    font: inherit; font-size: var(--t-label); font-weight: 600; color: var(--mut); cursor: pointer;
  }
  .tri-toggle:hover { color: var(--ink); }

  .tri-rail {
    list-style: none; margin: 0; padding: 2px 2px 6px;
    display: grid; grid-auto-flow: column; grid-auto-columns: minmax(260px, 1fr);
    gap: 12px; overflow-x: auto; scroll-snap-type: x mandatory;
    scrollbar-width: none;
  }
  .tri-rail::-webkit-scrollbar { display: none; }
  .tri-card {
    scroll-snap-align: start;
    display: flex; flex-direction: column; gap: 10px;
    padding: 14px; border-radius: var(--r-lg);
    background: white;
    border: 1px solid color-mix(in oklab, var(--ink) 8%, transparent);
    box-shadow: 0 1px 2px rgb(15 23 42 / .05);
    animation: tri-rise .45s both; animation-delay: var(--d);
  }
  .tri-card[data-tone='hot']  { border-color: color-mix(in oklab, var(--stamp-red) 35%, transparent); }
  .tri-card[data-tone='warn'] { border-color: color-mix(in oklab, #d97706 35%, transparent); }
  .tri-who { display: flex; align-items: center; gap: 10px; }
  .tri-av {
    display: grid; place-items: center; flex: none;
    width: 34px; height: 34px; border-radius: 50%;
    background: var(--av); color: white; font-size: var(--t-label); font-weight: 700;
  }
  .tri-name { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.3; }
  .tri-name strong { font-size: 14px; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tri-name span { font-size: var(--t-label); color: var(--mut); }
  .tri-card[data-tone='hot']  .tri-name span { color: var(--stamp-red); }
  .tri-card[data-tone='warn'] .tri-name span { color: var(--rust); }
  .tri-ago { flex: none; font-size: var(--t-label); color: var(--mut); font-variant-numeric: tabular-nums; }
  .tri-quote {
    margin: 0; padding: 9px 12px;
    border-radius: 16px 16px 16px 5px;
    background: color-mix(in oklab, var(--ink) 5%, white);
    font-size: var(--t-sm); line-height: 1.45; color: var(--ink);
    display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  }
  .tri-cta {
    margin-top: auto; align-self: flex-start;
    display: inline-flex; align-items: center; gap: 6px;
    border: 0; border-radius: var(--r-pill); padding: 8px 14px;
    background: var(--ink); color: white;
    font: inherit; font-size: var(--t-sm); font-weight: 600; cursor: pointer;
    transition: transform .15s, background .15s;
  }
  .tri-card[data-tone='ok'] .tri-cta:hover, .tri-cta:hover { background: var(--brand); }
  .tri-cta:active { transform: scale(.97); }
  .tri-cta:focus-visible, .tri-toggle:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }

  @keyframes tri-rise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
  @keyframes tri-pulse { 50% { opacity: .35; } }
  @media (prefers-reduced-motion: reduce) {
    .tri-steps li, .tri-card, .tri-dot { animation: none; }
  }
  @media (max-width: 720px) {
    .tri { padding: 14px; border-radius: var(--r-lg); margin-top: 12px; }
    .tri-live { display: none; }
    /* Phone: a one-glance summary, no sideways carousel. The same people
       sit at the top of the inbox right under this, tagged urgent. */
    .tri-rail { display: none; }
    .tri { padding: 12px 14px; margin-top: 8px; }
    .tri-steps { display: flex; flex-wrap: wrap; gap: 2px 12px; }
    .tri-title { font-size: 15px; }
  }

  @media (min-width: 721px) {
    .tri { gap: 10px; padding: 12px 14px; }
    .tri-card { display: grid; grid-template-columns: 1fr auto; grid-template-areas: "who who" "quote cta"; align-items: center; gap: 8px 10px; padding: 12px; }
    .tri-who { grid-area: who; }
    .tri-quote { grid-area: quote; display: block; white-space: nowrap; text-overflow: ellipsis; min-width: 0; padding: 7px 11px; }
    .tri-cta { grid-area: cta; margin: 0; padding: 7px 12px; }
    .tri-av { width: 30px; height: 30px; font-size: var(--t-xs); }
  }
</style>
