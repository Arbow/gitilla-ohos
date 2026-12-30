import { fileIo as fs, picker, fileUri, fileShare } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { webview } from '@kit.ArkWeb';
import { preferences } from '@kit.ArkData';
import { hilog } from '@kit.PerformanceAnalysisKit';
import entry from 'libentry.so';

interface Workspace { paths: string[]; saved: boolean }
interface Action { op: string; path?: string }
class Host {
  private context: common.UIAbilityContext;
  private prefs: preferences.Preferences;
  private repositories: string[] = [];
  private readonly access: number = fileShare.OperationMode.READ_MODE | fileShare.OperationMode.WRITE_MODE;
  private results: Map<number, string> = new Map();
  private pending: number = 0;
  private next: number = 0;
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
  private async choose(op: string): Promise<string> {
    if (this.choosing || this.pending > 1) { return '{"error":"请等待当前操作结束"}'; }
    this.choosing = true;
    try {
      const last = this.prefs.getSync('uri', '') as string;
      let uri = last;
      let saved = false;
      if (op === 'boot' && uri && this.prefs.getSync('access', 0) === this.access) {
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
            if (fs.lstatSync(candidate).isDirectory() && fs.accessSync(candidate + '/.git') && fs.lstatSync(candidate + '/.git').isDirectory()) { paths.push(candidate); }
          } catch {}
        }
      }
      if (!paths.length) { return '{"error":"未发现仓库，请选择仓库根目录或它的上一级目录"}'; }
      if (!saved) {
        try {
          const policy: fileShare.PolicyInfo = { uri: uri, operationMode: this.access };
          await fileShare.persistPermission([policy]);
          this.prefs.putSync('uri', uri);
          this.prefs.putSync('access', this.access);
          await this.prefs.flush();
          saved = true;
          if (last && last !== uri) {
            await fileShare.revokePermission([{ uri: last, operationMode: this.access }]);
          }
        } catch {}
      }
      this.repositories = paths.sort();
      const workspace: Workspace = { paths: this.repositories, saved: saved };
      return JSON.stringify({ data: workspace });
    } finally { this.choosing = false; }
  }
  private async dispatch(body: string): Promise<string> {
    const action = JSON.parse(body) as Action;
    const path = action.path || '';
    if (['boot','choose'].indexOf(action.op) !== -1) { return await this.choose(action.op); }
    if (this.choosing || this.repositories.indexOf(path) === -1) { return '{"error":"请先授权工作区"}'; }
    const sync = ['fetch','pull','push'].indexOf(action.op) !== -1;
    return await entry.request(path, sync ? 'network' : 'workspace', this.context.filesDir, body);
  }
  start(body: string): number {
    if (this.pending + this.results.size >= 12 || body.length > 65536) { return -1; }
    const id = ++this.next;
    this.pending++;
    this.dispatch(body).then((result: string) => {
      this.results.set(id, result);
    }).catch(() => {
      this.results.set(id, '{"error":"操作未完成，请检查目录授权并重试"}');
    }).finally(() => { this.pending--; });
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
