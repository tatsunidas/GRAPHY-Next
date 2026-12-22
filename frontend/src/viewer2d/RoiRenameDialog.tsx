/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ROI の名前の一括変更ダイアログ。選んだ行（形・塗り・球・計測）を同じ名前にする。状態は入力だけ持ち、書き込みは親が行う。
 * 名前専用の小さな窓（範囲・説明などの属性は ✎ の窓で 1 件ずつ）。
 */
import { useState } from "react";
import { useI18n } from "../i18n/i18n";
import { backdropClose } from "../ui/backdropClose";

export function RoiRenameDialog({ count, onApply, onClose }: { count: number; onApply: (name: string, numbered: boolean) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [numbered, setNumbered] = useState(false);
  const ok = name.trim().length > 0;
  const apply = () => { if (ok) onApply(name, numbered); };
  return (
    <div style={backdrop} {...backdropClose(onClose)}>
      <div style={dialog} onClick={(e) => e.stopPropagation()} data-testid="roi-rename-dialog" onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
        <div style={head}>
          <strong style={{ fontSize: 13 }}>{t("roiMgr.bulk.renameHead", { n: count })}</strong>
          <span style={{ flex: 1 }} />
          <button onClick={onClose} style={hbtn} title={t("common.close")}>×</button>
        </div>
        <div style={body}>
          <label style={lbl}>{t("roiMgr.bulk.renameName")}</label>
          <input
            type="text" autoFocus value={name} style={input} data-testid="roi-rename-input"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") apply(); }}
          />
          <label style={{ display: "flex", alignItems: "center", gap: 4, color: "#33404d" }}>
            <input type="checkbox" checked={numbered} onChange={(e) => setNumbered(e.target.checked)} data-testid="roi-rename-numbered" />
            {t("roiMgr.bulk.renameNumbered")}
          </label>
        </div>
        <div style={foot}>
          <button onClick={onClose} style={btn}>{t("common.cancel")}</button>
          <button onClick={apply} disabled={!ok} style={{ ...btn, ...primary, opacity: ok ? 1 : 0.5 }} data-testid="roi-rename-apply">{t("roiMgr.bulk.renameApply")}</button>
        </div>
      </div>
    </div>
  );
}

const backdrop: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center" };
const dialog: React.CSSProperties = { width: 320, background: "#fff", borderRadius: 8, boxShadow: "0 8px 32px rgba(0,0,0,0.25)", fontSize: 12, display: "flex", flexDirection: "column" };
const head: React.CSSProperties = { display: "flex", alignItems: "center", gap: 4, padding: "8px 10px", borderBottom: "1px solid #e6eaee" };
const body: React.CSSProperties = { padding: "8px 10px", display: "flex", flexDirection: "column", gap: 6 };
const foot: React.CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 8, padding: "8px 10px", borderTop: "1px solid #e6eaee" };
const lbl: React.CSSProperties = { fontWeight: 600, color: "#5a6672" };
const input: React.CSSProperties = { padding: "3px 6px", border: "1px solid #cdd5de", borderRadius: 4, fontSize: 12 };
const hbtn: React.CSSProperties = { border: "none", background: "transparent", cursor: "pointer", fontSize: 16 };
const btn: React.CSSProperties = { border: "1px solid #cdd5de", borderRadius: 5, background: "#fff", cursor: "pointer", fontSize: 12, padding: "3px 10px" };
const primary: React.CSSProperties = { background: "#0b5cad", border: "1px solid #0b5cad", color: "#fff" };
