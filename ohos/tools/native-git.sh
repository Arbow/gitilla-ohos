#!/usr/bin/env bash
# Rebuild pinned Git for a signed HarmonyOS package. Internal Git invocations
# need to resolve the packaged executable by its installed filename.
set -eu
cd "$(dirname "$0")/../.work"
if [[ ! -f git256.tar.xz ]]; then
  curl -fLsS https://mirrors.edge.kernel.org/pub/software/scm/git/git-2.56.0.tar.xz -o git256.download
  mv git256.download git256.tar.xz
fi
echo '26c56c296b38c0695b26fa95f475f1d01704d2d38e73465ca30b0b2f5dc789d3  git256.tar.xz' | sha256sum -c -
mkdir -p git-source
if [[ ! -f git-source/.ohos-v1 ]]; then
  tar -xf git256.tar.xz -C git-source --strip-components=1
  python3 - <<'PY'
from pathlib import Path
def edit(file,old,new):
    p=Path("git-source")/file
    s=p.read_text()
    assert s.count(old)==1,old
    p.write_text(s.replace(old,new))
edit('exec-cmd.c','strvec_push(out, "git");','strvec_push(out, "libgit.so");')
# HarmonyOS musl does not provide pthread_setcancelstate.
for call in ['PTHREAD_CANCEL_DISABLE, &as->cs','as->cs, NULL']:
    edit('run-command.c','pthread_setcancelstate('+call+')','0')
PY
  touch git-source/.ohos-v1
fi
cd git-source
prefix="$HOME/.harmonybrew"
env -u PROFILE TMPDIR=/tmp make -j6 git CC=clang AR=llvm-ar RANLIB=llvm-ranlib SHELL="$(command -v bash)" \
  HAVE_DEV_TTY=1 NO_CURL=1 NO_GETTEXT=1 NO_OPENSSL=1 NO_PERL=1 NO_TCLTK=1 NO_PYTHON=1 NO_REGEX=NeedsStartEnd \
  NEEDS_LIBICONV=1 NO_MMAP=1 NO_SETITIMER=1 NO_SYS_POLL_H=1 \
  CFLAGS="-O2 -fPIE -I$prefix/include" LDFLAGS="-pie -L$prefix/lib -Wl,-rpath,$prefix/lib"
