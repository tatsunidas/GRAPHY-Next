// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 連結ダイアログの煙テスト（時間方向）。既定のまま開く経路（方向も並びも触らない）＋ 方向の切替・並べ替え・違反の表示。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Series, SeriesLayoutDto, Study, TagDumpRow } from "../api";
import { I18nProvider } from "../i18n/i18n";
import type { ConcatOpened } from "../viewer/virtualLayout";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NZ = 3;
const times: Record<string, string> = { sA: "100200", sB: "100000", sC: "100100" };
const badGrid = { current: false };

function dto(series: string): SeriesLayoutDto {
  return {
    nZ: NZ, nC: 1, nT: 1, cDimension: null, tDimension: null,
    cells: Array.from({ length: NZ }, (_, z) => ({ c: 0, t: 0, z, sopInstanceUid: `${series}.${z}` })),
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    pixelSpacingRow: 1, pixelSpacingCol: 1,
    imageWidth: series === "sC" && badGrid.current ? 32 : 64, imageHeight: 64,
    zSpatial: Array.from({ length: NZ }, (_, z) => ({ z, imagePositionPatient: [0, 0, z * 2] })) as never,
    frameOfReferenceUID: "FOR1",
  };
}

vi.mock("../api", () => ({
  fetchSeriesLayout: async (_st: string, se: string) => dto(se),
  fetchInstanceTags: async (_st: string, se: string): Promise<TagDumpRow[]> => [
    { depth: 0, tag: "(0008,0022)", name: "AcquisitionDate", vr: "DA", value: "20260101" },
    { depth: 0, tag: "(0008,0032)", name: "AcquisitionTime", vr: "TM", value: times[se] },
  ],
}));

import { OpenConcatDialog } from "./OpenConcatDialog";

const study = { studyInstanceUid: "st", patientId: "P1" } as unknown as Study;
const picks = ["sA", "sB", "sC"].map((s, i) => ({
  study,
  series: { seriesInstanceUid: s, seriesNumber: i + 1, modality: "MR", seriesDescription: `phase ${s}`, numberOfInstances: NZ } as unknown as Series,
}));

let host: HTMLElement;
let root: Root;
let opened: ConcatOpened | null;
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
async function mount(phaseMode = false) {
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(OpenConcatDialog, { mode: "standalone", picks, phaseMode, onOpen: (o) => { opened = o; }, onClose: () => {} })));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

beforeEach(() => {
  localStorage.setItem("graphy.locale", "ja");
  opened = null;
  badGrid.current = false;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("OpenConcatDialog（時間方向・煙テスト）", () => {
  it("既定のまま: 空間が通れば空間（同じ位置の組は重なりで落ちる）、時間へ切り替えると取得時刻の順で開ける", async () => {
    await mount();
    expect(q("open-concat-axis")).not.toBeNull();
    // 同じ位置のシリーズは空間連結では入れ子（重なり）で断られる → 既定は時間
    expect((q("open-concat-axis-t") as HTMLInputElement).checked).toBe(true);
    expect(q("open-concat-ok-time")).not.toBeNull();
    expect(q("open-concat-order-source")!.textContent).toContain("取得日時");
    const rows = [...host.querySelectorAll('[data-testid="open-concat-phase"]')].map((e) => e.textContent ?? "");
    expect(rows[0]).toContain("phase sB"); // 100000
    expect(rows[1]).toContain("phase sC"); // 100100
    expect(rows[2]).toContain("phase sA"); // 100200
    await click(q("open-concat-confirm")!);
    expect(opened?.axis).toBe("t");
    expect(opened?.cells.map((c) => c.series)).toEqual(["sB", "sC", "sA"]);
    expect(opened?.layout.nT).toBe(3);
  });

  it("↑↓で並びを入れ替えられ、開く順に反映される", async () => {
    await mount();
    await click(q("open-concat-down-0")!);
    expect(q("open-concat-order-source")!.textContent).toContain("手で");
    await click(q("open-concat-confirm")!);
    expect(opened?.cells.map((c) => c.series)).toEqual(["sC", "sB", "sA"]);
  });

  it("格子の違うシリーズが混ざると、理由を出して開けない", async () => {
    badGrid.current = true;
    await mount();
    await click(q("open-concat-axis-t")!);
    expect(q("open-concat-violation-gridMismatch")).not.toBeNull();
    expect((q("open-concat-confirm") as HTMLButtonElement).disabled).toBe(true);
    await click(q("open-concat-confirm")!);
    expect(opened).toBeNull();
  });

  describe("時相モード（3D で時相として開く入口）", () => {
    it("方向の選択は出さず時間に固定し、文言は「3D で開く（時相）」。取得時刻の順で開く", async () => {
      await mount(true);
      expect(q("open-concat-axis")).toBeNull();
      expect(host.textContent).toContain("時相として 3D で開く");
      expect(q("open-concat-confirm")!.textContent).toBe("3D で開く（時相）");
      await click(q("open-concat-confirm")!);
      expect(opened?.axis).toBe("t");
      expect(opened?.cells.map((c) => c.series)).toEqual(["sB", "sC", "sA"]);
    });
    it("格子の違うシリーズが混ざると、開けて、位置合わせの注意文を出す（3D で再サンプルして剛体位置合わせ）", async () => {
      badGrid.current = true;
      await mount(true);
      expect(q("open-concat-violation-gridMismatch")).toBeNull();
      expect(q("open-concat-register-note")).not.toBeNull();
      expect((q("open-concat-confirm") as HTMLButtonElement).disabled).toBe(false);
    });
    it("位置が揃っていれば注意文は出ない", async () => {
      await mount(true);
      expect(q("open-concat-register-note")).toBeNull();
    });
  });
});
