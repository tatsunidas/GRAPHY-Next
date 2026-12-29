// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 直しのパネルを、依頼を受けてから保存まで通す（backend と塗り ROI は偽物）。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { SegRevisePanel } from "./SegRevisePanel";
import { getSegEditTarget, setEditOff } from "../viewer/roiMaskStore";
import { requestSegRevise } from "../viewer/segRevise";

const saved = vi.fn(async () => ({ ok: true, result: { seriesInstanceUid: "rev" } }));
vi.mock("../api", async (orig) => ({
  ...(await orig<object>()),
  readDicomSegMerged: async () => ({ rows: 1, columns: 2, segments: [{ number: 1, label: "球", frames: [] }] }),
}));
vi.mock("../viewer/maskOverlay", () => ({
  viewportOfTile: () => ({ id: "vp", getImageIds: () => ["a"], getCurrentImageId: () => "a" }),
}));
vi.mock("../viewer/maskFrames", () => ({
  importMaskFrames: async () => ({ segmentationId: "m1", segmentCount: 1, rejected: {} }),
}));
vi.mock("../viewer/segFramePlacement", () => ({ totalRejected: () => 0 }));
vi.mock("../viewer/segmentation", async () => {
  const store = await import("../viewer/roiMaskStore");
  return { activateMask: (id: string) => store.setActiveSegmentationId(id) };
});
vi.mock("../viewer/segExport", () => ({ exportMaskAsSeg: () => saved() }));
vi.mock("../viewer/maskReveal", () => ({ revealNearestPainted: vi.fn() }));
vi.mock("../viewer/roi3d", () => ({ maskSliceSummary: () => null }));
vi.mock("../viewer/viewerRefresh", () => ({ emitSeriesRefresh: vi.fn() }));

let host: HTMLDivElement;
let root: Root;
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const sleep = (ms: number) => act(async () => new Promise<void>((r) => setTimeout(r, ms)));
const click = async (id: string) => {
  await act(async () => q(id)!.click());
};

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("SegRevisePanel", () => {
  it("依頼を受けてマスクを開き（編集を切っていても塗り先になる）、確かめてから保存する", async () => {
    setEditOff(true);
    requestSegRevise({ id: "r1", ts: Date.now(), studyUid: "st", sourceSeriesUid: "src", segSeriesUid: "seg", patientId: "P1", model: { name: "m", version: "1" } });
    await act(async () => root.render(createElement(I18nProvider, null, createElement(SegRevisePanel, { tiles: [{ id: "t", seriesUid: "src" }] }))));
    await sleep(500);
    expect(q("seg-revise-panel")!.dataset.phase).toBe("editing");
    expect(getSegEditTarget().segmentationId).toBe("m1");
    await click("seg-revise-finish");
    expect(saved).not.toHaveBeenCalled();
    await click("seg-revise-ok");
    await sleep(0);
    expect(saved).toHaveBeenCalledTimes(1);
    expect(q("seg-revise-panel")).toBeNull();
  });
});
