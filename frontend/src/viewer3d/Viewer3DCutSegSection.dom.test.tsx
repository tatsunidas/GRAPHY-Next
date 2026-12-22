// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 切り取りの SEG の欄の DOM 煙テスト: 既定のまま［保存］→ 件数の表示、保存済みの SEG の［適用］、断りの表示。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";

const api = vi.hoisted(() => ({
  fetchSeries: vi.fn(),
  readDicomSegMerged: vi.fn(),
  exportDicomSeg: vi.fn(),
  refGeometry: vi.fn(),
}));
vi.mock("../api", async (orig) => ({ ...(await orig<typeof import("../api")>()), fetchSeries: api.fetchSeries, readDicomSegMerged: api.readDicomSegMerged, exportDicomSeg: api.exportDicomSeg }));
vi.mock("../plugins/pluginExportApi", async (orig) => ({ ...(await orig<typeof import("../plugins/pluginExportApi")>()), refGeometry: api.refGeometry }));

import { Viewer3DCutSegSection, type CutSegContext } from "./Viewer3DCutSegSection";
import { CutSegConfirmDialog } from "./CutSegConfirmDialog";
import type { VolumeCutController } from "./volumeCutController";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DIMS: [number, number, number] = [3, 2, 2];
const GEOM = { dims: DIMS, spacing: [1, 1, 1] as [number, number, number], origin: [0, 0, 0] as [number, number, number], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
const SEG_CTX: CutSegContext = { studyUid: "1.2.3", seriesUid: "1.2.4", sopToK: new Map([["s0", 0], ["s1", 1]]) };
const plane = (cells: number[]) => btoa(String.fromCharCode(...Array.from({ length: 6 }, (_, i) => (cells.includes(i) ? 1 : 0))));

let host: HTMLDivElement;
let root: Root;
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const click = async (id: string) => act(async () => q(id)!.click());
const settle = async () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

function controller(ops: number) {
  const cutMask = vi.fn(async () => 7);
  const c = {
    geom: GEOM,
    getOpsCount: () => ops,
    removedSlice: (k: number) => (k === 0 ? Uint8Array.from([1, 0, 0, 0, 0, 1]) : null),
    cutMask,
  } as unknown as VolumeCutController;
  return { c, cutMask };
}
async function mount(c: VolumeCutController, seg: CutSegContext | undefined) {
  await act(async () => root.render(createElement(I18nProvider, null, createElement(Viewer3DCutSegSection, { controller: c, seg, busy: false }))));
  await settle();
}

beforeEach(() => {
  localStorage.setItem("graphy.locale", "ja");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  api.fetchSeries.mockResolvedValue([
    { seriesInstanceUid: "ct", modality: "CT", seriesDescription: "CT" },
    { seriesInstanceUid: "seg1", modality: "SEG", seriesDescription: "3D Cut" },
  ]);
  api.refGeometry.mockResolvedValue({
    studyUid: "1.2.3", rows: 2, columns: 3, iop: [1, 0, 0, 0, 1, 0], pixelSpacing: [1, 1], frameOfReferenceUid: null,
    slices: [{ sopInstanceUid: "s0", ipp: [0, 0, 0] }, { sopInstanceUid: "s1", ipp: [0, 0, 1] }],
  });
  api.exportDicomSeg.mockResolvedValue({ seriesInstanceUid: "9.9", sopInstanceUid: "9.9.1" });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe("Viewer3DCutSegSection", () => {
  it("既定のまま［保存］で SEG を送り、件数を表示する。一覧には SEG だけが出て、CT は出ない", async () => {
    const { c } = controller(2);
    await mount(c, SEG_CTX);
    expect(host.querySelectorAll('[data-testid^="viewer3d-vcut-seg-row-"]').length).toBe(1);
    expect((q("viewer3d-vcut-saveseg") as HTMLButtonElement).disabled).toBe(false);
    await click("viewer3d-vcut-saveseg");
    await settle();
    expect(api.exportDicomSeg).toHaveBeenCalledTimes(1);
    const req = api.exportDicomSeg.mock.calls[0][0];
    expect(req.seriesDescription).toBe("3D Cut");
    expect(req.segments[0].frames).toHaveLength(1);
    expect(q("viewer3d-vcut-seg-msg")!.textContent).toMatch(/2 ボクセル.*1 スライス/);
  });

  it("切り取りが 0 回のときは［保存］が無効で、理由が出る（負例）", async () => {
    const { c } = controller(0);
    await mount(c, SEG_CTX);
    expect((q("viewer3d-vcut-saveseg") as HTMLButtonElement).disabled).toBe(true);
    expect(q("viewer3d-vcut-saveseg-why")).not.toBeNull();
    expect(api.exportDicomSeg).not.toHaveBeenCalled();
  });

  it("元シリーズの格子と合わなければ送らず、理由を出す", async () => {
    api.refGeometry.mockResolvedValue({ ...(await api.refGeometry()), slices: [{ sopInstanceUid: "s0", ipp: [0, 0, 5] }, { sopInstanceUid: "s1", ipp: [0, 0, 6] }] });
    const { c } = controller(1);
    await mount(c, SEG_CTX);
    await click("viewer3d-vcut-saveseg");
    await settle();
    expect(api.exportDicomSeg).not.toHaveBeenCalled();
    expect(q("viewer3d-vcut-seg-msg")!.textContent).toMatch(/格子と合わない/);
  });

  it("［適用］で、SEG のマスクを cutMask(…, \"seg\") に渡す。体積に無いフレームがあれば渡さず断る", async () => {
    const { c, cutMask } = controller(0);
    await mount(c, SEG_CTX);
    api.readDicomSegMerged.mockResolvedValue({ rows: 2, columns: 3, segments: [{ number: 1, label: "3D Cut (removed)", color: null, description: null, frames: [{ referencedSopInstanceUid: "s1", imagePositionPatient: null, mask: plane([0, 3]) }] }] });
    await click("viewer3d-vcut-seg-apply-0");
    await settle();
    expect(cutMask).toHaveBeenCalledTimes(1);
    const [mask, mode, source] = cutMask.mock.calls[0] as unknown as [Uint8Array, string, string];
    expect([mode, source]).toEqual(["inside", "seg"]);
    expect(Array.from(mask)).toEqual([0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0]);
    expect(q("viewer3d-vcut-seg-msg")!.textContent).toMatch(/7 ボクセル/);

    cutMask.mockClear();
    api.readDicomSegMerged.mockResolvedValue({ rows: 2, columns: 3, segments: [{ number: 1, label: "x", color: null, description: null, frames: [{ referencedSopInstanceUid: "unknown", imagePositionPatient: null, mask: plane([0]) }] }] });
    await click("viewer3d-vcut-seg-apply-0");
    await settle();
    expect(cutMask).not.toHaveBeenCalled();
    expect(q("viewer3d-vcut-seg-msg")!.textContent).toMatch(/適用しません/);
  });

  it("連結・再サンプルの体積（seg が無い）では、使えない旨だけを出す", async () => {
    const { c } = controller(1);
    await mount(c, undefined);
    expect(q("viewer3d-vcut-saveseg")).toBeNull();
    expect(host.textContent).toMatch(/連結・再サンプル/);
  });
});

describe("CutSegConfirmDialog", () => {
  it("件数と体積を示し、［保存］［キャンセル］を呼び分ける", async () => {
    const onSave = vi.fn();
    const onDecline = vi.fn();
    await act(async () => root.render(createElement(I18nProvider, null, createElement(CutSegConfirmDialog, { cuts: 3, volumeMl: 12.34, busy: false, onSave, onDecline }))));
    expect(q("viewer3d-cutseg-confirm")!.textContent).toMatch(/3 回.*12\.3 mL/);
    await click("viewer3d-cutseg-confirm-decline");
    expect([onSave.mock.calls.length, onDecline.mock.calls.length]).toEqual([0, 1]);
    await click("viewer3d-cutseg-confirm-save");
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
