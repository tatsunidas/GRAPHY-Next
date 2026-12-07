/*
 * ROI マネージャの「塗りつぶし」ボタンの実アプリ検査: チェックの代わりにボタンがある・押した直後に画像が変わる（他の操作なし）。
 * 円 ROI は SVG の fill-opacity、塗り ROI は画像のキャンバスの赤い画素数で見る。
 * 実行: cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 450 npx tsx src/spike/fillToggleCheck.ts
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "fill-toggle");
const { check, summary } = createChecker();
interface Truth { studyUid: string; seriesUid: string; patientId: string }

const box = async (v: Page) => (await v.evaluate(`(function(){var c=document.querySelectorAll('[data-testid="viewer2d-canvas-host"]')[0].querySelector("canvas").getBoundingClientRect();return {x:c.left,y:c.top,w:c.width,h:c.height};})()`)) as { x: number; y: number; w: number; h: number };
const pt = async (v: Page, fx: number, fy: number): Promise<[number, number]> => { const b = await box(v); return [b.x + b.w * fx, b.y + b.h * fy]; };
async function click(v: Page, fx: number, fy: number): Promise<void> {
  const [x, y] = await pt(v, fx, fy);
  await v.mouse.move(x, y, { steps: 3 }); await v.mouse.down(); await v.mouse.up(); await v.waitForTimeout(500);
}
async function drag(v: Page, a: [number, number], b: [number, number]): Promise<void> {
  const [x1, y1] = await pt(v, ...a); const [x2, y2] = await pt(v, ...b);
  await v.mouse.move(x1, y1, { steps: 3 }); await v.mouse.down(); await v.mouse.move(x2, y2, { steps: 8 }); await v.mouse.up(); await v.waitForTimeout(600);
}
async function pickTool(v: Page, menus: string[], re: RegExp): Promise<void> {
  for (const m of menus) {
    await v.getByTestId(m).click();
    const b = v.getByRole("button", { name: re }).first();
    if ((await b.count()) > 0) { await b.click(); await v.waitForTimeout(400); return; }
    await v.getByTestId(m).click();
  }
  throw new Error(`ツールが見つからない: ${re}`);
}

/** 円 ROI の塗り（属性）。塗られていなければ 0、塗られていれば不透明度、円が無ければ -1。 */
const circleFill = async (v: Page): Promise<number> => (await v.evaluate(`(function(){var c=document.querySelector('[data-testid="viewer2d-canvas-host"] svg circle');if(!c)return -1;var f=c.getAttribute("fill");if(!f||f==="none"||f==="transparent")return 0;return Number(c.getAttribute("fill-opacity"));})()`)) as number;
/** 画像キャンバスの赤い画素の数（塗り ROI の赤）。 */
const redPixels = async (v: Page): Promise<number> => (await v.evaluate(`(function(){var c=document.querySelector('[data-testid="viewer2d-canvas-host"] canvas');var t=document.createElement("canvas");t.width=c.width;t.height=c.height;var g=t.getContext("2d");g.drawImage(c,0,0);var d=g.getImageData(0,0,t.width,t.height).data;var n=0;for(var i=0;i<d.length;i+=4){if(d[i]>d[i+1]+30&&d[i]>d[i+2]+30)n++;}return n;})()`)) as number;

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "patientMixSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  const [one] = JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth[];
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
  const port = driver.ports.http;
  const sizes = new Set<string>();
  try {
    await driver.start();
    const page = driver.page;
    await resetDb(port);
    await importPaths(port, [path.join(dir, "dicom")]);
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
    await v.waitForTimeout(2500);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.waitForTimeout(800);

    const fillBtn = (kind: "shape" | "painted") => v.locator(kind === "shape" ? '[data-testid="roi-mgr-row"] [data-testid="roi-row-fill"]' : '[data-testid="roi-row"][data-kind="painted"] [data-testid="roi-row-fill"]').first();

    // ── 円 ROI ──
    await pickTool(v, ["viewer2d-menu-roi"], /(円 ROI|Circle ROI)$/);
    await drag(v, [0.3, 0.3], [0.4, 0.3]);
    check((await v.locator('[data-testid="roi-mgr-row"] input[type="checkbox"]').count()) === 1, "形の行のチェックは選択用の 1 つだけ（塗りつぶしのチェックは無い）");
    check((await fillBtn("shape").getAttribute("aria-pressed")) === "false", "円は塗りつぶし OFF が初期");
    const f0 = await circleFill(v);
    check(f0 === 0, "初期の円は塗られていない", { f0 });
    await fillBtn("shape").click();
    await v.waitForTimeout(400);
    const f1 = await circleFill(v);
    check(Math.abs(f1 - 0.3) < 1e-6, "押した直後に円が塗られる（他の操作なし）", { f1 });
    await v.screenshot({ path: path.join(OUT_DIR, "01-circle-filled.png") }).then((b) => sizes.add(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`));
    await v.getByTestId("toolbar-tool-wl").click();
    await v.mouse.move(...(await pt(v, 0.6, 0.5)));
    await v.mouse.down(); await v.mouse.move(...(await pt(v, 0.65, 0.55)), { steps: 5 }); await v.mouse.up();
    await v.waitForTimeout(600);
    check(Math.abs((await circleFill(v)) - 0.3) < 1e-6, "W/L を変えて描き直されても塗りは残る", { f: await circleFill(v) });
    await fillBtn("shape").click();
    await v.waitForTimeout(400);
    check((await circleFill(v)) === 0, "もう一度押すと直後に塗りが消える", { f: await circleFill(v) });

    // ── 塗り ROI ──
    await pickTool(v, ["viewer2d-menu-roiTools"], /ROI ブラシ|ROI Brush/);
    await v.waitForTimeout(1200);
    await drag(v, [0.55, 0.7], [0.7, 0.7]);
    await v.getByTestId("toolbar-tool-wl").click();
    await v.waitForTimeout(800);
    check((await v.locator('[data-testid="roi-row"][data-kind="painted"] input[type="checkbox"]').count()) === 1, "塗りの行のチェックは選択用の 1 つだけ");
    check((await fillBtn("painted").getAttribute("aria-pressed")) === "true", "塗り ROI は塗りつぶし ON が初期");
    const r0 = await redPixels(v);
    check(r0 > 500, "塗り ROI の赤い画素がある", { r0 });
    await fillBtn("painted").click();
    await v.waitForTimeout(400);
    const r1 = await redPixels(v);
    check(r1 < r0 * 0.6, "押した直後に塗りが消え、輪郭だけになる（赤い画素が大きく減る）", { r0, r1 });
    await v.screenshot({ path: path.join(OUT_DIR, "02-painted-outline.png") }).then((b) => sizes.add(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`));
    // 行が描き直されても状態は一致
    await v.locator('[data-testid="roi-row"][data-kind="painted"] [data-testid="roi-row-visible"]').first().click();
    await v.locator('[data-testid="roi-row"][data-kind="painted"] [data-testid="roi-row-visible"]').first().click();
    await v.waitForTimeout(600);
    check((await fillBtn("painted").getAttribute("aria-pressed")) === "false", "表示を切り替えて行が描き直されても、ボタンは OFF のまま");
    await fillBtn("painted").click();
    await v.waitForTimeout(400);
    const r2 = await redPixels(v);
    check(r2 > r0 * 0.9, "もう一度押すと直後に塗りが戻る", { r0, r2 });
    check(sizes.size === 1, "スクリーンショットの大きさがそろっている", [...sizes]);
  } finally {
    await driver.stop().catch(() => undefined);
  }
  summary();
}
main().catch((e) => { console.error(e); process.exit(1); });
