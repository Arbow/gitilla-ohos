import { useState, useEffect, useRef } from "react";
import { invoke } from "./bridge";
import { load, remember } from "./accounts";

const labels = {
  fetch: "抓取",
  prune: "抓取并清理远程跟踪分支",
  branch_switch: "切换到",
  pull: "拉取同名分支 · 快进",
  merge_ff: "快进合并来源",
  tag_create: "创建标签",
  push: "推送当前分支到同名分支",
};
type Kind = keyof typeof labels;
type Step = { kind: Kind; value: string };
type Plan = { name: string; remote: string; steps: Step[] };
type Info = { branch: string; remotes: { name: string; url?: string; push?: string }[] };
function read(key: string): Plan[] {
  try {
    const raw = JSON.parse(load(key));
    if (Array.isArray(raw))
      return raw.filter(
        (p) =>
          typeof p?.name === "string" &&
          typeof p.remote === "string" &&
          Array.isArray(p.steps) &&
          p.steps.length <= 50 &&
          p.steps.every(
            (x: Step) =>
              Object.prototype.hasOwnProperty.call(labels, x.kind) && typeof x.value === "string",
          ),
      );
  } catch {}
  return [];
}
function need(k: Kind) {
  return ["branch_switch", "merge_ff", "tag_create"].includes(k);
}
function network(k: Kind) {
  return ["fetch", "prune", "pull", "push"].includes(k);
}
export function Workflows({ path, close }: { path: string; close: () => void }) {
  const key = "automation:" + path;
  const empty: Plan = {
    name: "同步",
    remote: "origin",
    steps: [
      { kind: "fetch", value: "" },
      { kind: "pull", value: "" },
    ],
  };
  const ref = useRef<HTMLDialogElement>(null),
    stop = useRef(false);
  const [plans, set] = useState(() => read(key)),
    [plan, edit] = useState(plans[0] || empty);
  const [busy, lock] = useState(false),
    [msg, report] = useState(""),
    [cursor, at] = useState(0);
  const [preview, review] = useState<{ info: Info; tip: string }>();
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  function change(p: Plan) {
    edit(p);
    review(undefined);
    report("");
    at(0);
  }
  function persist(remove = false) {
    const next = plans.filter((x) => x.name !== plan.name);
    if (!remove) next.unshift(plan);
    if (!remember(key, JSON.stringify(next))) {
      report("本地存储不足");
      return;
    }
    set(next);
    change(next[0] || empty);
    report(remove ? "已删除" : "已保存");
  }
  function update(i: number, s?: Step) {
    const steps = plan.steps.slice();
    if (s) steps[i] = s;
    else steps.splice(i, 1);
    change({ ...plan, steps });
  }
  const info = () => invoke<Info>("sync_info", { path });
  const tip = () => invoke<string>("workflow_tip", { path });
  const remote = (r: Info) => r.remotes.find((x) => x.name === plan.remote);
  const valid =
    plan.name.trim() && plan.steps.length && plan.steps.every((s) => !need(s.kind) || s.value.trim());
  async function prepare() {
    lock(true);
    report("");
    try {
      const r = await info();
      if (
        plan.steps.some((s) => network(s.kind) && !(s.kind === "push" ? remote(r)?.push : remote(r)?.url))
      )
        throw Error("请先配置有效的远程仓库");
      review({ info: r, tip: await tip() });
    } catch (e) {
      report(String(e));
    } finally {
      lock(false);
    }
  }
  async function run() {
    if (!preview || busy) return;
    lock(true);
    review(undefined);
    stop.current = false;
    let branch = preview.info.branch;
    try {
      let expected = preview.tip;
      for (let i = cursor; i < plan.steps.length; i++) {
        if (stop.current) {
          report("已停止，之前完成的步骤保留");
          return;
        }
        const { kind, value } = plan.steps[i];
        report("正在执行 " + labels[kind]);
        const r = await info();
        if (r.branch !== branch || expected !== (await tip())) throw Error("仓库状态已改变，请重新预览");
        if (network(kind)) {
          const url = kind === "push" ? remote(r)?.push : remote(r)?.url;
          if (!url || JSON.stringify(remote(r)) !== JSON.stringify(remote(preview.info)))
            throw Error("远端发生变化");
          const username = load("httpsUser");
          const useSaved =
            url.startsWith("https://") && (await invoke<boolean>("credential_status", { url, username }));
          const fingerprint = load(
            "sshHost:" +
              url
                .split("@")
                .pop()
                ?.split(url.startsWith("ssh://") ? "/" : ":")[0],
          );
          if (url.includes("@") && !fingerprint) throw Error("请先在同步窗口核对 SSH 指纹并保存密钥授权");
          await invoke(kind === "prune" ? "fetch" : kind, {
            path,
            url,
            remote: plan.remote,
            username,
            useSaved,
            fingerprint,
            reuseKey: true,
            proxy: load("proxy"),
            branch,
            target: branch,
            prune: kind === "prune",
          });
        } else if (kind === "branch_switch") {
          await invoke(kind, { path, branch: value });
          branch = value;
        } else if (kind === "merge_ff" || kind === "tag_create") {
          await invoke(kind, { path, branch, target: value, id: kind === "tag_create" ? expected : "" });
        } else throw Error("未知步骤");
        at(i + 1);
        if (i + 1 < plan.steps.length) expected = await tip();
      }
      report("全部完成");
    } catch (e) {
      report("已停止 · " + String(e));
    } finally {
      lock(false);
      window.dispatchEvent(new CustomEvent("gitilla-refresh", { detail: path }));
    }
  }
  return (
    <dialog
      className="cloud sync-dialog flow"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <strong>自动化 · {path.split("/").pop()}</strong>
        <button onClick={close} disabled={busy}>
          关闭
        </button>
      </header>
      <fieldset disabled={busy || !!preview}>
        <footer>
          <select value={plans.indexOf(plan)} onChange={(e) => change(plans[+e.target.value] || empty)}>
            <option value={-1}>新建或编辑</option>
            {plans.map((p, i) => (
              <option key={i} value={i}>
                {p.name}
              </option>
            ))}
          </select>
          <input
            placeholder="流程名称"
            value={plan.name}
            onChange={(e) => change({ ...plan, name: e.target.value })}
          />
          <input
            placeholder="远程名称"
            value={plan.remote}
            onChange={(e) => change({ ...plan, remote: e.target.value })}
          />
        </footer>
        {plan.steps.map((s, i) => (
          <footer key={i}>
            <b>{i < cursor ? "✓" : i + 1}</b>
            <select value={s.kind} onChange={(e) => update(i, { kind: e.target.value as Kind, value: "" })}>
              {Object.entries(labels).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
            {need(s.kind) && (
              <input
                value={s.value}
                placeholder={s.kind === "tag_create" ? "标签名" : "本地分支"}
                onChange={(e) => update(i, { ...s, value: e.target.value })}
              />
            )}
            <button
              disabled={!i}
              onClick={() => {
                const steps = plan.steps.slice();
                steps.splice(i, 1);
                steps.splice(i - 1, 0, s);
                change({ ...plan, steps });
              }}
            >
              上移
            </button>
            <button onClick={() => update(i)}>移除</button>
          </footer>
        ))}
        <footer>
          <button
            disabled={plan.steps.length >= 50}
            onClick={() => update(plan.steps.length, { kind: "fetch", value: "" })}
          >
            添加步骤
          </button>
          <button disabled={!valid} onClick={() => persist()}>
            保存同名流程
          </button>
          <button disabled={!plans.includes(plan)} onClick={() => persist(true)}>
            删除流程
          </button>
          {cursor > 0 && <button onClick={() => change(plan)}>重置进度</button>}
          <button className="primary" disabled={!valid || cursor === plan.steps.length} onClick={prepare}>
            {cursor ? "继续预览" : "预览执行"}
          </button>
        </footer>
      </fieldset>
      {preview && (
        <>
          <p>
            从 {preview.info.branch} · {preview.tip.slice(0, 9)} 开始，按顺序执行第 {cursor + 1}{" "}
            步及后续步骤。失败时保留已完成的操作。推送会更新远端。
          </p>
          <pre>
            {remote(preview.info)?.url} {remote(preview.info)?.push}
          </pre>
          <footer>
            <button onClick={() => review(undefined)}>返回编辑</button>
            <button className="primary" onClick={run}>
              确认执行
            </button>
          </footer>
        </>
      )}
      {busy && <button onClick={() => (stop.current = true)}>当前步骤后停止</button>}
      <p role="status">{msg}</p>
    </dialog>
  );
}
