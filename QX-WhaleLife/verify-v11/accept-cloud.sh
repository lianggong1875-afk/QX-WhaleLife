#!/usr/bin/env bash
# Synthetic acceptance. Set all checkout paths explicitly; no personal installs.
set -Eeuo pipefail
: "${WHALELIFE_ROOT:?}" "${PROOF_DIR:?}" "${CHROMIUM:?}"
for key in QX05_CHECKOUT QX06_CHECKOUT QX07_CHECKOUT QX08_CHECKOUT QX091_CHECKOUT QX091POST_CHECKOUT QX010_CHECKOUT; do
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
   capture "continuity-native-$round" node verify-v11/test-native-continuity.mjs "$PWD" "$WHALELIFE_ROOT"
   capture "continuity-ui-$round" python3 verify-v11/test-native-continuity-ui.py
   capture "private-regression-$round" node verify-v10/test-native-private.mjs "$PWD" "$WHALELIFE_ROOT"
   capture "isolated-move-$round" node verify-v10/test-native-move.mjs "$PWD" "$WHALELIFE_ROOT"
   capture "plugin-conformance-$round" node verify-v10/test-native-capability-isolation.mjs "$PWD" "$WHALELIFE_ROOT"
 done
) &
native_job=$!
capture "upstream-control" node continuity/probe-upstream.mjs "$WHALELIFE_ROOT"
capture "guarded-control" node continuity/probe-upstream.mjs "$WHALELIFE_ROOT" --gate
capture "cache-wire-real-host" node continuity/cache-probe.mjs "$WHALELIFE_ROOT"
capture "blind-ui" python3 verify-v11/test-blind-ui.py
capture "study-dry" node verify-v11/lab.mjs --upstream "$WHALELIFE_ROOT" --out "$proof/study"
wait "$node_job"; wait "$native_job"
python3 - "$proof" <<'PY'
import json,pathlib,sys
proof=pathlib.Path(sys.argv[1])
data={p.stem:int(p.read_text()) for p in sorted(proof.glob('*.exit'))}
ok=len(data)==23 and not any(data.values())
print(json.dumps({'allPassed':ok,'results':data},indent=2))
(proof/'summary.json').write_text(json.dumps({'allPassed':ok,'results':data},indent=2)+'\n')
raise SystemExit(0 if ok else 1)
PY
