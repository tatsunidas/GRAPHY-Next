/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import type { NetProfile } from "../api";
import { useI18n } from "../i18n/i18n";
import { inputOf, NET_FIELDS, NET_LIMITS, netProblems, profileOf, type NetField, type NetInput } from "./netProfileView";

/**
 * 通信先ごとの通信条件（接続・応答のタイムアウト、接続の再試行、PDU 長）。空欄は既定のまま（従来どおり）。
 * 範囲外の入力は、保存する前にその場で知らせる（保存できない値は反映しない）。
 */
export function NetProfileEditor({
  value,
  input,
  onInput,
}: {
  value: NetProfile | undefined;
  /** 編集中の入力。未編集なら保存済みの値から作る。 */
  input: NetInput | undefined;
  onInput: (next: NetInput, valid: NetProfile | null | "invalid") => void;
}) {
  const { t } = useI18n();
  const cur = input ?? inputOf(value);
  const bad = netProblems(cur);
  const set = (f: NetField, v: string) => {
    const next = { ...cur, [f]: v };
    onInput(next, netProblems(next).length > 0 ? "invalid" : profileOf(next));
  };
  return (
    <div data-testid="net-editor" style={{ margin: "2px 0 8px 2px", padding: 8, background: "#f6f8fa", borderRadius: 4, fontSize: 12 }}>
      <div style={{ color: "#667", marginBottom: 6 }}>{t("settings.remoteAe.net.help")}</div>
      <div style={{ display: "grid", gridTemplateColumns: "auto 120px 1fr", gap: "4px 8px", alignItems: "center" }}>
        {NET_FIELDS.map((f) => (
          <div key={f} style={{ display: "contents" }}>
            <label htmlFor={`net-${f}`}>{t(`settings.remoteAe.net.${f}`)}</label>
            <input
              id={`net-${f}`}
              data-testid={`net-${f}`}
              inputMode="numeric"
              spellCheck={false}
              value={cur[f] ?? ""}
              placeholder={t("settings.remoteAe.net.default")}
              onChange={(e) => set(f, e.target.value)}
              style={{ padding: "3px 6px", border: `1px solid ${bad.includes(f) ? "#b00020" : "#c5ccd3"}`, borderRadius: 3 }}
            />
            <span style={{ color: bad.includes(f) ? "#b00020" : "#8a929a" }}>
              {t("settings.remoteAe.net.range", { min: NET_LIMITS[f].min, max: NET_LIMITS[f].max })}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
