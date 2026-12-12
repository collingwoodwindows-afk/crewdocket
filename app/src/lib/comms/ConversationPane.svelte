<script module>
  /* ─── Inbound MMS attachments: the pure half ──────────────────────────────
   * Exported from the module block so v2/scripts/inbound-media.test.mjs can
   * exercise it directly. Everything here is a plain function over a plain
   * message object — no runes, no store, no DOM — which is the only reason
   * the photo path has a suite at all.
   *
   * WHY THIS EXISTS. functions/index.js copies every inbound MMS attachment
   * into this business's own Storage bucket (functions/media-rehost.js) and
   * writes the durable tokened download URLs onto the message document as
   * `mediaUrls`, plus Twilio's `NumMedia` as `mediaCount`. For a long time no
   * screen in the product read either field: a customer photographed a cracked
   * pane, texted it, the shot was stored correctly and permanently, and the
   * operator opened the thread to a blank bubble. That happened on the live
   * business, on evidence Sam was already paying to keep.
   */

  // The ONE field on a message that originates outside this business. The
  // Twilio webhook writes it, so it is treated as untrusted text: only http(s)
  // may reach an <img src> or an <a href> the operator taps, because a
  // `javascript:` href would run in the app's own origin. Nothing legitimate is
  // lost — a rehosted URL is always https://firebasestorage.googleapis.com/…,
  // and the Twilio fallback is always https://api.twilio.com/….
  const SAFE_MEDIA = /^https?:\/\//i;

  /**
   * Message → what the bubble can honestly show.
   *   urls    — renderable attachments, in the order they arrived.
   *   count   — how many Twilio said came with the text.
   *   missing — how many of those we cannot show.
   *   lost    — whether to say so out loud.
   * Tolerates every shape a Firestore document has ever held here: field
   * absent, null, a bare string instead of an array, nulls inside the array,
   * a count that disagrees with the array.
   */
  export function mediaOf(m) {
    const urls = Array.isArray(m?.mediaUrls)
      ? m.mediaUrls
          .map(u => (typeof u === 'string' ? u.trim() : ''))
          .filter(u => SAFE_MEDIA.test(u))
      : [];
    const count = Number.isFinite(Number(m?.mediaCount)) ? Math.max(0, Math.trunc(Number(m.mediaCount))) : 0;
    // Silence is the one wrong answer. If the text carried three photos and we
    // can show two, the bubble says one is gone rather than quietly showing
    // two — the operator is looking at evidence and has to know it is partial.
    const missing = Math.max(0, count - urls.length);
    return { urls, count, missing, lost: missing > 0 };
  }

  /**
   * Record a URL whose <img> fired `error`. Returns a NEW Set only when the
   * set actually changed, so re-rendering the thread stays cheap and the one
   * tile that died is the only thing that repaints.
   */
  export function addBroken(set, url) {
    const s = set instanceof Set ? set : new Set();
    if (!url || s.has(url)) return set;
    return new Set([...s, url]);
  }

  /** Whether this URL already failed to load in this session. */
  export function isBroken(set, url) {
    return set instanceof Set && set.has(url);
  }

  /**
   * Alt text a screen reader can act on: who sent it, and which one it is.
   * This is evidence, so it gets a real sentence rather than "image".
   */
  export function mediaAltFor(direction, i, total, who) {
    const n = total > 1 ? ` ${i + 1} of ${total}` : '';
    if (direction === 'out') return `Photo${n} you sent`;
    return `Photo${n} from ${who || 'this number'}`;
  }

  /** The line under a bubble whose attachments did not survive. Plural-correct. */
  export function lostLine(missing) {
    return missing === 1
      ? "An attachment came with this text and wasn't saved."
      : `${missing} attachments came with this text and weren't saved.`;
  }

  /* ═══════════════════════════════════════════════════════════════════════
   * THREAD CONTEXT — the pure half of "this thread knows who it is talking to"
   * ═══════════════════════════════════════════════════════════════════════
   * Everything below is a plain function over plain objects: no runes, no
   * store, no DOM, no imports. That is deliberate and it is the only reason
   * v2/scripts/thread-context.test.mjs can exercise the two facts this pane
   * had no way to state.
   *
   * THE TWO FACTS
   * ─────────────
   *   CONSENT — the server stamps `smsOptOut` + keyword + timestamp + source
   *     on the THREAD DOCUMENT (functions/index.js:653-657) precisely so the
   *     operator sees it in the surface they type into. Nothing in this app
   *     had ever read the field. Worse, `functions/index.js` has an explicit
   *     degrade path where the thread is flagged and the CRM row is not, and
   *     it texts the owner "thread flagged; CRM row NOT flagged - check the
   *     app" — with no app screen able to show him what to check.
   *
   *   CAMPAIGN — a campaign send goes down the SAME sendSMS as a personal
   *     text, so in the thread a message sent to 229 people is pixel-
   *     identical to one Sam typed. And a reply that lands after a blast is
   *     a RESULT: if the thread cannot say "this came 20 minutes after the
   *     Fall blast, which was delivered", nobody can ever answer whether a
   *     campaign made money.
   *
   * The campaign link is built here WITHOUT a new stored field, because the
   * evidence is already on disk: the campaign record carries the roster
   * (`recipientRefs`), the per-recipient outcome ladder (`results.outcomes`),
   * the message body, and — for 24 hours — the Twilio message ids
   * (`results.sids`). It is a read, not a migration. When the send path does
   * start stamping `campaignId` on the message (see §6.2/§6.5 of
   * docs/COMMS-CONNECTIVITY.md) this whole layer gets SHORTER, not longer:
   * `attributeThread` gains a first branch that trusts the stamp.
   */

  // Last ten digits, or '' for anything that cannot be texted.
  //
  // This is the same rule campaigns.svelte.js applies privately
  // (`isSendablePhone` + `phoneKey`), and it matters that it stays the same
  // rule: consent and campaign membership belong to the NUMBER, not to the
  // card the number happens to sit on — two client rows sharing one phone
  // must both resolve, and an unmatched thread has nothing BUT a phone to
  // match on. It is restated here because that function is module-private in
  // a file this wave may not edit. The duplication is MEASURED, not assumed:
  // thread-context.test.mjs reads campaigns.svelte.js off disk and fails if
  // the two ever drift, the same instrument campaign-delivery.test.mjs points
  // at the outcome ladder.
  export function phoneKey10(raw) {
    const s = String(raw ?? '').trim();
    const d = s.replace(/\D/g, '');
    if (d.length === 10) return d;
    if (d.length === 11 && d.startsWith('1')) return d.slice(-10);
    if (s.startsWith('+') && d.length >= 11 && d.length <= 15) return d.slice(-10);
    return '';
  }

  /**
   * Milliseconds out of every timestamp shape this app has ever held: a
   * Firestore Timestamp (the thread's consent stamps), an ISO string (every
   * campaign record), an epoch number, a Date. 0 — never NaN — for anything
   * unreadable, so arithmetic downstream can never produce "NaN days ago".
   */
  export function stampMs(v) {
    if (v == null) return 0;
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    if (typeof v === 'string') {
      const t = Date.parse(v);
      return Number.isFinite(t) ? t : 0;
    }
    if (v instanceof Date) {
      const t = v.getTime();
      return Number.isFinite(t) ? t : 0;
    }
    try {
      if (typeof v.toMillis === 'function') {
        const t = Number(v.toMillis());
        if (Number.isFinite(t)) return t;
      }
      if (typeof v.toDate === 'function') {
        const t = v.toDate()?.getTime();
        if (Number.isFinite(t)) return t;
      }
    } catch (_) { /* a malformed Timestamp is a missing one, not a crash */ }
    if (typeof v.seconds === 'number' && Number.isFinite(v.seconds)) {
      return v.seconds * 1000 + Math.trunc(Number(v.nanoseconds || 0) / 1e6);
    }
    return 0;
  }

  import { consentOf, consentSentence } from '../consent.js';

  /* ─── Consent — one rule, one place ───────────────────────────────────
   * `consentOf` and `consentSentence` were DEFINED here, and then the chase
   * queue, the two record drills and the campaign audience each carried their
   * own reading of "can we text this person" — which is how somebody gets
   * blocked on one screen and blasted from another. The rule now lives in
   * lib/consent.js and this pane is a consumer of it like everything else.
   *
   * They are re-exported because Comms.svelte and two suites import them off
   * THIS module: a rule that moves house must not break its readers.
   */
  export { consentOf, consentSentence };

  /**
   * Every campaign this number was a recipient of, newest first.
   *
   * Match on the PHONE first and the record id second — the rule
   * `flagOptOut` already states in campaigns.svelte.js: "A STOP is about the
   * phone, not the card it happens to sit on." The id fallback is what keeps
   * a deleted-then-recreated client's history attached.
   *
   * `outcome` is the raw ladder character from `results.outcomes`; the caller
   * reads it with campaigns.svelte.js's `outcomeMeta()` rather than branching
   * on the letter, because the alphabet has grown once already.
   *
   * `sidAt` is injected (campaigns.svelte.js exports the real one) so this
   * function stays import-free and therefore testable on its own.
   */
  export function campaignsForPhone({
    campaigns = [], clients = [], leads = [], phone = '', kind = '', id = null, sidAt = null
  } = {}) {
    const key = phoneKey10(phone);
    if (!key && id == null) return [];
    const clientPhone = new Map();
    for (const c of clients || []) if (c && c.id != null) clientPhone.set(c.id, c.phone);
    const leadPhone = new Map();
    for (const l of leads || []) if (l && l.id != null) leadPhone.set(l.id, l.phone);

    const out = [];
    for (const rec of campaigns || []) {
      if (!rec || rec.status === 'draft') continue;
      const refs = Array.isArray(rec.recipientRefs) ? rec.recipientRefs : [];
      if (!refs.length) continue;
      let idx = -1;
      for (let i = 0; i < refs.length; i++) {
        const ref = refs[i];
        if (!ref || ref.id == null) continue;
        const refKind = ref.kind === 'lead' ? 'lead' : 'client';
        if (key) {
          const live = refKind === 'lead' ? leadPhone.get(ref.id) : clientPhone.get(ref.id);
          if (live != null && phoneKey10(live) === key) { idx = i; break; }
        }
        // Only fall through to the id when the phone could not decide it —
        // an id match on the wrong book (client ids and lead ids are separate
        // sequences) would attach a stranger's blast to this thread.
        if (id != null && ref.id === id && refKind === (kind === 'lead' ? 'lead' : 'client')) {
          if (idx < 0) idx = i;
        }
      }
      if (idx < 0) continue;
      const outcomes = String(rec.results?.outcomes || '');
      out.push({
        id: rec.id,
        name: String(rec.name || 'Campaign'),
        body: String(rec.body || ''),
        status: String(rec.status || ''),
        sentAt: rec.sentAt || rec.createdAt || null,
        sentMs: stampMs(rec.sentAt || rec.createdAt),
        total: Number(rec.results?.total) || refs.length,
        index: idx,
        outcome: outcomes[idx] || '',
        // The carrier's own verdict on THIS person's slot in THIS run. The
        // roster already held it (handleCampaignReceipt files every bounce
        // code by index); nothing in the conversation had ever read it, so a
        // bubble could say "Not delivered" and not say why.
        undeliveredCode: Number(rec.results?.undeliveredCodes?.[String(idx)]) || 0,
        sid: typeof sidAt === 'function' ? (sidAt(rec.results?.sids, idx) || '') : ''
      });
    }
    out.sort((a, b) => b.sentMs - a.sentMs);
    return out;
  }

  /**
   * Does this message body look like it came off that campaign template?
   *
   * A campaign body may carry {first} / {name}, filled per recipient at send
   * time (renderCampaignBody). Rather than re-render — which would need the
   * live record and would silently fail for a client since renamed — the
   * literal segments around the placeholders must appear, in order, with the
   * first anchored at the start and the last at the end. Exact everywhere
   * else. A blank template matches nothing.
   */
  export function bodyFitsTemplate(body, template) {
    const b = String(body ?? '').trim();
    const t = String(template ?? '').trim();
    if (!b || !t) return false;
    const parts = t.split(/\{(?:first|name)\}/);
    if (parts.length === 1) return b === t;
    if (!b.startsWith(parts[0])) return false;
    const last = parts[parts.length - 1];
    if (last && !b.endsWith(last)) return false;
    let at = parts[0].length;
    for (let i = 1; i < parts.length - 1; i++) {
      if (!parts[i]) continue;
      const found = b.indexOf(parts[i], at);
      if (found < 0) return false;
      at = found + parts[i].length;
    }
    return b.length >= parts.reduce((n, p) => n + p.length, 0);
  }

  // How long after a blast a send can still be part of that run (a 500-person
  // run throttles for minutes, not hours) and how long after it a reply is
  // still plausibly an answer to it.
  export const SEND_WINDOW_MS = 2 * 60 * 60 * 1000;   // 2h
  export const SEND_SLACK_MS = 2 * 60 * 1000;         // clock skew, both ways
  export const REPLY_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

  /**
   * Tie the thread's messages to the campaigns this person was in.
   *
   * OUTBOUND → a campaign send, two ways and only two:
   *   'exact' — the Twilio message id on the message equals the one the
   *             campaign recorded for this person's roster slot. Certain.
   *             Lives for 24h (the sid strip is swept), then:
   *   'match' — the body fits the campaign's template AND the message landed
   *             inside the run window AND the roster says this person was
   *             actually attempted. Strong, and stated as a match rather than
   *             a certainty in the tooltip.
   * Anything less says nothing. A wrong attribution is worse than none: it is
   * how a campaign comes to claim revenue it did not cause.
   *
   * INBOUND → an answer to a campaign, when the campaign send is the LAST
   *   thing that went out before it. If Sam texted them personally in
   *   between, the reply is answering Sam. Only the FIRST reply in a burst
   *   carries the mark; the rest inherit it silently rather than repeating a
   *   chip nobody reads.
   */
  export function attributeThread(messages, camps, {
    sidOf = null,
    sendWindowMs = SEND_WINDOW_MS,
    replyWindowMs = REPLY_WINDOW_MS,
    tsOf = null
  } = {}) {
    const sends = new Map();    // msgId → { campId, name, how }
    const replies = new Map();  // msgId → { campId, name, gapMs, first }
    const list = Array.isArray(camps) ? camps.filter(c => c && c.sentMs > 0) : [];
    const msgs = (Array.isArray(messages) ? messages : [])
      .filter(m => m && m.id != null && m.direction !== 'note')
      .map(m => ({ m, ms: typeof tsOf === 'function' ? Number(tsOf(m)) || 0 : stampMs(m.ts) }))
      .filter(r => r.ms > 0)
      .sort((a, b) => a.ms - b.ms);

    let openCamp = null;        // the campaign send still awaiting its answer
    let openMs = 0;
    let answered = false;

    for (const { m, ms } of msgs) {
      if (m.direction === 'out') {
        const sid = typeof sidOf === 'function' ? (sidOf(m) || '') : '';
        let hit = null;
        // THE STAMP BEATS EVERY INFERENCE. The send path writes `campaignId`
        // onto the message document at send time, so when it is there the
        // question is already answered: neither the 24h sid strip nor a
        // body-and-window match gets a vote, and two blasts sharing a template
        // stop being able to claim each other's sends.
        if (m.campaignId != null) {
          const stamped = list.find(c => String(c.id) === String(m.campaignId));
          if (stamped) hit = { c: stamped, how: 'stamp' };
        }
        if (!hit) {
          for (const c of list) {
            if (sid && c.sid && sid === c.sid) { hit = { c, how: 'exact' }; break; }
          }
        }
        if (!hit) {
          for (const c of list) {
            // 'o' (skipped) and '.' (never reached) mean this person was not
            // texted by that run at all — a lookalike body near the same
            // minute is somebody else's blast, or a hand-sent copy.
            if (c.outcome === 'o' || c.outcome === '.' || !c.outcome) continue;
            if (ms < c.sentMs - SEND_SLACK_MS || ms > c.sentMs + sendWindowMs) continue;
            if (!bodyFitsTemplate(m.body, c.body)) continue;
            hit = { c, how: 'match' };
            break;
          }
        }
        if (hit) {
          sends.set(m.id, {
            campId: hit.c.id, name: hit.c.name, how: hit.how,
            outcome: hit.c.outcome, undeliveredCode: hit.c.undeliveredCode || 0
          });
          openCamp = hit.c;
          openMs = ms;
          answered = false;
        } else {
          // A personal text closes the campaign's claim on whatever comes back.
          openCamp = null;
          openMs = 0;
          answered = false;
        }
        continue;
      }
      if (!openCamp) continue;
      const gapMs = ms - openMs;
      if (gapMs < 0 || gapMs > replyWindowMs) { openCamp = null; continue; }
      replies.set(m.id, {
        campId: openCamp.id, name: openCamp.name, gapMs, first: !answered, outcome: openCamp.outcome
      });
      answered = true;
    }
    return { sends, replies };
  }

  /** "20 min", "3 h", "4 d" — the shape of a gap, never a decimal. */
  export function gapLabel(ms) {
    // `Number(null)` is 0, which is a perfectly good gap — so a missing value
    // has to be refused BEFORE the arithmetic, or "we do not know when" renders
    // as "under a minute ago".
    if (ms == null || ms === '') return '';
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return '';
    // Under a minute is its own answer. Rounding first turned 30 seconds into
    // "1 min", which is a small lie told on the surface that answers "did the
    // blast do anything".
    if (n < 60000) return 'under a minute';
    const min = Math.round(n / 60000);
    if (min < 60) return min + ' min';
    // Words past the hour: "Paid $475 · 8 d ago" read as shorthand.
    const hr = Math.round(min / 60);
    if (hr < 48) return hr === 1 ? '1 hour' : hr + ' hours';
    const d = Math.round(hr / 24);
    if (d < 14) return d + ' days';
    const w = Math.round(d / 7);
    if (d < 60) return w + ' weeks';
    const mo = Math.round(d / 30);
    return mo < 12 ? mo + ' months' : (Math.round(d / 365) === 1 ? '1 year' : Math.round(d / 365) + ' years');
  }
</script>

<script>
  /* ConversationPane — the message stream + composer, center of the Comms
   * deck. Owns the composer UI state (draft persistence, schedule, template
   * picker, in-thread search) and calls straight into comms.svelte.js for
   * sends — the messaging layer itself is untouched.
   *
   * The canvas, in three parts:
   *   RHYTHM — messages from the same side inside five minutes group into one
   *     run: a 2px track, a squared shared corner, a tail on the last bubble
   *     only, and ONE timestamp at the end of the burst (hover any bubble for
   *     its own). Delivery state is a word on the newest outbound; a dot only
   *     appears when something went wrong.
   *   FIND — search marks every hit in place and walks between them (n / total,
   *     ↑↓ or Return / Shift+Return). It never filters the thread: losing the
   *     reply that followed the hit is losing the answer.
   *   ACT — hover, right-click or long-press any message for the actions this
   *     app can take on it: book the date it names (the highlighted phrase is
   *     itself the button), file the gate code it gives you onto the client,
   *     open the record, copy, quote. The suggestion bar only ever reads the
   *     newest message; this reaches the one from Tuesday.
   *
   * Scroll physics (open-at-newest / pin-to-bottom / unseen count / jump chip)
   * are NOT owned here — the route drives them through the `stickToBottom`
   * action, which finds this pane's `.cv-scroll` node and counts `.bubble-row`
   * / `.note-row`. Those three class names are a contract; don't rename them.
   *
   * Props:
   *   activeThread    — the open thread (null → empty pane).
   *   smartReplies    — contextual one-tap replies computed by the route
   *                     from client context ({key,label,body,tone}[]).
   *   composeContext  — template variable context ({name,date,time,…}).
   *   onBack()        — mobile: return to the thread list.
   *   onExpandHistory() — called immediately BEFORE older messages are added
   *                     to the canvas, so the route's stickToBottom action can
   *                     hold the reader's anchor and not count them as new.
   *   onNewMessage()  — open the route's new-message modal.
   *   onOpenTemplates() — open the TemplatesEditor modal (route-owned).
   *   onPin/onSnooze/onResolve/onArchive(thread) — thread actions (route).
   *
   * Exports (route keyboard shortcuts + onboarding welcome pre-fill):
   *   focusComposer(mode?)        — focus the textarea, optionally switching
   *                                 sms/note mode first.
   *   prefillCompose(text, mode?) — replace the draft and focus.
   *   blurComposerIf(el)          — blur when el IS the composer (Esc).
   */
  import { untrack } from 'svelte';
  import {
    comms, sendSMS, handoffSentence, addInternalNote, deleteInternalNote, renderTemplate, getTemplates,
    reminderLabel, fireStagedReminder, discardStagedReminder,
    formatPhone
  } from '../comms.svelte.js';
  import { SMART_REPLIES } from './smartReplies.js';
  // The key scheme for a per-thread draft, and the broadcast the route's
  // draft markers listen to. One module, so the pane and the inbox can never
  // disagree about which threads hold unsent text.
  import { draftKeyFor, loadDraft, saveDraft as writeDraft, clearDraft } from './drafts.js';
  // Phone numbers, links and street addresses inside a bubble. Pure, and
  // covered by v2/scripts/bubble-links.test.mjs.
  import { detectLinks } from './links.js';
  // Twilio's numeric verdict, in English, with what to do about it. The ONE
  // code-to-sentence table in the app.
  import { undeliveredReason } from '../smsReasons.js';
  // One haptic grammar for the whole app: 8ms threshold-cross, 10ms commit,
  // 12ms long-press mode entry.
  import { haptic, HAPTIC } from '../haptics.js';
  import { parseMessage, highlightSegments, draftReply, claimsPaid } from './smartParse.js';
  import { navigate } from '../router.svelte.js';
  import { answerFor } from '../serviceFacts.js';
  import { store, patchData, updateInvoice, addClientKnowledge, rescheduleJob, updateJob, canManage } from '../store.svelte.js';
  import { isInvoicePaid, isJobDone } from '../pay.js';
  import { openJob, openLead, openClient, openCampaign, openInvoice } from '../drills.svelte.js';
  // The campaign layer, READ-ONLY. `outcomeMeta` is how a surface asks what a
  // ladder character means without branching on the letter; `sidAt`/`sidBody`
  // are the exact message-id link that makes a campaign attribution certain
  // rather than inferred. Nothing here writes, runs or locks a campaign — that
  // is the send-lock wave's file and its send path is untouched.
  import { outcomeMeta, sidAt, sidBody, flagUnreachable } from '../campaigns.svelte.js';
  import * as campaignsApi from '../campaigns.svelte.js';
  import Panel from '../Panel.svelte';
  import Icon from '../Icon.svelte';
  import Button from '../Button.svelte';
  import QuickScheduleModal from '../QuickScheduleModal.svelte';
  import { autofocus } from '../actions.js';
  import { toast } from '../toast.svelte.js';
  import { actionFailed } from '../firestore.js';
  import { fullTs, initials, dayLabel, holdFocus, senderLabel } from './ui.js';
  import { fmtTime, fmtWhen, MOD_KEY, clockTime, greetClient, relativeDay } from '../format.js';
  // reviewUrl() THROUGH THE RESOLVER, not REVIEW_URL from format.js.
  // The compiled literal is Sam's own Google Business profile, and this
  // draft is a one-tap review ask sent to a CUSTOMER. Importing the
  // constant handed a tenant's happy customer Sam's listing, and a Google
  // review cannot be moved to another business afterwards.
  import { reviewUrl } from '../business.js';
  // The segment meter under the composer. DaySheet and ChaseQueue already
  // count their own drafts with this; the composer — where every ad-hoc text
  // in the business is typed — was still doing `len <= 160 ? 1 : len/153` by
  // hand, which is only correct for pure GSM-7 and silently under-reports
  // every message containing a smart quote, an em dash or an emoji.
  import { smsParts, SERVER_BODY_LIMIT, toGsm7 } from '../sms-encoding.js';

  let {
    activeThread = null,
    smartReplies = [],
    composeContext = {},
    // The two facts the header never had: what this person owes (or just
    // paid) and when the next visit is. Computed once by the route for the
    // inbox row and handed down, so the row and the header can never disagree.
    // Null off the route (a pane rendered by a test or a story).
    intel = null,
    onBack,
    onExpandHistory,
    onInfo,
    onNewMessage,
    onOpenTemplates,
    onPin,
    onSnooze,
    onResolve,
    onArchive
  } = $props();

  // ─── Composer state ───
  let compose = $state('');
  let composeMode = $state('sms');         // sms | note
  let pickerOpen = $state(false);
  let scheduleAt = $state('');
  // Remind-me-to-send choices: the moments people pick (Gmail's schedule
  // send, Messages' send later). Recomputed when a menu opens, so
  // "This evening" goes once it's past five.
  const atLocal = (d) => { const p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()); };
  const remindChoices = $derived.by(() => {
    void plusOpen; void scheduleOpen;
    const now = new Date();
    const at = (days, h) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d; };
    const out = [];
    if (now.getHours() < 17) out.push({ label: 'This evening', d: at(0, 18) });
    out.push({ label: 'Tomorrow morning', d: at(1, 8) });
    out.push({ label: 'Tomorrow afternoon', d: at(1, 13) });
    const toMon = ((8 - now.getDay()) % 7) || 7;
    if (toMon > 1) out.push({ label: 'Monday morning', d: at(toMon, 8) });
    return out.map((c) => { const v = atLocal(c.d); return { label: c.label, v, when: fmtWhen(v) }; });
  });
  let scheduleOpen = $state(false);
  let sending = $state(false);
  let composerEl = $state(null);

  // Composer autogrow — the textarea tracks its content (64px floor, 240px
  // cap, then it scrolls internally) so a multi-line draft, a template fill
  // or a quoted reply is fully visible without manual corner-dragging.
  // The cap is measured against the VISUAL viewport, not a constant: 240px
  // of textarea is fine on a desktop, but with the phone keyboard up the
  // visible canvas is ~350px and a 240px field would swallow it and push
  // Send below the fold. iOS never shrinks the layout viewport for the
  // keyboard, so visualViewport is the only honest height here.
  //
  // THE FLOOR IS CSS, NOT `rows`. The textarea shipped as rows="3", and that
  // one attribute silently outranked every floor this file thought it had:
  // `height:auto` resolves a rows="3" textarea to three lines, so scrollHeight
  // measured three lines even when the field was empty, and the inline height
  // written back was ~96px on a phone that had a `.ce-input { min-height:
  // 44px }` rule sitting right there doing nothing. Measured on a 375×812
  // device: the composer was 246px of an 812px screen with the message list
  // squeezed into 521. rows="1" hands the floor back to the stylesheet — 64px
  // on desktop, one 44px pill on a phone — and min-height beats an inline
  // height, so autogrow can only ever push the field UP from it.
  function autogrow() {
    const el = composerEl;
    if (!el) return;
    const vh = (typeof window !== 'undefined'
      && (window.visualViewport?.height || window.innerHeight)) || 800;
    const cap = Math.max(96, Math.min(240, Math.round(vh * 0.34)));
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight + 2, cap) + 'px';
  }
  // Runs on every draft change, however it arrives — typing, template apply,
  // prefill, draft-swap on thread change, clear after send.
  $effect(() => {
    compose; composeMode;
    if (composerEl) requestAnimationFrame(autogrow);
  });
  // The cap above depends on the visual viewport, so the keyboard rising or
  // falling (and rotation with it up) re-fits a tall draft immediately —
  // without this, a 240px composer grown before the keyboard opened kept its
  // height and buried the send row until the next keystroke.
  $effect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return;
    const refit = () => autogrow();
    vv.addEventListener('resize', refit);
    return () => vv.removeEventListener('resize', refit);
  });

  // ─── Draft persistence ───
  // Saves the in-progress message per thread to localStorage on input so a
  // mid-reply page reload / accidental nav doesn't lose Sam's text.
  // The key scheme, the storage wrap and the 'comms:draft' broadcast all live
  // in comms/drafts.js now. A private copy here was a second answer to "does
  // this thread hold an unsent reply", and the inbox read the other one.
  function saveDraft() {
    writeDraft(comms.activeThreadId, composeMode, compose);
  }
  // EVERY programmatic write to the composer goes through here.
  //
  // Six writers — template, contextual smart reply, generic smart reply,
  // quote, the drafted reply, and the route's prefill — used to assign
  // `compose` directly. `oninput` does not fire on an assignment, so the text
  // was never persisted, and the thread-swap effect below then reloaded the
  // (empty) stored draft straight over it. Applying a template and glancing at
  // another thread lost the message, silently, every time.
  function setCompose(text, mode = composeMode) {
    composeMode = mode;
    compose = text;
    writeDraft(comms.activeThreadId, mode, text);
    // A writer that also SWITCHES mode has already put its text in the field,
    // so the swap effect's teardown below must not then write that text under
    // the key it is leaving: "smart reply" fired while a half-typed internal
    // note was in the box would otherwise overwrite the note's draft with the
    // SMS. Claiming the destination key here makes the teardown's ownership
    // guard fail for the old one, which is exactly the intent.
    draftLoadedFor = draftKeyFor(comms.activeThreadId, mode);
  }
  // When the active thread or compose mode changes, swap drafts — and on the
  // way OUT, write what is in the field under the key it belonged to. That
  // teardown is what makes the rule above unbreakable: even a future writer
  // that forgets setCompose cannot lose text, because leaving the thread (or
  // the mode) saves it.
  let draftLoadedFor = '';
  $effect(() => {
    const t = comms.activeThreadId;
    const m = composeMode;
    const key = draftKeyFor(t, m);
    // Untracked write — we don't want this to retrigger.
    queueMicrotask(() => {
      compose = loadDraft(t, m);
      draftLoadedFor = key;
    });
    return () => {
      // Only save a field that actually belongs to THIS thread and mode.
      // Without the guard, a thread swapped before the load microtask ran
      // would have the previous conversation's text written under its key —
      // a draft-loss bug of exactly the kind this teardown exists to prevent.
      if (draftLoadedFor === key) writeDraft(t, m, compose);
    };
  });

  // Motion gate — every animation in this file checks it, and the CSS carries
  // the matching @media fallback.
  const MOTION_Q = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
  const reduceMotion = () => !!MOTION_Q?.matches;

  // Touch-keyboard probe — a hover-less coarse pointer means the on-screen
  // keyboard.
  //
  // RETURN IS A NEWLINE, EVERYWHERE. This file used to label the phone's
  // return key "send" and then honour that label, on the stated theory that
  // it is how iMessage behaves. It is not: in iMessage, WhatsApp, Signal and
  // every other phone messenger the return key inserts a line break and the
  // disc inside the field is what sends. Ours does too (.ce-send) and it was
  // already there — so all the old behaviour achieved was making a two-line
  // text impossible to type, and sending the first line of one to a customer
  // mid-sentence. Cmd/Ctrl+Return is still the desktop send chord.
  //
  // The probe stays, because the COPY still gates on it: "press N" and
  // "⌘+Return to send" are lies on a device with no keys.
  const TOUCH_KB = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(hover: none) and (pointer: coarse)')
    : null;
  // Reactive mirror of the same probe — COPY gates on it, not on viewport
  // width: "press N" and "⌘+Return to send" are lies on a device with no
  // keys, and a narrow desktop window still has them. Live-tracked so
  // plugging in a keyboard (or dragging to a tablet's second screen) flips
  // the wording without a reload.
  let isTouchKb = $state(!!TOUCH_KB?.matches);
  $effect(() => {
    const mq = TOUCH_KB;
    if (!mq?.addEventListener) return;
    const on = () => { isTouchKb = mq.matches; };
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  });

  // ─── Phone sheets ───
  // The ≤720px header carries back · identity · Call · More; everything else
  // (search, pin, snooze, resolve, archive, details) is one tap down in a
  // sheet that reuses the message-menu vocabulary. Same story in the
  // composer: one "+" folds templates, schedule and the note toggle.
  let headSheetOpen = $state(false);
  let plusOpen = $state(false);
  function runHeadAction(fn) {
    headSheetOpen = false;
    fn?.();
  }
  // Escape closes whichever phone sheet is up, before anything upstream
  // (the route's Esc = back) sees the key.
  $effect(() => {
    if (!headSheetOpen && !plusOpen) return;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      headSheetOpen = false;
      plusOpen = false;
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  });

  // ─── In-thread search ───
  // Find HIGHLIGHTS in place and walks you between hits — it never hides the
  // conversation. Filtering a thread destroys the read: you find the line but
  // lose the reply that followed it. A real messaging surface marks every
  // match, counts them, and jumps.
  let threadSearchOpen = $state(false);
  let threadSearchQuery = $state('');
  let findIdx = $state(0);
  function toggleThreadSearch() {
    threadSearchOpen = !threadSearchOpen;
    if (!threadSearchOpen) threadSearchQuery = '';
  }
  // When the active thread changes, reset search
  $effect(() => {
    comms.activeThreadId;
    threadSearchOpen = false;
    threadSearchQuery = '';
    findIdx = 0;
    // A sheet belongs to the thread it was opened from — carrying it across
    // a pane swap would fire pin/archive at the wrong conversation.
    headSheetOpen = false;
    plusOpen = false;
  });

  const searchTerm = $derived(threadSearchOpen ? threadSearchQuery.trim() : '');
  // Every occurrence in the thread, in reading order: { msgId, ord }.
  const findHits = $derived.by(() => {
    const t = searchTerm.toLowerCase();
    if (!t) return [];
    const out = [];
    for (const m of comms.activeMessages) {
      const body = (m.body || '').toLowerCase();
      if (!body) continue;
      let idx = body.indexOf(t), ord = 0;
      while (idx !== -1) {
        out.push({ msgId: m.id, ord: ord++ });
        idx = body.indexOf(t, idx + t.length);
      }
    }
    return out;
  });
  const findPos = $derived(findHits.length ? Math.min(findIdx, findHits.length - 1) : -1);
  const activeHit = $derived(findPos >= 0 ? findHits[findPos] : null);
  // A new term lands on the NEWEST hit — you search a thread to find the last
  // time something was said, not the first.
  $effect(() => {
    searchTerm;
    untrack(() => { findIdx = Math.max(0, findHits.length - 1); });
  });
  function stepFind(delta) {
    const n = findHits.length;
    if (!n) return;
    findIdx = ((findPos + delta) % n + n) % n;
  }

  // ─── The canvas window ───
  // A thread subscribes to its newest 500 messages. Rendering all of them to
  // show the last five made opening a long conversation cost 500 bubbles of
  // layout — on a phone, every single time. The canvas holds the newest
  // WINDOW rows and the reader asks for the rest, the way every messaging app
  // works. Only what is RENDERED is windowed: reads that must see the whole
  // thread (find, the newest-message brain read) still get the full list.
  const WINDOW = 60;
  const WINDOW_STEP = 120;
  let shown = $state(WINDOW);
  let showAll = $state(false);   // sticky: once opened up, it stays open

  // A new thread is a new canvas.
  $effect(() => {
    comms.activeThreadId;
    untrack(() => { shown = WINDOW; showAll = false; });
  });
  // Find must be able to reach every hit — a search that can't scroll to its
  // own match is worse than no search. Searching opens the whole thread.
  $effect(() => {
    if (!searchTerm) return;
    untrack(() => {
      if (showAll) return;
      onExpandHistory?.();
      showAll = true;
    });
  });

  const visibleMessages = $derived.by(() => {
    const all = comms.activeMessages;
    if (showAll || shown >= all.length) return all;
    return all.slice(all.length - shown);
  });
  const hiddenCount = $derived(comms.activeMessages.length - visibleMessages.length);
  function showEarlier() {
    const total = comms.activeMessages.length;
    if (showAll || shown >= total) return;
    // Announce the prepend BEFORE it happens: the scroll physics live in the
    // route's action, and it has to snapshot the anchor while the old height
    // is still the real one.
    onExpandHistory?.();
    const next = shown + WINDOW_STEP;
    if (next >= total) showAll = true; else shown = next;
  }

  // ─── Messages: day groups + run rhythm ───
  // Consecutive messages from the same side inside a 5-minute window read as
  // ONE utterance: they tighten onto a 2px track, square the corner they
  // share, and only the LAST of the run carries a timestamp. A timestamp on
  // every bubble is noise — it earns its place at the end of a burst.
  const RUN_GAP_MS = 5 * 60 * 1000;
  const joinsRun = (a, b) =>
    !!a && !!b && a.side === b.side && a.side !== 'note' &&
    a.dayKey === b.dayKey && (b.ms - a.ms) <= RUN_GAP_MS;

  // ─── The seam between two blocks is TIME, not just the date ───
  // A day was the only thing that opened a new block, and that drew a real
  // conversation wrong. Sarah asked about a price at 8:04 a.m.; Sam answered
  // at 7:41 p.m. Both bubbles sat under one "Today" pill separated by the
  // 12px run gap — the exact air that separates two texts sent four minutes
  // apart — so reading the thread back, an eleven-hour silence looked like an
  // immediate reply. That silence is a fact about the conversation and often
  // the most important one on the screen (it is the difference between "we
  // answered" and "we left them hanging"). An hour or more of nothing breaks
  // the block and the pill names the time the new one opens at. Under the
  // hour, nothing is printed: a separator on every message is the same noise
  // this pane already refuses to print on the meta line.
  const BLOCK_GAP_MS = 60 * 60 * 1000;

  // Just the clock face. fullTs() prefixes a date once the message is not
  // from today, and the pill has already said which day it is.
  function clockOf(d) {
    try {
      const v = d?.toDate ? d.toDate() : (d ? new Date(d) : null);
      if (!v) return '';
      return clockTime(v);
    } catch (_) { return ''; }
  }

  const groupedMessages = $derived.by(() => {
    const rows = [];
    for (const m of visibleMessages) {
      const tsv = m.ts?.toDate ? m.ts.toDate() : (m.ts ? new Date(m.ts) : null);
      if (!tsv) continue;
      rows.push({
        m,
        side: m.direction === 'note' ? 'note' : (m.direction === 'out' ? 'out' : 'in'),
        ms: tsv.getTime(),
        dayKey: tsv.toDateString(),
        label: dayLabel(tsv)
      });
    }
    for (let i = 0; i < rows.length; i++) {
      rows[i].runStart = !joinsRun(rows[i - 1], rows[i]);
      rows[i].runEnd   = !joinsRun(rows[i], rows[i + 1]);
    }
    const groups = [];
    let cur = null;
    for (const r of rows) {
      const prev = cur ? cur.items[cur.items.length - 1] : null;
      const newDay = !prev || prev.dayKey !== r.dayKey;
      const bigGap = !!prev && !newDay && (r.ms - prev.ms) >= BLOCK_GAP_MS;
      if (newDay || bigGap) {
        const time = clockOf(r.m.ts);
        cur = {
          // The key is the BLOCK, not the day. Two blocks now share a dayKey,
          // and a duplicate {#each} key does not warn — it drops the second
          // block's bubbles on the floor.
          key: r.dayKey + '|' + r.ms,
          // A continuation pill says when the silence ended. The day's FIRST
          // pill does not: the meta line under its first run already prints
          // that minute, and printing it twice, 20px apart, is furniture.
          label: bigGap ? r.label + ' · ' + time : r.label,
          headTime: bigGap ? time : '',
          items: []
        };
        groups.push(cur);
      }
      cur.items.push(r);
    }
    // …and when the first run of a continuation block ENDS in the same minute
    // the pill just named (a lone bubble opening the block — the common case),
    // that meta line is the duplicate. Suppress that one and only that one:
    // every later run in the block still carries its own time.
    for (const g of groups) {
      if (!g.headTime) continue;
      const firstRunEnd = g.items.find(r => r.runEnd);
      if (firstRunEnd && clockOf(firstRunEnd.m.ts) === g.headTime) firstRunEnd.timeIsRedundant = true;
    }
    return groups;
  });

  // The newest row actually on the canvas. A just-sent bubble has to join the
  // run it belongs to, and this is what it joins.
  const lastRow = $derived.by(() => {
    const g = groupedMessages;
    const last = g.length ? g[g.length - 1].items : [];
    return last.length ? last[last.length - 1] : null;
  });

  // The one message allowed to say "Delivered" — the newest thing Sam sent.
  // Every other outbound carries its state silently (a problem still shouts).
  const lastOutId = $derived.by(() => {
    const ms = comms.activeMessages;
    for (let i = ms.length - 1; i >= 0; i--) if (ms[i].direction === 'out') return ms[i].id;
    return null;
  });
  // ─── WHY a bubble bounced ───────────────────────────────────────────────
  // "Not delivered" in red, a Send again button, and nothing else. The
  // operator could not tell a switched-off handset (try again in an hour)
  // from a landline (this will never work, call them) from a STOP (leave it
  // alone) — and the app knew, twice over, and said neither.
  //
  // Two sources, in order of certainty: the code the Twilio status webhook
  // wrote onto THIS message document, then the code the campaign roster filed
  // against this person's slot in the run that sent it. undeliveredReason()
  // in lib/smsReasons.js is the ONE code-to-English table in the app; nothing
  // here re-words it, so the bubble, the campaign drill and the record rail
  // cannot give three different reasons for one bounce.
  function failWhy(m) {
    const code = Number(m?.errorCode) || Number(campSendOf(m)?.undeliveredCode) || 0;
    return code ? undeliveredReason(code) : null;
  }

  // Delivery read, in the header's dot+word vocabulary. Only trouble gets a dot.
  function sendState(m) {
    const s = String(m?.status || '').toLowerCase();
    if (s === 'failed' || s === 'undelivered') {
      const w = failWhy(m);
      return { label: 'Not delivered', tone: 'red', why: w?.why || '', dead: !!w?.dead };
    }
    // A staged reminder has not been tried and will not try itself. The label
    // says who sends it, because "Scheduled" reads like a promise the app made.
    if (s === 'scheduled') {
      return { label: m?.scheduledFor ? reminderLabel(m.scheduledFor) : 'Reminder · you send it', tone: 'amber' };
    }
    if (s === 'read')      return { label: 'Read', tone: '' };
    if (s === 'delivered') return { label: 'Delivered', tone: '' };
    if (s === 'sent')      return { label: 'Sent', tone: '' };
    if (s === 'queued' || s === 'sending' || s === 'accepted') return { label: 'Sending', tone: '' };
    return null;
  }

  // ─── Attachments — the photo a customer texted in ──────────────────────
  // The pure half (mediaOf / addBroken / mediaAltFor / lostLine) lives in the
  // module block at the top of this file and is covered by
  // v2/scripts/inbound-media.test.mjs. What is left here is the two things
  // that genuinely need the instance: the failed-URL set, and who the thread
  // is with.
  //
  // THREE HONEST STATES, because a rehost is allowed to fail:
  //   urls present          → thumbnails; tap opens the full-size original.
  //   count > urls          → say an attachment came and was not kept.
  //                           Silence here reads as "they sent no photo",
  //                           which is the one wrong answer.
  //   a url that won't load → that tile says so. The rehost falls back to
  //                           the raw Twilio link on failure, and those are
  //                           auth-gated and expire after ~4 hours, so an old
  //                           thread really does hold dead links. A
  //                           broken-image glyph is not an explanation.

  // URLs that failed to load this session. A Set swapped by identity so the
  // one tile that broke re-renders and nothing else does.
  let brokenMedia = $state(new Set());
  function markMediaBroken(url) {
    brokenMedia = addBroken(brokenMedia, url);
  }

  function mediaAlt(m, i, total) {
    const who = m.direction === 'out'
      ? ''
      : (activeThread?.matchedName
        || formatPhone(activeThread?.phone || m.from || '')
        || 'this number');
    return mediaAltFor(m.direction, i, total, who);
  }

  // Pending + scheduled sends in active thread
  const pendingForActive = $derived.by(() => comms.pendingSends.filter(p => p.threadId === comms.activeThreadId));
  // ─── The just-sent bubble joins the run above it ────────────────────────
  // The optimistic row was hard-coded run-start + run-end + run-tail, so a
  // reply typed ten seconds after the last one drew detached with its own
  // corner and its own timestamp — and then the snapshot landed, the real
  // grouping ran, and the bubble visibly jumped up and re-cornered itself in
  // front of the reader. Every messaging app on the phone gets this right and
  // the eye notices the moment one does not.
  //
  // Same rule groupedMessages applies to settled rows: same side, inside
  // RUN_GAP_MS, same day.
  const pendingJoins = $derived.by(() => pendingForActive.map((p, i) => {
    const prev = i
      ? { side: 'out', ms: pendingForActive[i - 1].sentAt }
      : (lastRow ? { side: lastRow.side, ms: lastRow.ms, dayKey: lastRow.dayKey } : null);
    return !!prev && prev.side === 'out'
      && (p.sentAt - prev.ms) <= RUN_GAP_MS
      && (!prev.dayKey || prev.dayKey === new Date(p.sentAt).toDateString());
  }));

  // ─── The stream element ───
  // Scroll PHYSICS (open-at-newest, pin-to-bottom, unseen count, the jump
  // chip) belong to the route's `stickToBottom` action in lib/comms/ui.js —
  // it finds this node by its `.cv-scroll` class, so the class and the
  // .bubble-row / .note-row row classes it counts are load-bearing. The
  // handle here is used only for this pane's own reads: walking the search
  // to its active hit, and dismissing the message menu on scroll.
  let scrollEl = $state(null);

  // ─────────────── Conversation intelligence (smartParse) ───────────────
  // Every message is read for scheduling language (dates, weekdays, times)
  // and intent (book/confirm/reschedule/cancel/price). The matched phrases
  // glow inside the bubble; the newest actionable message drives a quiet
  // one-tap suggestion bar above the composer.
  function tsMs(m) {
    return m?.ts?.toMillis?.() ?? m?.ts?.toDate?.()?.getTime()
      ?? (typeof m?.ts === 'number' ? m.ts : Date.now());
  }
  // Memoized parse — parseMessage is regex-heavy, and activeMessages changes
  // on every inbound text / send / status flip. Only new or changed messages
  // pay the parse; the rest hit the cache (same trick EmailDeck uses).
  // Scoped to the rendered window: everything that reads a parse (the newest
  // message's suggestion, a long-pressed bubble's menu) is on screen by
  // definition, so parsing the 440 messages above it buys nothing.
  const parseCache = new Map();
  const parsedById = $derived.by(() => {
    const map = new Map();
    if (parseCache.size > 800) parseCache.clear(); // long-session cap
    for (const m of visibleMessages) {
      if (m.direction === 'note' || !m.body) continue;
      const key = m.id + '|' + m.body.length + '|' + (m.ts ? tsMs(m) : 0);
      let p = parseCache.get(key);
      if (!p) {
        p = parseMessage(m.body, tsMs(m));
        parseCache.set(key, p);
      }
      map.set(m.id, p);
    }
    return map;
  });
  // Body → render segments. Two layers of marking are composed in one pass so
  // they can never fight: the scheduling phrases smartParse found (which carry
  // the candidate behind them, so the mark itself can become the booking
  // control) and the in-thread search hits (numbered, so the active one can
  // light up without re-rendering the thread).
  function buildSegments(m, term) {
    const body = m.body || '';
    // Their words only: "today" lit up inside your own "all wrapped up today"
    // was a booking control on a sentence you wrote.
    const p = m.direction === 'in' ? parsedById.get(m.id) : null;
    const base = (p && p.candidates.length)
      ? highlightSegments(body, p)
      : [{ text: body, hit: false }];

    let pos = 0;
    const spans = base.map(s => {
      const start = pos;
      const end = pos + s.text.length;
      pos = end;
      let cand = null;
      if (s.hit && p) {
        cand = p.candidates.find(c =>
          (c.index < end && c.index + c.length > start) ||
          (c.timeIndex != null && c.timeIndex < end && c.timeIndex + c.timeLength > start)
        ) || null;
      }
      return { start, end, hit: s.hit, cand };
    });

    // Absolute hit ranges first, THEN intersect with the spans — a match that
    // straddles a highlight boundary stays one numbered hit.
    const finds = [];
    const t = (term || '').toLowerCase();
    if (t) {
      const low = body.toLowerCase();
      let idx = low.indexOf(t), ord = 0;
      while (idx !== -1) {
        finds.push({ start: idx, end: idx + t.length, ord: ord++ });
        idx = low.indexOf(t, idx + t.length);
      }
    }

    const out = [];
    const push = (a, b, hit, cand, ord) => {
      // start/end ride along so the detector pass below can slice the body
      // again without re-deriving where each span came from.
      if (b > a) out.push({ text: body.slice(a, b), hit, cand, find: ord >= 0, ord, start: a, end: b, link: null });
    };
    for (const s of spans) {
      const rel = finds.filter(f => f.start < s.end && f.end > s.start);
      if (!rel.length) { push(s.start, s.end, s.hit, s.cand, -1); continue; }
      let cursor = s.start;
      for (const f of rel) {
        const a = Math.max(f.start, s.start), b = Math.min(f.end, s.end);
        push(cursor, a, s.hit, s.cand, -1);
        push(a, b, s.hit, s.cand, f.ord);
        cursor = b;
      }
      push(cursor, s.end, s.hit, s.cand, -1);
    }
    if (!out.length) return [{ text: body, hit: false, cand: null, find: false, ord: -1, start: 0, end: body.length, link: null }];

    // ── THIRD PASS: the data detector ────────────────────────────────────
    // Phone numbers, links and street addresses inside the bubble were inert
    // characters: the number had to be retyped off the screen with a thumb to
    // be dialled. detectLinks (comms/links.js) is pure and suited; the address
    // list is smartParse's own scrape, so this file does not grow a second
    // address grammar.
    //
    // Only spans that are NEITHER a scheduling mark NOR a search hit are
    // split, and a link that straddles one of those boundaries is left as
    // plain text: one span, one meaning, and a find can never be carved up by
    // an anchor.
    if (m.direction === 'note') return out;
    const links = detectLinks(body, p?.entities?.address);
    if (!links.length) return out;
    const final = [];
    for (const s of out) {
      if (s.hit || s.find) { final.push(s); continue; }
      const inside = links.filter(l => l.start >= s.start && l.end <= s.end);
      if (!inside.length) { final.push(s); continue; }
      let cursor = s.start;
      for (const l of inside) {
        if (l.start > cursor) final.push({ ...s, text: body.slice(cursor, l.start), start: cursor, end: l.start, link: null });
        final.push({ ...s, text: body.slice(l.start, l.end), start: l.start, end: l.end, link: l });
        cursor = l.end;
      }
      if (s.end > cursor) final.push({ ...s, text: body.slice(cursor, s.end), start: cursor, end: s.end, link: null });
    }
    return final;
  }
  const renderedById = $derived.by(() => {
    const term = searchTerm;
    const map = new Map();
    for (const m of visibleMessages) map.set(m.id, buildSegments(m, term));
    return map;
  });
  function segsFor(m) {
    return renderedById.get(m.id) || buildSegments(m, searchTerm);
  }
  const isActiveHit = (m, s) =>
    !!activeHit && s.find && activeHit.msgId === m.id && activeHit.ord === s.ord;

  const ctxClient = $derived(activeThread?.matchedKind === 'client'
    ? store.clients.find(c => c.id === activeThread.matchedId) || null
    : null);
  const ctxLead = $derived(activeThread?.matchedKind === 'lead'
    ? store.leads.find(l => l.id === activeThread.matchedId) || null
    : null);

  // ─── Can I text this person at all ─────────────────────────────────────
  // Reads the THREAD first (server-stamped, and the only source that exists
  // for an unmatched number) and the CRM row second. See consentOf().
  const consent = $derived(consentOf(activeThread, ctxClient || ctxLead));
  // The composer refuses an SMS into a blocked number. It does NOT refuse an
  // internal note, and it never touches the Call button: the point is to stop
  // a text Twilio would reject with 21610 and hand back as a raw error
  // string, not to lock the operator out of the conversation.
  const sendBlocked = $derived(composeMode === 'sms' && consent.blocked);

  // ─── The campaign link ─────────────────────────────────────────────────
  // Every blast this NUMBER was on, newest first, with the per-recipient
  // outcome off the roster. Pure read of records already on disk.
  const threadCampaigns = $derived.by(() => {
    if (!activeThread) return [];
    return campaignsForPhone({
      campaigns: store.campaigns,
      clients: store.clients,
      leads: store.leads,
      phone: activeThread.phone,
      kind: activeThread.matchedKind,
      id: activeThread.matchedId,
      sidAt
    });
  });
  // Which message in this thread WAS a blast, and which reply answered one.
  // NOT tsMs(): that reader falls back to Date.now() for a shape it does not
  // recognise, which would stamp an unreadable message as "just now" and hand
  // a campaign an attribution it did not earn. attributeThread's own stampMs
  // reads a Firestore Timestamp, an ISO string, an epoch and a Date, and
  // returns 0 for anything else — and a 0 is DROPPED rather than guessed.
  const attribution = $derived.by(() =>
    attributeThread(comms.activeMessages, threadCampaigns, {
      sidOf: (m) => sidBody(m?.twilioSid)
    })
  );
  const campSendOf = (m) => attribution.sends.get(m.id) || null;
  const campReplyOf = (m) => attribution.replies.get(m.id) || null;
  // The header's one campaign fact: the newest blast this person was on,
  // and whether it actually landed. Older than 45 days it stops being news
  // and lives only in the rail's Campaigns block.
  const HEAD_CAMPAIGN_MS = 45 * 24 * 60 * 60 * 1000;
  const headCampaign = $derived.by(() => {
    const c = threadCampaigns[0];
    if (!c || !c.sentMs) return null;
    if (Date.now() - c.sentMs > HEAD_CAMPAIGN_MS) return null;
    const meta = outcomeMeta(c.outcome);
    if (!meta.attempted) return null;
    return { ...c, meta };
  });

  const todayISO = () => {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  // The client's next not-done job — target for confirm/reschedule intents.
  const upcomingJob = $derived.by(() => {
    if (!ctxClient) return null;
    const t = todayISO();
    return store.jobs
      .filter(j => j.clientId === ctxClient.id && (j.date || '') >= t && j.status !== 'done' && j.status !== 'completed')
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''))[0] || null;
  });

  // Oldest unpaid invoice for the matched client — the payment-promise
  // target: "I'll e-transfer Friday" gets logged against the oldest debt.
  const oldestUnpaidInvoice = $derived.by(() => {
    if (!ctxClient) return null;
    return store.invoices
      .filter(i => i.clientId === ctxClient.id && !isInvoicePaid(i))
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''))[0] || null;
  });

  // Per-message dismissals — session-scoped; a dismissed suggestion stays
  // dismissed for that message but a NEW text re-evaluates fresh.
  let dismissedSuggestions = $state(new Set());
  function dismissSuggestion(id) {
    dismissedSuggestions = new Set([...dismissedSuggestions, id]);
  }

  const suggestion = $derived.by(() => {
    if (!activeThread) return null;
    // Newest real message in the thread — either direction: the customer
    // proposing Thursday matters, and so does Sam promising Thursday.
    const msgs = comms.activeMessages.filter(m => m.direction !== 'note' && m.body);
    const last = msgs[msgs.length - 1];
    if (!last || dismissedSuggestions.has(last.id)) return null;
    const p = parsedById.get(last.id);
    if (!p) return null;

    // Intent-first: confirm/reschedule act on the existing booking.
    if (p.intent === 'confirm' && upcomingJob && upcomingJob.status !== 'confirmed' && last.direction === 'in') {
      return { kind: 'confirm', msgId: last.id, job: upcomingJob };
    }
    if ((p.intent === 'reschedule' || p.intent === 'cancel') && upcomingJob && last.direction === 'in') {
      // THE ONE CALL SITE THAT TOOK A CANDIDATE ON FAITH. Every other read of
      // p.candidates in this file gates on `c.confidence >= 0.5`; this one took
      // [0] whatever it was, so a 0.45 guess — or, since the parser learned to
      // say so, a date it has explicitly marked AMBIGUOUS — could arrive on a
      // reschedule card as a concrete new day.
      //
      // That is the expensive direction. A missed date costs a tap. A wrong one
      // moves a real job to a day nobody agreed to, and the human approving it
      // is looking at a card that reads as certain. `smartParse` now demotes
      // "thursday the 15th" (the 15th is a Wednesday) below the floor and sets
      // `ambiguous` with the reason; without this line that work stopped at the
      // module boundary.
      const cand = (!p.ambiguous && p.candidates.find(c => c.confidence >= 0.5)) || null;
      return { kind: p.intent, msgId: last.id, job: upcomingJob, cand };
    }

    // Payment promise — "I'll e-transfer you Friday": that date is a pay
    // date, not a job date. Offer to log it on the oldest unpaid invoice
    // (mirrors ThreadIntel's invoice action) instead of booking the day.
    if (p.intent === 'payment' && last.direction === 'in' && oldestUnpaidInvoice) {
      const cand = p.candidates.find(c => c.confidence >= 0.5 && c.dateISO >= todayISO()) || null;
      if (cand) return { kind: 'promise', msgId: last.id, cand, invoice: oldestUnpaidInvoice };
    }

    // "Just sent the e-transfer" with money owed → the e-transfer matcher, not
    // a booking chip off "next time" and not a how-to-pay reply. Managers
    // only: the matcher marks invoices paid.
    if (p.intent === 'payment' && last.direction === 'in' && oldestUnpaidInvoice && canManage() && claimsPaid(last.body)) {
      return { kind: 'paid', msgId: last.id, invoice: oldestUnpaidInvoice };
    }

    // Date candidates → book. Skip anything already on the calendar for
    // this client (non-invasive: never suggest what's already booked), and
    // anything booked for them SINCE this text arrived: booking Thursday and
    // then moving it left the Thursday chip offering a second job.
    const sentAt = tsMs(last);
    const bookedSince = !!(ctxClient && sentAt && store.jobs.some(j => j.clientId === ctxClient.id
      && j.status !== 'cancelled' && Date.parse(j.createdAt || j._createdAt || '') >= sentAt));
    const viable = bookedSince ? [] : p.candidates.filter(c =>
      c.confidence >= 0.5 &&
      c.dateISO >= todayISO() &&
      !(ctxClient && store.jobs.some(j => j.clientId === ctxClient.id && j.date === c.dateISO && j.status !== 'cancelled'))
    ).slice(0, 2);
    // A booking ask from a client who ALREADY has a visit coming: the likely
    // meaning is "move it", and Book alone made a second job (Wendy asked for
    // Thursday while her Dec 21 visit stood). Offer the move first.
    if (viable.length && ctxClient) return { kind: 'book', msgId: last.id, cands: viable, job: upcomingJob && !viable.some(c => c.dateISO === upcomingJob.date) ? upcomingJob : null };
    if (viable.length && activeThread.matchedKind === 'lead') return { kind: 'lead', msgId: last.id, cands: viable };
    if (newFacts && newFacts.msgId === last.id) return { kind: 'facts', msgId: last.id };
    return null;
  });

  // ─── Drafted reply — the brain responds ───
  // For the newest INBOUND text, generate a ready-to-send reply from the
  // parsed read + this client's next job. One tap fills the composer; the
  // human reviews and presses send.
  const draftedReply = $derived.by(() => {
    if (!activeThread) return null;
    const msgs = comms.activeMessages.filter(m => m.direction !== 'note' && m.body);
    const last = msgs[msgs.length - 1];
    if (!last || last.direction !== 'in') return null;
    const p = parsedById.get(last.id);
    if (!p) return null;
    const rec = ctxClient || ctxLead;
    const firstName = greetClient(rec, activeThread.matchedName);
    // What this person was answering, if anything. campReplyOf() is the
    // attribution already computed for the bubble ribbon, so the draft and the
    // ribbon can never disagree about which blast a reply belongs to.
    const camp = campReplyOf(last);
    const campBody = camp?.body || (camp?.id ? (store.campaigns || []).find(c => c.id === camp.id)?.body : '') || '';
    const asked = campBody ? campaignsApi.askedKeywords?.(campBody) || [] : [];
    const hit = asked.length ? campaignsApi.matchedKeywords?.(last.body, asked) || [] : [];

    // A stored, owner-written answer to a common question (serviceFacts.js).
    const stored = answerFor(last.body);

    return draftReply(p, {
      firstName,
      hasUpcoming: !!upcomingJob,
      jobDate: upcomingJob?.date,
      jobTime: upcomingJob?.time,
      reviewUrl: reviewUrl(),  // praise → one-tap Google-review ask; '' off the house build
      serviceAnswer: stored?.answer || '',
      campaignKeywords: hit,
      body: last.body
    }, tsMs(last));
  });
  // ═══════════════════════════════════════════════════════════════════════
  // A MACHINE DRAFT MUST NOT LOOK LIKE A MESSAGE YOU WROTE
  // ═══════════════════════════════════════════════════════════════════════
  // "Draft reply" dropped a written sentence into the composer and then the
  // composer looked EXACTLY as it does after you type one yourself: same
  // border, same field, no mark. In a thread where the last blast was an
  // accident, the one thing the operator must never lose track of is which
  // words are theirs and which the app wrote for them to check — the whole
  // covenant (nothing auto-sends; a human reviews and presses send) is only
  // real if the review is visibly still owed.
  //
  // This is the cheapest honest version of that: remember the exact text that
  // was inserted, and treat the composer as "still an unreviewed draft" only
  // while it is byte-identical to it. No event wiring, no flag to clear, so
  // there is no path where the mark survives what it describes — one typed
  // character, a mode switch, a thread change or a send all end it, because
  // each of those changes `compose`. Nothing here touches the send path.
  // The thread is remembered alongside the text so a stored draft in ANOTHER
  // conversation that happens to read the same cannot inherit the mark.
  let draftInserted = $state('');
  let draftInsertedFor = $state('');

  // True while the drafted-reply strip ("Use it") is on screen; mirrors its {#if}.
  const draftShowing = $derived(!!draftedReply && compose.trim() !== draftedReply.trim() && !(draftInsertedFor === comms.activeThreadId && compose.trim()));
  const composeIsDraft = $derived(
    composeMode === 'sms' &&
    !!draftInserted &&
    compose === draftInserted &&
    comms.activeThreadId === draftInsertedFor
  );

  function useDraft() {
    if (!draftedReply) return;
    // The suggestion is written in the app's typography (an em dash, curly
    // quotes); a text sent in it bills at 70 characters a part, not 160.
    // What lands in the box is the plain-text version.
    const text = toGsm7(draftedReply);
    setCompose(text, 'sms');
    draftInserted = text;
    draftInsertedFor = comms.activeThreadId;
    // Synchronous, inside the tap gesture — iOS only raises the keyboard for
    // a focus() it can trace to the user's finger; a deferred focus left the
    // field focused but the keyboard down.
    composerEl?.focus?.();
  }

  // ─── Booking from a suggestion ───
  let qsOpen = $state(false);
  let qsDate = $state('');
  let qsTime = $state('');
  // Which blast, if any, this booking came out of. Set as the modal opens:
  // the attributed reply first (certain), then the thread's head campaign
  // inside its news window, else nothing — a wrong attribution is worse than
  // none, because it is how a campaign claims revenue it did not cause.
  let bookCampaignId = $state(null);
  // The message the booking came from, and what it said about getting in.
  // "Can you do thursday at 9? side gate will be open, dog is friendly" used
  // to book Thursday at 9 and drop the rest on the floor: the crew arrived
  // with an empty job note while the gate and the dog sat in a text nobody
  // on site would read. The note is prefilled; the operator can still edit it.
  let qsMsgId = $state(null);
  let qsNote = $state('');
  function notesFrom(p) {
    const e = p?.entities;
    if (!e) return '';
    // A bare animal ("dog") reads as a stray word on a docket; say what it
    // means to the crew.
    const pets = (e.pets || []).map((x) => String(x).trim()).filter(Boolean)
      .map((x) => /^(?:an?\s+|the\s+)?(?:dogs?|cats?|pets?)$/i.test(x) ? x.replace(/^(?:an?|the)\s+/i, '') + ' on site' : x);
    const parts = [...(e.access || []), ...(e.presence || []), ...pets]
      .map((x) => String(x).trim()).filter(Boolean);
    const seen = new Set();
    const lower = parts.map((x) => x.toLowerCase());
    // "side gate" next to "side gate will be open" says it twice: keep the
    // longer phrase, drop any part another part already contains.
    const uniq = parts.filter((x, i) => {
      const k = lower[i];
      if (seen.has(k)) return false;
      if (lower.some((o, j) => j !== i && o.length > k.length && o.includes(k))) return false;
      seen.add(k); return true;
    });
    if (!uniq.length) return '';
    const t = uniq.join(' · ');
    return t[0].toUpperCase() + t.slice(1);
  }
  function bookCandidate(cand, fromMsgId = null) {
    if (!ctxClient) return;
    bookCampaignId = attribution.replies.get(fromMsgId)?.campId ?? headCampaign?.id ?? null;
    qsDate = cand.dateISO;
    qsTime = cand.time || '';
    qsMsgId = fromMsgId;
    const msg = fromMsgId ? comms.activeMessages.find((m) => m.id === fromMsgId) : null;
    qsNote = msg && msg.direction === 'in' ? notesFrom(parsedById.get(msg.id)) : '';
    qsOpen = true;
  }
  // BOOKED → TELL THEM. The booking used to open the job sheet over the
  // thread, whose loudest button was "Ask them to confirm": a text asking the
  // customer to confirm the slot they had just asked for. Now the thread stays
  // put and the composer holds the one reply that is actually owed. It is a
  // DRAFT with the machine-draft mark; nothing is sent until a person presses
  // send.
  function onBooked({ date, time }) {
    // No dismiss: the booking chip falls away on its own (bookedSince), and
    // the gate and dog notes can still go on the client card.
    const first = greetClient(ctxClient, activeThread?.matchedName);
    const when = relativeDay(date) + (time ? ' at ' + fmtTime(time) : '');
    const text = toGsm7(`Hi ${first}, you're booked for ${when}. See you then!`);
    setCompose(text, 'sms');
    draftInserted = text;
    draftInsertedFor = comms.activeThreadId;
  }

  // Access and pet notes in the newest text that the client's card does not
  // have yet. "gate code is 1234 for next time, and watch for the two dogs"
  // was readable only by long-pressing the bubble; the bar now offers it.
  const newFacts = $derived.by(() => {
    if (!ctxClient || !activeThread) return null;
    const msgs = comms.activeMessages.filter(m => m.direction !== 'note' && m.body);
    const last = msgs[msgs.length - 1];
    if (!last || last.direction !== 'in') return null;
    const e = parsedById.get(last.id)?.entities;
    if (!e) return null;
    const norm = (x) => String(x || '').trim().toLowerCase();
    const haveA = new Set((Array.isArray(ctxClient.access) ? ctxClient.access : []).map(norm));
    const haveP = new Set((Array.isArray(ctxClient.pets) ? ctxClient.pets : []).map(norm));
    const access = (e.access || []).filter((a) => !haveA.has(norm(a)));
    const pets = (e.pets || []).filter((a) => !haveP.has(norm(a)));
    if (!access.length && !pets.length) return null;
    const label = access.some((a) => /code/i.test(a)) ? 'gate code'
      : access.length && pets.length ? 'access + pet notes'
      : access.length ? 'access note' : (pets.length > 1 ? 'pet notes' : 'pet note');
    return { access, pets, label, msgId: last.id };
  });
  async function confirmUpcoming(job, msgId) {
    try {
      await patchData((raw) => ({
        jobs: (raw.jobs || []).map(j => j.id === job.id ? { ...j, status: 'confirmed' } : j)
      }));
      dismissSuggestion(msgId);
      toast.success('Job marked confirmed · ' + (job.date || ''));
    } catch (e) { toast.error(actionFailed('confirm that job', e)); }
  }
  // ─── A reschedule MOVES the job it names ────────────────────────────────
  // "Rebook Thursday" opened the booking modal, and the booking modal writes a
  // NEW job — the Tuesday one stayed on the calendar untouched. The crew got
  // two dockets for one clean and the customer could be invoiced twice, off a
  // card that read as if it were moving the booking.
  //
  // rescheduleJob() is the same write JobDrill and Calendar already make, and
  // the `time ? {date,time} : {date}` shape is Calendar's on purpose: the store
  // skips a field it is not given rather than blanking it, so a candidate that
  // named a day but no hour keeps the hour the job already had.
  //
  // A human still taps. Nothing here books, moves or sends on its own.
  let moving = $state(false);
  async function moveUpcoming(job, cand, msgId) {
    if (!job || !cand || moving) return;
    moving = true;
    try {
      await rescheduleJob(job.id, cand.time ? { date: cand.dateISO, time: cand.time } : { date: cand.dateISO });
      dismissSuggestion(msgId);
      toast.success('Moved to ' + cand.label);
      haptic(HAPTIC.commit);
    } catch (e) {
      toast.error(actionFailed('move that job', e));
    } finally {
      moving = false;
    }
  }
  // Move from a booking ask: same write as a reschedule, then the reply that
  // is owed sits in the composer as an unsent draft.
  async function moveFromBook(job, cand, msgId) {
    if (!job || !cand || moving) return;
    await moveUpcoming(job, cand, msgId);
    if (store.jobs.find(j => j.id === job.id)?.date !== cand.dateISO) return;
    // The slot is the one the client named, so nobody needs to ask them again.
    try { await updateJob(job.id, { status: 'confirmed' }); } catch (_) {}
    const first = greetClient(ctxClient, activeThread?.matchedName);
    const when = relativeDay(cand.dateISO) + (cand.time ? ' at ' + fmtTime(cand.time) : '');
    const text = toGsm7(`Hi ${first}, done, I've moved your visit to ${when}. See you then!`);
    setCompose(text, 'sms');
    draftInserted = text;
    draftInsertedFor = comms.activeThreadId;
  }
  // Payment promise — same write ThreadIntel's logPromise does: stamp the
  // promised date on the invoice, nothing else moves. No dismissal — the
  // bar flips to the quiet "Promise on file" read via the store.
  async function logPromise(invoice, cand) {
    if (!invoice || !cand) return;
    try {
      await updateInvoice(invoice.id, { promisedAt: cand.dateISO });
      toast.success('Payment promise logged · ' + cand.label);
    } catch (e) { toast.error(actionFailed('log the payment promise', e)); }
  }

  // A parsed date is worth offering only when it's real, future, and belongs
  // to a client we can actually book.
  const bookable = (cand) =>
    !!(cand && ctxClient && cand.confidence >= 0.5 && cand.dateISO >= todayISO());

  // ─── Per-message actions ───
  // Hover, right-click or long-press any message. Beyond copy and quote, the
  // menu offers what this app can actually DO with that text: book the date
  // it names, file the gate code it hands you, open the record behind it.
  // The suggestion bar only ever reads the newest message — this reaches the
  // one from Tuesday.
  let menuId = $state(null);
  let menuAt = $state({ x: 0, y: 0, flip: false, room: 420 });
  const menuMsg = $derived(menuId ? comms.activeMessages.find(x => x.id === menuId) || null : null);
  const menuParsed = $derived(menuMsg && menuMsg.direction !== 'note'
    ? parsedById.get(menuMsg.id) || null
    : null);
  const menuCands = $derived.by(() => {
    const p = menuParsed;
    if (!p || !ctxClient) return [];
    return p.candidates.filter(c => c.confidence >= 0.5 && c.dateISO >= todayISO()).slice(0, 2);
  });
  const menuLeadCand = $derived.by(() => {
    const p = menuParsed;
    if (!p || activeThread?.matchedKind !== 'lead') return null;
    return p.candidates.find(c => c.confidence >= 0.5 && c.dateISO >= todayISO()) || null;
  });
  // Access instructions + pet warnings scraped from this text. Filing them is
  // the highest-value one-tap in the pane: a throwaway "gate code is 4482"
  // becomes permanent crew knowledge.
  const menuFacts = $derived.by(() => {
    const e = menuParsed?.entities;
    if (!e || !ctxClient) return null;
    const access = e.access || [], pets = e.pets || [];
    const count = access.length + pets.length;
    if (!count) return null;
    const kind = access.length && pets.length
      ? (count + ' notes')
      : (access.length ? (access.length === 1 ? 'this access note' : access.length + ' access notes')
                       : (pets.length === 1 ? 'this pet note' : pets.length + ' pet notes'));
    return { access, pets, count, kind };
  });

  function openMsgMenu(m, el) {
    const r = el?.getBoundingClientRect?.();
    if (r && typeof window !== 'undefined') {
      // Open into whichever side of the bubble has more room, and never ask
      // for more height than that side actually has.
      const above = r.top - 12;
      const below = window.innerHeight - r.bottom - 12;
      const flip = below > above;
      menuAt = {
        x: Math.round(Math.min(Math.max(r.left + r.width / 2, 150), window.innerWidth - 150)),
        y: Math.round(flip ? r.bottom + 8 : r.top - 8),
        flip,
        room: Math.round(Math.max(180, flip ? below : above))
      };
    }
    menuId = m.id;
  }
  function closeMsgMenu() { menuId = null; }
  function runMsgAction(fn) {
    closeMsgMenu();
    fn?.();
  }

  // Long-press on touch — 450ms, cancelled by any real movement so a scroll
  // never opens a menu. Desktop uses hover + right-click instead.
  let pressTimer = null;
  let pressOrigin = null;
  let longFired = false;
  // WHICH bubble the finger is currently on. 450ms is a long time to hold
  // something that gives no sign it is being held — the gesture was
  // undiscoverable and, worse, indistinguishable from a dead surface, so
  // people lifted at 300ms and concluded there was no menu. The bubble now
  // settles under the finger for the whole hold. It is a state, not an
  // animation, so it also survives the reduced-motion block below.
  let pressingId = $state(null);
  function startPress(e, m) {
    longFired = false;
    if (e.pointerType === 'mouse') return;
    cancelPress();
    pressOrigin = { x: e.clientX, y: e.clientY };
    pressingId = m.id;
    const el = e.currentTarget;
    pressTimer = setTimeout(() => {
      pressTimer = null;
      longFired = true;
      // The menu's own selection ring takes over from here; leaving the press
      // state on would stack two treatments on one bubble.
      pressingId = null;
      openMsgMenu(m, el);
      haptic(HAPTIC.hold);   // long-press mode entry — the heaviest tick in the grammar
    }, 450);
  }
  // A long-press that landed on an in-bubble control (a bookable date mark)
  // must not ALSO fire that control when the finger lifts.
  function guardClick(e) {
    if (!longFired) return;
    longFired = false;
    e.preventDefault();
    e.stopPropagation();
  }
  function movePress(e) {
    if (!pressTimer || !pressOrigin) return;
    if (Math.abs(e.clientX - pressOrigin.x) > 10 || Math.abs(e.clientY - pressOrigin.y) > 10) cancelPress();
  }
  function cancelPress() {
    if (pressTimer) clearTimeout(pressTimer);
    pressTimer = null;
    pressOrigin = null;
    pressingId = null;
  }

  // Outside-press / Escape / scroll all dismiss the menu. Registered a tick
  // late so the gesture that opened it can't immediately close it.
  $effect(() => {
    if (!menuId) return;
    const onDown = (e) => { if (!e.target?.closest?.('.msg-menu')) closeMsgMenu(); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeMsgMenu(); } };
    const el = scrollEl;
    const t = setTimeout(() => {
      document.addEventListener('pointerdown', onDown, true);
      document.addEventListener('keydown', onKey, true);
      el?.addEventListener('scroll', closeMsgMenu, { passive: true });
      window.addEventListener('resize', closeMsgMenu);
    }, 0);
    return () => {
      clearTimeout(t);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      el?.removeEventListener('scroll', closeMsgMenu);
      window.removeEventListener('resize', closeMsgMenu);
    };
  });

  // Brain-to-record: persist the scraped facts onto the client's profile.
  async function saveFacts(facts) {
    if (!ctxClient || !facts) return;
    try {
      const n = await addClientKnowledge(ctxClient.id, { access: facts.access, pets: facts.pets });
      if (n > 0) toast.success('Saved ' + n + ' fact' + (n === 1 ? '' : 's') + ' to ' + (ctxClient.name || 'the client'));
      else toast.success('Already on file');
    } catch (e) { toast.error(actionFailed('save those facts to the profile', e)); }
  }

  // Walk the search to its active hit — centre it, don't yank the stream.
  $effect(() => {
    const h = activeHit;
    const el = scrollEl;
    if (!h || !el) return;
    const raf = requestAnimationFrame(() => {
      for (const n of el.querySelectorAll('[data-mid]')) {
        if (n.dataset.mid === String(h.msgId)) {
          n.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
          break;
        }
      }
    });
    return () => cancelAnimationFrame(raf);
  });

  // Quick replies for the matched kind — and for a client, only the lines
  // the moment calls for: job-day lines on a job day, an apology under a
  // complaint, "move it?" only when something is booked. The chips the
  // route already computed (smartReplies: On the way, Thanks) win over the
  // generic line that says the same thing.
  const smartRepliesForActive = $derived.by(() => {
    const kind = activeThread?.matchedKind || 'unknown';
    if (kind !== 'client') return SMART_REPLIES[kind] || SMART_REPLIES.unknown;
    const msgs = comms.activeMessages.filter((m) => m.direction !== 'note' && m.body);
    const last = msgs[msgs.length - 1];
    const p = last && last.direction === 'in' ? parsedById.get(last.id) : null;
    const t = todayISO();
    const d = new Date(); d.setDate(d.getDate() + 1);
    const tm = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const mine = ctxClient ? store.jobs.filter((j) => j.clientId === ctxClient.id) : [];
    const todays = mine.find((j) => j.date === t);
    const ctxKeys = new Set((smartReplies || []).map((r) => r.key));
    const on = {
      sorry: !!p && (p.intent === 'complaint' || p.intent === 'damage'),
      today: !!todays && !isJobDone(todays),
      done: !!todays && isJobDone(todays) && !ctxKeys.has('thanks'),
      tomorrow: mine.some((j) => j.date === tm),
      booked: mine.some((j) => (j.date || '') >= t && !isJobDone(j)),
      any: true
    };
    return SMART_REPLIES.client
      .filter((r) => on[r.when] && !(r.text === 'On our way now.' && ctxKeys.has('omw')))
      .map((r) => r.text);
  });

  // Live template preview as user types
  const composePreview = $derived.by(() => renderTemplate(compose, composeContext));

  // ─── Actions ───
  function applyTemplate(tpl) {
    setCompose(renderTemplate(tpl.body, composeContext));
    pickerOpen = false;
    composerEl?.focus();
  }
  // A popover that only closes by re-clicking its own trigger is a trap —
  // dismiss the template list on any press outside it. (Presses INSIDE still
  // reach the item, so applyTemplate / Manage templates are untouched.)
  $effect(() => {
    if (!pickerOpen) return;
    const onDown = (e) => { if (!e.target?.closest?.('.picker-wrap')) pickerOpen = false; };
    const t = setTimeout(() => document.addEventListener('pointerdown', onDown, true), 0);
    return () => { clearTimeout(t); document.removeEventListener('pointerdown', onDown, true); };
  });
  function applySmartReply(text) {
    setCompose(text);
    composerEl?.focus();
  }
  function useSmartReply(r) {
    setCompose(r.body, 'sms'); // persisted here, so the mode-change reload is a no-op
    // In-gesture focus — the deferred focus() lost the user-activation window
    // and the phone keyboard would not rise (see useDraft).
    composerEl?.focus?.();
  }

  async function doSend() {
    if (!activeThread || !compose.trim() || sending) return;
    // THE CONSENT RAIL. Twilio hard-rejects a send to a STOP'd number with
    // 21610 — before this, the composer was fully live, Sam typed, pressed
    // send, and got "Send failed: <raw Twilio error>" with no idea why. The
    // app has known since the moment the STOP arrived; it just never said so.
    // Refuse here rather than at the wire, and say what still works.
    if (composeMode === 'sms' && consent.blocked) {
      toast.error(consentSentence(consent));
      return;
    }
    // Whether the keyboard is up right now. holdFocus keeps the Send tap
    // from blurring the textarea, so normally focus never leaves — this is
    // the backstop for anything that still steals it mid-send (a toast
    // grabbing a frame, a browser quirk): if you were typing when you hit
    // Send, you are still typing after it. Between-messages keyboard
    // bounce is the single most-felt failure in a messaging app.
    const keepKb = typeof document !== 'undefined' && document.activeElement === composerEl;
    sending = true;
    try {
      if (composeMode === 'note') {
        await addInternalNote(activeThread.id, compose.trim());
        toast.success('Note added');
      } else {
        const scheduledMs = scheduleAt ? new Date(scheduleAt).getTime() : null;
        const result = await sendSMS({
          toPhone: activeThread.phone,
          body: composePreview,
          clientId: activeThread.matchedKind === 'client' ? activeThread.matchedId : null,
          leadId:   activeThread.matchedKind === 'lead'   ? activeThread.matchedId : null,
          sender:   'v2-app',
          scheduledFor: scheduledMs,
          handoff: true
        });
        // Offline is not a failure and it is not a send. The outbox holds the
        // text and fires it under the SAME requestId the moment signal comes
        // back, so it can never land twice — and the operator needs to know it
        // has not gone yet before they retype it.
        if (result?.handedOff) toast.info(handoffSentence(result, activeThread.phone));
        else if (result?.queued) toast.info("No signal — it'll send by itself when you're back in range.");
        else toast.success(scheduledMs ? reminderLabel(scheduleAt) : 'Sent');
      }
      // Commit tick. A send is the one thing in this pane that leaves the
      // device, and on a phone the toast is often behind the keyboard — the
      // 10ms is the receipt you feel without looking.
      haptic(HAPTIC.commit);
      compose = '';
      clearDraft(activeThread.id, composeMode);
      scheduleAt = '';
      scheduleOpen = false;
    } catch (e) {
      // sendSMS already rejects with the human sentence (lib/firestore.js
      // FAIL_REASON, keyed by kind). Prefixing it with a label printed a
      // heading over an explanation, and pasting `e.message` raw was how a
      // Twilio stack trace reached a toast in the first place. An internal
      // note does not go through sendSMS, so its failure still needs
      // translating — a Firestore code is not a sentence.
      toast.error(composeMode === 'note' ? actionFailed('add that note', e) : e.message);
    } finally {
      sending = false;
      if (keepKb) composerEl?.focus?.();
    }
  }

  // Retry a failed send: drop the failed pending entry and re-fire sendSMS
  // with the same body. The new attempt creates a fresh pending row.
  async function retryFailed(p) {
    // Retry is only ever offered on the OPEN thread's pending rows
    // (pendingForActive), so this thread's consent is the right rail — and a
    // retry into a STOP'd number is the exact shape that fails twice and
    // teaches the operator nothing.
    if (consent.blocked) { toast.error(consentSentence(consent)); return; }
    const i = comms.pendingSends.findIndex(x => x.tempId === p.tempId);
    if (i >= 0) comms.pendingSends.splice(i, 1);
    try {
      const t = comms.threads.find(x => x.id === p.threadId);
      const result = await sendSMS({
        toPhone: p.toPhone || t?.phone,
        body: p.body,
        clientId: t?.matchedKind === 'client' ? t?.matchedId : null,
        leadId:   t?.matchedKind === 'lead'   ? t?.matchedId : null,
        sender:  'v2-app',
        // THE SAME CLAIM. A retry of a row whose first attempt may have got
        // through re-uses its requestId, so the server dedupes instead of
        // texting the customer the same words twice.
        requestId: p.requestId
      });
      if (result?.queued) toast.info("No signal — it'll send by itself when you're back in range.");
      else toast.success('Resent');
    } catch (e) { toast.error(e.message); }
  }
  function dismissFailed(tempId) {
    const i = comms.pendingSends.findIndex(x => x.tempId === tempId);
    if (i >= 0) comms.pendingSends.splice(i, 1);
  }

  // ─── The record catches up with the carrier ─────────────────────────────
  // `smsUnreachable` is the flag the drills, the chase queue and the campaign
  // audience already read — and until now it could only be stamped from a
  // campaign drill. So an ad-hoc text to a landline bounced, said nothing,
  // and bounced again the next month. This sets it from the thread the bounce
  // actually landed in, with the carrier's own reason attached.
  let flagging = $state(false);
  async function markUnreachable(reason) {
    const kind = activeThread?.matchedKind;
    const id = activeThread?.matchedId;
    if (!kind || kind === 'unknown' || id == null || flagging) return;
    flagging = true;
    try {
      // The whole verdict rides, not just the sentence: flagUnreachable files
      // `reason.code` as smsUnreachableCode, which is the field consentOf()
      // reads back when the rail explains why this number is dead.
      await flagUnreachable([{ kind, id, reason }], { reason: reason?.why || '' });
      toast.success('Marked unreachable on their record');
      haptic(HAPTIC.commit);
    } catch (e) {
      toast.error(actionFailed('mark that number unreachable', e));
    } finally {
      flagging = false;
    }
  }

  // ─── A staged reminder is fired by a person, or it is not fired ─────────
  // Both halves live under the bubble that holds the text, because that is
  // where the operator reads it. fireStagedReminder sends through the ordinary
  // path and then removes the staged doc so it cannot go twice; discard sends
  // nothing at all. No cron, no scheduler, no auto-send.
  let reminderBusy = $state(null);
  async function sendReminderNow(m) {
    if (!activeThread || reminderBusy) return;
    reminderBusy = m.id;
    try {
      await fireStagedReminder(activeThread.id, m.id);
      haptic(HAPTIC.commit);
      toast.success('Sent');
    } catch (e) {
      toast.error(e.message);
    } finally {
      reminderBusy = null;
    }
  }
  async function dropReminder(m) {
    if (!activeThread || reminderBusy) return;
    reminderBusy = m.id;
    try {
      await discardStagedReminder(activeThread.id, m.id);
      toast.success('Reminder discarded');
    } catch (e) {
      toast.error(actionFailed('discard that reminder', e));
    } finally {
      reminderBusy = null;
    }
  }

  // ─── An internal note can be taken back ─────────────────────────────────
  // Scoped hard to direction === 'note': an SMS is what was actually said to
  // a customer and this app never edits that. A note is the operator's own
  // scratch, and one typed into the wrong thread had no way out at all.
  async function removeNote(m) {
    if (!activeThread || m?.direction !== 'note') return;
    const body = m.body || '';
    const author = m.author || null;
    try {
      await deleteInternalNote(activeThread.id, m.id);
      toast.undo('Note removed', () => addInternalNote(activeThread.id, body, author), { undoVerb: 'put the note back' });
    } catch (e) {
      toast.error(actionFailed('delete that note', e));
    }
  }

  // ─── The OTHER half of a failed send ───
  // retryFailed() above covers the optimistic row that never left this tab.
  // It never covered the failure that actually bit during the Fall blast:
  // Twilio ACCEPTS the message, the row is written to Firestore, and the
  // carrier bounces it minutes or hours later as `undelivered`. By then the
  // pending row is long gone, so what the operator saw was a settled bubble
  // wearing a red "Not delivered" and offering nothing — the only way to try
  // again was to retype the text off a bubble you cannot select with a thumb.
  // Eighteen of those were found by reading a report days afterwards. Same
  // body, same thread, one tap, and the same consent rail every other send in
  // this pane goes through.
  //
  // The bounced bubble is deliberately LEFT in place after a resend. It is
  // what happened, and the fresh attempt appears below it on its own; a bubble
  // that quietly re-labels itself "Sent" is the app editing history.
  let retryingIds = $state(new Set());
  const isRetrying = (id) => retryingIds.has(id);
  async function retryMessage(m) {
    if (!m?.body || !activeThread?.phone || retryingIds.has(m.id)) return;
    if (consent.blocked) { toast.error(consentSentence(consent)); return; }
    // The rail and the button agree. A code that means this number can NEVER
    // take a text is not something to try again — from the bubble, from a
    // keyboard, or from anywhere else that reaches this function.
    const dead = failWhy(m);
    if (dead?.dead) { toast.error(dead.why + ' ' + dead.todo); return; }
    retryingIds = new Set(retryingIds).add(m.id);
    try {
      await sendSMS({
        toPhone: activeThread.phone,
        body: m.body,
        clientId: activeThread.matchedKind === 'client' ? activeThread.matchedId : null,
        leadId:   activeThread.matchedKind === 'lead'   ? activeThread.matchedId : null,
        sender:  'v2-app'
      });
      haptic(HAPTIC.commit);
      toast.success('Sent again');
    } catch (e) {
      toast.error(e.message);
    } finally {
      const next = new Set(retryingIds);
      next.delete(m.id);
      retryingIds = next;
    }
  }

  // Copy a message. The async Clipboard API is the good path, but it is gated
  // on a SECURE CONTEXT — and the crew's phones reach this app over a LAN IP
  // during testing, and any embedded webview can withhold it. There
  // `navigator.clipboard` is simply undefined, the optional chain swallowed
  // the whole call, and Copy became a button that did nothing and said
  // nothing. The execCommand path is deprecated everywhere and works
  // everywhere; it is the fallback, not the default. If even that fails the
  // operator is told, because a silent Copy is how a phone number gets
  // retyped wrong.
  function copyMsg(body) {
    if (!body) return;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(body).then(
        () => toast.success('Copied'),
        () => { if (!legacyCopy(body)) toast.error('Could not copy'); else toast.success('Copied'); }
      );
      return;
    }
    if (legacyCopy(body)) toast.success('Copied');
    else toast.error('Could not copy — select the text and copy it by hand');
  }
  // Off-screen textarea + execCommand. `readonly` rather than `disabled` so
  // iOS will still select inside it, and the -9999px park keeps the page from
  // scrolling to it mid-copy.
  function legacyCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (_) { return false; }
  }
  function quoteMsg(body) {
    // Persisted inside setCompose, so the mode-change draft reload is a no-op.
    setCompose('> ' + String(body || '').split(/\r?\n/).join('\n> ') + '\n\n', 'sms');
    composerEl?.focus();
  }

  // ─── Route-facing exports ───
  export function focusComposer(mode) {
    if (mode) composeMode = mode;
    composerEl?.focus();
  }
  export function prefillCompose(text, mode = 'sms') {
    // setCompose persists immediately — the draft-swap microtask that follows
    // a mode change reloads from localStorage, and without that write it would
    // clobber the prefilled text with the (empty) stored draft.
    setCompose(text, mode);
    // Focus inside the caller's gesture so the phone keyboard actually rises
    // (a deferred focus() falls outside the user-activation window on iOS).
    composerEl?.focus?.();
  }
  export function blurComposerIf(el) {
    if (el && el === composerEl) { composerEl.blur(); return true; }
    return false;
  }
</script>

<Panel span={12} class="pane pane-convo">
  {#if activeThread}
    <header class="cv-head">
      <div class="cv-id">
        <button
          class="cv-back"
          type="button"
          aria-label="Back to threads"
          onclick={() => onBack?.()}
        >
          <Icon name="arrow-left" size={16} />
        </button>
        <span class="cv-avatar" data-kind={activeThread.matchedKind || 'unknown'}>
          {initials(activeThread.matchedName || activeThread.phone)}
        </span>
        <div class="cv-meta">
          <div class="cv-name">
            {activeThread.matchedName || formatPhone(activeThread.phone) || 'Unknown'}
          </div>
          <!-- The identity line, in ONE mark vocabulary: a semantic dot and a
               sentence-case word. Its budget is four marks and it is now spent
               on facts that change what the operator can DO.
               DEMOTED to make room: the "client" mark. It said what the name
               directly above it, the avatar's own colour and the rail's Client
               chip all already say, and nobody has ever acted on it. "Lead"
               stays — not-a-customer-yet is a real exception. -->
          <div class="cv-line2">
            <!-- The number, ONCE. `.cv-name` directly above prints
                 `matchedName || formatPhone(phone)`, so on an unmatched
                 thread the name line IS the number and this mark was a
                 duplicate of the line above it — 80px of the 173px this row
                 has, spent saying the same thing twice and pushing 'Stopped'
                 off the edge. When a name IS matched this is the only copy,
                 so it stays. -->
            {#if activeThread.phone && activeThread.matchedName}<span class="num">{formatPhone(activeThread.phone)}</span>{/if}
            {#if consent.blocked}
              <!-- The single sharpest thing this header can say. Server-stamped
                   on the thread since the STOP arrived; read by nothing until
                   now, including on a thread with no CRM record at all. -->
              <span class="cv-mark" data-kind="stopped" title={consentSentence(consent)}>
                <span class="cv-mark-dot" aria-hidden="true"></span>Stopped{#if consent.at} {gapLabel(Date.now() - consent.at)} ago{/if}
              </span>
            {:else if consent.unreachable}
              <span
                class="cv-mark"
                data-kind="unreachable"
                title={'The carrier refused this number' + (consent.unreachable.why ? ' — ' + consent.unreachable.why : '') + '. Call them instead.'}
              >
                <span class="cv-mark-dot" aria-hidden="true"></span>Number unreachable
              </span>
            {/if}
            <!-- ───── THE TWO FACTS THE HEADER NEVER CARRIED ─────
                 Money and the next visit. Both were already computed for the
                 inbox row and the pane was the one surface in the deck that
                 never received them, so the operator typed a reply about a
                 clean without knowing an invoice was open. Money in ink,
                 tabular; the judgement lives in the dot, never in the number. -->
            {#if intel?.owedLabel}
              <button
                class="cv-mark cv-mark-act"
                data-kind="owed"
                type="button"
                title="Open the details rail"
                onclick={() => onInfo?.()}
              >
                <span class="cv-mark-dot" aria-hidden="true"></span><span class="mc-l">{intel.owedLabel} owed</span>
              </button>
            {:else if intel?.paidLabel}
              <button
                class="cv-mark cv-mark-act"
                data-kind="paid"
                type="button"
                title="Open what they paid"
                onclick={() => (intel.paidInvoiceId != null ? openInvoice(intel.paidInvoiceId) : onInfo?.())}
              >
                <span class="cv-mark-dot" aria-hidden="true"></span><span class="mc-l">{intel.paidLabel}</span>
              </button>
            {/if}
            {#if intel?.jobLabel && intel?.nextJob}
              <button
                class="cv-mark cv-mark-act"
                data-kind="job"
                type="button"
                title="Open the job"
                onclick={() => openJob(intel.nextJob.id)}
              >
                <span class="cv-mark-dot" aria-hidden="true"></span><span class="mc-l">{intel.jobLabel}</span>
              </button>
            {/if}
            {#if headCampaign}
              <!-- WHY THIS EXISTS: a text sent to 229 people was pixel-identical
                   in this thread to one Sam typed. One tap reaches the blast. -->
              <button
                class="cv-mark cv-mark-act"
                data-kind="campaign"
                type="button"
                title={'They were on this campaign. Open it.'}
                onclick={() => openCampaign(headCampaign.id)}
              >
                <span class="cv-mark-dot" aria-hidden="true"></span><span class="mc-l">{headCampaign.name} · {headCampaign.meta.label.toLowerCase()}{#if headCampaign.sentMs} {gapLabel(Date.now() - headCampaign.sentMs)} ago{/if}</span>
              </button>
            {/if}
            {#if activeThread.matchedKind === 'lead'}
              <span class="cv-mark" data-kind="lead">
                <span class="cv-mark-dot" aria-hidden="true"></span>Lead
              </span>
            {/if}
            {#if activeThread.resolved}
              <span class="cv-mark" data-kind="resolved">
                <span class="cv-mark-dot" aria-hidden="true"></span>Resolved
              </span>
            {/if}
          </div>
        </div>
      </div>
      <div class="cv-acts">
        {#if activeThread.phone}
          <a class="ic-btn" href={'tel:' + activeThread.phone} title="Call"><Icon name="phone" size={14} /></a>
        {/if}
        <!-- cv-act-fold: the triage rail desktop keeps in the open. On a phone
             these five fold into the More sheet below — a sideways-scrolling
             toolbar is a desktop idiom wearing a phone's clothes. -->
        <button class="ic-btn cv-act-fold" class:on={threadSearchOpen} type="button" title="Search in conversation" onclick={toggleThreadSearch}>
          <Icon name="search" size={14} />
        </button>
        <button class="ic-btn cv-act-fold" class:on={activeThread.pinned} type="button" title="Pin (P)" onclick={() => onPin?.(activeThread)}>
          <Icon name={activeThread.pinned ? 'star-fill' : 'star'} size={14} />
        </button>
        <button class="ic-btn cv-act-fold" type="button" title="Snooze 24h (S)" onclick={() => onSnooze?.(activeThread)}>
          <Icon name="clock" size={14} />
        </button>
        <button class="ic-btn cv-act-fold" type="button" title={activeThread.resolved ? 'Reopen' : 'Resolve'} onclick={() => onResolve?.(activeThread)}>
          <Icon name="check-circle" size={14} />
        </button>
        <button class="ic-btn cv-act-fold" type="button" title="Archive (E)" onclick={() => onArchive?.(activeThread)}>
          <Icon name="archive" size={14} />
        </button>
        <!-- Below 1280px the ContextRail cell disappears from the deck —
             this opens it as a slide-over. Hidden on wide screens (CSS). -->
        <button class="ic-btn cv-info" type="button" title="Details" onclick={() => onInfo?.()}>
          <Icon name="client" size={14} />
        </button>
        <!-- Phone only (CSS): the single overflow into the header sheet. -->
        <button
          class="ic-btn cv-more"
          type="button"
          title="More"
          aria-label="Conversation actions"
          aria-haspopup="menu"
          aria-expanded={headSheetOpen}
          onclick={() => headSheetOpen = true}
        >
          <Icon name="more-horizontal" size={16} />
        </button>
      </div>
    </header>

    {#if threadSearchOpen}
      <!-- holdFocus: walking matches with the steppers must not blur the
           find field — the keyboard dropping between every next/prev tap
           made stepping through a thread unusable on a phone. -->
      <div class="thread-search" use:holdFocus>
        <Icon name="search" size={12} />
        <input
          type="text"
          class="ts-input"
          bind:value={threadSearchQuery}
          placeholder="Find in conversation…"
          use:autofocus
          onkeydown={(e) => {
            if (e.key === 'Escape') { threadSearchOpen = false; threadSearchQuery = ''; }
            else if (e.key === 'Enter') { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); }
          }}
        />
        {#if threadSearchQuery}
          <span class="ts-count mono" class:none={!findHits.length} aria-live="polite">
            {#if findHits.length}{findPos + 1} / {findHits.length}{:else}No matches{/if}
          </span>
          <span class="ts-steps">
            <button class="ts-step" type="button" title="Previous match (Shift+Return)" aria-label="Previous match" disabled={!findHits.length} onclick={() => stepFind(-1)}>
              <Icon name="chevron-up" size={12} />
            </button>
            <button class="ts-step" type="button" title="Next match (Return)" aria-label="Next match" disabled={!findHits.length} onclick={() => stepFind(1)}>
              <Icon name="chevron-down" size={12} />
            </button>
          </span>
          <button class="ts-clear" type="button" aria-label="Clear search" onclick={() => threadSearchQuery = ''}><Icon name="close" size={10} /></button>
        {/if}
      </div>
    {/if}

    <div class="cv-scroll" bind:this={scrollEl} role="log" aria-label="Conversation">
      {#if comms.messagesLoadState === 'loading'}
        <!-- Loading is a SHAPE, not a sentence: four bubbles in the geometry
             the thread is about to have. One wrapper node, and deliberately
             NOT .bubble-row/.note-row — the route's stickToBottom counts
             those, and phantom rows would land in the unseen tally. -->
        <div class="cv-skel" role="status" aria-label="Loading messages">
          <div class="cv-skel-row"><span class="cv-skel-b" style="width:28%"></span></div>
          <div class="cv-skel-row out"><span class="cv-skel-b" style="width:55%"></span></div>
          <div class="cv-skel-row"><span class="cv-skel-b" style="width:40%"></span></div>
          <div class="cv-skel-row out"><span class="cv-skel-b" style="width:62%"></span></div>
        </div>
      {:else if comms.activeMessages.length === 0 && pendingForActive.length === 0}
        <div class="cv-none">
          <span class="cv-none-ic" aria-hidden="true"><Icon name="send" size={24} /></span>
          <p class="cv-none-title">No messages yet</p>
          {#if isTouchKb}
            <!-- No keys to press — don't offer a shortcut. The + in the bar
                 is where the note mode actually lives on this device. -->
            <p class="dim">Type below to send the first one — or use <strong>+</strong> to leave an internal note instead.</p>
          {:else}
            <p class="dim">Type below to send the first one — or press <kbd>N</kbd> to add an internal note instead.</p>
          {/if}
        </div>
      {/if}
      {#if hiddenCount > 0}
        <!-- The canvas opens on the newest messages; the rest of the thread is
             one tap up. The route holds the reader's anchor while they land,
             so pressing this never moves the message you were reading. -->
        <button class="cv-earlier" type="button" onclick={showEarlier}>
          <Icon name="chevron-up" size={12} />
          <span>Show earlier messages</span>
          <span class="cv-earlier-n">{hiddenCount}</span>
        </button>
      {/if}
      {#each groupedMessages as group (group.key)}
        <div class="date-divider"><span>{group.label}</span></div>
        {#each group.items as row (row.m.id)}
          {@const m = row.m}
          {#if m.direction === 'note'}
            <div class="note-row" data-mid={m.id} class:run-start={row.runStart}>
              <div
                class="note"
                class:menu-open={menuId === m.id}
                class:pressing={pressingId === m.id}
                role="article"
                aria-roledescription="Internal note"
                oncontextmenu={(e) => { e.preventDefault(); openMsgMenu(m, e.currentTarget); }}
                onpointerdown={(e) => startPress(e, m)}
                onpointermove={movePress}
                onpointerup={cancelPress}
                onpointercancel={cancelPress}
                onclickcapture={guardClick}
              >
                <span class="note-tag">Internal note</span>
                <p class="note-body">{#each segsFor(m) as s, si (si)}{#if s.find}<mark class="find-hit" class:on={isActiveHit(m, s)}>{s.text}</mark>{:else}{s.text}{/if}{/each}</p>
                <span class="note-meta">{m.author || 'admin'} · {fullTs(m.ts)}</span>
                <div class="msg-actions">
                  <button class="ma-btn" type="button" onclick={() => copyMsg(m.body)} title="Copy" aria-label="Copy note"><Icon name="copy" size={11} /></button>
                </div>
              </div>
            </div>
          {:else}
            {@const isOut = m.direction === 'out'}
            {@const st = isOut ? sendState(m) : null}
            <!-- Two independent questions, and they used to be one. TIME is a
                 per-run fact (once at the end of a burst, and not at all when
                 the block pill overhead already printed that minute). STATE is
                 a per-thread fact: the newest thing Sam sent says whether it
                 landed, and nothing else does unless it went wrong. Folding
                 them into one flag meant suppressing a redundant timestamp
                 would also have swallowed the delivery read. -->
            {@const showState = !!st && (m.id === lastOutId || !!st.tone)}
            <!-- When an optimistic bubble is about to join this run, the tail
                 corner and the run's one timestamp belong to IT, not to this
                 row. Handing them over BEFORE the snapshot lands is what stops
                 the group re-forming under the reader a second later. -->
            {@const tailKept = row.runEnd && !(row === lastRow && pendingJoins[0])}
            {@const showTime = tailKept && !row.timeIsRedundant}
            <!-- WHO sent it, on a crew. Nothing in the app had ever said, so
                 "we told them nine" and "who told them nine" were the same
                 screen. Once per run, and never on your own sends. -->
            {@const showBy = tailKept ? senderLabel(m, store.currentUser?.email || '') : ''}
            {@const showMeta = showTime || showState || !!m.scheduledFor || !!showBy}
            {@const media = mediaOf(m)}
            {@const camp = isOut ? campSendOf(m) : campReplyOf(m)}
            <div class="bubble-row" class:out={isOut} class:run-start={row.runStart} class:run-end={tailKept} data-mid={m.id}>
              <div class="bubble-wrap" class:menu-open={menuId === m.id} class:pressing={pressingId === m.id}>
                <div
                  class="bubble"
                  class:out={isOut}
                  class:scheduled={m.status === 'scheduled'}
                  class:run-mid={!row.runStart}
                  class:run-tail={tailKept}
                  title={fullTs(m.ts)}
                  role="article"
                  aria-roledescription={isOut ? 'Sent message' : 'Received message'}
                  oncontextmenu={(e) => { e.preventDefault(); openMsgMenu(m, e.currentTarget); }}
                  onpointerdown={(e) => startPress(e, m)}
                  onpointermove={movePress}
                  onpointerup={cancelPress}
                  onpointercancel={cancelPress}
                  onclickcapture={guardClick}
                >{#if m.body}<span class="bubble-text">{#each segsFor(m) as s, si (si)}{#if s.hit && bookable(s.cand)}<button type="button" class="sched-hit act" class:find={s.find} class:on={isActiveHit(m, s)} title={'Book ' + s.cand.label} onclick={() => bookCandidate(s.cand, m.id)}>{s.text}</button>{:else if s.hit}<mark class="sched-hit" class:find={s.find} class:on={isActiveHit(m, s)} title="Scheduling language the brain read">{s.text}</mark>{:else if s.find}<mark class="find-hit" class:on={isActiveHit(m, s)}>{s.text}</mark>{:else if s.link}<a class="bubble-link" href={s.link.href} target={s.link.kind === 'tel' ? null : '_blank'} rel="noopener noreferrer" onclick={guardClick}>{s.text}</a>{:else}{s.text}{/if}{/each}</span>{/if}{#if media.urls.length}<div class="mms" class:solo={media.urls.length === 1} class:with-text={!!m.body}>{#each media.urls as url, i (url + '|' + i)}{#if isBroken(brokenMedia, url)}<span class="mms-gone"><Icon name="image" size={13} /><span>Photo unavailable — the link it came on has expired.</span></span>{:else}<a class="mms-tile" href={url} target="_blank" rel="noopener noreferrer" aria-label={mediaAlt(m, i, media.urls.length) + ' — open full size'}><img src={url} alt={mediaAlt(m, i, media.urls.length)} loading="lazy" decoding="async" onerror={() => markMediaBroken(url)} /></a>{/if}{/each}</div>{/if}{#if media.lost}<p class="mms-lost" class:with-text={!!m.body || !!media.urls.length}><Icon name="paperclip" size={11} /><span>{lostLine(media.missing)} It may still be in your phone's messages.</span></p>{/if}{#if !m.body && !media.urls.length && !media.lost}<span class="bubble-text bubble-empty">(empty message)</span>{/if}</div>
                {#if camp && (isOut || camp.first)}
                  <!-- ───── THE CAMPAIGN LINK, in the conversation itself ─────
                       Outbound: this bubble was a blast, not a personal text.
                       Inbound:  THIS REPLY IS A RESULT. Without this line
                       nobody can answer whether a campaign made money — the
                       reply and the blast that caused it lived on two screens
                       that did not point at each other. Both are buttons; both
                       land on the campaign. -->
                  <button
                    class="msg-camp"
                    class:reply={!isOut}
                    type="button"
                    onclick={() => openCampaign(camp.campId)}
                    title={isOut
                      ? (camp.how === 'match'
                        ? 'Sent by this campaign — matched on the message body and the send window. Open the campaign.'
                        : 'Sent by this campaign — recorded at send time. Open the campaign.')
                      : 'This reply landed after that campaign, with nothing sent in between. Open it.'}
                  >
                    <span class="mc-dot" aria-hidden="true"></span>
                    {#if isOut}
                      <span class="mc-l">{camp.name}</span>
                      {#if outcomeMeta(camp.outcome).label}<span class="mc-s">· {outcomeMeta(camp.outcome).label.toLowerCase()}</span>{/if}
                    {:else}
                      <span class="mc-l">Reply · {gapLabel(camp.gapMs)} after {camp.name}</span>
                    {/if}
                  </button>
                {/if}
                {#if showMeta}
                  <div class="msg-meta">
                    {#if showTime}<span class="mm-time" title={fullTs(m.ts)}>{clockOf(m.ts)}</span>{/if}
                    {#if showState}
                      <span class="mm-state" data-tone={st.tone}>{#if st.tone}<span class="mm-dot" aria-hidden="true"></span>{/if}{st.label}</span>
                    {/if}
                    <!-- WHY it bounced. "Not delivered" alone made a landline
                         look like a flaky minute, and the app knew the
                         difference the whole time. -->
                    {#if showBy}<span class="mm-by">{showBy}</span>{/if}
                    {#if showState && st.why}<span class="mm-why" title={st.why}>{st.why}</span>{/if}
                    {#if m.scheduledFor && m.status !== 'scheduled'}
                      <span class="mm-state">for {fmtWhen(m.scheduledFor)}</span>
                    {/if}
                  </div>
                {/if}
                {#if isOut && m.status === 'scheduled'}
                  <!-- A staged reminder, and the two things a person can do
                       with one. Nothing else fires it: this app has no
                       scheduler and is not getting one. -->
                  <div class="bubble-retry-row">
                    <button class="bubble-retry amber" type="button" disabled={reminderBusy === m.id} onclick={() => sendReminderNow(m)}>
                      <Icon name="send" size={11} />
                      {reminderBusy === m.id ? 'Sending…' : 'Send now'}
                    </button>
                    <button class="bubble-retry ghost" type="button" disabled={reminderBusy === m.id} onclick={() => dropReminder(m)}>
                      <Icon name="close" size={11} /> Discard
                    </button>
                  </div>
                {:else if isOut && st?.tone === 'red' && m.body && activeThread?.phone}
                  {@const why = failWhy(m)}
                  <!-- A dead end became an action, and then an HONEST one.
                       "Send again" under a landline bounce invites the same
                       failure a second time, and under a STOP it invites a
                       complaint. What is offered here is what the carrier's own
                       code says can actually work. 44px floor on a phone. -->
                  {#if st.dead || why?.action !== 'none'}
                    <div class="bubble-retry-row">
                      {#if st.dead}
                        <a class="bubble-retry" href={'tel:' + activeThread.phone}>
                          <Icon name="phone" size={11} /> Call them
                        </a>
                        {#if activeThread.matchedKind && activeThread.matchedKind !== 'unknown' && activeThread.matchedId != null}
                          <button class="bubble-retry ghost" type="button" disabled={flagging} onclick={() => markUnreachable(why)}>
                            <Icon name="close" size={11} />
                            {flagging ? 'Marking…' : 'Mark number unreachable'}
                          </button>
                        {/if}
                      {:else}
                        <button
                          class="bubble-retry"
                          type="button"
                          disabled={isRetrying(m.id)}
                          onclick={() => retryMessage(m)}
                        >
                          <Icon name="send" size={11} />
                          {isRetrying(m.id) ? 'Sending…' : 'Send again'}
                        </button>
                      {/if}
                      {#if why?.todo}<span class="bubble-todo">{why.todo}</span>{/if}
                    </div>
                  {/if}
                {/if}
                <div class="msg-actions">
                  <!-- A photo-only text has nothing to copy or quote. An
                       enabled control that silently copies "" is worse than
                       no control. -->
                  {#if m.body}<button class="ma-btn" type="button" onclick={() => copyMsg(m.body)} title="Copy" aria-label="Copy message"><Icon name="copy" size={11} /></button>{/if}
                  {#if !isOut && m.body}<button class="ma-btn" type="button" onclick={() => quoteMsg(m.body)} title="Quote in reply" aria-label="Quote in reply"><Icon name="reply" size={11} /></button>{/if}
                  <button class="ma-btn" type="button" aria-label="More actions" aria-haspopup="menu" title="More actions" onclick={(e) => openMsgMenu(m, e.currentTarget.closest('.bubble-wrap'))}><Icon name="more-horizontal" size={11} /></button>
                </div>
              </div>
            </div>
          {/if}
        {/each}
      {/each}
      {#each pendingForActive as p, pi (p.tempId)}
        <div class="bubble-row out" class:run-start={!pendingJoins[pi]} class:run-end={pi === pendingForActive.length - 1}>
          <div class="bubble-wrap">
            <div
              class="bubble out pending"
              class:run-mid={pendingJoins[pi]}
              class:run-tail={pi === pendingForActive.length - 1}
              class:failed={p.status === 'failed'}
            ><span class="bubble-text">{p.body}</span></div>
            <div class="msg-meta">
              {#if p.status === 'failed'}
                <span class="mm-state" data-tone="red"><span class="mm-dot" aria-hidden="true"></span>Not sent</span>
                {#if p.error}<span class="mm-why" title={p.error}>{p.error}</span>{/if}
              {:else if p.status === 'queued'}
                <!-- Offline. The outbox holds it and fires it under the same
                     requestId the moment signal returns, so it cannot land
                     twice. That is not a failure: provenance ink, no dot. -->
                <span class="mm-state">Queued · sends when you have signal</span>
              {:else if p.status === 'scheduled'}
                <span class="mm-state" data-tone="amber"><span class="mm-dot" aria-hidden="true"></span>{p.scheduledFor ? reminderLabel(p.scheduledFor) : 'Reminder · you send it'}</span>
              {:else}
                <span class="mm-state sending"><span class="mm-pip" aria-hidden="true"></span>Sending</span>
              {/if}
            </div>
            {#if p.status === 'failed'}
              <div class="bubble-retry-row">
                <button class="bubble-retry" type="button" onclick={() => retryFailed(p)}>
                  <Icon name="send" size={11} /> Retry
                </button>
                <button class="bubble-retry ghost" type="button" onclick={() => dismissFailed(p.tempId)} title="Discard" aria-label="Discard failed message">
                  <Icon name="close" size={11} />
                </button>
              </div>
            {/if}
          </div>
        </div>
      {/each}
    </div>

    <!-- holdFocus: every control in this footer keeps the keyboard up — a
         tap on Send / a chip / the mode toggle must not blur the textarea
         (blur drops the keyboard, refocus bounces it back). The schedule
         datetime input stays focusable; the action exempts form fields. -->
    <footer class="composer" use:holdFocus>
      {#if consent.blocked || consent.unreachable}
        <!-- ───── THE CONSENT RAIL ─────
             The server has stamped this on the thread document since the
             moment the STOP arrived — and no screen in this app had ever read
             the field. The composer stayed live, Sam typed, Twilio rejected
             the send with 21610, and he got a raw error string. Worse on an
             UNMATCHED number: the rail renders its consent toggle only inside
             a client or lead branch, so a cold number that replied STOP showed
             nothing anywhere.
             This is a STATE, not an alert: hairline, one dot, no fill. It says
             what is blocked and what still works, and it never offers to undo
             a customer's STOP from here — that decision belongs on the record,
             where there is exactly one control for it. -->
        <div class="consent-bar" data-tone={consent.blocked ? 'red' : 'amber'} role="status">
          <span class="cb-dot" aria-hidden="true"></span>
          <div class="cb-said">
            {#if consent.blocked}
              <span class="cb-l">
                {#if consent.keyword}They replied {consent.keyword}{:else if consent.source === 'crm'}Marked opted out{:else}They opted out{/if}{#if consent.at}{' · '}{gapLabel(Date.now() - consent.at)} ago{/if}
              </span>
              <span class="cb-s">Texts to this number are blocked. Notes and calls still work.</span>
              {#if consent.degraded === 'crm'}
                <!-- functions/index.js texts the owner "thread flagged; CRM row
                     NOT flagged - check the app" and there has never been a
                     screen that could show him. This is that screen. -->
                <span class="cb-s cb-warn">Their CRM record is NOT flagged — a campaign could still pick them up. Fix it under Details.</span>
              {:else if consent.degraded === 'thread'}
                <span class="cb-s cb-warn">They have since asked to resume, but their record still says opted out. Fix it under Details.</span>
              {/if}
            {:else}
              <span class="cb-l">The carrier refused this number</span>
              <span class="cb-s">{consent.unreachable.why || 'It may be a landline or disconnected.'} Calling still works.</span>
            {/if}
          </div>
          {#if consent.blocked}
            <div class="cb-acts">
              <button class="suggest-act" type="button" onclick={() => { composeMode = 'note'; composerEl?.focus?.(); }}>
                <Icon name="edit" size={11} /> Internal note
              </button>
              {#if activeThread.phone}
                <a class="suggest-act" href={'tel:' + activeThread.phone}>
                  <Icon name="phone" size={11} /> Call
                </a>
              {/if}
            </div>
          {/if}
        </div>
      {/if}
      {#if suggestion}
        <!-- Non-invasive scheduling prompt: one slim row, driven by what
             the latest text actually says. Dismiss and it stays gone for
             that message. -->
        <div class="suggest" role="status">
          <span class="suggest-eye"><Icon name={suggestion.kind === 'confirm' ? 'check' : (suggestion.kind === 'promise' || suggestion.kind === 'paid') ? 'dollar' : suggestion.kind === 'facts' ? 'pin' : suggestion.kind === 'lead' ? 'leads' : suggestion.kind === 'cancel' ? 'close' : 'calendar'} size={11} /></span>
          {#if suggestion.kind === 'book'}
            {#if suggestion.job}
              <span class="suggest-text">Already booked {relativeDay(suggestion.job.date)} —</span>
              <button class="suggest-act primary" type="button" disabled={moving} onclick={() => moveFromBook(suggestion.job, suggestion.cands[0], suggestion.msgId)}>
                <Icon name="jobs" size={11} /> {moving ? 'Moving…' : 'Move ' + relativeDay(suggestion.job.date) + ' → ' + suggestion.cands[0].label}
              </button>
              <button class="suggest-act" type="button" onclick={() => bookCandidate(suggestion.cands[0], suggestion.msgId)}>
                <Icon name="jobs" size={11} /> Book as new
              </button>
            {:else}
            <span class="suggest-text">{ctxClient?.name?.split(' ')[0] || 'They'} mentioned a time —</span>
            {#each suggestion.cands as c (c.dateISO + (c.time || ''))}
              <button class="suggest-act primary" type="button" onclick={() => bookCandidate(c, suggestion.msgId)}>
                <Icon name="jobs" size={11} /> Book {c.label}
              </button>
            {/each}
            {/if}
          {:else if suggestion.kind === 'confirm'}
            <span class="suggest-text">Sounds like a yes —</span>
            <button class="suggest-act primary" type="button" onclick={() => confirmUpcoming(suggestion.job, suggestion.msgId)}>
              <Icon name="check" size={11} /> Confirm {relativeDay(suggestion.job.date)}{suggestion.job.time ? ' · ' + fmtTime(suggestion.job.time) : ''}
            </button>
          {:else if suggestion.kind === 'reschedule'}
            <span class="suggest-text">They want to move {relativeDay(suggestion.job.date)} —</span>
            {#if suggestion.cand}
              <!-- MOVE, not book. The primary used to open the booking modal,
                   which creates a second job and leaves the first one standing. -->
              <button
                class="suggest-act primary"
                type="button"
                disabled={moving}
                onclick={() => moveUpcoming(suggestion.job, suggestion.cand, suggestion.msgId)}
              >
                <Icon name="jobs" size={11} /> {moving ? 'Moving…' : 'Move ' + relativeDay(suggestion.job.date) + ' → ' + suggestion.cand.label}
              </button>
              <button class="suggest-act" type="button" onclick={() => bookCandidate(suggestion.cand, suggestion.msgId)}>
                <Icon name="jobs" size={11} /> Book as new
              </button>
            {/if}
            <button class="suggest-act" type="button" onclick={() => { openJob(suggestion.job.id); }}>
              <Icon name="edit" size={11} /> Open job
            </button>
          {:else if suggestion.kind === 'cancel'}
            <span class="suggest-text">Cancel request for {relativeDay(suggestion.job.date)} —</span>
            <button class="suggest-act" type="button" onclick={() => { openJob(suggestion.job.id); }}>
              <Icon name="edit" size={11} /> Open job
            </button>
          {:else if suggestion.kind === 'promise'}
            {#if suggestion.invoice.promisedAt}
              <span class="suggest-text quiet">Promise on file · {suggestion.invoice.promisedAt}</span>
            {:else}
              <span class="suggest-text">They promised to pay {suggestion.cand.label} —</span>
              <button class="suggest-act primary" type="button" onclick={() => logPromise(suggestion.invoice, suggestion.cand)}>
                <Icon name="check" size={11} /> Log promise · {suggestion.cand.label}
              </button>
            {/if}
          {:else if suggestion.kind === 'paid'}
            <span class="suggest-text">{ctxClient?.name?.split(' ')[0] || 'They'} says it's sent —</span>
            <button class="suggest-act primary" type="button" onclick={() => navigate('/money?etransfer=1')}>
              <Icon name="dollar" size={11} /> Match payment
            </button>
          {:else if suggestion.kind === 'facts'}
            <span class="suggest-text">New {newFacts?.label} in this text —</span>
          {:else if suggestion.kind === 'lead'}
            <span class="suggest-text">Lead mentioned {suggestion.cands[0].label} —</span>
            <button class="suggest-act primary" type="button" onclick={() => openLead(activeThread.matchedId)}>
              <Icon name="leads" size={11} /> Open lead to book
            </button>
          {/if}
          {#if newFacts && newFacts.msgId === suggestion.msgId}
            <button class="suggest-act" class:primary={suggestion.kind === 'facts'} type="button" onclick={() => saveFacts(newFacts)} title="Add to {ctxClient?.name || 'the client'}'s card so the crew sees it">
              <Icon name="pin" size={11} /> Save to card
            </button>
          {/if}
          {#if draftedReply && !(draftInsertedFor === comms.activeThreadId && compose.trim())}
            <button class="suggest-act" type="button" onclick={useDraft} title="Fill the composer with a written reply — you review + send">
              <Icon name="reply" size={11} /> Draft reply
            </button>
          {/if}
          <button class="suggest-x" type="button" title="Dismiss" onclick={() => dismissSuggestion(suggestion.msgId)}>
            <Icon name="close" size={11} />
          </button>
        </div>
      {:else if draftedReply && compose.trim() !== draftedReply.trim() && !(draftInsertedFor === comms.activeThreadId && compose.trim())}
        <!-- No scheduling action, but the last text still deserves a reply
             (price ask, generic booking interest) — offer the draft alone.
             Once it is in the box the offer stands down: the "not sent yet"
             line over the field says the same thing from there, and two
             strips about one draft is what made the phone composer tall.
             The box is compared by text as well as by the insert mark: a
             draft taken yesterday comes back from storage on reopen with
             the mark gone, and the offer stood over its own words. -->
        <!-- The draft itself, one line, so it can be judged before it is
             taken — "A reply is written — Use the draft" asked for a tap to
             find out what it said. -->
        <div class="suggest suggest-draft" role="status">
          <span class="suggest-eye"><Icon name="reply" size={11} /></span>
          <span class="suggest-text draft-line" title={draftedReply}>{draftedReply}</span>
          <button class="suggest-act primary" type="button" onclick={useDraft} aria-label="Use this drafted reply">
            Use it
          </button>
        </div>
      {/if}

      <div class="composer-toggle">
        <button class="ct-pill" class:active={composeMode === 'sms'} onclick={() => composeMode = 'sms'} type="button">
          <Icon name="send" size={11} /> SMS
        </button>
        <button class="ct-pill" class:active={composeMode === 'note'} onclick={() => composeMode = 'note'} type="button">
          <Icon name="edit" size={11} /> Internal note
        </button>
      </div>

      <!-- A smart reply exists only to become a text. With texts blocked it is
           an affordance that cannot work, so it goes — rather than filling the
           composer with words that will be refused. -->
      <!-- One suggestion at a time: when a whole reply is already drafted
           above (Use it), the quick-reply chips would be a second, competing
           row of suggestions over the box. They come back once it's used. -->
      {#if composeMode === 'sms' && !sendBlocked && !draftShowing && !compose.trim() && (smartReplies.length > 0 || smartRepliesForActive.length > 0)}
        <div class="smart-replies">
          {#if smartReplies.length > 0}
            {#each smartReplies as r (r.key)}
              <button class="sr ctx" data-tone={r.tone} type="button" onclick={() => useSmartReply(r)}>
                <span class="sr-dot" aria-hidden="true"></span>{r.label}
              </button>
            {/each}
          {/if}
          {#each smartRepliesForActive as r}
            <button class="sr sr-generic" type="button" onclick={() => applySmartReply(r)}>{r}</button>
          {/each}
        </div>
      {/if}

      <!-- ce-row is `display:contents` above 720px — the desktop composer is
           unchanged, ce-area stays a direct flex child of the footer. On a
           phone it becomes the message bar: [+] [pill field with send in it]. -->
      <div class="ce-row">
        <button
          class="ce-plus"
          type="button"
          title="More"
          aria-label="Composer options"
          aria-haspopup="menu"
          aria-expanded={plusOpen}
          onclick={() => plusOpen = true}
        >
          <Icon name="plus" size={20} />
        </button>
        <div class="ce-area" class:note-mode={composeMode === 'note'} class:is-draft={composeIsDraft}>
          <!-- The app wrote these words, and they have not been sent. Both
               halves are said out loud, in one line, above the field they
               describe — and the field itself goes dashed, because a solid
               border is what a finished message looks like. It disappears the
               instant the operator changes a character, which is the point:
               the mark tracks "unreviewed", not "machine-written". -->
          {#if composeIsDraft}
            <p class="ce-draft" role="status">
              <span class="ce-draft-dot" aria-hidden="true"></span>
              <span class="ce-draft-t">The app wrote this — not sent yet. Edit, then send.</span>
            </p>
          {/if}
          <textarea
            bind:this={composerEl}
            bind:value={compose}
            class="ce-input"
            aria-label={composeMode === 'note' ? 'Internal note' : 'Message to ' + (activeThread?.matchedName || 'this customer')}
            placeholder={composeMode === 'note'
              ? (isTouchKb ? 'Internal note — not sent' : 'Internal note — not sent. Visible to admins only.')
              : (sendBlocked
                ? 'Texts blocked — they opted out'
                : (isTouchKb ? 'Text message' : `Write a message…  (R to focus, ${MOD_KEY}+Return to send)`))}
            rows="1"
            enterkeyhint="enter"
            oninput={saveDraft}
            onkeydown={(e) => {
              if (e.isComposing) return;
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); doSend(); return; }
            }}
          ></textarea>
          {#if compose.trim().length > 0 && composeMode === 'sms'}
            {@const p = smsParts(compose)}
            <!-- The REAL count, from sms-encoding.js — not `len/153`.
                 One em dash, one curly apostrophe or one emoji flips the whole
                 body to UCS-2 and the capacity drops from 160 to 70. The old
                 arithmetic here quoted GSM-7 unconditionally, so a 90-character
                 text containing a smart quote read "1 segment" and billed two.
                 When that happens the meter names the character, because the
                 fix is one keystroke and only the operator can make it. -->
            <span class="ce-meter" class:warn={p.segments > 1}>
              {p.chars} characters · {p.segments === 1 ? '1 text' : p.segments + ' texts'}{#if p.encoding === 'UCS-2' && p.offenders.length}<span class="ce-why">{' · '}the “{p.offenders[0].char}” makes it {p.perSegment} characters to a text{p.offenders[0].suggestion ? ` (use “${p.offenders[0].suggestion}”)` : ''}</span>{/if}
            </span>
          {/if}
          {#if composeMode === 'sms'}
            <span class="ce-count" class:warn={compose.length > SERVER_BODY_LIMIT - 200}>{compose.length} / {SERVER_BODY_LIMIT}</span>
          {/if}
          <!-- Phone send (CSS-gated): a 36px circle INSIDE the field, thumb-
               reachable at the bottom-right corner. Desktop keeps the labelled
               Button in the ce-bar below, untouched. -->
          <button
            class="ce-send"
            type="button"
            title={sendBlocked ? 'Blocked — they opted out of texts' : (composeMode === 'note' ? 'Add note' : (scheduleAt ? 'Save reminder' : 'Send'))}
            aria-label={composeMode === 'note' ? 'Add note' : (scheduleAt ? 'Save reminder' : 'Send')}
            disabled={sending || sendBlocked || !compose.trim() || (composeMode === 'sms' && !activeThread?.phone)}
            onclick={doSend}
          >
            <Icon name={composeMode === 'note' ? 'check' : (scheduleAt ? 'clock' : 'send')} size={15} />
          </button>
        </div>
      </div>

      {#if composeMode === 'sms' && composePreview !== compose && composePreview.trim() && compose.includes('{')}
        <div class="preview">
          <span class="preview-label">Preview</span>
          <p>{composePreview}</p>
        </div>
      {/if}

      <div class="ce-bar">
        <div class="ce-bar-left">
          {#if composeMode === 'sms'}
            <div class="picker-wrap">
              <button class="tool" type="button" onclick={() => pickerOpen = !pickerOpen}>
                <Icon name="quote" size={12} /> Templates
              </button>
              {#if pickerOpen}
                <div class="picker-menu">
                  {#each getTemplates() as t (t.key)}
                    <button class="picker-item" type="button" onclick={() => applyTemplate(t)}>
                      <span class="pi-label">{t.label}</span>
                      <span class="pi-preview">{renderTemplate(t.body, composeContext).slice(0, 80)}…</span>
                    </button>
                  {/each}
                  <button class="picker-manage" type="button" onclick={() => { pickerOpen = false; onOpenTemplates?.(); }}>
                    <Icon name="edit" size={11} /> Manage templates...
                  </button>
                </div>
              {/if}
            </div>
            <button class="tool" type="button" onclick={() => scheduleOpen = !scheduleOpen}>
              <Icon name="clock" size={12} /> {scheduleAt ? 'Remind me ' + fmtWhen(scheduleAt) : 'Remind me to send'}
            </button>
            {#if scheduleOpen}
              <span class="sched-pop">
                {#each remindChoices as c (c.label)}
                  <button class="tool" class:on={scheduleAt === c.v} type="button" title={c.when} onclick={() => { scheduleAt = c.v; scheduleOpen = false; composerEl?.focus?.(); }}>{c.label}</button>
                {/each}
                <input type="datetime-local" bind:value={scheduleAt} class="sched-input" aria-label="Remind me to send at" />
                {#if scheduleAt}
                  <button class="tool" type="button" onclick={() => { scheduleAt = ''; scheduleOpen = false; }}>Clear</button>
                {/if}
                <!-- Auto-send is deliberately off (no backend cron) — say so. -->
                <span class="sched-note">It comes back when it's due; nothing sends until you press send.</span>
              </span>
            {/if}
          {/if}
        </div>
        <div class="ce-bar-right">
          <span class="hint">{MOD_KEY}+Return</span>
          <Button
            variant={composeMode === 'note' ? 'secondary' : 'primary'}
            size="md"
            disabled={sendBlocked || !compose.trim() || (composeMode === 'sms' && !activeThread?.phone)}
            loading={sending}
            onclick={doSend}
          >
            {#snippet children()}
              {composeMode === 'note' ? 'Add note' : (scheduleAt ? 'Save reminder' : 'Send')}
            {/snippet}
          </Button>
        </div>
      </div>
    </footer>
  {:else}
    <div class="empty-pane">
      <div class="ep-icon" aria-hidden="true"><Icon name="messages" size={30} /></div>
      <h3>No conversation open</h3>
      <p>Pick one from the list to read and reply — or start a fresh one.</p>
      <Button variant="primary" size="md" onclick={() => onNewMessage?.()}>
        {#snippet icon()}<Icon name="edit" size={13} />{/snippet}
        {#snippet children()}New message{/snippet}
      </Button>
      <div class="ep-keys">
        <span class="ep-key"><kbd>J</kbd><kbd>K</kbd> navigate</span>
        <span class="ep-key"><kbd>R</kbd> reply</span>
        <span class="ep-key"><kbd>E</kbd> archive</span>
        <span class="ep-key"><kbd>S</kbd> snooze</span>
      </div>
    </div>
  {/if}
</Panel>

<!-- Per-message action menu. Fixed-positioned so it can never be clipped by
     the scrollport; on a phone the same markup becomes a bottom sheet. -->
{#if menuMsg}
  <div class="msg-menu-scrim" role="presentation" onclick={closeMsgMenu}></div>
  <div
    class="msg-menu"
    class:flip={menuAt.flip}
    style="--mx:{menuAt.x}px; --my:{menuAt.y}px; --mh:{menuAt.room}px"
    role="menu"
    aria-label="Message actions"
  >
    <p class="mm-excerpt">{(menuMsg.body || '').slice(0, 120)}{(menuMsg.body || '').length > 120 ? '…' : ''}</p>
    <!-- When it was said. On touch there is no hover title to read it from,
         and the meta line only prints once per run — so the long-press sheet
         is the only place a mid-burst message can name its own time. -->
    <span class="mm-when">{fullTs(menuMsg.ts)}</span>
    {#if menuCands.length || menuLeadCand || menuFacts}
      <div class="mm-group">
        {#each menuCands as c (c.dateISO + (c.time || ''))}
          <button class="mm-item smart" role="menuitem" type="button" onclick={() => runMsgAction(() => bookCandidate(c, menuMsg.id))}>
            <Icon name="jobs" size={13} />
            <span class="mm-label">Book {c.label}</span>
          </button>
        {/each}
        {#if menuLeadCand}
          <button class="mm-item smart" role="menuitem" type="button" onclick={() => runMsgAction(() => openLead(activeThread.matchedId))}>
            <Icon name="leads" size={13} />
            <span class="mm-label">Open lead to book {menuLeadCand.label}</span>
          </button>
        {/if}
        {#if menuFacts}
          <button class="mm-item smart" role="menuitem" type="button" onclick={() => runMsgAction(() => saveFacts(menuFacts))}>
            <Icon name="pin" size={13} />
            <span class="mm-label">Save {menuFacts.kind} to {ctxClient?.name?.split(' ')[0] || 'the client'}</span>
            <span class="mm-sub">{[...menuFacts.access, ...menuFacts.pets].join(' · ')}</span>
          </button>
        {/if}
      </div>
    {/if}
    <div class="mm-group">
      <button class="mm-item" role="menuitem" type="button" onclick={() => runMsgAction(() => copyMsg(menuMsg.body))}>
        <Icon name="copy" size={13} /><span class="mm-label">Copy text</span>
      </button>
      {#if menuMsg.direction !== 'out'}
        <button class="mm-item" role="menuitem" type="button" onclick={() => runMsgAction(() => quoteMsg(menuMsg.body))}>
          <Icon name="reply" size={13} /><span class="mm-label">Quote in reply</span>
        </button>
      {/if}
      {#if ctxClient}
        <button class="mm-item" role="menuitem" type="button" onclick={() => runMsgAction(() => openClient(ctxClient.id))}>
          <Icon name="client" size={13} /><span class="mm-label">Open {ctxClient.name?.split(' ')[0] || 'client'}</span>
        </button>
      {:else if activeThread?.matchedKind === 'lead' && !menuLeadCand}
        <button class="mm-item" role="menuitem" type="button" onclick={() => runMsgAction(() => openLead(activeThread.matchedId))}>
          <Icon name="leads" size={13} /><span class="mm-label">Open lead</span>
        </button>
      {/if}
      {#if upcomingJob}
        <button class="mm-item" role="menuitem" type="button" onclick={() => runMsgAction(() => openJob(upcomingJob.id))}>
          <Icon name="edit" size={13} /><span class="mm-label">Open job · {relativeDay(upcomingJob.date)}</span>
        </button>
      {/if}
      {#if menuMsg.direction === 'note'}
        <!-- A note is the operator's own scratch and a note typed into the
             wrong thread had no way out. Scoped hard to direction === 'note':
             an SMS is what was actually said to a customer, and this app never
             edits that. -->
        <button class="mm-item danger" role="menuitem" type="button" onclick={() => runMsgAction(() => removeNote(menuMsg))}>
          <Icon name="close" size={13} /><span class="mm-label">Delete note</span>
        </button>
      {/if}
    </div>
  </div>
{/if}

<!-- ───────── Phone header sheet ─────────
     The five actions the ≤720px header no longer has room for, in the same
     bottom-sheet vocabulary the long-press menu uses. `.head-sheet` is
     display:none above 720px in CSS, so this can never render on desktop
     even if something opened it. -->
{#if headSheetOpen && activeThread}
  <div class="msg-menu-scrim" role="presentation" onclick={() => headSheetOpen = false}></div>
  <div class="msg-menu head-sheet" role="menu" aria-label="Conversation actions">
    <p class="mm-title">{activeThread.matchedName || formatPhone(activeThread.phone) || 'Conversation'}</p>
    <div class="mm-group">
      <button class="mm-item" role="menuitem" type="button" onclick={() => runHeadAction(toggleThreadSearch)}>
        <Icon name="search" size={13} />
        <span class="mm-label">{threadSearchOpen ? 'Close search' : 'Search in conversation'}</span>
      </button>
      <button class="mm-item" role="menuitem" type="button" onclick={() => runHeadAction(() => onPin?.(activeThread))}>
        <Icon name={activeThread.pinned ? 'star-fill' : 'star'} size={13} />
        <span class="mm-label">{activeThread.pinned ? 'Unpin conversation' : 'Pin conversation'}</span>
      </button>
      <button class="mm-item" role="menuitem" type="button" onclick={() => runHeadAction(() => onSnooze?.(activeThread))}>
        <Icon name="clock" size={13} />
        <span class="mm-label">Snooze 24 hours</span>
      </button>
      <button class="mm-item" role="menuitem" type="button" onclick={() => runHeadAction(() => onResolve?.(activeThread))}>
        <Icon name="check-circle" size={13} />
        <span class="mm-label">{activeThread.resolved ? 'Reopen' : 'Mark resolved'}</span>
      </button>
      <button class="mm-item" role="menuitem" type="button" onclick={() => runHeadAction(() => onArchive?.(activeThread))}>
        <Icon name="archive" size={13} />
        <span class="mm-label">Archive</span>
      </button>
    </div>
    <div class="mm-group">
      <button class="mm-item" role="menuitem" type="button" onclick={() => runHeadAction(() => onInfo?.())}>
        <Icon name="client" size={13} />
        <span class="mm-label">Details</span>
      </button>
    </div>
  </div>
{/if}

<!-- ───────── Phone composer sheet ─────────
     What the "+" folds: the sms/note switch, the schedule field and the
     template library — the whole ce-bar, one tap down, at thumb height.
     Auto-send stays off; the note under Schedule says so out loud. -->
{#if plusOpen}
  <div class="msg-menu-scrim" role="presentation" onclick={() => plusOpen = false}></div>
  <div class="msg-menu head-sheet" aria-label="Composer options">
    <div class="mm-group">
      <button
        class="mm-item"
        type="button"
        onclick={() => {
          plusOpen = false;
          composeMode = composeMode === 'note' ? 'sms' : 'note';
          composerEl?.focus?.();
        }}
      >
        <Icon name="edit" size={13} />
        <span class="mm-label">{composeMode === 'note' ? 'Switch to SMS' : 'Switch to internal note'}</span>
      </button>
    </div>
    {#if composeMode === 'sms'}
      <!-- REMIND ME TO SEND. It was "Send later" over a bare date box
           ("yyyy-mm-dd --:-- --") — and it never sent anything later: it
           saves the text and brings it back when it's due, for a person to
           send. So it says that, and offers the moments people pick. -->
      <div class="mm-group">
        <p class="mm-head"><Icon name="clock" size={13} /> Remind me to send</p>
        {#each remindChoices as c (c.label)}
          <button class="mm-item mm-when" class:on={scheduleAt === c.v} type="button" onclick={() => { scheduleAt = c.v; plusOpen = false; composerEl?.focus?.(); }}>
            <span class="mm-check" aria-hidden="true">{#if scheduleAt === c.v}<Icon name="check" size={13} />{/if}</span>
            <span class="mm-label">{c.label}</span>
            <span class="mm-sub">{c.when}</span>
          </button>
        {/each}
        <div class="mm-field">
          <span aria-hidden="true"></span>
          <span class="mm-label">Pick a day and time</span>
          <input type="datetime-local" class="sched-input" bind:value={scheduleAt} aria-label="Remind me to send at" />
        </div>
        {#if scheduleAt}
          <button class="mm-item" type="button" onclick={() => { scheduleAt = ''; }}>
            <Icon name="close" size={13} />
            <span class="mm-label">No reminder — send now</span>
          </button>
        {/if}
        <p class="mm-note">It waits in Scheduled and comes back when it's due. Nothing sends until you press send.</p>
      </div>
      <div class="mm-group">
        {#each getTemplates() as t (t.key)}
          <button class="mm-item" type="button" onclick={() => { plusOpen = false; applyTemplate(t); }}>
            <Icon name="quote" size={13} />
            <span class="mm-label">{t.label}</span>
            <span class="mm-sub">{renderTemplate(t.body, composeContext).slice(0, 80)}…</span>
          </button>
        {/each}
        <button class="mm-item" type="button" onclick={() => { plusOpen = false; onOpenTemplates?.(); }}>
          <Icon name="edit" size={13} />
          <span class="mm-label">Manage templates…</span>
        </button>
      </div>
    {/if}
  </div>
{/if}

<!-- One-tap booking from a parsed suggestion — date/time pre-filled from
     the customer's own words. -->
<QuickScheduleModal
  bind:open={qsOpen}
  clientId={ctxClient?.id ?? null}
  suggestedTotal={Number(ctxClient?.total) || 0}
  suggestedService={ctxClient?.service || ''}
  suggestedDate={qsDate}
  suggestedTime={qsTime}
  suggestedNote={qsNote}
  confirmIfUnchanged={!!qsTime}
  openAfter={false}
  onscheduled={onBooked}
  campaignId={bookCampaignId}
  title="Book from conversation"
  subtitle="Date and time pulled from the text — adjust anything before saving."
/>

<style>
  /* Panel plumbing — the pane fills its track; only the message stream
     scrolls, so the header + composer stay pinned. */
  :global(.pane-convo) { height: 100%; padding: 0 !important; overflow: hidden; }
  :global(.pane-convo .panel-body) {
    flex: 1;
    min-height: 0;
    gap: 0;
  }

  /* ───────── Header ───────── */
  .cv-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    padding: var(--s-3) var(--s-4);
    border-bottom: 1px solid var(--line);
    flex-shrink: 0;
  }
  .cv-id { display: flex; align-items: center; gap: var(--s-2); min-width: 0; flex: 1; }
  .cv-back { display: none; }
  .cv-avatar {
    width: 38px; height: 38px;
    border-radius: var(--r-sm);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-weight: 600;
    font-size: var(--t-label);
    flex-shrink: 0;
    --kind: var(--ink-3);
    color: var(--kind);
    background: color-mix(in srgb, var(--kind) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--kind) 28%, transparent);
  }
  .cv-avatar[data-kind="client"]  { --kind: var(--cwc-cobalt-2); }
  .cv-avatar[data-kind="lead"]    { --kind: var(--amber); }
  /* Unknown = unmatched = neutral ink; color is reserved for known kinds. */
  .cv-avatar[data-kind="unknown"] { --kind: var(--ink-2); }
  .cv-meta { min-width: 0; }
  .cv-name {
    font-family: var(--font-display);
    font-size: var(--t-md);
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--ink-0);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cv-line2 {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: var(--t-label);
    color: var(--ink-3);
    margin-top: 2px;
    min-width: 0;
    flex-wrap: wrap;
  }
  /* Kind + resolved read as ONE mark vocabulary: a semantic dot plus a
     sentence-case word in ink. No pills, no per-state palette. */
  .cv-mark {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    white-space: nowrap;
    text-transform: capitalize;
    --tone: var(--ink-3);
  }
  .cv-mark-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--tone);
    flex: none;
  }
  /* (No .cv-mark[data-kind="client"] — the mark itself is gone. The name above
     it, the avatar's own colour and the rail's Client chip all said it, and
     nobody has ever acted on it; the pixels went to consent and campaign.) */
  .cv-mark[data-kind="lead"]     { --tone: var(--amber); }
  .cv-mark[data-kind="resolved"] { --tone: var(--green); }
  /* Consent and reach: the two marks that change what the operator can DO.
     Stopped keeps the label in ink and the judgement in the dot — the same
     rule the rest of the deck follows for a red state. */
  .cv-mark[data-kind="stopped"]     { --tone: var(--red);  color: var(--ink-1); font-weight: 600; }
  .cv-mark[data-kind="unreachable"] { --tone: var(--amber); color: var(--ink-2); }
  .cv-mark[data-kind="campaign"]    { --tone: var(--cwc-cobalt); }
  /* Money and the next visit. Same vocabulary, same dot; the figure itself
     stays ink and tabular so a balance never reads as an alarm. */
  .cv-mark[data-kind="owed"] { --tone: var(--amber); }
  .cv-mark[data-kind="paid"] { --tone: var(--green); }
  .cv-mark[data-kind="job"]  { --tone: var(--cwc-cobalt); }
  .cv-mark[data-kind="owed"] .mc-l,
  .cv-mark[data-kind="paid"] .mc-l { font-variant-numeric: tabular-nums; }
  /* A mark that is also a button. Identical geometry to the read version —
     the only difference is that it reaches the campaign it names. It must not
     move the header line under the cursor, so hover is ink only. */
  .cv-mark-act {
    appearance: none;
    background: transparent;
    border: none;
    padding: 0;
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    cursor: pointer;
    max-width: 100%;
    min-width: 0;
    text-transform: none;
    transition: color var(--d-fast) var(--ease-out);
  }
  /* The label is its own span so the ellipsis has a block to work on — a flex
     container cannot truncate its own anonymous text. A long campaign name
     clips instead of pushing the header actions off the edge. */
  .cv-mark-act .mc-l {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  @media (hover: hover) {
    .cv-mark-act:hover { color: var(--ink-0); }
  }
  .cv-mark-act:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--r-sm); }

  /* Header tools are ghosts — seven boxed buttons stacked inside a walled
     pane was the loudest chrome on the page. Tone only on the active one. */
  .cv-acts { display: inline-flex; gap: 2px; flex-shrink: 0; }
  .ic-btn {
    appearance: none;
    width: 32px; height: 32px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    border-radius: var(--r-md);
    color: var(--ink-3);
    cursor: pointer;
    text-decoration: none;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  @media (hover: hover) {
    .ic-btn:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); }
  }
  .ic-btn.on { color: var(--cwc-cobalt-2); background: rgba(15, 23, 42, 0.06); }
  .ic-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .ic-btn:active { transform: scale(0.95); }
  /* Details (ContextRail slide-over) trigger — only exists where the rail
     cell is gone from the deck grid. */
  .cv-info { display: none; }
  @media (max-width: 1280px) {
    .cv-info { display: inline-flex; }
  }
  /* The phone header's single overflow. Declared AFTER .ic-btn so its
     display:none wins at equal specificity; the ≤720 block turns it on. */
  .cv-more { display: none; }

  /* ───────── In-thread search ───────── */
  .thread-search {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    padding: var(--s-2) var(--s-4);
    border-bottom: 1px solid var(--line);
    color: var(--ink-3);
    background: var(--bg-2);
    flex-shrink: 0;
  }
  /* Ring on the WRAPPER, not on the borderless input inside it — a 2px
     outline around a transparent field floating in a pill reads as a box in
     a box. Inset offset because .thread-search is a full-width strip under
     the header and an outward ring would clip against it. Without this the
     in-thread search field — which you reach by keyboard, that being the
     whole point of a find bar — had no ring at all: the `outline: none`
     below ties app.css's `input:focus-visible` on specificity and wins on
     source order. */
  .thread-search:has(.ts-input:focus-visible) {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .ts-input {
    flex: 1;
    min-width: 0;
    background: none;
    border: none;
    outline: none;
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-sm);
  }
  .ts-input::placeholder { color: var(--ink-3); }
  .ts-count {
    font-size: var(--t-xs);
    color: var(--ink-2);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
  }
  .ts-count.none { color: var(--ink-3); font-weight: 500; }
  /* Prev / next walk the hits. One hairline capsule, two halves — the same
     control shape as every other chip in the pane. */
  .ts-steps {
    display: inline-flex;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    /* overflow: hidden rounds the two steppers' outer corners against the
       capsule — and it also sliced their focus rings clean off, because the
       house ring draws at outline-offset: 2px, i.e. OUTSIDE this box. Prev
       and Next are the two controls a keyboard user lives in while walking
       matches, and neither showed focus. The corners are now rounded on the
       children themselves (below), so the clip is not needed and the rings
       have somewhere to draw. */
    flex: none;
  }
  .ts-step:first-child { border-radius: var(--r-md) 0 0 var(--r-md); }
  .ts-step:last-child  { border-radius: 0 var(--r-md) var(--r-md) 0; }
  /* Drawn inward: .thread-search is a full-width strip and an outward ring on
     a control flush to its right edge clips against the pane. */
  .ts-step:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  /* Icon buttons across the deck run on exactly three sizes: 24 inline,
     28 in-pane tool, 32 header/dialog. Find's steppers are inline. */
  .ts-step {
    appearance: none;
    width: 24px; height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: none;
    color: var(--ink-2);
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .ts-step + .ts-step { border-left: 1px solid var(--line); }
  .ts-step:hover:not(:disabled) { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); }
  .ts-step:active:not(:disabled) { transition-duration: 0s; color: var(--ink-0); background: rgba(15, 23, 42, 0.144); }
  .ts-step:disabled { color: var(--ink-3); opacity: 0.45; cursor: default; }
  .ts-clear {
    appearance: none;
    background: transparent;
    border: none;
    border-radius: var(--r-md);
    color: var(--ink-3);
    width: 24px; height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: color var(--d-fast) var(--ease-out);
  }
  .ts-clear:hover { color: var(--ink-0); }
  .ts-clear:active { transition-duration: 0s; color: var(--ink-0); }
  /* THE 44-TALL-BY-24-WIDE SLIVER. app.css floors every interactive element
     at `min-height: 44px` on touch, and min-height beats height — so this
     24×24 glyph rendered as a 44 tall, 24 wide strip on every phone: an
     oval hit box you can miss sideways while hitting it vertically. The
     painted × stays 24 (a 44px circle beside a 44px stepper pair would eat
     the search field); the ::after takes the ACTUAL target to 44 square,
     which is the same halo trick .know-x uses in the rail. */
  .ts-clear { position: relative; }
  .ts-clear::after {
    content: '';
    position: absolute;
    top: 50%; left: 50%;
    width: 44px; height: 44px;
    transform: translate(-50%, -50%);
  }

  /* ───────── Message stream ───────── */
  .cv-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior-y: contain;
    -webkit-overflow-scrolling: touch;
    padding: var(--s-5) var(--s-6);
    display: flex;
    flex-direction: column;
    gap: 2px;   /* run track — direction changes add their own air */
  }
  /* Loading skeleton — the canvas shows the SHAPE of what's coming (four
     bubbles, alternating sides, ragged widths) instead of a centred sentence
     that reads like an error. CARBON-safe: flat bg-2 fill on a hairline, and
     the only motion is an opacity pulse — no gradient sweep. */
  .cv-skel {
    display: flex;
    flex-direction: column;
    gap: var(--s-3);
    padding: var(--s-4) 0;
  }
  .cv-skel-row { display: flex; }
  .cv-skel-row.out { justify-content: flex-end; }
  .cv-skel-b {
    display: block;
    height: 38px;
    background: var(--bg-2);
    border: 1px solid var(--line);
    /* Borrows the bubble's tail geometry so the swap to real messages is a
       fill change, not a shape change. */
    border-radius: 18px 18px 18px 5px;
    animation: skelPulse 1.6s var(--ease-in-out) infinite;
  }
  .cv-skel-row.out .cv-skel-b { border-radius: 18px 18px 5px 18px; }
  .cv-skel-row:nth-child(2) .cv-skel-b { animation-delay: 120ms; }
  .cv-skel-row:nth-child(3) .cv-skel-b { animation-delay: 240ms; }
  .cv-skel-row:nth-child(4) .cv-skel-b { animation-delay: 360ms; }
  @keyframes skelPulse {
    0%, 100% { opacity: 0.45; }
    50%      { opacity: 0.9; }
  }
  @media (prefers-reduced-motion: reduce) {
    .cv-skel-b { animation: none; opacity: 0.6; }
  }
  .cv-none {
    text-align: center;
    padding: var(--s-8) var(--s-4);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--s-2);
    color: var(--ink-2);
  }
  .cv-none-ic {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ink-3);
    opacity: 0.7;
  }
  /* PANE empty — the middle step of the deck's one empty-state voice:
     24px glyph · 16px/600 title · 12.5px/500 ink-3 body, clamped and led.
     (List empties are 18/13/12; the reader empty below is 30/16/12.5.) */
  .cv-none-title { font-size: var(--t-md); font-weight: 600; color: var(--ink-0); margin: 0; }
  .dim { color: var(--ink-3); font-size: var(--t-sm); font-weight: 500; line-height: 1.5; max-width: 260px; margin: 0; }

  /* Day pill — the one persistent marker in the canvas. It sticks to the top
     of the scrollport so the day you're reading is always named, and the
     bubbles slide underneath it. Flat fill, hairline, sentence case. */
  .date-divider {
    position: sticky;
    top: 0;
    z-index: 3;
    display: flex;
    justify-content: center;
    margin: var(--s-5) 0 var(--s-3);
    pointer-events: none;
  }
  .date-divider span {
    font-size: var(--t-label);
    font-weight: 500;
    letter-spacing: 0;
    color: var(--ink-3);
    white-space: nowrap;
    flex: none;
    padding: 3px 11px;
    border-radius: var(--r-pill);
    background: var(--panel-fill);
    border: 1px solid var(--line);
  }
  /* The first pill opens the stream — no dead air above it. */
  .cv-scroll > .date-divider:first-child { margin-top: 0; }

  /* Show earlier — the head of the canvas when a long thread is windowed.
     The composer's chip vocabulary exactly (transparent, hairline, 10px), so
     the one control inside the stream is not a new shape. */
  .cv-earlier {
    appearance: none;
    align-self: center;
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    margin-bottom: var(--s-2);
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    padding: 5px 11px;
    cursor: pointer;
    white-space: nowrap;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .cv-earlier:hover { color: var(--ink-0); border-color: var(--line-2); background: rgba(15, 23, 42, 0.06); }
  .cv-earlier:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .cv-earlier-n {
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    font-feature-settings: "tnum";
  }
  /* It takes the first pill's air, so the pill under it opens flush. */
  .cv-earlier + .date-divider { margin-top: 0; }

  /* Bubbles — inbound = flat quiet tile on the left; outbound = flat cobalt
     on the right. The 18/5 corner asymmetry is the shape that reads
     iMessage — no gradients, no gloss. */
  .bubble-row { display: flex; }
  .bubble-row.out { justify-content: flex-end; }
  /* Grouping rhythm — a run of same-side messages inside five minutes rides
     the 2px track gap and reads as one utterance; anything that STARTS a run
     (a reply, a new burst, a note) opens real air first. */
  .bubble-row.run-start,
  .note-row.run-start { margin-top: var(--s-3); }
  .cv-scroll > .bubble-row:first-of-type,
  .date-divider + .bubble-row,
  .date-divider + .note-row { margin-top: 0; }
  /* The column each bubble lives in: bubble, its meta line, its hover rail.
     Width is capped here so the meta always aligns to the bubble's edge. */
  .bubble-wrap {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    max-width: min(620px, 76%);
    min-width: 0;
  }
  .bubble-row.out .bubble-wrap { align-items: flex-end; }
  .bubble {
    position: relative;
    max-width: 100%;
    background: var(--bg-2);
    border: 1px solid var(--line);
    /* TL TR BR BL — the tail corner is the bottom one on the speaker's side. */
    border-radius: 18px 18px 18px 18px;
    padding: 9px 14px;
    font-size: var(--t-sm);
    line-height: 1.5;
    color: var(--ink-0);
    /* `transition: border-radius 140ms` used to be here and it was a tax on
       every incoming message. Regrouping is what changes a bubble's corners
       (.run-mid / .run-tail below), and a message landing re-groups the two
       bubbles above it — so one arrival ran a 140ms animation on three
       elements at once. border-radius is paint-only: it cannot be composited,
       so each of those frames re-rasters the bubble AND its text. The corners
       still change; they just change in the same frame the message does,
       which is what iMessage does too — nobody has ever watched a corner
       round itself.
       This also stops the press dip fighting a transition: app.css's global
       :active opacity now lands on contact instead of easing in behind a
       transition list this element no longer has. */
  }
  /* .bubble carries role="article" + a 450ms long-press (see onpointerdown),
     which means it is NOT a button, NOT a [role=button] and NOT in app.css's
     .row/.ctx-row touch-dip list — so the entire hold, right up until the
     sheet appears, produced nothing on screen but a haptic tick you can only
     feel. ThreadList's .thread:active is the model; this is the same idea.
     Background only, no transform: a bubble that scales drags its wrapped
     text through a fractional raster for the whole hold. */
  .bubble:active, .note:active {
    background: var(--bg-3);
    transition-duration: 0s;
  }
  .bubble-text {
    display: block;
    white-space: pre-wrap;
    word-break: break-word;
  }
  /* A text with no body and no attachment. Rare, but it exists, and a bubble
     with nothing in it reads as a rendering fault. */
  .bubble-empty { color: var(--ink-3); font-style: italic; }

  /* ─── MMS attachments ───
     Photos the customer texted in, rehosted into this business's own bucket.
     Sized so a strip of them cannot push the composer off a phone screen, and
     tall enough that damage evidence is legible before the tap. */
  .mms {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px;
    margin: 0 -6px -1px;
    max-width: 300px;
  }
  .mms.solo { grid-template-columns: minmax(0, 1fr); max-width: 240px; }
  .mms.with-text { margin-top: 8px; }
  .mms-tile {
    display: block;
    overflow: hidden;
    border-radius: var(--r-md);
    background: var(--bg-3);
    border: 1px solid var(--line);
    line-height: 0;
    /* 44px floor is the tap-target law; the aspect ratio is what makes it
       readable rather than merely tappable. */
    min-height: 44px;
  }
  .bubble.out .mms-tile { border-color: rgba(15, 23, 42, 0.264); }
  .mms-tile img {
    display: block;
    width: 100%;
    height: 132px;
    object-fit: cover;
  }
  .mms.solo .mms-tile img { height: 168px; }
  /* Hover is a MOUSE treatment. iOS applies :hover on tap and leaves it lit
     until the next touch, so an ungated rule left the photo the operator just
     opened looking permanently pressed — the same bug PhotoStrip gates against
     on every one of its controls. */
  @media (hover: hover) {
    .mms-tile:hover { border-color: var(--line-2); }
  }
  .mms-tile:active { border-color: var(--line-2); }
  .mms-tile:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  /* The rehost fell back to a Twilio link and that link has expired, or the
     object is gone. Say which, rather than showing a broken-image glyph. */
  .mms-gone,
  .mms-lost {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    padding: 8px 10px;
    border: 1px dashed var(--line-2);
    border-radius: var(--r-md);
    font-size: var(--t-xs);
    line-height: 1.4;
    color: var(--ink-3);
  }
  .mms-gone { min-height: 44px; }
  .mms-lost.with-text { margin-top: 8px; }
  .bubble.out .mms-gone,
  .bubble.out .mms-lost { border-color: rgba(15, 23, 42, 0.32); color: rgba(15, 23, 42, 0.78); }
  /* Run geometry. A message that follows one from the same side squares the
     corner they share; only the LAST of the run keeps the 5px tail. */
  .bubble:not(.out).run-mid  { border-top-left-radius: 6px; }
  .bubble:not(.out).run-tail { border-bottom-left-radius: 5px; }
  .bubble:not(.out):not(.run-tail) { border-bottom-left-radius: 6px; }
  .bubble.out.run-mid  { border-top-right-radius: 6px; }
  .bubble.out.run-tail { border-bottom-right-radius: 5px; }
  .bubble.out:not(.run-tail) { border-bottom-right-radius: 6px; }
  /* Outbound — the "you" voice: solid accent, white ink. */
  .bubble.out {
    background: var(--accent-solid);
    border-color: transparent;
    color: #fff;
  }
  /* The long-press dip, in the outbound bubble's own colour. The generic
     .bubble:active fill above is a dark-surface step and would read as the
     cobalt bubble briefly going GREY under a thumb. --accent-solid-press is
     the same token Button.svelte presses to, so a held bubble and a held
     button darken by the same amount. */
  .bubble.out:active { background: var(--accent-solid-press); }
  .bubble.scheduled {
    border-style: dashed;
    opacity: 0.85;
  }
  /* An outbound bubble hides its border in the fill — a scheduled one has to
     show it, or "queued for Tuesday" looks identical to "sent". */
  .bubble.out.scheduled { border-color: rgba(15, 23, 42, 0.45); }
  .bubble.pending { opacity: 0.72; }
  /* The send moment — the optimistic bubble materializes with one short
     spring; its status line fades in a beat later. No glow, no gradient. */
  .bubble-row.out .bubble.pending { animation: sendIn 280ms var(--ease-out) backwards; }
  .bubble-row.out .bubble.pending + .msg-meta { animation: sendTsIn 240ms var(--ease-out) 400ms backwards; }
  @keyframes sendIn {
    from { opacity: 0; transform: translateY(12px) scale(0.97); }
    to   { opacity: 1; transform: translateY(0) scale(1); }
  }
  @keyframes sendTsIn {
    from { opacity: 0; }
    to   { opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .bubble-row.out .bubble.pending,
    .bubble-row.out .bubble.pending + .msg-meta { animation: none; }
    .bubble { transition: none; }
  }
  /* ───────── Held, and selected ─────────
     Two different moments, two different marks, and before this the pane drew
     neither on a touch device.

     PRESSING is the 450ms of the long-press itself. The bubble settles a hair
     under the finger so the hold reads as a hold; without it the gesture was
     a coin flip nobody kept playing. Transform only — no colour moves, which
     keeps it out of the ink-first palette entirely.

     MENU-OPEN is the sheet's subject. On a pointer device the hover rail
     already answers "which message is this about", but on a phone the rail is
     display:none and the sheet covers the bottom half of the screen: the
     excerpt at its head was the ONLY thing tying it to a bubble, and an
     excerpt is not a location. A cobalt edge on the bubble itself is. It rides
     the accent-edge token every focused control in this app already uses, and
     it is a box-shadow so it cannot move the run geometry by a pixel. */
  .bubble-wrap.pressing .bubble,
  .note.pressing {
    transform: scale(0.975);
    transition: transform 140ms var(--ease-out);
  }
  .bubble-wrap.menu-open .bubble,
  .note.menu-open {
    box-shadow: 0 0 0 2px var(--accent-edge);
  }
  @media (prefers-reduced-motion: reduce) {
    .bubble-wrap.pressing .bubble,
    .note.pressing { transition: none; }
  }

  /* A failed send stops looking like a message and starts looking like a
     problem: full opacity, red edge, and the retry sitting right under it. */
  .bubble.failed {
    opacity: 1;
    border-color: color-mix(in srgb, var(--red) 45%, transparent);
    background: var(--bg-2);
    color: var(--ink-0);
  }

  /* ───────── The campaign link, under the bubble ─────────
     Same place and the same 11px ink-3 register as the meta line, so it reads
     as part of the message's own footnote rather than as new furniture. It is
     a BUTTON: from any object you can reach every other object it touches, and
     the object this message touches is the blast that sent it — or, on an
     inbound, the blast it is answering. Cobalt is the accent this view spends
     on the connection; the row never moves under the cursor. */
  .msg-camp {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    min-width: 0;
    background: transparent;
    border: none;
    padding: 4px 4px 0;
    margin: 0;
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    cursor: pointer;
    text-align: left;
    transition: color var(--d-fast) var(--ease-out);
  }
  .bubble-row.out .msg-camp { align-self: flex-end; }
  .msg-camp .mc-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--cwc-cobalt);
    flex: none;
  }
  .msg-camp .mc-l {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .msg-camp .mc-s { color: var(--ink-3); white-space: nowrap; flex: none; }
  /* An inbound one is the answer to the question "did the blast do anything",
     so its label carries ink weight the outbound mark does not need. */
  .msg-camp.reply { color: var(--ink-2); }
  .msg-camp.reply .mc-l { font-weight: 600; }
  @media (hover: hover) {
    .msg-camp:hover { color: var(--ink-0); }
  }
  .msg-camp:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: var(--r-sm); }
  @media (prefers-reduced-motion: reduce) {
    .msg-camp { transition: none; }
  }

  /* Meta line — timestamp + delivery read, OUTSIDE the bubble. It appears
     once per run (or whenever something went wrong), so a burst of four
     texts is timed once instead of four times. */
  .msg-meta {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
    padding: 4px 4px 0;
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    max-width: 100%;
  }
  .bubble-row.out .msg-meta { justify-content: flex-end; }
  .mm-time { white-space: nowrap; }
  .mm-state {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
    --tone: var(--ink-3);
  }
  /* The delivery state's dot carries the tone; the words step up to ink.
     "Failed" in red letters under a bubble was the one coloured word in a
     thread of ink, and the dot beside it already said it. */
  .mm-state[data-tone="red"]   { --tone: var(--red);   color: var(--ink-0); font-weight: 600; }
  .mm-state[data-tone="amber"] { --tone: var(--amber); color: var(--ink-1); }
  .mm-dot {
    width: 5px; height: 5px;
    border-radius: 50%;
    background: var(--tone);
    flex: none;
  }
  /* Provenance: who sent it, or how it got sent. Never louder than the time
     beside it. */
  .mm-by { color: var(--ink-3); white-space: nowrap; }
  .mm-why {
    color: var(--ink-3);
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* "Sending" is a state, not an alarm — the pip carries it. */
  .mm-state.sending { color: var(--ink-3); }
  /* Pending reads as pending: a cobalt pip that breathes while it's in the
     air, still and honest when motion is off. */
  .mm-pip {
    width: 5px; height: 5px;
    border-radius: 50%;
    background: var(--cwc-cobalt-2);
    flex: none;
    animation: pipPulse 1.4s var(--ease-in-out) infinite;
  }
  @keyframes pipPulse {
    0%, 100% { opacity: 0.35; }
    50%      { opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .mm-pip { animation: none; opacity: 0.8; }
  }

  /* Hover actions (copy / quote / more) — a floating rail on the outer edge
     of the bubble, on pointer devices only. Touch gets long-press instead. */
  .msg-actions {
    position: absolute;
    top: -13px;
    right: 6px;
    display: none;
    gap: 3px;
    z-index: 2;
  }
  .bubble-row:not(.out) .msg-actions { right: auto; left: 6px; }
  @media (hover: hover) {
    .bubble-wrap:hover .msg-actions,
    .bubble-wrap:focus-within .msg-actions,
    .bubble-wrap.menu-open .msg-actions,
    .note:hover .msg-actions,
    .note:focus-within .msg-actions,
    .note.menu-open .msg-actions { display: inline-flex; }
  }
  .ma-btn {
    appearance: none;
    width: 24px; height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--glass-3);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-2);
    cursor: pointer;
    box-shadow: 0 4px 12px -6px rgba(15, 23, 42, 0.16);
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .ma-btn:hover { color: var(--ink-0); border-color: var(--line-3); }
  .ma-btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }

  .bubble-retry-row { display: flex; gap: 6px; margin-top: 6px; flex-wrap: wrap; }
  .bubble-retry {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: transparent;
    /* The house control (G4): hairline + ink. A red-outlined, red-lettered
       Retry under a failed bubble repeated the failure a third time. */
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    padding: 5px 10px;
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--d-fast) var(--ease-out);
  }
  .bubble-retry:hover { background: rgba(15, 23, 42, 0.06); }
  .bubble-retry:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  /* In flight. It stays readable — greying a control the operator is waiting
     on is how a slow send reads as a broken one — it just stops accepting a
     second tap, because two taps is two texts to the customer. */
  .bubble-retry:disabled { cursor: default; opacity: 0.65; }
  .bubble-retry.ghost { border-color: var(--line-2); color: var(--ink-3); }
  /* Call them. An anchor wearing the same control, because a dead number is
     answered by a phone call and not by another text. */
  a.bubble-retry { text-decoration: none; }
  /* A staged reminder is amber, like every other not-yet state in this pane. */
  .bubble-retry.amber {
    border-color: var(--line-2);
    color: var(--ink-1);
  }
  /* What to DO about the bounce, under the control that does it. Provenance
     ink, and it WRAPS: truncating the advice is how the operator retries a
     landline for the third time. */
  .bubble-todo {
    font-size: var(--t-xs);
    color: var(--ink-3);
    align-self: center;
    max-width: 100%;
  }

  /* Internal notes — not an SMS, so not a bubble: a centered dashed-hairline
     slip with an amber dot on the label. No tinted block. */
  .note-row { display: flex; justify-content: center; }
  .note {
    position: relative;
    max-width: min(560px, 86%);
    width: 100%;
    background: transparent;
    border: 1px dashed var(--line-2);
    border-radius: var(--r-md);
    padding: var(--s-3) var(--s-4);
  }
  .note-tag {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--t-label);
    font-weight: 500;
    letter-spacing: 0;
    color: var(--ink-3);
  }
  .note-tag::before {
    content: '';
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--amber);
    flex: none;
  }
  .note-body {
    font-size: var(--t-sm);
    color: var(--ink-1);
    line-height: 1.5;
    margin: 4px 0 5px;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .note-meta { font-size: var(--t-xs); color: var(--ink-3); }

  /* ───────── Composer ───────── */
  .composer {
    flex-shrink: 0;
    /* The ceiling that makes the yielding order above mean anything. A
       percentage resolves against .panel-body, whose height is definite (the
       pane is height:100% and the body is flex:1), so on a short pane the
       composer stops growing and its two shrinkable rows absorb it. */
    max-height: 60%;
    border-top: 1px solid var(--panel-line);
    padding: var(--s-3) var(--s-5) var(--s-4);
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    background: var(--bg-1);
  }
  /* Mode switch — the folder-tab vocabulary, one rung down: quiet text with
     a cobalt underline on the live mode. No segmented track, no filled pill. */
  .composer-toggle {
    display: inline-flex;
    gap: var(--s-1);
    align-self: flex-start;
    box-shadow: inset 0 -1px 0 var(--line);
  }
  .ct-pill {
    appearance: none;
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: transparent;
    border: none;
    border-radius: 0;
    color: var(--ink-3);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    padding: 5px 8px 7px;
    cursor: pointer;
    white-space: nowrap;
    transition: color var(--d-fast) var(--ease-out);
  }
  .ct-pill::after {
    content: '';
    position: absolute;
    left: 4px; right: 4px; bottom: 0;
    height: 2px;
    border-radius: 2px 2px 0 0;
    background: transparent;
    transition: background var(--d-fast) var(--ease-out);
  }
  .ct-pill:hover { color: var(--ink-1); }
  .ct-pill.active { color: var(--ink-0); font-weight: 600; }
  .ct-pill.active::after { background: var(--cwc-cobalt); }
  .ct-pill:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: var(--r-sm); }

  /* Smart replies — ONE chip vocabulary. Hairline outline, ink label; the
     contextual ones earn a semantic dot, never a tinted fill. */
  /* ───────── The guidance rows yield; the field never does ─────────
     `.cv-scroll` was the only flex child of this pane allowed to shrink — the
     header and the composer are both flex-shrink:0 — so every pixel the
     composer's optional rows claimed came straight out of the conversation,
     and they claimed it with no ceiling at all. Measured in a 1100×560 window
     (an ordinary laptop, not a contrived one): the suggestion bar and the
     smart-reply rail had grown the composer to 368px of a 404px pane and left
     the MESSAGES 40px. The screen was all offer and no conversation.

     The fix is an order of yielding, not a fixed cap — a cap in dvh does not
     know how tall this pane is and would clip a chip row on a laptop while
     doing nothing on a phone. So: the composer takes at most 60% of the pane,
     and inside it ONLY these two rows are allowed to give ground (`min-height:
     0` is what actually permits a flex item to go below its content height —
     without it `flex-shrink: 1` is a no-op). The field, the mode toggle and
     the send bar are pinned at flex-shrink: 0, so the thing that gets clipped
     can never be the thing you are trying to press. Both rows scroll inside
     whatever they are left with, so nothing the brain has to say is lost —
     and on a phone at rest the 60% is never reached (276px of 812), which
     means this is a guard against the squeeze, not a redesign of the strip. */
  .composer > * { flex-shrink: 0; }
  .composer > .suggest,
  .composer > .smart-replies { flex-shrink: 1; }
  .smart-replies {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .sr {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    padding: 5px 11px;
    cursor: pointer;
    white-space: nowrap;
    --tone: var(--cwc-cobalt-2);
    transition: background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), color var(--d-fast) var(--ease-out);
  }
  .sr:hover { background: rgba(15, 23, 42, 0.06); border-color: var(--line-2); color: var(--ink-0); }
  .sr-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--tone);
    flex: none;
  }
  .sr.ctx { color: var(--ink-1); }
  .sr.ctx[data-tone="green"] { --tone: var(--green); }
  .sr.ctx[data-tone="amber"] { --tone: var(--amber); }

  /* The message-bar wrapper is INERT on desktop: display:contents dissolves
     it, so .ce-area remains a direct flex child of .composer and the desktop
     composer renders exactly as before. The + and the in-field send are
     display:none here and only switched on in the ≤720 block. */
  .ce-row { display: contents; }
  .ce-plus { display: none; }
  .ce-send { display: none; }
  .ce-area { position: relative; }
  .ce-input {
    width: 100%;
    resize: none;            /* autogrow owns the height */
    min-height: 64px;
    max-height: 240px;
    overflow-y: auto;
    background: var(--bg-0);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-base);
    line-height: 1.5;
    padding: 12px 14px 26px;
    transition: border-color var(--d-fast) var(--ease-out);
  }
  .ce-input::placeholder { color: var(--ink-3); }
  .ce-input:focus {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-fill);
  }
  /* Two things were wrong here and they were the same line.
     (a) `outline: none` outranked app.css's `input:focus-visible` on source
         order, so the composer — the single most-focused element in the app
         — had no keyboard ring; the accent glow above fires on a pointer
         focus too, so tabbing to it looked identical to clicking it.
     (b) that glow was in the element's `transition` list, and this textarea
         is re-measured by autogrow() on EVERY keystroke. A transitioned
         3px spread shadow on an element that resizes per character is a
         repaint per character on the phone's busiest surface. The shadow
         still paints, it just no longer animates; only border-color eases. */
  .ce-input:focus:not(:focus-visible) { outline: none; }
  /* One ring: the border + glow above IS the focus state (a tap on a text
     box always counts as focus-visible, so an outline here drew a second
     green line inside the first). */
  .ce-input:focus-visible { outline: none; }
  /* Note mode declares itself with a hairline, not a tinted field. */
  .ce-area.note-mode .ce-input {
    border-color: color-mix(in srgb, var(--amber) 40%, transparent);
    background: var(--bg-0);
  }
  .ce-area.note-mode .ce-input:focus {
    border-color: var(--amber);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--amber) 14%, transparent);
  }
  /* ───────── An unreviewed machine draft ─────────
     Same grammar as .consent-bar and .suggest directly above: a tone dot, a
     plain-ink sentence, no fill and no box. The field it describes goes
     DASHED — a solid border is what a message you finished looks like, and
     these words are not finished until a human has read them. */
  .ce-draft {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    margin: 0 0 6px;
    padding: 0 2px;
    min-width: 0;
  }
  .ce-draft-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--cwc-cobalt-2);
    flex: none;
    margin-top: 5px;
  }
  .ce-draft-t {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    line-height: 1.4;
    min-width: 0;
  }
  /* Out-specifies `.ce-input:focus` (0,2,1 vs 0,2,0) on purpose: putting the
     cursor in the field is not the same as having reviewed it, so the mark
     must survive focus. The focus ring is a box-shadow, so it still lands. */
  .ce-area.is-draft .ce-input {
    border-style: dashed;
    border-color: color-mix(in srgb, var(--cwc-cobalt-2) 55%, transparent);
  }
  .ce-meter {
    position: absolute;
    left: var(--s-3);
    bottom: 8px;
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    pointer-events: none;
    /* The encoding note can be a sentence. It must never reach the character
       count parked on the right edge of the same line. */
    max-width: calc(100% - 132px);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Over a segment: the count steps up in ink and weight, not to amber. */
  .ce-meter.warn { color: var(--ink-0); font-weight: 600; }
  /* Names the character that halved the capacity. Only ever rendered when the
     body is UCS-2, so it cannot become permanent chrome. */
  .ce-why { color: var(--ink-3); font-variant-numeric: normal; }
  .ce-meter.warn .ce-why { color: inherit; opacity: 0.82; }
  .ce-count {
    position: absolute;
    right: var(--s-3);
    bottom: 8px;
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
  .ce-count.warn { color: var(--negative); }

  /* Preview is a read, not an object — an open block under a hairline. */
  .preview {
    border-top: 1px solid var(--line);
    padding: var(--s-2) 2px 0;
  }
  .preview-label {
    font-size: var(--t-label);
    font-weight: 500;
    letter-spacing: 0;
    color: var(--ink-3);
  }
  .preview p {
    margin: 3px 0 0;
    font-size: var(--t-xs);
    color: var(--ink-1);
    white-space: pre-wrap;
  }

  .ce-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-3);
    flex-wrap: wrap;
  }
  .ce-bar-left { display: inline-flex; align-items: center; gap: var(--s-2); flex-wrap: wrap; position: relative; }
  .ce-bar-right { display: inline-flex; align-items: center; gap: var(--s-3); margin-left: auto; }
  .hint { font-size: var(--t-xs); color: var(--ink-3); font-family: var(--font-mono); }

  /* Composer tools share the smart-reply chip vocabulary exactly — one
     control shape across the whole composer, not three. */
  .tool {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: transparent;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    color: var(--ink-2);
    font: inherit;
    font-size: var(--t-label);
    font-weight: 500;
    padding: 5px 11px;
    cursor: pointer;
    white-space: nowrap;
    transition: color var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
  }
  .tool:hover { color: var(--ink-0); border-color: var(--line-2); background: rgba(15, 23, 42, 0.06); }

  .picker-wrap { position: relative; }
  .picker-menu {
    position: absolute;
    bottom: calc(100% + 6px);
    left: 0;
    z-index: 30;
    width: min(320px, calc(100vw - 48px));
    max-height: 320px;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    /* A real floating object — the highest surface step earns card chrome. */
    background: var(--glass-3);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    box-shadow: 0 16px 48px -12px rgba(15, 23, 42, 0.16);
    padding: var(--s-2);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .picker-item {
    appearance: none;
    background: transparent;
    border: none;
    border-radius: var(--r-sm);
    text-align: left;
    padding: var(--s-2) var(--s-3);
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font: inherit;
    transition: background var(--d-fast) var(--ease-out);
  }
  .picker-item:hover { background: rgba(15, 23, 42, 0.06); }
  .pi-label { font-size: var(--t-xs); font-weight: 600; color: var(--ink-0); }
  .pi-preview {
    font-size: var(--t-xs);
    color: var(--ink-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .picker-manage {
    appearance: none;
    background: transparent;
    border: none;
    border-top: 1px solid var(--line);
    color: var(--cwc-cobalt-2);
    font: inherit;
    font-size: var(--t-xs);
    font-weight: 600;
    padding: var(--s-2) var(--s-3);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-top: 4px;
  }

  .sched-pop { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .sched-note { font-size: var(--t-label); color: var(--ink-3); font-weight: 500; }

  /* ───────── Conversation intelligence ───────── */
  /* Scheduling language is marked inside the bubble — flagged, not loud. The
     mark is a READ; when the date behind it is actually bookable for this
     client it becomes the control itself: same ink, a dotted edge that says
     "this does something", and one tap opens the pre-filled booking. */
  mark.sched-hit,
  button.sched-hit {
    background: color-mix(in srgb, var(--cwc-cobalt-2) 16%, transparent);
    color: inherit;
    border-radius: 4px;
    padding: 0 3px;
    box-shadow: inset 0 -1px 0 color-mix(in srgb, var(--cwc-cobalt-2) 45%, transparent);
  }
  button.sched-hit {
    appearance: none;
    display: inline;      /* flows with the sentence, wraps like text */
    border: none;
    font: inherit;
    line-height: inherit;
    white-space: inherit;
    /* A word inside a sentence. The app's 44px touch floor turned it into a
       44px-tall box that pushed its line apart from the rest of the bubble. */
    min-height: 0;
    cursor: pointer;
    box-shadow: inset 0 -1px 0 color-mix(in srgb, var(--cwc-cobalt-2) 70%, transparent);
    transition: background var(--d-fast) var(--ease-out);
  }
  button.sched-hit:hover {
    background: color-mix(in srgb, var(--cwc-cobalt-2) 30%, transparent);
  }
  button.sched-hit:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  .bubble.out mark.sched-hit,
  .bubble.out button.sched-hit {
    background: rgba(15, 23, 42, 0.168);
    box-shadow: inset 0 -1px 0 rgba(15, 23, 42, 0.45);
  }
  .bubble.out button.sched-hit:hover { background: rgba(15, 23, 42, 0.312); }

  /* Find hits — the search's own mark, deliberately a different language from
     the brain's: amber ink-on-wash for every match, a solid amber block for
     the one you're standing on. */
  mark.find-hit {
    background: color-mix(in srgb, var(--amber) 22%, transparent);
    color: inherit;
    border-radius: 3px;
    padding: 0 2px;
    box-shadow: inset 0 -1px 0 color-mix(in srgb, var(--amber) 50%, transparent);
  }
  mark.find-hit.on,
  .sched-hit.find.on {
    background: var(--amber);
    color: #17140c;
    box-shadow: none;
  }
  .sched-hit.find {
    background: color-mix(in srgb, var(--amber) 22%, transparent);
    box-shadow: inset 0 -1px 0 color-mix(in srgb, var(--amber) 50%, transparent);
  }
  /* ───────── Data detectors — a number you can dial ─────────
     A phone number, a link and a street address inside a bubble are the three
     things every phone messenger has made tappable since 2009, and here they
     were characters you had to retype with a thumb. Underline only, ink
     inherited: a bubble is a sentence, not a page of links. No hover colour,
     no weight change, nothing that moves. */
  .bubble-link {
    color: inherit;
    text-decoration: underline;
    text-decoration-thickness: 1px;
    text-underline-offset: 2px;
    /* iOS shows the Call / Add to Contacts / Open in Maps callout only on
       text it may select. The coarse-pointer block at the end of this file
       turns selection OFF for bubble bodies so a 450ms hold opens our own
       sheet instead of the loupe; these anchors are the deliberate exception,
       because that native menu is the entire point of detecting them. */
    -webkit-user-select: text;
    user-select: text;
    -webkit-touch-callout: default;
  }
  .bubble-link:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
  .bubble.out .bubble-link { color: #fff; }

  .bubble.out mark.find-hit { background: rgba(212,160,76,0.42); box-shadow: none; }
  .bubble.out mark.find-hit.on { background: var(--amber); color: #17140c; }
  .note-body mark.find-hit { color: var(--ink-0); }

  /* ───────── Per-message menu ─────────
     Fixed to the viewport so the scrollport can never clip it. Desktop: a
     small float above the bubble. Phone: the same list as a bottom sheet. */
  .msg-menu-scrim { display: none; }
  .msg-menu {
    position: fixed;
    left: var(--mx);
    top: var(--my);
    transform: translate(-50%, -100%);
    z-index: var(--z-menu);
    width: min(300px, calc(100vw - 32px));
    max-height: min(var(--mh, 420px), 60vh);
    overflow-y: auto;
    overscroll-behavior: contain;
    background: var(--glass-3);
    border: 1px solid var(--line-2);
    border-radius: var(--r-xl);
    box-shadow: 0 18px 52px -14px rgba(15, 23, 42, 0.17);
    padding: var(--s-2);
    display: flex;
    flex-direction: column;
    gap: 2px;
    animation: menuIn 140ms var(--ease-out);
  }
  .msg-menu.flip { transform: translate(-50%, 0); }
  @keyframes menuIn {
    from { opacity: 0; }
    to   { opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .msg-menu { animation: none; }
  }
  /* The message you're acting on, quoted once so the sheet has a subject.
     The rule under it moved to .mm-when: the excerpt and its timestamp are
     one head block, ruled off from the actions below together. */
  .mm-excerpt {
    margin: 0;
    padding: 4px var(--s-3) 2px;
    font-size: var(--t-label);
    line-height: 1.45;
    color: var(--ink-3);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .mm-when {
    display: block;
    padding: 0 var(--s-3) var(--s-2);
    font-size: var(--t-xs);
    color: var(--ink-3);
    font-variant-numeric: tabular-nums;
    border-bottom: 1px solid var(--line);
  }
  /* Header sheet subject — the conversation's own name, same head block. */
  .mm-title {
    margin: 0;
    padding: 4px var(--s-3) var(--s-2);
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    border-bottom: 1px solid var(--line);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* A row that holds a control instead of firing one (the schedule field). */
  .mm-field {
    display: grid;
    grid-template-columns: 16px 1fr;
    align-items: center;
    gap: 9px;
    padding: 8px var(--s-3);
    color: var(--ink-1);
    font-size: var(--t-sm);
    font-weight: 500;
  }
  .mm-field .sched-input { grid-column: 2; width: 100%; }
  .mm-note {
    margin: 0;
    padding: 2px var(--s-3) var(--s-2);
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
  }
  /* Header / composer sheets are phone surfaces only — above 720px they
     cannot render at all, so no desktop layout can ever see them. */
  .msg-menu.head-sheet { display: none; }
  .mm-group { display: flex; flex-direction: column; gap: 2px; padding: 4px 0; }
  .mm-head { margin: 0; padding: 8px var(--s-3) 2px; display: flex; align-items: center; gap: 9px; font-size: var(--t-xs); font-weight: 600; color: var(--ink-3); }
  .mm-check { display: inline-flex; color: var(--cwc-cobalt-2); }
  /* A choice and its time on one line, like a settings row. */
  .mm-item.mm-when { grid-template-columns: 16px minmax(0, 1fr) auto; }
  .mm-item.mm-when .mm-sub { grid-column: auto; text-align: right; }
  .mm-item.on { color: var(--ink-0); }
  .mm-group + .mm-group { border-top: 1px solid var(--line); }
  .mm-item {
    appearance: none;
    display: grid;
    grid-template-columns: 16px 1fr;
    align-items: center;
    gap: 9px;
    width: 100%;
    text-align: left;
    background: transparent;
    border: none;
    border-radius: var(--r-sm);
    color: var(--ink-1);
    font: inherit;
    font-size: var(--t-sm);
    font-weight: 500;
    padding: 8px var(--s-3);
    cursor: pointer;
    transition: background var(--d-fast) var(--ease-out);
  }
  .mm-item:hover { background: rgba(15, 23, 42, 0.06); color: var(--ink-0); }
  .mm-item:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  /* The brain's actions lead — cobalt ink, never a filled row. */
  .mm-item.smart { color: var(--cwc-cobalt-2); font-weight: 600; }
  /* The one destructive item in this sheet, and it only ever appears on an
     internal note. */
  .mm-item.danger { color: var(--red); }
  .mm-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mm-sub {
    grid-column: 2;
    font-size: var(--t-xs);
    font-weight: 500;
    color: var(--ink-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* ───────── The intelligence strip ─────────
     ONE quiet band above the composer: a cobalt mark, the read in plain ink,
     then actions in the same chip vocabulary the rest of the composer uses.
     No tinted panel, no filled CTA — it's a sentence with buttons after it,
     ruled off from the composer below by a single hairline. */
  /* ───────── Consent rail ─────────
     A STATE, not an alert. Hairline rule, one tone dot, ink label — the same
     grammar as .suggest directly beneath it, so the composer footer reads as
     one stack rather than as a warning bolted onto a message bar. No fill, no
     border-box, no uppercase: a customer exercising their legal right is not
     an error the app should shout about. It just has to be impossible to miss
     before you type. */
  .consent-bar {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    flex-wrap: wrap;
    padding: 0 2px var(--s-3);
    margin-bottom: var(--s-1);
    border-bottom: 1px solid var(--line);
    --tone: var(--red);
  }
  .consent-bar[data-tone="amber"] { --tone: var(--amber); }
  .cb-dot {
    width: 6px; height: 6px;
    border-radius: 50%;
    background: var(--tone);
    flex: none;
    margin-top: 6px;
  }
  .cb-said {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1 1 200px;
  }
  .cb-l {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--ink-0);
    min-width: 0;
  }
  .cb-s {
    font-size: var(--t-label);
    font-weight: 500;
    color: var(--ink-3);
    line-height: 1.45;
    min-width: 0;
  }
  /* The disagreement between the thread and the CRM row — the exact thing the
     owner is texted to "check the app" about. It gets ink, not a second dot. */
  .cb-warn { color: var(--ink-2); }
  .cb-acts {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    flex: none;
  }
  /* The two escapes reuse .suggest-act exactly — one control shape in this
     footer, never a fourth. The <a> needs the button's own resets. */
  .cb-acts .suggest-act { text-decoration: none; }

  .suggest {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    padding: 0 2px var(--s-3);
    margin-bottom: var(--s-1);
    border-bottom: 1px solid var(--line);
    animation: suggestIn 240ms var(--ease-out);
    /* Shrinkable for the same reason .smart-replies is — see the note there. */
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  @keyframes suggestIn { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: translateY(0); } }
  @media (prefers-reduced-motion: reduce) {
    .suggest { animation: none; }
  }
  .suggest-eye { color: var(--cwc-cobalt-2); display: inline-flex; flex: none; }
  .suggest-text {
    font-size: var(--t-sm);
    color: var(--ink-1);
    font-weight: 500;
    min-width: 0;
  }
  /* Promise already logged — informational, no action to sell. */
  .suggest-text.quiet { color: var(--ink-3); }
  .suggest-draft { flex-wrap: nowrap; }
  .suggest-text.draft-line {
    flex: 1 1 auto;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--ink-2);
    font-weight: 400;
  }
  .suggest-draft .suggest-act { flex: none; }
  .suggest-act {
    appearance: none;
    display: inline-flex; align-items: center; gap: 6px;
    background: transparent;
    border: 1px solid var(--line);
    color: var(--ink-2);
    padding: 5px 11px;
    border-radius: var(--r-md);
    font: inherit; font-size: var(--t-label); font-weight: 500; cursor: pointer;
    white-space: nowrap;   /* "Book Thu · 2 PM" is one atomic unit */
    transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out), border-color var(--d-fast) var(--ease-out);
  }
  .suggest-act:hover { color: var(--ink-0); background: rgba(15, 23, 42, 0.06); border-color: var(--line-2); }
  /* The one action worth taking wears the accent as ink + edge, not a fill. */
  .suggest-act.primary {
    color: var(--cwc-cobalt-2);
    border-color: var(--accent-edge);
    font-weight: 600;
  }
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
  .sched-input {
    background: var(--bg-0);
    border: 1px solid var(--line-2);
    border-radius: var(--r-md);
    color: var(--ink-0);
    font: inherit;
    font-size: var(--t-label);
    padding: 5px 8px;
    color-scheme: light;
  }

  /* ───────── Empty pane ───────── */
  .empty-pane {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--s-3);
    text-align: center;
    padding: var(--s-8) var(--s-5);
    color: var(--ink-2);
  }
  .ep-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ink-3);
    opacity: 0.65;
  }
  /* READER empty — the top step of the same voice, and byte-for-byte the
     email lane's `.edr-empty`: 30px glyph · 16px/600 title · 12.5px/500
     ink-3 body at 360px. The two lanes must not greet you differently. */
  .empty-pane h3 { font-family: var(--font-display); font-size: var(--t-md); font-weight: 600; color: var(--ink-0); letter-spacing: -0.02em; margin: 0; }
  .empty-pane p { max-width: 360px; font-size: var(--t-sm); font-weight: 500; color: var(--ink-3); line-height: 1.5; margin: 0; }
  .ep-keys { display: inline-flex; gap: var(--s-4); flex-wrap: wrap; justify-content: center; margin-top: var(--s-2); }
  .ep-key { font-size: var(--t-xs); color: var(--ink-3); display: inline-flex; align-items: center; gap: 4px; }
  kbd {
    font-family: var(--font-mono);
    font-size: var(--t-xs);
    background: rgba(15, 23, 42, 0.072);
    padding: 1px 5px;
    border-radius: 4px;
    color: var(--ink-1);
    border: 1px solid var(--line);
    font-weight: 600;
  }
  .mono { font-variant-numeric: tabular-nums; }   /* "3 of 12" — a figure, not code */

  @media (max-width: 900px) {
    .cv-back {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 44px;
      height: 44px;
      background: var(--bg-3);
      border: 1px solid var(--line);
      border-radius: var(--r-md);
      color: var(--ink-1);
      cursor: pointer;
      flex-shrink: 0;
    }
    .cv-back:active { background: var(--bg-2); }

    /* ───── FULL BLEED: on a phone this pane IS the screen ─────
       Measured on a 375×812 device: the conversation was a 343px card parked
       beside the thread list and pushed just off the right edge, and three
       nested boxes were taking 66px of the 375 before a single word of a
       message got drawn. The deck no longer keeps two panes side by side down
       here — the conversation is pushed OVER the list as its own view — and a
       card's chrome on a view that fills the viewport is pure loss: a hairline
       against nothing, a corner radius clipping the header's own corners
       against nothing, and a drop shadow cast onto the surface it is already
       flush with.

       This is a `:global` with `!important` for one reason and it is the same
       reason the padding reset at the top of this stylesheet needs it: the
       card treatment comes from Panel's own `.atlas-panel.pane` rule, which
       out-specifies any single class we can write from out here. The pane
       keeps its own internal walls (the header's bottom hairline, the
       composer's top hairline) — those are the seams that make the three
       regions read; it is only the OUTER box that goes.

       Everything the reader needs from the vanished list is already in the
       header this pane draws for itself: back, avatar, the correspondent's
       name and number, and the call button. */
    :global(.pane-convo) {
      border: none !important;
      border-radius: 0 !important;
      box-shadow: none !important;
      height: 100%;
      max-height: 100%;
      min-height: 0;
    }
    .cv-scroll { padding: var(--s-3); }
    .bubble-wrap { max-width: 88%; }
    /* NO env(safe-area-inset-bottom) HERE, deliberately. The composer is the
       bottom edge of the phone now, so the home-indicator inset absolutely has
       to be paid — but it is paid ONCE, by the cell, in Comms.svelte:
       `.deck[data-mobile-pane="convo"] .cell-convo` carries all four insets
       and drops the bottom one to 0 while body.kb-open (the keyboard is over
       the indicator, so paying for it there leaves a dead band above the
       keys). Adding it again here would double the gap on exactly the devices
       that have one, and would keep paying it with the keyboard up — the
       failure this pane has already shipped once. One owner per inset. */
    .composer { padding: var(--s-3); }
    /* Was 40. app.css floors touch controls at min-height: 44px and
       min-height beats height, so 40 painted as a 44-tall, 40-wide oval
       inside a capsule sized for a square. 44 makes the box the shape it
       already was being forced into. */
    .ts-step { width: 44px; height: 44px; }
    /* Touch targets — 44px header actions, toggles, tools and one-tap
       suggestion chips. */
    .ic-btn { width: 44px; height: 44px; }
    .ct-pill { min-height: 44px; }
    .tool { min-height: 44px; }
    .cv-earlier { min-height: 44px; padding: 8px 14px; }
    .suggest-act { min-height: 44px; }
    .suggest-x { width: 44px; height: 44px; align-items: center; justify-content: center; padding: 0; }
    .sr { min-height: 44px; }
    /* Retry is the highest-stakes control in the stream — it is the only way
       a text that never arrived gets sent — and it was shipping at 26px on
       the device where every undelivered message is actually noticed. */
    .bubble-retry { min-height: 44px; padding: 8px 14px; }
    /* The campaign footnote is a real destination, so it takes a real target.
       It is rare chrome — a thread carries one or two campaign-marked bubbles,
       not one per message — so 44px here costs the read nothing. */
    .msg-camp { min-height: 44px; padding: 6px 4px; }
    /* The 44px target is a halo, not the box: as a min-height it made the
       header's second line 44px tall, which pushed the contact's name up
       against the top edge of the screen. */
    .cv-mark-act { position: relative; min-height: 0; }
    .cv-mark-act::after { content: ''; position: absolute; left: -4px; right: -4px; top: 50%; height: 44px; transform: translateY(-50%); }
    /* The bookable word inside a bubble ("thursday") is 20px of text on a
       thumb. It keeps its place in the sentence; an invisible 44px halo
       takes the tap. */
    button.sched-hit { position: relative; }
    button.sched-hit::after { content: ''; position: absolute; left: 0; right: 0; top: 50%; height: 44px; transform: translateY(-50%); }
    .hint { display: none; }
    /* Same reason the ⌘+Return hint goes: a shortcut legend on a device with
       no keys is chrome that can never be used. */
    .ep-keys { display: none; }
  }
  @media (max-width: 720px) {
    /* ───── ONE 44px header row ─────
       Seven 44px actions could not share a row with the identity, so they
       used to wrap onto a second, sideways-scrolling rail: ~90px of chrome
       and a gesture (horizontal scroll) that fights the pane's own edge
       swipe. The row is now back · identity · Call · More, and the five
       triage actions live one tap down in .head-sheet. */
    .cv-head {
      flex-wrap: nowrap;
      gap: var(--s-2);
      padding: 0 var(--s-2);
      min-height: 44px;
    }
    /* Back is a glyph, not a box — the boxed chip read as a form control at
       the top of a conversation. 44px hit area is unchanged. */
    .cv-back { background: transparent; border-color: transparent; }
    .cv-avatar { width: 30px; height: 30px; font-size: var(--t-xs); border-radius: var(--r-sm); }
    .cv-name { font-size: var(--t-sm); line-height: 1.25; }
    /* WRAPS. It used to be `flex-wrap: nowrap; overflow: hidden` and every
       child is rigid (`.cv-mark { white-space: nowrap }`, no flex-shrink),
       so the line was cut mid-word with no ellipsis and no scroll: measured
       261px of marks inside a 173px .cv-meta at 375px. What fell off the
       right edge was whatever came after the number — and the first mark
       after the number is 'Stopped', the compliance fact. A second line
       pushes: .cv-head's 44px is a floor, not a cap. */
    .cv-line2 {
      flex-wrap: wrap;
      overflow: visible;
      gap: 7px;
      row-gap: 3px;
      font-size: var(--t-xs);
      line-height: 1.2;
      margin-top: 1px;
    }
    .cv-mark { font-size: var(--t-xs); }
    .cv-acts { gap: 0; flex-wrap: nowrap; }
    .cv-act-fold,
    .cv-info { display: none; }
    .cv-more { display: inline-flex; }
    /* Header + composer sheets: the same bottom-sheet geometry the message
       menu already gets below, so there is one sheet shape in this pane. */
    .msg-menu.head-sheet { display: flex; }
    /* Smart replies: one scrolling chip row, not a tall wrapped block that
       shoves the composer down (app.css .filters pattern). */
    .smart-replies {
      flex-wrap: nowrap;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior-x: contain;
      scrollbar-width: none;
      /* Trailing scroll extent equal to the fade. The mask paints against
         this element's border box and does not scroll with the chips, so
         without it the last suggestion is ghosted even at full scroll. */
      padding: 0 24px 4px 0;
      mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
      -webkit-mask-image: linear-gradient(90deg, black calc(100% - 24px), transparent);
    }
    .smart-replies::-webkit-scrollbar { display: none; }
    .smart-replies > * { flex-shrink: 0; }

    /* Keyboard up = you are typing. The mode toggle and the smart-reply rail
       (~90px of guidance chrome) yield that height back to the message
       canvas — on a landscape phone they were pushing the send row past the
       pane's clip edge. body.kb-open is the Shell's editable-has-focus
       proxy, so this tracks the keyboard on every platform without JS here.
       The chip flow survives: tap a chip while the keyboard is DOWN and it
       fills + focuses in one gesture; the suggestion strip (the brain's
       one-tap) stays. Note mode still declares itself without the toggle —
       amber field, note placeholder, "Add note" on the button. */
    :global(body.kb-open) .composer-toggle,
    :global(body.kb-open) .smart-replies { display: none; }

    /* ───── Composer → message bar ─────
       Was ~200px of form: a mode toggle, a 64px field with two character
       meters printed inside it, a chip row and a labelled Send on its own
       line. It is now ONE 44px pill with the send inside it and a "+" that
       folds everything else into a sheet. The suggestion strip and the
       smart-reply rail stay — those are the brain talking, not chrome. */
    .composer-toggle { display: none; }
    .ce-bar { display: none; }
    .ce-row {
      display: flex;
      align-items: flex-end;
      gap: var(--s-2);
    }
    .ce-plus {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex: none;
      width: 44px; height: 44px;
      background: transparent;
      border: none;
      border-radius: 50%;
      color: var(--ink-2);
      cursor: pointer;
      transition: color var(--d-fast) var(--ease-out), background var(--d-fast) var(--ease-out);
    }
    .ce-plus:active { background: rgba(15, 23, 42, 0.06); color: var(--ink-0); }
    .ce-plus:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    /* Column, so the segment meter can sit ABOVE the field (order:-1) rather
       than printing inside it. */
    .ce-area {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
    }
    .ce-input {
      min-height: 44px;
      padding: 11px 48px 11px 14px;   /* right gutter = the send circle */
      border-radius: 22px;
    }
    /* Provenance sits above the arithmetic: whether a human wrote these words
       outranks how many segments they will bill as. The bar is in-flow inside
       the composer footer, so it pushes the field up rather than floating over
       anything — it can never end up between the thumb and the keyboard. */
    .ce-draft { order: -2; padding: 0 var(--s-3); margin-bottom: 4px; }
    /* Both in-field meters go. 1600 chars is not a phone concern, and a
       running character count inside the field is the single loudest thing
       in a composer that should read like iMessage. */
    .ce-count { display: none; }
    .ce-meter { display: none; }
    /* The ONE meter that earns its pixels: this text will bill as more than
       one segment. Thin line above the field, only when it's true (.warn is
       set on exactly segs > 1). */
    .ce-meter.warn {
      display: block;
      order: -1;
      position: static;
      padding: 0 var(--s-3) 3px;
      font-size: var(--t-xs);
      /* The desktop clamp exists to dodge the character count, which is
         hidden here. On a phone the line owns its row and must wrap rather
         than truncate the one sentence that explains the extra segment. */
      max-width: none;
      white-space: normal;
      overflow: visible;
    }
    /* Send lives INSIDE the field, bottom-right — the thumb never leaves the
       bar. Still inside the holdFocus footer, so tapping it cannot blur the
       textarea and bounce the keyboard. */
    .ce-send {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      position: absolute;
      right: 4px;
      bottom: 4px;
      /* THE ELLIPSE. This is 36×36 with border-radius: 50%, and app.css floors
         every touch control at `min-height: 44px` — MIN-HEIGHT BEATS HEIGHT,
         so the app's primary Send button was rendering on every phone as a
         44-tall, 36-wide OVAL that overflowed the field it sits inside (a
         min-height: 44px pill, with this pinned 4px off the bottom). Not a
         spec miss: a visible defect on the most-looked-at control in the
         product, and invisible in a resized desktop browser because the floor
         only applies under (hover: none), (any-pointer: coarse).
         The disc STAYS 36 and the floor is neutralised with an explicit
         min-height, because 44 painted here does not fit: the field is 44 tall
         with 4px of inset, so a 44px circle would poke out of a 22px corner
         radius. The ::after below carries the hit area to the full 44 square
         instead — the target is honest, the geometry still fits. Same idiom
         as .ts-clear above and .know-x in the rail. */
      width: 36px; height: 36px; min-height: 36px;
      border: none;
      border-radius: 50%;
      background: var(--accent-solid);
      color: #fff;
      cursor: pointer;
      /* opacity is NOT transitioned any more. app.css gives every button a
         global `:active { opacity: 0.85 }`, and with opacity easing over
         --d-fast that press dip FADED IN — the one control the thumb uses
         most had the mushiest press in the app. Now the dip lands on contact
         and only the disabled/enabled cross-fade rides a transition. */
      transition: background-color var(--d-fast) var(--ease-out);
    }
    .ce-send { position: absolute; }
    .ce-send::after {
      content: '';
      position: absolute;
      top: 50%; left: 50%;
      width: 44px; height: 44px;
      transform: translate(-50%, -50%);
    }
    .ce-send:disabled { opacity: 0.32; cursor: default; }
    /* A fill step, not a scale: scale(0.94) rasters the send glyph at a
       fractional size for the whole press, which is exactly the softening
       Button.svelte's own note says it removed for this reason. */
    .ce-send:active:not(:disabled) { transition-duration: 0s; background: var(--accent-solid-press); }
    .ce-send:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    /* A note is not a send — it commits quietly, in note's own hairline. */
    .ce-area.note-mode .ce-send {
      background: transparent;
      border: 1px solid color-mix(in srgb, var(--amber) 45%, transparent);
      color: var(--amber);
    }

    /* The action menu becomes a real bottom sheet: full-width rows at
       thumb height, a scrim to dismiss, and it never covers the message
       you're acting on for longer than the tap. */
    .msg-menu-scrim {
      display: block;
      position: fixed;
      inset: 0;
      z-index: calc(var(--z-menu) - 1);
      background: rgba(15, 23, 42, 0.3);
      animation: scrimIn 160ms var(--ease-out);
    }
    @keyframes scrimIn { from { opacity: 0; } to { opacity: 1; } }
    .msg-menu,
    .msg-menu.flip {
      left: 0;
      right: 0;
      top: auto;
      /* Rides the keyboard: --comms-kb is the covered height published by
         the route's keyboardInset action (0 when the keyboard is down), so
         a long-press mid-typing opens the sheet ABOVE the keys, not under
         them. dvh (not vh) so a collapsed URL bar can't push the sheet's
         top off-screen, and the height budget shrinks with the keyboard. */
      bottom: var(--comms-kb, 0px);
      transform: none;
      width: 100%;
      max-width: 100%;
      max-height: min(74dvh, calc(100dvh - var(--comms-kb, 0px) - var(--s-6)));
      border-radius: var(--r-2xl) var(--r-2xl) 0 0;
      border-left: none;
      border-right: none;
      border-bottom: none;
      padding: var(--s-2) var(--s-2) calc(var(--s-3) + env(safe-area-inset-bottom, 0px));
      animation: sheetUp 260ms var(--ease-out);
    }
    @keyframes sheetUp {
      from { transform: translateY(100%); }
      to   { transform: translateY(0); }
    }
    .mm-excerpt { padding-top: var(--s-2); font-size: var(--t-label); }
    .mm-title { padding-top: var(--s-2); font-size: var(--t-sm); }
    .mm-item { padding: 13px var(--s-3); font-size: var(--t-sm); min-height: 48px; }
    .mm-field { padding: 10px var(--s-3) 13px; font-size: var(--t-sm); }
    /* --t-md (16px), not a 13px literal and not --t-base: this is an input.
       app.css already forces `max(16px, var(--t-base)) !important` on every
       input under 960px, so the rendered size does not change — this is
       token hygiene, not a live iOS-zoom fix. */
    .mm-field .sched-input { min-height: 44px; font-size: var(--t-md); }
    .mm-label { white-space: normal; }
  }
  /* ───────── Motion, once, at the end ─────────
     This block is LAST on purpose. The bottom-sheet rules above re-declare
     `.msg-menu { animation: sheetUp }` inside the 720px query, and an earlier
     reduced-motion override at equal specificity lost to it on source order —
     the sheet still flew up for a reader who asked it not to. `.flip` is
     listed too: it out-specifies a bare `.msg-menu`.
     The transitions below are the same suppression the thread list already
     does, so all three panes go still together instead of one of them. */
  @media (prefers-reduced-motion: reduce) {
    .msg-menu,
    .msg-menu.flip,
    .msg-menu-scrim { animation: none; }
    .ic-btn,
    .ic-btn:active,
    .ts-step,
    .ts-clear,
    .ct-pill,
    .ct-pill::after,
    .sr,
    .tool,
    .cv-earlier,
    .suggest-act,
    .suggest-x,
    .ma-btn,
    .bubble-retry,
    .picker-item,
    .mm-item,
    button.sched-hit,
    .ce-plus,
    .ce-send,
    .ce-input { transition: none; }
    .ic-btn:active { transform: none; }
    .ce-send:active:not(:disabled) { transform: none; }
  }
  @media (hover: none), (any-pointer: coarse) {
    /* Touch has no hover, so the floating rail is dead weight — long-press
       (or the More button on a keyboard) opens the full menu instead. That
       also means the iOS text callout must yield to our own sheet. */
    .msg-actions { display: none !important; }
    .bubble, .note { -webkit-touch-callout: none; }
    /* iOS begins word selection at roughly half a second — the same moment
       our long-press sheet opens. The loupe and the sheet fought over the
       gesture and the sheet lost, so the one action the hold exists for was
       unreachable on the device it was built for. Bubble text is not
       selectable on touch; Copy lives in the sheet, where the hold puts it.
       ThreadList rows have done exactly this since they shipped. Desktop
       selection is untouched. UNVERIFIED-ON-DEVICE. */
    .bubble, .note {
      -webkit-user-select: none;
      user-select: none;
    }
    /* The two things that must keep the native callout: a detected link
       (Call / Open in Maps) and a photo tile (Save Image). */
    .bubble-link, .mms-tile {
      -webkit-user-select: text;
      user-select: text;
      -webkit-touch-callout: default;
    }
  }
</style>
