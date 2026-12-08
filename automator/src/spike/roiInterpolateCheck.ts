/*
 * ROI のスライス間補間（選択した 2 つの ROI の間のスライスへ、形状補間で ROI を作る）の実機検証スパイク。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=.. GRAPHY_AUTOMATOR_SCP_PORT=.. GRAPHY_AUTOMATOR_VITE_PORT=.. \
 *          npx tsx src/spike/roiInterpolateCheck.ts
 * 前提: backend jar（`cd backend && mvn -q -Dfrontend.skip=true -DskipTests package`）と fixture ct-basic。
 *
 * 本物の Electron・本物の backend・本物の CT。利用者と同じ操作（矩形 ROI を 2 枚に描く → ROI マネージャの行を Ctrl＋クリックで 2 つ選ぶ →
 * ROI Tools メニューの「スライス間を補間」）を押して、間のスライスに ROI が出ることを画面（ROI マネージャの件数・ROI 脇の面積）で見る。
 * 負例: 1 つだけ選んで押す → 作られず理由が出る。もう一度押す → 既に ROI があるので増えない。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "roi-interpolate-check");
const HOST = "viewer2d-canvas-host";

const AREA = /面積|Area/;
const COORD = /座標|Coord/;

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

/** ROI 脇の textBox に**いま描かれている文字**を読む（画面から測る）。 */
async function readTextBoxLines(page: Page): Promise<string[]> {
  return page.evaluate(`
    (function () {
      var host = document.querySelector('[data-testid="${HOST}"]');
      if (!host) return [];
      var out = [];
      host.querySelectorAll("svg text").forEach(function (t) {
        var spans = t.querySelectorAll("tspan");
        if (spans.length) spans.forEach(function (s) { out.push((s.textContent || "").trim()); });
        else out.push((t.textContent || "").trim());
      });
      return out.filter(function (s) { return s.length > 0; });
    })()
  `) as Promise<string[]>;
}

/** キャンバス上の 1 点をクリック（プローブ・ROI の選択）。 */
async function clickCanvas(page: Page, fracX: number, fracY: number): Promise<void> {
  const args = JSON.stringify({ hostTestId: HOST, fracX, fracY });
  await page.evaluate(`
    (function (a) {
      var host = document.querySelector('[data-testid="' + a.hostTestId + '"]');
      var canvas = host && host.querySelector("canvas");
      if (!canvas) throw new Error("canvas not found");
      var r = canvas.getBoundingClientRect();
      var x = r.left + r.width * a.fracX, y = r.top + r.height * a.fracY;
      function fire(type, btns) {
        var common = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, buttons: btns };
        canvas.dispatchEvent(new PointerEvent(type, Object.assign({}, common, { pointerId: 1, pointerType: "mouse", isPrimary: true })));
        canvas.dispatchEvent(new MouseEvent(type.replace("pointer", "mouse"), common));
      }
      fire("pointermove", 0); fire("pointerdown", 1); fire("pointerup", 0);
    })(${args})
  `);
}

async function pickTool(page: Page, labelRe: RegExp, menu: "roi" | "measure" = "roi"): Promise<void> {
  await page.getByTestId(`viewer2d-menu-${menu}`).click();
  await page.getByRole("button", { name: labelRe }).first().click();
  await page.waitForTimeout(250);
}

async function clearRois(page: Page): Promise<void> {
  await page.getByTestId("viewer2d-menu-roi").click();
  await page.getByRole("button", { name: /^(ROI を全消去|Clear ROIs)$/ }).first().click();
  await page.waitForTimeout(800);
  // 計測（長さ・プローブなど）は「計測」メニューの別の全消去。ROI と計測の両方を空にする。
  await page.getByTestId("viewer2d-menu-measure").click();
  await page.getByRole("button", { name: /^(計測を全消去|Clear measurements)$/ }).first().click();
  await page.waitForTimeout(800);
}

async function openRoiManager(page: Page): Promise<void> {
  if (await page.getByTestId("roi-mgr-save").isVisible().catch(() => false)) return;
  await page.getByTestId("viewer2d-menu-roiTools").click();
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
  await page.getByTestId("roi-mgr-save").waitFor({ state: "visible", timeout: 10_000 });
}

/** 表示中スライス（Z スライダーの値）。画面の状態そのもの。 */
async function sliceIndex(page: Page): Promise<number> {
  return Number(await page.getByTestId("dim-slider-z").inputValue());
}

async function setSlice(page: Page, z: number): Promise<void> {
  await page.getByTestId("dim-slider-z").fill(String(z));
  await page.waitForTimeout(900);
}

/** ROI マネージャの行数（＝画面に見えている ROI の数）。 */
async function roiRowCount(page: Page): Promise<number> {
  return page.locator('[data-testid="roi-mgr-row"]').count();
}

/** `座標: (123, 45)` から数値対を取り出す。 */
function coordOf(lines: string[]): [number, number] | null {
  for (const l of lines) {
    if (!COORD.test(l)) continue;
    const m = /\((-?\d+),\s*(-?\d+)\)/.exec(l);
    if (m) return [Number(m[1]), Number(m[2])];
  }
  return null;
}

/** `面積: 12.44 mm²` の数値。 */
function areaOf(lines: string[]): number | null {
  for (const l of lines) {
    if (!AREA.test(l)) continue;
    const m = /(-?\d+(?:\.\d+)?)/.exec(l.replace(/^[^:]*:/, ""));
    if (m) return Number(m[1]);
  }
  return null;
}

async function openViewer(driver: DesktopDriver): Promise<Page> {
  const mainPage = driver.page;
  mainPage.on("console", (m) => {
    if (m.type() === "error") console.log(`  [renderer error] ${m.text()}`);
  });
  await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
  await openFirstSeriesInViewer(mainPage, createStepRecorder());
  const viewerPage = await driver.waitForNewPage(
    () => mainPage.getByTestId("viewer2d-toolbar-button").click(),
    (url) => url.includes("2dviewer"),
  );
  viewerPage.on("console", (m) => {
    const txt = m.text();
    if (/roi paste|roi restore/.test(txt)) console.log(`  [viewer log] ${txt}`);
  });
  await viewerPage.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
  await viewerPage.waitForTimeout(3000);
  return viewerPage;
}


const TOOLS_MENU = "viewer2d-menu-roiTools";
async function toast(page: Page): Promise<string> {
  return (await page.locator('[data-testid="viewer2d-toast"]').textContent().catch(() => null)) ?? "";
}
async function pressInterpolate(page: Page): Promise<void> {
  await page.getByTestId(TOOLS_MENU).click();
  await page.getByRole("button", { name: /スライス間を補間|Interpolate between slices/i }).first().click();
  await page.waitForTimeout(1500);
}
async function rowTexts(page: Page): Promise<string[]> {
  return page.locator('[data-testid="roi-mgr-row"]').allTextContents();
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const d = new DesktopDriver();
  await d.start();
  try {
    console.log(`  reset: ${JSON.stringify(await resetDb(d.ports.http))}`);
    console.log(`  import: ${JSON.stringify(await importFixtureCategory(d.ports.http, "ct-basic"))}`);
    const viewer = await openViewer(d);
    viewer.on("dialog", (dlg) => void dlg.accept());
    await clearRois(viewer);

    // 矩形 ROI を 10 枚目（小）と 16 枚目（大）に描く
    await setSlice(viewer, 10);
    await pickTool(viewer, /矩形 ROI|Rectangle ROI/);
    await dragOnCanvasHost(viewer, HOST, 60, 50, 0, 10, { fracX: 0.35, fracY: 0.35 });
    await viewer.waitForTimeout(1200);
    const areaA = areaOf(await readTextBoxLines(viewer));
    await setSlice(viewer, 16);
    await dragOnCanvasHost(viewer, HOST, 200, 160, 0, 10, { fracX: 0.30, fracY: 0.30 });
    await viewer.waitForTimeout(1200);
    const areaB = areaOf(await readTextBoxLines(viewer));
    check(areaA !== null && areaB !== null && areaB > areaA, "キーの ROI が 2 枚に描け、後のほうが大きい", { areaA, areaB });
    await openRoiManager(viewer);
    await viewer.getByTitle(/W\/L|ウィンドウ/).first().click();
    await viewer.waitForTimeout(300);
    check((await roiRowCount(viewer)) === 2, "ROI マネージャに 2 行");

    // 負例: 1 つだけ選んで押す
    console.log("\n[1] 負例: 1 つだけ選ぶ → 作られず、理由が出る");
    await viewer.locator('[data-testid="roi-mgr-row"]').first().click({ position: { x: 2, y: 2 } });
    await viewer.waitForTimeout(800);
    await pressInterpolate(viewer);
    const t1 = await toast(viewer);
    console.log(`  toast: ${t1}`);
    check(/2 つ以上|two or more/i.test(t1), "理由（2 つ以上選ぶ）が出る", t1);
    check((await roiRowCount(viewer)) === 2, "ROI は増えない");

    // 正例: 2 つ選ぶ（行を Ctrl＋クリック）
    console.log("\n[2] 2 つ選んで「スライス間を補間」");
    await viewer.locator('[data-testid="roi-mgr-row"]').first().click({ position: { x: 2, y: 2 } });
    await viewer.waitForTimeout(500);
    await viewer.locator('[data-testid="roi-mgr-row"]').nth(1).click({ position: { x: 2, y: 2 }, modifiers: ["Control"] });
    await viewer.waitForTimeout(800);
    await pressInterpolate(viewer);
    const t2 = await toast(viewer);
    console.log(`  toast: ${t2}`);
    await openRoiManager(viewer);
    const rows = await roiRowCount(viewer);
    check(rows === 2 + 5, "間の 5 枚（11〜15）に ROI が作られ、計 7 行", rows);
    check(/5 個|5 ROI/.test(t2), "通知に作成数 5 が出る（文中の位置で確認）", t2);
    check(/推定|estimate/.test(t2), "通知に「補間は推定」の注意が出る", t2);
    const texts = await rowTexts(viewer);
    const zs = texts.map((x) => /z(\d+) c/.exec(x)?.[1]).map(Number);
    check(JSON.stringify([...zs].sort((p, q) => p - q)) === JSON.stringify([11, 12, 13, 14, 15, 16, 17]), "行の ZCT scope が 11〜17（1 始まり）＝キーの間の 5 枚に作られた", zs);

    const names = await viewer.locator('[data-testid="roi-mgr-row"] input:not([type="checkbox"]):not([type="color"]):not([type="number"])')
      .evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    const made = names.filter((n) => /\((補間|interpolated)\)$/.test(n));
    check(made.length === 5 && !names.some((n) => /コピー|\(copy\)/i.test(n)), "補間で作った 5 行の名前は「元の名前 (補間)」で、「コピー」は付かない", names);

    // 画面の値: 各スライスの面積が A と B の間で単調に変わる
    const areas: Array<number | null> = [];
    for (let z = 10; z <= 16; z++) {
      await setSlice(viewer, z);
      areas.push(areaOf(await readTextBoxLines(viewer)));
    }
    console.log(`  面積（10→16 枚目）: ${areas.join(", ")}`);
    check(areas.every((v) => v !== null), "10〜16 枚目のどれにも ROI が描かれている", areas);
    const mono = areas.every((v, i) => i === 0 || (v !== null && areas[i - 1] !== null && v >= (areas[i - 1] as number) - 1e-6));
    check(mono, "🔴 面積が 10→16 枚目で単調に増える（形が連続して変わる）", areas);
    await setSlice(viewer, 13);
    await viewer.screenshot({ path: path.join(OUT_DIR, "2-interpolated-13.png") });

    // 負例: もう一度押しても増えない
    console.log("\n[3] 負例: 同じ 2 つでもう一度 → 既に ROI があるので増えない");
    await openRoiManager(viewer);
    const all = await rowTexts(viewer);
    const keyIdx = all.map((x, i) => (/z(11|17) c/.test(x) ? i : -1)).filter((i) => i >= 0);
    check(keyIdx.length === 2, "キーの行が 2 本見つかる", all);
    await viewer.locator('[data-testid="roi-mgr-row"]').nth(keyIdx[0]).click({ position: { x: 2, y: 2 } });
    await viewer.waitForTimeout(500);
    await viewer.locator('[data-testid="roi-mgr-row"]').nth(keyIdx[1]).click({ position: { x: 2, y: 2 }, modifiers: ["Control"] });
    await viewer.waitForTimeout(800);
    await pressInterpolate(viewer);
    const t3 = await toast(viewer);
    console.log(`  toast: ${t3}`);
    check((await roiRowCount(viewer)) === 7, "ROI は増えない（7 行のまま）");
    check(/5 slice\(s\) skipped because they already have an ROI|5 枚は既に ROI/.test(t3), "「既に ROI があるため作らず」と 5 枚の理由が出る", t3);

    // [4] 7 本（キー 2 ＋補間 5）を全部選び MERGE (OR) → 3D のマスクになる
    console.log("\n[4] 7 本を選んで MERGE (OR)");
    await openRoiManager(viewer);
    const panelBefore = (await viewer.locator('[data-testid="roi-mgr-save"]').locator("xpath=ancestor::div[3]").textContent().catch(() => "")) ?? "";
    console.log(`  panel(before): ${panelBefore.replace(/\s+/g, " ").slice(0, 300)}`);
    await viewer.locator('[data-testid="roi-mgr-row"]').first().click({ position: { x: 2, y: 2 } });
    for (let i = 1; i < 7; i++) {
      await viewer.locator('[data-testid="roi-mgr-row"]').nth(i).click({ position: { x: 2, y: 2 }, modifiers: ["Control"] });
      await viewer.waitForTimeout(200);
    }
    await viewer.waitForTimeout(600);
    await viewer.screenshot({ path: path.join(OUT_DIR, "4-selected.png") });
    await viewer.getByRole("button", { name: /MERGE \(OR\)/ }).first().click();
    await viewer.waitForTimeout(4000);
    await viewer.screenshot({ path: path.join(OUT_DIR, "4-merged.png") });
    const panelAfter = (await viewer.locator('[data-testid="roi-mgr-save"]').locator("xpath=ancestor::div[3]").textContent().catch(() => "")) ?? "";
    await viewer.getByText("Σ³").first().click();
    await viewer.waitForTimeout(3000);
    console.log(`  vol dialog: ${((await viewer.locator("body").innerText()).match(/(体積|Volume)[^\n]*\n?[^\n]*/gi) ?? []).slice(0, 6).join(" | ")}`);
    await viewer.screenshot({ path: path.join(OUT_DIR, "4-volume.png") });
    console.log(`  panel(after): ${panelAfter.replace(/\s+/g, " ").slice(0, 600)}`);

    // 貼り付け・複製の「(コピー)」は変わらない
    await openRoiManager(viewer);
    const before = await roiRowCount(viewer);
    await viewer.locator('[data-testid="roi-mgr-row"]').first().getByTestId("roi-mgr-duplicate").click();
    await viewer.waitForTimeout(1200);
    const dup = await viewer.locator('[data-testid="roi-mgr-row"] input:not([type="checkbox"]):not([type="color"]):not([type="number"])')
      .evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    check((await roiRowCount(viewer)) === before + 1 && dup.filter((n) => /コピー|\(copy\)/i.test(n)).length === 1, "複製した ROI には、これまでどおり「コピー」が付く", dup);
  } finally {
    await d.stop();
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  if (failures.length) {
    console.log(failures.join("\n"));
    process.exitCode = 1;
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
