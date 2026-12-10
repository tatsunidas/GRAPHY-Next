/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// ページ設定を印刷の対象ごとに覚える（端末内のみ）。
import type { CaptureOptions } from "../viewer/screenCaptureCompose";
import { MAX_MARGIN_MM, PAPERS, type PaperName } from "./printLayout";

export type PrintTarget = "layout" | "current" | "key";

export const MAX_GRID = 6;

export interface PrintSetup {
  paper: PaperName;
  landscape: boolean;
  marginMm: number;
  /** ページ上部の患者欄。 */
  header: boolean;
  include: CaptureOptions;
  /** 割り付け。「キー画像のみ」で使う（ほかの対象は画面の割り付け）。 */
  rows: number;
  cols: number;
}

export const DEFAULT_PRINT_SETUP: PrintSetup = {
  paper: "A4",
  landscape: true,
  marginMm: 10,
  header: true,
  include: { roi: true, text: false, orient: true, colorbar: false },
  rows: 2,
  cols: 2,
};

const key = (target: PrintTarget) => `graphy.print.setup.${target}`;
const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
const grid = (v: unknown, d: number) => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= MAX_GRID ? v : d);

export function loadPrintSetup(target: PrintTarget): PrintSetup {
  const d = DEFAULT_PRINT_SETUP;
  let s: Partial<PrintSetup>;
  try {
    s = JSON.parse(localStorage.getItem(key(target)) ?? "{}") ?? {};
  } catch {
    return d;
  }
  const inc = (s.include ?? {}) as Partial<CaptureOptions>;
  const margin = s.marginMm;
  return {
    paper: typeof s.paper === "string" && Object.prototype.hasOwnProperty.call(PAPERS, s.paper) ? s.paper : d.paper,
    landscape: bool(s.landscape, d.landscape),
    marginMm: typeof margin === "number" && margin >= 0 && margin <= MAX_MARGIN_MM ? margin : d.marginMm,
    header: bool(s.header, d.header),
    include: {
      roi: bool(inc.roi, d.include.roi),
      text: bool(inc.text, d.include.text),
      orient: bool(inc.orient, d.include.orient),
      colorbar: bool(inc.colorbar, d.include.colorbar),
    },
    rows: grid(s.rows, d.rows),
    cols: grid(s.cols, d.cols),
  };
}

export function savePrintSetup(target: PrintTarget, setup: PrintSetup): void {
  try {
    localStorage.setItem(key(target), JSON.stringify(setup));
  } catch {
    /* 覚えられなくても印刷はできる */
  }
}
