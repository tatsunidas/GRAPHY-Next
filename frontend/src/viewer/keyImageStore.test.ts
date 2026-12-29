// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listReportsByStudy: vi.fn(),
  getReport: vi.fn(),
  createReport: vi.fn(),
  updateReport: vi.fn(),
}));
vi.mock("../api", () => api);
vi.mock("../report/reportDefaults", () => ({ resolveDefaultReportType: async () => "GENERAL", createReportWithAuthor: api.createReport }));

import {
  addKey,
  entryMatches,
  getCachedKeyImages,
  isKey,
  keyIndices,
  loadKeyImages,
  neighborIndex,
  nextKeySeries,
  orderSeriesUids,
  pickKeyInSeries,
  removeKey,
  toggleKeyImage,
  type KeyImageEntry,
  type KeyImageRef,
} from "./keyImageStore";

const ref = (sop: string, frame0: number | null = null): KeyImageRef => ({
  instanceNumber: null,
  sopInstanceUid: sop, seriesInstanceUid: "S", frame0, label: `L-${sop}`,
});
const dto = (sop: string, frameNumber: number | null = null) => ({
  id: sop, sopInstanceUid: sop, seriesInstanceUid: "S", frameNumber, label: null, annotation: null, sortOrder: 0,
});
const study = { studyInstanceUid: "ST", patientId: "P" };

describe("キー画像の純関数", () => {
  it("登録は冪等で、重複しない", () => {
    const a = addKey([], ref("1"));
    expect(addKey(a, ref("1"))).toHaveLength(1);
    expect(a[0].frameNumber).toBeNull();
  });

  it("マルチフレームはフレームが違えば別の画像（保存は 1 始まり）", () => {
    const a = addKey(addKey([], ref("1", 0)), ref("1", 2));
    expect(a.map((e) => e.frameNumber)).toEqual([1, 3]);
    expect(isKey(a, "1", 0)).toBe(true);
    expect(isKey(a, "1", 1)).toBe(false);
    expect(isKey(a, "1", 2)).toBe(true);
  });

  it("フレームを持たない登録（レポート編集画面で足したもの）は、その SOP のどのフレームにも一致する", () => {
    const e: KeyImageEntry = { sopInstanceUid: "1", seriesInstanceUid: "S", frameNumber: null };
    expect(entryMatches(e, "1", 5)).toBe(true);
    expect(entryMatches(e, "2", null)).toBe(false);
  });

  it("解除は冪等で、別の画像は残る", () => {
    const a = addKey(addKey([], ref("1")), ref("2"));
    const b = removeKey(a, "1", null);
    expect(b.map((e) => e.sopInstanceUid)).toEqual(["2"]);
    expect(removeKey(b, "1", null)).toHaveLength(1);
  });

  it("前後の引き当て: 端・0 件は null（折り返さない）", () => {
    expect(neighborIndex([2, 5, 9], 5, 1)).toBe(9);
    expect(neighborIndex([2, 5, 9], 5, -1)).toBe(2);
    expect(neighborIndex([2, 5, 9], 9, 1)).toBeNull();
    expect(neighborIndex([2, 5, 9], 2, -1)).toBeNull();
    expect(neighborIndex([2, 5, 9], 3, 1)).toBe(5);
    expect(neighborIndex([2, 5, 9], 3, -1)).toBe(2);
    expect(neighborIndex([], 0, 1)).toBeNull();
  });

  it("表示スタックの中の位置を、別のスタディ・別シリーズの画像は拾わずに引く", () => {
    const list = addKey(addKey([], ref("b")), ref("d"));
    const stack = ["a", "b", "c", "d", "x"];
    const idx = keyIndices(list, stack, (id) => (id === "x" ? null : { sop: id, frame0: null }));
    expect(idx).toEqual([1, 3]);
  });
});

describe("toggleKeyImage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api.updateReport.mockImplementation(async (_id: string, req: { keyImages: unknown[] }) => ({
      keyImages: (req.keyImages as KeyImageEntry[]).map((k) => dto(k.sopInstanceUid, k.frameNumber)),
    }));
  });

  it("下書きに 1 件足す。全置換の中身は、既存を保って足した 1 件を含む", async () => {
    api.listReportsByStudy.mockResolvedValue([{ id: "R", status: "DRAFT" }]);
    api.getReport.mockResolvedValue({ id: "R", keyImages: [dto("1")] });
    const r = await toggleKeyImage(study, ref("2"));
    expect(r).toEqual({ kind: "added", count: 2 });
    const sent = api.updateReport.mock.calls[0][1].keyImages;
    expect(sent.map((k: { sopInstanceUid: string }) => k.sopInstanceUid)).toEqual(["1", "2"]);
    expect(sent.map((k: { sortOrder: number }) => k.sortOrder)).toEqual([0, 1]);
    expect(api.createReport).not.toHaveBeenCalled();
    expect(getCachedKeyImages("ST")).toHaveLength(2);
  });

  it("登録済みの画像でもう一度呼ぶと解除になる", async () => {
    api.listReportsByStudy.mockResolvedValue([{ id: "R", status: "DRAFT" }]);
    api.getReport.mockResolvedValue({ id: "R", keyImages: [dto("1")] });
    expect(await toggleKeyImage(study, ref("1"))).toEqual({ kind: "removed", count: 0 });
    expect(api.updateReport.mock.calls[0][1].keyImages).toEqual([]);
  });

  it("レポートが 1 つも無いスタディでは下書きを作ってから登録する", async () => {
    api.listReportsByStudy.mockResolvedValue([]);
    api.createReport.mockResolvedValue({ id: "N", keyImages: [] });
    expect(await toggleKeyImage(study, ref("1"))).toEqual({ kind: "added", count: 1 });
    expect(api.createReport).toHaveBeenCalledTimes(1);
    expect(api.createReport.mock.calls[0][0]).toMatchObject({ patientId: "P", studyInstanceUid: "ST" });
    expect(api.updateReport.mock.calls[0][0]).toBe("N");
  });

  it("確定済みしか無いスタディでは何も書かない（下書きも作らない）", async () => {
    api.listReportsByStudy.mockResolvedValue([{ id: "F", status: "FINAL" }]);
    expect(await toggleKeyImage(study, ref("1"))).toEqual({ kind: "final-only" });
    expect(api.createReport).not.toHaveBeenCalled();
    expect(api.updateReport).not.toHaveBeenCalled();
  });

  it("他の利用者のロックで 409 になったら失敗を返し、写しは変えない", async () => {
    api.listReportsByStudy.mockResolvedValue([{ id: "R", status: "DRAFT" }]);
    api.getReport.mockResolvedValue({ id: "R", keyImages: [] });
    api.updateReport.mockRejectedValue(new Error("409 他の人 が編集中です"));
    const before = getCachedKeyImages("ST").length;
    const r = await toggleKeyImage(study, ref("9"));
    expect(r.kind).toBe("error");
    expect(getCachedKeyImages("ST")).toHaveLength(before);
  });

  it("編集者名（レポート編集画面と同じ localStorage）を editedBy に載せる", async () => {
    localStorage.setItem("graphy.report.editorName", " 読影医A ");
    api.listReportsByStudy.mockResolvedValue([{ id: "R", status: "DRAFT" }]);
    api.getReport.mockResolvedValue({ id: "R", keyImages: [] });
    await toggleKeyImage(study, ref("1"));
    expect(api.updateReport.mock.calls[0][1].editedBy).toBe("読影医A");
  });
});

describe("loadKeyImages", () => {
  beforeEach(() => vi.clearAllMocks());

  it("下書きがあればその keyImages、無ければ確定済みの keyImages（重複は 1 件）", async () => {
    api.listReportsByStudy.mockResolvedValueOnce([{ id: "R", status: "DRAFT" }, { id: "F", status: "FINAL" }]);
    api.getReport.mockResolvedValueOnce({ keyImages: [dto("d")] });
    expect((await loadKeyImages("S1")).map((e) => e.sopInstanceUid)).toEqual(["d"]);

    api.listReportsByStudy.mockResolvedValueOnce([{ id: "F", status: "FINAL" }, { id: "A", status: "ADDENDUM" }]);
    api.getReport.mockResolvedValueOnce({ keyImages: [dto("x")] }).mockResolvedValueOnce({ keyImages: [dto("x"), dto("y")] });
    expect((await loadKeyImages("S2")).map((e) => e.sopInstanceUid)).toEqual(["x", "y"]);
  });

  it("読み込みに失敗したら例外を投げ、写しは空にしない", async () => {
    api.listReportsByStudy.mockResolvedValueOnce([{ id: "R", status: "DRAFT" }]);
    api.getReport.mockResolvedValueOnce({ keyImages: [dto("k")] });
    await loadKeyImages("S3");
    api.listReportsByStudy.mockRejectedValueOnce(new Error("down"));
    await expect(loadKeyImages("S3")).rejects.toThrow("down");
    expect(getCachedKeyImages("S3")).toHaveLength(1);
  });
});

describe("他シリーズへの移動（段 2）", () => {
  const e = (sop: string, series: string, frame: number | null = null): KeyImageEntry => ({ sopInstanceUid: sop, seriesInstanceUid: series, frameNumber: frame });
  const order = orderSeriesUids([
    { seriesInstanceUid: "C", seriesNumber: null },
    { seriesInstanceUid: "B", seriesNumber: 2 },
    { seriesInstanceUid: "A", seriesNumber: 1 },
    { seriesInstanceUid: "D", seriesNumber: null },
  ]);

  it("シリーズの順は seriesNumber の昇順・番号なしは最後（同順位は元の並び）", () => {
    expect(order).toEqual(["A", "B", "C", "D"]);
  });

  it("次（前）のシリーズは、キー画像の無いシリーズを飛ばして引く", () => {
    const keys = [e("a1", "A"), e("c1", "C")]; // B・D には無い
    expect(nextKeySeries(keys, order, "A", 1)).toBe("C");
    expect(nextKeySeries(keys, order, "C", -1)).toBe("A");
  });

  it("負例: 端・一覧に無いシリーズ・キー画像の無い向きは null（折り返さない）", () => {
    const keys = [e("a1", "A"), e("c1", "C")];
    expect(nextKeySeries(keys, order, "C", 1)).toBeNull(); // D には無い
    expect(nextKeySeries(keys, order, "A", -1)).toBeNull();
    expect(nextKeySeries(keys, order, "ZZ", 1)).toBeNull();
    expect(nextKeySeries([], order, "A", 1)).toBeNull();
  });

  it("キー画像の無いシリーズ（現在地）からでも、向こうのシリーズへ引ける", () => {
    expect(nextKeySeries([e("c1", "C")], order, "B", 1)).toBe("C");
    expect(nextKeySeries([e("a1", "A")], order, "B", -1)).toBe("A");
  });

  it("入口は、次なら instanceNumber が最小・前なら最大のキー画像（同じ SOP はフレーム順・番号なしは最後）", () => {
    const keys = [e("s3", "B"), e("s1", "B"), e("s2", "B", 4), e("s2", "B", 2), e("x", "A"), e("sn", "B")];
    const nums = new Map<string, number | null>([["s1", 1], ["s2", 2], ["s3", 3], ["sn", null], ["x", 1]]);
    expect(pickKeyInSeries(keys, "B", nums, 1)).toMatchObject({ sopInstanceUid: "s1" });
    expect(pickKeyInSeries(keys, "B", nums, -1)).toMatchObject({ sopInstanceUid: "sn" });
    const noNull = keys.filter((k) => k.sopInstanceUid !== "sn");
    expect(pickKeyInSeries(noNull, "B", nums, -1)).toMatchObject({ sopInstanceUid: "s3" });
    const two = [e("s2", "B", 4), e("s2", "B", 2)];
    expect(pickKeyInSeries(two, "B", nums, 1)).toMatchObject({ frameNumber: 2 });
    expect(pickKeyInSeries(two, "B", nums, -1)).toMatchObject({ frameNumber: 4 });
  });

  it("負例: そのシリーズにキー画像が無ければ null（他シリーズのものを返さない）", () => {
    expect(pickKeyInSeries([e("x", "A")], "B", new Map(), 1)).toBeNull();
  });
});
