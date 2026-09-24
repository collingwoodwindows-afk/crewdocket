#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// route-guards.test.mjs — THE CUSTOMER BOOK STAYS BEHIND A DOOR.
//
// WHAT THIS LOCKS
// Six routes carry the whole customer book between them — every name, phone,
// email and address, the AR ledger with amounts owed, every price ever quoted,
// and every SMS thread. On 2026-08-03 not one of them had a route guard:
//
//   Clients · Leads · Commercial · Comms   → zero role checks of any kind
//   Invoices · Quotes                      → five canManage() calls each, and
//                                            all ten were UI affordances — the
//                                            follow-up radar, empty-state CTAs
//                                            — while the list itself read the
//                                            unscoped store.
//
// Affordance gating is not access control, and that distinction is exactly
// what this suite exists to keep. A future edit can freely move a canManage()
// around inside the markup; it cannot remove the onMount bounce without
// turning this file red.
//
// WHY A SOURCE-READING SUITE AND NOT A RENDER TEST
// The same reason auth-roles.test.mjs reads firestore.rules instead of driving
// the emulator: this repo configures no emulator and no jsdom, so a suite that
// needs one does not run, and a suite that does not run certifies nothing.
// This needs no infrastructure and runs on every commit.
//
// THIS IS A CHROME GATE, NOT THE SECURITY BOUNDARY. The app reads one
// `cwc/data` doc, so the underlying rows are already in every signed-in
// client's memory — firestore.rules is the real boundary and auth-roles.test.mjs
// is what grades it. What these guards fix is the app SHOWING someone a book
// that is not theirs, and shipping them a one-keystroke row into it.
//
// Run:  node v2/scripts/route-guards.test.mjs
// ═══════════════════════════════════════════════════════════════════════════

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const SRC  = path.join(ROOT, 'app', 'src');

let pass = 0, fail = 0;
const failures = [];
function t(name, fn) {
  try { fn(); pass++; }
  catch (e) { fail++; failures.push(name + ' — ' + (e && e.message ? e.message : e)); }
}
function ok(cond, msg) { if (!cond) throw new Error(msg || 'expected true'); }

const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

// The six. Each entry names where a non-manager is sent instead — the guard
// must REDIRECT, never merely return, or the route renders empty and the user
// is stranded on a page with no navigation of its own.
const GUARDED = [
  { file: 'routes/Clients.svelte',    to: '/dashboard' },
  { file: 'routes/Leads.svelte',      to: '/dashboard' },
  { file: 'routes/Commercial.svelte', to: '/dashboard' },
  { file: 'routes/Comms.svelte',      to: '/dashboard' },
  { file: 'routes/Quotes.svelte',     to: '/dashboard' },
  // Invoices sends a cleaner to the money page that IS theirs.
  { file: 'routes/Invoices.svelte',   to: '/my-pay'    }
];

for (const { file, to } of GUARDED) {
  t(`${file}: bounces a non-manager on mount`, () => {
    const raw = read(file);
    ok(/import\s*\{[^}]*\bonMount\b[^}]*\}\s*from\s*'svelte'/.test(raw),
      'onMount is not imported — there is no mount hook to guard in');
    ok(/\bcanManage\b/.test(raw),
      'canManage is not referenced at all');
    // The guard itself: a negated canManage() followed by a navigate() on the
    // same statement. Deliberately tolerant of formatting and of an early
    // `return` after it (Comms needs one — it must bounce BEFORE opening its
    // Firestore listeners), but NOT tolerant of the check existing without a
    // redirect, which is the exact shape Invoices and Quotes already had.
    ok(/if\s*\(\s*!\s*canManage\s*\(\s*\)\s*\)\s*\{?\s*navigate\s*\(/.test(raw),
      'no `if (!canManage()) navigate(...)` guard found — an affordance check ' +
      'is not a route guard');
    ok(raw.includes(`navigate('${to}')`),
      `the guard must send a non-manager to ${to}`);
  });
}

t('the palette does not advertise a door it knows is locked', () => {
  // CommandPalette's exclusion list used to name only /leads /crew /comms, so
  // ⌘K handed a cleaner a one-keystroke row into Clients, Quotes, Invoices and
  // Commercial. The guards above are the real fix; this keeps the two lists
  // agreeing, so a cleaner never learns the app has pages that bounce them.
  const raw = read('lib/CommandPalette.svelte');
  const m = raw.match(/MANAGER_ONLY_PAGES\s*=\s*\[([^\]]*)\]/);
  ok(m, 'MANAGER_ONLY_PAGES is gone — the palette filter has been rewritten');
  const list = m[1];
  for (const p of ['/clients', '/leads', '/quotes', '/invoices', '/commercial', '/comms', '/crew']) {
    ok(list.includes(`'${p}'`), `${p} must stay out of a non-manager's palette`);
  }
});

t('the palette never offers a non-manager an action that lands on /comms', () => {
  // "Manage templates" navigates to /comms as its first act. It sat in the
  // everyone list while this same file deliberately hid /comms — a back door
  // then, and a guaranteed bounce now. It must live only in the manager
  // branch, i.e. after the `if (!isManager) return baseActions;` line.
  const raw = read('lib/CommandPalette.svelte');
  const split = raw.indexOf('if (!isManager) return baseActions;');
  ok(split > 0, 'the non-manager early return is gone — this check cannot locate the two lists');
  const everyone = raw.slice(0, split);
  ok(!/'a:templates'/.test(everyone),
    'the templates action is back in the everyone list, and it navigates to /comms');
});

t('the 404 page does not suggest a route the viewer will be bounced from', () => {
  const raw = read('routes/NotFound.svelte');
  for (const p of ['/comms', '/leads', '/quotes', '/clients', '/invoices', '/commercial']) {
    // Each destination is one object literal; find it and require need:'manage'
    // inside the same one.
    const i = raw.indexOf(`{ path: '${p}'`);
    ok(i > 0, `${p} is no longer in the destination table`);
    const entry = raw.slice(i, raw.indexOf('aliases:', i));
    ok(/need:\s*'manage'/.test(entry),
      `${p} must carry need:'manage' or it is offered to a cleaner who cannot open it`);
  }
});

t('routes cannot mount before the viewer is known', () => {
  // THE INVARIANT EVERY onMount GUARD RESTS ON. canManage() reads
  // store.currentUser; if a route could mount while auth is still resolving,
  // that read is `null`, canManage() returns false, and the guard would bounce
  // the OWNER off his own customer book on every cold boot.
  //
  // It cannot today: App.svelte renders the boot splash while
  // `authState === 'loading'`, the login screen while `'unauthed'`, and only
  // reaches the route component in the third branch — by which point
  // setCurrentUser() has run. That ordering is load-bearing for all six guards
  // and for the two that shipped before them (Crew, Contractors), so it is
  // asserted rather than assumed.
  const raw = fs.readFileSync(path.join(SRC, 'App.svelte'), 'utf8');
  const loadingAt  = raw.indexOf("authState === 'loading'");
  const unauthedAt = raw.indexOf("authState === 'unauthed'");
  const pageAt     = raw.indexOf('<PageComponent />');
  ok(loadingAt  > 0, 'App.svelte no longer branches on a loading auth state');
  ok(unauthedAt > 0, 'App.svelte no longer branches on an unauthed viewer');
  ok(pageAt > loadingAt && pageAt > unauthedAt,
    'the route component now renders before auth has resolved — every ' +
    'onMount role guard will bounce a legitimate manager on cold boot');
});

t('the guard helper still means what these routes assume it means', () => {
  // Every guard above delegates to ONE function. If canManage() ever starts
  // returning true for a cleaner, six routes open at once and nothing else in
  // this suite would notice — so its contract is asserted here, at the single
  // point of failure.
  const raw = fs.readFileSync(path.join(SRC, 'lib', 'store.svelte.js'), 'utf8');
  const i = raw.indexOf('export function canManage()');
  ok(i > 0, 'canManage() is gone from store.svelte.js');
  const body = raw.slice(i, i + 700);
  ok(/role\s*===\s*'admin'/.test(body) && /role\s*===\s*'owner'/.test(body),
    'canManage no longer admits admin/owner');
  ok(/viewAsOverride/.test(body),
    'canManage no longer drops to scoped view while impersonating — an owner ' +
    'viewing as a cleaner would keep the whole book on screen');
  ok(/role\s*===\s*'sales'/.test(body),
    'canManage no longer admits sales — Ian would be bounced off six routes ' +
    'he works in every day');
});

// ═══════════════════════════════════════════════════════════════════════════
console.log('');
for (const f of failures) console.log('  FAIL  ' + f);
console.log(`\n  route-guards: ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
