/**
 * ═══════════════════════════════════════════════════════════════════════════
 * scheduled-backup.js — THE COPY THAT SURVIVES LOSING THE GOOGLE ACCOUNT
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * DONE.md gate 2.2. Before this file, the entire disaster plan for a business
 * that already survived one wipe was Firestore PITR: a console feature, a
 * 7-day window, no copy anywhere but inside the one project.
 *
 * PITR is a good tool for the failure it covers (a bad write, noticed fast).
 * It covers none of the three failures that actually end a company:
 *
 *   1. PROJECT DELETION.       30-day soft delete, then the data and every
 *                              recovery mechanism inside it are gone together.
 *   2. BILLING SUSPENSION.     A card expires, a fraud hold lands, a dispute
 *                              is opened. Firestore goes read-only and then
 *                              unavailable. PITR restores are a billed
 *                              operation, so the recovery is suspended too.
 *   3. AN ACCOUNT ACTION       against loacan25@gmail.com. Suspension,
 *                              compromise, a recovery loop, or the mundane
 *                              one: Sam loses the phone that holds the 2FA.
 *                              Everything owned by that identity is behind
 *                              the same door at the same instant.
 *
 * In all three, the mechanism dies with the data. That is the definition of
 * a backup that is not a backup.
 *
 * ─── WHAT THIS DOES ────────────────────────────────────────────────────────
 *
 * Nightly, at 03:15 America/Toronto:
 *
 *   A. VERIFIES the previous night's export by LISTING THE OBJECTS IT WROTE
 *      and reading their sizes — not by trusting that a call returned 200.
 *      A backup nobody has ever looked at is a rumour.
 *   B. STARTS tonight's export into a Cloud Storage bucket that lives in a
 *      DIFFERENT PROJECT, under a DIFFERENT billing account, with a SECOND
 *      owner identity (see OWNER ACTIONS — that last part is the whole point
 *      and it is the part that is easiest to skip).
 *   C. Polls the new export briefly, so on a database this small the same run
 *      usually verifies its own work rather than waiting a night.
 *   D. Writes a RECEIPT — into Firestore and, more importantly, into the
 *      backup bucket itself, so the receipt travels with the data and a
 *      restorer can see what was checked.
 *   E. Is LOUD when any of that fails: SMS to Sam's own cell over the same
 *      NOTIFY_PHONES rail every other owner alert uses, plus a structured
 *      logger.error a Cloud Monitoring policy can latch onto.
 *
 * A SILENT BACKUP FAILURE IS WORSE THAN NO BACKUP. No backup is a known risk
 * that gets budgeted for. A broken backup is a known risk that has been
 * mentally crossed off. Every failure path below ends in a text message.
 *
 * ─── WHAT IS COVERED, PRECISELY ────────────────────────────────────────────
 *
 * COVERED — everything in the Firestore database:
 *   · cwc/data      the fat doc: clients, jobs, invoices, formspreeLeads,
 *                   payments, commercialJobs, recurringSeries,
 *                   contractorBatches, campaigns, crewRoster, cleanerExtras,
 *                   payoutRecords, templates, settings
 *   · cwc/quotes    the quote book (its own doc, written by v2 and legacy)
 *   · threads/*     the SMS log, and its messages subcollection
 *   · publicShares  the share tokens customer accept links resolve through
 *   · emails, consentEvents, leadSubmissions, leadQuarantine,
 *     acceptQuarantine, and every other collection — the export takes the
 *     WHOLE database. collectionIds is deliberately left empty so that a
 *     collection added next year is covered without anyone remembering to
 *     edit this file. That is the same failure mode functions/wipe-guard.js
 *     exists to prevent, applied here.
 *
 * NOT COVERED — and this is not a small footnote:
 *
 *   · CLOUD STORAGE OBJECTS. Every job photo. A Firestore export does not
 *     touch the bucket, and nothing in this file does either. Photos are
 *     damage-dispute evidence (see the header of storage.rules: "a photo that
 *     can be silently overwritten is not evidence"), they are the only record
 *     of pre-existing condition on a customer's property, and PhotoStrip
 *     offers deleteObject() to any non-readonly strip — i.e. to crew. There
 *     is no versioning and no tombstone today (gate 2.7). Firestore holds the
 *     download URLs; after a photo object is deleted those URLs 404 forever.
 *     THE FIX IS TWO CONSOLE SETTINGS AND A TRANSFER JOB — see OWNER ACTIONS
 *     items 6 and 7. It is minutes of clicking and cents a month.
 *   · FIREBASE AUTH USERS. Accounts and password hashes are not in Firestore.
 *     `firebase auth:export users.json` is the only copy, and it is manual.
 *     Low stakes today (six humans, one shared password — gate 3.3) and it
 *     becomes real the moment tenant #1 has staff.
 *   · SECRETS. TWILIO_*, STRIPE_*, CWC_APP_SECRET, ANTHROPIC_API_KEY live in
 *     Secret Manager, are not exported, and are not recoverable from a
 *     Firestore backup. They are re-issuable from the vendors' own consoles,
 *     which is why they are a nuisance rather than an extinction event.
 *   · CLOUD FUNCTIONS SOURCE + firestore.rules + storage.rules. Those live in
 *     git, which is the off-Google copy of the CODE. Confirm the git remote
 *     is not itself owned solely by the same Google identity.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE RUNBOOK — HOW TO ACTUALLY RESTORE, ON THE WORST DAY OF YOUR YEAR
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Read all of STEP 0 before typing anything. You are calm, this is written
 * down, and the data is already safe on disk somewhere else. Nothing here is
 * urgent in the next ten minutes; a wrong import IS urgent forever.
 *
 * ── STEP 0. THE ONE RULE ───────────────────────────────────────────────────
 *
 *   DO NOT IMPORT INTO THE LIVE DATABASE. Not as a first move, not as a
 *   second move.
 *
 *   `gcloud firestore import` writes documents WHOLESALE. Importing cwc/data
 *   REPLACES the live cwc/data. If the live doc has anything the backup does
 *   not — one job booked this morning, one payment recorded an hour ago —
 *   that work is destroyed by the restore. The wipe guard cannot save you:
 *   functions/wipe-guard.js runs inside the app's own write paths, and an
 *   Admin-API import goes nowhere near it.
 *
 *   So: restore into a SCRATCH database, read it, then move rows across on
 *   purpose. That is steps 3 through 6.
 *
 * ── STEP 1. GET YOUR HANDS ON THE FILES ────────────────────────────────────
 *
 *   Sign in to the BACKUP project (not the app project) with the SECOND
 *   identity. Then:
 *
 *     gcloud auth login
 *     gcloud config set project <BACKUP_PROJECT_ID>
 *     gsutil ls gs://<BACKUP_BUCKET>/firestore/
 *
 *   You will see one folder per night, named by UTC timestamp, newest last:
 *
 *     gs://<BACKUP_BUCKET>/firestore/2026-08-03T0315Z/
 *
 *   Pick the newest folder from BEFORE the damage. If you do not know when
 *   the damage happened, pick the newest one and check its receipt:
 *
 *     gsutil cat gs://<BACKUP_BUCKET>/firestore/_receipts/2026-08-03T0315Z.json
 *
 *   The receipt carries the row counts this function measured at the time.
 *   A night where `clients` dropped from 181 to 4 is the night of the damage;
 *   go back one more folder. (If the receipt is missing, the folder is still
 *   usable — the receipt is a convenience, not part of the export format.)
 *
 * ── STEP 2. COPY IT SOMEWHERE THAT IS NOT GOOGLE ───────────────────────────
 *
 *   Before restoring anything, pull a copy onto a laptop. Sixty seconds, and
 *   it means the rest of this runbook cannot make things worse:
 *
 *     gsutil -m cp -r gs://<BACKUP_BUCKET>/firestore/2026-08-03T0315Z ./
 *
 * ── STEP 3. MAKE A SCRATCH DATABASE ────────────────────────────────────────
 *
 *   Firestore now supports several named databases inside one project, so the
 *   scratch space does not need a new project. Match the LOCATION of the
 *   database you are restoring (print it with the command in step 4):
 *
 *     gcloud config set project cwc-pro-34d0f
 *     gcloud firestore databases create \
 *       --database=restore-2026-08-03 \
 *       --location=nam5 \
 *       --type=firestore-native
 *
 *   If the app project is the thing that is gone — case 1 or 3 at the top of
 *   this file — create a brand new project instead and make the scratch
 *   database there. The export files do not care which project reads them.
 *
 * ── STEP 4. IMPORT INTO THE SCRATCH DATABASE ───────────────────────────────
 *
 *     gcloud firestore databases list --format="table(name,locationId)"
 *
 *     gcloud firestore import \
 *       gs://<BACKUP_BUCKET>/firestore/2026-08-03T0315Z \
 *       --database=restore-2026-08-03
 *
 *   The import is a long-running operation. Watch it:
 *
 *     gcloud firestore operations list --database=restore-2026-08-03
 *
 *   PERMISSIONS you need for this step, on the project doing the importing:
 *     roles/datastore.importExportAdmin
 *   and on the bucket:
 *     roles/storage.objectViewer   (roles/storage.admin also works)
 *   The import runs as the Firestore service agent
 *   service-<PROJECT_NUMBER>@gcp-sa-firestore.iam.gserviceaccount.com —
 *   if the import fails with a permission error, that is the principal that
 *   needs objectViewer on the bucket, not you.
 *
 * ── STEP 5. LOOK AT IT BEFORE YOU TRUST IT ─────────────────────────────────
 *
 *   From the repo root, with credentials for that project:
 *
 *     node -e "
 *       const admin = require('firebase-admin');
 *       admin.initializeApp({projectId: 'cwc-pro-34d0f'});
 *       const {getFirestore} = require('firebase-admin/firestore');
 *       const db = getFirestore(admin.app(), 'restore-2026-08-03');
 *       db.doc('cwc/data').get().then(s => {
 *         const d = s.data() || {};
 *         for (const k of Object.keys(d)) {
 *           if (Array.isArray(d[k])) console.log(k, d[k].length);
 *         }
 *       });
 *     "
 *
 *   THE LEAD ALIAS. Leads are stored on disk as `formspreeLeads` and read into
 *   the app as `leads`. If the restored doc shows `formspreeLeads: 27` and no
 *   `leads` key, that is CORRECT and healthy. See v2/src/lib/backup.js and
 *   functions/wipe-guard.js FIELD_ALIASES — writing them back under the other
 *   name is a restore that looks fine and shows an empty leads page forever.
 *
 * ── STEP 6. MOVE ROWS ACROSS DELIBERATELY ──────────────────────────────────
 *
 *   Now, and only now, decide what to put back. Three shapes, in order of how
 *   often they are the right one:
 *
 *   (a) MERGE — the common case. Some rows were lost, the rest of the day is
 *       fine. Read the array out of the scratch database, read the live array,
 *       union them BY ROW ID (`rowIdOf` in functions/wipe-guard.js is the
 *       exact id resolution the app uses), and write the union back. The
 *       union is never shorter than what is live, so the wipe guard passes it
 *       and you have not thrown away this morning's work.
 *
 *   (b) FIELD REPLACE — one array is provably garbage and the backup's copy
 *       is provably right. Write that ONE field. Never the whole document.
 *
 *   (c) FULL REPLACE — only when the live database is empty or destroyed, and
 *       only after someone has said out loud "we are accepting the loss of
 *       everything since <timestamp of the export>". Import straight into the
 *       live database, and only in this case.
 *
 * ── STEP 7. CLEAN UP ───────────────────────────────────────────────────────
 *
 *     gcloud firestore databases delete --database=restore-2026-08-03
 *
 *   Leave it up for a week first. It costs almost nothing and you will want it
 *   when you find the second thing that was missing.
 *
 * ── STEP 8. WHAT THIS RUNBOOK CANNOT GIVE YOU BACK ─────────────────────────
 *
 *   Photos. See NOT COVERED above. If a photo is what you needed, this
 *   runbook ends here and the answer is OWNER ACTIONS items 6 and 7, which
 *   should have been done before you needed them.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * OWNER ACTIONS — WHAT SAM HAS TO CLICK. NOTHING BELOW IS DONE BY THIS CODE.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * This file creates NO cloud resource. It cannot: creating the bucket in a
 * second project under a second identity is precisely the step that has to be
 * done by a human with two logins, and a script that could do it from inside
 * the app project would defeat its own purpose.
 *
 * 1. FIND THE DATABASE LOCATION FIRST. The export bucket should sit in the
 *    same location as the database. Print it:
 *
 *      gcloud firestore databases list --project=cwc-pro-34d0f \
 *        --format="table(name,locationId,type)"
 *
 *    A `nam5` database pairs with a bucket in the `US` multi-region. A
 *    `northamerica-northeast1` database pairs with a bucket in
 *    `northamerica-northeast1`. Matching keeps the export free of cross-region
 *    egress and avoids location pairs Google refuses outright.
 *
 * 2. MAKE THE SECOND PROJECT — AND THIS IS THE STEP THAT MATTERS MOST.
 *
 *    A separate PROJECT under the SAME Google account
 *    DOES NOT SURVIVE FAILURE MODE 3.
 *
 *    If loacan25@gmail.com is suspended, every project that account owns is
 *    behind the same door at the same instant. So:
 *
 *      · New project, e.g. `cwc-offsite-backup`.
 *      · Its OWN billing account, with a DIFFERENT card from the app project.
 *        That is what defeats failure mode 2.
 *      · A SECOND identity granted roles/owner on it — an account Sam
 *        controls that is not loacan25@gmail.com and ideally not a Gmail
 *        address at all (collingwoodwindows@gmail.com is better than nothing
 *        but shares a provider; a domain address on Google Workspace or an
 *        entirely different provider is better).
 *      · Turn OFF automatic deletion protections nowhere. Turn ON project
 *        deletion protection ("liens") if you want the belt and braces:
 *          gcloud alpha resource-manager liens create \
 *            --project=cwc-offsite-backup \
 *            --restrictions=resourcemanager.projects.delete \
 *            --reason="off-site backup of the live CRM"
 *
 *    If only one of these four bullets gets done, do the second identity.
 *
 * 3. MAKE THE BUCKET.
 *
 *    BY CLICKING, which is the path to use if gcloud is not already installed
 *    and working — every command in this file assumes a working `gcloud`, and
 *    installing one is not a thing to start doing on a bad day:
 *
 *      console.cloud.google.com/storage/browser
 *        · Top-left project picker -> the BACKUP project (cwc-offsite-backup),
 *          NOT the app project. Check this twice. A backup bucket created in
 *          the app project is not a backup, it is a second copy behind the
 *          same door, and it will pass every check this function makes.
 *        · [ CREATE ]
 *        · Name: cwc-offsite-backup-firestore
 *          (globally unique across all of Google — if it is taken, add a
 *          suffix and use the name you actually created everywhere below.)
 *        · "Choose where to store your data" -> Multi-region -> us
 *          Must PAIR with the database location from step 1: nam5 -> `us`.
 *        · Storage class: Standard.
 *        · "Prevent public access" -> leave the ENFORCE box TICKED.
 *        · Access control -> Uniform.
 *        · [ CREATE ]
 *
 *      Then the 90-day rule, still by clicking:
 *        · Open the bucket -> LIFECYCLE tab -> [ ADD A RULE ]
 *        · Action: "Delete object". [ CONTINUE ]
 *        · Condition: "Age" = 90 days. Tick "Object name matches prefix" and
 *          enter `firestore/`. [ CREATE ]
 *
 *    OR BY COMMAND, if gcloud already works:
 *
 *      gcloud storage buckets create gs://cwc-offsite-backup-firestore \
 *        --project=cwc-offsite-backup \
 *        --location=US \
 *        --uniform-bucket-level-access \
 *        --public-access-prevention
 *
 *    Then the 90-day lifecycle rule. Save this as lifecycle.json:
 *
 *      {"lifecycle": {"rule": [
 *        {"action": {"type": "Delete"},
 *         "condition": {"age": 90, "matchesPrefix": ["firestore/"]}}
 *      ]}}
 *
 *      gcloud storage buckets update gs://cwc-offsite-backup-firestore \
 *        --lifecycle-file=lifecycle.json
 *
 *    90 days is chosen against a specific threat: a wipe that nobody notices
 *    for a month. PITR's 7 days would already have rolled past it. Ninety
 *    nights of an export this size is a rounding error on the bill.
 *
 *    OPTIONAL, AND CHEAP: add a retention policy so the objects cannot be
 *    deleted early even by an owner. Note it locks you in — do not set it
 *    longer than the lifecycle age:
 *
 *      gcloud storage buckets update gs://cwc-offsite-backup-firestore \
 *        --retention-period=30d
 *
 * 4. GRANT THE APP PROJECT PERMISSION TO WRITE INTO THAT BUCKET.
 *
 *    Two principals need access, and this is the step people get wrong by
 *    granting only the first:
 *
 *    (a) The FUNCTION's runtime service account, which calls exportDocuments
 *        and lists the objects afterwards. For gen-2 functions that is
 *        normally the compute default SA:
 *
 *          <PROJECT_NUMBER>-compute@developer.gserviceaccount.com
 *
 *        Print the project number:
 *          gcloud projects describe cwc-pro-34d0f --format="value(projectNumber)"
 *
 *        Grant it on the BUCKET (not the project) — objectAdmin so it can
 *        write the receipts, and it needs to LIST, which objectViewer covers:
 *
 *          gcloud storage buckets add-iam-policy-binding \
 *            gs://cwc-offsite-backup-firestore \
 *            --member=serviceAccount:<NUMBER>-compute@developer.gserviceaccount.com \
 *            --role=roles/storage.objectAdmin
 *
 *        And in the APP project, it needs to be allowed to start an export:
 *
 *          gcloud projects add-iam-policy-binding cwc-pro-34d0f \
 *            --member=serviceAccount:<NUMBER>-compute@developer.gserviceaccount.com \
 *            --role=roles/datastore.importExportAdmin
 *
 *    (b) The FIRESTORE SERVICE AGENT, which is the principal that actually
 *        writes the export bytes. THIS IS THE ONE THAT GETS MISSED:
 *
 *          service-<PROJECT_NUMBER>@gcp-sa-firestore.iam.gserviceaccount.com
 *
 *          gcloud storage buckets add-iam-policy-binding \
 *            gs://cwc-offsite-backup-firestore \
 *            --member=serviceAccount:service-<NUMBER>@gcp-sa-firestore.iam.gserviceaccount.com \
 *            --role=roles/storage.admin
 *
 *        Without (b) the export starts happily, returns an operation name,
 *        and fails minutes later inside Google with a permission error. That
 *        is exactly the shape of failure this function's verify step exists
 *        to catch, and it will text you. But save yourself the text.
 *
 *    BY CLICKING, if gcloud is not available. Both grants are the same four
 *    clicks on the same screen, which is why doing only the first is so easy:
 *
 *      First, get the APP project's number — you need it to spell both
 *      principals, and it is a NUMBER, not the `cwc-pro-34d0f` id:
 *        console.cloud.google.com/welcome?project=cwc-pro-34d0f
 *        The "Project number" is on the project-info card. Write it down.
 *
 *      Then, in the BACKUP project:
 *        console.cloud.google.com/storage/browser
 *        · Click the bucket -> PERMISSIONS tab -> [ GRANT ACCESS ]
 *        · "New principals": <NUMBER>-compute@developer.gserviceaccount.com
 *          Role: "Storage Object Admin". [ SAVE ]
 *        · [ GRANT ACCESS ] again — this is grant (b), the one that gets
 *          missed because the screen looks finished after the first one.
 *          "New principals":
 *            service-<NUMBER>@gcp-sa-firestore.iam.gserviceaccount.com
 *          Role: "Storage Admin". [ SAVE ]
 *
 *      The principal box may warn that the account does not exist. For the
 *      Firestore service agent that warning is EXPECTED and can be ignored:
 *      Google creates that agent lazily, and the grant applies once it does.
 *
 *      Then, in the APP project (this one is a project grant, not a bucket
 *      grant, so it is a different screen):
 *        console.cloud.google.com/iam-admin/iam?project=cwc-pro-34d0f
 *        · [ GRANT ACCESS ]
 *        · "New principals": <NUMBER>-compute@developer.gserviceaccount.com
 *          Role: "Cloud Datastore Import Export Admin". [ SAVE ]
 *
 *      Note the console's role NAMES differ from the `roles/...` ids above —
 *      "Storage Object Admin" is roles/storage.objectAdmin, and "Cloud
 *      Datastore Import Export Admin" is roles/datastore.importExportAdmin.
 *      Search the role picker by the friendly name, not the id.
 *
 * 5. TELL THE FUNCTION WHERE THE BUCKET IS.
 *
 *    Add one line to `functions/.env` (gitignored, deployed with the code):
 *
 *      BACKUP_BUCKET=cwc-offsite-backup-firestore
 *
 *    Optional overrides, all with sane defaults:
 *      BACKUP_PREFIX=firestore        folder inside the bucket
 *      BACKUP_DATABASE=(default)      which Firestore database to export
 *      BACKUP_RETENTION_DAYS=90       used only for the retention SELF-CHECK
 *      BACKUP_DISABLED=1              stop the nightly run without redeploying
 *
 *    UNTIL BACKUP_BUCKET IS SET, THIS FUNCTION DOES NOTHING BUT COMPLAIN. It
 *    logs an error every night and texts once a week. That is deliberate: a
 *    scheduled backup that silently no-ops because a config line was missed
 *    is the false confidence this whole file is written against.
 *
 * 6. TURN ON OBJECT VERSIONING + SOFT DELETE ON THE PHOTO BUCKET. Minutes,
 *    and it is the single highest-value thing on this list that this code
 *    cannot do for you.
 *
 *      gcloud storage buckets update gs://cwc-pro-34d0f.appspot.com \
 *        --versioning
 *
 *      gcloud storage buckets update gs://cwc-pro-34d0f.appspot.com \
 *        --soft-delete-duration=30d
 *
 *    Then cap what versioning costs, so a noisy year cannot grow forever:
 *
 *      {"lifecycle": {"rule": [
 *        {"action": {"type": "Delete"},
 *         "condition": {"daysSinceNoncurrentTime": 60, "isLive": false}}
 *      ]}}
 *
 *    WHAT IT COSTS. Do the arithmetic rather than trusting a feeling. Photos
 *    are re-encoded to roughly 200 KB (v2/src/lib/photos.js targets
 *    TARGET_BYTES and hard-bounds well under 1 MB). At a thousand jobs a year
 *    and eight photos a job that is ~8,000 objects, ~1.6 GB. Standard storage
 *    runs on the order of $0.02-$0.03 per GB-month depending on region, so
 *    the live copy is somewhere around four cents a month. Versioning and
 *    soft delete bill retained bytes at the same rate, so the WORST case —
 *    every object deleted and retained — roughly doubles it. Call it under a
 *    dime a month, and the realistic figure is a fraction of that because
 *    only deleted and overwritten objects are retained at all. Check the
 *    current numbers at cloud.google.com/storage/pricing before quoting them
 *    to anyone; the shape of the answer is "cents", and the thing it buys is
 *    that a crew member tapping delete on the one photo that proves he did
 *    not break the window is recoverable for 30 days instead of never.
 *
 * 7. COPY THE PHOTOS OFF-PROJECT TOO. Versioning protects against a delete.
 *    It does not protect against failure modes 1, 2 or 3, because the
 *    versions live in the same bucket in the same project. The fix is a
 *    Storage Transfer Service job, GCS to GCS, source
 *    gs://cwc-pro-34d0f.appspot.com, destination a bucket in the backup
 *    project, daily, "delete from destination if not in source" OFF (that
 *    switch is what turns a mirror back into a wipe). The console wizard is a
 *    five-minute job. STS itself has no service fee; you pay ordinary
 *    operation charges and any cross-region egress, which at a couple of
 *    gigabytes is pennies. Verify on the pricing page before quoting it.
 *
 * 8. A DEADMAN. THIS IS THE HOLE THIS FILE CANNOT CLOSE BY ITSELF, AND IT IS
 *    NAMED HERE SO IT IS A DECISION RATHER THAN AN OVERSIGHT.
 *
 *    Every alarm below is raised BY THIS FUNCTION. If the function stops
 *    running at all — the schedule is deleted, the deploy drops it, the
 *    project's Cloud Scheduler quota lapses — nothing raises anything, and
 *    the silence reads exactly like success. The staleness check catches a
 *    skipped night only because the NEXT night's run notices; it cannot catch
 *    "there is no next run".
 *
 *    The out-of-band watcher has to live in Cloud Monitoring:
 *
 *      Alert policy A (the deadman) — metric
 *        cloudfunctions.googleapis.com/function/execution_count
 *        filtered to function_name = "scheduledBackup",
 *        condition: absence of data for 36 hours, notify Sam's phone/email.
 *
 *      Alert policy B (the loud failure) — log-based, matching
 *        jsonPayload.alert = "BACKUP_FAILED"
 *        in the function's logs. Every failure path below writes that exact
 *        field for this purpose.
 *
 *    Policy A is the one that matters. Until it exists, gate 2.2 is green for
 *    "a backup exists and checks itself" and still amber for "someone would
 *    find out if it stopped".
 *
 * 9. DECLARE `@google-cloud/firestore` IN functions/package.json. ONE LINE,
 *    and it closes a hole that silently disarms everything above.
 *
 *    buildLiveDeps() below requires `@google-cloud/firestore` for the
 *    `v1.FirestoreAdminClient` that starts the export. That package is NOT a
 *    dependency of this project. It resolves today only because firebase-admin
 *    brings it along — as an OPTIONAL dependency (confirmed against the
 *    installed firebase-admin 12.7.0: "optionalDependencies":
 *    {"@google-cloud/firestore": "^7.7.0"}).
 *
 *    npm does not fail a build when an optional dependency fails to install.
 *    Cloud Functions runs its own `npm install` in its own build container, so
 *    a transient registry error there produces a GREEN DEPLOY and a function
 *    that throws every night. The alarm does fire — the error is caught in
 *    step 3 of runBackup and texted — but this is a self-inflicted outage of
 *    the one system that exists for the day everything else is gone.
 *
 *    In functions/package.json, "dependencies", add:
 *
 *      "@google-cloud/firestore": "^7.11.6",
 *
 *    (7.11.6 is the version resolved on disk today. Pin the major; the code
 *    below is written against the v1 gapic surface.) That file is outside this
 *    module's ownership, which is why this is an owner action and not a diff.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * HOW THIS FILE IS DEPLOYED — THE LINE IS IN. READ THE GATE BEFORE DEPLOYING.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Firebase discovers triggers by enumerating the exports of the entry point
 * declared in functions/package.json ("main": "index.js"). As of 2026-08-03
 * this module IS reachable from there: functions/index.js carries
 *
 *     exports.scheduledBackup = require("./scheduled-backup.js").scheduledBackup;
 *
 * under a deploy-gate comment block near the bottom of the file, and the
 * "no scheduled functions remain" claim at the top of index.js was rewritten
 * in the same change rather than left to rot. The standing prohibition at
 * `fireScheduledSends — REMOVED 2026-05-27` was also amended to name this
 * function and say why a backup is not the thing that was banned.
 *
 * THAT LINE IS LOAD-BEARING AND MUST NOT BE "TIDIED AWAY". Firebase deploys
 * what the entry point exports and nothing else, so if that re-export is ever
 * deleted — by a merge, by a cleanup pass, by someone who reads this module as
 * dead code because nothing in the repo calls it — IT WILL NOT DEPLOY, the
 * nightly export stops, and the failure is SILENT. No alarm in this file can
 * fire, because the code that would raise it is no longer running. That is the
 * deadman described in OWNER ACTION 8, and it is the reason this paragraph is
 * here rather than a one-word comment.
 *
 * WHAT THAT MEANS IN PRACTICE: the next `firebase deploy --only functions`
 * CREATES A CLOUD SCHEDULER JOB at 03:15 America/Toronto. That is a new
 * recurring cloud resource. It texts nobody but Sam and it books nothing, but
 * it is not a no-op deploy and it needs his explicit yes.
 *
 * A re-exported onSchedule descriptor is discovered exactly like an inline
 * one; index.js already re-exports ai.js the same way. This module deliberately
 * does NOT call admin.initializeApp() — index.js already did, and a second
 * call throws. Every heavy client below is required lazily inside the handler,
 * which is the same cost reasoning index.js applies to ai.js: a nightly
 * function must not add cold-start weight to twilioInbound.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY THIS FILE IS SHAPED THE WAY IT IS (dependency injection everywhere)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Everything that decides anything is a pure function of its arguments, and
 * runBackup() takes its whole world as a `deps` object. That is not taste: it
 * is the only way the code that stands between this business and total data
 * loss can be executed by `node functions/scheduled-backup.test.cjs` without
 * a network, credentials, or a cloud resource. The same reasoning is written
 * out in v2/src/lib/backup.js — the client-side sibling that covers gate 2.1.
 *
 * ─── HOW THIS RELATES TO v2/src/lib/backup.js (gate 2.1) ───────────────────
 *
 * They are complements, not duplicates, and neither can replace the other:
 *
 *   backup.js (client)          this file (server)
 *   ────────────────────────    ──────────────────────────────────────────
 *   Sam taps a button           Runs at 03:15 whether anyone remembers
 *   Lands on Sam's own disk     Lands in a second Google project
 *   Survives Google entirely    Survives project/billing/account failure
 *   JSON, human-readable,       Firestore export format, machine-restorable
 *     hand-editable               with one gcloud command
 *   The fat doc + quotes only   THE WHOLE DATABASE, every collection
 *   Only as fresh as the last   Never more than 24h stale, and it says so
 *     time he thought of it       out loud when it is
 *
 * The honest summary: 2.1 is the copy you can hold; 2.2 is the copy you did
 * not have to remember. A business needs both, and the reason is that the
 * failure which takes out one is usually not the failure which takes out the
 * other. Neither file imports the other — this one is CommonJS on a server,
 * that one is an ESM leaf in a browser — but they agree on the one fact that
 * would silently break a restore, the leads alias, and both say so in prose
 * at the point where it matters.
 * ═══════════════════════════════════════════════════════════════════════════
 */

const {onSchedule} = require("firebase-functions/v2/scheduler");
const {defineSecret} = require("firebase-functions/params");
const logger = require("firebase-functions/logger");

// The SAME secrets index.js already declares. firebase-functions dedupes
// params by name, so declaring them twice in one codebase is safe (verified:
// declaredParams holds one entry for a name defined in two files) and it means
// the alarm rail needs NO new secret and NO new owner action.
const TWILIO_ACCOUNT_SID = defineSecret("TWILIO_ACCOUNT_SID");
const TWILIO_AUTH_TOKEN  = defineSecret("TWILIO_AUTH_TOKEN");
const TWILIO_FROM_NUMBER = defineSecret("TWILIO_FROM_NUMBER");
const NOTIFY_PHONES      = defineSecret("NOTIFY_PHONES");

// ───────────────────────────────────────────────────────────────────────────
// CONSTANTS — every one of them a decision, with the reason attached.
// ───────────────────────────────────────────────────────────────────────────

/** Firestore collection holding one receipt per run, plus the `_status` ledger. */
const RUNS_COLLECTION = "backupRuns";

/** The single ledger document id. Leading underscore keeps it out of the way. */
const STATUS_DOC_ID = "_status";

/** Nightly, 03:15. Late enough that the day's work is in, early enough that a
 *  failure text arrives before Sam's first job. Toronto because that is where
 *  the business is; gate 3.8 makes the operator's timezone configurable for
 *  the APP, and a deploy-time cron cannot read a Firestore setting, so this
 *  one stays a constant and moves per-tenant when tenancy does. */
const SCHEDULE_CRON = "15 3 * * *";
const SCHEDULE_TZ = "America/Toronto";

/** How long the same run will wait for its own export to finish before giving
 *  up and leaving it for tomorrow's run to verify. The fat doc is small; a
 *  full export of this database finishes in well under a minute. Six minutes
 *  is generous headroom that still leaves room inside a 540s function. */
const SELF_VERIFY_BUDGET_MS = 6 * 60 * 1000;
const POLL_INTERVAL_MS = 15 * 1000;

/** A verified export must contain at least this many objects and this many
 *  bytes. Even an almost-empty database writes metadata plus an output file,
 *  so anything under these floors is a broken export, not a small one. */
const MIN_OBJECTS = 3;
const MIN_BYTES = 2048;

/** THE WIPE DETECTOR. Tonight's export being much smaller than the last
 *  verified one means one of two things, and both are emergencies: the export
 *  broke, or the database lost rows. Same threshold philosophy as
 *  functions/wipe-guard.js — refuse and shout, never repair. 0.35 = a 35%
 *  drop. Real month-to-month drift on an append-mostly database is a few
 *  percent; 35% is not drift. */
const MAX_SHRINK = 0.35;

/** No verified export within this window is itself a failure, whatever the
 *  last run said. 40h rather than 24h so one skipped night on a transient
 *  Google error does not text at 3am; two nights does. */
const STALE_AFTER_MS = 40 * 60 * 60 * 1000;

/** Retention self-check. The lifecycle rule is a console setting this code
 *  cannot see, so instead of reading it we watch its EFFECT: once the archive
 *  is old enough to have a 90-day-old export in it, the oldest export should
 *  be roughly that old. Too young means the lifecycle rule is deleting early. */
const RETENTION_DAYS = 90;
const RETENTION_SLACK_DAYS = 7;

/** How often a CONTINUING failure re-texts. Twenty hours means once a night,
 *  never twice. State CHANGES always text immediately regardless. */
const ALARM_COOLDOWN_MS = 20 * 60 * 60 * 1000;

/** An unconfigured backup is the most serious state there is, and also the one
 *  most likely to be a setup task rather than an incident. Nightly nagging is
 *  how alarms get muted, so it texts weekly and logs an error every single
 *  run. */
const UNCONFIGURED_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

/** Hard cap on objects listed per call. 90 nights x ~10 objects is ~900; this
 *  is 20x headroom and stops a misconfigured prefix from paging forever. */
const LIST_CAP = 20000;

/** Alarm SMS ceiling. Two GSM-7 segments is 306 characters; 300 keeps a margin
 *  and matches the 320-char clamp notifyOwnerSMS already applies in index.js. */
const SMS_MAX = 300;

// ───────────────────────────────────────────────────────────────────────────
// SMS SAFETY — gate 4.2, applied to the one message that must never fail
// ───────────────────────────────────────────────────────────────────────────
//
// Gate 4.2: every operational template in this app is UCS-2 over an invisible
// em dash, and bills 2-3x. An alarm text is the worst possible place to pay
// that: UCS-2 drops the single-segment ceiling from 160 characters to 70, so
// a body written with a nice typographic dash silently becomes three segments
// and is three times more likely to be truncated or filtered by a carrier.
//
// So the alarm body is restricted to characters that are one septet in the
// GSM 03.38 BASIC table. Deliberately excluded even though GSM can encode
// them: [ \ ] ^ { | } ~ and the euro sign are EXTENSION characters costing two
// septets each, and the backtick is not in GSM 03.38 at all. The character
// class below is the basic-table ASCII run 0x20-0x5A, plus _ and a-z.
//
// v2/src/lib/sms-encoding.js is the client-side authority on the same tables
// (GSM7_BASIC / GSM7_EXTENDED). It is ESM and cannot be required from here;
// this is a deliberately NARROWER subset, so anything that passes here would
// pass there too. The test asserts every alarm body this file can produce.
const SMS_SAFE_RE = /^[\n\x20-\x5A_a-z]*$/;

/** Characters that show up in prose and code comments, mapped to their
 *  one-septet equivalents rather than dropped, so the message stays readable.
 *
 *  Written as \u escapes ON PURPOSE. A file whose whole job is character
 *  encoding must not itself depend on being read back as UTF-8 - this repo has
 *  a standing OneDrive sync-truncation hazard (see the project hazards note),
 *  and a mangled literal here would silently stop folding the em dash that
 *  gate 4.2 is about. An escape sequence is pure ASCII and cannot rot into
 *  something that still parses. */
const SMS_FOLD = [
  [/[\u2010-\u2015]/g, "-"],                  // hyphens, en dash, em dash, bar
  [/[\u2018\u2019\u201B]/g, "'"],             // curly single quotes
  [/[\u201C\u201D]/g, '"'],                   // curly double quotes
  [/\u2026/g, "..."],                         // ellipsis
  [/[\u00A0\u2000-\u200B\u202F\t]/g, " "],   // nbsp, thin spaces, ZWSP, tab
  [/[\u2192\u21D2]/g, "->"],                  // arrows
  [/[\u00B7\u2022]/g, "-"],                   // middot, bullet
  [/\u20AC/g, "EUR"],                         // euro is a 2-septet extension char
  [/[\[\]{}]/g, "("],                         // extension-table brackets
  [/[|~^\\`]/g, "-"],                        // remaining extension / unencodable
];

/**
 * Make a string billable as single-septet GSM-7, or die trying.
 * Folds the characters worth keeping, then strips anything left that is not
 * in the safe class. Never throws; a garbage input becomes a shorter message,
 * and a shorter alarm still arrives.
 */
function gsmSafe(text) {
  let s = String(text == null ? "" : text);
  for (const [re, to] of SMS_FOLD) s = s.replace(re, to);
  s = s.replace(/\r\n?/g, "\n");
  s = Array.from(s).filter((ch) => SMS_SAFE_RE.test(ch)).join("");
  return s.replace(/[ \t]+\n/g, "\n").trim().slice(0, SMS_MAX);
}

/** True when `text` costs one septet per character. Used by the test suite. */
function isSmsSafe(text) {
  return SMS_SAFE_RE.test(String(text == null ? "" : text));
}

/**
 * E.164 normalization for the notify list. Copied in behaviour from index.js
 * rather than imported, because importing index.js from here would re-run
 * admin.initializeApp() and every trigger definition in a 197k file.
 * North-American only, which is the whole notify list and always will be.
 */
function normalizePhone(raw) {
  const d = String(raw == null ? "" : raw).replace(/[^\d+]/g, "");
  if (!d) return "";
  if (d.startsWith("+")) return "+" + d.slice(1).replace(/\D/g, "");
  const digits = d.replace(/\D/g, "");
  if (digits.length === 10) return "+1" + digits;
  if (digits.length === 11 && digits.startsWith("1")) return "+" + digits;
  return "";
}

// ───────────────────────────────────────────────────────────────────────────
// CONFIG — a pure function of the environment, so the test can drive it
// ───────────────────────────────────────────────────────────────────────────

/** Strip a gs:// scheme, any trailing slash, and any path a human pasted in.
 *  Sam will paste `gs://bucket/firestore/` at some point and the function must
 *  not spend a night texting about it. */
function normalizeBucket(raw) {
  let s = String(raw == null ? "" : raw).trim();
  if (!s) return "";
  s = s.replace(/^gs:\/\//i, "");
  s = s.split("/")[0];
  return s.trim().toLowerCase();
}

/** Trim a folder prefix to `a/b` shape: no leading slash, no trailing slash. */
function normalizePrefix(raw, fallback) {
  const s = String(raw == null ? "" : raw).trim().replace(/^\/+|\/+$/g, "");
  return s || fallback;
}

function toPositiveInt(raw, fallback) {
  const n = Number.parseInt(String(raw == null ? "" : raw).trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Resolve everything this function needs to know from the environment.
 * `enabled:false` is a first-class, well-behaved state — it must never throw,
 * because a throw at module load would take the whole functions deploy with it.
 */
function resolveConfig(env) {
  const e = env || {};
  const bucket = normalizeBucket(e.BACKUP_BUCKET);
  const disabled = String(e.BACKUP_DISABLED || "").trim() !== "" &&
                   String(e.BACKUP_DISABLED).trim() !== "0" &&
                   String(e.BACKUP_DISABLED).trim().toLowerCase() !== "false";
  const projectId =
    String(e.GCLOUD_PROJECT || e.GCP_PROJECT || e.FIREBASE_PROJECT_ID || "").trim() ||
    "cwc-pro-34d0f";
  const prefix = normalizePrefix(e.BACKUP_PREFIX, "firestore");
  return {
    bucket,
    prefix,
    receiptsPrefix: prefix + "/_receipts",
    databaseId: String(e.BACKUP_DATABASE || "").trim() || "(default)",
    retentionDays: toPositiveInt(e.BACKUP_RETENTION_DAYS, RETENTION_DAYS),
    projectId,
    disabled,
    enabled: Boolean(bucket) && !disabled,
    // Why it is off, in words the SMS can carry verbatim.
    reason: disabled
      ? "BACKUP_DISABLED is set"
      : (bucket ? "" : "BACKUP_BUCKET is not set in functions/.env"),
  };
}

// ───────────────────────────────────────────────────────────────────────────
// RUN IDENTITY — the folder name, which is also the sort key
// ───────────────────────────────────────────────────────────────────────────

/**
 * `2026-08-03T0315Z`. UTC on purpose, and this is the one place in this
 * codebase where UTC is the right answer rather than the bug: gate 1.1 is
 * about a payout landing on the OPERATOR'S calendar day, which is a business
 * fact about a human. A backup folder name is an archive sort key read by
 * whoever is restoring, and it must be unambiguous across the DST boundary
 * that would otherwise give two folders the same name in November. It sorts
 * lexicographically, which is what makes "newest last" true in gsutil ls.
 */
function runIdFor(date) {
  const d = date instanceof Date ? date : new Date(date);
  const t = Number.isFinite(d.getTime()) ? d : new Date(0);
  const iso = t.toISOString();          // 2026-08-03T03:15:07.123Z
  //           |----------|  |-|
  //            0        12  14,15        -> 2026-08-03T03 + 15 + Z
  return iso.slice(0, 13) + iso.slice(14, 16) + "Z";
}

/** Full gs:// URI this run's export is written to. */
function exportUriFor(cfg, runId) {
  return "gs://" + cfg.bucket + "/" + cfg.prefix + "/" + runId;
}

/** Object-name prefix (no bucket, no scheme) used to LIST what was written. */
function objectPrefixFor(cfg, runId) {
  return cfg.prefix + "/" + runId + "/";
}

/** The Firestore Admin resource name for the database being exported. */
function databaseNameFor(cfg) {
  return "projects/" + cfg.projectId + "/databases/" + cfg.databaseId;
}

// ───────────────────────────────────────────────────────────────────────────
// LOOKING AT WHAT WAS ACTUALLY WRITTEN
// ───────────────────────────────────────────────────────────────────────────
//
// This is the part that makes it a backup rather than a rumour. A Firestore
// export that "succeeded" is an operation object with done:true. What it
// wrote is a set of objects with a specific SHAPE, and the shape is checkable:
//
//   <prefix>/<runId>/<runId>.overall_export_metadata          the manifest
//   <prefix>/<runId>/all_namespaces/kind_cwc/....export_metadata
//   <prefix>/<runId>/all_namespaces/kind_cwc/output-0         the data
//
// Checking for the manifest AND at least one output file AND a plausible byte
// total catches every failure that returns 200: a permission error that
// created the folder and nothing else, a cancelled operation, an export
// pointed at the wrong (empty) database, and a lifecycle rule that ate the
// objects overnight.

/** Bytes as reported by GCS, which hands back a string. Never NaN. */
function sizeOf(obj) {
  const n = Number(obj && obj.size != null ? obj.size : 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Reduce a listing to the handful of facts a verdict needs.
 * Pure: takes an array of {name, size, updated}, returns numbers and booleans.
 */
function summarizeObjects(objects) {
  const list = Array.isArray(objects) ? objects : [];
  let bytes = 0;
  let manifests = 0;
  let outputs = 0;
  let kindMetadata = 0;
  let largest = 0;
  const kinds = new Set();
  for (const o of list) {
    const name = String(o && o.name != null ? o.name : "");
    const size = sizeOf(o);
    bytes += size;
    if (size > largest) largest = size;
    if (/\.overall_export_metadata$/.test(name)) manifests++;
    else if (/\.export_metadata$/.test(name)) kindMetadata++;
    else if (/\/output-\d+$/.test(name)) outputs++;
    const m = /\/kind_([^/]+)\//.exec(name);
    if (m) kinds.add(m[1]);
  }
  return {
    count: list.length,
    bytes,
    largest,
    manifests,
    outputs,
    kindMetadata,
    kinds: Array.from(kinds).sort(),
    hasManifest: manifests > 0,
    hasOutput: outputs > 0,
  };
}

/**
 * THE VERDICT. Pure. Every reason is a sentence a human can read off a phone.
 *
 * severity:
 *   "ok"   the export is present, structurally complete and plausibly sized
 *   "warn" present and complete but something is off enough to look at
 *   "fail" there is no usable backup from this run
 */
function verifyExport(input) {
  const opts = input || {};
  const stats = summarizeObjects(opts.objects);
  const prevBytes = Number(opts.previousBytes) > 0 ? Number(opts.previousBytes) : 0;
  const reasons = [];
  let severity = "ok";

  const fail = (msg) => { reasons.push(msg); severity = "fail"; };
  const warn = (msg) => { reasons.push(msg); if (severity === "ok") severity = "warn"; };

  if (opts.operationError) {
    fail("export operation failed: " + String(opts.operationError).slice(0, 120));
  }
  if (stats.count === 0) {
    fail("no objects were written to the backup bucket");
  } else {
    if (!stats.hasManifest) fail("no overall_export_metadata manifest");
    if (!stats.hasOutput) fail("no output files, only metadata");
    if (stats.count < MIN_OBJECTS) {
      fail("only " + stats.count + " objects written, expected at least " + MIN_OBJECTS);
    }
    if (stats.bytes < MIN_BYTES) {
      fail("export is " + stats.bytes + " bytes, below the " + MIN_BYTES + " byte floor");
    }
  }

  // THE WIPE DETECTOR. Only meaningful once there is something to compare to.
  let shrink = 0;
  if (prevBytes > 0 && stats.bytes > 0) {
    shrink = (prevBytes - stats.bytes) / prevBytes;
    if (shrink >= MAX_SHRINK) {
      fail("export shrank " + Math.round(shrink * 100) + " percent vs the last " +
           "good one (" + stats.bytes + " vs " + prevBytes + " bytes) - " +
           "either the export broke or the database lost rows");
    } else if (shrink >= MAX_SHRINK / 2) {
      warn("export is " + Math.round(shrink * 100) + " percent smaller than the last good one");
    }
  }

  // A backup that contains no collections is a backup of nothing, even if the
  // byte floor passes on metadata alone.
  if (severity !== "fail" && stats.kinds.length === 0) {
    warn("no collection kinds found in the export layout");
  }

  return {
    ok: severity === "ok",
    severity,
    reasons,
    stats,
    shrink,
    previousBytes: prevBytes,
  };
}

// ───────────────────────────────────────────────────────────────────────────
// STALENESS + RETENTION — the two checks that look past tonight
// ───────────────────────────────────────────────────────────────────────────

/**
 * "When was the last export anyone actually verified?" Independent of whether
 * tonight went well: a run that succeeds after four silent failures should
 * still say so, and a run whose own verification is deferred should not report
 * health it has not measured.
 *
 * THE DAY-ONE CASE, and why it is not an alarm. On the very first night there
 * is nothing verified yet by definition. If the export this run just started
 * has not finished inside the invocation, "no export has ever been verified"
 * is TRUE and is still the wrong thing to text: it would send a FAILED on a
 * healthy install, followed by a RECOVERED the next night. Two texts on a
 * working system is how a person learns to ignore this channel, and an ignored
 * backup alarm is the false confidence this whole file is written against. So
 * a first export that is genuinely still in flight reports its situation into
 * the receipt and the log, and stays quiet on the phone. The NEXT run either
 * verifies it (silence, correctly) or finds it still unfinished, which step 2
 * of runBackup raises as a hard failure. Day one in progress is fine. Day two
 * in progress is not.
 */
function stalenessVerdict(input) {
  const opts = input || {};
  const now = Number(opts.now) || 0;
  const last = Number(opts.lastVerifiedAt) || 0;
  const pendingSince = Number(opts.pendingStartedAt) || 0;
  if (!last) {
    const inFlight = pendingSince > 0 && (now - pendingSince) < STALE_AFTER_MS;
    return {
      stale: true, severity: inFlight ? "ok" : "fail", ageMs: null, hours: null,
      reason: inFlight
        ? "first export is still running; nothing verified yet"
        : "no export has ever been verified",
    };
  }
  const ageMs = Math.max(0, now - last);
  const hours = Math.round(ageMs / 3600000);
  if (ageMs > STALE_AFTER_MS) {
    return {stale: true, severity: "fail", ageMs, hours,
      reason: "last verified backup is " + hours + "h old"};
  }
  return {stale: false, severity: "ok", ageMs, hours, reason: ""};
}

/**
 * Watch the EFFECT of the lifecycle rule rather than the rule itself, which
 * lives in a console this code cannot read.
 *
 * Two things go wrong with retention and they point in opposite directions:
 *   · the rule is too aggressive (or someone set 7 days), and the archive is
 *     shorter than the promise. That is a fail: the whole reason for 90 days
 *     is the wipe nobody notices for a month.
 *   · the rule is missing entirely, and the archive grows forever. That is a
 *     bill, not a data risk, so it is a warn.
 *
 * `firstRunId` is the oldest folder this function has ever recorded; until the
 * archive is itself older than the retention window there is nothing to judge,
 * and saying so is more honest than a green tick.
 */
function retentionVerdict(input) {
  const opts = input || {};
  const days = Number(opts.retentionDays) > 0 ? Number(opts.retentionDays) : RETENTION_DAYS;
  const now = Number(opts.now) || 0;
  const runIds = (Array.isArray(opts.runIds) ? opts.runIds : []).slice().sort();
  if (runIds.length === 0) {
    return {checked: false, severity: "ok", reason: "", oldestAgeDays: null, folders: 0};
  }
  const oldest = parseRunId(runIds[0]);
  if (!oldest) {
    return {checked: false, severity: "ok", reason: "", oldestAgeDays: null,
      folders: runIds.length};
  }
  const oldestAgeDays = Math.floor((now - oldest) / 86400000);
  const started = Number(opts.firstSeenAt) || oldest;
  const archiveAgeDays = Math.floor((now - started) / 86400000);

  // Not old enough to have anything to say yet.
  if (archiveAgeDays < days) {
    return {checked: false, severity: "ok", oldestAgeDays, folders: runIds.length,
      reason: ""};
  }
  if (oldestAgeDays < days - RETENTION_SLACK_DAYS) {
    return {checked: true, severity: "fail", oldestAgeDays, folders: runIds.length,
      reason: "oldest backup is only " + oldestAgeDays + "d old, retention promises " +
              days + "d - the lifecycle rule is deleting early"};
  }
  if (oldestAgeDays > days + RETENTION_SLACK_DAYS * 2) {
    return {checked: true, severity: "warn", oldestAgeDays, folders: runIds.length,
      reason: "oldest backup is " + oldestAgeDays + "d old, past the " + days +
              "d lifecycle rule - the rule may be missing and the bucket is growing"};
  }
  return {checked: true, severity: "ok", oldestAgeDays, folders: runIds.length, reason: ""};
}

/** Parse `2026-08-03T0315Z` back to epoch ms. Returns 0 for anything else. */
function parseRunId(runId) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})Z$/.exec(String(runId || ""));
  if (!m) return 0;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0, 0);
  return Number.isFinite(t) ? t : 0;
}

/** Pull the distinct run folders out of a flat object listing. */
function runIdsFromObjects(objects, cfg) {
  const root = cfg.prefix + "/";
  const out = new Set();
  for (const o of (Array.isArray(objects) ? objects : [])) {
    const name = String(o && o.name != null ? o.name : "");
    if (!name.startsWith(root)) continue;
    const seg = name.slice(root.length).split("/")[0];
    if (parseRunId(seg)) out.add(seg);
  }
  return Array.from(out).sort();
}

// ───────────────────────────────────────────────────────────────────────────
// THE ALARM DECISION — pure, so "will this text Sam?" is a unit test
// ───────────────────────────────────────────────────────────────────────────

const SEVERITY_RANK = {ok: 0, warn: 1, fail: 2, unconfigured: 3};

/** The worst of several severities. */
function worstSeverity(list) {
  let worst = "ok";
  for (const s of (list || [])) {
    if ((SEVERITY_RANK[s] || 0) > (SEVERITY_RANK[worst] || 0)) worst = s;
  }
  return worst;
}

/**
 * Should this run text Sam, and what should it say?
 *
 * The rules, in the order they are applied:
 *   1. Anything getting WORSE texts immediately. False confidence is the enemy.
 *   2. Recovery (bad -> ok) texts immediately, once. "It is fixed" is worth a
 *      segment; without it the last thing Sam heard is that his backup is
 *      broken, and he has no way to know otherwise.
 *   3. A CONTINUING bad state re-texts on a cooldown - once a night for a
 *      failure, once a week for a never-configured backup. Repeating an alarm
 *      more often than that is how an alarm gets muted, and a muted backup
 *      alarm is the exact false confidence this file exists against.
 *   4. Steady green never texts. Silence is the reward.
 */
function decideAlarm(input) {
  const opts = input || {};
  const now = Number(opts.now) || 0;
  const severity = opts.severity || "ok";
  const prev = opts.previousSeverity || "ok";
  const lastAlarmAt = Number(opts.lastAlarmAt) || 0;
  const consecutive = Number(opts.consecutiveFailures) || 0;
  const rank = SEVERITY_RANK[severity] || 0;
  const prevRank = SEVERITY_RANK[prev] || 0;
  const cooldown = severity === "unconfigured" ? UNCONFIGURED_COOLDOWN_MS : ALARM_COOLDOWN_MS;

  if (rank === 0) {
    if (prevRank > 0) {
      return {send: true, kind: "recovered", cooldownMs: cooldown,
        why: "backup recovered from " + prev};
    }
    return {send: false, kind: "steady-ok", cooldownMs: cooldown, why: "still green"};
  }
  if (rank > prevRank) {
    return {send: true, kind: "escalation", cooldownMs: cooldown,
      why: "severity rose from " + prev + " to " + severity};
  }
  // Same or improving-but-still-bad. Cooldown governs.
  const since = lastAlarmAt ? now - lastAlarmAt : Infinity;
  if (since >= cooldown) {
    return {send: true, kind: consecutive > 1 ? "reminder" : "first",
      cooldownMs: cooldown,
      why: "cooldown elapsed (" + Math.round(since / 3600000) + "h)"};
  }
  return {send: false, kind: "suppressed", cooldownMs: cooldown,
    why: "within cooldown, " + Math.round((cooldown - since) / 3600000) + "h to go"};
}

/** Human bytes for an SMS. No unicode, no thin spaces, no surprises. */
function humanBytes(n) {
  const b = Number(n);
  if (!Number.isFinite(b) || b <= 0) return "0B";
  if (b < 1024) return b + "B";
  if (b < 1024 * 1024) return (b / 1024).toFixed(1).replace(/\.0$/, "") + "KB";
  if (b < 1024 * 1024 * 1024) return (b / 1048576).toFixed(1).replace(/\.0$/, "") + "MB";
  return (b / 1073741824).toFixed(2) + "GB";
}

/**
 * THE MESSAGE. Plain text, no URL, no emoji, no branded prefix - the same
 * three rules index.js's owner rail already follows, because carrier filters
 * kill all three and a filtered backup alarm is an unmonitored backup.
 *
 * Every path runs through gsmSafe(), so this cannot emit a UCS-2 body even if
 * a reason string arrives carrying an em dash from somewhere upstream.
 */
function formatAlarmSMS(input) {
  const opts = input || {};
  const severity = opts.severity || "fail";
  const kind = opts.kind || "first";
  const reasons = (Array.isArray(opts.reasons) ? opts.reasons : []).filter(Boolean);
  const consecutive = Number(opts.consecutiveFailures) || 0;
  const stats = opts.stats || null;

  if (kind === "recovered") {
    const size = stats && stats.bytes ? " " + humanBytes(stats.bytes) : "";
    return gsmSafe("CrewDocket backup OK again. Nightly off-site export" + size +
      " verified. Previous alarm cleared.");
  }
  if (severity === "unconfigured") {
    return gsmSafe("CrewDocket backup NOT RUNNING. " +
      (reasons[0] || "not configured") + ". Until this is set there is no copy " +
      "of the business outside the Google project. See functions/scheduled-backup.js.");
  }

  const head = severity === "warn"
    ? "CrewDocket backup WARNING."
    : "CrewDocket backup FAILED" +
      (consecutive > 1 ? " " + consecutive + " nights running." : ".");
  const body = reasons.slice(0, 2).join(". ");
  const tail = severity === "warn"
    ? " Backup exists, worth a look."
    : " There is no verified off-site copy tonight.";
  return gsmSafe(head + " " + body + "." + tail);
}

// ───────────────────────────────────────────────────────────────────────────
// THE LEDGER — what one run hands to the next
// ───────────────────────────────────────────────────────────────────────────

/** A ledger that has never been written. Every field the code reads exists. */
function emptyLedger() {
  return {
    pending: null,            // {runId, uri, operationName, startedAt}
    lastVerifiedAt: 0,        // ms, last run that produced a usable backup
    lastVerifiedRunId: "",
    lastVerifiedBytes: 0,     // the shrink baseline
    lastSeverity: "ok",
    lastAlarmAt: 0,
    consecutiveFailures: 0,
    firstSeenAt: 0,           // when this archive started, for the retention check
    runs: 0,
  };
}

/** Coerce whatever came back from Firestore into a complete ledger. */
function normalizeLedger(raw) {
  const base = emptyLedger();
  if (!raw || typeof raw !== "object") return base;
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const p = raw.pending;
  return {
    pending: (p && typeof p === "object" && p.runId) ? {
      runId: String(p.runId),
      uri: String(p.uri || ""),
      operationName: String(p.operationName || ""),
      startedAt: num(p.startedAt),
    } : null,
    lastVerifiedAt: num(raw.lastVerifiedAt),
    lastVerifiedRunId: String(raw.lastVerifiedRunId || ""),
    lastVerifiedBytes: num(raw.lastVerifiedBytes),
    lastSeverity: SEVERITY_RANK[raw.lastSeverity] != null ? raw.lastSeverity : "ok",
    lastAlarmAt: num(raw.lastAlarmAt),
    consecutiveFailures: num(raw.consecutiveFailures),
    firstSeenAt: num(raw.firstSeenAt),
    runs: num(raw.runs),
  };
}

// ───────────────────────────────────────────────────────────────────────────
// runBackup — THE ORCHESTRATOR. Every dependency injected, nothing global.
// ───────────────────────────────────────────────────────────────────────────
//
// deps:
//   now()                        -> ms
//   cfg                          -> resolveConfig(env) output
//   readLedger()                 -> Promise<raw ledger | null>
//   writeLedger(ledger)          -> Promise<void>
//   writeReceipt(runId, receipt) -> Promise<void>   (Firestore)
//   writeReceiptObject(name, s)  -> Promise<void>   (into the backup bucket)
//   startExport({name, uri})     -> Promise<{operationName}>
//   checkExport(operationName)   -> Promise<{done, error}>
//   listObjects(prefix)          -> Promise<[{name,size,updated}]>
//   notify(text)                 -> Promise<void>
//   log                          -> {info, warn, error}
//   sleep(ms)                    -> Promise<void>
//
// Returns a plain result object. The handler logs it; the test asserts on it.
// It NEVER throws: a scheduled function that throws gets retried or silently
// marked failed, and in either case the alarm is the thing that must survive.

async function runBackup(deps) {
  const d = deps || {};
  const log = d.log || {info() {}, warn() {}, error() {}};
  const now = typeof d.now === "function" ? d.now() : Date.now();
  const cfg = d.cfg || resolveConfig({});
  const sleep = d.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));

  const result = {
    at: now,
    runId: runIdFor(new Date(now)),
    configured: cfg.enabled,
    severity: "ok",
    reasons: [],
    verified: null,          // the freshest verdict this run produced
    verifiedPrevious: null,  // last night's, when this run cleared a pending
    started: null,
    staleness: null,
    retention: null,
    alarm: {send: false, kind: "none", text: ""},
    errors: [],
  };

  // ── 0. NOT CONFIGURED. Loud every run in the log, weekly on the phone. ──
  if (!cfg.enabled) {
    result.severity = "unconfigured";
    result.reasons.push(cfg.reason || "backup is not configured");
    let ledger = emptyLedger();
    try {
      ledger = normalizeLedger(await d.readLedger());
    } catch (e) {
      result.errors.push("readLedger: " + e.message);
    }
    await raiseAlarm(d, result, ledger, now, log);
    log.error("scheduledBackup: NOT CONFIGURED", {
      alert: "BACKUP_FAILED", severity: "unconfigured", reason: cfg.reason,
    });
    try {
      await d.writeLedger(applyLedger(ledger, result, now, null));
    } catch (e) {
      result.errors.push("writeLedger: " + e.message);
    }
    return result;
  }

  // ── 1. LOAD THE LEDGER ─────────────────────────────────────────────────
  let ledger = emptyLedger();
  try {
    ledger = normalizeLedger(await d.readLedger());
  } catch (e) {
    // A ledger we cannot read is not a reason to skip tonight's backup. It IS
    // a reason to say so, because it means the shrink baseline is gone.
    result.errors.push("readLedger: " + e.message);
    result.reasons.push("could not read the backup ledger");
    result.severity = worstSeverity([result.severity, "warn"]);
  }

  // ── 2. VERIFY THE PREVIOUS RUN, if one was left pending ────────────────
  //
  // `baselineBytes` is carried in EXPLICITLY rather than read off the ledger
  // inside verifyRun, because it is the shrink comparison and a shrink check
  // silently comparing against zero is a wipe detector that never fires. It is
  // not persisted on `pending` (normalizeLedger drops it on purpose) so that
  // the baseline can only ever come from the last VERIFIED run.
  if (ledger.pending && ledger.pending.runId) {
    const v = await verifyRun(d, cfg, Object.assign({}, ledger.pending, {
      baselineBytes: ledger.lastVerifiedBytes,
    }), now, log);
    result.verifiedPrevious = v;
    result.verified = v;
    if (v.deferred) {
      // Still running after a whole day is itself the alarm.
      result.reasons.push("previous export " + ledger.pending.runId +
        " is still not finished");
      result.severity = worstSeverity([result.severity, "fail"]);
    } else {
      result.severity = worstSeverity([result.severity, v.severity]);
      for (const r of v.reasons) result.reasons.push(r);
      if (v.severity !== "fail") {
        ledger.lastVerifiedAt = now;
        ledger.lastVerifiedRunId = ledger.pending.runId;
        ledger.lastVerifiedBytes = v.stats.bytes;
      }
      ledger.pending = null;
    }
  }

  // ── 3. START TONIGHT'S EXPORT ──────────────────────────────────────────
  const runId = result.runId;
  const uri = exportUriFor(cfg, runId);
  let operationName = "";
  try {
    const started = await d.startExport({
      name: databaseNameFor(cfg),
      outputUriPrefix: uri,
      // collectionIds: [] on purpose. See the header: an empty list means THE
      // WHOLE DATABASE, so a collection added next year is backed up without
      // anyone remembering to edit this file.
      collectionIds: [],
    });
    operationName = String((started && started.operationName) || "");
    result.started = {runId, uri, operationName};
    log.info("scheduledBackup: export started", {runId, uri, operationName});
  } catch (e) {
    result.errors.push("startExport: " + e.message);
    result.reasons.unshift("could not start the export: " + String(e.message).slice(0, 90));
    result.severity = "fail";
  }

  // ── 4. SELF-VERIFY. On a database this small the export finishes inside
  //      the same invocation, which means night one is green rather than
  //      night two. If it does not finish, leave it pending and let tomorrow
  //      do it - that path is tested too.
  let selfVerified = null;
  if (operationName) {
    const pending = {runId, uri, operationName, startedAt: now};
    selfVerified = await verifyRun(d, cfg, Object.assign({}, pending, {
      baselineBytes: ledger.lastVerifiedBytes,
    }), now, log, {
      budgetMs: SELF_VERIFY_BUDGET_MS, sleep, pollMs: POLL_INTERVAL_MS,
    });
    if (selfVerified.deferred) {
      ledger.pending = pending;
      log.info("scheduledBackup: export still running, deferred to tomorrow", {runId});
    } else {
      ledger.pending = null;
      result.verified = selfVerified;
      result.severity = worstSeverity([result.severity, selfVerified.severity]);
      for (const r of selfVerified.reasons) result.reasons.push(r);
      if (selfVerified.severity !== "fail") {
        ledger.lastVerifiedAt = now;
        ledger.lastVerifiedRunId = runId;
        ledger.lastVerifiedBytes = selfVerified.stats.bytes;
      }
    }
  }

  // ── 5. STALENESS. Independent of tonight. ──────────────────────────────
  const stale = stalenessVerdict({
    now,
    lastVerifiedAt: ledger.lastVerifiedAt,
    pendingStartedAt: ledger.pending ? ledger.pending.startedAt : 0,
  });
  result.staleness = stale;
  if (stale.stale) {
    result.reasons.push(stale.reason);
    result.severity = worstSeverity([result.severity, stale.severity]);
  }

  // ── 6. RETENTION. Is the archive as deep as it claims? ─────────────────
  try {
    const all = await d.listObjects(cfg.prefix + "/");
    const runIds = runIdsFromObjects(all, cfg);
    if (runIds.length && !ledger.firstSeenAt) {
      ledger.firstSeenAt = parseRunId(runIds[0]) || now;
    }
    const ret = retentionVerdict({
      now, runIds, retentionDays: cfg.retentionDays, firstSeenAt: ledger.firstSeenAt,
    });
    result.retention = ret;
    if (ret.severity !== "ok") {
      result.reasons.push(ret.reason);
      result.severity = worstSeverity([result.severity, ret.severity]);
    }
  } catch (e) {
    result.errors.push("listObjects(retention): " + e.message);
    result.reasons.push("could not list the backup archive");
    result.severity = worstSeverity([result.severity, "warn"]);
  }

  // ── 7. RECEIPTS. One in Firestore, one in the bucket beside the data. ──
  const receipt = {
    runId,
    at: now,
    atIso: new Date(now).toISOString(),
    uri,
    database: databaseNameFor(cfg),
    severity: result.severity,
    reasons: result.reasons.slice(0, 12),
    stats: result.verified && result.verified.stats ? result.verified.stats : null,
    retention: result.retention,
    staleness: result.staleness,
    // Written into the header of the runbook as the thing to read when
    // choosing which night to restore from.
    note: "Firestore export only. Cloud Storage objects (job photos), Firebase " +
          "Auth users and Secret Manager secrets are NOT in this archive.",
  };
  try {
    await d.writeReceipt(runId, receipt);
  } catch (e) {
    result.errors.push("writeReceipt: " + e.message);
  }
  if (d.writeReceiptObject) {
    try {
      await d.writeReceiptObject(
        cfg.receiptsPrefix + "/" + runId + ".json",
        JSON.stringify(receipt, null, 2),
      );
    } catch (e) {
      // Non-fatal by design: the receipt is a convenience for the restorer,
      // and failing the whole run over it would turn a good backup red.
      result.errors.push("writeReceiptObject: " + e.message);
    }
  }

  // ── 8. BE LOUD ─────────────────────────────────────────────────────────
  await raiseAlarm(d, result, ledger, now, log);

  // ── 9. SAVE THE LEDGER ─────────────────────────────────────────────────
  try {
    await d.writeLedger(applyLedger(ledger, result, now, null));
  } catch (e) {
    result.errors.push("writeLedger: " + e.message);
  }

  if (result.severity === "ok") {
    log.info("scheduledBackup: verified", {
      runId, bytes: result.verified ? result.verified.stats.bytes : 0,
    });
  } else {
    log.error("scheduledBackup: " + result.severity, {
      alert: "BACKUP_FAILED", severity: result.severity,
      runId, reasons: result.reasons, errors: result.errors,
    });
  }
  return result;
}

/**
 * Verify ONE export: wait for the operation (optionally), then LOOK AT THE
 * OBJECTS. `deferred:true` means "not finished yet, ask again tomorrow" and is
 * not a verdict.
 */
async function verifyRun(deps, cfg, pending, now, log, pollOpts) {
  const d = deps || {};
  const opts = pollOpts || {};
  const budget = Number(opts.budgetMs) || 0;
  const pollMs = Number(opts.pollMs) || POLL_INTERVAL_MS;
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));

  let done = false;
  let operationError = "";
  const deadline = now + budget;
  const clock = typeof d.now === "function" ? d.now : () => Date.now();

  // TWO independent stops on this loop, deliberately. The deadline is the one
  // that matters in production; the iteration cap is the one that matters when
  // the clock is a stub that does not advance, which is every unit test and
  // which would otherwise spin forever inside a 540s function.
  const maxPolls = Math.max(1, Math.ceil(budget / Math.max(1, pollMs)) + 1);

  if (pending.operationName && d.checkExport) {
    for (let i = 0; i < maxPolls; i++) {
      let st;
      try {
        st = await d.checkExport(pending.operationName);
      } catch (e) {
        // A check we cannot make is not a failed export. Fall through to the
        // object listing, which is the ground truth anyway - that is the whole
        // point of verifying by looking rather than by asking.
        log.warn("scheduledBackup: could not read export operation", {
          runId: pending.runId, err: e.message,
        });
        break;
      }
      done = Boolean(st && st.done);
      operationError = st && st.error ? String(st.error) : "";
      if (done || budget <= 0) break;
      if (clock() + pollMs > deadline) break;
      await sleep(pollMs);
    }
  } else {
    // No operation name recorded (an older ledger, or a start that half
    // failed). The listing still tells the truth.
    done = true;
  }

  if (!done && !operationError) {
    return {deferred: true, severity: "ok", reasons: [], stats: summarizeObjects([]),
      runId: pending.runId};
  }

  let objects = [];
  let listError = "";
  try {
    objects = await d.listObjects(objectPrefixFor(cfg, pending.runId));
  } catch (e) {
    listError = e.message;
  }

  if (listError) {
    return {
      deferred: false, severity: "fail", runId: pending.runId,
      reasons: ["could not list the backup bucket: " + String(listError).slice(0, 90)],
      stats: summarizeObjects([]), shrink: 0,
    };
  }

  const baseline = Number(pending.baselineBytes) > 0 ? Number(pending.baselineBytes) : 0;
  const v = verifyExport({objects, operationError, previousBytes: baseline});
  return Object.assign({deferred: false, runId: pending.runId}, v);
}

/**
 * Fold this run's outcome into the ledger that the next run will read.
 *
 * NOTE what is deliberately NOT set here: firstSeenAt. It is stamped in step 6
 * from the OLDEST folder actually present in the bucket, and only there. If it
 * were stamped on every run it would be set the first night the function ran
 * unconfigured, and the retention check — which asks "is the oldest export as
 * old as the archive claims to be" — would start counting from a day when the
 * archive did not exist and raise a false "the lifecycle rule is deleting
 * early" ninety days later.
 */
function applyLedger(ledger, result, now, override) {
  const next = Object.assign({}, ledger, override || {});
  next.runs = (Number(ledger.runs) || 0) + 1;
  next.lastSeverity = result.severity;
  next.consecutiveFailures = result.severity === "ok"
    ? 0
    : (Number(ledger.consecutiveFailures) || 0) + 1;
  if (result.alarm && result.alarm.send) next.lastAlarmAt = now;
  return next;
}

/** Decide, format, send. Records what it did on `result.alarm`. */
async function raiseAlarm(deps, result, ledger, now, log) {
  const d = deps || {};
  const consecutive = result.severity === "ok"
    ? 0
    : (Number(ledger.consecutiveFailures) || 0) + 1;
  const decision = decideAlarm({
    now,
    severity: result.severity,
    previousSeverity: ledger.lastSeverity,
    lastAlarmAt: ledger.lastAlarmAt,
    consecutiveFailures: consecutive,
  });
  result.alarm = {
    send: decision.send, kind: decision.kind, why: decision.why, text: "",
  };
  if (!decision.send) return;

  const text = formatAlarmSMS({
    severity: result.severity,
    kind: decision.kind,
    reasons: result.reasons,
    consecutiveFailures: consecutive,
    stats: result.verified ? result.verified.stats : null,
  });
  result.alarm.text = text;
  if (!d.notify) return;
  try {
    await d.notify(text);
  } catch (e) {
    // The alarm channel failing is itself worth a log line at error level, so
    // the log-based Monitoring policy still fires when the SMS does not.
    result.errors.push("notify: " + e.message);
    log.error("scheduledBackup: alarm SMS failed", {
      alert: "BACKUP_FAILED", err: e.message, preview: text.slice(0, 80),
    });
  }
}

// ───────────────────────────────────────────────────────────────────────────
// LIVE ADAPTERS — the only code below that touches a network
// ───────────────────────────────────────────────────────────────────────────
//
// Everything here is required LAZILY. index.js already pays for firebase-admin
// and twilio; the Firestore ADMIN (gapic) client is heavy and is only needed
// once a night, so requiring it at module load would put it on the cold-start
// path of every twilioInbound webhook. index.js applies the same reasoning to
// ai.js and says so at line ~3890.

function buildLiveDeps(cfg) {
  const admin = require("firebase-admin");
  const db = admin.firestore();
  const statusRef = db.collection(RUNS_COLLECTION).doc(STATUS_DOC_ID);

  // THE UNDECLARED DEPENDENCY, NAMED SO IT CANNOT BE A MYSTERY AT 3AM.
  //
  // `@google-cloud/firestore` is NOT in functions/package.json. It resolves
  // today only because firebase-admin pulls it in — and it pulls it in as an
  // OPTIONAL dependency ("optionalDependencies": {"@google-cloud/firestore":
  // "^7.7.0"}, verified against the installed firebase-admin 12.7.0). Two
  // consequences, both of which land on the one function that is supposed to
  // be the last line of defence:
  //
  //   · npm does not fail a build when an OPTIONAL dependency fails to
  //     install. Cloud Functions runs `npm install` in its own build
  //     container; a transient registry error, a `--no-optional` flag, or a
  //     platform mismatch removes this module and NOTHING reports it. The
  //     deploy goes green and the nightly export throws instead.
  //   · The version range belongs to firebase-admin, not to this repo. The
  //     `v1.FirestoreAdminClient` gapic surface used below can move under a
  //     major bump that this repo never asked for.
  //
  // THE FIX IS ONE LINE AND IT IS NOT AN AGENT'S TO MAKE — functions/package.json
  // is outside this wave's ownership. See OWNER ACTION 9 in the header.
  //
  // Until then, the failure is at least legible: the message below is written
  // to fit inside the 90-character slice that runBackup puts into the alarm
  // SMS, so the text Sam gets names the fix rather than a stack frame.
  let adminClient = null;
  const firestoreAdmin = () => {
    if (!adminClient) {
      let v1;
      try {
        ({v1} = require("@google-cloud/firestore"));
      } catch (e) {
        throw new Error(
          "@google-cloud/firestore missing - add it to functions/package.json deps");
      }
      if (!v1 || typeof v1.FirestoreAdminClient !== "function") {
        throw new Error(
          "@google-cloud/firestore has no v1.FirestoreAdminClient - version drift");
      }
      adminClient = new v1.FirestoreAdminClient();
    }
    return adminClient;
  };

  // The bucket lives in ANOTHER project. That is fine and is the whole point:
  // bucket names are globally unique, so the Storage client addresses it by
  // name and authorizes with THIS function's service account. The grant that
  // makes it work is OWNER ACTION 4(a).
  const bucket = () => admin.storage().bucket(cfg.bucket);

  return {
    cfg,
    now: () => Date.now(),
    log: logger,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),

    async readLedger() {
      const snap = await statusRef.get();
      return snap.exists ? snap.data() : null;
    },

    async writeLedger(ledger) {
      // set(..., {merge:true}) on a doc of scalars only. Nothing here is an
      // array or a business record, so functions/wipe-guard.js has no work to
      // do and is deliberately not invoked: this doc is telemetry about the
      // backup, not the backup.
      await statusRef.set(ledger, {merge: true});
    },

    async writeReceipt(runId, receipt) {
      await db.collection(RUNS_COLLECTION).doc(runId).set(receipt);
    },

    async writeReceiptObject(name, body) {
      await bucket().file(name).save(body, {
        contentType: "application/json",
        resumable: false,
      });
    },

    async startExport(req) {
      const [operation] = await firestoreAdmin().exportDocuments({
        name: req.name,
        outputUriPrefix: req.outputUriPrefix,
        collectionIds: req.collectionIds || [],
      });
      return {operationName: (operation && operation.name) || ""};
    },

    async checkExport(operationName) {
      const client = firestoreAdmin();
      const [op] = await client.operationsClient.getOperation({name: operationName});
      return {
        done: Boolean(op && op.done),
        error: op && op.error ? (op.error.message || JSON.stringify(op.error)) : "",
      };
    },

    async listObjects(prefix) {
      // PAGED BY HAND, ON PURPOSE. getFiles() with its default autoPaginate
      // keeps fetching until the prefix is exhausted, and `maxResults` only
      // sizes a PAGE — so the obvious one-liner has no cap at all. If
      // BACKUP_BUCKET is ever pointed at the photo bucket by mistake, that
      // one-liner would page through every object in it, once a night, and
      // bill for the privilege. Twenty-five pages of a thousand is ~30x the
      // real archive (90 nights x ~10 objects, plus one receipt each).
      const b = bucket();
      const out = [];
      let query = {prefix, autoPaginate: false, maxResults: 1000};
      for (let page = 0; page < 25 && query; page++) {
        const [files, next] = await b.getFiles(query);
        for (const f of (files || [])) {
          out.push({
            name: f.name,
            size: sizeOf(f.metadata || {}),
            updated: (f.metadata && f.metadata.updated) || "",
          });
          if (out.length >= LIST_CAP) return out;
        }
        query = next;
      }
      return out;
    },

    async notify(text) {
      const list = String(NOTIFY_PHONES.value() || "")
        .split(",")
        .map((s) => normalizePhone(s.trim()))
        .filter(Boolean);
      const sid = TWILIO_ACCOUNT_SID.value();
      const token = TWILIO_AUTH_TOKEN.value();
      const from = TWILIO_FROM_NUMBER.value();
      if (!list.length || !sid || !token || !from) {
        // The alarm channel itself being unconfigured is an error, not a warn:
        // it means every failure below this line is silent, which is the exact
        // state this file exists to prevent.
        logger.error("scheduledBackup: no alarm channel", {
          alert: "BACKUP_FAILED",
          reason: "NOTIFY_PHONES or TWILIO_* not configured",
          preview: String(text).slice(0, 100),
        });
        return;
      }
      const twilio = require("twilio")(sid, token);
      await Promise.all(list.map(async (to) => {
        try {
          const m = await twilio.messages.create({from, to, body: text.slice(0, SMS_MAX)});
          logger.info("scheduledBackup: alarm sent", {sid: m.sid});
        } catch (e) {
          logger.error("scheduledBackup: alarm send failed", {
            alert: "BACKUP_FAILED", err: e.message,
          });
        }
      }));
    },
  };
}

// ───────────────────────────────────────────────────────────────────────────
// THE TRIGGER
// ───────────────────────────────────────────────────────────────────────────
//
// retryCount 0 on purpose. A retry would start a SECOND Firestore export while
// the first may still be running; Firestore rejects concurrent exports on one
// database, so the retry would fail anyway and bill for the privilege. The
// recovery path for a transient failure is the next night plus the text
// message, which is a design decision rather than an omission - it is written
// here so the next person does not "fix" it.

const scheduledBackup = onSchedule(
  {
    schedule: SCHEDULE_CRON,
    timeZone: SCHEDULE_TZ,
    timeoutSeconds: 540,
    memory: "512MiB",
    retryCount: 0,
    maxInstances: 1,
    secrets: [TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER, NOTIFY_PHONES],
  },
  async () => {
    const cfg = resolveConfig(process.env);
    let deps;
    try {
      deps = buildLiveDeps(cfg);
    } catch (e) {
      // If we cannot even build the clients there is nothing to run, but the
      // silence would look exactly like success. Log the alert field so the
      // log-based Monitoring policy still fires.
      logger.error("scheduledBackup: could not initialise", {
        alert: "BACKUP_FAILED", err: e.message,
      });
      return;
    }
    const result = await runBackup(deps);
    logger.info("scheduledBackup: done", {
      runId: result.runId, severity: result.severity,
      alarm: result.alarm.kind, errors: result.errors.length,
    });
  },
);

module.exports = {
  // The deployable trigger. See "HOW THIS FILE IS DEPLOYED" in the header:
  // functions/index.js must re-export this or it never runs.
  scheduledBackup,

  // Orchestrator + adapters
  runBackup,
  verifyRun,
  buildLiveDeps,

  // Pure decision surface — this is what the test suite grades
  resolveConfig,
  normalizeBucket,
  normalizePrefix,
  runIdFor,
  parseRunId,
  exportUriFor,
  objectPrefixFor,
  databaseNameFor,
  runIdsFromObjects,
  summarizeObjects,
  verifyExport,
  stalenessVerdict,
  retentionVerdict,
  decideAlarm,
  worstSeverity,
  formatAlarmSMS,
  humanBytes,
  gsmSafe,
  isSmsSafe,
  normalizePhone,
  emptyLedger,
  normalizeLedger,
  applyLedger,

  // Constants the test pins so a silent retune cannot pass
  RUNS_COLLECTION,
  STATUS_DOC_ID,
  SCHEDULE_CRON,
  SCHEDULE_TZ,
  MIN_OBJECTS,
  MIN_BYTES,
  MAX_SHRINK,
  STALE_AFTER_MS,
  RETENTION_DAYS,
  RETENTION_SLACK_DAYS,
  ALARM_COOLDOWN_MS,
  UNCONFIGURED_COOLDOWN_MS,
  SMS_MAX,
  SELF_VERIFY_BUDGET_MS,
};
