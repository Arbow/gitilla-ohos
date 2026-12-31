import { useState, useEffect, useRef } from "react";
import {
  activeGroup,
  readRepoGroups,
  saveRepoGroup,
  deleteRepoGroup,
  type RepoGroups,
} from "../../src/repoGroups";
import { load, remember } from "./accounts";
import { invoke } from "./bridge";
import { Icon } from "../../src/WorkspaceControls";

type Tree = { path: string; branch: string | null; head: string; locked: string | null; main: boolean };
type Info = {
  branch: string;
  branches: string[];
  upstream: string;
  remotes: { name: string; url: string | null }[];
};
const leaf = (path: string) => path.split("/").pop() || "";
const error = (e: unknown) => (e instanceof Error ? e.message : String(e));
export async function syncOne(path: string, pull: boolean, background = false) {
  const info = await invoke<Info>("sync_info", { path });
  const matches = info.remotes.filter((r) => info.upstream.startsWith(r.name + "/"));
  const remote =
    matches.length === 1
      ? matches[0]
      : !pull
        ? info.remotes.find((r) => r.name === "origin") ||
          (info.remotes.length === 1 ? info.remotes[0] : null)
        : null;
  if (!remote?.url) throw Error(pull ? "未配置唯一上游" : "请指定远程地址");
  const url = remote.url;
  const username = load("httpsUser");
  const https = url.startsWith("https://");
  if (background && !https) throw Error("定时抓取仅支持 HTTPS");
  const useSaved =
    https && (await invoke<boolean>("credential_status", { url, username }).catch(() => false));
  const host = url
    .split("@")
    .pop()
    ?.split(url.startsWith("ssh://") ? "/" : ":")[0];
  const fingerprint = https ? "" : load("sshHost:" + host);
  if (url.includes("@") && !fingerprint) throw Error("请先单独核对 SSH 指纹");
  await invoke(pull ? "pull" : "fetch", {
    path,
    url,
    remote: remote.name,
    branch: info.branch,
    target: info.upstream.slice(remote.name.length + 1),
    username,
    useSaved,
    proxy: load("proxy"),
    fingerprint,
    reuseKey: true,
  });
  window.dispatchEvent(new CustomEvent("gitilla-refresh", { detail: path }));
  return pull ? "已同步" : "已抓取";
}

type Props = {
  all: string[];
  tabs: string[];
  path: string;
  trees: boolean;
  close: () => void;
  open: (paths: string[]) => void;
  update: (p: string, added: boolean) => void;
};
export function Collection({ all, tabs, path, trees, close, open, update }: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const [busy, lock] = useState(false),
    [warning, warn] = useState("");
  const key = "groups:" + all[0]?.slice(0, all[0].lastIndexOf("/"));
  const [groups, set] = useState(() => readRepoGroups(load(key)));
  const group = activeGroup(groups);
  const [name, rename] = useState(group?.name || "");
  const [selected, choose] = useState((group?.paths || tabs).filter((x) => all.includes(x)));
  const [results, report] = useState<Record<string, string>>({});
  const cancel = useRef(false);
  const [items, list] = useState<Tree[]>([]),
    [branches, options] = useState<string[]>([]);
  const [folder, into] = useState(""),
    [target, from] = useState(""),
    [action, mode] = useState("create"),
    [branch, to] = useState(""),
    [confirm, ask] = useState("");
  const current = async () => {
    const [rows, info] = await Promise.all([
      invoke<Tree[]>("tree_list", { path }),
      invoke<Info>("sync_info", { path }),
    ]);
    list(rows);
    options(info.branches);
    from(info.branch || info.branches[0] || "");
  };
  useEffect(() => {
    modal.current?.showModal();
    if (trees) current().catch((e) => warn(error(e)));
  }, []);
  function select(state: RepoGroups, save = false) {
    const value = activeGroup(state);
    if (save && !remember(key, JSON.stringify(state))) {
      warn("分组保存失败");
      return;
    }
    set(state);
    rename(value?.name || "");
    choose((value?.paths || tabs).filter((x) => all.includes(x)));
    report({});
    warn("");
  }
  async function inspect() {
    lock(true);
    report({});
    try {
      for (const p of selected) {
        try {
          const v = await invoke<Info & { counts: string[] }>("sync_info", { path: p });
          report((prev) => ({
            ...prev,
            [p]:
              v.branch +
              " · " +
              (v.upstream ? v.upstream + " ↑" + (v.counts[0] || 0) + " ↓" + (v.counts[1] || 0) : "未跟踪"),
          }));
        } catch (e) {
          report((prev) => ({ ...prev, [p]: error(e) }));
        }
      }
    } finally {
      lock(false);
    }
  }
  async function batch(pull: boolean) {
    cancel.current = false;
    lock(true);
    warn("");
    report({});
    try {
      for (const p of selected) {
        if (cancel.current) break;
        const status = (v: string) => report((prev) => ({ ...prev, [p]: v }));
        status("正在连接…");
        try {
          status(await syncOne(p, pull));
        } catch (e) {
          status(error(e));
        }
      }
    } finally {
      lock(false);
      ask("");
    }
  }
  async function manage(op: string, dest = folder.trim()) {
    lock(true);
    warn("");
    ask("");
    try {
      const result = await invoke<string>(op, {
        path,
        folder: dest,
        action,
        target,
        branch: branch.trim(),
        confirm: op === "tree_remove",
      });
      if (op === "tree_remove" || op === "tree_add") update(result, op === "tree_add");
      if (op === "tree_add") {
        into("");
        to("");
      }
      await current();
    } catch (e) {
      warn(error(e));
    } finally {
      lock(false);
    }
  }
  return (
    <dialog
      ref={modal}
      className="sync-dialog collection"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <strong>{trees ? "链接工作树 · " + leaf(path) : "仓库分组与批量同步"}</strong>
        <button aria-label="关闭" disabled={busy} onClick={close}>
          <Icon name="x" />
        </button>
      </header>
      <fieldset disabled={busy}>
        {trees ? (
          <>
            <div className="collection-list">
              {items.map((t) => (
                <div key={t.path} className="tree-row">
                  <button disabled={path === t.path} title={t.path} onClick={() => open([t.path])}>
                    {leaf(t.path)} · {t.branch || t.head.slice(0, 8)}
                  </button>
                  {t.main ? (
                    <small>主仓库</small>
                  ) : (
                    <>
                      <button
                        onClick={() =>
                          manage(t.locked === null ? "tree_lock" : "tree_unlock", leaf(t.path))
                        }
                      >
                        {t.locked === null ? "锁定" : "解锁"}
                      </button>
                      <button
                        disabled={tabs.includes(t.path) || t.locked !== null}
                        title="请先关闭对应标签页并解锁"
                        onClick={() =>
                          confirm === t.path ? manage("tree_remove", leaf(t.path)) : ask(t.path)
                        }
                      >
                        {confirm === t.path ? "确认移除目录" : "移除"}
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
            <p>移除仅限已关闭且干净的工作树，会保留分支。</p>
            <label>
              起点
              <select value={target} onChange={(e) => from(e.target.value)}>
                {branches.map((b) => (
                  <option key={b}>{b}</option>
                ))}
              </select>
            </label>
            <label>
              工作方式
              <select value={action} onChange={(e) => mode(e.target.value)}>
                <option value="create">创建分支</option>
                <option value="checkout">检出现有分支</option>
                <option value="detach">分离 HEAD</option>
              </select>
            </label>
            {action === "create" && (
              <label>
                新分支
                <input value={branch} onChange={(e) => to(e.target.value)} />
              </label>
            )}
            <label>
              工作区内的新目录
              <input value={folder} onChange={(e) => into(e.target.value)} />
            </label>
            <button
              className="primary"
              disabled={!target || !folder.trim() || (action === "create" && !branch.trim())}
              onClick={() => manage("tree_add")}
            >
              添加工作树
            </button>
          </>
        ) : (
          <>
            <select
              aria-label="选择分组"
              value={group?.id || ""}
              onChange={(e) => select({ ...groups, activeId: e.target.value || null })}
            >
              <option value="">新分组</option>
              {groups.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
            <footer>
              <input
                aria-label="分组名称"
                placeholder="分组名称"
                value={name}
                onChange={(e) => rename(e.target.value)}
              />
              <button
                disabled={!name.trim() || !selected.length}
                onClick={() =>
                  select(saveRepoGroup(groups, { id: group?.id, name, paths: selected }), true)
                }
              >
                保存
              </button>
              {group && (
                <button onClick={() => select(deleteRepoGroup(groups, group.id), true)}>删除分组</button>
              )}
            </footer>
            <footer>
              <button onClick={() => choose(selected.length === all.length ? [] : all)}>
                {selected.length === all.length ? "清空" : "全选"}
              </button>
              <button disabled={!selected.length} onClick={() => open(selected)}>
                打开所选 · {selected.length}
              </button>
            </footer>
            <div className="collection-list">
              {all.map((p) => (
                <label className="check" key={p}>
                  <input
                    type="checkbox"
                    checked={selected.includes(p)}
                    onChange={(e) =>
                      choose(e.target.checked ? [...selected, p] : selected.filter((x) => x !== p))
                    }
                  />
                  {leaf(p)}
                  <small>{results[p]}</small>
                </label>
              ))}
            </div>
            <p>依次使用各仓库的上游与已保存的 HTTPS 凭据。SSH 需逐个选择密钥。拉取仅允许快进，不推送。</p>
            <footer>
              <button disabled={!selected.length} onClick={inspect}>
                查看状态
              </button>
              {["仅抓取", "快进拉取"].map((v, i) => (
                <button
                  disabled={!selected.length}
                  key={v}
                  onClick={() => (confirm === v ? batch(!!i) : ask(v))}
                >
                  {confirm === v ? "确认" + v + " " + selected.length + " 个仓库" : v}
                </button>
              ))}
            </footer>
          </>
        )}
      </fieldset>
      {busy && !trees && (
        <button
          onClick={() => {
            cancel.current = true;
          }}
        >
          当前仓库完成后停止
        </button>
      )}
      {warning && <p role="alert">{warning}</p>}
    </dialog>
  );
}

export function Finder({
  path,
  close,
  edit,
}: {
  path: string;
  close: () => void;
  edit: (p: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    [q, set] = useState(""),
    [items, list] = useState<string[]>([]),
    [msg, warn] = useState("");
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  useEffect(() => {
    let current = true;
    list([]);
    warn("");
    const timeout = setTimeout(
      () =>
        invoke<string[]>("find_file", { path, query: q })
          .then((v) => {
            if (current) {
              list(v);
              warn(v.length ? "" : "没有匹配文件");
            }
          })
          .catch((e) => current && warn(error(e))),
      180,
    );
    return () => {
      current = false;
      clearTimeout(timeout);
    };
  }, [q, path]);
  function pick(p: string) {
    close();
    edit(p);
  }
  return (
    <dialog className="sync-dialog collection" ref={ref} onCancel={close}>
      <header>
        <strong>查找工作区文件</strong>
        <button onClick={close}>关闭</button>
      </header>
      <input
        autoFocus
        placeholder="按路径搜索 · 最多 200 条"
        value={q}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && items[0]) pick(items[0]);
        }}
      />
      <p>{msg}</p>
      <div className="collection-list">
        {items.map((v, i) => (
          <div key={i}>
            <button onClick={() => pick(v)}>{v}</button>
          </div>
        ))}
      </div>
    </dialog>
  );
}
export function Spaces({
  items,
  close,
  removed,
}: {
  items: string[];
  close: () => void;
  removed: (p: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    [msg, warn] = useState("");
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog className="sync-dialog collection" ref={ref} onCancel={close}>
      <header>
        <strong>已授权的工作区</strong>
        <button onClick={close}>关闭</button>
      </header>
      {items.map((p, i) => (
        <footer key={p}>
          <p>{p}</p>
          <button
            disabled={!i}
            onClick={() =>
              invoke("forget_space", { path: p })
                .then(() => removed(p))
                .catch((e) => warn(error(e)))
            }
          >
            {i ? "撤销授权" : "当前"}
          </button>
        </footer>
      ))}
      <p>{msg}</p>
    </dialog>
  );
}
