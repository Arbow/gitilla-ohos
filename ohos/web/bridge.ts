import { localizeMessage } from "../../src/i18n";
declare const graphHost: { start(body: string): number; poll(id: number, offset: number): string };
async function dispatch<T>(op: string, args: object = {}): Promise<T> {
  // Translate the upstream diff panel's field names without widening the set
  // of commands accepted by the native host.
  if (
    [
      "repository_diff",
      "repository_commit_diff",
      "repository_hunk",
      "repository_file_content",
      "repository_file_history",
      "repository_file_blame",
      "repository_conflict",
      "repository_resolve_conflict",
    ].includes(op)
  ) {
    const { filePath, commitId, ...rest } = args as { filePath?: string; commitId?: string | null };
    args = { ...rest, file: filePath, id: commitId || "" };
    if (op === "repository_diff" || op === "repository_commit_diff") op = "diff";
  }
  if (op === "repository_stash_create") {
    const { message, paths, ...rest } = args as { message: string; paths?: string[] };
    op = "stash_save";
    args = { ...rest, summary: message, paths: paths || [] };
  }
  if (/^repository_(squash|reword)(_preview)?$/.test(op)) {
    const { commitId, commitIds, confirmed, ...rest } = args as {
      commitId?: string;
      commitIds?: string[];
      confirmed?: boolean;
    };
    args = { ...rest, id: commitId, ids: commitIds, confirm: !!confirmed };
  }
  if (op === "repository_file") {
    const { filePath, expected, confirmed, ...rest } = args as {
      filePath: string;
      expected?: string | null;
      confirmed?: boolean;
    };
    args = { ...rest, file: filePath, original: expected, confirm: !!confirmed };
  }
  if (op === "repository_undo") {
    const { id, confirmed, ...rest } = args as { id: number; confirmed: boolean };
    args = { ...rest, step: id, confirm: confirmed };
  }
  const body = JSON.stringify({ ...args, op });
  let id = graphHost.start(body);
  // Only retry a rejected poll, never reissue a dispatched mutation.
  if (op === "terminal_read" || op === "terminal_close") {
    for (let retry = 0; id < 0 && retry < 30; retry++) {
      await new Promise((r) => setTimeout(r, 50));
      id = graphHost.start(body);
    }
  }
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
  if (value.error)
    throw new Error(
      localizeMessage(
        document.documentElement.lang === "zh"
          ? "zh"
          : document.documentElement.lang === "it"
            ? "it"
            : "en",
        value.error,
      ),
    );
  if (value.warning) window.dispatchEvent(new CustomEvent("credential-warning", { detail: value.warning }));
  return value.data;
}

// Only retain operation labels and timing. No arguments, output, URLs or credentials.
type LogItem = {
  id: number;
  operation: string;
  startedAt: number;
  durationMs: number | null;
  status: string;
  exitCode: number | null;
  output: string;
  hooks: never[];
  hooksAvailable: boolean;
  truncated: boolean;
};
let activityId = 0;
const logs = new Map<string, LogItem[]>();
export class Channel<T> {
  onmessage?: (event: T) => void;
}
type Output = { kind: "data"; data: number[] } | { kind: "exit" } | { kind: "error"; data: string };
const shells = new Map<number, { path: string; pty: boolean }>();
async function pump(id: number, output: Channel<Output>) {
  const shell = shells.get(id);
  if (!shell) return;
  try {
    while (shells.get(id) === shell) {
      const data = await dispatch<number[] | null>("terminal_read", { id, path: shell.path });
      if (data === null) break;
      if (data.length) output.onmessage?.({ kind: "data", data });
      else await new Promise((r) => setTimeout(r, 80));
    }
  } catch (e) {
    await dispatch("terminal_close", { path: shell.path, id }).catch(() => {});
    output.onmessage?.({ kind: "error", data: String(e) });
  } finally {
    shells.delete(id);
    output.onmessage?.({ kind: "exit" });
  }
}
export async function invoke<T>(op: string, args: object = {}): Promise<T> {
  const { path = "", id = 0 } = args as { path?: string; id?: number };
  if (op === "terminal_open") {
    const { output, ...rest } = args as { output: Channel<Output> };
    const opened = await dispatch<{ id: number; pty: boolean }>(op, rest);
    shells.set(opened.id, { path, pty: opened.pty });
    void pump(opened.id, output);
    return opened.id as T;
  }
  if (op.startsWith("terminal_")) {
    const handle = shells.get(id);
    if (!handle) return undefined as T;
    const req = { ...args, path: handle.path } as { data?: string };
    if (op === "terminal_write" && !handle.pty && req.data) req.data = req.data.replace(/\r/g, "\n");
    const result = await dispatch<T>(op, req);
    if (op === "terminal_close") shells.delete(id);
    return result;
  }
  if (op === "repository_activity") return (logs.get(path) || []).slice() as T;
  if (
    !path ||
    op.includes("credential") ||
    op.startsWith("clone_") ||
    (args as { action?: string }).action === "status"
  )
    return dispatch<T>(op, args);
  const log = logs.get(path) || [];
  const rec: LogItem = {
    id: ++activityId,
    operation: op,
    startedAt: Date.now(),
    durationMs: null,
    status: "running",
    exitCode: null,
    output: "",
    hooks: [],
    hooksAvailable: false,
    truncated: false,
  };
  log.unshift(rec);
  if (log.length > 150) log.pop();
  logs.set(path, log);
  try {
    const result = await dispatch<T>(op, args);
    rec.status = "success";
    return result;
  } catch (e) {
    rec.status = "error";
    throw e;
  } finally {
    rec.durationMs = Date.now() - rec.startedAt;
  }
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
