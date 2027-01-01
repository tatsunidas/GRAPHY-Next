/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { fusionSignature, localFusion, registerFusionShare, type SharedFusion } from "./fusionShare";

const base: SharedFusion = {
  fgStudyUid: "st", fgSeriesUid: "PET", label: "PET", c: 0, t: 0, lut: null, opacity: 0.5, blend: "normal",
  window: null, tone: null, adjust: { tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 }, registration: null, suv: null, spacing: null,
};

describe("fusionShare", () => {
  it("背景のシリーズが同じタイルの内容だけを返し、外すと返さない", () => {
    let current: SharedFusion | null = base;
    const off = registerFusionShare("tile", "CT", () => current);
    expect(localFusion(["CT"])?.fusion.fgSeriesUid).toBe("PET");
    expect(localFusion(["OTHER"])).toBeNull();
    current = null;
    expect(localFusion(["CT"])).toBeNull();
    current = base;
    off();
    expect(localFusion(["CT"])).toBeNull();
  });

  it("色・濃さ・窓・位置・SUV が変われば印が変わる", () => {
    const ramp = Array.from({ length: 256 }, (_, i) => i);
    const lut = { name: "hot", r: ramp, g: ramp, b: ramp };
    const variants: Partial<SharedFusion>[] = [
      {}, { opacity: 0.6 }, { window: { center: 1, width: 2 } }, { adjust: { ...base.adjust, tx: 1 } },
      { lut }, { lut: { ...lut, r: [...ramp].reverse() } }, { suv: { scale: 2, unit: "SUVbw", type: "bw" } }, { t: 1 },
    ];
    const signatures = variants.map((v) => fusionSignature({ ...base, ...v }));
    expect(new Set(signatures).size).toBe(variants.length);
    expect(fusionSignature({ ...base })).toBe(signatures[0]);
  });
});
