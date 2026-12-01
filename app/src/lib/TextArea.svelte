<script>
  let {
    value = $bindable(''),
    placeholder = '',
    rows = 3,
    maxLength = null,
    autoResize = true,
    label = '',
    hint = '',
    error = '',
    disabled = false,
    ...rest
  } = $props();

  let textareaEl;

  function onInput() {
    if (!autoResize || !textareaEl) return;
    textareaEl.style.height = 'auto';
    textareaEl.style.height = (textareaEl.scrollHeight + 2) + 'px';
  }

  $effect(() => {
    // re-fit when value changes from outside. The read of `value` is what
    // makes this effect re-run: without it the effect tracked nothing but
    // the element, fitted once on mount, and a template dropped into the box
    // (or a draft loaded) stayed four rows tall with a scrollbar.
    void value;
    if (autoResize && textareaEl) {
      textareaEl.style.height = 'auto';
      textareaEl.style.height = (textareaEl.scrollHeight + 2) + 'px';
    }
  });
</script>

<label class="field" class:has-error={!!error}>
  {#if label}<span class="field-label">{label}</span>{/if}
  <span class="field-control">
    <textarea
      bind:this={textareaEl}
      bind:value
      {placeholder}
      {rows}
      {disabled}
      maxlength={maxLength || undefined}
      class="field-input"
      class:has-counter={!!maxLength}
      oninput={onInput}
      {...rest}
    ></textarea>
    {#if maxLength}
      <span class="counter" class:warn={value.length > maxLength * 0.85}>{value.length} / {maxLength}</span>
    {/if}
  </span>
  {#if error}
    <span class="field-msg field-error">{error}</span>
  {:else if hint}
    <span class="field-msg field-hint">{hint}</span>
  {/if}
</label>

<style>
  .field { display: flex; flex-direction: column; gap: 6px; width: 100%; }
  .field-label {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    text-transform: none;
    letter-spacing: 0.01em;
  }
  .field-control {
    position: relative;
    display: flex;
    background: var(--bg-0, #fff);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    transition: border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out), box-shadow var(--d-fast) var(--ease-out);
  }
  .field-control:hover { border-color: var(--line-2); }
  .field-control:focus-within { border-color: var(--accent); background: var(--bg-0, #fff); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }
  .field.has-error .field-control { border-color: var(--negative); box-shadow: 0 0 0 3px rgba(248, 113, 113, 0.20); }
  .field-input {
    flex: 1;
    background: transparent;
    border: none;
    outline: none;
    color: var(--ink-0);
    font: inherit;
    padding: 10px 14px;
    resize: none;
    min-height: 60px;
    line-height: 1.45;
  }
  .field-input::placeholder { color: var(--ink-3); }
  /* The counter owns a strip at the foot of the field, so the last line of a
     long message never runs underneath it (it did, behind a translucent
     capsule, as soon as a text filled the box). */
  .field-input.has-counter { padding-bottom: 24px; }
  .counter {
    position: absolute;
    right: 12px;
    bottom: 6px;
    font-size: var(--t-xs);
    /* The app's own figures (tabular), not a code font. */
    font-variant-numeric: tabular-nums;
    color: var(--ink-3);
    pointer-events: none;
  }
  .counter.warn { color: var(--ink-0); font-weight: 600; }
  .field-msg { font-size: var(--t-xs); }
  .field-hint  { color: var(--ink-3); }
  .field-error { color: var(--negative); font-weight: 600; }
</style>
