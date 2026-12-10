/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// ブラウザ版の印刷。全ページを body 直下の箱に出し、印刷のときだけそれを紙面にする（画面の見た目は変えない）。
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { PrintPages, type PrintModel } from "./PrintPages";
import { printPageCss } from "./printHtml";

const CLASS = "graphy-print-root";

export async function printInBrowser(model: PrintModel): Promise<void> {
  const box = document.createElement("div");
  box.className = CLASS;
  const style = document.createElement("style");
  // アプリの html/body は高さと overflow を固定しているので、解かないと 1 ページで切れる。
  style.textContent = `.${CLASS}{display:none}@media print{${printPageCss(model)}html,body{height:auto!important;overflow:visible!important}body>*:not(.${CLASS}){display:none!important}.${CLASS}{display:block}}`;
  document.head.appendChild(style);
  document.body.appendChild(box);
  const root = createRoot(box);
  try {
    flushSync(() => root.render(<PrintPages model={model} />));
    await Promise.all(Array.from(box.querySelectorAll("img"), (img) => img.decode?.().catch(() => undefined)));
    // 印刷の画面を閉じるまで戻らないブラウザと、すぐ戻るブラウザがある。後片付けは印刷の終了の通知で行う。
    const done = new Promise<void>((resolve) => window.addEventListener("afterprint", () => resolve(), { once: true }));
    window.print();
    await done;
  } finally {
    root.unmount();
    box.remove();
    style.remove();
  }
}
