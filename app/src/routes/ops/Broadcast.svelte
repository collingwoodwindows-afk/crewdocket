<script>
  /* ═══ BROADCAST — "can I tell everyone something without a deploy?" ═════
     docs/control-plane.md §3.9.

     THE SEAM ALREADY EXISTS: the product's service worker posts a message to
     every open window and the shell renders a persistent pill. A platform
     notice rides the same channel. Its caveat rides with it, and it is
     printed on this screen rather than remembered: IT ONLY REACHES DEVICES
     WHOSE SERVICE WORKER IS ALIVE. That makes a broadcast a supplement to an
     off-platform status page and never a replacement for one — the outage
     where nobody's app is running is the outage where this reaches nobody.

     ── THE HARD BOUNDARY ───────────────────────────────────────────────────
     A broadcast reaches OPERATORS AND CREW. It can never reach a tenant's
     customer. This is the surface where someone would first be tempted to
     break the covenant — "just tell their customers we're down" is a
     reasonable-sounding sentence and it is the end of the product — so the
     audience is a fixed enum with no free-text recipient anywhere, and this
     console has no path to any send provider at all.

     A broadcast is also an ACTION, so it takes the §5 treatment: a preview of
     exactly what every recipient will see, an audience that must be named
     rather than defaulted, and an audit line written in the same transaction
     as the send. CP-5 owns that transaction and it is not built, so the
     control is disabled with the reason on it.
  */
  import OpsPanel from '../../lib/ops/OpsPanel.svelte';
  import ToneDot from '../../lib/ops/ToneDot.svelte';
  import { registry } from '../../lib/ops/registry.svelte.js';

  let body = $state('');
  let audience = $state('');
  const MAX = 140;

  const AUDIENCES = [
    { key: 'all', label: 'every tenant', note: 'owners and crew, all projects' },
    { key: 'one', label: 'one tenant', note: 'owners and crew of a single business' }
  ];

  const tenantCount = $derived(registry.tenants.length);
  const over = $derived(body.length > MAX);
</script>

<header class="head">
  <p class="ops-eyebrow">operators and crew only</p>
  <h1 class="ops-h1">Broadcast</h1>
  <p class="ops-question">can I tell everyone something without a deploy?</p>
</header>

<div class="ops-stack">
  <OpsPanel title="Compose">
    <div class="fields">
      <fieldset class="fs">
        <legend class="fld-k">audience — must be named, never defaulted</legend>
        <div class="auds">
          {#each AUDIENCES as a (a.key)}
            <label class="aud">
              <input type="radio" name="aud" value={a.key} bind:group={audience} />
              <span class="aud-l">{a.label}</span>
              <span class="aud-n">{a.note}</span>
            </label>
          {/each}
        </div>
      </fieldset>

      <label class="fld">
        <span class="fld-k">message — this is the exact text, there is no template</span>
        <textarea class="inp" rows="3" bind:value={body}
                  placeholder="Texting is delayed for about an hour — jobs and invoices are unaffected."
        ></textarea>
        <span class="counter ops-num" data-over={over || undefined}>{body.length} / {MAX}</span>
      </label>
    </div>

    <div class="act">
      <button class="ops-btn" data-kind="primary" disabled
              title="CP-5 (actions + ops log) is not built — no console action can be taken">
        send broadcast
      </button>
      <span class="why">
        Not wired. Every console action is a server callable that writes its audit line in the
        same transaction; if the log write fails, the action fails. There is no client-side write
        from this console, ever — which is also why this button cannot be made to work locally.
      </span>
    </div>
  </OpsPanel>

  <OpsPanel title="Preview — exactly what they will see">
    <div class="preview">
      <span class="pv-dot"><ToneDot tone="cobalt" /></span>
      <span class="pv-text">{body || 'Your message appears here, in the pill at the top of their app.'}</span>
    </div>
    <p class="note">
      Rendered in the same persistent pill the app already uses for a new-version notice. It is
      dismissible by them and it does not interrupt anything they are doing.
      {#if audience === 'all'}Reaches {tenantCount || 'every'} {tenantCount === 1 ? 'tenant' : 'tenants'} — owners and crew.{/if}
    </p>
  </OpsPanel>

  <OpsPanel title="What a broadcast cannot do" flush>
    <ul class="limits">
      <li class="limit">
        <ToneDot tone="negative" />
        <span><strong>It cannot reach a tenant's customer.</strong> Not by text, not by email, not
        through their thread. The covenant holds at this layer: no control-plane action contacts a
        tenant's customer by any path, and this console has no send surface for one.</span>
      </li>
      <li class="limit">
        <ToneDot tone="warning" />
        <span>It only reaches devices whose service worker is alive. During a total outage that may
        be nobody, so it supplements a status page hosted somewhere this platform is not.</span>
      </li>
      <li class="limit">
        <ToneDot tone="muted" />
        <span>It is editable, not unsendable. Once it has been delivered to an open window it has
        been read; a retraction is a second broadcast.</span>
      </li>
      <li class="limit">
        <ToneDot tone="muted" />
        <span>There is no send to a subset without naming the subset. "Some tenants" is not an
        audience.</span>
      </li>
    </ul>
  </OpsPanel>
</div>

<style>
  .head { margin-bottom: var(--ops-s-5); }

  .fields { display: flex; flex-direction: column; gap: var(--ops-s-4); }
  .fs { border: 0; margin: 0; padding: 0; min-width: 0; }
  .fld { display: flex; flex-direction: column; gap: 6px; position: relative; }
  .fld-k { font-size: var(--ops-t-label); font-weight: 500; color: var(--ops-ink-3); padding: 0; }

  .auds { display: flex; flex-wrap: wrap; gap: var(--ops-s-3); margin-top: 6px; }
  .aud {
    display: inline-flex;
    align-items: baseline;
    gap: var(--ops-s-2);
    padding: 10px var(--ops-s-3);
    border: 1px solid var(--ops-line-2);
    border-radius: var(--ops-r-md);
    min-height: 44px;
    cursor: pointer;
  }
  .aud-l { font-size: var(--ops-t-sm); font-weight: 600; color: var(--ops-ink-1); }
  .aud-n { font-size: var(--ops-t-label); color: var(--ops-ink-4); }

  .inp {
    background: var(--ops-bg-3);
    border: 1px solid var(--ops-line-2);
    border-radius: var(--ops-r-md);
    color: var(--ops-ink-1);
    font-family: inherit;
    font-size: var(--ops-t-sm);
    padding: 10px;
    resize: vertical;
  }
  .inp:focus-visible { outline: 2px solid var(--ops-focus); outline-offset: -1px; }
  @media (max-width: 720px) {
    /* Anything under 16px makes iOS zoom the page on focus, which on this
       screen would zoom past the character counter. */
    .inp { font-size: 16px; }
  }
  .counter { align-self: flex-end; font-size: var(--ops-t-label); color: var(--ops-ink-4); }
  .counter[data-over] { color: var(--ops-negative); }

  .act { display: flex; align-items: flex-start; gap: var(--ops-s-3); margin-top: var(--ops-s-4); flex-wrap: wrap; }
  .why { flex: 1 1 320px; font-size: var(--ops-t-label); color: var(--ops-ink-4); max-width: 86ch; }

  .preview {
    display: flex;
    align-items: center;
    gap: var(--ops-s-2);
    padding: 11px var(--ops-s-3);
    border: 1px solid var(--ops-accent-edge);
    background: var(--ops-accent-fill);
    border-radius: var(--ops-r-pill);
  }
  .pv-dot { display: inline-flex; }
  .pv-text { font-size: var(--ops-t-sm); color: var(--ops-ink-1); min-width: 0; }

  .note { margin: var(--ops-s-3) 0 0; font-size: var(--ops-t-label); color: var(--ops-ink-4); max-width: 92ch; }

  .limits { list-style: none; margin: 0; padding: 0; }
  .limit {
    display: flex;
    align-items: baseline;
    gap: var(--ops-s-2);
    padding: 11px var(--ops-s-4);
    border-bottom: 1px solid var(--ops-line);
    font-size: var(--ops-t-label);
    color: var(--ops-ink-3);
  }
  .limit:last-child { border-bottom: 0; }
  .limit strong { color: var(--ops-ink-1); font-weight: 600; }
</style>
