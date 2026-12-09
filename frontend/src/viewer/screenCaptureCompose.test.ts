import { describe, expect, it } from "vitest";
import { screenCapturePixelSpacing } from "./screenCaptureCompose";

const ok = { modality: "CT", hasGeometry: true, worldPerCssPxX: 0.5, worldPerCssPxY: 0.5, k: 1 };

describe("screenCapturePixelSpacing", () => {
  it("断層で縦横が一致するなら、保存画素あたりの実寸を [縦, 横] で返す。拡大率 k で割る", () => {
    expect(screenCapturePixelSpacing(ok)).toEqual([0.5, 0.5]);
    expect(screenCapturePixelSpacing({ ...ok, k: 2 })).toEqual([0.25, 0.25]);
    for (const m of ["MR", "pt", "NM"]) expect(screenCapturePixelSpacing({ ...ok, modality: m })).not.toBeNull();
  });

  it("縦横の差が 0.1% 以内なら書き、超えたら書かない", () => {
    expect(screenCapturePixelSpacing({ ...ok, worldPerCssPxY: 0.5002 })).not.toBeNull();
    expect(screenCapturePixelSpacing({ ...ok, worldPerCssPxY: 0.502 })).toBeNull();
  });

  it("投影像・反射法・種別なし・幾何なし・不正な値には書かない", () => {
    for (const modality of ["XA", "CR", "DX", "MG", "US", "", null, undefined]) expect(screenCapturePixelSpacing({ ...ok, modality }), String(modality)).toBeNull();
    expect(screenCapturePixelSpacing({ ...ok, hasGeometry: false })).toBeNull();
    for (const v of [0, -1, NaN, Infinity]) expect(screenCapturePixelSpacing({ ...ok, worldPerCssPxX: v, worldPerCssPxY: v })).toBeNull();
  });
});
