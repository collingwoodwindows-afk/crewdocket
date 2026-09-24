// Sweep ../public/assets before a root build.
//
// WHY THIS EXISTS: vite.config.js sets outDir: '../public' with
// emptyOutDir: false — it has to, because public/ also holds legacy/, v2/,
// sw.js, index.html, icons and the customer-portal shim, none of which vite
// knows about. The cost of that is that every build's content-hashed output
// LANDS in public/assets and nothing ever removes it. Left alone it had grown
// to 796 files / 22 MB, of which exactly 3 were referenced by index.html —
// and all 22 MB were uploaded and retained on every single firebase deploy.
//
// The crew copy (public/v2) has the SAME leak even though its build passes
// --emptyOutDir: vite silently refuses to empty an outDir that sits outside
// the project root, so that flag has never done anything. Measured: 129 files
// before a rebuild, 172 after, with 3 referenced. Both targets get swept here.
//
// These folders hold nothing but vite's hashed output, so wiping them
// wholesale is safe — the build regenerates what's needed on the next line.
// Pass a target: `node scripts/clean-assets.mjs root|v2`. Default: root.
import { rm, mkdir, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const TARGETS = {
  root: '../../public/assets',
  v2: '../../public/v2/assets',
};

const which = process.argv[2] || 'root';
const rel = TARGETS[which];
if (!rel) {
  console.error(`[clean-assets] unknown target "${which}" — expected one of: ${Object.keys(TARGETS).join(', ')}`);
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
const assets = resolve(here, rel);

let before = 0;
try {
  before = (await readdir(assets)).length;
} catch {
  // Folder doesn't exist yet (fresh clone) — nothing to sweep.
}

await rm(assets, { recursive: true, force: true });
await mkdir(assets, { recursive: true });

if (before > 0) {
  const label = which === 'v2' ? 'public/v2/assets' : 'public/assets';
  console.log(`[clean-assets] swept ${before} stale file${before === 1 ? '' : 's'} from ${label}`);
}
