/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 環境設定 ＞ 取り込み: ファイル取り込みの並列数。空は自動（論理コア数・上限 8）。
 * 保存すると、次に始まる取り込みから効く（再起動は要らない）。
 */
import { useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { fetchSettings, saveSettings } from "./settingsApi";

export const IMPORT_PARALLELISM_KEY = "import.parallelism";

/** 入力欄の文字列を保存する値へ。空・auto は自動、1〜16 の整数はそのまま、それ以外は null（保存しない）。 */
export function parseParallelismInput(v: string): string | null {
  const s = v.trim();
  if (s === "" || s.toLowerCase() === "auto") return "auto";
  return /^\d{1,2}$/.test(s) && Number(s) >= 1 && Number(s) <= 16 ? String(Number(s)) : null;
}

export function ImportParallelismField() {
  const { t } = useI18n();
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetchSettings()
      .then((m) => {
        if (!alive) return;
        const v = m[IMPORT_PARALLELISM_KEY];
        setValue(v && v !== "auto" ? v : "");
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const parsed = parseParallelismInput(value);
  const save = async () => {
    if (parsed === null) return;
    await saveSettings({ [IMPORT_PARALLELISM_KEY]: parsed });
    setSaved(t("importWatch.parallelism.saved"));
  };

  return (
    <div data-testid="import-parallelism" style={{ marginTop: 16, fontSize: 13 }}>
      <label style={{ display: "block", fontWeight: 600, marginBottom: 4 }}>{t("importWatch.parallelism.label")}</label>
      <input
        data-testid="import-parallelism-input"
        value={value}
        placeholder="auto"
        onChange={(e) => {
          setValue(e.target.value);
          setSaved(null);
        }}
        style={{ width: 80, padding: "4px 6px" }}
      />
      <button data-testid="import-parallelism-save" onClick={save} disabled={parsed === null} style={{ marginLeft: 8 }}>
        {t("common.save")}
      </button>
      <div style={{ color: parsed === null ? "#b00020" : "#666", marginTop: 4 }}>
        {parsed === null ? t("importWatch.parallelism.invalid") : (saved ?? t("importWatch.parallelism.help"))}
      </div>
    </div>
  );
}
