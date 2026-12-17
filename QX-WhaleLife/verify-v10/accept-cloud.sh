#!/usr/bin/env bash
# All paths must point to explicitly selected synthetic/cloud fixtures.
set -Eeuo pipefail
: "${WHALELIFE_ROOT:?fixed host checkout required}" "${CHROMIUM:?Chromium binary required}" "${PROOF_DIR:?new proof directory required}"
for key in QX05_CHECKOUT QX06_CHECKOUT QX07_CHECKOUT QX08_CHECKOUT QX091_CHECKOUT QX091POST_CHECKOUT; do [[ -d "${!key:-}" ]] || { echo "Missing $key" >&2; exit 2; }; done
export QX_BASE="$PWD" QX_AUDIT_PROJECT="$PWD"
[[ "$PROOF_DIR" = /* && ! -e "$PROOF_DIR" ]] || { echo 'Use a new absolute proof directory' >&2; exit 2; }
mkdir -p "$PROOF_DIR"
proof="$PROOF_DIR"
set +e
for round in 1 2 3; do
  echo "Node release round $round"
  npm test >"$proof/node-$round.log" 2>&1
  printf '%s\n' "$?" >"$proof/node-$round.exit"
done &
nodepid=$!
(
for round in 1 2 3; do
  echo "Native product round $round"
  extra=()
  if [[ "$round" = 3 ]]; then extra=(--screenshots "$proof/native-shots"); fi
  python3 native-runtime/test-native.py --upstream "$WHALELIFE_ROOT" --chromium "$CHROMIUM" --output "$proof/native-browser-$round.json" "${extra[@]}" >"$proof/native-browser-$round.log" 2>&1
  printf '%s\n' "$?" >"$proof/native-browser-$round.exit"
  node verify-v10/test-native-private.mjs "$PWD" "$WHALELIFE_ROOT" >"$proof/native-private-$round.json" 2>"$proof/native-private-$round.log"
  printf '%s\n' "$?" >"$proof/native-private-$round.exit"
  CHROMIUM="$CHROMIUM" QX_PRIVATE_PROJECT="$PWD" QX_PRIVATE_HOST="$WHALELIFE_ROOT" python3 tests/private-ui.py >"$proof/private-ui-$round.log" 2>&1
  printf '%s\n' "$?" >"$proof/private-ui-$round.exit"
  python3 tests/native-private-browser.py >"$proof/native-private-browser-$round.json" 2>"$proof/native-private-browser-$round.log"
  printf '%s\n' "$?" >"$proof/native-private-browser-$round.exit"
  node verify-v10/test-native-move.mjs "$PWD" "$WHALELIFE_ROOT" >"$proof/native-move-$round.json" 2>"$proof/native-move-$round.log"
  printf '%s\n' "$?" >"$proof/native-move-$round.exit"
  node verify-v10/test-native-capability-isolation.mjs "$PWD" "$WHALELIFE_ROOT" >"$proof/native-capability-$round.json" 2>"$proof/native-capability-$round.log"
  printf '%s\n' "$?" >"$proof/native-capability-$round.exit"
  node verify-v08/Test-QX-DshBridge.mjs --project "$PWD" --whalelife "$WHALELIFE_ROOT" >"$proof/native-dsh-$round.json" 2>"$proof/native-dsh-$round.log"
  printf '%s\n' "$?" >"$proof/native-dsh-$round.exit"
  QX_UI_PROOF="$proof/registry-shots-$round" python3 verify-v10/test-capability-ui.py >"$proof/registry-ui-$round.log" 2>&1
  printf '%s\n' "$?" >"$proof/registry-ui-$round.exit"
  CHROMIUM="${HOME_CHROMIUM:-$CHROMIUM}" QX_HOME_PROJECT="$PWD" QX_HOME_HOST="$WHALELIFE_ROOT" QX_VIEWPORT_WIDTH=960 QX_COLOR_SCHEME=light python3 home-v10/browser-test.py >"$proof/home-ui-$round.log" 2>&1
  printf '%s\n' "$?" >"$proof/home-ui-$round.exit"
done
) &
nativepid=$!
wait "$nodepid"
wait "$nativepid"
node move-v10/demo-synthetic.mjs --parent "$proof" >"$proof/synthetic-demo.json"; printf '%s\n' "$?" >"$proof/synthetic-demo.exit"
node memory-bench-v10/benchmark.mjs >"$proof/memory-benchmark.json"; printf '%s\n' "$?" >"$proof/memory-benchmark.exit"
lockdir="$proof/test-$(node -p 'require("node:crypto").randomBytes(16).toString("hex")')"
mkdir "$lockdir"
printf 'qx-desktop-temp-v1\n' >"$lockdir/.qx-managed"
node verify-v10/windows-acceptance/test-owned-stale-lock.mjs --project "$PWD" --upstream "$WHALELIFE_ROOT" --fixture-parent "$lockdir" >"$proof/lock-recovery.json"; printf '%s\n' "$?" >"$proof/lock-recovery.exit"
python3 - "$proof" <<'PY'
import sys,pathlib,json
r=pathlib.Path(sys.argv[1])
files=sorted(r.glob('*.exit'))
out={p.stem:int(p.read_text()) for p in files}
good=len(out)==33 and all(c==0 for c in out.values())
(r/'suite-summary.json').write_text(json.dumps({'allPassed':good,'results':out},indent=2)+'\n')
print(json.dumps({'allPassed':good,'results':out}))
raise SystemExit(0 if good else 1)
PY
