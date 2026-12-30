#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .work
bash tools/native-git.sh
GITILLA_BUNDLED_GIT=/data/storage/el1/bundle/libs/arm64/libgit.so cargo build --target-dir .work/hap-rust --manifest-path core/Cargo.toml --locked --release
python3 tools/binaries.py
node web/build.mjs
source tools/env.sh
cd harmony
if [[ -n "${SIGN_CONFIG:-}" ]]; then
  cp build-profile.json5 ../.work/unsigned.json5
  trap 'cp "$ROOT/.work/unsigned.json5" "$ROOT/harmony/build-profile.json5"' EXIT
  python3 - <<'PY'
import json,os
from pathlib import Path
p=Path('build-profile.json5')
v=json.loads(p.read_text())
s=json.loads(Path(os.environ['SIGN_CONFIG']).read_text())['app']['signingConfigs'][0]
if os.environ.get('PROFILE'): s['material']['profile']=os.environ['PROFILE']
v['app']['signingConfigs']=[s]
v['app']['products'][0]['signingConfig']=s['name']
p.write_text(json.dumps(v))
PY
fi
node "$CLT/hvigor/bin/hvigorw.js" --mode project -p product=default -p buildMode=debug assembleApp --no-daemon >../.work/hvigor.log 2>&1 || { tail -43 ../.work/hvigor.log; exit 1; }
tail -4 ../.work/hvigor.log
