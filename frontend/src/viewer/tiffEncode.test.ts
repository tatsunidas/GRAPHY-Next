import { describe, expect, it } from "vitest";
import { encode8bitTiff } from "./tiffEncode";
import { readTiff } from "./tiffTestReader";

describe("encode8bitTiff", () => {
  it("8bit グレーを書いて読み戻すと画素が一致する（画素間隔なしは解像度・説明を書かない）", () => {
    const data = Uint8Array.from({ length: 6 * 4 }, (_, i) => (i * 11) % 256);
    const t = readTiff(encode8bitTiff({ data, width: 6, height: 4, channels: 1 }));
    expect([t.width, t.height, t.spp, t.bps, t.photometric, t.compression]).toEqual([6, 4, 1, [8], 1, 1]);
    expect(Array.from(t.data)).toEqual(Array.from(data));
    expect(t.ascii).toBeNull();
    expect(t.xres).toBeNull();
    expect(t.tags.has(296)).toBe(false);
  });

  it("RGB を書いて読み戻すと画素が一致する", () => {
    const data = Uint8Array.from({ length: 3 * 5 * 2 }, (_, i) => (i * 7 + 3) % 256);
    const t = readTiff(encode8bitTiff({ data, width: 5, height: 2, channels: 3 }));
    expect([t.spp, t.bps, t.photometric]).toEqual([3, [8, 8, 8], 2]);
    expect(Array.from(t.data)).toEqual(Array.from(data));
  });

  it("画素間隔があれば、画素/mm の解像度（横=列・縦=行）と ImageJ の unit=mm を書く", () => {
    const t = readTiff(encode8bitTiff({ data: new Uint8Array(6), width: 3, height: 2, channels: 1, pixelSpacing: [0.8, 0.5] }));
    expect(t.ascii).toContain("unit=mm");
    expect(t.xres).toBeCloseTo(1 / 0.5, 5);
    expect(t.yres).toBeCloseTo(1 / 0.8, 5);
    expect(Array.from(t.data)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("不正な画素間隔（0・NaN）は書かない", () => {
    for (const sp of [[0, 1], [1, NaN], [-1, 1]] as [number, number][]) {
      const t = readTiff(encode8bitTiff({ data: new Uint8Array(4), width: 2, height: 2, channels: 1, pixelSpacing: sp }));
      expect(t.xres).toBeNull();
    }
  });

  it("大きさとデータ長が合わなければ例外", () => {
    expect(() => encode8bitTiff({ data: new Uint8Array(5), width: 2, height: 2, channels: 1 })).toThrow();
    expect(() => encode8bitTiff({ data: new Uint8Array(0), width: 0, height: 2, channels: 1 })).toThrow();
  });
});
