/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// Messages API の電文アダプタ。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const a = require("./anthropic");

const PROVIDER = { id: "an", kind: "anthropic", endpoint: "https://api.anthropic.com", models: {} };
const base = { provider: PROVIDER, model: "m1", apiKey: "K" };
const body = (r) => JSON.parse(r.body.toString("utf8"));

test("画像→文章: 画像を先に置き、x-api-key と版のヘッダを付け、temperature は送らない", () => {
  const r = a.buildRequest({ ...base, capability: "image-to-text", prompt: "説明して", imageBase64: "AA", mimeType: "image/jpeg", temperature: 0.2 });
  assert.equal(r.path, "/v1/messages");
  assert.equal(r.headers["x-api-key"], "K");
  assert.equal(r.headers["anthropic-version"], "2026-10-21");
  const b = body(r);
  assert.equal("temperature" in b, false);
  assert.equal(b.max_tokens > 0, true);
  assert.deepEqual(b.messages[0].content.map((c) => c.type), ["image", "text"]);
  assert.equal(b.messages[0].content[0].source.media_type, "image/jpeg");
});

test("画像の生成と音声には対応しない", () => {
  assert.equal(a.supports("image-to-image"), false);
  assert.equal(a.supports("speech-to-text"), false);
});

test("往復の中では受け取った content をそのまま返し、前の発言の分は組み直す", () => {
  const content = [{ type: "thinking", thinking: "t", signature: "sig" }, { type: "tool_use", id: "u1", name: "f", input: {} }];
  const call = { id: "u1", name: "f", args: {}, providerState: { anthropicContent: content } };
  const turn = [{ role: "user", text: "q" }, { role: "assistant", toolCalls: [call] }, { role: "tool", toolCallId: "u1", text: "ok" }];
  const now = body(a.buildChatRequest({ ...base, messages: turn }));
  assert.deepEqual(now.messages[1].content, content);
  assert.equal(now.messages[2].content[0].type, "tool_result");
  const later = body(a.buildChatRequest({ ...base, messages: [...turn, { role: "user", text: "次" }] }));
  assert.equal(later.messages[1].content.some((c) => c.type === "thinking"), false);
});

test("応答: ツールは stop_reason が tool_use のときだけ。refusal は blockReason", () => {
  const content = [{ type: "text", text: "x" }, { type: "tool_use", id: "u", name: "f", input: { a: 1 } }];
  const used = a.normalizeChat({ content, stop_reason: "tool_use", usage: {} });
  assert.equal(used.toolCalls.length, 1);
  const cut = a.normalizeChat({ content, stop_reason: "max_tokens", usage: {} });
  assert.equal((cut.toolCalls || []).length, 0);
  assert.ok(a.normalizeChat({ content: [], stop_reason: "refusal", usage: {} }).blockReason);
});

test("一覧: ページの指定と、モデル名の取り出し", () => {
  const r = a.buildListRequest({ ...base });
  assert.match(r.path, /^\/v1\/models\?limit=1000/);
  const list = a.parseModelList({ data: [{ id: "m-a" }, { id: "m-b" }], has_more: false });
  assert.ok(JSON.stringify(list).includes("m-a"));
});
