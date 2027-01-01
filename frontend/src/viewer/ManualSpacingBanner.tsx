/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 手入力の寸法を使っている間、常に出す帯。「直す…」で保存した値を直し、画面を読み直して組み直す。
 */
import { useSyncExternalStore } from "react";
import { useI18n } from "../i18n/i18n";
import { persistSpacing } from "./manualSpacing";
import { promptPixelSpacing } from "./manualSpacingDialog";
import { manualSpacingUsage, recordManualSpacing, subscribeManualSpacingUsage, type ManualSpacingUsage } from "./manualSpacingUsage";
import { formatSpacingMm } from "./volumeEligibility";

/** `reload`: 直したあとに画面を読み直す（組み直す）。false なら値を保存するだけ（次の実行から使う）。 */
export function ManualSpacingBanner({ reload = true }: { reload?: boolean }) {
  const { t } = useI18n();
  const usage = useSyncExternalStore(subscribeManualSpacingUsage, manualSpacingUsage);

  const fix = async (u: ManualSpacingUsage) => {
    const next = await promptPixelSpacing({ sliceSpacing: u.sliceSpacing, initial: u.spacing });
    if (!next) return;
    try {
      await persistSpacing(u.seriesUid, next);
    } catch (e) {
      window.alert(t("volumeSpacing.saveFailed", { error: String(e) }));
      return;
    }
    if (reload) window.location.reload();
    else recordManualSpacing({ ...u, spacing: next });
  };

  return (
    <>
      {usage.map((u) => (
        <div key={u.seriesUid} style={bar} data-testid="manual-spacing-banner" role="status">
          <span data-testid="manual-spacing-text">
            {t("volumeSpacing.banner", {
              col: formatSpacingMm(u.spacing.col),
              row: formatSpacingMm(u.spacing.row),
              slice: u.sliceSpacing === null ? "—" : formatSpacingMm(u.sliceSpacing),
            })}
          </span>
          <button type="button" style={button} onClick={() => void fix(u)} data-testid="manual-spacing-fix">
            {t("volumeSpacing.fix")}
          </button>
        </div>
      ))}
    </>
  );
}

const bar: React.CSSProperties = { display: "flex", alignItems: "center", gap: 12, padding: "4px 12px", background: "#3a2a0a", borderBottom: "1px solid #6a4a10", color: "#ffd27a", fontSize: 12 };
const button: React.CSSProperties = { background: "transparent", color: "#ffd27a", border: "1px solid #6a4a10", borderRadius: 4, padding: "1px 10px", cursor: "pointer", fontSize: 12 };
