// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// しきい値サーフェスのダイアログの DOM 煙テスト: 作成の実体は偽物（onCreate）。
// 既定のまま［作成］→ 1 面だけ外して［作成］→ 計算中の［中止］→ メモリ不足の表示、を通す。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { ThresholdSurfaceDialog, type ThresholdSurfaceDialogProps } from "./ThresholdSurfaceDialog";
import type { CreateOutcome, SurfaceRowSpec } from "./thresholdSurfaceCommands";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const click = async (id: string) => act(async () => q(id)!.click());
const setNum = async (id: string, v: number) => {
  const el = q(id) as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(el, String(v));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

async function mount(over: Partial<ThresholdSurfaceDialogProps> = {}) {
  const onCreate = vi.fn(async (rows: SurfaceRowSpec[]): Promise<CreateOutcome> => ({
    ok: true,
    results: rows.map((_, i) => ({ status: "ok" as const, objectId: `mesh-${i + 1}`, triangles: 10, areaMm2: 5, closed: true })),
  }));
  const onAbort = vi.fn();
  const onClose = vi.fn();
  const props: ThresholdSurfaceDialogProps = {
    geom: { dims: [64, 64, 40], spacing: [0.7, 0.7, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
    initial: [40, 240],
    range: [-1000, 3000],
    unit: "HU",
    memory: { fits: true, neededMb: 300 },
    onCreate,
    onAbort,
    onClose,
    ...over,
  };
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(ThresholdSurfaceDialog, props)));
  });
  return { onCreate, onAbort, onClose };
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("ThresholdSurfaceDialog", () => {
  it("既定のまま開く: 2 面とも有効で、初期しきい値は窓の中心と上端。注記と単位が出る", async () => {
    await mount();
    expect(q("tsurf-dialog")).not.toBeNull();
    expect((q("tsurf-row-1-enabled") as HTMLInputElement).checked).toBe(true);
    expect((q("tsurf-row-2-enabled") as HTMLInputElement).checked).toBe(true);
    expect((q("tsurf-row-1-threshold") as HTMLInputElement).value).toBe("40");
    expect((q("tsurf-row-2-threshold") as HTMLInputElement).value).toBe("240");
    expect(host.textContent).toContain("HU");
    expect(host.textContent).toMatch(/しきい値で形が変わります|depends on the threshold/);
    expect(q("tsurf-unavailable")).toBeNull();
  });

  it("既定のまま［作成］すると 2 行で呼ばれ、結果を表示する（既定: 平滑化あり・最大の連結成分はオフ）", async () => {
    const m = await mount();
    await click("tsurf-create");
    expect(m.onCreate).toHaveBeenCalledTimes(1);
    const [rows, opts] = m.onCreate.mock.calls[0] as unknown as [SurfaceRowSpec[], { smooth: boolean }];
    expect(rows.map((r) => r.threshold)).toEqual([40, 240]);
    expect(rows.map((r) => r.largestOnly)).toEqual([false, false]);
    expect(rows[0].opacity).toBeLessThan(rows[1].opacity); // 皮膚は半透明・骨は不透明
    expect(rows[0].color).toHaveLength(3);
    expect(opts).toEqual({ smooth: true, resolution: 1 });
    expect(q("tsurf-result")!.textContent).toMatch(/2/);
  });

  it("解像度の既定は「元」。1/2 を選ぶと画素の大きさの表示が変わり、作成に渡る", async () => {
    const m = await mount();
    const sel = q("tsurf-resolution") as HTMLSelectElement;
    expect(sel.value).toBe("1");
    expect(q("tsurf-resolution-spacing")!.textContent).toBe("0.7×0.7×1 mm");
    await act(async () => {
      sel.value = "2";
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    // 0.7×0.7×1 mm の 1/2: x・y は 2 画素を 1 つに、z（もともと粗い）はそのまま
    expect(q("tsurf-resolution-spacing")!.textContent).toBe("0.7×0.7×1 → 1.4×1.4×1 mm");
    await click("tsurf-create");
    expect((m.onCreate.mock.calls[0] as unknown[])[1]).toEqual({ smooth: true, resolution: 2 });
  });

  it("面 2 を外して、しきい値を変えて［作成］すると 1 行だけ。両方外すと［作成］は押せない", async () => {
    const m = await mount();
    await click("tsurf-row-2-enabled");
    await setNum("tsurf-row-1-threshold", -350);
    await click("tsurf-create");
    const [rows] = m.onCreate.mock.calls[0] as unknown as [SurfaceRowSpec[]];
    expect(rows).toHaveLength(1);
    expect(rows[0].threshold).toBe(-350);
    await click("tsurf-row-1-enabled");
    expect((q("tsurf-create") as HTMLButtonElement).disabled).toBe(true);
  });

  it("計算中は進捗と［中止］。中止すると『面は追加していません』と表示する", async () => {
    let reject: (v: CreateOutcome) => void = () => {};
    const onCreate = vi.fn((_r: SurfaceRowSpec[], _o: { smooth: boolean }, onProgress: (p: number) => void) => {
      onProgress(0.4);
      return new Promise<CreateOutcome>((res) => (reject = res));
    });
    const m = await mount({ onCreate });
    await click("tsurf-create");
    expect(q("tsurf-progress")!.textContent).toMatch(/40/);
    expect((q("tsurf-create") as HTMLButtonElement).disabled).toBe(true);
    await click("tsurf-cancel");
    expect(m.onAbort).toHaveBeenCalledTimes(1);
    await act(async () => reject({ ok: false, error: "aborted" }));
    expect(q("tsurf-progress")).toBeNull();
    expect(q("tsurf-result")!.textContent).toMatch(/追加していません|No surface was added/);
  });

  it("メモリ不足は理由つきで表示し、［作成］を押せなくする。面ができなかった行は件数で知らせる", async () => {
    await mount({ memory: { fits: false, neededMb: 3100 } });
    expect(q("tsurf-unavailable")!.textContent).toContain("3100");
    expect((q("tsurf-create") as HTMLButtonElement).disabled).toBe(true);
    act(() => root.unmount());
    root = createRoot(host);
    const onCreate = vi.fn(async (): Promise<CreateOutcome> => ({ ok: true, results: [{ status: "ok", objectId: "mesh-1", triangles: 1, areaMm2: 1, closed: true }, { status: "empty" }] }));
    await mount({ onCreate });
    await click("tsurf-create");
    expect(q("tsurf-result")!.textContent).toMatch(/1.*1/);
  });

  it("三角形が上限を超えたときは、数と上限を示して何も足さない", async () => {
    const onCreate = vi.fn(async (): Promise<CreateOutcome> => ({ ok: false, error: "too-many-triangles", triangles: 5448352, maxTriangles: 3000000 }));
    await mount({ onCreate });
    await click("tsurf-create");
    const t = q("tsurf-result")!.textContent ?? "";
    expect(t).toContain("5,448,352");
    expect(t).toContain("3,000,000");
  });
});
