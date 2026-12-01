/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import type { CSSProperties } from "react";
import { useI18n } from "../i18n/i18n";
import { MATCH_MODES, toMatchMode, type MatchMode } from "../patientMatch";

/** 入力欄の一致の方式の選択。部分一致以外を選んでいるときは色を変えて、気付けるようにする。 */
export function MatchModeSelect({
  value,
  onChange,
  label,
  testId,
}: {
  value: MatchMode;
  onChange: (v: MatchMode) => void;
  /** どの欄の方式か（読み上げ・ツールチップ用）。 */
  label: string;
  testId: string;
}) {
  const { t } = useI18n();
  const title = t("patientMatch.title", { field: label });
  return (
    <select
      data-testid={testId}
      aria-label={title}
      title={title}
      value={value}
      onChange={(e) => onChange(toMatchMode(e.target.value))}
      style={value === "contains" ? select : { ...select, ...changed }}
    >
      {MATCH_MODES.map((m) => (
        <option key={m} value={m}>
          {t(`patientMatch.${m}`)}
        </option>
      ))}
    </select>
  );
}

const select: CSSProperties = { fontSize: 11, padding: "1px 2px", border: "1px solid #cdd5de", borderRadius: 4, background: "#fff", color: "#5a6672" };
const changed: CSSProperties = { background: "#fff4d6", borderColor: "#d99a00", color: "#6b4c00", fontWeight: 600 };
