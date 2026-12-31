import { useState, useEffect, useRef } from "react";
import { useI18n } from "../../src/i18n";
import { Icon } from "../../src/WorkspaceControls";
import { invoke } from "./bridge";
import { useCredentials } from "./create";
import { useGitPreferences } from "../../src/gitPreferences";

type Mode = "merge" | "fetch" | "pull" | "push" | "branch" | "remote";
export type Prompt = { mode: Mode; name?: string; id?: string };
type Remote = { name: string; url: string | null; push: string | null; separate: boolean };
type Info = { branch: string; branches: string[]; upstream: string; counts: string[]; remotes: Remote[] };
export function Actions({
  find,
  auto,
  schedule,
  files,
  disabled,
  path,
  id,
  ask,
  tools,
  merge,
  bisect,
  manage,
  browse,
}: {
  find: () => void;
  auto: boolean;
  schedule: () => void;
  files: (() => void)[];
  disabled: boolean;
  path: string;
  id: string;
  ask: (p: Prompt) => void;
  tools: (view: "activity" | "terminal") => void;
  merge?: () => void;
  bisect?: () => void;
  manage: (mode: "branches" | "tags" | "stash") => void;
  browse: () => void;
}) {
  const { t } = useI18n();
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (menu.current && !menu.current.contains(e.target as Node)) menu.current.open = false;
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  function item(icon: string, label: string, fn?: () => void) {
    return (
      <button
        className="action-trigger"
        title={!fn ? t("settings.unavailableOnOHOS") : undefined}
        disabled={disabled || !fn}
        onClick={() => {
          menu.current!.open = false;
          fn?.();
        }}
      >
        <Icon name={icon} />
        <span className="control-label">{label}</span>
      </button>
    );
  }
  return (
    <details
      ref={menu}
      className="repo-metadata"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") menu.current!.open = false;
      }}
    >
      <summary aria-label={t("repository.moreActions")} title={t("repository.moreActions")}>
        <Icon name="ellipsis" />
      </summary>
      <div>
        {item("git-branch", t("branch.create"), () => ask({ mode: "branch", id }))}
        {item("folder-git-2", t("repository.openTitle"), browse)}
        {item("refresh-cw", t("fetch.title"), () => ask({ mode: "fetch" }))}
        {item("refresh-cw", auto ? "关闭定时抓取" : "每 5 分钟抓取 · HTTPS", schedule)}
        {item("search", "查找文件 · Ctrl+Shift+O", find)}
        {item("git-merge", t("merge.title"), merge)}
        {item("git-branch", t("pipelines.refGroup.branches"), () => manage("branches"))}
        {item("tag", t("sidebar.tagsHeading"), () => manage("tags"))}
        {item("archive", t("stash.title"), () => manage("stash"))}
        {item("terminal", t("terminal.title"), () => tools("terminal"))}
        {item("git-branch", t("bisect.menu"), bisect)}
        {item("list-filter", t("activity.show"), () => tools("activity"))}
        {item("terminal", t("repository.openInTerminal"), () => tools("terminal"))}
        {item("square-pen", t("fileEditor.editFile"), files[0])}
        {item("plus", t("fileEditor.createFile"), files[1])}
        {item("trash-2", t("file.delete"), files[2])}
        {item("settings-2", t("sidebar.remotesHeading"), () => ask({ mode: "remote" }))}
        <section className="repository-menu-info" aria-label={t("repository.information")}>
          <strong>{path.split("/").pop()}</strong>
          <p>{t("diff.workingDirectory")}</p>
          <p>{path}</p>
          <p>
            {t("repository.gitDirectory")} <code>{path}/.git</code>
          </p>
        </section>
      </div>
    </details>
  );
}
export function Sync({
  author,
  email,
  onFailure,
  path,
  prompt,
  busy,
  lock,
  close,
  done,
}: {
  path: string;
  author: string;
  email: string;
  onFailure: () => void;
  prompt: Prompt;
  busy: boolean;
  lock: (v: boolean) => void;
  close: () => void;
  done: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, change] = useState<Mode>(prompt.mode);
  const [info, set] = useState<Info>();
  const [remote, select] = useState("");
  const [target, to] = useState("");
  const [name, rename] = useState("");
  const [address, edit] = useState("");
  const [error, warn] = useState("");
  const [strategy, strat] = useState("ff-only"),
    [autoStash, stash] = useState(false),
    [force, overwrite] = useState(false),
    [prune, pruning] = useState(false),
    [lease, pin] = useState("");
  useEffect(() => {
    ask("");
    pin("");
  }, [mode, remote, target, force, strategy, autoStash, prune]);
  const [track, bind] = useState(false);
  const [confirm, ask] = useState("");
  const { skipHooks } = useGitPreferences();
  const r = info?.remotes.find((v) => v.name === remote);
  const endpoint = mode === "push" ? r?.push : r?.url;
  const auth = useCredentials(endpoint || "");
  const { t } = useI18n();
  const opTitle = {
    merge: t("merge.title"),
    fetch: t("fetch.title"),
    pull: t("pull.title"),
    push: t("push.title"),
    remote: t("sidebar.remotesHeading"),
    branch: t("pipelines.refGroup.branches"),
  };
  function choose(i: Info, n: string) {
    select(n);
    rename(n || "origin");
    edit(i.remotes.find((v) => v.name === n)?.url || "");
    const ref = (prompt.mode === "pull" && prompt.name) || i.upstream;
    to(ref.startsWith(n + "/") ? ref.slice(n.length + 1) : i.branch);
    bind(!i.upstream);
  }
  function init(i: Info) {
    set(i);
    const n =
      i.remotes.find((v) => (prompt.name || i.upstream).startsWith(v.name + "/"))?.name ||
      i.remotes.find((v) => v.name === "origin")?.name ||
      i.remotes[0]?.name ||
      "";
    choose(i, n);
    if (prompt.mode === "branch") rename("");
    if (prompt.mode === "branch") to(prompt.name || i.branch);
    else if (prompt.mode === "merge") to(i.branches.find((b) => b !== i.branch) || "");
    else if (!n) change("remote");
  }
  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    invoke<Info>("sync_info", { path })
      .then((i) => {
        if (active) init(i);
      })
      .catch((e) => warn(e.message));
    return () => {
      active = false;
    };
  }, [path]);
  async function run(op: string) {
    if (busy || !info) return;
    if (op === "push" && force && !lease) {
      lock(true);
      try {
        const oid = await invoke<string>("lease_info", { path, remote, branch: info.branch, target });
        pin(oid);
        ask(op);
      } catch (e) {
        warn(String(e));
      } finally {
        lock(false);
      }
      return;
    }
    if ((op === "push" || op === "merge_ff" || op === "remote_remove" || op === "pull") && op !== confirm) {
      ask(op);
      return;
    }
    lock(true);
    warn("");
    ask("");
    try {
      const network = ["push", "fetch", "pull"].includes(op);
      const result = await invoke(op, {
        author,
        email,
        action: op === "pull" ? strategy : "",
        autoStash,
        prune,
        force: op === "push" && force,
        lease,
        confirm: op === confirm,
        path,
        remote: remote || name.trim(),
        url: network ? endpoint : address.trim(),
        branch: op === "branch_create" ? name.trim() : op === "branch_switch" ? target : info.branch,
        target: op === "remote_rename" ? name.trim() : target,
        id: op === "branch_create" ? prompt.id : undefined,
        ...(network ? auth.consume() : {}),
        track,
        skipHooks,
      });
      done(
        typeof result === "string"
          ? result
          : (
              {
                merge_ff: "已快进合并或当前分支已是最新",
                branch_create: "已创建并切换分支",
                branch_switch: "已切换分支",
                fetch: "已抓取远程引用",
                push: "已推送",
                pull: "已同步，当前分支已是最新",
              } as Record<string, string>
            )[op] || "已更新远程配置",
      );
      if (op.startsWith("remote_")) {
        const updated = await invoke<Info>("sync_info", { path });
        init(updated);
        if (updated.remotes.length && prompt.mode !== "remote") change(prompt.mode);
      } else close();
    } catch (e) {
      if (op === "pull") onFailure();
      pin("");
      warn(e instanceof Error ? e.message : String(e));
    } finally {
      lock(false);
    }
  }
  return (
    <dialog
      className="sync-dialog"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <strong>
          {opTitle[mode]} · {path.split("/").pop()}
        </strong>
        <button disabled={busy} onClick={close} aria-label="关闭">
          <Icon name="x" />
        </button>
      </header>
      {info && (
        <fieldset disabled={busy} onChange={() => ask("")}>
          <p>
            {info.branch || "HEAD"}
            {info.upstream && " → " + info.upstream}{" "}
            {info.counts.length > 0 && " · ↑ " + info.counts[0] + " ↓ " + info.counts[1]}
          </p>
          {mode === "merge" ? (
            <>
              <label>
                合并到 {info.branch || "HEAD"}（仅快进）
                <select value={target} onChange={(e) => to(e.target.value)}>
                  {info.branches
                    .filter((b) => b !== info.branch)
                    .map((b) => (
                      <option key={b}>{b}</option>
                    ))}
                </select>
              </label>
              {!target && <p>没有其他本地分支可合并。</p>}
              <button
                className="primary"
                disabled={!target || !info.branch}
                onClick={() => run("merge_ff")}
              >
                {confirm ? "确认合并" : "合并"}
              </button>
            </>
          ) : mode === "branch" ? (
            <>
              <label>
                切换本地分支
                <select value={target} onChange={(e) => to(e.target.value)}>
                  {info.branches.map((b) => (
                    <option key={b}>{b}</option>
                  ))}
                </select>
              </label>
              <button disabled={!target || target === info.branch} onClick={() => run("branch_switch")}>
                切换分支
              </button>
              <label>
                从 {prompt.id?.slice(0, 9) || "HEAD"} 创建分支
                <input placeholder="新分支名称" value={name} onChange={(e) => rename(e.target.value)} />
              </label>
              <button className="primary" disabled={!name.trim()} onClick={() => run("branch_create")}>
                创建并切换
              </button>
            </>
          ) : (
            <>
              <label>
                远程仓库
                <select value={remote} onChange={(e) => choose(info, e.target.value)}>
                  {info.remotes.map((v) => (
                    <option key={v.name}>{v.name}</option>
                  ))}
                  {mode === "remote" && <option value="">＋ 添加远程</option>}
                </select>
              </label>
              {mode === "remote" ? (
                <>
                  {
                    <label>
                      名称
                      <input value={name} onChange={(e) => rename(e.target.value)} />
                    </label>
                  }
                  {remote && name.trim() !== remote && (
                    <button disabled={!name.trim()} onClick={() => run("remote_rename")}>
                      重命名远程
                    </button>
                  )}
                  <label>
                    抓取地址
                    <input
                      placeholder="https://github.com/owner/repo.git"
                      value={address}
                      onChange={(e) => edit(e.target.value)}
                    />
                  </label>
                  {r?.separate && <p>独立推送地址保持不变 · {r.push || "地址已隐藏"}</p>}
                  {confirm === "remote_remove" && (
                    <p>移除 {remote} 及其本地跟踪引用？不会删除服务器上的仓库。</p>
                  )}
                  <footer>
                    {remote && (
                      <button onClick={() => run("remote_remove")}>{confirm ? "确认移除" : "移除"}</button>
                    )}
                    <button
                      className="primary"
                      disabled={!address.trim()}
                      onClick={() => run(remote ? "remote_edit" : "remote_add")}
                    >
                      {remote ? "保存地址" : "添加远程"}
                    </button>
                  </footer>
                </>
              ) : (
                <>
                  <p>{endpoint || "需要 SSH 或无密码 HTTPS 地址"}</p>
                  {mode !== "fetch" && (
                    <label>
                      远程分支
                      <input value={target} onChange={(e) => to(e.target.value)} />
                    </label>
                  )}
                  {mode === "push" && !r?.separate && (
                    <label className="check">
                      <input type="checkbox" checked={track} onChange={(e) => bind(e.target.checked)} />
                      推送成功后设置为上游
                    </label>
                  )}
                  {mode === "fetch" && (
                    <label className="check">
                      <input type="checkbox" checked={prune} onChange={(e) => pruning(e.target.checked)} />
                      清理已失效的远程跟踪分支
                    </label>
                  )}
                  {mode === "push" && !r?.separate && (
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={force}
                        onChange={(e) => overwrite(e.target.checked)}
                      />
                      带租约强制推送（需先抓取）
                    </label>
                  )}
                  {mode === "pull" && (
                    <>
                      <label>
                        拉取策略
                        <select value={strategy} onChange={(e) => strat(e.target.value)}>
                          <option value="ff-only">仅快进</option>
                          <option value="merge">合并</option>
                          <option value="rebase">变基</option>
                        </select>
                      </label>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={autoStash}
                          onChange={(e) => stash(e.target.checked)}
                        />
                        自动暂存并恢复已跟踪文件
                      </label>
                    </>
                  )}
                  {auth.fields}
                  {confirm === "push" && (
                    <p>
                      确认把 {info.branch} 推送到 {remote}/{target}？
                      {force ? "将覆盖远程历史，预期远端 " + lease : "不会强制覆盖。"}
                    </p>
                  )}
                  {confirm === "pull" && (
                    <p>
                      确认从 {remote}/{target} 按 {strategy} 更新 {info.branch}？
                    </p>
                  )}
                  <footer>
                    <button
                      onClick={() => {
                        change("remote");
                        warn("");
                        ask("");
                      }}
                    >
                      管理远程
                    </button>
                    <button
                      className="primary"
                      disabled={!endpoint || (mode !== "fetch" && (!info.branch || !target.trim()))}
                      onClick={() => run(mode)}
                    >
                      {confirm ? "确认 " : ""}
                      {opTitle[mode]}
                    </button>
                  </footer>
                </>
              )}
            </>
          )}
        </fieldset>
      )}
      {busy && <p role="status">正在执行，请稍候…</p>}
      {error && (
        <p role="alert" className="port-warn">
          {error}
        </p>
      )}
    </dialog>
  );
}
