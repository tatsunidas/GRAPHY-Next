/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 2D タイルの断面の向き切替（軸位・冠状・矢状）。
 *
 * <p>ThickSlab と同じ型で、**`graphy-reformat:` スキームのカスタム画像ローダ**が StackViewport へ断面を
 * オンデマンドで供給する。W/L・LUT・向きマーカー・スケールバー・ホイール送り・参照線の既存 2D
 * パイプラインをそのまま使える。VolumeViewport は使わない（`fw/cornerstone-3d-geometry-caveat.md`:
 * 表示と計算の別幾何をまたがない）。
 *
 * <h3>幾何</h3>
 * 断面の計算は患者 LPS mm の自前・単一幾何で完結する。面の枠は `orthoMpr.computePanelLayout`
 * （ボリューム bbox に固定）、サンプルは `reslice.makeWorldSampler`（トリリニア）。
 * 合成画像の `imagePlaneModule` は**断面自身の真の幾何**（IPP・IOP・PixelSpacing）を返す
 * （ThickSlab は中心スライスへ委譲するが、向きが変わるのでここが違う）。
 *
 * <h3>値</h3>
 * ボリュームの値は既にモダリティ値（HU 等）なので、`modalityLutModule` は恒等にして GPU 側の
 * Modality LUT の二重適用を避ける（`pixelCalibration` 単一入口・ルール 2）。
 *
 * <h3>可否</h3>
 * {@link reformatAvailability} は**許可リスト方式**（確認済みの形だけ有効、不明は無効＋理由）。
 * 断面を黙って誤って出すより、出さない方が安全なため（`seriesRenderable` の fail-open と逆）。
 *
 * <h3>未決・未達（段 1 時点）</h3>
 * - 【未決】向き・位置（IPP・IOP）が Enhanced の機能グループの中にしか無い、1 SOP＝1 フレームの 3D 撮像は、
 *   バックエンドの従来経路（`SeriesLayoutAssembler`）が最上位のタグしか読まず、レイアウトにも Cornerstone の
 *   メタデータにも向きが入らないため `noGeometry` で無効にしている。バックエンドで機能グループの幾何を読ませるかは
 *   スタックの並び・座標同期にも効くので別件で判断する。最上位にも IPP・IOP がある同形式は有効（実アプリで検査済み）。
 * - 【対象外】時相（T）・チャンネル（C）が複数のシリーズ、Enhanced の `&frame=` 経路、PET の SUV（段 2・3）。
 * - 【未検査】斜位取得の実データ、Windows・macOS の実機、参照線（他タイルとの両方向）、
 *   構築中にタイルを閉じる／シリーズを替える操作、画像情報パネルへの向きの行。
 */
import { cache, metaData, registerImageLoader, utilities as csUtils } from "@cornerstonejs/core";
import { computePanelLayout, panelPixelToWorld, volumeCorners, type OrthoAxis, type PanelLayout } from "./orthoMpr";
import { makeWorldSampler, type ResliceVolume, type Vec3 } from "./reslice";
import type { SeriesDisplay } from "./seriesRenderable";

// ── 向き ───────────────────────────────────────────────────────────

export type ReformatOrientation = "native" | OrthoAxis;
export const REFORMAT_ORIENTATIONS: readonly ReformatOrientation[] = ["native", "axial", "coronal", "sagittal"];
export const isReformatOrientation = (v: unknown): v is ReformatOrientation =>
  typeof v === "string" && (REFORMAT_ORIENTATIONS as readonly string[]).includes(v);

// ── 可否（許可リスト方式の純関数） ─────────────────────────────────────

/** 無効の理由（i18n キーは `series.reformat.off.<reason>`）。 */
export type ReformatBlockReason =
  | "web"
  | "notImage"
  | "notSpatial"
  | "multiChannel"
  | "multiPhase"
  | "singleSlice"
  | "unknownFormat"
  | "noGeometry"
  | "modality"
  | "loaderFrames"
  | "concat"
  | "range"
  | "virtual"
  | "thickSlab"
  | "grid"
  | "fusion"
  | "gaps";

export type ReformatAvailability = { ok: true } | { ok: false; reason: ReformatBlockReason };

/** 段 1 で有効にするモダリティ。値空間（HU・MR の格納値）を確認済みの形だけ（不明は無効）。 */
const ALLOWED_MODALITIES: ReadonlySet<string> = new Set(["CT", "MR"]);

export interface ReformatAvailabilityInput {
  mode: "standalone" | "web";
  /** `classifySeriesDisplay` の結果。`image` 以外（動画・SR など）は無効。 */
  display: SeriesDisplay;
  /** レイアウトの軸の提示（null/省略は既定＝Z/C/T・slice）。 */
  axes?: { z?: { kind: string } | null } | null;
  /** スタック軸。`"t"` はフレーム列（XA 等）。 */
  stackAxis?: "z" | "t" | null;
  nC: number;
  nT: number;
  /** 実画像のある Z の枚数（欠けた位置を除く）。 */
  realSliceCount: number;
  /** 欠けた位置（ブランク）の数。 */
  blankCount: number;
  /** Enhanced の `&frame=N` ローダー切り出しか（段 3）。 */
  loaderFrames: boolean;
  /** `generalSeriesModule.modality`。未取得は null（不明＝無効）。 */
  modality: string | null;
  /** `imagePixelModule.photometricInterpretation`。未取得は null（不明＝無効）。 */
  photometric: string | null;
  /**
   * 向き・位置の情報（IOP・IPP）があるか。Cornerstone 標準のメタデータにも、レイアウトにも向きが無い形式
   * （Enhanced の機能グループの中にだけ幾何がある 1 フレーム SOP など）は断面を作れない。未取得は null（不明＝無効）。
   */
  hasGeometry: boolean | null;
  concat: boolean;
  range: boolean;
  /** プラグインの一時シリーズ（仮想レイアウト）。 */
  virtualLayout: boolean;
  thickSlab: boolean;
  grid: boolean;
  fusion: boolean;
}

/**
 * 断面の向き切替が使えるか。**SOP クラスや NumberOfFrames では決めない**（軸の提示で決める）。
 * 1 SOP = 1 スライスの 3D 撮像（Enhanced IOD でも 1 フレームのもの）は、通常のスタックと同じ軸の提示になるので有効。
 */
export function reformatAvailability(i: ReformatAvailabilityInput): ReformatAvailability {
  const no = (reason: ReformatBlockReason): ReformatAvailability => ({ ok: false, reason });
  if (i.mode !== "standalone") return no("web");
  if (i.display !== "image") return no("notImage");
  if (i.concat) return no("concat");
  if (i.range) return no("range");
  if (i.virtualLayout) return no("virtual");
  // 空間スライスの並びだけ（Shot/Frame/Pullback は空間の並びではない）。軸の提示が無ければ既定＝slice。
  const zKind = i.axes?.z?.kind ?? "slice";
  if (zKind !== "slice" || i.stackAxis === "t") return no("notSpatial");
  if (i.loaderFrames) return no("loaderFrames");
  if (i.nC > 1) return no("multiChannel");
  if (i.nT > 1) return no("multiPhase");
  if (i.blankCount > 0) return no("gaps");
  if (i.realSliceCount < 2) return no("singleSlice");
  // 以降は画素のメタデータが要る。未取得（null）は不明＝無効（取得後に再評価される）。
  if (i.modality == null || i.photometric == null) return no("unknownFormat");
  if (!ALLOWED_MODALITIES.has(i.modality.trim().toUpperCase())) return no("modality");
  if (i.photometric.trim().toUpperCase() !== "MONOCHROME2") return no("modality");
  if (i.hasGeometry == null) return no("unknownFormat");
  // 未決: 機能グループにだけ幾何を持つ Enhanced はここで落ちる（上の「未決・未達」を参照）。
  if (!i.hasGeometry) return no("noGeometry");
  if (i.thickSlab) return no("thickSlab");
  if (i.grid) return no("grid");
  if (i.fusion) return no("fusion");
  return { ok: true };
}

// ── 面の幾何 ───────────────────────────────────────────────────────

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scaleV = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];

/** 面の 1 辺の画素数の上限。超えるときは画素間隔を粗くする（構築時間・メモリの上限）。 */
export const REFORMAT_MAX_SIDE_PX = 1024;

export interface ReformatGeom {
  orientation: OrthoAxis;
  /** 面の枠（ボリューム bbox に固定。深さでは動かない）。 */
  layout: PanelLayout;
  /** 面の枚数（法線方向）。 */
  count: number;
  /** 隣り合う面の間隔（mm）。法線に最も近いボリューム軸の間隔。 */
  step: number;
  /** k=0 の面の深さ（法線方向の mm）。 */
  depth0: number;
}

/** ボリュームと向きから面の幾何を作る（純関数）。 */
export function makeReformatGeom(vol: ResliceVolume, orientation: OrthoAxis, maxSidePx = REFORMAT_MAX_SIDE_PX): ReformatGeom {
  let layout = computePanelLayout(vol, orientation);
  const side = Math.max(layout.widthPx, layout.heightPx);
  if (side > maxSidePx) {
    // 1 辺が上限に収まる最小の画素間隔（粗くするだけ。細かくはしない）。
    layout = computePanelLayout(vol, orientation, (layout.pxSpacing * side) / maxSidePx);
  }
  const corners = volumeCorners(vol);
  let dMin = Infinity;
  let dMax = -Infinity;
  for (const c of corners) {
    const d = dot(c, layout.normal);
    if (d < dMin) dMin = d;
    if (d > dMax) dMax = d;
  }
  // 法線に最も近いボリューム軸の間隔を刻みにする（軸位 = スライス間隔、冠状・矢状 = 面内間隔）。
  const dirs: Vec3[] = [
    [vol.direction[0], vol.direction[1], vol.direction[2]],
    [vol.direction[3], vol.direction[4], vol.direction[5]],
    [vol.direction[6], vol.direction[7], vol.direction[8]],
  ];
  let best = 0;
  for (let a = 1; a < 3; a++) if (Math.abs(dot(dirs[a], layout.normal)) > Math.abs(dot(dirs[best], layout.normal))) best = a;
  const step = vol.spacing[best] > 0 ? vol.spacing[best] : 1;
  const count = Math.max(1, Math.floor((dMax - dMin) / step + 1e-6) + 1);
  return { orientation, layout, count, step, depth0: dMin };
}

/** k 枚目の面の深さ（法線方向の mm）。 */
export const kToDepth = (g: ReformatGeom, k: number): number => g.depth0 + k * g.step;

/** 深さ（mm）に最も近い面の番号（範囲内に丸める）。 */
export function depthToK(g: ReformatGeom, depth: number): number {
  const k = Math.round((depth - g.depth0) / g.step);
  return Math.min(Math.max(0, k), g.count - 1);
}

/** k 枚目の面の DICOM 幾何（IPP は画素 (0,0) の中心。IOP は行方向・列方向の余弦）。 */
export interface ReformatPlane {
  ipp: Vec3;
  iop: [number, number, number, number, number, number];
  pixelSpacing: [number, number];
  rows: number;
  columns: number;
  sliceThickness: number;
  sliceLocation: number;
}

export function reformatPlaneAt(g: ReformatGeom, k: number): ReformatPlane {
  const L = g.layout;
  const depth = kToDepth(g, k);
  // panelPixelToWorld は center の法線成分だけを深さに使う（面内成分は捨てる）。
  const ipp = panelPixelToWorld(L, scaleV(L.normal, depth), 0, 0);
  return {
    ipp,
    iop: [L.rowDir[0], L.rowDir[1], L.rowDir[2], L.colDir[0], L.colDir[1], L.colDir[2]],
    pixelSpacing: [L.pxSpacing, L.pxSpacing],
    rows: L.heightPx,
    columns: L.widthPx,
    sliceThickness: g.step,
    sliceLocation: depth,
  };
}

/** k 枚目の面を Float32 で描く（純関数。ローダと検査が同じ関数を通る）。 */
export function renderReformatPlane(vol: ResliceVolume, g: ReformatGeom, k: number): Float32Array {
  const L = g.layout;
  const sample = makeWorldSampler(vol, "linear");
  const out = new Float32Array(L.widthPx * L.heightPx);
  const depth = kToDepth(g, k);
  const dvec = scaleV(L.normal, depth);
  let o = 0;
  for (let py = 0; py < L.heightPx; py++) {
    const v = L.vMin + py * L.pxSpacing;
    const bx = dvec[0] + L.colDir[0] * v;
    const by = dvec[1] + L.colDir[1] * v;
    const bz = dvec[2] + L.colDir[2] * v;
    for (let px = 0; px < L.widthPx; px++) {
      const u = L.uMin + px * L.pxSpacing;
      out[o++] = sample([bx + L.rowDir[0] * u, by + L.rowDir[1] * u, bz + L.rowDir[2] * u]);
    }
  }
  return out;
}

// ── 「いまの位置」（患者座標の 1 点）と深さの写像 ─────────────────────────────

/**
 * 表示位置は患者座標の 1 点 P で持つ。向き・C/T・原画像への復帰をまたいで**同じ位置（mm）を保つ**
 * （枚数の添字では持ち越さない。ThickSlab の `originalToDigitalZ` と同じ考え）。
 * 面 k を選んだら、P の法線成分だけを面の深さに置き換える（面内の位置は動かさない）。
 */
export function pointWithDepth(p: Vec3, normal: Vec3, depth: number): Vec3 {
  const d = depth - dot(p, normal);
  return [p[0] + normal[0] * d, p[1] + normal[1] * d, p[2] + normal[2] * d];
}

/** 点 P に最も近い面の番号。 */
export const kForPoint = (g: ReformatGeom, p: Vec3): number => depthToK(g, dot(p, g.layout.normal));

/**
 * 原画像（native）の Z → 表示位置の点。スライスの中心（IPP から面内の半分進んだ点）。
 * IPP はスライスの角（画素 (0,0) の中心）なので、そのままだと冠状・矢状の位置が端に寄る。
 */
export function nativeSliceCenter(
  ipp: Vec3,
  iop: ArrayLike<number> | null | undefined,
  rows: number,
  columns: number,
  pixelSpacing: [number, number],
): Vec3 {
  if (!iop || iop.length < 6) return ipp;
  const rowDir: Vec3 = [iop[0], iop[1], iop[2]];
  const colDir: Vec3 = [iop[3], iop[4], iop[5]];
  const du = ((columns - 1) / 2) * pixelSpacing[1]; // 列方向（rowDir に沿う）
  const dv = ((rows - 1) / 2) * pixelSpacing[0];
  return [
    ipp[0] + rowDir[0] * du + colDir[0] * dv,
    ipp[1] + rowDir[1] * du + colDir[1] * dv,
    ipp[2] + rowDir[2] * du + colDir[2] * dv,
  ];
}

/** 原画像の Z のうち、点 P の法線方向の位置に最も近いもの。位置が読めないスライスは除く。 */
export function nearestNativeZ(ipps: ReadonlyArray<Vec3 | null>, normal: Vec3, p: Vec3): number | null {
  const target = dot(p, normal);
  let best: number | null = null;
  let bestD = Infinity;
  for (let z = 0; z < ipps.length; z++) {
    const ipp = ipps[z];
    if (!ipp) continue;
    const d = Math.abs(dot(ipp, normal) - target);
    if (d < bestD) {
      bestD = d;
      best = z;
    }
  }
  return best;
}

// ── セッション・imageId ────────────────────────────────────────────

const SCHEME = "graphy-reformat";

interface ReformatSession {
  vol: ResliceVolume;
  geom: ReformatGeom;
  /** メタデータの委譲元（原画像の先頭）。 */
  metaSourceId: string;
  /** 断面の画素の元になった画像（ボリュームを作った全スライス）。 */
  sourceImageIds: string[];
}

const sessions = new Map<string, ReformatSession>();
let serial = 0;

/**
 * セッションを登録して imageId のトークンを返す。ボリュームを作り直したら別トークンになる
 * （古い画像を新しい断面と取り違えない）。同じボリューム・向きなら同じトークン＝imageId 配列が安定する。
 */
export function registerReformatSession(params: {
  seriesUid: string;
  c: number;
  t: number;
  volumeSerial: number;
  vol: ResliceVolume;
  geom: ReformatGeom;
  metaSourceId: string;
  sourceImageIds: string[];
}): string {
  const token = encodeURIComponent(
    `${params.seriesUid}|${params.c}|${params.t}|${params.geom.orientation}|v${params.volumeSerial}|${params.geom.count}|${params.geom.layout.widthPx}x${params.geom.layout.heightPx}`,
  );
  sessions.set(token, { vol: params.vol, geom: params.geom, metaSourceId: params.metaSourceId, sourceImageIds: params.sourceImageIds });
  return token;
}

/** 使い終えたセッションを消す（ボリュームの参照を手放す）。 */
export function unregisterReformatSession(token: string): void {
  sessions.delete(token);
}

/** 参照を手放した断面を片付けるまでの待ち（表示の差し替えが終わる前に消して、読み込み中の画像を失敗させない）。 */
export const REFORMAT_PURGE_DELAY_MS = 1500;

/**
 * 断面のセッションと、画像キャッシュに残った断面を片付ける（遅延）。ボリュームの参照を手放し、
 * 数百枚ぶんの Float32 断面が画像キャッシュを占めたままにならないようにする。
 */
export function purgeReformatSession(token: string, count: number, delayMs = REFORMAT_PURGE_DELAY_MS): void {
  setTimeout(() => {
    for (let k = 0; k < count; k++) {
      const id = reformatImageId(token, k);
      try {
        if (cache.getImageLoadObject?.(id)) cache.removeImageLoadObject(id);
      } catch {
        /* キャッシュに無い */
      }
    }
    sessions.delete(token);
  }, delayMs);
}

/** 登録の有無（検査・診断用）。 */
export const hasReformatSession = (token: string): boolean => sessions.has(token);

/** ボリュームの世代番号を採る（作り直しのたびに増える）。 */
export const nextVolumeSerial = (): number => ++serial;

export function reformatImageId(token: string, k: number): string {
  return `${SCHEME}:${token}#${k}`;
}

export function parseReformatImageId(imageId: string): { token: string; k: number } | null {
  if (typeof imageId !== "string" || !imageId.startsWith(`${SCHEME}:`)) return null;
  const rest = imageId.slice(SCHEME.length + 1);
  const hash = rest.lastIndexOf("#");
  if (hash < 0) return null;
  const k = Number(rest.slice(hash + 1));
  if (!Number.isInteger(k) || k < 0) return null;
  return { token: rest.slice(0, hash), k };
}

/** 合成 imageId か。 */
export const isReformatImageId = (imageId: string): boolean => typeof imageId === "string" && imageId.startsWith(`${SCHEME}:`);

/** 断面の画素の元になった画像。断面でなければ null、セッションが無ければ空。 */
export function reformatSourceImageIds(imageId: string): string[] | null {
  if (!isReformatImageId(imageId)) return null;
  const parsed = parseReformatImageId(imageId);
  return (parsed && sessions.get(parsed.token)?.sourceImageIds) || [];
}

// ── ローダ・メタデータ ────────────────────────────────────────────────

async function computeReformatImage(imageId: string): Promise<Record<string, unknown>> {
  const parsed = parseReformatImageId(imageId);
  if (!parsed) throw new Error(`reformat: bad imageId ${imageId}`);
  const session = sessions.get(parsed.token);
  if (!session) throw new Error(`reformat: session not found (${parsed.token})`);
  const { vol, geom, metaSourceId } = session;
  if (parsed.k >= geom.count) throw new Error(`reformat: slice ${parsed.k} out of range (${geom.count})`);

  const L = geom.layout;
  const data = renderReformatPlane(vol, geom, parsed.k);
  let minPixelValue = Infinity;
  let maxPixelValue = -Infinity;
  for (let p = 0; p < data.length; p++) {
    const v = data[p];
    if (v < minPixelValue) minPixelValue = v;
    if (v > maxPixelValue) maxPixelValue = v;
  }
  if (!Number.isFinite(minPixelValue)) {
    minPixelValue = 0;
    maxPixelValue = 0;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const voi: any = metaData.get("voiLutModule", metaSourceId) ?? {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const plane: any = metaData.get("imagePlaneModule", metaSourceId) ?? {};
  const wc = Array.isArray(voi.windowCenter) ? voi.windowCenter[0] : voi.windowCenter;
  const ww = Array.isArray(voi.windowWidth) ? voi.windowWidth[0] : voi.windowWidth;

  const voxelManager = csUtils.VoxelManager.createImageVoxelManager({
    width: L.widthPx,
    height: L.heightPx,
    scalarData: data,
    numberOfComponents: 1,
    id: imageId,
  });

  return {
    imageId,
    referencedImageId: metaSourceId,
    dataType: "Float32Array",
    color: false,
    rgba: false,
    numberOfComponents: 1,
    slope: 1,
    intercept: 0,
    windowCenter: Number.isFinite(wc) ? wc : 0,
    windowWidth: Number.isFinite(ww) ? ww : 0,
    minPixelValue,
    maxPixelValue,
    rows: L.heightPx,
    columns: L.widthPx,
    height: L.heightPx,
    width: L.widthPx,
    columnPixelSpacing: L.pxSpacing,
    rowPixelSpacing: L.pxSpacing,
    sliceThickness: geom.step,
    invert: false,
    getPixelData: () => voxelManager.getScalarData(),
    getCanvas: undefined,
    voxelManager,
    sizeInBytes: data.byteLength,
    FrameOfReferenceUID: plane.frameOfReferenceUID,
  };
}

let registered = false;

/**
 * `graphy-reformat:` の画像ローダと、メタデータプロバイダ（高優先）を登録する。冪等。
 * `imagePlaneModule` は断面自身の幾何、`modalityLutModule` は恒等、それ以外は原画像の先頭へ委譲する。
 */
export function registerReformatLoader(): void {
  if (registered) return;
  registered = true;

  registerImageLoader(SCHEME, (imageId: string) => ({ promise: computeReformatImage(imageId) }));

  metaData.addProvider((type: string, ...query: string[]): unknown => {
    const imageId = query[0];
    const parsed = parseReformatImageId(imageId);
    if (!parsed) return undefined;
    const session = sessions.get(parsed.token);
    if (!session) return undefined;
    const { geom, metaSourceId } = session;

    if (type === "modalityLutModule") {
      // 値は校正済み（HU 等）。GPU 側の Modality LUT は恒等にして二重適用を防ぐ。
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const src: any = metaData.get("modalityLutModule", metaSourceId) ?? {};
      return { rescaleSlope: 1, rescaleIntercept: 0, rescaleType: src.rescaleType };
    }
    if (type === "imagePlaneModule") {
      if (parsed.k >= geom.count) return undefined;
      const p = reformatPlaneAt(geom, parsed.k);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const src: any = metaData.get("imagePlaneModule", metaSourceId) ?? {};
      return {
        frameOfReferenceUID: src.frameOfReferenceUID,
        rows: p.rows,
        columns: p.columns,
        imageOrientationPatient: [...p.iop],
        rowCosines: [p.iop[0], p.iop[1], p.iop[2]],
        columnCosines: [p.iop[3], p.iop[4], p.iop[5]],
        imagePositionPatient: [...p.ipp],
        pixelSpacing: [...p.pixelSpacing],
        rowPixelSpacing: p.pixelSpacing[0],
        columnPixelSpacing: p.pixelSpacing[1],
        sliceThickness: p.sliceThickness,
        sliceLocation: p.sliceLocation,
        usingDefaultValues: false,
      };
    }
    // generalSeriesModule / voiLutModule / imagePixelModule / patientModule などは原画像の先頭へ委譲。
    return metaData.get(type, metaSourceId);
  }, 10000);
}
