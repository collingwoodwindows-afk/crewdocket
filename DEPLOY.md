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
| Storage | bucket `crewdocket.firebasestorage.app` (set up by Sam 2026-09-30) | `storage.rules` |
| Secrets | Secret Manager | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (real, match `app/src/lib/push.js`); `TWILIO_MASTER_SID`, `TWILIO_MASTER_TOKEN` (placeholders — texting is closed) |
| Function settings | `functions/.env.crewdocket` | rate limits, `TEXTING_OPEN=false`, `SHARE_SHELL_ORIGIN` |
| Build-image cleanup | Artifact Registry | images older than 1 day are deleted |

Still live from v1 and **not** removed: the `createTenant` function. It is not
in this repo's source. Deploy functions by name (below) until Sam decides to
delete it; a plain `--only functions` deploy will offer to delete it.

Rollback: Hosting → Release history → roll back (Firebase console). Functions
and rules roll back by redeploying the previous commit.

## The admin panel

`https://app.crewdocket.com/#/platform` — every business, signups, the
activation funnel, sources. Only the uids in `PLATFORM_ADMIN_UIDS`
(`functions/.env.crewdocket`: Sam's collingwoodwindows@ and loacan25@
accounts) can load it; sign in with either ("Forgot password?" if needed).

## Still for Sam to do

1. **`www.crewdocket.com`**: added by Sam (redirects to `crewdocket.com`);
   Firebase issues its certificate on its own. GoDaddy's `www` record already
   points at Firebase.
2. **Texting**: CrewDocket's own Twilio master account, then its real SID and
   token into the two secrets, and `TEXTING_OPEN=true` in `functions/.env.crewdocket`.
3. Decide whether to delete the v1 `createTenant` function.
4. Done 2026-11-30: Firestore point-in-time recovery (7 days) and delete
   protection are ON. (Was: consider turning on PITR; the
   privacy page says so).

## Automatic deploys (GitHub Actions)

`.github/workflows/ci.yml` runs every test suite (app, functions, website
links, security rules on the emulators) on every push and pull request. A push
to `main` that passes then deploys rules, functions and both hosting sites to
`crewdocket` — once the repo has a `FIREBASE_SERVICE_ACCOUNT` secret (the JSON
key of a service account with Firebase Admin rights). Until that secret exists
the deploy job only prints that it skipped.

## The deploy (by hand)

```bash
cd app && npm test && npm run build && cd ..
for t in functions/test/*.test.cjs; do node "$t" | tail -1; done
node site/scripts/stamp.mjs && node site/scripts/check.mjs   # fingerprint assets, then prove every link resolves
npx firebase deploy --project crewdocket --account collingwoodwindows@gmail.com --non-interactive --only firestore:rules,firestore:indexes,storage
npx firebase deploy --project crewdocket --account collingwoodwindows@gmail.com --non-interactive --only "functions:createOrg,functions:createInvite,functions:redeemInvite,functions:updateMember,functions:removeMember,functions:textingNumbersAvailable,functions:textingClaimNumber,functions:twilioSend,functions:twilioInbound,functions:twilioStatus,functions:registerPush,functions:quoteAccept,functions:leadSubmit,functions:shareViewed,functions:sharePage,functions:platformOverview"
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
