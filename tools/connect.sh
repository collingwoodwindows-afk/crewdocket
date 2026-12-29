#!/usr/bin/env bash
# Run once by Sam in Google Cloud Shell (https://shell.cloud.google.com), signed in as the
# account that owns the crewdocket project. It lets ONE branch ("live") of ONE private
# repository deploy CrewDocket and copy its data. No key or password is made, so there is
# nothing to copy back and nothing that can leak.
# Undo it any time:  gcloud iam service-accounts delete crewdocket-deploy@crewdocket.iam.gserviceaccount.com
set -euo pipefail
P=crewdocket; REPO_ID=1501159135; BRANCH=refs/heads/live; SA=crewdocket-deploy
MAIL=$SA@$P.iam.gserviceaccount.com
N=$(gcloud projects describe $P --format='value(projectNumber)') || { echo "This Google account can't open the crewdocket project. Switch to the account that owns it, then run this again."; exit 1; }
echo "1 of 4  Turning on what's needed"
gcloud services enable iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com cloudresourcemanager.googleapis.com --project $P --quiet
echo "2 of 4  Making the deploy account"
gcloud iam service-accounts describe $MAIL --project $P >/dev/null 2>&1 || gcloud iam service-accounts create $SA --project $P --display-name "CrewDocket deploys from GitHub" --quiet
sleep 8
for R in firebase.admin cloudfunctions.admin run.admin iam.serviceAccountUser cloudbuild.builds.editor artifactregistry.admin \
  eventarc.admin cloudscheduler.admin pubsub.admin secretmanager.viewer datastore.importExportAdmin storage.admin serviceusage.serviceUsageConsumer; do
  gcloud projects add-iam-policy-binding $P --member "serviceAccount:$MAIL" --role "roles/$R" --condition=None --quiet >/dev/null && echo "        $R"
done
echo "3 of 4  Trusting that one branch, and nothing else"
gcloud iam workload-identity-pools describe github --location global --project $P >/dev/null 2>&1 || gcloud iam workload-identity-pools create github --location global --project $P --display-name GitHub --quiet
gcloud iam workload-identity-pools providers describe crewdocket --workload-identity-pool github --location global --project $P >/dev/null 2>&1 || \
gcloud iam workload-identity-pools providers create-oidc crewdocket --workload-identity-pool github --location global --project $P \
  --issuer-uri https://token.actions.githubusercontent.com \
  --attribute-mapping "google.subject=assertion.sub,attribute.repository_id=assertion.repository_id" \
  --attribute-condition "assertion.repository_id == '$REPO_ID' && assertion.ref == '$BRANCH'" --quiet
echo "4 of 4  Joining them"
gcloud iam service-accounts add-iam-policy-binding $MAIL --project $P --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/projects/$N/locations/global/workloadIdentityPools/github/attribute.repository_id/$REPO_ID" --quiet >/dev/null
echo; echo "Done. Tell Claude: connected."
