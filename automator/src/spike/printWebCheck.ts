/*
 * ブラウザ版の印刷の実画面検査（Chromium）。
 *
 * ［ファイル］▸［印刷…］の窓に PDF のボタンが無いことと、［印刷…］で `window.print()` が呼ばれた時点の紙面を、
 * ブラウザの PDF 出力で撮って poppler で読む: 用紙・向き・ページ数・画像の数・患者欄、アプリの画面の文字が混ざらないこと。
 * 呼び出しの後は画面が元どおりになることも見る。ブラウザの印刷ダイアログそのものは確かめない。
 *
 * 実行: cd automator && timeout 500 npx tsx src/spike/printWebCheck.ts
 * 前提: backend jar、python3（pydicom・numpy・Pillow）、poppler-utils。データは合成（患者情報なし）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { WebDriver } from "../driver/webDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "print-web");
let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    failures.push(label);
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}
function run(cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
  return r.stdout;
}

/** 印刷の窓で［印刷…］を押し、`window.print` が呼ばれた状態の紙面を PDF に撮ってから、印刷の終了を知らせる。 */
async function printAndRead(v: Page, name: string) {
  await v.evaluate("window.__printed = 0; window.print = () => { window.__printed += 1; }");
  await v.getByTestId("print-print").click();
  await v.waitForFunction("window.__printed === 1", null, { timeout: 15_000 });
  const file = path.join(OUT, `${name}.pdf`);
  await v.pdf({ path: file, preferCSSPageSize: true, printBackground: true });
  await v.evaluate("window.dispatchEvent(new Event('afterprint'))");
  await v.waitForTimeout(500);
  const info = run("pdfinfo", [file]);
  const size = /Page size:\s+([\d.]+) x ([\d.]+)/.exec(info)!;
  const pdf = {
    pages: Number(/Pages:\s+(\d+)/.exec(info)![1]),
    w: Number(size[1]),
    h: Number(size[2]),
    text: run("pdftotext", [file, "-"]).normalize("NFKC"),
    images: run("pdfimages", ["-list", file]).split("\n").filter((l) => l.trim().split(/\s+/)[2] === "image").length,
    file,
  };
  console.log(`  ${name}: ${pdf.pages} page(s) ${pdf.w}x${pdf.h}pt images=${pdf.images}`);
  return pdf;
}
const mmToPt = (mm: number) => (mm / 25.4) * 72;
const sizeIs = (p: { w: number; h: number }, w: number, h: number) => Math.abs(p.w - mmToPt(w)) <= 1.5 && Math.abs(p.h - mmToPt(h)) <= 1.5;

const openPrint = async (v: Page): Promise<void> => {
  await v.getByTestId("viewer2d-menu-file").click();
  await v.getByTestId("viewer2d-file-print").click();
  await v.getByTestId("print-dialog").waitFor({ timeout: 15_000 });
  await v.waitForFunction(() => !(document.querySelector('[data-testid="print-print"]') as HTMLButtonElement).disabled, null, { timeout: 15_000 });
};

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const data = path.join(OUT, "synth");
  run("python3", ["-I", path.join(import.meta.dirname, "tileSoloSynth.py"), data]);

  const d = new WebDriver({ http: 18760, scp: 11760, vite: 5760 }, { viewport: { width: 1700, height: 1100 }, locale: "ja-JP" });
  await d.start();
  try {
    await resetDb(d.ports.http);
    const imp = await importPaths(d.ports.http, [data]);
    check(imp.imported > 0 && imp.failed === 0, "データを取り込めた", imp);
    const m = d.page;
    const agree = m.getByRole("button", { name: "同意して使う" });
    if (await agree.isVisible({ timeout: 5000 }).catch(() => false)) await agree.click();
    await m.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
    await m.getByTestId("search-allperiod-chip").click();
    await m.getByTestId("search-submit-button").click();
    await m.locator('[data-testid^="study-row-"]').first().click();
    await m.locator('[data-testid^="series-row-"]').first().click();
    await m.waitForTimeout(2500);
    const v = await d.waitForNewPage(() => m.getByTestId("viewer2d-toolbar-button").click(), () => true, 30_000);
    v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
    await v.setViewportSize({ width: 1700, height: 1100 });
    const agree2 = v.getByRole("button", { name: "同意して使う" });
    if (await agree2.isVisible({ timeout: 3000 }).catch(() => false)) await agree2.click();
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(3000);
    for (let k = 0; k < 3; k++) {
      await v.locator("button[title='タイルに追加']").first().click();
      await v.waitForTimeout(1500);
    }
    check((await v.locator("[data-tile-id]").count()) === 4, "タイルを 4 枚開けた");

    console.log("\n[1] 窓の中身と、既定のまま印刷");
    await openPrint(v);
    check((await v.getByTestId("print-save-pdf").count()) === 0, "PDF に保存のボタンは無い");
    check((await v.getByTestId("print-browser-note").count()) === 1, "ブラウザで PDF に保存できる旨の注記");
    const p1 = await printAndRead(v, "1-default");
    check(p1.pages === 1 && sizeIs(p1, 297, 210), "1 ページ・A4 横", p1);
    check(p1.images === 4, "画像が 4 枚", p1.images);
    check(p1.text.includes("TILESOLO SYNTH") && p1.text.includes("診断用ではありません"), "患者欄と注記が出る", p1.text);
    check(!p1.text.includes("ファイル") && !p1.text.includes("PDF に保存") && !p1.text.includes("W/L"), "アプリの画面の文字が紙面に混ざらない", p1.text);
    run("pdftoppm", ["-png", "-r", "80", "-singlefile", p1.file, path.join(OUT, "1-page")]);
    check((await v.locator(".graphy-print-root").count()) === 0, "終わったら印刷用の箱を取り除く");
    check((await v.getByTestId("print-dialog").count()) === 1 && (await v.getByTestId("viewer2d-menu-file").isVisible()), "画面は元どおり（窓は開いたまま）");

    console.log("\n[2] 患者欄オフ・B4 縦");
    await v.getByTestId("print-header").uncheck();
    await v.getByTestId("print-paper").selectOption("B4");
    await v.getByTestId("print-orientation").selectOption("p");
    await v.waitForTimeout(800);
    const p2 = await printAndRead(v, "2-b4");
    check(p2.pages === 1 && sizeIs(p2, 257, 364), "1 ページ・B4（JIS）縦", p2);
    check(!p2.text.includes("TILESOLO"), "氏名と ID が出ない", p2.text);
    await v.getByTestId("print-cancel").click();

    console.log("\n[3] 割り付け 1×2 は 2 ページ（1 ページで切れない）");
    await v.getByTestId("viewer2d-menu-view").click();
    await v.getByTestId("viewer2d-menu-layout").hover();
    await v.getByTestId("layout-preset-1x2").click();
    await v.waitForTimeout(2000);
    await openPrint(v);
    const p3 = await printAndRead(v, "3-1x2");
    check(p3.pages === 2 && p3.images === 4, "2 ページ・画像 4 枚", { pages: p3.pages, images: p3.images });
  } finally {
    await d.stop();
  }
  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  process.exit(failures.length ? 1 : 0);
}

void main();
