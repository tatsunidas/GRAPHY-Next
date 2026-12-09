import { describe, expect, it } from "vitest";
import { exportStlBinary, importStl } from "./mesh3d";

// 原点中心の八面体。面の法線はファイル側ではすべて 0（STL で許される書き方）。
const R = 10;
const AXES: number[][] = [[R, 0, 0], [-R, 0, 0], [0, R, 0], [0, -R, 0], [0, 0, R], [0, 0, -R]];
const FACES = [[0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4], [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5]];

function zeroNormalStl(): ArrayBuffer {
  const lines = ["solid s"];
  for (const face of FACES) {
    lines.push("facet normal 0 0 0", "outer loop", ...face.map((i) => `vertex ${AXES[i].join(" ")}`), "endloop", "endfacet");
  }
  lines.push("endsolid s", "");
  return new TextEncoder().encode(lines.join("\n")).buffer;
}

describe("importStl の法線", () => {
  it("ファイルの面法線（0）を残さず、形はそのまま読む", () => {
    const pd = importStl(zeroNormalStl());
    expect(pd).not.toBeNull();
    expect(pd.getPolys().getData().length).toBe(FACES.length * 4);
    expect(pd.getPoints().getData().length).toBe(FACES.length * 9);
    expect(pd.getCellData().getNormals()).toBeFalsy();
    expect(pd.getPointData().getNormals()).toBeFalsy();
  });

  it("書き出した STL の面法線は、頂点から計算されていて 0 でない", () => {
    const out = exportStlBinary(importStl(zeroNormalStl()));
    const view = new DataView(out!);
    expect(view.getUint32(80, true)).toBe(FACES.length);
    for (let f = 0; f < FACES.length; f++) {
      const o = 84 + f * 50;
      const n = [0, 4, 8].map((d) => view.getFloat32(o + d, true));
      expect(Math.hypot(n[0], n[1], n[2])).toBeGreaterThan(0.5);
    }
  });
});
