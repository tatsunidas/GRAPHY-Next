/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// プラグインの呼び出し元の確認（aiEgressGate.js）。画像の確認・記録の検査は aiImageGate.test.js。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createGate } = require("./aiEgressGate");

const PLUGINS = {
  art: { id: "art", name: "Art\nPlugin", permissions: ["ai-egress"] },
  noperm: { id: "noperm", name: "NoPerm", permissions: ["ai-tools"] },
};
const gate = createGate({ lookupPlugin: async (id) => PLUGINS[id] || null });
const req = (extra = {}) => ({ capability: "image-to-image", prompt: "p", imageBase64: "QUJD", claimedPluginId: "art", scopeKey: "s1", ...extra });

test("宣言のあるプラグインは通る。自己申告の項目は渡さず、名前は 1 行にする", async () => {
  const g = await gate.check(req());
  assert.equal(g.ok, true);
  assert.equal("claimedPluginId" in g.req, false);
  assert.equal("scopeKey" in g.req, false);
  assert.equal(g.req.imageBase64, "QUJD");
  assert.equal(g.pluginName.includes("\n"), false);
});

test("申告なし・未知・権限なし・引き当て失敗は unknown-caller", async () => {
  for (const id of [undefined, "ghost", "noperm", 3]) {
    assert.deepEqual(await gate.check(req({ claimedPluginId: id })), { ok: false, error: "unknown-caller" }, String(id));
  }
  const broken = createGate({ lookupPlugin: async () => { throw new Error("backend down"); } });
  assert.deepEqual(await broken.check(req()), { ok: false, error: "unknown-caller" });
  assert.deepEqual(await gate.check(null), { ok: false, error: "empty-request" });
});
