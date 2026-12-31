import { useEffect, useRef, useState } from "react";
import { Icon } from "../../src/WorkspaceControls";
import { invoke } from "./bridge";

function get(key: string) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}
export function useCredentials(url: string) {
  const ssh = url.startsWith("ssh://") || /^[^/:@]+@[^/:@]+:/.test(url);
  const host = ssh
    ? url
        .replace(/^ssh:\/\//, "")
        .split("@")
        .pop()
        ?.split(url.startsWith("ssh://") ? "/" : ":")[0]
    : "";
  const pinName = "sshHost:" + host;
  const [username, login] = useState(() => get("httpsUser"));
  const [saved, set] = useState(false),
    [remember, save] = useState(false),
    [error, warn] = useState("");
  const token = useRef<HTMLInputElement>(null);
  useEffect(() => {
    set(false);
    save(false);
    warn("");
    if (!ssh && !url.startsWith("https://")) return;
    let active = true;
    const timer = setTimeout(() => {
      invoke<boolean>(ssh ? "key_status" : "credential_status", { url, username })
        .then((v) => {
          if (active) set(v);
        })
        .catch(() => {
          if (active) warn("暂时无法访问系统凭据");
        });
    }, 240);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [url, username]);
  const forget = async () => {
    try {
      await invoke(ssh ? "forget_key" : "credential_forget", { url, username });
      set(false);
      warn("");
    } catch {
      warn("未能移除凭据");
    }
  };
  const pin = useRef<HTMLInputElement>(null);
  const fields = ssh ? (
    <>
      <label>
        SSH 服务器指纹 · {host}
        <input
          key={pinName}
          ref={pin}
          autoComplete="off"
          defaultValue={get(pinName)}
          placeholder="SHA256:…"
        />
      </label>
      <small>首次留空可获取指纹。请通过可信渠道核对后填写，再次执行时选择私钥。</small>
      {saved ? (
        <button type="button" onClick={forget}>
          忘记此地址的私钥授权和口令
        </button>
      ) : (
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e) => save(e.target.checked)} />
          成功后记住私钥授权，口令存入系统凭据
        </label>
      )}
      <label>
        私钥口令（可选）
        <input key={url} type="password" autoComplete="new-password" ref={token} />
      </label>
    </>
  ) : (
    <>
      <label>
        HTTPS 用户名（可选）
        <input autoComplete="off" value={username} onChange={(e) => login(e.target.value)} />
      </label>
      <label>
        访问令牌
        <input
          key={url}
          type="password"
          autoComplete="new-password"
          ref={token}
          placeholder={saved ? "留空使用已保存的令牌" : "公开读取可留空"}
        />
      </label>
      <label className="check">
        <input type="checkbox" checked={remember} onChange={(e) => save(e.target.checked)} />
        {saved ? "成功后替换已保存的令牌" : "成功后将令牌保存到系统凭据"}
      </label>
      {saved && (
        <button type="button" onClick={forget}>
          移除此地址和用户名的已保存令牌
        </button>
      )}
      {error && <small role="alert">{error}</small>}
    </>
  );
  function consume() {
    const value = token.current?.value || "";
    if (token.current) token.current.value = "";
    if (ssh) {
      const fingerprint = pin.current?.value.trim() || "";
      try {
        if (fingerprint) localStorage.setItem(pinName, fingerprint);
        else localStorage.removeItem(pinName);
      } catch {}
      return { token: value, fingerprint, reuseKey: saved, saveKey: remember };
    }
    return {
      token: value,
      username,
      saveToken: remember && !!value,
      useSaved: saved && !value,
      proxy: get("proxy"),
    };
  }
  return { fields, consume };
}

export function Create({
  project,
  parent,
  close,
  created,
  initial,
}: {
  project?: import("./platform").Project;
  parent: string;
  close: () => void;
  created: (path: string) => void;
  initial: "init" | "clone";
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, rename] = useState(""),
    [url, address] = useState(project ? "https://" + project.site.host + "/" + project.name + ".git" : ""),
    [branch, select] = useState(""),
    [depth, limit] = useState("");
  const [busy, lock] = useState(false),
    [error, warn] = useState(""),
    [percent, progress] = useState(0),
    [stopping, stop] = useState(false);
  const [recursive, recurse] = useState(false);
  const auth = useCredentials(url.trim());
  const clone = initial === "clone";
  const folder = clone
    ? url
        .trim()
        .split("/")
        .pop()
        ?.replace(/\.git$/i, "") || ""
    : "";
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    if (!busy || !clone) return;
    const timer = setInterval(() => {
      invoke<number>("clone_progress")
        .then(progress)
        .catch(() => {});
    }, 500);
    return () => clearInterval(timer);
  }, [busy, clone]);
  async function run() {
    if (busy) return;
    lock(true);
    warn("");
    progress(0);
    stop(false);
    try {
      const path = await invoke<string>(initial, {
        path: parent,
        folder: name.trim() || folder,
        branch: branch.trim() || (clone ? "" : "main"),
        depth: Number(depth),
        recursive,
        ...(clone
          ? {
              url: url.trim(),
              ...(project?.site.account
                ? { ...project.site, project: project.name, proxy: get("proxy") }
                : auth.consume()),
            }
          : {}),
      });
      created(path);
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
    } finally {
      lock(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="sync-dialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <strong>{clone ? "克隆仓库" : "初始化仓库"}</strong>
        <button disabled={busy} onClick={close} aria-label="关闭">
          <Icon name="x" />
        </button>
      </header>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <fieldset disabled={busy}>
          <p>{parent}</p>
          {clone && (
            <label>
              HTTPS 或 SSH 仓库地址
              <input
                type="text"
                autoFocus
                required
                readOnly={!!project}
                value={url}
                autoComplete="off"
                placeholder="https://github.com/owner/project.git"
                onChange={(e) => address(e.target.value)}
              />
            </label>
          )}
          <label>
            新文件夹
            <input
              autoFocus={!clone}
              value={name}
              required={!folder}
              placeholder={folder || "项目名称"}
              onChange={(e) => rename(e.target.value)}
            />
          </label>
          <label>
            {clone ? "检出分支" : "初始分支"}
            <input
              value={branch}
              placeholder={clone ? "远程默认分支" : "main"}
              onChange={(e) => select(e.target.value)}
            />
          </label>
          {clone && (
            <>
              <label>
                克隆深度
                <input
                  type="number"
                  min={1}
                  max={1000000}
                  value={depth}
                  placeholder="完整历史"
                  onChange={(e) => limit(e.target.value)}
                />
              </label>
              <label className="check">
                <input type="checkbox" checked={recursive} onChange={(e) => recurse(e.target.checked)} />
                递归克隆同源子模块
              </label>
              {project?.site.account ? <p>使用平台账号 {project.site.account}</p> : auth.fields}
            </>
          )}
          {!busy && (
            <button type="submit" className="primary">
              {clone ? "克隆" : "创建仓库"}
            </button>
          )}
        </fieldset>
      </form>
      {busy && clone && (
        <>
          <progress max={100} value={percent || undefined} />
          <footer>
            <span>{percent ? percent + "%" : "正在连接…"}</span>
            <button
              disabled={stopping}
              onClick={async () => {
                stop(true);
                try {
                  await invoke("clone_cancel");
                } catch {
                  stop(false);
                  warn("取消失败，请重试");
                }
              }}
            >
              {stopping ? "正在取消…" : "取消克隆"}
            </button>
          </footer>
        </>
      )}
      {error && (
        <p className="port-warn" role="alert">
          {error}
        </p>
      )}
    </dialog>
  );
}
