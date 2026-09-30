// Repeat work starts from the trade's rhythm.
//
//   node app/scripts/trade-rhythm.test.mjs
//
// A lawn is mowed weekly, gutters are cleaned twice a year, snow comes with
// storms. "Make this recurring" on a job and a new plan on a client with no
// history both used to open on one window crew's rhythm (every 14 days x 4;
// monthly). They open on the business's trade now. A client WITH history
// still gets the rhythm read off their own visits.

import { installTradeResolvers, resetTradeResolvers, repeatDefaults } from '../src/lib/trades.js';
import { suggestSeries } from '../src/lib/recurring.js';

let pass = 0;
const failures = [];
function ok(cond, name, detail = '') { if (cond) pass++; else failures.push(name + (detail ? ' — ' + detail : '')); }

let tradeNow = 'landscaping';
installTradeResolvers({ rawOverride: (p) => (p === 'trade.key' ? tradeNow : undefined) });
try {
  const lawn = repeatDefaults();
  ok(lawn.days === 7 && lawn.count === 12, 'lawn care: weekly, a dozen ahead', JSON.stringify(lawn));
  ok(suggestSeries({ id: 1, name: 'Jordan' }, []).frequency === 'weekly', 'a new lawn client\'s plan starts weekly');

  tradeNow = 'gutters';
  ok(suggestSeries({ id: 1 }, []).frequency === 'seasonal', 'gutters: twice a year');

  tradeNow = 'snow-removal';
  const snow = repeatDefaults();
  ok(snow.days === 14 && snow.count === 4, 'snow (storm-driven) falls back to the generic form');

  tradeNow = 'landscaping';
  const history = [
    { id: 1, clientId: 1, date: '2026-06-01', status: 'done', total: 45 },
    { id: 2, clientId: 1, date: '2026-06-15', status: 'done', total: 45 },
    { id: 3, clientId: 1, date: '2026-06-29', status: 'done', total: 45 }
  ];
  ok(suggestSeries({ id: 1 }, history).frequency === 'biweekly', "a client's own history still wins (every 2 weeks)");
} catch (e) {
  ok(false, 'could not run', e.stack || e.message);
} finally {
  resetTradeResolvers();
}

console.log(`trade rhythm: ${pass} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
