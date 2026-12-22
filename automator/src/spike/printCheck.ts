/*
 * 2D ビューアの印刷（PDF に保存）の実アプリ検査。
 *
 * 4 タイルを開き、［ファイル］▸［印刷…］から PDF を保存して、poppler で読む: 用紙の大きさ・ページ数・埋め込み画像（プレビューと画素一致）・
 * 日本語の書体・患者欄の有無（正例と負例）・四隅の文字で画像が変わる・表示中の 1 枚・割り付けを超えた分の改ページ・単独表示。
 * 印刷の窓の中から外部へ出る要求が止まることを、受け側のサーバーで数える。
 * 紙への印刷は、`webContents.print` を横取りして渡る指定と取り消しを見る。仮想プリンタが作れる環境では、ダイアログを飛ばして実際に出力させる
 * （OS の印刷ダイアログの表示と実プリンタは、この検査では確かめない）。
 *
 * 実行: cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 590 npx tsx src/spike/printCheck.ts
 * 前提: backend jar、python3（pydicom・numpy・Pillow）、poppler-utils。データは合成（患者情報なし）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { startVirtualPrinter } from "./virtualPrinter.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "print");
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

interface Pdf { pages: number; w: number; h: number; text: string; fonts: string; images: [number, number][] }
function readPdf(file: string): Pdf {
  const info = run("pdfinfo", [file]);
  const size = /Page size:\s+([\d.]+) x ([\d.]+)/.exec(info)!;
  return {
    pages: Number(/Pages:\s+(\d+)/.exec(info)![1]),
    w: Number(size[1]),
    h: Number(size[2]),
    text: run("pdftotext", [file, "-"]).normalize("NFKC"),
    fonts: run("pdffonts", [file]),
    images: run("pdfimages", ["-list", file]).split("\n").slice(2)
      .map((l) => l.trim().split(/\s+/))
      .filter((c) => c[2] === "image")
      .map((c) => [Number(c[3]), Number(c[4])] as [number, number]),
  };
}

/** 埋め込み画像と、プレビューの PNG を画素で突き合わせる（黒地に重ねた RGB）。 */
const MATCH = `
import glob, json, sys
import numpy as np
from PIL import Image
def rgb(p):
    im = Image.open(p).convert("RGBA")
    bg = Image.new("RGBA", im.size, (0, 0, 0, 255)); bg.alpha_composite(im)
    return np.asarray(bg.convert("RGB")).astype(int)
got = [rgb(p) for p in sorted(glob.glob(sys.argv[1] + "*.png"))]
want = [rgb(p) for p in sys.argv[2:]]
diffs = []
for w in want:
    c = [int(np.abs(g - w).max()) for g in got if g.shape == w.shape]
    diffs.append(min(c) if c else -1)
print(json.dumps({"diffs": diffs, "std": [float(w.std()) for w in want]}))
`;

/** 描いたページを格子に分け、各区画の中央部分の標準偏差（白紙・黒一色なら 0）。 */
const QUADS = `
import json, sys
import numpy as np
from PIL import Image
a = np.asarray(Image.open(sys.argv[1]).convert("L")).astype(float)
rows, cols = int(sys.argv[2]), int(sys.argv[3])
h, w = a.shape
out = []
for r in range(rows):
    for c in range(cols):
        q = a[r * h // rows:(r + 1) * h // rows, c * w // cols:(c + 1) * w // cols]
        qh, qw = q.shape
        out.append(float(q[qh // 3: 2 * qh // 3, qw // 3: 2 * qw // 3].std()))
print(json.dumps(out))
`;

const openPrint = async (v: Page): Promise<void> => {
  await v.getByTestId("viewer2d-menu-file").click();
  await v.getByTestId("viewer2d-file-print").click();
  await v.getByTestId("print-dialog").waitFor({ timeout: 15_000 });
  await ready(v);
};
const ready = async (v: Page): Promise<void> => {
  await v.waitForTimeout(300);
  try {
    await v.waitForFunction(() => !(document.querySelector('[data-testid="print-save-pdf"]') as HTMLButtonElement).disabled, null, { timeout: 15_000 });
  } catch (e) {
    await v.screenshot({ path: path.join(OUT, "not-ready.png") });
    console.log(`  [not ready] ${await v.getByTestId("print-dialog").innerText()}`);
    throw e;
  }
};

/** プレビューの各ページの画像を PNG に書き出す。 */
async function previewImages(v: Page, name: string): Promise<string[]> {
  const files: string[] = [];
  const pages = Number((await v.getByTestId("print-page-count").innerText()).split("/")[1]);
  for (let p = 0; p < pages; p++) {
    for (const src of await v.getByTestId("print-preview").locator("img").evaluateAll((els) => els.map((e) => (e as HTMLImageElement).src))) {
      const file = path.join(OUT, `${name}-preview${files.length}.png`);
      fs.writeFileSync(file, Buffer.from(src.slice(src.indexOf(",") + 1), "base64"));
      files.push(file);
    }
    if (p < pages - 1) await v.getByTestId("print-next").click();
  }
  return files;
}

async function savePdf(d: DesktopDriver, v: Page, name: string): Promise<Pdf & { file: string }> {
  const file = path.join(OUT, `${name}.pdf`);
  await d.app.evaluate(({ dialog }, p) => {
    (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: p });
  }, file);
  await v.getByTestId("print-save-pdf").click();
  await v.getByTestId("print-dialog").waitFor({ state: "detached", timeout: 60_000 });
  const pdf = readPdf(file);
  console.log(`  ${name}: ${pdf.pages} page(s) ${pdf.w}x${pdf.h}pt images=${JSON.stringify(pdf.images)} size=${fs.statSync(file).size}`);
  return { ...pdf, file };
}

const render = (pdf: { file: string }, page: number, name: string): string => {
  run("pdftoppm", ["-png", "-r", "80", "-f", String(page), "-l", String(page), "-singlefile", pdf.file, path.join(OUT, name)]);
  return path.join(OUT, `${name}.png`);
};
const mmToPt = (mm: number) => (mm / 25.4) * 72;
const sizeIs = (pdf: Pdf, wMm: number, hMm: number) => Math.abs(pdf.w - mmToPt(wMm)) <= 1.5 && Math.abs(pdf.h - mmToPt(hMm)) <= 1.5;

async function setLayout(v: Page, preset: string): Promise<void> {
  await v.getByTestId("viewer2d-menu-view").click();
  await v.getByTestId("viewer2d-menu-layout").hover();
  await v.getByTestId(`layout-preset-${preset}`).click();
  await v.waitForTimeout(1500);
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const data = path.join(OUT, "synth");
  run("python3", ["-I", path.join(import.meta.dirname, "tileSoloSynth.py"), data]);

  // cupsd は書ける場所が限られる（ホーム配下では起動できないことがある）ので、一時フォルダに置く。
  const cupsDir = fs.mkdtempSync(path.join(os.tmpdir(), "graphy-print-"));
  const printer = await startVirtualPrinter(cupsDir);
  if (printer) process.env.CUPS_SERVER = printer.server;
  const d = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${path.join(OUT, "userdata")}`] });
  await d.start();
  try {
    await resetDb(d.ports.http);
    await d.page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await d.page.reload({ waitUntil: "domcontentloaded" });
    const imp = await importPaths(d.ports.http, [data]);
    check(imp.imported > 0 && imp.failed === 0, "データを取り込めた", imp);
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(d.page, createStepRecorder());
    const v = await d.waitForNewPage(() => d.page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await d.app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes("2dviewer")) w.setBounds({ x: 0, y: 0, width: 1700, height: 1000 });
    });
    await v.waitForTimeout(2000);
    const addBtns = v.locator("button[title='タイルに追加']");
    for (let k = 0; k < 3; k++) {
      await addBtns.first().click();
      await v.waitForTimeout(1500);
    }
    check((await v.locator("[data-tile-id]").count()) === 4, "タイルを 4 枚開けた", await v.locator("[data-tile-id]").count());
    await v.waitForTimeout(2000);

    console.log("\n[1] 既定のまま PDF に保存（A4 横・画面の割り付け・患者欄あり）");
    await openPrint(v);
    check(await v.getByTestId("print-target-layout").isChecked(), "対象の既定は画面の割り付け");
    check((await v.getByTestId("print-paper").inputValue()) === "A4" && (await v.getByTestId("print-margin").inputValue()) === "10", "用紙 A4・余白 10 mm が既定");
    check(await v.getByTestId("print-header").isChecked(), "患者欄は既定でオン");
    check(!(await v.getByTestId("print-include-text").isChecked()), "四隅の文字は既定でオフ");
    const cellInfo = await v.getByTestId("print-cell-info").innerText();
    console.log(`  ${cellInfo}`);
    check(/\d+×\d+ mm.*\d+ 画素/.test(cellInfo) && !(await v.getByTestId("print-dialog").innerText()).includes("{"), "枠の mm と画素/インチが数値で出る", cellInfo);
    const preview1 = await previewImages(v, "1");
    await v.screenshot({ path: path.join(OUT, "1-dialog.png") });
    const bytes = preview1.reduce((n, f) => n + fs.statSync(f).size, 0);
    console.log(`  撮影 ${preview1.length} 枚の PNG 合計 ${bytes} B（HTML ではこの約 4/3）`);
    const p1 = await savePdf(d, v, "1-default");
    check(p1.pages === 1 && sizeIs(p1, 297, 210), "1 ページ・A4 横", p1);
    check(p1.images.length === 4, "画像が 4 枚入る", p1.images);
    run("pdfimages", ["-png", p1.file, path.join(OUT, "1-img")]);
    const m = JSON.parse(run("python3", ["-I", "-c", MATCH, path.join(OUT, "1-img"), ...preview1])) as { diffs: number[]; std: number[] };
    check(preview1.length === 4 && m.diffs.every((x) => x === 0), "埋め込み画像はプレビュー（撮影）と画素まで一致", m.diffs);
    check(m.std.every((x) => x > 0), "どの撮影にも中身がある", m.std);
    check(p1.fonts.includes("CJKjp") || /NotoSans(CJK)?JP/i.test(p1.fonts), "日本語の書体（JP）が埋め込まれる", p1.fonts);
    check(p1.text.includes("診断用ではありません"), "足元の注記が出る", p1.text);
    check(p1.text.includes("TILESOLO SYNTH") && p1.text.includes("ID: TILESOLO"), "患者欄に氏名と ID", p1.text);
    check([1, 2, 3, 4].every((n) => p1.text.includes(`synthetic ${n}`)), "各セルにシリーズ説明", p1.text);
    const page1 = render(p1, 1, "1-page");
    const quads = JSON.parse(run("python3", ["-I", "-c", QUADS, page1, "2", "2"])) as number[];
    check(quads.every((x) => x > 5), "描いた紙面の 4 区画すべてに画像が出ている", quads);

    console.log("\n[2] 患者欄オフ（負例）");
    await openPrint(v);
    await v.getByTestId("print-header").uncheck();
    await ready(v);
    const p2 = await savePdf(d, v, "2-noheader");
    check(!p2.text.includes("TILESOLO"), "氏名と ID が 1 件も出ない", p2.text);

    console.log("\n[3] 四隅の文字を含める・B5 縦");
    await openPrint(v);
    check(!(await v.getByTestId("print-header").isChecked()), "患者欄オフは覚えている");
    await v.getByTestId("print-header").check();
    await v.getByTestId("print-include-text").check();
    await v.getByTestId("print-paper").selectOption("B5");
    await v.getByTestId("print-orientation").selectOption("p");
    await ready(v);
    check((await v.getByTestId("print-text-warn").count()) === 1, "患者情報が画像に残る注意が出る");
    const preview3 = await previewImages(v, "3");
    check(preview3.some((f, i) => !fs.readFileSync(f).equals(fs.readFileSync(preview1[i]))), "四隅の文字で撮影が変わる");
    await v.screenshot({ path: path.join(OUT, "3-dialog.png") });
    const p3 = await savePdf(d, v, "3-b5-text");
    check(p3.pages === 1 && sizeIs(p3, 182, 257), "1 ページ・B5（JIS）縦", p3);
    render(p3, 1, "3-page");

    console.log("\n[4] 表示中の 1 枚");
    await v.locator("[data-tile-id]").nth(2).getByTestId("viewer2d-canvas-host").first().click();
    await openPrint(v);
    await v.getByTestId("print-target-current").check();
    await ready(v);
    const p4 = await savePdf(d, v, "4-current");
    check(p4.images.length === 1, "画像は 1 枚", p4.images);
    check(p4.text.includes("synthetic 3") && !p4.text.includes("synthetic 1"), "選んでいたタイル（3 枚目）が出る", p4.text);

    console.log("\n[5] 割り付け 1×2（超えた分は次のページ）");
    await setLayout(v, "1x2");
    await openPrint(v);
    await v.getByTestId("print-target-layout").check();
    await ready(v);
    const p5 = await savePdf(d, v, "5-1x2");
    check(p5.pages === 2 && p5.images.length === 4, "2 ページ・画像 4 枚", { pages: p5.pages, images: p5.images });
    const stds = [1, 2].map((n) => JSON.parse(run("python3", ["-I", "-c", QUADS, render(p5, n, `5-page${n}`), "1", "2"])) as number[]);
    check(stds.flat().every((x) => x > 5), "どのページのどのセルにも画像が出ている", stds);

    console.log("\n[5b] 画面の外にスクロールしたタイルも写る");
    console.log(`  window before: ${await v.evaluate("innerWidth + 'x' + innerHeight")}`);
    await setLayout(v, "auto");
    await d.app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes("2dviewer")) { w.unmaximize(); w.setBounds({ x: 0, y: 0, width: 1700, height: 720 }); }
    });
    await v.waitForTimeout(2000);
    console.log(`  window after: ${await v.evaluate("innerWidth + 'x' + innerHeight")}`);
    const scroll = (await v.getByTestId("viewer2d-tile-grid").evaluate((g) => ({ all: g.scrollHeight, seen: g.clientHeight }))) as { all: number; seen: number };
    check(scroll.all > scroll.seen + 100, "下の段のタイルは画面の外にある", scroll);
    await openPrint(v);
    const preview5b = await previewImages(v, "5b");
    const m5 = JSON.parse(run("python3", ["-I", "-c", MATCH, path.join(OUT, "none"), ...preview5b])) as { std: number[] };
    check(m5.std.length === 4 && m5.std.every((x) => x > 5), "画面の外のタイルも白紙でない", m5.std);
    const p5b = await savePdf(d, v, "5b-scrolled");
    check(p5b.images.length === 4, "画像 4 枚", p5b.images);
    await d.app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes("2dviewer")) w.setBounds({ x: 0, y: 0, width: 1700, height: 1000 });
    });
    await v.waitForTimeout(1500);

    console.log("\n[6] 単独表示中はその 1 枚");
    const head = v.locator("[data-tile-id]").nth(1).locator("div[draggable='true']").first();
    const hb = (await head.boundingBox())!;
    await v.mouse.dblclick(hb.x + 40, hb.y + hb.height / 2);
    await v.waitForTimeout(1500);
    check((await v.getByTestId("viewer2d-tile-grid").getAttribute("data-solo-tile")) !== "", "単独表示になった");
    await openPrint(v);
    const p6 = await savePdf(d, v, "6-solo");
    check(p6.pages === 1 && p6.images.length === 1 && p6.text.includes("synthetic 2"), "単独表示の 1 枚だけ", p6);

    console.log("\n[7] 印刷の窓からは外へ出られない");
    let hits = 0;
    const server = http.createServer((_q, s) => { hits++; s.end("x"); });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/leak.png`;
    // 受け側が数えられること（正例）
    await fetch(url);
    check(hits === 1, "受け側は要求を数えられる", hits);
    hits = 0;
    const res = (await v.evaluate(`window.graphyDesktop.printRender({ paper: "A4", landscape: true, html: '<!doctype html><p>x</p><img src="${url}">' }).then((r) => ({ ok: r.ok, blocked: r.blocked }))`)) as { ok: boolean; blocked?: string[] };
    check(res.ok === true && (res.blocked ?? []).includes(url), "外部の画像の要求は止めて記録する", res);
    check(hits === 0, "受け側に 1 件も届かない", hits);
    server.close();

    console.log("\n[8] 紙への印刷（4 タイルに戻して）");
    const soloHead = v.locator("[data-tile-id]").nth(1).locator("div[draggable='true']").first();
    const sb = (await soloHead.boundingBox())!;
    await v.mouse.dblclick(sb.x + 40, sb.y + sb.height / 2);
    await v.waitForTimeout(1500);
    check((await v.getByTestId("viewer2d-tile-grid").getAttribute("data-solo-tile")) === "", "単独表示を解除した");
    await d.app.evaluate(({ app, BrowserWindow }) => {
      const g = globalThis as unknown as { __print: { mode: string; calls: unknown[]; result?: unknown } };
      g.__print = { mode: "cancel", calls: [] };
      type Print = (options: object, cb?: (success: boolean, failureReason: string) => void) => void;
      app.on("web-contents-created", (_e: unknown, contents: unknown) => {
        const wc = contents as { print: Print };
        const orig = wc.print.bind(wc);
        wc.print = (options, cb) => {
          if (g.__print.mode === "pass") return orig(options, cb);
          g.__print.calls.push({ options, hasParent: !!BrowserWindow.fromWebContents(contents as Parameters<typeof BrowserWindow.fromWebContents>[0])?.getParentWindow() });
          if (g.__print.mode === "cancel") cb?.(false, "cancelled");
          else orig({ ...options, silent: true, deviceName: "graphytest" }, (ok: boolean, reason: string) => { g.__print.result = [ok, reason]; cb?.(ok, reason); });
        };
      });
    });
    const printState = () => d.app.evaluate(() => (globalThis as unknown as { __print: { calls: { options: Record<string, unknown>; hasParent: boolean }[]; result?: [boolean, string] } }).__print);
    await openPrint(v);
    await v.getByTestId("print-paper").selectOption("A4");
    await v.getByTestId("print-orientation").selectOption("l");
    await v.getByTestId("print-target-layout").check();
    await ready(v);
    await v.getByTestId("print-print").click();
    await v.waitForTimeout(3000);
    const first = (await printState()).calls[0];
    check(!!first && first.options.silent === false && first.options.pageSize === "A4" && first.options.landscape === true && first.hasParent, "OS の印刷ダイアログを出す指定（A4 横・親の窓あり）で呼ぶ", first);
    check((await v.getByTestId("print-dialog").count()) === 1 && (await v.getByTestId("print-error").count()) === 0, "取り消すと窓は開いたまま・エラーなし");
    if (!printer) {
      console.log("  [未達] 仮想プリンタを作れない環境のため、紙の出力は確かめていない");
    } else {
      await d.app.evaluate(() => { (globalThis as unknown as { __print: { mode: string } }).__print.mode = "real"; });
      await v.getByTestId("print-print").click();
      const job = path.join(printer.out, "job-1.prn");
      for (let i = 0; i < 40 && !(fs.existsSync(job) && fs.statSync(job).size > 0); i++) await v.waitForTimeout(500);
      await v.waitForTimeout(2000);
      console.log(`  print result: ${JSON.stringify((await printState()).result)}`);
      check(fs.existsSync(job), "プリンタにジョブが届く");
      if (fs.existsSync(job)) {
        fs.copyFileSync(job, path.join(OUT, "8-printed.pdf"));
        const got = readPdf(path.join(OUT, "8-printed.pdf"));
        console.log(`  printed: ${got.pages} page(s) ${got.w}x${got.h}pt images=${got.images.length}`);
        check(got.pages === 1 && sizeIs(got, 297, 210), "1 ページ・A4 横で届く", { pages: got.pages, w: got.w, h: got.h });
        const q8 = JSON.parse(run("python3", ["-I", "-c", QUADS, render({ file: path.join(OUT, "8-printed.pdf") }, 1, "8-page"), "2", "2"])) as number[];
        check(q8.every((x) => x > 5), "刷った紙面の 4 区画すべてに画像がある（白紙でない）", q8);
        check((await v.getByTestId("print-dialog").count()) === 0, "送ったら窓が閉じる");
      }
    }

    console.log("\n[9] プリンタが 1 台も無い");
    if (!printer) {
      console.log("  [未達] 仮想の CUPS を作れない環境");
    } else {
      run("env", [`CUPS_SERVER=${printer.server}`, "lpadmin", "-x", printer.queue]);
      await d.app.evaluate(() => { (globalThis as unknown as { __print: { mode: string } }).__print.mode = "pass"; });
      await openPrint(v);
      await v.getByTestId("print-print").click();
      await v.getByTestId("print-error").waitFor({ timeout: 30_000 }).catch(() => {});
      const message = (await v.getByTestId("print-error").count()) ? await v.getByTestId("print-error").innerText() : "";
      check(message.includes("プリンタが登録されていません") && message.includes("PDF に保存"), "理由と代わりの方法が出る", message);
      check((await v.getByTestId("print-dialog").count()) === 1, "窓は開いたまま");
      await v.getByTestId("print-cancel").click();
    }
  } finally {
    await d.stop();
    printer?.stop();
    fs.rmSync(cupsDir, { recursive: true, force: true });
  }
  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  process.exit(failures.length ? 1 : 0);
}

void main();
