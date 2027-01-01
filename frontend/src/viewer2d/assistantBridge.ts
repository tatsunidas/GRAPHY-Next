/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 2D ビューア窓でアシスタントの表示操作を実行する薄い実行器。
// main が中継してきた命令を**もう一度検証**してから、既存の ViewerCommands / SeriesCommands を呼ぶ
// （送信側の検証は信用しない）。registry に載っていない操作は実行できない。
import type { RoiOperand } from "../viewer/roiBooleanOps";
import type { MaskReplaceContextResult, ViewerRoi } from "../viewer/viewerCommands";
import type { MaskReplaceContext, ReplaceRoi } from "../viewer/maskReplaceSource";
import type { ReformatOrientation } from "../viewer/reformat";
import type { ViewerCommands, ViewerTargetInfo, ViewerViewState } from "../viewer/viewerCommands";
import type { CreateRoiRequest } from "../viewer/roiCreate";
import type { NavigatorState, OrientationState, SeriesCommands } from "../viewer/seriesCommands";
import {
  DISPLAY_TOOLS,
  GET_STATE_TOOL,
  isWriteAction,
  projectPainted,
  projectPhaseMatrix,
  projectRefPoints,
  projectRois,
  projectState,
  validateAction,
  type ActionResult,
  type DisplayTool,
  type InverseStep,
  type RawRoi,
  type RawViewerState,
} from "../assistant/actions/registry";

import type { PaintedHandles } from "./paintedHandles";
import type { MaskToContoursResult, PaintedRoiInfo } from "../viewer/viewerCommands";
export interface WlPresetLite {
  /** 指定のモダリティ（空は「すべて」）。 */
  modality?: string;
  key: string;
  label: string;
  center: number;
  width: number;
}

export interface CapturedImage {
  dataUrl: string;
  mimeType: "image/png" | "image/jpeg";
  w: number;
  h: number;
  /** 焼き込みマスクの状態（塗った／当たるマスク無し／塗れなかった）。 */
  mask?: "masked" | "none" | "not-applied";
  /** タグが「画素に文字が焼き込まれている」と言っている。 */
  burnedIn?: boolean;
  burnedInUnknown?: boolean;
  /** 確認の窓に出す説明（モダリティとシリーズ番号）。 */
  label?: string;
  /** 元の画像（派生シリーズとして保存するときの出所）。AI には送らない。 */
  source?: CaptureSource;
}

export interface CaptureSource {
  studyUid: string;
  seriesUid: string;
  sopUid?: string;
  sopClassUid?: string;
  /** 多フレームのフレーム番号（1 始まり）。 */
  frame?: number;
}

export type CaptureRefusal = "no-selected-roi" | "roi-not-visible";

export interface BridgeDeps {
  /** 命令の対象タイル（選択があれば選択、無ければ全タイル）。 */
  targets(): string[];
  allTiles(): string[];
  readInfo(id: string): ViewerTargetInfo | null;
  readView(id: string): ViewerViewState | null;
  /** タイルの断面の向きの状態（原画像のままのときも返る）。取れなければ null。 */
  readOrientation(id: string): OrientationState | null;
  /** タイルの 4D ナビゲータの状態。取れなければ null。 */
  readNavigator(id: string): NavigatorState | null;
  /** 全タイルの ROI（識別子・座標を含み得る生の値）。必ず projectRois を通してから外へ出す。 */
  readRois(): RawRoi[];
  /** タイルの表示画像（縮小済み）。ROI を重ねるか選べる。取れなければ null。 */
  /** `crop` は選択中の ROI の外接矩形で切り出す。選択が無い／画面に出ていないときは理由の文字列。 */
  captureTile(id: string, withRoi: boolean, crop: boolean): Promise<CapturedImage | CaptureRefusal | null>;
  run(ids: string[], fn: (c: ViewerCommands) => void): void;
  runSeries(ids: string[], fn: (c: SeriesCommands) => void): void;
  activeTool(): string;
  /** 今の列数（自動のときは、画像の数から決まった実際の列数。getState が返す）。 */
  layoutCols(): number;
  /** レイアウトの設定値（0 = 自動、>0 = 固定の列数）。元に戻すとき、自動を固定の列数にしないために使う。無ければ layoutCols。 */
  layoutSetting?(): number;
  setTool(toolId: string): void;
  setLayoutCols(n: number): void;
  presets(): WlPresetLite[];
  /** 表示系ツールのシンボル名 → 実ツール ID。 */
  toolId(sym: DisplayTool): string;
  /** 表示中のスライスへ ROI を作る（出自の印は呼び出し側＝アシスタントとして付く）。 */
  createRoi(id: string, req: CreateRoiRequest): ReturnType<ViewerCommands["createRoi"]> | null;
  /** アシスタントが作った ROI だけを消す。 */
  removeAssistantRoi(roiUid: string): boolean;
  /** 塗りの ROI の符号と取り消しの記録。 */
  handles: PaintedHandles;
  readPainted(tileId: string): PaintedRoiInfo[] | null;
  maskToContours(tileId: string, maskId: string, segIndex: number, name: string): MaskToContoursResult | null;
  setMaskVisible(maskId: string, segIndex: number, visible: boolean): void;
  /** 開いているタイルが出している点の ROI。 */
  readPoints(): { uid: string; tileIndex: number; lps: [number, number, number]; visible: boolean; label: string; patientKey: string; forUid: string; seriesUid: string }[];
  /** 点へ移る。スライスの切り替えが固定されていれば null。 */
  goToPoint(point: { uid: string; lps: [number, number, number]; patientKey: string; forUid: string; seriesUid: string }): { moved: number; restore: () => void } | null;
}

export interface BridgeCommand {
  kind: "action" | "getState" | "getMeasurements" | "getPaintedRois" | "getRefPoints" | "getPhaseMatrix" | "captureView";
  id?: string;
  params?: unknown;
  /** ローカル宛のときだけ true（seriesLabel を含める）。 */
  includeLabels?: boolean;
  /** captureView: ROI の線と計測文字を重ねるか。 */
  withRoi?: boolean;
  /** captureView: 選択中の ROI の外接矩形で切り出すか。 */
  crop?: boolean;
  /** main が利用者の承認を取ったあとにだけ付ける。データを変える操作はこれが無いと実行しない。 */
  approved?: boolean;
  /** main が確認の前に付ける。検証（引数・対象）だけして何も実行しない。write 操作にだけ使える。 */
  dryRun?: boolean;
}

/** タイル群の現在状態（識別子を含み得る生の値）。必ず projectState を通してから外へ出す。 */
export function collectRawState(deps: BridgeDeps): RawViewerState {
  const tiles = deps.allTiles().map((id) => {
    const info = deps.readInfo(id);
    const view = deps.readView(id);
    const ori = deps.readOrientation(id);
    return {
      modality: info?.modality,
      sliceIndex: info?.sliceIndex,
      sliceCount: info?.sliceCount,
      phaseCount: info?.tCount,
      phase: info?.t,
      channelCount: info?.cCount,
      channel: info?.c,
      phaseLabel: info?.tLabel,
      orientation: ori?.orientation,
      reformatAvailable: ori?.available,
      reformatLoading: ori?.loading,
      labelScheme: ori?.labelScheme,
      seriesLabel: info?.seriesLabel,
      windowCenter: view?.windowCenter,
      windowWidth: view?.windowWidth,
      windowSource: view?.windowSource,
      voiFunction: view?.voiFunction,
      unit: view?.unit,
      colormap: view?.colormap,
      invert: view?.invert,
      flipH: view?.flipH,
      flipV: view?.flipV,
      rotation: view?.rotation,
      zoom: view?.zoom,
    };
  });
  return { tiles, activeTool: deps.activeTool(), layoutCols: deps.layoutCols() };
}

/** 実際のツール ID → 表示系シンボル（逆引き）。許可リスト外の現在ツールは undefined＝元に戻せない。 */
function symbolOfTool(deps: BridgeDeps, toolId: string): DisplayTool | undefined {
  return DISPLAY_TOOLS.find((s) => deps.toolId(s) === toolId);
}

/**
 * 表示中のタイルの画像を取る（読み取りだけ。表示状態・ROI・ファイルは変えない）。利用者のボタンからだけ呼ばれる＝モデルのツールではない。
 * 対象は選択中の先頭タイル（無ければ先頭）。
 */
export async function executeCaptureView(deps: BridgeDeps, cmd: BridgeCommand): Promise<ActionResult> {
  const id = deps.targets()[0] ?? deps.allTiles()[0];
  if (!id) return { ok: false, error: "no-tile" };
  const image = await deps.captureTile(id, cmd.withRoi === true, cmd.crop === true).catch(() => null);
  if (!image) return { ok: false, error: "capture-failed" };
  if (typeof image === "string") return { ok: false, error: image };
  return { ok: true, image };
}

type PaintedAt = PaintedRoiInfo & { handle: string; tileId: string; tileIndex: number };

/** 同じ塗りを複数のタイルが出していれば、最初の 1 つ。 */
export function collectPainted(deps: BridgeDeps, tileIds: string[]): PaintedAt[] {
  const all = deps.allTiles();
  const seen = new Map<string, PaintedAt>();
  for (const tileId of tileIds) {
    for (const p of deps.readPainted(tileId) ?? []) {
      const handle = deps.handles.handleOf(p.maskId, p.segIndex);
      if (!seen.has(handle)) seen.set(handle, { ...p, handle, tileId, tileIndex: Math.max(0, all.indexOf(tileId)) });
    }
  }
  return [...seen.values()];
}

/** 対象の塗り。見つからない・決められない・置けないときは理由の符号。 */
function findPainted(deps: BridgeDeps, mask: string | undefined): PaintedAt | string {
  let found: PaintedAt | undefined;
  if (mask !== undefined) {
    found = collectPainted(deps, deps.allTiles()).find((p) => p.handle === mask);
  } else {
    const first = deps.targets()[0];
    if (!first) return "no-tile";
    const here = collectPainted(deps, [first]);
    if (here.length > 1) return "mask-ambiguous";
    found = here[0];
  }
  if (!found) return "mask-not-found";
  if (found.blocked) return `roi-${found.blocked}`;
  return found.slices === 0 ? "mask-empty" : found;
}

function runMaskToContour(deps: BridgeDeps, mask: string | undefined): ActionResult {
  const target = findPainted(deps, mask);
  if (typeof target === "string") return { ok: false, error: target };
  const r = deps.maskToContours(target.tileId, target.maskId, target.segIndex, target.name);
  if (!r) return { ok: false, error: "no-tile" };
  if (!r.ok) return { ok: false, error: r.reason === "not-here" ? "mask-not-found" : r.reason === "empty" ? "mask-empty" : `roi-${r.reason}` };
  if (r.created === 0) return { ok: false, error: "roi-failed" };
  deps.setMaskVisible(target.maskId, target.segIndex, false);
  const token = deps.handles.keepUndo({ uids: r.uids, maskId: target.maskId, segIndex: target.segIndex, wasVisible: target.visible });
  return {
    ok: true,
    inverse: [{ id: "undoMaskContours", params: { token } }],
    result: { created: r.created, slices: r.slices, holes: r.holes, failed: r.failed },
  };
}

/** この呼び出しで作った輪郭だけを消す（ロックしたものは残る）。 */
function runUndoMaskContours(deps: BridgeDeps, token: string): ActionResult {
  const record = deps.handles.takeUndo(token);
  if (!record) return { ok: false, error: "not-removable" };
  const removed = record.uids.filter((uid) => deps.removeAssistantRoi(uid)).length;
  if (record.wasVisible) deps.setMaskVisible(record.maskId, record.segIndex, true);
  return removed > 0 ? { ok: true } : { ok: false, error: "not-removable" };
}

const collectPoints = (deps: BridgeDeps) => deps.readPoints().map((p) => ({ ...p, handle: deps.handles.pointHandleOf(p.uid) }));

function runGoToRefPoint(deps: BridgeDeps, point: string | undefined): ActionResult {
  const all = collectPoints(deps);
  if (point === undefined && all.length > 1) return { ok: false, error: "point-ambiguous" };
  const target = point === undefined ? all[0] : all.find((p) => p.handle === point);
  if (!target) return { ok: false, error: "point-not-found" };
  const r = deps.goToPoint(target);
  if (!r) return { ok: false, error: "slice-locked" };
  return { ok: true, inverse: [{ id: "restoreSlices", params: { token: deps.handles.keepRestore(r.restore) } }], result: { moved: r.moved } };
}

export function executeCommand(deps: BridgeDeps, cmd: BridgeCommand): ActionResult {
  if (cmd.kind === "getState") {
    return { ok: true, state: projectState(collectRawState(deps), { includeLabels: cmd.includeLabels === true }) };
  }
  if (cmd.kind === "getMeasurements") {
    return { ok: true, measurements: projectRois(deps.readRois(), { includeLabels: cmd.includeLabels === true }) };
  }
  if (cmd.kind === "getPaintedRois") {
    return { ok: true, painted: projectPainted(collectPainted(deps, deps.allTiles()), { includeLabels: cmd.includeLabels === true }) };
  }
  if (cmd.kind === "getRefPoints") {
    return { ok: true, points: projectRefPoints(collectPoints(deps), { includeLabels: cmd.includeLabels === true }) };
  }
  if (cmd.kind === "getPhaseMatrix") {
    // 対象のうち 4D ナビゲータを使えるタイルを優先する（無ければ最初のタイルの状態＝使えない理由を返す）。
    const ids = deps.targets().length > 0 ? deps.targets() : deps.allTiles();
    const n = ids.map((id) => deps.readNavigator(id)).find((x) => x?.available) ?? (ids[0] ? deps.readNavigator(ids[0]) : null);
    if (!n) return { ok: false, error: "no-tile" };
    return { ok: true, matrix: projectPhaseMatrix(n, { includeLabels: cmd.includeLabels === true }) };
  }
  if (cmd.id === GET_STATE_TOOL) return { ok: false, error: "unknown-action" };
  const v = validateAction(cmd.id, cmd.params);
  if (!v.ok) return v;
  if (cmd.dryRun === true) {
    if (!isWriteAction(cmd.id)) return { ok: false, error: "bad-command" };
    if (cmd.id === "maskToContour") {
      const found = findPainted(deps, v.params.mask as string | undefined);
      return typeof found === "string" ? { ok: false, error: found } : { ok: true, confirm: { name: found.name, slices: found.slices } };
    }
    return deps.targets().length === 0 ? { ok: false, error: "no-tile" } : { ok: true };
  }
  if (isWriteAction(cmd.id) && cmd.approved !== true) return { ok: false, error: "approval-required" };
  // 塗りの操作の対象は「塗りを出しているタイル」で、選んでいるタイルとは限らない。
  if (cmd.id === "maskToContour") return runMaskToContour(deps, v.params.mask as string | undefined);
  if (cmd.id === "undoMaskContours") return runUndoMaskContours(deps, v.params.token as string);
  // 点の操作の対象は点を出しているタイルで、選んでいるタイルとは限らない。
  if (cmd.id === "goToRefPoint") return runGoToRefPoint(deps, v.params.point as string | undefined);
  if (cmd.id === "restoreSlices") {
    const restore = deps.handles.takeRestore(v.params.token as string);
    if (!restore) return { ok: false, error: "not-removable" };
    restore();
    return { ok: true };
  }
  const targets = deps.targets();
  if (targets.length === 0) return { ok: false, error: "no-tile" };
  const first = targets[0];
  const view = deps.readView(first);
  const info = deps.readInfo(first);
  const p = v.params;
  const inverse: InverseStep[] = [];

  switch (cmd.id) {
    case "setWindowLevel":
    case "resetWindow":
    case "applyWlPreset": {
      let c: number;
      let w: number;
      let modality = "";
      if (cmd.id === "applyWlPreset") {
        const q = String(p.name).trim().toLowerCase();
        const hit = deps.presets().find((x) => x.key.toLowerCase() === q || x.label.trim().toLowerCase() === q);
        if (!hit) return { ok: false, error: "unknown-preset" };
        c = hit.center;
        w = hit.width;
        modality = hit.modality ?? "";
      } else {
        c = p.center as number;
        w = p.width as number;
      }
      if (view) inverse.push({ id: "setWindowLevel", params: { center: view.windowCenter, width: view.windowWidth > 0 ? view.windowWidth : 1 } });
      if (cmd.id === "resetWindow") deps.run(targets, (x) => x.resetWindow());
      // モダリティ指定のあるプリセットは、タイル側で対象の判定と SUV の換算をする。
      else if (modality) deps.run(targets, (x) => x.applyWlPreset({ center: c, width: w, modality }));
      else deps.run(targets, (x) => x.setWindowLevel(c, w));
      break;
    }
    case "rotate90": {
      const n = (p.times as number | undefined) ?? 1;
      deps.run(targets, (x) => {
        for (let i = 0; i < n; i++) x.rotate90();
      });
      inverse.push({ id: "rotate90", params: { times: 4 - n } });
      break;
    }
    case "flipH":
      deps.run(targets, (x) => x.flipH());
      inverse.push({ id: "flipH", params: {} });
      break;
    case "flipV":
      deps.run(targets, (x) => x.flipV());
      inverse.push({ id: "flipV", params: {} });
      break;
    case "invert":
      deps.run(targets, (x) => x.invert());
      inverse.push({ id: "invert", params: {} });
      break;
    case "goToSlice": {
      const idx = p.index as number;
      if (info && Number.isInteger(info.sliceIndex)) inverse.push({ id: "goToSlice", params: { index: info.sliceIndex } });
      deps.runSeries(targets, (x) => x.goTo({ z: idx }));
      break;
    }
    case "goToPhase": {
      const idx = p.index as number;
      if (info && Number.isInteger(info.t)) inverse.push({ id: "goToPhase", params: { index: info.t } });
      deps.runSeries(targets, (x) => x.goTo({ t: idx }));
      break;
    }
    case "setPhaseMatrix": {
      const open = p.state === "open";
      // 使えるタイルだけに効かせる（時相が 1 つのタイルは対象から外す）。1 つも無ければ断る。
      const usable = targets.filter((id) => deps.readNavigator(id)?.available);
      const cur = usable[0] ? deps.readNavigator(usable[0]) : null;
      if (!cur) return { ok: false, error: "navigator-unavailable" };
      inverse.push({ id: "setPhaseMatrix", params: { state: cur.open ? "open" : "closed", channel: cur.c } });
      const ch = typeof p.channel === "number" ? p.channel : undefined;
      deps.runSeries(usable, (x) => x.setNavigator(open, ch));
      break;
    }
    case "setOrientation": {
      const o = p.orientation as ReformatOrientation;
      const cur = deps.readOrientation(first);
      // 使えないタイルへは何もせず理由を返す（画面の toast だけで済ませず、呼び出し側にも分かるように）。
      if (o !== "native" && cur && !cur.available) return { ok: false, error: "reformat-unavailable" };
      inverse.push({ id: "setOrientation", params: { orientation: cur?.orientation ?? "native" } });
      // 外部クライアント経由は確認のダイアログを出せないので、メモリの予算を超える断面は作らない（interactive:false）。
      deps.runSeries(targets, (x) => x.setOrientation(o, { interactive: false }));
      break;
    }
    case "setLayout": {
      // 0 = 自動（画像の数から決まる列数）。1 に丸めると、元に戻したときツールバーの選択が「自動」から「1 列」に変わる
      inverse.push({ id: "setLayout", params: { cols: Math.min(8, Math.max(0, deps.layoutSetting ? deps.layoutSetting() : deps.layoutCols())) } });
      deps.setLayoutCols(p.cols as number);
      break;
    }
    case "setTool": {
      const prev = symbolOfTool(deps, deps.activeTool());
      if (prev) inverse.push({ id: "setTool", params: { tool: prev } });
      deps.setTool(deps.toolId(p.tool as DisplayTool));
      break;
    }
    case "clearMeasurements":
      // 取り消せない（ROI/計測は 2D の undo の対象外）。inverse は返さない。
      deps.run(targets, (x) => x.clearAnnotations("measure"));
      break;
    case "createRoi": {
      const r = deps.createRoi(first, {
        tool: p.shape === "rectangle" ? "RectangleROI" : "EllipticalROI",
        centerView: [p.u as number, p.v as number],
        radiiMm: [p.radiusXmm as number, p.radiusYmm as number],
      });
      if (!r) return { ok: false, error: "no-tile" };
      if (!r.ok) return { ok: false, error: `roi-${r.reason}` };
      // 取り消しは「作った ROI だけ消す」。手描きの ROI には触れない。
      inverse.push({ id: "removeAssistantRoi", params: { roiUid: r.roiUid } });
      break;
    }
    case "createContourRoi": {
      const r = deps.createRoi(first, {
        tool: p.shape === "freehand" ? "FreehandROI" : "PolygonROI",
        verticesView: p.points as [number, number][],
      });
      if (!r) return { ok: false, error: "no-tile" };
      if (!r.ok) return { ok: false, error: `roi-${r.reason}` };
      inverse.push({ id: "removeAssistantRoi", params: { roiUid: r.roiUid } });
      break;
    }
    case "removeAssistantRoi":
      if (!deps.removeAssistantRoi(p.roiUid as string)) return { ok: false, error: "not-removable" };
      break;
    default:
      return { ok: false, error: "unknown-action" };
  }
  return { ok: true, inverse: inverse.length ? inverse : undefined };
}

/** 外部 AI クライアントが開く画素置換の窓の内容。 */
export interface MaskReplaceRequest {
  client: string;
  side: "outside" | "inside";
  value: number;
  context: MaskReplaceContext;
  rois: ReplaceRoi[];
}

export interface MaskReplaceOutcome {
  seriesInstanceUid: string;
  instanceCount: number;
  side: "outside" | "inside";
  value: number;
  gapSlices: number;
  gapFill: string | null;
  seriesDescription: string;
  roiNames: string[];
}

export type MaskReplaceReply = { ok: true; data: MaskReplaceOutcome } | { ok: false; error: string };

export interface MaskReplaceDeps {
  selectedRoiUids: () => string[];
  roisOf: (tileId: string) => Pick<ViewerRoi, "roiUid" | "tool" | "label">[];
  context: (tileId: string, operands: RoiOperand[]) => MaskReplaceContextResult | null;
  isOpen: () => boolean;
  open: (request: MaskReplaceRequest) => Promise<MaskReplaceReply>;
}

/** 対象の ROI を決めて、画素置換の窓を開く。保存は窓の［作成］だけが行う。 */
export async function executeMaskReplace(
  deps: BridgeDeps,
  replace: MaskReplaceDeps,
  cmd: { params?: unknown; client?: string; includeLabels?: boolean },
): Promise<MaskReplaceReply> {
  const p = (cmd.params ?? {}) as { side?: unknown; value?: unknown; mask?: unknown };
  if (p.side !== "outside" && p.side !== "inside") return { ok: false, error: "bad-param:side" };
  if (typeof p.value !== "number" || !Number.isFinite(p.value)) return { ok: false, error: "bad-param:value" };
  if (replace.isOpen()) return { ok: false, error: "busy" };

  let tiles: string[];
  let rois: ReplaceRoi[];
  if (typeof p.mask === "string") {
    const found = findPainted(deps, p.mask);
    if (typeof found === "string") return { ok: false, error: found };
    tiles = [found.tileId];
    rois = [{ operand: { kind: "painted", maskId: found.maskId, segIndex: found.segIndex }, name: found.name }];
  } else {
    const first = deps.targets()[0];
    if (!first) return { ok: false, error: "no-tile" };
    tiles = [first];
    const selected = new Set(replace.selectedRoiUids());
    rois = replace.roisOf(first)
      .filter((r) => selected.has(r.roiUid))
      .map((r) => ({ operand: { kind: "shape" as const, uid: r.roiUid }, name: r.label || r.tool }));
    if (!rois.length) return { ok: false, error: "no-selected-roi" };
  }
  const res = replace.context(tiles[0], rois.map((r) => r.operand));
  if (!res) return { ok: false, error: "no-tile" };
  if (!res.ok) return { ok: false, error: `replace-${res.reason}` };
  const reply = await replace.open({ client: cmd.client ?? "", side: p.side, value: p.value, context: res.context, rois });
  if (reply.ok && cmd.includeLabels !== true) return { ok: true, data: { ...reply.data, seriesDescription: "", roiNames: [] } };
  return reply;
}

/** 外部 AI クライアントが開く SC 保存の窓の依頼。チェックの初期値と説明だけで、保存は窓の［保存］だけが行う。 */
export interface SaveScRequest {
  client: string;
  description?: string;
  init: { roi?: boolean; text?: boolean; orient?: boolean; colorbar?: boolean };
}

export interface SaveScOutcome {
  seriesInstanceUid: string;
  seriesNumber: number;
  roi: boolean;
  text: boolean;
  orient: boolean;
  colorbar: boolean;
  containsPatientText: boolean;
  pixelSpacingWritten: boolean;
  seriesDescription: string;
}

export type SaveScReply = { ok: true; data: SaveScOutcome } | { ok: false; error: string };

export interface SaveScDeps {
  isOpen: () => boolean;
  open: (request: SaveScRequest) => Promise<SaveScReply>;
}

/** 引数を検査して SC 保存の窓を開く。保存は窓の［保存］だけが行う。 */
export async function executeSaveSc(
  save: SaveScDeps,
  cmd: { params?: unknown; client?: string; includeLabels?: boolean },
): Promise<SaveScReply> {
  const p = (cmd.params ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(p)) if (!["description", "roi", "text", "orient", "colorbar"].includes(k)) return { ok: false, error: `unknown-param:${k.replace(/[^A-Za-z]/g, "").slice(0, 24)}` };
  for (const k of ["roi", "text", "orient", "colorbar"] as const) if (p[k] !== undefined && typeof p[k] !== "boolean") return { ok: false, error: `bad-param:${k}` };
  if (p.description !== undefined && (typeof p.description !== "string" || p.description.length > 64 || /[\u0000-\u001f\u007f]/.test(p.description))) return { ok: false, error: "bad-param:description" };
  if (save.isOpen()) return { ok: false, error: "busy" };
  const reply = await save.open({
    client: cmd.client ?? "",
    description: p.description as string | undefined,
    init: { roi: p.roi as boolean | undefined, text: p.text as boolean | undefined, orient: p.orient as boolean | undefined, colorbar: p.colorbar as boolean | undefined },
  });
  if (reply.ok && cmd.includeLabels !== true) return { ok: true, data: { ...reply.data, seriesDescription: "" } };
  return reply;
}

/** 外部 AI クライアントが開く画像書き出しの窓の依頼。選択の初期値だけで、保存するかどうか・保存先は利用者が窓で決める。 */
export interface ExportImageInit {
  content?: "screen" | "pixels" | "values";
  range?: "current" | "series";
  format?: "png" | "jpeg" | "tiff" | "dicom";
  /** format が dicom のときの表示状態（tags＝タグに記録・keep＝元のまま）。 */
  dicomDisplay?: "tags" | "keep";
  roi?: boolean;
  text?: boolean;
  orient?: boolean;
  colorbar?: boolean;
  crop?: boolean;
}

export interface ExportImageRequest {
  client: string;
  init: ExportImageInit;
}

/** 窓へ渡す形。結果は 1 度だけ返る（保存できたとき、または declined）。 */
export type ExportImageDialogRequest = ExportImageRequest & { onResult: (r: ExportImageReply) => void };

/** 結果は固定の項目だけ。場所・パス・ファイル名・画素は含めない。 */
export interface ExportImageOutcome {
  saved: true;
  format: "png" | "jpeg" | "tiff" | "dicom";
  /** DICOM のときは null（内容の選択が無い）。 */
  content: "screen" | "pixels" | "values" | null;
  range: "current" | "series";
  count: number;
  width: number;
  height: number;
  containsPatientText: boolean;
  pixelSpacingWritten: boolean;
  /** DICOM のヘッダ（患者名・ID など）を含むか。 */
  containsPatientHeader: boolean;
  /** DICOM のときの表示状態。DICOM 以外は null。 */
  dicomDisplay: "tags" | "keep" | null;
}

export type ExportImageReply = { ok: true; data: ExportImageOutcome } | { ok: false; error: string };

export interface ExportImageDeps {
  isOpen: () => boolean;
  open: (request: ExportImageRequest) => Promise<ExportImageReply>;
}

const EXPORT_ENUMS = {
  content: ["screen", "pixels", "values"],
  range: ["current", "series"],
  format: ["png", "jpeg", "tiff", "dicom"],
  dicomDisplay: ["tags", "keep"],
} as const;

/** 引数を検査して画像書き出しの窓を開く。保存は窓の［保存］だけが行う。 */
export async function executeExportImage(
  deps: ExportImageDeps,
  cmd: { params?: unknown; client?: string },
): Promise<ExportImageReply> {
  const p = (cmd.params ?? {}) as Record<string, unknown>;
  const known = ["content", "range", "format", "dicomDisplay", "roi", "text", "orient", "colorbar", "crop"];
  for (const k of Object.keys(p)) if (!known.includes(k)) return { ok: false, error: `unknown-param:${k.replace(/[^A-Za-z]/g, "").slice(0, 24)}` };
  for (const k of ["content", "range", "format", "dicomDisplay"] as const) {
    if (p[k] !== undefined && !(EXPORT_ENUMS[k] as readonly unknown[]).includes(p[k])) return { ok: false, error: `bad-param:${k}` };
  }
  for (const k of ["roi", "text", "orient", "colorbar", "crop"] as const) if (p[k] !== undefined && typeof p[k] !== "boolean") return { ok: false, error: `bad-param:${k}` };
  if (deps.isOpen()) return { ok: false, error: "busy" };
  return deps.open({
    client: cmd.client ?? "",
    init: {
      content: p.content as ExportImageInit["content"], range: p.range as ExportImageInit["range"], format: p.format as ExportImageInit["format"],
      dicomDisplay: p.dicomDisplay as ExportImageInit["dicomDisplay"], roi: p.roi as boolean | undefined, text: p.text as boolean | undefined, orient: p.orient as boolean | undefined,
      colorbar: p.colorbar as boolean | undefined, crop: p.crop as boolean | undefined,
    },
  });
}
