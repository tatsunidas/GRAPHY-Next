import { describe, expect, it } from "vitest";
import {
  PRESET_KINDS,
  autoCenters,
  lutSourceRange,
  resolveForTarget,
  sameUnit,
  reverseRgbPoints,
  windowCurveLut,
  bandCenters,
  centersOf,
  moveCenter,
  ctfPointsTone,
  flattenShapes,
  grayPalette,
  setSmooth,
  pchipSlopes,
  shiftBand,
  type BandPalette,
  MAX_SERIALIZED_CHARS,
  colorAt,
  ctfPoints3D,
  defaultLut,
  evalShape,
  fitShapeIntoCurve,
  normalizeToPolyline,
  shapeExtent,
  fallWidth,
  identityShape,
  makeShape,
  moveBound,
  otfPoints3D,
  paletteFromLut,
  paintInterval,
  parseUserLut,
  previewRange,
  profileAt,
  profilePoints,
  removeBand,
  resolveAbsolute,
  rgbPoints2D,
  riseWidth,
  serializeUserLut,
  setBandColor,
  setFallWidth,
  setRiseWidth,
  setShapeHeight,
  setShapeLevel,
  setShapeLower,
  setShapeUpper,
  shapeLevel,
  shapeLower,
  shapeUpper,
  splitBand,
  toLutData,
  toRelative,
  translateShape,
  type PointsShape,
  type Shape,
  type TrapShape,
  type UserLut,
} from "./lutProfile";

const trap = (over: Partial<TrapShape> = {}): TrapShape => ({
  kind: "trap",
  x0: 0,
  x1: 100,
  x2: 100,
  x3: 300,
  height: 1,
  edge: "linear",
  invert: false,
  openLeft: false,
  openRight: false,
  ...over,
});

/** 折れ線（頂点列）を x で線形補間する（レンダラが行う補間と同じ）。 */
const interp = (pts: { x: number; y: number }[], x: number): number => {
  if (x <= pts[0].x) return pts[0].y;
  if (x >= pts[pts.length - 1].x) return pts[pts.length - 1].y;
  let i = 1;
  while (pts[i].x < x) i++;
  const a = pts[i - 1];
  const b = pts[i];
  return a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
};

describe("evalShape（図形の値）", () => {
  it("三角: 足は 0、山頂は高さ、斜面の中央は半分", () => {
    const s = trap({ height: 0.8 });
    expect(evalShape(s, -50)).toBe(0);
    expect(evalShape(s, 0)).toBe(0);
    expect(evalShape(s, 50)).toBeCloseTo(0.4, 12);
    expect(evalShape(s, 100)).toBeCloseTo(0.8, 12);
    expect(evalShape(s, 200)).toBeCloseTo(0.4, 12);
    expect(evalShape(s, 300)).toBe(0);
    expect(evalShape(s, 999)).toBe(0);
  });
  it("台形: 平らな部分が高さ", () => {
    const s = trap({ x1: 100, x2: 200, x3: 300 });
    expect(evalShape(s, 150)).toBe(1);
    expect(evalShape(s, 250)).toBeCloseTo(0.5, 12);
  });
  it("立ち上がり型（openRight）: 右はずっと高さを保つ", () => {
    const s = makeShape("rampUp", 0, 1000);
    expect(evalShape(s, 0)).toBe(0);
    expect(evalShape(s, s.x1)).toBe(1);
    expect(evalShape(s, 1e9)).toBe(1);
  });
  it("立ち下がり型（openLeft）: 左はずっと高さを保つ", () => {
    const s = makeShape("rampDown", 0, 1000);
    expect(evalShape(s, -1e9)).toBe(1);
    expect(evalShape(s, s.x3)).toBe(0);
  });
  it("谷: 三角の反転（足で高さ、山頂で 0）", () => {
    const s = makeShape("valley", 0, 1000);
    expect(evalShape(s, s.x1)).toBe(0);
    expect(evalShape(s, s.x0 - 1)).toBe(1);
  });
  it("シグモイド: 中点で 0.5、単調、端で 0 と 1", () => {
    const s = trap({ x0: 0, x1: 100, openRight: true, x2: 100, x3: 100, edge: "sigmoid" });
    expect(evalShape(s, 0)).toBe(0);
    expect(evalShape(s, 50)).toBeCloseTo(0.5, 12);
    expect(evalShape(s, 100)).toBe(1);
    let prev = -1;
    for (let x = 0; x <= 100; x += 5) {
      const y = evalShape(s, x);
      expect(y).toBeGreaterThanOrEqual(prev);
      prev = y;
    }
  });
  it("矩形: 垂直の辺（x0 の手前は 0、x0 は 1、x3 は 0）", () => {
    const s = makeShape("rectangle", 0, 1000);
    expect(evalShape(s, s.x0 - 1e-9)).toBe(0);
    expect(evalShape(s, s.x0)).toBe(1);
    expect(evalShape(s, s.x3)).toBe(1); // 右端ちょうどは高さ（x <= x2 の判定）
    expect(evalShape(s, s.x3 + 1e-9)).toBe(0);
  });
  it("自由点: 区間は線形補間、両端の外側は端の値を保つ", () => {
    const s: PointsShape = { kind: "points", pts: [{ x: 0, y: 0 }, { x: 10, y: 1 }, { x: 20, y: 0.5 }] };
    expect(evalShape(s, 5)).toBeCloseTo(0.5, 12);
    expect(evalShape(s, 15)).toBeCloseTo(0.75, 12);
    expect(evalShape(s, -5)).toBe(0);
    expect(evalShape(s, 99)).toBe(0.5);
  });
  it("全プリセットが 0〜1 に収まり、x の並びが崩れない", () => {
    for (const k of PRESET_KINDS) {
      const s = makeShape(k, -1000, 3000);
      expect(s.x0).toBeLessThanOrEqual(s.x1);
      expect(s.x1).toBeLessThanOrEqual(s.x2);
      expect(s.x2).toBeLessThanOrEqual(s.x3);
      for (let x = -1000; x <= 3000; x += 37) {
        const y = evalShape(s, x);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("profileAt（合成）", () => {
  it("最大値で合成し、図形が無ければ 0", () => {
    const a = trap({ x0: 0, x1: 100, x2: 100, x3: 200, height: 0.5 });
    const b = trap({ x0: 100, x1: 200, x2: 200, x3: 300, height: 1 });
    expect(profileAt([], 50)).toBe(0);
    expect(profileAt([a, b], 100)).toBeCloseTo(0.5, 12);
    expect(profileAt([a, b], 150)).toBeCloseTo(Math.max(0.25, 0.5), 12);
    expect(profileAt([a, b], 200)).toBeCloseTo(1, 12);
  });
});

describe("区間の操作", () => {
  it("平行移動: 形を保ったまま x だけが動く", () => {
    const s = trap();
    const t = translateShape(s, 40) as TrapShape;
    expect([t.x0, t.x1, t.x2, t.x3]).toEqual([40, 140, 140, 340]);
    expect(evalShape(t, 140)).toBe(evalShape(s, 100));
    expect(evalShape(t, 90)).toBeCloseTo(evalShape(s, 50), 12);
  });
  it("高さ: 台形は height、自由点は比例して縮み 0〜1 に収まる", () => {
    expect((setShapeHeight(trap(), 0.3) as TrapShape).height).toBe(0.3);
    expect((setShapeHeight(trap(), 7) as TrapShape).height).toBe(1);
    const p: PointsShape = { kind: "points", pts: [{ x: 0, y: 0 }, { x: 5, y: 0.8 }, { x: 10, y: 0.4 }] };
    const q = setShapeHeight(p, 0.4) as PointsShape;
    [0, 0.4, 0.2].forEach((y, i) => expect(q.pts[i].y).toBeCloseTo(y, 12));
  });
  it("立ち上がりの幅: 山（x1）を固定して足（x0）が動く。傾きが緩やかになる", () => {
    const s = setRiseWidth(trap(), 200) as TrapShape;
    expect(s.x1).toBe(100);
    expect(s.x0).toBe(-100);
    expect(riseWidth(s)).toBe(200);
    expect(evalShape(s, 0)).toBeCloseTo(0.5, 12);
  });
  it("降下の幅: 山（x2）を固定して足（x3）が動く", () => {
    const s = setFallWidth(trap(), 50) as TrapShape;
    expect(s.x2).toBe(100);
    expect(s.x3).toBe(150);
    expect(fallWidth(s)).toBe(50);
  });
  it("立ち上がり型の立ち上がり幅は変えられるが、無い降下は変えない", () => {
    const s = makeShape("rampUp", 0, 1000);
    expect(setFallWidth(s, 500)).toBe(s);
    expect(riseWidth(setRiseWidth(s, 10))).toBe(10);
  });
  it("自由点の立ち上がり・降下の幅: 山頂を固定して足の側が伸縮する", () => {
    const p: PointsShape = {
      kind: "points",
      pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 30, y: 1 }, { x: 40, y: 1 }, { x: 60, y: 0 }],
    };
    expect(riseWidth(p)).toBe(20); // 足 x=10 から山頂 x=30
    const q = setRiseWidth(p, 40) as PointsShape;
    expect(q.pts[2].x).toBe(30);
    expect(q.pts[1].x).toBe(-10);
    expect(fallWidth(p)).toBe(20); // 山頂の右端 x=40 から足 x=60
    const r = setFallWidth(p, 10) as PointsShape;
    expect(r.pts[4].x).toBe(50);
  });
  it("Level / Lower / Upper: Level は中点、Lower・Upper は足。中の点は比例して寄る", () => {
    const s = trap(); // 0,100,100,300
    expect(shapeLower(s)).toBe(0);
    expect(shapeUpper(s)).toBe(300);
    expect(shapeLevel(s)).toBe(150);
    const lv = setShapeLevel(s, 200) as TrapShape;
    expect([lv.x0, lv.x3]).toEqual([50, 350]);
    const lo = setShapeLower(s, 100) as TrapShape; // 100〜300 に縮む。x1=x2 は 100 + (100-0)*200/300
    expect(lo.x0).toBe(100);
    expect(lo.x3).toBe(300);
    expect(lo.x1).toBeCloseTo(100 + (100 * 200) / 300, 9);
    const up = setShapeUpper(s, 200) as TrapShape;
    expect(up.x3).toBe(200);
    expect(up.x0).toBe(0);
    expect(up.x1).toBeCloseTo((100 * 200) / 300, 9);
  });
  it("反対側の端より先の値は、形と幅を保って図形ごと動く（台形・自由点）", () => {
    const lo = setShapeLower(trap(), 999) as TrapShape; // 0,100,100,300 → 999 から
    expect([lo.x0, lo.x1, lo.x2, lo.x3]).toEqual([999, 1099, 1099, 1299]);
    const up = setShapeUpper(trap(), -50) as TrapShape;
    expect([up.x0, up.x1, up.x2, up.x3]).toEqual([-350, -250, -250, -50]);
    const pts = { kind: "points" as const, pts: [{ x: 0, y: 0 }, { x: 10, y: 1 }, { x: 40, y: 0 }] };
    expect((setShapeLower(pts, 100) as typeof pts).pts).toEqual([{ x: 100, y: 0 }, { x: 110, y: 1 }, { x: 140, y: 0 }]);
    expect((setShapeUpper(pts, 0) as typeof pts).pts).toEqual([{ x: -40, y: 0 }, { x: -30, y: 1 }, { x: 0, y: 0 }]);
  });
});

describe("profilePoints（折れ線の頂点）", () => {
  const lo = -1000;
  const hi = 3000;
  const cases: [string, Shape[]][] = [
    ["三角 1 つ", [trap({ x0: 4, x1: 143, x2: 143, x3: 283 })]],
    ["台形＋三角（交差あり）", [trap({ x0: 0, x1: 500, x2: 800, x3: 1500, height: 0.7 }), trap({ x0: 600, x1: 900, x2: 900, x3: 1200 })]],
    ["矩形（垂直の辺）", [makeShape("rectangle", lo, hi)]],
    ["立ち上がり型", [makeShape("rampUp", lo, hi)]],
    ["谷", [makeShape("valley", lo, hi)]],
  ];
  for (const [name, shapes] of cases) {
    it(`${name}: x は厳密に増加し、両端が lo・hi で、補間すると評価関数と一致する`, () => {
      const pts = profilePoints(shapes, lo, hi);
      expect(pts[0].x).toBe(lo);
      expect(pts[pts.length - 1].x).toBe(hi);
      for (let i = 1; i < pts.length; i++) expect(pts[i].x).toBeGreaterThan(pts[i - 1].x);
      for (let x = lo; x <= hi; x += 13.7) {
        // 垂直の辺の内側（微小幅 ε）は誤差が出るので、辺から ε より離れた所で比べる
        const tol = Math.abs(profileAt(shapes, x - 0.05) - profileAt(shapes, x + 0.05)) > 0.2 ? 1 : 1e-9;
        expect(Math.abs(interp(pts, x) - profileAt(shapes, x))).toBeLessThanOrEqual(tol);
      }
    });
  }
  it("交差点が頂点に入る（交差を取りこぼさない）", () => {
    const a = trap({ x0: 0, x1: 0, x2: 1000, x3: 2000, height: 1 }); // 0 で立ち上がり、1000 から下がる
    const b = trap({ x0: 0, x1: 1000, x2: 1000, x3: 1000, height: 1, openRight: true }); // 0→1000 で上がる
    const pts = profilePoints([a, b], 0, 2000);
    for (let x = 0; x <= 2000; x += 3.3) expect(Math.abs(interp(pts, x) - profileAt([a, b], x))).toBeLessThan(1e-3);
  });
  it("シグモイドは滑らか（折れ線の誤差が小さい）", () => {
    const s = trap({ x0: 0, x1: 1000, openRight: true, x2: 1000, x3: 1000, edge: "sigmoid" });
    const pts = profilePoints([s], 0, 2000);
    let worst = 0;
    for (let x = 0; x <= 2000; x += 1.7) worst = Math.max(worst, Math.abs(interp(pts, x) - evalShape(s, x)));
    expect(worst).toBeLessThan(0.01);
  });
});

describe("色帯", () => {
  const p0 = { bounds: [], colors: [[10, 20, 30]] as [number, number, number][] };
  it("境界の値ちょうどは上側の帯。両端は外側へ延びる", () => {
    let p = splitBand(p0, 100);
    p = setBandColor(p, 1, [200, 100, 50]);
    expect(colorAt(p, -1e9)).toEqual([10, 20, 30]);
    expect(colorAt(p, 99.999)).toEqual([10, 20, 30]);
    expect(colorAt(p, 100)).toEqual([200, 100, 50]);
    expect(colorAt(p, 1e9)).toEqual([200, 100, 50]);
  });
  it("分割・移動・削除: 隣を越えず、最後の 1 帯は消えない", () => {
    let p = splitBand(splitBand(p0, 100), 200);
    expect(p.bounds).toEqual([100, 200]);
    expect(p.colors.length).toBe(3);
    expect(splitBand(p, 100)).toBe(p);
    expect(moveBound(p, 0, 500).bounds).toEqual([200, 200]);
    expect(moveBound(p, 1, -500).bounds).toEqual([100, 100]);
    p = removeBand(p, 1);
    expect(p.bounds.length).toBe(1);
    expect(p.colors.length).toBe(2);
    expect(removeBand(p0, 0)).toBe(p0);
  });
  it("256 段の LUT から 8 帯のなめらかな色を作る: 中間の帯は中心の値、両端の帯は LUT の両端", () => {
    const lut = {
      r: Array.from({ length: 256 }, (_, i) => i),
      g: Array.from({ length: 256 }, () => 0),
      b: Array.from({ length: 256 }, (_, i) => 255 - i),
    };
    const p = paletteFromLut(lut, 0, 1600);
    expect(p.smooth).toBe(true);
    expect(p.colors.length).toBe(8);
    expect(p.bounds).toEqual([200, 400, 600, 800, 1000, 1200, 1400]);
    expect(p.colors[0]).toEqual([0, 0, 255]); // 両端の帯は LUT の両端（0・255）
    expect(p.colors[7]).toEqual([255, 0, 0]);
    expect(p.colors[3]).toEqual([Math.round((3.5 / 8) * 255), 0, 255 - Math.round((3.5 / 8) * 255)]); // 帯の中心の位置の値
  });
});

describe("レンダラ向けの出力", () => {
  const lut: UserLut = {
    id: "abcd1234",
    name: "t",
    rev: 1,
    axis: { mode: "absolute", unit: "HU" },
    shapes: [trap({ x0: 4, x1: 143, x2: 143, x3: 283 })],
    palette: { bounds: [100], colors: [[255, 0, 0], [0, 255, 0]] },
  };
  it("2D: 先頭が 0・末尾が 1 で厳密に増加し、各頂点の色 = 色( lo + 階調(x) × 範囲 )（階調で輝度を変換してから色を引く）", () => {
    const a = rgbPoints2D(lut, -1000, 1000);
    expect(a.length % 4).toBe(0);
    expect(a[0]).toBe(0);
    expect(a[a.length - 4]).toBe(1);
    for (let i = 4; i < a.length; i += 4) expect(a[i]).toBeGreaterThan(a[i - 4]);
    for (let i = 0; i < a.length; i += 4) {
      const x = -1000 + a[i] * 2000;
      const c = colorAt(lut.palette, -1000 + profileAt(lut.shapes, x) * 2000);
      expect(a[i + 1]).toBeCloseTo(c[0] / 255, 9);
      expect(a[i + 2]).toBeCloseTo(c[1] / 255, 9);
      expect(a[i + 3]).toBeCloseTo(c[2] / 255, 9);
    }
  });
  it("2D: 山頂（階調 1 の所）は最後の帯の色（緑）、窓の外（階調 0）は最初の帯の色（赤）。階調が恒等でグレーの LUT ならグレースケールと同じ（2 乗にならない）", () => {
    const a = rgbPoints2D(lut, -1000, 1000);
    const at = (x: number, k: number) => {
      const t = (x + 1000) / 2000;
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i < a.length; i += 4) pts.push({ x: a[i], y: a[i + k] });
      return interp(pts, t);
    };
    expect(at(143, 2)).toBeCloseTo(1, 2); // G
    expect(at(143, 1)).toBeCloseTo(0, 2); // R
    expect(at(-500, 1)).toBe(1);
    expect(at(900, 1)).toBe(1);
    expect(at(-500, 2)).toBe(0);
    // グレースケールと同じ: 色が黒→白、階調が恒等 → 出力 = 入力の割合
    const gray = defaultLut("g", 0, 1000, { mode: "absolute", unit: "" }, grayPalette(0, 1000));
    const g = rgbPoints2D(gray, 0, 1000);
    for (let i = 0; i < g.length; i += 4) {
      expect(Math.abs(g[i + 1] - g[i])).toBeLessThanOrEqual(0.063); // 8 帯の近似（端から 3/16 で最大 16/255）。2 乗なら 0.25 ずれる
      expect(g[i + 2]).toBeCloseTo(g[i + 1], 9);
    }
  });
  it("3D: 色関数は帯の色だけ（プロファイルを含まない）、不透明度はプロファイル", () => {
    const c = ctfPoints3D(lut, -1000, 1000);
    expect(c.length % 4).toBe(0);
    expect(c.slice(0, 4)).toEqual([-1000, 1, 0, 0]);
    expect(c.slice(-4)).toEqual([1000, 0, 1, 0]);
    const o = otfPoints3D(lut, -1000, 1000);
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i < o.length; i += 2) pts.push({ x: o[i], y: o[i + 1] });
    expect(interp(pts, 143)).toBeCloseTo(1, 12);
    expect(interp(pts, 500)).toBe(0);
  });
  it("256 段に焼く（2D と同じ合成）", () => {
    const d = toLutData(lut, -1000, 1000);
    expect(d.r.length).toBe(256);
    expect(d.r[0]).toBe(255); // 階調 0 → 最初の帯（赤）
    expect(d.g[0]).toBe(0);
    const i143 = Math.round(((143 + 1000) / 2000) * 255);
    expect(d.g[i143]).toBe(255); // 山頂 → 最後の帯（緑）
    expect(d.r[i143]).toBe(0);
    expect(d.name).toBe("t");
  });
});

describe("絶対値と相対値", () => {
  it("相対 → 絶対 → 相対の往復で値が戻る。適用先の範囲へ伸びる", () => {
    const rel = toRelative(
      { id: "abcd", name: "n", rev: 1, axis: { mode: "absolute", unit: "HU" }, shapes: [trap({ x0: -500, x1: 0, x2: 0, x3: 500 })], palette: { bounds: [0], colors: [[1, 2, 3], [4, 5, 6]] } },
      -1000,
      1000,
    );
    expect(rel.axis.mode).toBe("relative");
    expect((rel.shapes[0] as TrapShape).x1).toBeCloseTo(0.5, 12);
    expect((rel.palette as BandPalette).bounds[0]).toBeCloseTo(0.5, 12);
    const abs = resolveAbsolute(rel, 0, 4000, "raw"); // MR など別の値域へ伸ばす
    expect((abs.shapes[0] as TrapShape).x1).toBeCloseTo(2000, 9);
    expect(abs.axis).toEqual({ mode: "absolute", unit: "raw" });
    const back = toRelative(abs, 0, 4000);
    expect((back.shapes[0] as TrapShape).x0).toBeCloseTo(0.25, 12);
  });
  it("絶対値の LUT は適用先が変わっても値を変えない", () => {
    const l = defaultLut("x", 0, 100, { mode: "absolute", unit: "HU" });
    expect(resolveAbsolute(l, -500, 500, "HU")).toBe(l);
  });
});

describe("previewRange", () => {
  const base = defaultLut("p", 0, 100, { mode: "absolute", unit: "HU" });
  it("相対値は 0〜1、絶対値は図形と境界を含む範囲に 10% の余白", () => {
    expect(previewRange(toRelative(base, 0, 100))).toEqual([0, 1]);
    const l: UserLut = { ...base, shapes: [trap({ x0: 100, x1: 200, x2: 200, x3: 300 })], palette: { bounds: [500], colors: [[1, 1, 1], [2, 2, 2]] } };
    const [lo, hi] = previewRange(l);
    expect(lo).toBeCloseTo(100 - 40, 9);
    expect(hi).toBeCloseTo(500 + 40, 9);
  });
  it("一点に潰れた LUT でも幅 1 を返す", () => {
    const l: UserLut = { ...base, shapes: [trap({ x0: 5, x1: 5, x2: 5, x3: 5 })], palette: { bounds: [], colors: [[1, 1, 1]] } };
    expect(previewRange(l)).toEqual([5, 6]);
  });
});

describe("直列化", () => {
  const lut: UserLut = {
    id: "k3j2h1g0",
    name: "骨用",
    rev: 3,
    axis: { mode: "absolute", unit: "HU" },
    shapes: [
      trap({ x0: 4.123456789, x1: 143, x2: 143, x3: 283, height: 0.75, edge: "sigmoid" }),
      makeShape("rampUp", 0, 1000),
      { kind: "points", pts: [{ x: 0, y: 0 }, { x: 5, y: 1 }] },
    ],
    palette: { bounds: [100, 200], colors: [[255, 0, 0], [0, 255, 0], [0, 0, 255]] },
  };
  it("書き出して読み戻すと同じ（有効数字 6 桁まで）", () => {
    const back = parseUserLut(serializeUserLut(lut));
    expect(back).not.toBeNull();
    expect(back!.name).toBe("骨用");
    expect(back!.rev).toBe(3);
    expect(back!.axis).toEqual({ mode: "absolute", unit: "HU" });
    expect(back!.palette).toEqual(lut.palette);
    expect((back!.shapes[0] as TrapShape).x0).toBeCloseTo(4.12346, 5);
    expect((back!.shapes[0] as TrapShape).edge).toBe("sigmoid");
    expect((back!.shapes[1] as TrapShape).openRight).toBe(true);
    expect(back!.shapes[2]).toEqual(lut.shapes[2]);
    for (let x = -100; x <= 1100; x += 7) expect(profileAt(back!.shapes, x)).toBeCloseTo(profileAt(lut.shapes, x), 4);
  });
  it("相対軸も戻る", () => {
    const rel = toRelative(lut, 0, 1000);
    expect(parseUserLut(serializeUserLut(rel))!.axis).toEqual({ mode: "relative" });
  });
  it("壊れた入力は null（負例）", () => {
    const good = JSON.parse(serializeUserLut(lut));
    const bad = (mut: (o: any) => void) => {
      const o = JSON.parse(JSON.stringify(good));
      mut(o);
      return parseUserLut(JSON.stringify(o));
    };
    expect(bad(() => {})).not.toBeNull(); // 負例の前提: 無加工は通る
    expect(parseUserLut("{")).toBeNull();
    expect(parseUserLut("null")).toBeNull();
    expect(bad((o) => (o.v = 2))).toBeNull();
    expect(bad((o) => (o.id = "ABC!"))).toBeNull();
    expect(bad((o) => (o.n = ""))).toBeNull();
    expect(bad((o) => (o.r = 0))).toBeNull();
    expect(bad((o) => (o.s[0].x = [10, 5, 5, 20]))).toBeNull(); // 順序の逆転
    expect(bad((o) => (o.s[0].h = 1.5))).toBeNull();
    expect(bad((o) => (o.s[2].p = [[0, 0]]))).toBeNull(); // 点が 1 つ
    expect(bad((o) => (o.s[2].p = [[5, 0], [0, 1]]))).toBeNull(); // x が逆順
    expect(bad((o) => (o.c[0] = [300, 0, 0]))).toBeNull();
    expect(bad((o) => (o.c = o.c.slice(1)))).toBeNull(); // 帯の数と境界の数が合わない
    expect(bad((o) => (o.b = [200, 100]))).toBeNull(); // 境界が昇順でない
    expect(bad((o) => (o.s[0].x[1] = null))).toBeNull(); // null（NaN の JSON 表現）
  });
  it("上限（4000 文字）を超える LUT は保存できない（負例）", () => {
    const shapes: Shape[] = Array.from({ length: 32 }, (_, i) => ({
      kind: "points" as const,
      pts: Array.from({ length: 20 }, (_, k) => ({ x: i * 1000 + k * 13.37, y: (k % 7) / 7 })),
    }));
    expect(() => serializeUserLut({ ...lut, shapes })).toThrow(/大きすぎ/);
    expect(serializeUserLut(lut).length).toBeLessThan(MAX_SERIALIZED_CHARS);
  });
  it("既定の LUT は恒等の階調（範囲の端で 0 と 1）", () => {
    const d = defaultLut("既定", -10, 90, { mode: "absolute", unit: "" });
    expect(profileAt(d.shapes, -10)).toBe(0);
    expect(profileAt(d.shapes, 40)).toBeCloseTo(0.5, 12);
    expect(profileAt(d.shapes, 90)).toBe(1);
    expect(d.shapes[0]).toEqual({ kind: "points", pts: [{ x: -10, y: 0 }, { x: 90, y: 1 }] }); // 既定は折れ線（自由点 2 点）
    expect(d.shapes).toHaveLength(1);
  });
});


// ───────── 2026-12-03 追加: グラデーション・スプライン・折れ線化・帯の平行移動 ─────────

const lerpAt = (pts: { x: number; y: number }[], x: number) => {
  if (x <= pts[0].x) return pts[0].y;
  if (x >= pts[pts.length - 1].x) return pts[pts.length - 1].y;
  let i = 1;
  while (pts[i].x < x) i++;
  const a = pts[i - 1];
  const b = pts[i];
  return b.x === a.x ? b.y : a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
};

describe("スプライン（PCHIP）", () => {
  const P = (...v: [number, number][]) => v.map(([x, y]) => ({ x, y }));
  it("手計算の値: x=0,1,2・y=0,0.2,1 で x=0.5 は 0.06（線形なら 0.1）。傾きは [0, 0.32, 1.1]", () => {
    const pts = P([0, 0], [1, 0.2], [2, 1]);
    const m = pchipSlopes(pts);
    expect(m[0]).toBeCloseTo(0, 12);
    expect(m[1]).toBeCloseTo(0.32, 12);
    expect(m[2]).toBeCloseTo(1.1, 12);
    expect(evalShape({ kind: "points", pts, spline: true }, 0.5)).toBeCloseTo(0.06, 12);
    expect(evalShape({ kind: "points", pts }, 0.5)).toBeCloseTo(0.1, 12);
  });
  it("制御点を厳密に通る。両端の外は端の値", () => {
    const pts = P([0, 0.1], [1, 0.9], [3, 0.2], [4, 0.7]);
    const s = { kind: "points" as const, pts, spline: true };
    for (const q of pts) expect(evalShape(s, q.x)).toBeCloseTo(q.y, 12);
    expect(evalShape(s, -5)).toBe(0.1);
    expect(evalShape(s, 9)).toBe(0.7);
  });
  it("単調な点なら曲線も単調で、0〜1 をはみ出さない（急に立ち上がる点列でも）", () => {
    const s = { kind: "points" as const, pts: P([0, 0], [1, 0.02], [2, 0.03], [3, 0.97], [4, 1]), spline: true };
    let prev = -1;
    for (let x = 0; x <= 4; x += 0.01) {
      const y = evalShape(s, x);
      expect(y).toBeGreaterThanOrEqual(prev - 1e-12);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(1);
      prev = y;
    }
  });
  it("2 点のスプラインは線形と同じ", () => {
    const s = { kind: "points" as const, pts: P([0, 0], [10, 1]), spline: true };
    expect(evalShape(s, 2.5)).toBeCloseTo(0.25, 12);
  });
  it("焼いた折れ線（profilePoints）の補間が、スプラインと 0.005 以内で一致する", () => {
    const s = { kind: "points" as const, pts: P([0, 0], [400, 0.2], [800, 1], [1000, 0.3]), spline: true };
    const baked = profilePoints([s], 0, 1000);
    expect(baked.length).toBeGreaterThan(30);
    expect(baked.length).toBeLessThan(400);
    for (let x = 0; x <= 1000; x += 7.3) expect(Math.abs(lerpAt(baked, x) - evalShape(s, x))).toBeLessThan(0.005);
  });
  it("スプラインの印と制御点が、書き出して読み戻せる", () => {
    const l: UserLut = { ...defaultLut("sp", 0, 100, { mode: "absolute", unit: "" }), shapes: [{ kind: "points", pts: P([0, 0], [50, 0.2], [100, 1]), spline: true }] };
    const back = parseUserLut(serializeUserLut(l))!;
    expect(back.shapes[0]).toEqual(l.shapes[0]);
    const lin: UserLut = { ...l, shapes: [{ kind: "points", pts: P([0, 0], [50, 0.2], [100, 1]) }] };
    expect((parseUserLut(serializeUserLut(lin))!.shapes[0] as { spline?: boolean }).spline).toBeUndefined();
  });
});

describe("なめらかな色（各帯の中心に色を置き、中心の間をつなぐ）", () => {
  // 範囲 0〜800、境界 [200, 600]: 帯 0=[0,200]・帯 1=[200,600]・帯 2=[600,800]。中心は 100・400・700
  const lo = 0;
  const hi = 800;
  const sm: BandPalette = { bounds: [200, 600], colors: [[0, 0, 0], [200, 100, 0], [200, 100, 255]], smooth: true };
  it("帯の中心 = 左右の端の中点（両端の帯は範囲の端が外側の端）", () => {
    expect(bandCenters(sm, lo, hi)).toEqual([100, 400, 700]);
    expect(bandCenters({ bounds: [], colors: [[1, 1, 1]] }, 10, 50)).toEqual([30]);
    expect(bandCenters({ bounds: [-5, 999], colors: [[1, 1, 1], [2, 2, 2], [3, 3, 3]] }, 0, 100)).toEqual([0, 50, 100]); // 範囲外の境界は端へ丸める
  });
  it("中心の色は帯の色。中心の間は線形補間。両端の中心より外は一定", () => {
    expect(colorAt(sm, 100, lo, hi)).toEqual([0, 0, 0]);
    expect(colorAt(sm, 400, lo, hi)).toEqual([200, 100, 0]);
    expect(colorAt(sm, 700, lo, hi)).toEqual([200, 100, 255]);
    expect(colorAt(sm, 250, lo, hi)).toEqual([100, 50, 0]); // 100〜400 の中点
    expect(colorAt(sm, 550, lo, hi)).toEqual([200, 100, 128]); // 400〜700 の中点
    expect(colorAt(sm, -50, lo, hi)).toEqual([0, 0, 0]); // 両端の中心より外は一定
    expect(colorAt(sm, 50, lo, hi)).toEqual([0, 0, 0]);
    expect(colorAt(sm, 799, lo, hi)).toEqual([200, 100, 255]);
  });
  it("段のとき（smooth が偽）は帯ごとに一定。範囲を渡さないなめらかは段として扱う", () => {
    const step = setSmooth(sm, false);
    expect(colorAt(step, 150, lo, hi)).toEqual([0, 0, 0]);
    expect(colorAt(step, 250, lo, hi)).toEqual([200, 100, 0]);
    expect(colorAt(sm, 250)).toEqual([200, 100, 0]);
  });
  it("段 ⇄ なめらかの切り替えは、境界・色（つまみ）を変えない（何度往復しても）", () => {
    let p: BandPalette = sm;
    for (let k = 0; k < 5; k++) p = setSmooth(setSmooth(p, false), true);
    expect(p).toEqual(sm);
    expect(setSmooth(sm, false).bounds).toBe(sm.bounds);
    expect(setSmooth(sm, false).colors).toBe(sm.colors);
  });
  it("帯を動かすと中心が動き、色がそれに追従する。分割・削除・境界の移動・色の変更でもなめらかのまま", () => {
    const moved = shiftBand(sm, 1, 100) as BandPalette; // 帯 1 = [200,600] → [300,700]
    expect(moved.smooth).toBe(true);
    expect(bandCenters(moved, lo, hi)).toEqual([150, 500, 750]);
    expect(colorAt(moved, 500, lo, hi)).toEqual([200, 100, 0]); // 中心が動いた先で、その帯の色
    for (const q of [splitBand(sm, 300), removeBand(sm, 1), moveBound(sm, 0, 250), setBandColor(sm, 0, [9, 9, 9])]) expect(q.smooth).toBe(true);
  });
  it("3D の色関数は帯の中心に点を置く（vtk の線形補間と一致）。2D の階調 LUT は 色( 階調 ) の折れ線近似（誤差 < 0.02）", () => {
    const lut: UserLut = { ...defaultLut("g", lo, hi, { mode: "absolute", unit: "" }, sm), shapes: [trap({ x0: 80, x1: 240, x2: 560, x3: 720 })] };
    const c = ctfPoints3D(lut, lo, hi);
    expect(c.filter((_, i) => i % 4 === 0)).toEqual([0, 100, 400, 700, 800]);
    const a = rgbPoints2D(lut, lo, hi);
    const pts = (k: number) => Array.from({ length: a.length / 4 }, (_, i) => ({ x: a[i * 4], y: a[i * 4 + k] }));
    for (let x = 0; x <= hi; x += 1.7) {
      const col = colorAt(sm, profileAt(lut.shapes, x) * hi, lo, hi);
      for (let k = 0; k < 3; k++) expect(Math.abs(lerpAt(pts(k + 1), x / hi) - col[k] / 255)).toBeLessThan(0.02);
    }
  });
  it("Grayscale（恒等の階調）: 本物のグレースケールと全域で一致（誤差は丸めの 1 以内）。両端は黒・白。8 帯のまま", () => {
    const g = grayPalette(0, 1000);
    expect(colorAt(g, 0, 0, 1000)).toEqual([0, 0, 0]);
    expect(colorAt(g, 1000, 0, 1000)).toEqual([255, 255, 255]);
    expect(g.colors).toHaveLength(8);
    expect(g.bounds).toHaveLength(7);
    expect(g.centers![0]).toBe(0);
    expect(g.centers![7]).toBe(1000);
    let worst = 0;
    for (let x = 0; x <= 1000; x += 5) worst = Math.max(worst, Math.abs(colorAt(g, x, 0, 1000)[0] - (x / 1000) * 255));
    expect(worst).toBeLessThanOrEqual(1);
  });
  it("書き出して読み戻せる（smooth の印）。段は印が付かない。壊れた値は null", () => {
    const l: UserLut = { ...defaultLut("sm", 0, 100, { mode: "absolute", unit: "HU" }, grayPalette(0, 100)), id: "abcd1234" };
    const text = serializeUserLut(l);
    expect(JSON.parse(text).sm).toBe(1);
    expect(parseUserLut(text)!.palette).toEqual(l.palette);
    const step = serializeUserLut({ ...l, palette: setSmooth(l.palette, false) });
    expect(JSON.parse(step).sm).toBeUndefined();
    expect(parseUserLut(step)!.palette.smooth).toBeUndefined();
    const bad = (mut: (o: any) => void) => {
      const o = JSON.parse(text);
      mut(o);
      return parseUserLut(JSON.stringify(o));
    };
    expect(bad(() => {})).not.toBeNull();
    expect(bad((o) => (o.c = o.c.slice(1)))).toBeNull();
    expect(bad((o) => (o.b = [200, 100]))).toBeNull();
  });
  it("旧形式（#812 のグラデーションの色の点 `g`）は、点の中間を境界にした、なめらかな帯として読める", () => {
    const l = defaultLut("old", 0, 100, { mode: "absolute", unit: "HU" });
    const o = JSON.parse(serializeUserLut({ ...l, id: "abcd1234" }));
    delete o.b;
    delete o.c;
    o.g = [[0, 0, 0, 0], [50, 100, 100, 100], [100, 255, 255, 255]];
    const p = parseUserLut(JSON.stringify(o))!.palette;
    expect(p.smooth).toBe(true);
    expect(p.bounds).toEqual([25, 75]);
    expect(p.colors).toEqual([[0, 0, 0], [100, 100, 100], [255, 255, 255]]);
    o.g = [[0, 0, 0, 0]];
    expect(parseUserLut(JSON.stringify(o))).toBeNull(); // 1 点は不正
    o.g = [[5, 0, 0, 0], [1, 1, 1, 1]];
    expect(parseUserLut(JSON.stringify(o))).toBeNull(); // 逆順
  });
  it("絶対⇄相対の換算がなめらかの境界にも効き、印は保たれる", () => {
    const l = defaultLut("r", 0, 1000, { mode: "absolute", unit: "HU" }, grayPalette(0, 1000));
    const rel = toRelative(l, 0, 1000);
    expect(rel.palette.smooth).toBe(true);
    expect(rel.palette.bounds[0]).toBeCloseTo(0.09375, 12); // 中心 0 と 0.1875 の中点（両端の中心は範囲の端）
    expect(rel.palette.centers![0]).toBe(0);
    expect(rel.palette.centers![7]).toBe(1);
    expect(previewRange(l)).toEqual([-100, 1100]); // 図形（0〜1000）と境界を含む範囲に 10% の余白
  });
});

describe("帯の平行移動（shiftBand）", () => {
  const p: BandPalette = { bounds: [100, 200, 400], colors: [[1, 1, 1], [2, 2, 2], [3, 3, 3], [4, 4, 4]] };
  it("内側の帯: 両側の境界が同じだけ動き、幅が保たれる。隣の帯が伸び縮みする", () => {
    const q = shiftBand(p, 2, 50); // 帯 2 = [200,400]
    expect(q.bounds).toEqual([100, 250, 450]);
    expect(q.bounds[2] - q.bounds[1]).toBe(p.bounds[2] - p.bounds[1]);
    expect(q.colors).toBe(p.colors);
  });
  it("隣の境界は越えない（幅を保ったまま、動ける所までで止まる）", () => {
    expect(shiftBand(p, 1, 500).bounds).toEqual([300, 400, 400]); // 帯 1 = [100,200]: 右の境界 400 まで（200 動いて止まる）。幅 100 は保つ
    expect(shiftBand(p, 1, -500).bounds).toEqual([-400, -300, 400]); // 左は端の帯（境界が 1 つ）なので、どこまでも動ける
  });
  it("端の帯は境界 1 つだけを動かす（隣を越えない）", () => {
    expect(shiftBand(p, 0, 30).bounds).toEqual([130, 200, 400]);
    expect(shiftBand(p, 0, 500).bounds).toEqual([200, 200, 400]);
    expect(shiftBand(p, 3, -30).bounds).toEqual([100, 200, 370]);
    expect(shiftBand(p, 3, -500).bounds).toEqual([100, 200, 200]);
  });
  it("1 帯だけ・範囲外の添字は何もしない", () => {
    const one: BandPalette = { bounds: [], colors: [[9, 9, 9]] };
    expect(shiftBand(one, 0, 10)).toBe(one);
    expect(shiftBand(p, 9, 10)).toBe(p);
  });
});

describe("flattenShapes（折れ線化）", () => {
  const lo = -1000;
  const hi = 3000;
  const cases: [string, Shape[]][] = [
    ["恒等のランプ（右が上に張り付く）", [identityShape(lo, hi)]],
    ["台形＋三角（交差）", [trap({ x0: 0, x1: 500, x2: 800, x3: 1500, height: 0.7 }), trap({ x0: 600, x1: 900, x2: 900, x3: 1200 })]],
    ["矩形", [makeShape("rectangle", lo, hi)]],
    ["S 字", [makeShape("sigmoidUp", lo, hi)]],
  ];
  for (const [name, shapes] of cases) {
    it(`${name}: 点数が 64 以内で、補間が元の合成と一致する（段差の近傍を除く）`, () => {
      const f = flattenShapes(shapes, lo, hi);
      expect(f.pts.length).toBeLessThanOrEqual(64);
      expect(f.pts.length).toBeGreaterThanOrEqual(2);
      expect(f.pts[0].x).toBe(lo);
      expect(f.pts[f.pts.length - 1].x).toBe(hi);
      for (let x = lo; x <= hi; x += 13.7) {
        const near = Math.abs(profileAt(shapes, x - 0.4) - profileAt(shapes, x + 0.4)) > 0.2; // 垂直の辺の微小幅の中
        if (!near) expect(Math.abs(evalShape(f, x) - profileAt(shapes, x))).toBeLessThan(0.01);
      }
    });
  }
  it("恒等のランプは 2〜3 点に収まる（共線の点は除かれる）", () => {
    expect(flattenShapes([identityShape(0, 100)], 0, 100).pts.length).toBeLessThanOrEqual(3);
  });
  it("図形が無くても 2 点以上の折れ線を返す", () => {
    expect(flattenShapes([], 0, 100).pts.length).toBeGreaterThanOrEqual(2);
  });
  it("折れ線の先頭の点を下げると、元の図形では下がらなかった所が下がる（張り付き対策の前提）", () => {
    const f = flattenShapes([identityShape(0, 100)], 0, 100);
    const last = f.pts.length - 1;
    const lowered = { ...f, pts: f.pts.map((p, i) => (i === last ? { x: p.x, y: 0 } : p)) };
    expect(evalShape(lowered, 100)).toBe(0);
    expect(evalShape(identityShape(0, 100), 100)).toBe(1);
  });
});

describe("defaultLut の色", () => {
  it("色を渡すとそれになり、省略すると白の 1 帯", () => {
    expect(defaultLut("a", 0, 10, { mode: "relative" }, grayPalette(0, 10)).palette.smooth).toBe(true);
    expect(defaultLut("a", 0, 10, { mode: "relative" }).palette).toEqual({ bounds: [], colors: [[255, 255, 255]] });
  });
});

describe("ctfPointsTone（3D の VR 以外: 階調で輝度を変換してから色を引く）", () => {
  const lo = -1000;
  const hi = 3000;
  const lut: UserLut = {
    ...defaultLut("t", lo, hi, { mode: "absolute", unit: "HU" }, { bounds: [1000], colors: [[0, 0, 255], [255, 0, 0]] }),
    shapes: [trap({ x0: 500, x1: 500, x2: 1500, x3: 1500 })], // 矩形（500〜1500 で 1、他は 0）
  };
  it("x は絶対値で昇順、2D の rgbPoints2D と同じ色", () => {
    const a = ctfPointsTone(lut, lo, hi);
    const b = rgbPoints2D(lut, lo, hi);
    expect(a.length).toBe(b.length);
    expect(a[0]).toBe(lo);
    expect(a[a.length - 4]).toBeCloseTo(hi, 6);
    for (let i = 0; i < a.length; i += 4) {
      expect(a[i]).toBeCloseTo(lo + b[i] * (hi - lo), 6);
      expect([a[i + 1], a[i + 2], a[i + 3]]).toEqual([b[i + 1], b[i + 2], b[i + 3]]);
      if (i >= 4) expect(a[i]).toBeGreaterThan(a[i - 4]);
    }
  });
  it("手計算: 階調 0（範囲外）は最初の帯の色（青）、階調 1（範囲内）は最後の帯の色（赤）", () => {
    const a = ctfPointsTone(lut, lo, hi);
    const at = (x: number, k: number) => {
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i < a.length; i += 4) pts.push({ x: a[i], y: a[i + k] });
      return lerpAt(pts, x);
    };
    expect([at(0, 1), at(0, 2), at(0, 3)]).toEqual([0, 0, 1]); // 範囲外 → 青
    expect([at(1000, 1), at(1000, 2), at(1000, 3)]).toEqual([1, 0, 0]); // 範囲内 → 赤
    expect(at(2500, 3)).toBe(1); // 範囲外 → 青
  });
});

describe("図形のはめ込み（fitShapeIntoCurve）", () => {
  const lo = 0;
  const hi = 1000;
  const ramp: PointsShape = { kind: "points", pts: [{ x: 0, y: 0 }, { x: 1000, y: 1 }] }; // 曲線 y = x/1000
  const tri = trap({ x0: 200, x1: 400, x2: 400, x3: 600 });
  const val = (c: PointsShape, x: number) => evalShape(c, x);
  it("区間の extent: 台形は [x0,x3]、右が開いた図形は右端が範囲の端、左が開いた図形は左端が範囲の端", () => {
    expect(shapeExtent(tri, lo, hi)).toEqual([200, 600]);
    expect(shapeExtent(makeShape("rampUp", lo, hi), lo, hi)[1]).toBe(hi);
    expect(shapeExtent(makeShape("rampDown", lo, hi), lo, hi)[0]).toBe(lo);
    expect(shapeExtent(trap({ x0: -500, x1: 0, x2: 0, x3: 5000 }), lo, hi)).toEqual([0, 1000]); // 範囲へ丸める
  });
  it("区間の中は図形の値、外は曲線の値のまま（手計算）", () => {
    const r = fitShapeIntoCurve(ramp, tri, lo, hi);
    expect(r.kind).toBe("points");
    expect(r.pts.length).toBeLessThanOrEqual(64);
    expect(val(r, 100)).toBeCloseTo(0.1, 6); // 区間の外（左）= 曲線
    expect(val(r, 700)).toBeCloseTo(0.7, 6); // 区間の外（右）= 曲線
    expect(val(r, 900)).toBeCloseTo(0.9, 6);
    expect(val(r, 300)).toBeCloseTo(0.5, 3); // 三角の斜面の中点
    expect(val(r, 400)).toBeCloseTo(1, 6); // 山頂（曲線なら 0.4）
    expect(val(r, 500)).toBeCloseTo(0.5, 3);
    expect(val(r, 200)).toBeCloseTo(0, 3); // 足（曲線なら 0.2）= 区間の端に段差
    expect(val(r, 600)).toBeCloseTo(0, 3);
    expect(val(r, 199.9)).toBeCloseTo(0.1999, 2); // 段差のすぐ外は曲線の値
    expect(val(r, 600.1)).toBeCloseTo(0.6001, 2);
  });
  it("元の曲線は変えない（新しい折れ線を返す）。区間が空なら同じ曲線", () => {
    const before = JSON.stringify(ramp);
    fitShapeIntoCurve(ramp, tri, lo, hi);
    expect(JSON.stringify(ramp)).toBe(before);
    expect(fitShapeIntoCurve(ramp, trap({ x0: 500, x1: 500, x2: 500, x3: 500 }), lo, hi)).toBe(ramp);
  });
  it("開いた図形: 立ち上がり型は右端まで、立ち下がり型は左端から置き換わる", () => {
    const up = fitShapeIntoCurve(ramp, trap({ x0: 300, x1: 500, x2: 500, x3: 500, openRight: true }), lo, hi);
    expect(val(up, 400)).toBeCloseTo(0.5, 3);
    expect(val(up, 900)).toBeCloseTo(1, 6); // 曲線なら 0.9
    expect(val(up, 100)).toBeCloseTo(0.1, 6);
    const down = fitShapeIntoCurve(ramp, trap({ x0: 300, x1: 300, x2: 300, x3: 500, openLeft: true }), lo, hi);
    expect(val(down, 100)).toBeCloseTo(1, 6); // 曲線なら 0.1
    expect(val(down, 400)).toBeCloseTo(0.5, 3);
    expect(val(down, 700)).toBeCloseTo(0.7, 6);
  });
  it("全範囲に高さ 0 の矩形をはめ込むと、曲線は全部 0。続けて [L,U] に高さ 1 をはめ込むと、その区間だけ 1", () => {
    const zero = fitShapeIntoCurve(ramp, trap({ x0: 0, x1: 0, x2: 1000, x3: 1000, height: 0 }), lo, hi);
    for (let x = 0; x <= 1000; x += 37) expect(val(zero, x)).toBeCloseTo(0, 6);
    const rect = fitShapeIntoCurve(zero, trap({ x0: 300, x1: 300, x2: 700, x3: 700, height: 1 }), lo, hi);
    expect(val(rect, 299)).toBeCloseTo(0, 6);
    expect(val(rect, 300)).toBeCloseTo(1, 6);
    expect(val(rect, 700)).toBeCloseTo(1, 6);
    expect(val(rect, 701)).toBeCloseTo(0, 6);
    expect(val(rect, 500)).toBe(1);
  });
  it("2 回はめ込める（別の区間）。先のはめ込みは残る", () => {
    const one = fitShapeIntoCurve(ramp, tri, lo, hi);
    const two = fitShapeIntoCurve(one, trap({ x0: 800, x1: 800, x2: 900, x3: 900, height: 0.2 }), lo, hi);
    expect(val(two, 400)).toBeCloseTo(1, 6);
    expect(val(two, 850)).toBeCloseTo(0.2, 6);
    expect(val(two, 100)).toBeCloseTo(0.1, 6);
  });
  it("スプラインの曲線: 区間の外は元のスプラインの値のまま（0.01 以内）。結果はスプラインではなく標本化した折れ線", () => {
    const spl: PointsShape = { kind: "points", pts: [{ x: 0, y: 0 }, { x: 500, y: 0.2 }, { x: 1000, y: 1 }], spline: true };
    const r = fitShapeIntoCurve(spl, trap({ x0: 400, x1: 400, x2: 600, x3: 600, height: 0.9 }), lo, hi);
    expect(r.spline).toBeUndefined();
    for (const x of [50, 150, 250, 350, 700, 800, 950]) expect(Math.abs(val(r, x) - evalShape(spl, x))).toBeLessThan(0.01);
    expect(val(r, 500)).toBeCloseTo(0.9, 6);
  });
  it("点数が 64 を超えない（細かい S 字をはめ込んでも）", () => {
    const r = fitShapeIntoCurve(ramp, makeShape("sigmoidUp", lo, hi), lo, hi);
    expect(r.pts.length).toBeLessThanOrEqual(64);
  });
});

describe("normalizeToPolyline（エディタは常に 1 本の折れ線）", () => {
  it("複数図形・台形の LUT は、合成と一致する 1 本の折れ線になる。折れ線 1 本ならそのまま", () => {
    const l: UserLut = {
      ...defaultLut("n", 0, 1000, { mode: "absolute", unit: "HU" }),
      shapes: [trap({ x0: 0, x1: 300, x2: 300, x3: 600, height: 0.7 }), trap({ x0: 500, x1: 700, x2: 800, x3: 1000 })],
    };
    const n = normalizeToPolyline(l, 0, 1000);
    expect(n.shapes).toHaveLength(1);
    expect(n.shapes[0].kind).toBe("points");
    for (let x = 0; x <= 1000; x += 13.7) {
      const near = Math.abs(profileAt(l.shapes, x - 0.4) - profileAt(l.shapes, x + 0.4)) > 0.2;
      if (!near) expect(Math.abs(profileAt(n.shapes, x) - profileAt(l.shapes, x))).toBeLessThan(0.01);
    }
    const d = defaultLut("d", 0, 10, { mode: "relative" });
    expect(normalizeToPolyline(d, 0, 10)).toBe(d);
  });
});

describe("色の中心の位置を直接持つ（centers）", () => {
  const lo = 0;
  const hi = 1000;
  // 不均等な 3 点: 100（黒）・200（赤）・900（白）。境界は中点 [150, 550]
  const base: BandPalette = {
    bounds: [150, 550],
    colors: [[0, 0, 0], [255, 0, 0], [255, 255, 255]],
    smooth: true,
    centers: [100, 200, 900],
  };
  it("色は中心の位置で決まる（帯の中点ではない）。中心の外側は一定", () => {
    expect(centersOf(base, lo, hi)).toEqual([100, 200, 900]);
    expect(colorAt(base, 100, lo, hi)).toEqual([0, 0, 0]);
    expect(colorAt(base, 200, lo, hi)).toEqual([255, 0, 0]);
    expect(colorAt(base, 150, lo, hi)).toEqual([128, 0, 0]); // 100〜200 の中点
    expect(colorAt(base, 550, lo, hi)).toEqual([255, 128, 128]); // 200〜900 の中点
    expect(colorAt(base, 50, lo, hi)).toEqual([0, 0, 0]);
    expect(colorAt(base, 990, lo, hi)).toEqual([255, 255, 255]);
    // 中心を持たなければ、帯の中点（[0,150]→75、[150,550]→350、[550,1000]→775）
    expect(centersOf(autoCenters(base), lo, hi)).toEqual([75, 350, 775]);
  });
  it("3D の色関数は中心の位置に点を置く", () => {
    const lut: UserLut = { ...defaultLut("c", lo, hi, { mode: "absolute", unit: "" }, base) };
    expect(ctfPoints3D(lut, lo, hi).filter((_, i) => i % 4 === 0)).toEqual([0, 100, 200, 900, 1000]);
  });
  it("中心の移動: 境界は変えず、中心は自分の帯の中に収まる。色は変わらない", () => {
    // base: bounds [150, 550]、centers [100, 200, 900]（帯 1 は 150〜550）
    const m = moveCenter(base, 1, 400, lo, hi);
    expect(m.centers).toEqual([100, 400, 900]);
    expect(m.bounds).toEqual([150, 550]);
    expect(m.colors).toBe(base.colors);
    expect(moveCenter(base, 1, 5000, lo, hi).centers).toEqual([100, 550, 900]);
    expect(moveCenter(base, 1, -5000, lo, hi).centers).toEqual([100, 150, 900]);
    expect(moveCenter(base, 0, -5000, lo, hi).centers).toEqual([-5000, 200, 900]); // 端の帯の外側は制限なし
  });
  it("中心を持たない帯で▲を動かすと、いまの帯の中心から始まり、中心を持つ形になる", () => {
    const plain: BandPalette = { bounds: [500], colors: [[0, 0, 0], [255, 255, 255]], smooth: true };
    const m = moveCenter(plain, 0, 100, lo, hi); // 帯 0 の中心は 250 → 100
    expect(m.centers).toEqual([100, 750]);
    expect(m.bounds).toEqual([500]);
  });
  it("境界を動かす: 隣の 2 帯の中心が、帯の中の相対位置を保って追従する。範囲外の中心は動かない", () => {
    // 帯 0 = [0,150]（中心 100 → 相対 2/3）、帯 1 = [150,550]（中心 200 → 相対 0.125）。境界 150 → 250
    const m = moveBound(base, 0, 250, lo, hi);
    expect(m.bounds).toEqual([250, 550]);
    expect(m.centers![0]).toBeCloseTo((2 / 3) * 250, 9);
    expect(m.centers![1]).toBeCloseTo(250 + 0.125 * 300, 9);
    expect(m.centers![2]).toBe(900);
    expect(m.colors).toBe(base.colors);
    // 範囲外の中心（-3024 側）は、外側の縁（=中心）と一緒なので動かない
    const out: BandPalette = { bounds: [-1000, 500], colors: [[0, 0, 0], [255, 0, 0], [255, 255, 255]], smooth: true, centers: [-3024, 100, 3071] };
    const o = moveBound(out, 0, -500, -1024, 3000);
    expect(o.centers![0]).toBe(-3024);
    expect(o.centers![2]).toBe(3071);
    expect(o.centers![1]).toBeGreaterThan(-500);
    expect(o.centers![1]).toBeLessThan(500);
  });
  it("帯の平行移動: 中心も幅を保って動く（両隣の帯の中心は追従）。順序は保たれる", () => {
    const m = shiftBand(base, 1, 100, lo, hi); // 境界 [150,550] → [250,650]
    expect(m.bounds).toEqual([250, 650]);
    const c = m.centers!;
    for (let k = 1; k < c.length; k++) expect(c[k]).toBeGreaterThanOrEqual(c[k - 1]);
    expect(c[1]).toBeGreaterThan(200);
  });
  it("帯を割る: 見え方が変わらない（中心を持つ色）。色の点が 1 つ増える", () => {
    const sp = splitBand(base, 700, lo, hi); // 帯 2 [550,1000]・中心 900 を、700 で割る
    expect(sp.colors).toHaveLength(4);
    expect(sp.centers).toHaveLength(4);
    expect(sp.centers![2]).toBe(625); // 左半分 [550,700] の中点
    for (const x of [-10, 50, 100, 150, 200, 400, 560, 625, 700, 800, 900, 990]) expect(colorAt(sp, x, lo, hi)).toEqual(colorAt(base, x, lo, hi));
    const sp2 = splitBand(base, 300, lo, hi); // 帯 1 [150,550]・中心 200 ≦ 300 → 右半分 [300,550] の中点 425 に足す
    expect(sp2.centers).toEqual([100, 200, 425, 900]);
    for (const x of [100, 150, 200, 300, 425, 500, 800]) expect(colorAt(sp2, x, lo, hi)).toEqual(colorAt(base, x, lo, hi));
  });
  it("帯の削除: 中心も同じ番号が消える", () => {
    const r = removeBand(base, 1);
    expect(r.colors).toHaveLength(2);
    expect(r.centers).toEqual([100, 900]);
  });
  it("帯の方式の操作は、中心を持たない色では従来と同じ結果（中心を持たないまま）", () => {
    const plain: BandPalette = { bounds: [200, 600], colors: [[0, 0, 0], [255, 0, 0], [255, 255, 255]], smooth: true };
    for (const q of [moveBound(plain, 0, 300), shiftBand(plain, 1, 10), splitBand(plain, 300), removeBand(plain, 1)]) expect(q.centers).toBeUndefined();
    expect(moveBound(plain, 0, 300).bounds).toEqual([300, 600]);
    expect(setSmooth(setSmooth(base, false), true).centers).toEqual([100, 200, 900]);
    expect(setBandColor(base, 0, [9, 9, 9]).centers).toEqual([100, 200, 900]);
    expect(autoCenters(base).centers).toBeUndefined();
  });
  it("書き出して読み戻せる。長さ違い・降順は null（負例）", () => {
    const l: UserLut = { ...defaultLut("c", lo, hi, { mode: "absolute", unit: "" }, base), id: "abcd1234" };
    const text = serializeUserLut(l);
    expect(parseUserLut(text)!.palette.centers).toEqual([100, 200, 900]);
    const bad = (mut: (o: any) => void) => {
      const o = JSON.parse(text);
      mut(o);
      return parseUserLut(JSON.stringify(o));
    };
    expect(bad(() => {})).not.toBeNull();
    expect(bad((o) => (o.ce = [100, 200]))).toBeNull();
    expect(bad((o) => (o.ce = [300, 200, 900]))).toBeNull();
    expect(bad((o) => (o.ce = [100, null, 900]))).toBeNull();
  });
  it("絶対⇄相対の換算が中心にも効く", () => {
    const l: UserLut = { ...defaultLut("c", lo, hi, { mode: "absolute", unit: "HU" }, base) };
    const rel = toRelative(l, 0, 1000);
    expect(rel.palette.centers).toEqual([0.1, 0.2, 0.9]);
  });
});

describe("表示中の窓をトーンカーブの初期値にする（windowCurveLut）", () => {
  const ax = { mode: "absolute", unit: "HU" } as const;
  const pal = grayPalette(-1024, 3071);
  const pts = (l: UserLut) => (l.shapes[0] as PointsShape).pts;
  it("CT の窓 W400 / L40（−160〜240）を範囲 −1024〜3071 に当てる: 4 点。窓の中で 0→1 の直線、外は 0 と 1", () => {
    const l = windowCurveLut("w", -1024, 3071, ax, pal, { lo: -160, hi: 240 });
    expect(pts(l)).toEqual([{ x: -1024, y: 0 }, { x: -160, y: 0 }, { x: 240, y: 1 }, { x: 3071, y: 1 }]);
    expect(profileAt(l.shapes, 40)).toBeCloseTo(0.5, 9); // 窓の中心
    expect(profileAt(l.shapes, -500)).toBe(0);
    expect(profileAt(l.shapes, 1500)).toBe(1);
  });
  it("窓が範囲と同じなら、従来の恒等（2 点）", () => {
    const l = windowCurveLut("w", 0, 100, ax, pal, { lo: 0, hi: 100 });
    expect(pts(l)).toEqual([{ x: 0, y: 0 }, { x: 100, y: 1 }]);
  });
  it("窓が範囲からはみ出すとき: 範囲に切り、端の高さは窓の途中の値（XA: 範囲 0〜744・窓 0〜1023 → 右端 744/1023）", () => {
    const l = windowCurveLut("w", 0, 744, ax, pal, { lo: 0, hi: 1023 });
    expect(pts(l)).toHaveLength(2);
    expect(pts(l)[1].y).toBeCloseTo(744 / 1023, 9);
    const r = windowCurveLut("w", 100, 200, ax, pal, { lo: 50, hi: 250 }); // 窓が範囲を覆う
    expect(pts(r)[0].y).toBeCloseTo(0.25, 9);
    expect(pts(r)[1].y).toBeCloseTo(0.75, 9);
  });
  it("窓が範囲の外・無い・不正（幅 0 以下・非有限）: 恒等のまま（負例）", () => {
    for (const w of [null, undefined, { lo: 5, hi: 5 }, { lo: 9, hi: 3 }, { lo: NaN, hi: 1 }]) {
      expect(pts(windowCurveLut("w", 0, 100, ax, pal, w as never))).toEqual([{ x: 0, y: 0 }, { x: 100, y: 1 }]);
    }
    // 窓が範囲の完全に上（全部 0）
    const above = windowCurveLut("w", 0, 100, ax, pal, { lo: 500, hi: 600 });
    expect(pts(above).every((p) => p.y === 0)).toBe(true);
  });
  it("Grayscale で、窓のカーブを当てた 2D の色（rgbPoints2D）が、窓の表示（線形の窓）と一致する", () => {
    const l = windowCurveLut("w", -1024, 3071, ax, pal, { lo: -160, hi: 240 });
    const rgb = rgbPoints2D(l, -1024, 3071);
    const at = (x: number) => {
      const t = (x + 1024) / (3071 + 1024);
      let i = 0;
      while (i < rgb.length - 4 && rgb[i + 4] < t) i += 4;
      const j = Math.min(i + 4, rgb.length - 4);
      const f = rgb[j] > rgb[i] ? (t - rgb[i]) / (rgb[j] - rgb[i]) : 0;
      return (rgb[i + 1] + (rgb[j + 1] - rgb[i + 1]) * f) * 255;
    };
    for (const x of [-500, -160, -60, 40, 140, 240, 1000]) {
      const want = Math.min(255, Math.max(0, ((x + 160) / 400) * 255));
      expect(Math.abs(at(x) - want)).toBeLessThan(2.5);
    }
  });
});

describe("reverseRgbPoints（MONOCHROME1 の反転表示）", () => {
  it("x を 1−x にして並べ直す。端の色が入れ替わる。2 回で元に戻る", () => {
    const p = [0, 0, 0, 0, 0.25, 1, 0, 0, 1, 1, 1, 1];
    const r = reverseRgbPoints(p);
    expect(r).toEqual([0, 1, 1, 1, 0.75, 1, 0, 0, 1, 0, 0, 0]);
    expect(reverseRgbPoints(r)).toEqual(p);
    for (let i = 4; i < r.length; i += 4) expect(r[i]).toBeGreaterThan(r[i - 4]); // x は昇順のまま
  });
  it("恒等の Grayscale を反転すると、低い値が白・高い値が黒（MONOCHROME1 の見え方）", () => {
    const g: number[] = [];
    for (let i = 0; i < 256; i++) g.push(i / 255, i / 255, i / 255, i / 255);
    const r = reverseRgbPoints(g);
    expect(r[1]).toBe(1);
    expect(r[r.length - 3]).toBe(0);
  });
});

describe("作成した範囲（range）と、単位が違う LUT の適用", () => {
  const abs = (unit: string) => ({ mode: "absolute", unit }) as const;
  const gray = (lo: number, hi: number) => defaultLut("g", lo, hi, abs("HU"), grayPalette(lo, hi));
  const lastColor = (a: number[]) => a[a.length - 3]; // 最後の点の R（0〜1）
  const colorAtX = (a: number[], t: number) => {
    let i = 0;
    while (i < a.length - 4 && a[i + 4] < t) i += 4;
    const j = Math.min(i + 4, a.length - 4);
    const f = a[j] > a[i] ? (t - a[i]) / (a[j] - a[i]) : 0;
    return a[i + 1] + (a[j + 1] - a[i + 1]) * f;
  };
  it("defaultLut: 絶対値は範囲を持ち、相対値は持たない", () => {
    expect(gray(0, 1000).range).toEqual([0, 1000]);
    expect(defaultLut("r", 0, 1, { mode: "relative" }, grayPalette(0, 1)).range).toBeUndefined();
  });
  it("作成した範囲と同じ範囲に当てるときは、従来（適用先の範囲）と全く同じ（回帰）", () => {
    const l = gray(0, 1000);
    const legacy: UserLut = { ...l, range: undefined };
    expect(rgbPoints2D(l, 0, 1000)).toEqual(rgbPoints2D(legacy, 0, 1000));
  });
  it("別の範囲に当てると、色帯は作成した範囲の全域を使う（MR の 0〜393 に、CT の 0〜1000 の灰色: 上端が白）。範囲を持たない古い LUT は従来どおり", () => {
    const l = gray(0, 1000);
    // 階調の x は絶対値: 恒等（0〜1000）のカーブで、値 393 の階調は 0.393。色帯は作成範囲 0〜1000 → 灰色 0.393
    const a = rgbPoints2D(l, 0, 393);
    expect(lastColor(a)).toBeCloseTo(0.393, 2);
    expect(colorAtX(a, 0.5)).toBeCloseTo(0.1965, 2); // 値 196.5 → 階調 0.1965
    // 範囲を持たない古い LUT: 色帯の位置 = 適用先の下限 + 階調 × 幅 = 0.393 × 393 = 154.4 → 灰色 0.154（色帯の一部しか使わない）
    const legacy = rgbPoints2D({ ...l, range: undefined }, 0, 393);
    expect(lastColor(legacy)).toBeCloseTo(0.154, 2);
    // 矩形（値 100〜200 だけ階調 1）: 旧: 帯の中は適用先の上端 = 白、外は適用先の下端 = 黒 → 同じ。コントラストが消える例は、色帯が作成範囲の中央にあるときの下限
    const shifted = defaultLut("s", -2048, 1303, abs("HU"), grayPalette(-2048, 1303));
    const rect: UserLut = { ...shifted, shapes: [{ kind: "points", pts: [{ x: -2048, y: 0 }, { x: -160, y: 0 }, { x: -160, y: 1 }, { x: 240, y: 1 }, { x: 240, y: 0 }, { x: 1303, y: 0 }] }] };
    const full = rgbPoints2D(rect, 0, 393); // 作成範囲を使う
    const old = rgbPoints2D({ ...rect, range: undefined }, 0, 393); // 適用先の範囲で引く（古い動き）
    const rOf = (a: number[], x: number) => colorAtX(a, x / 393) * 255;
    expect(rOf(full, 100)).toBeGreaterThan(250); // 値 100（帯の中）→ 階調 1 → 白
    expect(rOf(full, 300)).toBeLessThan(5); // 値 300（帯の外）→ 階調 0 → 黒（コントラスト全域）
    expect(rOf(old, 300)).toBeGreaterThan(100); // 古い動き: 帯の外でも、色帯の途中の灰色（コントラスト不足）
  });
  it("sameUnit: 空と raw は同じ。大文字小文字は問わない。違う単位は違う", () => {
    expect(sameUnit("", "raw")).toBe(true);
    expect(sameUnit(undefined, "")).toBe(true);
    expect(sameUnit("HU", "hu")).toBe(true);
    expect(sameUnit("HU", "BQML")).toBe(false);
    expect(sameUnit("HU", "")).toBe(false);
  });
  it("resolveForTarget: 相対値は範囲へ伸ばす。単位が同じ絶対値はそのまま。単位が違う絶対値は相対値として範囲へ伸ばす", () => {
    const rel = defaultLut("r", 0, 1, { mode: "relative" }, grayPalette(0, 1));
    const r1 = resolveForTarget(rel, 0, 393, "");
    expect(r1.converted).toBe(false);
    expect(r1.lut.axis).toEqual({ mode: "absolute", unit: "" });
    expect(r1.lut.range).toEqual([0, 393]);
    const hu = defaultLut("a", -2048, 1303, abs("HU"), grayPalette(-2048, 1303));
    const r2 = resolveForTarget(hu, -500, 3000, "HU"); // 単位が同じ → そのまま（値の帯が当たる）
    expect(r2.converted).toBe(false);
    expect((r2.lut.shapes[0] as PointsShape).pts[0].x).toBe(-2048);
    const r3 = resolveForTarget(hu, 0, 393, ""); // HU → 単位なし（MR）→ 相対値として
    expect(r3.converted).toBe(true);
    expect(r3.lut.axis).toEqual({ mode: "absolute", unit: "" });
    expect(r3.lut.range).toEqual([0, 393]);
    const pts = (r3.lut.shapes[0] as PointsShape).pts;
    expect(pts[0].x).toBeCloseTo(0, 9);
    expect(pts[pts.length - 1].x).toBeCloseTo(393, 9);
    // 点の途中: HU の 0 → 割合 2048/3351 → 393 の 0.611
    const mid = resolveForTarget({ ...hu, shapes: [{ kind: "points", pts: [{ x: -2048, y: 0 }, { x: 0, y: 0.5 }, { x: 1303, y: 1 }] }] }, 0, 393, "BQML");
    expect((mid.lut.shapes[0] as PointsShape).pts[1].x).toBeCloseTo((2048 / 3351) * 393, 6);
  });
  it("lutSourceRange: 保存した範囲。無い古い LUT はカーブの端", () => {
    const l = defaultLut("a", 10, 90, abs("HU"));
    expect(lutSourceRange(l)).toEqual([10, 90]);
    expect(lutSourceRange({ ...l, range: undefined })).toEqual([10, 90]);
  });
  it("書き出して読み戻せる（rg）。相対値は持たない。不正な範囲は捨てる（負例）", () => {
    const l: UserLut = { ...defaultLut("a", -2048, 1303, abs("HU"), grayPalette(-2048, 1303)), id: "abcd1234" };
    const text = serializeUserLut(l);
    expect(JSON.parse(text).rg).toEqual([-2048, 1303]);
    expect(parseUserLut(text)!.range).toEqual([-2048, 1303]);
    const relText = serializeUserLut(toRelative(l, -2048, 1303));
    expect(JSON.parse(relText).rg).toBeUndefined();
    expect(parseUserLut(relText)!.range).toBeUndefined();
    for (const bad of [[5, 5], [9, 3], [null, 1], "x", [1]]) {
      const o = JSON.parse(text);
      o.rg = bad;
      const p = parseUserLut(JSON.stringify(o));
      expect(p).not.toBeNull();
      expect(p!.range).toBeUndefined(); // 古い LUT と同じ動きに落ちる
    }
    const legacy = JSON.parse(text);
    delete legacy.rg;
    expect(parseUserLut(JSON.stringify(legacy))!.range).toBeUndefined();
  });
  it("toLutData（スケールバー）も作成した範囲で色を引く", () => {
    const l = gray(0, 1000);
    expect(Math.abs(toLutData(l, 0, 393).r[255] - 100)).toBeLessThanOrEqual(1); // 0.393 × 255
    expect(Math.abs(toLutData({ ...l, range: undefined }, 0, 393).r[255] - 39)).toBeLessThanOrEqual(1); // 古い LUT: 0.154 × 255
  });
});

describe("MONOCHROME1: 出力の白黒を反転する（rgbPoints2D の invert）", () => {
  const ax = { mode: "absolute", unit: "" } as const;
  const at = (a: number[], t: number): number => {
    let i = 0;
    while (i < a.length - 4 && a[i + 4] < t) i += 4;
    const j = Math.min(i + 4, a.length - 4);
    const f = a[j] > a[i] ? (t - a[i]) / (a[j] - a[i]) : 0;
    return a[i + 1] + (a[j + 1] - a[i + 1]) * f;
  };
  const rect = (a: number, b: number): UserLut => ({
    ...defaultLut("r", 0, 1000, ax, grayPalette(0, 1000)),
    shapes: [{ kind: "points", pts: [{ x: 0, y: 0 }, { x: a, y: 0 }, { x: a, y: 1 }, { x: b, y: 1 }, { x: b, y: 0 }, { x: 1000, y: 0 }] }],
  });
  it("恒等のカーブ＋Grayscale: 従来の「x を反転」（reverseRgbPoints）と同じ（組み込み LUT の経路と見え方がそろう）", () => {
    const l = defaultLut("i", 0, 1000, ax, grayPalette(0, 1000));
    const inv = rgbPoints2D(l, 0, 1000, { invert: true });
    const rev = reverseRgbPoints(rgbPoints2D(l, 0, 1000));
    for (const t of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) expect(Math.abs(at(inv, t) - at(rev, t))).toBeLessThan(0.01);
    expect(at(inv, 0)).toBeCloseTo(1, 2); // 低い値が白
    expect(at(inv, 1)).toBeCloseTo(0, 2);
  });
  it("非対称な帯 [100,300]: 帯の位置は x のまま（0.1〜0.3 で切り替わる）。出力だけが反転する（帯は黒・外は白）", () => {
    const l = rect(100, 300);
    const n = rgbPoints2D(l, 0, 1000);
    const v = rgbPoints2D(l, 0, 1000, { invert: true });
    expect(at(n, 0.2)).toBeCloseTo(1, 2); // 通常: 帯は白
    expect(at(n, 0.5)).toBeCloseTo(0, 2);
    expect(at(v, 0.2)).toBeCloseTo(0, 2); // MONOCHROME1: 帯は黒（値の位置は同じ）
    expect(at(v, 0.5)).toBeCloseTo(1, 2); // 帯の外は白
    expect(at(v, 0.8)).toBeCloseTo(1, 2);
    // 負例: x を反転する旧方式なら、帯が 0.7〜0.9 に出てしまう（0.2 は帯の外になる）
    const old = reverseRgbPoints(n);
    expect(at(old, 0.2)).toBeCloseTo(0, 2); // 帯の位置は旧方式でも黒…
    expect(at(old, 0.8)).toBeCloseTo(1, 2); // …だが帯は 0.8（反対側）で白になっていた
  });
  it("表示中の窓のカーブ（窓の位置 0.4〜0.6）: 反転しても、窓の位置は変わらない", () => {
    const l = windowCurveLut("w", 0, 1000, ax, grayPalette(0, 1000), { lo: 400, hi: 600 });
    const n = rgbPoints2D(l, 0, 1000);
    const v = rgbPoints2D(l, 0, 1000, { invert: true });
    for (const t of [0.2, 0.4, 0.45, 0.5, 0.55, 0.6, 0.8]) expect(Math.abs(at(n, t) + at(v, t) - 1)).toBeLessThan(0.01); // 通常 + 反転 = 1（出力だけが反転）
  });
});


describe("paintInterval（区間の色を塗る）", () => {
  const LO = -1000;
  const HI = 3000;
  const red: [number, number, number] = [255, 0, 0];
  const white: [number, number, number] = [255, 255, 255];
  const step = { bounds: [0, 1000], colors: [[10, 10, 10], [20, 200, 20], [30, 30, 250]] as [number, number, number][] };
  const smooth = { ...step, smooth: true };
  const at = (p: Parameters<typeof paintInterval>[0], x: number) => colorAt(p, x, LO, HI);
  const outsideSame = (before: typeof step, after: Parameters<typeof paintInterval>[0], ranges: [number, number][]) => {
    for (let x = LO; x <= HI; x += 3) {
      if (ranges.some(([a, b]) => x >= a - 5 && x <= b + 5)) continue;
      const [e, g] = [at(before, x), at(after, x)];
      e.forEach((v, k) => expect(Math.abs(v - g[k]), `x=${x}`).toBeLessThanOrEqual(1));
    }
  };

  for (const [label, base] of [["段", step], ["なめらか", smooth]] as const) {
    it(`${label}: 中は指定の色、外は元のまま。2 区間を順に置くと両方残る`, () => {
      const a = paintInterval(base, 100, 300, red, LO, HI)!;
      for (const x of [100, 200, 299]) expect(at(a, x)).toEqual(red);
      outsideSame(base, a, [[100, 300]]);
      const b = paintInterval(a, 1500, 2500, white, LO, HI)!;
      expect(at(b, 200)).toEqual(red);
      expect(at(b, 2000)).toEqual(white);
      outsideSame(base, b, [[100, 300], [1500, 2500]]);
      // 保存して読み戻しても同じ
      const back = parseUserLut(serializeUserLut({ id: "abcd1234", name: "x", rev: 1, axis: { mode: "absolute", unit: "HU" }, shapes: [], palette: b }))!;
      for (let x = LO; x <= HI; x += 7) at(b, x).forEach((v, k) => expect(Math.abs(v - at(back.palette, x)[k])).toBeLessThanOrEqual(2));
    });

    it(`${label}: 範囲の端まで・全域`, () => {
      expect(at(paintInterval(base, LO, 0, red, LO, HI)!, LO)).toEqual(red);
      expect(at(paintInterval(base, 2000, HI, red, LO, HI)!, HI)).toEqual(red);
      const all = paintInterval(base, LO, HI, red, LO, HI)!;
      for (const x of [LO, 500, HI]) expect(at(all, x)).toEqual(red);
    });
  }

  it("帯の上限を超えるときは null", () => {
    const bounds = Array.from({ length: 63 }, (_, i) => i * 10);
    const full = { bounds, colors: Array.from({ length: 64 }, () => red) };
    expect(paintInterval(full, 2000, 2500, white, LO, HI)).toBeNull();
    expect(paintInterval({ ...full, smooth: true }, 2000, 2500, white, LO, HI)).toBeNull();
  });
});
