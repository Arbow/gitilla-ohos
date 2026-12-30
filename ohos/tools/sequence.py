"""Sequencer and reset in an isolated worktree."""
from pathlib import Path
import subprocess as sp,os,json,tempfile
binary=Path(__file__).resolve().parents[1]/'core/target/release/graph'
os.environ.update(GIT_CONFIG_NOSYSTEM='1',GIT_CONFIG_GLOBAL='/dev/null',GITILLA_TEST_FILES='1')
def git(p,*args):
 return sp.check_output(['git','-C',p,*args],text=True).strip()
with tempfile.TemporaryDirectory() as d:
 root=Path(d)
 remote=root/'origin.git'
 git(root,'init','-q','--bare','-b','main',remote)
 url=remote.as_uri()
 def call(p,op,fail=False,mode='workspace',**kw):
  body=dict(op=op,remote='origin',url=url,branch='main')
  body.update(kw)
  out=json.loads(sp.check_output([binary,p,mode,root],input=json.dumps(body).encode()))
  assert ('error' in out)==fail,(op,out.get('error'))
  return out.get('data')
 p=root/'repo'
 git(root,'init','-qb','main',p)
 def g(*args):return git(p,*args)
 g('config','user.name','Fixture')
 g('config','user.email','fixture@example.invalid')
 def commit(name):
  (p/name).write_text(name)
  g('add',name)
  g('commit','-qm',name)
  return g('rev-parse','HEAD')
 def run(kind,action='start',**kw):
  data=dict(expectedBranch='main',expectedHead=g('rev-parse','HEAD'),author='Fixture',email='fixture@example.invalid')
  data.update(kw)
  return call(p,'repository_commit_operation',action=action,kind=kind,**data)
 base=commit('base')
 g('switch','-qc','topic')
 a=commit('a')
 b=commit('b')
 g('switch','-q','main')
 assert not run('cherry-pick','status',mode='read')['active']
 run('merge',onto='refs/heads/topic',expectedHead=b,fail=True)
 run('merge','no-ff',onto='refs/heads/topic')
 assert g('rev-parse','HEAD^2')==b
 assert call(p,'repository_reset_preview',id=base)['leaving']==3
 def reset(mode,**kw):
  data=dict(confirm=True,expectedHead=g('rev-parse','HEAD'),expectedBranch='main',id=base,target=mode)
  data.update(kw)
  call(p,'reset',**data)
 reset('hard',confirm=False,fail=True)
 reset('soft')
 assert g('diff','--cached','--name-only')=='a\nb'
 reset('mixed')
 assert not g('diff','--cached','--name-only') and (p/'a').exists()
 g('add','a','b')
 reset('hard')
 assert not (p/'a').exists()
 run('cherry-pick',ids=[a,b])
 assert (p/'a').exists() and (p/'b').exists()
 run('revert',ids=[g('rev-parse','HEAD')])
 assert not (p/'b').exists()
 reset('hard')
 one=commit('one')
 two=commit('two')
 assert len(call(p,'repository_rebase_preview',onto=b)['commits'])==2
 run('rebase',onto=b,ids=[one,two],interactive=True,actions=['pick','squash'])
 assert g('rev-parse','HEAD^')==b and (p/'two').exists()
 plan=root/'rebase-merge'/'git-rebase-todo'
 plan.parent.mkdir()
 plan.write_text('pick '+one[:8]+' first\npick '+two[:8]+' second\n')
 sp.run([binary,plan],env=dict(os.environ,GITILLA_REBASE_ORDER=two+','+one,GITILLA_REBASE_ACTIONS='pick,drop'),check=True)
 assert plan.read_text().startswith('pick '+two[:8]) and 'drop '+one[:8] in plan.read_text()
 print('PASS: merge, stale HEAD, preview, 3 reset modes, multi-pick, revert, rebase/squash and signed todo protocol')
