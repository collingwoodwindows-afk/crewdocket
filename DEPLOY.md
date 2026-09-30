# Deploying CrewDocket

**Nothing here has been deployed.** Everything below runs against the real
`crewdocket` Firebase project and needs Sam's go-ahead first.

## What is live today (checked 2026-09-30, read-only)

| Piece | Live now | After this deploy |
|---|---|---|
| Hosting `crewdocket.web.app` | the old v1 app, released 2026-08-20 | this repo's `app/dist` |
| Functions | `createTenant` (v1, us-central1) | the 15 functions in `functions/index.js`; `createTenant` is not in the source, so the CLI will offer to **delete** it |
| Firestore / Storage rules | v1 rules | `firestore.rules`, `storage.rules` (per-business `orgs/{org}/…`) |
| Firestore data | whatever v1 wrote | untouched — nothing is migrated or deleted; the new rules simply don't grant access to v1's collections |

Rollback: Hosting → Release history → roll back to the 2026-08-20 release
(Firebase console). Functions and rules roll back by redeploying the previous
commit.

## Before the first deploy (only Sam can do these)

1. **Secrets** (Secret Manager; the deploy asks for any that are missing):
   - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` — web push. The public key is
     already in `app/src/lib/push.js`; the private half is in the gitignored
     `functions/.secret.local`.
   - `TWILIO_MASTER_SID`, `TWILIO_MASTER_TOKEN` — CrewDocket's own Twilio
     master account (not CWC's). Until there is one, any placeholder works:
     `TEXTING_OPEN` defaults to `false`, so no business can claim a number and
     every Text button hands the message to the phone.
2. Decide `SIGNUP_OPEN` (default `true`): whether strangers can start a
   workspace from `/signup` on day one.
3. OK the removal of `createTenant` when the CLI asks.

## The deploy

```bash
cd app && npm test && npm run build && cd ..
node functions/test/orgs.test.cjs && node functions/test/texting.test.cjs && node functions/test/views.test.cjs && node functions/test/share-page.test.cjs
npx firebase deploy --project crewdocket --account collingwoodwindows@gmail.com --only firestore:rules,firestore:indexes,storage,functions
npx firebase deploy --project crewdocket --account collingwoodwindows@gmail.com --only hosting
```

Functions go before hosting: hosting rewrites `/s/**` to `sharePage`, which
must exist first.

## After it's live — five checks

1. `https://crewdocket.web.app/signup` → start a test business → it lands on
   the dashboard with the getting-started guide.
2. New client → New quote → Text/Copy link → open the link in a private
   window: the page shows the business's letterhead, and the link preview
   (paste it into a text to yourself) reads "Quote #1001 from …".
3. Accept the quote on that page → the office gets the in-app alert and the
   quote reads Accepted.
4. Book it → Mark done → the invoice exists → "Copy link" → the Invoices list
   says "sent today · link".
5. Settings → Request form → open the form link → submit → a new lead appears.

## New since the v1 site (why this matters)

Customer-facing functions that only work once deployed: `quoteAccept`
(accept/decline on the customer's link), `leadSubmit` (the website request
form), `shareViewed` ("they opened it"), `sharePage` (link previews), plus
texting (`twilioSend/Inbound/Status`, number claiming) and web push.
