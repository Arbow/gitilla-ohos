import { useEffect, useId, useState } from "react";
import { invoke } from "./bridge";
const services = {
  openrouter: { name: "OpenRouter", models: ["openai/gpt-4o-mini", "deepseek/deepseek-v4-pro"] },
  deepseek: { name: "DeepSeek", models: ["deepseek-flash", "deepseek-v4-pro"] },
  zen: { name: "OpenCode Zen", models: ["deepseek-v4-pro", "kimi-k2.5", "glm-5.3", "qwen3.8-max"] },
};
type Provider = keyof typeof services;
function get(key: string) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}
function put(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}
function modelKey(p: Provider) {
  return p === "openrouter" ? "assistant.model" : "assistant.model." + p;
}
function modelFor(p: Provider) {
  return get(modelKey(p)) || services[p].models[0];
}
export function useProvider() {
  const [provider, choose] = useState<Provider>(() => {
    const p = get("assistant.provider");
    return p === "deepseek" || p === "zen" ? p : "openrouter";
  });
  const [model, select] = useState(() => modelFor(provider)),
    [saved, status] = useState(false),
    [pending, wait] = useState(false),
    [error, warn] = useState("");
  const service = services[provider];
  useEffect(() => {
    let active = true;
    invoke<boolean>("platform", { provider, action: "status" })
      .then((v) => {
        if (active) status(v);
      })
      .catch(() => {
        if (active) warn("无法查询系统密钥");
      });
    return () => {
      active = false;
    };
  }, [provider]);
  function switchTo(p: Provider) {
    choose(p);
    status(false);
    warn("");
    select(modelFor(p));
    put("assistant.provider", p);
  }
  function change(s: string) {
    select(s);
    put(modelKey(provider), s.trim());
  }
  async function forget() {
    wait(true);
    warn("");
    try {
      await invoke("platform", { provider, action: "forget" });
      status(false);
    } catch (e) {
      warn(String(e));
    } finally {
      wait(false);
    }
  }
  return { provider, model, service, saved, status, pending, error, switchTo, change, forget };
}
export function ProviderPicker({
  value: v,
  reset,
}: {
  value: ReturnType<typeof useProvider>;
  reset?: () => void;
}) {
  const id = useId();
  return (
    <div className="identity-option">
      <label>
        AI 供应商
        <select
          aria-label="AI 供应商"
          className="settings-select"
          disabled={v.pending}
          value={v.provider}
          onChange={(e) => {
            reset?.();
            v.switchTo(e.target.value as Provider);
          }}
        >
          {Object.entries(services).map(([key, s]) => (
            <option key={key} value={key}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        模型 ID
        <input
          className="settings-input"
          aria-label="模型"
          list={id}
          value={v.model}
          onChange={(e) => v.change(e.target.value)}
        />
      </label>
      <datalist id={id}>
        {v.service.models.map((x) => (
          <option key={x} value={x} />
        ))}
      </datalist>
      {v.provider === "zen" && (
        <small>请使用 OpenCode Zen 支持 Chat Completions 的模型 ID，省略 opencode/ 前缀。</small>
      )}
      {v.saved && (
        <button className="settings-button" disabled={v.pending} onClick={v.forget}>
          移除 {v.service.name} 密钥
        </button>
      )}
      {v.error && <p role="alert">{v.error}</p>}
    </div>
  );
}
export function AISettings() {
  const p = useProvider();
  return (
    <>
      <ProviderPicker value={p} />
      <small>
        提交说明、解释和拆分共用此选择。首次生成时输入 API 密钥，可在成功后按供应商保存到本机系统凭据。
      </small>
    </>
  );
}
