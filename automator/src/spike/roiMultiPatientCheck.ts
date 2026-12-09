/*
 * 複数患者・複数シリーズで、Delete キーと全消去の対象を確かめる実アプリ検査。
 * 実行: cd automator && timeout 400 npx tsx src/spike/roiMultiPatientCheck.ts
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "roi-multi-patient");
const { check, summary } = createChecker();
interface Truth { studyUid: string; seriesUid: string; patientId: string }

/** i 番目のタイルの画像上へ、割合の位置でポインタイベントを送る。 */
async function fire(v: Page, tile: number, types: string[], fx: number, fy: number, buttons = 0): Promise<void> {
  await v.evaluate(`(function(){var h=document.querySelectorAll('[data-testid="viewer2d-canvas-host"]')[${tile}];var c=h.querySelector("canvas");var r=c.getBoundingClientRect();var x=r.left+r.width*${fx},y=r.top+r.height*${fy};
    ${JSON.stringify(types)}.forEach(function(t){var o={bubbles:true,cancelable:true,composed:true,clientX:x,clientY:y,button:0,buttons:${buttons}};
      c.dispatchEvent(new PointerEvent(t,Object.assign({},o,{pointerId:1,pointerType:"mouse",isPrimary:true})));c.dispatchEvent(new MouseEvent(t.replace("pointer","mouse"),o));});})()`);
}
async function stroke(v: Page, tile: number, fx: number, fy: number): Promise<void> {
  await fire(v, tile, ["pointermove"], fx, fy);
  await fire(v, tile, ["pointerdown"], fx, fy, 1);
  for (let i = 1; i <= 6; i++) await fire(v, tile, ["pointermove"], fx + i * 0.02, fy, 1);
  await fire(v, tile, ["pointerup"], fx + 0.12, fy, 0);
  await v.waitForTimeout(500);
}
/** タイル i の SVG 注釈層にある描画要素（円・線・パス）の数。ブラシの円はここに出る。 */
async function svgShapes(v: Page, tile: number): Promise<number> {
  return (await v.evaluate(`(function(){var h=document.querySelectorAll('[data-testid="viewer2d-canvas-host"]')[${tile}];
    var s=h.querySelectorAll("svg");var n=0;for(var i=0;i<s.length;i++)n+=s[i].querySelectorAll("circle,path,line,polyline,ellipse").length;return n;})()`)) as number;
}
async function paintedRows(v: Page): Promise<Array<{ key: string; active: boolean }>> {
  return (await v.evaluate(`[].slice.call(document.querySelectorAll('[data-testid="roi-row"][data-kind="painted"]')).map(function(e){var r=e.querySelector('[data-testid="roi-active-brush"]');return {key:e.getAttribute("data-roi-key"),active:!!r&&r.getAttribute("data-active")==="1"};})`)) as Array<{ key: string; active: boolean }>;
}
/** そのタイルのアクティブなマスクの、全スライスの画素数の合計（segment 値は問わない）。 */
async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "patientMixSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  const [one] = JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth[];
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
  const sizes = new Set<string>();
  const pending: string[] = [];
  try {
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, [path.join(dir, "dicom")]);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-patientid-input").fill(one.patientId);
    await page.getByTestId("search-allperiod-chip").click();
    await page.waitForTimeout(1500);
    await page.locator(`[data-testid="study-row-${one.studyUid}"]`).click();
    await page.locator(`[data-testid="series-row-${one.seriesUid}"]`).click();
    const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.getByPlaceholder(/^(Patient ID|患者ID)$/).fill("MIX10");
    await v.getByRole("button", { name: /^(Search|検索)$/ }).first().click();
    await v.getByText("desc-MIX10").first().click();
    await v.getByTestId("series-toggle").last().click();
    await v.waitForFunction(() => document.querySelectorAll("[data-tile-id]").length === 2, null, { timeout: 20_000 });
    await v.waitForTimeout(2000);
    const dialogs: string[] = [];
    v.on("dialog", (d) => { dialogs.push(d.message()); void d.accept(); });
    const count = async (): Promise<number> => ((await v.evaluate("window.__graphyDebug.getAnnotationCanvasPoints().length")) as number);
    const uids = async (): Promise<string[]> => ((await v.evaluate("window.__graphyDebug.getAnnotationCanvasPoints().map(function(a){return a.uid})")) as string[]);
    const menu = async (name: RegExp): Promise<void> => {
      await v.getByTestId("viewer2d-menu-roi").click();
      await v.getByRole("button", { name }).first().click();
      await v.waitForTimeout(800);
    };
    const rect = async (tile: number): Promise<void> => {
      await menu(/矩形 ROI|Rectangle ROI/);
      await stroke(v, tile, 0.3, 0.3);
      await v.waitForTimeout(600);
    };

    await rect(0);
    const first = await uids();
    await rect(1);
    const both = await uids();
    check(both.length === 2 && first.length === 1, "2 人の患者のタイルに矩形を 1 つずつ", { first, both });

    // 患者をまたぐ選択は、Delete でも消さない（行の Ctrl＋クリックで 2 件にする）。
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.waitForTimeout(800);
    const selected = async (): Promise<string[]> => ((await v.evaluate("window.__graphyDebug.getSelectedAnnotations()")) as string[]);
    for (const u of both) {
      if ((await selected()).includes(u)) continue;
      const row = v.locator(`[data-testid="roi-mgr-row"][data-roi-uid="${u}"]`);
      if ((await row.count()) > 0) await row.click({ position: { x: 2, y: 2 }, modifiers: ["Control"] });
      await v.waitForTimeout(500);
    }
    check((await selected()).length === 2, "2 人の患者の ROI を選択", await selected());
    await v.keyboard.press("Delete");
    await v.waitForTimeout(800);
    const toast = (await v.locator('[data-testid="viewer2d-toast"]').textContent().catch(() => "")) ?? "";
    check((await count()) === 2, "患者をまたぐ選択は消えない", await count());
    check(/患者|patient/.test(toast), "理由を知らせる", toast);
    await v.keyboard.press("Escape");
    await v.waitForTimeout(400);

    // 全消去は、対象タイル（選んだタイル）のシリーズだけ。
    await fire(v, 0, ["pointerdown", "pointerup"], 0.9, 0.9);
    await v.waitForTimeout(500);
    const shift = v.locator("[data-tile-id]").nth(0);
    await shift.click({ modifiers: ["Shift"], position: { x: 20, y: 60 } });
    await v.waitForTimeout(600);
    await menu(/^(ROI を全消去|Clear ROIs)$/);
    check(dialogs.some((m) => /シリーズ|series/.test(m)), "確認の文がシリーズ単位になっている", dialogs);
    const left = await uids();
    check(left.length === 1 && left[0] !== first[0], "選んだタイルの ROI だけが消え、別のシリーズの ROI は残る", { left, first });
    await v.screenshot({ path: path.join(OUT_DIR, "after-clear.png") });
  } finally {
    await driver.stop().catch(() => undefined);
  }
  summary();
}
main().catch((e) => { console.error(e); process.exit(1); });
