/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 3D 窓の右パネルの「骨を除く（CT）」と、表示中のボリュームへの接続。 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { useI18n } from "../i18n/i18n";
import { getAppliedVolumeMaxMb } from "../viewer/volumeMemory";
import { BoneRemovalController, type BoneRemovalState } from "./boneRemovalController";
import { addRoiObject, removeObject, setObjectDisplayMode } from "./scene3d";
import { getSceneObjects, useSceneObjects } from "./scene3dStore";
import { withoutRecording } from "./undoStore";
import type { VolumeCutController } from "./volumeCutController";
import { useVolumeCutState } from "./Viewer3DVolumeCutPanel";

/** 色で見せる物体の色（赤）と不透明度。 */
const HIGHLIGHT_COLOR: [number, number, number] = [1, 0.15, 0.15];
const HIGHLIGHT_OPACITY = 0.45;
/** 血管の標本の色（緑）と不透明度。 */
const SAMPLE_COLOR: [number, number, number] = [0.1, 0.95, 0.3];
const SAMPLE_OPACITY = 0.6;

export function createBoneRemoval(
  cut: VolumeCutController,
  usable: () => "ok" | "not-ct" | "calibrated",
  highlightName: () => string,
  sampleName: () => string,
): BoneRemovalController {
  return new BoneRemovalController({
    cut,
    usable,
    budgetBytes: () => getAppliedVolumeMaxMb() * 1024 * 1024,
    highlightName,
    sampleName,
    highlight: {
      // 表示の切り替えなので、元に戻す対象にしない。
      add: (lv, name, kind) =>
        withoutRecording(() => {
          const sample = kind === "sample";
          const id = addRoiObject(lv, { name, color: sample ? SAMPLE_COLOR : HIGHLIGHT_COLOR, opacity: sample ? SAMPLE_OPACITY : HIGHLIGHT_OPACITY });
          // 埋め込みの物体は、直交断面で断面の位置の切り口が出る。
          if (id && sample) setObjectDisplayMode(id, "embedded");
          return id;
        }),
      remove: (id) => withoutRecording(() => removeObject(id)),
      exists: (id) => getSceneObjects().some((o) => o.id === id),
    },
  });
}

const noSubscribe = () => () => undefined;
const noState = () => null;

export function useBoneRemovalState(controller: BoneRemovalController | null): BoneRemovalState | null {
  return useSyncExternalStore(controller?.subscribe ?? noSubscribe, controller?.getState ?? noState);
}

export type BoneClick = "lumen" | "bone";

export function Viewer3DBoneRemovalPanel({
  controller,
  modeUsable,
  click,
  onClickMode,
}: {
  controller: BoneRemovalController;
  /** 表示モードがクリックで除ける表示か。 */
  modeUsable: boolean;
  click: BoneClick | null;
  onClickMode: (next: BoneClick | null) => void;
}) {
  const { t } = useI18n();
  const state = useBoneRemovalState(controller)!;
  const cut = useVolumeCutState(controller.cut)!;
  const objects = useSceneObjects();
  const [tText, setTText] = useState("");
  const T = state.lumen?.T;
  useEffect(() => setTText(T === undefined ? "" : T.toFixed(1)), [T]);
  // 画面が消えるときに、比較の表示を残さない。
  useEffect(() => () => controller.cut.setPreview(false), [controller]);

  const kind = controller.usable();
  const memory = controller.memory();
  const reason =
    kind === "not-ct" ? t("bone.notCt")
    : kind === "calibrated" ? t("bone.calibrated")
    : !modeUsable ? t("bone.modeOnly")
    : !memory.ok ? t("bone.overBudget", { need: memory.needMb, budget: memory.budgetMb })
    : null;
  const busy = state.progress !== null || cut.progress !== null;
  const lumen = state.lumen;
  const removals = controller.removals();
  const highlighted = !!state.highlightId && objects.some((o) => o.id === state.highlightId);
  const sampleShown = !!state.sample?.id && objects.some((o) => o.id === state.sample?.id);
  const preview = (on: boolean) => controller.cut.setPreview(on);

  return (
    <div data-testid="viewer3d-bone-panel">
      <div style={label}>{t("bone.title")}</div>
      {reason && (
        <div style={note} data-testid="viewer3d-bone-reason">
          {reason}
        </div>
      )}
      <button
        style={click === "lumen" ? btnActive : btn}
        disabled={!!reason || busy}
        onClick={() => onClickMode(click === "lumen" ? null : "lumen")}
        data-testid="viewer3d-bone-lumen"
      >
        {t("bone.pickLumen")}
      </button>
      {lumen && (
        <>
          <div style={text} data-testid="viewer3d-bone-stats">
            {t("bone.stats", { n: lumen.n.toLocaleString(), mean: lumen.mean.toFixed(1), sd: lumen.sd.toFixed(1) })}
          </div>
          <div style={text} data-testid="viewer3d-bone-threshold">
            {t("bone.threshold", { k: lumen.k.toFixed(2), T: lumen.T.toFixed(1) })}
          </div>
          {lumen.manual && (
            <div style={warn} data-testid="viewer3d-bone-manual">
              {t("bone.manual")}
            </div>
          )}
          <div style={note} data-testid="viewer3d-bone-expected">
            {t("bone.expected", { e: Number(lumen.expectedFalse.toPrecision(2)) })}
          </div>
          <label style={{ ...choice, marginTop: 4 }}>
            <input
              type="checkbox"
              checked={sampleShown}
              disabled={busy}
              onChange={(e) => controller.setSampleShown(e.target.checked)}
              data-testid="viewer3d-bone-sample"
            />
            {t("bone.showSample")}
          </label>
          <div style={note}>{t("bone.sampleNote")}</div>
          <form
            style={row}
            onSubmit={(e) => {
              e.preventDefault();
              if (tText.trim() !== "") controller.setThreshold(Number(tText));
            }}
          >
            <span style={note}>{t("bone.tLabel")}</span>
            <input
              type="number"
              step="any"
              value={tText}
              onChange={(e) => setTText(e.target.value)}
              disabled={!!reason || busy}
              style={input}
              data-testid="viewer3d-bone-t-input"
            />
            <button type="submit" style={btn} disabled={!!reason || busy} data-testid="viewer3d-bone-t-apply">
              {t("bone.setT")}
            </button>
          </form>
        </>
      )}
      <div style={row}>
        <button
          style={click === "bone" ? btnActive : btn}
          disabled={!!reason || busy || !lumen}
          onClick={() => onClickMode(click === "bone" ? null : "bone")}
          data-testid="viewer3d-bone-start"
        >
          {t("bone.start")}
        </button>
      </div>
      {lumen && (
        <div style={note} data-testid="viewer3d-bone-protects" data-protects={state.protects}>
          {t("bone.protects", { n: state.protects })}
        </div>
      )}
      {state.progress !== null && (
        <div style={row}>
          <span style={text} data-testid="viewer3d-bone-progress">
            {t("bone.progress", { pct: Math.round(state.progress * 100) })}
          </span>
          <button style={btn} onClick={() => controller.cancel()} data-testid="viewer3d-bone-cancel">
            {t("bone.cancel")}
          </button>
        </div>
      )}
      {state.message && (
        <div style={text} data-testid="viewer3d-bone-message" data-key={state.message.key}>
          {t(state.message.key, state.message.vars)}
        </div>
      )}
      {removals.length > 0 && (
        <>
          <div style={label}>{t("bone.listTitle")}</div>
          {removals.map((r) => (
            <div key={r.bone.id} style={item} data-testid="viewer3d-bone-item" data-id={r.bone.id} data-voxels={r.voxels}>
              <div style={text} data-testid="viewer3d-bone-item-text">
                {t("bone.item", { id: r.bone.id, ml: r.volumeMl.toFixed(2), filled: r.bone.filledMl.toFixed(2), r: r.bone.rMm.toFixed(2) })}
              </div>
              {r.bone.excludedRays > 0 && <div style={note}>{t("bone.excluded", { n: r.bone.excludedRays.toLocaleString() })}</div>}
              <button style={btn} disabled={busy} onClick={() => controller.restore(r.bone.id)} data-testid="viewer3d-bone-restore">
                {t("bone.restore")}
              </button>
            </div>
          ))}
          <div style={row}>
            <button
              style={{ ...btn, touchAction: "none" }}
              disabled={busy}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.currentTarget.setPointerCapture?.(e.pointerId);
                preview(true);
              }}
              onPointerUp={() => preview(false)}
              onPointerCancel={() => preview(false)}
              onLostPointerCapture={() => preview(false)}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") preview(true);
              }}
              onKeyUp={() => preview(false)}
              onBlur={() => preview(false)}
              data-testid="viewer3d-bone-compare"
            >
              {t("bone.compare")}
            </button>
            <label style={choice}>
              <input
                type="checkbox"
                checked={highlighted}
                disabled={busy}
                onChange={(e) => controller.setHighlight(e.target.checked)}
                data-testid="viewer3d-bone-highlight"
              />
              {t("bone.highlight")}
            </label>
            <button style={btn} disabled={busy} onClick={() => controller.restoreAll()} data-testid="viewer3d-bone-restore-all">
              {t("bone.restoreAll")}
            </button>
          </div>
        </>
      )}
      <div style={note}>{t("bone.note")}</div>
      <div style={note}>{t("bone.caveat")}</div>
    </div>
  );
}

const label: React.CSSProperties = { fontSize: 11, color: "#8b97a2", margin: "10px 0 4px" };
const btn: React.CSSProperties = { padding: "4px 8px", background: "#1b2126", color: "#c7d0d8", border: "1px solid #2c343b", borderRadius: 5, cursor: "pointer", fontSize: 11 };
const btnActive: React.CSSProperties = { ...btn, background: "#0b5cad", color: "#fff", border: "1px solid #0b5cad" };
const row: React.CSSProperties = { display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center", marginTop: 4 };
const item: React.CSSProperties = { borderTop: "1px solid #23292f", padding: "4px 0" };
const choice: React.CSSProperties = { display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "#c7d0d8" };
const input: React.CSSProperties = { width: 72, background: "#1b2126", color: "#e6eaee", border: "1px solid #2c343b", borderRadius: 5, fontSize: 11, padding: "3px 6px" };
const text: React.CSSProperties = { fontSize: 11, color: "#c7d0d8", marginTop: 4, lineHeight: 1.4 };
const note: React.CSSProperties = { fontSize: 10, color: "#8b97a2", marginTop: 4, lineHeight: 1.4 };
const warn: React.CSSProperties = { ...text, color: "#ffd27a" };
