"""Two nested gitlinks and a forbidden cross-origin URL. No network required."""
import json,os,subprocess as sp,tempfile
from pathlib import Path
binary=Path(__file__).resolve().parents[1]/'core/target/release/graph'
os.environ.update(GIT_CONFIG_NOSYSTEM='1',GIT_CONFIG_GLOBAL='/dev/null',GITILLA_TEST_FILES='1')
def git(p,*args):
 return sp.check_output(['git','-C',p,'-c','user.name=Test','-c','user.email=qa@example.invalid',*args],text=True).strip()
with tempfile.TemporaryDirectory() as d:
 base=Path(d)
 job=base/'job'
 job.mkdir()
 for name,child in [('leaf',''),('middle','leaf'),('root','middle')]:
  repo=base/name
  git(base,'init','-q','-b','main',repo)
  (repo/'content').write_text(name)
  git(repo,'add','content')
  if child:
   git(repo,'update-index','--add','--cacheinfo','160000',git(base/child,'rev-parse','HEAD'),'dep')
   (repo/'.gitmodules').write_text(f'[submodule "dep"]\n path = dep\n url = {(base/child).as_uri()}\n')
   git(repo,'add','.gitmodules')
  git(repo,'commit','-qm','seed')
 def clone(folder,recursive):
  body=dict(op='clone',url=repo.as_uri(),folder=folder,recursive=recursive)
  return json.loads(sp.check_output([binary,base,'create',job],input=json.dumps(body).encode()))
 assert clone('plain',False)==dict(data='plain')
 assert not (base/'plain/dep/content').exists()
 out=clone('nested',True)
 assert out==dict(data='nested'),out
 assert (base/'nested/dep/dep/content').read_text()=='leaf'
 assert not git(base/'nested','status','--porcelain')
 git(repo,'config','-f','.gitmodules','submodule.dep.url','https://invalid.example.org/remote')
 git(repo,'add','.gitmodules')
 git(repo,'commit','-qm','external')
 assert '子模块' in clone('external',True)['error']
 print('PASS: opt-in nested submodule checkout, absolute URLs and origin restriction')
