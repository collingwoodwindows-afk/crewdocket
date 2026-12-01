// After `npm run dist`: put the Windows installer where crewdocket.com serves
// it (site/download/CrewDocket-Setup.exe, linked from the site footer). The
// file is big, so it stays out of git (.gitignore) and is deployed from this
// machine with the landing site.
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const exe = readdirSync(join(here, 'dist')).filter((f) => /^CrewDocket Setup .*\.exe$/.test(f)).sort().pop();
if (!exe) { console.error('No installer in desktop/dist — run npm run dist first.'); process.exit(1); }
const to = join(here, '..', 'site', 'download');
mkdirSync(to, { recursive: true });
copyFileSync(join(here, 'dist', exe), join(to, 'CrewDocket-Setup.exe'));
console.log(`Copied ${exe} -> site/download/CrewDocket-Setup.exe`);
