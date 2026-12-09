import { describe, expect, it, vi } from "vitest";
import {
  getSegEditTarget, isEditOff, setActiveSegmentationId, setEditOff, subscribeRoiMaskStore,
} from "./roiMaskStore";

describe("編集モードの入り切り", () => {
  it("切っている間は対象が無いように見え、戻すと元の対象に戻る。変化は通知する", () => {
    setActiveSegmentationId("m1");
    const seen = vi.fn();
    const off = subscribeRoiMaskStore(seen);
    setEditOff(true);
    expect(isEditOff()).toBe(true);
    expect(getSegEditTarget().segmentationId).toBeNull();
    expect(getSegEditTarget()).toBe(getSegEditTarget());
    // 切っている間に対象を差し替える操作（分割の結果など）があっても、切ったまま。
    setActiveSegmentationId("m2");
    expect(getSegEditTarget().segmentationId).toBeNull();
    setEditOff(false);
    expect(getSegEditTarget().segmentationId).toBe("m2");
    expect(seen).toHaveBeenCalled();
    off();
  });
});
