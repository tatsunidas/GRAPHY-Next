import { describe, expect, it } from "vitest";
import { autoWindowOrFlat } from "./autoWindow";
import { autoWindow } from "./xaFrameExport";

describe("XA の書き出しの自動の窓", () => {
  // 0..999 の傾斜に、明るい外れ値を約 1.2% 足す。
  const values = Float32Array.from({ length: 10_000 }, (_, i) => (i >= 9_880 ? 4000 : i % 1000));

  it("両端 2% を外すので、外れ値に窓が引っ張られない", () => {
    const w = autoWindow(values);
    expect(w.windowCenter + w.windowWidth / 2).toBeLessThan(1000);
  });

  it("表示の自動の窓（1/256）では外れ値が上端になる（対照）", () => {
    const w = autoWindowOrFlat(values)!;
    expect(w.center + w.width / 2).toBe(4000);
  });
});
