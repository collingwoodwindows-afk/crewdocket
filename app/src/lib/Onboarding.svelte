<script module>
  // ─── First-run guide ──────────────────────────────────────────────────
  //
  // Two people open this app for the first time and neither is served today:
  //
  //   • A NEW CREW MEMBER handed a phone. Every screen assumes they already
  //     know that a job has to be confirmed, that "done" is a tap, and that
  //     their pay comes off the jobs they closed.
  //   • A BRAND NEW BUSINESS with an empty database — the case that matters
  //     if this is ever sold to another operator. On day one the dashboard is
  //     a wall of $0.00 with a flat chart, and nothing on screen says what to
  //     do first.
  //
  // This teaches the ACTUAL DAILY LOOP, not a feature tour:
  //     add a client → book a job → mark it done → the invoice appears
  //     → text the link → get paid
  //
  // THREE RULES it holds itself to:
  //
  //   1. IT NEVER BLOCKS. No backdrop, no scroll lock, no focus trap, no
  //      modal. It docks in a corner under every dialog in the app (one below
  //      --z-fab), so a drill, a toast, the command palette and the quick-add
  //      sheet all cover it. Escape collapses it; nothing in the app waits on
  //      it. Skipping is one tap and it means what it says.
  //
  //   2. IT NEVER CLAIMS TO KNOW WHAT IT DOESN'T. Four of the five steps have
  //      a real signal in the store — a client exists, a job exists, a job is
  //      done, an invoice is paid — and tick themselves when the work is
  //      genuinely done, in this session or six weeks ago. "You texted the
  //      link" has no signal anywhere in the data, so that step is ticked by
  //      hand and says so, rather than guessing and lying.
  //
  //   3. IT NEVER AMBUSHES A RUNNING BUSINESS. See `autoOpen` below.
  //
  // ─── HOW IT IS TRIGGERED (read this before wiring it up) ───────────────
  //
  // Mount it ONCE, anywhere — it positions itself and decides for itself
  // whether to appear. In App.svelte, next to <QuickAdds />:
  //
  //     import Onboarding from './lib/Onboarding.svelte';
  //     <Onboarding />
  //
  // With no props, `autoOpen` is 'empty-db' and it opens on its own ONLY when
  // ALL of these are true:
  //     • the store has finished loading (loadState === 'ready'), and
  //     • a user is signed in, and
  //     • the workspace has not finished onboarding (see THE GATE below), and
  //     • this user has not dismissed it before on this device.
  // Sam will therefore never see it appear by itself. Not on a slow load, not
  // on a filtered view — the check is on the raw store arrays.
  //
  // The three settings for `autoOpen`:
  //     'empty-db'  (default) brand-new workspace only, as above.
  //     'first-run' also opens once for a crew member who has never dismissed
  //                 it — the "new hire handed a phone" case. Turn this on when
  //                 you're ready for new crew to be greeted. It still never
  //                 fires for a manager on a populated database.
  //     'never'     only ever appears when explicitly asked for.
  //
  // ─── THE GATE: a row count is the wrong proxy for a new business ───────
  //
  // This used to open only when clients, jobs AND invoices were all zero. That
  // was exactly right while there was one business — it is wrong for a tenant.
  // The first thing every operator does on day one is import a customer list,
  // and the moment `clients.length` is 340 a row-count gate decides the person
  // who has never seen the product does not need the guide.
  //
  // So the gate is `tenant.onboarding.completedAt` — a fact the workspace
  // states about itself — and the row count is only the FALLBACK for the world
  // we are in today, where no tenant document exists yet. `tenantOnboarding()`
  // below probes for the record defensively and returns null until whoever
  // owns provisioning publishes one; null means "behave exactly as before".
  // Nothing here ever writes it.
  //
  // ─── THE DOOR ─────────────────────────────────────────────────────────
  //
  // The explicit "Show me around" entry, from anywhere, no import needed:
  //
  //     window.dispatchEvent(new CustomEvent('onboarding:open'))
  //
  // It clears a previous dismissal and opens the guide, whatever `autoOpen`
  // says and whatever the database looks like. THREE CALLERS ARE WIRED — the
  // event had none for its whole life, which meant one tap on "Don't show this
  // again" deleted the only guidance in the product, per device, forever:
  //     • routes/Settings.svelte — the "Show me around" row in the header panel
  //     • lib/CommandPalette.svelte — the `a:onboarding` action
  //     • lib/KeyboardHelp.svelte — the footer link on the ? sheet
  // If you add a fourth, dispatch the event; do not reach into this component.

  const STORAGE_PREFIX = 'v2.onboarding.';
  export const ONBOARDING_EVENT = 'onboarding:open';

  function keyFor(uid) {
    return STORAGE_PREFIX + (uid || 'anon');
  }

  export function readOnboarding(uid) {
    try {
      const raw = localStorage.getItem(keyFor(uid));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) { return null; }
  }

  export function writeOnboarding(uid, value) {
    try { localStorage.setItem(keyFor(uid), JSON.stringify(value)); } catch (_) {}
  }

  export function isOnboardingDismissed(uid) {
    return readOnboarding(uid)?.state === 'dismissed';
  }

  // Wipe the record so the guide behaves like a first run again. Used by the
  // "Show me around" entry point below.
  export function resetOnboarding(uid) {
    try { localStorage.removeItem(keyFor(uid)); } catch (_) {}
  }

  // Convenience for callers that would rather not hand-roll the CustomEvent.
  export function openOnboarding() {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent(ONBOARDING_EVENT));
  }

  // ─── STEP 0, AS A PURE FUNCTION ───────────────────────────────────────
  //
  // THE DEFECT THIS EXISTS TO CLOSE, and it is the prime directive's own
  // failure mode written into the first-run guide:
  //
  //   check: () => { const n = businessName(); return { done: !!n } }
  //
  // `businessName()` is a RESOLVER WITH A COMPILED FALLBACK. With an empty
  // settings map it returns 'the first business' — Sam's real
  // business (`business.js` TENANT_REQUIRED.name). So on a brand-new tenant's
  // very first paint the guide ticked "Make it yours" GREEN and printed
  // "Signing off as the first business" as the proof. A stranger's
  // day-one checklist told them their identity was already correct while
  // every quote and invoice they were about to send carried another
  // company's name, in another town, in another trade.
  //
  // The fix is to ask a different question. `businessName()` answers "does a
  // name resolve", which is always yes. `tenantIdentityGaps()` answers "has
  // the OPERATOR answered this", which is the question the step is actually
  // about — and that function was built for exactly this caller: its own
  // header says it is "the machine-readable form of the danger, so an
  // onboarding checklist ... can ask the question".
  //
  // Kept pure and exported so `v2/scripts/front-door.test.mjs` can assert it
  // without a store, a DOM, or a Firebase project.
  //
  // `done` is anchored to the TRADING NAME alone, and the residue it reports
  // is only ever the MONEY and LEGAL tiers. That is deliberate on both counts.
  //
  // There are twenty unanswered fields on a brand-new workspace and most of
  // them are latitude, region code and service area. A day-one step that will
  // not close until an operator has typed a longitude is a step people learn
  // to ignore, and "12 more to set" is the kind of nag Sam's own law rules
  // out: a field that can be filled in later is a field that is not on the
  // first screen.
  //
  // Two of them cannot wait, and they are the prime directive itself:
  //   money  · etransferEmail — the address a customer sends money TO. Left
  //            unset, the operator's invoice tells their customer to pay Sam.
  //   legal  · legalName + businessNumber — the selling corporation and the
  //            tax number on the letterhead. Left unset, the operator bills
  //            under another company's registration.
  // Everything else is cosmetic by comparison and belongs in Settings.
  //
  // ── THE HOUSE IS THE DEFAULT ──────────────────────────────────────────
  // Every compiled fallback in `business.js` is the house's own real, current
  // identity — not a placeholder. So "you left the e-transfer address unset"
  // means the money goes to someone else ONLY for an operator who is not the
  // house. For the house itself the fallback is correct, and telling Sam his
  // customers would pay a stranger is simply false.
  //
  // The discriminator is whether the operator ANSWERED the trading name with
  // something other than the compiled one. Answered-and-different is the only
  // state in which the unset money and legal fields are provably pointing at
  // the wrong party, and it is the only state that gets the hard sentence.
  //
  // ── "STILL THE BUILT-IN DEFAULT" IS ONLY TRUE ON A BUILD THAT HAS ONE ──
  //
  // Every sentence below used to assert that an unanswered field is "still the
  // built-in default", and that an unset e-transfer address means "a customer
  // paying an invoice today would send the money to someone else". On the
  // house's own install both are exactly true and they are the whole point of
  // this step.
  //
  // On a WHITE-LABEL build they are both false, and measurably so: business.js
  // `customerFacingField()` hands the compiled literal to the house install and
  // '' to everybody else, so on `--mode crewdocket` `businessName()`,
  // `etransferEmail()` and the rest resolve to EMPTY, not to one town's.
  // Nothing is defaulted, so nothing prints, and `paymentLine()` drops to its
  // cash-or-cheque sentence rather than naming a stranger's inbox.
  //
  // Telling a brand-new operator that their customer's money is about to reach
  // someone else — on the first screen of the first session, when it is not
  // true — is the same class of mistake as the green tick this function was
  // written to remove, pointed the other way. So the caller states whether the
  // compiled defaults can actually reach a document on THIS build, and the two
  // families of sentence are kept apart.
  //
  // WITH NO CALLER OPINION IT INFERS, from the two arguments it already has.
  // `name` is `businessName()`, which is itself a customer-facing resolver — so
  // an UNANSWERED trading name that still comes back non-empty is proof that
  // the compiled fallback is live on this build, and one that comes back ''
  // is proof that it is not. When the name HAS been answered there is nothing
  // to infer from and it assumes the defaults reach, which is the cautious
  // side: the sentence that choice selects is the one about money.
  //
  // Either way an explicit `compiledDefaultsReach` wins, and every assertion in
  // front-door.test.mjs (which passes three arguments) keeps its exact strings.
  //
  // @param {ReadonlyArray<{key:string,severity:string}>} gaps  tenantIdentityGaps()
  // @param {string} name                                       businessName()
  // @param {string} [houseName]     BUSINESS_DEFAULTS.name — the compiled one
  // @param {{compiledDefaultsReach?: boolean}} [opts]  isHouseBuild(), named
  // @returns {{done:boolean, note:string, readout:string}}
  export function identityStepState(gaps, name, houseName, opts = {}) {
    const list = Array.isArray(gaps) ? gaps : [];
    const has = (k) => list.some((g) => g && g.key === k);
    const norm = (v) => String(v ?? '').trim().toLowerCase();
    const nameUnset = has('name');
    const label = String(name || '').trim();
    // Defensive about the whole options object, not just the key — this runs
    // inside the guide that renders over the dashboard.
    const stated = (opts && typeof opts === 'object') ? opts.compiledDefaultsReach : undefined;
    const reach = typeof stated === 'boolean' ? stated : (nameUnset ? !!label : true);

    // Answered the name, and answered it with the house's own. Then this IS
    // the house, the compiled money and legal values are its own, and there is
    // nothing to warn about.
    const isHouse = !nameUnset && !!houseName && norm(label) === norm(houseName);
    const blocking = isHouse
      ? []
      : list.filter((g) => g && (g.severity === 'money' || g.severity === 'legal'));
    const payUnset = !isHouse && has('etransferEmail');

    if (nameUnset) {
      return {
        done: false,
        note: '',
        readout: payUnset
          // The two worst defaults in one sentence, because they travel
          // together on exactly one piece of paper: the invoice.
          ? (reach
              ? 'Your business name and the e-transfer address a customer pays are both still the built-in defaults. Both print on every invoice you send.'
              : 'You haven’t set your business name or the e-transfer address a customer pays. Both belong on every invoice you send.')
          : (reach
              ? 'Your business name is still the built-in default — it is what prints on every quote and invoice you send.'
              : 'You haven’t set your business name yet — it is what prints on every quote and invoice you send.')
      };
    }
    if (payUnset) {
      return {
        done: true,
        note: reach
          ? `Signing off as ${label} · payment details still default`
          : `Signing off as ${label} · no payment details yet`,
        readout: reach
          ? 'Your e-transfer address is still the built-in default. A customer paying an invoice today would send the money to someone else.'
          : 'You haven’t set an e-transfer address, so an invoice you send today asks the customer to reply for payment details instead of naming one.'
      };
    }
    if (blocking.length > 0) {
      return {
        done: true,
        note: reach
          ? `Signing off as ${label} · business number still default`
          : `Signing off as ${label} · no business number yet`,
        readout: `${blocking.length} legal field${blocking.length === 1 ? '' : 's'} — the registered name and number printed on your letterhead — ${reach ? 'still carry the built-in defaults.' : 'are still blank.'}`
      };
    }
    return { done: true, note: `Signing off as ${label}`, readout: '' };
  }
</script>

<script>
  import Icon from './Icon.svelte';
  import { store, canManage, scopedJobs } from './store.svelte.js';
  import { isJobDone, isInvoicePaid, newDocumentTax } from './pay.js';
  import { businessName, tenantIdentityGaps, BUSINESS_DEFAULTS, taxLabel, region } from './business.js';
  // A namespace import for the trade layer, because of a test-harness
  // constraint: front-door.test.mjs compiles this component against a stub
  // table and rewrites any unlisted specifier to something unresolvable, so a
  // NEW dependency here fails that suite loudly. `trades.js` is on the list;
  // `settings.svelte.js` is not, which is why the offer check below reads the
  // house-build flag rather than asking the manifest directly.
  import * as tradesModule from './trades.js';
  import { livePriceBook } from './catalog.js';
  import { untrack } from 'svelte';
  import { route } from './router.svelte.js';
  import { guide } from './guideState.svelte.js';
  import { openJob, openInvoice } from './drills.svelte.js';

  let { autoOpen = 'empty-db' } = $props();

  // ─── The workspace's own account of its onboarding ────────────────────
  // Reads `tenant.onboarding` wherever the provisioning layer lands it, and
  // returns null when there is no such record — which is every workspace
  // today. A null answer sends the gate back to the row-count fallback, so
  // this function existing changes nothing about the current business.
  //
  // It is deliberately strict about what counts: a bare object named
  // `onboarding` is not enough, it has to carry one of the two keys the
  // contract names (`startedAt` / `completedAt`). An unrelated blob that
  // happens to share the name can never silently take over the gate.
  const ONBOARDING_RECORD_PATHS = [
    () => store.tenant?.onboarding,
    () => store.workspace?.onboarding,
    () => store.raw?.tenant?.onboarding,
    () => store.raw?.workspace?.onboarding,
    () => store.settings?.onboarding,
    () => store.raw?.onboarding
  ];
  function tenantOnboarding() {
    for (const read of ONBOARDING_RECORD_PATHS) {
      let v;
      try { v = read(); } catch (_) { continue; }
      if (v && typeof v === 'object' && !Array.isArray(v) &&
          ('completedAt' in v || 'startedAt' in v)) return v;
    }
    return null;
  }

  // 'unknown' → not decided yet (renders nothing)
  // 'open'    → the full guide
  // 'min'     → collapsed to one row, still resumable
  // 'hidden'  → dismissed, gone until something asks for it by name
  let phase = $state('unknown');
  let expanded = $state(0);
  // Steps with no signal in the data, ticked by hand. Persisted so a reload
  // doesn't un-tick work the person actually did.
  let manual = $state([]);

  const uid = $derived(store.currentUser?.uid || null);
  const managing = $derived(canManage());

  // Step 0's live read, wrapped. `tenantIdentityGaps()` needs the settings
  // reader `main.js` installs at admin boot; this component only ever renders
  // inside the authed app, so it is always there — but a guide that can throw
  // is a guide that can take the dashboard down with it, so an uninstalled
  // reader or a malformed settings map degrades to exactly the behaviour this
  // step had before: the resolver answers, and the step closes.
  //
  // No business ever inherits compiled identity (business.js), so a field is
  // either the owner's own value or blank — never "still the built-in default".
  function defaultsReach() {
    return false;
  }
  // The tax the next quote adds, and where the business is — signup guessed
  // the province from the browser, so the guess is said out loud here, on the
  // step about what prints on every document.
  function taxNote() {
    try {
      const { hstRate, includeHst } = newDocumentTax();
      if (!includeHst) return 'no tax added';
      const pct = Math.round(hstRate * 100000) / 1000;
      const where = region();
      return `${pct}% ${taxLabel()}${where ? ` (${where})` : ''}`;
    } catch (_) { return ''; }
  }

  function identityStep() {
    const reach = defaultsReach();
    try {
      const state = identityStepState(tenantIdentityGaps(), businessName(), BUSINESS_DEFAULTS?.name,
        { compiledDefaultsReach: reach });
      const tax = state.done ? taxNote() : '';
      return tax ? { ...state, note: `${state.note} · ${tax}` } : state;
    } catch (_) {
      // THE LEAK THIS BRANCH USED TO BE. It read:
      //
      //   const n = businessName();
      //   return { done: !!n, note: n ? `Signing off as ${n}` : '', readout: '' };
      //
      // which is the EXACT defect the module block above spends forty lines
      // explaining, reintroduced inside the catch that was supposed to be the
      // safe path. `businessName()` is a resolver with a compiled fallback, so
      // on any workspace that has not saved a name it returns the house's own
      // — and a stranger's day-one checklist ticked green reading "Signing off
      // as the first business". The one place a failure must not
      // invent an answer is the step whose entire job is asking whose name
      // goes on the invoice.
      //
      // So the fallback fails OPEN instead: the step stays unticked and says
      // only what is certainly true — nobody has confirmed this yet. Worst
      // case an operator who HAS set their name sees one extra unticked step
      // and opens Settings to find it already correct. That costs them a tap.
      // The old branch cost someone else's customer a payment.
      return {
        done: false,
        note: '',
        readout: 'Check the name, number and e-transfer address on your invoices — this guide couldn’t read them just now.'
      };
    }
  }

  // ─── The two tracks ───────────────────────────────────────────────────
  // An owner is learning how money moves through the app. A cleaner is
  // learning what their phone wants from them on a Tuesday. Same component,
  // two entirely different sets of five minutes.
  //
  // `check` reads the raw store and returns { done, note } — `note` is the
  // honest one-line readout of what the app can actually see. A step with no
  // `check` is ticked by hand.
  function pricesLine() {
    const trade = typeof tradesModule.tradeName === 'function' ? String(tradesModule.tradeName() || '') : '';
    // Once some are priced, say how many are left — "with no prices yet" over
    // a book with prices in it was the guide not looking.
    const book = livePriceBook();
    const priced = book.filter((r) => r.priced).length;
    const left = book.length - priced;
    if (priced > 0 && left > 0) {
      return `${left} of your ${book.length} services still ${left === 1 ? 'has' : 'have'} no price. Put in what you charge, or remove the ones you don't sell — the price fills in on every quote and invoice.`;
    }
    const what = trade ? `Your ${trade.toLowerCase()} services are` : 'Your services are';
    return `${what} already in the price book, with no prices yet. Put in what you charge and remove what you don't sell — the price fills in on every quote and invoice.`;
  }

  const OWNER_STEPS = [
    {
      // Step 0. Everything below this line produces a document with a name on
      // it, and this is the step that decides whose name.
      //
      // It ticks off whether the OPERATOR ANSWERED, not off whether a name
      // resolves — those are different questions and only the first one is
      // true. See `identityStepState` in the module block for the whole
      // argument; the short version is that `businessName()` never returns
      // empty, so the old check greeted every brand-new tenant with a green
      // tick reading "Signing off as the first business".
      id: 'yours',
      label: 'Make it yours',
      line: 'Your business name, your number, your e-transfer address. These three print on every quote and invoice a customer opens, so they are worth the two minutes before you send the first one.',
      action: { label: 'Open business details', href: '#/settings?s=set-business' },
      check: () => identityStep(),
      readout: () => identityStep().readout
    },
    {
      // Step 1. Signup already picked the trade and put its services in the
      // price book — unpriced. Nothing can go on a quote until they carry the
      // owner's numbers, so this is the first real job, one tap from here.
      // Done when every service still in the book has a price: the ones this
      // business doesn't sell are removed, not left at $0.
      id: 'prices',
      label: 'Set your prices',
      get line() { return pricesLine(); },
      action: { label: 'Set prices', href: '#/settings?s=set-pricebook' },
      check: () => {
        const book = livePriceBook();
        const priced = book.filter((r) => r.priced).length;
        if (book.length === 0) return { done: false, note: '' };
        if (priced === book.length) return { done: true, note: book.length === 1 ? '1 service priced' : `${book.length} services priced` };
        // Priced what they sell and booked work on it: the step has done its
        // job. Requiring all twelve starter services kept the guide parked on
        // "Set your prices" after the first job was done and invoiced.
        if (priced > 0 && store.jobs.length > 0) return { done: true, note: `${priced} of ${book.length} priced` };
        return { done: false, note: priced > 0 ? `${priced} of ${book.length} priced` : '' };
      }
    },
    {
      id: 'client',
      label: 'Add your first client',
      line: 'Name, phone, address. That is the whole record — every job, invoice and text hangs off it, so you never type an address twice.',
      action: { label: 'New client', event: 'quickadd:client' },
      // Most businesses arrive with a list already (a spreadsheet, Jobber…).
      alt: { label: 'Import your list', href: '#/clients?import=1' },
      check: () => {
        const n = store.clients.length;
        return { done: n > 0, note: n === 1 ? '1 client in the book' : `${n} clients in the book` };
      }
    },
    {
      id: 'job',
      label: 'Book a job',
      line: 'Pick the client, pick a day, set the price. It lands on the calendar, on the crew’s phones and in today’s numbers at the same time.',
      action: { label: 'Schedule a job', event: 'quickadd:job' },
      check: () => {
        const n = store.jobs.length;
        return { done: n > 0, note: n === 1 ? '1 job booked' : `${n} jobs booked` };
      }
    },
    {
      id: 'done',
      label: 'Mark it done',
      line: 'When the work is finished, open the job and mark it done. That one tap is what closes the day — it also writes the invoice, so you never bill from memory.',
      // With one job on the books, the button opens THAT job — "Open jobs"
      // was a list of one to tap through.
      get action() {
        const open = store.jobs.filter((j) => !isJobDone(j));
        return open.length === 1
          ? { label: 'Open the job', run: () => openJob(open[0].id) }
          : { label: 'Open jobs', href: '#/jobs' };
      },
      check: () => {
        const n = store.jobs.filter(isJobDone).length;
        return { done: n > 0, note: n === 1 ? '1 job wrapped' : `${n} jobs wrapped` };
      }
    },
    {
      id: 'send',
      label: 'Send the invoice',
      line: 'The finished job already wrote the invoice. Open it and send it — the customer gets a page with the total and how to pay you.',
      get action() {
        const waiting = store.invoices.filter((i) => !isInvoicePaid(i) && !i.sentAt);
        return waiting.length === 1
          ? { label: 'Open the invoice', run: () => openInvoice(waiting[0].id) }
          : { label: 'Open invoices', href: '#/invoices' };
      },
      // No signal exists for "a link was texted" — the app doesn't record it.
      // So this one is honest about being a manual tick…
      check: null,
      // …except that a PAID invoice settles it: the link existed to get that
      // money, and a customer who paid cash on the spot needed no link. It sat
      // unticked under "Get paid ✓", saying an invoice was "waiting to go out".
      settled: () => {
        // Sent (texted, emailed or link copied — store.markInvoiceSent) or paid.
        const sent = store.invoices.filter((i) => i.sentAt).length;
        if (sent > 0) return sent === 1 ? '1 invoice sent' : `${sent} invoices sent`;
        const n = store.invoices.filter(isInvoicePaid).length;
        return n > 0 ? (n === 1 ? 'Paid — 1 invoice settled' : `Paid — ${n} invoices settled`) : '';
      },
      readout: () => {
        if (!store.invoices.length) return 'No invoice yet — finish a job and one appears here.';
        const n = store.invoices.filter((i) => !isInvoicePaid(i)).length;
        return n === 1 ? '1 invoice is waiting to go out.' : `${n} invoices are waiting to go out.`;
      }
    },
    {
      id: 'paid',
      label: 'Get paid',
      line: 'When the money lands, log it on the invoice. That is the whole loop closed — the dashboard, the profit page and crew pay all read from this one mark.',
      get action() {
        const owing = store.invoices.filter((i) => !isInvoicePaid(i));
        return owing.length === 1
          ? { label: 'Open the invoice', run: () => openInvoice(owing[0].id) }
          : { label: 'Open invoices', href: '#/invoices' };
      },
      // Two signals, and the note has to match the one that actually fired.
      // It used to report the INVOICE count unconditionally, so a workspace
      // whose only evidence was a logged payment ticked the step green and
      // printed "0 invoices paid" underneath it — rule 2 of this file's own
      // header, broken on the last step of the loop.
      check: () => {
        const n = store.invoices.filter(isInvoicePaid).length;
        if (n > 0) return { done: true, note: n === 1 ? '1 invoice paid' : `${n} invoices paid` };
        const p = store.payments.length;
        if (p > 0) return { done: true, note: p === 1 ? '1 payment logged' : `${p} payments logged` };
        return { done: false, note: '' };
      }
    }
  ];

  const CREW_STEPS = [
    {
      id: 'today',
      label: 'See your day',
      line: 'Home shows only your jobs, in the order you’ll do them, with the address and any access notes the office left you.',
      // They are usually standing on Home when this opens, so "Open today"
      // was a button to the page already under the guide. Looking IS the
      // step: the tap folds the guide away and ticks it (`completes`).
      action: { label: 'Show me my day', href: '#/dashboard', completes: true },
      check: null,
      readout: () => {
        const n = scopedJobs().length;
        return n ? `${n} job${n === 1 ? '' : 's'} assigned to you.` : 'Nothing assigned to you yet.';
      }
    },
    {
      id: 'confirm',
      label: 'Tap On my way',
      // The crew's job sheet has no "Confirm" button — this step used to
      // teach one. Its first action is On my way: it marks the stop for the
      // office and opens a heads-up text to the client on your own phone.
      line: 'Heading to a stop? Open it and tap On my way. The office sees you’re rolling, and a heads-up text to the client opens on your phone, ready to send.',
      action: { label: 'Open jobs', href: '#/jobs' },
      check: () => {
        const n = scopedJobs().filter((j) => j.omwAt).length;
        return { done: n > 0, note: n === 1 ? 'Used on 1 stop' : `Used on ${n} stops` };
      }
    },
    {
      id: 'wrap',
      label: 'Mark a job done',
      line: 'Finished a stop? Open it and mark it done. That is what your pay is counted from — a job you don’t close is a job you don’t get paid for.',
      action: { label: 'Open jobs', href: '#/jobs' },
      check: () => {
        const n = scopedJobs().filter(isJobDone).length;
        return { done: n > 0, note: n === 1 ? '1 job closed' : `${n} jobs closed` };
      }
    },
    {
      id: 'pay',
      label: 'Check your pay',
      line: 'My Pay adds up every job you’ve closed and shows what has been settled and what is still owed to you. It updates the moment you mark something done.',
      action: { label: 'Open My Pay', href: '#/my-pay' },
      check: null
    }
  ];

  // A step may declare `offered()` — "does the surface this step points at
  // exist on this build". Filtered here rather than inside `check`, because a
  // step whose action leads nowhere should not be counted in the total either.
  const steps = $derived(
    managing ? OWNER_STEPS.filter((s) => typeof s.offered !== 'function' || s.offered()) : CREW_STEPS
  );
  const trackTitle = $derived(managing
    ? 'Your first job, start to finish'
    : 'Your day, in four taps');
  // Day one says hello by name; once they're under way it's just the guide.
  const firstName = $derived(String(store.currentUser?.displayName || '').trim().split(/\s+/)[0] || '');
  const eyebrowText = $derived(firstName && doneCount <= 1 ? `Welcome, ${firstName}` : 'Getting started');

  // Evaluated fresh on every store change — the guide is a live read of the
  // business, not a checklist frozen at first paint.
  const states = $derived(steps.map((s) => {
    const settledNote = s.settled ? s.settled() : '';
    const auto = s.check ? s.check() : (settledNote ? { done: true, note: settledNote } : null);
    const byHand = manual.includes(s.id);
    const readout = s.readout ? s.readout() : '';
    return {
      ...s,
      done: !!auto?.done || byHand,
      // ─── THE PROOF COLUMN IS NOT THE READOUT ────────────────────────────
      // One field fed two slots that mean opposite things: the readout under an
      // OPEN step ("what the app can see right now"), and the proof beside a
      // CLOSED one ("here is why this is ticked"). For a step the app has a
      // signal for that is fine — done means the signal fired and the note IS
      // the proof.
      //
      // For a hand-ticked step it was not. "Send the invoice" has no
      // signal anywhere in the data — that is rule 2 of this file's own header,
      // and why it carries an "I've done this" button. Tick it on a workspace
      // with no invoices yet and the row read:
      //
      //     ✓ Send the invoice         No invoice yet — finish a job and one
      //                                appears here.
      //
      // A green tick next to a sentence flatly denying it, in the column whose
      // whole job is evidence. Same for the crew's "See your day" beside
      // "Nothing assigned to you yet."
      //
      // So a tick nobody could verify says exactly that, and says WHO said so.
      // It is the honest proof for this kind of step: the app did not see it,
      // the person did.
      note: auto?.done ? auto.note : (byHand ? (s.action?.completes ? 'Seen' : 'You marked this done') : readout),
      manualOnly: !s.check
    };
  }));

  const doneCount = $derived(states.filter(s => s.done).length);
  const allDone = $derived(doneCount === states.length && states.length > 0);
  const firstOpenIdx = $derived.by(() => {
    const i = states.findIndex(s => !s.done);
    return i === -1 ? states.length - 1 : i;
  });

  // ─── Persistence ──────────────────────────────────────────────────────
  function persist(next) {
    if (!uid) return;
    writeOnboarding(uid, { v: 1, state: next ?? phase, step: expanded, manual, at: new Date().toISOString() });
  }

  // Hydrate exactly once per signed-in user. `hydratedFor` is a plain let,
  // not $state, so writing it can't re-trigger the effect that sets it.
  let hydratedFor = null;
  $effect(() => {
    const u = uid;
    if (!u || store.loadState !== 'ready') return;
    if (hydratedFor === u) return;
    hydratedFor = u;

    const saved = readOnboarding(u);
    if (saved?.state === 'dismissed') { phase = 'hidden'; return; }
    if (Array.isArray(saved?.manual)) manual = saved.manual;

    // Finished on an earlier visit: the "7 of 7" pill was furniture on every
    // screen after there was nothing left to show. It had its moment the
    // session the last step closed; from the next load it steps aside.
    if ((saved?.state === 'open' || saved?.state === 'min') && untrack(() => allDone)) {
      phase = 'hidden';
      persist('dismissed');
      return;
    }

    if (saved?.state === 'open' || saved?.state === 'min') {
      // The full sheet is the welcome. Coming back after real progress, the
      // pill is enough — the sheet covered Home on every visit until it was
      // folded by hand.
      phase = saved.state === 'open' && untrack(() => doneCount) > 1 ? 'min' : saved.state;
      expanded = Number.isInteger(saved.step) ? saved.step : firstOpenIdx;
      return;
    }

    // Never seen before on this device. The ONLY paths to an unrequested
    // appearance — deliberately narrow, see the header note.
    //
    // THE GATE, in precedence order:
    //   1. `never` never opens. Nothing outranks the caller saying no.
    //   2. If the workspace states its own onboarding status, that is the
    //      answer: unfinished → open, finished → don't. Row counts are not
    //      consulted at all, so importing a book cannot hide the guide.
    //   3. No such record (today, every workspace) → the original row-count
    //      test, unchanged, so the current business behaves identically.
    const rec = tenantOnboarding();
    const emptyBook =
      store.clients.length === 0 &&
      store.jobs.length === 0 &&
      store.invoices.length === 0;
    const shouldOpen =
      autoOpen === 'never' ? false
      : rec ? !rec.completedAt
      : autoOpen === 'empty-db'  ? emptyBook
      // A real crew member only: an owner previewing a crew member's
      // screen ("view as") is not a new hire, and was greeted by their own
      // name on someone else's day.
      : autoOpen === 'first-run' ? (emptyBook || (!managing && !store.viewAsOverride))
      : false;

    phase = shouldOpen ? 'open' : 'hidden';
    expanded = firstOpenIdx;
    if (shouldOpen) persist('open');
  });

  // Going somewhere else folds the open sheet to the pill: a tab tapped
  // under the sheet left it covering the page that was asked for.
  let lastPath = null;
  $effect(() => {
    const p = route.pathname;
    if (lastPath !== null && p !== lastPath && untrack(() => phase) === 'open') minimize();
    lastPath = p;
  });

  // The explicit entry point. Wipes a prior dismissal so "Show me around"
  // always actually shows them around.
  $effect(() => {
    const onOpen = () => {
      if (uid) resetOnboarding(uid);
      expanded = firstOpenIdx;
      phase = 'open';
      persist('open');
    };
    window.addEventListener(ONBOARDING_EVENT, onOpen);
    return () => window.removeEventListener(ONBOARDING_EVENT, onOpen);
  });

  // ─── The software keyboard ────────────────────────────────────────────
  //
  // THE DEFECT THIS REPLACES: `:global(body.kb-open) .ob { display: none }`.
  // Trace the first-run path on a phone — the guide's step fires
  // `quickadd:client`, the sheet opens, the keyboard rises, Shell sets
  // `body.kb-open`, and the guide the person is following is gone for the
  // whole duration of every task it teaches. Hiding chrome is a HANDOFF, not a
  // hole: the panel yielding is right (three tappable links sitting directly
  // above the letters is the worst place in the viewport for them), the panel
  // vanishing without trace is not.
  //
  // So the dock collapses to its pill and RE-ANCHORS above the keyboard. The
  // re-anchor is the part that makes the collapse mean anything: a `position:
  // fixed` element is positioned against the LAYOUT viewport, which does not
  // shrink when iOS raises the keyboard, so a pill left at its normal offset
  // is simply behind the keys — invisible, i.e. `display: none` with extra
  // steps.
  //
  // The signal is geometry, not the body class. `body.kb-open` is set by any
  // editable focus, including a desktop mouse in a search field, which is why
  // the rule it replaces needed a width gate to stay honest. The gap between
  // the layout viewport and the visual viewport IS the keyboard, on every
  // device that has one, and it reads 0 on every device that doesn't.
  //
  // NOTE FOR THE NEXT PERSON: `env(safe-area-inset-*)` returns 0 and no
  // software keyboard exists in a resized desktop window, so none of this can
  // be verified anywhere but on real hardware. See
  // docs/mobile-why-it-keeps-missing.md.
  let kbInset = $state(0);
  const kbUp = $derived(kbInset > 120);
  $effect(() => {
    if (phase !== 'open' && phase !== 'min') return;
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return;
    const measure = () => {
      // Pinch-zoom shrinks the visual viewport too, and that is not a
      // keyboard. Only an unscaled shrink counts.
      const scale = vv.scale || 1;
      if (scale > 1.01) { kbInset = 0; return; }
      const gap = Math.round(window.innerHeight - (vv.height + vv.offsetTop));
      kbInset = gap > 0 ? gap : 0;
    };
    measure();
    vv.addEventListener('resize', measure);
    vv.addEventListener('scroll', measure);
    return () => {
      vv.removeEventListener('resize', measure);
      vv.removeEventListener('scroll', measure);
    };
  });
  // The pill stands in for the panel while the keyboard is up. `phase` is NOT
  // changed, so nothing is persisted and the panel comes straight back on
  // blur — the yield is a render decision, not a state change.
  // Full-size on the dashboard only. Everywhere else it is the pill — open, it
  // sat over the bottom-left of every list and ate the taps meant for the rows
  // under it. Tapping the pill opens it on that page (openedOn) until the next
  // navigation; nothing is persisted, so the dashboard still shows it whole.
  let openedOn = $state(null);
  const awayFromHome = $derived(route.pathname !== '/dashboard' && route.pathname !== '/');
  const collapsed = $derived(phase === 'min' || kbUp || (awayFromHome && openedOn !== route.pathname));
  // Tell the page when the full guide is up, so its own day-one empties can
  // stop repeating it.
  $effect(() => { guide.open = phase === 'open' && !collapsed; });
  $effect(() => { guide.present = phase === 'open' || phase === 'min'; });
  // The step the guide is waiting on, offered to pages that have their own
  // "start here" (Home on day one) so both point at the same next thing.
  $effect(() => {
    const s = allDone ? null : states[firstOpenIdx];
    guide.next = s && s.action ? { id: s.id, label: s.label, line: s.line, cta: s.action.label, act: () => runAction(s) } : null;
  });
  $effect(() => () => { guide.open = false; guide.present = false; guide.next = null; });

  // ─── Controls ─────────────────────────────────────────────────────────
  function minimize() { phase = 'min'; persist('min'); }
  function reopen() {
    // Tapped while the keyboard is up: put the keyboard away first, or the
    // panel would open into the space the keys occupy. This is the one thing
    // the guide is allowed to take back from the field, and only because the
    // person just asked for the guide.
    if (kbUp && typeof document !== 'undefined') {
      try { document.activeElement?.blur?.(); } catch (_) {}
    }
    phase = 'open';
    openedOn = route.pathname;
    persist('open');
  }
  function dismiss()  { phase = 'hidden'; persist('dismissed'); }

  function toggleStep(i) {
    expanded = expanded === i ? -1 : i;
    persist();
  }
  function markByHand(id) {
    if (!manual.includes(id)) manual = [...manual, id];
    // Advance to the next unfinished step so the guide keeps its own place.
    const next = states.findIndex((s, i) => i > expanded && !s.done);
    expanded = next === -1 ? -1 : next;
    persist();
  }
  function runAction(step) {
    if (step.action?.completes && step.id && !manual.includes(step.id)) {
      manual = [...manual, step.id];
    }
    if (step.action?.event) {
      window.dispatchEvent(new CustomEvent(step.action.event));
      // Same as a link below: the sheet it opened is the thing to look at,
      // not a second sheet stacked under it.
      minimize();
    } else if (step.action?.run) {
      step.action.run();
      minimize();
    } else if (step.action?.href) {
      location.hash = step.action.href.replace(/^#/, '');
      // The guide just sent them somewhere to do something. Fold to the
      // one-row pill so it isn't sitting on top of the thing it pointed at;
      // one tap brings it back, and it ticks itself when the work is done.
      minimize();
    }
  }
  // Escape collapses, never destroys — a guide that vanishes on a stray
  // keypress is a guide you can't get back to. Bound to the dock itself, NOT
  // to window: a window-level Escape handler here would fire while someone is
  // escaping out of a drill or a quick-add sheet, and quietly fold the guide
  // behind their back. Inside the guide, Escape means the guide.
  function onKeydown(e) {
    if (e.key === 'Escape' && phase === 'open') minimize();
  }
</script>

{#if phase === 'open' || phase === 'min'}
  <!-- Docked, never modal: no backdrop, no scroll lock, no focus trap, and a
       z-index one step BELOW the quick-add FAB so every dialog, drill, toast
       and palette in the app renders on top of it. -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <aside
    class="ob"
    data-phase={phase}
    data-folded={collapsed ? 'yes' : undefined}
    data-kb={kbUp ? 'up' : 'down'}
    style="--ob-kb: {kbInset}px"
    aria-label="Getting started guide"
    onkeydown={onKeydown}
  >
    {#if collapsed && guide.hush}
      <!-- Stepped aside: the page has its own Save bar up (guideState.hush). -->
    {:else if collapsed}
      <button class="ob-pill" type="button" onclick={reopen} aria-expanded="false">
        <span class="ob-pill-dot" data-all={allDone ? 'yes' : 'no'} aria-hidden="true"></span>
        <span class="ob-pill-text">Getting started</span>
        <span class="ob-pill-count num">{doneCount} of {states.length}</span>
        <span class="ob-pill-chev" aria-hidden="true"><Icon name="chevron-up" size={14} /></span>
      </button>
    {:else}
      <div class="ob-panel">
        <header class="ob-head">
          <div class="ob-head-main">
            <span class="eyebrow">{eyebrowText}</span>
            <h2 class="ob-title">{allDone ? 'That’s the whole loop' : trackTitle}</h2>
          </div>
          <div class="ob-head-acts">
            <button class="ob-icon" type="button" onclick={minimize} aria-label="Collapse the guide">
              <Icon name="chevron-down" size={15} />
            </button>
            <button class="ob-icon" type="button" onclick={dismiss} aria-label="Dismiss the guide">
              <Icon name="close" size={15} />
            </button>
          </div>
        </header>

        <!-- Progress is the count. The ticks on the steps below are its shape;
             the cobalt rail that drew it a second time was a progress bar, and
             the design law retired those. -->
        <div class="ob-progress">
          <span class="ob-count num">{doneCount} of {states.length} done</span>
        </div>

        <ol class="ob-steps">
          {#each states as s, i (s.id)}
            <li class="ob-step" class:is-done={s.done} class:is-open={expanded === i}>
              <button
                class="ob-step-head"
                type="button"
                onclick={() => toggleStep(i)}
                aria-expanded={expanded === i}
                aria-controls={expanded === i ? `ob-detail-${s.id}` : undefined}
              >
                <span class="ob-mark" aria-hidden="true">
                  {#if s.done}<Icon name="check" size={11} />{:else}<span class="ob-mark-n num">{i + 1}</span>{/if}
                </span>
                <span class="ob-step-label">{s.label}</span>
                <!-- Always rendered, even empty, so the proof column holds its
                     track and the labels don't shuffle as steps tick over. -->
                <span class="ob-step-note">{s.done && s.note ? s.note : ''}</span>
                <span class="ob-step-chev" aria-hidden="true"><Icon name="chevron-down" size={13} /></span>
              </button>

              {#if expanded === i}
                <div class="ob-detail" id="ob-detail-{s.id}">
                  <p class="ob-line">{s.line}</p>
                  {#if !s.done && s.note}<p class="ob-readout">{s.note}</p>{/if}
                  <div class="ob-acts">
                    {#if s.action}
                      <button class="ob-go" type="button" onclick={() => runAction(s)}>
                        {s.action.label}
                      </button>
                    {/if}
                    {#if s.alt && !s.done}
                      <button class="ob-ghost" type="button" onclick={() => runAction({ action: s.alt })}>
                        {s.alt.label}
                      </button>
                    {/if}
                    {#if s.manualOnly && !s.done && !s.action?.completes}
                      <button class="ob-ghost" type="button" onclick={() => markByHand(s.id)}>
                        I’ve done this
                      </button>
                    {/if}
                  </div>
                </div>
              {/if}
            </li>
          {/each}
        </ol>

        <footer class="ob-foot">
          {#if allDone}
            <p class="ob-foot-line">Every step is closed. Nothing here is holding you up.</p>
            <button class="ob-link" type="button" onclick={dismiss}>Close the guide</button>
          {:else}
            <!-- The way back, said out loud BEFORE the door is closed. It is
                 only true for someone who can reach Settings, so the crew
                 track — whose only doors are the palette and the ? sheet, both
                 desk furniture — is not promised one. -->
            {#if managing}
              <p class="ob-foot-note">Closing this doesn’t lose it — Settings has a “Show me around” row.</p>
            {/if}
            <button class="ob-link" type="button" onclick={minimize}>Skip for now</button>
            <button class="ob-link ob-link-quiet" type="button" onclick={dismiss}>Don’t show this again</button>
          {/if}
        </footer>
      </div>
    {/if}
  </aside>
{/if}

<style>
  .ob {
    position: fixed;
    /* Clear of the nav rail. The sidebar is a sticky 256px grid column with
       z-index 50 — a dock at a plain `left: 20px` would paint straight over
       the navigation, which is the one piece of chrome a lost first-timer
       needs most. Tracks --sidebar-w, so it follows the ≥1800px step too. */
    left: calc(var(--sidebar-w) + var(--s-5));
    bottom: var(--s-5);
    /* One BELOW the quick-add FAB. Everything that is genuinely modal in
       this app (drills 1000, menus 1050, toasts 1200, palette 2000) is far
       above — the guide can never be the thing in your way. */
    z-index: calc(var(--z-fab) - 1);
    width: clamp(300px, 26vw, 380px);
    max-width: calc(100vw - var(--sidebar-w) - 2 * var(--s-5));
    display: flex;
    flex-direction: column;
  }
  /* Below 960px the shell drops to one column and the sidebar becomes an
     off-canvas drawer — the reserved gutter goes with it. */
  @media (max-width: 960px) {
    .ob {
      left: calc(var(--s-4) + env(safe-area-inset-left, 0px));
      max-width: calc(100vw - 2 * var(--s-4) - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px));
      /* 960 is where the tab bar appears — and the dock is fixed, so the bar
         is drawn OVER it. This lift used to start at 720, which left the
         guide sitting behind the tab bar for the whole 721-960px band (the
         width a phone held sideways actually reports): a first-timer's guide
         that is invisible on the device it is guiding. THE clearance formula
         (tab bar + home indicator + air), then the quick-add disc that
         already occupies that corner, then one more step of air. */
      bottom: calc(var(--tabbar-h) + env(safe-area-inset-bottom, 0px) + var(--s-3) + 56px + var(--s-3));
    }
  }

  /* ─── Keyboard up ─────────────────────────────────────────────────────
     The bottom offsets above are all calibrated to a tab bar that has just
     yielded, so with the keys raised the dock is left either over the
     keyboard or behind it. It collapses to the pill (rendered, not styled —
     see `collapsed`) and re-anchors to the top edge of the keyboard, which
     `--ob-kb` measures off visualViewport.

     Deliberately NOT inside a media query: the measurement is the gate. A
     device with no software keyboard reports 0 and never matches, so this
     cannot fire for a desktop mouse in a search field the way the
     body.kb-open rule it replaces could. Specificity carries it over the
     ≤960 and ≤720 bottoms without an override fight. */
  .ob[data-kb="up"] {
    bottom: calc(var(--ob-kb, 0px) + var(--s-3));
  }
  /* A chip, not a bar. The row directly above the keys is where the browser
     parks the field being typed into, so the pill gives back everything it
     doesn't need and sits out of the writing hand's way. */
  .ob[data-kb="up"] .ob-pill {
    width: auto;
    max-width: 100%;
    align-self: flex-end;
  }

  /* ─── Collapsed: one row, still counting ──────────────────────────── */
  .ob-pill {
    appearance: none;
    display: flex;
    align-items: center;
    gap: var(--s-3);
    width: 100%;
    min-height: 44px;
    padding: 10px var(--s-4);
    font: inherit;
    text-align: left;
    background: var(--panel-2-fill);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    box-shadow: var(--panel-edge), 0 8px 26px -14px rgba(15, 23, 42, 0.14);
    color: var(--ink-1);
    cursor: pointer;
    transition: border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .ob-pill:hover { background: var(--bg-3); border-color: var(--line-3); }
  .ob-pill:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .ob-pill-dot {
    flex: none;
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--cwc-cobalt);
  }
  .ob-pill-dot[data-all="yes"] { background: var(--green); }
  .ob-pill-text {
    flex: 1 1 auto;
    min-width: 0;
    font-size: var(--t-sm);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ob-pill-count { flex: none; font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }
  .ob-pill-chev { flex: none; color: var(--ink-4); display: inline-flex; }

  /* ─── Expanded ────────────────────────────────────────────────────── */
  .ob-panel {
    background: var(--panel-2-fill);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    box-shadow: var(--panel-edge), 0 12px 40px -18px rgba(15, 23, 42, 0.15);
    display: flex;
    flex-direction: column;
    max-height: min(72vh, 640px);
    overflow: hidden;
  }

  .ob-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--s-3);
    padding: var(--s-4) var(--s-4) var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  .ob-head-main { display: flex; flex-direction: column; gap: var(--s-2); min-width: 0; }
  .ob-title {
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--ink-0);
    line-height: 1.25;
    margin: 0;
    overflow-wrap: anywhere;
  }
  .ob-head-acts { display: flex; align-items: center; gap: 2px; flex: none; }
  .ob-icon {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px; height: 30px;
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--r-md);
    color: var(--ink-3);
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .ob-icon:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); }
  .ob-icon:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }

  .ob-progress {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-3) var(--s-4);
    border-bottom: 1px solid var(--line);
  }
  .ob-count { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); flex: none; }

  /* ─── The steps ───────────────────────────────────────────────────── */
  .ob-steps {
    list-style: none;
    margin: 0;
    padding: 0 var(--s-4);
    overflow-y: auto;
    flex: 1 1 auto;
    min-height: 0;
  }
  .ob-step { border-bottom: 1px solid var(--line); }
  .ob-step:last-child { border-bottom: none; }

  .ob-step-head {
    appearance: none;
    display: grid;
    grid-template-columns: 20px minmax(0, auto) minmax(0, 1fr) 16px;
    align-items: center;
    gap: var(--s-3);
    width: 100%;
    min-height: 46px;
    padding: var(--s-3) 0;
    background: transparent;
    border: none;
    font: inherit;
    text-align: left;
    color: inherit;
    cursor: pointer;
  }
  .ob-step-head:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
    border-radius: var(--r-sm);
  }

  /* The step marker: an outlined number until the work is real, a green
     tick after. Tone as a small mark, never a filled row. */
  .ob-mark {
    flex: none;
    width: 20px; height: 20px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid var(--line-2);
    color: var(--ink-3);
    font-size: var(--t-xs);
    font-weight: 600;
  }
  .ob-mark-n { line-height: 1; }
  .ob-step.is-open .ob-mark { border-color: var(--accent-edge); color: var(--cwc-cobalt-2); }
  /* A finished step is a filled ink mark with a tick — done reads by fill
     and glyph, not by green. */
  .ob-step.is-done .ob-mark {
    border-color: var(--line-3);
    background: var(--bg-3);
    color: var(--ink-1);
  }

  .ob-step-label {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-2);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ob-step.is-open .ob-step-label,
  .ob-step.is-done .ob-step-label { color: var(--ink-1); }
  /* The proof, right-aligned into its own column so the ticks stack. */
  .ob-step-note {
    font-size: var(--t-xs);
    color: var(--ink-4);
    text-align: right;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ob-step-chev {
    color: var(--ink-4);
    display: inline-flex;
    justify-content: flex-end;
    transition: transform var(--d-fast) var(--ease-out);
  }
  .ob-step.is-open .ob-step-chev { transform: rotate(180deg); }

  .ob-detail {
    padding: 0 0 var(--s-4) calc(20px + var(--s-3));
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    animation: obReveal var(--d-norm) var(--ease-out) both;
  }
  @keyframes obReveal {
    from { opacity: 0; transform: translateY(-3px); }
    to   { opacity: 1; transform: none; }
  }
  .ob-line {
    font-size: var(--t-sm);
    color: var(--ink-2);
    line-height: 1.55;
    margin: 0;
  }
  /* What the app can actually see right now — separated from the
     instruction so the two are never mistaken for each other. */
  .ob-readout {
    font-size: var(--t-xs);
    color: var(--ink-3);
    line-height: 1.5;
    margin: 0;
    padding-left: var(--s-3);
    border-left: 1px solid var(--line-2);
  }

  .ob-acts { display: flex; align-items: center; gap: var(--s-2); flex-wrap: wrap; }
  /* Solid cobalt under a white label — --accent alone measures 3.68:1 here,
     under AA. --accent-solid with white is 5.17:1. */
  .ob-go {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 32px;
    padding: 7px 14px;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: #fff;
    background: var(--accent-solid);
    border: 1px solid var(--accent-solid);
    border-radius: var(--r-md);
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .ob-go:hover { background: var(--accent-solid-hover); border-color: var(--accent-solid-hover); }
  .ob-go:active { background: var(--accent-solid-press); border-color: var(--accent-solid-press); }
  .ob-go:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

  .ob-ghost {
    appearance: none;
    min-height: 32px;
    padding: 7px 14px;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    background: transparent;
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    cursor: pointer;
    white-space: nowrap;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .ob-ghost:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); border-color: var(--line-3); }
  .ob-ghost:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

  .ob-foot {
    display: flex;
    align-items: center;
    gap: var(--s-4);
    flex-wrap: wrap;
    padding: var(--s-3) var(--s-4);
    border-top: 1px solid var(--line);
  }
  .ob-foot-line { font-size: var(--t-xs); color: var(--ink-3); margin: 0; flex: 1 1 auto; min-width: 0; }
  /* Its own line above the two links, not a third thing competing with them. */
  .ob-foot-note {
    flex: 1 1 100%;
    margin: 0;
    font-size: var(--t-xs);
    color: var(--ink-3);
    line-height: 1.45;
    min-width: 0;
  }
  .ob-link {
    appearance: none;
    background: none;
    border: none;
    padding: 4px 0;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
    cursor: pointer;
    text-decoration: none;
  }
  .ob-link:hover { color: var(--ink-0); text-decoration: underline; text-underline-offset: 3px; }
  .ob-link:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 2px; }
  .ob-link-quiet { color: var(--ink-3); margin-left: auto; }

  /* ─── Phones ──────────────────────────────────────────────────────────
       Full width in the gutters, lifted clear of BOTH the sticky bottom nav
       (~76px + home indicator) and the quick-add FAB that sits on top of it
       (52px + s-4). Everything that can be tapped clears 44px. */
  @media (max-width: 720px) {
    .ob {
      left: calc(var(--s-3) + env(safe-area-inset-left, 0px));
      right: calc(var(--s-3) + env(safe-area-inset-right, 0px));
      width: auto;
      max-width: none;
      /* Bottom clearance is inherited from the 960 block above — one formula,
         stated once. The 76px+52px+16px guess that used to live here worked
         out to the same number by luck, and only below 720. */
    }
    /* OPEN, THE GUIDE IS A SHEET. A 300px card floating mid-screen with
       a scroller inside it was a desktop dock squeezed onto a phone; the
       phone's own shape for "a panel you read and put away" is the bottom
       sheet every other layer here uses. It rises from the tab bar, takes
       the width, and covers the quick-add disc while it is up — you are
       reading the guide, not capturing a job. The collapsed pill keeps the
       floating dock position and stays under the disc. */
    /* Only while it is really open: a guide folded by leaving the page (or by
       the keyboard) is the pill, and the pill keeps the dock position above
       the quick-add disc — it was sitting on the tab bar, over the disc. */
    .ob[data-phase="open"]:not([data-folded]) {
      left: 0;
      right: 0;
      max-width: none;
      bottom: calc(var(--tabbar-h) + env(safe-area-inset-bottom, 0px));
      z-index: calc(var(--z-fab) + 1);
    }
    .ob[data-phase="open"]:not([data-folded]) .ob-panel {
      max-height: 72vh;
      border-radius: var(--r-lg) var(--r-lg) 0 0;
      border-left: none;
      border-right: none;
      border-bottom: none;
      box-shadow: 0 -12px 40px rgba(15, 23, 42, 0.11);
    }
    .ob[data-phase="open"]:not([data-folded]) .ob-panel::before {
      content: '';
      flex: none;
      width: 36px; height: 4px;
      border-radius: 2px;
      background: rgba(15, 23, 42, 0.216);
      margin: 8px auto 0;
    }
    .ob-panel { max-height: 58vh; }
    /* The proof line has nowhere to sit next to a label on a 375px row —
       drop it and let the tick carry the state. */
    .ob-step-note { display: none; }
    .ob-step-head { grid-template-columns: 20px minmax(0, 1fr) 16px; }
    .ob-acts { gap: var(--s-2); }
    .ob-go, .ob-ghost { flex: 1 1 auto; }
    .ob-foot { padding: var(--s-3) var(--s-4) calc(var(--s-3) + 2px); }
  }

  /* ─── Touch ───────────────────────────────────────────────────────────
     THE SAME MISTAKE THE BOTTOM OFFSET ALREADY FIXED, ONE PROPERTY OVER.
     Every 44px target in this file was gated on `max-width: 720px`, so a
     phone held sideways — which reports 721-960px, as the ≤960 block above
     says in its own words — got 30px icons and 32px buttons. The block above
     moved the dock out from behind the tab bar for that band and left the
     things you actually tap at desk size.

     Width was never the question. `hover: none` is: it is true on the phone
     in portrait, true on the same phone in landscape, true on a tablet, and
     false on the desktop these compact sizes were designed for. Hover states
     are neutralised in the same breath, because a tapped control keeps :hover
     until something else is tapped — on touch the last step you opened stays
     lit as though the finger were still on it. */
  @media (hover: none), (any-pointer: coarse) {
    .ob-icon { width: 44px; height: 44px; }
    .ob-step-head { min-height: 48px; }
    .ob-go, .ob-ghost { min-height: 44px; }
    .ob-link { min-height: 44px; display: inline-flex; align-items: center; }

    .ob-pill:hover { background: var(--panel-2-fill); border-color: var(--line-2); }
    .ob-icon:hover { color: var(--ink-3); background: transparent; }
    .ob-ghost:hover { color: var(--ink-2); background: transparent; border-color: var(--line-2); }
    .ob-go:hover { background: var(--accent-solid); border-color: var(--accent-solid); }
    .ob-link:hover { color: var(--ink-2); text-decoration: none; }
    .ob-link-quiet:hover { color: var(--ink-3); }
  }

  @media (prefers-reduced-motion: reduce) {
    .ob-detail { animation: none; }
    .ob-step-chev,
    .ob-pill,
    .ob-icon,
    .ob-go,
    .ob-ghost { transition: none; }
  }
</style>
