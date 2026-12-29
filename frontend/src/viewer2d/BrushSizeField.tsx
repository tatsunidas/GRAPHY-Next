/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ツールバーのブラシの直径。規則が既定でないときは「規則あり」を横に出す。 */
import { useState } from "react";
import { FALLBACK_BOUNDS, isInBounds, useBrushDiameter, type BrushBounds } from "../viewer/brushSize";
import { isDefaultRules, useEditRules } from "../viewer/editRules";
import { useI18n } from "../i18n/i18n";

export default function BrushSizeField({ bounds, onChange }: { bounds: () => BrushBounds | null; onChange: (diameter: number) => void }) {
  const { t } = useI18n();
  const diameter = useBrushDiameter();
  const rules = useEditRules();
  // 打っている途中の文字。確定していない間だけ持つ。
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const b = bounds() ?? FALLBACK_BOUNDS;

  const type = (text: string) => {
    setDraft(text);
    const v = Number(text);
    if (text.trim() !== "" && isInBounds(v, b)) {
      setError(null);
      onChange(v);
    } else setError(t("viewer2d.tool.brushSizeError", { min: b.min, max: b.max, unit: b.unit, current: diameter }));
  };

  return (
    <span style={{ fontSize: 11, color: "#33404d", display: "inline-flex", alignItems: "center", gap: 3 }} title={t("viewer2d.tool.brushSizeHint", { min: b.min, max: b.max, unit: b.unit })}>
      {t("viewer2d.tool.brushDiameter")}
      <input
        type="number" step="any" data-testid="brush-diameter" value={draft ?? String(diameter)}
        onChange={(e) => type(e.target.value)}
        onBlur={() => { setDraft(null); setError(null); }}
        style={{ width: 58, fontSize: 11, borderColor: error ? "#b3261e" : undefined }}
      />
      {b.unit}
      {error && <span role="alert" style={{ color: "#b3261e" }} data-testid="brush-error">{error}</span>}
      {!isDefaultRules(rules) && (
        <span style={{ background: "#fff3cd", color: "#6b4e00", borderRadius: 4, padding: "0 6px" }} data-testid="brush-rules-active">{t("roiRules.active")}</span>
      )}
    </span>
  );
}
