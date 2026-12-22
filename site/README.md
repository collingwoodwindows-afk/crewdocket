# site/ — crewdocket.com

The marketing site. Plain HTML, one stylesheet and one small script
(`js/site.js`: header hairline, phone menu, reveal-on-scroll); no build step.
Everything works with the script blocked. Served by the `docket-landing` Firebase Hosting site in the
`crewdocket` project (see `firebase.json` and `DEPLOY.md`).

| File | What it is |
|---|---|
| `index.html` | The home page: hero, how it works, features, what isn't live yet, pricing, questions. |
| `privacy.html`, `terms.html` | Plain-language drafts, **not yet reviewed by a lawyer**. Tagged `noindex` and left out of `sitemap.xml` until they are. |
| `404.html` | Served by Hosting for any missing path. |
| `styles/site.css` | Every page's styles. Tokens on `:root`, dark mode by `prefers-color-scheme`. |
| `js/site.js` | The only script. The CSP allows scripts from this origin only. |
| `assets/shots/` | Whole app screens with made-up sample data (see below). Each has a smaller `-600`/`-1440` copy for `srcset`. |
| `assets/frags/` | Cut-outs: single panels of the app on transparent backgrounds. |
| `assets/fonts/` | Instrument Sans (the app's typeface) and Geist Mono, self-hosted (OFL). |
| `assets/BRAND.md`, `mark.svg`, `mark-mono.svg` | The mark and why it is drawn that way. |
| `favicon.svg`, `icon-*.png`, `apple-touch-icon.png`, `og.jpg` | Rendered by `app/scripts/tools/render-icons.mjs` (the card from `og-card.source.html`). |
| `scripts/check.mjs` | Run before a deploy: every link, image and anchor resolves; sitemap/noindex agree. |

## Rules the copy follows

- **Nothing invented.** No customer names, logos, testimonials, ratings, user
  counts or revenue claims. The screens show a made-up business and say so.
- **Every claim is true of the app today.** What isn't live (a business
  texting number, card payments) is said plainly, in its own section.
- **The price is Sam's to set.** Until he does, the page says it's free right
  now, with no card, and that nothing is charged without an agreed price.

## Re-taking the screenshots

Two kinds of image, both from the real app with a made-up business:

- `assets/shots/` — whole screens (`shoot.mjs`), framed as a browser or phone.
- `assets/frags/` — **cut-outs**: one panel or card, captured with a
  transparent background (`frag.mjs --transparent`) so it sits on the site's
  dark stages at a size you can read. Pieces cropped mid-card get the `.fade`
  class.

Sources: the demo sandbox (`npm run dev` in `app/`, port 5320) for the office
and crew screens; the emulator app (port 5321) for what customers see, using
the sample records written by `.emulator-local/tools/shots/seed-share.cjs`
(a quote, an unpaid and a paid invoice, a request form).

Rules for every capture:

- `--at 09:40` — one consistent morning ("Good morning", nothing done yet).
- `--eval "$(cat no-texting.js)"` on office screens — the demo has inbound
  text threads, which a real business can't have until business numbers are
  live; the script removes the "Texts to book" row, the totals that count it
  and the Comms badge.
- Trade pages: `node seed-trades.cjs` writes one quote per trade (an invented
  business in each) to the emulator; shoot each as
  `node shoot.mjs trade-<key> "http://localhost:5321/s/<token>?preview=1" 390 763 3 --mobile --at 09:40 --sleep 1500`
  (tokens are printed by the seed script; window cleaning reuses
  `quote-phone`). The hero scene's figures live in `SCENES` in
  `scripts/build-trades.mjs` — keep them matching the seeded quotes.
- Afterwards run `python variants.py` (the -600/-1440 `srcset` copies) and
  `node app/scripts/tools/render-icons.mjs` (re-renders `og.jpg`).

The kit (`shoot.mjs`, `frag.mjs`, `probe.mjs`, `page.mjs`, `variants.py`) lives
in the gitignored `.emulator-local/tools/shots/`. `page.mjs` renders the whole
page in review slices (`--mobile`, `--dark`).

## Preview

```bash
npx http-server site -p 5330 -c-1
```
