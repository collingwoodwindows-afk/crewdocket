// E-transfer inbox, the pure half. A small Google Apps Script in the owner's
// own Gmail forwards each Interac notification email to CrewDocket; the server
// keeps the raw email (orgs/{org}/etransferInbox/{id}) and the app's matcher
// (app/src/lib/etransferMatch.js) reads it like a paste. Nothing here reads
// money out of the email or marks an invoice paid: the owner still taps.
'use strict';

const MAX_ITEMS = 20;          // one forward run
const MAX_BODY = 4000;         // an Interac notification is ~1,500 characters
const MAX_SUBJECT = 300;

/** A Gmail message id is hex; anything else is refused so it can be a doc id. */
function cleanId(raw) {
  const id = String(raw ?? '').trim();
  return /^[A-Za-z0-9_-]{6,64}$/.test(id) ? id : null;
}

/**
 * One forwarded email, or null when it isn't an Interac notification.
 * The word "interac" has to be in the subject or the body: the script's search
 * is the first filter, this is the second, so a stray forward of anything else
 * never lands in the inbox the office reads.
 */
function cleanEmail(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanId(raw.id);
  if (!id) return null;
  const subject = String(raw.subject ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_SUBJECT);
  const body = String(raw.body ?? '').replace(/\r\n?/g, '\n').slice(0, MAX_BODY);
  if (!/interac/i.test(subject + ' ' + body)) return null;
  const d = Number(raw.date);
  // A date from the future or before 2020 is a bad clock; keep when it arrived.
  const receivedAt = Number.isFinite(d) && d > 1577836800000 && d <= now + 3600000 ? d : now;
  return { id, subject, body, receivedAt };
}

/** Every usable email of one forward run, deduped by id, capped. */
function cleanBatch(items, now = Date.now()) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of items.slice(0, MAX_ITEMS * 2)) {
    const e = cleanEmail(raw, now);
    if (!e || seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

/** The push the owner gets: who sent it, as the subject line says. */
function pushFor(emails) {
  if (!emails.length) return null;
  const who = (s) => {
    const m = /\bfrom\s+(.+?)\s+(?:has been|was)\b/i.exec(s) || /e-transfer:\s*(.+?)\s+sent\b/i.exec(s);
    return m ? m[1].trim().slice(0, 60) : '';
  };
  if (emails.length === 1) {
    const name = who(emails[0].subject);
    return { title: name ? `e-Transfer from ${name}` : 'e-Transfer received', body: 'Tap to match it to an invoice.' };
  }
  return { title: `${emails.length} e-Transfers received`, body: 'Tap to match them to invoices.' };
}

/** The Apps Script the owner pastes into script.google.com. */
function appsScript({ url, token }) {
  if (!/^https:\/\//.test(url) || !/^[A-Za-z0-9_-]{30,}$/.test(token)) throw new Error('bad script input');
  return `// CrewDocket e-Transfer forwarder. Runs in your own Gmail.
// It sends only Interac e-Transfer notification emails to CrewDocket,
// then labels them so each one goes once. Nothing else leaves your inbox.
// Setup: paste this into a new project at script.google.com, press Run on
// "setup" once, and allow it. To stop: delete the project, or disconnect it
// in CrewDocket under Money, Match e-transfers.
const CREWDOCKET_URL = '${url}';
const CREWDOCKET_TOKEN = '${token}';
const LABEL = 'CrewDocket e-Transfer';

function sendToCrewDocket() {
  const label = GmailApp.getUserLabelByName(LABEL) || GmailApp.createLabel(LABEL);
  const threads = GmailApp.search('from:payments.interac.ca -label:"' + LABEL + '" newer_than:14d', 0, 20);
  const items = [];
  threads.forEach(function (t) {
    t.getMessages().forEach(function (m) {
      items.push({ id: m.getId(), subject: m.getSubject(), body: m.getPlainBody().slice(0, ${MAX_BODY}), date: m.getDate().getTime() });
    });
  });
  if (!items.length) return;
  const res = UrlFetchApp.fetch(CREWDOCKET_URL, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + CREWDOCKET_TOKEN },
    payload: JSON.stringify({ items: items.slice(0, ${MAX_ITEMS}) }),
  });
  if (res.getResponseCode() === 200) threads.forEach(function (t) { t.addLabel(label); });
  else console.log('CrewDocket said ' + res.getResponseCode() + ': ' + res.getContentText());
}

function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('sendToCrewDocket').timeBased().everyMinutes(10).create();
  sendToCrewDocket();
}
`;
}

module.exports = { MAX_ITEMS, MAX_BODY, cleanId, cleanEmail, cleanBatch, pushFor, appsScript };
