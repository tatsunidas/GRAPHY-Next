/*
 * 塗り ROI（3D マスク）の行の「塗ったスライス数・体積」の表示と、塗ったスライスへの移動の実アプリ検査。
 * 実行: cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 450 npx tsx src/spike/maskSliceNavCheck.ts
 * 幾何ファントム g1_aniso（48 枚・スライス 2.5 mm）の 1 シリーズ。ブラシで離れた 2 枚に塗り、行の表示と ◀ ▶ ・行クリックを確かめる。
 * 負例は、frontend/src/viewer/maskReveal.ts の goTo を一時的に何もしない関数にして、移動の検査が落ちることを見る。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mask-slice-nav");
const { check, summary } = createChecker();

async function fire(v: Page, types: string[], fx: number, fy: number, buttons = 0): Promise<void> {
  await v.evaluate(`(function(){var h=document.querySelectorAll('[data-testid="viewer2d-canvas-host"]')[0];var c=h.querySelector("canvas");var r=c.getBoundingClientRect();var x=r.left+r.width*${fx},y=r.top+r.height*${fy};
    ${JSON.stringify(types)}.forEach(function(t){var o={bubbles:true,cancelable:true,composed:true,clientX:x,clientY:y,button:0,buttons:${buttons}};
      c.dispatchEvent(new PointerEvent(t,Object.assign({},o,{pointerId:1,pointerType:"mouse",isPrimary:true})));c.dispatchEvent(new MouseEvent(t.replace("pointer","mouse"),o));});})()`);
}
async function stroke(v: Page, fx: number, fy: number): Promise<void> {
  await fire(v, ["pointermove"], fx, fy);
  await fire(v, ["pointerdown"], fx, fy, 1);
  for (let i = 1; i <= 6; i++) await fire(v, ["pointermove"], fx + i * 0.02, fy, 1);
  await fire(v, ["pointerup"], fx + 0.12, fy, 0);
  await v.waitForTimeout(600);
}
const sliceNow = async (v: Page): Promise<number> => Number(await v.getByTestId("dim-slider-z").inputValue());
const setSlice = async (v: Page, k: number): Promise<void> => {
  await v.getByTestId("dim-slider-z").fill(String(k));
  await v.waitForTimeout(500);
};
const summaryText = async (v: Page): Promise<string> => (await v.getByTestId("mask-summary").first().textContent()) ?? "";
const sliceCount = async (v: Page): Promise<number> => Number((await v.getByTestId("mask-summary").first().getAttribute("data-slices")) ?? "-1");
async function waitSlices(v: Page, n: number): Promise<number> {
  for (let i = 0; i < 20; i++) { if ((await sliceCount(v)) === n) break; await v.waitForTimeout(250); }
  return sliceCount(v);
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const phantom = path.join(OUT_DIR, "phantom");
  const r = spawnSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-geom-verify-phantom.py"), phantom, "--uid-seed", String(Date.now() % 1_000_000_000)], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ファントム生成に失敗: ${r.stderr}`);
  const files = fs.readdirSync(path.join(phantom, "g1_aniso")).filter((f) => f.endsWith(".dcm")).sort().map((f) => path.join(phantom, "g1_aniso", f));
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
  const sizes = new Set<string>();
  try {
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, files);
    check(imp.imported === files.length && imp.failed === 0, `${files.length} 枚を取り込めた`, imp);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-allperiod-chip").click();
    await page.waitForTimeout(2000);
    await page.locator('[data-testid^="study-row-"]').first().click();
    await page.locator('[data-testid^="series-row-"]').first().click();
    const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(3000);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.waitForTimeout(800);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI ブラシ|ROI Brush/ }).first().click();
    await v.waitForTimeout(1500);

    const A = 10, B = 30;
    check((await v.getByTestId("mask-summary").count()) === 0, "ブラシを選んだだけでは塗り ROI はできない");
    // しきい値を空のまま閉じる代わりに、塗ってから消して「未塗り」の行を作る。
    await setSlice(v, A);
    await stroke(v, 0.4, 0.5);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /消しゴム|Eraser/ }).first().click();
    await v.waitForTimeout(1500);
    await stroke(v, 0.4, 0.5);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI ブラシ|ROI Brush/ }).first().click();
    await v.waitForTimeout(1500);
    check((await v.getByTestId("mask-summary").count()) === 1, "塗ると、塗り ROI の行に要約が出る");
    check(/未塗り|Not painted/.test(await summaryText(v)), "塗る前は「未塗り」", await summaryText(v));
    check((await v.getByTestId("mask-slice-next").first().isDisabled()) && (await v.getByTestId("mask-slice-prev").first().isDisabled()), "塗る前は ◀ ▶ が押せない");

    // ── 1. 離れた 2 枚に塗る → 2 スライス ──
    await setSlice(v, A);
    await stroke(v, 0.4, 0.5);
    check((await waitSlices(v, 1)) === 1, "1 枚塗ると「1 スライス」", await summaryText(v));
    await setSlice(v, B);
    await stroke(v, 0.4, 0.5);
    check((await waitSlices(v, 2)) === 2, "離れた 2 枚に塗ると「2 スライス」", await summaryText(v));
    const txt = await summaryText(v);
    const mlShown = /([\d.]+) mL/.exec(txt)?.[1];
    check(!!mlShown && Number(mlShown) > 0, "体積（mL）が出る", txt);
    await v.getByTestId("mask-stats-run").first().click();
    await v.waitForTimeout(1500);
    const sig = (await v.getByTestId("mask-stats").first().textContent()) ?? "";
    const mlSig = /([\d.]+) mL/.exec(sig)?.[1];
    check(!!mlShown && mlShown === mlSig, "体積は Σ³ の値と一致する（同じ計算）", { mlShown, mlSig, sig: sig.slice(0, 80) });

    // ── 2. 行のクリック: 塗りの無いスライスなら最寄りへ、塗りのあるスライスなら動かない ──
    const clickRow = async (): Promise<void> => {
      await v.locator('[data-testid="roi-row"][data-kind="painted"]').first().locator('span[title]').first().click();
      await v.waitForTimeout(700);
    };
    await setSlice(v, 20 + 3); // B(30) より A(10) が遠い → B 寄りは 23 だと A=13, B=7 → B
    await clickRow();
    check((await sliceNow(v)) === B, "塗りの無いスライス（23）で行をクリックすると、最寄りの塗ったスライス（30）へ移る", { now: await sliceNow(v) });
    await clickRow();
    check((await sliceNow(v)) === B, "塗りのあるスライスで行をクリックしても動かない", { now: await sliceNow(v) });
    await setSlice(v, 14);
    await clickRow();
    check((await sliceNow(v)) === A, "スライス 14 → 最寄りは 10", { now: await sliceNow(v) });

    // ── 3. ◀ ▶ ──
    await setSlice(v, A);
    await v.getByTestId("mask-slice-next").first().click();
    await v.waitForTimeout(700);
    check((await sliceNow(v)) === B, "▶ で、次の塗ったスライス（30）へ", { now: await sliceNow(v) });
    await v.getByTestId("mask-slice-prev").first().click();
    await v.waitForTimeout(700);
    check((await sliceNow(v)) === A, "◀ で、前の塗ったスライス（10）へ戻る", { now: await sliceNow(v) });
    await v.getByTestId("mask-slice-prev").first().click();
    await v.waitForTimeout(700);
    check((await sliceNow(v)) === A, "最初の塗ったスライスで ◀ を押しても動かない（端）", { now: await sliceNow(v) });
    await v.screenshot({ path: path.join(OUT_DIR, "01-summary.png") }).then((b) => sizes.add(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`));

    // ── 4. 消しゴムで A の塗りを全部消す → 1 スライスに減る ──
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /消しゴム|Eraser/ }).first().click();
    await v.waitForTimeout(800);
    await setSlice(v, A);
    for (const fy of [0.44, 0.5, 0.56]) await stroke(v, 0.34, fy);
    await stroke(v, 0.4, 0.5);
    const after = await waitSlices(v, 1);
    check(after === 1, "消しゴムで消すと、要約が「1 スライス」に追従する", { after, txt: await summaryText(v) });
    check(sizes.size === 1, "スクリーンショットの大きさがそろっている", [...sizes]);
  } finally {
    await driver.stop().catch(() => undefined);
  }
  summary();
}
main().catch((e) => { console.error(e); process.exit(1); });
