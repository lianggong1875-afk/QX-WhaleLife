#!/usr/bin/env bash
set -Eeuo pipefail
: "${WHALELIFE_ROOT:?}" "${PROOF_DIR:?}" "${CHROMIUM:?}"
for key in QX05_CHECKOUT QX05_WHALELIFE_ROOT QX06_CHECKOUT QX07_CHECKOUT QX08_CHECKOUT QX091_CHECKOUT QX091POST_CHECKOUT QX010_CHECKOUT QX011_CHECKOUT QX012_CHECKOUT QX013_CHECKOUT QX0131_CHECKOUT QX0133_CHECKOUT; do
  [[ -d "${!key:-}" ]] || { echo "Missing $key" >&2; exit 2; }
done
[[ "$PROOF_DIR" = /* && ! -e "$PROOF_DIR" ]] || { echo 'Use a new absolute proof directory' >&2; exit 2; }
mkdir -p "$PROOF_DIR"
export QX_BASE="$PWD" QX_AUDIT_PROJECT="$PWD"
proof="$PROOF_DIR"
capture() { local label="$1"; shift; local rc=0; "$@" >"$proof/$label.log" 2>&1 || rc=$?; echo "$rc" >"$proof/$label.exit"; }
(
 for round in 1 2 3; do capture "node-$round" npm test; done
) &
node_job=$!
(
 for round in 1 2 3; do
   capture "raw-and-revocation-$round" node performance-lab/test-native-quote.mjs "$PWD" "$WHALELIFE_ROOT"
   capture "native-ui-$round" python3 performance-lab/test-native-tools-ui.py
   capture "old-continuity-$round" node dialogue-study/test-native-continuity.mjs "$PWD" "$WHALELIFE_ROOT"
   capture "private-regression-$round" node host-trials/test-native-private.mjs "$PWD" "$WHALELIFE_ROOT"
   capture "isolated-move-$round" node host-trials/test-native-move.mjs "$PWD" "$WHALELIFE_ROOT"
   capture "plugin-conformance-$round" node host-trials/test-native-capability-isolation.mjs "$PWD" "$WHALELIFE_ROOT"
 done
) &
native_job=$!
capture "native-diary-chain" node continuity/tests/handoff-native.probe.mjs "$WHALELIFE_ROOT"
capture "cache-wire" node continuity/cache-probe.mjs "$WHALELIFE_ROOT"
capture "matrix" node performance-lab/matrix.mjs --upstream "$WHALELIFE_ROOT" --out "$proof/matrix"
capture "long-term" node performance-lab/long-run.mjs --out "$proof/memory"
capture "cache-growth" node performance-lab/cache-growth.mjs --upstream "$WHALELIFE_ROOT"
capture "blind-ui" python3 performance-lab/test-matrix-ui.py
wait "$node_job"; wait "$native_job"
python3 - "$proof" <<'PY'
import json,pathlib,sys
proof=pathlib.Path(sys.argv[1])
data={p.stem:int(p.read_text()) for p in sorted(proof.glob('*.exit'))}
ok=len(data)==27 and not any(data.values())
print(json.dumps({'allPassed':ok,'results':data},indent=2))
(proof/'summary.json').write_text(json.dumps({'allPassed':ok,'results':data},indent=2)+'\n')
raise SystemExit(0 if ok else 1)
PY
