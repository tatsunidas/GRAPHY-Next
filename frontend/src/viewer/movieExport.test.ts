import { describe, expect, it, vi } from "vitest";
import {
  movieDisplayedId, moviePhaseIds, movieSizeGuard,
  MOVIE_MAX_FRAMES, createMovieSink, evenSlice, movieFileName, movieFrameGeometry, movieFrameNames, movieFrameSize, movieFrames, orientSlice,
} from "./movieExport";
import { runSeriesExport, type SeriesExportArgs, type SeriesSink, type SeriesSlice } from "./imageExportSeries";
import { windowInPixelUnit, type RasterCodec } from "./imageExport";

describe("movieFrames", () => {
  it("既定（1〜枚数・間隔 1）は全枚を並び順に", () => {
    expect(movieFrames({ count: 4, start: 1, end: 4, step: 1 })).toEqual([0, 1, 2, 3]);
  });
  it("コマ数は floor((終了 − 開始) / 間隔) + 1。i 番目は 開始 + i × 間隔", () => {
    expect(movieFrames({ count: 10, start: 2, end: 9, step: 3 })).toEqual([1, 4, 7]);
    expect(movieFrames({ count: 10, start: 1, end: 10, step: 4 })).toEqual([0, 4, 8]);
  });
  it("1 コマだけ・範囲外・逆順・小数", () => {
    expect(movieFrames({ count: 10, start: 5, end: 5, step: 1 })).toEqual([4]);
    expect(movieFrames({ count: 3, start: 0, end: 99, step: 1 })).toEqual([0, 1, 2]);
    expect(movieFrames({ count: 10, start: 8, end: 3, step: 2 })).toEqual([2, 4, 6]);
    expect(movieFrames({ count: 5, start: 1, end: 5, step: 0 })).toEqual([0, 1, 2, 3, 4]);
    expect(movieFrames({ count: 5, start: NaN, end: 3, step: NaN })).toEqual([0, 1, 2]);
    expect(movieFrames({ count: 0, start: 1, end: 1, step: 1 })).toEqual([]);
  });
});

// 3 × 2 の画像。向きの期待値は、紙の上で回した結果（実装の式は写していない）。
//   1 2 3
//   4 5 6
const img: SeriesSlice = { values: Float32Array.from([1, 2, 3, 4, 5, 6]), width: 3, height: 2, unit: "HU", pixelSpacing: null };
// 画像の四隅（画素の中心が整数）
const TL: [number, number] = [-0.5, -0.5], TR: [number, number] = [2.5, -0.5], BL: [number, number] = [-0.5, 1.5], BR: [number, number] = [2.5, 1.5];
const rows = (s: SeriesSlice) => Array.from({ length: s.height }, (_, y) => Array.from(s.values.slice(y * s.width, (y + 1) * s.width)));
const oriented = (corners: [number, number][]) => rows(orientSlice(img, movieFrameGeometry(corners, 3, 2, false)!));

describe("movieFrameGeometry・orientSlice（向き 8 通り）", () => {
  // 四隅の並びは、画面から見た 左上・右上・左下・右下
  it.each([
    ["そのまま", [TL, TR, BL, BR], [[1, 2, 3], [4, 5, 6]]],
    ["左右反転", [TR, TL, BR, BL], [[3, 2, 1], [6, 5, 4]]],
    ["上下反転", [BL, BR, TL, TR], [[4, 5, 6], [1, 2, 3]]],
    ["180°", [BR, BL, TR, TL], [[6, 5, 4], [3, 2, 1]]],
    ["右 90°", [BL, TL, BR, TR], [[4, 1], [5, 2], [6, 3]]],
    ["左 90°", [TR, BR, TL, BL], [[3, 6], [2, 5], [1, 4]]],
    ["右 90° ＋ 左右反転（転置）", [TL, BL, TR, BR], [[1, 4], [2, 5], [3, 6]]],
    ["左 90° ＋ 左右反転（逆の転置）", [BR, TR, BL, TL], [[6, 3], [5, 2], [4, 1]]],
  ] as [string, [number, number][], number[][]][])("%s", (_name, corners, want) => {
    expect(oriented(corners)).toEqual(want);
  });
  it("90° 単位でない回転・四隅が無いときは null", () => {
    expect(movieFrameGeometry([[0, 0], [2, 1], [-1, 2], [1, 3]], 3, 2, false)).toBeNull();
    expect(movieFrameGeometry(null, 3, 2, false)).toBeNull();
    expect(movieFrameGeometry([TL, TR, BL], 3, 2, false)).toBeNull();
  });
});

describe("切り出しと縦横比", () => {
  const big: SeriesSlice = { values: Float32Array.from({ length: 25 }, (_, i) => Math.floor(i / 5) * 10 + (i % 5)), width: 5, height: 5, unit: "", pixelSpacing: null };
  it("見えている範囲に中心が入る画素だけを写す", () => {
    const g = movieFrameGeometry([[0.6, 1], [3.4, 1], [0.6, 2.2], [3.4, 2.2]], 5, 5, true)!;
    expect(movieFrameSize(g)).toEqual({ width: 3, height: 2 });
    expect(rows(orientSlice(big, g))).toEqual([[11, 12, 13], [21, 22, 23]]);
  });
  it("切り出さないなら、同じ四隅でも画像全体", () => {
    const g = movieFrameGeometry([[0.6, 1], [3.4, 1], [0.6, 2.2], [3.4, 2.2]], 5, 5, false)!;
    expect(movieFrameSize(g)).toEqual({ width: 5, height: 5 });
  });
  it("拡大していない（四隅が画像の外形）なら、切り出しても画像全体", () => {
    const g = movieFrameGeometry([[-0.5, -0.5], [4.5, -0.5], [-0.5, 4.5], [4.5, 4.5]], 5, 5, true)!;
    expect(movieFrameSize(g)).toEqual({ width: 5, height: 5 });
  });
  const sq: SeriesSlice = { values: Float32Array.from([1, 2, 3, 4]), width: 2, height: 2, unit: "", pixelSpacing: null };
  const full = movieFrameGeometry([[-0.5, -0.5], [1.5, -0.5], [-0.5, 1.5], [1.5, 1.5]], 2, 2, false)!;
  it("縦の間隔が横の 2 倍なら、縦に 2 倍へ伸ばす（値は変えない）", () => {
    expect(rows(orientSlice(sq, full, [2, 1]))).toEqual([[1, 2], [1, 2], [3, 4], [3, 4]]);
  });
  it("横の間隔が縦の 2 倍なら、横に 2 倍へ伸ばす", () => {
    expect(rows(orientSlice(sq, full, [1, 2]))).toEqual([[1, 1, 2, 2], [3, 3, 4, 4]]);
  });
  it("90° 回していれば、伸ばす向きも入れ替わる", () => {
    const rot = movieFrameGeometry([[-0.5, 1.5], [-0.5, -0.5], [1.5, 1.5], [1.5, -0.5]], 2, 2, false)!; // 右 90°: [[3,1],[4,2]]
    expect(rows(orientSlice(sq, rot, [2, 1]))).toEqual([[3, 3, 1, 1], [4, 4, 2, 2]]);
  });
  it("間隔が同じ・不明なら伸ばさない", () => {
    expect(rows(orientSlice(sq, full, [0.7, 0.7]))).toEqual([[1, 2], [3, 4]]);
    expect(rows(orientSlice(sq, full, null))).toEqual([[1, 2], [3, 4]]);
  });
});

describe("evenSlice", () => {
  it("奇数の辺は、端の列・行を複製して偶数にする（値は変えない）", () => {
    expect(rows(evenSlice(img))).toEqual([[1, 2, 3, 3], [4, 5, 6, 6]]); // 3 × 2 → 4 × 2
    const tall: SeriesSlice = { values: Float32Array.from([1, 2, 3, 4, 5, 6]), width: 2, height: 3, unit: "", pixelSpacing: null };
    expect(rows(evenSlice(tall))).toEqual([[1, 2], [3, 4], [5, 6], [5, 6]]);
    const one: SeriesSlice = { values: Float32Array.from([7]), width: 1, height: 1, unit: "", pixelSpacing: null };
    expect(rows(evenSlice(one))).toEqual([[7, 7], [7, 7]]);
  });
  it("偶数ならそのまま返す", () => {
    const sq: SeriesSlice = { values: Float32Array.from([1, 2, 3, 4]), width: 2, height: 2, unit: "", pixelSpacing: null };
    expect(evenSlice(sq)).toBe(sq);
  });
});

describe("名前", () => {
  it("コマは 5 桁の連番。動画の名前に患者の情報は無い", () => {
    expect(movieFrameNames(3)).toEqual(["frame_00001.png", "frame_00002.png", "frame_00003.png"]);
    expect(movieFileName({ modality: "MR", seriesNumber: 5 }, "mp4")).toBe("GRAPHY_MR_S5.mp4");
    expect(movieFileName({}, "zip")).toBe("GRAPHY.zip");
  });
});

describe("createMovieSink", () => {
  const make = (over: Partial<Parameters<typeof createMovieSink>[0]> = {}) => {
    const encode = vi.fn(async (_zip: Uint8Array, _fps: number) => Uint8Array.from([9, 9]));
    const save = vi.fn(async (_mp4: Uint8Array) => ({ ok: true }));
    const sink = createMovieSink({ fps: 12, maxBytes: 100, encode, save, ...over });
    return { sink, encode, save };
  };
  it("commit で ZIP を符号化して保存する。fps をそのまま渡す", async () => {
    const { sink, encode, save } = make();
    await sink.write("frame_00001.png", Uint8Array.from([1]));
    await sink.write("frame_00002.png", Uint8Array.from([2]));
    expect(sink.outcome()).toBeNull();
    await sink.commit();
    expect(encode).toHaveBeenCalledTimes(1);
    expect(encode.mock.calls[0][1]).toBe(12);
    expect(encode.mock.calls[0][0].subarray(0, 2)).toEqual(Uint8Array.from([0x50, 0x4b])); // ZIP
    expect(save).toHaveBeenCalledWith(Uint8Array.from([9, 9]));
    expect(sink.outcome()).toEqual({ kind: "saved" });
  });
  it("ffmpeg が無い（422）ときは保存せず、コマの ZIP を返す", async () => {
    const { sink, save } = make({ encode: vi.fn(async () => { throw Object.assign(new Error("x"), { status: 422 }); }) });
    await sink.write("frame_00001.png", Uint8Array.from([1]));
    await sink.commit();
    const out = sink.outcome();
    expect(out?.kind).toBe("needs-ffmpeg");
    expect(out?.kind === "needs-ffmpeg" && out.zip.length).toBeGreaterThan(0);
    expect(save).not.toHaveBeenCalled();
  });
  it("ほかの符号化の失敗・保存の取り消し", async () => {
    const a = make({ encode: vi.fn(async () => { throw Object.assign(new Error("x"), { status: 500 }); }) });
    await a.sink.commit();
    expect(a.sink.outcome()).toEqual({ kind: "encode-failed", status: 500 });
    const b = make({ save: vi.fn(async () => ({ ok: false })) });
    await b.sink.commit();
    expect(b.sink.outcome()).toEqual({ kind: "save-canceled" });
  });
  it("abort は何も符号化・保存しない。以後は書けない", async () => {
    const { sink, encode, save } = make();
    await sink.write("frame_00001.png", Uint8Array.from([1]));
    await sink.abort();
    await sink.commit();
    expect(encode).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(sink.outcome()).toBeNull();
    await expect(sink.write("frame_00002.png", Uint8Array.from([1]))).rejects.toThrow("movie-closed");
  });
  it("上限: 大きさを超える・コマ数を超える書き込みは失敗する（ちょうどは通る）", async () => {
    const a = make({ maxBytes: 3 });
    await a.sink.write("a", Uint8Array.from([1, 2, 3]));
    await expect(a.sink.write("b", Uint8Array.from([1]))).rejects.toThrow("movie-too-large");
    const b = make({ maxBytes: 1e9 });
    for (let i = 0; i < MOVIE_MAX_FRAMES; i++) await b.sink.write(`f${i}`, new Uint8Array(0));
    await expect(b.sink.write("over", new Uint8Array(0))).rejects.toThrow("movie-too-many");
  });
});

describe("runSeriesExport の加工と名前（動画で使う任意引数）", () => {
  // 符号化の偽物: 窓を焼いた 8 bit の画素をそのまま返す
  const codec: RasterCodec = { encodeRaster: vi.fn(async (r) => Uint8Array.from(r.data)), dataUrlToJpeg: vi.fn(), dataUrlToRgb: vi.fn() };
  const collect = () => {
    const written: { name: string; bytes: Uint8Array }[] = [];
    const sink: SeriesSink = { write: async (name, bytes) => { written.push({ name, bytes }); }, commit: async () => undefined, abort: async () => { written.length = 0; } };
    return { sink, written };
  };
  const args = (over: Partial<SeriesExportArgs> & { sink: SeriesSink }): SeriesExportArgs => ({
    ids: ["a", "b"], content: "pixels" as const, format: "png" as const, quality: 100, scale: 1,
    window: { windowCenter: 50, windowWidth: 100, invert: false }, lut: null, meta: { modality: "CT", seriesNumber: 1 },
    readSlice: async () => ({ values: Float32Array.from([0, 100]), width: 2, height: 1, unit: "HU", pixelSpacing: null }) as SeriesSlice,
    isCancelled: () => false, codec, ...over,
  });

  it("transform は符号化の前に 1 枚ずつ掛かり、names が名前になる", async () => {
    const { sink, written } = collect();
    const seen: number[] = [];
    const r = await runSeriesExport(args({
      sink, names: movieFrameNames(2),
      transform: (s: SeriesSlice, i: number) => { seen.push(i); return { ...s, values: Float32Array.from(s.values).reverse() }; },
    }));
    expect(r.status).toBe("done");
    expect(seen).toEqual([0, 1]);
    expect(written.map((w) => w.name)).toEqual(["frame_00001.png", "frame_00002.png"]);
    expect(Array.from(written[0].bytes)).toEqual([255, 0]); // 左右が入れ替わった
  });
  it("省略時は読んだまま・既定の名前", async () => {
    const { sink, written } = collect();
    await runSeriesExport(args({ sink }));
    expect(written.map((w) => w.name)).toEqual(["GRAPHY_CT_S1_I0001.png", "GRAPHY_CT_S1_I0002.png"]);
    expect(Array.from(written[0].bytes)).toEqual([0, 255]);
  });
  it("SUV 校正済み: 窓に係数を掛ければ中間の明るさになり、掛けなければ真っ黒（負例）", async () => {
    // 画素は SUV（0〜10）。画面の窓は換算前の単位（中心 5000・幅 10000）、係数 0.001。
    const readSlice = async () => ({ values: Float32Array.from([5, 5]), width: 2, height: 1, unit: "SUV", pixelSpacing: null }) as SeriesSlice;
    const shown = { center: 5000, width: 10000 };
    const run = async (w: { center: number; width: number }) => {
      const { sink, written } = collect();
      await runSeriesExport(args({ sink, readSlice, window: { windowCenter: w.center, windowWidth: w.width, invert: false } }));
      return written[0].bytes[0];
    };
    const good = await run(windowInPixelUnit(shown, 0.001));
    expect(good).toBeGreaterThan(110);
    expect(good).toBeLessThan(145);
    expect(await run(shown)).toBe(0);
  });
});

describe("moviePhaseIds（時相方向の並び）", () => {
  // 3 時相 × 4 スライス × 2 チャンネル。(c=0, t=1, z=2) だけ欠けている。
  const layout = (nT = 3, labels?: string[]) => ({
    nT,
    tLabels: labels,
    zStack: (c: number, t: number) => [0, 1, 2, 3].map((z) => `c${c}t${t}z${z}`),
    hasImage: (c: number, t: number, z: number) => !(c === 0 && t === 1 && z === 2),
  });
  it("全部あるスライスでは、全時相が時相の順に並ぶ。名前は時相の番号", () => {
    expect(moviePhaseIds(layout(), 0, 1, 2)).toEqual({ ids: ["c0t0z1", "c0t1z1", "c0t2z1"], labels: ["1", "2", "3"], index: 2, excluded: 0 });
  });
  it("欠けた時相は除き、除いた数を返す。表示中の位置は詰めたあとの位置", () => {
    expect(moviePhaseIds(layout(), 0, 2, 2)).toEqual({ ids: ["c0t0z2", "c0t2z2"], labels: ["1", "3"], index: 1, excluded: 1 });
  });
  it("チャンネルごとに引く（別のチャンネルの欠けは影響しない）", () => {
    expect(moviePhaseIds(layout(), 1, 2, 0).ids).toEqual(["c1t0z2", "c1t1z2", "c1t2z2"]);
  });
  it("連結したシリーズの名前があれば、それを使う", () => {
    expect(moviePhaseIds(layout(3, ["#2 A", "#3 B", "#1 C"]), 0, 2, 0).labels).toEqual(["#2 A", "#1 C"]);
  });
  it("時相が 1 つなら 1 枚。hasImage が無いレイアウトは全部ある扱い", () => {
    expect(moviePhaseIds({ nT: 1, zStack: () => ["a", "b"] }, 0, 1, 0)).toEqual({ ids: ["b"], labels: ["1"], index: 0, excluded: 0 });
  });
});

describe("時相方向の名前・表示中の画像・大きさの検査", () => {
  it("時相方向は末尾に _T。スライス方向は今までどおり", () => {
    expect(movieFileName({ modality: "MR", seriesNumber: 5 }, "mp4", "phase")).toBe("GRAPHY_MR_S5_T.mp4");
    expect(movieFileName({ modality: "MR", seriesNumber: 5 }, "zip", "phase")).toBe("GRAPHY_MR_S5_T.zip");
    expect(movieFileName({ modality: "MR", seriesNumber: 5 }, "mp4")).toBe("GRAPHY_MR_S5.mp4");
  });
  it("窓の単位を決める画像は、並びの先頭ではなく表示中の画像", () => {
    expect(movieDisplayedId({ ids: ["seriesA-1", "seriesB-1"], index: 1 })).toBe("seriesB-1");
    expect(movieDisplayedId({ ids: [], index: 0 })).toBeUndefined();
  });
  it("大きさが最初のコマと違うコマは、番号つきで止める（同じなら通す）", () => {
    const mk = (w: number, h: number): SeriesSlice => ({ values: new Float32Array(w * h), width: w, height: h, unit: "", pixelSpacing: null } as SeriesSlice);
    const guard = movieSizeGuard((n) => `frame ${n}`);
    expect(guard(mk(4, 2), 0).width).toBe(4);
    expect(guard(mk(4, 2), 1).height).toBe(2);
    expect(() => guard(mk(2, 4), 2)).toThrow("frame 3");
  });
});
