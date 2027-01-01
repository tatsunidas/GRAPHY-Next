/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { sopOfImageId } from "./roiRestore";
import { getCinematicLook } from "./cinematicLook";
import { cache, Enums as csEnums, getRenderingEngine, metaData } from "@cornerstonejs/core";
import { ENGINE_ID } from "./Viewer2D";
import { readCamera, readColormapName, readInvert, readVoiWindow } from "./viewportRead";
import { annotation as csAnnotation, segmentation as csSegmentation, utilities as csToolsUtilities } from "@cornerstonejs/tools";
import { getRoiStats, getRoiStatsByData } from "./roiStatsStore";
import { getRoiMaskMeta } from "./roiMaskStore";
import { getMeasurements } from "../viewer3d/measureStore";
import { getSceneObjects } from "../viewer3d/scene3dStore";
import { addMeasurement3D, addMeshObject, addRoiObject, getObjectLabelVolume } from "../viewer3d/scene3d";
import type { VolumeGeom } from "./labelVolume";
import vtkSphereSource from "@kitware/vtk.js/Filters/Sources/SphereSource";
import { isStatsOff } from "./roiRead";
import {
  getVesselModel,
  listVesselModels,
  putVesselAnalysis,
} from "../plugins/pluginVesselApi";
import { calibrationForImageId, loaderSpacingFor, setXaUserCalibration } from "./xaCalibrationProvider";
import { getViewerContext } from "./viewerContext";
import { addMeasure3d, addRoi3d, listMeasure3d, newRoi3dId, removeRoi3d } from "./roiLedger";
import { readRois3d } from "./roiRead3d";
import { measureDistanceMm } from "./roiMeasure3d";
import { sphereSolid } from "./roi3dBox";
import { worldToImageCoords } from "./imageCoords";
import { getCrossPoint, debugCrossPointTiles } from "./crossPoint";
import type { Geometry3DPixelStats } from "./vtkGeometryView";
import type { VtkRenderStats } from "./vtkVolumeView";
import { getFusionResampleStats, resetFusionResampleStats } from "./gpuResample/fusionResampleStats";
import { probeFusionParity, resetFusionGpuForDebug, setFusionGpuFault, setFusionResampleModeForDebug } from "./gpuResample/fusionResampler";
import type { CinematicStats } from "./cinematicScale";
import { getObjectPolyData, readLinesProjectionState, readPluginLinesStates, readSceneActorStates, readSurfaceValueSamples } from "../viewer3d/scene3d";

/**
 * automator（自律検証ツール）専用のデバッグAPI。`window.__graphyDebug` として公開し、
 * Playwright から `page.evaluate(() => window.__graphyDebug.getPixelStats())` で
 * 「実際に画素が描画されたか」をDOM/スクリーンショットに頼らず機械的に判定できるようにする。
 *
 * <p>Viewer2D.tsx の内部実装（viewportId の生成規則等）には依存しない: cornerstone3D の
 * 公開APIである RenderingEngine.getViewports() で現在有効な全ビューポートを列挙し、
 * その canvas（WebGL）を一時的な 2D canvas へ drawImage して画素統計を取る。
 *
 * <p>{@link import.meta.env.DEV} でガードしており、`vite build`（本番/インストーラ配布物）には
 * 含まれない（automator は常に `vite dev` 経由でフロントを起動するため、開発ビルドのみで十分）。
 */
export interface PixelStats {
  viewportId: string;
  width: number;
  height: number;
  mean: number;
  min: number;
  max: number;
  /** ほぼ黒(輝度<=2)ではないピクセルの割合。0 に近い場合は「何も描画されていない」可能性が高い。 */
  nonBlackFraction: number;
}

function canvasStats(canvas: HTMLCanvasElement): Omit<PixelStats, "viewportId"> | null {
  const off = document.createElement("canvas");
  off.width = canvas.width;
  off.height = canvas.height;
  const ctx = off.getContext("2d");
  if (!ctx || off.width === 0 || off.height === 0) return null;
  // WebGL(cornerstone3D)キャンバスも drawImage のソースにできる（2D コンテキスト側の制約のみ）。
  ctx.drawImage(canvas, 0, 0);
  const { data } = ctx.getImageData(0, 0, off.width, off.height);
  let sum = 0;
  let min = 255;
  let max = 0;
  let nonBlack = 0;
  const pixelCount = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
    sum += lum;
    if (lum < min) min = lum;
    if (lum > max) max = lum;
    if (lum > 2) nonBlack++;
  }
  return {
    width: off.width,
    height: off.height,
    mean: pixelCount > 0 ? sum / pixelCount : 0,
    min,
    max,
    nonBlackFraction: pixelCount > 0 ? nonBlack / pixelCount : 0,
  };
}

function getPixelStats(): PixelStats[] {
  const engine = getRenderingEngine(ENGINE_ID);
  if (!engine) return [];
  const out: PixelStats[] = [];
  for (const vp of engine.getViewports()) {
    const canvas = vp.canvas as HTMLCanvasElement | undefined;
    if (!canvas) continue;
    const stats = canvasStats(canvas);
    if (stats) out.push({ viewportId: vp.id, ...stats });
  }
  return out;
}

/** 各ビューポートのカメラ/フィット幾何。フィット不良（極小/隅寄り）の原因切り分け用。 */
export interface ViewportGeometry {
  viewportId: string;
  imageId: string | null;
  canvas: { width: number; height: number; clientWidth: number; clientHeight: number };
  camera: {
    parallelScale: number | null;
    position: number[] | null;
    focalPoint: number[] | null;
  };
  image: {
    dimensions: number[] | null; // [cols, rows, 1]
    spacing: number[] | null; // [colSpacing, rowSpacing, sliceSpacing]
    origin: number[] | null;
    direction: number[] | null;
  } | null;
}

function getViewportGeometry(): ViewportGeometry[] {
  const engine = getRenderingEngine(ENGINE_ID);
  if (!engine) return [];
  const out: ViewportGeometry[] = [];
  for (const vp of engine.getViewports()) {
    const canvas = vp.canvas as HTMLCanvasElement | undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const anyVp = vp as any;
    const cam = readCamera(anyVp);
    let image: ViewportGeometry["image"] = null;
    try {
      const d = anyVp.getImageData?.();
      if (d) {
        image = {
          dimensions: d.dimensions ?? null,
          spacing: d.spacing ?? null,
          origin: d.origin ?? null,
          direction: d.direction ? Array.from(d.direction as number[]) : null,
        };
      }
    } catch { /* ignore */ }
    out.push({
      viewportId: vp.id,
      imageId: (anyVp.getCurrentImageId?.() as string) ?? null,
      canvas: {
        width: canvas?.width ?? 0,
        height: canvas?.height ?? 0,
        clientWidth: canvas?.clientWidth ?? 0,
        clientHeight: canvas?.clientHeight ?? 0,
      },
      camera: cam,
      image,
    });
  }
  return out;
}

/** 各ビューポートの LUT(colormap)・W/L(voiRange) 適用状態。LUT/W-L系 checklist item の検証用。 */
export interface ViewportProperties {
  viewportId: string;
  /** 適用中の colormap 名。未適用（既定グレースケール）なら null。 */
  colormapName: string | null;
  /** 適用中の window/level（voiRange から算出）。取得不可なら null。 */
  windowLevel: { center: number; width: number } | null;
  /**
   * 白黒反転が掛かっているか。
   * 🚨 **書き出し（PNG / MP4）が画面と同じ極性か**を automator が突き合わせるのに要る。
   * 実機で「MP4 が画面の完全な補色」という壊れ方を掴んだのがこの値（2026-08-23）。
   */
  invert: boolean | null;
}

function getViewportProperties(): ViewportProperties[] {
  const engine = getRenderingEngine(ENGINE_ID);
  if (!engine) return [];
  const out: ViewportProperties[] = [];
  for (const vp of engine.getViewports()) {
    out.push({
      viewportId: vp.id,
      // checklist は「LUT を当てたか」を見るので、内部グレースケール名は畳まず生の名前を返す。
      colormapName: readColormapName(vp),
      windowLevel: readVoiWindow(vp),
      invert: readInvert(vp),
    });
  }
  return out;
}

/** 表示中の画像の幾何と画素の要約（断面の向き切替の実機検査用。読み取りだけ）。 */
export interface DisplayedImageProbe {
  imageId: string;
  /** 断面（graphy-reformat:）か。 */
  reformatted: boolean;
  rows: number;
  columns: number;
  ipp: number[] | null;
  iop: number[] | null;
  rowPixelSpacing: number | null;
  columnPixelSpacing: number | null;
  /** 画素の最小・最大・平均（校正後の値）。 */
  min: number;
  max: number;
  mean: number;
  /** `threshold` を超える画素の数と、その重心の患者座標（LPS mm。IPP＋IOP＋画素間隔から。画素中心基準）。 */
  hotCount: number;
  hotCentroidWorld: number[] | null;
  /** 画像の左上の 4x4 の平均（背景の値）。 */
  corner: number;
}

function getDisplayedImageProbe(threshold: number, viewportIndex = 0): DisplayedImageProbe | null {
  const engine = getRenderingEngine(ENGINE_ID);
  const vp = engine?.getViewports()[viewportIndex];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const imageId: string | undefined = (vp as any)?.getCurrentImageId?.();
  if (!imageId) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const img = cache.getImage(imageId) as any;
  const data = img?.voxelManager?.getScalarData?.() as ArrayLike<number> | undefined;
  if (!img || !data) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pl: any = metaData.get("imagePlaneModule", imageId) ?? {};
  const rows = Number(img.rows);
  const cols = Number(img.columns);
  const ipp: number[] | null = pl.imagePositionPatient ? Array.from(pl.imagePositionPatient as ArrayLike<number>) : null;
  const iop: number[] | null = pl.imageOrientationPatient ? Array.from(pl.imageOrientationPatient as ArrayLike<number>) : null;
  const rowPs = Number(pl.rowPixelSpacing ?? pl.pixelSpacing?.[0]);
  const colPs = Number(pl.columnPixelSpacing ?? pl.pixelSpacing?.[1]);
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let hot = 0;
  let hr = 0;
  let hc = 0;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const v = data[j * cols + i];
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
      if (v > threshold) {
        hot++;
        hr += j;
        hc += i;
      }
    }
  }
  let corner = 0;
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) corner += data[j * cols + i];
  let world: number[] | null = null;
  if (hot > 0 && ipp && iop && Number.isFinite(rowPs) && Number.isFinite(colPs)) {
    const r = hr / hot; // 行（画素の縦）
    const c = hc / hot; // 列（画素の横）
    // 行方向の余弦 = iop[0..2]（列の増える向き）、列方向の余弦 = iop[3..5]（行の増える向き）。
    world = [0, 1, 2].map((k) => ipp[k] + iop[k] * c * colPs + iop[3 + k] * r * rowPs);
  }
  return {
    imageId,
    reformatted: imageId.startsWith("graphy-reformat:"),
    rows,
    columns: cols,
    ipp,
    iop,
    rowPixelSpacing: Number.isFinite(rowPs) ? rowPs : null,
    columnPixelSpacing: Number.isFinite(colPs) ? colPs : null,
    min,
    max,
    mean: sum / (rows * cols),
    hotCount: hot,
    hotCentroidWorld: world,
    corner: corner / 16,
  };
}

/**
 * XA シネ再生の実測値（automator の受け入れ条件 §5.8-2 / §5.8-7 用）。
 *
 * <p>`setStackCalls` は「フレーム送りのたびにスタックを組み直していないか」を数値で示すためのもの。
 * XA でここが増え続けるなら stackAxis の配線が壊れている（30fps に届かない）。
 */
export interface XaCineStats {
  /** 直近 1 秒で進んだフレーム数（実測 fps）。 */
  measuredFps: number;
  /** 公称 fps（DICOM タグ由来）と、その決定根拠。 */
  nominalFps: number;
  fpsSource: string;
  /** 再生中に描画したフレーム数の累計。 */
  framesRendered: number;
  /** Viewer2D に渡した imageIds が差し替わった回数（= setStack 相当）。 */
  setStackCalls: number;
}

const xaCineStats: XaCineStats = {
  measuredFps: 0,
  nominalFps: 0,
  fpsSource: "",
  framesRendered: 0,
  setStackCalls: 0,
};

/** シネ側から実測値を書き込む（DEV のみ意味を持つ。本番ビルドでも無害）。 */
export function reportXaCineStats(patch: Partial<XaCineStats>): void {
  Object.assign(xaCineStats, patch);
}

/** スタック差し替えを数える（XA でフレーム送りのたびに増えていたら配線ミス）。 */
export function countStackSwap(): void {
  xaCineStats.setStackCalls += 1;
}

function getXaCineStats(): XaCineStats {
  return { ...xaCineStats };
}

/**
 * 表示中画像の**実画素値**の範囲（キャンバスの見た目ではなくデータそのもの）。
 *
 * <p>「見た目が真っ白/真っ黒」なとき、原因が**データ**なのか **VOI の当て方**なのかを
 * 切り分けるための唯一の手段。合成画像（ThickSlab / DSA）で値空間が変わるときに要る。
 */
export interface ImagePixelRange {
  viewportId: string;
  imageId: string | null;
  min: number;
  max: number;
  mean: number;
  /** ビューポートに適用中の voiRange（[lower, upper]）。未設定なら null。 */
  voiRange: { lower: number; upper: number } | null;
  /** この imageId に対して metaData が返す voiLutModule（プロバイダの解決結果）。 */
  voiLutModule: unknown;
  /**
   * **画素配列の実体**（`fw/angio-design.md` §6.8）。
   *
   * <p>🚨 「画素は正しいのに真っ黒」を切り分けるために要る。値だけ見ていると
   * `min`/`max`/`mean` が妥当なので正常に見えるが、**配列の長さや型が rows×columns と
   * 食い違っていると GPU へのアップロードが黙って捨てられ、画面だけが黒くなる**
   * （`WebGL texImage2D: ArrayBufferView not big enough`）。長さと型を数値で出す。
   */
  pixels: {
    length: number;
    /** `rows * columns`（1 チャンネルぶんの期待値）。 */
    expected: number;
    ctor: string;
    bytesPerElement: number;
    rows: number;
    columns: number;
    /** DICOM 由来の成分数と、cornerstone が色と見なしているか。 */
    samplesPerPixel: number | null;
    numberOfComponents: number | null;
    color: boolean | null;
    rgba: boolean | null;
    dataType: string | null;
    bitsAllocated: number | null;
  } | null;
}

/** `cache.getImage()` が返すもののうち、ここで読む分だけ。 */
interface ImageLike {
  getPixelData?: () => ArrayLike<number>;
  rows?: number;
  columns?: number;
  numberOfComponents?: number;
  color?: boolean;
  rgba?: boolean;
  dataType?: string;
  bitsAllocated?: number;
}

function getImagePixelRange(): ImagePixelRange[] {
  const engine = getRenderingEngine(ENGINE_ID);
  if (!engine) return [];
  const out: ImagePixelRange[] = [];
  for (const vp of engine.getViewports()) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const anyVp = vp as any;
    const imageId: string | null = anyVp.getCurrentImageId?.() ?? null;
    let min = NaN;
    let max = NaN;
    let mean = NaN;
    let pixels: ImagePixelRange["pixels"] = null;
    try {
      const img = imageId ? (cache.getImage(imageId) as unknown as ImageLike) : null;
      const px = img?.getPixelData?.();
      if (img && px) {
        pixels = {
          length: px.length,
          expected: (img.rows ?? 0) * (img.columns ?? 0),
          ctor: (px as object).constructor?.name ?? "?",
          bytesPerElement: (px as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 0,
          rows: img.rows ?? 0,
          columns: img.columns ?? 0,
          samplesPerPixel: (metaData.get("imagePixelModule", imageId!) as { samplesPerPixel?: number } | undefined)?.samplesPerPixel ?? null,
          numberOfComponents: img.numberOfComponents ?? null,
          color: img.color ?? null,
          rgba: img.rgba ?? null,
          dataType: img.dataType ?? null,
          bitsAllocated: img.bitsAllocated ?? null,
        };
      }
      if (px && px.length) {
        min = Number.POSITIVE_INFINITY;
        max = Number.NEGATIVE_INFINITY;
        let sum = 0;
        for (let i = 0; i < px.length; i++) {
          const v = px[i];
          if (v < min) min = v;
          if (v > max) max = v;
          sum += v;
        }
        mean = sum / px.length;
      }
    } catch {
      /* 取得できなければ NaN のまま */
    }
    const range = (anyVp.getProperties?.() ?? {}).voiRange ?? null;
    const voiLutModule = imageId ? (metaData.get("voiLutModule", imageId) ?? null) : null;
    out.push({ viewportId: vp.id, imageId, min, max, mean, voiRange: range, voiLutModule, pixels });
  }
  return out;
}

/** QLV（左室造影）の検証用スナップショット。`fw/angio-design.md` §9.2 / A5b。 */
export interface QlvDebugSnapshot {
  /** ED/ES に選んでいるフレーム（0 origin）。 */
  edFrame: number;
  esFrame: number;
  /** 提案のままか、人が選び直したか。 */
  framesManual: boolean;
  /** ED/ES 提案の警告。 */
  frameWarnings: string[];
  /** 造影面積の時系列（提案の根拠。**数値で突き合わせるために出す**）。 */
  areaCurve: number[];
  /** 輪郭の点数。 */
  edPoints: number;
  esPoints: number;
  /** 結果。未算出なら null。 */
  result: {
    ejectionFraction: number;
    edvMl: number | null;
    esvMl: number | null;
    edVolumePx3: number;
    esVolumePx3: number;
    edAreaPx2: number;
    esAreaPx2: number;
    edLongAxisPx: number;
    kennedyEf: number | null;
    unit: string;
    warnings: string[];
    /** 壁運動の弦（正規化済み）。 */
    wallMotion: number[] | null;
    wallMotionMethod: string | null;
  } | null;
  /** 輪郭パネルの座標変換（画面 px = (画像 px − c0) × scale）。 */
  view: { cx0: number; cy0: number; cw: number; ch: number; scale: number; dw: number; dh: number } | null;
}

let qlvSnapshot: QlvDebugSnapshot | null = null;

/** QLV ダイアログ／輪郭パネルから呼ぶ（DEV 以外では読まれない）。 */
export function publishQlvSnapshot(patch: Partial<QlvDebugSnapshot> | null): void {
  if (!import.meta.env.DEV) return;
  qlvSnapshot = patch ? ({ ...(qlvSnapshot ?? {}), ...patch } as QlvDebugSnapshot) : null;
}

function getQlvState(): QlvDebugSnapshot | null {
  return qlvSnapshot;
}

/** IVUS / OCT 同期（A8）の検証用スナップショット。`fw/angio-design.md` §12。 */
export interface IvusSyncDebugSnapshot {
  tomoSeriesUid: string;
  angioSeriesUid: string | null;
  tomoFrame: number;
  tomoFrameCount: number;
  angioFrame: number;
  angioFrameCount: number;
  /** タグから作った引き抜きの幾何。出せなければ null。 */
  geometry: {
    startFrame: number;
    stopFrame: number;
    frameRate: number;
    pullbackRateMmPerS: number;
    lengthMm: number;
  } | null;
  /** 幾何を出せない理由（`noPullbackRate` 等）。 */
  unavailable: string | null;
  /**
   * アンギオ側の空間校正（列・行）。未校正なら null＝経路上の位置を出さない。
   * 🔴 **平均して 1 値に潰さない**（斜めの経路で長さがずれる）。
   */
  mmPerPxCol: number | null;
  mmPerPxRow: number | null;
  pathPointsPx: [number, number][];
  pathLengthMm: number | null;
  /** 経路長 / 引き抜き長。**経路の引き間違いの唯一の手掛かり**。 */
  pathLengthRatio: number | null;
  /** いまの断層フレームに対応するプルバック距離 [mm]。 */
  distanceMm: number | null;
  markerPx: { x: number; y: number; clamped: boolean } | null;
  /** 対応づけの精度の目安 [mm]（心拍による縦方向運動を無視した近似）。 */
  accuracyMm: number;
}

let ivusSyncSnapshot: IvusSyncDebugSnapshot | null = null;

/** IVUS 同期ダイアログから呼ぶ（DEV 以外では読まれない）。 */
export function publishIvusSyncSnapshot(patch: Partial<IvusSyncDebugSnapshot> | null): void {
  if (!import.meta.env.DEV) return;
  ivusSyncSnapshot = patch ? ({ ...(ivusSyncSnapshot ?? {}), ...patch } as IvusSyncDebugSnapshot) : null;
}

function getIvusSyncState(): IvusSyncDebugSnapshot | null {
  return ivusSyncSnapshot;
}

/**
 * TIMI フレームカウント（A15）の検証用スナップショット。`fw/angio-design.md` §24。
 *
 * <p>🔑 **「出さないことの検査」ができる形にしてある**——この機能の要点は
 * 「撮影レートが分からなければ換算値を出さない」「到達 ≤ 開始 なら結果を出さない」なので、
 * `result` が null であることと、その理由（段の `reasonKey`）を突き合わせられるようにする。
 */
export interface TimiDebugSnapshot {
  /** どのフレームを見ているときの状態か（フレーム取り違えは数値からは判別できない）。 */
  imageId: string | null;
  seriesUid: string;
  vessel: string | null;
  startFrame: number | null;
  endFrame: number | null;
  /** 到達をどう決めたか（候補から採ったか手で入れたか）。 */
  endSelection: string | null;
  currentFrame: number;
  frameCount: number;
  fps: number;
  /** 撮影レートの出自。`"default"` は**タグが無い**＝換算値を出せない。 */
  fpsSource: string;
  /** 各フレームの開始時刻 [ms]（換算の材料そのもの）。 */
  frameTimesMs: number[];
  /** 時間輝度カーブの ROI（画像 px）。**無ければカーブも作らない**。 */
  roi: { x0: number; y0: number; x1: number; y1: number } | null;
  /** ROI を引いたときに見ていたフレーム（体動の影響を後から見るため）。 */
  roiFrame: number | null;
  /** 時間輝度カーブ（間引き済み）。ROI が無ければ空。 */
  intensityCurve: { frame: number; value: number }[];
  /** 到達フレームの**候補**（人が押すまで結果には入らない）。 */
  candidateFrame: number | null;
  /** 結果。出せない条件では null。 */
  result: {
    vessel: string;
    startFrame: number;
    endFrame: number;
    frames: number;
    elapsedMs: number | null;
    tfc30: number | null;
    ctfc: number | null;
    fps: number;
    fpsSource: string;
    rateUniform: boolean;
    unit: string;
    method: string;
    warnings: string[];
  } | null;
  /** 段の状態（レールの検査用）。 */
  steps: { id: string; state: string; reasonKey: string | null }[];
}

let timiSnapshot: TimiDebugSnapshot | null = null;

/** TIMI ダイアログから呼ぶ（DEV 以外では読まれない）。 */
export function publishTimiSnapshot(patch: Partial<TimiDebugSnapshot> | null): void {
  if (!import.meta.env.DEV) return;
  timiSnapshot = patch ? ({ ...(timiSnapshot ?? {}), ...patch } as TimiDebugSnapshot) : null;
}

function getTimiState(): TimiDebugSnapshot | null {
  return timiSnapshot;
}

/**
 * 画像ピクセル → キャンバス上の相対位置（0〜1）。
 *
 * <p>実機検証で「**この画素の上を**クリック/ドラッグする」ために要る。真値が画素で分かっている
 * ファントム（GNBP-XA-3 の `branchesPx`）に対して、画面中央からの決め打ちではなく
 * **狙った解剖位置**を指せるようになる。
 *
 * <p>変換は viewport の `worldToCanvas` に任せる（ズーム・パン・反転を自前で再現しない）。
 */
function imagePixelsToCanvasFraction(
  points: readonly (readonly [number, number])[],
): { fx: number; fy: number }[] | null {
  const engine = getRenderingEngine(ENGINE_ID);
  const vp = engine?.getViewports?.()[0] as unknown as {
    getImageData?: () => { origin?: number[]; direction?: number[]; spacing?: number[] } | undefined;
    worldToCanvas?: (w: number[]) => number[];
    canvas?: HTMLCanvasElement;
  } | undefined;
  const data = vp?.getImageData?.();
  const canvas = vp?.canvas;
  if (!vp?.worldToCanvas || !data?.origin || !data.direction || !data.spacing || !canvas) return null;
  const o = data.origin;
  const dir = data.direction;
  const sp = data.spacing;
  const out: { fx: number; fy: number }[] = [];
  for (const [col, row] of points) {
    const w = [0, 1, 2].map((k) => o[k] + col * sp[0] * dir[k] + row * sp[1] * dir[3 + k]);
    const c = vp.worldToCanvas(w);
    out.push({ fx: c[0] / canvas.clientWidth, fy: c[1] / canvas.clientHeight });
  }
  return out;
}

/**
 * 幾何 3D ウィンドウの画素統計を取るための口。
 *
 * <p>🚨 **DOM だけを見る検査は黒い画面を通す。** canvas の存在・WebGL コンテキスト・
 * シーンの物体数・表示中の数値がすべて合格したまま 3D が真っ黒だったことがある
 * （カメラの視線と view-up が平行になって退化していた）。**描かれた画素を数える**。
 */
let geometry3dProbe: (() => Geometry3DPixelStats | null) | null = null;

export function publishGeometry3dProbe(fn: (() => Geometry3DPixelStats | null) | null): void {
  if (!import.meta.env.DEV) return;
  geometry3dProbe = fn;
}

/**
 * 開いている 3D（vtk）の描画の実測（静止 1 フレームの時間・操作中の縮小倍率・縮小描画の状態）。
 * 3D が開いていない・vtk の内部に届かない場合は null。
 */
let render3dProbe: (() => VtkRenderStats | null) | null = null;

export function publishRender3dStats(fn: (() => VtkRenderStats | null) | null): void {
  if (!import.meta.env.DEV) return;
  render3dProbe = fn;
}

/** 3D の表示中の配列と、キャッシュ側の元の配列（切り取りの検査用・dev のみ）。 */
export interface Viewer3dVolumeProbe {
  dims: number[];
  spacing: number[];
  origin: number[];
  direction: number[];
  data: ArrayLike<number>;
  cache: ArrayLike<number>;
}
let volume3dProbe: (() => Viewer3dVolumeProbe | null) | null = null;
export function publishViewer3dVolume(fn: (() => Viewer3dVolumeProbe | null) | null): void {
  if (!import.meta.env.DEV) return;
  volume3dProbe = fn;
}
function getViewer3dVolume(): Viewer3dVolumeProbe | null {
  return volume3dProbe ? volume3dProbe() : null;
}

function getRender3dStats(): VtkRenderStats | null {
  return render3dProbe ? render3dProbe() : null;
}

/** 開いている 3D の色関数・不透明度関数を 256 段に焼いたもの（RGBA の並び・値域は全範囲）。LUT の検査用（dev のみ）。 */
let lut3dProbe: (() => { rgba: number[]; range: [number, number]; window: { center: number; width: number }; cine?: unknown } | null) | null = null;

export function publishLut3dProbe(fn: (() => { rgba: number[]; range: [number, number]; window: { center: number; width: number }; cine?: unknown } | null) | null): void {
  if (!import.meta.env.DEV) return;
  lut3dProbe = fn;
}

/** 3D のシーン（置いた計測・メッシュ）の中身。校正の同期で消えないことを見る（dev のみ・automator 用）。 */
function getScene3d(): { measurements: { a: number[]; b: number[]; distMm: number }[]; objects: { name: string; volumeMm3?: number }[] } {
  return {
    measurements: getMeasurements().map((m) => ({ a: [...m.a], b: [...m.b], distMm: m.distMm })),
    objects: getSceneObjects().map((o) => ({ name: o.name, volumeMm3: o.volumeMm3 })),
  };
}
/** 3D に計測 1 本とメッシュ（球）1 つを置く（dev のみ・automator 用）。 */
function addSceneForTest3d(a: [number, number, number], b: [number, number, number], center: [number, number, number], radiusMm: number): void {
  addMeasurement3D(a, b);
  const sp = vtkSphereSource.newInstance({ radius: radiusMm, center, thetaResolution: 24, phiResolution: 24 }).getOutputData();
  addMeshObject(sp, { name: "test-sphere" });
}

/** 3D のシーンの ROI（名前・id・格子・前景ボクセル数）。ROI で切る検査用（dev のみ）。 */
function listRoisForTest3d(): { id: string; name: string; geom: VolumeGeom; count: number }[] {
  return getSceneObjects()
    .filter((o) => o.kind === "roi")
    .flatMap((o) => {
      const lv = getObjectLabelVolume(o.id);
      if (!lv) return [];
      let count = 0;
      for (let i = 0; i < lv.data.length; i++) if (lv.data[i] !== 0) count++;
      return [{ id: o.id, name: o.name, geom: lv.geom, count }];
    });
}
/** ROI の前景のボクセル添字（z-major）。 */
function roiMaskForTest3d(id: string): number[] | null {
  const lv = getObjectLabelVolume(id);
  if (!lv) return null;
  const out: number[] = [];
  for (let i = 0; i < lv.data.length; i++) if (lv.data[i] !== 0) out.push(i);
  return out;
}
/** 任意の格子の直方体 ROI（添字 [i0,i1] [j0,j1] [k0,k1] を含む）を 3D に足す。表示の格子と違う格子の検査用（dev のみ）。 */
function addRoiBoxForTest3d(geom: VolumeGeom, box: [number, number, number, number, number, number], name: string): string | null {
  const [nx, ny, nz] = geom.dims;
  const data = new Uint8Array(nx * ny * nz);
  for (let k = box[4]; k <= box[5]; k++) for (let j = box[2]; j <= box[3]; j++) for (let i = box[0]; i <= box[1]; i++) data[(k * ny + j) * nx + i] = 1;
  return addRoiObject({ geom, data, voxelMm3: geom.spacing[0] * geom.spacing[1] * geom.spacing[2] }, { name });
}

/** 任意の格子の ROI を、前景の連（[開始の添字, 長さ, …]。x が最速の通し番号）から 3D に足す。形を式で作る検査用（dev のみ）。 */
function addRoiRunsForTest3d(geom: VolumeGeom, runs: number[], name: string): string | null {
  const data = new Uint8Array(geom.dims[0] * geom.dims[1] * geom.dims[2]);
  for (let i = 0; i + 1 < runs.length; i += 2) data.fill(1, runs[i], runs[i] + runs[i + 1]);
  return addRoiObject({ geom, data, voxelMm3: geom.spacing[0] * geom.spacing[1] * geom.spacing[2] }, { name });
}

function getLut3d(): { rgba: number[]; range: [number, number]; window: { center: number; width: number }; cine?: unknown } | null {
  return lut3dProbe ? lut3dProbe() : null;
}

/**
 * 開いている 3D（vtk）の視点・クリップ面を読み、当てるための口（dev のみ・automator 用）。
 * 視点は視線・上・注視点・距離（患者 LPS mm）で返す。当てる側は `VtkVolumeView.applyCamera`・`setClipPlanes` と同じ入力。
 * 3D が開いていなければ null。
 */
export interface Viewer3dControl {
  getState(): {
    position: number[];
    focalPoint: number[];
    viewUp: number[];
    parallelScale: number;
    direction: number[];
    clipPlanes: { origin: number[]; normal: number[] }[];
  };
  applyCamera(req: {
    direction: [number, number, number];
    up: [number, number, number];
    focalPoint: [number, number, number];
    distanceMm?: number;
    projection?: "perspective" | "parallel";
    parallelScaleMm?: number;
  }): { ok: boolean; reason?: string; applied?: unknown };
  setClipPlanes(planes: { origin: [number, number, number]; normal: [number, number, number] }[]): { ok: boolean; reason?: string };
  setCropExtent(extent: number[]): void;
  /** 描画に渡している切り抜きの範囲（添字）。 */
  getCropExtent(): number[] | null;
  setHandlePlanes(planes: number[]): void;
  setShading(on: boolean): void;
  /** 今の状態のまま 1 回描く（画素を読む直前に呼ぶ。視点は変えない）。 */
  render(): void;
  /** 平滑化の状態と、描画（マッパー）の入力の指定範囲の平均・標準偏差（平滑化の検査用）。 */
  /** 点列（患者 LPS mm）の中心線を置く（検査用）。 */
  addCenterline(points: [number, number, number][]): string | null;
  /** ボリュームのアクターが可視か（Surface・Ortho・Slab では偽）。 */
  getVolumeVisible(): boolean | null;
  getSmoothing(): { sigmaMm: number; computing: boolean; progress: number; unavailable?: unknown };
  getMapperInputStats(extent: [number, number, number, number, number, number]): { mean: number; std: number; smoothed: boolean } | null;
  /** 平滑化の要求（画面のスライダーと同じ入口）。 */
  setSmoothing(sigmaMm: number): boolean;
}

let viewer3dControl: Viewer3dControl | null = null;

export function publishViewer3dControl(c: Viewer3dControl | null): void {
  if (!import.meta.env.DEV) return;
  viewer3dControl = c;
}

/**
 * 開いている MPR 窓の 3 面へ、スラブのブレンド・厚み・VR プリセット・陰影を直接掛ける口（dev のみ・automator 用）。
 * 画面の操作（`applyMprSlab`）を通さず、cornerstone の `VolumeViewport` が VR スラブ（COMPOSITE＋厚み＋プリセット＋陰影）を描けるかを測る。
 * 製品の UI には出ない。MPR 窓が開いていなければ null。
 */
export interface MprSlabDebugRequest {
  blend: "COMPOSITE" | "MIP" | "MINIP" | "AVG";
  thicknessMm: number;
  /** cornerstone VR プリセット名（例 "CT-Bone"）。省略で触らない。 */
  preset?: string;
  /** 陰影（プリセット適用後に上書き）。省略で触らない。 */
  shade?: boolean;
}
let mprDebugEngineId: string | null = null;

/** MPR 画面の 3D パネルの目印の読み出し（dev のみ・automator 用）。パネルが閉じていれば null。 */
export interface Mpr3dControl {
  getState(): {
    /** 3D パネルの視点（検査で、患者座標の点の画面の位置を求める）。 */
    camera: { position: number[]; focalPoint: number[]; viewUp: number[]; parallelScale: number } | null;
    center: number[] | null;
    /** 目印のパネル内の CSS 座標（左上原点）。 */
    screen: number[] | null;
    window: { center: number; width: number } | null;
  };
  /** 目印の下の画素を読むときに隠す。 */
  setMarkerVisible(on: boolean): void;
}
let mpr3dControl: Mpr3dControl | null = null;

export function publishMpr3dControl(c: Mpr3dControl | null): void {
  if (!import.meta.env.DEV) return;
  mpr3dControl = c;
}

/** 患者座標の点が、MPR の各面の要素内のどこに出るか（CSS 座標）。 */
function mprWorldToCanvasForTest(world: [number, number, number]): Record<string, number[]> | null {
  if (!import.meta.env.DEV) return null;
  const engine = mprDebugEngineId ? getRenderingEngine(mprDebugEngineId) : undefined;
  if (!engine) return null;
  return Object.fromEntries(
    (engine.getViewports() as unknown as Array<Record<string, any>>).map((vp) => [vp.id, [...vp.worldToCanvas(world)]]),
  );
}

/** MPR の 3 面の今のカメラ（焦点・法線）。 */
function getMprCamerasForTest(): { id: string; focalPoint: number[]; viewPlaneNormal: number[] }[] | null {
  if (!import.meta.env.DEV) return null;
  const engine = mprDebugEngineId ? getRenderingEngine(mprDebugEngineId) : undefined;
  if (!engine) return null;
  return (engine.getViewports() as unknown as Array<Record<string, any>>).map((vp) => {
    const c = vp.getCamera();
    return { id: vp.id, focalPoint: [...c.focalPoint], viewPlaneNormal: [...c.viewPlaneNormal] };
  });
}

/** MPR の 3 面の今の窓・合成方式・スラブ厚。 */
function getMprLookForTest(): { id: string; voi?: { lower: number; upper: number }; blend?: number; slab?: number }[] | null {
  if (!import.meta.env.DEV) return null;
  const engine = mprDebugEngineId ? getRenderingEngine(mprDebugEngineId) : undefined;
  if (!engine) return null;
  return (engine.getViewports() as unknown as Array<Record<string, any>>).map((vp) => ({
    id: vp.id,
    voi: vp.getProperties?.().voiRange,
    blend: vp.getBlendMode?.(),
    slab: vp.getSlabThickness?.(),
  }));
}

export function publishMprControl(engineId: string | null): void {
  if (!import.meta.env.DEV) return;
  mprDebugEngineId = engineId;
}

/** MPR 窓の 3 面の、今のブレンドとスラブ厚（cornerstone が持っている値）。画面操作の結果が実際に届いたかの読み戻し用。 */
function getMprSlabStateForTest(): { blend: number; thicknessMm: number | null; voiLower: number | null; voiUpper: number | null }[] | null {
  if (!import.meta.env.DEV) return null;
  const engine = mprDebugEngineId ? getRenderingEngine(mprDebugEngineId) : undefined;
  if (!engine) return null;
  return (engine.getViewports() as unknown as Array<Record<string, any>>).map((vp) => ({
    blend: vp.getBlendMode?.() ?? -1,
    thicknessMm: vp.getSlabThickness?.() ?? null,
    voiLower: vp.getProperties?.()?.voiRange?.lower ?? null,
    voiUpper: vp.getProperties?.()?.voiRange?.upper ?? null,
  }));
}

function setMprSlabForTest(req: MprSlabDebugRequest): { ok: boolean; reason?: string; viewports?: number; shade?: boolean[] } {
  if (!import.meta.env.DEV) return { ok: false, reason: "dev-only" };
  const engine = mprDebugEngineId ? getRenderingEngine(mprDebugEngineId) : undefined;
  if (!engine) return { ok: false, reason: "no-mpr-engine" };
  const blend =
    req.blend === "MIP"
      ? csEnums.BlendModes.MAXIMUM_INTENSITY_BLEND
      : req.blend === "MINIP"
        ? csEnums.BlendModes.MINIMUM_INTENSITY_BLEND
        : req.blend === "AVG"
          ? csEnums.BlendModes.AVERAGE_INTENSITY_BLEND
          : csEnums.BlendModes.COMPOSITE;
  const shade: boolean[] = [];
  let n = 0;
  for (const vp of engine.getViewports() as unknown as Array<Record<string, any>>) {
    vp.setBlendMode(blend);
    vp.setSlabThickness(req.thicknessMm);
    if (req.preset) vp.setProperties({ preset: req.preset });
    if (req.shade !== undefined) vp.getDefaultActor?.()?.actor?.getProperty?.()?.setShade?.(req.shade);
    shade.push(!!vp.getDefaultActor?.()?.actor?.getProperty?.()?.getShade?.());
    vp.render();
    n++;
  }
  return { ok: n > 0, viewports: n, shade };
}

/**
 * 開いている 3D 窓へ「プラグインが指定した視点・クリップ面」を書き込む（dev のみ・検査用）。
 * 起動コンテキストの `pluginView` を書き換えて知らせる。host API（出所を host が入れる）と同じ経路で窓に届く。
 */
function setViewer3dPluginView(view: object, ctxPatch?: object): boolean {
  if (!import.meta.env.DEV) return false;
  try {
    const raw = localStorage.getItem("graphy-viewer3d-ctx");
    if (!raw) return false;
    const ctx = JSON.parse(raw) as Record<string, unknown>;
    const next = { ...ctx, ...(ctxPatch ?? {}), pluginView: view, ts: Date.now() };
    localStorage.setItem("graphy-viewer3d-ctx", JSON.stringify(next));
    const bc = new BroadcastChannel("graphy-viewer3d");
    bc.postMessage({ type: "updated" });
    bc.close();
    return true;
  } catch {
    return false;
  }
}

function getViewer3dState(): ReturnType<Viewer3dControl["getState"]> | null {
  return viewer3dControl ? viewer3dControl.getState() : null;
}

function applyViewer3dCamera(req: Parameters<Viewer3dControl["applyCamera"]>[0]): ReturnType<Viewer3dControl["applyCamera"]> | null {
  return viewer3dControl ? viewer3dControl.applyCamera(req) : null;
}

function renderViewer3d(): void {
  viewer3dControl?.render();
}

function setViewer3dShading(on: boolean): void {
  viewer3dControl?.setShading(on);
}

/** ボリュームのアクターが可視か（Surface・Ortho・Slab では偽）。検査用。 */
function getVolumeVisible(): boolean | null {
  return viewer3dControl ? viewer3dControl.getVolumeVisible() : null;
}
function getViewer3dSmoothing(): ReturnType<Viewer3dControl["getSmoothing"]> | null {
  return viewer3dControl ? viewer3dControl.getSmoothing() : null;
}
function setViewer3dSmoothing(sigmaMm: number): boolean {
  return viewer3dControl ? viewer3dControl.setSmoothing(sigmaMm) : false;
}
function getViewer3dMapperInput(extent: Parameters<Viewer3dControl["getMapperInputStats"]>[0]): ReturnType<Viewer3dControl["getMapperInputStats"]> {
  return viewer3dControl ? viewer3dControl.getMapperInputStats(extent) : null;
}

/**
 * シーンの物体ごとの面の統計（検査用）。center を渡すと、頂点の中心からの距離（最小・最大・平均）も返す。
 * 頂点そのものは大きいので返さず、ページ内で集計する。
 */
function getSceneMeshStats(center?: [number, number, number]): {
  id: string;
  name: string;
  kind: string;
  origin: string | null;
  threshold: number | null;
  opacity: number;
  color: [number, number, number];
  visible: boolean;
  volumeMm3: number | null;
  surfaceAreaMm2: number | null;
  numTriangles: number | null;
  r: { min: number; max: number; mean: number } | null;
  centroid: [number, number, number] | null;
}[] {
  return getSceneObjects().map((o) => {
    const pd = getObjectPolyData(o.id);
    const pts = pd?.getPoints?.()?.getData?.() as ArrayLike<number> | undefined;
    let r: { min: number; max: number; mean: number } | null = null;
    let centroid: [number, number, number] | null = null;
    if (pts && pts.length >= 3) {
      const n = pts.length / 3;
      const c: [number, number, number] = [0, 0, 0];
      for (let i = 0; i < pts.length; i += 3) for (let a = 0; a < 3; a++) c[a] += pts[i + a] / n;
      centroid = c;
      if (center) {
        let mn = Infinity, mx = -Infinity, sum = 0;
        for (let i = 0; i < pts.length; i += 3) {
          const d = Math.hypot(pts[i] - center[0], pts[i + 1] - center[1], pts[i + 2] - center[2]);
          if (d < mn) mn = d;
          if (d > mx) mx = d;
          sum += d;
        }
        r = { min: mn, max: mx, mean: sum / n };
      }
    }
    return {
      id: o.id,
      name: o.name,
      kind: o.kind,
      origin: o.source?.origin ?? null,
      threshold: o.source?.threshold?.value ?? null,
      opacity: o.opacity,
      color: o.color,
      visible: o.visible,
      volumeMm3: o.volumeMm3 ?? null,
      surfaceAreaMm2: o.surfaceAreaMm2 ?? null,
      numTriangles: o.numTriangles ?? null,
      r,
      centroid,
    };
  });
}

function addViewer3dCenterline(points: [number, number, number][]): string | null {
  return viewer3dControl ? viewer3dControl.addCenterline(points) : null;
}

function getViewer3dCropExtent(): number[] | null {
  return viewer3dControl?.getCropExtent() ?? null;
}

function setViewer3dHandlePlanes(planes: number[]): void {
  viewer3dControl?.setHandlePlanes(planes);
}

function setViewer3dCropExtent(extent: number[]): void {
  viewer3dControl?.setCropExtent(extent);
}

function setViewer3dClipPlanes(planes: Parameters<Viewer3dControl["setClipPlanes"]>[0]): ReturnType<Viewer3dControl["setClipPlanes"]> | null {
  return viewer3dControl ? viewer3dControl.setClipPlanes(planes) : null;
}

/** シネマティック（パストレース）の描画の実測。オーバーレイが動いていないときは null。 */
let cinematicProbe: (() => CinematicStats | null) | null = null;

export function publishCinematicStats(fn: (() => CinematicStats | null) | null): void {
  if (!import.meta.env.DEV) return;
  cinematicProbe = fn;
}

function getCinematicStats(): CinematicStats | null {
  return cinematicProbe ? cinematicProbe() : null;
}

/**
 * 縮小率ごとの 1 フレームの実時間を測る（費用が画素数に比例するという前提の検証用）。
 * 各 k で描いて GPU の完了まで待つ。終わったら縮小率 1・蓄積 0 に戻す。動いていなければ null。
 */
let cinematicBench: ((ks: number[]) => { k: number; ms: number }[]) | null = null;

export function publishCinematicBench(fn: ((ks: number[]) => { k: number; ms: number }[]) | null): void {
  if (!import.meta.env.DEV) return;
  cinematicBench = fn;
}

/** 操作中の縮小率を k に固定する／null で解除（検証用。オーバーレイが動いていなければ何もしない）。 */
let cinematicForce: ((k: number | null) => void) | null = null;

export function publishCinematicForce(fn: ((k: number | null) => void) | null): void {
  if (!import.meta.env.DEV) return;
  cinematicForce = fn;
}

function forceCinematicScale(k: number | null): boolean {
  if (!cinematicForce) return false;
  cinematicForce(k);
  return true;
}

function benchCinematicFrames(ks: number[]): { k: number; ms: number }[] | null {
  return cinematicBench ? cinematicBench(ks) : null;
}

/**
 * シネマティックの 3D テクスチャの検査用の操作（オーバーレイが動いているときだけ）。dev ビルドのみ。
 * 予算の上書きは次の開始（オーバーレイの作り直し）から効く。
 */
export interface CinematicTexControl {
  stats(): CinematicTexStats | null;
  loseContext(): boolean;
  readTexLayer(z: number): Float32Array | null;
  setSeedOffset(n: number): void;
  /** 乱数の種を変えたあと、蓄積をやり直す。 */
  reset(): void;
  frameCount(): number;
  setOpacityCorrection(on: boolean): void;
  primarySteps(): number | null;
  /** ROI の色で塗る状態（番号と物体の対応・テクスチャの大きさ・上げ直した回数）。 */
  labels(): CinematicLabelStats;
  readLabelLayer(z: number): Uint8Array | null;
  setLabelFilter(mode: "nearest" | "linear"): void;
}
export interface CinematicLabelStats {
  on: boolean;
  /** 番号 l の物体は ids[l − 1]。 */
  ids: string[];
  dims: [number, number, number] | null;
  bytes: number;
  uploads: number;
  lutUploads: number;
  state: string;
}
export interface CinematicTexStats {
  texDims: [number, number, number];
  srcDims: [number, number, number];
  spacingMm: [number, number, number];
  gpuBytes: number;
  textureBytes: number;
  budgetBytes: number | null;
  budgetSource: string;
  reason: string;
  lost: boolean;
  failure: string | null;
}
let cinematicTex: CinematicTexControl | null = null;
export function publishCinematicTexture(c: CinematicTexControl | null): void {
  if (!import.meta.env.DEV) return;
  cinematicTex = c;
}
/** 予算の上書き（検査用）。bytes=null で上書きなし。forceFull は予算を無視して元の解像度（3D テクスチャの上限だけ守る）。 */
let cinematicBudgetOverride: { bytes: number | null; forceFull: boolean } = { bytes: null, forceFull: false };
export function getCinematicBudgetOverride(): { bytes: number | null; forceFull: boolean } {
  return import.meta.env.DEV ? cinematicBudgetOverride : { bytes: null, forceFull: false };
}

function getGeometry3dStats(): Geometry3DPixelStats | null {
  return geometry3dProbe ? geometry3dProbe() : null;
}

/**
 * いま選択（ハイライト）されている注釈の UID。
 *
 * <p>🚨 「画像で示す」（§8.7.1）が効いたことは、**画面の色だけでは機械で確かめられない**
 * ——線が 1 本色を変えるだけなので、画素の統計にはほとんど出ない。選択の実体
 * （Cornerstone の annotation selection）を読む。
 */
function getSelectedAnnotations(): string[] {
  try {
    return [...(csAnnotation.selection.getAnnotationsSelected() ?? [])];
  } catch {
    return [];
  }
}

/**
 * 各注釈の形（`handles.points` と輪郭の `polyline`）を、表示中のビューポートの canvas 座標（CSS px）で返す。
 *
 * <p>ROI を内側のドラッグで動かしたとき、**全点がドラッグ量だけ平行移動したか**を数値で突き合わせる口
 * （`automator/src/spike/roiMoveCheck.ts`）。参照画像を表示しているビューポートで変換する。
 */
function getAnnotationCanvasPoints(): Array<{
  uid: string;
  tool: string;
  points: number[][];
  polyline: number[][];
  /** 統計の文字ボックスの外接矩形 [左上, 右下]。上流はここを先に掴む（ハンドル扱い）。 */
  textBox: number[][] | null;
}> {
  const engine = getRenderingEngine(ENGINE_ID);
  if (!engine) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const anns = ((csAnnotation.state as any).getAllAnnotations?.() ?? []) as any[];
  return anns.map((a) => {
    const ref = a?.metadata?.referencedImageId as string | undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vp = engine.getViewports().find((v: any) => v.getCurrentImageId?.() === ref) ?? engine.getViewports()[0];
    const toCanvas = (w: number[]) => Array.from(vp.worldToCanvas(w as [number, number, number]));
    return {
      uid: (a?.annotationUID as string) ?? "",
      tool: (a?.metadata?.toolName as string) ?? "",
      points: ((a?.data?.handles?.points ?? []) as number[][]).map(toCanvas),
      polyline: ((a?.data?.contour?.polyline ?? []) as number[][]).map(toCanvas),
      textBox: (() => {
        const bb = a?.data?.handles?.textBox?.worldBoundingBox;
        return bb ? [toCanvas(bb.topLeft), toCanvas(bb.bottomRight)] : null;
      })(),
    };
  });
}

/** 各注釈の頂点を**患者座標（world・mm）**のまま返す（別シリーズへ写した位置を式と突き合わせる口。`roiTransferCheck.ts`）。 */
function getAnnotationWorldPoints(): Array<{ uid: string; tool: string; refImageId: string | null; points: number[][]; polyline: number[][] }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const anns = ((csAnnotation.state as any).getAllAnnotations?.() ?? []) as any[];
  return anns.map((a) => ({
    uid: (a?.annotationUID as string) ?? "",
    tool: (a?.metadata?.toolName as string) ?? "",
    refImageId: (a?.metadata?.referencedImageId as string | undefined) ?? null,
    points: ((a?.data?.handles?.points ?? []) as number[][]).map((p) => [p[0], p[1], p[2]]),
    polyline: ((a?.data?.contour?.polyline ?? []) as number[][]).map((p) => [p[0], p[1], p[2]]),
  }));
}

/**
 * ROI 統計の**同じ ROI に対する 2 つの読み口**を並べて返す（automator の切り分け用）。
 *
 * <p>表示（`annotation.data` をキーにした WeakMap）と問い合わせ（annotationUID の Map）が
 * 食い違うと「画面の値とプラグインの値が違う」になる。どちらが古いのかを機械的に見る口。
 */
function getRoiStatsPair(): Array<{
  uid: string;
  tool: string;
  refImageId: string | null;
  byUidMean: number | null;
  byDataMean: number | null;
  byUidSamples: number | null;
  byDataSamples: number | null;
  sameEntry: boolean;
}> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const anns = ((csAnnotation.state as any).getAllAnnotations?.() ?? []) as any[];
  return anns.map((a) => {
    const uid = (a?.annotationUID as string) ?? "";
    const byUid = getRoiStats(uid);
    const byData = getRoiStatsByData(a?.data);
    return {
      uid,
      tool: (a?.metadata?.toolName as string) ?? "",
      refImageId: (a?.metadata?.referencedImageId as string) ?? null,
      byUidMean: byUid?.values?.mean ?? null,
      byDataMean: byData?.values?.mean ?? null,
      byUidSamples: byUid?.geometry.sampleCount ?? null,
      byDataSamples: byData?.geometry.sampleCount ?? null,
      sameEntry: !!byUid && byUid === byData,
    };
  });
}

/**
 * 注釈ごとの、ツールが実際に見る `textBoxVisibility`（統計の文字を出すか）と、出さない印（`createRoi({ showStats: false })`）の有無。
 * 印の有無と実際の表示設定が一致しているかを、automator が全 ROI について突き合わせる。
 */
function getRoiTextBoxVisibility(): Array<{ uid: string; tool: string; textBoxVisibility: boolean | null; statsOffMark: boolean }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const anns = ((csAnnotation.state as any).getAllAnnotations?.() ?? []) as any[];
  return anns.map((a) => {
    const uid = (a?.annotationUID as string) ?? "";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const v = (csAnnotation.config.style as any).getStyleProperty("textBoxVisibility", { annotationUID: uid, toolName: a?.metadata?.toolName });
    return {
      uid,
      tool: (a?.metadata?.toolName as string) ?? "",
      textBoxVisibility: typeof v === "boolean" ? v : null,
      statsOffMark: isStatsOff(getRoiMaskMeta(uid)?.custom),
    };
  });
}

/**
 * 対照用: 既存の注釈（点を持つ最初の 1 件）を複製し、出自の印の無い ROI として足す（利用者が描いた ROI と同じ。本体の追加イベントを通る）。
 * 複製は少しずらして置く。置けなければ null。
 */
function addPlainRoiForTest(): string | null {
  const engine = getRenderingEngine(ENGINE_ID);
  const vp = engine?.getViewports()[0];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const src = (((csAnnotation.state as any).getAllAnnotations?.() ?? []) as any[]).find((a) => a?.data?.handles?.points?.length >= 1);
  if (!vp?.element || !src) return null;
  const uid = `debug-plain-${Date.now()}`;
  const shift = (p: number[]) => [p[0] + 5, p[1] + 5, p[2]];
  const copy = {
    annotationUID: uid,
    highlighted: false,
    invalidated: true,
    isLocked: false,
    isVisible: true,
    metadata: { ...src.metadata },
    data: {
      ...src.data,
      cachedStats: {},
      handles: { ...src.data.handles, points: (src.data.handles.points as number[][]).map(shift), textBox: undefined },
      ...(src.data.contour ? { contour: { ...src.data.contour, polyline: (src.data.contour.polyline as number[][]).map(shift) } } : {}),
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (csAnnotation.state as any).addAnnotation(copy, vp.element);
  return uid;
}

/**
 * 画素間隔の照合（fw/viewer-2d-architecture.md「world の基準の間隔」）。表示中の各ビューポートについて、
 * Cornerstone が画像に付けた間隔・描画の間隔・imagePlaneModule（校正の差し込み後）・loaderSpacingFor を並べ、
 * 既知の画素 (10, 20) の中心を描画の world へ写してから、各経路で画素へ戻した値を返す（正しければ 10.5, 20.5）。
 */
function getSpacingProbe() {
  const engine = getRenderingEngine(ENGINE_ID);
  if (!engine) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return engine.getViewports().map((vp: any) => {
    const id = vp.getCurrentImageId?.() as string | undefined;
    if (!id) return { viewportId: vp.id, imageId: null };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const img = cache.getImage(id) as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const plane = metaData.get("imagePlaneModule", id) as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const d = vp.getImageData?.() as any;
    const calib = calibrationForImageId(id);
    const loader = loaderSpacingFor(id);
    let world: number[] | null = null;
    try {
      world = Array.from(d.imageData.indexToWorld([10, 20, 0]) as number[]);
    } catch { /* ignore */ }
    const round = (v: number) => Math.round(v * 1e4) / 1e4;
    const via = (fn: () => ArrayLike<number> | null | undefined) => {
      try {
        const r = fn();
        return r ? [round(r[0]), round(r[1])] : null;
      } catch {
        return null;
      }
    };
    return {
      viewportId: vp.id,
      imageId: id,
      imageSpacing: img ? { row: img.rowPixelSpacing ?? null, col: img.columnPixelSpacing ?? null } : null,
      renderSpacing: d?.spacing ? Array.from(d.spacing as number[]) : null,
      planeModule: plane ? { row: plane.rowPixelSpacing ?? null, col: plane.columnPixelSpacing ?? null, ipp: plane.imagePositionPatient ?? null } : null,
      loaderSpacing: loader,
      calibration: calib ? { tier: calib.tier, source: calib.source, mmPerPxRow: calib.mmPerPxRow, mmPerPxCol: calib.mmPerPxCol } : null,
      world,
      // Length ツールと同じ計算で、横 40 画素・縦 20 画素の線を測る（表示 = world の長さ ÷ scale）
      lengths: (() => {
        try {
          const w = (i: number, j: number) => Array.from(d.imageData.indexToWorld([i, j, 0]) as number[]);
          const len = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
          const h = [w(10, 20), w(50, 20)];
          const v = [w(10, 20), w(10, 40)];
          const uh = csToolsUtilities.getCalibratedLengthUnitsAndScale(d, [[10, 20, 0], [50, 20, 0]]);
          const uv = csToolsUtilities.getCalibratedLengthUnitsAndScale(d, [[10, 20, 0], [10, 40, 0]]);
          return {
            horizontal40px: { value: round(len(h[0], h[1]) / uh.scale), unit: uh.unit, scale: uh.scale },
            vertical20px: { value: round(len(v[0], v[1]) / uv.scale), unit: uv.unit, scale: uv.scale },
          };
        } catch (e) {
          return { error: String(e) };
        }
      })(),
      // 既知の画素 (10, 20) の中心（左上隅 0 の座標で 10.5, 20.5）に戻るか
      back: world ? {
        imageCoords: via(() => worldToImageCoords(id, world as [number, number, number])),
        fallbackPlane: via(() => [world![0] / (plane?.columnPixelSpacing || 1), world![1] / (plane?.rowPixelSpacing || 1)]),
        fallbackLoader: via(() => [world![0] / loader.col, world![1] / loader.row]),
      } : null,
    };
  });
}

/**
 * 読み込みの後で校正した場合（カテーテル・定規）の照合。表示中のシリーズに人の校正 {@code mmPerPx} を一時的に入れ、
 * 計測ツールに渡る倍率で横 40 画素・縦 20 画素の線を測る（world は作り直されない）。終わったら校正を外す。
 */
function probeUserCalibration(mmPerPx: number) {
  const engine = getRenderingEngine(ENGINE_ID);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vp = engine?.getViewports()[0] as any;
  const id = vp?.getCurrentImageId?.() as string | undefined;
  const series = vp ? getViewerContext(vp.id)?.seriesUid : undefined;
  if (!vp || !id || !series) return null;
  setXaUserCalibration(series, { mmPerPx, method: "catheter", note: "probe" });
  try {
    const payload = metaData.get("calibratedPixelSpacing", id) as { type: string; scale: number } | undefined;
    const d = vp.getImageData();
    const w = (i: number, j: number) => Array.from(d.imageData.indexToWorld([i, j, 0]) as number[]);
    const len = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const sc = payload?.scale || 1;
    return {
      payload,
      horizontal40px: Math.round((len(w(10, 20), w(50, 20)) / sc) * 1e4) / 1e4,
      vertical20px: Math.round((len(w(10, 20), w(10, 40)) / sc) * 1e4) / 1e4,
    };
  } finally {
    setXaUserCalibration(series, null);
  }
}

/** 存在する segmentation の id 一覧（Mask が出た・消えたの検証用）。 */
function getSegmentationIds(): string[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cs = csSegmentation as any;
  try {
    return ((cs.state.getSegmentations?.() ?? []) as Array<{ segmentationId: string }>).map((s) => s.segmentationId);
  } catch {
    return [];
  }
}

/** アクティブ segmentation の labelmap を数える（スライスごと・segment 値ごと）。Scissors などの塗り範囲の検証用。 */
export interface SegCounts {
  viewportId: string;
  segmentationId: string | null;
  /** stack labelmap: スライスごとの {segment 値: 個数}（0 は除く）。 */
  slices: { index: number; counts: Record<string, number> }[];
  /** 全スライスの合計 {segment 値: 個数}（0 は除く）。 */
  total: Record<string, number>;
}

function getSegCounts(viewportId?: string): SegCounts | null {
  const engine = getRenderingEngine(ENGINE_ID);
  if (!engine) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cs = csSegmentation as any;
  for (const vp of engine.getViewports()) {
    if (viewportId && vp.id !== viewportId) continue;
    const segId: string | undefined = cs.activeSegmentation.getActiveSegmentation?.(vp.id)?.segmentationId;
    if (!segId) continue;
    const ids: string[] = cs.state.getSegmentation?.(segId)?.representationData?.Labelmap?.imageIds ?? [];
    const total: Record<string, number> = {};
    const slices: SegCounts["slices"] = [];
    ids.forEach((id, index) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const img = cache.getImage(id) as any;
      const data = img?.voxelManager?.getScalarData?.() as ArrayLike<number> | undefined;
      if (!data) return;
      const counts: Record<string, number> = {};
      for (let i = 0; i < data.length; i++) {
        const v = data[i];
        if (v) counts[v] = (counts[v] ?? 0) + 1;
      }
      for (const [k, n] of Object.entries(counts)) total[k] = (total[k] ?? 0) + n;
      if (Object.keys(counts).length) slices.push({ index, counts });
    });
    return { viewportId: vp.id, segmentationId: segId, slices, total };
  }
  return null;
}

/** 現在表示中のビューポートと画像の幾何（Scissors の期待値の計算用）。 */
function imageGrid(viewportId: string) {
  const engine = getRenderingEngine(ENGINE_ID);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vp = engine?.getViewports().find((v) => v.id === viewportId) as any;
  const d = vp?.getImageData?.();
  if (!d) return null;
  const [cols, rows] = d.dimensions as number[];
  const [colSp, rowSp] = d.spacing as number[];
  const o = d.origin as number[];
  const dir = Array.from(d.direction as number[]);
  const world = (i: number, j: number) => [0, 1, 2].map((k) => o[k] + dir[k] * colSp * i + dir[3 + k] * rowSp * j);
  const canvasOf = (i: number, j: number) => vp.worldToCanvas(world(i, j)) as number[];
  return { vp, cols, rows, canvasOf };
}

/** 画像全体が canvas 上で占める範囲 [x0, y0, x1, y1]（CSS px、canvas 左上が原点）。 */
function getImageCanvasRect(viewportId: string): number[] | null {
  const g = imageGrid(viewportId);
  if (!g) return null;
  const c = [g.canvasOf(-0.5, -0.5), g.canvasOf(g.cols - 0.5, g.rows - 0.5)];
  return [Math.min(c[0][0], c[1][0]), Math.min(c[0][1], c[1][1]), Math.max(c[0][0], c[1][0]), Math.max(c[0][1], c[1][1])];
}

/** canvas 上の点に最も近い画素の添字（j * cols + i）。 */
function canvasToPixelIndex(viewportId: string, p: [number, number]): number | null {
  const g = imageGrid(viewportId);
  if (!g) return null;
  // 最近傍を全探索で探す（128×112 程度なので十分）。
  let best = -1;
  let bd = Infinity;
  for (let j = 0; j < g.rows; j++) {
    for (let i = 0; i < g.cols; i++) {
      const c = g.canvasOf(i, j);
      const dd = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2;
      if (dd < bd) {
        bd = dd;
        best = j * g.cols + i;
      }
    }
  }
  return best;
}

/**
 * canvas 上の矩形／円に対する画素集合の下限・上限（Scissors の期待範囲）。添字は j * cols + i。
 * 下限＝画素の四角（画素の幅の分だけ広がる）がすべて内側に入るもの。上限＝四角が少しでも重なるもの。
 * ツールが画素のどの扱い方をしても、結果は下限 ⊆ 結果 ⊆ 上限になる。ツール内部の計算とは別に、canvas 位置だけで求める。
 */
function getShapePixelSets(
  viewportId: string,
  shape: "rect" | "circle",
  p0: [number, number],
  p1: [number, number],
): { inner: number[]; outer: number[] } | null {
  const g = imageGrid(viewportId);
  if (!g) return null;
  const xMin = Math.min(p0[0], p1[0]);
  const xMax = Math.max(p0[0], p1[0]);
  const yMin = Math.min(p0[1], p1[1]);
  const yMax = Math.max(p0[1], p1[1]);
  const r = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  const inner: number[] = [];
  const outer: number[] = [];
  for (let j = 0; j < g.rows; j++) {
    for (let i = 0; i < g.cols; i++) {
      const cs = [g.canvasOf(i - 0.5, j - 0.5), g.canvasOf(i + 0.5, j - 0.5), g.canvasOf(i - 0.5, j + 0.5), g.canvasOf(i + 0.5, j + 0.5)];
      const bx0 = Math.min(...cs.map((c) => c[0]));
      const bx1 = Math.max(...cs.map((c) => c[0]));
      const by0 = Math.min(...cs.map((c) => c[1]));
      const by1 = Math.max(...cs.map((c) => c[1]));
      let isIn: boolean;
      let isTouch: boolean;
      if (shape === "rect") {
        isIn = bx0 >= xMin && bx1 <= xMax && by0 >= yMin && by1 <= yMax;
        isTouch = bx1 >= xMin && bx0 <= xMax && by1 >= yMin && by0 <= yMax;
      } else {
        const far = Math.max(...cs.map((c) => Math.hypot(c[0] - p0[0], c[1] - p0[1])));
        const nx = Math.min(Math.max(p0[0], bx0), bx1);
        const ny = Math.min(Math.max(p0[1], by0), by1);
        isIn = far <= r;
        isTouch = Math.hypot(nx - p0[0], ny - p0[1]) <= r;
      }
      if (isIn) inner.push(j * g.cols + i);
      if (isTouch) outer.push(j * g.cols + i);
    }
  }
  return { inner, outer };
}

/** アクティブ segmentation の指定スライスで、値が segment 値と一致する画素の添字（j * cols + i）。 */
function getSegSlicePixels(sliceIndex: number, value = 1, viewportId?: string): number[] | null {
  const engine = getRenderingEngine(ENGINE_ID);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cs = csSegmentation as any;
  for (const vp of engine?.getViewports() ?? []) {
    if (viewportId && vp.id !== viewportId) continue;
    const segId: string | undefined = cs.activeSegmentation.getActiveSegmentation?.(vp.id)?.segmentationId;
    if (!segId) continue;
    const ids: string[] = cs.state.getSegmentation?.(segId)?.representationData?.Labelmap?.imageIds ?? [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const img = cache.getImage(ids[sliceIndex]) as any;
    const data = img?.voxelManager?.getScalarData?.() as ArrayLike<number> | undefined;
    if (!data) return null;
    const out: number[] = [];
    for (let i = 0; i < data.length; i++) if (data[i] === value) out.push(i);
    return out;
  }
  return null;
}

/** canvas 上で 1 mm が何 CSS px か（球の半径を mm に直すため）。 */
function getCanvasPxPerMm(viewportId: string): number | null {
  const g = imageGrid(viewportId);
  if (!g) return null;
  const a = g.canvasOf(0, 0);
  const b = g.canvasOf(10, 0);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const spacing = (g.vp.getImageData() as any).spacing[0] as number;
  return Math.hypot(b[0] - a[0], b[1] - a[1]) / (10 * spacing);
}

declare global {
  interface Window {
    __graphyDebug?: {
      seedSphere3D: typeof seedSphere3D;
      seedMeasure3D: typeof seedMeasure3D;
      seedBox3D: typeof seedBox3D;
      readRois3D: typeof readRois3d;
      removeRoi3D: typeof removeRoi3d;
      listMeasures3D: typeof listMeasures3D;
      currentRoiContext: typeof currentRoiContext;
      getSpacingProbe: typeof getSpacingProbe;
      probeUserCalibration: typeof probeUserCalibration;
      getRoiStatsPair: typeof getRoiStatsPair;
      getRoiTextBoxVisibility: typeof getRoiTextBoxVisibility;
      addPlainRoiForTest: typeof addPlainRoiForTest;
      getAnnotationCanvasPoints: typeof getAnnotationCanvasPoints;
      getAnnotationWorldPoints: typeof getAnnotationWorldPoints;
      getSegmentationIds: typeof getSegmentationIds;
      getImagePixelRange: typeof getImagePixelRange;
      getPixelStats: typeof getPixelStats;
      getRender3dStats: typeof getRender3dStats;
      getViewer3dVolume: typeof getViewer3dVolume;
      getLut3d: typeof getLut3d;
      getScene3d: typeof getScene3d;
      addSceneForTest3d: typeof addSceneForTest3d;
      listRoisForTest3d: typeof listRoisForTest3d;
      roiMaskForTest3d: typeof roiMaskForTest3d;
      addRoiBoxForTest3d: typeof addRoiBoxForTest3d;
      addRoiRunsForTest3d: typeof addRoiRunsForTest3d;
      getViewer3dState: typeof getViewer3dState;
      /** シネマティックモードの光と質感の現在値。 */
      getCinematicLook: typeof getCinematicLook;
      /** シネマティックの 3D テクスチャの状態（大きさ・予算・失敗）。動いていなければ null。 */
      cine2Stats: () => CinematicTexStats | null;
      /** 次のシネマティック開始の予算（テクスチャのバイト数）を上書き。null で解除。 */
      cine2SetBudget: (bytes: number | null) => void;
      /** 予算を無視して元の解像度で開始する（3D テクスチャの上限だけ守る）。 */
      cine2ForceFull: (on: boolean) => void;
      /** パストレーサのコンテキストだけを失わせる（vtk は残る）。 */
      cine2LoseContext: () => boolean;
      /** 3D テクスチャの z 層を読み戻す（[0,1] に正規化した値）。 */
      cine2ReadTexLayer: (z: number) => number[] | null;
      /** 乱数の種をずらして蓄積をやり直す。 */
      cine2SetSeed: (n: number) => void;
      cine2FrameCount: () => number;
      /** 歩幅に応じた不透明度の補正を入／切（検査用）。 */
      cine2OpacityCorrection: (on: boolean) => void;
      /** 中央の画素の一次レイの歩数（シェーダが決めた値）。蓄積は壊れる。 */
      cine2PrimarySteps: () => number | null;
      /** ROI の色で塗る状態。シネマティックが動いていなければ null。 */
      cine2Labels: () => CinematicLabelStats | null;
      /** ラベルのテクスチャの z 層（番号）を読み戻す。 */
      cine2ReadLabelLayer: (z: number) => number[] | null;
      /** 検査用: 番号を線形補間にする（境目に別の番号が出る負例）。 */
      cine2LabelFilter: (mode: "nearest" | "linear") => void;
      /** 3D シーンの各物体の描き方（store とアクターから読んだ値）・色・不透明度・可視。 */
      getScene3dState: typeof readSceneActorStates;
      getScene3dLines: typeof readPluginLinesStates;
      getLinesProjection: typeof readLinesProjectionState;
      /** 3D 物体の頂点から n 点の座標・標本化し直した値・いま貼っている色（値の色分けの検査用）。 */
      getSurfaceValueSamples: typeof readSurfaceValueSamples;
      setViewer3dPluginView: typeof setViewer3dPluginView;
      renderViewer3d: typeof renderViewer3d;
      getVolumeVisible: typeof getVolumeVisible;
      getViewer3dSmoothing: typeof getViewer3dSmoothing;
      setViewer3dSmoothing: typeof setViewer3dSmoothing;
      getViewer3dMapperInput: typeof getViewer3dMapperInput;
      getSceneMeshStats: typeof getSceneMeshStats;
      applyViewer3dCamera: typeof applyViewer3dCamera;
      setViewer3dClipPlanes: typeof setViewer3dClipPlanes;
      addViewer3dCenterline: typeof addViewer3dCenterline;
      setViewer3dCropExtent: typeof setViewer3dCropExtent;
      setViewer3dHandlePlanes: typeof setViewer3dHandlePlanes;
      getViewer3dCropExtent: typeof getViewer3dCropExtent;
      setViewer3dShading: typeof setViewer3dShading;
      setMprSlabForTest: typeof setMprSlabForTest;
      getMprSlabStateForTest: typeof getMprSlabStateForTest;
      getMprCamerasForTest: typeof getMprCamerasForTest;
      getMprLookForTest: typeof getMprLookForTest;
      mprWorldToCanvasForTest: typeof mprWorldToCanvasForTest;
      mpr3d(): Mpr3dControl | null;
      getFusionResampleStats: typeof getFusionResampleStats;
      resetFusionResampleStats: typeof resetFusionResampleStats;
      probeFusionParity: typeof probeFusionParity;
      setFusionResampleMode: typeof setFusionResampleModeForDebug;
      setFusionGpuFault: typeof setFusionGpuFault;
      resetFusionGpu: typeof resetFusionGpuForDebug;
      getCinematicStats: typeof getCinematicStats;
      benchCinematicFrames: typeof benchCinematicFrames;
      forceCinematicScale: typeof forceCinematicScale;
      getViewportGeometry: typeof getViewportGeometry;
      getSegCounts: typeof getSegCounts;
      getImageCanvasRect: typeof getImageCanvasRect;
      canvasToPixelIndex: typeof canvasToPixelIndex;
      getShapePixelSets: typeof getShapePixelSets;
      getSegSlicePixels: typeof getSegSlicePixels;
      getCanvasPxPerMm: typeof getCanvasPxPerMm;
      getViewportProperties: typeof getViewportProperties;
      getDisplayedImageProbe: typeof getDisplayedImageProbe;
      /** 3D ポイントの現在の点（患者 LPS mm）。無ければ null。 */
      getCrossPoint: typeof getCrossPoint;
      /** 3D ポイントの各タイルの幾何と判定（診断用）。 */
      debugCrossPointTiles: typeof debugCrossPointTiles;
      getXaCineStats: typeof getXaCineStats;
      getQlvState: typeof getQlvState;
      getIvusSyncState: typeof getIvusSyncState;
      getTimiState: typeof getTimiState;
      imagePixelsToCanvasFraction: typeof imagePixelsToCanvasFraction;
      getGeometry3dStats: typeof getGeometry3dStats;
      getXaCalibration: typeof getXaCalibration;
      getVesselModels: typeof getVesselModels;
      getVesselModel: typeof getVesselModelBody;
      getSelectedAnnotations: typeof getSelectedAnnotations;
      putVesselAnalysis: typeof putVesselAnalysisDebug;
      seedVesselAnalysis: typeof seedVesselAnalysis;
    };
  }
}


/**
 * A7（H11 / H12）を**プラグイン無しで動かすための口**。DEV 限定。
 *
 * <p>🚨 FFR モジュールは外部（プラグイン）なので、本体だけでは「モデルを渡して値を受け取る」
 * 経路を一度も通せない。実機検証で**血管に色が乗るところまで**を見るために、
 * host API と同じ関数を叩く口を出す。
 *
 * <p>⚠️ **本番には出ない**（`import.meta.env.DEV` ガード）。ここから入れた値も
 * 出自は "debug" として記録されるので、画面の凡例で本物と区別できる。
 */
function getVesselModels(): ReturnType<typeof listVesselModels> {
  return listVesselModels();
}

/**
 * H11 の**モデル本体**（`runId` 省略で最も新しいもの）。
 *
 * <p>🔴 一覧（{@link getVesselModels}）は**要約**で、点数と校正の区分しか持たない。
 * 中心線・径・校正の出自を確かめるには本体が要る——実機検証で一覧を本体と取り違え、
 * 「モデルに中心線が入っていない」という**偽の不具合**を作った（2026-08-29）。
 */
function getVesselModelBody(runId?: string): ReturnType<typeof getVesselModel> {
  return getVesselModel(runId);
}

function putVesselAnalysisDebug(
  runId: string,
  result: Parameters<typeof putVesselAnalysis>[1],
): ReturnType<typeof putVesselAnalysis> {
  return putVesselAnalysis(runId, result, { id: "debug", name: "debug", version: "0" });
}

/**
 * いちばん新しいモデルへ、**径から作った合成値**を乗せる（色マップの目視確認用）。
 * 径が細いところほど値が小さくなるので、狭窄の位置と色が合っているかを見られる。
 * 径が無い点は**値を入れない**（グレーのまま＝「埋めない」の確認も兼ねる）。
 */
function seedVesselAnalysis(label = "DEBUG"): { ok: boolean; error?: string; runId?: string } {
  const m = getVesselModel();
  if (!m) return { ok: false, error: "no vessel model" };
  const seg = m.segments[0];
  const ds = seg.diameterMm.filter((d): d is number => d != null);
  if (ds.length === 0) return { ok: false, error: "no diameters" };
  const max = Math.max(...ds);
  const perPoint = seg.diameterMm
    .map((d, index) => (d == null ? null : { segmentId: seg.id, index, value: d / max }))
    .filter((p): p is { segmentId: string; index: number; value: number } => p != null);
  const r = putVesselAnalysisDebug(m.runId, {
    kind: "custom",
    label,
    range: [0.5, 1],
    perPoint,
    disclaimer: "DEBUG: 径の比を色にしただけの合成値です。臨床的な意味はありません。",
  });
  return { ...r, runId: m.runId };
}


/**
 * 表示中タイルの**空間校正の解決結果**（`fw/angio-design.md` §7.2 の P0〜P7）。DEV 限定。
 *
 * <h3>🚨 なぜ要るのか</h3>
 * 校正の分岐は**タグの書かれ方**で決まるが、実データ（Rubo の XA 5 本）は空間校正タグを
 * **1 つも持たない**ので、P1〜P5 は**実 DICOM で一度も通っていなかった**（§20-7）。
 * ファントム GNBP-XA-4 はタグの書かれ方を 5 変種で書き分けてあるが、
 * **画面から数値で読む口が無い**と「どの枝に落ちたか」を検証できない。
 *
 * <p>⚠️ スケールバーの文字（"20 mm" / "100 px"）だけでは足りない。
 * **mm と出ていても値が間違っていることがある**し、P3'（降格）と P4（幾何近似）は
 * どちらも mm を出すので**表示だけでは区別が付かない**。出自まで読む。
 */
export interface XaCalibrationProbe {
  viewportId: string;
  imageId: string | null;
  mmPerPxRow: number | null;
  mmPerPxCol: number | null;
  source: string;
  confidence: string;
  tier: string;
  plane: string;
  provenance: string;
  warnings: string[];
  detectorMmPerPx: number | null;
}

function getXaCalibration(): XaCalibrationProbe[] {
  const engine = getRenderingEngine(ENGINE_ID);
  if (!engine) return [];
  const out: XaCalibrationProbe[] = [];
  for (const vp of engine.getViewports()) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const imageId: string | null = (vp as any).getCurrentImageId?.() ?? null;
    // 🔴 校正は必ず単一入口（`xaCalibrationProvider`）から読む。ここで PixelSpacing を
    //    直接読むと、検証している当のものと別の答えを見ることになる。
    const c = imageId ? calibrationForImageId(imageId) : null;
    out.push({
      viewportId: vp.id,
      imageId,
      mmPerPxRow: c?.mmPerPxRow ?? null,
      mmPerPxCol: c?.mmPerPxCol ?? null,
      source: c?.source ?? "none",
      confidence: c?.confidence ?? "none",
      tier: c?.tier ?? "uncalibrated",
      plane: c?.plane ?? "unknown",
      provenance: c?.provenance ?? "",
      warnings: c?.warnings ?? [],
      detectorMmPerPx: c?.detectorMmPerPx ?? null,
    });
  }
  return out;
}

let installed = false;

/** 冪等: 何度呼んでも安全（SeriesViewer マウントの都度呼ばれる想定）。 */
/**
 * 球（台帳の楕円体 solid）を、いま表示中のスライスを参照スタックとして直接作る（DEV 限定）。
 * 円 ROI を描く UI が無い（CircleROI ツールは未登録）ため、自動検査が球の行を作る口として使う。
 */
function seedSphere3D(center: [number, number, number], radiusMm: number): string | null {
  const engine = getRenderingEngine(ENGINE_ID);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vp = engine?.getViewports()[0] as any;
  const refImageId = vp?.getCurrentImageId?.() as string | undefined;
  if (!refImageId) return null;
  const id = newRoi3dId();
  const ctx = getViewerContext(vp.id as string);
  addRoi3d({
    ...sphereSolid(id, center, radiusMm),
    studyUid: ctx?.studyUid ?? "", seriesUid: ctx?.seriesUid ?? "", refImageId,
    refSopInstanceUid: sopOfImageId(refImageId) ?? undefined,
    c: "all", t: "all", patientKey: ctx?.patientKey ?? "", seriesLabel: ctx?.seriesLabel, label: "Sphere", color: "#00e5ff", visible: true,
  });
  return id;
}

/** 3D の定規を台帳へ直接作る（DEV 限定。3D 窓の表面ピックを使わずに自動検査が定規を作る口）。 */
function seedMeasure3D(a: [number, number, number], b: [number, number, number]): string {
  const id = newRoi3dId();
  addMeasure3d({ id, a, b });
  return id;
}

/** 箱 solid を台帳へ直接作る（DEV 限定。プラグインが読む 3D ROI の自動検査用）。 */
function seedBox3D(center: [number, number, number], size: [number, number, number]): string {
  const id = newRoi3dId();
  const ctx = currentRoiContext();
  addRoi3d({ id, shape: "box", center, size, studyUid: ctx?.studyUid ?? "", seriesUid: ctx?.seriesUid ?? "", c: "all", t: "all", label: "Box" });
  return id;
}

/** 台帳の 3D 定規（DEV 限定。距離は端点から導いた値）。 */
function listMeasures3D(): Array<{ id: string; label?: string; visible?: boolean; distMm: number; seriesUid?: string }> {
  return listMeasure3d().map((m) => ({ id: m.id, label: m.label, visible: m.visible, distMm: measureDistanceMm(m), seriesUid: m.seriesUid }));
}

/** 先頭ビューポートの患者・スタディ・シリーズ（DEV 限定。自動検査が保存先の患者キーを知る口）。 */
function currentRoiContext(): { patientKey: string; studyUid: string; seriesUid: string } | null {
  const engine = getRenderingEngine(ENGINE_ID);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vp = engine?.getViewports()[0] as any;
  const ctx = vp ? getViewerContext(vp.id as string) : undefined;
  return ctx ? { patientKey: ctx.patientKey, studyUid: ctx.studyUid, seriesUid: ctx.seriesUid } : null;
}

export function installDebugApi(): void {
  if (installed || !import.meta.env.DEV) return;
  window.__graphyDebug = {
    seedSphere3D,
    seedMeasure3D,
    seedBox3D,
    readRois3D: readRois3d,
    removeRoi3D: removeRoi3d,
    listMeasures3D,
    currentRoiContext,
    getSpacingProbe,
    probeUserCalibration,
    getRoiStatsPair,
    getRoiTextBoxVisibility,
    addPlainRoiForTest,
    getAnnotationCanvasPoints,
    getAnnotationWorldPoints,
    getSegmentationIds,
    getImagePixelRange,
    getPixelStats,
    getRender3dStats,
    getViewer3dVolume,
    getLut3d,
    getScene3d,
    addSceneForTest3d,
    listRoisForTest3d,
    roiMaskForTest3d,
    addRoiBoxForTest3d,
    addRoiRunsForTest3d,
    getViewer3dState,
    getCinematicLook,
    cine2Stats: () => cinematicTex?.stats() ?? null,
    cine2SetBudget: (bytes) => {
      cinematicBudgetOverride = { ...cinematicBudgetOverride, bytes };
    },
    cine2ForceFull: (on) => {
      cinematicBudgetOverride = { ...cinematicBudgetOverride, forceFull: on };
    },
    cine2LoseContext: () => cinematicTex?.loseContext() ?? false,
    cine2ReadTexLayer: (z) => {
      const l = cinematicTex?.readTexLayer(z);
      return l ? Array.from(l) : null;
    },
    cine2SetSeed: (n) => {
      cinematicTex?.setSeedOffset(n);
      cinematicTex?.reset();
    },
    cine2FrameCount: () => cinematicTex?.frameCount() ?? 0,
    cine2OpacityCorrection: (on) => cinematicTex?.setOpacityCorrection(on),
    cine2PrimarySteps: () => cinematicTex?.primarySteps() ?? null,
    cine2Labels: () => cinematicTex?.labels() ?? null,
    cine2ReadLabelLayer: (z) => {
      const l = cinematicTex?.readLabelLayer(z);
      return l ? Array.from(l) : null;
    },
    cine2LabelFilter: (mode) => cinematicTex?.setLabelFilter(mode),
    getScene3dState: readSceneActorStates,
    getScene3dLines: readPluginLinesStates,
    getLinesProjection: readLinesProjectionState,
    getSurfaceValueSamples: readSurfaceValueSamples,
    setViewer3dPluginView,
    renderViewer3d,
    getVolumeVisible,
    getViewer3dSmoothing,
    setViewer3dSmoothing,
    getViewer3dMapperInput,
    getSceneMeshStats,
    applyViewer3dCamera,
    setViewer3dClipPlanes,
    addViewer3dCenterline,
    setViewer3dCropExtent,
    setViewer3dHandlePlanes,
    getViewer3dCropExtent,
    setViewer3dShading,
    setMprSlabForTest,
    getMprSlabStateForTest,
    getMprCamerasForTest,
    getMprLookForTest,
    mprWorldToCanvasForTest,
    mpr3d: () => mpr3dControl,
    getFusionResampleStats,
    resetFusionResampleStats,
    probeFusionParity,
    setFusionResampleMode: setFusionResampleModeForDebug,
    setFusionGpuFault,
    resetFusionGpu: resetFusionGpuForDebug,
    getCinematicStats,
    benchCinematicFrames,
    forceCinematicScale,
    getViewportGeometry,
    getSegCounts,
    getImageCanvasRect,
    canvasToPixelIndex,
    getShapePixelSets,
    getSegSlicePixels,
    getCanvasPxPerMm,
    getViewportProperties,
    getDisplayedImageProbe,
    getCrossPoint,
    debugCrossPointTiles,
    getXaCineStats,
    getQlvState,
    getIvusSyncState,
    getTimiState,
    imagePixelsToCanvasFraction,
    getGeometry3dStats,
    getXaCalibration,
    getVesselModels,
    getVesselModel: getVesselModelBody,
    getSelectedAnnotations,
    putVesselAnalysis: putVesselAnalysisDebug,
    seedVesselAnalysis,
  };
  installed = true;
}
