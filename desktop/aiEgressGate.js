/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// プラグインの AI 呼び出し（graphy:ai-generate）の呼び出し元の確認。`electron` は import しない
// （`node --test` が npm install なしで走るため）。画像の確認・付帯情報の除去・記録は aiGateway の中の関門（aiImageGate.js）。
//
// 🔴 main は呼び出し元のプラグインを区別できない。`claimedPluginId` は**自己申告**で、権限の証明ではない
//    （インストール済みで ai-egress を宣言しているプラグインの id に限り受理するだけ）。確認の窓にも自己申告と出す。
const { oneLine } = require("./assistantPluginTools");

/**
 * @param {object} deps
 * @param {(id: string) => Promise<{id: string, name?: string, permissions?: string[]} | null>} deps.lookupPlugin  main が backend から引く
 */
function createGate({ lookupPlugin }) {
  /**
   * @returns {Promise<{ok: true, req: object, pluginName: string} | {ok: false, error: string}>}
   *   ok のとき req は aiGateway.generate に渡してよい形（自己申告の項目は除去済み）。
   */
  async function check(req) {
    if (!req || typeof req !== "object") return { ok: false, error: "empty-request" };
    const claimed = typeof req.claimedPluginId === "string" ? req.claimedPluginId : "";
    const { claimedPluginId: _c, scopeKey: _s, ...forward } = req;
    let plugin = null;
    try {
      plugin = claimed ? await lookupPlugin(claimed) : null;
    } catch {
      plugin = null;
    }
    if (!plugin || !Array.isArray(plugin.permissions) || !plugin.permissions.includes("ai-egress")) {
      return { ok: false, error: "unknown-caller" };
    }
    return { ok: true, req: forward, pluginName: oneLine(plugin.name || plugin.id, 60) };
  }

  return { check };
}

module.exports = { createGate };
