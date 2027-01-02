/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * マスク（labelmap）→ DICOM SEG 書き出しリクエストの組み立て（frontend 側）。
 * 各 segment index の**非空スライス**を 0/1 平面にして Base64 化し、参照 source スライスの
 * SOPInstanceUID・IPP・幾何を metadata から解決して backend `/api/dicom/seg` へ送る。
 * 画素間隔・厚み・向き・行数と列数はスライスごとに読み、先頭と違うスライスのフレームにはその値を付ける。
 * 設計 `fw/dicom-seg-rtstruct-design.md` S1。
 */
import { HttpError } from "../http";
import { aiOriginOfCustom } from "./aiMaskOrigin";
import { BASELINE_KEY, recordEditsSinceConfirm } from "./aiMaskBaseline";
import { segSliceMeasures } from "./segSliceMeasures";
import { frameNumberOfImageId } from "./imageId";
import { phaseInfo, phasePlaneSets, phaseStacksOfMask, preparePlaneMetadata } from "./maskPhases";
import { ASPECT_ONLY_KEY } from "./pixelAspect";
import { planeSpacing } from "./volumeEligibility";
import { phaseOfImage } from "./phaseStacks";
import { cache, imageLoader, metaData } from "@cornerstonejs/core";
import { segmentation as csSeg } from "@cornerstonejs/tools";
import { getRoiMaskMeta, setRoiMaskMeta, getMaskSegments } from "./roiMaskStore";
import { maskVolumeStats } from "./roi3d";
import { exportDicomSeg, deleteSeries, type SegExportRequest, type SegExportSegment, type SegExportFrame, type SegExportResult } from "../api";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;
type V3 = [number, number, number];

/** 参照元スライス 1 枚の、SEG に書く幾何。 */
interface SliceGeometry {
  rows: number;
  cols: number;
  iop?: number[];
  ps: [number, number] | null; // [row, col]。記録が無ければ null（1 mm で埋めない）
  thickness: number | null;
  ipp?: V3;
  forUid?: string;
}

function sliceGeometry(imageId: string): SliceGeometry {
  const pm = planeMeta(imageId);
  const spacing = planeSpacing(pm, ASPECT_ONLY_KEY);
  const iop = pm.imageOrientationPatient as ArrayLike<unknown> | undefined;
  const ipp = pm.imagePositionPatient as V3 | undefined;
  const thickness = Number(pm.sliceThickness);
  return {
    rows: Number(pm.rows) || 0,
    cols: Number(pm.columns) || 0,
    iop: iop && iop.length >= 6 ? Array.from(iop, Number) : undefined,
    ps: spacing ? [spacing.row, spacing.col] : null,
    thickness: Number.isFinite(thickness) && thickness > 0 ? thickness : null,
    ipp: ipp ? [Number(ipp[0]), Number(ipp[1]), Number(ipp[2])] : undefined,
    forUid: pm.frameOfReferenceUID ?? undefined,
  };
}

/**
 * 全スライスの幾何を、画像を読んでから取る。読んでいないスライスの `imagePlaneModule` は、シリーズの先頭の値
 * （画素間隔が無ければ 1）で代用されるため。後の読み込みで前の画像が追い出されうるので、読んだ直後に取る。
 * 読めないスライスがあれば null。
 */
async function loadSliceGeometries(ids: ReadonlyArray<string | undefined>): Promise<(SliceGeometry | undefined)[] | null> {
  const out: (SliceGeometry | undefined)[] = new Array(ids.length).fill(undefined);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (next < ids.length && !failed) {
      const z = next++;
      const id = ids[z];
      if (!id) continue;
      try {
        await imageLoader.loadAndCacheImage(id);
        out[z] = sliceGeometry(id);
      } catch {
        failed = true;
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return failed ? null : out;
}

const sameValues = (a: ReadonlyArray<number>, b: ReadonlyArray<number>, tol: number) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

/** Uint8Array → Base64。 */
function u8ToBase64(u8: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    bin += String.fromCharCode.apply(null, Array.from(u8.subarray(i, i + chunk)));
  }
  return btoa(bin);
}

/** source imageId から SOPInstanceUID を得る（wadouri URL or metadata）。 */
function sopOf(imageId: string): string | null {
  const m = /\/instances\/([^/]+)\//.exec(imageId);
  if (m) return decodeURIComponent(m[1]);
  const sc = metaData.get("sopCommonModule", imageId) as { sopInstanceUID?: string } | undefined;
  return sc?.sopInstanceUID ?? null;
}

function planeMeta(imageId: string): AnyObj {
  return (metaData.get("imagePlaneModule", imageId) as AnyObj) ?? {};
}

/** {@link exportMaskAsSeg} の失敗理由。UI 側で分かりやすいメッセージを出し分けるのに使う。 */
export type SegExportFailReason =
  | "noMask" // labelmap が存在しない（マスク未作成/破棄済み）
  | "geometry" // source 画像の幾何（rows/cols/IOP）が解決できない
  | "noSpacing" // source 画像に画素間隔の記録が無い
  | "sizeMismatch" // source 画像の行数・列数がそろっていない（1 つの SEG にできない）
  | "scope" // study/series スコープが不明
  | "empty"; // 全 segment が前景ゼロ（マスクに何も描画されていない）

/** Label Map に書けない重なり（重なりがいちばん多い組の名前と画素数）。 */
export interface SegOverlap {
  first: string;
  second: string;
  pixels: number;
}

/** 書き出しの失敗が重なりなら、その内容。ほかの失敗は null。 */
export function segOverlapOf(e: unknown): SegOverlap | null {
  const d = e instanceof HttpError ? e.detail : null;
  return d?.code === "OVERLAP" ? { first: String(d.first), second: String(d.second), pixels: Number(d.pixels) } : null;
}

export type SegExportOutcome =
  | { ok: true; result: SegExportResult; replacedPrevious: boolean }
  | { ok: false; reason: SegExportFailReason; sizes?: [string, string] };

/** 閉じるまで残る窓で理由を出す失敗なら、その文の鍵と差し込む値。ほかは null。 */
export function segExportRefusal(res: Extract<SegExportOutcome, { ok: false }>): [string, Record<string, string>?] | null {
  if (res.reason === "noSpacing") return ["roiMgr.exportSegNoSpacing"];
  if (res.reason === "sizeMismatch" && res.sizes) return ["roiMgr.exportSegSizeMismatch", { a: res.sizes[0], b: res.sizes[1] }];
  return null;
}

/**
 * マスクを DICOM SEG として書き出す。
 *
 * 同じマスクを再度書き出すと、常に**新規シリーズ**を作る（DICOM の SOPInstanceUID 不変性のため
 * 同一 UID への上書きはしない）。ただし `opts.mode === "standalone"` のときは、直前にこのマスクを
 * 書き出した旧 SEG シリーズ（`roiMaskStore` の `lastSegExport` に記録）を新規作成の直後に削除し、
 * 実質的な「更新」として振る舞う（`replacedPrevious: true`）。web/デモは
 * `DbAdminService.deleteSeries` がローカル索引専用で no-op のため対象外（新シリーズは残り続ける。
 * デモは毎晩の自動リストアで結局消える）。
 */
export async function exportMaskAsSeg(
  segmentationId: string,
  opts: { mode?: string; format?: "BINARY" | "LABELMAP"; deflate?: boolean } = {},
): Promise<SegExportOutcome> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const labelmapIds = (csSeg as any).getLabelmapImageIds?.(segmentationId) as string[] | undefined;
  if (!labelmapIds?.length) return { ok: false, reason: "noMask" };

  // 書き出す面（ラベルマップと参照元の画像）。時相の範囲を持つ塗りは全時相の分を並べる（共有は全時相に同じ形）。
  const phase = phaseInfo(segmentationId);
  const stacks = phaseStacksOfMask(segmentationId);
  const planes: { lm?: string; src?: string; time?: number }[] = [];
  if (phase && stacks) {
    await preparePlaneMetadata(stacks.flat());
    const sets = phasePlaneSets(segmentationId)!;
    stacks.forEach((ids, t) => {
      const own = phase.mode === "shared" ? sets[0] : sets.find((s) => s.t === t);
      ids.forEach((src, z) => planes.push({ lm: own?.labelmapIds[z], src, time: t + 1 }));
    });
  } else {
    for (const lm of labelmapIds) {
      const src = (cache.getImage(lm) as AnyObj | undefined)?.referencedImageId as string | undefined;
      const at = phaseOfImage(src);
      planes.push({ lm, src, ...(at ? { time: at.t + 1 } : {}) });
    }
  }
  const srcIds = planes.map((p) => p.src);

  // 幾何はスライスごとに取る。共通の値（先頭のスライス）と違うスライスのフレームには、そのスライスの値を付ける。
  const geoms = await loadSliceGeometries(srcIds);
  if (!geoms) return { ok: false, reason: "geometry" };
  const present = geoms.filter((g): g is SliceGeometry => !!g);
  const first = present[0];
  if (!first || present.some((g) => !g.rows || !g.cols)) return { ok: false, reason: "geometry" };
  const sizes = [...new Set(present.map((g) => `${g.rows}×${g.cols}`))];
  if (sizes.length > 1) return { ok: false, reason: "sizeMismatch", sizes: [sizes[0], sizes[1]] };
  if (present.some((g) => !g.ps)) return { ok: false, reason: "noSpacing" };
  if (present.some((g) => !g.iop)) return { ok: false, reason: "geometry" };
  const { rows, cols, forUid } = first;
  const iop = first.iop!;
  const ps = first.ps!;

  const ippByZ: (V3 | undefined)[] = geoms.map((g) => g?.ipp);
  const sopByZ: (string | undefined)[] = srcIds.map((src) => (src ? sopOf(src) ?? undefined : undefined));
  const frameNumberByZ: (number | null)[] = srcIds.map((src) => (src ? frameNumberOfImageId(src) : null));

  // 厚み = source の公称スライス厚。間隔 = 一様なときだけ中心間距離（不等間隔・欠損では書かない）。
  const ippsOfOneStack = stacks && phase ? ippByZ.slice(0, stacks[0].length) : ippByZ;
  const measures = segSliceMeasures(ippsOfOneStack, iop, first.thickness);
  const thickness = measures.sliceThickness;
  // 向きの違うスライスが混ざると、法線に沿った 1 つの間隔が無い
  const oneOrientation = present.every((g) => sameValues(g.iop!, iop, 1e-4));
  const spacingBetweenSlices = oneOrientation ? measures.spacingBetweenSlices : 0;
  // 公称の厚みが無いスライスは、中心間距離の中央値（他のスライスの公称値を当てない）
  const derivedThickness = segSliceMeasures(ippsOfOneStack, iop, null).sliceThickness;
  const geometryByZ = geoms.map((g) => {
    if (!g) return undefined;
    const own = g.thickness ?? derivedThickness;
    return sameValues(g.iop!, iop, 0) && sameValues(g.ps!, ps, 0) && own === thickness
      ? undefined
      : { imageOrientationPatient: g.iop!, pixelSpacing: g.ps!, sliceThickness: own };
  });

  // study/series は作成時 scope から（fallback: metadata）。
  const meta = getRoiMaskMeta(segmentationId);
  const firstSrc = srcIds.find(Boolean);
  const gsm = firstSrc ? (metaData.get("generalSeriesModule", firstSrc) as AnyObj) ?? {} : {};
  const studyUid = meta?.scope?.studyUid ?? gsm.studyInstanceUID;
  const seriesUid = meta?.scope?.seriesUid ?? gsm.seriesInstanceUID;
  if (!studyUid || !seriesUid) return { ok: false, reason: "scope" };

  const frameSize = rows * cols;
  const segIndices = getMaskSegments(segmentationId);
  const vpIds = ((csSeg.state as AnyObj).getViewportIdsWithSegmentation?.(segmentationId) as string[] | undefined) ?? [];
  const vp0 = vpIds[0];

  const segments: SegExportSegment[] = [];
  for (const segIndex of segIndices) {
    // 色（アクティブ viewport の segment 色）。
    let color: [number, number, number] | null = null;
    try {
      if (vp0) {
        const c = (csSeg.config.color as AnyObj).getSegmentIndexColor(vp0, segmentationId, segIndex) as number[] | undefined;
        if (c && c.length >= 3) color = [Math.round(c[0]), Math.round(c[1]), Math.round(c[2])];
      }
    } catch { /* ignore */ }

    // dense: 幾何が解決できる全スライスをフレーム化（フレーム数=元シリーズのスライス数と1:1）。
    // Fusion 重ね合わせは SEG の ZCT レイアウト（`segLayoutIfApplicable` の nZ）が元シリーズと
    // 一致することに依存するため、フレーム数自体は減らせない（`fw/dicom-seg-rtstruct-design.md` §3.1'）。
    // ただし前景ゼロのスライスは平面バイト列を送らず空文字にする（backend が全 0 平面として扱う）。
    // 以前は空スライスも 262144 バイトの平面をまるごと Base64 化して送っており、多セグメント×多スライスの
    // マスク（SEG インポートで復元した実データの再エクスポート等）で数十〜100MB超の JSON になり、
    // ブラウザが送信し続けたまま応答が返らず「ボタンが押せなくなる」ように見える障害になっていた
    // （実機報告で発見）。前景を持つスライスのみ実データを送ることで、フレーム数は維持したまま
    // 転送量を実質的な前景スライス数に比例させる。
    const frames: SegExportFrame[] = [];
    let anyOverall = false;
    for (let z = 0; z < planes.length; z++) {
      const lm = planes[z].lm ? (cache.getImage(planes[z].lm!) as AnyObj | undefined) : undefined;
      const vm = lm?.voxelManager;
      const ipp = ippByZ[z];
      const sop = sopByZ[z];
      if (!ipp || !sop) continue; // 幾何が引けないスライスはスキップ（frame 化不可）
      let mask = "";
      if (vm) {
        const plane = new Uint8Array(frameSize);
        let anyOnSlice = false;
        let data: ArrayLike<number> | undefined;
        try { data = vm.getScalarData?.() as ArrayLike<number> | undefined; } catch { /* ignore */ }
        if (data && data.length >= frameSize) {
          for (let i = 0; i < frameSize; i++) if (data[i] === segIndex) { plane[i] = 1; anyOnSlice = true; }
        } else {
          for (let i = 0; i < frameSize; i++) if (vm.getAtIndex(i) === segIndex) { plane[i] = 1; anyOnSlice = true; }
        }
        if (anyOnSlice) {
          anyOverall = true;
          mask = u8ToBase64(plane);
        }
      }
      const n = frameNumberByZ[z];
      const time = planes[z].time;
      frames.push({
        sopInstanceUid: sop, imagePositionPatient: ipp, ...(n !== null ? { frameNumber: n } : {}),
        ...(time !== undefined ? { temporalPositionIndex: time } : {}), mask,
        ...(geometryByZ[z] ? { geometry: geometryByZ[z] } : {}),
      });
    }
    if (!frames.length || !anyOverall) continue; // 前景ゼロの segment は出さない
    const label = meta?.segmentLabels?.[String(segIndex)]
      ?? (segIndices.length > 1 ? `${meta?.label ?? "Mask"} #${segIndex}` : (meta?.label ?? `Segment ${segIndex}`));
    // Volumetry（体積計測）結果を SegmentDescription として書き込み、SEG 単体で持ち運べるようにする
    // （`fw/mask-driven-pipelines-gap-analysis.md` 課題#4。SEG インポート側で meta.custom へ復元）。
    // 時相ごとの塗りは時相で体積が違うので、表示中の時相の値を SEG の説明に書かない
    const vol = phase?.mode === "each" ? null : maskVolumeStats(segmentationId, segIndex);
    const description = vol
      ? `Volume: ${vol.volumeMl === undefined ? "n/a" : `${vol.volumeMl.toFixed(2)} mL`} (${vol.voxels} voxels, ${vol.slices} slices)`
      : null;
    const algorithm = aiOriginOfCustom(meta?.custom);
    segments.push({ number: segIndex, label, color, description, frames, ...(algorithm ? { algorithm } : {}) });
  }
  if (!segments.length) return { ok: false, reason: "empty" };

  const req: SegExportRequest = {
    studyInstanceUid: studyUid,
    seriesInstanceUid: seriesUid,
    rows,
    columns: cols,
    imageOrientationPatient: iop,
    pixelSpacing: ps,
    sliceThickness: thickness,
    spacingBetweenSlices,
    frameOfReferenceUID: forUid ?? null,
    seriesDescription: meta?.label ? `SEG: ${meta.label}` : "Segmentation",
    segments,
    ...(opts.format === "LABELMAP" ? { format: opts.format } : {}),
    ...(opts.deflate ? { deflate: true } : {}),
  };
  const result = await exportDicomSeg(req);

  // AI の分割で確定したマスクは、確定してから直した量を一緒に記録する
  const baseline = meta?.custom?.[BASELINE_KEY];
  if (baseline && segments.length === 1) await recordEditsSinceConfirm(baseline, segments[0].frames, segments[0].label, result);

  const prev = meta?.lastSegExport;
  setRoiMaskMeta(segmentationId, {
    lastSegExport: { studyUid, seriesUid: result.seriesInstanceUid, sopInstanceUid: result.sopInstanceUid },
  });

  let replacedPrevious = false;
  if (prev && prev.seriesUid !== result.seriesInstanceUid && opts.mode === "standalone") {
    try {
      const deleted = await deleteSeries(prev.studyUid, prev.seriesUid);
      replacedPrevious = !deleted?.failedFiles; // ファイルが残った前のシリーズは、置き換えたことにしない
    } catch {
      // 削除失敗しても新規エクスポート自体は成功済みなので握りつぶす（旧シリーズが残るだけ）。
    }
  }
  return { ok: true, result, replacedPrevious };
}
