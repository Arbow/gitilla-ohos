"""Exercise real linked worktrees, including untrusted pointer files."""
import json,os,subprocess as sp,tempfile
from pathlib import Path
binary=Path(__file__).resolve().parents[1]/'core/target/release/graph'
os.environ.update(GIT_CONFIG_NOSYSTEM='1',GIT_CONFIG_GLOBAL='/dev/null',GITILLA_TEST_FILES='1')
with tempfile.TemporaryDirectory() as d:
 base=Path(d).resolve()
 repo,tree=base/'root',base/'test branch'
 def git(*args):
  return sp.check_output(['git','-C',base,'-c','user.name=Test','-c','user.email=qa@example.invalid',*args],text=True).strip()
 def call(op,p=repo,fail=False,mode='workspace',**kw):
  body=dict(op=op,workspaceRoot=str(base),folder=tree.name)
  body.update(kw)
  out=json.loads(sp.check_output([binary,p,mode,base],input=json.dumps(body).encode()))
  assert ('error' in out)==fail,(op,out)
  return out.get('data')
 git('init','-q','-b','main',repo)
 git('-C',repo,'commit','-q','--allow-empty','-m','seed')
 call('tree_add',mode='read',fail=True)
 call('tree_add',target='main',branch='new',action='create',folder='../escape',fail=True)
 assert call('tree_add',target='main',branch='new',action='create')==str(tree)
 assert len(call('tree_list',tree))==2
 call('open',tree)
 call('tree_check',tree,fail=True,workspaceRoot=str(repo))
 fake=base/'fake'
 fake.mkdir()
 (fake/'.git').write_bytes((tree/'.git').read_bytes())
 call('tree_check',fake,True)
 assert call('repository_history',tree,mode='read',limit=100)
 call('tree_lock')
 call('tree_remove',fail=True,confirm=True)
 call('tree_unlock')
 (tree/'file').write_text('edit')
 call('tree_remove',fail=True,confirm=True)
 call('stage',tree,paths=['file'])
 assert not git('-C',repo,'status','--porcelain')
 git('-C',tree,'commit','-qm','feature')
 (tree/'.gitignore').write_text('*.tmp')
 git('-C',tree,'add','.gitignore')
 git('-C',tree,'commit','-qm','ignore')
 (tree/'keep.tmp').touch()
 call('tree_remove',fail=True,confirm=True)
 (tree/'keep.tmp').unlink()
 call('tree_remove',confirm=True)
 assert not tree.exists() and git('-C',repo,'rev-parse','new')
 print('PASS: linked worktree, grant boundary, forged backlink, lock, independent index, removal guards')
