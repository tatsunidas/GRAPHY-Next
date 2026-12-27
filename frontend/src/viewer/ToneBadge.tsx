/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useI18n } from "../i18n/i18n";

/** 線形でない階調で表示中の札（2D の状態バーと同じ文言）。窓の表示の横に置く。 */
export function ToneBadge({ kind, testId }: { kind: "sigmoid" | "voilut"; testId: string }) {
  const { t } = useI18n();
  return (
    <span data-testid={testId} data-tone={kind} style={badge} title={t("viewer2d.wl.adjust.tone.badge")}>
      {kind === "sigmoid" ? "SIGMOID" : "VOI LUT"}
    </span>
  );
}

const badge: React.CSSProperties = { fontSize: 11, color: "#9fd3ff", border: "1px solid #2a465a", background: "#0f1e2a", borderRadius: 4, padding: "1px 7px", whiteSpace: "nowrap" };
