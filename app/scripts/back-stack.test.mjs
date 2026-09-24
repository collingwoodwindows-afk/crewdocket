#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// back-stack.test.mjs — ONE BACK PRESS CLOSES ONE LAYER.
//
// WHAT THIS LOCKS
// Three owners park synthetic history entries in this app and they all fire on
// the same popstate:
//
//   drills.svelte.js  the drill back-stop      (state: cwcDrillStop)
//   Modal.svelte      the overlay kernel       (state: cwcSheet)
//   routes/Comms      the conversation pane    (state: cwcComms)
//
// Before the elevate program the kernel STOOD DOWN whenever a foreign marker
// was the current entry, so a sheet opened over a drill (an ActionMenu, the
// payout sheet, the cash picker, a confirm) had no entry of its own. The
// hardware Back then popped the DRILL's stop: the record was unmounted out
// from under the sheet the user was looking at. And a drill opened from a
// conversation carried Comms' marker into its own stop, so one press closed
// the drill AND the conversation.
//
// The contract now:
//   1. The kernel's entry STACKS above whatever is standing.
//   2. The router treats "we landed ON the drill stop" as "a layer above the
//      drill was popped" and leaves the drill open.
//   3. A drill's stop never carries the kernel's cwcSheet marker.
//   4. drills.svelte.js publishes drillConsumedBack() — a TIMESTAMP, because
//      the router's listener always runs before Comms' and a flag cleared on
//      a microtask is gone before the second owner can read it.
//
// WHY THIS SUITE RUNS THE REAL CODE
// The rules above are behaviour, not vocabulary: a source grep would pass on
// a file that spells the words and gets the order wrong. So the kernel's
// module script, the drill back-stop's functions and the router's popstate
// handler are READ OFF DISK and evaluated against a stubbed history — the
// same functions the app ships, driven by real Back presses. The Comms half
// (its two guard lines) is owned by another scope and is MODELLED here from
// the contract, and labelled where it is.
//
// Run:  node v2/scripts/back-stack.test.mjs
// ═══════════════════════════════════════════════════════════════════════════

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const SRC  = path.join(ROOT, 'app', 'src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

let pass = 0, fail = 0;
const failures = [];
function t(name, fn) {
  try { fn(); pass++; }
  catch (e) { fail++; failures.push(name + ' — ' + (e && e.message ? e.message : e)); }
}
function ok(cond, msg) { if (!cond) throw new Error(msg || 'expected true'); }
function eq(a, b, msg) {
  if (a !== b) throw new Error((msg || 'mismatch') + ': got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b));
}

// ─── Source surgery ────────────────────────────────────────────────────────
// Pull one named function, braces balanced, out of a file. Line comments are
// blanked for the COUNTING pass only — the text handed back is verbatim.
function fnSource(src, name) {
  const sig = new RegExp('(?:export\\s+)?function\\s+' + name + '\\s*\\(', 'm');
  const m = sig.exec(src);
  if (!m) throw new Error('function ' + name + ' not found');
  const start = m.index;
  let i = src.indexOf('{', start + m[0].length - 1);
  if (i < 0) throw new Error('no body for ' + name);
  const counting = src.replace(/\/\/[^\n]*/g, (s) => ' '.repeat(s.length));
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    const c = counting[j];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return src.slice(start, j + 1).replace(/^export\s+/, '');
    }
  }
  throw new Error('unbalanced body for ' + name);
}

const modalSrc  = read('lib/Modal.svelte');
const drillsSrc = read('lib/drills.svelte.js');
const routerSrc = read('lib/router.svelte.js');
const shellSrc  = read('lib/Shell.svelte');

// Every layer in the sheet family: the kernel, the two other sheets built
// straight on it, and the three pickers that carry their own copy of the
// sheet vocabulary. One gesture, one set of timings, one grabber law.
const SHEET_FILES = ['lib/Modal.svelte', 'lib/ActionMenu.svelte', 'lib/Shell.svelte',
                     'lib/PayoutModal.svelte', 'lib/QuickScheduleModal.svelte',
                     'lib/CashCollectorPicker.svelte'];

// ─── The stubbed browser ───────────────────────────────────────────────────
const HOME = 'http://x/#/jobs';
// '#/jobs' or 'http://x/#/jobs?j=1' -> '/jobs'
function pathOf(url) {
  const h = String(url || '');
  const raw = h.slice(h.indexOf('#') + 1).split('?')[0];
  return '/' + raw.split('/').filter(Boolean).join('/');
}

function makeWorld() {
  const stack = [{ state: null, url: HOME }];
  let i = 0;
  const listeners = [];   // in registration order, exactly like the app
  const history = {
    get state() { return stack[i].state; },
    pushState(s, _t, u) {
      stack.splice(i + 1);
      stack.push({ state: s, url: u || stack[i].url });
      i = stack.length - 1;
    },
    replaceState(s, _t, u) { stack[i] = { state: s, url: u || stack[i].url }; },
    back() {
      if (i === 0) { world.leftThePage = true; return; }
      i--;
      for (const fn of listeners.slice()) fn({ state: stack[i].state });
    }
  };
  const world = {
    history,
    leftThePage: false,
    depth: () => i,
    url: () => stack[i].url,
    entries: () => stack.map((e) => e.state),
    onPopState: (fn) => listeners.push(fn),
    press: () => history.back(),
    window: {
      matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
      addEventListener(type, fn) { if (type === 'popstate') listeners.push(fn); },
      removeEventListener() {},
      scrollY: 0,
      scrollTo() {}
    },
    document: {
      body: { classList: { toggle() {} } },
      documentElement: { style: {}, scrollTop: 0 }
    },
    location: {
      get href() { return stack[i].url; },
      get hash() { const u = stack[i].url; return u.slice(u.indexOf('#')); },
      set hash(v) { history.pushState(null, '', v); }
    }
  };
  return world;
}

// The overlay kernel, run as itself: module script off disk, imports stripped
// (nothing the back contract touches lives in them), exports unwrapped.
function loadKernel(world) {
  const mod = modalSrc.match(/<script module>([\s\S]*?)<\/script>/);
  if (!mod) throw new Error('Modal.svelte has no module script');
  const body = mod[1]
    .replace(/^\s*import[^\n]*\n/gm, '')
    .replace(/^(\s*)export\s+/gm, '$1');
  const make = new Function(
    'window', 'document', 'history', 'navigator', 'setTimeout', 'clearTimeout', 'queueMicrotask',
    body + '\nreturn { acquireSheet, isTopSheet };'
  );
  return make(
    world.window, world.document, world.history, {},
    () => 0, () => {}, (fn) => fn()
  );
}

// The drill back-stop, run as itself. Only the module-level bookkeeping it
// shares with the rest of drills.svelte.js is stubbed.
function loadDrillStop(world, clock) {
  const names = ['armBackStop', 'releaseBackStop', 'markSelfPop', 'consumeDrillSelfPop',
                 'backStopEngaged', 'closeDrillsFromBack', 'closeAllDrills', 'drillConsumedBack'];
  const body = names.map((n) => fnSource(drillsSrc, n)).join('\n\n');
  const make = new Function(
    'history', 'location', 'setTimeout', 'clearTimeout', 'Date', 'hooks',
    'let backStopArmed = false, selfPopPending = false, selfPopTimer = null, backConsumedAt = 0;\n' +
    'const anyDrillOpen = () => hooks.open;\n' +
    'const closeAllExcept = () => { hooks.open = false; };\n' +
    'const clearWatch = () => {};\n' +
    body +
    '\nreturn { armBackStop, releaseBackStop, consumeDrillSelfPop, backStopEngaged,' +
    ' closeDrillsFromBack, closeAllDrills, drillConsumedBack };'
  );
  const hooks = { open: false };
  const api = make(
    world.history, world.location,
    () => 0, () => {},
    { now: () => clock.t },
    hooks
  );
  api.hooks = hooks;
  return api;
}

// The router's own `update`, in miniature: read the entry we are standing on
// and close every drill when the PAGE changed. Shared by the popstate handler
// and by navigate(), because the seam between those two is where the entry
// bookkeeping is decided.
function makeUpdate(world, drill, route, seen) {
  return () => {
    seen.updates++;
    const next = pathOf(world.url());
    if (next === route.pathname) return;
    route.pathname = next;
    drill.closeAllDrills();
  };
}

// The router's popstate handler, run as itself, wired to the REAL drill stop.
function loadRouterPop(world, drill, route, seen, update) {
  const src = fnSource(routerSrc, 'onPopState');
  const make = new Function(
    'history', 'consumeDrillSelfPop', 'backStopEngaged', 'closeDrillsFromBack',
    'stripDrillQuery', 'update', 'parse', 'route',
    src + '\nreturn onPopState;'
  );
  return make(
    world.history, drill.consumeDrillSelfPop, drill.backStopEngaged, drill.closeDrillsFromBack,
    () => { seen.stripped++; }, update, () => ({ pathname: pathOf(world.url()) }), route
  );
}

// navigate(), run as itself. A link tapped from inside a drill goes through
// here, and on a phone the entry it consumes is the overlay kernel's, not the
// drill's — the kernel stacks above the stop.
function loadNavigate(world, drill, route, update) {
  const src = fnSource(routerSrc, 'navigate');
  const make = new Function(
    'history', 'location', 'backStopEngaged', 'targetPathname', 'toHash', 'route', 'update',
    src + '\nreturn navigate;'
  );
  return make(
    world.history, world.location, drill.backStopEngaged,
    (to) => pathOf('#' + String(to)), (to) => '#' + String(to), route, update
  );
}

// One assembled app: router listener first (module load), Comms second
// (onMount), the kernel third (first sheet open) — the order the browser
// actually calls them in.
function boot() {
  const world = makeWorld();
  const clock = { t: 1_000_000 };
  const drill = loadDrillStop(world, clock);
  const route = { pathname: '/jobs' };
  const seen = { updates: 0, stripped: 0 };
  const update = makeUpdate(world, drill, route, seen);
  const navigate = loadNavigate(world, drill, route, update);
  world.onPopState(loadRouterPop(world, drill, route, seen, update));
  const convo = { open: false };
  // MODELLED — routes/Comms.svelte's two guard lines are another scope's
  // duty. This is the contract they owe, verbatim in behaviour.
  world.onPopState(() => {
    if (drill.drillConsumedBack()) return;
    if (world.history.state && world.history.state.cwcComms) return;
    if (convo.open) convo.open = false;
  });
  const kernel = loadKernel(world);
  return { world, clock, drill, kernel, convo, seen, route, navigate };
}

// ─── Behaviour ─────────────────────────────────────────────────────────────

t('drill -> sheet -> Back closes the sheet and leaves the drill open', () => {
  const app = boot();
  app.drill.hooks.open = true;
  app.drill.armBackStop();
  let sheetOpen = true;
  const layer = app.kernel.acquireSheet({ onBack: () => { sheetOpen = false; } });
  eq(app.world.entries().length, 3, 'the kernel entry stacks above the drill stop');
  app.world.press();
  eq(sheetOpen, false, 'the sheet took the press');
  eq(app.drill.hooks.open, true, 'the drill is still open');
  eq(app.world.leftThePage, false, 'nobody walked off the page');
  layer.release();
  eq(app.drill.hooks.open, true, 'releasing the spent layer does not disturb the drill');
});

t('conversation -> drill -> Back closes the drill and leaves the conversation', () => {
  const app = boot();
  app.convo.open = true;
  app.world.history.pushState({ cwcComms: true });
  app.drill.hooks.open = true;
  app.drill.armBackStop();
  app.world.press();
  eq(app.drill.hooks.open, false, 'the drill took the press');
  eq(app.convo.open, true, 'the conversation survived it');
});

t("a drill's stop never carries the kernel's marker", () => {
  const app = boot();
  let sheetOpen = true;
  const layer = app.kernel.acquireSheet({ onBack: () => { sheetOpen = false; } });
  // A drill opened from inside the sheet (an ActionMenu row).
  app.drill.hooks.open = true;
  app.drill.armBackStop();
  const top = app.world.entries()[app.world.depth()];
  ok(top && top.cwcDrillStop, 'the stop is the current entry');
  ok(!('cwcSheet' in top), 'cwcSheet was stripped, not spread');
  layer.release();
  eq(sheetOpen, true, 'releasing a buried layer does not fire its onBack');
});

t('x-closing a sheet over a drill leaves the drill open', () => {
  const app = boot();
  app.drill.hooks.open = true;
  app.drill.armBackStop();
  let sheetOpen = true;
  const layer = app.kernel.acquireSheet({ onBack: () => { sheetOpen = false; } });
  // The × path: the layer releases, and the kernel rewinds its own entry.
  sheetOpen = false;
  layer.release();
  eq(app.drill.hooks.open, true, 'the self-rewind must not close the drill');
  eq(app.world.leftThePage, false, 'and must not walk off the page');
  const top = app.world.entries()[app.world.depth()];
  ok(top && top.cwcDrillStop, 'we are back on the drill stop, ready for the next press');
});

t('a drill rewinding UNDER a live sheet never eats the kernel entry', () => {
  // Teardown order is not the drill's to choose. On an × the sheet's cleanup
  // and the drill's back-stop balance both run; if the drill's runs FIRST the
  // entry on top is the kernel's, and a blind history.back() would pop it —
  // firing its onBack on a sheet already closing and leaving the stop behind
  // regardless. The stop must recognise a foreign entry and stand still.
  const app = boot();
  app.drill.hooks.open = true;
  app.drill.armBackStop();
  let sheetOpen = true;
  const layer = app.kernel.acquireSheet({ onBack: () => { sheetOpen = false; } });
  const before = app.world.depth();
  app.drill.hooks.open = false;
  app.drill.releaseBackStop();
  eq(app.world.depth(), before, 'the stop popped nothing that was not its own');
  const top = app.world.entries()[app.world.depth()];
  ok(top && top.cwcSheet, "the kernel's entry is still the one standing");
  eq(sheetOpen, true, "and the kernel's onBack was never fired for it");
  // The kernel then rewinds its own, exactly as it would have.
  sheetOpen = false;
  layer.release();
  eq(app.world.depth(), before - 1, 'the kernel popped exactly one entry, its own');
  eq(app.world.leftThePage, false, 'nobody walked off the page');
});

t('a drill rewinding on its OWN entry still balances it', () => {
  const app = boot();
  app.drill.hooks.open = true;
  app.drill.armBackStop();
  const deep = app.world.depth();
  app.drill.hooks.open = false;
  app.drill.releaseBackStop();
  eq(app.world.depth(), deep - 1, 'the stop rewound itself');
  eq(app.world.leftThePage, false, 'and stopped there');
});

t('the drill stop still answers the next Back after a sheet came and went', () => {
  const app = boot();
  app.drill.hooks.open = true;
  app.drill.armBackStop();
  const layer = app.kernel.acquireSheet({ onBack: () => {} });
  layer.release();
  app.world.press();
  eq(app.drill.hooks.open, false, 'the second press closes the drill');
  eq(app.world.leftThePage, false, 'still on the page');
});

t('a plain sheet with no drill under it takes its own Back', () => {
  const app = boot();
  let sheetOpen = true;
  app.kernel.acquireSheet({ onBack: () => { sheetOpen = false; } });
  app.world.press();
  eq(sheetOpen, false, 'the sheet closed');
  eq(app.world.leftThePage, false, 'and the page stayed');
});

t('a link tapped inside a drill lands on the new page and STAYS there', () => {
  // The kernel's entry sits ON TOP of the drill stop, so the entry navigate()
  // consumes when it leaves a drilled page is the KERNEL's, not the drill's.
  // Leave the cwcSheet marker on that entry and the kernel reads it back as
  // "my entry is still standing", rewinds it when the sheet closes, and the
  // page the user asked for is undone under them.
  const app = boot();
  app.drill.hooks.open = true;
  app.drill.armBackStop();
  const layer = app.kernel.acquireSheet({ onBack: () => {} });
  app.navigate('/settings');
  eq(app.route.pathname, '/settings', 'the navigation landed');
  eq(app.drill.hooks.open, false, 'and the page change closed the drill');
  layer.release();                       // the sheet goes with the page
  eq(app.route.pathname, '/settings', 'and nothing rewound it back to /jobs');
  eq(pathOf(app.world.url()), '/settings', 'the URL agrees');
  eq(app.world.leftThePage, false, 'nobody walked off the app');
});

t('drillConsumedBack() is true for 300ms and no longer', () => {
  const app = boot();
  app.drill.hooks.open = true;
  eq(app.drill.drillConsumedBack(), false, 'nothing consumed yet');
  app.drill.closeDrillsFromBack();
  eq(app.drill.drillConsumedBack(), true, 'true immediately after');
  app.clock.t += 299;
  eq(app.drill.drillConsumedBack(), true, 'still true inside the window');
  app.clock.t += 2;
  eq(app.drill.drillConsumedBack(), false, 'false once the window passes');
});

t('a navigation close (closeAllDrills) does not claim the next Back', () => {
  const app = boot();
  app.drill.hooks.open = true;
  app.drill.armBackStop();
  app.drill.closeAllDrills();
  eq(app.drill.drillConsumedBack(), false, 'only a Back press sets the stamp');
});

// ─── The wiring the behaviour rests on ─────────────────────────────────────

t('the kernel no longer stands down for a foreign entry', () => {
  ok(!/foreignEntryStanding/.test(modalSrc), 'the foreign-entry bail is gone');
  ok(/function armBackEntry\(\)[\s\S]{0,220}backContractWanted\(\)/.test(modalSrc),
     'armBackEntry still gates on the touch-device check');
});

t('both entry owners rewind on the same rule: only what is mine', () => {
  const kernel = fnSource(modalSrc, 'releaseBackEntry');
  const stop = fnSource(drillsSrc, 'releaseBackStop');
  ok(/history\.state/.test(kernel) && /cwcSheet === entrySeq/.test(kernel),
     'the kernel checks the standing entry before rewinding');
  ok(/history\.state/.test(stop) && /cwcDrillStop/.test(stop),
     'the drill stop does not mirror that check');
  ok(stop.indexOf('cwcDrillStop') < stop.indexOf('history.back()'),
     'the drill stop reads the entry BEFORE it pops');
});

t('the router hands a landing on the drill stop back to the layer above', () => {
  const pop = fnSource(routerSrc, 'onPopState');
  const iSelf = pop.indexOf('consumeDrillSelfPop');
  const iStop = pop.indexOf('cwcDrillStop');
  const iClose = pop.indexOf('closeDrillsFromBack');
  ok(iSelf > -1 && iStop > iSelf, 'the drill-stop check follows the self-pop check');
  ok(iClose > iStop, 'and comes BEFORE the drill is closed');
});

t('every sheet in the kernel family joins the back contract', () => {
  const wants = [
    ['lib/Modal.svelte', /acquireSheet\(\{[^}]*onBack: close/],
    ['lib/Shell.svelte', /acquireSheet\(\{ onBack: closeMore \}\)/],
    ['lib/PayoutModal.svelte', /acquireSheet\(\{ onBack: cancel \}\)/],
    ['lib/QuickScheduleModal.svelte', /acquireSheet\(\{ onBack: cancel \}\)/],
    ['lib/CashCollectorPicker.svelte', /acquireSheet\(\{ onBack: cancel \}\)/],
    ['lib/ActionMenu.svelte', /onBack: sheet \?/]
  ];
  for (const [rel, re] of wants) {
    ok(re.test(read(rel)), rel + ' does not pass onBack to acquireSheet');
  }
});

t('the more-sheet is the only phone door to five pages, and it is covered', () => {
  ok(/acquireSheet\(\{ onBack: closeMore \}\)/.test(shellSrc), 'Shell registers with onBack');
  ok(/function closeMore\(\) \{ moreOpen = false; \}/.test(shellSrc), 'closeMore is what the scrim runs');
});

// ─── The gesture the grabbers promise ──────────────────────────────────────

t('one drag gesture, exported from the kernel', () => {
  ok(/export function sheetDrag\(node, params/.test(modalSrc), 'sheetDrag is a kernel export');
  for (const rel of SHEET_FILES) {
    ok(/use:sheetDrag=/.test(read(rel)), rel + ' does not use the gesture');
  }
});

t('no layer paints a grabber it cannot drag', () => {
  // Every ::after handle in the sheet family sits behind BOTH conditions the
  // kernel tests before it lets a finger take the panel: a touch pointer and
  // sheet territory.
  const grabbers = [
    ['lib/Modal.svelte', '@media (max-width: 720px) and (hover: none)', '.modal::after'],
    ['lib/ActionMenu.svelte', '@media (max-width: 720px) and (hover: none)', '.am-menu::after'],
    ['lib/Shell.svelte', '@media (max-width: 960px) and (hover: none)', '.more-sheet::after'],
    ['lib/PayoutModal.svelte', '@media (max-width: 720px) and (hover: none)', '.po-modal::after'],
    ['lib/QuickScheduleModal.svelte', '@media (max-width: 720px) and (hover: none)', '.qs-modal::after'],
    ['lib/CashCollectorPicker.svelte', '@media (max-width: 720px) and (hover: none)', '.ccp-modal::after']
  ];
  for (const [rel, mq, sel] of grabbers) {
    const src = read(rel);
    const at = src.indexOf(mq);
    ok(at > -1, rel + ' has no touch-gated sheet block');
    const after = src.slice(at, at + 2400);
    ok(after.includes(sel), rel + ' paints no grabber inside its gated block');
    // And the handle is painted NOWHERE ELSE: one base rule, one live
    // readout, both behind the same two conditions the gesture tests.
    eq((src.match(new RegExp(sel.replace('.', '\.') + '(?!\w)', 'g')) || []).length, 1,
       rel + ' paints its grabber outside the touch-gated block');
  }
  // And the honest-grabber rule is the ONLY place a handle is painted.
  const am = read('lib/ActionMenu.svelte');
  const handles = am.match(/\.am-menu::after/g) || [];
  eq(handles.length, 1, 'ActionMenu paints exactly one grabber');
});

t('the release physics and the haptic grammar each live in one place', () => {
  const motion = read('lib/motion.js');
  const haptics = read('lib/haptics.js');
  ok(/export function releaseMs\(remainingPx, vx\)/.test(motion), 'motion.js exports releaseMs');
  ok(/HAPTIC = Object\.freeze\(\{ cross: 8, commit: 10, hold: 12 \}\)/.test(haptics), 'the three ticks');
  ok(/export function haptic\(ms\)/.test(haptics), 'haptics.js exports haptic');
  ok(!/function buzz\(/.test(modalSrc), 'the kernel keeps no private copy');
  ok(/releaseMs\(d\.h - d\.y, d\.vy\)/.test(modalSrc), 'a released sheet exits on its own velocity');
  ok(/--exit-ms/.test(modalSrc), 'and the exit rules read it');
  for (const rel of ['lib/ConfirmInline.svelte', 'lib/ActionMenu.svelte']) {
    ok(/haptic\(HAPTIC\.commit\)/.test(read(rel)), rel + ' never ticks on commit');
  }
});

t('sheet timings are tokens with fallbacks, not literals', () => {
  for (const rel of SHEET_FILES) {
    const src = read(rel);
    const css = src.slice(src.indexOf('<style>') > -1 ? src.indexOf('<style>') : 0);
    ok(/var\(--d-sheet-in, 500ms\)/.test(css), rel + ' has no tokenised sheet entrance');
    ok(!/animation:\s*\w+ 500ms/.test(css), rel + ' still carries a raw 500ms entrance');
    ok(!/animation:\s*\w+ 280ms var\(--ease-drawer\)/.test(css), rel + ' still carries a raw 280ms sheet exit');
  }
});

t('every sheet exit reads the release velocity, not a fixed timer', () => {
  // releaseMs stamps --exit-ms on the panel and the scrim at commit and the
  // exit ghost inherits it through the clone. A layer whose exit rule does
  // not read it finishes on a fixed timer no matter how the finger let go.
  for (const rel of SHEET_FILES) {
    ok(/var\(--exit-ms,/.test(read(rel)), rel + ' exits on a fixed timer after a thrown release');
  }
});

t('the phone drill sheet is LIFTED by the keyboard, not only shortened', () => {
  ok(/margin-bottom: var\(--comms-kb, 0px\)/.test(modalSrc),
     'the drill sheet does not clear the on-screen keyboard');
  ok(!/shortens it from the TOP/.test(modalSrc), 'the old comment still claims otherwise');
});

t('the kernel no longer promises a ghost Close in every drill footer', () => {
  ok(!/A7/.test(modalSrc), 'stale contract label still in the kernel prose');
  ok(!/ghost Close/.test(modalSrc), 'the kernel still describes a control the drills are dropping');
});

// ─── Report ────────────────────────────────────────────────────────────────
const line = '─'.repeat(74);
console.log('\n' + line);
console.log('  back-stack: ' + pass + ' passed, ' + fail + ' failed');
if (fail) {
  console.log(line);
  for (const f of failures) console.log('  FAIL  ' + f);
}
console.log(line);
console.log('MOBILE: UNVERIFIED-ON-DEVICE. A stubbed history is not a phone —');
console.log('the hardware Back gesture, the edge swipe and the drag itself still');
console.log('have to be walked on a real handset.');
console.log(line + '\n');
process.exit(fail ? 1 : 0);
