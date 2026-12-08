import { beforeEach, describe, expect, it } from "vitest";
import { clearUndo, redo, undo } from "./undoStore";
import { VolumeCutController, type VolumeCutHost } from "./volumeCutController";

// i を画面の x、j を y にそのまま写す。
const MAP = { x: [10, 0, 0, 5], y: [0, 10, 0, 5], w: [0, 0, 0, 1] };
const LEFT: [number, number][] = [[0, 0], [20, 0], [20, 40], [0, 40]]; // i=0,1
const N = 4 * 4 * 2;

function make(opts: { shared?: boolean; scale?: number } = {}) {
  const cacheArray = Int16Array.from({ length: N }, (_, i) => i * 3 - 10);
  let scale = opts.scale ?? 1;
  let data: Int16Array | Float32Array = opts.shared ? cacheArray : Float32Array.from(cacheArray, (v) => v * scale);
  let commits = 0;
  const host: VolumeCutHost = {
    dims: [4, 4, 2],
    voxelMm3: 500,
    getData: () => data as never,
    setData: (d) => (data = d as never),
    original: (i) => cacheArray[i],
    sourceArray: () => (opts.shared ? cacheArray : cacheArray.slice()),
    scale: () => scale,
    commit: () => commits++,
  };
  return {
    c: new VolumeCutController(host),
    cacheArray,
    view: () => Array.from(data),
    rescale: (s: number) => {
      scale = s;
      data = Float32Array.from(cacheArray, (v) => v * s);
    },
    commits: () => commits,
  };
}
const original = Array.from({ length: N }, (_, i) => i * 3 - 10);
const cutLeft = original.map((v, i) => (i % 4 < 2 ? -10 : v));

describe("VolumeCutController", () => {
  beforeEach(() => clearUndo());

  it("切る・元に戻す・やり直す・すべて戻すで、配列が各時点と一致する", async () => {
    const t = make();
    expect(await t.c.cut(MAP, LEFT, "inside")).toBe(16);
    expect(t.view()).toEqual(cutLeft);
    expect(t.c.getState()).toMatchObject({ cuts: 1, voxels: 16, volumeMl: 8, progress: null });
    undo();
    expect(t.view()).toEqual(original);
    expect(t.c.getState()).toMatchObject({ cuts: 0, voxels: 0 });
    redo();
    expect(t.view()).toEqual(cutLeft);
    t.c.reset();
    expect(t.view()).toEqual(original);
    expect(t.c.getState().cuts).toBe(0);
    undo();
    expect(t.view()).toEqual(cutLeft);
    expect(t.c.getState().cuts).toBe(1);
  });

  it("キャッシュの配列そのものを描画しているときは、複製してから書く", async () => {
    const t = make({ shared: true });
    await t.c.cut(MAP, LEFT, "inside");
    expect(t.view()).toEqual(cutLeft);
    expect(Array.from(t.cacheArray)).toEqual(original);
  });

  it("最小値投影では最大値を書く。切り替えると書き直す", async () => {
    const t = make();
    await t.c.cut(MAP, LEFT, "inside");
    t.c.setFill("max");
    expect(t.view()).toEqual(original.map((v, i) => (i % 4 < 2 ? original[N - 1] : v)));
    expect(t.c.uncutData()).toEqual(Float32Array.from(original));
    t.c.setFill("min");
    expect(t.view()).toEqual(cutLeft);
  });

  it("校正の読み直しのあとも、倍率を掛けた値で切った所と戻す値が合う", async () => {
    const t = make();
    await t.c.cut(MAP, LEFT, "inside");
    t.rescale(2);
    t.c.refill();
    expect(t.view()).toEqual(cutLeft.map((v) => v * 2));
    undo();
    expect(t.view()).toEqual(original.map((v) => v * 2));
  });

  it("何も消えなければ、画素も履歴も変えない", async () => {
    const t = make();
    expect(await t.c.cut(MAP, [[200, 200], [210, 200], [205, 210]], "inside")).toBe(0);
    expect(t.commits()).toBe(0);
    expect(t.c.getState().cuts).toBe(0);
  });
});
