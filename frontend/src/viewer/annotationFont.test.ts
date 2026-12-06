/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 注釈の文字サイズ・書体が、上流の ToolStyle が実際に読む位置へ入ることの検査（実物の ToolStyle を使う）。
import { afterEach, describe, expect, it } from "vitest";
import { annotation as csAnnotation } from "@cornerstonejs/tools";
import { mergeAnnotationFont, parseAnnotationFont, ANNOTATION_FONT_SIZE } from "./annotationFont";

/** `applyGlobalAnnotationStyle` と同じ手順（既定を読み、global にマージして戻す）を実物の ToolStyle に対して行う。 */
function applyGlobalAnnotationStyle(st: { fontSizePx?: number; fontFamilyKey?: string }): void {
  const cur = style().getDefaultToolStyles();
  const g = mergeAnnotationFont(cur.global, st);
  if (g) style().setDefaultToolStyles({ ...cur, global: g });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const style = () => csAnnotation.config.style as any;
const read = (prop: string) => style().getStyleProperty(prop, { toolName: "RectangleROI" });

const initial = JSON.parse(JSON.stringify(style().getDefaultToolStyles()));
afterEach(() => style().setDefaultToolStyles(JSON.parse(JSON.stringify(initial))));

describe("parseAnnotationFont", () => {
  it("既定は 14px・既定の書体", () => {
    expect(parseAnnotationFont(undefined)).toEqual({ fontSizePx: ANNOTATION_FONT_SIZE.default, fontFamilyKey: "default" });
  });
  it("範囲内の値と既知の書体を読む", () => {
    expect(parseAnnotationFont({ "roi.annotationFontSize": "24", "roi.annotationFontFamily": "mono" })).toEqual({
      fontSizePx: 24,
      fontFamilyKey: "mono",
    });
  });
  it("範囲外・非数・未知の書体は既定へ倒す（負例）", () => {
    for (const bad of ["0", "-3", "7", "49", "abc", ""]) {
      expect(parseAnnotationFont({ "roi.annotationFontSize": bad }).fontSizePx, bad).toBe(14);
    }
    expect(parseAnnotationFont({ "roi.annotationFontFamily": "comic" }).fontFamilyKey).toBe("default");
  });
});

describe("mergeAnnotationFont（実物の ToolStyle）", () => {
  it("上流が読む位置へ入り、既存の既定（色・表示）を消さない", () => {
    expect(read("textBoxFontSize")).toBe("14px");
    applyGlobalAnnotationStyle({ fontSizePx: 24, fontFamilyKey: "mincho" });
    expect(read("textBoxFontSize")).toBe("24px");
    expect(read("textBoxFontFamily")).toContain("Mincho");
    expect(read("color")).toBe("rgb(255, 255, 0)");
    expect(read("textBoxVisibility")).toBe(true);
  });
  it("範囲外は無視して直前の値を保つ（負例）", () => {
    applyGlobalAnnotationStyle({ fontSizePx: 24 });
    applyGlobalAnnotationStyle({ fontSizePx: 0 });
    applyGlobalAnnotationStyle({ fontSizePx: 999 });
    expect(read("textBoxFontSize")).toBe("24px");
  });
  it("書体を「既定」へ戻すと上流の既定に戻る", () => {
    applyGlobalAnnotationStyle({ fontFamilyKey: "gothic" });
    applyGlobalAnnotationStyle({ fontFamilyKey: "default" });
    expect(read("textBoxFontFamily")).toBe("Helvetica Neue, Helvetica, Arial, sans-serif");
  });
});
