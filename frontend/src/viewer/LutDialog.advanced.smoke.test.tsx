// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// LUT ダイアログの DOM 煙テスト: 詳細設定の無い呼び出し（フュージョン等）はタブを出さない／詳細設定のタブで
// 三角を足すと適用先へ絶対値の LUT と範囲が届く／自作 LUT の行を適用すると、適用先の範囲へ換算されて届く／削除。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { defaultLut, toRelative, type PointsShape, type UserLut } from "./lutProfile";

const deleted: string[] = [];
const REL: UserLut = { ...toRelative(defaultLut("相対の LUT", 0, 100, { mode: "absolute", unit: "HU" }), 0, 100), id: "rel00001" };
// 絶対値（Bq/ml・作成した範囲 0〜90000）。適用先の単位（HU）と違うので、範囲（-200〜800）へ相対値として当たる
const ABSBQ: UserLut = { ...defaultLut("絶対の LUT", 0, 90000, { mode: "absolute", unit: "BQML" }), id: "abs00001" };
// 絶対値（HU）。適用先の単位と同じなので、そのまま当たる
const ABSHU: UserLut = { ...defaultLut("HU の LUT", -1000, 3000, { mode: "absolute", unit: "HU" }), id: "abs00002" };

vi.mock("../api", () => ({
  fetchLutNames: vi.fn(async () => ["Jet"]),
  fetchLutData: vi.fn(async () => ({ name: "Jet", r: Array(256).fill(1), g: Array(256).fill(2), b: Array(256).fill(3) })),
}));
vi.mock("./userLutStore", () => ({
  useUserLuts: (enabled = true) => (enabled ? [REL, ABSBQ, ABSHU] : []),
  saveUserLut: vi.fn(async () => undefined),
  deleteUserLut: vi.fn(async (id: string) => {
    deleted.push(id);
  }),
}));

import { LutDialog } from "./LutDialog";
import type { LutRoiResult } from "./lutRoiHistogramCore";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null) => act(async () => void el!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const observed: string[] = []; // 遅延ロードの observer に登録された行（data-lut）
const applied: { lut: UserLut; range: { lo: number; hi: number } }[] = [];
const ctx = { lo: -200, hi: 800, unit: "HU", histogram: { counts: Array(256).fill(1), min: -200, max: 800 }, slices: 1 };

async function open(withAdvanced: boolean, initialTab?: "presets" | "advanced") {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  await act(async () => {
    root.render(
      createElement(
        I18nProvider,
        null,
        createElement(LutDialog, {
          currentLutName: null,
          initialTab,
          onSelect,
          onClose,
          advanced: withAdvanced
            ? {
                mode: "tone",
                applyOnOpen: false,
                canSeries: true,
                loadContext: async () => ctx,
                onApplyUserLut: (lut: UserLut, range: { lo: number; hi: number }) => void applied.push({ lut, range }),
              }
            : undefined,
        }),
      ),
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return { onSelect, onClose };
}

beforeEach(() => {
  applied.length = 0;
  deleted.length = 0;
  localStorage.setItem("graphy.locale", "ja");
  // canvas の偽物: 描画の命令は何もしない。createImageData だけは data を持つ物を返す（ColorBar が使う）。
  HTMLCanvasElement.prototype.getContext = (() =>
    new Proxy({}, {
      get: (_t, k) => (k === "createImageData" ? () => ({ data: new Uint8ClampedArray(1024) }) : () => undefined),
      set: () => true,
    })) as never;
  observed.length = 0;
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
    observe(el: Element) {
      observed.push((el as HTMLElement).dataset.lut ?? "");
    }
    disconnect() {}
    unobserve() {}
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("LutDialog の詳細設定", () => {
  it("advanced を渡さない呼び出し（フュージョンなど）は、タブも自作 LUT の一覧も出ない（従来どおり）", async () => {
    await open(false);
    expect(q("lut-dialog")).not.toBeNull();
    expect(q("lut-tab-advanced")).toBeNull();
    expect(q("lut-user-group")).toBeNull();
    expect(q("lut-apply-button")).not.toBeNull();
  });

  it("詳細設定のタブ: 開いただけでは適用されず、曲線の線上を押して点を足すと、絶対値の LUT と範囲が届く。バックドロップは操作を通す", async () => {
    await open(true);
    expect(q("lut-tab-advanced")).not.toBeNull();
    await click(q("lut-tab-advanced"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(q("lut-editor")).not.toBeNull();
    expect(applied).toHaveLength(0); // applyOnOpen=false
    expect((q("lut-dialog")!.parentElement as HTMLElement).style.pointerEvents).toBe("none");
    // 範囲 -200〜800 の中央（300）の、恒等の線上（y=0.5）を押す → 点が増える
    const cv = q("lut-editor-canvas")!;
    await act(async () => void cv.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 10 + 0.5 * 540, clientY: 10 + 0.5 * 204, button: 0 })));
    await act(async () => void cv.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 10 + 0.5 * 540, clientY: 10 + 0.5 * 204, button: 0 })));
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    expect(applied.length).toBeGreaterThan(0);
    const last = applied[applied.length - 1];
    expect(last.range).toEqual({ lo: -200, hi: 800 });
    expect(last.lut.axis).toEqual({ mode: "absolute", unit: "HU" });
    expect(last.lut.shapes).toHaveLength(1); // 折れ線 1 本（既定）
    const pts = (last.lut.shapes[0] as PointsShape).pts;
    expect(pts).toHaveLength(3);
    expect(pts[1].x).toBeCloseTo(300, 6); // 範囲（-200〜800）の中央
    expect(pts[1].y).toBeCloseTo(0.5, 6);
  });

  it("自作 LUT（相対値）の行を適用すると、適用先の範囲（-200〜800）へ換算された絶対値の LUT が届き、ダイアログが閉じる", async () => {
    const { onClose, onSelect } = await open(true);
    expect(q("lut-user-group")).not.toBeNull();
    await click(host.querySelector('[data-user-lut="rel00001"]'));
    await click(q("lut-apply-button"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(onSelect).not.toHaveBeenCalled(); // 通常の LUT の経路には流れない
    expect(applied).toHaveLength(1);
    expect(applied[0].range).toEqual({ lo: -200, hi: 800 });
    expect(applied[0].lut.axis).toEqual({ mode: "absolute", unit: "HU" });
    // 相対 [0,1] の恒等の折れ線（0→1）は、-200〜800 に伸びる
    const pts = (applied[0].lut.shapes[0] as PointsShape).pts;
    expect(pts[0].x).toBeCloseTo(-200, 6);
    expect(pts[pts.length - 1].x).toBeCloseTo(800, 6);
    expect(onClose).toHaveBeenCalled();
  });

  it("適用中の自作 LUT（current）を渡すと、詳細設定を開き直したとき既定の LUT ではなくそこから続けられる", async () => {
    const cur: UserLut = {
      ...defaultLut("適用中", -200, 800, { mode: "absolute", unit: "HU" }),
      shapes: [
        { kind: "trap", x0: 0, x1: 100, x2: 100, x3: 200, height: 0.5, edge: "linear", invert: false, openLeft: false, openRight: false },
        { kind: "trap", x0: 300, x1: 300, x2: 400, x3: 400, height: 1, edge: "linear", invert: false, openLeft: false, openRight: false },
      ],
    };
    await act(async () => {
      root.render(
        createElement(
          I18nProvider,
          null,
          createElement(LutDialog, {
            currentLutName: null,
            onSelect: vi.fn(),
            onClose: vi.fn(),
            initialTab: "advanced",
            advanced: { mode: "tone", applyOnOpen: false, canSeries: false, current: cur, loadContext: async () => ctx, onApplyUserLut: () => undefined },
          }),
        ),
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(q("lut-editor")).not.toBeNull();
    const st = JSON.parse(q("lut-editor-state")!.textContent!);
    expect(st.shapes).toBe(1); // 複数図形の LUT は、開くと 1 本の折れ線になる
    expect(st.points).toBeGreaterThan(2); // 既定（2 点）ではなく、適用中の LUT の形（図形の合成）
    expect((q("lut-save-name") as HTMLInputElement).value).toBe("適用中");
  });

  it("自作 LUT の削除ボタンで削除が呼ばれる", async () => {
    await open(true);
    await click(q("lut-user-delete-rel00001"));
    expect(deleted).toEqual(["rel00001"]);
  });

  it("範囲を読めないとき（画像が取れない）は、詳細設定がエラーを出し、エディタを出さない（負例）", async () => {
    const onClose = vi.fn();
    await act(async () => {
      root.render(
        createElement(
          I18nProvider,
          null,
          createElement(LutDialog, {
            currentLutName: null,
            onSelect: vi.fn(),
            onClose,
            advanced: { mode: "tone", applyOnOpen: false, canSeries: false, loadContext: async () => null, onApplyUserLut: () => undefined },
          }),
        ),
      );
    });
    await click(q("lut-tab-advanced"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(q("lut-advanced-error")).not.toBeNull();
    expect(q("lut-editor")).toBeNull();
  });

  it("詳細設定のタブで開いてから Presets へ切り替えると、一覧の行が遅延ロードの observer に登録される（カラーバーが空のままにならない）", async () => {
    await open(true, "advanced");
    expect(q("lut-editor")).not.toBeNull();
    expect(observed).toHaveLength(0); // 詳細設定のタブには一覧が無い
    await click(q("lut-tab-presets"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(observed).toContain("Jet");
    expect(observed).toContain("__gray__");
  });

  it("Presets で開く（従来）も登録される", async () => {
    await open(true);
    expect(observed).toContain("Jet");
  });

  it("一覧の行に、単位（相対・絶対の単位）が出る", async () => {
    await open(true);
    expect(host.querySelector('[data-user-lut="rel00001"]')!.textContent).toContain("相対の LUT · 相対");
    expect(host.querySelector('[data-user-lut="abs00001"]')!.textContent).toContain("絶対の LUT · BQML");
  });

  it("単位が違う絶対値の LUT（BQML → HU の適用先）は、作成した範囲から適用先の範囲（-200〜800）へ換算して当たる。単位が同じ（HU）はそのまま", async () => {
    await open(true);
    await click(host.querySelector('[data-user-lut="abs00001"]'));
    await click(q("lut-apply-button"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    const conv = applied[applied.length - 1];
    expect(conv.lut.axis).toEqual({ mode: "absolute", unit: "HU" });
    expect(conv.lut.range).toEqual([-200, 800]);
    const pts = (conv.lut.shapes[0] as PointsShape).pts;
    expect(pts[0].x).toBeCloseTo(-200, 9);
    expect(pts[pts.length - 1].x).toBeCloseTo(800, 9);
    applied.length = 0;
    await open(true);
    await click(host.querySelector('[data-user-lut="abs00002"]'));
    await click(q("lut-apply-button"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    const same = applied[applied.length - 1];
    expect((same.lut.shapes[0] as PointsShape).pts[0].x).toBe(-1000); // 数値のまま
    expect((same.lut.shapes[0] as PointsShape).pts[1].x).toBe(3000);
  });

  it("エディタで別の単位の LUT を開く: 作った範囲 → いまの範囲（-200〜800）へ換算して開き、注記が出る。単位が同じ・相対値は注記なし", async () => {
    await open(true);
    await click(q("lut-tab-advanced"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    const sel = q("lut-edit-select") as HTMLSelectElement;
    const choose = async (v: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, v);
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
    };
    await choose("abs00001"); // BQML（作成した範囲 0〜90000）→ 適用先は HU（-200〜800）
    expect(q("lut-edit-converted-note")).not.toBeNull();
    expect((q("lut-field-point-x") as HTMLInputElement).value).toBe("-200"); // 先頭の点（作成範囲の下端）→ 適用先の下端
    await choose("abs00002"); // HU（作成した範囲 -1000〜3000）: 同じ単位 → そのまま（-1000）
    expect(q("lut-edit-converted-note")).toBeNull();
    expect((q("lut-field-point-x") as HTMLInputElement).value).toBe("-1000");
    await choose("rel00001"); // 相対値 → 範囲（-200）へ伸ばす。注記なし
    expect(q("lut-edit-converted-note")).toBeNull();
    expect((q("lut-field-point-x") as HTMLInputElement).value).toBe("-200");
  });

  it("ヒストグラムの対象を ROI 内に切り替えても、編集中のカーブは残る。空のときは理由を出す", async () => {
    let result: LutRoiResult = { ok: true, counts: Array(256).fill(0).map((_, i) => (i === 40 ? 10 : 0)), pixels: 10, outOfRange: 0, excluded: 1 };
    let listener: () => void = () => undefined;
    const roi = {
      targets: ["selected", "group"] as const,
      subscribe: (l: () => void) => {
        listener = l;
        return () => undefined;
      },
      groups: () => [],
      compute: vi.fn(async () => result),
    };
    const settle = () =>
      act(async () => {
        await new Promise((r) => setTimeout(r, 250));
      });
    await act(async () => {
      root.render(
        createElement(
          I18nProvider,
          null,
          createElement(LutDialog, {
            currentLutName: null,
            onSelect: vi.fn(),
            onClose: vi.fn(),
            initialTab: "advanced",
            advanced: { mode: "tone", applyOnOpen: false, canSeries: false, loadContext: async () => ctx, onApplyUserLut: () => undefined, roi },
          }),
        ),
      );
    });
    await settle();
    expect(roi.compute).not.toHaveBeenCalled(); // 「すべての画素」では計算しない
    expect((q("lut-hist-group") as HTMLButtonElement).disabled).toBe(true);
    const cv = q("lut-editor-canvas")!;
    await act(async () => void cv.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 10 + 0.5 * 540, clientY: 10 + 0.5 * 204, button: 0 })));
    await act(async () => void cv.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 10 + 0.5 * 540, clientY: 10 + 0.5 * 204, button: 0 })));
    const points = () => JSON.parse(q("lut-editor-state")!.textContent!).points;
    expect(points()).toBe(3);
    await click(q("lut-hist-selected"));
    await settle();
    expect(q("lut-hist-status")!.dataset.pixels).toBe("10");
    expect(q("lut-hist-status")!.textContent).toContain("対象外の ROI: 1");
    expect(points()).toBe(3);
    result = { ok: false, reason: "noSelection", excluded: 0 };
    await act(async () => listener());
    await settle();
    expect(q("lut-hist-status")!.dataset.state).toBe("noSelection");
    expect(q("lut-hist-status")!.textContent).toContain("ROI が選択されていません");
    await click(q("lut-hist-all"));
    expect(q("lut-hist-status")).toBeNull();
    expect(points()).toBe(3);
  });
});
