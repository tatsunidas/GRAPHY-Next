/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 面の法線と違う向きに積まれたスライス（傾いた撮像など）を、直交した軸の体積にできる形に直す。
 *
 * スライスの面はそのままで、面の中で位置がずれているだけなので、スライスごとに面内を平行移動すればよい
 * （スライス間の補間はしない）。出力の軸は、元の行・列の向きと面の法線になる。
 * 体積は直交した軸を前提に読むため（`makeWorldSampler` は内積で逆写像する）、直さないと値の位置がずれる。
 */
type Vec3 = [number, number, number];

/** これ以下の傾きは直さない（`needsTiltCorrection` と同じ）。 */
const THRESHOLD_DEG = 0.5;

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export interface ShearedStack {
  /** 面内を平行移動したスライス（入力と同じ順）。 */
  slices: Float32Array[];
  cols: number;
  rows: number;
  /** 先頭スライスの (0,0) の画素の患者座標。 */
  origin: Vec3;
  /** 面の法線と積む向きの角（度）。 */
  angleDeg: number;
}

/**
 * @param slices 法線方向に並べ替えた順のモダリティ値。
 * @param ipps   同じ順の ImagePositionPatient。
 * @param iop    ImageOrientationPatient。
 * @param ps     画素間隔 [列方向, 行方向]（mm）。
 * @param padding 元の画像の外に当たる画素の値。
 * @returns 傾いていなければ null。
 */
export function deshearStack(
  slices: readonly Float32Array[],
  ipps: ReadonlyArray<ArrayLike<number>>,
  iop: ArrayLike<number>,
  cols: number,
  rows: number,
  ps: readonly [number, number],
  padding: number,
): ShearedStack | null {
  const r: Vec3 = [iop[0], iop[1], iop[2]];
  const c: Vec3 = [iop[3], iop[4], iop[5]];
  const n: Vec3 = [r[1] * c[2] - r[2] * c[1], r[2] * c[0] - r[0] * c[2], r[0] * c[1] - r[1] * c[0]];
  const first = ipps[0];
  let angleDeg = 0;
  const shifts = ipps.map((p) => {
    const d = [p[0] - first[0], p[1] - first[1], p[2] - first[2]];
    const mmX = dot(d, r), mmY = dot(d, c), mmN = Math.abs(dot(d, n));
    if (mmN > 0) angleDeg = Math.max(angleDeg, (Math.atan(Math.hypot(mmX, mmY) / mmN) * 180) / Math.PI);
    return [mmX / ps[0], mmY / ps[1]];
  });
  if (!(angleDeg > THRESHOLD_DEG)) return null;

  const xs = shifts.map((s) => s[0]), ys = shifts.map((s) => s[1]);
  const minX = Math.min(...xs), minY = Math.min(...ys);
  const outCols = cols + Math.ceil(Math.max(...xs) - minX - 1e-6);
  const outRows = rows + Math.ceil(Math.max(...ys) - minY - 1e-6);

  const out = slices.map((src, k) => {
    const dst = new Float32Array(outCols * outRows);
    const ox = minX - shifts[k][0], oy = minY - shifts[k][1];
    const at = (x: number, y: number) => (x < 0 || y < 0 || x >= cols || y >= rows ? padding : src[y * cols + x]);
    for (let j = 0; j < outRows; j++) {
      const y = j + oy, y0 = Math.floor(y), wy = y - y0;
      for (let i = 0; i < outCols; i++) {
        const x = i + ox, x0 = Math.floor(x), wx = x - x0;
        // 画素の中心が元の画像の半画素より外なら、値は作らない。
        if (x < -0.5 || y < -0.5 || x > cols - 0.5 || y > rows - 0.5) {
          dst[j * outCols + i] = padding;
          continue;
        }
        const x1 = Math.min(cols - 1, Math.max(0, x0 + 1)), xa = Math.min(cols - 1, Math.max(0, x0));
        const y1 = Math.min(rows - 1, Math.max(0, y0 + 1)), ya = Math.min(rows - 1, Math.max(0, y0));
        dst[j * outCols + i] =
          (at(xa, ya) * (1 - wx) + at(x1, ya) * wx) * (1 - wy) + (at(xa, y1) * (1 - wx) + at(x1, y1) * wx) * wy;
      }
    }
    return dst;
  });

  const origin: Vec3 = [0, 1, 2].map((a) => first[a] + r[a] * minX * ps[0] + c[a] * minY * ps[1]) as Vec3;
  return { slices: out, cols: outCols, rows: outRows, origin, angleDeg };
}
