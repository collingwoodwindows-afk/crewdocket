#!/usr/bin/env node
// The help centre — /help and /help/<guide> — and /whats-new, built from the
// same guides and ship log the app opens in its help sheet
// (app/src/lib/help/articles.js, whatsNew.js), so the two can never say
// different things.
//   node site/scripts/build-help.mjs     then stamp.mjs and check.mjs
import { writeFileSync, readFileSync, mkdirSync, readdirSync, unlinkSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shell, ARROW } from './build-pages.mjs';
import { ARTICLES, GROUPS, FINDING, richText } from '../../app/src/lib/help/articles.js';
import { byDay, dayLabel } from '../../app/src/lib/help/whatsNew.js';

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const APP = 'https://app.crewdocket.com/#';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const plain = (s) => String(s).replace(/\*\*([^*]+)\*\*/g, '$1');
// Step numbers read 1, 2, 3 — the zero-padded "01" was the template look.
const pad = (n) => String(n);

const card = (a) => `          <li><a class="glass help-card" href="/help/${a.slug}"><h3>${esc(a.title)}</h3><p>${esc(a.summary)}</p></a></li>`;
const contact = `<p class="sub">Still stuck? Email <a href="mailto:crewdocket@gmail.com">crewdocket@gmail.com</a>. The person who built CrewDocket answers.</p>`;

function indexMain(signup) {
  return `  <section class="hero trade-hero help-hero" aria-labelledby="hero-h">
    <div class="wrap">
      <span class="eyebrow"><b>Help</b><span class="long">Short guides for every part of CrewDocket</span></span>
      <h1 id="hero-h" class="lit">How do I&hellip;</h1>
      <p class="lede">A few steps each, written from the screens as they are today. The same guides are inside the app &mdash; search for what you&rsquo;re stuck on, or open Help from the menu.</p>
    </div>
  </section>

  <section class="section tight-top" aria-label="Guides">
    <div class="wrap">
${GROUPS.map((g) => {
    const items = ARTICLES.filter((a) => a.group === g);
    return items.length ? `      <div class="help-group">
        <h2 class="kicker">${esc(g)}</h2>
        <ul class="help-cards">
${items.map(card).join('\n')}
        </ul>
      </div>` : '';
  }).filter(Boolean).join('\n')}
      <p class="help-find">${richText(FINDING)}</p>
    </div>
  </section>

  <section class="final" aria-labelledby="final-h">
    <div>
      <h2 class="h2 lit" id="final-h">Not using it yet?</h2>
      <p class="sub">Start a 30-day CrewDocket trial with a card. Then $49 CAD a month for your whole crew.</p>
      <div class="hero-cta">
        <a class="btn btn-white" href="${signup}">Start free ${ARROW}</a>
        <a class="btn btn-glass" href="/">See everything CrewDocket does</a>
      </div>
    </div>
  </section>`;
}

function articleMain(a) {
  const related = ARTICLES.filter((x) => x.group === a.group && x !== a);
  const openLabel = a.open ? a.open.label.replace(/^Open /, '') : '';
  return () => `  <section class="hero trade-hero help-hero" aria-labelledby="hero-h">
    <div class="wrap">
      <nav class="crumbs" aria-label="Breadcrumb"><a href="/help">Help</a><span aria-hidden="true">/</span><span>${esc(a.group)}</span></nav>
      <h1 id="hero-h" class="lit">${esc(a.title)}</h1>
      <p class="lede">${esc(a.summary)}</p>
    </div>
  </section>

  <section class="section tight-top" aria-label="Steps">
    <div class="wrap help-body">
      <ol class="help-steps">
${a.steps.map((s, i) => `        <li class="glass"><span class="n">${pad(i + 1)}</span><p>${richText(s)}</p></li>`).join('\n')}
      </ol>
${a.tips.map((t) => `      <p class="help-tip">${richText(t)}</p>`).join('\n')}
      <div class="hero-cta left">
${a.open ? `        <a class="btn btn-primary" href="${APP}${esc(a.open.path)}">Open ${esc(openLabel)} in CrewDocket ${ARROW}</a>\n` : ''}        <a class="btn btn-glass" href="/help">All guides</a>
      </div>
${related.length ? `      <div class="help-related">
        <h2 class="kicker">More in ${esc(a.group)}</h2>
        <ul class="help-cards">
${related.map(card).join('\n')}
        </ul>
      </div>` : ''}
      ${contact}
    </div>
  </section>`;
}

function newsMain(signup) {
  return `  <section class="hero trade-hero help-hero" aria-labelledby="hero-h">
    <div class="wrap">
      <span class="eyebrow"><b>What&rsquo;s new</b><span class="long">Every change that&rsquo;s live, newest first</span></span>
      <h1 id="hero-h" class="lit">What&rsquo;s new in CrewDocket</h1>
      <p class="lede">What changed and when. Only what&rsquo;s live for every business is here &mdash; nothing announced before it works.</p>
    </div>
  </section>

  <section class="section tight-top" aria-label="Updates">
    <div class="wrap">
${byDay().map((d) => `      <div class="news-day">
        <h2 class="kicker"><time datetime="${d.date}">${esc(dayLabel(d.date))}</time></h2>
        <ul class="news-list">
${d.items.map((u) => `          <li class="glass"><h3>${esc(u.title)}</h3><p>${esc(u.body)}</p>${u.help ? `<a href="/help/${u.help}">How it works ${ARROW}</a>` : ''}</li>`).join('\n')}
        </ul>
      </div>`).join('\n')}
    </div>
  </section>

  <section class="final" aria-labelledby="final-h">
    <div>
      <h2 class="h2 lit" id="final-h">Try what&rsquo;s new.</h2>
      <p class="sub">Start a 30-day CrewDocket trial with a card. Then $49 CAD a month for your whole crew.</p>
      <div class="hero-cta">
        <a class="btn btn-white" href="${signup}">Start free ${ARROW}</a>
        <a class="btn btn-glass" href="/help">Read the guides</a>
      </div>
    </div>
  </section>`;
}

// The home page's "What's new" strip: the newest ship day's features, each
// linking to its guide — written between markers in index.html so the home
// page shows the product moving without anyone remembering to update it.
export function homeNews() {
  const day = byDay()[0];
  const items = day.items.filter((u) => u.help).slice(0, 3);
  return `  <!-- whats-new:start -->
  <section class="section tight-top home-news" aria-labelledby="home-news-h">
    <div class="wrap">
      <div class="glass news-strip">
        <div class="news-strip-head">
          <span class="kicker" id="home-news-h">What&rsquo;s new &middot; <time datetime="${day.date}">${esc(dayLabel(day.date).replace(/^[A-Za-z]+, /, ''))}</time></span>
          <a class="news-strip-all" href="/whats-new">Everything that&rsquo;s shipped ${ARROW}</a>
        </div>
        <ul class="news-strip-list">
${items.map((u) => `          <li><a href="/help/${u.help}"><b>${esc(u.title)}</b><span>${esc(u.body)}</span></a></li>`).join('\n')}
        </ul>
      </div>
    </div>
  </section>
  <!-- whats-new:end -->`;
}

const crumbsLd = (a) => ({
  '@context': 'https://schema.org', '@type': 'BreadcrumbList',
  itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Help', item: 'https://crewdocket.com/help' },
    { '@type': 'ListItem', position: 2, name: a.title, item: `https://crewdocket.com/help/${a.slug}` }
  ]
});
const howToLd = (a) => ({
  '@context': 'https://schema.org', '@type': 'HowTo', name: a.title, description: a.summary,
  step: a.steps.map((s, i) => ({ '@type': 'HowToStep', position: i + 1, text: plain(s) }))
});

export const HELP_PAGES = [
  { slug: 'help', ref: 'site-help', file: 'help.html',
    title: 'Help — CrewDocket guides',
    desc: 'Short how-to guides for CrewDocket: send a quote, book a job, move a rain day, add your crew, get paid, sales tax and more.',
    main: indexMain },
  { slug: 'whats-new', ref: 'site-whats-new', file: 'whats-new.html',
    title: 'What’s new in CrewDocket',
    desc: 'Every change to CrewDocket that’s live for every business, newest first: customer sign-off, a help centre, referrals, calendar sync, rain days and more.',
    main: newsMain },
  ...ARTICLES.map((a) => ({
    slug: `help/${a.slug}`, ref: 'site-help', file: `help/${a.slug}.html`,
    title: `${a.title} — CrewDocket help`,
    desc: plain(a.summary),
    main: articleMain(a), ld: [howToLd(a), crumbsLd(a)]
  }))
];

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const dir = join(SITE, 'help');
  mkdirSync(dir, { recursive: true });
  // A guide that was removed or renamed doesn't leave its old page behind.
  const keep = new Set(ARTICLES.map((a) => a.slug + '.html'));
  for (const f of existsSync(dir) ? readdirSync(dir) : []) if (f.endsWith('.html') && !keep.has(f)) unlinkSync(join(dir, f));
  for (const p of HELP_PAGES) writeFileSync(join(SITE, p.file), shell(p));
  // Older static homepages embed a news strip. The Next export has its own layout.
  const homePath = join(SITE, 'index.html');
  const home = readFileSync(homePath, 'utf8');
  const nl = home.includes('\r\n') ? '\r\n' : '\n';
  const filled = home.replace(/  <!-- whats-new:start -->[\s\S]*?<!-- whats-new:end -->/, homeNews().split('\n').join(nl));
  if (filled !== home) writeFileSync(homePath, filled);
  // The sitemap lists exactly the help pages there are.
  const smPath = join(SITE, 'sitemap.xml');
  const sm = readFileSync(smPath, 'utf8').replace(/  <url><loc>https:\/\/crewdocket\.com\/(?:help|whats-new)[^<]*<\/loc>.*<\/url>\r?\n/g, '');
  const lines = HELP_PAGES.map((p) => `  <url><loc>https://crewdocket.com/${p.slug}</loc><changefreq>${p.slug === 'whats-new' ? 'weekly' : 'monthly'}</changefreq><priority>${p.slug.includes('/') ? '0.6' : '0.7'}</priority></url>\n`).join('');
  writeFileSync(smPath, sm.replace('</urlset>', lines.split('\n').join(sm.includes('\r\n') ? '\r\n' : '\n') + '</urlset>'));
  console.log(`wrote help.html + ${ARTICLES.length} guides; sitemap updated`);
}
