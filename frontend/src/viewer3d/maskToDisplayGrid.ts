/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D の ROI（密な labelmap）を、表示しているボリュームの格子に引き直す。
 *
 * <p>表示格子の各ボクセル中心を患者座標（LPS・mm）に直し、ROI 格子の最寄りのボクセルを読む。
 * ROI の外（格子の外）は 0。不等間隔シリーズの補間格子のように 2 つの格子が違っても、同じ患者座標で突き合わせる。
 */
import type { LabelVolume, VolumeGeom } from "../viewer/labelVolume";
import { sameGeom } from "./volumeCutSet";

export function maskToDisplayGrid(lv: LabelVolume, target: VolumeGeom): Uint8Array {
  if (sameGeom(lv.geom, target) && lv.data.length === target.dims[0] * target.dims[1] * target.dims[2]) return Uint8Array.from(lv.data, (v) => (v !== 0 ? 1 : 0));
  const [tx, ty, tz] = target.dims;
  const out = new Uint8Array(tx * ty * tz);
  const { dims: [sx, sy, sz], spacing: sp, origin: so, direction: sd } = lv.geom;
  const { spacing: tsp, origin: to, direction: td } = target;
  // 表示格子の添字 (i,j,k) → 患者座標 → ROI 格子の添字（連続値）。direction は正規直交（列が軸）。
  // m[n][c]: 表示の添字 c が ROI の添字 n に寄与する量。b[n]: 定数項。
  const m: number[][] = [0, 1, 2].map((n) => [0, 1, 2].map((c) => {
    let acc = 0;
    for (let a = 0; a < 3; a++) acc += sd[a * 3 + n] * td[a * 3 + c] * tsp[c];
    return acc / sp[n];
  }));
  const b: number[] = [0, 1, 2].map((n) => {
    let acc = 0;
    for (let a = 0; a < 3; a++) acc += sd[a * 3 + n] * (to[a] - so[a]);
    return acc / sp[n];
  });
  let index = 0;
  for (let k = 0; k < tz; k++) {
    for (let j = 0; j < ty; j++) {
      const r0 = m[0][1] * j + m[0][2] * k + b[0];
      const r1 = m[1][1] * j + m[1][2] * k + b[1];
      const r2 = m[2][1] * j + m[2][2] * k + b[2];
      for (let i = 0; i < tx; i++, index++) {
        const a = Math.round(m[0][0] * i + r0);
        const bb = Math.round(m[1][0] * i + r1);
        const c = Math.round(m[2][0] * i + r2);
        if (a < 0 || bb < 0 || c < 0 || a >= sx || bb >= sy || c >= sz) continue;
        if (lv.data[(c * sy + bb) * sx + a] !== 0) out[index] = 1;
      }
    }
  }
  return out;
}
