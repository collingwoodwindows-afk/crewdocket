# site/ — crewdocket.com

The marketing site. Plain HTML and one stylesheet; no build step, no
JavaScript. Served by the `docket-landing` Firebase Hosting site in the
`crewdocket` project (see `firebase.json` and `DEPLOY.md`).

| File | What it is |
|---|---|
| `index.html` | The home page: hero, how it works, features, what isn't live yet, pricing, questions. |
| `privacy.html`, `terms.html` | Plain-language drafts, **not yet reviewed by a lawyer**. Tagged `noindex` and left out of `sitemap.xml` until they are. |
| `404.html` | Served by Hosting for any missing path. |
| `styles/site.css` | Every page's styles. Tokens on `:root`, dark mode by `prefers-color-scheme`. |
| `assets/shots/` | Real app screens with made-up sample data (see below). Each has a smaller `-600`/`-1440` copy for `srcset`. |
| `assets/fonts/` | Geist and Geist Mono, self-hosted (OFL). |
| `assets/BRAND.md`, `mark.svg`, `mark-mono.svg` | The mark and why it is drawn that way. |
| `favicon.svg`, `icon-*.png`, `apple-touch-icon.png`, `og.png` | Rendered by `app/scripts/tools/render-icons.mjs` (the card from `og-card.source.html`). |
| `scripts/check.mjs` | Run before a deploy: every link, image and anchor resolves; sitemap/noindex agree. |

## Rules the copy follows

- **Nothing invented.** No customer names, logos, testimonials, ratings, user
  counts or revenue claims. The screens show a made-up business and say so.
- **Every claim is true of the app today.** What isn't live (a business
  texting number, card payments) is said plainly, in its own section.
- **The price is Sam's to set.** Until he does, the page says it's free right
  now, with no card, and that nothing is charged without an agreed price.

## Re-taking the screenshots

The shots come from the demo sandbox (`npm run dev` in `app/`, port 5320) and,
for the customer's quote and invoice pages, from the emulator app (port 5321)
with a sample share written by `.emulator-local/tools/shots/seed-share.cjs`.
The screenshot kit (`shoot.mjs`, puppeteer-core) lives in the gitignored
`.emulator-local/tools/shots/`. After re-taking, regenerate the small copies
(Pillow, LANCZOS, WebP q84) and re-run `render-icons.mjs` for `og.png`.

## Preview

```bash
npx http-server site -p 5330 -c-1
```
