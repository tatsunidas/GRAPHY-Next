import { afterEach, describe, expect, it } from "vitest";
import {
  chooseEntries,
  mapPointBetween,
  replaceRegistry,
  resetRegistryForTest,
  type RegEntry,
} from "./crossPointRegistry";
import { composeTransforms, dvfTransform, linearTransform, type Vec3 } from "./regTransform";

/** 独立の素朴な剛体: z 軸まわりに deg 度回して (tx,ty,tz) 動かす。fixed → moving。 */
function rigid(deg: number, t: Vec3): { m: Float64Array; apply: (p: Vec3) => Vec3 } {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const m = Float64Array.from([c, -s, 0, t[0], s, c, 0, t[1], 0, 0, 1, t[2], 0, 0, 0, 1]);
  return { m, apply: (p) => [c * p[0] - s * p[1] + t[0], s * p[0] + c * p[1] + t[1], p[2] + t[2]] };
}
const entry = (o: Partial<RegEntry> & Pick<RegEntry, "fixedFor" | "movingFor" | "transform">): RegEntry => ({
  source: "record",
  stamp: "2026-01-01T00:00:00Z",
  ...o,
});

afterEach(() => resetRegistryForTest());

describe("mapPointBetween（位置合わせを通した点の写像）", () => {
  it("順方向（fixed → moving）は、独立に書いた回転＋並進と一致する", () => {
    const r = rigid(10, [5, -3, 2]);
    replaceRegistry([entry({ fixedFor: "A", movingFor: "B", transform: linearTransform(r.m) })]);
    const p: Vec3 = [12, -7.5, 30];
    const out = mapPointBetween(p, "A", "B");
    expect(out.ok).toBe(true);
    if (out.ok) r.apply(p).forEach((v, i) => expect(out.p[i]).toBeCloseTo(v, 9));
  });
  it("逆方向（moving → fixed）は、順方向の逆（往復で元の点に戻る）", () => {
    const r = rigid(-23, [-40, 11, 7]);
    replaceRegistry([entry({ fixedFor: "A", movingFor: "B", transform: linearTransform(r.m) })]);
    const p: Vec3 = [3, 4, 5];
    const there = mapPointBetween(p, "A", "B");
    expect(there.ok).toBe(true);
    if (!there.ok) return;
    const back = mapPointBetween(there.p, "B", "A");
    expect(back.ok).toBe(true);
    if (back.ok) p.forEach((v, i) => expect(back.p[i]).toBeCloseTo(v, 9));
    // 順方向と逆方向は別の答え（向きの取り違えを検出する）
    const wrong = mapPointBetween(p, "B", "A");
    expect(wrong.ok && Math.hypot(wrong.p[0] - there.p[0], wrong.p[1] - there.p[1]) > 1).toBe(true);
  });
  it("2 つの線形を畳んだもの（自動＋手動）も逆に戻せる。変位場を含むものは逆が無い（理由 noInverse）", () => {
    const a = linearTransform(rigid(5, [1, 2, 3]).m);
    const b = linearTransform(rigid(-2, [0, -1, 4]).m);
    replaceRegistry([entry({ fixedFor: "A", movingFor: "B", transform: composeTransforms(a, b) })]);
    expect(mapPointBetween([1, 1, 1], "B", "A").ok).toBe(true);
    const dvf = dvfTransform(new Float32Array(3 * 8).fill(1), [2, 2, 2], [0, 0, 0], [10, 10, 10]);
    replaceRegistry([entry({ fixedFor: "A", movingFor: "B", transform: composeTransforms(dvf, a) })]);
    expect(mapPointBetween([1, 1, 1], "A", "B").ok).toBe(true); // 順方向は写せる
    expect(mapPointBetween([1, 1, 1], "B", "A")).toEqual({ ok: false, reason: "noInverse" });
  });
  it("組が無ければ none、使えなかった記録（stale）の組は stale。座標系が空なら none", () => {
    expect(mapPointBetween([0, 0, 0], "A", "B")).toEqual({ ok: false, reason: "none" });
    replaceRegistry([], [{ fixedFor: "A", movingFor: "B" }]);
    expect(mapPointBetween([0, 0, 0], "A", "B")).toEqual({ ok: false, reason: "stale" });
    expect(mapPointBetween([0, 0, 0], "B", "A")).toEqual({ ok: false, reason: "stale" });
    expect(mapPointBetween([0, 0, 0], "", "B")).toEqual({ ok: false, reason: "none" });
  });
});

describe("chooseEntries（同じ組の選び方）", () => {
  const t = (n: number) => linearTransform(rigid(0, [n, 0, 0]).m);
  it("記録は SRO より優先。同じ種類なら新しい方", () => {
    const sro = entry({ fixedFor: "A", movingFor: "B", transform: t(1), source: "sro", stamp: "20300101" });
    const recOld = entry({ fixedFor: "A", movingFor: "B", transform: t(2), stamp: "2026-01-01T00:00:00Z" });
    const recNew = entry({ fixedFor: "A", movingFor: "B", transform: t(3), stamp: "2026-06-01T00:00:00Z" });
    const only = chooseEntries([sro, recOld, recNew]);
    expect(only).toHaveLength(1);
    expect(only[0]).toBe(recNew);
    expect(chooseEntries([recOld, sro])[0]).toBe(recOld);
    const sro2 = entry({ fixedFor: "A", movingFor: "B", transform: t(4), source: "sro", stamp: "20310101" });
    expect(chooseEntries([sro, sro2])[0]).toBe(sro2);
  });
  it("同じ座標系どうし・空の座標系の組は載せない", () => {
    expect(chooseEntries([entry({ fixedFor: "A", movingFor: "A", transform: t(1) })])).toHaveLength(0);
    expect(chooseEntries([entry({ fixedFor: "", movingFor: "B", transform: t(1) })])).toHaveLength(0);
  });
});
