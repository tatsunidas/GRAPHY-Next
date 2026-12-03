import { describe, expect, it } from "vitest";
import {
  PRESET_KINDS,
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
    const p = paletteFromLut(lut, 0, 1600, 16);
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
  it("2D: 先頭が 0・末尾が 1 で厳密に増加し、各頂点の色 = 帯の色 × プロファイル / 255", () => {
    const a = rgbPoints2D(lut, -1000, 1000);
    expect(a.length % 4).toBe(0);
    expect(a[0]).toBe(0);
    expect(a[a.length - 4]).toBe(1);
    for (let i = 4; i < a.length; i += 4) expect(a[i]).toBeGreaterThan(a[i - 4]);
    for (let i = 0; i < a.length; i += 4) {
      const x = -1000 + a[i] * 2000;
      const t = profileAt(lut.shapes, x);
      const c = colorAt(lut.palette, x);
      expect(a[i + 1]).toBeCloseTo((c[0] * t) / 255, 9);
      expect(a[i + 2]).toBeCloseTo((c[1] * t) / 255, 9);
      expect(a[i + 3]).toBeCloseTo((c[2] * t) / 255, 9);
    }
  });
  it("2D: 山頂（143）で色が最大、窓の外では 0（黒）", () => {
    const a = rgbPoints2D(lut, -1000, 1000);
    const at = (x: number) => {
      const t = (x + 1000) / 2000;
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i < a.length; i += 4) pts.push({ x: a[i], y: a[i + 2] }); // G 成分（100 以上で緑）
      return interp(pts, t);
    };
    expect(at(143)).toBeCloseTo(1, 4);
    expect(at(-500)).toBe(0);
    expect(at(900)).toBe(0);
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
  it("256 段に焼く", () => {
    const d = toLutData(lut, -1000, 1000);
    expect(d.r.length).toBe(256);
    expect(d.r[0]).toBe(0);
    expect(Math.max(...d.r, ...d.g)).toBeGreaterThan(200);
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
    expect(rel.palette.bounds[0]).toBeCloseTo(0.5, 12);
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
