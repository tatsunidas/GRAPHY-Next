/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 2D Viewer のコマンドレジストリ（グローバル）。
 *
 * 各 base `Viewer2D`（SliderView）が `tileId` をキーに命令ハンドラを登録し、
 * 画面の `Viewer2DToolbar` / `Viewer2DMenuBar` が対象タイル群（選択 or 全）へコマンドを送出する。
 * Viewer2D 内部の命令的操作（Fit/回転/Invert/LUT…）を外から起動するための薄い仲介。
 * referenceLines/sliceSync と同じモジュールレベル・レジストリ方式。
 */
import type { BrushBounds } from "./brushSize";
import type { PluginAlgorithm } from "../plugins/pluginTypes";
import type { ToneState } from "./tileTone";
import type { PresentationDisplay } from "./xaPresentationApply";
import type { ToneChoice, ToneRender } from "./toneCurve";
import type { WindowOrigin } from "./windowSource";
import type { LutRoi2dContext } from "./lutRoiHistogram";
import type { MaskReplaceContext } from "./maskReplaceSource";
import type { RoiOperand } from "./roiBooleanOps";
import type { RoiWorldEntry, TransferFailure } from "./roiTransfer";
import { useSyncExternalStore } from "react";
import type { PluginAnalysisInput } from "../report/analysisResults";
import type { VisibleRegion } from "./visibleRegion";
import type {
  AngioPresentationRequest,
  LutData,
  Qca3dSrRequest,
  QcaSrRequest,
  QlvSrRequest,
} from "../api";
import type { XaFpsSource } from "./xaCineTiming";
import type { XaViewGeometry } from "./xaGeometry";
import type { XaGeometryMissing } from "./xaViewGeometryProvider";
import type { PluginSegment, PluginSegmentMask } from "./segmentMask";
import type { UserLut } from "./lutProfile";

/**
 * タイル 1 枚が「いま何を表示しているか」（プラグイン host API の H1・fw/plugin-architecture.md §7）。
 *
 * <p>`tileId` は付与しない: レジストリのキー＝tileId なので、問い合わせた側が知っている。
 */
export interface ViewerTargetInfo {
  /**
   * 同一患者の判定キー（PatientID → 無ければ PatientName → 無ければ StudyInstanceUID）。
   * 本体が ROI を永続化するときの鍵と**同じ値**。
   *
   * <p>時系列のプラグインが「患者単位の記録」を持つのに要る。スタディ UID を鍵にすると、
   * 同じ患者の別スタディを開いたときに記録を見失う。
   */
  patientKey: string;
  studyUid: string;
  /**
   * スタディの検査日（ISO `YYYY-MM-DD`）。DICOM の StudyDate から解決する。
   * 解釈できない・存在しないなら `null`（**怪しい日付を通さない**）。
   *
   * <p>時系列の評価（RECIST の BOR は「ベースラインから何週」「確認まで何日」で結論が変わる）に要る。
   */
  studyDate: string | null;
  seriesUid: string;
  /** 画面に出ているシリーズ名（"3: AXIAL CT" 等）。 */
  seriesLabel: string;
  /**
   * 表示中スライスの imageId。
   * ⚠ **動画タイル（`kind === "video"`）は cornerstone の像を持たないので空文字**。
   * 動画でも使える識別子が要るなら `sopInstanceUid` を見ること。
   */
  imageId: string;
  /**
   * 表示中インスタンスの SOP Instance UID。解決できなければ null。
   *
   * <p>🔑 **これが無いと、プラグインは `imageId` を正規表現で削って UID を作る**しかない
   * （UVS プラグインが実際にそうしていた）。動画タイルには imageId が無いので、その手は
   * そもそも通らない。H1 の穴として記録されていたものをここで塞ぐ。
   */
  sopInstanceUid: string | null;
  /**
   * 本体 REST の基点（例 `http://localhost:18090`）。
   *
   * <p>🔑 **JAR 面のプラグインは自分の backend のポートを知らない**（`run()` に渡るのは要求本文
   * だけ）。フロントが渡すしかないので、対象の一部として出す。
   */
  apiBase: string;
  /**
   * この対象がどの表示器に出ているか。`"image"` = 2D ビューア、`"video"` = 動画再生器。
   * 🔴 プラグインは**これを見て分岐する**——動画は imageId も画素取得（H3）も無い。
   */
  kind: "image" | "video";
  /** 表示中スライス（Z）の 0 始まり index と、そのスタックの総数。 */
  sliceIndex: number;
  sliceCount: number;
  /** ZCT モデルのチャンネル / 時相（多次元でないシリーズは 0）。 */
  c: number;
  t: number;
  /** チャンネル数・時相数（多次元でないシリーズは 1）。`tLabel` は表示中の時相の名前（連結したシリーズ名など）。 */
  cCount?: number;
  tCount?: number;
  tLabel?: string;
  modality: string;
}

/**
 * タイル 1 枚の表示状態（プラグイン host API の H2）。
 *
 * <p>W/L は**モダリティ値空間**（CT なら HU、SUV 校正済み PET なら Bq/mL）。表示単位は `unit`。
 */
export interface ViewerViewState {
  windowCenter: number;
  windowWidth: number;
  /** この窓を誰が決めたか（DICOM・自動・手動・同期・プラグイン）。動画のように持たない表示では無い。 */
  windowSource?: WindowOrigin;
  /** 当たっている階調関数（線形・SIGMOID・DICOM の VOI LUT の表）。2D の画像タイルだけ。 */
  voiFunction?: "LINEAR" | "SIGMOID" | "VOI_LUT";
  /** 校正済み画素値の単位（RescaleType、無ければ CT のみ "HU"、それ以外は ""）。 */
  unit: string;
  /**
   * 適用中の LUT 名（LUT ダイアログの名前。例 `"10_Percent"`）。グレースケール（未適用）なら null。
   * 本体の内部登録名 `graphy-lut-…` / `graphy-gray` は出さない。
   */
  colormap: string | null;
  invert: boolean;
  flipH: boolean;
  flipV: boolean;
  /** 度。 */
  rotation: number;
  /** Fit を 1.0 とした相対倍率。 */
  zoom: number;
  /** 既定（画像が中央）からのオフセット（world mm）。 */
  pan: [number, number];
  /**
   * **画面に見えている画像上の範囲**（画像画素座標, 0 origin）。算出できなければ null。
   *
   * <p>`rotation` / `zoom` / `pan` / `flipH` / `flipV` / Fit 倍率が**すべてここに畳み込まれている**。
   * プラグインが同じものを再計算しようとすると、world 座標の原点（IPP）や Fit の規約を
   * 本体の外で復元することになり、**幾何を持たない XA で破綻する**（`roiRead.ts` の注記）。
   * そこで本体が出して渡す。
   *
   * <p>画像の外側（Fit のときの黒帯）は**切り落としてある**ので、無操作なら画像の外形と一致する。
   */
  visibleRegion: VisibleRegion | null;
}

/** `getPixelData` の任意指定。 */
export interface ViewerPixelDataOptions {
  /**
   * 読み出すスライス（Z）の 0 始まり index。既定は表示中スライス。
   * **範囲外は拒否（null）**＝黙って別のスライスを返さない。
   */
  sliceIndex?: number;
}

/**
 * タイル 1 枚の画素（プラグイン host API の H3）。
 *
 * <p>値は **`pixelCalibration.readModalitySlice()` 経由のモダリティ値**（CT なら HU、
 * SUV 校正済み PET なら SUV）。カラー（RGB）画像は輝度（ITU-R BT.601）で `unit="raw"`。
 * 表示 W/L は掛かっていない（8bit の見た目ではなく定量値）。
 */
export interface ViewerPixelData {
  imageId: string;
  /** 実際に読み出したスライスの index（要求を省略したときは表示中スライス）。 */
  sliceIndex: number;
  /** 行数（height）・列数（width）。`data.length === rows * cols`。 */
  rows: number;
  cols: number;
  /** row-major。`data[y * cols + x]`。 */
  data: Float32Array;
  /** 値の単位（"HU" / "SUVbw" / "" / カラーは "raw"）。 */
  unit: string;
  /**
   * 画素間隔 [列方向(x), 行方向(y), スライス方向(z)] mm。不明な軸は null。
   *
   * <p>z は**スライス間隔**（IPP の差 → SpacingBetweenSlices → SliceThickness の順に導出）。
   * ギャップのある収集では**スライス厚と一致しない**ので、厚さが要る用途では
   * `sliceThickness` を使う。
   */
  spacing: [number | null, number | null, number | null];
  /**
   * DICOM SliceThickness (0018,0050) mm。無ければ null（**間隔で代用しない**）。
   *
   * <p>間隔（`spacing[2]`）とは別物として渡す。RECIST 1.1 の「測定可能病変の最小サイズは
   * スライス厚 >5mm ならその 2 倍」のように、**規約が厚さを指している**用途があり、
   * ギャップのある収集で間隔を厚さの代わりに使うと基準が変わってしまう。
   */
  sliceThickness: number | null;
  /**
   * このスライスの**患者座標の位置**（ImagePositionPatient・LPS mm）。無ければ null。
   *
   * <p>🔴 **`sliceIndex`（タイルの表示順）と、`loadVolume`（H10）が返すボリュームの z 添字は、同じとは限らない。**
   * ボリュームは法線方向の位置の**昇順**に並べるが、タイルは本体のレイアウト順（NM 多フレームのように
   * `SpacingBetweenSlices` が負なら**位置が減る順**）で並ぶ。実データ（MRTDosimetry）では完全な逆順だった。
   * 2 つを突き合わせるときは、この `ipp` と `loadVolume` の `ipp`・`sliceStep` から**位置で**対応づける
   * （添字をそのまま使わない）。
   */
  ipp: [number, number, number] | null;
}

/**
 * 計測レポート（DICOM SR）の保存要求（プラグイン host API の H9）。
 *
 * <p><b>DICOM はプラグインに書かせない</b>。「何を測ったか」だけを渡し、SR の構造は本体（backend）
 * が組み立てる。計測グループは**病変 1 つ**に対応し、時系列で同じ病変を結ぶ `trackingId` を必ず持つ。
 */
export interface ViewerSrRequest {
  /** 結果を AI などで計算したときの来歴（次の版以降）。 */
  algorithm?: PluginAlgorithm;
  /** 内容がどの検査についてのものか。指定すると、保存先のタイルの検査と違えば保存しない。 */
  studyInstanceUid?: string;
  /** シリーズ説明（一覧に出る。プラグイン由来なら `[Plugin] ` が前置される）。 */
  seriesDescription?: string;
  /** 文書タイトル（自由文）。 */
  documentTitle?: string;
  /** 観測者名（読影医）。省略可。 */
  observerName?: string;
  /** 計測グループ（病変ごと）。 */
  groups: ViewerSrMeasurementGroup[];
  /** 所見テキスト（経時判定のまとめ等。画像参照を持たない）。 */
  findings?: { label: string; text: string }[];
}

/**
 * PDF の文書を DICOM（Encapsulated PDF）として保存する要求。
 *
 * <p>患者・検査の属性は渡せない。本体が表示中の検査から引き継ぐ。
 */
export interface ViewerPdfDocumentRequest {
  /**
   * 文書がどの検査についてのものか。保存先のタイルの検査と違えば保存しない
   * （文書の中身を作った後に、タイルの表示が別の患者に変わることがある）。
   */
  studyInstanceUid: string;
  /** PDF のバイト列（`host.renderPdf` の戻り値）。32 MiB まで。 */
  pdf: Uint8Array;
  /** 文書タイトル（自由文）。 */
  documentTitle?: string;
  /** シリーズ説明（一覧に出る。プラグイン由来なら `[Plugin] ` が前置される）。 */
  seriesDescription?: string;
}

export interface ViewerSrShape {
  graphicType: "POINT" | "POLYLINE" | "POLYGON" | "ELLIPSE" | "CIRCLE";
  points: number[];
}

export interface ViewerSrMeasurementGroup {
  /** 病変の追跡 ID（人が読む識別子。**必須**）。 */
  trackingId: string;
  /** 追跡 UID。省略時は backend が採番する。 */
  trackingUid?: string;
  /** 所見の説明（"Target lesion" 等）。 */
  findingText?: string;
  /** 計測した画像（省略時は SR に画像参照が入らない）。 */
  seriesInstanceUid?: string;
  sopInstanceUid?: string;
  /** 多フレーム画像の何番目のフレームか（1 始まり）。単一フレーム画像では省く。 */
  frameNumber?: number;
  /** 計測した図形。`points` は画像上の座標の x, y の並び（左上の画素の左上の角が (0,0)）。 */
  shape?: ViewerSrShape;
  /**
   * 計測値。**表にある種別のみ**（未知の種別は backend が拒否する＝黙って落とさない）。
   *
   * <p>`unit` を省略すると種別ごとの既定（UCUM）が入る:
   * 長径/短径 `mm` ／ 体積 `mL` ／ 質量 `g` ／ 吸収線量・BED・EQD2 `Gy` ／
   * 時間積分放射能 `Bq.s` ／ 有効半減期 `h` ／ 面積 `cm2`。平均値・標準偏差は既定が無く `unit` 必須
   * （CT は UCUM の `[hnsf'U]`）。**換算はしない**（値はそのまま入る）。
   *
   * <p>⚠ 線量系の概念は PS3.16 の標準コードを確認できていないため、
   * **私用コーディングスキームで私用と分かる形**で書かれる（誤った標準コードより害が小さい）。
   */
  measurements: {
    type:
      | "longAxis"
      | "shortAxis"
      | "volume"
      | "mass"
      | "absorbedDose"
      | "timeIntegratedActivity"
      | "effectiveHalfLife"
      | "bed"
      | "eqd2"
      // H66 の定量（fw/ct-quant-design.md §6）。meanValue・stdDev は unit 必須（HU / SUV を取り違えない）。meanValue は負も可
      | "area"
      | "meanValue"
      | "stdDev"
      // 汎用の種別。どの量かは `name` で書く。percent・ratio・score は `name` 必須。標準コードは確認できていないので私用スキーム
      | "percent"
      | "ratio"
      | "score"
      | "perimeter"
      | "diameter"
      | "distance"
      | "angle";
    value: number;
    unit?: string;
    /**
     * 量の名前（例 "Ejection fraction"）。SR の NUM の修飾として書かれる。
     * `percent`・`ratio`・`score` は必須（無いと何の値か決まらないので拒否される）。
     * 既定の単位: percent `%` ／ ratio `1` ／ score `{score}` ／ perimeter・diameter・distance `mm` ／ angle `deg`。
     * 負値は percent・distance だけ受ける。
     */
    name?: string;
  }[];
}

/**
 * プラグインが書くアンギオ解析レポート（H37 ／ `fw/angio-design.md` §22.3 の G3）。
 *
 * <p>🔴 **`studyInstanceUid` は受け取らない。** どのスタディに付けるかは**本体が決める**
 * （タイルが表示している検査）。プラグインに指定させると、開いてもいない他患者の検査へ
 * レポートを書けてしまう。同じ理由で、参照する SOP は**開いているタイルの並びの中**に
 * 無ければ拒否する（H10 の「開いているタイルからのみ解決」と同じ考え方）。
 *
 * <p>🔴 **中身は本体の解析ダイアログが出すものと同一**で、書き手も同じ `*SrWriter`。
 * プラグインが渡すのは「何を測ったか」だけで、SR の構造・UID 採番・患者/検査属性の継承は
 * 本体が行う（**DICOM はプラグインに書かせない**＝H4b / H9 と同じ）。
 */
export type ViewerAngioReportRequest =
  | { kind: "qca"; qca: Omit<QcaSrRequest, "studyInstanceUid"> }
  | { kind: "qlv"; qlv: Omit<QlvSrRequest, "studyInstanceUid"> }
  | { kind: "qca3d"; qca3d: Omit<Qca3dSrRequest, "studyInstanceUid"> };

/**
 * プラグインが書く表示状態（GSPS。H38 ／ `fw/angio-design.md` §22.3 の G4）。
 *
 * <p>H37 と同じ制約——**スタディは本体が入れ、参照 SOP が開いている並びに無ければ拒否**する。
 * DSA のマスク・ピクセルシフト・VOI・空間校正・描画を残せる唯一の器なので、
 * 「解析結果を再現できる」ようにするにはこれが要る。
 *
 * <p>⚠️ **読み込み（適用）は本体に残す。** GSPS をビューポートへ当てるのは表示の仕事で、
 * プラグインは当たった結果を H35 / H36 で見れば足りる（校正も DSA も本体が解決した値が来る）。
 */
export type ViewerPresentationStateRequest = Omit<AngioPresentationRequest, "studyInstanceUid">;

export interface ViewerSrResult {
  ok: boolean;
  /** ユーザーが確認ダイアログで拒否した。 */
  cancelled?: boolean;
  seriesInstanceUid?: string;
  sopInstanceUid?: string;
  error?: string;
}

/**
 * プラグインが表示中スライスへ重ねる値マップ（プラグイン host API の H4a）。
 *
 * <p>**画素ではなく値を渡す契約**にしてある: 色付け（window / colormap）は本体側で行うので、
 * プラグインは RGBA を組み立てる必要がなく、本体の LUT 資産をそのまま使える。
 * `NaN` の画素は**透明**になる（マスクや部分的なマップをそのまま渡せる）。
 */
export interface ViewerOverlay {
  /** rows*cols, row-major。`NaN` は透明。 */
  data: Float32Array;
  /** 現在スライスの rows/cols と一致していること（不一致は拒否）。 */
  rows: number;
  cols: number;
  /** 値 → 濃淡の窓。省略時は data の min/max（NaN 以外）で自動。 */
  window?: { center: number; width: number };
  /** 本体の LUT 名（`/api/luts` の名前。例 "10_Percent"）。省略/null はグレースケール。 */
  colormap?: string | null;
  /** 不透明度 0〜1（既定 0.5）。 */
  opacity?: number;
  /** 出所表示に使うラベル（host がプラグイン名を入れる）。 */
  label?: string;
}

/**
 * プラグインが渡すラベルの volume（H65）。格子は `loadVolume` が返したもの（`dims`・`ipp`・`sliceStep`）。
 * 表にある値だけが Mask のセグメントになり、名前は ROI マネージャの札に出る。
 */
export interface ViewerLabelVolume {
  grid: { dims: [number, number, number]; ipp: [number, number, number]; sliceStep: [number, number, number] };
  /** z-major・1 ボクセル 1 値（0 は背景）。 */
  data: Uint8Array | Uint16Array;
  table: Array<{ value: number; label: string; color?: [number, number, number]; description?: string }>;
  /** ROI マネージャに出す Mask の名前（省略時はプラグイン名）。 */
  label?: string;
}

export type ViewerLabelVolumeResult = { ok: true; segmentationId: string; segmentCount: number } | { ok: false; error: string };

/**
 * プラグインの処理結果を派生シリーズとして保存する要求（プラグイン host API の H4b）。
 *
 * <p>**幾何はプラグインに書かせない**: 各フレームは「元シリーズのどのスライスに対応するか」
 * （`sliceIndex`）だけを申告し、IPP / IOP / PixelSpacing / スライス厚は本体が元シリーズから引き継ぐ。
 * プラグインに座標を組ませると、実空間の意味が壊れた派生シリーズを保管庫に作れてしまう。
 */
export interface ViewerDerivedSeriesRequest {
  /** 結果を AI などで計算したときの来歴（次の版以降）。 */
  algorithm?: PluginAlgorithm;
  /** 新シリーズの説明。保存時に本体が `[Plugin] ` 接頭辞を付ける。 */
  seriesDescription: string;
  /** フレーム（1 枚以上）。`rows`/`cols` は全フレーム共通で、元スライスと一致していること。 */
  frames: Array<{
    /** 元シリーズのスライス index（この結果が対応する元スライス）。 */
    sliceIndex: number;
    /** rows*cols, row-major。`NaN` は「データ無し」として値域の最小値で保存される。 */
    data: Float32Array;
  }>;
  rows: number;
  cols: number;
  /** 値の単位（`RescaleType` に入る。例 "HU"）。省略時は元モダリティ由来の既定。 */
  unit?: string;
  /** 派生内容の説明（`DerivationDescription`）。プラグイン id・版は本体が併記する。 */
  derivationDescription?: string;
  /**
   * `NaN`（データ無し）の画素を埋める値。**`data` に `NaN` を含むなら必須**（含まないなら不要）。
   *
   * <p>既定値は用意しない。かつて「有効値の最小値」を既定にしていたが、閾値マスクでは
   * 有効値がすべて閾値以上なので**背景が閾値そのもの**になり（例: ≧300 HU のマスクで背景が 300 HU）、
   * 「何も無い場所」が骨と同程度の値を持つ誤ったシリーズが出来た。何を背景と呼ぶかは
   * プラグインしか知らないので、**明示させて拒否する**方針にした。
   *
   * <p>この値は DICOM の `PixelPaddingValue` としても書かれ、受け取る側が背景を区別できる（本体の W/L や統計は、
   * いまはこの値を除外しない）。CT のマスクなら空気の −1000 が素直。
   */
  background?: number;
  /**
   * DiffusionBValue (0018,9087) として書く b 値（s/mm²、0 以上の有限値）。**省略すると書かない**。
   *
   * <p>元シリーズの b 値は引き継がない（派生画素の b 値を知っているのはプラグインだけ。
   * 例: computed DWI の目標 b 値）。DWI 由来でない出力（ADC など）には付けないこと。
   */
  diffusionBValue?: number;
  /**
   * 保存するシリーズの表示の窓（WindowCenter/Width）。**保存する値（`unit` 換算後の実際の量）での窓**を渡す
   * （例: ADC を mm²/s で保存するなら 0.0015 / 0.003）。**省略すると窓は書かず**、ビューアが値域から決める。
   *
   * <p>窓は `VOILUTFunction = LINEAR_EXACT`（範囲 = 中心 ± 幅/2）として書かれる（DICOM 既定の LINEAR は幅 1 未満で上下が逆転するため）。
   *
   * <p>元シリーズの窓は引き継がない（プラグインの出力は元画像とは別の量で、元の窓だと値域が合わず真っ黒になる）。
   * `width` は 0 より大きい有限値、`center` も有限値であること。
   */
  window?: { center: number; width: number };
}

/** 保存結果。`cancelled` はユーザーが確認ダイアログで拒否した場合。 */
export interface ViewerDerivedSeriesResult {
  ok: boolean;
  cancelled?: boolean;
  seriesInstanceUid?: string;
  instanceCount?: number;
  error?: string;
}

/**
 * ROI 1 件の計測値（プラグイン host API の H5）。**取れない項目は `undefined`**
 * ＝「測っていない」と「0 だった」を区別する（0 で埋めない）。
 *
 * <p>長径・短径が**2 系統ある**のは意図的で、黙って片方を代入しないためである。
 * ユーザーが軸を明示的に引く Bidirectional では `length` / `shortAxis`（＝ユーザーの意図）を、
 * 楕円・矩形・自由曲線では `longAxisMm` / `shortAxisMm`（＝形状から本体が算出）を使う。
 */
export interface ViewerRoiMeasurements {
  /**
   * ツール自身の主計測 (mm)。Length の長さ、Bidirectional の長軸。
   * **画素間隔が無いシリーズでは `undefined`**（Cornerstone は px で計算するため、mm として出さない）。
   */
  length?: number;
  /** Bidirectional の短軸 (mm)。ユーザーが長軸に直交して引いた軸。 */
  shortAxis?: number;
  /**
   * 形状の頂点から本体が算出した最遠 2 点間距離 (mm)＝RECIST の「長径」。
   * 画素間隔が不明なら `undefined`（mm を捏造しない）。算出は `roiRead.computeCalipers()`。
   *
   * <p>**輪郭として意味づけられるツールにだけ出る**（楕円・矩形・自由曲線・Length）。
   * Bidirectional / Angle / Probe では `undefined` になる: Bidirectional は交差する 2 線分で、
   * ハンドル 4 点の最遠距離が**ユーザーが引いた長軸より長くなり得る**ため（短軸を端寄りに引いた場合）。
   * それらのツールでは `length` / `shortAxis` だけが正しい値である。
   */
  longAxisMm?: number;
  /** 上記の長径に**直交**する方向の広がり (mm)＝RECIST の「短径」。全方位の最小幅ではない。 */
  shortAxisMm?: number;
  /** 長径の両端（画素座標）。プラグインが確認表示に使う。 */
  longAxisEnds?: [[number, number], [number, number]];
  /** 閉じた面の輪郭の周囲長 (mm)。 */
  perimeterMm?: number;
  /** 最小幅 (mm)＝輪郭を挟む平行な 2 本の直線の最小の間隔（全方位）。 */
  minWidthMm?: number;
  /** 面積から求めた径 2√(A/π) (mm)。 */
  areaDiameterMm?: number;
  /** 周囲長から求めた径 P/π (mm)。 */
  perimeterDiameterMm?: number;
  /**
   * 面 ROI の面積 (mm²)。**閉多角形（メッシュ）の面積**であって、ラスタ画素数 × 画素面積では
   * ない（両者は境界画素の扱いで数 % ずれる。`fw/roi-stats-design.md` §4.2）。
   * **画素間隔が無いシリーズでは `undefined`**（px² を mm² と偽らない）。
   */
  area?: number;
  /**
   * ROI 内のモダリティ値統計（CT なら HU。表示 W/L は掛かっていない）。
   *
   * <p>🔴 **本体の統計エンジンが出した値**（`viewer/roiStats.ts`）。校正は
   * `pixelCalibration` に一元化されているので、**SUV 校正済みの PET では SUV 値**になる
   * （`unit` も `"SUVbw"` 等になる）。以前は Cornerstone の `cachedStats` を素通ししており、
   * SUV 校正しても Bq/mL のまま流れていた。
   *
   * <p>統計を出せない場合（画素が未ロード・角度など対象外のツール）は
   * **すべて `undefined`**。別経路の値で埋めることはしない
   * ——単位系が黙って混ざる方が有害だから（H35 の「未校正を数値で埋めない」と同じ考え方）。
   */
  mean?: number;
  stdDev?: number;
  min?: number;
  max?: number;
  /**
   * 上記の**統計値**（mean/stdDev/min/max）の単位。取れなければ `undefined`。
   * 長さ・面積の単位ではない（長さは常に mm、面積は mm²）。
   *
   * <p>解決順は **SUV 校正 → RescaleType → モダリティ既定（CT なら "HU"）**。
   * 🔴 **`"raw"` は「校正が無い」という意味**（Rescale も SUV も無い生値）。
   * 定量に使う前に必ず見ること——値だけ見ると HU と区別が付かない。
   */
  unit?: string;
}

/**
 * ROI（計測・幾何注釈）1 件（プラグイン host API の H5）。
 *
 * <p>`roiUid` は ROI の永続化（`roiPersistence`）で**同じ UID のまま読み戻される**。ただし ROI を消して
 * 作り直せば別 UID になる。時系列で同じ病変を追う（RECIST 等）プラグインは、念のため
 * **`sopInstanceUid` ＋ `points`（画素座標）＋プラグイン自身が付けた ID** でも記録すること。
 */
export interface ViewerRoi {
  /** Cornerstone annotation UID。保存した ROI は開き直しても同じ値。消して作り直すと別の値になる。 */
  roiUid: string;
  /** ツール種別（"Length" / "Bidirectional" / "EllipticalROI" / "PlanarFreehandROI" 等）。 */
  tool: string;
  /** ROI マネージャで付けたラベル。未設定なら null。 */
  label: string | null;
  /** 同一患者の判定キー（本体が ROI を永続化する鍵と同じ値）。 */
  patientKey: string;
  /** 出所。利用者が描いたものは `source: "user"`。 */
  provenance: import("./roiProposal").RoiProvenance;
  /** 採否。利用者の ROI は `"user"`。提案は `"proposed"` → 採用で `"accepted"`、形を直すと `"edited"`。 */
  review: import("./roiProposal").RoiReview;
  /** この ROI が乗っている DICOM インスタンスの識別（時系列で ROI を再同定する鍵）。 */
  studyUid: string;
  /** この ROI が属するスタディの検査日（ISO `YYYY-MM-DD`）。不明なら null。 */
  studyDate: string | null;
  seriesUid: string;
  /** 解決できなければ null。ThickSlab 中は注釈を作れないので通常は取れる。 */
  sopInstanceUid: string | null;
  /** 表示スタック内の 0 始まり index。 */
  sliceIndex: number;
  /**
   * ROI の Z スコープ（`roiMaskStore` のメタ）。
   *
   * <p>⚠ `"all"`（全スライス共通の **global ROI**）の場合、本体は `referencedImageId` を
   * 表示スライスへ追従させる（`globalRoiSync.ts`）ため、**`sliceIndex` / `sopInstanceUid` は
   * 「いまユーザーが見ているスライス」を指すだけで、病変の位置ではない**。
   * 計測を時系列で記録する用途（RECIST 等）では `"all"` の ROI を弾くこと。
   * スコープ未登録は null。
   */
  zScope: number | "all" | null;
  /** ZCT モデルのチャンネル / 時相。 */
  c: number;
  t: number;
  /**
   * 頂点（画像画素座標。x=列, y=行。サブピクセル可）。
   *
   * <p>**原点は画素の左上隅**（連続座標）。画素 (i, j) は [i, i+1]×[j, j+1] を占め、中心は (i+0.5, j+0.5)。
   * 幾何（IPP/IOP）の有無によらず同じ。画素値は `getPixelData().data[floor(y)*cols + floor(x)]`
   * （`data` の添字 (x, y) は画素の中心が整数）。長さ・面積・距離だけなら原点には依存しない。
   * 例外: `getViewState().visibleRegion.corners` は画素の**中心**が整数（-0.5〜cols-0.5）。
   */
  points: Array<[number, number]>;
  /**
   * 頂点の**患者 LPS（mm）**（`points` と同じ頂点・同じ順）。位置合わせの結果で別の時点へ写す入力（`projectPoints`・H82）。
   * **幾何（IPP・IOP）の無い画像（XA など）では `undefined`**——そこの world は画素×間隔で患者座標ではないので、
   * LPS のふりをして渡さない。
   */
  verticesLps?: Array<[number, number, number]>;
  /** 面内画素間隔 [列方向(x), 行方向(y)] mm。不明な軸は null。 */
  spacing: [number | null, number | null];
  /** 計測値。 */
  measurements: ViewerRoiMeasurements;
  /** ROI マネージャでの表示 ON/OFF。 */
  visible: boolean;
}

/** 画面（複数タイル）視点での H1 の 1 件。どのタイルの話かが要るので tileId を持つ。 */
export interface ViewerTarget extends ViewerTargetInfo {
  tileId: string;
}

/**
 * 表示中スライスの**空間校正**（プラグイン host API の H35）。
 *
 * <p>🔴 **数値だけでは足りない。** mm/px は `getPixelData().spacing` からも取れるが、
 * それが**実測（カテーテル法）なのか、装置の校正値なのか、幾何近似なのか、未校正なのか**が
 * 分からない。アンギオの設計は「近似には近似と書く」を要求している
 * （`fw/angio-design.md` §7.4）ので、出自を渡さないと**プラグインは正しい注記を書けない**。
 *
 * <p>いまは **XA / XRF でだけ解決する**（`viewer/xaCalibration.ts` の P0〜P7 連鎖）。
 * 他モダリティは `PixelSpacing` をそのまま使う世界で「出自」の概念が無いので **null を返す**
 * ——「校正済み」と嘘をつくより、無いことを伝えるほうがよい。
 */
export interface ViewerSpatialCalibration {
  imageId: string;
  /** 行方向 mm/px。**未校正なら null**（px のまま）。 */
  mmPerPxRow: number | null;
  /** 列方向 mm/px。非等方はそのまま 2 値で渡す（平均して潰さない）。 */
  mmPerPxCol: number | null;
  /** 出自の識別子（`user-catheter` / `dicom-fiducial` / `geometric-sid-sod` / `none` 等）。 */
  source: string;
  confidence: "high" | "medium" | "low" | "none";
  /** 表示の縮退区分。`approximate` なら「近似」と書く義務がある。 */
  tier: "calibrated" | "approximate" | "uncalibrated";
  /** その値が妥当な平面（`fiducial-depth` / `isocenter` / `central-ray` / `detector` / `unknown`）。 */
  plane: string;
  /** 人向けの根拠文字列（そのまま画面に出してよい）。 */
  provenance: string;
  /** 警告の識別子（装置値と 10% 以上ずれている 等）。 */
  warnings: string[];
  /** 未校正のときの検出器面 mm/px（**計測には使わない**。ツールチップ用）。 */
  detectorMmPerPx: number | null;
}

/**
 * XA の表示状態（プラグイン host API の H36）。XA / XRF でなければ null。
 *
 * <p>🔴 **DSA 表示中は画素の意味が変わる。** 差分後は血管が正の大きな値になるので、
 * エッジ検出の向きもプロファイルの意味も反転する。合成 imageId（`graphy-dsa:`）は
 * 元の URL を持たないため、**受け取った側からは見分けられない**（`fw/angio-design.md` §22.3 の G2）。
 */
export interface ViewerXaState {
  imageId: string;
  /** DSA（差分）を表示しているか。 */
  isSubtracted: boolean;
  /** マスクフレーム（0 origin）。差分していなければ空。 */
  maskFrames: number[];
  /** ピクセルシフト [dx, dy]。 */
  shift: [number, number];
  /** 対数変換を掛けているか。 */
  logarithmic: boolean;
  /** `PixelIntensityRelationship (0028,1040)`（LOG / LIN）。読めなければ null。 */
  pixelIntensityRelationship: string | null;
  /** 表示中のフレーム（0 origin）と総数。 */
  frameIndex: number;
  frameCount: number;
}

/** 画面視点での H2。 */
export interface ViewerTileViewState extends ViewerViewState {
  tileId: string;
}

/** 画面視点での H3。 */
export interface ViewerTilePixelData extends ViewerPixelData {
  tileId: string;
}

/** 画面視点での H80。どのタイルのスタックに乗ったセグメントかが要るので tileId を持つ。 */
export interface ViewerTileSegment extends PluginSegment {
  tileId: string;
}

/** 画面視点での H5。どのタイルで読んだ ROI かが要るので tileId を持つ。 */
export interface ViewerTileRoi extends ViewerRoi {
  tileId: string;
}

/** 画面視点での H35。どのタイルの校正かが要る（tileId 省略時は先頭タイルが答える）。 */
export interface ViewerTileSpatialCalibration extends ViewerSpatialCalibration {
  tileId: string;
}

/** 画面視点での H36。 */
/**
 * XA シネの**時間軸**（H40）。XA / XRF でなければ null。
 *
 * <h3>🔴 fps だけを返さない</h3>
 * 「タグから決まったのか、どのタグも無くて既定値に落ちたのか」が分からないと、
 * **フレーム番号を秒に換算してよいかを判断できない**。本体は既定値に落ちたランで
 * TIMI フレームカウントの `TFC30` を出さないと決めている（`fw/angio-design.md` §24.2）。
 * プラグイン（QFR の造影流速）にも同じ判断をさせるため、
 * **生タグ・決定結果・各フレームの開始時刻の 3 つ**を渡す。
 *
 * <p>🔑 決定そのものは `viewer/xaCineTiming.ts` の `resolveXaFps()` に委譲する。
 * **規則を 2 か所に持たない** —— 画面（シネ再生・TIMI）と解析（QFR）で fps が違うと、
 * 目視では気づけない形で時間軸が食い違う。
 */
export interface ViewerXaCine {
  imageId: string;
  /* --- 生の材料（受け取った側が検算できるように） --- */
  numberOfFrames: number;
  /** FrameTime (0018,1063) [ms]。 */
  frameTimeMs: number | null;
  /** FrameTimeVector (0018,1065) [ms]。可変レート収集。 */
  frameTimeVectorMs: number[] | null;
  /** CineRate (0018,0040) [fps]。 */
  cineRate: number | null;
  /** RecommendedDisplayFrameRate (0008,2144) [fps]。 */
  recommendedDisplayFrameRate: number | null;
  /* --- 本体の決定結果 --- */
  fps: number;
  /** 🔴 `"default"` は**測定値ではない**（どのタグからも決まらなかった）。 */
  fpsSource: XaFpsSource;
  /** 各フレームの開始時刻 [ms]（0 起点・長さ = `numberOfFrames`）。 */
  frameStartTimesMs: number[];
  /** フレーム間隔が一様か。false なら「フレーム差 × 1/fps」は実時間と合わない。 */
  uniform: boolean;
}

/** 画面視点での H40。 */
export interface ViewerTileXaCine extends ViewerXaCine {
  tileId: string;
}

/**
 * XA の**投影幾何**（撮影角度・SID・SOD・検出器のピクセル間隔・主点）（プラグイン host API の H41）。
 *
 * <p>2 方向の対応付け・3D 再構成に要る値。読み出しは `viewer/xaViewGeometryProvider.ts` の
 * `readXaViewGeometry()` に委譲する（**幾何の単一入口**）。
 *
 * <p>🔴 **読めないときは `geometry` が null で、理由が `missing` に入る。** 0 や既定値で埋めない
 * （埋めた角度は、もっともらしい線を引く）。`ImagerPixelSpacing` は検出器面の値で、
 * 校正済みの mm/px（`getSpatialCalibration`）とは別物。
 */
export interface ViewerXaGeometry {
  imageId: string;
  /** 読んだフレーム（0 origin）。 */
  frameIndex: number;
  geometry: XaViewGeometry | null;
  missing: XaGeometryMissing | null;
  /** 角度がフレームごとに変わる収集（回転 DSA など）か。 */
  perFrameAngles: boolean;
}

export interface ViewerTileXaGeometry extends ViewerXaGeometry {
  tileId: string;
}

export interface ViewerTileXaState extends ViewerXaState {
  tileId: string;
}

/** `interpolateRois` の結果。 */
export type InterpolateRoisResult =
  | { ok: true; created: number; skippedExisting: number; empty: number; holes: number; duplicateSlices: number; failed: number }
  | { ok: false; reason: "no-keys" | "need-two" | "thick-slab" | "reformat" | "no-geometry" | "no-image" };

/** `getMaskReplaceContext` の結果。 */
export type MaskReplaceContextResult =
  | { ok: true; context: MaskReplaceContext }
  | { ok: false; reason: "not-here" | "thickSlab" | "reformat" };

/** `maskToContours` の結果。`not-here` は、このタイルがその塗りの元画像を表示していない。 */
export type MaskToContoursResult =
  | { ok: true; created: number; slices: number; holes: number; failed: number; uids: string[] }
  | { ok: false; reason: "not-here" | "empty" | "thick-slab" | "reformat" };

/** このタイルに出ている塗りの ROI（segment ごと）。 */
export interface PaintedRoiInfo {
  maskId: string;
  segIndex: number;
  /** ROI マネージャの行と同じ名前。 */
  name: string;
  /** 前景のあるスライスの数（このタイルのスタック上）。 */
  slices: number;
  visible: boolean;
  /** 形の ROI を置けない表示（ThickSlab・断面の組み直し）なら、その理由。 */
  blocked: "thick-slab" | "reformat" | null;
  /**
   * 時相のあるシリーズの塗りの範囲。shared: 全時相で同じ形／each: 時相ごと／single: 1 つの時相だけ。
   * `at` は `slices` と `name` を数えた時相（1 始まり）。
   */
  time?: { scope: "shared" | "each" | "single"; count: number; at: number };
}

/** {@link ViewerCommands.setRangePick} の結果。`empty`: 範囲に値が無い／`unavailable`: この表示では決められない。 */
export type RangePickResult =
  | { ok: true; center: number; width: number }
  | { ok: false; reason: "empty" | "unavailable" };

/** {@link ViewerCommands.placeRoiByWorld} の結果。 */
export type PlaceRoiByWorldResult =
  | { ok: true; uid: string; sliceIndex: number; sliceCount: number; distMm: number }
  | { ok: false; reason: TransferFailure | "blocked" | "noViewport" };

export interface ViewerCommands {
  fit(): void;
  reset(): void;
  rotate90(): void;
  flipH(): void;
  flipV(): void;
  /** 階調反転トグル（カラー画像では no-op）。 */
  invert(): void;
  /** LUT 適用（null でグレースケールに戻す）。 */
  applyLut(lut: LutData | null): void;
  /**
   * 自作 LUT（階調カーブ＋色帯）の適用。lut は絶対値（相対値は呼び出し側で range に合わせて換算済み）。
   * range は LUT の横軸の範囲（校正輝度）で、W/L もこの範囲に合わせる。
   */
  applyUserLut(lut: UserLut, range: { lo: number; hi: number }): void;
  /** いま適用中の自作 LUT と範囲（無ければ null。通常の LUT・グレースケールに戻すと null）。詳細設定を開き直したときの初期値に使う。 */
  getUserLut(): { lut: UserLut; range: { lo: number; hi: number } } | null;
  /** 現在適用中の LUT データ（未適用/グレースケールは null）。Fusion への LUT 引き継ぎ用。 */
  getLutData(): LutData | null;
  /** W/L プリセット適用（windowCenter / windowWidth、モダリティ値=HU 等）。 */
  /** `origin` は窓の出自（既定は利用者の操作）。 */
  setWindowLevel(center: number, width: number, origin?: WindowOrigin): void;
  /** DICOM 既定ウィンドウ（WindowCenter/Width）に戻す。 */
  resetWindow(): void;
  /**
   * W/L プリセットを当てる。PT を指定したプリセットの値は、SUV 校正済みの画像では SUV
   * （画面の W/L と同じ単位）。それ以外は {@link setWindowLevel} と同じモダリティ値。
   */
  applyWlPreset(preset: { center: number; width: number; modality: string }): void;
  /** 表示中の画像の DICOM の窓の n 番目（0 始まり）を当てる。無ければ何もしない。 */
  applyDicomWindow(index: number): void;
  /**
   * 「範囲から自動」。画像の上でドラッグした範囲の窓（モダリティ値）を `onPick` に返す。null で中止。
   */
  setRangePick(onPick: ((result: RangePickResult) => void) | null): void;
  /** 階調関数の選択と、当たっている階調。取得不能なら null。 */
  /**
   * 表示状態ファイルの指定（窓・階調・反転・回転・左右反転）をこのタイルに当てる。反転と向きは書かれた値にする。
   * 画像の読み込み中なら、読み込みの後に当てる。
   */
  applyPresentationState(display: PresentationDisplay): void;
  getToneState(): ToneState | null;
  /** 階調関数を選ぶ（保存しない）。 */
  setToneChoice(choice: ToneChoice): void;
  /** 画素に焼き込むときの階調。線形なら null。 */
  getToneRender(): ToneRender | null;
  /** 現在の表示 VOI（モダリティ値=HU 等の中心/幅）と対象 imageId を返す。取得不能なら null。 */
  getWindowState(): { imageId: string; center: number; width: number; source?: WindowOrigin } | null;
  /** SUV 校正ダイアログ用のコンテキスト（表示中 imageId・SeriesUID・モダリティ）。取得不能なら null。 */
  getSuvContext(): { imageId: string; seriesUid: string; modality: string } | null;
  /** いま表示しているスタディ/シリーズ/スライス。プラグイン host API の H1。取得不能なら null。 */
  getTargetInfo(): ViewerTargetInfo | null;
  /** いまの表示状態（W/L・LUT・反転・affine）。プラグイン host API の H2。取得不能なら null。 */
  getViewState(): ViewerViewState | null;
  /**
   * 表示中スライスの空間校正と**その出自**（H35）。XA / XRF 以外は null。
   * 読み出しは `viewer/xaCalibrationProvider.ts` に委譲する（校正の単一入口）。
   */
  getSpatialCalibration(): ViewerSpatialCalibration | null;
  /** XA の表示状態（DSA・フレーム軸）（H36）。XA / XRF でなければ null。 */
  getXaState(): ViewerXaState | null;
  /**
   * XA シネの時間軸（H40）。XA / XRF でなければ null。
   * 読み出しは `viewer/xaCine.ts` の `readXaCineSource()` と
   * `viewer/xaCineTiming.ts` の `resolveXaFps()` に委譲する（**規則の単一入口**）。
   */
  getXaCine(): ViewerXaCine | null;
  /**
   * XA の投影幾何（H41）。XA / XRF でなければ null。
   * 読み出しは `viewer/xaViewGeometryProvider.ts` に委譲する。
   */
  getXaGeometry(): ViewerXaGeometry | null;
  /**
   * スライス 1 枚の校正済み画素。プラグイン host API の H3。取得不能・範囲外なら null。
   * 読み出しは `pixelCalibration.readModalitySlice()` に委譲する（校正の単一入口）。
   */
  getPixelData(opts?: ViewerPixelDataOptions): Promise<ViewerPixelData | null>;
  /**
   * いま表示しているスタックの imageId を **z 昇順**で返す（プラグイン host API の H31 用）。
   *
   * <p>重畳（H4a）・派生シリーズ保存（H4b）・貸したビューポート（H31）は、いずれも
   * **このスタックのスライス番号**で位置を決める。幾何やメタデータを別の並びから引くと
   * 「ずれた絵」ではなく**「もっともらしいが別スライスの絵」**になり、見て気付けない。
   * 3 者が同じ 1 本の並びを参照するための入口である。
   */
  getStackImageIds(): string[];
  /** LUT のヒストグラムの「ROI 内のみ」が読む、いまの表示。ROI を扱わないタイルは null。 */
  getLutRoiContext(): LutRoi2dContext | null;
  /**
   * 値マップを表示中スライスへ重ねる（H4a）。rows/cols が現在スライスと不一致なら false。
   * 表示中スライスに紐付き、他スライスでは自動的に隠れる（戻ると再表示）。
   */
  showOverlay(overlay: ViewerOverlay): boolean;
  /** オーバーレイを消す（無ければ何もしない）。 */
  clearOverlay(): void;
  /** ラベルの volume を表示中スタックの Mask として読み込む（H65。ROI マネージャに出る）。 */
  importLabelVolume(req: ViewerLabelVolume, label: string): Promise<ViewerLabelVolumeResult>;
  /**
   * 保存要求が通るか検証する（H4b）。エラー理由の文字列、問題なければ null。
   * **同意を求める前**に画面側が呼ぶ（通らない要求で確認ダイアログを見せないため）。
   */
  validateDerivedSeries(req: ViewerDerivedSeriesRequest): string | null;
  /**
   * 処理結果を派生シリーズとして保存する（H4b）。**確認は画面側で取ってからここへ来る**
   * （このメソッド自身は同意を取らない）。幾何は元シリーズから引き継ぐ。
   */
  saveDerivedSeries(
    req: ViewerDerivedSeriesRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<ViewerDerivedSeriesResult>;
  /**
   * 計測レポート（DICOM SR）として保存する（H9）。**確認は画面側で取ってからここへ来る**。
   *
   * <p>DICOM の構造・UID 採番・患者/検査属性の引き継ぎは backend が行う。ここは
   * 「どのスタディに付けるか」だけを補って中継する。
   */
  saveStructuredReport(
    req: ViewerSrRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<ViewerSrResult>;
  /** PDF の文書を Encapsulated PDF として保存する。**確認は画面側で取ってからここへ来る**。 */
  saveEncapsulatedPdf(
    req: ViewerPdfDocumentRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<ViewerSrResult>;
  /**
   * アンギオ解析の結果を **本体と同じ SR** として保存する（H37）。
   * スタディは表示中のものを本体が入れ、参照 SOP がその並びに無ければ拒否する。
   */
  saveAngioReport(
    req: ViewerAngioReportRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<ViewerSrResult>;
  /**
   * 表示状態（XA GSPS）を **本体と同じ器** で保存する（H38）。
   * スタディは本体が入れ、参照 SOP がその並びに無ければ拒否する。
   */
  savePresentationState(
    req: ViewerPresentationStateRequest,
    producer: { id: string; name: string; version: string },
  ): Promise<ViewerSrResult>;
  /**
   * 解析結果を**レポートへ差し込める形で登録する**（H39）。DICOM は書かない。
   * スタディ / シリーズ・id の名前空間・出自・研究用の注記は本体が入れる。
   */
  publishAnalysisResult(
    input: PluginAnalysisInput,
    producer: { id: string; name: string; version: string },
  ): { ok: boolean; error?: string };
  /** 左ドラッグに割り当てる操作/計測/ブラシツールを切替（toolName は Cornerstone のツール名 or 消しゴム id）。 */
  setActiveTool(toolName: string): void;
  /**
   * ROI を選択状態にする（`null` で選択解除）。**ハイライトの実体は Cornerstone の選択**。
   *
   * <p>プラグインの結果一覧から「この ROI はどれか」を示すのに使う。
   * `exclusive` が true（既定）なら他の選択は外す。
   */
  selectRoi(roiUid: string | null, exclusive?: boolean): void;
  /** ROI ブラシの直径（mm。画素間隔の無い画像は画素）。 */
  setBrushSize(diameter: number): void;
  /** 表示中の画像で使えるブラシの直径の範囲。 */
  getBrushBounds(): BrushBounds | null;
  /** 2D Wand のトレランス（シード輝度からの許容差）。 */
  setWandTolerance(tol: number): void;
  /**
   * このタイルが表示中のスタックに乗っている ROI（計測・幾何注釈）を読む（H5）。
   * ROI が無ければ空配列。**呼ぶたびに現在値を読む**（ユーザーは編集を続けるため）。
   */
  getRois(): ViewerRoi[];
  /**
   * このタイルが表示中のスタックに乗っているセグメンテーション（Wand・ブラシ等のラベルマップ）のセグメント（H80）。
   * 注釈ではないので {@link getRois} には出ない。
   */
  listSegments(): PluginSegment[];
  /** 1 セグメントのマスクを、スタック順の疎なスライスで読む（H81）。見つからなければ null。上限超過は例外（理由つき）。 */
  loadSegmentMask(segmentationId: string, segmentIndex: number): PluginSegmentMask | null;
  /**
   * ROI に紐付くプラグイン属性を読む（H5）。キーは `plugin.<pluginId>.` を剥がして返す。
   * 未登録なら空オブジェクト。
   */
  getRoiMeta(roiUid: string, pluginId: string): Record<string, string>;
  /**
   * ROI に紐付くプラグイン属性を書く（H5）。キーは `plugin.<pluginId>.` を前置して保存するので、
   * プラグインが本体や他プラグインのキーを踏めない。ROI が存在しなければ false。
   */
  setRoiMeta(roiUid: string, pluginId: string, patch: Record<string, string>): boolean;
  /**
   * 注釈を種別ごとに全消去する。`"roi"` は ROI（面・線・点。種別不明のものも含む）、
   * `"measure"` は計測（Length / Bidirectional / Angle / Cobb / Probe）だけ。ロック中は残す。
   */
  clearAnnotations(scope: "roi" | "measure"): void;
  /**
   * 計測を ROI に変える（Length → 線 ROI、Probe → 点 ROI）。元の計測は消える。
   * 作った ROI の annotationUID（変換できない・ロック中などは null。理由は画面側がトーストで出す）。
   */
  convertMeasureToRoi(measureUid: string): string | null;
  /**
   * ROI をアプリ内クリップボードへ取る。`roiUid` 省略時は**選択中の先頭 1 件**。取れたら true。
   *
   * <p>形を測る道具なので「同じ形をもう 1 つ」が要る（対側比較・経時追跡）。
   * 描き直すと形が変わり、形が変われば値も変わる。
   */
  copyRoi(roiUid?: string): boolean;
  /** 指定の ROI を**まとめて**クリップボードへ取る。取れた件数（0 なら前の内容を残す）。 */
  copyRois(roiUids: string[]): number;
  /** その ROI が、このタイルの表示スタックの画像に付いているか（コピー・複製の宛先タイルを ROI から決める）。 */
  ownsRoi(roiUid: string): boolean;
  /**
   * クリップボードの ROI を**現在表示中のスライス**へ、面内の同じ位置に貼る。
   * 作った annotationUID（失敗は null）。ThickSlab 中は貼れない（新規作成と同じ理由）。
   */
  pasteRoi(): string[];
  /** ROI をその場で複製する（クリップボードの中身は変えない）。 */
  duplicateRoi(roiUid: string): string | null;
  /** ROI を患者座標のまま読む（別シリーズへ写す元）。読めなければ null。 */
  getRoiWorldEntry(roiUid: string): RoiWorldEntry | null;
  /** 別シリーズの ROI を、このタイルのシリーズの最も近いスライスへ患者座標で置く。写せなければ理由を返し、何も作らない。 */
  placeRoiByWorld(entry: RoiWorldEntry): PlaceRoiByWorldResult;
  /** 点の ROI を、患者座標のまま最寄りのスライスに置く。このタイルがそのシリーズ・C/T を出していなければ `series-not-open`。 */
  placePointRoiAtWorld(ctx: import("./pointBridge").PointContext, lps: [number, number, number]): import("./pointBridge").AddPointResult;
  /**
   * 選択した面 ROI（2 つ以上）の**間のスライス**に、形状補間で閉じた ROI（フリーハンド）を作る（`viewer/roiInterpolate.ts`）。
   * 結果の通知（トースト）はここで出す。⚠ プラグインには出していない（ROI は読影医の計測という既存の方針）。
   */
  interpolateRois(roiUids: string[]): InterpolateRoisResult;
  /**
   * 塗りの ROI を、スライスごと・塊ごとの閉じた ROI（フリーハンド）にする（`viewer/maskToContour.ts`）。塗りは変えない。
   * 結果の通知（トースト）はここで出す（`not-here` は出さない。呼ぶ側が別のタイルを試す）。
   */
  maskToContours(maskId: string, segIndex: number | undefined, name: string, by?: { pluginId: string }): MaskToContoursResult;
  listPaintedRois(): PaintedRoiInfo[];
  /** 選んだ ROI を持つ表示中のスタックの素性（ROI の内外の置き換え用）。このタイルに無ければ not-here。 */
  getMaskReplaceContext(operands: ReadonlyArray<RoiOperand>): MaskReplaceContextResult;
  /**
   * プラグインが ROI（楕円・矩形）を、**現在表示中のスライス**へ作る。中心は患者座標 LPS（mm）、半径は表示の水平・垂直方向の mm。
   * 作った ROI には出自の印（`plugin.<pluginId>.created`）とラベルが付き、本体が保存を予約する。
   * 失敗は理由つき（`off-slice` など。黙って別のスライスへ作らない）。
   */
  createRoi(req: import("./roiCreate").CreateRoiRequest, by: { pluginId: string; pluginName: string }): { ok: true; roiUid: string; centerLps: [number, number, number] } | { ok: false; reason: import("./roiCreate").CreateRoiFailure };
  /**
   * `createRoi` で**そのプラグインが作った** ROI だけを消す（出自の印が一致するときだけ。本体や他プラグインの ROI・ロック中は消さない）。
   * 消せたら true。
   */
  removeCreatedRoi(roiUid: string, pluginId: string): boolean;
  /** プラグインの提案（患者座標の輪郭）を置く。`roiUids` は入力と同じ並び（置けなかった所は null）。 */
  proposeRois(
    rois: import("./roiProposal").RoiProposal[],
    by: { pluginId: string; pluginName: string; version: string },
  ): { ok: boolean; roiUids?: (string | null)[]; rejected?: { index: number; reason: string }[]; error?: string };
  /** そのプラグインの、未採用の提案だけを消す。消した数。 */
  withdrawRoiProposals(roiUids: string[], pluginId: string): number;
  /** そのプラグインが `showLabelVolume` で出した Mask だけを消す（他の Mask・ロック中は消えず false）。 */
  removeLabelVolume(segmentationId: string, pluginId: string): boolean;
  undo(): void;
  redo(): void;
}

const registry = new Map<string, ViewerCommands>();

/** tileId をキーにコマンドを登録。返り値で解除。 */
/** 表示状態ファイルの当て先（1 枚表示のタイル本体と、分割表示の各コマ）。 */
export type PresentationTarget = Pick<ViewerCommands, "applyPresentationState" | "getToneState">;

/** 画面の部品（1 シリーズのビューア）ごとの当て先。コマは commandKey を持たないので、命令の登録とは別に持つ。 */
const presentationTargets = new Map<string, Set<PresentationTarget>>();

export function registerPresentationTarget(group: string, target: PresentationTarget): () => void {
  const set = presentationTargets.get(group) ?? new Set<PresentationTarget>();
  set.add(target);
  presentationTargets.set(group, set);
  return () => {
    set.delete(target);
    if (set.size === 0 && presentationTargets.get(group) === set) presentationTargets.delete(group);
  };
}

/** 表示中のタイル（分割表示なら全コマ）に表示状態を当てる。 */
export function applyPresentationToTiles(group: string, display: PresentationDisplay): void {
  for (const target of presentationTargets.get(group) ?? []) {
    try {
      target.applyPresentationState(display);
    } catch {
      /* ビューポート破棄途中などは無視 */
    }
  }
}

/** 表示中のタイルの階調が、色の表示で線形に固定されているか。 */
export function presentationToneLocked(group: string): boolean {
  for (const target of presentationTargets.get(group) ?? []) {
    if (target.getToneState()?.locked) return true;
  }
  return false;
}

export function registerViewerCommands(key: string, cmds: ViewerCommands): () => void {
  registry.set(key, cmds);
  return () => {
    if (registry.get(key) === cmds) registry.delete(key);
  };
}

/**
 * タイル → 画面へ「ツールを切り替えたい」と伝える窓口。
 *
 * <p>画面のツールバー・メニューのツールは**全タイル共通のモード**（画面の `activeTool`）で、
 * タイル下の操作バーのパンは**そのタイルだけの Pan↔W/L の切替**。ROI・描画ツールが有効なときに
 * 下のパンを押すと、タイルだけで切り替えると画面のツールバーの強調とずれる。画面（1 つ）が
 * ここへ登録し、タイルは {@link requestTool} で**画面のツールバーと同じ経路**へ頼む。
 * 画面が無い文脈（ポータブル版など）では登録が無く、{@link requestTool} は false を返す。
 */
let toolRequestHandler: ((toolName: string) => void) | null = null;

export function registerToolRequestHandler(handler: (toolName: string) => void): () => void {
  toolRequestHandler = handler;
  return () => {
    if (toolRequestHandler === handler) toolRequestHandler = null;
  };
}

/** 画面へツールの切替を頼む。頼めた（画面が登録している）ときだけ true。 */
export function requestTool(toolName: string): boolean {
  if (!toolRequestHandler) return false;
  toolRequestHandler(toolName);
  return true;
}

/**
 * 表示の操作だけを受け付けるタイル（動画タイル・`VideoViewer`）の命令。
 *
 * <p>動画タイルは {@link ViewerCommands} を登録しない（プラグイン向けの問い合わせ H1〜H40 に
 * 「画像のスタック」として答えられないため）。その代わりにこの小さな登録簿へ載せ、
 * 画面のツールバーの操作（Fit・回転・反転・W/L・ツール選択など）だけを {@link runViewerCommand} から届ける。
 * **問い合わせ（`queryViewerCommand`）の対象にはならない。**
 */
export type ViewerDisplayCommands = Partial<
  Pick<
    ViewerCommands,
    "fit" | "reset" | "rotate90" | "flipH" | "flipV" | "invert" | "setWindowLevel" | "resetWindow" | "setActiveTool"
  >
>;

/** 1 タイルに動画が複数並ぶことがあるので、キーごとに複数持つ。 */
const displayRegistry = new Map<string, Set<ViewerDisplayCommands>>();
const displayListeners = new Set<() => void>();
const notifyDisplay = () => displayListeners.forEach((l) => l());

export function registerViewerDisplayCommands(key: string, cmds: ViewerDisplayCommands): () => void {
  const set = displayRegistry.get(key) ?? new Set<ViewerDisplayCommands>();
  set.add(cmds);
  displayRegistry.set(key, set);
  notifyDisplay();
  return () => {
    set.delete(cmds);
    if (set.size === 0 && displayRegistry.get(key) === set) displayRegistry.delete(key);
    notifyDisplay();
  };
}

/**
 * このタイルが「表示の命令だけ」のタイル（動画）か。タイル枠の 🔗（同期）を無効にするのに使う
 * （動画は同期の対象外）。
 */
export function useIsDisplayOnlyTile(key: string): boolean {
  return useSyncExternalStore(
    (l) => {
      displayListeners.add(l);
      return () => displayListeners.delete(l);
    },
    () => (displayRegistry.get(key)?.size ?? 0) > 0,
  );
}

/** 表示の命令だけを持つタイルを {@link ViewerCommands} として扱う。持っていない命令は何もしない。 */
function displayOnly(cmds: ViewerDisplayCommands): ViewerCommands {
  const noop = () => undefined;
  return new Proxy(cmds, {
    get: (target, prop) => (target as Record<PropertyKey, unknown>)[prop] ?? noop,
  }) as unknown as ViewerCommands;
}

/** 対象 tileId 群へ同一コマンドを送出する（未登録キーは無視）。表示だけのタイル（動画）には表示の命令だけが届く。 */
export function runViewerCommand(keys: string[], fn: (c: ViewerCommands) => void): void {
  for (const k of keys) {
    const full = registry.get(k);
    const targets = full ? [full] : [...(displayRegistry.get(k) ?? [])].map(displayOnly);
    for (const c of targets) {
      try {
        fn(c);
      } catch {
        /* ビューポート破棄途中などは無視 */
      }
    }
  }
}

/** 指定キーが登録済みか。 */
export function hasViewerCommands(key: string): boolean {
  return registry.has(key);
}

/**
 * 動画タイル用の H1 登録簿。
 *
 * <p>動画再生器は {@link ViewerCommands} をほとんど実装できない（W/L も ROI も画素取得も無い）。
 * 一方で「いま何を見ているか」だけは名乗れないと、**プラグインから動画シリーズが存在しないことに
 * なる**（実際に UVS プラグインの対象が空になった）。そこで H1 だけを別に登録できるようにする。
 *
 * <p>キーは {@link registerViewerCommands} と同じ tileId。両方あるときは
 * {@link ViewerCommands#getTargetInfo} が優先される（2D ビューアのほうが情報が多い）。
 */
const targetInfoRegistry = new Map<string, () => ViewerTargetInfo | null>();

/** tileId をキーに H1 だけを登録する（動画タイル用）。返り値で解除。 */
export function registerViewerTargetInfo(key: string, get: () => ViewerTargetInfo | null): () => void {
  targetInfoRegistry.set(key, get);
  return () => {
    if (targetInfoRegistry.get(key) === get) targetInfoRegistry.delete(key);
  };
}

/** H1 だけの登録から対象を引く（未登録・例外なら null）。 */
export function queryViewerTargetInfo(key: string): ViewerTargetInfo | null {
  const get = targetInfoRegistry.get(key);
  if (!get) return null;
  try {
    return get();
  } catch {
    return null;
  }
}

/** 単一 tileId のコマンドから値を取得する（未登録・例外なら null）。 */
export function queryViewerCommand<T>(key: string, fn: (c: ViewerCommands) => T): T | null {
  const c = registry.get(key);
  if (!c) return null;
  try {
    return fn(c);
  } catch {
    return null;
  }
}
