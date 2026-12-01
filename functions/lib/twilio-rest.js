// A small Twilio REST client: exactly the calls CrewDocket makes, over fetch.
//
// Why not the SDK: every call here is one form POST or one GET, and a client
// whose base URL is a parameter can be pointed at a fake Twilio on the
// emulators (app/scripts/texting.e2e.mjs), so the whole number → send →
// inbound → status loop is tested without a Twilio account or a real text.
//
// The MASTER account's credentials authenticate everything. A master account
// may act on its subaccounts' resources by putting the subaccount's SID in
// the path, which is how every per-business call below is made.

'use strict';

const API_VERSION = '2010-04-01';

class TwilioError extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message);
    this.name = 'TwilioError';
    this.status = status;
    this.code = code;
  }
}

function form(params) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === '') continue;
    body.append(k, String(v));
  }
  return body;
}

/**
 * @param {{ accountSid: string, authToken: string, apiBase?: string, fetchImpl?: Function }} cfg
 */
function createTwilio({ accountSid, authToken, apiBase = 'https://api.twilio.com', fetchImpl = globalThis.fetch }) {
  if (!accountSid || !authToken) throw new TwilioError('Twilio is not configured.', { status: 503 });
  const base = String(apiBase).replace(/\/+$/, '');
  const auth = 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64');

  async function call(method, path, params) {
    const url = `${base}/${API_VERSION}${path}`;
    const init = { method, headers: { Authorization: auth, Accept: 'application/json' } };
    let full = url;
    if (method === 'GET' && params) {
      const q = form(params).toString();
      if (q) full += (url.includes('?') ? '&' : '?') + q;
    } else if (params) {
      init.headers['Content-Type'] = 'application/x-www-form-urlencoded';
      init.body = form(params).toString();
    }
    const res = await fetchImpl(full, init);
    if (res.status === 204) return null;
    let json = null;
    try { json = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) {
      throw new TwilioError((json && json.message) || `Twilio answered ${res.status}`, {
        status: res.status, code: (json && json.code) || null
      });
    }
    return json;
  }

  const acct = (sid) => `/Accounts/${encodeURIComponent(sid)}`;

  return {
    /** A new subaccount for one business. */
    createSubaccount(friendlyName) {
      return call('POST', '/Accounts.json', { FriendlyName: String(friendlyName || '').slice(0, 64) });
    },
    /** An account (the master or a subaccount), including its auth_token. */
    getAccount(sid) {
      return call('GET', `${acct(sid)}.json`);
    },
    /** active | suspended | closed */
    setAccountStatus(sid, status) {
      return call('POST', `${acct(sid)}.json`, { Status: status });
    },
    /** Local numbers that can text, in a country and (optionally) an area code. */
    async searchLocalNumbers(sid, { country = 'CA', areaCode = '', limit = 5 } = {}) {
      const json = await call('GET', `${acct(sid)}/AvailablePhoneNumbers/${encodeURIComponent(country)}/Local.json`, {
        AreaCode: areaCode || undefined, SmsEnabled: 'true', PageSize: limit
      });
      return (json && json.available_phone_numbers) || [];
    },
    /** Buy a number into an account and point its texts at our webhook. */
    buyNumber(sid, { phoneNumber, smsUrl, friendlyName }) {
      return call('POST', `${acct(sid)}/IncomingPhoneNumbers.json`, {
        PhoneNumber: phoneNumber, SmsUrl: smsUrl, SmsMethod: 'POST', FriendlyName: friendlyName
      });
    },
    /** Numbers an account already owns, optionally one exact number. */
    async listNumbers(sid, phoneNumber) {
      const json = await call('GET', `${acct(sid)}/IncomingPhoneNumbers.json`, { PhoneNumber: phoneNumber || undefined, PageSize: 50 });
      return (json && json.incoming_phone_numbers) || [];
    },
    /** Move a number the master owns into one of its subaccounts, and point its texts at our webhook. */
    moveNumber(fromSid, numberSid, { toSid, smsUrl, friendlyName }) {
      return call('POST', `${acct(fromSid)}/IncomingPhoneNumbers/${encodeURIComponent(numberSid)}.json`, {
        AccountSid: toSid, SmsUrl: smsUrl, SmsMethod: 'POST', FriendlyName: friendlyName
      });
    },
    releaseNumber(sid, numberSid) {
      return call('DELETE', `${acct(sid)}/IncomingPhoneNumbers/${encodeURIComponent(numberSid)}.json`);
    },
    /** Send one text. Returns Twilio's message resource ({ sid, status, num_segments, … }).
     *  SmartEncoded: Twilio swaps look-alike characters (curly quotes, dashes)
     *  for plain ones. An iPhone types "it’s" with a curly apostrophe by
     *  default, and that one character makes the whole text bill at 70
     *  characters a part instead of 160. */
    sendMessage(sid, { from, to, body, statusCallback }) {
      return call('POST', `${acct(sid)}/Messages.json`, { From: from, To: to, Body: body, StatusCallback: statusCallback, SmartEncoded: 'true' });
    }
  };
}

module.exports = { createTwilio, TwilioError };
