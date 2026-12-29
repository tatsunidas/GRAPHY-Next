/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * プラグインが使うモデルの申告（`host.models.check` と、`compute.runJob`・`inference.open` の `model`）。
 * 申告どおりのモデルが実際に使われるかは、本体は確かめない。止める判断は backend が持つ。
 */
import { HttpError, httpGet } from "../http";
import { tOutsideReact as t } from "../i18n/i18n";
import type { PluginManifest, PluginModelCheckResult, PluginModelRef } from "./pluginTypes";

const text = (s: unknown): s is string => typeof s === "string" && s.trim() !== "" && s.length <= 64;

export async function checkPluginModel(m: PluginManifest, ref: PluginModelRef): Promise<PluginModelCheckResult> {
  const sha = ref?.weightsSha256;
  if (!text(ref?.modelId) || !text(ref.version) || (sha !== undefined && !/^[0-9a-fA-F]{64}$/.test(sha))) {
    return { ok: false, error: "bad-model" };
  }
  const q = new URLSearchParams({ pluginId: m.id, modelId: ref.modelId, version: ref.version });
  if (sha) q.set("weightsSha256", sha);
  try {
    const c = await httpGet<Omit<Extract<PluginModelCheckResult, { ok: true }>, "ok">>(`/api/ai-models/check?${q}`);
    return { ok: true, allowed: c.allowed, registered: c.registered, status: c.status, confirmedOnly: c.confirmedOnly };
  } catch {
    // 台帳が読めなければ、使えるとは言わない
    return { ok: false, error: "model-ledger-unavailable" };
  }
}

/** 台帳に載っているモデルの名前。無ければ id。 */
export async function declaredModelName(m: PluginManifest, ref: PluginModelRef): Promise<string> {
  try {
    const ledger = await httpGet<{ models: Array<{ pluginId: string; modelId: string; version: string; name: string }> }>("/api/ai-models");
    return ledger.models.find((x) => x.pluginId === m.id && x.modelId === ref.modelId && x.version === ref.version)?.name ?? ref.modelId;
  } catch {
    return ref.modelId;
  }
}

/** backend が申告を理由に断った応答なら、本体の窓を出す。 */
export function showIfBlocked(m: PluginManifest, e: unknown): void {
  if (!(e instanceof HttpError) || e.detail?.error !== "model-not-confirmed") return;
  const model = e.detail.model as { name?: string; modelId?: string; version?: string; status?: string } | undefined;
  showModelBlocked(m.name, { name: model?.name ?? model?.modelId ?? "?", version: model?.version ?? "?", status: model?.status });
}

/** 「確認済みだけ使う」で止めた理由を、本体の窓で出す（どのプラグインでも同じ説明になる）。 */
export function showModelBlocked(pluginName: string, model: { name: string; version: string; status?: string }): void {
  document.querySelector('[data-testid="model-blocked"]')?.remove();
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, css: Partial<CSSStyleDeclaration>, content?: string) => {
    const node = document.createElement(tag);
    Object.assign(node.style, css);
    if (content !== undefined) node.textContent = content;
    return node;
  };
  const overlay = el("div", {
    position: "fixed", inset: "0", zIndex: "100000", background: "rgba(10,20,30,0.45)",
    display: "flex", alignItems: "center", justifyContent: "center",
  });
  overlay.setAttribute("data-testid", "model-blocked");
  overlay.setAttribute("role", "alertdialog");
  overlay.setAttribute("aria-modal", "true");
  const box = el("div", {
    background: "#fff", color: "#223", borderRadius: "10px", padding: "18px 20px", width: "min(480px, 92vw)",
    boxShadow: "0 10px 40px rgba(0,0,0,0.3)", fontSize: "13px", lineHeight: "1.6",
  });
  const status = t(`aiModels.status.${model.status ?? "UNCONFIRMED"}`);
  const foot = el("div", { display: "flex", justifyContent: "flex-end", marginTop: "14px" });
  const close = el("button", { padding: "5px 14px", borderRadius: "4px", border: "1px solid #9aa5b1", cursor: "pointer" }, t("aiModels.blocked.close"));
  close.setAttribute("data-testid", "model-blocked-close");
  foot.append(close);
  box.append(
    el("div", { fontSize: "15px", fontWeight: "700", marginBottom: "8px" }, t("aiModels.blocked.title")),
    el("div", {}, t("aiModels.blocked.body", { plugin: pluginName })),
    el("div", { fontWeight: "600", margin: "8px 0" }, t("aiModels.blocked.model", { name: model.name, version: model.version, status })),
    el("div", {}, t("aiModels.blocked.next")),
    foot,
  );
  overlay.append(box);
  const done = () => {
    window.removeEventListener("keydown", onKey, true);
    overlay.remove();
  };
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      done();
    }
  };
  close.addEventListener("click", done);
  window.addEventListener("keydown", onKey, true);
  document.body.appendChild(overlay);
  close.focus();
}
