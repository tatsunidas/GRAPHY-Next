/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// W/L プリセット編集ダイアログ（GRAPHY WwWlPresets 相当）。
// 一覧（モダリティで絞れる）＋[新規][編集][削除][既定に戻す][閉じる]。各操作で backend 設定へ即永続化し、
// 変更通知で全ウィンドウのメニュー/ツールバー/キーへ反映する。
import { useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { COLLAPSED_MIN_WIDTH } from "../viewer/voiFunction";
import {
  DEFAULT_PRESETS,
  WL_FKEYS,
  fkeyHolder,
  isSetPreset,
  parseFKey,
  presetLabel,
  releaseFKey,
  wlPresetsForModality,
  type WlFKey,
  type WlPreset,
} from "./wlPresets";
import { loadWlPresets, resetWlPresets, saveWlPresets } from "./wlPresetStore";

import { backdropClose } from "../ui/backdropClose";

/** モダリティの選択肢（保存済みの値がここに無ければ足して出す）。 */
const MODALITIES = ["CT", "MR", "PT", "NM", "CR", "DX", "MG", "XA", "RF", "US"];
/** 一覧の絞り込みで「全部を表示」。 */
const SHOW_ALL = "*";

interface FormState {
  mode: "new" | "edit";
  key: string; // edit 対象（new は ""）
  name: string;
  /** 編集前の表示名（変えていなければ、組み込みの i18n ラベルを残す）。 */
  initialName: string;
  wl: string;
  ww: string;
  modality: string;
  fkey: WlFKey | "";
}

let keySeq = 0;
function newKey(): string {
  keySeq += 1;
  return `custom-${Date.now()}-${keySeq}`;
}

export function WlPresetDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const [rows, setRows] = useState<WlPreset[]>([]);
  const [selected, setSelected] = useState<string>("");
  const [filter, setFilter] = useState<string>(SHOW_ALL);
  const [form, setForm] = useState<FormState | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm(null);
    setSelected("");
    setFilter(SHOW_ALL);
    loadWlPresets()
      .then(setRows)
      .catch(() => setRows(DEFAULT_PRESETS));
  }, [open]);

  if (!open) return null;

  const persist = (next: WlPreset[]) => {
    setRows(next);
    void saveWlPresets(next);
  };

  const shown = filter === SHOW_ALL ? rows : wlPresetsForModality(rows, filter);
  const modalities = [...MODALITIES, ...rows.map((r) => r.modality).filter((m) => m && !MODALITIES.includes(m))].filter(
    (m, i, a) => a.indexOf(m) === i,
  );
  const modalityName = (m: string) => m || t("wlPreset.modality.all");
  const current = rows.find((r) => r.key === selected);

  /** 同じモダリティの別のプリセットがキーを持っていれば、移すか尋ねる。移さないなら null。 */
  const takeFKey = (list: WlPreset[], fkey: WlFKey | "", modality: string, selfKey: string): WlPreset[] | null => {
    const holder = fkeyHolder(list, fkey, modality, selfKey);
    if (!holder) return list;
    if (!window.confirm(t("wlPreset.moveKey", { key: fkey, name: presetLabel(holder, t), modality: modalityName(modality) }))) return null;
    return releaseFKey(list, fkey, modality, selfKey);
  };

  const openForm = (r: WlPreset) => {
    setSelected(r.key);
    const name = presetLabel(r, t);
    setForm({
      mode: "edit",
      key: r.key,
      name,
      initialName: name,
      wl: r.center === undefined ? "" : String(r.center),
      ww: r.width === undefined ? "" : String(r.width),
      modality: r.modality,
      fkey: r.fkey,
    });
  };

  const onNew = () =>
    setForm({ mode: "new", key: "", name: "", initialName: "", wl: "", ww: "", modality: filter === SHOW_ALL ? "" : filter, fkey: "" });
  const onDelete = () => {
    if (!current) return;
    if (!window.confirm(t("wlPreset.confirmDelete"))) return;
    setSelected("");
    persist(rows.filter((r) => r.key !== current.key));
  };
  const onReset = () => {
    if (!window.confirm(t("wlPreset.confirmReset"))) return;
    void resetWlPresets();
    setRows(DEFAULT_PRESETS);
    setSelected("");
    setForm(null);
  };

  const onRowModality = (r: WlPreset, modality: string) => {
    const list = takeFKey(rows, r.fkey, modality, r.key);
    if (!list) return;
    persist(list.map((x) => (x.key === r.key ? { ...x, modality } : x)));
    if (form?.key === r.key) setForm({ ...form, modality });
  };

  const onFormSave = () => {
    if (!form) return;
    const name = form.name.trim();
    if (!name) {
      window.alert(t("wlPreset.nameRequired"));
      return;
    }
    const unset = form.wl.trim() === "" && form.ww.trim() === "";
    const center = Number(form.wl);
    const width = Number(form.ww);
    if (!unset && (form.wl.trim() === "" || !Number.isFinite(center) || !Number.isFinite(width) || width < COLLAPSED_MIN_WIDTH)) {
      window.alert(t("wlPreset.invalidNum"));
      return;
    }
    const key = form.mode === "new" ? newKey() : form.key;
    const list = takeFKey(rows, form.fkey, form.modality, key);
    if (!list) return;
    const before = list.find((r) => r.key === key);
    // 名前を変えていなければ、組み込みのラベル（表示言語に追従する）を残す。
    const label = before?.labelKey && name === form.initialName && !before.name ? { labelKey: before.labelKey } : { name };
    const next: WlPreset = { key, ...label, ...(unset ? {} : { center, width }), modality: form.modality, fkey: form.fkey };
    persist(form.mode === "new" ? [...list, next] : list.map((r) => (r.key === key ? next : r)));
    setSelected(key);
    setForm(null);
  };

  const modalityOptions = (
    <>
      <option value="">{t("wlPreset.modality.all")}</option>
      {modalities.map((m) => (
        <option key={m} value={m}>{m}</option>
      ))}
    </>
  );

  return (
    <div style={backdrop} {...backdropClose(onClose)} data-testid="wl-preset-dialog">
      <div style={card} onClick={(e) => e.stopPropagation()}>
        <div style={titleBar}>{t("wlPreset.title")}</div>

        <label style={fieldRow}>
          <span style={fieldLabel}>{t("wlPreset.filter")}</span>
          <select
            style={input}
            data-testid="wl-preset-filter"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setSelected("");
              setForm(null);
            }}
          >
            <option value={SHOW_ALL}>{t("wlPreset.filter.all")}</option>
            {modalities.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </label>

        <div style={listBox}>
          {shown.length === 0 && <div style={emptyRow}>{t("wlPreset.empty")}</div>}
          {shown.map((r) => (
            <div key={r.key} style={{ ...listRow, ...(r.key === selected ? listItemSel : null) }} data-testid={`wl-preset-row-${r.key}`}>
              <button style={listItem} onClick={() => setSelected(r.key)} onDoubleClick={() => openForm(r)}>
                <span style={keySlot}>{r.fkey && <kbd style={kbd}>{r.fkey}</kbd>}</span>
                <span style={{ flex: 1 }}>{presetLabel(r, t)}</span>
                {isSetPreset(r) ? (
                  <span style={valSpan}>WL {fmt(r.center)} / WW {fmt(r.width)}</span>
                ) : (
                  <span style={{ ...valSpan, color: "#8a5a00", fontWeight: 700 }}>{t("wlPreset.unset")}</span>
                )}
              </button>
              <select
                style={rowSelect}
                aria-label={t("wlPreset.modality")}
                title={t("wlPreset.modality")}
                data-testid={`wl-preset-modality-${r.key}`}
                value={r.modality}
                onChange={(e) => onRowModality(r, e.target.value)}
              >
                {modalityOptions}
              </select>
            </div>
          ))}
        </div>

        {form && (
          <div style={formBox}>
            <div style={formTitle}>{form.mode === "new" ? t("wlPreset.newTitle") : t("wlPreset.editTitle")}</div>
            <label style={fieldRow}>
              <span style={fieldLabel}>{t("wlPreset.name")}</span>
              <input style={input} data-testid="wl-preset-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus />
            </label>
            <label style={fieldRow}>
              <span style={fieldLabel}>{t("wlPreset.modality")}</span>
              <select style={input} data-testid="wl-preset-form-modality" value={form.modality} onChange={(e) => setForm({ ...form, modality: e.target.value })}>
                {modalityOptions}
              </select>
            </label>
            <label style={fieldRow}>
              <span style={fieldLabel}>{t("wlPreset.wl")}</span>
              <input style={input} data-testid="wl-preset-wl" value={form.wl} inputMode="decimal" onChange={(e) => setForm({ ...form, wl: e.target.value })} />
            </label>
            <label style={fieldRow}>
              <span style={fieldLabel}>{t("wlPreset.ww")}</span>
              <input style={input} data-testid="wl-preset-ww" value={form.ww} inputMode="decimal" onChange={(e) => setForm({ ...form, ww: e.target.value })} />
            </label>
            <label style={fieldRow}>
              <span style={fieldLabel}>{t("wlPreset.key")}</span>
              <select style={input} data-testid="wl-preset-fkey" value={form.fkey} onChange={(e) => setForm({ ...form, fkey: parseFKey(e.target.value) })}>
                <option value="">{t("wlPreset.key.none")}</option>
                {WL_FKEYS.map((k) => (
                  <option key={k} value={k}>{k}</option>
                ))}
              </select>
            </label>
            {form.modality === "PT" && <div style={hint}>{t("wlPreset.ptHint")}</div>}
            <div style={formBtns}>
              <button style={primaryBtn} data-testid="wl-preset-save" onClick={onFormSave}>{t("common.save")}</button>
              <button style={btn} onClick={() => setForm(null)}>{t("common.cancel")}</button>
            </div>
          </div>
        )}

        <div style={btnRow}>
          <button style={btn} data-testid="wl-preset-new" onClick={onNew}>{t("wlPreset.new")}</button>
          <button style={btn} data-testid="wl-preset-edit" disabled={!current} onClick={() => current && openForm(current)}>{t("wlPreset.edit")}</button>
          <button style={btn} data-testid="wl-preset-delete" disabled={!current} onClick={onDelete}>{t("wlPreset.delete")}</button>
          <button style={btn} data-testid="wl-preset-reset" onClick={onReset}>{t("wlPreset.reset")}</button>
          <button style={{ ...primaryBtn, marginLeft: "auto" }} data-testid="wl-preset-close" onClick={onClose}>{t("common.close")}</button>
        </div>
      </div>
    </div>
  );
}

function fmt(n: number): string {
  return String(Number(n.toPrecision(6)));
}

const backdrop: React.CSSProperties = {
  position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)",
  display: "flex", alignItems: "center", justifyContent: "center", zIndex: 3000,
};
const card: React.CSSProperties = {
  width: 500, maxWidth: "92vw", maxHeight: "92vh", overflowY: "auto", background: "#fff", borderRadius: 10,
  boxShadow: "0 10px 40px rgba(0,0,0,0.3)", padding: 16, fontSize: 13, color: "#222",
};
const titleBar: React.CSSProperties = { fontSize: 15, fontWeight: 600, marginBottom: 12 };
const listBox: React.CSSProperties = {
  border: "1px solid #dfe3e8", borderRadius: 8, maxHeight: 260, overflowY: "auto", padding: 4,
};
const emptyRow: React.CSSProperties = { padding: "12px 8px", color: "#8a97a4", textAlign: "center" };
const listRow: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, borderRadius: 6, paddingRight: 6 };
const listItem: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 10, flex: 1, minWidth: 0,
  textAlign: "left", border: "none", background: "transparent",
  padding: "7px 8px", borderRadius: 6, cursor: "pointer", fontSize: 13,
};
const listItemSel: React.CSSProperties = { background: "#e6effa" };
const keySlot: React.CSSProperties = { width: 34, flex: "none" };
const kbd: React.CSSProperties = {
  display: "inline-block", minWidth: 24, padding: "1px 5px", border: "1px solid #cdd5de", borderRadius: 5,
  background: "#f6f8fa", fontFamily: "ui-monospace, monospace", fontSize: 12, textAlign: "center",
};
const valSpan: React.CSSProperties = { color: "#6b7785", fontSize: 12, whiteSpace: "nowrap" };
const rowSelect: React.CSSProperties = { border: "1px solid #cdd5de", borderRadius: 4, fontSize: 12, padding: "2px 4px", width: 74 };
const formBox: React.CSSProperties = {
  marginTop: 12, padding: 12, border: "1px solid #dfe3e8", borderRadius: 8, background: "#f8fafc",
};
const formTitle: React.CSSProperties = { fontWeight: 600, marginBottom: 8 };
const fieldRow: React.CSSProperties = { display: "flex", alignItems: "center", gap: 10, marginBottom: 8 };
const fieldLabel: React.CSSProperties = { width: 170, color: "#33404d" };
const input: React.CSSProperties = {
  flex: 1, padding: "5px 8px", border: "1px solid #cdd5de", borderRadius: 6, fontSize: 13,
};
const hint: React.CSSProperties = { fontSize: 12, color: "#5a6672", marginBottom: 8 };
const formBtns: React.CSSProperties = { display: "flex", gap: 8, marginTop: 4 };
const btnRow: React.CSSProperties = { display: "flex", gap: 8, marginTop: 14, alignItems: "center" };
const btn: React.CSSProperties = {
  padding: "6px 14px", border: "1px solid #cdd5de", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 13,
};
const primaryBtn: React.CSSProperties = {
  padding: "6px 16px", border: "1px solid #0b5cad", borderRadius: 6, background: "#0b5cad", color: "#fff", cursor: "pointer", fontSize: 13,
};
