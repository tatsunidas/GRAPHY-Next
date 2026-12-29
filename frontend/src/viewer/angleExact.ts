/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 角度・Cobb 角の値を `atan2(|v1×v2|, v1·v2)` で出し直す。
 *
 * ライブラリは `acos(内積 ÷ 長さの積)` で、丸めの誤差で比が 1 を超えると値が出ない（一直線・平行のときに起きる。
 * 角度は「Incomplete Angle」、Cobb 角は NaN が保存される）。長さ 0 の線は角が定義できないので値を持たせない。
 */
type Point = ArrayLike<number>;

export function angleBetweenDeg(a1: Point, a2: Point, b1: Point, b2: Point): number | undefined {
  const u = [a2[0] - a1[0], a2[1] - a1[1], (a2[2] ?? 0) - (a1[2] ?? 0)];
  const v = [b1[0] - b2[0], b1[1] - b2[1], (b1[2] ?? 0) - (b2[2] ?? 0)];
  if (!(Math.hypot(...u) > 0) || !(Math.hypot(...v) > 0)) return undefined;
  const cross = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
  return (Math.atan2(cross, u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) * 180) / Math.PI;
}

/** Cobb 角の 4 点から、ライブラリと同じ選び方（近い端どうしを内側にする）で 2 本の線を決めて角を出す。 */
export function cobbAngleDeg(p: ReadonlyArray<Point>): number | undefined {
  let best = Number.MAX_VALUE;
  let at: [number, number] = [0, 2];
  for (let i = 0; i < 2; i++) {
    for (let j = 2; j < 4; j++) {
      const d = Math.hypot(p[i][0] - p[j][0], p[i][1] - p[j][1], (p[i][2] ?? 0) - (p[j][2] ?? 0));
      if (d < best) {
        best = d;
        at = [i, j];
      }
    }
  }
  const [i, j] = at;
  return angleBetweenDeg(p[(i + 1) % 2], p[i], p[j], p[2 + ((j - 1) % 2)]);
}

const SHOWN_ZERO_DEG = 1e-9;

type TextLines = (data: Annotation["data"], targetId: string) => string[] | undefined;
interface ToolInstance {
  configuration?: { getTextLines?: TextLines & { smallAngles?: boolean } };
}

/** ライブラリは 0.0001 未満を指数表記にする（「1e-9 °」）ので、0 に丸まる角は 0.00 と出す。 */
function showSmallAngles(tool: ToolInstance): void {
  const base = tool.configuration?.getTextLines;
  if (!base || base.smallAngles) return;
  const wrapped: TextLines & { smallAngles?: boolean } = (data, targetId) => {
    const angle = data.cachedStats[targetId]?.angle;
    return typeof angle === "number" && angle < 0.005 ? ["0.00 \u00b0"] : base(data, targetId);
  };
  wrapped.smallAngles = true;
  tool.configuration!.getTextLines = wrapped;
}

interface Annotation {
  data: { handles: { points: Point[] }; cachedStats: Record<string, { angle?: unknown }> };
}
interface StatsOwner {
  _calculateCachedStats?: (this: unknown, annotation: Annotation, ...rest: unknown[]) => unknown;
}

function patch(tool: { prototype: unknown }, count: number, angleOf: (p: Point[]) => number | undefined): void {
  const proto = tool.prototype as StatsOwner & { __exactAngle?: boolean };
  const original = proto._calculateCachedStats;
  if (!original || proto.__exactAngle) return;
  proto.__exactAngle = true;
  proto._calculateCachedStats = function (annotation, ...rest) {
    showSmallAngles(this as ToolInstance);
    const result = original.call(this, annotation, ...rest);
    const points = annotation.data.handles.points;
    if (points.length === count) {
      let angle = angleOf(points);
      // ライブラリは `!angle` を「値なし」と扱いラベルを出さない。ちょうど 0° は、丸めれば 0 になる極小値にして出す。
      if (angle === 0) angle = SHOWN_ZERO_DEG;
      for (const stats of Object.values(annotation.data.cachedStats)) stats.angle = angle;
    }
    return result;
  };
}

/** ツールの実体が作られる前（`addTool` の前）に 1 回呼ぶ。 */
export function installExactAngles(angleTool: { prototype: unknown }, cobbTool: { prototype: unknown }): void {
  patch(angleTool, 3, (p) => angleBetweenDeg(p[0], p[1], p[1], p[2]));
  patch(cobbTool, 4, cobbAngleDeg);
}
