/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 印刷用の HTML 文書。患者由来の文字は React の描画が escape する。
import { renderToStaticMarkup } from "react-dom/server";
import { PrintPages, type PrintModel } from "./PrintPages";

/** 紙の大きさと改ページ（PDF の文書とブラウザの印刷で共通）。 */
export function printPageCss(model: PrintModel): string {
  const { pageW, pageH } = model.layout;
  return `@page{size:${pageW}mm ${pageH}mm;margin:0}html,body{margin:0;padding:0;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}.print-page{break-after:page}.print-page:last-child{break-after:auto}`;
}

export function buildPrintHtml(model: PrintModel): string {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><style>${printPageCss(model)}</style></head><body>${renderToStaticMarkup(<PrintPages model={model} />)}</body></html>`;
}
