"""Only write to a fresh fixture. Optionally keep it for an on-device UI test."""
from pathlib import Path
import tempfile, subprocess as sp, os, json,sys
root=Path(__file__).resolve().parents[1]
os.environ.update(GIT_CONFIG_GLOBAL='/dev/null',GIT_CONFIG_NOSYSTEM='1')
def smoke(folder):
 p=Path(folder).resolve()
 def git(*args):return sp.check_output(['git','-C',str(p),*args])
 def call(op,write=False,**kwargs):
  data=json.dumps(dict(op=op,**kwargs)).encode()
  return json.loads(sp.check_output([root/'core/target/release/graph',p,'workspace' if write else 'read',root/'.work'],input=data))
 git('init','-q','-b','main')
 name='notes.txt'
 (p/name).write_text('version one\n')
 author=dict(summary='Initial snapshot',author='Port QA',email='qa@example.invalid')
 assert 'error' in call('stage',paths=[name]) and not (p/'.git/index').exists()
 assert 'error' in call('commit',**author)
 assert call('stage',True,paths=[name])['data']['staged'][0]['path']==name
 assert not call('unstage',True,paths=[name])['data']['staged']
 assert call('stage',True,paths=[name])['data']['staged']
 c=call('commit',True,**author)['data']['id']
 assert git('rev-parse','HEAD').decode().strip()==c
 assert call('details',id=c)['data']['subject']==author['summary']
 assert 'version one' in call('diff',id=c,file=name)['data']['patch']
 (p/name).write_text('version two\n')
 assert '+version two' in call('diff',file=name,group='unstaged')['data']['patch']
 assert not git('diff','--cached','--name-only')
 print('PASS: read-only guard, stage, unstage, commit, details, both diffs',p)
if len(sys.argv)==2:smoke(tempfile.mkdtemp(dir=sys.argv[1],prefix='000-Gitilla-QA-'))
else:
 with tempfile.TemporaryDirectory() as d: smoke(d)
