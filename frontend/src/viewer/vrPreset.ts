/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * VR プリセット（Cornerstone の `CONSTANTS.VIEWPORT_PRESETS`）の読み取り。色の点 (x, r, g, b)・不透明度の点 (x, o)・陰影のパラメータ。
 * 色・不透明度は `presetToUserLut`（`lutProfile.ts`）で LUT に変換し、LUT と同じ経路で扱う。陰影は Cinematic の設定。
 */
import { CONSTANTS } from "@cornerstonejs/core";
import "./builtinVrPresets";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface ParsedPreset {
  color: { x: number; r: number; g: number; b: number }[];
  opacity: { x: number; o: number }[];
  shade: boolean;
  ambient: number;
  diffuse: number;
  specular: number;
  specularPower: number;
}

/**
 * cornerstone `VIEWPORT_PRESETS` の 1 件（`colorTransfer`/`scalarOpacity` は "count v v v..." 文字列）を
 * パースする。colorTransfer は 4 値組（x,r,g,b）、scalarOpacity は 2 値組（x,o）。
 */
export function parseViewportPreset(name: string): ParsedPreset | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const presets: Any[] = (CONSTANTS as Any)?.VIEWPORT_PRESETS ?? [];
    const p = presets.find((x) => x?.name === name);
    if (!p) return null;
    const nums = (s: string): number[] =>
      String(s ?? "")
        .trim()
        .split(/\s+/)
        .map(Number)
        .filter((v) => !Number.isNaN(v));
    const ct = nums(p.colorTransfer).slice(1); // 先頭は個数
    const so = nums(p.scalarOpacity).slice(1);
    const color: ParsedPreset["color"] = [];
    for (let i = 0; i + 3 < ct.length; i += 4) color.push({ x: ct[i], r: ct[i + 1], g: ct[i + 2], b: ct[i + 3] });
    const opacity: ParsedPreset["opacity"] = [];
    for (let i = 0; i + 1 < so.length; i += 2) opacity.push({ x: so[i], o: so[i + 1] });
    if (!color.length || !opacity.length) return null;
    // 定義の 0 はそのまま使う（`||` だと 0 が既定値に化ける）。読めないときだけ既定値。
    const num = (v: unknown, fallback: number): number => {
      const n = parseFloat(String(v ?? ""));
      return Number.isFinite(n) ? n : fallback;
    };
    return {
      color,
      opacity,
      shade: String(p.shade) === "1" || p.shade === 1,
      ambient: num(p.ambient, 0.1),
      diffuse: num(p.diffuse, 0.9),
      specular: num(p.specular, 0.2),
      specularPower: num(p.specularPower, 10),
    };
  } catch {
    return null;
  }
}
