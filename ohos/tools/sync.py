"""Offline integration with a disposable bare remote and two worktrees."""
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
 a,b=root/'a',root/'b'
 for p in [a,b]:
  git(root,'init','-q','-b','main',p)
  git(p,'config','user.name','Fixture')
  git(p,'config','user.email','fixture@example.invalid')
  assert call(p,'identity')['name']=='Fixture'
  for invalid in ['ext::program','https://secret@example.org/a','http://example.org/test']:
   call(p,'remote_add',True,url=invalid)
  call(p,'remote_add',True,mode='read')
  call(p,'remote_add')
  call(p,'remote_edit')
  assert call(p,'sync_info')['remotes'][0]['name']=='origin'
  call(p,'fetch',True,url='https://example.invalid/changed')
  git(p,'remote','set-url','origin','https://fixture-only@example.invalid/a')
  assert 'fixture-only' not in str(call(p,'sync_info'))
  git(p,'remote','set-url','origin',url)
 def commit(p,value):
  (p/'item').write_text(value)
  git(p,'add','item')
  git(p,'commit','-qm',value)
  return git(p,'rev-parse','HEAD')
 first=commit(a,'first')
 call(a,'push',track=True)
 assert git(remote,'rev-parse','main')==first
 assert call(a,'sync_info')['upstream']=='origin/main'
 (b/'.git/objects/pack').rmdir()
 call(b,'fetch')
 assert (b/'.git/objects/pack').is_dir()
 git(b,'switch','-q','-C','main','origin/main')
 second=commit(b,'second')
 call(b,'push')
 call(a,'fetch')
 assert call(a,'sync_info')['counts']==['0','1']
 (a/'dirty').write_text('keep')
 call(a,'pull',True)
 assert git(a,'rev-parse','HEAD')==first
 (a/'dirty').unlink()
 call(a,'pull')
 assert git(a,'rev-parse','HEAD')==second
 call(a,'branch_create',branch='topic',id=first)
 assert git(a,'rev-parse','HEAD')==first
 call(a,'merge_ff',branch='topic',target='main')
 assert git(a,'rev-parse','HEAD')==second
 call(a,'branch_switch',branch='main')
 third=commit(a,'third')
 call(a,'push')
 diverged=commit(b,'local')
 call(b,'push',True)
 call(b,'pull',True)
 assert git(b,'rev-parse','HEAD')==diverged and git(remote,'rev-parse','main')==third
 call(a,'remote_remove')
 assert not call(a,'sync_info')['remotes']
 print("PASS: identity, URLs, remote CRUD, push, fetch, tracking, fast-forward, dirty and divergent refusal, local branches")
