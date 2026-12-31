import { useEffect, useRef, useState } from "react";
import { Review } from "./review";
import { load, remember } from "./accounts";
import { invoke } from "./bridge";

export type Site = { provider: string; host: string; account: string };
export type Project = { site: Site; name: string };
export function api<T>(site: Site, action: string, params: object = {}) {
  return invoke<T>("platform", { ...site, action, ...params });
}
type Source = {
  path_with_namespace?: string;
  visibility?: string;
  full_name: string;
  description: string | null;
  private: boolean;
};
export function Browser({ close, clone }: { close: () => void; clone?: (project: Project) => void }) {
  const [item, inspect] = useState<Project>();
  const ref = useRef<HTMLDialogElement>(null),
    key = useRef<HTMLInputElement>(null);
  const [provider, service] = useState("github"),
    [host, address] = useState("github.com");
  const savedKey = "platform:" + provider + ":" + host;
  const [account, login] = useState(() => load(savedKey));
  const site = { provider, host, account };
  const [repos, list] = useState<Source[]>([]),
    [busy, lock] = useState(false),
    [error, warn] = useState(""),
    [q, search] = useState(""),
    [page, at] = useState(1);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  function select(p: string, h: string) {
    service(p);
    address(h);
    login(load("platform:" + p + ":" + h));
    search("");
    list([]);
    at(1);
    warn("");
    if (key.current) key.current.value = "";
  }
  async function run(action: string, n = 1) {
    if (busy) return;
    warn("");
    lock(true);
    try {
      if (action === "logout") {
        await api(site, "logout");
        remember(savedKey, "");
        login("");
        list([]);
        return;
      }
      if (action === "login") {
        const token = key.current?.value || "";
        if (key.current) key.current.value = "";
        const name = await api<string>(site, action, { token });
        login(name);
        site.account = name;
        remember(savedKey, name);
        remember("host:" + provider, host);
        search("");
      }
      const res = await api<Source[] | { items?: Source[]; data?: Source[] }>(site, "repos", {
        page: n,
        query: action === "login" ? "" : q,
      });
      const rows = Array.isArray(res) ? res : res.items || res.data || [];
      list(
        rows
          .map((x) => ({
            ...x,
            full_name: x.path_with_namespace || x.full_name,
            private: x.visibility ? x.visibility !== "public" : x.private,
          }))
          .filter(
            (x) =>
              /^[-A-Za-z0-9_.]+(\/[-A-Za-z0-9_.]+)+$/.test(x.full_name) &&
              !x.full_name.split("/").some((s) => s === "." || s === ".."),
          ),
      );
      at(n);
      if (!rows.length) warn("没有匹配的仓库");
    } catch (e) {
      warn(String(e));
    } finally {
      lock(false);
    }
  }
  return (
    <dialog
      className="sync-dialog cloud"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy && !item) close();
      }}
    >
      {item ? (
        <Review project={item} back={() => inspect(undefined)} />
      ) : (
        <>
          {" "}
          <header>
            <strong>远程仓库</strong>
            <button disabled={busy} onClick={close}>
              关闭
            </button>
          </header>
          <fieldset disabled={busy}>
            <footer>
              <select
                value={provider}
                onChange={(e) => {
                  const p = e.target.value;
                  select(
                    p,
                    p === "github"
                      ? "github.com"
                      : load("host:" + p) || (p === "gitlab" ? "gitlab.com" : "codeberg.org"),
                  );
                }}
              >
                <option value="github">GitHub</option>
                <option value="gitlab">GitLab</option>
                <option value="forgejo">Forgejo</option>
              </select>
              <span>https://</span>
              <input
                aria-label="服务主机"
                value={host}
                readOnly={provider === "github"}
                onChange={(e) => select(provider, e.target.value.trim().toLowerCase())}
              />
            </footer>
            {account ? (
              <footer>
                <b>{account}</b>
                <button onClick={() => run("logout")}>移除账号凭据</button>
              </footer>
            ) : (
              <details>
                <summary>连接账号 · 浏览私有仓库</summary>
                <p>令牌经验证后保存在本机系统凭据中。也可直接搜索公开仓库。</p>
                <footer>
                  <input autoComplete="new-password" type="password" ref={key} placeholder="个人访问令牌" />
                  <button onClick={() => run("login")}>验证并保存</button>
                </footer>
              </details>
            )}
            <footer>
              <input
                autoFocus
                value={q}
                placeholder={account ? "留空列出个人和组织仓库" : "按名称搜索公开仓库"}
                onChange={(e) => {
                  search(e.target.value);
                  list([]);
                  at(1);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") run("repos");
                }}
              />
              <button className="primary" onClick={() => run("repos")}>
                {q ? "搜索" : "加载仓库"}
              </button>
            </footer>
            <div className="results">
              {repos.map((r) => {
                const project = { site, name: r.full_name };
                return (
                  <footer key={r.full_name}>
                    <div>
                      <strong>{r.full_name}</strong>
                      {r.private && " · 私有"}
                      <p>{r.description}</p>
                    </div>
                    <div>
                      <button onClick={() => inspect(project)}>详情</button>
                      {clone && <button onClick={() => clone(project)}>克隆</button>}
                    </div>
                  </footer>
                );
              })}
            </div>
            <footer>
              <button disabled={page <= 1} onClick={() => run("repos", page - 1)}>
                上一页
              </button>
              <span>{busy ? "加载中…" : "第 " + page + " 页"}</span>
              <button
                disabled={repos.length < 30 || (provider === "github" && !account && !q)}
                onClick={() => run("repos", page + 1)}
              >
                下一页
              </button>
            </footer>
          </fieldset>
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </dialog>
  );
}
