/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 現在の配置をハンギングプロトコルとして保存する。
 *
 * <p>保存の直前に設定を読み直す（別の窓や、web では別の利用者が同じ保存先を変えうる）。同じ名前があれば上書きする。
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Series, Study } from "../api";
import { useI18n } from "../i18n/i18n";
import type { SettingsMap } from "../settings/settingsApi";
import { viewerOverlayProps } from "../viewer/viewerOverlay";
import { MAX_GRID, normalizeText, studyMeetsMatch, type HangingGrid, type HangingProtocol } from "./hangingProtocol";
import { extractProtocols, toStoreUpdate } from "./hangingProtocolStore";
import {
  buildProtocol,
  newProtocolId,
  pickDraftSeries,
  previewSlots,
  suggestSlots,
  type DraftBy,
  type DraftForm,
  type DraftSlot,
  type DraftTile,
} from "./hangingDraft";

const sameName = (items: readonly HangingProtocol[], name: string): HangingProtocol | undefined => {
  const n = normalizeText(name);
  return n === "" ? undefined : items.find((p) => normalizeText(p.name) === n);
};

const seriesText = (s: Series): string => `#${s.seriesNumber ?? "?"} ${s.modality ?? ""} ${s.seriesDescription ?? ""}`.trim();

export function HangingProtocolSaveDialog({
  study,
  tiles,
  grid,
  loadSeries,
  load,
  save,
  onSaved,
  onClose,
}: {
  study: Study;
  /** 画面に並んでいる順。 */
  tiles: readonly DraftTile<Series>[];
  grid: HangingGrid;
  loadSeries: (studyUid: string) => Promise<Series[]>;
  load: () => Promise<SettingsMap>;
  save: (updates: SettingsMap) => Promise<SettingsMap>;
  onSaved: (name: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  // 開いた時点の並びで固定する（裏でタイルが変わっても、書きかけを作り直さない）。
  const [picked] = useState(() => pickDraftSeries(tiles, study.studyInstanceUid));
  const [all, setAll] = useState<Series[] | null>(null);
  const [existing, setExisting] = useState<HangingProtocol[]>([]);
  const [form, setForm] = useState<DraftForm>(() => ({
    name: "",
    modality: [...new Set(picked.series.map((s) => s.modality).filter(Boolean))].join(","),
    studyText: null,
    slots: [],
    grid: { ...grid },
    gridPortrait: null,
  }));
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const fail = (e: unknown) => setErrors([t("viewer2d.hanging.manage.failed", { detail: e instanceof Error ? e.message : String(e) })]);

  useEffect(() => {
    let alive = true;
    void Promise.all([loadSeries(study.studyInstanceUid), load()]).then(([list, settings]) => {
      if (!alive) return;
      setAll(list);
      setExisting(extractProtocols(settings).items);
      setForm((f) => ({ ...f, slots: suggestSlots(picked.series, list) }));
    }).catch((e) => { if (alive) fail(e); });
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const preview = all ? previewSlots(form.slots, all) : [];
  const overwrite = sameName(existing, form.name);
  const matchOk = (() => {
    const built = buildProtocol("preview", { ...form, name: form.name.trim() || "preview" });
    return !built.ok || studyMeetsMatch(built.protocol, study);
  })();

  const setSlot = (i: number, patch: Partial<DraftSlot>) =>
    setForm((f) => ({ ...f, slots: f.slots.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));

  const submit = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setErrors([]);
    try {
      if (!form.name.trim()) { setErrors([t("viewer2d.hanging.save.needName")]); return; }
      const items = extractProtocols(await load()).items;
      setExisting(items);
      const old = sameName(items, form.name);
      const built = buildProtocol(old?.id ?? newProtocolId(Date.now()), form, old?.extra);
      if (!built.ok) { setErrors(built.errors); return; }
      const update = toStoreUpdate(built.protocol);
      if (!update.ok) { setErrors([update.error]); return; }
      await save({ [update.key]: update.value });
      onSaved(built.protocol.name);
    } catch (e) {
      fail(e);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const gridInput = (value: HangingGrid, set: (g: HangingGrid) => void, testId: string) => (
    <>
      {(["rows", "cols"] as const).map((k) => (
        <label key={k} style={inline}>
          {t(k === "rows" ? "viewer2d.hanging.save.rows" : "viewer2d.hanging.save.cols")}
          <input
            type="number" min={0} max={MAX_GRID} value={value[k]} style={numInput} data-testid={`${testId}-${k}`}
            onChange={(e) => set({ ...value, [k]: Math.max(0, Math.min(MAX_GRID, Math.floor(Number(e.target.value) || 0))) })}
          />
        </label>
      ))}
    </>
  );

  const { skipped } = picked;
  const skippedText = (["otherStudy", "virtual", "duplicate"] as const)
    .filter((k) => skipped[k] > 0)
    .map((k) => t(`viewer2d.hanging.save.skipped.${k}`, { n: skipped[k] }));

  return createPortal(
    <div style={backdrop}>
      <div style={panel} data-testid="hanging-save-dialog" {...viewerOverlayProps}>
        <div style={title}>{t("viewer2d.hanging.save.title")}</div>
        <div style={body}>
          {errors.length > 0 && <ul style={errorList} data-testid="hanging-save-errors">{errors.map((m) => <li key={m}>{m}</li>)}</ul>}
          {skippedText.length > 0 && <p style={warn} data-testid="hanging-save-skipped">{skippedText.join(" / ")}</p>}
          {picked.series.length === 0 && <p style={warn}>{t("viewer2d.hanging.save.nothing")}</p>}
          <div style={line}>
            <label style={inline}>
              {t("viewer2d.hanging.save.name")}
              <input
                type="text" value={form.name} maxLength={100} autoFocus style={{ width: 260 }} data-testid="hanging-save-name"
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              />
            </label>
            {overwrite && <span style={warn} data-testid="hanging-save-overwrite-note">{t("viewer2d.hanging.save.overwriteNote")}</span>}
          </div>
          <div style={line}>
            <label style={inline}>
              {t("viewer2d.hanging.save.modality")}
              <input
                type="text" value={form.modality} style={{ width: 90 }} data-testid="hanging-save-modality"
                onChange={(e) => setForm((f) => ({ ...f, modality: e.target.value }))}
              />
            </label>
            <label style={inline}>
              <input
                type="checkbox" checked={form.studyText !== null} data-testid="hanging-save-study-on"
                onChange={(e) => setForm((f) => ({ ...f, studyText: e.target.checked ? (study.studyDescription ?? "") : null }))}
              />
              {t("viewer2d.hanging.save.studyDescription")}
              <input
                type="text" value={form.studyText ?? ""} disabled={form.studyText === null} style={{ width: 200 }} data-testid="hanging-save-study"
                onChange={(e) => setForm((f) => ({ ...f, studyText: e.target.value }))}
              />
            </label>
          </div>
          {!matchOk && <p style={warn} data-testid="hanging-save-nomatch">{t("viewer2d.hanging.save.noMatch")}</p>}
          <table style={table}>
            <thead>
              <tr>
                {["#", t("viewer2d.hanging.save.col.series"), t("viewer2d.hanging.save.col.by"), t("viewer2d.hanging.save.col.value"), t("viewer2d.hanging.save.col.result")].map((h) => (
                  <th key={h} style={th}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {form.slots.map((slot, i) => {
                const want = picked.series[i];
                const got = preview[i];
                const same = got?.seriesInstanceUid === want.seriesInstanceUid;
                return (
                  <tr key={want.seriesInstanceUid} data-testid="hanging-save-row" data-series-uid={want.seriesInstanceUid} data-same={same}>
                    <td style={td}>{i + 1}</td>
                    <td style={td}>{seriesText(want)}</td>
                    <td style={td}>
                      <select value={slot.by} data-testid="hanging-save-by" onChange={(e) => setSlot(i, { by: e.target.value as DraftBy })}>
                        <option value="description">{t("viewer2d.hanging.save.by.description")}</option>
                        <option value="number">{t("viewer2d.hanging.save.by.number")}</option>
                        <option value="modality">{t("viewer2d.hanging.save.by.modality")}</option>
                      </select>
                    </td>
                    <td style={td}>
                      {slot.by === "modality" ? <span>{slot.modality}</span> : (
                        <input
                          type="text" style={{ width: slot.by === "number" ? 60 : 160 }} data-testid="hanging-save-value"
                          value={slot.by === "number" ? slot.number : slot.description}
                          onChange={(e) => setSlot(i, slot.by === "number" ? { number: e.target.value } : { description: e.target.value })}
                        />
                      )}
                    </td>
                    <td style={same ? tdOk : tdWarn}>
                      {same ? "✓" : `⚠ ${got ? seriesText(got) : t("viewer2d.hanging.save.none")}`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div style={line}>
            <span style={inline}>{t("viewer2d.hanging.save.grid")}</span>
            {gridInput(form.grid, (g) => setForm((f) => ({ ...f, grid: g })), "hanging-save-grid")}
          </div>
          <div style={line}>
            <label style={inline}>
              <input
                type="checkbox" checked={form.gridPortrait !== null} data-testid="hanging-save-portrait-on"
                onChange={(e) => setForm((f) => ({ ...f, gridPortrait: e.target.checked ? { rows: f.grid.cols, cols: f.grid.rows } : null }))}
              />
              {t("viewer2d.hanging.save.portrait")}
            </label>
            {form.gridPortrait && gridInput(form.gridPortrait, (g) => setForm((f) => ({ ...f, gridPortrait: g })), "hanging-save-portrait")}
          </div>
          <p style={hint}>{t("viewer2d.hanging.save.help")}</p>
        </div>
        <div style={buttons}>
          <button style={btn} data-testid="hanging-save-cancel" onClick={onClose}>{t("common.cancel")}</button>
          <button
            style={{ ...btn, ...primary }} data-testid="hanging-save-commit"
            disabled={busy || !all || form.slots.length === 0}
            onClick={() => void submit()}
          >
            {t(overwrite ? "viewer2d.hanging.save.overwrite" : "viewer2d.hanging.manage.save")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const backdrop: React.CSSProperties = {
  position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)",
  display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10000,
};
const panel: React.CSSProperties = {
  width: 760, maxWidth: "94vw", maxHeight: "90vh", display: "flex", flexDirection: "column",
  background: "#fff", borderRadius: 6, boxShadow: "0 8px 32px rgba(0,0,0,0.35)", overflow: "hidden",
  fontFamily: "system-ui, sans-serif",
};
const title: React.CSSProperties = { padding: "10px 16px", background: "#0b5cad", color: "#fff", fontSize: 13, fontWeight: 600 };
const body: React.CSSProperties = { padding: "14px 16px", fontSize: 12, color: "#22303d", overflow: "auto" };
const line: React.CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, marginBottom: 8 };
const inline: React.CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6 };
const numInput: React.CSSProperties = { width: 52 };
const hint: React.CSSProperties = { margin: "4px 0 0", color: "#5a6b7d" };
const warn: React.CSSProperties = { color: "#8a4b00", margin: "0 0 8px" };
const errorList: React.CSSProperties = { color: "#a4262c", margin: "0 0 8px", paddingLeft: 18 };
const table: React.CSSProperties = { width: "100%", borderCollapse: "collapse", marginBottom: 10 };
const th: React.CSSProperties = { textAlign: "left", padding: "3px 8px 3px 0", color: "#5a6b7d", fontWeight: 600 };
const td: React.CSSProperties = { padding: "4px 8px 4px 0", borderTop: "1px solid #e5ebf1", wordBreak: "break-all" };
const tdOk: React.CSSProperties = { ...td, color: "#1b6b2f" };
const tdWarn: React.CSSProperties = { ...td, color: "#8a4b00" };
const buttons: React.CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 8, padding: "10px 16px", borderTop: "1px solid #dfe6ee" };
const btn: React.CSSProperties = {
  padding: "5px 12px", fontSize: 12, border: "1px solid #b9c6d4", borderRadius: 4, background: "#fff", cursor: "pointer",
};
const primary: React.CSSProperties = { background: "#0b5cad", border: "1px solid #0b5cad", color: "#fff" };
