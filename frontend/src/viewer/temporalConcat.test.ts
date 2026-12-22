/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import type { SeriesLayoutDto } from "../api";
import type { SeriesLayout } from "./seriesLayout";
import {
  cAxisValueFromTags, checkTemporal, concatTemporal, dicomDateTimeSec, orderPhases, phaseLaunchContext, type CAxisValue, type TemporalPart,
} from "./temporalConcat";
import { concatSourceAt, concatTileId, type ConcatPart } from "./virtualLayout";

const NZ = 4;

function dto(over: Partial<SeriesLayoutDto> = {}): SeriesLayoutDto {
  return {
    nZ: NZ, nC: 1, nT: 1, cDimension: null, tDimension: null, cells: [],
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    pixelSpacingRow: 1, pixelSpacingCol: 1, imageWidth: 64, imageHeight: 64,
    zSpatial: Array.from({ length: NZ }, (_, z) => ({ z, imagePositionPatient: [0, 0, z * 2] })) as never,
    frameOfReferenceUID: "FOR1",
    ...over,
  };
}

function layout(name: string, nC = 1, over: Partial<SeriesLayout> = {}): SeriesLayout {
  return {
    nZ: NZ, nC, nT: 1,
    cDimension: nC > 1 ? "Bvalue" : null,
    zStack: (c) => Array.from({ length: NZ }, (_, z) => `${name}:c${c}z${z}`),
    ippAt: (z) => [0, 0, z * 2],
    normal: [0, 0, 1],
    ...over,
  };
}

function item(name: string, o: { nC?: number; part?: Partial<ConcatPart>; dto?: Partial<SeriesLayoutDto>; lay?: Partial<SeriesLayout>; c?: Array<CAxisValue | null> } = {}): TemporalPart {
  const nC = o.nC ?? 1;
  return {
    part: {
      study: "st", series: name, layout: layout(name, nC, o.lay),
      iop: [1, 0, 0, 0, 1, 0], pixelSpacing: [1, 1], rows: 64, columns: 64,
      patientId: "P1", frameOfReferenceUid: "FOR1", modality: "MR", ...o.part,
    },
    dto: dto({ nC, ...o.dto }),
    cValues: o.c ?? (nC > 1 ? Array.from({ length: nC }, (_, c) => ({ echoNumber: null, echoTime: null, bValue: c * 500 })) : undefined),
  };
}

const ok = (xs: TemporalPart[]) => checkTemporal(xs);

describe("checkTemporal", () => {
  it("accepts same-grid single-phase series (no C)", () => {
    expect(ok([item("A"), item("B"), item("C")])).toEqual({ ok: true, violations: [], needsRegistration: false });
  });
  it("accepts series with the same b-values", () => {
    expect(ok([item("A", { nC: 3 }), item("B", { nC: 3 })]).ok).toBe(true);
  });
  const neg: Array<[string, TemporalPart[], string]> = [
    ["tooFew", [item("A")], "tooFew"],
    ["patient", [item("A"), item("B", { part: { patientId: "P2" } })], "patient"],
    ["frameOfReference", [item("A"), item("B", { part: { frameOfReferenceUid: "FOR2" } })], "frameOfReference"],
    ["orientation", [item("A"), item("B", { part: { iop: [0, 1, 0, 1, 0, 0] } })], "orientation"],
    ["modality", [item("A"), item("B", { part: { modality: "CT" } })], "modality"],
    ["multiTime", [item("A"), item("B", { part: { layout: layout("B", 1, { nT: 2 }) } })], "multiTime"],
    ["noIpp", [item("A"), item("B", { lay: { ippAt: undefined, normal: null } })], "noIpp"],
    ["gridMismatch size", [item("A"), item("B", { dto: { imageWidth: 32 } })], "gridMismatch"],
    ["gridMismatch spacing", [item("A"), item("B", { dto: { pixelSpacingRow: 2 } })], "gridMismatch"],
    ["zMismatch count", [item("A"), item("B", { dto: { zSpatial: dto().zSpatial!.slice(0, 3) } })], "zMismatch"],
    ["zMismatch position", [item("A"), item("B", { dto: { zSpatial: dto().zSpatial!.map((s) => ({ ...s, imagePositionPatient: [0, 0, s.imagePositionPatient[2] + 0.5] })) as never } })], "zMismatch"],
    ["cCount", [item("A", { nC: 2 }), item("B", { nC: 3 })], "cCount"],
    ["cKind", [item("A", { nC: 2 }), item("B", { nC: 2, lay: { cDimension: "Echo" } })], "cKind"],
    ["cValue", [item("A", { nC: 2 }), item("B", { nC: 2, c: [{ echoNumber: null, echoTime: null, bValue: 0 }, { echoNumber: null, echoTime: null, bValue: 800 }] })], "cValue"],
    ["cUnknown missing value", [item("A", { nC: 2 }), item("B", { nC: 2, c: [{ echoNumber: null, echoTime: null, bValue: 0 }, null] })], "cUnknown"],
    ["cUnknown unreadable b", [item("A", { nC: 2 }), item("B", { nC: 2, c: [{ echoNumber: null, echoTime: null, bValue: 0 }, { echoNumber: null, echoTime: null, bValue: null }] })], "cUnknown"],
    ["cUnknown other kind", [item("A", { nC: 2, lay: { cDimension: "Foo" } }), item("B", { nC: 2, lay: { cDimension: "Foo" } })], "cUnknown"],
  ];
  for (const [name, xs, v] of neg) {
    it(`refuses: ${name}`, () => {
      const r = ok(xs);
      expect(r.ok).toBe(false);
      expect(r.violations).toContain(v);
    });
  }
  it("echo: different EchoTime for the same EchoNumber is refused; both missing is fine", () => {
    const echo = (te: number | null): Array<CAxisValue | null> => [{ echoNumber: 1, echoTime: te, bValue: null }, { echoNumber: 2, echoTime: te === null ? null : te * 2, bValue: null }];
    const mk = (n: string, te: number | null) => item(n, { nC: 2, lay: { cDimension: "Echo" }, c: echo(te) });
    expect(ok([mk("A", 10), mk("B", 10)]).ok).toBe(true);
    expect(ok([mk("A", null), mk("B", null)]).ok).toBe(true);
    expect(ok([mk("A", 10), mk("B", 12)]).violations).toContain("cValue");
    expect(ok([mk("A", 10), mk("B", null)]).violations).toContain("cValue");
  });
  it("b-value tolerance is 0.1%", () => {
    const b = (v: number) => item("X" + v, { nC: 2, c: [{ echoNumber: null, echoTime: null, bValue: 0 }, { echoNumber: null, echoTime: null, bValue: v }] });
    expect(ok([b(1000), b(1000.5)]).ok).toBe(true);
    expect(ok([b(1000), b(1010)]).violations).toContain("cValue");
  });
});

describe("concatTemporal", () => {
  it("maps (c, t, z) to the t-th series' own image", () => {
    const parts = [item("A", { nC: 2 }), item("B", { nC: 2 }), item("C", { nC: 2 })].map((x) => x.part);
    const { layout: l, cells } = concatTemporal(parts, ["a", "b", "c"]);
    expect([l.nZ, l.nC, l.nT]).toEqual([NZ, 2, 3]);
    expect(l.zStack(1, 2)[3]).toBe("C:c1z3");
    expect(l.zStack(0, 0)[0]).toBe("A:c0z0");
    expect(l.tLabels).toEqual(["a", "b", "c"]);
    expect(l.tDimension).toBe("Series");
    expect(l.cDimension).toBe("Bvalue");
    expect(cells.map((c) => c.series)).toEqual(["A", "B", "C"]);
  });
  it("concatSourceAt picks the source by axis", () => {
    const cells = [{ partIndex: 0, study: "s", series: "A", z: 0 }, { partIndex: 1, study: "s", series: "B", z: 0 }];
    expect(concatSourceAt({ cells, axis: "t" }, 0, 1)).toEqual({ studyUid: "s", seriesUid: "B" });
    expect(concatSourceAt({ cells }, 1, 0)).toEqual({ studyUid: "s", seriesUid: "B" });
    expect(concatSourceAt({ cells, axis: "t" }, 0, 5)).toBeUndefined();
  });
  it("tile id differs by axis", () => {
    const p = [{ study: "s", series: "A" }, { study: "s", series: "B" }];
    expect(concatTileId(p, "t")).not.toBe(concatTileId(p));
    expect(concatTileId(p, "t").startsWith("concatT|")).toBe(true);
  });
});

describe("orderPhases", () => {
  const k = (d: string | null, t: string | null, n: number) => ({ acquisitionDate: d, acquisitionTime: t, seriesNumber: n });
  it("uses acquisition date/time when all differ", () => {
    const r = orderPhases([k("20260101", "101000", 1), k("20260101", "100000", 2), k("20260101", "102500.5", 3)]);
    expect(r).toEqual({ order: [1, 0, 2], source: "acquisition" });
  });
  it("crosses midnight correctly with dates", () => {
    expect(orderPhases([k("20260102", "000100", 1), k("20260101", "235900", 2)]).order).toEqual([1, 0]);
  });
  it("does not use time without date (no guessing across midnight)", () => {
    const r = orderPhases([k(null, "101000", 2), k(null, "100000", 1)]);
    expect(r.source).toBe("seriesNumber");
    expect(r.order).toEqual([1, 0]);
  });
  it("falls back when one series lacks the time, or two are equal", () => {
    expect(orderPhases([k("20260101", "100000", 2), k("20260101", null, 1)]).source).toBe("seriesNumber");
    expect(orderPhases([k("20260101", "100000", 2), k("20260101", "100000", 1)]).source).toBe("seriesNumber");
  });
  it("uses the series date/time before the series number", () => {
    const r = orderPhases([
      { seriesDate: "20260101", seriesTime: "120000", seriesNumber: 1 },
      { seriesDate: "20260101", seriesTime: "110000", seriesNumber: 2 },
    ]);
    expect(r).toEqual({ order: [1, 0], source: "series" });
  });
  it("picked order when nothing is usable", () => {
    expect(orderPhases([{ seriesNumber: 3 }, { seriesNumber: 3 }])).toEqual({ order: [0, 1], source: "picked" });
    expect(orderPhases([{}, {}, {}]).order).toEqual([0, 1, 2]);
  });
  it("does not mix dated and undated acquisition times", () => {
    expect(orderPhases([k("20260101", "100000", 2), k(null, "090000", 1)]).source).toBe("seriesNumber");
  });
});

describe("tag helpers", () => {
  it("dicomDateTimeSec parses and refuses", () => {
    expect(dicomDateTimeSec("20260101", "000001")! - dicomDateTimeSec("20260101", "000000")!).toBe(1);
    expect(dicomDateTimeSec("20260101", "1000")).not.toBeNull();
    expect(dicomDateTimeSec("", "100000")).toBeNull();
    expect(dicomDateTimeSec("20260101", null)).toBeNull();
    expect(dicomDateTimeSec("2026", "100000")).toBeNull();
  });
  it("cAxisValueFromTags reads only top-level tags and leaves missing as null", () => {
    const rows = [
      { depth: 0, tag: "(0018,9087)", name: "DiffusionBValue", vr: "FD", value: "800" },
      { depth: 1, tag: "(0018,0086)", name: "EchoNumbers", vr: "IS", value: "9" },
    ];
    expect(cAxisValueFromTags(rows)).toEqual({ echoNumber: null, echoTime: null, bValue: 800 });
  });
});

describe("phaseLaunchContext", () => {
  const opened = {
    parts: ["B", "C", "A"].map((s) => ({ study: { studyInstanceUid: "st" }, series: { seriesInstanceUid: s } })) as never,
    labels: ["#2", "#3", "#1"],
  };
  it("picks the source series of the displayed phase, in the concatenated order", () => {
    for (const [t, uid, label] of [[0, "B", "#2"], [1, "C", "#3"], [2, "A", "#1"]] as const) {
      const r = phaseLaunchContext(opened, t)!;
      expect(r.series.seriesInstanceUid).toBe(uid);
      expect(r.phase).toEqual({ index: t, total: 3, label });
    }
  });
  it("does not open another phase for an out-of-range or non-integer t", () => {
    expect(phaseLaunchContext(opened, 3)).toBeNull();
    expect(phaseLaunchContext(opened, -1)).toBeNull();
    expect(phaseLaunchContext(opened, 0.5)).toBeNull();
  });
});

describe("checkTemporal の allowRegister（3D で時相として開くときだけ、位置の違いを許す）", () => {
  const shifted = item("B", { dto: { zSpatial: dto().zSpatial!.map((s) => ({ ...s, imagePositionPatient: [3, 0, s.imagePositionPatient[2] + 0.5] })) as never } });
  it("既定では従来どおり zMismatch で断る（2D の連結は変わらない）", () => {
    const r = checkTemporal([item("A"), shifted]);
    expect(r.ok).toBe(false);
    expect(r.violations).toContain("zMismatch");
    expect(r.needsRegistration).toBe(false);
  });
  it("allowRegister では位置・間隔・大きさの違いを許し、needsRegistration を立てる", () => {
    for (const b of [shifted, item("B", { dto: { imageWidth: 32 } }), item("B", { dto: { pixelSpacingRow: 2 } }), item("B", { dto: { zSpatial: dto().zSpatial!.slice(0, 3) } })]) {
      const r = checkTemporal([item("A"), b], { allowRegister: true });
      expect(r.ok).toBe(true);
      expect(r.needsRegistration).toBe(true);
    }
  });
  it("位置が揃っていれば needsRegistration は立たない（位置合わせは走らない）", () => {
    const r = checkTemporal([item("A"), item("B")], { allowRegister: true });
    expect(r).toEqual({ ok: true, violations: [], needsRegistration: false });
  });
  const rotZ = (deg: number): [number, number, number, number, number, number] => {
    const t = (deg * Math.PI) / 180;
    return [Math.cos(t), Math.sin(t), 0, -Math.sin(t), Math.cos(t), 0];
  };
  it("向きが探索範囲（10°）以内に傾いた時相は許し、位置合わせが要る", () => {
    for (const deg of [0.5, 5, 9.9]) {
      const r = checkTemporal([item("A"), item("B", { dto: { imageOrientationPatient: rotZ(deg) } })], { allowRegister: true });
      expect(r.violations).toEqual([]);
      expect(r.needsRegistration).toBe(true);
    }
  });
  it("負例: 10° を超える傾きは断る。allowRegister なしでは 5° でも断る", () => {
    const over = checkTemporal([item("A"), item("B", { dto: { imageOrientationPatient: rotZ(15) } })], { allowRegister: true });
    expect(over.ok).toBe(false);
    expect(over.violations).toContain("orientation");
    const plain = checkTemporal([item("A"), item("B", { dto: { imageOrientationPatient: rotZ(5) } })]);
    expect(plain.ok).toBe(false);
  });
  it("傾きが許容内でも、枚数が違えば位置合わせの対象として開ける（zMismatch は許される）", () => {
    const r = checkTemporal([item("A"), item("B", { dto: { imageOrientationPatient: rotZ(5), zSpatial: dto().zSpatial!.slice(0, 3) } })], { allowRegister: true });
    expect(r.ok).toBe(true);
    expect(r.needsRegistration).toBe(true);
  });
  it("負例: 患者・Frame of Reference・向き・チャンネル数の違いは、allowRegister でも断る", () => {
    const cases: Array<[string, TemporalPart[], string]> = [
      ["patient", [item("A"), item("B", { part: { patientId: "P2" } })], "patient"],
      ["for", [item("A"), item("B", { part: { frameOfReferenceUid: "FOR2" } })], "frameOfReference"],
      ["orientation", [item("A"), item("B", { dto: { imageOrientationPatient: [0, 1, 0, 1, 0, 0] } })], "orientation"],
      ["cCount", [item("A"), item("B", { nC: 2 })], "cCount"],
    ];
    for (const [, xs, v] of cases) {
      const r = checkTemporal(xs, { allowRegister: true });
      expect(r.ok).toBe(false);
      expect(r.violations).toContain(v);
      expect(r.needsRegistration).toBe(false);
    }
  });
});
