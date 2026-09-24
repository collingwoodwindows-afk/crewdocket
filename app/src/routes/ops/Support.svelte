<script>
  /* ═══ SUPPORT — "what am I allowed to see right now, and who said so?" ══
     docs/control-plane.md §3.6 and §4.

     THE DEFAULT STATE OF THIS SCREEN IS EMPTY, AND THAT IS THE FEATURE. With
     no grant open, Sam can see a tenant's registry record, their counts and
     rates, their billing state, his notes and the log — and ZERO rows of
     their data. No client, no job, no invoice, no message, no photo, no name,
     no address, no phone number. The control plane holds no IAM role in any
     tenant project: not Editor, not Viewer, nothing. Access does not exist
     until their owner writes a grant, in their own app, with a clock on it.

     This screen is therefore mostly a REQUEST screen and a RECEIPT screen. It
     cannot open anything by itself, and the UI is built so that its
     powerlessness is legible rather than implied — because "we cannot see
     your data without you saying yes" is a claim a buyer will test, and the
     console is the first place it either holds or does not.

     ── WHAT IS AND IS NOT WIRED ────────────────────────────────────────────
     CP-4 owns the broker, the grant rules and the tenant's consent UI; CP-5
     owns the console's actions and the ops log they write in the same
     transaction. Neither exists. So every control here is rendered DISABLED
     with the reason on it, rather than as a live-looking button that fails
     silently. A support console that appears to have opened a session it did
     not open is worse than one that is obviously unfinished.
  */
  import OpsPanel from '../../lib/ops/OpsPanel.svelte';
  import Empty from '../../lib/ops/Empty.svelte';
  import ToneDot from '../../lib/ops/ToneDot.svelte';
  import { supportState, registry, opsClock } from '../../lib/ops/registry.svelte.js';
  import { tenantMark, shortCodeOf } from '../../lib/ops/mark.js';
  import { ago, until, dateTime } from '../../lib/ops/format.js';

  const open = $derived((supportState.grants || []).filter((g) => g.state === 'open'));
  const waiting = $derived((supportState.requests || []).filter((r) => r.state === 'waiting'));
  const past = $derived((supportState.grants || []).filter((g) => g.state !== 'open'));

  const tenantOf = (id) => registry.tenants.find((t) => t.tenantId === id) || null;

  /* §4.4. Four scopes, because "access" is not one thing. The durations are
     the defaults; the tenant picks from a short list and every extension is a
     NEW consent, never a silent slide. */
  const SCOPES = [
    { key: 'read:diagnostics', opens: 'settings, counts, schema shapes, their last 50 ops-log lines. No customer rows.',
      dur: '2h', note: 'resolves most tickets' },
    { key: 'read:records', opens: 'client, job, invoice and quote rows',
      dur: '2h', note: '' },
    { key: 'read:comms', opens: 'message bodies and threads',
      dur: '30m', note: 'a third party’s words, not the tenant’s — shortest clock, loudest banner' },
    { key: 'write:records', opens: 'corrective writes to records',
      dur: '30m', note: 'separately requested and separately consented, never bundled' }
  ];
</script>

<header class="head">
  <p class="ops-eyebrow">consent with a clock</p>
  <h1 class="ops-h1">Support</h1>
  <p class="ops-question">what am I allowed to see right now, and who said so?</p>
</header>

<div class="ops-stack">

  <!-- ═══ OPEN SESSIONS ══════════════════════════════════════════════════ -->
  <OpsPanel title="Open sessions" tone={open.length ? 'cobalt' : ''}>
    {#if open.length === 0}
      <Empty kind="resting"
             title="nothing is open"
             body="No grant is live, so there is no path from this console into any tenant's data.
                   This is the resting state and it is where this screen spends almost all of its
                   time." />
    {:else}
      <ul class="sess">
        {#each open as g (g.id)}
          {@const t = tenantOf(g.tenantId)}
          {@const mark = tenantMark(g.tenantId)}
          <li class="sess-row">
            <!-- THE TENANT MARK. §4.6 — the one sanctioned deviation from the
                 single-accent law, and it appears here and in the
                 type-to-confirm dialog and nowhere else. It is not
                 decoration: it is the pre-attentive signal that you are in a
                 different book, and the worst failure in this whole design is
                 writing tenant B's fix into tenant A. -->
            <span class="mark" style="color:{mark.color}; background:{mark.dim}; border-color:{mark.edge}">
              {mark.glyph}
            </span>
            <span class="s-main">
              <span class="s-name ops-trunc">{g.tenantName || t?.identity?.businessName || g.tenantId}</span>
              <span class="s-why ops-trunc" title={g.reason}>{g.reason}</span>
            </span>
            <span class="s-scope ops-mono">{g.scope}</span>
            <span class="s-clock ops-num" title={dateTime(g.expiresAt)}>
              {until(g.expiresAt, opsClock.now)} left
            </span>
            <span class="s-counts ops-num">{g.reads ?? 0}r / {g.writes ?? 0}w</span>
            <button class="ops-btn" disabled title="CP-4 (support access) is not built">close</button>
          </li>
        {/each}
      </ul>
      <p class="note">
        Revocation is instant and it is theirs, not yours: the rules read the grant document on
        every single request, so the moment their owner revokes it the next read fails. It does
        not wait for a token to expire.
      </p>
    {/if}
  </OpsPanel>

  <!-- ═══ AWAITING CONSENT ═══════════════════════════════════════════════ -->
  <OpsPanel title="Awaiting their consent" meta={waiting.length ? String(waiting.length) : ''}>
    {#if waiting.length === 0}
      <Empty kind="resting"
             title="nothing is waiting"
             body="A request sits here until their owner — never a crew member — grants or
                   declines it in their own app." />
    {:else}
      <ul class="sess">
        {#each waiting as r (r.id)}
          <li class="sess-row">
            <ToneDot tone="warning" />
            <span class="s-main">
              <span class="s-name ops-trunc">{r.tenantName || r.tenantId}</span>
              <span class="s-why ops-trunc" title={r.reason}>{r.reason}</span>
            </span>
            <span class="s-scope ops-mono">{r.scope}</span>
            <span class="s-clock ops-num">asked {ago(r.requestedAt, opsClock.now)} ago</span>
            <span class="s-counts">{r.requestedHours}h</span>
            <button class="ops-btn" disabled title="CP-4 (support access) is not built">withdraw</button>
          </li>
        {/each}
      </ul>
    {/if}
  </OpsPanel>

  <!-- ═══ REQUEST ════════════════════════════════════════════════════════ -->
  <OpsPanel title="Request access">
    <div class="req">
      <label class="fld">
        <span class="fld-k">tenant</span>
        <select class="inp" disabled>
          <option>— select —</option>
          {#each registry.tenants as t (t.tenantId)}
            <option value={t.tenantId}>{t.identity?.businessName || t.tenantId} · {shortCodeOf(t)}</option>
          {/each}
        </select>
      </label>
      <label class="fld">
        <span class="fld-k">scope</span>
        <select class="inp" disabled>
          {#each SCOPES as s (s.key)}<option value={s.key}>{s.key}</option>{/each}
        </select>
      </label>
      <label class="fld wide">
        <span class="fld-k">reason — they read this before deciding</span>
        <input class="inp" type="text" disabled
               placeholder="invoice totals look wrong on their dashboard" />
      </label>
    </div>
    <div class="req-act">
      <button class="ops-btn" data-kind="primary" disabled
              title="CP-4 (support access, both sides) is not built">
        request access
      </button>
      <span class="disabled-why">
        No action is wired. CP-4 owns the broker and the tenant's consent screen and must ship as
        one piece — separating the consent UI from the enforcement rules is precisely how a gap
        appears between what the tenant was shown and what the token can do.
      </span>
    </div>
  </OpsPanel>

  <!-- ═══ THE SCOPES ═════════════════════════════════════════════════════ -->
  <OpsPanel title="What each scope opens" flush>
    <ul class="scopes">
      {#each SCOPES as s (s.key)}
        <li class="scope">
          <span class="sc-key ops-mono">{s.key}</span>
          <span class="sc-opens">{s.opens}</span>
          <span class="sc-dur ops-num">{s.dur}</span>
          <span class="sc-note">{s.note}</span>
        </li>
      {/each}
    </ul>
    <div class="rules">
      <p class="rule"><ToneDot tone="muted" /> A write scope requires a live read scope for the same
        area. You may not write blind.</p>
      <p class="rule"><ToneDot tone="negative" /> <strong>No scope, at any level, opens a send
        path.</strong> Even under <span class="ops-mono">write:records</span> the rules deny writes
        to threads, campaigns, the chase ladder and the send queues — and this console has no send
        surface to click. The tenant's relationship with their customer is the thing being sold;
        the platform touching it once ends the product.</p>
      <p class="rule"><ToneDot tone="negative" /> No scope can change a tenant's payment identity —
        e-transfer address, Stripe keys, or the business name that prints on a customer's bank
        statement. That is a money-redirection vector and it is not an action at all.</p>
      <p class="rule"><ToneDot tone="muted" /> Every support write stamps the support identity plus
        the grant id and renders in their audit trail as <strong>“CrewDocket support (Sam)”</strong>
        — never as a person inside their business. A write that cannot stamp its grant id fails,
        and there is no fallback path.</p>
      <p class="rule"><ToneDot tone="muted" /> Write sessions are desktop-only, one at a time, and
        require typing the tenant's four-character code. Writing into another business's book
        one-handed in a truck is the failure this design fears most; the friction is the point.</p>
    </div>
  </OpsPanel>

  <!-- ═══ CLOSED SESSIONS ════════════════════════════════════════════════ -->
  <OpsPanel title="Closed sessions" meta={past.length ? String(past.length) : ''}>
    {#if past.length === 0}
      <Empty kind="resting"
             title="no session has ever been opened"
             body="When one is, it lands here and — identically, not as a summary — in the
                   tenant's own permanent support-access history, which Sam cannot delete." />
    {:else}
      <ul class="sess">
        {#each past as g (g.id)}
          <li class="sess-row">
            <ToneDot tone="muted" />
            <span class="s-main">
              <span class="s-name ops-trunc">{g.tenantName || g.tenantId}</span>
              <span class="s-why ops-trunc" title={g.reason}>{g.reason}</span>
            </span>
            <span class="s-scope ops-mono">{g.scope}</span>
            <span class="s-clock ops-num">{ago(g.grantedAt, opsClock.now)} ago</span>
            <span class="s-counts ops-num">{g.reads ?? 0}r / {g.writes ?? 0}w</span>
            <span></span>
          </li>
        {/each}
      </ul>
    {/if}
  </OpsPanel>
</div>

<style>
  .head { margin-bottom: var(--ops-s-5); }

  .sess { list-style: none; margin: 0; padding: 0; }
  .sess-row {
    display: grid;
    grid-template-columns: 26px minmax(0, 2fr) auto auto auto auto;
    align-items: center;
    gap: var(--ops-s-3);
    padding: 10px 0;
    border-bottom: 1px solid var(--ops-line);
  }
  .sess-row:last-child { border-bottom: 0; }
  .s-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .s-name { font-size: var(--ops-t-sm); font-weight: 600; color: var(--ops-ink-0); }
  .s-why { font-size: var(--ops-t-label); color: var(--ops-ink-3); }
  .s-scope { font-size: var(--ops-t-label); color: var(--ops-ink-2); }
  .s-clock, .s-counts { font-size: var(--ops-t-label); color: var(--ops-ink-3); white-space: nowrap; }

  /* The tenant mark — a bordered glyph, sized so it is recognised at the edge
     of vision and never mistaken for a control. */
  .mark {
    width: 26px;
    height: 26px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid;
    border-radius: var(--ops-r-sm);
    font-size: 13px;
    line-height: 1;
  }

  .req {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
    gap: var(--ops-s-3);
  }
  .fld { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .fld.wide { grid-column: 1 / -1; }
  .fld-k { font-size: var(--ops-t-label); font-weight: 500; color: var(--ops-ink-3); }
  .inp {
    background: var(--ops-bg-3);
    border: 1px solid var(--ops-line-2);
    border-radius: var(--ops-r-md);
    color: var(--ops-ink-1);
    font-family: inherit;
    font-size: var(--ops-t-sm);
    padding: 9px 10px;
    min-height: 40px;
  }
  .inp:disabled { opacity: 0.5; cursor: not-allowed; }
  @media (max-width: 720px) {
    /* 16px minimum on a phone or iOS zooms the whole page on focus; 44px
       floor because these are thumb targets. */
    .inp { font-size: 16px; min-height: 44px; }
  }

  .req-act {
    display: flex;
    align-items: flex-start;
    gap: var(--ops-s-3);
    margin-top: var(--ops-s-4);
    flex-wrap: wrap;
  }
  .disabled-why {
    flex: 1 1 320px;
    font-size: var(--ops-t-label);
    color: var(--ops-ink-4);
    max-width: 80ch;
  }

  .scopes { list-style: none; margin: 0; padding: 0; }
  .scope {
    display: grid;
    grid-template-columns: 140px minmax(0, 2fr) 46px minmax(0, 1.4fr);
    gap: var(--ops-s-3);
    align-items: baseline;
    padding: 10px var(--ops-s-4);
    border-bottom: 1px solid var(--ops-line);
  }
  .scope:last-child { border-bottom: 0; }
  .sc-key { font-size: var(--ops-t-label); color: var(--ops-ink-0); }
  .sc-opens { font-size: var(--ops-t-sm); color: var(--ops-ink-2); }
  .sc-dur { font-size: var(--ops-t-label); color: var(--ops-ink-1); }
  .sc-note { font-size: var(--ops-t-label); color: var(--ops-ink-4); }
  @media (max-width: 960px) {
    .scope { grid-template-columns: minmax(0, 1fr) 46px; }
    .sc-key { grid-column: 1 / -1; }
    .sc-note { grid-column: 1 / -1; }
  }

  .rules { padding: var(--ops-s-4); border-top: 1px solid var(--ops-line); }
  .rule {
    display: flex;
    align-items: baseline;
    gap: var(--ops-s-2);
    margin: 0 0 var(--ops-s-3);
    font-size: var(--ops-t-label);
    color: var(--ops-ink-3);
    max-width: 96ch;
  }
  .rule:last-child { margin-bottom: 0; }
  .rule strong { color: var(--ops-ink-1); font-weight: 600; }

  .note {
    margin: var(--ops-s-3) 0 0;
    font-size: var(--ops-t-label);
    color: var(--ops-ink-4);
    max-width: 92ch;
  }
</style>
