/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * プラグインが指定した平面の断面を、本体が計算（`reslice`）・保存（`saveReslice`）する。
 * プラグインが渡すのは平面・視野・画素間隔・厚みだけで、格子・補間・集約・保存の係数は本体が決める。
 *
 * 画素値: `reslice` が返す値は `loadVolume` と同じ（SUV などの校正が掛かっていればその値）で、丸めない。
 * `saveReslice` は校正を割り戻したモダリティ値を、元の画像の単位を付けて保存する。
 */
import { sampleTrilinear } from "../viewer/regGeometry";
import { createReslicer, type ReconMode, type ResliceVolume, type Vec3 } from "../viewer/reslice";
import { planeFromGeometry } from "../viewer/slicer";
import { planeFromPointNormal, type LpsPlane } from "../viewer/patientGeometry";
import { modalityOriginOf } from "./pluginVolumeOrigin";
import { toRegVolume } from "./pluginResample";
import type {
  PluginResliceSaveRequest,
  PluginResliceSpec,
  PluginSeriesRef,
  PluginVolume,
  PluginVolumeSeriesRequest,
  PluginVolumeSeriesResult,
} from "./pluginTypes";

export interface ResliceDeps {
  load: (ref: PluginSeriesRef, onProgress?: (loaded: number, total: number) => void) => Promise<PluginVolume | null>;
  /** 画面に開いているシリーズか。開いていないシリーズ（別の患者を含む）は断る。 */
  isOpen: (seriesUid: string) => boolean;
  /** 保存はデスクトップ版だけ。 */
  mode: () => Promise<"standalone" | "web">;
}

const MODES: ReadonlyArray<ReconMode> = ["SLICECUT", "MEAN", "MAX", "MIN", "MEDIAN", "MODE"];
/** 出力の上限（画素数 × 枚数）。これを超える指定は確保の前に断る。 */
const MAX_VOXELS = 1 << 27;
/** 格子の端の丸め誤差（ボクセル単位）。 */
const EDGE = 1e-6;

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** 要求の誤りを文で返す（値は返さない）。 */
export function validateReslice(spec: PluginResliceSpec): { ok: true; plane: LpsPlane } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!spec?.source?.seriesUid) return fail("source.seriesUid is required");
  const p = spec.plane;
  if (!p || !Array.isArray(p.origin) || p.origin.length !== 3 || !Array.isArray(p.normal) || p.normal.length !== 3) {
    return fail("plane needs origin and normal (3 numbers each)");
  }
  const made = planeFromPointNormal(p.origin, p.normal, p.rowDir);
  if (!made.ok) return fail(`plane is not usable: ${made.error}`);
  if (!Array.isArray(spec.fovMm) || spec.fovMm.length !== 2 || !spec.fovMm.every(positive)) return fail("fovMm must be 2 positive numbers");
  if (spec.pixelSpacingMm !== undefined && !positive(spec.pixelSpacingMm)) return fail("pixelSpacingMm must be positive");
  const s = spec.slab;
  if (s) {
    if (!Number.isInteger(s.numSlices) || s.numSlices < 1) return fail("slab.numSlices must be a positive integer");
    if (!positive(s.thicknessMm)) return fail("slab.thicknessMm must be positive");
    if (!Number.isFinite(s.gapMm) || !(s.thicknessMm + s.gapMm > 0)) return fail("slab.gapMm must keep thicknessMm + gapMm positive");
    if (!MODES.includes(s.mode)) return fail(`slab.mode must be one of ${MODES.join(" / ")}`);
  }
  if (spec.interpolation !== undefined && spec.interpolation !== "linear" && spec.interpolation !== "nearest") {
    return fail("interpolation must be linear or nearest");
  }
  return { ok: true, plane: made.plane };
}

/** 傾いた撮像の格子（斜交）でも正しい、患者座標の値の読み出し。格子の外は NaN。 */
function worldSampler(vol: PluginVolume, interpolation: "linear" | "nearest"): (w: Vec3) => number {
  const reg = toRegVolume(vol);
  const m = reg.worldToIndex;
  const snap = (v: number, n: number) => (v < 0 && v > -EDGE ? 0 : v > n - 1 && v < n - 1 + EDGE ? n - 1 : v);
  const [nx, ny, nz] = reg.dims;
  return (w) => {
    let i = snap(m[0] * w[0] + m[1] * w[1] + m[2] * w[2] + m[3], nx);
    let j = snap(m[4] * w[0] + m[5] * w[1] + m[6] * w[2] + m[7], ny);
    let k = snap(m[8] * w[0] + m[9] * w[1] + m[10] * w[2] + m[11], nz);
    if (interpolation === "nearest") {
      if (i < 0 || j < 0 || k < 0 || i > nx - 1 || j > ny - 1 || k > nz - 1) return NaN;
      i = Math.round(i);
      j = Math.round(j);
      k = Math.round(k);
    }
    return sampleTrilinear(reg, i, j, k);
  };
}

/** 読み込んだ体積から断面の体積を作る（純関数）。 */
export function resliceVolume(
  vol: PluginVolume,
  spec: PluginResliceSpec,
  plane: LpsPlane,
  onProgress?: (fraction: number) => void,
): PluginVolume | { error: string } {
  const spacing = spec.pixelSpacingMm ?? Math.min(vol.spacing[0], vol.spacing[1]);
  const voxel = Math.min(...vol.spacing);
  const slab = spec.slab ?? { numSlices: 1, thicknessMm: voxel, gapMm: 0, mode: "SLICECUT" as const };
  const count = Math.round(spec.fovMm[0] / spacing) * Math.round(spec.fovMm[1] / spacing) * slab.numSlices;
  if (!(count > 0) || count > MAX_VOXELS) return { error: `the output would have ${count} voxels (allowed: 1 to ${MAX_VOXELS})` };

  const n = plane.normal;
  const r = plane.rowDir!;
  const colDir: Vec3 = [n[1] * r[2] - n[2] * r[1], n[2] * r[0] - n[0] * r[2], n[0] * r[1] - n[1] * r[0]];
  const grid = planeFromGeometry(
    { center: plane.origin, rowDir: r, colDir, normal: n },
    spec.fovMm[0], spec.fovMm[1], spacing, spacing,
  );
  const source: ResliceVolume = { data: vol.data, dimensions: vol.dims, spacing: vol.spacing, origin: vol.ipp, direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const reslicer = createReslicer(
    source,
    grid,
    { numSlices: slab.numSlices, thickness: slab.thicknessMm, gap: slab.gapMm, mode: slab.mode },
    worldSampler(vol, spec.interpolation ?? "linear"),
  );
  const len = reslicer.cols * reslicer.rows;
  const data = new Float32Array(len * reslicer.numSlices);
  for (let s = 0; s < reslicer.numSlices; s++) {
    data.set(reslicer.sliceAt(s), s * len);
    onProgress?.((s + 1) / reslicer.numSlices);
  }
  const ipp = reslicer.imagePositionPatientAt(0);
  const step = reslicer.spacingBetweenSlices;
  const sliceStep: Vec3 = [n[0] * step, n[1] * step, n[2] * step];
  // 列・行・スライスの番号 → 患者座標（行優先の 4×4）と、その逆。軸は直交しているので内積で解ける。
  const indexToWorld = [
    r[0] * spacing, colDir[0] * spacing, sliceStep[0], ipp[0],
    r[1] * spacing, colDir[1] * spacing, sliceStep[1], ipp[1],
    r[2] * spacing, colDir[2] * spacing, sliceStep[2], ipp[2],
    0, 0, 0, 1,
  ];
  const inverseRow = (axis: Vec3, length: number) => [
    axis[0] / length, axis[1] / length, axis[2] / length,
    -(axis[0] * ipp[0] + axis[1] * ipp[1] + axis[2] * ipp[2]) / length,
  ];
  return {
    ...vol,
    data,
    dims: [reslicer.cols, reslicer.rows, reslicer.numSlices],
    spacing: [spacing, spacing, step],
    indexToWorld,
    worldToIndex: [...inverseRow(r, spacing), ...inverseRow(colDir, spacing), ...inverseRow(n, step), 0, 0, 0, 1],
    ipp,
    iop: [...reslicer.imageOrientationPatient],
    sliceStep,
    sliceThickness: slab.thicknessMm,
  };
}

async function loadAndReslice(deps: ResliceDeps, spec: PluginResliceSpec, onProgress?: (fraction: number) => void) {
  const checked = validateReslice(spec);
  if (!checked.ok) return { error: checked.error };
  if (!deps.isOpen(spec.source.seriesUid)) return { error: "the source series is not open in the viewer" };
  const vol = await deps.load(spec.source);
  if (!vol) return { error: "the source series could not be read as a volume" };
  const out = resliceVolume(vol, spec, checked.plane, onProgress);
  return "error" in out ? out : { volume: out, source: vol, plane: checked.plane };
}

export async function reslicePluginVolume(
  deps: ResliceDeps,
  spec: PluginResliceSpec,
  onProgress?: (fraction: number) => void,
): Promise<PluginVolume | { error: string }> {
  try {
    const out = await loadAndReslice(deps, spec, onProgress);
    return "error" in out ? { error: out.error } : out.volume;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

const mm = (v: readonly number[]) => v.map((x) => Number(x.toFixed(3))).join(", ");

export async function savePluginReslice(
  deps: ResliceDeps,
  save: (req: PluginVolumeSeriesRequest) => Promise<PluginVolumeSeriesResult>,
  spec: PluginResliceSaveRequest,
): Promise<PluginVolumeSeriesResult> {
  try {
    if ((await deps.mode()) === "web") return { ok: false, error: "desktop-only" };
    const out = await loadAndReslice(deps, spec);
    if ("error" in out) return { ok: false, error: out.error };
    const { volume, source, plane } = out;
    // 保存するのはモダリティ値。校正（SUV など）が掛かった体積は割り戻し、単位は元の画像のもの。
    const origin = modalityOriginOf(source);
    if (!origin) return { ok: false, error: "the unit of the source series is unknown to the application" };
    const data = origin.scale === 1 ? volume.data : volume.data.map((v) => v / origin.scale);
    return await save({
      reference: { studyUid: source.studyUid, seriesUid: source.seriesUid },
      sameFrameOfReference: true,
      grid: { dims: volume.dims, spacing: volume.spacing, ipp: volume.ipp, iop: volume.iop, sliceStep: volume.sliceStep },
      data,
      unit: origin.unit || undefined,
      background: spec.background,
      seriesDescription: spec.seriesDescription?.trim() || "Reslice",
      derivationDescription: `Oblique reslice: origin (${mm(plane.origin)}) mm, normal (${mm(plane.normal)}), ` +
        `${spec.slab?.mode ?? "SLICECUT"} ${Number((volume.sliceThickness ?? 0).toFixed(3))} mm`,
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
