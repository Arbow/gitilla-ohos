from pathlib import Path
import subprocess,shutil
brew=Path.home()/'.harmonybrew'
libs=Path('harmony/entry/libs/arm64-v8a')
libs.mkdir(parents=True,exist_ok=True)
seen={}
def elf(src,dest):
    target=libs/dest
    shutil.copyfile(src,target)
    def patch(*args):
        return subprocess.check_output(['patchelf',*args,target],text=True)
    for dep in patch('--print-needed').splitlines():
        if dep in ('libc.so','libdl.so','libm.so','libc++_shared.so'): continue
        if dep not in seen:
            seen[dep]=dep.split('.so')[0]+'.so'
            elf(brew/'lib'/dep,seen[dep])
        if seen[dep]!=dep:patch('--replace-needed',dep,seen[dep])
    patch('--set-rpath','$ORIGIN')
elf('.work/git-source/git','libgit.so')
elf('.work/hap-rust/release/graph','libgraph.so')
elf(brew/'bin/bash','libshell.so')
