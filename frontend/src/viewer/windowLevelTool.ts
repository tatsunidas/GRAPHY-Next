/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * W/L ドラッグのツール。上流は範囲 → 窓を常に LINEAR の式、窓 → 範囲を画像の階調関数で行うので、
 * SIGMOID と LINEAR_EXACT の画像では、動かした分に関係なく窓が変わる。往復を同じ式にする。
 * ツール名は上流と同じ（SUV の PET のドラッグは上流のまま）。
 */
import type { Types } from "@cornerstonejs/core";
import { WindowLevelTool } from "@cornerstonejs/tools";

import { dragRange, voiFunctionOfViewport } from "./voiFunction";
import { setWindowSource } from "./windowSource";

/** 画素の値域から決まる倍率が無いときの、1 画素あたりの変化量（上流の既定と同じ）。 */
const DEFAULT_MULTIPLIER = 4;

interface DragArgs {
  viewport: Types.IViewport;
  deltaPointsCanvas: number[];
  volumeId?: string;
  lower: number;
  upper: number;
}

export class GraphyWindowLevelTool extends WindowLevelTool {
  // ドラッグした窓は利用者の窓（タッチのドラッグも上流がここへ渡す）。
  mouseDragCallback(evt: Parameters<WindowLevelTool["mouseDragCallback"]>[0]): void {
    setWindowSource(evt.detail.element, { origin: "user" });
    super.mouseDragCallback(evt);
  }

  getNewRange({ viewport, deltaPointsCanvas, volumeId, lower, upper }: DragArgs): { lower: number; upper: number } {
    const multiplier =
      (this as unknown as { _getMultiplierFromDynamicRange(v: unknown, id?: string): number })
        ._getMultiplierFromDynamicRange(viewport, volumeId) || DEFAULT_MULTIPLIER;
    return dragRange(
      { lower, upper },
      voiFunctionOfViewport(viewport as { getProperties?: () => unknown }),
      deltaPointsCanvas[0] * multiplier,
      deltaPointsCanvas[1] * multiplier,
    );
  }
}
