// CWC Pro v2 — forms.js
// THE validation + normalisation layer for every path that puts typed text
// into the business's data. Pure functions, zero imports, no DOM, no globals —
// so it runs identically in a Svelte component, in a Cloud Function, and in a
// bare `node` test.
//
// WHY THIS FILE EXISTS
// --------------------
// A form is the only place where a human's fingers become a permanent record.
// Before this module, each entry point carried its own idea of what a phone
// number was: QuickAdds stored whatever was typed, InlineEdit ran a private
// live mask, comms.normalizePhone produced E.164 for threading, and format.js
// had a third copy for tel: hrefs. So "705 555 1234" and "(705) 555-1234"
// could be the same customer stored twice, and the SMS thread attached to
// whichever spelling happened to be written last.
//
// ONE RULE EACH. Every function below is the only implementation of its rule.
// If a rule needs to change, it changes here and every caller inherits it.
//
// THE RETURN CONTRACT — every parser hands back the same shape:
//
//   { ok, value, error, warning?, suggestion?, ...extras }
//
//   ok        false only when the input is present AND unusable. An EMPTY
//             input is always ok (with `empty: true`) — "is this field
//             required?" is a decision for the form, not for the parser, and
//             baking it in here is how you get a validator that screams at a
//             field the user has not reached yet.
//   value     the NORMALISED value, ready to store. On failure it is the
//             best-effort cleanup so a caller can still round-trip the text.
//   error     a sentence a human can act on. Never the word "invalid".
//   warning   accepted, but worth a second look (an amount with an extra
//             zero). Never blocks.
//   suggestion something we think they meant. NEVER auto-applied — silently
//             "fixing" an email address is how an invoice goes to a stranger.
//
// ERROR COPY VOICE: say what is wrong and what to do. "Add the area code" not
// "Invalid phone number". Sentence case, no exclamation marks, no blame.

// ─────────────────────────────────────────────────────────────────────────
// Shared primitives
// ─────────────────────────────────────────────────────────────────────────

/** Every digit in the input, nothing else. The single spelling of this. */
export function digitsOf(raw) {
  return String(raw ?? '').replace(/\D/g, '');
}

/** Trim + collapse runs of whitespace (including the non-breaking space that
 *  rides along on anything pasted out of Word, a PDF or Gmail). */
export function squish(raw) {
  return String(raw ?? '').replace(/[\s\u00a0]+/g, ' ').trim();
}

/** Accent-stripped, punctuation-free, lowercase — for COMPARISON only, never
 *  for storage. "Jean-Luc Bérubé" and "jean luc berube" collapse to the same
 *  key, which is what makes duplicate detection catch the near-misses. */
export function foldKey(raw) {
  return String(raw ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

const ok  = (value, extra = {}) => ({ ok: true,  value, error: '', ...extra });
const bad = (value, error, extra = {}) => ({ ok: false, value, error, ...extra });

/**
 * "This field must be filled in." Kept OUT of the parsers on purpose (see the
 * return contract above) so a form can compose it where it belongs:
 *
 *   const r = parsePhone(nc.phone);
 *   const e = required(r, 'A phone number') || r.error;
 *
 * @returns {string} the error sentence, or '' when the value is present.
 */
export function required(result, what = 'This') {
  if (result && result.empty) return `${what} is needed before this can be saved.`;
  return '';
}

// ─────────────────────────────────────────────────────────────────────────
// PHONE
// ─────────────────────────────────────────────────────────────────────────
// Canonical storage form is E.164 (+17055551234) — the same string
// comms.normalizePhone produces, because that is the thread key. If these two
// ever disagree, a customer's texts detach from their client card, so the
// rules below deliberately mirror it for the 10-digit and leading-1 cases and
// only ADD classification (is this actually dialable?) on top.
//
// What people actually type, all of which must work:
//   7055551234 · 705-555-1234 · (705) 555-1234 · 705.555.1234 · 705 555 1234
//   +1 705 555 1234 · 1-705-555-1234 · 705-555-1234 x22 · +44 20 7946 0958

// A North American area code or exchange may not begin with 0 or 1 — that is
// a hard fact of the numbering plan, which makes it a free typo catch: a
// transposed "075" can never be a real area code.
const NANP_OK = /^[2-9]\d{2}[2-9]\d{6}$/;

// Extension, in the spellings that show up on business cards. An explicit
// marker is REQUIRED (x, #, ext, extension, poste) so trailing digits can
// never be mistaken for one — and no \b between the marker and the digits,
// because "x22" has no word boundary inside it and the old \b silently
// rejected the single most common spelling.
const EXT_RE = /[\s,;/]*(?:x|#|ext\.?|extn\.?|extension|poste)\s*:?\s*(\d{1,6})\s*$/i;

/**
 * Parse anything phone-shaped into a storable E.164 number.
 *
 * @param {string} raw
 * @returns {{ok:boolean, value:string, error:string, empty?:boolean,
 *            e164:string, ext:string, pretty:string, intl?:boolean}}
 *   value === e164 — the canonical string to STORE.
 *   pretty         — "(705) 555-1234", the string to SHOW.
 *   ext            — the extension digits, kept separate so they never
 *                    corrupt the dialable number.
 */
export function parsePhone(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return ok('', { empty: true, e164: '', ext: '', pretty: '' });

  const extM = s.match(EXT_RE);
  const ext  = extM ? extM[1] : '';
  const body = extM ? s.slice(0, extM.index) : s;

  // Letters that are not an extension marker mean this is not a phone number
  // at all — most often an email tabbed into the wrong field.
  if (/[a-z]/i.test(body.replace(/^\s*(?:tel|phone|cell|mobile)\s*:?/i, ''))) {
    if (body.includes('@')) {
      return bad('', 'That looks like an email address — the phone field is the one above.', { e164: '', ext: '', pretty: '' });
    }
    return bad('', 'Letters in a phone number — remove them, or put an extension after “x”.', { e164: '', ext: '', pretty: '' });
  }

  const hadPlus = /^\s*(?:\+|011)/.test(body);
  let d = digitsOf(body);
  if (!d) return bad('', 'No digits in there yet.', { e164: '', ext: '', pretty: '' });

  // "011" is the North American exit code — the caller means international.
  if (/^\s*011/.test(body)) d = d.replace(/^011/, '');
  // 1-705-555-1234 and +1 705 555 1234 both mean the same ten digits.
  if (d.length === 11 && d[0] === '1') d = d.slice(1);

  if (d.length === 10) {
    if (!NANP_OK.test(d)) {
      const why = /^[01]/.test(d)
        ? 'Area codes never start with 0 or 1 — check the first three digits.'
        : 'The three digits after the area code can’t start with 0 or 1 — check for a transposition.';
      return bad('+1' + d, why, { e164: '', ext, pretty: prettyPhone(d) });
    }
    const e164 = '+1' + d;
    return ok(e164, { e164, ext, pretty: prettyPhone(d) });
  }

  // Anything the user explicitly marked international — a leading + or the
  // 011 exit code — is passed through rather than rejected. Sam does quote
  // the occasional out-of-country property manager, and a validator that
  // refuses a real number is worse than one that stores it verbatim.
  if (hadPlus) {
    if (d.length >= 8 && d.length <= 15) {
      const e164 = '+' + d;
      return ok(e164, { e164, ext, pretty: e164, intl: true });
    }
    return bad('+' + d, `That’s ${d.length} digits — an international number is 8 to 15.`, { e164: '', ext, pretty: '' });
  }
  // UNMARKED digit overflow is a typo, not a foreign number: "705-555-1234 22"
  // would otherwise store as +705555123422 and no SMS thread could ever match
  // it. Refusing with directions costs a + keystroke in the rare real case.
  if (d.length > 10) {
    return bad(d, `That’s ${d.length} digits — a number here is 10. For international, start with +.`, { e164: '', ext, pretty: '' });
  }

  // Short. Say exactly how short, because "invalid" makes people retype the
  // whole thing looking for a mistake that is really just a missing chunk.
  if (d.length === 7) {
    return bad(d, 'That’s the last 7 digits — add the area code (705 or 249 locally).', { e164: '', ext, pretty: '' });
  }
  return bad(d, `That’s ${d.length} digit${d.length === 1 ? '' : 's'} — a phone number needs 10, area code included.`, { e164: '', ext, pretty: '' });
}

/** "(705) 555-1234" from any phone-ish input. Display only. */
export function prettyPhone(raw) {
  let d = digitsOf(raw);
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  if (d.length !== 10) return String(raw ?? '');
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

/**
 * The live mask, applied on every keystroke. Formats only as far as the digits
 * typed so far justify — the closing paren does not appear until there is
 * something to close — and NEVER discards a digit the user typed, which is
 * what makes it safe to run on `input` without stealing the caret's meaning.
 *
 * Stops at 10 digits for NANP; a leading 1 or a leading + drops the number
 * into a passthrough so an international entry is not mangled mid-type.
 */
export function phoneAsYouType(raw) {
  const s = String(raw ?? '');
  if (s.trim().startsWith('+')) return '+' + digitsOf(s).slice(0, 15);
  const d = digitsOf(s).slice(0, 11);
  if (!d) return '';
  if (d.length === 11 && d[0] === '1') {
    return `1 (${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  }
  if (d.length <= 3) return d;
  if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6, 10)}`;
}

/**
 * The COMPARISON key for a phone number — ten digits for anything North
 * American, the full string for anything else, '' when there is no usable
 * number yet.
 *
 * This is what duplicate detection must compare. The alternative that used to
 * be in QuickAdds — `storedDigits.includes(typedDigits)` with a 7-digit
 * threshold — matches a partially-typed number against the MIDDLE of an
 * unrelated one, so half-entering a number could announce "Bob Smith already
 * exists" about a stranger. When the next tap is "Use them", that mis-hit
 * books a job onto the wrong client.
 */
export function phoneKey(raw) {
  const p = parsePhone(raw);
  if (!p.ok || !p.e164) return '';
  return p.e164.startsWith('+1') ? p.e164.slice(2) : p.e164;
}

/** True when two inputs are the same telephone, in any spelling. */
export function samePhone(a, b) {
  const ka = phoneKey(a);
  return !!ka && ka === phoneKey(b);
}

// ─────────────────────────────────────────────────────────────────────────
// EMAIL
// ─────────────────────────────────────────────────────────────────────────
// Stored lowercase and bare. Two normalisations earn their keep because of
// how addresses actually arrive: pasted out of a mail client as
// `Sam Cullen <sam@x.ca>`, and pasted with the trailing punctuation of the
// sentence they were sitting in.

// Deliberately NOT the RFC 5322 grammar. That regex admits addresses no mail
// server will accept and rejects nothing a person actually mistypes. These are
// the checks that catch real errors.
const EMAIL_LOCAL  = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const EMAIL_LABEL  = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

// The typos that account for nearly all of them. A suggestion, never a rewrite.
const DOMAIN_TYPOS = {
  'gmail.con': 'gmail.com', 'gmail.co': 'gmail.com', 'gmail.cm': 'gmail.com',
  'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gamil.com': 'gmail.com',
  'gnail.com': 'gmail.com', 'gmail.comm': 'gmail.com', 'gmaill.com': 'gmail.com',
  'hotmial.com': 'hotmail.com', 'hotmai.com': 'hotmail.com', 'hotmal.com': 'hotmail.com',
  'homail.com': 'hotmail.com', 'hotmail.co': 'hotmail.com', 'hotmail.con': 'hotmail.com',
  'yaho.com': 'yahoo.com', 'yahooo.com': 'yahoo.com', 'yahoo.co': 'yahoo.com',
  'yahoo.con': 'yahoo.com', 'outlok.com': 'outlook.com', 'outloo.com': 'outlook.com',
  'iclould.com': 'icloud.com', 'icloud.co': 'icloud.com', 'icoud.com': 'icloud.com',
  'sympatico.com': 'sympatico.ca', 'rogers.com': 'rogers.ca', 'bell.ca': 'bell.net'
};
// Generic last-character slips on .com, applied to any domain.
const TLD_TYPOS = { con: 'com', cmo: 'com', xom: 'com', vom: 'com', comm: 'com', ocm: 'com', cim: 'com' };

/**
 * @returns {{ok:boolean, value:string, error:string, empty?:boolean,
 *            suggestion?:string, domain?:string}}
 */
export function parseEmail(raw) {
  const s0 = String(raw ?? '').trim();
  if (!s0) return ok('', { empty: true });

  // "Sam Cullen <sam@x.ca>" → sam@x.ca. Handled before anything else, because
  // the display-name half is full of characters that would fail every check
  // below and produce a baffling error about an address that is fine.
  const angle = s0.match(/<([^<>]+)>\s*$/);
  let s = (angle ? angle[1] : s0).trim();

  s = s.replace(/^mailto:/i, '')
       .replace(/^["'‘“<(\s]+/, '')
       .replace(/["'’”>)\s]+$/, '')
       .replace(/[.,;:!]+$/, '')     // trailing sentence punctuation from a paste
       .toLowerCase();

  if (!s) return bad('', 'Nothing left after the name — paste just the address.');

  if (/[\s\u00a0]/.test(s)) {
    return bad(s.replace(/[\s\u00a0]+/g, ''), 'There’s a space inside the address — remove it, or check that the whole thing got pasted.');
  }

  const at = s.split('@');
  if (at.length === 1) {
    return bad(s, 'Missing the @ — an address looks like name@example.com.');
  }
  if (at.length > 2) {
    return bad(s, 'More than one @ — looks like two addresses ran together.');
  }

  const [local, domain] = at;
  if (!local)  return bad(s, 'Nothing before the @ — the name part is missing.');
  if (!domain) return bad(s, 'Nothing after the @ — add the domain, like gmail.com.');
  if (local.length > 64) return bad(s, 'The part before the @ is too long to be real — check for a doubled paste.');
  if (!EMAIL_LOCAL.test(local)) {
    if (local.startsWith('.') || local.endsWith('.')) {
      return bad(s, 'A dot can’t sit right against the @ — check the spelling before it.');
    }
    if (local.includes('..')) return bad(s, 'Two dots in a row before the @ — one of them is a stray.');
    return bad(s, 'There’s a character before the @ that an address can’t contain.');
  }

  if (!domain.includes('.')) {
    return bad(s, `“${domain}” has no dot — did you mean ${domain}.com?`, { suggestion: `${local}@${domain}.com` });
  }
  const labels = domain.split('.');
  if (labels.some(l => !EMAIL_LABEL.test(l))) {
    if (domain.includes('..')) return bad(s, 'Two dots in a row in the domain — one of them is a stray.');
    if (domain.startsWith('.') || domain.endsWith('.')) return bad(s, 'The domain starts or ends with a dot — trim it.');
    return bad(s, 'There’s a character in the domain an address can’t contain.');
  }
  const tld = labels[labels.length - 1];
  if (tld.length < 2 || /\d/.test(tld)) {
    return bad(s, `“.${tld}” isn’t a domain ending — check the last few characters.`);
  }

  // Valid, but very likely mistyped. Accepted with a suggestion so the operator
  // decides — auto-correcting here would silently redirect a customer's mail.
  let suggestion = '';
  if (DOMAIN_TYPOS[domain]) {
    suggestion = `${local}@${DOMAIN_TYPOS[domain]}`;
  } else if (TLD_TYPOS[tld]) {
    suggestion = `${local}@${labels.slice(0, -1).join('.')}.${TLD_TYPOS[tld]}`;
  }

  return ok(s, suggestion ? { suggestion, domain } : { domain });
}

/**
 * The COMPARISON key for an email. Sub-addressing (`sam+cwc@`) is stripped
 * everywhere because it is standardised and always routes to the same
 * mailbox; dots are stripped for Google-hosted consumer mail only, where they
 * are also ignored. Anywhere else a dot is significant, so we leave it.
 */
export function emailKey(raw) {
  const r = parseEmail(raw);
  if (!r.ok || !r.value) return '';
  const [local, domain] = r.value.split('@');
  let l = local.split('+')[0];
  if (domain === 'gmail.com' || domain === 'googlemail.com') l = l.replace(/\./g, '');
  return l ? `${l}@${domain}` : '';
}

// ─────────────────────────────────────────────────────────────────────────
// MONEY
// ─────────────────────────────────────────────────────────────────────────
// Everything money-shaped a person types into a dollar field. The parse is
// done on the DIGIT STRING, not by Number()-ing and rounding: `12.345` through
// a float round trip lands on 12.34 because 12.345 × 100 is 1234.4999…, and a
// cent lost in a validator is a cent that disagrees with the invoice forever.

/**
 * @param {string|number} raw
 * @param {{allowNegative?:boolean, softMax?:number}} [opts]
 * @returns {{ok:boolean, value:number, error:string, empty?:boolean,
 *            cents?:number, warning?:string}}
 *   value — DOLLARS, rounded to the cent. This is what the app stores
 *           (format.js/money() and invoiceTotals() both work in dollars).
 *   cents — the same figure as an exact integer, for anyone summing.
 */
export function parseMoney(raw, { allowNegative = false, softMax = 250000 } = {}) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return bad(0, 'That isn’t a number.', { cents: 0 });
    const c = Math.round(raw * 100);
    return ok(c / 100, { cents: c });
  }
  const s0 = String(raw ?? '').trim();
  if (!s0) return ok(0, { empty: true, cents: 0 });

  let s = s0.replace(/[$\s\u00a0]/g, '').replace(/(?:cad|usd|dollars?|bucks?)$/i, '');

  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }      // accounting parens
  if (s.startsWith('-'))  { neg = true; s = s.slice(1); }
  else if (s.startsWith('+')) s = s.slice(1);

  if (!s) return bad(0, 'No amount there yet.', { cents: 0 });
  if (/[^\d.,]/.test(s)) {
    return bad(0, 'Only numbers here — “$”, commas and a decimal point are fine, letters aren’t.', { cents: 0 });
  }

  // Separator resolution. The LAST separator wins as the decimal point when
  // both kinds are present ("1.200,50" and "1,200.50" are both unambiguous
  // that way); a lone comma is thousands when the groups are exactly three
  // digits and a decimal comma otherwise, which is what makes "1,200" and
  // "1200,50" both land where the person meant.
  let intPart = s, fracPart = '';
  const lastDot = s.lastIndexOf('.');
  const lastCom = s.lastIndexOf(',');
  if (lastDot >= 0 && lastCom >= 0) {
    const dec = Math.max(lastDot, lastCom);
    intPart  = s.slice(0, dec).replace(/[.,]/g, '');
    fracPart = s.slice(dec + 1);
  } else if (lastCom >= 0) {
    if (/^\d{1,3}(,\d{3})+$/.test(s)) { intPart = s.replace(/,/g, ''); fracPart = ''; }
    else if (/^\d+,\d{1,2}$/.test(s)) { intPart = s.slice(0, lastCom); fracPart = s.slice(lastCom + 1); }
    else return bad(0, 'The commas don’t line up — write it as 1200 or 1,200.00.', { cents: 0 });
  } else if (lastDot >= 0) {
    // Multiple dots can only be grouping, and only if every group is 3 wide.
    if (s.indexOf('.') !== lastDot) {
      if (/^\d{1,3}(\.\d{3})+$/.test(s)) { intPart = s.replace(/\./g, ''); fracPart = ''; }
      else return bad(0, 'More than one decimal point — check for a stray key.', { cents: 0 });
    } else {
      intPart = s.slice(0, lastDot);
      fracPart = s.slice(lastDot + 1);
    }
  }

  if (intPart === '') intPart = '0';                  // ".50" means fifty cents
  if (/\D/.test(intPart) || (fracPart && /\D/.test(fracPart))) {
    return bad(0, 'That doesn’t read as an amount — try something like 1200 or 1,200.50.', { cents: 0 });
  }
  if (fracPart.length > 6) {
    return bad(0, 'Too many decimal places to be an amount.', { cents: 0 });
  }

  // Cents, computed from the digits so nothing is lost to a float.
  const whole = Number(intPart);
  if (!Number.isFinite(whole)) return bad(0, 'That number is too large to be an amount.', { cents: 0 });
  let cents = whole * 100;
  if (fracPart) {
    const twoDp = fracPart.slice(0, 2).padEnd(2, '0');
    // Half-up on the third decimal, decided on the CHARACTER — no float.
    const roundUp = fracPart.length > 2 && fracPart.charCodeAt(2) >= 53; // '5'
    cents += Number(twoDp) + (roundUp ? 1 : 0);
  }
  if (neg) cents = -cents;

  if (!allowNegative && cents < 0) {
    return bad(0, 'This field doesn’t take a negative amount — use a discount line instead.', { cents: 0 });
  }
  if (!Number.isSafeInteger(cents)) {
    return bad(0, 'That number is too large to be an amount.', { cents: 0 });
  }

  const value = cents / 100;
  // Accepted, but flagged: an extra zero on a quote is a real and quiet way to
  // send a customer a bill ten times what was agreed.
  const warning = Math.abs(value) > softMax
    ? `That’s $${Math.abs(value).toLocaleString('en-CA')} — worth a second look for an extra zero.`
    : undefined;

  return ok(value, warning ? { cents, warning } : { cents });
}

/**
 * The string to put BACK into a text input after a money field is parsed.
 * Bare — no symbol, no thousands separators — because it has to survive being
 * re-edited and re-parsed without the user having to step over punctuation.
 * Use money()/moneyCents() from format.js for anything the customer reads.
 */
export function formatMoneyInput(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '';
  const cents = Math.round(v * 100);
  const s = (Math.abs(cents) / 100).toFixed(2).replace(/\.00$/, '');
  return (cents < 0 ? '-' : '') + s;
}

// ─────────────────────────────────────────────────────────────────────────
// DATE + TIME
// ─────────────────────────────────────────────────────────────────────────
// Canonical storage is 'YYYY-MM-DD' (what every date field, sorter and
// Firestore row in this app already uses) and 'HH:MM' 24-hour.
//
// THE AMBIGUITY RULE. Canada writes dates both ways, so "7/8" is genuinely
// undecidable. Guessing silently is how a job gets booked five weeks late, so
// anything undecidable comes back with `ambiguous: true` AND a `pretty`
// spelling, and the form's job is to echo that spelling back for confirmation
// rather than swallow the guess.

const MONTHS = ['january','february','march','april','may','june','july',
                'august','september','october','november','december'];
const DOW    = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];

/** Local-calendar 'YYYY-MM-DD'. Local, never UTC — a job booked at 9pm on the
 *  31st must not be stored as the 1st. */
export function todayKey(now = new Date()) {
  return now.getFullYear() + '-' +
    String(now.getMonth() + 1).padStart(2, '0') + '-' +
    String(now.getDate()).padStart(2, '0');
}
const pad2 = (n) => String(n).padStart(2, '0');
const iso  = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;

/** Does this calendar date exist? Feb 30 does not. */
function realDate(y, m, d) {
  if (m < 1 || m > 12 || d < 1) return false;
  const dim = new Date(y, m, 0).getDate();
  return d <= dim;
}
function daysInMonthName(y, m) {
  return `${MONTHS[m - 1].replace(/^./, c => c.toUpperCase())} ${y} has ${new Date(y, m, 0).getDate()} days.`;
}
function shiftISO(base, days) {
  const [y, m, d] = base.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return iso(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
}
// A date typed WITHOUT a year that lands months in the past means next year:
// "jan 5" typed in December is January coming, not eleven months ago. The
// 60-day grace window exists because backdating a recently-done job is a real
// use ("log last Tuesday's clean") and must not get silently shoved a year
// out. Rolled dates come back flagged ambiguous so the form echoes the full
// spelling for confirmation — it is still a guess.
function forwardIfFarPast(v, today) {
  const delta = (new Date(v + 'T12:00:00') - new Date(today + 'T12:00:00')) / 86_400_000;
  if (delta >= -60) return { v, rolled: false };
  const [y, m, d] = v.split('-').map(Number);
  if (!realDate(y + 1, m, d)) return { v, rolled: false };   // Feb 29 has no next-year twin
  return { v: iso(y + 1, m, d), rolled: true };
}

/** "Fri, Jul 31, 2026" — the confirmation spelling for an ambiguous entry. */
export function prettyDate(isoStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoStr || ''))) return '';
  const [y, m, d] = isoStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * @param {string} raw
 * @param {{ today?: string }} [opts] injectable "today" so this is testable
 * @returns {{ok:boolean, value:string, error:string, empty?:boolean,
 *            ambiguous?:boolean, pretty?:string}}
 */
export function parseDateInput(raw, { today = todayKey() } = {}) {
  const s = squish(raw).toLowerCase().replace(/^(on|the)\s+/, '').replace(/[.,]+$/, '');
  if (!s) return ok('', { empty: true });

  const done = (v, extra = {}) => ok(v, { pretty: prettyDate(v), ...extra });

  // Words first — they are unambiguous and they are what people type fastest.
  if (s === 'today' || s === 'tod')                  return done(today);
  if (/^(tomorrow|tmrw|tmw|tom)$/.test(s))           return done(shiftISO(today, 1));
  if (/^(yesterday|yday)$/.test(s))                  return done(shiftISO(today, -1));
  if (/^next\s+week$/.test(s))                       return done(shiftISO(today, 7));
  if (/^(in\s+)?(\d{1,3})\s*(d|days?)$/.test(s)) {
    return done(shiftISO(today, Number(s.match(/(\d{1,3})/)[1])));
  }
  {
    const dm = s.match(/^(?:next\s+)?(sun|mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat)(?:day|nesday|rsday|urday|sday)?$/);
    if (dm) {
      const stem = dm[1];
      const idx = DOW.findIndex(d => d.startsWith(stem.slice(0, 3)));
      const [y, m, d] = today.split('-').map(Number);
      const cur = new Date(y, m - 1, d).getDay();
      const forceNext = s.startsWith('next');
      let delta = (idx - cur + 7) % 7;
      if (delta === 0 && forceNext) delta = 7;
      // A bare weekday name on that same weekday means today far more often
      // than it means a week out, but it is exactly the kind of guess that
      // wants confirming, so it comes back flagged.
      return done(shiftISO(today, delta), delta === 0 ? { ambiguous: true } : {});
    }
  }

  // ISO / Y-M-D — the storage form, and what a native date input emits.
  {
    const m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (m) {
      const [, y, mo, d] = m.map(Number);
      if (!realDate(y, mo, d)) {
        return bad('', mo >= 1 && mo <= 12 ? daysInMonthName(y, mo) : `There’s no month ${mo}.`);
      }
      return done(iso(y, mo, d));
    }
  }

  // Month name in either order: "jul 31", "31 july", "july 31 2026".
  {
    const m = s.match(/^([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:[\s,]+(\d{2,4}))?$/) ||
              (() => {
                const r = s.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\.?(?:[\s,]+(\d{2,4}))?$/);
                return r ? [r[0], r[2], r[1], r[3]] : null;
              })();
    if (m) {
      const name = m[1];
      const mi = MONTHS.findIndex(mo => mo.startsWith(name.slice(0, 3)) && (name.length <= 3 || mo.startsWith(name)));
      if (mi >= 0) {
        const d = Number(m[2]);
        const y = m[3] ? expandYear(Number(m[3])) : Number(today.slice(0, 4));
        if (!realDate(y, mi + 1, d)) return bad('', daysInMonthName(y, mi + 1));
        if (!m[3]) {
          const f = forwardIfFarPast(iso(y, mi + 1, d), today);
          return done(f.v, f.rolled ? { ambiguous: true } : {});
        }
        return done(iso(y, mi + 1, d));
      }
    }
  }

  // Numeric slash/dash/dot forms.
  {
    const m = s.match(/^(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{2,4}))?$/);
    if (m) {
      const a = Number(m[1]), b = Number(m[2]);
      const y = m[3] ? expandYear(Number(m[3])) : Number(today.slice(0, 4));
      // Unambiguous when one of the two can only be a day.
      // Yearless numeric dates also roll forward when far past — see
      // forwardIfFarPast. An explicit year is always taken at its word.
      const settle = (mo, d, extra = {}) => {
        if (!m[3]) {
          const f = forwardIfFarPast(iso(y, mo, d), today);
          return done(f.v, f.rolled ? { ...extra, ambiguous: true } : extra);
        }
        return done(iso(y, mo, d), extra);
      };
      if (a > 12 && b > 12)  return bad('', 'Neither number can be a month — check the order.');
      if (a > 12) {
        if (!realDate(y, b, a)) return bad('', daysInMonthName(y, b));
        return settle(b, a);                     // day-first, no other reading
      }
      if (b > 12) {
        if (!realDate(y, a, b)) return bad('', daysInMonthName(y, a));
        return settle(a, b);                     // month-first, no other reading
      }
      // Both ≤ 12 — genuinely undecidable. Resolve month-first (the app's own
      // date inputs and every stored row are month-first) and SAY SO.
      if (!realDate(y, a, b)) return bad('', daysInMonthName(y, a));
      return settle(a, b, { ambiguous: true });
    }
  }

  // Bare day-of-month: "31" → the 31st of the current month, or of next month
  // if that day has already gone by.
  {
    const m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?$/);
    if (m) {
      const d = Number(m[1]);
      let [y, mo] = today.split('-').map(Number);
      const curD = Number(today.slice(8));
      if (d < curD) { mo += 1; if (mo > 12) { mo = 1; y += 1; } }
      if (!realDate(y, mo, d)) return bad('', daysInMonthName(y, mo));
      return done(iso(y, mo, d), { ambiguous: true });
    }
  }

  // Compact 8-digit: "20260731".
  {
    const m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m) {
      const [, y, mo, d] = m.map(Number);
      if (realDate(y, mo, d)) return done(iso(y, mo, d));
    }
  }

  return bad('', 'Couldn’t read that as a date — try 2026-07-31, 7/31, or “tomorrow”.');
}

/** 26 → 2026, 99 → 1999. Anything four-digit passes through. */
function expandYear(y) {
  if (y >= 100) return y;
  return y <= 69 ? 2000 + y : 1900 + y;
}

/**
 * '9', '9a', '9am', '930', '9:30', '9.30', '2pm', '14:00', 'noon' → 'HH:MM'.
 * The bare-number rule is the one that matters on a job form: a cleaning
 * business runs 7am–7pm, so "2" means 2pm and "9" means 9am. That is a guess,
 * so it comes back `ambiguous` for the form to echo.
 */
export function parseTimeInput(raw) {
  const s = squish(raw).toLowerCase().replace(/\./g, ':').replace(/\s+/g, '');
  if (!s) return ok('', { empty: true });
  if (s === 'noon' || s === '12noon')  return ok('12:00', { pretty: '12:00pm' });
  if (s === 'midnight')                return ok('00:00', { pretty: '12:00am' });

  const m = s.match(/^(\d{1,2})(?::?(\d{2}))?(am|pm|a|p)?$/);
  if (!m) return bad('', 'Couldn’t read that as a time — try 9, 9:30 or 2pm.');

  let h = Number(m[1]);
  const mins = m[2] ? Number(m[2]) : (m[1].length === 4 ? Number(m[1].slice(2)) : 0);
  if (m[1].length === 4) h = Number(m[1].slice(0, 2));      // "0930" / "1430"
  const mer = m[3] ? m[3][0] : '';

  if (mins > 59) return bad('', 'Minutes only go up to 59.');
  let ambiguous = false;
  if (mer === 'p') { if (h < 12) h += 12; }
  else if (mer === 'a') { if (h === 12) h = 0; }
  else if (h <= 7) { h += 12; ambiguous = true; }           // 1–7 → afternoon
  else if (h < 12) { ambiguous = true; }                    // 8–11 → morning
  if (h > 23) return bad('', 'Hours only go up to 23 on a 24-hour clock.');

  const v = `${pad2(h)}:${pad2(mins)}`;
  return ok(v, ambiguous ? { ambiguous: true, pretty: prettyTime(v) } : { pretty: prettyTime(v) });
}

/** '14:30' → '2:30pm'. */
export function prettyTime(hhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return '';
  const h = Number(m[1]);
  const ap = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m[2]}${ap}`;
}

// ─────────────────────────────────────────────────────────────────────────
// POSTAL CODE
// ─────────────────────────────────────────────────────────────────────────
// Canadian A1A 1A1, stored uppercase with the single space Canada Post uses.
// US ZIP accepted and tagged, because the odd Michigan/New York cottage owner
// does turn up in a Georgian Bay book.

// D, F, I, O, Q and U are never used (too easily confused with digits or each
// other); W and Z additionally never lead. This is precisely why an O typed
// where a 0 belongs is worth auto-suggesting: it is not a judgement call.
const CA_POSTAL = /^[ABCEGHJKLMNPRSTVXY]\d[ABCEGHJKLMNPRSTVWXYZ]\d[ABCEGHJKLMNPRSTVWXYZ]\d$/;

/**
 * @returns {{ok:boolean, value:string, error:string, empty?:boolean,
 *            country?:'CA'|'US', suggestion?:string}}
 */
export function parsePostal(raw) {
  const s0 = String(raw ?? '').trim();
  if (!s0) return ok('', { empty: true });

  const zip = s0.replace(/\s/g, '');
  if (/^\d{5}(-\d{4})?$/.test(zip)) return ok(zip, { country: 'US' });

  const c = zip.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (CA_POSTAL.test(c)) return ok(`${c.slice(0, 3)} ${c.slice(3)}`, { country: 'CA' });

  if (c.length !== 6) {
    if (/^\d+$/.test(c)) {
      return bad(c, `A US ZIP is 5 digits and a Canadian code is 6 characters — that’s ${c.length}.`);
    }
    return bad(c, `A postal code is 6 characters, like L9Y 3Z2 — that’s ${c.length}.`);
  }

  // Right length, wrong characters. The overwhelmingly common cause is an O
  // for a 0 or an I/l for a 1 in a handwritten address, which is fixable with
  // certainty because those letters cannot legally appear.
  const fixed = c.split('').map((ch, i) => {
    const wantsDigit = i % 2 === 1;
    if (wantsDigit) return ch === 'O' ? '0' : ch === 'I' || ch === 'L' ? '1' : ch === 'S' ? '5' : ch;
    return ch === '0' ? 'O' : ch;
  }).join('');
  if (fixed !== c && CA_POSTAL.test(fixed)) {
    return bad(c, `Letters and digits alternate — did you mean ${fixed.slice(0, 3)} ${fixed.slice(3)}?`,
      { suggestion: `${fixed.slice(0, 3)} ${fixed.slice(3)}` });
  }
  if (/^[A-Z]\d[A-Z]\d[A-Z]\d$/.test(c)) {
    return bad(c, 'That’s the right shape, but D, F, I, O, Q and U are never used in a postal code.');
  }
  return bad(c, 'A postal code alternates letter-digit-letter digit-letter-digit, like L9Y 3Z2.');
}

// ─────────────────────────────────────────────────────────────────────────
// NAME
// ─────────────────────────────────────────────────────────────────────────
// Deliberately gentle. A name typed with intent — "de Souza", "McArthur",
// "AAA Property Management" — must survive untouched; the only case worth
// fixing is the one where the caps-lock or the shift key decided for them.

const PARTICLES = new Set(['van','von','de','del','della','der','den','di','da','das','du','la','le','ter','of','y','bin','al']);
const SUFFIXES  = new Set(['ii','iii','iv','vi','vii','jr','sr','jr.','sr.']);
const ACRONYMS  = new Set(['aaa','llc','inc','ltd','bbq','usa','ura','rv','tv','ac','it']);

function titleWord(w, first) {
  const lower = w.toLowerCase();
  if (SUFFIXES.has(lower)) return lower.replace(/\.$/, '').toUpperCase() + (lower.endsWith('.') ? '.' : '');
  if (ACRONYMS.has(lower)) return lower.toUpperCase();
  if (!first && PARTICLES.has(lower)) return lower;
  // Split on the joiners that carry their own capital: hyphens and apostrophes
  // ("Jean-Luc", "O'Brien", "D'Angelo").
  return lower.replace(/(^|[-'’])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase())
              // Mc + letter only. Mac is left alone on purpose: "Mack",
              // "Macey" and "Macdonald" are all real, and there is no rule
              // that separates them — a wrong capital in someone's surname is
              // worse than a missing one.
              .replace(/^Mc([a-z])/, (_, ch) => 'Mc' + ch.toUpperCase());
}

/**
 * @returns {{ok:boolean, value:string, error:string, empty?:boolean, warning?:string}}
 */
export function parseName(raw) {
  let s = squish(raw).replace(/^["'‘“]+|["'’”]+$/g, '').replace(/[,;]+$/, '');
  if (!s) return ok('', { empty: true });

  // Cross-field catches. Tabbing one field early is the single most common
  // way a client record ends up with a phone number in the name column, and
  // once it is saved nothing downstream ever questions it.
  if (s.includes('@') && /\S+@\S+\.\S+/.test(s)) {
    return bad(s, 'That’s an email address — the name field wants a person or company.');
  }
  if (digitsOf(s).length >= 7 && !/[a-z]{2}/i.test(s)) {
    return bad(s, 'That’s a phone number — the name field wants a person or company.');
  }
  if (!/[a-z]/i.test(s)) {
    return bad(s, 'A name needs at least some letters in it.');
  }

  // Re-case ONLY when the input carries no case information of its own —
  // all-caps or all-lower. A mixed-case name was typed deliberately.
  const letters = s.replace(/[^a-z]/gi, '');
  const allCaps  = letters.length > 1 && letters === letters.toUpperCase();
  const allLower = letters.length > 1 && letters === letters.toLowerCase();
  if (allCaps || allLower) {
    s = s.split(' ').map((w, i) => titleWord(w, i === 0)).join(' ');
  }

  const warning = s.length > 80
    ? 'That’s a long name — check that two fields didn’t run together.'
    : undefined;
  return ok(s, warning ? { warning } : {});
}

/** COMPARISON key for a name. See foldKey — accent- and punctuation-blind. */
export function nameKey(raw) {
  return foldKey(raw);
}

/** Free-text single-line field (address, service, notes headline): squish and
 *  strip the control characters a paste can smuggle in. No opinions. */
export function cleanText(raw, { max = 0 } = {}) {
  let s = squish(String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' '));
  const warning = max && s.length > max ? `That’s longer than ${max} characters — it may get cut off.` : undefined;
  return ok(s, warning ? { warning } : {});
}

// ─────────────────────────────────────────────────────────────────────────
// DUPLICATE DETECTION
// ─────────────────────────────────────────────────────────────────────────

/**
 * Find the existing records that a new one would duplicate.
 *
 * WHY THIS IS ITS OWN FUNCTION. Creating a second client for a phone number
 * that already has one is not a cosmetic problem: the job history splits, the
 * SMS thread attaches to one card, the invoices attach to the other, and the
 * customer's "have we cleaned here before?" answer becomes wrong permanently.
 * There is no cheap repair — merging two client rows means rewriting every
 * jobs[] and invoices[] foreign key. The guard has to be at the door.
 *
 * Matches are RANKED, because they carry different weight:
 *   phone — a same-number match is very nearly proof.
 *   email — nearly as strong.
 *   name  — a hint only. "Bob Smith" is two people often enough that this
 *           must never gate a save on its own.
 *
 * @param {Array<object>} list      existing records
 * @param {{phone?:string, email?:string, name?:string}} candidate
 * @param {{excludeId?:any, idField?:string}} [opts] skip the record being edited
 * @returns {{phone:object[], email:object[], name:object[],
 *            best:object|null, reason:''|'phone'|'email'|'name', strong:boolean}}
 */
export function findDuplicates(list, candidate = {}, { excludeId = null, idField = 'id' } = {}) {
  const rows = Array.isArray(list) ? list : [];
  const pk = phoneKey(candidate.phone);
  const ek = emailKey(candidate.email);
  const nk = nameKey(candidate.name);

  const out = { phone: [], email: [], name: [], best: null, reason: '', strong: false };
  // A 2-character name key is not evidence of anything.
  const nameUsable = nk.length >= 4;

  for (const r of rows) {
    if (!r) continue;
    if (excludeId != null && String(r[idField]) === String(excludeId)) continue;
    if (pk && phoneKey(r.phone) === pk) { out.phone.push(r); continue; }
    if (ek && emailKey(r.email) === ek) { out.email.push(r); continue; }
    if (nameUsable && nameKey(r.name) === nk) out.name.push(r);
  }

  if (out.phone.length)      { out.best = out.phone[0]; out.reason = 'phone'; out.strong = true; }
  else if (out.email.length) { out.best = out.email[0]; out.reason = 'email'; out.strong = true; }
  else if (out.name.length)  { out.best = out.name[0];  out.reason = 'name';  out.strong = false; }
  return out;
}

/** The sentence to show above a duplicate. One place, so the wording can't
 *  drift between the quick-add and any other entry point. */
export function duplicateMessage(dupe) {
  if (!dupe || !dupe.best) return '';
  const name = String(dupe.best.name || 'someone').trim() || 'someone';
  const n = dupe[dupe.reason]?.length || 1;
  const more = n > 1 ? ` (and ${n - 1} other${n > 2 ? 's' : ''})` : '';
  if (dupe.reason === 'phone') return `${name} already has this phone number${more}.`;
  if (dupe.reason === 'email') return `${name} already has this email address${more}.`;
  return `There’s already a client called ${name}${more}.`;
}

// ─────────────────────────────────────────────────────────────────────────
// FIELD PRESETS
// ─────────────────────────────────────────────────────────────────────────
// The keyboard/autofill attribute set for each kind of field, in ONE place.
// A phone field that opens a full QWERTY on a phone costs a second and a
// mis-key every single time it is used, and the only reason it ever happens is
// that `inputmode` has to be remembered at each of ~40 call sites. Now it
// doesn't: TextField reads this table off `kind`.
//
// `autocomplete` values are the HTML spec's tokens — the browser's own
// contact autofill is the single fastest way to enter a customer, and it only
// engages when the names are right.
export const FIELD_KINDS = {
  text:     { type: 'text',   inputmode: 'text',    autocomplete: 'off',            autocapitalize: 'sentences', enterkeyhint: 'done' },
  name:     { type: 'text',   inputmode: 'text',    autocomplete: 'name',           autocapitalize: 'words',     enterkeyhint: 'next', spellcheck: 'false' },
  company:  { type: 'text',   inputmode: 'text',    autocomplete: 'organization',   autocapitalize: 'words',     enterkeyhint: 'next', spellcheck: 'false' },
  phone:    { type: 'tel',    inputmode: 'tel',     autocomplete: 'tel',            autocapitalize: 'none',      enterkeyhint: 'next', spellcheck: 'false' },
  email:    { type: 'email',  inputmode: 'email',   autocomplete: 'email',          autocapitalize: 'none',      enterkeyhint: 'next', spellcheck: 'false', autocorrect: 'off' },
  address:  { type: 'text',   inputmode: 'text',    autocomplete: 'street-address', autocapitalize: 'words',     enterkeyhint: 'next' },
  postal:   { type: 'text',   inputmode: 'text',    autocomplete: 'postal-code',    autocapitalize: 'characters',enterkeyhint: 'next', spellcheck: 'false' },
  // Money is type="text", NOT type="number": a number input silently discards
  // "$", "," and any partially-typed value, so "1,200" reads back as "" and
  // the amount saves as 0. inputmode="decimal" gets the numeric keypad
  // anyway, which is the only thing type="number" was ever bought for here.
  money:    { type: 'text',   inputmode: 'decimal', autocomplete: 'off',            autocapitalize: 'none',      enterkeyhint: 'done', spellcheck: 'false' },
  number:   { type: 'text',   inputmode: 'decimal', autocomplete: 'off',            autocapitalize: 'none',      enterkeyhint: 'done', spellcheck: 'false' },
  integer:  { type: 'text',   inputmode: 'numeric', autocomplete: 'off',            autocapitalize: 'none',      enterkeyhint: 'done', spellcheck: 'false' },
  date:     { type: 'date',   autocomplete: 'off',  enterkeyhint: 'next' },
  time:     { type: 'time',   autocomplete: 'off',  enterkeyhint: 'next' },
  search:   { type: 'search', inputmode: 'search',  autocomplete: 'off',            autocapitalize: 'none',      enterkeyhint: 'search', spellcheck: 'false' },
  url:      { type: 'url',    inputmode: 'url',     autocomplete: 'url',            autocapitalize: 'none',      enterkeyhint: 'go',   spellcheck: 'false', autocorrect: 'off' }
};

/** The parser that belongs to a field kind, or null when the kind has no
 *  validation rule of its own. */
export function parserFor(kind) {
  switch (kind) {
    case 'phone':   return parsePhone;
    case 'email':   return parseEmail;
    case 'money':   return parseMoney;
    case 'postal':  return parsePostal;
    case 'name':    return parseName;
    case 'date':    return parseDateInput;
    case 'time':    return parseTimeInput;
    default:        return null;
  }
}

/** The as-you-type mask for a field kind, or null. Masks must never DROP a
 *  character the user typed — only re-punctuate what is already there. */
export function maskFor(kind) {
  return kind === 'phone' ? phoneAsYouType : null;
}
