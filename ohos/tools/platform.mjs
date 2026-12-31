import { stripTypeScriptTypes } from "node:module";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const src=readFileSync('harmony/entry/src/main/ets/pages/Platform.ets','utf8')
const code=stripTypeScriptTypes(src.replace(/^import .*$/gm,'').replace('export class Platform','class Platform'))
const vault=new Map(),calls=[]
let status=200,response={login:'fixture'}
const Platform=Function('http','Credentials',code+';return Platform')({
 RequestMethod:{GET:'GET',POST:'POST',PATCH:'PATCH',DELETE:'DELETE'}, HttpDataType:{STRING:'string'},
 createHttp:()=>({destroy(){},async request(url,opt){
 assert.equal(opt.maxRedirects,0); assert.equal(opt.usingCache,false)
 calls.push({url,...opt})
 return {responseCode:status,result:JSON.stringify(response),header:{}}
 }})
},{save:(a,b,t,n)=>vault.set([a,b,n].join(),t),read:(a,b,_,n)=>vault.get([a,b,n].join()),forget:(a,b,n)=>vault.delete([a,b,n].join())})
const run=async(action,opt={})=>JSON.parse(await Platform.run(JSON.stringify({action,provider:'github',host:'github.com',...opt})))
status=302
assert.ok((await run('login',{token:'fixture-key'})).error)
assert.equal(vault.size,0)
status=200
assert.equal((await run('login',{token:'fixture-key'})).data,'fixture')
response=[]
await run('repos',{account:'fixture',query:'a&b'})
assert.equal(calls.at(-1).header.Authorization,'Bearer fixture-key')
assert.match(calls.at(-1).url,/q=a%26b&/)
const before=calls.length
assert.ok((await run('arbitrary')).error)
assert.equal(calls.length,before)
await run('logout',{account:'fixture'})
assert.equal(vault.size,0)
console.log('PASS: host routing, validation, redirect refusal, scoped tokens and removal')
