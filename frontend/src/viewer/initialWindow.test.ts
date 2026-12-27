import { describe, expect, it } from "vitest";
import {
  headerFallbackReason,
  headerWindowUsable,
  rescaleCollapses,
  resolveHeaderFallback,
  sampleSeries,
  seriesAutoRange,
  seriesSpreadRange,
  type SliceValues,
} from "./initialWindow";

const header = { lower: -160, upper: 240 };
const reader = (slices: Record<string, SliceValues | null>) => async (id: string) => slices[id] ?? null;

describe("rescaleCollapses", () => {
  it("格納値の全範囲が窓の 1 階調に満たないときだけ", () => {
    expect(rescaleCollapses(1e-12, 16, 400)).toBe(true);
    expect(rescaleCollapses(-1e-12, 16, 400)).toBe(true);
    expect(rescaleCollapses(1, 16, 400)).toBe(false);
    expect(rescaleCollapses(1e-6, 16, 0.002)).toBe(false); // 幅の狭い窓（ADC）は潰れていない
  });
  it("境界: ちょうど 1 階調なら潰れていない", () => {
    expect(rescaleCollapses(256 / 256 / 255, 8, 256)).toBe(false);
  });
  it("傾き・ビット数・幅が分からない、傾き 0 は判定しない", () => {
    expect(rescaleCollapses(0, 16, 400)).toBe(false);
    expect(rescaleCollapses(undefined, 16, 400)).toBe(false);
    expect(rescaleCollapses(NaN, 16, 400)).toBe(false);
    expect(rescaleCollapses(1e-12, undefined, 400)).toBe(false);
    expect(rescaleCollapses(1e-12, NaN, 400)).toBe(false);
    expect(rescaleCollapses(1e-12, 16, 0)).toBe(false);
  });
});

describe("headerWindowUsable / headerFallbackReason", () => {
  it("部分的にでも交われば DICOM の窓を使う", () => {
    for (const r of [{ lo: -1024, hi: -159 }, { lo: 239, hi: 3000 }, { lo: -1024, hi: 3000 }, { lo: 0, hi: 0 }]) {
      expect(headerWindowUsable(header, r, false)).toBe(true);
      expect(headerFallbackReason(header, r, false)).toBeNull();
    }
  });
  it("端が接するだけ・外側は使わない", () => {
    for (const r of [{ lo: -1024, hi: -160 }, { lo: 240, hi: 300 }, { lo: 1000, hi: 2000 }]) {
      expect(headerWindowUsable(header, r, false)).toBe(false);
      expect(headerFallbackReason(header, r, false)).toBe("no-overlap");
    }
  });
  it("値が読めなければ変えない。潰れる場合は開いたスライスだけでは決めない", () => {
    expect(headerWindowUsable(header, null, false)).toBe(true);
    expect(headerFallbackReason(header, null, true)).toBeNull();
    expect(headerWindowUsable(header, { lo: 0, hi: 1e-7 }, true)).toBe(false);
    expect(headerFallbackReason(header, { lo: 0, hi: 1e-7 }, true)).toBe("collapsed");
  });
  it("潰れる傾きでも値が 1 つなら「潰れる」にしない", () => {
    expect(headerFallbackReason(header, { lo: 0, hi: 0 }, true)).toBeNull();
    expect(headerFallbackReason(header, { lo: 500, hi: 500 }, true)).toBe("no-overlap");
  });
});

describe("sampleSeries", () => {
  it("余白の画素と NaN を値域にも標本にも入れない", async () => {
    const s = await sampleSeries(["a", "b"], reader({ a: { values: [-2000, 1, 2, NaN], padding: { lo: -2000, hi: -2000 } }, b: { values: [5, 3] } }));
    expect(s!.range).toEqual({ lo: 1, hi: 5 });
    expect([...s!.values].sort()).toEqual([1, 2, 3, 5]);
  });
  it("読めないスライス・全部が余白のスライスは飛ばす。1 枚も無ければ値域 null", async () => {
    const s = await sampleSeries(["a", "b"], reader({ b: { values: [7], padding: { lo: 7, hi: 7 } } }));
    expect(s).toEqual({ range: null, values: new Float32Array(0) });
  });
  it("読むのは最大 16 枚", async () => {
    let n = 0;
    await sampleSeries(Array.from({ length: 100 }, (_, i) => `${i}`), async () => (n++, { values: [1, 2] }));
    expect(n).toBe(16);
  });
  it("古くなったら null（途中でも、読み終わった後でも）", async () => {
    expect(await sampleSeries(["a"], reader({ a: { values: [1] } }), () => true)).toBeNull();
    let calls = 0;
    expect(await sampleSeries(["a"], reader({ a: { values: [1] } }), () => ++calls > 1)).toBeNull();
  });
});

describe("seriesAutoRange / seriesSpreadRange", () => {
  it("分布から窓を作る", async () => {
    expect(await seriesSpreadRange(["a"], reader({ a: { values: [0, 10] } }))).toEqual({ lower: 0, upper: 10 });
  });
  it("値が一様なら、その値が中心の最小の窓（spread は null）", async () => {
    expect(seriesAutoRange({ range: { lo: 7, hi: 7 }, values: Float32Array.from([7, 7]) })).toEqual({ lower: 6.5, upper: 7.5 });
    expect(await seriesSpreadRange(["a"], reader({ a: { values: [7, 7] } }))).toBeNull();
  });
  it("標本が足りず値域だけ幅があるときは値域", () => {
    expect(seriesAutoRange({ range: { lo: 1, hi: 9 }, values: Float32Array.from([1]) })).toEqual({ lower: 1, upper: 9 });
  });
  it("値域が無ければ null", () => {
    expect(seriesAutoRange({ range: null, values: new Float32Array(0) })).toBeNull();
  });
});

describe("resolveHeaderFallback", () => {
  const base = { header, collapsed: false, imageIds: ["a", "b"] };
  it("どのスライスも交わらなければ、代わりの窓・理由・値の範囲", async () => {
    const r = await resolveHeaderFallback({ ...base, read: reader({ a: { values: [1000, 1100] }, b: { values: [1200, 1300] } }) });
    expect(r).toEqual({ range: { lower: 1000, upper: 1300 }, reason: "no-overlap", data: { lo: 1000, hi: 1300 } });
  });
  it("どれか 1 枚でも交われば null（DICOM の窓のまま）", async () => {
    expect(await resolveHeaderFallback({ ...base, read: reader({ a: { values: [1000] }, b: { values: [40] } }) })).toBeNull();
  });
  it("読めない・古くなったら null", async () => {
    expect(await resolveHeaderFallback({ ...base, read: reader({}) })).toBeNull();
    expect(await resolveHeaderFallback({ ...base, read: reader({ a: { values: [1000] } }), isStale: () => true })).toBeNull();
  });
});
