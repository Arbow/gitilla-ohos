import asset from '@ohos.security.asset';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';

// The host only exposes existence and deletion to ArkWeb. The stored secret
// is used in the native request, never returned to the page.
export class Credentials {
  private static async key(url: string, user: string, namespace:string): Promise<asset.AssetMap> {
    if (!url.startsWith('https://') || /[?#@\s]/.test(url)) { throw new Error('invalid address'); }
    const bytes = new util.TextEncoder().encodeInto(JSON.stringify([namespace,url,user.trim()]));
    const hash = cryptoFramework.createMd('SHA256');
    await hash.update({data:bytes});
    const attrs: asset.AssetMap = new Map();
    attrs.set(asset.Tag.ALIAS,(await hash.digest()).data);
    return attrs;
  }
  static async save(url: string, user: string, token: string, namespace:string='https-v1'): Promise<void> {
    if (!token) { throw new Error('empty token'); }
    const attrs = await Credentials.key(url,user,namespace);
    const bytes = new util.TextEncoder().encodeInto(token);
    attrs.set(asset.Tag.SECRET,bytes);
    attrs.set(asset.Tag.ACCESSIBILITY,asset.Accessibility.DEVICE_UNLOCKED);
    attrs.set(asset.Tag.SYNC_TYPE,asset.SyncType.NEVER);
    attrs.set(asset.Tag.CONFLICT_RESOLUTION,asset.ConflictResolution.OVERWRITE);
    try { await asset.add(attrs); } finally { bytes.fill(0); }
  }
  static async read(url: string, user: string, statusOnly: boolean, namespace:string='https-v1'): Promise<string> {
    const attrs = await Credentials.key(url,user,namespace);
    attrs.set(asset.Tag.RETURN_TYPE,statusOnly ? asset.ReturnType.ATTRIBUTES : asset.ReturnType.ALL);
    try {
      const result = await asset.query(attrs);
      if (!result.length) { return ''; }
      if (statusOnly) { return 'saved'; }
      const secret = result[0].get(asset.Tag.SECRET) as Uint8Array;
      try { return util.TextDecoder.create('utf-8').decodeToString(secret); }
      finally { secret.fill(0); }
    } catch (e) {
      if ((e as BusinessError).code === asset.ErrorCode.NOT_FOUND) { return ''; }
      throw new Error('credential unavailable');
    }
  }
  static async forget(url: string, user: string, namespace:string='https-v1'): Promise<void> {
    const attrs = await Credentials.key(url,user,namespace);
    try { await asset.remove(attrs); }
    catch (e) {
      if ((e as BusinessError).code !== asset.ErrorCode.NOT_FOUND) { throw new Error('credential removal failed'); }
    }
  }
}
