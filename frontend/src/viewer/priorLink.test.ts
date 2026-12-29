import { afterEach, describe, expect, it, vi } from "vitest";
import { publishSlice, registerSliceSync, type SliceSyncState } from "./sliceSync";
import { getCrossPoint, pickCrossPoint, bindCrossPointViewport, registerCrossPointTile, crossPointForTile, tileStatusFor, resetCrossPointForTest } from "./crossPoint";
import { describeAlignment, linkBetween, removePriorLink, resetPriorLinksForTest, rigidFromMatrix, setPriorLink, translationFromPoints, type PriorEnd } from "./priorLink";

// 今回は z=0,5,..,95。前回は同じ体を z に +17mm（と x,y に少し）ずらして撮ったもの（z=17,22,..）。
const CUR: PriorEnd = { studyUid: "S-now", seriesUid: "cur", forUid: "F-now" };
const PRI: PriorEnd = { studyUid: "S-old", seriesUid: "pri", forUid: "F-old" };
const SHIFT = [3, -2, 17];
const matrix = [1, 0, 0, SHIFT[0], 0, 1, 0, SHIFT[1], 0, 0, 1, SHIFT[2], 0, 0, 0, 1];

function stack(z0: number, normal: [number, number, number] = [0, 0, 1]) {
  const state: SliceSyncState = {
    index: 0, nZ: 20, normal,
    ipps: Array.from({ length: 20 }, (_, i) => [0, 0, z0 + i * 5] as [number, number, number]),
  };
  return state;
}
const unregister: (() => void)[] = [];
function join(id: string, end: PriorEnd, state: SliceSyncState) {
  unregister.push(registerSliceSync({ id, group: "P1", getState: () => state, applyIndex: (z) => { state.index = z; }, series: () => end }));
}
const link = () => setPriorLink({ id: "l", current: CUR, prior: PRI, transform: rigidFromMatrix(matrix, [0, 0, 50]), anchor: [0, 0, 50], kind: "registration" });

afterEach(() => {
  unregister.splice(0).forEach((u) => u());
  resetPriorLinksForTest();
  resetCrossPointForTest();
});

describe("対応づけた検査の同期", () => {
  const scroll = (withLink: boolean) => {
    if (withLink) link();
    const cur = stack(0);
    const pri = stack(2); // 前回の z = 2, 7, ..
    join("a", CUR, cur);
    join("b", PRI, pri);
    cur.index = 10; // 今回の z=50 → 前回の z=67
    publishSlice("a");
    return { cur, pri };
  };
  it("変換を通して同じ体の位置の断面へ移る。変換を外すと違う断面になる", () => {
    const withLink = scroll(true).pri.index;
    expect(withLink).toBe(13); // 2+13*5=67
    unregister.splice(0).forEach((u) => u());
    resetPriorLinksForTest();
    const without = scroll(false).pri.index;
    expect(without).toBe(10); // 座標のまま（z=50 に最も近いのは 52）
    expect(without).not.toBe(withLink);
  });
  it("前回を動かすと今回は逆変換で移る", () => {
    const { cur, pri } = scroll(true);
    pri.index = 7; // z=37 → 今回の z=20
    publishSlice("b");
    expect(cur.index).toBe(4);
  });
  it("向きが違う断面どうしは動かさない", () => {
    link();
    const cur = stack(0);
    const pri = stack(2, [1, 0, 0]);
    pri.index = 3;
    join("a", CUR, cur);
    join("b", PRI, pri);
    cur.index = 10;
    publishSlice("a");
    expect(pri.index).toBe(3);
  });
  it("外すと対応は無くなる。同じ側どうしは写さない", () => {
    link();
    expect(linkBetween(CUR, PRI)).not.toBeNull();
    expect(linkBetween(CUR, { ...CUR, seriesUid: "cur2" })).toBeNull();
    removePriorLink("l");
    expect(linkBetween(CUR, PRI)).toBeNull();
  });
});

describe("3D ポイント", () => {
  function tile(id: string, end: PriorEnd, state: SliceSyncState, syncOn = false) {
    registerCrossPointTile({
      id, group: "P1", forUid: end.forUid, getState: () => state, applyIndex: (z) => { state.index = z; },
      syncOn: () => syncOn, studyUid: end.studyUid, seriesUid: end.seriesUid,
    });
    bindCrossPointViewport(`vp-${id}`, id);
  }
  it("前回のタイルにも同じ位置が出る。対応が無ければ出ない", () => {
    vi.useFakeTimers();
    const cur = stack(0);
    cur.index = 10;
    const pri = stack(2);
    tile("a", CUR, cur);
    tile("b", PRI, pri, true);
    link();
    pickCrossPoint("vp-a", [10, 20, 50]);
    expect(crossPointForTile("b")).toEqual([13, 18, 67]);
    expect(pri.index).toBe(13);
    expect(tileStatusFor("b")).toMatchObject({ kind: "on", via: "record" });
    expect(getCrossPoint()?.seriesUid).toBe("cur");
    resetPriorLinksForTest();
    expect(crossPointForTile("b")).toBeNull();
    expect(tileStatusFor("b")).toMatchObject({ kind: "foreign", reason: "none" });
    vi.useRealTimers();
  });
  it("座標系の UID が同じでも対応を先に使う", () => {
    const cur = stack(0);
    cur.index = 10;
    const same = { ...PRI, forUid: "F-now" };
    tile("a", CUR, cur);
    tile("b", same, stack(2));
    setPriorLink({ id: "l", current: CUR, prior: same, transform: rigidFromMatrix(matrix, [0, 0, 0]), anchor: [0, 0, 0], kind: "manual" });
    pickCrossPoint("vp-a", [0, 0, 50]);
    expect(crossPointForTile("b")).toEqual([3, -2, 67]);
  });
});

describe("表示する量", () => {
  it("2 点の平行移動と、前回を動かした量", () => {
    const t = translationFromPoints([10, 20, 50], [13, 18, 67]);
    expect(describeAlignment(t, [10, 20, 50])).toEqual({ move: [-3, 2, -17], rotationDeg: 0 });
  });
});
