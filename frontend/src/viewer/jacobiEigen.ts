/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 対称 3×3 行列の固有ベクトル（Jacobi 回転）。3 本の単位ベクトルを返す。 */
export function jacobiEigenvectors(a: number[][]): [number, number, number][] {
  // a をコピー（破壊的）。
  const m = a.map((r) => r.slice());
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 50; sweep++) {
    // 最大の非対角要素。
    let p = 0, q = 1;
    let off = Math.abs(m[0][1]);
    if (Math.abs(m[0][2]) > off) { off = Math.abs(m[0][2]); p = 0; q = 2; }
    if (Math.abs(m[1][2]) > off) { off = Math.abs(m[1][2]); p = 1; q = 2; }
    if (off < 1e-12) break;
    const app = m[p][p], aqq = m[q][q], apq = m[p][q];
    const phi = 0.5 * Math.atan2(2 * apq, aqq - app);
    const c = Math.cos(phi), s = Math.sin(phi);
    // 回転を m と v に適用。
    for (let k = 0; k < 3; k++) {
      const mkp = m[k][p], mkq = m[k][q];
      m[k][p] = c * mkp - s * mkq;
      m[k][q] = s * mkp + c * mkq;
    }
    for (let k = 0; k < 3; k++) {
      const mpk = m[p][k], mqk = m[q][k];
      m[p][k] = c * mpk - s * mqk;
      m[q][k] = s * mpk + c * mqk;
    }
    for (let k = 0; k < 3; k++) {
      const vkp = v[k][p], vkq = v[k][q];
      v[k][p] = c * vkp - s * vkq;
      v[k][q] = s * vkp + c * vkq;
    }
  }
  // 固有値 = 対角、固有ベクトル = v の列。
  return [
    [v[0][0], v[1][0], v[2][0]],
    [v[0][1], v[1][1], v[2][1]],
    [v[0][2], v[1][2], v[2][2]],
  ];
}
