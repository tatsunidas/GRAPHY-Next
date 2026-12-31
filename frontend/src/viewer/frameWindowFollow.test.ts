import { beforeEach, describe, expect, it, vi } from "vitest";

const windows: Record<string, { center: number; width: number } | null> = {};
vi.mock("./enhancedFunctionalGroups", () => ({ frameWindowOf: (id: string) => windows[id] ?? null }));
const captureVoiBaseline = vi.fn();
vi.mock("./sync", () => ({ captureVoiBaseline: (...a: unknown[]) => captureVoiBaseline(...a) }));
vi.mock("./thickSlab", () => ({ thickSlabSourceImageId: (id: string) => id.replace(/^slab:/, "") }));

import { followFrameWindow } from "./frameWindowFollow";
import { setWindowSource, type WindowSourceState } from "./windowSource";

function viewport(source: WindowSourceState | null) {
  const element = {};
  if (source) setWindowSource(element, source);
  const setProperties = vi.fn();
  return { element, setProperties, getProperties: () => ({}) };
}
const follow = (vp: ReturnType<typeof viewport>, id: string | undefined) => followFrameWindow(vp as never, "vp", id);

describe("followFrameWindow", () => {
  beforeEach(() => {
    windows.a = { center: 60, width: 500 };
    windows.zero = { center: 60, width: 0 };
    captureVoiBaseline.mockClear();
  });

  it("DICOM の窓のままなら、知らせを出さずにフレームの窓を当てる", () => {
    const vp = viewport({ origin: "header" });
    const range = follow(vp, "a")!;
    expect(range.upper - range.lower).toBeCloseTo(500);
    expect(vp.setProperties).toHaveBeenCalledWith({ voiRange: range }, true);
    expect(captureVoiBaseline).toHaveBeenCalledWith("vp", vp);
  });

  it("厚みスラブは中心のスライスの窓を使う", () => {
    expect(follow(viewport({ origin: "header" }), "slab:a")).not.toBeNull();
  });

  it.each<[string, WindowSourceState | null]>([
    ["利用者", { origin: "user" }],
    ["同期", { origin: "sync" }],
    ["プラグイン", { origin: "plugin" }],
    ["値から求めた窓", { origin: "computed" }],
    ["求め直した窓", { origin: "header", reason: "no-overlap" }],
    ["未設定", null],
  ])("%s の窓は変えない", (_name, source) => {
    const vp = viewport(source);
    expect(follow(vp, "a")).toBeNull();
    expect(vp.setProperties).not.toHaveBeenCalled();
  });

  it("機能グループに窓が無い画像・幅 0 の窓は何もしない", () => {
    const vp = viewport({ origin: "header" });
    expect(follow(vp, "plain")).toBeNull();
    expect(follow(vp, "zero")).toBeNull();
    expect(follow(vp, undefined)).toBeNull();
    expect(vp.setProperties).not.toHaveBeenCalled();
  });
});
