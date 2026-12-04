// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { CrossPointMarker } from "./CrossPointMarker";
import type { TileStatus } from "./crossPoint";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const dict: Record<string, string> = {
  "viewer2d.crossPoint.off": "◎ {{mm}} mm",
  "viewer2d.crossPoint.out": "範囲外",
  "viewer2d.crossPoint.foreignNone": "座標系が異なる",
  "viewer2d.crossPoint.foreignStale": "記録が古い",
  "viewer2d.crossPoint.foreignNoInverse": "逆向き不可",
  "viewer2d.crossPoint.viaRecord": "位置合わせに基づく",
  "viewer2d.crossPoint.viaSro": "SRO に基づく",
};
const t = (k: string, p?: Record<string, string | number>) => (dict[k] ?? k).replace("{{mm}}", String(p?.mm ?? ""));

function render(status: TileStatus, x = 0, y = 0): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    createRoot(host).render(<CrossPointMarker status={status} x={x} y={y} t={t} />);
  });
  return host;
}

describe("CrossPointMarker（既定のまま描く）", () => {
  it("on: 点の位置に十字（4 本の線）が出る", () => {
    const h = render({ kind: "on" }, 120.5, 80.25);
    const svg = h.querySelector('[data-testid="cross-point-marker"]')!;
    expect(svg.getAttribute("data-status")).toBe("on");
    expect(svg.getAttribute("data-x")).toBe("120.50");
    expect(svg.getAttribute("data-y")).toBe("80.25");
    expect(svg.querySelectorAll("line").length).toBe(4);
  });
  it("off: 面までの距離（mm）を文で出し、十字は出さない", () => {
    const h = render({ kind: "off", distMm: 12.04 });
    expect(h.textContent).toBe("◎ 12.0 mm");
    expect(h.querySelectorAll("line").length).toBe(0);
  });
  it("out・foreign: 理由を出す", () => {
    expect(render({ kind: "out" }).textContent).toBe("範囲外");
    expect(render({ kind: "foreign", samePatient: true }).textContent).toBe("座標系が異なる");
  });
  it("none・nogeom: 何も描かない（負例）", () => {
    expect(render({ kind: "none" }).querySelector("svg")).toBeNull();
    expect(render({ kind: "nogeom" }).querySelector("svg")).toBeNull();
  });
  it("位置合わせを通した印は破線で、基づく元の注記が付く（実線の同じ座標系とは区別できる）", () => {
    const plain = render({ kind: "on" }, 10, 20).querySelector("g")!;
    expect(plain.getAttribute("stroke-dasharray")).toBeNull();
    const h = render({ kind: "on", via: "record" }, 10, 20);
    expect(h.querySelector("g")!.getAttribute("stroke-dasharray")).toBe("3 2");
    expect(h.querySelector("svg")!.getAttribute("data-via")).toBe("record");
    expect(h.textContent).toBe("位置合わせに基づく");
    expect(render({ kind: "on", via: "sro" }).textContent).toBe("SRO に基づく");
  });
  it("面外・範囲外でも、位置合わせに基づくなら注記が付く", () => {
    expect(render({ kind: "off", distMm: 3.0, via: "record" }).textContent).toBe("◎ 3.0 mm　位置合わせに基づく");
    expect(render({ kind: "out", via: "sro" }).textContent).toBe("範囲外　SRO に基づく");
  });
  it("写せない理由（none・stale・noInverse）ごとに違う文を出す", () => {
    expect(render({ kind: "foreign", samePatient: true, reason: "none" }).textContent).toBe("座標系が異なる");
    expect(render({ kind: "foreign", samePatient: true, reason: "stale" }).textContent).toBe("記録が古い");
    expect(render({ kind: "foreign", samePatient: true, reason: "noInverse" }).textContent).toBe("逆向き不可");
  });
});
