/*
 * テキスト注釈（Label＝文字だけ／ArrowAnnotate＝矢印付き）の実機検証スパイク。
 *
 * 実行:  cd automator && npx tsx src/spike/textAnnotationCheck.ts
 *
 * 本物の Electron ＋ 本物の backend ＋ ct-basic。画面（SVG の text・入力欄）と保存 API から読む。
 *   [0] 前提: Electron の window.prompt() は使えない（上流の既定の入力は動かない）。
 *   [1] 文字だけ: メニュー→クリック→入力欄→確定→画像に文字（日本語）。改行は入力させない（上流は 1 行で描く）。
 *   [2] 矢印付き: ドラッグ→入力欄→確定→画像に矢印と文字。
 *   [3] ROI マネージャの「テキスト」見出しに 2 件。統計の行（面積・平均）が無い。
 *   [4] 統計を「出さない」設定でも矢印の文字が消えない（回帰の本丸）。
 *   [5] 編集: ダブルクリック→入力欄の初期値＝今の文字→変更で更新／取り消しで不変／空で確定で消える。
 *   [6] 作らない（負例）: 空白だけ・取り消しでは注釈ができない。
 *   [7] 保存: /api/rois に日本語の文字が入る。
 *   [9] コピー＆ペースト（ROI マネージャのコピー→ ROI Tools の貼り付け）で文字ごと複製される。
 *   [10] タイル画像のコピー（ROI 込み）に文字が写る（OS のクリップボードの画像を読み、ROI なしと比べる）。
 *   [11] ビューアを読み込み直しても文字が復元される。
 *   [8] 文字サイズ 24px の設定が文字に効く。
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { dragOnCanvasHost } from "../common/pointerDrag.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "text-annotation-check");
const HOST = "viewer2d-canvas-host";
const TEXT1 = "肝右葉に 2 cm の低吸収域・要経過観察";
const TEXT2 = "動脈相で濃染";

const failures: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
    failures.push(label);
  }
}

interface SvgText { text: string; size: number; x: number; y: number; w: number; h: number }
/** 画像上の SVG 文字（行をつないだ文字・計算後の font-size・画面上の矩形）。 */
async function readTexts(page: Page): Promise<SvgText[]> {
  return page.evaluate(`
    (function () {
      var host = document.querySelector('[data-testid="${HOST}"]');
      var out = [];
      if (!host) return out;
      host.querySelectorAll("svg text").forEach(function (t) {
        var spans = t.querySelectorAll("tspan");
        var lines = [];
        if (spans.length) spans.forEach(function (s) { var x = (s.textContent || "").trim(); if (x) lines.push(x); });
        else { var x = (t.textContent || "").trim(); if (x) lines.push(x); }
        if (!lines.length) return;
        var r = t.getBoundingClientRect();
        out.push({ text: lines.join("\\n"), size: parseFloat(getComputedStyle(t).fontSize), x: r.x, y: r.y, w: r.width, h: r.height });
      });
      return out;
    })()
  `) as Promise<SvgText[]>;
}
const hasText = (all: SvgText[], t: string) => all.some((s) => s.text === t || t.split("\n").every((l) => s.text.includes(l)));

async function putSettings(port: number, body: Record<string, string>): Promise<void> {
  const r = await fetch(`http://127.0.0.1:${port}/api/settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`PUT /api/settings → ${r.status}`);
}
async function focusViewer(page: Page): Promise<void> {
  await page.evaluate(`window.dispatchEvent(new Event("focus"))`);
  await page.waitForTimeout(900);
}

const dialog = (p: Page) => p.getByTestId("text-annotation-dialog");
async function typeAndOk(p: Page, text: string): Promise<void> {
  await dialog(p).waitFor({ state: "visible", timeout: 5000 });
  await p.getByTestId("text-annotation-input").fill(text);
  await p.getByTestId("text-annotation-ok").click();
  await dialog(p).waitFor({ state: "detached", timeout: 5000 });
  await p.waitForTimeout(700);
}

async function pickTool(p: Page, re: RegExp): Promise<void> {
  const item = p.getByRole("button", { name: re }).first();
  await p.getByTestId("viewer2d-menu-roi").click();
  // 開いたままのメニューを閉じてしまったときのために 1 度だけ開き直す。
  if (!(await item.isVisible({ timeout: 1500 }).catch(() => false))) await p.getByTestId("viewer2d-menu-roi").click();
  await item.click();
  await p.waitForTimeout(300);
}

async function hostBox(p: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await p.getByTestId(HOST).boundingBox();
  if (!b) throw new Error("host box");
  return b;
}
async function clickAt(p: Page, fx: number, fy: number, dbl = false): Promise<void> {
  const b = await hostBox(p);
  const x = b.x + b.width * fx, y = b.y + b.height * fy;
  await p.mouse.move(x, y);
  if (dbl) await p.mouse.dblclick(x, y);
  else await p.mouse.click(x, y);
}

async function savedTexts(port: number, patientKey: string): Promise<string[]> {
  const r = await fetch(`http://127.0.0.1:${port}/api/rois/${encodeURIComponent(patientKey)}`);
  if (!r.ok) throw new Error(`GET /api/rois → ${r.status}`);
  const doc = (await r.json()) as { json?: string };
  const file = doc.json ? (JSON.parse(doc.json) as { rois?: Array<{ tool: string; text?: string }> }) : {};
  return (file.rois ?? []).filter((x) => x.tool === "Label" || x.tool === "ArrowAnnotate").map((x) => `${x.tool}:${x.text ?? ""}`);
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const d = new DesktopDriver();
  await d.start();
  try {
    const port = d.ports.http;
    console.log(`  reset: ${JSON.stringify(await resetDb(port))}`);
    console.log(`  import: ${JSON.stringify(await importFixtureCategory(port, "ct-basic"))}`);
    await putSettings(port, { "roi.statsPlacement": "beside", "roi.annotationFontSize": "14", "roi.annotationFontFamily": "default" });
    const studies = (await (await fetch(`http://127.0.0.1:${port}/api/studies`)).json()) as Array<{ patientId?: string; patientName?: string; studyInstanceUid: string }>;
    const patientKey = studies[0].patientId || studies[0].patientName || studies[0].studyInstanceUid;

    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(mainPage, createStepRecorder());
    const viewer = await d.waitForNewPage(
      () => mainPage.getByTestId("viewer2d-toolbar-button").click(),
      (url) => url.includes("2dviewer"),
    );
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
    await viewer.waitForTimeout(3000);

    // ── [0] 前提 ────────────────────────────────────────────────
    console.log("\n[0] 前提: Electron では window.prompt() が使えない");
    const promptErr = await viewer.evaluate(`(function(){try{var v=window.prompt("x");return "returned:"+String(v);}catch(e){return "threw:"+String(e&&e.message||e);}})()`);
    console.log(`  window.prompt() → ${String(promptErr)}`);
    check(String(promptErr).startsWith("threw:") || String(promptErr) === "returned:null", "prompt() は例外か null（上流の既定の入力は動かない）", promptErr);

    // ── [1] 文字だけ ────────────────────────────────────────────
    console.log("\n[1] 文字だけ（Label）");
    const baseTexts = (await readTexts(viewer)).length;
    await pickTool(viewer, /(テキスト|Text)$/);
    await clickAt(viewer, 0.35, 0.30);
    await typeAndOk(viewer, TEXT1);
    let texts = await readTexts(viewer);
    check(hasText(texts, TEXT1), "画像に日本語の文字が出る", texts.map((t) => t.text));
    await viewer.screenshot({ path: path.join(OUT_DIR, "1-label.png") });

    // ── [2] 矢印付き ────────────────────────────────────────────
    console.log("\n[2] 矢印付き（ArrowAnnotate）");
    await pickTool(viewer, /(テキスト（矢印付き）|Text \(with arrow\))$/);
    await dragOnCanvasHost(viewer, HOST, 100, 70, 0, 10, { fracX: 0.55, fracY: 0.55 });
    await typeAndOk(viewer, TEXT2);
    texts = await readTexts(viewer);
    check(hasText(texts, TEXT2), "矢印付きの文字が出る", texts.map((t) => t.text));
    const arrowLines = await viewer.evaluate(`document.querySelectorAll('[data-testid="${HOST}"] svg line, [data-testid="${HOST}"] svg path').length`);
    check(Number(arrowLines) > 0, "矢印の線が描かれている", arrowLines);
    await viewer.screenshot({ path: path.join(OUT_DIR, "2-arrow.png") });

    // ── [3] ROI マネージャ ──────────────────────────────────────
    console.log("\n[3] ROI マネージャの「テキスト」見出し");
    await viewer.getByTestId("viewer2d-menu-roiTools").click();
    await viewer.getByRole("button", { name: /ROI マネージャ|ROI Manager/i }).first().click({ timeout: 8000 });
    await viewer.waitForTimeout(700);
    const section = viewer.getByTestId("roi-text-section");
    check(await section.isVisible().catch(() => false), "「テキスト」の見出しがある");
    const secText = (await section.textContent().catch(() => "")) ?? "";
    check(/\(2\)|（2）/.test(secText), "見出しの件数が 2", secText);
    const rowCount = await viewer.locator('[data-testid="measure-row"]').count();
    check(rowCount >= 2, "一覧に行が出る", rowCount);
    check(!texts.some((t) => /面積|Area|平均|Mean/.test(t.text) && baseTexts === 0), "文字注釈に統計の行（面積・平均）が出ない", texts.map((t) => t.text));
    await viewer.screenshot({ path: path.join(OUT_DIR, "3-manager.png") });

    // ── [4] 統計を出さない設定でも矢印の文字が消えない ──────────
    console.log("\n[4] 統計を「出さない」設定でも文字が出る");
    await putSettings(port, { "roi.statsPlacement": "off" });
    await focusViewer(viewer);
    texts = await readTexts(viewer);
    check(hasText(texts, TEXT2), "矢印付きの文字が残る", texts.map((t) => t.text));
    check(hasText(texts, TEXT1), "文字だけも残る", texts.map((t) => t.text));
    await putSettings(port, { "roi.statsPlacement": "beside" });
    await focusViewer(viewer);

    // ── [5] 編集 ────────────────────────────────────────────────
    console.log("\n[5] 編集（ダブルクリック）");
    const where = (all: SvgText[], t: string) => all.find((s) => hasText([s], t))!;
    let t1 = where(await readTexts(viewer), TEXT1);
    const dbl = async (s: SvgText) => viewer.mouse.dblclick(s.x + s.w / 2, s.y + s.h / 2);
    // 取り消し → 変わらない
    await pickTool(viewer, /(テキスト|Text)$/);
    await dbl(t1);
    await dialog(viewer).waitFor({ state: "visible", timeout: 5000 });
    check((await viewer.getByTestId("text-annotation-input").inputValue()) === TEXT1, "入力欄の初期値が今の文字");
    await viewer.getByTestId("text-annotation-cancel").click();
    await viewer.waitForTimeout(500);
    check(hasText(await readTexts(viewer), TEXT1), "取り消しでは文字が変わらない（負例）");
    // 変更
    await dbl(t1);
    await typeAndOk(viewer, "変更後");
    texts = await readTexts(viewer);
    check(hasText(texts, "変更後") && !hasText(texts, TEXT1), "文字が更新される", texts.map((t) => t.text));
    // 空で確定 → 消える
    t1 = where(texts, "変更後");
    await dbl(t1);
    await dialog(viewer).waitFor({ state: "visible", timeout: 5000 });
    await viewer.getByTestId("text-annotation-input").fill("");
    await viewer.getByTestId("text-annotation-ok").click();
    await viewer.waitForTimeout(700);
    check(!hasText(await readTexts(viewer), "変更後"), "空にして確定すると注釈が消える");
    // 矢印の編集（上流の経路）
    await pickTool(viewer, /(テキスト（矢印付き）|Text \(with arrow\))$/);
    // 矢印の編集は上流の仕様で、文字ではなく矢印の線の上のダブルクリック。
    const lines = (await viewer.evaluate(`Array.from(document.querySelectorAll('[data-testid="${HOST}"] svg line')).map(function(l){var r=l.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height};})`)) as Array<{ x: number; y: number; w: number; h: number }>;
    const ln = lines.find((l) => l.w > 20 || l.h > 20) ?? lines[0];
    await viewer.mouse.dblclick(ln.x, ln.y);
    await typeAndOk(viewer, "矢印の文字を変更");
    check(hasText(await readTexts(viewer), "矢印の文字を変更"), "矢印付きの文字も編集できる");

    // ── [6] 作らない（負例） ───────────────────────────────────
    console.log("\n[6] 空白だけ・取り消しでは作らない（負例）");
    const nBefore = (await readTexts(viewer)).length;
    await pickTool(viewer, /(テキスト|Text)$/);
    await clickAt(viewer, 0.2, 0.75);
    await typeAndOk(viewer, "   ");
    check((await readTexts(viewer)).length === nBefore, "空白だけでは作られない");
    await clickAt(viewer, 0.2, 0.75);
    await dialog(viewer).waitFor({ state: "visible", timeout: 5000 });
    await viewer.keyboard.press("Escape");
    await viewer.waitForTimeout(600);
    check((await readTexts(viewer)).length === nBefore, "Esc（取り消し）では作られない");

    // ── [7] 保存 ────────────────────────────────────────────────
    console.log("\n[7] 保存（/api/rois）");
    await pickTool(viewer, /(テキスト|Text)$/);
    await clickAt(viewer, 0.30, 0.85);
    await typeAndOk(viewer, TEXT1);
    let saved: string[] = [];
    for (let i = 0; i < 30; i++) {
      saved = await savedTexts(port, patientKey);
      if (saved.some((s) => s === `Label:${TEXT1}`)) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    check(saved.some((s) => s === `Label:${TEXT1}`), "日本語の文字が保存に入っている", saved);
    check(saved.some((s) => s === "ArrowAnnotate:矢印の文字を変更"), "矢印付きの文字（編集後）も保存されている", saved);
    check(!saved.some((s) => s.endsWith(":") || s.includes(":変更後")), "空・消した注釈は保存に残らない（負例）", saved);


    // ── [9] コピー＆ペースト ─────────────────────────────────
    console.log("\n[9] コピー＆ペースト");
    const countOf = (all: SvgText[], t: string) => all.filter((x) => hasText([x], t)).length;
    const before9 = countOf(await readTexts(viewer), TEXT1);
    const row = viewer.locator('[data-testid="measure-row"]').last();
    // 行の左端（名前欄・ボタンを避ける）で選ぶ。中央は ⧉（複製）のボタンに当たる。
    await row.click({ position: { x: 3, y: 3 } });
    // 行をクリックしたあとのフォーカス（名前欄）を外す（欄にフォーカスがあるとショートカットは譲られる）。
    await viewer.evaluate(`(document.activeElement && document.activeElement.blur && document.activeElement.blur())`);
    await viewer.getByTestId(HOST).hover();
    await viewer.keyboard.press("Control+c");
    await viewer.waitForTimeout(300);
    // 貼り付けはキーボード（Mod+V）で行う。メニュー経由は別の確認（下の [9b]）。
    await viewer.getByTestId(HOST).hover();
    await viewer.keyboard.press("Control+v");
    await viewer.waitForTimeout(900);
    check(countOf(await readTexts(viewer), TEXT1) === before9 + 1, "貼り付けで同じ文字の注釈がもう 1 つ増える", { before: before9, after: countOf(await readTexts(viewer), TEXT1) });

    // ── [10] タイル画像のコピー（ROI 込み）に文字が写る ─────────
    console.log("\n[10] タイル画像のコピー（ROI 込み）");
    const readClip = async (): Promise<string> =>
      d.app.evaluate(({ clipboard }) => (clipboard.readImage().isEmpty() ? "" : clipboard.readImage().toPNG().toString("base64")));
    await d.app.evaluate(({ clipboard }) => clipboard.clear());
    await viewer.getByTestId("tile-copy-image").first().click();
    await viewer.getByTestId("copy-image-only").click();
    await viewer.waitForTimeout(1200);
    const plain = await readClip();
    await viewer.getByTestId("tile-copy-image").first().click();
    await viewer.getByTestId("copy-image-with-roi").click();
    await viewer.waitForTimeout(1500);
    const withRoi = await readClip();
    check(plain.length > 0 && withRoi.length > 0, "クリップボードに画像が入る", { plain: plain.length, withRoi: withRoi.length });
    const diff = (await viewer.evaluate(`(async function(){
      async function load(b64){var i=new Image();i.src="data:image/png;base64,"+b64;await i.decode();var c=document.createElement("canvas");c.width=i.width;c.height=i.height;var x=c.getContext("2d");x.drawImage(i,0,0);return x.getImageData(0,0,i.width,i.height);}
      var a=await load(${JSON.stringify(plain)}), b=await load(${JSON.stringify(withRoi)});
      if(a.width!==b.width||a.height!==b.height) return -1;
      var n=0; for(var k=0;k<a.data.length;k+=4){ if(Math.abs(a.data[k]-b.data[k])+Math.abs(a.data[k+1]-b.data[k+1])+Math.abs(a.data[k+2]-b.data[k+2])>120) n++; }
      return n;})()`)) as number;
    check(diff > 500, "ROI 込みの画像は、ROI なしと比べて文字・線の分だけ画素が違う", diff);
    fs.writeFileSync(path.join(OUT_DIR, "10-copy-with-roi.png"), Buffer.from(withRoi, "base64"));

    // ── [11] 読み込み直しで復元 ─────────────────────────────
    console.log("\n[11] ビューアの読み込み直しで復元");
    await new Promise((r) => setTimeout(r, 2500)); // 自動保存（デバウンス）を待つ
    const savedBefore = await savedTexts(port, patientKey);
    await viewer.reload({ waitUntil: "domcontentloaded" });
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
    await viewer.waitForTimeout(4000);
    texts = await readTexts(viewer);
    check(hasText(texts, TEXT1), "再読み込み後に文字が復元される", { texts: texts.map((t) => t.text), saved: savedBefore });
    await viewer.screenshot({ path: path.join(OUT_DIR, "11-restored.png") });

    // ── [8] 文字サイズ ─────────────────────────────────────────
    console.log("\n[8] 注釈の文字サイズ 24px");
    await putSettings(port, { "roi.annotationFontSize": "24" });
    await focusViewer(viewer);
    texts = await readTexts(viewer);
    const mine = texts.filter((t) => hasText([t], TEXT1) || hasText([t], "矢印の文字を変更"));
    check(mine.length >= 2 && mine.every((t) => t.size === 24), "文字注釈が 24px になる", mine.map((t) => t.size));
    await viewer.screenshot({ path: path.join(OUT_DIR, "8-font24.png") });
    await putSettings(port, { "roi.annotationFontSize": "14" });
  } finally {
    await d.stop().catch(() => {});
  }
  console.log(`\n結果: 合格 ${passed} / 失敗 ${failures.length}`);
  if (failures.length) {
    console.log(`  失敗: ${failures.join(" / ")}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
