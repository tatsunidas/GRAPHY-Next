/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 3D の「物体を回す」モードでは、画面上の世界座標が患者座標とずれる。その往復（剛体変換）。 */
import type { Ray } from "./measure3d";

type V3 = [number, number, number];
export type Transform = (p: V3) => V3;

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** 剛体変換（回転＋平行移動）の逆。回転の列は、基底の写り先から取る。 */
export function rigidInverse(forward: Transform): Transform {
  const o = forward([0, 0, 0]);
  const cols = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as V3[]).map((e) => sub(forward(e), o));
  return (w) => {
    const d = sub(w, o);
    return [dot(cols[0], d), dot(cols[1], d), dot(cols[2], d)];
  };
}

/** 画面の世界座標のレイを、患者座標のレイにする。 */
export function rayToPatient(ray: Ray, forward: Transform): Ray {
  const inv = rigidInverse(forward);
  const origin = inv(ray.origin);
  const tip = inv([ray.origin[0] + ray.dir[0], ray.origin[1] + ray.dir[1], ray.origin[2] + ray.dir[2]]);
  return { origin, dir: sub(tip, origin) };
}
