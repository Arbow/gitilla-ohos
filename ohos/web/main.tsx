import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import HistoryGraph, { type History } from "../../src/HistoryGraph";
import { I18nProvider } from "../../src/i18n";
import { Icon } from "../../src/WorkspaceControls";
import { applyTheme } from "../../src/themes";
import { readGraphVisibility } from "../../src/graph";
import { invoke } from "./bridge";
import "../../src/themes.css";
import "../../src/App.css";
import "./port.css";

type FileRow = { path: string; status: string };
type Changes = { staged: FileRow[]; unstaged: FileRow[]; conflicts: FileRow[] };
type Details = { files: FileRow[]; subject: string; message: string; author: string; timestamp: number };
type Diff = { patch: string; binary: boolean; truncated: boolean; message?: string };
type Workspace = { paths: string[]; saved: boolean };
const basename = (path: string) => path.split("/").pop();
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}
function load(key: string) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}
function errorText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
function Patch({ diff }: { diff: Diff }) {
  if (!diff.patch)
    return <div className="empty">{diff.binary ? "二进制文件" : diff.message || "没有文本差异"}</div>;
  return (
    <pre className="patch">
      {diff.truncated && <b>差异过大，仅显示部分内容</b>}
      {diff.patch.split("\n").map((line, i) => (
        <span
          key={i}
          className={
            line.startsWith("+")
              ? "added"
              : line.startsWith("-")
                ? "removed"
                : line.startsWith("@@")
                  ? "hunk"
                  : ""
          }
        >
          {line || " "}
        </span>
      ))}
    </pre>
  );
}
function Repo({ path, lock, started }: { path: string; lock: (v: boolean) => void; started: number }) {
  const [graph, setGraph] = useState<History>();
  const [visibility, setVisibility] = useState(() => readGraphVisibility(null));
  const [changes, setChanges] = useState<Changes>();
  const [revision, setRevision] = useState(0);
  const [id, select] = useState("");
  const [info, setInfo] = useState<Details>();

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState("");
  const [author, setAuthor] = useState(() => load("author"));
  const [email, setEmail] = useState(() => load("email"));
  const [search, setSearch] = useState<{ query: string; advanced: boolean; id: number }>();
  const [file, chooseFile] = useState<{ file: string; group: string }>();
  const [diff, setDiff] = useState<Diff>();
  const [ms, setMs] = useState(0);
  const [notice, setNotice] = useState("");
  const loaded = useRef(false);
  const onHistory = useCallback(
    (h: History) => {
      setGraph(h);
      if (loaded.current) return;
      loaded.current = true;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const elapsed = Math.round(performance.now() - started);
          setMs(elapsed);
          console.info("port graph " + elapsed);
        }),
      );
    },
    [started],
  );
  const refresh = () => {
    setError("");
    setRevision((r) => r + 1);
  };
  const changeSelection = (next: string) => {
    if (next === id) return;
    select(next);
    chooseFile(undefined);
    setInfo(undefined);
    setError("");
  };
  const unavailable = () => setError("此版仅支持本地浏览、暂存和提交");
  useEffect(() => {
    let active = true;
    invoke<Changes>("changes", { path })
      .then((r) => {
        if (active) setChanges(r);
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [path, revision]);
  useEffect(() => {
    if (!id) return;
    let active = true;
    const timer = setTimeout(
      () =>
        invoke<Details>("details", { path, id })
          .then((r) => {
            if (active) setInfo(r);
          })
          .catch((e) => {
            if (active) setError(errorText(e));
          }),
      45,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [path, id]);
  useEffect(() => {
    setDiff(undefined);
    if (!file) return;
    let active = true;
    invoke<Diff>("diff", { path, id, ...file })
      .then((r) => {
        if (active) setDiff(r);
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [file, path, id, revision]);
  async function write(op: string, paths?: string[]) {
    if (busy) return;
    setBusy(true);
    lock(true);
    setError("");
    setNotice("");
    try {
      const result = await invoke<Changes & { id: string }>(op, { path, paths, summary, author, email });
      chooseFile(undefined);
      if (op === "commit") {
        remember("author", author);
        remember("email", email);
        setSummary("");
        setNotice("已提交 " + result.id.slice(0, 8));
        refresh();
      } else setChanges(result);
    } catch (e) {
      setError(errorText(e));
    } finally {
      lock(false);
      setBusy(false);
    }
  }
  function files(label: string, group: string, rows: FileRow[]) {
    const action = group === "staged" ? "unstage" : "stage";
    return (
      rows.length > 0 && (
        <div className="file-group">
          <h4>
            {label} · {rows.length}
          </h4>
          {rows.map((row) => (
            <div className="file-row" key={row.path}>
              <button
                className="file-name"
                title={row.path}
                onClick={() => chooseFile({ file: row.path, group })}
              >
                <b className={row.status}>{row.status.slice(0, 1).toUpperCase()}</b>
                {row.path}
              </button>
              {!id && group !== "conflicts" && (
                <button disabled={busy} onClick={() => write(action, [row.path])}>
                  {action === "stage" ? "暂存" : "撤销暂存"}
                </button>
              )}
            </div>
          ))}
        </div>
      )
    );
  }
  const changed = changes ? changes.staged.length + changes.unstaged.length + changes.conflicts.length : 0;
  const branch = graph?.refs.find((x) => x.current && x.kind === "local")?.name;
  return (
    <div className="project">
      <div className="repo-bar">
        <strong title={ms ? "提交图 " + ms + " ms" : path}>{basename(path)}</strong>
        <span className="branch">
          <Icon name="git-branch" />
          {branch || (!graph ? "读取中…" : "HEAD")}
        </span>

        <div className="grow" />
        <button onClick={() => setSearch({ query: "", advanced: false, id: Date.now() })}>
          <Icon name="search" />
          搜索提交
        </button>
        <button onClick={() => changeSelection("")} className={!id ? "selected" : ""}>
          <Icon name="layers" size={14} />
          工作区 <small>{changes ? changed : "…"}</small>
        </button>
      </div>
      {(error || notice) && (
        <div className={error ? "port-warn" : "port-success"} role="status">
          {error || notice}
          <button
            onClick={() => {
              setError("");
              setNotice("");
            }}
          >
            关闭
          </button>
        </div>
      )}
      <div className="split">
        <div className="graph-wrap">
          <HistoryGraph
            repositoryPath={path}
            refreshRevision={revision}
            onRefresh={refresh}
            onHistory={onHistory}
            visibility={visibility}
            onVisibilityChange={setVisibility}
            selected={id || null}
            onSelect={changeSelection}
            onWorktree={() => changeSelection("")}
            onCreateBranch={unavailable}
            onCherryPick={unavailable}
            onRevert={unavailable}
            onRebase={unavailable}
            commitOperationDisabled
            branchDisabled
            tagDisabled
            filterRequest={search}
          />
        </div>
        <aside className="details">
          <div className="panel-title">
            <strong>{id ? "提交详情" : "工作区改动"}</strong>
            <span>{id ? id.slice(0, 9) : "本地更改"}</span>
          </div>
          <div className="file-list">
            {id ? (
              info ? (
                <>
                  <div className="description">
                    <strong>{info.subject}</strong>
                    <p>
                      {info.author} · {new Date(info.timestamp * 1000).toLocaleString()}
                    </p>
                    {info.message}
                  </div>
                  {files("变更文件", "history", info.files)}
                </>
              ) : (
                <div className="empty">读取提交…</div>
              )
            ) : changes ? (
              <>
                {files("冲突", "conflicts", changes.conflicts)}
                {files("已暂存", "staged", changes.staged)}
                {files("未暂存", "unstaged", changes.unstaged)}
                {!changed && (
                  <div className="empty">
                    <Icon name="check" size={22} />
                    工作区干净
                  </div>
                )}
              </>
            ) : (
              <div className="empty">扫描改动…</div>
            )}
          </div>
          {!id && (
            <div className="composer">
              <div>
                <input value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="提交姓名" />
                <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="邮箱" />
              </div>
              <input value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="提交说明" />
              <button
                className="primary"
                disabled={
                  busy ||
                  !changes?.staged.length ||
                  !summary.trim() ||
                  !author.trim() ||
                  !email.includes("@")
                }
                onClick={() => write("commit")}
              >
                提交已暂存文件
              </button>
            </div>
          )}
        </aside>
      </div>
      {file && (
        <div className="diff-pane">
          <div className="panel-title">
            <strong>{file.file}</strong>
            <button onClick={() => chooseFile(undefined)}>关闭差异</button>
          </div>
          {diff ? <Patch diff={diff} /> : <div className="empty">正在读取差异…</div>}
        </div>
      )}
    </div>
  );
}
function App() {
  const [workspace, setWorkspace] = useState<Workspace>();
  const [target, setTarget] = useState({ path: "", started: 0 });
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  const [locked, lock] = useState(false);
  const [pending, setPending] = useState(true);
  const [light, setLight] = useState(load("theme") === "light");
  const { path } = target;
  async function activate(next: string) {
    remember("last", next);
    setTarget({ path: next, started: performance.now() });
  }
  async function browse(op: string) {
    setPending(true);
    setError("");
    try {
      const selection = await invoke<Workspace | null>(op);
      if (!selection) return;
      setWorkspace(selection);
      setFilter("");
      const last = load("last");
      const next = selection.paths.includes(last)
        ? last
        : selection.paths.length === 1
          ? selection.paths[0]
          : "";
      setTarget({ path: next, started: performance.now() });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  }
  useEffect(() => {
    console.info("port ready 1");
    void browse("boot");
  }, []);
  return (
    <div className="port">
      <aside className="repos">
        <div className="brand">
          <img src="icon.svg" alt="" />
          Gitilla <small>鸿蒙版</small>
          <div className="grow" />
          <button
            className="theme-toggle"
            aria-label="切换主题"
            title="切换主题"
            onClick={() => {
              applyTheme(light ? "gitilla" : "github-light");
              remember("theme", light ? "dark" : "light");
              setLight(!light);
            }}
          >
            <svg
              viewBox="0 0 24 24"
              width="17"
              height="17"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              {light ? (
                <path d="M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z" />
              ) : (
                <>
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5" />
                </>
              )}
            </svg>
          </button>
        </div>
        {workspace && (
          <div className="repo-filter">
            <Icon name="search" size={14} />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label="筛选仓库"
              placeholder="筛选仓库"
            />
            {filter && (
              <button aria-label="清除筛选" onClick={() => setFilter("")}>
                <Icon name="x" size={12} />
              </button>
            )}
          </div>
        )}
        <div className="port-group">
          {workspace && (
            <>
              本地仓库 <span>{workspace.paths.length}</span>
            </>
          )}
          <div className="grow" />
          <button
            className="pick"
            aria-label="打开工作区"
            title="打开工作区"
            disabled={locked || pending}
            onClick={() => browse("choose")}
          >
            <Icon name="folder-open" size={15} />
            打开
          </button>
        </div>
        {workspace && (
          <>
            <div className="repo-list">
              {workspace.paths
                .filter((p) => basename(p)?.toLowerCase().includes(filter.toLowerCase()))
                .map((p) => (
                  <button
                    key={p}
                    className={path === p ? "selected" : ""}
                    title={p}
                    disabled={locked || pending}
                    onClick={() => {
                      if (p !== path) void activate(p);
                    }}
                  >
                    <Icon name="folder-git-2" size={15} />
                    <span>{basename(p)}</span>
                  </button>
                ))}
            </div>
          </>
        )}
        {workspace && !workspace.saved && <div className="port-warn">当前授权仅本次有效</div>}
        {error && <div className="port-warn">{error}</div>}
      </aside>
      {path ? (
        <Repo key={path + ":" + target.started} path={path} lock={lock} started={target.started} />
      ) : (
        <div className="welcome">
          <img src="icon.svg" />
          <h1>{pending ? "请选择工作区" : workspace ? "选择一个本地仓库" : "打开你的 Git 仓库"}</h1>
          <p>
            {workspace
              ? "从左侧选择仓库，查看提交图和文件差异。"
              : "选择仓库或包含多个仓库的文件夹。确认后会在本机记住目录读写授权。"}
          </p>
          {!pending && !workspace && (
            <button className="primary" onClick={() => browse("choose")}>
              选择文件夹
            </button>
          )}
        </div>
      )}
    </div>
  );
}
applyTheme(load("theme") === "light" ? "github-light" : "gitilla");
createRoot(document.getElementById("root")!).render(
  <I18nProvider initialLanguage="en">
    <App />
  </I18nProvider>,
);
