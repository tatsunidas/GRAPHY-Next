/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ROI 統計のキャッシュと再計算（`fw/roi-stats-design.md` §4.5・§4.6）。
 *
 * <h3>描画ループで計算しない</h3>
 * Cornerstone の `configuration.getTextLines(data, targetId)` は**フレームごとに呼ばれる**。
 * そこで画素を舐めると重い。計算はイベント契機でデバウンスして行い、`getTextLines` は
 * **ここを同期で読むだけ**にする。計算が終わったら `triggerAnnotationRenderForViewportIds()` で
 * 描き直す（画像の `viewport.render()` は注釈を描き直さない——`fw/roi-manager-design.md` §11.8）。
 *
 * <h3>2 本立てのキャッシュ</h3>
 * 🔴 `getTextLines` には **annotationUID が渡ってこない**（引数は `annotation.data` と `targetId`
 * だけ）。そこで描画経路用に {@code WeakMap<data, 結果>}、ダイアログ経路用に
 * {@code Map<uid, 結果>} を持つ。`annotation.data` に独自フィールドを生やす案は採らない
 * ——`roiPersistence` / `imagejExport` / `rtstructExport` が `data` を読む層なので、
 * 余計な項目を混ぜると保存形が汚れる。
 *
 * <h3>校正が変わったら捨てる</h3>
 * `roiPersistence.ts` の「古い統計を持ち回ると、校正が変わった場合に嘘の値が残る」と同じ方針。
 * 署名（{@link signatureOf}）に**校正エポック**を混ぜてあるので、SUV 校正や XA 空間校正を
 * 変えると全 ROI が自動的に stale になる。
 */
import { isPaddingValue } from "./pixelPadding";
import { getRoiStatsDisplay, subscribeRoiStatsDisplay } from "./roiStatsDisplay";
import { calibratedSpacingOf, aspectOf } from "./pixelAspect";
import {
  eventTarget,
  getRenderingEngines,
  metaData,
} from "@cornerstonejs/core";
import { annotation as csAnnotation, Enums as csToolsEnums } from "@cornerstonejs/tools";
import { triggerAnnotationRenderForViewportIds } from "@cornerstonejs/tools/utilities";
import {
  paddingRangeOf,
  readModalitySlice,
  readModalitySliceSync,
  resolveValueUnit,
  type ModalitySlice,
} from "./pixelCalibration";
import { planeHasGeometry, roiPointsPx, roiVerticesLps, type PointPx } from "./roiRead";
import { buildRoiMesh, computeRoiStatsFrom, pickSampleKind, type RoiStatsResult } from "./roiStats";
import { buildRoiPixelDump, type RoiPixelDumpRow } from "./roiPixelDump";
import { worldSpacingOf, worldToImageCoords } from "./imageCoords";
import { shapeInsideIndices } from "./lutRoiHistogramCore";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface Entry {
  result: RoiStatsResult;
  signature: string;
}

const byUid = new Map<string, Entry>();
const byData = new WeakMap<object, Entry>();
/** `getTextLines` は UID を受け取らない（§4.6）ので、名前を引くための data → UID。`annotation.data` には書かない。 */
const uidByData = new WeakMap<object, string>();
const listeners = new Set<() => void>();

/** 校正（SUV / 空間）の世代。上げると全 ROI の署名が変わり、再計算される。 */
let calibrationEpoch = 0;

/** 1 回の掃除で計算する上限。ドラッグ中に 100 本ぶん回して固まらせない。 */
const MAX_PER_SWEEP = 32;
const DEBOUNCE_MS = 100;

// ───────────────────────── 読み出し ─────────────────────────

/** `getTextLines` からの同期読み出し（`annotation.data` をキーにする）。 */
export function getRoiStatsByData(data: unknown): RoiStatsResult | undefined {
  if (!data || typeof data !== "object") return undefined;
  return byData.get(data as object)?.result;
}

/** ダイアログ・一覧からの読み出し。 */
export function getRoiStats(uid: string): RoiStatsResult | undefined {
  return byUid.get(uid)?.result;
}

export function subscribeRoiStats(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify(): void {
  for (const fn of Array.from(listeners)) {
    try {
      fn();
    } catch {
      /* 1 つの購読者の失敗で他を巻き込まない */
    }
  }
}

// ───────────────────────── 入力の解決 ─────────────────────────

interface Resolved {
  tool: string;
  refImageId: string;
  pointsPx: PointPx[];
  closed?: boolean;
  spacingX: number | null;
  spacingY: number | null;
  /** 縦横比だけの画像の比（垂直 ÷ 水平）。px の値に反映する。それ以外は null。 */
  pixelAspect: number | null;
  /** world ↔ 画素の基準間隔（円の形）。校正値とは別。 */
  worldBasis: { col: number; row: number };
  /** 点の患者座標 LPS（mm）。幾何（IPP・IOP）のある画像の最初の頂点だけ。無ければ null（XA など）。 */
  pointLps: [number, number, number] | null;
  unit: string;
}

/** annotation → 統計エンジンの入力（画素以外）。Cornerstone に触る層はここだけ。 */
function resolveInputs(ann: Any, onImageId?: string): Resolved | null {
  const tool = (ann?.metadata?.toolName as string) ?? "";
  const refImageId = onImageId ?? (ann?.metadata?.referencedImageId as string | undefined);
  if (!tool || !refImageId) return null;
  const world = (ann?.data?.contour?.polyline ?? ann?.data?.handles?.points ?? []) as number[][];
  if (!world.length) return null;

  const plane = metaData.get("imagePlaneModule", refImageId) as Any;
  // mm の寸法は校正済みのときだけ。縦横比だけの間隔（PixelAspectRatio）は mm として読まない。
  const cal = calibratedSpacingOf(plane);
  const spacingX = cal ? cal.col : null;
  const spacingY = cal ? cal.row : null;
  const pixelAspect = aspectOf(plane);
  // 幾何(IPP/IOP)が無いシリーズ（XA）でも頂点を失わない換算は roiRead に集約してある。
  // 🔴 幾何の無いシリーズで world → 画素に戻すときは「world の基準の間隔」（画像が作られたときの間隔）で割る。
  //    imagePlaneModule の値（校正値）で割ると、読み込みの後で校正した XA で画素の位置が 1/mmPerPx 倍に膨らみ、
  //    長さが px の値のまま mm と出ていた（fw/viewer-2d-architecture.md「画素間隔の縦横と…」）。
  const basis = worldSpacingOf(refImageId);
  const pointsPx = roiPointsPx(
    world,
    (w) => worldToImageCoords(refImageId, w as [number, number, number]) as PointPx,
    basis.col,
    basis.row,
  );
  if (!pointsPx.length) return null;

  return {
    tool,
    refImageId,
    pointsPx,
    closed: ann?.data?.contour?.closed as boolean | undefined,
    spacingX,
    spacingY,
    pixelAspect,
    worldBasis: { col: basis.col, row: basis.row },
    pointLps: roiVerticesLps(world, planeHasGeometry(plane))?.[0] ?? null,
    unit: resolveValueUnit(refImageId),
  };
}

/** 計測ラベルに出す空間校正の種別（Cornerstone の calibratedPixelSpacing の type。出す種類は Cornerstone の計測ツールと同じ）。 */
const SHOWN_CALIBRATION_TYPES = new Set(["User", "Proj", "Calibrated", "ERMF", "Error", "Unknown"]);
function spatialCalibrationType(imageId: string): string | null {
  try {
    const c = metaData.get("calibratedPixelSpacing", imageId) as { type?: unknown } | undefined;
    return typeof c?.type === "string" && SHOWN_CALIBRATION_TYPES.has(c.type) ? c.type : null;
  } catch {
    return null;
  }
}

function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * 再計算が要るかを判定するための署名。
 *
 * <p>Cornerstone の `annotation.invalidated` は**使えない**——各ツールが自前の統計計算のあとで
 * `false` に戻すので、こちらが見る前に消えている。頂点そのものから作る方が確実で、
 * 「どの経路で編集されたか」を数え上げなくて済む（削除・undo・プラグイン経由も同じ扱いになる）。
 */
function signatureOf(r: Resolved): string {
  let sum = 0;
  for (const p of r.pointsPx) sum = (sum + p[0] * 31.7 + p[1] * 71.3) % 1e12;
  return `${r.tool}|${r.refImageId}|${r.closed}|${r.pointsPx.length}|${sum.toFixed(4)}|${r.unit}|${calibrationEpoch}|${getRoiStatsDisplay().excludePadding}`;
}

/** 入力を解決できない ROI（頂点が無い・参照画像が無い等）にも「出せない」という結果を残す。 */
function storeUnresolved(uid: string, ann: Any): void {
  const signature = `unresolved|${calibrationEpoch}`;
  if (byUid.get(uid)?.signature === signature) return;
  store(uid, ann?.data, {
    signature,
    result: {
      roiUid: uid,
      tool: (ann?.metadata?.toolName as string) ?? "",
      imageId: (ann?.metadata?.referencedImageId as string) ?? "",
      geometry: { kind: "none", sampleCount: 0, spatiallyCalibrated: false },
      computedAt: Date.now(),
      warnings: ["empty-mesh"],
    },
  });
}

function store(uid: string, data: object | undefined, entry: Entry): void {
  byUid.set(uid, entry);
  if (data) {
    byData.set(data, entry);
    uidByData.set(data, uid);
  }
}

/** `annotation.data` から annotationUID を引く（統計を保存した ROI だけ）。 */
export function getRoiUidByData(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  return uidByData.get(data as object);
}

// ───────────────────────── 計算 ─────────────────────────

interface Detail {
  withProfile?: boolean;
  withHistogram?: boolean;
}

function computeWithSlice(
  uid: string,
  ann: Any,
  r: Resolved,
  slice: ModalitySlice | null,
  detail: Detail,
): RoiStatsResult {
  const result = computeRoiStatsFrom({
    roiUid: uid,
    tool: r.tool,
    imageId: r.refImageId,
    pointsPx: r.pointsPx,
    closed: r.closed,
    slice,
    padding: slice ? paddingRangeOf(r.refImageId) : null,
    excludePadding: getRoiStatsDisplay().excludePadding,
    unit: r.unit,
    spacingX: r.spacingX,
    spacingY: r.spacingY,
    pixelAspect: r.pixelAspect ?? undefined,
    worldBasis: r.worldBasis,
    pointLps: r.pointLps ?? undefined,
    withProfile: !!detail.withProfile,
    withHistogram: !!detail.withHistogram,
  });
  const calibType = spatialCalibrationType(r.refImageId);
  if (calibType && result) result.spatialCalibration = calibType;
  store(uid, ann?.data, { result, signature: signatureOf(r) });
  return result;
}

/**
 * いますぐ計算して返す（**同期**）。キャッシュが新しければそれを返す。
 *
 * <p>画素はキャッシュに載っているものだけを読む（{@link readModalitySliceSync}）。
 * プラグイン host API の H5 `getRois()` が同期契約なのでこの口が要る。
 * 表示中のスライスは必ずキャッシュに載っているため実用上はこれで足りる。
 * <b>載っていなければ統計を出さない</b>（Cornerstone の `cachedStats` で埋めない
 * ——単位系が黙って混ざる方が有害）。
 */
export function computeRoiStatsNow(uid: string, opts?: Detail & { force?: boolean }): RoiStatsResult | undefined {
  const ann = getAnnotation(uid);
  if (!ann) return undefined;
  const r = resolveInputs(ann);
  if (!r) return undefined;
  const hit = byUid.get(uid);
  if (!opts?.force && hit?.signature === signatureOf(r) && detailSatisfied(hit.result, opts)) {
    return hit.result;
  }
  return computeWithSlice(uid, ann, r, readModalitySliceSync(r.refImageId), opts ?? {});
}

/**
 * キャッシュ済みの結果をそのまま返してよいか。
 *
 * <p>🔴 **画素を読めなかった結果は確定扱いにしない。** ROI が乗っているスライスがまだ
 * 読み込まれていないと `no-pixels` になるが、署名は頂点から作るので**後で画像が載っても
 * 署名は変わらない**——一度取りこぼすと二度と統計が出ない、という状態になる。
 * 明示的に問い合わせる経路（ダイアログ・H5）ではやり直す。掃除（{@link sweep}）は
 * 独自に署名だけを見るので、失敗した読み込みを毎回繰り返すことにはならない。
 */
function detailSatisfied(result: RoiStatsResult, opts: Detail | undefined): boolean {
  if (result.warnings.includes("no-pixels") && result.geometry.kind !== "none") return false;
  if (opts?.withProfile && !result.profile && result.geometry.kind === "line") return false;
  if (opts?.withHistogram && !result.histogram && result.values) return false;
  return true;
}

/** いますぐ計算して返す（**非同期**・画素が未ロードなら読み込む）。ダイアログ用。 */
export async function computeRoiStatsAsync(
  uid: string,
  opts?: Detail & { force?: boolean },
): Promise<RoiStatsResult | undefined> {
  const ann = getAnnotation(uid);
  if (!ann) return undefined;
  const r = resolveInputs(ann);
  if (!r) return undefined;
  const hit = byUid.get(uid);
  if (!opts?.force && hit?.signature === signatureOf(r) && detailSatisfied(hit.result, opts)) {
    return hit.result;
  }
  const slice = await readModalitySlice(r.refImageId);
  return computeWithSlice(uid, ann, r, slice, opts ?? {});
}

/**
 * 形の ROI の内側にある画素の添字（統計と同じ画素）。`imageId` は画素を読むスライス（全スライス指定の形は
 * 作成スライス以外も渡せる）。面の無い ROI・頂点を読めない ROI は null。
 */
export function roiInsidePixelIndices(uid: string, imageId: string, slice: ModalitySlice): Int32Array | null {
  const ann = getAnnotation(uid);
  const r = ann ? resolveInputs(ann, imageId) : null;
  return r ? shapeInsideIndices(r, slice) : null;
}

/** 画素ダンプの結果（ダイアログが CSV 化する）。 */
export interface RoiPixelDumpResult {
  rows: RoiPixelDumpRow[];
  roiUid: string;
  label: string;
  imageId: string;
  unit: string;
}

/**
 * ROI の統計に使った画素を行にして返す（**非同期**・画素が未ロードなら読み込む）。
 * 線 ROI・非対応ツール・画素が読めない場合は `undefined`。幾何（IPP/IOP）が無ければ plane=null で渡す。
 */
export async function buildRoiPixelDumpAsync(uid: string, label: string): Promise<RoiPixelDumpResult | undefined> {
  const ann = getAnnotation(uid);
  if (!ann) return undefined;
  const r = resolveInputs(ann);
  if (!r) return undefined;
  const kind = pickSampleKind(r.tool, r.closed);
  if (kind !== "area" && kind !== "point") return undefined;
  const mesh = buildRoiMesh(r.tool, r.pointsPx, r.closed, undefined, r.worldBasis);
  if (!mesh) return undefined;
  const slice = await readModalitySlice(r.refImageId);
  if (!slice || !slice.width || !slice.height) return undefined;
  const m = metaData.get("imagePlaneModule", r.refImageId) as Any;
  const finite3 = (v: ArrayLike<number> | undefined) =>
    !!v && v.length >= 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
  const plane =
    m && numOrNull(m.rowPixelSpacing) !== null && numOrNull(m.columnPixelSpacing) !== null &&
    finite3(m.imagePositionPatient) && finite3(m.rowCosines) && finite3(m.columnCosines)
      ? {
          imagePositionPatient: m.imagePositionPatient,
          rowCosines: m.rowCosines,
          columnCosines: m.columnCosines,
          rowPixelSpacing: numOrNull(m.rowPixelSpacing),
          columnPixelSpacing: numOrNull(m.columnPixelSpacing),
        }
      : null;
  const all = buildRoiPixelDump({ kind, mesh, slice, plane });
  if (!all) return undefined;
  // 統計から余白を除いているときは、書き出す画素も同じ母集団にする。
  const padding = getRoiStatsDisplay().excludePadding ? paddingRangeOf(r.refImageId) : null;
  const rows = padding ? all.filter((row) => row.value === undefined || !isPaddingValue(row.value, padding)) : all;
  return { rows, roiUid: uid, label, imageId: r.refImageId, unit: r.unit };
}

function getAnnotation(uid: string): Any {
  try {
    return (csAnnotation.state as Any).getAnnotation(uid);
  } catch {
    return null;
  }
}

function allAnnotations(): Any[] {
  try {
    const st = (csAnnotation.state as Any).getAllAnnotations?.();
    return Array.isArray(st) ? st : [];
  } catch {
    return [];
  }
}

/** いまどこかのビューポートに表示されている imageId（掃除の優先順位に使う）。 */
function displayedImageIds(): Set<string> {
  const out = new Set<string>();
  for (const engine of getRenderingEngines() ?? []) {
    for (const vp of engine?.getViewports() ?? []) {
      try {
        const id = (vp as Any).getCurrentImageId?.() as string | undefined;
        if (id) out.add(id);
      } catch {
        /* ボリュームビューポート等は持たない */
      }
    }
  }
  return out;
}

// ───────────────────────── 掃除（デバウンス） ─────────────────────────

let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;

/**
 * stale な ROI をまとめて計算し直す。デバウンス付き。
 *
 * <p>`getTextLines` がキャッシュを外したときにも呼ばれる。**必ず結果を書き込む**
 * （計算できなかった場合も `warnings` 付きで書く）ので、
 * 「毎フレーム外して毎フレーム掃除を予約する」ループにはならない。
 */
export function scheduleRoiStatsSweep(): void {
  if (timer !== null) return;
  // `window.setTimeout` は使わない（Electron の preload や worker・テストで window が無い）。
  timer = setTimeout(() => {
    timer = null;
    void sweep();
  }, DEBOUNCE_MS);
}

async function sweep(): Promise<void> {
  if (running) {
    scheduleRoiStatsSweep();
    return;
  }
  running = true;
  try {
    const shown = displayedImageIds();
    const stale: { uid: string; ann: Any; r: Resolved; sig: string; shown: boolean }[] = [];
    for (const ann of allAnnotations()) {
      const uid = ann?.annotationUID as string | undefined;
      if (!uid) continue;
      const r = resolveInputs(ann);
      if (!r) {
        // 🔴 **解決できなくても必ず結果を書く。** 書かないと `getTextLines` が毎回
        //    キャッシュを外し、そのたびに掃除を予約し続ける（100ms ごとの空回り）。
        storeUnresolved(uid, ann);
        continue;
      }
      const sig = signatureOf(r);
      if (byUid.get(uid)?.signature === sig) continue;
      stale.push({ uid, ann, r, sig, shown: shown.has(r.refImageId) });
    }
    if (!stale.length) return;
    // 見えているスライスの ROI から先に片付ける（画面の反応を優先）。
    stale.sort((a, b) => Number(b.shown) - Number(a.shown));
    const batch = stale.slice(0, MAX_PER_SWEEP);
    for (const s of batch) {
      const slice = (await readModalitySlice(s.r.refImageId)) ?? null;
      // 待っているあいだに消された ROI は書かない（消えた ROI の統計が残る）。
      if (!getAnnotation(s.uid)) continue;
      computeWithSlice(s.uid, s.ann, s.r, slice, {});
    }
    if (stale.length > batch.length) scheduleRoiStatsSweep();
    renderAnnotations();
    notify();
  } finally {
    running = false;
  }
}

/** 注釈だけを描き直す（画像の render は注釈を更新しない）。 */
function renderAnnotations(): void {
  const ids: string[] = [];
  for (const engine of getRenderingEngines() ?? []) {
    for (const vp of engine?.getViewports() ?? []) ids.push(vp.id);
  }
  if (!ids.length) return;
  try {
    triggerAnnotationRenderForViewportIds(ids);
  } catch {
    /* ビューポート未準備 */
  }
}

// ───────────────────────── 無効化・購読 ─────────────────────────

/**
 * 校正が変わったので全部捨てる（SUV 校正・XA 空間校正の変更）。
 * 署名にエポックが入っているので、実際の破棄は次の掃除で行われる。
 */
export function invalidateAllRoiStats(): void {
  calibrationEpoch++;
  scheduleRoiStatsSweep();
}

/** ROI が消えたらキャッシュからも消す（`byData` は WeakMap なので放置でよい）。 */
export function forgetRoiStats(uid: string): void {
  byUid.delete(uid);
}

let installed = false;

/**
 * Cornerstone のイベントに繋ぐ（アプリ起動時に 1 度）。
 *
 * <p>⚠ **`removeAllAnnotations()` は個々の `ANNOTATION_REMOVED` を発火しない**
 * （`fw/roi-manager-design.md` §11.5' で踏んだのと同じ罠）。ここでは削除の取りこぼしが
 * あっても「消えた ROI の統計が `byUid` に残る」だけで、表示は annotation を起点に引くので
 * 実害が無い。掃除のたびに参照されなくなった entry は次の全消去で落ちる。
 */
export function installRoiStatsWatcher(): () => void {
  if (installed) return () => undefined;
  installed = true;
  const onChanged = () => scheduleRoiStatsSweep();
  // 余白を除く設定が変わると署名が変わるので、掃除し直す。
  const offDisplay = subscribeRoiStatsDisplay(onChanged);
  const onRemoved = (evt: Any) => {
    const uid = evt?.detail?.annotation?.annotationUID as string | undefined;
    if (uid) forgetRoiStats(uid);
  };
  const E = csToolsEnums.Events;
  eventTarget.addEventListener(E.ANNOTATION_ADDED, onChanged);
  eventTarget.addEventListener(E.ANNOTATION_MODIFIED, onChanged);
  eventTarget.addEventListener(E.ANNOTATION_COMPLETED, onChanged);
  eventTarget.addEventListener(E.ANNOTATION_REMOVED, onRemoved);
  return () => {
    offDisplay();
    eventTarget.removeEventListener(E.ANNOTATION_ADDED, onChanged);
    eventTarget.removeEventListener(E.ANNOTATION_MODIFIED, onChanged);
    eventTarget.removeEventListener(E.ANNOTATION_COMPLETED, onChanged);
    eventTarget.removeEventListener(E.ANNOTATION_REMOVED, onRemoved);
    installed = false;
  };
}

/** 診断用: キャッシュ件数（automator の検証で「計算が走ったか」を見る）。 */
export function roiStatsCacheSize(): number {
  return byUid.size;
}
