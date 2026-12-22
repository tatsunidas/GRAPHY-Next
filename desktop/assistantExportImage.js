/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// アシスタントからの画像書き出しの依頼（main 側の純ロジック。`electron` は import しない）。
// 🔴 依頼元の名前は main が固定する（レンダラが渡した client は捨てる）。引数は MCP と同じスキーマで検査し、
//    結果は固定の項目だけ（パス・ファイル名・画素は通さない）。確認は書き出す窓での利用者の保存操作だけ。
const { TOOLS, validateArgs, projectExportImage } = require("./mcpTools");

const ASSISTANT_CLIENT = "AI アシスタント";
const SCHEMA = TOOLS.find((t) => t.name === "export_view_image").inputSchema;
/** レンダラへ返してよい失敗の理由（固定の語だけ）。 */
const ERRORS = new Set(["declined", "timeout", "busy", "no-viewer", "no-tile", "bad-result"]);

/** @returns {{error: string} | {cmd: {kind: "exportImage", client: string, params: object}}} */
function prepare(cmd) {
  const p = cmd && typeof cmd === "object" && cmd.params !== undefined && cmd.params !== null ? cmd.params : {};
  const bad = validateArgs(SCHEMA, p);
  if (bad) return { error: bad };
  return { cmd: { kind: "exportImage", client: ASSISTANT_CLIENT, params: { ...p } } };
}

/** 中継の結果 → レンダラへ返す形。成功は固定 11 項目だけ。 */
function project(res) {
  if (!res || res.ok !== true) {
    const e = res && typeof res.error === "string" ? res.error : "";
    return { ok: false, error: ERRORS.has(e) ? e : "export-failed" };
  }
  return { ok: true, exported: projectExportImage(res.data) };
}

module.exports = { ASSISTANT_CLIENT, prepare, project };
