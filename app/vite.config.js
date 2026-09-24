import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// CWC Pro — Svelte 5 SPA.
// Lives at the SITE ROOT now (was at /v2/). Crew bookmarks and PWA installs
// stay valid because the URL never changed for them — only what's served
// changed. The legacy app moved to /legacy/.
//
// `emptyOutDir: false` because public/ also holds legacy JS/CSS we don't
// want wiped on every build. The build emits `index.html`, `assets/`,
// `manifest.json`, `sw.js` — we list them in vite's `public/` source so
// they get copied alongside the bundle.
//
// ─── TWO PROJECTS, ONE CODEBASE ────────────────────────────────────────────
// `--mode crewdocket` loads v2/.env.crewdocket (vite reads `.env.[mode]` out
// of the directory holding this file) and points the whole bundle at the
// `crewdocket` Firebase project through v2/src/lib/env.js. Everything else —
// base, chunking, target — is identical, because the two builds are the same
// product and any divergence there is a bug waiting for a customer to find.
//
// The crewdocket build writes to a DIFFERENT TREE, `../public-crewdocket`,
// and that is the whole safety story. `public/` is Sam's live window-cleaning
// business: it is what `./deploy.sh` uploads and what the git rollback lever
// restores. If a crewdocket-pointed bundle could land there, one ordinary
// deploy would repoint the live crew's phones and the live customer share
// links at an empty staging database — silently, with a green build log. So
// it cannot land there. Separate outDir, separate hosting config, separate
// command.
//
// Because that tree holds nothing but this build's output, it is also the one
// outDir we can legitimately empty on every run — no stale-asset sweep script
// needed, and no chance of the 22 MB accumulation public/assets grew.
const HERE = dirname(fileURLToPath(import.meta.url));

// Files the hosting root needs that this build does not emit.
//
// They live in `public/` (the site root), not `v2/public/`, so vite never
// sees them — but BOTH shells reference them at absolute `/` paths:
// index.html's <link rel="icon">, and manifest.json's icons array, which is
// what the browser reads to decide whether the app is installable at all.
// Sam's tree has them committed. The crewdocket tree is built from nothing,
// so they have to be carried across or the crew's PWA install has no icon and
// every `/icon-192.svg` request falls through the `**` rewrite and answers
// with index.html.
const ROOT_STATICS = ['icon-192.svg', 'icon-512.svg', 'robots.txt'];

function carryRootStatics() {
  let outDir = '';
  return {
    name: 'cwc-carry-root-statics',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    closeBundle() {
      const from = resolve(HERE, '..', 'public');
      const to = resolve(HERE, outDir);
      mkdirSync(to, { recursive: true });
      const carried = [];
      for (const name of ROOT_STATICS) {
        const src = join(from, name);
        if (!existsSync(src)) continue;
        copyFileSync(src, join(to, name));
        carried.push(name);
      }
      if (carried.length) {
        console.log(`[crewdocket] carried ${carried.join(', ')} into ${outDir}`);
      }
    }
  };
}

// ─── THE CONSOLE TAKES THE FONTS AND NOTHING ELSE ──────────────────────────
//
// `v2/public/` is vite's publicDir, so its whole contents are copied verbatim
// into EVERY build's outDir. It holds `fonts/`, `manifest.json` and `sw.js`.
//
// The first ops build shipped all three, and two of them must never exist on
// the console's origin:
//
//   · sw.js — the PRODUCT's service worker, with the product's cache names and
//     the `CWC_SW_UPDATED` protocol strings that docs/crewdocket-rollout.md §7
//     freezes. ops.html does not register it, so it would sit there inert —
//     until something fetched it, and then a worker built to cache a tenant
//     app would be controlling the operator console's origin. §1.3 rules the
//     console has NO service worker; a file that only happens not to be
//     registered is not that.
//   · manifest.json — declares the PRODUCT's name, icons and start_url. It
//     makes the console installable, names a business on a page whose own
//     <title> is deliberately "Console", and points start_url at a route that
//     does not exist here.
//
// So the ops build sets `publicDir: false` and this plugin carries the one
// directory it actually needs. An allowlist, not a sweep: a future file
// dropped into v2/public/ lands in the product and does not silently appear on
// the operator origin.
function carryOpsFonts() {
  let outDir = '';
  return {
    name: 'ops-carry-fonts',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    closeBundle() {
      const from = resolve(HERE, 'public', 'fonts');
      const to = resolve(HERE, outDir, 'fonts');
      if (!existsSync(from)) return;
      mkdirSync(to, { recursive: true });
      let n = 0;
      for (const name of readdirSync(from)) {
        copyFileSync(join(from, name), join(to, name));
        n++;
      }
      console.log(`[ops] carried ${n} font file(s); sw.js and manifest.json were NOT copied`);
    }
  };
}

// ─── THE BOOT GRAPH WAS DISCOVERABLE A ROUND TRIP TOO LATE ─────────────────
//
// MEASURED 2026-09-09 on the deployed build: TTFB 764 ms, and App (136 KB on
// the wire), firebase (113 KB) and campaigns all START at 1519 ms — the instant
// the 40 KB entry chunk finished parsing. The HTML had been in the browser's
// hands for 700 ms by then and named none of them. It could not: they are
// reached through `import('./App.svelte')` in src/main.js, and vite emits no
// modulepreload for a dynamic import's transitive graph. First paint was
// 2484 ms, and that round trip is a straight slice of it.
//
// So the emitted document names them. Every filename is read out of the
// BUNDLE OBJECT at build time — there is not one hash and not one chunk name
// written down here, which is what keeps this correct across a re-split of
// App.svelte or a rename of anything it reaches.
//
// WHAT IS DELIBERATELY LEFT OUT is the customer branch. `?share=…` invoice and
// quote links boot `PublicApp` instead of `App`; those three components and
// their stylesheets are 165 KB the crew app never renders, and preloading them
// would spend a cleaner's metered data on a screen only a customer opens. That
// list names SOURCE components, not emitted chunks — it survives rehashing,
// and v2/public/sw.js's install filter is written against the same three names
// for the same reason.
const CUSTOMER_BRANCH = ['PublicApp', 'QuotePublic', 'InvoicePublic'];

function isCustomerBranch(fileName) {
  const base = fileName.split('/').pop();
  return CUSTOMER_BRANCH.some((n) => base === n || base.startsWith(n + '-') || base.startsWith(n + '.'));
}

// Remove `<!-- … -->` nodes from the EMITTED document only. The source keeps
// every word: v2/index.html is 22 KB of which the overwhelming majority is
// comment prose — the tenant swap list, the SW rationale, the font licensing
// note — and firebase.json serves index.html `no-store`, so all of it was
// re-downloaded on every cold launch of every crew phone, forever.
//
// COMMENT NODES ONLY, and nothing else:
//   · `<!doctype html>` is not a comment and is never matched.
//   · `<script>` and `<style>` bodies are copied through byte for byte — the
//     share-link shim at the top of index.html is full of `//` lines that are
//     JS comments, not HTML ones, and removing them would delete live code.
//   · An unterminated `<!--` is left exactly as found rather than eating the
//     rest of the document.
// Blank-line runs left behind by a removed comment collapse to one newline,
// outside script/style only.
function stripHtmlComments(html) {
  // The collapsed run keeps the document's OWN newline rather than forcing
  // "\n": public/index.html is a committed build artifact with CRLF endings,
  // and mixing the two inside one file makes every future diff of it unreadable
  // for a saving of one byte per blank line.
  const tidy = (seg) => seg.replace(/(?:[ \t]*(\r?\n)){2,}/g, (m, nl) => nl);
  let out = '';
  let rest = html;
  while (rest.length) {
    const rawAt = rest.search(/<(?:script|style)\b/i);
    const cmtAt = rest.indexOf('<!--');
    if (cmtAt < 0 && rawAt < 0) { out += tidy(rest); break; }
    if (cmtAt >= 0 && (rawAt < 0 || cmtAt < rawAt)) {
      out += tidy(rest.slice(0, cmtAt));
      const end = rest.indexOf('-->', cmtAt + 4);
      if (end < 0) { out += rest.slice(cmtAt); break; }
      rest = rest.slice(end + 3);
      continue;
    }
    out += tidy(rest.slice(0, rawAt));
    const after = rest.slice(rawAt);
    const tag = /^<(script|style)\b/i.exec(after)[1].toLowerCase();
    const close = new RegExp('</' + tag + '\\s*>', 'i').exec(after);
    if (!close) { out += after; break; }
    out += after.slice(0, close.index + close[0].length);
    rest = after.slice(close.index + close[0].length);
  }
  return out;
}

// One `transformIndexHtml` post-hook does both jobs, because both need the
// FINAL document — after vite has injected its own script and stylesheet tags.
// In a build, the hook's context carries the output bundle and this html's
// entry chunk, so the dependency walk needs no state smuggled out of
// generateBundle.
//
// THE TWO TAG FORMS ARE NOT INTERCHANGEABLE, and the choice is load-bearing:
//   · JS gets `rel="modulepreload"`.
//   · CSS gets `rel="stylesheet"` and NOT `rel="preload" as="style"`, because
//     v2/public/sw.js's BOOT_TAG_RE matches `modulepreload|stylesheet` only —
//     an `as="style"` preload would silently drop App's stylesheet out of the
//     offline precache, and a crew phone on a driveway would paint the whole
//     product unstyled.
// The stylesheet links go at the END of `<head>`, which is exactly where vite's
// own runtime loader appends them today. Cascade order is therefore unchanged:
// the entry stylesheet still comes first, App's still comes after it, and the
// inline boot styles above are still overridden by both.
function bootGraphAndLeanDocument() {
  let base = '/';
  return {
    name: 'cwc-boot-graph',
    apply: 'build',
    configResolved(config) {
      base = config.base || '/';
      if (!base.endsWith('/')) base += '/';
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const lean = stripHtmlComments(html);
        // The document's own newline, so injected tags never mix CRLF and LF
        // into a committed build artifact.
        const NL = lean.includes('\r\n') ? '\r\n' : '\n';
        const entry = ctx?.chunk;
        const bundle = ctx?.bundle;
        if (!entry || !bundle) return lean;

        const chunks = new Map();
        for (const [file, out] of Object.entries(bundle)) {
          if (out && out.type === 'chunk') chunks.set(file, out);
        }

        // The static closure of each dynamically-imported chunk — the same set
        // vite writes into the entry's own `__vite__mapDeps` table for that
        // import site, derived from the graph instead of parsed back out of it.
        // Static imports only: a route reached by a dynamic import from INSIDE
        // App is a second level down and is not part of the boot graph.
        const js = [];
        const css = [];
        const seen = new Set([entry.fileName]);
        const visit = (file) => {
          if (seen.has(file)) return;
          seen.add(file);
          const chunk = chunks.get(file);
          if (!chunk) return;
          js.push(file);
          for (const dep of chunk.imports || []) visit(dep);
          // A chunk's OWN stylesheet is recorded after its dependencies', which
          // is the order vite's runtime loader appends them in — a dependency's
          // sheet first, the importer's last. Emitting these as real stylesheet
          // links moves them from runtime-append into the document, so the
          // order has to be reproduced and not merely approximated: flipping
          // two sheets flips which of two equal-specificity rules wins.
          for (const sheet of chunk.viteMetadata?.importedCss || []) {
            if (!css.includes(sheet)) css.push(sheet);
          }
        };
        for (const file of entry.dynamicImports || []) {
          if (isCustomerBranch(file)) continue;
          visit(file);
        }

        // A tag vite already emitted is not emitted twice — the svelte chunk
        // and the entry stylesheet are in the document before we arrive.
        const fresh = (file) => !lean.includes('"' + base + file + '"');
        const preloads = js.filter(fresh)
          .map((f) => `<link rel="modulepreload" crossorigin href="${base}${f}">`);
        const sheets = css.filter((f) => fresh(f) && !isCustomerBranch(f))
          .map((f) => `<link rel="stylesheet" crossorigin href="${base}${f}">`);
        if (!preloads.length && !sheets.length) return lean;

        let withTags = lean;
        if (preloads.length) {
          // Straight after <head>, where the preload scanner reaches them in
          // the first packet — ahead of everything, because a modulepreload
          // carries no cascade and cannot change how anything renders.
          // `<head(?:\s…)?>` and not `<head[^>]*>`: the loose form also matches
          // `<header>`, and a document whose head tag was ever absent would get
          // its preloads injected into the body's first header element.
          withTags = withTags.replace(/([ \t]*)(<head(?:\s[^>]*)?>)/i,
            (m, indent, open) => indent + open + NL + preloads.map((t) => indent + '  ' + t).join(NL));
        }
        if (sheets.length) {
          withTags = withTags.replace(/([ \t]*)(<\/head>)/i,
            (m, indent, close) => sheets.map((t) => indent + '  ' + t).join(NL) + NL + indent + close);
        }
        return withTags;
      }
    }
  };
}

// SAY OUT LOUD WHICH FIREBASE PROJECT THIS BUNDLE WILL TALK TO.
//
// The failure this exists to prevent has no other symptom. A build pointed at
// the wrong project succeeds, prints a green "built in Ns", produces a working
// app — and that app reads and writes somebody else's database. Nothing in the
// deploy chain after this point can tell the two apart: the file names are the
// same, the sizes are within bytes, and the hosting upload is happy either way.
// The only moment the truth is cheap to see is right here, so print it.
//
// Reads the RESOLVED env, not the mode, on purpose: the question that matters
// is "which project id did .env.<mode> actually put in the bundle", and an
// env file that failed to load answers it correctly by showing the fallback.
function announceTarget(ops) {
  return {
    name: 'cwc-announce-target',
    apply: 'build',
    configResolved(config) {
      // THE OPERATOR CONSOLE READS A DIFFERENT VARIABLE, so it has to be
      // announced from a different variable. `src/ops-main.js` boots from
      // VITE_OPS_FB_*, never from VITE_FB_*, and printing the product's
      // project id over an ops build would state — in the one line written to
      // be believed — that the console talks to Sam's live business. It does
      // not. An unset ops project is announced as NOT CONFIGURED rather than
      // falling back to anything, because the console's honest behaviour when
      // unconfigured is to create no Firebase app at all and 404 every
      // visitor.
      const project = ops
        ? (config.env?.VITE_OPS_FB_PROJECT_ID || 'NOT CONFIGURED — this build will 404 every visitor')
        : (config.env?.VITE_FB_PROJECT_ID || 'cwc-pro-34d0f (compiled fallback)');
      const house = !ops && !config.env?.VITE_FB_PROJECT_ID;
      const line = '─'.repeat(64);
      console.log('\n' + line);
      if (ops) console.log('  OPERATOR CONSOLE — not the product, not Sam\'s business');
      console.log(`  FIREBASE PROJECT : ${project}${house ? "   ← Sam's live business" : ''}`);
      console.log(`  mode             : ${config.mode}`);
      console.log(`  out              : ${config.build.outDir}      base: ${config.base}`);
      console.log(line + '\n');
    }
  };
}

// ─── THE CONTROL PLANE BOUNDARY, ENFORCED BY THE BUNDLER ───────────────────
//
// The operator console (`ops.html` → `src/ops-main.js` → `routes/ops/` +
// `lib/ops/`) is a SECOND APPLICATION that happens to be built by this config.
// docs/control-plane.md §1.3 requires it to share zero code with the product,
// and this plugin is what makes that a build failure instead of a convention.
//
// Any module that resolves into `v2/src` but not into one of ALLOWED fails the
// ops build and names the importer. §1.3's reasoning: `store.svelte.js` is a
// module singleton, `weather.svelte.js` caches by day with no region key, and
// `ai.svelte.js` persists a thread under a fixed key. A console that imported
// the product's store would inherit all three and cross tenants inside one page
// session.
//
// It is also what keeps the whole console one `git mv` from `control/`, which
// is where §7 says it belongs the day the second Firebase project exists.
//
// THE ONE NAMED EXCEPTION is `lib/tenantRegistry.svelte.js`, and it is a
// decision rather than an oversight — see the header of `src/ops-main.js`. It
// is the registry's normaliser and the contract pin against
// `functions/controlPlane.js`; it has ZERO imports of its own, so admitting it
// admits nothing else; and its own header says it "IS NOT PART OF THE PRODUCT"
// and moves to `control/` unchanged. Wiring it here is how the two duplicate
// console data layers were collapsed into one direction of flow instead of two
// opinions about whether a tenant is healthy.
function opsBoundary(root) {
  const SRC = resolve(root, 'src');
  const ALLOWED = [
    resolve(SRC, 'lib/ops'),
    resolve(SRC, 'routes/ops'),
    resolve(SRC, 'ops-main.js'),
    resolve(SRC, 'lib/tenantRegistry.svelte.js')
  ];
  const inside = (p, dir) => p === dir || p.startsWith(dir + '/') || p.startsWith(dir + '\\');
  return {
    name: 'ops-boundary',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || source.startsWith('\0')) return null;
      // Only relative/absolute specifiers can reach the product; bare ones
      // (svelte, firebase/*) are node_modules and are fine by construction.
      if (!source.startsWith('.') && !source.startsWith('/')) return null;
      return this.resolve(source, importer, { skipSelf: true }).then((r) => {
        if (!r) return null;
        const id = resolve(r.id.split('?')[0]);
        if (!inside(id, SRC)) return r;             // node_modules, or outside v2/src
        if (ALLOWED.some((dir) => inside(id, dir))) return r;
        throw new Error(
          '[ops-boundary] the control plane may not import from the product.\n' +
          '  importer: ' + importer + '\n' +
          '  imported: ' + id + '\n' +
          '  Reachable from the console: src/lib/ops/, src/routes/ops/, src/ops-main.js\n' +
          '  and src/lib/tenantRegistry.svelte.js — nothing else.\n' +
          '  See docs/control-plane.md §1.3 — a console that imports the product\'s\n' +
          '  store inherits three module singletons and crosses tenants in one\n' +
          '  page session. Duplicate the pure function instead; that is what\n' +
          '  lib/ops/format.js is.'
        );
      });
    }
  };
}

export default defineConfig(({ mode }) => {
  const crewdocket = mode === 'crewdocket';
  // THE OPERATOR CONSOLE. `--mode ops` swaps the entry, the output tree and
  // the boundary check in one move, and it is the ONLY invocation that builds
  // ops.html. See THE TWO ENTRIES below.
  const ops = mode === 'ops';

  return {
    plugins: [
      svelte(),
      announceTarget(ops),
      bootGraphAndLeanDocument(),
      ...(crewdocket ? [carryRootStatics()] : []),
      ...(ops ? [opsBoundary(HERE), carryOpsFonts()] : [])
    ],
    base: '/',
    // The console takes no publicDir sweep. See carryOpsFonts() — v2/public/
    // holds the product's sw.js and manifest.json, and neither may land on the
    // operator origin.
    ...(ops ? { publicDir: false } : {}),
    // Dev server: honor a PORT env override (Claude Code preview assigns one
    // when 5173 is taken by another session); default stays vite's 5173.
    // The console gets a port of its own so it can run BESIDE the product
    // rather than instead of it — the two are different apps and comparing
    // them side by side is the point.
    server: {
      port: ops ? (Number(process.env.OPS_PORT) || 5199) : (Number(process.env.PORT) || 5173)
    },
    build: {
      // THREE TREES, AND public-ops/ IS NOT public/. That is the whole safety
      // story for the console and it is structural rather than careful:
      // `public/` is what ./deploy.sh uploads to Sam's live business, so
      // anything sitting in it ships to every crew phone on the fleet. An
      // operator console served from the tenant origin is the failure §1.2 was
      // written to prevent — not because the guard would let anyone in, but
      // because the bundle whose job is to reach every other business's book
      // would be downloaded by every crew member in every business, and it
      // would be pointed at the tenant's own Firebase project while doing it.
      outDir: ops ? '../public-ops' : crewdocket ? '../public-crewdocket' : '../public',
      // NEVER true for the default build. `../public` holds legacy/, dist/,
      // the icons and the customer-portal shim, none of which vite can
      // regenerate. Safe — and wanted — for the crewdocket and ops trees,
      // which are build output and nothing else.
      emptyOutDir: crewdocket || ops,
      target: 'es2020',
      sourcemap: false,
      rollupOptions: {
        // ─── THE TWO ENTRIES ─────────────────────────────────────────────
        // `index.html` is the product. `ops.html` is the operator console.
        // Both are named here so neither is implicit — vite defaults to a lone
        // `index.html`, and a second entry that is not written down is a second
        // entry nobody maintains.
        //
        // THEY DO NOT BUILD IN THE SAME PASS, AND THAT IS DELIBERATE. Rollup
        // hoists modules shared between entries into shared chunks, and these
        // two entries share `svelte` and `firebase` — so building them together
        // rewrites the product's `firebase-*.js` to include the auth and
        // firestore surface the CONSOLE needs, changing a chunk every crew
        // phone downloads in order to ship a page none of them may open. It
        // also has nowhere safe to land: one outDir cannot be both `public/`
        // and `public-ops/`, and firebase.ops.json points at a separate hosting
        // site precisely so the console has an origin of its own.
        //
        // So the mode selects the entry, and `npm run build` provably emits
        // exactly what it emitted before this file grew an ops branch.
        input: ops
          ? { ops: resolve(HERE, 'ops.html') }
          // Keyed `index`, not `main`: with an object input rollup names the
          // entry chunk after its KEY, so `main` would rename the product's
          // emitted `assets/index-*.js` to `assets/main-*.js` — a change to the
          // live tree, and to what scripts/clean-assets.mjs sweeps, bought for
          // nothing.
          : { index: resolve(HERE, 'index.html') },
        output: {
          // Code-split the biggest dependencies into their own chunks so the
          // initial bundle parses faster on mobile data. Firebase alone is
          // ~300KB; pulling it out + the legacy hash router/util layer lets
          // the first paint land sooner.
          manualChunks(id) {
            // NOT SPLIT YET — and the half-measure is worse than nothing, so
            // it is written down rather than half-shipped. Measured 2026-09-09:
            // firebase-*.js is 593 KB raw / 138 KB gz, fetched 1519-2050 ms on
            // every launch, signed in or not, and roughly 25-35 KB gz of it is
            // firebase/storage — reachable from exactly one module
            // (src/lib/photos.js) whose only two importers are authed-only.
            //
            // A `firebase-storage` chunk rule here only helps if photos.js also
            // imports the subpackage dynamically; on its own it splits the same
            // bytes into a second file that App still imports statically, which
            // buys one extra request and zero saved bytes. The two edits are one
            // change, and the second is blocked on a one-line rewrite in
            // v2/scripts/photo-tombstone.test.mjs:188 — see docs/MOBILE-PERF-PROGRAM.md,
            // bundle-08, for the three edits that have to land together.
            //
            // firestore and auth are deliberately NOT candidates: firestore.js
            // initialises app/auth/db at module evaluation and the store, the
            // auth watcher and every operator-facing listener hang off that.
            // They stay eager, permanently.
            if (id.includes('node_modules/firebase')) return 'firebase';
            if (id.includes('node_modules/@firebase')) return 'firebase';
            if (id.includes('node_modules/svelte/')) return 'svelte';
          }
        }
      },
      // 700 KB was a bar nothing could trip: the two largest chunks in the tree
      // measured 502,918 B and 593,390 B on 2026-09-09 and every build printed
      // clean. 250 KB makes them visible in the build log. The log is only the
      // cheap half — the load-bearing half is the boot-budget assertion in
      // v2/scripts/mobile-standard.test.mjs, which fails rather than warns.
      // Warnings fire on this tree until the auth-boundary split lands. That is
      // the point; do not raise this back to silence them.
      chunkSizeWarningLimit: 250
    }
  };
});
