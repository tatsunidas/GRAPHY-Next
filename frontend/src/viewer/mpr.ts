/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * MPR コア（P1）。Cornerstone3D の VolumeViewport ×3（AX/SAG/COR）でボリュームを再構成する。
 *
 * ボリューム構築:
 * - **CT かつガントリチルトあり**: `gantryTiltCorrect.ts` で直交 Axial へ再サンプリングし、
 *   `createLocalVolume` で補正済み scalarData を直接投入（Cornerstone はチルト非対応のため。
 *   設計 `fw/mpr-viewer-design.md` §3.5）。
 * - それ以外（非 CT / チルト無し CT）: `createAndCacheVolume({ imageIds })`（streaming）。
 *
 * いずれの経路でも 3 viewport は同一 world(患者 LPS) を共有するため、AX/SAG/COR は解剖学的に
 * 常に正しく、上下左右のジオメトリ整合（FSL eyes 風）は自動。src が SAG/COR 収集でも AX 基準になる。
 */
import {
  cache,
  imageLoader,
  metaData,
  volumeLoader,
  utilities as csUtilities,
  Enums,
  type Types,
  type RenderingEngine,
} from "@cornerstonejs/core";
import {
  ToolGroupManager,
  SynchronizerManager,
  CrosshairsTool,
  StackScrollTool,
  WindowLevelTool,
  PanTool,
  ZoomTool,
  Enums as csToolsEnums,
  utilities as csToolsUtilities,
} from "@cornerstonejs/tools";
import { rangeFromWindow, voiFunctionOfViewport, type VoiFunction } from "./voiFunction";
import { seriesToneOf, type SeriesTone } from "./seriesTone";
import { convertRange, voiLutDomain } from "./toneCurve";
import { setVolumeTone, volumeToneOf } from "./volumeTone";
import { headerWindowUsable, rescaleCollapses, resolveHeaderFallback, seriesSpreadRange } from "./initialWindow";
import { dataRangeWithoutPadding, storedPaddingOf } from "./pixelPadding";
import { readModalityValues } from "./seriesValues";
import { setWindowSource, type WindowOrigin, type WindowSourceState } from "./windowSource";
import {
  correctGantryTilt,
  needsTiltCorrection,
  type TiltSourceVolume,
  type Vec3,
} from "./gantryTiltCorrect";
import { deshearStack } from "./shearStack";
import { getOrCreateVoiSync } from "./sync";
import { computeOrientationMarkers, type OrientationMarkers } from "./orientation";
import { getModalityCalibration } from "./pixelCalibration";
import { setVolumeQuantity } from "./pixelQuantity";
import { quantityOfImage } from "./pixelQuantitySource";
import { installWheelSliceGate } from "./wheelScroll";
import { VolumeMemoryExceededError } from "./volumeMemory";
import { regularGrid, sliceGeometry, type SliceGeometry } from "./sliceGeometry";
import { sliceInfosOf } from "./sliceInfoMeta";
import { interpolateToGrid, SliceDuplicatesError } from "./depthVolume";
import { unifyPixelTypes } from "./uniformPixelType";
import { modalityLutOf } from "./modalityLut";
import { cornerstoneSlabThickness, type SlabProjection } from "./slabPresets";
import { planeSpacing } from "./volumeEligibility";
import { ensureVolumeSpacing } from "./volumeSpacingGate";
import { registerVolumeSources, volumeSourcesOf } from "./volumeSources";

/** MPR の VOI(W/L) 同期 ID。3 面は同一ボリュームを見るため VOI は絶対値同期でよい。 */
export const MPR_VOI_SYNC_ID = "graphy-mpr-voi";

const { ViewportType, OrientationAxis } = Enums;
const { MouseBindings } = csToolsEnums;

/** モバイルのタッチで 1 本指に割り当てるツール（ピンチ Zoom は別枠で常時有効）。 */
export type MprTouchTool = "scroll" | "wl" | "pan";

type MprToolGroup = NonNullable<ReturnType<typeof ToolGroupManager.getToolGroup>>;

/**
 * 1 本指タッチのツールを切り替える。Cornerstone3D は 1 つの指本数（1/2/3）に 1 ツールしか
 * 持てないため、3 候補（StackScroll=スライス送り / WindowLevel / Pan）を一旦マウス専用へ戻し、
 * 選択したツールにだけ `numTouchPoints: 1` を併記する。Crosshairs はタッチ非対応なので touch には出さない。
 */
function applyMprTouchTool(tg: MprToolGroup, tool: MprTouchTool): void {
  // ⚠️ setToolActive はバインドを「マージ」する（既存に追加するだけで削除できない）。単純に貼り直すと
  // 一度付いた numTouchPoints:1 が候補ツールに残り続け、1 本指が常に同じツール（登録キー順で最初の
  // もの）に解決されてしまう。切替のたびに removeAllBindings で一旦全消去してから貼り直し、選択した
  // ツールだけが numTouchPoints:1 を持つ状態にする。
  for (const name of [StackScrollTool.toolName, WindowLevelTool.toolName, PanTool.toolName]) {
    tg.setToolPassive(name, { removeAllBindings: true });
  }
  tg.setToolActive(StackScrollTool.toolName, { bindings: [{ mouseButton: MouseBindings.Wheel }] });
  tg.setToolActive(WindowLevelTool.toolName, { bindings: [{ mouseButton: MouseBindings.Secondary }] });
  tg.setToolActive(PanTool.toolName, { bindings: [{ mouseButton: MouseBindings.Auxiliary }] });
  const chosen =
    tool === "wl"
      ? { name: WindowLevelTool.toolName, mouse: MouseBindings.Secondary }
      : tool === "pan"
        ? { name: PanTool.toolName, mouse: MouseBindings.Auxiliary }
        : { name: StackScrollTool.toolName, mouse: MouseBindings.Wheel };
  tg.setToolActive(chosen.name, { bindings: [{ mouseButton: chosen.mouse }, { numTouchPoints: 1 }] });
}

/**
 * MPR モバイルのツールバートグルから 1 本指タッチのツールを切り替える（モバイルのみ呼ぶ）。
 *
 * <p>Cornerstone3D の 1 本指タッチは「`numTouchPoints:1` を持つツール**または** Primary マウスの
 * ツール」にマッチし、登録順で最初の Active を採る。MPR は Crosshairs が Primary かつ最初なので、
 * Active のままだと 1 本指が Crosshairs に取られる（＝タッチ非対応で無反応）。そこでモバイルでは
 * Crosshairs を Passive にして 1 本指スロットを解放する（参照線は Passive でも描画される）。
 */
export function setMprTouchTool(toolGroupId: string, tool: MprTouchTool): void {
  const tg = ToolGroupManager.getToolGroup(toolGroupId);
  if (!tg) return;
  tg.setToolPassive(CrosshairsTool.toolName);
  applyMprTouchTool(tg, tool);
}

/**
 * 3D ROI の作図ツールの ON/OFF（デスクトップ）。ON の間は主ボタンのドラッグを作図が受けるので、
 * Crosshairs を Passive にして取り合わないようにする（参照線は Passive でも描画される）。OFF で戻す。
 */
export function setMprRoiTool(toolGroupId: string, on: boolean): void {
  const tg = ToolGroupManager.getToolGroup(toolGroupId);
  if (!tg) return;
  if (on) tg.setToolPassive(CrosshairsTool.toolName, { removeAllBindings: true });
  else tg.setToolActive(CrosshairsTool.toolName, { bindings: [{ mouseButton: MouseBindings.Primary }] });
}

/** ボリュームの世界座標の境界 [xmin,xmax,ymin,ymax,zmin,zmax]（mm, LPS）。取れなければ null。 */
export function mprVolumeBounds(engine: RenderingEngine, viewportId: string): [number, number, number, number, number, number] | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vp = engine.getViewport(viewportId) as any;
    const b = vp.getImageData?.()?.imageData?.getBounds?.() as number[] | undefined;
    return b && b.length === 6 && b.every(Number.isFinite) ? (b as [number, number, number, number, number, number]) : null;
  } catch {
    return null;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;

export type MprCrosshairColorMode = "perPlane" | "single";

/** 十字線の色。面ごと（Axial 緑・Sagittal 黄・Coronal 青）か、全部を 1 色にする。知らない面は灰色。 */
export function crosshairColorFor(
  viewportId: string,
  ids: MprViewportIds,
  mode: MprCrosshairColorMode,
  single: [number, number, number],
): [number, number, number] {
  if (mode === "single") return single;
  if (viewportId === ids.axial) return [0, 220, 0];
  if (viewportId === ids.sagittal) return [220, 220, 0];
  if (viewportId === ids.coronal) return [0, 160, 255];
  return [200, 200, 200];
}

/** [r, g, b]（0..255）→ "rgb(r, g, b)"。 */
export function rgbCss(rgb: readonly [number, number, number]): string {
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

// CrosshairsTool は色の関数をツールを作るときに 1 度だけ受け取る（呼ぶのは描くたび）ので、設定はここを経由させる。
let crosshairColorMode: MprCrosshairColorMode = "perPlane";
let crosshairSingleColor: [number, number, number] = [255, 255, 255];

/** 環境設定の十字線の色を当てる（次に作る MPR から効く）。読めない値は既定（面ごとの色・白）。 */
export function setMprCrosshairColors(mode: string | undefined, single: [number, number, number] | null): void {
  crosshairColorMode = mode === "single" ? "single" : "perPlane";
  crosshairSingleColor = single ?? [255, 255, 255];
}

let crosshairLinesHidden = false;

/**
 * 十字線の「線だけ」を消す・出す。道具は Active のままなので、クリックでほかの面が移る操作は残る。
 * 消している間は、見えない線や回転・厚みの丸を掴まないように、当たり判定も止める（{@link hideableCrosshairs}）。
 */
export function setMprCrosshairLinesHidden(toolGroupId: string, viewportIds: string[], hidden: boolean): void {
  crosshairLinesHidden = hidden;
  if (ToolGroupManager.getToolGroup(toolGroupId)) csToolsUtilities.triggerAnnotationRenderForViewportIds(viewportIds);
}

/**
 * 上流の CrosshairsTool は、線の近くを押すとその線のドラッグになり、クリックした点へは移らない。
 * 線を消している間はこの 2 つの判定を常に「近くない」にして、画面のどこを押しても点へ移るようにする。
 * ⚠️ `_pointNearTool` は上流の内部の名前。`@cornerstonejs/tools` を上げたら確かめる（mprPointsCheck）。
 */
export function hideableCrosshairs(tool: unknown): void {
  type Annotation = { data?: { handles?: { activeOperation?: unknown }; activeViewportIds?: string[] } };
  const t = tool as {
    _pointNearTool?: (element: unknown, annotation: Annotation, ...rest: unknown[]) => boolean;
    getHandleNearImagePoint?: (...args: unknown[]) => unknown;
  };
  const near = t._pointNearTool, handle = t.getHandleNearImagePoint;
  if (typeof near !== "function" || typeof handle !== "function") throw new Error("CrosshairsTool hit test is missing");
  t._pointNearTool = (element, annotation, ...rest) => {
    // 上流はこの判定の中で操作の対象（editData）も控える。呼ばないと、クリックで移った後の後始末が例外になり、
    // 次からのクリックが効かなくなる。呼んだうえで、掴んだ印だけを外す。
    const hit = near.call(tool, element, annotation, ...rest);
    if (!crosshairLinesHidden) return hit;
    if (annotation.data?.handles) annotation.data.handles.activeOperation = null;
    if (annotation.data) annotation.data.activeViewportIds = [];
    return false;
  };
  t.getHandleNearImagePoint = (...args) => (crosshairLinesHidden ? undefined : handle.apply(tool, args));
}

/** 3D の目印などに使う、今の設定での面ごとの十字線の色。 */
export function mprPlaneColors(ids: MprViewportIds): [number, number, number][] {
  return [ids.sagittal, ids.coronal, ids.axial].map((id) => {
    const c = crosshairColorFor(id, ids, crosshairColorMode, crosshairSingleColor);
    return [c[0], c[1], c[2]];
  });
}

export interface MprViewportIds {
  axial: string;
  sagittal: string;
  coronal: string;
}

export interface MprElements {
  axial: HTMLDivElement;
  sagittal: HTMLDivElement;
  coronal: HTMLDivElement;
}

export interface BuildVolumeResult {
  volumeId: string;
  corrected: boolean; // ガントリチルト補正を適用したか
  tiltAngleDeg?: number;
  /** 体積のスライス順の imageId（チルト補正で作り直した体積では無い）。 */
  sortedImageIds?: string[];
  /** 奥行きの決め方と並びの分類（`fw/slice-depth-policy.md`）。 */
  geometry: SliceGeometry;
  /**
   * 不均一な並びを均一な格子に取り直したとき（kind が missing / irregular）。
   * `gridIndexOf[i]` は sortedImageIds の i 番目の画像が当たる格子の番号。補間で作った面は元の画像を持たない。
   */
  grid?: { count: number; spacing: number; gridIndexOf: number[]; interpolated: boolean };
}

// ── ベクトル小道具 ────────────────────────────────────────────
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

/** 組み立てたソース。欠損・不等間隔を格子に載せたときは、その格子（元スライスとの対応）を持つ。 */
export interface AssembledCtSource extends TiltSourceVolume {
  grid?: { count: number; spacing: number; gridIndexOf: number[] };
}

/**
 * CT シリーズの全スライスをロードし、法線投影でソートして z-major の HU ボリュームを組み立てる。
 * 画素は rescale を適用したモダリティ値（チルト補正の補間もその上で行う）。全ての値が 16bit の整数なら
 * Int16、小数や範囲外の値があれば Float32（丸めない・回り込ませない）。
 * 幾何が揃わない/スライス数不足なら null。
 */
export async function assembleCtSourceVolume(
  imageIds: string[],
  maxBytes?: number,
  geometry?: SliceGeometry,
): Promise<AssembledCtSource | null> {
  if (imageIds.length < 2) return null;
  await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id).catch(() => null)));

  const plane0: AnyObj = metaData.get("imagePlaneModule", imageIds[0]) ?? {};
  const iopRaw = plane0.imageOrientationPatient;
  if (!Array.isArray(iopRaw) || iopRaw.length < 6) return null;
  const iop = iopRaw.map(Number);
  const rowCos: Vec3 = [iop[0], iop[1], iop[2]];
  const colCos: Vec3 = [iop[3], iop[4], iop[5]];
  const n = cross(rowCos, colCos);
  const nLen = norm(n) || 1;
  const normal: Vec3 = [n[0] / nLen, n[1] / nLen, n[2] / nLen];

  // 各スライスの IPP と法線投影距離。
  const recs: Array<{ id: string; ipp: Vec3; dist: number }> = [];
  for (const id of imageIds) {
    const p: AnyObj = metaData.get("imagePlaneModule", id) ?? {};
    const ippRaw = p.imagePositionPatient;
    if (!Array.isArray(ippRaw) || ippRaw.length < 3) continue;
    const ipp: Vec3 = [Number(ippRaw[0]), Number(ippRaw[1]), Number(ippRaw[2])];
    recs.push({ id, ipp, dist: dot(ipp, normal) });
  }
  if (recs.length < 2) return null;
  recs.sort((a, b) => a.dist - b.dist);

  const cols = Number(plane0.columns);
  const rows = Number(plane0.rows);
  if (!cols || !rows) return null;
  const inPlane = planeSpacing(plane0);
  if (!inPlane) return null;
  const psY = inPlane.row;
  const psX = inPlane.col;

  const depth = recs.length;
  const ippFirst = recs[0].ipp;
  const ippLast = recs[depth - 1].ipp;
  const span = norm(sub(ippLast, ippFirst));
  const sliceSpacing = span / (depth - 1) || Number(plane0.sliceThickness) || 1;

  const sliceLen = cols * rows;
  // 欠損・不等間隔のときは格子に載せる。`geometry` は呼び出し側が全 imageIds から作ったもの。
  // 位置が読めなかったスライスがあって並びが合わないときは、従来どおり（平均間隔）に戻す。
  const needGrid = !!geometry && (geometry.kind === "missing" || geometry.kind === "irregular") && geometry.order.length === depth;
  const grid = needGrid ? regularGrid(geometry!) : null;
  // 校正は pixelCalibration に一元化（preScale 二重適用を防ぐ）。scale/offset は
  // preScale 済みなら {1,0} なので、そのまま px*scale+offset でモダリティ値になる。
  const slicePixels: Array<{ px: ArrayLike<number>; scale: number; offset: number }> = [];
  let integral = true;
  for (let z = 0; z < depth; z++) {
    const img = cache.getImage(recs[z].id) as AnyObj | undefined;
    if (!img) return null;
    const px = img.getPixelData() as ArrayLike<number>;
    const { scale, offset } = getModalityCalibration(img, recs[z].id, { suv: false });
    slicePixels.push({ px, scale, offset });
    for (let i = 0; integral && i < sliceLen; i++) {
      const v = px[i] * scale + offset;
      integral = Number.isInteger(v) && v >= -32768 && v <= 32767;
    }
  }
  const Voxels = integral ? Int16Array : Float32Array;
  const bytes = Voxels.BYTES_PER_ELEMENT;
  // 二重防御（fw/volume-memory-guard.md V2）: 呼び出し側の予測が漏れた場合に備え、ロード後に
  // 確定した cols/rows/depth でも上限を見る。チルト補正経路はここの体積と correctGantryTilt の
  // 出力（createLocalVolume）で 2 本生きるので ×2 で見積もる。格子に載せるときは、元の体積・
  // 補間の Float32・格子の体積が同時に載る。
  if (maxBytes !== undefined) {
    const needed = grid ? sliceLen * (depth * bytes + grid.count * (4 + bytes)) * 2 : sliceLen * depth * bytes * 2;
    if (needed > maxBytes) throw new VolumeMemoryExceededError(needed, maxBytes);
  }
  const srcData = new Voxels(sliceLen * depth);
  for (let z = 0; z < depth; z++) {
    const { px, scale, offset } = slicePixels[z];
    const base = z * sliceLen;
    for (let i = 0; i < sliceLen; i++) srcData[base + i] = px[i] * scale + offset;
  }

  let data: Int16Array | Float32Array = srcData;
  let outDepth = depth;
  let outSpacing = sliceSpacing;
  if (grid) {
    const slices = Array.from({ length: depth }, (_, k) => srcData.subarray(k * sliceLen, (k + 1) * sliceLen));
    const { data: f } = interpolateToGrid(slices, geometry!.order.map((_, i) => geometry!.positions[i]), grid, sliceLen);
    data = new Voxels(f.length);
    for (let i = 0; i < f.length; i++) data[i] = integral ? Math.round(f[i]) : f[i];
    outDepth = grid.count;
    // 格子の間隔は法線方向の距離。補正は IPP の進行方向の間隔（sliceSpacing）で位置を出すので、傾きぶんを割り戻す。
    const dirK = span > 1e-6 ? ([0, 1, 2].map((a) => (ippLast[a] - ippFirst[a]) / span) as Vec3) : normal;
    outSpacing = grid.spacing / Math.max(1e-3, Math.abs(dot(dirK, normal)));
  }

  return {
    data,
    width: cols,
    height: rows,
    depth: outDepth,
    pixelSpacingX: psX,
    pixelSpacingY: psY,
    sliceSpacing: outSpacing,
    ippFirst,
    ippLast,
    iop,
    padding: -1000, // 空気 HU
    ...(grid ? { grid: { count: grid.count, spacing: grid.spacing, gridIndexOf: grid.gridIndexOf } } : {}),
  };
}

/** 補正済みローカルボリューム用の metadata（`makeVolumeMetadata` と同形）。データはモダリティ値（Int16 か Float32）。 */
export function buildCorrectedMetadata(imageId0: string, spacing: Vec3, cols: number, rows: number): AnyObj {
  const gsm: AnyObj = metaData.get("generalSeriesModule", imageId0) ?? {};
  const plane: AnyObj = metaData.get("imagePlaneModule", imageId0) ?? {};
  return {
    BitsAllocated: 16,
    BitsStored: 16,
    SamplesPerPixel: 1,
    HighBit: 15,
    PhotometricInterpretation: "MONOCHROME2",
    PixelRepresentation: 1, // signed（HU）
    Modality: gsm.modality ?? "CT",
    ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
    PixelSpacing: [spacing[1], spacing[0]], // [row, col] = [psY, psX]
    FrameOfReferenceUID: plane.frameOfReferenceUID,
    Columns: cols,
    Rows: rows,
    voiLut: [{ windowWidth: 400, windowCenter: 40 }], // CT 既定（HU）
    VOILUTFunction: undefined,
    SeriesInstanceUID: gsm.seriesInstanceUID,
  };
}

/**
 * 不均一な並び（欠け・不規則）を、間隔 = 最小の間隔の均一な格子に取り直したローカルボリュームを作る。
 * 奥行き方向だけの線形補間（面内は触らない）。値は校正済みのモダリティ値（Float32）。
 * 画素が 1 成分でない（カラー等）ときは null（呼び出し側が通常の経路に戻す）。
 */
function buildInterpolatedVolume(
  sortedIds: string[],
  g: SliceGeometry,
  volumeId: string,
  modality: string | null,
  maxBytes?: number,
): { grid: { count: number; spacing: number; gridIndexOf: number[] }; shearDeg: number | null } | null {
  const grid = regularGrid(g);
  const plane0: AnyObj = metaData.get("imagePlaneModule", sortedIds[0]) ?? {};
  const cols = Number(plane0.columns);
  const rows = Number(plane0.rows);
  const iop = (plane0.imageOrientationPatient as ArrayLike<number> | undefined);
  const ipp = (plane0.imagePositionPatient as ArrayLike<number> | undefined);
  if (!cols || !rows || !iop || iop.length < 6 || !ipp || !g.normal) return null;
  const sliceLen = cols * rows;
  if (maxBytes !== undefined) {
    const needed = sliceLen * (sortedIds.length + grid.count) * 4;
    if (needed > maxBytes) throw new VolumeMemoryExceededError(needed, maxBytes);
  }
  let slices: Float32Array[] = [];
  for (const id of sortedIds) {
    const img = cache.getImage(id) as AnyObj | undefined;
    if (!img) return null;
    const px = img.getPixelData() as ArrayLike<number>;
    if (px.length !== sliceLen) return null;
    const { scale, offset } = getModalityCalibration(img, id, { suv: false });
    const v = new Float32Array(sliceLen);
    for (let i = 0; i < sliceLen; i++) v[i] = px[i] * scale + offset;
    slices.push(v);
  }
  const inPlane = planeSpacing(plane0);
  if (!inPlane) return null;
  const spacing: Vec3 = [inPlane.col, inPlane.row, grid.spacing];
  // 傾いた撮像は、面内を平行移動して直交した軸にそろえてから、法線方向の格子に載せる。
  const ipps = sortedIds.map((id) => (metaData.get("imagePlaneModule", id) as AnyObj | undefined)?.imagePositionPatient as ArrayLike<number> | undefined);
  const sheared = ipps.every((p) => p && p.length >= 3)
    ? deshearStack(slices, ipps as ArrayLike<number>[], iop, cols, rows, [spacing[0], spacing[1]], 0)
    : null;
  const outCols = sheared?.cols ?? cols;
  const outRows = sheared?.rows ?? rows;
  if (sheared) {
    slices = sheared.slices;
    const needed = outCols * outRows * (slices.length + grid.count) * 4;
    if (maxBytes !== undefined && needed > maxBytes) throw new VolumeMemoryExceededError(needed, maxBytes);
  }
  const outLen = outCols * outRows;
  const positions = g.order.map((_, i) => g.positions[i]);
  const { data } = interpolateToGrid(slices, positions, grid, outLen);
  const md = buildCorrectedMetadata(sortedIds[0], spacing, outCols, outRows);
  md.BitsAllocated = 32;
  md.BitsStored = 32;
  md.HighBit = 31;
  md.ImageOrientationPatient = Array.from(iop).slice(0, 6).map(Number);
  if ((modality ?? "").toUpperCase() !== "CT") {
    let lo = Infinity, hi = -Infinity;
    for (const s of slices) for (let i = 0; i < outLen; i++) { const x = s[i]; if (x < lo) lo = x; if (x > hi) hi = x; }
    if (hi > lo) md.voiLut = [{ windowWidth: hi - lo, windowCenter: (hi + lo) / 2 }];
  }
  const dir: number[] = [
    Number(iop[0]), Number(iop[1]), Number(iop[2]),
    Number(iop[3]), Number(iop[4]), Number(iop[5]),
    g.normal[0], g.normal[1], g.normal[2],
  ];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (volumeLoader.createLocalVolume as any)(volumeId, {
    metadata: md,
    dimensions: [outCols, outRows, grid.count],
    spacing,
    origin: sheared?.origin ?? [Number(ipp[0]), Number(ipp[1]), Number(ipp[2])],
    direction: dir,
    scalarData: data,
  });
  return { grid: { count: grid.count, spacing: grid.spacing, gridIndexOf: grid.gridIndexOf }, shearDeg: sheared?.angleDeg ?? null };
}

/** 面の法線と違う向きに積まれたシリーズか（先頭と末尾の位置から）。 */
function isSheared(sortedIds: string[]): boolean {
  if (sortedIds.length < 2) return false;
  const first = metaData.get("imagePlaneModule", sortedIds[0]) as AnyObj | undefined;
  const last = metaData.get("imagePlaneModule", sortedIds[sortedIds.length - 1]) as AnyObj | undefined;
  const iop = first?.imageOrientationPatient;
  const a = first?.imagePositionPatient, b = last?.imagePositionPatient;
  if (!iop || iop.length < 6 || !a || !b) return false;
  return needsTiltCorrection(Array.from(a as ArrayLike<number>) as Vec3, Array.from(b as ArrayLike<number>) as Vec3, Array.from(iop as ArrayLike<number>));
}

/**
 * MPR 用ボリュームを構築してキャッシュする。傾いた撮像は直交した軸に直す（CT は軸位に、ほかは面内の平行移動で）。
 * 間隔が不均一なシリーズ（欠け・不規則）は均一な格子に補間して組む。同じ位置に重なるスライスがあれば
 * {@link SliceDuplicatesError}。
 *
 * @param opts.maxBytes 二重防御（`fw/volume-memory-guard.md` V2）。**呼び出し側が事前予測
 *   できなかったときだけ渡す**。ロード後に確定した寸法で超過していれば
 *   {@link VolumeMemoryExceededError} を投げる。利用者が警告を見て「続行」を選んだ場合は
 *   渡さないこと（後段で無条件に止め直すことになるため）。
 * @returns 構築した volumeId と補正フラグ。
 */
export async function buildMprVolume(
  imageIds: string[],
  modality: string | null,
  volumeId: string,
  /** askSpacing: false は、画素の間隔が無いときに聞かずに断る（2D の窓の中で組むとき）。 */
  opts?: { maxBytes?: number; askSpacing?: boolean },
): Promise<BuildVolumeResult> {
  const isCT = (modality ?? "").toUpperCase() === "CT";
  // 奥行きの決定と CrosshairsTool（getClosestImageId）の IPP 参照のため、メタデータを先に揃える。
  await Promise.all(imageIds.map((id) => imageLoader.loadAndCacheImage(id).catch(() => null)));
  // 画素の間隔・位置の情報が無いシリーズは、ここで聞くか断る（1 mm を当てて組まない）。
  await ensureVolumeSpacing(imageIds, { prompt: opts?.askSpacing });
  registerVolumeSources(volumeId, imageIds);
  // 画像ごとに型が違うと、ボリュームの値が切られる。組む前にそろえる。
  unifyPixelTypes(imageIds);
  const geometry = sliceGeometry(sliceInfosOf(imageIds));
  if (geometry.kind === "duplicates") throw new SliceDuplicatesError();
  // この体積から作り直して保存するときの単位（元の画像が分かるのはここ）。
  setVolumeQuantity(volumeId, imageIds.map(quantityOfImage));
  if (isCT) {
    const src = await assembleCtSourceVolume(imageIds, opts?.maxBytes, geometry);
    if (src && needsTiltCorrection(src.ippFirst, src.ippLast, src.iop)) {
      // 符号付きチルト角を colCosine の Y-Z 成分から導出（tanA = Cz/Cy、設計 §3.5 の幾何）。
      const tiltAngleDeg = (Math.atan2(src.iop[5], src.iop[4]) * 180) / Math.PI;
      const c = correctGantryTilt(src, tiltAngleDeg);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (volumeLoader.createLocalVolume as any)(volumeId, {
        metadata: buildCorrectedMetadata(imageIds[0], c.spacing, c.width, c.height),
        dimensions: [c.width, c.height, c.depth],
        spacing: c.spacing,
        origin: c.origin,
        direction: c.direction,
        scalarData: c.data,
      });
      return {
        volumeId, corrected: true, tiltAngleDeg, geometry,
        ...(src.grid ? { grid: { ...src.grid, interpolated: true } } : {}),
      };
    }
  }
  // wadouri は入力順を信頼するため、空間順（IPP 法線投影）に並べ替えてから volume 化する（Z 折り返り防止）。
  // 位置が分からないシリーズは入力の順のまま（sliceGeometry の order も恒等）。
  const sortedImageIds = geometry.order.map((i) => imageIds[i]);
  const uneven = geometry.kind === "missing" || geometry.kind === "irregular";
  if (uneven || (!isCT && isSheared(sortedImageIds))) {
    const built = buildInterpolatedVolume(sortedImageIds, geometry, volumeId, modality, opts?.maxBytes);
    if (built?.shearDeg != null) {
      // 画素の番号が元の画像と合わないので、CT の傾き補正と同じく、元の画像との対応は渡さない。
      return {
        volumeId, corrected: true, tiltAngleDeg: built.shearDeg, geometry,
        ...(uneven ? { grid: { ...built.grid, interpolated: true } } : {}),
      };
    }
    if (built) {
      return {
        volumeId,
        corrected: false,
        sortedImageIds,
        geometry,
        grid: { ...built.grid, interpolated: true },
      };
    }
  }
  const volume = await volumeLoader.createAndCacheVolume(volumeId, { imageIds: sortedImageIds });
  // ピクセルデータのストリーミングを開始して待つ（未ロードだと VolumeViewport が黒のまま）。
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (volume as any)?.load?.();
  } catch {
    /* ignore */
  }
  return { volumeId, corrected: false, sortedImageIds, geometry };
}

/**
 * 3 つの ORTHOGRAPHIC ビューポートを有効化し、ボリュームを設定、ツールグループ（Crosshairs 連動）を配線する。
 * 呼び出し前に `buildMprVolume` で volumeId を用意しておくこと。
 */
export async function setupMprViewports(
  engine: RenderingEngine,
  engineId: string,
  els: MprElements,
  ids: MprViewportIds,
  volumeId: string,
  toolGroupId: string,
): Promise<void> {
  const specs = [
    { id: ids.axial, el: els.axial, orientation: OrientationAxis.AXIAL },
    { id: ids.sagittal, el: els.sagittal, orientation: OrientationAxis.SAGITTAL },
    { id: ids.coronal, el: els.coronal, orientation: OrientationAxis.CORONAL },
  ];

  engine.setViewports(
    specs.map((s) => ({
      viewportId: s.id,
      type: ViewportType.ORTHOGRAPHIC,
      element: s.el,
      defaultOptions: {
        orientation: s.orientation,
        background: [0, 0, 0] as Types.Point3,
      },
    })),
  );

  // ホイールは StackScroll（スライス送り）。Cornerstone はイベント 1 件ごとに 1 スライス送るため、
  // 高分解能ホイール／トラックパッドでは一気に飛ぶ。1 ノッチ = 1 スライスに間引く。
  for (const s of specs) installWheelSliceGate(s.el);

  const viewportIds = specs.map((s) => s.id);
  const initial = await resolveMprDefaultWindow(volumeId);
  await Promise.all(
    viewportIds.map(async (id) => {
      const vp = engine.getViewport(id) as Types.IVolumeViewport;
      await vp.setVolumes([{ volumeId }]);
      applyMprDefaultWindow(vp, initial);
    }),
  );

  // ── ツールグループ（Crosshairs 連動十字線・W/L 同期・Pan/Zoom・スライス送り） ──
  let tg = ToolGroupManager.getToolGroup(toolGroupId);
  if (tg) ToolGroupManager.destroyToolGroup(toolGroupId);
  tg = ToolGroupManager.createToolGroup(toolGroupId);
  if (!tg) return;

  tg.addTool(CrosshairsTool.toolName, {
    // 🔴 色は "rgb(r, g, b)" の文字列で返す。CrosshairsTool はそのまま SVG の stroke に書くので、
    //    配列を返すと stroke="0,220,0"（無効な色）になり、十字線が描かれない（2026-10-12 まで見えていなかった）。
    getReferenceLineColor: (viewportId: string) =>
      crosshairLinesHidden ? "rgba(0, 0, 0, 0)" : rgbCss(crosshairColorFor(viewportId, ids, crosshairColorMode, crosshairSingleColor)),
  });
  crosshairLinesHidden = false;
  hideableCrosshairs(tg.getToolInstance(CrosshairsTool.toolName));
  tg.addTool(WindowLevelTool.toolName);
  tg.addTool(PanTool.toolName);
  tg.addTool(ZoomTool.toolName);
  tg.addTool(StackScrollTool.toolName);

  for (const id of viewportIds) tg.addViewport(id, engineId);

  // マウス（デスクトップ）: 左=Crosshairs（クリックで交点ジャンプ＝FSL eyes 風）、右=W/L、中=Pan、ホイール=スライス送り。
  tg.setToolActive(CrosshairsTool.toolName, { bindings: [{ mouseButton: MouseBindings.Primary }] });
  // タッチ（モバイル）: 2 本指ピンチ=Zoom は常時。1 本指ツールは既定でスライス送り、トグルで W-L / Pan に切替。
  tg.setToolActive(ZoomTool.toolName, { bindings: [{ numTouchPoints: 2 }] });
  applyMprTouchTool(tg, "scroll");

  // W/L 同期（1 面の調整を 3 面へ）。同一ボリュームなので絶対値同期でよい。
  const voiSync = getOrCreateVoiSync(MPR_VOI_SYNC_ID);
  for (const id of viewportIds) voiSync.add({ renderingEngineId: engineId, viewportId: id });

  engine.renderViewports(viewportIds);
}

/**
 * DICOM の窓の範囲（中央のスライスの VOI＝cornerstone と同じ選び方）を、2D と同じ中心 ± 幅/2 で返す。
 * 窓が無ければ null（cornerstone の既定のまま）。
 *
 * <p>cornerstone 3.33 の `getVOIFromMetadata` は VOILUTFunction を読んだ直後に上書きして捨て、常に LINEAR
 * （幅から 1 を引く整数の画像向けの式）で範囲にする。幅 0.002 の ADC（Parametric Map）では上下が逆転して
 * 3 面とも真っ白になった（fw/nifti-import.md §3.1・F3）。VolumeViewport は線形で描くので、関数は問わない。
 */
export function exactMetadataVoiRange(volumeId: string, fn: VoiFunction = "LINEAR"): { lower: number; upper: number } | null {
  const ids = windowSourceIds(volumeId);
  if (!ids.length) return null;
  const m: AnyObj | undefined = metaData.get("voiLutModule", ids[Math.floor(ids.length / 2)]);
  const w = Number(Array.isArray(m?.windowWidth) ? m.windowWidth[0] : m?.windowWidth);
  const c = Number(Array.isArray(m?.windowCenter) ? m.windowCenter[0] : m?.windowCenter);
  if (!(w > 0) || !Number.isFinite(c)) return null;
  return rangeFromWindow(c, w, fn);
}

/**
 * 窓を決めるときに読む画像。傾きの補正・補間で組み直した体積の画像 ID は、元の画像ではない仮のもので、
 * DICOM の窓を持たない（そのまま読むと、固定の窓が「Auto」になる）。その場合は組んだ元の画像を使う。
 */
function windowSourceIds(volumeId: string): string[] {
  const own = (cache.getVolume(volumeId) as AnyObj | undefined)?.imageIds as string[] | undefined;
  const sources = volumeSourcesOf(volumeId);
  if (!sources?.length) return [...(own ?? [])];
  return own?.length && sources.includes(own[0]) ? own : [...sources];
}

/** 3 面の初期の窓（`range` が null なら cornerstone の既定のまま）。「既定」へ戻すときも同じものを使う。 */
export interface MprDefaultWindow {
  readonly range: { lower: number; upper: number } | null;
  readonly source: WindowSourceState;
  /** SIGMOID・VOI LUT（画像の指定）。線形は null。 */
  readonly tone?: SeriesTone | null;
}

const mprDefaultWindows = new Map<string, MprDefaultWindow>();

/**
 * MPR の初期の窓を決める（2D と同じ規則）。DICOM の窓が値とまったく交わらなければ値から求め直す。
 * DICOM の窓が無く余白を宣言するシリーズは、余白を除いた分布から決める。initialWindow.ts
 */
export async function resolveMprDefaultWindow(volumeId: string): Promise<MprDefaultWindow> {
  const exact = exactMetadataVoiRange(volumeId);
  const ids = windowSourceIds(volumeId);
  let result: MprDefaultWindow = { range: exact, source: { origin: exact ? "header" : "computed" } };
  if (ids.length) {
    const midId = ids[Math.floor(ids.length / 2)];
    if (exact) {
      const lut: AnyObj = metaData.get("modalityLutModule", midId) ?? {};
      const pixel: AnyObj = metaData.get("imagePixelModule", midId) ?? {};
      const dicom = { center: (exact.lower + exact.upper) / 2, width: exact.upper - exact.lower };
      // 表を当てた画像は出力の値域が格納値のビット数で決まらないので、潰れの判定をしない。
      const collapsed = !modalityLutOf(midId)?.applied && rescaleCollapses(Number(lut.rescaleSlope ?? 1), Number(pixel.bitsStored), dicom.width);
      const mid = await readModalityValues(midId);
      const midRange = mid ? dataRangeWithoutPadding(mid.values, mid.padding) : null;
      if (!headerWindowUsable(exact, midRange, collapsed)) {
        const r = await resolveHeaderFallback({ header: exact, collapsed, imageIds: ids, read: readModalityValues });
        if (r) result = { range: r.range, source: { origin: "computed", reason: r.reason, dicom, data: r.data } };
      }
    } else if (storedPaddingOf(midId)) {
      result = { range: await seriesSpreadRange(ids, readModalityValues), source: { origin: "computed" } };
    }
  }
  const tone = await seriesToneOf(ids);
  if (tone?.kind === "voilut") {
    result = { range: voiLutDomain(tone.lut), source: { origin: "header" }, tone };
  } else if (tone?.kind === "sigmoid" && result.range) {
    // ここまでの範囲は線形の約束（中心 ± 幅/2）。
    result = { ...result, range: convertRange(result.range, "linear", "sigmoid"), tone };
  }
  mprDefaultWindows.set(volumeId, result);
  return result;
}

function applyMprDefaultWindow(vp: Types.IVolumeViewport, dflt: MprDefaultWindow | undefined): void {
  if (!dflt) return;
  setWindowSource((vp as AnyObj).element, dflt.source);
  setVolumeTone(vp, dflt.tone ?? null);
  if (dflt.range) vp.setProperties({ voiRange: dflt.range });
}

/** W/L プリセット（HU の center/width）を 3 面へ適用する。 */
export function applyMprWl(
  engine: RenderingEngine,
  viewportIds: string[],
  center: number,
  width: number,
  origin: WindowOrigin = "user",
): void {
  for (const id of viewportIds) {
    try {
      const vp = engine.getViewport(id) as Types.IVolumeViewport;
      // 表の表示中の窓の操作は線形にする。
      if (volumeToneOf(vp) === "voilut") setVolumeTone(vp, null);
      const { lower, upper } = rangeFromWindow(center, width, voiFunctionOfViewport(vp));
      setWindowSource((vp as AnyObj).element, { origin });
      vp.setProperties({ voiRange: { lower, upper } });
      vp.render();
    } catch {
      /* ignore */
    }
  }
}

/** MPR のスラブの投影方式。VR（ボリュームレンダリングの厚板）は MPR だけの選択肢（2D ThickSlab・3D Slab とは共有しない）。 */
export type MprProjection = SlabProjection | "VR";

/** VR の既定のプリセット（骨。最初に出す画が確実に中身を持つ）。 */
export const MPR_VR_DEFAULT_PRESET = "CT-Bone";

/** VR（色・不透明度の伝達関数）は CT の値域が前提。CT だけ選べる。 */
export function mprVrAllowed(modality: string | null | undefined): boolean {
  return (modality ?? "").toUpperCase() === "CT";
}

/**
 * MPR のスラブ設定。projection=null で通常の薄い MPR（COMPOSITE・最小厚）。厚みは全幅 mm。
 * VR のときだけ vrPreset・shade を使う。
 */
export interface MprSlab {
  projection: MprProjection | null;
  thicknessMm: number;
  vrPreset?: string;
  shade?: boolean;
}

/** 投影方式 → cornerstone の BlendMode。VR は COMPOSITE（不透明度の伝達関数で合成する）。 */
export function mprBlendModeFor(projection: MprProjection | null): Enums.BlendModes {
  if (projection === "MIP") return Enums.BlendModes.MAXIMUM_INTENSITY_BLEND;
  if (projection === "MINIP") return Enums.BlendModes.MINIMUM_INTENSITY_BLEND;
  if (projection === "AVG") return Enums.BlendModes.AVERAGE_INTENSITY_BLEND;
  return Enums.BlendModes.COMPOSITE;
}

/** VR への遷移: enter=入る（伝達関数を控える）／leave=抜ける（控えを戻す）／stay=VR のまま／none=VR と無関係。 */
export function vrTransition(prev: MprProjection | null, next: MprProjection | null): "enter" | "leave" | "stay" | "none" {
  if (prev !== "VR" && next === "VR") return "enter";
  if (prev === "VR" && next !== "VR") return "leave";
  if (prev === "VR" && next === "VR") return "stay";
  return "none";
}

/** VR のプリセットが差し替える vtk の表示特性（色・不透明度の伝達関数と陰影）。 */
type VrSaved = {
  rgb: unknown;
  opacity: unknown;
  gradient: boolean;
  shade: boolean;
  ambient: number;
  diffuse: number;
  specular: number;
  specularPower: number;
};
/** viewportId → VR に入る直前の表示特性。applyPreset は伝達関数を新しく作って差し替えるので、参照を控えれば戻せる。 */
const vrSaved = new Map<string, VrSaved>();
const lastProjection = new Map<string, MprProjection | null>();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const vrProperty = (vp: any): any => vp.getDefaultActor?.()?.actor?.getProperty?.();

/**
 * 3 面へスラブ投影（Slab MIP/MinIP/AvgIP と VR）を一括適用する（fw/slab-mip-design.md §B）。
 *
 * <p>ORTHOGRAPHIC の `VolumeViewport` では cornerstone が焦点面 ±厚/2 のクリップ面で切り出し、
 * vtk の VolumeMapper を MIP 等のブレンドで描く（OHIF と同方式）。表示専用であり、確定計算
 * （probe の値など）には使わない（fw/cornerstone-3d-geometry-caveat.md）。
 *
 * <p>VR は COMPOSITE＋VR プリセット（色・不透明度・陰影）。VR に入る前の伝達関数を控え、抜けるときに戻す
 * （プリセットは伝達関数を差し替えるので、そのままだと MIP などに色が残る）。
 */
export function applyMprSlab(engine: RenderingEngine, viewportIds: string[], slab: MprSlab): void {
  for (const id of viewportIds) {
    try {
      const vp = engine.getViewport(id) as Types.IVolumeViewport;
      const tr = vrTransition(lastProjection.get(id) ?? null, slab.projection);
      lastProjection.set(id, slab.projection);
      const prop = vrProperty(vp);
      if (tr === "enter" && prop) {
        vrSaved.set(id, {
          rgb: prop.getRGBTransferFunction(0),
          opacity: prop.getScalarOpacity(0),
          gradient: !!prop.getUseGradientOpacity(0),
          shade: !!prop.getShade(),
          ambient: prop.getAmbient(),
          diffuse: prop.getDiffuse(),
          specular: prop.getSpecular(),
          specularPower: prop.getSpecularPower(),
        });
      }
      if (tr === "leave" && prop) {
        const sv = vrSaved.get(id);
        if (sv) {
          prop.setRGBTransferFunction(0, sv.rgb);
          prop.setScalarOpacity(0, sv.opacity);
          prop.setUseGradientOpacity(0, sv.gradient);
          prop.setShade(sv.shade);
          prop.setAmbient(sv.ambient);
          prop.setDiffuse(sv.diffuse);
          prop.setSpecular(sv.specular);
          prop.setSpecularPower(sv.specularPower);
          vrSaved.delete(id);
        }
      }
      vp.setBlendMode(mprBlendModeFor(slab.projection));
      if (slab.projection) vp.setSlabThickness(cornerstoneSlabThickness(slab.thicknessMm));
      else vp.resetSlabThickness();
      if (slab.projection === "VR") {
        // プリセットの適用は入るとき・プリセットを変えたときだけ（陰影の個別指定を毎回上書きしない）。
        const preset = slab.vrPreset ?? MPR_VR_DEFAULT_PRESET;
        if (tr === "enter" || vrPresetApplied.get(id) !== preset) {
          vp.setProperties({ preset } as Types.VolumeViewportProperties);
          vrPresetApplied.set(id, preset);
        }
        if (slab.shade !== undefined) prop?.setShade(slab.shade);
      } else {
        vrPresetApplied.delete(id);
      }
      vp.render();
    } catch {
      /* ignore */
    }
  }
}
const vrPresetApplied = new Map<string, string>();

/**
 * 現在のプリセットが持つ陰影の既定値（ON/OFF の初期表示用）。3 面のうち最初の 1 面から読む。読めなければ null。
 */
export function readMprVrShade(engine: RenderingEngine, viewportIds: string[]): boolean | null {
  for (const id of viewportIds) {
    try {
      const prop = vrProperty(engine.getViewport(id));
      if (prop) return !!prop.getShade();
    } catch {
      /* ignore */
    }
  }
  return null;
}

/**
 * W/L ツール（右ドラッグ・タッチの W/L）の有効／無効。VR 中は伝達関数を W/L で上書きすると色が壊れるので無効にする。
 * 無効にしても他のツールのバインド（スライス送り・Pan・Zoom・十字線）は触らない。
 */
export function setMprWlEnabled(toolGroupId: string, enabled: boolean, touchTool: MprTouchTool): void {
  const tg = ToolGroupManager.getToolGroup(toolGroupId);
  if (!tg) return;
  if (!enabled) {
    tg.setToolPassive(WindowLevelTool.toolName, { removeAllBindings: true });
    return;
  }
  applyMprTouchTool(tg, touchTool);
}

/** このビューポートのシリーズが指定する階調。 */
export function mprDefaultTone(vp: Types.IVolumeViewport): SeriesTone | null {
  return mprDefaultWindows.get((vp as AnyObj).getVolumeId?.() ?? "")?.tone ?? null;
}

/** VOI を各面の既定（ボリューム metadata の VOI）へ戻す。 */
export function resetMprWl(engine: RenderingEngine, viewportIds: string[]): void {
  for (const id of viewportIds) {
    try {
      const vp = engine.getViewport(id) as Types.IVolumeViewport & { resetProperties?: () => void };
      setVolumeTone(vp, null);
      vp.resetProperties?.();
      applyMprDefaultWindow(vp, mprDefaultWindows.get((vp as AnyObj).getVolumeId?.() ?? ""));
      vp.render();
    } catch {
      /* ignore */
    }
  }
}

/** 1 ビューポートのオーバーレイ情報（方位ラベル・スライス番号）。 */
export interface MprOverlay {
  markers: OrientationMarkers | null;
  slice: number; // 0-based
  total: number;
}

/** ビューポートから方位ラベルと現在スライス番号を読み取る。 */
export function readMprOverlay(engine: RenderingEngine, viewportId: string, element: HTMLElement): MprOverlay {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vp = engine.getViewport(viewportId) as any;
  let markers: OrientationMarkers | null = null;
  let slice = 0;
  let total = 0;
  try {
    markers = computeOrientationMarkers(vp, element);
  } catch {
    /* ignore */
  }
  try {
    slice = vp.getSliceIndex?.() ?? 0;
    total = vp.getNumberOfSlices?.() ?? 0;
  } catch {
    /* ignore */
  }
  return { markers, slice, total };
}

/** マウス直下のプローブ結果（実空間座標＋輝度値）。 */
export interface MprProbe {
  /** 患者座標 [x,y,z]（mm, LPS）。 */
  world: [number, number, number];
  /** ボリュームの輝度値（CT=HU 等）。範囲外は null。 */
  value: number | null;
  /** ボクセル index [i,j,k]（範囲外時 null）。 */
  ijk: [number, number, number] | null;
  /** どの面か（viewportId）。 */
  plane: string;
}

/**
 * ビューポート上の canvas 座標（要素相対 CSS px）から、世界座標とボリューム輝度値を求める。
 * canvasToWorld はカメラ逆変換（zoom/pan/回転/スライス位置を含む）なので、表示中の実空間位置になる。
 */
export function probeMpr(
  engine: RenderingEngine,
  viewportId: string,
  canvasX: number,
  canvasY: number,
): MprProbe | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vp = engine.getViewport(viewportId) as any;
    const w = vp.canvasToWorld([canvasX, canvasY]) as [number, number, number];
    const world: [number, number, number] = [w[0], w[1], w[2]];
    let value: number | null = null;
    let ijk: [number, number, number] | null = null;
    const data = vp.getImageData?.();
    if (data?.imageData && data.voxelManager && data.dimensions) {
      const idx = csUtilities.transformWorldToIndex(data.imageData, world) as number[];
      const [i, j, k] = idx;
      const [dx, dy, dz] = data.dimensions as [number, number, number];
      if (i >= 0 && i < dx && j >= 0 && j < dy && k >= 0 && k < dz) {
        ijk = [i, j, k];
        const v = data.voxelManager.getAtIJK(i, j, k);
        value = typeof v === "number" ? v : null;
      }
    }
    return { world, value, ijk, plane: viewportId };
  } catch {
    return null;
  }
}

/** MPR のツールグループ・同期・ビューポートを破棄する（アンマウント時）。 */
export function teardownMpr(engine: RenderingEngine | null, toolGroupId: string): void {
  try {
    if (SynchronizerManager.getSynchronizer(MPR_VOI_SYNC_ID)) {
      SynchronizerManager.destroySynchronizer(MPR_VOI_SYNC_ID);
    }
  } catch {
    /* ignore */
  }
  try {
    if (ToolGroupManager.getToolGroup(toolGroupId)) ToolGroupManager.destroyToolGroup(toolGroupId);
  } catch {
    /* ignore */
  }
  try {
    engine?.destroy();
  } catch {
    /* ignore */
  }
}

/** ボリュームを入れ替えた面は、スラブと VR の控えを捨てる（次の {@link applyMprSlab} で掛け直す）。 */
export function forgetMprSlabState(viewportIds: string[]): void {
  for (const id of viewportIds) {
    lastProjection.delete(id);
    vrSaved.delete(id);
    vrPresetApplied.delete(id);
  }
}

/**
 * 3 面のボリュームを差し替える（時相の切替）。断面の位置・向き・拡大率、窓、スラブは変えない。
 * 格子が同じことは呼び出し側が確かめる。
 */
export async function swapMprVolume(engine: RenderingEngine, viewportIds: string[], volumeId: string, slab: MprSlab): Promise<void> {
  const viewports = viewportIds.map((id) => engine.getViewport(id) as Types.IVolumeViewport);
  const cameras = viewports.map((vp) => vp.getCamera());
  const props = viewports.map((vp) => {
    const p = vp.getProperties() as { voiRange?: { lower: number; upper: number }; invert?: boolean; VOILUTFunction?: Enums.VOILUTFunctionType };
    return { voiRange: p.voiRange, invert: p.invert, VOILUTFunction: p.VOILUTFunction, tone: volumeToneOf(vp) };
  });
  const dflt = await resolveMprDefaultWindow(volumeId);
  await Promise.all(viewports.map((vp) => vp.setVolumes([{ volumeId }])));
  forgetMprSlabState(viewportIds);
  viewports.forEach((vp, i) => {
    const { voiRange, invert, VOILUTFunction, tone } = props[i];
    setVolumeTone(vp, tone ? (dflt.tone ?? null) : null);
    vp.setProperties({ voiRange, invert, VOILUTFunction });
  });
  applyMprSlab(engine, viewportIds, slab);
  // 十字線は、1 面のカメラが動くとほかの面を追従させる。2 回戻して、全部の面を元の位置にする。
  for (let pass = 0; pass < 2; pass++) viewports.forEach((vp, i) => vp.setCamera(cameras[i]));
  engine.renderViewports(viewportIds);
}
