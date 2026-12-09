/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import {
  SCULPT_REFERENCED_TOOL_NAMES,
  guardSculptor,
  sculptorToolConfig,
  canSplineFit,
  contourToolConfig,
  ensureSplineInstance,
  CONTOUR_TOOL_NAMES,
  isSplineFitted,
  setSplineFitOn,
  toggleSplineFit,
  isClosedContourTool,
  isOpenContourTool,
  forceTextBoxOnOpenContour,
  openContour,
  splineTypeFor,
  supportsSplineFit,
  cancelContourDrawing,
  limitPreviewToDrawnAnnotation,
} from "./roiContourTools";
import { hasShapeCalipers } from "./roiRead";
import { buildAnnotationData, toSavedRoi } from "./roiPersistence";

describe("輪郭系 ROI ツールの分類", () => {
  it("閉じる方だけを面として扱う", () => {
    expect(isClosedContourTool(CONTOUR_TOOL_NAMES.polygon)).toBe(true);
    expect(isClosedContourTool(CONTOUR_TOOL_NAMES.freehand)).toBe(true);
    expect(isClosedContourTool(CONTOUR_TOOL_NAMES.polyline)).toBe(false);
    expect(isClosedContourTool(CONTOUR_TOOL_NAMES.freeLine)).toBe(false);
  });

  it("開く方は線として扱う", () => {
    expect(isOpenContourTool(CONTOUR_TOOL_NAMES.polyline)).toBe(true);
    expect(isOpenContourTool(CONTOUR_TOOL_NAMES.freeLine)).toBe(true);
    expect(isOpenContourTool(CONTOUR_TOOL_NAMES.polygon)).toBe(false);
  });

  it("長径・短径は閉じた輪郭にだけ出す（開いた線には出さない）", () => {
    expect(hasShapeCalipers(CONTOUR_TOOL_NAMES.polygon)).toBe(true);
    expect(hasShapeCalipers(CONTOUR_TOOL_NAMES.freehand)).toBe(true);
    expect(hasShapeCalipers(CONTOUR_TOOL_NAMES.polyline)).toBe(false);
    expect(hasShapeCalipers(CONTOUR_TOOL_NAMES.freeLine)).toBe(false);
  });

  it("スプライン Fit が効くのはポリゴン系だけ（フリーハンドは点が密で意味が無い）", () => {
    expect(supportsSplineFit(CONTOUR_TOOL_NAMES.polygon)).toBe(true);
    expect(supportsSplineFit(CONTOUR_TOOL_NAMES.polyline)).toBe(true);
    expect(supportsSplineFit(CONTOUR_TOOL_NAMES.freehand)).toBe(false);
    expect(supportsSplineFit(CONTOUR_TOOL_NAMES.freeLine)).toBe(false);
  });

  it("登録時の設定: ポリゴン系は直線、フリーハンドは閉/開を分ける", () => {
    // **登録は 1 回きり**なので、ここで渡し損ねると後から直せない（実機で踏んだ）
    expect(contourToolConfig(CONTOUR_TOOL_NAMES.polygon)).toEqual({ spline: { type: "LINEAR" } });
    expect(contourToolConfig(CONTOUR_TOOL_NAMES.polyline)).toEqual({ spline: { type: "LINEAR" } });
    expect(contourToolConfig(CONTOUR_TOOL_NAMES.freehand)).toEqual({ allowOpenContours: false });
    expect(contourToolConfig(CONTOUR_TOOL_NAMES.freeLine)).toEqual({ allowOpenContours: true });
    expect(contourToolConfig("EllipticalROI")).toEqual({});
  });

  it("スプライン Fit の ON/OFF が補間方法に対応する", () => {
    expect(splineTypeFor(false)).toBe("LINEAR");
    expect(splineTypeFor(true)).toBe("CATMULLROM");
  });
});

/** ポリゴン系 ROI の作りかけ（スプライン情報つき）。 */
const polygonAnnotation = (type = "LINEAR", tool: string = CONTOUR_TOOL_NAMES.polygon) => ({
  metadata: { toolName: tool },
  data: { spline: { type, instance: { closed: true } }, handles: { points: [] } },
  invalidated: false,
});

describe("スプライン Fit（選択中の ROI への操作）", () => {
  it("ポリゴン系にだけ適用できる", () => {
    expect(canSplineFit(polygonAnnotation())).toBe(true);
    expect(canSplineFit(polygonAnnotation("LINEAR", CONTOUR_TOOL_NAMES.polyline))).toBe(true);
    // フリーハンド・楕円などは対象外
    expect(canSplineFit(polygonAnnotation("LINEAR", CONTOUR_TOOL_NAMES.freehand))).toBe(false);
    expect(canSplineFit({ metadata: { toolName: "EllipticalROI" }, data: {} })).toBe(false);
    // spline 情報が無いものも対象外
    expect(canSplineFit({ metadata: { toolName: CONTOUR_TOOL_NAMES.polygon }, data: {} })).toBe(false);
  });

  it("補間インスタンスはツールに作らせる（型を書くだけでは形が変わらないため）", () => {
    const ann = polygonAnnotation();
    const calls: Array<[unknown, string]> = [];
    const fakeTool = {
      createSplineObjectFromType: (a: { data: { spline: unknown } }, type: string) => {
        calls.push([a, type]);
        a.data.spline = { type, instance: { closed: true }, resolution: 20 };
      },
    };
    expect(setSplineFitOn(ann, true, () => fakeTool)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toBe("CATMULLROM");
    expect(ann.data.spline.type).toBe("CATMULLROM");
    expect(ann.invalidated).toBe(true);
    expect(isSplineFitted(ann)).toBe(true);
  });

  it("ツールを引けないときも型だけ残し、**インスタンスは消さない**", () => {
    // 消すと再描画前のヒットテスト（isPointNearCurve）が undefined を触って落ちる（実機で踏んだ）
    const ann = polygonAnnotation();
    expect(setSplineFitOn(ann, true, () => null)).toBe(true);
    expect(ann.data.spline.type).toBe("CATMULLROM");
    expect(ann.data.spline.instance).toBeDefined();
  });

  it("既に同じ状態なら何もしない", () => {
    const ann = polygonAnnotation("CATMULLROM");
    expect(setSplineFitOn(ann, true)).toBe(false);
  });

  it("対象外の ROI には何もしない", () => {
    const ellipse = { metadata: { toolName: "EllipticalROI" }, data: {}, invalidated: false };
    expect(setSplineFitOn(ellipse, true)).toBe(false);
    expect(ellipse.invalidated).toBe(false);
  });

  it("複数選択: 全部が曲線なら解除、そうでなければ適用する", () => {
    const a = polygonAnnotation("CATMULLROM");
    const b = polygonAnnotation("CATMULLROM");
    expect(toggleSplineFit([a, b])).toEqual({ applied: 2, enabled: false, locked: 0 });
    expect(a.data.spline.type).toBe("LINEAR");

    const c = polygonAnnotation("LINEAR");
    const d = polygonAnnotation("CATMULLROM");
    // 混在は曲線に揃える（d は既に曲線なので変更は 1 件）
    expect(toggleSplineFit([c, d])).toEqual({ applied: 1, enabled: true, locked: 0 });
    expect(c.data.spline.type).toBe("CATMULLROM");
  });

  it("対象が 1 つも無ければ enabled=null（呼び出し側が理由を出せる）", () => {
    const ellipse = { metadata: { toolName: "EllipticalROI" }, data: {} };
    expect(toggleSplineFit([ellipse])).toEqual({ applied: 0, enabled: null, locked: 0 });
    expect(toggleSplineFit([])).toEqual({ applied: 0, enabled: null, locked: 0 });
  });
});

describe("復元時の補間インスタンス", () => {
  it("スプライン系なのにインスタンスが無ければツールに作らせる", () => {
    // 保存形から組み立てた直後の姿（type だけある）
    const ann = {
      metadata: { toolName: CONTOUR_TOOL_NAMES.polygon },
      data: { spline: { type: "CATMULLROM" }, handles: { points: [] } },
    };
    const tool = {
      createSplineObjectFromType: (a: { data: { spline: unknown } }, type: string) => {
        a.data.spline = { type, instance: { closed: true }, resolution: 20 };
      },
    };
    expect(ensureSplineInstance(ann, () => tool)).toBe(true);
    expect((ann.data.spline as { instance?: unknown }).instance).toBeDefined();
    expect(ann.data.spline.type).toBe("CATMULLROM");
  });

  it("spline 情報がまったく無い古い保存でも type を補って落とさない", () => {
    // splineType を保存していなかった時代の ROI（これが原因で描画時に落ちた）
    const ann = { metadata: { toolName: CONTOUR_TOOL_NAMES.polyline }, data: { handles: { points: [] } } };
    const tool = {
      createSplineObjectFromType: (a: { data: { spline?: unknown } }, type: string) => {
        a.data.spline = { type, instance: {} };
      },
    };
    expect(ensureSplineInstance(ann, () => tool)).toBe(true);
    expect((ann.data as { spline?: { type?: string } }).spline?.type).toBe("LINEAR");
  });

  it("ツールを引けなくても type だけは持たせる", () => {
    const ann = { metadata: { toolName: CONTOUR_TOOL_NAMES.polygon }, data: {} };
    expect(ensureSplineInstance(ann, () => null)).toBe(false);
    expect((ann.data as { spline?: { type?: string } }).spline?.type).toBe("LINEAR");
  });

  it("スプライン系でないツールには何もしない", () => {
    const ann = { metadata: { toolName: "EllipticalROI" }, data: {} };
    expect(ensureSplineInstance(ann, () => null)).toBe(false);
    expect((ann.data as { spline?: unknown }).spline).toBeUndefined();
  });

  it("contour が無ければ入れ物を作る（描画ループで落ちるのを防ぐ）", () => {
    const ann = {
      metadata: { toolName: CONTOUR_TOOL_NAMES.polygon },
      data: { spline: { type: "LINEAR" }, handles: { points: [] } },
    };
    ensureSplineInstance(ann, () => ({ createSplineObjectFromType: (a: any, type: string) => { a.data.spline = { type, instance: {} }; } }));
    expect((ann.data as { contour?: { closed?: boolean } }).contour).toEqual({ polyline: [], closed: true });
  });

  it("開いた線として復元するときは contour.closed=false", () => {
    const ann = {
      metadata: { toolName: CONTOUR_TOOL_NAMES.polyline },
      data: { spline: { type: "LINEAR" }, isOpenContour: true, handles: { points: [] } },
    };
    ensureSplineInstance(ann, () => null);
    expect((ann.data as { contour?: { closed?: boolean } }).contour?.closed).toBe(false);
  });

  it("既にインスタンスがあれば作り直さない", () => {
    const ann = {
      metadata: { toolName: CONTOUR_TOOL_NAMES.polygon },
      data: { spline: { type: "LINEAR", instance: { tag: "old" } } },
    };
    let called = 0;
    expect(ensureSplineInstance(ann, () => ({ createSplineObjectFromType: () => { called++; } }))).toBe(true);
    expect(called).toBe(0);
    expect((ann.data.spline.instance as { tag: string }).tag).toBe("old");
  });
});

describe("開いた輪郭への矯正", () => {
  it("closed を落とし、開いた輪郭として印を付ける", () => {
    const ann = {
      data: { contour: { closed: true, polyline: [[0, 0, 0]] }, spline: { instance: { closed: true } } },
      invalidated: false,
    };
    openContour(ann);
    expect(ann.data.contour.closed).toBe(false);
    expect(ann.data.spline.instance.closed).toBe(false);
    expect((ann.data as { isOpenContour?: boolean }).isOpenContour).toBe(true);
    expect(ann.invalidated).toBe(true);
  });

  it("データが無くても落ちない", () => {
    expect(() => openContour(undefined)).not.toThrow();
    expect(() => openContour({})).not.toThrow();
  });
});

describe("スプライン Fit の永続化", () => {
  const ctx = {
    sopOf: () => "1.2.3",
    metaOf: () => undefined,
    ct: { c: 0, t: 0 },
  };

  const base = {
    annotationUID: "a1",
    metadata: { toolName: CONTOUR_TOOL_NAMES.polygon, referencedImageId: "wadouri:x" },
    data: {
      handles: { points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] },
      contour: { polyline: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], closed: true },
      spline: { type: "CATMULLROM" },
    },
  };

  it("補間方法を保存する（保存しないと読み直しでカクカクに戻る）", () => {
    const saved = toSavedRoi(base, ctx);
    expect(saved?.splineType).toBe("CATMULLROM");
  });

  it("復元すると同じ補間方法に戻る（インスタンスは持たせない）", () => {
    const saved = toSavedRoi(base, ctx);
    const data = buildAnnotationData(saved!) as { spline?: { type?: string; instance?: unknown } };
    expect(data.spline?.type).toBe("CATMULLROM");
    expect(data.spline?.instance).toBeUndefined();
  });

  it("スプラインでない ROI では splineType を書かない", () => {
    const plain = {
      annotationUID: "a2",
      metadata: { toolName: "EllipticalROI", referencedImageId: "wadouri:x" },
      data: { handles: { points: [[0, 0, 0], [1, 1, 0]] } },
    };
    const saved = toSavedRoi(plain, ctx);
    expect(saved?.splineType).toBeUndefined();
  });

  it("polyline が無い輪郭系 ROI でも contour の入れ物を作る", () => {
    const noPolyline = {
      annotationUID: "a4",
      metadata: { toolName: CONTOUR_TOOL_NAMES.polygon, referencedImageId: "wadouri:x" },
      data: { handles: { points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] }, spline: { type: "LINEAR" } },
    };
    const saved = toSavedRoi(noPolyline, ctx);
    const data = buildAnnotationData(saved!) as { contour?: { closed?: boolean; polyline?: number[][] } };
    expect(data.contour).toEqual({ polyline: [], closed: true });
  });

  it("開いた線は復元しても開いたまま", () => {
    const open = {
      annotationUID: "a3",
      metadata: { toolName: CONTOUR_TOOL_NAMES.polyline, referencedImageId: "wadouri:x" },
      data: {
        handles: { points: [[0, 0, 0], [1, 0, 0]] },
        contour: { polyline: [[0, 0, 0], [1, 0, 0]], closed: false },
        isOpenContour: true,
        spline: { type: "LINEAR" },
      },
    };
    const saved = toSavedRoi(open, ctx);
    expect(saved?.isOpenContour).toBe(true);
    const data = buildAnnotationData(saved!) as { contour?: { closed?: boolean }; isOpenContour?: boolean };
    expect(data.contour?.closed).toBe(false);
    expect(data.isOpenContour).toBe(true);
  });
});

describe("開いた輪郭でも統計の textBox を描かせる差し替え", () => {
  /** `SplineROITool._renderStats` を模したもの（上流は closed でなければ即 return する）。 */
  function fakeTool() {
    const calls: { textLines: string[] }[] = [];
    return {
      calls,
      configuration: { getTextLines: () => ["Length: 38.6 mm", "Mean: 43.2 HU"] },
      getTargetId: () => "imageId:wadouri:x",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      _renderStats: (_a: any, _v: any, _s: any, _t: any) => {
        throw new Error("上流の実装が呼ばれた（差し替えが効いていない）");
      },
    };
  }

  const viewport = {
    worldToCanvas: (p: number[]) => [p[0], p[1]],
    canvasToWorld: (p: number[]) => [p[0], p[1], 0],
  };

  function annotation() {
    return {
      annotationUID: "uid-1",
      data: {
        handles: {
          points: [
            [0, 0, 0],
            [10, 0, 0],
          ],
          textBox: { hasMoved: false, worldPosition: [0, 0, 0], worldBoundingBox: {} },
        },
        // 開いた輪郭。上流はここで抜ける。
        contour: { closed: false },
        spline: { instance: { closed: false } },
      },
    };
  }

  it("🚨 開いた輪郭（closed=false）でも描画まで進む", () => {
    // 上流 `SplineROITool._renderStats` は `if (!data.spline.instance.closed) return;` で
    // **何もせずに抜ける**。差し替えが効いていれば getTextLines が呼ばれ、textBox の位置も決まる。
    const tool = fakeTool();
    expect(forceTextBoxOnOpenContour(tool)).toBe(true);
    let askedForLines = false;
    tool.configuration.getTextLines = () => {
      askedForLines = true;
      return ["Length: 38.6 mm", "Mean: 43.2 HU"];
    };
    const ann = annotation();
    try {
      tool._renderStats(ann, viewport, {}, { visibility: true });
    } catch {
      // 最後の `drawLinkedTextBox` は Cornerstone の SVG 描画で、DOM の無い vitest
      // （environment: "node"）では必ず失敗する。ここで見たいのは**そこまで到達したか**。
    }
    expect(askedForLines).toBe(true);
    // textBox は原点のままではなく、頂点から計算された位置に置かれている。
    expect(ann.data.handles.textBox.worldPosition).not.toEqual([0, 0, 0]);
  });

  it("textBox が非表示なら何もしない", () => {
    const tool = fakeTool();
    forceTextBoxOnOpenContour(tool);
    const ann = annotation();
    const before = JSON.stringify(ann.data.handles.textBox);
    tool._renderStats(ann, viewport, {}, { visibility: false });
    expect(JSON.stringify(ann.data.handles.textBox)).toBe(before);
  });

  it("表示する行が無ければ何もしない", () => {
    const tool = fakeTool();
    tool.configuration.getTextLines = () => [];
    forceTextBoxOnOpenContour(tool);
    const ann = annotation();
    const before = JSON.stringify(ann.data.handles.textBox);
    tool._renderStats(ann, viewport, {}, { visibility: true });
    expect(JSON.stringify(ann.data.handles.textBox)).toBe(before);
  });

  it("差し替え先が無いツールでは false を返す（上流の版が変わったら気付ける）", () => {
    expect(forceTextBoxOnOpenContour({})).toBe(false);
  });
});

describe("追従線を描いている注釈だけに引く", () => {
  /** 上流の renderAnnotationInstance を模す。呼ばれた時点の lastCanvasPoint を記録する。 */
  function fakeTool(editData: Record<string, unknown> | null) {
    const seen: { uid: string; last: unknown }[] = [];
    const tool = {
      editData,
      renderAnnotationInstance(ctx: { annotation: { annotationUID: string } }) {
        seen.push({ uid: ctx.annotation.annotationUID, last: this.editData?.lastCanvasPoint });
        return true;
      },
    };
    return { tool, seen };
  }
  const drawn = { annotationUID: "drawn" };
  const other = { annotationUID: "other" };

  it("描いている注釈では lastCanvasPoint を渡し、他の注釈では隠す", () => {
    const { tool, seen } = fakeTool({ annotation: drawn, lastCanvasPoint: [5, 6] });
    limitPreviewToDrawnAnnotation(tool);
    tool.renderAnnotationInstance({ annotation: drawn });
    tool.renderAnnotationInstance({ annotation: other });
    expect(seen).toEqual([
      { uid: "drawn", last: [5, 6] },
      { uid: "other", last: undefined },
    ]);
    expect(tool.editData?.lastCanvasPoint).toEqual([5, 6]); // 隠したあとで戻る
  });

  it("上流が例外を投げても lastCanvasPoint は戻る", () => {
    const { tool } = fakeTool({ annotation: drawn, lastCanvasPoint: [1, 2] });
    tool.renderAnnotationInstance = () => {
      throw new Error("boom");
    };
    limitPreviewToDrawnAnnotation(tool);
    expect(() => tool.renderAnnotationInstance({ annotation: other })).toThrow("boom");
    expect(tool.editData?.lastCanvasPoint).toEqual([1, 2]);
  });

  it("描画中でない（editData なし）ときはそのまま上流を呼ぶ", () => {
    const { tool, seen } = fakeTool(null);
    limitPreviewToDrawnAnnotation(tool);
    tool.renderAnnotationInstance({ annotation: other });
    expect(seen).toEqual([{ uid: "other", last: undefined }]);
  });
});

describe("ビューポートを壊す前の描画中ツールの後始末", () => {
  function group(tools: Record<string, unknown>) {
    return { getToolInstance: (n: string) => tools[n] };
  }

  it("このビューポートで描画中のツールだけ cancel する", () => {
    const calls: string[] = [];
    const mk = (id: string, vp: string, drawing = true) => ({
      isDrawing: drawing,
      editData: { viewportIdsToRender: [vp] },
      cancel: () => calls.push(id),
    });
    const g = group({
      [CONTOUR_TOOL_NAMES.polyline]: mk("polyline", "vp1"),
      [CONTOUR_TOOL_NAMES.polygon]: mk("polygon", "vp2"), // 別ビューポート
      [CONTOUR_TOOL_NAMES.freehand]: mk("freehand", "vp1", false), // 描画中でない
    });
    cancelContourDrawing(g, "vp1", {} as HTMLDivElement);
    expect(calls).toEqual(["polyline"]);
  });

  it("cancel が失敗しても描画状態を戻す", () => {
    const tool = {
      isDrawing: true,
      editData: { viewportIdsToRender: ["vp1"] } as unknown,
      cancel: () => {
        throw new Error("element is not enabled");
      },
    };
    cancelContourDrawing(group({ [CONTOUR_TOOL_NAMES.polyline]: tool }), "vp1", {} as HTMLDivElement);
    expect(tool.isDrawing).toBe(false);
    expect(tool.editData).toBeNull();
  });
});

describe("輪郭の押し整えの対象", () => {
  it("フリーハンド・フリーライン・取り込みの PlanarFreehand を含み、ポリゴン系（制御点が本体）を含まない", () => {
    expect(SCULPT_REFERENCED_TOOL_NAMES).toContain(CONTOUR_TOOL_NAMES.freehand);
    expect(SCULPT_REFERENCED_TOOL_NAMES).toContain(CONTOUR_TOOL_NAMES.freeLine);
    expect(SCULPT_REFERENCED_TOOL_NAMES).toContain("PlanarFreehandROI");
    expect(SCULPT_REFERENCED_TOOL_NAMES).not.toContain(CONTOUR_TOOL_NAMES.polygon);
    expect(SCULPT_REFERENCED_TOOL_NAMES).not.toContain(CONTOUR_TOOL_NAMES.polyline);
  });
  it("設定は呼ぶたびに別の配列（登録後の書き換えが定数へ及ばない）", () => {
    const a = sculptorToolConfig();
    a.referencedToolNames.push("X");
    expect(sculptorToolConfig().referencedToolNames).not.toContain("X");
    expect(sculptorToolConfig().referencedToolName).toBe(CONTOUR_TOOL_NAMES.freehand);
  });
});

describe("guardSculptor", () => {
  type Ann = { invalidated?: boolean };
  const mkDeps = (store: Record<string, Ann> = {}) => {
    const notified: Ann[] = [];
    return { notified, deps: { getAnnotation: (u: string) => store[u], notifyModified: (a: Ann) => notified.push(a) } };
  };
  type Cb = (e?: unknown) => unknown;

  it("押下: 上流が例外を投げても false を返す（掴まなかった扱い）", () => {
    const tool: { preMouseDownCallback: Cb } = { preMouseDownCallback: () => { throw new TypeError("x"); } };
    guardSculptor(tool as never, mkDeps().deps);
    expect(tool.preMouseDownCallback(undefined)).toBe(false);
  });
  it("押下: 正常なときは上流の戻り値をそのまま返す", () => {
    const t1: { preMouseDownCallback: Cb } = { preMouseDownCallback: () => true };
    guardSculptor(t1 as never, mkDeps().deps);
    expect(t1.preMouseDownCallback(undefined)).toBe(true);
    const t2: { preMouseDownCallback: Cb } = { preMouseDownCallback: () => undefined };
    guardSculptor(t2 as never, mkDeps().deps);
    expect(t2.preMouseDownCallback(undefined)).toBeUndefined();
  });
  it("押下: 前回掴んだ注釈の UID を、押すたびに空にする", () => {
    const tool = { commonData: { activeAnnotationUID: "old" as string | null }, preMouseDownCallback: (_e?: unknown) => undefined as boolean | undefined };
    let seen: string | null = "unset";
    tool.preMouseDownCallback = () => { seen = tool.commonData.activeAnnotationUID; return undefined; };
    guardSculptor(tool as never, mkDeps().deps);
    tool.preMouseDownCallback(undefined);
    expect(seen).toBeNull();
  });
  it("離す: 上流が例外でも、注釈が在れば invalidated を立てて変更を 1 回通知する", () => {
    const store: Record<string, Ann> = { u1: {} };
    const { deps, notified } = mkDeps(store);
    const tool: { commonData: { activeAnnotationUID: string | null }; endCallback: Cb } = {
      commonData: { activeAnnotationUID: "u1" },
      endCallback: () => { throw new TypeError("Cannot set properties of undefined (setting 'invalidated')"); },
    };
    guardSculptor(tool as never, deps);
    expect(() => tool.endCallback({ detail: { element: {} } })).not.toThrow();
    expect(notified).toEqual([store.u1]);
    expect(store.u1.invalidated).toBe(true);
  });
  it("離す: 注釈が無い（消えた）・UID が無いときは通知しない（例外は握る）", () => {
    const { deps, notified } = mkDeps({});
    const tool: { commonData: { activeAnnotationUID: string | null }; endCallback: Cb } = {
      commonData: { activeAnnotationUID: "gone" },
      endCallback: () => { throw new TypeError("x"); },
    };
    guardSculptor(tool as never, deps);
    expect(() => tool.endCallback({})).not.toThrow();
    tool.commonData.activeAnnotationUID = null;
    expect(() => tool.endCallback({})).not.toThrow();
    expect(notified).toEqual([]);
  });
  it("離す: 正常なときは上流だけが走り、自前の通知は飛ばさない（二重にしない）", () => {
    const { deps, notified } = mkDeps({ u1: {} });
    let called = 0;
    const tool: { commonData: { activeAnnotationUID: string | null }; endCallback: Cb } = { commonData: { activeAnnotationUID: "u1" }, endCallback: () => { called++; } };
    guardSculptor(tool as never, deps);
    tool.endCallback({});
    expect(called).toBe(1);
    expect(notified).toEqual([]);
  });
  it("動かす: 上流が例外を投げても握る", () => {
    const tool: { dragCallback: Cb } = { dragCallback: () => { throw new TypeError("x"); } };
    guardSculptor(tool as never, mkDeps().deps);
    expect(() => tool.dragCallback({})).not.toThrow();
  });
  it("コールバックの無いツール・未定義でも落ちない", () => {
    expect(() => guardSculptor({} as never, mkDeps().deps)).not.toThrow();
    expect(() => guardSculptor(undefined, mkDeps().deps)).not.toThrow();
  });
});
