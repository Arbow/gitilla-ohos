"""Offline split test with partial staging, stale plans and deletion."""
from pathlib import Path
exec((Path(__file__).parent/'sync.py').read_text().split(" call(a,'push',track=True)")[0]+"""
 (a/'item').unlink()
 (a/'file 1').write_text('staged')
 git(a,'add','-A')
 (a/'file 1').write_text('unstaged')
 c=call(a,'ai_context',action='split')
 assert c['files']==['file 1','item']
 args=dict(confirm=True,author='Tester',email='test@example.invalid',expectedHead=first,expectedBranch=c['branch'],target=c['tree'],groups=[dict(summary='add',files=['file 1']),dict(summary='delete',files=['item'])])
 call(a,'compose',True,mode='read',**args)
 call(a,'compose',True,**dict(args,groups=args['groups'][:1]*2))
 git(a,'add','-A')
 call(a,'compose',True,**args)
 assert git(a,'rev-parse','HEAD')==first
 (a/'file 1').write_text('staged')
 git(a,'add','-A')
 (a/'file 1').write_text('unstaged')
 call(a,'compose',**args)
 assert git(a,'show','HEAD:file 1')=='staged'
 assert git(a,'show','HEAD^:item')=='first'
 assert (a/'file 1').read_text()=='unstaged'
 assert git(a,'rev-parse','HEAD^{tree}')==c['tree']
 print('PASS: staged-only split, duplicate and stale group refusal, original working tree')
""")
