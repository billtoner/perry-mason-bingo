#!/usr/bin/env bash
# check.sh — the ONE definition of this site's gate.
#
#   scripts/check.sh      the unit and page tests (node --test) + the squares.txt lint, nothing skipped  (~1 s)
#
# Every place that decides "is this good to publish?" calls this script and nothing else:
#   .github/workflows/ci.yml   the `test` job — the deploy job only runs after it passes
#   .githooks/pre-push         the local gate (enable once per clone: git config core.hooksPath .githooks)
# If you need a new check, add it HERE, not to one caller.
#
# It does not skip: a skipped test is a failure, and a missing node is "cannot run".
#
#   exit 0  everything passed
#   exit 1  a check failed, or a test was skipped
#   exit 2  usage error
#   exit 3  the gate could not run at all (no node)
#
# Override, for test/check-gate.test.js only: CHECK_NODE replaces node.
set -uo pipefail

# From a git hook, git exports GIT_DIR / GIT_INDEX_FILE; nothing below needs them, and a `git`
# started by a test must not act on the repository being pushed.
unset $(git rev-parse --local-env-vars 2>/dev/null)

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

case "${1:-}" in
  "") ;;
  -h|--help) sed -n '2,4p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) echo "check.sh: unknown argument '$1'" >&2; exit 2 ;;
esac

if [ -n "${CHECK_NODE:-}" ]; then
  NODE="$CHECK_NODE"
else
  NODE="$(command -v node 2>/dev/null)" || {
    echo "check(bingo): CANNOT RUN — node is not installed." >&2
    echo "  fix:  install Node (brew install node)" >&2
    exit 3
  }
fi

# Run the tests, show their output, and fail if they failed OR if any test was skipped.
# node:test prints its summary as `# skipped N` (TAP) or `ℹ skipped N` (spec), and marks each
# skipped test or suite with a per-line `# SKIP` directive in both reporters.
strict_tests() {
  local out rc plain esc
  out="$("$NODE" --test 2>&1)"; rc=$?
  printf '%s\n' "$out"
  [ "$rc" -eq 0 ] || return "$rc"
  # Match on a colour-stripped copy. With FORCE_COLOR set in the environment, node:test wraps each
  # summary line in ANSI codes (ESC[34m…pass N…ESC[39m); the anchored patterns below would then
  # match nothing and a clean run would be refused as "proved nothing". The literal ESC (via printf)
  # keeps the strip working under BSD sed as well as GNU sed.
  esc=$(printf '\033')
  plain="$(printf '%s' "$out" | sed "s/${esc}\[[0-9;]*m//g")"
  # A skipped test OR suite fails the gate. The "skipped N" summary count misses a skipped suite
  # (describe.skip): node still reports "skipped 0" for it and only flags it with a per-line
  # "# SKIP" directive. Catch both the summary count and the directive.
  if grep -Eq '^(# |ℹ )skipped [1-9]' <<<"$plain" || grep -Eq '# SKIP( |$)' <<<"$plain"; then
    echo "check(bingo): a test was SKIPPED, which this gate counts as a failure." >&2
    return 1
  fi
  if ! grep -Eq '^(# |ℹ )pass [1-9]' <<<"$plain"; then
    echo "check(bingo): no test reported as passed — the run proved nothing." >&2
    return 1
  fi
}

RESULTS=()
FAILED=0
step() {
  local label="$1"; shift
  echo
  echo "── check(bingo): $label ──"
  if "$@"; then RESULTS+=("$label ok")
  else RESULTS+=("$label FAIL"); FAILED=1
  fi
}

cd "$REPO" || exit 3
step "tests" strict_tests
step "lint" "$NODE" scripts/lint-squares.js

echo
echo "check(bingo): $(printf '%s · ' "${RESULTS[@]}" | sed 's/ · $//')"
if [ "$FAILED" = "1" ]; then echo "check(bingo): FAILED"; exit 1; fi
echo "check(bingo): passed"
exit 0
