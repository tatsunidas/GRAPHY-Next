import { beforeEach, describe, expect, it, vi } from "vitest";
import { crossPointForTile, jumpToWorld, registerCrossPointTile, resetCrossPointForTest, type CrossPointTile } from "./crossPoint";

vi.mock("./crossPointRegistrySource", () => ({ refreshRegistryFor: async () => {} }));

const tile = (id: string, over: Partial<CrossPointTile> = {}) => {
  const applyIndex = vi.fn();
  registerCrossPointTile({
    id,
    group: "P",
    forUid: "F",
    seriesUid: "other",
    syncOn: () => false,
    getState: () => ({ index: 0, nZ: 3, ipps: [[0, 0, 0], [0, 0, 5], [0, 0, 10]], normal: [0, 0, 1] }),
    applyIndex,
    ...over,
  });
  return applyIndex;
};

describe("jumpToWorld", () => {
  beforeEach(() => resetCrossPointForTest());

  it("点のシリーズのタイルと Sync ON のタイルだけ動かし、印は全タイル", () => {
    const own = tile("own", { seriesUid: "S" });
    const synced = tile("sync", { syncOn: () => true });
    const idle = tile("idle");
    jumpToWorld([1, 1, 6], "F", "P", "S");
    expect(own).toHaveBeenCalledWith(1);
    expect(synced).toHaveBeenCalledWith(1);
    expect(idle).not.toHaveBeenCalled();
    expect(crossPointForTile("idle")).toEqual([1, 1, 6]);
  });

  it("動かしたタイルを元のスライスへ戻せる", () => {
    const own = tile("own", { seriesUid: "S" });
    const idle = tile("idle");
    const r = jumpToWorld([0, 0, 6], "F", "P", "S");
    expect(r.moved).toBe(1);
    r.restore();
    expect(own).toHaveBeenLastCalledWith(0);
    expect(idle).not.toHaveBeenCalled();
  });

  it("別の患者・別の座標系・範囲外は動かさない", () => {
    const otherPatient = tile("a", { group: "Q", seriesUid: "S" });
    const otherFor = tile("b", { forUid: "G", seriesUid: "S" });
    jumpToWorld([0, 0, 6], "F", "P", "S");
    const own = tile("c", { seriesUid: "S" });
    jumpToWorld([0, 0, 40], "F", "P", "S");
    expect(otherPatient).not.toHaveBeenCalled();
    expect(otherFor).not.toHaveBeenCalled();
    expect(own).not.toHaveBeenCalled();
  });
});
