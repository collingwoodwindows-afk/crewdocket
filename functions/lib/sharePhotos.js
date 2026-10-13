// Job photos on the customer's invoice — the pure half (tested in node).
//
// The crew's before-and-after shots are proof the work was done. When the
// office leaves them on (the default; the invoice sheet can hide them), the
// customer's invoice page shows the photos of the job it bills. The share doc
// names the business and the job (only the business can write its own share,
// firestore.rules); share-photos-fns.js lists that job's photos and hands back
// view links. Nothing else in the business's storage is reachable this way.

'use strict';

const MAX_SHOWN = 12;
const TOKEN_RE = /^inv_[0-9]+_[a-z0-9]{12,40}$/;
const HUB_RE = /^hub_[0-9]+_[a-z0-9]{12,40}$/;
const JOB_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The storage folder for a customer page's visit: only a visit on that
 * page's "done lately" list whose photos aren't hidden.
 */
function hubPhotoPrefix(token, hub, jobId) {
  if (!HUB_RE.test(String(token || ''))) return null;
  if (!hub || hub.kind !== 'hub' || hub.retired === true || !hub.org) return null;
  const job = String(jobId == null ? '' : jobId);
  if (!JOB_ID_RE.test(job)) return null;
  const visit = (Array.isArray(hub.done) ? hub.done : []).find((d) => d && String(d.id) === job);
  if (!visit || visit.photos === false) return null;
  const org = String(hub.org);
  if (!/^[A-Za-z0-9]{6,64}$/.test(org)) return null;
  return `orgs/${org}/photos/jobs/${job}/`;
}

/** The storage folder of the job a share bills, or null when it may not show photos. */
function photoPrefix(token, share) {
  if (!TOKEN_RE.test(String(token || ''))) return null;
  if (!share || typeof share !== 'object' || share.retired === true) return null;
  if (share.showPhotos !== true || !share.org || share.jobId == null) return null;
  const org = String(share.org);
  const job = String(share.jobId);
  if (!/^[A-Za-z0-9]{6,64}$/.test(org) || !JOB_ID_RE.test(job)) return null;
  return `orgs/${org}/photos/jobs/${job}/`;
}

/**
 * Which files to show, oldest first (befores before afters), images only,
 * nothing in a sub-folder, at most twelve.
 * @param {Array<{ name: string, contentType?: string, size?: number, meta?: object, created?: string }>} files
 */
function pickPhotos(files, prefix) {
  return (Array.isArray(files) ? files : [])
    .filter((f) => f && typeof f.name === 'string' && f.name.startsWith(prefix) && !f.name.slice(prefix.length).includes('/'))
    .filter((f) => /^image\//.test(String(f.contentType || '')) && Number(f.size || 0) > 0)
    .map((f) => ({
      name: f.name,
      at: String((f.meta && f.meta.uploadedAt) || f.created || ''),
      w: Number(f.meta && f.meta.w) || 0,
      h: Number(f.meta && f.meta.h) || 0,
      caption: String((f.meta && f.meta.caption) || '').slice(0, 140),
      token: String((f.meta && f.meta.firebaseStorageDownloadTokens) || '').split(',')[0].trim()
    }))
    .filter((f) => /^[A-Za-z0-9-]{8,80}$/.test(f.token))
    .sort((a, b) => a.at.localeCompare(b.at) || a.name.localeCompare(b.name))
    .slice(0, MAX_SHOWN);
}

/**
 * The view link for an object, from its own download token — the same link
 * the app's getDownloadURL hands out, built without another round trip.
 * `emulatorHost` is FIREBASE_STORAGE_EMULATOR_HOST when running locally.
 */
function viewUrl(bucket, name, token, emulatorHost) {
  const origin = emulatorHost ? `http://${emulatorHost}` : 'https://firebasestorage.googleapis.com';
  return `${origin}/v0/b/${bucket}/o/${encodeURIComponent(name)}?alt=media&token=${encodeURIComponent(token)}`;
}

module.exports = { MAX_SHOWN, TOKEN_RE, HUB_RE, photoPrefix, hubPhotoPrefix, pickPhotos, viewUrl };
