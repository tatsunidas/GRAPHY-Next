/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 3D ビューアの右パネル: 「ROI の色で体積を塗る」の切替と、その状態の案内。
// 色・不透明度・可視は、シーンオブジェクトの ROI の行の値をそのまま使う（ここには欄を作らない）。
import type { CSSProperties } from "react";
import { useI18n } from "../i18n/i18n";
import { ProgressBar } from "../viewer/ProgressBar";
import { setLabelColoring, useLabelColoring, useLabelColoringStatus, useSceneObjects } from "./scene3dStore";

const MIB = 1024 * 1024;

export function LabelColoringSection({ cinematicOn }: { cinematicOn: boolean }) {
  const { t } = useI18n();
  const lc = useLabelColoring();
  const status = useLabelColoringStatus();
  const roiCount = useSceneObjects().filter((o) => o.kind === "roi").length;
  const empty = roiCount === 0;
  const mb = (bytes: number) => String(Math.max(1, Math.ceil(bytes / MIB)));

  let message = "";
  let warn = false;
  if (empty) message = t("viewer3d.labelColoring.empty");
  else if (lc.enabled && !cinematicOn) message = t("viewer3d.labelColoring.cinematicOnly");
  else if (lc.enabled && status.state === "preparing") {
    if (status.phase === "upload") message = t("viewer3d.labelColoring.uploading");
    else if (status.total && status.phase === "scan") message = t("viewer3d.labelColoring.scanningN", { n: String(status.done ?? 0), total: String(status.total) });
    else if (status.total) message = t("viewer3d.labelColoring.preparingN", { n: String(status.done ?? 0), total: String(status.total) });
    else message = t("viewer3d.labelColoring.preparing");
  }
  else if (lc.enabled && status.state === "ok") message = t("viewer3d.labelColoring.status", { n: String(status.count), mb: mb(status.bytes) });
  else if (lc.enabled && status.state === "oom") {
    message = t("viewer3d.labelColoring.oom", { mb: mb(status.bytes) });
    warn = true;
  } else if (lc.enabled && status.state === "too-many") {
    message = t("viewer3d.labelColoring.tooMany", { n: String(status.count) });
    warn = true;
  }

  return (
    <div style={box} data-testid="viewer3d-label-section">
      <label style={{ ...row, opacity: empty ? 0.55 : 1 }} title={t("viewer3d.labelColoring.hint")}>
        <input
          type="checkbox"
          data-testid="viewer3d-label-coloring"
          checked={lc.enabled && !empty}
          disabled={empty}
          onChange={(e) => setLabelColoring({ enabled: e.target.checked })}
        />
        <span>{t("viewer3d.labelColoring")}</span>
      </label>
      {lc.enabled && !empty && (
        <div style={row}>
          <span style={{ color: "#93a0ab" }}>{t("viewer3d.labelOutside")}</span>
          {(["keep", "hide"] as const).map((v) => (
            <button
              key={v}
              type="button"
              data-testid={`viewer3d-label-outside-${v}`}
              aria-pressed={lc.outside === v}
              style={lc.outside === v ? segOn : seg}
              onClick={() => setLabelColoring({ outside: v })}
            >
              {t(`viewer3d.labelOutside.${v}`)}
            </button>
          ))}
        </div>
      )}
      {message && (
        <div style={{ ...note, ...(warn ? noteWarn : null) }} data-testid="viewer3d-label-status" data-state={empty ? "empty" : status.state} role={warn ? "alert" : undefined}>
          {message}
          {lc.enabled && !empty && status.state === "preparing" && (
            <div data-testid="viewer3d-label-progress" data-done={status.phase !== "upload" ? String(status.done ?? "") : ""} data-total={status.phase !== "upload" ? String(status.total ?? "") : ""}>
              <ProgressBar width={160} {...(status.phase !== "upload" && status.total ? { done: status.done ?? 0, total: status.total } : {})} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const box: CSSProperties = { display: "flex", flexDirection: "column", gap: 5, width: "100%", fontSize: 12, color: "#e6eaee" };
const row: CSSProperties = { display: "flex", alignItems: "center", gap: 6 };
const seg: CSSProperties = {
  padding: "3px 8px",
  background: "#1b2126",
  color: "#c7d0d8",
  border: "1px solid #2c343b",
  borderRadius: 5,
  cursor: "pointer",
  fontSize: 12,
};
const segOn: CSSProperties = { ...seg, background: "#0b5cad", color: "#fff", border: "1px solid #0b5cad" };
const note: CSSProperties = { fontSize: 11, color: "#93a0ab", lineHeight: 1.5 };
const noteWarn: CSSProperties = { color: "#ffb86b" };
