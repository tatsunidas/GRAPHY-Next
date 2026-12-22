import { describe, expect, it, vi } from "vitest";
import {
  ZIP_MAX_ENTRIES, WEB_SERIES_MAX_BYTES, createFolderSink, createZipSink, estimateSeriesExport, resolveSeriesRange, runSeriesExport,
  runDicomSeriesExport, uniqueSopIds, seriesFileNames, seriesFolderName, SeriesExportError, type SeriesSink, type SeriesSlice,
} from "./imageExportSeries";
import type { RasterCodec } from "./imageExport";

// 符号化の偽物: 窓の焼き込み結果（画素値）をそのまま返し、窓が全枚で同じかを見られるようにする。
const codec: RasterCodec = {
  encodeRaster: vi.fn(async (r) => Uint8Array.from(r.data)),
  dataUrlToJpeg: vi.fn(),
  dataUrlToRgb: vi.fn(),
};
const slice = (...v: number[]): SeriesSlice => ({ values: Float32Array.from(v), width: v.length, height: 1, unit: "HU", pixelSpacing: null });
function makeSink() {
  const written: { name: string; bytes: Uint8Array }[] = [];
  const sink: SeriesSink & { calls: string[] } = {
    calls: [],
    write: vi.fn(async (name, bytes) => { written.push({ name, bytes }); sink.calls.push(`write:${name}`); }),
    commit: vi.fn(async () => { sink.calls.push("commit"); }),
    abort: vi.fn(async () => { sink.calls.push("abort"); written.length = 0; }),
  };
  return { sink, written };
}
const base = (over: Record<string, unknown> & { sink: SeriesSink }) => ({
  ids: ["a", "b", "c"], content: "pixels" as const, format: "png" as const, quality: 90, scale: 1,
  window: { windowCenter: 50, windowWidth: 100, invert: false }, lut: null, meta: { modality: "CT", seriesNumber: 3 },
  readSlice: async (id: string) => slice(id === "a" ? 0 : id === "b" ? 50 : 100, 100),
  isCancelled: () => false, codec, ...over,
}) as Parameters<typeof runSeriesExport>[0];

describe("seriesFileNames", () => {
  const meta = { modality: "CT", seriesNumber: 3 };
  it("InstanceNumber が全枚にあり重複しなければそれを使う（4 桁）", () => {
    expect(seriesFileNames({ count: 2, instanceNumbers: [7, 12], meta, format: "png" })).toEqual(["GRAPHY_CT_S3_I0007.png", "GRAPHY_CT_S3_I0012.png"]);
  });
  it("欠け・重複・長さ違いがあれば、全体を通し番号 0001〜 にする", () => {
    const seq = ["GRAPHY_CT_S3_I0001.tif", "GRAPHY_CT_S3_I0002.tif", "GRAPHY_CT_S3_I0003.tif"];
    expect(seriesFileNames({ count: 3, instanceNumbers: [1, null, 3], meta, format: "tiff" })).toEqual(seq);
    expect(seriesFileNames({ count: 3, instanceNumbers: [1, 1, 3], meta, format: "tiff" })).toEqual(seq);
    expect(seriesFileNames({ count: 3, instanceNumbers: [1, 2], meta, format: "tiff" })).toEqual(seq);
    expect(seriesFileNames({ count: 3, meta, format: "tiff" })).toEqual(seq);
    expect(seriesFileNames({ count: 2, instanceNumbers: [-1, 2], meta, format: "jpeg" })).toEqual(["GRAPHY_CT_S3_I0001.jpg", "GRAPHY_CT_S3_I0002.jpg"]);
  });
  it("名前は患者の情報を取らず、許される文字だけ", () => {
    for (const n of seriesFileNames({ count: 5, meta: { modality: "C/T..", seriesNumber: 3 }, format: "png" })) expect(n).toMatch(/^[A-Za-z0-9_-]{1,80}\.(png|jpg|tif)$/);
    expect(seriesFolderName(meta)).toBe("GRAPHY_CT_S3");
    expect(seriesFolderName({})).toBe("GRAPHY");
  });
});

describe("runSeriesExport", () => {
  it("全枚を順に書き、最後に commit。進捗は 0..N。窓は全枚で同じ（枚ごとに変えない）", async () => {
    const { sink, written } = makeSink();
    const prog: number[] = [];
    // 3 枚の値の範囲はばらばらだが、固定の窓 [0,100] で焼くので 50 → 128 付近になる
    const r = await runSeriesExport(base({ sink, onProgress: (d: number) => prog.push(d), instanceNumbers: [1, 2, 3] }));
    expect(r).toEqual({ status: "done", written: 3, width: 2, height: 1, pixelSpacingWritten: false });
    expect(sink.calls).toEqual(["write:GRAPHY_CT_S3_I0001.png", "write:GRAPHY_CT_S3_I0002.png", "write:GRAPHY_CT_S3_I0003.png", "commit"]);
    expect(prog).toEqual([0, 1, 2, 3]);
    expect(written.map((w) => w.bytes[0])).toEqual([0, 128, 255]);
  });
  it("窓が無いときは最初の 1 枚から 1 度だけ決め、以後の枚では変えない", async () => {
    const { sink, written } = makeSink();
    // 1 枚目 [0,100] の自動窓で、2 枚目の同じ画素値 0 も同じ値に焼かれる（2 枚目だけの自動窓なら別の値になる）
    const slices = [slice(0, 100), slice(0, 1000)];
    await runSeriesExport(base({ ids: ["a", "b"], window: null, sink, readSlice: async (_: string, i: number) => slices[i] }));
    expect(written[0].bytes[0]).toBe(written[1].bytes[0]);
    expect(written[1].bytes[1]).toBe(255); // 1000 は 1 枚目の窓の外
  });
  it("数値のまま: float32 TIFF（拡張子 tif）。画素値は窓によらない", async () => {
    const { sink, written } = makeSink();
    await runSeriesExport(base({ content: "values", format: "png", sink }));
    expect(written.map((w) => w.name.endsWith(".tif"))).toEqual([true, true, true]);
    expect(String.fromCharCode(written[0].bytes[0], written[0].bytes[1])).toBe("II");
  });
  it("中止: 次の枚の前で止まり、abort して、commit しない", async () => {
    const { sink } = makeSink();
    let n = 0;
    const reads = vi.fn(async () => slice(1, 2));
    const r = await runSeriesExport(base({ sink, readSlice: reads, isCancelled: () => n++ >= 2 }));
    expect(r).toEqual({ status: "cancelled" });
    expect(reads).toHaveBeenCalledTimes(1); // 中止の後の枚は読まない
    expect(sink.abort).toHaveBeenCalledTimes(1);
    expect(sink.commit).not.toHaveBeenCalled();
  });
  it("1 枚失敗（読めない）で全消し: abort・commit なし・例外", async () => {
    const { sink, written } = makeSink();
    await expect(runSeriesExport(base({ sink, readSlice: async (id: string) => (id === "c" ? null : slice(1, 2)) }))).rejects.toBeInstanceOf(SeriesExportError);
    expect(sink.abort).toHaveBeenCalledTimes(1);
    expect(sink.commit).not.toHaveBeenCalled();
    expect(written).toEqual([]);
  });
  it("書き込みの失敗・読み出しの例外でも全消しする。abort 自体の失敗で成功を返さない", async () => {
    const a = makeSink();
    a.sink.write = vi.fn(async (name: string) => { if (name.endsWith("0002.png")) throw new Error("disk"); });
    a.sink.abort = vi.fn(async () => { throw new Error("cannot remove"); });
    await expect(runSeriesExport(base({ sink: a.sink, instanceNumbers: [1, 2, 3] }))).rejects.toThrow("disk");
    expect(a.sink.abort).toHaveBeenCalledTimes(1);
    expect(a.sink.commit).not.toHaveBeenCalled();
    const b = makeSink();
    await expect(runSeriesExport(base({ sink: b.sink, readSlice: async () => { throw new Error("load"); } }))).rejects.toThrow("load");
    expect(b.sink.abort).toHaveBeenCalledTimes(1);
  });
  it("commit の失敗も abort して例外にする", async () => {
    const { sink } = makeSink();
    sink.commit = vi.fn(async () => { throw new Error("end"); });
    await expect(runSeriesExport(base({ sink }))).rejects.toThrow("end");
    expect(sink.abort).toHaveBeenCalledTimes(1);
  });
});

describe("createFolderSink", () => {
  it("write は token と名前を渡し、失敗は例外。commit / abort は 1 度だけ end を呼ぶ", async () => {
    const bridge = {
      exportFolderWrite: vi.fn(async (p: { name: string }) => (p.name === "bad.png" ? { ok: false as const, reason: "exists" } : { ok: true as const })),
      exportFolderEnd: vi.fn(async () => ({ ok: true, written: 1, removed: 0 })),
    };
    const s = createFolderSink(bridge, "tok");
    await s.write("ok.png", new Uint8Array(1));
    expect(bridge.exportFolderWrite).toHaveBeenCalledWith({ token: "tok", name: "ok.png", bytes: expect.any(Uint8Array) });
    await expect(s.write("bad.png", new Uint8Array(1))).rejects.toThrow("exists");
    await s.abort();
    await s.abort();
    expect(bridge.exportFolderEnd).toHaveBeenCalledTimes(1);
    expect(bridge.exportFolderEnd).toHaveBeenCalledWith({ token: "tok", action: "abort" });
  });
  it("end が失敗（ok:false）なら、成功扱いにせず例外", async () => {
    const s = createFolderSink({ exportFolderEnd: async () => ({ ok: false, written: 0, removed: 0 }) }, "t");
    await expect(s.commit()).rejects.toThrow();
  });
});

describe("web の見積もりと ZIP", () => {
  it("上限ちょうどは通し、1 超えると拒否（件数 65,535・1GiB）", () => {
    expect(estimateSeriesExport({ count: ZIP_MAX_ENTRIES, width: 1, height: 1, content: "pixels", scale: 1 }).blocked).toBeNull();
    expect(estimateSeriesExport({ count: ZIP_MAX_ENTRIES + 1, width: 1, height: 1, content: "pixels", scale: 1 }).blocked).toBe("count");
    // 値: 1 枚 = w*h*4。1GiB ちょうど（256Mi 画素）
    const px = WEB_SERIES_MAX_BYTES / 4;
    expect(estimateSeriesExport({ count: 1, width: px, height: 1, content: "values", scale: 1 }).blocked).toBeNull();
    expect(estimateSeriesExport({ count: 1, width: px + 1, height: 1, content: "values", scale: 1 }).blocked).toBe("size");
  });
  it("原寸は倍率の 2 乗で増える。数値は倍率に依らない", () => {
    expect(estimateSeriesExport({ count: 2, width: 10, height: 10, content: "pixels", scale: 3 }).total).toBe(2 * 900);
    expect(estimateSeriesExport({ count: 2, width: 10, height: 10, content: "values", scale: 3 }).total).toBe(2 * 400);
  });
  it("ZIP sink: 積んで commit で 1 回だけ渡す。中身の名前と件数が一致", async () => {
    const out: Uint8Array[] = [];
    const s = createZipSink((z) => out.push(z));
    await s.write("GRAPHY_CT_S3_I0001.png", Uint8Array.from([1, 2]));
    await s.write("GRAPHY_CT_S3_I0002.png", Uint8Array.from([3]));
    expect(out).toHaveLength(0);
    await s.commit();
    expect(out).toHaveLength(1);
    const zip = out[0];
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    expect(dv.getUint32(zip.length - 22, true)).toBe(0x06054b50);
    expect(dv.getUint16(zip.length - 22 + 10, true)).toBe(2);
    const text = new TextDecoder("latin1").decode(zip);
    expect(text).toContain("GRAPHY_CT_S3_I0001.png");
    expect(text).toContain("GRAPHY_CT_S3_I0002.png");
  });
  it("ZIP sink: abort 後は何も渡さない。実際の大きさが上限を超えたら write で失敗", async () => {
    const out: Uint8Array[] = [];
    const s = createZipSink((z) => out.push(z));
    await s.write("a.png", new Uint8Array(1));
    await s.abort();
    await s.commit();
    expect(out).toHaveLength(0);
    const big = createZipSink(() => undefined);
    await big.write("a.tif", { length: WEB_SERIES_MAX_BYTES } as unknown as Uint8Array);
    await expect(big.write("b.tif", new Uint8Array(1))).rejects.toThrow("zip-too-large");
  });
});

describe("resolveSeriesRange", () => {
  const series = { count: 10, blocked: null };
  const a = { range: "series" as const, content: "pixels" as const, crop: false, series, sink: "folder" as const, dims: { width: 512, height: 512 }, scale: 1 };
  it("既定の組み合わせ（原寸）なら series のまま。画面のまま・crop・合成・カラーなら current に戻し理由を返す", () => {
    expect(resolveSeriesRange(a).range).toBe("series");
    expect(resolveSeriesRange({ ...a, content: "screen" })).toMatchObject({ range: "current", structural: "screen" });
    expect(resolveSeriesRange({ ...a, crop: true })).toMatchObject({ range: "current", structural: "crop" });
    expect(resolveSeriesRange({ ...a, series: { count: 10, blocked: "synthetic" } })).toMatchObject({ range: "current", structural: "synthetic" });
    expect(resolveSeriesRange({ ...a, series: { count: 10, blocked: "color" } }).structural).toBe("color");
    expect(resolveSeriesRange({ ...a, series: null }).range).toBe("current");
  });
  it("web は見積もりが超えると sizeBlocked。desktop（フォルダ）は大きさで止めない", () => {
    const huge = { ...a, sink: "zip" as const, series: { count: 500, blocked: null }, dims: { width: 2000, height: 2000 }, content: "values" as const };
    expect(resolveSeriesRange(huge).sizeBlocked).toBe("size");
    expect(resolveSeriesRange({ ...huge, sink: "folder" }).sizeBlocked).toBeNull();
    expect(resolveSeriesRange({ ...huge, series: { count: 70000, blocked: null }, dims: null }).sizeBlocked).toBe("count");
  });
});

describe("DICOM のシリーズ", () => {
  const meta = { modality: "XA", seriesNumber: 2 };
  it("uniqueSopIds: 先に出た順に重複なく並べる（XA の多フレームは 1 件）。SOP を取れない画像は数える", () => {
    const map: Record<string, string | null> = { f1: "S1", f2: "S1", f3: "S1", g: "S2", x: null };
    expect(uniqueSopIds(["f1", "f2", "g", "f3"], (id) => map[id])).toEqual({ sops: ["S1", "S2"], missing: 0 });
    expect(uniqueSopIds(["f1", "x"], (id) => map[id])).toEqual({ sops: ["S1"], missing: 1 });
  });
  it("名前は GRAPHY_<Modality>_S<n>_I<番号>.dcm", () => {
    expect(seriesFileNames({ count: 2, instanceNumbers: [5, 6], meta, format: "dicom" })).toEqual(["GRAPHY_XA_S2_I0005.dcm", "GRAPHY_XA_S2_I0006.dcm"]);
  });
  it("表示状態は全枚で同じ値を渡し、順に書いて最後に commit。進捗は 0..N", async () => {
    const { sink } = makeSink();
    const display = { windowCenter: 40, windowWidth: 400, invert: true };
    const seen: unknown[] = [];
    const prog: number[] = [];
    const r = await runDicomSeriesExport({
      sops: ["a", "b", "c"], instanceNumbers: [1, 2, 3], display, meta,
      fetchDicom: async (sop, d) => { seen.push(d); return Uint8Array.from([sop.charCodeAt(0)]); },
      isCancelled: () => false, onProgress: (d) => prog.push(d), sink,
    });
    expect(r).toEqual({ status: "done", written: 3 });
    expect(seen).toEqual([display, display, display]);
    expect(sink.calls).toEqual(["write:GRAPHY_XA_S2_I0001.dcm", "write:GRAPHY_XA_S2_I0002.dcm", "write:GRAPHY_XA_S2_I0003.dcm", "commit"]);
    expect(prog).toEqual([0, 1, 2, 3]);
  });
  it("keep は display が null のまま全枚へ渡る", async () => {
    const { sink } = makeSink();
    const seen: unknown[] = [];
    await runDicomSeriesExport({ sops: ["a", "b"], display: null, meta, fetchDicom: async (_s, d) => { seen.push(d); return new Uint8Array(1); }, isCancelled: () => false, sink });
    expect(seen).toEqual([null, null]);
  });
  it("【負例】3 枚目の取得が失敗したら、全部消して（abort）commit せず、失敗を投げる", async () => {
    const { sink, written } = makeSink();
    let n = 0;
    await expect(runDicomSeriesExport({
      sops: ["a", "b", "c"], display: null, meta, isCancelled: () => false, sink,
      fetchDicom: async () => { if (++n === 3) throw new Error("not-found"); return new Uint8Array(1); },
    })).rejects.toMatchObject({ name: "SeriesExportError", message: "not-found", index: 2 });
    expect(sink.calls).toContain("abort");
    expect(sink.calls).not.toContain("commit");
    expect(written).toEqual([]);
  });
  it("【負例】書き込みの失敗（256MiB 超など）も全消し", async () => {
    const { sink } = makeSink();
    sink.write = vi.fn(async () => { throw new Error("export-folder-write: too-large"); });
    await expect(runDicomSeriesExport({ sops: ["a"], display: null, meta, isCancelled: () => false, sink, fetchDicom: async () => new Uint8Array(1) })).rejects.toThrow(/too-large/);
    expect(sink.abort).toHaveBeenCalledTimes(1);
    expect(sink.commit).not.toHaveBeenCalled();
  });
  it("中止: 次の 1 件の前で止まり、全部消す", async () => {
    const { sink } = makeSink();
    let cancel = false;
    const r = await runDicomSeriesExport({
      sops: ["a", "b", "c"], display: null, meta, sink,
      isCancelled: () => cancel,
      fetchDicom: async () => { cancel = true; return new Uint8Array(1); },
    });
    expect(r).toEqual({ status: "cancelled" });
    expect(sink.calls).toContain("abort");
    expect(sink.commit).not.toHaveBeenCalled();
  });
  it("resolveSeriesRange: DICOM は画面のまま・切り出し・カラーの制約を受けず、合成が混じるときだけ選べない", () => {
    const b = { range: "series" as const, content: "screen" as const, crop: true, sink: "folder" as const, dims: null, scale: 1, format: "dicom" as const };
    expect(resolveSeriesRange({ ...b, series: { count: 5, blocked: "color", dicomBlocked: null } })).toMatchObject({ range: "series", structural: null });
    expect(resolveSeriesRange({ ...b, series: { count: 5, blocked: null, dicomBlocked: "synthetic" } })).toMatchObject({ range: "current", structural: "synthetic" });
    // DICOM 以外は従来どおり
    expect(resolveSeriesRange({ ...b, format: "png", series: { count: 5, blocked: null, dicomBlocked: null } })).toMatchObject({ range: "current", structural: "screen" });
  });
});
