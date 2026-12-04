/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 方位ラベルの表記（人／四足）。
 *
 * DICOM は AnatomicalOrientationType (0010,2210) が QUADRUPED の検査について、患者座標の意味と
 * 方位の文字を人と別に定める（PS3.3 C.7.6.1.1.1 / C.7.6.2.1.1）。座標の数値（IOP/IPP）は同じで、
 * 意味が変わる: x＋＝左（同じ）／y＋＝背側（人は後ろ）／z＋＝頭蓋側（人は頭）。
 * 人の R・L をそのまま出すと、四足の表記では R が「吻側」になり左右取り違えになるため、文字を置き換える。
 * 画素・幾何は変えない（文字だけ）。
 *
 * 対象は体幹の語（CR/CD）だけ。頭部（R＝吻側）・四肢（近位・遠位・掌側・足底）は部位で意味が変わり、
 * 1 本の表では持てないので扱わない。体位（Patient Position）も反映しない。
 */

export type OrientationScheme = "biped" | "quadruped";
export type OrientationSchemeSetting = "auto" | "biped" | "quadruped";

/** 人の LPS 文字 → 四足の語（DICOM の Patient Orientation の略号。体幹）。 */
const QUADRUPED_LABEL: Record<string, string> = {
  R: "RT",
  L: "LE",
  A: "V",
  P: "D",
  H: "CR",
  F: "CD",
};

/** 設定値の解釈。未知の値は auto。 */
export function parseSchemeSetting(v: unknown): OrientationSchemeSetting {
  return v === "biped" || v === "quadruped" ? v : "auto";
}

/** 設定とタグから表記を決める。auto はタグが QUADRUPED のときだけ四足。 */
export function resolveScheme(setting: OrientationSchemeSetting, tag: string | null): OrientationScheme {
  if (setting === "biped") return "biped";
  if (setting === "quadruped") return "quadruped";
  return tag != null && tag.trim().toUpperCase() === "QUADRUPED" ? "quadruped" : "biped";
}

/** `getOrientationStringLPS` の結果（例 "PL"）を 1 文字ずつ置き換える。表に無い文字はそのまま通す。 */
export function relabel(lps: string, scheme: OrientationScheme): string {
  if (scheme === "biped") return lps;
  let out = "";
  for (const ch of lps) out += QUADRUPED_LABEL[ch] ?? ch;
  return out;
}

/** 3D の立方体の面の文字（+X・−X・+Y・−Y・+Z・−Z）。人は L/R/P/A/S/I（従来どおり）。 */
export function cubeFaceLabels(scheme: OrientationScheme): { xp: string; xm: string; yp: string; ym: string; zp: string; zm: string } {
  return scheme === "quadruped"
    ? { xp: "LE", xm: "RT", yp: "D", ym: "V", zp: "CR", zm: "CD" }
    : { xp: "L", xm: "R", yp: "P", ym: "A", zp: "S", zm: "I" };
}
