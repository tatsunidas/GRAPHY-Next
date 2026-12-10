/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useI18n } from "../i18n/i18n";
import { useSceneObjects } from "./scene3dStore";

/** Surface モードで、シーンに物体が 1 つも無いとき、空の黒い画面にならないよう案内を出す。 */
export function SurfaceModeHint() {
  const { t } = useI18n();
  const objects = useSceneObjects();
  if (objects.length > 0) return null;
  return (
    <div
      data-testid="viewer3d-surface-empty"
      style={{ position: "absolute", left: 0, right: 0, top: "42%", textAlign: "center", color: "#9aa4b2", fontSize: 13, pointerEvents: "none", padding: "0 24px" }}
    >
      {t("viewer3d.surfaceMode.empty")}
    </div>
  );
}
