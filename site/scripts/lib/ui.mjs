// The docket system: everything a crewdocket.com page is made of.
// A page = shell({ slug, title, desc, ref, main, ld }) around its own <main>.
// Styles are styles/docket.css, behaviour is js/docket.js. See WEB-SYSTEM.md.
export const APP = 'https://app.crewdocket.com/';
export const DEMO = 'https://crewdocket-demo.web.app/';
export const MAIL = 'crewdocket@gmail.com';
export const signup = (ref) => `${APP}#/signup?ref=${ref}`;

export const TRADES = [
  ['window-cleaning', 'Window cleaning', '/window-cleaning-software'],
  ['gutters', 'Gutters and eavestroughs', '/gutter-cleaning-software'],
  ['pressure-washing', 'Pressure washing', '/pressure-washing-software'],
  ['landscaping', 'Lawn care and landscaping', '/lawn-care-software'],
  ['painting', 'Painting', '/painting-contractor-software'],
  ['snow-removal', 'Snow removal', '/snow-removal-software'],
  ['holiday-lighting', 'Holiday lighting', '/holiday-lighting-software'],
  ['pools', 'Pools and spas', '/pool-service-software'],
  ['property-maintenance', 'Property maintenance', '/property-maintenance-software']
];
export const TOOLS = [
  ['Invoice maker', '/free-invoice-maker', 'The right tax for any province, print it or save a PDF'],
  ['Job price calculator', '/job-price-calculator', 'What a job costs you, and what to quote'],
  ['HST and GST calculator', '/hst-gst-calculator', 'Add tax to a price or take it back out'],
  ['Window cleaning quote template', '/window-cleaning-quote-template', 'Copy it, fill it in, send it']
];
export const GUIDES = [
  ['Window cleaning prices', '/window-cleaning-prices-ontario'],
  ['Eavestrough cleaning prices', '/eavestrough-cleaning-prices-ontario'],
  ['Pressure washing prices', '/pressure-washing-prices-ontario'],
  ['Snow removal prices', '/snow-removal-prices-ontario'],
  ['Lawn mowing prices', '/lawn-mowing-prices-ontario']
];

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const clipDesc = (d, n = 155) => { const t = String(d); if (t.length <= n) return t; const c = t.slice(0, n - 1); return c.slice(0, c.lastIndexOf(' ')).replace(/[,;:—–-]\s*$/, '') + '…'; };

/** The mark: the same tick and lines as always, on the top copy of three. */
export const MARK = '<svg class="mark" viewBox="0 0 40 40" aria-hidden="true"><rect x="11" y="10" width="25" height="27" rx="3" fill="#EE8399"/><rect x="7.5" y="6.5" width="25" height="27" rx="3" fill="#F2CF3B"/><rect x="4" y="3" width="25" height="27" rx="3" fill="#fff"/><g fill="none" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8.6 11.6l2.5 2.5 4.4-5" stroke="#2A3FD0"/><path d="M19 11.6h5.4M8.6 18.4h15.8M8.6 24.4h9.6" stroke="#12182B"/></g></svg>';

/** Buttons. kind: '' (blue), 'plain' (outlined paper). */
export const btn = (label, href, kind = '', attrs = '') => `<a class="btn${kind ? ' btn-' + kind : ''}" href="${href}"${attrs ? ' ' + attrs : ''}>${label}</a>`;
/** A rubber stamp. tone: '' (blue), 'paid' (green), 'late' (red, overdue only). */
export const stamp = (word, tone = '', attrs = '') => `<span class="stamp${tone ? ' stamp-' + tone : ''}"${attrs ? ' ' + attrs : ''}>${word}</span>`;
/** Money the way a docket prints it: dollars | cents in their own columns. */
export const amt = (n, attrs = '') => { const [d, c] = Math.abs(n).toFixed(2).split('.'); return `<span class="amt"${attrs ? ' ' + attrs : ''}><b>${n < 0 ? '−' : ''}${Number(d).toLocaleString('en-CA')}</b><i>${c}</i></span>`; };
/** One ruled line of work. */
export const line = (what, n, small = '') => `<li><span>${what}${small ? `<small>${small}</small>` : ''}</span>${amt(n)}</li>`;
/** Questions, one <details> each. qa = [[question, answer html]] */
export const faq = (qa) => `<div class="faq">\n${qa.map(([q, a]) => `          <details><summary>${q}</summary><p>${a}</p></details>`).join('\n')}\n        </div>`;
export const faqLd = (qa) => ({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: qa.map(([q, a]) => ({ '@type': 'Question', name: q.replace(/<[^>]+>/g, ''), acceptedAnswer: { '@type': 'Answer', text: a.replace(/<[^>]+>/g, '') } })) });

const NAV = [['How it works', '/#how'], ['Trades', '/#trades'], ['Free tools', '/#tools'], ['Pricing', '/#pricing'], ['Help', '/help']];
const links = (list) => list.map(([t, h]) => `<li><a href="${h}">${t}</a></li>`).join('');

export const header = (ref) => `<header class="top">
  <div class="wrap top-in">
    <a class="brand" href="/" aria-label="CrewDocket home">${MARK}<span>CrewDocket</span></a>
    <nav class="top-nav" aria-label="Main"><ul>${links(NAV)}</ul></nav>
    <div class="top-act"><a class="top-in-link" href="${APP}">Sign in</a><a class="btn btn-white btn-s" href="${signup(ref)}">Start free</a>
      <button class="menu-b" type="button" aria-expanded="false" aria-controls="menu"><span>Menu</span></button></div>
  </div>
  <nav class="menu" id="menu" aria-label="Menu" hidden>
    <div class="wrap"><ul class="menu-main">${links(NAV)}</ul><p>Trades</p><ul class="menu-two">${links(TRADES.map(([, t, h]) => [t, h]))}</ul><a class="btn btn-plain" href="${APP}">Sign in</a></div>
  </nav>
</header>`;

export const footer = (ref) => `<footer class="foot">
  <div class="wrap">
    <div class="foot-top"><a class="brand" href="/" aria-label="CrewDocket home">${MARK}<span>CrewDocket</span></a><p>The office for crews who work outside. Made in Collingwood, Ontario.</p></div>
    <div class="foot-cols">
      <nav aria-label="Trades"><p>Trades</p><ul>${links(TRADES.map(([, t, h]) => [t, h]))}</ul></nav>
      <nav aria-label="Free tools"><p>Free tools</p><ul>${links(TOOLS)}</ul></nav>
      <nav aria-label="Ontario price guides"><p>Ontario price guides</p><ul>${links(GUIDES)}</ul></nav>
      <nav aria-label="CrewDocket"><p>CrewDocket</p><ul>${links([['How it works', '/#how'], ['Pricing', '/#pricing'], ['Questions', '/#questions'], ['Moving from Jobber', '/moving-from-jobber'], ['Help', '/help'], ['What’s new', '/whats-new'], ['Try a sample business', DEMO]])}</ul></nav>
      <nav aria-label="Account and legal"><p>Account</p><ul>${links([['Start free', signup(ref)], ['Sign in', APP], ['Contact', 'mailto:' + MAIL], ['Privacy', '/privacy'], ['Terms', '/terms']])}</ul></nav>
    </div>
    <p class="foot-base"><span>&copy; 2026 CrewDocket</span><span>The businesses and customers on these dockets are made up.</span></p>
  </div>
</footer>`;

/** A whole page. Same signature the old build-*.mjs scripts use, so a page moves over by swapping this import. */
export function shell({ slug = '', title, desc: full, ref, main, ld = [], head = '', ogDesc = '', ogTitle = '', robots = '' }) {
  const desc = slug ? clipDesc(full) : full, url = `https://crewdocket.com/${slug}`;
  return `<!doctype html>
<html lang="en-CA">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <script>document.documentElement.className='js'</script>
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}">
${robots ? `  <meta name="robots" content="${robots}">\n` : ''}  <link rel="canonical" href="${url}">
  <meta name="theme-color" content="#12182B">
  <meta name="color-scheme" content="light">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="manifest" href="/site.webmanifest">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="CrewDocket">
  <meta property="og:url" content="${url}">
  <meta property="og:title" content="${esc(ogTitle || title)}">
  <meta property="og:description" content="${esc(ogDesc || desc)}">
  <meta property="og:image" content="https://crewdocket.com/og.jpg">
  <meta name="twitter:card" content="summary_large_image">
${head}  <link rel="preload" href="/assets/fonts/atkinson-next-v5-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/styles/docket.css">
${ld.map((x) => `  <script type="application/ld+json">${JSON.stringify(x)}</script>\n`).join('')}  <script src="/js/docket.js" defer></script>
  <script src="/js/hit.js" defer></script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
${header(ref)}
<main id="main">
${main(signup(ref))}
</main>
${footer(ref)}
</body>
</html>
`;
}
