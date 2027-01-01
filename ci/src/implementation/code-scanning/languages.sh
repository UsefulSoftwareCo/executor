#!/usr/bin/env bash
# Which languages code scanning needs: TypeScript always, the others unless no changed file can affect their scan.
# Runs in the checked-out change, with the commit to compare with one behind it, and writes `languages` for the
# matrix. `.github/workflows/code-scanning.yml` runs main's copy of this file.
set -e

# The commit to compare with. A pull request into another branch has none and gets every scan, because
# pointing it at main later starts no new one.
base=""
if [ "$EVENT" = pull_request ] && [ "$BASE_REF" = main ]; then
  base=$(git rev-parse --verify --quiet "HEAD^1") || base=""
elif [ "$EVENT" = push ]; then
  if git fetch --quiet --depth=1 origin "$BEFORE"; then base=$BEFORE; fi
fi
# File types none of these scans reads, and the files among them that one does read after all.
unread=()
for type in ts tsx mts cts js jsx mjs cjs css md mdx html svg png jpg jpeg webp gif ico woff woff2 patch snap json sql txt; do
  unread+=(":(exclude,glob)**/*.$type")
done
read_after_all=(.github ':(icase,glob)**/*rust-project.json' ':(icase,glob)**/CMakeLists.txt' ':(glob)**/vendor/modules.txt')
# Green only when no file between two commits matters to the other scans. A comparison that fails isn't green.
unread_only() {
  git diff --quiet "$1" "$2" -- . "${unread[@]}" && git diff --quiet "$1" "$2" -- "${read_after_all[@]}"
}
# Green only when no earlier state of this pull request needed the other scans. A problem stays listed until its
# language is scanned there again, so once they were needed, every later state is scanned for them too. Each state
# follows what the one before it decided, and only a new pull request has none before it. So it doesn't matter when
# GitHub files a scan, or which pushes cancelled which. A state whose decision can't be read or was never made isn't
# green.
never_needed() {
  [ "$ACTION" != opened ] || return 0
  [ "$ACTION" = synchronize ] || return 1
  gh api "$COMMITS/$BEFORE/check-runs?per_page=100" > "$RUNNER_TEMP/before.json" || return 1
  jq -e '
    (.total_count == (.check_runs | length))
    and ([.check_runs[] | select(.name == "Languages to scan") | .conclusion] | length > 0 and all(. == "success"))
    and ([.check_runs[].name | select(startswith("Analyze"))] | length > 0 and all(. == "Analyze (javascript-typescript)"))
  ' "$RUNNER_TEMP/before.json" > /dev/null
}

languages='["javascript-typescript","actions","c-cpp","go","rust"]'
said="All languages are scanned: javascript-typescript, actions, c-cpp, go and rust."
if [ -n "$base" ] && unread_only "$base" HEAD; then
  if [ "$EVENT" != pull_request ] || never_needed; then
    languages='["javascript-typescript"]'
    said="javascript-typescript is scanned. actions, c-cpp, go and rust are not needed: every changed file is of a type their scans don't read."
  else
    said="All languages are scanned: this change needs only javascript-typescript, but an earlier state of this pull request needed the others, or that can't be read."
  fi
fi
echo "::notice title=Languages to scan::$said"
echo "$said" >> "$GITHUB_STEP_SUMMARY"
echo "languages=$languages" >> "$GITHUB_OUTPUT"
