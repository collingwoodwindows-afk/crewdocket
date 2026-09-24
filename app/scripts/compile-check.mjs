// compile-check.mjs — compile-check a list of .svelte / .js / .mjs files WITHOUT
// running the whole vite build (which sweeps public/assets and collides when
// several agents run it at once). Usage:
//   node v2/scripts/compile-check.mjs <file> [<file> ...]
// Exit 1 on the first file that fails; prints one line per file.
// Also refuses CR bytes and NUL bytes (this repo is LF-only; OneDrive has
// injected NULs before) so a half-landed edit cannot pass as green.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
const require = createRequire(resolve(process.cwd(), 'v2/package.json'));
const { compile } = require('svelte/compiler');
let bad = 0;
for (const f of process.argv.slice(2)) {
  const p = resolve(f);
  let buf;
  try { buf = readFileSync(p); } catch (e) { console.log('MISSING  ' + f); bad++; continue; }
  if (buf.includes(0)) { console.log('NULBYTE  ' + f); bad++; continue; }
  if (buf.includes(13)) { console.log('CRLF     ' + f + '  (repo is LF-only)'); bad++; continue; }
  const src = buf.toString('utf8');
  if (f.endsWith('.svelte')) {
    try {
      const r = compile(src, { filename: p, generate: 'client' });
      const warns = (r.warnings || []).filter(w => /unused|a11y/i.test(w.code || '') ? false : true);
      console.log('OK       ' + f + (warns.length ? '  (' + warns.length + ' warnings)' : ''));
    } catch (e) {
      console.log('FAIL     ' + f + '\n         ' + String(e.message || e).split('\n')[0] + (e.start ? '  @' + e.start.line + ':' + e.start.column : ''));
      bad++;
    }
  } else if (/\.(m?js|cjs)$/.test(f)) {
    const r = spawnSync(process.execPath, ['--check', p], { encoding: 'utf8' });
    if (r.status === 0) console.log('OK       ' + f);
    else { console.log('FAIL     ' + f + '\n         ' + (r.stderr || '').split('\n').slice(0, 3).join('\n         ')); bad++; }
  } else {
    console.log('SKIP     ' + f);
  }
}
process.exit(bad ? 1 : 0);
