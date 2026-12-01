// Copy the static export (out/) into ../site, the folder Firebase Hosting
// serves as crewdocket.com (target docket-landing). The landing page becomes
// site/index.html; everything else on the site (trade pages, help, tools,
// legal, sitemap) stays as it is. The site's own 404 page wins.
import { cpSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
const site = join(here, '..', 'site');
if (!existsSync(join(out, 'index.html'))) { console.error('No out/index.html — run next build first.'); process.exit(1); }

const SKIP = new Set(['404.html', '404', '_not-found', '_not-found.html', 'placeholder.jpg', 'placeholder.svg', 'placeholder-logo.png', 'placeholder-logo.svg', 'placeholder-user.jpg']);
// Old build chunks go, so the site doesn't pile up stale ones.
rmSync(join(site, '_next'), { recursive: true, force: true });
let n = 0;
for (const name of readdirSync(out)) {
  if (SKIP.has(name) || name.endsWith('.txt')) continue;
  cpSync(join(out, name), join(site, name), { recursive: true });
  n++;
}
console.log(`Copied ${n} entries from out/ into site/.`);
