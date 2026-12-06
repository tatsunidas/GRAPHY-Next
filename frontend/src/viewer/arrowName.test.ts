import { describe, expect, it, vi, beforeEach } from "vitest";

const labels = new Map<string, string>();
const display = { placement: "beside" as "off" | "beside" | "corner", detail: "compact" as "compact" | "full" | "nameOnly", showName: false, selectedOnly: false };
let anns: Array<{ annotationUID: string; data: { text?: string } }> = [];

vi.mock("./roiMaskStore", () => ({ getRoiMaskMeta: (uid: string) => (labels.has(uid) ? { label: labels.get(uid) } : undefined) }));
vi.mock("./roiStatsDisplay", async (orig) => ({ ...(await orig<typeof import("./roiStatsDisplay")>()), getRoiStatsDisplay: () => display }));
vi.mock("./textAnnotationPrompt", () => ({ promptAnnotationText: vi.fn() }));
vi.mock("@cornerstonejs/tools", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  annotation: { state: { getAnnotations: () => anns } },
}));

import { installArrowName } from "./textAnnotationTools";
import { nameToShow } from "./roiStatsDisplay";

beforeEach(() => {
  labels.clear();
  Object.assign(display, { placement: "beside", detail: "compact", showName: false });
  anns = [];
});

describe("nameToShow", () => {
  it("名前のみ・名前を表示が ON で ROI 脇なら名前、それ以外・空の名前は出さない", () => {
    expect(nameToShow({ placement: "beside", detail: "nameOnly", showName: false }, "病変")).toBe("病変");
    expect(nameToShow({ placement: "beside", detail: "compact", showName: true }, "病変")).toBe("病変");
    expect(nameToShow({ placement: "beside", detail: "compact", showName: false }, "病変")).toBeUndefined();
    expect(nameToShow({ placement: "corner", detail: "nameOnly", showName: true }, "病変")).toBeUndefined();
    expect(nameToShow({ placement: "off", detail: "nameOnly", showName: true }, "病変")).toBeUndefined();
    expect(nameToShow({ placement: "beside", detail: "nameOnly", showName: true }, "  ")).toBeUndefined();
    expect(nameToShow({ placement: "beside", detail: "nameOnly", showName: true }, undefined)).toBeUndefined();
  });
});

function tool(render: (el: unknown, h: unknown) => unknown) {
  const instance = { renderAnnotation: render, getToolName: () => "ArrowAnnotate" };
  installArrowName(instance);
  return instance;
}
const enabled = { viewport: { element: {} } };

describe("installArrowName", () => {
  it("描画中だけ、文字なしの矢の text が名前になり、描画後は空へ戻る", () => {
    anns = [{ annotationUID: "a", data: { text: "" } }, { annotationUID: "b", data: { text: "所見" } }, { annotationUID: "c", data: {} }];
    labels.set("a", "病変A"); labels.set("b", "名前B"); labels.set("c", "");
    display.showName = true;
    const seen: Record<string, string | undefined> = {};
    const t = tool(() => { for (const a of anns) seen[a.annotationUID] = a.data.text; return "r"; });
    expect(t.renderAnnotation(enabled, {})).toBe("r");
    expect(seen).toEqual({ a: "病変A", b: "所見", c: undefined }); // 文字ありは名前を足さない・名前が空は何も出さない
    expect(anns.map((a) => a.data.text)).toEqual(["", "所見", undefined]); // 描画後は戻っている
  });

  it("元の描画が例外を投げても text は戻る", () => {
    anns = [{ annotationUID: "a", data: { text: "" } }];
    labels.set("a", "病変A"); display.detail = "nameOnly";
    const t = tool(() => { throw new Error("boom"); });
    expect(() => t.renderAnnotation(enabled, {})).toThrow("boom");
    expect(anns[0].data.text).toBe("");
  });

  it("負例: 設定が OFF なら名前は入らない・ROI 脇でなくても入らない", () => {
    anns = [{ annotationUID: "a", data: { text: "" } }];
    labels.set("a", "病変A");
    let seen: string | undefined;
    const t = tool(() => { seen = anns[0].data.text; });
    t.renderAnnotation(enabled, {});
    expect(seen).toBe("");
    display.showName = true; display.placement = "corner";
    t.renderAnnotation(enabled, {});
    expect(seen).toBe("");
  });
});
