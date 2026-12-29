/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// AI 結果の確認・操作者の名前・AI モデルの窓で共通に使う見た目。
import type { CSSProperties } from "react";

export const overlay: CSSProperties = {
  position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", display: "flex",
  alignItems: "center", justifyContent: "center", zIndex: 1000,
};
export const dialog: CSSProperties = {
  background: "#fff", borderRadius: 10, boxShadow: "0 10px 40px rgba(0,0,0,0.3)", maxWidth: "94vw",
  maxHeight: "90vh", display: "flex", flexDirection: "column", overflow: "hidden", color: "#1a1a1a",
};
export const header: CSSProperties = {
  display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10,
  padding: "10px 16px", borderBottom: "1px solid #e6eaee",
};
export const content: CSSProperties = { padding: "12px 16px", overflow: "auto", fontSize: 13 };
export const muted: CSSProperties = { color: "#667", fontSize: 12 };
export const errorText: CSSProperties = { color: "#b00020", fontSize: 12, padding: "6px 0" };
export const formRow: CSSProperties = {
  display: "grid", gridTemplateColumns: "170px 1fr", gap: 10, alignItems: "center", padding: "7px 0",
};
export const input: CSSProperties = {
  padding: "5px 8px", border: "1px solid #cdd5de", borderRadius: 6, fontSize: 13, background: "#fff", minWidth: 0,
};
export const actions: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 8, paddingTop: 12 };
export const btn: CSSProperties = {
  padding: "5px 12px", border: "1px solid #cdd5de", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 13,
};
export const primaryBtn = (disabled: boolean): CSSProperties => ({
  ...btn, border: "1px solid #0b5cad", background: "#0b5cad", color: "#fff",
  opacity: disabled ? 0.45 : 1, cursor: disabled ? "default" : "pointer",
});
export const th: CSSProperties = {
  textAlign: "left", padding: "5px 8px", borderBottom: "1px solid #dfe3e8", color: "#556", fontWeight: 600, whiteSpace: "nowrap",
};
export const td: CSSProperties = { padding: "5px 8px", borderBottom: "1px solid #eef1f4", verticalAlign: "top" };

export type Tone = "warn" | "ok" | "ng" | "plain";
export const pill = (tone: Tone): CSSProperties => {
  const c = { warn: ["#fff6e0", "#8a5a00", "#e6c67a"], ok: ["#e8f6ec", "#1f6b3a", "#9fd0ae"], ng: ["#fdeaea", "#a02525", "#e6b8b8"], plain: ["#f1f3f5", "#555f69", "#cfd5db"] }[tone];
  return { display: "inline-block", background: c[0], color: c[1], border: `1px solid ${c[2]}`, borderRadius: 10, padding: "0 9px", fontSize: 12, whiteSpace: "nowrap" };
};
