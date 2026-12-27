import { describe, expect, it, vi } from "vitest";

import { dicomWindowsOf, getTileWindows, publishTileWindows, subscribeTileWindows } from "./dicomWindows";

describe("dicomWindowsOf", () => {
  it("単値・多値を組にする。使えない組と余りは除く", () => {
    expect(dicomWindowsOf({ windowCenter: 40, windowWidth: 400 })).toEqual([{ center: 40, width: 400 }]);
    expect(dicomWindowsOf({ windowCenter: [40, -600, 1], windowWidth: [400, 1500] })).toEqual([{ center: 40, width: 400 }, { center: -600, width: 1500 }]);
    expect(dicomWindowsOf({ windowCenter: [40, "x", 3], windowWidth: [0, 2, 5] })).toEqual([{ center: 3, width: 5 }]);
    expect(dicomWindowsOf(undefined)).toEqual([]);
    expect(dicomWindowsOf({ windowCenter: null, windowWidth: null })).toEqual([]);
  });
});

describe("タイルごとの控え", () => {
  it("変わったときだけ知らせる。外すと消える", () => {
    const l = vi.fn();
    const off = subscribeTileWindows(l);
    const v = { windows: [{ center: 1, width: 2 }], scale: 1 };
    publishTileWindows("a", v);
    publishTileWindows("a", { ...v });
    expect(l).toHaveBeenCalledTimes(1);
    expect(getTileWindows("a")).toBe(v);
    publishTileWindows("a", null);
    publishTileWindows("a", null);
    expect(l).toHaveBeenCalledTimes(2);
    expect(getTileWindows("a")).toBeNull();
    expect(getTileWindows(undefined)).toBeNull();
    off();
  });
});
