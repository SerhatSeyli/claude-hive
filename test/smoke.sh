#!/usr/bin/env bash
# Smoke test for the hive CLI: plan, parallel claims, file locks, verify loop, escalation, finish.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HIVE="node $ROOT/skills/hive/scripts/hive.mjs"
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT; cd "$W"
pass=0; fail=0
check() { if eval "$2" >/dev/null 2>&1; then pass=$((pass+1)); echo "  ok   $1"; else fail=$((fail+1)); echo "  FAIL $1"; fi; }

$HIVE init "Smoke test" >/dev/null
$HIVE plan "$ROOT/examples/plan.json" >/dev/null
check "only 'types' is ready at start"         '[ "$($HIVE ready | grep -c "^  ")" = 1 ]'
$HIVE assign types=t >/dev/null; $HIVE done types --as t "ok" >/dev/null
check "three tasks unlock in parallel"         '$HIVE ready | grep -q "db" && $HIVE ready | grep -q "auth" && $HIVE ready | grep -q "ui"'
$HIVE assign db=d auth=a ui=u >/dev/null
for i in $(seq 1 15); do $HIVE post --as u "progress $i" >/dev/null & done; wait
check "15 concurrent posts all land"           '[ "$(grep -c progress .hive/board.jsonl)" = 15 ]'
$HIVE done db --as d "schema" >/dev/null
check "author cannot verify own task"          '! $HIVE assign db.v=d'
$HIVE assign db.v=c >/dev/null
check "api waits for the db check (gate)"      '! $HIVE ready | grep -q "  api "'
$HIVE fail db.v --as c "missing index" >/dev/null
check "fail sends db back with its issues"     '$HIVE show db | grep -q "missing index"'
$HIVE assign db=d >/dev/null; $HIVE done db --as d "fixed" >/dev/null
$HIVE assign db.v=c >/dev/null; $HIVE pass db.v --as c "good" >/dev/null
check "api ready once db passes"               '$HIVE ready | grep -q "  api "'
$HIVE assign api=p >/dev/null; $HIVE done api --as p ok >/dev/null
for r in 1 2 3; do $HIVE assign api.v=c >/dev/null; $HIVE fail api.v --as c "nope $r" >/dev/null; [ $r -lt 3 ] && { $HIVE assign api=p >/dev/null; $HIVE done api --as p again >/dev/null; }; done
check "third failure escalates to the queen"   '$HIVE inbox --as queen | grep -q escalate'
$HIVE finish "done" >/dev/null
check "finish marks the hive complete"         '$HIVE status | grep -q FINISHED'
echo; echo "$pass passed, $fail failed"; [ "$fail" = 0 ]
