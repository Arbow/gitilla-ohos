import { useEffect, useState } from "react";
import { useI18n } from "../../src/i18n";
import { readGitAccounts, type GitAccount, type RepositoryGitAccount } from "../../src/gitAccounts";
import ThemeSettings, { type SettingsSection } from "../../src/ThemeSettings";
import GitAccountSelector from "../../src/GitAccountSelector";
import { applyTheme, resolveTheme, systemDarkQuery } from "../../src/themes";
import { readEditorPreferences, codeStyleProperties } from "../../src/editorPreferences";
import { readPanelPreferences } from "../../src/panelPreferences";
import { readZoom } from "../../src/zoom";
import { AISettings } from "./providers";
import { invoke } from "./bridge";

export function load(key: string) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}
export function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
function accountsFromStorage() {
  const accounts = readGitAccounts(load("gitilla.gitAccounts"));
  const name = load("author"),
    email = load("email");
  if (!load("gitilla.gitAccounts") && name && email)
    accounts.push({ id: "legacy", name, email, sshKeyPath: "" });
  return accounts;
}
function DesktopOptions() {
  const [enabled, toggle] = useState(false),
    [error, warn] = useState("");
  useEffect(() => {
    invoke<boolean>("tray")
      .then(toggle)
      .catch((e) => warn(String(e)));
  }, []);
  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          checked={enabled}
          onChange={async (e) => {
            const value = e.target.checked;
            try {
              warn("");
              toggle(await invoke<boolean>("tray", { action: value ? "enable" : "disable" }));
            } catch (e) {
              warn(String(e));
            }
          }}
        />
        关闭窗口时隐藏到托盘
      </label>
      <p>默认关闭。启用后可点击图标恢复窗口，右键退出。托盘不可用时仍正常关闭。</p>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
export function useSettings(path: string, locked: boolean) {
  const { t } = useI18n();
  const [accounts, setAccounts] = useState(accountsFromStorage);
  const [selected, setSelected] = useState<SettingsSection>();
  const [local, setLocal] = useState<Record<string, { name: string; email: string }>>({});
  const [defaultId, setDefault] = useState(() => load("defaultIdentity") || accounts[0]?.id || "");
  const [choices, select] = useState<Record<string, string>>({});
  const [warning, warn] = useState("");
  const [theme, setTheme] = useState(() =>
    resolveTheme(load("gitilla.theme") || (load("theme") === "light" ? "github-light" : "gitilla")),
  );
  const [panel, panels] = useState(() => readPanelPreferences(load("panels")));
  const [editor, edit] = useState(() => readEditorPreferences(load("editor")));
  const [zoom, scale] = useState(() => readZoom(load("zoom")));
  const key = "identity:" + path;
  // Undo toasts can target a background tab. Resolve its own account, even
  // while the active repository is still loading its local Git identity.
  function identityFor(repo: string): RepositoryGitAccount | null {
    if (!repo) return null;
    const selectedId = choices[repo] ?? load("identity:" + repo);
    const profile = accounts.find((a) => a.id === selectedId);
    if (profile) return profile;
    const config = local[repo];
    if (!config) return null;
    if (config.name && config.email)
      return { id: null, name: config.name, email: config.email, sshKeyPath: null };
    return accounts.find((a) => a.id === defaultId) ?? null;
  }
  const current = identityFor(path);
  useEffect(() => {
    if (!path) return;
    let live = true;
    invoke<{ name: string; email: string }>("identity", { path })
      .then((v) => {
        if (live) setLocal((prev) => ({ ...prev, [path]: v }));
      })
      .catch(() => {
        if (live) {
          setLocal((prev) => {
            const copy = { ...prev };
            delete copy[path];
            return copy;
          });
          warn("无法读取仓库提交身份，请在账号菜单中指定账号。");
        }
      });
    return () => {
      live = false;
    };
  }, [path]);
  useEffect(() => {
    const update = () => applyTheme(theme);
    update();
    const query = matchMedia(systemDarkQuery);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, [theme]);
  useEffect(() => {
    document.documentElement.style.zoom = String(zoom);
    document.documentElement.style.setProperty("--app-zoom", String(zoom));
    // ArkWeb menus stay in the DOM. Leave the desktop native-menu scale at 1.
  }, [zoom]);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "," && !locked && !document.querySelector("dialog[open]")) {
        e.preventDefault();
        setSelected("general");
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [locked]);
  const choose = (id: string) => {
    select((prev) => ({ ...prev, [path]: id }));
    if (!remember(key, id)) warn("该仓库账号仅在本次会话生效");
  };
  function update(list: GitAccount[]) {
    if (list.some((a) => /[<>\r\n]/.test(a.name + a.email) || !a.email.includes("@"))) {
      warn("姓名或邮箱格式无效");
      return;
    }
    const def = list.some((a) => a.id === defaultId) ? defaultId : list[0]?.id || "";
    setAccounts(list);
    setDefault(def);
    if (!remember("gitilla.gitAccounts", JSON.stringify(list)) || !remember("defaultIdentity", def))
      warn("账号仅在本次会话生效");
    else {
      remember("author", "");
      remember("email", "");
    }
  }
  const dialog = selected && (
    <ThemeSettings
      open
      initialSection={selected}
      onClose={() => setSelected(undefined)}
      selected={theme}
      onChange={(t) => {
        setTheme(t);
        remember("gitilla.theme", t);
      }}
      gitAccounts={accounts}
      onGitAccountsChange={update}
      currentGitAccount={current}
      zoom={zoom}
      onZoomChange={(z) => {
        scale(z);
        remember("zoom", String(z));
      }}
      panelPreferences={panel}
      onPanelPreferencesChange={(v) => {
        panels(v);
        remember("panels", JSON.stringify(v));
      }}
      editorPreferences={editor}
      onEditorPreferencesChange={(v) => {
        edit(v);
        remember("editor", JSON.stringify(v));
      }}
      host={{
        ai: <AISettings />,
        supports: (id) =>
          id.startsWith("graph-") ||
          [
            "platform-ai",
            "theme",
            "language",
            "zoom",
            "compact-graph",
            "single-row-header",
            "skip-hooks",
            "editor-fontFamily",
            "editor-fontSize",
            "editor-wordWrap",
            "editor-tabWidth",
            "accounts",
            "credentials",
            "gitlab",
          ].includes(id),
        unavailable: t("settings.unavailableOnOHOS"),
        accountsFooter: (
          <div className="identity-option">
            {accounts.length > 0 && (
              <label>
                默认提交账号
                <select
                  className="settings-select"
                  value={defaultId}
                  onChange={(e) => {
                    setDefault(e.target.value);
                    remember("defaultIdentity", e.target.value);
                  }}
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} · {a.email}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <p>
              可在仓库顶部切换账号。未指定时优先使用仓库的 Git 姓名和邮箱，再使用默认账号。选择只在 Gitilla
              内生效。
            </p>
          </div>
        ),
        pages: {
          credentials: (
            <div className="identity-option">
              <h3>HTTPS 凭据</h3>
              <label>
                默认用户名
                <input
                  defaultValue={load("httpsUser")}
                  onChange={(e) => remember("httpsUser", e.target.value.trim())}
                />
              </label>
              <label>
                HTTP 代理（可选）
                <input
                  placeholder="http://主机:端口"
                  defaultValue={load("proxy")}
                  onChange={(e) => remember("proxy", e.target.value.trim())}
                />
              </label>
              <p>
                在克隆、抓取、拉取或推送窗口可选择保存令牌。系统凭据按完整 HTTPS
                地址和用户名区分。在同一窗口可移除已保存的令牌。
              </p>
              <h3>SSH 密钥</h3>
              <p>
                使用 SSH
                地址时，首次将指纹留空可查看服务器指纹。核对并填写后，系统会提示选择私钥。可选择记住密钥授权与口令。
              </p>
            </div>
          ),
          gitlab: (
            <div className="identity-option">
              <h3>GitLab · GitHub · Forgejo</h3>
              <p>按服务主机管理令牌。选择远程仓库后可浏览议题、合并请求和流水线。</p>
              <button
                className="settings-button"
                onClick={() => {
                  setSelected(undefined);
                  window.dispatchEvent(new Event("gitilla-cloud"));
                }}
              >
                管理远程平台
              </button>
            </div>
          ),
          about: (
            <div className="identity-option">
              <h3>Gitilla 鸿蒙版</h3>
              <p>Gitilla 0.12.0 · HarmonyOS · ARM64</p>
              <p>Git 2.56 · libgit2 1.9</p>
              <DesktopOptions />
            </div>
          ),
        },
      }}
    />
  );
  return {
    identityFor,
    dialog,
    open: setSelected,
    warning,
    clear: () => warn(""),
    panel,
    editor,
    updateEditor: (v: typeof editor) => {
      edit(v);
      remember("editor", JSON.stringify(v));
    },
    style: codeStyleProperties(editor),
    selector: (
      <GitAccountSelector
        accounts={accounts}
        current={current}
        disabled={locked}
        onSelect={choose}
        onSettings={() => setSelected("accounts")}
      />
    ),
  };
}
