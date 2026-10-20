<script>
  // CampaignComposer — the templated mass-messaging cockpit.
  // Opened via the global `bulksms:open` event (smart-blast chips, cmd-K,
  // Comms band). Compose tab: template library → audience → message →
  // REVIEW → live progress. History tab: past blasts + drafts.
  //
  // ─────────────────────────────────────────────────────────────────────
  // THE REVIEW STAGE — this is the one action in the app that cannot be
  // undone, recalled or edited once it starts. The old gate was a button
  // that had to be clicked twice within six seconds, with a one-line
  // footnote. Two clicks in the same spot is not a decision; it is a
  // double-click.
  //
  // So sending now goes through a full-screen review that answers, in
  // order, every question you'd want answered before texting a hundred
  // customers at once:
  //   • exactly how many people, and exactly WHO (the whole list, named)
  //   • the exact message a REAL named recipient will receive, steppable
  //   • who got dropped and for what reason (opt-out / duplicate / bad number)
  //   • what it costs, in segments, before it goes
  //   • what is wrong with it — blockers that disable the send, and
  //     warnings (no STOP line, unicode) that don't
  // planCampaign() in campaigns.svelte.js is the same pure reduction the
  // runner performs immediately before sending, so what this screen shows
  // IS what will happen.

  import { store } from './store.svelte.js';
  import { tradeKey } from './trades.js';
  import { MOD_KEY } from './format.js';
  import {
    campaignTemplatesFor, AUDIENCES, audienceLabel, buildAudience,
    // ONE row about one campaign. The History tab below and the /campaigns
    // route render the same six facts — the status ladder (draft /
    // interrupted / partly failed / sent), the audience label with its own
    // fallback, and the date — and a second list rebuilding that ladder is
    // how "Interrupted" quietly stops meaning interrupted on one of them.
    campaignRowFacts,
    renderCampaignBody, campaignRun, runCampaign,
    saveDraft, deleteCampaign, clientTagAudiences, MAX_CAMPAIGNS,
    planCampaign, bodyHasOptOutLine, MAX_RECIPIENTS_PER_RUN, unresolvedPlaceholders,
    SEGMENT_PRESETS, SEGMENT_DEFAULTS, segmentKey, parseSegment, isSegmentKey,
    audienceCount, propertyCensus, addressAreas, messagedSince,
    // The hour guard, aliased because `sendTimeWarning` is the name of the
    // string this screen renders. One rule, two send surfaces — see the
    // SEND-TIME GUARD note below.
    sendTimeWarning as campaignSendTimeWarning
  } from './campaigns.svelte.js';
  // THE SEND LEASE is read off the module NAMESPACE, never named-imported —
  // same rule the drill's brake follows and for the same reason: a named
  // import of something campaigns.svelte.js does not export yet is a hard
  // error under native ESM in dev and a rollup error in the build, so this
  // file would stop compiling on any day the lock layer is mid-flight.
  // Through the namespace an absent export reads as `undefined`, and the
  // screen says what is actually true instead of painting a guarantee that
  // does not exist. See THE SEND LEASE below.
  import * as campaignsApi from './campaigns.svelte.js';
  // THE PRICE OF A SEGMENT IS NOT THE STICKER. Twilio's Canadian outbound rate
  // is USD $0.0083; Canadian carriers add a per-message pass-through on top of
  // it that Twilio bills straight through, and on Ontario mobiles that lands
  // the all-in between CAD $0.016 and $0.018 — about double. sms-encoding.js
  // owns that band, owns the GSM-7/UCS-2 tables, and counts the way a carrier
  // counts (an escape-table character costs TWO septets, not one). It is the
  // only counter in this file: quoting the sticker to a man about to text 181
  // customers understates his bill by half.
  //
  // TWILIO_BALANCE is the other half of the same sentence and the reason the
  // Fall blast was invisible: the composer could say what a blast COSTS and
  // had nothing at all to say about what was AVAILABLE. An unknown balance
  // rendered as a blank reads as "fine". It is now rendered as the reason.
  import {
    smsParts, formatSegmentCost, SEGMENT_COST_CAD, SEGMENT_COST_CAD_LOW,
    TWILIO_BALANCE
  } from './sms-encoding.js';
  import { getTemplates, formatPhone, inAppTexting } from './comms.svelte.js';
  // The multi-tenant seam (lib/business.js) — resolvers read the owner's saved
  // settings and fall back to today's literals. Used for the message
  // PLACEHOLDER (so a second operator isn't prompted to introduce themselves
  // as somebody else) and to fill identity tokens the moment a template is
  // pasted — see fillIdentity below.
  import { ownerFirstName, businessName, identity } from './business.js';
  import { openCampaign } from './drills.svelte.js';
  import Modal from './Modal.svelte';
  import Button from './Button.svelte';
  import TextArea from './TextArea.svelte';
  import Icon from './Icon.svelte';
  import ConfirmInline from './ConfirmInline.svelte';
  import { toast } from './toast.svelte.js';
  import { actionFailed } from './firestore.js';
  import { untrack } from 'svelte';
  import WinBackPanel from './WinBackPanel.svelte';

  let { open = $bindable(false), preset = null } = $props();

  let tab = $state('compose');          // compose | history | guide
  let stage = $state('compose');        // compose | review
  let name = $state('');
  let audienceKey = $state('all');
  let body = $state('');
  let selectedIds = $state(new Set());
  let recSearch = $state('');
  let draftId = $state(null);
  let sending = $state(false);
  let confirmDeleteId = $state(null);
  // Which History row is asking "text all of these people again?". A separate
  // latch from the delete confirm on purpose — arming one must never arm the
  // other, and the two questions have opposite answers.
  let confirmCopyId = $state(null);

  // A RUN THAT STOPPED, AND WHERE. Survives the run so the operator is still
  // looking at it after the progress bar is gone — the Fall blast's whole
  // failure was that the news arrived days later, in a report. Cleared only by
  // starting another blast, never by a timer and never by a toast expiring.
  //   { at, total, sent, failed, why, todo, name }
  let haltNotice = $state(null);

  // Client ids and lead ids are SEPARATE sequences, so a bare numeric id is
  // not a unique handle on a recipient. Every selection key, every keyed
  // {#each} and every saved-draft restore goes through this.
  const uidOf = (r) => (r?.kind === 'lead' ? 'l:' : 'c:') + r?.id;

  // Re-seed from preset each time the modal opens — but never clobber an
  // in-progress compose. An accidental Esc + reopen keeps your half-written
  // blast; only an explicit payload (smart-blast chip, draft) replaces it.
  let _openedWith = $state(null);
  $effect(() => {
    // Closing the modal disarms — a gate that survived an Esc and a re-open
    // would be a one-tap blast waiting on a screen nobody was looking at.
    if (!open) { _openedWith = null; stage = 'compose'; confirmDeleteId = null; confirmCopyId = null; ledgerOpen = null; disarm(); return; }
    if (_openedWith === preset) return;
    _openedWith = preset;
    const p = preset || {};
    if (p.tab) tab = p.tab;
    // Deep-open a saved draft/record straight into the compose surface
    // (used by CampaignDrill's "Open in composer & send").
    if (p.draftId) {
      const c = (store.campaigns || []).find(x => x.id === p.draftId);
      if (c) { loadCampaign(c, c.status === 'draft'); return; }
    }
    const hasPayload = !!(p.audience || p.template || p.name);
    if (!hasPayload) {
      if (!body.trim() && !name.trim()) tab = p.tab || 'compose';
      return; // plain open — leave whatever was being composed alone
    }
    tab = 'compose';
    stage = 'compose';
    body = p.template || '';
    name = p.name || '';
    draftId = null;
    recSearch = '';
    _lastAudienceKey = null; // force a fresh full-select for the new audience
    audienceKey = p.audience || 'all';
  });

  // ─── Audience ───
  const audienceResult = $derived(buildAudience(audienceKey));
  const tagAudiences = $derived(clientTagAudiences());
  const recipients = $derived(audienceResult.recipients);

  // EVERY count on this screen comes from audienceCount(), which is literally
  // `buildAudience(key).recipients.length`. There is no second way to count an
  // audience anywhere in this file, on purpose: the three times the chip has
  // lied about a blast, it lied because something counted the book a second
  // way and the two drifted.
  const audienceCounts = $derived.by(() => {
    const out = {};
    for (const a of AUDIENCES) {
      if (a.key === 'custom') { out[a.key] = null; continue; }
      out[a.key] = audienceCount(a.key);
    }
    for (const p of SEGMENT_PRESETS) out[p.key] = audienceCount(p.key);
    return out;
  });

  // ─── The segment builder ───
  // A canned audience answers one question. Selling a NEW service line to an
  // OLD book asks a question none of the nine answer — "commercial, still
  // active, not texted this month" — so conditions combine. The filter IS the
  // audience key (`seg:prop=commercial;seen=w365;cool=30`), which is what lets
  // a segment blast be saved as a draft, re-opened and shown in History with
  // no change to how a campaign record is written.
  let segOpen = $state(false);
  let segFilter = $state({ ...SEGMENT_DEFAULTS });
  // Keep the rack in sync when a PRESET or a saved draft sets the key.
  let _lastSegKey = $state('');
  $effect(() => {
    const k = audienceKey;
    if (!isSegmentKey(k) || k === _lastSegKey) return;
    _lastSegKey = k;
    segFilter = parseSegment(k);
    segOpen = true;
  });
  function setSeg(field, value) {
    const next = { ...segFilter, [field]: value };
    segFilter = next;
    const k = segmentKey(next);
    _lastSegKey = k;
    audienceKey = k;
  }
  const segActive = $derived(isSegmentKey(audienceKey));

  // What the book actually knows about commercial vs residential. This is not
  // decoration: against the real 181-client book exactly ONE record is marked
  // commercial, so a "commercial only" blast reaches one person. An operator
  // who reads that number without this line beside it concludes he has no
  // commercial customers, when what he has is an unfilled field.
  const census = $derived(propertyCensus());
  const areaSuggestions = $derived(addressAreas(3).slice(0, 10));
  const hasTags = $derived(tagAudiences.length > 0);

  const COOLDOWNS = [
    { v: 0,  label: 'Off' },
    { v: 7,  label: '7 days' },
    { v: 14, label: '14 days' },
    { v: 30, label: '30 days' },
    { v: 60, label: '60 days' }
  ];
  const SEEN_OPTIONS = [
    { v: 'any',   label: 'Any' },
    { v: 'w365',  label: 'Within a year' },
    { v: 'o365',  label: 'Over a year' },
    { v: 'never', label: 'Never served' }
  ];
  const BOOK_OPTIONS   = [['clients', 'Clients'], ['leads', 'Leads'], ['all', 'Both']];
  const PROP_OPTIONS   = [['any', 'Any'], ['commercial', 'Commercial'], ['residential', 'Residential'], ['unknown', 'Not on file']];
  const RHYTHM_OPTIONS = [['any', 'Any'], ['recurring', 'Regulars'], ['onetime', 'One-time']];
  const MONEY_OPTIONS  = [['any', 'Any'], ['unpaid', 'Owing'], ['clear', 'Paid up']];

  // ═══════════════════════════════════════════════════════════════════════
  // EVERY NUMBER IN THE RACK IS THE HEAD COUNT YOU GET IF YOU PRESS IT
  // ═══════════════════════════════════════════════════════════════════════
  // The rack COMBINES conditions, and it used to carry two standalone counts
  // inside it. The area suggestions showed how many records mention that word
  // across both books — a record frequency, counted twice for a client and a
  // lead at the same address, and blind to whether any of them can be texted.
  // The tag chips showed the size of the tag audience ON ITS OWN. Neither is
  // what happens when you press them, because a press INTERSECTS with every
  // condition already set: pressing "riverbend · 84" while Commercial was
  // selected landed on four people.
  //
  // Two numbers rendered identically, one a head count and one not, is the
  // same failure as an audience chip that overstates a blast — just in smaller
  // type. So every option is now priced the one honest way: build the segment
  // that pressing it would produce, and measure its recipient list through the
  // same single reduction the chip above uses. The number under your finger IS
  // the number you land on, and a 0 says so out loud instead of leaving you to
  // press it and find out.
  //
  // COST, measured on a book Sam's size (181 clients, 27 leads, 1,200 jobs,
  // 400 invoices): 33 options priced in one pass, 5 ms. It is a single derived
  // pass per condition change, and it returns empty while the rack is shut, so
  // a composer with the rack closed pays nothing at all.
  const rackCounts = $derived.by(() => {
    const out = new Map();
    if (!segOpen) return out;
    const at = (field, value) => {
      const k = field + '=' + value;
      if (!out.has(k)) out.set(k, audienceCount(segmentKey({ ...segFilter, [field]: value })));
    };
    for (const [v] of BOOK_OPTIONS) at('book', v);
    for (const [v] of PROP_OPTIONS) at('prop', v);
    for (const [v] of RHYTHM_OPTIONS) at('rhythm', v);
    for (const [v] of MONEY_OPTIONS) at('money', v);
    for (const o of SEEN_OPTIONS) at('seen', o.v);
    for (const c of COOLDOWNS) at('cool', c.v);
    for (const a of areaSuggestions) at('area', a.token);
    for (const t of tagAudiences) at('tag', t.tag);
    return out;
  });
  const rackN = (field, value) => rackCounts.get(field + '=' + value);

  // Preselect on audience change ONLY. The naive version also tracked
  // `recipients` (read inside the effect), so any live store change — a
  // Firestore snapshot, the opt-out auto-flag firing mid-send — silently
  // wiped manual deselections. Guard on the key actually changing.
  // 'custom' starts empty (hand-picked); a loaded draft restores its saved
  // picks via _pendingSelection.
  let _lastAudienceKey = $state(null);
  let _pendingSelection = null;
  $effect(() => {
    const key = audienceKey;
    const recs = recipients;
    if (key === _lastAudienceKey) return;
    _lastAudienceKey = key;
    if (_pendingSelection) {
      selectedIds = new Set(_pendingSelection);
      _pendingSelection = null;
    } else {
      selectedIds = new Set(key === 'custom' ? [] : recs.map(uidOf));
    }
  });

  const visibleRecipients = $derived.by(() => {
    const term = recSearch.trim().toLowerCase();
    if (!term) return recipients;
    // Phone matching only kicks in at 3+ digits — a digitless term must
    // never match phones (includes('') is true for everything).
    const tDigits = term.replace(/\D/g, '');
    return recipients.filter(r =>
      (r.name || '').toLowerCase().includes(term) ||
      (r.hint || '').toLowerCase().includes(term) ||
      (tDigits.length >= 3 && String(r.phone || '').replace(/\D/g, '').includes(tDigits))
    );
  });

  function toggle(uid) {
    const next = new Set(selectedIds);
    if (next.has(uid)) next.delete(uid); else next.add(uid);
    selectedIds = next;
  }
  function selectAllVisible() { selectedIds = new Set([...selectedIds, ...visibleRecipients.map(uidOf)]); }
  function selectNone() { selectedIds = new Set(); }

  const chosen = $derived(recipients.filter(r => selectedIds.has(uidOf(r))));

  // ─── The plan — the single source of truth about this blast ───
  // Same pure reduction runCampaign performs immediately before it sends.
  const campaignName = $derived(name.trim() || audienceLabel(audienceKey) + ' campaign');
  const plan = $derived(planCampaign({ body, name: campaignName, audienceKey, recipients: chosen }));
  const queued = $derived(plan.queued);

  // ─── What it costs, counted the way a carrier counts ───
  // smsParts knows both GSM 03.38 tables, so `€` and `{` cost two septets and
  // one em dash drops the whole message from 160 characters a segment to 70.
  // This is the BODY as typed — the right figure for the character counter
  // under the editor, and the wrong one for a bill. See below.
  const seg = $derived(smsParts(body));

  // ═══════════════════════════════════════════════════════════════════════
  // THE BILL IS COUNTED ON THE MESSAGES THAT GO OUT, NOT ON THE ONE TYPED
  // ═══════════════════════════════════════════════════════════════════════
  // The old figure was `smsParts(body).segments * queued.length` — the segment
  // count of the UNRENDERED body, with `{first}` counted as seven literal
  // characters. Nobody receives that string. Two ways it understates a real
  // bill, and the second one is expensive:
  //
  //   LENGTH. `{first}` is 7 characters; "Christopher" is 11 and `{name}`
  //   "Christopher Vandermeer" is 22 in place of 6. A body sitting at 154
  //   characters is quoted as one segment a person and bills two for everyone
  //   whose name is longer than the token it replaced.
  //
  //   ENCODING — the one that actually costs money. A body can be flawless
  //   GSM-7 and still flip to unicode PER PERSON, because the name is
  //   substituted into it. "Renée", "Café Bleu Property Mgmt", or an
  //   apostrophe that arrived in the book from a phone contact as U+2019:
  //   any one of them drops THAT person's message from 160 characters a
  //   segment to 70, exactly the halving the composer already shouts about
  //   when the character comes from the keyboard. Arriving from the book, it
  //   was invisible — and it is the more likely of the two, because a name
  //   field is where accents live.
  //
  // So every queued recipient's ACTUAL outbound string is rendered and
  // counted, and the total is the sum. One smsParts pass per recipient; on a
  // 200-person blast against the real book that is ~200 × 160 characters,
  // which is a fraction of a millisecond and only re-runs when the body or
  // the list changes. An empty body or an empty list short-circuits to zero.
  const recordIndex = $derived.by(() => {
    const m = new Map();
    for (const c of store.clients || []) m.set('c:' + c.id, c);
    for (const l of store.leads || []) m.set('l:' + l.id, l);
    return m;
  });

  const billing = $derived.by(() => {
    const q = queued;
    const base = seg;
    const empty = { segments: 0, min: 0, max: 0, varies: false, nameUnicode: [], nameOver: [] };
    if (!q.length || !body.trim()) return empty;
    let total = 0, min = Infinity, max = 0;
    const nameUnicode = [];   // clean body, unicode name — their text costs 70/segment
    const nameOver = [];      // clean body, but the filled name pushes them over
    for (const r of q) {
      const rec = recordIndex.get(uidOf(r)) || { name: r.name };
      const p = smsParts(renderCampaignBody(body, rec));
      total += p.segments;
      if (p.segments < min) min = p.segments;
      if (p.segments > max) max = p.segments;
      if (p.encoding === 'UCS-2' && base.encoding !== 'UCS-2') nameUnicode.push(r);
      else if (p.segments > base.segments) nameOver.push(r);
    }
    return {
      segments: total,
      min: min === Infinity ? 0 : min,
      max,
      varies: max !== min,
      nameUnicode, nameOver
    };
  });

  const totalSegments = $derived(billing.segments);
  const costLabel = $derived(formatSegmentCost(totalSegments));
  // The bottom of the measured band, same arithmetic, so the rate line and the
  // headline can never drift from each other.
  const costLowLabel = $derived.by(() => {
    const v = totalSegments * SEGMENT_COST_CAD_LOW;
    if (v <= 0) return '$0.00';
    return v < 0.01 ? 'under $0.01' : '$' + v.toFixed(2);
  });

  // Selected rows the plan is going to DROP, so the audience list can say so
  // per person instead of only in a summary count.
  const droppedById = $derived.by(() => {
    const m = new Map();
    for (const r of plan.skipped.optedOut)  m.set(uidOf(r), 'opted out');
    for (const r of plan.skipped.duplicate) m.set(uidOf(r), 'duplicate number');
    for (const r of plan.skipped.noPhone)   m.set(uidOf(r), 'unusable number');
    return m;
  });

  // Everyone who has ever texted STOP, from both books. This is the rail the
  // whole feature rests on, so it gets stated whether or not it fired today.
  const optedOutPeople = $derived.by(() => {
    const out = [];
    for (const c of store.clients) if (c?.smsOptOut) out.push({ k: 'c' + c.id, name: c.name || '—', phone: c.phone || '' });
    for (const l of store.leads)   if (l?.smsOptOut) out.push({ k: 'l' + l.id, name: l.name || '—', phone: l.phone || '' });
    return out;
  });
  let optOutOpen = $state(false);

  // ═══════════════════════════════════════════════════════════════════════
  // THE EXCLUSION LEDGER — every person the audience does not reach, named
  // ═══════════════════════════════════════════════════════════════════════
  // A silent exclusion is how an operator stops believing the count. Five
  // reasons a record in the picked audience does not get a text, and every one
  // of them names the people rather than only counting them:
  //
  //   opted out          they said STOP — by record or by number, both books
  //   duplicate number   two cards, one phone; the second is never queued
  //   unusable number    no number, seven digits, an extension glued on
  //   texted recently    the cooldown — this is how a warm list stays warm
  //   hand-removed       unticked on this screen, which used to just vanish
  //
  // The first four come from buildAudience, which is the same reduction the
  // chip count is measured from. The fifth is this screen's own doing.
  const handRemoved = $derived(recipients.filter(r => !selectedIds.has(uidOf(r))));

  // Anyone in the CURRENT selection who has had a campaign text in the last 30
  // days. On a segment this is already excluded (`cool=`); on the nine canned
  // audiences it is a warning with a one-tap fix, because turning fatigue on
  // by default would silently change what every existing chip means.
  const FATIGUE_DAYS = 30;
  const fatigued = $derived(segActive && parseSegment(audienceKey).cool > 0 ? [] : messagedSince(queued, FATIGUE_DAYS));

  const ledger = $derived.by(() => {
    const rows = [];
    const a = audienceResult;
    if (a.excluded?.optedOut?.length)          rows.push({ key: 'optedOut',  tone: 'amber', why: 'Opted out',                     who: a.excluded.optedOut });
    if (a.excluded?.duplicate?.length)         rows.push({ key: 'duplicate', tone: '',      why: 'Same number as someone already on the list', who: a.excluded.duplicate });
    if (a.excluded?.noPhone?.length)           rows.push({ key: 'noPhone',   tone: '',      why: 'No usable number',              who: a.excluded.noPhone });
    if (a.excluded?.recentlyMessaged?.length)  rows.push({ key: 'recent',    tone: '',      why: 'Texted by a campaign recently', who: a.excluded.recentlyMessaged });
    if (handRemoved.length)                    rows.push({ key: 'removed',   tone: '',      why: 'Removed by hand',               who: handRemoved });
    return rows;
  });
  const ledgerTotal = $derived(ledger.reduce((n, r) => n + r.who.length, 0));
  let ledgerOpen = $state(null);   // which ledger row is expanded

  // ─── The review screen's copy of the ledger ───
  // Same five rails PLUS the sixth only the plan knows about: a record that
  // was fine when the audience was built and has been opted out, deduped or
  // broken since. It used to be a separate `<li>` outside the loop, and it was
  // NOT counted in the heading above it — so a review that dropped three
  // people at plan time said "NOT getting it — 4" over five names. One list,
  // one total, and the arithmetic below closes.
  const lateDrops = $derived([
    ...plan.skipped.optedOut, ...plan.skipped.duplicate, ...plan.skipped.noPhone
  ]);
  const reviewLedger = $derived.by(() => {
    const rows = ledger.slice();
    if (lateDrops.length) rows.push({
      key: 'late', tone: 'amber',
      why: 'Dropped since this list was built — opted out, duplicate or unusable number',
      who: lateDrops
    });
    return rows;
  });
  const excludedTotal = $derived(ledgerTotal + lateDrops.length);
  // The whole audience, and it must equal the two halves. Stated so the
  // operator has an arithmetic check on the screen rather than four numbers
  // he has to trust: everyone the audience found is either texted or listed.
  const audiencePool = $derived(queued.length + excludedTotal);

  // ─── Included, but flagged ───
  // These people ARE getting the text. They belong nowhere near the exclusion
  // ledger — putting them there would be the same lie in the other direction —
  // but they are the two facts an operator would want before spending the
  // money, and until now both were a six-name summary inside a warning.
  const flaggedIncluded = $derived.by(() => {
    const rows = [];
    if (fatigued.length) rows.push({
      key: 'inc:fatigue', tone: 'amber',
      why: `Already had a campaign text in the last ${FATIGUE_DAYS} days`,
      who: fatigued
    });
    if (plan.unreachable?.length) rows.push({
      key: 'inc:unreachable', tone: 'amber',
      why: 'Did not reach a phone last time and still flagged',
      who: plan.unreachable
    });
    if (billing.nameUnicode.length) rows.push({
      key: 'inc:unicode', tone: 'amber',
      why: 'Their name has a character texts can’t carry plainly — 70 characters to a text for them, not 160',
      who: billing.nameUnicode
    });
    if (billing.nameOver.length) rows.push({
      key: 'inc:long', tone: '',
      why: 'Their name is long enough to push their message into an extra text',
      who: billing.nameOver
    });
    return rows;
  });
  const flaggedTotal = $derived(flaggedIncluded.reduce((n, r) => n + r.who.length, 0));

  const nameList = (list, cap = 12) => {
    const names = list.map(r => r.name || formatPhone(r.phone) || '—');
    return names.length <= cap
      ? names.join(', ')
      : names.slice(0, cap).join(', ') + ' + ' + (names.length - cap) + ' more';
  };

  // ─── Message + preview ───
  let previewIdx = $state(0);
  const previewList = $derived(queued.length ? queued : chosen);
  const pIdx = $derived(previewList.length ? Math.min(previewIdx, previewList.length - 1) : 0);
  const previewRecipient = $derived(previewList[pIdx] || null);
  const recordFor = (r) => {
    if (!r) return null;
    return r.kind === 'lead'
      ? store.leads.find(l => l.id === r.id) || null
      : store.clients.find(c => c.id === r.id) || null;
  };
  const previewRecord = $derived(recordFor(previewRecipient));
  const previewBody = $derived(
    renderCampaignBody(body, previewRecord || (previewRecipient ? { name: previewRecipient.name } : { name: 'Jane Doe' }))
  );
  function stepPreview(d) {
    const n = previewList.length;
    if (n < 2) return;
    previewIdx = (pIdx + d + n) % n;
  }

  // THREE NAMED PEOPLE, not one. A stepper is a control an operator can skip;
  // three rendered messages sitting on the review screen are read. First,
  // middle and last of the queue, so a merge field that only breaks on the
  // one person with no name on file cannot hide at position 94 of 181.
  const previewTrio = $derived.by(() => {
    const q = queued;
    if (!q.length) return [];
    const idx = [...new Set([0, Math.floor(q.length / 2), q.length - 1])].filter(i => i < q.length);
    return idx.map(i => {
      const r = q[i];
      return { r, at: i, body: renderCampaignBody(body, recordFor(r) || { name: r.name }) };
    });
  });

  // ─── Identity fill ───
  // Identity tokens — {business}, {owner}, {etransfer}, {phone}, {website},
  // {review} — are facts about US, resolved through the business.js seam
  // (owner's saved settings, compiled literals as fallback). A campaign can
  // only personalize {first}/{name} per recipient, so identity is filled the
  // moment a template lands in the editor: the body on screen IS the outbound
  // string. A token whose resolver yields nothing survives visibly and the
  // unresolved-placeholder blocker catches it before anything sends.
  function fillIdentity(text) {
    const ids = identity();
    return String(text || '').replace(/\{([a-z][a-z0-9_]*)\}/g, (m, t) =>
      Object.prototype.hasOwnProperty.call(ids, t) ? ids[t] : m);
  }

  function applyCampaignTemplate(t) {
    body = fillIdentity(t.body);
    if (!name.trim()) name = t.label;
  }

  // Only the saved texts a campaign can actually send: "Confirm your {service}
  // on {date}" has nothing to fill those with, so offering it here was a
  // paste the Review screen then refused.
  const opTemplates = $derived(getTemplates().filter((t) => unresolvedPlaceholders(fillIdentity(t.body)).length === 0));
  let opTplOpen = $state(false);
  // null = follow the message: open while it is empty, folded once it is not.
  let tplOpen = $state(null);
  const tplShown = $derived(tplOpen ?? !body.trim());
  // The business's own trade first, then texts for any business; every
  // other trade's seasonal texts one tap away.
  let tplAll = $state(false);
  const templates = $derived(campaignTemplatesFor(tradeKey(), { all: tplAll }));

  // When everything still unresolved is an identity token, the fix is one
  // tap, not a trip back to the keyboard.
  const identityFixable = $derived.by(() => {
    if (!plan.unresolved.length) return false;
    const ids = identity();
    return plan.unresolved.every(tok =>
      Object.prototype.hasOwnProperty.call(ids, tok.slice(1, -1)));
  });

  // ─── What's wrong with this blast ───
  // Blockers disable the send outright — each one is a thing runCampaign
  // would throw on AFTER the click, which is far too late to find out.
  const blockers = $derived.by(() => {
    const out = [];
    // A list is texted from the business number; a phone can only hand off
    // one text at a time. Planning and saving still work without one.
    if (!inAppTexting()) {
      out.push("Campaigns send from your business texting number, which isn't set up yet. You can plan this one and save it as a draft.");
    }
    if (!body.trim()) out.push('The message is empty.');
    if (plan.unresolved.length) {
      out.push(`The message still contains ${plan.unresolved.join(', ')} — a campaign can only fill {first} and {name}, so that would go out to customers exactly as written.`);
    }
    if (plan.oversize) {
      out.push(`${queued.length} people in one run is over the ${MAX_RECIPIENTS_PER_RUN} cap. Split it — by tag, or hand-picked — and send in batches.`);
    }
    if (!queued.length) {
      out.push(plan.excluded
        ? `Nobody left to text — all ${plan.excluded} selected are opted out, duplicate numbers, or have no usable number.`
        : 'Nobody is selected.');
    }
    return out;
  });

  // Warnings never block. They are the things a person would regret, not the
  // things the system refuses.
  const warnings = $derived.by(() => {
    const out = [];
    if (body.trim() && !bodyHasOptOutLine(body)) {
      out.push({
        key: 'stop',
        text: 'No opt-out line. Marketing texts in Canada need a visible way out, and without one there is nothing for a customer to reply to except you.',
        fixLabel: 'Add “Reply STOP to opt out.”'
      });
    }
    if (seg.encoding === 'UCS-2') {
      const off = seg.offenders.map(o => `“${o.char}”`).join(', ');
      out.push({
        key: 'unicode',
        text: `${off || 'A character'} in this message is outside the GSM alphabet, which flips the whole body to unicode — a segment drops from 160 characters to 70. This campaign bills ${totalSegments} segments (${costLabel}) instead of roughly a third of that.`,
        fixLabel: seg.offenders.some(o => o.suggestion) ? 'Swap them for plain characters' : ''
      });
    } else if (seg.segments > 2) {
      out.push({ key: 'long', text: `Each person is billed ${seg.segments} texts for this message — ${totalSegments} segments, ${costLabel}. Trimming it under 160 characters would make it one.` });
    }
    // A CLEAN BODY THAT STILL BILLS AS UNICODE. The check above tests the body
    // as typed; this one tests the strings that go out. A name carrying é, ñ or
    // an apostrophe that arrived in the book from a phone contact as U+2019 is
    // substituted INTO a flawless GSM-7 message and flips that one person's
    // text to 70 characters a segment. Nothing on this screen could see it
    // before, because nothing on this screen counted a rendered message.
    if (billing.nameUnicode.length) {
      out.push({
        key: 'name-unicode',
        text: `${billing.nameUnicode.length} ${billing.nameUnicode.length === 1 ? 'person on this list has a name' : 'people on this list have names'} carrying a character outside the GSM alphabet. The message is clean, but their name goes into it, so ${billing.nameUnicode.length === 1 ? 'their text' : 'their texts'} bill at 70 characters a segment instead of 160. The ${costLabel} below already counts that. They are named under “Getting it, but worth knowing”.`
      });
    }
    // Numbers a previous blast proved could not reach a phone, and that a human
    // has since flagged. ADVISORY — they are still texted; the point is that
    // the fact reaches the operator before the money is spent, not after. The
    // names live in the flagged section below, in full, rather than as a
    // six-name fragment inside a sentence.
    if (plan.unreachable?.length) {
      out.push({
        key: 'unreachable',
        text: `${plan.unreachable.length} of these ${plan.unreachable.length === 1 ? 'number' : 'numbers'} did not reach a phone last time and ${plan.unreachable.length === 1 ? 'is' : 'are'} still flagged. They will be texted anyway — they are named below.`
      });
    }
    // BLAST FATIGUE. A warm list becomes a dead one by being texted too often,
    // and until now nothing in this app remembered that these people were in
    // last week's blast too.
    if (fatigued.length) {
      out.push({
        key: 'fatigue',
        text: `${fatigued.length} of these ${fatigued.length === 1 ? 'person' : 'people'} already had a campaign text in the last ${FATIGUE_DAYS} days. A second one this soon is what draws a STOP, and a STOP is a carrier-level block only the customer can lift. They are named below.`,
        fixLabel: `Leave them out of this one`,
        fix: 'cooldown'
      });
    }
    return out;
  });

  // Turn the fatigue warning into a real exclusion: switch to the equivalent
  // segment carrying a cooldown. On a segment that is one condition; on a
  // canned audience it becomes a segment over the whole book, which is a
  // change big enough that it happens on a click and never on its own.
  function applyCooldown() {
    const base = isSegmentKey(audienceKey) ? parseSegment(audienceKey) : { ...SEGMENT_DEFAULTS, book: 'all' };
    segFilter = { ...base, cool: FATIGUE_DAYS };
    const k = segmentKey(segFilter);
    _lastSegKey = k;
    audienceKey = k;
    segOpen = true;
  }

  function fixWarning(w) {
    if (w.fix === 'cooldown') return applyCooldown();
    if (w.key === 'unicode') return toPlainCharacters();
    return addOptOutLine();
  }

  // Only the characters sms-encoding.js knows a safe substitution for. A
  // character with no suggestion is left alone and stays flagged: an operator
  // can act on "there is a → in this message"; nobody can act on a word that
  // quietly lost a letter.
  function toPlainCharacters() {
    let next = body;
    for (const o of seg.offenders) {
      if (!o.suggestion) continue;
      next = next.split(o.char).join(o.suggestion);
    }
    body = next;
  }

  function addOptOutLine() {
    body = String(body || '').replace(/\s+$/, '') + ' Reply STOP to opt out.';
  }

  // Roughly one send a second plus the awaited round-trip.
  const etaLabel = $derived.by(() => {
    const secs = Math.round(queued.length * 1.4);
    if (secs < 60) return `about ${Math.max(5, secs)} seconds`;
    const mins = Math.round(secs / 60);
    return `about ${mins} minute${mins === 1 ? '' : 's'}`;
  });

  // ══════════════════════════════════════════════════════════════════════
  // THE SEND LEASE — read-only here, and it FAILS CLOSED
  // ══════════════════════════════════════════════════════════════════════
  // WHAT WENT WRONG. `campaignRun.active` is a module-local $state object: it
  // lives in ONE TAB'S MEMORY. Sam's phone and the sales laptop each held
  // their own copy, both read false, and both sent the whole list. 229 real
  // customers, and a share of them got the same marketing text twice.
  //
  // The lock itself belongs to campaigns.svelte.js — a shared claim two
  // devices can both see. This file does not build one and must never grow a
  // second: two mechanisms disagreeing is the original bug with extra steps.
  // What this file owns is WHAT THE SECOND PERSON SEES, and the whole reason
  // the sales guy reached for a second device is that his screen showed him a
  // failure and one button.
  //
  // THE INVERSION. Everywhere else in this codebase a guard fails OPEN — the
  // wipe guard writes when it is unsure, because refusing a write takes a
  // cleaner offline mid-shift. THIS ONE FAILS CLOSED. A customer who never
  // gets a blast costs one follow-up. A customer who gets it twice costs
  // trust, and usually answers STOP. So every unknown below resolves to
  // "do not send": no lease object, an unreadable one, a holder we cannot
  // name, a claim we cannot prove is ours — all of them block.
  //
  // Probed through a VARIABLE key, never `campaignsApi.sendLease` written
  // out, because a literal property read on a module namespace is resolved at
  // build time and rollup would emit "not exported by" on every build until
  // the lock lands — a standing warning that teaches people to ignore
  // warnings. Indirection keeps the probe honest and the build clean, and it
  // picks the lock up the moment it exists.
  const LEASE_STATES = ['sendLease', 'campaignLease', 'campaignLock', 'sendLock', 'runLease'];
  // Read-only verbs ONLY. `checkSendLock`/`claimLease` are deliberately not on
  // this list: a probe that runs once a second must never be able to ACQUIRE.
  const LEASE_READERS = ['readSendLease', 'sendLeaseState', 'campaignLeaseState', 'leaseState', 'describeLease'];

  const HELD_WORDS = new Set(['held', 'holding', 'locked', 'busy', 'sending', 'active', 'claimed', 'taken']);
  const FREE_WORDS = new Set(['free', 'idle', 'open', 'none', 'released', 'clear', 'available', 'unlocked']);
  // Longer than any legal run: the cap is 500 recipients at ~1.4s each, so a
  // maximum blast is about twelve minutes.
  const LEASE_ODD_SEC = 15 * 60;

  function leaseRaw() {
    // State objects first — cheap, reactive, and provably side-effect free.
    for (const k of LEASE_STATES) {
      const v = campaignsApi[k];
      if (v && typeof v === 'object') return v;
    }
    for (const k of LEASE_READERS) {
      const f = campaignsApi[k];
      if (typeof f !== 'function') continue;
      try {
        const v = f();
        // An async reader cannot be consumed from a derived, and awaiting one
        // here would paint a stale answer. Absent is safer than stale.
        if (v && typeof v === 'object' && typeof v.then !== 'function') return v;
      } catch { return { status: 'unknown' }; }
    }
    // The other plausible shape: the lock rides on campaignRun, which is
    // already module $state the loop reads between sends. THE KEY EXISTING IS
    // THE CONTRACT — campaignRun is a hand-written literal, so these appear on
    // it only because somebody put them there to be checked.
    for (const k of ['lease', 'lock']) {
      const v = campaignRun[k];
      if (v && typeof v === 'object') return v;
    }
    if ('leaseHolder' in campaignRun || 'leaseBy' in campaignRun || 'lockedBy' in campaignRun) return campaignRun;
    return null;
  }

  const firstOf = (o, keys) => {
    for (const k of keys) {
      const v = o[k];
      if (v !== undefined && v !== null && v !== '') return v;
    }
    return null;
  };

  function leaseMs(v) {
    if (v == null) return null;
    if (typeof v === 'number' && Number.isFinite(v)) return v < 1e11 ? v * 1000 : v;
    const t = Date.parse(String(v));
    return Number.isFinite(t) ? t : null;
  }

  // Held-ness alone, read straight off the source rather than through the
  // `lease` derived below — the ticker gates on this, and `lease` consumes
  // the ticker, so routing the effect through it would close a loop.
  const leaseRawHeld = $derived.by(() => {
    const raw = leaseRaw();
    if (!raw) return false;
    const word = String(firstOf(raw, ['status', 'state']) ?? '').toLowerCase();
    if (HELD_WORDS.has(word)) return true;
    if (FREE_WORDS.has(word)) return false;
    const flag = firstOf(raw, ['held', 'locked', 'busy', 'claimed']);
    if (typeof flag === 'boolean') return flag;
    return !!firstOf(raw, ['holder', 'holderName', 'by', 'owner', 'lockedBy', 'leaseBy', 'leaseHolder']);
  });

  // A clock, but only while there is something moving to time. A composer
  // left open on a Tuesday must not re-render once a second until the tab is
  // closed. It ticks while THIS tab sends and — the case the old code never
  // had — while somebody ELSE holds the claim, so "started 40 seconds ago"
  // keeps counting on the device that is only watching.
  let nowMs = $state(Date.now());
  $effect(() => {
    if (!open) return;
    if (!campaignRun.active && !leaseRawHeld) return;
    const t = setInterval(() => { nowMs = Date.now(); }, 1000);
    return () => clearInterval(t);
  });

  const lease = $derived.by(() => {
    // Touch the clock so the age below re-reads every tick.
    const now = nowMs;
    const raw = leaseRaw();
    // NO LOCK LAYER AT ALL. Not an error and not a lie — this is the state
    // the app shipped in, and it is exactly the state that double-sent. The
    // screen says so rather than implying a safety it does not have.
    if (!raw) return { layer: false, held: false, mine: false, unknown: false, holder: '', ageSec: 0, campaignId: null, stale: false };

    const word = String(firstOf(raw, ['status', 'state']) ?? '').toLowerCase();
    const flag = firstOf(raw, ['held', 'locked', 'busy', 'claimed']);
    const holderRaw = firstOf(raw, ['holder', 'holderName', 'by', 'owner', 'ownerName', 'lockedBy', 'leaseBy', 'leaseHolder', 'user', 'userName', 'device', 'deviceName']);
    const holder = typeof holderRaw === 'string' ? holderRaw.trim() : '';
    const since = leaseMs(firstOf(raw, ['since', 'at', 'startedAt', 'acquiredAt', 'claimedAt', 'heartbeatAt', 'updatedAt', 'ts']));
    const campaignId = firstOf(raw, ['campaignId', 'id']) ?? null;
    // THE LOCK LAYER'S OWN SENTENCE. campaigns.svelte.js answers 'unknown' for
    // two states that are nothing alike, and it says which one it is:
    //
    //   "The account has not finished loading…"   nobody is sending. Wait a beat.
    //   "…a send lock this app cannot read."      NOBODY can send until an
    //                                             owner clears it in the console.
    //
    // Both used to be painted as "another device may be sending right now".
    // For the first that is a FALSE ALARM ABOUT A SECOND DEVICE — which is
    // exactly the thought that ends with a person picking up a second device.
    // So the layer's own words win whenever it has any.
    const why = String(firstOf(raw, ['why', 'reason', 'detail', 'message']) ?? '').trim();
    // When the claim lapses if the holder never speaks again. It is renewed
    // while a run is alive, so this is a floor on the wait and never a
    // countdown to a button — nothing here unlocks when it passes.
    const until = leaseMs(firstOf(raw, ['expiresAt', 'until', 'expires', 'validUntil']));

    // Held-ness, in confidence order. If NOTHING here answers the question,
    // the answer is `unknown` — and unknown blocks. Reading a lock we do not
    // understand as "free" is the failure mode that texts people twice.
    let held = null;
    if (word) {
      if (HELD_WORDS.has(word)) held = true;
      else if (FREE_WORDS.has(word)) held = false;
    }
    if (held === null && typeof flag === 'boolean') held = flag;
    if (held === null && holder) held = true;
    // A lock layer that is present but says nothing readable.
    const unknown = held === null;
    held = held === true;

    // OURS OR THEIRS. Only an explicit self-flag, or a claim naming the same
    // campaign this tab is actively running, counts as ours. Everything else
    // is treated as somebody else's — which blocks. Failing closed is free in
    // this direction: a tab that really is sending is already blocked by
    // campaignRun.active, so the worst case of guessing "theirs" is that the
    // sender sees an honest banner about a run they can see anyway.
    const selfFlag = firstOf(raw, ['mine', 'isMine', 'self', 'isSelf', 'ours']);
    let mine = typeof selfFlag === 'boolean' ? selfFlag : false;
    if (!mine && campaignRun.active && campaignId != null && campaignId === campaignRun.campaignId) mine = true;

    const explicitStale = firstOf(raw, ['stale', 'expired', 'dead']);
    const ageSec = since ? Math.max(0, Math.round((now - since) / 1000)) : 0;

    return {
      layer: true, held, mine, unknown, holder, campaignId, why,
      ageSec, hasAge: !!since,
      // How long before the claim lapses on its own if the holder never speaks
      // again. Zero when the layer does not say, and the sentence is then
      // omitted rather than guessed at.
      clearsSec: until ? Math.max(0, Math.round((until - now) / 1000)) : 0,
      // NEVER a "break the lock" button. Deciding a claim is dead is the lock
      // layer's call, and a UI that lets a second person overrule it has
      // rebuilt the original bug with a confirmation on top. All this does is
      // say the age is odd, so the person reads it instead of tapping.
      stale: typeof explicitStale === 'boolean' ? explicitStale : (!!since && ageSec > LEASE_ODD_SEC)
    };
  });

  /** "about 40 seconds" / "about 3 minutes" — a floor on a wait, never a
   *  countdown. Rounded up so it never under-promises. */
  function waitText(sec) {
    if (sec <= 0) return '';
    if (sec < 90) return 'about ' + Math.max(5, Math.ceil(sec / 5) * 5) + ' seconds';
    const m = Math.ceil(sec / 60);
    return 'about ' + m + ' minute' + (m === 1 ? '' : 's');
  }

  function agoText(sec) {
    if (sec < 10) return 'just now';
    if (sec < 90) return sec + ' seconds ago';
    const m = Math.round(sec / 60);
    if (m < 60) return m + ' minute' + (m === 1 ? '' : 's') + ' ago';
    const h = Math.round(m / 60);
    return h + ' hour' + (h === 1 ? '' : 's') + ' ago';
  }

  // Somebody else is on the line. THIS is the state that had no screen.
  const foreignSend = $derived(lease.layer && (lease.unknown || (lease.held && !lease.mine)));

  // The sentence the second person reads instead of guessing. A disabled
  // button with no reason is what makes a person reach for another device.
  const foreignLine = $derived.by(() => {
    if (!foreignSend) return '';
    // The lock layer distinguishes "this screen has not loaded yet" from
    // "there is a lock here nobody can read". Its wording is the accurate one;
    // ours is the last resort for a lock layer that says nothing at all.
    if (lease.unknown) return lease.why || 'Another device may be sending right now — this one cannot tell.';
    const who = lease.holder || 'Another device';
    const when = lease.hasAge ? ', started ' + agoText(lease.ageSec) : '';
    return who + ' is sending this now' + when + '.';
  });

  // HOW THE WAIT ENDS, so it is a wait and not a dead end. The question after
  // "who" and "when" is "how long, and do I have to do something" — and "I
  // have to do something" is how a person ends up on a second device. The
  // answer is always: nothing to press, it clears itself.
  const foreignClears = $derived.by(() => {
    if (!foreignSend || lease.unknown) return '';
    const w = waitText(lease.clearsSec);
    return w
      ? 'Nothing to press here. The claim renews itself while that run is alive; if that device has already dropped off it releases on its own in ' + w + '.'
      : 'Nothing to press here — the claim releases itself when that run finishes or that device goes quiet.';
  });

  const canReview = $derived(body.trim().length > 0 && chosen.length > 0 && !campaignRun.active && !foreignSend);
  const canSend = $derived(blockers.length === 0 && !campaignRun.active && !sending && !foreignSend);

  // Why the send button is dark, in one sentence, always. Never a dead
  // control with no explanation.
  const sendBlockedWhy = $derived.by(() => {
    if (foreignSend) return foreignLine;
    if (campaignRun.active) return 'This device is already sending a campaign.';
    if (sending) return 'Sending…';
    if (blockers.length) return blockers[0];
    return '';
  });

  // The same courtesy for the OTHER dark button. `canReview` has four terms
  // and only one of them (foreignSend) was ever spoken: an empty body, an
  // empty audience and a run already in flight all produced the identical
  // generic footer line — "Sends go out one at a time from the business
  // line" — beside a dead primary button whose own label read "Review 0
  // recipients", which is a symptom, not a reason. Named in the order a
  // person builds a campaign, so the sentence changes as they work.
  const reviewBlockedWhy = $derived(
    foreignSend             ? foreignLine
    : campaignRun.active    ? 'A campaign is going out right now — this one waits until it finishes.'
    : !body.trim()          ? 'Write the message first.'
    : chosen.length === 0   ? 'Nobody is picked yet — choose who gets it.'
    : ''
  );

  // Why Save draft and Back to editing go dark: one reason, one sentence.
  // Both used to grey out mid-run with no title, no aria-label and no
  // adjacent text anywhere on the screen.
  const runHoldWhy = $derived(campaignRun.active ? 'A campaign is going out right now — wait for it to finish.' : '');

  function openReview() {
    if (!canReview) return;
    previewIdx = 0;
    haltNotice = null;
    stage = 'review';
  }

  // WHAT STOPPED THE RUN, read off the record the runner hands back.
  //
  // Written defensively on purpose. `runCampaign` lives in campaigns.svelte.js
  // — another owner's file — and does not stamp these fields yet; the halt
  // itself is being wired there against sms-encoding.js's guardSendFailed().
  // Reading them here first means the screen is ready the moment they land and
  // is inert until then, rather than the two halves waiting on each other.
  //
  // THREE SHAPES ACCEPTED, because only one of them exists today:
  //   record.halt            {stoppedAt, why, todo}  — what the guard returns
  //   record.haltedAt        a bare recipient number, with record.haltReason
  //   record.abortedReason   TODAY'S ONLY SHAPE. Set at campaigns.svelte.js
  //                          :2160 when the loop throws, with no index at all.
  function haltFrom(record, label) {
    if (!record) return null;
    const h = record.halt && typeof record.halt === 'object' ? record.halt : null;
    const at = Number(h?.stoppedAt ?? record.haltedAt);
    const why = String(h?.why || record.haltReason || record.abortedReason || '').trim();
    if (!why && !Number.isFinite(at)) return null;
    const r = record.results || {};
    return {
      name: label,
      // The record this halt belongs to, so the panel can hand the operator
      // to the ONE screen that knows who still needs the text. Without it the
      // panel is a dead end that states a problem and offers no way to act on
      // it — and the only control still lit is the Send button that would
      // re-run the whole list.
      id: record.id ?? null,
      at: Number.isFinite(at) && at > 0 ? at : null,
      total: Number(r.queued ?? r.attempted ?? 0) || queued.length,
      sent: Number(r.sent) || 0,
      failed: Number(r.failed) || 0,
      why: why || 'The run stopped before the end of the list and gave no reason.',
      todo: String(h?.todo || record.haltTodo || '').trim()
    };
  }

  // ── THE ARM GATE — the fail-safe that was missing ──────────────────────
  // 2026-08-23: a full 200-person blast went out on ONE tap of "Send to N now".
  // There was a review screen, but nothing between reading it and every phone
  // in the book buzzing. A blast is the single most irreversible button in this
  // product — you cannot unsend a text, and ~20 people replied STOP, which is a
  // carrier-level block that only the CUSTOMER can lift.
  //
  // So the button no longer sends. It ARMS. Above BIG_SEND the operator must
  // type the recipient count — a number they can only get by reading the line
  // that says how many people this reaches — and only then does the real send
  // control appear. Small sends still confirm, but with one tap, because a
  // 3-person follow-up does not deserve the same ceremony as 200.
  //
  // Deliberately NOT a window.confirm(): it is invisible to the design system,
  // unstyleable on a phone, and muscle-memory dismissable. This is a state the
  // screen enters and shows.
  // Head count for the Win-back tab badge. Opt-out belongs to the NUMBER, so
  // the same person on a client card and a lead card counts once.
  const optedOutCount = $derived.by(() => {
    const seen = new Set();
    const add = (r) => {
      if (!r?.smsOptOut) return;
      const k = String(r.phone || '').replace(/\D/g, '').slice(-10);
      if (k) seen.add(k);
    };
    for (const c of store.clients || []) add(c);
    for (const l of store.leads || []) add(l);
    return seen.size;
  });

  // ── SEND-TIME GUARD ─────────────────────────────────────────────────────
  // The accidental blast went out at 9pm on a Friday. The apology for it has
  // to name the time, because that is the half people actually resented — a
  // marketing text lands very differently at 9pm than at 10am, and the window
  // everyone in the trade sticks to is roughly 9am-8pm local.
  //
  // THE RULE ITSELF MOVED TO campaigns.svelte.js. Not tidiness: the Drafts
  // panel now fires a run of individually-written replies — twenty-six texts,
  // a second apart, from a screen the operator reaches after reading a tally —
  // and that is the same buzzing phone at the same hour. Two surfaces that can
  // wake two hundred people at 9pm must not hold two copies of the rule that
  // says so, so both ask the one function. What stays here is the CLOCK: the
  // guard is only useful if it can see the hour change.
  //
  // IT DID NOT TICK, once. `new Date()` inside a $derived has no reactive
  // dependency, so the warning was evaluated once and then frozen for the life
  // of the component. A composer opened at 19:50 and armed at 21:30 was told
  // "evening sends draw more opt-outs"; the 9pm sentence — the one written for
  // the exact hour the accident happened — could never fire on a screen that
  // had been open since before 9. So `clockMs` ticks every 30 seconds, and
  // ONLY while the review screen is up.
  let clockMs = $state(Date.now());
  $effect(() => {
    if (!open || stage !== 'review') return;
    clockMs = Date.now();
    const t = setInterval(() => { clockMs = Date.now(); }, 30_000);
    return () => clearInterval(t);
  });

  const sendTimeWarning = $derived(campaignSendTimeWarning(clockMs));

  const BIG_SEND = 25;
  let armed = $state(false);          // has the operator started confirming?
  let armText = $state('');           // what they typed into the count box
  const bigSend = $derived(queued.length >= BIG_SEND);
  const armSatisfied = $derived(!bigSend || armText.trim() === String(queued.length));

  // ── WHAT THE OPERATOR ACTUALLY AGREED TO ───────────────────────────────
  // A fingerprint of THIS blast: the message, the audience, the screen it is
  // being sent from, and — the part the old guard missed — WHO, by identity
  // and not by head count.
  //
  // The old disarm watched `[queued.length, body, audienceKey]`. Three holes
  // in one line: untick Bob and tick Alice and the count is unchanged, so a
  // gate armed for one list stayed armed for a different one. Switch between
  // two audiences that happen to be the same size and the same thing happens.
  // And a Firestore snapshot that swaps one recipient for another mid-review
  // does it with nobody touching the screen at all.
  //
  // Identity is the only honest fingerprint, so the fingerprint is the uid
  // list. On a 500-person cap that is a ~4KB string, rebuilt only when the
  // queue itself changes. JSON rather than a joined string, because any
  // separator an operator can type into the body is a separator two different
  // blasts can be made to collide on.
  const sendSignature = $derived(JSON.stringify([
    stage,
    audienceKey,
    queued.length,
    queued.map(uidOf),
    body
  ]));

  // The signature at the moment of arming. Empty means not armed.
  let armSig = $state('');

  function disarm() { armed = false; armText = ''; armSig = ''; }
  function armGate() { armText = ''; armSig = sendSignature; armed = true; }

  // Any change to who or what is being sent DISARMS. Arming a 12-person list
  // and then switching audiences to 200 must never stay armed. Comparing
  // against the signature the operator agreed to — rather than re-deriving
  // "did something change" — means this cannot be fooled by two changes that
  // cancel out in a count.
  $effect(() => {
    const sig = sendSignature;
    untrack(() => { if (armed && sig !== armSig) disarm(); });
  });

  async function fire() {
    if (!canSend) return;
    // STRUCTURAL, AND IT DOES NOT DEPEND ON EFFECT SCHEDULING. The check above
    // is reactive and reactive means "eventually"; this one is a plain
    // comparison at the instant of the send. It refuses a synthetic click, a
    // gate whose typed count no longer matches, and — the case the disarm
    // effect cannot promise to have flushed — a store snapshot that landed
    // between the tap and this line.
    //
    // AND IT IS NOT SILENT EITHER. This branch used to just `disarm(); return;`
    // with a comment calling that "silent-safe" — while the branch six lines
    // below it carries a NEVER SILENT banner and toasts. They are the same
    // failure seen from two angles: a person who has steeled themselves to
    // press a red button that texts 181 customers presses it, the gate resets
    // to unarmed, and NOTHING is said. That is indistinguishable from a broken
    // app, and "the app is broken, I'll find another way to send this" is the
    // literal reasoning that put the same marketing text on 229 phones twice.
    // Returning to an unarmed review screen is the right ACTION; it was never
    // an acceptable substitute for a sentence.
    if (!armed || !armSig || !armSatisfied) {
      disarm();
      toast.warn(armSatisfied
        ? 'The send gate reset itself — read the list again and re-arm.'
        : 'Type the recipient count in the box first, then press send.');
      return;
    }
    if (armSig !== sendSignature) {
      // NEVER SILENT. A dead tap on the one button a person has steeled
      // themselves to press is how they conclude the app is broken and go
      // looking for another way to send — which is the exact reasoning that
      // ended in two devices blasting the same list. Say what moved.
      disarm();
      toast.warn('The message or the list changed since you confirmed. Read it again and confirm the new number.');
      return;
    }
    const label = campaignName;
    sending = true;
    haltNotice = null;
    try {
      const record = await runCampaign({
        id: draftId,
        name: label,
        body,
        audienceKey,
        recipients: queued
      });
      const r = record.results;
      const halted = haltFrom(record, label);
      if (halted) {
        // STOP AND SAY SO. The composer stays open on the review screen with
        // the stop panel on it: an operator who is told "sent" and then finds
        // out from a report is the exact failure this wave exists to end.
        haltNotice = halted;
        toast.error(
          `${label}: STOPPED` + (halted.at ? ` at recipient ${halted.at}` : '') +
          ` — ${r.sent} sent, ${Math.max(0, (halted.total || 0) - (Number(r.sent) || 0))} never went out`
        );
        draftId = record.id || draftId;
        return;   // `finally` clears `sending`
      }
      if (r.failed > 0) {
        toast.error(`${label}: ${r.sent} sent · ${r.failed} failed`);
      } else {
        toast.success(`${label}: sent to ${r.sent} ${r.sent === 1 ? 'person' : 'people'}`);
      }
      draftId = null;
      body = '';
      name = '';
      stage = 'compose';
      // The payoff: close the composer and open the campaign drill so the
      // roster (replies, bookings, failures) is on screen immediately.
      open = false;
      if (record.historySaveFailed) {
        // The blast went out but never made it into history — say so, and
        // don't open a drill onto a campaign the store doesn't have.
        toast.warn('Sent — but the campaign record didn\'t save. Do NOT re-send.');
      } else {
        setTimeout(() => openCampaign(record.id), 80);
      }
    } catch (e) {
      toast.error(actionFailed('send this campaign', e));
    } finally {
      sending = false;
      // ONE ARM BUYS EXACTLY ONE BLAST.
      //
      // This was the largest remaining hole in the gate. On the success path
      // the composer closes and the open/close effect resets everything — but
      // the two paths that MATTER are the ones that stay on screen: a run that
      // halted part-way, and a run that threw. Neither changes the body, the
      // audience or the queue, so the disarm effect never fired, `armed` and a
      // still-valid typed count survived, and the one lit control was the red
      // "Yes — text 181 people" button. One tap re-sent the entire list,
      // including everyone who had already received it, six inches under a
      // panel that says in so many words "Re-running the whole list texts them
      // twice."
      //
      // So the gate closes on the way out, whatever happened. A second attempt
      // is a fresh decision: arm again and, above the big-send line, type the
      // count again.
      disarm();
    }
  }

  async function saveAsDraft() {
    if (!body.trim()) { toast.error('Write a message first'); return; }
    try {
      draftId = await saveDraft({
        id: draftId,
        name: campaignName,
        body, audienceKey,
        recipients: chosen
      });
      toast.success('Draft saved — send it from History any time');
    } catch (e) { toast.error(actionFailed('save the draft', e)); }
  }

  // ─── History ───
  const history = $derived(store.campaigns || []);

  function openRecord(c) {
    open = false;
    setTimeout(() => openCampaign(c.id), 80);
  }

  function loadCampaign(c, asDraft) {
    tab = 'compose';
    stage = 'compose';
    name = c.name || '';
    body = c.body || '';
    draftId = asDraft ? c.id : null;
    // Restore hand-picked recipients for drafts; live audiences recompute
    // fresh. _pendingSelection is consumed by the audience effect, so there
    // is no timing race with Svelte's effect scheduling.
    //
    // Read `recipientRefs` ({id, kind}) first. `recipientIds` was a plain
    // id-only MIRROR of the same list stored alongside it; new records no
    // longer carry it, so it stays here purely as a fallback for drafts
    // written before that stopped — and an id with no kind is a client, the
    // same assumption CampaignDrill makes.
    const savedKeys = Array.isArray(c.recipientRefs) && c.recipientRefs.length
      ? c.recipientRefs.map(r => (r.kind === 'lead' ? 'l:' : 'c:') + r.id)
      : (Array.isArray(c.recipientIds) ? c.recipientIds.map(id => 'c:' + id) : null);
    _pendingSelection = (c.audienceKey === 'custom' && savedKeys) ? savedKeys : null;
    _lastAudienceKey = null;
    audienceKey = c.audienceKey || 'all';
  }

  async function removeCampaign(id) {
    confirmDeleteId = null;
    try { await deleteCampaign(id); toast.success('Deleted'); }
    catch (e) { toast.error(actionFailed('delete that campaign', e)); }
  }

  // HOW MANY HAVE NOT BEEN TEXTED YET — a count, not a plot. A filled bar
  // says "some of it is done", which is the one thing the head count above it
  // already says, with the actual number of people in it. And the number that
  // matters mid-run is the one a bar cannot show: how many are still to come,
  // because that is what a resume would be sending to if this stopped now.
  const runLeft = $derived(Math.max(0, (campaignRun.total || 0) - (campaignRun.done || 0)));

  // Mid-run halt, straight off the shared run state. Same defensive read as
  // haltFrom() — campaigns.svelte.js does not stamp it yet, and this is inert
  // rather than wrong until it does.
  const runHalt = $derived.by(() => {
    const h = campaignRun.halt && typeof campaignRun.halt === 'object' ? campaignRun.halt : null;
    const at = Number(h?.stoppedAt ?? campaignRun.haltedAt);
    const why = String(h?.why || campaignRun.haltReason || '').trim();
    if (!why && !Number.isFinite(at)) return null;
    return { at: Number.isFinite(at) && at > 0 ? at : null, why: why || 'The run stopped.' };
  });
  // The audience picker's groups — presentation only: every key is one of
  // AUDIENCES or SEGMENT_PRESETS, counted exactly as before.
  const AUD_GROUPS = [
    { label: 'Everyone',     keys: ['seg:book=all;cool=30', 'all', 'leadsOpen', 'leadsQuoted'] },
    { label: 'Around a job', keys: ['today', 'tomorrow', 'todayDone'] },
    { label: 'By history',   keys: ['seg:prop=residential;seen=w365', 'seg:prop=residential;seen=o365', 'stale'] },
    { label: 'Money',        keys: ['unpaid'] },
    { label: 'By property',  keys: ['seg:book=all;prop=commercial', 'seg:book=all;prop=unknown'] }
  ];
  const audName = (k) => SEGMENT_PRESETS.find((p) => p.key === k)?.label || AUDIENCES.find((a) => a.key === k)?.label || k;
  const audWhy = (k) => SEGMENT_PRESETS.find((p) => p.key === k)?.why || '';
</script>

<Modal bind:open title="Campaigns" size="xl" onclose={() => open = false}>
  {#snippet children()}
    <div class="cc">
      {#if stage === 'compose'}
        <div class="cc-tabs" role="tablist">
          <button class="cc-tab" class:on={tab === 'compose'} role="tab" aria-selected={tab === 'compose'} onclick={() => tab = 'compose'} type="button">
            <Icon name="send" size={12} /> Compose
          </button>
          <button class="cc-tab" class:on={tab === 'history'} role="tab" aria-selected={tab === 'history'} onclick={() => tab = 'history'} type="button">
            <Icon name="clock" size={12} /> History
            {#if history.length}<span class="cc-tab-n num">{history.length}</span>{/if}
          </button>
          <button class="cc-tab" class:on={tab === 'winback'} role="tab" aria-selected={tab === 'winback'} onclick={() => tab = 'winback'} type="button">
            <Icon name="phone" size={12} /> Opted out
            {#if optedOutCount}<span class="cc-tab-n num">{optedOutCount}</span>{/if}
          </button>
          <button class="cc-tab" class:on={tab === 'guide'} role="tab" aria-selected={tab === 'guide'} onclick={() => tab = 'guide'} type="button">
            <Icon name="help" size={12} /> How it works
          </button>
        </div>
      {/if}

      <!-- ═══════ SOMEBODY ELSE IS ON THE LINE ═══════
           The screen that did not exist. Two people both wanted the blast to
           finish, both saw a failure and one button, and both pressed it.
           Neither did anything wrong — nothing on either screen mentioned the
           other person. This states WHO and WHEN, because a disabled button
           with no reason is precisely what sends a person to a second
           device. -->
      {#if foreignSend}
        <div class="cc-held" role="status">
          <div class="cc-held-head">
            <span class="cc-held-dot" aria-hidden="true"></span>
            <span class="cc-held-who">{foreignLine}</span>
          </div>
          <p class="cc-held-sub">
            {#if lease.unknown}
              This device cannot prove nobody else is mid-send, so sending is held until it can. Nobody
              misses a text because of this — the worst case is one follow-up; the worst case of guessing
              wrong is a customer getting the same message twice.
            {:else}
              Sending is held on this device until that run finishes. It is the same list, going out
              from there — pressing send here would text every one of them a second time.
              {#if foreignClears}<br />{foreignClears}{/if}
            {/if}
            {#if lease.stale && !lease.unknown}
              <br />That run started longer ago than any campaign takes to send. If it is genuinely dead the lock
              releases itself; nothing here can or should overrule it from a second device.
            {/if}
          </p>
        </div>
      {/if}

      <!-- No lock layer visible at all. Not an error — this is the state the
           app double-sent in — but the screen refuses to imply a safety it
           does not have. It appears only on the surface where the send lives,
           never over History. -->
      {#if !lease.layer && !campaignRun.active && stage === 'review'}
        <p class="cc-nolock" role="status">
          <span class="cc-held-dot" aria-hidden="true"></span>
          <span>This device cannot see whether anyone else is sending. If a second person has this open,
            check with them before you send — the two screens do not know about each other.</span>
        </p>
      {/if}

      {#if campaignRun.active}
        <div class="cc-progress" role="status">
          <div class="cc-progress-head">
            <span class="cc-progress-name">Sending “{campaignRun.name}”</span>
            <span class="cc-progress-count num">{campaignRun.done} / {campaignRun.total}{campaignRun.failed ? ` · ${campaignRun.failed} failed` : ''}</span>
          </div>
          <!-- ZERO CHARTS. This was a filled bar; a bar of one proportion is a
               worse instrument than the head count beside it, and it hid the
               figure that actually matters while a blast is in flight — how
               many people have NOT been texted yet. That is the number a
               resume would go to if this run stopped here. -->
          <p class="cc-progress-left">
            <span class="num">{runLeft}</span>
            {runLeft === 1 ? 'still to text' : 'still to text'}{campaignRun.skipped ? ` · ${campaignRun.skipped} skipped for an opt-out` : ''}
          </p>
          {#if campaignRun.current}<span class="cc-progress-cur">→ {campaignRun.current}</span>{/if}
          <!-- Live halt, mid-run. campaignRun is a hand-written literal in
               campaigns.svelte.js and does not carry these yet; reading them
               here costs nothing and means the strip is right the moment the
               runner stamps them. -->
          {#if runHalt}
            <p class="cc-halt-live">
              <span class="rv-dot" aria-hidden="true"></span>
              <span>Stopped{runHalt.at ? ' at recipient ' + runHalt.at : ''} — {runHalt.why}</span>
            </p>
          {/if}
        </div>
      {/if}

      <!-- ═══ A RUN THAT STOPPED. The panel the Fall blast did not have. ═══
           Not a toast: a toast is gone in four seconds and this is the fact
           the operator has to act on. It states what went out, what did NOT,
           and the recipient number a resume starts from. -->
      {#if haltNotice}
        <div class="cc-halt" role="alert">
          <div class="cc-halt-head">
            <span class="cc-halt-dot" aria-hidden="true"></span>
            <span class="cc-halt-title">
              “{haltNotice.name}” stopped{haltNotice.at ? ' at recipient ' : ''}{#if haltNotice.at}<span class="num">{haltNotice.at}</span>{/if}
            </span>
          </div>
          <dl class="cc-halt-kv">
            <dt>Went out</dt>
            <dd><span class="num">{haltNotice.sent}</span> of <span class="num">{haltNotice.total}</span></dd>
            <dt>Never sent</dt>
            <dd><span class="num">{Math.max(0, haltNotice.total - haltNotice.sent)}</span></dd>
            {#if haltNotice.at}
              <dt>Resume from</dt>
              <dd>recipient <span class="num">{haltNotice.at}</span> on the roster</dd>
            {/if}
          </dl>
          <p class="cc-halt-why">{haltNotice.why}</p>
          {#if haltNotice.todo}<p class="cc-halt-todo">{haltNotice.todo}</p>{/if}
          <p class="cc-halt-warn">
            The people above recipient <span class="num">{haltNotice.at || haltNotice.sent}</span> already
            got this text. Re-running the whole list texts them twice.
          </p>
          <!-- THE ACTION AFTER A PARTIAL RUN IS RESUME, AND IT IS NOT HERE.
               This composer only knows the whole audience; the campaign drill
               is the only screen that knows which of them still need the text
               and can send to those and only those. Leaving this panel with
               no way forward is what leaves a person staring at a Send button
               that would text all 229 again — which is the exact tap that
               happened. -->
          {#if haltNotice.id != null}
            <button class="cc-halt-go" type="button"
                    onclick={() => { const id = haltNotice.id; open = false; setTimeout(() => openCampaign(id), 80); }}>
              <Icon name="eye" size={12} /> See exactly who still needs it
            </button>
          {/if}
        </div>
      {/if}

      {#if stage === 'review'}
        <!-- ═══════════ REVIEW — the last screen before it's gone ═══════════ -->
        <div class="rv">
          <header class="rv-head">
            <span class="rv-eyebrow">Final check</span>
            <h3 class="rv-h">
              This texts <span class="num">{queued.length}</span> {queued.length === 1 ? 'person' : 'people'}
            </h3>
            <p class="rv-sub">
              “{campaignName}” goes out one text at a time from the business line — {etaLabel}.
              Replies land in the Comms inbox. <strong>It cannot be recalled.</strong>
            </p>
          </header>

          {#each blockers as b, i (i)}
            <p class="rv-flag" data-tone="red">
              <span class="rv-dot" aria-hidden="true"></span>
              <span>
                {b}
                {#if identityFixable && b.includes(plan.unresolved[0])}
                  <button class="rv-fix" type="button" onclick={() => body = fillIdentity(body)}>
                    Fill in your business details
                  </button>
                {/if}
              </span>
            </p>
          {/each}

          {#each warnings as w (w.key)}
            <p class="rv-flag" data-tone="amber">
              <span class="rv-dot" aria-hidden="true"></span>
              <span>
                {w.text}
                {#if w.fixLabel}
                  <button class="rv-fix" type="button" onclick={() => fixWarning(w)}>{w.fixLabel}</button>
                {/if}
              </span>
            </p>
          {/each}

          <!-- THE MESSAGE, rendered for three real, named people.
               A stepper is a control an operator can skip. Three messages
               sitting on the page are read — and a merge field that only
               breaks on the one record with no name on file cannot hide at
               position 94 of 181. -->
          <section class="rv-sec">
            <div class="rv-sec-head">
              <span class="rv-label">
                Exactly as sent{#if previewTrio.length > 1}{' — '}<span class="num">{previewTrio.length}</span> of <span class="num">{queued.length}</span>{/if}
              </span>
              {#if previewList.length > 1}
                <div class="rv-nav">
                  <button type="button" onclick={() => stepPreview(-1)} aria-label="Previous recipient"><Icon name="chevron-up" size={11} /></button>
                  <span class="rv-nav-n num">{pIdx + 1}/{previewList.length}</span>
                  <button type="button" onclick={() => stepPreview(1)} aria-label="Next recipient"><Icon name="chevron-down" size={11} /></button>
                </div>
              {/if}
            </div>
            {#each previewTrio as p (uidOf(p.r))}
              <div class="rv-msg">
                <span class="rv-to">
                  <span class="rv-to-name">{p.r.name || '—'}</span>
                  <span class="mono">{formatPhone(p.r.phone)}</span>
                  <span class="rv-to-at">#<span class="num">{p.at + 1}</span> of <span class="num">{queued.length}</span></span>
                </span>
                <p class="rv-bubble">{p.body}</p>
              </div>
            {/each}
            {#if previewRecipient && !previewTrio.some(p => uidOf(p.r) === uidOf(previewRecipient))}
              <div class="rv-msg">
                <span class="rv-to">
                  <span class="rv-to-name">{previewRecipient.name || '—'}</span>
                  <span class="mono">{formatPhone(previewRecipient.phone)}</span>
                  <span class="rv-to-at">#<span class="num">{pIdx + 1}</span></span>
                </span>
                <p class="rv-bubble">{previewBody}</p>
              </div>
            {/if}
          </section>

          <!-- COST, stated before the click, at the price it actually costs.
               Four positions of one figure — per person, this blast, the rate,
               and what the rate is — because a rate is a number, not a chart. -->
          <section class="rv-sec">
            <span class="rv-label">What it costs</span>
            <dl class="rv-kv">
              <dt>Per person</dt>
              <dd>
                {#if billing.varies}
                  <span class="num">{billing.min}</span>–<span class="num">{billing.max}</span> texts each — not the same for
                  everyone, because the name filled into {'{first}'} is a different length for each of them
                {:else}
                  <span class="num">{seg.segments}</span> {seg.segments === 1 ? 'text' : 'texts'} each ·
                  <span class="num">{seg.chars}</span> characters, <span class="num">{seg.perSegment}</span> to a text
                  {#if seg.encoding === 'UCS-2'}· a curly quote or dash makes it 70 to a text, not 160{/if}
                {/if}
              </dd>
              <dt>This campaign</dt>
              <dd>
                <span class="num">{totalSegments}</span> {totalSegments === 1 ? 'text' : 'texts'} across
                <span class="num">{queued.length}</span> {queued.length === 1 ? 'person' : 'people'}
                <span class="rv-dim">— counted on the {queued.length === 1 ? 'message' : 'messages'} that actually go out, name filled in, not on the body as typed</span>
              </dd>
              <dt>All in</dt>
              <dd><strong>{costLabel}</strong></dd>
              <dt>Balance</dt>
              <dd class:rv-unknown={!TWILIO_BALANCE.readable}>
                {#if TWILIO_BALANCE.readable}
                  <strong>{TWILIO_BALANCE.line}</strong>
                {:else}
                  {TWILIO_BALANCE.line}
                {/if}
              </dd>
              <dt>The rate</dt>
              <dd class="rv-rate">
                ${SEGMENT_COST_CAD.toFixed(3)} a segment — Twilio's Canadian price plus the
                carrier pass-through they bill straight through. Roughly double the sticker rate,
                and the number your invoice will actually show. The measured band is
                ${SEGMENT_COST_CAD_LOW.toFixed(3)}–${SEGMENT_COST_CAD.toFixed(3)}
                ({costLowLabel}–{costLabel} for this campaign); the figure above is the top of it,
                because a bill under the estimate is a good surprise and the other way round is not.
              </dd>
            </dl>
            <!-- THE HALF THAT WAS MISSING. Last fall this blast ran out of
                 Twilio credit at recipient 215, 14 people never got the text,
                 and the app said nothing — because the balance was not shown
                 as unknown, it was not shown at all, and a blank reads as
                 fine. It is a sentence now, whether or not it is a number. -->
            {#if !TWILIO_BALANCE.readable}
              <p class="rv-balance">
                <span class="rv-dot" aria-hidden="true"></span>
                <span>
                  <strong>This screen cannot tell you whether that will clear.</strong>
                  {TWILIO_BALANCE.why}
                  If the account runs dry mid-run the send now stops and names the recipient it
                  stopped on, instead of failing quietly to the end of the list.
                </span>
              </p>
            {/if}
          </section>

          <!-- WHO. Not a count — the list. -->
          <section class="rv-sec">
            <span class="rv-label">Who gets it — <span class="num">{queued.length}</span></span>
            <ul class="rv-who">
              {#each queued as r (uidOf(r))}
                <li>
                  <span class="rv-who-name">{r.name || '—'}</span>
                  {#if r.kind === 'lead'}<span class="rv-who-kind">lead</span>{/if}
                  <span class="rv-who-hint">{r.hint || ''}</span>
                  <span class="rv-who-phone num">{formatPhone(r.phone)}</span>
                </li>
              {/each}
            </ul>
          </section>

          <!-- ═══ WHO WAS DROPPED, AND WHY. Every exclusion, named. ═══
               Three things were wrong with the old version of this section and
               all three come off the same root — it summarised where it should
               have stated.

               IT VANISHED WHEN IT WAS EMPTY. An operator scanning a review for
               "who is missing" and finding no section cannot tell "nobody was
               dropped" from "that isn't shown here". Absence is not an answer,
               so the section is now unconditional and says zero out loud, with
               the rails it checked named.

               THE HEADING UNDERCOUNTED. It read `ledgerTotal`, which did not
               include the plan-time drops rendered directly underneath it — so
               a review that dropped three people since the list was built put
               "NOT getting it — 4" over seven names. One list, one total.

               IT CAPPED AT TWENTY NAMES WITH NO WAY PAST. On a 200-person
               blast with 30 opt-outs the screen showed twenty and "+ 10 more",
               and the ten were unreachable without leaving Review. Every row
               now opens in place. -->
          <section class="rv-sec">
            <span class="rv-label">In this audience but NOT getting it — <span class="num">{excludedTotal}</span></span>
            {#if excludedTotal === 0}
              <p class="rv-none">
                <span class="rv-dot" data-tone="green" aria-hidden="true"></span>
                <span>
                  Nobody was dropped. All <span class="num">{queued.length}</span> the audience found are
                  getting it: none opted out, none share a number with someone already on the list, none
                  carry an unusable number, none were texted inside the cooldown, and none were unticked.
                </span>
              </p>
            {:else}
              <ul class="rv-drop">
                {#each reviewLedger as row (row.key)}
                  <li>
                    <span class="rv-drop-why">
                      <span class="rv-dot" data-tone={row.tone || null} aria-hidden="true"></span>
                      <span>{row.why} · <span class="num">{row.who.length}</span></span>
                      {#if row.who.length > 0}
                        <button class="rv-more" type="button"
                                aria-expanded={ledgerOpen === row.key}
                                onclick={() => ledgerOpen = ledgerOpen === row.key ? null : row.key}>
                          {ledgerOpen === row.key ? 'hide' : 'name them'}
                        </button>
                      {/if}
                    </span>
                    {#if ledgerOpen === row.key}
                      <ul class="optout-list">
                        {#each row.who as p, i (uidOf(p) + ':' + i)}
                          <li>
                            <span class="oo-name">{p.name || '—'}{#if p.dupeOf}<span class="oo-note"> same number as {p.dupeOf}</span>{/if}</span>
                            <span class="oo-phone num">{formatPhone(p.phone)}</span>
                          </li>
                        {/each}
                      </ul>
                    {:else}
                      <span class="rv-drop-who">{nameList(row.who, 20)}</span>
                    {/if}
                  </li>
                {/each}
              </ul>
            {/if}
            <!-- THE ARITHMETIC, so the four numbers on this screen are a sum an
                 operator can check in his head instead of four figures he has
                 to take on faith. Everyone the audience found is on exactly one
                 side of this line. -->
            <p class="rv-recon">
              <span class="num">{audiencePool}</span> in “{audienceLabel(audienceKey)}” =
              <span class="num">{queued.length}</span> texted + <span class="num">{excludedTotal}</span> not.
              Nobody is unaccounted for.
            </p>
          </section>

          <!-- ═══ GETTING IT ANYWAY, BUT WORTH KNOWING ═══
               These people ARE being texted, so they have no business in the
               ledger above — listing them as excluded would be the same lie
               pointing the other way. But they are the facts a person would
               want before spending the money, and each of them used to be a
               six-name fragment inside a warning sentence. -->
          {#if flaggedTotal > 0}
            <section class="rv-sec">
              <span class="rv-label">Getting it, but worth knowing — <span class="num">{flaggedTotal}</span></span>
              <ul class="rv-drop">
                {#each flaggedIncluded as row (row.key)}
                  <li>
                    <span class="rv-drop-why">
                      <span class="rv-dot" data-tone={row.tone || null} aria-hidden="true"></span>
                      <span>{row.why} · <span class="num">{row.who.length}</span></span>
                      <button class="rv-more" type="button"
                              aria-expanded={ledgerOpen === row.key}
                              onclick={() => ledgerOpen = ledgerOpen === row.key ? null : row.key}>
                        {ledgerOpen === row.key ? 'hide' : 'name them'}
                      </button>
                    </span>
                    {#if ledgerOpen === row.key}
                      <ul class="optout-list">
                        {#each row.who as p, i (uidOf(p) + ':' + i)}
                          <li>
                            <span class="oo-name">{p.name || '—'}</span>
                            <span class="oo-phone num">{formatPhone(p.phone)}</span>
                          </li>
                        {/each}
                      </ul>
                    {:else}
                      <span class="rv-drop-who">{nameList(row.who, 20)}</span>
                    {/if}
                  </li>
                {/each}
              </ul>
            </section>
          {/if}
        </div>

      {:else if tab === 'compose'}
        <div class="cc-grid">
          <!-- ── Left: message ── -->
          <div class="cc-col">
            <!-- The library is the way IN to a blank message, so it stands open
                 while the message is empty and folds to one line once there
                 are words to work on — on a phone it was ten boxed cards between
                 the campaign name and the message it fills. -->
            <div class="cc-field">
              <button class="tpl-toggle" type="button" onclick={() => tplOpen = !tplShown} aria-expanded={tplShown}>
                <span class="micro">Ready-made messages</span>
                <span class="tpl-toggle-n num">{templates.length}</span>
                <Icon name={tplShown ? 'chevron-up' : 'chevron-down'} size={11} />
              </button>
              {#if tplShown}
                <div class="tpl-grid">
                  {#each templates as t (t.key)}
                    <button class="tpl-card" type="button" onclick={() => { applyCampaignTemplate(t); tplOpen = null; }} title={t.body}>
                      <span class="tpl-top">
                        <span class="tpl-label">{t.label}</span>
                        <span class="tpl-season">{t.season}</span>
                      </span>
                      <span class="tpl-preview">{t.body}</span>
                    </button>
                  {/each}
                </div>
                <button class="tpl-more" type="button" onclick={() => tplAll = !tplAll}>
                  {tplAll ? 'Just my trade' : 'Show every trade'}
                </button>
              {/if}
            </div>

            <div class="cc-field">
              <div class="cc-field-row">
                <span class="micro">Message</span>
                {#if opTemplates.length}
                  <button class="cc-mini" type="button" onclick={() => opTplOpen = !opTplOpen} aria-expanded={opTplOpen}>
                    <Icon name="messages" size={11} /> Your saved texts
                  </button>
                {/if}
              </div>
              {#if opTplOpen}
                <div class="op-tpls">
                  {#each opTemplates as t (t.key)}
                    <button class="op-tpl" type="button" onclick={() => { body = fillIdentity(t.body); opTplOpen = false; }}>
                      <span class="op-tpl-label">{t.label}</span>
                      <span class="op-tpl-preview">{t.body}</span>
                    </button>
                  {/each}
                </div>
              {/if}
              <TextArea bind:value={body} maxLength={1600} rows={4} placeholder={`Hi {first}, it's ${ownerFirstName()} from ${businessName() || 'us'}…`} />
              <div class="seg-row">
                <span class="seg-hint"><span class="g-code">{'{first}'}</span> and <span class="g-code">{'{name}'}</span> fill in per person</span>
                <span class="seg-info" class:warn={seg.segments > 2 || seg.encoding === 'UCS-2'}>
                  <span class="num">{seg.chars}</span> characters · <span class="num">{seg.segments || 0}</span> {seg.segments === 1 ? 'text' : 'texts'} each
                  {#if queued.length > 1 && seg.segments}· <span class="num">{totalSegments}</span> total · <strong>{costLabel}</strong>{/if}
                  {#if seg.encoding === 'UCS-2'}· a curly quote or dash makes it 70 characters to a text, not 160{/if}
                </span>
              </div>
            </div>

            {#if body.trim() && previewRecipient}
              <div class="cc-preview">
                <div class="cc-preview-head">
                  <span class="micro">Preview — {previewRecipient.name || formatPhone(previewRecipient.phone)}</span>
                  {#if previewList.length > 1}
                    <div class="rv-nav">
                      <button type="button" onclick={() => stepPreview(-1)} aria-label="Previous recipient"><Icon name="chevron-up" size={11} /></button>
                      <span class="rv-nav-n num">{pIdx + 1}/{previewList.length}</span>
                      <button type="button" onclick={() => stepPreview(1)} aria-label="Next recipient"><Icon name="chevron-down" size={11} /></button>
                    </div>
                  {/if}
                </div>
                <p class="cc-preview-bubble">{previewBody}</p>
              </div>
            {/if}

            <!-- The name only labels the row in History, and it fills itself
                 (the ready-made message's title, else the audience) — so it
                 sits after the message, not first in line as a blank to fill. -->
            <label class="cc-field">
              <span class="micro">Name <span class="cc-opt">· for your history</span></span>
              <input class="cc-input" type="text" bind:value={name} placeholder={audienceLabel(audienceKey) + ' campaign'} />
            </label>
          </div>

          <!-- ── Right: audience ── -->
          <div class="cc-col">
            <div class="cc-field">
              <span class="micro">Audience</span>

              <!-- SEGMENTS FIRST. A new service line sold to an old book is not
                   one of the nine canned questions — it is "commercial, still
                   active, not texted this month". These are real segment keys,
                   so picking one and then changing a condition is the same
                   object; there is no separate "preset mode". -->
              <!-- AUDIENCES BY THE QUESTION THEY ANSWER. Thirteen chips sat in
                   one cloud — presets, canned lists and zeros ("Done today 0",
                   "Houses gone quiet 0") — in no order a person would look for
                   them. Same keys, same counts, now grouped by what you're
                   reaching for; an empty audience hides unless it's the one
                   picked. -->
              <div class="aud-groups">
                {#each AUD_GROUPS as g (g.label)}
                  {@const shown = g.keys.filter((k) => (audienceCounts[k] ?? 0) > 0 || audienceKey === k)}
                  {#if shown.length}
                    <div class="aud-group">
                      <span class="aud-gl">{g.label}</span>
                      <div class="aud-pills">
                        {#each shown as k (k)}
                          <button class="aud-pill" class:seg={k.startsWith('seg:')} class:active={audienceKey === k} onclick={() => audienceKey = k} type="button" title={audWhy(k)}>
                            {audName(k)}
                            <span class="aud-count num">{audienceCounts[k] ?? 0}</span>
                          </button>
                        {/each}
                      </div>
                    </div>
                  {/if}
                {/each}
                <div class="aud-group">
                  <span class="aud-gl">Your own</span>
                  <div class="aud-pills">
                    <button class="aud-pill build" class:active={segActive && !SEGMENT_PRESETS.some(p => p.key === audienceKey)}
                            onclick={() => { segOpen = !segOpen; if (segOpen && !segActive) setSeg('book', segFilter.book); }}
                            type="button" aria-expanded={segOpen}>
                      <Icon name="clients" size={10} /> Narrow it down
                    </button>
                    <button class="aud-pill" class:active={audienceKey === 'custom'} onclick={() => audienceKey = 'custom'} type="button">
                      Hand-picked
                      {#if audienceKey === 'custom'}<span class="aud-count num">{selectedIds.size}</span>{/if}
                    </button>
                    {#each tagAudiences as ta (ta.key)}
                      <button class="aud-pill tag" class:active={audienceKey === ta.key} onclick={() => audienceKey = ta.key} type="button">
                        <Icon name="flag" size={10} /> {ta.tag}
                        <span class="aud-count num">{ta.n}</span>
                      </button>
                    {/each}
                  </div>
                </div>
              </div>

              <!-- THE CONDITION RACK — the vocabulary the data actually
                   supports, and nothing else. Every row here reads a field
                   that is populated on the real book; no row invents one. -->
              {#if segOpen}
                <div class="rack">
                  <div class="rack-row">
                    <span class="rack-k">Book</span>
                    <div class="rack-opts">
                      {#each BOOK_OPTIONS as [v, l] (v)}
                        <button class="rack-o" class:on={segFilter.book === v} type="button" onclick={() => setSeg('book', v)}>
                          {l}<span class="rack-n num">{rackN('book', v) ?? ''}</span>
                        </button>
                      {/each}
                    </div>
                  </div>
                  <div class="rack-row">
                    <span class="rack-k">Property</span>
                    <div class="rack-opts">
                      {#each PROP_OPTIONS as [v, l] (v)}
                        <button class="rack-o" class:on={segFilter.prop === v} type="button" onclick={() => setSeg('prop', v)}>
                          {l}<span class="rack-n num">{rackN('prop', v) ?? ''}</span>
                        </button>
                      {/each}
                    </div>
                  </div>
                  <!-- THE HONEST FOOTNOTE, and its denominator is the same book
                       the chips above reach. Measured on the live 181-client +
                       27-lead book (2026-08-20): 28 of 208 records say what kind
                       of property they are, 4 of them commercial — one client
                       typed 'commercial', one with a business name on file, and
                       two commercial-service leads. The other 171 are called
                       residential only because nothing on them says otherwise,
                       and 9 say nothing at all.
                       Without this line "Commercial · 4" reads as "I have four
                       commercial customers" when what it means is "four records
                       say so", and Sam concludes he has no lots to plow when
                       what he has is an unfilled field. -->
                  <p class="rack-note">
                    <span class="num">{census.marked}</span> of <span class="num">{census.total}</span> records
                    say what kind of property they are. The other <span class="num">{census.inferred + census.unknown}</span>
                    {#if census.inferred}are counted residential because nothing on them says commercial{/if}{#if census.inferred && census.unknown}{', and '}{/if}{#if census.unknown}<span class="num">{census.unknown}</span> say nothing at all{/if}.
                    Ask them once and the book knows forever.
                  </p>
                  <div class="rack-row">
                    <span class="rack-k">Service</span>
                    <div class="rack-opts">
                      {#each RHYTHM_OPTIONS as [v, l] (v)}
                        <button class="rack-o" class:on={segFilter.rhythm === v} type="button" onclick={() => setSeg('rhythm', v)}>
                          {l}<span class="rack-n num">{rackN('rhythm', v) ?? ''}</span>
                        </button>
                      {/each}
                    </div>
                  </div>
                  <div class="rack-row">
                    <span class="rack-k">Last job</span>
                    <div class="rack-opts">
                      {#each SEEN_OPTIONS as o (o.v)}
                        <button class="rack-o" class:on={segFilter.seen === o.v} type="button" onclick={() => setSeg('seen', o.v)}>
                          {o.label}<span class="rack-n num">{rackN('seen', o.v) ?? ''}</span>
                        </button>
                      {/each}
                    </div>
                  </div>
                  <div class="rack-row">
                    <span class="rack-k">Money</span>
                    <div class="rack-opts">
                      {#each MONEY_OPTIONS as [v, l] (v)}
                        <button class="rack-o" class:on={segFilter.money === v} type="button" onclick={() => setSeg('money', v)}>
                          {l}<span class="rack-n num">{rackN('money', v) ?? ''}</span>
                        </button>
                      {/each}
                    </div>
                  </div>
                  <div class="rack-row">
                    <span class="rack-k">Area</span>
                    <div class="rack-opts rack-area">
                      <input class="cc-input rack-input" type="search" value={segFilter.area}
                             oninput={(e) => setSeg('area', e.currentTarget.value)}
                             autocomplete="off" autocorrect="off" autocapitalize="none"
                             spellcheck="false" enterkeyhint="search"
                             placeholder="Street or town in the address…" />
                      {#if segFilter.area}
                        <button class="rack-o" type="button" onclick={() => setSeg('area', '')}>Clear</button>
                      {/if}
                    </div>
                  </div>
                  {#if areaSuggestions.length}
                    <div class="rack-row">
                      <span class="rack-k"></span>
                      <!-- The words the addresses in THIS book actually contain,
                           found by frequency — but the number beside each one is
                           the head count of pressing it here, not how often the
                           word appears. Street names sit beside town names on
                           purpose: "everyone on Yellow Birch" is a real plow
                           cluster, and a snow route is geography first. -->
                      <div class="rack-opts">
                        {#each areaSuggestions as a (a.token)}
                          <button class="rack-o r-pill" class:on={segFilter.area.toLowerCase() === a.token} type="button" onclick={() => setSeg('area', a.token)}>
                            {a.token}<span class="rack-n num">{rackN('area', a.token) ?? a.n}</span>
                          </button>
                        {/each}
                      </div>
                    </div>
                  {/if}
                  {#if hasTags}
                    <div class="rack-row">
                      <span class="rack-k">Tag</span>
                      <div class="rack-opts">
                        <button class="rack-o" class:on={!segFilter.tag} type="button" onclick={() => setSeg('tag', '')}>Any</button>
                        {#each tagAudiences as ta (ta.key)}
                          <button class="rack-o r-pill" class:on={segFilter.tag === ta.tag} type="button" onclick={() => setSeg('tag', ta.tag)}>
                            {ta.tag}<span class="rack-n num">{rackN('tag', ta.tag) ?? ta.n}</span>
                          </button>
                        {/each}
                      </div>
                    </div>
                  {/if}
                  <div class="rack-row">
                    <span class="rack-k">Don't repeat</span>
                    <div class="rack-opts">
                      {#each COOLDOWNS as c (c.v)}
                        <button class="rack-o" class:on={Number(segFilter.cool) === c.v} type="button" onclick={() => setSeg('cool', c.v)}>
                          {c.label}<span class="rack-n num">{rackN('cool', c.v) ?? ''}</span>
                        </button>
                      {/each}
                    </div>
                  </div>
                  <p class="rack-sum">
                    <span class="num">{recipients.length}</span> {recipients.length === 1 ? 'person' : 'people'} — {audienceLabel(segmentKey(segFilter))}
                  </p>
                </div>
              {/if}


              <!-- THE LEDGER. The opt-out rail, stated whether or not it fired
                   today — it is the reason this feature is legal to use, so it
                   does not get to be a conditional line that vanishes on a
                   clean run — plus every other reason somebody in this audience
                   will not get the text, each one NAMED on demand. -->
              <div class="optout-rail">
                <p class="optout-line">
                  <span class="rv-dot" data-tone={audienceResult.optedOut > 0 ? 'amber' : 'green'} aria-hidden="true"></span>
                  {#if audienceResult.optedOut > 0}
                    <span><span class="num">{audienceResult.optedOut}</span> opted-out {audienceResult.optedOut === 1 ? 'person' : 'people'} already excluded from this audience.</span>
                  {:else}
                    <span>Nobody in this audience has opted out.</span>
                  {/if}
                  {#if optedOutPeople.length}
                    <button class="optout-toggle" type="button" onclick={() => optOutOpen = !optOutOpen} aria-expanded={optOutOpen}>
                      <span class="num">{optedOutPeople.length}</span> on file{optOutOpen ? ' — hide' : ' — who?'}
                    </button>
                  {/if}
                </p>
                {#each ledger as row (row.key)}
                  {#if row.key !== 'optedOut'}
                    <p class="optout-line">
                      <span class="rv-dot" data-tone={row.tone || null} aria-hidden="true"></span>
                      <span><span class="num">{row.who.length}</span> · {row.why}.</span>
                      <button class="optout-toggle" type="button" onclick={() => ledgerOpen = ledgerOpen === row.key ? null : row.key} aria-expanded={ledgerOpen === row.key}>
                        {ledgerOpen === row.key ? 'hide' : 'who?'}
                      </button>
                    </p>
                    {#if ledgerOpen === row.key}
                      <ul class="optout-list">
                        {#each row.who as p, i (uidOf(p) + ':' + i)}
                          <li>
                            <span class="oo-name">{p.name || '—'}{#if p.dupeOf}<span class="oo-note"> same number as {p.dupeOf}</span>{/if}</span>
                            <span class="oo-phone num">{formatPhone(p.phone)}</span>
                          </li>
                        {/each}
                      </ul>
                    {/if}
                  {/if}
                {/each}
                {#if optOutOpen}
                  <ul class="optout-list">
                    {#each optedOutPeople as p (p.k)}
                      <li><span class="oo-name">{p.name}</span><span class="oo-phone num">{formatPhone(p.phone)}</span></li>
                    {/each}
                  </ul>
                {/if}
              </div>
            </div>

            <div class="cc-field cc-recips">
              <div class="cc-field-row">
                <span class="micro">Recipients — <span class="num">{selectedIds.size}</span> of <span class="num">{recipients.length}</span>{#if plan.excluded > 0}, <span class="num">{queued.length}</span> will be texted{/if}</span>
                <div class="rec-tools">
                  <button class="cc-mini" type="button" onclick={selectAllVisible}>All</button>
                  <button class="cc-mini" type="button" onclick={selectNone}>None</button>
                </div>
              </div>
              <input class="cc-input" type="search" bind:value={recSearch}
                     autocomplete="off" autocorrect="off" autocapitalize="none"
                     spellcheck="false" enterkeyhint="search"
                     placeholder="Search name, phone, address…" />
              <div class="rec-list">
                {#each visibleRecipients as r (uidOf(r))}
                  {@const drop = droppedById.get(uidOf(r))}
                  <label class="rec-row" class:dropped={!!drop}>
                    <input type="checkbox" checked={selectedIds.has(uidOf(r))} onchange={() => toggle(uidOf(r))} />
                    <span class="rec-name">{r.name || '—'}</span>
                    <span class="rec-hint">{drop ? drop : r.hint}</span>
                    <span class="rec-phone num">{formatPhone(r.phone)}</span>
                  </label>
                {/each}
                {#if visibleRecipients.length === 0}
                  <p class="rec-empty">No one matches this audience{recSearch ? ' + search' : ''} right now.</p>
                {/if}
              </div>
            </div>
          </div>
        </div>
      {:else if tab === 'winback'}
        <!-- ── Win-back: who has texts turned off, and the channels that
             still reach them. A text cannot; see WinBackPanel's header. ── -->
        <WinBackPanel />
      {:else if tab === 'history'}
        <!-- ── History ── -->
        <div class="hist">
          {#if history.length === 0}
            <div class="hist-empty">
              <Icon name="send" size={20} />
              <p>No campaigns yet. Write one — each is kept here with who got it and who answered.</p>
            </div>
          {/if}
          {#each history as c (c.id)}
            {@const cf = campaignRowFacts(c)}
            {@const partial = cf.status === 'sending'}
            <div class="hist-row" class:draft={cf.status === 'draft'} class:partial>
              <button class="hist-main" type="button" onclick={() => openRecord(c)} title="Open the campaign — who got it, replies, bookings">
                <div class="hist-top">
                  <span class="hist-name">{cf.name}</span>
                  <!-- A run that never finished is NOT a send. It used to fall
                       into the same green badge as a completed blast, so an
                       interrupted campaign read as done from the list. -->
                  {#if cf.status === 'draft'}
                    <span class="hist-badge draft-badge">Draft</span>
                  {:else if partial}
                    <span class="hist-badge part-badge">
                      Interrupted · {cf.attempted} of {cf.total} attempted
                    </span>
                  {:else if cf.status === 'partial'}
                    <span class="hist-badge part-badge">{cf.sent} sent · {cf.failed} failed</span>
                  {:else}
                    <span class="hist-badge sent-badge">{cf.sent} sent</span>
                  {/if}
                </div>
                <span class="hist-meta">{cf.audienceLabel} · {cf.when}{cf.by ? ' · by ' + cf.by : ''}</span>
                <span class="hist-body">{cf.body}</span>
                {#if c.results?.failures?.length}
                  <span class="hist-fails">Failed: {c.results.failures.map(f => f.name || f.phone).join(', ')}</span>
                {/if}
              </button>
              <div class="hist-actions">
                {#if confirmDeleteId === c.id}
                  <ConfirmInline
                    open={true}
                    label="Delete this record?"
                    confirmLabel="Delete"
                    onconfirm={() => removeCampaign(c.id)}
                    oncancel={() => confirmDeleteId = null}
                  />
                {:else if cf.status === 'draft'}
                  <Button variant="ghost" size="sm" onclick={() => loadCampaign(c, true)} disabled={foreignSend}
                          title={foreignSend ? foreignLine : undefined}>
                    {#snippet children()}Open &amp; send{/snippet}
                  </Button>
                  <button class="hist-del" type="button" title="Delete record" aria-label="Delete record" onclick={() => confirmDeleteId = c.id}>
                    <Icon name="trash" size={12} />
                  </button>
                {:else if partial}
                  <!-- AN INTERRUPTED RUN IS NOT A THING YOU REUSE. Loading it
                       back into the composer rebuilds the WHOLE audience —
                       including everyone who already got the text — and the
                       only screen that knows who still needs it is the drill.
                       So the action here is to go read the arithmetic, not to
                       reload a list of 229 people behind a Send button. -->
                  <Button variant="secondary" size="sm" onclick={() => openRecord(c)}>
                    {#snippet children()}See what's left{/snippet}
                  </Button>
                  <button class="hist-del" type="button" title="Delete record" aria-label="Delete record" onclick={() => confirmDeleteId = c.id}>
                    <Icon name="trash" size={12} />
                  </button>
                {:else if confirmCopyId === c.id}
                  <!-- THE COUNT IS THE QUESTION. This control rebuilds the
                       whole audience for a new send — on an already-sent
                       campaign that means every one of these people gets the
                       message a second time. "Are you sure?" is not a
                       confirmation for that; a head count is. Taken from the
                       record's own send count, so it is what actually went out
                       rather than a re-measured audience. -->
                  <ConfirmInline
                    open={true}
                    label={`Start a new campaign to all ${c.results?.sent ?? c.results?.total ?? 0} of these people again?`}
                    confirmLabel="Load it"
                    onconfirm={() => { confirmCopyId = null; loadCampaign(c, false); }}
                    oncancel={() => confirmCopyId = null}
                  />
                {:else}
                  <!-- "Reuse" read like repair. It does not repair anything:
                       it rebuilds the full audience for a NEW blast, which on
                       an already-sent campaign means texting all of them
                       again. Named for what it does, so nobody reaches for it
                       looking to finish a run — and it asks, with the number
                       in the question, because the day this mattered two
                       people were hunting for anything that looked like a way
                       to finish a stalled blast. -->
                  <Button variant="ghost" size="sm" onclick={() => confirmCopyId = c.id}
                          title="Rebuilds the whole audience for a NEW send — everyone this went to would be texted again. To finish a run that stopped, open the campaign instead.">
                    {#snippet children()}Text this list again…{/snippet}
                  </Button>
                  <button class="hist-del" type="button" title="Delete record" aria-label="Delete record" onclick={() => confirmDeleteId = c.id}>
                    <Icon name="trash" size={12} />
                  </button>
                {/if}
              </div>
            </div>
          {/each}
          {#if history.length > 0}
            <!-- The array is hard-capped at write time. Without saying so, the
                 41st blast silently deletes the oldest record and History
                 just looks like it forgot. -->
            <p class="hist-cap">
              History keeps the last {MAX_CAMPAIGNS} campaigns{history.length >= MAX_CAMPAIGNS ? ' — it is full, so the oldest record rolls off each time you send' : ` · ${history.length} stored`}.
            </p>
          {/if}
        </div>
      {:else}
        <!-- ── How it works — the operator's guide ── -->
        <div class="guide">
          <section class="g-block">
            <h4 class="g-h">What this is</h4>
            <p class="g-p">One message, written once and sent to each person by name from your business number, one at a time — each customer gets a normal text from you. Replies come back to Comms like any other conversation.</p>
          </section>

          <section class="g-block">
            <h4 class="g-h">Sending one</h4>
            <ol class="g-steps">
              <li><strong>Pick a template</strong> — the seasonal cards (fall, gutters, bins, lights, lawns…) or write your own. <span class="g-code">{'{first}'}</span> becomes their first name, <span class="g-code">{'{name}'}</span> their full name.</li>
              <li><strong>Pick who</strong> — audiences count themselves live (tomorrow's jobs, unpaid, quiet 90 days, <strong>quoted leads</strong> who never answered…). For a new service line, <strong>Narrow it down</strong> combines conditions: commercial or residential, regulars or one-time, served this year or gone quiet, a street or a town, owing or paid up — and "don't repeat" leaves out anyone a campaign already texted this month. "Hand-picked" starts empty so you can build one street or one crew's route.</li>
              <li><strong>The count is the head count</strong> — the number on a chip is exactly how many people get the text. Anyone opted out, sharing a number with someone already on the list, carrying an unusable number, or removed by hand is dropped from it and listed by name underneath, so you can always see who is missing and why.</li>
              <li><strong>Review, then send</strong> — the Review screen shows the exact head count, the exact message a named customer will receive, everyone who got dropped and why, and what it costs. Send from there; a progress bar runs and you can close the window, it keeps going.</li>
            </ol>
          </section>

          <section class="g-block">
            <h4 class="g-h">Replies, then bookings</h4>
            <p class="g-p">After sending, the <strong>campaign</strong> opens automatically (also from any History row). It shows every recipient with a live state — <em>Replied · Booked · Quiet · Failed</em> — and a <strong>Book</strong> button on each row: two taps drops a job on the calendar. The big number there is what it has booked since it went out, so you know what each campaign made you.</p>
          </section>

          <section class="g-block">
            <h4 class="g-h">What it costs</h4>
            <p class="g-p">Up to 160 plain characters is one text per person, at about <strong>${SEGMENT_COST_CAD.toFixed(3)}</strong> all in — the carrier fees included, roughly <strong>double</strong> the advertised rate. The counters show real dollars, not the sticker. An emoji, a curly quote or an em dash cuts a text to 70 characters and can triple the bill — the warning names the character and offers to swap it.</p>
          </section>

          <section class="g-block">
            <h4 class="g-h">The rules in Canada</h4>
            <p class="g-p">Marketing texts to existing customers are fine — keep the "Reply STOP to opt out" line in (the seasonal templates already have it, and Review warns you when it's missing). Anyone who texts STOP is marked and left out of every future campaign. You can see and flip anyone's status on their card in Comms (green "OK to text" / red "Opted out").</p>
          </section>

          <section class="g-block">
            <h4 class="g-h">Nothing sends itself</h4>
            <p class="g-p">Nothing goes out on its own, on purpose. Drafts and scheduled texts are reminders — a person always presses Send.</p>
          </section>

          <section class="g-block">
            <h4 class="g-h"><span class="g-n">📅</span>The playbook</h4>
            <ul class="g-cal">
              <li><span class="g-when">Before a season</span> Last year's customers first — they rebook fastest, and early spots go to them</li>
              <li><span class="g-when">Fall</span> Fall work and holiday lights — book them before the first snow</li>
              <li><span class="g-when">Winter</span> Snow contracts before the first storm, not after it</li>
              <li><span class="g-when">Spring</span> First visits of the year — past customers get priority</li>
              <li><span class="g-when">Anytime</span> Win back customers quiet 90 days+ · ask for a review after a good job</li>
              <li><span class="g-when">Weekly</span> "Quote follow-up" to Quoted leads — the fastest money in the app: they already asked for a price</li>
            </ul>
          </section>
        </div>
      {/if}
    </div>
  {/snippet}

  {#snippet footer()}
    {#if stage === 'review'}
      <span class="foot-note">
        {#if foreignSend}
          <!-- The reason travels WITH the dark button. A person who can see
               why it is dark waits; a person looking at a dead control with
               no explanation finds another device. -->
          <span class="foot-blocked">{foreignLine} Sending is held here.</span>
        {:else if blockers.length}
          <span class="foot-blocked">Fix the flagged problem before this can send.</span>
        {:else if armed}
          <!-- THE POINT OF NO RETURN, said plainly. A text cannot be unsent. -->
          <span class="arm-box">
            <strong class="arm-head">This texts {queued.length} {queued.length === 1 ? 'person' : 'people'} right now. It cannot be undone.</strong>
            {#if sendTimeWarning}
              <span class="arm-when"><Icon name="clock" size={12} /> {sendTimeWarning}</span>
            {/if}
            <!-- A PARTIAL RUN IS ALREADY ON THESE PHONES. The gate now closes
                 after every attempt, so getting back here after a halt takes a
                 fresh decision — and this is the sentence that decision needs,
                 said at the point of the tap rather than in a panel further up
                 the page. -->
            {#if haltNotice}
              <span class="arm-when">
                <Icon name="flag" size={12} />
                The last run stopped part-way. This sends to all {queued.length} again — the
                {haltNotice.sent} who already got it included. Only the campaign drill can text
                just the ones who missed it.
              </span>
            {/if}
            {#if bigSend}
              <label class="arm-row">
                <span class="arm-lbl">Type <b>{queued.length}</b> to confirm</span>
                <input class="arm-input" type="text" inputmode="numeric" autocomplete="off"
                       data-armok={armText.trim() ? String(armSatisfied) : null}
                       aria-invalid={armText.trim() && !armSatisfied ? 'true' : null}
                       bind:value={armText} placeholder={String(queued.length)} aria-label="Type the recipient count to confirm" />
              </label>
            {/if}
          </span>
        {:else}
          <span class="foot-sum">
            <strong>{queued.length} {queued.length === 1 ? 'person' : 'people'}</strong> · {totalSegments} segment{totalSegments === 1 ? '' : 's'} · {costLabel} · {etaLabel}
          </span>
        {/if}
      </span>
      {#if !armed}
        <!-- Went dark mid-run with no title and no adjacent text: on the one
             screen where the operator most wants OUT, the escape looked
             broken. It is genuinely held while a blast is in flight — that is
             the rail — so it says so. -->
        <Button variant="ghost" size="md" onclick={() => stage = 'compose'} disabled={sending || campaignRun.active}
                title={runHoldWhy || sending ? 'Sending — hold on.' : 'Go back and change the message or the list'}>
          {#snippet icon()}<Icon name="arrow-left" size={13} />{/snippet}
          {#snippet children()}Back to editing{/snippet}
        </Button>
        <!-- ARMS, does not send. It also STAMPS what is being armed, so the
             gate is tied to this exact list and this exact body rather than to
             a head count. See the ARM GATE block in <script>. -->
        <Button variant="primary" size="md" disabled={!canSend} loading={sending || campaignRun.active}
                onclick={armGate}
                title={sendBlockedWhy || undefined}>
          {#snippet icon()}<Icon name="send" size={13} />{/snippet}
          {#snippet children()}{foreignSend ? 'Held — someone else is sending' : `Send to ${queued.length}…`}{/snippet}
        </Button>
      {:else}
        <Button variant="ghost" size="md" onclick={disarm} disabled={sending || campaignRun.active}
                title={runHoldWhy || sending ? 'Already sending — this can no longer be cancelled here.' : 'Disarm the gate and go back'}>
          {#snippet icon()}<Icon name="close" size={13} />{/snippet}
          {#snippet children()}Cancel{/snippet}
        </Button>
        <Button variant="danger" size="md" disabled={!canSend || !armSatisfied}
                loading={sending || campaignRun.active} onclick={fire}
                title={armSatisfied ? undefined : `Type ${queued.length} to confirm`}>
          {#snippet icon()}<Icon name="send" size={13} />{/snippet}
          {#snippet children()}{sending || campaignRun.active ? 'Sending…' : `Yes — text ${queued.length} ${queued.length === 1 ? 'person' : 'people'}`}{/snippet}
        </Button>
      {/if}
    {:else if tab === 'compose'}
      <span class="foot-note">
        {#if foreignSend}
          <!-- The compose tab darkened Review with no explanation anywhere
               near it. The banner at the top of the modal says who and when,
               but on a phone the footer is what is under your thumb and the
               banner is three scrolls up — so the reason is stated in both
               places. A dead control with no reason is what makes a person
               reach for a second device. -->
          <span class="foot-blocked">{foreignLine} Sending is held here.</span>
        {:else if canReview}
          <span class="foot-sum">
            Sending to <strong>{queued.length} {queued.length === 1 ? 'person' : 'people'}</strong>
            {#if plan.excluded > 0}<span class="foot-dim">{' · '}{plan.excluded} excluded</span>{/if}
            · {totalSegments} segment{totalSegments === 1 ? '' : 's'} · {costLabel}
          </span>
        {:else if reviewBlockedWhy}
          <!-- Was the generic "Sends go out one at a time…" line, printed
               identically for four different reasons the button could be
               dark. It reads as ambient copy, which means it reads as no
               answer at all. -->
          <span class="foot-blocked">{reviewBlockedWhy}</span>
        {:else}
          Sends go out one at a time from the business line. Replies land in the Comms inbox.
        {/if}
      </span>
      <Button variant="ghost" size="md" onclick={saveAsDraft} disabled={campaignRun.active}
              title={runHoldWhy || 'Save this as a draft to fire later'}>
        {#snippet children()}Save draft{/snippet}
      </Button>
      <Button variant="primary" size="md" disabled={!canReview} onclick={openReview}
              title={reviewBlockedWhy || 'Read the message and the list before anything sends'}>
        {#snippet icon()}<Icon name="eye" size={13} />{/snippet}
        {#snippet children()}{#if foreignSend}Held — someone else is sending{:else}Review {chosen.length} {chosen.length === 1 ? 'recipient' : 'recipients'}{/if}{/snippet}
      </Button>
    {:else if tab === 'guide'}
      <span class="foot-note">Campaigns live here, in the + button, and in {MOD_KEY}K.</span>
      <Button variant="ghost" size="md" onclick={() => open = false}>{#snippet children()}Close{/snippet}</Button>
      <Button variant="primary" size="md" onclick={() => tab = 'compose'}>
        {#snippet icon()}<Icon name="send" size={13} />{/snippet}
        {#snippet children()}Start composing{/snippet}
      </Button>
    {:else}
      <Button variant="ghost" size="md" onclick={() => open = false}>{#snippet children()}Close{/snippet}</Button>
    {/if}
  {/snippet}
</Modal>

<style>
  .cc { display: flex; flex-direction: column; gap: var(--s-4); }

  /* ── Arm gate ── */
  .arm-box { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  .arm-head { color: var(--negative); font-size: var(--t-sm); font-weight: 800; line-height: 1.35; }
  .arm-when {
    display: inline-flex; align-items: flex-start; gap: 6px;
    font-size: var(--t-xs); font-weight: 600; line-height: 1.45;
    color: var(--amber);
  }
  .arm-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .arm-lbl { font-size: var(--t-xs); color: var(--ink-2); font-weight: 700; }
  .arm-lbl b { color: var(--ink-0); font-variant-numeric: tabular-nums; }
  .arm-input {
    appearance: none;
    width: 88px; min-height: 44px;
    padding: 0 12px;
    font: inherit; font-size: var(--t-md); font-weight: 800;
    font-variant-numeric: tabular-nums;
    text-align: center;
    color: var(--ink-0);
    background: rgba(255,255,255,0.04);
    border: 1px solid rgba(248,113,113,0.45);
    border-radius: var(--r-sm);
    outline: none;
  }
  .arm-input:focus-visible { border-color: var(--negative); box-shadow: 0 0 0 3px rgba(248,113,113,0.18); }
  /* THE BOX HAD NO WRONG STATE. Type 180 when the gate wants 181 and this
     field kept its neutral border while the send button silently stayed dark
     — two controls disagreeing, neither of them saying so. `data-armok` is
     set from armSatisfied, so a mismatched number now reads as a mismatch
     right where it was typed instead of only as a dead button below it. */
  .arm-input[data-armok="false"] { border-color: rgba(248,113,113,0.75); color: var(--negative); }
  .arm-input[data-armok="true"]  { border-color: var(--green); }

  /* One line of tabs that scrolls, never wraps: squeezed into four 88px
     boxes, "Win-back" broke over two lines and "How it works" over three, so
     the composer opened on a row of ragged buttons. */
  .cc-tabs {
    display: flex; gap: 6px;
    overflow-x: auto; scrollbar-width: none;
    -webkit-overflow-scrolling: touch; overscroll-behavior-x: contain;
  }
  .cc-tabs::-webkit-scrollbar { display: none; }
  .cc-tab {
    appearance: none;
    background: rgba(255,255,255,0.04);
    border: 1px solid var(--line);
    color: var(--ink-2);
    padding: 6px 14px;
    border-radius: var(--r-md);
    font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer;
    display: inline-flex; align-items: center; gap: 6px;
    white-space: nowrap; flex: none;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .cc-tab:hover { color: var(--ink-0); background: rgba(255,255,255,0.08); }
  .cc-tab.on { color: var(--ink-0); background: var(--accent-fill); border-color: var(--accent-edge); }
  .cc-tab-n { font-size: var(--t-xs); background: transparent; padding: 1px 0; border-radius: 0; font-weight: 600; color: var(--ink-3); }

  /* Progress — flat accent fill, no gradient */
  .cc-progress {
    border: 1px solid var(--accent-edge);
    background: var(--accent-fill);
    border-radius: var(--r-md);
    padding: var(--s-3);
    display: flex; flex-direction: column; gap: 6px;
  }
  .cc-progress-head { display: flex; justify-content: space-between; align-items: baseline; gap: var(--s-2); }
  .cc-progress-name { font-size: var(--t-sm); font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cc-progress-count { font-size: var(--t-xs); color: var(--ink-2); white-space: nowrap; }
  .cc-progress-left { margin: 0; font-size: var(--t-xs); color: var(--ink-2); overflow-wrap: anywhere; }
  .cc-progress-left .num { font-size: var(--t-sm); font-weight: 650; color: var(--ink-0); }
  .cc-progress-cur { font-size: var(--t-xs); color: var(--ink-3); }

  /* ── Held: somebody else is on the line ──
     Deliberately NOT the cobalt treatment .cc-progress wears. Cobalt is this
     view's one accent and it means "your run, moving". This panel means "not
     yours, do not press" — so it sits on the fill ladder with a hairline and
     carries its tone as a single dot, per the design law. Nothing pulses:
     a blinking bar on the screen of somebody who has been told to wait is an
     invitation to keep looking for the button. */
  .cc-held {
    border: 1px solid var(--line);
    background: var(--bg-2);
    border-radius: var(--r-md);
    padding: var(--s-3);
    display: flex; flex-direction: column; gap: 6px;
  }
  .cc-held-head { display: flex; align-items: flex-start; gap: 8px; }
  .cc-held-dot {
    flex: none;
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--warning);
    margin-top: 6px;
  }
  .cc-held-who { font-size: var(--t-sm); font-weight: 600; min-width: 0; }
  .cc-held-sub { margin: 0 0 0 14px; font-size: var(--t-xs); color: var(--ink-2); line-height: 1.5; }

  .cc-nolock {
    margin: 0;
    display: flex; align-items: flex-start; gap: 8px;
    border: 1px solid var(--line);
    background: var(--bg-1);
    border-radius: var(--r-md);
    padding: 10px var(--s-3);
    font-size: var(--t-xs); color: var(--ink-2); line-height: 1.5;
  }

  .cc-grid { display: grid; grid-template-columns: 1.15fr 1fr; gap: var(--s-5); align-items: start; }
  @media (max-width: 860px) { .cc-grid { grid-template-columns: 1fr; } }
  .cc-col { display: flex; flex-direction: column; gap: var(--s-4); min-width: 0; }

  .cc-field { display: flex; flex-direction: column; gap: 6px; position: relative; }
  .cc-opt { font-weight: 400; color: var(--ink-4); }
  .cc-field-row { display: flex; justify-content: space-between; align-items: center; gap: var(--s-2); }
  .micro { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); letter-spacing: 0; }

  .cc-input {
    width: 100%;
    background: rgba(255,255,255,0.03);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit; font-size: var(--t-sm);
    padding: 9px 12px;
    transition: border-color var(--d-fast) var(--ease-out), box-shadow var(--d-fast) var(--ease-out);
  }
  /* `outline: none` on :focus used to kill the house ring here — same
     specificity as app.css's `input:focus-visible`, later in the cascade, so
     it won. What was left was an --accent-fill glow, a 12%-alpha tint, on the
     campaign NAME and the recipient SEARCH: materially fainter than every
     other focused field in the app, and painted on a mouse click too, so
     arriving by keyboard looked no different from arriving by pointer. The
     glow stays for the pointer; the keyboard gets the real ring back. */
  .cc-input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-fill); }
  .cc-input:focus:not(:focus-visible) { outline: none; }
  .cc-input:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -1px; }

  /* Template library */
  /* Template library — a hairline list, two columns where there is room.
     The name and its season share a line; the opening words sit under it. */
  .tpl-toggle {
    appearance: none; background: transparent; border: none; padding: 0;
    font: inherit; color: var(--ink-3); cursor: pointer;
    display: inline-flex; align-items: center; gap: 6px; align-self: flex-start;
  }
  .tpl-toggle-n { font-size: var(--t-xs); color: var(--ink-3); }
  @media (hover: hover) { .tpl-toggle:hover, .tpl-toggle:hover .micro { color: var(--ink-1); } }
  .tpl-more { appearance: none; background: none; border: 0; padding: 6px 2px; margin-top: 6px; min-height: 32px; font: inherit; font-size: var(--t-xs, 12px); color: var(--ink-3); text-decoration: underline; cursor: pointer; }
  .tpl-more:hover { color: var(--ink-1); }
  .tpl-grid {
    display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
    column-gap: var(--s-5);
    border-top: 1px solid var(--line);
  }
  @media (max-width: 560px) { .tpl-grid { grid-template-columns: minmax(0, 1fr); } }
  .tpl-card {
    appearance: none;
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--line);
    border-radius: 0;
    color: inherit;
    text-align: left;
    cursor: pointer;
    padding: 9px 2px;
    display: flex; flex-direction: column; gap: 2px;
    min-width: 0;
    transition: background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) { .tpl-card:hover { background: var(--fill-hover); } }
  .tpl-card:active { transition-duration: 0s; background: var(--fill-hover); }
  .tpl-top { display: flex; align-items: baseline; justify-content: space-between; gap: var(--s-3); min-width: 0; }
  .tpl-label { font-size: var(--t-sm); font-weight: 600; color: var(--ink-1); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tpl-season { font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; white-space: nowrap; flex: none; }
  .tpl-preview { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .cc-mini {
    appearance: none;
    background: rgba(255,255,255,0.04);
    border: 1px solid var(--line);
    color: var(--ink-2);
    padding: 3px 10px;
    border-radius: var(--r-sm);
    font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer;
    display: inline-flex; align-items: center; gap: 4px;
    white-space: nowrap; flex: none;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .cc-mini:hover { color: var(--ink-0); background: rgba(255,255,255,0.08); }

  .op-tpls {
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    background: var(--bg-2);
    box-shadow: var(--shadow-2);
    max-height: 200px; overflow-y: auto;
    display: flex; flex-direction: column; gap: 2px; padding: 4px;
  }
  .op-tpl {
    appearance: none; background: transparent; border: none; color: inherit;
    text-align: left; cursor: pointer; padding: 6px 8px; border-radius: var(--r-sm);
    display: flex; flex-direction: column; gap: 1px; font: inherit;
    transition: background var(--d-fast) var(--ease-out);
  }
  .op-tpl:hover { background: rgba(255,255,255,0.05); }
  .op-tpl-label { font-weight: 600; font-size: var(--t-xs); }
  .op-tpl-preview { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  /* The personalisation hint on the left, the count on the right; on a phone
     they stack. The hint rode the field label, which wrapped it to two lines
     and pushed "SMS templates" into a two-line button beside it. */
  .seg-row { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 4px var(--s-3); }
  .seg-hint { font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; }
  .seg-hint .g-code { font-size: var(--t-xs); color: var(--ink-2); }
  .seg-info { font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; text-align: right; }
  .seg-info.warn { color: var(--ink-2); }

  /* ── Opt-out rail — the reason this feature is legal to use, on screen
     whether or not it fired today. ── */
  .optout-rail {
    display: flex; flex-direction: column; gap: 6px;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
  }
  .optout-line {
    margin: 0;
    display: flex; align-items: flex-start; gap: 7px; flex-wrap: wrap;
    font-size: var(--t-label); font-weight: 500; line-height: 1.5; color: var(--ink-2);
  }
  .optout-toggle {
    appearance: none; background: transparent; border: none; padding: 0;
    font: inherit; font-size: var(--t-label); font-weight: 600; color: var(--cwc-cobalt-2);
    cursor: pointer; text-decoration: underline; text-underline-offset: 2px;
  }
  .optout-list {
    list-style: none; margin: 0; padding: 0;
    max-height: 150px; overflow-y: auto;
    display: flex; flex-direction: column;
  }
  .optout-list li {
    display: flex; align-items: baseline; justify-content: space-between; gap: var(--s-3);
    padding: 5px 2px;
    border-bottom: 1px solid var(--line);
    font-size: var(--t-label);
  }
  .optout-list li:last-child { border-bottom: none; }
  .oo-name { color: var(--ink-2); font-weight: 500; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .oo-phone { color: var(--ink-3); flex: none; }
  .oo-note { color: var(--ink-3); font-weight: 500; }

  /* ── The condition rack — hairline rows, no cards, no fills except the one
     cobalt state on a chosen option. A filter is a list of decisions, and a
     list of decisions reads as rows. ── */
  .rack {
    display: flex; flex-direction: column;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--bg-2);
    padding: 2px var(--s-3) var(--s-3);
  }
  .rack-row {
    display: grid; grid-template-columns: 84px 1fr;
    gap: var(--s-3); align-items: baseline;
    padding: 8px 0;
    border-bottom: 1px solid var(--line);
  }
  .rack-row:last-of-type { border-bottom: none; }
  .rack-k { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); }
  .rack-opts { display: flex; flex-wrap: wrap; gap: 5px; min-width: 0; }
  .rack-area { flex-wrap: nowrap; align-items: center; }
  .rack-input { flex: 1 1 auto; min-width: 0; padding: 5px 9px; font-size: var(--t-xs); }
  .rack-o {
    appearance: none;
    background: transparent;
    border: 1px solid var(--line);
    color: var(--ink-2);
    padding: 4px 10px;
    border-radius: var(--r-sm);
    font: inherit; font-size: var(--t-label); font-weight: 500; cursor: pointer;
    display: inline-flex; align-items: center; gap: 5px;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .rack-o:hover { color: var(--ink-0); border-color: var(--line-2); }
  .rack-o.on { color: var(--ink-0); background: var(--accent-fill); border-color: var(--accent-edge); font-weight: 600; }
  .rack-o.r-pill { border-radius: var(--r-sm); }
  .rack-o .num { color: var(--ink-3); }
  .rack-o.on .num { color: var(--ink-1); }
  /* The head count of pressing this option. One step down and muted so the
     label still leads — the number is evidence, not the title. An option with
     nothing to show collapses instead of leaving a gap behind its label. */
  .rack-n { font-size: var(--t-xs); color: var(--ink-3); }
  .rack-n:empty { display: none; }
  .rack-o.on .rack-n { color: var(--ink-1); }
  .rack-note {
    margin: 0; padding: 8px 0;
    font-size: var(--t-xs); line-height: 1.55; color: var(--ink-3);
    border-bottom: 1px solid var(--line);
  }
  .rack-note .num { color: var(--ink-1); font-weight: 600; }
  .rack-sum {
    margin: 0; padding-top: 10px;
    font-size: var(--t-xs); font-weight: 500; color: var(--ink-2);
    border-top: 1px solid var(--line-2);
  }
  .rack-sum .num { color: var(--ink-0); font-weight: 600; }

  .cc-preview {
    display: flex; flex-direction: column; gap: 6px;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
  }
  .cc-preview-head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); min-width: 0; }
  .cc-preview-bubble {
    margin: 0;
    font-size: var(--t-sm); line-height: 1.55;
    color: var(--ink-1);
    background: var(--bg-3);
    border: 1px solid var(--line);
    border-radius: var(--r-md) var(--r-md) var(--r-sm) var(--r-md);
    padding: 10px 12px;
    width: fit-content; max-width: 100%;
    white-space: pre-wrap; word-break: break-word;
  }

  /* Audience */
  .aud-pills { display: flex; gap: 6px; flex-wrap: wrap; }
  .aud-pill.tag { border-style: dashed; }
  .aud-pill.tag.active { border-style: solid; }
  /* A segment chip is the answer to a question the nine canned ones cannot
     ask, so it leads — by ORDER (it comes first), not by a cobalt rail. */
  .aud-pill.build { border-style: dashed; color: var(--ink-2); }
  .aud-pill.build.active { border-style: solid; }
  .aud-pill {
    appearance: none;
    background: rgba(255,255,255,0.04);
    border: 1px solid var(--line);
    color: var(--ink-1);
    padding: 7px 12px;
    border-radius: var(--r-md);
    font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer;
    display: inline-flex; align-items: center; gap: 6px;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .aud-pill:hover { background: rgba(255,255,255,0.08); }
  .aud-pill.active { color: var(--ink-0); background: var(--accent-fill); border-color: var(--accent-edge); }
  /* The head count is a figure beside the label, not a badge on it. */
  .aud-count { font-size: var(--t-xs); color: var(--ink-3); font-weight: 600; }
  .aud-pill.active .aud-count { color: var(--ink-1); }

  .rec-tools { display: flex; gap: 4px; }
  .rec-list {
    max-height: 300px; overflow-y: auto;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: rgba(255,255,255,0.02);
    padding: 4px;
    display: flex; flex-direction: column; gap: 2px;
  }
  .rec-row {
    display: grid;
    grid-template-columns: 18px minmax(80px, auto) 1fr auto;
    gap: 8px; align-items: center;
    padding: 6px 10px;
    border-radius: var(--r-sm);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  .rec-row:hover { background: rgba(255,255,255,0.04); }
  /* A <label> is not a button, has no role, and is therefore matched by
     NEITHER of app.css's press rules — not the global `:active {opacity:.85}`
     (button/[role=button]/a/summary/tab/menuitem/option/switch) nor the touch
     dip (.row/.invoice-row/.ctx-row/.audit-row/.insight-btn). So ticking a
     recipient on a phone acknowledged nothing at all: the checkbox flipped a
     frame later and that was the whole answer. This is the surface that
     decides who gets a text; it gets a press. */
  .rec-row:active { transition-duration: 0s; background: rgba(255,255,255,0.10); }
  /* And a keyboard ring, since the label itself is not focusable — the ring
     has to be borrowed from the checkbox inside it or the row a keyboard
     user is standing on is invisible. */
  .rec-row:has(input:focus-visible) { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  .rec-row input[type="checkbox"] { margin: 0; cursor: pointer; }
  /* Selected but the plan will drop them — say it on the row, not just in
     a summary the eye slides past. */
  .rec-row.dropped .rec-name { color: var(--ink-3); text-decoration: line-through; }
  .rec-row.dropped .rec-hint { color: var(--ink-0); font-weight: 600; }
  .rec-name { font-size: var(--t-xs); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rec-hint { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rec-phone { font-size: var(--t-xs); color: var(--ink-2); }
  .rec-empty { padding: var(--s-3); color: var(--ink-3); font-size: var(--t-xs); text-align: center; }

  /* ═══════════ Review ═══════════
     Open hairline-ruled sections. No cards, no tinted panels — the weight
     comes from the copy and the head count, not from decoration. */
  .rv { display: flex; flex-direction: column; gap: var(--s-4); max-width: 720px; }
  .rv-head { display: flex; flex-direction: column; gap: 6px; }
  .rv-eyebrow { font-size: var(--t-label); font-weight: 600; color: var(--ink-3); letter-spacing: 0; }
  .rv-h {
    margin: 0;
    font-size: var(--t-xl); font-weight: 600; color: var(--ink-0);
    letter-spacing: -0.015em;
  }
  .rv-h .num { font-weight: 600; }
  .rv-sub { margin: 0; font-size: var(--t-xs); line-height: 1.6; color: var(--ink-2); max-width: 62ch; }
  .rv-sub strong { color: var(--ink-0); font-weight: 600; }

  .rv-flag {
    margin: 0;
    display: flex; align-items: flex-start; gap: 8px;
    font-size: var(--t-xs); line-height: 1.6; color: var(--ink-1);
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
  }
  .rv-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--ink-4); flex: none; margin-top: 7px;
  }
  .rv-flag[data-tone="red"] > .rv-dot   { background: var(--red); }
  .rv-flag[data-tone="amber"] > .rv-dot { background: var(--amber); }
  .rv-dot[data-tone="amber"] { background: var(--amber); margin-top: 0; }
  .rv-dot[data-tone="green"] { background: var(--green); margin-top: 0; }
  /* THE ONE-TAP FIXES. `Add "Reply STOP to opt out."`, `Swap them for plain
     characters`, `Fill in your business details` — the buttons that clear the
     flags standing between the operator and a send. They were ~19px tall on
     EVERY viewport: zero padding, no min-height, and absent from the phone
     block entirely while a dozen less important controls in it got bumped.
     The text stays inline (these read as links inside a sentence and a padded
     pill would break the sentence); the halo takes the actual target to 44
     tall, the same pattern .ts-clear and .know-x use. */
  .rv-fix {
    appearance: none; background: transparent; border: none; padding: 0;
    margin-left: 6px;
    position: relative;
    font: inherit; font-size: var(--t-xs); font-weight: 600; color: var(--cwc-cobalt-2);
    cursor: pointer; text-decoration: underline; text-underline-offset: 2px;
  }
  .rv-fix::after {
    content: '';
    position: absolute;
    left: -6px; right: -6px;
    top: 50%; height: 44px;
    transform: translateY(-50%);
  }
  .rv-fix:active { transition-duration: 0s; color: var(--ink-0); }
  /* .rv sits inside the modal body, which scrolls — an outward ring on a fix
     link near the pane edge gets sliced. */
  .rv-fix:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; border-radius: var(--r-sm); }

  .rv-sec {
    display: flex; flex-direction: column; gap: 8px;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
  }
  .rv-sec-head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); min-width: 0; }
  .rv-label {
    font-size: var(--t-label); font-weight: 500; color: var(--ink-3); letter-spacing: 0;
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .rv-label .num { color: var(--ink-2); font-weight: 600; }
  .rv-nav { display: flex; align-items: center; gap: 2px; flex: none; }
  .rv-nav button {
    appearance: none;
    width: 24px; height: 24px;
    display: inline-flex; align-items: center; justify-content: center;
    background: transparent; border: 1px solid var(--line); border-radius: var(--r-sm);
    color: var(--ink-3); cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .rv-nav button:hover { color: var(--ink-0); border-color: var(--line-2); }
  .rv-nav button:active { transition-duration: 0s; color: var(--ink-0); background: rgba(255,255,255,0.10); }
  .rv-nav-n { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); padding: 0 4px; }

  .rv-bubble {
    margin: 0;
    font-size: var(--t-base); line-height: 1.55;
    color: var(--ink-0);
    background: var(--bg-3);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl) var(--r-xl) var(--r-sm) var(--r-xl);
    padding: 12px 14px;
    width: fit-content; max-width: 100%;
    white-space: pre-wrap; word-break: break-word;
  }
  .rv-to { font-size: var(--t-xs); font-weight: 500; color: var(--ink-3); display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .rv-to-name { color: var(--ink-1); font-weight: 600; font-size: var(--t-xs); }
  .rv-to-at { color: var(--ink-4); }
  .rv-msg { display: flex; flex-direction: column; gap: 5px; }
  .rv-msg + .rv-msg { padding-top: var(--s-3); border-top: 1px solid var(--line); }
  .rv-rate { color: var(--ink-3) !important; line-height: 1.55; }

  .rv-kv { display: grid; grid-template-columns: auto 1fr; column-gap: var(--s-4); row-gap: 0; margin: 0; }
  .rv-kv dt { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); align-self: center; }
  .rv-kv dd { margin: 0; font-size: var(--t-xs); color: var(--ink-1); }
  .rv-kv dt, .rv-kv dd { padding: 7px 0; border-bottom: 1px solid var(--line); }
  .rv-kv dt:last-of-type, .rv-kv dd:last-of-type { border-bottom: none; }
  .rv-kv .num { color: var(--ink-0); font-weight: 600; }
  /* An unknown reads as ink-3, never as a blank and never as a zero. */
  .rv-unknown { color: var(--ink-3); }

  .rv-balance {
    margin: 10px 0 0;
    display: flex; align-items: flex-start; gap: 8px;
    font-size: var(--t-xs); line-height: 1.6; color: var(--ink-2);
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    max-width: 68ch;
  }
  .rv-balance strong { color: var(--ink-0); font-weight: 600; }

  /* ─── A RUN THAT STOPPED ───
     Red hairline, ink-first numbers, no fill beyond the ladder. It is the
     loudest thing on the screen by position and border, not by colour area. */
  .cc-halt {
    margin: 0 0 var(--s-4);
    padding: 12px 14px;
    background: var(--bg-1);
    border: 1px solid color-mix(in srgb, var(--red) 38%, transparent);
    border-radius: var(--r-md);
    display: flex; flex-direction: column; gap: 8px;
  }
  .cc-halt-head { display: flex; align-items: center; gap: 8px; }
  .cc-halt-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--red); flex: none; }
  .cc-halt-title { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); }
  .cc-halt-title .num { font-weight: 600; }
  .cc-halt-kv { display: grid; grid-template-columns: auto 1fr; column-gap: var(--s-4); row-gap: 0; margin: 0; }
  .cc-halt-kv dt { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); align-self: center; }
  .cc-halt-kv dd { margin: 0; font-size: var(--t-xs); color: var(--ink-1); }
  .cc-halt-kv dt, .cc-halt-kv dd { padding: 6px 0; border-bottom: 1px solid var(--line); }
  .cc-halt-kv dt:last-of-type, .cc-halt-kv dd:last-of-type { border-bottom: none; }
  .cc-halt-kv .num { color: var(--ink-0); font-weight: 600; }
  .cc-halt-why  { margin: 0; font-size: var(--t-xs); line-height: 1.6; color: var(--ink-1); max-width: 68ch; }
  .cc-halt-todo { margin: 0; font-size: var(--t-xs); line-height: 1.6; color: var(--ink-2); max-width: 68ch; }
  .cc-halt-warn { margin: 0; font-size: var(--t-xs); line-height: 1.6; color: var(--ink-2); max-width: 68ch; }
  .cc-halt-warn .num { color: var(--ink-0); font-weight: 600; }
  /* The way out of the halt panel. Flat, hairline, on the fill ladder — the
     one accent in this view belongs to the send path, and this is a
     navigation, not a send. 44px because it is pressed on a phone in the
     ninety seconds after a blast stopped. */
  .cc-halt-go {
    align-self: flex-start;
    display: inline-flex; align-items: center; gap: 7px;
    min-height: 36px;
    padding: 8px 14px;
    background: var(--bg-2);
    border: 1px solid var(--line-2, var(--line));
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit; font-size: var(--t-xs); font-weight: 600;
    cursor: pointer;
  }
  .cc-halt-go:hover { border-color: var(--line-3, var(--line)); }
  @media (hover: none), (any-pointer: coarse) {
    /* No hover state to lean on, so the target does the work instead. */
    .cc-halt-go { min-height: 44px; padding: 12px 16px; }
  }
  .cc-halt-live {
    margin: 8px 0 0;
    display: flex; align-items: flex-start; gap: 8px;
    font-size: var(--t-xs); line-height: 1.55; color: var(--ink-1);
  }
  .cc-halt-live > .rv-dot { background: var(--red); margin-top: 6px; }

  @media (max-width: 720px) {
    .cc-halt-kv, .rv-kv { grid-template-columns: 1fr; }
    .cc-halt-kv dt, .rv-kv dt { padding-bottom: 0; border-bottom: none; }
    .cc-halt-kv dd, .rv-kv dd { padding-top: 2px; }
    /* A thumb, not a cursor. Full height only where the row can afford it. */
    .rv-more { min-height: 44px; padding: 0 12px; }
    /* The name lists get more room on a phone, where they are the whole point
       of opening the row and there is nothing beside them competing for it. */
    .rv-drop .optout-list { max-height: 220px; }
  }

  .rv-who {
    list-style: none; margin: 0; padding: 0;
    max-height: 260px; overflow-y: auto;
    display: flex; flex-direction: column;
  }
  .rv-who li {
    display: grid;
    grid-template-columns: minmax(90px, auto) auto 1fr auto;
    gap: 8px; align-items: baseline;
    padding: 7px 2px;
    border-bottom: 1px solid var(--line);
  }
  .rv-who li:last-child { border-bottom: none; }
  .rv-who-name { font-size: var(--t-xs); font-weight: 600; color: var(--ink-1); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rv-who-kind { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }
  .rv-who-hint { font-size: var(--t-xs); color: var(--ink-3); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rv-who-phone { font-size: var(--t-xs); color: var(--ink-3); white-space: nowrap; }

  .rv-drop { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
  /* DIRECT CHILDREN ONLY. A ledger row now nests an .optout-list of names, and
     a descendant `.rv-drop li` would restyle those inner rows too — same
     specificity, declared later, so it would win and stack every name above its
     phone number. */
  .rv-drop > li {
    display: flex; flex-direction: column; gap: 2px;
    padding: 8px 2px;
    border-bottom: 1px solid var(--line);
  }
  .rv-drop > li:last-child { border-bottom: none; }
  .rv-drop-why {
    display: flex; align-items: center; flex-wrap: wrap; gap: 7px;
    font-size: var(--t-label); font-weight: 600; color: var(--ink-2); min-width: 0;
  }
  .rv-drop-who { font-size: var(--t-xs); color: var(--ink-3); line-height: 1.5; }

  /* "name them" — the way past the 20-name cap, in place, without leaving
     Review. A ledger you cannot open is a summary, and a summary is what the
     operator was already choosing not to trust. */
  .rv-more {
    appearance: none; background: transparent; border: none;
    padding: 4px 6px; margin: 0;
    font: inherit; font-size: var(--t-xs); font-weight: 700;
    color: var(--cwc-cobalt-2);
    cursor: pointer; text-decoration: underline; text-underline-offset: 2px;
    border-radius: var(--r-sm);
  }
  .rv-more:focus-visible { outline: 2px solid var(--cwc-cobalt-2); outline-offset: 2px; }
  @media (hover: hover) { .rv-more:hover { color: var(--ink-0); } }

  /* ZERO EXCLUSIONS IS AN ANSWER, NOT A BLANK. */
  .rv-none {
    margin: 0;
    display: flex; align-items: flex-start; gap: 7px;
    font-size: var(--t-label); font-weight: 500; line-height: 1.55; color: var(--ink-2);
  }
  /* The sum the operator can check in his head. */
  .rv-recon {
    margin: 8px 0 0;
    padding-top: 8px;
    border-top: 1px solid var(--line);
    font-size: var(--t-xs); font-weight: 500; line-height: 1.5; color: var(--ink-3);
  }
  .rv-dim { color: var(--ink-3); font-weight: 500; }

  /* History */
  .hist { display: flex; flex-direction: column; gap: 8px; max-height: 460px; overflow-y: auto; }
  .hist-empty {
    display: flex; flex-direction: column; align-items: center; gap: var(--s-2);
    padding: var(--s-6); color: var(--ink-3); text-align: center;
  }
  .hist-empty p { font-size: var(--t-sm); max-width: 380px; margin: 0; }
  .hist-row {
    display: grid; grid-template-columns: 1fr auto; gap: var(--s-3); align-items: center;
    padding: var(--s-3);
    border: 1px solid var(--line);
    border-radius: var(--r-xl);
    background: rgba(255,255,255,0.02);
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .hist-row:hover { background: rgba(255,255,255,0.04); border-color: var(--line-2); }
  .hist-row.draft { border-style: dashed; }
  /* An interrupted run says so in words beside an amber dot (.part-badge);
     the amber left rail said it a second time, as a stripe. */
  .hist-main {
    appearance: none; background: none; border: none; padding: 0;
    color: inherit; font: inherit; text-align: left; cursor: pointer;
    display: flex; flex-direction: column; gap: 3px; min-width: 0;
  }
  .hist-main:hover .hist-name { color: var(--cwc-cobalt-2); }
  .hist-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .hist-name { font-size: var(--t-sm); font-weight: 600; }
  /* CARBON: outcome as a dot + ink text, not a tinted capsule. */
  .hist-badge {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: var(--t-xs); font-weight: 600; color: var(--ink-2);
    padding: 2px 0;
    border: none;
    border-radius: 0;
    white-space: nowrap;
  }
  .hist-badge::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: var(--ink-4); flex: none; }
  .draft-badge::before { background: var(--ink-4); }
  .sent-badge::before { background: var(--green); }
  .part-badge::before { background: var(--amber); }
  .hist-meta { font-size: var(--t-xs); color: var(--ink-3); }
  .hist-body { font-size: var(--t-xs); color: var(--ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .hist-fails { font-size: var(--t-xs); color: var(--red); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hist-cap { margin: var(--s-2) 0 0; font-size: var(--t-xs); color: var(--ink-3); text-align: center; }
  .hist-actions { display: flex; align-items: center; gap: 6px; }
  .hist-del {
    appearance: none;
    width: 28px; height: 28px;
    border-radius: var(--r-sm);
    background: transparent;
    border: 1px solid var(--line);
    color: var(--ink-3);
    cursor: pointer;
    display: inline-flex; align-items: center; justify-content: center;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .hist-del:hover { color: var(--red); border-color: color-mix(in srgb, var(--red) 35%, transparent); }

  .foot-note { font-size: var(--t-xs); color: var(--ink-3); margin-right: auto; min-width: 0; }
  /* Phone footer: the sentence takes its own line and the two buttons share
     the row under it. Left to wrap on its own, the note and "Save draft"
     split one row and the primary dropped alone to a third. */
  @media (max-width: 720px) {
    .foot-note { flex: 1 0 100%; margin-right: 0; line-height: 1.45; }
    .foot-note:empty { display: none; }
    .foot-note ~ :global(*) { flex: 1 1 auto; min-height: 44px; }
  }
  .foot-sum { color: var(--ink-2); }
  .foot-sum strong { color: var(--ink-0); font-weight: 600; }
  .foot-dim { color: var(--ink-3); }
  .foot-blocked { color: var(--ink-0); font-weight: 600; }

  /* ── Guide ── */
  .guide { display: flex; flex-direction: column; gap: var(--s-4); max-width: 720px; }
  .g-block { display: flex; flex-direction: column; gap: 6px; }
  .g-h {
    display: flex; align-items: center; gap: 10px;
    margin: 0;
    font-size: var(--t-sm); font-weight: 600; color: var(--ink-0);
    letter-spacing: -0.01em;
  }
  .g-p { margin: 0; font-size: var(--t-xs); line-height: 1.65; color: var(--ink-1); }
  .g-p strong { color: var(--ink-0); }
  .g-code {
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: var(--t-xs);
    background: rgba(255,255,255,0.06);
    border: 1px solid var(--line);
    border-radius: 4px;
    padding: 0 5px;
  }
  .g-steps { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 8px; }
  .g-steps li { font-size: var(--t-xs); line-height: 1.65; color: var(--ink-1); }
  .g-steps strong { color: var(--ink-0); }
  /* The season calendar: a hairline list, the month in the gutter. */
  .g-cal { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; border-top: 1px solid var(--line); }
  .g-cal li {
    display: flex; align-items: baseline; gap: 10px;
    font-size: var(--t-xs); color: var(--ink-1); line-height: 1.6;
    padding: 8px 2px;
    border-bottom: 1px solid var(--line);
  }
  .g-when {
    font-size: var(--t-xs); font-weight: 600; color: var(--ink-3);
    letter-spacing: 0;
    flex: none; min-width: 64px;
  }

  /* ── Mobile: 44px targets on every tap surface ──
     GATED ON THE POINTER, NOT THE VIEWPORT. This block used to key off
     `max-width: 720px` alone, so a touch tablet at 721-1024px — an iPad in
     either orientation, a Surface, any touchscreen laptop — opened the
     campaign composer with DESKTOP sizing: 27px tabs, 24px stepper buttons,
     26px rack options. The rack is the control that decides who gets texted.
     Button.svelte and SegmentedTabs.svelte have asked the pointer question
     since they were written; this file was still asking about window width.
     The width clause stays so a narrow desktop window keeps the phone layout
     it already had. */
  @media (max-width: 720px), (hover: none), (any-pointer: coarse) {
    .cc-tab { min-height: 44px; padding: 8px 14px; }
    .aud-pill { min-height: 44px; }
    /* The rack is the control that decides who gets texted — it does not get
       to be a row of 24px targets on a phone. The label moves above its own
       options so an eight-option row is not four columns of 60px. */
    .rack-row { grid-template-columns: 1fr; gap: 6px; }
    /* 40 / 40 / 36 were the old numbers here — bumped, but bumped to
       under the floor, which is the most confusing kind of near-miss
       because it LOOKS handled. There is no 40px standard; there is 44. */
    .rack-o { min-height: 44px; padding: 8px 12px; }
    .rack-area { flex-wrap: wrap; }
    .rack-input { min-height: 44px; flex-basis: 100%; }
    .cc-mini { min-height: 44px; padding: 8px 12px; }
    .rec-row { min-height: 44px; }
    .rec-row input[type="checkbox"] { width: 18px; height: 18px; }
    .tpl-card { min-height: 44px; }
    .op-tpl { min-height: 44px; justify-content: center; }
    .hist-del { width: 44px; height: 44px; }
    .optout-toggle { min-height: 44px; }
    /* The stepper is what makes the preview honest — it does not get to be
       a 24px target on a phone. */
    .rv-nav button { width: 44px; height: 44px; }
    .rv-h { font-size: var(--t-lg); }
    .rv-who li { grid-template-columns: minmax(0, 1fr) auto; row-gap: 2px; }
    .rv-who-kind, .rv-who-hint { grid-column: 1 / -1; }
  }
  .aud-groups { display: flex; flex-direction: column; gap: 8px; }
  .aud-group { display: grid; grid-template-columns: 96px minmax(0, 1fr); align-items: start; gap: 10px; }
  .aud-gl { font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); padding-top: 8px; }
  @media (max-width: 720px) { .aud-group { grid-template-columns: 1fr; gap: 4px; } .aud-gl { padding-top: 0; } }
</style>
