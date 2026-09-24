<script>
  /* ═══ THE FLEET ROW ═════════════════════════════════════════════════════
     This is the console. Everything else is a follow-up.

     THE TEST IT HAS TO PASS: "a tenant list where Sam has to open each one
     has failed." So the row carries four facts and no more, in a fixed order
     so the eye learns one path down the column:

       WHO      business name · where · seats            (identity)
       PAY      billing state · price · what they cost    (commercial)
       ROOM     health verdict · document against the ceiling · AI against price
       NEEDS ME the top attention phrase, in words, and the second

     The fourth is the one that makes the list scannable, and it is the reason
     `attention()` returns a PHRASE and not just a score: docs/control-plane.md
     §3.1 — "an unexplained ranking is one Sam stops trusting the first time it
     puts a healthy tenant on top."

     ── STALENESS IS THE WHOLE VALUE OF THE SCREEN ────────────────────────────
     A tenant dark for more than 24h renders in a different key entirely: a
     negative leading edge, the verdict replaced by `unknown` rather than the
     `ok` its (stale) numbers would compute to, and EVERY figure dropped to
     ink-4 so a number from three days ago cannot be read as a number from
     now. The row keeps showing those figures because deleting them loses
     information — but it never lets them look current. This is the absence
     rule (§3.1) rendered: MISSING DATA IS THE LOUDEST SIGNAL, NOT THE
     QUIETEST.

     ── WHY THE WHOLE ROW IS AN ANCHOR ───────────────────────────────────────
     Not a div with an onclick: keyboard reachable, middle-clickable into a
     second tab (Sam comparing two tenants is a real motion), and it survives
     a copy-link. The href is computed from the minted `tenantId` only —
     §2.1's rule that no project id appears outside `placement` includes URLs.
  */
  import ToneDot from './ToneDot.svelte';
  import { verdictTone } from './attention.js';
  import { money, moneyShort, microMoney, share, count } from './format.js';

  let { t, attn, supportOpen = false } = $props();

  const name = $derived(t?.identity?.businessName || t?.tenantId || 'unnamed tenant');
  const place = $derived(t?.identity?.timezone
    ? String(t.identity.timezone).split('/').pop().replace(/_/g, ' ')
    : '');
  const seats = $derived(
    typeof t?.health?.seatsActive7d === 'number' ? t.health.seatsActive7d : null
  );
  const stale = $derived(Boolean(attn?.stale));

  const billState = $derived(t?.billing?.state || 'unknown');
  const billTone = $derived(
    billState === 'active' ? 'positive'
      : billState === 'trialing' ? 'cobalt'
      : billState === 'past_due' ? 'negative'
      : billState === 'suspended' || billState === 'cancelled' ? 'negative'
      : ''
  );
  /* "trialing" is a state word, not an English word — but it is the state
     word Stripe uses and the one the registry stores, so renaming it on
     screen would make the console disagree with every other tool Sam opens
     while looking at the same customer. Displayed as written, lowercase. */
  const billLabel = $derived(billState.replace(/_/g, ' '));

  const priceCents = $derived(
    typeof t?.plan?.priceCents === 'number' ? t.plan.priceCents : null
  );

  /* THE AI METER, ON THE ROW AND NOT ON A SUBSCREEN. docs/control-plane.md
     §2.6: readiness §4.3 measured Sonnet with no cap at 34-67% of gross
     revenue on a $89 flat plan, so `aiCostMicros30d` is "a first-class number
     on the tenant ROW, not a detail on a subscreen." Rendered as a SHARE of
     what the tenant pays, because $41 means nothing on its own and "46% of
     price" means everything. */
  const aiCents = $derived(
    typeof t?.usage?.aiCostMicros30d === 'number'
      ? Math.round(t.usage.aiCostMicros30d / 10000)
      : null
  );
  const aiShare = $derived(share(aiCents, priceCents));
  const aiTone = $derived(
    aiShare === null ? '' : aiShare >= 60 ? 'negative' : aiShare >= 40 ? 'warning' : ''
  );

  const docPct = $derived(
    typeof t?.health?.docPct === 'number' ? t.health.docPct : null
  );
  const docTone = $derived(
    docPct === null ? '' : docPct >= 90 ? 'negative' : docPct >= 75 ? 'warning' : ''
  );

  const vTone = $derived(verdictTone(attn?.verdict));
</script>

<a class="tr"
   class:stale
   href="#/ops/t/{t?.tenantId || ''}"
   data-verdict={attn?.verdict}
   aria-label="{name} — {attn?.verdict}{attn?.top ? ', ' + attn.top.phrase : ''}">

  <!-- The one saturated colour permitted on this screen: an open support
       session. §3.1. It is a cobalt dot and nothing else in the list is
       cobalt, so it is findable without being read. -->
  {#if supportOpen}
    <span class="tr-session" title="a support session is open on this tenant">
      <ToneDot tone="cobalt" label="support session open" />
    </span>
  {/if}

  <!-- WHO -->
  <div class="z z-id">
    <span class="tr-name ops-trunc" title={name}>{name}</span>
    <span class="tr-sub ops-trunc">
      {#if place}{place}{/if}
      {#if place && seats !== null}<span class="sep">·</span>{/if}
      {#if seats !== null}<span class="ops-num">{count(seats)}</span> {seats === 1 ? 'seat' : 'seats'}{/if}
      {#if !place && seats === null}<span class="dim">no report yet</span>{/if}
    </span>
  </div>

  <!-- PAY -->
  <div class="z z-pay">
    <span class="ops-pill" data-tone={billTone || undefined}>{billLabel}</span>
    <span class="tr-sub ops-trunc">
      <span class="ops-num">{priceCents === null ? '—' : money(priceCents)}</span>
      {#if priceCents !== null}<span class="unit">/mo</span>{/if}
      {#if aiCents !== null}
        <span class="sep">·</span>
        <span class="ai" data-tone={aiTone || undefined}
              title="AI spend over the last 30 days, against what they pay">
          ai <span class="ops-num">{microMoney(t.usage.aiCostMicros30d)}</span>{#if aiShare !== null}
            <span class="ops-num">{' · '}{Math.round(aiShare)}%</span>{/if}
        </span>
      {/if}
    </span>
  </div>

  <!-- ROOM -->
  <div class="z z-room">
    <span class="tr-verdict">
      <ToneDot tone={vTone} label="health {attn?.verdict}" />
      <span class="v-word" data-tone={vTone}>{attn?.verdict || 'unknown'}</span>
    </span>
    <span class="tr-sub">
      {#if docPct === null}
        <span class="dim">no document reading</span>
      {:else}
        <span class="doc" data-tone={stale ? undefined : (docTone || undefined)}>
          doc <span class="ops-num">{Math.round(docPct)}%</span>
        </span>
        <span class="ops-rail tr-rail" data-tone={stale ? 'muted' : (docTone || undefined)}
              role="img" aria-label="document {Math.round(docPct)} percent of the 1 MiB ceiling">
          <i style="width:{Math.max(0, Math.min(100, docPct))}%"></i>
        </span>
      {/if}
    </span>
  </div>

  <!-- NEEDS ME -->
  <div class="z z-attn">
    <span class="tr-phrase ops-trunc"
          data-tone={attn?.top?.tone || undefined}
          title={attn?.top?.detail || ''}>
      {attn?.top ? attn.top.phrase : 'nothing needs you'}
    </span>
    <span class="tr-sub ops-trunc" title={attn?.second?.detail || ''}>
      {#if attn?.second}{attn.second.phrase}{:else}<span class="dim">no second signal</span>{/if}
    </span>
  </div>

  <span class="tr-chev" aria-hidden="true">›</span>
</a>

<style>
  /* ── The row ────────────────────────────────────────────────────────────
     One height for every row, always. A list whose rows change height cannot
     be scanned, and every text node inside rides a truncation rail to keep
     that promise against a business name of any length. */
  .tr {
    display: grid;
    grid-template-columns:
      minmax(0, 2.3fr) minmax(0, 1.15fr) minmax(0, 1.15fr) minmax(0, 2fr) 12px;
    align-items: center;
    gap: var(--ops-s-4);
    position: relative;
    padding: var(--ops-s-3) var(--ops-s-4);
    border-bottom: 1px solid var(--ops-line);
    text-decoration: none;
    color: inherit;
    /* The leading edge is where state lives: transparent normally, negative
       when dark. 2px so it is visible at a glance down the left margin
       without being a block of colour. */
    border-left: 2px solid transparent;
    transition: background-color var(--ops-fast) var(--ops-ease);
  }
  .tr:last-child { border-bottom: 0; }
  @media (hover: hover) {
    .tr:hover { background-color: rgba(255, 255, 255, 0.035); }
  }
  .tr:active { background-color: rgba(255, 255, 255, 0.05); }
  .tr:focus-visible {
    outline: 2px solid var(--ops-focus);
    outline-offset: -2px;
  }

  .z { display: flex; flex-direction: column; gap: 3px; min-width: 0; }

  .tr-name {
    font-size: var(--ops-t-base);
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--ops-ink-0);
  }
  .tr-sub {
    font-size: var(--ops-t-label);
    font-weight: 500;
    color: var(--ops-ink-3);
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }
  .sep { color: var(--ops-ink-4); }
  .unit { color: var(--ops-ink-4); }
  .dim { color: var(--ops-ink-4); }

  .tr-verdict { display: inline-flex; align-items: center; gap: 6px; }
  .v-word {
    font-size: var(--ops-t-base);
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--ops-ink-1);
  }
  /* The verdict word takes tone; the FIGURES stay ink. Ink-first numbers is
     the product's law (docs/design-language) and it holds here: colour
     belongs on the judgement, not on the measurement. */
  .v-word[data-tone='negative'] { color: var(--ops-negative); }
  .v-word[data-tone='warning'] { color: var(--ops-warning); }
  .v-word[data-tone='positive'] { color: var(--ops-ink-1); }
  .v-word[data-tone='muted'] { color: var(--ops-ink-4); }

  .doc[data-tone='warning'] { color: var(--ops-warning); }
  .doc[data-tone='negative'] { color: var(--ops-negative); }
  .tr-rail { flex: 1 1 auto; min-width: 28px; max-width: 84px; }

  .ai[data-tone='warning'] { color: var(--ops-warning); }
  .ai[data-tone='negative'] { color: var(--ops-negative); }

  .tr-phrase {
    font-size: var(--ops-t-sm);
    font-weight: 500;
    color: var(--ops-ink-1);
  }
  .tr-phrase[data-tone='negative'] { color: var(--ops-negative); }
  .tr-phrase[data-tone='warning'] { color: var(--ops-warning); }

  .tr-session {
    position: absolute;
    left: -1px;
    top: 50%;
    transform: translateY(-50%);
  }

  .tr-chev {
    font-size: var(--ops-t-md);
    color: var(--ops-ink-4);
    line-height: 1;
    justify-self: end;
  }

  /* ── DARK ───────────────────────────────────────────────────────────────
     Not a badge bolted onto a healthy row — a different rendering of the
     whole row. Leading edge in negative, every figure at ink-4, and the
     attention phrase (which for a dark tenant IS "no report · 3d", because
     `attention()` scores absence at 100) in negative. */
  .tr.stale { border-left-color: var(--ops-negative); }
  .tr.stale .tr-name { color: var(--ops-ink-2); }
  .tr.stale .doc,
  .tr.stale .ai,
  .tr.stale .tr-sub,
  .tr.stale .v-word { color: var(--ops-ink-4); }
  .tr.stale .tr-phrase { color: var(--ops-negative); }

  /* ── 960: the chrome breakpoint. Four zones do not fit a tablet column, so
     the two commercial/capacity zones fold under the identity, and the
     attention phrase — the reason he is on this screen — keeps a full-width
     line of its own rather than being the thing that truncates. */
  @media (max-width: 960px) {
    .tr {
      grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr) 12px;
      grid-template-areas:
        'id   pay  chev'
        'room attn attn';
      row-gap: var(--ops-s-2);
      align-items: start;
    }
    .z-id { grid-area: id; }
    .z-pay { grid-area: pay; }
    .z-room { grid-area: room; }
    .z-attn { grid-area: attn; }
    .tr-chev { grid-area: chev; align-self: center; }
  }

  /* ── 720: the phone. Three lines, and the order is the order of the
     question: WHO / WHAT NEEDS ME / THE NUMBERS. §3.1 sketches two lines on
     a phone; the third exists because §2.6 made the AI meter a row-level
     number after that sketch was written, and burying a cost that can reach
     67% of revenue to save 14px of height is the wrong trade.
     Padding is generous rather than tight: the whole row is the tap target
     and it clears 44px on every line count. */
  @media (max-width: 720px) {
    .tr {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas:
        'id   pay'
        'attn attn'
        'room room';
      gap: var(--ops-s-2) var(--ops-s-3);
      padding: var(--ops-s-3);
      min-height: 44px;
    }
    .z-pay { align-items: flex-end; }
    .z-pay .tr-sub { justify-content: flex-end; }
    .tr-chev { display: none; }
    .z-room { flex-direction: row; align-items: center; gap: var(--ops-s-3); flex-wrap: wrap; }
    .z-room .tr-sub { flex: 1 1 120px; }
    .tr-phrase { font-size: var(--ops-t-base); }
    .tr-rail { max-width: none; }
  }
</style>
