// listener-watch.js: is the always-on listener (the Mac reading iMessages)
// still working? Pure decisions only, so they can be tested without Firestore.
//
// The Mac posts an empty "beat" to ambientIngest every 15 minutes with how it
// is doing (ok, paused, no-disk-access, error). A scheduled job reads each
// device every 15 minutes and asks decide(): alert the owner once when the
// beats stop or the Mac reports it can't read Messages, and say so once when
// it comes back. Devices that have never sent a beat (the Android phone, an
// old Mac build) are never judged, so nothing alarms by mistake.
'use strict';

const BEAT_MS = 15 * 60000;          // the Mac beats this often
const STALE_MS = 2 * BEAT_MS + 5 * 60000;   // two missed beats and a little slack: 35 minutes
const PAUSED_MS = 3 * 3600000;       // paused by hand for longer than this gets one reminder
const HEALTH = new Set(['ok', 'paused', 'no-disk-access', 'error']);

/** Sanitize the beat the device sent. Anything unknown reads as plain ok. */
function cleanBeat(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const health = HEALTH.has(raw.health) ? raw.health : 'ok';
  const version = typeof raw.version === 'string' ? raw.version.slice(0, 20) : '';
  return { health, version };
}

/** What changes on the device doc when a beat arrives. */
function beatUpdate(dev, beat, now) {
  const out = { lastSeen: now, beats: true, health: beat.health, version: beat.version };
  if (beat.health !== (dev.health || 'ok')) out.healthSince = now;
  return out;
}

/**
 * One device, now: what (if anything) to tell the owner.
 *   { kind: 'stale' | 'no-disk-access' | 'error' | 'paused' | 'back', title, body } or null
 * dev.alerted holds the kind already sent, so each problem is told once.
 */
function decide(dev, now, timeZone = 'America/Toronto') {
  if (!dev || dev.beats !== true) return null;
  const label = dev.label || 'Your Mac';
  const lastSeen = Number(dev.lastSeen) || 0;
  const since = Number(dev.healthSince) || lastSeen;
  const at = (ms) => new Date(ms).toLocaleTimeString('en-CA', { timeZone, hour: 'numeric', minute: '2-digit' }).replace(/\s?([ap])\.?m\.?/i, (m, x) => x.toLowerCase() + 'm');

  let problem = null;
  if (now - lastSeen > STALE_MS) {
    problem = {
      kind: 'stale',
      title: 'Your Mac listener stopped',
      body: `${label} last checked in at ${at(lastSeen)}. Customer iMessages aren't being caught until it's back. Check that it's on, awake and online.`
    };
  } else if (dev.health === 'no-disk-access') {
    problem = {
      kind: 'no-disk-access',
      title: "Your Mac listener can't read Messages",
      body: `${label} lost Full Disk Access, so customer iMessages aren't being caught. Turn it back on in System Settings, Privacy and Security.`
    };
  } else if (dev.health === 'error') {
    problem = {
      kind: 'error',
      title: "Your Mac listener can't read Messages",
      body: `${label} is running but can't open Messages. Restarting the Mac usually fixes it.`
    };
  } else if (dev.health === 'paused' && now - since > PAUSED_MS) {
    problem = {
      kind: 'paused',
      title: 'Your Mac listener is still paused',
      body: `${label} has been paused since ${at(since)}. Customer iMessages aren't being caught. Resume it from the menu bar.`
    };
  }

  if (problem) return dev.alerted === problem.kind ? null : problem;
  if (dev.alerted) return { kind: 'back', title: 'Your Mac listener is back', body: `${label} is catching customer iMessages again.` };
  return null;
}

module.exports = { BEAT_MS, STALE_MS, PAUSED_MS, cleanBeat, beatUpdate, decide };
