import { http } from '@kit.NetworkKit';
import { Credentials } from './Credentials';

interface ChatMessage {role:string;content:string}
interface ChatReply {choices?:ChatChoice[]}
interface ChatChoice {message?:ChatMessage}
interface Options {
  confirm?:boolean;model?:string;save?:boolean;
  provider?:string; host?:string; account?:string; token?:string;
  action?:string; query?:string; page?:number; project?:string;
  merge?:boolean;number?:number; text?:string; comment?:number;
}
interface Profile {login?:string;username?:string}
interface Redirect {location?:string}
interface Route {plain?:boolean;url:string; method?:http.RequestMethod; body?:string}
interface Headers { 'User-Agent':string; Accept:string; Authorization?:string; 'Content-Type'?:string }

// Only named operations, never an arbitrary target supplied by web content.
export class Platform {
  static origin(o:Options):string {
    if(o.provider==='gitlab'||o.provider==='forgejo'){
      const h=o.host||'';
      if(!/^[a-z0-9][-a-z0-9]*(\.[a-z0-9][-a-z0-9]*)*\.[a-z]{2,}(:[0-9]{1,5})?$/.test(h)||h.length>253){throw new Error('invalid host');}
      return 'https://'+h;
    }
    if(o.provider==='github'&&o.host==='github.com'){return 'https://github.com';}
    throw new Error('unknown provider');
  }
  static async token(o:Options):Promise<string>{
    if(!o.account){return '';}
    const secret=await Credentials.read(Platform.origin(o),o.account,false,'platform-v1'+(o.provider==='github'?'':'-'+o.provider));
    if(!secret){throw new Error('missing credentials');}
    return secret;
  }
  static lab(o:Options,base:string,limit:string,q:string):Route {
    const a=o.action;
    if(a==='repos'){return {url:base+'/projects?'+limit+'&order_by=last_activity_at&'+(q?'search='+q:o.account?'membership=true':'visibility=public')};}
    const repo=base+'/projects/'+encodeURIComponent(o.project||'');
    const id=o.number||0;
    if(a==='issues'||a==='pulls'){return {url:repo+(a==='issues'?'/issues':'/merge_requests')+'?state='+(o.query==='closed'?'closed':'opened')+'&'+limit};}
    if(a==='runs'){return {url:repo+'/pipelines?'+limit};}
    if(!Number.isSafeInteger(id)||id<1){throw new Error('bad id');}
    const pipe=repo+'/pipelines/'+id;
    if(a==='jobs'){return {url:pipe+'/jobs?'+limit};}
    if(a==='log'){return {url:repo+'/jobs/'+id+'/trace',plain:true};}
    const notes=repo+(o.merge?'/merge_requests/':'/issues/')+id+'/notes';
    if(a==='comments'){return {url:notes+'?sort=asc&'+limit};}
    if(!o.account){throw new Error('login required');}
    if(a==='rerun'||a==='cancel'){return {url:pipe+(a==='cancel'?'/cancel':'/retry'),method:http.RequestMethod.POST};}
    const message=JSON.stringify({body:(o.text||'').trim()});
    if(a==='reply'&&o.text?.trim()){return {url:notes,method:http.RequestMethod.POST,body:message};}
    if(o.comment&&Number.isSafeInteger(o.comment)&&o.comment>0){
      const target=notes+'/'+o.comment;
      if(a==='edit'&&o.text?.trim()){return {url:target,method:http.RequestMethod.PUT,body:message};}
      if(a==='delete'){return {url:target,method:http.RequestMethod.DELETE};}
    }
    throw new Error('unsupported operation');
  }
  static route(o:Options):Route {
    const forge=o.provider==='forgejo';
    const base=o.provider==='github'?'https://api.github.com':Platform.origin(o)+(forge?'/api/v1':'/api/v4');
    const page=Math.max(1,Math.min(1000,Math.floor(o.page||1)));
    const limit=(forge?'limit=30&page=':'per_page=30&page=')+page;
    const q=encodeURIComponent((o.query||'').trim());
    if(o.action==='login'){return {url:base+'/user'};}
    if(o.action!=='repos'&&o.action!=='notifications'&&!/^[-A-Za-z0-9_.]+(\/[-A-Za-z0-9_.]+)+$/.test(o.project||'')){throw new Error('project required');}
    if(o.provider==='gitlab'){return Platform.lab(o,base,limit,q);}
    if(o.action==='repos'){
      if(forge){return {url:base+(q||!o.account?'/repos/search?q='+q+'&':'/user/repos?')+limit};}
      if(q){return {url:base+'/search/repositories?q='+q+'&'+limit};}
      return {url:base+(o.account?'/user/repos?sort=updated&':'/repositories?')+limit};
    }
    if(o.action==='notifications'&&o.provider==='github'&&o.account){return {url:base+'/notifications?'+limit};}
    const project=o.project||'';
    if(!/^[-A-Za-z0-9_.]+(\/[-A-Za-z0-9_.]+)+$/.test(project)||/(^|\/)\.{1,2}(\/|$)/.test(project)){throw new Error('bad project');}
    const repo=base+'/repos/'+project;
    const list='?state='+(o.query==='closed'?'closed':'open')+'&'+limit;
    const id=o.number||0;
    const a=o.action;
    if(a==='issues'||a==='pulls'){return {url:repo+'/'+a+list};}
    if(a==='runs'){return {url:repo+'/actions/runs?'+limit};}
    if(!Number.isSafeInteger(id)||id<1){throw new Error('bad number');}
    const run=repo+'/actions/runs/'+id;
    if(a==='jobs'){return {url:run+'/jobs?'+limit};}
    if(a==='log'){return {url:repo+'/actions/jobs/'+id+'/logs',plain:true};}
    const comments=repo+'/issues/'+id+'/comments';
    if(a==='comments'){return {url:comments+'?'+limit};}
    if(!o.account){throw new Error('login required');}
    if(a==='rerun'||a==='cancel'){return {url:run+'/'+a,method:http.RequestMethod.POST};}
    const message=JSON.stringify({body:(o.text||'').trim()});
    if(a==='reply'&&o.text?.trim()){return {url:comments,method:http.RequestMethod.POST,body:message};}
    if(o.comment&&Number.isSafeInteger(o.comment)&&o.comment>0){
      const target=repo+'/issues/comments/'+o.comment;
      if(a==='edit'&&o.text?.trim()){return {url:target,method:http.RequestMethod.PATCH,body:message};}
      if(a==='delete'){return {url:target,method:http.RequestMethod.DELETE};}
    }
    throw new Error('unsupported');
  }
  static async request(route:Route,token:string):Promise<string>{
    const client=http.createHttp();
    const header:Headers={'User-Agent':'Gitilla-Harmony','Accept':'application/json','Content-Type':'application/json'};
    if(token){header.Authorization=(route.url.indexOf('/api/v1/')>0&&!route.url.startsWith('https://openrouter.ai/')?'token ':'Bearer ')+token;}
    try{
      const response=await client.request(route.url,{method:route.method||http.RequestMethod.GET,header:header,
        maxRedirects:0,usingCache:false,maxLimit:4194304,connectTimeout:10000,readTimeout:route.url.endsWith('/chat/completions')?120000:25000,
        expectDataType:http.HttpDataType.STRING,extraData:route.body});
      const status=response.responseCode;
      if(status===302&&route.plain&&route.url.startsWith('https://api.github.com/')){
        const loc=(response.header as Redirect).location||'';
        if(/^https:\/\/[-a-zA-Z0-9.]+\.blob\.core\.windows\.net\//.test(loc)){
          return await Platform.request({url:loc,plain:true},'');
        }
      }
      if(status<200||status>=300){throw new Error('HTTP '+status);}
      if(route.plain){return JSON.stringify(response.result as string);}
      return (response.result as string)||'null';
    }finally{client.destroy();}
  }
  static async assist(o:Options):Promise<string>{
    const router=o.provider==='openrouter';
    const deep=o.provider==='deepseek';
    if(!router&&!deep&&o.provider!=='zen'){throw new Error('unknown AI service');}
    const origin=router?'https://openrouter.ai':deep?'https://api.deepseek.com':'https://opencode.ai';
    const endpoint=router?'/api/v1/chat/completions':deep?'/chat/completions':'/inference/openai/v1/chat/completions';
    const scope='ai-v1';
    if(o.action==='forget'){
      await Credentials.forget(origin,'model',scope);
      return '{"data":true}';
    }
    if(o.action==='status'){
      const saved=await Credentials.read(origin,'model',true,scope);
      return JSON.stringify({data:!!saved});
    }
    const model=o.model||'';
    const content=o.text||'';
    const valid=router?/^[-a-zA-Z0-9_.]+\/[-a-zA-Z0-9_.:]+$/.test(model):/^[a-zA-Z0-9][-a-zA-Z0-9_.:]*$/.test(model);
    if(!valid||model.length>160){return '{"error":"请检查所选供应商的模型 ID"}';}
    if(o.action!=='generate'||o.confirm!==true||!content||content.length>80000){throw new Error('bad request');}
    let key=(o.token||'').trim();
    if(!key){key=await Credentials.read(origin,'model',false,scope);}
    if(!key){return '{"error":"请填写所选供应商的 API 密钥"}';}
    const message:ChatMessage={role:'user',content:content};
    const route:Route={url:origin+endpoint,method:http.RequestMethod.POST,
      body:JSON.stringify({model:model,messages:[message],max_tokens:3000})};
    const result=JSON.parse(await Platform.request(route,key)) as ChatReply;
    const text=result.choices?.[0]?.message?.content;
    if(typeof text!=='string'||!text.trim()){throw new Error('empty response');}
    if(o.save&&o.token){await Credentials.save(origin,'model',key,scope);}
    return JSON.stringify({data:text});
  }
  static async run(raw:string):Promise<string>{
    try{
      const o=JSON.parse(raw) as Options;
      if(o.provider==='openrouter'||o.provider==='deepseek'||o.provider==='zen'){return await Platform.assist(o);}
      const origin=Platform.origin(o);
      if(o.action==='logout'&&o.account){
        await Credentials.forget(origin,o.account,'platform-v1'+(o.provider==='github'?'':'-'+o.provider));
        return '{"data":true}';
      }
      const login=o.action==='login';
      const token=login?(o.token||'').trim():await Platform.token(o);
      if(login&&!token){return '{"error":"请输入访问令牌"}';}
      const result=await Platform.request(Platform.route(o),token);
      if(login){
        const profile=JSON.parse(result) as Profile;
        const name=profile.login||profile.username;
        if(!name){throw new Error('invalid user');}
        await Credentials.save(origin,name,token,'platform-v1'+(o.provider==='github'?'':'-'+o.provider));
        return JSON.stringify({data:name});
      }
      return '{"data":'+result+'}';
    }catch(e){
      const status=(e as Error).message||'';
      return JSON.stringify({error:/^HTTP [0-9]{3}$/.test(status)?status+' · 请检查账号权限、项目或访问频率':'请求失败，请检查网络、服务地址和系统凭据'});
    }
  }
}
