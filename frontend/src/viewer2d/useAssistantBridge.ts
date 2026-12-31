/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 2D ビューア窓で main 中継のアシスタント命令を受けて実行する（実行器は assistantBridge.ts）。
import { executeRtDvh, executeRtGamma } from "./rtMcp";
import { executeRoiSeriesTable } from "./roiSeriesMcp";
import { useEffect, useRef } from "react";
import { desktop } from "../desktopBridge";
import { queryViewerCommand, runViewerCommand } from "../viewer/viewerCommands";
import { getSeriesCommands, runSeriesCommand } from "../viewer/seriesCommands";
import { TOOL_IDS } from "../viewer/toolIds";
import type { DisplayTool } from "../assistant/actions/registry";
import { executeCaptureView, executeCommand, executeMaskReplace, executeSaveSc, executeExportImage, type BridgeDeps, type SaveScReply, type SaveScRequest, type ExportImageReply, type ExportImageRequest, type MaskReplaceReply, type MaskReplaceRequest, type CapturedImage, type CaptureRefusal, type WlPresetLite } from "./assistantBridge";
import { executePluginTool, type PluginToolDeps } from "./pluginToolBridge";
import { loadPluginAiTool, loadPluginManifests } from "../plugins/pluginRegistry";
import { getPluginToolHostSeed } from "../plugins/pluginToolHost";

const pluginToolDeps: PluginToolDeps = {
  manifests: loadPluginManifests,
  load: async (m, tool, effect) => {
    const seed = getPluginToolHostSeed();
    return seed ? loadPluginAiTool(m, tool, seed, effect) : null;
  },
};

import { getRenderingEngines } from "@cornerstonejs/core";
import { annotation as csAnnotation, utilities as csToolsUtilities } from "@cornerstonejs/tools";
import { setSegmentVisible } from "../viewer/segmentation";
import { setRoiMaskMeta } from "../viewer/roiMaskStore";
import { createPaintedHandles } from "./paintedHandles";
import { listTilePoints } from "./pointHost";
import { jumpToWorld } from "../viewer/crossPoint";
import { isSliceNavigationLocked } from "../viewer/sliceNavigationLock";
/** アシスタントが作った ROI の出自。プラグイン用の印と同じ仕組みを使う（`removeCreatedRoi` が他の ROI を消さない）。 */
const ASSISTANT_ROI_ORIGIN = { pluginId: "graphy-assistant", pluginName: "AI アシスタント" };

const TOOL_BY_SYMBOL: Record<DisplayTool, string> = {
  windowLevel: TOOL_IDS.windowLevel,
  pan: TOOL_IDS.pan,
  zoom: TOOL_IDS.zoom,
  magnify: TOOL_IDS.magnify,
  length: TOOL_IDS.length,
  angle: TOOL_IDS.angle,
};

export interface AssistantBridgeInput {
  tileIds: string[];
  /** 命令の対象（選択タイル → 無ければ全タイル）。 */
  resolveTargets: () => string[];
  activeTool: string;
  layoutCols: number;
  /** レイアウトの設定値（0 = 自動）。 */
  layoutSetting?: number;
  setTool: (toolId: string) => void;
  setLayoutCols: (n: number) => void;
  presets: WlPresetLite[];
  captureTile: (tileId: string, withRoi: boolean, crop: boolean) => Promise<CapturedImage | CaptureRefusal | null>;
  openMaskReplace: (request: MaskReplaceRequest) => Promise<MaskReplaceReply>;
  openSaveSc: (request: SaveScRequest) => Promise<SaveScReply>;
  openExportImage: (request: ExportImageRequest) => Promise<ExportImageReply>;
  /** 画像書き出しの窓が開いている（開く途中を含む）。 */
  isExportImageOpen: () => boolean;
}

/** 最新の入力を ref で持ち、購読は 1 回だけ張る（命令のたびに外れて取りこぼさない）。 */
export function useAssistantBridge(input: AssistantBridgeInput): void {
  const ref = useRef(input);
  ref.current = input;
  useEffect(() => {
    const d = desktop();
    if (!d?.onViewerCmd || !d.viewerCmdResult) return;
    const handles = createPaintedHandles();
    const deps: BridgeDeps = {
      targets: () => ref.current.resolveTargets(),
      allTiles: () => ref.current.tileIds,
      readInfo: (id) => queryViewerCommand(id, (c) => c.getTargetInfo()),
      readView: (id) => queryViewerCommand(id, (c) => c.getViewState()),
      readOrientation: (id) => getSeriesCommands(id)?.getOrientationState() ?? null,
      readNavigator: (id) => getSeriesCommands(id)?.getNavigator() ?? null,
      readRois: () =>
        ref.current.tileIds.flatMap((id, tileIndex) => (queryViewerCommand(id, (c) => c.getRois()) ?? []).map((r) => ({ ...r, tileIndex }))),
      captureTile: (id, withRoi, crop) => ref.current.captureTile(id, withRoi, crop),
      run: (ids, fn) => runViewerCommand(ids, fn),
      runSeries: (ids, fn) => runSeriesCommand(ids, fn),
      activeTool: () => ref.current.activeTool,
      layoutCols: () => ref.current.layoutCols,
      layoutSetting: () => ref.current.layoutSetting ?? ref.current.layoutCols,
      setTool: (t) => ref.current.setTool(t),
      setLayoutCols: (n) => ref.current.setLayoutCols(n),
      presets: () => ref.current.presets,
      toolId: (s) => TOOL_BY_SYMBOL[s],
      createRoi: (id, req) => queryViewerCommand(id, (c) => c.createRoi(req, ASSISTANT_ROI_ORIGIN)),
      removeAssistantRoi: (uid) => ref.current.tileIds.some((id) => queryViewerCommand(id, (c) => c.removeCreatedRoi(uid, ASSISTANT_ROI_ORIGIN.pluginId)) === true),
      handles,
      readPoints: () => listTilePoints(ref.current.tileIds),
      goToPoint: (p) => {
        if (isSliceNavigationLocked()) return null;
        const r = jumpToWorld(p.lps, p.forUid, p.patientKey, p.seriesUid);
        runViewerCommand(ref.current.tileIds, (c) => c.selectRoi(p.uid, true));
        return r;
      },
      readPainted: (id) => queryViewerCommand(id, (c) => c.listPaintedRois()),
      maskToContours: (id, maskId, segIndex, name) => queryViewerCommand(id, (c) => c.maskToContours(maskId, segIndex, name, ASSISTANT_ROI_ORIGIN)),
      setMaskVisible: (maskId, segIndex, visible) => {
        setSegmentVisible(maskId, segIndex, visible);
        setRoiMaskMeta(maskId, {}); // 表示の切替は出来事を出さないので、ROI マネージャに読み直させる
        for (const engine of getRenderingEngines() ?? []) {
          for (const v of engine.getViewports()) {
            try { csToolsUtilities.segmentation.triggerSegmentationRender(v.id); } catch { /* 塗りの無いビューポート */ }
          }
        }
      },
    };
    return d.onViewerCmd((cmd) => {
      if (cmd.kind === "pluginTool") {
        // プラグインのコードは非同期。結果は命令を送った窓（main）へだけ返る。
        void executePluginTool(pluginToolDeps, { pluginId: cmd.pluginId, tool: cmd.tool, params: cmd.params, approved: cmd.approved === true }).then((r) => d.viewerCmdResult?.(cmd.reqId, r));
        return;
      }
      if (cmd.kind === "captureView") {
        void executeCaptureView(deps, { kind: "captureView", withRoi: cmd.withRoi === true, crop: cmd.crop === true })
          .catch(() => ({ ok: false as const, error: "capture-failed" }))
          .then((r) => d.viewerCmdResult?.(cmd.reqId, r));
        return;
      }
      if (cmd.kind === "rtDvh" || cmd.kind === "rtGamma") {
        void (cmd.kind === "rtDvh" ? executeRtDvh(deps, cmd.params, cmd.includeLabels === true) : executeRtGamma(cmd.params))
          .catch(() => ({ ok: false as const, error: "rt-failed" }))
          .then((r) => d.viewerCmdResult?.(cmd.reqId, r));
        return;
      }
      if (cmd.kind === "roiSeriesTable") {
        void executeRoiSeriesTable(deps, cmd.params, cmd.includeLabels === true)
          .catch(() => ({ ok: false as const, error: "roi-table-failed" }))
          .then((r) => d.viewerCmdResult?.(cmd.reqId, r));
        return;
      }
      if (cmd.kind === "maskReplace") {
        void executeMaskReplace(deps, {
          selectedRoiUids: () => csAnnotation.selection.getAnnotationsSelected() ?? [],
          roisOf: (id) => queryViewerCommand(id, (c) => c.getRois()) ?? [],
          context: (id, operands) => queryViewerCommand(id, (c) => c.getMaskReplaceContext(operands)),
          isOpen: () => !!document.querySelector('[data-testid="replace-dialog"]'),
          open: (request) => ref.current.openMaskReplace(request),
        }, { params: cmd.params, client: cmd.client, includeLabels: cmd.includeLabels === true })
          .catch(() => ({ ok: false as const, error: "bad-result" }))
          .then((r) => d.viewerCmdResult?.(cmd.reqId, r));
        return;
      }
      if (cmd.kind === "saveSc") {
        void executeSaveSc({
          isOpen: () => !!document.querySelector('[data-testid="save-sc-dialog"]'),
          open: (request) => ref.current.openSaveSc(request),
        }, { params: cmd.params, client: cmd.client, includeLabels: cmd.includeLabels === true })
          .catch(() => ({ ok: false as const, error: "bad-result" }))
          .then((r) => d.viewerCmdResult?.(cmd.reqId, r));
        return;
      }
      if (cmd.kind === "exportImage") {
        void executeExportImage({
          isOpen: () => ref.current.isExportImageOpen(),
          open: (request) => ref.current.openExportImage(request),
        }, { params: cmd.params, client: cmd.client })
          .catch(() => ({ ok: false as const, error: "bad-result" }))
          .then((r) => d.viewerCmdResult?.(cmd.reqId, r));
        return;
      }
      // 3D の命令は 3D 窓へ送られる。2D 窓では受けない。
      if (cmd.kind === "get3dState" || cmd.kind === "cut3d" || cmd.kind === "undo3d" || cmd.kind === "reset3d" || cmd.kind === "list3dShading" || cmd.kind === "apply3dShading" || cmd.kind === "list3dPresets" || cmd.kind === "apply3dPreset" || cmd.kind === "set3dSmoothing" || cmd.kind === "set3dClipBox" || cmd.kind === "set3dLabelColoring" || cmd.kind === "set3dRenderMode" || cmd.kind === "set3dPhase" || cmd.kind === "save3dCutSeg" || cmd.kind === "create3dThresholdSurface" || cmd.kind === "remove3dThresholdSurface" || cmd.kind === "simplify3dSurface") return;
      let result;
      try {
        result = executeCommand(deps, { kind: cmd.kind, id: cmd.id, params: cmd.params, includeLabels: cmd.includeLabels, approved: cmd.approved === true, dryRun: cmd.dryRun === true });
      } catch (e) {
        result = { ok: false as const, error: `exec-failed:${e instanceof Error ? e.message.slice(0, 80) : "error"}` };
      }
      d.viewerCmdResult?.(cmd.reqId, result);
    });
  }, []);
}
