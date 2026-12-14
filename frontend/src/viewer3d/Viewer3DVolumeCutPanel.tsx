/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 3D 窓の右パネルの「切り取り（ボリューム）」と、表示中のボリュームへの接続。 */
import { useRef, useState, useSyncExternalStore } from "react";
import { cache } from "@cornerstonejs/core";
import { useI18n } from "../i18n/i18n";
import { geomFromImageData } from "../viewer/labelVolume";
import { downloadBytes } from "../viewer/xaFrameExport";
import { vtkImageDataFromVolume, type VtkRenderMode, type VtkVolumeView } from "../viewer/vtkVolumeView";
import { maskToDisplayGrid } from "./maskToDisplayGrid";
import { getObjectLabelVolume } from "./scene3d";
import { VolumeCutController, type VolumeCutState } from "./volumeCutController";
import { Viewer3DCutSegSection, type CutSegContext } from "./Viewer3DCutSegSection";
import { buildCutSet, isBoneOp, isLassoOp, MAX_SET_BYTES, opsFor, parseCutSet, sameGeom, type CutSet } from "./volumeCutSet";

/** 投げ縄で切れる表示。直交断面・スラブでは使わない（切った結果は反映される）。 */
export const volumeCuttable = (mode: VtkRenderMode): boolean => mode === "VR" || mode === "MIP" || mode === "MINIP";

/**
 * 3D の ROI の内側／外側でボリュームを切る。消えたボクセル数（何も消えなければ 0）。
 * ROI が無い・切り取りが使えない・別の操作が割り込んだときは null。
 */
export async function cutVolumeByRoi(controller: VolumeCutController | null, roiId: string, how: "inside" | "outside"): Promise<number | null> {
  const lv = getObjectLabelVolume(roiId);
  if (!controller || !lv) return null;
  try {
    return await controller.cutMask(maskToDisplayGrid(lv, controller.geom), how, "roi");
  } catch {
    return null;
  }
}

/**
 * 表示中のボリュームに切り取りをつなぐ。元の値が読めないボリュームは null（切り取りを出さない）。
 * `volumeId` は文字列か、いまの時相のボリューム ID を返す関数（時相が変わると読み先が変わる）。 */
export function createVolumeCut(view: VtkVolumeView, volumeId: string | (() => string), scale: () => number): VolumeCutController | null {
  const vid = () => (typeof volumeId === "function" ? volumeId() : volumeId);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vmOf = () => (cache.getVolume(vid()) as any)?.voxelManager;
  const vm = vmOf();
  const parts = view.getSceneParts();
  const image = parts.imageData;
  if (!vm?.getAtIndex || !image) return null;
  const scalars = () => image.getPointData().getScalars();
  const geom = geomFromImageData(image);
  if (!geom) return null;
  const sp = geom.spacing;
  return new VolumeCutController({
    geom,
    voxelMm3: sp[0] * sp[1] * sp[2],
    getData: () => scalars().getData(),
    setData: (d) => scalars().setData(d),
    original: (i) => vmOf().getAtIndex(i) as number,
    sourceArray: () => vtkImageDataFromVolume(vid())?.getPointData().getScalars().getData(),
    scale,
    commit: () => {
      scalars().modified();
      image.modified();
      parts.render();
    },
  });
}

const noSubscribe = () => () => undefined;
const noState = () => null;

export function useVolumeCutState(controller: VolumeCutController | null): VolumeCutState | null {
  return useSyncExternalStore(controller?.subscribe ?? noSubscribe, controller?.getState ?? noState);
}

export function Viewer3DVolumeCutPanel({
  controller,
  usable,
  active,
  onToggle,
  seg,
}: {
  controller: VolumeCutController;
  usable: boolean;
  active: boolean;
  onToggle: () => void;
  /** DICOM SEG の保存・適用に要る元シリーズの参照。無ければ（連結・再サンプルの体積）使えない旨を出す。 */
  seg?: CutSegContext;
}) {
  const { t } = useI18n();
  const state = useVolumeCutState(controller)!;
  const busy = state.progress !== null;
  const fileRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<CutSet | null>(null);
  const [align, setAlign] = useState<"center" | "patient">("center");
  const [message, setMessage] = useState("");

  // 書き出せるのは投げ縄だけ。ROI・骨の除去はファイルに含まれない。
  const ops = controller.getOps();
  const lassoCount = ops.filter(isLassoOp).length;
  const boneCount = ops.filter(isBoneOp).length;
  const maskCount = ops.length - lassoCount - boneCount;
  const exportSet = () => {
    const text = JSON.stringify(buildCutSet(controller.geom, controller.getOps()));
    downloadBytes(new TextEncoder().encode(text), "3d-cut.json", "application/json");
  };

  const applySet = async (set: CutSet, how: "center" | "patient") => {
    setPending(null);
    try {
      const n = await controller.applySet(opsFor(set, controller.geom, how));
      setMessage(n === null ? t("cut.failed") : n === 0 ? t("cut.none") : t("vcut.removed", { n: n.toLocaleString() }));
    } catch {
      setMessage(t("cut.failed"));
    }
  };

  const importSet = async (file: File | undefined) => {
    if (!file) return;
    setPending(null);
    setMessage("");
    const set = file.size <= MAX_SET_BYTES ? parseCutSet(await file.text()) : null;
    if (!set) setMessage(t("vcut.badFile"));
    // 同じ形のボリュームなら位置合わせは要らない。
    else if (sameGeom(set.geom, controller.geom)) await applySet(set, "patient");
    else {
      setAlign("center");
      setPending(set);
    }
  };
  return (
    <div data-testid="viewer3d-vcut-panel">
      <div style={label}>{t("vcut.title")}</div>
      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
        <button style={active && usable ? btnActive : btn} disabled={!usable || busy} onClick={onToggle} data-testid="viewer3d-vcut-start">
          {t("vcut.start")}
        </button>
        <button style={btn} disabled={state.voxels === 0 || busy} onClick={() => controller.reset()} data-testid="viewer3d-vcut-reset">
          {t("vcut.reset")}
        </button>
        <button style={btn} disabled={lassoCount === 0 || busy} onClick={exportSet} data-testid="viewer3d-vcut-export">
          {t("vcut.export")}
        </button>
        <button style={btn} disabled={busy} onClick={() => fileRef.current?.click()} data-testid="viewer3d-vcut-import">
          {t("vcut.import")}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          style={{ display: "none" }}
          data-testid="viewer3d-vcut-import-input"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            void importSet(file);
          }}
        />
      </div>
      <Viewer3DCutSegSection controller={controller} seg={seg} busy={busy} />
      {pending && (
        <div data-testid="viewer3d-vcut-align">
          <div style={note}>{t("vcut.alignAsk")}</div>
          {(["center", "patient"] as const).map((how) => (
            <label key={how} style={choice}>
              <input type="radio" checked={align === how} onChange={() => setAlign(how)} data-testid={`viewer3d-vcut-align-${how}`} />
              {t(how === "center" ? "vcut.alignCenter" : "vcut.alignPatient")}
            </label>
          ))}
          <div style={{ display: "flex", gap: 4, marginTop: 4 }}>
            <button style={btnActive} disabled={busy} onClick={() => void applySet(pending, align)} data-testid="viewer3d-vcut-align-apply">
              {t("vcut.apply")}
            </button>
            <button style={btn} onClick={() => setPending(null)} data-testid="viewer3d-vcut-align-cancel">
              {t("vcut.cancel")}
            </button>
          </div>
        </div>
      )}
      {message && (
        <div style={note} data-testid="viewer3d-vcut-message">
          {message}
        </div>
      )}
      {!usable && <div style={note}>{t("vcut.modeOnly")}</div>}
      {state.voxels > 0 && (
        <>
          <div style={note} data-testid="viewer3d-vcut-count" data-cuts={state.cuts} data-voxels={state.voxels}>
            {t("vcut.count", { n: state.cuts, ml: state.volumeMl.toFixed(1) })}
          </div>
          {maskCount > 0 && (
            <div style={note} data-testid="viewer3d-vcut-mask-note" data-mask-cuts={maskCount}>
              {t("vcut.roiNotExported", { n: maskCount })}
            </div>
          )}
          {boneCount > 0 && (
            <div style={note} data-testid="viewer3d-vcut-bone-note">
              {t("vcut.boneNotExported", { n: boneCount })}
            </div>
          )}
          <div style={note}>{t("vcut.note")}</div>
        </>
      )}
    </div>
  );
}

const label: React.CSSProperties = { fontSize: 11, color: "#8b97a2", margin: "10px 0 4px" };
const btn: React.CSSProperties = { padding: "4px 8px", background: "#1b2126", color: "#c7d0d8", border: "1px solid #2c343b", borderRadius: 5, cursor: "pointer", fontSize: 11 };
const btnActive: React.CSSProperties = { ...btn, background: "#0b5cad", color: "#fff", border: "1px solid #0b5cad" };
const choice: React.CSSProperties = { display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "#c7d0d8" };
const note: React.CSSProperties = { fontSize: 10, color: "#8b97a2", marginTop: 4, lineHeight: 1.4 };
