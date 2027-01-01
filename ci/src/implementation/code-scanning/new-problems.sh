#!/usr/bin/env bash
# Turns red for a problem that a pull request brings and `main` doesn't have, from the severities at which GitHub's
# own `CodeQL` check fails. It judges only the results that UPLOAD names, once GitHub says it has processed them.
# Anything it can't read or confirm is red too. `.github/workflows/code-scanning.yml` runs main's copy of this file.
set -e

stop() { echo "::error title=New problems not judged::$1 Rerun this job."; exit 1; }
[ -n "$UPLOAD" ] || stop "The scan named no upload."
for try in $(seq 1 60); do
  status=$(gh api "$SCANNING/sarifs/$UPLOAD" --jq .processing_status) || status=unreadable
  case "$status" in complete) break ;; failed) stop "GitHub could not process the results." ;; esac
  sleep 5
done
[ "$status" = complete ] || stop "GitHub did not confirm the results within five minutes."
ref=$(gh api "$SCANNING/analyses?sarif_id=$UPLOAD" | jq -r --arg category "$CATEGORY" 'map(select(.category == $category)) | if length == 1 then .[0].ref else "" end')
[[ "$ref" == "refs/pull/$NUMBER/"* ]] || stop "The results are not filed under this pull request and language."
open() { gh api --paginate "$SCANNING/alerts?tool_name=CodeQL&state=open&per_page=100&ref=$1"; }
open "$ref" > "$RUNNER_TEMP/here.json"
open refs/heads/main > "$RUNNER_TEMP/main.json"
# Last, so that a scan which replaced this one before or while its problems were read is noticed.
newest=$(gh api "$SCANNING/analyses?tool_name=CodeQL&ref=$ref&per_page=100" | jq -r --arg category "$CATEGORY" 'map(select(.category == $category))[0].sarif_id')
[ "$newest" = "$UPLOAD" ] || stop "A newer scan of this pull request has replaced this one."
jq -rn --arg category "$CATEGORY" --slurpfile here "$RUNNER_TEMP/here.json" --slurpfile main "$RUNNER_TEMP/main.json" '
  ($main | add | map(.number)) as $known
  | $here | add | .[]
  | select((.most_recent_instance.category // $category) == $category and (.number | IN($known[]) | not))
  | (.rule.security_severity_level // .rule.severity) as $severity
  | select($severity | IN("critical", "high", "error"))
  | "\($severity): \(.rule.id) in \(.most_recent_instance.location.path | gsub("[%[:cntrl:]]"; "?")):\(.most_recent_instance.location.start_line) \(.html_url)"
' > "$RUNNER_TEMP/new.txt"
if [ -s "$RUNNER_TEMP/new.txt" ]; then
  while read -r line; do echo "::error title=New CodeQL problem::$line"; done < "$RUNNER_TEMP/new.txt"
  echo "Fix each one. If one is wrong, dismiss it on its page with the reason, then rerun this job."
  exit 1
fi
echo "No new problem of severity high, critical or error."
