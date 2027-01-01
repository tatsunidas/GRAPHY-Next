/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 外部（main の中継）からの 3D の切り抜きの箱の指定。表示だけで、元の画素・計測は変えない。
 * 返すのは数値と真偽だけ（座標系の UID は返さない）。
 */
import type { BoxExtent, PatientBox, Vec } from "../viewer/patientBox";

export interface ClipBoxView {
  getClipBox(): PatientBox | null;
  setClipBox(box: PatientBox): BoxExtent;
}

/** 返す形（中心と大きさ・mm。大きさは画像の 3 軸の外形）。 */
export function clipBoxState(box: PatientBox): { centerMm: number[]; sizeMm: number[] } {
  const r = (v: Vec) => v.map((x) => Math.round(x * 1000) / 1000);
  return { centerMm: r(box.center), sizeMm: r(box.size) };
}

const vec = (v: unknown, ok: (x: number) => boolean): Vec | null =>
  Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Math.abs(x) <= 100000 && ok(x)) ? [v[0], v[1], v[2]] : null;

export function executeClipBoxCommand(
  deps: { view: ClipBoxView | null; /** 箱のハンドルと欄を出す（何が変わったかを利用者に見せる）。 */ show: () => void },
  cmd: { kind: string; params?: unknown },
): { ok: boolean; data?: Record<string, unknown>; error?: string } {
  if (cmd.kind !== "set3dClipBox") return { ok: false, error: "bad-command" };
  const previous = deps.view?.getClipBox();
  if (!deps.view || !previous) return { ok: false, error: "no-volume" };
  const p = (cmd.params ?? {}) as { centerMm?: unknown; sizeMm?: unknown };
  const center = p.centerMm === undefined ? previous.center : vec(p.centerMm, Number.isFinite);
  if (!center) return { ok: false, error: "bad-param:centerMm" };
  const size = p.sizeMm === undefined ? previous.size : vec(p.sizeMm, (x) => x > 0);
  if (!size) return { ok: false, error: "bad-param:sizeMm" };
  if (p.centerMm === undefined && p.sizeMm === undefined) return { ok: false, error: "bad-param:sizeMm" };
  const res = deps.view.setClipBox({ ...previous, center, size });
  if (!res.ok) return { ok: false, error: res.reason === "empty" ? "outside-volume" : "bad-param:sizeMm" };
  deps.show();
  return {
    ok: true,
    data: { clipBox: clipBoxState(deps.view.getClipBox()!), previousClipBox: clipBoxState(previous), clamped: res.clamped.some(Boolean) },
  };
}
