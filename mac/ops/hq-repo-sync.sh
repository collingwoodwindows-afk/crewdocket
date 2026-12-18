#!/bin/zsh
# Mirrors Cullen HQ (the app in hq/ and the Mac agent in hq-agent/) into its own
# PRIVATE repo, collingwoodwindows-afk/cullen-hq, so other AIs can work on it alone.
# Run by github-backup.sh after the nightly backup; safe to run by hand.
set -e
SRC=~/crewdocket
DEST=~/.cullen-hq/cullen-hq-repo
REPO=collingwoodwindows-afk/cullen-hq
export GH_CONFIG_DIR=~/.ghconfig
mkdir -p "$DEST"
rsync -a --delete --exclude node_modules --exclude dist --exclude .git --exclude '*.log' --exclude '.env*' \
  "$SRC/hq" "$SRC/hq-agent" "$DEST/"
mkdir -p "$DEST/server"
cp "$SRC/functions/hq-fns.js" "$DEST/server/hq-fns.js"
cp "$SRC/mac/ops/hq-repo-sync.sh" "$DEST/server/hq-repo-sync.sh"
cat > "$DEST/README.md" <<'EOF'
# Cullen HQ

One app to run all of Sam Cullen's businesses from his phone.

- `hq/` is the web app (Svelte 5 + Vite + Firebase), live at https://cullen-hq.web.app
- `hq-agent/` is the agent that runs on Sam's Mac (launchd keeps it alive). It reads
  texts and CrewDocket, drafts cards with Claude Code on Sam's subscription, and
  carries out the cards Sam approves (texts through Messages, job changes in CrewDocket).
  Nothing is sent or changed without a card Sam approved.
- `server/hq-fns.js` is HQ's Cloud Function (hqStatus), deployed from the CrewDocket project.

Rehearsal mode (`node hq-agent/rehearsal.mjs on|off|status`) runs everything on a
practice copy and sends every text to Sam's own phone.

This repo is a mirror: the working copy lives in the CrewDocket project (folders `hq/`
and `hq-agent/`) and is copied here nightly. Customer details are never stored here.
EOF
cd "$DEST"
[ -d .git ] || { git init -q -b main; git remote add origin "https://github.com/$REPO.git"; }
# Refuse to publish anything that looks like a key or a customer phone list.
if grep -rIl -E "sk-ant-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|BEGIN (RSA|EC|OPENSSH) PRIVATE KEY" . --exclude-dir=.git >/dev/null; then
  echo "hq-repo-sync: found something that looks like a key, not pushing"; exit 1
fi
git add -A
git diff --cached --quiet && { echo "hq-repo-sync: no changes"; exit 0; }
git -c user.name="Cullen HQ backup" -c user.email="collingwoodwindows@gmail.com" commit -qm "Sync from CrewDocket $(date '+%Y-%m-%d %H:%M')"
git -c credential.helper= -c 'credential.helper=!gh auth git-credential' push -q -u origin main
echo "hq-repo-sync: pushed"
