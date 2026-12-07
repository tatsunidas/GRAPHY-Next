import { describe, expect, it } from "vitest";
import { ARROW_ONLY_MARK } from "./roiKind";
import { annotationToGsps, arrowHead, ownTextOf, type GspsAnnotationInput } from "./gspsExport";

const id = (w: [number, number, number][]): [number, number][] => w.map((p) => [p[0], p[1]]);
function base(over: Partial<GspsAnnotationInput>): GspsAnnotationInput {
  return { tool: "Length", handles: [], polyline: [], rowCos: [1, 0, 0], colCos: [0, 1, 0], toPx: id, ...over };
}

describe("annotationToGsps", () => {
  it("矢印: 軸（2 点）＋矢じり（3 点）＋尾に文字。先端は handles[0]", () => {
    const r = annotationToGsps(base({ tool: "ArrowAnnotate", handles: [[10, 10, 0], [60, 10, 0]], ownText: "病変" }));
    expect(r.graphics).toHaveLength(2);
    expect(r.graphics[0]).toEqual({ type: "POLYLINE", points: [10, 10, 60, 10] });
    const head = r.graphics[1].points;
    expect(head).toHaveLength(6);
    expect([head[2], head[3]]).toEqual([10, 10]); // 矢じりの中央は先端
    expect(head[0]).toBeGreaterThan(10); // 翼は尾の側へ開く
    expect(r.texts).toEqual([{ text: "病変", anchorX: 60, anchorY: 10 }]);
  });

  it("文字なしの矢は文字を書かない。ROI 名があれば名前を書く", () => {
    const none = annotationToGsps(base({ tool: "ArrowAnnotate", handles: [[0, 0, 0], [30, 0, 0]], ownText: "" }));
    expect(none.texts).toEqual([]);
    expect(none.graphics).toHaveLength(2);
    const named = annotationToGsps(base({ tool: "ArrowAnnotate", handles: [[0, 0, 0], [30, 0, 0]], ownText: "", label: "名前A" }));
    expect(named.texts[0].text).toBe("名前A");
  });

  it("矢の長さ 0 は軸だけ（矢じりは作らない）", () => {
    expect(arrowHead([5, 5], [5, 5])).toBeNull();
    expect(annotationToGsps(base({ tool: "ArrowAnnotate", handles: [[5, 5, 0], [5, 5, 0]] })).graphics).toHaveLength(1);
  });

  it("目印（ZWSP）は文字として漏れない", () => {
    expect(ownTextOf(`${ARROW_ONLY_MARK}`)).toBe("");
    expect(ownTextOf(`a${ARROW_ONLY_MARK}b`)).toBe("ab");
    expect(ownTextOf("   ")).toBe("");
    expect(ownTextOf(undefined)).toBe("");
  });

  it("Label は位置に文字だけ（図形なし）", () => {
    const r = annotationToGsps(base({ tool: "Label", handles: [[7, 8, 0]], ownText: "メモ" }));
    expect(r.graphics).toEqual([]);
    expect(r.texts).toEqual([{ text: "メモ", anchorX: 7, anchorY: 8 }]);
  });

  it("長さ・Bidirectional・Angle・Cobb", () => {
    const len = annotationToGsps(base({ tool: "Length", handles: [[0, 0, 0], [10, 0, 0]], statsText: "10 mm" }));
    expect(len.graphics).toEqual([{ type: "POLYLINE", points: [0, 0, 10, 0] }]);
    expect(len.texts).toEqual([{ text: "10 mm", anchorX: 5, anchorY: 0 }]);
    const bi = annotationToGsps(base({ tool: "Bidirectional", handles: [[0, 0, 0], [10, 0, 0], [5, -2, 0], [5, 2, 0]] }));
    expect(bi.graphics).toHaveLength(2);
    expect(bi.texts).toEqual([]); // 文字にする値が無ければ書かない
    const ang = annotationToGsps(base({ tool: "Angle", handles: [[0, 0, 0], [5, 5, 0], [10, 0, 0]] }));
    expect(ang.graphics).toEqual([{ type: "POLYLINE", points: [0, 0, 5, 5, 10, 0] }]);
    const cobb = annotationToGsps(base({ tool: "CobbAngle", handles: [[0, 0, 0], [4, 0, 0], [0, 3, 0], [4, 4, 0]] }));
    expect(cobb.graphics).toHaveLength(2);
  });

  it("点・Probe は POINT", () => {
    for (const tool of ["Probe", "GraphyPointROI", "DragProbe"]) {
      const r = annotationToGsps(base({ tool, handles: [[3, 4, 0]], label: "P1" }));
      expect(r.graphics).toEqual([{ type: "POINT", points: [3, 4] }]);
      expect(r.texts[0].text).toBe("P1");
    }
  });

  it("矩形・楕円・円は閉じた多角形（先頭点を末尾に置く）", () => {
    const rect = annotationToGsps(base({ tool: "RectangleROI", handles: [[0, 0, 0], [10, 0, 0], [10, 5, 0], [0, 5, 0]] }));
    const rp = rect.graphics[0].points;
    expect(rp).toHaveLength(10);
    expect([rp[0], rp[1]]).toEqual([rp[8], rp[9]]);
    const ell = annotationToGsps(base({ tool: "EllipticalROI", handles: [[0, 5, 0], [0, -5, 0], [10, 0, 0], [-10, 0, 0]] }));
    expect(ell.graphics[0].points).toHaveLength((72 + 1) * 2);
    const cir = annotationToGsps(base({ tool: "CircleROI", handles: [[0, 0, 0], [5, 0, 0]] }));
    const cp = cir.graphics[0].points;
    expect(cp).toHaveLength((72 + 1) * 2);
    // 全頂点が中心から半径 5
    for (let i = 0; i < cp.length; i += 2) expect(Math.hypot(cp[i], cp[i + 1])).toBeCloseTo(5, 6);
  });

  it("自由曲線は閉じる／開いた線は閉じない", () => {
    const poly: [number, number, number][] = [[0, 0, 0], [10, 0, 0], [10, 10, 0]];
    const closed = annotationToGsps(base({ tool: "GraphyFreehandROI", polyline: poly, handles: [] }));
    expect(closed.graphics[0].points).toHaveLength(8);
    const open = annotationToGsps(base({ tool: "GraphyPolylineROI", polyline: poly, handles: [] }));
    expect(open.graphics[0].points).toHaveLength(6);
    const openSpline = annotationToGsps(base({ tool: "PlanarFreehandROI", closed: false, polyline: poly }));
    expect(openSpline.graphics[0].points).toHaveLength(6);
  });

  it("負例: 点が足りない・空の注釈は何も作らない", () => {
    expect(annotationToGsps(base({ tool: "Length", handles: [[0, 0, 0]] }))).toEqual({ graphics: [], texts: [] });
    expect(annotationToGsps(base({ tool: "ArrowAnnotate", handles: [[0, 0, 0]] }))).toEqual({ graphics: [], texts: [] });
    expect(annotationToGsps(base({ tool: "EllipticalROI", handles: [[0, 0, 0]] }))).toEqual({ graphics: [], texts: [] });
    expect(annotationToGsps(base({ tool: "Label", handles: [[0, 0, 0]], ownText: "" }))).toEqual({ graphics: [], texts: [] });
  });

  it("画素座標へ写せない頂点は落とす（変換が空なら何も作らない）", () => {
    const none = annotationToGsps(base({ tool: "Length", handles: [[0, 0, 0], [1, 1, 0]], toPx: () => [] }));
    expect(none).toEqual({ graphics: [], texts: [] });
  });
});
