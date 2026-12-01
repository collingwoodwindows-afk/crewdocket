// The public sample business (crewdocket-demo.web.app): built from the
// invented 'demo' seed — never the 'book' seed, which borrows the live
// business's crew names and towns — with no server behind it, kept out of
// search, and saying what it is.
//   node app/scripts/demo-sample.test.mjs
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

let pass = 0, fail = 0;
const failures = [];
const ok = (c, name) => { if (c) pass++; else { fail++; failures.push(name); } };
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const build = read('app/scripts/build-demo.mjs');
ok(/process\.env\.VITE_DEMO = '1';/.test(build), 'the sample is the sandbox build (no sign-in, no database)');
ok(/process\.env\.VITE_DEMO_SEED = 'demo';/.test(build) && !/VITE_DEMO_SEED = 'book'/.test(build), 'on the invented demo seed, never the book seed');
ok(/outDir: 'dist-demo'/.test(build), 'into its own folder');

const fb = JSON.parse(read('firebase.json'));
const site = fb.hosting.find((h) => h.site === 'crewdocket-demo');
ok(!!site && site.public === 'app/dist-demo', 'served by its own hosting site');
ok(!!site && JSON.stringify(site.headers).includes('"X-Robots-Tag","value":"noindex, nofollow"'), 'kept out of search engines');
ok(!!site && !(site.rewrites || []).some((r) => r.function), 'with no functions behind it');
ok(/^dist-demo\/$/m.test(read('.gitignore')), 'the build is not committed');

const fs = read('app/src/lib/firestore.js');
ok(/if \(DEMO\) \{ const e = new Error\('That needs your own workspace — this is the sample business\.'\); e\.refused = true; throw e; \}/.test(fs), 'server calls stop politely in the sample');
ok(/if \(SAMPLE\) return;\s+\/\/ the sample business reports to nobody/.test(read('app/src/lib/errorReport.js')) && /const SAMPLE = import\.meta\.env\.VITE_DEMO === '0' \? false : \(import\.meta\.env\.VITE_DEMO === '1' \|\| !!import\.meta\.env\.DEV\);/.test(read('app/src/lib/errorReport.js')) && /import\.meta\.env\.VITE_DEMO === '0'\s*\? false\s*: \(import\.meta\.env\.VITE_DEMO === '1' \|\| !!import\.meta\.env\.DEV\)/.test(read('app/src/lib/demo.js')), 'no crash reports from the sample (same flags as demo.js)');
ok(/!DEMO && \(forced \|\| iosNeedsInstall\(\)\)/.test(read('app/src/lib/InstallHint.svelte')), 'nobody is asked to install the sample');

const root = read('app/src/lib/AuthedRoot.svelte');
ok(/\{#if demo\}[\s\S]{0,200}import\('\.\/DemoWelcome\.svelte'\)/.test(root), 'the welcome loads only in the sample');
const w = read('app/src/lib/DemoWelcome.svelte');
ok(/A sample business/.test(w) && /Nothing here is real/.test(w) && /signup\?ref=demo/.test(w), 'it says it is a sample and offers a real workspace');
ok(/dispatchEvent\(new CustomEvent\('demo:about'\)\)\}>Sample<\/button>/.test(read('app/src/lib/Shell.svelte')), 'the topbar chip says Sample and reopens it');

const seed = read('app/src/lib/seed.js');
ok(/demoWorkspaceSeed/.test(seed), 'the demo seed exists');
ok(/https:\/\/crewdocket-demo\.web\.app\//.test(read('landing/components/landing/site-footer.tsx')) && /crewdocket-demo\.web\.app/.test(read('site/index.html')), 'the home page offers it');

console.log(`demo sample: ${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
