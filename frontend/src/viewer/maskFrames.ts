/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * フレーム配列（{sopInstanceUid, imagePositionPatient, mask(0/1 Base64)} の集合）から
 * Cornerstone labelmap（Mask）を再構築する共通処理。DICOM SEG インポート（`segImport.ts`）と、
 * 将来のウィンドウ間マスク同期（`fw/mask-driven-pipelines-gap-analysis.md` 課題#1/#2, 同課題#8）の
 * 両方が同じ配線（フレーム→スライス対応→labelmap 書き込み）を共有するための土台。
 */
import { cache, imageLoader, metaData, getRenderingEngines } from "@cornerstonejs/core";
import { segmentation as csSeg, Enums as csToolsEnums } from "@cornerstonejs/tools";
import { scopeBaseOf } from "./phaseRoi";
import { getViewerContext } from "./viewerContext";
import { setRoiMaskMeta, getRoiMaskMeta, getMaskSegments } from "./roiMaskStore";
import { worldToVoxel, type LabelVolume, type VolumeGeom } from "./labelVolume";
import { segmentRoiLabel, selectSegmentIndices } from "./maskBridgeCore";
import { maskMeshVolumeOf } from "./maskVolume";
import { buildSopFrameIndex, emptyRejectCounts, ippToleranceMm, placeSegFrame, type SegRejectCounts } from "./segFramePlacement";
import { frameNumberOfImageId } from "./imageId";
import { sopOfImageId } from "./sopOfImageId";
import { phasePlaneSets } from "./maskPhases";
import { phaseOfImage, sameStack } from "./phaseStacks";
import { gridIndexOfRef } from "./depthVolume";
import { imagePlaneGrid, planeDistanceMm, regridPlane, relateGrids, sameSpaceAllows, segPlaneGrid, type GridRelation, type PlaneGrid, type RegridInfo } from "./segRegrid";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;
type V3 = [number, number, number];

const LABELMAP = csToolsEnums.SegmentationRepresentations.Labelmap;
let seq = 0;

/** フレーム 1 枚（インポート/同期の共通入力形）。 */
export interface MaskFrameSource {
  referencedSopInstanceUid: string | null;
  /** 参照元を共有の欄から取った（DICOM SEG の取り込みだけが持つ）。 */
  sharedReference?: boolean;
  imagePositionPatient: V3 | null;
  /**
   * 参照元が複数フレームの画像のときのフレーム番号（1 始まり。DICOM SEG の ReferencedFrameNumber）。
   * 1 フレームの画像と、番号を持たない保存・SEG では無い。
   */
  referencedFrameNumbers?: number[] | null;
  /** 面の向きと画素間隔 [行, 列]（DICOM SEG の取り込みだけが持つ）。表示中の格子と違えばそろえ直す。 */
  imageOrientationPatient?: number[] | null;
  pixelSpacing?: number[] | null;
  /** 時相の番号（1 始まり。DICOM SEG の Temporal Position Index。取り込みだけが持つ）。 */
  temporalPositionIndex?: number | null;
  /** rows*columns の 0/1 バイト列（行優先）を Base64 エンコードした文字列。 */
  mask: string;
}
/** セグメント 1 つ分（複数フレームを持つ）。 */
export interface MaskSegmentSource {
  number: number;
  label: string;
  color: [number, number, number] | null;
  description?: string | null;
  frames: MaskFrameSource[];
}
export interface MaskFramesInput {
  rows: number;
  columns: number;
  segments: MaskSegmentSource[];
  /** 面の Frame of Reference UID（DICOM SEG の取り込みだけが持つ）。 */
  frameOfReferenceUid?: string | null;
  /**
   * 2D 側で求めた体積（mm³。スライスごとの輪郭の角柱。2D の Σ³ と同じ値）。ウィンドウ間の受け渡しだけが持つ。
   * 間隔が不明なら無い。`depthSource` があるときは、体積を出せなくても 3D 側で再計算しない合図になる。
   */
  volumeMm3?: number;
  depthSource?: "ipp" | "sbs" | "thickness" | "unknown";
}

/** 表示中の base ビューポート（source 画像を持つもの）を探す。無ければ null。 */
export function firstBaseViewport(): AnyObj | null {
  let fallback: AnyObj | null = null;
  for (const e of getRenderingEngines() ?? []) {
    for (const vp of (e as AnyObj)?.getViewports?.() ?? []) {
      const ids = (vp as AnyObj).getImageIds?.() as string[] | undefined;
      if (!ids?.length) continue;
      if (getViewerContext((vp as AnyObj).id)) return vp;
      fallback ??= vp;
    }
  }
  return fallback;
}

export { sopOfImageId };

function planeMeta(imageId: string): AnyObj {
  return (metaData.get("imagePlaneModule", imageId) as AnyObj) ?? {};
}


function base64ToU8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * フレーム配列群を、表示中ビューポートの source スタックに対応した新規 Mask（labelmap）として書き込む。
 * rows/columns が現在シリーズと不一致（別シリーズ由来など）、または前景ゼロなら null。
 * strict（DICOM SEG の取り込み）では、向き・行列数・画素間隔が違う面を患者座標でそろえ直す（`segRegrid`）。
 */
export async function importMaskFrames(
  vp: AnyObj,
  input: MaskFramesInput,
  label: string,
  onProgress?: (frac: number) => void,
  /**
   * true: DICOM SEG の取り込み（フレームの位置が表示中シリーズと合わなければ載せない。`segFramePlacement`）。
   * false（既定）: 保存済みマスクの復元（従来どおり寛容な対応づけ）。
   */
  strict = false,
  /**
   * 時相のあるシリーズ: `stack` は書く先の時相の並び（省略時は表示中の並び）、`into` は別の時相を書き足すマスク。
   */
  { stack, into }: { stack?: ReadonlyArray<string>; into?: { segmentationId: string; labelmapIds: string[] } } = {},
): Promise<{ segmentationId: string; segmentCount: number; rejected: SegRejectCounts; regrid?: RegridInfo; offset?: [number, number] } | null> {
  const shown = vp.getImageIds() as string[];
  const imageIds = stack ? [...stack] : shown;
  if (!imageIds.length || !input.segments.length) return null;
  const rejected = emptyRejectCounts();

  const pm0 = planeMeta(imageIds[0]);
  const sizeDiffers = !!pm0.rows && (Number(pm0.rows) !== input.rows || Number(pm0.columns) !== input.columns);
  if (sizeDiffers && !strict) return null; // 解像度不一致（別シリーズ由来の保存など）
  const tolMm = ippToleranceMm(pm0.rowPixelSpacing, pm0.columnPixelSpacing);
  const ippOfZ = (z: number): V3 | null => {
    const p = planeMeta(imageIds[z]).imagePositionPatient as V3 | undefined;
    return p && p.length >= 3 && p.every((n) => Number.isFinite(n)) ? p : null;
  };

  await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id).catch(() => null)));
  const labelmapIds = into?.labelmapIds ?? imageLoader.createAndCacheDerivedLabelmapImages(imageIds).map((d) => d.imageId);
  const sopIndex = buildSopFrameIndex(imageIds.map((id) => ({ sop: sopOfImageId(id), frameNumber: frameNumberOfImageId(id) })));
  const frameSize = input.rows * input.columns;
  const imageGrids = new Map<number, PlaneGrid | null>();
  const imageGridOf = (z: number): PlaneGrid | null => {
    let g = imageGrids.get(z);
    if (g === undefined) imageGrids.set(z, (g = imagePlaneGrid(planeMeta(imageIds[z]))));
    return g;
  };
  let regrid: RegridInfo | undefined;
  let offset: [number, number] | undefined;

  const segmentationId = into?.segmentationId ?? `graphy-maskimport-${++seq}`;
  if (!into) {
    csSeg.addSegmentations([
      { segmentationId, representation: { type: LABELMAP, data: { imageIds: labelmapIds } } },
    ]);
    try {
      csSeg.addLabelmapRepresentationToViewport(vp.id, [{ segmentationId, type: LABELMAP }]);
    } catch {
      /* ignore */
    }
  }
  // 表示していない時相の並びに書いたマスクは、書き終えたらこのタイルから外す（塗り先にしない）
  const detach = () => {
    if (!into && !sameStack(imageIds, shown)) {
      try {
        csSeg.removeSegmentationRepresentations(vp.id, { segmentationId });
      } catch {
        /* ignore */
      }
    }
  };

  const segIndices: number[] = [];
  const modifiedByZ = new Map<number, Set<number>>();
  const descByIdx: Record<string, string> = {};
  const nameByIdx: Record<string, string> = {};
  for (const [segNo, seg] of input.segments.entries()) {
    const segIndex = seg.number > 0 ? seg.number : segIndices.length + 1;
    segIndices.push(segIndex);
    if (seg.description) descByIdx[String(segIndex)] = seg.description;
    if (seg.label) nameByIdx[String(segIndex)] = seg.label;
    for (const fr of seg.frames) {
      // 格子の向き・大きさ・間隔が表示中の画像と違うか。比べる相手は、参照元（無ければ全スライス）のうち面がいちばん近い 1 枚
      const segGrid = strict ? segPlaneGrid(fr, input.rows, input.columns) : null;
      let shape: GridRelation | null = null;
      const refFrames = fr.referencedSopInstanceUid ? sopIndex.get(fr.referencedSopInstanceUid) : undefined;
      if (segGrid) {
        let nearest: PlaneGrid | null = null;
        let distance = Infinity;
        for (const z of refFrames ? refFrames.values() : imageIds.keys()) {
          const g = imageGridOf(z);
          const d = g ? planeDistanceMm(segGrid.ipp, g) : Infinity;
          if (g && d < distance) {
            nearest = g;
            distance = d;
          }
        }
        if (nearest) shape = relateGrids(segGrid, nearest, tolMm);
      }
      const regridded = shape !== null && shape.kind !== "same";
      if (!regridded && sizeDiffers) {
        rejected.sizeMismatch = 1;
        continue;
      }
      let fits: ((z: number) => boolean) | undefined;
      // 参照元が表示中に無い面は、格子を比べる前に「別のシリーズ」として断る（placeSegFrame）
      if (regridded && segGrid && shape && !(fr.referencedSopInstanceUid && !refFrames)) {
        const space = (z: number) =>
          sameSpaceAllows(shape.kind !== "same" && shape.needsSameSpace, input.frameOfReferenceUid, planeMeta(imageIds[z]).frameOfReferenceUID);
        const firstZ = refFrames ? refFrames.values().next().value! : 0;
        if (shape.kind === "reject" && shape.why === "oblique") {
          rejected.oblique++;
          continue;
        }
        if (!space(firstZ)) {
          rejected[isShifted(shape) ? "shiftOtherSpace" : "otherSpace"]++;
          continue;
        }
        if (shape.kind === "reject") {
          // ここに来るのは画素の升目のずれだけ（斜めは上で断った）
          rejected.notInteger++;
          if (shape.why === "position") offset ??= shape.offset;
          continue;
        }
        fits = (z) => {
          const g = imageGridOf(z);
          return !!g && planeDistanceMm(segGrid.ipp, g) <= tolMm && space(z) && relateGrids(segGrid, g, tolMm).kind === "map";
        };
      }
      // 1 つの面が複数のフレームを参照していれば、そのすべてに載せる
      const zs = new Set<number>();
      let why: keyof SegRejectCounts | undefined;
      for (const n of fr.referencedFrameNumbers?.length ? fr.referencedFrameNumbers : [null]) {
        const placed = placeSegFrame(fr.referencedSopInstanceUid, fr.imagePositionPatient, sopIndex, ippOfZ, imageIds.length, tolMm, strict, n, fits);
        if ("reject" in placed) why ??= placed.reject;
        else zs.add(placed.z);
      }
      if (!zs.size) {
        if (why) rejected[why]++;
        continue;
      }
      const source = base64ToU8(fr.mask);
      if (source.length !== frameSize) continue;
      let dropped: "outside" | "vanished" | undefined;
      let written = false;
      for (const z of zs) {
        const vm = (cache.getImage(labelmapIds[z]) as AnyObj | undefined)?.voxelManager;
        if (!vm) continue;
        let plane = source;
        if (regridded && segGrid) {
          const g = imageGridOf(z)!;
          const rel = relateGrids(segGrid, g, tolMm);
          if (rel.kind !== "map") continue;
          const out = regridPlane(source, segGrid, g, rel.map);
          if (out.outside || out.empty) {
            // 欠けた塗りは作らない（塗りが空の面は数えない）
            if (source.some((v) => v !== 0)) dropped ??= out.outside ? "outside" : "vanished";
            continue;
          }
          plane = out.plane;
          written = true;
          regrid ??= rel.info;
        }
        let touched = false;
        for (let i = 0; i < plane.length; i++) {
          if (plane[i] !== 0) {
            vm.setAtIndex(i, segIndex);
            touched = true;
          }
        }
        if (touched) {
          if (!modifiedByZ.has(segIndex)) modifiedByZ.set(segIndex, new Set());
          modifiedByZ.get(segIndex)!.add(z);
        }
      }
      if (dropped && !written) rejected[dropped]++;
    }
    if (seg.color) {
      try {
        (csSeg.config.color as AnyObj).setSegmentIndexColor(vp.id, segmentationId, segIndex, [...seg.color, 255]);
      } catch {
        /* ignore */
      }
    }
    onProgress?.((segNo + 1) / input.segments.length);
  }

  if (modifiedByZ.size === 0) {
    if (!into) {
      try {
        (csSeg.state as AnyObj).removeSegmentation?.(segmentationId);
      } catch {
        /* ignore */
      }
    }
    return strict ? { segmentationId: "", segmentCount: 0, rejected, ...(offset ? { offset } : {}) } : null;
  }

  for (const [segIndex, zs] of modifiedByZ) {
    try {
      csSeg.triggerSegmentationEvents.triggerSegmentationDataModified(segmentationId, [...zs], segIndex);
    } catch {
      /* ignore */
    }
  }
  detach();

  if (into) {
    const cur = getRoiMaskMeta(segmentationId);
    const segments = [...new Set([...getMaskSegments(segmentationId), ...segIndices])].sort((a, b) => a - b);
    setRoiMaskMeta(segmentationId, {
      segments,
      ...(Object.keys(nameByIdx).length ? { segmentLabels: { ...nameByIdx, ...cur?.segmentLabels } } : {}),
      ...(Object.keys(descByIdx).length ? { custom: { ...descByIdx, ...cur?.custom } } : {}),
      ...(regrid && !cur?.regrid ? { regrid } : {}),
    });
    return { segmentationId, segmentCount: segIndices.length, rejected, ...(regrid ? { regrid } : {}), ...(offset ? { offset } : {}) };
  }

  const ctx = getViewerContext(vp.id);
  const meta: AnyObj = { segments: segIndices, label };
  if (ctx) {
    const sc = { ...scopeBaseOf(ctx), t: phaseOfImage(imageIds[0])?.t ?? scopeBaseOf(ctx).t, z: "all" as const, c: ctx.c };
    Object.assign(meta, { patientKey: ctx.patientKey, seriesLabel: ctx.seriesLabel, scope: sc, origin: sc });
  }
  if (Object.keys(descByIdx).length) meta.custom = descByIdx;
  if (Object.keys(nameByIdx).length) meta.segmentLabels = nameByIdx;
  if (regrid) meta.regrid = regrid;
  setRoiMaskMeta(segmentationId, meta);

  return { segmentationId, segmentCount: segIndices.length, rejected, ...(regrid ? { regrid } : {}), ...(offset ? { offset } : {}) };
}

/** 位置だけがずれた面（大きさ・向き・画素間隔の違いではなく、原点のずれ）。 */
function isShifted(shape: GridRelation): boolean {
  return shape.kind === "map" ? !!shape.info.shift : shape.kind === "reject" && shape.why === "position" && shape.shifted;
}

/** ラベルの volume（H65）。格子はプラグインが `loadVolume` で受け取ったもの。 */
export interface LabelVolumeInput {
  /** [nx, ny, nz]。nx = columns・ny = rows。 */
  dims: [number, number, number];
  /** 先頭スライスの IPP と、スライスが 1 進むときの移動（mm）。 */
  ipp: V3;
  sliceStep: V3;
  /** z-major・1 ボクセル 1 値（0 は背景）。 */
  data: Uint8Array | Uint16Array;
  table: { value: number; label: string; color?: [number, number, number] | null; description?: string | null }[];
}

/**
 * 格子の k 枚目 → 表示中スタックの z。IPP が 0.5 mm 以内で一致しなければ null（1 枚ずれた結果を黙って出さない）。
 * 純関数（テストしやすいように、スタックの IPP の配列を受ける）。
 */
export function mapGridToStack(
  grid: { dims: [number, number, number]; ipp: V3; sliceStep: V3 },
  stackIpps: (V3 | undefined)[],
  tolMm = 0.5,
): number[] | null {
  const out: number[] = [];
  const used = new Set<number>();
  for (let k = 0; k < grid.dims[2]; k++) {
    const p: V3 = [grid.ipp[0] + k * grid.sliceStep[0], grid.ipp[1] + k * grid.sliceStep[1], grid.ipp[2] + k * grid.sliceStep[2]];
    let best = -1;
    let bestD = Infinity;
    stackIpps.forEach((q, z) => {
      if (!q) return;
      const d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
      if (d < bestD) { bestD = d; best = z; }
    });
    if (best < 0 || bestD > tolMm || used.has(best)) return null;
    used.add(best);
    out.push(best);
  }
  return out;
}

/**
 * ラベルの volume を、表示中スタックの新しい Mask（labelmap）として書き込む（H65）。
 * 表にある値だけを、前景のあるものから 1..n のセグメントにする（n は 255 まで）。名前は ROI マネージャの札に出る。
 */
export async function importLabelVolume(
  vp: AnyObj,
  input: LabelVolumeInput,
  label: string,
): Promise<{ segmentationId: string; segmentCount: number } | { error: string }> {
  const imageIds = vp.getImageIds() as string[];
  if (!imageIds.length) return { error: "no images in the viewport" };
  const [nx, ny, nz] = input.dims;
  const frameSize = nx * ny;
  if (input.data.length !== frameSize * nz) return { error: `data length ${input.data.length} does not match ${nx}x${ny}x${nz}` };
  const pm0 = planeMeta(imageIds[0]);
  if (pm0.rows && (Number(pm0.rows) !== ny || Number(pm0.columns) !== nx)) {
    return { error: `grid ${nx}x${ny} does not match the series (${pm0.columns}x${pm0.rows})` };
  }
  await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id).catch(() => null)));
  const stackIpps = imageIds.map((id) => {
    const q = planeMeta(id).imagePositionPatient as V3 | undefined;
    return q ? ([Number(q[0]), Number(q[1]), Number(q[2])] as V3) : undefined;
  });
  const zOf = mapGridToStack(input, stackIpps);
  if (!zOf) return { error: "grid-mismatch: the slices do not line up with the series" };

  // 表の値 → 出現数（前景の無いラベルはセグメントにしない）
  const tableIdx = new Map<number, number>();
  input.table.forEach((t, i) => tableIdx.set(t.value, i));
  const counts = input.table.map(() => 0);
  for (let i = 0; i < input.data.length; i++) {
    const v = input.data[i];
    if (v === 0) continue;
    const ti = tableIdx.get(v);
    if (ti !== undefined) counts[ti]++;
  }
  const present = input.table.map((t, i) => ({ t, i })).filter((x) => counts[x.i] > 0);
  if (present.length === 0) return { error: "no labels with foreground" };
  if (present.length > 255) return { error: `too many labels (${present.length} > 255)` };
  const segOfValue = new Map<number, number>();
  present.forEach((x, j) => segOfValue.set(x.t.value, j + 1));

  const derived = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  const labelmapIds = derived.map((d) => d.imageId);
  const segmentationId = `graphy-labelvolume-${++seq}`;
  csSeg.addSegmentations([{ segmentationId, representation: { type: LABELMAP, data: { imageIds: labelmapIds } } }]);
  try {
    csSeg.addLabelmapRepresentationToViewport(vp.id, [{ segmentationId, type: LABELMAP }]);
  } catch {
    /* ignore */
  }
  const modified = new Map<number, Set<number>>();
  for (let k = 0; k < nz; k++) {
    const vm = (cache.getImage(labelmapIds[zOf[k]]) as AnyObj | undefined)?.voxelManager;
    if (!vm) continue;
    const off = k * frameSize;
    for (let i = 0; i < frameSize; i++) {
      const v = input.data[off + i];
      if (v === 0) continue;
      const si = segOfValue.get(v);
      if (si === undefined) continue;
      vm.setAtIndex(i, si);
      if (!modified.has(si)) modified.set(si, new Set());
      modified.get(si)!.add(zOf[k]);
    }
  }
  const names: Record<string, string> = {};
  const descs: Record<string, string> = {};
  present.forEach((x, j) => {
    const si = j + 1;
    names[String(si)] = x.t.label;
    if (x.t.description) descs[String(si)] = x.t.description;
    if (x.t.color) {
      try {
        (csSeg.config.color as AnyObj).setSegmentIndexColor(vp.id, segmentationId, si, [...x.t.color, 255]);
      } catch {
        /* ignore */
      }
    }
  });
  for (const [si, zs] of modified) {
    try {
      csSeg.triggerSegmentationEvents.triggerSegmentationDataModified(segmentationId, [...zs], si);
    } catch {
      /* ignore */
    }
  }
  const ctx = getViewerContext(vp.id);
  const meta: AnyObj = { segments: present.map((_, j) => j + 1), label, segmentLabels: names };
  if (ctx) {
    const sc = { ...scopeBaseOf(ctx), z: "all" as const, c: ctx.c };
    Object.assign(meta, { patientKey: ctx.patientKey, seriesLabel: ctx.seriesLabel, scope: sc, origin: sc });
  }
  if (Object.keys(descs).length) meta.custom = descs;
  setRoiMaskMeta(segmentationId, meta);
  return { segmentationId, segmentCount: present.length };
}

function u8ToBase64(u8: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    bin += String.fromCharCode.apply(null, Array.from(u8.subarray(i, i + chunk)));
  }
  return btoa(bin);
}

/**
 * マスクの元画像が全スライスとも患者位置を持つか。持たないスライスの塗りは {@link extractMaskFrames} に出ないので、
 * 抽出が空でも「前景が無い」とは言えない。
 */
export function maskSlicesHavePositions(segmentationId: string): boolean {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const labelmapIds = (csSeg as any).getLabelmapImageIds?.(segmentationId) as string[] | undefined;
  return !!labelmapIds?.length && labelmapIds.every((lm) => {
    const src = (cache.getImage(lm) as AnyObj | undefined)?.referencedImageId;
    return !!src && !!planeMeta(src).imagePositionPatient;
  });
}

/**
 * 既存の Mask（segmentationId）を `MaskFramesInput` 形へ抽出する（`importMaskFrames` の逆）。
 * ウィンドウ間マスク同期（`maskBridge.ts`）が、他ウィンドウへ渡すフレームデータを組み立てるのに使う。
 * 幾何が引けない（source imageId が cache に無い）スライスはスキップ。
 */
export function extractMaskFrames(
  segmentationId: string,
  onlySegment?: number,
  /** 時相ごとの塗りの、表示していない時相の分。省略時は表示中の並び。 */
  planes?: { labelmapIds: ReadonlyArray<string>; sourceIds: ReadonlyArray<string> },
): MaskFramesInput | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const labelmapIds = planes?.labelmapIds ?? ((csSeg as any).getLabelmapImageIds?.(segmentationId) as string[] | undefined);
  if (!labelmapIds?.length) return null;
  const srcIds: (string | undefined)[] = labelmapIds.map(
    (lm, z) => planes?.sourceIds[z] ?? (cache.getImage(lm) as AnyObj | undefined)?.referencedImageId,
  );

  let rows = 0;
  let cols = 0;
  const ippByZ: (V3 | undefined)[] = new Array(labelmapIds.length);
  const sopByZ: (string | undefined)[] = new Array(labelmapIds.length);
  const frameNumberByZ: (number | null)[] = new Array(labelmapIds.length).fill(null);
  for (let z = 0; z < labelmapIds.length; z++) {
    const src = srcIds[z];
    if (!src) continue;
    const pm = planeMeta(src);
    if (!rows && pm.rows) {
      rows = Number(pm.rows);
      cols = Number(pm.columns);
    }
    const ipp = pm.imagePositionPatient as V3 | undefined;
    if (ipp) ippByZ[z] = [Number(ipp[0]), Number(ipp[1]), Number(ipp[2])];
    sopByZ[z] = sopOfImageId(src) ?? undefined;
    frameNumberByZ[z] = frameNumberOfImageId(src);
  }
  if (!rows || !cols) return null;
  const frameSize = rows * cols;

  const segIndices = selectSegmentIndices(getMaskSegments(segmentationId), onlySegment);
  const single = getMaskSegments(segmentationId).length === 1;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vpIds = ((csSeg.state as any).getViewportIdsWithSegmentation?.(segmentationId) as string[] | undefined) ?? [];
  const vp0 = vpIds[0];
  const meta = getRoiMaskMeta(segmentationId);

  const segments: MaskSegmentSource[] = [];
  for (const segIndex of segIndices) {
    let color: [number, number, number] | null = null;
    try {
      if (vp0) {
        const c = (csSeg.config.color as AnyObj).getSegmentIndexColor(vp0, segmentationId, segIndex) as
          | number[]
          | undefined;
        if (c && c.length >= 3) color = [Math.round(c[0]), Math.round(c[1]), Math.round(c[2])];
      }
    } catch {
      /* ignore */
    }
    // ウィンドウ間同期は DICOM SEG ではない（Fusion の Z レイアウト整合制約が無い）ため、
    // segExport.ts の dense 出力と異なり、前景を持つスライスのみ完全に疎で送る
    // （多セグメント×多スライスのマスクで BroadcastChannel の転送量が肥大化するのを防ぐ）。
    const frames: MaskFrameSource[] = [];
    let any = false;
    for (let z = 0; z < labelmapIds.length; z++) {
      const ipp = ippByZ[z];
      const sop = sopByZ[z];
      const n = frameNumberByZ[z];
      // 患者位置の無いスライスは出さない。動画などは塗りがフレームごとに分かれないので、保存すると誤ったフレームに残る
      if (!ipp || !sop) continue;
      const vm = (cache.getImage(labelmapIds[z]) as AnyObj | undefined)?.voxelManager;
      if (!vm) continue;
      const plane = new Uint8Array(frameSize);
      let anyOnSlice = false;
      let data: ArrayLike<number> | undefined;
      try {
        data = vm.getScalarData?.() as ArrayLike<number> | undefined;
      } catch {
        /* ignore */
      }
      if (data && data.length >= frameSize) {
        for (let i = 0; i < frameSize; i++) if (data[i] === segIndex) { plane[i] = 1; anyOnSlice = true; }
      } else {
        for (let i = 0; i < frameSize; i++) if (vm.getAtIndex(i) === segIndex) { plane[i] = 1; anyOnSlice = true; }
      }
      if (!anyOnSlice) continue;
      any = true;
      frames.push({
        referencedSopInstanceUid: sop,
        imagePositionPatient: ipp,
        ...(n !== null ? { referencedFrameNumbers: [n] } : {}),
        mask: u8ToBase64(plane),
      });
    }
    if (!frames.length || !any) continue;
    const label = segmentRoiLabel(meta, segIndex, single);
    const description = meta?.custom?.[String(segIndex)] ?? null;
    segments.push({ number: segIndex, label, color, description, frames });
  }
  if (!segments.length) return null;
  const mv = maskMeshVolumeOf(segmentationId, onlySegment ?? undefined);
  return { rows, columns: cols, segments, ...(mv ? { volumeMm3: mv.volumeMm3, depthSource: mv.depthSource } : {}) };
}

/**
 * 保存する面。時相の範囲を持つ塗りは、持っている全時相の分（共有は 1 時相分）。ほかは {@link extractMaskFrames} と同じ。
 */
export function extractStoredMaskFrames(segmentationId: string): MaskFramesInput | null {
  const sets = phasePlaneSets(segmentationId);
  if (!sets) return extractMaskFrames(segmentationId);
  let out: MaskFramesInput | null = null;
  for (const set of sets) {
    const part = extractMaskFrames(segmentationId, undefined, set);
    if (!part) continue;
    if (!out) {
      out = part;
      continue;
    }
    for (const seg of part.segments) {
      const same = out.segments.find((s) => s.number === seg.number);
      if (same) same.frames.push(...seg.frames);
      else out.segments.push(seg);
    }
  }
  out?.segments.sort((a, b) => a.number - b.number);
  return out;
}

/** 体積の k 枚目の画素格子。`direction` は行順の 3×3 で、列が各軸の向き。 */
export function volumeSliceGrid(geom: VolumeGeom, k: number): PlaneGrid {
  const { origin: o, spacing: s, direction: d, dims } = geom;
  const dz = k * s[2];
  return {
    ipp: [o[0] + d[2]! * dz, o[1] + d[5]! * dz, o[2] + d[8]! * dz],
    xDir: [d[0]!, d[3]!, d[6]!],
    yDir: [d[1]!, d[4]!, d[7]!],
    rowSpacing: s[1],
    colSpacing: s[0],
    rows: dims[1],
    cols: dims[0],
  };
}

export interface VolumePlaceOptions {
  /** SOP → 体積の格子の番号（`depthVolume.sopGridIndexMap`。補間した面には SOP が当たらない）。あれば IPP より優先して、描かれている画像と同じ k に載せる。 */
  sopToK?: ReadonlyMap<string, number>;
  /** 体積の元画像の Frame of Reference UID（面の行列数・画素間隔が違うときの条件）。 */
  imageFrameOfReferenceUid?: string | null;
}

export interface FrameOnVolume {
  /** 体積の格子にそろえた 0/1 の平面と、その k。 */
  planes: { k: number; plane: Uint8Array }[];
  /** 載せられない理由（{@link importMaskFrames} と同じ）。 */
  reject?: keyof SegRejectCounts;
  regrid?: RegridInfo;
  /** `reject` が `notInteger` のときの、右・下へのずれ [画素]。 */
  offset?: [number, number];
}

/**
 * 面 1 枚を体積の格子へ当てる。向き・行列数・画素間隔が体積と同じ面は、位置の一致を見てそのまま載せる。
 * 違う面は患者座標でそろえ直し、当てられなければ理由を返す（2D の取り込みと同じ規則。`segRegrid`）。
 */
export function placeFrameOnVolume(
  fr: MaskFrameSource,
  input: Pick<MaskFramesInput, "rows" | "columns" | "frameOfReferenceUid">,
  geom: VolumeGeom,
  { sopToK, imageFrameOfReferenceUid }: VolumePlaceOptions = {},
): FrameOnVolume {
  const [nx, ny, nz] = geom.dims;
  const none = (reject?: keyof SegRejectCounts): FrameOnVolume => ({ planes: [], reject });
  const bySop = gridIndexOfRef(sopToK, fr.referencedSopInstanceUid, fr.referencedFrameNumbers);
  const tolMm = ippToleranceMm(geom.spacing[1], geom.spacing[0]);
  const segGrid = segPlaneGrid(fr, input.rows, input.columns);
  const distance = (k: number) => planeDistanceMm(segGrid!.ipp, volumeSliceGrid(geom, k));
  let shape: GridRelation | null = null;
  if (segGrid) {
    let near = bySop[0] ?? 0;
    if (!bySop.length) for (let k = 1; k < nz; k++) if (distance(k) < distance(near)) near = k;
    shape = relateGrids(segGrid, volumeSliceGrid(geom, near), tolMm);
  }
  const source = () => base64ToU8(fr.mask);

  if (!segGrid || !shape || shape.kind === "same") {
    if (nx !== input.columns || ny !== input.rows) return none("sizeMismatch");
    const idx = fr.imagePositionPatient ? worldToVoxel(geom, fr.imagePositionPatient) : null;
    // フレーム IPP は当該スライスの voxel(0,0) 実座標のはず。面内残差が大きければ幾何不一致とみなす。
    if (idx && (Math.abs(idx[0]) > 0.5 || Math.abs(idx[1]) > 0.5)) return none("positionMismatch");
    const ks = bySop.length ? bySop : idx ? [Math.round(idx[2])] : null;
    if (!ks) return none("noPosition");
    const plane = source();
    if (plane.length !== nx * ny) return none("sizeMismatch");
    return { planes: ks.filter((k) => k >= 0 && k < nz).map((k) => ({ k, plane })) };
  }

  const sop = fr.referencedSopInstanceUid;
  if (sop && sopToK?.size && !bySop.length && !sopToK.has(sop) && !gridIndexOfRef(sopToK, sop, [1]).length) return none("otherSeries");
  if (shape.kind === "reject" && shape.why === "oblique") return none("oblique");
  if (!sameSpaceAllows(shape.needsSameSpace, input.frameOfReferenceUid, imageFrameOfReferenceUid)) {
    return none(isShifted(shape) ? "shiftOtherSpace" : "otherSpace");
  }
  if (shape.kind === "reject") return { ...none("notInteger"), ...(shape.why === "position" ? { offset: shape.offset } : {}) };
  const fits = (k: number) => k >= 0 && k < nz && distance(k) <= tolMm && relateGrids(segGrid, volumeSliceGrid(geom, k), tolMm).kind === "map";
  const ks = bySop.length ? bySop.filter(fits) : [...Array(nz).keys()].filter(fits).slice(0, 1);
  if (!ks.length) return none("positionMismatch");
  const plane = source();
  if (plane.length !== input.rows * input.columns) return none("sizeMismatch");

  const out: FrameOnVolume = { planes: [] };
  for (const k of ks) {
    const slice = volumeSliceGrid(geom, k);
    const rel = relateGrids(segGrid, slice, tolMm);
    if (rel.kind !== "map") continue;
    const placed = regridPlane(plane, segGrid, slice, rel.map);
    if (placed.outside || placed.empty) {
      // 欠けた塗りは作らない（塗りが空の面は数えない）
      if (plane.some((v) => v !== 0)) out.reject ??= placed.outside ? "outside" : "vanished";
      continue;
    }
    out.planes.push({ k, plane: placed.plane });
    out.regrid = rel.info;
  }
  return out;
}

export interface VolumePlacement {
  /** 載せた前景が無ければ null。 */
  lv: LabelVolume | null;
  rejected: SegRejectCounts;
  regrid?: RegridInfo;
  offset?: [number, number];
}

/**
 * 時相の番号を持つ SEG は、同じ位置の面が時相の数だけ並ぶ。体積は 1 時相なので、体積の元画像を参照する面の時相
 * （参照で決まらなければ最初の時相）の面だけにする。番号が無い・1 種類なら、そのまま。
 */
export function framesOfOneTime<F extends MaskFrameSource>(frames: ReadonlyArray<F>, sopToK?: ReadonlyMap<string, number>): ReadonlyArray<F> {
  const times = new Set(frames.map((f) => f.temporalPositionIndex).filter((t): t is number => t != null));
  if (times.size < 2) return frames;
  const shown = frames.find((f) => gridIndexOfRef(sopToK, f.referencedSopInstanceUid, f.referencedFrameNumbers).length > 0);
  const time = shown?.temporalPositionIndex ?? Math.min(...times);
  return frames.filter((f) => f.temporalPositionIndex === time);
}

/**
 * フレーム配列群を、3D Viewer が表示中のボリューム幾何（`geom`）に対応した `LabelVolume` へ直接
 * 変換する（`importMaskFrames` の 2D スタック版に対する 3D 版）。3D Viewer は Cornerstone
 * の 2D stack viewport を持たないため、`scene3d.addRoiObject` が受け取れる実空間 labelmap を
 * 直接組み立てる（DICOM SEG の取り込みと、ウィンドウ間マスク同期 `maskBridge.ts` が使う）。
 */
export function placeMaskFrames(
  input: MaskFramesInput,
  geom: VolumeGeom,
  options: VolumePlaceOptions & { segmentIndex?: number } = {},
): VolumePlacement {
  const [nx, ny, nz] = geom.dims;
  const data = new Uint8Array(nx * ny * nz);
  const rejected = emptyRejectCounts();
  const { segmentIndex } = options;
  let regrid: RegridInfo | undefined;
  let offset: [number, number] | undefined;
  let any = false;
  for (const seg of input.segments) {
    const segIndex = seg.number > 0 ? seg.number : 1;
    if (segmentIndex != null && segIndex !== segmentIndex) continue;
    const writeValue = segmentIndex != null ? 1 : segIndex;
    for (const fr of framesOfOneTime(seg.frames, options.sopToK)) {
      const placed = placeFrameOnVolume(fr, input, geom, options);
      if (placed.reject === "sizeMismatch") rejected.sizeMismatch = 1;
      else if (placed.reject) rejected[placed.reject]++;
      regrid ??= placed.regrid;
      offset ??= placed.offset;
      for (const { k, plane } of placed.planes) {
        const base = k * nx * ny;
        for (let i = 0; i < plane.length; i++) {
          if (plane[i] !== 0) {
            data[base + i] = writeValue;
            any = true;
          }
        }
      }
    }
  }
  const voxelMm3 = geom.spacing[0] * geom.spacing[1] * geom.spacing[2];
  return { lv: any ? { geom, data, voxelMm3 } : null, rejected, ...(regrid ? { regrid } : {}), ...(offset ? { offset } : {}) };
}

/** {@link placeMaskFrames} の体積だけを返す。 */
export function framesToLabelVolume(
  input: MaskFramesInput,
  geom: VolumeGeom,
  segmentIndex?: number,
  sopToK?: ReadonlyMap<string, number>,
  imageFrameOfReferenceUid?: string | null,
): LabelVolume | null {
  return placeMaskFrames(input, geom, { segmentIndex, sopToK, imageFrameOfReferenceUid }).lv;
}
