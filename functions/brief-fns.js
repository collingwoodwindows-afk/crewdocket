'use strict';
// The Monday brief (lib/brief.js) — last week and this week in a line, sent
// to each business's owner and admins once a week, Monday from 7am where the
// business is. Runs hourly through Monday 09:00–16:00 UTC, which covers 7am
// local from Newfoundland to the Yukon; the stamp on orgs/{org}/meta/brief
// makes it once a week, and keeps the lines for the app to show.
const { onSchedule } = require('firebase-functions/v2/scheduler');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const B = require('./lib/brief.js');
const { sendPush, PUSH_SECRETS } = require('./push-fns.js');

const db = () => admin.firestore();
const OWNER_ROLES = new Set(['owner', 'admin']);
const DEFAULT_TZ = 'America/Toronto';

/** One business's brief, if it's due and not sent this week. */
async function briefFor(org, now = Date.now()) {
  const shared = (await db().doc(`orgs/${org}/meta/shared`).get()).data() || {};
  const set = shared.settings && shared.settings.business && shared.settings.business.timeZone;
  const tz = typeof set === 'string' && set ? set : DEFAULT_TZ;
  const due = B.briefDue(now, tz);
  if (!due.due) return { org, skipped: 'not-yet' };
  const metaRef = db().doc(`orgs/${org}/meta/brief`);
  const meta = (await metaRef.get()).data() || {};
  if (meta.week === due.week) return { org, skipped: 'sent' };

  const lastMon = B.addDays(due.week, -7);
  const thisSun = B.addDays(due.week, 6);
  const col = (c) => db().collection(`orgs/${org}/${c}`);
  const [jobs, invoices, quotes] = await Promise.all([
    col('jobs').where('date', '>=', lastMon).where('date', '<=', thisSun).get(),
    col('invoices').get(),
    col('quotes').where('status', 'in', ['sent', 'viewed']).get()
  ]);
  const data = (snap) => snap.docs.map((d) => d.data());
  const brief = B.weekBrief({ jobs: data(jobs), invoices: data(invoices), quotes: data(quotes), today: due.today, tz });
  const stamp = { week: due.week, at: new Date(now).toISOString() };
  if (!brief) {
    await metaRef.set({ ...stamp, lines: [], sent: 0 });
    return { org, skipped: 'quiet' };
  }
  const { sent = 0, quiet = 0 } = await sendPush(org, 'brief', brief.title, brief.body, { url: '/dashboard', id: 'brief:' + due.week }, { roles: OWNER_ROLES }) || {};
  // Nobody reached only because it's still their quiet hours: try again next
  // hour (the run goes until mid-morning in the west) instead of marking it sent.
  if (!sent && quiet) return { org, skipped: 'quiet-hours' };
  await metaRef.set({ ...stamp, lines: brief.lines, numbers: brief.numbers, sent });
  return { org, sent, lines: brief.lines };
}

exports.mondayBrief = onSchedule({ schedule: '0 9-16 * * 1', timeZone: 'Etc/UTC', secrets: PUSH_SECRETS, timeoutSeconds: 300, memory: '256MiB' }, async () => {
  const orgs = await db().collection('orgs').select().get();
  let briefed = 0;
  for (const d of orgs.docs) {
    try {
      const r = await briefFor(d.id);
      if (r.sent != null) briefed++;
    } catch (e) {
      logger.warn('mondayBrief: one business failed', { org: d.id, err: e.message });
    }
  }
  logger.info('mondayBrief', { orgs: orgs.size, briefed });
});

exports.briefFor = briefFor;
