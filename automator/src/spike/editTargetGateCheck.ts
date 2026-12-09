/*
 * 複数タイルで、○（編集対象）の塗り ROI だけが編集できることの実アプリ検査。画素は __graphyDebug.getSegCounts で数える。
 * 編集対象は筆のマーク（ラジオ）で選ぶ。
 * 実行: cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 450 npx tsx src/spike/editTargetGateCheck.ts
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "edit-target-gate");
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
async function paintedCount(v: Page, vp: string): Promise<number> {
  const c = (await v.evaluate(`window.__graphyDebug.getSegCounts(${JSON.stringify(vp)})`)) as { total: Record<string, number> } | null;
  return c ? Object.values(c.total).reduce((a, b) => a + b, 0) : -1;
}
const vpOf = (key: string): string => /(graphy-vp-\d+)/.exec(key)?.[1] ?? "";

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
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.waitForTimeout(800);
    const pickBrush = async (re: RegExp = /ROI ブラシ|ROI Brush/): Promise<void> => {
      await v.getByTestId("viewer2d-menu-roiTools").click();
      await v.getByRole("button", { name: re }).first().click();
      await v.waitForTimeout(1500);
    };
    const tileOf = (vp: string): number => (vp === "graphy-vp-0" ? 0 : 1);
    const real = async (tile: number, fx: number, fy: number): Promise<void> => {
      const box = (await v.evaluate(`(function(){var c=document.querySelectorAll('[data-testid="viewer2d-canvas-host"]')[${tile}].querySelector("canvas").getBoundingClientRect();return {x:c.left,y:c.top,w:c.width,h:c.height};})()`)) as { x: number; y: number; w: number; h: number };
      await v.mouse.move(box.x + box.w * fx, box.y + box.h * fy, { steps: 6 });
      await v.waitForTimeout(500);
    };

    // ── 1. 各タイルに ROI が 1 つずつ・○は 1 つ。ツールを選び直しても○は動かない ──
    await pickBrush();
    check((await paintedRows(v)).length === 0, "ブラシを選んだだけでは塗り ROI はできない", await paintedRows(v));
    // タイル 0 に描く → 切る → タイル 1 に描く → タイル 0 の筆を点ける。
    await stroke(v, 0, 0.7, 0.8);
    await v.locator('[data-testid="roi-active-brush"][data-active="1"]').click();
    await v.waitForTimeout(500);
    await stroke(v, 1, 0.7, 0.8);
    let rows = await paintedRows(v);
    check(rows.length === 2 && rows.filter((x) => x.active).length === 1, "切ってから別のタイルに描くと 2 つ目ができ、○は 1 つだけ", rows);
    const B = vpOf(rows.find((x) => x.active)!.key);
    const A = vpOf(rows.find((x) => !x.active)!.key);
    check(!!A && !!B && A !== B, "2 つの塗り ROI は別のタイル", { A, B });
    await v.locator(`[data-testid="roi-row"][data-kind="painted"][data-roi-key*="${A}-"] [data-testid="roi-active-brush"]`).click();
    await v.waitForTimeout(500);
    await pickBrush();
    rows = await paintedRows(v);
    check(rows.length === 2 && vpOf(rows.find((x) => x.active)!.key) === A, "ブラシを選び直しても、○は動かない", rows);
    const a0 = await paintedCount(v, A);
    const b0 = await paintedCount(v, B);

    // ── 2. ○のタイルには塗れる ──
    await stroke(v, tileOf(A), 0.3, 0.3);
    const a1 = await paintedCount(v, A);
    check(a1 > a0, "○のタイルに塗ると、そのタイルの ROI に画素が入る", { a1 });
    check((await paintedCount(v, B)) === b0, "○でないタイルの ROI は変わらない", { b: await paintedCount(v, B) });

    // ── 3. ○でないタイルには塗れない（円も出ない） ──
    await v.mouse.move(150, 600, { steps: 4 });
    await v.waitForTimeout(400);
    const baseB = await svgShapes(v, tileOf(B));
    await real(tileOf(B), 0.5, 0.5);
    const hoverB = await svgShapes(v, tileOf(B));
    check(hoverB === baseB, "○でないタイルでは、ブラシの円が出ない", { baseB, hoverB });
    await real(tileOf(A), 0.5, 0.5);
    check((await svgShapes(v, tileOf(A))) > (await svgShapes(v, tileOf(B))), "○のタイルでは、ブラシの円が出る");
    await stroke(v, tileOf(B), 0.3, 0.3);
    const toast = (await v.locator('[data-testid="viewer2d-toast"]').textContent().catch(() => "")) ?? "";
    check((await paintedCount(v, B)) === b0, "○でないタイルに塗っても、画素は増えない", { b: await paintedCount(v, B) });
    check(/筆のマーク|brush mark/.test(toast), "案内のトーストが出る", toast);
    await v.screenshot({ path: path.join(OUT_DIR, "01-blocked.png") }).then((b) => sizes.add(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`));
    check((await paintedCount(v, A)) === a1, "○のタイルの画素は、別のタイルを触っても変わらない", { a1, a: await paintedCount(v, A) });

    // ── 4. 筆のマークを切り替えると、塗れるタイルが入れ替わる ──
    const brushOf = (vp: string) => v.locator(`[data-testid="roi-row"][data-kind="painted"][data-roi-key*="${vp}-"] [data-testid="roi-active-brush"]`);
    await brushOf(B).click();
    await v.waitForTimeout(500);
    rows = await paintedRows(v);
    check(vpOf(rows.find((x) => x.active)!.key) === B, "筆のマークをクリックすると、その ROI が編集対象（○）になる", rows);
    await stroke(v, tileOf(B), 0.3, 0.3);
    const b1 = await paintedCount(v, B);
    check(b1 > b0, "切り替えたタイルには塗れる", { b1 });
    await stroke(v, tileOf(A), 0.3, 0.6);
    check((await paintedCount(v, A)) === a1, "元のタイルには塗れなくなる", { a1, a: await paintedCount(v, A) });

    // ── 5. 消しゴムも同じ（○でないタイルの塗りは消えない） ──
    await pickBrush(/消しゴム|Eraser/);
    await stroke(v, tileOf(A), 0.3, 0.3);
    check((await paintedCount(v, A)) === a1, "消しゴムも、○でないタイルでは効かない（塗りが消えない）", { a1, a: await paintedCount(v, A) });
    await stroke(v, tileOf(B), 0.3, 0.3);
    check((await paintedCount(v, B)) < b1, "消しゴムは、○のタイルでは効く（画素が減る）", { b1, b: await paintedCount(v, B) });
    // 2D Wand
    await pickBrush(/2D Wand|2D ワンド|Wand 2D|ワンド/);
    const aw = await paintedCount(v, A);
    await fire(v, tileOf(A), ["pointermove"], 0.6, 0.6);
    await fire(v, tileOf(A), ["pointerdown"], 0.6, 0.6, 1);
    await fire(v, tileOf(A), ["pointerup"], 0.6, 0.6, 0);
    await v.waitForTimeout(1500);
    check((await paintedCount(v, A)) === aw, "2D Wand も、○でないタイルでは塗らない", { aw, a: await paintedCount(v, A) });

    // ── 6. 筆のマークの見た目 ──
    await pickBrush();
    const look = (await v.evaluate(`(function(){return [].slice.call(document.querySelectorAll('[data-testid="roi-active-brush"]')).map(function(b){return {active:b.getAttribute("data-active"),bg:getComputedStyle(b).backgroundColor,icon:!!b.querySelector("img"),pressed:b.getAttribute("aria-pressed")};});})()`)) as Array<{ active: string; bg: string; icon: boolean; pressed: string }>;
    check(look.length === 2 && look.every((x) => x.icon), "塗り ROI の行に筆のアイコンがある", look);
    check(look.filter((x) => x.active === "1").every((x) => x.bg === "rgb(11, 92, 173)" && x.pressed === "true") && look.filter((x) => x.active === "0").every((x) => x.bg === "rgb(255, 255, 255)" && x.pressed === "false"), "選択中は青地・非選択は白地（押下の状態と一致）", look);
    await v.screenshot({ path: path.join(OUT_DIR, "02-brush-radio.png") }).then((b) => sizes.add(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`));

    // ── 7. ○のタイルを閉じたあと（○がどのタイルにも載っていない）は、残ったタイルに塗れる ──
    const close = v.locator("[data-tile-id]").nth(tileOf(B)).getByRole("button", { name: "×" }).first();
    if ((await close.count()) > 0) {
      await close.click();
      await v.waitForFunction(() => document.querySelectorAll("[data-tile-id]").length === 1, null, { timeout: 10_000 }).catch(() => undefined);
      await v.waitForTimeout(1500);
      // 画像は 32×32 で、ここまでに全画素が塗られていることがある。消して減らしてから塗り直す。
      const full = await paintedCount(v, A);
      await pickBrush(/消しゴム|Eraser/);
      await stroke(v, 0, 0.5, 0.5);
      const left = await paintedCount(v, A);
      check(left < full, "1 タイルだけの表示では、消しゴムが効く", { full, left });
      await pickBrush();
      await stroke(v, 0, 0.5, 0.5);
      check((await paintedCount(v, A)) > left, "1 タイルだけの表示では、従来どおり塗れる", { left, now: await paintedCount(v, A) });
    } else {
      pending.push("1 タイル表示（タイルを閉じる×が見つからず未達）");
    }
    check(sizes.size === 1, "スクリーンショットの大きさがそろっている", [...sizes]);
  } finally {
    await driver.stop().catch(() => undefined);
  }
  if (pending.length) console.log(`\n[未達] ${pending.join(" / ")}`);
  summary();
}
main().catch((e) => { console.error(e); process.exit(1); });
