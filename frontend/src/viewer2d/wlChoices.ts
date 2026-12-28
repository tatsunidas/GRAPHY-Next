/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * W/L プリセットの一覧に出す項目（メニュー・ツールバー・モバイル共通）。
 * 画像の DICOM の窓（2 組以上のとき）と、操作の対象のタイルのモダリティのプリセットを並べる。
 */
import type { TileWindows } from "../viewer/dicomWindows";
import { presetListLabel, wlPresetsForModality, type WlPreset } from "./wlPresets";

/** 操作の対象のタイル（最後に触ったタイル）の情報。 */
export interface WlContext {
  /** 対象のタイルが無ければ undefined（プリセットを全部出す）。 */
  modality: string | undefined;
  windows: TileWindows | null;
}

export interface WlChoiceActions {
  applyDicomWindow(index: number): void;
  applyWlPreset(preset: WlPreset): void;
}

export interface WlChoice {
  id: string;
  testId: string;
  label: string;
  run: () => void;
}

type T = (key: string, vars?: Record<string, string | number>) => string;

const shown = (n: number) => String(Number(n.toPrecision(6)));

export function wlChoices(presets: readonly WlPreset[], context: WlContext, actions: WlChoiceActions, t: T): WlChoice[] {
  const windows = context.windows && context.windows.windows.length >= 2 ? context.windows : null;
  const dicom = (windows?.windows ?? []).map((w, i) => ({
    id: `__dicom__${i}`,
    testId: `wl-dicom-${i}`,
    label: t("viewer2d.wl.dicomN", { n: i + 1, center: shown(w.center * windows!.scale), width: shown(w.width * windows!.scale) }),
    run: () => actions.applyDicomWindow(i),
  }));
  return [
    ...dicom,
    ...wlPresetsForModality(presets, context.modality).map((p) => ({
      id: p.key,
      testId: `wl-preset-${p.key}`,
      label: presetListLabel(p, t),
      run: () => actions.applyWlPreset(p),
    })),
  ];
}
