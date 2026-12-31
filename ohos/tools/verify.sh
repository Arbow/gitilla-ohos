#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
"$CLT/sdk/default/openharmony/toolchains/lib/hap-sign-tool" verify-app \
  -inFile "$OUT/entry-default-signed.hap" -outCertChain "$TMPDIR/check.cer" \
  -outProfile "$TMPDIR/check.p7b" >.work/verify.log 2>&1
grep 'verify-app success' .work/verify.log
python3 - <<'PY'
import zipfile,json,os,hashlib
from pathlib import Path
hap=Path(os.environ['OUT'])/'entry-default-signed.hap'
with zipfile.ZipFile(hap) as z:
 m=json.loads(z.read('module.json'))
 assert m['app']['bundleName']==os.environ['BUNDLE']
 assert {p['name'] for p in m['module']['requestPermissions']}=={'ohos.permission.FILE_ACCESS_PERSIST','ohos.permission.INTERNET'}
 files={p['path'] for p in m['module']['executableBinaryPaths']}
 assert files=={'libs/arm64-v8a/lib'+s+'.so' for s in ['git','graph','shell']}
 assert all(z.read(name)[:4]==b'\x7fELF' for name in files)
 assert b'libgit.so\0' in z.read('libs/arm64-v8a/libgit.so')
 assert 'libs/arm64-v8a/git' not in z.namelist()
 for lib in ('git2','crypto','ssl','ssh2','llhttp'):
  assert z.read('libs/arm64-v8a/lib'+lib+'.so')[:4]==b'\x7fELF'
 for f in Path(os.environ['APP']).rglob('*'):
  if not f.is_file(): continue
  assert z.read('resources/rawfile/'+f.relative_to(os.environ['APP']).as_posix())==f.read_bytes(),f.name
 icon='resources/base/media/gitilla_harmony.png'
 assert z.read(icon)==Path('harmony/AppScope/'+icon).read_bytes()
 assert b'gitilla_harmony.png' in z.read('resources.index')
 assert 'Gitilla 鸿蒙版'.encode() in z.read('resources.index')
 for test in [b'GraphQA',b'gitillaTestTerm',b'qaweb.js',b'github.com/octocat/Hello-World.git',b'000-Gitilla-QA-',b'000-Gitilla-Check-',b'Gitilla \xc2\xb7 Port']:
  assert all(test not in z.read(name) for name in z.namelist() if name.endswith(('.abc','.js','.html','.index')))
 print('Verified manifest, executable files, brand and web assets',m['app']['versionCode'])
print(hashlib.sha256(hap.read_bytes()).hexdigest(),hap.name)
PY
