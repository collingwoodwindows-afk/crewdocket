// ─── Console-only tools, one hop off the boot path ─────────────────────
// `main.js` puts `cwc.campaignRetentionReport()` on the console handle, and
// used to reach the campaigns module with a dynamic import of its own. The
// boot-graph plugin (vite.config.js) preloads EVERY dynamic import of the
// entry chunk — that is how App gets its modulepreload — so that one line
// put the whole campaigns module (19 KB gz, plus its graph) in front of the
// sign-in screen's first paint, for a tool nobody calls before signing in.
// This module is the hop: it is tiny, it is on vite.config.js's ON_DEMAND
// list so the entry doesn't even preload it, and the campaigns import below
// is a second-level dynamic import the plugin does not follow. The report
// loads on the first call, exactly as intended.
export async function campaignRetentionReport(opts) {
  const m = await import('./campaigns.svelte.js');
  return m.campaignRetentionReport(opts);
}
