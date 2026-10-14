# CrewDocket — the best-in-class program

Started 2026-10-13. Not a feature list: everything a crew owner touches —
the app, the site that sells it, the first ten minutes, the help when they're
stuck, the reasons to trust it — built to the standard of the best software
company in the category, and then past it. Worked continuously; this file is
the map and the log.

## The bar

- **Effortless.** Act where you are. Fewer screens, fewer taps, nothing to
  learn. A phone in a driveway is the main device.
- **Honest.** No invented numbers, testimonials or customers. A feature not
  live yet says so. Prices are the owner's (and CrewDocket's price is Sam's).
- **The owner decides.** Nothing sends, books or charges by itself.
- **Fast and sturdy.** Boot budget ratchets down, every flow has a test, every
  public endpoint is rate-limited, crashes are reported and fixed.
- **Canadian first.** HST/GST/QST, provinces, CAD, PIPEDA.

## Track A — the product

Shipped this program: AI quote writer · move the day · job photos on
invoices · customer page asks (change day, book again) · quote templates ·
raise prices · calendar sync. Next:

1. **Referral program** — shipped 2026-10-13.
2. **Customer sign-off** — shipped 2026-10-13 (job sheet → invoice page).
3. **Photos on the customer page** — shipped 2026-10-13.
4. **Help in place** — shipped 2026-10-13: help sheet opens on the screen's guides; in search too.
5. **What's new** — shipped 2026-10-13 (top of Help, dot until seen; /whats-new).

## Track B — AI that does the office work

Rules: AI drafts, the owner confirms · numbers from the books, never the
model · everything works without AI · metered and capped per business ·
customer-facing AI only states what the business published.

0. **Platform** (functions/lib/ai/): one gateway (model param, fallbacks,
   refusals, structured output, prompt caching), an agent loop with tools
   (reads run, writes return Confirm cards), metering per business per month,
   daily caps, a platform kill switch, usage on /platform, a scripted fake for
   emulator e2e.
1. **Ask CrewDocket** — the assistant panel's Chat mode, which had no backend:
   live answers ("who owes me over 30 days?") and actions as Confirm cards
   ("book Priya for aeration Tuesday 9am", "move Friday to Monday"). Photos and
   voice in.
2. **Snap to quote** — photos of the house → windows, storeys, gutter run,
   driveway → quote lines from the price book, guesses flagged.
3. **Receipt scan** — photo → vendor, date, total, HST, category.
4. **Speed to lead** — each new request arrives with its first reply written.
5. **Crew notes → upsell** — "gutters overflowing" becomes "quote it".
6. **Monday brief** — shipped 2026-10-13 without AI: a Monday-7am push from the
   books (mondayBrief, the first scheduled function). AI may later only phrase it.
7. **Website receptionist** — the business page answers visitors from the
   business's own facts and prices, and hands the office a ready lead.
8. **Campaign writer** — promos under 160 characters with the opt-out line.

## Track C — the site and growth

1. **Switching from Jobber** — what moves over (the CSV import), what's
   different, how long it takes. Factual; no claims about them we can't back.
2. **Free tools** — shipped 2026-10-13: /hst-gst-calculator (every province, from
   the app's tax table) and /job-price-calculator (cost, margin, what to quote).
3. **Help centre** — shipped 2026-10-13: 18 guides, /help, one source with the app.
4. **What's new** page — shipped 2026-10-13, one source with the app.
5. **Security & privacy** page — folded into the privacy page's "How it is
   protected" (already factual); a separate page would only duplicate it.
6. **Sharper home page** — the strongest features (rain day, photos on bills,
   customer page, calendar sync) shown, not listed; mobile first.
7. **Search basics** — structured data per page, sitemap, internal links.

## Track D — first ten minutes, and trust

1. Sign-up → first quote sent in under two minutes, walked on a real-size
   phone every pass.
2. Sample business — shipped 2026-10-13: crewdocket-demo.web.app (sandbox build,
   invented 'demo' seed, noindex), from the home hero. `node app/scripts/build-demo.mjs`.
3. Backups and export visible; status of integrations honest.

## Track E — craft sweeps (continuous)

Per surface, phone and desktop: Dashboard, Calendar, Jobs, Quotes, Invoices,
Clients, Leads, Comms, Settings, crew Today, every customer page, the site.
Walk it, fix copy, empty and error states, tap targets, speed — on the spot.

## Owner to-dos (Sam)

- Real `ANTHROPIC_API_KEY` (AI hidden until then); AI pricing decision.
- Twilio master account; Stripe platform + Connect webhook; CrewDocket's own
  price; PITR on the crewdocket database; www certificate.
- Optional: point demo.crewdocket.com at the crewdocket-demo hosting site
  (Firebase console → Hosting → crewdocket-demo → Add custom domain).
- Firestore delete protection is OFF on the crewdocket database (nam5):
  `npx firebase firestore:databases:update "(default)" --delete-protection ENABLED
  --project crewdocket` — free, and stops the database itself being deleted.

## Log

- 2026-10-12 AI quote writer — shipped, hidden until keyed.
- 2026-10-13 Move the day · photos on invoices · customer asks · templates ·
  raise prices · calendar sync — shipped. Program written.
- 2026-10-13 Referral program — shipped (A1).
- 2026-10-13 AI gateway (B0: caps, metering, kill switch) + Ask CrewDocket
  (B1: app-run tools, Confirm cards) — shipped, hidden until keyed.
- 2026-10-13 Site: Moving from Jobber guide (C1); trade pages' feature list refreshed.
- 2026-10-13 Snap to quote (B2) · receipt scan (B3) · speed to lead (B4: plain reply for
  everyone, AI draft on arrival with a price guard) — shipped.
- 2026-10-13 Photos on the customer page (A3) · customer sign-off (A2: finger
  signature on the crew's phone, on the job and the invoice) — shipped; site
  crew list says so.
- 2026-10-13 Help centre (C3) + help in place (A4): 18 task guides, one source for
  the app sheet and crewdocket.com/help; a test proves every named button exists.
- 2026-10-13 What's new (A5/C4): ship log in Help + /whats-new, dot until seen.
- 2026-10-13 First ten minutes (D1) walked as a new window cleaner on a phone:
  New quote on the phone's Quick add; quote/invoice client box adds a new
  customer by name (Enter works, lower case capitalised); Raise prices hidden
  on an unpriced book; blank drafts left by a reload tidied; three help guides
  corrected from the walk.
- 2026-10-13 Count-based booking (per-window → 'How many?', invoice '12 × $6.00');
  crew week strip shows jobs not dollars; My Pay trend in words; home-screen
  and phone-alerts guides; home page What's new strip; Monday brief (B6) live.
- 2026-10-13 Free tools (C2: tax + job price calculators); public sample business (D2).
