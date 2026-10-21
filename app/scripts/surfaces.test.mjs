#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// surfaces.test.mjs — THE FIVE SCREENS AN OPERATOR LIVES IN ALL DAY.
//
// Dashboard · Jobs · Clients · Calendar · Crew. Between them they are where
// the whole working day happens, and they are edited more often than anything
// else in the repo — which is exactly why the rules they hold are the ones
// most likely to be quietly undone by the next well-meaning change.
//
// WHAT THIS LOCKS, AND WHY EACH RULE EXISTS
//
//  1. NOTHING MOVES UNDER THE CURSOR. A `:hover` rule that puts a `transform`
//     on the element being hovered makes a row jump out from under the
//     pointer. It is worse on touch, where there is no hover at all until the
//     finger lands: the tap fires :hover, the row hops, and the press
//     completes on its neighbour. Clients.svelte carried exactly this on its
//     top-relationship cards (`transform: translateY(-1px)`).
//     ONE SANCTIONED EXCEPTION: an affordance may move INSIDE a still row.
//
//  2. ZERO CHARTS. The owner's standing verdict on axis-less squiggles. Every
//     trace, ring, donut and sparkline has been removed from these five files
//     across several passes; this makes the removal stick, and it also catches
//     the ghost that survives a chart — the bucket loop that keeps running to
//     feed a component nobody renders any more.
//
//  3. THE LISTS REMEMBER. Every route here is lazily mounted, so leaving the
//     page destroys its component state. Without lib/viewMemory.js a round
//     trip to a drill and back resets the filter, the sort, the role tab, the
//     statement period and — on the calendar — the DATE you were reasoning
//     about. This asserts each surface is wired to the module.
//
//  4. YOU CAN SEE WHERE YOU WERE. `drills`/`lastOpened` mark the row whose
//     sheet is up and the row whose sheet you just closed. A list that loses
//     your place on every close is the highest-frequency irritation there is.
//
//  5. SELECTED STATE IS NOT A COLOUR. Every filter/sort/tab group exposes
//     `aria-pressed`, and none of them claims to be a `tablist` — a `tablist`
//     with no `tabpanel`, no `aria-controls` and no roving focus promises a
//     widget the page does not implement.
//
//  6. NO OPERATOR'S PEOPLE ARE COMPILED IN. This ships to other businesses.
//     A tenant's crew page must never be seeded with the first names of the
//     crew at the business that happens to have been built first.
//
// WHY A SOURCE-READING SUITE. Same reason as route-guards.test.mjs: this repo
// configures no jsdom and no browser, so a suite that needs one does not run,
// and a suite that does not run certifies nothing. This needs no
// infrastructure and runs on every commit.
//
// Run:  node v2/scripts/surfaces.test.mjs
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

const SURFACES = [
  'routes/Dashboard.svelte',
  'routes/Jobs.svelte',
  'routes/Clients.svelte',
  'routes/Calendar.svelte',
  'routes/Crew.svelte'
];
const SOURCES = new Map(SURFACES.map(f => [f, read(f)]));

// Strip /* … */ so a rule that is DESCRIBED in a comment ("the 1px hover lift
// is deliberately not part of it") can never be mistaken for a rule that is
// declared. Several of these files carry long prose blocks quoting the exact
// CSS they removed, which is precisely the shape that fools a naive grep.
function stripBlockComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ');
}
// …plus <!-- … --> for the markup half and whole-line `//` for the script.
//
// THE `//` STRIP IS NOT OPTIONAL AND IT IS THE WHOLE REASON THIS HELPER
// EXISTS. These files document what they REMOVED, at length and by name —
// "the 14-day booking trace used to live here", "the commission sparkline",
// "KNOWN_CLEANERS = ['duk', …]". Every one of those sentences is the exact
// string this suite searches for, so a naive grep reports a violation that is
// in fact the record of its own fix, and the next author deletes a good
// comment to make a test go green.
// Only whole-line comments are stripped (optional leading whitespace, then
// `//`), never a trailing `//` — that keeps a `https://…` inside a string
// safe, and a rule hidden behind code on the same line as a comment is not a
// shape that occurs here.
function stripLineComments(src) {
  return src.replace(/^[ \t]*\/\/.*$/gm, ' ');
}
function stripAll(src) {
  return stripLineComments(stripBlockComments(src)).replace(/<!--[\s\S]*?-->/g, ' ');
}

// ═══ 1 · NOTHING MOVES UNDER THE CURSOR ═════════════════════════════════════
//
// Walk every rule whose selector contains `:hover` and read its declaration
// block. A `transform` in there is a finding UNLESS the selector's subject is
// a DESCENDANT of the hovered element — `.job:hover .r-go` moves a chevron
// inside a row that itself stays put, which is the sanctioned affordance.
// The test for "is it the hovered element itself" is whether the selector ends
// at the :hover (optionally followed by more of the same compound, e.g.
// `.rel-card.vip:hover`), with no descendant/child step after it.
const HOVER_RULE = /([^{}]*:hover[^{}]*)\{([^{}]*)\}/g;

// Pulled out of the loop so the detector itself can be graded (below). A rule
// this suite depends on is only as good as the matcher behind it, and this one
// has a real exception to get right — a detector that quietly stops
// discriminating passes every file forever and certifies nothing.
function hoverSelfMovers(css) {
  const offenders = [];
  let m;
  HOVER_RULE.lastIndex = 0;
  while ((m = HOVER_RULE.exec(css))) {
    const selector = m[1].trim();
    const body = m[2];
    // `transform:` as a PROPERTY only. Not `text-transform:` (a different
    // property, used legitimately all over these files) and not the word
    // `transform` appearing inside a `transition:` list, which declares an
    // animation and moves nothing on its own.
    if (!/(^|[;{\s])transform\s*:/.test(body)) continue;
    const movesItself = selector.split(',').some(sel => {
      const s = sel.trim();
      if (!s.includes(':hover')) return false;
      // Everything after the LAST :hover in this selector. A combinator in
      // there — descendant, child, adjacent or general sibling — means the
      // subject is something INSIDE (or beside) the hovered element, which
      // is the sanctioned affordance.
      //
      // TRAILING whitespace only. Trimming both ends here was a real bug:
      // the descendant combinator IS a leading space, so `.job:hover .r-go`
      // trimmed down to `.r-go`, tested clean of combinators, and got
      // reported as an element moving itself. The suite was green anyway
      // because the one descendant transform in these files had already been
      // removed — i.e. the exception branch was never exercised by real
      // input, and the bug would have surfaced as a false failure the first
      // time somebody legitimately nudged a chevron.
      const tail = s.slice(s.lastIndexOf(':hover') + ':hover'.length).replace(/\s+$/, '');
      return !/[\s>+~]/.test(tail);
    });
    if (movesItself) offenders.push(selector.replace(/\s+/g, ' '));
  }
  return offenders;
}

t('the hover detector discriminates before it is trusted', () => {
  // Both directions, on synthetic CSS, every run. The MUST-PASS half is the
  // half that matters: without it the detector could degrade into "flag every
  // transform near a :hover" and this file would still be green, while quietly
  // outlawing the one motion the design language does allow.
  const CASES = [
    ['bare hovered element',          '.rel-card:hover { transform: translateY(-1px); }',                 1],
    ['compound hovered element',      '.rel-card.vip:hover { transform: scale(1.02); }',                  1],
    ['trailing space before brace',   '.card:hover  { transform: translateY(-2px); }',                    1],
    ['one bad selector in a group',   '.a:hover .kid, .b:hover { transform: translateY(-1px); }',         1],
    ['nested in a media query',       '@media (hover: hover) { .x:hover { transform: translateY(-1px); } }', 1],
    ['descendant affordance',         '.job:hover .r-go { transform: translateX(2px); }',                 0],
    ['child affordance',              '.row:hover > .chev { transform: translateX(2px); }',               0],
    ['sibling affordance',            '.row:hover ~ .chev { transform: translateX(2px); }',               0],
    ['text-transform is not it',      '.pill:hover { text-transform: none; }',                            0],
    ['transform inside a transition', '.x:hover { transition: transform 1ms; color: red; }',              0],
    ['hover with no transform',       '.job:hover { background: rgba(255,255,255,0.04); }',               0]
  ];
  for (const [label, css, want] of CASES) {
    const got = hoverSelfMovers(css).length;
    ok(got === want,
      `detector broken on "${label}": flagged ${got}, expected ${want}`);
  }
});

for (const [file, raw] of SOURCES) {
  t(`${file}: no :hover rule transforms the element it is hovering`, () => {
    const offenders = hoverSelfMovers(stripBlockComments(raw));
    ok(offenders.length === 0,
      'a hovered element moves itself — the row jumps out from under the ' +
      'pointer, and on touch the tap lands on its neighbour: ' + offenders.join(' | '));
  });
}

t('the sanctioned exception is still an affordance moving inside a still row', () => {
  // Guard the guard. If Jobs' chevron nudge is ever deleted the rule above
  // still passes vacuously, and the next author has no way to know a
  // descendant transform was ever allowed. This asserts the shape survives:
  // the ROW's own hover carries no transform, only a flat fill.
  const css = stripBlockComments(SOURCES.get('routes/Jobs.svelte'));
  const rowHover = /\.job:hover\s*\{([^}]*)\}/.exec(css);
  ok(rowHover, '.job:hover is gone from Jobs.svelte');
  ok(!/(^|[;{\s])transform\s*:/.test(rowHover[1]),
    'the dispatch ROW now moves on hover — only an affordance inside it may');
});

// ═══ 2 · ZERO CHARTS ════════════════════════════════════════════════════════
//
// Two halves. The markup half bans the primitives a chart is drawn with; the
// script half bans the bucket loops that feed one, because a trace whose
// renderer was deleted keeps costing a full sweep of the book on every store
// change and produces a value nobody reads. Both were found live in this pass:
// Jobs' 14-day `bookingTrace` and Crew's per-salesperson 12-week `weekly`.
const CHART_PRIMITIVES = [
  ['<svg',       'an inline SVG'],
  ['<polyline',  'a plotted line'],
  ['<path',      'a plotted path'],
  ['stroke-dasharray', 'a dial/ring stroke'],
  ['sparkline',  'a sparkline component'],
  ['<Sparkline', 'a sparkline component']
];
for (const [file, raw] of SOURCES) {
  t(`${file}: renders no chart, sparkline or plotted line`, () => {
    const src = stripAll(raw);
    const hits = CHART_PRIMITIVES.filter(([needle]) => src.includes(needle))
      .map(([needle, what]) => `${what} (${needle})`);
    ok(hits.length === 0,
      'a graph came back to a screen Sam reads every day: ' + hits.join(', '));
  });
}

t('Jobs.svelte: no bucket array is computed for a chart that no longer exists', () => {
  const src = stripAll(SOURCES.get('routes/Jobs.svelte'));
  ok(!src.includes('bookingTrace'),
    'bookingTrace is back — it walks every job on the book to fill 14 buckets ' +
    'for a sparkline that was deleted, on every single store change');
  // doneTrace/doneTrend went too (2026-10-19): the chip compared two 7-day
  // windows beside a value that is ALL completed work, so "$1,235 −37%" read
  // as the $1,235 falling. A delta belongs next to the figure it measures.
  ok(!src.includes('doneTrend') && !src.includes('doneTrace'),
    'the Done tile has a delta chip again — make sure it measures the figure beside it');
});

t('Crew.svelte: no per-salesperson weekly bucket survives the deleted trace', () => {
  const src = stripAll(SOURCES.get('routes/Crew.svelte'));
  // `crewWeekly` legitimately remains: it feeds the wk/wk delta chip on the
  // money row. What must not come back is a SECOND bucket loop on the sales
  // branch, whose only consumer was the per-card trace.
  ok(!/salesCut\s*\(/.test(src),
    'the sales commission sparkline buckets are back — nothing renders them');
});

// ═══ 3 · THE LISTS REMEMBER ═════════════════════════════════════════════════
//
// Each surface names the view state it must carry across an unmount. These are
// the INPUTS (a filter key, a sort key, a date) — never anything derived, and
// never a selection or a busy flag; see lib/viewMemory.js's own list.
const REMEMBERS = [
  ['routes/Jobs.svelte',     'jobs',     ['q', 'filter', 'cleanerFilter']],
  ['routes/Clients.svelte',  'clients',  ['q', 'sortKey', 'focus', 'activeTag']],
  ['routes/Calendar.svelte', 'calendar', ['cursorY', 'cursorM', 'selectedDay', 'mobileView']],
  ['routes/Crew.svelte',     'crew',     ['teamFilter', 'stmtKey', 'stmtFrom', 'stmtTo']]
];
for (const [file, scope, keys] of REMEMBERS) {
  t(`${file}: its view survives leaving the page`, () => {
    const src = stripAll(SOURCES.get(file));
    ok(/from ['"]\.\.\/lib\/viewMemory\.js['"]/.test(src),
      'no longer imports viewMemory — every control resets on the way back');
    ok(src.includes(`rememberAll('${scope}'`),
      `nothing writes the '${scope}' scope, so nothing is ever recalled`);
    for (const k of keys) {
      ok(src.includes(`recall('${scope}', '${k}'`),
        `'${k}' is no longer restored — it resets on every round trip`);
    }
  });
}

t('Calendar.svelte: a remembered day that has passed is not restored', () => {
  // The one page whose memory can actively cause harm. This app runs on a
  // tablet that stays open on a counter, so a session outlives the date — and
  // silently resuming a SCHEDULING board on yesterday is how work gets booked
  // into a day that has already gone. The restore is forward-only.
  const src = stripAll(SOURCES.get('routes/Calendar.svelte'));
  ok(/>=\s*todayISO\(\)/.test(src),
    'the calendar restores a remembered day without checking it is still ahead');
});

t('viewMemory still refuses to hold anything that can go stale', () => {
  // Four routes now depend on this contract. If the module ever starts
  // accepting objects, a remembered value becomes either a live proxy that
  // mutates after the page is gone or a record snapshot pointing at a deleted
  // client — and none of the four route tests above would notice.
  const raw = stripAll(fs.readFileSync(path.join(SRC, 'lib', 'viewMemory.js'), 'utf8'));
  ok(/typeof value === 'object'/.test(raw),
    'viewMemory no longer rejects non-scalars');
  ok(/hasOwnProperty/.test(raw),
    'recall() no longer uses hasOwnProperty — a remembered 0, false or "" ' +
    '(search cleared) would silently fall back to the default');
  ok(!/sessionStorage|localStorage/.test(raw),
    'viewMemory now touches disk — a reload must be a fresh start, and no ' +
    'customer data belongs in storage');
});

// ═══ 4 · YOU CAN SEE WHERE YOU WERE ═════════════════════════════════════════
const MARKS = [
  ['routes/Jobs.svelte',     'jobId'],
  ['routes/Clients.svelte',  'clientId'],
  ['routes/Calendar.svelte', 'jobId'],
  ['routes/Crew.svelte',     'cleanerKey']
];
for (const [file, key] of MARKS) {
  t(`${file}: marks the row whose drill is open, and the one you just closed`, () => {
    const src = stripAll(SOURCES.get(file));
    ok(/import \{[^}]*\blastOpened\b/.test(src),
      'lastOpened is no longer imported — closing a sheet drops you back into ' +
      'an undifferentiated list with no idea which row you had open');
    ok(src.includes('is-open') && src.includes('is-seen'),
      'the held/seen marks are gone from the markup');
    ok(src.includes(`lastOpened.${key}`) || src.includes(`lastOpened[`),
      `nothing reads lastOpened.${key}`);
  });
}

t('the held mark is paint only — it never moves or resizes a row', () => {
  // The whole point of marking where you were is that your eye returns to a
  // list that has not changed shape. A mark that adds a border, a margin or a
  // transform reflows the row it is trying to help you find.
  for (const [file, raw] of SOURCES) {
    const css = stripBlockComments(raw);
    const rules = css.match(/[^{}]*\.is-(open|seen)[^{}]*\{[^{}]*\}/g) || [];
    for (const rule of rules) {
      const body = rule.slice(rule.indexOf('{'));
      ok(!/(^|[;{\s])transform\s*:/.test(body),
        `${file}: an .is-open/.is-seen rule transforms the row — ${rule.replace(/\s+/g, ' ').slice(0, 90)}`);
      ok(!/(^|[;{\s])(margin|padding|width|height)\s*:/.test(body),
        `${file}: an .is-open/.is-seen rule resizes the row — ${rule.replace(/\s+/g, ' ').slice(0, 90)}`);
    }
  }
});

// ═══ 4b · A BULK WRITE CANNOT REACH A ROW NOBODY CAN SEE ════════════════════
//
// The only change in this pass that touches a WRITE path, so it gets its own
// lock. Jobs' bulk bar sends ids straight into `bulkUpdateJobs`, which stamps
// `cleaner` / `status` on every one of them in a single atomic write. The Set
// behind it is not reconciled against the filter — deliberately, because
// pruning it would destroy a selection built across a search — so the LANE has
// to be applied at the call site instead. If either writer ever goes back to
// spreading the raw Set, a filter change silently re-arms the old hazard:
// four jobs ticked in one lane, confirmed from another.
t('Jobs.svelte: bulk writers take the visible lane, never the raw selection', () => {
  const src = stripAll(SOURCES.get('routes/Jobs.svelte'));
  ok(/const selectedLive = \$derived/.test(src),
    'selectedLive is gone — nothing narrows the selection to the current lane');
  ok(!/bulkUpdateJobs\(\s*\[\s*\.\.\.\s*selected\s*\]/.test(src),
    'a bulk write spreads the RAW selection again — it can now stamp cleaner ' +
    'or status onto jobs the operator cannot see on the board');
  // Both writers, and both of them refusing to fire on an empty lane.
  const writers = src.match(/async function bulk\w+\([^)]*\)\s*\{[\s\S]*?\n  \}/g) || [];
  ok(writers.length >= 2, 'the bulk writers are gone or were renamed');
  for (const w of writers) {
    ok(/selectedLive/.test(w),
      'a bulk writer no longer reads selectedLive: ' + w.slice(0, 60).replace(/\s+/g, ' '));
    ok(/length === 0\)\s*return/.test(w),
      'a bulk writer no longer bails on an empty lane — it would fire a write ' +
      'with zero ids: ' + w.slice(0, 60).replace(/\s+/g, ' '));
  }
  ok(/selectedHidden/.test(src),
    'the bar no longer says how many ticked rows the filter is hiding — the ' +
    'count silently under-reports the selection instead of explaining it');
});

// ═══ 5 · SELECTED STATE IS NOT A COLOUR ═════════════════════════════════════
for (const [file, raw] of SOURCES) {
  t(`${file}: claims no tablist it does not implement`, () => {
    const src = stripAll(raw);
    ok(!/role="tablist"/.test(src),
      'a role="tablist" is back. There is no role="tabpanel" on any of these ' +
      'pages, no aria-controls and no roving arrow-key focus — the role ' +
      'promises a widget the page does not build. Use role="group" + ' +
      'aria-pressed, which is what these controls actually are.');
    ok(!/role="tab"/.test(src), 'a role="tab" is back — see above');
  });
}

t('every filter, sort and role group says which one is on', () => {
  // `class:active` is a colour. Without aria-pressed the lane a board is
  // filtered to is legible to a sighted user and invisible to everyone else.
  const EXPECTED = [
    ['routes/Jobs.svelte',     3],  // metric quartet + status pills + crew pills
    ['routes/Clients.svelte',  3],  // sort row + focus chips + tag chips
    ['routes/Crew.svelte',     3],  // role group + period chips + custom chip
    ['routes/Calendar.svelte', 2]   // week scrub + view switch (plus the lifts)
  ];
  for (const [file, min] of EXPECTED) {
    const src = stripAll(SOURCES.get(file));
    const n = (src.match(/aria-pressed=/g) || []).length;
    ok(n >= min,
      `${file}: only ${n} aria-pressed bindings, expected at least ${min} — a ` +
      'toggle group lost its selected state');
  }
});

// ═══ 6 · NO OPERATOR'S PEOPLE ARE COMPILED IN ═══════════════════════════════
t('Crew.svelte seeds its roster from the workspace, not from four names', () => {
  const src = stripAll(SOURCES.get('routes/Crew.svelte'));
  ok(!/\bKNOWN_CLEANERS\b/.test(src),
    'the hardcoded roster literal is back — a tenant who signs up gets a crew ' +
    'page listing somebody else\'s employees, each with a Settle button');
  ok(/store\.cleaners/.test(src),
    'the roster seed no longer reads the workspace\'s own crew list');
});

t('no surface hardcodes a real crew first name', () => {
  // The four that were compiled in. Named explicitly rather than by pattern,
  // because the failure mode is a copy-paste of the old literal — and a
  // generic "looks like a name" test would fire on every string in the file.
  const NAMES = ['duk', 'kevin', 'chris', 'shiro'];
  for (const [file, raw] of SOURCES) {
    const src = stripAll(raw).toLowerCase();
    for (const n of NAMES) {
      ok(!new RegExp(`['"\`]${n}['"\`]`).test(src),
        `${file}: '${n}' is compiled into a surface. This product ships to ` +
        'other businesses; one operator\'s people cannot be a default.');
    }
  }
});

// ═══ 7 · SAFE-AREA AND THE 44px FLOOR ═══════════════════════════════════════
t('anything pinned to a screen edge pays the safe-area inset', () => {
  // A `position: fixed` element with a plain `bottom` sits under the home
  // indicator on every notched phone. And an env() with no fallback is worse
  // than none: it invalidates the whole calc() on an engine that does not know
  // the variable, which drops the property and un-pins the element entirely.
  for (const [file, raw] of SOURCES) {
    const css = stripBlockComments(raw);
    if (!/position:\s*fixed/.test(css)) continue;
    ok(/safe-area-inset|--safe-[tblr]/.test(css),
      `${file}: pins something to the viewport without paying a safe-area inset`);
    const bare = css.match(/env\(safe-area-inset-[a-z]+\s*\)/g);
    ok(!bare,
      `${file}: env() with no 0px fallback — the whole calc() is invalid on an ` +
      `engine that doesn't know it, and the element un-pins: ${bare && bare.join(', ')}`);
  }
});

t('a crew member never sees the customer price or the office\'s gaps on Calendar', () => {
  const cal = read('routes/Calendar.svelte');
  ok(/total \+= isAdmin \? \(Number\(j\.total\) \|\| 0\) : jobCut\(j\)/.test(cal), 'day totals are their pay');
  ok(/else if \(isAdmin && j\.status !== 'confirmed'\) unconfirmed\+\+/.test(cal), 'unconfirmed is the office\'s count');
  ok(/tomorrow\.state === 'ready' && isAdmin/.test(cal), 'no "Crewed and confirmed" claim to crew');
  ok(/roll\.unconf > 0 && canManage\(\)/.test(read('routes/Jobs.svelte')), 'Jobs day groups: no "to confirm" for crew');
});

// ═══════════════════════════════════════════════════════════════════════════
console.log('');
for (const f of failures) console.log('  FAIL  ' + f);
console.log(`\n  surfaces: ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
