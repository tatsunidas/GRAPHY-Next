import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, unknown>();
vi.mock("@cornerstonejs/core", () => ({
  cache: { getImage: (id: string) => store.get(id) },
  utilities: { VoxelManager: { createImageVoxelManager: (o: { scalarData: ArrayLike<number> }) => ({ getScalarData: () => o.scalarData }) } },
}));

import { commonPixelType, unifyPixelTypes } from "./uniformPixelType";

const info = (type: string, min: number, max: number) => ({ type, min, max });

describe("commonPixelType", () => {
  it("そろっていれば何もしない", () => {
    expect(commonPixelType([info("Int16Array", -1000, 10), info("Int16Array", 0, 3000)])).toBeNull();
    expect(commonPixelType([info("Uint8Array", 0, 0)])).toBeNull();
    expect(commonPixelType([])).toBeNull();
  });
  it("混ざれば全部が入る型", () => {
    expect(commonPixelType([info("Uint8Array", 0, 0), info("Uint16Array", 0, 1000)])).toBe("Uint16Array");
    expect(commonPixelType([info("Uint8Array", 0, 0), info("Int16Array", -5, 900)])).toBe("Int16Array");
    expect(commonPixelType([info("Int8Array", -5, 5), info("Uint8Array", 0, 200)])).toBe("Int16Array");
    expect(commonPixelType([info("Int16Array", -5, 5), info("Uint16Array", 0, 40000)])).toBe("Float32Array");
    expect(commonPixelType([info("Uint8Array", 0, 0), info("Float32Array", 0, 2.5)])).toBe("Float32Array");
    expect(commonPixelType([info("Uint16Array", 0, 9), info("Uint32Array", 0, 70000)])).toBe("Float32Array");
  });
  it("使えない型だけでそろっていても入れ直す", () => {
    expect(commonPixelType([info("Int8Array", -3, 3)])).toBe("Int16Array");
  });
});

describe("unifyPixelTypes", () => {
  const image = (data: ArrayLike<number> & { constructor: { name: string } }, extra: object = {}) => {
    const values = Array.from(data);
    const frame = { pixelData: data };
    return {
      imageFrame: frame,
      getPixelData: () => frame.pixelData,
      minPixelValue: Math.min(...values),
      maxPixelValue: Math.max(...values),
      columns: values.length,
      rows: 1,
      ...extra,
    } as { getPixelData(): ArrayLike<number> & object; voxelManager?: { getScalarData(): unknown } };
  };
  beforeEach(() => store.clear());

  it("狭い画像だけを広げ、値は変えない", () => {
    const narrow = image(new Uint8Array([0, 255]));
    const wide = image(new Uint16Array([0, 1000]));
    store.set("a", narrow).set("b", wide);
    const keep = wide.getPixelData();
    expect(unifyPixelTypes(["a", "b", "missing"])).toBe("Uint16Array");
    expect(narrow.getPixelData()).toBeInstanceOf(Uint16Array);
    expect(Array.from(narrow.getPixelData() as Uint16Array)).toEqual([0, 255]);
    expect(narrow.voxelManager!.getScalarData()).toBe(narrow.getPixelData());
    expect(wide.getPixelData()).toBe(keep);
  });

  it("カラー画像は触らない", () => {
    const a = image(new Uint8Array([1, 2]), { color: true });
    store.set("a", a).set("b", image(new Uint16Array([0, 1000])));
    expect(unifyPixelTypes(["a", "b"])).toBeNull();
    expect(a.getPixelData()).toBeInstanceOf(Uint8Array);
  });
});
