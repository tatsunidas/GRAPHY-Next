import { describe, expect, it } from "vitest";
import type { VolumeGeom } from "../viewer/labelVolume";
import type { VtkRenderMode, VtkVolumeView } from "../viewer/vtkVolumeView";
import { pickVolumeExtreme, pickVolumeSurface, type Ray } from "./measure3d";
import { pickVisibleDepth, type PickModel, type VisibleClip } from "./volumePick";
import { pickPatientPoint, planesToPatient } from "./pickInView";

// 1 mm ボクセル。z 方向に並ぶ層だけのボリューム（視線は +z）。
const N = 60;
const geom: VolumeGeom = { dims: [4, 4, N], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
const volume = (layer: (z: number) => number) => Float32Array.from({ length: 16 * N }, (_, i) => layer(Math.floor(i / 16)));
const ray: Ray = { origin: [1.5, 1.5, -10], dir: [0, 0, 1] };
const range: [number, number] = [0, 1000];
// 値 100 は薄い組織（0.083/mm）、900 は不透明
const SOFT = 0.083;
const opacity = (v: number) => (v >= 600 ? 1 : v >= 50 && v <= 200 ? SOFT : 0);
const model = (over: Partial<PickModel> = {}): PickModel => ({ opacity, sampleDistance: 0.25, unitDistance: 1, gradient: null, ...over });
const pick = (data: Float32Array, m = model(), clip?: VisibleClip) => pickVisibleDepth(ray, data, geom, range, m, clip)?.[2] ?? null;

const solid = volume((z) => (z >= 30 ? 900 : 0));
const softThenBone = volume((z) => (z >= 10 && z < 20 ? 100 : z >= 40 ? 900 : 0));

describe("pickVisibleDepth", () => {
  it("不透明な面ではその面", () => {
    expect(pick(solid)!).toBeGreaterThan(29);
    expect(pick(solid)!).toBeLessThan(30);
  });

  it("薄い組織が積み重なって見えている所は、その組織の中（寄与の半分の深さ）", () => {
    // 10 mm の層（透過 0.917^10=0.42）の奥が不透明 → 全体 1 の半分は、層に入って ln0.5/ln0.917 ≈ 8 mm
    expect(pick(softThenBone)!).toBeCloseTo(9.5 + 8, 0);
    // 以前の方式（1 点の不透明度 0.15 以上）は層を素通りして奥の面を返す
    const lut = new Uint8Array(1024);
    for (let i = 0; i < 256; i++) lut[i * 4 + 3] = Math.round(opacity((i / 255) * 1000) * 255);
    expect(pickVolumeSurface(ray, softThenBone, geom, range, lut)![2]).toBeGreaterThan(38);
  });

  it("透明にした層は素通りする", () => {
    expect(pick(softThenBone, model({ opacity: (v) => (v >= 600 ? 1 : 0) }))!).toBeGreaterThan(39);
  });

  it("歩幅を変えても深さはほぼ同じ。単位長さの補正を外すと合わない", () => {
    const at = (s: number, unit = 1) => pick(softThenBone, model({ sampleDistance: s, unitDistance: unit }))!;
    expect(Math.abs(at(0.25) - at(1))).toBeLessThan(1.2);
    expect(Math.abs(at(1, 1) - at(0.25, 0.25))).toBeGreaterThan(1.5);
  });

  it("クロップ箱で切った手前には当たらない", () => {
    expect(pick(softThenBone, model(), { extent: [0, 3, 0, 3, 25, N - 1] })!).toBeGreaterThan(39);
    expect(pick(solid, model(), { extent: [0, 3, 0, 3, 45, N - 1] })!).toBeCloseTo(44.5, 0);
  });

  it("クリップ面は法線の側を残す。向きを逆にすると手前が残る", () => {
    const plane = (nz: number): VisibleClip => ({ planes: [{ origin: [0, 0, 45], normal: [0, 0, nz] }] });
    expect(pick(solid, model(), plane(1))!).toBeCloseTo(45, 0);
    expect(pick(solid, model(), plane(-1))!).toBeCloseTo(29.6, 0);
  });

  it("回した物体では、world の面を患者座標へ戻して使う", () => {
    const flip = ([x, y, z]: [number, number, number]): [number, number, number] => [x, -y, -z]; // x まわり 180°
    const [p] = planesToPatient([{ origin: [0, 0, -45], normal: [0, 0, -1] }], flip);
    expect(p.origin[2]).toBeCloseTo(45, 9);
    expect(p.normal[2]).toBeCloseTo(1, 9);
  });

  it("何も見えなければ当たりなし。8 bit の 1 階調を超えれば当たる", () => {
    const one = volume((z) => (z === 30 ? 100 : 0));
    const faint = (a: number) => model({ sampleDistance: 1, opacity: (v) => (v > 99 ? a : 0) });
    expect(pick(one, faint(0.003))).toBeNull();
    expect(pick(one, faint(0.01))).not.toBeNull();
    expect(pick(volume(() => 0))).toBeNull();
  });

  it("勾配の重みがあると、一様な塊の中は透けて、境目に当たる", () => {
    const stepped = volume((z) => (z >= 30 ? 400 : 100));
    const m = model({ opacity: (v) => (v > 20 ? 0.5 : 0) });
    expect(pick(stepped, m)!).toBeLessThan(2);
    expect(pick(stepped, { ...m, gradient: { min: 0, max: 100 } })!).toBeGreaterThan(28);
  });
});

describe("投影表示のピック", () => {
  // z=20 に弱い血管、z=40 に骨、z=50 に空気。手前は軟部。
  const layers = volume((z) => (z === 20 ? 500 : z === 40 ? 900 : z === 50 ? -1000 : 40));
  const depth = (extreme: "max" | "min", clip?: VisibleClip) => pickVolumeExtreme(ray, layers, geom, extreme, clip)?.[2] ?? null;

  it("MIP は最大値、MinIP は最小値の点を拾う", () => {
    expect(depth("max")!).toBeCloseTo(40, 0);
    expect(depth("min")!).toBeCloseTo(50, 0);
  });

  it("クリップの内側だけを見る。レイが外れれば null", () => {
    expect(depth("max", { extent: [0, 3, 0, 3, 0, 30] })!).toBeCloseTo(20, 0);
    expect(pickVolumeExtreme({ origin: [100, 100, -10], dir: [0, 0, 1] }, layers, geom, "max")).toBeNull();
  });

  it("画面の表示モードで拾い方が変わる（VR は今までどおり見えている深さ）", () => {
    const view = {
      getSceneParts: () => ({
        renderer: {},
        imageData: {
          getDimensions: () => geom.dims,
          getSpacing: () => geom.spacing,
          getOrigin: () => geom.origin,
          getDirection: () => geom.direction,
          getPointData: () => ({ getScalars: () => ({ getData: () => layers, getRange: () => [-1000, 900] }) }),
        },
      }),
      getPickState: () => ({ model: model({ opacity: (v) => (v >= 400 ? 1 : 0) }), clipExtent: [0, 3, 0, 3, 0, N - 1] }),
      getClipPlanes: () => [],
      getLut256: () => new Uint8Array(1024).fill(255),
    } as unknown as VtkVolumeView;
    const z = (mode: VtkRenderMode) => (pickPatientPoint(view, ray, mode) as number[])[2];
    expect(z("MIP")).toBeCloseTo(40, 0);
    expect(z("MINIP")).toBeCloseTo(50, 0);
    expect(z("VR")).toBeCloseTo(19.5, 0);
    expect(z("SLAB")).toBeLessThan(1);
  });
});
