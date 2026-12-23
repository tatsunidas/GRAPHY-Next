import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SELECTION, JPEG_QUALITY_DEFAULT, bakePixels, buildExportBytes, exportExtension, exportFileName, exportMime, isSyntheticImageId, isUsableWindow, nativePixelSpacing, resolveSelection, scaleNearest, windowInPixelUnit,
  type ExportCaps, type PixelSource, type RasterCodec,
} from "./imageExport";
import { readTiff } from "./tiffTestReader";

const caps: ExportCaps = { available: { roi: true, text: true, orient: true, colorbar: true }, pixelsBlocked: null, valuesBlocked: null, cropAvailable: true };
const gray = (values: number[], over: Partial<Extract<PixelSource, { kind: "gray" }>> = {}): PixelSource => ({
  kind: "gray", values: Float32Array.from(values), width: values.length, height: 1, unit: "HU", window: { center: 40, width: 400 }, invert: false, lut: null, pixelSpacing: null, ...over,
});

describe("exportFileName", () => {
  it("検査種別・シリーズ番号・インスタンス番号 4 桁。欠けた項目は省く", () => {
    expect(exportFileName({ modality: "CT", seriesNumber: 3, instanceNumber: 7, format: "png" })).toBe("GRAPHY_CT_S3_I0007.png");
    expect(exportFileName({ modality: "MR", seriesNumber: null, instanceNumber: 12, format: "jpeg" })).toBe("GRAPHY_MR_I0012.jpg");
    expect(exportFileName({ format: "tiff" })).toBe("GRAPHY.tif");
  });
  it("【負例】患者名・ID・日付を渡されても、ファイル名に入らない", () => {
    const n = exportFileName({ modality: "CT", seriesNumber: 1, instanceNumber: 1, format: "png", patientName: "Yamada^Taro", patientId: "P0012345", studyDate: "19700101" } as never);
    expect(n).toBe("GRAPHY_CT_S1_I0001.png");
  });
});

describe("焼き込み", () => {
  it("clip(round((v−(WC−WW/2))×255/WW),0,255) の既知の値", () => {
    // WC=40, WW=400 → 下限 −160。v=−160→0、v=0→102、v=100→165.75→166、v=240→255、範囲外は丸める。
    const r = bakePixels(gray([-1000, -160, 0, 100, 240, 3000]));
    expect(Array.from(r.data)).toEqual([0, 0, 102, 166, 255, 255]);
    expect(r.channels).toBe(1);
  });
  it("反転は 255 から引く", () => {
    expect(Array.from(bakePixels(gray([-160, 240], { invert: true })).data)).toEqual([255, 0]);
  });
  it("LUT は焼き込んだ 8bit の値で引く（RGB になる）", () => {
    const r = Array.from({ length: 256 }, (_, i) => i);
    const lut = { r, g: r.map((i) => 255 - i), b: r.map(() => 7) };
    const out = bakePixels(gray([-160, 240], { lut }));
    expect(out.channels).toBe(3);
    expect(Array.from(out.data)).toEqual([0, 255, 7, 255, 0, 7]);
  });
  it("W/L が無ければ自動（2〜98 パーセンタイル）で焼く", () => {
    const out = bakePixels(gray(Array.from({ length: 100 }, (_, i) => i), { window: null }));
    expect(out.data[0]).toBe(0);
    expect(out.data[99]).toBe(255);
  });
  it("カラーはそのまま", () => {
    const rgb = Uint8Array.from([1, 2, 3]);
    expect(bakePixels({ kind: "rgb", rgb, width: 1, height: 1, pixelSpacing: null }).data).toBe(rgb);
  });
});

describe("倍率", () => {
  it("最近傍の整数倍。値は増えず、n 倍の大きさ", () => {
    const r = scaleNearest({ data: Uint8Array.from([1, 2, 3, 4]), width: 2, height: 2, channels: 1 }, 2);
    expect([r.width, r.height]).toEqual([4, 4]);
    expect(Array.from(r.data)).toEqual([1, 1, 2, 2, 1, 1, 2, 2, 3, 3, 4, 4, 3, 3, 4, 4]);
    expect(new Set(r.data)).toEqual(new Set([1, 2, 3, 4]));
  });
  it("RGB も倍にする", () => {
    const r = scaleNearest({ data: Uint8Array.from([1, 2, 3, 4, 5, 6]), width: 2, height: 1, channels: 3 }, 2);
    expect(Array.from(r.data)).toEqual([1, 2, 3, 1, 2, 3, 4, 5, 6, 4, 5, 6, 1, 2, 3, 1, 2, 3, 4, 5, 6, 4, 5, 6]);
  });
});

describe("nativePixelSpacing", () => {
  it("断層で縦横が同じときだけ", () => {
    expect(nativePixelSpacing("CT", 0.7, 0.7)).toEqual([0.7, 0.7]);
    expect(nativePixelSpacing("XA", 0.7, 0.7)).toBeNull();
    expect(nativePixelSpacing("CT", 0.7, 0.9)).toBeNull();
    expect(nativePixelSpacing("CT", undefined, 0.7)).toBeNull();
    expect(nativePixelSpacing("CT", 0, 0)).toBeNull();
  });
});

describe("resolveSelection（無効にする規則）", () => {
  it("既定: 画面のまま・PNG・JPEG 品質 90・四隅の文字オフ", () => {
    expect(DEFAULT_SELECTION.content).toBe("screen");
    expect(DEFAULT_SELECTION.format).toBe("png");
    expect(DEFAULT_SELECTION.quality).toBe(90);
    expect(JPEG_QUALITY_DEFAULT).toBe(90);
    expect(DEFAULT_SELECTION.include.text).toBe(false);
    const r = resolveSelection(DEFAULT_SELECTION, caps);
    expect(r.selection.include.text).toBe(false);
    expect(r.disabled.quality).toBe(true); // PNG では品質は効かない
    expect(r.disabled.scale).toBe(true);
  });
  it("数値のまま: float32 TIFF だけ・倍率 1・要素と切り出しは無し", () => {
    const r = resolveSelection({ ...DEFAULT_SELECTION, content: "values", format: "jpeg", scale: 3, crop: true }, caps);
    expect(r.selection).toMatchObject({ content: "values", format: "tiff", scale: 1, crop: false, include: { roi: false, text: false, orient: false, colorbar: false } });
    expect(r.disabled.format).toEqual({ png: true, jpeg: true, tiff: false, dicom: false });
    expect(r.disabled.scale).toBe(true);
  });
  it("原寸: 倍率は選べる（上限 4）。要素と切り出しは無し", () => {
    const r = resolveSelection({ ...DEFAULT_SELECTION, content: "pixels", scale: 9, crop: true }, caps);
    expect(r.selection.scale).toBe(4);
    expect(r.selection.crop).toBe(false);
    expect(r.disabled.scale).toBe(false);
    expect(r.disabled.include.roi).toBe(true);
  });
  it("重ね合わせ中・カラーなど、選べない内容は画面のままに戻す", () => {
    const blocked = resolveSelection({ ...DEFAULT_SELECTION, content: "pixels" }, { ...caps, pixelsBlocked: "overlay" });
    expect(blocked.selection.content).toBe("screen");
    expect(blocked.disabled.content.pixels).toBe("overlay");
    const color = resolveSelection({ ...DEFAULT_SELECTION, content: "values" }, { ...caps, valuesBlocked: "color" });
    expect(color.selection.content).toBe("screen");
    expect(color.disabled.content).toEqual({ screen: null, pixels: null, values: "color" });
  });
  it("画面に無い要素・選択中の ROI が無いときは選べず、入らない", () => {
    const r = resolveSelection({ ...DEFAULT_SELECTION, crop: true, include: { roi: true, text: true, orient: true, colorbar: true } },
      { ...caps, available: { roi: false, text: false, orient: true, colorbar: false }, cropAvailable: false });
    expect(r.selection.include).toEqual({ roi: false, text: false, orient: true, colorbar: false });
    expect(r.selection.crop).toBe(false);
    expect(r.disabled.crop).toBe(true);
  });
  it("JPEG のときだけ品質が効く。範囲外は丸める", () => {
    const r = resolveSelection({ ...DEFAULT_SELECTION, format: "jpeg", quality: 500 }, caps);
    expect(r.disabled.quality).toBe(false);
    expect(r.selection.quality).toBe(100);
    expect(resolveSelection({ ...DEFAULT_SELECTION, quality: NaN }, caps).selection.quality).toBe(90);
  });
});

describe("DICOM（形式・表示状態・無効にする規則）", () => {
  const dicom = { ...DEFAULT_SELECTION, format: "dicom" as const };
  it("拡張子 dcm・MIME application/dicom・ファイル名は患者情報なし", () => {
    expect(exportExtension("dicom")).toBe("dcm");
    expect(exportMime("dicom")).toBe("application/dicom");
    expect(exportFileName({ modality: "CT", seriesNumber: 3, instanceNumber: 7, format: "dicom" })).toBe("GRAPHY_CT_S3_I0007.dcm");
  });
  it("既定の表示状態は tags。DICOM を選ぶと内容・要素・倍率・品質・切り出しは使わない", () => {
    expect(DEFAULT_SELECTION.dicomDisplay).toBe("tags");
    const r = resolveSelection({ ...dicom, content: "pixels", scale: 3, crop: true, include: { roi: true, text: true, orient: true, colorbar: true } }, caps);
    expect(r.dicom).toBe(true);
    expect(r.selection).toMatchObject({ format: "dicom", dicomDisplay: "tags", scale: 1, crop: false, include: { roi: false, text: false, orient: false, colorbar: false } });
    expect(r.disabled.quality && r.disabled.scale && r.disabled.crop).toBe(true);
    expect(r.disabled.dicomDisplay).toEqual({ tags: false, keep: false });
  });
  it("SUV 校正済み PET・カラー・窓なしは tags だけ無効で keep に落ちる（keep は選べる）", () => {
    for (const b of ["suv", "color", "window"] as const) {
      const r = resolveSelection(dicom, { ...caps, dicomTagsBlocked: b });
      expect(r.selection.dicomDisplay).toBe("keep");
      expect(r.disabled.dicomDisplay).toEqual({ tags: true, keep: false });
      expect(r.dicomTagsBlock).toBe(b);
      expect(r.disabled.format.dicom).toBe(false);
    }
    expect(resolveSelection({ ...dicom, dicomDisplay: "keep" }, caps).selection.dicomDisplay).toBe("keep");
  });
  it("合成・web などでは DICOM 自体を選べず、PNG に戻る", () => {
    for (const b of ["synthetic", "video", "virtual", "web", "unreadable"] as const) {
      const r = resolveSelection(dicom, { ...caps, dicomBlocked: b });
      expect(r.dicom).toBe(false);
      expect(r.selection.format).toBe("png");
      expect(r.disabled.format.dicom).toBe(true);
      expect(r.dicomBlock).toBe(b);
    }
  });
  it("数値のままを選んでいても、DICOM を選べば DICOM が優先される", () => {
    expect(resolveSelection({ ...dicom, content: "values" }, caps).selection.format).toBe("dicom");
  });
  it("合成 imageId の判定と、窓が使える条件（幅>0・有限）", () => {
    expect(isSyntheticImageId("graphy-thickslab:abc")).toBe(true);
    expect(isSyntheticImageId("graphy-dsa:1")).toBe(true);
    expect(isSyntheticImageId("graphy-plugin-volume:x")).toBe(true);
    expect(isSyntheticImageId("wadouri:http://127.0.0.1/api/instances/1/file")).toBe(false);
    expect(isUsableWindow({ windowCenter: 40, windowWidth: 400 })).toBe(true);
    for (const w of [{ windowCenter: 40, windowWidth: 0 }, { windowCenter: 40, windowWidth: -1 }, { windowCenter: NaN, windowWidth: 5 }, { windowCenter: 1, windowWidth: Infinity }, null]) expect(isUsableWindow(w)).toBe(false);
  });
  it("【負例】buildExportBytes は DICOM を作らない（backend の仕事）", async () => {
    await expect(buildExportBytes({ selection: dicom, screenUrl: "data:image/png;base64,AA==", screenPixelSpacing: null, source: null })).rejects.toThrow(/backend/);
  });
});

describe("buildExportBytes", () => {
  const codec: RasterCodec = {
    encodeRaster: vi.fn(async (r, mime, q) => Uint8Array.from([r.width, r.height, r.channels, mime === "image/png" ? 1 : 2, Math.round(q * 100)])),
    dataUrlToJpeg: vi.fn(async (_u, q) => Uint8Array.from([9, Math.round(q * 100)])),
    dataUrlToRgb: vi.fn(async () => ({ data: Uint8Array.from([1, 2, 3, 4, 5, 6]), width: 2, height: 1, channels: 3 as const })),
  };
  const sel = (o: object) => ({ ...DEFAULT_SELECTION, ...o });

  it("画面のまま・PNG は、プレビューの dataURL のバイトそのもの", async () => {
    const url = `data:image/png;base64,${btoa("\x89PNGabc")}`;
    const { bytes, mime } = await buildExportBytes({ selection: sel({}), screenUrl: url, screenPixelSpacing: null, source: null }, codec);
    expect(String.fromCharCode(...bytes)).toBe("\x89PNGabc");
    expect(mime).toBe("image/png");
  });
  it("画面のまま・JPEG は品質を渡す／TIFF は RGB の 8bit（画素間隔つき）", async () => {
    const j = await buildExportBytes({ selection: sel({ format: "jpeg", quality: 70 }), screenUrl: "data:,", screenPixelSpacing: null, source: null }, codec);
    expect(Array.from(j.bytes)).toEqual([9, 70]);
    const t = await buildExportBytes({ selection: sel({ format: "tiff" }), screenUrl: "data:,", screenPixelSpacing: [0.5, 0.5], source: null }, codec);
    const r = readTiff(t.bytes);
    expect([r.width, r.height, r.spp]).toEqual([2, 1, 3]);
    expect(Array.from(r.data)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(r.xres).toBeCloseTo(2, 5);
  });
  it("原寸・TIFF は焼き込んだ値を n 倍で書き、画素間隔は n で割る", async () => {
    const src = gray([-160, 240], { pixelSpacing: [1, 1] });
    const { bytes } = await buildExportBytes({ selection: sel({ content: "pixels", format: "tiff", scale: 2 }), screenUrl: null, screenPixelSpacing: null, source: src }, codec);
    const r = readTiff(bytes);
    expect([r.width, r.height]).toEqual([4, 2]);
    expect(Array.from(r.data)).toEqual([0, 0, 255, 255, 0, 0, 255, 255]);
    expect(r.xres).toBeCloseTo(2, 5);
  });
  it("原寸・PNG/JPEG は n 倍の画素を符号器へ渡す", async () => {
    const src = gray([0, 100]);
    await buildExportBytes({ selection: sel({ content: "pixels", format: "jpeg", scale: 3, quality: 55 }), screenUrl: null, screenPixelSpacing: null, source: src }, codec);
    expect(codec.encodeRaster).toHaveBeenLastCalledWith(expect.objectContaining({ width: 6, height: 3 }), "image/jpeg", 0.55);
  });
  it("数値のまま: 校正値がビットで一致する float32 TIFF（表示条件は無関係）", async () => {
    const vals = [-1000, -1024, 0.5, 3071.25];
    const { bytes } = await buildExportBytes({ selection: sel({ content: "values", format: "tiff" }), screenUrl: null, screenPixelSpacing: null, source: gray(vals, { window: { center: 0, width: 1 }, invert: true }) }, codec);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const off = bytes.length - 4 * vals.length;
    expect(vals.map((_, i) => dv.getFloat32(off + i * 4, true))).toEqual(vals.map((v) => Math.fround(v)));
  });
  it("数値のままにカラーは使えない", async () => {
    const rgb: PixelSource = { kind: "rgb", rgb: new Uint8Array(3), width: 1, height: 1, pixelSpacing: null };
    await expect(buildExportBytes({ selection: sel({ content: "values", format: "tiff" }), screenUrl: null, screenPixelSpacing: null, source: rgb }, codec)).rejects.toThrow();
  });
});

describe("windowInPixelUnit（SUV 校正の窓）", () => {
  it("係数があれば center と width の両方に掛ける", () => {
    expect(windowInPixelUnit({ center: 2000, width: 4000 }, 0.001)).toEqual({ center: 2, width: 4 });
  });
  it("校正が無ければそのまま", () => {
    expect(windowInPixelUnit({ center: 40, width: 400 }, undefined)).toEqual({ center: 40, width: 400 });
  });
});
