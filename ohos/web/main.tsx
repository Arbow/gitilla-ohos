import { Assistant } from "./assistant";
import RewordDialog from "../../src/RewordDialog";
import SquashDialog from "../../src/SquashDialog";
import FileEditor, { FileDialog, type FileRequest, type FileDraft } from "../../src/FileEditor";
import useUndo from "../../src/UndoControls";
import { Collection, syncOne, Finder, Spaces } from "./collection";
import CommandPalette, { type Command, paletteEvent } from "../../src/CommandPalette";
import RepositoryTabs, { type TabStatus } from "../../src/RepositoryTabs";
import TerminalPanel from "../../src/TerminalPanel";
import useCommitOperation from "../../src/CommitOperationControls";
import Toasts from "../../src/Toasts";
import { ResetDialog } from "./reset";
import DiffPanel from "../../src/DiffPanel";
import type { DiffMode } from "../../src/diff";
import { RepositoryLayoutProvider } from "../../src/LayoutPreferences";
import { Manage, type Operation } from "./actions";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import HistoryGraph, { type History, type GitRef } from "../../src/HistoryGraph";
import { I18nProvider, useI18n } from "../../src/i18n";
import { Icon } from "../../src/WorkspaceControls";
import { useSettings, remember, load } from "./accounts";
import { useGitPreferences } from "../../src/gitPreferences";
import "../../src/RepositoryWorkspace.css";
import { Actions, type Prompt, Sync } from "./sync";
import { canFastForward, readGraphVisibility } from "../../src/graph";
import { Menu } from "./bridge";
import { watchToolbarMenus } from "./popup";
import { toWindowPoint } from "../../src/zoom";
import { invoke } from "./bridge";
import { Workflows } from "./workflows";
import { Browser, type Project } from "./platform";
import { Create } from "./create";
import "../../src/themes.css";
import "../../src/App.css";
import "./port.css";

type FileRow = { path: string; status: string };
type Changes = { staged: FileRow[]; unstaged: FileRow[]; conflicts: FileRow[] };
type Details = { files: FileRow[]; subject: string; message: string; author: string; timestamp: number };
type Workspace = { recent?: string[]; parent?: string; paths: string[]; saved: boolean };
const basename = (path: string) => path.split("/").pop();
function errorText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
type TabInfo = TabStatus & { branch: string | null; draft: boolean; live: number };
function Repo({
  active,
  report,
  path,
  lock,
  started,
  settings,
  browse,
}: {
  active: boolean;
  report: (path: string, v: TabInfo) => void;
  settings: ReturnType<typeof useSettings>;
  browse: () => void;
  path: string;
  lock: (v: boolean) => void;
  started: number;
}) {
  const terminalCommands = useRef<Command[]>([]);
  const [tool, showTool] = useState<"terminal" | "activity">();
  const [view, setView] = useState<"terminal" | "activity">("terminal");
  const { language, t } = useI18n();
  const [terminalDraft, prepare] = useState("");
  const [live, setLive] = useState(0);
  function show(which: "terminal" | "activity") {
    setView(which);
    showTool(which);
  }
  const [graph, setGraph] = useState<History>();
  const [visibility, setVisibility] = useState(() => readGraphVisibility(null));
  const [changes, setChanges] = useState<Changes>();
  const [revision, setRevision] = useState(0);
  const [id, select] = useState("");
  const [info, setInfo] = useState<Details>();

  const [operation, manage] = useState<Operation>();
  const [amend, setAmend] = useState("");
  const [finder, find] = useState(false);
  const [auto, setAuto] = useState(() => load("fetch:" + path) === "yes");
  const [reword, rewrite] = useState<string>(),
    [squash, combine] = useState<string[]>();
  const [edit, openEditor] = useState<FileRequest>();
  const [editing, begin] = useState<FileDraft>();
  function finishEdit() {
    openEditor(undefined);
    begin(undefined);
    chooseFile(undefined);
    changeSelection("");
    refresh();
  }
  const draft = useRef({ summary: "", description: "" });
  const hold = (v: boolean) => {
    lock(v);
    setBusy(v);
  };
  async function toggleAmend() {
    if (amend) {
      setAmend("");
      setSummary(draft.current.summary);
      setDescription(draft.current.description);
      return;
    }
    hold(true);
    try {
      const msg = await invoke<{ id: string; summary: string; description: string }>("head_message", {
        path,
      });
      draft.current = { summary, description };
      setSummary(msg.summary);
      setDescription(msg.description);
      setAmend(msg.id);
    } catch (e) {
      setError(errorText(e));
    } finally {
      hold(false);
    }
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [task, assist] = useState<"message" | "split" | "explain">();
  const [summary, setSummary] = useState("");
  const account = settings.identityFor(path);
  const author = account?.name || "",
    email = account?.email || "";
  const [description, setDescription] = useState("");
  const [prompt, ask] = useState<Prompt>();
  const { skipHooks } = useGitPreferences();
  const [search, setSearch] = useState<{ query: string; advanced: boolean; id: number }>();
  const [file, chooseFile] = useState<{ file: string; group: string }>();
  const diffLock = useRef(false);
  const [maximized, maximize] = useState(false);
  const [diffMode, setDiffMode] = useState<DiffMode>(() =>
    load("diffMode") === "split" ? "split" : load("diffMode") === "inline" ? "inline" : "hunk",
  );
  const [ignoreWS, ignore] = useState(() => load("ignoreWhitespace") === "true");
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
  useEffect(() => {
    const receive = (e: Event) => {
      if ((e as CustomEvent<string>).detail === path) refresh();
    };
    window.addEventListener("gitilla-refresh", receive);
    return () => window.removeEventListener("gitilla-refresh", receive);
  }, [path]);
  useEffect(() => {
    if (!active || busy) return;
    const focus = () => {
      if (!document.querySelector("dialog[open]")) refresh();
    };
    const shortcut = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.code === "KeyO" && !document.querySelector("dialog[open]")) {
        e.preventDefault();
        find(true);
      }
    };
    window.addEventListener("focus", focus);
    window.addEventListener("keydown", shortcut);
    const timer = auto
      ? setInterval(() => {
          if (!document.hidden && !document.querySelector("dialog[open]"))
            syncOne(path, false, true).catch((e) => setError(String(e)));
        }, 300000)
      : 0;
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", focus);
      window.removeEventListener("keydown", shortcut);
    };
  }, [path, active, busy, auto]);
  const changeSelection = (next: string) => {
    if (next === id) return;
    select(next);
    chooseFile(undefined);
    setInfo(undefined);
    setError("");
  };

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
  async function write(op: string, paths?: string[]) {
    if (busy) return;
    setBusy(true);
    lock(true);
    setError("");
    setNotice("");
    try {
      const result = await invoke<Changes & { id: string }>(op, {
        path,
        paths,
        id: op === "amend" ? amend : undefined,
        summary,
        description,
        author,
        email,
        skipHooks,
      });
      chooseFile(undefined);
      if (op === "commit" || op === "amend") {
        setAmend("");
        setDescription("");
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
              {group !== "conflicts" && (
                <button
                  disabled={busy}
                  aria-label={"文件操作 " + row.path}
                  onClick={() => manage({ mode: "files", file: row.path, id })}
                >
                  ···
                </button>
              )}
              {!id && group !== "conflicts" && (
                <button
                  disabled={busy}
                  title="编辑文件"
                  aria-label={"编辑 " + row.path}
                  onClick={() => openEditor({ action: "edit", path: row.path })}
                >
                  <Icon name="square-pen" size={14} />
                </button>
              )}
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
  const [reset, resetTo] = useState<{ id: string; mode: string; head: string; branch: string }>();
  const head = graph?.refs.find((x) => x.kind === "head")?.target || null;
  const undo = useUndo({
    repositoryPath: path,
    refreshRevision: revision,
    active: active && !busy,
    bare: false,
    operation: diffLock,
    busy,
    onBusyChange: hold,
    onRefresh: () => {
      setNotice("");
      chooseFile(undefined);
      changeSelection("");
      refresh();
    },
    identity: { author, email },
  });
  const fileTools = (["edit", "create", "delete"] as const).map((action) => ({
    id: "file-" + action,
    label: {
      edit: t("fileEditor.editFile"),
      create: t("fileEditor.newFile"),
      delete: t("file.delete"),
    }[action],
    run: () => openEditor({ action, path: action === "create" ? "" : file?.file || "" }),
  }));
  const seq = useCommitOperation({
    history: graph || null,
    localChanges: changes ? changed : null,
    repositoryPath: path,
    refreshRevision: revision,
    bare: false,
    operation: diffLock,
    busy,
    changesShown: !id,
    onBusyChange: hold,
    onRefresh: refresh,
    onWorktree: () => changeSelection(""),
    reveal: changeSelection,
    runTest: (command) => {
      prepare(command);
      show("terminal");
    },
    commitOptions: { author, email, skipHooks },
    undoEnabled: true,
  });
  const sources = (graph?.refs || [])
    .filter((x) => (x.kind === "local" && !x.current) || (x.kind === "remote" && !x.name.endsWith("/HEAD")))
    .map((x) => ({
      name: x.name,
      ref: "refs/" + (x.kind === "local" ? "heads/" : "remotes/") + x.name,
      remote: x.kind === "remote",
    }));
  useEffect(() => {
    report(path, {
      changes: changed,
      branch: branch || null,
      operation: seq.kind,
      conflicts: changes?.conflicts.length || 0,
      draft: !!(summary || description || amend),
      live,
    });
  }, [
    report,
    path,
    changed,
    branch,
    seq.kind,
    changes?.conflicts.length,
    summary,
    description,
    amend,
    live,
  ]);
  const lastActive = useRef(active);
  useEffect(() => {
    if (active && !lastActive.current) refresh();
    lastActive.current = active;
  }, [active]);
  useEffect(() => {
    if (!active) return;
    const keys = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey || e.code !== "Backquote") return;
      e.preventDefault();
      if (tool === "terminal") showTool(undefined);
      else show("terminal");
    };
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  }, [active, tool]);
  const mergeDisabled = seq.disabled || !branch || !sources.length;
  function mergeItems(ref: GitRef) {
    const source = "refs/" + (ref.kind === "local" ? "heads/" : "remotes/") + ref.name;
    const enabled = !mergeDisabled && sources.some((x) => x.ref === source);
    const item = (mode: "fast-forward" | "no-ff", label: string) => ({
      id: mode + source,
      text: label + " · " + ref.name + " → " + branch,
      enabled,
      action: () => seq.merge(source, mode, head, branch || null),
    });
    return [
      ...(canFastForward(graph?.commits || [], head, ref.target) ? [item("fast-forward", "快进")] : []),
      item("no-ff", "创建合并提交"),
    ];
  }
  const merge = (source: string | null) =>
    seq.openMerge(sources, source, head, branch || null, changed > 0);
  const searchCommands = useCallback(
    async (query: string) => {
      const rows = await invoke<History["commits"]>("repository_search_commits", { path, query });
      return rows.slice(0, 200).map((c) => ({
        id: "commit-" + c.id,
        label: c.subject,
        kind: "commit" as const,
        detail: c.id.slice(0, 10),
        run: () => changeSelection(c.id),
      }));
    },
    [path, id],
  );
  function commands(): Command[] {
    return [
      ...(["branch", "remote", "fetch", "pull", "push"] as const).map((mode) => ({
        id: mode,
        label: {
          branch: t("branch.create"),
          remote: t("sidebar.remotesHeading"),
          fetch: t("fetch.title"),
          pull: t("pull.title"),
          push: t("push.title"),
        }[mode],
        run: () => ask({ mode }),
      })),
      ...(["branches", "stash", "tags"] as const).map((mode) => ({
        id: mode,
        label: {
          branches: t("pipelines.refGroup.branches"),
          stash: t("stash.title"),
          tags: t("sidebar.tagsHeading"),
        }[mode],
        run: () => manage({ mode }),
      })),
      { id: "settings", label: t("settings.title"), run: () => settings.open("general") },
      { id: "refresh", label: t("common.refresh"), run: refresh },
      { id: "worktree", label: t("workflows.preflight.workingTree"), run: () => changeSelection("") },
      { id: "merge", label: t("merge.title"), disabled: mergeDisabled, run: () => merge(null) },
      { id: "bisect", label: t("bisect.menu"), disabled: seq.toolsLocked, run: () => seq.openBisect() },
      { id: "terminal", label: t("terminal.title"), run: () => show("terminal") },
      { id: "activity", label: t("activity.title"), run: () => show("activity") },
      ...terminalCommands.current,
      {
        id: "find-file",
        label: language === "zh" ? "查找文件" : language === "it" ? "Trova file" : "Find file",
        run: () => find(true),
      },
      ...fileTools,
      ...undo.commands,
      ...sources.map((x) => ({
        id: x.ref,
        label: x.name,
        detail: x.remote ? "检出并跟踪" : "切换分支",
        kind: "branch" as const,
        run: () =>
          x.remote ? manage({ mode: "branches", name: x.name }) : ask({ mode: "branch", name: x.name }),
      })),
    ];
  }
  return (
    <div className="project workspace-root" hidden={!active}>
      {task && active && (
        <Assistant
          task={task}
          path={path}
          id={task === "explain" ? id : ""}
          author={author}
          email={email}
          close={() => assist(undefined)}
          apply={(s, d) => {
            setSummary(s);
            setDescription(d);
          }}
        />
      )}
      <CommandPalette
        active={active && !busy}
        commands={commands}
        context={{ repository: basename(path) || path, branch: branch || "HEAD" }}
        searchCommits={searchCommands}
        onFilterCommits={(query, advanced) => setSearch({ query, advanced, id: Date.now() })}
      />
      <div className={"repo-bar" + (settings.panel.singleRowHeader ? "" : " multiline")}>
        <strong title={ms ? "提交图 " + ms + " ms" : path}>{basename(path)}</strong>
        <button className="branch" disabled={busy} onClick={() => ask({ mode: "branch" })}>
          <Icon name="git-branch" />
          {branch || (!graph ? "读取中…" : "HEAD")}
        </button>

        <button disabled={busy} onClick={() => ask({ mode: "pull" })}>
          <Icon name="arrow-down" />
          {t("pull.title")}
        </button>
        <button disabled={busy} onClick={() => ask({ mode: "push" })}>
          <Icon name="arrow-up" />
          {t("push.title")}
        </button>
        <div className="grow" />
        <button onClick={() => setSearch({ query: "", advanced: false, id: Date.now() })}>
          <Icon name="search" />
          搜索提交
        </button>
        <button onClick={() => changeSelection("")} className={!id ? "selected" : ""}>
          <Icon name="layers" size={14} />
          工作区 <small>{changes ? changed : "…"}</small>
        </button>
        <button
          aria-label="命令面板"
          title="命令面板 · Ctrl+P"
          onClick={() => window.dispatchEvent(new CustomEvent(paletteEvent))}
        >
          <Icon name="keyboard" />
        </button>
        {undo.toolbar}
        {active && settings.selector}
        <Actions
          find={() => find(true)}
          auto={auto}
          schedule={() => {
            remember("fetch:" + path, auto ? "no" : "yes");
            setAuto(!auto);
          }}
          files={fileTools.map((t) => t.run)}
          tools={show}
          merge={mergeDisabled ? undefined : () => merge(null)}
          bisect={busy || seq.toolsLocked ? undefined : () => seq.openBisect()}
          manage={(mode) => manage({ mode, id: mode === "tags" ? id : undefined })}
          disabled={busy}
          path={path}
          ask={ask}
          browse={browse}
          id={id}
        />
      </div>
      {finder && (
        <Finder
          path={path}
          close={() => find(false)}
          edit={(p) => openEditor({ path: p, action: "edit" })}
        />
      )}
      {undo.dialog}
      {reword && (
        <RewordDialog
          identity={{ author, email }}
          commitId={reword}
          repositoryPath={path}
          busy={busy}
          operation={diffLock}
          onBusyChange={hold}
          onClose={() => rewrite(undefined)}
          onRefresh={refresh}
          onReworded={(v) => {
            rewrite(undefined);
            changeSelection(v);
          }}
        />
      )}
      {squash && (
        <SquashDialog
          identity={{ author, email }}
          commitIds={squash}
          repositoryPath={path}
          busy={busy}
          operation={diffLock}
          onBusyChange={hold}
          onClose={() => combine(undefined)}
          onRefresh={refresh}
          onSquashed={(v) => {
            combine(undefined);
            changeSelection(v);
          }}
        />
      )}
      {edit && (
        <FileDialog
          request={edit}
          repositoryPath={path}
          operation={diffLock}
          onBusyChange={hold}
          onDraft={(item) => {
            openEditor(undefined);
            begin(item);
          }}
          onClose={() => openEditor(undefined)}
          onDeleted={finishEdit}
        />
      )}
      {editing && (
        <div className="diff-pane expanded">
          <FileEditor
            draft={editing}
            repositoryPath={path}
            active={active}
            operation={diffLock}
            onBusyChange={hold}
            onClose={() => begin(undefined)}
            onSaved={finishEdit}
          />
        </div>
      )}
      {seq.progress}
      {seq.dialog}
      {reset && (
        <ResetDialog
          identity={{ author, email }}
          path={path}
          target={reset}
          close={() => resetTo(undefined)}
          busy={busy}
          hold={hold}
          done={() => {
            resetTo(undefined);
            changeSelection("");
            chooseFile(undefined);
            setAmend("");
            refresh();
            setNotice("已重置当前分支");
          }}
        />
      )}
      {operation && (
        <Manage
          request={operation}
          path={path}
          author={author}
          email={email}
          busy={busy}
          lock={hold}
          close={() => manage(undefined)}
          done={(message) => {
            manage(undefined);

            changeSelection("");
            chooseFile(undefined);
            refresh();
            setNotice(message);
          }}
        />
      )}
      {prompt && (
        <Sync
          author={author}
          email={email}
          onFailure={refresh}
          path={path}
          prompt={prompt}
          busy={busy}
          close={() => ask(undefined)}
          lock={(v) => {
            lock(v);
            setBusy(v);
          }}
          done={(message) => {
            changeSelection("");
            refresh();
            setNotice(message);
            chooseFile(undefined);
          }}
        />
      )}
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
            active={active}
            repositoryPath={path}
            refreshRevision={revision}
            onRefresh={refresh}
            onHistory={onHistory}
            visibility={visibility}
            onVisibilityChange={setVisibility}
            selected={id || null}
            onSelect={changeSelection}
            onWorktree={() => changeSelection("")}
            onCreateBranch={(id) => ask({ mode: "branch", id })}
            onSettings={() => settings.open("graph")}
            compact={settings.panel.compactGraph}
            onCheckoutRef={(ref) => {
              if (ref.kind === "local") ask({ mode: "branch", name: ref.name });
              else manage({ mode: "branches", name: ref.name });
            }}
            onCherryPick={(commits) => seq.open("cherry-pick", commits, head, branch || null)}
            onReword={rewrite}
            onSquash={combine}
            onRevert={(commit) => seq.open("revert", [commit], head, branch || null)}
            onRebase={(onto, interactive) => void seq.openRebase(onto, interactive, head, branch || null)}
            onDrop={(ids, onto) => void seq.openRebase(onto, true, head, branch || null, ids)}
            mergeItems={mergeItems}
            onMerge={(ref, x, y) => {
              const [left, top] = toWindowPoint(x, y);
              void Menu.new({ items: mergeItems(ref) }).then((menu) => menu.popup({ x: left, y: top }));
            }}
            mergeDisabled={mergeDisabled}
            onReset={(id, mode) => {
              if (head && branch) resetTo({ id, mode, head, branch });
            }}
            onBisect={(ids) => seq.openBisect(ids)}
            commitOperationDisabled={seq.disabled || !branch}
            branchDisabled={busy}
            onTag={(id) => manage({ mode: "tags", id })}
            onTagMenu={(name) => manage({ mode: "tags", name })}
            onCheckoutCommit={(id) => manage({ mode: "checkout", id })}
            onStashAction={(id, action) => manage({ mode: "stash", id, action })}
            stashDisabled={busy}
            tagDisabled={busy}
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
                    <strong>{info.subject}</strong>{" "}
                    <button onClick={() => assist("explain")}>AI 解释</button>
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
              <input value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="提交说明" />
              <textarea
                value={description}
                rows={2}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="详细描述（可选）"
              />
              {(!author || !email) && (
                <button onClick={() => settings.open("accounts")}>
                  <Icon name="settings-2" />
                  设置提交账号
                </button>
              )}
              {!!changes?.staged.length && (
                <div className="ai-actions">
                  <button disabled={busy} onClick={() => assist("message")}>
                    AI 提交说明
                  </button>
                  {!amend && (
                    <button disabled={busy} onClick={() => assist("split")}>
                      拆分提交
                    </button>
                  )}
                </div>
              )}
              <label className="amend">
                <input type="checkbox" checked={!!amend} disabled={busy} onChange={toggleAmend} />{" "}
                {t("commitForm.amendLastCommit")}
                {amend && " · " + amend.slice(0, 8)}
              </label>
              <button
                className="primary"
                disabled={
                  busy ||
                  seq.toolsLocked ||
                  (!changes?.staged.length && !amend) ||
                  !summary.trim() ||
                  !author.trim() ||
                  !email.includes("@")
                }
                onClick={() => write(amend ? "amend" : "commit")}
              >
                {amend ? "重写上次提交" : "提交已暂存文件"}
              </button>
            </div>
          )}
        </aside>
      </div>
      {file && !editing && (
        <RepositoryLayoutProvider repositoryPath={path}>
          <div className={"diff-pane" + (maximized ? " expanded" : "")}>
            <DiffPanel
              active={active}
              key={id + "|" + file.group + "|" + file.file}
              repositoryPath={path}
              selection={{
                path: file.file,
                group:
                  file.group === "staged"
                    ? "staged"
                    : file.group === "conflicts"
                      ? "conflicts"
                      : "unstaged",
              }}
              commitId={id || undefined}
              refreshRevision={revision}
              operation={diffLock}
              externalBusy={busy}
              onBusyChange={hold}
              onRefresh={refresh}
              historyEnabled
              head={graph?.refs.find((x) => x.current)?.target}
              onSelectCommit={changeSelection}
              mode={diffMode}
              onModeChange={(v) => {
                setDiffMode(v);
                remember("diffMode", v);
              }}
              maximized={maximized}
              onToggleMaximize={() => maximize(!maximized)}
              onClose={() => {
                maximize(false);
                chooseFile(undefined);
              }}
              ignoreWhitespace={ignoreWS}
              onIgnoreWhitespaceChange={(v) => {
                ignore(v);
                remember("ignoreWhitespace", String(v));
              }}
              editorPreferences={settings.editor}
              onWordWrapChange={(wordWrap) => settings.updateEditor({ ...settings.editor, wordWrap })}
              onSplitConnectorsChange={(splitConnectors) =>
                settings.updateEditor({ ...settings.editor, splitConnectors })
              }
              onConflictResolved={() => {
                chooseFile(undefined);
                maximize(false);
                refresh();
              }}
            />
          </div>
        </RepositoryLayoutProvider>
      )}
      <TerminalPanel
        draft={terminalDraft}
        onDraftUsed={() => prepare("")}
        path={path}
        active={active}
        visible={!!tool}
        view={view}
        onViewChange={show}
        onHide={() => showTool(undefined)}
        onRefresh={refresh}
        refreshRevision={revision}
        busy={busy}
        onCommandsChange={(v) => {
          terminalCommands.current = v;
        }}
        onLiveCount={setLive}
      />
    </div>
  );
}

function App() {
  useEffect(watchToolbarMenus, []);
  const { t } = useI18n();
  const [flow, automation] = useState(false);
  const [panel, showPanel] = useState<"groups" | "trees" | "spaces">();
  const [workspace, setWorkspace] = useState<Workspace>();
  const [path, selectPath] = useState("");
  const [paths, setPaths] = useState<string[]>([]);
  const [mounted, mount] = useState<Record<string, number>>({});
  const [status, setStatus] = useState<Record<string, TabInfo>>({});
  const report = useCallback((p: string, v: TabInfo) => setStatus((prev) => ({ ...prev, [p]: v })), []);
  const [confirm, askClose] = useState<{ name: string; run: () => void }>();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (confirm) dialog.current?.showModal();
  }, [confirm]);
  const guard = (subset: string[], name: string, run: () => void) => {
    if (subset.some((p) => status[p]?.draft || status[p]?.live)) askClose({ name, run });
    else run();
  };
  function setTabs(list: string[], current: string) {
    setPaths(list);
    selectPath(current);
    remember("last", current);
    remember("open-tabs", JSON.stringify(list));
    const now = performance.now();
    mount((prev) =>
      Object.fromEntries(list.filter((x) => x === current || x in prev).map((x) => [x, prev[x] || now])),
    );
  }
  function closeTab(which: string) {
    if (locked || pending) return;
    const i = paths.indexOf(which);
    const remaining = paths.filter((x) => x !== which);
    guard([which], basename(which) || which, () => {
      setTabs(remaining, path !== which ? path : remaining[i] || remaining[i - 1] || "");
      setStatus((prev) => {
        const copy = { ...prev };
        delete copy[which];
        return copy;
      });
    });
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        !e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        locked ||
        pending ||
        !path ||
        document.querySelector("dialog[open]")
      )
        return;
      if (e.code === "Tab") {
        e.preventDefault();
        void activate(paths[(paths.indexOf(path) + (e.shiftKey ? -1 : 1) + paths.length) % paths.length]);
      }
      if (e.code === "KeyW") {
        e.preventDefault();
        closeTab(path);
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  });
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  const [locked, lock] = useState(false);
  const [pending, setPending] = useState(true);

  const settings = useSettings(path, locked);
  useEffect(() => {
    const show = () => browser(true);
    window.addEventListener("gitilla-cloud", show);
    return () => window.removeEventListener("gitilla-cloud", show);
  }, []);
  const [cloud, browser] = useState(false),
    [project, source] = useState<Project>();
  const [create, start] = useState<"init" | "clone">();
  useEffect(() => {
    const alert = (event: Event) => setError((event as CustomEvent<string>).detail);
    window.addEventListener("credential-warning", alert);
    return () => window.removeEventListener("credential-warning", alert);
  }, []);
  async function activate(next: string) {
    if (!locked && !pending) setTabs(paths.includes(next) ? paths : [...paths, next], next);
  }
  function browse(op: string) {
    if (op === "boot") return chooseWorkspace(op);
    guard(paths, "当前工作区", () => void chooseWorkspace(op));
  }
  async function chooseWorkspace(op: string, requested = "") {
    setPending(true);
    setError("");
    try {
      const selection = await invoke<Workspace | null>(op, { path: requested });
      if (!selection) return;
      setWorkspace(selection);
      setFilter("");
      const last = load("last");
      const next = selection.paths.includes(last)
        ? last
        : selection.paths.length === 1
          ? selection.paths[0]
          : "";
      let saved: string[] = [];
      try {
        const value = JSON.parse(load("open-tabs"));
        if (Array.isArray(value))
          saved = Array.from(new Set(value.filter((x) => selection.paths.includes(x))));
      } catch {}
      const selected = next || saved[0] || "";
      setTabs(selected && !saved.includes(selected) ? [...saved, selected] : saved, selected);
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
    <>
      {flow && path && <Workflows key={path} path={path} close={() => automation(false)} />}
      {settings.dialog}
      {panel === "spaces" && workspace && (
        <Spaces
          items={workspace.recent || []}
          close={() => showPanel(undefined)}
          removed={(v) => setWorkspace({ ...workspace, recent: workspace.recent?.filter((x) => x !== v) })}
        />
      )}
      {panel && panel !== "spaces" && workspace && (
        <Collection
          all={workspace.paths}
          tabs={paths}
          path={path}
          trees={panel === "trees"}
          close={() => showPanel(undefined)}
          open={(list) => {
            showPanel(undefined);
            setTabs(Array.from(new Set([...paths, ...list])), list[0]);
          }}
          update={(p, added) => {
            setWorkspace((prev) =>
              prev
                ? {
                    ...prev,
                    paths: added
                      ? [...new Set([...prev.paths, p])].sort()
                      : prev.paths.filter((v) => v !== p),
                  }
                : prev,
            );
            setFilter("");
          }}
        />
      )}
      {confirm && (
        <dialog className="sync-dialog" ref={dialog} onCancel={() => askClose(undefined)}>
          <header>
            <strong>关闭 {confirm.name}</strong>
          </header>
          <p>继续会关闭相关终端并清除未提交的说明草稿。文件改动会保留。</p>
          <footer>
            <button onClick={() => askClose(undefined)}>取消</button>
            <button
              className="primary"
              onClick={() => {
                askClose(undefined);
                confirm.run();
              }}
            >
              继续
            </button>
          </footer>
        </dialog>
      )}
      {cloud && (
        <Browser
          close={() => browser(false)}
          clone={
            workspace?.parent
              ? (p) => {
                  source(p);
                  browser(false);
                  start("clone");
                }
              : undefined
          }
        />
      )}
      {create && workspace?.parent && (
        <Create
          project={project}
          parent={workspace.parent}
          initial={create}
          close={() => {
            source(undefined);
            start(undefined);
          }}
          created={(newPath) => {
            setWorkspace({ ...workspace, paths: [...workspace.paths, newPath].sort() });
            source(undefined);
            start(undefined);
            setFilter("");
            void activate(newPath);
          }}
        />
      )}
      <div className="port" style={settings.style}>
        <aside className="repos">
          <div className="brand">
            <img src="icon.svg" alt="" />
            Gitilla <small>鸿蒙版</small>
            <div className="grow" />
            <button
              className="theme-toggle"
              title={t("settings.title") + " (Ctrl+,)"}
              aria-label={t("settings.title")}
              disabled={locked}
              onClick={() => settings.open("general")}
            >
              <Icon name="settings-2" size={18} />
            </button>
          </div>
          {workspace?.recent && workspace.recent.length > 1 && (
            <div className="create-actions">
              <select
                style={{ minWidth: 0, width: "100%" }}
                aria-label="切换已授权工作区"
                disabled={pending || locked}
                value={workspace.recent[0]}
                onChange={(e) => {
                  const dest = e.target.value;
                  guard(paths, "当前工作区", () => void chooseWorkspace("switch_space", dest));
                }}
              >
                {workspace.recent.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
              <button title="管理工作区授权" onClick={() => showPanel("spaces")}>
                管理
              </button>
            </div>
          )}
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
          {workspace?.parent && (
            <div className="create-actions">
              <button disabled={locked || pending} onClick={() => start("clone")}>
                <Icon name="arrow-down" size={14} />
                克隆
              </button>
              <button disabled={locked || pending} onClick={() => browser(true)}>
                远程平台
              </button>
              <button disabled={locked || pending} onClick={() => start("init")}>
                <Icon name="plus" size={14} />
                新建
              </button>
            </div>
          )}
          {workspace && workspace.paths.length > 0 && (
            <div className="create-actions">
              <button disabled={locked || pending} onClick={() => showPanel("groups")}>
                分组与同步
              </button>
              <button
                aria-label="自动化"
                disabled={!path || locked || pending}
                onClick={() => automation(true)}
              >
                自动化
              </button>
              {workspace.parent && (
                <button disabled={locked || pending || !path} onClick={() => showPanel("trees")}>
                  工作树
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
          {settings.warning && (
            <div className="port-warn">
              {settings.warning}
              <button onClick={settings.clear}>×</button>
            </div>
          )}
        </aside>
        <main className="tab-workspace has-repository">
          {paths.length > 0 && (
            <RepositoryTabs
              tabs={paths.map((p) => ({
                repository: {
                  name: basename(p) || p,
                  path: p,
                  head: null,
                  branch: status[p]?.branch || null,
                  gitDir: p + "/.git",
                  bare: false,
                },
                revision: 0,
              }))}
              activePath={path}
              showOpen={false}
              busy={locked || pending}
              busyPaths={new Set()}
              status={status}
              onSelect={activate}
              onClose={closeTab}
            />
          )}
          {paths
            .filter((p) => p in mounted)
            .map((p) => (
              <RepositoryLayoutProvider key={p} repositoryPath={p}>
                <Repo
                  active={p === path}
                  report={report}
                  path={p}
                  lock={lock}
                  started={mounted[p]}
                  settings={settings}
                  browse={() => browse("choose")}
                />
              </RepositoryLayoutProvider>
            ))}
          {!path && (
            <div className="welcome">
              <img src="icon.svg" />
              <h1>
                {pending
                  ? "请选择工作区"
                  : workspace
                    ? workspace.paths.length
                      ? "选择一个本地仓库"
                      : "新建或克隆仓库"
                    : "打开你的 Git 仓库"}
              </h1>
              <p>
                {workspace
                  ? workspace.paths.length
                    ? "从左侧选择仓库，查看提交图和文件差异。"
                    : "当前工作区没有仓库，可以从左侧克隆或新建。"
                  : "选择仓库或包含多个仓库的文件夹。确认后会在本机记住目录读写授权。"}
              </p>
              {!pending && !workspace && (
                <button className="primary" onClick={() => browse("choose")}>
                  选择文件夹
                </button>
              )}
            </div>
          )}
        </main>
      </div>
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <I18nProvider
    initialLanguage={
      load("gitilla.language") === "it" ? "it" : load("gitilla.language") === "en" ? "en" : "zh"
    }
  >
    <Toasts />
    <App />
  </I18nProvider>,
);
