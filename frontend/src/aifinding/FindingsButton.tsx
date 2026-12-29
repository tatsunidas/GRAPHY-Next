/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ツールバーの「所見 N」。開いている検査に AI の実行の記録があるときだけ、呼ぶ側が置く。 */
import { useI18n } from "../i18n/i18n";
import { toggleFindingsPanel, useFindingsUi } from "./findingsUiStore";

export function FindingsButton() {
  const { t } = useI18n();
  const ui = useFindingsUi();
  return (
    <button
      type="button" data-testid="findings-button" aria-pressed={ui.open} onClick={toggleFindingsPanel}
      title={t("findings.button.hint")}
      style={{
        flexShrink: 0, padding: "3px 10px", border: "1px solid #0b5cad", borderRadius: 6, cursor: "pointer",
        fontSize: 13, marginLeft: 6, background: ui.open ? "#0b5cad" : "#e8f1fb", color: ui.open ? "#fff" : "#0b5cad",
      }}
    >
      {t("findings.button", { n: ui.count })}
    </button>
  );
}
