#!/usr/bin/env bash
# The dependency PR's note (dependencies.yml), the part of its description a reader sees.
# Usage: dependency-note.sh compose <reviewing|incomplete|review> <checks dir> [<review dir>] | put [<pr>]
#        dependency-note.sh number <numbers.txt> < text
set -euo pipefail
# Renovate's fingerprint of the description stops at this line, so Renovate leaves what follows alone
marker='<!-- Reviewable:start -->'

moved() {
  echo "### What moved"
  echo
  cat "$1/moved.md"
}

checks() {
  local dir=$1 missing=$2
  check() { cat "$dir/$1" 2>/dev/null || echo "${missing%% *} **$2**: ${missing#* }"; }
  echo "### Checks"
  echo
  check typecheck.md Typecheck
  echo
  check canary.md "A real run"
  echo
  check wrapper.md "The wrapper"
  if [[ -s $dir/diff.md ]]; then
    echo
    cat "$dir/diff.md"
  fi
}

review() {
  local dir=$1 review=$2 line
  # An agent's last line may lack its newline
  while IFS= read -r line || [[ -n $line ]]; do
    case $line in
      "<!-- what moved -->") moved "$dir" ;;
      "<!-- checks -->") checks "$dir" "❌ no result" ;;
      *) echo "$line" ;;
    esac
  done <"$review/note.md" | number "$review/numbers.txt"
}

# F1 names a follow-up until it is filed; numbers.txt maps it to its issue, "F1 52" per line
number() {
  perl -pe 'BEGIN { my $file = shift; if (open(my $f, "<", $file)) { %n = map { split } <$f> } }
    s/(?:(?<=%23)|\b)(F\d+)\b/exists $n{$1} ? $n{$1} : $1/ge' "$1"
}

compose() {
  local mode=$1 dir=$2 missing badge card
  if [[ $mode == review ]]; then
    review "$dir" "$3"
    return
  fi
  if [[ $mode == reviewing ]]; then
    missing="⏳ running"
    badge='![Reviewing](https://img.shields.io/badge/Reviewing-0969da?style=for-the-badge)'
    card="The review is still running. What moved is final; the checks fill in as they finish."
  else
    missing="❌ no result"
    badge='![Review incomplete](https://img.shields.io/badge/Review-incomplete-8c959f?style=for-the-badge&labelColor=57606a)'
    card="The review did not finish. What moved and the checks are final."
  fi
  echo "$badge"
  echo
  echo "> [!NOTE]"
  echo "> $card"
  if [[ -s $dir/install.txt ]]; then
    echo ">"
    echo "> \`npm ci\` failed, and the checks and the review need it:"
    echo ">"
    echo '> ```text'
    sed 's/^/> /' <<<"$(<"$dir/install.txt")"
    echo '> ```'
  fi
  echo
  moved "$dir"
  echo
  checks "$dir" "$missing"
}

put() {
  local note pr body
  note=$(cat)
  if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then echo "$note" >"$GITHUB_STEP_SUMMARY"; fi
  pr=${1:-$(gh pr list --head "$GITHUB_REF_NAME" --state open --json number --jq '.[0].number // empty')}
  [[ -n $pr ]] || return 0
  # A description edited on github.com has CRLF line ends
  body=$(gh pr view "$pr" --json body --jq .body | awk -v marker="$marker" '{ sub(/\r$/, "") } $0 == marker { exit } { print }')
  printf '%s\n%s\n\n%s\n' "$body" "$marker" "$note" | gh pr edit "$pr" --body-file - >/dev/null
}

case $1 in
  compose)
    compose "$2" "$3" "${4:-}"
    # Links the PR to its parent issue (file-followups.sh), so the board moves the parent with it
    if [[ -s ${4:-}/parent.txt ]]; then printf '\nCloses #%s\n' "$(<"$4/parent.txt")"; fi
    printf '\n<sub>To rebuild this PR on the latest <code>main</code>, add the <code>rebase</code> label.</sub>\n'
    ;;
  put) put "${2:-}" ;;
  number) number "$2" ;;
  *) echo "usage: $0 compose <reviewing|incomplete> <dir> | compose review <dir> <review dir> | put [<pr>]" >&2 && exit 2 ;;
esac
