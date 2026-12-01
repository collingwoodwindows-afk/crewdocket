<script>
  // Hover a value → pencil shows → click to edit → save on blur/Enter,
  // cancel on Escape. Supports text, number, date, time, textarea types.

  import Icon from './Icon.svelte';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import { phoneAsYouType, parseMoney } from './forms.js';

  let {
    value = $bindable(''),
    onsave = null,        // async (newValue) => void; if provided, only commit when this resolves
    type = 'text',        // text | number | date | time | textarea
    placeholder = '',
    format = null,        // optional formatter for display
    inputClass = '',
    children,             // optional snippet for display layout
    minWidth = '60px',
    // What this field IS ("phone", "service address", "rate"). Used for the
    // tooltip ("Edit phone") and — more importantly — for the visually-hidden
    // suffix on the trigger, so a screen reader hears "705-555-0100, edit
    // phone" instead of an unlabelled button that happens to be a number.
    // Optional; without it the affordance still announces, just unnamed.
    label = '',
    // Set false to render as plain text with no edit affordance at all.
    // Callers currently fork the template (`{#if canEdit}<InlineEdit …>{:else}
    // {value}{/if}`) and the two branches drift in padding and formatting;
    // this keeps one element and one formatter. Default true = today's
    // behaviour. Named `editable` rather than `readonly` because the input
    // below already carries a `readonly` attribute for the saving state, and
    // two different readonlys in one file is how bugs get written.
    editable = true
  } = $props();

  // What the display shows when there is nothing stored yet. Split out
  // because the empty case needs to LOOK empty (see `.is-empty`) — the
  // placeholder used to render in the same ink as a real value, so "Add a
  // note" read as a note that said "Add a note".
  const isEmpty = $derived(value == null || value === '');
  const displayText = $derived(
    format ? format(value) : (isEmpty ? (placeholder || '—') : value)
  );
  const editTitle = $derived(label ? `Edit ${label}` : 'Click to edit');
  const srAffordance = $derived(label ? `edit ${label}` : 'editable');

  let editing = $state(false);
  let draft = $state('');
  let inputEl = $state(null);
  let displayEl = $state(null);
  let saving = $state(false);
  // Set when the edit ends by keyboard, so focus lands back on the trigger
  // instead of falling to <body>. Without this, Escape or Enter dropped a
  // keyboard user out of the page entirely — the next Tab restarted from
  // the top of the document, which on a drill means walking the whole
  // header again to get back to the field beside the one you just edited.
  let returnFocus = false;

  function startEdit(e) {
    if (editing || !editable) return;
    // A DRAG THAT SELECTED THE VALUE IS A COPY GESTURE, NOT AN EDIT GESTURE.
    // The displayed value is selectable on pointer devices (see `.ie-value`
    // below) because the things this component renders — a service address,
    // a phone number, a rate, an invoice total — are exactly the things a
    // person copies out of a record. But the mouseup that ends a
    // select-drag also fires a click on this button, so without this guard
    // every attempt to copy an address wiped the selection and opened an
    // input instead: the value LOOKED copyable, and then wasn't.
    //
    // Three conditions, all required, so this can only ever suppress the one
    // gesture it is for:
    //   · `detail > 0` — a real pointer click. Enter/Space on a focused
    //     trigger reports detail 0, so a keyboard user is never blocked by a
    //     stale selection they left in this field earlier;
    //   · a live, non-empty selection;
    //   · one of its ends inside THIS element — a selection anywhere else on
    //     the page must not stop an edit.
    // A second click collapses the selection and opens the editor as always.
    try {
      const sel = (e?.detail > 0) ? window.getSelection?.() : null;
      if (sel && !sel.isCollapsed && sel.toString().trim() && displayEl &&
          (displayEl.contains(sel.anchorNode) || displayEl.contains(sel.focusNode))) return;
    } catch { /* no Selection API — fall through and edit */ }
    draft = value == null ? '' : String(value);
    editing = true;
    queueMicrotask(() => {
      inputEl?.focus();
      if (inputEl?.select) inputEl.select();
    });
  }

  $effect(() => {
    if (!editing && returnFocus) {
      returnFocus = false;
      displayEl?.focus();
    }
  });

  // Live phone-number mask — the shared one from forms.js (identical output
  // to the private copy that used to live here). Stored value remains the
  // formatted string (matches legacy data), so display + edit stay
  // round-trip safe.
  function onInput(e) {
    if (type === 'tel') {
      draft = phoneAsYouType(e.target.value);
    }
  }

  // Numbers render as type="text" + inputmode="decimal": a native number
  // input silently discards a pasted "$1,200" (value reads back "") and the
  // old `Number(draft) || 0` then wrote a literal 0 over a real total. The
  // numeric keypad comes from inputmode; parseMoney does the reading.
  const inputType = $derived(type === 'number' ? 'text' : type);

  async function commit() {
    if (!editing) return;
    // Enter fires commit; so does the blur that Enter's re-render can
    // provoke; so does a second Enter while the first await is still in
    // flight. Every one of those is a duplicate write to Firestore against
    // a field the user edited once. One in-flight save at a time.
    if (saving) return;
    let next = draft;
    if (type === 'number') {
      // allowNegative for parity with the old coercion — nothing in the app
      // legitimately stores a negative here today, but an adjustment field
      // added tomorrow shouldn't find this component silently blocking it.
      const m = parseMoney(draft, { allowNegative: true });
      if (!m.ok) {
        // Same recovery contract as a failed save: say why, keep the edit
        // open, put the cursor back so the fix is one keystroke away —
        // never write a guessed 0 to Firestore.
        toast.error(m.error);
        queueMicrotask(() => inputEl?.focus());
        return;
      }
      if (m.warning) toast.info(m.warning);
      next = m.value;
    }
    if (next === value) { editing = false; return; }
    if (onsave) {
      saving = true;
      try {
        await onsave(next);
        value = next;
        editing = false;
      } catch (e) {
        // Save failed — keep edit mode active so the user can retry, and
        // surface a toast so it's not silent. (Earlier this only logged
        // to console; users had no idea their edit wasn't saved.)
        console.warn('[InlineEdit] save failed', e);
        // `'Save failed: ' + e.message` used to be this line, which on a
        // dropped connection put "Save failed: FirebaseError: [code=
        // unavailable]: Failed to get document because the client is
        // offline." on a phone. The field knows what it IS (`label`), so the
        // sentence can name it — "Couldn't save that address — you're
        // offline. Try again when you have signal." — which is the difference
        // between a message you act on and one you scroll past.
        toast.error(actionFailed(label ? `save that ${label}` : 'save that edit', e));
        // Editing stayed open for the retry — put the cursor back in it, or
        // the "retry" is a field the user has to hunt for and click again.
        queueMicrotask(() => inputEl?.focus());
      } finally {
        saving = false;
      }
    } else {
      value = next;
      editing = false;
    }
  }

  function cancel() {
    editing = false;
    draft = String(value ?? '');
  }

  function onKey(e) {
    if (e.key === 'Enter' && type !== 'textarea') {
      e.preventDefault();
      returnFocus = true;
      commit();
    } else if (e.key === 'Escape') {
      // Stop here. A drill's Escape handler closes the whole panel, so
      // without this an abandoned edit also threw away the drill the user
      // was working in.
      e.preventDefault();
      e.stopPropagation();
      returnFocus = true;
      cancel();
    } else if (e.key === 'Enter' && type === 'textarea' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      returnFocus = true;
      commit();
    }
  }
</script>

{#if !editable}
  <!-- One element, one formatter, no affordance. Same box metrics as the
       trigger below so a row that flips between editable and locked (a paid
       invoice, an archived client) does not jump. -->
  <span class="ie-display ie-static">
    {#if children}
      {@render children?.()}
    {:else}
      <span class="ie-value" class:is-empty={isEmpty} class:multiline={type === 'textarea'}>{displayText}</span>
    {/if}
  </span>
{:else if editing}
  <!-- `title` on the field below is set ONLY while a save is in flight. A
       read-only input at 0.6 opacity with no word is a control that refuses
       input and won't say why; an idle input carrying a permanent tooltip
       would be exactly the noise that teaches people not to hover. -->
  <span class="ie-edit" class:saving>
    {#if type === 'textarea'}
      <textarea
        bind:this={inputEl}
        bind:value={draft}
        class="ie-input ie-textarea {inputClass}"
        rows="3"
        {placeholder}
        readonly={saving}
        aria-busy={saving}
        title={saving ? 'Saving…' : undefined}
        onblur={commit}
        onkeydown={onKey}
      ></textarea>
    {:else}
      <input
        bind:this={inputEl}
        bind:value={draft}
        type={inputType}
        class="ie-input {inputClass}"
        style="min-width: {minWidth}"
        {placeholder}
        inputmode={type === 'number' ? 'decimal' : type === 'tel' ? 'tel' : type === 'email' ? 'email' : undefined}
        autocapitalize={type === 'tel' || type === 'email' || type === 'number' ? 'none' : undefined}
        autocomplete="off"
        enterkeyhint="done"
        readonly={saving}
        aria-busy={saving}
        title={saving ? 'Saving…' : undefined}
        oninput={onInput}
        onblur={commit}
        onkeydown={onKey}
      />
    {/if}
  </span>
{:else}
  <!-- No aria-label here, deliberately. It used to read "Click to edit",
       and aria-label REPLACES the element's content for assistive tech — so
       a client drill announced eleven consecutive buttons all named "Click
       to edit" and never once said the phone number, the address or the
       cadence they contained. The value is the name; `title` carries the
       affordance as a supplement. -->
  <button
    bind:this={displayEl}
    class="ie-display"
    type="button"
    title={editTitle}
    onclick={startEdit}
  >
    {#if children}
      {@render children?.()}
    {:else}
      <span class="ie-value" class:is-empty={isEmpty} class:multiline={type === 'textarea'}>{displayText}</span>
    {/if}
    <span class="ie-pencil" aria-hidden="true"><Icon name="edit" size={11} /></span>
    <!-- The pencil is aria-hidden and `title` is not reliably announced, so
         until now the ONLY thing an assistive-tech user got was a button
         whose name was a phone number — nothing said it opened an editor.
         This appends the affordance to the accessible name without adding a
         word to the screen: "705-555-0100, edit phone". -->
    <span class="sr-only">, {srAffordance}</span>
  </button>
{/if}

<style>
  .ie-display {
    appearance: none;
    background: transparent;
    border: 1px solid transparent;
    color: inherit;
    cursor: text;
    padding: 2px 6px;
    margin: -2px -6px;
    border-radius: var(--r-sm);
    font: inherit;
    text-align: left;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  /* Hover is a POINTER fact. Ungated, `:hover` sticks on iOS after a tap —
     the tapped field keeps its fill and hairline until something else is
     touched, so a drill left a trail of "still active" boxes behind a
     thumb. (app.css's touch block only strips `transform`; a background is
     just as sticky and rather more visible.) */
  @media (hover: hover) {
    .ie-display:hover {
      background: rgba(15, 23, 42, 0.048);
      border-color: var(--line);
    }
  }
  /* Keyboard focus gets the SAME resolution as hover, plus an owned ring.
     Tabbing a drill previously moved a bare global outline across values
     that gave no other sign they had become the active control — and an
     owned rule cannot be knocked out by a consumer's `inputClass` resetting
     `outline`. Offset 1px, not 2: these sit inline in dense <dl> rows and a
     2px halo collided with the value on the line above. */
  .ie-display:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
    background: rgba(15, 23, 42, 0.048);
    border-color: var(--line);
  }
  @media (hover: hover) {
    .ie-static:hover { background: transparent; border-color: transparent; }
  }
  /* A locked value is text, not a control: no cursor change, no hover fill,
     no hit-target growth. It keeps the trigger's box so the two states line
     up in the same <dl>. */
  .ie-static { cursor: default; }
  /* `min-width: 0` so a long value (an email, a full service address) can
     shrink inside the flex row instead of shouldering the pencil out past
     the container's edge — which in a dense drill <dl> pushed the pencil
     under the neighbouring column. */
  .ie-value { display: inline-flex; align-items: baseline; min-width: 0; }
  /* THE CURSOR ALREADY PROMISED THIS. `.ie-display` sets `cursor: text`,
     but it is a <button>, and Blink and WebKit both ship `user-select: none`
     on buttons in their UA stylesheet — so the app has been showing an
     I-beam over a phone number, an address and a rate that could not be
     selected at all. On the pointer devices where selection is a real
     gesture, the VALUE is text; the pencil and the screen-reader affordance
     stay out of the clipboard. Gated to `hover: hover` deliberately: on
     touch, `user-select: text` invites the iOS magnifier under a thumb
     that is trying to open an editor, and the copy path there is the OS
     share sheet, not a drag. `startEdit()` above keeps the click working. */
  @media (hover: hover) {
    .ie-display .ie-value {
      -webkit-user-select: text;
      user-select: text;
    }
  }
  /* An unset field is not a value. This is the placeholder / em-dash case,
     and it used to render in the same ink as real data — so "Add a note"
     read as a note whose text was "Add a note", and "—" read as a rate of
     minus something. */
  .ie-value.is-empty { color: var(--ink-4); }
  /* A note keeps the lines it was written in — "Side gate is open…" and
     "Sold on quote #1001" ran together as one sentence. */
  .ie-value.multiline { display: block; white-space: pre-wrap; overflow-wrap: anywhere; }
  /* THE AFFORDANCE AT REST. This was opacity 0 on any device with a pointer,
     which means the answer to "does it read as editable before you hover?"
     was no — eleven values down a drill's <dl> looked exactly like the
     read-only facts beside them, and the only way to find out which ones
     were live was to sweep the mouse across the panel. A pencil at 0.3 is
     below the noise floor of the surrounding ink-3 labels (it reads as
     texture, not as eleven icons) and above the threshold where you notice
     the column has something in it. Hover still resolves it to 0.75. */
  .ie-pencil {
    font-size: var(--t-xs);
    color: var(--ink-3);
    opacity: 0.3;
    /* Never shrink and never be shrunk THROUGH: with `min-width: 0` on the
       value beside it, an unfixed pencil was the item flex chose to squeeze,
       so a long address rendered an 11px icon at 6px wide. */
    flex: none;
    transition: opacity var(--d-fast) var(--ease-out);
  }
  .ie-display:focus-visible .ie-pencil { opacity: 0.75; }
  @media (hover: hover) {
    .ie-display:hover .ie-pencil { opacity: 0.75; }
  }
  /* Touch has no hover to resolve it, so it sits one step brighter. */
  @media (hover: none), (any-pointer: coarse) {
    .ie-pencil { opacity: 0.4; }
    /* …and make it actually hittable. A 20px-tall inline value is a
       coin-flip with a thumb; every editable field in every drill was one.
       Growing the row (rather than overlaying an invisible 44px pad) keeps
       neighbouring fields from stealing each other's taps in a dense <dl>. */
    .ie-display {
      min-height: 44px;
      padding: 4px 8px;
      margin: 0 -8px;
    }
    /* …but a LOCKED value is not a tap target, and inflating it to 44px just
       pushes the rest of a dense fact list off the screen. */
    .ie-static { min-height: 0; padding: 2px 6px; margin: -2px -6px; }
  }

  .ie-edit { display: inline-flex; max-width: 100%; min-width: 0; }
  .ie-edit.saving { opacity: 0.6; }
  .ie-input {
    background: color-mix(in srgb, var(--accent) 5%, transparent);
    border: 1px solid var(--accent-edge);
    border-radius: var(--r-sm);
    color: var(--ink-0);
    font: inherit;
    padding: 4px 8px;
    outline: none;
    box-shadow: 0 0 0 3px var(--accent-glow);
    /* `minWidth` arrives as an inline style from the caller and there was no
       ceiling to match it, so an editor opened inside a narrow <dl> column
       could be wider than the column — the field a user is typing in was the
       one element on the page hanging past its own container. */
    max-width: 100%;
    min-width: 0;
  }
  /* The focus indicator here is a box-shadow, and forced-colors / Windows
     High Contrast throws box-shadow away — with `outline: none` set two
     lines up, that leaves a focused text field with NO focus indicator at
     all for the users who depend on that mode most. Outlines survive the
     override, so the ring is redrawn as one. */
  @media (forced-colors: active) {
    .ie-input {
      outline: 2px solid Highlight;
      outline-offset: 1px;
    }
  }
  .ie-textarea {
    width: 100%;
    min-height: 60px;
    line-height: 1.45;
    resize: vertical;
  }

  /* iOS zooms the whole viewport when a focused input's text is under 16px,
     and `font: inherit` here inherits 12.5px from the surrounding drill —
     so tapping any inline value punched the page in and left it there. 16px
     is the threshold, not a preference. */
  @media (max-width: 720px) {
    .ie-input {
      font-size: var(--t-md);
      padding: 8px 10px;
      min-height: 44px;
    }
    .ie-textarea { min-height: 88px; }
  }
</style>
