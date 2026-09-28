/**
 * CrewDocket — inbound MMS media rehosting (ported from CWC Pro, where it runs
 * on live traffic).
 *
 * THE TIME BOMB THIS DEFUSES. Twilio's MediaUrlN values are Twilio-hosted: they
 * are auth-gated (the app cannot show them) and Twilio deletes the media on its
 * own schedule, so a photo a customer texted in quietly dies weeks later —
 * exactly when the owner needs it for a damage dispute. At receipt we copy each
 * media item into the business's own storage and store a durable URL instead.
 *
 * THE LAW OF THIS FILE: FAIL OPEN. This runs inside a HOT LIVE webhook — the
 * path every real customer text takes. A photo that might die later beats a
 * webhook 500 that drops a customer's message NOW. So:
 *
 *   · Any per-item failure (timeout, bad status, oversize, upload error)
 *     returns the ORIGINAL Twilio URL for that item — byte-identical to the
 *     pre-rehost behaviour.
 *   · The whole batch races a hard overall budget; blowing it returns the
 *     original array untouched.
 *   · rehostMediaUrls NEVER throws and NEVER rejects. The caller still wraps
 *     it in try/catch as belt-and-braces, but the guarantee lives here.
 *
 * OUTPUT SHAPE IS SACRED: same length, same order, array of plain URL strings.
 * Every current and future renderer of message.mediaUrls stays untouched.
 *
 * PATH CONVENTION — the app's own (app/src/lib/photos.js), inside the business:
 *
 *   orgs/{org}/photos/inbound-mms/{ownerDigits}/{sid}_{i}.{ext}
 *
 * photos/{scope}/{ownerId}/{file} under the business's folder, which is
 * precisely what the storage.rules block matches — so staff SDK reads of these objects work
 * under the EXISTING rules with no rules change ('inbound-mms' fits the app's
 * VALID_SCOPE regex, thread digits fit VALID_ID). Admin SDK writes bypass
 * rules, so the images-only/size clauses (written for client uploads) don't
 * constrain this server-side copy. Deterministic {sid}_{i} names mean a Twilio
 * webhook retry overwrites the same objects instead of duplicating them — and
 * the download token is derived from the path rather than random, so that
 * overwrite keeps the URL already stored on the message doc valid. See
 * downloadToken(); a random token per run would quietly break the first copy.
 *
 * URL STYLE — tokened Firebase download URL (firebaseStorageDownloadTokens
 * metadata), NOT a signed URL and NOT a public-ACL object. Chosen because it
 * is the exact URL species the app already stores everywhere else: client-side
 * getDownloadURL() mints the same thing for job photos, and storage.rules
 * documents it as the customer-facing sharing mechanism ("carries its own
 * auth and does not consult these rules"). It never expires, and it needs no
 * IAM signBlob grant on the runtime service account — a long-lived signed URL
 * would, and would rot silently if that grant were ever missing.
 */

"use strict";

const crypto = require("crypto");

// Twilio caps MMS at 10 media items; anything past that in the form body is
// malformed and stays on its original URL.
const MAX_ITEMS = 10;
// Per-item ceiling. Carrier MMS tops out around 5 MB (usually far below 1 MB);
// 10 MB is generous headroom and still trivially buffers in function memory.
const MAX_BYTES = 10 * 1024 * 1024;
// Abort the Twilio fetch itself after this long — one hung CDN connection must
// not eat the webhook deadline.
const FETCH_TIMEOUT_MS = 4000;
// Hard wall on the whole batch (fetches AND uploads, which run in parallel).
// Budget math for the webhook: Twilio allows 15 s; the owner-forward step
// already reserves 8 s; 5 s here leaves ~2 s of slack for the transaction.
const TOTAL_BUDGET_MS = 5000;

// contentType → extension, for a filename that reads honestly in the console.
// Anything unrecognized still rehosts — the extension is cosmetic, the stored
// contentType is what a browser actually honours.
//
// `Object.assign(Object.create(null), …)` — a null-prototype map, and it is
// not decoration. The key this is looked up with is a RESPONSE HEADER:
// `resp.headers.get("content-type")`, from a URL Twilio 307-redirects us to.
// On a plain object literal, `EXT_BY_TYPE["constructor"]` is the Object
// constructor and `["__proto__"]` is a prototype — both truthy, so the
// `|| "bin"` fallback below does not fire, and whatever comes back is
// interpolated straight into the Storage path a line later. A function
// stringifies to its entire source; `[object Object]` contains a space. The
// path is not re-sanitised after the extension is appended, and a segment
// with a "/" in it escapes the four-segment `photos/{scope}/{ownerId}/{file}`
// shape that storage.rules matches — which is the one structural assumption
// this file's path convention rests on.
//
// A null prototype means every miss is `undefined` and takes the fallback,
// which is what the comment above always claimed happened. No legitimate
// content-type behaves differently; this changes nothing for any real MMS.
const EXT_BY_TYPE = Object.assign(Object.create(null), {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/tiff": "tif",
  "audio/amr": "amr",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "video/mp4": "mp4",
  "video/3gpp": "3gp",
  "text/vcard": "vcf",
  "text/x-vcard": "vcf",
});

/** Storage path segments must fit the app's VALID_ID shape ([A-Za-z0-9_.-]).
 *  A MessageSid already does; a threadId is "+17051234567" and needs the "+"
 *  dropped. Empty after sanitizing falls back so the path never collapses a
 *  segment (which would escape the four-segment rules match). */
function pathSegment(raw, fallback) {
  const s = String(raw || "").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 80);
  return s && s !== "." && s !== ".." ? s : fallback;
}

/**
 * The download token for an object — DERIVED, not random.
 *
 * WHY NOT crypto.randomUUID(). Twilio retries an inbound webhook whenever it
 * does not get a clean 200, and index.js treats that as normal, designed
 * behaviour: the forward step budgets 8 s and answers Twilio late on purpose,
 * relying on the dedup guard to make the retry a no-op. But that guard lives
 * inside the transaction, which runs AFTER this module. So a retry re-uploads
 * to the same deterministic path — and a GCS overwrite replaces an object's
 * custom metadata wholesale. With a fresh random token per run, the second
 * upload would silently invalidate the token already written to the message
 * doc by the first, and the photo would 403 forever. That is precisely the
 * failure this file exists to prevent, walked back in through the side door.
 *
 * An HMAC over the path, keyed by the Twilio auth token, is stable across
 * retries and still unguessable to anyone without that secret — it never
 * leaves the server, and the URL it protects is the only thing published.
 * Shaped like a UUID because that is what every other Firebase download token
 * looks like, in the console and in the URLs getDownloadURL() mints.
 */
function downloadToken(path, key) {
  // Unreachable in practice — twilioInbound 503s before it ever calls us with
  // no auth token — but a keyless HMAC would be a *predictable* public token,
  // and that must never be the fallback. Random loses retry-idempotency only.
  if (!key) return crypto.randomUUID();
  const h = crypto.createHmac("sha256", String(key)).update(path).digest("hex");
  return [
    h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20, 32),
  ].join("-");
}

async function rehostOne(url, i, opts) {
  // Fetch from Twilio. Media URLs require basic auth (AccountSid:AuthToken)
  // and 307-redirect to an unauthenticated CDN URL; undici follows the
  // redirect and drops the Authorization header cross-origin, which is both
  // correct and what Twilio expects.
  //
  // The abort timer deliberately spans the BODY read, not just the headers.
  // fetch() settles the moment headers arrive, so clearing the timeout there
  // would leave a stalled CDN body streaming with no ceiling at all: the
  // overall budget would hand back the Twilio URLs while that read kept
  // burning the instance behind the already-sent response.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  let contentType, buf;
  try {
    const resp = await fetch(url, {
      signal: ctrl.signal,
      redirect: "follow",
      headers: {
        Authorization: "Basic " +
          Buffer.from(opts.accountSid + ":" + opts.authToken).toString("base64"),
      },
    });
    if (!resp.ok) throw new Error("media fetch HTTP " + resp.status);

    contentType =
      (resp.headers.get("content-type") || "application/octet-stream")
        .split(";")[0].trim().toLowerCase();
    const declared = Number(resp.headers.get("content-length") || 0);
    if (declared > MAX_BYTES) throw new Error("media too large (declared " + declared + ")");
    buf = Buffer.from(await resp.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
  if (buf.length === 0) throw new Error("media body empty");
  if (buf.length > MAX_BYTES) throw new Error("media too large (" + buf.length + ")");

  const ext = EXT_BY_TYPE[contentType] || "bin";
  const path = `${opts.prefix}/${opts.baseName}_${i}.${ext}`;
  // The token is what makes the download URL work without consulting rules —
  // the same mechanism behind every getDownloadURL() link the app stores.
  const token = downloadToken(path, opts.authToken);

  await opts.bucket.file(path).save(buf, {
    resumable: false, // one-shot PUT; resumable costs an extra round-trip
    metadata: {
      contentType,
      // Deterministic path per (sid, i): the object at a path only ever holds
      // the same bytes, so it can be cached as hard as the app's job photos.
      cacheControl: "public, max-age=31536000, immutable",
      metadata: {
        firebaseStorageDownloadTokens: token,
        source: "twilio-mms",
        twilioSid: String(opts.sid || "").slice(0, 64),
        twilioUrl: String(url).slice(0, 500),
      },
    },
  });

  // Under the emulators the object is in the local storage emulator, so the
  // link must point there; in production, Firebase's download host.
  const emu = process.env.FIREBASE_STORAGE_EMULATOR_HOST;
  const host = emu ? "http://" + String(emu).replace(/^https?:\/\//, "") : "https://firebasestorage.googleapis.com";
  return (
    host + "/v0/b/" + opts.bucket.name +
    "/o/" + encodeURIComponent(path) + "?alt=media&token=" + token
  );
}

/**
 * Copy Twilio-hosted MMS media into Firebase Storage.
 *
 * @param {string[]} urls        raw MediaUrlN values, in order
 * @param {object}   opts
 *   accountSid  Twilio account SID (basic-auth user for media fetch)
 *   authToken   Twilio auth token (basic-auth password)
 *   bucket      admin.storage().bucket()
 *   org         the business id — the files live under orgs/{org}/
 *   threadId    thread doc id (the E.164 phone) — becomes the owner segment
 *   sid         inbound MessageSid — becomes the deterministic file base name
 *   logger      firebase-functions logger (warn on fallback; never throws out)
 * @returns {Promise<string[]>} same length/order; each entry is the durable
 *   tokened URL, or the ORIGINAL Twilio URL wherever anything went wrong.
 */
async function rehostMediaUrls(urls, opts) {
  const original = (urls || []).map((u) => String(u));
  try {
    if (original.length === 0) return original;
    const work = original.slice(0, MAX_ITEMS);
    const shared = {
      accountSid: opts.accountSid,
      authToken: opts.authToken,
      bucket: opts.bucket,
      sid: opts.sid,
      prefix: (opts.org ? "orgs/" + pathSegment(opts.org, "unknown") + "/" : "") +
        "photos/inbound-mms/" + pathSegment(opts.threadId, "unknown"),
      baseName: pathSegment(opts.sid, Date.now().toString(36)),
    };

    // Per-item fail-open: each item independently falls back to its own
    // original URL, so one dead image never costs its siblings.
    const batch = Promise.all(work.map((u, i) =>
      rehostOne(u, i, shared).catch((e) => {
        opts.logger?.warn?.("MMS rehost fell back to Twilio URL", {
          index: i, sid: opts.sid, err: String((e && e.message) || e),
        });
        return original[i];
      })
    ));

    // Overall wall clock. If uploads are still in flight when it fires, the
    // message ships with the original URLs (today's behaviour) and any copies
    // that do land are merely unreferenced objects — cheap, harmless, and
    // overwritten in place if Twilio retries the webhook.
    let budgetTimer = null;
    const budget = new Promise((resolve) => {
      budgetTimer = setTimeout(() => {
        opts.logger?.warn?.("MMS rehost exceeded budget — keeping Twilio URLs", {
          sid: opts.sid, count: work.length,
        });
        resolve(null);
      }, TOTAL_BUDGET_MS);
    });

    let done;
    try {
      done = await Promise.race([batch, budget]);
    } finally {
      if (budgetTimer) clearTimeout(budgetTimer);
      // If the budget won, the still-running batch must not surface an
      // unhandled rejection later (it can't — every item catches — but a
      // no-op handler makes that a fact rather than an inference).
      batch.catch(() => {});
    }
    if (!done) return original;
    // Items past MAX_ITEMS (malformed payload) keep their original URLs.
    return done.concat(original.slice(work.length));
  } catch (e) {
    // The never-throw guarantee. Anything unexpected → exactly today's data.
    opts?.logger?.warn?.("MMS rehost failed wholesale — keeping Twilio URLs", {
      err: String((e && e.message) || e),
    });
    return original;
  }
}

module.exports = {rehostMediaUrls};
