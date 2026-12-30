"""Time real read-only requests and verify HEAD, index, refs and worktree status."""
from pathlib import Path
import subprocess as sp, hashlib, os, json, time, sys, statistics
base=Path(__file__).resolve().parents[1]
binary=base/'core/target/release/graph'
env=dict(os.environ,GIT_NO_LAZY_FETCH='1',GIT_OPTIONAL_LOCKS='0',GIT_CONFIG_GLOBAL='/dev/null',GIT_CONFIG_NOSYSTEM='1',GIT_ALLOW_PROTOCOL='',GIT_TERMINAL_PROMPT='0')
def git(*args):
 return sp.check_output(['git','-C',str(repo),'-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null',*args],env=env)
def snapshot():
 digest=hashlib.sha256()
 for data in [git('rev-parse','HEAD'),git('show-ref'),(repo/'.git/index').read_bytes(),git('status','--porcelain=v1','-z','-uall')]:
  digest.update(data)
 return digest.hexdigest()
def call(op,**kw):
 start=time.monotonic()
 result=json.loads(sp.check_output([str(binary),str(repo),'read',str(base/'.work')],input=json.dumps(dict(op=op,**kw)).encode(),env=env,timeout=35))
 ms=round(1000*(time.monotonic()-start))
 assert 'data' in result,op
 times.setdefault(op+str(kw.get('limit','')),[]).append(ms)
 return result['data']
for arg in sys.argv[1:]:
 repo=Path(arg).resolve()
 if not (repo/'.git').is_dir(): raise ValueError('Pick a worktree with a local .git directory')
 assert not any(x.startswith((b'filter.',b'diff.')) and x.endswith((b'.clean',b'.process',b'.textconv',b'.command')) for x in git('config','--name-only','--list').splitlines())
 before=snapshot()
 times={}
 for n in range(3):
  a=call('repository_history',limit=200,showTags=True,showStashes=True)
  b=call('repository_history',limit=700,showTags=True,showStashes=True)
  assert a['commits'] and a['commits']==b['commits'][:200]
  c=call('changes')
  commit=a['commits'][0]['id']
  details=call('details',id=commit)
  if details['files']: call('diff',id=commit,file=details['files'][0]['path'])
 assert snapshot()==before
 print(repo.name,'commits',int(git('rev-list','--count','HEAD')),'tracked',git('ls-files','-z').count(b'\0'),'unchanged',times,flush=True)
