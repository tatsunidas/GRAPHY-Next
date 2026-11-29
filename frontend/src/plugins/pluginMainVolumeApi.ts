/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * メイン画面（`mainscreen.menu`）のプラグインに渡す、ボリュームの読み込みと中心線の抽出。
 *
 * <p>中身は 2D ビューアの H10（{@link loadPluginVolume}）と同じで、**読み込みを増やしていない**。違いは 2 つ:
 * <ul>
 *   <li>開いているタイルが無いので、`ref.studyUid` が無い要求は解決できない（`null`）。</li>
 *   <li>メイン画面では cornerstone がまだ初期化されていないことがあるので、読む前に初期化する。</li>
 * </ul>
 */
import type { ViewerMode } from "../viewer/imageId";
import { ensureCornerstoneInitialized } from "../viewer/cornerstoneSetup";
import { estimatePluginVolume, loadPluginVolume } from "./pluginVolumeApi";
import { extractCenterline } from "./pluginCenterlineApi";
import type { MainScreenPluginHost } from "./pluginTypes";

/** タイルが無いので、シリーズから検査は引けない。 */
const noTiles = (): undefined => undefined;

export function mainScreenVolumeApi(mode: ViewerMode): Pick<MainScreenPluginHost, "loadVolume" | "estimateVolume" | "extractCenterline"> {
  return {
    // H41: 画面に依らない計算なので、2D ビューアと同じ関数をそのまま渡す
    extractCenterline,
    loadVolume: async (ref, onProgress) => {
      if (!ref?.studyUid) return null;
      await ensureCornerstoneInitialized();
      return loadPluginVolume(mode, noTiles, ref, onProgress);
    },
    estimateVolume: async (ref) => {
      if (!ref?.studyUid) return null;
      await ensureCornerstoneInitialized();
      return estimatePluginVolume(mode, noTiles, ref);
    },
  };
}
