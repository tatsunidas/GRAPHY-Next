import { describe, expect, it } from "vitest";
import {
  adjustedWindowForViewer3d,
  autoWindowFromScalars,
  fullRangeWindow,
  parseInitialWindowMode,
  resolveInitialWindow,
  seriesTagWindow,
  tagWindowFromVoiLut,
} from "./autoWindow";

/** 0 が 6 割・体が 0〜7 に一様・最大 144 の外れ値が 1 点、の PET 風の画素。 */
function petLike(): Float32Array {
  const n = 100_000;
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = i < 60_000 ? 0 : ((i - 60_000) / 40_000) * 7;
  a[n - 1] = 144;
  return a;
}

describe("autoWindowFromScalars", () => {
  it("外れ値 1 点で上端が引かれない（全範囲 0〜144 ではなく 0〜約 7）", () => {
    const w = autoWindowFromScalars(petLike())!;
    const hi = w.center + w.width / 2;
    expect(hi).toBeGreaterThan(6.9);
    expect(hi).toBeLessThan(7.1);
    expect(w.center - w.width / 2).toBe(0);
  });
  it("両端の位置が 1/256（一様な 0..1 なら約 0.0039〜0.9961）", () => {
    const n = 100_001;
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = i / (n - 1);
    const w = autoWindowFromScalars(a)!;
    expect(w.center - w.width / 2).toBeCloseTo(1 / 256, 3);
    expect(w.center + w.width / 2).toBeCloseTo(1 - 1 / 256, 3);
  });
  it("一様な画像は null（呼び出し側が全範囲にする）", () => {
    expect(autoWindowFromScalars(new Float32Array(100).fill(5))).toBeNull();
    expect(autoWindowFromScalars(new Float32Array(0))).toBeNull();
  });
  it("値域 0.001 の画像でも幅が潰れない", () => {
    const a = new Float32Array(10_000);
    for (let i = 0; i < a.length; i++) a[i] = (i / a.length) * 0.001;
    const w = autoWindowFromScalars(a)!;
    expect(w.width).toBeGreaterThan(0.0009);
    expect(w.width).toBeLessThan(0.001);
  });
  it("NaN は数えない", () => {
    const a = Float32Array.from([NaN, 0, 1, 2, 3, NaN, 4, 5, 6, 7]);
    expect(autoWindowFromScalars(a)).not.toBeNull();
  });
});

describe("tagWindowFromVoiLut", () => {
  it("配列の先頭を使い、校正の係数を掛ける", () => {
    expect(tagWindowFromVoiLut({ windowCenter: [100, 5], windowWidth: [200, 9] }, 0.01)).toEqual({ center: 1, width: 2 });
  });
  it("幅が 0 以下・欠損・不正は null", () => {
    expect(tagWindowFromVoiLut({ windowCenter: 1, windowWidth: 0 })).toBeNull();
    expect(tagWindowFromVoiLut({})).toBeNull();
    expect(tagWindowFromVoiLut(null)).toBeNull();
    expect(tagWindowFromVoiLut({ windowCenter: 1, windowWidth: 2 }, 0)).toBeNull();
  });
});

describe("resolveInitialWindow（2D の窓 ＞ タグ ＞ 自動窓）", () => {
  const scalars = petLike();
  const range: [number, number] = [0, 144];
  const ctxWindow = { center: 2, width: 4 };
  const tagWindow = { center: 3.5, width: 7 };

  it("2D の窓があれば、その出自のまま使う（全範囲に近くても、利用者が選んだものは使う）", () => {
    for (const source of ["user", "sync", "plugin"] as const) {
      expect(resolveInitialWindow({ mode: "auto", ctxWindow: { ...ctxWindow, source }, tagWindow, scalars, range })).toEqual({ win: ctxWindow, source });
    }
    const whole = { center: 72, width: 144 };
    expect(resolveInitialWindow({ mode: "auto", ctxWindow: whole, tagWindow, scalars, range }).source).toBe("user");
  });
  it("2D の窓が無ければタグ", () => {
    expect(resolveInitialWindow({ mode: "auto", tagWindow, scalars, range })).toEqual({ win: tagWindow, source: "header" });
  });
  it("タグが値域の全部を覆うなら、指定なしと同じ＝自動窓（理由は付けない）", () => {
    const r = resolveInitialWindow({ mode: "auto", tagWindow: { center: 72, width: 144 }, scalars, range });
    expect(r.source).toBe("computed");
    expect(r.reason).toBeUndefined();
    expect(r.win.center + r.win.width / 2).toBeLessThan(8);
  });
  it("タグが値域とまったく交わらなければ自動窓にして、理由を返す", () => {
    for (const tag of [{ center: 5000, width: 100 }, { center: -100, width: 200 }]) {
      const r = resolveInitialWindow({ mode: "auto", tagWindow: tag, scalars, range });
      expect(r).toMatchObject({ source: "computed", reason: "no-overlap" });
    }
    // 端だけが重なる（部分的に交わる）窓は、そのまま使う
    expect(resolveInitialWindow({ mode: "auto", tagWindow: { center: 190, width: 100 }, scalars, range }).source).toBe("header");
  });
  it("タグも無ければ自動窓", () => {
    expect(resolveInitialWindow({ mode: "auto", scalars, range }).source).toBe("computed");
  });
  it("自動窓は余白の値を数えない", () => {
    const v = Float32Array.from({ length: 2000 }, (_, i) => (i < 1000 ? -2000 : i - 1000));
    const r = resolveInitialWindow({ mode: "auto", scalars: v, range: [-2000, 999], padding: { lo: -2000, hi: -2000 } });
    expect(r.win.center - r.win.width / 2).toBeGreaterThanOrEqual(0);
  });
  it("設定が full なら、窓があっても値域の全部", () => {
    expect(resolveInitialWindow({ mode: "full", ctxWindow, tagWindow, scalars, range })).toEqual({ win: fullRangeWindow(range), source: "computed" });
  });
  it("自動窓が作れない一様な画像は全範囲", () => {
    const r = resolveInitialWindow({ mode: "auto", scalars: new Float32Array(10).fill(3), range: [3, 3] });
    expect(r).toEqual({ win: fullRangeWindow([3, 3]), source: "computed" });
    expect(r.win.width).toBe(1);
  });
});

describe("parseInitialWindowMode", () => {
  it("full 以外は auto", () => {
    expect(parseInitialWindowMode("full")).toBe("full");
    expect(parseInitialWindowMode(undefined)).toBe("auto");
    expect(parseInitialWindowMode("x")).toBe("auto");
  });
});

describe("adjustedWindowForViewer3d（2D の窓を 3D へ渡すか）", () => {
  const win = { center: 2000, width: 4000 };
  it("利用者・同期・プラグインの窓は、校正の係数を掛けて出自ごと渡す", () => {
    for (const source of ["user", "sync", "plugin"] as const) {
      expect(adjustedWindowForViewer3d(win, source, 0.001)).toEqual({ center: 2, width: 4, source });
    }
    expect(adjustedWindowForViewer3d(win, "user")).toEqual({ ...win, source: "user" });
  });
  it("自動の窓（DICOM・計算）と、出自の分からない窓は渡さない", () => {
    expect(adjustedWindowForViewer3d(win, "header")).toBeUndefined();
    expect(adjustedWindowForViewer3d(win, "computed")).toBeUndefined();
    expect(adjustedWindowForViewer3d(win, undefined)).toBeUndefined();
  });
  it("窓が無い・幅が正でない・係数が不正なら渡さない", () => {
    expect(adjustedWindowForViewer3d(null, "user")).toBeUndefined();
    expect(adjustedWindowForViewer3d({ center: 1, width: 0 }, "user")).toBeUndefined();
    expect(adjustedWindowForViewer3d(win, "user", 0)).toBeUndefined();
    expect(adjustedWindowForViewer3d(win, "user", NaN)).toBeUndefined();
  });
});

describe("seriesTagWindow（スライスごとに窓が違うときは指定なし）", () => {
  const a = { windowCenter: 40, windowWidth: 400 };
  it("全スライスで同じなら、その窓（校正の係数を掛ける）", () => {
    expect(seriesTagWindow([a, { ...a }, { ...a }], 0.5)).toEqual({ center: 20, width: 200 });
  });
  it("スライスごとに違えば null（自動窓へ）", () => {
    expect(seriesTagWindow([a, { windowCenter: 50, windowWidth: 600 }, a])).toBeNull();
  });
  it("1 枚でも窓が無い・無効なら null、空配列も null", () => {
    expect(seriesTagWindow([a, {}, a])).toBeNull();
    expect(seriesTagWindow([])).toBeNull();
  });
});
