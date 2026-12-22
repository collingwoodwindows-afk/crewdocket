<script>
  import { FIELD_KINDS, maskFor } from './forms.js';

  let {
    label = '',
    value = $bindable(''),
    placeholder = '',
    type = 'text',
    // Semantic field kind — 'phone' | 'email' | 'money' | 'name' | 'postal' |
    // 'address' | … (see FIELD_KINDS in forms.js). One prop picks the whole
    // keyboard/autofill/type attribute set, so "a phone field opens the phone
    // keypad" is decided once instead of remembered at every call site.
    // `type` alone keeps working exactly as before for existing callers;
    // kind wins over type when both are given. kind='money' renders
    // type="text" + inputmode="decimal" — a number input silently discards
    // "$1,200" and hands back "", which is how amounts save as 0.
    kind = null,
    icon = null,
    hint = '',
    error = '',
    // null = "decide for me": explicit caller value > kind preset > a sane
    // per-type default (tel/email/url) > 'off'. The old default was a flat
    // 'off', which is preserved for plain text/search fields.
    autocomplete = null,
    disabled = false,
    ...rest
  } = $props();

  const preset = $derived(kind ? (FIELD_KINDS[kind] || {}) : {});
  const resolvedType = $derived(preset.type || type);
  const acResolved = $derived(
    autocomplete
      ?? preset.autocomplete
      ?? ({ tel: 'tel', email: 'email', url: 'url' })[resolvedType]
      ?? 'off'
  );

  // As-you-type mask (kind='phone' → "(705) 555-1234"). Applied to the BOUND
  // VALUE, not in an input handler, so it cannot lose a race with bind:value's
  // own listener and it also normalises programmatic prefills. Masks are
  // idempotent by contract (forms.js maskFor), so this converges in one pass.
  $effect(() => {
    const mask = kind ? maskFor(kind) : null;
    if (!mask) return;
    const m = mask(value);
    if (m !== value) value = m;
  });

  // Stable per-instance id root. Hint and error text were rendered as loose
  // spans with no programmatic link to the input, so a screen reader read
  // the field and then... nothing. "Amount — invalid entry" only works if
  // the message is wired to the control.
  const uid = $props.id();
  const hintId = `${uid}-hint`;
  const errId = `${uid}-err`;

  // Accessible name. The wrapping <label> covers the normal case, but
  // plenty of call sites render an icon-only search box with no `label`
  // prop — those inputs shipped with no name at all. Fall back to an
  // explicitly-passed aria-label, then to the placeholder (imperfect, but
  // a placeholder-derived name beats an unnamed field). If a caller wires
  // aria-labelledby we stay out of the way entirely.
  const ariaLabel = $derived(
    (label || rest['aria-label'] || rest['aria-labelledby'])
      ? undefined
      : (placeholder || undefined)
  );
  const describedBy = $derived(
    [error ? errId : (hint ? hintId : null), rest['aria-describedby']]
      .filter(Boolean).join(' ') || undefined
  );

  // Sensible mobile-keyboard defaults per type. Callers can still override
  // by passing `inputmode` / `enterkeyhint` / `autocapitalize` as ...rest,
  // and a `kind` preset (which carries the full attribute set from
  // FIELD_KINDS) wins over these type-derived fallbacks. Money fields
  // without a kind should pass `type="text"` + `inputmode="decimal"` since
  // `type="number"` strips `$` — or just use kind="money".
  function defaultsFor(t) {
    switch (t) {
      case 'tel':    return { inputmode: 'tel',     autocapitalize: 'none',  enterkeyhint: 'done' };
      case 'email':  return { inputmode: 'email',   autocapitalize: 'none',  autocorrect: 'off', enterkeyhint: 'done' };
      case 'number': return { inputmode: 'decimal', autocapitalize: 'none',  enterkeyhint: 'done' };
      case 'search': return { inputmode: 'search',  autocapitalize: 'none',  enterkeyhint: 'search' };
      case 'url':    return { inputmode: 'url',     autocapitalize: 'none',  autocorrect: 'off' };
      default:       return {};
    }
  }
  const kbDefaults = $derived.by(() => {
    // type + autocomplete are applied as explicit attributes above/below —
    // spreading them here too would double them up on the element.
    const { type: _t, autocomplete: _a, ...presetAttrs } = preset;
    return { ...defaultsFor(resolvedType), ...presetAttrs };
  });
</script>

<label class="field" class:has-error={!!error} class:is-disabled={disabled}>
  {#if label}<span class="field-label">{label}</span>{/if}
  <span class="field-control">
    {#if icon}<span class="field-ic">{@render icon()}</span>{/if}
    <!-- The aria-* attributes sit AFTER the spreads on purpose so they win,
         and each one folds the caller's value back in (`?? rest[...]`) —
         an attribute after a spread that evaluates to undefined would
         otherwise DELETE what the caller passed. -->
    <input
      type={resolvedType}
      bind:value
      {placeholder}
      autocomplete={acResolved}
      {disabled}
      class="field-input"
      class:with-icon={!!icon}
      {...kbDefaults}
      {...rest}
      aria-label={ariaLabel ?? rest['aria-label']}
      aria-invalid={error ? 'true' : rest['aria-invalid']}
      aria-describedby={describedBy}
    />
  </span>
  {#if error}
    <!-- role="alert" so a validation failure that appears after submit is
         spoken, not silently painted red. Colour alone was carrying the
         error state for anyone who could not see it. -->
    <span id={errId} class="field-msg field-error" role="alert">{error}</span>
  {:else if hint}
    <span id={hintId} class="field-msg field-hint">{hint}</span>
  {/if}
</label>

<style>
  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: 100%;
  }
  .field-label {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    text-transform: none;
    letter-spacing: 0.01em;
  }
  .field-control {
    position: relative;
    display: flex;
    align-items: center;
    /* Recessed well — a dark inset so the field reads as something you type
       INTO, tactile and premium, rather than a flat raised strip. */
    /* Clean field: page-white fill, one hairline, a whisper of lift. The
       old recessed grey well read as disabled next to white cards. */
    min-height: 44px;
    background: var(--bg-0, #fff);
    border: 1px solid var(--line-2);
    border-radius: var(--r-lg);
    box-shadow: 0 1px 1px rgba(15, 23, 42, 0.04);
    transition:
      border-color var(--d-fast) var(--ease-out),
      box-shadow var(--d-fast) var(--ease-out),
      background var(--d-fast) var(--ease-out);
  }
  .field-control:hover { border-color: var(--line-3); }
  /* Focus indicator. The input sets `outline: none` at a specificity Svelte
     scoping pushes above the global `input:focus-visible` rule in app.css,
     so the app-wide 2px ring was being silently cancelled for every
     TextField and all that remained was a 1px border swap plus a 12%-alpha
     wash (~1.7:1 — effectively invisible). The replacement is the same
     vocabulary the rest of the app uses: a solid 2px accent ring, drawn as
     a shadow on the wrapper so the icon and the well are enclosed. */
  .field-control:focus-within {
    border-color: var(--accent);
    background: var(--bg-0, #fff);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent);
  }
  .field.has-error .field-control {
    border-color: var(--negative);
    box-shadow: 0 0 0 3px rgba(221, 122, 110, 0.22);
  }
  /* An invalid field that is also focused keeps the error colour — the
     state that needs fixing outranks the state the cursor is in. */
  .field.has-error .field-control:focus-within {
    border-color: var(--negative);
    background: rgba(221, 122, 110, 0.06);
    box-shadow:
      inset 0 1px 2px rgba(15, 23, 42, 0.132),
      0 0 0 2px var(--negative);
  }
  /* Disabled fields were pixel-identical to enabled ones — the only signal
     was that typing did nothing. Perceivable state, per 1.4.1. */
  .field.is-disabled { cursor: not-allowed; }
  .field.is-disabled .field-control {
    opacity: 0.55;
    background: rgba(15, 23, 42, 0.06);
  }
  .field-input:disabled { cursor: not-allowed; }
  .field-ic {
    position: absolute;
    left: 12px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--ink-2);
    pointer-events: none;
  }
  .field-input {
    flex: 1;
    background: transparent;
    border: none;
    outline: none;
    color: var(--ink-0);
    font: inherit;
    padding: 10px 14px;
    width: 100%;
  }
  .field-input.with-icon { padding-left: 38px; }
  .field-input::placeholder { color: var(--ink-3); }
  .field-msg {
    font-size: var(--t-sm);
    font-weight: 500;
  }
  .field-hint  { color: var(--ink-3); }
  .field-error { color: var(--negative); font-weight: 600; }

  /* iOS zooms the whole viewport when a focused input's text is under 16px,
     and `font: inherit` picks up whatever the surrounding form runs at —
     usually 12–13px. 16px is the threshold, not a preference (same rule
     InlineEdit carries), and 44px keeps the well a real thumb target. */
  @media (max-width: 720px) {
    .field-input {
      font-size: var(--t-md);
      min-height: 44px;
      padding: 10px 14px;
    }
    .field-input.with-icon { padding-left: 38px; }
  }
</style>
