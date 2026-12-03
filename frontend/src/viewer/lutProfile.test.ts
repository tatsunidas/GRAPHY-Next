import { describe, expect, it } from "vitest";
import {
  PRESET_KINDS,
  addStop,
  bandsFromLut,
  flattenShapes,
  grayGradient,
  isGradient,
  moveStop,
  pchipSlopes,
  removeStop,
  setStopColor,
  shiftBand,
  toBands,
  toGradient,
  type BandPalette,
  type GradientPalette,
  type Palette,
  MAX_SERIALIZED_CHARS,
  colorAt,
  ctfPoints3D,
  defaultLut,
  evalShape,
  fallWidth,
  identityShape,
  makeShape,
  moveBound,
  otfPoints3D,
  paletteFromLut,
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
  it("Lower を Upper より右へは動かせない（逆転しない）", () => {
    const s = setShapeLower(trap(), 999) as TrapShape;
    expect(s.x0).toBe(300);
    expect(s.x0).toBeLessThanOrEqual(s.x3);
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
  it("256 段の LUT から n 帯を作る", () => {
    const lut = {
      r: Array.from({ length: 256 }, (_, i) => i),
      g: Array.from({ length: 256 }, () => 0),
      b: Array.from({ length: 256 }, () => 255),
    };
    const p = bandsFromLut(lut, 0, 1600, 16);
    expect(p.colors.length).toBe(16);
    expect(p.bounds.length).toBe(15);
    expect(p.bounds[0]).toBe(100);
    expect(p.colors[15][0]).toBeGreaterThan(p.colors[0][0]);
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
    const gray = defaultLut("g", 0, 1000, { mode: "absolute", unit: "" }, grayGradient(0, 1000));
    const g = rgbPoints2D(gray, 0, 1000);
    for (let i = 0; i < g.length; i += 4) {
      expect(g[i + 1]).toBeCloseTo(g[i], 2);
      expect(g[i + 2]).toBeCloseTo(g[i], 2);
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
    expect(d.shapes[0]).toEqual(identityShape(-10, 90));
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

describe("グラデーションの色", () => {
  const g: GradientPalette = { mode: "gradient", stops: [{ x: 0, color: [0, 0, 0] }, { x: 100, color: [200, 100, 0] }, { x: 200, color: [200, 100, 255] }] };
  it("停止点の間を線形補間し、両端の外は端の色", () => {
    expect(colorAt(g, -50)).toEqual([0, 0, 0]);
    expect(colorAt(g, 50)).toEqual([100, 50, 0]);
    expect(colorAt(g, 150)).toEqual([200, 100, 128]);
    expect(colorAt(g, 999)).toEqual([200, 100, 255]);
  });
  it("Grayscale の LUT は 2 点（黒→白）のグラデーションになる。Jet 風の折れ線は 32 点以内で、各成分の誤差が小さい", () => {
    const ramp = Array.from({ length: 256 }, (_, i) => i);
    const gray = paletteFromLut({ r: ramp, g: ramp, b: ramp }, -1000, 3000);
    expect(isGradient(gray)).toBe(true);
    expect(gray.stops.length).toBe(2);
    expect(gray.stops[0]).toEqual({ x: -1000, color: [0, 0, 0] });
    expect(gray.stops[1]).toEqual({ x: 3000, color: [255, 255, 255] });
    // 青→シアン→緑→黄→赤（Jet 風）
    const tri = (i: number, c: number) => Math.round(255 * Math.max(0, Math.min(1, 1.5 - Math.abs(4 * (i / 255) - c))));
    const jet = { r: ramp.map((i) => tri(i, 3)), g: ramp.map((i) => tri(i, 2)), b: ramp.map((i) => tri(i, 1)) };
    const p = paletteFromLut(jet, 0, 255);
    expect(p.stops.length).toBeGreaterThan(4);
    expect(p.stops.length).toBeLessThanOrEqual(32);
    for (let i = 0; i < 256; i++) {
      const c = colorAt(p, i);
      expect(Math.abs(c[0] - jet.r[i])).toBeLessThanOrEqual(4);
      expect(Math.abs(c[1] - jet.g[i])).toBeLessThanOrEqual(4);
      expect(Math.abs(c[2] - jet.b[i])).toBeLessThanOrEqual(4);
    }
  });
  it("3D の色関数は停止点どおり、2D の階調 LUT は 色( 階調 ) の折れ線近似（誤差 < 0.02）", () => {
    const lut: UserLut = { ...defaultLut("g", 0, 200, { mode: "absolute", unit: "" }, g), shapes: [trap({ x0: 20, x1: 60, x2: 140, x3: 180 })] };
    const c = ctfPoints3D(lut, 0, 200);
    expect(c.filter((_, i) => i % 4 === 0)).toEqual([0, 100, 200]);
    const a = rgbPoints2D(lut, 0, 200);
    const pts = (k: number) => Array.from({ length: a.length / 4 }, (_, i) => ({ x: a[i * 4], y: a[i * 4 + k] }));
    for (let x = 0; x <= 200; x += 1.7) {
      const col = colorAt(g, profileAt(lut.shapes, x) * 200);
      for (let k = 0; k < 3; k++) expect(Math.abs(lerpAt(pts(k + 1), x / 200) - col[k] / 255)).toBeLessThan(0.02);
    }
  });
  it("停止点の追加・移動・色・削除（2 点は残す）。移動は両隣を越えない", () => {
    let p = grayGradient(0, 100);
    p = addStop(p, 50);
    expect(p.stops.map((q) => q.x)).toEqual([0, 50, 100]);
    expect(p.stops[1].color).toEqual([128, 128, 128]); // 追加した所の色は、その位置の色
    expect(moveStop(p, 1, 500).stops[1].x).toBe(100);
    expect(moveStop(p, 1, -500).stops[1].x).toBe(0);
    expect(setStopColor(p, 1, [1, 2, 3]).stops[1].color).toEqual([1, 2, 3]);
    p = removeStop(removeStop(p, 1), 0);
    expect(p.stops.length).toBe(2); // 2 点より減らない
  });
  it("帯 → グラデーション: 帯ごとに色の点が 1 つ（帯の中央）。重なった点の組にならない。帯の中央の色は保たれる", () => {
    const bands: BandPalette = { bounds: [100], colors: [[255, 0, 0], [0, 0, 255]] };
    const gr = toGradient(bands, 0, 200);
    expect(gr.stops.map((q) => q.x)).toEqual([50, 150]);
    expect(colorAt(gr, 50)).toEqual([255, 0, 0]);
    expect(colorAt(gr, 150)).toEqual([0, 0, 255]);
    expect(colorAt(gr, 100)).toEqual([128, 0, 128]); // 切れ目は混ざる
    // 16 帯 → 16 点。点どうしの間隔が帯の幅（広がっていて、ほぼ重ならない）
    const g16 = toBands(grayGradient(0, 1600), 0, 1600, 16);
    const s16 = toGradient(g16, 0, 1600).stops;
    expect(s16.length).toBe(16);
    for (let i = 1; i < s16.length; i++) expect(s16[i].x - s16[i - 1].x).toBeCloseTo(100, 9);
    // 帯 → グラデーション → 帯 → グラデーションを繰り返しても、点が増えない
    let cur: Palette = g16;
    for (let k = 0; k < 4; k++) cur = toBands(toGradient(cur, 0, 1600), 0, 1600, 16);
    expect(toGradient(cur, 0, 1600).stops.length).toBe(16);
    expect(toGradient({ bounds: [], colors: [[9, 9, 9]] }, 0, 10).stops.length).toBe(2); // 1 帯だけでも 2 点以上
    const back = toBands(grayGradient(0, 160), 0, 160, 16);
    expect(back.colors.length).toBe(16);
    expect(back.colors[0][0]).toBeLessThan(back.colors[15][0]);
    expect(toBands(bands, 0, 200)).toBe(bands);
    expect(toGradient(gr, 0, 200)).toBe(gr);
  });
  it("書き出して読み戻せる。壊れたグラデーションは null（負例）", () => {
    const l: UserLut = { ...defaultLut("gr", 0, 100, { mode: "absolute", unit: "HU" }, grayGradient(0, 100)), id: "abcd1234" };
    const text = serializeUserLut(l);
    expect(JSON.parse(text).b).toBeUndefined();
    expect(parseUserLut(text)!.palette).toEqual(l.palette);
    const bad = (mut: (o: any) => void) => {
      const o = JSON.parse(text);
      mut(o);
      return parseUserLut(JSON.stringify(o));
    };
    expect(bad(() => {})).not.toBeNull();
    expect(bad((o) => (o.g = [[0, 0, 0, 0]]))).toBeNull(); // 1 点
    expect(bad((o) => (o.g = [[5, 0, 0, 0], [1, 1, 1, 1]]))).toBeNull(); // x が逆順
    expect(bad((o) => (o.g[0][1] = 300))).toBeNull(); // 色が範囲外
    expect(bad((o) => (o.g = Array.from({ length: 33 }, (_, i) => [i, 0, 0, 0])))).toBeNull(); // 多すぎる
  });
  it("絶対⇄相対の換算がグラデーションの停止点にも効く", () => {
    const l = defaultLut("r", 0, 1000, { mode: "absolute", unit: "HU" }, grayGradient(0, 1000));
    const rel = toRelative(l, 0, 1000);
    expect((rel.palette as GradientPalette).stops.map((q) => q.x)).toEqual([0, 1]);
    expect(previewRange(l)).toEqual([-100, 1100]);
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
    expect((defaultLut("a", 0, 10, { mode: "relative" }, grayGradient(0, 10)).palette as Palette).mode).toBe("gradient");
    expect(defaultLut("a", 0, 10, { mode: "relative" }).palette).toEqual({ bounds: [], colors: [[255, 255, 255]] });
  });
});
