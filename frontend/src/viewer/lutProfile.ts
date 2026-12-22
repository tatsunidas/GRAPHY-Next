// LUT の「プロファイル」（階調カーブ／不透明度カーブ）と色帯のモデル。DOM・Cornerstone・vtk に依存しない純関数。
//
// - 横軸は校正輝度（pixelCalibration 経由の値）。絶対値（単位つき）か、適用先の最小〜最大を 0〜1 とする相対値で持つ。
// - プロファイルは「図形」の最大値の合成（0〜1）。台形の一般形（三角・立ち上がり・谷・矩形など）と自由点の 2 種。
// - 色帯は境界で区切った連続帯（最初の色は −∞ 側、最後の色は +∞ 側へ延びる）。
// - 2D ではプロファイルを階調カーブ（入力の輝度の変換）として使い、変換後の値で色を引く。3D ではプロファイルを不透明度、色を色として使う。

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
  /** true なら点の間を単調 3 次補間（PCHIP）でなめらかにつなぐ（制御点は必ず通る）。 */
  spline?: boolean;
}

export type Shape = TrapShape | PointsShape;

/**
 * 色: 境界で区切った連続帯（段・なめらかの両方を 1 つの構造で持つ）。
 * - `smooth` が偽（既定）: 帯ごとに一定の色（段）。
 * - `smooth` が真（グラデーション）: **各帯の中心**（帯の左右の端の中点。両端の帯は範囲の端 lo／hi を外側の端とする）にその帯の色を置き、
 *   中心の間を線形補間する。両端の中心より外は、その帯の色で一定。
 * 範囲 lo／hi は保存せず、評価のたびに呼び出し側が渡す（絶対値の LUT を別の範囲に当てると、両端の帯はその範囲の端まで広がる）。
 */
export interface BandPalette {
  /** 昇順の境界。colors.length === bounds.length + 1。境界の値ちょうどは上側の帯に属する。 */
  bounds: number[];
  colors: RGB[];
  smooth?: boolean;
  /**
   * 色の中心の位置を直接持つ（なめらかのときだけ有効。colors[i] が centers[i] に位置する。昇順）。
   * 省略時は、各帯の中点が中心（従来）。VR プリセットのように、不均等な位置に色の点を持つものを正確に表すためのもの。
   * このとき bounds は、中心どうしの中点（表示のための帯の範囲。色には影響しない）。
   */
  centers?: number[];
}

export type Palette = BandPalette;

export type LutAxis = { mode: "absolute"; unit: string } | { mode: "relative" };

export interface UserLut {
  id: string;
  name: string;
  /** 保存のたびに増やす。2D の colormap 名に入れて、同名の古い登録を掴まないようにする。 */
  rev: number;
  axis: LutAxis;
  shapes: Shape[];
  palette: Palette;
  /**
   * 作成した範囲 [lo, hi]（絶対値の LUT だけ。エディタが描いたときの範囲）。2D の色は `色帯(lo + y × (hi − lo))` で引く。
   * 別の範囲のシリーズに当てても、色帯が全域に使われる（階調カーブの x は絶対値のまま）。無い（古い LUT・相対値）なら適用先の範囲。
   */
  range?: [number, number];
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
const SPLINE_TARGET = 128; // スプラインを焼く折れ線の点数の目安（描画側は線形補間）
const SIGMOID_STEPS = 16;

// ───────── 評価 ─────────

function edgeFn(t: number, kind: Edge): number {
  return kind === "sigmoid" ? t * t * (3 - 2 * t) : t;
}

/** 端の傾き（Fritsch–Carlson の形を保つ 3 点式）。 */
function pchipEnd(h0: number, h1: number, d0: number, d1: number): number {
  if (h0 <= 0 || h1 <= 0) return d0;
  let m = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
  if (Math.sign(m) !== Math.sign(d0)) m = 0;
  else if (Math.sign(d0) !== Math.sign(d1) && Math.abs(m) > 3 * Math.abs(d0)) m = 3 * d0;
  return m;
}

/** 単調 3 次補間（PCHIP）の各点の傾き。同じ x の点（段差）をまたぐ区間は傾き 0 として扱う。 */
export function pchipSlopes(pts: { x: number; y: number }[]): number[] {
  const n = pts.length;
  const m = new Array<number>(n).fill(0);
  if (n < 2) return m;
  const h: number[] = [];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    h.push(pts[i + 1].x - pts[i].x);
    d.push(h[i] > 0 ? (pts[i + 1].y - pts[i].y) / h[i] : 0);
  }
  if (n === 2) return [d[0], d[0]];
  for (let i = 1; i < n - 1; i++) {
    if (h[i - 1] <= 0 || h[i] <= 0 || d[i - 1] * d[i] <= 0) m[i] = 0;
    else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
    }
  }
  m[0] = pchipEnd(h[0], h[1], d[0], d[1]);
  m[n - 1] = pchipEnd(h[n - 2], h[n - 3], d[n - 2], d[n - 3]);
  return m;
}

function pchipEval(pts: { x: number; y: number }[], x: number): number {
  const n = pts.length;
  if (x <= pts[0].x) return pts[0].y;
  if (x >= pts[n - 1].x) return pts[n - 1].y;
  let i = 1;
  while (pts[i].x < x) i++;
  const a = pts[i - 1];
  const b = pts[i];
  const h = b.x - a.x;
  if (h <= 0) return b.y;
  const m = pchipSlopes(pts);
  const t = (x - a.x) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  const y = (2 * t3 - 3 * t2 + 1) * a.y + (t3 - 2 * t2 + t) * h * m[i - 1] + (-2 * t3 + 3 * t2) * b.y + (t3 - t2) * h * m[i];
  return Math.min(1, Math.max(0, y));
}

export function evalShape(s: Shape, x: number): number {
  if (s.kind === "points") {
    const p = s.pts;
    if (s.spline && p.length >= 3) return pchipEval(p, x);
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

/** なめらかのときの、各帯の色の中心（帯の左右の端の中点。両端の帯は lo／hi を外側の端とする）。 */
export function bandCenters(p: Palette, lo: number, hi: number): number[] {
  const edges = [lo, ...p.bounds.map((b) => Math.min(hi, Math.max(lo, b))), hi];
  return p.colors.map((_, i) => (edges[i] + edges[i + 1]) / 2);
}

/** 色の中心の位置。中心を直接持っていればそれ、無ければ各帯の中点（`bandCenters`）。 */
export function centersOf(p: Palette, lo: number, hi: number): number[] {
  return p.smooth && p.centers && p.centers.length === p.colors.length ? p.centers : bandCenters(p, lo, hi);
}

/**
 * x の色。段（`smooth` が偽）は帯の色。なめらかは中心の間を線形補間（両端の中心より外は一定）。
 * なめらかのときは範囲 lo／hi が要る（省略すると段として扱う）。
 */
export function colorAt(p: Palette, x: number, lo?: number, hi?: number): RGB {
  if (p.smooth && lo !== undefined && hi !== undefined && p.colors.length >= 2) {
    const c = centersOf(p, lo, hi);
    const n = c.length;
    if (x <= c[0]) return p.colors[0];
    if (x >= c[n - 1]) return p.colors[n - 1];
    let i = 1;
    while (c[i] < x) i++;
    if (c[i] <= c[i - 1]) return p.colors[i];
    const t = (x - c[i - 1]) / (c[i] - c[i - 1]);
    return [0, 1, 2].map((k) => Math.round(p.colors[i - 1][k] + (p.colors[i][k] - p.colors[i - 1][k]) * t)) as RGB;
  }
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
  // 反対側の端より先の値は、形と幅を保って図形ごと動かす（端で止めると幅 0 に潰れて、形が戻らない）
  if (v >= up) return translateShape(s, v - lo);
  const nv = v;
  const k = up - lo > 0 ? (up - nv) / (up - lo) : 1;
  const m = (x: number) => up - (up - x) * k;
  if (s.kind === "points") return { ...s, pts: s.pts.map((p, i) => ({ x: i === 0 ? nv : m(p.x), y: p.y })) };
  return normTrap({ ...s, x0: nv, x1: m(s.x1), x2: m(s.x2) });
}

/** 右の足を動かす。下限は固定し、中の点は比例して寄せる。 */
export function setShapeUpper(s: Shape, v: number): Shape {
  const lo = shapeLower(s);
  const up = shapeUpper(s);
  if (v <= lo) return translateShape(s, v - up);
  const nv = v;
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
  if (s.kind === "points") {
    const xs = s.pts.map((p) => p.x);
    if (s.spline && s.pts.length >= 3) {
      const k = Math.min(16, Math.max(2, Math.ceil(SPLINE_TARGET / (s.pts.length - 1))));
      for (let i = 1; i < s.pts.length; i++) for (let j = 1; j < k; j++) xs.push(s.pts[i - 1].x + ((s.pts[i].x - s.pts[i - 1].x) * j) / k);
    }
    return xs;
  }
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

/** 3D の色関数の頂点の x: 段は境界の前後、なめらかは各帯の中心。範囲 [lo,hi] の内側だけ。 */
function paletteBreaks(p: Palette, lo: number, hi: number): number[] {
  const eps = epsOf(lo, hi);
  const xs = p.smooth ? centersOf(p, lo, hi) : p.bounds.flatMap((b) => [b - eps, b]);
  return xs.filter((x) => x > lo && x < hi);
}

/**
 * 2D の階調 LUT の頂点（x は 0〜1 に正規化。窓 [lo,hi] に張る）。
 * **階調カーブで入力の輝度を変換してから、色（LUT）を引く**: 出力 = 色( lo + 階調(x) × (hi−lo) )。
 * 色が Grayscale（黒→白）で階調が恒等なら、普通のグレースケールと同じになる（階調を掛け算にすると 2 乗になってしまう）。
 * 色が Jet なら、階調カーブはその LUT の当て方（コントラスト）を変える。
 * 一様な標本（257 点）と階調の折れ目を使い、折れ線で近似する（階調と色の合成は区間内で曲がるため）。
 */
export function rgbPoints2D(lut: UserLut, lo: number, hi: number, opts?: { invert?: boolean }): number[] {
  const N = 256;
  const prof = profilePoints(lut.shapes, lo, hi).map((p) => p.x);
  const uniform = Array.from({ length: N + 1 }, (_, i) => lo + ((hi - lo) * i) / N);
  const out: number[] = [];
  const [r0, r1] = colorRangeOf(lut, lo, hi);
  const inv = opts?.invert === true; // MONOCHROME1: 出力の白黒（色帯の位置 y → 1−y）を反転する。帯の位置（x）はそのまま
  for (const x of uniqSorted([...uniform, ...prof])) {
    const y = profileAt(lut.shapes, x);
    const c = colorAt(lut.palette, r0 + (inv ? 1 - y : y) * (r1 - r0), r0, r1);
    out.push((x - lo) / (hi - lo), c[0] / 255, c[1] / 255, c[2] / 255);
  }
  return out;
}

/** 2D で色帯を引く範囲。作成した範囲があればそれ（別の範囲に当てても色帯が全域）、無ければ適用先の範囲。 */
function colorRangeOf(lut: UserLut, lo: number, hi: number): [number, number] {
  const r = lut.range;
  return lut.axis.mode === "absolute" && r && r[1] > r[0] ? r : [lo, hi];
}

/**
 * 色関数の頂点 [x, r, g, b]（0〜1。x は絶対値）。**階調で輝度を変換してから色を引く**（2D の `rgbPoints2D` と同じ合成）。
 * 3D の VR 以外（MIP・MinIP・Ortho・Slab）は不透明度を持たない画像なので、カーブをこの階調として使う。
 */
export function ctfPointsTone(lut: UserLut, lo: number, hi: number): number[] {
  const a = rgbPoints2D(lut, lo, hi);
  const out: number[] = [];
  for (let i = 0; i < a.length; i += 4) out.push(lo + a[i] * (hi - lo), a[i + 1], a[i + 2], a[i + 3]);
  return out;
}

/** 3D の色関数の頂点 [x, r, g, b]（0〜1）。色だけで、プロファイルは含めない。 */
export function ctfPoints3D(lut: UserLut, lo: number, hi: number): number[] {
  const xs = uniqSorted([lo, hi, ...paletteBreaks(lut.palette, lo, hi)]);
  return xs.flatMap((x) => {
    const c = colorAt(lut.palette, x, lo, hi);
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

/** 256 段に焼く（フュージョン・プラグイン・一覧のプレビュー向けの LutData 互換）。2D と同じ合成（色( 階調(x) )）。 */
export function toLutData(lut: UserLut, lo: number, hi: number): BakedLut {
  const r: number[] = [];
  const g: number[] = [];
  const b: number[] = [];
  for (let i = 0; i < 256; i++) {
    const x = lo + ((hi - lo) * i) / 255;
    const [r0, r1] = colorRangeOf(lut, lo, hi);
    const c = colorAt(lut.palette, r0 + profileAt(lut.shapes, x) * (r1 - r0), r0, r1);
    r.push(c[0]);
    g.push(c[1]);
    b.push(c[2]);
  }
  return { name: lut.name, r, g, b };
}

// ───────── 色帯の操作 ─────────

export const WHITE_PALETTE: BandPalette = { bounds: [], colors: [[255, 255, 255]] };

/** 色の中心の位置の指定を捨てる（帯の中点の方式に戻す）。帯の方式の操作（境界の移動など）は、矛盾しないよう中心を捨てる。 */
export function noCenters(p: Palette): Palette {
  if (!p.centers) return p;
  const { centers: _drop, ...rest } = p;
  void _drop;
  return rest;
}
/** ［帯として扱う］: 中心を捨てる（中心は帯の中点になるので、色の位置は近似になる）。 */
export const autoCenters = noCenters;

/** 中心どうしの中点（帯の境界）。 */
const boundsFromCenters = (c: number[]): number[] => c.slice(1).map((x, i) => (x + c[i]) / 2);

/** 帯の縁（両端は、範囲の端と中心の外側の方）。中心を持つ色で、帯の中の中心の相対位置を決めるのに使う。 */
function bandEdges(bounds: number[], c: number[], lo: number | undefined, hi: number | undefined): number[] {
  const n = c.length;
  return [Math.min(lo ?? c[0], c[0]), ...bounds, Math.max(hi ?? c[n - 1], c[n - 1])];
}

/**
 * 境界を newBounds に変えたとき、中心を「帯の中の相対位置」を保って追従させる（範囲外の中心は、外側の縁と一緒に動かない）。
 * 中心を持たない色は、境界だけを置き換える。
 */
function withBounds(p: Palette, newBounds: number[], lo?: number, hi?: number): Palette {
  if (!p.centers || p.centers.length !== p.colors.length) return { ...noCenters(p), bounds: newBounds };
  const c = p.centers;
  const n = c.length;
  const e0 = bandEdges(p.bounds, c, lo, hi);
  const e1 = [e0[0], ...newBounds, e0[n]];
  const nc = c.map((x, i) => {
    const w = e0[i + 1] - e0[i];
    const t = w > 0 ? (x - e0[i]) / w : 0;
    return e1[i] + t * (e1[i + 1] - e1[i]);
  });
  return { ...p, bounds: newBounds, centers: nc };
}

/**
 * i 番目の色の中心を x へ動かす。境界は変えない。中心は、その帯の中に収める（両端の帯の外側は制限なし）。
 * 中心を持っていなければ、いまの帯の中心から始めて、中心を持つ形にする。
 */
export function moveCenter(p: Palette, i: number, x: number, lo: number, hi: number): Palette {
  if (i < 0 || i >= p.colors.length) return p;
  const c = [...centersOf({ ...p, smooth: true }, lo, hi)];
  const l = i > 0 ? p.bounds[i - 1] : -Infinity;
  const r = i < p.bounds.length ? p.bounds[i] : Infinity;
  c[i] = Math.min(r, Math.max(l, x));
  return { ...p, smooth: true, centers: c };
}

/** 段 ⇄ なめらかの切り替え。境界・色（つまみ）・色の中心の指定は変えない。 */
export function setSmooth(p: Palette, smooth: boolean): Palette {
  return { ...p, smooth };
}

/**
 * 既存の 256 段 LUT から、等幅 n 帯（既定 8）のなめらかな色を作る。帯の色 = LUT の値。
 * 中間の帯は帯の中心の位置の値、**両端の帯は LUT の両端（0 と 255）**（黒・白を保つ）。
 * 両端の中心より外は一定なので、端から 1.5/n の範囲では元の LUT と少しずれる（Grayscale・8 帯で最大 16/255）。
 */
export function paletteFromLut(lut: { r: number[]; g: number[]; b: number[] }, lo: number, hi: number, n = 8): Palette {
  const colors: RGB[] = [];
  const bounds: number[] = [];
  for (let i = 0; i < n; i++) {
    const idx = i === 0 ? 0 : i === n - 1 ? 255 : Math.min(255, Math.round(((i + 0.5) / n) * 255));
    colors.push([lut.r[idx], lut.g[idx], lut.b[idx]]);
    if (i > 0) bounds.push(lo + ((hi - lo) * i) / n);
  }
  return { bounds, colors, smooth: true };
}

/**
 * VR プリセット（Cornerstone の `VIEWPORT_PRESETS`: 色の点 (x, r, g, b 0〜1)・不透明度の点 (x, o)）を LUT に変換する。
 * 不透明度の点 → 折れ線、色の点 → **色の中心の位置をそのまま持つ**なめらかな帯（等幅の帯で近似すると、不均等な点のプリセットは大きくずれる）。
 * 色の x が増加しない（同じ位置が続く）ものは、境界が潰れないよう微小量ずらす。陰影のパラメータは LUT の外（呼び出し側）。
 */
export function presetToUserLut(
  color: { x: number; r: number; g: number; b: number }[],
  opacity: { x: number; o: number }[],
  name: string,
): UserLut {
  const cs = color.map((q) => ({ ...q }));
  for (let i = 1; i < cs.length; i++) if (!(cs[i].x > cs[i - 1].x)) cs[i].x = cs[i - 1].x + 1e-3;
  const centers = cs.map((q) => q.x);
  const palette: Palette = {
    bounds: boundsFromCenters(centers),
    colors: cs.map((q) => [Math.round(q.r * 255), Math.round(q.g * 255), Math.round(q.b * 255)] as RGB),
    smooth: true,
    centers,
  };
  const pts = opacity.map((q) => ({ x: q.x, y: clamp01(q.o) }));
  for (let i = 1; i < pts.length; i++) if (pts[i].x < pts[i - 1].x) pts[i].x = pts[i - 1].x;
  return {
    id: newLutId(),
    name,
    rev: 1,
    axis: { mode: "absolute", unit: "" },
    shapes: [{ kind: "points", pts }],
    palette,
  };
}

/** 黒→白（8 帯のなめらか）。LUT が Grayscale のときの色の既定。 */
export const grayPalette = (lo: number, hi: number, n = 8): Palette => {
  // 両端の色の中心を範囲の端 lo・hi に置き、間は等幅の帯の中心に置く。どの点も y = x の直線上なので、なめらかな補間は本物の線形グレースケールと一致する
  // （帯の中点を中心にすると、両端から 1/(2n) の範囲が黒・白で一定になり、最大 16/255 暗く・明るくずれて、表示中の窓の再現（最初の編集の前後で見え方が変わらない）を損なう）。
  const centers = Array.from({ length: n }, (_, i) => (i === 0 ? lo : i === n - 1 ? hi : lo + ((hi - lo) * (i + 0.5)) / n));
  const colors = centers.map((c) => {
    const v = Math.round((255 * (c - lo)) / (hi - lo));
    return [v, v, v] as RGB;
  });
  return { bounds: boundsFromCenters(centers), colors, smooth: true, centers };
};

/** x で帯を 2 つに分ける（分けた右側は元の帯と同じ色）。既存の境界と同じ位置なら何もしない。 */
export function splitBand(p: Palette, x: number, lo?: number, hi?: number): Palette {
  if (p.bounds.includes(x) || p.bounds.length + 1 >= MAX_BANDS) return p;
  let i = 0;
  while (i < p.bounds.length && p.bounds[i] < x) i++;
  const bounds = [...p.bounds];
  const colors = [...p.colors];
  bounds.splice(i, 0, x);
  if (!p.centers || p.centers.length !== p.colors.length) {
    colors.splice(i, 0, p.colors[i]);
    return { ...noCenters(p), bounds, colors };
  }
  // 中心を持つ色: 元の中心を含む側はそのまま、もう一方の半分は、その半分の中点に（その位置の色で）中心を足す。見え方は変わらない
  const e = bandEdges(p.bounds, p.centers, lo, hi);
  const c = [...p.centers];
  if (c[i] <= x) {
    c.splice(i + 1, 0, (x + e[i + 1]) / 2);
    colors.splice(i + 1, 0, colorAt({ ...p, smooth: true }, c[i + 1], lo ?? c[0], hi ?? c[c.length - 1]));
  } else {
    c.splice(i, 0, (e[i] + x) / 2);
    colors.splice(i, 0, colorAt({ ...p, smooth: true }, c[i], lo ?? c[0], hi ?? c[c.length - 1]));
  }
  return { ...p, bounds, colors, centers: c };
}
export function removeBand(p: Palette, i: number): Palette {
  if (p.colors.length <= 1 || i < 0 || i >= p.colors.length) return p;
  const bounds = [...p.bounds];
  const colors = [...p.colors];
  bounds.splice(i === 0 ? 0 : i - 1, 1);
  colors.splice(i, 1);
  const centers = p.centers && p.centers.length === p.colors.length ? p.centers.filter((_, k) => k !== i) : undefined;
  return centers ? { ...p, bounds, colors, centers } : { ...noCenters(p), bounds, colors };
}
export function moveBound(p: Palette, i: number, x: number, lo?: number, hi?: number): Palette {
  if (i < 0 || i >= p.bounds.length) return p;
  const l = i > 0 ? p.bounds[i - 1] : -Infinity;
  const h = i < p.bounds.length - 1 ? p.bounds[i + 1] : Infinity;
  const bounds = [...p.bounds];
  bounds[i] = Math.min(h, Math.max(l, x));
  return withBounds(p, bounds, lo, hi);
}
export function shiftBand(p: Palette, i: number, dx: number, lo?: number, hi?: number): Palette {
  const n = p.colors.length;
  if (n <= 1 || i < 0 || i >= n) return p;
  const bounds = [...p.bounds];
  if (i === 0) return moveBound(p, 0, bounds[0] + dx, lo, hi);
  if (i === n - 1) return moveBound(p, n - 2, bounds[n - 2] + dx, lo, hi);
  const L = i - 1;
  const R = i;
  const minDx = L > 0 ? bounds[L - 1] - bounds[L] : -Infinity;
  const maxDx = R < bounds.length - 1 ? bounds[R + 1] - bounds[R] : Infinity;
  const d = Math.min(maxDx, Math.max(minDx, dx));
  bounds[L] += d;
  bounds[R] += d;
  return withBounds(p, bounds, lo, hi);
}

/**
 * 区間 [a,b] の色を color にする。区間の外の色は変えない。帯（色の点）が上限を超えるときは null。
 * 段: 区間の端に境界を置く。なめらか: 区間の両端に color の点、そのすぐ外（範囲の 1/1000）に元の色の点を置く
 * （元の色は点の間が直線なので、線上の点を足しても外は変わらない）。
 */
export function paintInterval(p: Palette, a: number, b: number, color: RGB, lo: number, hi: number): Palette | null {
  if (!(b > a)) return p;
  if (!p.smooth) {
    const inner = [a, b].filter((x) => x > lo && x < hi);
    const bounds = uniqSorted([...p.bounds.filter((x) => x < a || x > b), ...inner]);
    if (bounds.length + 1 > MAX_BANDS) return null;
    const colors = Array.from({ length: bounds.length + 1 }, (_, i): RGB => {
      const l = i > 0 ? bounds[i - 1] : -Infinity;
      const r = i < bounds.length ? bounds[i] : Infinity;
      // 帯の中の代表の値（端の帯は、片側の境界の外。範囲全体が区間なら、無限の帯）
      const x = Number.isFinite(l) && Number.isFinite(r) ? (l + r) / 2 : Number.isFinite(l) ? l + 1e-9 * (hi - lo) : Number.isFinite(r) ? r - 1e-9 * (hi - lo) : (a + b) / 2;
      const clamped = Math.min(hi, Math.max(lo, x));
      return clamped >= a && clamped <= b ? color : colorAt(p, x);
    });
    return { bounds, colors };
  }
  const eps = (hi - lo) / 1000;
  const centers = centersOf(p, lo, hi);
  const old = (x: number): RGB => colorAt(p, x, lo, hi);
  const points: { x: number; c: RGB }[] = centers.map((x, i) => ({ x, c: p.colors[i] })).filter((q) => q.x < a - eps || q.x > b + eps);
  if (a > lo) points.push({ x: a - eps, c: old(a - eps) });
  points.push({ x: a, c: color }, { x: b, c: color });
  if (b < hi) points.push({ x: b + eps, c: old(b + eps) });
  points.sort((q, r) => q.x - r.x);
  if (points.length > MAX_BANDS) return null;
  const xs = points.map((q) => q.x);
  return { bounds: boundsFromCenters(xs), colors: points.map((q) => q.c), smooth: true, centers: xs };
}

export function setBandColor(p: Palette, i: number, c: RGB): Palette {
  if (i < 0 || i >= p.colors.length) return p;
  const colors = [...p.colors];
  colors[i] = c;
  return { ...p, colors };
}

// ───────── 軸の換算（絶対値 ⇄ 相対値） ─────────

/** 一覧のプレビュー用の範囲。相対値は 0〜1、絶対値は図形と色帯の境界を含む範囲（両端に 10% の余白）。 */
export function previewRange(lut: UserLut): [number, number] {
  if (lut.axis.mode === "relative") return [0, 1];
  const xs: number[] = [...lut.palette.bounds, ...(lut.palette.centers ?? [])];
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
  const { range: _drop, ...rest } = lut;
  void _drop; // 範囲は、換算後の軸に合わせて呼び出し側が付け直す（相対値は持たない）
  return {
    ...rest,
    axis,
    shapes: lut.shapes.map((s) => mapShapeX(s, f)),
    palette: { ...lut.palette, bounds: lut.palette.bounds.map(f), ...(lut.palette.centers ? { centers: lut.palette.centers.map(f) } : {}) },
  };
}

/** 適用先の [lo,hi] に合わせた絶対値の LUT にする（相対値なら lo〜hi へ伸ばす。絶対値ならそのまま）。 */
export function resolveAbsolute(lut: UserLut, lo: number, hi: number, unit: string): UserLut {
  if (lut.axis.mode === "absolute") return lut;
  return { ...mapX(lut, { mode: "absolute", unit }, (x) => lo + x * (hi - lo)), range: [lo, hi] };
}

/** 単位が同じか。空・"raw"（未校正の印）は「単位なし」として同じ扱い。大文字小文字は問わない。 */
export function sameUnit(a: string | undefined, b: string | undefined): boolean {
  const n = (u: string | undefined) => {
    const t = (u ?? "").trim().toLowerCase();
    return t === "raw" ? "" : t;
  };
  return n(a) === n(b);
}

/** LUT の作ったときの範囲。保存してあればそれ、無ければ（古い LUT）カーブの端の点・図形の端。 */
export function lutSourceRange(lut: UserLut): [number, number] {
  if (lut.range && lut.range[1] > lut.range[0]) return lut.range;
  const xs: number[] = [];
  for (const s of lut.shapes) xs.push(...(s.kind === "points" ? [s.pts[0].x, s.pts[s.pts.length - 1].x] : [s.x0, s.x3]));
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  return hi > lo ? [lo, hi] : [lo, lo + 1];
}

/**
 * 適用先（範囲 [lo,hi]・単位 unit）へ当てる LUT にする。
 * 相対値: 適用先の範囲へ伸ばす。絶対値: 単位が同じならそのまま（値の帯がそのまま当たる）、**単位が違えば相対値として**
 * （作った範囲 → 適用先の範囲へ線形に伸ばす。HU の数値を Bq/ml の数値として当てると意味が変わるため）。
 * converted は、単位が違うために換算したか。
 */
export function resolveForTarget(lut: UserLut, lo: number, hi: number, unit: string): { lut: UserLut; converted: boolean } {
  if (lut.axis.mode === "relative") return { lut: resolveAbsolute(lut, lo, hi, unit), converted: false };
  if (sameUnit(lut.axis.unit, unit)) return { lut: lut.range ? lut : { ...lut, range: [lo, hi] }, converted: false };
  const [s0, s1] = lutSourceRange(lut);
  return { lut: resolveAbsolute(toRelative(lut, s0, s1), lo, hi, unit), converted: true };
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

/** 既定の LUT: 範囲全体を恒等に立ち上げる折れ線（自由点 2 点）× 色（省略時は白の 1 帯。適用中の LUT の色を渡すとそれになる）。 */
export function defaultLut(name: string, lo: number, hi: number, axis: LutAxis, palette: Palette = WHITE_PALETTE): UserLut {
  return {
    id: newLutId(),
    name,
    rev: 1,
    axis,
    shapes: [{ kind: "points", pts: [{ x: lo, y: 0 }, { x: hi, y: 1 }] }],
    palette,
    ...(axis.mode === "absolute" ? { range: [lo, hi] as [number, number] } : {}),
  };
}

/**
 * 表示中の窓 [wl, wh]（校正値）を、トーンカーブの初期値にした LUT。出力 y = clamp((x − wl) / (wh − wl))。
 * 範囲 [lo, hi] の外にはみ出す窓は範囲に切る。窓が無い・不正（幅が 0 以下）・範囲と同じなら、従来の恒等 `defaultLut`。
 * LUT は範囲の全域に色帯を引くので、これで「最初の編集で窓が置き換わる」ことがなくなる（Grayscale なら、窓の表示と同じ見え方）。
 */
export function windowCurveLut(
  name: string,
  lo: number,
  hi: number,
  axis: LutAxis,
  palette: Palette,
  window?: { lo: number; hi: number } | null,
): UserLut {
  const base = defaultLut(name, lo, hi, axis, palette);
  if (!window || !(window.hi > window.lo) || !Number.isFinite(window.lo) || !Number.isFinite(window.hi)) return base;
  const y = (x: number) => Math.min(1, Math.max(0, (x - window.lo) / (window.hi - window.lo)));
  const xs = uniqSorted([lo, Math.min(hi, Math.max(lo, window.lo)), Math.min(hi, Math.max(lo, window.hi)), hi]);
  const pts = xs.map((x) => ({ x, y: y(x) }));
  return { ...base, shapes: [{ kind: "points", pts }] };
}

/** colormap の点（[x, r, g, b] の並び。x は 0〜1）の並びを反転する（x → 1−x。MONOCHROME1 の反転表示に合わせる）。 */
export function reverseRgbPoints(points: number[]): number[] {
  const out: number[] = [];
  for (let i = points.length - 4; i >= 0; i -= 4) out.push(1 - points[i], points[i + 1], points[i + 2], points[i + 3]);
  return out;
}

type Pt = { x: number; y: number };

/** 折れ線を、共線の点を除き（許容誤差 tol から始め、max 点に収まるまで広げて）間引く。段差・急な折れは残る。 */
function thinPoints(dense: Pt[], max: number): Pt[] {
  let tol = 0.002;
  const simplify = (t: number) => {
    const keep = new Array<boolean>(dense.length).fill(false);
    keep[0] = keep[dense.length - 1] = true;
    const rec = (i0: number, i1: number) => {
      let worst = -1;
      let wi = -1;
      for (let i = i0 + 1; i < i1; i++) {
        const u = (dense[i].x - dense[i0].x) / (dense[i1].x - dense[i0].x);
        const e = Math.abs(dense[i].y - (dense[i0].y + (dense[i1].y - dense[i0].y) * u));
        if (e > worst) {
          worst = e;
          wi = i;
        }
      }
      if (wi >= 0 && worst > t) {
        keep[wi] = true;
        rec(i0, wi);
        rec(wi, i1);
      }
    };
    rec(0, dense.length - 1);
    return dense.filter((_, i) => keep[i]);
  };
  let pts = simplify(tol);
  while (pts.length > max) {
    tol *= 1.5;
    pts = simplify(tol);
  }
  return pts;
}

/**
 * 全図形の合成を 1 本の折れ線（自由点）にする。共線の点は除き、max 点を超えるときは許容誤差を広げて収める
 * （段差・急な折れは残る）。複数図形の保存済み LUT を、エディタ（折れ線が既定）で開くときの入口。
 */
export function flattenShapes(shapes: Shape[], lo: number, hi: number, max = MAX_POINTS): PointsShape {
  return { kind: "points", pts: thinPoints(profilePoints(shapes, lo, hi), max) };
}

/** プロファイルが「自由点 1 本」でなければ、1 本の折れ線にする（エディタは常に 1 本の折れ線を編集する）。 */
export function normalizeToPolyline(lut: UserLut, lo: number, hi: number): UserLut {
  if (lut.shapes.length === 1 && lut.shapes[0].kind === "points") return lut;
  return { ...lut, shapes: [flattenShapes(lut.shapes, lo, hi)] };
}

/** 図形がはめ込む区間 [a,b]。台形は [x0,x3]。左が開いた図形は左端が lo、右が開いた図形は右端が hi（範囲の端まで）。 */
export function shapeExtent(s: Shape, lo: number, hi: number): [number, number] {
  if (s.kind === "points") return [Math.max(lo, s.pts[0].x), Math.min(hi, s.pts[s.pts.length - 1].x)];
  return [s.openLeft ? lo : Math.max(lo, s.x0), s.openRight ? hi : Math.min(hi, s.x3)];
}

/**
 * 曲線の、図形の区間 [a,b] の中を**図形の値で置き換える**（区間の外は変えない。足の高さが違うと端に段差ができる）。
 * 区間の中は図形、外は曲線の関数を、曲線の点・区間の端（±ε）・図形の折れ目で標本化し、max 点以内に間引く。
 * 曲線がスプラインのときは、標本化した折れ線になる（`spline` は外れる）。
 */
export function fitShapeIntoCurve(curve: PointsShape, stamp: Shape, lo: number, hi: number, max = MAX_POINTS): PointsShape {
  const [a, b] = shapeExtent(stamp, lo, hi);
  if (!(b > a)) return curve;
  const first = curve.pts[0].x;
  const last = curve.pts[curve.pts.length - 1].x;
  const eps = epsOf(lo, hi);
  const xs = uniqSorted(
    [...breakpoints(curve), ...profilePoints([stamp], a, b).map((p) => p.x), a - eps, a, b, b + eps, first, last].filter((x) => x >= first && x <= last),
  );
  const dense = xs.map((x) => ({ x, y: x >= a && x <= b ? evalShape(stamp, x) : evalShape(curve, x) }));
  return { kind: "points", pts: thinPoints(dense, max) };
}

const r6 = (v: number): number => Number(v.toPrecision(6));

function compactShape(s: Shape): unknown {
  if (s.kind === "points") return { k: "p", p: s.pts.map((q) => [r6(q.x), r6(q.y)]), ...(s.spline ? { sp: 1 } : {}) };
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
    ...(lut.palette.smooth ? { sm: 1 } : {}),
    ...(lut.palette.centers ? { ce: lut.palette.centers.map(r6) } : {}),
    ...(lut.axis.mode === "absolute" && lut.range ? { rg: [r6(lut.range[0]), r6(lut.range[1])] } : {}),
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
    return s.sp === 1 ? { kind: "points", pts, spline: true } : { kind: "points", pts };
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
  if (j.g !== undefined) {
    // 旧形式（2026-12-03 の #812 の色の点）: 点の中間を境界に、色はそのまま、なめらかな帯にして読む（近似）
    const g = j.g;
    if (!Array.isArray(g) || g.length < 2 || g.length > MAX_BANDS) return null;
    const xs: number[] = [];
    const cols: RGB[] = [];
    for (const q of g) {
      if (!Array.isArray(q) || q.length !== 4 || !isNum(q[0]) || !isRgb([q[1], q[2], q[3]])) return null;
      if (xs.length > 0 && q[0] < xs[xs.length - 1]) return null;
      xs.push(q[0]);
      cols.push([q[1], q[2], q[3]]);
    }
    const bounds = xs.slice(1).map((x, i) => (x + xs[i]) / 2);
    for (let i = 1; i < bounds.length; i++) if (!(bounds[i] > bounds[i - 1])) return null;
    return withRange({ id: j.id, name: j.n, rev: j.r, axis, shapes, palette: { bounds, colors: cols, smooth: true } }, j.rg);
  }
  if (!Array.isArray(j.b) || !Array.isArray(j.c)) return null;
  const bounds = j.b as unknown[];
  const colors = j.c as unknown[];
  if (colors.length !== bounds.length + 1 || colors.length > MAX_BANDS) return null;
  if (!bounds.every(isNum) || !colors.every(isRgb)) return null;
  for (let i = 1; i < bounds.length; i++) if (!((bounds[i] as number) > (bounds[i - 1] as number))) return null;
  const palette: Palette = { bounds: bounds as number[], colors: colors as RGB[] };
  if (j.sm === 1) palette.smooth = true;
  if (j.ce !== undefined) {
    const ce = j.ce;
    if (!Array.isArray(ce) || ce.length !== colors.length || !ce.every(isNum)) return null;
    for (let i = 1; i < ce.length; i++) if (ce[i] < ce[i - 1]) return null;
    palette.centers = ce as number[];
  }
  return withRange({ id: j.id, name: j.n, rev: j.r, axis, shapes, palette }, j.rg);
}

/** 作成した範囲（`rg`）を付ける（絶対値だけ。不正な値は無視して、範囲なし＝従来の動き）。 */
function withRange(l: UserLut, rg: unknown): UserLut {
  if (l.axis.mode !== "absolute" || !Array.isArray(rg) || rg.length !== 2 || !isNum(rg[0]) || !isNum(rg[1]) || !(rg[1] > rg[0])) return l;
  return { ...l, range: [rg[0], rg[1]] };
}
