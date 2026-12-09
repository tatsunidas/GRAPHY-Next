/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 選択中の ROI に画面外のものがあるときの表示（移動・削除は画面外にも効く）。 */
import { useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { imageIdOfRoi, onScreenImageIds, selectedRoiUids, summarizeSelection } from "../viewer/roiDelete";

export function RoiSelectionBadge() {
  const { t } = useI18n();
  const [s, setS] = useState({ total: 0, offScreen: 0 });
  useEffect(() => {
    // 選択の変化とスライス送りの両方で変わる。イベントはビューポートごとなので、短い間隔で数え直す。
    const timer = window.setInterval(() => {
      const next = summarizeSelection(selectedRoiUids(), imageIdOfRoi, onScreenImageIds());
      setS((cur) => (cur.total === next.total && cur.offScreen === next.offScreen ? cur : next));
    }, 250);
    return () => window.clearInterval(timer);
  }, []);
  if (s.offScreen === 0) return null;
  return (
    // 高さ 0 の枠を置き、タイルの領域の上端に重ねる（配置はずらさない）。
    <div style={{ position: "relative", height: 0, zIndex: 20 }}>
    <div data-testid="roi-selection-badge" style={{
      position: "absolute", top: 6, left: "50%", transform: "translateX(-50%)", pointerEvents: "none",
      background: "#fff3cd", color: "#5c4400", border: "1px solid #d9b44a", borderRadius: 12, padding: "2px 12px", fontSize: 12,
    }}>
      {t("roi.selection.badge", { n: s.total, off: s.offScreen })}
    </div>
    </div>
  );
}
