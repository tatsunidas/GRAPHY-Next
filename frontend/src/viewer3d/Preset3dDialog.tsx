/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D プリセットの保存と管理。保存するのは、いま画面に効いている色・不透明度（LUT）と陰影。
 */
import { useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import type { VtkVolumeView } from "../viewer/vtkVolumeView";
import { newPresetId } from "../viewer/cinematicPreset";
import { downloadBytes } from "../viewer/xaFrameExport";
import {
  PRESET3D_FILE_MAX_BYTES,
  PRESET3D_GROUP_MAX,
  PRESET3D_NAME_MAX,
  buildPresetFile,
  normalizeGroup3d,
  normalizeName3d,
  parsePresetFile,
  planImport,
  type Preset3d,
} from "./preset3d";
import { deletePreset3d, savePresets3d, usePresets3d } from "./preset3dStore";

export function Preset3dDialog({
  view,
  modality,
  mode,
  onClose,
  onSaved,
  onDeleted,
}: {
  view: VtkVolumeView;
  modality: string | null;
  mode: "save" | "manage";
  onClose: () => void;
  /** 新しく保存した・上書きしたもの（画面の選択を合わせる）。 */
  onSaved: (preset: Preset3d) => void;
  onDeleted: (id: string) => void;
}) {
  const { t } = useI18n();
  const store = usePresets3d();
  const [name, setName] = useState("");
  const [group, setGroup] = useState("");
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string; group: string } | null>(null);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const groups = [...new Set(store.items.map((p) => p.group).filter(Boolean))].sort();

  const persist = async (list: Preset3d[], done: string): Promise<boolean> => {
    try {
      await savePresets3d(list);
      store.reload();
      setNote(done);
      return true;
    } catch (e) {
      const m = e instanceof Error ? e.message : "";
      setNote(t(m.includes("limit") ? "viewer3d.preset3d.limit" : m.includes("large") ? "viewer3d.preset3d.tooLarge" : "viewer3d.preset3d.saveFailed"));
      return false;
    }
  };

  const check = (n: string, g: string): { name: string; group: string } | null => {
    const okName = normalizeName3d(n);
    const okGroup = normalizeGroup3d(g);
    if (okName === null || okGroup === null) {
      setNote(t("viewer3d.preset3d.nameInvalid", { max: PRESET3D_NAME_MAX, gmax: PRESET3D_GROUP_MAX }));
      return null;
    }
    return { name: okName, group: okGroup };
  };

  const saveNew = async () => {
    const v = check(name, group);
    if (!v) return;
    const lut = view.getUserLut();
    if (!lut) {
      setNote(t("viewer3d.preset3d.noLut"));
      return;
    }
    if (store.items.some((p) => p.name === v.name)) {
      setNote(t("viewer3d.preset3d.dup", { name: v.name }));
      return;
    }
    const preset: Preset3d = { id: newPresetId(), ...v, modality: modality ?? "", lut, cine: view.getCinematic() };
    if (await persist([preset], t("viewer3d.preset3d.saved", { name: v.name }))) {
      onSaved(preset);
      onClose();
    }
  };

  const commitEdit = async () => {
    const cur = store.items.find((p) => p.id === editing?.id);
    if (!editing || !cur) return;
    const v = check(editing.name, editing.group);
    if (!v) return;
    if (store.items.some((p) => p.id !== cur.id && p.name === v.name)) {
      setNote(t("viewer3d.preset3d.dup", { name: v.name }));
      return;
    }
    if (await persist([{ ...cur, ...v }], t("viewer3d.preset3d.saved", { name: v.name }))) setEditing(null);
  };

  const overwrite = async (p: Preset3d) => {
    const lut = view.getUserLut();
    if (!lut) {
      setNote(t("viewer3d.preset3d.noLut"));
      return;
    }
    const next: Preset3d = { ...p, modality: modality ?? "", lut, cine: view.getCinematic() };
    if (await persist([next], t("viewer3d.preset3d.saved", { name: p.name }))) onSaved(next);
  };

  const remove = async (id: string) => {
    if (confirmDel !== id) {
      setConfirmDel(id);
      return;
    }
    try {
      await deletePreset3d(id);
      store.reload();
      onDeleted(id);
      setNote("");
    } catch {
      setNote(t("viewer3d.preset3d.saveFailed"));
    }
    setConfirmDel(null);
  };

  const exportFile = (list: Preset3d[]) =>
    downloadBytes(new TextEncoder().encode(buildPresetFile(list)), list.length === 1 ? "3d-preset.json" : "3d-presets.json", "application/json");

  const importFile = async (file: File) => {
    if (file.size > PRESET3D_FILE_MAX_BYTES) {
      setNote(t("viewer3d.preset3d.file.too-large"));
      return;
    }
    const r = parsePresetFile(await file.text());
    if (!r.ok) {
      setNote(t(`viewer3d.preset3d.file.${r.reason}`));
      return;
    }
    const list = planImport(store.items, r.presets);
    if (!list) {
      setNote(t("viewer3d.preset3d.limit"));
      return;
    }
    await persist(list, t("viewer3d.preset3d.imported", { n: list.length }));
  };

  const groupInput = (value: string, onChange: (v: string) => void, testId: string) => (
    <input
      type="text"
      list="preset3d-groups"
      value={value}
      maxLength={PRESET3D_GROUP_MAX}
      placeholder={t("viewer3d.preset3d.group")}
      onChange={(e) => onChange(e.target.value)}
      style={{ ...field, width: 130 }}
      data-testid={testId}
    />
  );

  return (
    <div style={backdrop} onMouseDown={onClose}>
      <div style={panel} onMouseDown={(e) => e.stopPropagation()} data-testid="preset3d-dialog">
        <div style={head}>{t(mode === "save" ? "viewer3d.preset3d.saveTitle" : "viewer3d.preset3d.manageTitle")}</div>
        <datalist id="preset3d-groups">
          {groups.map((g) => (
            <option key={g} value={g} />
          ))}
        </datalist>

        {mode === "save" ? (
          <>
            <div style={row}>
              <input
                type="text"
                value={name}
                maxLength={PRESET3D_NAME_MAX}
                placeholder={t("viewer3d.preset3d.name")}
                onChange={(e) => setName(e.target.value)}
                style={{ ...field, flex: 1 }}
                autoFocus
                data-testid="preset3d-name"
              />
              {groupInput(group, setGroup, "preset3d-group")}
            </div>
            <div style={hint}>{t("viewer3d.preset3d.nameNote")}</div>
          </>
        ) : (
          <div style={list}>
            {store.items.length === 0 && <div style={hint}>{t("viewer3d.preset3d.empty")}</div>}
            {store.items.map((p) => (
              <div key={p.id} style={item} data-testid="preset3d-item">
                {editing?.id === p.id ? (
                  <div style={row}>
                    <input
                      type="text"
                      value={editing.name}
                      maxLength={PRESET3D_NAME_MAX}
                      onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                      style={{ ...field, flex: 1 }}
                      data-testid="preset3d-edit-name"
                    />
                    {groupInput(editing.group, (g) => setEditing({ ...editing, group: g }), "preset3d-edit-group")}
                    <button style={btn} onClick={() => void commitEdit()} data-testid="preset3d-edit-ok">
                      {t("viewer3d.preset3d.ok")}
                    </button>
                    <button style={btn} onClick={() => setEditing(null)}>
                      {t("common.cancel")}
                    </button>
                  </div>
                ) : (
                  <>
                    <div>
                      <span data-testid="preset3d-item-name">{p.name}</span>
                      <span style={meta}>{[p.group, p.modality].filter(Boolean).join(" · ")}</span>
                    </div>
                    <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                      <button style={btn} onClick={() => setEditing({ id: p.id, name: p.name, group: p.group })} data-testid="preset3d-rename">
                        {t("viewer3d.preset3d.rename")}
                      </button>
                      <button style={btn} onClick={() => void overwrite(p)} data-testid="preset3d-overwrite">
                        {t("viewer3d.preset3d.overwrite")}
                      </button>
                      <button style={btn} onClick={() => exportFile([p])} data-testid="preset3d-export-one">
                        {t("viewer3d.preset3d.export")}
                      </button>
                      <button style={btn} onClick={() => void remove(p.id)} data-testid="preset3d-delete">
                        {t(confirmDel === p.id ? "viewer3d.preset3d.deleteConfirm" : "viewer3d.preset3d.delete")}
                      </button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        )}

        {note && (
          <div style={hint} data-testid="preset3d-note">
            {note}
          </div>
        )}
        {store.error && <div style={hint}>{t("viewer3d.preset3d.loadFailed")}</div>}
        {store.broken.length > 0 && (
          <div style={hint} data-testid="preset3d-broken">
            {t("viewer3d.preset3d.broken", { n: store.broken.length })} {store.broken.join(" ")}
          </div>
        )}

        <div style={foot}>
          {mode === "manage" && (
            <>
              <button style={btn} disabled={store.items.length === 0} onClick={() => exportFile(store.items)} data-testid="preset3d-export-all">
                {t("viewer3d.preset3d.exportAll")}
              </button>
              <button style={btn} onClick={() => fileRef.current?.click()}>
                {t("viewer3d.preset3d.import")}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".json,application/json"
                style={{ display: "none" }}
                data-testid="preset3d-import-input"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void importFile(f);
                }}
              />
            </>
          )}
          <span style={{ flex: 1 }} />
          {mode === "save" && (
            <button style={btn} onClick={() => void saveNew()} data-testid="preset3d-save">
              {t("viewer3d.preset3d.save")}
            </button>
          )}
          <button style={btn} onClick={onClose} data-testid="preset3d-close">
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
}

const backdrop: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000 };
const panel: React.CSSProperties = { width: 460, maxHeight: "80vh", background: "#14181c", color: "#e6eaee", border: "1px solid #2c343b", borderRadius: 8, padding: 16, display: "flex", flexDirection: "column", gap: 10, fontFamily: "system-ui, sans-serif", fontSize: 13 };
const head: React.CSSProperties = { fontWeight: 600, fontSize: 14 };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6 };
const list: React.CSSProperties = { overflowY: "auto", display: "flex", flexDirection: "column", gap: 8, minHeight: 0 };
const item: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 4, borderBottom: "1px solid #23292f", paddingBottom: 6 };
const meta: React.CSSProperties = { marginLeft: 8, fontSize: 11, color: "#7f8b96" };
const field: React.CSSProperties = { background: "#1b2126", color: "#e6eaee", border: "1px solid #2c343b", borderRadius: 5, padding: "4px 6px", minWidth: 0 };
const hint: React.CSSProperties = { fontSize: 11, color: "#9aa6b2", overflowWrap: "anywhere" };
const foot: React.CSSProperties = { display: "flex", gap: 6, marginTop: 4 };
const btn: React.CSSProperties = { padding: "4px 10px", background: "#1b2126", color: "#e6eaee", border: "1px solid #2c343b", borderRadius: 5, cursor: "pointer" };
