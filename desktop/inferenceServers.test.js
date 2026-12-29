// `node --test`。推論サーバーの登録は、破れると画像の送り先が変わる。
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const s = require("./inferenceServers");
// CI の desktop のテストは electron を入れないので、secretStore の読み込みだけ横取りする。
const Module = require("node:module");
const load = Module._load;
Module._load = (request, ...rest) => (request === "electron" ? { safeStorage: {} } : load(request, ...rest));
const secretStore = require("./secretStore");
Module._load = load;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "graphy-inference-"));
const one = (url, extra = {}) => ({ servers: [{ id: "gpu", label: "院内 GPU 機", kind: "nninteractive", url, ...extra }] });

test("保存して読み戻す。http は院内だけで平文の印が付く", () => {
  const dir = tmp();
  s.init(dir);
  assert.deepEqual(s.get(), { servers: [], problems: [] });
  assert.equal(s.save(one("http://192.168.10.30:8000", { token: "t0ken" })).ok, true);
  const got = s.get().servers[0];
  assert.deepEqual(got, { id: "gpu", label: "院内 GPU 機", kind: "nninteractive", url: "http://192.168.10.30:8000/", plaintext: true });
  assert.ok(!fs.readFileSync(path.join(dir, "inference-servers.json"), "utf8").includes("t0ken"), "トークンは書かない");
});

test("公開アドレスの平文・URL 内の鍵・知らない種類は保存しない", () => {
  s.init(tmp());
  for (const bad of [one("http://8.8.8.8:8000"), one("https://a.example/?token=x"), one("https://u:p@a.example/"), one("https://a.example/", { kind: "jupyter" })]) {
    assert.equal(s.save(bad).ok, false);
  }
  assert.deepEqual(s.get().servers, []);
});

test("トークンのキー名は secretStore が受ける形", () => {
  assert.equal(secretStore.isAllowedKey(s.secretKeyFor("gpu")), true);
  assert.equal(secretStore.isAllowedKey("compute.inference.../x.token"), false);
});
