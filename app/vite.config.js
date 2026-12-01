import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { resolve } from 'node:path';

// The customer-facing share pages (?share=… quote and invoice links) are a
// separate branch of the app; crew phones should not preload them.
const CUSTOMER_BRANCH = ['PublicApp', 'QuotePublic', 'InvoicePublic'];

function isCustomerBranch(fileName) {
  const base = fileName.split('/').pop();
  return CUSTOMER_BRANCH.some((n) => base === n || base.startsWith(n + '-') || base.startsWith(n + '.'));
}

// Chunks main.js imports only when something happens — the crash reporter
// loads when there is a crash to report, the console tools when someone types
// one. Never preloaded: a phone that never crashes never fetches it.
const ON_DEMAND = ['errorReport', 'consoleExtras'];
function isOnDemand(fileName) {
  const base = fileName.split('/').pop();
  return ON_DEMAND.some((n) => base.startsWith(n + '-') || base.startsWith(n + '.'));
}

// Strip HTML comments from the emitted index.html (script/style bodies are
// left untouched).
function stripHtmlComments(html) {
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

// THE SERVICE WORKER MUST CHANGE ON EVERY BUILD. sw.js answers a page load
// from its cache and only learns about a new build when sw.js itself changes
// (the browser compares it byte for byte). Its VERSION was a hand-edited
// string that stopped being edited on 2026-10-13 — every deploy after that
// reached nobody whose browser already had the app, until they cleared it.
// This stamps a fresh VERSION into dist/sw.js at the end of every build.
// Keep the LAST builds' code files. A phone with the app open during a deploy
// still runs the old build; when it lazily asks for one of its own chunks
// (the assistant's Confirm, a page it hasn't opened yet) that file has to
// still be there — otherwise hosting answers with index.html and the import
// dies with "text/html is not a valid JavaScript MIME type". So the build no
// longer wipes dist/assets; it only clears files older than two weeks.
function keepRecentAssets() {
  let dir = '';
  return {
    name: 'keep-recent-assets',
    apply: 'build',
    configResolved(config) { dir = resolve(config.root, config.build.outDir, 'assets'); },
    async buildStart() {
      const { readdirSync, statSync, rmSync, existsSync } = await import('node:fs');
      if (!existsSync(dir)) return;
      const cutoff = Date.now() - 14 * 86400000;
      for (const f of readdirSync(dir)) {
        const p = resolve(dir, f);
        try { if (statSync(p).mtimeMs < cutoff) rmSync(p, { force: true }); } catch { /* gone */ }
      }
    }
  };
}

function stampServiceWorker() {
  let outDir = 'dist';
  return {
    name: 'stamp-sw',
    apply: 'build',
    configResolved(config) { outDir = config.build.outDir; },
    async closeBundle() {
      const { readFileSync, writeFileSync, existsSync } = await import('node:fs');
      const { resolve } = await import('node:path');
      const { fileURLToPath } = await import('node:url');
      const f = resolve(fileURLToPath(new URL('.', import.meta.url)), outDir, 'sw.js');
      if (!existsSync(f)) return;
      const stamp = 'cwc-' + new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const src = readFileSync(f, 'utf8');
      const out = src.replace(/const VERSION = '[^']*';/, `const VERSION = '${stamp}';`);
      if (out === src) throw new Error('stamp-sw: no VERSION line in sw.js');
      writeFileSync(f, out);
    }
  };
}

// main.js reaches App through a dynamic import, which vite does not preload.
// Name App's static graph in the document so the browser fetches it in the
// first round trip instead of after the entry chunk parses. CSS goes in as
// real stylesheet links (sw.js precaches `modulepreload|stylesheet` tags).
function bootGraph() {
  let base = '/';
  return {
    name: 'boot-graph',
    apply: 'build',
    configResolved(config) {
      base = config.base || '/';
      if (!base.endsWith('/')) base += '/';
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const lean = stripHtmlComments(html);
        const NL = lean.includes('\r\n') ? '\r\n' : '\n';
        const entry = ctx?.chunk;
        const bundle = ctx?.bundle;
        if (!entry || !bundle) return lean;

        const chunks = new Map();
        for (const [file, out] of Object.entries(bundle)) {
          if (out && out.type === 'chunk') chunks.set(file, out);
        }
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
          for (const sheet of chunk.viteMetadata?.importedCss || []) {
            if (!css.includes(sheet)) css.push(sheet);
          }
        };
        for (const file of entry.dynamicImports || []) {
          if (!isCustomerBranch(file) && !isOnDemand(file)) visit(file);
        }

        const fresh = (file) => !lean.includes('"' + base + file + '"');
        const preloads = js.filter(fresh)
          .map((f) => `<link rel="modulepreload" crossorigin href="${base}${f}">`);
        const sheets = css.filter((f) => fresh(f) && !isCustomerBranch(f))
          .map((f) => `<link rel="stylesheet" crossorigin href="${base}${f}">`);

        let withTags = lean;
        if (preloads.length) {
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

export default defineConfig(({ mode }) => ({
  plugins: [svelte(), bootGraph(), stampServiceWorker(), keepRecentAssets()],
  // DEV ONLY. The sample server (5320) and the emulator server (5321, --mode
  // emulators) run side by side from this folder; sharing one deps cache, a
  // re-bundle by either left the other's open pages asking for a bundle hash
  // that no longer existed ("504 Outdated Optimize Dep" → "Couldn't open").
  cacheDir: mode === 'emulators' ? 'node_modules/.vite-emulators' : 'node_modules/.vite',
  base: '/',
  server: {
    port: Number(process.env.PORT) || 5320,
    // v0 workspace preview hostname; Vite 403s unknown hosts otherwise.
    allowedHosts: [
    'redesign-crewdocket-landing-pag-crewdocket-app-94673eb01db92d01.v0.build',
    'sb-1ugagxoo24v1.vercel.run',
  ],
  },
  // DEV ONLY. These are reached only from lazy chunks, so the dev server
  // found them mid-session, re-bundled its deps, and every page already open
  // asked for the old bundle and got "504 Outdated Optimize Dep" — a lazy
  // route then showed "Couldn't open this page". Pre-bundled at start-up,
  // nothing is discovered late. (Production builds ignore optimizeDeps.)
  optimizeDeps: { include: ['firebase/storage', 'svelte/animate'] },
  build: {
    outDir: 'dist',
    emptyOutDir: false,   // see keepRecentAssets()
    target: 'es2020',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/firebase') || id.includes('node_modules/@firebase')) return 'firebase';
          if (id.includes('node_modules/svelte/')) return 'svelte';
        }
      }
    },
    chunkSizeWarningLimit: 250
  }
}));
