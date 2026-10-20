// The campaign library a business is handed, and the words the app uses for
// its work.
//
//   node app/scripts/campaign-library.test.mjs
//
// CrewDocket's library was CWC Pro's own marketing: an apology for CWC's
// accidental blast, their Toolcat, bin cleaning at $35 a bin. A gutter
// company would have been handed all of it. Now it is texts for any business
// plus seasonal ones per trade — and none of them may carry a price, a
// dash that doubles the bill, or a token the send path cannot fill.
//
// And the same lens on the screens: a gutter business's client page said
// "Schedule clean". The job word comes from the trade (trades.js jobNoun).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAMPAIGN_TEMPLATES, campaignTemplatesFor } from '../src/lib/campaignLibrary.js';
import { installBusinessResolvers, resetBusinessResolvers } from '../src/lib/business.js';
import { TRADE_KEYS, installTradeResolvers, resetTradeResolvers } from '../src/lib/trades.js';
import { smsParts } from '../src/lib/sms-encoding.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..', 'src');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

let pass = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else failures.push(name + (detail ? ' — ' + detail : ''));
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

function withBusiness(business, trade, fn) {
  const settings = { business, trade: { key: trade } };
  const raw = (p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), settings);
  installBusinessResolvers({ rawOverride: raw, reviewUrl: () => business.reviewUrl || '' });
  installTradeResolvers({ rawOverride: raw });
  try { return fn(); } finally { resetBusinessResolvers(); resetTradeResolvers(); }
}

// ─── 1. Every text ────────────────────────────────────────────────────────
const keys = CAMPAIGN_TEMPLATES.map((t) => t.key);
eq(new Set(keys).size, keys.length, 'every template has its own key');
for (const setup of [
  { business: { name: 'Ridgeline Gutters', ownerName: 'Jordan Blake', reviewUrl: 'https://g.page/r/ridgeline' }, trade: 'gutters' },
  { business: { name: 'Ridgeline Gutters' }, trade: 'landscaping' }
]) {
  withBusiness(setup.business, setup.trade, () => {
    for (const t of CAMPAIGN_TEMPLATES) {
      const body = t.body;
      const filled = body.replace(/\{first\}/g, 'Alexandra').replace(/\{name\}/g, 'Alexandra Whitfield');
      const tag = `${t.key} (${setup.business.ownerName ? 'owner' : 'no owner name'})`;
      ok(body.trim().endsWith('Reply STOP to opt out.'), `${tag}: ends with the opt-out`);
      ok(smsParts(filled).encoding === 'GSM-7', `${tag}: GSM-7 only`, JSON.stringify(smsParts(filled).offenders));
      ok(smsParts(filled).segments <= 2, `${tag}: two segments at most`, String(smsParts(filled).segments));
      ok(!/\$\s?\d/.test(body), `${tag}: no price`);
      ok(!/\{(?!first\}|name\})[A-Za-z]\w*\}/.test(body), `${tag}: only {first}/{name}`);
      ok(!/Toolcat|Collingwood|\bSam\b|maggot|garbage bin|\bCWC\b/i.test(body), `${tag}: nothing of the business it came from`);
      ok(!/\s{2,}|from \.|it's from|undefined|null/.test(body.replace(/\n/g, ' ')), `${tag}: reads cleanly with what is set`, body);
    }
  });
}

// The crew's wordmark is initials when no short name is set — a customer
// must read the business's name, never "Dana from RG".
withBusiness({ name: 'Ridgeline Gutters', ownerName: 'Jordan Blake' }, 'gutters', () => {
  for (const t of CAMPAIGN_TEMPLATES) ok(!/\bRG\b/.test(t.body), `${t.key}: the business by name, not its initials`, t.body);
});

// ─── 2. What each business sees ───────────────────────────────────────────
for (const trade of TRADE_KEYS) {
  const list = campaignTemplatesFor(trade);
  const own = list.filter((t) => Array.isArray(t.trades));
  ok(own.length >= 1, `${trade}: has seasonal texts of its own`, String(own.length));
  ok(list.every((t, i) => i === 0 || !(t.trades === 'any' && Array.isArray(list[i + 1]?.trades))), `${trade}: its own texts come first`);
}
{
  const gutters = campaignTemplatesFor('gutters').map((t) => t.key);
  ok(gutters.includes('gutters-fall') && !gutters.includes('snow-storm') && !gutters.includes('pool-closing'), 'a gutter business is not offered storm mornings or pool closings');
  const all = campaignTemplatesFor('gutters', { all: true });
  eq(all.length, CAMPAIGN_TEMPLATES.length, '"every trade" shows the whole library once');
  eq(new Set(all.map((t) => t.key)).size, CAMPAIGN_TEMPLATES.length, '…with no repeats');
}
withBusiness({ name: 'Ridgeline Gutters', ownerName: 'Jordan Blake' }, 'landscaping', () => {
  const winBack = CAMPAIGN_TEMPLATES.find((t) => t.key === 'reengage').body;
  ok(/another visit\?/.test(winBack), 'the win-back asks for another of THEIR jobs', winBack);
});

// ─── 3. The composer uses it ──────────────────────────────────────────────
{
  const composer = read('lib/CampaignComposer.svelte');
  ok(/campaignTemplatesFor\(tradeKey\(\), \{ all: tplAll \}\)/.test(composer), "the composer shows the business's own trade first");
  ok(!/CAMPAIGN_TEMPLATES/.test(composer), 'and no longer the raw list');
}

// ─── 4. The job word comes from the trade ─────────────────────────────────
{
  const files = ['lib/ClientDrill.svelte', 'routes/Clients.svelte', 'lib/QuoteDrill.svelte', 'lib/ChaseQueue.svelte', 'lib/AssistantPanel.svelte', 'lib/DaySheet.svelte', 'lib/NightBoard.svelte', 'lib/QuickScheduleModal.svelte', 'routes/Dashboard.svelte'];
  const LITERAL = /(['">`])(?:Schedule clean|Book a clean|Last clean|last clean|Cleans completed|Last cleaned|Book first clean|Book another clean|First clean booked|Cleaning conditions)\b/;
  for (const f of files) {
    const live = read(f).split('\n').filter((l) => !/^\s*(\/\/|\*|<!--|\/\*)/.test(l)).join('\n');
    const m = live.match(LITERAL);
    ok(!m, `${f}: no window-cleaning words hard-coded`, m && m[0]);
  }
  const chase = read('lib/ChaseQueue.svelte');
  ok(/since your last \$\{jn\}/.test(chase) && /your next \$\{jn\}\?/.test(chase), "the chase texts customers get use the business's own word");
}

console.log(`campaign library: ${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures.slice(0, 40)) console.log('  ✗ ' + f);
  process.exit(1);
}
