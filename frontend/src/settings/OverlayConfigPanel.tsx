/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useState } from "react";
import { fetchTagInfo, type TagDictEntry } from "../api";
import {
  loadOverlayConfigSet,
  saveOverlayConfigSet,
  resetOverlayConfigSet,
  defaultOverlayConfigSet,
  normalizeModality,
  MAX_FIELDS_PER_CORNER,
  MAX_LABEL_CHARS,
  MAX_VALUE_CHARS,
  type OverlayConfig,
  type OverlayConfigSet,
  type OverlayCorner,
  OVERLAY_FONT_SIZE,
  normalizeOverlayFontSize,
} from "../viewer/overlayConfig";
import { useI18n } from "../i18n/i18n";
import { OverlayTagPicker } from "./OverlayTagPicker";

const CORNERS: { id: OverlayCorner; labelKey: string }[] = [
  { id: "topLeft", labelKey: "overlay.corner.tl" },
  { id: "topRight", labelKey: "overlay.corner.tr" },
  { id: "bottomLeft", labelKey: "overlay.corner.bl" },
  { id: "bottomRight", labelKey: "overlay.corner.br" },
];
const ALL: OverlayCorner[] = ["topLeft", "topRight", "bottomLeft", "bottomRight"];
/** 選択肢に出すモダリティ。ここに無いものは「その他」で入力する。 */
const MODALITIES = ["CT", "MR", "CR", "DX", "US", "XA", "NM", "PT", "MG"];
const COMMON = "";
const OTHER = "__other__";

/** "0010,0010" → "00100010"、"age" → "AGE"。最大8桁hex。 */
function normalizeTag(input: string): string {
  const up = input.trim().toUpperCase();
  if (up === "AGE") return "AGE";
  return up.replace(/[^0-9A-F]/g, "").slice(0, 8);
}

function cleaned(config: OverlayConfig): OverlayConfig {
  const out = { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] } as OverlayConfig;
  for (const c of ALL) {
    out[c] = config[c].filter((f) => f.tag.trim());
  }
  return out;
}

/**
 * 環境設定の「画像オーバーレイ」カスタムパネル。4 隅×最大5項目をタグ番号で設定し、
 * 項目ごとに見出しを付けられる。モダリティごとに専用の設定を持てる（専用は 4 隅を丸ごと置き換える）。
 */
export function OverlayConfigPanel() {
  const { t } = useI18n();
  const [set, setSet] = useState<OverlayConfigSet>(() => loadOverlayConfigSet());
  /** 編集の対象: "" = 共通、それ以外はモダリティ。 */
  const [target, setTarget] = useState<string>(COMMON);
  const [otherMode, setOtherMode] = useState(false);
  /** タグ検索を開いている行。 */
  const [pickerAt, setPickerAt] = useState<{ corner: OverlayCorner; idx: number } | null>(null);

  const modality = normalizeModality(target);
  const dedicated = modality != null && set.enabled[modality] === true && !!set.byModality[modality];
  /** いま画面に出している設定（専用が無効なモダリティでは共通を読み取り専用で見せる）。 */
  const shown: OverlayConfig = dedicated && modality ? set.byModality[modality] : set.default;
  const readOnly = modality != null && !dedicated;

  const persist = (next: OverlayConfigSet) => {
    setSet(next);
    const byModality: Record<string, OverlayConfig> = {};
    for (const [k, v] of Object.entries(next.byModality)) byModality[k] = cleaned(v);
    saveOverlayConfigSet({ default: cleaned(next.default), byModality, enabled: next.enabled, fontSize: next.fontSize });
  };

  /** 編集中の設定を差し替える（共通か、専用か）。 */
  const replaceShown = (config: OverlayConfig, base: OverlayConfigSet = set): OverlayConfigSet =>
    dedicated && modality
      ? { ...base, byModality: { ...base.byModality, [modality]: config } }
      : { ...base, default: config };

  const updateField = (corner: OverlayCorner, idx: number, patch: { tag?: string; label?: string }) => {
    if (readOnly) return;
    const arr = [...shown[corner]];
    while (arr.length <= idx) arr.push({ tag: "" });
    const prev = arr[idx];
    const nextTag = patch.tag !== undefined ? normalizeTag(patch.tag) : prev.tag;
    const tagChanged = nextTag !== prev.tag;
    arr[idx] = {
      tag: nextTag,
      keyword: tagChanged ? (nextTag === "AGE" ? "Age" : "") : prev.keyword,
      vr: tagChanged ? "" : prev.vr,
      label: patch.label !== undefined ? patch.label.slice(0, MAX_LABEL_CHARS) : prev.label,
    };
    persist(replaceShown({ ...shown, [corner]: arr }));

    if (tagChanged && nextTag.length === 8) {
      const where = dedicated && modality ? modality : null;
      fetchTagInfo(nextTag)
        .then((info) => {
          setSet((cur) => {
            const base = where ? cur.byModality[where] : cur.default;
            if (!base) return cur;
            const a = [...base[corner]];
            if (a[idx]?.tag !== nextTag) return cur;
            a[idx] = { ...a[idx], keyword: info.keyword, vr: info.vr };
            const cfg = { ...base, [corner]: a };
            const next = where ? { ...cur, byModality: { ...cur.byModality, [where]: cfg } } : { ...cur, default: cfg };
            const byModality: Record<string, OverlayConfig> = {};
            for (const [k, v] of Object.entries(next.byModality)) byModality[k] = cleaned(v);
            saveOverlayConfigSet({ default: cleaned(next.default), byModality, enabled: next.enabled, fontSize: next.fontSize });
            return next;
          });
        })
        .catch(() => {
          /* 名前解決失敗は無視（タグ番号だけで表示は可能） */
        });
    }
  };

  /** 検索で選んだ辞書の項目を、その行に入れる（名前・VR も辞書のものをそのまま入れる）。 */
  const pickFromDict = (e: TagDictEntry) => {
    const at = pickerAt;
    setPickerAt(null);
    if (!at || readOnly) return;
    const arr = [...shown[at.corner]];
    while (arr.length <= at.idx) arr.push({ tag: "" });
    arr[at.idx] = { ...arr[at.idx], tag: e.tag, keyword: e.keyword, vr: e.vr };
    persist(replaceShown({ ...shown, [at.corner]: arr }));
  };

  const toggleDedicated = (on: boolean) => {
    if (!modality) return;
    // 初めてオンにするときは、共通の内容を複写して編集を始める。オフにしても専用の内容は残す。
    const byModality = set.byModality[modality]
      ? set.byModality
      : { ...set.byModality, [modality]: JSON.parse(JSON.stringify(set.default)) as OverlayConfig };
    persist({ ...set, byModality, enabled: { ...set.enabled, [modality]: on } });
  };

  const onTargetSelect = (v: string) => {
    if (v === OTHER) {
      setOtherMode(true);
      setTarget("");
      return;
    }
    setOtherMode(false);
    setTarget(v);
  };

  const reset = () => {
    resetOverlayConfigSet();
    setSet(defaultOverlayConfigSet());
    setTarget(COMMON);
    setOtherMode(false);
  };

  const customized = Object.keys(set.enabled).filter((m) => set.enabled[m] && set.byModality[m]);
  const selectValue = otherMode ? OTHER : MODALITIES.includes(target) || target === COMMON ? target : OTHER;

  return (
    <div>
      <p style={{ fontSize: 13, color: "#6b7785", marginTop: 0 }}>
        {t("overlay.help", { max: MAX_VALUE_CHARS, label: String(MAX_LABEL_CHARS) })}
      </p>
      <div style={targetRow}>
        <label style={targetLabel} title={t("overlay.fontSize.help")}>
          {t("overlay.fontSize")}{" "}
          <input
            type="number"
            min={OVERLAY_FONT_SIZE.min}
            max={OVERLAY_FONT_SIZE.max}
            value={set.fontSize ?? ""}
            placeholder={String(OVERLAY_FONT_SIZE.default)}
            onChange={(e) => persist({ ...set, fontSize: normalizeOverlayFontSize(e.target.value) })}
            data-testid="overlay-font-size"
            style={{ ...tagInput, width: 64 }}
          />{" "}
          px
        </label>
      </div>
      <div style={targetRow}>
        <label style={targetLabel}>
          {t("overlay.target")}{" "}
          <select
            value={selectValue}
            onChange={(e) => onTargetSelect(e.target.value)}
            data-testid="overlay-target"
            style={targetSelect}
          >
            <option value={COMMON}>{t("overlay.target.common")}</option>
            {MODALITIES.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
            <option value={OTHER}>{t("overlay.target.other")}</option>
          </select>
        </label>
        {selectValue === OTHER && (
          <input
            value={target}
            onChange={(e) => setTarget(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "").slice(0, 16))}
            placeholder="OT"
            spellCheck={false}
            data-testid="overlay-target-custom"
            style={{ ...tagInput, width: 70 }}
          />
        )}
        {modality && (
          <label style={targetLabel}>
            <input
              type="checkbox"
              checked={dedicated}
              onChange={(e) => toggleDedicated(e.target.checked)}
              data-testid="overlay-modality-enable"
            />{" "}
            {t("overlay.modalityEnable", { modality })}
          </label>
        )}
      </div>
      {customized.length > 0 && (
        <div style={{ fontSize: 12, color: "#5a6672", marginBottom: 8 }} data-testid="overlay-customized">
          {t("overlay.customized", { list: customized.sort().join(", ") })}
        </div>
      )}
      <div style={grid}>
        {CORNERS.map(({ id, labelKey }) => (
          <div key={id} style={{ ...cornerBox, opacity: readOnly ? 0.6 : 1 }} data-testid={`overlay-corner-${id}`}>
            <div style={cornerTitle}>{t(labelKey)}</div>
            {Array.from({ length: MAX_FIELDS_PER_CORNER }).map((_, i) => {
              const f = shown[id][i];
              return (
                <div key={i} style={fieldBlock}>
                  <div style={fieldRow}>
                    <input
                      value={f?.tag ?? ""}
                      onChange={(e) => updateField(id, i, { tag: e.target.value })}
                      placeholder="00100010"
                      spellCheck={false}
                      readOnly={readOnly}
                      data-testid={`overlay-tag-${id}-${i}`}
                      style={tagInput}
                    />
                    <input
                      value={f?.label ?? ""}
                      onChange={(e) => updateField(id, i, { label: e.target.value })}
                      placeholder={t("overlay.label")}
                      maxLength={MAX_LABEL_CHARS}
                      readOnly={readOnly}
                      data-testid={`overlay-label-${id}-${i}`}
                      style={labelInput}
                    />
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => setPickerAt({ corner: id, idx: i })}
                      title={t("overlay.tagPick")}
                      aria-label={t("overlay.tagPick")}
                      data-testid={`overlay-tag-pick-${id}-${i}`}
                      style={{ ...pickBtn, opacity: readOnly ? 0.5 : 1, cursor: readOnly ? "default" : "pointer" }}
                    >
                      🔍
                    </button>
                  </div>
                  {/* タグ名は折り返して全文を出す（幅に依存して見切れない）。 */}
                  {f?.keyword && (
                    <div style={keywordLine} data-testid={`overlay-keyword-${id}-${i}`}>
                      {f.keyword}
                      {f.vr && <span style={vrNote}> {f.vr}</span>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <button onClick={reset} style={resetBtn} data-testid="overlay-reset">
        {t("overlay.reset")}
      </button>
      {pickerAt && <OverlayTagPicker onPick={pickFromDict} onClose={() => setPickerAt(null)} />}
    </div>
  );
}

const grid: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
  gap: 14,
};
const cornerBox: React.CSSProperties = {
  border: "1px solid #e1e7ee",
  borderRadius: 6,
  padding: "8px 10px",
  background: "#fafbfc",
};
const cornerTitle: React.CSSProperties = { fontSize: 12, fontWeight: 600, color: "#33404d", marginBottom: 6 };
const fieldBlock: React.CSSProperties = { marginBottom: 6, minWidth: 0 };
const fieldRow: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, minWidth: 0 };
const pickBtn: React.CSSProperties = { flex: "none", border: "1px solid #cdd5de", borderRadius: 5, background: "#fff", padding: "2px 6px", fontSize: 12 };
const keywordLine: React.CSSProperties = { fontSize: 12, color: "#5a6672", margin: "2px 0 0 2px", overflowWrap: "anywhere", lineHeight: 1.3 };
const vrNote: React.CSSProperties = { fontFamily: "monospace", fontSize: 11, color: "#8a95a0" };
const tagInput: React.CSSProperties = {
  width: 82,
  flex: "none",
  minWidth: 0,
  padding: "4px 6px",
  border: "1px solid #cdd5de",
  borderRadius: 5,
  fontSize: 12,
  fontFamily: "monospace",
};
const labelInput: React.CSSProperties = { ...tagInput, width: 52, fontFamily: "inherit" };
const targetRow: React.CSSProperties = { display: "flex", alignItems: "center", gap: 14, marginBottom: 10, flexWrap: "wrap" };
const targetLabel: React.CSSProperties = { fontSize: 13, color: "#33404d" };
const targetSelect: React.CSSProperties = { padding: "3px 6px", fontSize: 13 };
const resetBtn: React.CSSProperties = {
  marginTop: 14,
  padding: "6px 14px",
  border: "1px solid #cdd5de",
  borderRadius: 6,
  background: "#fff",
  cursor: "pointer",
  fontSize: 13,
};
