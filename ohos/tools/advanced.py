"""Safety and integration tests using only a new local bare repository."""
from pathlib import Path
exec((Path(__file__).parent/'sync.py').read_text().split(" call(a,'remote_remove')")[0]+"""
 lease=call(b,'lease_info')
 assert lease==third
 tip=commit(a,'after-preview')
 call(a,'push')
 call(b,'push',True,force=True,lease=lease,confirm=True)
 assert git(remote,'rev-parse','main')==tip
 call(b,'fetch')
 call(b,'push',force=True,lease=tip,confirm=True)
 assert git(remote,'rev-parse','main')==diverged
 git(a,'update-ref','refs/remotes/origin/gone',third)
 call(a,'fetch',prune=True)
 assert not git(a,'branch','-r','--list','origin/gone')
 preview=call(b,'repository_reword_preview',id=diverged)
 new=call(b,'repository_reword',id=diverged,expectedHead=preview['head'],summary='replacement',confirm=True)
 assert git(b,'log','-1','--format=%s')=='replacement'
 p=call(b,'repository_squash_preview',ids=[new['id']])
 call(b,'repository_squash',ids=[new['id']],summary='squashed',expectedHead=p['head'],confirm=True)
 assert git(b,'log','-1','--format=%s')=='squashed'
 print('PASS: force with lease, stale server refusal, prune, reword and squash')
""")
