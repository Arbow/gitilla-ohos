import { common } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { emitter } from '@kit.BasicServicesKit';
import { statusBarManager } from '@kit.DeskTopExtensionKit';
import { image } from '@kit.ImageKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

interface MenuEvent { menuCode?: string }

// One tray per main page. The original system close action remains in
// effect until both the status icon and its restore handlers are ready.
export class Tray {
  private context: common.UIAbilityContext;
  private main?: window.Window;
  private pixels: number;
  private added: boolean = false;
  private disposed: boolean = false;
  private hiding: boolean = false;
  private exiting: boolean = false;
  private maps: image.PixelMap[] = [];

  constructor(context: common.UIAbilityContext, pixels: number) {
    this.context = context;
    this.pixels = pixels;
  }

  private async icon(): Promise<image.PixelMap> {
    const bytes = this.context.resourceManager.getMediaContentSync($r('app.media.gitilla_harmony').id);
    const source = image.createImageSource(bytes.buffer);
    try {
      return await source.createPixelMap({ desiredSize: { width: this.pixels, height: this.pixels } });
    } finally {
      source.release().catch(() => {});
    }
  }

  private onClose = async (): Promise<boolean> => {
    if (!this.added || this.disposed || this.exiting) { return false; }
    if (this.hiding) { return true; }
    this.hiding = true;
    try {
      if (this.disposed || !this.added) { return false; }
      await this.context.hideAbility();
      hilog.info(0x0001, 'Gitilla', 'Tray hidden');
      return true;
    } catch {
      hilog.warn(0x0001, 'Gitilla', 'Tray hide unavailable; using normal close');
      return false;
    } finally {
      this.hiding = false;
    }
  };

  private show = (): void => {
    if (!this.added || this.disposed || this.exiting) { return; }
    this.context.showAbility().then(() => {
      hilog.info(0x0001, 'Gitilla', 'Tray restored');
    }).catch(() => {
      hilog.warn(0x0001, 'Gitilla', 'Tray restore failed');
    });
  };

  private onMenu = (event: emitter.EventData): void => {
    if (this.disposed || this.exiting || !this.added) { return; }
    const code = (event.data as MenuEvent)?.menuCode ?? (event as MenuEvent).menuCode;
    if (code === 'open') {
      this.show();
    } else if (code === 'quit') {
      this.exiting = true;
      hilog.info(0x0001, 'Gitilla', 'Tray exiting');
      this.context.terminateSelf().catch(() => {
        this.exiting = false;
        this.show();
      });
    }
  };

  private menu(title: string, code: string): statusBarManager.StatusBarMenuItem {
    return { title: title, menuCode: code,
      menuAction: { abilityName: 'EntryAbility', moduleName: 'entry', notifyOnly: true } };
  }

  async start(): Promise<void> {
    if (!canIUse('SystemCapability.PCService.StatusBarManager') || this.disposed || this.main) { return; }
    try {
      this.main = this.context.windowStage.getMainWindowSync();
      for(let i=0;i<2;i++) {
        const map = await this.icon();
        if (this.disposed) {
          map.release().catch(() => {});
          return;
        }
        this.maps.push(map);
      }
      const item: statusBarManager.StatusBarItem = {
        icons: { white: this.maps[0], black: this.maps[1] },
        hoverTips: 'Gitilla',
        quickOperation: { title: 'Gitilla', abilityName: '', moduleName: 'entry', height: 100 },
        statusBarGroupMenu: [
          [this.menu('打开Gitilla', 'open')],
          [this.menu('退出Gitilla', 'quit')]
        ]
      };
      statusBarManager.addToStatusBar(this.context, item, (err) => {
        if (err) {
          hilog.warn(0x0001, 'Gitilla', 'Tray registration failed %{public}d', err.code);
          this.dispose();
          return;
        }
        this.added = true;
        if (this.disposed) { this.removeIcon(); return; }
        try {
          statusBarManager.on('statusBarIconClick', this.show);
          statusBarManager.on('rightMenuClick', this.onMenu);
          this.main?.on('windowWillClose', this.onClose);
          hilog.info(0x0001, 'Gitilla', 'Tray ready');
        } catch {
          this.dispose();
          hilog.warn(0x0001, 'Gitilla', 'Tray event registration failed');
        }
      });
    } catch {
      this.dispose();
      hilog.warn(0x0001, 'Gitilla', 'Tray unavailable');
    }
  }

  private removeIcon(): void {
    if (!this.added) { return; }
    this.added = false;
    try { statusBarManager.removeFromStatusBar(this.context); } catch {}
  }

  dispose(): void {
    if (this.disposed) { return; }
    this.disposed = true;
    if (this.added) {
      try { this.main?.off('windowWillClose', this.onClose); } catch {}
      try { statusBarManager.off('statusBarIconClick', this.show); } catch {}
      try { statusBarManager.off('rightMenuClick', this.onMenu); } catch {}
      this.removeIcon();
    }
    this.maps.forEach((map: image.PixelMap) => { map.release().catch(() => {}); });
    this.maps = [];
    this.main = undefined;
  }
}
