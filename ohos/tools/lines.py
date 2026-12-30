"""Integration of the upstream diff and conflict dialogs with the OHOS worker."""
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
 repo=root/'repo'
 git(root,'init','-qb','main',repo)
 git(repo,'config','user.name','Test')
 git(repo,'config','user.email','test@example.invalid')
 f=repo/'sample'
 def op(action_name,**kw):
  return call(repo,action_name,file=f.name,**kw)
 def commit(text,summary):
  f.write_text(text)
  git(repo,'add','sample')
  git(repo,'commit','-qm',summary)
  return git(repo,'rev-parse','HEAD')
 start=commit('one\ntwo\nthree\n','first')
 assert op('repository_file_content',id=start)['content']==f.read_text()
 assert start in str(op('repository_file_history'))
 assert start in str(op('repository_file_blame',id=start))
 f.write_text('one \ntwo\nthree\n')
 assert not op('diff',group='unstaged',ignoreWhitespace=True)['patch']
 f.write_text('one\nA\nB\nthree\n')
 patch=op('diff',group='unstaged')['patch']
 opts=dict(index=0,expectedPatch=patch,action='stage',group='unstaged',selectedLines=[1,2])
 op('repository_hunk',mode='read',fail=True,**opts)
 op('repository_hunk',**opts)
 assert git(repo,'show',':sample')=='one\nA\nthree'
 op('repository_hunk',fail=True,**opts)
 staged=op('diff',group='staged')['patch']
 op('repository_hunk',action='unstage',group='staged',expectedPatch=staged,index=0)
 assert git(repo,'show',':sample')=='one\ntwo\nthree'
 op('repository_hunk',action='discard',group='unstaged',expectedPatch=patch,index=0)
 git(repo,'switch','-qc','topic')
 commit('topic\n','theirs')
 git(repo,'switch','-q','main')
 commit('local\n','ours')
 assert sp.run(['git','-C',repo,'merge','topic'],stdout=sp.PIPE).returncode==1
 snap=op('repository_conflict')
 assert snap['ours']['text']=='local\n' and snap['theirs']['text']=='topic\n'
 f.write_text('someone else\n')
 op('repository_resolve_conflict',choice='ours',expected=snap,content='',fail=True)
 assert f.read_text()=='someone else\n'
 op('repository_resolve_conflict',choice='result',expected=op('repository_conflict'),content='combined\n')
 assert not git(repo,'ls-files','-u') and git(repo,'show',':sample')=='combined'
 print('PASS: diff options, file history, blame, partial stage, stale snapshot, unstage, discard and conflict resolution')
