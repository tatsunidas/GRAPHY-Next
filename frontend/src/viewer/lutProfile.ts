// LUT の「プロファイル」（階調カーブ／不透明度カーブ）と色帯のモデル。DOM・Cornerstone・vtk に依存しない純関数。
//
// - 横軸は校正輝度（pixelCalibration 経由の値）。絶対値（単位つき）か、適用先の最小〜最大を 0〜1 とする相対値で持つ。
// - プロファイルは「図形」の最大値の合成（0〜1）。台形の一般形（三角・立ち上がり・谷・矩形など）と自由点の 2 種。
// - 色帯は境界で区切った連続帯（最初の色は −∞ 側、最後の色は +∞ 側へ延びる）。
// - 2D では 色帯 × プロファイル を階調として使い、3D ではプロファイルを不透明度、色帯を色として使う。

export type Edge = "linear" | "sigmoid";
export type RGB = [number, number, number];

export interface TrapShape {
  kind: "trap";
  /** x0 ≤ x1 ≤ x2 ≤ x3。x0→x1 が立ち上がり、x2→x3 が降下。x0==x1 や x2==x3 は垂直の辺。 */
  x0: number;
  x1: number;
  x2: number;
  x3: number;
  /** 0〜1 */
  height: number;
  edge: Edge;
  /** true なら 1−f（谷） */
  invert: boolean;
  /** 立ち上がりが無く、x2 より左はずっと高さを保つ（立ち下がり型）。x0=x1=x2 に正規化される。 */
  openLeft: boolean;
  /** 降下が無く、x1 より右はずっと高さを保つ（立ち上がり型）。x2=x3=x1 に正規化される。 */
  openRight: boolean;
}

export interface PointsShape {
  kind: "points";
  /** x 昇順・2 点以上。両端の外側は端の値を保つ。 */
  pts: { x: number; y: number }[];
}

export type Shape = TrapShape | PointsShape;

export interface Palette {
  /** 昇順の境界。colors.length === bounds.length + 1。境界の値ちょうどは上側の帯に属する。 */
  bounds: number[];
  colors: RGB[];
}

export type LutAxis = { mode: "absolute"; unit: string } | { mode: "relative" };

export interface UserLut {
  id: string;
  name: string;
  /** 保存のたびに増やす。2D の colormap 名に入れて、同名の古い登録を掴まないようにする。 */
  rev: number;
  axis: LutAxis;
  shapes: Shape[];
  palette: Palette;
}

export const PRESET_KINDS = [
  "triangle",
  "trapezoid",
  "rampUp",
  "rampDown",
  "valley",
  "sigmoidUp",
  "sigmoidDown",
  "rectangle",
] as const;
export type PresetKind = (typeof PRESET_KINDS)[number];

export const MAX_SERIALIZED_CHARS = 4000; // 設定 API の 1 キーの上限（Setting.setting_value length=4000）
const MAX_SHAPES = 32;
const MAX_POINTS = 64;
const MAX_BANDS = 64;
const SIGMOID_STEPS = 16;

// ───────── 評価 ─────────

function edgeFn(t: number, kind: Edge): number {
  return kind === "sigmoid" ? t * t * (3 - 2 * t) : t;
}

export function evalShape(s: Shape, x: number): number {
  if (s.kind === "points") {
    const p = s.pts;
    if (x <= p[0].x) return p[0].y;
    if (x >= p[p.length - 1].x) return p[p.length - 1].y;
    let i = 1;
    while (p[i].x < x) i++;
    const a = p[i - 1];
    const b = p[i];
    return b.x === a.x ? b.y : a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
  }
  const rise = s.openLeft ? 1 : x >= s.x1 ? 1 : x <= s.x0 ? 0 : edgeFn((x - s.x0) / (s.x1 - s.x0), s.edge);
  const fall = s.openRight ? 1 : x <= s.x2 ? 1 : x >= s.x3 ? 0 : 1 - edgeFn((x - s.x2) / (s.x3 - s.x2), s.edge);
  const f = rise * fall;
  return s.height * (s.invert ? 1 - f : f);
}

/** 図形の最大値の合成。図形が 1 つも無ければ 0。 */
export function profileAt(shapes: Shape[], x: number): number {
  let m = 0;
  for (const s of shapes) m = Math.max(m, evalShape(s, x));
  return m;
}

export function colorAt(p: Palette, x: number): RGB {
  let i = 0;
  while (i < p.bounds.length && p.bounds[i] <= x) i++;
  return p.colors[i];
}

// ───────── 図形の生成・操作 ─────────

const normTrap = (s: TrapShape): TrapShape => {
  const t = { ...s };
  if (t.openLeft) t.x0 = t.x1 = t.x2;
  if (t.openRight) t.x2 = t.x3 = t.x1;
  return t;
};

/** 範囲 [lo,hi] の中央付近に、見やすい大きさのプリセット図形を作る。 */
export function makeShape(kind: PresetKind, lo: number, hi: number): TrapShape {
  const span = hi - lo;
  const c = lo + span * 0.5;
  const w = span * 0.2;
  const base: TrapShape = {
    kind: "trap",
    x0: c - w,
    x1: c,
    x2: c,
    x3: c + w,
    height: 1,
    edge: "linear",
    invert: false,
    openLeft: false,
    openRight: false,
  };
  switch (kind) {
    case "triangle":
      return base;
    case "trapezoid":
      return { ...base, x1: c - w / 2, x2: c + w / 2 };
    case "valley":
      return { ...base, invert: true };
    case "rampUp":
      return normTrap({ ...base, x0: c - w / 2, x1: c + w / 2, openRight: true });
    case "sigmoidUp":
      return normTrap({ ...base, x0: c - w / 2, x1: c + w / 2, openRight: true, edge: "sigmoid" });
    case "rampDown":
      return normTrap({ ...base, x2: c - w / 2, x3: c + w / 2, openLeft: true });
    case "sigmoidDown":
      return normTrap({ ...base, x2: c - w / 2, x3: c + w / 2, openLeft: true, edge: "sigmoid" });
    case "rectangle":
      return { ...base, x0: c - w, x1: c - w, x2: c + w, x3: c + w };
  }
}

/** 既定の階調: 範囲全体を線形に立ち上げる（恒等の階調）。 */
export function identityShape(lo: number, hi: number): TrapShape {
  return normTrap({
    kind: "trap",
    x0: lo,
    x1: hi,
    x2: hi,
    x3: hi,
    height: 1,
    edge: "linear",
    invert: false,
    openLeft: false,
    openRight: true,
  });
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

export function shapeHeight(s: Shape): number {
  return s.kind === "trap" ? s.height : Math.max(...s.pts.map((p) => p.y));
}

export function setShapeHeight(s: Shape, h: number): Shape {
  const nh = clamp01(h);
  if (s.kind === "trap") return { ...s, height: nh };
  const m = shapeHeight(s);
  if (m <= 0) return s;
  return { ...s, pts: s.pts.map((p) => ({ x: p.x, y: clamp01((p.y * nh) / m) })) };
}

export function translateShape(s: Shape, dx: number): Shape {
  if (s.kind === "points") return { ...s, pts: s.pts.map((p) => ({ x: p.x + dx, y: p.y })) };
  return { ...s, x0: s.x0 + dx, x1: s.x1 + dx, x2: s.x2 + dx, x3: s.x3 + dx };
}

/** 左の足（下限）。台形は x0、自由点は先頭の x。 */
export const shapeLower = (s: Shape): number => (s.kind === "trap" ? s.x0 : s.pts[0].x);
/** 右の足（上限）。台形は x3、自由点は末尾の x。 */
export const shapeUpper = (s: Shape): number => (s.kind === "trap" ? s.x3 : s.pts[s.pts.length - 1].x);
/** 中心 = 下限と上限の中点。 */
export const shapeLevel = (s: Shape): number => (shapeLower(s) + shapeUpper(s)) / 2;

export function setShapeLevel(s: Shape, level: number): Shape {
  return translateShape(s, level - shapeLevel(s));
}

/** 左の足を動かす。上限は固定し、中の点は比例して寄せる。 */
export function setShapeLower(s: Shape, v: number): Shape {
  const up = shapeUpper(s);
  const lo = shapeLower(s);
  const nv = Math.min(v, up);
  const k = up - lo > 0 ? (up - nv) / (up - lo) : 1;
  const m = (x: number) => up - (up - x) * k;
  if (s.kind === "points") return { ...s, pts: s.pts.map((p, i) => ({ x: i === 0 ? nv : m(p.x), y: p.y })) };
  return normTrap({ ...s, x0: nv, x1: m(s.x1), x2: m(s.x2) });
}

/** 右の足を動かす。下限は固定し、中の点は比例して寄せる。 */
export function setShapeUpper(s: Shape, v: number): Shape {
  const lo = shapeLower(s);
  const up = shapeUpper(s);
  const nv = Math.max(v, lo);
  const k = up - lo > 0 ? (nv - lo) / (up - lo) : 1;
  const m = (x: number) => lo + (x - lo) * k;
  if (s.kind === "points") {
    const last = s.pts.length - 1;
    return { ...s, pts: s.pts.map((p, i) => ({ x: i === last ? nv : m(p.x), y: p.y })) };
  }
  return normTrap({ ...s, x1: m(s.x1), x2: m(s.x2), x3: nv });
}

// 自由点の「立ち上がり」= 山頂（最初の最大）の手前で、最後に 0 だった点（足）から山頂まで。
const peakFirst = (p: { y: number }[]): number => {
  const m = Math.max(...p.map((q) => q.y));
  return p.findIndex((q) => q.y === m);
};
const peakLast = (p: { y: number }[]): number => {
  const m = Math.max(...p.map((q) => q.y));
  let k = 0;
  p.forEach((q, i) => {
    if (q.y === m) k = i;
  });
  return k;
};
const riseFoot = (p: { y: number }[], peak: number): number => {
  let f = 0;
  for (let i = 0; i < peak; i++) if (p[i].y <= 0) f = i;
  return f;
};
const fallFoot = (p: { y: number }[], peak: number): number => {
  for (let i = peak + 1; i < p.length; i++) if (p[i].y <= 0) return i;
  return p.length - 1;
};

export function riseWidth(s: Shape): number {
  if (s.kind === "trap") return s.openLeft ? 0 : s.x1 - s.x0;
  const pk = peakFirst(s.pts);
  return s.pts[pk].x - s.pts[riseFoot(s.pts, pk)].x;
}

export function fallWidth(s: Shape): number {
  if (s.kind === "trap") return s.openRight ? 0 : s.x3 - s.x2;
  const pk = peakLast(s.pts);
  return s.pts[fallFoot(s.pts, pk)].x - s.pts[pk].x;
}

/** 立ち上がりの幅（広いほど緩やか）。山の位置（x1）は動かさず、足（x0）を動かす。 */
export function setRiseWidth(s: Shape, w: number): Shape {
  const nw = Math.max(0, w);
  if (s.kind === "trap") return s.openLeft ? s : { ...s, x0: s.x1 - nw };
  const pk = peakFirst(s.pts);
  const f = riseFoot(s.pts, pk);
  const cur = s.pts[pk].x - s.pts[f].x;
  if (cur <= 0) return s;
  const px = s.pts[pk].x;
  return { ...s, pts: s.pts.map((p, i) => (i <= f ? { x: px - ((px - p.x) * nw) / cur, y: p.y } : p)) };
}

/** 降下の幅（広いほど緩やか）。山の位置（x2）は動かさず、足（x3）を動かす。 */
export function setFallWidth(s: Shape, w: number): Shape {
  const nw = Math.max(0, w);
  if (s.kind === "trap") return s.openRight ? s : { ...s, x3: s.x2 + nw };
  const pk = peakLast(s.pts);
  const g = fallFoot(s.pts, pk);
  const cur = s.pts[g].x - s.pts[pk].x;
  if (cur <= 0) return s;
  const px = s.pts[pk].x;
  return { ...s, pts: s.pts.map((p, i) => (i >= g ? { x: px + ((p.x - px) * nw) / cur, y: p.y } : p)) };
}

// ───────── サンプル点（折れ線）の生成 ─────────

function breakpoints(s: Shape): number[] {
  if (s.kind === "points") return s.pts.map((p) => p.x);
  const xs: number[] = [];
  const add = (a: number, b: number) => {
    xs.push(a, b);
    if (s.edge === "sigmoid" && b > a) for (let i = 1; i < SIGMOID_STEPS; i++) xs.push(a + ((b - a) * i) / SIGMOID_STEPS);
  };
  if (!s.openLeft) add(s.x0, s.x1);
  if (!s.openRight) add(s.x2, s.x3);
  if (s.openLeft) xs.push(s.x2);
  if (s.openRight) xs.push(s.x1);
  return xs;
}

/** 区間 [a,b] の内側では各図形が直線とみなせる前提で、図形どうしの交点（最大値の折れ目）を返す。 */
function crossings(shapes: Shape[], a: number, b: number): number[] {
  if (shapes.length < 2 || !(b > a)) return [];
  const m = b - a;
  const p1 = a + m * 0.25;
  const p2 = a + m * 0.75;
  const lines = shapes.map((s) => {
    const y1 = evalShape(s, p1);
    const y2 = evalShape(s, p2);
    const slope = (y2 - y1) / (p2 - p1);
    return { slope, y1 };
  });
  const out: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const ds = lines[i].slope - lines[j].slope;
      if (Math.abs(ds) < 1e-12) continue;
      const x = p1 + (lines[j].y1 - lines[i].y1) / ds;
      if (x > a && x < b) out.push(x);
    }
  }
  return out;
}

function uniqSorted(xs: number[]): number[] {
  const s = [...xs].sort((p, q) => p - q);
  return s.filter((v, i) => i === 0 || v > s[i - 1]);
}

/** 垂直の辺を 1 点の段差にしないための微小幅（値域の 1e-5）。 */
const epsOf = (lo: number, hi: number): number => (hi - lo) * 1e-5;

/** [lo,hi] を覆う、プロファイルの折れ線の頂点（x 昇順・厳密に増加）。 */
export function profilePoints(shapes: Shape[], lo: number, hi: number): { x: number; y: number }[] {
  const eps = epsOf(lo, hi);
  const bps = uniqSorted([lo, hi, ...shapes.flatMap(breakpoints).filter((x) => x > lo && x < hi)]);
  const xs: number[] = [];
  for (const b of bps) {
    xs.push(b);
    if (b - eps > lo) xs.push(b - eps);
    if (b + eps < hi) xs.push(b + eps);
  }
  for (let i = 1; i < bps.length; i++) xs.push(...crossings(shapes, bps[i - 1] + eps, bps[i] - eps));
  return uniqSorted(xs)
    .filter((x) => x >= lo && x <= hi)
    .map((x) => ({ x, y: profileAt(shapes, x) }));
}

/** 色帯と図形の頂点を合わせた、2D の階調 LUT の頂点（x は 0〜1 に正規化）。色は帯の色 × プロファイル。 */
export function rgbPoints2D(lut: UserLut, lo: number, hi: number): number[] {
  const eps = epsOf(lo, hi);
  const prof = profilePoints(lut.shapes, lo, hi).map((p) => p.x);
  const edges = lut.palette.bounds.flatMap((b) => [b - eps, b]).filter((x) => x > lo && x < hi);
  const out: number[] = [];
  for (const x of uniqSorted([...prof, ...edges])) {
    const t = profileAt(lut.shapes, x);
    const c = colorAt(lut.palette, x);
    out.push((x - lo) / (hi - lo), (c[0] * t) / 255, (c[1] * t) / 255, (c[2] * t) / 255);
  }
  return out;
}

/** 3D の色関数の頂点 [x, r, g, b]（0〜1）。色帯だけで、プロファイルは含めない。 */
export function ctfPoints3D(lut: UserLut, lo: number, hi: number): number[] {
  const eps = epsOf(lo, hi);
  const xs = uniqSorted([lo, hi, ...lut.palette.bounds.flatMap((b) => [b - eps, b]).filter((x) => x > lo && x < hi)]);
  return xs.flatMap((x) => {
    const c = colorAt(lut.palette, x);
    return [x, c[0] / 255, c[1] / 255, c[2] / 255];
  });
}

/** 3D の不透明度関数の頂点 [x, y]。 */
export function otfPoints3D(lut: UserLut, lo: number, hi: number): number[] {
  return profilePoints(lut.shapes, lo, hi).flatMap((p) => [p.x, p.y]);
}

export interface BakedLut {
  name: string;
  r: number[];
  g: number[];
  b: number[];
}

/** 256 段に焼く（フュージョン・プラグイン向けの LutData 互換）。色は帯の色 × プロファイル。 */
export function toLutData(lut: UserLut, lo: number, hi: number): BakedLut {
  const r: number[] = [];
  const g: number[] = [];
  const b: number[] = [];
  for (let i = 0; i < 256; i++) {
    const x = lo + ((hi - lo) * i) / 255;
    const t = profileAt(lut.shapes, x);
    const c = colorAt(lut.palette, x);
    r.push(Math.round(c[0] * t));
    g.push(Math.round(c[1] * t));
    b.push(Math.round(c[2] * t));
  }
  return { name: lut.name, r, g, b };
}

// ───────── 色帯の操作 ─────────

export const WHITE_PALETTE: Palette = { bounds: [], colors: [[255, 255, 255]] };

/** 既存の 256 段 LUT から、等幅の n 帯（帯の中央の色）を作る。不可逆（滑らかな色は階段になる）。 */
export function paletteFromLut(lut: { r: number[]; g: number[]; b: number[] }, lo: number, hi: number, n = 16): Palette {
  const colors: RGB[] = [];
  const bounds: number[] = [];
  for (let i = 0; i < n; i++) {
    const idx = Math.min(255, Math.round(((i + 0.5) / n) * 255));
    colors.push([lut.r[idx], lut.g[idx], lut.b[idx]]);
    if (i > 0) bounds.push(lo + ((hi - lo) * i) / n);
  }
  return { bounds, colors };
}

/** x で帯を 2 つに分ける（分けた右側は元の帯と同じ色）。既存の境界と同じ位置なら何もしない。 */
export function splitBand(p: Palette, x: number): Palette {
  if (p.bounds.includes(x) || p.bounds.length + 1 >= MAX_BANDS) return p;
  let i = 0;
  while (i < p.bounds.length && p.bounds[i] < x) i++;
  const bounds = [...p.bounds];
  const colors = [...p.colors];
  bounds.splice(i, 0, x);
  colors.splice(i, 0, p.colors[i]);
  return { bounds, colors };
}

/** i 番目の帯を消す（境界を 1 つ減らし、隣の帯が広がる）。最後の 1 帯は消さない。 */
export function removeBand(p: Palette, i: number): Palette {
  if (p.colors.length <= 1 || i < 0 || i >= p.colors.length) return p;
  const bounds = [...p.bounds];
  const colors = [...p.colors];
  bounds.splice(i === 0 ? 0 : i - 1, 1);
  colors.splice(i, 1);
  return { bounds, colors };
}

/** i 番目の境界を動かす（両隣を越えない）。 */
export function moveBound(p: Palette, i: number, x: number): Palette {
  if (i < 0 || i >= p.bounds.length) return p;
  const lo = i > 0 ? p.bounds[i - 1] : -Infinity;
  const hi = i < p.bounds.length - 1 ? p.bounds[i + 1] : Infinity;
  const bounds = [...p.bounds];
  bounds[i] = Math.min(hi, Math.max(lo, x));
  return { bounds, colors: p.colors };
}

export function setBandColor(p: Palette, i: number, c: RGB): Palette {
  if (i < 0 || i >= p.colors.length) return p;
  const colors = [...p.colors];
  colors[i] = c;
  return { bounds: p.bounds, colors };
}

// ───────── 軸の換算（絶対値 ⇄ 相対値） ─────────

/** 一覧のプレビュー用の範囲。相対値は 0〜1、絶対値は図形と色帯の境界を含む範囲（両端に 10% の余白）。 */
export function previewRange(lut: UserLut): [number, number] {
  if (lut.axis.mode === "relative") return [0, 1];
  const xs: number[] = [...lut.palette.bounds];
  for (const s of lut.shapes) xs.push(...(s.kind === "points" ? s.pts.map((p) => p.x) : [s.x0, s.x1, s.x2, s.x3]));
  if (xs.length === 0) return [0, 1];
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  if (!(hi > lo)) return [lo, lo + 1];
  const pad = (hi - lo) * 0.1;
  return [lo - pad, hi + pad];
}

const mapShapeX = (s: Shape, f: (x: number) => number): Shape =>
  s.kind === "points"
    ? { ...s, pts: s.pts.map((p) => ({ x: f(p.x), y: p.y })) }
    : { ...s, x0: f(s.x0), x1: f(s.x1), x2: f(s.x2), x3: f(s.x3) };

function mapX(lut: UserLut, axis: LutAxis, f: (x: number) => number): UserLut {
  return {
    ...lut,
    axis,
    shapes: lut.shapes.map((s) => mapShapeX(s, f)),
    palette: { bounds: lut.palette.bounds.map(f), colors: lut.palette.colors },
  };
}

/** 適用先の [lo,hi] に合わせた絶対値の LUT にする（相対値なら lo〜hi へ伸ばす。絶対値ならそのまま）。 */
export function resolveAbsolute(lut: UserLut, lo: number, hi: number, unit: string): UserLut {
  if (lut.axis.mode === "absolute") return lut;
  return mapX(lut, { mode: "absolute", unit }, (x) => lo + x * (hi - lo));
}

/** 絶対値の LUT を、[lo,hi] を 0〜1 とする相対値にする。 */
export function toRelative(lut: UserLut, lo: number, hi: number): UserLut {
  if (lut.axis.mode === "relative") return lut;
  return mapX(lut, { mode: "relative" }, (x) => (x - lo) / (hi - lo));
}

// ───────── 新規・直列化 ─────────

export function newLutId(): string {
  return Date.now().toString(36) + Math.floor(Math.random() * 36 ** 3).toString(36).padStart(3, "0");
}

/** 既定の LUT: 白の 1 帯 × 範囲全体を恒等に立ち上げるプロファイル。 */
export function defaultLut(name: string, lo: number, hi: number, axis: LutAxis): UserLut {
  return { id: newLutId(), name, rev: 1, axis, shapes: [identityShape(lo, hi)], palette: WHITE_PALETTE };
}

const r6 = (v: number): number => Number(v.toPrecision(6));

function compactShape(s: Shape): unknown {
  if (s.kind === "points") return { k: "p", p: s.pts.map((q) => [r6(q.x), r6(q.y)]) };
  return {
    k: "t",
    x: [r6(s.x0), r6(s.x1), r6(s.x2), r6(s.x3)],
    h: r6(s.height),
    ...(s.edge === "sigmoid" ? { e: 1 } : {}),
    ...(s.invert ? { v: 1 } : {}),
    ...(s.openLeft ? { ol: 1 } : {}),
    ...(s.openRight ? { or: 1 } : {}),
  };
}

export function serializeUserLut(lut: UserLut): string {
  const o = {
    v: 1,
    id: lut.id,
    n: lut.name,
    r: lut.rev,
    a: lut.axis.mode === "absolute" ? { u: lut.axis.unit } : {},
    s: lut.shapes.map(compactShape),
    b: lut.palette.bounds.map(r6),
    c: lut.palette.colors,
  };
  const text = JSON.stringify(o);
  if (text.length > MAX_SERIALIZED_CHARS) {
    throw new Error(`LUT が大きすぎて保存できません（${text.length} 文字 > ${MAX_SERIALIZED_CHARS}）`);
  }
  return text;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const inUnit = (v: unknown): v is number => isNum(v) && v >= 0 && v <= 1;
const isRgb = (v: unknown): v is RGB =>
  Array.isArray(v) && v.length === 3 && v.every((c) => isNum(c) && Number.isInteger(c) && c >= 0 && c <= 255);

function parseShape(o: unknown): Shape | null {
  if (typeof o !== "object" || o === null) return null;
  const s = o as Record<string, unknown>;
  if (s.k === "p") {
    const p = s.p;
    if (!Array.isArray(p) || p.length < 2 || p.length > MAX_POINTS) return null;
    const pts: { x: number; y: number }[] = [];
    for (const q of p) {
      if (!Array.isArray(q) || q.length !== 2 || !isNum(q[0]) || !inUnit(q[1])) return null;
      if (pts.length > 0 && q[0] < pts[pts.length - 1].x) return null;
      pts.push({ x: q[0], y: q[1] });
    }
    return { kind: "points", pts };
  }
  if (s.k === "t") {
    const x = s.x;
    if (!Array.isArray(x) || x.length !== 4 || !x.every(isNum)) return null;
    if (!(x[0] <= x[1] && x[1] <= x[2] && x[2] <= x[3])) return null;
    if (!inUnit(s.h)) return null;
    return {
      kind: "trap",
      x0: x[0],
      x1: x[1],
      x2: x[2],
      x3: x[3],
      height: s.h as number,
      edge: s.e === 1 ? "sigmoid" : "linear",
      invert: s.v === 1,
      openLeft: s.ol === 1,
      openRight: s.or === 1,
    };
  }
  return null;
}

/** 壊れた値・範囲外・未知の版は null（例外にしない。設定に混ざった不正な文字列で一覧が落ちないように）。 */
export function parseUserLut(text: string): UserLut | null {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof o !== "object" || o === null) return null;
  const j = o as Record<string, unknown>;
  if (j.v !== 1) return null;
  if (typeof j.id !== "string" || !/^[a-z0-9]{4,24}$/.test(j.id)) return null;
  if (typeof j.n !== "string" || j.n.length < 1 || j.n.length > 60) return null;
  if (!isNum(j.r) || !Number.isInteger(j.r) || j.r < 1) return null;
  const a = j.a as Record<string, unknown> | null;
  if (typeof a !== "object" || a === null) return null;
  const axis: LutAxis = typeof a.u === "string" ? { mode: "absolute", unit: a.u } : { mode: "relative" };
  if (!Array.isArray(j.s) || j.s.length > MAX_SHAPES) return null;
  const shapes: Shape[] = [];
  for (const q of j.s) {
    const sh = parseShape(q);
    if (!sh) return null;
    shapes.push(sh);
  }
  if (!Array.isArray(j.b) || !Array.isArray(j.c)) return null;
  const bounds = j.b as unknown[];
  const colors = j.c as unknown[];
  if (colors.length !== bounds.length + 1 || colors.length > MAX_BANDS) return null;
  if (!bounds.every(isNum) || !colors.every(isRgb)) return null;
  for (let i = 1; i < bounds.length; i++) if (!((bounds[i] as number) > (bounds[i - 1] as number))) return null;
  return { id: j.id, name: j.n, rev: j.r, axis, shapes, palette: { bounds: bounds as number[], colors: colors as RGB[] } };
}
