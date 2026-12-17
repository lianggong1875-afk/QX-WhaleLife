#!/usr/bin/env bash
# Synthetic fixtures only. Never set ROOT or a fixture to the owner's installed profile.
set -Eeuo pipefail
cd "$(dirname "$0")/.."
: "${WHALELIFE_ROOT:?}" "${CHROMIUM:?}" "${PROOF_DIR:?}" "${DSH_WORLD_ROOT:?}" "${DSH_RC2_ROOT:?}"
for k in QX05_CHECKOUT QX06_CHECKOUT QX07_CHECKOUT QX08_CHECKOUT QX091_CHECKOUT QX091POST_CHECKOUT QX010_CHECKOUT QX011_CHECKOUT QX012_CHECKOUT QX013_CHECKOUT QX0131_CHECKOUT QX0133_CHECKOUT QX0134_CHECKOUT QX0135_CHECKOUT QX0136_CHECKOUT; do
  [[ -d "${!k:-}" ]] || { echo "Missing exact fixture: $k" >&2; exit 2; }
done
[[ "$PROOF_DIR" = /* && ! -e "$PROOF_DIR" ]] || { echo 'Choose a fresh absolute evidence directory' >&2; exit 2; }
mkdir "$PROOF_DIR"
export QX_BASE="$PWD" QX_AUDIT_PROJECT="$PWD" PYTHONDONTWRITEBYTECODE=1
export QX_GALLERY_SHOTS="$PROOF_DIR/gallery"
p="$PROOF_DIR"
capture(){ local label="$1"; shift; local rc=0; "$@" >"$p/$label.log" 2>&1 || rc=$?; printf '%s\n' "$rc" >"$p/$label.exit"; }
(
  PROOF_DIR="$p/v12-regression" bash verify-v12/accept-cloud.sh >"$p/v12-gate.log" 2>&1
  printf '%s\n' "$?" >"$p/v12-gate.exit"
) & old=$!
(
  capture world-differential node assets/tests/world-upstream.mjs "$DSH_WORLD_ROOT"
  capture life-365d node assets/tests/life-simulation.mjs
  capture world-calendar node world-v06.sim.mjs
  capture vault-412mb node assets/tests/vault-volume.mjs
  capture dsh-cordis node services/verify-dsh.mjs "$DSH_RC2_ROOT"
) & modules=$!
for width in 1220 470; do
  capture "ui-$width" python3 verify-v13/native-assets-ui.py --upstream "$WHALELIFE_ROOT" --chromium "$CHROMIUM" --screenshots "$p/life" --width "$width"
  capture "notebook-$width" python3 verify-v13/native-notebook-ui.py --upstream "$WHALELIFE_ROOT" --chromium "$CHROMIUM" --screenshots "$p/notebook" --width "$width"
done
capture gallery python3 assets/gallery-browser.py
capture specialty python3 services/verify-plugin-ui.py
capture ui-traffic python3 tests/native-ui-traffic.py --baseline "$QX0131_CHECKOUT" --upstream "$WHALELIFE_ROOT" --chromium "$CHROMIUM" --screenshots "$p/traffic"
capture native-soak python3 verify-v13/native-soak.py --upstream "$WHALELIFE_ROOT" --chromium "$CHROMIUM" --loops 14 --restarts 3 --idle 65
wait "$modules"
wait "$old" || printf '1\n' >"$p/v12-gate.exit"
# Keep the native GPU pass independent of other browser work.
capture renderer python3 room-v07/render-test.py --chromium "$CHROMIUM" --screenshots "$p/room"
capture native-ui python3 native-runtime/test-native.py --upstream "$WHALELIFE_ROOT" --chromium "$CHROMIUM"
python3 - "$p" <<'PY'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]); r={f.stem:int(f.read_text()) for f in sorted(p.glob('*.exit'))}
rounds={}
for n in range(1,4):
    f=p/'v12-regression'/f'node-{n}.log'
    if not f.exists(): break
    import re
    counts=dict(re.findall(r'^ℹ (tests|pass|fail|cancelled|skipped|todo) (\d+)$',f.read_text(),re.M))
    rounds[n]={k:int(v) for k,v in counts.items()}
ok=len(r)==16 and not any(r.values()) and len(rounds)==3 and all(x.get('pass',0)==x.get('tests',-1) and x.get('pass',0)>=331 and not any(x.get(k,1) for k in ('fail','cancelled','skipped','todo')) for x in rounds.values())
data={'ok':ok,'synthetic':True,'gates':r,'nodeRounds':rounds}
s=json.dumps(data,indent=2)+'\n'; (p/'summary.json').write_text(s); print(s,end='')
raise SystemExit(not ok)
PY
