/**
 * functions/media-rehost.test.cjs — THE HOT WEBHOOK'S PHOTO PATH.
 *
 *   node functions/media-rehost.test.cjs
 *
 * ════════════════════════════════════════════════════════════════════════════
 * WHY THIS FILE EXISTS
 * ════════════════════════════════════════════════════════════════════════════
 * `rehostMediaUrls()` runs inside `twilioInbound` — the path every real
 * customer text takes — and it had no suite at all. It is the least
 * observable code in the repository: everything it does is invisible when it
 * works, its failures are designed to look exactly like success (it returns
 * the original Twilio URLs), and the damage it prevents surfaces WEEKS later,
 * on the day the owner opens a damage dispute and the photo the customer texted
 * has been deleted by Twilio.
 *
 * A module whose entire contract is "fail invisibly and correctly" cannot be
 * verified by using the app. It can only be verified here.
 *
 * ════════════════════════════════════════════════════════════════════════════
 * THE FIVE PROPERTIES, AND WHY EACH ONE IS LOAD-BEARING
 * ════════════════════════════════════════════════════════════════════════════
 *   1. NEVER THROWS, NEVER REJECTS. A throw here is a 500 from the webhook,
 *      which is a customer's message dropped NOW to protect a photo LATER.
 *      The module's own header calls this its law. §1.
 *   2. SHAPE IS SACRED. Same length, same order, plain URL strings. Every
 *      renderer of `message.mediaUrls` depends on it. §2.
 *   3. PER-ITEM FAIL-OPEN. One dead image must not cost its siblings. §3.
 *   4. RETRY-IDEMPOTENT. Twilio retries whenever it does not get a clean 200,
 *      and index.js answers late ON PURPOSE. The path and the download token
 *      are both derived, so a retry overwrites the same object and the URL
 *      already written to the message doc keeps working. A random token would
 *      403 the first copy forever. §4.
 *   5. THE PATH CANNOT BE STEERED BY A RESPONSE HEADER. §5, and see below.
 *
 * ════════════════════════════════════════════════════════════════════════════
 * §5 IS A REGRESSION TEST FOR A REAL DEFECT, FIXED 2026-08-03
 * ════════════════════════════════════════════════════════════════════════════
 * `EXT_BY_TYPE` was an object literal, and it is indexed with a value taken
 * from a response header — `content-type`, from the CDN URL Twilio redirects
 * to. `EXT_BY_TYPE["constructor"]` on a plain literal is the Object
 * constructor: truthy, so the `|| "bin"` fallback does not fire, and the
 * result is interpolated straight into the Storage object path. A function
 * stringifies to its whole source. `__proto__` yields a prototype.
 *
 * The path is not re-sanitised after the extension is appended, and the
 * module's own header rests a rules argument on that path having exactly four
 * segments (`photos/{scope}/{ownerId}/{file}` is what storage.rules matches).
 * A "/" arriving through the extension breaks that.
 *
 * The map is now null-prototype. These cases are pinned because the fix is one
 * character and looks like style.
 *
 * Zero dependencies, zero network, zero credentials: the bucket, the fetch and
 * the logger are all fakes.
 */
"use strict";

const path = require("path");
const {rehostMediaUrls} = require(path.join(__dirname, "..", "lib", "media-rehost.js"));

let pass = 0;
const failures = [];
function ok(section, label, cond, detail = "") {
  if (cond) { pass++; return; }
  failures.push(`[${section}] ${label}${detail ? "  — " + detail : ""}`);
}
function eq(section, label, got, want) {
  ok(section, label, JSON.stringify(got) === JSON.stringify(want),
    `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
}

// ─── fakes ──────────────────────────────────────────────────────────────────

/** A bucket that records every save. `fail` makes save() reject. */
function fakeBucket({ name = "demo-crewdocket.appspot.com", fail = false } = {}) {
  const saves = [];
  return {
    name,
    saves,
    file(p) {
      return {
        async save(buf, opts) {
          if (fail) throw new Error("upload denied");
          saves.push({ path: p, bytes: buf.length, opts });
        }
      };
    }
  };
}

const warnings = [];
const logger = { warn: (...a) => warnings.push(a.map(String).join(" ")) };

/** Install a fetch that answers from a table keyed by URL. */
function withFetch(table, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const r = typeof table === "function" ? table(url) : table[String(url)];
    if (!r) throw new Error("no route for " + url);
    if (r.throws) throw new Error(r.throws);
    return {
      ok: r.status === undefined || (r.status >= 200 && r.status < 300),
      status: r.status === undefined ? 200 : r.status,
      headers: {
        get: (k) => (r.headers || {})[String(k).toLowerCase()] ?? null
      },
      arrayBuffer: async () => {
        const b = r.body === undefined ? Buffer.from("PHOTOBYTES") : r.body;
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      }
    };
  };
  return Promise.resolve(fn()).finally(() => { globalThis.fetch = real; });
}

const OPTS = (bucket) => ({
  accountSid: "ACtest", authToken: "sekrit", bucket,
  threadId: "+17051234567", sid: "MM0123456789abcdef", logger
});

const T = (url) => ({ [url]: { headers: { "content-type": "image/jpeg" } } });

// ═══════════════════════════════════════════════════════════════════════════
// §1 — IT NEVER THROWS. THE WEBHOOK MUST NOT 500 BECAUSE OF A PHOTO.
// ═══════════════════════════════════════════════════════════════════════════
(async () => {
  const S = "never-throws";
  const URL0 = "https://api.twilio.com/media/ME0";

  // No bucket, no opts, garbage input — every one returns, none rejects.
  for (const [label, urls, opts] of [
    ["a null opts object", [URL0], null],
    ["an opts with no bucket", [URL0], { logger }],
    ["a bucket whose save() rejects", [URL0], OPTS(fakeBucket({ fail: true }))],
    ["null urls", null, OPTS(fakeBucket())],
    ["undefined urls", undefined, OPTS(fakeBucket())]
  ]) {
    let threw = null, out;
    try {
      await withFetch(T(URL0), () => rehostMediaUrls(urls, opts || {}))
        .then((r) => { out = r; });
    } catch (e) { threw = e; }
    ok(S, `${label} does not throw`, threw === null, threw && threw.message);
    ok(S, `${label} still returns an array`, Array.isArray(out));
  }

  // The empty case short-circuits without touching the bucket.
  const b = fakeBucket();
  eq(S, "an empty media list returns empty and uploads nothing",
    await rehostMediaUrls([], OPTS(b)), []);
  eq(S, "…and made no save call", b.saves.length, 0);
})()

// ═══════════════════════════════════════════════════════════════════════════
// §2 — THE OUTPUT SHAPE IS SACRED: same length, same order, plain strings.
// ═══════════════════════════════════════════════════════════════════════════
  .then(async () => {
    const S = "shape";
    const urls = ["https://t/0", "https://t/1", "https://t/2"];
    const bucket = fakeBucket();
    const out = await withFetch(
      Object.fromEntries(urls.map((u, i) => [u, { headers: { "content-type": ["image/jpeg", "image/png", "video/mp4"][i] } }])),
      () => rehostMediaUrls(urls, OPTS(bucket))
    );

    eq(S, "same length", out.length, urls.length);
    ok(S, "every entry is a plain string", out.every((u) => typeof u === "string"));
    ok(S, "order is preserved — item i's URL names item i's object",
      out[0].includes("_0.jpg") && out[1].includes("_1.png") && out[2].includes("_2.mp4"),
      out.join(" | "));

    // The path convention the storage.rules argument rests on.
    for (const s of bucket.saves) {
      const segs = s.path.split("/");
      eq(S, `"${s.path}" has exactly four segments`, segs.length, 4);
      eq(S, "…rooted at photos/inbound-mms", segs.slice(0, 2).join("/"), "photos/inbound-mms");
      ok(S, "…with the '+' stripped from the thread id (VALID_ID shape)",
        segs[2] === "17051234567", segs[2]);
      ok(S, "…and no empty segment", segs.every((x) => x.length > 0));
    }

    // In CrewDocket every file lives inside its business's folder, where the
    // storage rules' orgs/{o}/photos/{scope}/{owner}/{file} match is.
    {
      const b2 = fakeBucket();
      await withFetch({ [urls[0]]: { headers: { "content-type": "image/jpeg" } } },
        () => rehostMediaUrls([urls[0]], Object.assign(OPTS(b2), { org: "org_abc123" })));
      const segs = (b2.saves[0] && b2.saves[0].path || "").split("/");
      eq(S, "with a business, the path is orgs/{org}/photos/inbound-mms/{thread}/{file}",
        segs.slice(0, 4).join("/"), "orgs/org_abc123/photos/inbound-mms");
      eq(S, "…six segments in all", segs.length, 6);
    }

    // The emitted URL is the tokened Firebase download form, and the path in
    // it is encoded — an un-encoded slash would address a different object.
    ok(S, "the returned URL is a tokened firebasestorage download URL",
      out[0].startsWith("https://firebasestorage.googleapis.com/v0/b/" + bucket.name + "/o/") &&
      out[0].includes("?alt=media&token="), out[0]);
    ok(S, "the object path inside it is percent-encoded", out[0].includes("photos%2Finbound-mms%2F"));
  })

// ═══════════════════════════════════════════════════════════════════════════
// §3 — PER-ITEM FAIL-OPEN. One dead image must not cost its siblings.
// ═══════════════════════════════════════════════════════════════════════════
  .then(async () => {
    const S = "fail-open";
    const urls = ["https://t/ok", "https://t/404", "https://t/hang", "https://t/empty"];
    const bucket = fakeBucket();
    warnings.length = 0;

    const out = await withFetch({
      "https://t/ok": { headers: { "content-type": "image/jpeg" } },
      "https://t/404": { status: 404, headers: {} },
      "https://t/hang": { throws: "aborted" },
      "https://t/empty": { headers: { "content-type": "image/jpeg" }, body: Buffer.alloc(0) }
    }, () => rehostMediaUrls(urls, OPTS(bucket)));

    ok(S, "the good item was rehosted", out[0].includes("firebasestorage"), out[0]);
    eq(S, "a non-2xx keeps its ORIGINAL Twilio URL", out[1], urls[1]);
    eq(S, "a fetch that throws keeps its original", out[2], urls[2]);
    eq(S, "a zero-byte body keeps its original — an empty object is worse than a dying one", out[3], urls[3]);
    eq(S, "exactly one object was uploaded", bucket.saves.length, 1);
    ok(S, "each fallback was logged rather than swallowed silently", warnings.length >= 3, warnings.length + " warnings");

    // Oversize, declared and actual.
    const big = await withFetch({
      "https://t/declared": { headers: { "content-type": "image/jpeg", "content-length": String(11 * 1024 * 1024) } },
      "https://t/actual": { headers: { "content-type": "image/jpeg" }, body: Buffer.alloc(11 * 1024 * 1024) }
    }, () => rehostMediaUrls(["https://t/declared", "https://t/actual"], OPTS(fakeBucket())));
    eq(S, "a declared oversize keeps its original", big[0], "https://t/declared");
    eq(S, "an actual oversize keeps its original — the declared length is not trusted", big[1], "https://t/actual");

    // Past Twilio's 10-item cap.
    const many = Array.from({ length: 13 }, (_, i) => `https://t/m${i}`);
    const mb = fakeBucket();
    const mout = await withFetch(() => ({ headers: { "content-type": "image/jpeg" } }),
      () => rehostMediaUrls(many, OPTS(mb)));
    eq(S, "a 13-item payload still returns 13 entries", mout.length, 13);
    eq(S, "only the first ten are rehosted", mb.saves.length, 10);
    eq(S, "items 11-13 keep their originals", mout.slice(10), many.slice(10));
  })

// ═══════════════════════════════════════════════════════════════════════════
// §4 — RETRY IDEMPOTENCE. Twilio redelivers; index.js answers late on purpose.
//
// The whole design rests on this: same path AND same token on a second run, so
// the overwrite leaves the URL already written to the message doc valid. A
// random token per run would 403 the first copy forever — the exact failure
// this module exists to prevent, walked back in through the side door.
// ═══════════════════════════════════════════════════════════════════════════
  .then(async () => {
    const S = "idempotent";
    const urls = ["https://t/a", "https://t/b"];
    const run = () => {
      const bucket = fakeBucket();
      return withFetch(() => ({ headers: { "content-type": "image/jpeg" } }),
        () => rehostMediaUrls(urls, OPTS(bucket))).then((out) => ({ out, bucket }));
    };

    const first = await run();
    const second = await run();

    eq(S, "a redelivery produces byte-identical URLs", second.out, first.out);
    eq(S, "…and writes to the same object paths",
      second.bucket.saves.map((s) => s.path), first.bucket.saves.map((s) => s.path));

    // The token must depend on the auth token, or it is a public constant
    // anyone can compute from the path.
    const other = await withFetch(() => ({ headers: { "content-type": "image/jpeg" } }),
      () => rehostMediaUrls(urls, Object.assign(OPTS(fakeBucket()), { authToken: "different" })));
    ok(S, "a different auth token yields a different download token — it is keyed, not just derived",
      other[0] !== first.out[0]);

    // Different messages must not collide on one object.
    const otherSid = await withFetch(() => ({ headers: { "content-type": "image/jpeg" } }),
      () => rehostMediaUrls(urls, Object.assign(OPTS(fakeBucket()), { sid: "MMdifferent" })));
    ok(S, "a different MessageSid writes to a different path", otherSid[0] !== first.out[0]);

    // Cache headers are only safe BECAUSE the path is deterministic.
    ok(S, "objects are stored immutable — sound only because the path is content-stable",
      first.bucket.saves[0].opts.metadata.cacheControl.includes("immutable"));
    ok(S, "the download token is carried as firebaseStorageDownloadTokens metadata",
      !!first.bucket.saves[0].opts.metadata.metadata.firebaseStorageDownloadTokens);
    ok(S, "the token in the metadata is the token in the returned URL",
      first.out[0].endsWith(first.bucket.saves[0].opts.metadata.metadata.firebaseStorageDownloadTokens));
    ok(S, "the token is UUID-shaped, like every other Firebase download token",
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
        .test(first.bucket.saves[0].opts.metadata.metadata.firebaseStorageDownloadTokens));
  })

// ═══════════════════════════════════════════════════════════════════════════
// §5 — THE RESPONSE HEADER CANNOT STEER THE STORAGE PATH.  (regression)
// ═══════════════════════════════════════════════════════════════════════════
  .then(async () => {
    const S = "path-injection";

    for (const hostile of ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty"]) {
      const bucket = fakeBucket();
      const out = await withFetch({ "https://t/x": { headers: { "content-type": hostile } } },
        () => rehostMediaUrls(["https://t/x"], OPTS(bucket)));

      ok(S, `content-type "${hostile}" falls back to the .bin extension`,
        bucket.saves.length === 1 && bucket.saves[0].path.endsWith(".bin"),
        bucket.saves[0] && bucket.saves[0].path);
      ok(S, `content-type "${hostile}" still yields a four-segment path`,
        bucket.saves.length === 1 && bucket.saves[0].path.split("/").length === 4,
        bucket.saves[0] && bucket.saves[0].path);
      ok(S, `content-type "${hostile}" produces a returned string, not an object`,
        typeof out[0] === "string" && !out[0].includes("[object"), String(out[0]).slice(0, 80));
    }

    // A genuinely unknown type behaves the same way, which is the documented
    // contract — unrecognized still rehosts, the extension is cosmetic.
    const b = fakeBucket();
    await withFetch({ "https://t/x": { headers: { "content-type": "application/x-weird" } } },
      () => rehostMediaUrls(["https://t/x"], OPTS(b)));
    ok(S, "an unrecognised real type still rehosts, as .bin", b.saves[0].path.endsWith(".bin"));

    // A missing content-type must not crash the split(";") chain.
    const b2 = fakeBucket();
    const o2 = await withFetch({ "https://t/x": { headers: {} } },
      () => rehostMediaUrls(["https://t/x"], OPTS(b2)));
    ok(S, "a missing content-type defaults to application/octet-stream and rehosts",
      b2.saves.length === 1 && typeof o2[0] === "string");

    // Parameters are stripped and case is normalised before the lookup.
    const b3 = fakeBucket();
    await withFetch({ "https://t/x": { headers: { "content-type": "IMAGE/JPEG; charset=utf-8" } } },
      () => rehostMediaUrls(["https://t/x"], OPTS(b3)));
    ok(S, "the content-type is lowercased and its parameters stripped before lookup",
      b3.saves[0].path.endsWith(".jpg"), b3.saves[0].path);

    // A hostile thread id must not escape the four-segment shape either.
    const b4 = fakeBucket();
    await withFetch({ "https://t/x": { headers: { "content-type": "image/jpeg" } } },
      () => rehostMediaUrls(["https://t/x"], Object.assign(OPTS(b4), { threadId: "../../etc/passwd" })));
    eq(S, "a traversal-shaped threadId is sanitised to one flat segment",
      b4.saves[0].path.split("/").length, 4);
    // `../../etc/passwd` becomes `....etcpasswd`. The dots SURVIVE, and that
    // is fine — this was asserted the other way first and the assertion, not
    // the code, was wrong. A GCS object name is an opaque string, not a
    // filesystem path: there is no directory to walk up out of, and Storage
    // rules match on the literal `/`-delimited segments. The invariant that
    // actually matters is that the owner segment contains NO SLASH, because a
    // slash is what would turn one segment into two and drop the object
    // outside the four-segment block storage.rules matches. Asserting "no
    // dots" instead would fail on the first legitimate id containing one.
    const owner = b4.saves[0].path.split("/")[2];
    ok(S, "…and the owner segment carries no slash, which is the property that matters",
      !owner.includes("/") && owner.length > 0, owner);
    ok(S, "…and is not a bare relative-path token", owner !== "." && owner !== "..", owner);
    ok(S, "…and matches the app's VALID_ID shape", /^[A-Za-z0-9_.-]+$/.test(owner), owner);

    const b5 = fakeBucket();
    await withFetch({ "https://t/x": { headers: { "content-type": "image/jpeg" } } },
      () => rehostMediaUrls(["https://t/x"], Object.assign(OPTS(b5), { threadId: "///" })));
    eq(S, "a threadId that sanitises to nothing falls back rather than collapsing a segment",
      b5.saves[0].path.split("/")[2], "unknown");
  })

// ─── report ─────────────────────────────────────────────────────────────────
  .then(() => {
    const bar = "─".repeat(76);
    console.log("\n" + bar);
    console.log("MEDIA REHOST — the inbound MMS photo path, which had no suite until now");
    console.log(bar);
    if (failures.length) {
      console.log("\nFAILURES:");
      for (const f of failures) console.log("  · " + f);
    }
    console.log(`\n${pass} passed, ${failures.length} failed`);
    console.log(bar);
    console.log("SCOPE: fake bucket, stubbed fetch, no network and no credential. It proves");
    console.log("the DECISIONS. It does not prove a real Twilio media URL fetches, that the");
    console.log("runtime service account can write the bucket, or that the emitted download");
    console.log("URL opens in a browser. Those three are UNVERIFIED-LIVE.");
    console.log(bar + "\n");
    process.exit(failures.length ? 1 : 0);
  })
  .catch((e) => {
    console.error("\nSUITE CRASHED — that is itself a failure of the never-throws law:\n", e);
    process.exit(1);
  });
