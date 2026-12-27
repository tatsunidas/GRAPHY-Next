import { describe, expect, it } from "vitest";
import {
  applyModalityLut,
  clearModalityLutStates,
  decideModalityLut,
  mapThroughLut,
  modalityLutOf,
  modalityLutUnit,
  withModalityLut,
  type ModalityLutFacts,
} from "./modalityLut";
import { parseLut } from "./lutTable";

const words = (...v: number[]) => new Uint8Array(v.flatMap((x) => [x & 0xff, x >> 8]));
const facts = (patch: Partial<ModalityLutFacts> = {}): ModalityLutFacts => ({
  sopClassUid: "1.2.840.10008.5.1.4.1.1.1",
  modality: "CR",
  samplesPerPixel: 1,
  hasRescale: false,
  signed: false,
  type: "OD",
  descriptor: [4, 10, 16],
  data: words(100, 200, 300, 400),
  ...patch,
});

describe("decideModalityLut", () => {
  it("表を当て、単位を Modality LUT Type から取る", () => {
    const s = decideModalityLut(facts());
    expect(s).toMatchObject({ applied: true, unit: "OD×1000", type: "OD" });
  });
  it("当てない理由", () => {
    const reason = (p: Partial<ModalityLutFacts>) => decideModalityLut(facts(p)).reason;
    expect(reason({ modality: "XA" })).toBe("xa");
    expect(reason({ modality: "XRF" })).toBe("xa");
    expect(reason({ modality: "RF" })).toBe("xa");
    expect(reason({ modality: undefined, sopClassUid: "1.2.840.10008.5.1.4.1.1.12.1" })).toBe("xa");
    expect(reason({ hasRescale: true })).toBe("rescale");
    expect(reason({ samplesPerPixel: 3 })).toBe("invalid");
    expect(reason({ descriptor: null })).toBe("invalid");
    expect(reason({ data: null })).toBe("noData");
    expect(reason({ data: words(1) })).toBe("noData");
    expect(decideModalityLut(facts({ samplesPerPixel: undefined, modality: undefined, sopClassUid: undefined, type: undefined }))).toMatchObject({ applied: true, unit: "" });
  });
  it("単位の表示", () => {
    expect([undefined, "", "US", "us", "OD", "od", "MGML", " HU "].map(modalityLutUnit)).toEqual(["", "", "", "", "OD×1000", "OD×1000", "MGML", "HU"]);
  });
});

describe("mapThroughLut", () => {
  const table = (data: Uint8Array) => {
    const r = parseLut([4, 10, 16], data, false);
    if (!r.ok) throw new Error();
    return r.lut;
  };
  it("最小・最大と、値の入る型", () => {
    const wide = mapThroughLut([10, 11, 13], table(words(100, 200, 300, 400)));
    expect(wide.data).toBeInstanceOf(Uint16Array);
    expect([Array.from(wide.data), wide.min, wide.max]).toEqual([[100, 200, 400], 100, 400]);
    expect(mapThroughLut([10, 11], table(words(1, 2, 3, 4))).data).toBeInstanceOf(Uint8Array);
    expect(mapThroughLut([], table(words(1, 2, 3, 4)))).toMatchObject({ min: 0, max: 0 });
  });
});

/** dicom-parser のデータセットの、使う口だけの写し。 */
function dataSet(opts: { rescale?: boolean; window?: boolean; lutData?: boolean; bigEndian?: boolean; sequence?: boolean } = {}) {
  const { rescale = false, window = false, lutData = true, bigEndian = false, sequence = true } = opts;
  const bytes = words(100, 200, 300, 400);
  if (bigEndian) for (let i = 0; i < bytes.length; i += 2) [bytes[i], bytes[i + 1]] = [bytes[i + 1], bytes[i]];
  const item = {
    byteArray: bytes,
    elements: { x00283002: {}, ...(lutData ? { x00283006: { dataOffset: 0, length: bytes.length } } : {}) },
    uint16: (_tag: string, i: number) => [4, 10, 16][i],
    string: () => "OD",
  };
  const strings: Record<string, string> = {
    x00080016: "1.2.840.10008.5.1.4.1.1.1",
    x00080060: "CR",
    x00020010: bigEndian ? "1.2.840.10008.1.2.2" : "1.2.840.10008.1.2.1",
  };
  const numbers: Record<string, number> = { x00280002: 1, x00280103: 0 };
  return {
    elements: {
      ...(sequence ? { x00283000: { items: [{ dataSet: item }] } } : {}),
      ...(rescale ? { x00281052: { length: 2 }, x00281053: { length: 2 } } : {}),
      ...(window ? { x00281050: { length: 2 }, x00281051: { length: 2 } } : {}),
    },
    string: (t: string) => strings[t],
    uint16: (t: string) => numbers[t],
  };
}

function image(data: ReturnType<typeof dataSet>, px: ArrayLike<number> = new Uint8Array([10, 11, 13])) {
  return {
    data,
    color: false,
    columns: 3,
    rows: 1,
    getPixelData: () => px,
    imageFrame: { pixelData: px } as Record<string, unknown>,
    minPixelValue: 10,
    maxPixelValue: 13,
    windowCenter: 12,
    windowWidth: 4,
    sizeInBytes: 3,
    preScale: undefined as unknown,
    modalityLUT: {} as unknown,
    voxelManager: undefined as unknown,
  };
}

describe("applyModalityLut", () => {
  it("画素・最小最大・窓・preScale を出力値にする", () => {
    clearModalityLutStates();
    const img = image(dataSet());
    applyModalityLut("a", img);
    expect(Array.from(img.getPixelData() as Uint16Array)).toEqual([100, 200, 400]);
    expect([img.minPixelValue, img.maxPixelValue, img.sizeInBytes]).toEqual([100, 400, 6]);
    expect(img.preScale).toMatchObject({ scaled: true, scalingParameters: { rescaleSlope: 1, rescaleIntercept: 0 } });
    expect(img.windowWidth).toBeCloseTo(301, 0);
    expect(img.modalityLUT).toBeUndefined();
    expect(img.voxelManager).toBeDefined();
    expect(modalityLutOf("a")?.applied).toBe(true);
  });
  it("DICOM の窓はそのまま。big endian の表も読む", () => {
    const img = image(dataSet({ window: true, bigEndian: true }));
    applyModalityLut("b", img);
    expect([img.windowCenter, img.windowWidth]).toEqual([12, 4]);
    expect(Array.from(img.getPixelData() as Uint16Array)).toEqual([100, 200, 400]);
  });
  it("当てないときは画素を変えず、理由を覚える", () => {
    const cases = [
      ["rescale", image(dataSet({ rescale: true })), "rescale"],
      ["nodata", image(dataSet({ lutData: false })), "noData"],
      ["float", image(dataSet(), new Float32Array([10, 11, 13])), "invalid"],
    ] as const;
    for (const [id, img, reason] of cases) {
      const before = img.getPixelData();
      applyModalityLut(id, img);
      expect(img.getPixelData()).toBe(before);
      expect(img.preScale).toBeUndefined();
      expect(modalityLutOf(id)).toMatchObject({ applied: false, reason });
    }
    const none = image(dataSet({ sequence: false }));
    applyModalityLut("none", none);
    expect(modalityLutOf("none")).toBeNull();
    expect(none.modalityLUT).toBeDefined();
  });
});

describe("withModalityLut", () => {
  it("読み込みの器はそのまま返し、画像に表を当てる（二重には当てない）", async () => {
    const decache = () => {};
    const inner = { promise: Promise.resolve(image(dataSet())) as Promise<unknown>, decache };
    const load = withModalityLut((_id: string) => inner);
    const result = load("c") as typeof inner;
    expect(result).toBe(inner);
    expect(result.decache).toBe(decache);
    const img = (await result.promise) as ReturnType<typeof image>;
    expect(Array.from(img.getPixelData() as Uint16Array)).toEqual([100, 200, 400]);
  });
});
