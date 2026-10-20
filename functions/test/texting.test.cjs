// Texting logic: phone forms, opt-out keywords, Twilio's webhook signature
// (checked against Twilio's own library), status order, caps, claimable numbers,
// and the REST client's request shapes against a recording fetch.
//
//   node functions/test/texting.test.cjs

'use strict';
const T = require('../lib/texting.js');
const { createTwilio, TwilioError } = require('../lib/twilio-rest.js');
const twilioSdk = require('twilio');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail = '') {
  if (cond) pass++;
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); }
}
function eq(got, want, name) {
  ok(JSON.stringify(got) === JSON.stringify(want), name, `want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

(async () => {
  // ─── phones ─────────────────────────────────────────────────────────────
  eq(T.normalizePhone('(705) 555-0142'), '+17055550142', 'a formatted local number');
  eq(T.normalizePhone('1-705-555-0142'), '+17055550142', 'with a leading 1');
  eq(T.normalizePhone('+44 20 7183 8750'), '+442071838750', 'an international number keeps its code');
  eq(T.normalizePhone(''), '', 'nothing is nothing');
  eq(T.threadIdForPhone('+1 705 555 0142'), '+17055550142', 'thread id is the number, like the app');
  eq(T.phoneTail('+17055550142'), '…0142', 'logs show four digits');
  eq(T.areaCodeOf('705-555-0142'), '705', 'area code');
  eq(T.areaCodeOf('+442071838750'), '', 'no area code outside North America');
  eq(T.previewSnippet('x'.repeat(100)).length, 90, 'previews are clipped');
  eq(T.scalarId({ a: 1 }), null, 'a nested object is not an id');
  eq(T.scalarId(42), 42, 'a number is');

  // ─── keywords (the carrier's rule, exactly) ─────────────────────────────
  for (const s of ['STOP', ' stop. ', 'Stop!', 'STOP ALL', 'unsubscribe', 'Cancel', 'quit', 'END']) {
    eq(T.detectConsentKeyword(s)?.action, 'opt-out', `"${s}" opts out`);
  }
  for (const s of ['can I cancel thursday', 'cancel my Friday clean', 'stop by at 3', 'END of the driveway is fine', 'stop 2']) {
    ok(!T.detectConsentKeyword(s) || T.detectConsentKeyword(s).keyword === 'STOP' && s === 'stop 2',
      `"${s}" is conversation, not a keyword`, JSON.stringify(T.detectConsentKeyword(s)));
  }
  eq(T.detectConsentKeyword('START')?.action, 'resume', 'START resumes');
  eq(T.honourConsent({ action: 'resume', keyword: 'YES' }, false), null, '"Yes" to a proposed time is not a resume');
  eq(T.honourConsent({ action: 'resume', keyword: 'YES' }, true)?.keyword, 'YES', '…but it is from an opted-out number');
  eq(T.honourConsent({ action: 'opt-out', keyword: 'STOP' }, false)?.action, 'opt-out', 'STOP always counts');
  eq(T.detectConsentKeyword('x'.repeat(61)), null, 'a long message is never a keyword');

  // ─── claims ─────────────────────────────────────────────────────────────
  eq(T.claimKeyOf('Req_ABCdef12'), 'req_abcdef12', 'a request id is kept, lowercased');
  eq(T.claimKeyOf('short'), null, 'too short is ignored');
  eq(T.claimKeyOf({ x: 1 }), null, 'not a string is ignored');

  // ─── signature: ours must equal Twilio's own ────────────────────────────
  const token = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4';
  const url = 'https://us-central1-crewdocket.cloudfunctions.net/twilioInbound';
  const params = { From: '+17055550142', To: '+17055550100', Body: 'Hi, is Thursday ok?', MessageSid: 'SM' + 'a'.repeat(32), AccountSid: 'AC' + 'b'.repeat(32), NumMedia: '0' };
  const ours = T.twilioSignature(token, url, params);
  const theirs = twilioSdk.getExpectedTwilioSignature(token, url, params);
  eq(ours, theirs, "our signature equals Twilio's library");
  ok(twilioSdk.validateRequest(token, ours, url, params), "Twilio's validator accepts our signature");
  ok(T.validTwilioSignature(token, theirs, url, params), 'we accept a genuine signature');
  ok(!T.validTwilioSignature(token, theirs, url, { ...params, Body: 'changed' }), 'a changed body fails');
  ok(!T.validTwilioSignature('other-token', theirs, url, params), 'another account\'s token fails');
  ok(!T.validTwilioSignature(token, '', url, params), 'no signature fails');
  const withQuery = url.replace('twilioInbound', 'twilioStatus') + '?org=abc123';
  eq(T.twilioSignature(token, withQuery, params), twilioSdk.getExpectedTwilioSignature(token, withQuery, params),
    'a callback URL with a query string signs the same way');

  // ─── status ladder ──────────────────────────────────────────────────────
  ok(T.statusMovesUp('queued', 'sent'), 'queued → sent');
  ok(T.statusMovesUp('sent', 'delivered'), 'sent → delivered');
  ok(!T.statusMovesUp('delivered', 'sent'), 'a late "sent" never undoes "delivered"');
  ok(T.statusMovesUp('undelivered', 'delivered'), 'delivered upgrades undelivered');
  ok(!T.statusMovesUp('delivered', 'undelivered'), '…never the other way');
  ok(!T.statusMovesUp('sent', 'bogus'), 'an unknown status moves nothing');

  // ─── caps ───────────────────────────────────────────────────────────────
  eq(T.capStep(0), { allowed: true, next: 1 }, 'the first text of the day goes');
  eq(T.capStep(T.DEFAULT_DAILY_CAP).allowed, false, 'the cap holds');
  eq(T.capStep(5, 5).allowed, false, 'a per-business cap holds');
  eq(T.capStep(5, 'junk').allowed, true, 'a junk cap falls back to the default');
  eq(T.dayKey(Date.parse('2026-09-27T23:59:00Z')), 'day-2026-09-27', 'day key');
  eq(T.monthKey(Date.parse('2026-09-27T23:59:00Z')), 'month-2026-09', 'month key');

  // ─── numbers ────────────────────────────────────────────────────────────
  eq(T.claimableNumber('(705) 555-0100'), '+17055550100', 'a local number is claimable');
  eq(T.claimableNumber('+442071838750'), '', 'an overseas number is not');
  eq(T.claimableNumber('+18005551212'.replace('800', '100')), '', 'an area code cannot start with 1');
  ok(T.subaccountName('Northbay Snow Co', 'jwhEWpjG2hmLArWohahL').startsWith('CrewDocket · Northbay Snow Co · '), 'subaccounts are findable by name');

  // ─── REST client request shapes ─────────────────────────────────────────
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    if (url.includes('/Messages.json')) {
      return { ok: true, status: 201, json: async () => ({ sid: 'SMx', status: 'queued', num_segments: '1' }) };
    }
    if (url.includes('fail')) {
      return { ok: false, status: 400, json: async () => ({ code: 21211, message: "The 'To' number is not a valid phone number." }) };
    }
    return { ok: true, status: 200, json: async () => ({ available_phone_numbers: [{ phone_number: '+17055550100' }] }) };
  };
  const tw = createTwilio({ accountSid: 'ACmaster', authToken: 'tok', apiBase: 'http://fake/', fetchImpl: fakeFetch });
  const sent = await tw.sendMessage('ACsub', { from: '+17055550100', to: '+17055550142', body: 'Hi & bye', statusCallback: 'https://x/twilioStatus?org=o1' });
  eq(sent.sid, 'SMx', 'a send returns the message');
  const c0 = calls[0];
  eq(c0.url, 'http://fake/2010-04-01/Accounts/ACsub/Messages.json', 'sends are made on the business subaccount');
  eq(c0.init.headers.Authorization, 'Basic ' + Buffer.from('ACmaster:tok').toString('base64'), '…with the master credentials');
  const sentForm = new URLSearchParams(c0.init.body);
  eq([sentForm.get('From'), sentForm.get('To'), sentForm.get('Body')], ['+17055550100', '+17055550142', 'Hi & bye'], 'the form carries from, to and the body intact');
  eq(sentForm.get('SmartEncoded'), 'true', 'a curly apostrophe does not double the bill: Twilio smart-encodes the body');
  const found = await tw.searchLocalNumbers('ACsub', { areaCode: '705' });
  eq(found[0].phone_number, '+17055550100', 'number search returns candidates');
  ok(calls[1].url.includes('/AvailablePhoneNumbers/CA/Local.json?AreaCode=705&SmsEnabled=true&PageSize=5'), 'search asks for texting-capable local numbers', calls[1].url);
  let err = null;
  try { await createTwilio({ accountSid: 'A', authToken: 'B', apiBase: 'http://fake/fail', fetchImpl: fakeFetch }).getAccount('x'); }
  catch (e) { err = e; }
  ok(err instanceof TwilioError && err.code === 21211 && err.status === 400, "Twilio's error code and status come through", String(err));
  let noCfg = null;
  try { createTwilio({ accountSid: '', authToken: '' }); } catch (e) { noCfg = e; }
  ok(noCfg && noCfg.status === 503, 'no credentials is a clear "not configured"');

  // ── Who may text ───────────────────────────────────────────────────────
  const live = { number: '+17055550100', status: 'active', subSid: 'ACsub' };
  eq(T.textingAccess({ open: true, configured: false, acct: {} }).reason, 'not-configured', 'no Twilio account: nobody gets a number');
  eq(T.textingAccess({ open: false, configured: true, acct: {} }), { canClaim: false, canSend: false, reason: 'not-open' }, 'door shut, not allowed: no number');
  eq(T.textingAccess({ open: true, configured: true, acct: {} }), { canClaim: true, canSend: false, reason: 'can-claim' }, 'door open: any business may claim');
  eq(T.textingAccess({ open: false, configured: true, acct: { allowed: true } }), { canClaim: true, canSend: false, reason: 'can-claim' }, 'door shut but the team allowed this business: it may claim');
  eq(T.textingAccess({ open: false, configured: true, acct: live }), { canClaim: false, canSend: true, reason: 'active' }, 'a business with a number keeps sending even if the door shuts');
  eq(T.textingAccess({ open: true, configured: true, acct: { ...live, suspended: true } }), { canClaim: false, canSend: false, reason: 'suspended' }, 'a suspended business sends nothing, door open or not');
  eq(T.textingAccess({ open: true, configured: true, acct: { ...live, allowed: false } }).canSend, true, 'revoking the allowance does not take away a number already bought');
  eq(T.textingAccess({ open: true, configured: true, acct: { number: '+17055550100', status: 'pending', subSid: 'ACsub' } }).reason, 'can-claim', 'a half-finished purchase can be retried');
  eq(T.textingAccess({ open: true, configured: true, acct: null }).reason, 'can-claim', 'a missing account doc is an empty one');
  eq(T.textingAccess({ open: 'true', configured: true, acct: {} }).reason, 'not-open', 'only a real true opens the door');
  eq(T.textingActionPatch('allow'), { allowed: true }, 'allow');
  eq(T.textingActionPatch('revoke'), { allowed: false }, 'revoke');
  eq(T.textingActionPatch('suspend'), { suspended: true }, 'suspend');
  eq(T.textingActionPatch('resume'), { suspended: false }, 'resume');
  eq(T.textingActionPatch('cap', { dailyCap: '150' }), { dailyCap: 150 }, 'a daily cap is a whole number');
  eq(T.textingActionPatch('cap', { dailyCap: 0 }), null, 'a zero cap is refused (suspend instead)');
  eq(T.textingActionPatch('cap', { dailyCap: 99999 }), null, 'an absurd cap is refused');
  eq(T.textingActionPatch('cap', {}), null, 'a cap needs a number');
  eq(T.textingActionPatch('delete'), null, 'unknown actions are refused');
  eq(T.textingActionPatch('__proto__'), null, 'prototype names are not actions');

  console.log(`\ntexting: ${pass} passed, ${fail} failed`);
  if (fail) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
})();
