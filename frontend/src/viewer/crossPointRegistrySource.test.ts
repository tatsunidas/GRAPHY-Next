import { describe, expect, it } from "vitest";
import { buildRegistry, seriesCenterFromDto, type RegTile } from "./crossPointRegistrySource";
import { replaceRegistry, mapPointBetween, resetRegistryForTest } from "./crossPointRegistry";
import type { RegistrationDocument, RegistrationRecord } from "./registrationRecord";
import type { RegistrationResult } from "./regResult";
import type { ParsedSro } from "./sro";
import type { SeriesLayoutDto } from "../api";

const tile = (seriesUid: string, forUid: string, fingerprint: string, center: [number, number, number] | null = [0, 0, 0], group = "P1"): RegTile => ({
  studyUid: `st-${seriesUid}`,
  seriesUid,
  group,
  forUid,
  fingerprint,
  center,
});

/** z に dz 動かす行列の結果（fixed → moving）。 */
const result = (dz: number): RegistrationResult => ({
  matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, dz, 0, 0, 0, 1],
  center: [0, 0, 0],
  translationMm: [0, 0, dz],
  eulerDeg: [0, 0, 0],
  metric: "mi",
  metricValue: 0,
  elapsedMs: 0,
  sameFrameOfReference: false,
  initialization: "centers",
});
const ZERO = { tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 };
function record(fixed: RegTile, moving: RegTile, dz: number, over: Partial<RegistrationRecord> = {}): RegistrationRecord {
  return {
    version: 1,
    savedAt: "2026-05-01T00:00:00Z",
    fixed: { studyInstanceUid: fixed.studyUid, seriesInstanceUid: fixed.seriesUid, c: 0, t: 0, fingerprint: fixed.fingerprint },
    moving: { studyInstanceUid: moving.studyUid, seriesInstanceUid: moving.seriesUid, c: 0, t: 0, fingerprint: moving.fingerprint },
    registration: result(dz),
    adjust: ZERO,
    ...over,
  };
}
const doc = (...records: RegistrationRecord[]): ReadonlyMap<string, RegistrationDocument> =>
  new Map([["P1", { version: 1, records }]]);

describe("buildRegistry（記録）", () => {
  const a = tile("S1", "FOR1", "fpA");
  const b = tile("S2", "FOR2", "fpB");
  it("指紋が合う記録は表に入る。fixed の座標を写すと、独立の計算（z+dz）と一致する", () => {
    const { entries, stale } = buildRegistry([a, b], doc(record(a, b, 12)), []);
    expect(stale).toEqual([]);
    expect(entries).toHaveLength(1);
    replaceRegistry(entries, stale);
    const out = mapPointBetween([1, 2, 3], "FOR1", "FOR2");
    expect(out.ok && out.p).toEqual([1, 2, 15]);
    resetRegistryForTest();
  });
  it("負例: 指紋が違う記録は使わず、stale として残す", () => {
    const changed = tile("S2", "FOR2", "fpB-changed");
    const { entries, stale } = buildRegistry([a, changed], doc(record(a, b, 12)), []);
    expect(entries).toEqual([]);
    expect(stale).toEqual([{ fixedFor: "FOR1", movingFor: "FOR2" }]);
  });
  it("負例: 記録が無い・別の患者・同じ座標系どうしは表に入らない", () => {
    expect(buildRegistry([a, b], new Map(), []).entries).toEqual([]);
    const other = tile("S2", "FOR2", "fpB", [0, 0, 0], "P2");
    expect(buildRegistry([a, other], doc(record(a, b, 12)), []).entries).toEqual([]);
    const sameFor = tile("S3", "FOR1", "fpC");
    expect(buildRegistry([a, sameFor], doc(record(a, sameFor, 5)), []).entries).toEqual([]);
  });
  it("手動調整は自動結果の後段で、moving の中心まわりに掛かる（独立の計算と一致）", () => {
    // 自動は恒等。手動は z 方向に +4mm 平行移動（回転なし）。変換は pull-back なので fixed→moving では −4。
    const rec = record(a, b, 0, { adjust: { ...ZERO, tz: 4 } });
    const { entries } = buildRegistry([a, b], doc(rec), []);
    replaceRegistry(entries);
    const out = mapPointBetween([0, 0, 10], "FOR1", "FOR2");
    expect(out.ok && out.p).toEqual([0, 0, 6]);
    resetRegistryForTest();
  });
  it("回転を含む手動調整は、自動結果の後に掛かる（順序を入れ替えると別の答えになる）", () => {
    // 自動: x に +10 平行移動。手動: 中心（原点）まわりに z 軸で +90°。pull-back は R⁻¹ なので (x,y) → (y,−x)。
    // 自動のあと手動: (0,0,0) → (10,0,0) → (0,−10,0)。逆順なら (10,0,0) になる。
    const rec = record(a, b, 0, {
      registration: { ...result(0), matrix: [1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
      adjust: { ...ZERO, rz: 90 },
    });
    const { entries } = buildRegistry([a, b], doc(rec), []);
    replaceRegistry(entries);
    const out = mapPointBetween([0, 0, 0], "FOR1", "FOR2");
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.p[0]).toBeCloseTo(0, 9);
      expect(out.p[1]).toBeCloseTo(-10, 9);
    }
    resetRegistryForTest();
  });
  it("手動調整があるのに moving の中心が分からない記録は使わない（誤った点を出さない）", () => {
    const noCenter = tile("S2", "FOR2", "fpB", null);
    const rec = record(a, b, 0, { adjust: { ...ZERO, tz: 4 } });
    expect(buildRegistry([a, noCenter], doc(rec), []).entries).toEqual([]);
    // 調整が全部 0 なら中心は要らない
    expect(buildRegistry([a, noCenter], doc(record(a, b, 3)), []).entries).toHaveLength(1);
  });
});

const sro = (fixedFor: string, movingFor: string, dz: number, date = "20260101"): ParsedSro => ({
  sopInstanceUid: "x",
  sopClassUid: "y",
  seriesInstanceUid: "z",
  contentLabel: null,
  contentDescription: null,
  contentDate: date,
  contentTime: "120000",
  fixedFrameOfReferenceUid: fixedFor,
  movingFrameOfReferenceUid: movingFor,
  fixedToMoving: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, dz, 0, 0, 0, 1],
  deformable: false,
  dvf: null,
});

describe("buildRegistry（SRO）", () => {
  const a = tile("S1", "FOR1", "fpA");
  const b = tile("S2", "FOR2", "fpB");
  it("座標系の組が両方そろえば表に入る。片方しか並んでいなければ入らない", () => {
    expect(buildRegistry([a, b], new Map(), [sro("FOR1", "FOR2", 7)]).entries).toHaveLength(1);
    expect(buildRegistry([a], new Map(), [sro("FOR1", "FOR2", 7)]).entries).toEqual([]);
    expect(buildRegistry([a, b], new Map(), [sro("FOR1", "FOR9", 7)]).entries).toEqual([]);
  });
  it("記録と SRO が両方あれば記録の変換を使う（記録は手動調整が入る）", () => {
    const { entries } = buildRegistry([a, b], doc(record(a, b, 12)), [sro("FOR1", "FOR2", 7)]);
    replaceRegistry(entries);
    const out = mapPointBetween([0, 0, 0], "FOR1", "FOR2");
    expect(out.ok && out.p[2]).toBe(12);
    expect(out.ok && out.source).toBe("record");
    resetRegistryForTest();
  });
});

describe("seriesCenterFromDto", () => {
  const dto = (over: Partial<SeriesLayoutDto> = {}) =>
    ({
      nZ: 3, nC: 1, nT: 1, cDimension: null, tDimension: null, cells: [],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      pixelSpacingRow: 2, pixelSpacingCol: 1, imageWidth: 11, imageHeight: 5,
      zSpatial: [
        { z: 0, imagePositionPatient: [10, 20, 0] },
        { z: 1, imagePositionPatient: [10, 20, 3] },
        { z: 2, imagePositionPatient: [10, 20, 6] },
      ],
      frameOfReferenceUID: "F",
      ...over,
    }) as unknown as SeriesLayoutDto;
  it("画像の中心（列方向 5mm・行方向 4mm）とスライス範囲の中央（z=3）", () => {
    expect(seriesCenterFromDto(dto())).toEqual([15, 24, 3]);
  });
  it("向き・間隔・IPP が無ければ null（推定しない）", () => {
    expect(seriesCenterFromDto(dto({ imageOrientationPatient: null }))).toBeNull();
    expect(seriesCenterFromDto(dto({ zSpatial: null }))).toBeNull();
    expect(seriesCenterFromDto(dto({ pixelSpacingCol: 0 }))).toBeNull();
  });
});
