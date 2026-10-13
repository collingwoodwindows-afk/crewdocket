// Customer sign-off — the pure half (tested in node). The record kept on the
// job, and the part of it the customer's invoice shows.

export const SIGNOFF_STATEMENT = 'The work is done to my satisfaction.';

const clip = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

/** The sign-off as the job keeps it. */
export function signoffRecord({ name, at, by, url, path }) {
  return {
    name: clip(name, 80),
    at: String(at || ''),
    by: clip(by, 60),
    statement: SIGNOFF_STATEMENT,
    ...(typeof url === 'string' && /^https?:\/\//.test(url) ? { url } : {}),
    ...(typeof path === 'string' && /^photos\/signoffs\/[A-Za-z0-9_.-]+\/signoff-\d+\.png$/.test(path) ? { path } : {})
  };
}

/** What the customer's invoice shows: who signed, when, the signature — or nothing. */
export function shareSignoff(job) {
  const s = job && job.signoff;
  if (!s || !s.name || !s.at) return null;
  return { name: clip(s.name, 80), at: String(s.at), statement: s.statement || SIGNOFF_STATEMENT, ...(s.url ? { url: s.url } : {}) };
}
