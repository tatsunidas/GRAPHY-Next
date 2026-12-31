/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** host.exportMeshStl: プラグインの面（患者座標 LPS mm）を、OS の保存ダイアログで STL に保存する。書き手は本体の 1 つ。 */
import { exportStlBinary } from "../viewer/mesh3d";
import { polydataFromEntry } from "../viewer3d/pluginSurfaceScene";
import type { SaveFileResult } from "../desktopBridge";
import { saveFileAs } from "./pluginFileApi";
import { validateSurfaceValuesSpec, type PluginSurfaceValuesSpec } from "./pluginSurfaceValuesApi";

export interface PluginMeshStlSpec {
  mesh: PluginSurfaceValuesSpec["mesh"];
  /** 保存ダイアログの初期ファイル名（拡張子は無ければ足す）。 */
  defaultName: string;
}

export async function exportMeshStlFromPlugin(spec: PluginMeshStlSpec): Promise<SaveFileResult> {
  const v = validateSurfaceValuesSpec({ source: { studyUid: "-", seriesUid: "-" }, key: "stl", label: "stl", mesh: spec?.mesh });
  if (!v.ok) return { ok: false, error: v.error };
  const name = String(spec.defaultName || "mesh").replace(/[\\/:*?"<>|]+/g, "_");
  const stl = exportStlBinary(polydataFromEntry(v));
  if (!stl) return { ok: false, error: "empty" };
  const bytes = new Uint8Array(stl);
  return saveFileAs({ defaultName: /\.stl$/i.test(name) ? name : `${name}.stl`, bytes, filters: [{ name: "STL", extensions: ["stl"] }] });
}
