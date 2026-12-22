/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import {
  addToStats, buildMaskedRequest, checkValue, derivedImageType, fillGaps, findGaps, frameIndexOf, maskDerivationText, replaceValues, toModalityValue,
  type MaskStructure, type StackLayout,
} from "./maskReplace";

const N = 41;
const LEN = N * N;

function layout(positions: number[], order = positions.map((_, i) => i)): StackLayout {
  return { cols: N, rows: N, order, positions };
}

/** slices[s] が null なら塗らない。 */
function structure(slices: Array<((x: number, y: number) => boolean) | null>, name = "a"): MaskStructure {
  const fg = new Uint8Array(LEN * slices.length);
  slices.forEach((f, s) => {
    if (!f) return;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (f(x, y)) fg[s * LEN + y * N + x] = 1;
  });
  return { name, fg };
}

const disc = (r: number, cx = 20, cy = 20) => (x: number, y: number) => Math.hypot(x - cx, y - cy) <= r;
const rect = (x0: number, x1: number) => (x: number, y: number) => x >= x0 && x < x1 && y >= 10 && y < 20;
const count = (fg: Uint8Array, s: number) => fg.subarray(s * LEN, (s + 1) * LEN).reduce((a, b) => a + b, 0);

describe("findGaps", () => {
  it("最初と最後の前景の間だけを欠けにする。端より外は数えない", () => {
    const st = structure([null, disc(5), null, disc(5), null]);
    expect(findGaps([st], layout([0, 1, 2, 3, 4])).map((g) => g.slice)).toEqual([2]);
  });

  it("構造ごとに見る（A が抜けたスライスに B があっても欠け）", () => {
    const a = structure([disc(5), null, disc(5)], "a");
    const b = structure([disc(3, 5, 5), disc(3, 5, 5), disc(3, 5, 5)], "b");
    const gaps = findGaps([a, b], layout([0, 1, 2]));
    expect(gaps.map((g) => [g.structure, g.slice])).toEqual([[0, 1]]);
  });

  it("スタックの順ではなく位置の順で数え、比は距離で決める", () => {
    // スタック番号 0,1,2 の位置は 10, 0, 2 → 位置順は 1,2,0
    const st = structure([disc(8), disc(4), null]);
    const [gap] = findGaps([st], layout([0, 2, 10], [1, 2, 0]));
    expect(gap).toMatchObject({ slice: 2, below: 1, above: 0 });
    expect(gap.t).toBeCloseTo(0.2);
  });

  it("元の画像が無いスライスは欠けにしない", () => {
    const st = structure([disc(5), null, disc(5)]);
    expect(findGaps([st], layout([0, 1, 2]), [true, false, true])).toEqual([]);
  });
});

describe("fillGaps", () => {
  const fill = (st: MaskStructure, method: "shape" | "or" | "none") => {
    const l = layout([0, 1, 2]);
    return fillGaps([st], findGaps([st], l), l, method);
  };

  it("形状補間: 同心円の中間は、半径が中間の円になる", () => {
    const res = fill(structure([disc(4), null, disc(12)]), "shape");
    const expected = Math.PI * 8 * 8;
    expect(Math.abs(count(res.fg, 1) - expected) / expected).toBeLessThan(0.08);
    expect(res.empty).toEqual([]);
  });

  it("形状補間は穴を保つ", () => {
    const ring = (x: number, y: number) => disc(12)(x, y) && !disc(5)(x, y);
    const res = fill(structure([ring, null, ring]), "shape");
    expect(count(res.fg, 1)).toBe(count(res.fg, 0));
    expect(res.fg[LEN + 20 * N + 20]).toBe(0);
  });

  it("OR と、埋めない", () => {
    const st = structure([rect(5, 15), null, rect(10, 20)]);
    expect(count(fill(st, "or").fg, 1)).toBe(150);
    expect(count(fill(st, "none").fg, 1)).toBe(0);
    expect(count(st.fg, 1)).toBe(0); // 元は変えない
  });

  it("前後が離れていると、形状補間は空になり番号を返す", () => {
    const res = fill(structure([disc(3, 5, 5), null, disc(3, 35, 35)]), "shape");
    expect(count(res.fg, 1)).toBe(0);
    expect(res.empty).toEqual([1]);
  });
});

describe("値の置き換えと検査", () => {
  it("内側と外側。置き換えない画素は元のまま", () => {
    const v = Float32Array.from([-1024, 10, 20, 3071]);
    const fg = Uint8Array.from([0, 1, 1, 0]);
    expect([...replaceValues(v, fg, "outside", -1000)]).toEqual([-1000, 10, 20, -1000]);
    expect([...replaceValues(v, fg, "inside", -1000)]).toEqual([-1024, -1000, -1000, 3071]);
  });

  it("整数のシリーズは、整数で Int16 に収まる値だけ受ける", () => {
    const stats = addToStats(null, Float32Array.from([-1024, 3071]));
    for (const v of [-32768, 32767, -1000]) expect(checkValue(stats, v)).toEqual({ ok: true, exact: true });
    for (const v of [-32769, 32768, 0.5]) expect(checkValue(stats, v)).toEqual({ ok: false, reason: "integer-range" });
    expect(checkValue(stats, NaN)).toEqual({ ok: false, reason: "not-a-number" });
  });

  it("もともと量子化するシリーズは受けて、誤差の上限を返す", () => {
    const stats = addToStats(null, Float32Array.from([0, 100.5]));
    const res = checkValue(stats, 0);
    expect(res.ok && !res.exact && res.errorBound).toBeCloseTo(100.5 / 65534 / 2);
  });
});

describe("toModalityValue", () => {
  const stats = { min: 0, max: 2000, integral: true };
  it("校正した単位の値は、整数で保存するシリーズでは丸めて受ける", () => {
    const res = toModalityValue(stats, 0.01, 1 / 34012);
    expect(res).toEqual({ value: 340, rounded: true });
    expect(checkValue(stats, res.value)).toEqual({ ok: true, exact: true });
  });
  it("校正していなければ丸めない（小数は拒否のまま）", () => {
    expect(toModalityValue(stats, 0.5, 1)).toEqual({ value: 0.5, rounded: false });
  });
});

describe("frameIndexOf", () => {
  it("どちらの形の imageId からも 0 始まりのフレーム番号を読む", () => {
    expect(frameIndexOf("wadouri:/api/instances/1.2/file&frame=3")).toBe(2);
    expect(frameIndexOf("wadouri:/api/instances/1.2/frames/2/file")).toBe(2);
    expect(frameIndexOf("wadouri:/api/instances/1.2/file")).toBeNull();
  });
});

describe("保存の要求", () => {
  const frame = (values: number[]) => ({
    values: Float32Array.from(values),
    imagePositionPatient: [0, 0, 0],
    sourceSopInstanceUid: "1.2.3",
    sourceSopClassUid: "1.2.840.10008.5.1.4.1.1.2",
    sourceFrameNumber: null,
  });

  it("整数はそのまま入り、パディングは書かない", () => {
    const req = buildMaskedRequest({
      studyUid: "s", seriesUid: "r", seriesDescription: "x", derivationDescription: "y".repeat(2000),
      cols: 2, rows: 1, pixelSpacing: [1, 1], sliceThickness: 1, spacingBetweenSlices: 1,
      imageOrientationPatient: [1, 0, 0, 0, 1, 0], sourceImageType: ["ORIGINAL", "PRIMARY", "AXIAL"],
      frames: [frame([-1000, 40])],
    });
    expect(req.rescaleSlope).toBe(1);
    expect(req.rescaleIntercept).toBe(0);
    expect(req).not.toHaveProperty("pixelPaddingValue");
    expect(req.imageType).toEqual(["DERIVED", "SECONDARY", "AXIAL"]);
    expect(req.derivationDescription).toHaveLength(1024);
    const bytes = Uint8Array.from(atob(req.frames[0].pixels), (c) => c.charCodeAt(0));
    expect([...new Int16Array(bytes.buffer)]).toEqual([-1000, 40]);
    expect(req.frames[0].sourceSopInstanceUid).toBe("1.2.3");
  });

  it("ImageType は CS に合わない値の手前で打ち切り、RESLICE は引き継がない", () => {
    expect(derivedImageType(["ORIGINAL", "PRIMARY", "M_FFE", "bad value!", "X"])).toEqual(["DERIVED", "SECONDARY", "M_FFE"]);
    expect(derivedImageType(["DERIVED", "SECONDARY", "RESLICE"])).toEqual(["DERIVED", "SECONDARY"]);
    expect(derivedImageType([""])).toEqual(["DERIVED", "SECONDARY"]);
  });

  it("説明に、側・値・ROI 名・欠けの扱いが入る", () => {
    expect(maskDerivationText({ side: "outside", value: -1000, unit: "HU", roiNames: ["Liver"], gapSlices: 2, gapFill: "shape" }))
      .toBe('Pixels outside ROI "Liver" replaced with -1000 HU; 2 slices without ROI filled by shape interpolation (estimated) (GRAPHY-Next)');
  });
});
