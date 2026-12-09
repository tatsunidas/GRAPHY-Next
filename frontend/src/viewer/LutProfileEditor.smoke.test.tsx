// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// LUT 詳細設定エディタの DOM 煙テスト: 開く（既定は折れ線）→ 点の追加・ドラッグ → 図形（はめ込み）→ 保存（絶対値・相対値）。
// canvas は何もしない偽物に差し替える。既定のまま（既定の LUT・既定の軸）で保存する経路を含む。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { defaultLut, evalShape, grayPalette, presetToUserLut, profileAt, type BandPalette, type Palette, type PointsShape, type UserLut } from "./lutProfile";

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
let changes = 0; // onChange が呼ばれた回数（図形の操作中は曲線が変わらない＝増えないことの確認）
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const state = () =>
  JSON.parse(q("lut-editor-state").textContent!) as {
    shapes: number; bands: number; palette: string; bounds: number[]; colors: number[][]; curve: boolean; tool: string; stamp: boolean; points: number; selPt: number; selBand: number;
  };
// プロットの横位置（コンポーネントの定数と同じ: 幅 560・左右の余白 10）
const px = (v: number) => 10 + ((v - LO) / (HI - LO)) * 540;
const py = (o: number) => 10 + (1 - o) * 204;

const pptr = (type: string, x: number) =>
  act(async () => void q("lut-editor-palette").dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: 20, button: 0 })));
// 色の中心の▲の行（帯の下）
const pptrTri = (type: string, x: number) =>
  act(async () => void q("lut-editor-palette").dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: 36, button: 0 })));
// 縦の色帯（トーンカーブ）: 値 → 画面の高さ（カーブの縦軸と同じ。上が高い）。w は帯を横切る位置
const vy = (v: number) => 10 + 204 - ((v - LO) / (HI - LO)) * 204;
const vptr = (type: string, v: number, w = 20) =>
  act(async () => void q("lut-editor-palette").dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: w, clientY: vy(v), button: 0 })));
const vtri = (type: string, v: number) => vptr(type, v, 36); // ▲ の列（帯の右側）
const vdbl = (v: number) => act(async () => void q("lut-editor-palette").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 20, clientY: vy(v) })));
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

let editorWindow: { lo: number; hi: number } | null = null; // 表示中の窓（トーンカーブの初期値）
let editorMode: "tone" | "opacity" = "opacity"; // 既存の色帯のテストは横向き（不透明度カーブ）。縦向き（トーンカーブ）は個別のテストで "tone" にする
async function open(unit = "HU", basePalette?: Palette, initial?: UserLut) {
  last = null;
  changes = 0;
  await act(async () => {
    root.render(
      createElement(
        I18nProvider,
        null,
        createElement(LutProfileEditor, {
          mode: editorMode,
          defaultWindow: editorWindow,
          range: { lo: LO, hi: HI, unit },
          basePalette,
          initial,
          histogram: { counts: Array.from({ length: 64 }, (_, i) => i * i), min: LO, max: HI },
          onChange: (l: UserLut) => {
            last = l;
            changes++;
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
  editorMode = "opacity";
  editorWindow = null;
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
  it("保存: 既定のまま（単位あり）は絶対値で、相対値を選ぶと 0〜1 に換算して送る。名前が空なら保存できない（負例）", async () => {
    await open("HU");
    await ptr("pointerdown", px(1000), py(0.5)); // 線上を押して点を足す（x=1000）
    await ptr("pointerup", px(1000), py(0.5));
    await click("lut-save");
    expect(saved).toHaveLength(1);
    expect(saved[0].axis).toEqual({ mode: "absolute", unit: "HU" });
    expect(saved[0].rev).toBe(2); // 保存のたびに版が上がる（2D の colormap 名が変わる）
    expect((saved[0].shapes[0] as PointsShape).pts.some((p) => Math.abs(p.x - 1000) < 1e-6)).toBe(true);
    expect(q("lut-save-msg").textContent).toContain("保存しました");
    await choose("lut-save-axis", "relative");
    await click("lut-save");
    expect(saved[1].axis).toEqual({ mode: "relative" });
    expect((saved[1].shapes[0] as PointsShape).pts.some((p) => Math.abs(p.x - 0.5) < 1e-9)).toBe(true); // (1000-(-1000))/4000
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

  // ───────── 折れ線が既定・図形は「はめ込み型」 ─────────

  it("既定は折れ線（恒等の 2 点）・白の 1 帯。折れ線の道具で開き、onChange が呼ばれている", async () => {
    await open();
    expect(last).not.toBeNull();
    expect(state()).toMatchObject({ shapes: 1, bands: 1, curve: true, tool: "curve", stamp: false, points: 2 });
    expect(last!.shapes[0].kind).toBe("points");
    expect(profileAt(last!.shapes, LO)).toBe(0);
    expect(profileAt(last!.shapes, HI)).toBe(1);
    expect(profileAt(last!.shapes, 1000)).toBeCloseTo(0.5, 9);
    expect(q("lut-curve-panel")).not.toBeNull();
  });

  it("折れ線: 右端が 1 に張り付いた恒等ランプの右端の点を、ドラッグで下げられる", async () => {
    await open();
    expect(profileAt(last!.shapes, HI)).toBe(1);
    await ptr("pointerdown", px(HI), py(1));
    await ptr("pointermove", px(HI), py(0));
    await ptr("pointerup", px(HI), py(0));
    expect(profileAt(last!.shapes, HI)).toBeCloseTo(0, 6);
    expect(profileAt(last!.shapes, LO)).toBeCloseTo(0, 6);
  });

  it("折れ線: 曲線の線上を押すと点が増え、そのままドラッグで動く。右クリックで削除。スプライン。離れた所のダブルクリックで点を足す", async () => {
    await open();
    const n0 = state().points;
    await ptr("pointerdown", px(1000), py(0.5));
    expect(state().points).toBe(n0 + 1);
    await ptr("pointermove", px(1000), py(0.9));
    await ptr("pointerup", px(1000), py(0.9));
    expect(profileAt(last!.shapes, 1000)).toBeCloseTo(0.9, 1);
    expect((q("lut-curve-spline") as HTMLInputElement).disabled).toBe(false);
    await click("lut-curve-spline");
    expect((last!.shapes[0] as PointsShape).spline).toBe(true);
    expect(evalShape(last!.shapes[0], 1000)).toBeCloseTo(0.9, 1);
    const ctxmenu = (x: number, y: number) =>
      act(async () => void q("lut-editor-canvas").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 })));
    await ctxmenu(px(1000), py(0.9));
    expect(state().points).toBe(n0);
    const dbl = (x: number, y: number) => act(async () => void q("lut-editor-canvas").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: x, clientY: y })));
    await dbl(px(2500), py(0.1));
    expect(state().points).toBe(n0 + 1);
  });

  it("折れ線: 点の数値（x・y）で編集できる。元に戻す", async () => {
    await open();
    await typeNumber("lut-field-point-y", 0.5);
    expect((last!.shapes[0] as PointsShape).pts[0].y).toBeCloseTo(0.5, 9);
    await click("lut-undo");
    expect((last!.shapes[0] as PointsShape).pts[0].y).toBeCloseTo(0, 9);
  });

  it("図形の道具: 図形を選んでも、動かしても、数値を変えても、曲線は変わらず onChange も呼ばれない", async () => {
    await open();
    const before = JSON.stringify(last!.shapes);
    const n = changes;
    await click("lut-mode-shape");
    expect(state()).toMatchObject({ tool: "shape", curve: false, stamp: false });
    expect(q("lut-shape-panel")).toBeNull();
    await click("lut-add-triangle"); // 山 1000・足 200〜1800（範囲の中央に置く）
    expect(state().stamp).toBe(true);
    expect(q("lut-shape-panel")).not.toBeNull();
    await typeNumber("lut-field-level", 143);
    await typeNumber("lut-field-height", 0.6);
    await typeNumber("lut-field-rise", 100);
    // ◆（中央の取っ手）を横にドラッグして動かす
    const lvl = Number((q("lut-field-level") as HTMLInputElement).value);
    await ptr("pointerdown", px(lvl), py(0.3)); // 高さ 0.6 の中央 = 0.3
    await ptr("pointermove", px(lvl + 500), py(0.3));
    await ptr("pointerup", px(lvl + 500), py(0.3));
    expect(Number((q("lut-field-level") as HTMLInputElement).value)).toBeCloseTo(lvl + 500, 0); // 図形は動いた
    expect(JSON.stringify(last!.shapes)).toBe(before); // 曲線は同じ
    expect(changes).toBe(n); // 曲線は一度も更新されていない
  });

  it("［はめ込む］: 図形の区間（Lower〜Upper）の中だけが図形の値になり、外は曲線のまま（手計算）。はめ込み後も図形は残る", async () => {
    await open();
    await click("lut-mode-shape");
    await click("lut-add-rectangle");
    await typeNumber("lut-field-lower", 500);
    await typeNumber("lut-field-upper", 1500);
    expect(q("lut-stamp-interval").textContent).toContain("500");
    await click("lut-stamp-apply");
    const f = (x: number) => profileAt(last!.shapes, x);
    expect(f(1000)).toBeCloseTo(1, 6); // 区間の中 = 矩形の高さ 1（曲線なら 0.5）
    expect(f(500)).toBeCloseTo(1, 6);
    expect(f(1500)).toBeCloseTo(1, 6);
    expect(f(0)).toBeCloseTo(0.25, 6); // 区間の外 = 曲線（(0+1000)/4000）
    expect(f(499)).toBeCloseTo(0.37475, 3);
    expect(f(1501)).toBeCloseTo(0.62525, 3);
    expect(f(3000)).toBeCloseTo(1, 6); // 範囲の右端 = 曲線のまま（(3000+1000)/4000）
    expect(state().stamp).toBe(true); // はめ込み後も図形は残る
  });

  it("2 回はめ込める: 図形を動かして別の区間にもはめ込む。先のはめ込みは残る。元に戻すで 1 回分戻る", async () => {
    await open();
    await click("lut-mode-shape");
    await click("lut-add-rectangle");
    await typeNumber("lut-field-lower", 500);
    await typeNumber("lut-field-upper", 1000);
    await typeNumber("lut-field-height", 0.9);
    await click("lut-stamp-apply");
    await typeNumber("lut-field-level", 2500); // 区間 [500,1000] の幅 500 のまま、中心 2500 → [2250,2750]
    await typeNumber("lut-field-height", 0.1);
    await click("lut-stamp-apply");
    const f = (x: number) => profileAt(last!.shapes, x);
    expect(f(700)).toBeCloseTo(0.9, 6);
    expect(f(2500)).toBeCloseTo(0.1, 6);
    expect(f(0)).toBeCloseTo(0.25, 6);
    await click("lut-undo");
    expect(f(2500)).toBeCloseTo(0.875, 6); // 2 回目が戻り、曲線の値（(2500+1000)/4000）
    expect(f(700)).toBeCloseTo(0.9, 6); // 1 回目は残る
  });

  it("別の図形を選ぶと、いまの図形は消えて置き換わる（初期の形に戻る）。［破棄］で消える。曲線は変わらない", async () => {
    await open();
    await click("lut-mode-shape");
    await click("lut-add-triangle");
    await typeNumber("lut-field-height", 0.3);
    await click("lut-add-trapezoid");
    expect(Number((q("lut-field-height") as HTMLInputElement).value)).toBe(1); // 置き換わった（高さの初期値）
    await click("lut-stamp-discard");
    expect(state().stamp).toBe(false);
    expect(q("lut-shape-panel")).toBeNull();
    expect(profileAt(last!.shapes, 1000)).toBeCloseTo(0.5, 9);
  });

  it("道具を切り替えても曲線は変わらない。図形は道具を戻しても残る", async () => {
    await open();
    await click("lut-mode-shape");
    await click("lut-add-valley");
    await click("lut-mode-curve");
    expect(state()).toMatchObject({ tool: "curve", stamp: true });
    expect(changes).toBe(1);
    await click("lut-mode-shape");
    expect(q("lut-shape-panel")).not.toBeNull();
  });

  it("複数図形の保存済み LUT を開くと、合成と一致する 1 本の折れ線になる（図形の合成の最大値が 1 つに畳まれる）", async () => {
    const legacy: UserLut = {
      id: "legacy01",
      name: "旧",
      rev: 3,
      axis: { mode: "absolute", unit: "HU" },
      shapes: [
        { kind: "trap", x0: 0, x1: 300, x2: 300, x3: 600, height: 0.7, edge: "linear", invert: false, openLeft: false, openRight: false },
        { kind: "trap", x0: 500, x1: 700, x2: 800, x3: 1000, height: 1, edge: "linear", invert: false, openLeft: false, openRight: false },
      ],
      palette: { bounds: [], colors: [[255, 255, 255]] },
    };
    await open("HU", undefined, legacy);
    expect(state()).toMatchObject({ shapes: 1, curve: true });
    expect(last!.shapes[0].kind).toBe("points");
    for (const x of [100, 300, 450, 700, 900]) expect(Math.abs(profileAt(last!.shapes, x) - profileAt(legacy.shapes, x))).toBeLessThan(0.01);
    expect(last!.id).toBe("legacy01"); // 同じ LUT として開く（保存し直すまで元の保存は変わらない）
  });

  // ───────── 矩形: 左右の辺は垂直のまま、辺のドラッグで幅を決める ─────────

  const field = (id: string) => Number((q(`lut-field-${id}`) as HTMLInputElement).value);
  async function pickRect() {
    await open();
    await click("lut-mode-shape");
    await click("lut-add-rectangle"); // 範囲の中央 1000 ± 800（辺 200 と 1800）、高さ 1
  }

  it("矩形: 右の辺の取っ手を動かすと Upper だけが変わり、辺は垂直のまま（立ち上がり幅・降下幅は 0）", async () => {
    await pickRect();
    expect([field("lower"), field("upper")]).toEqual([200, 1800]);
    await ptr("pointerdown", px(1800), py(0.5));
    await ptr("pointermove", px(2400), py(0.5));
    await ptr("pointerup", px(2400), py(0.5));
    expect(Math.abs(field("upper") - 2400)).toBeLessThan(8);
    expect(field("lower")).toBe(200);
    expect([field("rise"), field("fall")]).toEqual([0, 0]); // 垂直のまま
    expect(field("height")).toBe(1);
  });

  it("矩形: 辺の線の途中（取っ手でない高さ）をつかんでも辺が動く。左右どちらの辺でも", async () => {
    await pickRect();
    await ptr("pointerdown", px(200), py(0.8)); // 左の辺の上のほう（取っ手は高さ 0.5）
    await ptr("pointermove", px(-200), py(0.8));
    await ptr("pointerup", px(-200), py(0.8));
    expect(Math.abs(field("lower") - -200)).toBeLessThan(8);
    expect(field("upper")).toBe(1800);
    await ptr("pointerdown", px(1800), py(0.15)); // 右の辺の下のほう
    await ptr("pointermove", px(2000), py(0.15));
    await ptr("pointerup", px(2000), py(0.15));
    expect(Math.abs(field("upper") - 2000)).toBeLessThan(8);
    expect([field("rise"), field("fall")]).toEqual([0, 0]);
  });

  it("矩形: 左の辺を右の辺より右へ動かすと、幅 0 で止まる（辺は交差しない）。右の辺も同様", async () => {
    await pickRect();
    await ptr("pointerdown", px(200), py(0.5));
    await ptr("pointermove", px(3000), py(0.5));
    await ptr("pointerup", px(3000), py(0.5));
    expect(field("lower")).toBe(1800);
    expect(field("upper")).toBe(1800);
  });

  it("矩形: 右の辺を左の辺より左へ動かすと、幅 0 で止まる", async () => {
    await pickRect();
    await ptr("pointerdown", px(1800), py(0.5));
    await ptr("pointermove", px(-900), py(0.5));
    await ptr("pointerup", px(-900), py(0.5));
    expect(field("upper")).toBe(200);
    expect(field("lower")).toBe(200);
  });

  it("矩形: 上の中央の取っ手で高さが変わる。◆は平行移動（辺は垂直のまま）", async () => {
    await pickRect();
    await ptr("pointerdown", px(1000), py(1));
    await ptr("pointermove", px(1000), py(0.4));
    await ptr("pointerup", px(1000), py(0.4));
    expect(Math.abs(field("height") - 0.4)).toBeLessThan(0.02);
    const h = field("height");
    await ptr("pointerdown", px(1000), py(h / 2)); // ◆
    await ptr("pointermove", px(1500), py(h / 2));
    await ptr("pointerup", px(1500), py(h / 2));
    expect(Math.abs(field("lower") - 700)).toBeLessThan(8);
    expect(Math.abs(field("upper") - 2300)).toBeLessThan(8);
    expect([field("rise"), field("fall")]).toEqual([0, 0]);
  });

  it("矩形: 立ち上がり幅を入れると台形になり、取っ手は足・肩の取っ手に変わる（肩を動かすと立ち上がり幅が変わる）", async () => {
    await pickRect();
    await typeNumber("lut-field-rise", 100); // x0 = 200 - 100 = 100（x1 = 200 のまま）
    expect(field("rise")).toBe(100);
    await ptr("pointerdown", px(200), py(1)); // 左の肩（x1, 高さ 1）の取っ手
    await ptr("pointermove", px(500), py(1));
    await ptr("pointerup", px(500), py(1));
    expect(field("rise")).toBeGreaterThan(250); // 肩が動いて、立ち上がり幅が広がった（矩形の辺の動きなら 0 のまま）
  });

  it("矩形: 辺を動かして［はめ込む］と、曲線の区間の端は垂直な段になる（区間の外は曲線のまま）", async () => {
    await pickRect();
    await ptr("pointerdown", px(1800), py(0.5));
    await ptr("pointermove", px(2400), py(0.5));
    await ptr("pointerup", px(2400), py(0.5));
    const hiEdge = field("upper");
    const loEdge = field("lower");
    await click("lut-stamp-apply");
    const f = (x: number) => profileAt(last!.shapes, x);
    expect(f((loEdge + hiEdge) / 2)).toBeCloseTo(1, 6);
    expect(f(hiEdge - 1)).toBeCloseTo(1, 6);
    expect(f(hiEdge + 1)).toBeCloseTo((hiEdge + 1 + 1000) / 4000, 2); // 辺のすぐ外は曲線の値（段）
    expect(f(loEdge - 1)).toBeCloseTo((loEdge - 1 + 1000) / 4000, 2);
  });

  // ───────── 色の中心の位置を直接持つ色（VR プリセットを LUT にしたもの） ─────────

  // CT-Bone の実データ（Cornerstone の VIEWPORT_PRESETS）: 色の点 4 つ・不透明度の点 4 つ
  const boneLut = () =>
    presetToUserLut(
      [
        { x: -3024, r: 0, g: 0, b: 0 },
        { x: -16.4458, r: 0.729412, g: 0.254902, b: 0.301961 },
        { x: 641.385, r: 0.905882, g: 0.815686, b: 0.552941 },
        { x: 3071, r: 1, g: 1, b: 1 },
      ],
      [
        { x: -3024, o: 0 },
        { x: -16.4458, o: 0 },
        { x: 641.385, o: 0.715686 },
        { x: 3071, o: 0.705882 },
      ],
      "CT-Bone",
    );

  it("プリセット由来の LUT を開く: 色の点 4 つ・不透明度の折れ線 4 点がそのまま出る。開いただけでは見え方が変わらない（onChange なし）", async () => {
    await open("HU", undefined, boneLut());
    const st = state();
    expect(st).toMatchObject({ bands: 4, palette: "gradient", points: 4, shapes: 1 });
    expect((st as unknown as { centers: number[] }).centers).toEqual([-3024, -16.4458, 641.385, 3071]);
    expect(st.colors[1]).toEqual([186, 65, 77]);
    expect(q("lut-palette-auto")).not.toBeNull();
    expect(q("lut-band-selected").textContent).toContain("1/4");
  });

  it("プリセット由来の色（なめらかのまま）でも、いつもの帯の操作ができる: 境界のドラッグで幅が変わり、中心が追従する", async () => {
    await open("HU", undefined, boneLut());
    const st0 = state() as unknown as { centers: number[]; bounds: number[] };
    const c0 = st0.centers.slice();
    const b0 = st0.bounds.slice();
    expect(state().palette).toBe("gradient");
    // 境界 1（-16.4458 と 641.385 の中点 ≒ 312.5）を +20 px
    const x0 = px(b0[1]);
    await pptr("pointerdown", x0);
    await pptr("pointermove", x0 + 20);
    await pptr("pointerup", x0 + 20);
    const st1 = state() as unknown as { centers: number[]; bounds: number[]; bands: number };
    expect(st1.bands).toBe(4);
    expect(st1.bounds[1] - b0[1]).toBeGreaterThan(100); // 20 px ≒ 148
    expect(st1.bounds[0]).toBe(b0[0]);
    expect(st1.bounds[2]).toBe(b0[2]);
    expect(st1.centers[0]).toBe(c0[0]); // 範囲外の中心は動かない
    expect(st1.centers[3]).toBe(c0[3]);
    expect(st1.centers[1]).toBeGreaterThan(c0[1]); // 隣の帯の中心は、帯の中の相対位置を保って追従
    expect(st1.centers[2]).toBeGreaterThan(c0[2]);
    expect(state().colors[1]).toEqual([186, 65, 77]);
  });

  it("帯の中央のつかみで、帯が幅を保って動く（中心も一緒に）。つかみは範囲内の帯の中央にある", async () => {
    await open("HU", undefined, boneLut());
    const st0 = state() as unknown as { centers: number[]; bounds: number[] };
    // 帯 1 = [bounds[0], bounds[1]]。中央をつかんで +20 px
    const cx = px((Math.max(LO, st0.bounds[0]) + st0.bounds[1]) / 2); // 見えている範囲の中央（左の境界は範囲の外）
    await pptr("pointerdown", cx);
    await pptr("pointermove", cx + 20);
    await pptr("pointerup", cx + 20);
    const st1 = state() as unknown as { centers: number[]; bounds: number[]; bands: number };
    const dx = st1.bounds[0] - st0.bounds[0];
    expect(dx).toBeGreaterThan(100);
    expect(st1.bounds[1] - st0.bounds[1]).toBeCloseTo(dx, 6);
    expect(st1.centers[1] - st0.centers[1]).toBeCloseTo(dx, 6);
    expect(st1.bands).toBe(4);
  });

  it("▲（色の中心）のドラッグ: 中心だけが動く（境界は動かない・帯の中に収まる・色は変わらない）", async () => {
    await open("HU", undefined, boneLut());
    const st0 = state() as unknown as { centers: number[]; bounds: number[] };
    const x0 = px(st0.centers[1]); // -16.4458
    await pptrTri("pointerdown", x0);
    await pptrTri("pointermove", x0 + 20);
    await pptrTri("pointerup", x0 + 20);
    const st1 = state() as unknown as { centers: number[]; bounds: number[]; bands: number };
    expect(st1.bounds).toEqual(st0.bounds);
    expect(st1.centers[1] - st0.centers[1]).toBeGreaterThan(100);
    expect(st1.centers[1]).toBeLessThanOrEqual(st0.bounds[1]);
    expect(st1.centers.filter((_, k) => k !== 1)).toEqual(st0.centers.filter((_, k) => k !== 1));
    expect(state().colors[1]).toEqual([186, 65, 77]);
    // 帯の外へは出ない
    await pptrTri("pointerdown", px(st1.centers[1]));
    await pptrTri("pointermove", px(st1.centers[1]) + 300);
    await pptrTri("pointerup", px(st1.centers[1]) + 300);
    expect((state() as unknown as { centers: number[] }).centers[1]).toBeLessThanOrEqual(st0.bounds[1]);
  });

  it("ダブルクリックで帯を割る（見え方は変わらない・色の点が 1 つ増える）。［この帯を削除］で戻る", async () => {
    await open("HU", undefined, boneLut());
    await pdbl(px(1500)); // 帯 2（中心 641.385）と帯 3 の境界は 1856 付近。1500 は帯 2 の中
    const st = state() as unknown as { centers: number[]; bands: number };
    expect(st.bands).toBe(5);
    expect(st.centers.length).toBe(5);
    await click("lut-band-remove");
    expect(state().bands).toBe(4);
    expect((state() as unknown as { centers: number[] }).centers.length).toBe(4);
  });

  it("［帯として扱う］で中心の指定を捨てる（帯の中点の方式。色は同じで、位置は近似）。元に戻す", async () => {
    await open("HU", undefined, boneLut());
    await click("lut-palette-auto");
    expect((state() as unknown as { centers: unknown }).centers).toBeNull();
    expect(q("lut-palette-auto")).toBeNull();
    expect(state().bands).toBe(4);
    await click("lut-undo");
    expect((state() as unknown as { centers: unknown }).centers).not.toBeNull();
  });

  it("不透明度の点を動かしても、色（中心の位置）はプリセットのまま", async () => {
    await open("HU", undefined, boneLut());
    const pre = JSON.stringify(state().colors) + JSON.stringify((state() as unknown as { centers: number[] }).centers);
    // 不透明度の折れ線の点 3（641.385, 0.715686）を y=0.2 へ
    await ptr("pointerdown", px(641.385), py(0.715686));
    await ptr("pointermove", px(641.385), py(0.2));
    await ptr("pointerup", px(641.385), py(0.2));
    expect(profileAt(last!.shapes, 641.385)).toBeCloseTo(0.2, 1);
    expect(JSON.stringify(state().colors) + JSON.stringify((state() as unknown as { centers: number[] }).centers)).toBe(pre);
  });

  // ───────── 縦向きの色帯（トーンカーブ）: 色帯はカーブの縦軸と同じ高さ。上が高い ─────────

  it("トーンカーブでは色帯が縦（data-axis=vertical）、不透明度カーブでは横。ヒントは縦のときだけ出る", async () => {
    editorMode = "tone";
    await open("HU", grayPalette(LO, HI));
    expect(q("lut-editor-palette").getAttribute("data-axis")).toBe("vertical");
    expect(q("lut-palette-vhint").textContent).toContain("カーブの高さ");
    expect((state() as unknown as { paletteAxis: string }).paletteAxis).toBe("vertical");
    const cv = q("lut-editor-palette") as HTMLCanvasElement;
    expect(cv.height).toBe(220); // カーブの canvas と同じ高さ（縦軸の 0〜1 とそろえる）
    expect(cv.width).toBeLessThan(60);
    await act(async () => root.render(createElement(I18nProvider, null)));
    editorMode = "opacity";
    await open("HU", grayPalette(LO, HI));
    expect(q("lut-editor-palette").getAttribute("data-axis")).toBe("horizontal");
    expect(host.querySelector('[data-testid="lut-palette-vhint"]')).toBeNull();
  });

  it("縦: 境界のドラッグ（上へ動かすと値が増える）。他の境界は動かない・つまみは増えない", async () => {
    editorMode = "tone";
    await open("HU", grayPalette(LO, HI));
    const before = state().bounds.slice();
    expect(before.length).toBe(7);
    const i = 3;
    const v0 = before[i];
    await vptr("pointerdown", v0);
    await vptr("pointermove", v0 + 300); // 値で +300 = 画面で上へ
    await vptr("pointerup", v0 + 300);
    const after = state().bounds;
    expect(after.length).toBe(7);
    expect(after[i] - before[i]).toBeGreaterThan(250); // 上へ = 増える
    expect(after[i] - before[i]).toBeLessThan(350);
    expect(after.filter((_, k) => k !== i)).toEqual(before.filter((_, k) => k !== i));
    // 下へ動かすと減る
    await vptr("pointerdown", after[i]);
    await vptr("pointermove", after[i] - 200);
    await vptr("pointerup", after[i] - 200);
    expect(state().bounds[i]).toBeLessThan(after[i]);
  });

  it("縦: 横のドラッグ（帯を横切る向き）では、値は変わらない（負例）", async () => {
    editorMode = "tone";
    await open("HU", grayPalette(LO, HI));
    const before = state().bounds.slice();
    const down = vy(before[3]);
    await act(async () => void q("lut-editor-palette").dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 20, clientY: down, button: 0 })));
    await act(async () => void q("lut-editor-palette").dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 35, clientY: down, button: 0 })));
    await act(async () => void q("lut-editor-palette").dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 35, clientY: down, button: 0 })));
    expect(state().bounds).toEqual(before); // 同じ高さのまま横にずらしただけ
  });

  it("縦: 帯の中央のつかみで、帯が幅を保って動く（色は同じ）。端の帯（下端）も", async () => {
    editorMode = "tone";
    await open("HU", grayPalette(LO, HI));
    const before = state().bounds.slice();
    const colors = JSON.stringify(state().colors);
    const mid = (before[3] + before[4]) / 2;
    await vptr("pointerdown", mid);
    await vptr("pointermove", mid + 150);
    await vptr("pointerup", mid + 150);
    const after = state().bounds;
    const dv = after[3] - before[3];
    expect(dv).toBeGreaterThan(100);
    expect(after[4] - before[4]).toBeCloseTo(dv, 6);
    expect(JSON.stringify(state().colors)).toBe(colors);
    expect(state().bands).toBe(8);
    // 下端の帯（帯 1 = LO〜bounds[0]）の中央
    const b1 = state().bounds.slice();
    const lowMid = (LO + b1[0]) / 2;
    await vptr("pointerdown", lowMid);
    await vptr("pointermove", lowMid + 100);
    await vptr("pointerup", lowMid + 100);
    expect(state().bounds[0]).toBeGreaterThan(b1[0]);
  });

  it("縦: ダブルクリックで帯を割る・［この帯を削除］で戻る。選択中の帯が文字で出る", async () => {
    editorMode = "tone";
    await open("HU", grayPalette(LO, HI));
    const before = state().bounds.slice();
    await vdbl((before[1] + before[2]) / 2 + 20);
    expect(state().bands).toBe(9);
    await click("lut-band-remove");
    expect(state().bands).toBe(8);
  });

  it("縦: ▲（色の中心）のドラッグで中心だけが動く（境界は動かない）。プリセット由来の色（中心を持つ）でも", async () => {
    editorMode = "tone";
    const lut = presetToUserLut(
      [
        { x: -3024, r: 0, g: 0, b: 0 },
        { x: -16.4458, r: 0.729412, g: 0.254902, b: 0.301961 },
        { x: 641.385, r: 0.905882, g: 0.815686, b: 0.552941 },
        { x: 3071, r: 1, g: 1, b: 1 },
      ],
      [{ x: -3024, o: 0 }, { x: 3071, o: 1 }],
      "CT-Bone",
    );
    await open("HU", undefined, lut);
    const st0 = state() as unknown as { centers: number[]; bounds: number[] };
    expect(q("lut-editor-palette").getAttribute("data-axis")).toBe("vertical");
    await vtri("pointerdown", st0.centers[1]);
    await vtri("pointermove", st0.centers[1] + 100);
    await vtri("pointerup", st0.centers[1] + 100);
    const st1 = state() as unknown as { centers: number[]; bounds: number[] };
    expect(st1.bounds).toEqual(st0.bounds);
    expect(st1.centers[1] - st0.centers[1]).toBeGreaterThan(50);
    expect(st1.centers.filter((_, k) => k !== 1)).toEqual(st0.centers.filter((_, k) => k !== 1));
    // 境界のドラッグで幅が変わり、中心が追従（縦でも）
    await vptr("pointerdown", st1.bounds[1]);
    await vptr("pointermove", st1.bounds[1] + 200);
    await vptr("pointerup", st1.bounds[1] + 200);
    const st2 = state() as unknown as { centers: number[]; bounds: number[] };
    expect(st2.bounds[1] - st1.bounds[1]).toBeGreaterThan(100);
    expect(st2.centers[0]).toBe(st1.centers[0]);
    expect(st2.centers[3]).toBe(st1.centers[3]);
  });

  // ───────── 表示中の窓をトーンカーブの初期値にする ─────────

  const winPts = () => (last!.shapes[0] as { pts: { x: number; y: number }[] }).pts;

  it("トーンカーブで defaultWindow を渡すと、既定のカーブは窓の形（4 点）。［リセット］も同じ形へ戻る", async () => {
    editorMode = "tone";
    editorWindow = { lo: 400, hi: 1600 }; // 範囲 LO=-1000〜HI=3000 の中の窓
    await open("HU");
    expect(state().points).toBe(4);
    await click("lut-reset"); // 反映して形を読む
    expect(winPts()).toEqual([{ x: LO, y: 0 }, { x: 400, y: 0 }, { x: 1600, y: 1 }, { x: HI, y: 1 }]);
    // 点を 1 つ足してから戻す → 窓の形へ
    await ptr("pointerdown", px(2000), py(1));
    await ptr("pointerup", px(2000), py(1));
    expect(state().points).toBeGreaterThanOrEqual(4);
    await click("lut-reset");
    expect(winPts()).toEqual([{ x: LO, y: 0 }, { x: 400, y: 0 }, { x: 1600, y: 1 }, { x: HI, y: 1 }]);
  });

  it("適用中の LUT（initial）があるときは窓を使わない。不透明度カーブ（VR）でも窓を使わず、恒等のまま（負例）", async () => {
    editorMode = "tone";
    editorWindow = { lo: 400, hi: 1600 };
    const ini = defaultLut("既存", LO, HI, { mode: "absolute", unit: "HU" }, grayPalette(LO, HI));
    await open("HU", undefined, ini);
    expect(state().points).toBe(2); // 既存の LUT（恒等）から始まる
    editorMode = "opacity";
    await open("HU");
    expect(state().points).toBe(2);
  });
});

describe("はめ込みで区間の色も塗る", () => {
  const stampRed = async (paintOn: boolean) => {
    await click("lut-mode-shape");
    await click("lut-add-rectangle");
    await typeNumber("lut-field-lower", 100);
    await typeNumber("lut-field-upper", 600);
    if (paintOn) {
      await click("lut-stamp-paint");
      const el = q("lut-stamp-color") as HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "#ff0000");
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await click("lut-stamp-apply");
  };

  it("オンは色と曲線が一緒に変わり、元に戻す 1 回で両方戻る", async () => {
    await open("HU", grayPalette(LO, HI));
    await click("lut-mode-shape");
    const before = JSON.stringify([state().colors, state().points]);
    await stampRed(true);
    expect(state().colors).toContainEqual([255, 0, 0]);
    expect(JSON.stringify([state().colors, state().points])).not.toBe(before);
    await click("lut-undo");
    expect(JSON.stringify([state().colors, state().points])).toBe(before);
  });

  it("既定（オフ）は色を変えない。保存欄の単位に波かっこが残らない", async () => {
    await open("HU", grayPalette(LO, HI));
    const colors = JSON.stringify(state().colors);
    await stampRed(false);
    expect(JSON.stringify(state().colors)).toBe(colors);
    expect(q("lut-save-axis").textContent).toContain("（HU）");
    expect(q("lut-save-axis").textContent).not.toContain("{");
  });
});
