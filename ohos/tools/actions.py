"""Branch, tag, stash and undo integration against an isolated local remote."""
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
 a=root/'repo'
 git(root,'init','-qb','main',a)
 identity=dict(author='Fixture',email='qa@example.invalid')
 def op(action,**kw):
  return call(a,action,**identity,**kw)
 item=a/'demo.txt'
 item.write_text('hello')
 op('stage',paths=[item.name])
 first=op('commit',summary='init')['id']
 op('amend',id='a'*40,summary='invalid',fail=True)
 head=op('amend',id=first,summary='initial',description='details')['id']
 assert op('head_message')==dict(id=head,summary='initial',description='details')
 op('branch_create',branch='test/first')
 op('branch_rename',branch='test/first',target='second',id=first,fail=True)
 op('branch_rename',branch='test/first',target='second',id=head)
 assert git(a,'branch','--show-current')=='second'
 op('remote_add')
 op('push',branch='second',track=True)
 op('branch_switch')
 op('branch_delete',branch='second',id=head,confirm=True)
 op('branch_checkout',branch='second',target='third',id=head)
 op('branch_track',branch='third',id=head,target='')
 op('branch_track',branch='third',id=head,target='origin/second')
 assert git(a,'rev-parse','--abbrev-ref','@{u}')=='origin/second'
 item.write_text('branch')
 op('stage',paths=[item.name])
 extra=op('commit',summary='extra')['id']
 op('branch_switch')
 assert op('branch_loss',branch='third',id=extra)=='1'
 op('branch_delete',branch='third',id=extra,confirm=True,fail=True)
 git(a,'branch','also-third',extra)
 picks=[dict(name=n,id=extra) for n in ['third','also-third']]
 preview=op('deletion_preview',branches=picks)
 assert preview['total']=='1' and all(x['onlyHere']==0 for x in preview['losses'])
 assert op('deletion_preview',branches=picks[:1])['total']=='0'
 op('deletion_preview',branches=[dict(name='main',id=head)],fail=True)
 op('delete_locals',branches=picks,id=head,confirm=True,fail=True)
 op('delete_locals',branches=picks,id=head,force=True,confirm=True,mode='read',fail=True)
 git(a,'branch','-f','also-third',head)
 op('delete_locals',branches=picks,id=head,force=True,confirm=True,fail=True)
 assert git(a,'rev-parse','third')==extra
 picks[1]['id']=head
 loss=op('deletion_preview',branches=picks)
 assert loss['losses'][0]['commits'][0]['subject']=='extra'
 op('delete_locals',branches=picks,id=loss['head'],force=True,confirm=True)
 assert git(a,'branch','--format=%(refname:short)')=='main'
 git(a,'branch','occupied')
 git(a,'switch','-q','occupied')
 (a/'guard').write_text('tracked')
 git(a,'add','guard')
 git(a,'-c','user.name=Fixture','-c','user.email=qa@example.invalid','commit','-qm','next')
 git(a,'switch','-q','main')
 (a/'.git/info/exclude').write_text('guard\n')
 (a/'guard').write_text('local ignored')
 op('branch_switch',branch='occupied',fail=True)
 assert (a/'guard').read_text()=='local ignored'
 (a/'guard').unlink()
 op('branch_switch',branch='occupied')
 op('undo_commit',branch='occupied',id=git(a,'rev-parse','HEAD'),confirm=True)
 assert git(a,'rev-parse','HEAD')==head and git(a,'diff','--cached','--name-only')=='guard'
 git(a,'restore','--staged','guard')
 (a/'guard').unlink()
 op('branch_switch')
 op('remote_branch_delete',branch='second',id=head,confirm=True)
 assert not git(remote,'branch','--list','second')
 op('remote_rename',target='backup')
 op('remote_rename',remote='backup',target='origin')
 for name,msg in [('v0',''),('v1','release')]:
  args=dict(target=name,id=head)
  op('tag_create',mode='read',fail=True,**args)
  op('tag_create',summary=msg,**args)
  tag=next(x for x in op('references') if x['kind']=='tags' and x['name']==name)
  args['id']=tag['id']
  assert (msg or 'initial') in op('tag_details',**args)
  op('tag_push',confirm=True,**args)
  assert git(remote,'rev-parse','refs/tags/'+name)==tag['id']
  op('checkout_detached',id=tag['id'])
  op('branch_switch')
  op('tag_remote_delete',confirm=True,**args)
  op('tag_delete',confirm=True,**args)
  assert not git(remote,'tag','-l',name)
 item.write_text('save1')
 (a/'other').write_text('other')
 op('stash_save',paths=[item.name],summary='one')
 assert item.read_text()=='hello' and (a/'other').exists()
 op('stash_save',summary='two')
 two,one=op('stashes')
 op('stash_apply',id=one['id'])
 assert item.read_text()=='save1'
 op('stash_drop',id=one['id'])
 op('stash_pop',id=two['id'])
 assert not op('stashes') and (a/'other').exists()
 saved=op('discard',paths=[item.name,'other'])
 assert item.read_text()=='hello' and not (a/'other').exists()
 op('undo_discard',id=saved)
 assert (a/'other').read_text()=='other' and item.read_text()=='save1'
 op('ignore',paths=['other'])
 assert 'other' in (a/'.gitignore').read_text()
 op('restore',paths=[item.name],id=head)
 assert item.read_text()=='hello'
 op('untrack',paths=[item.name])
 assert item.exists() and not git(a,'ls-files',item.name)
 print('Branch management, remote deletion, tags, amend, stash lifecycle, discard/undo, ignore and restore passed')
