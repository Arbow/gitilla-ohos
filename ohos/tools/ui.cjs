const { JSDOM } = require("jsdom"),
  fs = require("fs"),
  cp = require("child_process"),
  path = require("path"),
  assert = require("assert/strict");
const raw = "harmony/entry/src/main/resources/rawfile/";
const d = new JSDOM('<div id="root"></div>', {
  url: "https://localhost",
  runScripts: "outside-only",
  pretendToBeVisual: true,
});
const w = d.window;
w.HTMLCanvasElement.prototype.getContext = () => null;
w.ResizeObserver = class {
  observe() {}
  disconnect() {}
  unobserve() {}
};
w.matchMedia = () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
});
w.HTMLElement.prototype.scrollIntoView = () => {};
w.HTMLElement.prototype.scrollTo = () => {};
w.TextEncoder = TextEncoder;
w.TextDecoder = TextDecoder;
const results = new Map();
let id = 1;
const repo = fs.mkdtempSync(
  path.join(require("os").tmpdir(), "gitilla-check-"),
);
const other = fs.mkdtempSync(
  path.join(require("os").tmpdir(), "gitilla-other-"),
);
cp.execFileSync("git", ["-C", other, "init", "-qb", "main"]);
w.localStorage.setItem("gitilla.language", "en");
w.localStorage.setItem("last", repo);
const git = (...args) =>
  cp.execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
git("init", "-q", "-b", "main");
fs.writeFileSync(repo + "/hello", "test");
w.HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
w.HTMLDialogElement.prototype.close = function () {
  this.open = false;
};

const journals = new Map();
const undos = [];
cp.execFileSync("git", ["-C", other, "config", "user.name", "Second"]);
cp.execFileSync("git", ["-C", other, "config", "user.email", "other@example.invalid"]);
w.graphHost = {
  start(s) {
    const req = JSON.parse(s),
      k = id++;
    if (req.op === "repository_undo") undos.push({path:req.path, email:req.email});
    if (req.op === "platform" && ["openrouter","deepseek","zen"].includes(req.provider)) {
      assert.equal(req.action, "status");
      results.set(k, JSON.stringify({data:false}));
      return k;
    }
    if (req.op === "platform") {
      const data =
        req.action === "repos"
          ? [{ full_name: "test/fixture" }]
          : [
              {
                id: 1,
                number: 1,
                status: { name: "Custom" },
                title: "Fixture",
              },
            ];
      results.set(k, JSON.stringify({ data }));
      return k;
    }
    if (req.op === "boot") {
      results.set(
        k,
        JSON.stringify({
          data: { parent: "/fixture", paths: [repo, other], saved: true },
        }),
      );
      return k;
    }
    if (
      [
        "repository_undo_state",
        "repository_undo",
        "commit",
        "branch_create",
        "tag_create",
      ].includes(req.op)
    ) {
      req.journal = journals.get(req.path) || "";
    }
    const proc = cp.execFile(
      "core/target/release/graph",
      [req.path === other ? other : repo, "workspace", process.cwd()],
      (err, out) => {
        if (err) throw err;
        const reply = JSON.parse(out);
        if (reply.journal !== undefined) journals.set(req.path, reply.journal);
        delete reply.journal;
        results.set(k, JSON.stringify(reply));
      },
    );
    proc.stdin.end(JSON.stringify(req));
    return k;
  },
  poll(k, offset) {
    return results.has(k) ? "!" + results.get(k).slice(offset) : "";
  },
};
w.eval(fs.readFileSync(raw + "workspace.js", "utf8"));
async function wait(q) {
  for (let n = 0; n < 240; n++) {
    await new Promise((r) => setTimeout(r, 100));
    const elt = w.document.querySelector(q);
    if (elt) return elt;
  }
  throw Error(q);
}
function type(input, value) {
  Object.getOwnPropertyDescriptor(
    w.HTMLInputElement.prototype,
    "value",
  ).set.call(input, value);
  input.dispatchEvent(new w.Event("input", { bubbles: true }));
}
const pause = () => new Promise((r) => setTimeout(r, 130));
(async () => {
  await wait(".file-row");
  (await wait('.file-row [title="编辑文件"]')).click();
  (await wait(".git-dialog footer .primary")).click();
  const editor = await wait(".file-editor-input");
  assert.equal(editor.value, "test");
  Object.getOwnPropertyDescriptor(
    w.HTMLTextAreaElement.prototype,
    "value",
  ).set.call(editor, "hello from editor");
  editor.dispatchEvent(new w.Event("input", { bubbles: true }));
  (await wait(".file-editor-footer .primary:not(:disabled)")).click();
  for (let i = 0; i < 120 && w.document.querySelector(".file-editor"); i++)
    await pause();
  assert.equal(fs.readFileSync(repo + "/hello", "utf8"), "hello from editor");
  console.log("PASS: original standalone editor save");
  assert(!w.document.querySelector('input[placeholder="邮箱"]'));
  assert(!w.document.body.textContent.includes("开启编辑"));
  // Check the compiled cascade where the shared input styles meet the OHOS dialogs.
  const sheet = w.document.createElement("style");
  sheet.textContent = fs.readFileSync(raw + "style.css", "utf8");
  (await wait(".theme-toggle")).click();
  await wait(".theme-settings[open] .settings-search input");
  assert.equal(
    w.document.querySelectorAll('.theme-settings [role="tab"]').length,
    9,
  );
  for (const [lang, label] of [
    ["en", "Unavailable on OHOS"],
    ["it", "Non disponibile su OHOS"],
    ["zh", "鸿蒙版暂不可用"],
  ]) {
    (await wait(`.theme-settings button[lang=${lang}]`)).click();
    await pause();
    const notices = w.document.querySelectorAll(".theme-settings .setting-control > small");
    assert(notices.length > 0);
    for (const notice of notices) assert.equal(notice.textContent, label);
  }
  console.log("PASS: OHOS availability notices follow settings language");
  assert.equal(w.document.documentElement.lang, "zh");
  assert.equal(w.localStorage.getItem("gitilla.language"), "zh");
  assert.match(w.document.querySelector(".repo-metadata").textContent, /抓取.*合并.*分支.*标签.*贮藏/);
  const gitTab = await wait("#settings-tab-git");
  assert.equal(gitTab.textContent, "提交和推送");
  gitTab.click();
  const provider = await wait('.theme-settings select[aria-label="AI 供应商"]');
  w.document.head.append(sheet);
  const toggle = await wait('.setting-control input[type="checkbox"]');
  assert.equal(w.getComputedStyle(toggle).flexGrow, "0");
  sheet.remove();
  assert.deepEqual(Array.from(provider.options, o=>o.text), ["OpenRouter", "DeepSeek", "OpenCode Zen"]);
  async function chooseProvider(el, id) {
    el.value = id;
    el.dispatchEvent(new w.Event("change", {bubbles:true}));
    await pause();
  }
  await chooseProvider(provider, "deepseek");
  const model = await wait('.theme-settings input[aria-label="模型"]');
  assert.equal(model.value, "deepseek-flash");
  type(model, "custom-model");
  await pause();
  await chooseProvider(provider, "zen");
  assert.equal(model.value, "deepseek-v4-pro");
  (await wait("#settings-tab-general")).click();
  (await wait(".theme-settings button[lang=en]")).click();
  await pause();
  assert.equal(w.document.documentElement.lang, "en");
  (await wait(".theme-settings header button")).click();
  await pause();
  (await wait(".git-account-selector summary")).click();
  (await wait(".git-account-menu .account-menu-action:last-child")).click();
  (await wait(".git-account-settings-heading button")).click();
  const form = await wait(".git-account-editor");
  type(form.querySelector("input"), "Fixture");
  type(form.querySelector('input[type="email"]'), "test@example.invalid");
  await pause();
  form.querySelector('button[type="submit"]').click();
  await wait(".git-account-card");
  (await wait(".theme-settings header button")).click();
  await pause();
  assert(
    w.document
      .querySelector(".account-selector-identity")
      .textContent.includes("test@example.invalid"),
  );
  (await wait(".file-row .file-name")).click();
  const hunk = await wait(".diff-panel .stage-hunk");
  assert(!hunk.disabled);
  assert(w.document.querySelector(".diff-whitespace"));
  (await wait(".diff-panel .close-diff")).click();
  await pause();
  console.log("PASS: original diff panel with hunk controls");
  (await wait(".file-row button:last-child")).click();
  type(await wait(".composer input"), "First");
  for (
    let i = 0;
    i < 150 && w.document.querySelector(".composer .primary").disabled;
    i++
  )
    await pause();
  assert.equal(w.document.querySelector(".composer .primary").disabled, false);
  (await wait(".composer .ai-actions button")).click();
  const ai = await wait('.assistant select[aria-label="AI 供应商"]');
  assert.equal(ai.value,"zen");
  type(await wait('.assistant input[type="password"]'),"fixture-only");
  await chooseProvider(ai, "deepseek");
  assert.equal(w.document.querySelector('.assistant input[type="password"]').value,"");
  assert.equal(w.document.querySelector('.assistant input[aria-label="模型"]').value,"custom-model");
  (await wait(".assistant header button")).click();
  await pause();
  console.log("PASS: Chinese menus, language switching, per-provider models and secret reset");
  w.document.querySelector(".composer .primary").click();
  await wait(".port-success");
  assert.equal(
    git("log", "-1", "--format=%an <%ae>"),
    "Fixture <test@example.invalid>",
  );
  (await wait(".repo-metadata summary")).click();
  (await wait(".repo-metadata button:first-child")).click();
  await wait(".sync-dialog select");
  type(await wait(".sync-dialog input"), "topic");
  await pause();
  (await wait(".sync-dialog .primary")).click();
  for (let i = 0; i < 150 && w.document.querySelector(".sync-dialog"); i++)
    await pause();
  assert.equal(git("branch", "--show-current"), "topic");
  (await wait(".repo-metadata summary")).click();
  const manage = Array.from(
    w.document.querySelectorAll(".repo-metadata button"),
  ).find((el) => el.textContent === "Remotes");
  manage.click();
  const url = await wait('.sync-dialog input[placeholder^="https"]');
  type(url, "https://example.invalid/project.git");
  await pause();
  (await wait(".sync-dialog .primary")).click();
  for (let i = 0; i < 150 && !git("remote"); i++) await pause();
  assert.equal(
    git("remote", "get-url", "origin"),
    "https://example.invalid/project.git",
  );
  await wait(".sync-dialog footer button:not(.primary)");
  (await wait(".sync-dialog header button")).click();
  await pause();
  const push = Array.from(w.document.querySelectorAll(".repo-bar button")).find(
    (el) => el.textContent === "Push",
  );
  push.click();
  type(await wait('.sync-dialog input[type="password"]'), "fixture-only");
  w.document.head.append(sheet);
  const options = w.document.querySelectorAll('.sync-dialog .check > input[type="checkbox"]');
  assert.equal(options.length, 3);
  for (const option of options) {
    const style = w.getComputedStyle(option);
    assert.equal(style.flexGrow, "0");
    assert.equal(style.width, style.height);
    assert(option.parentElement.textContent.trim());
  }
  sheet.remove();
  console.log("PASS: push checkboxes stay compact beside their labels");
  (await wait(".sync-dialog .primary")).click();
  await pause();
  assert(
    w.document
      .querySelector(".sync-dialog .primary")
      .textContent.includes("确认"),
  );
  assert(!JSON.stringify(w.localStorage).includes("fixture-only"));
  (await wait(".sync-dialog header button")).click();
  await pause();
  async function openAction(label) {
    (await wait(".repo-metadata summary")).click();
    Array.from(w.document.querySelectorAll(".repo-metadata button"))
      .find((b) => b.textContent === label)
      .click();
    await wait(".management fieldset");
  }
  const more = (label) =>
    Array.from(w.document.querySelectorAll(".repo-metadata button")).find(
      (b) => b.textContent === label,
    );
  for (let i = 0; i < 120 && more("Merge")?.disabled; i++) await pause();
  (await wait(".repo-metadata summary")).click();
  more("Merge").click();
  assert((await wait(".git-dialog .ref-list")).textContent.includes("main"));
  (await wait(".git-dialog footer button")).click();
  await pause();
  console.log("PASS: original Merge picker and cancel");
  await openAction("Branches");
  (await wait(".branch-deletion summary")).click();
  (await wait(".branch-deletion input")).click();
  await pause();
  (await wait('[data-op="deletion_preview"]')).click();
  await wait('[data-op="delete_locals"]');
  assert.equal(git("branch", "--list", "main"), "main");
  console.log("PASS: local branch preview leaves branch in place");
  assert((await wait(".management select")).textContent.includes("topic"));
  (await wait(".management header button")).click();
  await pause();
  await openAction("Tags");
  type(await wait(".management input"), "ui-test");
  await pause();
  (await wait('[data-op="tag_create"]')).click();
  for (let i = 0; i < 150 && w.document.querySelector(".management"); i++)
    await pause();
  assert.equal(git("tag", "-l"), "ui-test");
  (await wait(".undo-toolbar button:first-child:enabled")).click();
  await wait(".undo-redo:enabled");
  assert.equal(git("tag", "-l"), "");
  (await wait(".undo-redo:enabled")).click();
  await wait(".undo-redo:disabled");
  await wait(".undo-toolbar button:first-child:enabled");
  assert.equal(git("tag", "-l"), "ui-test");
  console.log("PASS: original undo/redo controls with fresh Rust processes");
  await openAction("Stash");
  await wait('[data-op="stash_save"]');
  (await wait(".management header button")).click();
  await pause();
  (await wait(".composer .amend input")).click();
  for (
    let i = 0;
    i < 150 && !w.document.querySelector(".composer .amend input").checked;
    i++
  )
    await pause();
  assert.equal(w.document.querySelector(".composer input").value, "First");
  (await wait(".composer .amend input")).click();
  console.log("PASS: branch, tag, stash menus, create tag, amend preview");
  (await wait('[aria-label="命令面板"]')).click();
  const palette = await wait(".command-palette");
  assert(palette.textContent.includes("Fetch"));
  palette.dispatchEvent(new w.Event("close"));
  await pause();
  type(await wait(".composer input"), "keep draft");
  const buttons = w.document.querySelectorAll(".repo-list button");
  buttons[1].click();
  await pause();
  assert.equal(w.document.querySelectorAll(".repository-tab").length, 2);
  assert.equal(
    w.document.querySelector(".project:not([hidden]) .composer input").value,
    "",
  );
  for (let n=0;n<120 && !w.document.querySelector(".account-selector-identity")?.textContent.includes("other@example.invalid");n++) await pause();
  assert.match(w.document.querySelector(".account-selector-identity").textContent,/other@example.invalid/);
  const count = undos.length;
  w.dispatchEvent(new w.CustomEvent("gitilla:undo", {detail:{path:repo,kind:"tag"}}));
  for (let n=0;n<150 && undos.length===count;n++) await pause();
  assert.equal(undos.length,count+1);
  assert.deepEqual(undos.at(-1),{path:repo,email:"test@example.invalid"});
  for (let n=0;n<150 && git("tag","-l","ui-test");n++) await pause();
  assert.equal(git("tag","-l","ui-test"),"");
  await wait(".project[hidden] .undo-redo:enabled");
  console.log("PASS: background toast undo uses the originating tab identity");
  w.document.querySelector(".repository-tab").click();
  await pause();
  assert.equal(
    w.document.querySelector(".project:not([hidden]) .composer input").value,
    "keep draft",
  );
  w.document.querySelectorAll(".close-repository-tab")[1].click();
  await pause();
  assert.equal(w.document.querySelectorAll(".repository-tab").length, 1);
  Array.from(w.document.querySelectorAll(".create-actions button"))
    .find((x) => x.textContent === "分组与同步")
    .click();
  type(await wait('.collection input[aria-label="分组名称"]'), "Fixtures");
  await pause();
  (await wait(".collection footer button")).click();
  await wait(".collection select option:nth-child(2)");
  (await wait(".collection header button")).click();
  await pause();
  Array.from(w.document.querySelectorAll(".create-actions button"))
    .find((x) => x.textContent === "分组与同步")
    .click();
  assert.equal(
    (await wait('.collection input[aria-label="分组名称"]')).value,
    "Fixtures",
  );
  (await wait(".collection header button")).click();
  process.env.GITILLA_TEST_FILES = "1";
  git("remote", "set-url", "origin", require("url").pathToFileURL(other).href);
  cp.execFileSync("git", [
    "-C",
    other,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=qa@example.invalid",
    "commit",
    "--allow-empty",
    "-qm",
    "server",
  ]);
  Array.from(w.document.querySelectorAll(".create-actions button"))
    .find((x) => x.textContent === "分组与同步")
    .click();
  await wait(".collection-list input");
  const boxes = w.document.querySelectorAll(".collection-list input");
  if (!boxes[1].checked) boxes[1].click();
  await pause();
  for (let i = 0; i < 2; i++) {
    (await wait(".collection footer:last-child button:nth-child(2)")).click();
    await pause();
  }
  for (
    let n = 0;
    n < 100 &&
    !w.document
      .querySelector(".collection")
      .textContent.includes("请指定远程地址");
    n++
  )
    await pause();
  assert(
    w.document.querySelector(".collection").textContent.includes("已抓取"),
  );
  assert(
    w.document
      .querySelector(".collection")
      .textContent.includes("请指定远程地址"),
  );
  assert(git("rev-parse", "refs/remotes/origin/main"));
  (await wait(".collection header button")).click();
  await pause();
  const choose = async (label) => {
    for (let n = 0; n < 140; n++) {
      const el = Array.from(w.document.querySelectorAll(".flow button")).find(
        (x) => x.textContent === label && !x.disabled,
      );
      if (el) {
        el.click();
        await pause();
        return;
      }
      await pause();
    }
    throw Error(label + " " + w.document.querySelector(".flow")?.textContent);
  };
  (await wait('[aria-label="自动化"]:not(:disabled)')).click();
  await wait(".flow");
  await choose("移除");
  const step = w.document.querySelector(".flow footer:nth-of-type(2) select");
  step.value = "tag_create";
  step.dispatchEvent(new w.Event("change", { bubbles: true }));
  type(await wait('.flow [placeholder="标签名"]'), "qa-flow");
  await pause();
  w.document.head.append(sheet);
  const fields = w.document.querySelectorAll(".flow footer input, .flow footer select");
  assert(fields.length >= 5);
  for (const field of fields) assert(parseFloat(w.getComputedStyle(field).flexBasis) >= 100);
  sheet.remove();
  await choose("保存同名流程");
  await choose("预览执行");
  assert(!git("tag", "-l", "qa-flow"));
  await choose("确认执行");
  for (let n = 0; n < 120 && !git("tag", "-l", "qa-flow"); n++) await pause();
  assert.equal(git("tag", "-l", "qa-flow"), "qa-flow");
  await choose("关闭");
  console.log("PASS: workflow preview, save and native tag execution");
  const click = async (text) => {
    for (let n = 0; n < 60; n++) {
      const el = Array.from(w.document.querySelectorAll("button")).find(
        (x) => x.textContent === text && !x.disabled,
      );
      if (el) {
        el.click();
        await pause();
        return;
      }
      await pause();
    }
    throw Error(text);
  };
  await click("远程平台");
  await click("加载仓库");
  await click("详情");
  await click("查看");
  await click("返回列表");
  await click("合并请求");
  await click("流水线");
  await click("返回仓库");
  await click("关闭");
  console.log("PASS: repository browser, issue detail, PRs and pipelines");

  console.log(
    "PASS: group persistence and sequential batch fetch, per-repo failures",
  );
  console.log(
    "PASS: command palette, independent tabs, draft preservation and close",
  );
  console.log(
    "PASS: remote configuration, push confirmation and transient credential",
  );
  console.log(
    "PASS: original settings, account editor, selector, commit identity, repository menu and branch switch",
  );
})().finally(() => {
  w.close();
  fs.rmSync(other, { recursive: true, force: true });
  fs.rmSync(repo, { recursive: true, force: true });
});
