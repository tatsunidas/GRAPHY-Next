// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import type { PatientBox } from "../viewer/patientBox";

const save = vi.fn(async (input: unknown) => (void input, { seriesInstanceUid: "1.2", count: 1 }));
vi.mock("../viewer/derivedVolumeSave", () => ({ saveDerivedVolume: (i: unknown) => save(i) }));
vi.mock("@cornerstonejs/core", () => ({ metaData: { get: () => undefined } }));
vi.mock("../viewer/suvStore", () => ({ suvForImageId: () => null }));
vi.mock("../viewer/volumeMemory", () => ({ getAppliedVolumeMaxMb: () => 4096, getMax3dTextureSize: () => 64 }));
vi.mock("../viewer/regVolumeLoader", () => ({
  NonUniformSliceSpacingError: class extends Error {},
  regLoadErrorText: () => "",
  loadRegVolume: async () => ({
    volume: {
      data: Float32Array.from({ length: 4 * 4 * 4 }, (_, i) => i - 5),
      dims: [4, 4, 4],
      spacing: [1, 1, 1],
      indexToWorld: Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      worldToIndex: Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    },
    quantities: [],
    firstImageId: null,
  }),
}));
const { ResampleDialog } = await import("./ResampleDialog");

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

async function mount(initialBox: PatientBox | null = null, roiCenter: [number, number, number] | null = null) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  await act(async () => {
    createRoot(host).render(
      <I18nProvider>
        <ResampleDialog
          study={{ studyInstanceUid: "1" } as never} series={{ seriesInstanceUid: "2", seriesDescription: "S" } as never}
          instances={[]} mode="standalone" c={0} t={0} initialBox={initialBox} roiCenter={roiCenter} onClose={() => undefined}
        />
      </I18nProvider>,
    );
  });
  const el = (id: string) => host.querySelector(`[data-testid="resample-${id}"]`) as HTMLInputElement;
  const type = (id: string, value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el(id), value);
      el(id).dispatchEvent(new Event("input", { bubbles: true }));
    });
  return { el, type };
}

describe("ResampleDialog", () => {
  beforeEach(() => save.mockClear());

  it("既定は全体。箱を選ぶと全体を覆う値が入り、そのまま同じ格子になる", async () => {
    const { el } = await mount();
    expect(el("range-all").checked).toBe(true);
    const all = el("output").textContent;
    act(() => el("range-box").click());
    expect([0, 1, 2].map((i) => el(`box-size-${i}`).value)).toEqual(["4", "4", "4"]);
    expect(el("output").textContent).toBe(all);
    expect(el("padding").value).toBe("-5");
  });

  it("3D の箱と ROI の中心を受け取り、保存に箱の数値と余白の値を渡す", async () => {
    const box: PatientBox = { center: [1.5, 1.5, 1.5], size: [2, 2, 2], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], frameOfReferenceUid: null };
    const { el, type } = await mount(box, [2, 1, 1]);
    expect(el("range-box").checked).toBe(true);
    act(() => el("roi-center").click());
    expect(el("box-center-0").value).toBe("2");
    type("padding", "-1000");
    await act(async () => {
      el("save").click();
      await new Promise((r) => setTimeout(r, 10));
    });
    const input = save.mock.calls[0][0] as { grid: { dims: number[] }; background: number; derivationDescription: string };
    expect(input.grid.dims).toEqual([2, 2, 2]);
    expect(input.background).toBe(-1000);
    expect(input.derivationDescription).toContain("box center(LPS mm)=(2.0000,1.0000,1.0000)");
  });

  it("画像の外の箱は保存しない。大きさが 0 なら押せない", async () => {
    const { el, type } = await mount({ center: [100, 100, 100], size: [2, 2, 2], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], frameOfReferenceUid: null });
    await act(async () => {
      el("save").click();
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(save).not.toHaveBeenCalled();
    type("box-size-0", "0");
    expect(el("save").disabled).toBe(true);
  });

  it("自動クロップ: 帯の無いデータは全体の値に戻し、理由を出す", async () => {
    const { el, type } = await mount({ center: [0, 0, 0], size: [1, 1, 1], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], frameOfReferenceUid: null });
    type(`box-size-${0}`, "2");
    act(() => el("auto-crop").click());
    expect([0, 1, 2].map((a) => el(`box-size-${a}`).value)).toEqual(["4", "4", "4"]);
    expect([0, 1, 2].map((a) => el(`box-center-${a}`).value)).toEqual(["1.5", "1.5", "1.5"]);
    expect(el("message").textContent).toContain("No constant border");
  });
});
