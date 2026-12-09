/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 3D 窓の右パネルの「切り取り（ボリューム）」と、表示中のボリュームへの接続。 */
import { useSyncExternalStore } from "react";
import { cache } from "@cornerstonejs/core";
import { useI18n } from "../i18n/i18n";
import { vtkImageDataFromVolume, type VtkRenderMode, type VtkVolumeView } from "../viewer/vtkVolumeView";
import { VolumeCutController, type VolumeCutState } from "./volumeCutController";

/** 投げ縄で切れる表示。直交断面・スラブでは使わない（切った結果は反映される）。 */
export const volumeCuttable = (mode: VtkRenderMode): boolean => mode === "VR" || mode === "MIP" || mode === "MINIP";

/** 表示中のボリュームに切り取りをつなぐ。元の値が読めないボリュームは null（切り取りを出さない）。 */
export function createVolumeCut(view: VtkVolumeView, volumeId: string, scale: () => number): VolumeCutController | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vm = (cache.getVolume(volumeId) as any)?.voxelManager;
  const parts = view.getSceneParts();
  const image = parts.imageData;
  if (!vm?.getAtIndex || !image) return null;
  const scalars = () => image.getPointData().getScalars();
  const dims = image.getDimensions() as number[];
  const sp = image.getSpacing() as number[];
  return new VolumeCutController({
    dims: [dims[0], dims[1], dims[2]],
    voxelMm3: sp[0] * sp[1] * sp[2],
    getData: () => scalars().getData(),
    setData: (d) => scalars().setData(d),
    original: (i) => vm.getAtIndex(i) as number,
    sourceArray: () => vtkImageDataFromVolume(volumeId)?.getPointData().getScalars().getData(),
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
}: {
  controller: VolumeCutController;
  usable: boolean;
  active: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const state = useVolumeCutState(controller)!;
  const busy = state.progress !== null;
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
      </div>
      {!usable && <div style={note}>{t("vcut.modeOnly")}</div>}
      {state.voxels > 0 && (
        <>
          <div style={note} data-testid="viewer3d-vcut-count" data-cuts={state.cuts} data-voxels={state.voxels}>
            {t("vcut.count", { n: state.cuts, ml: state.volumeMl.toFixed(1) })}
          </div>
          <div style={note}>{t("vcut.note")}</div>
        </>
      )}
    </div>
  );
}

const label: React.CSSProperties = { fontSize: 11, color: "#8b97a2", margin: "10px 0 4px" };
const btn: React.CSSProperties = { padding: "4px 8px", background: "#1b2126", color: "#c7d0d8", border: "1px solid #2c343b", borderRadius: 5, cursor: "pointer", fontSize: 11 };
const btnActive: React.CSSProperties = { ...btn, background: "#0b5cad", color: "#fff", border: "1px solid #0b5cad" };
const note: React.CSSProperties = { fontSize: 10, color: "#8b97a2", marginTop: 4, lineHeight: 1.4 };
