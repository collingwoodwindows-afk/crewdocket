# Deploying CrewDocket

Everything runs against the real `crewdocket` Firebase project. Firebase CLI
commands need `--account collingwoodwindows@gmail.com`.

## What is live (deployed 2026-09-30, on Sam's go-ahead)

| Piece | Where | What |
|---|---|---|
| App | `app.crewdocket.com`, `crewdocket.web.app` (site `crewdocket`) | this repo's `app/dist` |
| Website | `crewdocket.com` (site `docket-landing`) | this repo's `site/` |
| Functions | us-central1 | the 15 in `functions/index.js` |
| Firestore | rules + indexes | `firestore.rules`, `firestore.indexes.json` |
| Secrets | Secret Manager | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (real, match `app/src/lib/push.js`); `TWILIO_MASTER_SID`, `TWILIO_MASTER_TOKEN` (placeholders — texting is closed) |
| Function settings | `functions/.env.crewdocket` | rate limits, `TEXTING_OPEN=false`, `SHARE_SHELL_ORIGIN` |
| Build-image cleanup | Artifact Registry | images older than 1 day are deleted |

Still live from v1 and **not** removed: the `createTenant` function. It is not
in this repo's source. Deploy functions by name (below) until Sam decides to
delete it; a plain `--only functions` deploy will offer to delete it.

Rollback: Hosting → Release history → roll back (Firebase console). Functions
and rules roll back by redeploying the previous commit.

## Still for Sam to do

1. **Turn on Firebase Storage** (job photos): Firebase console → Storage →
   Get started (location `us-central1`, next to the database). Then deploy the
   storage rules: `npx firebase deploy --only storage --project crewdocket --account collingwoodwindows@gmail.com`.
   Until then, photo uploads fail; everything else works.
2. **Finish `www.crewdocket.com`**: Hosting → `docket-landing` → Add custom
   domain → `www.crewdocket.com`, redirect to `crewdocket.com`. GoDaddy's
   `www` record already points at Firebase.
3. **Texting**: CrewDocket's own Twilio master account, then its real SID and
   token into the two secrets, and `TEXTING_OPEN=true` in `functions/.env.crewdocket`.
4. Decide whether to delete the v1 `createTenant` function.
5. Consider turning on Firestore point-in-time recovery (off today; the
   privacy page says so).

## The deploy

```bash
cd app && npm test && npm run build && cd ..
for t in functions/test/*.test.cjs; do node "$t" | tail -1; done
node site/scripts/check.mjs
npx firebase deploy --project crewdocket --account collingwoodwindows@gmail.com --non-interactive --only firestore:rules,firestore:indexes
npx firebase deploy --project crewdocket --account collingwoodwindows@gmail.com --non-interactive --only "functions:createOrg,functions:createInvite,functions:redeemInvite,functions:updateMember,functions:removeMember,functions:textingNumbersAvailable,functions:textingClaimNumber,functions:twilioSend,functions:twilioInbound,functions:twilioStatus,functions:registerPush,functions:quoteAccept,functions:leadSubmit,functions:shareViewed,functions:sharePage"
npx firebase deploy --project crewdocket --account collingwoodwindows@gmail.com --non-interactive --only hosting
```

Functions go before hosting: hosting rewrites `/s/**` to `sharePage`.
`--only hosting:crewdocket` or `--only hosting:docket-landing` ships one site.
To look before shipping the website:
`npx firebase hosting:channel:deploy <name> --only docket-landing --expires 7d …`
gives a private preview URL.

## After a deploy — checks

1. `https://app.crewdocket.com/#/signup` → start a test business → it lands on
   the dashboard with the getting-started guide.
2. New client → New quote → Text/Copy link → open the link in a private
   window: the page shows the business's letterhead, and the link preview
   (paste it into a text to yourself) reads "Quote #1001 from …".
3. Accept the quote on that page → the office gets the in-app alert and the
   quote reads Accepted.
4. Book it → Mark done → the invoice exists → "Copy link" → the Invoices list
   says "sent today · link".
5. Settings → Request form → open the form link → submit → a new lead appears.
6. `https://crewdocket.com/` loads; `/pricing` redirects to `/#pricing`.
