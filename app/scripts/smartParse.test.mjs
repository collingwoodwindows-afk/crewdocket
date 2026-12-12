// smartParse test suite — run: node v2/scripts/smartParse.test.mjs
// Zero deps. Reference moment is fixed: Wednesday 2026-07-08 14:00 local.
import {
  parseMessage, best, highlightSegments, draftReply, claimsPaid,
  threadInsight, setInsightTuningSource, INSIGHT_DEFAULTS
} from '../src/lib/comms/smartParse.js';

const REF = new Date(2026, 6, 8, 14, 0, 0).getTime(); // Wed Jul 8 2026, 2pm
let pass = 0, fail = 0;
const failures = [];

function t(name, text, expect, atMs = REF) {
  const p = parseMessage(text, atMs);
  const b = best(p);
  const got = {
    date: b?.dateISO ?? null,
    time: b?.time ?? null,
    intent: p.intent ?? null
  };
  const want = { date: expect.date ?? null, time: expect.time ?? null, intent: expect.intent ?? null };
  const ok = ['date', 'time', 'intent'].every(k => want[k] === undefined || got[k] === want[k]);
  if (ok) pass++;
  else { fail++; failures.push({ name, text, want, got, all: p.candidates.map(c => c.label + ' (' + c.confidence + ')') }); }
}

// ── Relative days ──
t('tomorrow', 'Can you come tomorrow?', { date: '2026-07-09', intent: 'book' });
t('tomorrow typo', 'tomorow works for us', { date: '2026-07-09', intent: 'confirm' });
t('tmrw', 'tmrw at 9 would be great', { date: '2026-07-09', time: '09:00' });
t('today', 'any chance you can fit us in today?', { date: '2026-07-08', intent: 'book' });
t('tonight', 'can you swing by tonight', { date: '2026-07-08', time: '17:00', intent: 'book' });
t('day after tomorrow', 'day after tomorrow is better', { date: '2026-07-10' });

// ── Weekdays (ref is Wednesday Jul 8) ──
t('thursday', 'Thursday works', { date: '2026-07-09', intent: 'confirm' });
t('friday', 'how about friday?', { date: '2026-07-10' });
t('saturday', 'we are around saturday', { date: '2026-07-11' });
t('monday = next week', 'monday would be ideal', { date: '2026-07-13' });
t('wednesday = next wed', 'wednesday?', { date: '2026-07-15' });
t('this friday', 'this friday please', { date: '2026-07-10' });
t('next friday skips', 'next friday is better for us', { date: '2026-07-17' });
t('next thursday (near) skips a week', 'next thursday?', { date: '2026-07-16' });
t('abbrev thurs', 'thurs am ok?', { date: '2026-07-09', time: '09:00' });
t('abbrev fri', 'fri at 10 works', { date: '2026-07-10', time: '10:00', intent: 'confirm' });

// ── Weekday + time pairing ──
t('thursday at 9', 'can you do thursday at 9', { date: '2026-07-09', time: '09:00', intent: 'book' });
t('thursday 9:30', 'thursday 9:30 works for me', { date: '2026-07-09', time: '09:30', intent: 'confirm' });
t('friday 4pm', 'friday around 4pm?', { date: '2026-07-10', time: '16:00' });
t('bare afternoon hour', 'saturday at 3 is good', { date: '2026-07-11', time: '15:00' });
t('noon', 'monday at noon', { date: '2026-07-13', time: '12:00' });
t('morning daypart', 'friday morning would be perfect', { date: '2026-07-10', time: '09:00', intent: 'confirm' });
t('afternoon daypart', 'tuesday afternoon?', { date: '2026-07-14', time: '13:00' });

// ── Time only (no date) ──
t('time only before 5pm → today', 'can you come at 4?', { date: '2026-07-08', time: '16:00', intent: 'book' });
t('time only evening ref → tomorrow', 'come at 9am?', { date: '2026-07-09', time: '09:00', intent: 'book' }, new Date(2026, 6, 8, 19, 0).getTime());

// ── Month dates ──
t('july 15', 'we get back july 15', { date: '2026-07-15' });
t('15th of july', 'the 15th of july please', { date: '2026-07-15' });
t('jul 15th', 'Jul 15th at 10am', { date: '2026-07-15', time: '10:00' });
t('past month rolls to next year', 'jan 5 works', { date: '2027-01-05', intent: 'confirm' });
t('bare ordinal this month', 'how about the 20th', { date: '2026-07-20' });
t('bare ordinal past → next month', 'the 3rd would work', { date: '2026-08-03' });
t('numeric date', 'book us for 7/15', { date: '2026-07-15', intent: 'book' });

// ── in N days/weeks ──
t('in 2 weeks', 'we are away, in 2 weeks maybe', { date: '2026-07-22' });
t('in a few days', 'in a few days is fine', { date: '2026-07-11' });
t('next week (monday anchor)', 'sometime next week?', { date: '2026-07-13' });

// ── Intent without dates ──
t('confirm bare yes', 'Yes', { intent: 'confirm' });
t('confirm sounds good', 'sounds good, see you then', { intent: 'confirm' });
t('cancel', 'we need to cancel this week actually', { intent: 'cancel' });
t('reschedule', 'can we reschedule? something came up', { intent: 'reschedule' });
t('reschedule move', 'any chance we can move it to another day', { intent: 'reschedule' });
t('price', 'how much for gutters on a 2 storey?', { intent: 'price' });
t('book no date', 'do you have any availability?', { intent: 'book' });

// ── Traps: must NOT hallucinate dates/times ──
t('bare quantity not a time', 'we have 3 dogs so knock first', {});
t('price is not a time', 'ok for 250 total?', {});
t('plain thanks', 'thank you so much!!', {});
t('address number not date', 'we are at 112 national drive', {});
t('"we sat down" is not Saturday', 'we sat down and talked about it', {});
t('"the sun" is not Sunday', 'the sun was brutal on the glass', {});
t('bare 9-11 is not Sept 11', 'we are usually home 9-11 most days', {});
t('dash date WITH year is a date', 'put us down for 7-15-26', { date: '2026-07-15' });

// ── Anchored 3-letter abbreviations DO work ──
t('sat 9am anchored', 'sat 9am works', { date: '2026-07-11', time: '09:00', intent: 'confirm' });
t('on sat anchored', 'can you come on sat?', { date: '2026-07-11', intent: 'book' });
t('next sat modifier', 'next sat is better', { date: '2026-07-18' });
t('sun morning anchored', 'sun morning?', { date: '2026-07-12', time: '09:00' });

// ── New vocabulary ──
t('this weekend → saturday', 'could you do it this weekend?', { date: '2026-07-11', intent: 'book' });
t('end of month', 'end of the month is fine', { date: '2026-07-31' });
t('are you still coming', 'are you still coming today?', { date: '2026-07-08', intent: 'confirm' });
t('what time works', 'what time works for a quote?', { intent: 'book' });

// ── Highlighting ──
{
  const p = parseMessage('can you do thursday at 9 or friday morning?', REF);
  const segs = highlightSegments('can you do thursday at 9 or friday morning?', p);
  const hits = segs.filter(s => s.hit).map(s => s.text);
  const joined = segs.map(s => s.text).join('');
  if (hits.length >= 2 && joined === 'can you do thursday at 9 or friday morning?') pass++;
  else { fail++; failures.push({ name: 'highlight segments', got: { hits, joined } }); }
}

// ── Message-timestamp relativity: "tomorrow" texted yesterday = today ──
t('stale tomorrow', 'see you tomorrow!', { date: '2026-07-08', intent: 'confirm' }, new Date(2026, 6, 7, 20, 0).getTime());

// ── draftReply: the brain responds ──
function dr(name, text, ctx, mustInclude) {
  const p = parseMessage(text, REF);
  const reply = draftReply(p, ctx, REF) || '';
  const ok = mustInclude.every(s => reply.toLowerCase().includes(s.toLowerCase()));
  if (ok) pass++;
  else { fail++; failures.push({ name: 'draft:' + name, got: { reply } }); }
}
dr('book offer with date', 'can you do thursday at 9?', { firstName: 'James' }, ['James', 'tomorrow at 9am', 'book']);
dr('reschedule with new date', 'can we move it to friday morning?', { firstName: 'Sue' }, ['Sue', 'friday', 'lock']);
dr('reschedule no date', 'we need to reschedule', { firstName: 'Al' }, ['Al', 'what day works']);
dr('cancel', 'we have to cancel sorry', { firstName: 'Jo' }, ['Jo', 'off the schedule']);
dr('price', 'how much for gutters?', { firstName: 'Pat' }, ['Pat', 'address', 'quote']);
dr('confirm with upcoming', 'sounds good see you then', { firstName: 'Kim', hasUpcoming: true, jobDate: '2026-07-10', jobTime: '09:00' }, ['Kim', 'all set', 'friday at 9am']);
dr('book no date', 'do you have availability?', { firstName: 'Lee' }, ['Lee', 'what day and time']);
{ // a plain thanks drafts nothing
  const r = draftReply(parseMessage('thank you!', REF), { firstName: 'X' });
  if (r === null) pass++; else { fail++; failures.push({ name: 'draft:plain thanks → null', got: { r } }); }
}

// ── Extended intents (complaint / referral / payment) ──
t('complaint streaky', 'the windows are still streaky, can someone redo them?', { intent: 'complaint' });
t('complaint not happy', 'honestly not happy with the job', { intent: 'complaint' });
t('complaint missed', 'you missed a couple windows on the second floor', { intent: 'complaint' });
t('referral neighbour', 'my neighbour wants a quote too', { intent: 'referral' });
t('referral recommend', 'I recommended you to my sister', { intent: 'referral' });
t('payment etransfer', 'just sent the e-transfer, thanks!', { intent: 'payment' });
t('payment how to pay', 'how do i pay the invoice?', { intent: 'payment' });
// New intents must NOT steal the old ones
t('still coming stays confirm', 'are you still coming today?', { date: '2026-07-08', intent: 'confirm' });
t('gutters stays price', 'how much for gutters?', { intent: 'price' });
t('cancel still cancel', 'we need to cancel this week actually', { intent: 'cancel' });

// ── Damage reports (rank ABOVE everything — the most urgent inbound) ──
t('damage scratched glass', 'you scratched the glass on the front window', { intent: 'damage' });
t('damage crew cracked screen', 'the crew cracked a screen on the porch', { intent: 'damage' });
t('damage someone broke planter', 'someone broke my planter by the door', { intent: 'damage' });
t('damage broken pane object', 'there is a broken window pane now', { intent: 'damage' });
t('damage beats cancel', 'you cracked my window, just cancel everything', { intent: 'damage' });
t('unrelated broke stays reschedule', 'our furnace broke so we need to reschedule', { intent: 'reschedule' });
t('past-cracked is not damage', 'the glass was already cracked before you got here', {});

// ── Praise (rank LAST — review goldmine, must never steal a real request) ──
t('praise look amazing', 'the windows look amazing, thank you!', { intent: 'praise' });
t('praise great job', 'great job, so clean!', { intent: 'praise' });
t('praise best theyve looked', 'honestly the best they have ever looked', { intent: 'praise' });
t('praise thrilled', 'we are thrilled with the work', { intent: 'praise' });
t('praise does not steal book', 'looks great, can you book us again', { intent: 'book' });
t('praise does not steal complaint', 'not impressed with the job honestly', { intent: 'complaint' });
t('bare thanks still no intent', 'thank you so much!!', {}); // praise must NOT fire on plain thanks
t('perfect stays confirm not praise', 'perfect, see you then', { intent: 'confirm' });

// ── ETA (day-of "where are you" — ranks above reschedule, never steals confirm) ──
t('eta what time', 'what time will you be here?', { intent: 'eta' });
t('eta on the way', 'hey are you guys on the way?', { intent: 'eta' });
t('eta how far out', 'how far out are you?', { intent: 'eta' });
t('eta bare', 'eta?', { intent: 'eta' });
t('still coming stays confirm (not eta)', 'are you still coming today?', { date: '2026-07-08', intent: 'confirm' });
t('what time works stays book (not eta)', 'what time works for a quote?', { intent: 'book' });

// ── Time-window entities ──
function win(name, text, mustInclude) {
  const p = parseMessage(text, REF);
  const list = (p.entities?.windows || []).join(' | ').toLowerCase();
  const ok = mustInclude.every(s => list.includes(s.toLowerCase()));
  if (ok) pass++;
  else { fail++; failures.push({ name: 'win:' + name, got: { list } }); }
}
win('after 2pm', 'thursday works but only after 2pm', ['after 2pm']);
win('before noon', 'we need it before noon please', ['before noon']);
win('between', 'anytime between 9 and 11 is fine', ['between 9 and 11']);

// ── Urgency flag (rides alongside intent) ──
function urg(name, text, want) {
  const p = parseMessage(text, REF);
  if (!!p.urgent === want) pass++;
  else { fail++; failures.push({ name: 'urgent:' + name, got: { urgent: p.urgent, want } }); }
}
urg('asap', 'can you come asap?', true);
urg('urgent leak', 'this is urgent, water is coming in', true);
urg('right away', 'need someone right away', true);
urg('calm not urgent', 'thursday works fine', false);
urg('normal book not urgent', 'do you have availability next week', false);

// ── Entity extraction (access / pets / add-ons) ──
function ent(name, text, key, mustInclude) {
  const p = parseMessage(text, REF);
  const list = (p.entities?.[key] || []).join(' | ').toLowerCase();
  const ok = mustInclude.every(s => list.includes(s.toLowerCase()));
  if (ok) pass++;
  else { fail++; failures.push({ name: 'ent:' + name, got: { key, list } }); }
}
ent('pets dog', 'we have 3 dogs so knock first', 'pets', ['dog']);
ent('access gate code', 'the gate code is 1234', 'access', ['gate code']);
ent('access key under', 'key is under the mat by the door', 'access', ['key is under']);
ent('access side door', 'come to the side door', 'access', ['side door']);
ent('addon gutters+eaves', 'can you also do the gutters and eaves?', 'addOns', ['gutters', 'eaves']);
{ // entities never invent a date/time/intent on a pure trap
  const p = parseMessage('we have 3 dogs so knock first', REF);
  if (best(p) === null && p.intent === null) pass++;
  else { fail++; failures.push({ name: 'ent trap stays clean', got: { best: best(p), intent: p.intent } }); }
}

// ── draftReply: the brain responds to the new intents ──
dr('complaint reply', 'the windows are streaky, please redo', { firstName: 'Ana' }, ['Ana', 're-do', 'no charge']);
dr('referral reply', 'my neighbour wants a quote', { firstName: 'Bo' }, ['Bo', 'referral']);
dr('payment reply', 'how do i pay the invoice?', { firstName: 'Cy' }, ['Cy', 'e-transfer']);
dr('damage reply', 'your crew cracked a window', { firstName: 'Ned' }, ['Ned', 'insured', 'make it right']);
dr('eta reply with booking', 'what time will you be here?', { firstName: 'Ivy', hasUpcoming: true, jobDate: '2026-07-08', jobTime: '14:00' }, ['Ivy', 'today at 2pm', 'on the way']);
dr('eta reply without booking', 'how far out are you?', { firstName: 'Gus' }, ['Gus', 'check with the crew']);
dr('praise reply asks for review', 'the windows look amazing!', { firstName: 'Mia' }, ['Mia', 'review']);
dr('praise reply drops in link', 'great job, so clean!', { firstName: 'Sam', reviewUrl: 'https://g.page/r/abc' }, ['Sam', 'https://g.page/r/abc', 'review']);

// ═══════════════════════════════════════════════════════════════════════════
// RECURRING — the standing-plan read. Ranks ABOVE book (which owns the bare
// word "schedule") and BELOW confirm + referral. Every guard below pins one of
// those two boundaries.
// ═══════════════════════════════════════════════════════════════════════════
t('recurring regular schedule', 'can we get on a regular schedule?', { intent: 'recurring' });
t('recurring twice a year', 'we would like this done twice a year', { intent: 'recurring' });
t('recurring spring and fall', 'put us on the schedule for spring and fall', { intent: 'recurring' });
t('recurring every 3 months', 'every 3 months would be great', { intent: 'recurring' });
t('recurring sign us up', 'sign us up for a recurring clean', { intent: 'recurring' });
t('recurring same as last year', 'same as last year please', { intent: 'recurring' });
t('recurring standing schedule', 'we want a standing schedule', { intent: 'recurring' });
t('recurring N times a year', 'we would like it done 2-3 times a year', { intent: 'recurring' });
t('recurring monthly cleaning', 'monthly cleaning please', { intent: 'recurring' });
t('recurring maintenance plan', 'is a maintenance plan an option', { intent: 'recurring' });
// …and it keeps the date it names, so the first visit is still bookable.
t('recurring keeps its start date', 'put us on the regular schedule, start friday', { date: '2026-07-10', intent: 'recurring' });
// Guards — recurring must not steal, and must not be stolen from.
t('recurring beats bare book word', 'can you schedule us every spring and fall', { intent: 'recurring' });
t('confirm still beats recurring', 'twice a year works for us', { intent: 'confirm' });
t('referral still beats recurring', 'my neighbour wants to get on a regular schedule too', { intent: 'referral' });
t('cancel still beats recurring', 'cancel our regular cleaning please', { intent: 'cancel' });
t('quarterly taxes is not recurring', 'we pay quarterly taxes on it', {});
t('monthly invoice is not recurring', 'the monthly invoice came through', {});
t('in 2 weeks is still a date not a cadence', 'we are away, in 2 weeks maybe', { date: '2026-07-22' });
t('one-off booking stays book', 'do you have any availability?', { intent: 'book' });

// ═══════════════════════════════════════════════════════════════════════════
// SERVICE — "do you guys do gutters?". The capability question that used to
// fall through to null and show no chip at all. Ranks BELOW book and price,
// because both are further down the same funnel.
// ═══════════════════════════════════════════════════════════════════════════
t('service do you do', 'do you guys do gutters?', { intent: 'service' });
t('service do you clean', 'do you clean solar panels', { intent: 'service' });
t('service coverage area', 'do you service wasaga beach?', { intent: 'service' });
t('service also do', 'do you also do pressure washing', { intent: 'service' });
t('service able to reach', 'are you able to reach a third storey', { intent: 'service' });
t('service would you be able', 'would you be able to do the skylights', { intent: 'service' });
t('service is that something', 'is that something you do?', { intent: 'service' });
// Guards — the three intents that sit directly around it.
t('price beats service', 'do you do gutters, how much?', { intent: 'price' });
t('price beats service (charge)', 'how much do you charge for gutters?', { intent: 'price' });
t('book beats service', 'can you do thursday at 9', { date: '2026-07-09', time: '09:00', intent: 'book' });
t('do-you-have is booking not service', 'do you have any availability?', { intent: 'book' });
t('complaint beats service', 'do you clean the frames? mine are still filthy', { intent: 'complaint' });
t('damage beats service', 'do you do screens? your guy cracked one', { intent: 'damage' });

// ═══════════════════════════════════════════════════════════════════════════
// ADDRESS entity — the answer to "send me your address". An ENTITY, never an
// intent: a volunteered fact is not a request, and the `address number not
// date` trap above still pins that it reads as no-intent.
// ═══════════════════════════════════════════════════════════════════════════
ent('address street', 'we are at 112 national drive', 'address', ['112 national drive']);
ent('address abbreviated', 'my address is 42 mosley st unit 3', 'address', ['42 mosley st']);
ent('address multi-word name', 'it is 7 blue mountain heights', 'address', ['7 blue mountain heights']);
ent('address unit dash', 'unit 12 - 40 huron st', 'address', ['12 - 40 huron st']);
ent('address postal code', 'postal is L9Y 3Z1', 'address', ['l9y 3z1']);
function noEnt(name, text, key) {
  const p = parseMessage(text, REF);
  const list = p.entities?.[key] || [];
  if (list.length === 0) pass++;
  else { fail++; failures.push({ name: 'no-ent:' + name, got: { key, list } }); }
}
noEnt('money is not an address', 'ok for 250 total?', 'address');
noEnt('window count is not an address', 'it is about 20 windows way more than last time', 'address');
noEnt('distance is not an address', 'we are 2 min up the road', 'address');
noEnt('house count is not an address', 'just 5 houses down the street', 'address');
noEnt('phone is not an address', 'my number is 705-555-0199', 'address');
noEnt('dogs are not an address', 'we have 3 dogs so knock first', 'address');
noEnt('a dash date is not an address', 'put us down for 7-15-26', 'address');
{ // an address alone must still mint no date, no time, no intent
  const p = parseMessage('we are at 112 national drive', REF);
  if (best(p) === null && p.intent === null && p.entities.address.length === 1) pass++;
  else { fail++; failures.push({ name: 'address stays fact-only', got: { best: best(p), intent: p.intent } }); }
}

// ═══════════════════════════════════════════════════════════════════════════
// PRESENCE entity — "we won't be home". Deliberately NOT folded into `access`:
// access is durable and ThreadIntel offers to write it onto the client's
// permanent profile, presence is true for one job only and would rot there.
// ═══════════════════════════════════════════════════════════════════════════
ent('presence wont be home', 'we wont be home thursday but come anyway', 'presence', ['wont be home']);
ent('presence will not be home', 'we will not be home that day', 'presence', ['will not be home']);
ent('presence nobody home', 'nobody will be home, just do the outside', 'presence', ['nobody will be home']);
ent('presence at work', 'i will be at work but the yard is open', 'presence', ['at work']);
ent('presence out of town', 'we are out of town that week', 'presence', ['out of town']);
ent('presence gate unlocked', 'the side gate will be unlocked', 'presence', ['gate will be unlocked']);
ent('presence someone home', 'someone will be home all day', 'presence', ['someone will be home']);
noEnt('calm text has no presence', 'thursday works fine', 'presence');
noEnt('a time range is not presence', 'we are usually home 9-11 most days', 'presence');
{ // presence must NOT leak into the durable access list ThreadIntel saves
  const p = parseMessage('we wont be home thursday, key is under the mat', REF);
  const accessJoined = (p.entities.access || []).join(' | ');
  const okAccess = accessJoined.includes('key is under') && !accessJoined.includes('wont be home');
  if (okAccess && p.entities.presence.length === 1) pass++;
  else { fail++; failures.push({ name: 'presence stays out of durable access', got: p.entities }); }
}

// ═══════════════════════════════════════════════════════════════════════════
// draftReply for the new intents
// ═══════════════════════════════════════════════════════════════════════════
dr('recurring reply no date', 'can we get on a regular schedule?', { firstName: 'Roy' }, ['Roy', 'standing schedule', 'how often']);
dr('recurring reply with date', 'put us on the regular schedule, start friday', { firstName: 'Deb' }, ['Deb', 'rotation', 'friday']);
dr('service reply asks address + photo', 'do you guys do gutters?', { firstName: 'Hal' }, ['Hal', 'address', 'photo', 'price']);
{ // the service reply must never promise the work — no bare "yes we do"
  const r = draftReply(parseMessage('do you clean roofs?', REF), { firstName: 'Vic' }, REF) || '';
  if (!/\byes\b|\bwe do that\b|\bof course we\b/i.test(r) && r.includes('confirm')) pass++;
  else { fail++; failures.push({ name: 'draft:service promises nothing', got: { r } }); }
}

// ═══════════════════════════════════════════════════════════════════════════
// threadInsight — chip kinds for the new reads
// ═══════════════════════════════════════════════════════════════════════════
let _tiN = 0;
function fakeThread(preview, ageDays = 1) {
  const ms = Date.now() - ageDays * 86400000;
  return { id: 'ti-' + (_tiN++), lastMsgDirection: 'in', lastMsgPreview: preview,
           lastMsgAt: { toMillis: () => ms } };
}
function ti(name, text, wantKind, tuning) {
  const got = threadInsight(fakeThread(text), tuning);
  if ((got?.kind ?? null) === wantKind) pass++;
  else { fail++; failures.push({ name: 'insight:' + name, got: { kind: got?.kind ?? null, want: wantKind } }); }
}
ti('chip recurring', 'can we get on a regular schedule?', 'recurring');
ti('chip service', 'do you guys do gutters?', 'service');
ti('chip book unchanged', 'do you have any availability?', 'book');
ti('chip price unchanged', 'how much for gutters?', 'price');
ti('chip damage unchanged', 'your crew cracked a window', 'damage');
ti('chip praise unchanged', 'the windows look amazing!', 'praise');
ti('chip nothing on a plain thanks', 'thank you so much!!', null);
{ // presence counts as a crew note; a bare address does not raise the flag
  const withPresence = threadInsight(fakeThread('do you guys do gutters? we wont be home though'));
  const withAddress  = threadInsight(fakeThread('do you guys do gutters? we are at 112 national drive'));
  if (withPresence?.hasNotes === true && withAddress?.hasNotes !== true) pass++;
  else { fail++; failures.push({ name: 'insight:hasNotes counts presence not address', got: { withPresence, withAddress } }); }
}

// ═══════════════════════════════════════════════════════════════════════════
// MULTI-INTENT — a customer asking two things must not get one chip.
//
// Contract under test: `intent` stays EXACTLY the first-match-wins primary the
// priority order picks (every case above this block, and every consumer —
// ThreadIntel, notify.js rankInbound, ContextRail — reads only that, and none
// of them changed). `secondaryIntents` is the additive half: the other intents
// genuinely present, same priority order, deduped, [] when there is only one
// ask. Three gates keep it honest, and every one is a tightening:
//   1. identical regexes — a secondary clears the same bar as a primary,
//   2. no span overlap — "re-book" is one ask, not reschedule + book,
//   3. one clause, one ask — the OBJECT of the primary ("cancel our
//      appointment") can never moonlight as a second ask,
// plus the price/book → service funnel veto. The negatives below are the real
// product of this block: each one is a message where a word looks exactly like
// a second intent and is not.
// ═══════════════════════════════════════════════════════════════════════════
function mi(name, text, wantIntent, wantSecondary, atMs = REF) {
  const p = parseMessage(text, atMs);
  const got = p.secondaryIntents;
  const ok = p.intent === wantIntent
    && Array.isArray(got)
    && got.length === wantSecondary.length
    && got.every((k, i) => k === wantSecondary[i]);
  if (ok) pass++;
  else { fail++; failures.push({ name: 'multi:' + name, text,
    want: { intent: wantIntent, secondary: wantSecondary },
    got: { intent: p.intent, secondary: got } }); }
}

// ── Genuine two-ask messages: the hole this closes ──
mi('damage + reschedule (conjoined)', 'your guy cracked a pane and we need to reschedule',
   'damage', ['reschedule']);
mi('damage + reschedule (comma)', 'the crew cracked a screen on the porch, can we reschedule thursday?',
   'damage', ['reschedule']);
mi('damage + cancel', 'you cracked my window, just cancel everything', 'damage', ['cancel']);
mi('book + price', 'can you book us thursday and how much for gutters?', 'book', ['price']);
mi('book + price (price first)', 'how much for the gutters and can you come thursday', 'book', ['price']);
mi('cancel + rebook', 'cancel thursday, can we rebook for next week', 'cancel', ['reschedule']);
mi('cancel + book', 'cancel friday please, but book us next week', 'cancel', ['book']);
mi('cancel + recurring', 'cancel this week, and put us on the regular schedule after',
   'cancel', ['recurring']);
mi('cancel + complaint', 'streaky again, please redo, and we want to cancel the rest',
   'cancel', ['complaint']);
mi('complaint + reschedule', 'not happy with the job, can we reschedule a redo',
   'complaint', ['reschedule']);
mi('payment + book', 'just sent the e-transfer, can you book us again in the fall',
   'payment', ['book']);
mi('praise + referral', 'the windows look amazing, my neighbour wants a quote too',
   'referral', ['praise']);
mi('praise + referral (number)', 'great job guys, my buddy wants your number', 'referral', ['praise']);
mi('praise + service', 'the windows look amazing! do you do gutters as well?', 'service', ['praise']);
mi('praise + book', 'looks great, can you book us again', 'book', ['praise']);
mi('confirm + referral', 'yes thursday works, and my neighbour wants a quote too',
   'confirm', ['referral']);
mi('recurring + service', 'do you guys do gutters? and can we get on a regular schedule',
   'recurring', ['service']);
mi('recurring + price', 'we want a standing schedule, how much would that be', 'recurring', ['price']);
// Three asks in one text, reported in priority order — not just two.
mi('damage + reschedule + price', 'the crew cracked a pane, we need to reschedule and how much to fix it',
   'damage', ['reschedule', 'price']);

// ── ETA + access note: the second signal is an ENTITY, not an intent ──
// "where are you / here's how to get in" is ONE ask plus a crew fact. It must
// stay single-intent and surface the fact through entities, exactly as before.
{
  const p = parseMessage('what time will you be here? we wont be home, key is under the mat', REF);
  const ok = p.intent === 'eta' && p.secondaryIntents.length === 0
    && (p.entities.access || []).join(' ').includes('key is under')
    && (p.entities.presence || []).length === 1;
  if (ok) pass++;
  else { fail++; failures.push({ name: 'multi:eta + access note stays one intent', got: { intent: p.intent, sec: p.secondaryIntents, ent: p.entities } }); }
}
mi('eta + gate code is one intent', 'how far out are you? the gate code is 1234', 'eta', []);

// ── ADVERSARIAL NEGATIVES — a word that looks like a second ask and is not ──
// The primary's own OBJECT is intent vocabulary. All four of these produced a
// phantom secondary before the one-clause-one-ask gate landed.
mi('cancel does not spawn book on "appointment"', 'cancel our appointment please', 'cancel', []);
mi('reschedule does not spawn book on "appointment"', 'we need to reschedule our appointment',
   'reschedule', []);
mi('cancel does not spawn recurring on its own object', 'cancel the recurring cleaning', 'cancel', []);
mi('referral does not spawn price on "quote"', 'great job! my sister wants a quote as well',
   'referral', ['praise']);
// …but a genuine second ask in its OWN clause still lands.
mi('object then a real second ask', 'cancel our appointment, and book us next week', 'cancel', ['book']);
// Funnel siblings — service restates price/book, it does not add to them.
mi('price does not spawn service', 'do you do gutters, how much?', 'price', []);
mi('book does not spawn service', 'do you clean solar panels, and can you come thursday', 'book', []);
// A conjunction joining a LIST of add-ons is not a second ask.
mi('"and" in a service list is not a second intent', 'how much for gutters and eaves', 'price', []);
// Pre-existing single-intent reads must be untouched — no message that parsed
// to one intent before may quietly grow a second one now.
mi('unrelated broke stays a lone reschedule', 'our furnace broke so we need to reschedule',
   'reschedule', []);
mi('bookkeeping veto survives alongside a booking', 'we pay quarterly taxes, can you come thursday',
   'book', []);
mi('plain thanks has no intent at all', 'thank you so much!!', null, []);
mi('thanks riding a confirm adds nothing', 'sounds good, thank you!', 'confirm', []);
mi('monthly invoice is still nothing', 'the monthly invoice came through, thanks', null, []);
mi('a bare address is still nothing', 'we are at 112 national drive', null, []);
mi('praise alone stays alone', 'the windows look amazing, thank you!', 'praise', []);
mi('empty text yields an empty array', '', null, []);

// ── threadInsight carries the same additive upgrade ──
function tiSec(name, text, wantKind, wantSecondary) {
  const got = threadInsight(fakeThread(text));
  const sec = got?.secondaryKinds;
  const ok = (got?.kind ?? null) === wantKind && Array.isArray(sec)
    && sec.length === wantSecondary.length && sec.every((k, i) => k === wantSecondary[i]);
  if (ok) pass++;
  else { fail++; failures.push({ name: 'insight-multi:' + name, got: { kind: got?.kind ?? null, sec }, want: { kind: wantKind, sec: wantSecondary } }); }
}
tiSec('damage chip carries the reschedule', 'the crew cracked a screen, can we reschedule',
      'damage', ['reschedule']);
tiSec('cancel chip carries the rebook', 'cancel friday, but book us next week', 'cancel', ['book']);
tiSec('dated chip carries the price ask', 'thursday works, and how much for gutters', 'book', ['price']);
tiSec('referral chip carries the praise', 'the windows look amazing, my neighbour wants a quote too',
      'referral', ['praise']);
tiSec('single-ask chip lists nothing', 'do you have any availability?', 'book', []);
// 'confirm' is parse vocabulary with no chip branch — it must never be offered
// to a surface as a renderable secondary kind.
tiSec('confirm is not a chip kind', 'you cracked a screen, but thursday works for us', 'damage', []);
// …and the primary kind is never repeated as its own secondary: a dated
// confirm mints a 'book' chip, so a 'book' secondary would be the same chip twice.
tiSec('primary kind is not duplicated', 'thursday works, and can you book us saturday too', 'book', []);
{ // every insight, single-ask or not, exposes the array — no consumer needs a guard
  const plain = threadInsight(fakeThread('do you guys do gutters?'));
  if (Array.isArray(plain?.secondaryKinds)) pass++;
  else { fail++; failures.push({ name: 'insight-multi:secondaryKinds always an array', got: plain }); }
}

// ═══════════════════════════════════════════════════════════════════════════
// INSIGHT TUNING — the settings wire.
//
// Contract: explicit argument > registered source > INSIGHT_DEFAULTS. With no
// source registered and no argument (how the app shipped, and how every case
// above ran) behaviour is byte-identical to the hard-coded original.
// ═══════════════════════════════════════════════════════════════════════════
function chk(name, cond, got) {
  if (cond) pass++; else { fail++; failures.push({ name: 'tuning:' + name, got }); }
}
// A 20-day-old actionable text is outside the shipped 14-day recency gate.
const OLD = () => fakeThread('the windows look amazing!', 20);
chk('defaults gate a 20-day-old read', threadInsight(OLD()) === null);
chk('defaults are the documented numbers',
  INSIGHT_DEFAULTS.maxAgeDays === 14 && INSIGHT_DEFAULTS.minConfidence === 0.5, INSIGHT_DEFAULTS);

// Explicit argument, no source registered — the pre-existing call shape.
chk('explicit tuning widens the gate', threadInsight(OLD(), { maxAgeDays: 30 })?.kind === 'praise');

// Registered source — this is the wire the five reading surfaces ride.
chk('registration reports success', setInsightTuningSource(() => ({ maxAgeDays: 30 })) === true);
chk('registered source widens the gate', threadInsight(OLD())?.kind === 'praise');
chk('explicit argument still beats the source',
  threadInsight(OLD(), { maxAgeDays: 7 }) === null);

// Fail-closed coercion: a bad Firestore value must not be able to widen it.
setInsightTuningSource(() => ({ maxAgeDays: '30', minConfidence: 99 }));
chk('string maxAgeDays falls back to the default', threadInsight(OLD()) === null);
setInsightTuningSource(() => ({ maxAgeDays: 9999 }));
chk('out-of-range maxAgeDays falls back to the default', threadInsight(OLD()) === null);

// Fail-open on a broken resolver: the inbox must survive a throwing settings
// layer, and it must survive it by behaving exactly as it shipped.
setInsightTuningSource(() => { throw new Error('firestore mid-flight'); });
chk('throwing source degrades to defaults', threadInsight(fakeThread('the windows look amazing!'))?.kind === 'praise');
chk('throwing source still gates old reads', threadInsight(OLD()) === null);

// A non-function is rejected outright rather than frozen in as a boot snapshot.
chk('object source is rejected', setInsightTuningSource({ maxAgeDays: 30 }) === false);
chk('rejected source means defaults', threadInsight(OLD()) === null);

// The confidence floor is the second dial: "next week" is a 0.45 guess, below
// the shipped 0.5 floor, so it mints no chip until the owner lowers the bar.
const VAGUE = () => fakeThread('sometime next week?', 0);
chk('vague date is below the shipped confidence floor', threadInsight(VAGUE()) === null);
setInsightTuningSource(() => ({ minConfidence: 0.4 }));
chk('lowered floor surfaces the vague date', threadInsight(VAGUE())?.kind === 'book');

// Unregister — and the module is back exactly where it started, which is what
// every case above this block depends on.
chk('unregister reports no source', setInsightTuningSource(null) === false);
chk('unregistered is default behaviour again',
  threadInsight(OLD()) === null && threadInsight(VAGUE()) === null);

// ═══════════════════════════════════════════════════════════════════════════
// SNOW — a second trade in the same inbox, and it changes the language.
//
// Snow is REACTIVE, NOCTURNAL and CONTRACTUAL. A 4:50am text about TODAY is
// normal here where for windows it would be a mistake, the opening line is a
// DEPTH ("we got about 6 inches"), and the ask is a deadline ("before 7") on a
// lot that has to be clear before a business opens.
//
// Reference moments below are real winter mornings, not the July REF:
//   SNOW_EARLY  Tue Jan 12 2027, 04:50 — the storm text
//   SNOW_NIGHT  Mon Jan 11 2027, 23:30 — the night-before text
//   SNOW_DAY    Tue Jan 12 2027, 14:00 — the same trade in daylight
//
// THE ASYMMETRY GOVERNING EVERY CASE HERE: a missed parse costs a tap. A wrong
// parse rolls a truck to a contract lot on the wrong day, and under the
// covenant a human is approving a screen that LOOKS right. So every case below
// is either "read it correctly" or "read NOTHING" — never "read it plausibly".
// ═══════════════════════════════════════════════════════════════════════════
const SNOW_EARLY = new Date(2027, 0, 12, 4, 50, 0).getTime();  // Tue 04:50
const SNOW_NIGHT = new Date(2027, 0, 11, 23, 30, 0).getTime(); // Mon 23:30
const SNOW_DAY   = new Date(2027, 0, 12, 14, 0, 0).getTime();  // Tue 14:00

// ── A SNOWFALL DEPTH IS NOT A CLOCK TIME ─────────────────────────────────
// The worst bug this suite has ever pinned, and it predates snow: "about 6"
// cleared the anchor test, and bare 1–6 resolves to PM, so "we got about 6
// inches" minted 6:00pm. Sam's window inbox has been doing the same thing to
// "we have about 20 windows" (→ 8pm) since the day the clock scanner shipped.
t('snow depth is not a time', 'about 6 inches of snow out there', {}, SNOW_EARLY);
t('snow depth in feet is not a time', 'the drift is about 3 feet deep', {}, SNOW_DAY);
t('window count is not a time', 'we have about 20 windows', {});
t('months ago is not a time', 'we moved in about 6 months ago', {});
t('hours taken is not a time', 'it took around 3 hours last time', {});
t('temperature is not a time', 'it is at 6 degrees out', {});
t('minutes away is not a time', 'we are about 5 minutes away', {});
t('a count of windows is not a time', 'about 6 of the windows are bad', {});
// …and a real anchored hour with nothing measured after it still resolves.
t('a real anchored hour survives the unit veto', 'can you come at 6 today',
  { date: '2026-07-08', time: '18:00', intent: 'book' });

// ── THE SMALL HOURS ARE THE RISK ─────────────────────────────────────────
// resolveTime's "bare 1–6 → PM" is a WORKING-DAY heuristic: it assumes the
// message is about a normal day and was sent during one. At 04:50 that
// assumption inverts — "by 6" is seventy minutes away, not thirteen hours —
// and the parser was answering 18:00 to a contract lot that opens at seven.
// The rule below only ever fires when the AM reading is still AHEAD of the
// message itself, so an hour that has already passed keeps the PM read.
t('small hours: by 6 at 4:50am means 6am today', 'need the lot done by 6',
  { date: '2027-01-12', time: '06:00', intent: 'book' }, SNOW_EARLY);
t('small hours: at 5 at 4:50am means 5am today', 'can you be here at 5',
  { date: '2027-01-12', time: '05:00' }, SNOW_EARLY);
t('small hours: before 7 is 7am TODAY', 'can you get the lot before 7',
  { date: '2027-01-12', time: '07:00', intent: 'book' }, SNOW_EARLY);
t('small hours: an hour already past stays pm', 'can you come at 3',
  { date: '2027-01-12', time: '15:00', intent: 'book' }, SNOW_EARLY);
t('night before: by 7 at 11:30pm is 7am tomorrow', 'can you do the lot by 7',
  { date: '2027-01-12', time: '07:00', intent: 'book' }, SNOW_NIGHT);
t('daylight is untouched: at 5 at 2pm is 5pm', 'can you come at 5',
  { date: '2027-01-12', time: '17:00', intent: 'book' }, SNOW_DAY);
t('explicit am is honoured at any hour', 'can you do the lot before 7am',
  { date: '2027-01-13', time: '07:00', intent: 'book' }, SNOW_DAY);

// ── THE FIVE MESSAGES A SNOW CUSTOMER ACTUALLY SENDS ─────────────────────
t('snow: depth + deadline', 'we got about 6 inches overnight, can you get the lot before 7',
  { date: '2027-01-12', time: '07:00', intent: 'book' }, SNOW_EARLY);
t('snow: plow guy no-show is a NEW ACCOUNT', 'plow guy didnt show, are you taking new accounts',
  { intent: 'book' }, SNOW_EARLY);
t('snow: salt the walkway is an ask', 'can you salt the walkway too', { intent: 'book' }, SNOW_EARLY);
t('snow: same as last storm is a repeat', 'same as last storm please', { intent: 'recurring' }, SNOW_EARLY);
t('snow: dont come today', 'dont come today, lot is empty',
  { date: '2027-01-12', intent: 'cancel' }, SNOW_EARLY);

// ── SNOW SERVICE VOCABULARY ──────────────────────────────────────────────
// None of it existed: plow, salt, sand, shovel, scrape were unknown to the
// booking read, to the capability read and to the add-on scrape alike.
t('snow: can you plow us out', 'can you plow us out', { intent: 'book' }, SNOW_DAY);
t('snow: just needs salt', 'just needs salt', { intent: 'book' }, SNOW_DAY);
t('snow: shovel the walkways', 'can you shovel the walkways', { intent: 'book' }, SNOW_DAY);
t('snow: the lot plowed before 7am', 'we need the lot plowed before 7am',
  { date: '2027-01-12', time: '07:00', intent: 'book' }, SNOW_EARLY);
t('snow: send someone out', 'can you send someone out', { intent: 'book' }, SNOW_DAY);
// A capability question about snow is still a capability question — book must
// not swallow it, exactly as `do you do gutters?` stays service for windows.
t('snow: do you plow driveways stays service', 'do you plow driveways', { intent: 'service' }, SNOW_DAY);
t('snow: do you salt stays service', 'do you salt walkways too', { intent: 'service' }, SNOW_DAY);
function entAt(name, text, key, mustInclude, atMs = REF) {
  const p = parseMessage(text, atMs);
  const list = (p.entities?.[key] || []).join(' | ').toLowerCase();
  const ok = mustInclude.every(s => list.includes(s.toLowerCase()));
  if (ok) pass++;
  else { fail++; failures.push({ name: 'ent:' + name, text, got: { key, list } }); }
}
entAt('snow addon salt + walkway', 'can you salt the walkway too', 'addOns', ['salt', 'walkway'], SNOW_DAY);
entAt('snow addon ice', 'the walkway is a sheet of ice', 'addOns', ['ice', 'walkway'], SNOW_DAY);
entAt('snow addon plowing the lot', 'just the parking lot plowing please', 'addOns', ['parking lot', 'plow'], SNOW_DAY);

// ── VOICE-TO-TEXT: no punctuation, numbers spelled out ───────────────────
// A 5am text is dictated, not typed. "before seven" carried no digits at all,
// so the whole deadline was invisible.
t('voice to text: before seven',
  'hey its dave from the plaza we got hammered last night can you get the lot done before seven thanks',
  { date: '2027-01-12', time: '07:00', intent: 'book' }, SNOW_EARLY);
t('voice to text: about six inches is still not six oclock', 'we got about six inches overnight', {}, SNOW_EARLY);
t('spelled hour needs its anchor', 'we have seven windows on that side', {});

// ═══════════════════════════════════════════════════════════════════════════
// CONFIDENTLY WRONG — the class that costs money. Every case below produced a
// high-confidence date the customer never asked for.
// ═══════════════════════════════════════════════════════════════════════════

// ── A QUOTED MESSAGE IS NOT THE CUSTOMER'S ASK ───────────────────────────
// The Gmail→app pipeline means real replies arrive carrying the whole prior
// thread. `> can you do thursday at 9` + `no we cant` read as BOOK THURSDAY AT
// 9 at 0.98 — the parser's maximum confidence, quoting Sam's own outbound back
// at him. Quoted spans are blanked to spaces, so every char offset the UI
// highlights against still lines up with the original text.
t('a quoted line is not the reply', '> can you do thursday at 9\n\nno we cant', {});
t('an email quote block is cut',
  'sorry cant\n\nOn Jul 7, 2026, at 4:12 PM, CWC wrote:\n> we have you down for thursday at 9', {});
t('an original-message block is cut',
  'nope\n-----Original Message-----\nFrom: CWC\ncan you do friday at 10', {});
t('an ordinary reply still parses', 'no we cant, how about friday', { date: '2026-07-10' });
{ // blanking must preserve length, or every highlight offset shifts
  const src = '> can you do thursday at 9\nfriday at 10 instead';
  const p = parseMessage(src, REF);
  const segs = highlightSegments(src, p);
  const joined = segs.map(s => s.text).join('');
  const hit = segs.filter(s => s.hit).map(s => s.text).join(' ');
  if (joined === src && hit.includes('friday') && !hit.includes('thursday')) pass++;
  else { fail++; failures.push({ name: 'quote blanking preserves offsets', got: { joined, hit } }); }
}

// ── A REFUSAL IS NOT A BOOKING ───────────────────────────────────────────
// "we wont need you thursday" minted a `book · Thu` chip. The customer is
// cancelling. Two defects: the cancel vocabulary was missing, and a date the
// customer is REFUSING was still offered as a date they want.
t('wont need you is a cancel', 'we wont need you thursday',
  { date: '2026-07-09', intent: 'cancel' });
t('no longer need is a cancel', 'we no longer need you on friday',
  { date: '2026-07-10', intent: 'cancel' });
t('no need to come is a cancel', 'no need to come friday', { date: '2026-07-10', intent: 'cancel' });
t('dont bother is a cancel', 'dont bother coming thursday', { date: '2026-07-09', intent: 'cancel' });
t('do not need it done today is a cancel', 'we do not need the lot done today',
  { date: '2027-01-12', intent: 'cancel' }, SNOW_EARLY);
// A NEGATED date is not extracted at all — nothing plausible, nothing at all.
t('not tomorrow drops tomorrow', 'not tomorrow, the day after', {});
t('any day but friday drops friday', 'any day but friday', { intent: 'reschedule' });
t('thursday doesnt work is a reschedule with no date', 'thursday doesnt work unfortunately',
  { intent: 'reschedule' });
t('thursday is no good', 'thursday is no good for us', { intent: 'reschedule' });
t('cant do thursday', 'we cant do thursday sorry', { intent: 'reschedule' });
t('a confirm that rejects a day keeps neither', 'yes but not thursday', { intent: 'confirm' });
// Guards — the negation window is deliberately tight, and these all keep their date.
t('presence is not negation', 'we wont be home thursday but come anyway', { date: '2026-07-09' });
t('no problem keeps its day', 'no problem thursday works', { date: '2026-07-09', intent: 'confirm' });
t('a cancel still carries the day it cancels', 'cancel our friday appointment',
  { date: '2026-07-10', intent: 'cancel' });
t('day after tomorrow is not negated', 'day after tomorrow is better', { date: '2026-07-10' });

// ── A DATE THE CUSTOMER GOT WRONG ────────────────────────────────────────
// Jul 2026: the 14th is a Tuesday, the 15th a Wednesday, the 20th a Monday.
// Two failures lived here. "monday the 20th" resolved to the NEXT Monday (the
// 13th) because the bare weekday outranked the ordinal — a full week early on
// a fully-specified date. And "thursday the 15th" answered Thursday the 9th at
// 0.9: neither the day named nor the number named, six days out, stated as
// fact. When a weekday and a calendar date sit together and disagree, the
// customer made a mistake and NEITHER reading is knowable.
// Asserted against the confidence FLOOR rather than against a chip, and that
// is deliberate: threadInsight has no reference-time argument, so it parses at
// the real Date.now(), and a weekday↔ordinal pair rotates in and out of
// agreement as the calendar moves ("tuesday the 15th" is a genuine Tuesday
// again two months from here). The floor is the mechanism — every candidate
// below minConfidence means no chip is minted and nothing pre-fills, on any day
// of any year — so the floor is what gets pinned.
function conflict(name, text, atMs = REF) {
  const p = parseMessage(text, atMs);
  const b = best(p);
  const ok = b !== null && p.candidates.every(c => c.confidence < INSIGHT_DEFAULTS.minConfidence)
    && p.ambiguous === 'weekday-date mismatch';
  if (ok) pass++;
  else { fail++; failures.push({ name: 'conflict:' + name, text,
    got: { ambiguous: p.ambiguous, candidates: p.candidates.map(c => c.dateISO + ' @' + c.confidence) } }); }
}
conflict('tuesday the 15th (the 15th is a Wednesday)', 'how about tuesday the 15th');
conflict('thursday the 15th', 'can you do thursday the 15th');
conflict('friday july 16 (the 16th is a Thursday)', 'lets do friday july 16');
t('monday the 20th resolves to the 20th', 'monday the 20th works',
  { date: '2026-07-20', intent: 'confirm' });
t('tuesday the 14th agrees and stays', 'how about tuesday the 14th', { date: '2026-07-14' });
{ // "or" between them means two options, not one mistake — untouched
  const p = parseMessage('thursday or the 20th', REF);
  const b = best(p);
  if (b?.dateISO === '2026-07-09' && b.confidence >= 0.9 && p.candidates.length === 2 && !p.ambiguous) pass++;
  else { fail++; failures.push({ name: 'conflict:or means two options', got: { b, n: p.candidates.length, amb: p.ambiguous } }); }
}
{ // a clean message carries no ambiguity flag at all
  const p = parseMessage('can you do thursday at 9', REF);
  if (!p.ambiguous) pass++;
  else { fail++; failures.push({ name: 'conflict:clean parse is not ambiguous', got: p.ambiguous }); }
}

// ── A QUESTION IS NOT A CONFIRMATION ─────────────────────────────────────
// Already correct, and pinned here so a later widening of `confirm` cannot
// quietly take them: "does thursday still work FOR YOU" is Sam being asked,
// not the customer agreeing.
t('does thursday still work for you is not a confirm', 'does thursday still work for you?',
  { date: '2026-07-09' });
t('thursday works for you? is not a confirm', 'thursday works for you?', { date: '2026-07-09' });
t('is thursday still ok is not a confirm', 'is thursday still ok?', { date: '2026-07-09' });

// ── SNOW CHIPS ───────────────────────────────────────────────────────────
ti('chip: a refusal is not a booking', 'we wont need you thursday', 'cancel');
ti('chip: new snow account', 'plow guy didnt show, are you taking new accounts', 'book');
ti('chip: quoted thread mints nothing', '> can you do thursday at 9\n\nno we cant', null);

// ── SELF-INFLICTED, FOUND BY PROBING THE CHANGE ITSELF ───────────────────
// Four regressions the widened vocabulary introduced, each pinned so it cannot
// come back. Written after the fixes but every one of them reproduced first.

// 1. "need the …" is not a cancellation on its own. Naming a piece of KIT is a
//    crew instruction; naming the SERVICE is a cancelled job.
t('an equipment note is not a cancel', 'we dont need the tall ladder', {});
t('you dont need to bring it is not a cancel', 'you dont need to bring the ladder', {});
t('but the service object still cancels', 'we dont need the clean this week', { intent: 'cancel' });

// 2. The unit veto has to survive a plural. `stor(?:e?y|ies)` matched "storey"
//    and "stories" and missed "storeys", so "after 2 storeys it gets tricky"
//    came back as 2:00pm.
t('storeys plural is still a count', 'after 2 storeys it gets tricky', {});
t('stories plural is still a count', 'about 3 stories up', {});

// 3. `until` is NOT a time anchor, and `before`/`after` are. "we are home until
//    4" means they LEAVE at four — booking that hour sends the crew to an empty
//    house — while "after 2" and "before 8" both name an hour to aim at.
t('until names the end of a window, not a slot', 'we are home until 4', {});
t('till is not a slot either', 'someone is here till 3', {});
t('after names a slot', 'anytime after 2 is fine', { date: '2026-07-08', time: '14:00' });
t('before names a slot', 'can you come before 8', { date: '2026-07-09', time: '08:00', intent: 'book' });
win('until still surfaces as an availability window', 'we are home until 4', ['until 4']);

// 4. An ambiguous date must never reach the composer. This is the asymmetry at
//    its most expensive: a pre-filled send box proposing a specific day for a
//    message whose day the parser has already decided it cannot know.
{
  const p = parsed => draftReply(parsed, { firstName: 'Dave' }, REF) || '';
  const amb = p(parseMessage('can you do thursday the 15th', REF));
  const clean = p(parseMessage('can you do thursday at 9', REF));
  const ok = !/thursday|tomorrow|friday|wednesday/i.test(amb) && /what day and time/i.test(amb)
    && /tomorrow at 9am/i.test(clean);
  if (ok) pass++;
  else { fail++; failures.push({ name: 'draft:ambiguous date never proposes a day', got: { amb, clean } }); }
}

// ── A payment that already happened is thanked, not re-invoiced ──
// "just sent the e-transfer" used to draft "How to pay is right on the
// invoice ... want me to resend it?" to someone who had just paid.
dr('payment claim is thanked', 'just sent the e-transfer for the invoice, thanks!', { firstName: 'Hana', body: 'just sent the e-transfer for the invoice, thanks!' }, ['Hana', 'receipt']);
{
  const r = draftReply(parseMessage('just sent the e-transfer', REF), { firstName: 'Hana', body: 'just sent the e-transfer' }, REF) || '';
  if (!/how to pay|resend/i.test(r)) pass++; else { fail++; failures.push({ name: 'draft:payment claim never says how to pay', got: { r } }); }
}
for (const [txt, want] of [
  ['just sent the e-transfer for the invoice, thanks!', true],
  ['sent the e-transfer, gate code is 1234 next time', true],
  ['paid!', true],
  ['etransfer sent', true],
  ["I'll send it friday", false],
  ['will e-transfer tomorrow', false],
  ['can I pay by e-transfer?', false],
  ['how do I pay', false],
  ['', false]
]) {
  if (claimsPaid(txt) === want) pass++;
  else { fail++; failures.push({ name: 'claimsPaid ' + JSON.stringify(txt), want, got: claimsPaid(txt) }); }
}

console.log(`\nsmartParse: ${pass} passed, ${fail} failed\n`);
for (const f of failures) {
  console.log('FAIL:', f.name);
  if (f.text) console.log('  text:', JSON.stringify(f.text));
  console.log('  want:', JSON.stringify(f.want ?? ''), '\n  got: ', JSON.stringify(f.got), f.all ? '\n  candidates: ' + f.all.join(' | ') : '');
}
process.exit(fail ? 1 : 0);
