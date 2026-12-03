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
import { evalShape, grayPalette, profileAt, type BandPalette, type Palette, type PointsShape, type TrapShape, type UserLut } from "./lutProfile";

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
    shapes: number; bands: number; sel: number | null; palette: string; bounds: number[]; colors: number[][]; curve: boolean; points: number; selPt: number; selBand: number;
  };
// プロットの横位置（コンポーネントの定数と同じ: 幅 560・左右の余白 10）
const px = (v: number) => 10 + ((v - LO) / (HI - LO)) * 540;
const py = (o: number) => 10 + (1 - o) * 204;

const pptr = (type: string, x: number) =>
  act(async () => void q("lut-editor-palette").dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: 20, button: 0 })));
const pdbl = (x: number) => act(async () => void q("lut-editor-palette").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: x, clientY: 20 })));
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

async function open(unit = "HU", basePalette?: Palette) {
  last = null;
  await act(async () => {
    root.render(
      createElement(
        I18nProvider,
        null,
        createElement(LutProfileEditor, {
          mode: "tone",
          range: { lo: LO, hi: HI, unit },
          basePalette,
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

  it("既存の LUT から色を取ると、なめらかな 8 帯になる（両端の帯は LUT の両端の色）", async () => {
    await open();
    await choose("lut-palette-from", "Jet");
    const st = state();
    expect(st.palette).toBe("gradient");
    expect(st.bands).toBe(8);
    expect(st.colors[0]).toEqual([0, 0, 255]); // モックの LUT: r=i, g=0, b=255-i
    expect(st.colors[7]).toEqual([255, 0, 0]);
  });

  // ───────── 2026-12-03 追加 ─────────

  it("色の既定: 適用中の LUT が Grayscale なら、黒→白のなめらかな 8 帯（真っ白ではない）。省略すれば従来どおり白の 1 帯", async () => {
    await open("HU", grayPalette(LO, HI));
    expect(state().palette).toBe("gradient");
    expect(state().bands).toBe(8);
    expect(state().colors[0]).toEqual([0, 0, 0]);
    expect(state().colors[7]).toEqual([255, 255, 255]);
    await act(async () => root.unmount());
    root = createRoot(host);
    await open("HU");
    expect(state().palette).toBe("bands");
    expect(state().bands).toBe(1);
  });

  it("中央の取っ手（◆）の横ドラッグで、形を保ったまま図形が動く", async () => {
    await open();
    await click("lut-add-triangle"); // 山 1000・足 200〜1800
    await ptr("pointerdown", px(1000), py(0.5));
    await ptr("pointermove", px(1500), py(0.5));
    await ptr("pointerup", px(1500), py(0.5));
    const t = last!.shapes[1] as TrapShape;
    expect(t.x1).toBeCloseTo(1500, 0);
    expect(t.x0).toBeCloseTo(700, 0);
    expect(t.x3).toBeCloseTo(2300, 0);
    expect(t.height).toBe(1); // 縦には動かさない
  });

  it("選択中の帯が文字で分かる。帯の中央のドラッグで、幅を保って左右に動く", async () => {
    await open();
    await pdbl(px(300));
    await pdbl(px(800));
    expect(state().bands).toBe(3);
    await pptr("pointerdown", px(1500)); // 帯 3 を選ぶ（中央のつかみから離れた位置）
    await pptr("pointerup", px(1500));
    expect(q("lut-band-selected").textContent).toContain("3/3");
    await pptr("pointerdown", px(100));
    await pptr("pointerup", px(100));
    expect(q("lut-band-selected").textContent).toContain("1/3");
    // 帯 2 = [300,800]。中央（550）をつかんで +20 px 動かす
    const before = (last!.palette as BandPalette).bounds.slice();
    await pptr("pointerdown", px(550));
    await pptr("pointermove", px(550) + 20);
    await pptr("pointerup", px(550) + 20);
    const after = (last!.palette as BandPalette).bounds;
    const dx = after[0] - before[0];
    expect(dx).toBeGreaterThan(100); // 20 px ≒ 148（4000 ÷ 540 × 20）
    expect(after[1] - before[1]).toBeCloseTo(dx, 6); // 両側の境界が同じだけ動く
    expect(after[1] - after[0]).toBeCloseTo(before[1] - before[0], 6); // 幅が保たれる
    expect(q("lut-band-selected").textContent).toContain("2/3");
  });

  it("色のモード: 段 ⇄ なめらかの切り替えで、境界・色（つまみ）は変わらず、何度往復しても増えない", async () => {
    await open();
    await pdbl(px(1000));
    await act(async () => {
      const el = q("lut-band-color") as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "#ff0000");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const before = { b: state().bounds.slice(), c: JSON.stringify(state().colors), n: state().bands };
    for (let k = 0; k < 3; k++) {
      await choose("lut-palette-mode", "gradient");
      expect(state().palette).toBe("gradient");
      expect(last!.palette.smooth).toBe(true);
      await choose("lut-palette-mode", "bands");
      expect(state().palette).toBe("bands");
    }
    expect(state().bounds).toEqual(before.b);
    expect(JSON.stringify(state().colors)).toBe(before.c);
    expect(state().bands).toBe(before.n);
  });

  it("折れ線モード: 上に張り付いた恒等ランプの右端を、点のドラッグで下げられる（図形では下げられなかった）", async () => {
    await open();
    expect(profileAt(last!.shapes, HI)).toBe(1); // 右端は 1 に張り付いている
    await click("lut-mode-curve");
    expect(state().curve).toBe(true);
    expect(q("lut-curve-panel")).not.toBeNull();
    expect((host.querySelector('[data-testid="lut-add-triangle"]'))).toBeNull(); // 図形の追加は出ない
    expect(state().points).toBeGreaterThanOrEqual(2);
    // 右端の点（HI, 1）を y=0 までドラッグ
    await ptr("pointerdown", px(HI), py(1));
    await ptr("pointermove", px(HI), py(0));
    await ptr("pointerup", px(HI), py(0));
    expect(profileAt(last!.shapes, HI)).toBeCloseTo(0, 6);
    // 反対の端（LO, 0）は変わらない
    expect(profileAt(last!.shapes, LO)).toBeCloseTo(0, 6);
  });

  it("折れ線モード: 曲線の線上を押すと点が増え、そのままドラッグで動く。右クリックで削除。スプラインに切り替えられる", async () => {
    await open();
    await click("lut-mode-curve");
    const n0 = state().points;
    // 線上（x=1000, y=0.5）を押して、y=0.9 までドラッグ
    await ptr("pointerdown", px(1000), py(0.5));
    expect(state().points).toBe(n0 + 1);
    await ptr("pointermove", px(1000), py(0.9));
    await ptr("pointerup", px(1000), py(0.9));
    expect(profileAt(last!.shapes, 1000)).toBeCloseTo(0.9, 1);
    // スプライン
    expect((q("lut-curve-spline") as HTMLInputElement).disabled).toBe(false);
    await click("lut-curve-spline");
    expect((last!.shapes[0] as PointsShape).spline).toBe(true);
    // 制御点は必ず通る
    expect(evalShape(last!.shapes[0], 1000)).toBeCloseTo(0.9, 1);
    // 右クリックで削除（その点の上で）
    const ctxmenu = (x: number, y: number) =>
      act(async () => void q("lut-editor-canvas").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 })));
    await ctxmenu(px(1000), py(0.9));
    expect(state().points).toBe(n0);
    // 曲線から離れた所のダブルクリックで、その位置に点を足す
    const dbl = (x: number, y: number) => act(async () => void q("lut-editor-canvas").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: x, clientY: y })));
    await dbl(px(2500), py(0.1));
    expect(state().points).toBe(n0 + 1);
  });

  it("折れ線モード: 点の数値（x・y）で編集でき、図形に戻すと切替前の図形になる。元に戻すでも図形に戻る", async () => {
    await open();
    await click("lut-add-triangle");
    expect(state().shapes).toBe(2);
    await click("lut-mode-curve");
    expect(state().shapes).toBe(1);
    await typeNumber("lut-field-point-y", 0.5);
    expect((last!.shapes[0] as PointsShape).pts[0].y).toBeCloseTo(0.5, 9);
    // 図形に戻す（確認 → はい）
    await click("lut-mode-shape");
    expect(q("lut-leave-confirm")).not.toBeNull();
    await click("lut-leave-yes");
    expect(state().curve).toBe(false);
    expect(state().shapes).toBe(2);
    // もう一度折れ線にして、元に戻す
    await click("lut-mode-curve");
    expect(state().curve).toBe(true);
    await click("lut-undo");
    expect(state().curve).toBe(false);
    expect(state().shapes).toBe(2);
  });

  it("なめらか 8 帯: 境界のつまみをドラッグすると、その境界だけが動く（つまみは増えない・重ならない）", async () => {
    await open("HU", grayPalette(LO, HI));
    const before = state().bounds.slice();
    expect(before.length).toBe(7);
    const i = 3;
    const x0 = px(before[i]);
    await pptr("pointerdown", x0);
    await pptr("pointermove", x0 + 20);
    await pptr("pointerup", x0 + 20);
    const after = state().bounds;
    expect(after.length).toBe(7);
    expect(after[i] - before[i]).toBeGreaterThan(100); // 20 px ≒ 148
    expect(after.filter((_, k) => k !== i)).toEqual(before.filter((_, k) => k !== i));
    expect(state().bands).toBe(8);
  });

  it("なめらか: 帯の中央のつかみのドラッグで、帯が幅を保って動く。色（中心の色）はその帯のまま", async () => {
    await open("HU", grayPalette(LO, HI));
    const before = state().bounds.slice();
    const colors = JSON.stringify(state().colors);
    // 帯 4 = [bounds[3], bounds[4]]。中央をつかんで +20 px
    const cx = px((before[3] + before[4]) / 2);
    await pptr("pointerdown", cx);
    await pptr("pointermove", cx + 20);
    await pptr("pointerup", cx + 20);
    const after = state().bounds;
    const dx = after[3] - before[3];
    expect(dx).toBeGreaterThan(100);
    expect(after[4] - before[4]).toBeCloseTo(dx, 6);
    expect(after[4] - after[3]).toBeCloseTo(before[4] - before[3], 6);
    expect(JSON.stringify(state().colors)).toBe(colors);
    expect(state().bands).toBe(8);
  });

  it("境界の上・近くでダブルクリックしても帯は増えない。境界の無い所のダブルクリックは帯を割る（従来どおり）", async () => {
    await open("HU", grayPalette(LO, HI));
    const b = state().bounds.slice();
    await pdbl(px(b[2])); // 境界の真上
    await pdbl(px(b[2]) + 6); // 境界の近く
    expect(state().bands).toBe(8);
    await pdbl(px((b[2] + b[3]) / 2) - 15); // 帯の中（境界から 8 px 以上離れた所）
    expect(state().bands).toBe(9);
  });

  it("境界をドラッグした直後のダブルクリック（つかみ直し）でも、帯は増えない", async () => {
    await open("HU", grayPalette(LO, HI));
    const x0 = px(state().bounds[3]);
    await pptr("pointerdown", x0);
    await pptr("pointermove", x0 + 30);
    await pptr("pointerup", x0 + 30);
    await pdbl(px(HI - 200)); // 境界から離れた所でも、ドラッグの直後のダブルクリックは割らない
    expect(state().bands).toBe(8);
  });
});
