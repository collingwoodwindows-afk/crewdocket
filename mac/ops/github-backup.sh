#!/bin/bash
# Cullen HQ: back up every project on this Mac to private GitHub repos.
# Never changes a project's files, branches or index: the snapshot is built in
# a throwaway index and pushed to branch backup/mac. Secrets, builds, media and
# files over 25 MB are left out (~/.config/hq-backup/exclude).
#   github-backup.sh            run it
#   github-backup.sh --dry-run  show what each project would upload
export GH_CONFIG_DIR="$HOME/.ghconfig" PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
OWNER=collingwoodwindows-afk
# always this account, whichever login is active in gh
GH_TOKEN=$(gh auth token -u "$OWNER" 2>/dev/null) || { echo "not signed in to GitHub as $OWNER"; exit 1; }; export GH_TOKEN
CONF="$HOME/.config/hq-backup"; MAX=$((25*1024*1024))
DRY=0; [ "$1" = "--dry-run" ] && DRY=1
log(){ echo "$(date '+%F %T') $*"; }
git_(){ git -c credential.helper= -c 'credential.helper=!gh auth git-credential' -c core.excludesFile="$CONF/exclude" "$@"; }
ensure_repo(){ gh repo view "$OWNER/$1" >/dev/null 2>&1 || gh repo create "$OWNER/$1" --private --description "Backup from Sam's Mac" >/dev/null; [ "$(gh repo view "$OWNER/$1" --json isPrivate -q .isPrivate)" = "true" ]; }
fails=0
# New projects join on their own: any folder in ~, Desktop, Documents or ToneLab
# that is a git repo or has a package.json, pyproject.toml, CLAUDE.md or AGENTS.md.
for d in "$HOME"/*/ "$HOME"/Desktop/*/ "$HOME"/Documents/*/ "$HOME"/ToneLab/*/; do
  d=${d%/}; rel=${d#$HOME/}; name=$(basename "$d")
  case "$name" in Library|Applications|Desktop|Documents|Downloads|Movies|Music|Pictures|Public|dist|build|node_modules|*JUCE*) continue;; esac
  grep -q "^$rel|" "$CONF/projects" && continue
  [ -d "$d/.git" ] || [ -f "$d/package.json" ] || [ -f "$d/pyproject.toml" ] || [ -f "$d/CLAUDE.md" ] || [ -f "$d/AGENTS.md" ] || continue
  if [ -d "$d/.git" ] && git -C "$d" remote get-url origin >/dev/null 2>&1; then continue; fi   # already has its own remote: add it to the list by hand
  slug=$(echo "$name" | tr 'A-Z ' 'a-z-' | tr -cd 'a-z0-9._-')
  echo "$rel|$slug|yes" >> "$CONF/projects"; log "new project found: $rel -> $slug"
done
while IFS='|' read -r dir repo own; do
  case "$dir" in ''|\#*) continue;; esac
  [ "$repo" = "-" ] && continue
  cd "$HOME/$dir" 2>/dev/null || { log "SKIP $dir (missing)"; continue; }
  [ -d .git ] || { [ $DRY = 1 ] && log "$dir: would git init" || git init -q -b main; }
  idx=$(mktemp); [ -f .git/index ] && cp .git/index "$idx" || rm -f "$idx"
  GIT_INDEX_FILE="$idx" git_ add -A . 2>/dev/null
  # drop anything over the size cap, and anything the exclude list names even if tracked
  GIT_INDEX_FILE="$idx" git ls-files -z | while IFS= read -r -d '' f; do
    if [ -f "$f" ] && [ "$(stat -f %z "$f")" -gt $MAX ]; then GIT_INDEX_FILE="$idx" git update-index --force-remove -- "$f"; fi
  done
  GIT_INDEX_FILE="$idx" git ls-files -z -ci --exclude-from="$CONF/exclude" | xargs -0 -I{} env GIT_INDEX_FILE="$idx" git update-index --force-remove -- {} 2>/dev/null
  # last line of defence: refuse to upload a project with a live key in it
  KEYS='sk-ant-[A-Za-z0-9_-]{20,}|sk-(proj-)?[A-Za-z0-9]{32,}|-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{30,}|sk_live_[A-Za-z0-9]{20,}|rk_live_[A-Za-z0-9]{20,}|"private_key": *"-----|xox[bp]-[A-Za-z0-9-]{20,}'
  leak=$(GIT_INDEX_FILE="$idx" git grep --cached -IoE "$KEYS" 2>/dev/null | grep -viE 'fake|not-?real|example|placeholder|your[-_]|x{8}' | cut -d: -f1 | sort -u | head -5 | tr '\n' ' ')
  if [ -n "$leak" ]; then log "HOLD $dir: possible key in $leak, not uploading"; fails=$((fails+1)); rm -f "$idx"; continue; fi
  if [ $DRY = 1 ]; then
    n=$(GIT_INDEX_FILE="$idx" git ls-files | wc -l | tr -d ' ')
    kb=$(GIT_INDEX_FILE="$idx" git ls-files -z | xargs -0 stat -f %z 2>/dev/null | awk '{s+=$1} END{printf "%.0f", s/1024}')
    log "$dir -> $repo: $n files, $((kb/1024)) MB"; rm -f "$idx"; continue
  fi
  ensure_repo "$repo" || { log "FAIL $dir: repo $repo is not private, not uploading"; fails=$((fails+1)); rm -f "$idx"; continue; }
  url="https://github.com/$OWNER/$repo.git"
  if [ "$own" = yes ] && ! git remote get-url origin >/dev/null 2>&1; then git remote add origin "$url"; fi
  tree=$(GIT_INDEX_FILE="$idx" git write-tree); rm -f "$idx"
  # a companion (-wip) repo gets the files only, not the public repo's history,
  # so GitHub's rule on workflow files in history can't block it
  parent=""; [ "$own" = yes ] && parent=$(git rev-parse -q --verify HEAD); prev=$(git rev-parse -q --verify refs/hq/backup)
  if [ "$own" != yes ]; then tmp2=$(mktemp); rm -f "$tmp2"; GIT_INDEX_FILE="$tmp2" git read-tree "$tree"; GIT_INDEX_FILE="$tmp2" git rm -rq --cached --ignore-unmatch .github/workflows; tree=$(GIT_INDEX_FILE="$tmp2" git write-tree); rm -f "$tmp2"; fi
  if [ -n "$prev" ] && [ "$(git rev-parse "$prev^{tree}")" = "$tree" ]; then log "$dir: no changes"; continue; fi
  commit=$(git commit-tree "$tree" ${parent:+-p "$parent"} ${prev:+-p "$prev"} -m "Backup from Sam's Mac $(date '+%F %H:%M')")
  if [ "$own" = yes ]; then git_ push -q "$url" --all 2>/dev/null; git_ push -q "$url" --tags 2>/dev/null; fi
  if git_ push -q -f "$url" "$commit:refs/heads/backup/mac"; then git update-ref refs/hq/backup "$commit"; log "$dir -> $repo: backed up"; else log "FAIL $dir: push"; fails=$((fails+1)); fi
done < "$CONF/projects"
# Cullen HQ also gets its own private repo.
"$HOME/crewdocket/mac/ops/hq-repo-sync.sh" >/dev/null 2>&1 && log "cullen-hq: synced" || log "FAIL cullen-hq sync"
log "finished, $fails failed"; exit $fails
