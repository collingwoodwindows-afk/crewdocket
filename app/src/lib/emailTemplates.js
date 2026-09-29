// CWC Pro — curated business email templates + Gmail compose launcher.
//
// One voice, every send. These are the emails Sam actually sends, written
// once at full polish so every invoice/quote/reminder/receipt that leaves
// the company reads the same: professional, warm, zero fluff, money stated
// plainly, one clear link, one clear next step.
//
// Every template is a pure function(ctx) → { subject, body }. Rendering
// happens here; the drills just gather context and call gmailCompose().
//
// THE RULES THIS FILE IS AUDITED AGAINST (a customer reads the output, so
// each one is a correctness rule, not a style preference):
//
//   1. The SUBJECT says what the mail IS. "Invoice #118 — $11,074" beats
//      "the first business". The From line already carries who.
//   2. NOTHING renders a missing value. Every optional field is guarded:
//      a missing url must remove its whole sentence, not print
//      "View online: undefined"; a missing number must not print "#".
//      `fmt()` never returns "$NaN"; `numTag()` never returns a bare "#".
//   3. Amounts and dates are TRUE at the moment of sending. The reminder
//      says "still owing" because its caller may pass a remaining balance
//      OR a full total. Dates render long-form ("August 15, 2026"), never
//      as a raw ISO string.
//   4. Every body ends on the ONE thing the reader should do next.
//   5. Placeholders never escape. gmailCompose() strips any surviving
//      {token} from the subject and body as a last line of defence — an
//      unrendered {name} in a customer's inbox is the worst possible look.
//
// GMAIL, NOT MAILTO: Sam works out of Gmail in the browser under the
// business account. mailto: hands the draft to whatever the OS thinks the
// mail client is (often nothing useful on Windows). gmailCompose() opens a
// Gmail compose window pinned to the business account via authuser; if the
// popup is blocked we fall back to mailto so the action never dead-ends.

import { store } from './store.svelte.js';
// Identity comes from business.js — the business's own saved settings, blank
// where unset. reviewUrl() delegates to the installed settings resolver, so a
// changed link in Settings changes what customers receive.
import { email as businessEmail, etransferEmail, signoff as businessSignoff,
         reviewUrl, phone, emailApp } from './business.js';

// The signature — customizable in Templates → Email signature (stored on
// cwc/data.emailSignature). Multi-line supported: name, title, phone,
// website, whatever the owner wants under every send. Falls back to
// business.js signoff() — "Owner — Business name", derived from the live
// profile.
export function signoff() {
  return String(store.emailSignature || '').trim() || businessSignoff();
}

// The account Gmail composes under (the authuser pin). Reads the legacy
// `store.businessEmail` seam first — no settings field writes it yet — then
// business.js email(), which reads settings.business.email before falling
// back to the compiled inbox. The e-transfer sentences in the bodies below
// call etransferEmail() instead: where money goes is its own field, distinct
// from the account mail composes under (they resolve identically today).
//
// THE PAYMENT WORD — `e-transfer`, hyphenated, lowercase t, an ordinary
// common noun capitalised only when it opens a sentence ("E-transfer is
// easiest —"). Same spelling as business.js paymentLine(), ChaseQueue's chase
// ladder and the comms SMS templates, so one debt never arrives spelled three
// ways. Not "e-Transfer", not "Interac e-Transfer" — that is bank chrome.
function bizEmail() {
  return String(store.businessEmail || '').trim() || businessEmail();
}

// ── Placeholder backstop ─────────────────────────────────────────────────
// Nothing in THIS file emits {tokens} — every template is a JS literal. But
// the signature is free text the owner types, and callers hand us strings
// from elsewhere in the app (SMS templates use {name}/{total} syntax). If
// one ever reaches a draft, dropping it beats mailing it.
const UNRESOLVED = /\{\s*[a-zA-Z][\w .-]{0,24}\}/g;
function sanitize(s, where) {
  const src = String(s ?? '');
  const found = src.match(UNRESOLVED);
  if (!found) return src;
  console.warn('[email] unresolved placeholder removed from ' + where + ': ' + found.join(', '));
  return src.replace(UNRESOLVED, '').replace(/[ \t]{2,}/g, ' ');
}

/**
 * Which composer an Email button opens. Gmail's web composer only helps an
 * owner whose mail IS Gmail, at a computer; for everyone else — an Outlook or
 * custom-domain inbox, or anyone on a phone — it is a Gmail sign-in page. So:
 * the owner's choice (Settings → Business → Email opens in), else Gmail for a
 * gmail.com address on a device with a mouse, else the device's own mail app.
 * @returns {'gmail'|'mail-app'}
 */
export function composeTarget({ app = emailApp(), address = bizEmail(), touch = isTouchDevice() } = {}) {
  if (app === 'gmail') return 'gmail';
  if (app === 'mail-app') return 'mail-app';
  return /@(gmail|googlemail)\.com$/i.test(String(address || '').trim()) && !touch ? 'gmail' : 'mail-app';
}

function isTouchDevice() {
  try { return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(hover: none)').matches; }
  catch { return false; }
}

export function gmailCompose({ to = '', subject = '', body = '' }) {
  const su = sanitize(subject, 'subject');
  const bd = sanitize(body, 'body');
  const mailto = `mailto:${encodeURIComponent(to).replace(/%40/g, '@')}?subject=${encodeURIComponent(su)}&body=${encodeURIComponent(bd)}`;
  if (composeTarget() === 'mail-app') { location.href = mailto; return; }
  const gmail = 'https://mail.google.com/mail/'
    + '?authuser=' + encodeURIComponent(bizEmail())
    + '&view=cm&fs=1'
    + (to ? '&to=' + encodeURIComponent(to) : '')
    + '&su=' + encodeURIComponent(su)
    + '&body=' + encodeURIComponent(bd);
  const win = window.open(gmail, '_blank', 'noopener');
  if (!win) {
    // Popup blocked — fall back to the OS mail handler.
    location.href = mailto;
  }
}

// Open the ORIGINAL message in Gmail. The hub stores plain text only, so
// attachments, inline images and formatting live exactly one place: the
// real thread. This is the escape hatch to it.
// Returns false when there's no thread id to open (caller hides the action).
export function gmailThread(threadId) {
  const id = String(threadId || '').trim();
  if (!id) return false;
  const url = 'https://mail.google.com/mail/'
    + '?authuser=' + encodeURIComponent(bizEmail())
    + '#all/' + encodeURIComponent(id);
  const win = window.open(url, '_blank', 'noopener');
  return !!win;
}

// ── shared bits ──────────────────────────────────────────────────────────

// "Jane Robertson" → "Jane". An email address is NOT a first name — an
// unmatched sender greeted as "Hi dana.whitfield83," reads like spam.
const firstName = (name) => {
  const s = String(name || '').trim();
  if (!s || s.includes('@')) return 'there';
  const t = (s.split(/\s+/)[0] || '').replace(/[,.]+$/, '');
  return t || 'there';
};

// Money, always a real figure. Number(undefined) is NaN and NaN.toLocaleString
// is the string "NaN" — "$NaN owing" has to be impossible.
const fmt = (n) => {
  const v = Number(n);
  const num = Number.isFinite(v) ? v : 0;
  return '$' + num.toLocaleString('en-CA', {
    minimumFractionDigits: num % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2
  });
};

// "#118" or '' — never a naked "#". Callers phrase around the empty case.
const numTag = (n) => {
  const s = (n === 0 || n) ? String(n).trim() : '';
  return s ? '#' + s.replace(/^#+/, '') : '';
};

const clean = (v) => String(v ?? '').trim();

// Conditional block: `...only(cond, 'a', '')` contributes nothing when false,
// so an absent link takes its whole sentence AND its blank line with it.
const only = (cond, ...lines) => (cond ? lines : []);

// ISO → "August 15, 2026". Anything already human passes through untouched,
// so a caller that formats its own date isn't double-handled.
function longDate(v) {
  const s = clean(v);
  if (!s) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return s;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleDateString('en-CA', { month: 'long', day: 'numeric', year: 'numeric' });
}

// Render invoice/quote line items as a clean bullet block. Accepts the
// normalized {description, qty, rate, amount} shape.
function itemLines(items) {
  const arr = (items || []).filter(it => it && (it.description || it.desc));
  if (!arr.length) return '';
  return arr.map(it => {
    const desc = it.description || it.desc;
    const qty = Number(it.qty) || 1;
    const amt = Number(it.amount) || qty * (Number(it.rate ?? it.price) || 0);
    return `• ${desc}${qty > 1 ? ` (×${qty})` : ''}: ${fmt(amt)}`;
  }).join('\n');
}

// Labelled lines, not an equation. "Subtotal $400 + HST $52 = $452" is a
// receipt written by a developer; three labelled lines is one a customer
// reads without arithmetic.
function totalsBlock({ subtotal, hst, grand, includeHst = true }) {
  if (!includeHst || !Number(hst)) return `Total: ${fmt(grand)}`;
  return [
    `Subtotal: ${fmt(subtotal)}`,
    `HST: ${fmt(hst)}`,
    `Total: ${fmt(grand)}`
  ].join('\n');
}

// ── Brain-drafted replies ────────────────────────────────────────────────
// smartParse's draftReply() writes for the SMS lane. Two of its habits don't
// travel to email: it opens with its own "Hi Jane, " greeting (the email
// body already has one), and it says "text" / "Reply YES" (an email contact
// may have never given us a phone). Both are fixed here rather than in
// smartParse — the parser stays channel-agnostic and the SMS suite stays
// green.
function stripGreeting(s) {
  return String(s || '').replace(/^\s*(hi|hey|hello)\b[^,]{0,40},\s*/i, '').trim();
}
function emailize(s) {
  // Case-SENSITIVE, capitalised form first: an /i pass would rewrite
  // "We'll text" with a lowercase replacement and drop the capital at the
  // start of a sentence.
  return String(s || '')
    .replace(/\bReply YES and you're set\./g, "Just reply here and I'll lock it in.")
    .replace(/\bWe'll text\b/g, "We'll message")
    .replace(/\bwe'll text\b/g, "we'll message")
    .replace(/\bI'll text you\b/g, "I'll message you")
    .replace(/\btext a quick photo\b/g, 'send a quick photo')
    .replace(/\bhave them text this line anytime\b/g, 'have them email us anytime');
}
const sentenceCase = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');

// ── templates ────────────────────────────────────────────────────────────
export const EMAIL_TEMPLATES = {

  // ── THE WIN-BACK, 2026-08-23 ──────────────────────────────────────────
  // For the people who replied STOP to the accidental blast. Their PHONE is
  // blocked at the carrier (Twilio 21610) — no text can reach them, ours or
  // anyone's, until THEY send START. Email is a different channel and is not
  // covered by that block; for an existing customer CASL's existing-business-
  // relationship gives implied consent, which is why this template is for the
  // BOOK, not for strangers.
  //
  // It does three jobs in one message so nobody gets contacted twice:
  //   1. apologises properly, first, with no offer attached to the apology
  //   2. explains how to turn texts back on (START) — the ONLY thing that works
  //   3. asks the winter interest question, framed as the honest maybe it is
  // ctx: { name, wantsWinter (bool, default true) }
  winBack(ctx) {
    const who = firstName(ctx.name);
    return {
      subject: `An apology from ${businessName()}`,
      body: [
        `Hi ${who},`,
        ``,
        `You got a text from us at 9pm on a Friday last week that was never meant to go out. We're setting up a new system here and it fired before I had it dialled in. Wrong message, worst possible time, and that's on me. It's sorted now, and sorry for barging in on your evening.`,
        ``,
        `You replied STOP, which I completely understand. That switches our texts off at the phone network level, so I can't turn it back on from my end even if I wanted to - only you can, by texting START to ${phone()}. Entirely your call, and no hard feelings either way.`,
        ...only(ctx.wantsWinter !== false,
        ``,
        `What I'd actually been meaning to ask you about: we're looking at running snow clearing and Christmas lights this winter, and I'd rather ask than guess. Our Toolcat stays in town all season, so clearing and salting would be steady through every storm, not whenever someone gets around to driving over.`,
        ``,
        `If you'd want a price on either, just reply to this email with SNOW, LIGHTS or BOTH. No obligation - I'm only working out whether there's enough interest to go ahead. If there is, I'll come back with numbers for your place in about a week.`),
        ``,
        `Sorry again for the noise.`,
        ``,
        signoff()
      ].join('\n')
    };
  },


  // Fresh invoice → client. ctx: { name, num, items, subtotal, hst, grand,
  // includeHst, url, service }
  invoiceSend(ctx) {
    const tag = numTag(ctx.num);
    const url = clean(ctx.url);
    const service = clean(ctx.service);
    const lines = itemLines(ctx.items);
    return {
      subject: (tag ? `Invoice ${tag}` : 'Your invoice')
        + ` — ${fmt(ctx.grand)}`
        + (service ? ` · ${service}` : ''),
      body: [
        `Hi ${firstName(ctx.name)},`,
        ``,
        `Thanks again for having us out — here's your invoice${tag ? ` (${tag})` : ''}.`,
        ``,
        ...only(!!lines, lines, ``),
        totalsBlock(ctx),
        // No share link yet (the invoice has no number) → no dead sentence.
        ...only(!!url, ``, `View or print it here:`, url),
        ``,
        `E-transfer is easiest — ${etransferEmail()} (auto-deposit, no password needed). Cash or cheque work too.`,
        ``,
        `Any questions, just reply to this email.`,
        ``,
        `Thanks,`,
        signoff()
      ].join('\n')
    };
  },

  // Unpaid nudge. ctx: { name, num, grand, url, ageDays }
  // `grand` is the FULL total from InvoiceDrill but the REMAINING balance from
  // the email hub, so the wording has to be true either way — "still owing"
  // covers both; "your invoice for X" would be a lie on a part-paid invoice.
  invoiceReminder(ctx) {
    const tag = numTag(ctx.num);
    const url = clean(ctx.url);
    const owed = fmt(ctx.grand);
    const which = tag ? `invoice ${tag}` : 'your invoice';
    const aged = Number(ctx.ageDays) >= 30;
    return {
      subject: (tag ? `Invoice ${tag}` : 'Your invoice') + ` — ${owed} still owing`,
      body: [
        `Hi ${firstName(ctx.name)},`,
        ``,
        aged
          ? `Circling back on ${which} — ${owed} is still owing. It's been open a while now and I want to make sure it didn't just slip through the cracks.`
          : `Quick note — there's ${owed} still owing on ${which}.`,
        ``,
        ...only(!!url, `View it here: ${url}`, ``),
        `E-transfer to ${etransferEmail()} (auto-deposit) is easiest — cash or cheque work too. If it's already on its way, ignore this and thanks.`,
        ``,
        `Appreciate it,`,
        signoff()
      ].join('\n')
    };
  },

  // Quote → client. ctx: { name, num, grand, url, service, expires, items }
  quoteSend(ctx) {
    const tag = numTag(ctx.num);
    const url = clean(ctx.url);
    const service = clean(ctx.service);
    const expires = longDate(ctx.expires);
    const lines = itemLines(ctx.items);
    return {
      subject: (tag ? `Quote ${tag}` : 'Your quote')
        + ` — ${fmt(ctx.grand)}`
        + (service ? ` · ${service}` : ''),
      body: [
        `Hi ${firstName(ctx.name)},`,
        ``,
        `Here's your quote${service ? ` for ${service}` : ''} — ${fmt(ctx.grand)}.`,
        ``,
        ...only(!!lines, lines, ``),
        // With a link: read it and accept from the phone. Without one, the
        // email still has to stand on its own and end on a next step.
        ...only(!!url, `You can read it and accept it right from your phone:`, url, ``),
        ...only(!url, `Happy to send the full written breakdown over if you'd like it.`, ``),
        ...only(!!expires, `This price is good until ${expires}.`, ``),
        `Any questions, or if you want something added or taken off — just reply here and I'll sort it out.`,
        ``,
        `Thanks,`,
        signoff()
      ].join('\n')
    };
  },

  // Stalled-quote follow-up. ctx: { name, num, grand, url, sentDaysAgo }
  quoteFollowUp(ctx) {
    const tag = numTag(ctx.num);
    const url = clean(ctx.url);
    const days = Number(ctx.sentDaysAgo);
    // "1 days ago" is the kind of small wrongness a customer notices.
    const ago = Number.isFinite(days) && days > 0
      ? ` ${days} day${days === 1 ? '' : 's'} ago`
      : '';
    return {
      subject: `Checking in — ${tag ? `quote ${tag}` : 'your quote'} · ${fmt(ctx.grand)}`,
      body: [
        `Hi ${firstName(ctx.name)},`,
        ``,
        `Just checking in on the quote I sent over${ago} — wanted to make sure it landed and see if you had any questions.`,
        ``,
        ...only(!!url, `Here it is again: ${url}`, ``),
        `Happy to change the scope or the price if something doesn't fit. And if the timing just isn't right, no problem at all — tell me when to check back.`,
        ``,
        `Thanks,`,
        signoff()
      ].join('\n')
    };
  },

  // Multi-proposal bundle. ctx: { name, count, url, grand }
  bundleSend(ctx) {
    const n = Number(ctx.count) || 0;
    const url = clean(ctx.url);
    const money = Number(ctx.grand) ? fmt(ctx.grand) : '';
    const many = n !== 1;
    return {
      // "Proposals", not "quotes" — BundlePublic (the page this link opens)
      // says "Proposal bundle · N proposals". The email has to use the word
      // the customer is about to read, or the link feels like the wrong one.
      subject: (n ? `Your ${n} proposal${many ? 's' : ''}` : 'Your proposals')
        + (money ? ` — ${money}` : ''),
      body: [
        `Hi ${firstName(ctx.name)},`,
        ``,
        many
          ? `I've put all ${n || 'the'} proposals on one page so they're easy to compare side by side${money ? ` — ${money} combined` : ''}:`
          : `Here's your proposal${money ? ` — ${money}` : ''}:`,
        ``,
        ...only(!!url, url, ``),
        many
          ? `You can accept them one at a time, so take whichever ones make sense and leave the rest. Questions on any of them — just reply here.`
          : `You can accept it right from your phone. Any questions — just reply here.`,
        ``,
        `Thanks,`,
        signoff()
      ].join('\n')
    };
  },

  // ── Email-hub replies — composed from the reader, context-aware ──

  // Confirm a slot they proposed (the brain parsed it). ctx: { name, dateLabel }
  hubBookingConfirm(ctx) {
    const when = clean(ctx.dateLabel);
    return {
      subject: when ? `You're booked — ${when}` : `You're booked in`,
      body: [
        `Hi ${firstName(ctx.name)},`,
        ``,
        // An email contact may never have given us a phone — promise a
        // heads-up, not specifically a text.
        `Perfect — you're booked in${when ? ` for ${when}` : ''}. We'll give you a heads-up before we arrive.`,
        ``,
        `If anything changes on your end, just reply here.`,
        ``,
        `Thanks,`,
        signoff()
      ].join('\n')
    };
  },

  // Answer a price/quote ask. ctx: { name, service }
  hubQuoteReply(ctx) {
    const service = clean(ctx.service);
    return {
      subject: `Your quote — two quick things I need`,
      body: [
        `Hi ${firstName(ctx.name)},`,
        ``,
        `Thanks for reaching out — happy to put a price together for you${service ? ` on ${service}` : ''}.`,
        ``,
        `Two quick things so the number I give you is the right one:`,
        `• the address`,
        `• a photo or two if it's handy (the front and back of the house is perfect)`,
        ``,
        `I'll get a price back to you, usually the same day.`,
        ``,
        `Thanks,`,
        signoff()
      ].join('\n')
    };
  },

  // General professional reply shell. ctx: { name }
  // Subject deliberately empty — the caller keeps the original "Re: …".
  hubGeneralReply(ctx) {
    return {
      subject: ``,
      body: [
        `Hi ${firstName(ctx.name)},`,
        ``,
        ``,
        ``,
        `Thanks,`,
        signoff()
      ].join('\n')
    };
  },

  // The brain's own reply, wrapped as a real email.
  // ctx: { name, draft, subject } — `draft` is smartParse draftReply() output.
  // Falls back to the empty shell if there's nothing to say, so this is
  // always safe to call.
  hubDraftReply(ctx) {
    const line = sentenceCase(stripGreeting(emailize(clean(ctx.draft))));
    if (!line) return EMAIL_TEMPLATES.hubGeneralReply(ctx);
    const subj = clean(ctx.subject);
    return {
      subject: subj ? (/^re:/i.test(subj) ? subj : 'Re: ' + subj) : '',
      body: [
        `Hi ${firstName(ctx.name)},`,
        ``,
        line,
        ``,
        `Thanks,`,
        signoff()
      ].join('\n')
    };
  },

  // Paid → thanks + receipt + review ask. ctx: { name, num, grand, method }
  paymentReceipt(ctx) {
    const tag = numTag(ctx.num);
    const method = clean(ctx.method);
    // The owner's configured review link, not the compiled constant — a
    // changed link in Settings has to change what customers receive.
    const review = clean(reviewUrl());
    return {
      subject: tag ? `Payment received — invoice ${tag}` : `Payment received — thank you`,
      body: [
        `Hi ${firstName(ctx.name)},`,
        ``,
        `Got your payment${method ? ` (${method})` : ''}${tag ? ` for invoice ${tag}` : ''} — ${fmt(ctx.grand)}. You're all settled up. Consider this your receipt.`,
        ``,
        ...only(!!review,
          `If you were happy with the work, a quick Google review genuinely helps a small local crew like ours:`,
          review,
          ``),
        `See you next time,`,
        signoff()
      ].join('\n')
    };
  }
};
