// The help guides (lib/help/articles.js): well formed, every **button** they
// name is a real label in the app, every "Open …" lands on a real screen,
// search finds the obvious guide, nothing mentions a feature that isn't
// live, and the site's /help pages are built from these exact words.
//
//   node app/scripts/help.test.mjs
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ARTICLES, GROUPS, FINDING, ROUTE_HELP, article, searchHelp, parts, richText } from '../src/lib/help/articles.js';

let pass = 0, fail = 0;
const failures = [];
const ok = (c, name, detail = '') => { if (c) pass++; else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); } };
const eq = (got, want, name) => ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, '..', 'src');
const ROOT = resolve(here, '..', '..');
const read = (p) => readFileSync(p, 'utf8');

// ── Shape ─────────────────────────────────────────────────────────────────
const slugs = new Set();
for (const a of ARTICLES) {
  const n = a.slug || '(no slug)';
  ok(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(a.slug), `${n}: a clean slug`);
  ok(!slugs.has(a.slug), `${n}: slug is unique`); slugs.add(a.slug);
  ok(GROUPS.includes(a.group), `${n}: a known group`, a.group);
  ok(typeof a.title === 'string' && a.title.length > 3 && a.title.length <= 40, `${n}: a short title`, a.title);
  ok(typeof a.summary === 'string' && a.summary.length > 20 && a.summary.length <= 140, `${n}: a one-line summary`, String(a.summary.length));
  ok(Array.isArray(a.steps) && a.steps.length >= 1 && a.steps.length <= 6, `${n}: one to six steps`);
  ok(Array.isArray(a.tips), `${n}: tips is a list`);
  ok(Array.isArray(a.keywords) && a.keywords.length >= 3, `${n}: findable by a few words`);
  for (const s of [a.summary, ...a.steps, ...a.tips]) ok(!/\*\*[^*]*$|^[^*]*\*\*[^*]*$/.test(s.replace(/\*\*[^*]+\*\*/g, '')), `${n}: bold marks are paired`, s.slice(0, 50));
}
for (const g of GROUPS) ok(ARTICLES.some((a) => a.group === g), `group "${g}" has a guide`);
ok(ARTICLES.length >= 15, 'a real help centre, not a stub', String(ARTICLES.length));

// ── Every bold label is something the app actually shows ───────────────────
function files(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(svelte|js)$/.test(f) && !p.includes(join('lib', 'help'))) out.push(p);
  }
  return out;
}
const norm = (s) => s.replace(/[’‘]/g, "'").replace(/…/g, '...').replace(/&rsquo;/g, "'");
const corpus = norm(files(SRC).map(read).join('\n'));
const labels = new Set();
for (const a of ARTICLES) for (const s of [...a.steps, ...a.tips]) for (const p of parts(s)) if (p.b) labels.add(p.t);
for (const p of parts(FINDING)) if (p.b) labels.add(p.t);
for (const l of labels) ok(corpus.includes(norm(l)), `"${l}" is a label in the app`);
ok(labels.size >= 40, 'the guides name the buttons, not just the screens', String(labels.size));

// ── Every "Open …" lands on a real screen (and a real Settings section) ────
const shell = read(join(SRC, 'lib', 'Shell.svelte'));
const settings = read(join(SRC, 'routes', 'Settings.svelte'));
const routes = new Set([...shell.matchAll(/path: '(\/[a-z-]+)'/g)].map((m) => m[1]).concat('/settings'));
for (const a of ARTICLES) {
  if (!a.open) continue;
  const [path, query] = a.open.path.split('?');
  ok(routes.has(path), `${a.slug}: opens a real screen`, path);
  ok(/^Open [A-Z]/.test(a.open.label), `${a.slug}: the button says where it goes`, a.open.label);
  if (query) {
    const s = new URLSearchParams(query).get('s');
    ok(s && new RegExp(`id: '${s}'`).test(settings), `${a.slug}: a real Settings section`, s);
  }
}
for (const [route, list] of Object.entries(ROUTE_HELP)) {
  ok(routes.has(route), `ROUTE_HELP ${route} is a screen`);
  for (const s of list) ok(!!article(s), `ROUTE_HELP ${route} → ${s} exists`);
}
ok(ARTICLES.filter((a) => a.crew).every((a) => ['/calendar', '/jobs', '/dashboard'].includes(a.open.path)), 'crew guides open screens the crew have');

// ── Only what's live ──────────────────────────────────────────────────────
const all = ARTICLES.map((a) => [a.title, a.summary, ...a.steps, ...a.tips].join(' ')).join(' ');
ok(!/\bAI\b|assistant|scan (a|the) receipt|snap to quote|Ask CrewDocket/i.test(all), 'no AI features until they are switched on for everyone');
ok(/Card payments\*\* in \*\*Settings/.test(article('send-an-invoice').tips.join(' ')) && !/coming soon/i.test(article('send-an-invoice').tips.join(' ')), 'card payments: live since 2026-11-30, and the guide says where to turn them on');
ok(!/business number/i.test(all), 'texting from a business number is not live; the guides do not promise it');

// ── Search finds the obvious guide ────────────────────────────────────────
const top = (q) => (searchHelp(q)[0] || {}).slug;
eq(top('rain'), 'move-a-rain-day', 'rain → move a rain day');
eq(top('how do I add my crew'), 'add-your-crew', 'add my crew');
eq(top('HST'), 'sales-tax', 'HST');
eq(top('import from jobber'), 'import-your-customers', 'import from Jobber');
eq(top('backup'), 'keep-a-copy', 'backup');
eq(top('e-transfer'), 'record-a-payment', 'e-transfer');
eq(top('signature'), 'photos-and-sign-off', 'signature');
eq(top('google calendar'), 'calendar-sync', 'google calendar');
eq(top('send a quote'), 'send-a-quote', 'send a quote');
eq(top('referral'), 'referrals', 'referral');
eq(top('recurring'), 'regular-customers', 'recurring');
eq(top('price increase'), 'set-your-prices', 'price increase');
eq(searchHelp('how do I'), [], 'just filler words: nothing');
eq(searchHelp('zzzz'), [], 'nonsense: nothing');

// ── Rendering ─────────────────────────────────────────────────────────────
eq(parts('Go to **Settings** → **Tax**.'), [{ t: 'Go to ', b: false }, { t: 'Settings', b: true }, { t: ' → ', b: false }, { t: 'Tax', b: true }, { t: '.', b: false }], 'bold runs for the app sheet');
eq(richText('<b>x</b> & **y**'), '&lt;b&gt;x&lt;/b&gt; &amp; <b>y</b>', 'the site escapes everything but the bold');

// ── Wiring ────────────────────────────────────────────────────────────────
const root = read(join(SRC, 'lib', 'AuthedRoot.svelte'));
ok(/addEventListener\('help:open'/.test(root) && /import\('\.\/HelpSheet\.svelte'\)/.test(root), 'help:open opens the sheet, fetched on first ask');
const pal = read(join(SRC, 'lib', 'CommandPalette.svelte'));
ok((pal.match(/key: 'a:help'/g) || []).length === 2, 'Help in the search actions, for the office and the crew');
ok(/import\('\.\/help\/articles\.js'\)/.test(pal) && /searchHelp\(term, 3\)/.test(pal) && /\.\.\.help\]/.test(pal), 'search shows matching guides');
ok(/if \(help\.length\) return help;/.test(pal), 'a search with no records but a guide shows the guide, not "create client"');
ok((shell.match(/new CustomEvent\('help:open'\)/g) || []).length >= 2, 'Help under your initials and in the sidebar');
ok(!/help\/articles/.test(read(join(SRC, 'lib', 'store.svelte.js'))) && !/help\/articles/.test(read(join(SRC, 'routes', 'Dashboard.svelte'))), 'the guides stay off the boot path');

// ── The site is built from these words ────────────────────────────────────
const { HELP_PAGES } = await import('../../site/scripts/build-help.mjs');
const { shell: page } = await import('../../site/scripts/build-pages.mjs');
const unstamp = (s) => s.replaceAll('\r\n', '\n').replace(/\?v=[0-9a-f]{10}/g, '');
for (const p of HELP_PAGES) {
  const f = join(ROOT, 'site', p.file);
  ok(existsSync(f), `site/${p.file} exists`);
  if (existsSync(f)) ok(unstamp(read(f)) === unstamp(page(p)), `site/${p.file} is current — run node site/scripts/build-help.mjs`);
}
const { homeNews } = await import('../../site/scripts/build-help.mjs');
// The home page is the v0 landing (landing/, a Next static export) since
// 2026-12-01; it has no news strip. What's-new keeps the updates.
void homeNews;
ok(existsSync(join(ROOT, 'site', 'whats-new.html')), 'the updates live on whats-new.html');
const sitemap = read(join(ROOT, 'site', 'sitemap.xml'));
for (const p of HELP_PAGES) ok(sitemap.includes(`<loc>https://crewdocket.com/${p.slug}</loc>`), `sitemap lists /${p.slug}`);

// ── What's new ────────────────────────────────────────────────────────────
const { UPDATES, LATEST, byDay, dayLabel } = await import('../src/lib/help/whatsNew.js');
const today = new Date().toISOString().slice(0, 10);
ok(UPDATES.length >= 10, 'a real ship log');
for (const [i, u] of UPDATES.entries()) {
  ok(/^\d{4}-\d{2}-\d{2}$/.test(u.date) && !Number.isNaN(Date.parse(u.date)), `update "${u.title}": a real date`, u.date);
  ok(u.date <= today, `update "${u.title}": not dated in the future`);
  if (i) ok(u.date <= UPDATES[i - 1].date, `update "${u.title}": newest first`);
  ok(typeof u.title === 'string' && u.title.length >= 5 && u.title.length <= 48, `update "${u.title}": a short title`);
  ok(typeof u.body === 'string' && u.body.length >= 30 && u.body.length <= 220, `update "${u.title}": one or two sentences`, String(u.body.length));
  if (u.help) ok(!!article(u.help), `update "${u.title}": its guide exists`, u.help);
}
ok(new Set(UPDATES.map((u) => u.title)).size === UPDATES.length, 'no update listed twice');
const news = UPDATES.map((u) => u.title + ' ' + u.body).join(' ');
ok(!/\bAI\b|assistant|scan (a|the) receipt|snap to quote|business number|card payment|pay by card|Stripe/i.test(news), 'only what is live for everyone: no AI, card payments or business numbers');
eq(LATEST, UPDATES[0].date, 'LATEST is the newest');
eq(byDay([{ date: 'b', title: 1 }, { date: 'b', title: 2 }, { date: 'a', title: 3 }]).map((d) => [d.date, d.items.length]), [['b', 2], ['a', 1]], 'grouped by day, in order');
ok(/^Tuesday, October 13/.test(dayLabel('2026-10-13')), 'a day in words, no time-zone slip', dayLabel('2026-10-13'));
const shellNews = /const NEWS = '(\d{4}-\d{2}-\d{2})';/.exec(shell);
ok(shellNews && shellNews[1] === LATEST, 'the dot on Help knows the newest update — set Shell.svelte NEWS to ' + LATEST, shellNews && shellNews[1]);
ok(/newsDot/.test(shell) && /help:news-seen/.test(shell), 'the dot clears when the update is seen');
const sheet = read(join(SRC, 'lib', 'HelpSheet.svelte'));
ok(/view === 'news'/.test(sheet) && /localStorage\.setItem\(NEWS_KEY, LATEST\)/.test(sheet) && /'help:news-seen'/.test(sheet), 'the sheet shows the updates and marks them seen');
ok(/key: 'a:news'/.test(pal) && (pal.match(/key: 'a:news'/g) || []).length === 1, 'What’s new in search, for the office');

console.log(`help: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
