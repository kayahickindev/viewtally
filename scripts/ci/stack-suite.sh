#!/usr/bin/env bash
# Runs one local-stack integration suite and fails unless every test in it ran
# and passed. Each suite is gated by describe.skipIf on an env var; a missing
# gate would otherwise pass as "skipped".
#   scripts/ci/stack-suite.sh scripts/tracking/read-tracked.integration.test.ts
set -euo pipefail
file="$1"
out="$(mktemp)"
trap 'rm -f "$out"' EXIT
start=$(date +%s)
bunx vitest run "$file" --reporter=default --reporter=json --outputFile.json="$out"
bun -e '
const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
const skipped = r.numPendingTests + r.numTodoTests;
console.log(`${process.argv[2]}: ${r.numPassedTests} passed, ${skipped} skipped, ${r.numFailedTests} failed`);
if (r.numPassedTests === 0 || skipped > 0) {
  console.error("Every test must run: is the suite gate set and the stack up?");
  process.exit(1);
}' "$out" "$file"
echo "$file: $(( $(date +%s) - start ))s"
