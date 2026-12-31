// Execute the actual ArkTS tray lifecycle with simulated status bar and UIAbility.
const fs = require("node:fs"),
  assert = require("node:assert/strict");
const { stripTypeScriptTypes } = require("node:module");
const src = fs.readFileSync(
  "harmony/entry/src/main/ets/pages/Tray.ets",
  "utf8",
);
const code = stripTypeScriptTypes(
  src.replace(/^import .*$/gm, "").replace("export class", "class"),
);
function setup(supported = true) {
  const events = [],
    hooks = new Map();
  let ready, menu;
  const on = (k, f) => {
    assert(!hooks.has(k));
    hooks.set(k, f);
  };
  const off = (k, f) => {
    assert.equal(hooks.get(k), f);
    hooks.delete(k);
  };
  const bar = {
    on,
    off,
    addToStatusBar(_, item, cb) {
      events.push("add");
      ready = cb;
      menu = item.statusBarGroupMenu.flat();
    },
    removeFromStatusBar() {
      events.push("remove");
    },
  };
  const image = {
    createImageSource() {
      return {
        async createPixelMap(opts) {
          assert.equal(opts.desiredSize.width, 48);
          return {
            async release() {
              events.push("release");
            },
          };
        },
        async release() {},
      };
    },
  };
  const ctx = {
    windowStage: {
      getMainWindowSync() {
        return { on, off };
      },
    },
    resourceManager: { getMediaContentSync: () => new Uint8Array(16) },
    async hideAbility() {
      events.push("hide");
    },
    async showAbility() {
      events.push("show");
    },
    async terminateSelf() {
      events.push("quit");
    },
  };
  const Tray = new Function(
    "$r",
    "canIUse",
    "image",
    "statusBarManager",
    "hilog",
    code + "\nreturn Tray",
  )(
    () => ({ id: 1 }),
    () => supported,
    image,
    bar,
    { info() {}, warn() {} },
  );
  return {
    tray: new Tray(ctx, 48),
    ctx,
    events,
    hooks,
    ready: (err) => ready(err),
    menu: () => menu,
  };
}
async function run() {
  const a = setup();
  await a.tray.start();
  assert(!a.hooks.has("windowWillClose"));
  a.ready();
  assert.deepEqual(
    a.menu().map((item) => item.menuCode),
    ["open", "quit"],
  );
  assert(a.menu().every((item) => item.menuAction.notifyOnly));
  const close = a.hooks.get("windowWillClose"),
    menu = a.hooks.get("rightMenuClick");
  assert.deepEqual(await Promise.all([close(), close()]), [true, true]);
  a.hooks.get("statusBarIconClick")({});
  menu({ menuCode: "open" });
  menu({ data: { menuCode: "unknown" } });
  menu({ data: { menuCode: "quit" } });
  assert.equal(await close(), false);
  assert.deepEqual(a.events, ["add", "hide", "show", "show", "quit"]);
  a.tray.dispose();
  a.tray.dispose();
  assert.equal(a.hooks.size, 0);
  assert.deepEqual(a.events.slice(5), ["remove", "release", "release"]);
  const fail = setup();
  await fail.tray.start();
  fail.ready();
  fail.ctx.hideAbility = async () => {
    throw Error("unsupported");
  };
  assert.equal(await fail.hooks.get("windowWillClose")(), false);
  fail.tray.dispose();
  const disabled = setup(false);
  await disabled.tray.start();
  disabled.tray.dispose();
  assert.deepEqual(disabled.events, []);
  const denied = setup();
  await denied.tray.start();
  denied.ready({ code: 401 });
  assert.equal(denied.hooks.size, 0);
  assert.deepEqual(denied.events, ["add", "release", "release"]);
  const delayed = setup();
  await delayed.tray.start();
  delayed.tray.dispose();
  delayed.ready();
  assert.equal(delayed.hooks.size, 0);
  assert.equal(delayed.events.at(-1), "remove");
  console.log(
    "Tray: close, repeated click, restore, exit, failure fallback and cleanup passed",
  );
}
run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
