/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// レポートの［AI の下書き…］の送信。`electron` は import しない。
// 送るのは aiGateway.generate（確認の窓と記録は中の関門）。宛先とモデルは「画像→文章」の設定で、画面は指定できない。
// 「確認済みのモデルだけ使う」の設定は backend の台帳に聞く。聞けないときは送らない。
"use strict";

const MAX_PROMPT = 8000;

/**
 * @param {{gateway: {resolveCapability: Function, generate: Function},
 *          checkModel: (body: object) => Promise<{allowed: boolean, status: string, confirmedOnly: boolean, name: string} | null>}} deps
 */
function createReportDraft({ gateway, checkModel }) {
  /** 送り先と、そのモデルを使ってよいか。画像を用意する前にも呼ぶ。 */
  async function check() {
    const dest = gateway.resolveCapability("image-to-text");
    if (!dest.ok) return { ok: false, error: dest.error };
    if (!dest.hasApiKey) return { ok: false, error: "no-api-key" };
    let model = null;
    try {
      model = await checkModel({ providerId: dest.providerId, providerLabel: dest.label, model: dest.model });
    } catch {
      model = null;
    }
    const info = { providerId: dest.providerId, label: dest.label, model: dest.model, endpointHost: dest.endpointHost };
    if (!model) return { ok: false, error: "model-check-failed", ...info };
    if (model.allowed !== true) return { ok: false, error: "model-not-confirmed", modelName: model.name, status: model.status, ...info };
    return { ok: true, ...info };
  }

  async function run(req) {
    const dest = await check();
    if (!dest.ok) return dest;
    const r = req || {};
    const res = await gateway.generate(
      {
        capability: "image-to-text",
        prompt: typeof r.prompt === "string" ? r.prompt.slice(0, MAX_PROMPT) : "",
        images: Array.isArray(r.images) ? r.images : [],
      },
      { sender: "report" },
    );
    if (!res.ok) return { ok: false, error: res.error === "egress-canceled" ? "canceled" : res.error };
    if (!res.text) return { ok: false, error: res.blockReason ? `blocked: ${res.blockReason}` : "empty-response" };
    return { ok: true, text: res.text, provenance: { ...res.provenance, label: dest.label } };
  }

  return { check, run };
}

module.exports = { createReportDraft };
