import { useEffect, useRef, useState } from "react";
import { invoke } from "./bridge";
export function ResetDialog({
  path,
  identity,
  target,
  hold,
  close,
  done,
  busy,
}: {
  path: string;
  identity: { author: string; email: string };
  target: { id: string; head: string; branch: string; mode: string };
  hold: (v: boolean) => void;
  close: () => void;
  done: () => void;
  busy: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [preview, set] = useState<{ leaving: number; arriving: number }>();
  const [error, warn] = useState("");
  const [hard, agree] = useState(false);
  const { id, mode, head, branch } = target;
  useEffect(() => {
    ref.current?.showModal();
    invoke<{ leaving: number; arriving: number }>("repository_reset_preview", { path, id })
      .then(set)
      .catch((e) => warn(String(e)));
  }, [path, id]);
  async function apply() {
    hold(true);
    try {
      await invoke("reset", {
        ...identity,
        path,
        id,
        target: mode,
        expectedHead: head,
        expectedBranch: branch,
        confirm: true,
      });
      done();
    } catch (e) {
      warn(String(e));
    } finally {
      hold(false);
    }
  }
  return (
    <dialog
      className="sync-dialog"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <strong>Reset · {mode}</strong>
      </header>
      <p>
        {branch} · {head.slice(0, 10)} → {id.slice(0, 10)}
      </p>
      {preview && (
        <p>
          移出当前分支 {preview.leaving} 个提交，移入 {preview.arriving} 个提交
        </p>
      )}
      <p>
        {mode === "soft"
          ? "保留暂存区和工作区"
          : mode === "mixed"
            ? "重置暂存区，保留工作区"
            : "暂存区与工作区会被目标版本覆盖。未提交的改动可能永久丢失。"}
      </p>
      {mode === "hard" && (
        <label className="check">
          <input type="checkbox" checked={hard} onChange={(e) => agree(e.target.checked)} />
          确认丢弃本地改动
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button disabled={busy} onClick={close}>
          取消
        </button>
        <button
          className="primary"
          disabled={busy || !preview || (mode === "hard" && !hard)}
          onClick={apply}
        >
          确认重置
        </button>
      </footer>
    </dialog>
  );
}
