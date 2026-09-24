// workedMarks.js — "I HAVE DEALT WITH THIS PERSON", in one place.
//
// WHY THIS FILE EXISTS. A campaign drill grew two tabs that answer the same
// question about the same people and could not see each other:
//
//   "What came back"  — the tally, with a hand-ticked WORKED mark per row and
//                       a summary that reads "4 of 26 worked · 22 still to call"
//   "Drafts"          — the 26 written replies, each sent by a human press
//
// Send all 26 from the Drafts tab and the Replies tab still said 26 still to
// call, because the mark was private state inside CampaignReplies.svelte. The
// failure mode is not cosmetic: the operator finishes the texting run, reads
// "22 still to call", and phones people he texted four minutes ago — right
// after an accidental blast has already made this list twitchy about being
// contacted too much.
//
// So the key format and the storage live here, once, and both surfaces use
// them. Sending someone the answer IS working them; that is the whole purpose
// of the Drafts tab, so a send writes the same mark a tick does.
//
// DELIBERATELY DEVICE-LOCAL. This is one operator's progress through one
// afternoon's call list, not a business fact, and it must never cost a write
// to the shared doc or a merge against another device. It degrades to "no
// marks" on a device with storage off, which is the correct failure: the list
// is still complete and still workable, it just does not remember.

/** One entry per campaign, so a finished list drops in a single removeItem. */
export const workedKey = (campaignId) => 'cwc.campaignReplies.worked.' + campaignId;

/**
 * The identity of a row, stable across the tally and the drafts built from it.
 *
 * `kind` + record id + thread id — the same three fields `replyTally` puts on
 * every row and `buildCampaignReplyDrafts` copies onto every draft (as
 * `recordId`). The record id ALONE is not enough: client 12 and lead 12 are
 * different people, and an unmatched number has no record id at all, which is
 * why the thread id is on the end rather than being the whole key.
 */
export const markKey = (kind, recordId, threadId) =>
  (kind || 'client') + ':' + (recordId ?? '') + ':' + threadId;

/** Every mark for a campaign, as `{ key: markedAtMs }`. Never throws. */
export function loadWorked(campaignId) {
  if (campaignId == null) return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(workedKey(campaignId)) || 'null');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch (_) { /* storage off — the list starts fresh and still works */ }
  return {};
}

/** Write the whole map back, removing the entry entirely when it empties. */
export function saveWorked(campaignId, marks) {
  if (campaignId == null) return;
  try {
    if (marks && Object.keys(marks).length) {
      localStorage.setItem(workedKey(campaignId), JSON.stringify(marks));
    } else {
      localStorage.removeItem(workedKey(campaignId));
    }
  } catch (_) { /* the marks just don't survive a reload */ }
}

/**
 * Mark one person worked, without disturbing the rest.
 *
 * Read-modify-write against storage rather than against a caller's snapshot,
 * because the caller here is the OTHER tab: DraftsPanel holds no copy of the
 * marks, and must not clobber ticks made by hand on the replies list. ADD
 * only — sending never un-works someone.
 */
export function markWorked(campaignId, kind, recordId, threadId) {
  if (campaignId == null || !threadId) return;
  const marks = loadWorked(campaignId);
  const k = markKey(kind, recordId, threadId);
  if (marks[k]) return;
  marks[k] = Date.now();
  saveWorked(campaignId, marks);
}
