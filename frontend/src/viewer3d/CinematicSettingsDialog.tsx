/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * Cinematic rendering 設定ダイアログ（View メニュー > Cinematic rendering settings）。
 * lit-VR（`vtkVolumeProperty.setShade` ＋アンビエント/ディフューズ/スペキュラ＋勾配不透明度）を
 * リアルタイム調整する。値は `VtkVolumeView.setCinematic` 経由で即反映。
 */
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import type { VtkVolumeView, VtkCinematicParams } from "../viewer/vtkVolumeView";
import {
  CINE_PRESET_NAME_MAX,
  clampPresetToRange,
  newPresetId,
  normalizePresetName,
  presetLook,
  sameCinematicParams,
  type CinematicPreset,
} from "../viewer/cinematicPreset";
import {
  CINE_LOOK_KEYS,
  CINE_LOOK_RANGES,
  defaultCinematicLook,
  getCinematicLook,
  sameCinematicLook,
  setCinematicLook,
  type CinematicLook,
} from "../viewer/cinematicLook";
import { deleteCinematicPreset, saveCinematicPreset, setDefaultCinematicPreset, subscribeShadingApplied, useCinematicPresets } from "../viewer/cinematicPresetStore";

export function CinematicSettingsDialog({
  view,
  onClose,
}: {
  view: VtkVolumeView;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [p, setP] = useState<VtkCinematicParams>(() => view.getCinematic());
  const range = view.getScalarRange();
  /** シネマティックモード（パストレース）の光と質感。陰影（p）とは別で、通常の VR には効かない。 */
  const [look, setLook] = useState<CinematicLook>(() => getCinematicLook());

  // ── 名前付きプリセット（保存は設定ストア `cine.preset.<id>`）──
  const store = useCinematicPresets();
  const [selId, setSelId] = useState<string>("");
  /** 選んだときに実際に適用した値（値域へ丸めた後）。「変更あり」の比較元。 */
  const [baseline, setBaseline] = useState<VtkCinematicParams | null>(null);
  const [baseLook, setBaseLook] = useState<CinematicLook | null>(null);
  const [naming, setNaming] = useState<null | "new" | "rename">(null);
  const [nameInput, setNameInput] = useState("");
  const [confirmDel, setConfirmDel] = useState(false);
  const [note, setNote] = useState<string>("");
  const selected: CinematicPreset | undefined = store.items.find((x) => x.id === selId);
  const dirty =
    !!selected && !!baseline && (!sameCinematicParams(p, baseline) || (!!baseLook && !sameCinematicLook(look, baseLook)));

  // 開いたとき、今の 3D の値と一致するプリセットがあれば選択状態にする（既定の自動適用や、前回選んだ状態に追従する）。最初の読み込みの 1 回だけ。
  const initSel = useRef(false);
  useEffect(() => {
    if (initSel.current || !store.loaded) return;
    initSel.current = true;
    const cur = view.getCinematic();
    const curLook = getCinematicLook();
    const hit = store.items.find(
      (x) => sameCinematicParams(clampPresetToRange(x.params, range).params, cur) && sameCinematicLook(presetLook(x), curLook),
    );
    if (hit) {
      setSelId(hit.id);
      setBaseline(cur);
      setBaseLook(curLook);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.loaded]);

  const defaultMissing = store.loaded && store.defaultId !== "" && !store.items.some((x) => x.id === store.defaultId);
  const toggleDefault = async (on: boolean) => {
    if (!selected) return;
    try {
      await setDefaultCinematicPreset(on ? selected.id : "");
      store.reload();
    } catch {
      setNote(t("viewer3d.cine.preset.saveFailed"));
    }
  };

  // 外部（MCP）が適用したときは、開いているダイアログの値と選択も追従させる。
  useEffect(
    () =>
      subscribeShadingApplied((a) => {
        setSelId(a.id);
        setP(a.params);
        setBaseline(a.params);
        setLook(a.look);
        setBaseLook(a.look);
        setNaming(null);
        setConfirmDel(false);
        setNote(a.clamped ? t("viewer3d.cine.preset.clamped") : "");
      }),
    [t],
  );

  const applyPreset = (id: string) => {
    setSelId(id);
    setNaming(null);
    setConfirmDel(false);
    const pr = store.items.find((x) => x.id === id);
    if (!pr) {
      setBaseline(null);
      setBaseLook(null);
      setNote("");
      return;
    }
    const r = clampPresetToRange(pr.params, range);
    setP(r.params);
    view.setCinematic(r.params);
    setBaseline(r.params);
    const l = presetLook(pr);
    setLook(l);
    setCinematicLook(l);
    setBaseLook(l);
    setNote(r.changed ? t("viewer3d.cine.preset.clamped") : "");
  };

  const persist = async (preset: CinematicPreset) => {
    try {
      await saveCinematicPreset(preset);
      store.reload();
      setSelId(preset.id);
      setBaseline(preset.params);
      setBaseLook(presetLook(preset));
      setNote(t("viewer3d.cine.preset.saved", { name: preset.name }));
    } catch (e) {
      setNote(
        e instanceof Error && e.message.includes("limit")
          ? t("viewer3d.cine.preset.limit")
          : t("viewer3d.cine.preset.saveFailed"),
      );
    }
  };

  const commitName = async () => {
    const name = normalizePresetName(nameInput);
    if (!name) {
      setNote(t("viewer3d.cine.preset.nameInvalid", { max: CINE_PRESET_NAME_MAX }));
      return;
    }
    if (naming === "rename" && selected) {
      await persist({ ...selected, name });
    } else {
      // 同名は別の ID で保存する（上書きは［上書き］で選んだものだけ）。名前の重複は一覧で見分けられるよう注記する。
      const dup = store.items.some((x) => x.name === name);
      await persist({ id: newPresetId(), name, params: p, pathTrace: look });
      if (dup) setNote(t("viewer3d.cine.preset.dupNote", { name }));
    }
    setNaming(null);
  };

  const doDelete = async () => {
    if (!selected) return;
    if (!confirmDel) {
      setConfirmDel(true);
      return;
    }
    try {
      await deleteCinematicPreset(selected.id);
      store.reload();
      setSelId("");
      setBaseline(null);
      setBaseLook(null);
      setNote("");
    } catch {
      setNote(t("viewer3d.cine.preset.saveFailed"));
    }
    setConfirmDel(false);
  };

  const update = (patch: Partial<VtkCinematicParams>) => {
    const next = { ...p, ...patch };
    setP(next);
    view.setCinematic(next);
  };

  const updateLook = (next: CinematicLook) => {
    setLook(next);
    setCinematicLook(next);
  };
  const lookSlider = (key: keyof CinematicLook) => {
    const r = CINE_LOOK_RANGES[key];
    const deg = key === "lightAzimuthDeg" || key === "lightElevationDeg";
    return (
      <label style={row} key={key}>
        <span style={lbl}>{t(`viewer3d.cine.look.${key}`)}</span>
        <input
          type="range"
          min={r.min}
          max={r.max}
          step={r.step}
          value={look[key]}
          onChange={(e) => updateLook({ ...look, [key]: Number(e.target.value) })}
          style={rng}
          data-testid={`cine-look-${key}`}
        />
        <span style={val} data-testid={`cine-look-${key}-value`}>
          {deg ? `${Math.round(look[key])}°` : look[key].toFixed(2)}
        </span>
      </label>
    );
  };

  const slider = (
    label: string,
    key: "ambient" | "diffuse" | "specular",
  ) => (
    <label style={row}>
      <span style={lbl}>{label}</span>
      <input
        type="range"
        min={0}
        max={100}
        value={Math.round(p[key] * 100)}
        onChange={(e) => update({ [key]: Number(e.target.value) / 100 } as Partial<VtkCinematicParams>)}
        style={rng}
      />
      <span style={val}>{p[key].toFixed(2)}</span>
    </label>
  );

  return (
    <div style={backdrop} onMouseDown={onClose}>
      <div style={panel} onMouseDown={(e) => e.stopPropagation()}>
        <div style={head}>{t("viewer3d.cine.title")}</div>

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }} data-testid="cine-preset-row">
          <label style={row}>
            <span style={lbl}>{t("viewer3d.cine.preset.label")}</span>
            <select
              style={{ ...num, width: 150 }}
              value={selId}
              onChange={(e) => applyPreset(e.target.value)}
              data-testid="cine-preset-select"
            >
              <option value="">{t("viewer3d.cine.preset.none")}</option>
              {store.items.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                  {x.id === store.defaultId ? ` ${t("viewer3d.cine.preset.defaultMark")}` : ""}
                </option>
              ))}
            </select>
            {dirty && <span style={hint} data-testid="cine-preset-dirty">{t("viewer3d.cine.preset.dirty")}</span>}
          </label>
          {naming ? (
            <div style={row}>
              <input
                type="text"
                value={nameInput}
                maxLength={CINE_PRESET_NAME_MAX}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder={t("viewer3d.cine.preset.namePlaceholder")}
                style={{ ...num, width: 170 }}
                autoFocus
                data-testid="cine-preset-name"
              />
              <button style={btn} onClick={() => void commitName()} data-testid="cine-preset-name-ok">
                {t("viewer3d.cine.preset.nameOk")}
              </button>
              <button style={btn} onClick={() => setNaming(null)}>
                {t("common.cancel")}
              </button>
            </div>
          ) : (
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
              <button
                style={btn}
                onClick={() => {
                  setNameInput("");
                  setNaming("new");
                }}
                data-testid="cine-preset-save"
              >
                {t("viewer3d.cine.preset.save")}
              </button>
              <button
                style={btn}
                disabled={!selected}
                onClick={() => selected && void persist({ ...selected, params: p, pathTrace: look })}
                data-testid="cine-preset-overwrite"
              >
                {t("viewer3d.cine.preset.overwrite")}
              </button>
              <button
                style={btn}
                disabled={!selected}
                onClick={() => {
                  setNameInput(selected?.name ?? "");
                  setNaming("rename");
                }}
                data-testid="cine-preset-rename"
              >
                {t("viewer3d.cine.preset.rename")}
              </button>
              <button style={btn} disabled={!selected} onClick={() => void doDelete()} data-testid="cine-preset-delete">
                {confirmDel ? t("viewer3d.cine.preset.deleteConfirm") : t("viewer3d.cine.preset.delete")}
              </button>
            </div>
          )}
          <label style={rowChk}>
            <input
              type="checkbox"
              disabled={!selected}
              checked={!!selected && selected.id === store.defaultId}
              onChange={(e) => void toggleDefault(e.target.checked)}
              data-testid="cine-preset-default"
            />
            <span>{t("viewer3d.cine.preset.default")}</span>
          </label>
          {defaultMissing && (
            <div style={hint} data-testid="cine-preset-default-missing">
              {t("viewer3d.cine.preset.defaultMissing")}
            </div>
          )}
          <div style={hint}>{t("viewer3d.cine.preset.nameNote")}</div>
          {note && (
            <div style={hint} data-testid="cine-preset-note">
              {note}
            </div>
          )}
          {store.error && <div style={hint}>{t("viewer3d.cine.preset.loadFailed")}</div>}
          {store.broken.length > 0 && (
            <div style={hint} data-testid="cine-preset-broken">
              {t("viewer3d.cine.preset.broken", { n: store.broken.length })}
              {store.broken.map((b) => ` ${b.key}（${b.reason === "id-mismatch" ? t("viewer3d.cine.preset.reasonId") : t("viewer3d.cine.preset.reasonUnreadable")}）`)}
            </div>
          )}
        </div>

        <label style={rowChk}>
          <input type="checkbox" checked={p.enabled} onChange={(e) => update({ enabled: e.target.checked })} />
          <span>{t("viewer3d.cine.enable")}</span>
        </label>

        <div style={{ opacity: p.enabled ? 1 : 0.5, pointerEvents: p.enabled ? "auto" : "none" }}>
          {slider(t("viewer3d.cine.ambient"), "ambient")}
          {slider(t("viewer3d.cine.diffuse"), "diffuse")}
          {slider(t("viewer3d.cine.specular"), "specular")}
          <label style={row}>
            <span style={lbl}>{t("viewer3d.cine.specularPower")}</span>
            <input
              type="range"
              min={1}
              max={50}
              value={Math.round(p.specularPower)}
              onChange={(e) => update({ specularPower: Number(e.target.value) })}
              style={rng}
            />
            <span style={val}>{Math.round(p.specularPower)}</span>
          </label>

          {/* ── シネマティック散乱（WebGL2）: ソフトシャドウ/大域照明/AO ── */}
          <div style={sectionHead}>{t("viewer3d.cine.scatterSection")}</div>
          <label style={rowChk}>
            <input
              type="checkbox"
              checked={p.computeNormalFromOpacity}
              onChange={(e) => update({ computeNormalFromOpacity: e.target.checked })}
            />
            <span>{t("viewer3d.cine.normalOpacity")}</span>
          </label>
          <label style={rowChk}>
            <input
              type="checkbox"
              checked={p.ambientOcclusion}
              onChange={(e) => update({ ambientOcclusion: e.target.checked })}
            />
            <span>{t("viewer3d.cine.ao")}</span>
          </label>
          <label style={row}>
            <span style={lbl}>{t("viewer3d.cine.scattering")}</span>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(p.scattering * 100)}
              onChange={(e) => update({ scattering: Number(e.target.value) / 100 })}
              style={rng}
            />
            <span style={val}>{p.scattering.toFixed(2)}</span>
          </label>
          <label style={row}>
            <span style={lbl}>{t("viewer3d.cine.gi")}</span>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(p.giReach * 100)}
              onChange={(e) => update({ giReach: Number(e.target.value) / 100 })}
              style={rng}
            />
            <span style={val}>{p.giReach.toFixed(2)}</span>
          </label>
          <label style={row}>
            <span style={lbl}>{t("viewer3d.cine.anisotropy")}</span>
            <input
              type="range"
              min={-90}
              max={90}
              value={Math.round(p.anisotropy * 100)}
              onChange={(e) => update({ anisotropy: Number(e.target.value) / 100 })}
              style={rng}
            />
            <span style={val}>{p.anisotropy.toFixed(2)}</span>
          </label>
        </div>

        <label style={rowChk}>
          <input
            type="checkbox"
            checked={p.gradientOpacity}
            onChange={(e) => update({ gradientOpacity: e.target.checked })}
          />
          <span>{t("viewer3d.cine.gradientOpacity")}</span>
        </label>
        <div style={{ opacity: p.gradientOpacity ? 1 : 0.5, pointerEvents: p.gradientOpacity ? "auto" : "none" }}>
          <label style={row}>
            <span style={lbl}>{t("viewer3d.cine.gradientMin")}</span>
            <input
              type="number"
              value={Math.round(p.gradientOpacityMin)}
              onChange={(e) => update({ gradientOpacityMin: Number(e.target.value) })}
              style={num}
            />
          </label>
          <label style={row}>
            <span style={lbl}>{t("viewer3d.cine.gradientMax")}</span>
            <input
              type="number"
              value={Math.round(p.gradientOpacityMax)}
              onChange={(e) => update({ gradientOpacityMax: Number(e.target.value) })}
              style={num}
            />
          </label>
          <div style={hint}>
            {t("viewer3d.cine.range", { min: Math.round(range[0]), max: Math.round(range[1]) })}
          </div>
        </div>

        <div style={sectionHead}>{t("viewer3d.cine.look.section")}</div>
        <div style={hint}>{t("viewer3d.cine.look.note")}</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }} data-testid="cine-look">
          {CINE_LOOK_KEYS.map((k) => lookSlider(k))}
          <div>
            <button
              style={btn}
              disabled={sameCinematicLook(look, defaultCinematicLook())}
              onClick={() => updateLook(defaultCinematicLook())}
              data-testid="cine-look-reset"
            >
              {t("viewer3d.cine.look.reset")}
            </button>
          </div>
        </div>

        <div style={foot}>
          <button style={btn} onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
}

const backdrop: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(0,0,0,0.4)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  zIndex: 1000,
};
const panel: React.CSSProperties = {
  width: 340,
  maxHeight: "92vh",
  overflowY: "auto",
  background: "#14181c",
  color: "#e6eaee",
  border: "1px solid #2c343b",
  borderRadius: 8,
  padding: 16,
  display: "flex",
  flexDirection: "column",
  gap: 10,
  fontFamily: "system-ui, sans-serif",
  fontSize: 13,
};
const head: React.CSSProperties = { fontWeight: 600, fontSize: 14, marginBottom: 4 };
const sectionHead: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: "#7f8b96",
  textTransform: "uppercase",
  letterSpacing: 0.4,
  marginTop: 6,
  borderTop: "1px solid #23292f",
  paddingTop: 6,
};
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8 };
const rowChk: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8, cursor: "pointer" };
const lbl: React.CSSProperties = { width: 110, flexShrink: 0, color: "#9aa6b2" };
const rng: React.CSSProperties = { flex: 1, minWidth: 0 };
const val: React.CSSProperties = { width: 34, textAlign: "right", fontVariantNumeric: "tabular-nums" };
const num: React.CSSProperties = {
  flex: 1,
  background: "#1b2126",
  color: "#e6eaee",
  border: "1px solid #2c343b",
  borderRadius: 5,
  padding: "4px 6px",
};
const hint: React.CSSProperties = { fontSize: 11, color: "#5a6672", marginTop: 2 };
const foot: React.CSSProperties = { display: "flex", justifyContent: "flex-end", marginTop: 6 };
const btn: React.CSSProperties = {
  padding: "6px 14px",
  background: "#1b2126",
  color: "#e6eaee",
  border: "1px solid #2c343b",
  borderRadius: 5,
  cursor: "pointer",
};
