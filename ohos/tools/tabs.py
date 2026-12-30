"""Run the terminal session manager using local executables and a fresh repository."""
from pathlib import Path
import subprocess as sp, tempfile, shutil, os
source=Path(__file__).resolve().parents[1]/'harmony/entry/src/main/cpp/terminal.cpp'
with tempfile.TemporaryDirectory() as td:
 root=Path(td)
 sp.run(['git','init','-q','-b','main',root],check=True)
 shell=shutil.which('bash')
 git=shutil.which('git')
 assert shell and git
 # The signed app uses fixed executable paths. Replace them only in this test build.
 text=source.read_text().replace('/data/storage/el1/bundle/libs/arm64/libshell.so',shell).replace('/data/storage/el1/bundle/libs/arm64/libgit.so',git)
 text+=r'''
#include <cassert>
#include <iostream>
int main(){
 std::string p=getenv("TEST_REPO");
 auto call=[&](std::string action,int id=0,std::string data=""){
  return terminal({p,"terminal_"+action+" "+std::to_string(id)+" 100 40",p,data});
 };
 assert(call("open").find("\"id\":1")!=std::string::npos);
 assert(call("open").find("\"id\":2")!=std::string::npos);
 assert(terminal({p+"/other","terminal_read 1 80 24",p,""}).find("error")!=std::string::npos);
 assert(call("resize",1).find("true")!=std::string::npos);
 call("write",1,"git --version; printf 'demo-%s' ok; exit\n");
 std::string out;
 for(int i=0;i<140;++i){
  auto s=call("read",1);
  if(s.find("null")!=std::string::npos)break;
  for(size_t j=s.find('[')+1;j<s.size()&&s[j]!=']';){
   size_t used=0;out+=char(std::stoi(s.substr(j),&used));j+=used;if(s[j]==',')++j;
  }
  usleep(40000);
 }
 assert(out.find("git version")!=std::string::npos&&out.find("demo-ok")!=std::string::npos);
 call("close",1);
 assert(call("read",2).find("null")==std::string::npos);
 call("shutdown");
 assert(call("read",2).find("null")!=std::string::npos);
 std::cout<<"PASS: two terminal sessions, binding, resize, Git, shell, exit and shutdown\n";
}
'''
 (root/'terminal.cpp').write_text(text)
 sp.run(['clang++','-std=c++17','-pthread',root/'terminal.cpp','-o',root/'check'],check=True)
 sp.run([root/'check'],cwd=root,env=dict(os.environ,TEST_REPO=str(root)),check=True,timeout=15)
