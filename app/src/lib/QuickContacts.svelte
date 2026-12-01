<script>
  // Shared "phone / SMS / email / map" icon button strip. Lived as inline
  // duplicates in JobRow, Leads cards + list, JobDrill, LeadDrill, ClientDrill.
  //
  // Variants:
  //   variant="circle"  — 28-30px circles (used inline on rows/cards)
  //   variant="pill"    — text+icon pills (used in drill primary action rows)
  //
  // Props:
  //   phone, email, address — drives which icons render
  //   name      — used for aria-labels + tooltips
  //   onTouch   — optional callback fired after tap-to-call/text/email
  //               (skipped for map — opening directions isn't "contact")
  //   showText  — pill variant shows "Text"/"Map" labels when true
  //   size      — icon glyph size in px
  //   stopPropagation — when nested inside a clickable row, prevent the
  //                     row click. Default true.
  import { normalizePhone, formatPhone } from './comms.svelte.js';
  import { mapsUrl } from './maps.js';
  import Icon from './Icon.svelte';

  let {
    phone = '',
    email = '',
    address = '',
    name = '',
    onTouch = null,
    variant = 'circle',
    size = null,
    showText = false,
    stopPropagation = true
  } = $props();

  const e164 = $derived(normalizePhone(phone));
  const mapsHref = $derived(mapsUrl(address));
  const iconSize = $derived(size ?? (variant === 'pill' ? 12 : 13));

  function handleClick(e) {
    if (stopPropagation) e.stopPropagation();
  }
  function touch(e) {
    handleClick(e);
    onTouch?.();
  }
</script>

{#if e164 || email || mapsHref}
  <div class="qc qc-{variant}" onclick={handleClick} role="presentation">
    {#if e164}
      <a
        class="qc-btn qc-phone"
        href={'tel:' + e164}
        onclick={touch}
        aria-label={'Call ' + (name || 'contact')}
        title={'Call ' + formatPhone(phone)}
      ><Icon name="phone" size={iconSize} />{#if variant === 'pill'}<span>{formatPhone(phone)}</span>{/if}</a>
      <a
        class="qc-btn qc-sms"
        href={'sms:' + e164}
        onclick={touch}
        aria-label={'Text ' + (name || 'contact')}
        title={'Text ' + formatPhone(phone)}
      ><Icon name="messages" size={iconSize} />{#if variant === 'pill' && showText}<span>Text</span>{/if}</a>
    {/if}
    {#if email}
      <a
        class="qc-btn qc-mail"
        href={'mailto:' + email}
        onclick={touch}
        aria-label={'Email ' + (name || 'contact')}
        title={'Email ' + email}
      ><Icon name="mail" size={iconSize} />{#if variant === 'pill'}<span class="qc-email">{email}</span>{/if}</a>
    {/if}
    {#if mapsHref}
      <a
        class="qc-btn qc-map"
        href={mapsHref}
        target="_blank"
        rel="noopener noreferrer"
        onclick={handleClick}
        aria-label={'Open ' + (address || 'address') + ' in Google Maps'}
        title={address}
      ><Icon name="map-pin" size={iconSize} />{#if variant === 'pill' && showText}<span>Map</span>{/if}</a>
    {/if}
  </div>
{/if}

<style>
  .qc {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
  }

  /* ─── Circle variant (compact rows/cards) ─── */
  .qc-circle { gap: 4px; flex-wrap: nowrap; }
  .qc-circle .qc-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: rgba(15, 23, 42, 0.048);
    border: 1px solid rgba(15, 23, 42, 0.12);
    color: rgba(15, 23, 42, 0.62);
    text-decoration: none;
    transition: background var(--d-fast) var(--ease-out),
                color var(--d-fast) var(--ease-out),
                border-color var(--d-fast) var(--ease-out),
                transform var(--d-fast) var(--ease-out);
  }
  /* Hover is a MOUSE treatment. iOS applies :hover on tap and leaves it lit
     until the next touch somewhere else, so an ungated hover on a call/text
     button means the last person you texted stays highlighted for the rest of
     the session. Gated, with the :active twin as the touch press answer.
     The cobalt wash is mixed from the token, not the frozen pre-diet neon. */
  @media (hover: hover) {
    .qc-circle .qc-btn:hover {
      background: color-mix(in srgb, var(--accent) 22%, transparent);
      border-color: var(--accent-edge);
      color: var(--cwc-cobalt-2);
      transform: translateY(-1px);
    }
  }
  .qc-circle .qc-btn:active {
    background: color-mix(in srgb, var(--accent) 22%, transparent);
    border-color: var(--accent-edge);
    color: var(--cwc-cobalt-2);
    transform: translateY(0);
  }

  /* ─── Pill variant (drill primary action row) ─── */
  .qc-pill { gap: 8px; }
  .qc-pill .qc-btn {
    appearance: none;
    /* The house control's shape — a rectangle at --r-md — not a capsule.
       Beside "New quote" (a rectangle) these read as a second, rounder
       button family in the same row. */
    background: var(--bg-2);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-1);
    padding: 7px 12px;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    text-decoration: none;
    transition: all var(--d-fast) var(--ease-out);
    white-space: nowrap;
  }
  @media (hover: hover) {
    .qc-pill .qc-btn:hover {
      background: rgba(15, 23, 42, 0.096);
      border-color: var(--line-2);
      color: var(--ink-0);
    }
  }
  .qc-pill .qc-btn:active {
    background: rgba(15, 23, 42, 0.096);
    border-color: var(--line-2);
    color: var(--ink-0);
  }
  .qc-pill .qc-email { max-width: 200px; overflow: hidden; text-overflow: ellipsis; }

  /* ─── Touch ───────────────────────────────────────────────────────────
     These are the call / text / map buttons on a client row. A 28px disc
     (34px on a narrow phone) was under the 44px floor every other control in
     the chassis clears, and this strip sits INSIDE a clickable row — a miss
     doesn't do nothing, it opens the drill instead of dialling. Keyed on
     (hover: none) rather than a width, because a 900px tablet in a van is
     still a thumb. The disc stays 34px on screen; the ::after halo carries
     the hit area to 44 without ballooning the glyph.

     THE HALOS MUST NOT OVERLAP. Call and Text sit 4px apart; two 44px halos
     over 34px discs would collide by 6px and the overlap belongs to whichever
     button paints later — so a tap aimed at Call would text instead. 34px
     disc + 10px gap = exactly 44px of pitch, so each halo owns its own rail
     and nothing else's. */
  @media (hover: none), (any-pointer: coarse) {
    .qc-circle { gap: 10px; }
    /* min-height: 0 — the phone floor (every <a> 44px tall) otherwise beats
       the disc's own height, and a 40px-wide disc drew as a 40×44 oval. */
    .qc-circle .qc-btn { width: 34px; height: 34px; min-height: 0; position: relative; }
    .qc-circle .qc-btn::after { content: ''; position: absolute; inset: -5px; }
    .qc-pill .qc-btn { min-height: 44px; }
  }
</style>
