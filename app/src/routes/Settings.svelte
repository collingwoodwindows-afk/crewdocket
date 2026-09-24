<script>
  // ═══════════════════════════════════════════════════════════════════════
  // Settings · Business — the owner's own controls
  // ═══════════════════════════════════════════════════════════════════════
  // The page Sam opens twice a year: when he re-prices for the season, when
  // the Google listing moves, when the tax rate changes. It is deliberately
  // NOT a daily-use surface — it lives at the quiet bottom of the sidebar,
  // below the brand mark.
  //
  // ── EVERY FIELD IS RENDERED FROM THE MANIFEST ─────────────────────────
  // lib/settings.svelte.js owns what is tunable. This page iterates
  // settingsGroups() and renders off `kind` / `min` / `max` / `label` /
  // `help`. Adding a setting there makes it appear here; there is no
  // hand-written field for a manifest entry anywhere below.
  //
  // ── THE NON-NEGOTIABLE INVARIANT ──────────────────────────────────────
  // Changing a setting must NEVER retro-shift history. Nothing on this page
  // touches pay.js — markJobDone() still snapshots cleanerPctApplied /
  // cleanerPayout / salesCommissionApplied onto the job at completion, and
  // jobCut()'s precedence chain (cleanerPayoutOverride → bad-snapshot guard
  // → cleanerPayout snapshot → live pct) is untouched. What this page DOES
  // do is tell the owner, at the moment he types the number, which numbers
  // are frozen and which are not: every spec carries `retroRisk` and
  // `retroNote`, and both are shown inline before he can save.
  //
  // ── NO AUTO-SAVE ──────────────────────────────────────────────────────
  // Nothing on this page writes on a keystroke. Every field holds a local
  // draft, validates live, and writes only on an explicit Save. The price
  // book batches its whole edit and shows a diff ("3 services changed")
  // before it commits. An accidental keypress cannot reprice the business.
  // ═══════════════════════════════════════════════════════════════════════

  import { onMount, untrack } from 'svelte';
  import { store, isAdminView } from '../lib/store.svelte.js';
  import { navigate, route } from '../lib/router.svelte.js';
  import { toast } from '../lib/toast.svelte.js';
  import { actionFailed, db } from '../lib/firestore.js';
  import { doc, getDoc } from 'firebase/firestore';
  import { moneyCents, timeAgo } from '../lib/format.js';
  import Panel from '../lib/Panel.svelte';
  import Modal from '../lib/Modal.svelte';
  import Icon from '../lib/Icon.svelte';
  import AutomationSettings from '../lib/AutomationSettings.svelte';
  import AlertSettings from '../lib/AlertSettings.svelte';
  import PushSettings from '../lib/PushSettings.svelte';
  import PaySettings from '../lib/PaySettings.svelte';
  import BackupPanel from '../lib/BackupPanel.svelte';
  import SupportAccessPanel from '../lib/SupportAccessPanel.svelte';
  import AppHealth from '../lib/AppHealth.svelte';

  import {
    SETTINGS_AUDIT_MAX,
    settingsGroups, settingsAuditLog, settingsLastChanged,
    manifestFor, validateSetting,
    saveSetting, saveSettings, resetSetting, rawOverride,
    toInputValue, fromInputValue, formatSettingValue,
    catalogRate, usageTenantId
  } from '../lib/settings.svelte.js';

  import {
    CATALOG, CATALOG_UNITS, CATALOG_ICONS, PRICE_BOOK_LIMITS,
    priceBook, slugifyServiceKey
  } from '../lib/catalog.js';

  // The trade the operator picked, and the starter kit that belongs to it.
  // `tradeKey()` reads through settings, so both derives below re-run the
  // moment the picker above them is saved.
  import { tradeKey } from '../lib/trades.js';
  import { starterKit, kitBlockers, unpricedServices, kitApplyPlan } from '../lib/starterKits.js';

  // ─── Admin gate ───
  // Same shape as routes/Admin.svelte: redirect on mount for anyone who
  // reached the hash by fishing or an old bookmark, and render nothing but
  // a line of copy in the meantime so no money is ever painted for them.
  // isAdminView() is deliberately false while an admin is "viewing as" a
  // crew member — an impersonation session must not move a rate. That is
  // also enforced server-side-ish inside saveSetting()'s own requireOwner().
  onMount(() => { if (!isAdminView()) navigate('/dashboard'); });

  const allowed = $derived(isAdminView());

  // ─── Deep link into a section ───
  // `#/settings?s=trade` opens this page on the trade panel — the same
  // `?key=value` idiom the rest of the app uses (`#/comms?t=<threadId>`).
  // Onboarding's "Pick your trade" step is the caller. Nothing else about the
  // page changes: the section is scrolled to, not filtered to, so an operator
  // who arrives from the guide can still see everything above it.
  //
  // Honest about the withheld case: on a build where the trade rows are not
  // offered, the panel does not exist and this simply finds nothing. The step
  // that links here is hidden under the same condition, so the two agree.
  const SECTIONS = { trade: '.sect-trade' };
  $effect(() => {
    if (!allowed) return;
    // On a phone the same query FILTERS to the section (see phoneSection
    // below); scrolling a page that shows one panel would be a no-op anyway.
    if (phone) return;
    const s = String(route.query?.s || '');
    const sel = SECTIONS[s] || (SECTION_IDS.has(s) ? '#' + s : null);
    if (!sel) return;
    // One frame, so the panel it is looking for has been rendered.
    const id = requestAnimationFrame(() => {
      const el = document.querySelector(sel);
      if (!el) return;
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(id);
  });

  // ═══════════════════════════════════════════════════════════════════════
  // Business identity is manifest-first now
  // ═══════════════════════════════════════════════════════════════════════
  // The AUX_SPECS block that used to live here — a bespoke `business.name`
  // row with its own coercer table, its own validator and its own save/reset
  // branches — is GONE. business.js's BUSINESS_SETTINGS_SPECS is merged into
  // settings.svelte.js's manifest, so `business.name` (and the whole identity
  // block: owner, phone, e-transfer, website, town, coordinates, tax label)
  // renders through the same snippet, validates through validateSetting() and
  // writes through saveSetting() like every other tunable.
  //
  // STORAGE COMPAT: the aux writer wrote via commitSettings → setIn(settings,
  // 'business.name', v) → `settings.business.name`; saveSetting writes via
  // setPath on the same dotted path → the same `settings.business.name` key.
  // A value the owner saved before this change resolves unchanged.
  //
  // What remains below is PRESENTATION only: the manifest keeps all identity
  // fields in one 'business' group, and this page fans them into sub-sections
  // an operator can scan — who you are, how customers reach you, where you
  // work, what goes on documents.
  const BUSINESS_SUBGROUPS = [
    {
      key: 'identity',
      label: 'Identity',
      help: 'The names on every document and message.',
      paths: ['business.name', 'business.legalName', 'business.tagline', 'business.ownerName', 'business.ownerFirstName']
    },
    {
      key: 'contact',
      label: 'Contact',
      help: 'How customers reach you, and where they send money.',
      paths: ['business.phone', 'business.phoneE164', 'business.email', 'business.etransferEmail', 'business.website', 'business.reviewUrl']
    },
    {
      key: 'place',
      label: 'Place',
      help: 'Keeps map links landing in the right town and the weather strip on your sky.',
      paths: ['business.city', 'business.region', 'business.latitude', 'business.longitude']
    },
    {
      key: 'documents',
      label: 'Tax and documents',
      help: 'The registration line and what the tax row is called on an invoice.',
      paths: ['business.businessNumber', 'business.taxLabel']
    }
  ];

  // ═══════════════════════════════════════════════════════════════════════
  // ONE SETTINGS WRITER
  // ═══════════════════════════════════════════════════════════════════════
  // This page used to carry a second one: a `commitSettings()` that
  // re-implemented the owner gate, the path guard, the audit-entry shape and
  // the SETTINGS_AUDIT_MAX cap, under a marker asking for exactly the fold
  // that has now happened. `saveSettings(writes, { reason })` in
  // lib/settings.svelte.js does all of it — batch, atomic, validated per path
  // where a manifest entry exists, structural price-book keys passed through
  // with the path guard as their boundary. There is no writer in this file.

  // ═══════════════════════════════════════════════════════════════════════
  // Scalar fields — drafts, validation, explicit save
  // ═══════════════════════════════════════════════════════════════════════

  const groups = $derived(settingsGroups());
  const groupItems = $derived.by(() => {
    const m = new Map();
    for (const g of groups) m.set(g.key, g);
    return m;
  });

  function rowsFor(key) {
    return groupItems.get(key)?.items || [];
  }
  const businessRows = $derived(rowsFor('business'));
  const taxRows      = $derived(rowsFor('tax'));
  // The trade block — what the business DOES, and therefore the words every
  // screen uses for its crew and its work. main.js installs trades.js's
  // resolvers before mount, so saving one of these re-renders the app's
  // vocabulary immediately. `trade.key` is a closed choice and renders as a
  // real picker (see the `select` branch in the field snippet); the six
  // vocabulary rows below it are free text on purpose — an operator whose
  // trade is on the list may still call their people something else.
  const tradeRows    = $derived(rowsFor('trade'));
  // Texts. One toggle today — whether an inbound reply is forwarded to the
  // owner's phone as a second, billed SMS — beside the month's measured
  // traffic, because the switch and its cost belong on the same screen.
  const commsRows    = $derived(rowsFor('comms'));


  // The business rows fanned into the sub-sections above. Any manifest row
  // not named in a sub-section still renders (in a trailing catch-all), so a
  // future business.* tunable can never be invisible on this page.
  const businessSections = $derived.by(() => {
    const rows = businessRows;
    const byPath = new Map(rows.map(r => [r.path, r]));
    const used = new Set();
    const sections = [];
    for (const sg of BUSINESS_SUBGROUPS) {
      const items = sg.paths.map(p => byPath.get(p)).filter(Boolean);
      for (const it of items) used.add(it.path);
      if (items.length) sections.push({ ...sg, items });
    }
    const rest = rows.filter(r => !used.has(r.path));
    if (rest.length) sections.push({ key: 'more', label: 'More', help: '', items: rest });
    return sections;
  });

  // Coordinates are the one field on this page that does NOT take effect on its
  // own. business.js coordinates() returns the two together or not at all — a
  // valid latitude beside a missing or malformed longitude would put the crew's
  // weather in the Atlantic, so it falls back to the compiled pair whole. That
  // is the right resolver behaviour and the wrong thing to leave unsaid here:
  // the row the owner did save shows its changed dot and its new "Now" value
  // while the forecast is still on the old town — the exact "reads as applied,
  // isn't" lie the rest of this page exists to prevent. Names the missing half.
  const coordsHalfSet = $derived.by(() => {
    const lat = businessRows.find(r => r.path === 'business.latitude');
    const lon = businessRows.find(r => r.path === 'business.longitude');
    if (!lat || !lon || lat.isOverridden === lon.isOverridden) return null;
    return lat.isOverridden ? lon.label : lat.label;
  });

  // ═══════════════════════════════════════════════════════════════════════
  // Texts this month — the meter, read rather than guessed
  // ═══════════════════════════════════════════════════════════════════════
  // `functions/metering.js` writes one document per month at
  // `usage/{tenantId}/months/{YYYY-MM}`, counters nested from flat `a/b/c`
  // keys (`sms/out/CA/seg`). This reads that document and nothing else: no
  // aggregate, no estimate, no chart.
  //
  // THE MONTH KEY IS UTC, deliberately, because that is what the server used.
  // `periodKeys(at, ev.timeZone)` falls back to METER_TZ_FALLBACK ('UTC') and
  // no call site in functions/index.js passes a zone, so every document on
  // disk is keyed by the UTC month. A client that keyed by the device's zone
  // would read a document that does not exist for the first hours of a month
  // and report "not measured" on a busy day. The document's own `timeZone`
  // stamp is rendered as provenance so the caption cannot outlive the rule.
  //
  // NOT MEASURED IS NOT ZERO. A missing document, a denied read, an unknown
  // tenant id and a month with genuinely no texts are four different facts,
  // and only the last one is a zero. Everything else renders the words.
  const usageMonth = utcMonthKey();
  let usage = $state({ state: 'loading', out: null, in: null, at: '', zone: '' });

  function utcMonthKey(now = new Date()) {
    // en-CA is the one locale that renders ISO-shaped YYYY-MM-DD unaided —
    // the same reason functions/metering.js periodKeys() uses it.
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(now).slice(0, 7);
  }

  /** Sum one counter across every region the meter split it into. */
  function segTotal(node) {
    if (!node || typeof node !== 'object') return null;
    let n = 0;
    let found = false;
    for (const region of Object.keys(node)) {
      const seg = node[region]?.seg;
      if (typeof seg === 'number' && Number.isFinite(seg)) { n += seg; found = true; }
    }
    return found ? n : null;
  }

  onMount(async () => {
    if (!isAdminView()) return;
    const tenant = usageTenantId();
    if (!tenant) { usage = { state: 'unknown-tenant', out: null, in: null, at: '', zone: '' }; return; }
    try {
      const snap = await getDoc(doc(db, 'usage', tenant, 'months', usageMonth));
      if (!snap.exists()) { usage = { state: 'none', out: null, in: null, at: '', zone: '' }; return; }
      const d = snap.data() || {};
      usage = {
        state: 'ready',
        out: segTotal(d?.sms?.out),
        in: segTotal(d?.sms?.in),
        at: typeof d.updatedAt === 'string' ? d.updatedAt : '',
        zone: typeof d.timeZone === 'string' ? d.timeZone : ''
      };
    } catch (e) {
      // Default-denied until the `/usage` rule deploys. Say "not measured",
      // never 0 — and never a raw exception in a toast.
      console.error('[settings] usage is not readable', e);
      usage = { state: 'denied', out: null, in: null, at: '', zone: '' };
    }
  });

  // ═══════════════════════════════════════════════════════════════════════
  // Starter kit — the services a trade suggests for an EMPTY price book
  // ═══════════════════════════════════════════════════════════════════════
  // The trade panel has always promised "the services it suggests for a new
  // price book" and offered no way to get them; `lib/starterKits.js` was
  // written, tested and imported by nothing but its own suite.
  //
  // THE GUARD IS THE POINT. `kitBlockers()` refuses a workspace whose price
  // book has been touched, or that has work in it — applying a kit rewrites
  // what every picker offers and hides services the crew uses daily, which is
  // right on day one and catastrophic on a running business. This page shows
  // the blocker sentences instead of the button rather than showing a button
  // that would be refused.
  const kit = $derived(starterKit(tradeKey()));
  const hasHistory = $derived(
    store.clients.length > 0 || store.jobs.length > 0 ||
    store.invoices.length > 0 || store.quotes.length > 0
  );
  const kitStops = $derived(kit ? kitBlockers({ pricing: rawOverride('pricing'), hasHistory }) : []);
  const kitRows = $derived(kit ? unpricedServices(kit) : []);

  let kitOpen = $state(false);
  let kitPrices = $state({});
  let kitSaving = $state(false);

  /** The plan, priced with whatever the operator typed. Never partial. */
  function kitPlan() {
    if (!kit) return null;
    // The typed rates ride on a COPY of the kit's own service rows, so the
    // whole write is still exactly what kitApplyPlan() builds — the prices are
    // an input to it, not a patch applied after it. `seedableRate()` inside
    // catalog.js throws away anything that is not a usable number, so an empty
    // or junk box leaves that service unpriced rather than priced at zero.
    const priced = kit.services.map((svc) => {
      const typed = kitPrices[svc.key];
      const n = typed == null || String(typed).trim() === '' ? null : Number(typed);
      return Number.isFinite(n) && n >= 0 ? { ...svc, rate: n } : { ...svc };
    });
    return kitApplyPlan({ ...kit, services: priced }, {
      pricing: rawOverride('pricing'),
      hasHistory,
      // Templates are not a settings path, and saveSettings only writes
      // settings. Asking for them here would produce a `write.templates` this
      // page cannot deliver, so it does not ask.
      includeTemplates: false
    });
  }

  async function applyKit() {
    if (kitSaving || !kit) return;
    const plan = kitPlan();
    if (!plan || plan.blockers.length) {
      toast.error(plan?.blockers[0] || 'That kit cannot be applied here.');
      return;
    }
    kitSaving = true;
    try {
      await saveSettings(
        [{
          path: 'pricing',
          value: plan.write.settings.pricing,
          label: `Price book · ${kit.trade} starter services`,
          from: null
        }],
        { reason: `starter kit ${plan.kitId}` }
      );
      kitOpen = false;
      kitPrices = {};
      const n = plan.pricingReport.applied.length;
      toast.success(n === 1 ? '1 service added' : `${n} services added`);
    } catch (e) {
      toast.error(actionFailed('add those services', e));
    } finally {
      kitSaving = false;
    }
  }

  // Manifest groups that already have a real EDITOR on this page — the three
  // this component owns, plus the ones the sibling settings components below
  // own (PaySettings covers crew pay, sales commission, contractor splits and
  // follow-up timing).
  //
  // Everything NOT in this set is mirrored read-only further down, so a
  // tunable can never exist in the manifest with no surface at all: the day
  // someone adds a group and forgets a UI for it, it shows up here instead of
  // being invisible. When nothing is orphaned — the state today — the panel
  // renders nothing rather than repeating a section the owner just scrolled
  // past.
  const EDITED_GROUPS = new Set([
    'business', 'tax', 'trade', 'comms',                  // this component
    'pricing',                                            // the price book below
    'crewPay', 'salesPay', 'contractors', 'cadence'       // PaySettings
  ]);
  const readOnlyGroups = $derived(groups.filter(g => !EDITED_GROUPS.has(g.key)));

  // path → raw input value. A path is absent until the owner touches it, so
  // an untouched field always mirrors the live value even if another device
  // changes it mid-session.
  let drafts = $state({});
  let busy = $state({});

  const fieldId = (spec) => 'set-' + String(spec.path).replace(/[^A-Za-z0-9]+/g, '-');

  function sameVal(a, b) {
    if (typeof a === 'number' && typeof b === 'number') return a === b;
    return a === b;
  }

  function fieldState(spec) {
    const path = spec.path;
    const touched = Object.prototype.hasOwnProperty.call(drafts, path);
    const current = spec.value;
    const shown = touched ? drafts[path] : toInputValue(spec, current);
    const canon = touched ? fromInputValue(spec, drafts[path]) : current;
    const check = touched ? validateSetting(spec.path, canon) : { ok: true, value: current };
    const dirty = touched && (!check.ok || !sameVal(check.value, current));
    return {
      touched, current, shown,
      ok: check.ok,
      error: check.ok ? '' : check.error,
      value: check.ok ? check.value : null,
      dirty,
      saving: !!busy[path]
    };
  }

  function setDraft(path, v) { drafts[path] = v; }
  function clearDraft(path) { delete drafts[path]; }

  async function saveField(spec) {
    const st = fieldState(spec);
    if (!st.dirty || st.saving) return;
    if (!st.ok) { toast.error(st.error); return; }
    busy[spec.path] = true;
    try {
      await saveSetting(spec.path, st.value);
      clearDraft(spec.path);
      toast.success(`${spec.label} saved`);
    } catch (e) {
      toast.error(`Couldn't save ${spec.label.toLowerCase()} — ${e.message}`);
    } finally {
      busy[spec.path] = false;
    }
  }

  async function resetField(spec) {
    if (busy[spec.path]) return;
    busy[spec.path] = true;
    try {
      await resetSetting(spec.path);
      clearDraft(spec.path);
      toast.success(`${spec.label} back to its default`);
    } catch (e) {
      toast.error(`Couldn't reset ${spec.label.toLowerCase()} — ${e.message}`);
    } finally {
      busy[spec.path] = false;
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // The price book
  // ═══════════════════════════════════════════════════════════════════════
  // The one section Sam actually re-works, and the one that has to be
  // pleasant on a phone in a driveway. The whole book is a local draft:
  // rename, re-rate, re-unit, add, remove and reorder as much as you like —
  // nothing reaches Firestore until Save, and Save shows the diff first.

  const pricingNode = $derived(rawOverride('pricing'));
  const liveBook = $derived(priceBook(pricingNode, catalogRate, { includeHidden: true }));
  const liveByKey = $derived(new Map(liveBook.map(r => [r.key, r])));

  let pbRows = $state([]);
  let pbLoaded = $state(false);
  let pbSaving = $state(false);
  let pbConfirmOpen = $state(false);
  let newSeq = 0;

  const rateInput = (n) => String(Math.round((Number(n) || 0) * 100) / 100);

  function toDraftRow(r) {
    return {
      id: r.key,
      key: r.key,
      label: r.label,
      unit: r.unit,
      unitMode: CATALOG_UNITS.includes(r.unit) ? 'list' : 'custom',
      rate: rateInput(r.rate),
      icon: r.icon,
      known: r.known,
      custom: r.custom,
      hidden: r.hidden,
      isNew: false,
      defaultRate: r.defaultRate,
      defaultLabel: r.defaultLabel,
      defaultUnit: r.defaultUnit,
      defaultIcon: r.defaultIcon
    };
  }

  function reloadBook(rows) {
    const src = rows || priceBook(rawOverride('pricing'), catalogRate, { includeHidden: true });
    pbRows = src.map(toDraftRow);
    newSeq = 0;
    pbLoaded = true;
  }

  // Seed on first paint, and re-seed when the stored book changes underneath
  // a CLEAN draft (Sam on his laptop while his phone is open on this page).
  // A dirty draft is never clobbered — his typing wins until he saves or
  // discards. `pbDirty` is read untracked so writing pbRows here can't feed
  // back into this effect.
  $effect(() => {
    const live = liveBook;
    if (untrack(() => pbLoaded && pbDirty)) return;
    reloadBook(live);
  });

  // Re-pricing a whole season and then closing the tab should cost a
  // confirmation, not the work. Only armed while there is something to lose.
  $effect(() => {
    if (!pbDirty) return;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  });

  /** Every key already spoken for, so a new service can't collide. */
  function takenKeys(exceptRow) {
    const s = new Set(CATALOG.map(c => c.key));
    for (const k of liveByKey.keys()) s.add(k);
    for (const r of pbRows) {
      // Compare by `id`, never by object identity: rows travel through
      // `[...pbRows]` on every reorder, so the proxy the template hands a
      // handler is not guaranteed to be the one sitting in the array.
      if (!r.key || (exceptRow && r.id === exceptRow.id)) continue;
      s.add(r.key);
    }
    return s;
  }

  function ratePathFor(row) {
    const key = row.key || slugifyServiceKey(String(row.label || '').trim(), takenKeys(row));
    return key ? `pricing.catalog.${key}.rate` : null;
  }

  /** Validated rate for a row, or NaN when the box does not hold a number. */
  function rowRate(row) {
    const path = ratePathFor(row);
    if (!path) return NaN;
    const check = validateSetting(path, row.rate);
    return check.ok ? check.value : NaN;
  }

  /** Plain-English problem with a row, or '' when it is good to save. */
  function rowIssue(row) {
    if (row.hidden) return '';
    const label = String(row.label || '').trim();
    if (!label) return 'Give this service a name.';
    if (label.length > PRICE_BOOK_LIMITS.maxLabelLen) {
      return `Name must be ${PRICE_BOOK_LIMITS.maxLabelLen} characters or fewer.`;
    }
    const unit = String(row.unit || '').trim();
    if (!unit) return 'Say how it is priced — flat, per window, per hour.';
    if (unit.length > PRICE_BOOK_LIMITS.maxUnitLen) {
      return `Unit must be ${PRICE_BOOK_LIMITS.maxUnitLen} characters or fewer.`;
    }
    const path = ratePathFor(row);
    if (!path) return 'That name has no letters or numbers in it to build an id from.';
    const check = validateSetting(path, row.rate);
    if (!check.ok) return check.error;
    return '';
  }

  const pbIssues = $derived(pbRows.map(r => rowIssue(r)));
  const pbHasIssue = $derived(pbIssues.some(Boolean));
  const pbVisibleCount = $derived(pbRows.filter(r => !r.hidden).length);
  const pbFull = $derived(pbVisibleCount >= PRICE_BOOK_LIMITS.maxServices);

  const orderNow = $derived(pbRows.filter(r => !r.isNew).map(r => r.key).join('|'));
  const orderWas = $derived(liveBook.map(r => r.key).join('|'));

  /** The diff, in the owner's language. Drives the count and the confirm. */
  const pbChanges = $derived.by(() => {
    const out = [];
    for (const row of pbRows) {
      const label = String(row.label || '').trim() || 'Untitled service';
      if (row.isNew) {
        out.push({
          kind: 'add',
          title: label,
          detail: `${moneyCents(rowRate(row) || 0)} ${String(row.unit || '').trim()}`
        });
        continue;
      }
      const live = liveByKey.get(row.key);
      if (!live) continue;
      if (row.hidden && !live.hidden) {
        out.push({ kind: 'remove', title: live.label, detail: 'taken out of the price book' });
        continue;
      }
      if (row.hidden) continue;
      if (!row.hidden && live.hidden) {
        out.push({ kind: 'restore', title: label, detail: 'back in the price book' });
      }
      const r = rowRate(row);
      if (Number.isFinite(r) && r !== live.rate) {
        out.push({
          kind: 'rate',
          title: live.label,
          detail: `${moneyCents(live.rate)} → ${moneyCents(r)}`,
          up: r > live.rate
        });
      }
      const lbl = String(row.label || '').trim();
      if (lbl && lbl !== live.label) {
        out.push({ kind: 'rename', title: live.label, detail: `renamed to “${lbl}”` });
      }
      const unit = String(row.unit || '').trim();
      if (unit && unit !== live.unit) {
        out.push({ kind: 'unit', title: live.label, detail: `${live.unit} → ${unit}` });
      }
    }
    if (orderNow !== orderWas) {
      out.push({ kind: 'order', title: 'Order', detail: 'services reordered' });
    }
    return out;
  });
  const pbDirty = $derived(pbChanges.length > 0);
  const pbChangedServices = $derived(new Set(
    pbChanges.filter(c => c.kind !== 'order').map(c => c.title)
  ).size);

  // ── Row edits (local only) ──
  function editRow(row, patch) { Object.assign(row, patch); }

  function moveRow(i, delta) {
    const j = i + delta;
    if (j < 0 || j >= pbRows.length) return;
    const next = [...pbRows];
    const [row] = next.splice(i, 1);
    next.splice(j, 0, row);
    pbRows = next;
  }

  function addRow() {
    if (pbFull) {
      toast.warn(`The price book holds ${PRICE_BOOK_LIMITS.maxServices} services.`);
      return;
    }
    newSeq += 1;
    pbRows = [...pbRows, {
      id: `new:${newSeq}`,
      key: null,
      label: '',
      unit: 'flat',
      unitMode: 'list',
      rate: '0',
      icon: 'sparkle',
      known: false, custom: true, hidden: false, isNew: true,
      defaultRate: null, defaultLabel: null, defaultUnit: null, defaultIcon: null
    }];
  }

  function removeRow(row) {
    if (row.isNew) { pbRows = pbRows.filter(r => r.id !== row.id); return; }
    editRow(row, { hidden: true });
  }
  function restoreRow(row) { editRow(row, { hidden: false }); }

  function resetRow(row) {
    if (!row.known) return;
    editRow(row, {
      label: row.defaultLabel,
      unit: row.defaultUnit,
      unitMode: CATALOG_UNITS.includes(row.defaultUnit) ? 'list' : 'custom',
      rate: rateInput(row.defaultRate),
      icon: row.defaultIcon,
      hidden: false
    });
  }

  const rowChanged = (row) => {
    if (row.isNew) return true;
    const live = liveByKey.get(row.key);
    if (!live) return false;
    if (row.hidden !== live.hidden) return true;
    if (String(row.label || '').trim() !== live.label) return true;
    if (String(row.unit || '').trim() !== live.unit) return true;
    const r = rowRate(row);
    return Number.isFinite(r) && r !== live.rate;
  };
  const rowAtDefault = (row) => (
    row.known &&
    !row.hidden &&
    String(row.label || '').trim() === row.defaultLabel &&
    String(row.unit || '').trim() === row.defaultUnit &&
    rowRate(row) === row.defaultRate
  );

  function discardBook() {
    reloadBook();
    toast.info('Price book changes discarded');
  }

  // ── Commit ──
  async function commitPriceBook() {
    if (pbSaving) return;
    if (pbHasIssue) {
      toast.error('Fix the highlighted services first.');
      return;
    }
    pbSaving = true;
    try {
      // ONE array. Every element is a saveSettings write, and the ones that
      // carry an audit row carry it on themselves — the price book's
      // structural keys (`custom`, `label`, `unit`, `icon`, `hidden`) travel
      // with the rate they belong to, so a service the owner added is one line
      // in the change log rather than six.
      const writes = [];
      const finalOrder = [];
      const taken = new Set([...CATALOG.map(c => c.key), ...liveByKey.keys()]);

      for (const row of pbRows) {
        const label = String(row.label || '').trim();
        const unit = String(row.unit || '').trim();

        // ── A service the owner added this session ──
        if (row.isNew) {
          const key = slugifyServiceKey(label, taken);
          if (!key) throw new Error(`Couldn't build an id for “${label}”.`);
          taken.add(key);
          const base = `pricing.catalog.${key}`;
          const check = validateSetting(`${base}.rate`, row.rate);
          if (!check.ok) throw new Error(check.error);
          writes.push({ path: `${base}.custom`, value: true, audit: false });
          writes.push({ path: `${base}.hidden`, value: null, audit: false });
          writes.push({ path: `${base}.label`, value: label, audit: false });
          writes.push({ path: `${base}.unit`, value: unit, audit: false });
          writes.push({ path: `${base}.icon`, value: CATALOG_ICONS.includes(row.icon) ? row.icon : 'sparkle', audit: false });
          writes.push({
            path: `${base}.rate`,
            value: check.value,
            label: `Added service · ${label}`,
            from: null
          });
          finalOrder.push(key);
          continue;
        }

        const live = liveByKey.get(row.key);
        if (!live) continue;
        const base = `pricing.catalog.${row.key}`;

        // ── A service the owner removed ──
        if (row.hidden) {
          if (row.custom) {
            // A service that only ever existed as an override — clear the whole
            // node. Firestore's merge writes can't DELETE a key from here, so
            // this leaves a `null` tombstone; priceBook() skips non-object
            // entries, so the service is gone from every surface.
            writes.push({ path: base, value: null, label: `Removed service · ${live.label}`, from: live.rate });
          } else {
            writes.push({ path: `${base}.hidden`, value: true, label: `Removed from price book · ${live.label}`, from: false });
            // A hidden compiled service keeps its slot so restoring puts it back
            // where it was.
            finalOrder.push(row.key);
          }
          continue;
        }

        finalOrder.push(row.key);

        if (live.hidden) {
          writes.push({ path: `${base}.hidden`, value: null, label: `Back in price book · ${label}`, from: true });
        }

        // ── Rate ──
        const check = validateSetting(`${base}.rate`, row.rate);
        if (!check.ok) throw new Error(check.error);
        if (check.value !== live.rate) {
          // Back at the compiled default → clear the override rather than
          // storing a value identical to the constant. Keeps the settings map
          // honest about what has actually been changed.
          const backToDefault = row.known && check.value === row.defaultRate;
          writes.push({
            path: `${base}.rate`,
            value: backToDefault ? null : check.value,
            label: `${label} rate`,
            from: live.rate
          });
        }

        // ── Name ──
        if (label !== live.label) {
          const backToDefault = row.known && label === row.defaultLabel;
          writes.push({ path: `${base}.label`, value: backToDefault ? null : label, label: `${live.label} renamed`, from: live.label });
        }

        // ── Unit ──
        if (unit !== live.unit) {
          const backToDefault = row.known && unit === row.defaultUnit;
          writes.push({ path: `${base}.unit`, value: backToDefault ? null : unit, label: `${label} unit`, from: live.unit });
        }
      }

      // The order array is rewritten on every commit so the stored list can
      // never drift from what the page shows; it only earns an audit line when
      // the visible order actually moved.
      writes.push({
        path: 'pricing.order',
        value: finalOrder,
        label: 'Price book order',
        from: liveBook.length,
        audit: orderNow !== orderWas
      });

      await saveSettings(writes);
      reloadBook();
      pbConfirmOpen = false;
      const n = pbChangedServicesAtSave;
      toast.success(n === 1 ? '1 service updated' : `${n} services updated`);
    } catch (e) {
      toast.error(actionFailed('save the price book', e));
    } finally {
      pbSaving = false;
    }
  }

  // Snapshot the count before the commit resets the draft, so the success
  // toast reports what was actually saved.
  let pbChangedServicesAtSave = $state(0);
  function openConfirm() {
    if (pbHasIssue) { toast.error('Fix the highlighted services first.'); return; }
    pbChangedServicesAtSave = pbChangedServices;
    pbConfirmOpen = true;
  }

  // ── Reset the whole book ──
  // One write: `pricing` = null clears every rate override, every rename,
  // every custom service and the order in a single stroke, and every resolver
  // reads the compiled CATALOG again.
  let resetConfirmOpen = $state(false);
  async function resetWholeBook() {
    pbSaving = true;
    try {
      await saveSettings(
        [{ path: 'pricing', value: null, label: 'Price book', from: 'custom', reason: 'reset to default' }]
      );
      reloadBook();
      resetConfirmOpen = false;
      toast.success('Price book back to its defaults');
    } catch (e) {
      toast.error(actionFailed('reset the price book', e));
    } finally {
      pbSaving = false;
    }
  }

  const bookOverridden = $derived(liveBook.some(r => r.custom || r.hidden || r.rateOverridden || r.labelOverridden || r.unitOverridden));

  // Units offered in the picker: the standard vocabulary plus anything already
  // in use, so an existing service's unit is never missing from its own list.
  const unitOptions = $derived.by(() => {
    const s = new Set(CATALOG_UNITS);
    for (const r of liveBook) if (r.unit) s.add(r.unit);
    return Array.from(s);
  });

  // ═══════════════════════════════════════════════════════════════════════
  // Change log
  // ═══════════════════════════════════════════════════════════════════════
  const auditLog = $derived(settingsAuditLog());
  const lastChanged = $derived(settingsLastChanged());
  let showAllAudit = $state(false);
  const auditShown = $derived(showAllAudit ? auditLog.slice(0, 40) : auditLog.slice(0, 8));

  /** Render an audit value with the spec's own formatter where one exists. */
  function auditValue(entry, side) {
    const v = entry?.[side];
    if (v === null || v === undefined) return 'default';
    const spec = manifestFor(entry.path);
    if (spec) return formatSettingValue(spec, v);
    if (typeof v === 'boolean') return v ? 'On' : 'Off';
    return String(v);
  }

  // ─── The section index ───────────────────────────────────────────────
  // Grouped the way the page is: who the business is, what it charges, how
  // it talks, and the housekeeping. Every id is stamped on that section's
  // header in the markup below.
  const SETTINGS_INDEX = [
    { label: 'Business', items: [
      { id: 'set-business',  label: 'Business details' },
      { id: 'set-trade',     label: 'Your trade' },
      { id: 'set-tax',       label: 'Tax' },
      { id: 'set-pricebook', label: 'Price book' },
      { id: 'set-pay',       label: 'Pay rates' }
    ] },
    { label: 'Messages', items: [
      { id: 'set-automation', label: 'Automatic messages' },
      { id: 'set-texts',      label: 'Customer replies' },
      { id: 'set-alerts',     label: 'Alerts' },
      { id: 'set-push',       label: 'Push notifications' }
    ] },
    { label: 'Records', items: [
      { id: 'set-backup',  label: 'Backup' },
      { id: 'set-access',  label: 'Who can see your workspace' },
      { id: 'set-health',  label: 'App health' },
      { id: 'set-history', label: 'Recent changes' }
    ] }
  ];
  function jumpTo(id) {
    const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
    if (!el) return;
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    try { el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }); }
    catch (_) { el.scrollIntoView(); }
  }

  // ─── On a phone, one section at a time ─────────────────────────────
  // The index used to JUMP: tap "Pay rates" and the page scrolled to it, with
  // the price book above and every automation dial below still on the same
  // scroll. That is a desktop page with a table of contents. A phone's own
  // Settings is a list of doors: the index is the page, a row pushes that
  // one section, and Back (the arrow, or the phone's own gesture — the
  // section is a history entry) returns to the list. The section rides the
  // query, so a link to "?s=set-pay" opens straight on pay rates.
  let phone = $state(false);
  $effect(() => {
    let mq = null;
    const onChange = (e) => { phone = e.matches; };
    try {
      mq = window.matchMedia('(max-width: 720px)');
      phone = mq.matches;
      mq.addEventListener('change', onChange);
    } catch (_) {}
    return () => { try { mq?.removeEventListener('change', onChange); } catch (_) {} };
  });
  const SECTION_IDS = new Set(SETTINGS_INDEX.flatMap(g => g.items.map(i => i.id)));
  // `?s=trade` is the guide's older spelling of the same door.
  const SECTION_ALIAS = { trade: 'set-trade' };
  // Two panels exist only on builds that offer their rows; a door to a room
  // that is not there is not listed, and a link to it opens on the list.
  function sectionOffered(id) {
    if (id === 'set-trade') return tradeRows.length > 0;
    if (id === 'set-texts') return commsRows.length > 0;
    return true;
  }
  const phoneSection = $derived.by(() => {
    if (!phone) return '';
    const raw = String(route.query?.s || '');
    const s = SECTION_ALIAS[raw] || raw;
    return SECTION_IDS.has(s) && sectionOffered(s) ? s : '';
  });
  // Every section panel carries this: on a phone, the one that is open
  // shows and the rest stand down; on a desktop it is inert.
  function sectCls(id) { return phone && phoneSection !== id ? 'sect-off' : ''; }
  function openSection(id) {
    if (phone) navigate('/settings?s=' + id);
    else jumpTo(id);
  }
  // A pushed section starts at its top; the router keeps scroll across a
  // query change on purpose (Comms' folder links), so this page does it.
  $effect(() => {
    void phoneSection;
    if (!phone) return;
    queueMicrotask(() => { try { document.querySelector('main.main')?.scrollTo({ top: 0 }); } catch (_) {} });
  });
</script>

{#if !allowed}
  <div class="bento">
    <Panel span={12}>
      <p class="empty-line">Settings are the owner's. Taking you back to the dashboard.</p>
    </Panel>
  </div>
{:else}

<!-- ══════════════════════════════════════════════════════════════════════
     A scalar field, rendered entirely from its spec. Every row on the page —
     business identity included — goes through this one snippet; there is no
     per-setting markup anywhere below.
     ══════════════════════════════════════════════════════════════════════ -->
{#snippet field(spec)}
  {@const st = fieldState(spec)}
  <div class="fld" class:is-dirty={st.dirty} class:is-bad={!st.ok}>
    <div class="fld-text">
      <label class="fld-label" for={fieldId(spec)}>
        {spec.label}
        {#if spec.isOverridden}<span class="fld-dot" title="Changed from the default"></span>{/if}
      </label>
      <p class="fld-help">{spec.help}</p>
    </div>

    <div class="fld-ctl">
      {#if spec.kind === 'toggle'}
        <button
          id={fieldId(spec)}
          class="sw"
          type="button"
          role="switch"
          aria-checked={st.shown === true}
          onclick={() => setDraft(spec.path, !(st.shown === true))}
        >
          <span class="sw-track"><span class="sw-knob"></span></span>
          <span class="sw-word">{st.shown === true ? 'On' : 'Off'}</span>
        </button>
      {:else if spec.control === 'select' && spec.options.length}
        <!-- A closed list is a list, not a box. settings.svelte.js ships
             `control: 'select'` beside `input: 'text'` on the choice kinds
             precisely so this row can upgrade without the manifest ever
             holding an invalid input type; validateSetting() is still the
             boundary, so nothing here can save an off-list value. -->
        <div class="in-wrap has-caret">
          <select
            id={fieldId(spec)}
            class="in"
            value={st.shown}
            aria-invalid={!st.ok}
            aria-describedby={`${fieldId(spec)}-foot`}
            onchange={(e) => setDraft(spec.path, e.currentTarget.value)}
          >
            {#each spec.options as o (o.value)}
              <option value={o.value}>{o.label}</option>
            {/each}
            <!-- A stored value no longer on the list stays selectable, or the
                 row silently rewrites the operator's answer on first render. -->
            {#if st.shown && !spec.options.some(o => o.value === st.shown)}
              <option value={st.shown}>{st.shown}</option>
            {/if}
          </select>
          <span class="in-caret" aria-hidden="true"><Icon name="chevron-down" size={13} /></span>
        </div>
      {:else}
        <div
          class="in-wrap"
          class:has-affix={spec.kind === 'money'}
          class:has-affix-end={spec.kind === 'percent' || spec.kind === 'days' || spec.kind === 'multiplier' || spec.kind === 'minutes'}
        >
          {#if spec.kind === 'money'}<span class="in-affix">$</span>{/if}
          <input
            id={fieldId(spec)}
            class="in"
            class:num={spec.input === 'number'}
            type={spec.input === 'number' ? 'text' : spec.input}
            inputmode={spec.input === 'number' ? 'decimal' : undefined}
            autocomplete="off"
            spellcheck="false"
            value={st.shown}
            aria-invalid={!st.ok}
            aria-describedby={`${fieldId(spec)}-foot`}
            oninput={(e) => setDraft(spec.path, e.currentTarget.value)}
          />
          {#if spec.kind === 'percent'}<span class="in-affix in-affix-end">%</span>{/if}
          {#if spec.kind === 'days'}<span class="in-affix in-affix-end">days</span>{/if}
          {#if spec.kind === 'multiplier'}<span class="in-affix in-affix-end">×</span>{/if}
          {#if spec.kind === 'minutes'}<span class="in-affix in-affix-end">min</span>{/if}
        </div>
      {/if}

      <div class="fld-acts">
        {#if st.dirty}
          <button class="btn btn-primary" type="button" disabled={!st.ok || st.saving} onclick={() => saveField(spec)}>
            {st.saving ? 'Saving…' : 'Save'}
          </button>
          <button class="btn btn-quiet" type="button" disabled={st.saving} onclick={() => clearDraft(spec.path)}>Cancel</button>
        {:else if spec.isOverridden}
          <button class="btn btn-quiet" type="button" disabled={st.saving} onclick={() => resetField(spec)}>
            Reset to default
          </button>
        {/if}
      </div>
    </div>

    <p class="fld-foot" id={`${fieldId(spec)}-foot`}>
      <span class="ff-item">Now <strong class="num">{formatSettingValue(spec, spec.value)}</strong></span>
      <span class="ff-sep">·</span>
      <span class="ff-item ff-default">Default {formatSettingValue(spec, spec.default)}</span>
    </p>

    {#if spec.isStale}
      <p class="fld-warn">
        <span class="wdot wdot-amber"></span>
        The saved value here didn't pass validation, so the app is running on the default. Save a new one or reset it.
      </p>
    {/if}
    {#if !st.ok}
      <p class="fld-err" role="alert">
        <span class="wdot wdot-red"></span>{st.error}
      </p>
    {/if}
    {#if st.dirty && st.ok && spec.retroRisk && spec.retroRisk !== 'none'}
      <p class="fld-warn">
        <span class="wdot" class:wdot-red={spec.retroRisk === 'total'} class:wdot-amber={spec.retroRisk !== 'total'}></span>
        {spec.retroNote}
      </p>
    {/if}
  </div>
{/snippet}

{#snippet readonlyRow(item)}
  <li class="ro-row">
    <span class="ro-name">
      {item.label}
      {#if item.isOverridden}<span class="fld-dot" title="Changed from the default"></span>{/if}
    </span>
    <span class="ro-val num">{formatSettingValue(item, item.value)}</span>
    <span class="ro-def">
      {#if item.isOverridden}default {formatSettingValue(item, item.default)}{:else}at default{/if}
    </span>
  </li>
{/snippet}

<div class="bento">

  {#if phone && phoneSection}
    <!-- The way back to the list. The section is its own history entry, so
         the phone's back gesture does the same thing. -->
    <nav class="sect-nav" aria-label="Back to the settings list">
      <button class="sect-back" type="button" onclick={() => navigate('/settings')}>
        <Icon name="arrow-left" size={16} /><span>Settings</span>
      </button>
    </nav>
  {/if}

  <!-- ───────── Header ───────── -->
  <Panel span={12} class={phone && phoneSection ? 'sect-off' : ''}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">Owner only</span>
        <h1 class="page-title">Settings</h1>
      </div>
      <span class="phead-meta">
        {#if lastChanged.at}
          Last changed {timeAgo(lastChanged.at)}{lastChanged.by ? ` by ${lastChanged.by}` : ''}
        {:else}
          Never changed
        {/if}
      </span>
    {/snippet}

    <p class="intro">
      Defaults for new work. Changing one applies from here on — a completed job
      keeps its payout and an issued invoice keeps its total.
    </p>

    <!-- THE INDEX. Thirteen sections of settings used to be one long scroll
         of headings and explanatory paragraphs, so finding "Pay rates" on a
         phone meant flicking past the price book and every automation dial.
         A grouped list, the way a phone's own Settings opens: each row jumps
         to its section. -->
    <nav class="set-index" aria-label="Settings sections">
      {#each SETTINGS_INDEX as grp (grp.label)}
        <p class="si-group">{grp.label}</p>
        <ul class="si-list">
          {#each grp.items.filter(it => sectionOffered(it.id)) as it (it.id)}
            <li>
              <button class="si-row" type="button" onclick={() => openSection(it.id)}>
                <span class="si-label">{it.label}</span>
                <span class="si-go" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
              </button>
            </li>
          {/each}
        </ul>
      {/each}
    </nav>

    <!-- The door back into the first-run guide. `onboarding:open` is
         Onboarding.svelte's documented hook (no import, no coupling); it
         clears a previous dismissal, so "Don't show this again" is finally a
         choice rather than a one-way trip. -->
    <button class="btn btn-quiet" type="button" onclick={() => window.dispatchEvent(new CustomEvent('onboarding:open'))}>Show me around</button>
  </Panel>

  <!-- ───────── Business ─────────
       The identity block — every field here flows straight onto the surfaces
       a customer sees, through the business.js resolvers. Rendered from the
       manifest like everything else; the sub-sections are presentation only. -->
  <Panel span={12} class={sectCls('set-business')}>
    {#snippet header()}
      <div class="phead" id="set-business">
        <span class="eyebrow">Business</span>
        <h2 class="phead-title">Make it yours</h2>
      </div>
      <span class="phead-meta">{businessRows.length} setting{businessRows.length === 1 ? '' : 's'}</span>
    {/snippet}

    <p class="sect-help">
      Who the business is. What you save here is what customers see — the
      letterhead and footer on invoices and quotes, the name your texts sign
      off with, the tap-to-call number, the e-transfer address, map links and
      the crew's weather. Each field says where it shows up; changing one never
      touches a document you've already sent.
    </p>

    {#each businessSections as section (section.key)}
      <div class="sub-sect">
        <p class="sub-head">
          {section.label}
          {#if section.help}<span class="sub-head-help">{section.help}</span>{/if}
        </p>
        <div class="flds">
          {#each section.items as spec (spec.path)}
            {@render field(spec)}
          {/each}
        </div>
        {#if section.key === 'place' && coordsHalfSet}
          <p class="sub-warn">
            <span class="wdot wdot-amber"></span>
            Latitude and longitude only take effect as a pair. Until you set
            {coordsHalfSet.toLowerCase()} as well, the crew's forecast stays on
            the old location.
          </p>
        {/if}
      </div>
    {/each}
  </Panel>

  <!-- ───────── Tax ───────── -->
  <Panel span={12} class={sectCls('set-tax')}>
    {#snippet header()}
      <div class="phead" id="set-tax">
        <span class="eyebrow">Tax</span>
        <h2 class="phead-title">HST on new documents</h2>
      </div>
      <span class="phead-meta">applies to documents from now on</span>
    {/snippet}

    <div class="flds">
      {#each taxRows as spec (spec.path)}
        {@render field(spec)}
      {/each}
    </div>
  </Panel>

  <!-- ───────── Price book ───────── -->
  <Panel span={12} class={sectCls('set-pricebook')}>
    {#snippet header()}
      <div class="phead" id="set-pricebook">
        <span class="eyebrow">Price book</span>
        <h2 class="phead-title">Services and rates</h2>
      </div>
      <div class="pb-head-acts">
        <span class="phead-meta">{pbVisibleCount} service{pbVisibleCount === 1 ? '' : 's'}</span>
        {#if bookOverridden}
          <button class="btn btn-quiet" type="button" onclick={() => resetConfirmOpen = true}>Reset the whole book</button>
        {/if}
      </div>
    {/snippet}

    <p class="sect-help">
      The rate that fills in when you tap a service while building a quote or an
      invoice. Every existing line keeps the rate it was written with, so
      re-pricing here never moves a document you've already sent.
    </p>

    <ul class="pb-list">
      {#each pbRows as row, i (row.id)}
        {@const issue = pbIssues[i]}
        <li class="pb-row" class:is-removed={row.hidden} class:is-bad={!!issue} class:is-new={row.isNew} class:is-changed={rowChanged(row)}>
          <div class="pb-move">
            <button
              class="ib"
              type="button"
              aria-label="Move {row.label || 'service'} up"
              disabled={i === 0}
              onclick={() => moveRow(i, -1)}
            ><Icon name="chevron-up" size={14} /></button>
            <button
              class="ib"
              type="button"
              aria-label="Move {row.label || 'service'} down"
              disabled={i === pbRows.length - 1}
              onclick={() => moveRow(i, 1)}
            ><Icon name="chevron-down" size={14} /></button>
          </div>

          <div class="pb-name">
            <input
              class="in"
              type="text"
              autocomplete="off"
              placeholder="Service name"
              maxlength={PRICE_BOOK_LIMITS.maxLabelLen}
              disabled={row.hidden}
              aria-label="Service name"
              value={row.label}
              oninput={(e) => editRow(row, { label: e.currentTarget.value })}
            />
            <span class="pb-meta">
              {#if row.isNew}
                <span class="pb-tag">New</span>
              {:else if row.custom}
                <span class="pb-tag">Yours</span>
              {:else if rowRate(row) !== row.defaultRate}
                default {moneyCents(row.defaultRate ?? 0)}
              {:else}
                at the default rate
              {/if}
            </span>
          </div>

          <div class="pb-rate">
            <div class="in-wrap has-affix">
              <span class="in-affix">$</span>
              <input
                class="in num"
                type="text"
                inputmode="decimal"
                autocomplete="off"
                spellcheck="false"
                disabled={row.hidden}
                aria-label="{row.label || 'Service'} rate"
                value={row.rate}
                oninput={(e) => editRow(row, { rate: e.currentTarget.value })}
              />
            </div>
          </div>

          <div class="pb-unit">
            {#if row.unitMode === 'list'}
              <select
                class="in"
                disabled={row.hidden}
                aria-label="{row.label || 'Service'} unit"
                value={row.unit}
                onchange={(e) => {
                  const v = e.currentTarget.value;
                  if (v === '__custom') editRow(row, { unitMode: 'custom', unit: '' });
                  else editRow(row, { unit: v });
                }}
              >
                {#each unitOptions as u (u)}
                  <option value={u}>{u}</option>
                {/each}
                <option value="__custom">Something else…</option>
              </select>
            {:else}
              <input
                class="in"
                type="text"
                autocomplete="off"
                placeholder="per…"
                maxlength={PRICE_BOOK_LIMITS.maxUnitLen}
                disabled={row.hidden}
                aria-label="{row.label || 'Service'} unit"
                value={row.unit}
                oninput={(e) => editRow(row, { unit: e.currentTarget.value })}
              />
            {/if}
          </div>

          <div class="pb-acts">
            {#if row.hidden}
              <button class="btn btn-quiet" type="button" onclick={() => restoreRow(row)}>Restore</button>
            {:else}
              {#if row.known && !rowAtDefault(row)}
                <button class="ib" type="button" aria-label="Reset {row.label} to its default" title="Reset to default" onclick={() => resetRow(row)}>
                  <Icon name="arrow-left" size={14} />
                </button>
              {/if}
              <button class="ib ib-danger" type="button" aria-label="Remove {row.label || 'service'}" title="Remove" onclick={() => removeRow(row)}>
                <Icon name="trash" size={14} />
              </button>
            {/if}
          </div>

          {#if issue}
            <p class="pb-err" role="alert"><span class="wdot wdot-red"></span>{issue}</p>
          {/if}
          {#if row.hidden && !row.isNew}
            <p class="pb-note">Won't be offered in the quote or invoice builder.</p>
          {/if}
        </li>
      {/each}
    </ul>

    <div class="pb-add">
      <button class="btn btn-quiet" type="button" disabled={pbFull} onclick={addRow}>
        <Icon name="plus" size={13} /> Add a service
      </button>
      {#if pbFull}
        <span class="pb-add-note">The book holds {PRICE_BOOK_LIMITS.maxServices} services.</span>
      {/if}
    </div>

    {#if pbDirty}
      <!-- Explicit save. Sticks to the bottom of the viewport while the price
           book is on screen so a long book never hides the commit. -->
      <div class="pb-bar">
        <span class="pb-bar-count">
          <span class="wdot wdot-cobalt"></span>
          {pbChangedServices === 1 ? '1 service changed' : `${pbChangedServices} services changed`}
          {#if pbChanges.some(c => c.kind === 'order')}<span class="pb-bar-sub">{' · '}reordered</span>{/if}
        </span>
        <span class="pb-bar-acts">
          <button class="btn btn-quiet" type="button" disabled={pbSaving} onclick={discardBook}>Discard</button>
          <button class="btn btn-primary" type="button" disabled={pbSaving || pbHasIssue} onclick={openConfirm}>
            Review &amp; save
          </button>
        </span>
      </div>
    {/if}
  </Panel>

  <!-- ───────── Automation — every automatic touch, individually dialled.
       Default-OFF by design: nothing in this app texts a customer without a
       human pressing send, so this section defines the behaviour and the
       component says plainly that none of it is armed. ───────── -->
  <Panel span={12} class={sectCls('set-automation')}>
    {#snippet header()}
      <div class="phead" id="set-automation">
        <span class="eyebrow">Automation</span>
        <h2 class="phead-title">Automatic messages</h2>
      </div>
      <span class="phead-meta">nothing sends on its own</span>
    {/snippet}
    <AutomationSettings headless />
  </Panel>

  <!-- ───────── Alerts — the interrupt layer's one surface. Per DEVICE
       (localStorage + this browser's permission), not a business setting:
       the phone in a pocket and the office laptop each get their own
       switch, which is why this panel has no admin gate and writes
       nothing to Firestore. ───────── -->
  <Panel span={12} class={sectCls('set-alerts')}>
    {#snippet header()}
      <div class="phead" id="set-alerts">
        <span class="eyebrow">Attention</span>
        <h2 class="phead-title">Alerts</h2>
      </div>
      <span class="phead-meta">per device · buzzes only when you're away</span>
    {/snippet}
    <AlertSettings />
  </Panel>

  <!-- ───────── Push — the CLOSED-app channel. Also per device: the
       subscription belongs to this browser on this phone. What IS shared is
       enforcement — category picks and quiet hours are stored on the
       subscription doc (pushSubs) and honoured server-side in
       sendPushToOwners, because a closed app can't decline anything. ───────── -->
  <Panel span={12} class={sectCls('set-push')}>
    {#snippet header()}
      <div class="phead" id="set-push">
        <span class="eyebrow">Attention</span>
        <h2 class="phead-title">Push notifications</h2>
      </div>
      <span class="phead-meta">per device · works with the app closed</span>
    {/snippet}
    <PushSettings />
  </Panel>

  <!-- ───────── Pay rates. The component refuses to save until pay.js is
       actually reading these, so it can never claim a rate change took
       effect when the app is still on the compiled constants. ───────── -->
  <Panel span={12} class={sectCls('set-pay')}>
    {#snippet header()}
      <div class="phead" id="set-pay">
        <span class="eyebrow">Crew</span>
        <h2 class="phead-title">Pay rates</h2>
      </div>
      <span class="phead-meta">history keeps what it was stamped with</span>
    {/snippet}
    <PaySettings />
  </Panel>

  <!-- ───────── Your trade ─────────
       Deliberately below every money block: these rows change WORDS on the
       operator's own screens, and nothing else. No price moves, no payout
       moves, and no document already sent re-words itself — each row says so
       in its own retro note.

       This is the only editor for the white-label vocabulary layer.
       trades.js's resolvers are installed by main.js before mount, so a save
       here re-renders the words across the app on the next tick; with nothing
       saved, every resolver returns the compiled window-cleaning literal it
       has always returned (v2/scripts/tenancy-identity.test.mjs deep-equals
       the whole vocabulary across the install to prove it). ───────── -->
  {#if tradeRows.length > 0}
  <Panel span={12} class="sect-trade {sectCls('set-trade')}">
    {#snippet header()}
      <div class="phead" id="set-trade">
        <span class="eyebrow">Your trade</span>
        <h2 class="phead-title">What you do, and what it's called</h2>
      </div>
      <span class="phead-meta">words only · no price changes</span>
    {/snippet}

    <p class="sect-help">
      Picking a trade sets the words this app uses for your crew and your work,
      and the services it suggests for a new price book. It never sets a rate —
      those stay yours. If your team calls itself something else, type it in
      below; the boxes win over the trade.
    </p>

    <div class="flds">
      {#each tradeRows as spec (spec.path)}
        {@render field(spec)}
      {/each}
    </div>

    <!-- ───────── The services the trade suggests ─────────
         The other half of the sentence above. `kitBlockers()` decides whether
         this workspace may take a kit at all; when it refuses, the reasons are
         printed instead of the button, because an offer that would be turned
         down teaches people to distrust every other control on the page. -->
    {#if kit}
      <div class="kit">
        <p class="sub-head">
          Suggested services
          <span class="sub-head-help">{kit.blurb}</span>
        </p>

        {#if kitStops.length > 0}
          {#each kitStops as why, i (i)}
            <p class="kit-stop">{why}</p>
          {/each}
          <p class="kit-stop">Your price book stays exactly as it is. Add or rename services in the price book above.</p>
        {:else if !kitOpen}
          <button class="btn btn-quiet" type="button" onclick={() => (kitOpen = true)}>
            Suggest services for {kit.trade}
          </button>
          <p class="kit-fine">
            {kitRows.length} service{kitRows.length === 1 ? '' : 's'}, no prices — kits never
            set a rate. You put the numbers in before anything is written.
          </p>
        {:else}
          <ul class="kit-list">
            {#each kitRows as svc (svc.key)}
              <li class="kit-row">
                <span class="kit-name">
                  {svc.label}
                  <span class="kit-basis">
                    {svc.basis}{#if svc.inherited} Leave the box empty and it keeps the rate the app already ships for this service.{/if}
                  </span>
                </span>
                <span class="kit-unit">{svc.unit}</span>
                <span class="kit-price">
                  <span class="kit-affix">$</span>
                  <input
                    class="in num"
                    type="text"
                    inputmode="decimal"
                    autocomplete="off"
                    spellcheck="false"
                    aria-label="Rate for {svc.label}"
                    value={kitPrices[svc.key] ?? ''}
                    oninput={(e) => (kitPrices[svc.key] = e.currentTarget.value)}
                  />
                </span>
              </li>
            {/each}
          </ul>

          <div class="kit-acts">
            <button class="btn btn-primary" type="button" disabled={kitSaving || kitRows.length === 0} onclick={applyKit}>
              {kitSaving ? 'Adding…' : `Add ${kitRows.length} service${kitRows.length === 1 ? '' : 's'}`}
            </button>
            <button class="btn btn-quiet" type="button" disabled={kitSaving} onclick={() => { kitOpen = false; kitPrices = {}; }}>
              Cancel
            </button>
          </div>
          <p class="kit-fine">
            A service you leave blank is added with no rate of its own. One the
            app already ships keeps its built-in rate; a brand-new one fills in
            as $0 until you price it in the price book above. Nothing you have
            already quoted or invoiced changes either way.
          </p>
        {/if}
      </div>
    {/if}
  </Panel>
  {/if}

  <!-- ───────── Texts ─────────
       One switch and one measurement. The switch is a COST control: the server
       forwards every inbound customer reply to the owner's phone as a second,
       billed message unless this is off. The measurement is the meter's own
       month document — read, never estimated, and blank rather than zero when
       it cannot be read. ───────── -->
  {#if commsRows.length > 0}
  <Panel span={12} class={sectCls('set-texts')}>
    {#snippet header()}
      <div class="phead" id="set-texts">
        <span class="eyebrow">Texts</span>
        <h2 class="phead-title">When a customer replies</h2>
      </div>
      <span class="phead-meta">every reply lands in Comms either way</span>
    {/snippet}

    <div class="flds">
      {#each commsRows as spec (spec.path)}
        {@render field(spec)}
      {/each}
    </div>

    <div class="sub-sect">
      <p class="sub-head">
        This month
        <span class="sub-head-help">Message segments the server counted for {usageMonth}.</span>
      </p>
      <ul class="use-list">
        <li class="use-row">
          <span class="use-name">Sent</span>
          <span class="use-val num">
            {#if usage.state === 'ready' && usage.out != null}{usage.out.toLocaleString('en-CA')}{:else}not measured{/if}
          </span>
          <span class="use-unit">segments out</span>
        </li>
        <li class="use-row">
          <span class="use-name">Received</span>
          <span class="use-val num">
            {#if usage.state === 'ready' && usage.in != null}{usage.in.toLocaleString('en-CA')}{:else}not measured{/if}
          </span>
          <span class="use-unit">segments in</span>
        </li>
      </ul>
      <p class="use-note">
        {#if usage.state === 'loading'}
          Reading the meter…
        {:else if usage.state === 'denied'}
          This device can't read the meter yet. Nothing is missing — the counts
          are on the server and are still being written.
        {:else if usage.state === 'unknown-tenant'}
          This workspace has no meter id yet, so there is nothing to read.
        {:else if usage.state === 'none'}
          No traffic has been counted this month yet.
        {:else}
          A long text is more than one segment, and that is what a carrier
          bills.{usage.zone ? ` Counted on the ${usage.zone} calendar.` : ''}{usage.at ? ` Last counted ${timeAgo(usage.at)}.` : ''}
        {/if}
      </p>
    </div>
  </Panel>
  {/if}

  <!-- ───────── Backup — the local copy of the book.
       Export only. Reads what the app already has open and writes one file to
       this device; it touches no Firestore state, and there is deliberately no
       restore-from-file (see lib/backup.js for why). ───────── -->
  <Panel span={12} class={sectCls('set-backup')}>
    {#snippet header()}
      <div class="phead" id="set-backup">
        <span class="eyebrow">Your records</span>
        <h2 class="phead-title">Keep a copy</h2>
      </div>
      <span class="phead-meta">saves to this device</span>
    {/snippet}
    <BackupPanel />
  </Panel>

  <!-- ───────── Who can see your workspace ─────────
       The consent surface for support access. lib/SupportAccessPanel.svelte is
       the ONLY importer of lib/supportAccess.svelte.js, and that is load-
       bearing: the module's zero-import property is what lets its suite compare
       its vocabulary to functions/support.js in plain node. ───────── -->
  <Panel span={12} class={sectCls('set-access')}>
    {#snippet header()}
      <div class="phead" id="set-access">
        <span class="eyebrow">Your records</span>
        <h2 class="phead-title">Who can see your workspace</h2>
      </div>
      <span class="phead-meta">nothing opens without you</span>
    {/snippet}
    <SupportAccessPanel />
  </Panel>

  <!-- ───────── App health — the field-recovery lever. ─────────
       Shows which build THIS device runs vs what's deployed, and one tap
       that clears every cache + reloads fresh. This is the answer to a
       phone wedged mid-upgrade ("the app is totally fucked") without
       walking anyone through deleting and reinstalling the PWA. -->
  <Panel span={12} class={sectCls('set-health')}>
    {#snippet header()}
      <div class="phead" id="set-health">
        <span class="eyebrow">This device</span>
        <h2 class="phead-title">App health</h2>
      </div>
      <span class="phead-meta">version + force update</span>
    {/snippet}
    <AppHealth />
  </Panel>

  <!-- ───────── Orphaned settings, read-only ─────────
       Renders only when a manifest group has no editor anywhere on this page.
       Today that is none of them; the block is the safety net that stops a
       future tunable from existing with nowhere to see it. -->
  {#if readOnlyGroups.length > 0}
  <Panel span={6} class={sectCls('set-history')}>
    {#snippet header()}
      <div class="phead">
        <span class="eyebrow">Elsewhere</span>
        <h2 class="phead-title">No editor yet</h2>
      </div>
      <span class="phead-meta">read-only here</span>
    {/snippet}

    <p class="sect-help">
      These are live in the app but nothing on this page can change them yet.
      They're shown so no number the business runs on is invisible.
    </p>

    {#each readOnlyGroups as g (g.key)}
      <div class="ro-group">
        <p class="ro-head">{g.label}<span class="ro-head-help">{g.help}</span></p>
        <ul class="ro-list">
          {#each g.items as item (item.path)}
            {@render readonlyRow(item)}
          {/each}
        </ul>
        {#if g.items.some(i => i.retroRisk === 'total')}
          <p class="fld-warn">
            <span class="wdot wdot-red"></span>
            One of these is recomputed live for the whole of history — changing it
            rewrites past revenue, not just future. It is not frozen anywhere.
          </p>
        {/if}
      </div>
    {/each}
  </Panel>
  {/if}

  <!-- ───────── Change log ─────────
       Shares the row with the orphan panel when there is one; takes the full
       width when there isn't, so the page never ends on a half-empty row. -->
  <Panel span={readOnlyGroups.length > 0 ? 6 : 12} class={sectCls('set-history')}>
    {#snippet header()}
      <div class="phead" id="set-history">
        <span class="eyebrow">History</span>
        <h2 class="phead-title">Recent changes</h2>
      </div>
      <span class="phead-meta">{auditLog.length} of last {SETTINGS_AUDIT_MAX}</span>
    {/snippet}

    {#if auditLog.length === 0}
      <p class="empty-line">Nothing has been changed yet — every setting is at its shipped default.</p>
    {:else}
      <ul class="log-list">
        {#each auditShown as e, i (e.at + ':' + e.path + ':' + i)}
          <li class="log-row">
            <span class="log-when">{timeAgo(e.at)}</span>
            <span class="log-what">
              <span class="log-label">{e.label || e.path}</span>
              <span class="log-move">
                <span class="log-from num">{auditValue(e, 'from')}</span>
                <Icon name="arrow-right" size={11} />
                <span class="log-to num">{auditValue(e, 'to')}</span>
              </span>
            </span>
            <span class="log-who">{e.by || '—'}</span>
          </li>
        {/each}
      </ul>
      {#if auditLog.length > 8}
        <button class="btn btn-quiet log-more" type="button" onclick={() => showAllAudit = !showAllAudit}>
          {showAllAudit ? 'Show less' : `Show ${Math.min(auditLog.length, 40) - 8} more`}
        </button>
      {/if}
    {/if}
  </Panel>

</div>

<!-- ───────── Diff confirm ───────── -->
<Modal bind:open={pbConfirmOpen} title="Save the price book?" size="md">
  <p class="cf-lead">
    {pbChangedServices === 1 ? '1 service changed' : `${pbChangedServices} services changed`}.
    New rates apply to quote and invoice lines you build from here on. Documents
    you've already sent keep the rates they were written with.
  </p>
  <ul class="cf-list">
    {#each pbChanges as c, i (c.kind + ':' + c.title + ':' + i)}
      <li class="cf-row">
        <span class="cf-kind" data-kind={c.kind}>
          {#if c.kind === 'add'}Added
          {:else if c.kind === 'remove'}Removed
          {:else if c.kind === 'restore'}Restored
          {:else if c.kind === 'rate'}Rate
          {:else if c.kind === 'rename'}Renamed
          {:else if c.kind === 'unit'}Unit
          {:else}Order{/if}
        </span>
        <span class="cf-title">{c.title}</span>
        <span class="cf-detail num" class:up={c.up === true} class:down={c.up === false}>{c.detail}</span>
      </li>
    {/each}
  </ul>

  {#snippet footer()}
    <button class="btn btn-quiet" type="button" disabled={pbSaving} onclick={() => pbConfirmOpen = false}>Back to editing</button>
    <button class="btn btn-primary" type="button" disabled={pbSaving} onclick={commitPriceBook}>
      {pbSaving ? 'Saving…' : 'Save price book'}
    </button>
  {/snippet}
</Modal>

<!-- ───────── Whole-book reset confirm ───────── -->
<Modal bind:open={resetConfirmOpen} title="Reset the whole price book?" size="sm">
  <p class="cf-lead">
    Every rate, name, unit and custom service goes back to what the app shipped
    with, and your ordering is cleared. Quotes and invoices you've already built
    are untouched — they carry their own rates.
  </p>
  {#snippet footer()}
    <button class="btn btn-quiet" type="button" disabled={pbSaving} onclick={() => resetConfirmOpen = false}>Keep my prices</button>
    <button class="btn btn-danger" type="button" disabled={pbSaving} onclick={resetWholeBook}>
      {pbSaving ? 'Resetting…' : 'Reset to defaults'}
    </button>
  {/snippet}
</Modal>

{/if}

<style>
  /* ───────── Section headers — shared page voice ───────── */
  .phead { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
  .page-title {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.02em;
    line-height: 1;
    color: var(--ink-0);
  }
  .phead-title {
    font-family: var(--font-display);
    font-size: var(--t-lg);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    line-height: 1;
  }
  .phead-meta {
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
    align-self: flex-start;
  }
  .intro, .sect-help {
    margin: 0;
    max-width: 68ch;
    font-size: var(--t-sm);
    font-weight: 500;
    line-height: 1.55;
    color: var(--ink-2);
  }
  .sect-help { margin-bottom: var(--s-2); }
  /* The "Show me around" row under the intro — .intro is margin:0 by design,
     so the door needs its own air rather than sitting on the paragraph. */
  .intro + .btn { margin-top: var(--s-4); }

  /* ── The index — a grouped list: small group captions, hairline rows, a
        chevron. It sits under the intro; "Show me around" follows it. ── */
  .set-index { display: flex; flex-direction: column; margin-top: var(--s-4); max-width: 560px; }
  .si-group {
    margin: var(--s-4) 0 var(--s-1);
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    letter-spacing: 0.01em;
  }
  .si-group:first-child { margin-top: 0; }
  .si-list {
    list-style: none; margin: 0; padding: 0;
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: var(--panel-2-fill);
    overflow: hidden;
  }
  .si-list li + li { border-top: 1px solid var(--line); }
  .si-row {
    appearance: none; width: 100%;
    display: flex; align-items: center; justify-content: space-between; gap: var(--s-3);
    min-height: 48px;
    padding: 0 var(--s-3) 0 var(--s-4);
    background: transparent; border: none; color: inherit; font: inherit;
    text-align: left; cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) { .si-row:hover { background: var(--fill-hover); } }
  .si-row:active { background: var(--fill-hover); }
  .si-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .si-label { font-size: var(--t-base); font-weight: 500; color: var(--ink-0); }
  .si-go { color: var(--ink-4); display: inline-flex; }
  /* A jumped-to section lands with a little air above its heading (the page
     scroller already starts below the topbar). */
  :global(.phead[id^="set-"]) { scroll-margin-top: var(--s-4); }
  .set-index + .btn { margin-top: var(--s-4); }
  .empty-line { color: var(--ink-3); font-size: var(--t-sm); }

  /* ─── Phone: one section at a time ─── the class is set on the Panel from
     here, so the rule is global to reach the panel element it lands on. */
  :global(.atlas-panel.sect-off) { display: none; }
  .sect-nav { grid-column: 1 / -1; }
  .sect-back {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: var(--s-1);
    min-height: 44px;
    padding: 0 var(--s-3) 0 0;
    background: transparent;
    border: none;
    color: var(--accent);
    font: inherit;
    font-size: var(--t-base);
    font-weight: 500;
    cursor: pointer;
  }
  .sect-back:active { opacity: 0.6; }
  .sect-back:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-sm); }

  /* ───────── Business sub-sections ─────────
     Presentation only — the manifest keeps one 'business' group; these
     headings fan its rows into scannable clusters. Same voice as .ro-head. */
  .sub-sect { margin-top: var(--s-4); }
  .sub-sect:first-of-type { margin-top: var(--s-3); }
  .sub-head {
    margin: 0;
    padding-bottom: var(--s-1);
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-1);
    border-bottom: 1px solid var(--line);
  }
  .sub-head-help { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }

  /* ───────── The starter-kit block ─────────
     Lives inside the trade panel, under its fields. Hairline rows, one price
     box each, and the same .btn recipe as the rest of the page. No card. */
  .kit { margin-top: var(--s-4); }
  .kit .btn { margin-top: var(--s-2); }
  .kit-stop {
    margin: var(--s-2) 0 0;
    max-width: 72ch;
    font-size: var(--t-xs);
    font-weight: 500;
    line-height: 1.55;
    color: var(--ink-3);
  }
  .kit-fine {
    margin: var(--s-2) 0 0;
    max-width: 72ch;
    font-size: var(--t-xs);
    font-weight: 500;
    line-height: 1.55;
    color: var(--ink-3);
  }
  .kit-list { list-style: none; margin: var(--s-2) 0 0; padding: 0; }
  .kit-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 96px) 116px;
    gap: var(--s-3);
    align-items: center;
    padding: 9px 0;
    border-top: 1px solid var(--line);
  }
  .kit-row:first-child { border-top: none; }
  .kit-name {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-1);
  }
  .kit-basis { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); line-height: 1.45; }
  .kit-unit { font-size: var(--t-xs); font-weight: 500; color: var(--ink-2); }
  .kit-price { position: relative; display: flex; align-items: center; min-width: 0; }
  .kit-price .in { padding-left: 26px; }
  .kit-affix {
    position: absolute;
    left: 12px;
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-3);
    pointer-events: none;
  }
  .kit-acts { display: flex; flex-wrap: wrap; gap: var(--s-2); margin-top: var(--s-3); }

  /* ───────── The meter ─────────
     Two hairline rows, ink-first and tabular. "not measured" is a WORD in the
     value slot, never a zero — a denied read and a quiet month must not look
     the same. No chart, deliberately. */
  .use-list { list-style: none; margin: var(--s-2) 0 0; padding: 0; }
  .use-row {
    display: grid;
    grid-template-columns: minmax(0, 130px) auto minmax(0, 1fr);
    gap: var(--s-3);
    align-items: baseline;
    padding: 8px 0;
    border-top: 1px solid var(--line);
  }
  .use-row:first-child { border-top: none; }
  .use-name { font-size: var(--t-sm); font-weight: 500; color: var(--ink-2); }
  .use-val {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .use-unit { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }
  .use-note {
    margin: var(--s-2) 0 0;
    max-width: 72ch;
    font-size: var(--t-xs);
    font-weight: 500;
    line-height: 1.55;
    color: var(--ink-3);
  }
  /* A note that belongs to a whole sub-section rather than to one row — today
     only the latitude/longitude pairing rule. Same amber-dot voice as
     .fld-warn, its own spacing because it sits under .flds, not inside a row. */
  .sub-warn {
    margin: var(--s-2) 0 0;
    display: flex;
    align-items: flex-start;
    gap: 8px;
    max-width: 68ch;
    font-size: var(--t-xs);
    font-weight: 500;
    line-height: 1.5;
    color: var(--ink-2);
  }

  /* ───────── Scalar fields ─────────
     Open hairline-ruled rows, not cards. Left column carries the label and
     the guidance; right column carries the control and its actions; the
     footnote under both states the live value and the default. */
  .flds { display: flex; flex-direction: column; }
  .fld {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(200px, 260px);
    gap: var(--s-2) var(--s-6);
    align-items: start;
    padding: var(--s-4) 0;
    border-top: 1px solid var(--line);
  }
  .fld:first-child { border-top: none; padding-top: var(--s-2); }
  .fld-text { grid-column: 1; min-width: 0; }
  .fld-ctl {
    grid-column: 2;
    grid-row: 1 / span 2;
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    min-width: 0;
  }
  .fld-foot, .fld-warn, .fld-err { grid-column: 1; }

  .fld-label {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    letter-spacing: 0;
  }
  /* Tone as a dot, never a tinted chip. */
  .fld-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--cwc-cobalt-2);
    flex: none;
  }
  .fld-help {
    margin: 5px 0 0;
    max-width: 62ch;
    font-size: var(--t-label);
    font-weight: 500;
    line-height: 1.5;
    color: var(--ink-3);
  }
  .fld-foot {
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 7px;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
  }
  .fld-foot strong {
    font-weight: 600;
    color: var(--ink-1);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    /* A review URL is the longest value on this page — it wraps rather than
       forcing the panel to scroll sideways. */
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .ff-sep { opacity: 0.45; }

  .fld-warn, .fld-err {
    margin: 6px 0 0;
    display: flex;
    align-items: flex-start;
    gap: 8px;
    max-width: 68ch;
    font-size: var(--t-xs);
    font-weight: 500;
    line-height: 1.5;
    color: var(--ink-2);
  }
  .fld-err { color: var(--negative); }
  .wdot {
    width: 6px; height: 6px;
    border-radius: 50%;
    flex: none;
    margin-top: 6px;
    background: var(--ink-3);
  }
  .wdot-amber  { background: var(--amber); }
  .wdot-red    { background: var(--negative); }
  .wdot-cobalt { background: var(--cwc-cobalt-2); }

  /* ───────── Controls ───────── */
  .in-wrap { position: relative; display: flex; align-items: center; min-width: 0; }
  .in {
    appearance: none;
    width: 100%;
    min-width: 0;
    background: var(--bg-3);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 500;
    padding: 9px 12px;
    min-height: 38px;
    transition: border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .in.num {
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    font-weight: 600;
  }
  .in:hover:not(:disabled) { border-color: var(--line-2); }
  .in:focus-visible {
    outline: none;
    border-color: var(--accent-edge);
    background: var(--bg-2);
    box-shadow: 0 0 0 1px var(--accent-edge);
  }
  .in:disabled { opacity: 0.45; cursor: not-allowed; }
  select.in { cursor: pointer; padding-right: 30px; }
  .in-wrap.has-affix .in { padding-left: 26px; }
  .in-affix {
    position: absolute;
    left: 11px;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-3);
    pointer-events: none;
  }
  .in-affix-end { left: auto; right: 12px; }
  .in-wrap.has-affix-end .in { padding-right: 46px; }
  .is-bad .in { border-color: rgba(221, 122, 110, 0.45); }
  /* The picker's own caret. `appearance: none` above removes the native one,
     and a select with no caret reads as a text box that ignores typing. */
  .in-caret {
    position: absolute;
    right: 11px;
    display: flex;
    color: var(--ink-3);
    pointer-events: none;
  }
  .in-wrap.has-caret .in { padding-right: 32px; }

  /* Toggle — a switch, not a checkbox. 44px tall target on every device. */
  .sw {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 10px;
    background: transparent;
    border: none;
    padding: 6px 0;
    min-height: 38px;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .sw-track {
    width: 40px; height: 23px;
    border-radius: var(--r-pill);
    background: var(--bg-3);
    border: 1px solid var(--panel-line);
    display: inline-flex;
    align-items: center;
    padding: 2px;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
    flex: none;
  }
  .sw-knob {
    width: 17px; height: 17px;
    border-radius: 50%;
    background: var(--ink-3);
    transition: transform var(--d-norm) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .sw[aria-checked="true"] .sw-track { background: var(--accent-solid); border-color: var(--accent-solid); }
  .sw[aria-checked="true"] .sw-knob  { transform: translateX(17px); background: #fff; }
  .sw-word { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); }
  .sw:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 3px; border-radius: var(--r-sm); }

  /* ───────── Buttons ───────── */
  .fld-acts { display: flex; flex-wrap: wrap; gap: var(--s-2); }
  .btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 0 14px;
    min-height: 34px;
    border-radius: var(--r-md);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0;
    white-space: nowrap;
    cursor: pointer;
    border: 1px solid var(--panel-line);
    background: var(--bg-3);
    color: var(--ink-1);
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .btn:hover:not(:disabled) { background: #232327; border-color: var(--line-2); color: var(--ink-0); }
  .btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  .btn:disabled { opacity: 0.42; cursor: not-allowed; }
  /* SOLID accent under a white label — the one place --accent-solid is used. */
  .btn-primary { background: var(--accent-solid); border-color: var(--accent-solid); color: #fff; }
  .btn-primary:hover:not(:disabled) { background: var(--accent-solid-hover); border-color: var(--accent-solid-hover); color: #fff; }
  .btn-quiet { background: transparent; }
  .btn-quiet:hover:not(:disabled) { background: rgba(255,255,255,0.05); }
  .btn-danger { background: var(--danger-solid); border-color: var(--danger-solid); color: #fff; }
  .btn-danger:hover:not(:disabled) { background: var(--danger-solid-hover); border-color: var(--danger-solid-hover); color: #fff; }

  /* Icon button — square, quiet, 44px touch target via the ::after pad. */
  .ib {
    appearance: none;
    position: relative;
    width: 30px; height: 30px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--r-sm);
    background: transparent;
    border: 1px solid transparent;
    color: var(--ink-3);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
    flex: none;
  }
  .ib:hover:not(:disabled) { background: rgba(255,255,255,0.06); color: var(--ink-0); }
  .ib:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  .ib:disabled { opacity: 0.28; cursor: not-allowed; }
  .ib-danger:hover:not(:disabled) { color: var(--negative); }

  /* ───────── Price book ───────── */
  .pb-head-acts { display: inline-flex; align-items: center; gap: var(--s-3); flex-shrink: 0; }
  .pb-list { list-style: none; padding: 0; margin: var(--s-2) 0 0; display: flex; flex-direction: column; }
  .pb-row {
    position: relative;
    display: grid;
    grid-template-columns: 30px minmax(0, 1fr) 116px minmax(120px, 170px) auto;
    gap: var(--s-2) var(--s-3);
    align-items: center;
    /* The 10px left inset is the rail's gutter — every row is indented by it
       so a changed row's rail never sits outside the panel's own padding. */
    padding: 10px 0 10px 10px;
    border-top: 1px solid var(--line);
  }
  .pb-row:first-child { border-top: none; }
  /* A changed row carries one accent dot in its gutter — an edit waiting to
     be saved is the exception worth marking, and a dot is how this app marks
     one (it was a 2px cobalt rail). */
  .pb-row.is-changed::before {
    content: '';
    position: absolute;
    left: 0; top: 24px;
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--accent);
  }
  .pb-row.is-removed .pb-name .in,
  .pb-row.is-removed .pb-rate,
  .pb-row.is-removed .pb-unit { opacity: 0.5; }
  .pb-row.is-removed .pb-name .in { text-decoration: line-through; }

  .pb-move { display: flex; flex-direction: column; gap: 1px; }
  .pb-move .ib { width: 28px; height: 22px; }
  .pb-name { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .pb-meta {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pb-tag {
    display: inline-block;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-2);
  }
  .pb-acts { display: inline-flex; align-items: center; gap: 2px; justify-self: end; }
  .pb-err, .pb-note {
    grid-column: 1 / -1;
    margin: 2px 0 4px;
    display: flex;
    align-items: flex-start;
    gap: 8px;
    font-size: var(--t-xs);
    font-weight: 500;
    line-height: 1.5;
  }
  .pb-err { color: var(--negative); }
  .pb-note { color: var(--ink-3); }

  .pb-add {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    flex-wrap: wrap;
    /* Matches .pb-row's rail gutter so the whole block reads as one column. */
    padding: var(--s-4) 0 0 10px;
    border-top: 1px solid var(--line);
  }
  .pb-add-note { font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; }

  /* The commit bar. Sticky to the bottom of the scroller so a long book can
     never hide the save; solid fill + one top hairline, no blur.

     It used to keep a 76px right gutter for the floating quick-add and
     assistant discs. Neither paints here any more (the assistant disc is a
     toolbar glyph, and the quick-add disc stands down on Settings), so the
     bar runs to its own edge. */
  .pb-bar {
    position: sticky;
    /* Pinned to the scrollport edge, not the content edge: .main is padded
       at the bottom, and bottom:0 left the next rows scrolling past BELOW
       the bar. The offset is that padding at each breakpoint. */
    bottom: calc(-1 * (var(--s-9) + var(--safe-b)));
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
    padding: var(--s-3) 0;
    background: var(--bg-0);
    border-top: 1px solid var(--line-2);
  }
  .pb-bar-count {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    min-width: 0;
  }
  .pb-bar-count .wdot { margin-top: 0; }
  .pb-bar-sub { font-weight: 500; color: var(--ink-3); }
  .pb-bar-acts { display: inline-flex; gap: var(--s-2); flex-shrink: 0; }

  /* ───────── Read-only mirror ───────── */
  .ro-group + .ro-group { margin-top: var(--s-5); }
  .ro-head {
    margin: 0 0 var(--s-2);
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--ink-1);
  }
  .ro-head-help { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); }
  .ro-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .ro-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 88px);
    gap: var(--s-3);
    align-items: baseline;
    padding: 8px 0;
    border-top: 1px solid var(--line);
  }
  .ro-row:first-child { border-top: none; }
  .ro-name {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: var(--t-sm);
    font-weight: 500;
    color: var(--ink-2);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ro-val {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .ro-def {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    text-align: right;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* ───────── Change log ───────── */
  .log-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .log-row {
    display: grid;
    grid-template-columns: 74px minmax(0, 1fr) 64px;
    gap: var(--s-3);
    align-items: baseline;
    padding: 9px 0;
    border-top: 1px solid var(--line);
  }
  .log-row:first-child { border-top: none; }
  .log-when {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .log-what { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .log-label {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .log-move {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    min-width: 0;
  }
  .log-move :global(svg) { flex: none; opacity: 0.6; }
  .log-from { text-decoration: line-through; opacity: 0.7; }
  .log-to { color: var(--ink-1); font-weight: 600; }
  .log-who {
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    text-align: right;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .log-more { margin-top: var(--s-3); }

  /* ───────── Confirm sheets ───────── */
  .cf-lead {
    margin: 0 0 var(--s-4);
    font-size: var(--t-sm);
    font-weight: 500;
    line-height: 1.55;
    color: var(--ink-2);
  }
  .cf-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
  .cf-row {
    display: grid;
    grid-template-columns: 74px minmax(0, 1fr) auto;
    gap: var(--s-3);
    align-items: baseline;
    padding: 9px 0;
    border-top: 1px solid var(--line);
  }
  .cf-row:first-child { border-top: none; }
  .cf-kind { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }
  .cf-kind[data-kind="add"] { color: var(--ink-1); }
  .cf-kind[data-kind="remove"] { color: var(--ink-0); font-weight: 600; }
  .cf-title {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-1);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cf-detail {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    white-space: nowrap;
  }
  .cf-detail.up { color: var(--ink-1); }
  .cf-detail.down { color: var(--ink-0); font-weight: 600; }

  /* ───────── Phones ─────────
     One column everywhere, 44px targets, and the price-book row re-flows
     into name / (rate · unit) / actions so nothing is ever crushed. */
  @media (max-width: 900px) {
    .fld {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--s-3);
    }
    .fld-ctl { grid-column: 1; grid-row: auto; }
    .fld-foot, .fld-warn, .fld-err { grid-column: 1; }
    .in, select.in { min-height: 44px; font-size: var(--t-base); }
    .btn { min-height: 44px; padding: 0 16px; font-size: var(--t-sm); }
    .fld-acts .btn { flex: 1 1 auto; }
    .sw { min-height: 44px; }
    .ib { width: 44px; height: 44px; }
    .pb-move .ib { width: 44px; height: 44px; }

    /* Re-flow: name + actions, then rate + reorder, then the unit on its own
       full-width line. Nothing under 44px, nothing crushed at 375px. */
    /* The name takes the whole first line (it was cut to "Window Cleaning ·
       Both side" beside a lone trash button); rate, reorder and remove share
       the second. */
    .pb-row {
      grid-template-columns: minmax(0, 1fr) auto auto;
      gap: var(--s-2);
      padding: var(--s-3) 0 var(--s-3) 10px;
      align-items: center;
    }
    .pb-name { grid-column: 1 / -1; grid-row: 1; }
    .pb-acts { grid-column: 3; grid-row: 2; }
    .pb-rate { grid-column: 1; grid-row: 2; }
    .pb-move {
      grid-column: 2; grid-row: 2;
      flex-direction: row;
      gap: var(--s-1);
      justify-self: end;
    }
    .pb-unit { grid-column: 1 / -1; grid-row: 3; }
    .pb-bar {
      /* The mobile tab bar owns the physical bottom edge — the commit bar
         parks directly above it. */
      bottom: calc(-1 * var(--s-8));
      padding-bottom: var(--s-2);
    }
    /* The count takes its own line so both buttons get a full 44px row. */
    .pb-bar-count { flex: 1 0 100%; }
    .pb-bar-acts { flex: 1 1 auto; }
    .pb-bar-acts .btn { flex: 1 1 auto; }

    .ro-row { grid-template-columns: minmax(0, 1fr) auto; }
    .kit-row { grid-template-columns: minmax(0, 1fr) 116px; }
    .kit-unit { grid-column: 1; grid-row: 2; }
    .kit-price { grid-column: 2; grid-row: 1 / span 2; }
    .use-row { grid-template-columns: minmax(0, 1fr) auto; }
    .use-unit { grid-column: 1 / -1; }
    .ro-def { grid-column: 1 / -1; text-align: left; }
    .log-row { grid-template-columns: minmax(0, 1fr) auto; }
    .log-when { order: 2; text-align: right; }
    .log-what { order: 1; }
    .log-who { display: none; }
    .cf-row { grid-template-columns: 66px minmax(0, 1fr); }
    .cf-detail { grid-column: 2; }
  }
</style>
