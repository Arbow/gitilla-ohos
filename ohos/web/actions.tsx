import { useI18n } from "../../src/i18n";
import { useState, useEffect, useRef } from "react";
import { invoke } from "./bridge";
import { useCredentials } from "./create";
import { useGitPreferences } from "../../src/gitPreferences";
import { Icon } from "../../src/WorkspaceControls";

const titles = {
  branches: "pipelines.refGroup.branches",
  tags: "sidebar.tagsHeading",
  stash: "stash.title",
  files: "file.actions",
  checkout: "branch.checkoutTitle",
};
export type Operation = {
  mode: keyof typeof titles;
  name?: string;
  id?: string;
  file?: string;
  action?: string;
};
type DeletionPreview = {
  head: string;
  total: string;
  losses: Array<{
    name: string;
    merged: boolean;
    onlyHere: number;
    commits: Array<{ shortSha: string; subject: string }>;
  }>;
};
type Ref = { kind: string; id: string; name: string; upstream: string };
type Info = { branch: string; remotes: { name: string; push: string | null }[] };
type Saved = { selector: string; id: string; message: string };
export function Manage({
  path,
  request,
  busy,
  author,
  email,
  lock,
  close,
  done,
}: {
  path: string;
  request: Operation;
  busy: boolean;
  author: string;
  email: string;
  lock: (b: boolean) => void;
  close: () => void;
  done: (message: string, undo?: string) => void;
}) {
  const dlg = useRef<HTMLDialogElement>(null);
  const { t } = useI18n();
  const { mode, file } = request;
  const { skipHooks } = useGitPreferences();
  const [refs, setRefs] = useState<Ref[]>([]),
    [info, setInfo] = useState<Info>(),
    [stashes, setStashes] = useState<Saved[]>([]);
  const [selected, pick] = useState(""),
    [text, type] = useState(""),
    [note, describe] = useState(""),
    [track, setTrack] = useState(""),
    [remote, setRemote] = useState(""),
    [error, warn] = useState(""),
    [details, show] = useState(""),
    [confirm, ask] = useState("");
  const [marked, mark] = useState<string[]>([]);
  const [preview, review] = useState<DeletionPreview>();
  const [allowLoss, allow] = useState(false);
  const localChoices = refs.filter((x) => x.kind === "heads" && x.name !== info?.branch);
  const branches = localChoices
    .filter((x) => marked.includes(x.name))
    .map(({ name, id }) => ({ name, id }));
  const force = !!preview?.losses.some((x) => !x.merged);
  function chooseBranches(names: string[]) {
    mark(names);
    review(undefined);
    allow(false);
    ask("");
    warn("");
  }
  const [head, setHead] = useState(request.id || "");
  const targets = refs.filter((x) => (mode === "tags" ? x.kind === "tags" : x.kind !== "tags"));
  const ref = targets.find((x) => x.kind + "/" + x.name === selected);
  const active = ref?.kind === "heads" && info?.branch === ref.name;
  const isRemote = ref?.kind === "remotes";
  const upstream = isRemote ? ref.name.split("/")[0] : remote;
  const url = info?.remotes.find((x) => x.name === upstream)?.push || "";
  const auth = useCredentials(url);
  function select(x?: Ref) {
    chooseBranches(x?.kind === "heads" ? [x.name] : []);
    pick(x ? x.kind + "/" + x.name : "");
    setTrack(x?.upstream || "");
    type(x?.kind === "remotes" ? x.name.slice(x.name.indexOf("/") + 1) : "");
    show("");
    warn("");
    ask("");
  }
  useEffect(() => {
    dlg.current?.showModal();
    let live = true;
    (async () => {
      if (mode === "files" || mode === "checkout") {
        setInfo({ branch: "", remotes: [] });
        return;
      }
      if (mode === "stash") {
        const s = await invoke<Saved[]>("stashes", { path });
        if (live) {
          setStashes(s);
          pick(request.id || s[0]?.id || "");
          setInfo({ branch: "", remotes: [] });
        }
        return;
      }
      const [list, data] = await Promise.all([
        invoke<Ref[]>("references", { path }),
        invoke<Info>("sync_info", { path }),
      ]);
      if (!live) return;
      setRefs(list);
      setInfo(data);
      setRemote(data.remotes[0]?.name || "");
      const local = list.find((x) => x.kind === "heads" && x.name === data.branch);
      if (!head) setHead(local?.id || "");
      const subset = list.filter((x) => (mode === "tags" ? x.kind === "tags" : x.kind !== "tags"));
      select(
        subset.find((x) => x.name === request.name) || (mode === "tags" ? subset[0] : local || subset[0]),
      );
    })().catch((e) => live && warn(String(e)));
    return () => {
      live = false;
    };
  }, []);
  async function run(op: string, label: string, args: object = {}, danger = false, network = false) {
    if (busy) return;
    warn("");
    const key = op + JSON.stringify(args);
    if (danger && key !== confirm) {
      ask(key);
      return;
    }
    lock(true);
    ask("");
    try {
      const result = await invoke<any>(op, {
        path,
        author,
        email,
        skipHooks,
        confirm: danger,
        ...args,
        ...(network ? { remote: upstream, url, ...auth.consume() } : {}),
      });
      if (op === "deletion_preview") {
        review(result);
        allow(false);
        return;
      }
      if (op === "tag_details") {
        show(result);
        return;
      }
      done(
        result?.conflicts ? "存在冲突，请在工作区处理" : label + " · 已完成",
        op === "discard" ? result : undefined,
      );
    } catch (e) {
      warn(String(e));
    } finally {
      lock(false);
    }
  }
  function action(
    op: string,
    label: string,
    args: object = {},
    danger = false,
    disabled = false,
    network = false,
  ) {
    const armed = confirm === op + JSON.stringify(args);
    return (
      <button
        type="button"
        data-op={op}
        className={armed ? "primary" : ""}
        disabled={disabled || busy}
        onClick={() => run(op, label, args, danger, network)}
      >
        {armed ? "确认" + label : label}
      </button>
    );
  }
  const tag = { target: ref?.name, id: ref?.id },
    branch = { branch: ref?.name, id: ref?.id };
  const paths = file ? [file] : [];
  return (
    <dialog
      className="sync-dialog management"
      ref={dlg}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <strong>
          {t(titles[mode])} · {path.split("/").pop()}
        </strong>
        <button disabled={busy} onClick={close} aria-label="关闭">
          <Icon name="x" />
        </button>
      </header>
      {info && (
        <fieldset disabled={busy} onChange={() => ask("")}>
          {mode === "checkout" && (
            <>
              <p>将以分离 HEAD 打开 {head.slice(0, 12)}</p>
              {action("checkout_detached", "检出提交", { id: head }, true)}
            </>
          )}
          {mode === "files" && (
            <>
              <p>{file || "全部工作区改动"}</p>
              {head ? (
                action("restore", "用此提交恢复文件", { id: head, paths }, true)
              ) : (
                <>
                  {file && (
                    <div>
                      {action("ignore", "添加到 .gitignore", { paths }, true)}
                      {action("untrack", "停止跟踪并保留文件", { paths }, true)}
                    </div>
                  )}
                  <p>丢弃会移除所选文件的暂存和未暂存改动。首次提交前无法撤销。</p>
                  {action("discard", "丢弃改动", { paths }, true, !paths.length)}
                </>
              )}
            </>
          )}
          {(mode === "stash" || (mode === "files" && !head)) && (
            <>
              <label>
                Stash 说明
                <input
                  placeholder={file ? "仅保存所选文件" : "保存全部改动，含未跟踪文件"}
                  value={note}
                  onChange={(e) => describe(e.target.value)}
                />
              </label>
              {action("stash_save", "新建 Stash", { summary: note, paths })}
              {mode === "stash" &&
                (stashes.length ? (
                  <>
                    <label>
                      已保存
                      <select value={selected} onChange={(e) => pick(e.target.value)}>
                        {stashes.map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.selector} · {x.message}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div>
                      <label>
                        移出 Stash 的文件
                        <input
                          placeholder="仓库相对路径"
                          value={text}
                          onChange={(e) => type(e.target.value)}
                        />
                      </label>
                      {action(
                        "stash_remove_file",
                        "移除此文件",
                        { id: selected, file: text },
                        true,
                        !text || !selected,
                      )}
                      {["apply", "pop", "drop"].map((k, i) => (
                        <span key={k} className={request.action === k ? "preferred" : ""}>
                          {action(
                            "stash_" + k,
                            ["应用", "应用并移除", "删除"][i],
                            { id: selected },
                            true,
                            !stashes.some((s) => s.id === selected),
                          )}
                        </span>
                      ))}
                    </div>
                  </>
                ) : (
                  <p>没有已保存的 Stash</p>
                ))}
            </>
          )}
          {mode === "tags" && (
            <>
              <label>
                在 {head.slice(0, 10) || "HEAD"} 上创建标签
                <input placeholder="标签名称" value={text} onChange={(e) => type(e.target.value)} />
              </label>
              <input
                aria-label="标签说明"
                placeholder="留空创建轻量标签"
                value={note}
                onChange={(e) => describe(e.target.value)}
              />
              {action(
                "tag_create",
                "创建标签",
                { id: head, target: text.trim(), summary: note },
                false,
                !head || !text.trim(),
              )}
            </>
          )}
          {(mode === "tags" || mode === "branches") && targets.length > 0 && (
            <label>
              {mode === "tags" ? "已有标签" : "本地与远程分支"}
              <select
                value={selected}
                onChange={(e) => select(targets.find((x) => x.kind + "/" + x.name === e.target.value))}
              >
                {targets.map((x) => (
                  <option key={x.kind + "/" + x.name} value={x.kind + "/" + x.name}>
                    {x.kind === "heads" && x.name === info.branch ? "✓ " : ""}
                    {x.name} · {x.id.slice(0, 8)}
                    {x.upstream ? " → " + x.upstream : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          {mode === "branches" && ref && (
            <>
              {!isRemote ? (
                <>
                  <div>
                    {!active && action("branch_switch", "切换分支", branch)}
                    {active && action("undo_commit", "撤回上次提交并保留暂存", branch, true)}
                  </div>
                  <label>
                    新名称
                    <input value={text} onChange={(e) => type(e.target.value)} />
                  </label>
                  {action(
                    "branch_rename",
                    "重命名",
                    { ...branch, target: text.trim() },
                    false,
                    !text.trim(),
                  )}
                  <label>
                    跟踪分支
                    <select value={track} onChange={(e) => setTrack(e.target.value)}>
                      <option value="">不跟踪</option>
                      {refs
                        .filter((x) => x.kind === "remotes")
                        .map((x) => (
                          <option key={x.name}>{x.name}</option>
                        ))}
                    </select>
                  </label>
                  {action(
                    "branch_track",
                    "更新跟踪关系",
                    { ...branch, target: track },
                    false,
                    track === ref.upstream,
                  )}
                  {localChoices.length > 0 && (
                    <details className="branch-deletion">
                      <summary>删除本地分支 · 已选 {branches.length}</summary>
                      <section>
                        {localChoices.map((x) => (
                          <label key={x.name} className="check">
                            <input
                              type="checkbox"
                              checked={marked.includes(x.name)}
                              onChange={(e) =>
                                chooseBranches(
                                  e.target.checked
                                    ? [...marked, x.name]
                                    : marked.filter((v) => v !== x.name),
                                )
                              }
                            />
                            {x.name}
                          </label>
                        ))}
                      </section>
                      {action(
                        "deletion_preview",
                        "预览删除影响",
                        { branches },
                        false,
                        !branches.length || branches.length > 32,
                      )}
                      {preview && (
                        <>
                          <p>本次删除后，将有 {preview.total} 个提交无法从其余分支、标签或 HEAD 找到。</p>
                          {preview.losses.map((x) => (
                            <p key={x.name}>
                              <strong>{x.name}</strong> · {x.merged ? "已合并" : "未合并"} · 独有{" "}
                              {x.onlyHere} 个提交
                              {x.commits.map((c) => (
                                <span key={c.shortSha}>
                                  <br />
                                  {c.shortSha} {c.subject}
                                </span>
                              ))}
                            </p>
                          ))}
                          {force && (
                            <label className="check">
                              <input
                                type="checkbox"
                                checked={allowLoss}
                                onChange={(e) => allow(e.target.checked)}
                              />
                              允许强制删除未合并的分支
                            </label>
                          )}
                          {action(
                            "delete_locals",
                            "删除所选 " + branches.length + " 个分支",
                            { id: preview.head, branches, force },
                            true,
                            force && !allowLoss,
                          )}
                        </>
                      )}
                    </details>
                  )}
                </>
              ) : (
                <>
                  <label>
                    本地分支名称
                    <input value={text} onChange={(e) => type(e.target.value)} />
                  </label>
                  {action("branch_checkout", "检出并跟踪", {
                    remote: upstream,
                    id: ref.id,
                    branch: ref.name.slice(upstream.length + 1),
                    target: text.trim(),
                  })}
                </>
              )}
            </>
          )}
          {mode === "tags" && ref && (
            <>
              <div>
                {action("tag_details", "查看说明", tag)}
                {action("checkout_detached", "检出标签", { id: ref.id }, true)}
                {action("tag_delete", "删除本地标签", tag, true)}
              </div>
              {info.remotes.length > 0 && (
                <label>
                  远程
                  <select value={remote} onChange={(e) => setRemote(e.target.value)}>
                    {info.remotes.map((x) => (
                      <option key={x.name}>{x.name}</option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
          {ref && url && (mode === "tags" || isRemote) && (
            <details>
              <summary>远程操作 · {upstream}</summary>
              <p>{url}</p>
              {auth.fields}
              <div>
                {isRemote ? (
                  action(
                    "remote_branch_delete",
                    "删除远程分支",
                    { branch: ref.name.slice(upstream.length + 1), id: ref.id },
                    true,
                    false,
                    true,
                  )
                ) : (
                  <>
                    {action("tag_push", "推送标签", tag, true, false, true)}
                    {action("tag_remote_delete", "删除远程标签", tag, true, false, true)}
                  </>
                )}
              </div>
            </details>
          )}
          {details && <p>{details}</p>}
        </fieldset>
      )}
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}
