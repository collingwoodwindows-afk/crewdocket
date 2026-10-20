// The campaign library — ready-to-edit texts for a business to send its book.
//
// Two kinds:
//   · for any business: booking open, in your area, win-back, quote
//     follow-up, review ask, referral ask, year-end thank-you;
//   · seasonal, per trade: spring windows, fall gutter clean-out, snow signup,
//     pool closing… tagged with the trades that sell them.
// The composer shows the business's own trade first, then the ones for
// everyone; "every trade" is one tap away (plenty of crews sell a second
// line — gutters with windows, snow with lawns).
//
// Rules every body keeps:
//   · GSM-7 only — ASCII hyphens and straight quotes. One em dash flips a
//     text to UCS-2 and halves what a segment holds, doubling the bill.
//   · ends "Reply STOP to opt out." (the send path checks for it too);
//   · names the business through business.js at READ time (getters), so a
//     rename shows up in the library the moment it is saved;
//   · no prices. A price in a template is somebody else's price; the owner
//     adds their own.
//   · fills only {first} / {name} at send — anything else is refused there.
//
// Pure: imports only the two leaf modules. Tested in campaign-library.test.

import { ownerFirstName, businessName, reviewUrl } from './business.js';
import { jobNoun, serviceNoun } from './trades.js';

// The trading name, never shortName(): that is the crew's wordmark —
// initials when the owner never set one — and "Dana from TG" reached
// customers that way.
const biz = () => businessName() || 'us';
/** "it's Robin from Ridgeline Gutters" — or just "it's Ridgeline Gutters". */
const hello = () => {
  const first = ownerFirstName();
  const name = businessName();
  if (first && name) return `it's ${first} from ${name}`;
  return name ? `it's ${name}` : `it's ${first || 'us'}`;
};
const sign = () => ownerFirstName() || biz();
const STOP = 'Reply STOP to opt out.';

const ANY = 'any';

/** @type {Array<{key: string, label: string, season: string, icon: string, trades: string[] | 'any', body: string}>} */
export const CAMPAIGN_TEMPLATES = [
  // ─── Window cleaning ───────────────────────────────────────────────────
  {
    key: 'spring-windows', label: 'Spring windows', season: 'Mar–May', icon: 'sun', trades: ['window-cleaning'],
    get body() { return `Hi {first}, ${hello()}. Spring booking is open - windows and screens done before summer, and the first spots of the season go first. Reply BOOK with a day that works. ${STOP}`; }
  },
  {
    key: 'fall-windows', label: 'Fall windows', season: 'Sep–Nov', icon: 'cloud', trades: ['window-cleaning'],
    get body() { return `Hi {first}, ${hello()}. Fall spots are open - clear glass before the grey months set in. Reply BOOK with a day that works and we'll lock you in. ${STOP}`; }
  },
  // ─── Gutters ───────────────────────────────────────────────────────────
  {
    key: 'gutters-fall', label: 'Gutter clean-out', season: 'Oct–Nov', icon: 'home', trades: ['gutters', 'window-cleaning', 'property-maintenance', 'landscaping'],
    get body() { return `Hi {first}, ${hello()}. Leaves are down - time to clear the gutters before freeze-up. We're routing your neighbourhood soon. Reply YES and we'll add you to the run. ${STOP}`; }
  },
  {
    key: 'gutters-spring', label: 'Spring gutter check', season: 'Apr–May', icon: 'check-circle', trades: ['gutters'],
    get body() { return `Hi {first}, ${hello()}. Winter is hard on gutters - clogged downspouts and sagging runs are how basements get wet. Reply CHECK and we'll clear and look over yours. ${STOP}`; }
  },
  // ─── Pressure washing ──────────────────────────────────────────────────
  {
    key: 'wash-spring', label: 'Spring wash', season: 'Apr–Jun', icon: 'droplet', trades: ['pressure-washing'],
    get body() { return `Hi {first}, ${hello()}. Time to wash the winter off - driveways, walkways, siding and decks. Reply WASH and we'll price your place. ${STOP}`; }
  },
  {
    key: 'deck-season', label: 'Deck season', season: 'May–Jul', icon: 'sun', trades: ['pressure-washing', 'painting'],
    get body() { return `Hi {first}, ${hello()}. Deck season is here - a wash and a fresh seal now keeps the boards from greying out by August. Reply DECK for a price. ${STOP}`; }
  },
  // ─── Landscaping ───────────────────────────────────────────────────────
  {
    key: 'spring-cleanup', label: 'Spring cleanup', season: 'Apr–May', icon: 'sun', trades: ['landscaping', 'property-maintenance'],
    get body() { return `Hi {first}, ${hello()}. Spring cleanups are booking now - leaves, beds and the first cut, so the yard starts the season right. Reply YES and we'll get you on the list. ${STOP}`; }
  },
  {
    key: 'lawn-signup', label: 'Weekly lawn care', season: 'Apr–Oct', icon: 'calendar', trades: ['landscaping'],
    get body() { return `Hi {first}, ${hello()}. We have room on our weekly lawn routes this season - same day each week, trimmed and blown off. Reply LAWN and we'll price your property. ${STOP}`; }
  },
  {
    key: 'fall-cleanup', label: 'Fall cleanup', season: 'Oct–Nov', icon: 'cloud', trades: ['landscaping', 'property-maintenance'],
    get body() { return `Hi {first}, ${hello()}. Fall cleanups are booking - leaves off the lawn and beds put to bed before the snow. Reply YES and we'll add you to the route. ${STOP}`; }
  },
  // ─── Snow ──────────────────────────────────────────────────────────────
  // Contracted, then reactive: signup before anyone thinks of it, the
  // property manager (who buys on reliability), the homeowner (who buys on
  // not shovelling), and the storm-morning note that sells nothing at all.
  {
    key: 'snow-season-open', label: 'Snow signup open', season: 'Sep–Oct', icon: 'clock', trades: ['snow-removal', 'landscaping', 'property-maintenance'],
    get body() { return `Hi {first}, ${hello()}. Snow signup is open for this winter. Book before the first storm and your rate is set for the season. Reply SNOW for a price on your place. ${STOP}`; }
  },
  {
    key: 'snow-commercial', label: 'Snow - commercial', season: 'Sep–Nov', icon: 'snow', trades: ['snow-removal'],
    get body() { return `Hi {first}, ${hello()}. We're taking on snow contracts this winter - lots, sidewalks and salting, cleared before your doors open. Seasonal or per storm. Reply SNOW and I'll price your property. ${STOP}`; }
  },
  {
    key: 'snow-residential', label: 'Snow - driveways', season: 'Oct–Dec', icon: 'snow', trades: ['snow-removal', 'landscaping'],
    get body() { return `Hi {first}, ${hello()}. Driveway clearing this winter - done before you leave in the morning, one seasonal rate. Reply SNOW to get on the route. ${STOP}`; }
  },
  {
    // Not a sale: read one-handed, in the dark, by people who already paid.
    key: 'snow-storm', label: 'Storm morning', season: 'Dec–Mar', icon: 'clock', trades: ['snow-removal'],
    get body() { return `Hi {first}, ${sign()} here. We're out on the route this morning and you're on the list - no need to call. Reply if anything needs a second pass. ${STOP}`; }
  },
  // ─── Holiday lighting ──────────────────────────────────────────────────
  {
    key: 'lights-signup', label: 'Holiday lights', season: 'Oct–Nov', icon: 'star', trades: ['holiday-lighting', 'window-cleaning', 'gutters', 'landscaping'],
    get body() { return `Hi {first}, ${hello()}. We hang holiday lights - supply, install and takedown in January. Spots fill fast once the cold comes. Reply LIGHTS for a quote. ${STOP}`; }
  },
  {
    key: 'lights-takedown', label: 'Lights takedown', season: 'Jan', icon: 'clock', trades: ['holiday-lighting'],
    get body() { return `Hi {first}, ${hello()}. We're booking light takedowns now - down, sorted and stored safely for next year. Reply DOWN with a day that works. ${STOP}`; }
  },
  // ─── Painting ──────────────────────────────────────────────────────────
  {
    key: 'exterior-paint', label: 'Exterior painting', season: 'Apr–Jun', icon: 'home', trades: ['painting'],
    get body() { return `Hi {first}, ${hello()}. Exterior painting books up fast - we're setting the summer schedule now. Reply PAINT for a free estimate. ${STOP}`; }
  },
  // ─── Pools ─────────────────────────────────────────────────────────────
  {
    key: 'pool-opening', label: 'Pool opening', season: 'Apr–May', icon: 'sun', trades: ['pools'],
    get body() { return `Hi {first}, ${hello()}. Pool openings are booking - cover off, water balanced and ready for the first warm weekend. Reply OPEN with a day that works. ${STOP}`; }
  },
  {
    key: 'pool-closing', label: 'Pool closing', season: 'Aug–Sep', icon: 'clock', trades: ['pools'],
    get body() { return `Hi {first}, ${hello()}. Pool closings are booking - winterized properly so spring is a quick opening, not a cleanup. Reply CLOSE with a day that works. ${STOP}`; }
  },
  // ─── Property maintenance / general ───────────────────────────────────
  {
    key: 'seasonal-checkup', label: 'Seasonal checkup', season: 'Spring / fall', icon: 'check-circle', trades: ['property-maintenance', 'general'],
    get body() { return `Hi {first}, ${hello()}. We're booking seasonal checkups - the small fixes caught now are the big ones you don't pay for later. Reply YES and we'll set a time. ${STOP}`; }
  },
  // ─── For any business ─────────────────────────────────────────────────
  {
    key: 'booking-open', label: 'Booking is open', season: 'Any', icon: 'calendar', trades: ANY,
    get body() { return `Hi {first}, ${hello()}. Our schedule for the season is open and the good days go first. Reply BOOK with a day that works and we'll lock you in. ${STOP}`; }
  },
  {
    key: 'in-your-area', label: 'In your area', season: 'Any', icon: 'map-pin', trades: ANY,
    get body() { return `Hi {first}, ${hello()}. We're working in your neighbourhood next week, so it's an easy time to add your place. Reply YES and we'll fit you in. ${STOP}`; }
  },
  {
    key: 'reengage', label: 'Been a while', season: 'Any', icon: 'clock', trades: ANY,
    get body() { return `Hi {first}, it's been a while! Ready for another ${jobNoun()}? Reply with a day that works and I'll get you on the calendar. - ${sign()}, ${biz()}. ${STOP}`; }
  },
  {
    key: 'quote-chase', label: 'Quote follow-up', season: 'Any', icon: 'check-circle', trades: ANY,
    get body() { return `Hi {first}, ${sign()} from ${biz()} - just making sure you got the quote we sent over. Any questions, I'm right here. Want me to lock in a date? ${STOP}`; }
  },
  {
    key: 'review-push', label: 'Review request', season: 'Any', icon: 'check-circle', trades: ANY,
    get body() {
      const url = reviewUrl();
      return `Hi {first}, thanks again for choosing ${businessName() || biz()}! If you were happy with the work, a quick Google review goes a long way${url ? ': ' + url : ' - just search our name'}. - ${sign()}. ${STOP}`;
    }
  },
  {
    key: 'referral', label: 'Referral ask', season: 'Any', icon: 'clients', trades: ANY,
    get body() { return `Hi {first}, ${hello()}. If a neighbour or friend could use ${serviceNoun() || 'our work'}, send them our way - we'll look after them the way we look after you. Thanks! ${STOP}`; }
  },
  {
    // The one message that asks for nothing — what makes the next one land.
    key: 'year-end-thanks', label: 'Year-end thank-you', season: 'Dec', icon: 'check-circle', trades: ANY,
    get body() { return `Hi {first}, ${hello()}. No sales pitch - just a thank you for your business this year. It's been a good one because of customers like you. See you in the new year. ${STOP}`; }
  }
];

/**
 * The library for a business: its own trade's templates first, then the ones
 * for every business. `all` adds every other trade's seasonal texts after.
 */
export function campaignTemplatesFor(tradeKey, { all = false } = {}) {
  const t = String(tradeKey || '');
  const mine = CAMPAIGN_TEMPLATES.filter((x) => Array.isArray(x.trades) && x.trades.includes(t));
  const any = CAMPAIGN_TEMPLATES.filter((x) => x.trades === ANY);
  if (!all) return [...mine, ...any];
  const rest = CAMPAIGN_TEMPLATES.filter((x) => Array.isArray(x.trades) && !x.trades.includes(t));
  return [...mine, ...any, ...rest];
}
