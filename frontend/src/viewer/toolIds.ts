/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** Cornerstone ツール名の単一ソース（メニュー/ツールバーから setActiveTool に渡す）。 */
import {
  WindowLevelTool,
  PanTool,
  ZoomTool,
  LengthTool,
  BidirectionalTool,
  AngleTool,
  CobbAngleTool,
  MagnifyTool,
  EllipticalROITool,
  CircleROITool,
  RectangleROITool,
  ProbeTool,
  BrushTool,
  SculptorTool,
  LabelTool,
  ArrowAnnotateTool,
} from "@cornerstonejs/tools";
import { CONTOUR_TOOL_NAMES } from "./roiContourTools";
import { POINT_ROI_TOOL_NAME } from "./pointRoiTool";
import { CROSS_POINT_TOOL_NAME } from "./crossPointTool";
import { ROI_RANGE_TOOL_NAME } from "./roiRangeSelect";

/** 消しゴムの合成ツール ID（BrushTool の ERASE ストラテジに対応する内部値）。 */
export const ERASER_TOOL_ID = "__graphy_eraser__";
/** Wand（対話型リージョングロー）の合成 ID。実ツールは WandTool、mode でモード切替（2D/3D）。 */
export const WAND2D_TOOL_ID = "__graphy_wand2d__";
export const WAND3D_TOOL_ID = "__graphy_wand3d__";
/** Level Sets（L1: Fast Marching のみ、2D）の合成 ID。実ツールは LevelSetTool（fw/level-sets-design.md）。 */
export const LEVELSET2D_TOOL_ID = "__graphy_levelset2d__";
/** Scissors（矩形・円・球で塗る／消す）の合成 ID。形と操作は scissorsStore（ダイアログ）で選ぶ。 */
export const SCISSORS_TOOL_ID = "__graphy_scissors__";

export const TOOL_IDS = {
  windowLevel: WindowLevelTool.toolName,
  pan: PanTool.toolName,
  zoom: ZoomTool.toolName,
  length: LengthTool.toolName,
  /** 双方向計測（長径＋直交短径）。RECIST 1.1 の計測はこれを使う。 */
  bidirectional: BidirectionalTool.toolName,
  angle: AngleTool.toolName,
  /** 離れた 2 本の線のなす角（Cobb 角）。 */
  cobbAngle: CobbAngleTool.toolName,
  /** 拡大レンズ（押している間だけカーソルのまわりを拡大。ROI にはならない）。 */
  magnify: MagnifyTool.toolName,
  /** テキスト注釈（文字だけ）。文字は本体の入力欄で受ける（viewer/textAnnotationTools.ts）。 */
  label: LabelTool.toolName,
  /** テキスト注釈（矢印付き）。 */
  arrowAnnotate: ArrowAnnotateTool.toolName,
  ellipse: EllipticalROITool.toolName,
  /** 円 ROI（中心＋半径）。◎ でパラメトリック球、⬤ で塗りの球にできる。 */
  circle: CircleROITool.toolName,
  rect: RectangleROITool.toolName,
  probe: ProbeTool.toolName,
  /** ポリゴン（閉）。クリックで頂点、ダブルクリック or 始点で閉じる。 */
  polygon: CONTOUR_TOOL_NAMES.polygon,
  /** ポリゴンライン（開）。ダブルクリックで閉じずに終える。 */
  polyline: CONTOUR_TOOL_NAMES.polyline,
  /** フリーハンド（閉）。ドラッグで描き、必ず閉じる。 */
  freehand: CONTOUR_TOOL_NAMES.freehand,
  /** フリーライン（開）。ドラッグで描き、閉じない。 */
  freeLine: CONTOUR_TOOL_NAMES.freeLine,
  /** 輪郭の押し整え（フリーハンド・フリーラインの輪郭を、円で押して整える）。ROI を作らず、既存の輪郭を変える。 */
  sculptor: SculptorTool.toolName,
  /** 点 ROI（Probe は計測、こちらは ROI）。 */
  point: POINT_ROI_TOOL_NAME,
  brush: BrushTool.toolName,
  eraser: ERASER_TOOL_ID,
  /** 3D Wand（対話型・輝度領域成長。ダイアログで seed/connectivity/threshold）。 */
  region3d: WAND3D_TOOL_ID,
  /** 2D Wand（対話型・輝度領域成長。単一スライス）。 */
  wand2d: WAND2D_TOOL_ID,
  /** Level Sets（対話型・Fast Marching。単一スライス、L1 時点）。 */
  levelset2d: LEVELSET2D_TOOL_ID,
  /** Scissors（形・操作はダイアログで選ぶ。範囲の外は変えない）。 */
  scissors: SCISSORS_TOOL_ID,
  /** 3D ポイント（指した点を同じ患者・座標系の全 2D タイルに示す。ROI ではない）。 */
  crossPoint: CROSS_POINT_TOOL_NAME,
  roiRange: ROI_RANGE_TOOL_NAME,
} as const;
