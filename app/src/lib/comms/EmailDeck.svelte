<script>
  // EmailDeck — the email lane of the Comms hub. List + reader, fed by the
  // /emails collection (Gmail bridge → emailInbound fn). Every email runs
  // through the same intelligence engine as SMS: scheduling language gets
  // flagged, dates become one-tap bookings, unknown senders become leads
  // in two clicks. Replies open Gmail compose pinned to the business
  // account — Gmail stays the transport, this is the cockpit.
  //
  // ONE INBOX, TWO LANES. This deck is deliberately the SMS deck wearing
  // email verbs, down to the shared source of every read:
  //
  //   ROW      — ThreadList's three-zone grid, verbatim: identity rail +
  //              checkbox + avatar · name and ONE brain chip · preview line
  //              with a direction glyph · tabular time + state glyphs. Same
  //              densities, same hover rail, same j/k/Enter/x keyboard, same
  //              deliberate selection model (long-press on touch).
  //   BRAIN    — the chip is literally threadInsight(), the function that
  //              writes the SMS list's chips. Same kinds, same labels, same
  //              tone dots, same urgency, same 14-day recency gate. When the
  //              SMS lane learns a new read, this lane learns it the same day.
  //   READER   — ConversationPane's intelligence strip: one cobalt mark, the
  //              read in plain ink, actions in one chip vocabulary, a dismiss.
  //              Including "Draft reply", so the brain answers email too.
  //   PHONE    — one pane at a time, the parked pane a parallax step behind,
  //              edge-drag back to the list. The same physics as the SMS deck.
  //
  // Only the verbs differ: an email is read and archived, never pinned or
  // snoozed, and the reply leaves through Gmail.
  //
  // WHAT THIS DECK CANNOT SEE. The bridge forwards plain text only (8000
  // chars, no attachment metadata, no inline images). So: a body at the cap
  // says so, an attachment list is rendered when the doc carries one, and
  // "Open in Gmail" is always one tap away — the original message is the one
  // place the whole email definitely exists.

  import { onDestroy } from 'svelte';
  import {
    comms, patchEmail, threadForClient, threadForPhone, ensureThreadForPhone
  } from '../comms.svelte.js';
  import { parseMessage, highlightSegments, emailInsight, draftReply } from './smartParse.js';
  // The second-ask chip comes from the SMS list's module scope, not a copy of
  // it. This deck's whole contract is that the two lanes cannot drift apart
  // because there is only one implementation of the read — a second label map
  // here would be the first place they drifted.
  import { secondAsk } from './ThreadList.svelte';
  import { store, patchData, viewerName, markInvoicePaid } from '../store.svelte.js';
  import { nextId } from '../data/core.js';
  import { openClient, openLead, openInvoice } from '../drills.svelte.js';
  import { depositForEmail, AUTO_SAFE } from '../etransferMatch.js';
  import { gmailCompose, gmailThread, EMAIL_TEMPLATES } from '../emailTemplates.js';
  import { isInvoicePaid } from '../pay.js';
  import { invoiceDue, daysSince, greetClient } from '../format.js';
  import { reviewUrl } from '../settings.svelte.js';
  import { route } from '../router.svelte.js';
  import QuickScheduleModal from '../QuickScheduleModal.svelte';
  import Panel from '../Panel.svelte';
  import Icon from '../Icon.svelte';
  import Button from '../Button.svelte';
  import { toast } from '../toast.svelte.js';
  import { actionFailed } from '../firestore.js';
  import { initials, ts, fullTs, swipeBack } from './ui.js';

  const HOUR_MS = 60 * 60 * 1000;
  const DAY_MS = 24 * HOUR_MS;
  // Same 4h threshold isUnresponded() uses for SMS threads.
  const REPLY_AFTER_MS = 4 * HOUR_MS;
  // Past this, an unanswered email is history, not a work queue — the same
  // judgement threadInsight makes about old texts.
  const STALE_DAYS = 14;

  let selectedId = $state(null);
  let showArchived = $state(false);
  let density = $state('comfy');            // comfy | compact — parity with SMS
  let sortMode = $state('recent');          // recent | unread | name — parity with SMS
  let selectedIds = $state(new Set());      // bulk select
  let selectMode = $state(false);
  // Mobile single-pane navigation, same pattern as the SMS deck: below
  // 900px only one pane shows — tap an email → reader, back (or an edge
  // drag) → list. On desktop both panes render side by side.
  let mobilePane = $state('list'); // 'list' | 'reader'
  // A phone email, like a phone conversation, owns the whole screen: the
  // app bar, tab bar and quick-add disc yield (body.comms-convo — Shell's
  // contract) and Comms folds its folder bar (body.comms-email-reader).
  $effect(() => {
    if (!isPhone || mobilePane !== 'reader') return;
    try { document.body.classList.add('comms-email-reader', 'comms-convo'); } catch (_) {}
    return () => { try { document.body.classList.remove('comms-email-reader', 'comms-convo'); } catch (_) {} };
  });
  let isPhone = $state(false);

  $effect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 900px)');
    const apply = (m) => {
      isPhone = m.matches;
      // Leaving phone width: both panes are visible again, so the pane
      // cursor must not leave the list parked off-screen.
      if (!m.matches) mobilePane = 'list';
    };
    apply(mq);
    const on = (e) => apply(e);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  });

  const nameOf = (e) => e?.fromName || e?.matchedName || e?.fromEmail || '';

  const emails = $derived.by(() => {
    const list = comms.emails.filter(e => showArchived ? true : !e.archived);
    const arr = [...list];
    if (sortMode === 'name') {
      arr.sort((a, b) => nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base' })
        || (b.receivedAt || 0) - (a.receivedAt || 0));
    } else if (sortMode === 'unread') {
      arr.sort((a, b) => (!!a.read === !!b.read)
        ? (b.receivedAt || 0) - (a.receivedAt || 0)
        : (a.read ? 1 : -1));
    } else {
      arr.sort((a, b) => (b.receivedAt || 0) - (a.receivedAt || 0));
    }
    return arr;
  });
  const selected = $derived(emails.find(e => e.id === selectedId) || emails[0] || null);
  const bulkMode = $derived(selectedIds.size > 0);
  const allSelected = $derived(emails.length > 0 && selectedIds.size >= emails.length);

  // ─────────── Body: the message vs the chain under it ───────────
  // A reply chain is context, not content. Splitting it off does three jobs
  // at once: the reader shows what this person actually wrote, the chain
  // collapses behind one control, and — the correctness one — the brain
  // stops parsing history. Without this a quoted "Thursday at 9" from three
  // weeks ago mints a booking chip on today's email.
  const QUOTE_LINE = [
    /^\s*>/,                                        // classic quote marker
    /^\s*-{2,}\s*original message\s*-{2,}/i,        // Outlook
    /^\s*-{3,}\s*forwarded message\s*-{3,}/i,       // Gmail forward
    /^\s*_{10,}\s*$/,                               // Outlook separator rule
    /^\s*on\b.{0,200}\bwrote:\s*$/i                 // Gmail, one line
  ];
  function splitQuoted(text) {
    const src = String(text || '');
    if (!src.trim()) return { main: '', quoted: '' };
    const lines = src.split(/\r?\n/);
    let at = -1;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (QUOTE_LINE.some(re => re.test(l))) { at = i; break; }
      // Gmail wraps a long "On <date> <Name> <addr> wrote:" over two lines.
      if (/^\s*on\b/i.test(l) && l.length < 200
          && /\bwrote:\s*$/i.test((l + ' ' + (lines[i + 1] || '')).trim())) { at = i; break; }
      // Outlook header block: "From:" immediately followed by Sent/To/Subject.
      if (/^\s*from:\s*\S/i.test(l) && /^\s*(sent|date|to|subject):/i.test(lines[i + 1] || '')) { at = i; break; }
    }
    // at === 0 means the WHOLE body is quoted (a bare forward). Showing an
    // empty reader would be worse than showing the chain, so keep it.
    if (at <= 0) return { main: src.trim(), quoted: '' };
    const main = lines.slice(0, at).join('\n').replace(/\s+$/, '');
    if (!main.trim()) return { main: src.trim(), quoted: '' };
    return { main, quoted: lines.slice(at).join('\n').trim() };
  }

  // ─────────── Caches ───────────
  // parseMessage is regex-heavy and these run per row per render. Every
  // cache is keyed by id + length so an edited/replaced doc re-parses, and
  // capped so a long session can't grow one without bound (ConversationPane
  // uses the same trick).
  const splitCache = new Map();
  const parseCache = new Map();
  function keep(map, key, make) {
    let v = map.get(key);
    if (v === undefined) {
      v = make();
      if (map.size > 400) map.clear();
      map.set(key, v);
    }
    return v;
  }
  function bodyOf(e) {
    if (!e) return { main: '', quoted: '' };
    const raw = e.bodyText || e.snippet || '';
    return keep(splitCache, e.id + '|' + raw.length, () => splitQuoted(raw));
  }
  // What the brain reads: the subject carries as much intent as the body
  // ("Re: rescheduling Thursday"), so it leads — and the quoted chain never
  // gets a vote.
  function readText(e) {
    if (!e) return '';
    return ((e.subject || '') + '. ' + bodyOf(e).main).trim();
  }
  function parsedFull(e) {
    if (!e) return null;
    const t = readText(e);
    return keep(parseCache, 'full|' + e.id + '|' + t.length, () => parseMessage(t, e.receivedAt || Date.now()));
  }
  // Highlighting MUST parse exactly the string that gets rendered (the main
  // body) or the char offsets land mid-word.
  function parsedBody(e) {
    if (!e) return null;
    const m = bodyOf(e).main;
    return keep(parseCache, 'body|' + e.id + '|' + m.length, () => parseMessage(m, e.receivedAt || Date.now()));
  }

  // ─────────── The brain read ───────────
  // The SAME function that writes the SMS inbox's chips, handed an email
  // shaped like a thread. Identical kinds, labels, tone dots, urgency flag
  // and recency gate — the two lanes cannot drift apart because there is
  // only one implementation.
  //
  // The ROW reads the preview (subject + snippet), exactly as a thread row
  // reads lastMsgPreview. The READER reads the whole message. Same split as
  // SMS, where the list chip comes from the preview and the pane's strip
  // comes from the full body.
  //
  // ONE implementation, in smartParse beside threadInsight itself — the
  // notifier grades the same email with the same call, so the chip on the row
  // and the toast in the corner cannot say different things.
  function insightFor(e) {
    if (!e) return null;
    return emailInsight(e, e.snippet || bodyOf(e).main);
  }
  // "Nobody has answered this" — the email twin of isUnresponded(). Read is
  // not answered; only a reply (or archiving it) clears the flag.
  function needsReply(e) {
    if (!e || e.repliedAt || e.archived || !e.receivedAt) return false;
    const age = Date.now() - e.receivedAt;
    return age > REPLY_AFTER_MS && age <= STALE_DAYS * DAY_MS;
  }
  // The row's time carries the urgency, exactly like the reply radar tones
  // the SMS row's timestamp. No extra pill.
  function ageTone(e) {
    if (!needsReply(e)) return undefined;
    return (Date.now() - e.receivedAt) > DAY_MS ? 'red' : 'amber';
  }

  const selectedClient = $derived(selected?.matchedKind === 'client'
    ? store.clients.find(c => c.id === selected.matchedId) || null : null);
  const selectedLead = $derived(selected?.matchedKind === 'lead'
    ? store.leads.find(l => l.id === selected.matchedId) || null : null);

  const todayISO = () => {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  // The matched client's next open job — the target for confirm/reschedule
  // reads, and context for the drafted reply.
  const upcomingJob = $derived.by(() => {
    if (!selectedClient) return null;
    const t = todayISO();
    return store.jobs
      .filter(j => j.clientId === selectedClient.id && (j.date || '') >= t && j.status !== 'done' && j.status !== 'completed')
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''))[0] || null;
  });
  // The matched client's oldest unpaid invoice — powers the reminder chip.
  const selectedUnpaid = $derived.by(() => {
    if (!selectedClient) return null;
    return store.invoices
      .filter(i => i.clientId === selectedClient.id && !isInvoicePaid(i))
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''))[0] || null;
  });

  // ─────────── The same human, one lane over ───────────
  // An email and a text from the same person were two unlinked conversations:
  // the reader could jump to the client record but not to the thread where
  // half the conversation lives, so answering "did we already tell them
  // Thursday?" meant going to the SMS lane and finding them by name.
  //
  // Both directions of the link exist already — threadForClient/threadForPhone
  // in the comms kernel — they were simply never asked from here.
  const selectedThread = $derived(selectedClient
    ? (threadForClient(selectedClient.id) || threadForPhone(selectedClient.phone))
    : (selectedLead?.phone ? threadForPhone(selectedLead.phone) : null));
  const selectedPhone = $derived(selectedClient?.phone || selectedLead?.phone || '');

  function openThread(id) {
    location.hash = '#/comms?t=' + encodeURIComponent(id);
  }
  // No thread yet: mint the empty one and land in it. This writes a thread
  // doc and NOTHING else — no message, no send. The composer that opens is
  // waiting for a person to type and press send, same as every other door
  // into a conversation.
  let threadBusy = $state(false);
  async function openTextThread() {
    if (!selectedPhone || threadBusy) return;
    threadBusy = true;
    try {
      const id = await ensureThreadForPhone(selectedPhone);
      if (id) openThread(id);
      else toast.error('That number is not one we can text. Check the record.');
    } catch (err) {
      toast.error(actionFailed('open a text thread', err));
    } finally { threadBusy = false; }
  }

  // ─────────── Money in the mailbox ───────────
  // An Interac notification is the one email that arrives already carrying a
  // decision: somebody paid a bill. The Gmail bridge has been delivering
  // these for months and the reader's only read on them was "Sender isn't in
  // the book" — the money was on screen, matched to nothing, and closing it
  // meant going to another page and finding the invoice by eye.
  //
  // etransferMatch.js has done that matching since the day it was written.
  // This is the same matcher, same confidences, same reasons, asked one
  // question instead of a hundred: does THIS email settle an invoice? Only
  // the `exact` bucket gets a one-tap write — everything else states its
  // reason and hands the invoice to a person, because a wrong match chases a
  // customer who already paid and writes off one who has not.
  const clientNameById = $derived.by(() => {
    const m = new Map();
    for (const c of store.clients) m.set(c.id, c.name || '');
    return m;
  });
  const deposit = $derived(selected
    ? depositForEmail(selected, store.invoices, isInvoicePaid,
        (i) => clientNameById.get(i.clientId) || i.clientName || i.billToName || '')
    : null);
  // `multiple` proposes nothing on its own; its first candidate is still the
  // right place to send somebody who wants to look.
  const depositInvoice = $derived(deposit?.match || deposit?.candidates?.[0] || null);
  let depositBusy = $state(false);

  async function settleDeposit() {
    const inv = deposit?.match;
    const email = selected;
    if (!inv || !email || depositBusy) return;
    depositBusy = true;
    try {
      if ((await markInvoicePaid(inv.id, 'etransfer')) === false) return;   // cancelled
    } catch (err) {
      toast.error(actionFailed('mark invoice #' + inv.num + ' paid', err));
      return;
    } finally { depositBusy = false; }
    toast.success('Invoice #' + inv.num + ' marked paid by e-transfer');
    // The notification did its job: file it against the client it paid for
    // and take it out of the inbox. Deliberately NOT awaited into the failure
    // sentence above — the payment is already on the books, and telling
    // somebody the write failed would send them to re-do a write that landed.
    patchEmail(email.id, {
      matchedKind: 'client',
      matchedId: inv.clientId,
      matchedName: clientNameById.get(inv.clientId) || email.matchedName || '',
      archived: true
    }).catch((err) => console.warn('[emails] filing the deposit away failed', err));
  }

  // ─────────── The reader's read ───────────
  // Same branch order as ConversationPane's `suggestion`, so an email and a
  // text that say the same thing produce the same offer.
  let dismissed = $state(new Set());
  function dismiss(id) { dismissed = new Set([...dismissed, id]); }

  const suggestion = $derived.by(() => {
    const e = selected;
    if (!e || dismissed.has(e.id)) return null;
    const p = parsedFull(e);
    if (!p) return null;
    const iso = todayISO();
    const cand = p.candidates.find(c => c.confidence >= 0.5 && c.dateISO >= iso) || null;
    if (p.intent === 'damage')     return { kind: 'damage', cand };
    if (p.intent === 'complaint')  return { kind: 'complaint', cand };
    if (p.intent === 'reschedule' || p.intent === 'cancel') return { kind: p.intent, cand };
    if (p.intent === 'eta')        return { kind: 'eta', cand: null };
    if (p.intent === 'referral')   return { kind: 'referral', cand: null };
    if (p.intent === 'praise')     return { kind: 'praise', cand: null };
    if (p.intent === 'payment')    return { kind: 'payment', cand };
    if (cand)                      return { kind: 'book', cand };
    if (p.intent === 'book')       return { kind: 'book', cand: null };
    if (p.intent === 'price')      return { kind: 'price', cand: null };
    return null;
  });
  const SUGGEST_TEXT = {
    price: 'Quote request —',
    reschedule: 'They want to move a booking —',
    cancel: 'Cancel request —',
    complaint: 'Not happy —',
    damage: 'Damage reported —',
    eta: 'Asking when we arrive —',
    referral: 'Referral —',
    praise: 'Happy customer —',
    payment: 'About payment —'
  };
  const suggestText = $derived.by(() => {
    const s = suggestion;
    if (!s) return '';
    if (s.kind === 'book') return s.cand ? 'They mentioned a time —' : 'Wants to book —';
    return SUGGEST_TEXT[s.kind] || 'Detected —';
  });

  // The brain writes the reply too — same generator the SMS composer uses,
  // re-voiced for email by EMAIL_TEMPLATES.hubDraftReply.
  const draftedReply = $derived.by(() => {
    const e = selected;
    if (!e) return null;
    const p = parsedFull(e);
    if (!p) return null;
    const rec = selectedClient || selectedLead;
    const first = greetClient(rec, e.fromName || e.matchedName);
    return draftReply(p, {
      firstName: first,
      hasUpcoming: !!upcomingJob,
      jobDate: upcomingJob?.date,
      jobTime: upcomingJob?.time,
      reviewUrl: reviewUrl()
    }, e.receivedAt || Date.now());
  });

  // ─────────── Reader body ───────────
  const readerBody = $derived(bodyOf(selected));
  // Gmail-bridge bodies are capped at 8000 chars server-side. A silently
  // sliced sentence is a lie; say so and point at the original.
  const truncated = $derived((selected?.bodyText || '').length >= 8000);
  // Attachment metadata isn't forwarded by the bridge today, so this is
  // almost always empty — but when a doc DOES carry it, it renders rather
  // than vanishing. Accepts strings or {name,size,mimeType} objects.
  const attachments = $derived.by(() => {
    const a = selected?.attachments;
    if (!Array.isArray(a)) return [];
    return a.filter(Boolean).map(x => (typeof x === 'string' ? { name: x } : x))
      .filter(x => x.name || x.filename)
      .map(x => ({ name: x.name || x.filename, size: Number(x.size) || 0 }));
  });
  const hasAttachments = $derived(attachments.length > 0 || !!selected?.hasAttachments);
  function fileSize(n) {
    if (!n) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  // Quoted chain open/closed, keyed by email — so switching emails always
  // opens collapsed without an effect racing the selection.
  let quotedOpenId = $state(null);
  const showQuoted = $derived(!!selected && quotedOpenId === selected.id);

  function pick(e) {
    selectedId = e.id;
    mobilePane = 'reader';
    // Best-effort read receipt — a failure here costs nothing the user can
    // act on, but it must not disappear entirely (a rules/offline failure
    // here is the same failure that will bite the archive write below).
    if (!e.read) patchEmail(e.id, { read: true }).catch((err) => console.warn('[emails] mark-read failed', err));
  }

  // Archive/unarchive — patchEmail updates the local array optimistically and
  // then writes. The old inline handler fired a success toast BEFORE the
  // write resolved and swallowed the rejection, so a failed archive read as
  // "Archived" on screen while the mail stayed in the inbox.
  async function toggleArchive(e) {
    if (!e) return;
    const goingToArchive = !e.archived;
    try {
      await patchEmail(e.id, { archived: goingToArchive });
      toast.success(goingToArchive ? 'Archived' : 'Unarchived');
    } catch (err) {
      console.error('[emails] archive failed', err);
      toast.error(actionFailed(goingToArchive ? 'archive that email' : 'unarchive that email', err));
    }
  }
  // Read / unread is the other half of triage — same call, same field the
  // reader already writes, just steerable both ways from the row.
  async function toggleRead(e) {
    if (!e) return;
    const next = !e.read;
    try {
      await patchEmail(e.id, { read: next });
      toast.info(next ? 'Marked read' : 'Marked unread');
    } catch (err) {
      console.error('[emails] read-state write failed', err);
      toast.error(actionFailed(next ? 'mark that email read' : 'mark that email unread', err));
    }
  }

  function openOriginal(e) {
    if (!e?.gmailThreadId) return;
    if (!gmailThread(e.gmailThreadId)) toast.error('Popup blocked — allow popups to open Gmail');
  }

  // ─────────── Selection ───────────
  function toggleSel(id) {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id); else next.add(id);
    selectedIds = next;
    anchorId = id;
  }
  function selectRange(fromId, toId) {
    const a = emails.findIndex(e => e.id === fromId);
    const b = emails.findIndex(e => e.id === toId);
    if (a < 0 || b < 0) { toggleSel(toId); return; }
    const next = new Set(selectedIds);
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) next.add(emails[i].id);
    selectedIds = next;
  }
  function selectAll() { selectedIds = new Set(emails.map(e => e.id)); }
  function clearSel() { selectedIds = new Set(); selectMode = false; anchorId = null; }
  function toggleSelectMode() {
    selectMode = !selectMode;
    if (!selectMode) selectedIds = new Set();
  }

  // Bulk — N independent patchEmail writes, fired in parallel and reported
  // honestly: allSettled so one rejection never disowns the ones that landed.
  // WHAT 40 SILENT WRITES LOOK LIKE. This fires one patchEmail per selected
  // email and waits for all of them. On LTE with forty selected that is
  // several seconds during which the bulk bar sat fully lit, fully live and
  // completely unchanged — so the honest read of the screen was "nothing
  // happened", and the honest response to that is to press Archive again,
  // which fires forty more writes. `bulkBusy` is the answer: the bar states
  // the verb it is running and refuses a second one until the first lands.
  let bulkBusy = $state('');
  async function bulkEmail(action) {
    if (bulkBusy) return;
    const ids = Array.from(selectedIds);
    if (!ids.length) return;
    bulkBusy = action;
    try {
      await runBulk(action, ids);
    } finally { bulkBusy = ''; }
  }
  async function runBulk(action, ids) {
    const fields =
      action === 'archive'   ? { archived: true } :
      action === 'unarchive' ? { archived: false } :
      action === 'read'      ? { read: true } :
      action === 'unread'    ? { read: false } : null;
    if (!fields) return;
    const results = await Promise.allSettled(ids.map(id => patchEmail(id, fields)));
    const failed = results.filter(r => r.status === 'rejected');
    const ok = results.length - failed.length;
    if (failed.length) console.error('[emails] bulk ' + action + ' failures', failed.map(f => f.reason));
    if (failed.length && ok) toast.warn(`${ok} · ${action} · ${failed.length} failed`);
    else if (failed.length)  toast.error(`Bulk ${action} failed — nothing was saved`);
    else                     toast.success(`${ids.length} email${ids.length === 1 ? '' : 's'} · ${action}`);
    if (ok) clearSel();
  }

  // ─────────── Row accelerators ───────────
  // A live selection owns the verbs; otherwise the rail acts on its own row.
  function accel(action, e) {
    if (selectedIds.size) { bulkEmail(action); return; }
    if (action === 'archive') { toggleArchive(e); return; }
    if (action === 'read')    { toggleRead(e); return; }
  }

  // ─────────── Roving focus ───────────
  let focusId = $state(null);
  let anchorId = $state(null);
  const rowEls = {};
  const focusIndex = $derived(focusId ? emails.findIndex(e => e.id === focusId) : -1);
  const openIndex = $derived(emails.findIndex(e => e.id === selected?.id));
  const tabStop = $derived(focusIndex >= 0 ? focusIndex : (openIndex >= 0 ? openIndex : 0));

  function focusRow(i) {
    const n = emails.length;
    if (!n) return;
    const idx = Math.max(0, Math.min(n - 1, i));
    const e = emails[idx];
    if (!e) return;
    focusId = e.id;
    queueMicrotask(() => {
      const el = rowEls[e.id];
      if (!el) return;
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: 'nearest' });
    });
  }

  // ─────────── Pointer ───────────
  let pressTimer = null;
  let pressAt = null;
  let suppressClick = false;
  let lastPointer = 'mouse';

  function cancelPress() {
    if (pressTimer) clearTimeout(pressTimer);
    pressTimer = null;
    pressAt = null;
  }
  function onRowPointerDown(ev, e) {
    lastPointer = ev.pointerType || 'mouse';
    suppressClick = false;
    cancelPress();
    if (ev.pointerType !== 'touch') return;
    pressAt = { x: ev.clientX, y: ev.clientY };
    pressTimer = setTimeout(() => {
      pressTimer = null;
      suppressClick = true;
      selectMode = true;
      toggleSel(e.id);
      try { navigator.vibrate?.(12); } catch (_) { /* haptics are a nicety */ }
    }, 480);
  }
  function onRowPointerMove(ev) {
    if (!pressTimer || !pressAt) return;
    if (Math.abs(ev.clientX - pressAt.x) > 10 || Math.abs(ev.clientY - pressAt.y) > 10) cancelPress();
  }
  function onRowClick(ev, e) {
    cancelPress();
    if (suppressClick) { suppressClick = false; return; }
    if (ev.shiftKey && anchorId) { selectRange(anchorId, e.id); return; }
    if (ev.metaKey || ev.ctrlKey) { toggleSel(e.id); return; }
    if (selectMode || (bulkMode && lastPointer === 'touch')) { toggleSel(e.id); return; }
    focusId = e.id;
    anchorId = e.id;
    pick(e);
  }

  // ─────────── Keyboard ───────────
  // Handled keys stop propagating: the Comms route runs a window-level
  // shortcut map (j/k/e/s/p act on the SMS thread) and it must not fire an
  // archive on a hidden conversation while the reader is driving email.
  function onRowKey(ev, e, i) {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const k = ev.key;
    const own = () => { ev.preventDefault(); ev.stopPropagation(); };
    if (k === 'j' || k === 'ArrowDown') { own(); focusRow(i + 1); return; }
    if (k === 'k' || k === 'ArrowUp')   { own(); focusRow(i - 1); return; }
    if (k === 'Home')                   { own(); focusRow(0); return; }
    if (k === 'End')                    { own(); focusRow(emails.length - 1); return; }
    if (k === 'Enter' || k === 'o' || k === 'O') { own(); anchorId = e.id; pick(e); return; }
    // Space OPENS, the way the SMS list's rows do — unless a selection is
    // running, where it is the natural key for "tick this one". `x` is always
    // select, in both lanes. The two decks had different answers for the same
    // key, and the one that surprises is the one that toggles a checkbox when
    // somebody expected to read the mail they were standing on.
    if (k === ' ' || k === 'Spacebar') {
      own();
      if (selectMode || bulkMode) toggleSel(e.id);
      else { anchorId = e.id; pick(e); }
      return;
    }
    if (k === 'x' || k === 'X') { own(); toggleSel(e.id); return; }
    if (k === 'e' || k === 'E') { own(); accel('archive', e); return; }
    if (k === 'u' || k === 'U') { own(); accel('read', e); return; }
    if (k === 'Escape') { if (selectMode || bulkMode) { own(); clearSel(); } }
  }

  onDestroy(cancelPress);

  // ── Actions ──
  // Every reply is a CURATED send: greeting, professional body, the custom
  // signature. `tpl` picks the voice; the default shell still opens with
  // "Hi {first}" + signature so even a freehand reply leaves polished.
  function reply(e, tpl = null) {
    const name = e.fromName || e.matchedName || '';
    const rendered = tpl || EMAIL_TEMPLATES.hubGeneralReply({ name });
    gmailCompose({
      to: e.fromEmail,
      subject: rendered.subject || (/^re:/i.test(e.subject || '') ? e.subject : 'Re: ' + (e.subject || '')),
      body: rendered.body
    });
    // Log the touch so the hub knows Sam handled it.
    patchEmail(e.id, { repliedAt: Date.now(), repliedBy: viewerName() })
      .catch((err) => console.warn('[emails] reply-stamp failed', err));
  }
  function replyConfirmBooking(e, cand) {
    reply(e, EMAIL_TEMPLATES.hubBookingConfirm({ name: e.fromName || e.matchedName, dateLabel: cand?.label }));
  }
  function replyQuoteRequest(e) {
    // The service the ask is about: the matched record's own service when we
    // have one, else nothing — never a guessed noun in a price email.
    const service = selectedClient?.service || selectedLead?.service || '';
    reply(e, EMAIL_TEMPLATES.hubQuoteReply({ name: e.fromName || e.matchedName, service }));
  }
  function replyDraft(e) {
    if (!draftedReply) { reply(e); return; }
    reply(e, EMAIL_TEMPLATES.hubDraftReply({
      name: e.fromName || e.matchedName,
      draft: draftedReply,
      subject: e.subject
    }));
  }
  function replyInvoiceReminder(e, inv) {
    reply(e, EMAIL_TEMPLATES.invoiceReminder({
      name: e.fromName || e.matchedName,
      num: inv.num ?? inv.id,
      grand: invoiceDue(inv),
      url: '',
      ageDays: daysSince(inv.date)
    }));
  }

  async function saveAsLead(e) {
    try {
      const p = parsedFull(e);
      const phoneInBody = (((e.bodyText || '').match(/(\+?1?[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4})/) || [])[1] || '').trim();
      let newId = null;
      await patchData((raw) => {
        const leads = raw.leads || [];
        newId = nextId(raw, 'leads');
        return { leads: [...leads, {
          id: newId,
          name: e.fromName || e.fromEmail,
          email: e.fromEmail,
          phone: phoneInBody,
          service: p?.intent === 'price' ? 'Quote request (email)' : '',
          notes: 'Via email: "' + (e.subject || '') + '"\n' + (e.snippet || ''),
          status: 'new', source: 'email',
          createdAt: new Date().toISOString()
        }] };
      });
      await patchEmail(e.id, { matchedKind: 'lead', matchedId: newId, matchedName: e.fromName || e.fromEmail });
      toast.success('Lead created from email');
    } catch (err) { toast.error(actionFailed('create a lead from this email', err)); }
  }

  // Book from the parsed date — same two-tap flow as SMS.
  let qsOpen = $state(false);
  let qsDate = $state('');
  let qsTime = $state('');
  function bookFromEmail(cand) {
    if (!selectedClient) return;
    qsDate = cand?.dateISO || '';
    qsTime = cand?.time || '';
    qsOpen = true;
  }

  const unreadCount = $derived(comms.emails.filter(e => !e.read && !e.archived).length);

  // ─────────── Deep link ───────────
  // #/comms?f=email&e=<id> — the folder is Comms' half of the link; naming
  // the actual email is this deck's. Without it a tapped notification landed
  // on the hub and left the person to find the mail it was about, which is
  // most of the work the notification was supposed to save.
  let deepLinkedId = null;
  $effect(() => {
    const want = route.query?.e;
    if (!want || want === deepLinkedId) return;
    const hit = comms.emails.find(e => e.id === want);
    if (!hit) return;             // the snapshot has not landed yet; try again
    deepLinkedId = want;
    focusId = hit.id;
    anchorId = hit.id;
    pick(hit);
  });
</script>

<div
  class="ed"
  data-mobile-pane={mobilePane}
  use:swipeBack={{
    enabled: isPhone && mobilePane === 'reader',
    pane: mobilePane,
    onBack: () => { mobilePane = 'list'; }
  }}
>
  <!-- ── List ── -->
  <div class="ed-cell ed-cell-list" inert={(isPhone && mobilePane === 'reader') || undefined}>
  <Panel span={12} class="pane ed-list-pane">
    {#snippet header()}
      <div class="edl-id">
        <span class="edl-folder">Email</span>
        <span class="edl-count">{emails.length}</span>
        {#if unreadCount}<span class="edl-new">{unreadCount} new</span>{/if}
      </div>
      <div class="edl-actions">
        <button
          class="edl-tool"
          class:on={selectMode || bulkMode}
          type="button"
          aria-label="Selection mode"
          aria-pressed={selectMode || bulkMode}
          title={selectMode || bulkMode ? 'Leave selection mode' : 'Select emails'}
          onclick={toggleSelectMode}
        >
          <Icon name="check-circle" size={13} />
        </button>
        <button
          class="edl-tool"
          type="button"
          aria-label="Density"
          title="Density toggle ({density === 'comfy' ? 'comfortable' : 'compact'})"
          onclick={() => density = density === 'comfy' ? 'compact' : 'comfy'}
        >
          {#if density === 'comfy'}
            <Icon name="menu" size={13} />
          {:else}
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><line x1="3" y1="8" x2="21" y2="8"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="16" x2="21" y2="16"/></svg>
          {/if}
        </button>
        <button
          class="edl-tool"
          class:on={showArchived}
          type="button"
          aria-label="Archived"
          aria-pressed={showArchived}
          title={showArchived ? 'Hide archived' : 'Show archived'}
          onclick={() => showArchived = !showArchived}
        >
          <Icon name="archive" size={13} />
        </button>
        <select class="edl-sort" bind:value={sortMode} aria-label="Sort email">
          <option value="recent">Recent first</option>
          <option value="unread">Unread first</option>
          <option value="name">Name A→Z</option>
        </select>
      </div>
    {/snippet}

    {#if bulkMode}
      <div class="bulk-bar">
        <span class="bulk-count" aria-live="polite">
          {#if bulkBusy}Working — {selectedIds.size} {bulkBusy}…{:else}{selectedIds.size} selected{/if}
        </span>
        <div class="bulk-acts">
          {#if !allSelected}
            <button class="bulk-btn ghost" type="button" disabled={!!bulkBusy} onclick={selectAll}>All {emails.length}</button>
          {/if}
          <button class="bulk-btn" type="button" data-busy={bulkBusy === 'read'} disabled={!!bulkBusy} onclick={() => bulkEmail('read')}>Read</button>
          <button class="bulk-btn" type="button" data-busy={bulkBusy === 'unread'} disabled={!!bulkBusy} onclick={() => bulkEmail('unread')}>Unread</button>
          {#if showArchived}
            <button class="bulk-btn" type="button" data-busy={bulkBusy === 'unarchive'} disabled={!!bulkBusy} onclick={() => bulkEmail('unarchive')}>Unarchive</button>
          {/if}
          <button class="bulk-btn" type="button" data-busy={bulkBusy === 'archive'} disabled={!!bulkBusy} onclick={() => bulkEmail('archive')}>Archive</button>
          <button class="bulk-btn ghost" type="button" disabled={!!bulkBusy} onclick={clearSel}>Clear</button>
        </div>
      </div>
    {/if}

    <ul class="ed-list" class:compact={density === 'compact'} class:picking={selectMode || bulkMode} aria-label="Email">
      {#each emails as e, i (e.id)}
        {@const insight = insightFor(e)}
        {@const tone = ageTone(e)}
        <li>
          <div
            bind:this={rowEls[e.id]}
            class="ed-row"
            class:active={selected?.id === e.id}
            class:unread={!e.read}
            class:selected={selectedIds.has(e.id)}
            data-kind={e.matchedKind || 'unknown'}
            role="button"
            tabindex={i === tabStop ? 0 : -1}
            aria-current={selected?.id === e.id ? 'true' : undefined}
            aria-label="Email from {e.fromName || e.fromEmail}"
            onclick={(ev) => onRowClick(ev, e)}
            onmousedown={(ev) => { if (ev.shiftKey) ev.preventDefault(); }}
            onpointerdown={(ev) => onRowPointerDown(ev, e)}
            onpointermove={onRowPointerMove}
            onpointerup={cancelPress}
            onpointercancel={cancelPress}
            onpointerleave={cancelPress}
            onfocus={() => { focusId = e.id; }}
            onkeydown={(ev) => onRowKey(ev, e, i)}
          >
            <!-- ZONE 1 — identity. Fixed width, never reflows. -->
            <span class="ed-rail" aria-hidden="true"></span>
            <input
              type="checkbox"
              class="ed-check"
              tabindex="-1"
              checked={selectedIds.has(e.id)}
              onclick={(ev) => {
                ev.stopPropagation();
                if (ev.shiftKey && anchorId) selectRange(anchorId, e.id); else toggleSel(e.id);
              }}
              aria-label="Select email from {e.fromName || e.fromEmail}"
            />
            <span class="ed-avatar" data-kind={e.matchedKind || 'unknown'}>
              {initials(e.fromName || e.fromEmail)}
              {#if !e.read}<span class="ed-avatar-dot" aria-hidden="true"></span>{/if}
            </span>

            <!-- ZONE 2 — facts. The only elastic zone; everything truncates. -->
            <div class="ed-main">
              <div class="ed-line1">
                <span class="ed-from">{e.fromName || e.fromEmail}</span>
                <!-- ONE loud brain read, in ThreadList's exact order and
                     vocabulary: the insight, else "Reply", else "New" — with
                     the same muted second chip behind it when the message
                     carried two asks. A tone dot plus a label that truncates. -->
                {#if insight}
                  <span class="brain" data-kind={insight.kind} class:urgent={insight.urgent} title={insight.urgent ? 'Urgent — detected in this email' : 'Detected in this email'}>
                    <span class="brain-dot" aria-hidden="true"></span>
                    <span class="brain-txt">{insight.label}</span>
                    {#if insight.hasNotes}<span class="brain-note" title="Access / pet note in this email"></span>{/if}
                  </span>
                  <!-- The SECOND ask, muted — the SMS row's chip, verbatim.
                       An email that says "move friday, and the screen is
                       cracked" carried one word here until now. -->
                  {@const second = secondAsk(insight)}
                  {#if second}
                    <span class="brain brain-2" data-kind={second.kind} title="Also in this email">
                      <span class="brain-dot" aria-hidden="true"></span>
                      <span class="brain-txt">{second.label}</span>
                    </span>
                  {/if}
                {:else if needsReply(e)}
                  <span class="brain" data-kind="reply" title="No reply for >4h">
                    <span class="brain-dot" aria-hidden="true"></span>
                    <span class="brain-txt">Reply</span>
                  </span>
                {:else if e.matchedKind === 'unknown'}
                  <span class="brain" data-kind="new" title="Sender not in the CRM yet">
                    <span class="brain-dot" aria-hidden="true"></span>
                    <span class="brain-txt">New</span>
                  </span>
                {/if}
                <!-- Compact keeps the subject as muted meta on the one line
                     it has — the spec's "name · quiet meta" pattern. -->
                {#if density === 'compact'}
                  <span class="ed-meta" class:strong={!e.read}>{e.subject || '(no subject)'}</span>
                {/if}
              </div>
              {#if density === 'comfy'}
                <div class="ed-line2">
                  <!-- Same direction glyph the SMS row uses: who spoke last. -->
                  {#if e.repliedAt}
                    <span class="dir out" title="You replied" aria-hidden="true"><Icon name="reply" size={11} /></span>
                  {/if}
                  <span class="ed-subject" class:strong={!e.read}>{e.subject || '(no subject)'}</span>
                  {#if e.snippet}<span class="ed-snippet">{e.snippet}</span>{/if}
                </div>
              {/if}
            </div>

            <!-- ZONE 3 — trailing. Fixed, right-aligned, tabular. -->
            <div class="ed-trail">
              <span class="ed-ts" data-tone={tone} title={tone ? 'Waiting for a reply · ' + fullTs(e.receivedAt) : fullTs(e.receivedAt)}>{ts(e.receivedAt)}</span>
              <span class="ed-marks">
                {#if e.attachments?.length || e.hasAttachments}<span class="ed-glyph" title="Has attachments"><Icon name="paperclip" size={10} /></span>{/if}
                {#if e.archived}<span class="ed-glyph" title="Archived"><Icon name="archive" size={10} /></span>{/if}
              </span>
            </div>

            <!-- ACCELERATORS — opaque overlay wearing the row's own fill, so
                 revealing it shifts nothing in the three zones. -->
            <div class="ed-acts" aria-hidden="true">
              <button
                class="ed-act"
                type="button"
                tabindex="-1"
                data-on={e.read ? 'false' : 'true'}
                title={(e.read ? 'Mark unread' : 'Mark read') + '  ·  U'}
                onclick={(ev) => { ev.stopPropagation(); accel('read', e); }}
                onpointerdown={(ev) => ev.stopPropagation()}
              >
                <Icon name={e.read ? 'eye-off' : 'eye'} size={12} />
              </button>
              <button
                class="ed-act"
                type="button"
                tabindex="-1"
                data-on={e.archived ? 'true' : 'false'}
                title={(e.archived ? 'Unarchive' : 'Archive') + '  ·  E'}
                onclick={(ev) => { ev.stopPropagation(); accel('archive', e); }}
                onpointerdown={(ev) => ev.stopPropagation()}
              >
                <Icon name="archive" size={12} />
              </button>
            </div>
          </div>
        </li>
      {/each}
      {#if emails.length === 0}
        <li class="ed-empty">
          <span class="ed-empty-ic" aria-hidden="true"><Icon name="mail" size={18} /></span>
          {#if comms.emailsLoadState === 'error'}
            <p class="ed-empty-title">Email didn't load</p>
            <p class="ed-empty-sub">The inbox couldn't be read just now. Check the connection and reload.</p>
          {:else if comms.emailsLoadState === 'ready'}
            <p class="ed-empty-title">{showArchived ? 'Nothing here' : 'No email yet'}</p>
            <p class="ed-empty-sub">Business Gmail flows in here once the bridge is running — see the guide.</p>
          {:else}
            <p class="ed-empty-title">Connecting…</p>
            <p class="ed-empty-sub">Reading the business inbox.</p>
          {/if}
        </li>
      {/if}
    </ul>

    <p class="ed-legend" aria-hidden="true">
      <span><kbd>j</kbd><kbd>k</kbd> move</span>
      <span><kbd>↵</kbd> open</span>
      <span><kbd>x</kbd> select</span>
      <span><kbd>u</kbd> unread</span>
      <span><kbd>e</kbd> archive</span>
    </p>
  </Panel>
  </div>

  <!-- ── Reader ── -->
  <div class="ed-cell ed-cell-read" inert={(isPhone && mobilePane === 'list') || undefined}>
  <Panel span={12} class="pane ed-read-pane">
    {#if selected}
      <!-- THE MAIL APP'S ORDER: a bar (back · tools), the subject as the
           title, then who it's from, then the doors to their record. The
           subject used to sit beside the tools — three lines on a phone —
           over a stack of "· address · time · name → · Texts →". -->
      <header class="edr-head">
        <div class="edr-bar">
          <button class="edr-back" type="button" aria-label="Back to email list" onclick={() => mobilePane = 'list'}>
            <Icon name="arrow-left" size={16} />
          </button>
          <div class="edr-acts">
            {#if selected.gmailThreadId}
              <button class="ic-btn" type="button" title="Open the original in Gmail" aria-label="Open the original in Gmail" onclick={() => openOriginal(selected)}>
                <Icon name="external" size={14} />
              </button>
            {/if}
            <button class="ic-btn" type="button" title={selected.read ? 'Mark unread  ·  U' : 'Mark read  ·  U'} aria-label={selected.read ? 'Mark unread' : 'Mark read'} onclick={() => toggleRead(selected)}>
              <Icon name={selected.read ? 'eye-off' : 'eye'} size={14} />
            </button>
            <button class="ic-btn" class:on={selected.archived} type="button" title={selected.archived ? 'Unarchive  ·  E' : 'Archive  ·  E'} aria-label={selected.archived ? 'Unarchive' : 'Archive'} onclick={() => toggleArchive(selected)}>
              <Icon name="archive" size={14} />
            </button>
          </div>
        </div>
        <h3 class="edr-subject">{selected.subject || '(no subject)'}</h3>
        <div class="edr-sender">
          <span class="edr-avatar" data-kind={selected.matchedKind || 'unknown'}>
            {initials(selected.fromName || selected.fromEmail)}
          </span>
          <div class="edr-id">
            <p class="edr-name">
              <strong>{selected.fromName || selected.fromEmail}</strong>
              {#if selected.fromName}<span class="edr-addr">{selected.fromEmail}</span>{/if}
            </p>
            <p class="edr-meta">
              {#if selected.receivedAt}<span class="edr-when">{fullTs(selected.receivedAt)}</span>{/if}
              {#if selected.repliedAt}
                <span class="edr-replied"><span class="edr-dot" aria-hidden="true"></span>replied {ts(selected.repliedAt)}</span>
              {/if}
            </p>
          </div>
        </div>
        {#if selected.matchedName || selectedThread || selectedPhone}
          <div class="edr-links">
            {#if selected.matchedName}
              <button class="edr-link" type="button" onclick={() => selected.matchedKind === 'client' ? openClient(selected.matchedId) : openLead(selected.matchedId)}>
                <Icon name={selected.matchedKind === 'client' ? 'client' : 'leads'} size={11} /> {selected.matchedName}
              </button>
            {/if}
            {#if selectedThread}
              <button class="edr-link" type="button" title="Open the text thread with this person" onclick={() => openThread(selectedThread.id)}>
                <Icon name="messages" size={11} /> Texts · {ts(selectedThread.lastMsgAt)}
              </button>
            {:else if selectedPhone}
              <button class="edr-link" type="button" disabled={threadBusy} title="Start a text thread with this person" onclick={openTextThread}>
                <Icon name="messages" size={11} /> Text them
              </button>
            {/if}
          </div>
        {/if}
      </header>

      {#if !dismissed.has(selected.id) && (deposit || suggestion || draftedReply || selected.matchedKind === 'unknown' || selectedUnpaid)}
        <!-- The intelligence strip — ConversationPane's, verb for verb: one
             cobalt mark, the read in plain ink, actions in one chip
             vocabulary, a dismiss on the right. -->
        <div class="suggest" role="status">
          <span class="suggest-eye"><Icon name={deposit || (!suggestion && selectedUnpaid) ? 'dollar' : suggestion?.cand ? 'calendar' : (!suggestion && !draftedReply && selected.matchedKind === 'unknown') ? 'leads' : 'reply'} size={11} /></span>
          {#if deposit}
            <!-- Money leads. An e-transfer notification that also parses as a
                 payment question is still, first, a payment that arrived. -->
            <span class="suggest-text">
              {deposit.confidence === AUTO_SAFE ? 'An e-transfer that settles an invoice —' : 'An e-transfer arrived —'}
            </span>
            <!-- WHY the matcher read it that way, on screen for every bucket
                 including the auto-safe one. It was a `title` on the button,
                 which is a reason no phone can read: the one control in this
                 pane that writes money would have asked for a tap with its
                 evidence hidden behind a hover the device does not have. -->
            <span class="suggest-why">{deposit.why}</span>
          {:else if suggestion}
            <span class="suggest-text">{suggestText}</span>
          {:else if draftedReply}
            <span class="suggest-text">A reply is written —</span>
          {:else if selected.matchedKind === 'unknown'}
            <span class="suggest-text">Sender isn't in the book —</span>
          {:else if selectedUnpaid}
            <span class="suggest-text">They have an invoice open —</span>
          {/if}
          {#if deposit && deposit.confidence === AUTO_SAFE && deposit.match}
            <!-- The ONE bucket that is safe without reading it: the figure
                 matches to the cent and the sender is the name on the
                 invoice. Everything else states its reason and asks. -->
            <Button variant="primary" size="sm" loading={depositBusy} disabled={depositBusy} onclick={settleDeposit}>
              {#snippet icon()}<Icon name="invoices" size={11} />{/snippet}
              {#snippet children()}Mark #{deposit.match.num} paid · e-transfer{/snippet}
            </Button>
          {:else if deposit}
            {#if depositInvoice}
              <button class="suggest-act" type="button" onclick={() => openInvoice(depositInvoice.id)}>
                <Icon name="invoices" size={11} /> Open invoice #{depositInvoice.num}
              </button>
            {/if}
          {/if}
          {#if suggestion?.cand && selectedClient}
            <button class="suggest-act primary" type="button" onclick={() => bookFromEmail(suggestion.cand)}>
              <Icon name="jobs" size={11} /> Book {suggestion.cand.label}
            </button>
            <button class="suggest-act" type="button" onclick={() => replyConfirmBooking(selected, suggestion.cand)}>
              <Icon name="mail" size={11} /> Reply confirming
            </button>
          {:else if suggestion?.cand && selectedLead}
            <!-- A lead can't be booked from here (no client record yet) —
                 the same handoff the SMS lane makes. -->
            <button class="suggest-act primary" type="button" onclick={() => openLead(selected.matchedId)}>
              <Icon name="leads" size={11} /> Open lead to book {suggestion.cand.label}
            </button>
          {:else if suggestion?.kind === 'price'}
            <button class="suggest-act primary" type="button" onclick={() => replyQuoteRequest(selected)}>
              <Icon name="mail" size={11} /> Reply: what I need to price it
            </button>
          {/if}
          {#if draftedReply}
            <button class="suggest-act" class:primary={!suggestion?.cand && suggestion?.kind !== 'price'} type="button" title="Open a written reply in Gmail — you review and send" onclick={() => replyDraft(selected)}>
              <Icon name="reply" size={11} /> Draft reply
            </button>
          {/if}
          {#if selected.matchedKind === 'unknown'}
            <button class="suggest-act" type="button" onclick={() => saveAsLead(selected)}>
              <Icon name="leads" size={11} /> Save as lead
            </button>
          {/if}
          {#if selectedUnpaid}
            <button class="suggest-act" type="button" title="Curated reminder for invoice #{selectedUnpaid.num ?? selectedUnpaid.id}" onclick={() => replyInvoiceReminder(selected, selectedUnpaid)}>
              <Icon name="invoices" size={11} /> Invoice reminder · #{selectedUnpaid.num ?? selectedUnpaid.id}
            </button>
          {/if}
          <button class="suggest-x" type="button" title="Dismiss" aria-label="Dismiss suggestions" onclick={() => dismiss(selected.id)}>
            <Icon name="close" size={11} />
          </button>
        </div>
      {/if}

      {#if hasAttachments}
        <!-- The bridge forwards text only. When a doc DOES carry attachment
             metadata it renders here; either way the original is one tap
             away rather than the files silently not existing. -->
        <div class="edr-files">
          <span class="edr-files-ic" aria-hidden="true"><Icon name="paperclip" size={11} /></span>
          {#if attachments.length}
            <ul class="edr-file-list">
              {#each attachments as f, fi (f.name + fi)}
                <li class="edr-file">
                  <span class="edr-file-n">{f.name}</span>
                  {#if f.size}<span class="edr-file-s">{fileSize(f.size)}</span>{/if}
                </li>
              {/each}
            </ul>
          {:else}
            <span class="edr-files-note">This email came with attachments.</span>
          {/if}
          {#if selected.gmailThreadId}
            <button class="edr-file-open" type="button" onclick={() => openOriginal(selected)}>
              Open in Gmail to download <Icon name="external" size={10} />
            </button>
          {:else}
            <span class="edr-files-note dim">Open it in the business inbox to download.</span>
          {/if}
        </div>
      {/if}

      <div class="edr-body">
        <div class="edr-prose">
          {#each highlightSegments(readerBody.main, parsedBody(selected)) as s, si (si)}{#if s.hit}<mark class="sched-hit" title="Scheduling language the brain read">{s.text}</mark>{:else}{s.text}{/if}{/each}
        </div>

        {#if truncated}
          <p class="edr-cut">
            Only the first 8,000 characters came through the bridge.
            {#if selected.gmailThreadId}
              <button class="edr-inline-link" type="button" onclick={() => openOriginal(selected)}>Read the rest in Gmail</button>
            {/if}
          </p>
        {/if}

        {#if readerBody.quoted}
          <!-- The chain collapses. It's context for the message, not the
               message — and a reply that quotes six rounds should never be
               the tallest thing on screen. -->
          <button
            class="edr-quote-toggle"
            type="button"
            aria-expanded={showQuoted}
            onclick={() => quotedOpenId = showQuoted ? null : selected.id}
          >
            <span class="edr-quote-dots" aria-hidden="true">···</span>
            {showQuoted ? 'Hide quoted reply chain' : 'Show quoted reply chain'}
            <Icon name={showQuoted ? 'chevron-up' : 'chevron-down'} size={11} />
          </button>
          {#if showQuoted}
            <div class="edr-quoted">{readerBody.quoted}</div>
          {/if}
        {/if}
      </div>

      <footer class="edr-actions">
        <Button variant="primary" size="md" onclick={() => reply(selected)}>
          {#snippet icon()}<Icon name="mail" size={13} />{/snippet}
          {#snippet children()}Reply in Gmail{/snippet}
        </Button>
        {#if selectedClient}
          <Button variant="secondary" size="md" onclick={() => bookFromEmail(suggestion?.cand)}>
            {#snippet icon()}<Icon name="jobs" size={13} />{/snippet}
            {#snippet children()}Book job{/snippet}
          </Button>
        {/if}
        <span class="edr-note">Replies send from Gmail under the business account.</span>
      </footer>
    {:else}
      <div class="edr-empty">
        <Icon name="mail" size={30} />
        <!-- A state, not a product name. The SMS lane's empty panes say what
             is true right now ("No email yet"), and a pane that announces the
             feature it belongs to tells a person nothing they cannot see. -->
        <h3>{showArchived ? 'Nothing here' : 'No email yet'}</h3>
        <p>New business email lands here, matched to clients and leads, with dates parsed into one-tap bookings.</p>
      </div>
    {/if}
  </Panel>
  </div>
</div>

<QuickScheduleModal
  bind:open={qsOpen}
  clientId={selectedClient?.id ?? null}
  suggestedTotal={Number(selectedClient?.total) || 0}
  suggestedService={selectedClient?.service || ''}
  suggestedDate={qsDate}
  suggestedTime={qsTime}
  title="Book from email"
  subtitle="Date pulled from their email — adjust anything before saving."
/>

<style>
  .ed {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(300px, 380px) minmax(0, 1fr);
    gap: var(--s-4);
    padding: var(--s-4) var(--s-6) var(--s-5);
  }
  /* Each pane lives in its own cell so the phone layout can stack, park and
     drag them the way the SMS deck does. */
  .ed-cell { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  :global(.ed-list-pane), :global(.ed-read-pane) {
    flex: 1;
    min-height: 0;
    padding: var(--s-4) !important;
  }
  /* Hairline-ruled pane header — same rule the SMS inbox uses. */
  :global(.ed-list-pane .panel-head) {
    align-items: center;
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
  }
  /* The list pane no longer scrolls as a whole — the rows do, so the header,
     the bulk bar and the legend stay put while 200 emails run past. */
  :global(.ed-list-pane .panel-body) { flex: 1; min-height: 0; gap: var(--s-2); }
  /* Same for the reader: head, strip and actions are pinned, only the
     message scrolls (ConversationPane's exact arrangement). */
  :global(.ed-read-pane) { overflow: hidden; }
  :global(.ed-read-pane .panel-body) {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    gap: var(--s-3);
  }

  /* ───────── Pane header — identical vocabulary to the SMS inbox ───────── */
  .edl-id { display: inline-flex; align-items: baseline; gap: 7px; min-width: 0; }
  .edl-folder { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); white-space: nowrap; }
  .edl-count {
    font-size: var(--t-label); color: var(--ink-3); font-weight: 500;
    white-space: nowrap;
    font-variant-numeric: tabular-nums; font-feature-settings: "tnum";
  }
  /* Unread is attention, not failure — cobalt ink, no filled badge. */
  .edl-new {
    font-size: var(--t-label); font-weight: 600; color: var(--cwc-cobalt-2);
    white-space: nowrap;
    font-variant-numeric: tabular-nums; font-feature-settings: "tnum";
  }
  .edl-actions { display: inline-flex; align-items: center; gap: 2px; }
  .edl-tool {
    appearance: none;
    width: 28px; height: 28px;
    display: inline-flex; align-items: center; justify-content: center;
    background: transparent; border: none; border-radius: var(--r-md);
    color: var(--ink-3); cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .edl-tool:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); }
  .edl-tool:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .edl-tool.on { color: var(--cwc-cobalt-2); background: var(--accent-fill); }
  .edl-sort {
    appearance: none;
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--r-md);
    color: var(--ink-2);
    font: inherit; font-size: var(--t-label); font-weight: 500;
    padding: 5px 6px;
    height: 28px;
    cursor: pointer;
    color-scheme: light;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .edl-sort:hover { color: var(--ink-0); border-color: var(--line); }
  .edl-sort:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

  /* ───────── Bulk bar — same hairline command line as the SMS inbox. */
  .bulk-bar {
    display: flex; align-items: center; gap: var(--s-3); flex-wrap: wrap;
    padding: 7px 0 9px;
    border-bottom: 1px solid var(--line);
  }
  .bulk-count {
    font-size: var(--t-label); font-weight: 600; color: var(--cwc-cobalt-2);
    white-space: nowrap;
    font-variant-numeric: tabular-nums; font-feature-settings: "tnum";
  }
  .bulk-acts { display: inline-flex; gap: 2px; flex-wrap: wrap; margin-left: auto; }
  .bulk-btn {
    appearance: none; background: transparent; border: none;
    border-radius: var(--r-md);
    color: var(--ink-2); font: inherit; font-size: var(--t-label); font-weight: 500;
    padding: 4px 8px; cursor: pointer; white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .bulk-btn:hover { background: rgba(15, 23, 42, 0.072); color: var(--ink-0); }
  .bulk-btn:active:not(:disabled) { transition-duration: 0s; background: rgba(15, 23, 42, 0.156); color: var(--ink-0); }
  .bulk-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
  .bulk-btn.ghost { color: var(--ink-3); }
  /* Mid-flight: the verb you pressed keeps its fill and the rest of the bar
     dims, so the bar says WHICH bulk write is running rather than just going
     inert. The [data-busy] rule has to out-rank :disabled or the button you
     actually pressed would fade out with the others. */
  .bulk-btn:disabled { opacity: 0.4; cursor: default; }
  .bulk-btn[data-busy="true"] {
    opacity: 1;
    cursor: progress;
    background: rgba(15, 23, 42, 0.156);
    color: var(--ink-0);
  }

  /* ═══════════ Email rows ═══════════
     The SMS thread row, verbatim: three zones, hairline separators, a cobalt
     rail on the open row, an opaque accelerator overlay on hover/focus.
     No per-row card, no radius fighting the separators. */
  .ed-list {
    list-style: none; margin: 0; padding: 0;
    display: flex; flex-direction: column;
    overflow-y: auto;
    overscroll-behavior-y: contain;
    flex: 1; min-height: 0;
    scroll-padding-block: 8px;
  }
  .ed-list > li + li { border-top: 1px solid var(--line); }
  .ed-row {
    position: relative;
    display: grid;
    /* Zone 3 carries the same 50px floor as the SMS row, so times stack into
       one column across both lanes. */
    grid-template-columns: 14px 34px minmax(0, 1fr) minmax(50px, max-content);
    column-gap: 10px;
    align-items: center;
    padding: 11px 4px 11px 10px;
    cursor: pointer;
    text-align: left;
    --kind: var(--ink-3);
    --row-fill: transparent;
    background: var(--row-fill);
    transition: background var(--d-fast) var(--ease-out);
    min-width: 0;
  }
  .ed-row[data-kind="client"]  { --kind: var(--cwc-cobalt-2); }
  .ed-row[data-kind="lead"]    { --kind: var(--amber); }
  .ed-row[data-kind="unknown"] { --kind: var(--ink-2); }
  @media (hover: hover) {
    .ed-row:hover { --row-fill: rgba(15, 23, 42, 0.042); }
    .ed-row.active:hover { --row-fill: rgba(15, 23, 42, 0.084); }
  }
  /* PRESSED BELONGS TO THE POINTER, NOT TO THE VIEWPORT.
     This pair used to live inside `@media (max-width: 900px)`, which meant a
     touch screen WIDER than 900 — iPad in landscape, any touchscreen laptop —
     got the hover rule (which never fires without a mouse) and no press rule
     at all. A finger on a 60px inbox row then had exactly one piece of
     feedback: app.css's global `opacity: 0.85` applied to the whole row,
     which on a full-bleed row reads as the list flickering, not as a press.
     Unconditional here: a mouse press deserves the same beat a thumb does. */
  .ed-row:active { --row-fill: rgba(15, 23, 42, 0.09); }
  .ed-row.selected:active { --row-fill: var(--accent-fill); }
  .ed-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .ed-row.active { --row-fill: rgba(15, 23, 42, 0.066); }
  .ed-row.active .ed-rail { background: var(--cwc-cobalt); }
  .ed-row.active .ed-from { color: var(--ink-0); }
  .ed-row.selected,
  .ed-row.selected:hover { --row-fill: var(--accent-fill); }
  .ed-row.selected .ed-rail { background: var(--cwc-cobalt-2); }
  .ed-rail {
    position: absolute;
    left: 0; top: 7px; bottom: 7px;
    width: 2px;
    border-radius: 2px;
    background: transparent;
    transition: background var(--d-fast) var(--ease-out);
  }
  .ed-check {
    width: 14px; height: 14px;
    accent-color: var(--accent);
    cursor: pointer;
    opacity: 0;
    /* AN INVISIBLE CONTROL THAT STILL TAKES YOUR TAP IS A TRAP.
       opacity: 0 hides a box; it does NOT stop it receiving pointer events.
       On a phone this column stays in the grid at 22px wide (see the touch
       block), so tapping the left edge of any email row toggled its selection
       with no control visible there at all — the row would just go selected
       and the reader would not open. Hiding it for real means pointer-events
       off too; every reveal below turns them back on in the same rule. */
    pointer-events: none;
    transition: opacity var(--d-fast) var(--ease-out);
  }
  .ed-row:hover .ed-check,
  .ed-row:focus-visible .ed-check,
  .ed-list.picking .ed-check,
  .ed-row.selected .ed-check { opacity: 1; pointer-events: auto; }
  /* A native checkbox is not in app.css's :active opacity list and
     accent-color paints its own box, so a tick had no press beat at all.
     A ring on the box is the one thing that reads at 14px without moving it. */
  .ed-check:active { transition-duration: 0s; box-shadow: 0 0 0 3px var(--accent-fill); }
  .ed-avatar {
    position: relative;
    width: 34px; height: 34px; border-radius: var(--r-md);
    display: inline-flex; align-items: center; justify-content: center;
    font-size: var(--t-xs); font-weight: 600;
    background: rgba(15, 23, 42, 0.054);
    border: 1px solid var(--line);
    color: var(--kind);
    flex: none;
  }
  .ed-avatar-dot {
    position: absolute;
    top: -3px; right: -3px;
    width: 8px; height: 8px;
    border-radius: 50%;
    background: var(--cwc-cobalt);
    border: 2px solid var(--panel-fill);
  }

  /* ── Zone 2: facts. Every child carries a truncation rail. ── */
  .ed-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .ed-line1 { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .ed-from {
    flex: 1 1 auto; min-width: 0;
    font-size: var(--t-sm); font-weight: 500; color: var(--ink-1);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .ed-row.unread .ed-from { font-weight: 600; color: var(--ink-0); }
  .ed-line2 { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .dir { display: inline-flex; flex-shrink: 0; color: var(--ink-3); }
  .dir.in { color: var(--ink-2); }
  /* The subject is the payload; the snippet is quiet meta beside it. Both
     truncate — the snippet gives way first. */
  .ed-subject {
    flex: 0 1 auto; min-width: 0; max-width: 100%;
    font-size: var(--t-sm); font-weight: 500; color: var(--ink-2);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .ed-subject.strong { color: var(--ink-0); font-weight: 600; }
  .ed-snippet {
    flex: 1 1 0; min-width: 0;
    font-size: var(--t-label); font-weight: 500; color: var(--ink-3);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .ed-snippet::before { content: '· '; }
  /* Compact: the subject rides line 1 as muted meta after the name. */
  .ed-meta {
    flex: 0 1 auto; min-width: 0;
    font-size: var(--t-label); font-weight: 500; color: var(--ink-3);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .ed-meta.strong { color: var(--ink-2); }
  .ed-meta::before { content: '· '; }

  /* The brain read — ThreadList's chip, tone map included. One read per row,
     never a chip stack; the tone lives in the dot, the label stays ink. */
  .brain {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 58%;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-2);
    --tone: var(--cwc-cobalt-2);
  }
  .brain-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--tone);
    flex: none;
  }
  .brain-txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .brain-note {
    width: 5px; height: 5px;
    border-radius: 50%;
    background: var(--ink-2);
    display: inline-block;
    flex: none;
  }
  .brain[data-kind="reschedule"],
  .brain[data-kind="cancel"]    { --tone: var(--amber); }
  .brain[data-kind="eta"]       { --tone: var(--amber); }
  .brain[data-kind="price"]     { --tone: var(--amber); }
  .brain[data-kind="referral"]  { --tone: var(--amber); }
  .brain[data-kind="complaint"] { --tone: var(--red); }
  .brain[data-kind="damage"]    { --tone: var(--red); }
  .brain[data-kind="reply"]     { --tone: var(--red); }
  .brain[data-kind="payment"]   { --tone: var(--green); }
  .brain[data-kind="praise"]    { --tone: var(--green); }
  .brain[data-kind="new"]       { --tone: var(--ink-3); }
  /* The second ask whispers — ThreadList's `.brain-2`, same numbers. It keeps
     its tone dot (that is the signal) and gives up the ink and 1px of dot, so
     the row still carries exactly one loud read. The 3px is the air two
     boxless marks need to stop reading as one phrase. */
  /* `.brain.brain-2` — one class of extra weight, so the phone block's
     `.brain { max-width: 52% }` can never hand the whisper the loud read's
     cap, `:has()` or no `:has()`. */
  .brain.brain-2 {
    max-width: 34%;
    margin-left: 3px;
    color: var(--ink-3);
    font-weight: 500;
  }
  .brain-2 .brain-dot { width: 5px; height: 5px; }
  .ed-line1:has(.brain-2) .brain { max-width: 40%; }
  .ed-line1:has(.brain-2) .brain-2 { max-width: 34%; }
  .brain[data-kind="damage"]:not(.brain-2) .brain-txt,
  .brain.urgent .brain-txt { color: var(--ink-0); font-weight: 600; }
  .brain.urgent .brain-dot { animation: brainPulse 1.8s ease-in-out 3; }
  @keyframes brainPulse { 0%,100% { opacity: 1; } 50% { opacity: 0.35; } }

  /* ── Zone 3: trailing. Fixed, right-aligned, never wraps. ── */
  .ed-trail {
    flex: none;
    display: flex; flex-direction: column; align-items: flex-end;
    gap: 4px;
    padding-left: 4px;
  }
  .ed-ts {
    font-size: var(--t-label); font-weight: 500; color: var(--ink-3);
    white-space: nowrap;
    font-variant-numeric: tabular-nums; font-feature-settings: "tnum";
  }
  /* Waiting-for-a-reply urgency: the time itself carries the tone, exactly
     as the SMS reply radar does. No pill. */
  .ed-ts[data-tone="amber"] { color: var(--ink-0); font-weight: 600; }
  .ed-ts[data-tone="red"] { color: var(--ink-0); font-weight: 600; }
  .ed-marks { display: inline-flex; align-items: center; gap: 5px; min-height: 14px; }
  .ed-glyph { color: var(--ink-3); display: inline-flex; }

  /* ── Accelerator rail — opaque backing flooded with the row's own fill, so
        it wears the exact colour of what it covers. No gradient mask. ── */
  .ed-acts {
    position: absolute;
    top: 4px; bottom: 4px; right: 3px;
    display: flex; align-items: center; gap: 1px;
    padding-left: 12px;
    border-radius: var(--r-md);
    background: var(--panel-fill);
    box-shadow: inset 0 0 0 999px var(--row-fill);
    opacity: 0;
    visibility: hidden;
    transition: opacity var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .ed-row:hover .ed-acts { opacity: 1; visibility: visible; }
  }
  .ed-row:focus-visible .ed-acts { opacity: 1; visibility: visible; }
  .ed-list.picking .ed-acts { display: none; }
  .ed-act {
    appearance: none;
    width: 26px; height: 26px;
    display: inline-flex; align-items: center; justify-content: center;
    background: transparent; border: none; border-radius: var(--r-sm);
    color: var(--ink-3); cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .ed-act:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.096); }
  .ed-act[data-on="true"] { color: var(--cwc-cobalt-2); }

  /* Compact density — one line, trailing collapses to a single row. */
  .ed-list.compact .ed-row {
    padding: 7px 4px 7px 10px;
    grid-template-columns: 14px 26px minmax(0, 1fr) minmax(50px, max-content);
  }
  .ed-list.compact .ed-avatar { width: 26px; height: 26px; font-size: var(--t-xs); border-radius: var(--r-sm); }
  .ed-list.compact .ed-trail { flex-direction: row; align-items: center; gap: 7px; }
  .ed-list.compact .ed-acts { top: 2px; bottom: 2px; }
  .ed-list.compact .ed-act { width: 24px; height: 24px; }

  /* ───────── Keyboard legend — only while the list holds focus ───────── */
  .ed-legend {
    display: none;
    align-items: center; flex-wrap: wrap;
    gap: 4px 12px;
    margin: 0;
    padding-top: var(--s-2);
    border-top: 1px solid var(--line);
    font-size: var(--t-xs); font-weight: 500; color: var(--ink-3);
  }
  /* :focus-visible only — a mouse click must not make the panel jump. */
  .ed-list:has(:focus-visible) + .ed-legend { display: flex; }
  .ed-legend span { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
  .ed-legend kbd {
    font: inherit; font-size: var(--t-xs); font-weight: 600;
    color: var(--ink-2);
    background: rgba(15, 23, 42, 0.06);
    border: 1px solid var(--line);
    border-radius: 4px;
    padding: 0 4px;
    min-width: 15px;
    text-align: center;
  }

  /* ───────── Empty state — same shape as the SMS inbox ───────── */
  .ed-empty {
    display: flex; flex-direction: column; align-items: center;
    gap: var(--s-2);
    padding: var(--s-8) var(--s-4);
    color: var(--ink-2); text-align: center;
  }
  .ed-empty-ic {
    display: inline-flex; align-items: center; justify-content: center;
    color: var(--ink-3); opacity: 0.7; margin-bottom: 2px;
  }
  .ed-empty-title { font-size: var(--t-sm); font-weight: 600; color: var(--ink-0); margin: 0; }
  .ed-empty-sub { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); max-width: 240px; margin: 0; line-height: 1.5; }
  .dim { color: var(--ink-3); font-size: var(--t-label); font-weight: 500; }

  /* ═══════════ Reader ═══════════ */
  .edr-head {
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    padding-bottom: var(--s-3);
    border-bottom: 1px solid var(--line);
    flex: none;
  }
  .edr-bar { display: flex; align-items: center; justify-content: space-between; gap: var(--s-2); }
  .edr-bar .edr-acts { margin-left: auto; }
  .edr-sender { display: flex; align-items: center; gap: var(--s-2); min-width: 0; }
  .edr-id { min-width: 0; flex: 1; }
  .edr-name { margin: 0; display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; font-size: var(--t-sm); color: var(--ink-1); }
  .edr-name strong { font-weight: 600; color: var(--ink-0); }
  .edr-addr { font-size: var(--t-xs); color: var(--ink-3); overflow-wrap: anywhere; }
  .edr-meta { margin: 2px 0 0; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: var(--t-xs); color: var(--ink-3); }
  .edr-links { display: flex; flex-wrap: wrap; gap: 6px; }
  .edr-links .edr-link {
    min-height: 32px; padding: 0 10px; border-radius: var(--r-pill);
    border: 1px solid var(--line-2); color: var(--ink-1);
  }
  /* Sender identity badge — the conversation header's avatar, same kind
     tinting, so the two readers open the same way. */
  .edr-avatar {
    width: 38px; height: 38px;
    border-radius: var(--r-sm);
    display: inline-flex; align-items: center; justify-content: center;
    font-weight: 600; font-size: var(--t-label);
    flex-shrink: 0;
    --kind: var(--ink-3);
    color: var(--kind);
    background: color-mix(in srgb, var(--kind) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--kind) 28%, transparent);
  }
  .edr-avatar[data-kind="client"]  { --kind: var(--cwc-cobalt-2); }
  .edr-avatar[data-kind="lead"]    { --kind: var(--amber); }
  .edr-avatar[data-kind="unknown"] { --kind: var(--ink-2); }
  /* Mobile-only back to the list (44px touch target). */
  .edr-back {
    display: none;
    align-items: center;
    justify-content: center;
    width: 44px; height: 44px;
    background: var(--bg-3);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-1);
    cursor: pointer;
    flex-shrink: 0;
  }
  .edr-back:active { background: var(--bg-2); }
  .edr-subject {
    margin: 0 0 4px;
    font-family: var(--font-display);
    font-size: var(--t-lg); font-weight: 600; letter-spacing: -.008em;
    color: var(--ink-0);
  }
  /* Identity line: atoms separated by a rendered separator, so a wrap
     happens BETWEEN facts and never inside "Jun 2 · 3:42 p.m." */
  .edr-link {
    appearance: none; background: none; border: none; padding: 0;
    color: var(--ink-2); font: inherit; font-size: var(--t-label); font-weight: 500;
    cursor: pointer; display: inline-flex; align-items: center; gap: 4px;
    white-space: nowrap;
    transition: color var(--d-fast) var(--ease-out);
  }
  .edr-link:hover { color: var(--cwc-cobalt-2); }
  .edr-link:disabled { color: var(--ink-3); cursor: default; }
  .edr-when { color: var(--ink-3); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .edr-replied {
    display: inline-flex; align-items: center; gap: 5px;
    color: var(--ink-2); font-weight: 500; white-space: nowrap;
  }
  /* A real element, not a pseudo: the separator rule above already owns
     ::before on every child of .edr-from, and two rules fighting for one
     pseudo-element is a bug waiting for a refactor. */
  .edr-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--green); flex: none;
  }

  /* Reader tools — the conversation header's icon rail, same 32px ghosts. */
  .edr-acts { display: inline-flex; align-items: center; gap: 2px; flex: none; }
  .ic-btn {
    appearance: none;
    width: 32px; height: 32px;
    display: inline-flex; align-items: center; justify-content: center;
    background: transparent; border: none; border-radius: var(--r-md);
    color: var(--ink-3); cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .ic-btn:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); }
  }
  .ic-btn.on { color: var(--cwc-cobalt-2); background: rgba(15, 23, 42, 0.06); }
  .ic-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

  /* The intelligence strip — same quiet band as the SMS conversation: a
     cobalt mark, the read in plain ink, actions in one chip vocabulary,
     ruled off below. No tinted panel, no filled CTA. */
  .suggest {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
    padding: 0 2px var(--s-3);
    border-bottom: 1px solid var(--line);
    flex: none;
    animation: suggestIn 240ms var(--ease-out);
  }
  @keyframes suggestIn { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: translateY(0); } }
  .suggest-eye { color: var(--cwc-cobalt-2); display: inline-flex; flex: none; }
  .suggest-text { font-size: var(--t-sm); color: var(--ink-1); font-weight: 500; min-width: 0; }
  /* Provenance: WHY the matcher read it that way. Wraps — a reason that
     truncates is a reason nobody can act on. */
  .suggest-why { font-size: var(--t-xs); color: var(--ink-3); font-weight: 500; min-width: 0; line-height: 1.45; }
  .suggest-act {
    appearance: none; display: inline-flex; align-items: center; gap: 6px;
    background: transparent;
    border: 1px solid var(--line); color: var(--ink-2);
    padding: 5px 11px; border-radius: var(--r-md);
    font: inherit; font-size: var(--t-label); font-weight: 500; cursor: pointer;
    white-space: nowrap;   /* one-tap chips are atomic units */
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .suggest-act:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); border-color: var(--line-2); }
  .suggest-act.primary { color: var(--cwc-cobalt-2); border-color: var(--accent-edge); font-weight: 600; }
  .suggest-act.primary:hover { color: var(--cwc-cobalt-2); background: var(--accent-fill); border-color: var(--accent); }
  .suggest-x {
    appearance: none;
    margin-left: auto;
    background: none; border: none; padding: 4px;
    color: var(--ink-3); cursor: pointer;
    display: inline-flex; border-radius: var(--r-md);
    transition: color var(--d-fast) var(--ease-out);
  }
  .suggest-x:hover { color: var(--ink-0); }

  /* ── Attachments ── */
  .edr-files {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
    padding: 0 2px var(--s-3);
    border-bottom: 1px solid var(--line);
    flex: none;
    font-size: var(--t-label); font-weight: 500; color: var(--ink-2);
  }
  .edr-files-ic { color: var(--ink-3); display: inline-flex; flex: none; }
  .edr-files-note { color: var(--ink-2); }
  .edr-file-list { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
  .edr-file {
    display: inline-flex; align-items: baseline; gap: 6px;
    max-width: 100%;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    padding: 4px 9px;
  }
  .edr-file-n { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-1); }
  .edr-file-s {
    color: var(--ink-3); font-size: var(--t-xs); white-space: nowrap;
    font-variant-numeric: tabular-nums; font-feature-settings: "tnum";
  }
  .edr-file-open {
    appearance: none; background: none; border: none; padding: 0;
    margin-left: auto;
    color: var(--cwc-cobalt-2); font: inherit; font-size: var(--t-label); font-weight: 500;
    cursor: pointer; display: inline-flex; align-items: center; gap: 5px; white-space: nowrap;
  }
  .edr-file-open:hover { text-decoration: underline; }

  /* ── The message ──
     Only this scrolls. A measure cap is the whole difference between an
     email that reads and one that runs 160 characters across a wide pane. */
  .edr-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior-y: contain;
    padding: var(--s-1) 0 var(--s-3);
  }
  .edr-prose {
    max-width: 68ch;
    font-size: var(--t-sm);
    line-height: 1.75;
    color: var(--ink-1);
    white-space: pre-wrap;
    overflow-wrap: break-word;
  }
  .edr-prose mark.sched-hit {
    background: color-mix(in srgb, var(--cwc-cobalt-2) 16%, transparent);
    color: inherit;
    border-radius: 4px;
    padding: 0 3px;
    box-shadow: inset 0 -1px 0 color-mix(in srgb, var(--cwc-cobalt-2) 45%, transparent);
  }
  .edr-cut {
    max-width: 68ch;
    margin: var(--s-3) 0 0;
    padding-top: var(--s-2);
    border-top: 1px solid var(--line);
    font-size: var(--t-label); font-weight: 500; color: var(--ink-3); line-height: 1.5;
  }
  .edr-inline-link {
    appearance: none; background: none; border: none; padding: 0;
    color: var(--cwc-cobalt-2); font: inherit; font-size: var(--t-label); font-weight: 500;
    cursor: pointer;
  }
  .edr-inline-link:hover { text-decoration: underline; }

  /* ═══ RINGS THE READING PANE WAS EATING ══════════════════════════════
     `.ed-read-pane` and its `.panel-body` are both `overflow: hidden`, and
     the house ring draws at outline-offset: 2px — i.e. OUTSIDE the element.
     Six controls in this pane had no ring of their own and so fell back to
     that global one, which the pane then sliced off: the suggestion chips
     (Save as lead, Reply, Book…), the chip-strip dismiss, the jump to the
     matched client/lead, the phone back button, the attachment opener and
     the show-full-message link. Two of them (.suggest-x, .edr-file-open) sit
     at `margin-left: auto`, i.e. flush against the very edge that clips.
     Drawing inward keeps the whole ring inside the box. Grouped in one place
     so the next control added to this pane has an obvious rule to join.
     ALSO the press beat: these are all borderless text/glyph buttons, so the
     global 0.85 opacity dip is the only thing that ever answered a finger.
     An underline plus full ink is what a link-shaped control can do without
     moving, and it lands on contact. */
  .suggest-act:focus-visible,
  .suggest-x:focus-visible,
  .edr-link:focus-visible,
  .edr-back:focus-visible,
  .edr-file-open:focus-visible,
  .edr-inline-link:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
    border-radius: var(--r-sm);
  }
  .edr-link:active,
  .edr-file-open:active,
  .edr-inline-link:active { color: var(--ink-0); text-decoration: underline; }
  /* Touch floor for the three link-shaped controls in this pane. They are
     `padding: 0` inline text at 11.5px — roughly 15px tall — and the phone
     block below never bumped them, so the jump-to-record, the attachment
     opener and the show-full-message link were all a third of a fingertip on
     every device. The halo grows the hit box without moving the text, the
     same pattern .ts-clear and .know-x use. */
  .edr-link, .edr-file-open, .edr-inline-link { position: relative; }
  .edr-link::after,
  .edr-file-open::after,
  .edr-inline-link::after {
    content: '';
    position: absolute;
    left: 0; right: 0;
    top: 50%;
    height: 44px;
    transform: translateY(-50%);
  }

  /* The quoted chain — one quiet control, collapsed by default. */
  .edr-quote-toggle {
    appearance: none;
    display: inline-flex; align-items: center; gap: 7px;
    margin-top: var(--s-3);
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-3);
    font: inherit; font-size: var(--t-label); font-weight: 500;
    padding: 5px 10px;
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .edr-quote-toggle:hover { color: var(--ink-1); border-color: var(--line-2); }
  .edr-quote-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .edr-quote-dots { letter-spacing: 1px; }
  .edr-quoted {
    max-width: 68ch;
    margin-top: var(--s-3);
    padding-left: var(--s-3);
    border-left: 2px solid var(--line-2);
    font-size: var(--t-sm);
    line-height: 1.7;
    color: var(--ink-3);
    white-space: pre-wrap;
    overflow-wrap: break-word;
  }

  .edr-actions {
    display: flex; align-items: center; gap: var(--s-2); flex-wrap: wrap;
    padding-top: var(--s-3);
    border-top: 1px solid var(--line);
    flex: none;
  }
  .edr-note { font-size: var(--t-label); font-weight: 500; color: var(--ink-3); margin-left: auto; }

  .edr-empty {
    flex: 1;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: var(--s-2); color: var(--ink-3); text-align: center;
  }
  .edr-empty h3 {
    font-family: var(--font-display);
    font-size: var(--t-md); font-weight: 600; letter-spacing: -.008em;
    color: var(--ink-0); margin: 0;
  }
  .edr-empty p { max-width: 360px; font-size: var(--t-sm); font-weight: 500; margin: 0; line-height: 1.5; }

  @media (max-width: 900px) {
    .ed-list {
    /* ═══ THE FAB RUNWAY ═════════════════════════════════════════════
       Two cobalt discs float over the bottom-right of every screen — the
       quick-add FAB and the assistant — and they re-base off the tab-bar
       clearance formula on this exact band, which puts them ON TOP of the
       last ~136px of this scroller. Measured on a real 375x812 phone: the
       final rows sit under them and their per-row actions cannot be pressed
       AT ALL. There is nothing to discover here — the row looks normal, the
       tap just goes to the FAB instead, so the operator concludes the row is
       broken.
       The list already ends above the tab bar, so the discs sit 12px and
       80px up from ITS bottom edge; 148px is the taller disc's top plus one
       step of air, i.e. enough runway to scroll any row clear of both. It is
       padding, not margin: the separator hairlines stop at the last real row
       instead of ruling off a band of nothing. */
    padding-bottom: calc(56px + 56px + var(--s-3) * 3);
    }
    /* ── Phone: the SMS deck's physics, verbatim ──
       Both screens live in the same grid cell, stacked. The parked one is
       clipped and inert; the live one carries no transform at rest.
       --pane-t is the transition duration: the swipe action drops it to 0s
       while a finger is down so the pane tracks the touch. */
    .ed {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr);
      padding: var(--s-3) 0 var(--s-4);
      gap: 0;
      position: relative;
      overflow-x: clip;
    }
    .ed-cell {
      grid-area: 1 / 1;
      padding: 0 var(--s-4);
      background: var(--bg-0);
      transition: transform var(--pane-t, var(--d-norm)) var(--ease-out);
    }
    .ed-cell-list { z-index: 1; }
    .ed-cell-read { z-index: 2; }
    .ed[data-mobile-pane="list"] .ed-cell-read {
      transform: translateX(100%);
      pointer-events: none;
    }
    /* The list rests a short parallax step behind the reader — the depth cue
       that makes the edge-drag pop read as "coming back". */
    .ed[data-mobile-pane="reader"] .ed-cell-list {
      transform: translateX(calc(-22% + var(--swipe, 0) * 22%));
      pointer-events: none;
    }
    /* Deliberately NO var() fallback: with --swipe unset this declaration is
       invalid at computed-value time and resolves to `none`, so the resting
       pane carries no transform at all. */
    .ed[data-mobile-pane="reader"] .ed-cell-read {
      transform: translateX(calc(var(--swipe) * 100%));
    }
    .edr-back { display: inline-flex; }
    /* Touch targets — 44px tools + one-tap chips. */
    .edl-tool { width: 44px; height: 44px; }
    .edl-sort { height: 44px; }
    .ic-btn { width: 44px; height: 44px; }
    .suggest-act { min-height: 44px; }
    .suggest-x { width: 44px; height: 44px; align-items: center; justify-content: center; padding: 0; }
    .edr-quote-toggle { min-height: 44px; }
    /* Touch rows — 60px comfortable tier; the checkbox holds its column at
       all times so turning selection on shifts nothing. */
    .ed-row {
      min-height: 60px;
      padding: 10px 4px 10px 12px;
      column-gap: 11px;
      grid-template-columns: 22px 36px minmax(0, 1fr) minmax(48px, max-content);
      -webkit-user-select: none;
      user-select: none;
      -webkit-touch-callout: none;
      -webkit-tap-highlight-color: transparent;
    }
    /* The system tap flash is suppressed, so the row supplies its own.
       (The :active pair itself now lives OUTSIDE this query — see the note
       beside it near .ed-row's base rule. It stayed here for a while and the
       result was that a touch screen wider than 900px — iPad landscape, any
       touch laptop — had neither the hover fill nor the press fill, so a
       finger on a 60px row got nothing but the global opacity flicker.) */
    .ed-list.compact .ed-row { min-height: 44px; grid-template-columns: 22px 28px minmax(0, 1fr) minmax(48px, max-content); }
    .ed-check { width: 22px; height: 22px; opacity: 0; }
    .ed-list.picking .ed-check, .ed-row.selected .ed-check { opacity: 1; }
    .ed-avatar { width: 36px; height: 36px; }
    .brain { max-width: 52%; }
    /* Restated inside the query: the rule above is `.brain`, which the second
       chip also is — without these the phone would hand the whisper the same
       52% as the read it sits behind. */
    .ed-line1:has(.brain-2) .brain { max-width: 36%; }
    .ed-line1:has(.brain-2) .brain-2 { max-width: 30%; }
    /* No hover here — selection mode is the triage surface and the bulk bar
       rides the top of the pane so it stays in reach while scrolling. */
    .ed-acts { display: none; }
    /* THE SMS INBOX'S PHONE TREATMENT, here too. The pane was still a card
       inside the page (16px of padding a side), its header said "Email 2 ·
       2 new" under a folder button already saying "Email 2", and every row
       reserved a 22px checkbox lane that is empty outside selection mode —
       so names read "Wendy Lat…". */
    :global(.ed-list-pane) {
      padding: 0 !important;
      background: none !important;
      border: none !important;
      border-radius: 0 !important;
      box-shadow: none !important;
    }
    .edl-id { display: none; }
    .edl-tool[aria-label="Density"] { display: none; }
    .ed-row { grid-template-columns: 36px minmax(0, 1fr) minmax(48px, max-content); padding-left: 8px; }
    .ed-check { display: none; }
    .ed-list.picking .ed-row { grid-template-columns: 22px 36px minmax(0, 1fr) minmax(48px, max-content); }
    .ed-list.picking .ed-check { display: inline-flex; }
    .bulk-bar {
      position: sticky; top: 0; z-index: 3;
      row-gap: 4px;
      padding: 8px 0 9px;
      background: var(--panel-fill);
    }
    .bulk-btn { min-height: 44px; padding: 8px 12px; }
    .bulk-acts { gap: 0; }
    .ed-legend { display: none !important; }
    /* Momentum, and a hard stop at each scroller's own edges so a flick
       through the inbox never drags the pane behind it. */
    .ed-list, .edr-body {
      -webkit-overflow-scrolling: touch;
      overscroll-behavior-y: contain;
    }
    /* A long email must not push Reply off the bottom — the actions are the
       floor of the pane, the message scrolls above them. */
    .edr-note { flex-basis: 100%; margin-left: 0; }
    /* THE READER IS A PAGE ON A PHONE. Head, strip and actions were pinned
       and only the message scrolled — which left the email itself ~100px
       between a tall suggestion strip and the footer. Now the whole reader
       scrolls (subject, sender, the read, the message) and only the reply
       row stays pinned at the bottom. Not a card inside the page, either. */
    :global(.ed-read-pane) {
      padding: var(--s-2) 0 0 !important;
      background: none !important; border: none !important;
      border-radius: 0 !important; box-shadow: none !important;
    }
    :global(.ed-read-pane .panel-body) { overflow-y: auto; -webkit-overflow-scrolling: touch; overscroll-behavior-y: contain; }
    .edr-body { flex: none; overflow: visible; }
    .edr-actions { position: sticky; bottom: 0; z-index: 2; background: var(--bg-0); }
    .edr-subject { font-size: var(--t-xl); line-height: 1.2; }
    .edr-links .edr-link { min-height: 40px; }
    .edr-prose { font-size: var(--t-sm); }
  }
  @supports not (overflow-x: clip) {
    @media (max-width: 900px) { .ed { overflow-x: hidden; } }
  }

  @media (prefers-reduced-motion: reduce) {
    .ed-cell,
    .ed-row,
    .ed-rail,
    .ed-check,
    .ed-acts,
    .ed-act,
    .edl-tool,
    .edl-sort,
    .bulk-btn,
    .suggest-act,
    .suggest-x,
    .edr-quote-toggle,
    .ic-btn,
    .edr-link { transition: none; }
    .suggest { animation: none; }
    .brain.urgent .brain-dot { animation: none; }
  }
</style>
