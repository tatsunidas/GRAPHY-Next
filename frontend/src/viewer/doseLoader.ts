/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * DICOM RT Dose を患者座標の格子（{@link RegVolume}）にする。値の換算と、読めるかどうかの判定は
 * backend（`RtDoseReadService`）が行う。ここは幾何を組むだけ。
 */
import { HttpError, httpGet } from "../http";
import { makeVolume, type RegVolume } from "./regGeometry";

export interface RtDoseSummary {
  sopInstanceUid: string;
  doseUnits: "GY" | "RELATIVE";
  doseType: string | null;
  summationType: string | null;
  doseComment: string | null;
  referencedRtPlanSopInstanceUid: string | null;
}

export interface RtDoseGrid {
  summary: RtDoseSummary;
  frameOfReferenceUid: string;
  rows: number;
  columns: number;
  frames: number;
  imageOrientationPatient: number[];
  imagePositionPatient: number[];
  /** [行間隔, 列間隔] mm。 */
  pixelSpacing: number[];
  /** 先頭フレームから法線方向への距離 mm（先頭は 0、等間隔）。 */
  frameOffsets: number[];
  maxDose: number;
  /** base64 の float32 リトルエンディアン。 */
  values: string;
}

export interface DoseVolume {
  volume: RegVolume;
  /** "relative" は Gy ではない。画面に Gy を付けない。 */
  unit: "Gy" | "relative";
  maxDose: number;
  frameOfReferenceUid: string;
  summary: RtDoseSummary;
}

function query(studyUid: string, seriesUid: string): string {
  return `study=${encodeURIComponent(studyUid)}&series=${encodeURIComponent(seriesUid)}`;
}

export const listRtDoses = (studyUid: string, seriesUid: string) =>
  httpGet<RtDoseSummary[]>(`/api/dicom/rtdose/list?${query(studyUid, seriesUid)}`);

export async function loadDose(studyUid: string, seriesUid: string, sopInstanceUid?: string): Promise<DoseVolume> {
  const sop = sopInstanceUid ? `&sop=${encodeURIComponent(sopInstanceUid)}` : "";
  return doseVolumeFromGrid(await httpGet<RtDoseGrid>(`/api/dicom/rtdose?${query(studyUid, seriesUid)}${sop}`));
}

/** backend が読めないと答えた理由の語（`rtdose.scaling` など）。それ以外の失敗は null。 */
export function doseUnreadableReason(error: unknown): string | null {
  if (!(error instanceof HttpError) || error.status !== 400) return null;
  return /^(rtdose\.[A-Za-z]+):/.exec(error.message)?.[1] ?? null;
}

export function doseVolumeFromGrid(grid: RtDoseGrid): DoseVolume {
  const bytes = Uint8Array.from(atob(grid.values), (c) => c.charCodeAt(0));
  const count = grid.columns * grid.rows * grid.frames;
  if (bytes.length !== count * 4) throw new Error(`RT Dose: ${bytes.length} bytes for ${count} voxels`);
  const view = new DataView(bytes.buffer);
  const data = new Float32Array(count);
  for (let i = 0; i < count; i++) data[i] = view.getFloat32(i * 4, true);

  const o = grid.imageOrientationPatient;
  const normal = [o[1] * o[5] - o[2] * o[4], o[2] * o[3] - o[0] * o[5], o[0] * o[4] - o[1] * o[3]];
  // 1 フレームには間隔が無い。逆行列が作れるよう 1 mm を置く（z は k=0 だけが範囲内）。
  const step = grid.frames > 1 ? grid.frameOffsets[1] - grid.frameOffsets[0] : 1;
  const ipp = grid.imagePositionPatient;
  return {
    volume: makeVolume(
      data,
      [grid.columns, grid.rows, grid.frames],
      o,
      [ipp[0], ipp[1], ipp[2]],
      grid.pixelSpacing[1],
      grid.pixelSpacing[0],
      [normal[0] * step, normal[1] * step, normal[2] * step],
    ),
    unit: grid.summary.doseUnits === "GY" ? "Gy" : "relative",
    maxDose: grid.maxDose,
    frameOfReferenceUid: grid.frameOfReferenceUid,
    summary: grid.summary,
  };
}
