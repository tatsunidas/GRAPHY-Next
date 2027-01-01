import { describe, expect, it } from "vitest";
import { fitReference } from "./referenceFit";

describe("fitReference", () => {
  it("物理の寸法が正方形なら、画素の間隔が違っても正方形に描く", () => {
    // 160×40 画素、0.5×2.0 mm → 80×80 mm
    const f = fitReference(800, 600, 160, 40, 0.5, 2);
    expect(160 * f.scaleX).toBeCloseTo(600);
    expect(40 * f.scaleY).toBeCloseTo(600);
    expect(f.offsetX).toBeCloseTo(100);
    expect(f.offsetY).toBeCloseTo(0);
  });

  it("間隔が縦横同じなら、画素を正方形で描く", () => {
    const f = fitReference(800, 600, 160, 40, 0.7, 0.7);
    expect(f.scaleX).toBeCloseTo(f.scaleY);
    expect(f.scaleX).toBeCloseTo(5);
  });
});
