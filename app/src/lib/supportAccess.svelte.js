// ═══════════════════════════════════════════════════════════════════════════
// SUPPORT ACCESS — the tenant's side of the glass.
// ═══════════════════════════════════════════════════════════════════════════
//
// This is the module the BUSINESS OWNER's app runs. Everything here answers
// one of five questions, in their words, on their screen:
//
//   · someone at CrewDocket wants to look at my workspace — what exactly, for
//     how long, and what will they be able to do?
//   · what happens if I just… don't answer?
//   · someone is in right now — how do I see it, and how do I stop it?
//   · what did they actually look at, ever, and can I keep that record?
//   · how do I take my whole book and leave?
//
// THE ONE RULE THIS FILE EXISTS TO ENFORCE. What the owner is SHOWN and what
// the token can DO must be the same thing. The gap between those two is the
// entire failure mode of consent UI — a screen that says "read-only access to
// your account" over a token that can write, or that says "2 hours" over a
// grant that renews. So the vocabulary below is a deliberate, tested MIRROR of
// `functions/support.js`, which is canonical. `v2/scripts/support.test.mjs`
// compares them value by value and fails the build on the first character of
// drift. Two copies exist because the browser bundle cannot require a CJS
// module out of `functions/` — not because anyone thought two sources of truth
// was a good idea.
//
// ─────────────────────────────────────────────────────────────────────────
// WHAT THIS MODULE DELIBERATELY DOES NOT IMPORT
// ─────────────────────────────────────────────────────────────────────────
// Nothing. No store, no firestore.js, no firebase. Two reasons:
//
//   1. THE EXPORT MUST NOT NEED A SERVER. `buildBookExport()` takes the data
//      as an argument and returns files. It runs from whatever the app already
//      has in memory. A tenant whose account was suspended this morning, or
//      whose platform vendor has stopped answering the phone, can still open
//      the app and walk out with their book — because that path never asks
//      anyone's permission. An export that goes through a server is an export
//      somebody can switch off.
//   2. It stays testable in plain node, which is why the covenant assertions
//      in the suite are cheap enough to actually exist.
//
// The component that renders this (`SupportAccess.svelte`, not this file)
// passes the store arrays in. That is the whole contract.
//
// ─────────────────────────────────────────────────────────────────────────
// A NOTE ON THE COPY IN HERE
// ─────────────────────────────────────────────────────────────────────────
// The strings are not placeholders and should not be "tightened" later by
// someone optimising for word count. A consent screen is the one surface where
// saying LESS is not clearer, it is just vaguer, and vaguer is what makes a
// yes worthless. In particular, `consentCopy()` states what support will NOT
// be able to do, unprompted. Volunteering the limits is what makes the
// permissions believable — a screen that only lists what it wants reads like
// every permission dialog anyone has ever tapped through.

// ═══════════════════════════════════════════════════════════════════════════
// 1 · THE MIRRORED VOCABULARY
// ═══════════════════════════════════════════════════════════════════════════
// Canonical source: functions/support.js. Do not edit one without the other;
// the suite will not let you.

export const SUPPORT_SCHEMA_VERSION = 1;

export const SCOPES = Object.freeze({
  'read:diagnostics': Object.freeze({ order: 1, kind: 'read', area: 'diagnostics', maxMinutes: 120, defaultMinutes: 120, customerPii: false, thirdParty: false }),
  'read:records':     Object.freeze({ order: 2, kind: 'read', area: 'records',     maxMinutes: 480, defaultMinutes: 120, customerPii: true,  thirdParty: false }),
  'read:comms':       Object.freeze({ order: 3, kind: 'read', area: 'comms',       maxMinutes: 30,  defaultMinutes: 30,  customerPii: true,  thirdParty: true  }),
  'write:records':    Object.freeze({ order: 4, kind: 'write', area: 'records',    maxMinutes: 30,  defaultMinutes: 30,  customerPii: true,  thirdParty: false })
});

export const SCOPE_NAMES = Object.freeze(
  Object.keys(SCOPES).sort((a, b) => SCOPES[a].order - SCOPES[b].order)
);

export const SCOPE_PLAIN = Object.freeze({
  'read:diagnostics': 'your settings and counts (no customer details)',
  'read:records': 'your client, job, invoice and quote records',
  'read:comms': 'your message history with your customers',
  'write:records': 'permission to correct your records'
});

export const GRANT_DURATIONS_MIN = Object.freeze([30, 120, 480]);
export const REQUEST_TTL_MS = 72 * 60 * 60 * 1000;
export const IDLE_CLOSE_MS = 15 * 60 * 1000;

export const BREAK_GLASS_CLASSES = Object.freeze({
  lockout: Object.freeze({
    scopes: Object.freeze(['read:diagnostics']),
    minutes: 60,
    needsShortCode: false,
    plain: 'The owner cannot sign in, so they cannot grant access. This opens ' +
           'settings and counts only — no customer records.'
  }),
  dataloss: Object.freeze({
    scopes: Object.freeze(['read:records', 'write:records']),
    minutes: 30,
    needsShortCode: true,
    plain: 'Records are being lost or corrupted right now and waiting for a ' +
           'reply would cost data that cannot be recovered.'
  })
});

// ═══════════════════════════════════════════════════════════════════════════
// 2 · THE CLOCK
// ═══════════════════════════════════════════════════════════════════════════
// Mirrors functions/support.js. The client's copy is for RENDERING only — it
// decides what the banner says, never whether access is allowed. Enforcement
// is the rules' job, reading the grant document on every request. If these two
// ever disagree the client is wrong by definition, and the visible symptom is
// a countdown that is a few seconds off, which is the correct place for the
// error to land.

function toMs(v) {
  if (v === null || v === undefined || v === '') return NaN;
  if (typeof v === 'number') return v;
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'object' && typeof v.toMillis === 'function') return v.toMillis();
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : NaN;
}

/** @returns {'pending'|'granted'|'declined'|'expired'|'withdrawn'} */
export function requestState(req, nowMs = Date.now()) {
  if (!req) return 'expired';
  const s = String(req.state || 'pending');
  if (s === 'granted' || s === 'declined' || s === 'withdrawn') return s;
  const exp = toMs(req.expiresAt);
  if (Number.isFinite(exp) && nowMs >= exp) return 'expired';
  return 'pending';
}

/** @returns {'live'|'revoked'|'expired'|'idle'|'none'} */
export function grantState(grant, nowMs = Date.now()) {
  if (!grant) return 'none';
  if (grant.revokedAt) return 'revoked';
  const exp = toMs(grant.expiresAt);
  if (!Number.isFinite(exp)) return 'expired';
  if (nowMs >= exp) return 'expired';
  const last = toMs(grant.lastAccessAt != null ? grant.lastAccessAt : grant.grantedAt);
  if (Number.isFinite(last) && nowMs - last >= IDLE_CLOSE_MS) return 'idle';
  return 'live';
}

export function grantIsLive(grant, nowMs = Date.now()) {
  return grantState(grant, nowMs) === 'live';
}

export function remainingMs(grant, nowMs = Date.now()) {
  const exp = toMs(grant?.expiresAt);
  if (!Number.isFinite(exp)) return 0;
  return Math.max(0, exp - nowMs);
}

/**
 * The countdown string. Coarse on purpose above an hour, to the second under a
 * minute — the last minute is the one where somebody is deciding whether to
 * hit revoke, and "less than a minute" is not enough information at that point.
 */
export function countdownLabel(grant, nowMs = Date.now()) {
  const ms = remainingMs(grant, nowMs);
  if (ms <= 0) return 'ended';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s left`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m left`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${h}h ${rem}m left` : `${h}h left`;
}

export function plainScopes(scopes) {
  const list = (Array.isArray(scopes) ? scopes : []).map((s) => SCOPE_PLAIN[s] || s);
  if (!list.length) return 'nothing';
  if (list.length === 1) return list[0];
  return list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];
}

export function plainMinutes(min) {
  const m = Number(min) || 0;
  if (m < 60) return `${m} minutes`;
  const h = m / 60;
  return h === 1 ? '1 hour' : `${Number.isInteger(h) ? h : h.toFixed(1)} hours`;
}

// ═══════════════════════════════════════════════════════════════════════════
// 3 · THE CONSENT SCREEN'S WORDS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Everything the owner needs in order to answer honestly, as structured copy
 * the component lays out — never as pre-baked HTML, so the design law owns the
 * rendering and this file owns the truth.
 *
 * The four blocks, and why each one is there:
 *
 *   who / why      the requester and their reason VERBATIM. Not summarised.
 *                  If the reason is vague, the owner should see that it is
 *                  vague and decline on that basis.
 *   willSee        what this opens, in nouns the owner recognises. "Records"
 *                  is not a noun they recognise; "your client, job, invoice
 *                  and quote records" is.
 *   cannot         THE PART THAT BUILDS TRUST. Stated without being asked.
 *                  These are not reassurances, they are the enforcement
 *                  boundaries in functions/support.js pathPolicy(), written
 *                  out — which is why the list is short and specific rather
 *                  than a paragraph about how much we value your privacy.
 *   ifYouDoNothing the honest answer to the question everybody actually has.
 */
export function consentCopy(request, opts = {}) {
  const scopes = Array.isArray(request?.scopes) ? request.scopes : [];
  const minutes = Number(request?.minutes) || 0;
  const hasComms = scopes.includes('read:comms');
  const hasWrite = scopes.some((s) => SCOPES[s]?.kind === 'write');
  const touchesCustomers = scopes.some((s) => SCOPES[s]?.customerPii);

  const cannot = [
    'message, call or email any of your customers — no support session can ' +
    'reach your campaigns, your reminders or your send queue at all',
    'change where your money goes — your e-transfer address, your Stripe ' +
    'details and the business name on your customers\' bank statements are ' +
    'read-only to us, permanently',
    'edit or delete this history — it is written by the server and nobody at ' +
    'CrewDocket can touch it, including us'
  ];
  if (!hasWrite) cannot.unshift('change anything — this is read-only');
  if (!hasComms) cannot.unshift('read your messages with your customers');

  return {
    who: String(request?.requestedBy || 'CrewDocket support'),
    reason: String(request?.reason || ''),
    ticket: String(request?.ticket || ''),
    willSee: scopes.map((s) => SCOPE_PLAIN[s] || s),
    scopes: scopes.slice(),
    duration: plainMinutes(minutes),
    durationChoices: GRANT_DURATIONS_MIN.filter(
      (m) => m <= Math.min(...scopes.map((s) => SCOPES[s]?.maxMinutes ?? 30), minutes || Infinity)
    ),
    cannot,
    touchesCustomers,
    thirdPartyWarning: hasComms
      ? 'These are your customers\' words, not yours. They never agreed to ' +
        'anyone reading them. That is why this one is capped at 30 minutes, ' +
        'asked for on its own, and never bundled with anything else.'
      : '',
    writeWarning: hasWrite
      ? 'This one lets support CHANGE your records. Every change is recorded ' +
        'below with what it was before and after, and it is attributed to ' +
        'CrewDocket support — never to you or your crew.'
      : '',
    ifYouDoNothing:
      'Nothing opens. The request lapses in 3 days on its own and they have to ' +
      'ask again from the start. Ignoring it is a complete answer.',
    revokeNote:
      'You can revoke this at any second while it is open. It stops on the very ' +
      'next thing they try to load — not whenever their session happens to expire.',
    ownerOnly:
      'Only you, the owner, can answer this. Nobody on your crew can grant it ' +
      'and nobody at CrewDocket can grant it for you.',
    expiresAt: request?.expiresAt || null,
    lapsesIn: opts.now ? countdownLabel({ expiresAt: request?.expiresAt }, opts.now) : ''
  };
}

/**
 * The banner model, for the persistent bar `Shell.svelte` already has the
 * shape for (its impersonation banner). Reuse that pattern verbatim rather
 * than inventing a second prominent-bar idiom — the tenant has already learned
 * what a bar across the top of this app means.
 */
export function bannerFor(grant, nowMs = Date.now()) {
  if (!grant) return null;
  const st = grantState(grant, nowMs);
  const isBG = !!grant.breakGlass;

  // A break-glass notice OUTLIVES the session. The grant expiring does not
  // clear the banner; only the owner acknowledging it does. A break-glass
  // nobody noticed is a backdoor with a nicer name.
  if (isBG && !grant.acknowledgedAt) {
    return {
      tone: 'negative',
      sticky: true,
      dismissible: false,
      title: st === 'live'
        ? 'CrewDocket support is in your workspace on emergency access'
        : 'CrewDocket support used emergency access to your workspace',
      lines: [
        `${plainScopes(grant.scopes)} · ${plainMinutes(grant.minutes)}`,
        `Their reason, word for word: "${String(grant.reason || '')}"`,
        grant.patternFlag
          ? 'This is not the first emergency access recently. That is worth asking about.'
          : ''
      ].filter(Boolean),
      actions: st === 'live'
        ? [{ id: 'revoke', label: 'Revoke now' }, { id: 'ack', label: 'I have read this' }]
        : [{ id: 'ack', label: 'I have read this' }],
      countdown: st === 'live' ? countdownLabel(grant, nowMs) : ''
    };
  }
  if (st !== 'live') return null;

  return {
    tone: grant.readOnly ? 'accent' : 'negative',
    sticky: true,
    dismissible: false,
    title: grant.readOnly
      ? 'CrewDocket support can see your workspace'
      : 'CrewDocket support can change your records',
    lines: [
      `${plainScopes(grant.scopes)} · granted by you`,
      String(grant.reason || '')
    ].filter(Boolean),
    actions: [{ id: 'revoke', label: 'Revoke' }],
    countdown: countdownLabel(grant, nowMs)
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 4 · THE RECORD, AS THE TENANT READS IT
// ═══════════════════════════════════════════════════════════════════════════
//
// The history screen is the feature. `docs/control-plane.md` §4.5 makes the
// case; the operational point worth repeating here is that these are the SAME
// ROWS the platform sees. Not a summary of them. If the tenant's copy were a
// friendlier subset, they would eventually find the difference, and finding it
// is worse than never having offered the screen.
//
// The tone assignment is not decoration. In a list where every row is grey,
// the one row that matters — the emergency access, the write — is invisible.

const HISTORY_TONE = Object.freeze({
  requested: 'muted',
  granted: 'accent',
  declined: 'muted',
  expired: 'muted',
  withdrawn: 'muted',
  opened: 'accent',
  read: 'default',
  wrote: 'negative',
  // A refused attempt is rendered, not swallowed. It is the row that tells a
  // tenant the boundaries are real rather than described.
  denied: 'negative',
  revoked: 'accent',
  closed: 'muted',
  breakglass: 'negative',
  acknowledged: 'muted',
  exported: 'default'
});

/**
 * Shape raw history documents for rendering. Sorted newest first, because the
 * question a tenant opens this screen with is always "what just happened".
 */
export function historyRows(entries, nowMs = Date.now()) {
  const list = Array.isArray(entries) ? entries.slice() : [];
  list.sort((a, b) => (toMs(b?.at) || 0) - (toMs(a?.at) || 0));
  return list.map((e) => {
    const kind = String(e?.kind || 'read');
    const changes = Array.isArray(e?.detail?.changes) ? e.detail.changes : [];
    const counts = e?.detail?.counts && typeof e.detail.counts === 'object' ? e.detail.counts : null;
    return {
      id: e?.id || `${kind}-${e?.at || ''}`,
      kind,
      at: e?.at || '',
      ago: relativeAgo(toMs(e?.at), nowMs),
      actor: String(e?.actor || 'unknown'),
      summary: String(e?.summary || ''),
      tone: e?.breakGlass ? 'negative' : (HISTORY_TONE[kind] || 'default'),
      breakGlass: !!e?.breakGlass,
      patternFlag: !!e?.patternFlag,
      scopes: Array.isArray(e?.scopes) ? e.scopes : [],
      // The justification is shown in full and never truncated in the record.
      // A break-glass row whose reason is cut off with an ellipsis is a row
      // that cannot be argued with.
      justification: String(e?.detail?.justification || ''),
      changes,
      countLines: counts
        ? Object.keys(counts).sort().map((k) => `${counts[k]} ${k}`)
        : []
    };
  });
}

function relativeAgo(ms, nowMs) {
  if (!Number.isFinite(ms)) return '';
  const s = Math.max(0, Math.round((nowMs - ms) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return d < 30 ? `${d}d ago` : `${Math.floor(d / 30)}mo ago`;
}

/**
 * A one-line read of the whole history, for the settings row that leads into
 * it. Silence must never render as "all clear" — a tenant who has never been
 * accessed and a tenant whose history failed to load must not look the same.
 */
export function historySummary(entries, nowMs = Date.now()) {
  if (!Array.isArray(entries)) {
    return { tone: 'muted', text: 'Support history has not loaded yet.' };
  }
  if (!entries.length) {
    return { tone: 'muted', text: 'Nobody at CrewDocket has ever asked to look at this workspace.' };
  }
  const bg = entries.filter((e) => e?.breakGlass && e?.kind === 'breakglass');
  const reads = entries.filter((e) => e?.kind === 'read' || e?.kind === 'opened');
  const last = entries.reduce((a, b) => ((toMs(b?.at) || 0) > (toMs(a?.at) || 0) ? b : a));
  if (bg.length) {
    return {
      tone: 'negative',
      text: `${bg.length} emergency access${bg.length === 1 ? '' : 'es'} on record · ` +
            `last activity ${relativeAgo(toMs(last?.at), nowMs)}`
    };
  }
  return {
    tone: 'default',
    text: `${reads.length} support session${reads.length === 1 ? '' : 's'} on record · ` +
          `last activity ${relativeAgo(toMs(last?.at), nowMs)}`
  };
}

/**
 * The history, exportable. §4.5 says exportable and means it: a record the
 * tenant can only read inside our app is a record they lose the day they
 * leave, which is exactly the day it might matter to them.
 */
export function historyCsv(entries) {
  const rows = historyRows(entries, Date.now());
  const out = [csvRow(['at', 'what', 'who', 'scopes', 'emergency', 'summary', 'justification', 'changes'])];
  for (const r of rows) {
    out.push(csvRow([
      r.at, r.kind, r.actor, r.scopes.join(' '), r.breakGlass ? 'yes' : '',
      r.summary, r.justification,
      r.changes.map((c) => `${c.field}: ${c.from} → ${c.to}`).join('; ')
    ]));
  }
  return out.join('\r\n') + '\r\n';
}

// ═══════════════════════════════════════════════════════════════════════════
// 5 · THE EXPORT — "your data is yours, one click, no contract"
// ═══════════════════════════════════════════════════════════════════════════
//
// That sentence is a competitive weapon and it only works if it is true on the
// worst day. ServiceTitan customers report needing counsel to get their own
// records out, and early-termination fees documented in the tens of thousands.
// The whole advantage evaporates if our export has one plan check in it.
//
// So this path is designed to be UNBLOCKABLE BY CONSTRUCTION, not by policy:
//
//   · it runs in the browser, over data the app has already loaded;
//   · it calls no endpoint, so there is no endpoint to gate;
//   · it takes no billing, plan, tenant or account argument — the functions
//     below cannot consult account state because they are never handed it;
//   · `exportBlockedReason()` exists and returns null, always, so that the
//     day somebody wants to add a condition there is a named function to
//     argue about in review instead of an `if` slipped into a click handler.
//
// The full archive (photo files, invoice PDFs) is the server's job and its
// signed URL goes to the owner's address on file, never to the platform
// console — an export archive is the highest-value PII object this system will
// ever produce, and one leaked link is every customer of the business.

export const EXPORT_IS_UNCONDITIONAL = true;

/**
 * Why the export might be unavailable. The answer is: it is never unavailable.
 *
 * Kept as a real function rather than deleted, because the alternative is that
 * a future condition gets added inline at a call site where nobody is looking.
 * Anything other than `return null` in this function body is a change to the
 * product's central promise and should be reviewed as one.
 */
export function exportBlockedReason() {
  return null;
}

/**
 * THE COLUMN SPEC — mirror of EXPORT_TABLES in functions/support.js, compared
 * column by column in the suite. The browser copy and the server archive have
 * to be the same book; two different column sets is a support ticket that
 * begins "the export I did last month had a field this one doesn't".
 */
export const EXPORT_TABLES = Object.freeze([
  Object.freeze({
    file: 'clients.csv', source: 'clients', label: 'Clients',
    columns: Object.freeze([
      Object.freeze(['id', 'id']),
      Object.freeze(['name', 'name']),
      Object.freeze(['phone', 'phone']),
      Object.freeze(['email', 'email']),
      Object.freeze(['address', 'address']),
      Object.freeze(['city', 'city']),
      Object.freeze(['postal', 'postal', 'postalCode']),
      Object.freeze(['type', 'type']),
      Object.freeze(['status', 'status', 'leadStatus']),
      Object.freeze(['tags', 'tags']),
      Object.freeze(['notes', 'notes']),
      Object.freeze(['smsOptOut', 'smsOptOut']),
      Object.freeze(['smsOptOutAt', 'smsOptOutAt']),
      Object.freeze(['smsOptInAt', 'smsOptInAt']),
      Object.freeze(['createdAt', 'createdAt']),
      Object.freeze(['createdBy', 'createdBy'])
    ])
  }),
  Object.freeze({
    file: 'jobs.csv', source: 'jobs', label: 'Jobs',
    columns: Object.freeze([
      Object.freeze(['id', 'id']),
      Object.freeze(['clientId', 'clientId']),
      Object.freeze(['clientName', 'clientName']),
      Object.freeze(['date', 'date']),
      Object.freeze(['time', 'time']),
      Object.freeze(['service', 'service']),
      Object.freeze(['address', 'address']),
      Object.freeze(['cleaner', 'cleaner', 'assignedTo']),
      Object.freeze(['status', 'status']),
      Object.freeze(['price', 'price', 'total']),
      Object.freeze(['notes', 'notes']),
      Object.freeze(['completedAt', 'completedAt']),
      Object.freeze(['paidAt', 'paidAt']),
      Object.freeze(['payMethod', 'payMethod']),
      Object.freeze(['invoiceId', 'invoiceId']),
      Object.freeze(['createdAt', 'createdAt'])
    ])
  }),
  Object.freeze({
    file: 'invoices.csv', source: 'invoices', label: 'Invoices (one row per line item)',
    flatten: 'items',
    columns: Object.freeze([
      Object.freeze(['id', 'id']),
      Object.freeze(['number', 'num', 'number']),
      Object.freeze(['clientId', 'clientId']),
      Object.freeze(['clientName', 'billToName', 'clientName']),
      Object.freeze(['issuedAt', 'issuedAt', 'createdAt', 'date']),
      Object.freeze(['dueAt', 'dueAt', 'dueDate']),
      Object.freeze(['status', 'status']),
      Object.freeze(['subtotal', 'total']),
      Object.freeze(['hst', 'hst']),
      Object.freeze(['grand', 'grand']),
      Object.freeze(['paidAt', 'paidAt']),
      Object.freeze(['payMethod', 'payMethod'])
    ]),
    lineColumns: Object.freeze([
      Object.freeze(['lineNo', '__index']),
      Object.freeze(['lineDescription', 'description', 'desc']),
      Object.freeze(['lineQty', 'qty', 'quantity']),
      Object.freeze(['lineRate', 'rate', 'price']),
      Object.freeze(['lineAmount', 'amount'])
    ])
  }),
  Object.freeze({
    file: 'quotes.csv', source: 'quotes', label: 'Quotes',
    columns: Object.freeze([
      Object.freeze(['id', 'id']),
      Object.freeze(['number', 'num', 'number']),
      Object.freeze(['clientId', 'clientId']),
      Object.freeze(['clientName', 'clientName']),
      Object.freeze(['createdAt', 'createdAt', 'date']),
      Object.freeze(['status', 'status']),
      Object.freeze(['total', 'total']),
      Object.freeze(['deposit', 'deposit', 'depositAmount']),
      Object.freeze(['acceptedAt', 'acceptedAt']),
      Object.freeze(['expiresAt', 'expiresAt'])
    ])
  }),
  Object.freeze({
    file: 'leads.csv', source: 'leads', label: 'Leads',
    columns: Object.freeze([
      Object.freeze(['id', 'id']),
      Object.freeze(['name', 'name']),
      Object.freeze(['phone', 'phone']),
      Object.freeze(['email', 'email']),
      Object.freeze(['source', 'source']),
      Object.freeze(['message', 'message', 'notes']),
      Object.freeze(['receivedAt', 'receivedAt', 'createdAt']),
      Object.freeze(['status', 'status'])
    ])
  }),
  Object.freeze({
    file: 'payments.csv', source: 'payments', label: 'Payments',
    columns: Object.freeze([
      Object.freeze(['id', 'id']),
      Object.freeze(['invoiceId', 'invoiceId']),
      Object.freeze(['clientId', 'clientId']),
      Object.freeze(['amount', 'amount']),
      Object.freeze(['method', 'method', 'payMethod']),
      Object.freeze(['receivedAt', 'receivedAt', 'date']),
      Object.freeze(['collectedBy', 'collectedBy', 'cashCollector']),
      Object.freeze(['reference', 'reference', 'ref'])
    ])
  }),
  Object.freeze({
    file: 'messages.csv', source: 'messages', label: 'Message archive (consent evidence)',
    columns: Object.freeze([
      Object.freeze(['threadId', 'threadId']),
      Object.freeze(['phone', 'phone']),
      Object.freeze(['clientId', 'clientId']),
      Object.freeze(['direction', 'direction']),
      Object.freeze(['at', 'at', 'createdAt']),
      Object.freeze(['status', 'status']),
      Object.freeze(['body', 'body', 'text'])
    ])
  }),
  Object.freeze({
    file: 'photos-manifest.csv', source: 'photos', label: 'Photo manifest',
    columns: Object.freeze([
      Object.freeze(['path', 'path']),
      Object.freeze(['scope', 'scope']),
      Object.freeze(['ownerId', 'ownerId']),
      Object.freeze(['ownerLabel', 'ownerLabel']),
      Object.freeze(['photoId', 'photoId']),
      Object.freeze(['uploadedAt', 'uploadedAt', 'timeCreated']),
      Object.freeze(['bytes', 'bytes', 'size']),
      Object.freeze(['contentType', 'contentType'])
    ])
  })
]);

function pluck(row, chain) {
  for (let i = 1; i < chain.length; i++) {
    const v = row ? row[chain[i]] : undefined;
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return '';
}

function csvCell(v) {
  if (v === null || v === undefined) return '';
  const s = Array.isArray(v) ? v.join('; ')
    : typeof v === 'object' ? JSON.stringify(v)
      : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function csvRow(cells) { return cells.map(csvCell).join(','); }

export function tableCsv(spec, rows) {
  const list = Array.isArray(rows) ? rows : [];
  const headers = spec.columns.map((c) => c[0]);
  const lineHeaders = spec.lineColumns ? spec.lineColumns.map((c) => c[0]) : [];
  const out = [csvRow([...headers, ...lineHeaders])];

  for (const row of list) {
    const base = spec.columns.map((c) => pluck(row, c));
    if (!spec.flatten) { out.push(csvRow(base)); continue; }
    const lines = Array.isArray(row?.[spec.flatten]) ? row[spec.flatten] : [];
    if (!lines.length) { out.push(csvRow([...base, ...lineHeaders.map(() => '')])); continue; }
    lines.forEach((li, i) => {
      const withIndex = { ...li, __index: i + 1 };
      out.push(csvRow([...base, ...spec.lineColumns.map((c) => pluck(withIndex, c))]));
    });
  }
  return out.join('\r\n') + '\r\n';
}

/**
 * Build the whole book from what the app already has.
 *
 * @param {object} src { raw, quotes, messages, photos, business, now }
 *   `raw` is `store.raw` — the fat doc verbatim. Passing the raw document
 *   rather than the normalised store arrays is deliberate: the export must
 *   carry the fields the app itself does not read, because "everything" is the
 *   promise, and the fields nobody reads are exactly the ones a migration into
 *   the next system will want.
 */
export function buildBookExport(src = {}) {
  const raw = src.raw && typeof src.raw === 'object' ? src.raw : {};
  const nowIso = new Date(Number(src.now) || Date.now()).toISOString();
  const business = String(src.business || 'This business');

  // The lead alias. `formspreeLeads` on disk, `leads` in some readers — the
  // 2026-05-15 incident's exact confusion, and an export that reads one name
  // ships a book with the leads silently missing. Take the longer, as the
  // store and the wipe guard both do.
  const ownLeads = Array.isArray(raw.formspreeLeads) ? raw.formspreeLeads : [];
  const aliasLeads = Array.isArray(raw.leads) ? raw.leads : [];
  const leads = ownLeads.length >= aliasLeads.length ? ownLeads : aliasLeads;

  const sources = {
    clients: Array.isArray(raw.clients) ? raw.clients : [],
    jobs: Array.isArray(raw.jobs) ? raw.jobs : [],
    invoices: Array.isArray(raw.invoices) ? raw.invoices : [],
    quotes: Array.isArray(src.quotes) ? src.quotes : (Array.isArray(raw.quotes) ? raw.quotes : []),
    leads,
    payments: Array.isArray(raw.payments) ? raw.payments : [],
    messages: Array.isArray(src.messages) ? src.messages : [],
    photos: Array.isArray(src.photos) ? src.photos : []
  };

  const files = [];
  const counts = {};
  for (const spec of EXPORT_TABLES) {
    const rows = sources[spec.source] || [];
    counts[spec.source] = rows.length;
    files.push({ name: spec.file, type: 'text/csv', text: tableCsv(spec, rows) });
  }

  const book = {
    ...raw,
    quotes: sources.quotes,
    messages: sources.messages,
    photos: sources.photos,
    _export: {
      v: SUPPORT_SCHEMA_VERSION,
      generatedAt: nowIso,
      business,
      counts,
      source: 'browser',
      note: 'Full-fidelity copy, taken in the browser from the live document. ' +
            'The CSV files beside this are a convenience view.'
    }
  };
  files.push({ name: 'book.json', type: 'application/json', text: JSON.stringify(book, null, 2) });

  return {
    files,
    counts,
    manifest: {
      v: SUPPORT_SCHEMA_VERSION,
      generatedAt: nowIso,
      business,
      counts,
      photoObjects: sources.photos.length,
      files: files.map((f) => ({ name: f.name, chars: f.text.length }))
    }
  };
}

/** `cwc-export-2026-08-02-clients.csv` — sortable, unambiguous, filesystem-safe. */
export function exportFilename(business, name, nowMs = Date.now()) {
  const slug = String(business || 'book').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'book';
  const d = new Date(nowMs);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `${slug}-export-${day}-${name}`;
}

const BOM = String.fromCharCode(0xFEFF);

/**
 * Hand one file to the browser. BOM on CSV only — same reason
 * `crewStatement.js` does it, and the same reason `buildBookExport` does NOT
 * bake it into the text: Excel needs it, every other reader is confused by it,
 * and a JSON file with a BOM fails `JSON.parse` in most parsers, which would
 * make the full-fidelity copy the one file nobody can open.
 */
export function downloadFile(filename, text, type = 'text/plain') {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false;
  try {
    const isCsv = type.startsWith('text/csv');
    const blob = new Blob([(isCsv ? BOM : '') + String(text ?? '')], { type: type + ';charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 2000);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * The one click. Downloads every file in the bundle.
 *
 * Sequential with a small gap because Safari and Firefox both drop rapid
 * consecutive programmatic downloads on the floor, silently — and a book that
 * arrives with four of its nine files is worse than one that fails loudly.
 * Returns the list of what actually reached the disk.
 */
export async function downloadBook(src = {}) {
  const bundle = buildBookExport(src);
  const business = String(src.business || 'book');
  const done = [];
  for (const f of bundle.files) {
    const ok = downloadFile(exportFilename(business, f.name, Number(src.now) || Date.now()), f.text, f.type);
    if (ok) done.push(f.name);
    await new Promise((r) => setTimeout(r, 250));
  }
  return { requested: bundle.files.map((f) => f.name), delivered: done, counts: bundle.counts };
}

// ═══════════════════════════════════════════════════════════════════════════
// 6 · TRANSPORT
// ═══════════════════════════════════════════════════════════════════════════
//
// Deliberately thin and injected rather than importing `firestore.js`. Keeping
// firebase out of this module is what lets the export and the covenant
// assertions run in plain node — see the header. The component configures this
// once at mount.
//
// ── THE SERVER EXISTS NOW (2026-08-03). WHAT IS LEFT IS ONE COMPONENT. ────
// This module was written against a server that had no address:
// `functions/support.js` was 1,910 lines behind a `makeSupportDesk()` factory
// that nothing called, so `post()` below had nowhere to go and the whole
// consent contract was a promise with no surface.
//
// `functions/index.js` now exports `support` and routes these exact five
// action names to the desk. The contract, verbatim, so a component author does
// not have to read the server:
//
//   ENDPOINT   `fnUrl('support')` — i.e. .../cloudfunctions.net/support. Take
//              it from `lib/env.js` and nowhere else; that is the one file
//              that knows the project and the region.
//   METHOD     POST, JSON. The action rides in BOTH the path (`/support/grant`)
//              and the body (`{action:'grant'}`), and the server resolves them
//              to one name — path first, body as the fallback.
//
//              ⚠ THIS PARAGRAPH USED TO BE WRONG, and the history is worth
//              keeping because the shape of the mistake recurs. It claimed the
//              body form "is accepted, which is the form post() below already
//              sends", and that the path form "resolves to the same thing".
//              On 2026-08-03 neither was true: the router read the path ONLY —
//
//                  const action = String(req.path || "")
//                    .split("/").filter(Boolean).pop() || "";
//
//              — so a bare `/support` URL gave `req.path === "/"`, an empty
//              action, and a 404 on every call the owner could make. A
//              function that is definitely deployed, refusing everything,
//              naming no route.
//
//              BOTH SIDES WERE THEN FIXED, INDEPENDENTLY AND ON THE SAME DAY:
//              `functions/index.js` now resolves `fromPath` else `fromBody`,
//              and `post()` below now appends the path segment. Belt and
//              braces, and deliberately left that way — the path form is what
//              a proxy or a hosting rewrite can mangle, the body form is what
//              survives it, and sending both costs one JSON field. Do not
//              "simplify" either side away; each one was, for a while, the
//              only one the other end was reading.
//   AUTH       `Authorization: Bearer <Firebase ID token>` — exactly what
//              `getIdToken` must return. The server verifies it with
//              `admin.auth().verifyIdToken()` and reads the ROLE OFF THE
//              VERIFIED TOKEN, never off the body. So the `role` these five
//              helpers send is advisory: it lets this module refuse to render
//              a button that would be refused, and it cannot grant anything.
//              `grant` requires role === 'owner', checked twice.
//   ACTIONS    grant · decline · revoke · export · acknowledge
//
//              These five strings are ROUTE NAMES, not display text, and they
//              are the reason `SUPPORT_ACTIONS` below exists rather than five
//              inline literals. The fifth was briefly `ack-break-glass` on the
//              server and `acknowledge` on the client — not synonyms to a
//              `Set.has()`, so the tenant's only way to formally register that
//              they saw an emergency access, the one action here written for
//              the worst day, was a 404 by spelling.
//              `v2/scripts/support-transport.test.mjs` now PARSES the two Sets
//              out of `functions/index.js` and compares them to
//              `SUPPORT_ACTIONS`, so a rename on either side turns a suite red
//              instead of turning a button into a 404.
//
//              (the platform's six — request, withdraw, token, authorize,
//              break-glass, sweep — are on the SAME endpoint behind a
//              different verifier: a Google-signed OIDC identity token whose
//              email matches SUPPORT_PLATFORM_SA. A Firebase ID token cannot
//              satisfy it, so nothing this module sends can reach them.)
//   ERRORS     `{ok:false, error, promise?}`. The `error` text is written FOR
//              THE OWNER and is safe to render verbatim — it names durations,
//              scopes and promises, never a record. `post()` already does.
//
// WHAT IS STILL MISSING, PRECISELY: there is no component. This module is
// logic, and `v2/src/routes/Settings.svelte` — which is where it belongs,
// beside `<BackupPanel />`, the same category of thing — is owned elsewhere.
// The remaining work is a `SupportAccessPanel.svelte` that calls
// `configureSupportTransport()` once on mount and reads `consentCopy`,
// `grantState` and `historyRows` from here, plus one line in Settings to
// mount it. Nothing else in the app may import this module: its zero-import
// property is what keeps `v2/scripts/support.test.mjs` able to compare its
// vocabulary to `functions/support.js` value by value in plain node, and that
// comparison is the only thing standing between what the tenant is SHOWN and
// what the token can DO.

/**
 * THE TENANT'S FIVE VERBS, spelled exactly as `functions/index.js` routes
 * them. Route names, not display strings: they go in the URL path and in the
 * body, and the server compares them with `Set.has()`.
 *
 * The KEYS are this module's own vocabulary and the VALUES are the wire
 * format. They differ for one entry on purpose — `acknowledgeBreakGlass` is
 * what a component author looking for the break-glass flow will type;
 * `acknowledge` is what the router serves. Collapsing the two would mean
 * either an obscure export name or a wire literal at the call site, and the
 * wire literal is the one that produced the 404.
 *
 * The platform's six — request, withdraw, token, authorize, break-glass,
 * sweep — are deliberately absent. This module runs in the BUSINESS OWNER's
 * browser; it has no reason to name a route it must never be able to call,
 * and listing them would make a copy-paste into a platform console look
 * sanctioned.
 */
export const SUPPORT_ACTIONS = Object.freeze({
  grant: 'grant',
  decline: 'decline',
  revoke: 'revoke',
  export: 'export',
  acknowledgeBreakGlass: 'acknowledge'
});

let _endpoint = '';
let _getIdToken = null;

/**
 * @param {object} opts
 *   endpoint    the support function's BASE url — `fnUrl('support')` from
 *               `lib/env.js`. No action segment, no trailing slash.
 *   getIdToken  () => Promise<string>, the verified Firebase ID token.
 */
export function configureSupportTransport({ endpoint, getIdToken }) {
  // Normalise rather than depend on luck: a configured trailing slash would
  // build `…/support//grant`, whose last non-empty segment is still `grant`
  // only because the router filters empties. Do not rest on that.
  _endpoint = String(endpoint || '').replace(/\/+$/, '');
  _getIdToken = typeof getIdToken === 'function' ? getIdToken : null;
}

async function post(action, payload) {
  if (!_endpoint) throw new Error('Support transport is not configured.');
  const verb = String(action || '').replace(/^\/+/, '');
  // Refuse locally rather than send. An unrouted verb comes back as a 404
  // whose body says "Not found." and names nothing — correct of the server,
  // and useless to whoever is debugging it at 7am on a Tuesday.
  if (!Object.values(SUPPORT_ACTIONS).includes(verb)) {
    throw new Error(`Unknown support action "${verb}".`);
  }
  const token = _getIdToken ? await _getIdToken() : '';
  const res = await fetch(`${_endpoint}/${verb}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {})
    },
    body: JSON.stringify({ action: verb, ...payload })
  });
  let body = null;
  try { body = await res.json(); } catch (_) { body = null; }
  if (!res.ok || !body?.ok) {
    // THE DESK'S OWN SENTENCE IS SAFE TO SHOW; NOTHING ELSE IS. `error` on a
    // refusal body is written for the owner and names durations, scopes and
    // promises -- never a record, never a stack. A caller may render it
    // verbatim, and it is tagged so the caller can tell it apart from the
    // sentences below (an unconfigured transport, an unknown verb) and from a
    // fetch failure, which never reaches this line at all and whose message is
    // the browser's, not ours.
    const err = new Error(body?.error || `Support request failed (${res.status}).`);
    if (body?.error) err.ownerSentence = String(body.error);
    err.status = res.status;
    throw err;
  }
  return body;
}

/**
 * The owner's four verbs. Each one names the role it is called with, because
 * the server refuses anything that is not `owner` and the client should not
 * present a button that is going to be refused — an app that offers an action
 * it cannot perform teaches people to distrust every other button on the page.
 */
export const grantAccess = ({ requestId, minutes, scopes, role }) =>
  post(SUPPORT_ACTIONS.grant, { requestId, minutes, scopes, role });

export const declineRequest = ({ requestId, note, role }) =>
  post(SUPPORT_ACTIONS.decline, { requestId, note, role });

export const revokeAccess = ({ grantId, role }) =>
  post(SUPPORT_ACTIONS.revoke, { grantId, role, via: 'app' });

export const acknowledgeBreakGlass = ({ grantId, role }) =>
  post(SUPPORT_ACTIONS.acknowledgeBreakGlass, { grantId, role });

/** Ask for the full archive. The link goes to the owner's address, not here. */
export const requestFullArchive = () => post(SUPPORT_ACTIONS.export, {});

export function canAnswerRequests(role) {
  return String(role || '').toLowerCase() === 'owner';
}

/**
 * What a crew member sees on this screen. They are not shown nothing — that
 * would be a surface where support access is invisible to everyone but one
 * person, and the crew are the ones who will notice a stranger in the data
 * first. They see the state and the history; they cannot answer.
 */
export function crewNotice(role) {
  return canAnswerRequests(role)
    ? ''
    : 'Only the owner can grant or revoke CrewDocket support access. You can ' +
      'see everything that has happened here.';
}

// ═══════════════════════════════════════════════════════════════════════════
// 7 · THE LIVE STATE
// ═══════════════════════════════════════════════════════════════════════════
//
// A class rather than a module-level `$state` object, for one non-obvious
// reason: a top-level rune makes this file unimportable outside the Svelte
// compiler, which would put the export builders and the covenant copy out of
// reach of a plain-node test. The runes live in field initialisers, which do
// not evaluate until something calls `new`.
//
// One instance, created by the component and held in context.

export class SupportAccessState {
  /** @type {any[]} */ requests = $state([]);
  /** @type {any[]} */ grants = $state([]);
  /** @type {any[]} */ history = $state([]);
  loading = $state(true);
  error = $state('');
  /** ticks the countdown; the component owns the interval */
  now = $state(Date.now());

  get pending() {
    return this.requests.filter((r) => requestState(r, this.now) === 'pending');
  }

  get liveGrant() {
    return this.grants.find((g) => grantIsLive(g, this.now)) || null;
  }

  /** A break-glass the owner has not ticked yet outranks everything. */
  get unacknowledgedBreakGlass() {
    return this.grants.find((g) => g?.breakGlass && !g?.acknowledgedAt) || null;
  }

  get banner() {
    return bannerFor(this.unacknowledgedBreakGlass || this.liveGrant, this.now);
  }

  get rows() {
    return historyRows(this.history, this.now);
  }

  get summary() {
    return historySummary(this.loading ? null : this.history, this.now);
  }
}

export function createSupportAccessState() {
  return new SupportAccessState();
}
