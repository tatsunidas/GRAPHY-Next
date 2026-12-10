// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// Surface モード: ボリュームを描かない。切り取り不可・ボリュームは拾わない・面が無いときの案内。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { addSceneObject, clearSceneObjects, type SceneObject } from "./scene3dStore";
import { pickPatientPoint } from "./pickInView";
import { SurfaceModeHint } from "./SurfaceModeHint";
import { volumeCuttable } from "./Viewer3DVolumeCutPanel";
import type { VtkVolumeView } from "../viewer/vtkVolumeView";
import { ja } from "../i18n/ja";
import { en } from "../i18n/en";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Surface モードの扱い", () => {
  it("ボリュームの切り取りは Surface では使えない（VR・MIP・MinIP だけ）", () => {
    expect(volumeCuttable("SURFACE")).toBe(false);
    expect(volumeCuttable("VR")).toBe(true);
    expect(volumeCuttable("ORTHO")).toBe(false);
  });

  it("Surface では、面に当たらなければ点を返さない（見えていないボリュームを拾わない）。VR は従来どおりボリュームを調べる", () => {
    // 画素を持たない view: VR はボリュームの調べに入って null になる／Surface は調べに入る前に null。
    let touched = 0;
    const view = {
      getSceneParts: () => {
        touched++;
        return { renderer: null, render: () => {}, imageData: null };
      },
    } as unknown as VtkVolumeView;
    const ray = { origin: [0, 0, 0], direction: [0, 0, 1] } as never;
    pickPatientPoint(view, ray, "SURFACE");
    const afterSurface = touched;
    pickPatientPoint(view, ray, "VR");
    expect(afterSurface).toBe(1); // 変換の計算で 1 回だけ。ボリュームの画素を読む 2 回目は無い
    expect(touched).toBeGreaterThan(afterSurface); // VR は画素を読みに行く（負例: 検査が空振りしていない）
  });

  it("ja・en に、モード名と案内の両方がある", () => {
    for (const d of [ja, en] as Record<string, string>[]) {
      expect(d["viewer3d.mode.surface"]).toBeTruthy();
      expect(d["viewer3d.surfaceMode.empty"]).toBeTruthy();
    }
  });
});

describe("SurfaceModeHint（面が無いときの案内）", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    clearSceneObjects();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    clearSceneObjects();
  });
  const show = async () => act(async () => root.render(createElement(I18nProvider, null, createElement(SurfaceModeHint))));

  it("物体が 0 個なら案内を出し、物体が入ると消える", async () => {
    await show();
    expect(host.querySelector('[data-testid="viewer3d-surface-empty"]')).not.toBeNull();
    await act(async () => addSceneObject({ id: "mesh-1", kind: "mesh", name: "Surface 300 HU" } as unknown as SceneObject));
    expect(host.querySelector('[data-testid="viewer3d-surface-empty"]')).toBeNull();
  });
});
