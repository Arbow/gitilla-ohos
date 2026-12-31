import { fileIo as fs, picker, fileUri, fileShare } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { webview } from '@kit.ArkWeb';
import { preferences } from '@kit.ArkData';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { Credentials } from './Credentials';
import { Platform } from './Platform';
import { Tray } from './Tray';
import entry from 'libentry.so';

interface Workspace { recent: string[]; paths: string[]; saved: boolean; parent: string }
interface Action {
  id?: number; cols?: number; rows?: number; data?: string;
  op: string; path?: string; username?: string; url?: string; token?: string;
  workspaceRoot?: string;
  journal?: string; action?: string;
  provider?:string;host?:string;account?:string;project?:string;
  saveKey?:boolean; reuseKey?:boolean;
  sshKey?: string; fingerprint?: string;
  useSaved?: boolean; saveToken?: boolean; folder?: string
}
interface Reply { journal?: string; data?: string; error?: string; warning?: string }
class Host {
  onTray: (enabled:boolean)=>void = (enabled:boolean):void=>{};
  trayEnabled():boolean {return this.prefs.getSync('tray',false)===true;}
  private context: common.UIAbilityContext;
  private prefs: preferences.Preferences;
  private journals: Map<string,string> = new Map();
  private recording: Set<string> = new Set();
  private repositories: string[] = [];
  private readonly access: number = fileShare.OperationMode.READ_MODE | fileShare.OperationMode.WRITE_MODE;
  private results: Map<number, string> = new Map();
  private pending: number = 0;
  private polling: number = 0;
  private next: number = 0;
  private parent: string = '';
  private job: string = '';
  private choosing: boolean = false;
  constructor(context: common.UIAbilityContext) {
    this.context = context;
    this.prefs = preferences.getPreferencesSync(context, { name: 'workspace' });
  }
  private folder(uri: string): string {
    const root = new fileUri.FileUri(uri).path.replace(/\/$/, '');
    if (!root.startsWith('/') || !fs.statSync(root).isDirectory()) { throw new Error('无法读取工作区'); }
    return root;
  }
  private async select(uri: string): Promise<string> {
    const dialog = new picker.DocumentViewPicker(this.context);
    const selected = await dialog.select({ maxSelectNumber: 1, selectMode: picker.DocumentSelectMode.FOLDER,
      defaultFilePathUri: uri, authMode: true });
    return selected[0] || '';
  }
  private recent(): string[] {
    return (this.prefs.getSync('recent', []) as string[]);
  }
  private async choose(op: string, requested:string): Promise<string> {
    if (this.choosing || this.pending - this.polling > 1) { return '{"error":"请等待当前操作结束"}'; }
    this.choosing = true;
    try {
      let last = this.prefs.getSync('uri', '') as string;
      let uri = last;
      if (op === 'switch_space') {
        uri = this.recent().find((v:string)=>new fileUri.FileUri(v).path===requested) || '';
        last=uri; if (!uri) { return '{"error":"工作区已移除，请重新选择"}'; }
      }
      let saved = false;
      if ((op === 'boot'||op === 'switch_space') && uri && this.prefs.getSync('access', 0) === this.access) {
        try {
          await fileShare.activatePermission([{ uri: uri, operationMode: this.access }]);
          this.folder(uri);
          saved = true;
        } catch { uri = ''; }
      }
      if (!saved) {
        uri = await this.select(last || 'file://docs/storage/Users/currentUser/workspace');
        if (!uri) { return '{"data":null}'; }
      }
      const root = this.folder(uri);
      let paths: string[] = [];
      if (fs.accessSync(root + '/.git') && fs.lstatSync(root + '/.git').isDirectory()) {
        paths.push(root);
      } else {
        const names = await fs.listFile(root);
        for (const name of names) {
          if (name.startsWith('.') || name === 'node_modules') { continue; }
          const candidate = root + '/' + name;
          try {
            if (!fs.lstatSync(candidate).isDirectory() || !fs.accessSync(candidate + '/.git')) { continue; }
            const marker = fs.lstatSync(candidate + '/.git');
            if (marker.isDirectory()) { paths.push(candidate); }
            else if (marker.isFile()) {
              const check: Action = { op: 'tree_check', workspaceRoot: root };
              const raw: string = await entry.request(candidate,'read',this.context.filesDir,JSON.stringify(check));
              if (!(JSON.parse(raw) as Reply).error) { paths.push(candidate); }
            }
          } catch {}
        }
      }
      this.parent = paths.indexOf(root) === -1 ? root : '';
      if (!saved) {
        try {
          const policy: fileShare.PolicyInfo = { uri: uri, operationMode: this.access };
          await fileShare.persistPermission([policy]);
          this.prefs.putSync('uri', uri);
          this.prefs.putSync('access', this.access);
          await this.prefs.flush();
          saved = true;

        } catch {}
      }
      if (saved) {
        const list = [uri,...this.recent().filter((v:string)=>v!==uri)];
        this.prefs.putSync('recent',list);
        this.prefs.putSync('uri',uri);
        await this.prefs.flush();
      }
      // Close any live shells that are leaving the authorized workspace.
      if (this.repositories.some((previous: string) => paths.indexOf(previous) === -1)) {
        await entry.request('', 'terminal_shutdown 0 80 24', '', '');
      }
      for (const previous of this.repositories) {
        if (!paths.includes(previous)) { this.journals.delete(previous); }
      }
      this.repositories = paths.sort();
      const workspace: Workspace = { recent:this.recent().map((v:string)=>new fileUri.FileUri(v).path),paths: this.repositories, saved: saved, parent: this.parent };
      return JSON.stringify({ data: workspace });
    } finally { this.choosing = false; }
  }
  private async dispatch(body: string, action: Action): Promise<string> {
    if(action.op==='tray'){
      if(action.action==='enable'||action.action==='disable'){
        this.prefs.putSync('tray',action.action==='enable');
        await this.prefs.flush();
        this.onTray(this.trayEnabled());
      }
      return JSON.stringify({data:this.trayEnabled()});
    }
    // Web content cannot supply or retrieve a serialized undo stack.
    if(action.op==='platform'){return await Platform.run(body);}
    action.journal = undefined;
    action.workspaceRoot = this.parent;
    const path = action.path || '';
    if (['boot','choose','switch_space'].includes(action.op)) { return await this.choose(action.op,path); }
    if (action.op==='forget_space') {
      const uri=this.recent().find((v:string)=>new fileUri.FileUri(v).path===path);
      if (!uri || uri===this.prefs.getSync('uri','')) { return '{"error":"请先切换到另一个工作区"}'; }
      await fileShare.revokePermission([{uri:uri,operationMode:this.access}]);
      this.prefs.putSync('recent',this.recent().filter((v:string)=>v!==uri));
      await this.prefs.flush();
      return '{"data":true}';
    }
    if (this.choosing && action.op !== 'terminal_read' && action.op !== 'terminal_close') { return '{"error":"正在选择工作区"}'; }
    if (action.op === 'clone_progress' || action.op === 'clone_cancel') {
      if (!this.job) { return '{"data":0}'; }
      if (action.op === 'clone_cancel') {
        const stop = fs.openSync(this.job+'/cancel',fs.OpenMode.CREATE|fs.OpenMode.WRITE_ONLY);
        fs.closeSync(stop);
        return '{"data":true}';
      }
      try { return JSON.stringify({data:Number(fs.readTextSync(this.job+'/percent')) || 0}); }
      catch { return '{"data":0}'; }
    }
    const url = action.url || '';
    const keyRef = 'key:'+url;
    const secretRef = 'https://ssh.invalid/'+encodeURIComponent(url);
    if (action.op==='key_status'||action.op==='forget_key') {
      const uri=this.prefs.getSync(keyRef,'') as string;
      if (action.op==='key_status') {return JSON.stringify({data:!!uri});}
      // Missing assets and expired picker grants are independent. Do not
      // discard the recovery handle if the actual secret failed to delete.
      await Credentials.forget(secretRef,'ssh');
      let uncertain = false;
      if(uri) {
        const shared=this.prefs.getAllSync();
        if(!Object.keys(shared).some((k:string)=>k.startsWith('key:')&&k!==keyRef&&this.prefs.getSync(k,'')===uri)){
          const grant: fileShare.PolicyInfo = { uri:uri, operationMode:fileShare.OperationMode.READ_MODE };
          try { await fileShare.revokePermission([grant]); }
          catch {
            try { uncertain = (await fileShare.checkPersistentPermission([grant]))[0] !== false; }
            catch { uncertain = true; }
          }
        }
        this.prefs.deleteSync(keyRef);
        await this.prefs.flush();
      }
      if (uncertain) { return '{"data":true,"warning":"已移除私钥记录和口令，无法确认旧文件授权已撤销，请在系统设置中检查。"}'; }
      return '{"data":true}';
    }
    const user = action.username || '';
    if (action.op === 'credential_status' || action.op === 'credential_forget') {
      try {
        if (action.op === 'credential_forget') {
          await Credentials.forget(url,user);
          return '{"data":false}';
        }
        return JSON.stringify({data:!!(await Credentials.read(url,user,true))});
      } catch { return '{"error":"系统凭据不可用，请检查解锁状态"}'; }
    }
    const create = action.op === 'init' || action.op === 'clone';
    if (create ? (!this.parent || path !== this.parent || !!this.job) : this.repositories.indexOf(path) === -1) {
      return '{"error":"请先授权有效的工作区"}';
    }
    if (['terminal_open','terminal_read','terminal_write','terminal_resize','terminal_close'].indexOf(action.op) !== -1) {
      const id = action.id || 0;
      const cols = action.cols || 80;
      const rows = action.rows || 24;
      if (!Number.isSafeInteger(id) || !Number.isSafeInteger(cols) || !Number.isSafeInteger(rows) ||
        (action.op !== 'terminal_open' && id < 1)) { return '{"error":"无效终端请求"}'; }
      const home = this.context.filesDir + '/shell';
      if (action.op === 'terminal_open' && !fs.accessSync(home)) { fs.mkdirSync(home, true); }
      return await entry.request(path, action.op + ' ' + id + ' ' + cols + ' ' + rows, home,
        action.op === 'terminal_write' ? action.data || '' : '');
    }
    const sync = ['fetch','pull','push','clone','tag_push','tag_remote_delete','remote_branch_delete'].indexOf(action.op) !== -1;
    const job = create ? this.context.filesDir + '/git-job-' + Date.now().toString() : '';
    if (create) { fs.mkdirSync(job); this.job = job; }
    const ssh = sync && (url.startsWith('ssh://') || /^[^/:@]+@[^/:@]+:/.test(url));
    action.sshKey = '';
    const state = action.op === 'repository_undo_state';
    if (state && !this.journals.has(path)) { return '{"data":{"undo":null,"redo":null}}'; }
    const record = ['repository_reword','repository_squash','stash_remove_file','commit','amend','undo_commit','branch_create','branch_switch','branch_checkout',
      'checkout_detached','branch_rename','branch_delete','delete_locals','tag_create','tag_delete',
      'compose','stash_save','stash_drop','pull','merge_ff','reset','discard','repository_undo'].includes(action.op) ||
      (action.op === 'repository_commit_operation' && action.action !== 'status');
    if (record && this.recording.has(path)) { return '{"error":"请等待上一个操作结束"}'; }
    if (record) { this.recording.add(path); }
    if (state || record) { action.journal = this.journals.get(path) || ''; }
    let selectedKey = '';
    const save = sync && !ssh && !!action.token && !!action.saveToken;
    try {
      if (sync && action.account && action.project) {
        if(url!==Platform.origin({host:action.host,provider:action.provider})+'/'+action.project+'.git'||!/^[-A-Za-z0-9_.]+(\/[-A-Za-z0-9_.]+)+$/.test(action.project)){return '{"error":"地址与账号不匹配"}';}
        action.token=await Platform.token({host:action.host,provider:action.provider,account:action.account});
        action.username=action.account;
      }
      if (ssh && action.fingerprint) {
        try {
          if(action.reuseKey) {
            selectedKey=this.prefs.getSync(keyRef,'') as string;
            if(selectedKey){
              await fileShare.activatePermission([{uri:selectedKey,operationMode:fileShare.OperationMode.READ_MODE}]);
              if(!action.token) { action.token=(await Credentials.read(secretRef,'ssh',false)).slice(1); }
            }
          }
          if(!selectedKey){
            const dialog = new picker.DocumentViewPicker(this.context);
            const files = await dialog.select({ maxSelectNumber: 1, selectMode: picker.DocumentSelectMode.FILE });
            if (!files[0]) { return '{"error":"已取消选择 SSH 私钥"}'; }
            selectedKey=files[0];
          }
          const keyFile = new fileUri.FileUri(selectedKey).path;
          const stat = fs.lstatSync(keyFile);
          if (!stat.isFile() || stat.size > 65536) { return '{"error":"请选择小于 64 KiB 的私钥文件"}'; }
          action.sshKey = fs.readTextSync(keyFile, { length: 65536 });
          if (!action.sshKey.startsWith('-----BEGIN ') || !action.sshKey.includes('PRIVATE KEY-----')) {
            return '{"error":"请选择 OpenSSH 或 PEM 私钥文件"}';
          }
        } catch { return '{"error":"无法读取 SSH 私钥，操作已取消"}'; }
      }
      if (sync && !ssh && action.useSaved && !action.token) {
        try { action.token = await Credentials.read(url,user,false); }
        catch { return '{"error":"系统凭据读取失败，请解锁或手动输入令牌"}'; }
        if (!action.token) { return '{"error":"未找到对应凭据，请重新输入令牌"}'; }
      }
      const mode = create ? 'create' : sync ? 'network' : 'workspace';
      let raw: string = await entry.request(path,mode,job || this.context.filesDir,JSON.stringify(action));
      if (record || state) {
        const reply = JSON.parse(raw) as Reply;
        if (record && reply.journal !== undefined) {
          if (reply.journal) { this.journals.set(path,reply.journal); }
          else { this.journals.delete(path); reply.warning = '撤销记录过大，已清空此仓库的历史。'; }
        }
        reply.journal = undefined;
        raw = JSON.stringify(reply);
      }
      if (action.op === 'tree_add' || action.op === 'tree_remove') {
        const tree = JSON.parse(raw) as Reply;
        if (tree.error) { return raw; }
        const target = this.parent + '/' + action.folder;
        if (!this.parent || tree.data !== target) { return '{"error":"工作树目录校验失败"}'; }
        this.repositories = this.repositories.filter((p: string) => p !== target);
        this.journals.delete(target);
        if (action.op === 'tree_add') { this.repositories.push(target); }
        return raw;
      }
      const persistKey = ssh && action.saveKey && !!selectedKey;
      if (!create && !save && !persistKey) { return raw; }
      const result = JSON.parse(raw) as Reply;
      if (result.error) { return raw; }
      if (create) {
        if (!result.data || result.data !== action.folder || result.data.includes('/')) { return '{"error":"新目录校验失败"}'; }
        const root = path + '/' + result.data;
        this.repositories.push(root);
        this.repositories.sort();
        result.data = root;
      }
      if (persistKey) {
        try {
          await fileShare.persistPermission([{uri:selectedKey,operationMode:fileShare.OperationMode.READ_MODE}]);
          await Credentials.save(secretRef,'ssh','!'+(action.token||''));
          this.prefs.putSync(keyRef,selectedKey);
          await this.prefs.flush();
        } catch {result.warning='操作成功，系统未能保存私钥授权或口令。';}
      }
      if (save) {
        try { await Credentials.save(url,user,action.token || ''); }
        catch { result.warning = 'Git 操作已完成，令牌未能存入系统，请检查锁屏设置。'; }
      }
      return JSON.stringify(result);
    } finally {
      if (record) { this.recording.delete(path); }
      action.token = '';
      action.sshKey = '';
      if (create) {
        this.job = '';
        try { fs.rmdirSync(job); } catch {}
      }
    }
  }
  start(body: string): number {
    if (this.pending + this.results.size >= 12 || body.length > 24 * 1024 * 1024) { return -1; }
    const id = ++this.next;
    let action: Action;
    try { action = JSON.parse(body) as Action; }
    catch {
      this.results.set(id, '{"error":"无效请求"}');
      return id;
    }
    const poll = action?.op === 'terminal_read' || action?.op === 'terminal_close';
    this.pending++;
    if (poll) { this.polling++; }
    this.dispatch(body, action).then((result: string) => {
      this.results.set(id, result);
    }).catch(() => {
      this.results.set(id, '{"error":"操作未完成，请检查目录授权并重试"}');
    }).finally(() => {
      this.pending--;
      if (poll) { this.polling--; }
    });
    return id;
  }
  // Keep individual synchronous ArkWeb bridge calls small even for large diffs.
  poll(id: number, offset: number): string {
    const data = this.results.get(id);
    if (data === undefined) { return ''; }
    let end = Math.min(data.length, offset + 48000);
    if (end < data.length && data.charCodeAt(end-1) >= 0xd800 && data.charCodeAt(end-1) <= 0xdbff) { end--; }
    const done = end === data.length;
    if (done) { this.results.delete(id); }
    return (done ? '!' : '+') + data.slice(offset, end);
  }
}
@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  private bridge: Host = new Host(getContext(this) as common.UIAbilityContext);
  private tray?: Tray;
  aboutToAppear(): void {
    this.bridge.onTray=(enabled:boolean):void=>{
      this.tray?.dispose();
      this.tray=undefined;
      if(enabled){
        const ui=this.getUIContext();
        this.tray=new Tray(ui.getHostContext() as common.UIAbilityContext,Math.round(ui.vp2px(24)));
        this.tray.start();
      }
    };
    this.bridge.onTray(this.bridge.trayEnabled());
  }
  aboutToDisappear(): void {
    this.tray?.dispose();
    this.tray=undefined;
    entry.request('', 'terminal_shutdown 0 80 24', '', '').catch(() => {});
  }
  build() {
    Column() {
    Web({ src: $rawfile('index.html'), controller: this.controller })
      .width('100%').height('100%')
      .javaScriptAccess(true).fileAccess(false).geolocationAccess(false).databaseAccess(false)
      .domStorageAccess(true).blockNetwork(true)
      .javaScriptProxy({ object: this.bridge, name: 'graphHost', methodList: ['start','poll'], controller: this.controller })
      .onLoadIntercept((event) => {
        if (!event) { return true; }
        return !event.data.getRequestUrl().toLowerCase().startsWith('resource://rawfile/');
      })
      .onConsole((event) => {
        if (event && /^port [a-z]+ [0-9]+$/.test(event.message.getMessage())) {
          hilog.info(0x0001, 'GraphPort', '%{public}s', event.message.getMessage());
        }
        return true;
      })
    }.width('100%').height('100%')
  }
}
