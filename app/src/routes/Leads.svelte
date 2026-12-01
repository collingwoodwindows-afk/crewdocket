<script>
  import { onMount } from 'svelte';
  import { store, canManage, createLead, updateLead, updateClient, setLeadStatus, assignLeadTo } from '../lib/store.svelte.js';
  import { defaultSalesperson } from '../lib/people.js';
  import { navigate } from '../lib/router.svelte.js';
  // `drills` is read, not only written: the row whose drill is open stays
  // marked (see `.is-open` in the stylesheet).
  import { drills, lastOpened, openLead, openClient } from '../lib/drills.svelte.js';
  import { money, moneyExact, relativeDay, daysSince, colorFor, initials, whoLabel } from '../lib/format.js';
  import { formatPhone, phoneMatches, normalizePhone } from '../lib/comms.svelte.js';
  import { rowSwipe, longPress } from '../lib/comms/ui.js';
  import { directionsUrl } from '../lib/maps.js';
  import ActionMenu from '../lib/ActionMenu.svelte';
  import { STAGE_META } from '../lib/leadStages.js';
  import { actionFailed } from '../lib/firestore.js';
  import { flip } from 'svelte/animate';
  import { fly } from 'svelte/transition';
  import Icon from '../lib/Icon.svelte';
  import QuickContacts from '../lib/QuickContacts.svelte';
  import Panel from '../lib/Panel.svelte';
  import Metric from '../lib/Metric.svelte';
  import EmptyState, { isDayOne } from '../lib/EmptyState.svelte';
  import LeadImport from '../lib/LeadImport.svelte';
  import LeadFormPanel from '../lib/LeadFormPanel.svelte';
  import { formHasDelivered } from '../lib/leadForm.js';
  import { timingShort, timingUrgent } from '../lib/leadTiming.js';
  import { toast } from '../lib/toast.svelte.js';
  import { recall, rememberAll } from '../lib/viewMemory.js';

  // ── ROLE GUARD ────────────────────────────────────────────────────────
  // The pipeline carries every inbound enquiry's name, phone, email and
  // address before they are even a client. CommandPalette already refused
  // to LIST /leads for a non-manager (:89) — but the route itself was open,
  // so any other door (a typed hash, NotFound's suggestion list, a shared
  // link) walked straight in. A hidden row is not a guard. Same shape as
  // Contractors.svelte:49.
  onMount(() => {
    if (!canManage()) navigate('/dashboard');
  });

  // ─── Row swipe (touch) ─── the same shell Jobs, Clients and Quotes carry.
  // On a phone a lead is a two-line row: drag it right to move it to the
  // next stage, left for Call, Text and Email. The foot of buttons that made
  // every card four lines deep is gone on touch — those verbs live in the
  // trays and, with everything else, in the drill.
  let swipeOn = $state(false);
  $effect(() => {
    let mq = null;
    const onChange = (e) => { swipeOn = e.matches; };
    try {
      mq = window.matchMedia('(hover: none)');
      swipeOn = mq.matches;
      mq.addEventListener('change', onChange);
    } catch (_) {}
    return () => { try { mq?.removeEventListener('change', onChange); } catch (_) {} };
  });
  // The tray verb is the stage you land in, one word: the card's own button
  // says "Mark contacted", a tray 92px wide says "Contacted".
  const SWIPE_VERB = { new: 'Contacted', contacted: 'Quoted', quoted: 'Won' };

  // ─── Hold a card for its menu (touch) ─── the same gesture the Jobs list
  // and the roster carry. The trays hold the stage verb and the three ways to
  // reach them; the menu carries all of it in words, plus Directions and
  // Copy address, for the thumb that would rather hold than flick.
  let ctxLead = $state(null);
  let ctxMenu = $state(null);
  const ctxItems = $derived.by(() => {
    const l = ctxLead;
    if (!l) return [];
    const st = STAGES.find(s => s.k === (l.status || 'new')) || STAGES[0];
    const who = l.name || 'this lead';
    const e164 = normalizePhone(l.phone || '');
    const addr = String(l.address || '').trim();
    const out = [{ key: 'open', label: 'Open lead', icon: 'external', onclick: () => openLeadAny(l) }];
    if (st.k === 'new' || st.k === 'contacted' || st.k === 'quoted') {
      out.push({ key: 'stage', label: st.action, icon: 'check', onclick: () => advanceStage(l) });
    }
    if (e164) {
      out.push({ key: 'call', label: 'Call ' + who, icon: 'phone', onclick: () => { stampContacted(l); location.href = 'tel:' + e164; } });
      out.push({ key: 'text', label: 'Text ' + who, icon: 'messages', onclick: () => { stampContacted(l); location.href = 'sms:' + e164; } });
    }
    if (l.email) {
      out.push({ key: 'email', label: 'Email ' + who, icon: 'mail', onclick: () => { stampContacted(l); location.href = 'mailto:' + l.email; } });
    }
    if (addr) {
      out.push({ key: 'dir', label: 'Directions', icon: 'map-pin', onclick: () => window.open(directionsUrl(addr), '_blank', 'noopener') });
      out.push({ key: 'copy', label: 'Copy address', icon: 'copy', onclick: async () => {
        try { await navigator.clipboard.writeText(addr); toast.success('Address copied'); }
        catch (_) { toast.error('Could not copy'); }
      } });
    }
    return out;
  });
  function holdRow(l) { ctxLead = l; ctxMenu?.show(); }

  // ─── State ───
  // ── VIEW MEMORY ───────────────────────────────────────────────────────
  // Leads has more view state than any other list — five controls, including
  // the kanban/list switch, which is a PREFERENCE and not a filter: an
  // operator who works in list view had to re-pick it every single time they
  // came back to the page. See lib/viewMemory.js. Drag state (dragId /
  // dragOver) is deliberately not remembered; it describes a gesture that
  // ended when the page unmounted.
  let q          = $state(recall('leads', 'q', ''));            // search
  let layout     = $state(recall('leads', 'layout', 'kanban')); // kanban | list
  let stageFilter = $state(recall('leads', 'stageFilter', 'all'));   // for list view: all | <stage>
  let sourceFilter = $state(recall('leads', 'sourceFilter', 'all')); // all | web | direct | referral

  // ─── Pipeline stages ───
  // Same shape as legacy + v2: new → contacted → quoted → booked | lost.
  // Shared with LeadDrill via leadStages.js so colors/labels never drift.
  const STAGES = STAGE_META;
  const STAGE_NEXT = {
    new: 'contacted',
    contacted: 'quoted',
    quoted: 'booked',
    booked: 'new',
    lost: 'new'
  };

  // daysSince now imported from format.js — returns Infinity for missing
  // dates (lastContacted is often unset), so callers test Number.isFinite().

  // ─── Response urgency ───
  // Speed to lead is the single biggest conversion lever in this trade, so the
  // board's tone dot answers ONE question: has anyone replied to this person,
  // and how long ago? The old "temperature" collapsed two very different
  // states into the same colour — a lead touched three days ago and a lead
  // that arrived three days ago and was NEVER answered both read "Warm".
  // Untouched is now its own state and it is the loud one, because it is the
  // only one where the business is still losing the deal by doing nothing.
  // Booked/lost leads carry no urgency — the stage already says the outcome.
  //   never contacted   → Uncontacted (red dot, age spelled out)
  //   touched ≤ 3 days  → In play     (green)
  //   touched 4–7 days  → Follow up   (amber)
  //   touched > 7 days  → Going cold  (muted)
  function urgencyOf(l) {
    const stage = String(l.status || 'new').toLowerCase();
    if (stage === 'booked' || stage === 'lost') return null;
    if (!l.lastContacted) {
      const a = daysSince(l.createdAt);
      const age = Number.isFinite(a) ? a : null;
      return {
        key: 'untouched',
        label: age == null ? 'Never contacted'
             : age <= 0    ? 'Came in today · never contacted'
             :               `Never contacted · waiting ${age} day${age === 1 ? '' : 's'}`
      };
    }
    const d = daysSince(l.lastContacted);
    if (!Number.isFinite(d)) return null;
    if (d <= 3) return { key: 'active', label: d === 0 ? 'Touched today' : `Touched ${d}d ago` };
    if (d <= 7) return { key: 'follow', label: `Follow up · ${d}d since last touch` };
    return         { key: 'cold',   label: `Going cold · ${d}d since last touch` };
  }

  // Stamp lastContacted whenever a tap-to-call/text/email fires. Quiet —
  // no toast; the user is mid-action.
  async function stampContacted(l) {
    try {
      const nowIso = new Date().toISOString();
      if (l._origin === 'client') {
        await updateClient(l.id, { lastContacted: nowIso });
      } else {
        await updateLead(l.id, { lastContacted: nowIso });
      }
    } catch (_) { /* silent — link still navigates */ }
  }

  // ─── Unified lead view: formspree leads + clients-as-leads ───
  // Two underlying entities, surfaced as one list. We keep them tagged with
  // `_origin` so save/open routes to the right helper.
  // Sales is a full operator — sees ALL leads, same as admin. (Previously
  // sales only saw assigned web leads, but Ian needs the full pipeline view
  // to triage and assign himself.)
  const role          = $derived(store.currentUser?.role || 'cleaner');
  const isAdminUser   = $derived(role === 'admin' || role === 'owner' || role === 'sales');
  const isSalesUser   = $derived(role === 'sales');
  const myName        = $derived((store.currentUser?.displayName || '').toLowerCase().trim());

  function visibleForRole(l) {
    if (isAdminUser) return true;
    return false;
  }

  // Normalize a phone/email/name for duplicate matching. Phones strip every
  // non-digit so "+1 (705) 555-1234" matches "7055551234". Email is trimmed
  // + lowercased. Name is lowercased + collapses whitespace.
  function normPhone(p) { return String(p || '').replace(/\D/g, ''); }
  function normEmail(e) { return String(e || '').trim().toLowerCase(); }
  function normName(n)  { return String(n || '').trim().toLowerCase().replace(/\s+/g, ' '); }

  // Index of non-lead clients keyed by phone digits + email — used to detect
  // when a lead is actually an already-converted client sitting in the list.
  // This is how "Clare in leads but already a client" gets caught: when she
  // came in as a web form lead, the converter stamped status='booked' +
  // _convertedTo on the lead but didn't delete it. Without this index she
  // shows up forever in the pipeline.
  const clientIndex = $derived.by(() => {
    const byId    = new Map();
    const byPhone = new Map();
    const byEmail = new Map();
    const byName  = new Map();
    for (const c of (store.clients || [])) {
      if (c?.type === 'lead') continue; // only count real clients
      byId.set(c.id, c);
      const p = normPhone(c.phone);
      const e = normEmail(c.email);
      const n = normName(c.name);
      if (p) byPhone.set(p, c);
      if (e) byEmail.set(e, c);
      if (n) byName.set(n, c);
    }
    return { byId, byPhone, byEmail, byName };
  });

  // Annotate each lead with a `_dupClient` reference if it's already a client.
  // Matches by `_convertedTo` first (explicit conversion stamp), then by
  // exact phone or email match, then a name-only fallback. Phone/email beats
  // name to avoid false positives (two Sams, two Janes).
  function findDupClient(l) {
    const { byId, byPhone, byEmail, byName } = clientIndex;
    if (l._convertedTo) {
      // byId only holds real (non-lead) clients, so a hit is already the
      // type-checked match — no linear scan over the ever-growing archive.
      const c = byId.get(l._convertedTo);
      if (c) return c;
    }
    const p = normPhone(l.phone);
    if (p && byPhone.has(p)) return byPhone.get(p);
    const e = normEmail(l.email);
    if (e && byEmail.has(e)) return byEmail.get(e);
    const n = normName(l.name);
    if (n && byName.has(n)) return byName.get(n);
    return null;
  }

  // ─── THE FRONT DOOR ─────────────────────────────────────────────────────
  // Every business has a request form (lib/leadForm.js): a link customers use
  // to ask for a quote, which files the request here. Until one has come in,
  // this page says where to put the link — the instant a request lands
  // (`_createdBy: 'leadForm'`), the notice is gone for good: no dismissal to
  // store, nothing to reset.
  const webDoorConnected = $derived(formHasDelivered(store.leads));
  let formOpen = $state(false);

  const allLeads = $derived.by(() => {
    const formspree = (store.leads || []).map(l => ({
      ...l,
      _origin: 'lead',
      _displayId: 'L' + l.id
    }));
    const clientLeads = (store.clients || [])
      .filter(c => c?.type === 'lead')
      .map(c => ({
        id: c.id,
        name: c.name || '',
        phone: c.phone || '',
        email: c.email || '',
        address: c.address || '',
        service: c.service || '',
        notes: c.notes || '',
        // The legacy `leadStatus` is the v2 `status` for these records.
        status: (c.leadStatus || c.status || 'new'),
        total: Number(c.total) || 0,
        source: c.source || (c.webLead ? 'web' : 'direct'),
        soldBy: c.soldBy || null,
        assignedTo: c.assignedTo || null,
        assignedAt: c.assignedAt || null,
        lastContacted: c.lastContacted || null,
        createdAt: c.createdAt || c._createdAt || '',
        webLead: !!c.webLead,
        _convertedTo: c._convertedTo || null,
        _origin: 'client',
        _displayId: 'C' + c.id
      }));
    // Tag every record with its duplicate-client (if any), a final archived
    // flag (status=booked/lost OR matched client), and a precomputed search
    // haystack. The records are fresh local copies (spread/literal above),
    // so annotating in place avoids a second per-lead object allocation on
    // every store tick. Sorted newest-first ONCE here — downstream filters
    // (search keystrokes, stage buckets) never re-sort.
    const out = [...formspree, ...clientLeads].filter(visibleForRole);
    for (const l of out) {
      const dup = findDupClient(l);
      // 'won' is the older spelling of booked. Read as an unknown stage it
      // fell into the New column — a sold job offering "Mark contacted" —
      // and counted as active against a pipeline tile that didn't.
      if (String(l.status || '').toLowerCase() === 'won') l.status = 'booked';
      const stage = String(l.status || 'new').toLowerCase();
      l._dupClient = dup;
      // A request that came in AFTER they were already a client is new work
      // from a customer you have (or someone on their phone) — it stays open.
      // Only the lead that BECAME the client, or one left over from before,
      // is filed away as "already a client".
      const leadAt = String(l.createdAt || '');
      const clientAt = String(dup?.createdAt || dup?._createdAt || '');
      l._repeat = !!dup && !l._convertedTo && !!leadAt && !!clientAt && leadAt > clientAt &&
        (stage === 'new' || stage === 'contacted' || stage === 'quoted');
      l._archived  = stage === 'booked' || stage === 'lost' || (!!dup && !l._repeat);
      // Lowercased text haystack for search — phone stays on phoneMatches()
      // so digit-normalized queries ("705 555") keep working.
      l._search = [l.name, l.email, l.service, ...(Array.isArray(l.tags) ? l.tags : [])]
        .join('\n').toLowerCase();
    }
    out.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    return out;
  });

  // Active vs archived split. Active = working pipeline (new/contacted/quoted
  // not yet converted). Archived = booked, lost, or already a client.
  const activeLeads   = $derived(allLeads.filter(l => !l._archived));
  const archivedLeads = $derived(allLeads.filter(l =>  l._archived));

  // Admin: hand a web lead to the salesperson, or take it back.
  const salesperson = $derived(defaultSalesperson());
  async function toggleAssignToSales(l) {
    const newAssignee = l.assignedTo ? null : (salesperson?.name || null);
    if (!l.assignedTo && !newAssignee) return;
    try {
      if (l._origin === 'client') {
        await updateClient(l.id, {
          assignedTo: newAssignee,
          assignedAt: newAssignee ? new Date().toISOString() : null
        });
      } else {
        await assignLeadTo(l.id, newAssignee);
      }
      toast.success(newAssignee ? `Assigned to ${newAssignee}` : 'Unassigned');
    } catch (e) { toast.error(actionFailed(newAssignee ? 'assign this lead' : 'unassign this lead', e)); }
  }

  function openLeadAny(l) {
    if (l._origin === 'client') openClient(l.id);
    else openLead(l.id);
  }

  /**
   * The mirror of openLeadAny: is THIS row the one whose drill is showing?
   * It lives beside its opener on purpose — the two must never drift, or a
   * row marks itself while a different sheet is up. A client-origin row
   * opens the CLIENT drill and openClient() coerces with Number(), so the
   * match coerces the same way; everything else opens the lead drill.
   * The null guard matters: both slots rest at null, and a row with no id
   * would otherwise match a closed drill and mark itself permanently.
   */
  function heldLead(l) {
    if (!l || l.id == null) return false;
    return l._origin === 'client'
      ? drills.clientId === Number(l.id)
      : drills.leadId === l.id;
  }
  /**
   * The row whose drill you just CLOSED — the "you were here" landmark, one
   * step later in time than heldLead(). Mirrors heldLead's origin split and
   * its Number() coercion exactly; a looser compare here would mark the wrong
   * card the day an id arrives as a string, which is the same trap the
   * comment above heldLead was written for.
   *
   * Guarded on BOTH drill slots being at rest, not just the one this row
   * would use: with the client drill up, a lead-origin row must not also
   * light its seen rail, or two rows on the board claim to be "the one" at
   * once.
   */
  function seenLead(l) {
    if (!l || l.id == null) return false;
    if (drills.leadId !== null || drills.clientId !== null) return false;
    return l._origin === 'client'
      ? lastOpened.clientId === Number(l.id)
      : lastOpened.leadId === l.id;
  }

  async function saveStage(l, stage) {
    try {
      const nowIso = new Date().toISOString();
      const patch = { status: stage };
      // Stamp stage-transition timestamps for the activity feed.
      if (stage === 'quoted') patch.quotedAt = nowIso;
      if (stage === 'booked') patch.wonAt    = nowIso;
      if (stage === 'lost')   patch.lostAt   = nowIso;
      if (l._origin === 'client') {
        // Client-leads use the legacy `leadStatus` field too.
        await updateClient(l.id, { ...patch, leadStatus: stage });
      } else {
        await updateLead(l.id, patch);
      }
      toast.success(`Moved to ${stage}`);
    } catch (e) {
      toast.error(actionFailed('move the lead to ' + (STAGE_META.find(sm => sm.k === stage)?.label || stage).toLowerCase(), e));
    }
  }

  function advanceStage(l) {
    const cur = l.status || 'new';
    const next = STAGE_NEXT[cur] || 'new';
    saveStage(l, next);
  }

  // ─── Filtering ───
  // Default view = active pipeline (new/contacted/quoted that aren't already
  // clients). The "Archive" toggle reveals booked/lost/already-converted
  // leads — useful for auditing duplicates but not what you want to see day
  // to day. This is how Clare ("converted but still in leads") stops being
  // a paper cut: she lives in Archive, not in the working view.
  let viewMode = $state(recall('leads', 'viewMode', 'active')); // active | archive
  // The worklist switch: show ONLY leads nobody has answered yet. Set from the
  // speed-to-lead band, cleared by the same button or by "Clear filters".
  let onlyUntouched = $state(recall('leads', 'onlyUntouched', false));
  // One effect for the page's whole view state — declared here because
  // viewMode/onlyUntouched are the last two to exist. Every value is a scalar
  // and every one of them has a visible control that can clear it.
  $effect(() => {
    rememberAll('leads', { q, layout, stageFilter, sourceFilter, viewMode, onlyUntouched });
  });
  const term = $derived(q.trim().toLowerCase());
  const visible = $derived.by(() => {
    const source = viewMode === 'archive' ? archivedLeads : activeLeads;
    return source.filter(l => {
      if (onlyUntouched && l.lastContacted) return false;
      if (stageFilter !== 'all' && (l.status || 'new') !== stageFilter) return false;
      if (sourceFilter !== 'all') {
        const src = l.source || (l.webLead ? 'web' : 'direct');
        if (sourceFilter !== src) return false;
      }
      if (term && !(l._search.includes(term) || phoneMatches(l.phone, term))) return false;
      return true;
    });
  });
  // Active vs archived counts for the toggle. `dupCount` = leads that map to
  // an existing client — these are silent duplicates the owner should fix.
  const archiveCount = $derived(archivedLeads.length);
  const dupCount     = $derived(allLeads.filter(l => l._dupClient && !l._repeat).length);

  // Buckets built from the pre-sorted allLeads stay newest-first — no
  // per-keystroke re-sort needed.
  const byStage = $derived.by(() => {
    const map = new Map(STAGES.map(s => [s.k, []]));
    for (const l of visible) {
      const s = String(l.status || 'new').toLowerCase();
      const bucket = map.has(s) ? s : 'new';
      map.get(bucket).push(l);
    }
    return map;
  });

  // ─── KPIs ───
  // "Open" = active pipeline only (excludes archived/converted). Won/Lost
  // count all-time (those are conversion-rate stats, archive matters).
  const kpis = $derived.by(() => {
    const open      = activeLeads.filter(l => ['new', 'contacted', 'quoted'].includes(l.status || 'new'));
    const quoted    = activeLeads.filter(l => l.status === 'quoted');
    const won       = allLeads.filter(l => l.status === 'booked');
    const lost      = allLeads.filter(l => l.status === 'lost');
    const decided   = won.length + lost.length;
    const winRate   = decided ? Math.round((won.length / decided) * 100) : null;
    const pipeline  = quoted.reduce((s, l) => s + (Number(l.total) || 0), 0);
    const wonValue  = won.reduce((s, l) => s + (Number(l.total) || 0), 0);
    return { all: allLeads.length, active: activeLeads.length, open: open.length, quoted: quoted.length, won: won.length, lost: lost.length, winRate, pipeline, wonValue };
  });

  // Avatar helpers shared with Clients/Quotes/Invoices visual language —
  // imported from format.js for one source of truth (flat pro palette).
  const avatarColor = colorFor;

  // ─── Presentational derives (no data mutation) ───
  // Everything below only READS already-computed reactive state (allLeads,
  // activeLeads, kpis, byStage) to shape the command header + columns.
  // Nothing here filters, sorts, or writes — pure view scaffolding.

  // Source mix — web / direct / referral split across WHATEVER the user is
  // currently looking at (active pipeline or archive), so the source filter
  // chips always count the list they actually narrow.
  const sourceMix = $derived.by(() => {
    const m = { web: 0, direct: 0, referral: 0 };
    for (const l of (viewMode === 'archive' ? archivedLeads : activeLeads)) {
      const src = l.source || (l.webLead ? 'web' : 'direct');
      if (src === 'web') m.web++;
      else if (src === 'referral') m.referral++;
      else m.direct++;
    }
    return m;
  });

  // ─── The call-now list ───
  // Never-contacted leads in the working pipeline, OLDEST FIRST. An unanswered
  // enquiry rots: the one that has waited longest is the one about to hire
  // whoever called them back. This is the only list on the page that is not
  // newest-first, and that inversion is the whole point.
  const untouched = $derived.by(() =>
    activeLeads
      .filter(l => !l.lastContacted)
      .slice()
      .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))
  );
  const untouchedCount = $derived(untouched.length);
  // How long the worst offender has been waiting — the number that decides
  // whether this band is a nudge or an emergency.
  const oldestWait = $derived.by(() => {
    const d = daysSince(untouched[0]?.createdAt);
    return Number.isFinite(d) ? Math.max(0, d) : null;
  });

  // Hero subtitle — one dense line of pipeline truth for the command header.
  // COUNT-honest (the Jobs pattern — see its "No jobs on the board yet"):
  // a money fact only appears when the thing it measures exists. This line
  // used to open an empty database on "$0.00 in active quotes · $0.00 won"
  // — two assertions about money that doesn't exist, on the first screen a
  // prospective buyer of this app would ever see. When the count is zero
  // the line names the state instead; before the store is ready an empty
  // pipeline is UNKNOWN, and loading gets its own voice.
  const heroSub = $derived.by(() => {
    if (allLeads.length === 0) {
      return store.loadState === 'loading'
        ? 'Loading your leads…'
        : 'No leads on the board yet — new enquiries land here';
    }
    // Leads with the count: the line used to open on a bare lower-case
    // fragment ("nothing quoted yet") when nothing had been quoted.
    // Nothing open: say so, not "0 active leads · nothing quoted yet".
    const parts = [activeLeads.length ? `${activeLeads.length} active lead${activeLeads.length === 1 ? '' : 's'}` : 'No open leads'];
    if (kpis.quoted > 0) parts.push(money(kpis.pipeline) + ' in active quotes');
    else if (activeLeads.length) parts.push('nothing quoted yet');
    // "$0 won" over a booking with no amount on the lead; the count says it.
    if (kpis.won > 0) parts.push(kpis.wonValue > 0 ? money(kpis.wonValue) + ' won' : kpis.won + ' won');
    // One booking is not a rate: "100% win rate" over a single lead.
    if (kpis.winRate != null && kpis.won + kpis.lost >= 3) parts.push(kpis.winRate + '% win rate');
    return parts.join(' · ');
  });
  // Wrap hygiene (display only): heroSub's ·-separated units, so each atomic
  // phrase ("$4,200 in active quotes", "62% win rate") renders in a nowrap
  // span and the line wraps BETWEEN units, never mid-phrase.
  const heroSubParts = $derived(heroSub.split(' · '));

  // ─── New lead ───
  // store.createLead owns the write now — the `formspreeLeads || leads` alias
  // read, the write back to `formspreeLeads`, and the id allocated INSIDE the
  // patch builder from `raw` (patchData re-runs it against fresh server state,
  // so an id baked off a stale snapshot cannot collide with a lead the webhook
  // or another device just appended). This page and QuickAddFab each carried
  // their own identical copy of that rule; the alias is the one whose breakage
  // has already destroyed real data, so it lives in exactly one place, beside
  // createClient / createQuote / createInvoice.
  // DOUBLE-SUBMIT. This page had no `busy` guard anywhere in it — a grep for
  // `busy|saving|disabled=` returned zero hits across 2,000 lines. `newLead()`
  // is an await against Firestore, and on a phone on a bad connection that
  // await is long enough to look like nothing happened, so the operator taps
  // again. Two taps, two ids, two blank leads in the pipeline — and the drill
  // that opens belongs to the second one, so the first is invisible until it
  // turns up as a duplicate later.
  //
  // The flag also drives `disabled` on the button, which is the half that
  // actually communicates: a guard that silently swallows the second tap
  // still reads as a dead button.
  // THE RECOVERY DOOR. Every enquiry that arrived while the website webhook
  // was disconnected is still in Formspree's own dashboard; this is the paste
  // that brings them across. It creates lead records and contacts nobody.
  let importOpen = $state(false);

  let creating = $state(false);
  async function newLead() {
    if (creating) return;
    creating = true;
    try {
      const id = await createLead();
      openLead(id);
      toast.success('Lead created');
    } catch (e) { toast.error(actionFailed('create a lead', e)); }
    finally { creating = false; }
  }

  // ── CLAIM `quickadd:lead` ─────────────────────────────────────────────
  // QuickAddFab dispatches a CANCELABLE `quickadd:lead` and, if nobody
  // catches it, runs its own createLead(). That fallback is the right default
  // — it means the FAB never dead-taps — but it is a SECOND create path with
  // a SECOND busy flag, and the two cannot see each other: with the FAB open
  // over this page, one tap on each button was two leads.
  // The handshake QuickAddFab documents at :96 exists for exactly this. Now
  // that this page has a guard worth having, it claims the event: one create
  // path, one flag, on the page you are standing on. Registered only while
  // this route is mounted, so the FAB's fallback still serves every other
  // page unchanged.
  function onQuickAddLead(e) {
    e.preventDefault();
    newLead();
  }
  onMount(() => {
    window.addEventListener('quickadd:lead', onQuickAddLead);
    return () => window.removeEventListener('quickadd:lead', onQuickAddLead);
  });

  // ─── Drag-to-reassign-stage (desktop kanban) ───
  let dragId    = $state(null);
  let dragOver  = $state(null);
  function onDragStart(e, l) {
    dragId = l._displayId;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', l._displayId);
    }
  }
  function onDragOverCol(e, stage) {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    dragOver = stage;
  }
  function onDragLeaveCol(stage) {
    if (dragOver === stage) dragOver = null;
  }
  async function onDropCol(e, stage) {
    e.preventDefault();
    const id = dragId;
    dragId = null;
    dragOver = null;
    if (!id) return;
    const lead = allLeads.find(x => x._displayId === id);
    if (!lead || (lead.status || 'new') === stage) return;
    await saveStage(lead, stage);
  }

  // ─── Presentational-only view shaping ─────────────────────────────────
  // Display strings + tiny view models for the command header and the column
  // panels. None of these change a computed value — they read the same
  // `kpis` / `activeLeads` derives the logic above already built.

  // The three command-header headline numbers (Pipeline / Quoted / Won),
  // mirrored straight from kpis. Pipeline = active open count; money lives
  // on Quoted (active quote value) and Won (closed value).
  const headerMetrics = $derived([
    {
      // The headline number stays "how much is open"; the SUB is where the
      // page shouts, because an unanswered enquiry is the only thing here
      // that costs money by being ignored.
      label: 'In pipeline',
      value: String(kpis.open),
      // "all answered" is a result — it can't be true of zero leads.
      sub: untouchedCount > 0
        ? `${untouchedCount} never contacted`
        : kpis.active > 0 ? `${kpis.active} active · all answered` : 'no active leads',
      tone: untouchedCount > 0 ? 'negative' : 'neutral'
    },
    {
      label: 'Quoted value',
      value: money(kpis.pipeline),
      sub: `${kpis.quoted} active quote${kpis.quoted === 1 ? '' : 's'}`,
      tone: 'gold'
    },
    {
      label: 'Won',
      value: money(kpis.wonValue),
      // A rate needs a few decisions behind it — "100% win" off one sale is
      // the chip the header already waits on (three decided).
      sub: kpis.winRate == null || kpis.won + kpis.lost < 3 ? `${kpis.won} closed` : `${kpis.won} closed · ${kpis.winRate}% win`,
      tone: 'positive'
    }
  ]);

  // Source filter chips — the cockpit's one chip shape, carrying live counts.
  // Replaces both the old segmented source control AND the separate
  // "active source mix" strip: one row of chips answers where deals come
  // from and narrows to them in the same gesture. A zero-count source hides
  // unless it's the one currently selected (so you can always get back out).
  const sourcePills = $derived([
    { key: 'all',      label: 'All',      n: null },
    { key: 'web',      label: 'Web',      n: sourceMix.web },
    { key: 'direct',   label: 'Direct',   n: sourceMix.direct },
    { key: 'referral', label: 'Referral', n: sourceMix.referral }
  ].filter(c => c.key === 'all' || c.n > 0 || sourceFilter === c.key));

  // ─── Footer aggregate + split empty state (cockpit vocabulary) ──────────
  // What the list currently on screen is worth. Presentational read of the
  // same `visible` list the rows render — no filter logic lives here.
  const visibleTotal = $derived(visible.reduce((s, l) => s + (Number(l.total) || 0), 0));
  const isNarrowed = $derived(q.trim() !== '' || sourceFilter !== 'all' || stageFilter !== 'all' || onlyUntouched);
  function clearFilters() { q = ''; sourceFilter = 'all'; stageFilter = 'all'; onlyUntouched = false; }
  // Workspace-wide emptiness, not pipeline emptiness — see EmptyState.isDayOne.
  const dayOne = $derived(isDayOne(store));
  // No lead has EVER landed (active or archived). The business may be busy —
  // clients, jobs, invoices — so dayOne is false, and the page used to open
  // with a search box, "Active 0 / Archive 0", a layout switch and a one-chip
  // "Source: All" filter over "Capture inbound leads from the web form". Until
  // the first lead, it is the day-one state: what lands here, and the form.
  const noLeadsEver = $derived(store.loadState === 'ready' && allLeads.length === 0);
  // The page before its first lead. The subtitle already says "No leads on
  // the board yet", so the list's own "Working pipeline · 0 leads" header and
  // the empty state's "No leads yet" title stand down, and the header's
  // Request form button leaves the empty state's to stand alone — it was the
  // same thing said three times, and the same button twice.
  const firstEmpty = $derived(isAdminUser && viewMode !== 'archive' && !isNarrowed && (dayOne || noLeadsEver) && allLeads.length === 0 && store.loadState !== 'loading');

  // Per-column source label for a card's meta line — one word, muted, in the
  // same slot on every card so the eye never hunts for it.
  function sourceLabel(l) {
    if (l.source === 'referral') return 'referral';
    if (l.webLead || l.source === 'web') return 'website';
    return 'call / text';
  }
  const daysWord = (n) => (n === 1 ? '1 day' : n + ' days');
</script>

<div class="bento">

  <!-- ───────── Command header ─────────
       Unboxed hero band on the shared deck scaffold (command-band + cb-stack)
       — matches Jobs/Invoices/Quotes/Crew/Clients. Pipeline / quoted / won
       headline numbers, then search, source filters + view/layout toggles. -->
  <section class="command-band cb-stack" data-span="12">
    <div class="cb-head-row" class:cb-solo={firstEmpty}>
      <div class="cmd-id">
        <span class="eyebrow">Requests and enquiries</span>
        <h1 class="cmd-title">Leads</h1>
        <p class="cmd-sub">{#each heroSubParts as part, pi}{#if pi > 0}{' · '}{/if}<span class:nw={heroSubParts.length > 1}>{part}</span>{/each}</p>
      </div>
      <!-- The page's ONE primary action, in the same slot Jobs / Invoices /
           Quotes put theirs. It used to be a <Button> floating at the end of
           the control bar — a different shape, in a different place, for the
           same job on the same instrument. -->
      <div class="cmd-actions">
        {#if !firstEmpty}
        <button class="imp-btn" type="button" onclick={() => formOpen = true} title="The link customers use to ask you for a quote">
          <Icon name="link" size={14} />
          <span>Request form</span>
        </button>
        {/if}
        <button class="new-btn" type="button" onclick={newLead} disabled={creating}>
          <Icon name="plus" size={15} />
          <span>{creating ? 'Creating…' : 'New lead'}</span>
        </button>
      </div>
    </div>

    {#if store.loadState === 'ready' && !webDoorConnected && allLeads.length > 0}
      <!-- (An empty pipeline's own message already offers the form.) -->
      <!-- One line, a dot and a sentence: a fact about a door, not an alarm.
           Hidden until the book has loaded, so it can never claim "not
           connected" about data it has not read yet. -->
      <p class="door-notice" role="status">
        <span class="door-dot" aria-hidden="true"></span>
        <span class="door-text"><strong>Let customers ask for a quote online.</strong> Put your request form on your website, Google profile and Facebook, and every request lands here — <button class="door-act" type="button" onclick={() => formOpen = true}>get the link</button>.</span>
      </p>
    {/if}

    <div class="cmd-metrics">
      {#each headerMetrics as m (m.label)}
        <div class="cmd-metric cmd-metric-static">
          <Metric label={m.label} value={m.value} sub={m.sub} tone={m.tone} />
        </div>
      {/each}
    </div>

    <!-- Two vocabularies, cleanly split: SEG switches which dataset you're
         looking at (pipeline vs archive, board vs list); PILLS narrow the
         rows inside it. The old "active source mix" strip is gone — the
         source chips now carry those counts and act on them. -->
    {#if !noLeadsEver}
    <div class="cmd-controls">
      <label class="cmd-search" aria-label="Search leads">
        <Icon name="search" size={15} />
        <input
          type="search"
          bind:value={q}
          placeholder="Search leads, phone, email…"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="none"
          spellcheck="false"
          enterkeyhint="search"
        />
      </label>

      <div class="seg" role="group" aria-label="Pipeline view">
        <button class="seg-btn" class:on={viewMode === 'active'}  onclick={() => viewMode = 'active'}  type="button">
          Active <span class="seg-n">{activeLeads.length}</span>
        </button>
        <button class="seg-btn" class:on={viewMode === 'archive'} onclick={() => { viewMode = 'archive'; onlyUntouched = false; }} type="button">
          Archive <span class="seg-n">{archiveCount}</span>
        </button>
      </div>

      <div class="seg" role="group" aria-label="Layout">
        <button class="seg-btn icon-seg" class:on={layout === 'kanban'} onclick={() => layout = 'kanban'} type="button" aria-label="Board view"><Icon name="dashboard" size={14} /></button>
        <button class="seg-btn icon-seg" class:on={layout === 'list'}   onclick={() => layout = 'list'}   type="button" aria-label="List view"><Icon name="menu" size={14} /></button>
      </div>
    </div>

    <!-- Labelled secondary chip rows — the same `.cmd-scope` shape Jobs uses
         for its crew filter. Source narrows every layout; stage narrows the
         list, so it appears with it. -->
    {/if}

    <!-- A filter needs two things to choose between: with every lead from
         one source, "All | Web 1" filtered nothing. -->
    {#if !noLeadsEver && (sourcePills.length > 2 || sourceFilter !== 'all')}
    <div class="cmd-scope">
      <span class="cmd-scope-label">Source</span>
      <div class="pills" role="group" aria-label="Lead source">
        {#each sourcePills as c (c.key)}
          <button class="pill" class:active={sourceFilter === c.key} onclick={() => sourceFilter = c.key} type="button">
            {c.label}
            {#if c.n != null}<span class="pill-count">{c.n}</span>{/if}
          </button>
        {/each}
      </div>
    </div>
    {/if}

    {#if layout === 'list' && !noLeadsEver}
      <div class="cmd-scope">
        <span class="cmd-scope-label">Stage</span>
        <div class="pills" role="group" aria-label="Filter by stage">
          <button class="pill" class:active={stageFilter === 'all'} onclick={() => stageFilter = 'all'} type="button">All</button>
          {#each STAGES as s (s.k)}
            <button class="pill" class:active={stageFilter === s.k} onclick={() => stageFilter = s.k} type="button">{s.label}</button>
          {/each}
        </div>
      </div>
    {/if}
  </section>

  <!-- ───────── Speed to lead ─────────
       The one band that answers "who do I call RIGHT NOW". Every lead here
       has never been answered, oldest first, with the wait spelled out in
       days and the call button one tap away. It disappears the moment the
       list is empty — a page that shouts when there is nothing to shout
       about teaches you to ignore it. -->
  {#if viewMode === 'active' && untouchedCount > 0}
    <Panel span={12}>
      {#snippet header()}
        <div class="phead">
          <span class="eyebrow">Speed to lead</span>
          <h2 class="phead-title">{untouchedCount} never contacted</h2>
        </div>
        <button
          class="cn-work"
          class:on={onlyUntouched}
          type="button"
          onclick={() => onlyUntouched = !onlyUntouched}
          aria-pressed={onlyUntouched}
        >{onlyUntouched ? 'Showing only these' : 'Work the list'}</button>
      {/snippet}

      <p class="cn-lead">
        {#if untouched.length === 1}
          <!-- One lead is "it", not "all of them" / "the oldest". -->
          {#if oldestWait == null}
            Nobody has replied yet.
          {:else if oldestWait === 0}
            It came in today — call before the day gets away.
          {:else}
            It has been waiting <strong>{oldestWait} day{oldestWait === 1 ? '' : 's'}</strong> for a reply.
          {/if}
        {:else if oldestWait == null}
          Nobody has replied to these yet.
        {:else if oldestWait === 0}
          All of them came in today — call before the day gets away.
        {:else}
          The oldest has been waiting <strong>{oldestWait} day{oldestWait === 1 ? '' : 's'}</strong> for a reply.
        {/if}
      </p>

      <ul class="cn-list">
        {#each untouched.slice(0, 5) as l (l._displayId)}
          {@const age = daysSince(l.createdAt)}
          <li class="cn-row">
            <button class="cn-open" type="button" class:is-open={heldLead(l)} aria-current={heldLead(l) ? 'true' : undefined} onclick={() => openLeadAny(l)}>
              <span class="u-dot u-untouched" aria-hidden="true"></span>
              <span class="cn-wait num">{Number.isFinite(age) ? (age === 0 ? 'today' : age + 'd') : '—'}</span>
              <span class="cn-name">{whoLabel(l)}</span>
              <span class="cn-fact">{sourceLabel(l)}{l.service ? ' · ' + l.service : ''}{timingShort(l.timing) ? ' · ' + timingShort(l.timing) : ''}</span>
              {#if l.total > 0}<span class="cn-amt num">{moneyExact(l.total)}</span>{/if}
            </button>
            <!-- Call, text, email — no map pin. This list is "who do I reply to
                 right now", and a reply is not a drive; the pin's 44px was the
                 width the name was losing on a phone ("Laura…"). The address
                 is one tap in, on the lead. -->
            <span class="cn-act">
              <QuickContacts
                phone={l.phone}
                email={l.email}
                name={l.name}
                onTouch={() => stampContacted(l)}
              />
            </span>
          </li>
        {/each}
      </ul>
      {#if untouchedCount > 5}
        <button class="cn-more" type="button" onclick={() => onlyUntouched = true}>
          +{untouchedCount - 5} more waiting
        </button>
      {/if}
    </Panel>
  {/if}

  <!-- ───────── Duplicate-lead radar ─────────
       Leads whose phone/email/name matches an existing client. Clare-the-
       converted-lead lives here until the owner archives her. Surfaced as a
       single calm callout panel; click → flips view to Archive. -->
  {#if dupCount > 0 && viewMode === 'active'}
    <Panel span={12} tone="cobalt" class="dup">
      <button
        class="dup-btn"
        type="button"
        onclick={() => viewMode = 'archive'}
        aria-label="Review {dupCount} leads that are already clients"
      >
        <span class="dup-dot" aria-hidden="true"></span>
        <span class="dup-text">
          <strong>{dupCount === 1 ? '1 lead is' : dupCount + ' leads are'} already a client</strong>
          <span class="dup-sub">Same phone, email or name as someone in Clients, so {dupCount === 1 ? 'it’s' : 'they’re'} kept out of your open leads.</span>
        </span>
        <span class="dup-cta">See {dupCount === 1 ? 'it' : 'them'} <Icon name="arrow-right" size={12} /></span>
      </button>
    </Panel>
  {/if}

  {#if layout === 'kanban' && store.loadState === 'loading' && allLeads.length === 0}
    <!-- LOADING, not empty. Five columns each saying "No new leads" over a
         pipeline that simply hasn't arrived reads as lost work. -->
    <Panel span={12}>
      {#snippet header()}
        <div class="phead">
          <span class="eyebrow">Open leads</span>
          <h2 class="phead-title">Loading…</h2>
        </div>
      {/snippet}
      <ul class="skeleton" aria-hidden="true">
        {#each [0, 1, 2, 3] as sk (sk)}
          <li class="sk-row">
            <span class="sk-avatar"></span>
            <span class="sk-stack"><span class="sk-bar sk-w60"></span><span class="sk-bar sk-sm sk-w40"></span></span>
            <span class="sk-bar sk-amt"></span>
          </li>
        {/each}
      </ul>
      <p class="loading-note" role="status">Loading your leads…</p>
    </Panel>
  {:else if layout === 'kanban' && visible.length > 0}
    <!-- (With nothing in this view, the list branch below speaks instead:
         one empty state, not five columns of "No … leads".) -->
    <!-- ───────── Kanban board ─────────
         Each stage is its own calm Panel column (span 4 → packs 3-up then
         wraps). Lead cards are clean solid tiles. Drag-to-restage preserved
         via the same pointer handlers; the column tints its drop state. -->
    {#each STAGES as stage (stage.k)}
      {@const items = byStage.get(stage.k) || []}
      {@const colTotal = items.reduce((s, l) => s + (Number(l.total) || 0), 0)}
      <Panel span={4} class="col {dragOver === stage.k ? 'col-drag' : ''}">
        {#snippet header()}
          <!-- Column weight reads without counting cards: label left, count
               and value right on one tabular rail. -->
          <div class="col-id">
            <span class="col-label">{stage.label}</span>
            <span class="col-n">{items.length}</span>
          </div>
          {#if colTotal > 0}<span class="col-total">{money(colTotal)}</span>{/if}
        {/snippet}

        <div
          class="col-drop"
          role="group"
          aria-label={stage.label}
          ondragover={(e) => onDragOverCol(e, stage.k)}
          ondragleave={() => onDragLeaveCol(stage.k)}
          ondrop={(e) => onDropCol(e, stage.k)}
        >
          {#if items.length === 0}
            <p class="col-empty">No {stage.label.toLowerCase()} leads</p>
          {:else}
            {#each items as l (l._displayId)}
              {@const age   = daysSince(l.createdAt)}
              {@const touch = daysSince(l.lastContacted)}
              {@const urg   = urgencyOf(l)}
              {@const e164  = normalizePhone(l.phone || '')}
              {@const canAdvance = stage.k === 'new' || stage.k === 'contacted' || stage.k === 'quoted'}
              <div
                class="card"
                class:is-open={heldLead(l)}
                class:is-seen={seenLead(l)}
                aria-current={heldLead(l) ? 'true' : undefined}
                data-stage={stage.k}
                draggable={!swipeOn}
                ondragstart={(e) => onDragStart(e, l)}
                onclick={() => openLeadAny(l)}
                role="button"
                tabindex="0"
                onkeydown={(e) => { if (e.key === 'Enter') openLeadAny(l); }}
                animate:flip={{ duration: 200 }}
                out:fly={{ y: -4, duration: 150 }}
                class:swipe-on={swipeOn}
                use:rowSwipe={{
                  enabled: swipeOn,
                  leadSelector: canAdvance ? '.lz.lead' : null,
                  trailSelector: (e164 || l.email) ? '.lz.trail' : null,
                  threshold: 0.5,
                  flick: 0.4,
                  onCommit: (side) => { if (side === 'lead') advanceStage(l); }
                }}
                use:longPress={{ enabled: swipeOn, onHold: () => holdRow(l) }}
              >
              {#if swipeOn}
                <!-- Behind the row, revealed by it moving. Right: the stage's next
                     verb. Left: the ways to reach them. Real controls (the tray rests
                     open on a short drag), out of the tab order. -->
                <div class="lz-zones" aria-hidden="true">
                  <span class="lz lead">
                    {#if canAdvance}
                      <button class="lz-btn advance" type="button" tabindex="-1"
                        aria-label="{stage.action} — {l.name || 'this lead'}"
                        onclick={(e) => { e.stopPropagation(); advanceStage(l); }}>
                        <Icon name="check" size={15} /><span class="lz-l">{SWIPE_VERB[stage.k] || stage.action}</span>
                      </button>
                    {/if}
                  </span>
                  <span class="lz trail">
                    {#if e164}
                      <a class="lz-btn" href={'tel:' + e164} tabindex="-1" aria-label="Call {l.name || 'this lead'}"
                        onclick={(e) => { e.stopPropagation(); stampContacted(l); }}>
                        <Icon name="phone" size={15} /><span class="lz-l">Call</span>
                      </a>
                      <a class="lz-btn" href={'sms:' + e164} tabindex="-1" aria-label="Text {l.name || 'this lead'}"
                        onclick={(e) => { e.stopPropagation(); stampContacted(l); }}>
                        <Icon name="messages" size={15} /><span class="lz-l">Text</span>
                      </a>
                    {/if}
                    {#if l.email}
                      <a class="lz-btn" href={'mailto:' + l.email} tabindex="-1" aria-label="Email {l.name || 'this lead'}"
                        onclick={(e) => { e.stopPropagation(); stampContacted(l); }}>
                        <Icon name="mail" size={15} /><span class="lz-l">Email</span>
                      </a>
                    {/if}
                  </span>
                </div>
              {/if}
              <div class="card-body">
                <!-- Line 1: who + what it's worth. Line 2: the same three
                     muted facts in the same slots on every card — recency dot,
                     service, source, age. Nothing else competes. -->
                <div class="card-top">
                  <span class="card-avatar" style="background: {avatarColor(l.name)}">{initials(l.name)}</span>
                  <span class="card-name">{whoLabel(l)}</span>
                  {#if l.total > 0}<span class="card-total">{moneyExact(l.total)}</span>{/if}
                </div>

                <!-- Line 2 — the same three muted facts in the same slots on
                     every card, EXCEPT the last one: an unanswered lead spends
                     that slot saying so, in ink rather than in muted grey, so
                     it reads as a state and not as a timestamp. -->
                <div class="card-meta" title={urg ? urg.label : ''}>
                  {#if urg}<span class="u-dot u-{urg.key}" aria-hidden="true"></span>{/if}
                  {#if l.service}<span class="cm-svc">{l.service}</span>{/if}
                  <span class="cm-fact">{#if l.service}{'· '}{/if}{sourceLabel(l)}</span>
                  {#if timingShort(l.timing)}<span class="cm-fact" class:cm-soon={timingUrgent(l.timing)}>· {timingShort(l.timing)}</span>{/if}
                  {#if l.estimate?.total > 0}<span class="cm-fact">· est. {money(l.estimate.total)}</span>{/if}
                  {#if urg && urg.key === 'untouched'}
                    <span class="cm-fact cm-wait">· {Number.isFinite(age) && age > 0 ? 'no reply in ' + daysWord(age) : 'no reply yet'}</span>
                  {:else}
                    <span class="cm-fact">· {#if Number.isFinite(touch)}{touch === 0 ? 'touched today' : touch === 1 ? 'touched yesterday' : 'touched ' + daysWord(touch) + ' ago'}{:else if age === 0}new{:else if Number.isFinite(age)}{daysWord(age)} old{:else}—{/if}</span>
                  {/if}
                </div>

                {#if l._dupClient || l.assignedTo || (Array.isArray(l.tags) && l.tags.length)}
                  <div class="card-tags">
                    {#if l._dupClient}
                      <button
                        class="tag tag-dup"
                        type="button"
                        onclick={(e) => { e.stopPropagation(); openClient(l._dupClient.id); }}
                        title={l._repeat ? 'A new request from someone already in Clients — open their client sheet' : 'Already a client — click to open'}
                      >{l._repeat ? 'Existing client' : 'Already a client'}</button>
                    {/if}
                    {#if l.assignedTo}<span class="tag tag-assigned">→ {l.assignedTo}</span>{/if}
                    {#each (Array.isArray(l.tags) ? l.tags : []).slice(0, 2) as t (t)}
                      <span class="tag">{t}</span>
                    {/each}
                  </div>
                {/if}

                <div class="card-foot">
                  <QuickContacts
                    phone={l.phone}
                    email={l.email}
                    address={l.address}
                    name={l.name}
                    onTouch={() => stampContacted(l)}
                  />
                  <div class="card-actions">
                    {#if (stage.k === 'new' || stage.k === 'contacted' || stage.k === 'quoted')}
                      <button
                        class="card-action"
                        type="button"
                        onclick={(e) => { e.stopPropagation(); advanceStage(l); }}
                      >
                        <Icon name="check" size={11} /> {stage.action}
                      </button>
                    {/if}
                    {#if isAdminUser && (salesperson || l.assignedTo) && (l.webLead || l.source === 'web') && stage.k !== 'lost' && stage.k !== 'booked'}
                      <button
                        class="card-action card-action-assign"
                        class:assigned={l.assignedTo}
                        type="button"
                        onclick={(e) => { e.stopPropagation(); toggleAssignToSales(l); }}
                        title={l.assignedTo ? `Unassign from ${l.assignedTo}` : `Assign to ${salesperson?.name}`}
                      >
                        {l.assignedTo ? '✕ ' + l.assignedTo : 'Hand to ' + salesperson?.name}
                      </button>
                    {/if}
                  </div>
                </div>
              </div>
              </div>
            {/each}
          {/if}
        </div>
      </Panel>
    {/each}
  {:else}
    <!-- ───────── List view ─────────
         One primary list panel. Stage filter pills live in the header; rows
         are clean solid tiles with a stage rail. -->
    <Panel span={12} class={firstEmpty ? 'listpanel leads-first' : 'listpanel'}>
      {#snippet header()}
        <!-- Eyebrow (which view) → title (the honest count) → meta (the money):
             the same three parts every list panel in the cockpit carries. -->
        <div class="phead">
          <span class="eyebrow">{viewMode === 'archive' ? 'Archive' : 'Open leads'}</span>
          <h2 class="phead-title">{visible.length} lead{visible.length === 1 ? '' : 's'}</h2>
        </div>
        {#if visibleTotal > 0}
          <span class="phead-meta">{money(visibleTotal)}</span>
        {/if}
      {/snippet}

      {#if store.loadState === 'loading' && visible.length === 0}
        <!-- LOADING, not empty. "No active leads" over a pipeline that simply
             hasn't arrived reads as lost work. -->
        <ul class="skeleton" aria-hidden="true">
          {#each [0, 1, 2, 3, 4] as sk (sk)}
            <li class="sk-row">
              <span class="sk-avatar"></span>
              <span class="sk-stack"><span class="sk-bar sk-w60"></span><span class="sk-bar sk-sm sk-w40"></span></span>
              <span class="sk-bar sk-amt"></span>
            </li>
          {/each}
        </ul>
        <p class="loading-note" role="status">Loading your leads…</p>
      {:else if visible.length === 0}
        <!-- Split empty voices: nothing here yet vs. the filters hid it. The
             second always carries a live reset so nothing looks lost. The
             archive branch used to dead-end — it now carries the switch back
             to the live pipeline that its own sentence was describing. -->
        {#if isNarrowed && (store.leads || []).length > 0}
          <EmptyState
            kind="filtered"
            icon="leads"
            title="Nothing matches this view"
            hint={q ? 'No lead matches “' + q + '”.' : onlyUntouched ? 'Everyone in this view has been contacted — nothing is waiting on a reply.' : 'The stage or source filter is hiding every lead.'}
            actionLabel="Clear filters"
            onaction={clearFilters}
          />
        {:else if viewMode === 'archive'}
          <EmptyState
            kind="waiting"
            icon="archive"
            title="No archived leads"
            hint="Converted and lost leads land here."
            actionLabel="Back to active"
            onaction={() => viewMode = 'active'}
          />
        {:else if (dayOne || noLeadsEver) && isAdminUser}
          <EmptyState
            kind="day-one"
            icon="leads"
            title=""
            hint="Requests from your online form land here, and you can add callers by hand — so nobody gets forgotten."
            actionLabel="Get your request form"
            onaction={() => formOpen = true}
            secondaryLabel="Add a lead"
            onsecondary={newLead}
            footnote="A new lead does not get an automatic reply. You answer them."
          />
        {:else}
          <EmptyState
            kind="first-run"
            icon="leads"
            title="No active leads"
            hint="Everyone has been booked or archived. New requests from your form land here."
            actionLabel="New lead"
            onaction={newLead}
          />
        {/if}
      {:else}
        <div class="crows">
          {#each visible as l (l._displayId)}
            {@const stage = STAGES.find(s => s.k === (l.status || 'new')) || STAGES[0]}
            {@const age   = daysSince(l.createdAt)}
            {@const urg   = urgencyOf(l)}
            {@const e164  = normalizePhone(l.phone || '')}
            {@const canAdvance = stage.k === 'new' || stage.k === 'contacted' || stage.k === 'quoted'}
            <div
              class="crow"
              class:is-open={heldLead(l)}
              class:is-seen={seenLead(l)}
              aria-current={heldLead(l) ? 'true' : undefined}
              data-stage={l.status || 'new'}
              onclick={() => openLeadAny(l)}
              role="button"
              tabindex="0"
              onkeydown={(e) => { if (e.key === 'Enter') openLeadAny(l); }}
              class:swipe-on={swipeOn}
              use:rowSwipe={{
                enabled: swipeOn,
                leadSelector: canAdvance ? '.lz.lead' : null,
                trailSelector: (e164 || l.email) ? '.lz.trail' : null,
                threshold: 0.5,
                flick: 0.4,
                onCommit: (side) => { if (side === 'lead') advanceStage(l); }
              }}
              use:longPress={{ enabled: swipeOn, onHold: () => holdRow(l) }}
            >
            {#if swipeOn}
              <!-- Behind the row, revealed by it moving. Right: the stage's next
                   verb. Left: the ways to reach them. Real controls (the tray rests
                   open on a short drag), out of the tab order. -->
              <div class="lz-zones" aria-hidden="true">
                <span class="lz lead">
                  {#if canAdvance}
                    <button class="lz-btn advance" type="button" tabindex="-1"
                      aria-label="{stage.action} — {l.name || 'this lead'}"
                      onclick={(e) => { e.stopPropagation(); advanceStage(l); }}>
                      <Icon name="check" size={15} /><span class="lz-l">{SWIPE_VERB[stage.k] || stage.action}</span>
                    </button>
                  {/if}
                </span>
                <span class="lz trail">
                  {#if e164}
                    <a class="lz-btn" href={'tel:' + e164} tabindex="-1" aria-label="Call {l.name || 'this lead'}"
                      onclick={(e) => { e.stopPropagation(); stampContacted(l); }}>
                      <Icon name="phone" size={15} /><span class="lz-l">Call</span>
                    </a>
                    <a class="lz-btn" href={'sms:' + e164} tabindex="-1" aria-label="Text {l.name || 'this lead'}"
                      onclick={(e) => { e.stopPropagation(); stampContacted(l); }}>
                      <Icon name="messages" size={15} /><span class="lz-l">Text</span>
                    </a>
                  {/if}
                  {#if l.email}
                    <a class="lz-btn" href={'mailto:' + l.email} tabindex="-1" aria-label="Email {l.name || 'this lead'}"
                      onclick={(e) => { e.stopPropagation(); stampContacted(l); }}>
                      <Icon name="mail" size={15} /><span class="lz-l">Email</span>
                    </a>
                  {/if}
                </span>
              </div>
            {/if}
            <div class="crow-body">
              <span class="row-rail" aria-hidden="true"></span>
              <span class="row-avatar" style="background: {avatarColor(l.name)}">{initials(l.name)}</span>
              <div class="r-main">
                <div class="r-line">
                  <span class="r-name">{whoLabel(l)}</span>
                  {#if l._dupClient}<button class="tag tag-dup" type="button" onclick={(e) => { e.stopPropagation(); openClient(l._dupClient.id); }} title={l._repeat ? 'A new request from someone already in Clients — open their client sheet' : 'Already a client — click to open'}>{l._repeat ? 'Existing client' : 'Already a client'}</button>{/if}
                  {#if l.assignedTo}<span class="tag tag-assigned">→ {l.assignedTo}</span>{/if}
                  <!-- On touch the amount rides the name line (the trailing
                       column is gone there) so the facts get the full width. -->
                  {#if l.total > 0 && swipeOn}<span class="r-amt r-amt-inline">{moneyExact(l.total)}</span>{/if}
                </div>
                <div class="r-meta">
                  <!-- Each meta fact is one atomic unit (dot included) — the
                       line wraps BETWEEN facts, never inside a phone number
                       or a "3d ago". A long service truncates, not 3-lines. -->
                  {#if urg}<span class="u-dot u-{urg.key}" aria-hidden="true" title={urg.label}></span>{/if}
                  <span class="row-stage">{stage.label}</span>
                  {#if l.service}<span class="rm-it rm-svc">· {l.service}</span>{/if}
                  {#if timingShort(l.timing)}<span class="rm-it" class:rm-soon={timingUrgent(l.timing)}>· {timingShort(l.timing)}</span>{/if}
                  {#if l.estimate?.total > 0}<span class="rm-it">· est. {money(l.estimate.total)}</span>{/if}
                  {#if l.phone}<span class="rm-it rm-phone">· {formatPhone(l.phone)}</span>{/if}
                  <span class="rm-it">· {sourceLabel(l)}</span>
                  <!-- Age is the last fact on every row. On an unanswered lead
                       it stops being a timestamp and becomes the verdict. -->
                  {#if urg && urg.key === 'untouched'}
                    <span class="rm-it rm-wait num">· {Number.isFinite(age) && age > 0 ? 'no reply in ' + daysWord(age) : 'no reply yet'}</span>
                  {:else if Number.isFinite(age)}
                    <span class="rm-it">· {age === 0 ? 'today' : age === 1 ? 'yesterday' : daysWord(age) + ' ago'}</span>
                  {/if}
                </div>
              </div>
              <div class="r-trail">
                {#if l.total > 0}<span class="r-amt">{moneyExact(l.total)}</span>{/if}
                <div class="row-actions" onclick={(e) => e.stopPropagation()} role="presentation">
                  <QuickContacts
                    phone={l.phone}
                    email={l.email}
                    address={l.address}
                    name={l.name}
                    onTouch={() => stampContacted(l)}
                  />
                  {#if l.status === 'new' || l.status === 'contacted' || l.status === 'quoted'}
                    <button class="card-action row-action" type="button" onclick={() => advanceStage(l)}>
                      <Icon name="check" size={11} /> {stage.action}
                    </button>
                  {/if}
                  {#if isAdminUser && (salesperson || l.assignedTo) && (l.webLead || l.source === 'web') && l.status !== 'lost' && l.status !== 'booked'}
                    <button class="card-action card-action-assign row-action" class:assigned={l.assignedTo} type="button" onclick={() => toggleAssignToSales(l)}>
                      {l.assignedTo ? '✕ ' + l.assignedTo : 'Hand to ' + salesperson?.name}
                    </button>
                  {/if}
                </div>
              </div>
              </div>
            </div>
          {/each}
        </div>

        <!-- The list proves its own total: quoted value sits under the amount
             column, and says "Filtered" when the view is narrowed. -->
        <!-- Long lists only: the panel header states the same count and total. -->
        {#if visible.length > 5}
        <div class="list-foot">
          <span class="foot-label">
            {isNarrowed ? 'Filtered · ' : ''}{visible.length} lead{visible.length === 1 ? '' : 's'}
          </span>
          <span class="foot-sum">{money(visibleTotal)}</span>
        </div>
        {/if}
      {/if}
    </Panel>
  {/if}

</div>

<!-- The held card's menu — one for the page, filled by whichever card was held. -->
{#if swipeOn}
  <ActionMenu bind:this={ctxMenu} headless items={ctxItems} label="Lead actions" />
{/if}

<LeadImport bind:open={importOpen} />
<LeadFormPanel bind:open={formOpen} onimport={() => importOpen = true} />

<style>
  .imp-btn {
    display: inline-flex; align-items: center; gap: var(--s-2);
    min-height: 40px; padding: 0 var(--s-3); border-radius: var(--r-md);
    background: var(--bg-2); border: 1px solid var(--line-2); color: var(--ink-1);
    font: inherit; font-size: var(--t-sm); font-weight: 600; cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .imp-btn:active { background: var(--bg-3); }
  @media (hover: hover) { .imp-btn:hover { background: var(--bg-3); } }
  .door-act {
    appearance: none; background: none; border: 0; padding: 0; font: inherit;
    font-weight: 600; color: var(--ink-1); cursor: pointer;
    text-decoration: underline; text-underline-offset: 3px;
  }
  /* ═══════════════════════════════════════════════════════════════════════
     Leads — CARBON. The same command band → stat row → filters → list rhythm
     as Jobs / Invoices / Quotes, over a kanban of stage sections. Cards
     survive here because a lead in a column IS a floating object you drag;
     everything else is an open, hairline-ruled section.
     ═══════════════════════════════════════════════════════════════════════ */

  /* ═══════════ COCKPIT VOCABULARY ═══════════
     Shared VERBATIM across Jobs / Invoices / Quotes / Leads so the four
     cockpit pages read as one instrument: one search field, one chip shape,
     one row anatomy, one money column, one footer aggregate. Scoped styles
     mean it lives four times — change it in one file, change it in all four. */

  /* Wrap hygiene — atomic units ("$4,200 in active quotes", "62% win rate")
     never break mid-phrase; the line wraps between units. */
  .nw { white-space: nowrap; }

  /* ─── ONE urgency dot, used on the card, the row and the call-now band so
     the same state never wears two colours. Semantic tone only, 6px, never a
     filled capsule: red = nobody has replied, green = in play, amber = due a
     follow-up, muted = going cold. ─── */
  .u-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
  .u-untouched { background: var(--negative); }
  .u-active    { background: var(--green); }
  .u-follow    { background: var(--amber); }
  .u-cold      { background: var(--ink-4); }

  /* ─── Band identity ─── */
  .cmd-id { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .cmd-title {
    font-family: var(--font-display);
    font-size: var(--t-xl);
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1;
    color: var(--ink-0);
  }
  .cmd-sub {
    font-size: var(--t-sm);
    color: var(--ink-2);
    font-weight: 500;
    max-width: 56ch;
    font-variant-numeric: tabular-nums;
  }
  .cmd-actions { display: flex; align-items: center; gap: var(--s-3); flex-shrink: 0; flex-wrap: wrap; }

  /* Primary action — flat cobalt, identical to the Jobs / Invoices / Quotes
     New-X button. One shape for "make a new thing" across the cockpit. */
  .new-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 600;
    color: #fff;
    /* --accent-solid, not --cwc-cobalt: this fill carries a white label and
       only the solid rung clears AA. Hover/press are their own solid rungs,
       guarded behind (hover: hover) — filter:brightness on a fill already at
       the contrast floor pushes it under. Identical block on all four pages. */
    background: var(--accent-solid);
    border: 1px solid var(--accent-edge);
    padding: 0 18px;
    height: 44px;
    border-radius: var(--r-md);
    cursor: pointer;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.07);
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .new-btn:hover { background: var(--accent-solid-hover); }
  }
  .new-btn:active { background: var(--accent-solid-press); transition-duration: 0s; }
  .new-btn:disabled { opacity: 0.6; cursor: default; box-shadow: none; }

  /* ═══════════ COCKPIT VOCABULARY LIVES IN app.css ═══════════
     `.cmd-metric`, `.cmd-controls/.cmd-search`, `.pills/.pill/.pill-count`,
     `.list-foot/.foot-label/.foot-sum` and `.phead*` were copied byte for byte
     into four routes. They are one global block now, keyed to
     `.cmd-controls`/`.cmd-scope` so the unrelated `.pill` spans elsewhere in
     the app keep their own size.

     THE ONE LINE THAT STAYS: this band carries THREE numbers, not four, so
     the track count is genuinely local, and it keeps this page's own 1100px
     step (below) in charge of when the row breaks.

     NO HOVER HERE, AND THAT IS STILL TRUE: none of the three cells is
     clickable — they are plain `.cmd-metric-static` divs — and the global's
     hover and pointer-cursor rules only answer to a button or a
     [role="button"], so absence of hover survives the deletion. */
  .cmd-metrics { grid-template-columns: repeat(3, 1fr); }

  /* The unconnected-website notice. Tone is the 6px dot; the words stay in
     ink, never tinted, so it reads as a fact rather than a warning banner. */
  .door-notice {
    display: flex;
    align-items: flex-start;
    gap: var(--s-2);
    margin: 0;
    padding: var(--s-3) 0;
    border-top: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
    font-size: var(--t-sm);
    line-height: 1.45;
    color: var(--ink-2);
  }
  .door-notice strong { color: var(--ink-1); font-weight: 600; }
  .door-dot {
    flex: 0 0 auto;
    width: 6px;
    height: 6px;
    margin-top: 0.5em;
    border-radius: 50%;
    background: var(--amber);
  }
  .door-text { min-width: 0; }

  /* Labelled secondary chip row — same shape as the Jobs crew filter. A
     modifier on the control bar, not a new control family. */
  .cmd-scope {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    min-width: 0;
    padding-top: var(--s-3);
    border-top: 1px solid var(--panel-line);
  }
  .cmd-scope-label {
    font-size: var(--t-label);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    flex-shrink: 0;
  }

  /* ─── Row anatomy: identity | facts | trailing numbers. The facts column is
     the only elastic one and always truncates first, so a long service line
     can never push the money off the right rail. ─── */
  .r-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .r-line { display: flex; align-items: center; gap: var(--s-2); min-width: 0; }
  /* Row identity at --t-base on every cockpit list AND on JobRow — the name is
     the thing being read, not a label. */
  .r-name {
    font-size: var(--t-base);
    font-weight: 600;
    color: var(--ink-0);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .r-meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 2px 6px;
    font-size: var(--t-xs);
    color: var(--ink-2);
    min-width: 0;
  }
  .r-trail { display: flex; align-items: center; justify-content: flex-end; gap: var(--s-3); min-width: 0; }
  /* THE money column — identical treatment on all four cockpit pages:
     ink-first, 600, tabular, tight-tracked, right-aligned on a shared rail. */
  .r-amt {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
    text-align: right;
    white-space: nowrap;
    min-width: 84px;
    flex-shrink: 0;
  }

  /* ─── Empty: the hand-rolled block is gone; this page renders
     `lib/EmptyState.svelte`. Three branches became four — the archive branch
     no longer dead-ends. ─── */

  /* ═══════════ LOADING (cockpit vocabulary) ═══════════
     A list that is still loading must NOT render the empty state. Flat bars on
     the row grid, a calm opacity pulse (no gradient, no shimmer sweep), and a
     live status line so a screen reader hears "loading" instead of silence. */
  .skeleton { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .sk-row {
    display: grid;
    grid-template-columns: 34px minmax(0, 1fr) 84px;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-3) var(--s-4);
    min-height: 62px;
    border-bottom: 1px solid var(--panel-line);
  }
  .sk-row:last-child { border-bottom: none; }
  .sk-stack { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
  .sk-bar {
    height: 10px;
    border-radius: var(--r-sm);
    background: rgba(15, 23, 42, 0.072);
    animation: sk-pulse 1.6s var(--ease-out) infinite;
  }
  .sk-bar.sk-sm { height: 8px; background: var(--fill-hover); }
  .sk-avatar {
    width: 34px; height: 34px;
    border-radius: var(--r-sm);
    background: rgba(15, 23, 42, 0.06);
    animation: sk-pulse 1.6s var(--ease-out) infinite;
  }
  .sk-amt { width: 100%; }
  .sk-w60 { width: 60%; }
  .sk-w40 { width: 40%; }
  @keyframes sk-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.42; } }
  @media (prefers-reduced-motion: reduce) {
    .sk-bar, .sk-avatar { animation: none; opacity: 0.7; }
  }
  .loading-note {
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--ink-3);
    padding: var(--s-3) var(--s-4) 0;
  }

  /* ═══════════ LEADS-SPECIFIC ═══════════ */

  /* Segmented control — the MODE vocabulary (which dataset am I looking at:
     pipeline vs archive, board vs list). Filters use .pill; modes use .seg.
     Two shapes, two jobs, no overlap. Active is the same cobalt-fill +
     hairline the pills use — no solid fill, no drop shadow. */
  .seg {
    display: inline-flex;
    background: var(--fill-rest);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-md);
    padding: 3px;
    gap: 2px;
    flex-shrink: 0;
  }
  .seg-btn {
    appearance: none;
    background: transparent;
    border: none;
    border-radius: 7px;
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 6px 12px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 32px;
    white-space: nowrap;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .seg-btn:hover { color: var(--ink-0); }
  .seg-btn.on {
    background: var(--accent-fill);
    color: var(--cwc-cobalt-2);
  }
  .icon-seg { padding: 6px 10px; }
  .seg-n {
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
  }
  .seg-btn.on .seg-n { color: var(--cwc-cobalt-2); opacity: 0.8; }

  /* ───────── Speed to lead ─────────
     A worklist, not a card wall: open hairline-ruled rows, the wait first on
     a tabular rail so five leads' ages line up and the worst one is obvious
     without reading a word, then identity, then the call buttons. */
  .cn-work {
    appearance: none;
    background: var(--fill-rest);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-md);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    min-height: 36px;
    padding: 0 var(--s-3);
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .cn-work:hover { color: var(--ink-0); border-color: var(--line-2); background: rgba(15, 23, 42, 0.072); }
  .cn-work.on { color: var(--cwc-cobalt-2); background: var(--accent-fill); border-color: var(--accent-edge); }
  .cn-lead {
    font-size: var(--t-xs);
    color: var(--ink-2);
    font-weight: 500;
    max-width: 60ch;
  }
  .cn-lead strong { color: var(--ink-0); font-weight: 600; font-variant-numeric: tabular-nums; }
  .cn-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  .cn-row {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    min-width: 0;
    border-top: 1px solid var(--panel-line);
  }
  .cn-open {
    appearance: none;
    display: flex;
    align-items: center;
    gap: var(--s-2);
    flex: 1;
    min-width: 0;
    background: transparent;
    border: none;
    text-align: left;
    color: inherit;
    font: inherit;
    padding: var(--s-3) var(--s-2) var(--s-3) 0;
    min-height: 52px;
    cursor: pointer;
    border-radius: var(--r-sm);
  }
  @media (hover: hover) {
    .cn-open:hover { background: var(--fill-hover); }
  }
  .cn-open:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

  /* ─── HELD — the row whose drill is open ──────────────────────────────
     Selection is a PLACE, not an event. The desktop drill is a drawer over
     a list that stays fully visible, so the row you opened stays marked
     while the sheet is up AND after it closes — you come back to where you
     were instead of re-finding it.

     ONE LAW, THREE EXPRESSIONS on this page, all cobalt-on-fill: the held
     mark is the accent fill plus a cobalt EDGE, and the edge is whatever
     edge the object already has. This row is flat and borderless, so the
     edge is a 2px inset rail. The kanban card and the compact row below
     already own their own left rail, so theirs goes cobalt instead of
     growing a second one. Nothing moves in any of the three.

     COMPOSITION WITH HOVER: hover on a held row deepens the fill one step
     and leaves the edge alone — the cursor is still answered, the mark is
     still the mark. 18% is the `--accent-wash-hi` rung the doctrine adds,
     written as the color-mix it will become. */
  .cn-open.is-open {
    background: var(--accent-fill);
    box-shadow: inset 2px 0 0 var(--accent);
  }
  @media (hover: hover) {
    .cn-open.is-open:hover { background: color-mix(in srgb, var(--accent) 18%, transparent); }
  }
  /* The wait rides its own fixed rail — five rows of ages stack into one
     readable column instead of drifting with each name's length. */
  .cn-wait {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    min-width: 42px;
    flex-shrink: 0;
  }
  .cn-name {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* The name holds its ground; the service/source line gives way first. */
  .cn-name { flex: 1 1 auto; }
  .cn-fact {
    flex: 0 3 auto;
    font-size: var(--t-xs);
    color: var(--ink-3);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cn-amt {
    margin-left: auto;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.01em;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .cn-act { display: inline-flex; align-items: center; flex-shrink: 0; }
  .cn-more {
    appearance: none;
    align-self: flex-start;
    background: transparent;
    border: none;
    padding: var(--s-2) 0 0;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
    cursor: pointer;
  }
  .cn-more:hover { text-decoration: underline; }

  /* ───────── Duplicate radar ───────── */
  .dup :global(.panel-body) { gap: 0; }
  .dup-btn {
    appearance: none;
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: var(--s-3);
    width: 100%;
    text-align: left;
    background: transparent;
    border: none;
    padding: 0;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .dup-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; border-radius: var(--r-sm); }
  .dup-dot {
    width: 8px; height: 8px;
    border-radius: 50%;
    background: var(--cwc-cobalt-2);
  }
  .dup-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .dup-text strong { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .dup-sub { font-size: var(--t-xs); color: var(--ink-2); font-weight: 500; }
  .dup-cta {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--cwc-cobalt-2);
    text-transform: none;
    letter-spacing: 0.01em;
    white-space: nowrap;
    /* Colour only. The gap used to grow on hover, which walks the arrow
       sideways under the cursor — a hover transform by another name. */
    transition: color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .dup-btn:hover .dup-cta { color: var(--ink-0); }
  }

  /* ───────── Kanban columns ───────── */
  .col :global(.panel-head) {
    align-items: center;
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
    margin-bottom: calc(var(--s-1) * -1);
  }
  .col.col-drag {
    border-color: var(--accent-edge);
    box-shadow: 0 0 0 1px var(--accent-edge), var(--panel-shadow);
  }
  .col-id { display: inline-flex; align-items: center; gap: var(--s-2); min-width: 0; }
  /* (Each column heading led with an 8px dot in its stage's colour — five
     hues, one per stage, which is a legend for a chart the board isn't. The
     heading's word names the stage. Gone, with the stage rails below.) */
  .col-label {
    font-size: var(--t-xs);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-1);
  }
  .col-n {
    font-size: var(--t-xs);
    font-weight: 600;
    line-height: 1.2;
    color: var(--ink-3);
    min-width: 17px;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .col-total {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.01em;
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  .col-drop {
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    min-height: 96px;
  }
  /* One quiet line, never a dashed placeholder box. */
  .col-empty {
    color: var(--ink-3);
    font-size: var(--t-xs);
    font-weight: 500;
    padding: var(--s-5) 2px;
  }
  /* On a phone the stages stack and nothing is dragged — an empty stage is
     its header and one quiet line, not a 96px drop zone. Three of them were
     a screen of "No quoted leads". */
  @media (max-width: 720px) {
    .col-drop:has(> .col-empty) { min-height: 0; }
    .col-empty { padding: var(--s-2) 2px; }
  }

  /* ───────── Lead card — the one place cards survive on this page, because
     a lead in a column IS a floating object you pick up and drop. CARBON card
     spec: flat raised fill, 10px radius, hairline, no gradient, no glow; the
     only lift is a 1px hover and a stage rail in the stage colour. ───────── */
  .card {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    background: var(--panel-fill);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-md);
    padding: var(--s-3);
    cursor: pointer;
    min-width: 0;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  /* NO STAGE RAIL. Every card carried a 2px rail in its stage's colour —
     violet, amber, green, red, blue — inside a column whose heading already
     says the stage. That is a colour-coded category, which the grammar does
     not spend colour on (G3: a rail is a rail). */
  @media (hover: hover) {
    .card:hover { background: var(--panel-2-fill); border-color: var(--line-2); }
  }
  /* Held — see the law stated at `.cn-open.is-open`. A card is a bordered
     object with a stage rail it already owns, so held is the accent fill,
     a cobalt border, and that same rail taken to the accent. It does not
     draw a second rail and it does not move; the stage is still named in
     the column heading above it, so nothing is lost while it is open. */
  .card.is-open {
    background: var(--accent-fill);
    border-color: var(--accent-edge);
  }
  @media (hover: hover) {
    .card.is-open:hover {
      background: color-mix(in srgb, var(--accent) 18%, transparent);
      border-color: var(--accent-edge);
    }
  }
  /* Seen — the card whose sheet you just closed. The card already owns a
     stage rail on its leading edge (`::before`), so the landmark goes on the
     BORDER instead: one cobalt hairline, no fill, nothing moves. An order of
     magnitude quieter than held, which is the point — this is where you
     were, not what is open. Never paints with .is-open (seenLead() requires
     both drill slots at rest). */
  .card.is-seen { border-color: var(--accent-edge); }
  .card:active { cursor: grabbing; }
  .card:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  /* Line 1 — identity + what it's worth. */
  .card-top { display: flex; align-items: center; gap: var(--s-2); min-width: 0; }
  .card-avatar {
    width: 26px; height: 26px;
    border-radius: var(--r-sm);
    display: flex; align-items: center; justify-content: center;
    color: #fff; font-weight: 600; font-size: var(--t-xs);
    flex-shrink: 0;
    box-shadow: 0 1px 0 var(--edge) inset;
  }
  .card-name {
    flex: 1;
    min-width: 0;
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .card-total {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    letter-spacing: -0.01em;
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }

  /* Line 2 — the same three muted facts in the same slots on every card:
     recency dot, service, source, age. The service truncates first. */
  .card-meta {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-xs);
    color: var(--ink-3);
    min-width: 0;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .cm-svc { color: var(--ink-2); min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .cm-fact { flex-shrink: 0; }
  /* An unanswered lead spends its last meta slot on the wait, in ink instead
     of grey. Weight and ink carry the alarm; the dot carries the colour. */
  .cm-wait { color: var(--ink-1); font-weight: 600; }
  /* "ASAP" / "This week" read in ink, like the wait — a state, not a colour. */
  .cm-soon { color: var(--ink-1); font-weight: 600; }

  /* ───────── Tags — only the two that carry an action or an owner survive.
     Source and temperature moved into the meta line as muted text/dot, which
     killed five tinted capsule variants per card. ───────── */
  .card-tags { display: flex; flex-wrap: wrap; gap: 4px; }
  .tag {
    font-size: var(--t-xs);
    font-weight: 600;
    padding: 2px 7px;
    border-radius: var(--r-sm);
    background: rgba(15, 23, 42, 0.06);
    color: var(--ink-2);
    border: 1px solid var(--line);
    display: inline-flex;
    align-items: center;
    gap: 3px;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .tag-assigned {
    background: var(--accent-fill);
    color: var(--cwc-cobalt-2);
    border-color: var(--accent-edge);
  }
  .tag-dup {
    appearance: none;
    background: var(--bg-2);
    color: var(--ink-1);
    border: 1px solid var(--line-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    letter-spacing: 0.01em;
    padding: 2px 7px;
    border-radius: var(--r-md);
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .tag-dup:hover { background: var(--bg-3); color: var(--ink-0); }
  }

  /* ───────── Card foot — contacts left, verbs right, one row. ───────── */
  .card-foot {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    flex-wrap: wrap;
    min-width: 0;
  }
  .card-actions { display: flex; gap: 6px; margin-left: auto; min-width: 0; }
  .card-action {
    appearance: none;
    background: var(--fill-hover);
    border: 1px solid var(--panel-line);
    border-radius: var(--r-sm);
    color: var(--ink-1);
    padding: 7px 10px;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-height: 34px;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .card-action:hover {
    background: var(--accent-fill);
    border-color: var(--accent-edge);
    color: var(--ink-0);
  }
  .card-action-assign {
    color: var(--cwc-cobalt-2);
    background: var(--accent-fill);
    border-color: var(--accent-edge);
  }
  @media (hover: hover) {
    .card-action-assign:hover { background: color-mix(in srgb, var(--accent) 20%, transparent); color: var(--ink-0); }
  }
  .card-action-assign.assigned {
    color: var(--negative);
    background: color-mix(in srgb, var(--red) 10%, transparent);
    border-color: color-mix(in srgb, var(--red) 28%, transparent);
  }
  @media (hover: hover) {
    .card-action-assign.assigned:hover { background: color-mix(in srgb, var(--red) 18%, transparent); }
  }

  /* ───────── List view — editorial rows, not a stack of cards. Same three
     zones as every other cockpit list; the stage rail replaces the card
     border it used to need. ───────── */
  .crows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
  }
  .crow {
    position: relative;
    border-bottom: 1px solid var(--panel-line);
    cursor: pointer;
    min-width: 0;
    transition: background var(--d-fast) var(--ease-out);
  }
  /* The grid lives on the body, not the row: on touch the body is what
     slides while the row stays put as the frame the trays sit in. */
  .crow-body {
    display: grid;
    grid-template-columns: 2px 34px minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--s-3);
    padding: var(--s-3) var(--s-4);
    min-width: 0;
  }
  @media (hover: hover) {
    /* One flat 0.04 step — the same row-hover value every list in the cockpit
       uses, including JobRow and the dashboard's ledger rows. */
    .crow:hover { background: var(--fill-hover); }
  }
  .crow:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: var(--r-md); }
  .crow[data-stage="lost"] { opacity: 0.68; }
  /* Held — see the law stated at `.cn-open.is-open`. This row already owns a
     left rail (`.row-rail`, in the stage colour), so held takes THAT rail
     cobalt rather than drawing a second one beside it: one edge, one meaning
     at a time. The stage is still spelled out in words on the row
     (`.row-stage`), so nothing is lost while it is open. */
  .crow.is-open { background: var(--accent-fill); }
  .crow.is-open .row-rail { background: var(--accent); opacity: 1; }
  @media (hover: hover) {
    .crow.is-open:hover { background: color-mix(in srgb, var(--accent) 18%, transparent); }
  }
  /* A lost lead you are actually reading is not dimmed while you read it. */
  .crow[data-stage="lost"].is-open { opacity: 1; }
  /* Seen — the row whose sheet you just closed. The stage rail keeps its own
     colour (the row's stage is a live fact; "you were here" is not), so the
     landmark is a 2px cobalt rail INSIDE the row, clear of that edge. Same
     one-edge-one-meaning rule as held above, resolved the other way because
     this marker is the lesser of the two claims. */
  .crow.is-seen { box-shadow: inset 2px 0 0 var(--accent-edge); }

  /* ─── Row swipe shell (touch) ─── the same shell Jobs, Clients and Quotes
     carry. The card and the row become the frame; their body slides over
     trays that sit behind it. Solid surfaces, because a translucent body
     would show the tray through it. */
  .card.swipe-on, .crow.swipe-on { overflow: hidden; touch-action: pan-y; }
  .card.swipe-on { padding: 0; gap: 0; }
  .card.swipe-on .card-body {
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    padding: var(--s-3);
  }
  .card.swipe-on .card-body, .crow.swipe-on .crow-body {
    position: relative;
    z-index: 1;
    background-color: var(--bg-1);
    transform: translateX(var(--row-x));
    transition: transform var(--row-t, var(--d-norm)) var(--ease-out);
    touch-action: pan-y;
  }
  /* Held reads on the body now (the frame's fill would sit under the tray). */
  .card.swipe-on.is-open, .crow.swipe-on.is-open { background: transparent; }
  .card.swipe-on.is-open .card-body, .crow.swipe-on.is-open .crow-body {
    background-image: linear-gradient(var(--accent-fill), var(--accent-fill));
  }
  /* On touch the foot of buttons goes: Call, Text and Email are the left
     tray, the stage verb is the right one, and all of it is in the drill. */
  .card.swipe-on .card-foot, .crow.swipe-on .row-actions { display: none; }
  .lz-zones { position: absolute; inset: 0; display: flex; justify-content: space-between; align-items: stretch; }
  .lz { display: flex; align-items: stretch; }
  /* Never as wide as the commit line (half the row), so a short drag has a
     resting place short of "do it". */
  .lz.lead { width: min(104px, calc(40% - 12px)); }
  .lz.lead:empty, .lz.trail:empty { width: 0; }
  .lz.trail { width: min(180px, calc(50% - 12px)); }
  .lz-btn {
    appearance: none;
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    padding: 0 4px;
    background: var(--bg-3);
    border: none;
    border-radius: 0;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    color: var(--ink-1);
    text-decoration: none;
    cursor: pointer;
  }
  .lz-btn + .lz-btn { border-left: 1px solid var(--line); }
  .lz-btn:active { background: var(--bg-2); }
  .lz-btn.advance { color: var(--accent); }
  .lz-l { max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  @media (prefers-reduced-motion: reduce) {
    .card.swipe-on .card-body, .crow.swipe-on .crow-body { transition: none; }
  }
  /* And a lost lead you just finished reading is legible enough to find. */
  .crow[data-stage="lost"].is-seen { opacity: 0.85; }
  /* The rail's 2px track stays so the row keeps its geometry, but it is
     empty at rest: the stage is the word on the row (.row-stage), not a
     colour down its edge. It lights only for the one held row (above). */
  .row-rail {
    width: 2px;
    height: 26px;
    border-radius: var(--r-pill);
    background: transparent;
  }
  .row-avatar {
    width: 34px; height: 34px;
    border-radius: var(--r-sm);
    display: flex; align-items: center; justify-content: center;
    color: #fff; font-weight: 600; font-size: var(--t-xs);
    flex-shrink: 0;
    box-shadow: 0 1px 0 var(--edge) inset;
  }
  /* Meta facts are atomic (dot + value travel together across wraps). The
     service fact alone may be long — it truncates on its own line instead
     of stacking three lines or overflowing the row. */
  .rm-it { white-space: nowrap; }
  .rm-soon { color: var(--ink-1); font-weight: 600; }
  .rm-svc { max-width: 100%; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  /* Same rule as the card: the wait on an unanswered lead is stated in ink.
     Tabular figures come from the global `.num` on the span, not from here. */
  .rm-wait { color: var(--ink-1); font-weight: 600; }
  .row-stage {
    font-size: var(--t-xs);
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0.01em;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .row-actions { display: inline-flex; gap: 6px; align-items: center; justify-self: end; }
  .row-action { flex: 0 0 auto; }

  /* ───────── Responsive ─────────
     The .bento grid collapses to one column < 900px (app.css). Above that,
     we reflow the command header internals + the list row at narrow widths. */
  @media (max-width: 1100px) {
    .cmd-metrics { grid-template-columns: 1fr 1fr; row-gap: var(--s-4); }
    .cmd-metric:nth-child(odd)::before { display: none; }
  }
  @media (max-width: 900px) {
    .cmd-search { flex: 1 1 100%; order: -1; max-width: none; }
  }
  @media (max-width: 720px) {
    /* TWO columns, not one (mobile-native §5.5). A single column turned the
       three headline numbers into three stacked rows — roughly a third of a
       phone screen of pre-list scroll before the first lead — while every
       other cockpit page (Jobs:1817, Invoices:1668) runs its numbers 2-up at
       this width. Per the Metric-in-flex law nothing here sizes the value:
       Metric's own container query reads the track it lands in and steps
       itself, so a 2-up phone row and a 3-up desktop row stay one instrument.
       Zero column gutter — the hairlines are already off at this width (next
       line), so a gutter would be dead measure, not a divider. */
    /* The quartet leaves the phone: quoted value, won and win rate are the
       sub line word for word, and "in pipeline" is the Active count on the
       segment below. Same call as Jobs, Invoices and Quotes. */
    .cmd-metrics { display: none; }

    /* The 16px search row is in the global cockpit block (app.css) at this
       same breakpoint. */

    .seg { flex: 1; justify-content: center; }
    .seg-btn { flex: 1; justify-content: center; min-height: 44px; }
    /* One "New lead" on a phone, and it is the disc (its menu puts New lead
       first on this page). The Request form button STAYS: hiding the whole
       group left a phone with leads no way to reach the form link at all. */
    .cmd-actions .new-btn { display: none; }
    /* The scope label sits above its chip row rather than stealing measure
       from it on a 375px column. */
    .cmd-scope { flex-direction: column; align-items: stretch; gap: var(--s-2); }

    /* The one-line chip scroller is in the global cockpit block (app.css).
       Leads' chip rows sit in a narrower column than the other three, so the
       max-width the global does not set is kept here. */
    .pills { max-width: 100%; }

    /* Speed-to-lead rows on a phone: the wait + the name keep the first line,
       the service/source fact drops (it is on the card behind the tap), and
       the call buttons stay a full thumb wide. */
    .cn-open { min-height: 56px; padding-right: var(--s-2); }
    .cn-fact { display: none; }
    .cn-work { min-height: 44px; }
    .cn-act :global(.qc-circle .qc-btn) { min-width: 44px; min-height: 44px; }

    /* Field-critical tap targets — call/text/advance from a truck — get the
       full 44px thumb size on small screens. min-* beats the component's own
       width/height regardless of cascade order. */
    /* ONE LINE, NOT TWO. The advance verb sat on its own full-width row under
       the contact circles, so every lead card on a phone was four lines deep
       and the board scrolled like a form. Circles left, the verb right, on
       one line; the map pin gives way on a phone to make that fit (the
       address is on the lead, one tap in — this card is for replying). If a
       second verb is present (Assign) the pair wraps as a unit. */
    .card-foot { flex-wrap: wrap; }
    .card-foot :global(.qc-map) { display: none; }
    .card-action { min-height: 44px; flex: 0 0 auto; padding: 0 12px; }
    .card-actions { width: auto; margin-left: auto; flex-wrap: wrap; justify-content: flex-end; }
    .card-foot :global(.qc-circle .qc-btn),
    .row-actions :global(.qc-circle .qc-btn) { min-width: 44px; min-height: 44px; }

    /* List row drops to identity + facts, with the trailing cluster on its
       own line — same reflow as the Jobs board and the Quotes list. */
    .crow-body {
      grid-template-columns: 2px 34px minmax(0, 1fr);
      grid-template-rows: auto auto;
      row-gap: var(--s-2);
      padding: var(--s-3) var(--s-2);
    }
    .row-rail   { grid-row: 1 / -1; height: 100%; align-self: stretch; }
    .row-avatar { grid-row: 1 / -1; align-self: start; }
    .r-trail {
      grid-column: 3 / -1;
      grid-row: 2;
      justify-content: flex-start;
      flex-wrap: wrap;
      gap: var(--s-2);
    }
    .r-amt { min-width: 0; font-size: var(--t-sm); }
    .row-actions { flex-wrap: wrap; justify-self: start; }
    /* The number is not a fact a list needs (Jobs rows never print one); on
       a phone it is one swipe away and pushed every row to three lines. */
    .rm-phone { display: none; }
    /* On touch the trailing cluster is just the amount, so it goes back up
       beside the name: two lines, like every other row on a phone. */
    .crow.swipe-on .crow-body { grid-template-columns: 2px 34px minmax(0, 1fr); grid-template-rows: auto; }
    .crow.swipe-on .r-trail { display: none; }
    .crow.swipe-on .r-amt-inline { margin-left: auto; flex: none; font-size: var(--t-sm); }
    .crow.swipe-on .row-avatar { align-self: center; }
    /* One line of facts: a long service truncates instead of folding the
       row to three lines (the card above it makes the same call). */
    .crow.swipe-on .r-meta { flex-wrap: nowrap; overflow: hidden; }
    .crow.swipe-on .rm-it, .crow.swipe-on .row-stage { flex: none; }
    .crow.swipe-on .rm-svc { flex: 0 1 auto; }
    /* Skeleton follows the row's phone reflow so loading and loaded occupy
       the same space. */
    .sk-row { grid-template-columns: 34px minmax(0, 1fr); gap: var(--s-3); padding: var(--s-3) var(--s-2); }
    .sk-amt { display: none; }
    .loading-note { padding-left: var(--s-2); padding-right: var(--s-2); }
  }
  @media (max-width: 480px) {
    /* Dup radar: the CTA drops under the text instead of squeezing it. */
    .dup-btn { grid-template-columns: auto 1fr; }
    .dup-cta { grid-column: 2; justify-self: start; }
  }
  /* 721–960 (a tablet) has the quick-add disc too, so the page's own filled
     New button would be a second primary for the same verb — same call as
     the phone block above. */
  @media (max-width: 960px) { .cmd-actions .new-btn { display: none; } }
  :global(.leads-first .panel-head) { display: none !important; }
  /* With no header button showing on a phone, the empty actions row still
     wrapped to a line of its own and brought the row gap with it. */
  .cb-solo { row-gap: 0; }
</style>
