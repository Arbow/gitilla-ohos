import { build } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
const outDir = resolve("harmony/entry/src/main/resources/rawfile");
await build({
  root: resolve(".."),
  base: "./",
  publicDir: false,
  configFile: false,
  plugins: [
    react(),
    {
      name: "ohos-host",
      enforce: "pre",
      // ArkWeb cannot reference an external SVG sprite via resource://.
      transform(source, id) {
        if (id.endsWith("/WorkspaceControls.tsx"))
          return source.replace('import icons from "./assets/icons.svg";', 'const icons = "";');
      },
      resolveId(id, from) {
        if (
          !from ||
          !/\/(HistoryGraph|RewordDialog|SquashDialog|FileEditor|UndoControls|DiffPanel|ConflictResolution|FileHistoryPanel|CommitOperationControls|BisectControls|RepositoryTabs|TerminalPanel|ActivityLog)\.tsx$/.test(
            from,
          )
        ) {
          if (id === "@tauri-apps/api/core" && from?.includes("/src/")) return resolve("web/desktop.ts");
          return;
        }
        if (["@tauri-apps/api/core", "@tauri-apps/api/menu", "@tauri-apps/plugin-opener"].includes(id))
          return resolve("web/bridge.ts");
      },
    },
  ],
  build: {
    outDir,
    emptyOutDir: true,
    cssMinify: false,
    cssCodeSplit: false,
    target: "es2022",
    rollupOptions: {
      input: resolve("web/main.tsx"),
      output: {
        format: "iife",
        codeSplitting: false,
        entryFileNames: "workspace.js",
        assetFileNames: "[name][extname]",
      },
    },
  },
});
writeFileSync(
  outDir + "/index.html",
  `<!doctype html><html lang="zh"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'self' resource:;style-src 'self' resource: 'unsafe-inline';img-src 'self' resource: data:;font-src 'self' resource: data:;base-uri 'none';form-action 'none'">
<link rel="stylesheet" href="style.css"><title>Gitilla 鸿蒙版</title></head>
<body style="margin:0;background:#1c1c1e;color:#eee">${readFileSync("../src/assets/icons.svg", "utf8").replace("<svg ", '<svg width="0" height="0" aria-hidden="true" style="position:absolute" ')}<div id="root">正在启动 Gitilla…</div><script src="workspace.js"></script></body></html>`,
);
import { copyFileSync } from "node:fs";
copyFileSync("harmony/AppScope/resources/base/media/app_icon.svg", outDir + "/icon.svg");
