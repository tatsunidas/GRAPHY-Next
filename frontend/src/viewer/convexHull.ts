/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 塗り（2 値）の凸包。純関数（`fw/roi-manager-design.md`）。
 *
 * <p>定義は scikit-image の `convex_hull_image` の既定と同じ: 画素（ボクセル）の**辺（面）の中点**の
 * 凸包を作り、**中心が凸包の中か境界上**の画素を塗る。結果は元の塗りを必ず含む。
 *
 * <p>凸かどうかは軸ごとの拡大縮小で変わらないので、面内は画素間隔を使わず「半画素」の整数で計算する。
 * 奥行きは不等間隔をそのまま使うため μm の整数にする。整数の演算なので内外の判定に誤差が出ない。
 */
import type { MorphDim, MorphInput } from "./morphology";

type P2 = [number, number];
type P3 = [number, number, number];

const TOL = 1e-7;

/** 2D の凸包（Andrew の monotone chain）。反時計回り。点が一直線なら両端の 2 点。 */
function hull2d(points: P2[]): P2[] {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: P2, a: P2, b: P2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (src: P2[]) => {
    const h: P2[] = [];
    for (const q of src) {
      while (h.length > 1 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop();
      h.push(q);
    }
    h.pop();
    return h;
  };
  return half(p).concat(half(p.reverse()));
}

/** 凸多角形（座標は半画素）の中か境界上にある画素を塗る。 */
function paintPolygon(poly: P2[], out: Uint8Array, base: number, cols: number, rows: number): void {
  if (!poly.length) return;
  let y0 = Infinity, y1 = -Infinity;
  for (const [, y] of poly) {
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  for (let r = Math.max(0, Math.ceil((y0 - TOL) / 2)); r <= Math.min(rows - 1, Math.floor((y1 + TOL) / 2)); r++) {
    const y = 2 * r;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < poly.length; i++) {
      const [ax, ay] = poly[i];
      const [bx, by] = poly[(i + 1) % poly.length];
      if (y < Math.min(ay, by) - TOL || y > Math.max(ay, by) + TOL) continue;
      if (Math.abs(by - ay) <= TOL) {
        lo = Math.min(lo, ax, bx);
        hi = Math.max(hi, ax, bx);
      } else {
        const x = ax + ((bx - ax) * Math.min(1, Math.max(0, (y - ay) / (by - ay))));
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
    }
    for (let c = Math.max(0, Math.ceil((lo - TOL) / 2)); c <= Math.min(cols - 1, Math.floor((hi + TOL) / 2)); c++) {
      out[base + r * cols + c] = 1;
    }
  }
}

interface Face {
  v: [number, number, number];
  n: P3;
  outside: number[];
  dead: boolean;
}

/**
 * 3D の凸包（quickhull）の三角形。座標は整数。点は同一平面上に無い 4 点を含むこと。
 */
function hull3d(pts: P3[]): Array<[number, number, number]> {
  const N = pts.length;
  const sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  /** 面から外向きの高さ（法線の長さ倍）。正なら面の外。 */
  const above = (f: Face, i: number) => dot(f.n, sub(pts[i], pts[f.v[0]]));

  // 最初の四面体
  const i0 = 0;
  const i1 = pts.findIndex((p) => sub(p, pts[i0]).some((d) => d !== 0));
  const i2 = pts.findIndex((p) => cross(sub(pts[i1], pts[i0]), sub(p, pts[i0])).some((d) => d !== 0));
  const base = cross(sub(pts[i1], pts[i0]), sub(pts[i2], pts[i0]));
  const i3 = pts.findIndex((p) => dot(base, sub(p, pts[i0])) !== 0);

  const faces: Face[] = [];
  const byEdge = new Map<number, Face>();
  const addFace = (a: number, b: number, c: number): Face => {
    const f: Face = { v: [a, b, c], n: cross(sub(pts[b], pts[a]), sub(pts[c], pts[a])), outside: [], dead: false };
    faces.push(f);
    byEdge.set(a * N + b, f);
    byEdge.set(b * N + c, f);
    byEdge.set(c * N + a, f);
    return f;
  };
  const tetra: Array<[number, number, number, number]> = [[i0, i1, i2, i3], [i0, i1, i3, i2], [i0, i2, i3, i1], [i1, i2, i3, i0]];
  for (const [a, b, c, other] of tetra) {
    const inward = dot(cross(sub(pts[b], pts[a]), sub(pts[c], pts[a])), sub(pts[other], pts[a])) > 0;
    if (inward) addFace(a, c, b);
    else addFace(a, b, c);
  }
  const assign = (i: number, among: Face[]) => {
    const f = among.find((g) => above(g, i) > 0);
    if (f) f.outside.push(i);
  };
  const first = faces.slice();
  for (let i = 0; i < N; i++) if (i !== i0 && i !== i1 && i !== i2 && i !== i3) assign(i, first);

  // faces は末尾へ増える。外の点を持つ面を順に処理すれば、全部が内側になる。
  for (let at = 0; at < faces.length; at++) {
    const start = faces[at];
    if (start.dead || !start.outside.length) continue;
    let eye = start.outside[0];
    let best = above(start, eye);
    for (const i of start.outside) {
      const h = above(start, i);
      if (h > best) {
        best = h;
        eye = i;
      }
    }
    const visible: Face[] = [start];
    const horizon: Array<[number, number]> = [];
    start.dead = true;
    for (let k = 0; k < visible.length; k++) {
      const [a, b, c] = visible[k].v;
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const next = byEdge.get(v * N + u) as Face;
        if (next.dead) continue;
        if (above(next, eye) > 0) {
          next.dead = true;
          visible.push(next);
        } else horizon.push([u, v]);
      }
    }
    const made = horizon.map(([u, v]) => addFace(u, v, eye));
    for (const f of visible) {
      for (const i of f.outside) if (i !== eye) assign(i, made);
      f.outside = [];
    }
  }
  return faces.filter((f) => !f.dead).map((f) => f.v);
}

/** 1 スライスの前景（画素の添字の一覧）を、辺の中点の点に変える。行ごとの両端だけで凸包は変わらない。 */
function rowEnds(pixels: ReadonlyArray<number>, cols: number): P2[] {
  const ends = new Map<number, [number, number]>();
  for (const i of pixels) {
    const r = (i / cols) | 0;
    const c = i - r * cols;
    const e = ends.get(r);
    if (!e) ends.set(r, [c, c]);
    else {
      e[0] = Math.min(e[0], c);
      e[1] = Math.max(e[1], c);
    }
  }
  const out: P2[] = [];
  for (const [r, [c0, c1]] of ends) {
    for (const c of c0 === c1 ? [c0] : [c0, c1]) {
      const x = 2 * c, y = 2 * r;
      out.push([x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]);
    }
  }
  return out;
}

/** 体: 並び順の何番目のスライスの、どの画素か。 */
type Body = Map<number, number[]>;

/** 前景を連結成分（面内 8 近傍。depthLinked なら隣のスライスを含む 26 近傍）に分ける。 */
function components(src: MorphInput, order: ReadonlyArray<number>, from: number, to: number, perObject: boolean): Body[] {
  const { fg, cols, rows } = src;
  const len = cols * rows;
  const depth = to - from + 1;
  const left = new Uint8Array(len * depth);
  for (let k = 0; k < depth; k++) {
    const base = order[from + k] * len;
    for (let i = 0; i < len; i++) left[k * len + i] = fg[base + i] ? 1 : 0;
  }
  const bodies: Body[] = [];
  const add = (body: Body, at: number) => {
    const k = from + ((at / len) | 0);
    const list = body.get(k);
    if (list) list.push(at % len);
    else body.set(k, [at % len]);
  };
  if (!perObject) {
    const all: Body = new Map();
    for (let at = 0; at < left.length; at++) if (left[at]) add(all, at);
    return all.size ? [all] : [];
  }
  const stack: number[] = [];
  for (let seed = 0; seed < left.length; seed++) {
    if (!left[seed]) continue;
    const body: Body = new Map();
    left[seed] = 0;
    stack.push(seed);
    while (stack.length) {
      const at = stack.pop() as number;
      add(body, at);
      const k = (at / len) | 0;
      const y = (((at % len) / cols) | 0);
      const x = at % cols;
      for (let dk = -1; dk <= 1; dk++) {
        if (k + dk < 0 || k + dk >= depth) continue;
        for (let dy = -1; dy <= 1; dy++) {
          if (y + dy < 0 || y + dy >= rows) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (x + dx < 0 || x + dx >= cols) continue;
            const next = (k + dk) * len + (y + dy) * cols + x + dx;
            if (left[next]) {
              left[next] = 0;
              stack.push(next);
            }
          }
        }
      }
    }
    bodies.push(body);
  }
  return bodies;
}

/** 3D の 1 つの体の凸包を塗る。`z` は並び順の位置（μm の整数）。 */
function paintBody3d(src: MorphInput, body: Body, order: ReadonlyArray<number>, z: ReadonlyArray<number>, out: Uint8Array): void {
  const { cols, rows } = src;
  const n = z.length;
  // 高さは位置の 2 倍（スライスの境目＝隣との中点も整数になる）。
  const centre = (k: number) => 2 * (z[k] - z[0]);
  const lower = (k: number) => (k > 0 ? z[k] + z[k - 1] - 2 * z[0] : -(z[1] - z[0]));
  const upper = (k: number) => (k < n - 1 ? z[k] + z[k + 1] - 2 * z[0] : centre(k) + (z[k] - z[k - 1]));
  const levels = new Map<number, P2[]>();
  const put = (h: number, p: P2[]) => {
    const l = levels.get(h);
    if (l) l.push(...p);
    else levels.set(h, p.slice());
  };
  for (const [k, pixels] of body) {
    put(centre(k), rowEnds(pixels, cols));
    // 上下の面の中点は、面内ではその画素の中心。
    const centres = hull2d(pixels.map((i): P2 => [2 * (i % cols), 2 * ((i / cols) | 0)]));
    put(lower(k), centres);
    put(upper(k), centres);
  }
  const pts: P3[] = [];
  for (const [h, p] of levels) for (const [x, y] of hull2d(p)) pts.push([x, y, h]);
  const tris = hull3d(pts);
  const kLo = Math.min(...body.keys());
  const kHi = Math.max(...body.keys());
  for (let k = kLo; k <= kHi; k++) {
    const h = centre(k);
    const cut: P2[] = [];
    for (const tri of tris) {
      for (let e = 0; e < 3; e++) {
        const a = pts[tri[e]], b = pts[tri[(e + 1) % 3]];
        if (a[2] === h) cut.push([a[0], a[1]]);
        if ((a[2] - h) * (b[2] - h) < 0) {
          const t = (h - a[2]) / (b[2] - a[2]);
          cut.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
      }
    }
    paintPolygon(hull2d(cut), out, order[k] * cols * rows, cols, rows);
  }
}

/** 凸包の前景（0/1）を返す。入力は変えない。`perObject` はつながった塊ごとに囲む。 */
export function convexHull(src: MorphInput, dim: MorphDim, perObject: boolean): Uint8Array {
  const { cols, rows, depth } = src;
  const out = new Uint8Array(src.fg.length);
  const index = Array.from({ length: depth }, (_, i) => i);
  if (dim === "2d") {
    for (let k = 0; k < depth; k++) {
      for (const body of components(src, index, k, k, perObject)) {
        paintPolygon(hull2d(rowEnds(body.get(k) as number[], cols)), out, k * cols * rows, cols, rows);
      }
    }
    return out;
  }
  const pos = src.zPositions;
  if (!pos || pos.length !== depth || depth < 2) throw new Error("3D convex hull needs a position for every slice");
  const order = index.sort((a, b) => pos[a] - pos[b]);
  const z = order.map((i) => Math.round(pos[i] * 1000));
  for (const body of components(src, order, 0, depth - 1, perObject)) paintBody3d(src, body, order, z, out);
  return out;
}
