"""Supply the path to the compiled test fixture as argv[1]."""
from pathlib import Path
import os,sys,json,tempfile,subprocess as sp
binary=Path(__file__).resolve().parents[1]/'core/target/release/graph'
os.environ.update(GIT_CONFIG_NOSYSTEM='1',GIT_CONFIG_GLOBAL='/dev/null')
with tempfile.TemporaryDirectory() as d:
 root=Path(d)
 src=root/'source'
 for k,password in [('host',''),('client','fixture')]:
  sp.check_call(['ssh-keygen','-q','-t','ed25519','-N',password,'-f',root/k])
 sp.check_call(['git','init','-q','-b','main',src])
 (src/'demo').write_text('test')
 sp.check_call(['git','-C',src,'add','.'])
 sp.check_call(['git','-C',src,'-c','user.name=QA','-c','user.email=qa@example.invalid','commit','-qm','fixture'])
 leaf=root/"leaf"
 sp.check_call(["git","clone","-q",src,leaf])
 oid=sp.check_output(["git","-C",src,"rev-parse","HEAD"],text=True).strip()
 (src/".gitmodules").write_text('[submodule "dep"]\n path = dep\n url = ../leaf.git\n')
 sp.check_call(["git","-C",src,"update-index","--add","--cacheinfo","160000",oid,"dep"])
 sp.check_call(["git","-C",src,"add",".gitmodules"])
 sp.check_call(["git","-C",src,"-c","user.name=QA","-c","user.email=qa@example.invalid","commit","-qm","submodule"])
 server=sp.Popen([sys.argv[1],root/'host',root/'client.pub',src,leaf],stdout=sp.PIPE,text=True)
 try:
  host,pin=server.stdout.readline().split()
  url='ssh://git@'+host+'/test.git'
  def clone(folder,fingerprint,secret):
   body=dict(op='clone',recursive=True,url=url,folder=folder,sshKey=(root/'client').read_text(),token=secret,fingerprint=fingerprint)
   return json.loads(sp.check_output([binary,root,'create',root],input=json.dumps(body).encode(),timeout=15))
  for attempt,fp in [('probe',''),('wrong','A'*43)]:
   out=clone(attempt,fp,'fixture')
   assert pin in out['error'],out
  assert 'error' in clone('invalid',pin,'bad')
  out=clone('valid',pin,'fixture')
  assert out==dict(data='valid'),out
  assert (root/'valid/dep/demo').read_text()=='test'
  for op in ['fetch','push','pull']:
   body=dict(op=op,remote='origin',url=url,sshKey=(root/'client').read_text(),token='fixture',fingerprint=pin,branch='main',target='publish' if op=='push' else 'main')
   out=json.loads(sp.check_output([binary,root/'valid','network',root],input=json.dumps(body).encode(),timeout=35))
   assert out.get('data')==True,out
  assert sp.check_output(['git','-C',src,'rev-parse','publish'])==sp.check_output(['git','-C',src,'rev-parse','main'])
  print('PASS: fingerprint probe, mismatch, wrong passphrase, encrypted SSH clone with relative gitlink, fetch, push and pull')
 finally:
  server.terminate()
  server.wait()
