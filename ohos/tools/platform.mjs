import { stripTypeScriptTypes } from "node:module";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const src = readFileSync(
  "harmony/entry/src/main/ets/pages/Platform.ets",
  "utf8",
);
const code = stripTypeScriptTypes(
  src
    .replace(/^import .*$/gm, "")
    .replace("export class Platform", "class Platform"),
);
const vault = new Map(),
  calls = [];
let status = 200,
  response = { login: "fixture" };
const Platform = Function(
  "http",
  "Credentials",
  code + ";return Platform",
)(
  {
    RequestMethod: {
      GET: "GET",
      POST: "POST",
      PATCH: "PATCH",
      DELETE: "DELETE",
    },
    HttpDataType: { STRING: "string" },
    createHttp: () => ({
      destroy() {},
      async request(url, opt) {
        assert.equal(opt.maxRedirects, 0);
        assert.equal(opt.usingCache, false);
        calls.push({ url, ...opt });
        return {
          responseCode: status,
          result: JSON.stringify(response),
          header: {},
        };
      },
    }),
  },
  {
    save: (a, b, t, n) => vault.set([a, b, n].join(), t),
    read: (a, b, _, n) => vault.get([a, b, n].join()),
    forget: (a, b, n) => vault.delete([a, b, n].join()),
  },
);
const run = async (action, opt = {}) =>
  JSON.parse(
    await Platform.run(
      JSON.stringify({
        action,
        provider: "github",
        host: "github.com",
        ...opt,
      }),
    ),
  );
status = 302;
assert.ok((await run("login", { token: "fixture-key" })).error);
assert.equal(vault.size, 0);
status = 200;
assert.equal((await run("login", { token: "fixture-key" })).data, "fixture");
response = [];
await run("repos", { account: "fixture", query: "a&b" });
assert.equal(calls.at(-1).header.Authorization, "Bearer fixture-key");
assert.match(calls.at(-1).url, /q=a%26b&/);
const before = calls.length;
assert.ok((await run("arbitrary")).error);
assert.equal(calls.length, before);
await run("logout", { account: "fixture" });
assert.equal(vault.size, 0);
console.log(
  "PASS: host routing, validation, redirect refusal, scoped tokens and removal",
);

const project = "test/fixture";
assert.ok((await run("issues", { project: "test/.." })).error);
await run("jobs", { project, number: 42 });
assert.match(calls.at(-1).url, /actions\/runs\/42\/jobs/);
assert.ok((await run("reply", { project, number: 42, text: "test" })).error);
await run("login", { token: "fixture-key" });
response = { login: "fixture" };
await run("login", { token: "fixture-key" });
await run("reply", { project, number: 42, text: "test", account: "fixture" });
assert.equal(calls.at(-1).method, "POST");
assert.equal(calls.at(-1).extraData, '{"body":"test"}');
console.log("PASS: review routes and authenticated comments");

for (const provider of ["gitlab", "forgejo"]) {
  const cfg = {
    provider,
    host: "forge.example.org",
    project: "team/repo",
    number: 14,
    merge: true,
  };
  await run("comments", cfg);
  assert.ok(
    calls
      .at(-1)
      .url.includes(
        provider === "gitlab"
          ? "/api/v4/projects/team%2Frepo/merge_requests/14/notes"
          : "/api/v1/repos/team/repo/issues/14/comments",
      ),
  );
  assert.ok((await run("repos", { ...cfg, account: "fixture" })).error);
  assert.ok(
    (
      await run("login", {
        ...cfg,
        host: "example.org/bad",
        token: "fixture-key",
      })
    ).error,
  );
}
console.log("PASS: GitLab and Forgejo routing and credential isolation");

const ai = {
  provider: "openrouter",
  token: "test-token",
  model: "test/model",
  text: "fixture",
  save: true,
};
const count = calls.length;
assert.ok((await run("generate", ai)).error);
assert.equal(count, calls.length);
response = { choices: [{ message: { content: "test" } }] };
assert.equal((await run("generate", { ...ai, confirm: true })).data, "test");
assert.equal(calls.at(-1).header.Authorization, "Bearer test-token");
assert.equal(calls.at(-1).url, "https://openrouter.ai/api/v1/chat/completions");
assert.equal((await run("status", { provider: "openrouter" })).data, true);
console.log(
  "PASS: explicit AI opt-in, native request and isolated credentials",
);
for (const [provider,model,url] of [
 ["deepseek","deepseek-flash","https://api.deepseek.com/chat/completions"],
 ["zen","deepseek-v4-pro","https://opencode.ai/inference/openai/v1/chat/completions"]
]){
 const o={provider,model,confirm:true,text:"test",save:true}
 assert.equal((await run("status",{provider})).data,false)
 const before=calls.length
 assert.ok((await run("generate",o)).error)
 assert.ok((await run("generate",{...o,token:"key",model:"other/vendor"})).error)
 assert.equal(calls.length,before)
 status=401
 assert.ok((await run("generate",{...o,token:"bad"})).error)
 assert.equal((await run("status",{provider})).data,false)
 status=200
 assert.equal((await run("generate",{...o,host:"other.invalid",token:"fixture-"+provider})).data,"test")
 assert.equal((await run("generate",o)).data,"test")
 assert.equal(calls.at(-1).url,url)
 assert.equal(calls.at(-1).header.Authorization,"Bearer fixture-"+provider)
 assert.equal(JSON.parse(calls.at(-1).extraData).model,model)
}
await run("forget",{provider:"zen"})
assert.equal((await run("status",{provider:"zen"})).data,false)
for(const provider of ["openrouter","deepseek"])assert.equal((await run("status",{provider})).data,true)
console.log("PASS: DeepSeek and OpenCode Zen routes, model validation, provider isolation and revocation")
