/*
 * 矢印注釈: 文字を空で決定したら矢だけ残る／取り消し・Esc は矢ごと消える、を実アプリで測るスパイク。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18390 GRAPHY_AUTOMATOR_SCP_PORT=18391 GRAPHY_AUTOMATOR_VITE_PORT=18393 \
 *          xvfb-run -a -s "-screen 0 1920x1200x24" npx tsx src/spike/arrowOnlyCheck.ts
 *   [1] 既定のまま: メニュー「テキスト（矢印付き）」→ドラッグ→入力欄（矢印用の説明）→空で決定 → 矢が残り、文字ボックスは無い。
 *   [2] 取り消し・Esc → 矢ごと消える。文字ありは従来どおり（矢＋文字）。
 *   [3] 負例: 文字だけ（Label）を空で決定しても何も作られない（004 の仕様のまま）。
 *   [4] 矢だけの矢をダブルクリックで編集: 文字を足せる→空で確定しても矢は残る。
 *   [5] 保存: /api/rois に文字なしの矢が入り、目印（ZWSP）が保存に漏れていない。
 *   [6] ビューアを読み込み直しても矢だけが復元される。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "arrow-only-check");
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


interface Ln { x: number; y: number; w: number; h: number }
/** 矢の線（短い印やハンドルを除く）。 */
async function arrowLines(p: Page): Promise<Ln[]> {
  const all = (await p.evaluate(`Array.from(document.querySelectorAll('[data-testid="${HOST}"] svg line')).map(function(l){var r=l.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height};})`)) as Ln[];
  return all.filter((l) => l.w > 20 || l.h > 20);
}
async function drawArrow(p: Page, fx: number, fy: number): Promise<void> {
  await dragOnCanvasHost(p, HOST, 100, 70, 0, 10, { fracX: fx, fracY: fy });
}
async function savedRaw(port: number, key: string): Promise<{ raw: string; arrows: Array<{ tool: string; text?: string }> }> {
  const r = await fetch(`http://127.0.0.1:${port}/api/rois/${encodeURIComponent(key)}`);
  if (!r.ok) throw new Error(`GET /api/rois → ${r.status}`);
  const doc = (await r.json()) as { json?: string };
  const raw = doc.json ?? "";
  const file = raw ? (JSON.parse(raw) as { rois?: Array<{ tool: string; text?: string }> }) : {};
  return { raw, arrows: (file.rois ?? []).filter((x) => x.tool === "ArrowAnnotate") };
}
const ARROW_RE = /(テキスト（矢印付き）|Text \(with arrow\))$/;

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
    const viewer = await d.waitForNewPage(() => mainPage.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
    await viewer.waitForTimeout(3000);

    console.log("\n[1] 空で決定 → 矢だけが残る（既定のまま通る経路）");
    const n0 = (await arrowLines(viewer)).length;
    const t0 = (await readTexts(viewer)).length;
    await pickTool(viewer, ARROW_RE);
    await drawArrow(viewer, 0.30, 0.30);
    await dialog(viewer).waitFor({ state: "visible", timeout: 5000 });
    const hintText = (await dialog(viewer).textContent()) ?? "";
    check(/矢だけ|without a label/.test(hintText), "入力欄に「空なら矢だけ残る」の説明が出る", hintText);
    await viewer.getByTestId("text-annotation-ok").click(); // 空のまま決定
    await dialog(viewer).waitFor({ state: "detached", timeout: 5000 });
    await viewer.waitForTimeout(800);
    const n1 = (await arrowLines(viewer)).length;
    check(n1 === n0 + 1, "矢が 1 本残る", { n0, n1 });
    check((await readTexts(viewer)).length === t0, "文字ボックスは出ない（SVG の文字が増えない）");
    console.log("  [観察] 矢の線:", await viewer.evaluate(`Array.from(document.querySelectorAll('[data-testid="${HOST}"] svg line')).map(function(l){var r=l.getBoundingClientRect();var cs=getComputedStyle(l);return JSON.stringify({x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height),stroke:cs.stroke,op:cs.opacity,vis:cs.visibility,disp:cs.display,attrs:Array.from(l.attributes).map(function(a){return a.name+"="+a.value}).join(" ").slice(0,200)});})`));
    const hb = await hostBox(viewer);
    console.log("  [観察] host:", JSON.stringify(hb));
    await viewer.screenshot({ path: path.join(OUT_DIR, "1-arrow-only.png") });

    console.log("\n[2] 取り消し・Esc → 矢ごと消える。文字ありは従来どおり");
    await drawArrow(viewer, 0.55, 0.30);
    await dialog(viewer).waitFor({ state: "visible", timeout: 5000 });
    await viewer.getByTestId("text-annotation-cancel").click();
    await viewer.waitForTimeout(700);
    check((await arrowLines(viewer)).length === n1, "取り消しでは矢が残らない（負例）");
    await drawArrow(viewer, 0.55, 0.30);
    await dialog(viewer).waitFor({ state: "visible", timeout: 5000 });
    await viewer.keyboard.press("Escape");
    await viewer.waitForTimeout(700);
    check((await arrowLines(viewer)).length === n1, "Esc でも矢が残らない（負例）");
    await drawArrow(viewer, 0.55, 0.55);
    await typeAndOk(viewer, "病変");
    check(hasText(await readTexts(viewer), "病変") && (await arrowLines(viewer)).length === n1 + 2, "文字ありは矢＋文字（従来どおり。線は矢と文字への引き出し線の 2 本）", (await arrowLines(viewer)).length);
    await viewer.screenshot({ path: path.join(OUT_DIR, "2-with-text.png") });

    console.log("\n[3] 負例: 文字だけ（Label）は空で決定しても作られない");
    const t3 = (await readTexts(viewer)).length;
    await pickTool(viewer, /(テキスト|Text)$/);
    await clickAt(viewer, 0.2, 0.8);
    await typeAndOk(viewer, "");
    check((await readTexts(viewer)).length === t3, "Label は空で決定しても作られない（004 の仕様のまま）");

    console.log("\n[4] 矢だけの矢をダブルクリックで編集");
    await pickTool(viewer, ARROW_RE);
    const lines = await arrowLines(viewer);
    const first = lines.sort((a, b) => a.y - b.y || a.x - b.x)[0]; // 最初に描いた矢（上段の左）
    await viewer.mouse.dblclick(first.x, first.y);
    await typeAndOk(viewer, "後から追記");
    check(hasText(await readTexts(viewer), "後から追記"), "矢だけの矢に文字を足せる");
    await viewer.mouse.dblclick(first.x, first.y);
    await dialog(viewer).waitFor({ state: "visible", timeout: 5000 });
    await viewer.getByTestId("text-annotation-input").fill("");
    await viewer.getByTestId("text-annotation-ok").click();
    await viewer.waitForTimeout(800);
    check(!hasText(await readTexts(viewer), "後から追記"), "空で確定すると文字だけが消える");
    check((await arrowLines(viewer)).length === n1 + 2, "矢は残る（矢だけ 1 本＋文字ありの矢 2 本＝線 3 本）", (await arrowLines(viewer)).length);

    console.log("\n[5] 保存");
    let sv = await savedRaw(port, patientKey);
    for (let i = 0; i < 40 && !(sv.arrows.length === 2 && sv.arrows.some((a) => !a.text) && sv.arrows.some((a) => a.text === "病変")); i++) {
      await new Promise((r) => setTimeout(r, 500));
      sv = await savedRaw(port, patientKey);
    }
    check(sv.arrows.length === 2, "矢が 2 本保存されている", sv.arrows);
    check(sv.arrows.some((a) => !a.text) && sv.arrows.some((a) => a.text === "病変"), "文字なしの矢と文字ありの矢が両方ある", sv.arrows);
    check(!sv.raw.includes("\u200b") && !sv.raw.includes("\\u200b"), "目印（ZWSP）が保存に漏れていない", sv.raw.length);

    console.log("\n[6] 読み込み直しで復元");
    await new Promise((r) => setTimeout(r, 2500));
    await viewer.reload({ waitUntil: "domcontentloaded" });
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
    await viewer.waitForTimeout(4000);
    check((await arrowLines(viewer)).length === n1 + 2, "矢が 2 本復元される（線 3 本）", (await arrowLines(viewer)).length);
    check(hasText(await readTexts(viewer), "病変"), "文字ありの矢の文字も復元される");
    await viewer.screenshot({ path: path.join(OUT_DIR, "6-restored.png") });

    console.log("\n[7] 文字なしの矢に ROI 名を出す（「ROI 名を表示」・名前のみ）");
    await viewer.getByTestId("viewer2d-menu-roiTools").click();
    await viewer.getByRole("button", { name: /ROI マネージャ|ROI Manager/i }).first().click({ timeout: 8000 });
    await viewer.waitForTimeout(800);
    const names = viewer.locator('[data-testid="measure-row"] input[type="text"]');
    check((await names.count()) >= 2, "ROI マネージャに矢の行が 2 つ出る（文字なしの矢も含む）", await names.count());
    for (const [i, nm] of ["名前A", "名前B"].entries()) {
      await names.nth(i).fill(nm);
      await names.nth(i).press("Enter");
      await names.nth(i).blur();
    }
    await viewer.waitForTimeout(800);
    const shown = async () => {
      const t = await readTexts(viewer);
      return { a: hasText(t, "名前A"), b: hasText(t, "名前B"), tx: hasText(t, "病変") };
    };
    let st = await shown();
    check(!st.a && !st.b, "既定（名前を表示しない）では名前は出ない", st);
    await putSettings(port, { "roi.showName": "true" });
    await focusViewer(viewer);
    st = await shown();
    check(st.a !== st.b, "「ROI 名を表示」ON: 文字なしの矢の名前だけが出る（文字ありの矢には足されない）", st);
    check(st.tx, "文字ありの矢の文字（病変）は出たまま", st);
    await viewer.waitForTimeout(1500);
    await viewer.screenshot({ path: path.join(OUT_DIR, "7-name-shown.png") });
    await putSettings(port, { "roi.showName": "false" });
    await focusViewer(viewer);
    st = await shown();
    check(!st.a && !st.b, "OFF にすると消える（負例）", st);
    await putSettings(port, { "roi.statsDetail": "nameOnly" });
    await focusViewer(viewer);
    st = await shown();
    check(st.a !== st.b, "「名前のみ」でも出る", st);
    await putSettings(port, { "roi.statsDetail": "compact", "roi.showName": "true" });
    await focusViewer(viewer);
    await new Promise((r) => setTimeout(r, 2500));
    const sv2 = await savedRaw(port, patientKey);
    check(sv2.arrows.some((x) => !x.text) && !sv2.arrows.some((x) => /名前[AB]/.test(x.text ?? "")), "保存の text に名前が漏れていない（文字なしの矢は text なしのまま）", sv2.arrows.map((x) => x.text));
    check(!/"text":"名前/.test(sv2.raw), "保存ファイルのどこにも名前が text として入っていない");
    await viewer.reload({ waitUntil: "domcontentloaded" });
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
    await viewer.waitForTimeout(4000);
    st = await shown();
    check(st.a !== st.b && st.tx, "読み込み直しても名前が出る", st);
    await putSettings(port, { "roi.showName": "false" });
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
