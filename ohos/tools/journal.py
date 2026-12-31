"""Each request runs in a fresh worker. The host alone retains the serialized journal."""
from pathlib import Path
import subprocess as sp, tempfile, json, os
os.environ.update(GIT_CONFIG_GLOBAL='/dev/null',GIT_CONFIG_NOSYSTEM='1')
binary=Path(__file__).resolve().parents[1]/'core/target/release/graph'
with tempfile.TemporaryDirectory() as d:
 p=Path(d)
 def git(*args):
  return sp.check_output(['git','-C',p,*args],text=True).strip()
 state=''
 def call(op,mode='workspace',fail=False,**args):
  global state
  body=dict(op=op,journal=state,author='Test',email='qa@example.invalid',**args)
  out=json.loads(sp.check_output([binary,p,mode,p],input=json.dumps(body).encode()))
  assert ('error' in out)==fail,(op,out.get('error'))
  state=out.get('journal',state)
  return out.get('data')
 def step(direction,kind):
  entry=call('repository_undo_state')[direction]
  assert entry and entry['kind']==kind and not entry['blocked'],entry
  return call('repository_undo',direction=direction,step=entry['id'])
 git('init','-qb','main')
 git('config','user.name','Test')
 git('config','user.email','qa@example.invalid')
 git('commit','--allow-empty','-qm','start')
 base=git('rev-parse','HEAD')
 call('repository_file',action='create',file='note',content='hello')
 call('repository_file',action='create',file='note',content='overwrite',fail=True)
 call('repository_file',action='save',file='note',original='other',content='changed',fail=True)
 call('repository_file',action='save',file='note',original='hello',content='hello 新')
 call('repository_file',action='delete',file='note',confirm=True,mode='read',fail=True)
 for name in ['../escape','.git/config','/tmp/test']:
  call('repository_file',action='read',file=name,fail=True)
 assert call('repository_file',action='read',file='note')=='hello 新'
 call('stage',paths=['note'])
 call('commit',summary='tracked')
 tip=git('rev-parse','HEAD')
 call('branch_create',branch='testing')
 call('tag_create',target='preview',id=tip)
 call('repository_undo',direction='undo',step=1,fail=True)
 for kind in ['tag','branch-create','commit']:step('undo',kind)
 assert git('rev-parse','HEAD')==base and git('diff','--cached','--name-only')=='note'
 for kind in ['commit','branch-create','tag']:step('redo',kind)
 assert git('rev-parse','preview')==tip and git('branch','--show-current')=='testing'
 step('undo','tag')
 call('tag_create',target='alternative',id=tip)
 assert not call('repository_undo_state')['redo']
 git('tag','-f','alternative',base)
 assert call('repository_undo_state')['undo']['blocked']
 call('repository_undo',direction='undo',step=4,fail=True)
 assert git('rev-parse','alternative')==base
 print('PASS: file CRUD guard, 3-step undo/redo, stale ID, invalidate redo and moved tag refusal')
