/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 注釈（計測・ROI の値や統計を出す枠）の文字サイズ・書体の設定。純ロジック。
 * `cornerstoneSetup.ts` は読み込むと画像ローダーのワーカーまで引くので、検査しやすいよう分けてある。
 */

/** 注釈の文字サイズ（px）の範囲と既定。既定は上流の `textBoxFontSize` と同じ 14。 */
export const ANNOTATION_FONT_SIZE = { min: 8, max: 48, default: 14 } as const;

/** 上流の `textBoxFontFamily` の既定（`ToolStyle`）。「既定」を選び直したときに戻す値。 */
const UPSTREAM_FONT_FAMILY = "Helvetica Neue, Helvetica, Arial, sans-serif";

/** 注釈の書体の選択肢（設定値 → CSS の font-family）。`default` は上流の既定を使う（キーを入れない）。 */
export const ANNOTATION_FONT_FAMILIES: Record<string, string | null> = {
  default: null,
  gothic: '"Noto Sans JP", "Hiragino Sans", "Yu Gothic", Meiryo, sans-serif',
  mincho: '"Noto Serif JP", "Hiragino Mincho ProN", "Yu Mincho", serif',
  mono: 'ui-monospace, "Noto Sans Mono", monospace',
};

/** 設定値（文字列・未知・範囲外）から、注釈の文字サイズ・書体を安全に解釈する。純関数。 */
export function parseAnnotationFont(settings: Record<string, string> | undefined): {
  fontSizePx: number;
  fontFamilyKey: string;
} {
  const n = Number(settings?.["roi.annotationFontSize"]);
  const ok = Number.isFinite(n) && n >= ANNOTATION_FONT_SIZE.min && n <= ANNOTATION_FONT_SIZE.max;
  const f = settings?.["roi.annotationFontFamily"] ?? "default";
  return {
    fontSizePx: ok ? Math.round(n) : ANNOTATION_FONT_SIZE.default,
    fontFamilyKey: f in ANNOTATION_FONT_FAMILIES ? f : "default",
  };
}


/**
 * 上流の既定の `global` に文字の既定をマージして返す（変えるものが無ければ undefined）。
 * ⚠ 上流の既定は `{ global: {...} }` の形で、読まれるのは `global`（とツール名の下）だけ。
 * 色・線幅の既定（`applyGlobalAnnotationStyle`）は最上位に書いており、この形では読まれない
 * （ToolStyle 単体で確認。実アプリでの効き方は未確認）。文字は読まれる位置へ書く。
 */
export function mergeAnnotationFont(
  global: Record<string, unknown> | undefined,
  style: { fontSizePx?: number; fontFamilyKey?: string },
): Record<string, unknown> | undefined {
  const g: Record<string, unknown> = { ...(global ?? {}) };
  let changed = false;
  if (
    typeof style.fontSizePx === "number" &&
    style.fontSizePx >= ANNOTATION_FONT_SIZE.min &&
    style.fontSizePx <= ANNOTATION_FONT_SIZE.max
  ) {
    g.textBoxFontSize = `${style.fontSizePx}px`;
    changed = true;
  }
  if (style.fontFamilyKey !== undefined && style.fontFamilyKey in ANNOTATION_FONT_FAMILIES) {
    // default は上流の既定へ戻す（以前に選んだ書体を残さない）。
    g.textBoxFontFamily = ANNOTATION_FONT_FAMILIES[style.fontFamilyKey] ?? UPSTREAM_FONT_FAMILY;
    changed = true;
  }
  return changed ? g : undefined;
}
