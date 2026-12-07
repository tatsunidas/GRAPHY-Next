/*
 * ブラシ ROI の使い勝手の実アプリ検査: ① ブラシの円が、別のタイルへ移ったら消える ② 塗り ROI の新規作成は、ROI マネージャではなく
 * ブラシ選択中のツールバーにある（2 つ目以降）。
 * 実行: cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 450 npx tsx src/spike/brushRoiUxCheck.ts
 * 2 人の患者を 2 タイルで開く。ブラシの円は上流が SVG の注釈層に描くので、各タイルの SVG の描画要素の変化で見る。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "brush-roi-ux");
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
  return (await v.evaluate(`[].slice.call(document.querySelectorAll('[data-testid="roi-row"][data-kind="painted"]')).map(function(e){var r=e.querySelector('input[type="radio"]');return {key:e.getAttribute("data-roi-key"),active:!!(r&&r.checked)};})`)) as Array<{ key: string; active: boolean }>;
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "patientMixSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  const [one] = JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth[];
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
  const sizes = new Set<string>();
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

    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.waitForTimeout(800);
    check((await v.getByTestId("roi-new-painted").count()) === 0, "ROI マネージャに［＋新規 ROI（塗り）］が無い");
    check((await v.getByTestId("tool-new-painted").count()) === 0, "ブラシを選ぶ前は、ツールバーに［＋新規 ROI］が出ない（負例）");

    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI ブラシ|ROI Brush/ }).first().click();
    await v.waitForTimeout(1500);
    check((await v.getByTestId("tool-new-painted").count()) === 1, "ブラシを選ぶと、ツールバーに［＋新規 ROI］が出る");
    // ブラシは全タイルに適用されるので、塗り ROI は表示中のタイルごとに 1 つ自動作成される（ボタン無しで作れる）
    check((await paintedRows(v)).length === 2, "ブラシを選んだだけで、タイルごとに塗り ROI が自動作成される（2 タイル＝2 つ）", await paintedRows(v));

    // ── ブラシの円: タイル 0 で動かすと出て、タイル 1 へ移すと消える ──
    // 実マウスで動かす（ブラウザが本物の mouseleave を出す）。タイル i の画像上の点（割合）へ
    const real = async (tile: number, fx: number, fy: number): Promise<void> => {
      const box = (await v.evaluate(`(function(){var c=document.querySelectorAll('[data-testid="viewer2d-canvas-host"]')[${tile}].querySelector("canvas").getBoundingClientRect();return {x:c.left,y:c.top,w:c.width,h:c.height};})()`)) as { x: number; y: number; w: number; h: number };
      await v.mouse.move(box.x + box.w * fx, box.y + box.h * fy, { steps: 6 });
      await v.waitForTimeout(500);
    };
    await real(0, 0.4, 0.4);
    const over = await svgShapes(v, 0);
    check(over >= 1, "タイル 0 でマウスを動かすと、ブラシの円が描かれる（描画要素が 1 つ以上）", { over });
    await v.screenshot({ path: path.join(OUT_DIR, "01-cursor-on-tile0.png") }).then((b) => sizes.add(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`));
    await real(1, 0.5, 0.5);
    const left = await svgShapes(v, 0);
    check(left < over, "タイル 1 へ移すと、タイル 0 のブラシの円が消える（円が出ていた時より描画要素が減る）", { over, left });
    await v.screenshot({ path: path.join(OUT_DIR, "02-after-leave.png") }).then((b) => sizes.add(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`));
    await real(0, 0.5, 0.5);
    const back = await svgShapes(v, 0);
    check(back > left, "タイル 0 へ戻ると、ブラシの円がまた出る", { left, back });
    // 左の検索パネル（タイルの外）へ出ても消える
    await v.mouse.move(150, 600, { steps: 6 });
    await v.waitForTimeout(500);
    const out = await svgShapes(v, 0);
    check(out < back, "タイルの外（左のパネル）へ出ても、ブラシの円が消える", { back, out });

    // ── 2 つ目の塗り ROI（タイル 0 を触ってから［＋新規 ROI］＝直近に触ったタイルに作られる）──
    await stroke(v, 0, 0.3, 0.3);
    const before = (await paintedRows(v)).map((x) => x.key);
    await v.getByTestId("tool-new-painted").click();
    await v.waitForTimeout(1200);
    let rows = await paintedRows(v);
    const added = rows.filter((x) => !before.includes(x.key));
    const toast = (await v.locator('[data-testid="viewer2d-toast"]').textContent().catch(() => "")) ?? "";
    check(rows.length === 3 && added.length === 1, "［＋新規 ROI］で塗り ROI が 1 つ増える（2→3）", rows);
    check(added.length === 1 && added[0].active && rows.filter((x) => x.active).length === 1, "新しい ROI が編集対象（○）になる", rows);
    check(added.length === 1 && !!added[0]?.key.includes("graphy-vp-0-"), "新しい ROI は直近に触ったタイル（タイル 0）に作られる", added);
    check(/ROI/.test(toast), "作成のトーストが出る", toast);
    await stroke(v, 0, 0.3, 0.6);
    check((await paintedRows(v)).length === 3, "新しい ROI に塗っても ROI は増えない", await paintedRows(v));
    // ブラシを選び直しても増えない
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI ブラシ|ROI Brush/ }).first().click();
    await v.waitForTimeout(1000);
    check((await paintedRows(v)).length === 3, "ブラシを選び直しても ROI は増えない", await paintedRows(v));
    // 消しゴム・Pan では［＋新規 ROI］が出ない
    await v.getByTestId("toolbar-tool-pan").click();
    await v.waitForTimeout(500);
    check((await v.getByTestId("tool-new-painted").count()) === 0, "Pan を選ぶと［＋新規 ROI］は消える（負例）");
    await v.screenshot({ path: path.join(OUT_DIR, "03-end.png") }).then((b) => sizes.add(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`));
    check(sizes.size === 1, "スクリーンショットの大きさがそろっている", [...sizes]);
  } finally {
    await driver.stop().catch(() => undefined);
  }
  summary();
}
main().catch((e) => { console.error(e); process.exit(1); });
