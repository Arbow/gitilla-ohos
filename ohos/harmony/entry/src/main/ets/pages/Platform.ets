import { http } from '@kit.NetworkKit';
import { Credentials } from './Credentials';

interface Options {
  provider?:string; host?:string; account?:string; token?:string;
  action?:string; query?:string; page?:number; project?:string;
  number?:number; text?:string; comment?:number;
}
interface Profile {login?:string;username?:string}
interface Route {url:string; method?:http.RequestMethod; body?:string}
interface Headers { 'User-Agent':string; Accept:string; Authorization?:string; 'Content-Type'?:string }

// Only named operations, never an arbitrary target supplied by web content.
export class Platform {
  static origin(o:Options):string {
    if(o.provider==='github'){return 'https://github.com';}
    throw new Error('unknown provider');
  }
  static async token(o:Options):Promise<string>{
    if(!o.account){return '';}
    const secret=await Credentials.read(Platform.origin(o),o.account,false,'platform-v1');
    if(!secret){throw new Error('missing credentials');}
    return secret;
  }
  static route(o:Options):Route {
    const base='https://api.github.com';
    const page=Math.max(1,Math.min(1000,Math.floor(o.page||1)));
    const limit='per_page=30&page='+page;
    const q=encodeURIComponent((o.query||'').trim());
    if(o.action==='login'){return {url:base+'/user'};}
    if(o.action==='repos'){
      if(q){return {url:base+'/search/repositories?q='+q+'&'+limit};}
      return {url:base+(o.account?'/user/repos?sort=updated&':'/repositories?')+limit};
    }
    throw new Error('unsupported');
  }
  static async request(route:Route,token:string):Promise<string>{
    const client=http.createHttp();
    const header:Headers={'User-Agent':'Gitilla-Harmony','Accept':'application/json','Content-Type':'application/json'};
    if(token){header.Authorization='Bearer '+token;}
    try{
      const response=await client.request(route.url,{method:route.method||http.RequestMethod.GET,header:header,
        maxRedirects:0,usingCache:false,maxLimit:4194304,connectTimeout:10000,readTimeout:25000,
        expectDataType:http.HttpDataType.STRING,extraData:route.body});
      const status=response.responseCode;
      if(status<200||status>=300){throw new Error('HTTP '+status);}
      return (response.result as string)||'null';
    }finally{client.destroy();}
  }
  static async run(raw:string):Promise<string>{
    try{
      const o=JSON.parse(raw) as Options;
      const origin=Platform.origin(o);
      if(o.action==='logout'&&o.account){
        await Credentials.forget(origin,o.account,'platform-v1');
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
        await Credentials.save(origin,name,token,'platform-v1');
        return JSON.stringify({data:name});
      }
      return '{"data":'+result+'}';
    }catch(e){
      const status=(e as Error).message||'';
      return JSON.stringify({error:/^HTTP [0-9]{3}$/.test(status)?status+' · 请检查账号权限、项目或访问频率':'请求失败，请检查网络、服务地址和系统凭据'});
    }
  }
}
