/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * シリーズを丸ごと {@link RegVolume} として読み込む（設計: `fw/registration-design.md` §7）。
 *
 * <p>ここは cornerstone に依存する層。**`regCore` / `regGeometry` / `regMetrics` には
 * cornerstone を持ち込まない**（設計 §11）。境界をこのファイルに閉じることで、
 * 数値の部分をブラウザ無しでテストし続けられる。
 *
 * <p>校正は必ず `pixelCalibration.ts` 経由（`CLAUDE.md` 絶対ルール 2）。
 * `getPixelData()` に直接 slope/intercept を掛けると dicom-image-loader の preScale と
 * 二重適用になり CT で約 −1024 ずれる。
 */

import { imageLoader, metaData } from "@cornerstonejs/core";
import { buildLayoutFromDto, buildSeriesLayout } from "./seriesLayout";
import { imageIdForInstance, type ViewerMode } from "./imageId";
import { getModalityCalibration } from "./pixelCalibration";
import type { PixelQuantity } from "./pixelQuantity";
import { quantityOfImage } from "./pixelQuantitySource";
import { fetchSeriesLayout, type Instance } from "../api";
import { makeVolume, type RegVolume } from "./regGeometry";
import { sliceGeometry } from "./sliceGeometry";
import type { TFn } from "../i18n/i18n";
import type { Vec3 } from "./regTransform";
import { refuseVideo, resolveSeriesSpacing, VolumeRefusedError } from "./volumeSpacingGate";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;

/**
 * imageId から SOPInstanceUID を得る。
 *
 * <p>metadata を先に見て、無ければ wadouri の URL から取る（順序は
 * `viewer/segExport.ts` と揃えてある）。どちらでも取れなければ null（**捏造しない**）。
 */
function sopOf(imageId: string): string | null {
  const sc = metaData.get("sopCommonModule", imageId) as { sopInstanceUID?: string } | undefined;
  if (sc?.sopInstanceUID) return sc.sopInstanceUID;
  const m = /\/instances\/([^/]+)\//.exec(imageId);
  return m ? decodeURIComponent(m[1]) : null;
}

export interface LoadedRegVolume {
  readonly volume: RegVolume;
  /** DICOM の IOP（行方向 3, 列方向 3）。Worker へ渡すときに要る。 */
  readonly iop: number[];
  /** スライス 1 枚分の移動ベクトル。 */
  readonly sliceStep: Vec3;
  readonly frameOfReferenceUid: string;
  readonly modality: string;
  /**
   * ボリュームの z と**同じ並び**のスライス一覧（z=0 が先頭）。
   *
   * <p>SEG / RTDOSE の書き出しは「ボリュームの z 番目が、元シリーズのどのインスタンスか」を
   * 必要とする。ここで返さないと呼び出し側が並べ替えを**もう一度**書くことになり、
   * 並べ替えの答えが 2 つになる（この repo が繰り返し避けてきた事態）。
   */
  readonly slices: ReadonlyArray<{ readonly sopInstanceUid: string | null; readonly ipp: Vec3 }>;
  /**
   * 実際に読んだ先頭スライスの imageId（多フレーム・Parametric Map ではフレーム付き）。
   * 単位やスライス厚はここから取る（インスタンスの imageId だと、Parametric Map は未校正の生のファイルを指す）。
   */
  readonly firstImageId: string | null;
  /**
   * 読んだ各スライスの値の量（モダリティ値の単位）。`volume` の値には SUV などの換算が入っていることがある。
   * 保存する側は、換算を割り戻してからこの単位を付ける。
   */
  readonly quantities?: readonly PixelQuantity[];
}

/** 見積りがこれを超えたら、読み込む前に確認する（約 1.2 GB）。 */
export const REG_CONFIRM_BYTES = 1_200_000_000;

/** 読み込み前の見積り。**着手前に予測して確認する**（設計 §7-1）。 */
export interface VolumeEstimate {
  readonly bytes: number;
  readonly dims: [number, number, number];
  /** 空間 Fusion に必要な幾何（IOP/IPP）が揃っているか。 */
  readonly spatial: boolean;
}

/**
 * 読み込まずに大きさだけ見積もる。
 *
 * <p>「黙って進めて OOM で落とさない」ための材料（設計 §7-1）。呼び出し側は
 * fixed と moving の合計にピラミッド分（おおよそ 15%）を足して判断する。
 */
export async function estimateRegVolume(
  mode: ViewerMode,
  studyUid: string,
  seriesUid: string,
  instances: Instance[],
  c = 0,
  t = 0,
): Promise<VolumeEstimate> {
  const dto = await fetchSeriesLayout(studyUid, seriesUid);
  const imageIds = instances.map((i) => imageIdForInstance(mode, i.sopInstanceUid, studyUid, seriesUid));
  const layout = buildLayoutFromDto(dto, mode, studyUid, seriesUid) ?? buildSeriesLayout(imageIds);
  const zStack = layout.zStack(
    Math.min(Math.max(0, c), layout.nC - 1),
    Math.min(Math.max(0, t), layout.nT - 1),
  );
  const cols = dto.imageWidth || 512;
  const rows = dto.imageHeight || 512;
  const nz = zStack.length;
  return {
    bytes: cols * rows * nz * 4,
    dims: [cols, rows, nz],
    spatial: Boolean(dto.imageOrientationPatient && dto.zSpatial?.length),
  };
}

/**
 * スライスが等間隔でないシリーズを {@link loadRegVolume} が断るときの例外。
 * `null`（幾何が無い・読めない）とは別。呼び出し側が理由を利用者に示せるよう、kind と間隔の範囲を持たせる。
 */
export class NonUniformSliceSpacingError extends Error {
  constructor(
    readonly kind: "missing" | "irregular" | "duplicates" | "shifted",
    readonly minStepMm: number,
    readonly maxStepMm: number,
    message: string,
  ) {
    super(message);
    this.name = "NonUniformSliceSpacingError";
  }
}

/** 読み込み失敗を利用者向けの文言にする。等間隔でないシリーズの断りは翻訳した文言、それ以外は従来どおり。 */
export function regLoadErrorText(e: unknown, t: TFn): string {
  if (e instanceof NonUniformSliceSpacingError) {
    if (e.kind === "shifted") return t("regvolume.shifted");
    return t("regvolume.nonUniform", { kind: e.kind, min: e.minStepMm.toFixed(2), max: e.maxStepMm.toFixed(2) });
  }
  if (e instanceof VolumeRefusedError) return e.message;
  return String(e);
}

/**
 * シリーズを 1 本の {@link RegVolume} として読み込む。
 *
 * <p>スライスは **法線方向の位置で並べ替える**。ファイル名や InstanceNumber の順を
 * 信じると、逆順・欠番のあるシリーズで z が裏返り、レジストレーションは
 * 「よく合った鏡像」を返す（最も気付きにくい壊れ方）。
 *
 * <p>z の刻みは先頭 2 枚の IPP 差で決まる 1 つの値なので、欠損・不等間隔・重複のシリーズは
 * {@link NonUniformSliceSpacingError} で断る（返すと位置・体積が黙って誤る）。
 *
 * @returns 幾何（IOP/IPP）が無いシリーズでは `null`。レジストレーションは
 *   実座標が定義できないと成立しない。
 */
export async function loadRegVolume(
  mode: ViewerMode,
  studyUid: string,
  seriesUid: string,
  instances: Instance[],
  c = 0,
  t = 0,
  onProgress?: (loaded: number, total: number) => void,
): Promise<LoadedRegVolume | null> {
  refuseVideo(instances, "volumeSpacing.screen.registration");
  const dto = await fetchSeriesLayout(studyUid, seriesUid);
  if (!dto.imageOrientationPatient || !dto.zSpatial?.length) return null;

  const imageIds = instances.map((i) => imageIdForInstance(mode, i.sopInstanceUid, studyUid, seriesUid));
  const layout = buildLayoutFromDto(dto, mode, studyUid, seriesUid) ?? buildSeriesLayout(imageIds);
  const zStack = layout.zStack(
    Math.min(Math.max(0, c), layout.nC - 1),
    Math.min(Math.max(0, t), layout.nT - 1),
  );
  if (zStack.length === 0) return null;

  const iop = dto.imageOrientationPatient;
  const rc: Vec3 = [iop[0], iop[1], iop[2]];
  const rr: Vec3 = [iop[3], iop[4], iop[5]];
  const normal: Vec3 = [
    rc[1] * rr[2] - rc[2] * rr[1],
    rc[2] * rr[0] - rc[0] * rr[2],
    rc[0] * rr[1] - rc[1] * rr[0],
  ];

  type Loaded = { ipp: Vec3; pixels: Float32Array; w: number; imageId: string };
  const loaded: Loaded[] = [];
  let modality = "";

  for (let i = 0; i < zStack.length; i++) {
    const imageId = zStack[i];
    if (!imageId) continue;
    let image;
    try {
      image = await imageLoader.loadAndCacheImage(imageId);
    } catch {
      continue;
    }
    const plane: AnyObj = metaData.get("imagePlaneModule", imageId) ?? {};
    const ippArr = plane.imagePositionPatient;
    if (!Array.isArray(ippArr) || ippArr.length < 3) continue;
    if (!modality) {
      const general: AnyObj = metaData.get("generalSeriesModule", imageId) ?? {};
      modality = String(general.modality ?? "");
    }

    const img = image as AnyObj;
    const cols = (img.columns as number | undefined) ?? (img.width as number | undefined) ?? 0;
    const rows = (img.rows as number | undefined) ?? (img.height as number | undefined) ?? 0;
    const raw = img.getPixelData() as ArrayLike<number>;
    if (!cols || !rows || raw.length < cols * rows) continue; // カラー等は非対応

    const cal = getModalityCalibration(image, imageId);
    const pixels = new Float32Array(cols * rows);
    for (let n = 0; n < pixels.length; n++) pixels[n] = raw[n] * cal.scale + cal.offset;

    const ipp: Vec3 = [Number(ippArr[0]), Number(ippArr[1]), Number(ippArr[2])];
    loaded.push({
      ipp,
      pixels,
      w: ipp[0] * normal[0] + ipp[1] * normal[1] + ipp[2] * normal[2],
      imageId,
    });
    onProgress?.(loaded.length, zStack.length);
  }
  if (loaded.length === 0) return null;

  loaded.sort((a, b) => a.w - b.w);

  // 判定は MPR・3D と同じ `sliceGeometry`（新しいしきい値は作らない）。
  const geo = sliceGeometry(loaded.map((sl, i) => ({ id: sopOf(sl.imageId) ?? String(i), ipp: sl.ipp, iop })));
  if (geo.kind !== "uniform" && geo.kind !== "single") {
    const steps = geo.steps.map(Math.abs);
    const lo = Math.min(...steps), hi = Math.max(...steps);
    const detail = geo.kind === "missing" ? `, ${geo.missingCount} slice(s) missing` : "";
    throw new NonUniformSliceSpacingError(
      geo.kind, lo, hi,
      `Series slices are not evenly spaced (${geo.kind}${detail}; spacing ${lo.toFixed(3)}–${hi.toFixed(3)} mm).`,
    );
  }

  const cols = dto.imageWidth || 512;
  const rows = dto.imageHeight || 512;
  const data = new Float32Array(cols * rows * loaded.length);
  loaded.forEach((s, k) => data.set(s.pixels, k * cols * rows));

  const sliceStep: Vec3 = loaded.length > 1
    ? [loaded[1].ipp[0] - loaded[0].ipp[0], loaded[1].ipp[1] - loaded[0].ipp[1], loaded[1].ipp[2] - loaded[0].ipp[2]]
    : normal;

  const firstId = zStack.find(Boolean);
  // ★ FrameOfReferenceUID は **`imagePlaneModule`** から取る（本体の他の箇所——RTSTRUCT/SEG 書き出し・
  //   ThickSlab・MPR——もすべてそこから引いている）。`frameOfReferenceModule` という provider は
  //   dicom-image-loader が返さないので、こちらだけ**常に空文字**になっていた
  //   ＝ `sameFrameOfReference` が常に false で、位置合わせの初期化が毎回「別 FoR」扱いだった
  //   （2026-08-19 に H10 の実機検証で発覚）。
  const firstPlane = firstId ? (metaData.get("imagePlaneModule", firstId) as AnyObj) : null;
  const frameOfReferenceUid = String(
    firstPlane?.frameOfReferenceUID ??
      (firstId ? (metaData.get("frameOfReferenceModule", firstId) as AnyObj)?.frameOfReferenceUID : "") ??
      "",
  );

  // 画素の間隔がレイアウトに無いシリーズは、装置の校正か手入力の値を使う（1 mm を当てない）。
  const inPlane = dto.pixelSpacingCol > 0 && dto.pixelSpacingRow > 0
    ? { col: dto.pixelSpacingCol, row: dto.pixelSpacingRow }
    : await resolveSeriesSpacing(seriesUid, loaded.map((s) => s.imageId));

  // 体積は 1 つの移動ベクトルで組むので、面内のずれが位置に比例しないシリーズ（傾きが途中で変わるなど）は置けない。
  // 間隔の検査は法線方向だけなので、ここで 3 次元で見る。半画素を超えると別の画素を指す。
  const head = loaded[0].ipp, tail = loaded[loaded.length - 1].ipp;
  const off = Math.max(...loaded.map((s, k) => {
    const f = loaded.length > 1 ? k / (loaded.length - 1) : 0;
    return Math.hypot(...[0, 1, 2].map((a) => s.ipp[a] - head[a] - f * (tail[a] - head[a])));
  }));
  if (off > Math.min(inPlane.col, inPlane.row) / 2 && geo.kind === "uniform") {
    const steps = geo.steps.map(Math.abs);
    throw new NonUniformSliceSpacingError("shifted", Math.min(...steps), Math.max(...steps), `Slices are shifted in plane by an uneven amount (up to ${off.toFixed(3)} mm).`);
  }

  return {
    volume: makeVolume(
      data,
      [cols, rows, loaded.length],
      iop,
      loaded[0].ipp,
      inPlane.col,
      inPlane.row,
      sliceStep,
    ),
    iop: Array.from(iop),
    sliceStep,
    frameOfReferenceUid,
    modality,
    // 並べ替え後の順（＝ボリュームの z 順）で返す。
    slices: loaded.map((s) => ({ sopInstanceUid: sopOf(s.imageId), ipp: s.ipp })),
    firstImageId: firstId ?? null,
    quantities: loaded.map((s) => quantityOfImage(s.imageId)),
  };
}
