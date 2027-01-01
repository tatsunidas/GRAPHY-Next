// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// サーバからの SEG 取り込み: 件数つきの進捗が描かれ、終われば消えて「n 件取り込みました」。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import type { VolumeGeom } from "../viewer/labelVolume";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const N_SEG = 5;
const SOP = "1.2.3.sop";
const segments = Array.from({ length: N_SEG }, (_, i) => ({ number: i + 1, label: `seg${i + 1}`, description: "", color: null, frames: [{ referencedSopInstanceUid: SOP }] }));

vi.mock("../api", () => ({
  fetchSeries: async () => [{ seriesInstanceUid: "seg-series", modality: "SEG" }],
  fetchInstances: async () => [{ sopInstanceUid: SOP }],
  readDicomSegEach: async () => {
    await new Promise((r) => setTimeout(r, 40)); // ネットワークの待ち
    return [{ instance: {}, result: { rows: 1, columns: 1, segments }, error: null }];
  },
  readDicomRtStruct: async () => [],
}));
vi.mock("../viewer/serverRoiFilter", () => ({
  filterSegSegments: (s: unknown[]) => s,
  filterRtRois: (r: unknown[]) => r,
}));
vi.mock("../viewer/maskFrames", async () => {
  const { emptyRejectCounts } = await import("../viewer/segFramePlacement");
  return { placeMaskFrames: () => ({ lv: { geom: {}, data: new Uint8Array(1), voxelMm3: 1 }, rejected: emptyRejectCounts() }) };
});
let created = 0;
vi.mock("./scene3d", async (orig) => {
  const m = (await orig()) as Record<string, unknown>;
  return { ...m, addRoiObject: () => `roi-${++created}` };
});

import { SceneObjectPanel } from "./SceneObjectPanel";

let host: HTMLElement;
let root: Root;
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const geom: VolumeGeom = { dims: [1, 1, 1], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };

beforeEach(() => {
  localStorage.setItem("graphy.locale", "ja");
  created = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("SceneObjectPanel: サーバから取り込みの進捗", () => {
  it("読み込み中 → 「ROI を作成中 n / N」が 1 件ずつ進み、終われば消えて結果の文が出る。作成は N 件", async () => {
    await act(async () => {
      root.render(createElement(I18nProvider, null, createElement(SceneObjectPanel, { geom, studyUid: "st", seriesUid: "se", sopToK: new Map() })));
    });
    expect(q("scene3d-fetch-progress")).toBeNull(); // 既定は出ない
    const btn = [...host.querySelectorAll("button")].find((b) => (b.textContent ?? "").includes("サーバの SEG/RTSTRUCT"))!;
    const seen: string[] = [];
    const sample = () => {
      const el = q("scene3d-fetch-progress");
      if (el) seen.push(`${el.getAttribute("data-done")}/${el.getAttribute("data-total")}`);
    };
    await act(async () => {
      btn.click();
    });
    for (let i = 0; i < 400; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 5));
      });
      sample();
      if (!btn.disabled && i > 2) break;
    }
    const uniq = [...new Set(seen)];
    expect(uniq).toContain("/"); // 読み込み中（総数は不明）
    for (let n = 0; n <= N_SEG; n++) expect(uniq).toContain(`${n}/${N_SEG}`); // 0..N が 1 件ずつ描かれた
    expect(created).toBe(N_SEG);
    expect(q("scene3d-fetch-progress")).toBeNull(); // 終われば消える
    expect(host.textContent).toContain(`サーバから ${N_SEG} 件の 3D ROI を取り込みました`);
  });
});
