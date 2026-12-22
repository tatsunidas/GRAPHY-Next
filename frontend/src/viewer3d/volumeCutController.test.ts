import { beforeEach, describe, expect, it } from "vitest";
import { clearUndo, redo, undo } from "./undoStore";
import { isLassoOp } from "./volumeCutSet";
import { VolumeCutController, type VolumeCutHost } from "./volumeCutController";

// i を画面の x、j を y にそのまま写す。
const MAP = { x: [10, 0, 0, 5], y: [0, 10, 0, 5], w: [0, 0, 0, 1] };
const LEFT: [number, number][] = [[0, 0], [20, 0], [20, 40], [0, 40]]; // i=0,1
const N = 4 * 4 * 2;
const GEOM = { dims: [4, 4, 2] as [number, number, number], spacing: [1, 1, 1] as [number, number, number], origin: [-1.5, -1.5, 0] as [number, number, number], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };

function make(opts: { shared?: boolean; scale?: number } = {}) {
  const cacheArray = Int16Array.from({ length: N }, (_, i) => i * 3 - 10);
  let scale = opts.scale ?? 1;
  let data: Int16Array | Float32Array = opts.shared ? cacheArray : Float32Array.from(cacheArray, (v) => v * scale);
  let commits = 0;
  const host: VolumeCutHost = {
    geom: GEOM,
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

  it("removedSlice: 投げ縄と ROI の和集合を、スライスごとの面で返す（総当たりの添字計算と一致）。切っていないスライスは null", async () => {
    const t = make();
    expect(t.c.getOpsCount()).toBe(0);
    expect(t.c.removedSlice(0)).toBeNull();
    await t.c.cut(MAP, LEFT, "inside"); // i=0,1 の全 j・全 k
    const mask = new Uint8Array(N);
    mask[(1 * 4 + 2) * 4 + 3] = 1; // (i=3, j=2, k=1)
    await t.c.cutMask(mask, "inside", "seg");
    expect(t.c.getOpsCount()).toBe(2);
    for (let k = 0; k < 2; k++) {
      const plane = t.c.removedSlice(k)!;
      for (let j = 0; j < 4; j++) {
        for (let i = 0; i < 4; i++) {
          const expected = i < 2 || (i === 3 && j === 2 && k === 1) ? 1 : 0;
          expect(plane[j * 4 + i], `i${i} j${j} k${k}`).toBe(expected);
        }
      }
    }
    expect(t.c.removedSlice(2)).toBeNull();
    expect(t.c.removedSlice(-1)).toBeNull();
  });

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

describe("保存した切り取りの適用", () => {
  beforeEach(() => clearUndo());

  it("列は元に戻す・やり直しに追従し、適用は 1 手で戻る", async () => {
    const t = make();
    await t.c.cut(MAP, LEFT, "inside");
    const ops = t.c.getOps().filter(isLassoOp);
    expect(ops).toHaveLength(1);
    undo();
    expect(t.c.getOps()).toHaveLength(0);
    redo();
    expect(t.c.getOps()).toEqual(ops);

    const other = make();
    clearUndo();
    expect(await other.c.applySet([...ops, ...ops])).toBe(16);
    expect(other.view()).toEqual(cutLeft);
    expect(other.c.getState()).toMatchObject({ cuts: 2, voxels: 16 });
    undo();
    expect(other.view()).toEqual(original);
    expect(other.c.getState()).toMatchObject({ cuts: 0, voxels: 0 });
    redo();
    expect(other.view()).toEqual(cutLeft);
    expect(other.c.undoLast()).toBe(true);
    expect(other.view()).toEqual(original);
  });
});

describe("ROI（マスク）による切り取り", () => {
  beforeEach(() => clearUndo());
  // i が 0,1 の列がマスク（LEFT と同じ範囲）。
  const mask = Uint8Array.from({ length: N }, (_, i) => (i % 4 < 2 ? 1 : 0));

  it("内側を切る・戻す・やり直す。履歴は 1 手で、見出しは undoLast の対象", async () => {
    const t = make();
    expect(await t.c.cutMask(mask, "inside", "roi")).toBe(16);
    expect(t.view()).toEqual(cutLeft);
    expect(t.c.getOps()).toMatchObject([{ kind: "mask", source: "roi", mode: "inside" }]);
    expect(t.c.getState()).toMatchObject({ cuts: 1, voxels: 16 });
    expect(t.c.undoLast()).toBe(true);
    expect(t.view()).toEqual(original);
    expect(t.c.getOps()).toHaveLength(0);
    redo();
    expect(t.view()).toEqual(cutLeft);
  });

  it("外側を切ると内側だけが残る", async () => {
    const t = make();
    expect(await t.c.cutMask(mask, "outside", "roi")).toBe(16);
    expect(t.view()).toEqual(original.map((v, i) => (i % 4 < 2 ? v : -10)));
    undo();
    expect(t.view()).toEqual(original);
  });

  it("何も消えなければ積まない。大きさの違うマスクは受けない", async () => {
    const t = make();
    await t.c.cutMask(mask, "inside", "roi");
    const commits = t.commits();
    expect(await t.c.cutMask(mask, "inside", "roi")).toBe(0);
    expect(t.commits()).toBe(commits);
    expect(t.c.getState().cuts).toBe(1);
    expect(await t.c.cutMask(new Uint8Array(3), "inside", "roi")).toBeNull();
  });

  it("投げ縄と混ぜても 1 手ずつ戻る", async () => {
    const t = make();
    await t.c.cut(MAP, [[0, 0], [10, 0], [10, 40], [0, 40]], "inside"); // i=0 の列
    await t.c.cutMask(mask, "inside", "roi"); // i=1 だけが新しく消える
    expect(t.c.getState()).toMatchObject({ cuts: 2, voxels: 16 });
    t.c.undoLast();
    expect(t.c.getState()).toMatchObject({ cuts: 1, voxels: 8 });
  });
});

describe("区間の切り取り・列の差し替え・比較", () => {
  beforeEach(() => clearUndo());
  // 1 行 4 ボクセル。A は i=0,1、B は i=1,2（i=1 が重なる）。
  const rows = (from: number, len: number) => Int32Array.from(Array.from({ length: N / 4 }, (_, r) => [r * 4 + from, len]).flat());
  const op = (id: number, runs: Int32Array) => ({
    kind: "bone" as const,
    runs,
    bone: { id, seedMm: [0, 0, 0] as [number, number, number], T: 0, rMm: 0, filledMl: 0, protectedKept: 0, excludedRays: 0 },
  });
  const gone = (cols: number[]) => original.map((v, i) => (cols.includes(i % 4) ? -10 : v));

  it("cutRuns はまだ切っていない分だけを消し、1 手。全部切り済みなら積まない", () => {
    const t = make();
    expect(t.c.cutRuns(op(1, rows(0, 2)))).toBe(16);
    expect(t.c.cutRuns(op(2, rows(1, 2)))).toBe(8);
    expect(t.view()).toEqual(gone([0, 1, 2]));
    expect(t.c.cutRuns(op(3, rows(0, 3)))).toBe(0);
    expect(t.c.getState().cuts).toBe(2);
    expect(t.c.undoLast()).toBe(true);
    expect(t.view()).toEqual(gone([0, 1]));
    expect(t.c.getOps()).toHaveLength(1);
  });

  it("1 件だけ外すと、残る操作の範囲は消えたまま（重なりは戻らない）。履歴は 1 手", () => {
    const t = make();
    t.c.cutRuns(op(1, rows(0, 2)));
    t.c.cutRuns(op(2, rows(1, 2)));
    expect(t.c.replaceOps([t.c.getOps()[1]], "boneRestore")).toEqual({ removed: 0, restored: 8 });
    expect(t.view()).toEqual(gone([1, 2]));
    expect(t.c.getState()).toMatchObject({ cuts: 1, voxels: 16 });
    expect(t.c.undoLast()).toBe(true);
    expect(t.view()).toEqual(gone([0, 1, 2]));
    expect(t.c.getOps()).toHaveLength(2);
    redo();
    expect(t.view()).toEqual(gone([1, 2]));
  });

  it("投げ縄のかけた範囲は全体で持つので、先の骨を外しても投げ縄の分は残る", async () => {
    const t = make();
    t.c.cutRuns(op(1, rows(0, 2)));
    await t.c.cut(MAP, LEFT, "inside"); // i=0,1（骨の除去と全部重なるので新しく消えるものは無い → 積まない）
    await t.c.cut(MAP, [[0, 0], [30, 0], [30, 40], [0, 40]], "inside"); // i=0,1,2
    expect(t.c.getState().cuts).toBe(2);
    t.c.replaceOps(t.c.getOps().filter(isLassoOp), "boneRestore");
    expect(t.view()).toEqual(gone([0, 1, 2]));
  });

  it("比較の間は元の値に戻り、離すと除いた状態にビット単位で戻る。履歴は増えない", () => {
    const t = make();
    t.c.cutRuns(op(1, rows(0, 2)));
    t.c.setPreview(true);
    expect(t.view()).toEqual(original);
    expect(t.c.getState()).toMatchObject({ cuts: 1, voxels: 16 });
    t.c.refill(); // 比較中に画素を読み直しても、埋めない
    expect(t.view()).toEqual(original);
    t.c.setPreview(false);
    expect(t.view()).toEqual(gone([0, 1]));
    expect(t.c.undoLast()).toBe(true);
    expect(t.view()).toEqual(original);
    expect(t.c.undoLast()).toBe(false);
  });
});


describe("VolumeCutController.rebase（時相が変わったとき）", () => {
  beforeEach(() => clearUndo());

  function twoPhases() {
    const phase0 = Int16Array.from({ length: N }, (_, i) => i * 3 - 10);
    const phase1 = Int16Array.from({ length: N }, (_, i) => 1000 + i);
    let cache = phase0;
    let data: Int16Array | Float32Array = Float32Array.from(phase0);
    const host: VolumeCutHost = {
      geom: GEOM,
      voxelMm3: 500,
      getData: () => data as never,
      setData: (d) => (data = d as never),
      original: (i) => cache[i],
      sourceArray: () => cache.slice(),
      scale: () => 1,
      commit: () => undefined,
    };
    return {
      c: new VolumeCutController(host),
      view: () => Array.from(data),
      /** 描画の配列と元の画素を、時相 1 のものに入れ替える（画面側の `replaceScalars` に当たる）。 */
      toPhase1: () => {
        cache = phase1;
        data = Float32Array.from(phase1);
      },
      phase1,
    };
  }

  it("切り取りは新しい時相の画素に掛け直され、切った所は最小値、残りは新しい時相の値になる", async () => {
    const t = twoPhases();
    await t.c.cut(MAP, LEFT, "inside"); // i=0,1 を切る
    expect(t.c.rebase()).toBe(0);
    const min = Math.min(...t.phase1);
    const expected = Array.from(t.phase1, (v, i) => (i % 4 < 2 ? min : v));
    // rebase 前に配列を入れ替えていないので、まず入れ替える
    t.toPhase1();
    expect(t.c.rebase()).toBe(0);
    expect(t.view()).toEqual(expected);
    expect(t.c.getOpsCount()).toBe(1);
    expect(t.c.getState().voxels).toBe(16);
  });

  it("切り取りの履歴は、時相が変わったあとも元に戻せる（新しい時相の値で戻る）", async () => {
    const t = twoPhases();
    await t.c.cut(MAP, LEFT, "inside");
    t.toPhase1();
    t.c.rebase();
    expect(t.c.undoLast()).toBe(true);
    expect(t.view()).toEqual(Array.from(t.phase1));
  });

  it("骨の操作は外し、その数を返す。ほかの切り取りは残る", async () => {
    const t = twoPhases();
    await t.c.cut(MAP, LEFT, "inside");
    const bone = { kind: "bone" as const, runs: Int32Array.from([N - 2, 2]) } as never; // i=2,3（投げ縄の外）
    t.c.cutRuns(bone);
    expect(t.c.getOpsCount()).toBe(2);
    t.toPhase1();
    expect(t.c.rebase()).toBe(1);
    expect(t.c.getOpsCount()).toBe(1);
    const min = Math.min(...t.phase1);
    expect(t.view().slice(N - 2)).toEqual(Array.from(t.phase1.slice(N - 2))); // 骨の分は新しい時相の値に戻る
    expect(t.view()[0]).toBe(min);
  });

  it("何も切っていなければ配列に触れない", () => {
    const t = twoPhases();
    t.toPhase1();
    expect(t.c.rebase()).toBe(0);
    expect(t.view()).toEqual(Array.from(t.phase1));
  });
});
