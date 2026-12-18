/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * プラグインが別のプラグインを呼ぶ前の確認（`host.plugins.callService`・H80）。本体の窓で、呼び出し元・相手・サービス・引数を見せる。
 * **既定のボタンは［取り消し］**（Enter・Esc は取り消し）。同じ組・同じサービスを同じセッション中は聞き直さない選択肢を付ける
 * （書き込み系の `write` は毎回聞く。画像を外へ送る同意は、実際に送る側が別に毎回出す）。
 *
 * 置き方は `pluginSeriesPickApi.tsx` と同じ（ストア＋ツリー内の Host＋portal。`App.tsx` に 1 つだけ）。
 */
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n/i18n";
import type { CallConfirmRequest } from "./pluginCallCore";

interface Pending {
  req: CallConfirmRequest;
  resolve: (allowed: boolean) => void;
}

let current: Pending | null = null;
const waiting: Pending[] = [];
const listeners = new Set<() => void>();
/** 「このセッションでは聞き直さない」を選んだ組（read・display のサービスだけ）。リロードで消える。 */
const remembered = new Set<string>();

const emit = () => listeners.forEach((l) => l());
const rememberKey = (r: CallConfirmRequest) => `${r.callerId}\u0000${r.targetId}\u0000${r.service}`;

export function subscribePluginCall(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
export function peekPluginCall(): Pending | null {
  return current;
}

export function settlePluginCall(allowed: boolean, remember = false): void {
  const done = current;
  current = waiting.shift() ?? null;
  if (done && allowed && remember && done.req.effect !== "write") remembered.add(rememberKey(done.req));
  emit();
  done?.resolve(allowed);
}

/** 確認を出す。聞き直さない組なら即 true。 */
export function confirmPluginCall(req: CallConfirmRequest): Promise<boolean> {
  if (req.effect !== "write" && remembered.has(rememberKey(req))) return Promise.resolve(true);
  return new Promise((resolve) => {
    const p: Pending = { req, resolve };
    if (current) {
      waiting.push(p);
      return;
    }
    current = p;
    emit();
  });
}

/** テスト用: ストアを空に戻す（待っている確認は取り消しで終える）。 */
export function resetPluginCallForTest(): void {
  const all = [current, ...waiting].filter((x): x is Pending => x != null);
  current = null;
  waiting.length = 0;
  remembered.clear();
  all.forEach((p) => p.resolve(false));
  emit();
}

export function PluginCallConfirmHost(): ReactNode {
  const p = useSyncExternalStore(subscribePluginCall, peekPluginCall, peekPluginCall);
  if (!p) return null;
  return <PluginCallConfirmDialog req={p.req} />;
}

function PluginCallConfirmDialog({ req }: { req: CallConfirmRequest }) {
  const { t } = useI18n();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") settlePluginCall(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const argText = Object.entries(req.args).map(([k, v]) => `${k}: ${String(v)}`).join("\n");
  const remember = useRef(false);
  return createPortal(
    <div style={backdrop} data-testid="plugincall-dialog">
      <div style={panel} role="dialog" aria-modal="true" aria-labelledby="plugincall-title">
        <div id="plugincall-title" style={title}>{t("pluginCall.title", { caller: req.callerName, target: req.targetName })}</div>
        <div style={body}>
          <div data-testid="plugincall-what">{t("pluginCall.what", { service: req.service, capability: req.capability })}</div>
          <div style={{ color: "#556" }}>{req.description}</div>
          {argText && <pre style={argsBox} data-testid="plugincall-args">{argText}</pre>}
          <div style={{ color: "#8a5a00" }} data-testid="plugincall-note">{t("pluginCall.imageNote")}</div>
          {req.effect !== "write" && (
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input type="checkbox" data-testid="plugincall-remember" onChange={(e) => (remember.current = e.target.checked)} />
              {t("pluginCall.remember")}
            </label>
          )}
        </div>
        <div style={footer}>
          <span style={{ flex: 1 }} />
          <button autoFocus data-testid="plugincall-cancel" onClick={() => settlePluginCall(false)}>{t("common.cancel")}</button>
          <button data-testid="plugincall-allow" onClick={() => settlePluginCall(true, remember.current)}>{t("pluginCall.allow")}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const backdrop: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10000 };
const panel: React.CSSProperties = { width: 520, maxWidth: "94vw", background: "#fff", borderRadius: 8, fontSize: 13, color: "#222", boxShadow: "0 10px 40px rgba(0,0,0,0.3)" };
const title: React.CSSProperties = { padding: "12px 16px", fontWeight: 600, borderBottom: "1px solid #e3e3e8" };
const body: React.CSSProperties = { padding: "12px 16px", display: "flex", flexDirection: "column", gap: 8 };
const argsBox: React.CSSProperties = { margin: 0, padding: 8, background: "#f4f4f7", borderRadius: 4, fontSize: 12, whiteSpace: "pre-wrap", maxHeight: 140, overflow: "auto" };
const footer: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8, padding: "10px 16px" };
