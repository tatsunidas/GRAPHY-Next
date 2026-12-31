/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it, vi } from "vitest";
import type { PatientBox } from "../viewer/patientBox";
import { executeClipBoxCommand, type ClipBoxView } from "./clipBoxCommand";

const full: PatientBox = { center: [0, 0, 0], size: [100, 80, 60], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], frameOfReferenceUid: "secret" };

function setup() {
  let box = full;
  const view: ClipBoxView = {
    getClipBox: () => box,
    setClipBox(next) {
      if (Math.abs(next.center[0]) > 1000) return { ok: false, reason: "empty" };
      box = next;
      return { ok: true, extent: [0, 1, 0, 1, 0, 1], clamped: [next.size[0] > 100, false, false, false, false, false] };
    },
  };
  const show = vi.fn();
  const run = (params: unknown) => executeClipBoxCommand({ view, show }, { kind: "set3dClipBox", params });
  return { run, show, box: () => box };
}

describe("executeClipBoxCommand", () => {
  it("片方だけでも指定でき、前の値と適用後の値を返す。座標系の UID は返さない", () => {
    const { run, show } = setup();
    const res = run({ sizeMm: [24, 6, 8] });
    expect(res).toEqual({ ok: true, data: { clipBox: { centerMm: [0, 0, 0], sizeMm: [24, 6, 8] }, previousClipBox: { centerMm: [0, 0, 0], sizeMm: [100, 80, 60] }, clamped: false } });
    expect(JSON.stringify(res)).not.toContain("secret");
    expect(show).toHaveBeenCalledOnce();
    expect(run({ centerMm: [1, 2, 3] }).data!.clipBox).toEqual({ centerMm: [1, 2, 3], sizeMm: [24, 6, 8] });
  });

  it("範囲外の値・外に出る箱・引数なしは断り、箱も表示も変えない", () => {
    const { run, show, box } = setup();
    for (const [params, error] of [
      [{}, "bad-param:sizeMm"],
      [{ sizeMm: [0, 1, 1] }, "bad-param:sizeMm"],
      [{ sizeMm: [1, 1] }, "bad-param:sizeMm"],
      [{ sizeMm: [1, 1, 100001] }, "bad-param:sizeMm"],
      [{ centerMm: [0, NaN, 0] }, "bad-param:centerMm"],
      [{ centerMm: [5000, 0, 0] }, "outside-volume"],
    ] as const) {
      expect(run(params)).toEqual({ ok: false, error });
    }
    expect(box()).toBe(full);
    expect(show).not.toHaveBeenCalled();
  });

  it("3D の窓が無ければ no-volume", () => {
    expect(executeClipBoxCommand({ view: null, show: () => {} }, { kind: "set3dClipBox", params: { sizeMm: [1, 1, 1] } })).toEqual({ ok: false, error: "no-volume" });
  });
});
