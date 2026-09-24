<script>
  // The 404 used to be an apology: a big cobalt "404", a sentence about the
  // strangler rebuild, and two buttons that ignored what the person had
  // actually typed. It told them nothing they could use.
  //
  // A not-found page has exactly two jobs:
  //   1. Say WHERE THEY WERE GOING, in their own words, so they can see the
  //      typo themselves.
  //   2. Offer the two or three places they probably meant — ranked against
  //      what they typed, filtered to what their role can even open.
  //
  // Everything here is derived from `route`, so a second bad link re-ranks
  // without a remount.
  import Icon from '../lib/Icon.svelte';
  import { route } from '../lib/router.svelte.js';
  import { isAdminView, canManage } from '../lib/store.svelte.js';

  // The destination table. `aliases` are the words people actually type when
  // they guess a URL or follow a stale link from another tool — "schedule"
  // for Calendar, "customers" for Clients, "billing" for Invoices. They are
  // the highest-signal thing in this file: most 404s here are a right idea
  // under the wrong noun.
  const DESTINATIONS = [
    { path: '/dashboard', label: 'Dashboard', icon: 'dashboard',
      hint: 'Today’s board — the money, the schedule, what needs you',
      aliases: ['home', 'today', 'overview', 'start', 'index', 'main'] },
    { path: '/calendar', label: 'Calendar', icon: 'calendar',
      hint: 'Book and move jobs by day or week',
      aliases: ['schedule', 'scheduling', 'bookings', 'agenda', 'diary', 'week', 'day'] },
    { path: '/jobs', label: 'Jobs', icon: 'jobs',
      hint: 'Every job on the board, by status and crew',
      aliases: ['job', 'work', 'dispatch', 'board', 'visits', 'cleans', 'appointments'] },
    // `need: 'manage'` on the six customer-book routes. Every one of them
    // now bounces a non-manager on mount, and offering a row into a page
    // that immediately throws you out is the "second dead end wearing a
    // helpful face" this file's own filter comment was written about. Jobs
    // and Calendar stay open on purpose — both are scoped to the viewer's
    // own work, which is exactly where a cleaner belongs.
    { path: '/comms', label: 'Comms', icon: 'messages', need: 'manage',
      hint: 'Texts and email, one thread per customer',
      aliases: ['messages', 'message', 'sms', 'texts', 'text', 'inbox', 'chat', 'mail', 'email', 'emails'] },
    { path: '/leads', label: 'Leads', icon: 'leads', need: 'manage',
      hint: 'Inbound enquiries before they become clients',
      aliases: ['lead', 'enquiries', 'inquiries', 'prospects', 'pipeline', 'forms'] },
    { path: '/quotes', label: 'Quotes', icon: 'quote', need: 'manage',
      hint: 'Estimates out the door, and what came back',
      aliases: ['quote', 'estimates', 'estimate', 'proposals', 'bids', 'pricing'] },
    { path: '/clients', label: 'Clients', icon: 'clients', need: 'manage',
      hint: 'The book — every customer, address and history',
      aliases: ['client', 'customers', 'customer', 'contacts', 'book', 'people', 'accounts'] },
    { path: '/invoices', label: 'Invoices', icon: 'invoices', need: 'manage',
      hint: 'The ledger — billed, outstanding, paid',
      aliases: ['invoice', 'billing', 'bills', 'money', 'ar', 'receivables', 'payments', 'paid'] },
    { path: '/commercial', label: 'Commercial', icon: 'building', need: 'manage',
      hint: 'Multi-visit commercial projects',
      aliases: ['projects', 'project', 'contracts', 'buildings', 'sites'] },
    { path: '/my-pay', label: 'My Pay', icon: 'dollar',
      hint: 'What you’ve earned, and what’s still owed to you',
      aliases: ['pay', 'mypay', 'earnings', 'wages', 'paycheck', 'my-money', 'commissions'] },
    { path: '/crew', label: 'Crew', icon: 'crew', need: 'manage',
      hint: 'The team, their jobs and what they’re owed',
      aliases: ['team', 'staff', 'cleaners', 'cleaner', 'employees', 'payroll', 'people'] },
    { path: '/contractors', label: 'Contractors', icon: 'link', need: 'manage',
      hint: 'Subcontractor batches and settlements',
      aliases: ['subs', 'subcontractors', 'contractor', 'vendors', 'batches'] },
    { path: '/admin', label: 'Profit', icon: 'dollar', need: 'admin',
      hint: 'Owner cockpit — revenue, cost and margin',
      aliases: ['profit', 'pnl', 'p-and-l', 'reports', 'analytics', 'owner', 'admin', 'margin'] },
    { path: '/settings', label: 'Settings', icon: 'settings', need: 'admin',
      hint: 'Pricing, tax, pay rates and message templates',
      aliases: ['config', 'preferences', 'options', 'setup', 'account', 'rates'] }
  ];

  // Only offer what this person can actually open. Sending a cleaner to
  // /admin is a second dead end wearing a helpful face — the route guard
  // bounces them straight back out.
  const openToMe = $derived(DESTINATIONS.filter(d =>
    d.need === 'admin' ? isAdminView()
    : d.need === 'manage' ? canManage()
    : true
  ));

  // What they typed, kept verbatim for display and lowercased for matching.
  const attempted = $derived('#' + (route.hash || '/'));
  const segments = $derived(route.segments || []);
  const head = $derived((segments[0] || '').toLowerCase());
  const tail = $derived(segments.slice(1).join('/'));

  // ─── Case 1: a real page with a record id glued on ───────────────────────
  // `#/invoices/1182` is not a route in this app — records open as drills over
  // a list, never as their own URL. Someone pasted a link from another tool or
  // hand-edited the bar. This is the single most useful thing the page can
  // detect, because the destination is certain and only the id is homeless.
  const deepLink = $derived(
    tail ? openToMe.find(d => d.path === '/' + head) || null : null
  );

  // ─── Case 2: rank every destination against what they typed ──────────────
  // Cheap Levenshtein — the strings are one path segment long, and this runs
  // once per bad URL. Normalised to a 0–1 similarity so "invoces" and
  // "invoicing" both land near Invoices without either being a special case.
  function editDistance(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      for (let j = 1; j <= b.length; j++) {
        row[j] = Math.min(
          prev[j] + 1,
          row[j - 1] + 1,
          prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
        );
      }
      prev = row;
    }
    return prev[b.length];
  }
  function similarity(a, b) {
    const longest = Math.max(a.length, b.length);
    if (!longest) return 0;
    return 1 - editDistance(a, b) / longest;
  }

  // Score a destination against one typed token. Every key the destination
  // answers to competes; the best one wins.
  function scoreFor(dest, token) {
    if (!token) return 0;
    const keys = [dest.path.slice(1), dest.label.toLowerCase().replace(/\s+/g, '-'), ...dest.aliases];
    let best = 0;
    for (const k of keys) {
      if (k === token) { best = 1; break; }
      // Containment either way ("invoicelist" → invoice, "inv" → invoices).
      // Guarded at 3 characters: a 1–2 letter fragment matches nearly
      // everything and would rank the table at random.
      if (token.length >= 3 && (k.includes(token) || token.includes(k))) best = Math.max(best, 0.82);
      best = Math.max(best, similarity(k, token));
    }
    return best;
  }

  // The typed path can be several segments of guesswork ("/reports/monthly").
  // Score each segment and keep the strongest — the noun they got closest to
  // is the one that tells us where they were headed.
  const ranked = $derived.by(() => {
    const tokens = segments.map(s => s.toLowerCase()).filter(Boolean);
    if (!tokens.length) return [];
    return openToMe
      .map(d => ({ d, score: Math.max(...tokens.map(t => scoreFor(d, t))) }))
      .filter(x => x.score >= 0.5)
      .sort((a, b) => b.score - a.score)
      .map(x => x.d);
  });

  // When nothing scores, fall back to the three doors this role actually
  // uses — a cleaner's day starts on the calendar, an owner's on the board.
  const fallback = $derived.by(() => {
    const wanted = canManage()
      ? ['/dashboard', '/jobs', '/comms']
      : ['/dashboard', '/calendar', '/my-pay'];
    return wanted
      .map(p => openToMe.find(d => d.path === p))
      .filter(Boolean);
  });

  // Three is the ceiling. A "did you mean" list of nine is a sitemap, and a
  // sitemap is what you show someone when you have no idea.
  const suggestions = $derived.by(() => {
    const picked = [];
    const seen = new Set();
    for (const d of [...(deepLink ? [deepLink] : []), ...ranked, ...fallback]) {
      if (seen.has(d.path)) continue;
      seen.add(d.path);
      picked.push(d);
      if (picked.length === 3) break;
    }
    return picked;
  });

  // Confidence changes the sentence. A ranked hit means we have a real guess;
  // a fallback means we're offering the usual doors and should say so.
  const guessed = $derived(!!deepLink || ranked.length > 0);
</script>

<section class="nf" aria-labelledby="nf-title">
  <span class="eyebrow">Page not found</span>

  <h1 class="nf-title" id="nf-title">
    {#if deepLink}
      <span class="nf-path">{attempted}</span> isn’t a page
    {:else}
      Nothing lives at <span class="nf-path">{attempted}</span>
    {/if}
  </h1>

  <p class="nf-sub">
    {#if deepLink}
      Records don’t get their own address in this app — they open on top of a
      list. Open {deepLink.label} and search for <span class="nf-frag">{tail}</span>.
    {:else if guessed}
      That address doesn’t match any page. Here’s what it looks closest to.
    {:else}
      That address doesn’t match any page, and it isn’t close to one either.
      These are the three you’ll want most.
    {/if}
  </p>

  <nav class="nf-list" aria-label={guessed ? 'Suggested pages' : 'Main pages'}>
    <span class="nf-cap">{guessed ? 'You probably meant' : 'Go to'}</span>
    {#each suggestions as d (d.path)}
      <a class="nf-row" href="#{d.path}">
        <span class="nf-icon" aria-hidden="true"><Icon name={d.icon} size={15} /></span>
        <span class="nf-body">
          <span class="nf-label">{d.label}</span>
          <span class="nf-hint">{d.hint}</span>
        </span>
        <span class="nf-chev" aria-hidden="true"><Icon name="arrow-right" size={14} /></span>
      </a>
    {/each}
  </nav>

  <!-- No footnote to the old app. It serves customers' share links and
       nothing else now — its rules refuse a signed-in crew member — so a
       dead-end page sending them there was a second dead end. -->
</section>

<style>
  /* Open, hairline-ruled, on the canvas. This was a floating card with a
     gradient brand tile, a blue glow and an 80px drop shadow — three things
     the design law forbids, spent on an error page. */
  .nf {
    max-width: 560px;
    padding: var(--s-8) 0 var(--s-7);
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .nf-title {
    margin: var(--s-4) 0 0;
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.02em;
    line-height: 1.25;
    color: var(--ink-0);
    overflow-wrap: anywhere;
  }
  /* The typed address, quoted back in mono so a stray character is visible.
     Cobalt-2 on the canvas reads 7.8:1 — this is text, not a fill. */
  .nf-path {
    font-family: var(--font-mono);
    font-size: 0.86em;
    font-weight: 500;
    letter-spacing: -0.01em;
    color: var(--cwc-cobalt-2);
    overflow-wrap: anywhere;
  }
  .nf-frag {
    font-family: var(--font-mono);
    font-size: 0.94em;
    color: var(--ink-1);
    overflow-wrap: anywhere;
  }

  .nf-sub {
    margin: var(--s-3) 0 var(--s-6);
    color: var(--ink-2);
    font-size: var(--t-sm);
    line-height: 1.55;
    max-width: 52ch;
  }

  .nf-list {
    display: flex;
    flex-direction: column;
    border-top: 1px solid var(--line);
    min-width: 0;
  }
  .nf-cap {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    padding: var(--s-4) 0 var(--s-2);
  }

  /* One row per destination: rail glyph, what it is and what it's for, then
     the chevron that says the row itself is the link. The same three-zone
     row the dashboard's needs-attention rail uses. */
  .nf-row {
    display: grid;
    grid-template-columns: 22px minmax(0, 1fr) 18px;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-3) var(--s-2);
    margin: 0 calc(-1 * var(--s-2));
    min-height: 52px;
    border-top: 1px solid var(--line);
    border-radius: var(--r-md);
    text-decoration: none;
    color: inherit;
    transition: background var(--d-fast) var(--ease-out);
  }
  .nf-row:first-of-type { border-top: none; }
  @media (hover: hover) {
    .nf-row:hover { background: rgba(255,255,255,0.04); }
    /* No hover nudge on the chevron — colour is the affordance. */
    .nf-row:hover .nf-chev { color: var(--ink-1); }
    .nf-row:hover .nf-label { color: var(--ink-0); }
  }
  .nf-row:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
    background: rgba(255,255,255,0.04);
  }

  .nf-icon { color: var(--ink-3); display: inline-flex; justify-content: center; }
  .nf-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .nf-label {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    transition: color var(--d-fast) var(--ease-out);
  }
  /* Truncation rail — one line, then the ellipsis. These hints are fixed
     copy, but the row must never be the thing that widens a phone. */
  .nf-hint {
    font-size: var(--t-xs);
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  .nf-chev {
    color: var(--ink-4);
    display: inline-flex;
    justify-content: flex-end;
    transition: transform var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }

  /* Phone: the hint stops competing for the row's width and the whole row
     clears the 44px touch floor on its own (52px min-height above). */
  @media (max-width: 560px) {
    .nf { padding: var(--s-6) 0 var(--s-6); }
    .nf-title { font-size: var(--t-lg); }
    .nf-hint { white-space: normal; line-height: 1.4; }
  }

  @media (prefers-reduced-motion: reduce) {
    .nf-row, .nf-chev, .nf-label { transition: none; }
    /* The chevron-nudge override that used to sit here has nothing left to
       override — the nudge is gone at every setting. */
  }
</style>
