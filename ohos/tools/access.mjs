// Exercise the actual ArkTS bridge against simulated picker/permission states.
// No user file access or system permission changes.
import { stripTypeScriptTypes } from "node:module";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const src = readFileSync("harmony/entry/src/main/ets/pages/Index.ets", "utf8");
const code = stripTypeScriptTypes(src.slice(src.indexOf("interface Workspace"), src.indexOf("@Entry")));
const root = "/projects",
  repo = root + "/sample",
  selected = "file://docs" + root;
const prefs = new Map();
let response = [selected],
  grants = 0,
  activation = 0,
  picks = 0,
  mode,
  denied = false;
let stored = "",
  used = "",
  fail = false,
  noRepos = false;
const credentials = {
  async save(url, user, value) {
    stored = value;
  },
  async read(url, user, status) {
    return status && stored ? "saved" : stored;
  },
  async forget() {
    stored = "";
  },
};
const fs = {
  mkdirSync: () => {},
  rmdirSync: () => {},
  statSync: () => ({ isDirectory: () => true }),
  lstatSync: () => ({ isDirectory: () => true }),
  listFile: async () => (noRepos ? [] : ["sample", "node_modules", ".hidden"]),
  accessSync: (p) => p === repo + "/.git",
};
const picker = {
  DocumentViewPicker: class {
    async select() {
      picks++;
      return response;
    }
  },
  DocumentSelectMode: { FOLDER: 1, FILE: 2 },
};
const share = {
  OperationMode: { READ_MODE: 1, WRITE_MODE: 2 },
  async persistPermission(p) {
    assert.equal(p[0].operationMode, 3);
    grants++;
  },
  async activatePermission(p) {
    assert.equal(p[0].operationMode, 3);
    activation++;
    assert.equal(p[0].uri, selected);
    if (denied) throw Error();
  },
  async revokePermission() {},
};
const Host = Function(
  "fs",
  "picker",
  "fileUri",
  "fileShare",
  "preferences",
  "Credentials",
  "entry",
  code + ";return Host",
)(
  fs,
  picker,
  {
    FileUri: class {
      constructor(uri) {
        this.path = uri.slice("file://docs".length);
      }
    },
  },
  share,
  {
    getPreferencesSync: () => ({
      getSync: (k, fallback) => prefs.get(k) ?? fallback,
      putSync: (k, v) => prefs.set(k, v),
      flush: async () => {},
    }),
  },
  credentials,
  {
    async request(p, m, home, body) {
      if (m.startsWith("terminal_")) {
        mode = m;
        return JSON.stringify({ data: true });
      }
      const action = JSON.parse(body);
      if (action.op === "commit") {
        assert.equal(action.journal, visited ? "host-only" : "");
        visited++;
        return JSON.stringify({ data: true, journal: "host-only" });
      }
      if (action.op === "repository_undo_state")
        return JSON.stringify({ data: action.journal === "host-only" });
      if (action.url === "git@example.invalid:test.git") {
        assert.equal(action.sshKey, action.fingerprint ? fakeKey : "");
        assert.equal(action.token, "one-shot");
        return JSON.stringify({ data: true });
      }
      used = action.token;
      if (fail) return JSON.stringify({ error: "denied" });
      if (m === "create") {
        assert.equal(p, root);
        return JSON.stringify({ data: action.folder });
      }

      assert.equal(p, repo);
      mode = m;
      return JSON.stringify({ data: "中".repeat(47990) + "🌳".repeat(50000) });
    },
  },
);
let app = new Host({});
async function call(op, path, extra = {}) {
  const id = app.start(JSON.stringify({ op, path, ...extra }));
  let value = "";
  for (let n = 0; n < 100; n++) {
    await new Promise((r) => setImmediate(r));
    const part = app.poll(id, value.length);
    if (part) {
      value += part.slice(1);
      if (part.startsWith("!")) return JSON.parse(value);
    }
  }
  throw Error("poll timeout");
}
assert.deepEqual((await call("boot")).data.paths, [repo]);
assert.equal(picks, 1);
assert.equal(grants, 1);
app = new Host({});
assert.equal((await call("boot")).data.saved, true);
assert.equal(picks, 1);
assert.equal(activation, 1);
assert.ok((await call("changes", "/outside")).error);
assert.ok((await call("terminal_open", "/outside")).error);
assert.ok((await call("terminal_open", repo, { rows: -1, cols: "not-a-number" })).error);
assert.ok((await call("terminal_write", repo, { id: -1 })).error);
assert.ok((await call("terminal_open", repo, { cols: 100, rows: 40 })).data);
assert.equal(mode, "terminal_open 0 100 40");
assert.equal((await call("changes", repo)).data.length, 147990);
assert.equal(mode, "workspace");
await call("stage", repo);
assert.equal(mode, "workspace");
await call("fetch", repo);
assert.equal(mode, "network");
assert.equal(picks, 1);
prefs.delete("access"); // upgrade from an older read-only grant
app = new Host({});
assert.equal((await call("boot")).data.saved, true);
assert.equal(picks, 2);
assert.equal(grants, 2);
app = new Host({});
denied = true;
response = [];
assert.equal((await call("boot")).data, null);
assert.ok((await call("changes", repo)).error);
response = [selected];
assert.equal((await call("choose")).data.saved, true);
console.log(
  "PASS: first picker, read/write restore, upgrade, revoked access retry, large Unicode responses",
);

const auth = { url: "https://example.invalid/q", username: "qa", token: "sample-only", saveToken: true };
fail = true;
assert.ok((await call("fetch", repo, auth)).error);
assert.equal(stored, "");
fail = false;
await call("fetch", repo, auth);
assert.equal(stored, auth.token);
const status = await call("credential_status", repo, auth);
assert.deepEqual(status, { data: true });
await call("push", repo, { ...auth, token: "", useSaved: true });
assert.equal(used, auth.token);
await call("credential_forget", repo, auth);
assert.equal(stored, "");
assert.ok((await call("clone", "/outside", { folder: "new" })).error);
assert.ok((await call("init", repo, { folder: "new" })).error);
noRepos = true;
app = new Host({ filesDir: "/private" });
assert.deepEqual((await call("choose")).data.paths, []);
assert.equal((await call("clone", root, { folder: "new" })).data, root + "/new");
console.log(
  "PASS: authorized empty parent, create routing, token isolation, success-only save, reuse and deletion",
);
noRepos = false;
let visited = 0;
app = new Host({ filesDir: "/private" });
await call("choose");

assert.equal((await call("repository_undo_state", repo, { journal: "untrusted" })).data.undo, null);
assert.deepEqual(await call("commit", repo, { journal: "forged" }), { data: true });
assert.equal((await call("repository_undo_state", repo, { journal: "spoof" })).data, true);
assert.deepEqual(await call("commit", repo), { data: true });
assert.equal(visited, 2);
console.log("PASS: native session isolation and rejection of page-supplied journals");
const fakeKey = "-----BEGIN " + "TEST " + ["PRIVATE", "KEY-----"].join(" ");
fs.lstatSync = () => ({ isFile: () => true, size: fakeKey.length });
fs.readTextSync = () => fakeKey;
const ssh = {
  url: "git@example.invalid:test.git",
  token: "one-shot",
  saveToken: true,
  sshKey: "untrusted",
};
const before = picks;
assert.deepEqual(await call("fetch", repo, ssh), { data: true });
assert.equal(picks, before);
response = ["file://docs/mock"];
assert.deepEqual(await call("fetch", repo, { ...ssh, fingerprint: "test-pin" }), { data: true });
assert.equal(picks, before + 1);
assert.equal(stored, "");
response = [];
assert.ok((await call("fetch", repo, { ...ssh, fingerprint: "test-pin" })).error);
console.log("PASS: SSH native key selection only after fingerprint entry, cancel, passphrase isolation");
