/** MPR の 3 面（患者 LPS mm の平面）の交点。 */
export type Vec3 = [number, number, number];

export interface PlaneLike {
  /** 面上の 1 点（カメラの焦点）。 */
  point: ArrayLike<number>;
  /** 面の法線（長さは任意）。 */
  normal: ArrayLike<number>;
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: ArrayLike<number>, b: ArrayLike<number>): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

function unit(v: ArrayLike<number>): Vec3 | null {
  const len = Math.hypot(v[0], v[1], v[2]);
  return len > 0 && Number.isFinite(len) ? [v[0] / len, v[1] / len, v[2] / len] : null;
}

/** 3 平面の交点。2 面が平行に近いなど、1 点に決まらないときは null。 */
export function intersectThreePlanes(planes: readonly PlaneLike[]): Vec3 | null {
  if (planes.length !== 3) return null;
  const n = planes.map((p) => unit(p.normal));
  if (!n[0] || !n[1] || !n[2]) return null;
  const [a, b, c] = n as Vec3[];
  const det = dot(a, cross(b, c));
  if (!(Math.abs(det) > 1e-6)) return null;
  const d = [dot(a, planes[0].point), dot(b, planes[1].point), dot(c, planes[2].point)];
  const bc = cross(b, c);
  const ca = cross(c, a);
  const ab = cross(a, b);
  const out = [0, 1, 2].map((i) => (d[0] * bc[i] + d[1] * ca[i] + d[2] * ab[i]) / det) as Vec3;
  return out.every(Number.isFinite) ? out : null;
}

/** 面が `point` を通るように、カメラを法線方向にだけ動かす（ズーム・パンは変わらない）。 */
export function shiftToPoint(
  camera: { focalPoint: ArrayLike<number>; position: ArrayLike<number>; viewPlaneNormal: ArrayLike<number> },
  point: ArrayLike<number>,
): { focalPoint: Vec3; position: Vec3 } | null {
  const n = unit(camera.viewPlaneNormal);
  if (!n) return null;
  const d = dot(n, [point[0] - camera.focalPoint[0], point[1] - camera.focalPoint[1], point[2] - camera.focalPoint[2]]);
  const move = (p: ArrayLike<number>): Vec3 => [p[0] + n[0] * d, p[1] + n[1] * d, p[2] + n[2] * d];
  return { focalPoint: move(camera.focalPoint), position: move(camera.position) };
}
