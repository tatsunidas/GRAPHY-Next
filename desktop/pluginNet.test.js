// `node --test`。プラグインの外部通信の main 側: 同意と秘密。
//
// 守りたいのは: 秘密の値がレンダラへ返る値に含まれないこと、宣言に無い秘密・通信先を扱わないこと、
// 利用者が取り消したら backend に同意を書かないこと。

const test = require("node:test");
const assert = require("node:assert");
const pluginNet = require("./pluginNet");

const MANIFESTS = [
  { id: "vis-hub", name: "Open Data Hub", network: { hosts: ["zenodo.org", "www.kaggle.com"], secrets: [{ name: "kaggle", host: "www.kaggle.com", scheme: "basic" }] } },
  { id: "vis-plain", name: "Plain" },
];

function setup({ confirm = async () => true, manifests = MANIFESTS } = {}) {
  const calls = [];
  const store = new Map();
  const call = async (method, pathname, body) => {
    calls.push([method, pathname, body]);
    if (pathname === "/api/plugins") return { ok: true, status: 200, body: manifests };
    if (pathname === "/api/internal/plugin-net/consent") return { ok: true, status: 200, body: { allowed: body.allowed } };
    if (pathname === "/api/internal/plugin-net/grants") return { ok: true, status: 200, body: { grantId: "grant-1" } };
    return { ok: false, status: 404 };
  };
  const secretStore = {
    setSecret: (k, v) => (v ? (store.set(k, v), { ok: true, persisted: true, encryptionAvailable: true }) : { ok: false, persisted: false, reason: "empty" }),
    getSecret: (k) => store.get(k) || null,
    statusOf: (k) => ({ hasValue: store.has(k), persisted: store.has(k), encryptionAvailable: true }),
    clearSecret: (k) => (store.delete(k), true),
  };
  const shown = [];
  const api = pluginNet.create({ call, secretStore, confirm: async (x) => (shown.push(x), confirm(x)) });
  return { api, calls, store, shown };
}

test("キーの形: プラグインの id と秘密の名前だけを通す", () => {
  assert.equal(pluginNet.secretKeyFor("vis-hub", "kaggle"), "plugin.vis-hub.secret.kaggle");
  for (const [id, name] of [["../x", "kaggle"], ["vis.hub", "kaggle"], ["vis-hub", "Kaggle"], ["vis-hub", "a.b"], ["", "k"], ["vis-hub", ""], [null, "k"], ["vis-hub", 1]]) {
    assert.equal(pluginNet.secretKeyFor(id, name), null, `${id} / ${name}`);
  }
  assert.equal(pluginNet.isPluginSecretKey("plugin.vis-hub.secret.kaggle"), true);
  assert.equal(pluginNet.isPluginSecretKey("ai.gemini.apiKey"), false);
  assert.equal(pluginNet.isPluginSecretKey("plugin.vis-hub.secret.kaggle.extra"), false);
});

test("同意: 宣言した通信先を見せ、許されたら同じ一覧を backend に記録する", async () => {
  const { api, calls, shown } = setup();
  assert.deepEqual(await api.consent("vis-hub"), { ok: true });
  assert.deepEqual(shown, [{ id: "vis-hub", name: "Open Data Hub", hosts: ["zenodo.org", "www.kaggle.com"] }]);
  assert.deepEqual(calls[1], ["PUT", "/api/internal/plugin-net/consent", { pluginId: "vis-hub", hosts: ["zenodo.org", "www.kaggle.com"], allowed: true }]);
});

test("同意: 取り消したら backend に書かない", async () => {
  const { api, calls } = setup({ confirm: async () => false });
  assert.deepEqual(await api.consent("vis-hub"), { ok: false, canceled: true });
  assert.equal(calls.filter((c) => c[1].startsWith("/api/internal/")).length, 0);
});

test("同意: 宣言の無いプラグイン・知らないプラグインにはダイアログを出さない", async () => {
  const { api, calls, shown } = setup();
  assert.equal((await api.consent("vis-plain")).reason, "network-not-declared");
  assert.equal((await api.consent("nope")).reason, "network-not-declared");
  assert.equal((await api.consent("../etc")).reason, "network-not-declared");
  assert.equal(shown.length, 0);
  assert.equal(calls.filter((c) => c[1].startsWith("/api/internal/")).length, 0);
});

test("秘密: 宣言した名前だけ保存でき、返る値に秘密は含まれない", async () => {
  const { api, store, calls } = setup();
  const VALUE = "alice:very-secret-key";
  const r = await api.secretSet("vis-hub", "kaggle", VALUE);
  assert.equal(r.ok, true);
  assert.equal(store.get("plugin.vis-hub.secret.kaggle"), VALUE);
  assert.equal((await api.secretSet("vis-hub", "other", VALUE)).reason, "secret-not-declared");
  assert.equal((await api.secretSet("vis-plain", "kaggle", VALUE)).reason, "secret-not-declared");
  assert.equal((await api.secretSet("vis-hub", "../x", VALUE)).reason, "bad-name");
  assert.equal(store.size, 1);

  const status = api.secretStatus("vis-hub", "kaggle");
  assert.deepEqual(status, { hasValue: true, persisted: true, encryptionAvailable: true });
  const g = await api.grant("vis-hub", "kaggle");
  assert.deepEqual(g, { ok: true, grantId: "grant-1" });
  // レンダラへ返る値（保存の結果・状態・札）のどれにも、秘密の値は無い
  assert.equal(JSON.stringify([r, status, g]).includes("very-secret-key"), false);
  // 値が出ていくのは backend の内部の口だけ
  const withValue = calls.filter((c) => JSON.stringify(c).includes("very-secret-key"));
  assert.deepEqual(withValue.map((c) => c[1]), ["/api/internal/plugin-net/grants"]);
});

test("秘密: 未設定なら札を出さず、消せる", async () => {
  const { api, calls } = setup();
  assert.deepEqual(await api.grant("vis-hub", "kaggle"), { ok: false, reason: "secret-not-set" });
  assert.equal(calls.length, 0);
  await api.secretSet("vis-hub", "kaggle", "k");
  assert.equal(api.secretClear("vis-hub", "kaggle"), true);
  assert.equal(api.secretStatus("vis-hub", "kaggle").hasValue, false);
  assert.equal(api.secretClear("vis-hub", "../x"), false);
});
