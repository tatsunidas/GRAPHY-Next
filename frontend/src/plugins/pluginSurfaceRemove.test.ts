import { afterEach, describe, expect, it } from "vitest";

import { closePluginSurfaceChannel, listPluginSurfaces, putPluginSurface, nextPluginSurfaceSeq } from "../viewer3d/pluginSurfaceStore";
import { meshFromMask, measureMask } from "./pluginMeshApi";
import { removeSurfaceFromPlugin, validateSurfaceValuesSpec } from "./pluginSurfaceValuesApi";

const mesh = { points: [0, 0, 0, 10, 0, 0, 0, 10, 0], triangles: [0, 1, 2] };
const base = { source: { studyUid: "s", seriesUid: "e" }, key: "k", label: "l", mesh };

afterEach(() => closePluginSurfaceChannel());

describe("単色の面と、外すこと", () => {
  it("values を省くと単色。色と不透明度は 0〜1 だけ通す", () => {
    const v = validateSurfaceValuesSpec({ ...base, color: [1, 0, 0], opacity: 0.5 });
    expect(v).toMatchObject({ ok: true, values: "none", color: [1, 0, 0], opacity: 0.5 });
    expect(validateSurfaceValuesSpec({ ...base, color: [2, 0, 0] }).ok).toBe(false);
    expect(validateSurfaceValuesSpec({ ...base, opacity: -1 }).ok).toBe(false);
  });

  it("外せるのは自分が出した面だけ", () => {
    putPluginSurface({ key: "k", seriesUid: "e", points: new Float32Array(9), triangles: new Uint32Array([0, 1, 2]), values: "none", label: "l", unit: "", producer: { id: "a", name: "A", version: "1" }, seq: nextPluginSurfaceSeq() });
    expect(removeSurfaceFromPlugin("k", "b")).toBe(false);
    expect(removeSurfaceFromPlugin("k", "a")).toBe(true);
    expect(listPluginSurfaces()).toMatchObject([{ key: "k", removed: true }]);
    expect(removeSurfaceFromPlugin("k", "a")).toBe(false);
  });
});

describe("meshFromMask", () => {
  const n = 12;
  const data = new Uint8Array(n * n * n);
  for (let k = 3; k < 9; k++) for (let j = 3; j < 9; j++) for (let i = 3; i < 9; i++) data[(k * n + j) * n + i] = 2;
  const mask = { data, dims: [n, n, n] as [number, number, number], indexToWorld: [1, 0, 0, 5, 0, 1, 0, 6, 0, 0, 1, 7, 0, 0, 0, 1] };

  it("measureMask と同じ三角形数で、患者座標の位置に出る", () => {
    const m = meshFromMask(mask, { segment: 2 })!;
    expect(m.triangles.length / 3).toBe(measureMask(mask, { segments: [2] })[0].numTriangles);
    const xs = [...m.points].filter((_, i) => i % 3 === 0);
    expect(Math.min(...xs)).toBeGreaterThan(5 + 2);
    expect(Math.max(...xs)).toBeLessThan(5 + 9);
  });

  it("負例: 無いセグメントは null", () => {
    expect(meshFromMask(mask, { segment: 9 })).toBeNull();
  });
});
