/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** シーン一覧の中の「目印」の欄。名前の変更・削除は 2D 窓へ頼む。 */
import { useState } from "react";
import { useI18n } from "../i18n/i18n";
import type { RefPoints } from "./useRefPoints";

export function RefPointSection({ refPoints, active, onToggle }: { refPoints: RefPoints; active: boolean; onToggle: () => void }) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<{ uid: string; text: string } | null>(null);
  const { points, connected, ctx, selected } = refPoints;
  const note = !ctx ? "refPoint.noSpace" : connected === false ? "refPoint.no2d" : null;

  const commit = () => {
    const e = editing;
    setEditing(null);
    if (e && e.text.trim()) void refPoints.rename(e.uid, e.text.trim());
  };

  return (
    <div style={box}>
      <button style={active ? btnActive : btn} onClick={onToggle} data-testid="viewer3d-point-toggle" aria-pressed={active}>
        {active ? t("refPoint.stop") : t("refPoint.start")}
      </button>
      {note && <div style={noteText} data-testid="viewer3d-point-note">{t(note)}</div>}
      {points.map((p) => (
        <div key={p.uid} style={{ ...row, ...(p.uid === selected ? rowSel : null) }} data-testid="viewer3d-point-row">
          {editing?.uid === p.uid ? (
            <input
              autoFocus
              style={input}
              value={editing.text}
              maxLength={64}
              onChange={(e) => setEditing({ uid: p.uid, text: e.target.value })}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === "Enter") commit();
                else if (e.key === "Escape") setEditing(null);
              }}
              data-testid="viewer3d-point-name"
            />
          ) : (
            <button
              style={name}
              title={p.lps.map((v) => v.toFixed(1)).join(", ") + " mm"}
              onClick={() => refPoints.select(p.uid)}
              onDoubleClick={() => setEditing({ uid: p.uid, text: p.label })}
              data-testid="viewer3d-point-go"
            >
              {p.label}
            </button>
          )}
          <button style={icon} title={t("refPoint.rename")} onClick={() => setEditing({ uid: p.uid, text: p.label })} data-testid="viewer3d-point-rename">
            ✎
          </button>
          <button style={icon} title={t("refPoint.delete")} disabled={p.locked} onClick={() => void refPoints.remove(p.uid)} data-testid="viewer3d-point-delete">
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

const box: React.CSSProperties = { borderTop: "1px solid #2c343b", padding: "8px 10px", display: "flex", flexDirection: "column", gap: 4 };
const btn: React.CSSProperties = { background: "#1d242a", color: "#c7d0d8", border: "1px solid #2c343b", borderRadius: 5, padding: "5px 8px", fontSize: 12, cursor: "pointer" };
const btnActive: React.CSSProperties = { ...btn, background: "#14506b", borderColor: "#5fd0ff", color: "#fff" };
const noteText: React.CSSProperties = { fontSize: 11, color: "#c9a96a" };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 4, fontSize: 12, borderRadius: 4, padding: "1px 2px" };
const rowSel: React.CSSProperties = { background: "#14506b" };
const name: React.CSSProperties = { flex: 1, textAlign: "left", background: "none", border: "none", color: "#c7d0d8", cursor: "pointer", fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const input: React.CSSProperties = { flex: 1, minWidth: 0, background: "#11161a", color: "#fff", border: "1px solid #5fd0ff", borderRadius: 4, fontSize: 12, padding: "1px 4px" };
const icon: React.CSSProperties = { background: "none", border: "none", color: "#9aa6b0", cursor: "pointer", fontSize: 13 };
