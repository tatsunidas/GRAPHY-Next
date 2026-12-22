import { describe, expect, it } from "vitest";
import { Centerline3D } from "./centerline";
import { createEndoController } from "./endoscopy";

type V3 = [number, number, number];
const noop = () => undefined;
const sub = () => ({ unsubscribe: noop });

function make() {
  const camera = { setPosition: noop, setFocalPoint: noop, setViewUp: noop, setViewAngle: noop, setClippingRange: noop };
  const interactor = { getInteractorStyle: () => null, setInteractorStyle: noop, onLeftButtonPress: sub, onMouseMove: sub, onLeftButtonRelease: sub, onMouseWheel: sub };
  const renderer = { getRenderWindow: () => ({ getInteractor: () => interactor }), getActiveCamera: () => camera };
  const cl = new Centerline3D();
  // 3 方向に曲がる経路（枠が傾く）。
  for (const p of [[0, 0, 0], [20, 5, 3], [35, 20, 10], [40, 40, 25]] as V3[]) cl.addControlPoint(p);
  const c = createEndoController({ renderer, render: noop }, cl);
  c.start();
  return c;
}
const unit = (v: V3): V3 => {
  const n = Math.hypot(...v);
  return [v[0] / n, v[1] / n, v[2] / n];
};
const angle = (a: V3, b: V3) => (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI;

describe("setLookDirection / setArcMm", () => {
  const dirs: V3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [1, 1, 1], [-2, 1, 0.5]];

  it("指定した向きが、そのまま視線になる（経路の途中の傾いた枠でも）", () => {
    const c = make();
    for (const mm of [0, 20, 40]) {
      c.setArcMm(mm);
      expect(c.getPose()!.arcMm).toBeCloseTo(mm, 6);
      let reached = 0;
      for (const d of dirs) {
        c.setLookDirection(d);
        const got = c.getPose()!.forward as V3;
        const want = unit(d);
        // 上下の限界（±85°）の内側の向きは、そのまま。
        c.resetLook();
        const up = c.getPose()!.up as V3;
        const elevation = (Math.asin(Math.abs(want[0] * up[0] + want[1] * up[1] + want[2] * up[2])) * 180) / Math.PI;
        if (elevation < 84) {
          expect(angle(got, want)).toBeLessThan(0.01);
          reached++;
        }
      }
      expect(reached).toBeGreaterThanOrEqual(4);
    }
  });

  it("真上は 85° に丸める。長さ 0 は無視し、経路の外の位置は端にする", () => {
    const c = make();
    c.setArcMm(10);
    const { up, forward } = c.getPose()!;
    c.setLookDirection(up as V3);
    expect(angle(c.getPose()!.forward as V3, up as V3)).toBeCloseTo(5, 3);
    expect(angle(c.getPose()!.forward as V3, forward as V3)).toBeCloseTo(85, 3);
    const before = c.getPose()!.forward;
    c.setLookDirection([0, 0, 0]);
    expect(c.getPose()!.forward).toEqual(before);
    c.setArcMm(1e9);
    expect(c.getPose()!.arcMm).toBeCloseTo(c.getPose()!.lengthMm, 6);
  });
});
