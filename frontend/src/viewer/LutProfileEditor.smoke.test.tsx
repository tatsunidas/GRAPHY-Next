// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// LUT 詳細設定エディタの DOM 煙テスト: 開く → 三角を足す → 数値で調整 → 取っ手のドラッグ → 元に戻す → 保存（絶対値・相対値）。
// canvas は何もしない偽物に差し替える。既定のまま（既定の LUT・既定の軸）で保存する経路を含む。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { profileAt, type BandPalette, type TrapShape, type UserLut } from "./lutProfile";

const saved: UserLut[] = [];

vi.mock("../api", () => ({
  fetchLutNames: vi.fn(async () => ["Jet"]),
  fetchLutData: vi.fn(async () => ({
    name: "Jet",
    r: Array.from({ length: 256 }, (_, i) => i),
    g: Array.from({ length: 256 }, () => 0),
    b: Array.from({ length: 256 }, (_, i) => 255 - i),
  })),
}));
vi.mock("./userLutStore", () => ({
  saveUserLut: vi.fn(async (l: UserLut) => {
    saved.push(l);
  }),
}));

import { LutProfileEditor } from "./LutProfileEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LO = -1000;
const HI = 3000;
let host: HTMLElement;
let root: Root;
let last: UserLut | null;
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const state = () =>
  JSON.parse(q("lut-editor-state").textContent!) as {
    shapes: number; bands: number; sel: number | null; palette: string; bounds: number[]; curve: boolean; points: number; selPt: number; selBand: number;
  };
// プロットの横位置（コンポーネントの定数と同じ: 幅 560・左右の余白 10）
const px = (v: number) => 10 + ((v - LO) / (HI - LO)) * 540;
const py = (o: number) => 10 + (1 - o) * 204;

const click = (id: string) => act(async () => void q(id).dispatchEvent(new MouseEvent("click", { bubbles: true })));
const ptr = (type: string, x: number, y: number) =>
  act(async () => void q("lut-editor-canvas").dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 })));
async function typeNumber(id: string, v: number) {
  const el = q(id) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, String(v));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => void el.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
}
async function choose(id: string, value: string) {
  const el = q(id) as HTMLSelectElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function open(unit = "HU") {
  last = null;
  await act(async () => {
    root.render(
      createElement(
        I18nProvider,
        null,
        createElement(LutProfileEditor, {
          mode: "tone",
          range: { lo: LO, hi: HI, unit },
          histogram: { counts: Array.from({ length: 64 }, (_, i) => i * i), min: LO, max: HI },
          onChange: (l: UserLut) => {
            last = l;
          },
        }),
      ),
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  saved.length = 0;
  localStorage.setItem("graphy.locale", "ja");
  HTMLCanvasElement.prototype.getContext = (() =>
    new Proxy({}, { get: () => () => undefined, set: () => true })) as never;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("LutProfileEditor（煙テスト）", () => {
  it("開いた時点の既定: 恒等の階調（端で 0 と 1）・白の 1 帯・図形 1 つで、onChange が呼ばれている", async () => {
    await open();
    expect(last).not.toBeNull();
    expect(state()).toMatchObject({ shapes: 1, bands: 1, sel: null });
    expect(profileAt(last!.shapes, LO)).toBe(0);
    expect(profileAt(last!.shapes, HI)).toBe(1);
    expect(profileAt(last!.shapes, 1000)).toBeCloseTo(0.5, 9);
  });

  it("三角を足す → 数値（Level・Height・立ち上がり幅）で調整 → 合成は図形の最大値", async () => {
    await open();
    await click("lut-add-triangle");
    expect(state()).toMatchObject({ shapes: 2, sel: 1 });
    expect(q("lut-shape-panel")).not.toBeNull();
    await typeNumber("lut-field-level", 143);
    await typeNumber("lut-field-height", 0.6);
    const t = last!.shapes[1] as TrapShape;
    expect((t.x0 + t.x3) / 2).toBeCloseTo(143, 6);
    expect(t.height).toBeCloseTo(0.6, 9);
    await typeNumber("lut-field-rise", 100);
    expect((last!.shapes[1] as TrapShape).x1 - (last!.shapes[1] as TrapShape).x0).toBeCloseTo(100, 6);
    // 山（x1）では、恒等の階調（0.5 + (143-1000)/…）より三角の高さのほうが大きい所がある。最大値で合成される
    const x1 = (last!.shapes[1] as TrapShape).x1;
    expect(profileAt(last!.shapes, x1)).toBeCloseTo(Math.max(0.6, profileAt([last!.shapes[0]], x1)), 9);
  });

  it("取っ手のドラッグで山が動き、元に戻すで戻る（正例）。空の所のクリックで選択が外れる（負例ではなく対照）", async () => {
    await open();
    await click("lut-add-triangle");
    const before = (last!.shapes[1] as TrapShape).x1;
    expect(before).toBeCloseTo(1000, 6);
    await ptr("pointerdown", px(1000), py(1));
    await ptr("pointermove", px(1500), py(1));
    await ptr("pointerup", px(1500), py(1));
    const after = last!.shapes[1] as TrapShape;
    expect(after.x1).toBeCloseTo(1500, 0);
    expect(after.x2).toBeCloseTo(1500, 0);
    expect(after.x0).toBeCloseTo(200, 6); // 足は動かない（立ち上がり幅だけが変わる）
    await click("lut-undo");
    expect((last!.shapes[1] as TrapShape).x1).toBeCloseTo(1000, 6);
    // 何も無い所（曲線から遠い）を押すと選択が外れる
    await ptr("pointerdown", px(2900), py(0.2));
    expect(state().sel).toBeNull();
  });

  it("図形の削除、色帯のダブルクリック分割・色の変更・削除", async () => {
    await open();
    await click("lut-add-rectangle");
    await click("lut-shape-delete");
    expect(state()).toMatchObject({ shapes: 1, sel: null });
    const pal = q("lut-editor-palette");
    await act(async () => void pal.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: px(500), clientY: 5 })));
    expect(state().bands).toBe(2);
    expect((last!.palette as BandPalette).bounds[0]).toBeCloseTo(500, 0);
    await click("lut-band-remove");
    expect(state().bands).toBe(1);
  });

  it("保存: 既定のまま（単位あり）は絶対値で、相対値を選ぶと 0〜1 に換算して送る。名前が空なら保存できない（負例）", async () => {
    await open("HU");
    await click("lut-add-triangle");
    await click("lut-save");
    expect(saved).toHaveLength(1);
    expect(saved[0].axis).toEqual({ mode: "absolute", unit: "HU" });
    expect(saved[0].rev).toBe(2); // 保存のたびに版が上がる（2D の colormap 名が変わる）
    expect((saved[0].shapes[1] as TrapShape).x1).toBeCloseTo(1000, 6);
    expect(q("lut-save-msg").textContent).toContain("保存しました");
    await choose("lut-save-axis", "relative");
    await click("lut-save");
    expect(saved[1].axis).toEqual({ mode: "relative" });
    expect((saved[1].shapes[1] as TrapShape).x1).toBeCloseTo(0.5, 9); // (1000-(-1000))/4000
    expect(saved[1].id).toBe(saved[0].id);
    await click("lut-save-as");
    expect(saved[2].id).not.toBe(saved[0].id);
    expect(saved[2].rev).toBe(1);
    await typeNumber("lut-save-name", 0).catch(() => undefined);
    const name = q("lut-save-name") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect((q("lut-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("単位が無い画像（MR など）は、保存の既定が相対値", async () => {
    await open("");
    expect((q("lut-save-axis") as HTMLSelectElement).value).toBe("relative");
  });

  it("既存の LUT から色を取ると、なめらかなグラデーション（階段ではない）になる", async () => {
    await open();
    await choose("lut-palette-from", "Jet");
    const st = state();
    expect(st.palette).toBe("gradient");
    expect(st.bands).toBeGreaterThanOrEqual(2);
    expect(st.bands).toBeLessThanOrEqual(32);
  });
});
