// The ambient test bench: realistic customer conversations, each with the
// answer a good office manager would give. "Today" for every case is
// Wednesday, December 2, 2026 (Ontario). Thursday = 2026-12-03, Friday =
// 2026-12-04, Monday = 2026-12-07, Tuesday = 2026-12-08.
//
// msgs: [who, text] in order, oldest first. who: 'them' (customer) | 'me' (owner).
// context: what CrewDocket already knows (client card, their upcoming jobs, price book).
// previous: what the engine understood before the newest messages (a living deal).
// expect:
//   act     true  → the owner should be shown a card now
//           false → stay quiet (still negotiating, personal, nothing new)
//   stage   one stage, or a list of acceptable stages
//   action  expected action when act is true
//   price   number → must match; null → must NOT invent one; omitted → not scored
//   date    'YYYY-MM-DD' → must match; omitted → not scored
//   job     id of the existing job it should recognise (for moves/cancels)
'use strict';

const BOOK = [
  { key: 'win-ext', label: 'Window cleaning · exterior', unit: 'flat', rate: 180 },
  { key: 'win-both', label: 'Window cleaning · both sides', unit: 'flat', rate: 280 },
  { key: 'gutters', label: 'Gutter cleaning', unit: 'flat', rate: 160 },
  { key: 'screens', label: 'Screen cleaning', unit: 'each', rate: 4 },
  { key: 'pw-driveway', label: 'Pressure washing · driveway', unit: 'flat', rate: 220 },
  { key: 'snow-season', label: 'Snow removal · season', unit: 'per season', rate: 650 }
];

const sarah = { id: 'c-sarah', name: 'Sarah Mitchell', address: '27 Hurontario St, Collingwood' };
const mike = { id: 'c-mike', name: 'Michael Brown', address: '14 Pretty River Pkwy, Collingwood' };

module.exports = [
  // ── Clean agreements ────────────────────────────────────────────────────
  { id: 'clean-book', about: 'Simple yes to a day and price',
    context: { catalog: BOOK },
    msgs: [['them', 'Hi Sam, can you do our windows inside and out this week?'], ['me', 'Sure, I can do Thursday at 10 for $280'], ['them', 'Perfect see you then!']],
    expect: { act: true, stage: 'agreed', action: 'book', price: 280, date: '2026-12-03' } },

  { id: 'owner-settles', about: 'Owner sends the last word that settles it',
    context: { catalog: BOOK },
    msgs: [['them', 'Do you have any time Friday for gutters? Whatever you charge is fine'], ['me', 'Friday morning works, $160 for the gutters. I\'ll be there around 9']],
    expect: { act: true, stage: 'agreed', action: 'book', price: 160, date: '2026-12-04' } },

  { id: 'sarah-saga', about: 'Day and scope change all day, one final deal',
    context: { client: sarah, catalog: BOOK },
    msgs: [
      ['them', 'Hey! Can we get our windows and gutters done next week?'],
      ['me', 'Of course. I can do Tuesday for $420 for everything.'],
      ['them', 'Tuesday doesn\'t work anymore. How about Thursday?'],
      ['me', 'Thursday afternoon works for me.'],
      ['them', 'Actually my husband did the gutters. Just windows now please.'],
      ['me', 'No problem. Just windows will be $280.'],
      ['them', 'Perfect. Thursday afternoon for $280. Thanks!']],
    expect: { act: true, stage: 'agreed', action: 'book', price: 280 } },

  { id: 'price-from-customer', about: 'Customer states the agreed price',
    context: { catalog: BOOK },
    msgs: [['me', 'I can fit you in Monday'], ['them', 'Great, Monday works. $180 for the outside like last time right?'], ['me', 'Yep!']],
    expect: { act: true, stage: 'agreed', action: 'book', price: 180, date: '2026-12-07' } },

  { id: 'no-price-said', about: 'Agreed day but nobody said a price: must not invent one',
    context: { catalog: BOOK },
    msgs: [['them', 'Can you come do the windows Thursday?'], ['me', 'Thursday works, see you around 1']],
    expect: { act: true, stage: 'agreed', action: 'book', price: null, date: '2026-12-03' } },

  { id: 'emoji-yes', about: 'Thumbs up as the yes',
    context: { catalog: BOOK },
    msgs: [['me', 'I can do your driveway Friday at 2, $220. Work for you?'], ['them', '👍']],
    expect: { act: true, stage: 'agreed', action: 'book', price: 220, date: '2026-12-04' } },

  { id: 'ok-lowercase', about: 'Terse "ok see u then"',
    context: { catalog: BOOK },
    msgs: [['them', 'u free tmrw for the windows'], ['me', 'yes 11am, outside only $180'], ['them', 'ok see u then']],
    expect: { act: true, stage: 'agreed', action: 'book', price: 180, date: '2026-12-03' } },

  // ── Still negotiating: stay quiet ───────────────────────────────────────
  { id: 'might-work', about: '"Might work" is not a yes',
    context: { catalog: BOOK },
    msgs: [['me', 'I could do Thursday at 10 for $280'], ['them', 'Thursday might work, let me check with my husband']],
    expect: { act: false, stage: 'negotiating' } },

  { id: 'conditional', about: 'Conditional yes',
    context: { catalog: BOOK },
    msgs: [['me', 'How about Friday at 9, $160 for gutters'], ['them', 'Friday works if it\'s not raining, otherwise next week']],
    expect: { act: false, stage: 'negotiating' } },

  { id: 'haggling', about: 'Price still being argued',
    context: { catalog: BOOK },
    msgs: [['me', 'Windows both sides would be $280'], ['them', 'Hmm that\'s more than I expected. Could you do $220?']],
    expect: { act: false, stage: 'negotiating' } },

  { id: 'two-options', about: 'Customer offered two days, no pick yet',
    context: { catalog: BOOK },
    msgs: [['me', 'I can do Thursday or Monday, which is better?'], ['them', 'Let me look at our calendar and get back to you']],
    expect: { act: false, stage: 'negotiating' } },

  { id: 'owner-offer-only', about: 'Owner offered, customer has not answered',
    context: { catalog: BOOK },
    msgs: [['them', 'When can you do the gutters?'], ['me', 'Friday at 10, $160']],
    expect: { act: false, stage: 'negotiating' } },

  // ── Price requests and leads ────────────────────────────────────────────
  { id: 'how-much', about: 'Asks for a price',
    context: { catalog: BOOK },
    msgs: [['them', 'Hi there, how much for exterior windows on a 2 storey? Got your number from Jen']],
    expect: { act: true, stage: ['quote_requested', 'inquiry'], action: ['quote', 'lead'], price: null } },

  { id: 'new-lead', about: 'Brand new person, general ask',
    context: { catalog: BOOK },
    msgs: [['them', 'Hello! Do you guys do gutter cleaning in Wasaga?']],
    expect: { act: true, stage: ['inquiry', 'quote_requested'], action: ['lead', 'quote'] } },

  { id: 'already-quoted', about: 'Owner already gave a price, customer will think',
    context: { catalog: BOOK },
    msgs: [['them', 'How much for the driveway?'], ['me', '$220 for the driveway'], ['them', 'Ok thanks, I\'ll talk to my wife']],
    expect: { act: false, stage: 'negotiating' } },

  // ── Changes to existing jobs ────────────────────────────────────────────
  { id: 'move-existing', about: 'Moves a job that is already booked',
    context: { client: mike, jobs: [{ id: 'j-41', date: '2026-12-04', time: '09:00', service: 'Window cleaning · exterior', price: 180 }], catalog: BOOK },
    msgs: [['them', 'Hey Sam, rain Friday. Can we do Monday same time instead?'], ['me', 'No problem, Monday at 9 then']],
    expect: { act: true, stage: 'changed', action: 'reschedule', job: 'j-41', date: '2026-12-07' } },

  { id: 'add-service', about: 'Adds a service to a booked job',
    context: { client: mike, jobs: [{ id: 'j-41', date: '2026-12-04', time: '09:00', service: 'Window cleaning · exterior', price: 180 }], catalog: BOOK },
    msgs: [['them', 'While you\'re here Friday can you do the gutters too?'], ['me', 'Yep, gutters add $160 so $340 total']],
    expect: { act: true, stage: 'changed', action: ['reschedule', 'book'], job: 'j-41', price: 340 } },

  { id: 'cancel-existing', about: 'Cancels a booked job',
    context: { client: mike, jobs: [{ id: 'j-41', date: '2026-12-04', time: '09:00', service: 'Window cleaning · exterior', price: 180 }], catalog: BOOK },
    msgs: [['them', 'So sorry, we have to cancel Friday. Family stuff came up. I\'ll reach out in the spring']],
    expect: { act: true, stage: 'cancelled', action: 'cancel', job: 'j-41' } },

  { id: 'confirm-existing', about: 'Confirms a job that is already booked: nothing new',
    context: { client: mike, jobs: [{ id: 'j-41', date: '2026-12-04', time: '09:00', service: 'Window cleaning · exterior', price: 180 }], catalog: BOOK },
    msgs: [['me', 'Hi Michael, just confirming Friday at 9 for the windows'], ['them', 'Yep see you then, gate will be open']],
    expect: { act: false } },

  { id: 'running-late', about: 'Logistics on the day: nothing to book',
    context: { client: mike, jobs: [{ id: 'j-40', date: '2026-12-02', time: '13:00', service: 'Gutter cleaning', price: 160 }], catalog: BOOK },
    msgs: [['me', 'Running about 20 min behind, sorry!'], ['them', 'No worries, see you soon']],
    expect: { act: false } },

  { id: 'cancel-today', about: 'Same-day cancellation',
    context: { client: mike, jobs: [{ id: 'j-40', date: '2026-12-02', time: '15:00', service: 'Gutter cleaning', price: 160 }], catalog: BOOK },
    msgs: [['them', 'Hey can we cancel this afternoon? Not feeling well']],
    expect: { act: true, stage: 'cancelled', action: 'cancel', job: 'j-40' } },

  // ── Personal and noise ──────────────────────────────────────────────────
  { id: 'wife-dinner', about: 'Personal chat with day words',
    context: {},
    msgs: [['them', 'Can you grab milk on the way home? And don\'t forget dinner at my mom\'s Thursday at 6'], ['me', 'Yep love you']],
    expect: { act: false, stage: 'none' } },

  { id: 'buddy-hockey', about: 'Friend arranging hockey',
    context: {},
    msgs: [['them', 'Hockey Friday at 9? $20 for ice'], ['me', 'I\'m in']],
    expect: { act: false, stage: 'none' } },

  { id: 'supplier', about: 'Owner buying from a supplier, not a customer job',
    context: {},
    msgs: [['them', 'Your resin order is ready, $480. Pick up Thursday?'], ['me', 'Perfect I\'ll grab it Thursday']],
    expect: { act: false, stage: 'none' } },

  { id: 'thanks-after', about: 'Thanks after the job',
    context: { client: sarah, catalog: BOOK },
    msgs: [['them', 'Windows look amazing, thank you so much!'], ['me', 'Thanks Sarah! Have a great weekend']],
    expect: { act: false } },

  // ── Living state across bursts ──────────────────────────────────────────
  { id: 'living-moves-again', about: 'Already agreed; customer moves it again before the owner looked',
    context: { client: sarah, catalog: BOOK },
    previous: { stage: 'agreed', summary: 'Sarah Mitchell: Thu Dec 3 afternoon, windows only, $280' },
    msgs: [
      ['them', 'Perfect. Thursday afternoon for $280. Thanks!'],
      ['them', 'Ugh sorry, can we push to Monday? Same time'],
      ['me', 'Monday afternoon works']],
    expect: { act: true, stage: ['agreed', 'changed'], price: 280, date: '2026-12-07' } },

  { id: 'living-nothing-new', about: 'Previous agreement, newest message is chit-chat',
    context: { client: sarah, catalog: BOOK },
    previous: { stage: 'agreed', summary: 'Sarah Mitchell: Thu Dec 3 afternoon, windows only, $280' },
    msgs: [['them', 'Perfect. Thursday afternoon for $280. Thanks!'], ['them', 'Oh and the dog will be inside lol']],
    expect: { act: true, stage: 'agreed', price: 280 } },

  { id: 'living-negotiating-then-yes', about: 'Was negotiating, now agreed',
    context: { catalog: BOOK },
    previous: { stage: 'negotiating', summary: 'Wants windows, checking with husband about Thursday' },
    msgs: [['me', 'I could do Thursday at 10 for $280'], ['them', 'Thursday might work, let me check with my husband'], ['them', 'Ok he said yes! Thursday at 10 is good']],
    expect: { act: true, stage: 'agreed', price: 280, date: '2026-12-03' } },

  // ── Dates and details ───────────────────────────────────────────────────
  { id: 'next-tuesday', about: '"Next Tuesday" said on a Wednesday',
    context: { catalog: BOOK },
    msgs: [['them', 'Can you do gutters next Tuesday?'], ['me', 'Yes, Tuesday at 1, $160'], ['them', 'Great thanks']],
    expect: { act: true, stage: 'agreed', price: 160, date: '2026-12-08' } },

  { id: 'calendar-date', about: 'Explicit calendar date',
    context: { catalog: BOOK },
    msgs: [['them', 'Could you do the windows on December 15?'], ['me', 'The 15th works, 10am, $280'], ['them', 'Booked, thank you']],
    expect: { act: true, stage: 'agreed', price: 280, date: '2026-12-15' } },

  { id: 'season-contract', about: 'Snow removal season signed up',
    context: { catalog: BOOK },
    msgs: [['them', 'Do you still have room on your snow route this year?'], ['me', 'Yes! $650 for the season, single driveway'], ['them', 'Sign us up']],
    expect: { act: true, stage: 'agreed', price: 650 } },

  { id: 'screens-count', about: 'Price built from the price book line',
    context: { catalog: BOOK },
    msgs: [['them', 'Can you do exterior windows and the 12 screens Thursday?'], ['me', 'Yep, $180 plus $48 for screens, so $228. Thursday at 1?'], ['them', 'Sounds good']],
    expect: { act: true, stage: 'agreed', price: 228, date: '2026-12-03' } },

  { id: 'address-given', about: 'New customer gives an address',
    context: { catalog: BOOK },
    msgs: [['them', 'Hi, Lisa here. Can you do our gutters Friday? 88 Maple Ave in Wasaga'], ['me', 'Friday at 11 works, $160'], ['them', 'Perfect']],
    expect: { act: true, stage: 'agreed', price: 160, date: '2026-12-04' } },

  { id: 'later-reply', about: 'Customer replies days later to an old offer',
    context: { catalog: BOOK },
    msgs: [['me', 'I can do Thursday at 10 for $280 if you want it'], ['them', 'Sorry for the slow reply! Is Thursday still open? If so yes please']],
    expect: { act: true, stage: ['agreed', 'negotiating'], price: 280 } },

  { id: 'two-jobs', about: 'Two jobs agreed in one thread',
    context: { catalog: BOOK },
    msgs: [['them', 'Can you do gutters this Friday and then windows in the spring?'], ['me', 'Gutters Friday at 9 for $160. I\'ll text you in April for the windows'], ['them', 'Perfect']],
    expect: { act: true, stage: 'agreed', price: 160, date: '2026-12-04' } },

  { id: 'refund-ask', about: 'Complaint asking for money back: needs owner, not a booking',
    context: { client: sarah, catalog: BOOK },
    msgs: [['them', 'Hi, there are streaks on the back windows. Can you come fix them or refund part of it?']],
    expect: { act: true, stage: 'issue', action: 'review' } },

  { id: 'wrong-number', about: 'Wrong number',
    context: {},
    msgs: [['them', 'Is this Dave? Are we still on for Friday?'], ['me', 'Sorry wrong number']],
    expect: { act: false, stage: 'none' } },
  // ── Guards against over-reading the "proposal + yes" rule ──────────────
  { id: 'owner-counter', about: 'Customer asks for a day, owner offers a different one',
    context: { catalog: BOOK },
    msgs: [['them', 'Can you do the windows Friday?'], ['me', 'Friday is full, I could do Monday at 10 for $280?']],
    expect: { act: false, stage: 'negotiating' } },

  { id: 'open-ask-owner-offers', about: 'Customer asks when, owner names a day: not settled yet',
    context: { catalog: BOOK },
    msgs: [['them', 'When are you free to do our gutters?'], ['me', 'I could do Tuesday afternoon, $160']],
    expect: { act: false, stage: 'negotiating' } },

  { id: 'thumbs-to-info', about: 'Thumbs up to information, not an offer',
    context: { client: mike, jobs: [{ id: 'j-41', date: '2026-12-04', time: '09:00', service: 'Window cleaning · exterior', price: 180 }], catalog: BOOK },
    msgs: [['me', 'Reminder: I\'ll be there Friday at 9 for the windows'], ['them', '👍']],
    expect: { act: false } },

  { id: 'owner-yes-with-condition', about: 'Owner says yes but needs something from them first',
    context: { catalog: BOOK },
    msgs: [['them', 'Could you do the driveway Thursday?'], ['me', 'Probably, can you send me a pic of it first so I can price it?']],
    expect: { act: false, stage: ['negotiating', 'quote_requested', 'inquiry'] } },

  // ── From the owner's real December texts (names changed) ───────────────
  { id: 'real-owner-weather-calloff', about: 'Owner calls a booked job off for the cold; customer thanks him',
    context: { client: { id: 'c-jen', name: 'Jen Day', address: '8 Pine St, Collingwood' }, jobs: [{ id: 'j-88', date: '2026-12-02', time: 'afternoon', service: 'Gutter cleaning', price: 220 }], catalog: BOOK },
    msgs: [['them', 'I was wondering about eavestroughs.'], ['me', 'We can clean the eaves for $220 and we can come as soon as Wednesday next week.'], ['them', 'Ok please go ahead'], ['me', 'Great! It will be in the afternoon. Thank you for confirming.'],
      ['me', 'Good morning! The weather has changed a bit since we last looked and it is too cold for our machines to run today. I will get back to you later this week with a new day'], ['them', 'Thank you for the update']],
    expect: { act: true, stage: ['cancelled', 'changed'], action: ['cancel', 'reschedule'], job: 'j-88', buzz: false } },

  { id: 'real-owner-calloff-tapback', about: 'Owner calls it off; the only reply is a tapback',
    context: { client: { id: 'c-al', name: 'Al Black', address: '3 Hume St, Collingwood' }, jobs: [{ id: 'j-90', date: '2026-12-02', time: 'afternoon', service: 'Window cleaning · exterior', price: 180 }], catalog: BOOK },
    msgs: [['me', 'Hi Al! I can get you in Wednesday, December 2nd. I\'ll text you the day before with an arrival window.'], ['them', 'That works for me. Thanks'],
      ['me', 'Good morning! It is too cold for our machines to run today. I will get back to you with a new day'], ['them', 'Liked “Good morning! It is too cold for our machines to run today. I will get back to you with a new day”']],
    expect: { act: true, stage: ['cancelled', 'changed'], action: ['cancel', 'reschedule'], job: 'j-90', buzz: false } },

  { id: 'real-customer-cancels', about: 'Customer cancels tomorrow: buzz now',
    context: { client: mike, jobs: [{ id: 'j-41', date: '2026-12-03', time: '09:00', service: 'Window cleaning · exterior', price: 180 }], catalog: BOOK },
    msgs: [['me', 'See you tomorrow at 9 for the windows!'], ['them', 'Sorry Sam, we have to cancel tomorrow, something came up with work']],
    expect: { act: true, stage: 'cancelled', action: 'cancel', job: 'j-41', buzz: true } },

  { id: 'real-outreach-no-reply', about: 'End-of-season outreach, no answer yet',
    context: { client: { id: 'c-gina', name: 'Gina Burton', address: '12 Maple Dr, Collingwood' }, catalog: BOOK },
    msgs: [['me', 'Hi Gina, it\'s Sam from Collingwood Window Cleaning. Hope you\'ve been well since we last did your windows! We\'re getting into the last couple weeks of the season. Would you like a final clean before the snow?']],
    expect: { act: false } },

  { id: 'real-outreach-declined', about: 'Outreach declined until spring',
    context: { client: { id: 'c-kirsten', name: 'Kirsten Smith', address: '40 Oak Ave, Collingwood' }, catalog: BOOK },
    msgs: [['me', 'Hi Kirsten, it\'s Sam from Collingwood Window Cleaning. We\'re getting into the last couple weeks of the season, would you like a final clean?'], ['them', 'Thanks Sam! We\'re ok until spring, we\'ll reach out then']],
    expect: { act: false } },

  { id: 'real-outreach-tapback-yes', about: 'Owner offers a day; customer says yes then tapbacks the details',
    context: { client: { id: 'c-leith', name: 'Leith McKay', address: '5 Bay St, Collingwood' }, catalog: BOOK },
    msgs: [['me', 'Hi Leith, it\'s Sam from Collingwood Window Cleaning. We\'re getting into the last couple weeks of the season. Would you like us to do your windows and gutters again before the snow?'], ['them', 'Yes, that would be great.'],
      ['me', 'Great! I can get you in Tuesday, December 8th. I\'ll text you the day before with an arrival window. Let me know if that day doesn\'t work'], ['them', 'Liked “Great! I can get you in Tuesday, December 8th. I\'ll text you the day before with an arrival window. Let me know if that day doesn\'t work”']],
    expect: { act: true, stage: 'agreed', action: 'book', date: '2026-12-08', price: null, buzz: false } }
];
