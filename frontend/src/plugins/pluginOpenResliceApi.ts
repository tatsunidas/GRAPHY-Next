/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * プラグインが指定した平面で本体の Slicer を開く。渡すものは `reslice` と同じで、表示と保存は本体の画面が行う。
 * 戻り値は「検証と起動要求まで」（窓は非同期に開く）。
 */
import { fetchSeries } from "../api";
import { desktop } from "../desktopBridge";
import { directiveGeometry, type SlicerDirective } from "../slicer/slicerDirective";
import { validateReslice } from "./pluginResliceApi";
import type { PluginOpenResliceResult, PluginResliceSpec, ViewerTarget } from "./pluginTypes";

export const SLICER_CTX_KEY = "graphy-slicer-ctx";

export async function openResliceFromPlugin(
  pluginName: string,
  targets: () => Pick<ViewerTarget, "studyUid" | "seriesUid" | "patientKey">[],
  spec: PluginResliceSpec,
): Promise<PluginOpenResliceResult> {
  const checked = validateReslice(spec);
  if (!checked.ok) return { ok: false, error: checked.error };
  const target = targets().find((t) => t.seriesUid === spec.source.seriesUid);
  if (!target) return { ok: false, error: "the source series is not open in the viewer" };
  try {
    const series = (await fetchSeries(target.studyUid)).find((s) => s.seriesInstanceUid === target.seriesUid);
    if (!series) return { ok: false, error: "the source series was not found" };
    const { plane } = checked;
    const directive: SlicerDirective = {
      pluginName,
      geometry: directiveGeometry(plane.origin, plane.normal, plane.rowDir!),
      fovMm: [spec.fovMm[0], spec.fovMm[1]],
      slab: spec.slab ? { ...spec.slab } : null,
      ts: Date.now(),
    };
    const ctx = { study: { studyInstanceUid: target.studyUid }, series, c: spec.source.c ?? 0, t: spec.source.t ?? 0, ts: directive.ts, directive, patientKey: target.patientKey };
    localStorage.setItem(SLICER_CTX_KEY, JSON.stringify(ctx));
    const d = desktop();
    if (d?.openViewer) void d.openViewer("slicer");
    else window.open(`${window.location.pathname}#slicer`, "graphy-slicer");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
