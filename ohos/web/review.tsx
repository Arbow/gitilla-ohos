import { useEffect, useRef, useState } from "react";
import { api, type Project } from "./platform";

type Item = {
  id: number;
  number?: number;
  iid?: number;
  name?: string;
  title?: string;
  display_title?: string;
  ref?: string;
  status?: string;
  conclusion?: string;
  state?: string;
  pull_request?: unknown;
  body?: string;
  description?: string;
  user?: { login: string };
  author?: { username: string };
  head?: { ref: string };
  base?: { ref: string };
  source_branch?: string;
  target_branch?: string;
  head_branch?: string;
  html_url?: string;
  subject?: { title: string };
};
type Results = Item[] | { jobs?: Item[]; workflow_runs?: Item[] };
function rows(r: Results) {
  return Array.isArray(r) ? r : r.jobs || r.workflow_runs || [];
}
function label(r: Item) {
  return r.title || r.display_title || r.name || r.subject?.title || r.ref || r.head_branch || "运行记录";
}
function number(r: Item) {
  return r.iid || r.number || r.id;
}
function state(r: Item) {
  return r.conclusion || r.status || r.state;
}
export function Review({ project, back }: { project: Project; back: () => void }) {
  const { site, name } = project;
  const [tab, choose] = useState("issues"),
    [page, at] = useState(1),
    [closed, toggle] = useState(false);
  const [data, list] = useState<Item[]>([]),
    [detail, open] = useState<Item>(),
    [log, show] = useState<string>();
  const [busy, lock] = useState(false),
    [error, warn] = useState(""),
    [text, draft] = useState(""),
    [edit, change] = useState<number>();
  const [pending, ask] = useState<{ action: string; label: string; id?: number }>();
  const ref = useRef<HTMLDialogElement>(null);
  const runs = tab === "runs";
  const tabs = [
    ["issues", "议题"],
    ["pulls", "合并请求"],
    ["runs", "流水线"],
  ];
  if (site.provider === "github" && site.account) tabs.push(["notifications", "账号通知"]);
  async function load(
    n = 1,
    item: Item | null | undefined = detail,
    action = tab,
    done = closed,
    mutation?: string,
    id?: number,
  ) {
    if (busy) return;
    lock(true);
    warn("");
    ask(undefined);
    const args = {
      project: name,
      page: n,
      number: item ? (action === "runs" ? item.id : number(item)) : 0,
      merge: action === "pulls",
      query: done ? "closed" : "open",
    };
    try {
      if (mutation) {
        await api(site, mutation, { ...args, text, comment: id });
        change(undefined);
        draft("");
      }
      list([]);
      at(n);
      open(item || undefined);
      show(undefined);
      choose(action);
      toggle(done);
      const r = await api<Results>(site, item ? (action === "runs" ? "jobs" : "comments") : action, args);
      list(rows(r));
    } catch (e) {
      warn(String(e));
    } finally {
      lock(false);
    }
  }
  useEffect(() => {
    ref.current?.showModal();
    load();
  }, []);
  async function read(id: number) {
    lock(true);
    warn("");
    try {
      show(await api<string>(site, "log", { project: name, number: id }));
    } catch (e) {
      warn(String(e));
    } finally {
      lock(false);
    }
  }
  const visible = data.filter((x) => tab !== "issues" || !x.pull_request);
  return (
    <dialog
      className="sync-dialog cloud"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy && !pending) back();
      }}
    >
      <header>
        <strong>{name}</strong>
        <button disabled={busy || !!pending} onClick={back}>
          返回仓库
        </button>
      </header>
      {pending && (
        <footer>
          <strong>确认{pending.label}？</strong>
          <button onClick={() => ask(undefined)}>取消</button>
          <button
            className="primary"
            onClick={() => load(page, detail, tab, closed, pending.action, pending.id)}
          >
            确认执行
          </button>
        </footer>
      )}
      <fieldset disabled={busy || !!pending}>
        <footer>
          {tabs.map(([k, v]) => (
            <button
              key={k}
              className={k === tab ? "primary" : ""}
              onClick={() => {
                draft("");
                change(undefined);
                load(1, null, k, false);
              }}
            >
              {v}
            </button>
          ))}
          <button onClick={() => load(page)}>刷新</button>
        </footer>
        {detail ? (
          <>
            <footer>
              <button
                onClick={() => {
                  change(undefined);
                  draft("");
                  load(1, null);
                }}
              >
                返回列表
              </button>
              <b>
                #{number(detail)} {label(detail)} · {state(detail)}
              </b>
            </footer>
            {detail.head && (
              <p>
                {detail.head.ref} → {detail.base?.ref}
              </p>
            )}
            {detail.source_branch && (
              <p>
                {detail.source_branch} → {detail.target_branch}
              </p>
            )}
            <pre>{detail.body || detail.description}</pre>
            {runs && site.account && (
              <footer>
                <button onClick={() => ask({ action: "rerun", label: "重新运行流水线" })}>重新运行</button>
                <button onClick={() => ask({ action: "cancel", label: "取消这次流水线" })}>取消运行</button>
              </footer>
            )}
          </>
        ) : (
          tab !== "notifications" &&
          !runs && (
            <label className="check">
              <input type="checkbox" checked={closed} onChange={() => load(1, null, tab, !closed)} />
              查看已关闭
            </label>
          )
        )}
        {log !== undefined ? (
          <>
            <button onClick={() => show(undefined)}>返回任务</button>
            <pre>{log || "暂无日志"}</pre>
          </>
        ) : (
          <div className="results">
            {visible.map((x) => (
              <section key={x.id}>
                {detail && !runs ? (
                  <>
                    <strong>{x.user?.login || x.author?.username}</strong>
                    <pre>{x.body}</pre>
                    {site.account && site.account === (x.user?.login || x.author?.username) && (
                      <footer>
                        <button
                          onClick={() => {
                            draft(x.body || "");
                            change(x.id);
                          }}
                        >
                          编辑评论
                        </button>
                        <button onClick={() => ask({ action: "delete", label: "删除评论", id: x.id })}>
                          删除评论
                        </button>
                      </footer>
                    )}
                  </>
                ) : (
                  <footer>
                    <div>
                      <b>
                        {tab !== "notifications" && "#" + number(x) + " "}
                        {label(x)}
                      </b>
                      <p>
                        {state(x)} {x.head_branch}
                      </p>
                    </div>
                    {tab !== "notifications" && (
                      <button onClick={() => (detail ? read(x.id) : load(1, x))}>
                        {detail ? "日志" : "查看"}
                      </button>
                    )}
                  </footer>
                )}
              </section>
            ))}
            {!visible.length && !busy && !error && <p>本页暂无记录</p>}
          </div>
        )}
        {detail && !runs && site.account && (
          <footer>
            <textarea value={text} placeholder="撰写评论" onChange={(e) => draft(e.target.value)} />
            {edit && (
              <button
                onClick={() => {
                  draft("");
                  change(undefined);
                }}
              >
                放弃编辑
              </button>
            )}
            <button
              disabled={!text.trim()}
              onClick={() =>
                ask({ action: edit ? "edit" : "reply", label: edit ? "更新评论" : "发布评论", id: edit })
              }
            >
              {edit ? "保存" : "评论"}
            </button>
          </footer>
        )}
        {log === undefined && (
          <footer>
            <button disabled={page <= 1} onClick={() => load(page - 1)}>
              上一页
            </button>
            <span>{busy ? "加载中…" : "第 " + page + " 页"}</span>
            <button disabled={data.length < 30} onClick={() => load(page + 1)}>
              下一页
            </button>
          </footer>
        )}
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}
