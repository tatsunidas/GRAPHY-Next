/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 仮想内視鏡ウィンドウの左右の機能パネル。畳むと、開くボタンだけの細い帯になる。開閉は localStorage に保存する。 */
import { useCallback, useState, type ReactNode } from "react";

export type PanelSide = "left" | "right";
export const panelOpenKey = (side: PanelSide) => `graphy.virtualendo.${side}PanelOpen`;

/** 保存された開閉（無ければ開く）。 */
export function readPanelOpen(side: PanelSide): boolean {
  try {
    return localStorage.getItem(panelOpenKey(side)) !== "0";
  } catch {
    return true;
  }
}

export function usePanelOpen(side: PanelSide): [boolean, () => void] {
  const [open, setOpen] = useState(() => readPanelOpen(side));
  const toggle = useCallback(() => {
    setOpen((v) => {
      try {
        localStorage.setItem(panelOpenKey(side), v ? "0" : "1");
      } catch {
        /* 保存できなくても開閉はできる */
      }
      return !v;
    });
  }, [side]);
  return [open, toggle];
}

export function SidePanel({ side, open, onToggle, title, openLabel, closeLabel, children }: { side: PanelSide; open: boolean; onToggle: () => void; title: string; openLabel: string; closeLabel: string; children: ReactNode }) {
  const arrow = (side === "left") === open ? "◀" : "▶";
  const border = side === "left" ? { borderRight: "1px solid #23292f" } : { borderLeft: "1px solid #23292f" };
  if (!open) {
    return (
      <div style={{ ...strip, ...border }} data-testid={`ve-panel-${side}`} data-open="0">
        <button style={toggleBtn} onClick={onToggle} title={openLabel} aria-label={openLabel} aria-expanded={false} data-testid={`ve-panel-${side}-toggle`}>
          {arrow}
        </button>
      </div>
    );
  }
  return (
    <div style={{ ...panel, ...border }} data-testid={`ve-panel-${side}`} data-open="1">
      <div style={{ ...head, flexDirection: side === "left" ? "row" : "row-reverse" }}>
        <span style={headTitle}>{title}</span>
        <button style={toggleBtn} onClick={onToggle} title={closeLabel} aria-label={closeLabel} aria-expanded data-testid={`ve-panel-${side}-toggle`}>
          {arrow}
        </button>
      </div>
      <div style={content}>{children}</div>
    </div>
  );
}

const panel: React.CSSProperties = { width: 240, flex: "0 0 240px", display: "flex", flexDirection: "column", background: "#101418", minHeight: 0 };
const strip: React.CSSProperties = { width: 22, flex: "0 0 22px", background: "#101418", display: "flex", justifyContent: "center", paddingTop: 6 };
const head: React.CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 8px", borderBottom: "1px solid #23292f" };
const headTitle: React.CSSProperties = { fontSize: 13, fontWeight: 600, color: "#e6eaee" };
const toggleBtn: React.CSSProperties = { background: "transparent", border: "none", color: "#aab4be", cursor: "pointer", fontSize: 11, padding: "2px 4px", height: 22 };
const content: React.CSSProperties = { flex: 1, minHeight: 0, overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 10, fontSize: 12, color: "#cfd6dd" };
