import { describe, expect, it } from "vitest";
import {
  decideVolumeEligibility,
  formatSpacingMm,
  parseSpacingMm,
  planeHasPosition,
  planeSpacing,
  type EligibilityInput,
} from "./volumeEligibility";
import { MANUAL_SPACING_PREFIX, parseStoredSpacing, savedSpacingFrom, serializeSpacing } from "./manualSpacingStorage";

const base: EligibilityInput = { isVideo: false, hasPositions: true, deviceCalibration: null, pixelSpacing: null, saved: null };
const s = (row: number, col: number) => ({ row, col });

describe("decideVolumeEligibility", () => {
  it("動画は、値がそろっていても聞かずに断る", () => {
    expect(decideVolumeEligibility({ ...base, isVideo: true, pixelSpacing: s(1, 1), saved: s(1, 1) }))
      .toEqual({ kind: "refuse", reason: "video" });
  });
  it("位置の情報が無ければ、値がそろっていても断る", () => {
    expect(decideVolumeEligibility({ ...base, hasPositions: false, deviceCalibration: s(1, 1), saved: s(1, 1) }))
      .toEqual({ kind: "refuse", reason: "noPosition" });
  });
  it("装置の校正、画像の間隔、保存した値、の順に使う", () => {
    const all = { ...base, deviceCalibration: s(0.1, 0.2), pixelSpacing: s(0.3, 0.4), saved: s(0.5, 0.6) };
    expect(decideVolumeEligibility(all)).toEqual({ kind: "proceed", source: "device", spacing: s(0.1, 0.2) });
    expect(decideVolumeEligibility({ ...all, deviceCalibration: null })).toEqual({ kind: "proceed", source: "dicom", spacing: s(0.3, 0.4) });
    expect(decideVolumeEligibility({ ...all, deviceCalibration: null, pixelSpacing: null }))
      .toEqual({ kind: "proceed", source: "manual", spacing: s(0.5, 0.6) });
  });
  it("何も無ければ聞く。壊れた値は無いのと同じ", () => {
    expect(decideVolumeEligibility(base)).toEqual({ kind: "ask" });
    for (const bad of [s(0, 1), s(1, -1), s(NaN, 1), s(1, Infinity)]) {
      expect(decideVolumeEligibility({ ...base, deviceCalibration: bad, pixelSpacing: bad, saved: bad })).toEqual({ kind: "ask" });
    }
  });
});

describe("planeSpacing / planeHasPosition", () => {
  it("間隔を読む。無い・0・縦横比だけは null（1 で埋めない）", () => {
    expect(planeSpacing({ pixelSpacing: ["0.5", "2"] })).toEqual(s(0.5, 2));
    expect(planeSpacing({ rowPixelSpacing: 0.5, columnPixelSpacing: 2 })).toEqual(s(0.5, 2));
    expect(planeSpacing({ rowPixelSpacing: null, columnPixelSpacing: null })).toBeNull();
    expect(planeSpacing(undefined)).toBeNull();
    expect(planeSpacing({ pixelSpacing: [0, 0] })).toBeNull();
    expect(planeSpacing({ pixelSpacing: [2, 1], aspect: true }, "aspect")).toBeNull();
  });
  it("位置と向きの両方が要る", () => {
    const iop = [1, 0, 0, 0, 1, 0];
    expect(planeHasPosition({ imagePositionPatient: [0, 0, 0], imageOrientationPatient: iop })).toBe(true);
    expect(planeHasPosition({ imageOrientationPatient: iop })).toBe(false);
    expect(planeHasPosition({ imagePositionPatient: [0, 0, 0] })).toBe(false);
    expect(planeHasPosition({ imagePositionPatient: [0, 0, NaN], imageOrientationPatient: iop })).toBe(false);
  });
});

describe("入力と保存", () => {
  it("正の有限の数だけを通す", () => {
    expect(parseSpacingMm("0.5")).toBe(0.5);
    expect(parseSpacingMm(" 2 ")).toBe(2);
    expect(parseSpacingMm("０．５")).toBe(0.5);
    for (const bad of ["", " ", "0", "0.0", "-1", "NaN", "Infinity", "1e999", "abc", "1,5", "0x10"]) {
      expect(parseSpacingMm(bad), bad).toBeNull();
    }
  });
  it("表示は 2 桁を基本に、細かい値は 4 桁まで", () => {
    expect(formatSpacingMm(0.5)).toBe("0.50");
    expect(formatSpacingMm(3)).toBe("3.00");
    expect(formatSpacingMm(0.125)).toBe("0.125");
    expect(formatSpacingMm(0.1234)).toBe("0.1234");
    expect(formatSpacingMm(0.000012)).toBe("0.0000120");
  });
  it("保存した値はシリーズごとに読み戻せる", () => {
    const map = { [`${MANUAL_SPACING_PREFIX}1.2`]: serializeSpacing(s(0.5, 2), "2027-01-01T00:00:00Z") };
    expect(savedSpacingFrom(map, "1.2")).toEqual(s(0.5, 2));
    expect(savedSpacingFrom(map, "1.3")).toBeNull();
    expect(savedSpacingFrom(map, "")).toBeNull();
  });
  it("壊れた保存値・別の版は使わず、壊れた値は保存しない", () => {
    for (const raw of ["", "x", "{}", '{"v":2,"row":1,"col":1}', '{"v":1,"row":0,"col":1}', '{"v":1,"row":"1","col":1}', '{"v":1,"row":1}', "null"]) {
      expect(parseStoredSpacing(raw), raw).toBeNull();
    }
    for (const bad of [s(0, 1), s(1, -2), s(NaN, 1), s(1, Infinity)]) expect(() => serializeSpacing(bad, "")).toThrow();
  });
});
