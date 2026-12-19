// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { IMPORT_PATH_MAX_POINTS, VIRTUAL_ENDO_CTX_KEY, readVirtualEndoCtx, takeImportPath } from "./virtualEndoCtx";

const put = (importPath: unknown, seriesUid = "1.2.3") => localStorage.setItem(VIRTUAL_ENDO_CTX_KEY, JSON.stringify({ study: { studyInstanceUid: "1.2" }, series: { seriesInstanceUid: seriesUid }, c: 1, ts: 5, importPath }));
const PTS = [[0, 0, 0], [1, 2, 3], [4, 5, 6]];

describe("起動コンテキストに付いてきた経路", () => {
  beforeEach(() => localStorage.clear());

  it("1 回だけ取り出せる（取り出したら消える。起動のほかの中身は残る）", () => {
    put({ name: "気管", points: PTS });
    expect(takeImportPath("1.2.3")).toEqual({ name: "気管", points: PTS });
    expect(takeImportPath("1.2.3")).toBeNull();
    const ctx = readVirtualEndoCtx()!;
    expect(ctx.importPath).toBeUndefined();
    expect([ctx.study.studyInstanceUid, ctx.series?.seriesInstanceUid, ctx.c, ctx.ts]).toEqual(["1.2", "1.2.3", 1, 5]);
  });

  it("表示中のシリーズ宛てでなければ取り出さず、残す（負例）", () => {
    put({ name: "a", points: PTS }, "9.9");
    expect(takeImportPath("1.2.3")).toBeNull();
    expect(readVirtualEndoCtx()!.importPath).toBeDefined();
    expect(takeImportPath("9.9")).not.toBeNull();
  });

  it("形が壊れているものは受け取らず、消す（負例）", () => {
    const many = Array.from({ length: IMPORT_PATH_MAX_POINTS + 1 }, (_, i) => [i, 0, 0]);
    for (const bad of [{ name: "a", points: [[0, 0, 0]] }, { name: "a", points: [[0, 0], [1, 1]] }, { name: "a", points: [[0, 0, 0], [1, null, 2]] }, { name: 3, points: PTS }, { name: "a", points: "x" }, { name: "a", points: many }]) {
      put(bad);
      expect(takeImportPath("1.2.3")).toBeNull();
      expect(readVirtualEndoCtx()!.importPath).toBeUndefined();
    }
    expect(takeImportPath("1.2.3")).toBeNull(); // コンテキストに経路が無い
    localStorage.clear();
    expect(takeImportPath("1.2.3")).toBeNull(); // コンテキストが無い
  });

  it("名前は 80 文字までに切る", () => {
    put({ name: "x".repeat(200), points: PTS });
    expect(takeImportPath("1.2.3")!.name.length).toBe(80);
  });
});
