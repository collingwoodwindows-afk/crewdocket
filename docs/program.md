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

## Program 2 — from good to category-leading (started 2026-11-30)

Audit (site, signup, app, backend) found the craft already high: polished site,
3-step signup, 99 test suites, tenant-isolated rules. What separates CrewDocket
from a company worth hundreds of millions is not polish. It is, in order:

### P1 — What is genuinely missing (checked against the code, 2026-11-30)
Already built, so NOT on this list: the day's run (reorder + one-tap multi-stop
Maps), time on site (arrived/started/done stamps → minutes per job), job
costing and profit per job/client/crew (jobcost.js), expenses, reviews, recurring
work, online booking, customer page, campaigns, payment chasing.
1. **Turn on what is built but dark**: AI (needs ANTHROPIC_API_KEY), card
   payments (Stripe verification → Connect), texting (live 2026-11-30).
2. **QuickBooks Online / Xero sync** — the one large capability absent.
   Invoices and payments out nightly. Needs an Intuit developer app (Sam's login).
3. **Automatic route order** for runs over ~8 stops or several crews (geocode
   once per client; nearest-neighbour + 2-opt). Deliberately deferred before —
   revisit when a customer runs big days.

### P2 — Distribution (zero outside signups as of 2026-11-30)
1. Owner's own business as the case study (Collingwood Window Cleaning on
   CrewDocket: real, permissioned numbers).
2. Comparison and local pages (Jobber/Housecall Pro alternative Canada; per-trade
   per-province), structured data, Capterra/G2 listings.
3. Referral credit: a month free for both sides (referral program exists).
4. Activation measured on /platform: first quote sent within 7 days.

### P3 — Run like a company
1. Error alerts to Sam's phone (functions errors, failed payments, texting
   failures) — not only logs.
2. Firestore PITR + delete protection — ON 2026-11-30. Next: nightly export to a bucket.
3. Status page and in-app support chat routed to Sam.
4. Deploy key for CI (GitHub Actions) so main deploys itself.

### State at end of 2026-11-30 session (pick up here)
- Live: rules hardening, CI, signup + crash alerts, billing (OFF, BILLING_OPEN=false),
  email confirm, Message Sam, PITR + delete protection, invoice maker, 3 price guides,
  Jobber cost table, privacy/terms updated, contact email crewdocket@gmail.com,
  Search Console verified + sitemap submitted, texting ON (untested end-to-end).
- Shipping now: Continue with Google (signup + sign-in; createOrg accepts a Google ID token).
  Check Firebase Auth → Settings → Authorized domains includes app.crewdocket.com.
- Waiting on Sam: roll Stripe secret key (was pasted in chat), then Desktop files
  "CrewDocket - Stripe 1/2/3"; Anthropic key; confirm "Stripe covers losses" and
  finish Stripe Connect platform onboarding; Bing Webmaster import.
- Next: texting end-to-end test; deploy stripeConnect/billing with real keys, set
  BILLING_OPEN=true; activation funnel on /platform; more guides; Platform split of
  giant route files (Comms, Calendar, Settings).

### Pricing (set 2026-11-30)
$49 CAD per business per month after early access; whole crew, texting, AI and
booking included; 30-day trial; card payments Stripe 2.9% + 30c plus 1%.
Unit cost per business ~$3 (light) to ~$15–20 (heavy texting) — see the chat
of 2026-11-30 for the sources (Jobber, Housecall Pro, Twilio CA, Stripe CA,
Anthropic). AI runs on Sonnet 5.5.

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

## Truck sidekick (2026-11-30)
- Owner adds their own cell on Tell CrewDocket (orgs/{org}/meta/sidekick.phones, owner-only, max 3).
- Texting the business number from that cell: `today`/`tomorrow` answer at once by text (reads jobs server-side); `done X`, `spent $X item`, screenshots and anything else queue in orgs/{org}/sidekickInbox and reply "Tap Confirm in CrewDocket".
- Tell CrewDocket lists the queue ("From your texts" → Line it up): photos come back through the sidekickImages callable (bucket has no browser CORS), then the AI makes confirm cards. No write happens from a text.
- New AI write tool mark_job_done (server schema + client preview + markJobDone).
- Pure logic in functions/lib/sidekick.js, tests in functions/test/sidekick.test.cjs. Needs a claimed texting number and ANTHROPIC_API_KEY for the AI half.
- Inbound email leads still TODO (needs Postmark/Mailgun inbound domain).

## Moving CWC Pro into CrewDocket (ready 2026-11-30; run after the v0 redesign)
Rehearsed on the emulator with the real 2026-11-30 export: 316 clients, 261 jobs, 206 invoices, 39 quotes, 28 leads, 5 campaigns, 26 drafts, 40 crew extras, 3 payouts, pay rates, 235 text conversations / 700 messages / 32 opt-outs (kept opted out), crew Duk, Chris, Shiro, Kevin, Ian. Kept whole in meta/legacy: 3 commercial contracts, 1 Dazzle contractor batch. Not moved: 153 web-form leads CWC never brought in (still in CWC pendingLeads), the activity log.

Go-live, in order (one evening, ~1 hour):
1. Stop using CWC Pro for the night (no new jobs/texts there, or they're left behind).
2. Target business: a CrewDocket business with NO records (the import refuses one that has any). Sign up "Collingwood Window Cleaning" fresh if Sam's current org has test data.
3. Fresh export (read-only on CWC):  node app/scripts/tools/export-cwc.mjs --out C:\Users\culle\Documents\cwc-export-<date>
4. Dry run, then write:  node app/scripts/tools/import-cwc.mjs --data <dir>\cwc-data.json --quotes <dir>\cwc-quotes.json --collections <dir>\collections.json --org <orgId> --project crewdocket --live  [then add --write]
   (needs Application Default Credentials for firebase-admin on the PC, or run from a Cloud Shell)
5. Texting number: move CWC's Twilio number into the CrewDocket business's subaccount (same Twilio login) and point its webhook at twilioInbound, so customers keep texting the same number. Then set it as settings.texting.number.
6. Crew: Settings → Team → join codes for Duk, Chris, Shiro, Kevin; set Ian's role to sales.
7. Check: Comms shows the conversations, opted-out numbers show as opted out, an old invoice opens, next invoice number follows the old ones.
8. Leave CWC Pro up read-only (old invoice/quote links customers have still open there; old text photos live in its storage).

## 2026-12-01 go-live
- v0 landing (landing/, Next static export) is crewdocket.com's home page; `cd landing && npm run site` rebuilds it into site/, then deploy hosting:docket-landing. Old trade/help/tool pages unchanged (still the dark style).
- CWC moved: business YbX6PFH0WMQd6O6yIYX5 "Collingwood Window Cleaning" (owner collingwoodwindows@gmail.com, Google sign-in). 1,894 records + 235 text threads imported from the 2026-12-01 export.
- Crew join codes made 2026-12-01 (expire 2026-12-08): Desktop "CrewDocket crew logins.txt". New ones: Settings → Team, or `node app/scripts/tools/ops.mjs invites --org <id> --people "Name[:role]"`.
- Desktop app: desktop/ (Electron shell around app.crewdocket.com). `cd desktop && npm run dist` → dist/CrewDocket Setup 1.0.0.exe (unsigned: SmartScreen asks once).
- PENDING Sam's OK: deploy textingAdoptNumber + leadReplyDraft, then move the CWC line +1 249-499-5255 from the master Twilio account into the business (`ops.mjs call textingAdoptNumber --as collingwoodwindows@gmail.com --data-file n.json` with {"number":"+12494995255"}). Until then CWC Pro still owns that line.
- Old-schema orgs (12, companyName/wxLat fields) in the crewdocket project are leftovers from the pre-fork version; nothing reads them.

## 2026-12-12 website forms (branch website-forms, not deployed)
- leadSubmit now answers CORS for any https origin (lib/http.js corsPublic), so a business's own website form can post straight into its CrewDocket leads with its form id. No credentials are allowed; the form id, honeypot, fill time, per-IP and per-form limits still guard it. App endpoints keep the strict allow-list.
- Wanted first by Collingwood Window Cleaning, Ontario Window Cleaning and Collingwood Exteriors, whose forms still go to Formspree email (and CWC's homepage still writes to the retired CWC Pro).
- To ship: merge to main (CI deploys functions). Then each site posts { form, name, phone, email, address, services[], message, website:'', elapsedMs } to https://us-central1-crewdocket.cloudfunctions.net/leadSubmit.
