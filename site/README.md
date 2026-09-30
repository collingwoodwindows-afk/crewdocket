# site/ — meta, legal and hygiene

Written 2026-08-02 by the `site:meta-and-legal` scope of the CrewDocket
marketing-site build. Spec: `docs/marketing-site.md`. Supporting facts:
`docs/crewdocket-project-facts.md`, `docs/crewdocket-rollout.md` §5.

This file covers the parts of the site that are invisible until they matter:
what goes in `<head>`, what the crawlers get, what the browser tab shows, and
the two legal documents that gate the footer. **It does not cover** the page
copy, the sections or the visual build — those belong to the other scopes.

---

## 1. What this scope owns

| File | What it is |
|---|---|
| `robots.txt` | Crawl policy. One `Disallow` (`/_attic/`), one `Sitemap:` line. |
| `sitemap.xml` | Only pages that exist. Clean URLs. Rules are written into the file. |
| `404.html` | Self-contained, no JS, five real destinations with a line each. |
| `terms.html` | **Unreviewed legal draft.** `noindex`. Gate below. |
| `privacy.html` | **Unreviewed legal draft.** `noindex`. Gate below. |
| `site.webmanifest` | Icons + theme colour. `display: browser` on purpose. |
| `favicon.svg` | The mark. 890 bytes. |
| `icon-192.png`, `icon-512.png`, `apple-touch-icon.png` | Raster fallbacks, generated from the same source. |
| `og.png` | 1200×630 social card, typographic — no fabricated UI, no numbers. |
| `og-card.source.html` | The source the card is rendered from, so it can be re-rendered. |
| `README.md` | This file. |

Not owned, not touched: `index.html`, `pricing.html`, `faq.html`,
`styles/`, `scripts/`, `sections/`, `assets/`, and everything under `v2/`,
`functions/`, `firebase.json`, `.firebaserc`.

---

## 2. The head block — paste into `index.html`

Drop-in replacement for the meta region of `index.html`'s `<head>`. Everything
here is either true or a decision with a reason attached. Per-page variants are
in §2.3.

```html
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">

<title>CrewDocket — booked from a text message</title>
<meta name="description" content="A customer texts. CrewDocket reads it, fills in the booking, and waits for you to press send. Field software built by a window cleaner in Collingwood, Ontario.">

<link rel="canonical" href="https://crewdocket.com/">

<!-- Explicit, because the app's hosting target carries a catch-all
     X-Robots-Tag: noindex and the two configs must never be confused.
     See §4, "The X-Robots trap". -->
<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1">

<meta name="theme-color" content="#09090B">
<meta name="color-scheme" content="dark">

<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">

<!-- Open Graph -->
<meta property="og:type" content="website">
<meta property="og:site_name" content="CrewDocket">
<meta property="og:url" content="https://crewdocket.com/">
<meta property="og:title" content="CrewDocket — booked from a text message">
<meta property="og:description" content="CrewDocket runs a real window-cleaning business in Collingwood every day. Now it can run yours.">
<meta property="og:locale" content="en_CA">
<meta property="og:image" content="https://crewdocket.com/og.png">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="CrewDocket — booked from a text message. Six taps.">

<!-- Twitter/X. No twitter:site — there is no account, and inventing one is
     the same category of mistake as inventing a testimonial. -->
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="CrewDocket — booked from a text message">
<meta name="twitter:description" content="CrewDocket runs a real window-cleaning business in Collingwood every day. Now it can run yours.">
<meta name="twitter:image" content="https://crewdocket.com/og.png">
<meta name="twitter:image:alt" content="CrewDocket — booked from a text message. Six taps.">

<link rel="stylesheet" href="styles/carbon.css">
```

### 2.1 Notes on specific lines

- **`lang="en-CA"`** on `<html>` — already correct in `index.html`. The old page
  said `en`; the pitch is Canadian, the spelling is Canadian, and the tax and
  CASL content only makes sense in Canada. Keep it.
- **Description length.** 158 characters. Google truncates around 155–160 on
  mobile; the existing description (203 characters) loses its last clause,
  which happens to be the Collingwood proof — the most valuable words in it.
- **`og:image`.** `index.html` currently omits it deliberately, on the correct
  reasoning that the only honest image is a real screenshot and there isn't one
  yet. `og.png` resolves that without breaking the rule: it is **typographic** —
  the wordmark, the H1, one true sentence and the domain. No drawn dashboard, no
  numbers, no invented UI. A link with no image renders as a grey stub in every
  chat app a crew owner uses, which costs real clicks.
  **When the demo build lands (spec §6), replace `og.png` with a real screenshot
  from it** and keep the same filename and dimensions.
- **`max-image-preview:large`** is what lets that card render at full width in
  Google Discover and image results. It costs nothing and it is not a claim.
- **No `keywords` meta.** Ignored since 2009.
- **No `format-detection`.** Phone-number auto-linking on iOS is useful here,
  not a bug — the audience calls people.
- **No preconnect to anything.** There is nothing third-party to preconnect to,
  and adding one would make the privacy policy's §3 false.

### 2.2 Fonts, when they land

Spec §4 requires self-hosted WOFF2, two weights, `font-display: swap`,
preloaded. When `site/static/fonts/` exists, add — and only then:

```html
<link rel="preload" href="/fonts/geist-400.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/geist-600.woff2" as="font" type="font/woff2" crossorigin>
```

Two weights only. Design law caps weight at 650, so there is no 700 file.
Preloading a font you don't use on first paint is a net loss — preload exactly
the two the hero renders with.

### 2.3 Per-page variants

| Page | `<title>` | `<link rel="canonical">` |
|---|---|---|
| `/` | `CrewDocket — booked from a text message` | `https://crewdocket.com/` |
| `/pricing` | `Pricing — CrewDocket` | `https://crewdocket.com/pricing` |
| `/faq` | `Questions — CrewDocket` | `https://crewdocket.com/faq` |
| `/privacy` | `Privacy policy (draft) — CrewDocket` | `https://crewdocket.com/privacy` |
| `/terms` | `Terms of service (draft) — CrewDocket` | `https://crewdocket.com/terms` |
| `/404` | `Page not found — CrewDocket` | none — never canonicalise a 404 |

Canonicals are **clean URLs**. That makes `"cleanUrls": true` a hard hosting
requirement, not a preference (§4).

---

## 3. Structured data — true facts only

One `<script type="application/ld+json">` in `index.html`, immediately before
`</head>`. It does not render, it does not affect layout, and it is the one
place on a marketing site where a fabricated number is machine-readable, so it
gets held to the same standard as the page.

### What is deliberately absent, and why

- **`aggregateRating`** — there are no ratings. This is exactly what the old
  site did with "4.9★". Inventing one here is worse than inventing it in HTML,
  because a rich result renders it as stars in Google's own interface.
- **`review`** — no real testimonials exist yet.
- **`interactionStatistic`** / user counts — the real number is one business.
- **`SearchAction`** — there is no search.
- **`sameAs`** — no verified social profiles. An unverified one is a lie with a
  URL on it.
- **`award`, `slogan`** as achievement claims — nothing to point at.

```html
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": "https://crewdocket.com/#org",
      "name": "CrewDocket",
      "legalName": "TO CONFIRM — the old footer printed 'CrewDocket Inc.' and that is unverified",
      "url": "https://crewdocket.com/",
      "logo": "https://crewdocket.com/icon-512.png",
      "email": "sam@crewdocket.com",
      "areaServed": { "@type": "Country", "name": "Canada" }
    },
    {
      "@type": "WebSite",
      "@id": "https://crewdocket.com/#site",
      "url": "https://crewdocket.com/",
      "name": "CrewDocket",
      "inLanguage": "en-CA",
      "publisher": { "@id": "https://crewdocket.com/#org" }
    },
    {
      "@type": "SoftwareApplication",
      "@id": "https://crewdocket.com/#app",
      "name": "CrewDocket",
      "url": "https://crewdocket.com/",
      "applicationCategory": "BusinessApplication",
      "applicationSubCategory": "Field service management",
      "operatingSystem": "Web browser",
      "inLanguage": "en-CA",
      "isAccessibleForFree": false,
      "description": "Field software for cleaning and exterior crews. A customer texts, CrewDocket reads it and fills in the booking, and waits for the operator to press send.",
      "publisher": { "@id": "https://crewdocket.com/#org" },
      "featureList": [
        "Reads inbound customer text messages and drafts the booking they imply",
        "Two-way texting with your customers from your own number",
        "A day sheet the crew reads on a phone",
        "Quotes and invoices, with a branded link your customer can read, accept and pay",
        "Crew pay and payout statements",
        "CSV export of clients, jobs, invoices, tax totals and payouts"
      ]
    }
  ]
}
</script>
```

Every entry in `featureList` traces to a verified capability in
`docs/marketing-site.md` §1.2 or §3.2. **Nothing about offline saving, GPS,
CSV import, customer self-booking, QuickBooks, Square or route optimisation
goes in this list** — those are the six false claims §3.2 catalogued, and a
`featureList` is a claim with a schema around it.

### 3.1 The price node — add only when the price is decided

Ownership item 12 in the spec makes the price Sam's decision, and it is not
made. When it is, and **only if the same number is printed on `/pricing`**,
append to the `SoftwareApplication` node:

```json
"offers": {
  "@type": "Offer",
  "priceCurrency": "CAD",
  "price": "89.00",
  "availability": "https://schema.org/LimitedAvailability",
  "url": "https://crewdocket.com/pricing",
  "priceSpecification": {
    "@type": "UnitPriceSpecification",
    "price": "89.00",
    "priceCurrency": "CAD",
    "referenceQuantity": {
      "@type": "QuantitativeValue",
      "value": 1,
      "unitCode": "MON"
    }
  }
}
```

`LimitedAvailability` is the honest value while the founding cohort is capped
at ten. A structured price that disagrees with the printed price is a Merchant
listing violation and, more to the point, is the thing a buyer screenshots.

### 3.2 FAQ structured data — a rule, not a block

`FAQPage` markup is worth having on `/faq`, and it has one hard condition:
**every question and answer in the markup must appear, verbatim and visible, on
the page.** Google's guidance requires it and the spec's own honesty rule
requires it twice over — two of the six objections in §S7 are engineering-
blocked and must not be answered anywhere, including in a JSON blob nobody
reads.

```json
{
  "@type": "FAQPage",
  "@id": "https://crewdocket.com/faq#faq",
  "mainEntity": [
    {
      "@type": "Question",
      "name": "<copy the visible question, exactly>",
      "acceptedAnswer": { "@type": "Answer", "text": "<copy the visible answer, exactly>" }
    }
  ]
}
```

### 3.3 Breadcrumbs on subpages

```json
{
  "@type": "BreadcrumbList",
  "itemListElement": [
    { "@type": "ListItem", "position": 1, "name": "CrewDocket", "item": "https://crewdocket.com/" },
    { "@type": "ListItem", "position": 2, "name": "Pricing" }
  ]
}
```

Last item carries no `item` — it is the current page.

---

## 4. Hosting requirements

Stated here because this scope must not touch `firebase.json`. Whoever wires
the hosting target needs all six.

1. **`"cleanUrls": true`** — hard requirement. Every canonical and every
   `sitemap.xml` entry is extensionless. Without it they all 404.
   Internal `href`s keep `.html` on purpose so the pages open from disk;
   Firebase redirects `.html` → clean automatically.

2. **No catch-all rewrite to `/404.html`.** Spec §7.2 sketches
   `{"source": "**", "destination": "/404.html"}`. Do not ship it. Firebase
   Hosting serves `404.html` automatically on a miss **with a real 404 status**;
   a rewrite turns every miss into a `200 OK` soft-404, which Google treats as
   a quality problem and which makes a broken link invisible in Search Console.
   Rewrites are for SPAs. This is not one.

3. **THE X-ROBOTS TRAP.** The existing `cwc-pro-app` hosting object ends with a
   catch-all `X-Robots-Tag: noindex, nofollow`. Correct for a private CRM,
   fatal here. The marketing entry must define its own `headers` block and must
   never inherit or copy that rule. Post-deploy check, and it belongs in the
   deploy script rather than in someone's memory:

   ```
   curl -sI https://crewdocket.com | grep -i x-robots-tag   # must print nothing
   curl -sI https://crewdocket.com/robots.txt | head -1     # must be 200
   ```

4. **Headers to set:**
   - HTML: `Cache-Control: public, max-age=0, must-revalidate`
   - `/assets/**`, `/fonts/**`, `/styles/**`, `/scripts/**`: `public, max-age=31536000, immutable`
   - `X-Content-Type-Options: nosniff`
   - `Referrer-Policy: strict-origin-when-cross-origin`
   - `/site.webmanifest`: `Content-Type: application/manifest+json` if the
     default mapping does not already produce it.

5. **`www.crewdocket.com` does not resolve at all today** (curl returns 000).
   Add the hostname in the Firebase console and let it redirect to the apex.
   Anyone typing the www form currently gets nothing.

6. **Never in the same deploy command as the app.**
   `firebase deploy --only hosting:site` cannot touch `cwc-pro-app`, functions
   or Firestore rules. Keep it that way.

---

## 5. The mark

Authored for this build, in the CARBON language, from the app's own vocabulary:
a **cobalt rail** — the same inset accent bar the app paints on an active row
(`v2/src/app.css:659`) — beside three ink rows of decreasing width, the docket.
One accent. No gradient, no glow, no bevel, no wordmark inside the tile.

- Tile `--bg-0` `#09090B`, hairline `rgba(255,255,255,.11)`, radius 22/100.
- Rail `--accent` `#3b82f6`, 8×48 on a 100 grid.
- Rows `--ink-0` at 84% / 64% / 50% — the exact ink ladder.

At 16 px the rail is what survives, which is the point: a cobalt stroke on
near-black is identifiable in a tab strip at a glance.

**Regenerating the rasters** (source of truth is `favicon.svg`; the PNGs are
full-bleed, no rounded corners, because platforms apply their own mask):

```bash
CH="/c/Program Files/Google/Chrome/Application/chrome.exe"
for s in 192 512; do
  "$CH" --headless=new --disable-gpu --hide-scrollbars \
        --force-device-scale-factor=1 --window-size=$s,$s \
        --screenshot="icon-$s.png" "file:///…/icon-raster.html"
done
# apple-touch-icon.png is the same source at 180.
```

`og.png` re-renders the same way from `og-card.source.html` at 1200×630.

`site.webmanifest` declares `"display": "browser"` deliberately. A marketing
page is a page. Declaring `standalone` would make Chrome offer to install a
brochure, which is both annoying and slightly dishonest about what it is.

---

## 6. The legal drafts — read this before linking them

`terms.html` and `privacy.html` are **drafts written by an engineering agent so
that a lawyer has a shape to correct instead of a blank page.** They are not
legal advice and they are not sufficient to publish.

Both files carry, deliberately:

- a `<meta name="robots" content="noindex, nofollow">`,
- a draft notice at the top of the visible page,
- inline `TO CONFIRM` slots wherever a fact is unverified — entity name,
  registered address, price, mailbox, data region, retention windows,
- a closing **"Open questions for counsel"** section (Terms §21, Privacy §16)
  listing the specific decisions the draft could not make.

They are **excluded from `sitemap.xml`** and must **not** be linked from the
site footer or from the app's sign-in line until counsel has reviewed them.
The footer link is what turns a draft into a published representation.

**The hardest gate is inside the privacy policy.** §11 ("How it is protected")
carries a callout saying the policy cannot be published, and no operator should
be asked to upload a real client list, until the outstanding access-control
work ships (`docs/engineering-review.md` P0-1/P0-2/P0-3 — six accounts sharing
one compiled-in password, and Firestore rules granting any signed-in account
read+write on `/cwc/{doc}`). A security section that reads better than the
system it describes is the same class of problem as a `Math.random()` visitor
counter, and it is the one a regulator takes least kindly to.

### What the drafts do cover

Both halves of the brief, in the order a lawyer will want them:

- **Controller/processor stated plainly** — the crew is accountable for their
  customers' personal information, CrewDocket is their service provider,
  operating on their instructions. PIPEDA keeps the transferring organisation
  accountable, which is why the written agreement is not optional.
- **Export and exit** — CSV export from inside the product any time; a complete
  machine-readable copy on written request at no charge; a thirty-day read-only
  window after cancellation, deletion from live systems within ninety days,
  backups aging out on the real seven-day PITR cycle.
- **CASL** — the Operator is the sender; express or implied consent required
  per number with the real expiry windows; identification and unsubscribe;
  STOP honoured; A2P 10DLC registration; the penalty figures, which are why
  the section is the longest one in the document.
- **PIPEDA basics** — purposes, consent and withdrawal, retention table,
  access and correction, the OPC's actual address for complaints.
- **Stripe as a sub-processor**, alongside Google Cloud, Twilio, Google
  Workspace and a not-yet-active Anthropic entry — each with what it does and
  where it stores data.
- **Cross-border disclosure** — that information in the United States is
  reachable by that country's legal process, stated in a callout rather than a
  footnote, because it is the disclosure PIPEDA requires and the old site's
  "PIPEDA & GDPR ready" badge never made.
- **Breach notification** — 72 hours to the Operator, OPC reporting where
  CrewDocket is accountable, 24-month breach records.
- **Limitation of liability** — mutual exclusion of indirect damages, cap at
  twelve months of fees, carve-outs, and an explicit note that counsel should
  decide whether a privacy breach sits above the cap.
- **Two clauses a competitor's terms will not have**: the covenant (§8 —
  nothing sends itself, with its two honest carve-outs), and the shutdown
  clause (§15 — sixty days' notice, export throughout, prepaid fees refunded).

---

## 7. Invariants — things later work must not quietly break

1. **No third-party requests, from any page.** As of this writing the whole
   `site/` tree references exactly zero external hosts. `privacy.html` §3 says
   so in print: no cookies, no analytics, no tracking pixels, no embeds. Adding
   an analytics snippet, a Google Font, a YouTube embed or a chat widget makes
   a published privacy policy false. If one of those is genuinely wanted,
   §3 gets rewritten in the same change — not afterwards.

2. **The sitemap only lists pages that return 200.** Rules are written into
   the file itself.

3. **Canonicals and the sitemap must agree on URL shape.** Both clean today.
   If `cleanUrls` changes, both change.

4. **`featureList` in the JSON-LD is a claims surface.** It gets the same
   review as body copy.

5. **The favicon does not change.** Users find a tab by its icon.

---

## 8. Verification performed

- Every file in this scope opens from `file://` in a browser with no build
  step. `404.html` is the one exception to relative linking: its `href`s are
  root-absolute (`/pricing.html`), which is **required** — Firebase serves it
  for a miss at any depth while the browser's address bar still shows the
  missing path, so relative links would resolve against the wrong directory.
  It therefore renders correctly from disk but its links only resolve when
  served from a root.
- `sitemap.xml` parses as XML; namespace is
  `http://www.sitemaps.org/schemas/sitemap/0.9`.
- `site.webmanifest` parses as JSON.
- `404.html`, `terms.html`, `privacy.html` parse as HTML with no unclosed
  elements, and render with JavaScript disabled — there is no JavaScript in
  any of them.
- Every internal link in the three pages resolves to a file that exists in
  `site/`.
- Icon PNGs verified at 192×192, 512×512 and 180×180; `og.png` at 1200×630.
- Layout measured in a real engine at a phone-class viewport:
  `document.scrollWidth === clientWidth` on all three pages — **no horizontal
  scroll**. Wide tables scroll inside their own `overflow-x: auto` container.
  Every navigation, footer and list target measures ≥ 44 px tall. (One
  overflow bug was found and fixed this way: the `TO CONFIRM` slots were
  `white-space: nowrap` and carried whole sentences, which pushed the document
  to 1762 px wide at a 485 px viewport. Desk-reasoning would not have caught
  it; measuring did.)
- Design-law grep across the three pages: zero `text-transform`, zero
  `gradient`, zero `box-shadow`, zero `font-weight` above 600, zero emoji.
  Colour census returns only the CARBON ladder plus one cobalt family
  (`#3b82f6`, `#2563eb`, `#2b6fd9`, `#60a5fa`).

### Page weight, measured

| File | Bytes | gzip |
|---|---:|---:|
| `404.html` | 7,659 | 2,993 |
| `terms.html` | 33,232 | 11,983 |
| `privacy.html` | 31,997 | 11,183 |
| `robots.txt` | 684 | 459 |
| `sitemap.xml` | 1,873 | 939 |
| `site.webmanifest` | 828 | 403 |
| `favicon.svg` | 890 | 434 |
| `icon-192.png` | 537 | 149 |
| `icon-512.png` | 5,910 | 4,570 |
| `apple-touch-icon.png` | 487 | 166 |
| `og.png` | 49,577 | 45,726 |
| `og-card.source.html` | 2,682 | 1,367 |
| **Deployable total for this scope** | **135,656** | **~80,372** |

`README.md` (21,220 B) is documentation and should be excluded from the
deployed directory, or left in — it costs nothing and it is not linked.

Per-page transfer, which is the number that matters on LTE in a driveway:

- **`/404`** — 7.7 KB HTML (3.0 KB gzip) + `favicon.svg` 890 B. **One request
  for the document.** No stylesheet, no script, no font, no image.
- **`/terms`** — 33.2 KB (12.0 KB gzip), same story.
- **`/privacy`** — 32.0 KB (11.2 KB gzip), same story.

All three are self-contained on purpose: a legal page and a 404 must render
even when the thing that broke was a stylesheet path. The cost is roughly
4 KB of duplicated CSS per page, paid once, uncached — cheaper than the
round-trip it replaces.
