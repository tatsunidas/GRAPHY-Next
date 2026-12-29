/*
 * 整形の窓の「小さい島を消す・最大の島だけ残す・なめらかにする」と、膨張 − 元（周囲の帯）を実機で確かめるスパイク。
 *
 * 実行:  cd automator && npx tsx src/spike/maskIslandsCheck.ts
 *
 * 合成 CT（`scripts/make-ct-quant-phantom.py`）をしきい値 [40, 70] で塗ると、互いに離れた直方体 3 つ
 * （5000・7200・72000 画素。1 画素 1.4 mm³）になる。期待値はこの直方体から、アプリと別の実装で数える。
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { WebDriver } from "../driver/webDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = process.env.MORPH_OUT ?? path.join(AUTOMATOR_ROOT, ".results", "mask-islands-check");
fs.mkdirSync(OUT, { recursive: true });
const CASE = path.join(OUT, "phantom");
execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "make-ct-quant-phantom.py"), CASE], { stdio: "ignore" });
const { check, summary } = createChecker();
const NX = 128, NY = 112, NZ = 40, COL = 0.7, ROW = 0.8, DZ = 2.5;
const SOURCE = 84200;
type Box = { k: [number, number]; y: [number, number]; x: [number, number] };
const BOXES: Box[] = [
  { k: [8, 19], y: [50, 69], x: [15, 44] },
  { k: [2, 37], y: [10, 59], x: [70, 109] },
  { k: [25, 34], y: [75, 99], x: [60, 79] },
];
// ── 画面の操作 ──────────────────────────────────────────────────────
const total1 = async (p: Page): Promise<number> =>
  p.evaluate(() => (window as any).__graphyDebug.getSegCounts()?.total["1"] ?? 0);
async function openRoiManager(p: Page): Promise<void> {
  await p.getByTestId("viewer2d-menu-roiTools").click();
  await p.getByRole("button", { name: /ROI マネージャ/ }).first().click();
}
/** 塗りのあるスライスを出してから撮る（既定の 1 枚目は空）。 */
async function gotoSlice(p: Page, k: number): Promise<void> {
  await p.evaluate((val) => {
    const el = document.querySelector('input[type="range"][max="39"]') as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(el, String(val));
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, k);
  await p.waitForTimeout(1_200);
}
const rows = (p: Page) => p.locator('[data-testid="roi-row"][data-kind="painted"]');

async function activate(p: Page, i: number): Promise<number> {
  const brush = rows(p).nth(i).getByTestId("roi-active-brush");
  // 点いている筆を押すと編集モードが切れるので、点いていないときだけ押す。
  if ((await brush.getAttribute("data-active")) !== "1") await brush.click();
  await p.waitForTimeout(1_000);
  return total1(p);
}
async function selectOnly(p: Page, i: number): Promise<void> {
  for (let j = 0; j < (await rows(p).count()); j++) await rows(p).nth(j).getByTestId("roi-row-select").setChecked(j === i);
}
async function openMorph(p: Page, i: number): Promise<void> {
  await selectOnly(p, i);
  await p.getByTestId("roi-mgr-morph").click();
  await p.getByTestId("morph-dialog").waitFor();
  await p.waitForTimeout(1_500);
}
async function openViewer(driver: WebDriver, main: Page): Promise<Page> {
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
  await main.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });
  const v = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
  await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().waitFor({ timeout: 60_000 });
  await v.waitForTimeout(4_000);
  return v;
}


/** 実寸の半径の楕円体の中で、塗りが過半の画素を数える（中央値の期待値。総当たり）。 */
function medianCount(r: number): number {
  const off: number[][] = [];
  for (let z = -3; z <= 3; z++) for (let y = -6; y <= 6; y++) for (let x = -6; x <= 6; x++)
    if ((x * COL) ** 2 + (y * ROW) ** 2 + (z * DZ) ** 2 <= r * r + 1e-9) off.push([x, y, z]);
  const inside = (x: number, y: number, k: number) => BOXES.some((b) => x >= b.x[0] && x <= b.x[1] && y >= b.y[0] && y <= b.y[1] && k >= b.k[0] && k <= b.k[1]);
  let n = 0;
  for (let k = 0; k < NZ; k++) for (let y = 0; y < NY; y++) for (let x = 0; x < NX; x++) {
    let on = 0;
    for (const [dx, dy, dz] of off) if (inside(x + dx, y + dy, k + dz)) on++;
    if (on * 2 > off.length) n++;
  }
  return n;
}
const attr = async (p: Page, id: string, name: string) => Number(await p.getByTestId(id).getAttribute(name));
async function choose(p: Page, i: number, op: string): Promise<void> {
  await openMorph(p, i);
  await p.getByTestId("morph-op").selectOption(op);
}
async function run(p: Page): Promise<void> {
  await p.getByTestId("morph-run").click();
  await p.getByTestId("morph-result").filter({ hasText: /完了|空|できません/ }).waitFor({ timeout: 120_000 });
  await p.waitForTimeout(1_500);
}
async function close(p: Page): Promise<void> {
  await p.getByTestId("morph-close").click();
}

const port = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const driver = new WebDriver(
  { http: port("GRAPHY_AUTOMATOR_HTTP_PORT", 18490), scp: port("GRAPHY_AUTOMATOR_SCP_PORT", 18491), vite: port("GRAPHY_AUTOMATOR_VITE_PORT", 18493) },
  { viewport: { width: 1600, height: 900 }, locale: "ja-JP" },
);
try {
  await driver.start();
  const main = driver.page;
  await waitForMainScreenReady(main, 60_000);
  await resetDb(driver.ports.http);
  check((await importPaths(driver.ports.http, [CASE])).imported === NZ, "合成 CT を取り込めた");
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  let v = await openViewer(driver, main);

  // しきい値で元の塗りを作る
  const cv = await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox();
  await v.mouse.click(cv!.x + 5, cv!.y + 5);
  await v.getByTestId("viewer2d-menu-roiTools").click();
  await v.getByRole("button", { name: /^しきい値/ }).first().click();
  await v.waitForTimeout(1_500);
  for (const [id, val] of [["threshold-lower", "40"], ["threshold-upper", "70"]]) {
    await v.getByTestId(id).fill(val);
    await v.getByTestId(id).press("Enter");
  }
  await v.getByTestId("threshold-scope-all").click();
  await v.waitForTimeout(4_000);
  await v.getByTestId("threshold-commit").click();
  await v.waitForTimeout(2_000);
  await openRoiManager(v);
  await v.waitForTimeout(1_500);
  check((await total1(v)) === SOURCE, "元の塗り = 84200 画素", await total1(v));
  check((await rows(v).count()) === 1, "塗り ROI は 1 件");

  await gotoSlice(v, 12);
  const n = async () => rows(v).count();

  // 1. 小さい島を消す: しきい値は初め空欄で、単位は mm³
  await choose(v, 0, "islandsSmall");
  await v.getByTestId("morph-island-conn").waitFor();
  await v.waitForTimeout(1_500);
  check((await v.getByTestId("morph-island-min").inputValue()) === "" && (await v.getByTestId("morph-run").isDisabled()), "初めはしきい値が空欄で実行できない");
  check((await v.getByTestId("morph-island-unit").innerText()) === "mm³", "単位は mm³");
  await v.getByTestId("morph-island-min").fill("8000");
  check((await attr(v, "morph-island-preview", "data-total")) === 3 && (await attr(v, "morph-island-preview", "data-removed")) === 1
    && (await attr(v, "morph-island-preview", "data-removed-voxels")) === 5000, "8000 mm³: 3 個のうち 5000 画素の 1 個が消える");
  await v.screenshot({ path: path.join(OUT, "01-small.png") });
  await v.getByTestId("morph-island-min").fill("7000");
  check((await v.getByTestId("morph-run").isDisabled()) === true, "ちょうど 7000 mm³ は残るので、消える島が無く実行できない", await attr(v, "morph-island-preview", "data-removed"));
  await v.getByTestId("morph-island-min").fill("200000");
  check(await v.getByTestId("morph-run").isDisabled(), "全部消えるしきい値では実行できない");
  await v.getByTestId("morph-island-min").fill("8000");
  await run(v);
  check((await n()) === 2 && (await total1(v)) === 79200, "実行すると 79200 画素の新しい塗り", await total1(v));
  await close(v);
  check((await activate(v, 0)) === SOURCE, "元の塗りは変わらない");

  // 2. 次に開くと前のしきい値。2D に変えると単位が mm² で空欄
  await choose(v, 0, "islandsSmall");
  await v.waitForTimeout(1_500);
  check((await v.getByTestId("morph-island-min").inputValue()) === "8000", "前のしきい値が入っている");
  await v.getByTestId("morph-dim-2d").check();
  await v.waitForTimeout(1_000);
  const twoD = { unit: await v.getByTestId("morph-island-unit").innerText(), min: await v.getByTestId("morph-island-min").inputValue() };
  check(twoD.unit === "mm²" && twoD.min === "", "2D は mm² で空欄", twoD);
  // 2. 最大の島だけ残す
  await v.getByTestId("morph-dim-3d").check();
  await v.getByTestId("morph-op").selectOption("islandsLargest");
  await v.getByTestId("morph-island-preview").waitFor();
  await run(v);
  check((await total1(v)) === 72000, "最大の島 = 72000 画素", await total1(v));
  await close(v);
  await activate(v, 0);

  // 3. 中央値
  const expMed = medianCount(3);
  check(expMed < SOURCE && expMed > 0.9 * SOURCE, "期待値の前提（角が落ちる）", expMed);
  await choose(v, 0, "smooth");
  await v.getByTestId("morph-smooth-size").fill("3");
  await v.getByTestId("morph-smooth-preview").waitFor({ timeout: 60_000 });
  check((await attr(v, "morph-smooth-preview", "data-before")) === SOURCE && (await attr(v, "morph-smooth-preview", "data-after")) === expMed,
    `中央値 3 mm の実行前の表示 = ${expMed}`, await attr(v, "morph-smooth-preview", "data-after"));
  await v.screenshot({ path: path.join(OUT, "02-smooth.png") });
  await run(v);
  check((await total1(v)) === expMed, "中央値の結果の画素数", await total1(v));
  await close(v);
  await activate(v, 0);

  // 4. 周囲の帯: 膨張 − 元
  await openMorph(v, 0);
  await run(v);
  const dil = await total1(v);
  await close(v);
  const before = await n();
  for (let j = 0; j < before; j++) await rows(v).nth(j).getByTestId("roi-row-select").setChecked(j === 0 || j === before - 1);
  await v.getByTestId("roi-mgr-subtract").click();
  await v.getByTestId("subtract-run").click();
  await v.waitForTimeout(3_000);
  check((await n()) === before + 1 && (await total1(v)) === dil - SOURCE, `帯 = 膨張 ${dil} − 元 ${SOURCE}`, await total1(v));
  await v.screenshot({ path: path.join(OUT, "03-ring.png") });

  // 5. 表示中の塗り全部: 重なりがあると断り、元と帯だけなら 2 件とも処理する
  const last = (await n()) - 1;
  await choose(v, 0, "smooth");
  await v.getByTestId("morph-smooth-all").check();
  await v.getByTestId("morph-filter-error").waitFor({ timeout: 60_000 });
  check(await v.getByTestId("morph-run").isDisabled(), "重なる塗りがあると、まとめて処理できない");
  await close(v);
  for (let j = 1; j < last; j++) await rows(v).nth(j).getByTestId("roi-row-visible").click();
  const count = await n();
  await choose(v, 0, "smooth");
  await v.getByTestId("morph-smooth-all").check();
  await v.getByTestId("morph-smooth-preview").waitFor({ timeout: 60_000 });
  check((await attr(v, "morph-smooth-preview", "data-before")) === dil, "対象は元と帯の 2 件", await attr(v, "morph-smooth-preview", "data-before"));
  await v.screenshot({ path: path.join(OUT, "04-all.png") });
  await run(v);
  check((await n()) === count + 2, "2 件とも新しい塗りになる", await n());
  await close(v);

} finally {
  const failed = summary();
  await driver.stop();
  process.exitCode = failed ? 1 : 0;
}
