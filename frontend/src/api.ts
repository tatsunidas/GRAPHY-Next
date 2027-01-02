/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { HttpError, extractErrorMessage, httpGet, httpSend } from "./http";
import { chunkForQuery } from "./urlChunk";
import { apiBase } from "./apiBase";
import type { IbsiCheckResult, IbsiReport } from "./radiomics/ibsiCheck";
import { planSegChunks, SegTooLargeError } from "./viewer/segChunks";

// apiBase は apiBase.ts へ分離（循環インポート回避）。互換のため再エクスポート。
export { apiBase } from "./apiBase";

export interface AppStatus {
  app: string;
  version: string;
  mode: string;
  activeProfiles: string[];
  javaVersion: string;
  demo?: boolean;
  /** 公開デモで、ログインせずに閲覧している（保存はできない）。 */
  guest?: boolean;
}

export interface Study {
  studyInstanceUid: string;
  patientId: string;
  patientName: string | null;
  studyDate: string | null;
  studyDescription: string | null;
  modality: string | null;
  /**
   * スタディが持つシリーズのモダリティを重複なしで列挙したもの。
   *
   * ★ `modality` は検索の絞り込みキーとして残してあり、集計上 1 つしか入らない
   * （CT/PT/NM を持つスタディが "PT" だけに見えていた）。表示にはこちらを使う。
   */
  modalities?: string[] | null;
  /** SOP インスタンス数。「枚数」の表示には {@link imageCount}（フレーム総数）を使う。 */
  numberOfInstances: number;
  /** フレーム総数。分からない（未取得・web）ときは null。 */
  numberOfFrames?: number | null;
}

export interface Series {
  seriesInstanceUid: string;
  modality: string | null;
  seriesNumber: number | null;
  seriesDescription: string | null;
  /**
   * 代表インスタンスの SOP クラス。「画像として開けるシリーズか」の判定に使う
   * （`viewer/seriesRenderable.ts`）。**web（QIDO）では取れないことがある**ので null 可。
   */
  sopClassUid: string | null;
  /** SOP インスタンス数。「枚数」の表示には {@link imageCount}（フレーム総数）を使う。 */
  numberOfInstances: number;
  /** フレーム総数。分からない（未取得・web）ときは null。 */
  numberOfFrames?: number | null;
}

export interface Instance {
  sopInstanceUid: string;
  instanceNumber: number | null;
  sopClassUid: string | null;
  /**
   * 転送構文。**動画で包まれた画像（H.264 の US Multi-frame 等）を見分けるために使う**
   * （`viewer/seriesRenderable.ts` の `isVideoInstance`）。web(QIDO) では取れず null になる。
   */
  transferSyntaxUid: string | null;
}

export interface StudyFilters {
  patientId?: string;
  patientName?: string;
  studyDateFrom?: string;
  studyDateTo?: string;
  modality?: string; // カンマ区切りの複数モダリティ（例 "CT,MR"）
  accessionNumber?: string;
  /** StudyInstanceUID 直接指定（他条件は無視して当該 study を返す。カンマ区切りで複数）。IHE IID 起動と取り込み直後の一覧。 */
  studyInstanceUid?: string;
  /**
   * 患者 ID か氏名が空（匿名化などで消えた）のスタディだけ。部分一致の検索は空に何も一致しないので、
   * 空を探すにはこの条件を使う（患者 ID に空文字を渡しても、下の組み立てで捨てられて無条件になる）。
   * DICOMweb（QIDO-RS）には問い方が無く、Web モードでは効かない。
   */
  missingPatientInfo?: boolean;
  /** 患者 ID・氏名の一致の方式（無ければ部分一致）。standalone のみで、Web モードでは PACS の照合規則になる。 */
  patientIdMatch?: "contains" | "prefix" | "exact";
  patientNameMatch?: "contains" | "prefix" | "exact";
  /** 利用者が非表示にしたスタディを外す（standalone のみ）。UID の直接指定では効かない。 */
  excludeHidden?: boolean;
  /** 患者の性別（M・F・O）。 */
  patientSex?: "M" | "F" | "O";
  /** 患者の生年月日（YYYYMMDD の 1 日、または from-to・from-・-to の範囲）。 */
  patientBirthDate?: string;
  /** 患者名をあいまい一致で探す（Web モードで相手が対応していれば。人名の条件だけに効く。既定はオフ）。 */
  fuzzyName?: boolean;
}

export const fetchStatus = () => httpGet<AppStatus>("/api/status");

const fetchStudiesOnce = (filters?: StudyFilters) => {
  const params = new URLSearchParams();
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v) params.set(k, v);
    }
  }
  const qs = params.toString();
  return httpGet<Study[]>(`/api/studies${qs ? `?${qs}` : ""}`);
};

/**
 * `studyInstanceUid`（カンマ区切り）が URL に収まらない長さなら、`urlChunk.ts` で分けて取り、
 * 重複を除いて結合する（アルバムや取り込み直後の一覧）。**1 本に収まるときは今までと同じ 1 リクエスト**。
 * 1 つでも失敗したら全体を失敗にする（一部だけ出して「残りは無い」と読ませない）。
 */
export const fetchStudies = async (filters?: StudyFilters): Promise<Study[]> => {
  const uids = filters?.studyInstanceUid?.split(",").filter((u) => u);
  const chunks = uids ? chunkForQuery(uids) : [];
  if (!filters || chunks.length <= 1) return fetchStudiesOnce(filters);
  const parts = await Promise.all(
    chunks.map((c) => fetchStudiesOnce({ ...filters, studyInstanceUid: c.join(",") })),
  );
  const seen = new Set<string>();
  return parts.flat().filter((s) => !seen.has(s.studyInstanceUid) && !!seen.add(s.studyInstanceUid));
};

export const fetchSeries = (studyUid: string) =>
  httpGet<Series[]>(`/api/studies/${encodeURIComponent(studyUid)}/series`);

export const fetchInstances = (studyUid: string, seriesUid: string) =>
  httpGet<Instance[]>(
    `/api/studies/${encodeURIComponent(studyUid)}/series/${encodeURIComponent(seriesUid)}/instances`,
  );

/**
 * web: シリーズ全インスタンスを BFF に WADO-RS 一括取得させてキャッシュに載せる（volume 構築前の高速化）。
 * standalone は no-op（cached:0）。失敗しても呼び出し側は個別取得にフォールバックできる。
 */
export const prefetchSeries = (studyUid: string, seriesUid: string) =>
  httpSend<{ cached: number }>(
    `/api/studies/${encodeURIComponent(studyUid)}/series/${encodeURIComponent(seriesUid)}/prefetch`,
    "POST",
  );

/** TagViewer: DICOM 属性ダンプの 1 行（SQ ネストは depth で表現）。 */
export interface TagDumpRow {
  /** シーケンスのネスト深さ（0=トップレベル）。 */
  depth: number;
  /** {@code (gggg,eeee)} 形式のタグ番号。 */
  tag: string;
  /** キーワード（無ければ空）。 */
  name: string;
  vr: string;
  value: string;
}

/** 単一インスタンス（SOP）の属性ダンプを取得する（standalone/web どちらでも動く）。 */
export const fetchInstanceTags = (studyUid: string, seriesUid: string, sopUid: string) =>
  httpGet<TagDumpRow[]>(
    `/api/studies/${encodeURIComponent(studyUid)}/series/${encodeURIComponent(seriesUid)}/instances/${encodeURIComponent(sopUid)}/tags`,
  );

/** Encapsulated PDF Storage の SOP Class UID（ピクセル無し＝画像ビューア非対応）。 */
export const ENCAPSULATED_PDF_SOP_CLASS = "1.2.840.10008.5.1.4.1.1.104.1";

// encapsulated 動画の SOP クラス判定は、他の SOP クラス表と同じ場所（viewer/seriesRenderable.ts）に
// 置いてある。api.ts からも従来どおり参照できるよう再エクスポートする。
export {
  VIDEO_PHOTOGRAPHIC_SOP_CLASS,
  VIDEO_SOP_CLASSES,
  VIDEO_TRANSFER_SYNTAXES,
  isVideoSopClass,
  isVideoTransferSyntax,
  isVideoInstance,
} from "./viewer/seriesRenderable";

/** Encapsulated Document（PDF 等）の中身を配信する URL（inline / download）。 */
export const instanceDocumentUrl = (sopUid: string, download = false) =>
  `${apiBase()}/api/instances/${encodeURIComponent(sopUid)}/document${download ? "?download=true" : ""}`;

/**
 * encapsulated 動画を {@code video/mp4} として配信する URL（standalone のみ。Range 対応）。
 * {@code <video>} の src / Cornerstone VideoViewport のメタデータプロバイダから参照する。
 */
export const videoRenderedUrl = (sopUid: string) =>
  `${apiBase()}/api/instances/${encodeURIComponent(sopUid)}/rendered`;

/** 動画諸元（backend がヘッダから導出）。再生 UI とフレーム換算に使う。 */
export interface VideoMetadata {
  rows: number;
  columns: number;
  numberOfFrames: number;
  /** 1 秒あたりフレーム数（FrameTime 優先、無ければ CineRate。不明なら 0）。 */
  fps: number;
  frameTimeMs: number | null;
  cineRate: number | null;
  durationSec: number | null;
  transferSyntaxUid: string | null;
  /** true の場合、転送構文から見てブラウザ非対応のため配信には サーバ側の ffmpeg 変換が必要。 */
  transcodeRequired: boolean;
  /**
   * サーバ側で変換できるか（ffmpeg があるか）。P4 以降 `/rendered` は MPEG2 等も変換して配信するので、
   * **`transcodeRequired && !transcodeAvailable` の時だけ**再生不可の案内を出す。
   */
  transcodeAvailable: boolean;
}

/**
 * SR の内容の木を取得する（backend `SrContentController`）。SR でない・読めないときは理由つきで例外になる
 * （画面が理由を出す）。型は `viewer/srModel.ts`。
 */
export const fetchSrContent = (studyUid: string, seriesUid: string, sopUid: string) =>
  httpGet<import("./viewer/srModel").SrDocument>(
    `/api/studies/${encodeURIComponent(studyUid)}/series/${encodeURIComponent(seriesUid)}/instances/${encodeURIComponent(sopUid)}/sr`,
  );

/** 動画諸元を取得する（standalone）。 */
export const fetchVideoMetadata = (sopUid: string) =>
  httpGet<VideoMetadata>(`/api/instances/${encodeURIComponent(sopUid)}/video-metadata`);

export interface SeriesLayoutCell {
  c: number;
  z: number;
  t: number;
  sopInstanceUid: string;
  /** Siemens モザイクのタイル番号（0..N-1）。非モザイクは -1。 */
  frame?: number;
}

/** Z インデックスごとの ImagePositionPatient（Fusion trilinear 補間用）。 */
export interface SeriesLayoutZSpatial {
  z: number;
  imagePositionPatient: [number, number, number];
}

/**
 * ボクセルあたりのバイト数を決めるピクセル形式（ボリューム構築前のメモリ量予測用。
 * `fw/volume-memory-guard.md` §2.1）。BitsAllocated だけでは型が決まらないため rescale も含む。
 */
export interface SeriesPixelFormat {
  bitsAllocated: number;
  /** 1 = signed。 */
  pixelRepresentation: number;
  /** RGB なら 3。 */
  samplesPerPixel: number;
  rescaleSlope: number;
  rescaleIntercept: number;
  /** Modality LUT の表を当てる画像の、表の出力のビット数。当てなければ 0。 */
  modalityLutBits?: number;
}

/** シリーズの 5D(ZCT) レイアウト（backend がヘッダから導出）。 */
export interface SeriesLayoutDto {
  nZ: number;
  nC: number;
  nT: number;
  cDimension: string | null;
  tDimension: string | null;
  cells: SeriesLayoutCell[];
  /** IOP 6 要素（行/列方向余弦）。Fusion 精密アライメント用。null なら未取得。 */
  imageOrientationPatient: [number, number, number, number, number, number] | null;
  /** 行間隔 [mm]。0 なら未取得。 */
  pixelSpacingRow: number;
  /** 列間隔 [mm]。0 なら未取得。 */
  pixelSpacingCol: number;
  imageWidth: number;
  imageHeight: number;
  /** Z インデックスごとの IPP リスト（z 昇順）。null なら未取得。 */
  zSpatial: SeriesLayoutZSpatial[] | null;
  /** FrameOfReferenceUID。セグメンテーション labelmap のメタデータ供給／volume 再構成の FoR 判定用。null なら未取得。 */
  frameOfReferenceUID: string | null;
  /** ピクセル形式。ボリューム構築前のメモリ量予測用。null なら未取得（予測をスキップする）。 */
  pixelFormat?: SeriesPixelFormat | null;
  /** 軸の提示とスタック軸。null なら既定（Z/C/T・stackAxis="z"）＝ CT/MR の従来動作。`fw/angio-design.md` §5.7。 */
  axes?: SeriesAxesDto | null;
  /** セルの `frame` がモザイクのタイル番号か（ファイルのフレーム番号ではない）。 */
  mosaic?: boolean;
}

/** 1 つの軸の提示（UI ラベルと種別）。 */
export interface SeriesAxisDto {
  /** UI に出すラベル（"Z" / "Shot" / "Frame" 等）。 */
  label: string;
  /** 軸の種別。UI は空間スライス軸前提の機能（ThickSlab/Sync/参照線）の可否をこれで決める。 */
  kind: "slice" | "shot" | "frame" | "echo" | "bvalue" | "temporal" | "pullback" | "generic";
}

/**
 * 軸の提示モデル（`fw/angio-design.md` §5.7）。
 * Z/T/C はボリューム用、Shot/Frame は投影・シネ用（XA では z=Shot、t=Frame）。
 * 定義の正本は backend の `SeriesLayout.java` のクラス javadoc と `fw/series-axes.md`。
 */
export interface SeriesAxesDto {
  z: SeriesAxisDto | null;
  c: SeriesAxisDto | null;
  t: SeriesAxisDto | null;
  /** 画像スタック（ホイール送り／Grid／プリフェッチの単位）をどの軸に割り当てるか。 */
  stackAxis: "z" | "t";
  /** true なら frame>=0 のセルを `&frame=N+1` のローダー切り出しで読む（Enhanced 多フレーム）。 */
  loaderFrames?: boolean;
}

export interface TagInfo {
  tag: string;
  keyword: string;
  vr: string;
}

/** タグ番号(8桁hex) → keyword/VR（dcm4che 辞書）。 */
export const fetchTagInfo = (tag: string) =>
  httpGet<TagInfo>(`/api/dicom/tag?tag=${encodeURIComponent(tag)}`);

export const fetchSeriesLayout = (studyUid: string, seriesUid: string) =>
  httpGet<SeriesLayoutDto>(
    `/api/studies/${encodeURIComponent(studyUid)}/series/${encodeURIComponent(seriesUid)}/layout`,
  );

// ── アンギオの解析結果の保存（GSPS / QCA SR）。`fw/angio-design.md` §14 / A10 ──────

/** XA/XRF GSPS 作成要求。座標は画像ピクセル座標（0 origin）、フレーム番号は 1 origin。 */
export interface AngioPresentationRequest {
  studyInstanceUid: string;
  seriesInstanceUid: string;
  sopInstanceUid: string;
  frameNumbers?: number[] | null;
  label?: string | null;
  description?: string | null;
  creator?: string | null;
  voi?: { windowCenter: number; windowWidth: number } | null;
  invert?: boolean | null;
  rotation?: number | null;
  flipHorizontal?: boolean | null;
  mask?: {
    maskFrameNumbers: number[];
    subPixelShiftRow?: number | null;
    subPixelShiftCol?: number | null;
    operation?: string | null;
  } | null;
  calibration?: {
    mmPerPxRow?: number | null;
    mmPerPxCol?: number | null;
    type?: string | null;
    description?: string | null;
  } | null;
  polylines?: { layer: string; points: number[]; filled?: boolean; rgb?: number[] | null }[];
  texts?: { layer: string; text: string; anchorX: number; anchorY: number }[];
}

export interface QcaSrRequest {
  studyInstanceUid: string;
  seriesInstanceUid: string;
  sopInstanceUid: string;
  frameNumber?: number | null;
  unit: string;
  calibration?: string | null;
  vesselLabel?: string | null;
  /**
   * 手修正の内容（"中間点 2 / エッジ 5 点 / 参照径=健常部指定"）。全自動なら null。
   * 手で直した値を自動値と同じ顔で保存しないための項目（`fw/angio-design.md` §8.6）。
   */
  manualCorrection?: string | null;
  /**
   * 径を何で測ったか（`"half-max"` / `"densitometric"`）。省略時は半値法として扱う。
   * 🚨 **数値だけ残して測り方を落とさない**（`fw/angio-design.md` §16.5）。
   * 半値法と密度計測では絶対値が 10% 以上違ううえ、密度計測のときは
   * **画面の輪郭（半値法）と数値が別方式**になる。
   */
  diameterMethod?: string | null;
  mld: number;
  rvd: number;
  percentDiameterStenosis: number;
  percentAreaStenosis: number;
  lesionLength: number;
  /**
   * 区間の中の病変の一覧（任意）。あれば SR の末尾に病変の一覧の枠が足される（既存の枠は変わらない）。
   * 主病変はちょうど 1 つで、その値は上の `mld` などと小数 3 桁で一致しなければならない（違えば 400）。
   */
  lesions?: QcaLesion[] | null;
  /** 病変の検出の条件（任意）。一覧の枠に文字で残る。 */
  lesionDetection?: QcaLesionDetection | null;
}

/** 印の位置。`position` は中心線に沿った弧長（`unit` と同じ）、`column`・`row` は 0 起点の画素 index。 */
export interface QcaLesionMark {
  position: number;
  column: number;
  row: number;
}

/** 病変 1 つ分（`QcaSrRequest.lesions` の要素）。数値の意味と単位は `QcaSrRequest` と同じ。 */
export interface QcaLesion {
  /** 近位から 1 始まりの連番。 */
  number: number;
  primary: boolean;
  /** "significant"（有意）または "reference"（参考）。 */
  significance: string;
  /** "Automatic" / "User-specified" / "User-modified automatic" など。 */
  origin: string;
  touchesEnd: boolean;
  /** "mm" または "px"。省略時は `QcaSrRequest.unit` とみなす。違う単位は 400。 */
  unit?: string | null;
  mld: number;
  rvd: number;
  pds: number;
  pas: number;
  lesionLength: number;
  proximal: QcaLesionMark;
  distal: QcaLesionMark;
  minimum: QcaLesionMark;
  /** 最狭窄点の決め方（例: "User-specified (segment minimum 2.800 mm at 28.0 mm)"）。 */
  minimumSource?: string | null;
  manualCorrection?: string | null;
}

export interface QcaLesionDetection {
  alpha?: number | null;
  threshold?: number | null;
  n?: number | null;
  dist?: number | null;
  /** 利用者が外した病変の数。 */
  removedByUser?: number | null;
}

export interface AngioCreated {
  seriesInstanceUid: string;
  sopInstanceUid: string;
}

/**
 * GSPS から読み取った表示状態（`fw/angio-design.md` §14.1 の読み込み側）。
 *
 * 🚨 **`warnings` は必ず UI に出す。** 他社の GSPS にはこちらが解釈しない項目
 * （LUT で書かれた VOI・Display Shutter・DISPLAY 単位の図形）が普通に入っており、
 * 黙って落とすと「適用したのに元と違う」になる。
 */
export interface XaPresentationState {
  sopInstanceUid: string;
  sopClassUid: string;
  label: string;
  description: string;
  creator: string;
  referencedImages: { seriesInstanceUid: string; sopInstanceUid: string; frameNumbers: number[] }[];
  /**
   * 窓と VOI LUT の表の片方か両方。窓が無ければ windowCenter・windowWidth は null。
   * `lut.data` は LUT Data（little endian）の base64。`lut.signed` は implicit VR では null。
   */
  voi: {
    windowCenter: number | null;
    windowWidth: number | null;
    function: string | null;
    lut: { descriptor: number[]; signed: boolean | null; data: string } | null;
  } | null;
  invert: boolean;
  rotation: number;
  flipHorizontal: boolean;
  /** ⚠️ `subPixelShiftRow` が縦（内部の dy）、`subPixelShiftCol` が横（dx）。DICOM は [row, column]。 */
  mask: {
    maskFrameNumbers: number[];
    subPixelShiftRow: number;
    subPixelShiftCol: number;
    operation: string;
    applicableFrom: number | null;
    applicableTo: number | null;
  } | null;
  calibration: { mmPerPxRow: number; mmPerPxCol: number } | null;
  /** 画像ピクセル座標（0 origin）。PIXEL 単位で書かれたものだけ入る。 */
  polylines: { layer: string; graphicType: string; points: number[]; filled: boolean }[];
  texts: { layer: string; text: string; anchorX: number; anchorY: number }[];
  warnings: string[];
}

/**
 * フロントで焼いた PNG 列（ZIP）を MP4 にしてもらう（`fw/angio-design.md` §14.3）。
 *
 * 🚨 **画像はフロントから送る。** 出したいのは「今見えている絵」——DSA の差分・ピクセルシフト・
 * W/L・白黒反転を当てた後の画像で、これらはフロントにしか無い。元の DICOM から作り直すと
 * **画面と違う動画**が出る。
 *
 * @throws HttpError 422 なら ffmpeg が無い（環境の問題）。呼び出し側はその旨を案内する。
 */
export const encodeFramesMp4 = async (zip: Uint8Array, fps: number): Promise<Uint8Array> => {
  const res = await fetch(`${apiBase()}/api/angio/mp4?fps=${encodeURIComponent(String(fps))}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: zip as unknown as BodyInit,
  });
  if (!res.ok) {
    throw new HttpError(await res.text().catch(() => ""), res.status);
  }
  return new Uint8Array(await res.arrayBuffer());
};

/**
 * 見ている 1 枚の DICOM を、表示のタグだけ書き換えて取り出す（standalone のみ。画素・UID・患者は元のまま）。
 * `display` が null なら元のファイルをそのまま返す。失敗は HttpError（本文の error 符号: bad-display・not-found・unsupported）。
 */
export const fetchViewDicom = async (req: {
  studyUid: string;
  seriesUid: string;
  sopUid: string;
  display: { windowCenter: number; windowWidth: number; invert: boolean } | null;
}): Promise<Uint8Array> => {
  const res = await fetch(`${apiBase()}/api/export/view-dicom`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  if (!res.ok) throw new HttpError(await extractErrorMessage(res), res.status);
  return new Uint8Array(await res.arrayBuffer());
};

/** 保管庫の GSPS を読む（他社が書いた表示状態の適用。§14.1）。 */
export const fetchXaPresentationState = (sopUid: string) =>
  httpGet<XaPresentationState>(`/api/angio/presentation-state/${encodeURIComponent(sopUid)}`);

/** 表示状態（DSA 設定・VOI・計測描画・空間校正）を XA/XRF GSPS として保存する。 */
export const createXaPresentationState = (req: AngioPresentationRequest) =>
  httpSend<AngioCreated>("/api/angio/presentation-state", "POST", req);

/** QCA 計測値を Comprehensive SR として保存する。 */
export const createQcaSr = (req: QcaSrRequest) => httpSend<AngioCreated>("/api/angio/qca-sr", "POST", req);

export interface QlvSrRequest {
  studyInstanceUid: string;
  seriesInstanceUid: string;
  sopInstanceUid: string;
  /** **1 origin**。 */
  edFrameNumber: number;
  esFrameNumber: number;
  /** 校正済みなら "mL"、未校正なら null。 */
  unit: string | null;
  calibration?: string | null;
  /** "manual" / "automatic (area curve)"。ED/ES の決め方は結果の意味を変える（§9.2.2）。 */
  frameSelection: string;
  ejectionFraction: number;
  edvMl: number | null;
  esvMl: number | null;
  kennedyEdvMl: number | null;
  kennedyEsvMl: number | null;
  kennedyEjectionFraction: number | null;
  method: string;
}

/** QLV 計測値を Comprehensive SR として保存する。 */
export const createQlvSr = (req: QlvSrRequest) => httpSend<AngioCreated>("/api/angio/qlv-sr", "POST", req);

/**
 * 3D QCA の結果を保存する要求（`fw/angio-design.md` §10 / A6a）。
 *
 * 🚨 **2 方向の両方を渡す**。3D の値はどの 2 方向から作ったかで変わるので、片方だけでは再現できない。
 * 🚨 **未校正なら `minAreaMm2` / `minEquivalentDiameterMm` / `calibration` を null にする**。
 * 長さは幾何（SID/SOD と検出器ピッチ）だけで決まるので校正に依らないが、断面は径から作るため出せない。
 */
export interface Qca3dSrRequest {
  studyInstanceUid: string;
  seriesInstanceUid: string;
  viewASopInstanceUid: string;
  /** **1 origin**。 */
  viewAFrameNumber: number;
  viewBSopInstanceUid: string;
  viewBFrameNumber: number;
  separationDeg: number;
  /** 3 未満なら角度補正が掛かっていない（§10.2.2）。 */
  anchorCount: number;
  anchorReprojectionPx: number;
  angleCorrected: boolean;
  lengthMm: number;
  minAreaMm2: number | null;
  minEquivalentDiameterMm: number | null;
  /** 見えている長さの割合（短縮の指標。§10.2.5）。 */
  visibleFractionA: number | null;
  visibleFractionB: number | null;
  calibration: string | null;
  /**
   * 2 方向の径を何で測ったか（`"half-max"` / `"densitometric"`／2 方向で違うなら `"mixed"`）。
   * 省略時は半値法として扱う（**安全側**）。SR の系統誤差の注記がこれで変わる（§16.5）。
   */
  diameterMethod?: string | null;
  /** 狭窄率は比なので測り方に依らずほぼ打ち消される。MLD/RVD の絶対値は測り方に依る。 */
  percentDiameterStenosis: number | null;
  percentAreaStenosis: number | null;
  mldMm: number | null;
  rvdMm: number | null;
  lesionLengthMm: number | null;
}

/**
 * プラグインが書くアンギオ解析 SR（host API の H37）。
 *
 * <p>中身と書き手は本体の 4 経路と**同一**で、違うのは**出所の記録が必須**な点だけ
 * （`SeriesDescription` に `[Plugin] `／`ContributingEquipmentSequence` に id・版）。
 * `studyInstanceUid` は本体が呼び出し側で埋める（プラグインに指定させない）。
 */
export interface AngioPluginSrRequest {
  kind: "qca" | "qlv" | "qca3d";
  producer: { id: string; name: string; version: string };
  qca?: QcaSrRequest | null;
  qlv?: QlvSrRequest | null;
  qca3d?: Qca3dSrRequest | null;
}

/**
 * プラグインが書く XA GSPS（host API の H38）。
 * 中身と書き手は本体の経路と同一で、違うのは**出所の記録が必須**な点だけ。
 */
export interface AngioPluginPresentationRequest {
  producer: { id: string; name: string; version: string };
  presentation: AngioPresentationRequest;
}

export const createPluginXaPresentationState = (req: AngioPluginPresentationRequest) =>
  httpSend<AngioCreated>("/api/angio/plugin-presentation-state", "POST", req);

export const createPluginAngioSr = (req: AngioPluginSrRequest) =>
  httpSend<AngioCreated>("/api/angio/plugin-sr", "POST", req);

/** 3D QCA の結果を Comprehensive SR として保存する。 */
export const createQca3dSr = (req: Qca3dSrRequest) =>
  httpSend<AngioCreated>("/api/angio/qca3d-sr", "POST", req);

// ── 被ばく線量レポート（RDSR）。`fw/angio-design.md` §14.2 / A9 ────────────────

/** SR の 1 項目（NUM / TEXT / CODE / UIDREF / DATETIME）。 */
export interface DoseItem {
  /** ConceptNameCodeSequence の CodeValue。無ければ null。 */
  code: string | null;
  /** 同 CodeMeaning。突き合わせはこちらで行う（装置ごとのコード表差に強い）。 */
  meaning: string | null;
  valueType: string;
  numericValue: number | null;
  unit: string | null;
  textValue: string | null;
}

/** 1 回の照射イベント。 */
export interface IrradiationEvent {
  index: number;
  eventType: string | null;
  eventUid: string | null;
  items: DoseItem[];
}

export interface DoseReport {
  sopInstanceUid: string;
  studyInstanceUid: string;
  seriesInstanceUid: string;
  contentDateTime: string | null;
  manufacturer: string | null;
  accumulated: DoseItem[];
  events: IrradiationEvent[];
}

export interface StudyDoseDto {
  studyInstanceUid: string;
  reports: DoseReport[];
  summary: {
    doseAreaProductTotal: number | null;
    doseRpTotal: number | null;
    fluoroTimeTotal: number | null;
    irradiationEventCount: number;
  };
}

/** 検査に含まれる RDSR を解析して返す。RDSR が無ければ reports は空配列（404 にはならない）。 */
export const fetchStudyDose = (studyUid: string) =>
  httpGet<StudyDoseDto>(`/api/studies/${encodeURIComponent(studyUid)}/dose`);

export interface ImportResult {
  imported: number;
  skipped: number;
  failed: number;
  /**
   * 取り込んだうち **StudyDate が空のスタディ数**。検索の既定条件は「今日」で、
   * 日付範囲を指定すると検査日の無いスタディは SQL の NULL 比較で必ず除外される
   * （＝取り込めているのに一覧に出ない）。0 より大きいときは UI で注意を出す。
   */
  studiesWithoutDate: number;
  errors: string[];
  /** 取り込んだ画像のスタディ（重複なし）。一覧を「いま取り込んだ検査」に絞って出すのに使う。 */
  studyInstanceUids?: string[];
}

export const importPaths = (paths: string[]) =>
  httpSend<ImportResult>("/api/import/paths", "POST", { paths });

/** 進捗と中止つきの取り込みジョブ（POST /api/import/paths/jobs）。 */
export interface ImportJobStatus {
  jobId: string;
  state: "QUEUED" | "SCANNING" | "IMPORTING" | "DONE" | "FAILED" | "CANCELLED";
  /** 総数。数え終わるまでは -1。 */
  total: number;
  processed: number;
  imported: number;
  skipped: number;
  failed: number;
  result: ImportResult | null;
  error: string | null;
}

export const submitImportJob = (paths: string[]) =>
  httpSend<ImportJobStatus>("/api/import/paths/jobs", "POST", { paths });
export const getImportJob = (jobId: string) =>
  httpGet<ImportJobStatus>(`/api/import/paths/jobs/${encodeURIComponent(jobId)}`);
export const cancelImportJob = (jobId: string) =>
  httpSend<ImportJobStatus>(`/api/import/paths/jobs/${encodeURIComponent(jobId)}/cancel`, "POST");

// ── NonDicomImport（PDF/画像/動画を DICOM 化して取込） ───────────

export interface NonDicomRequest {
  paths: string[];
  patientId: string;
  patientName?: string;
  patientBirthDate?: string;
  patientSex?: string;
  /** 既存スタディに追加する場合に指定。空なら新規スタディを採番。 */
  studyInstanceUid?: string;
  studyDescription?: string;
  accessionNumber?: string;
  seriesDescription?: string;
}

export interface NonDicomFileOutcome {
  filename: string;
  /** imported | skipped | failed */
  status: string;
  sopClass: string;
  message: string;
}

export interface NonDicomResult {
  imported: number;
  skipped: number;
  failed: number;
  studyInstanceUid: string;
  files: NonDicomFileOutcome[];
}

/** 非 DICOM ファイルを DICOM 化して取り込む（standalone のローカル FS 前提）。 */
export const importNonDicom = (req: NonDicomRequest) =>
  httpSend<NonDicomResult>("/api/import/nondicom", "POST", req);

// ── NIfTI インポート（standalone のローカル FS 前提） ──────────────

/** NIfTI ヘッダの下読み結果。取り込み前に次元と幾何の出所を見せるために使う。 */
export interface NiftiProbe {
  columns: number;
  rows: number;
  slices: number;
  /** 時相数（4D なら 2 以上）。 */
  phases: number;
  channels: number;
  spacingX: number;
  spacingY: number;
  spacingZ: number;
  datatype: number;
  /** 画素の変換方法（例 "int16 → 16bit signed"）。 */
  pixelConversion: string | null;
  /** 幾何の出所（"sform" / "qform" / "pixdim"）。 */
  geometrySource: string | null;
  /**
   * 患者座標が無く幾何を合成したか。**true のときは向きが本物ではない**ので、
   * UI で必ず警告すること。
   */
  geometrySynthesized: boolean;
  description: string | null;
  supported: boolean;
  error: string | null;
  /** "NIfTI" / "NIfTI pair" / "ANALYZE"（fw/nifti-import.md §9）。 */
  format?: string | null;
  /** bitpix が datatype と食い違っていたときの説明。 */
  bitpixNote?: string | null;
}

export interface NiftiImportRequest {
  path: string;
  /** サイドカー JSON（dcm2niix / BIDS）。任意。 */
  metadataPath?: string;
  modality?: string;
  patientId?: string;
  patientName?: string;
  patientBirthDate?: string;
  patientSex?: string;
  studyDate?: string;
  studyDescription?: string;
  seriesDescription?: string;
  seriesNumber?: number;
  studyInstanceUid?: string;
  /** 値の単位（UCUM のコード。"1" は単位なし）。fw/nifti-import.md §3.1 */
  valueUnit?: string;
}

export interface NiftiImportResult {
  imported: number;
  failed: number;
  slices: number;
  phases: number;
  channels: number;
  rows: number;
  columns: number;
  geometrySource: string | null;
  geometrySynthesized: boolean;
  studyInstanceUid: string | null;
  seriesInstanceUid: string | null;
  /** サイドカー JSON から写せた属性の数。 */
  metadataApplied: number;
  pixelConversion: string | null;
  /** アフィンのスケールが pixdim と食い違い、pixdim の実寸を採ったときの説明。 */
  spacingNote: string | null;
  error: string | null;
}

/** NIfTI のヘッダだけ読む（取り込みはしない）。 */
export const probeNifti = (path: string) =>
  httpSend<NiftiProbe>("/api/nifti/probe", "POST", { path });

/** NIfTI を DICOM 化して保管庫へ取り込む。 */
export const importNifti = (req: NiftiImportRequest) =>
  httpSend<NiftiImportResult>("/api/nifti/import", "POST", req);

/** Raw データ（ヘッダの無い画素配列）の読み方。fw/nifti-import.md §8 */
export interface RawSpec {
  width: number;
  height: number;
  slices: number;
  phases: number;
  type: string;
  byteOrder: "little" | "big";
  offset: number;
  /** [x, y, z] mm */
  spacing: [number, number, number];
  orientation: "axial" | "coronal" | "sagittal";
  /** 先頭画素の中心（LPS mm）。省略で原点。 */
  origin?: [number, number, number] | null;
}

export interface RawImportRequest extends Omit<NiftiImportRequest, "metadataPath"> {
  spec: RawSpec;
}

export interface RawImportResponse {
  result: NiftiImportResult | null;
  requiredBytes: number;
  fileBytes: number;
  /** 読まずに残るバイト数（申告の誤りの手がかり）。 */
  trailingBytes: number;
  error: string | null;
}

/** URL 取り込みのジョブの状態（fw/dicom-data-layer.md §4.4）。 */
export interface UrlImportStatus {
  jobId: string;
  state: "QUEUED" | "DOWNLOADING" | "IMPORTING" | "DONE" | "FAILED" | "CANCELLED";
  receivedBytes: number;
  /** Content-Length。分からなければ −1。 */
  totalBytes: number;
  /** "dicom"（取り込み済み）/ "file"（path を非 DICOM 取り込みで続ける）。終わるまで null。 */
  kind: "dicom" | "file" | null;
  path: string | null;
  filename: string | null;
  importResult: ImportResult | null;
  error: string | null;
}

/** URL から取り込む（standalone のみ）。http/https だけ。 */
export const submitUrlImport = (url: string) => httpSend<UrlImportStatus>("/api/import/url", "POST", { url });
export const getUrlImport = (jobId: string) => httpGet<UrlImportStatus>(`/api/import/url/${encodeURIComponent(jobId)}`);
export const cancelUrlImport = (jobId: string) =>
  httpSend<UrlImportStatus>(`/api/import/url/${encodeURIComponent(jobId)}/cancel`, "POST");
/** 非 DICOM として返した一時ファイルを消す。 */
export const deleteUrlImportFile = (jobId: string) =>
  httpSend<void>(`/api/import/url/${encodeURIComponent(jobId)}/file`, "DELETE");

/** Raw のファイルの大きさを読む（画面で必要なバイト数と比べる）。 */
export const probeRaw = (path: string) =>
  httpSend<{ fileBytes: number; error: string | null }>("/api/raw/probe", "POST", { path });

/** Raw の中央のスライス（時相 1）の PNG と、濃淡の範囲（そのスライスの有限値の最小・最大）。 */
export const previewRaw = async (
  path: string,
  spec: RawSpec,
): Promise<{ blob: Blob; min: number; max: number; slice: number }> => {
  const res = await fetch(`${apiBase()}/api/raw/preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, spec }),
  });
  if (!res.ok) throw new Error(await extractErrorMessage(res));
  return {
    blob: await res.blob(),
    min: Number(res.headers.get("X-Raw-Min")),
    max: Number(res.headers.get("X-Raw-Max")),
    slice: Number(res.headers.get("X-Raw-Slice")),
  };
};

/** Raw を DICOM 化して保管庫へ取り込む。画素がファイルに足りなければ 400。 */
export const importRaw = (req: RawImportRequest) => httpSend<RawImportResponse>("/api/raw/import", "POST", req);

// ── LUT ────────────────────────────────────────────────────────

export interface LutData {
  name: string;
  /** 赤チャンネル 0-255（256 要素）。 */
  r: number[];
  /** 緑チャンネル 0-255（256 要素）。 */
  g: number[];
  /** 青チャンネル 0-255（256 要素）。 */
  b: number[];
}

/** classpath の luts/ にある LUT 名の一覧を取得する。 */
export const fetchLutNames = () => httpGet<string[]>("/api/luts");

/** 指定名の LUT RGB データを取得する。 */
export const fetchLutData = (name: string) =>
  httpGet<LutData>(`/api/luts/${encodeURIComponent(name)}`);

// ── TagExtractor（タグ一括抽出: シーケンス/Private 対応・検索リスト全体・テーブル/CSV） ──

/** 標準 DICOM タグ辞書の 1 エントリ。 */
export interface TagDictEntry {
  /** 8 桁 hex（例 "00100010"）。 */
  tag: string;
  keyword: string;
  vr: string;
}

/** 標準 DICOM タグ辞書一覧を取得する（辞書検索・SQ 判定用、起動後キャッシュ）。 */
export const fetchTagDictionary = () => httpGet<TagDictEntry[]>("/api/dicom/tags");

/** タグパスの 1 セグメント。tag=8桁hex、creator=Private creator（任意）。 */
export interface TagPathSegment {
  tag: string;
  creator?: string;
}

/** 抽出する 1 つのタグパス（セグメント列＋表示ラベル）。単一タグは segments 長 1。 */
export interface TagPath {
  segments: TagPathSegment[];
  label: string;
}

export interface ExtractRequest {
  /** 対象＝検索リスト全体のスタディ UID 群。 */
  studyUids: string[];
  paths: TagPath[];
}

/** 画面テーブル用の抽出結果（列＋行＋エラーログ）。 */
export interface ExtractTableResult {
  columns: string[];
  rows: string[][];
  errors: string[];
}

/** 検索リスト全体をシリーズ単位で抽出し、テーブル（列/行/エラー）を返す。 */
export const extractTable = (req: ExtractRequest) =>
  httpSend<ExtractTableResult>("/api/extract/table", "POST", req);

/** 同一条件で CSV を取得（Blob＋ファイル名）。http ラッパは JSON 前提のため直接 fetch。 */
export const extractCsv = async (req: ExtractRequest): Promise<{ blob: Blob; filename: string }> => {
  const res = await fetch(`${apiBase()}/api/extract/csv`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const blob = await res.blob();
  const cd = res.headers.get("content-disposition") ?? "";
  const m = /filename="?([^"]+)"?/.exec(cd);
  const filename = m ? m[1] : "tags.csv";
  return { blob, filename };
};

// ── 一覧に足したタグ列（スタディ一覧・シリーズ一覧。読むだけ） ──

/** セルの状態。OK=タグがある（値は空でもよい）、ABSENT=タグが無い、NOT_LOCAL=Drive にだけある、UNREADABLE=読めない、NOT_RETURNED=PACS が返さない。 */
export type ColumnCellState = "OK" | "ABSENT" | "NOT_LOCAL" | "UNREADABLE" | "NOT_RETURNED";

export interface ColumnCell {
  /** 重複を除いた空でない値（スタディの行ではシリーズごとの値）。 */
  values: string[];
  state: ColumnCellState;
  /** 一部のシリーズだけ読めなかった。 */
  incomplete: boolean;
}

/** 行の UID（スタディ一覧ではスタディ、シリーズ一覧ではシリーズ）→ 列 id → セル。 */
export type ColumnCells = Record<string, Record<string, ColumnCell>>;

export interface ColumnRequest {
  id: string;
  segments: TagPathSegment[];
}

/** 表示中のスタディのぶんのセル（POST /api/studies/columns）。 */
export const fetchStudyColumns = (studyUids: string[], columns: ColumnRequest[]) =>
  httpSend<ColumnCells>("/api/studies/columns", "POST", { studyUids, columns });

/** 1 スタディのシリーズごとのセル（POST /api/studies/{uid}/series/columns）。 */
export const fetchSeriesColumns = (studyUid: string, columns: ColumnRequest[]) =>
  httpSend<ColumnCells>(`/api/studies/${encodeURIComponent(studyUid)}/series/columns`, "POST", { columns });

// ── Export（DICOM 交換メディア ZIP） ──────────────────────────

/** 1 スタディと、その中で Export 対象に選択されたシリーズ。 */
export interface ExportSelection {
  studyUid: string;
  seriesUids: string[];
  /** 省略は選んだシリーズ全体。あれば、その中のこの SOP のインスタンスだけを書き出す（キー画像のみ）。 */
  sopUids?: string[];
}

/** スタディのキー画像・KO（SOP とシリーズ）。確定済みと、既定では下書きの和集合。 */
export interface KeyImageSet {
  images: { sop: string; series: string }[];
  kos: { sop: string; series: string }[];
  /** images のうち、特定フレームを指すもの（インスタンス全体を出す）。 */
  frameRefSops: string[];
}

export const fetchReportKeyImages = (studyUid: string) =>
  httpGet<KeyImageSet>(`/api/reports/key-images?studyUid=${encodeURIComponent(studyUid)}`);

/** 匿名化して書き出すときの新しい患者名と ID。指定しなければ実名のまま。 */
export interface ExportAnonymize {
  patientName: string;
  patientId: string;
}

/** 匿名化して書き出すと何件入り、何件除くか（除く分はシリーズごと）。 */
export interface ExportAnonymizePlan {
  total: number;
  included: number;
  patients: number;
  excluded: {
    seriesUid: string;
    seriesNumber: number | null;
    modality: string | null;
    description: string | null;
    burn: number;
    document: number;
    other: number;
  }[];
}

export const fetchExportAnonymizePlan = (selections: ExportSelection[]) =>
  httpSend<ExportAnonymizePlan>("/api/export/anonymize-plan", "POST", { selections });

/** デスクトップのフォルダ出力ジョブ（POST /api/export/jobs）。Viewer 同梱時だけ DICOMDIR・README も付く。 */
export interface ExportJobRequest {
  selections: ExportSelection[];
  includePortableViewer: boolean;
  zip: boolean;
  destination: string;
  anonymize?: ExportAnonymize;
}

export interface ExportJobStatus {
  /** ファイルが無い・読めないので書き出さなかった件数（processed に含む）。 */
  skipped?: number;
  jobId: string;
  state: "QUEUED" | "RUNNING" | "DONE" | "FAILED" | "CANCELLED";
  /** 総数。数え終わるまでは -1。 */
  total: number;
  processed: number;
  /** 完了したときの出力（フォルダまたは ZIP の絶対パス）。 */
  outputPath: string | null;
  error: string | null;
}

export const submitExportJob = (req: ExportJobRequest) =>
  httpSend<ExportJobStatus>("/api/export/jobs", "POST", req);
export const getExportJob = (jobId: string) =>
  httpGet<ExportJobStatus>(`/api/export/jobs/${encodeURIComponent(jobId)}`);
export const cancelExportJob = (jobId: string) =>
  httpSend<ExportJobStatus>(`/api/export/jobs/${encodeURIComponent(jobId)}/cancel`, "POST");

export interface ExportRequest {
  selections: ExportSelection[];
  /** DICOMDIR を同梱する（portable viewer ON 時は backend 側で強制 ON）。 */
  includeDicomDir: boolean;
  /** portable 2D viewer を同梱する（DICOMDIR を必須化）。 */
  includePortableViewer: boolean;
  /** README.txt を同梱する。 */
  includeReadme: boolean;
  anonymize?: ExportAnonymize;
}

/**
 * 選択シリーズを PS3.10 階層（＋任意で DICOMDIR/README）の ZIP として取得する。
 * TagExtractor と同じく blob 受信＋ファイル名抽出（http ラッパは JSON 前提のため不使用）。
 */
export const exportZip = async (
  req: ExportRequest,
): Promise<{ blob: Blob; filename: string }> => {
  const res = await fetch(`${apiBase()}/api/export/zip`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const blob = await res.blob();
  const cd = res.headers.get("content-disposition") ?? "";
  const m = /filename="?([^"]+)"?/.exec(cd);
  const filename = m ? m[1] : "graphy-export.zip";
  return { blob, filename };
};

// ── ImageJ ROI 入出力 ────────────────────────────────

/** ImageJ ROI 交換 DTO（backend {@code ImageJRoiDto} と一致。画像ピクセル座標）。 */
export interface ImageJRoiDto {
  name?: string;
  type: string; // polygon | freehand | polyline | oval | rect | point | angle
  position: number; // スライス位置（1-based, 0=未指定）
  xs?: number[];
  ys?: number[];
  bx?: number;
  by?: number;
  bw?: number;
  bh?: number;
  strokeColor?: number; // 0xAARRGGBB
}

/** ROI 群 → RoiSet.zip（blob＋ファイル名）。 */
export const exportImageJRoiSet = async (
  rois: ImageJRoiDto[],
): Promise<{ blob: Blob; filename: string }> => {
  const res = await fetch(`${apiBase()}/api/imagej/roiset`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(rois),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  const cd = res.headers.get("content-disposition") ?? "";
  const m = /filename="?([^"]+)"?/.exec(cd);
  return { blob, filename: m ? m[1] : "RoiSet.zip" };
};

// --- DICOM SEG 書き出し（マスク→Segmentation, fw/dicom-seg-rtstruct-design.md S1）---
export interface SegExportFrame {
  sopInstanceUid: string;
  imagePositionPatient: [number, number, number];
  mask: string; // rows*cols の 0/1 バイト列を Base64
  /** 参照元が複数フレームの画像のときのフレーム番号（1 始まり）。 */
  frameNumber?: number;
  /** 時相の番号（1 始まり。Temporal Position Index）。時相のないシリーズでは省略。 */
  temporalPositionIndex?: number;
  /** 参照元スライスの向き・画素間隔・厚みがリクエストの値と違うときだけ付ける。 */
  geometry?: { imageOrientationPatient: number[]; pixelSpacing: [number, number]; sliceThickness: number };
}
export interface SegExportSegment {
  number: number;
  label: string;
  color: [number, number, number] | null;
  description?: string | null;
  frames: SegExportFrame[];
  /** 病変の追跡 ID（計測 SR の `trackingId` と同じ値）。省略可能。追跡 UID は本体が採番する。 */
  trackingId?: string | null;
  /** この区域を計算したアルゴリズム（本体の AI の機能で作ったマスク）。 */
  algorithm?: import("./plugins/pluginTypes").PluginAlgorithm | null;
}
export interface SegExportRequest {
  studyInstanceUid: string;
  seriesInstanceUid: string;
  rows: number;
  columns: number;
  imageOrientationPatient: number[];
  pixelSpacing: [number, number]; // [row, col]
  /** 公称のスライス厚 [mm]。 */
  sliceThickness: number;
  /** 隣接スライスの中心間距離 [mm]（間隔が一様なときだけ）。0 または省略なら SpacingBetweenSlices を書かない。 */
  spacingBetweenSlices?: number;
  frameOfReferenceUID?: string | null;
  seriesDescription?: string | null;
  segments: SegExportSegment[];
  /** 省略か BINARY は今の形式。LABELMAP は Label Map Segmentation（重なる塗りは 400・code=OVERLAP）。 */
  format?: "BINARY" | "LABELMAP";
  /** 画素をフレームごとに Deflate で縮める（値は変わらない）。 */
  deflate?: boolean;
  /** プラグイン由来のときの出所（本体が接頭辞と ContributingEquipment を書く）。 */
  producer?: { id: string; name: string; version: string; algorithm?: import("./plugins/pluginTypes").PluginAlgorithm } | null;
  /**
   * ラベルの volume をスライスごとの平面で渡す形（H64。`segments` は空にする）。
   * 平面は前景のあるスライスだけ・rows*cols*bytesPerVoxel を Base64（uint16 はリトルエンディアン）。
   */
  labelPlanes?: {
    bytesPerVoxel: 1 | 2;
    labels: { value: number; label: string; color?: [number, number, number] | null; description?: string | null; trackingId?: string | null }[];
    planes: { sopInstanceUid: string; imagePositionPatient: [number, number, number]; data: string; frameNumber?: number }[];
  } | null;
}
export interface SegExportResult {
  seriesInstanceUid: string;
  sopInstanceUid: string;
}
/** マスク群を DICOM SEG として保存し、新シリーズ UID を返す。 */
export const exportDicomSeg = (req: SegExportRequest) =>
  httpSend<SegExportResult>("/api/dicom/seg", "POST", req);

// --- RTDOSE 書き出し（線量分布→RT Dose Storage, host API の H23）---

/**
 * RTDOSE 書き出し要求。
 *
 * <p>幾何は呼び出し側が明示する（線量格子は元シリーズのスライスと 1:1 とは限らない）。
 * ただし **FrameOfReferenceUID は backend が元シリーズから引き継ぐ**——ここを渡せるようにすると
 * 「別の座標系の線量を、同じ座標系だ」と偽れてしまう。
 */
export interface RtDoseExportRequest {
  studyInstanceUid: string;
  seriesInstanceUid: string;
  seriesDescription?: string | null;
  seriesNumber?: number | null;
  rows: number;
  columns: number;
  imageOrientationPatient: number[];
  imagePositionPatient: number[];
  /** [行間隔, 列間隔] mm。 */
  pixelSpacing: [number, number];
  /** フレームごとのオフセット [mm]。**先頭は 0**。 */
  gridFrameOffsetVector: number[];
  doseUnits: "GY" | "RELATIVE";
  doseType: "PHYSICAL" | "EFFECTIVE" | "ERROR";
  doseSummationType: string;
  doseComment?: string | null;
  /** 格納値 → Gy の係数。 */
  doseGridScaling: number;
  tissueHeterogeneityCorrection?: string | null;
  /** uint16 リトルエンディアンを Base64 にしたもの。 */
  pixels: string;
  referencedSopInstanceUids?: string[] | null;
  referencedRtPlan?: { sopClassUid?: string | null; sopInstanceUid: string } | null;
  producer?: { id: string; name: string; version: string } | null;
}

export interface RtDoseExportResult {
  seriesInstanceUid: string;
  sopInstanceUid: string;
  /** 出力はしたが DICOM の要求を満たしていない点（**呼び出し側がユーザーに見せる**）。 */
  warnings: string[];
}

/** 線量分布を DICOM RT Dose として保存し、新シリーズ UID と警告を返す。 */
export const exportRtDose = (req: RtDoseExportRequest) =>
  httpSend<RtDoseExportResult>("/api/dicom/rtdose", "POST", req);

// --- RTSTRUCT 書き出し（2D ベクタ ROI→RT Structure Set, S2）---
export interface RtStructContour {
  sopInstanceUid: string;
  points: number[]; // [x,y,z,x,y,z,...] 患者座標 mm（閉輪郭）
  /** 省略は CLOSED_PLANAR。 */
  geometricType?: "CLOSED_PLANAR" | "OPEN_PLANAR" | "POINT";
  /** 参照スライスのシリーズ。省略は要求のシリーズ。 */
  seriesInstanceUid?: string;
  /** 参照先が複数フレームの画像のときのフレーム番号（1 始まり）。1 フレームの画像は省略。 */
  referencedFrameNumber?: number;
}
export interface RtStructRoi {
  number: number;
  name: string;
  color: [number, number, number] | null;
  type?: string | null;
  contours: RtStructContour[];
}
export interface RtStructExportRequest {
  studyInstanceUid: string;
  seriesInstanceUid: string;
  frameOfReferenceUID: string;
  structureSetLabel?: string | null;
  rois: RtStructRoi[];
}
/** 2D ベクタ ROI 群を DICOM RTSTRUCT として保存し、新シリーズ UID を返す。 */
export const exportDicomRtStruct = (req: RtStructExportRequest) =>
  httpSend<SegExportResult>("/api/dicom/rtstruct", "POST", req);

// --- GSPS 書き出し（2D の ROI・注釈 → Grayscale Softcopy Presentation State）---
export interface GspsGraphic {
  sopInstanceUid: string;
  /** 多フレーム画像のフレーム番号（1 始まり）。単フレームは省略。 */
  frameNumber?: number | null;
  type: "POINT" | "POLYLINE";
  /** [x,y,x,y,...] 画素座標（DICOM PIXEL の規約。左上隅が (0,0)）。backend はそのまま書く。 */
  points: number[];
}
export interface GspsText {
  sopInstanceUid: string;
  frameNumber?: number | null;
  text: string;
  anchorX: number;
  anchorY: number;
}
export interface GspsExportRequest {
  studyInstanceUid: string;
  seriesInstanceUid: string;
  label?: string | null;
  graphics: GspsGraphic[];
  texts: GspsText[];
}
/** 2D の ROI・注釈を DICOM GSPS（PR シリーズ）として保存し、新シリーズ UID を返す。 */
export const exportDicomGsps = (req: GspsExportRequest) =>
  httpSend<SegExportResult>("/api/dicom/gsps", "POST", req);

// --- RTSTRUCT 読込（S3: 輪郭→ROI 復元）---
export interface RtStructImportContour {
  referencedSopInstanceUid: string | null;
  points: number[]; // [x,y,z,...] 患者座標 mm
  /** ContourGeometricType（未記載は backend が CLOSED_PLANAR にして返す）。 */
  geometricType: string;
  /** 参照先が複数フレームの画像のときの ReferencedFrameNumber（1 始まり）。記録が無ければ無い。 */
  referencedFrameNumbers?: number[] | null;
}
export interface RtStructImportRoi {
  name: string;
  color: number[] | null; // [r,g,b]
  type: string | null;
  contours: RtStructImportContour[];
}
/** 指定 RTSTRUCT シリーズを読み、ROI 輪郭群を返す。 */
export const readDicomRtStruct = (studyUid: string, seriesUid: string) =>
  httpGet<RtStructImportRoi[]>(
    `/api/dicom/rtstruct?study=${encodeURIComponent(studyUid)}&series=${encodeURIComponent(seriesUid)}`,
  );

// --- SEG 読込（マスク駆動パイプライン導線: fw/mask-driven-pipelines-gap-analysis.md 課題#2）---
export interface SegImportFrame {
  referencedSopInstanceUid: string | null;
  imagePositionPatient: [number, number, number] | null;
  mask: string; // rows*columns の 0/1 バイト列を Base64
  /** 参照元を共有の欄から取った（フレームごとの参照が無い）。 */
  sharedReference?: boolean;
  /** 参照元のフレーム番号（1 始まり）。記録が無ければ null。 */
  referencedFrameNumbers?: number[] | null;
  /** 面の向き（ImageOrientationPatient）と画素間隔 [行, 列]。記録が無ければ null。 */
  imageOrientationPatient?: number[] | null;
  pixelSpacing?: number[] | null;
  /** 時相の番号（1 始まり。Temporal Position Index）。記録が無ければ null。 */
  temporalPositionIndex?: number | null;
}
export interface SegImportSegment {
  number: number;
  label: string;
  color: [number, number, number] | null;
  description: string | null;
  frames: SegImportFrame[];
  /** 非空フレーム数（見出しだけを読んだときも入る。古い backend では無い）。 */
  frameCount?: number;
}
export interface SegImportResult {
  rows: number;
  columns: number;
  segments: SegImportSegment[];
  /** SEG の Frame of Reference UID（無ければ null）。 */
  frameOfReferenceUid?: string | null;
}
/** SEG シリーズの中の 1 件。`date` は YYYYMMDD、`time` は HHMMSS（無ければ null）。 */
export interface SegInstance {
  sopInstanceUid: string;
  name: string;
  date: string | null;
  time: string | null;
  segmentCount: number;
}
export const listDicomSegInstances = (studyUid: string, seriesUid: string) =>
  httpGet<SegInstance[]>(
    `/api/dicom/seg/instances?study=${encodeURIComponent(studyUid)}&series=${encodeURIComponent(seriesUid)}`,
  );

const instanceParam = (sop?: string) => (sop ? `&instance=${encodeURIComponent(sop)}` : "");

/**
 * 指定 SEG シリーズを読み、セグメント毎のマスク平面群を返す。
 * シリーズに SEG が 2 件以上あるときは `instance` が要る。
 * `segmentNumbers` で番号を絞れる（全身モデルの SEG は全部だと 1 GB 近く、1 回では読めない）。
 * 大きな SEG は {@link readDicomSegChunked} を使う。
 */
export const readDicomSeg = (studyUid: string, seriesUid: string, segmentNumbers?: readonly number[], instance?: string) =>
  httpGet<SegImportResult>(
    `/api/dicom/seg?study=${encodeURIComponent(studyUid)}&series=${encodeURIComponent(seriesUid)}` +
      (segmentNumbers?.length ? `&segments=${segmentNumbers.join(",")}` : "") + instanceParam(instance),
  );

/**
 * SEG を、1 要求が文字列の上限に収まる大きさに分けて読み、チャンクごとに `onChunk` へ渡す（全部を同時に持たない）。
 * 1 セグメントだけで上限を超えるときは {@link SegTooLargeError}。`onBegin` は見出しを読んだ直後に呼ぶ
 * （件数・大きさの確認や進捗の分母に使う。false を返すと中止して null を返す）。
 */
export async function readDicomSegChunked(
  studyUid: string,
  seriesUid: string,
  onChunk: (chunk: SegImportResult, index: number, count: number) => Promise<void> | void,
  onBegin?: (info: { segments: number; totalBytes: number; chunks: number }) => boolean,
  instance?: string,
): Promise<{ segments: number } | null> {
  const head = await readDicomSegSegments(studyUid, seriesUid, instance);
  const headers = head.segments.map((x) => ({ number: x.number, frameCount: x.frameCount ?? 1 }));
  if (!headers.length) return { segments: 0 };
  const plan = planSegChunks(headers, head.rows, head.columns);
  if (plan.oversize) throw new SegTooLargeError(plan.oversize.number, plan.oversize.bytes);
  if (onBegin && !onBegin({ segments: headers.length, totalBytes: plan.totalBytes, chunks: plan.chunks.length })) return null;
  for (const [i, nums] of plan.chunks.entries()) {
    await onChunk(await readDicomSeg(studyUid, seriesUid, nums, instance), i, plan.chunks.length);
  }
  return { segments: headers.length };
}

/** SEG シリーズの全件を 1 件ずつ読む。読めなかった件は `error` に残す（他の件は読み続ける）。 */
export async function readDicomSegEach(
  studyUid: string,
  seriesUid: string,
): Promise<{ instance: SegInstance; result: SegImportResult | null; error: unknown }[]> {
  const out: { instance: SegInstance; result: SegImportResult | null; error: unknown }[] = [];
  for (const instance of await listDicomSegInstances(studyUid, seriesUid)) {
    const merged: SegImportResult = { rows: 0, columns: 0, segments: [] };
    try {
      await readDicomSegChunked(studyUid, seriesUid, (c) => {
        merged.frameOfReferenceUid = c.frameOfReferenceUid;
        merged.rows = c.rows;
        merged.columns = c.columns;
        merged.segments.push(...c.segments);
      }, undefined, instance.sopInstanceUid);
      out.push({ instance, result: merged.segments.length ? merged : null, error: null });
    } catch (error) {
      out.push({ instance, result: null, error });
    }
  }
  return out;
}

/**
 * シリーズの全 SEG を 1 つの結果にまとめる（1 つの結果が要る呼び出し用。全体が一度にメモリに載る）。
 * 1 件でも読めないか、大きさ（行・列）が違えば失敗にする。件どうしで番号が重なるときは、後の件の番号を振り直す。
 */
export async function readDicomSegMerged(studyUid: string, seriesUid: string): Promise<SegImportResult | null> {
  const merged: SegImportResult = { rows: 0, columns: 0, segments: [] };
  const used = new Set<number>();
  for (const { result, error } of await readDicomSegEach(studyUid, seriesUid)) {
    if (error) throw error;
    if (!result) continue;
    if (merged.segments.length && (merged.rows !== result.rows || merged.columns !== result.columns)) {
      throw new Error("SEG instances of the series differ in rows/columns");
    }
    // 1 つにまとめた結果の基準座標系は、全件が同じときだけ持つ
    merged.frameOfReferenceUid = !merged.segments.length || merged.frameOfReferenceUid === result.frameOfReferenceUid ? result.frameOfReferenceUid : null;
    merged.rows = result.rows;
    merged.columns = result.columns;
    for (const seg of result.segments) {
      let number = seg.number;
      while (used.has(number)) number++;
      used.add(number);
      merged.segments.push(number === seg.number ? seg : { ...seg, number });
    }
  }
  return merged.segments.length ? merged : null;
}

/**
 * セグメントの見出しだけを読む（`frames` は空で返る）。
 *
 * マスク平面はセグメントあたり 512×512×スライス数の Base64 になるので、名前を出すためだけに
 * `readDicomSeg` を呼ばないこと。**セグメントは番号の昇順**で、i 番目がシリーズの
 * チャンネル (C) i に対応する（backend `SegFrameExpander` が番号の rank を C にしている）。
 */
export const readDicomSegSegments = (studyUid: string, seriesUid: string, instance?: string) =>
  httpGet<SegImportResult>(
    `/api/dicom/seg/segments?study=${encodeURIComponent(studyUid)}&series=${encodeURIComponent(seriesUid)}` + instanceParam(instance),
  );

export interface DeleteSeriesResult {
  deletedInstances: number;
  /** ファイルを消せずに残った画像の数（古い backend には無い）。 */
  failedFiles?: number;
}
/** シリーズを削除（standalone のローカル DB 管理専用。web モードでは索引が空で実質no-op）。 */
export const deleteSeries = (studyUid: string, seriesUid: string) =>
  httpSend<DeleteSeriesResult>(
    `/api/series/${encodeURIComponent(studyUid)}/${encodeURIComponent(seriesUid)}`,
    "DELETE",
  );

/** .roi/.zip をアップロードして DTO 群にデコード。 */
export const importImageJRoiSet = async (file: File): Promise<ImageJRoiDto[]> => {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`${apiBase()}/api/imagej/import`, { method: "POST", body: form });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

/** ブリッジ結果（次元）。 */
export interface ImageJBridgeResult {
  nZ: number;
  nC: number;
  nT: number;
  width: number;
  height: number;
}

/** 表示中シリーズを ImageJ の HyperStack として開く（ローカル ImageJ 起動）。 */
export const bridgeImageJHyperStack = (
  studyUid: string,
  seriesUid: string,
  title?: string,
): Promise<ImageJBridgeResult> =>
  httpSend<ImageJBridgeResult>("/api/imagej/bridge", "POST", { studyUid, seriesUid, title });

// ── Texture（Radiomics 可視化マップ） ────────────────────────────
/** Texture マップ生成リクエスト（backend: POST /api/series/texture）。 */
export interface TextureMapRequest {
  studyInstanceUid: string;
  sourceSeriesUid: string;
  /** マスクシリーズ（任意, 未指定で全面マスク）。 */
  maskSeriesUid?: string | null;
  /** マスクの C インデックス（DICOM SEG マルチセグメント時の選択, 既定 0）。 */
  maskChannel: number;
  /** "GLCM_JointEntropy" 等（"FAMILY_FeatureName"）。 */
  feature: string;
  /** カーネル径（奇数）。 */
  filterSize: number;
  /** x,y,z 共通ストライド（1=等倍）。 */
  stride: number;
  /** true=2D パッチ, false=3D パッチ。 */
  force2D: boolean;
  /** マルチ次元スタックの C インデックス（既定 0）。 */
  channel: number;
  /** マルチ次元スタックの T インデックス（既定 0）。 */
  timePoint: number;
  /** Radiomics パラメータ（GRAPHY Property キー→文字列値）。 */
  settings: Record<string, string>;
  /**
   * 窓を切り出す前に ROI を広げるボクセル数（未指定で RadiomicsJ 既定の 3）。
   * ROI 端のボクセルは窓が部分的にしか埋まらず、テクスチャの違いではなく「読んだ画素が
   * 少ない」という理由だけで値がずれる。それを埋めるための余白。0 で 2.3.0 以前の挙動。
   */
  margin?: number | null;
  seriesDescription?: string | null;
  seriesNumber?: number | null;
  /**
   * PET の校正（auto・none・bw・sul-james・sul-janma・bsa）。省略は auto（PET を SUVbw に校正し、CT・MR は何もしない）。
   * none は Bq/mL のまま。FIRSTORDER・HISTOGRAM のマップの値と、固定ビン幅・範囲の設定は校正後の値に対して働く。
   */
  calibration?: string | null;
}
export interface TextureMapResult {
  seriesInstanceUid: string;
  sopInstanceUids: string[];
  /** 元画像が非可逆圧縮（マップの値は圧縮の影響を受ける）。 */
  lossyCompressed: boolean;
  maskShifts?: MaskShift[] | null;
}
/**
 * Texture 可視化マップを計算し派生シリーズとして保存する（**終わるまで待つ**）。
 * UI からは {@link submitTextureJob} を使う。マップ計算は分単位になりうる。
 */
export const createTextureMap = (req: TextureMapRequest) =>
  httpSend<TextureMapResult>("/api/series/texture", "POST", req);

/** 実行前の見積もり（backend: TextureEstimate）。 */
export interface TextureEstimate {
  /** 計算する窓の数。 */
  windows: number;
  slices: number;
  /** 試し計算に使った窓の数。 */
  sampleWindows: number;
  /** 見積もり所要時間（ms）。 */
  estimatedMs: number;
}
/** 窓数と所要時間を見積もる（保存しない）。別の計算が実行中なら 409。 */
export const estimateTextureMap = (req: TextureMapRequest) =>
  httpSend<TextureEstimate>("/api/series/texture/estimate", "POST", req);

/** マスク（SEG）の参照元と、選んだ対象が合っているか（backend: MaskCheckService.Response）。 */
export interface TextureMaskCheck {
  status: "MATCH" | "PARTIAL" | "SPREAD" | "OTHER_TIMEPOINT" | "OTHER_SERIES" | "UNKNOWN";
  /** SEG が参照する画像の数。 */
  referenced: number;
  /** そのうち、選んだ対象に含まれる数。 */
  matched: number;
  /** OTHER_TIMEPOINT のとき、参照が含まれる時間点。無ければ -1。 */
  suggestedTimePoint: number;
}
/** マスクの参照元と選択の突き合わせ（画素は読まない）。 */
export const checkTextureMask = (req: {
  studyInstanceUid: string;
  sourceSeriesUid: string;
  maskSeriesUid: string;
  channel: number;
  timePoint: number;
}) => httpSend<TextureMaskCheck>("/api/series/texture/mask-check", "POST", req);

export type TextureJobState = "QUEUED" | "RUNNING" | "DONE" | "FAILED" | "CANCELLED";

/** Texture 計算ジョブの状態（backend: TextureJobService.Status）。 */
export interface TextureJobStatus {
  jobId: string;
  state: TextureJobState;
  feature: string;
  slicesDone: number;
  slicesTotal: number;
  elapsedMs: number;
  result?: TextureMapResult | null;
  error?: string | null;
}

/** 計算を投入する。返るのは「まだ何も起きていない」状態。 */
export const submitTextureJob = (req: TextureMapRequest) =>
  httpSend<TextureJobStatus>("/api/series/texture/jobs", "POST", req);

/** 進み具合と、終わっていれば結果。 */
export const getTextureJob = (jobId: string) =>
  httpGet<TextureJobStatus>(`/api/series/texture/jobs/${encodeURIComponent(jobId)}`);

/** キャンセルを頼む。実際に止まるのは走っているスライスが終わったところ。 */
export const cancelTextureJob = (jobId: string) =>
  httpSend<TextureJobStatus>(`/api/series/texture/jobs/${encodeURIComponent(jobId)}`, "DELETE");

// ── フィルタ画像（LoG の派生シリーズ） ─────────────────────────────

/** フィルタ画像の作成要求（backend: FilteredSeriesRequest）。画像全体に掛け、元の格子のまま作る。 */
export interface FilteredSeriesRequest {
  studyInstanceUid: string;
  sourceSeriesUid: string;
  channel: number;
  timePoint: number;
  /** スケールの値の並び（単位は scaleNotation）。0 はフィルタなしなので指定できない。 */
  scales: number[];
  scaleNotation?: "RADIUS_MM" | "WIDTH_PX";
  scaleConversion?: "SQRT_D" | "IDENTITY" | "COEFFICIENT";
  scaleCoefficient?: number;
  /** 2D（面内、既定）か 3D。 */
  dimension?: "2D" | "3D";
  truncate?: number;
  padding?: "MIRROR" | "NEAREST" | "CONSTANT" | "PERIODIC";
  /** PET の校正（auto・bw・sul-james・sul-janma・bsa・none。既定 auto＝PET は SUVbw、CT・MR はそのまま）。フィルタの前に画素値へ掛ける。 */
  calibration?: string;
}

/** 作れた 1 本（backend: FilteredSeriesService.Created）。scaleMm は換算後の半径 r、sigmaMm は LoG の σ。 */
export interface FilteredSeriesCreated {
  scaleMm: number;
  sigmaMm: number;
  seriesInstanceUid: string;
  sopInstanceUids: string[];
}

export interface FilteredSeriesJobStatus {
  jobId: string;
  state: "QUEUED" | "RUNNING" | "DONE" | "FAILED" | "CANCELLED";
  elapsedMs: number;
  result?: { series: FilteredSeriesCreated[]; lossyCompressed: boolean } | null;
  error?: string | null;
  /** 作り終えた数 / 全数と、今の半径 r（mm）。 */
  scaleDone: number;
  scaleTotal: number;
  scaleMm: number;
  /** 作り終えたシリーズ（取り消し・失敗のときも、保管庫に入ったものが入る）。 */
  created: FilteredSeriesCreated[];
}

export const submitFilteredSeriesJob = (req: FilteredSeriesRequest) =>
  httpSend<FilteredSeriesJobStatus>("/api/series/filtered/jobs", "POST", req);

export const getFilteredSeriesJob = (jobId: string) =>
  httpGet<FilteredSeriesJobStatus>(`/api/series/filtered/jobs/${encodeURIComponent(jobId)}`);

/** 取り消す。止まるのは今のスケールを書き終えたところ（作り終えたシリーズは残る）。 */
export const cancelFilteredSeriesJob = (jobId: string) =>
  httpSend<FilteredSeriesJobStatus>(`/api/series/filtered/jobs/${encodeURIComponent(jobId)}`, "DELETE");

// ── Anonymizer（PS3.15 匿名化） ────────────────────────────────

/** 匿名化オプション（backend AnonymizeConfig.Option 名と一致）。 */
export type AnonOption =
  | "CleanPixelData"
  | "CleanRecognizableVisualFeatures"
  | "CleanGraphics"
  | "CleanStructuredContent"
  | "CleanDescriptors"
  | "RetainLongitudinalTemporalInformationFullDates"
  | "RetainLongitudinalTemporalInformationModifiedDates"
  | "RetainPatientCharacteristics"
  | "RetainDeviceIdentity"
  | "RetainUIDs"
  | "RetainSafePrivate"
  | "RetainInstitutionIdentity";

export interface AnonProfile {
  name: string;
  options: AnonOption[];
}

export interface AnonRequest {
  studyUids: string[];
  options: AnonOption[];
  replacePatientName: string;
  replacePatientId: string;
  randomSeed?: number | null;
  /** 個別保持タグ（8桁hex）。 */
  manualRetainTags?: string[];
  /** 個別カスタムダミー値（hex→値）。 */
  customReplacements?: Record<string, string>;
  /** Clean Pixel Data の焼き込みを実行するか（登録済みマスク使用）。 */
  burnIn: boolean;
  /** standalone copy の出力先絶対パス。 */
  destination?: string;
  /** web のジョブ: 出力先（既定 zip。stow は PACS へ新しいスタディとして保存）。 */
  output?: AnonJobOutput;
  /** web のジョブ: 焼き込みマスク（ジョブごとに渡す。サーバー側には登録しない）。 */
  masks?: AnonSeriesMask[];
}

export type AnonJobOutput = "zip" | "stow";

export interface AnonResult {
  studies: number;
  series: number;
  instances: number;
  burnedInstances: number;
  /**
   * 焼き込みを要求されたのに **1 画素も塗れなかった** インスタンス数
   * （マスク未登録のシリーズなど）。
   *
   * 🔴 これらは Clean Pixel Data を申告していないので、受け取り側から見ると
   * **焼き込み文字が残ったまま**。0 でなければ利用者に見せる必要がある
   * （burnedInstances が 0 でも、従来はそれが異常だと分からなかった）。
   */
  notBurnedInstances: number;
  /**
   * multi-frame で **一部のフレームだけ** 塗ったインスタンス数。
   *
   * 🔴 これも申告しない。63 フレーム中 1 枚だけ塗って「除去済み」と宣言していたのが
   * 2026-09-24 に見つかった不具合で、残り 62 枚には患者名が残っていた。
   */
  partiallyBurnedInstances: number;
  /**
   * 日付シフト（Modified Dates）に実際に使った種。randomSeed を指定していれば同じ値。
   *
   * 🔴 **控えて次回に指定すること**。同じ患者を後日追加でエクスポートするとき、種が違うと
   * 日付が別方向にずれ、前回の出力と時間軸が合わなくなる。
   */
  usedSeed: number;
  errors: string[];
  /** 文書（PDF など）なので出力に含めなかった件数。 */
  skippedDocuments: number;
}

/**
 * 焼き込みマスクの閉多角形（**画像ピクセル座標**）。
 *
 * 🔴 本体の正本 `viewer/roiStats.ts` の `RoiMesh` と規約を揃える ——
 * **サブピクセル可**（丸めると 1px ずれる）、**始点を末尾で繰り返さない**。
 * 矩形・楕円・円・ポリゴン・クローズドフリーハンドはすべてこの形へ潰す。
 *
 * ⚠ 楕円を bbox で送らないこと。ImageJ の交換型（`ImageJRoiDto`）は軸平行 bbox に潰すため、
 * **回転した楕円で塗り足りなくなる**（焼き込み文字が残るのに出力を見ても気づけない）。
 */
export interface AnonMaskPolygon {
  xs: number[];
  ys: number[];
  /** 適用先の SOP Instance UID。空ならシリーズの全インスタンス。 */
  sopInstanceUids: string[];
  /** multi-frame 内のフレーム index（0 origin）。空なら全フレーム。`mosaicTile` のときはタイル番号（空なら全タイル）。 */
  frames: number[];
  /** 座標がモザイクのタイル内の座標か。省略は false（ファイル全体の座標）。 */
  mosaicTile?: boolean;
}

/** 焼き込みマスク。frames 空=全フレーム/全インスタンス。 */
export interface AnonSeriesMask {
  seriesUid: string;
  frames: number[];
  /** 旧形式（矩形のみ）。後方互換のため残す。新規は polygons を使う。 */
  rects: { x: number; y: number; w: number; h: number }[];
  polygons?: AnonMaskPolygon[];
}

export const fetchAnonProfiles = () => httpGet<AnonProfile[]>("/api/anonymizer/profiles");

/** 空の ZIP（ローカルファイルヘッダが 1 つも無く EOCD だけ）のバイト数。 */
const EMPTY_ZIP_BYTES = 22;

/**
 * 匿名化して ZIP を取得（standalone のローカルファイル）。
 *
 * ⚠ ZIP はストリーミングで返るため、**サーバ側が途中で失敗しても HTTP 200 になる**。
 * 「成功したのに中身が空」を成功として扱わないよう、件数ヘッダと blob サイズの両方を見る。
 */
export const anonymizeZip = async (
  req: AnonRequest,
): Promise<{ blob: Blob; filename: string; instances: number; problems: number; burned: number; unmasked: number; partial: number; documents: number }> => {
  const res = await fetch(`${apiBase()}/api/anonymizer/zip`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    // backend は「流す前に止めた」理由を本文の {message} に載せる（0 件の 409、焼き込み不可の
    // 409/400 など）。🔴 本文を丸ごと文字列化すると生の JSON が画面に出て理由が読めないので、
    // 共通の抽出を通す。status も持たせて呼び出し側が文言を選べるようにする。
    throw new HttpError(await extractErrorMessage(res), res.status);
  }
  const blob = await res.blob();
  if (blob.size <= EMPTY_ZIP_BYTES) {
    throw new Error(`empty zip (${blob.size} bytes)`);
  }
  const cd = res.headers.get("content-disposition") ?? "";
  const m = /filename="?([^"]+)"?/.exec(cd);
  return {
    blob,
    filename: m ? m[1] : "anonymized.zip",
    instances: Number(res.headers.get("X-Anonymize-Instances") ?? 0),
    problems: Number(res.headers.get("X-Anonymize-Problems") ?? 0),
    // ZIP は Result を返せないので、焼き込みの件数をヘッダで受ける。
    burned: Number(res.headers.get("X-Anonymize-Burn") ?? 0),
    unmasked: Number(res.headers.get("X-Anonymize-Unmasked") ?? 0),
    partial: Number(res.headers.get("X-Anonymize-Partial") ?? 0),
    documents: Number(res.headers.get("X-Anonymize-Documents") ?? 0),
  };
};

/** web の匿名化ジョブ（/api/anonymizer/jobs）の状態。backend の AnonymizeJobService.Status と同じ形。 */
export interface AnonJobStatus {
  jobId: string;
  state: "QUEUED" | "RUNNING" | "DONE" | "FAILED" | "CANCELLED";
  /** 総数。数え終わるまでは -1。 */
  total: number;
  processed: number;
  instances: number;
  burnedInstances: number;
  notBurnedInstances: number;
  partiallyBurnedInstances: number;
  usedSeed: number | null;
  errorCount: number;
  errors: string[];
  error: string | null;
  /** ZIP の受け取り期限（epoch ms）。終了前は 0。 */
  expiresAt: number;
  output: AnonJobOutput;
  /** stow: PACS に保存できた枚数（取り消せない）。 */
  stored: number;
  /** 文書（PDF など）なので出力に含めなかった件数。 */
  skippedDocuments: number;
}

/**
 * 🔴 web の書き込み API は `X-Graphy-Request` ヘッダを要求する（`WebWriteGuardFilter`。
 * 他サイトのページからの送信を弾く）。`httpSend` は付けないので、ジョブの書き込みはここを通す。
 */
async function anonJobFetch(path: string, method: "GET" | "POST" | "DELETE", body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { "X-Graphy-Request": "1" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${apiBase()}/api/anonymizer/jobs${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new HttpError(await extractErrorMessage(res), res.status);
  return res;
}

/** サーバー設定で「PACS に保存」が許可されているか。 */
export const fetchAnonJobConfig = async (): Promise<{ importEnabled: boolean }> =>
  (await anonJobFetch("/config", "GET")).json();

export const submitAnonJob = async (req: AnonRequest): Promise<AnonJobStatus> =>
  (await anonJobFetch("", "POST", req)).json();

export const getAnonJob = async (jobId: string): Promise<AnonJobStatus> =>
  (await anonJobFetch(`/${encodeURIComponent(jobId)}`, "GET")).json();

export const cancelAnonJob = async (jobId: string): Promise<void> => {
  await anonJobFetch(`/${encodeURIComponent(jobId)}`, "DELETE");
};

/** ZIP を受け取る。⚠ 受け取れるのは 1 回だけ（渡し終えるとジョブごと消える）。 */
export const downloadAnonJobZip = async (jobId: string): Promise<{ blob: Blob; filename: string }> => {
  const res = await anonJobFetch(`/${encodeURIComponent(jobId)}/zip`, "GET");
  const blob = await res.blob();
  const m = /filename="?([^"]+)"?/.exec(res.headers.get("content-disposition") ?? "");
  return { blob, filename: m ? m[1] : "anonymized.zip" };
};

/** standalone: 匿名化してフォルダへ書き出す。 */
export const anonymizeCopy = (req: AnonRequest) =>
  httpSend<AnonResult>("/api/anonymizer/copy", "POST", req);

/** 焼き込みマスクを登録（2D viewer から）。 */
export const registerAnonMask = (mask: AnonSeriesMask) =>
  httpSend<void>("/api/anonymizer/masks", "POST", mask);

/**
 * 登録済み焼き込みマスクを取得。
 *
 * <p>⚠ **URL に載せる件数を必ず分割する**（`urlChunk.ts`）。シリーズ UID はスタディより数が
 * 多いので、一覧全体を 1 本の URL に詰めると Tomcat の上限を早々に超える。
 */
export const fetchAnonMasks = async (seriesUids: string[]): Promise<AnonSeriesMask[]> => {
  const out: AnonSeriesMask[] = [];
  for (const chunk of chunkForQuery(seriesUids)) {
    out.push(
      ...(await httpGet<AnonSeriesMask[]>(
        `/api/anonymizer/masks?seriesUids=${encodeURIComponent(chunk.join(","))}`,
      )),
    );
  }
  return out;
};

/** 焼き込みマスクを削除（seriesUid 省略で全消去）。 */
export const clearAnonMask = (seriesUid?: string) =>
  httpSend<void>(`/api/anonymizer/masks${seriesUid ? `?seriesUid=${encodeURIComponent(seriesUid)}` : ""}`, "DELETE");

// ── SeriesExtractor（条件一致シリーズをフォルダ抽出/ZIP） ───────

/**
 * シリーズ抽出の 1 条件。op は数値・日時が EQUALS | GT | LT | GE | LE | RANGE、
 * 文字が EQUALS | CONTAINS | STARTS_WITH | ENDS_WITH。label はデータシートの列名（任意）。
 */
export interface SeriesCondition {
  segments: TagPathSegment[];
  vr: string;
  exclude: boolean;
  op: string;
  value1: string;
  value2: string;
  label?: string;
}

/** 条件に一致した 1 シリーズ。 */
export interface SeriesMatch {
  studyUid: string;
  seriesUid: string;
  patientId: string;
  studyDate: string;
  seriesDescription: string;
  modality: string;
  instances: number;
  folderName: string;
  seriesNumber: string;
  /** IOP から判定した撮像断面（AXIAL/SAGITTAL/CORONAL。判定不能は ""）。 */
  plane: string;
  /** 条件の並びに対応する実測値。 */
  conditionValues: string[];
}

export interface SeriesVerifyResult {
  matched: SeriesMatch[];
  studyCount: number;
  seriesCount: number;
  /** 読めなかった理由（先頭 500 件まで）。総数は errorTotal。 */
  errors: string[];
  errorTotal: number;
}

/** 対象の規模（ファイルは読まずに数える）。web モードの series/instances は -1（不明）。 */
export interface SeriesScopeCounts {
  studies: number;
  series: number;
  instances: number;
}

export interface SeriesCopyResult {
  copiedSeries: number;
  copiedFiles: number;
  folders: string[];
  errors: string[];
}

export interface SeriesExtractRequest {
  /** 対象のスタディ UID の明示。空で filters があれば、サーバーが絞り込み条件で解決する。 */
  studyUids?: string[];
  filters?: StudyFilters;
  /** 検証ジョブの id。あれば再探索せず、その結果を使う（copy・datasheet）。期限切れは 410。 */
  verifyJobId?: string;
  conditions: SeriesCondition[];
  /** 平面フィルタ（AXIAL/SAGITTAL/CORONAL）。空/未指定で無効。 */
  planes?: string[];
  /** コピー先の絶対パス（standalone の copy のみ）。 */
  destination?: string;
  sequentialRename?: boolean;
}

/** 進捗付きの探索／コピーのジョブ状態（ExportJobStatus と同じく jobId/state/total/processed を持つ）。 */
export interface SeriesExtractJobStatus {
  jobId: string;
  kind: "VERIFY" | "COPY";
  state: "QUEUED" | "RUNNING" | "DONE" | "FAILED" | "CANCELLED";
  total: number;
  processed: number;
  verify: SeriesVerifyResult | null;
  copy: SeriesCopyResult | null;
  error: string | null;
}

export const seriesExtractScope = (req: Pick<SeriesExtractRequest, "studyUids" | "filters">) =>
  httpSend<SeriesScopeCounts>("/api/series-extract/scope", "POST", { conditions: [], ...req });
export const seriesExtractSubmitVerify = (req: SeriesExtractRequest) =>
  httpSend<SeriesExtractJobStatus>("/api/series-extract/jobs", "POST", req);
export const seriesExtractSubmitCopy = (req: SeriesExtractRequest) =>
  httpSend<SeriesExtractJobStatus>("/api/series-extract/jobs/copy", "POST", req);
export const seriesExtractJob = (jobId: string) =>
  httpGet<SeriesExtractJobStatus>(`/api/series-extract/jobs/${encodeURIComponent(jobId)}`);
export const seriesExtractCancel = (jobId: string) =>
  httpSend<SeriesExtractJobStatus>(`/api/series-extract/jobs/${encodeURIComponent(jobId)}/cancel`, "POST");

/** データシート CSV（患者 ID・Study 日付・StudyUID・SeriesUID ＋ 条件タグの実測値）。 */
export const seriesExtractDatasheet = async (req: SeriesExtractRequest): Promise<Blob> => {
  const res = await fetch(`${apiBase()}/api/series-extract/datasheet`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new HttpError(`HTTP ${res.status}`, res.status);
  }
  return res.blob();
};

/** 条件に一致するシリーズを検証（プレビュー）。 */
export const seriesExtractVerify = (req: SeriesExtractRequest) =>
  httpSend<SeriesVerifyResult>("/api/series-extract/verify", "POST", req);

/** standalone: 一致シリーズを destination 配下へコピー。 */
export const seriesExtractCopy = (req: SeriesExtractRequest) =>
  httpSend<SeriesCopyResult>("/api/series-extract/copy", "POST", req);

/** 一致シリーズを ZIP で取得（standalone のローカルファイル）。 */
export const seriesExtractZip = async (req: SeriesExtractRequest): Promise<{ blob: Blob; filename: string }> => {
  const res = await fetch(`${apiBase()}/api/series-extract/zip`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const blob = await res.blob();
  const cd = res.headers.get("content-disposition") ?? "";
  const m = /filename="?([^"]+)"?/.exec(cd);
  return { blob, filename: m ? m[1] : "series-extract.zip" };
};

// ── DICOM Send（C-STORE SCU で外部 PACS/AE へ送信） ─────────────

/**
 * 設定済みリモート DICOM ノード（DICOM Send / Query-Retrieve 共通の接続先）。
 * application.yml の graphy.dicom.remote-aes ＋ Settings(H2) 由来。
 * tls=true でこのノードへの DIMSE 接続を TLS にする（鍵材料はグローバル TLS 設定を共用）。
 */
export interface RemoteAe {
  aeTitle: string;
  host: string;
  port: number;
  tls: boolean;
  /** この通信先への検索（C-FIND）の方式。未指定なら標準（Study Root・標準の返却項目）。 */
  find?: FindProfile | null;
  /** この通信先との通信条件（タイムアウト・再試行・PDU 長）。未指定の項目は既定のまま。 */
  net?: NetProfile | null;
}

/** 通信先ごとの通信条件（backend の DicomNetProfile と同じ形）。 */
export interface NetProfile {
  connectTimeoutMs?: number;
  responseTimeoutMs?: number;
  maxPduLength?: number;
  retries?: number;
}

export interface RemoteAeImportProblem {
  index: number;
  field: string;
  reason: string;
}

/** 通信先の一覧の取り込みで、検査に通らなかった（何も反映されていない）。 */
export class RemoteAeImportInvalid extends Error {
  constructor(readonly problems: RemoteAeImportProblem[]) {
    super("invalid-nodes");
    this.name = "RemoteAeImportInvalid";
  }
}

/** 通信先の一覧を、ファイルに保存できる形で取得する。 */
export const exportRemoteAes = () =>
  httpGet<{ format: string; version: number; nodes: RemoteAe[] }>("/api/dicom/remote-aes/export");

/** 通信先の一覧を取り込む。1 件でも不正なら RemoteAeImportInvalid（何も反映されない）。 */
export async function importRemoteAes(nodes: RemoteAe[]): Promise<{ added: number; updated: number }> {
  const res = await fetch(`${apiBase()}/api/dicom/remote-aes/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nodes }),
  });
  if (res.status === 400) {
    const body = await res.clone().json().catch(() => null);
    if (body && body.error === "invalid-nodes" && Array.isArray(body.problems)) {
      throw new RemoteAeImportInvalid(body.problems as RemoteAeImportProblem[]);
    }
  }
  if (!res.ok) throw new HttpError(await extractErrorMessage(res), res.status);
  return (await res.json()) as { added: number; updated: number };
}

/**
 * 通信先ごとの検索（C-FIND）の方式。すべて未指定なら従来どおりの検索になる（backend の FindProfile と同じ形）。
 * 相手によって、情報モデル・返却項目・転送構文・文字コードのどれかで検索が通らないことがある。
 */
export interface FindProfile {
  model?: "StudyRoot" | "PatientRoot";
  patientKeys?: string[];
  studyKeys?: string[];
  seriesKeys?: string[];
  /** 患者 ID・患者名の一致方法。contains＝前後に *（既定）。 */
  wildcard?: "contains" | "prefix" | "exact";
  transferSyntax?: "implicit" | "explicit";
  /** 照合キーに付ける SpecificCharacterSet（例 ISO_IR 192）。 */
  charset?: string;
  responseTimeoutMs?: number;
}

/** 通信テストの 1 段（実行順）。stage: echo / find / get / move。 */
export interface QrProbeStep {
  id: string;
  stage: "echo" | "find" | "get" | "move";
  label: string;
}

/** 通信テスト 1 段の結果。verdict: ok / warn（受け付けたが相手がエラー status）/ ng / skipped。患者の値は含まない。 */
export interface QrProbeResult {
  id: string;
  stage: "echo" | "find" | "get" | "move";
  label: string;
  verdict: "ok" | "warn" | "ng" | "skipped";
  /** OK / SERVICE_REFUSED / ASSOCIATION_REJECTED / DROPPED / UNREACHABLE / TIMEOUT / STATUS_ERROR / UNKNOWN */
  kind: string | null;
  status: number | null;
  errorComment: string | null;
  reason: string | null;
  count: number | null;
  returnedKeys: string[];
  millis: number;
  command: string | null;
  evidence: string | null;
  sampleStudyUid: string | null;
  /** この組み合わせを通信先の検索方式として採るときの値（採れないものは null）。 */
  adopt: FindProfile | null;
}

export interface QrProbeTarget {
  host: string;
  port: number;
  calledAet: string;
  tls: boolean;
  patientId?: string;
  studyDate?: string;
  studyUid?: string;
}

/** 通信テストの段の一覧（実行順）。 */
export const qrProbePlan = () => httpGet<QrProbeStep[]>("/api/dicom/qr/probe/plan");

/** 通信テストを 1 段実行する（画面が 1 段ずつ表示を進める）。 */
export const qrProbeRun = (stepId: string, t: QrProbeTarget) =>
  httpSend<QrProbeResult>("/api/dicom/qr/probe/run", "POST", { stepId, ...t });

/** mDNS（_dicom._tcp）で見つかった機器。認証されていない（同じ LAN の誰でも名前を名乗れる）。 */
export interface DiscoveredDevice {
  name: string;
  aeTitle: string;
  /** TXT に aet が無く、サービス名を AE タイトルの候補にしたもの。 */
  aeTitleFromName: boolean;
  host: string;
  port: number;
  tls: boolean;
  tlsPort: number;
}

/** 同じ LAN の DICOM 機器を約 3 秒探す（利用者が押したときだけ。自局は含まれない）。 */
export const scanNetworkDevices = () => httpSend<DiscoveredDevice[]>("/api/dicom/discovery/scan", "POST", {});

/** 設定済みリモート AE 一覧を取得する。 */
export const fetchRemoteAes = () => httpGet<RemoteAe[]>("/api/dicom/remote-aes");

/**
 * グローバル DIMSE TLS 設定（自局の鍵材料）。TLS を有効にした通信先へ接続する際に共通で使う。
 * usable は算出値（enabled かつ鍵/信頼ストアが実在するとき true）で、保存時は無視される。
 */
export interface TlsConfig {
  enabled: boolean;
  port: number;
  keyStore: string;
  /** 🔴 backend は返さない（常に null）。保存時: null は変えない・空文字は消す（web だけ。デスクトップはキーチェーン）。 */
  keyStorePassword: string | null;
  keyStoreType: string;
  trustStore: string;
  trustStorePassword: string | null;
  trustStoreType: string;
  protocols: string[];
  cipherSuites: string[];
  needClientAuth: boolean;
  usable: boolean;
  keyStorePasswordSet: boolean;
  trustStorePasswordSet: boolean;
}

/** グローバル TLS 設定を取得する（保存が無ければ application.yml の既定）。 */
export const fetchTlsConfig = () => httpGet<TlsConfig>("/api/dicom/tls-config");

/** グローバル TLS 設定を保存する。SCU 送信は即時反映、SCP リスナーは再起動後に反映。 */
export const saveTlsConfig = (cfg: TlsConfig) => httpSend<TlsConfig>("/api/dicom/tls-config", "POST", cfg);

/** C-ECHO（疎通確認）の結果。 */
export interface EchoResult {
  success: boolean;
  status: number;
  elapsedMs: number;
  message: string;
}

/** リモート AE へ C-ECHO で疎通確認する。 */
export const echoDicom = (req: {
  host: string;
  port: number;
  calledAet: string;
  callingAet?: string;
  tls?: boolean;
}) =>
  httpSend<EchoResult>("/api/dicom/echo", "POST", {
    host: req.host,
    port: req.port,
    calledAet: req.calledAet,
    callingAet: req.callingAet ?? "",
    tls: req.tls ?? false,
  });

/** 送信対象（1 スタディと、その中で送る対象シリーズ。空ならスタディ全体）。 */
export interface SendSelection {
  studyUid: string;
  seriesUids: string[];
}

export interface SendRequest {
  selections: SendSelection[];
  host: string;
  port: number;
  calledAet: string;
  /** 自局 AE（空なら backend の既定 localAeTitle）。 */
  callingAet?: string;
  tls?: boolean;
  /** 送るときの転送構文。省略は保存どおり（STORED）。指定した構文を相手が受けないと、その画像は失敗として数える。 */
  transferSyntax?: SendTransferSyntax;
  /** true なら、選択スタディのキー画像（確定済み＋下書き）だけを送る（シリーズの選択は問わない）。 */
  keyImagesOnly?: boolean;
  /** keyImagesOnly のとき、確定時に作られたキーオブジェクト（KO）も送るか。省略は送る。 */
  includeKeyObject?: boolean;
  /** 送った画像を相手が保管したことの確認（Storage Commitment）も要求する。既定は要求しない。 */
  requestCommitment?: boolean;
}

export type SendTransferSyntax = "STORED" | "EXPLICIT_LE" | "IMPLICIT_LE";

/** 送信結果サマリ。 */
export interface SendResult {
  total: number;
  sent: number;
  failed: number;
  messages: string[];
  /** 保管の確認を要求したときの Transaction UID（要求していない・できなかったときは null）。 */
  commitmentTransactionUid?: string | null;
}

/** 保管の確認の台帳 1 件。status は COMMITTED・PARTIAL_FAILURE・REQUEST_FAILED・REQUESTED・NO_RESPONSE。 */
export interface StorageCommitmentView {
  transactionUid: string;
  status: "COMMITTED" | "PARTIAL_FAILURE" | "REQUEST_FAILED" | "REQUESTED" | "NO_RESPONSE";
  total: number;
  failed: number;
  failedSops: string[];
  detail: string | null;
}

export const fetchStorageCommitment = (transactionUid: string) =>
  httpGet<StorageCommitmentView>(`/api/dicom/storage-commitments/${encodeURIComponent(transactionUid)}`);

/**
 * 選択スタディ/シリーズを DICOMweb の宛先（STOW-RS）へ送る。トークンは保存せず、呼ぶたびに渡す
 * （サーバーも保存・ログ出力しない）。結果の messages に、失敗した SOP の UID と理由コードが入る。
 */
export const sendDicomStow = (req: { selections: SendSelection[]; url: string; token: string }) =>
  httpSend<SendResult>("/api/dicom/send/stow", "POST", req);

/** 選択スタディ/シリーズをリモート AE へ C-STORE で送信する（standalone のローカル索引が前提）。 */
export const sendDicom = (req: SendRequest) =>
  httpSend<SendResult>("/api/dicom/send", "POST", {
    selections: req.selections,
    host: req.host,
    port: req.port,
    calledAet: req.calledAet,
    callingAet: req.callingAet ?? "",
    tls: req.tls ?? false,
    transferSyntax: req.transferSyntax ?? "STORED",
    keyImagesOnly: req.keyImagesOnly ?? false,
    includeKeyObject: req.includeKeyObject ?? true,
    requestCommitment: req.requestCommitment ?? false,
  });

/** 「キー画像のみ」で送れるキー画像・KO の数（確定済み＋下書き）と、フレーム指定のキー画像の数。 */
export const fetchSendKeyImages = (studyUid: string) =>
  httpGet<{ keyImages: number; keyObjects: number; frameRefs: number }>(`/api/dicom/send/key-images?studyUid=${encodeURIComponent(studyUid)}`);

// ── Query/Retrieve（QR ウィンドウ） ────────────────────────────

/** リモート PACS の C-FIND（STUDY）結果行。年齢は studyDate−patientBirthDate から算出する。 */
export interface QrStudyRow {
  studyInstanceUid: string;
  patientId: string | null;
  patientName: string | null;
  patientBirthDate: string | null;
  patientSex: string | null;
  studyDate: string | null;
  studyDescription: string | null;
  accessionNumber: string | null;
  modality: string | null;
  numberOfStudyRelatedSeries: number;
  numberOfStudyRelatedInstances: number;
}

/** リモート PACS の C-FIND（SERIES）結果行。 */
export interface QrSeriesRow {
  seriesInstanceUid: string;
  modality: string | null;
  seriesNumber: number | null;
  seriesDescription: string | null;
  protocolName: string | null;
  numberOfSeriesRelatedInstances: number;
}

/** リトリーブジョブの進捗。phase: retrieving | storing | done | error。 */
export interface QrRetrieveJob {
  expected: number;
  received: number;
  stored: number;
  done: boolean;
  success: boolean;
  phase: string;
  message: string;
  /** 相手が最終の応答で返した件数と失敗 UID。件数を返さない相手・未完了のときは null（0 件とは読まない）。 */
  subOperations?: QrSubOperations | null;
}

export interface QrSubOperations {
  remaining: number | null;
  completed: number | null;
  failed: number | null;
  warning: number | null;
  failedSopUids: string[];
}

export interface QrDest {
  host: string;
  port: number;
  calledAet: string;
  /** このノードへの C-FIND/C-MOVE を TLS 接続にする。 */
  tls?: boolean;
}

/** QR: STUDY レベル C-FIND。matchKeys は C-FIND の検索キー（PatientID 等）。 */
export const qrFindStudies = (dest: QrDest, matchKeys: Record<string, string>) =>
  httpSend<QrStudyRow[]>("/api/dicom/qr/find-studies", "POST", { ...dest, matchKeys });

/**
 * あいまい一致を要求できる版。相手が受け入れなかったときは warnings に "fuzzy-refused" が入る
 * （問い合わせ自体は通常の照合で成功している）。
 */
export const qrFindStudiesDetailed = (dest: QrDest, matchKeys: Record<string, string>, fuzzyName: boolean) =>
  httpSend<{ studies: QrStudyRow[]; warnings: string[] }>("/api/dicom/qr/find-studies-detailed", "POST", { ...dest, matchKeys, fuzzyName });

/** QR: SERIES レベル C-FIND（指定スタディ内のシリーズ）。 */
export const qrFindSeries = (dest: QrDest, studyUid: string, matchKeys: Record<string, string> = {}) =>
  httpSend<QrSeriesRow[]>("/api/dicom/qr/find-series", "POST", { ...dest, studyUid, matchKeys });

/** QR: リトリーブ開始。seriesUid 省略でスタディ全体。expected は進捗分母（C-FIND の件数）。 */
export const qrRetrieve = (
  dest: QrDest,
  studyUid: string,
  seriesUid: string | null,
  expected: number,
) =>
  httpSend<{ jobId: string }>("/api/dicom/qr/retrieve", "POST", {
    ...dest,
    studyUid,
    seriesUid: seriesUid ?? null,
    expected,
  });

/** QR: リトリーブ進捗を取得。 */
export const qrRetrieveStatus = (jobId: string) =>
  httpGet<QrRetrieveJob>(`/api/dicom/qr/retrieve/${encodeURIComponent(jobId)}`);

/** 保存済み件数の問い合わせ要素・結果。 */
export interface StoredQuery {
  studyUid: string;
  seriesUid?: string | null;
}
export interface StoredResult {
  studyUid: string;
  seriesUid: string | null;
  storedCount: number;
}

/** QR: 保存済み件数をバッチ問い合わせ（standalone=ローカル索引 / web=dcm4chee QIDO）。 */
export const qrStored = (queries: StoredQuery[]) =>
  httpSend<StoredResult[]>("/api/dicom/qr/stored", "POST", queries);

// --- Report（`fw/report-design.md`） ---

export type ReportType = "GENERAL" | "IMAGING_DIAGNOSTIC" | "TECHNOLOGIST" | "MEASUREMENT";
export type ReportStatus = "DRAFT" | "FINAL" | "ADDENDUM";
export type StaffRole = "PHYSICIAN" | "RADIOLOGIC_TECHNOLOGIST" | "MEDICAL_ASSISTANT" | "CLERICAL_WORKER" | "SCIENTIST";
export type ParticipationType = "AUTHOR" | "VERIFIER" | "ENTERER" | "REVIEWER";

export interface ReportSummary {
  id: string;
  patientId: string;
  studyInstanceUid: string;
  title: string | null;
  reportType: ReportType;
  status: ReportStatus;
  lockedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReportParticipantDto {
  id: string;
  name: string;
  staffRole: StaffRole;
  participationType: ParticipationType;
  organization: string | null;
  participatedAt: string;
}

export interface ReportKeyImageDto {
  id: string;
  sopInstanceUid: string;
  seriesInstanceUid: string;
  frameNumber: number | null;
  label: string | null;
  annotation: string | null;
  sortOrder: number;
}

export interface ReportDetail extends ReportSummary {
  seriesInstanceUid: string | null;
  bodyMarkdown: string;
  clinicalHistory: string | null;
  referringPhysician: string | null;
  srSopInstanceUid: string | null;
  koSopInstanceUid: string | null;
  koSeriesInstanceUid: string | null;
  /** 作った DICOM PDF の SOP Instance UID。作っていなければ null。 */
  pdfSopInstanceUid?: string | null;
  predecessorReportId: string | null;
  predecessorSrSopUid: string | null;
  lockedAt: string | null;
  participants: ReportParticipantDto[];
  keyImages: ReportKeyImageDto[];
}

export interface CreateReportRequest {
  patientId: string;
  studyInstanceUid: string;
  title?: string | null;
  reportType?: ReportType | null;
  clinicalHistory?: string | null;
  referringPhysician?: string | null;
  bodyMarkdown?: string | null;
}

export interface ReportParticipantInput {
  name: string;
  staffRole: StaffRole;
  participationType: ParticipationType;
  organization?: string | null;
}

export interface ReportKeyImageInput {
  sopInstanceUid: string;
  seriesInstanceUid: string;
  frameNumber?: number | null;
  label?: string | null;
  annotation?: string | null;
  sortOrder: number;
}

export interface UpdateReportRequest {
  title?: string | null;
  bodyMarkdown?: string | null;
  clinicalHistory?: string | null;
  referringPhysician?: string | null;
  participants?: ReportParticipantInput[] | null;
  keyImages?: ReportKeyImageInput[] | null;
  editedBy?: string | null;
}

export interface StudyReportCount {
  studyInstanceUid: string;
  reportState: "none" | "draft" | "report";
  reportCount: number;
  draftCount: number;
}

export const listReportsByStudy = (studyUid: string) =>
  httpGet<ReportSummary[]>(`/api/reports?studyUid=${encodeURIComponent(studyUid)}`);

export const getReport = (id: string) => httpGet<ReportDetail>(`/api/reports/${encodeURIComponent(id)}`);

export const createReport = (req: CreateReportRequest) => httpSend<ReportDetail>("/api/reports", "POST", req);

export const updateReport = (id: string, req: UpdateReportRequest) =>
  httpSend<ReportDetail>(`/api/reports/${encodeURIComponent(id)}`, "PUT", req);

export const deleteReport = (id: string) => httpSend<void>(`/api/reports/${encodeURIComponent(id)}`, "DELETE");

export const lockReport = (id: string, lockedBy: string) =>
  httpSend<ReportDetail>(`/api/reports/${encodeURIComponent(id)}/lock`, "POST", { lockedBy });

export const unlockReport = (id: string, lockedBy: string) =>
  httpSend<ReportDetail>(`/api/reports/${encodeURIComponent(id)}/unlock`, "POST", { lockedBy });

export const finalizeReport = (id: string) =>
  httpSend<ReportDetail>(`/api/reports/${encodeURIComponent(id)}/finalize`, "POST");

/** レポートの PDF の患者・検査の欄（SR と同じ代表インスタンスの値。無い項目は空文字）。 */
export interface ReportPdfInfo {
  patientId: string;
  patientName: string;
  patientBirthDate: string;
  patientSex: string;
  studyDate: string;
  studyDescription: string;
  accessionNumber: string;
  referringPhysician: string;
  /** AI の下書きを使ったレポートに入れる 1 行。使っていなければ空。 */
  aiDraftNote?: string;
}

/** AI の下書きの 1 文。`box` は確かめられた枠（画像の左上 0,0〜右下 1000,1000 の [左,上,右,下]）。 */
export interface ReportAiSentence {
  index: number;
  text: string;
  image: number | null;
  box: [number, number, number, number] | null;
  problem: "NO_EVIDENCE" | "NO_SUCH_IMAGE" | "OUT_OF_RANGE" | null;
}

export interface ReportAiDraftHistoryRow {
  at: string;
  operator: string | null;
  providerLabel: string | null;
  model: string | null;
  imageCount: number;
  total: number;
  sentences: string[];
}

export const fetchReportAiDrafts = (id: string) =>
  httpGet<ReportAiDraftHistoryRow[]>(`/api/reports/${encodeURIComponent(id)}/ai-drafts`);

/** 返った下書きの根拠を本体で確かめて記録する（ここから外部へは送らない）。 */
export const receiveReportAiDraft = (
  id: string,
  req: {
    replyText: string;
    images: { sopInstanceUid: string; frameNumber: number | null }[];
    instruction: string;
    providerLabel: string;
    model: string;
    endpointHost: string;
    editedBy?: string;
  },
) => httpSend<{ draftId: number; sentences: ReportAiSentence[] }>(`/api/reports/${encodeURIComponent(id)}/ai-drafts`, "POST", req);

export const adoptReportAiDraft = (
  id: string,
  draftId: number,
  req: { indices: number[]; bodyMarkdown: string; lang: string; editedBy?: string },
) => httpSend<ReportDetail>(`/api/reports/${encodeURIComponent(id)}/ai-drafts/${draftId}/adopt`, "POST", req);

export const getReportPdfInfo = (id: string) =>
  httpSend<ReportPdfInfo>(`/api/reports/${encodeURIComponent(id)}/pdf-info`, "GET");

/** 確定したレポートの PDF を、同じ検査の DICOM（Encapsulated PDF）として保管する。 */
export const saveReportPdf = (id: string, pdfBase64: string) =>
  httpSend<ReportDetail>(`/api/reports/${encodeURIComponent(id)}/pdf`, "POST", { pdfBase64 });

/**
 * MainScreen 一覧の ●/○ 表示用（フェーズ R5 で StudyList に接続）。
 *
 * <p>🚨 **URL に載せる件数を必ず分割する**（`urlChunk.ts`）。以前は一覧の全 UID を 1 本の URL に
 * 詰めており、**スタディが 130 件を超えると Tomcat の上限で 400** になっていた（2026-08-27 実機）。
 * 呼び出し側が失敗を握り潰しているため、**●/○ が黙って出なくなる**だけで誰も気付けなかった。
 */
export const fetchReportStudyCounts = async (studyUids: string[]): Promise<StudyReportCount[]> => {
  const out: StudyReportCount[] = [];
  for (const chunk of chunkForQuery(studyUids)) {
    out.push(
      ...(await httpGet<StudyReportCount[]>(
        `/api/reports/study-counts?studyUids=${encodeURIComponent(chunk.join(","))}`,
      )),
    );
  }
  return out;
};

// ── GLAM 解析（ROI 全体・記述子そのもの） ───────────────────────

/** GLAM 解析の要求（backend: POST /api/radiomics/glam/analyze）。 */
export interface GlamAnalysisRequest {
  studyInstanceUid: string;
  sourceSeriesUid: string;
  /** ROI マスクシリーズ（**必須**。全面では意味のある動径分布にならない）。 */
  maskSeriesUid: string;
  maskChannel: number;
  channel: number;
  timePoint: number;
  /** 動径分布を見る最大距離（ボクセル, 未指定で 30）。 */
  maxRadius?: number | null;
  settings: Record<string, string>;
  /** PET の校正（auto・none・bw・sul-james・sul-janma・bsa）。省略は auto（PET を SUVbw に校正し、CT・MR は何もしない）。 */
  calibration?: string | null;
}

/**
 * GLAM 解析の結果＝記述子そのもの。
 *
 * 特徴量 150 個は行列を要約した「答え」だが、解釈に効くのはその手前にある動径分布関数と
 * 親和性行列（原著論文の図が見せているのはこちら）。
 */
export interface GlamAnalysis {
  featureCount: number;
  nBins: number;
  maxRadius: number;
  roiVoxelCount: number;
  /** ビンごとのボクセル数。**稀なビンほど g(r) は跳ねる**ので曲線を読む前に見る。 */
  binOccupancy: number[];
  /** r の値（1..maxRadius）。 */
  radii: number[];
  /** 自己親和性 g(α,α,r)。`[α][r]`。**1.0 が「偶然と区別がつかない」水準**。 */
  selfAffinity: number[][];
  /** 同じ並びのランダム参照状態。 */
  selfAffinityRandom: number[][];
  /**
   * 異なる濃度値どうしの親和性 g(α,β,r)。`[α][β][r]`（α=β の対角も含む）。
   * nBins² × maxRadius が大きすぎる設定では `null`（理由は `crossAffinityOmitted`）。
   */
  crossAffinity: number[][][] | null;
  /** `crossAffinity` を返さなかった理由（返した場合は null）。 */
  crossAffinityOmitted: string | null;
  /** 親和性行列 19 種。キーは GLAMMatrixType 名、値は nBins×nBins。 */
  matrices: Record<string, number[][]>;
  /** 自己ペアだけで定義される行列（非対角に意味が無い）。 */
  diagonalOnly: string[];
  /** 特徴量 150 個（GLAMFeatureType 名 → 値）。定義されない組み合わせは null。 */
  features: Record<string, number | null>;
  /** **計算に使った**ボクセル間隔 (x,y,z) mm。 */
  voxelSpacing: number[];
  isotropic: boolean;
  /** リサンプリングした場合の**元の**ボクセル間隔 (x,y,z) mm。していなければ null。 */
  resampledFrom: number[] | null;
  settings: Record<string, string>;
  /** 元画像が非可逆圧縮（特徴量は圧縮の影響を受ける）。保存済みの古い解析には無い。 */
  lossyCompressed?: boolean;
  /** 計算に使った値の単位（HU・SUVbw・BQML（未校正）など）。単位が分からないときは空。保存済みの古い解析には無い。 */
  valueUnit?: string | null;
  /** 掛けた校正の記録（種類;scale=係数;警告）。校正しなかったときは空。保存済みの古い解析には無い。 */
  calibration?: string | null;
  /** マスクの位置をそろえ直して計算した量。保存済みの古い解析には無い。 */
  maskShifts?: MaskShift[] | null;
}

/** 保存された解析の一覧行（JSON 本体は含まない）。 */
export interface GlamSavedSummary {
  id: string;
  label: string;
  sourceSeriesUid: string;
  maskSeriesUid: string | null;
  nBins: number;
  maxRadius: number;
  roiVoxelCount: number;
  savedAt: string;
}

/** ROI 全体で GLAM を計算する（保存はしない）。 */
export const analyzeGlam = (req: GlamAnalysisRequest) =>
  httpSend<GlamAnalysis>("/api/radiomics/glam/analyze", "POST", req);

/** 保存された解析の一覧（study 単位・新しい順）。 */
export const listGlamAnalyses = (studyInstanceUid: string) =>
  httpGet<GlamSavedSummary[]>(
    `/api/radiomics/glam/saved?studyInstanceUid=${encodeURIComponent(studyInstanceUid)}`,
  );

/** 保存された解析を読み出す。 */
export const loadGlamAnalysis = (id: string) =>
  httpGet<GlamAnalysis>(`/api/radiomics/glam/saved/${encodeURIComponent(id)}`);

/** 解析結果を保存する（利用者が保存を選んだときだけ）。 */
export const saveGlamAnalysis = (body: {
  studyInstanceUid: string;
  sourceSeriesUid: string;
  maskSeriesUid: string | null;
  label: string;
  analysis: GlamAnalysis;
}) => httpSend<GlamSavedSummary>("/api/radiomics/glam/saved", "POST", body);

/** 保存された解析を消す。 */
export const deleteGlamAnalysis = (id: string) =>
  httpSend<void>(`/api/radiomics/glam/saved/${encodeURIComponent(id)}`, "DELETE");

// ── ROI 特徴量表（RadiomicsJ の一括抽出） ────────────────────────

/** ROI 特徴量表の要求（backend: RoiFeatureRequest）。settings は RadiomicsJ の設定キーそのまま。 */
export interface RoiFeatureRequest {
  studyInstanceUid: string;
  sourceSeriesUid: string;
  maskSeriesUid: string;
  maskChannel: number;
  channel: number;
  timePoint: number;
  settings: Record<string, string>;
  /** true ならキャッシュを使わずに計算し、結果でキャッシュを置き換える。 */
  recompute: boolean;
  /** 計算の単位。省略は 3D だけ（3D は常に計算する）。 */
  roiModes?: RoiMode[];
  /**
   * 2D の単位を計算する断面。省略・ACQUISITION は取得面（元のスライス）だけ。ALL は取得面に加えて、患者の LPS 軸に揃えた
   * Axial・Sagittal・Coronal へ体積を再スライスして計算する（2D の単位を選んでいないときは無視）。
   */
  planes?: RoiPlanes;
  /**
   * LoG のスケールの値の並び（単位は scaleNotation）。0 はフィルタなし。省略は従来（スケールなし）。
   * 設定の DOUBLEARRAY_logSigmaMm とは併用できない。
   */
  scales?: number[];
  /** scales の書き方。RADIUS_MM（強調する構造の半径 r、mm。既定）か WIDTH_PX（構造の直径の画素数。r = 幅 × 面内の画素間隔 / 2）。 */
  scaleNotation?: "RADIUS_MM" | "WIDTH_PX";
  /** 各スケールの名札（旧フィルタ値など。記録するだけで計算には使わない）。scales と同じ数。 */
  scaleLabels?: string[];
  /** r → σ の換算。省略は SQRT_D（σ = r/√d、d は LoG の次元）。 */
  scaleConversion?: "SQRT_D" | "IDENTITY" | "COEFFICIENT";
  /** COEFFICIENT の k（σ = k·r）。 */
  scaleCoefficient?: number;
  /**
   * PET の校正（auto・none・bw・sul-james・sul-janma・bsa）。省略は auto（PET を SUVbw に校正し、CT・MR は何もしない）。
   * none は Bq/mL のまま（結果に旗 UNCALIBRATED_PT が付く）。
   */
  calibration?: string;
  /** 値の種類（IVH のモードと補間後の丸め）。省略・null は従来（分類しない）。 */
  valueSpec?: { valueKind: string; ivhBinWidth: number | null; intensityRounding: boolean } | null;
}

export type RoiMode = "WHOLE_3D" | "MAX_SECTION_2D" | "SLICES_2D";
export type RoiPlanes = "ACQUISITION" | "ALL";

/** 患者の軸に揃えた 1 つの断面の 2D の結果（backend: RoiFeatureResult.PlaneResult）。作れなかった断面は error に理由。 */
export interface RoiFeaturePlaneResult {
  plane: "AXIAL" | "SAGITTAL" | "CORONAL";
  /** 再スライスした間隔（面内・法線方向とも、mm）。 */
  spacingMm: number | null;
  section?: RoiFeatureSection | null;
  slices?: RoiFeatureSlices | null;
  error?: string | null;
}

/** 表の 1 行（backend: RoiFeatureResult.Row）。 */
export interface RoiFeatureRow {
  /** RadiomicsJ の結果表の列名（例 `IntensityBasedStatistical_Kurtosis`）。 */
  column: string;
  family: string;
  feature: string;
  /** IBSI の識別子。IBSI 外は null。 */
  ibsi: string | null;
  /** NaN は null で届く。 */
  value: number | null;
  /** 注記の符号（`EXCESS_KURTOSIS`・`LOG2_DISCRETISED`・`NON_IBSI`）。 */
  notes: string[];
}

/** 抽出のときに効いていた離散化（backend: RoiFeatureResult.Discretisation）。 */
export interface RoiFeatureDiscretisation {
  fixedBinNumber: boolean;
  nBins: number;
  binWidth: number;
  ivhMode: number;
  ivhBinCount: number;
  ivhBinWidth: number;
}

/** 位置だけがずれたマスクをそろえ直して計算した量（backend: MaskShift）。右・下が正。 */
export interface MaskShift {
  right: number;
  down: number;
  rightMm: number;
  downMm: number;
}

export interface RoiFeatureResult {
  radiomicsjVersion: string | null;
  /** ISO 8601。キャッシュから返ったときは最初に計算した日時。 */
  computedAt: string;
  fromCache: boolean;
  label: number;
  rows: RoiFeatureRow[];
  discretisation: RoiFeatureDiscretisation;
  provenance: RoiFeatureProvenance;
  /** 計算に実際に使った設定（RadiomicsJ の .properties、正規化済み）。書き出すときは一字も変えない。 */
  settingsProperties: string;
  /** ROI の大きさと小さい ROI の警告（返すたびに今の環境設定で判定し直す）。 */
  roiSize: RoiFeatureRoiSize;
  /** 元画像が非可逆圧縮（特徴量は圧縮の影響を受ける）。 */
  lossyCompressed: boolean;
  /** 最大断面 2D。単位に MAX_SECTION_2D を選んだときだけ。 */
  section?: RoiFeatureSection | null;
  /** スライス別 2D。単位に SLICES_2D を選んだときだけ。 */
  slices?: RoiFeatureSlices | null;
  /** 全断面（planes=ALL）のとき、取得面に加えた Axial・Sagittal・Coronal の 2D の結果。 */
  planeResults?: RoiFeaturePlaneResult[] | null;
  /** 空間スケールごとの結果（scalesMm を指定したときだけ）。この結果自体は先頭のスケールのもの。 */
  scales?: RoiFeatureScaleEntry[] | null;
}

/** 空間スケール 1 つぶん（backend: RoiFeatureResult.ScaleEntry）。σ は換算後（mm）。r=0 は σ が null。 */
export interface RoiFeatureScaleEntry {
  /** 換算後の半径 r（mm）。 */
  scaleMm: number;
  sigma3dMm: number | null;
  sigma2dMm: number | null;
  conversion: string;
  coefficient: number | null;
  /** 指定された書き方（radius_mm・width_px）と値。 */
  inputNotation: "radius_mm" | "width_px";
  inputValue: number;
  /** 幅（画素）を r に直した画素間隔（mm。幅のときだけ）。 */
  pixelSpacingMm: number | null;
  /** 名札（旧フィルタ値など。無ければ null）。 */
  legacyLabel: string | null;
  result: RoiFeatureResult;
}

/** 2D の計算の記録（実際に使った設定 BOOL_force2D=1 を含む。3D とはハッシュが違う）。 */
export interface RoiFeatureRecord2d {
  computedAt: string;
  discretisation: RoiFeatureDiscretisation;
  provenance: RoiFeatureProvenance;
  settingsProperties: string;
  /** 断面の名前（AXIAL・SAGITTAL・CORONAL。IOP の法線に最も近い患者軸）。古い記録は無い。 */
  plane?: string | null;
  /** 法線がその患者軸からなす角（度）。0 なら軸に揃っている。古い記録は無い。 */
  tiltDeg?: number | null;
}

export interface RoiFeatureSection {
  fromCache: boolean;
  /** 患者座標の法線方向の位置（mm）。 */
  positionMm: number;
  areaMm2: number;
  pixels: number;
  rows: RoiFeatureRow[];
  record: RoiFeatureRecord2d;
  roiSize: RoiFeatureRoiSize | null;
}

export interface RoiFeatureSliceRow {
  positionMm: number;
  pixels: number;
  areaMm2: number;
  rows: RoiFeatureRow[];
}

export interface RoiFeatureSliceFailure {
  positionMm: number;
  reason: string;
}

export interface RoiFeatureSlices {
  fromCache: boolean;
  rows: RoiFeatureSliceRow[];
  failures: RoiFeatureSliceFailure[];
  /** 列ごとの単純平均。 */
  mean: RoiFeatureRow[];
  /** 列ごとの、強度マスクの画素数で重み付けした平均。 */
  pixelWeightedMean: RoiFeatureRow[];
  /** 列ごとに集約に使ったスライス数。 */
  slicesUsed: Record<string, number>;
  foregroundSlices: number;
  record: RoiFeatureRecord2d;
  smallRoiWarnPixels: number | null;
  smallRoiPositionsMm: number[];
}

/** ボクセル数は RadiomicsJ の Diagnostics の値。 */
export interface RoiFeatureRoiSize {
  /** 読み込んだマスク（リサンプリング・再セグメントの前）。 */
  initialVoxels: number | null;
  /** 強度・テクスチャ特徴を計算したボクセル数（リサンプリング・範囲フィルタ・外れ値除去の後）。 */
  intensityVoxels: number | null;
  /** 形態特徴のマスク（リサンプリング後・再セグメントしない）。 */
  morphVoxels: number | null;
  /** morphVoxels × 計算格子のボクセル体積（mm³）。 */
  volumeMm3: number | null;
  /** 環境設定の基準値。未設定なら null。 */
  smallRoiWarnVoxels: number | null;
  /** intensityVoxels < 基準値。未設定なら null。 */
  smallRoi: boolean | null;
}

/** 版と設定の記録（CSV の Provenance_* 列）。 */
export interface RoiFeatureProvenance {
  graphyNextVersion: string;
  radiomicsjVersion: string | null;
  /** ISO 8601。キャッシュから返したときも最初に計算した時刻。 */
  extractedAt: string;
  /** settingsProperties の UTF-8 の SHA-256（16 進）。 */
  settingsSha256: string;
  /** 計算に使った値の単位（HU・SUVbw・SUVlbm・SUVbsa・BQML（未校正）・SUV（元の値））。単位が分からないときは空。古い記録は無い。 */
  valueUnit?: string | null;
  /** 校正の記録（種類;scale=係数;警告）。校正しなかったときは空。古い記録は無い。 */
  calibration?: string | null;
  /** PET を、明示して校正せずに（Bq/mL のまま）計算した。 */
  uncalibratedPet?: boolean;
  /** 値の種類（discrete・continuous・arbitrary）。分類しなかった（従来）ときは無い。 */
  valueKind?: string | null;
  /** 値の種類の判定の根拠（例 `RescaleType=HU;ImageType=ORIGINAL;rescale=integer`）。 */
  valueKindBasis?: string | null;
  /** 値の種類・画素間隔の記録の旗（VALUEKIND_OVERRIDDEN・IVH_BINWIDTH_UNSET・ROUNDING_IGNORED・IVH_SETTING_EXPLICIT・UNCALIBRATED_SPACING）。 */
  recordFlags?: string[];
  maskShifts?: MaskShift[] | null;
}

export type RoiFeatureJobState = "QUEUED" | "LOADING" | "EXTRACTING" | "DONE" | "FAILED" | "CANCELLED";

/** ROI 特徴量表のジョブの状態（backend: RoiFeatureJobService.Status）。 */
export interface RoiFeatureJobStatus {
  jobId: string;
  state: RoiFeatureJobState;
  elapsedMs: number;
  result?: RoiFeatureResult | null;
  error?: string | null;
  /** スライス別 2D の進み（その単位を選ばなかったときは 0 / 0）。 */
  sliceDone?: number;
  sliceTotal?: number;
  /** 空間スケールの進み（スケールを選ばなかったときは 0 / 0）。scaleDone は終えた数、scaleMm は今の半径。 */
  scaleDone?: number;
  scaleTotal?: number;
  scaleMm?: number;
}

export const submitRoiFeatureJob = (req: RoiFeatureRequest) =>
  httpSend<RoiFeatureJobStatus>("/api/radiomics/features/jobs", "POST", req);

/** RadiomicsJ の設定キーの一覧と既定値（一括抽出・ROI 特徴量の「詳細設定」の入力検査用）。 */
export const getRoiFeatureSettingsSchema = () =>
  httpGet<{ key: string; type: "boolean" | "int" | "long" | "double" | "array" | "string"; defaultValue: string | null }[]>(
    "/api/radiomics/features/settings-schema");

export const getRoiFeatureJob = (jobId: string) =>
  httpGet<RoiFeatureJobStatus>(`/api/radiomics/features/jobs/${encodeURIComponent(jobId)}`);

/** ROI の最大断面（backend: MaxSectionService）。位置は患者座標の法線方向 mm。frame は非モザイクで -1。 */
export interface MaxSectionSlice {
  sopInstanceUid: string;
  frame: number;
  positionMm: number;
  pixels: number;
  areaMm2: number;
}
export interface MaxSectionResult {
  best: MaxSectionSlice;
  /** 最大と同面積のスライスすべて（best を含む）。 */
  ties: MaxSectionSlice[];
  totalSlices: number;
  pixelAreaMm2: number;
  maskShifts?: MaskShift[] | null;
}
export interface MaxSectionRequest {
  studyInstanceUid: string;
  sourceSeriesUid: string;
  maskSeriesUid: string;
  maskChannel: number;
  channel: number;
  timePoint: number;
  label: number;
}
export const fetchMaxSection = (req: MaxSectionRequest) =>
  httpSend<MaxSectionResult>("/api/radiomics/features/max-section", "POST", req);

/** 取り消しは結果を返さなくするだけ。計算は最後まで走り、結果はキャッシュに入る。 */
export const cancelRoiFeatureJob = (jobId: string) =>
  httpSend<RoiFeatureJobStatus>(`/api/radiomics/features/jobs/${encodeURIComponent(jobId)}`, "DELETE");

// ---- IBSI 照合（backend: IbsiCheckService。standalone のみ）----
/** この PC でデジタルファントムの照合を実行する。同じ版で実行済みなら覚えた結果（refresh で再実行）。 */
export const fetchIbsiCheck = (refresh = false) =>
  httpGet<IbsiCheckResult>(`/api/radiomics/ibsi-check${refresh ? "?refresh=true" : ""}`);

/** RadiomicsJ のリリース時の記録（CT ファントム 構成 C・D。この PC では実行していない値）。 */
export const fetchIbsiRecords = () => httpGet<IbsiReport[]>("/api/radiomics/ibsi-check/records");

// ── NIfTI の書き出し（backend は `POST /api/nifti/export`）──────────────────

/** NIfTI の書き出しを backend が断った。`reason` は理由コード（`volume-sheared` など）、`status` は HTTP。 */
export class NiftiExportRefused extends Error {
  constructor(
    readonly reason: string,
    readonly status: number,
  ) {
    super(reason);
    this.name = "NiftiExportRefused";
  }
}

/**
 * 1 シリーズを NIfTI-1（.nii.gz・float32）として書き出す。断られたら（4xx・501）{@link NiftiExportRefused}。
 * 本文は backend が**流し始める前**に断る契約なので、200 の本文は必ずファイルの全体。
 */
export async function exportSeriesNifti(studyUid: string, seriesUid: string): Promise<{ blob: Blob; slices: number | null }> {
  const res = await fetch(`${apiBase()}/api/nifti/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ studyUid, seriesUid }),
  });
  if (!res.ok) throw new NiftiExportRefused(await extractErrorMessage(res), res.status);
  const n = Number(res.headers.get("X-Graphy-Slices"));
  return { blob: await res.blob(), slices: Number.isFinite(n) && n > 0 ? n : null };
}

/** web ジョブの状態を見に行く間隔（ms）。 */
const NIFTI_JOB_POLL_MS = 1000;

/**
 * web: 1 シリーズの NIfTI をジョブで書き出す（PM-IO-901 段 2b）。PACS から 1 枚ずつ取るので時間がかかり、
 * 途中の失敗で半端なファイルを渡さないため、投入 → 状態の確認 → 受け取りの 3 段にする。
 *
 * <p>断られたら（投入の 4xx・501、ジョブの FAILED）{@link NiftiExportRefused}（理由コードは standalone と同じ）。
 * {@code signal} が中止されたらジョブを DELETE して AbortError を投げる。受け取れるのは 1 回だけ。
 * 書き込み系は web では {@code X-Graphy-Request} を要求する（`WebWriteGuardFilter`）。
 */
export async function exportSeriesNiftiWeb(
  studyUid: string,
  seriesUid: string,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<{ blob: Blob; slices: number | null }> {
  const base = `${apiBase()}/api/nifti`;
  const post = await fetch(`${base}/export-job`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Graphy-Request": "1" },
    body: JSON.stringify({ studyUid, seriesUid }),
    signal,
  });
  if (!post.ok) throw new NiftiExportRefused(await extractErrorMessage(post), post.status);
  const { jobId } = (await post.json()) as { jobId: string };
  const jobUrl = `${apiBase()}/api/anonymizer/jobs/${encodeURIComponent(jobId)}`;
  const cancel = async () => {
    try {
      await fetch(jobUrl, { method: "DELETE", headers: { "X-Graphy-Request": "1" } });
    } catch {
      // 中止の通知が届かなくても、ジョブは期限（ttl）で消える
    }
  };
  for (;;) {
    if (signal?.aborted) {
      await cancel();
      throw new DOMException("aborted", "AbortError");
    }
    const res = await fetch(jobUrl, { method: "GET", signal });
    if (!res.ok) throw new NiftiExportRefused(await extractErrorMessage(res), res.status);
    const st = (await res.json()) as AnonJobStatus & { reason?: string | null; slices?: number };
    if (st.state === "DONE") {
      const file = await fetch(`${base}/export-job/${encodeURIComponent(jobId)}/file`, { method: "GET", signal });
      if (!file.ok) throw new NiftiExportRefused(await extractErrorMessage(file), file.status);
      const n = Number(file.headers.get("X-Graphy-Slices"));
      return { blob: await file.blob(), slices: Number.isFinite(n) && n > 0 ? n : null };
    }
    if (st.state === "FAILED") throw new NiftiExportRefused(st.reason ?? "web-job-failed", 422);
    if (st.state === "CANCELLED") throw new DOMException("cancelled", "AbortError");
    if (st.total > 0) onProgress?.(st.processed, st.total);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, NIFTI_JOB_POLL_MS);
      signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true }); // 次の周回で中止を処理する
    });
  }
}
