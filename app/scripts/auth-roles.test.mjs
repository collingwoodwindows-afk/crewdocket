#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// auth-roles.test.mjs — GATE 3.3 / 3.4. THE REGRESSION LOCK ON THE RULES.
//
// WHAT MAKES THIS DIFFERENT FROM A GREP.
// This suite does not assert that firestore.rules CONTAINS some string. It
// reads the shipped file, extracts each `function name() { return … }` and
// each `allow … : if …` expression, COMPILES the CEL subset they use into
// JavaScript, and evaluates it against synthetic (role, before, after)
// triples. When a future edit changes the meaning of a rule, these tests
// change colour — even if every string a grep looks for is still present.
//
// THE ONE ASSERTION THIS FILE EXISTS FOR — §C1.
//   A CLEANER CAN COMPLETE THE markJobDone PATCH.
// markJobDone() and markJobPaid() write `{ jobs, invoices }` in ONE atomic
// patch (store.svelte.js:3050 / :3123 — ensureInvoiceForJob() creates or
// updates the linked invoice on every completion). A drafted ruleset put
// `invoices` behind an admin check; deploying it would have returned
// PERMISSION_DENIED to a cleaner marking a job done on a driveway. §C1 is the
// thing that stops that being rediscovered in production.
//
// §C5 locks the SECOND trap, found while writing this: `crewRoster` reads
// like owner data but routes/Crew.svelte:116 writes it with zero role gating,
// so a cleaner filling in a phone number writes that key too.
//
// WHY THIS EXISTS ALONGSIDE tests/rules/firestore.rules.test.mjs.
// That suite is better than this one — it drives the REAL rules engine and
// names the same trap in its own header. It also CANNOT RUN HERE: it connects
// to the Firestore emulator, this repo configures none (firebase.json has no
// `emulators` block), and it dies on ECONNREFUSED. So the trap was documented
// and, in practice, unguarded — nothing in `npm test` would have caught a
// ruleset that locked the crew out. This suite needs no infrastructure, so it
// runs on every commit. Keep BOTH: when an emulator lands, that one becomes
// the authority and this one stays as the thing that runs everywhere.
//
// Run:  node v2/scripts/auth-roles.test.mjs
// ═══════════════════════════════════════════════════════════════════════════

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
// Test seam. Points the suite at a MUTATED copy of the ruleset so the tests
// can be proven to have teeth — a suite that stays green against a ruleset
// that locks the crew out is worse than no suite, because it certifies the
// lockout. See the mutation runs recorded in this wave's report. Unset in
// every normal run, which grades the real shipped file.
const RULES_PATH   = process.env.CWC_RULES_FILE || path.join(ROOT, 'firestore.rules');
const STORAGE_PATH = process.env.CWC_STORAGE_FILE || path.join(ROOT, 'storage.rules');
const AUTH_PATH    = path.join(ROOT, 'functions', 'auth.js');
const INDEX_PATH   = path.join(ROOT, 'functions', 'index.js');

let pass = 0, fail = 0;
const failures = [];
function t(name, fn) {
  try { fn(); pass++; }
  catch (e) { fail++; failures.push(name + ' — ' + (e && e.message ? e.message : e)); }
}
function eq(a, b, msg) {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  if (A !== B) throw new Error((msg ? msg + ': ' : '') + `expected ${B}, got ${A}`);
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy'); }
function no(v, msg) { if (v) throw new Error(msg || 'expected falsy'); }

// ═══════════════════════════════════════════════════════════════════════════
// §0 — THE COMPILER.  Firestore CEL subset → JavaScript.
// ═══════════════════════════════════════════════════════════════════════════
//
// Only the constructs this ruleset actually uses are supported, and anything
// unsupported must fail loudly rather than silently evaluate to something
// plausible — a compiler that quietly returns `true` for an expression it did
// not understand would turn this whole suite into decoration. §B2 asserts the
// residue check catches that.

/** Strip `//` line comments. Rules have no block comments and no string can
 *  contain `//` in this file, so a line-wise strip is exact here. */
function stripComments(src) {
  return src.split('\n').map((l) => {
    const i = l.indexOf('//');
    return i === -1 ? l : l.slice(0, i);
  }).join('\n');
}

/**
 * Rewrite one CEL expression into JS source.
 *
 * `.get()` lowers to GET(), which returns a CANONICAL JSON STRING rather than
 * a value. That is the trick that makes `==` mean what Firestore means by it:
 * Firestore compares maps and arrays DEEPLY, JavaScript `===` does not, and
 * comparing canonical encodings gives deep equality for free. `.size()` is
 * lowered separately (SIZE) precisely because it needs the real array.
 */
function compileExpr(cel) {
  let s = cel.replace(/\s+/g, ' ').trim();

  // .size() must lower BEFORE the general .get() rewrite, or it would be
  // taking .length of a JSON string.
  s = s.replace(/request\.resource\.data\.get\(([^()]*)\)\.size\(\)/g, 'SIZE(AFTER,$1)');
  s = s.replace(/(?<!request\.)resource\.data\.get\(([^()]*)\)\.size\(\)/g, 'SIZE(BEFORE,$1)');

  s = s.replace(/request\.auth\s*!=\s*null/g, '(AUTH!==null)');
  s = s.replace(/request\.auth\.token\.get\(/g, 'TOKENGET(');
  s = s.replace(/request\.resource\.data\.get\(/g, 'GET(AFTER,');
  s = s.replace(/resource\.data\.get\(/g, 'GET(BEFORE,');

  // `X in ['a','b']`. The LHS is either a bare identifier (`doc`), a zero-arg
  // rule function (`role()`), or — in the threads/messages block — an
  // already-lowered accessor (`GET(AFTER,'direction', '')`). Nested parens
  // never occur on the left of `in` in this ruleset, which is what keeps this
  // regex honest; residue() catches it if that ever stops being true.
  s = s.replace(/([A-Za-z_$][\w$]*\([^()]*\)|[A-Za-z_$][\w$]*)\s+in\s+(\[[^\]]*\])/g, 'IN($1,$2)');

  // Both sides of any surviving == / != are canonical strings or literals.
  s = s.replace(/([^!<>=])==([^=])/g, '$1===$2');
  s = s.replace(/([^!<>=])!=([^=])/g, '$1!==$2');

  return s;
}

/** Anything the compiler did not understand. Non-empty ⇒ refuse to evaluate. */
function residue(js) {
  const bad = [];
  if (/request\.(?!auth\b)/.test(js)) bad.push('unlowered request.*');
  if (/\bresource\./.test(js)) bad.push('unlowered resource.*');
  if (/\.size\(\)/.test(js)) bad.push('unlowered .size()');
  if (/\bin\s+\[/.test(js)) bad.push('unlowered `in` operator');
  if (/[^!<>=]==[^=]/.test(js)) bad.push('unlowered ==');
  return bad;
}

/** Parse `function name(args) { return expr; }` out of the rules text. */
function parseFunctions(src) {
  const out = new Map();
  const re = /function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{\s*return\s+([\s\S]*?);\s*\}/g;
  let m;
  while ((m = re.exec(src))) {
    out.set(m[1], { name: m[1], args: m[2].split(',').map((a) => a.trim()).filter(Boolean), cel: m[3] });
  }
  return out;
}

/** Parse `match /path { … }` blocks, one nesting level deep. */
function parseMatches(src) {
  const out = [];
  const re = /match\s+(\/\S+)\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    let depth = 1, i = re.lastIndex;
    while (i < src.length && depth > 0) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
      i++;
    }
    const body = src.slice(re.lastIndex, i - 1);
    const allows = [];
    const are = /allow\s+([a-z,\s]+?)\s*:\s*if\s+([\s\S]*?);/g;
    let a;
    while ((a = are.exec(body))) {
      allows.push({ ops: a[1].split(',').map((o) => o.trim()).filter(Boolean), cel: a[2] });
    }
    out.push({ path: m[1], body, allows });
  }
  return out;
}

/** Build a live evaluator over the parsed rule functions. */
function makeEvaluator(fns) {
  // canon() encodes a value so that JS `===` means what Firestore's `==`
  // means. PRIMITIVES PASS THROUGH UNCHANGED — the rules compare accessor
  // results against string literals ('note', 'scheduled') and against list
  // membership, so encoding a string as JSON would make every one of those
  // silently false. Maps and arrays are encoded with SORTED KEYS, because
  // Firestore compares them deeply and by value while JS `===` compares
  // identity. The `json:` prefix keeps the two spaces from ever colliding.
  const HELPERS = `
    const stable = (x) => Array.isArray(x) ? x.map(stable)
      : (x && typeof x === 'object')
        ? Object.keys(x).sort().reduce((o, k) => (o[k] = stable(x[k]), o), {})
        : x;
    const canon = (v) => {
      if (v === undefined || v === null) return null;
      const ty = typeof v;
      if (ty === 'string' || ty === 'number' || ty === 'boolean') return v;
      return 'json:' + JSON.stringify(stable(v));
    };
    const GET = (d, k, def) => canon(d && Object.prototype.hasOwnProperty.call(d, k) ? d[k] : def);
    const SIZE = (d, k, def) => {
      const v = d && Object.prototype.hasOwnProperty.call(d, k) ? d[k] : def;
      return Array.isArray(v) ? v.length : 0;
    };
    const IN = (x, arr) => arr.includes(x);
    const TOKENGET = (k, def) => (AUTH && AUTH.token && AUTH.token[k] !== undefined ? AUTH.token[k] : def);
  `;
  const decls = [];
  for (const f of fns.values()) {
    const js = compileExpr(f.cel);
    const r = residue(js);
    if (r.length) throw new Error(`compiler did not understand ${f.name}(): ${r.join(', ')}`);
    decls.push(`function ${f.name}(${f.args.join(',')}) { return (${js}); }`);
  }
  return function evaluate(cel, ctx) {
    const js = compileExpr(cel);
    const r = residue(js);
    if (r.length) throw new Error(`compiler did not understand expression: ${r.join(', ')} in ${cel}`);
    const body = `${HELPERS}\n${decls.join('\n')}\nreturn !!(${js});`;
    // eslint-disable-next-line no-new-func
    const fn = new Function('AUTH', 'BEFORE', 'AFTER', 'DOC', 'doc', 'shareId', 'threadId', body);
    return fn(ctx.auth ?? null, ctx.before ?? {}, ctx.after ?? {}, ctx.doc ?? '', ctx.doc ?? '', ctx.doc ?? '', ctx.doc ?? '');
  };
}

const RULES_RAW = fs.readFileSync(RULES_PATH, 'utf8');
const RULES = stripComments(RULES_RAW);
const FNS = parseFunctions(RULES);
const MATCHES = parseMatches(RULES);
const evaluate = makeEvaluator(FNS);

/** The `allow` expression for one op on one match path. */
function ruleFor(matchPath, op) {
  const block = MATCHES.find((b) => b.path === matchPath);
  if (!block) throw new Error(`no match block for ${matchPath}`);
  const hit = block.allows.find((a) => a.ops.includes(op));
  if (!hit) throw new Error(`no \`allow ${op}\` in ${matchPath}`);
  return hit.cel;
}

/** Can `role` perform `op` on `matchPath` given a before/after document? */
function can(role, op, matchPath, before = {}, after = {}, doc = '') {
  const auth = role === null ? null : { token: role === '' ? {} : { role } };
  return evaluate(ruleFor(matchPath, op), { auth, before, after, doc });
}

// A realistic fat doc. `before` and `after` are the FULL document either side
// of the write — which is what Firestore hands the rules on an update, and the
// single most misunderstood thing about writing rules for this app.
const BASE = () => ({
  clients: [{ id: 'c1' }, { id: 'c2' }],
  jobs: [{ id: 'j1', status: 'scheduled' }, { id: 'j2' }],
  invoices: [{ id: 'i1', num: 1, paid: false }],
  leads: [{ id: 'l1' }],
  payments: [{ id: 'p1', stripe: 'pi_1' }],
  payoutRecords: [{ id: 'po1', amount: 500 }],
  cleanerExtras: [{ id: 'ce1', amount: 20 }],
  settings: { pay: { cleanerPct: { duk: 0.30 } } },
  crewRoster: [{ name: 'duk' }],
  templates: [], campaigns: [], recurringSeries: [],
  commercialJobs: [], contractorBatches: [], emailSignature: '',
});
/** Apply a patch the way Firestore merges it, producing the resulting doc. */
const patch = (p) => ({ ...BASE(), ...p });

const ROLES_UNDER_TEST = ['admin', 'owner', 'sales', 'cleaner'];

// ═══════════════════════════════════════════════════════════════════════════
// §A — GATE 3.4: STAFF IS A ROLE CLAIM
// ═══════════════════════════════════════════════════════════════════════════

t('A1: isStaff() is no longer "any signed-in account"', () => {
  const f = FNS.get('isStaff');
  ok(f, 'isStaff() must exist');
  no(/^\s*request\.auth\s*!=\s*null\s*$/.test(f.cel),
    'isStaff() still returns `request.auth != null` — gate 3.4 is NOT closed');
});

t('A2: a signed-in account with NO role claim is not staff', () => {
  const evalStaff = (auth) => evaluate('isStaff()', { auth });
  no(evalStaff(null), 'unauthenticated must not be staff');
  no(evalStaff({ token: {} }), 'THE GATE: a claimless account must not be staff');
  no(evalStaff({ token: { role: '' } }), 'an empty role claim must not be staff');
  ok(evalStaff({ token: { role: 'cleaner' } }), 'a cleaner must be staff');
});

t('A3: every real role is staff, and nothing else is', () => {
  for (const r of ROLES_UNDER_TEST) {
    ok(evaluate('isStaff()', { auth: { token: { role: r } } }), `${r} must be staff`);
  }
  // `contractor` and `readonly` were considered for this ruleset and do not
  // exist as user roles anywhere in v2/src — contractor is a business entity
  // (contractorBatches / contractorId), readonly is a PhotoStrip prop. If a
  // future wave introduces one, this test fails and forces the rules to be
  // updated in the same breath rather than granting it nothing silently.
  for (const r of ['contractor', 'readonly', 'staff', 'user', 'ADMIN', 'admin ']) {
    no(evaluate('isStaff()', { auth: { token: { role: r } } }),
      `'${r}' is not a role this app has — it must not pass isStaff()`);
  }
});

t('A4: the role vocabulary matches functions/auth.js exactly', () => {
  const authSrc = fs.readFileSync(AUTH_PATH, 'utf8');
  const m = authSrc.match(/const ROLES\s*=\s*Object\.freeze\(\[([^\]]*)\]\)/);
  ok(m, 'functions/auth.js must declare ROLES');
  const provisionable = m[1].match(/"([a-z]+)"/g).map((s) => s.replace(/"/g, '')).sort();
  const inRules = ROLES_UNDER_TEST.filter((r) => evaluate('isStaff()', { auth: { token: { role: r } } })).sort();
  eq(inRules, provisionable,
    'a role provisionUser can mint but the rules do not accept is an account that ' +
    'signs in to an empty app; the reverse is a rule nobody can satisfy');
});

t('A5: isOwner / isManager sit on the claim, not on being signed in', () => {
  const owner = (role) => evaluate('isOwner()', { auth: { token: { role } } });
  const mgr   = (role) => evaluate('isManager()', { auth: { token: { role } } });
  ok(owner('admin')); ok(owner('owner'));
  no(owner('sales'), 'sales is a full operator but NOT owner money');
  no(owner('cleaner')); no(owner(''));
  ok(mgr('admin')); ok(mgr('owner')); ok(mgr('sales'));
  no(mgr('cleaner')); no(mgr(''));
  no(evaluate('isOwner()', { auth: null }), 'unauthenticated is never owner');
});

// ═══════════════════════════════════════════════════════════════════════════
// §B — THE COMPILER IS EVALUATING THE SHIPPED FILE
// ═══════════════════════════════════════════════════════════════════════════

t('B1: every helper the rules define compiled and is under test', () => {
  for (const n of ['role', 'isStaff', 'isOwner', 'isManager', 'keyUnchanged',
                   'ownerLedgersUnchanged', 'paymentsAreServerOnly', 'invoiceBookNotShrunk']) {
    ok(FNS.has(n), `firestore.rules must still define ${n}()`);
  }
  ok(MATCHES.some((b) => b.path === '/cwc/data'), 'the fat-doc block must exist');
});

t('B2: the compiler refuses what it does not understand', () => {
  let threw = false;
  try { evaluate('request.time < duration.value(1, "h")', { auth: null }); }
  catch (e) { threw = true; }
  ok(threw, 'an unsupported construct must throw, never evaluate to a default');
});

t('B3: `==` on the fat doc means DEEP equality, as Firestore does', () => {
  const cel = ruleFor('/cwc/data', 'update');
  // Same array CONTENTS in a fresh object identity must count as unchanged;
  // a JS `===` on the raw arrays would call this a change and deny every write.
  const before = BASE();
  const after = { ...BASE(), jobs: [{ id: 'j1', status: 'done' }, { id: 'j2' }] };
  ok(evaluate(cel, { auth: { token: { role: 'cleaner' } }, before, after }),
    'unchanged-but-not-identical arrays must compare equal');
});

// ═══════════════════════════════════════════════════════════════════════════
// §C — THE ROLE × PATCH MATRIX ON /cwc/data.  THE TRAPS LIVE HERE.
// ═══════════════════════════════════════════════════════════════════════════

t('C1: ⚠ A CLEANER CAN COMPLETE THE markJobDone PATCH — { jobs, invoices }', () => {
  const before = BASE();
  // Exactly what markJobDone() returns: the job updated AND the linked invoice
  // auto-created by ensureInvoiceForJob(), in ONE patch.
  const after = patch({
    jobs: [{ id: 'j1', status: 'done', cleanerPayout: 45 }, { id: 'j2' }],
    invoices: [{ id: 'i1', num: 1, paid: false }, { id: 'i2', num: 2, jobId: 'j1' }],
  });
  ok(can('cleaner', 'update', '/cwc/data', before, after),
    'REGRESSION: a cleaner cannot mark a job done. This takes the crew offline.');
});

t('C2: a cleaner can complete markJobPaid — { jobs, invoices }, invoice flipped paid', () => {
  const before = BASE();
  const after = patch({
    jobs: [{ id: 'j1', payStatus: 'paid', paid: true }, { id: 'j2' }],
    invoices: [{ id: 'i1', num: 1, paid: true, payMethod: 'cash', cashCollector: 'Duk' }],
  });
  ok(can('cleaner', 'update', '/cwc/data', before, after));
});

t('C3: a cleaner can complete the BOOT backfill — { invoices, jobs, clients, leads }', () => {
  // maybeBackfillIds runs through writeDataPatch for EVERY account on load,
  // before the first tap. A denial here is a denial on the login path.
  const before = BASE();
  const after = patch({
    invoices: [{ id: 'i1', num: 1, paid: false }],
    jobs: [{ id: 'j1', status: 'scheduled' }, { id: 'j2' }],
    clients: [{ id: 'c1' }, { id: 'c2' }],
    leads: [{ id: 'l1' }, { id: 'l2' }],
  });
  ok(can('cleaner', 'update', '/cwc/data', before, after));
});

t('C4: a cleaner can write photoTombstones (deleting a mis-shot photo)', () => {
  // A top-level key that did not exist when these rules were first written.
  // It is the reason this file uses a deny-list and not an allow-list.
  const before = BASE();
  const after = patch({ photoTombstones: [{ path: 'photos/jobs/j1/x.webp', by: 'Duk' }] });
  ok(can('cleaner', 'update', '/cwc/data', before, after),
    'an allow-list would have denied this key and broken photo delete for crew');
});

t('C5: ⚠ TRAP TWO — a cleaner can write crewRoster (routes/Crew.svelte has no gate)', () => {
  const before = BASE();
  const after = patch({ crewRoster: [{ name: 'duk', phone: '+17055550123' }] });
  ok(can('cleaner', 'update', '/cwc/data', before, after),
    'REGRESSION: locking crewRoster to the owner silently breaks the /crew phone field');
});

t('C6: a cleaner can run the ordinary single-key crew writes', () => {
  const before = BASE();
  for (const [k, v] of Object.entries({
    jobs: [{ id: 'j1', status: 'arrived' }, { id: 'j2' }],
    clients: [{ id: 'c1', notes: 'gate code 4412' }, { id: 'c2' }],
    leads: [{ id: 'l1', status: 'contacted' }],
    invoices: [{ id: 'i1', num: 1, paid: false }, { id: 'i2', num: 2 }],
  })) {
    ok(can('cleaner', 'update', '/cwc/data', before, patch({ [k]: v })), `cleaner must be able to write ${k}`);
  }
});

t('C7: a cleaner CANNOT touch the owner ledgers', () => {
  const before = BASE();
  no(can('cleaner', 'update', '/cwc/data', before, patch({ payoutRecords: [] })),
    'deleting a payout record is how a payout gets made twice');
  no(can('cleaner', 'update', '/cwc/data', before,
    patch({ payoutRecords: [{ id: 'po1', amount: 500 }, { id: 'po2', amount: 900 }] })),
    'appending a payout record must be denied too, not just deleting one');
  no(can('cleaner', 'update', '/cwc/data', before, patch({ cleanerExtras: [] })));
  no(can('cleaner', 'update', '/cwc/data', before,
    patch({ settings: { pay: { cleanerPct: { duk: 0.90 } } } })),
    'raising your own cut on every future job must be denied');
});

t('C8: sales cannot touch the owner ledgers either', () => {
  const before = BASE();
  no(can('sales', 'update', '/cwc/data', before, patch({ payoutRecords: [] })));
  no(can('sales', 'update', '/cwc/data', before, patch({ settings: {} })));
  // …but sales keeps the invoice book, which is the whole point of the role.
  ok(can('sales', 'update', '/cwc/data', before, patch({ invoices: [] })),
    'sales deletes invoices from a manager-gated surface');
});

t('C9: NOBODY writes payments — including the owner', () => {
  const before = BASE();
  const after = patch({ payments: [{ id: 'p1', stripe: 'pi_1' }, { id: 'p2', stripe: 'pi_forged' }] });
  for (const r of ROLES_UNDER_TEST) {
    no(can(r, 'update', '/cwc/data', before, after),
      `${r} must not be able to fabricate a Stripe reconciliation`);
  }
  // stripeWebhook writes it through the Admin SDK, which bypasses rules.
});

t('C10: the owner can write the ledgers a cleaner cannot', () => {
  const before = BASE();
  for (const r of ['admin', 'owner']) {
    ok(can(r, 'update', '/cwc/data', before, patch({ payoutRecords: [] })), `${r} owns payouts`);
    ok(can(r, 'update', '/cwc/data', before, patch({ cleanerExtras: [] })), `${r} owns extras`);
    ok(can(r, 'update', '/cwc/data', before,
      patch({ settings: { tax: { hstRate: 0.13 } } })), `${r} owns settings`);
  }
});

t('C11: a non-manager cannot SHRINK the invoice book', () => {
  const before = BASE();
  no(can('cleaner', 'update', '/cwc/data', before, patch({ invoices: [] })),
    'invoice delete is a manager surface');
  ok(can('cleaner', 'update', '/cwc/data', before,
    patch({ invoices: [{ id: 'i1', num: 1, paid: true }] })),
    'editing in place keeps the count and must still be allowed');
});

t('C12: a claimless account is denied every operation on the fat doc', () => {
  const before = BASE();
  const after = patch({ jobs: [{ id: 'j1', status: 'done' }, { id: 'j2' }] });
  for (const op of ['read', 'create', 'update', 'delete']) {
    no(can('', op, '/cwc/data', before, after), `claimless must be denied ${op} — THE GATE`);
    no(can(null, op, '/cwc/data', before, after), `unauthenticated must be denied ${op}`);
  }
});

t('C13: a role nobody holds grants nothing', () => {
  const before = BASE();
  const after = patch({ jobs: [{ id: 'j1' }, { id: 'j2' }] });
  for (const r of ['contractor', 'readonly', 'superuser']) {
    no(can(r, 'update', '/cwc/data', before, after), `'${r}' must grant nothing`);
    no(can(r, 'read', '/cwc/data', before, after));
  }
});

t('C14: only the owner may create or delete the fat doc', () => {
  for (const r of ['cleaner', 'sales']) {
    no(can(r, 'create', '/cwc/data', {}, BASE()), `${r} must not create cwc/data`);
    no(can(r, 'delete', '/cwc/data', BASE(), {}), `${r} must not delete cwc/data`);
  }
  ok(can('admin', 'delete', '/cwc/data', BASE(), {}));
});

// ═══════════════════════════════════════════════════════════════════════════
// §D — THE OTHER COLLECTIONS
// ═══════════════════════════════════════════════════════════════════════════

t('D1: the plaintext-password document is owner-only, both directly and via the wildcard', () => {
  no(can('cleaner', 'read', '/cwc/crewMembers'), 'crew credentials must not be staff-readable');
  no(can('sales', 'read', '/cwc/crewMembers'));
  ok(can('admin', 'read', '/cwc/crewMembers'));
  // Firestore ORs every matching block. The wildcard must exclude it, or the
  // block above is decoration.
  no(can('cleaner', 'read', '/cwc/{doc}', {}, {}, 'crewMembers'),
    'THE OR TRAP: the wildcard read must exclude crewMembers');
});

t('D2: the /cwc/{doc} wildcard cannot reopen the documents with their own blocks', () => {
  for (const d of ['data', 'quotes', 'crewMembers', 'crewPcts']) {
    no(can('admin', 'write', '/cwc/{doc}', {}, {}, d),
      `THE OR TRAP: wildcard write on '${d}' would OR around its own block`);
  }
  ok(can('admin', 'write', '/cwc/{doc}', {}, {}, 'crewExpenses'), 'a new doc is owner-writable');
  no(can('cleaner', 'write', '/cwc/{doc}', {}, {}, 'crewExpenses'), 'and not crew-writable');
});

t('D3: the legacy pay-rate doc is read-staff, write-owner', () => {
  ok(can('cleaner', 'read', '/cwc/crewPcts'));
  no(can('cleaner', 'write', '/cwc/crewPcts'), 'a cleaner rewriting pay rates must be denied');
  ok(can('admin', 'write', '/cwc/crewPcts'));
});

t('D4: customer share links still open for an anonymous customer', () => {
  ok(can(null, 'get', '/publicShares/{shareId}'), 'every invoice link ever sent depends on this');
  no(can(null, 'list', '/publicShares/{shareId}'), 'anonymous bulk dump of the customer book');
  ok(can('cleaner', 'list', '/publicShares/{shareId}'));
  // Re-minting on markJobDone/markJobPaid is a crew action and must not 403.
  ok(can('cleaner', 'update', '/publicShares/{shareId}'), 'a stale share shows an unpaid invoice as unpaid');
  ok(can('cleaner', 'create', '/publicShares/{shareId}'));
  no(can('cleaner', 'delete', '/publicShares/{shareId}'), 'deleting a share dead-links a customer URL');
});

t('D5: a claimless account loses the collections it used to reach', () => {
  for (const p of ['/cwc/crewPcts', '/leadQuarantine/{leadId}', '/emails/{emailId}', '/threads/{threadId}']) {
    no(can('', 'read', p), `claimless must not read ${p}`);
  }
  no(can('', 'list', '/publicShares/{shareId}'), 'claimless must not list the customer book');
});

t('D6: forged message shapes are refused', () => {
  const block = MATCHES.find((b) => b.path === '/messages/{messageId}');
  ok(block, 'the nested messages block must still exist');
  const cel = block.allows.find((a) => a.ops.includes('create')).cel;
  const ev = (after) => evaluate(cel, { auth: { token: { role: 'cleaner' } }, before: {}, after });
  ok(ev({ direction: 'note' }), 'an internal note is a legitimate client write');
  ok(ev({ direction: 'out', status: 'scheduled' }), 'a future-scheduled send is legitimate');
  no(ev({ direction: 'in', status: 'delivered' }), 'forging an inbound customer message must be denied');
  no(ev({ direction: 'out', status: 'delivered' }), 'forging a delivery receipt must be denied');
  const upd = block.allows.find((a) => a.ops.includes('update'));
  eq(upd.cel.trim(), 'false', 'no client may rewrite a delivery status after the fact');
});

t('D7: the collections that must have NO match block still have none', () => {
  // Both are protected by the default-deny catch-all. A `match` block here
  // would not make anything work — both are written by credentials that
  // bypass rules — it would only open them.
  for (const c of ['staffAccounts', 'shareMigrations', 'passwordResetRequests', 'users']) {
    no(MATCHES.some((b) => b.path.includes(c)),
      `/${c} must NOT have a match block: ` +
      (c === 'staffAccounts' ? 'it is what `repair` re-stamps role claims FROM'
        : c === 'shareMigrations' ? 'it holds the old→new share-id mapping'
        : 'server-written only'));
  }
  const last = MATCHES[MATCHES.length - 1];
  eq(last.path, '/{document=**}', 'the default deny must be last');
  ok(/allow read,\s*write:\s*if false/.test(last.body), 'the catch-all must deny');
});

// ═══════════════════════════════════════════════════════════════════════════
// §E — STORAGE, AND THE SERVER-SIDE HALF OF GATE 3.3
// ═══════════════════════════════════════════════════════════════════════════

t('E1: a client cannot write the inbound-mms scope', () => {
  const S = stripComments(fs.readFileSync(STORAGE_PATH, 'utf8'));
  const fns = parseFunctions(S);
  ok(fns.has('clientScope'), 'storage.rules must still define clientScope()');
  const ev = makeEvaluator(new Map([['clientScope', fns.get('clientScope')]]));
  for (const s of ['jobs', 'clients', 'batches', 'commercial', 'leads', 'quotes']) {
    ok(ev(`clientScope('${s}')`, { auth: null }), `${s} is a client upload scope`);
  }
  no(ev("clientScope('inbound-mms')", { auth: null }),
    'a customer-texted photo is the strongest evidence in the system; ' +
    'a client must not be able to plant or delete one');
});

t('E2: the bucket cannot be walked', () => {
  const S = fs.readFileSync(STORAGE_PATH, 'utf8');
  no(/match\s+\/photos\s*\{/.test(S), 'no rule may match the `photos` root');
  no(/match\s+\/photos\/\{scope\}\s*\{/.test(S), 'no rule may match a whole scope');
  ok(/match\s+\/photos\/\{scope\}\/\{ownerId\}\s*\{/.test(S), 'one record prefix at a time');
});

t('E3: account creation is server-side only — no client SDK path exists', () => {
  // Gate 3.2, and the hole that was found open on this project: Firebase
  // self-signup was ENABLED, so a client-side createUserWithEmailAndPassword
  // against the public API key would have been a public account factory.
  //
  // Matching is on the CALL — `name(` — and lines whose text before the match
  // is a comment are skipped. Both Signup.svelte:191 and onboardingFlags.js:39
  // NAME these functions in prose, specifically to say they must never be
  // called here. A bare substring scan reports the guardrail as the breach.
  const v2 = path.join(ROOT, 'v2', 'src');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name))
      : /\.(js|svelte)$/.test(e.name) ? [path.join(d, e.name)] : []);
  const BANNED = /\b(createUserWithEmailAndPassword|setCustomUserClaims)\s*\(/;
  const offenders = [];
  let scanned = 0;
  for (const f of walk(v2)) {
    scanned++;
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    lines.forEach((line, i) => {
      const m = line.match(BANNED);
      if (!m) return;
      const before = line.slice(0, m.index);
      // `//`, a jsdoc continuation `*`, or an HTML comment ⇒ prose, not code.
      if (/(^|\s)\/\/|^\s*\*|<!--/.test(before)) return;
      offenders.push(`${path.relative(ROOT, f)}:${i + 1}`);
    });
  }
  ok(scanned > 50, `expected to scan the whole client tree, only saw ${scanned} files`);
  eq(offenders, [],
    'no client file may create accounts or set claims against the public API key');
});

t('E4: the burned shared password cannot be re-issued', () => {
  const src = fs.readFileSync(INDEX_PATH, 'utf8');
  ok(/BURNED_PASSWORD_STEMS/.test(src), 'functions/index.js must carry the refusal');
  const m = src.match(/const BURNED_PASSWORD_STEMS\s*=\s*\[([^\]]*)\]/);
  ok(m, 'the stem list must be readable');
  const stems = m[1].match(/"([a-z0-9]+)"/g).map((s) => s.replace(/"/g, ''));
  ok(stems.includes('cwc2026'), 'the live shared password stem must be in the list');
  // Reimplement the normaliser and prove the decorated variants are caught —
  // auth.js's 10-character minimum refuses the bare string by luck, not design.
  const isBurned = (pw) => {
    const flat = String(pw ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
    return !!flat && stems.some((s) => flat.includes(s));
  };
  for (const bad of ['cwc-2026', 'CWC-2026', 'cwc 2026!!', 'Cwc-2026-Duk', 'xxcwc2026xx']) {
    ok(isBurned(bad), `'${bad}' is the shared credential wearing a hat`);
  }
  for (const good of ['tuna-plank-9642', 'correct horse battery', '']) {
    no(isBurned(good), `'${good}' must be accepted`);
  }
});

t('E5: the break-glass secret cannot mint or escalate an account', () => {
  const authSrc = fs.readFileSync(AUTH_PATH, 'utf8');
  const m = authSrc.match(/const BREAKGLASS_ACTIONS\s*=\s*Object\.freeze\(\[([^\]]*)\]\)/);
  ok(m, 'auth.js must declare BREAKGLASS_ACTIONS');
  const actions = m[1].match(/"([a-zA-Z]+)"/g).map((s) => s.replace(/"/g, '')).sort();
  eq(actions, ['adopt', 'repair'],
    'both only ever write a value that is already true; anything else here is an escalation');
  const idx = fs.readFileSync(INDEX_PATH, 'utf8');
  // seedAdmin is the one-shot bootstrap out of the zero-admin dead end. It is
  // safe ONLY because it refuses whenever an active admin already exists.
  ok(/seedFirstAdmin/.test(idx), 'the zero-admin bootstrap path must exist');
  ok(/activeAdmins\.length\s*>\s*0/.test(idx), 'seedAdmin must refuse when an admin exists');
  ok(/caller\.mode\s*!==\s*"breakglass"/.test(idx), 'seedAdmin must be break-glass only');
  no(/ADMIN_ACTIONS[\s\S]{0,200}seedAdmin/.test(authSrc), 'seedAdmin must not join the normal vocabulary');
});

t('E7: the storage role-claim gap is either closed or still declared', () => {
  // Storage is gate 3.4's SECOND door and it is knowingly still open: an
  // account with no role claim is denied all of Firestore but can still read
  // every customer property photo. It was not closed blind because
  // photos.js:194 treats storage/unauthorized as a HARD FAIL that discards the
  // photo — a wrong rule there destroys evidence rather than causing a retry.
  //
  // This test does not demand either outcome. It demands that the gap cannot
  // stop being VISIBLE: close it, or keep saying out loud that it is open.
  // Deleting the note while leaving `isSignedIn()` on "any signed-in account"
  // is the one combination that fails.
  const S = stripComments(fs.readFileSync(STORAGE_PATH, 'utf8'));
  const fns = parseFunctions(S);
  ok(fns.has('isSignedIn'), 'storage.rules must still define isSignedIn()');
  const closed = /role\s*\(\s*\)/.test(fns.get('isSignedIn').cel);
  if (closed) {
    // If a later wave closes it, hold it to the same vocabulary as Firestore.
    // Only the identity helpers are compiled: isImage() and underSizeCap()
    // read `request.resource.contentType` / `.size`, which this compiler does
    // not model and does not need to — they are not role logic.
    const need = new Map();
    for (const n of ['role', 'isSignedIn']) if (fns.has(n)) need.set(n, fns.get(n));
    const ev = makeEvaluator(need);
    no(ev('isSignedIn()', { auth: { token: {} } }), 'a claimless account must not reach the bucket');
    ok(ev('isSignedIn()', { auth: { token: { role: 'cleaner' } } }), 'crew must still upload photos');
    no(ev('isSignedIn()', { auth: null }));
  } else {
    const raw = fs.readFileSync(STORAGE_PATH, 'utf8');
    ok(/DEFERRED 6|THIS IS STILL "ANY SIGNED-IN ACCOUNT"/.test(raw),
      'storage.rules still grants the bucket to any signed-in account and no longer says so — ' +
      'either close the gap or restore the declaration');
    ok(/photos\.js:194|HARD FAIL/.test(raw), 'the reason it is deferred must stay written down');
  }
});

t('E6: the blast radius and the migration order are still in firestore.rules', () => {
  // Gate 0.5: "a rules deploy cannot take the crew offline — blast radius
  // written and read before deploying". If a future edit strips this, the
  // next person deploys blind.
  ok(/BLAST RADIUS/.test(RULES_RAW), 'the blast-radius block must survive edits');
  ok(/ROLLBACK/.test(RULES_RAW), 'the rollback path must be written down');
  ok(/claimMissing/.test(RULES_RAW), 'the go/no-go check must be named');
  ok(/seedAdmin/.test(RULES_RAW), 'the bootstrap dead end must be named');
  ok(/backfill-share-tokens\.mjs/.test(RULES_RAW),
    'the rules must state that they cannot block the share-token backfill');
});

// ═══════════════════════════════════════════════════════════════════════════
console.log('');
for (const f of failures) console.log('  FAIL  ' + f);
console.log(`\n  auth-roles: ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
