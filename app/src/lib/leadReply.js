// Speed to lead — the first reply to a new request, ready before the owner
// opens it (tested in node).
//
// Everyone gets a good one written from the request itself: their first
// name, what they asked about, the estimate the form showed them, and two
// days the business has room on. Where AI is switched on, the request also
// arrives with a reply written in a more natural voice (functions/
// lead-reply-fns.js → lead.aiReply); the owner can edit either, and sends it.

const WORKDAYS = [1, 2, 3, 4, 5, 6];
const addDays = (iso, n) => { const t = new Date(iso + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const off = (j) => /^(cancell?ed|skipped)$/i.test(String(j?.status || '')) || !!j?.deletedAt;

/** The next days the business has room on (Settings → Booking's days and jobs-a-day, or Mon–Sat / 4). */
export function nextOpenDays(jobs, settings, today, n = 2) {
  const b = (settings && settings.booking) || {};
  const days = Array.isArray(b.days) && b.days.length ? b.days.map(Number) : WORKDAYS;
  const perDay = Number(b.perDay) >= 1 ? Number(b.perDay) : 4;
  const notice = Number.isInteger(Number(b.noticeDays)) ? Math.max(1, Number(b.noticeDays)) : 1;
  const counts = {};
  for (const j of jobs || []) if (j && !off(j) && typeof j.date === 'string') counts[j.date.slice(0, 10)] = (counts[j.date.slice(0, 10)] || 0) + 1;
  const out = [];
  for (let d = addDays(today, notice), guard = 0; out.length < n && guard < 30; d = addDays(d, 1), guard++) {
    if (!days.includes(new Date(d + 'T12:00:00Z').getUTCDay())) continue;
    if ((counts[d] || 0) < perDay) out.push(d);
  }
  return out;
}

const spokenDay = (iso, today) => {
  const diff = Math.round((Date.parse(iso + 'T12:00:00Z') - Date.parse(today + 'T12:00:00Z')) / 86400000);
  if (diff === 1) return 'tomorrow';
  const d = new Date(iso + 'T12:00:00Z');
  const wd = d.toLocaleDateString('en-CA', { weekday: 'long', timeZone: 'UTC' });
  return diff < 7 ? wd : `${wd} the ${ordinal(d.getUTCDate())}`;
};
function ordinal(n) { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }

const firstOf = (name) => {
  const t = String(name || '').trim().split(/\s+/)[0] || '';
  return t && !/^\d/.test(t) && t.length > 1 && !t.includes('@') ? t : 'there';
};

/**
 * The reply written from the request alone.
 * @param {{ lead: any, business?: string, owner?: string, days?: string[], today: string }} o
 */
export function templateReply({ lead, business, owner, days = [], today }) {
  const what = String(lead?.service || '').trim();
  const about = what ? `your ${what.toLowerCase().replace(/,\s*([^,]*)$/, ' and $1')}` : 'the work';
  const est = lead?.estimate && Number(lead.estimate.total) > 0
    ? ` The form showed about $${Math.round(Number(lead.estimate.total)).toLocaleString('en-CA')} before tax - I'll confirm it once I've had a look.`
    : '';
  const when = days.length >= 2
    ? ` I could come by ${spokenDay(days[0], today)} or ${spokenDay(days[1], today)} - would either work?`
    : days.length === 1 ? ` I could come by ${spokenDay(days[0], today)} - would that work?` : ' When would suit you for a visit?';
  const sign = [String(owner || '').trim(), String(business || '').trim()].filter(Boolean).join(', ');
  // ASCII hyphens: one em dash makes a text bill at 70 characters, not 160.
  return `Hi ${firstOf(lead?.name)}, thanks for getting in touch about ${about}!${est}${when}${sign ? ' - ' + sign : ''}`;
}

/** The reply to show: the AI's if it came, else the one written from the request. */
export function replyFor({ lead, ...rest }) {
  const ai = lead?.aiReply && typeof lead.aiReply.text === 'string' && lead.aiReply.text.trim();
  return ai ? { text: lead.aiReply.text.trim(), source: 'ai' } : { text: templateReply({ lead, ...rest }), source: 'template' };
}
