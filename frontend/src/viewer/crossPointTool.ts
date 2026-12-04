/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D ポイントツール。主ボタンのクリック・ドラッグで、そのタイルの画像面上の 1 点を指す。
 * 点の確定と他タイルへの伝播は {@link ./crossPoint}（患者座標 LPS・自前の幾何）。ここは入力の取り込みだけ。
 */
import { getEnabledElement } from "@cornerstonejs/core";
import { BaseTool } from "@cornerstonejs/tools";
import { pickCrossPoint } from "./crossPoint";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;

export const CROSS_POINT_TOOL_NAME = "GraphyCrossPoint";

export class CrossPointTool extends BaseTool {
  static toolName = CROSS_POINT_TOOL_NAME;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(props: AnyObj = {}) {
    super(props, { supportedInteractionTypes: ["Mouse"], configuration: {} });
  }

  private pick(evt: AnyObj): boolean {
    const { element, currentPoints } = evt.detail;
    try {
      const { viewport } = getEnabledElement(element) as AnyObj;
      pickCrossPoint(viewport.id, currentPoints.world as [number, number, number]);
    } catch (e) {
      console.warn("[cross-point] failed", e);
    }
    return true; // イベントを消費する（下のツールへ流さない）。
  }

  preMouseDownCallback(evt: AnyObj): boolean {
    return this.pick(evt);
  }

  mouseDragCallback(evt: AnyObj): void {
    this.pick(evt);
  }
}
