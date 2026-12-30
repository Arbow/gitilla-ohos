"""Use disposable repositories. Never initialize or overwrite an existing destination."""
import json,os,subprocess as sp,tempfile
from pathlib import Path
binary=Path(__file__).resolve().parents[1]/'core/target/release/graph'
os.environ.update(GIT_CONFIG_NOSYSTEM='1',GIT_CONFIG_GLOBAL='/dev/null',GITILLA_TEST_FILES='1')
def git(p,*args):
 return sp.check_output(['git','-C',p,*args],text=True).strip()
with tempfile.TemporaryDirectory() as d:
 parent=Path(d)
 job=parent/'job'
 job.mkdir()
 def run(op,folder,mode='create',fail=False,**kw):
  body=json.dumps(dict(op=op,folder=folder,**kw)).encode()
  result=json.loads(sp.check_output([binary,parent,mode,job],input=body))
  assert ('error' in result)==fail,(op,folder,result)
  if not fail:assert result['data']==folder
 for folder in ('..','../escape','job','.git','/tmp/bad','sub/x',''):
  run('init',folder,fail=True,branch='main')
 run('init','demo',mode='workspace',fail=True,branch='main')
 run('init','demo',branch='main')
 repo=parent/'demo'
 assert git(repo,'symbolic-ref','--short','HEAD')=='main'
 (repo/'hello').write_text('v1')
 git(repo,'add','hello')
 git(repo,'-c','user.name=QA','-c','user.email=q@example.invalid','commit','-qm','v1')
 git(repo,'switch','-qc','topic')
 (repo/'hello').write_text('v2')
 git(repo,'-c','user.name=QA','-c','user.email=q@example.invalid','commit','-qam','v2')
 url=repo.as_uri()
 run('clone','demo',fail=True,url=url)
 run('clone','copy',url=url,branch='main')
 assert (parent/'copy/hello').read_text()=='v1'
 assert git(parent/'copy','remote','get-url','origin')==url
 assert git(parent/'copy','rev-parse','--abbrev-ref','@{upstream}')=='origin/main'
 run('clone','默认 分支',url=url)
 assert (parent/'默认 分支/hello').read_text()=='v2'
 run('clone','no',fail=True,url='http://example.org/no')
 (job/'cancel').touch()
 run('clone','cancelled',fail=True,url=url)
 assert not (parent/'cancelled').exists()
 print('PASS: init, destination isolation, clone, default and selected branches, tracking, cancel')
