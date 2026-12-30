import { localizeMessage } from "../../src/i18n";
declare const graphHost: { start(body: string): number; poll(id: number, offset: number): string };
export async function invoke<T>(op: string, args: object = {}): Promise<T> {
  const id = graphHost.start(JSON.stringify({ ...args, op }));
  if (id < 0) throw new Error("请求繁忙，请稍后重试");
  let data = "";
  for (;;) {
    const part = graphHost.poll(id, data.length);
    if (!part) {
      await new Promise((r) => setTimeout(r, 18));
      continue;
    }
    data += part.slice(1);
    if (part[0] === "!") break;
  }
  const value = JSON.parse(data);
  if (value.error) throw new Error(localizeMessage("en", value.error));
  if (value.warning) window.dispatchEvent(new CustomEvent("credential-warning", { detail: value.warning }));
  return value.data;
}
export async function openUrl() {
  /* Repository links cannot navigate the local ArkWeb host. */
}
type Item = { text?: string; checked?: boolean; enabled?: boolean; action?: () => void; items?: Item[] };
export class Menu {
  node = document.createElement("div");
  static async new({ items }: { items: Item[] }) {
    const menu = new Menu();
    menu.node.className = "port-menu";
    const add = (row: Item) => {
      if (row.items) {
        row.items.forEach(add);
        return;
      }
      if (!row.text || row.enabled === false || !row.action) return;
      const button = document.createElement("button");
      button.textContent = (row.checked ? "✓ " : "") + row.text;
      button.onclick = () => {
        void menu.close();
        row.action?.();
      };
      menu.node.appendChild(button);
    };
    items.forEach(add);
    return menu;
  }
  dismiss = (ev: Event) => {
    if (!this.node.contains(ev.target as Node)) void this.close();
  };
  async popup({ x, y }: { x: number; y: number }) {
    if (!this.node.childElementCount) return;
    document.body.appendChild(this.node);
    this.node.style.left = Math.max(0, Math.min(x, innerWidth - this.node.offsetWidth)) + "px";
    this.node.style.top = Math.max(0, Math.min(y, innerHeight - this.node.offsetHeight)) + "px";
    document.addEventListener("pointerdown", this.dismiss, true);
  }
  async close() {
    document.removeEventListener("pointerdown", this.dismiss, true);
    this.node.remove();
  }
}
