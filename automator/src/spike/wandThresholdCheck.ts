/*
 * 3D Wand の絶対値しきい値（方式「以上」「以下」「範囲」）の実機検証スパイク（実アプリ・web モード）。
 *
 * 実行（専用ポート・前景）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18751 GRAPHY_AUTOMATOR_SCP_PORT=18752 GRAPHY_AUTOMATOR_VITE_PORT=18753 \
 *     timeout 600 npx tsx src/spike/wandThresholdCheck.ts
 *
 * データは `wandThresholdPhantom.py`（毎回 UID 新規）。保存値 = (HU+1024)/2（Slope 2・Intercept −1024）の 48x48x16。
 * 背景 0 HU、200 HU の直方体 A・橋・B（つながる）と C（離れる）。正解は生成時の数え上げ（manifest）で、ツールの計算は使わない。
 *   「以上 100 HU」でシード（画像の中心＝A の中）を押す → A＋橋＋B だけ（C は入らない）
 *   負例: 生値（保存値 512 以上）で判定する実装は背景も 100 以上と見て、全体を塗る
 *   境界: 「以上 200」（200 ちょうどを含む）は同じ領域／「以上 201」はシードが条件を満たさず何も塗らない
 * 数は、ダイアログの件数と、確定後のラベルマップ（debug API で数える）の両方で突き合わせる。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { WebDriver } from "../driver/webDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const { check, summary } = createChecker();
const OUT = path.join(AUTOMATOR_ROOT, ".results", "wand-threshold-check");
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const DATA = path.join(OUT, "data");
const MANIFEST = path.join(OUT, "manifest.json");
execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "wandThresholdPhantom.py"), DATA, MANIFEST], { stdio: "ignore" });
const M = JSON.parse(fs.readFileSync(MANIFEST, "utf8")) as { counts: Record<string, number>; connected: number; all: number };

const vis = (p: Page, id: string) => p.getByTestId(id).isVisible().catch(() => false);
type Counts = { total: Record<string, number> } | null;
const segTotal = async (p: Page): Promise<number> => {
  const c = (await p.evaluate(() => (window as any).__graphyDebug.getSegCounts())) as Counts;
  return Object.values(c?.total ?? {}).reduce((a, b) => a + b, 0);
};
async function menu(page: Page, item: RegExp): Promise<void> {
  await page.getByTestId("viewer2d-menu-roiTools").click();
  await page.getByRole("button", { name: item }).first().click();
  await page.waitForTimeout(600);
}
async function clickCenter(page: Page): Promise<void> {
  const cv = await page.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox();
  if (!cv) throw new Error("canvas がありません");
  await page.mouse.click(cv.x + cv.width / 2, cv.y + cv.height / 2);
}
async function setField(page: Page, id: string, v: string): Promise<void> {
  const f = page.getByTestId(id);
  await f.fill(v);
  await f.press("Enter");
  await page.waitForTimeout(1_500);
}
async function gotoSlice(page: Page, k: number): Promise<void> {
  await page.evaluate((v) => {
    const el = document.querySelector('input[type="range"]') as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(el, String(v));
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, k);
  await page.waitForTimeout(1_200);
}
const count = async (p: Page) => Number((await p.getByTestId("wand-count").innerText()).trim());

function portOf(k: string, d: number): number {
  const v = Number(process.env[`GRAPHY_AUTOMATOR_${k}_PORT`]);
  return Number.isInteger(v) && v > 0 ? v : d;
}
const driver = new WebDriver({ http: portOf("HTTP", 18751), scp: portOf("SCP", 18752), vite: portOf("VITE", 18753) }, { viewport: { width: 1600, height: 900 }, locale: "ja-JP" });
try {
  await driver.start();
  const main = driver.page;
  await waitForMainScreenReady(main, 60_000);
  await resetDb(driver.ports.http);
  const imp = await importPaths(driver.ports.http, [DATA]);
  check(imp.imported === 16 && imp.failed === 0, "合成 CT 16 枚を取り込めた", imp);
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
  await main.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });
  const v = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
  await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().waitFor({ timeout: 60_000 });
  await v.waitForTimeout(4_000);

  console.log(`\n正解（数え上げ）: A=${M.counts.A} 橋=${M.counts.bridge} B=${M.counts.B} C=${M.counts.C} / A+橋+B=${M.connected} / 全体=${M.all}`);

  // ───────── 以上 100 HU（シード = 画像の中心 = A の中） ─────────
  console.log("\n[1] 方式「以上」・100 HU");
  await gotoSlice(v, 7); // スライス k=7（A は 4..11）
  await menu(v, /^3D Wand/);
  await clickCenter(v);
  await v.getByTestId("wand-count").waitFor({ timeout: 60_000 });
  console.log(`    ${(await v.getByText(/^x\d+ y\d+ z\d+$/).first().innerText().catch(() => "(シード表示なし)"))}`);
  await v.getByTestId("wand-method-ge").click();
  await v.waitForTimeout(800);
  await setField(v, "wand-threshold", "100");
  const kind = await v.getByTestId("wand-value-kind").innerText();
  console.log(`    ${kind.trim()}`);
  const n1 = await count(v);
  check(n1 === M.connected, `ダイアログの件数 ${n1} = A+橋+B ${M.connected}（数え上げ）`);
  check(n1 !== M.all, `負例: 生値（保存値）で判定する実装なら全体 ${M.all} を塗る。今は全体ではない`);
  check(n1 !== M.connected + M.counts.C, "C（離れた直方体）は入らない");
  check(!(await vis(v, "wand-seed-rejected")) && !(await vis(v, "wand-truncated")), "「シードが条件を満たさない」「上限で打ち切り」は出ない");
  const seg1 = await segTotal(v);
  check(seg1 === M.connected, `ラベルマップのボクセル数 ${seg1} = ${M.connected}（画面外の別経路）`);
  await v.screenshot({ path: path.join(OUT, "1-ge100.png") });

  // ───────── 境界: 200 ちょうどを含む ─────────
  console.log("\n[2] 境界: 「以上 200」は 200 HU ちょうどを含む");
  await setField(v, "wand-threshold", "200");
  const n2 = await count(v);
  check(n2 === M.connected, `「以上 200」の件数 ${n2} = ${M.connected}（200 ちょうどを含む）`);
  check(!(await vis(v, "wand-seed-rejected")), "200 ちょうどでシードは受け入れられる");

  // ───────── 負例: シードが条件を満たさない ─────────
  console.log("\n[3] 負例: 「以上 201」はシード（200 HU）が条件を満たさず、何も塗らない");
  await setField(v, "wand-threshold", "201");
  const n3 = await count(v);
  check(n3 === 0, `件数 ${n3} = 0`);
  check(await vis(v, "wand-seed-rejected"), "理由「シードの値が条件を満たさないため、何も塗っていません」が出る");
  check((await segTotal(v)) === 0, "ラベルマップにも何も塗られていない");
  await v.screenshot({ path: path.join(OUT, "2-ge201-rejected.png") });

  // ───────── 以下 / 範囲 ─────────
  console.log("\n[4] 方式「範囲」100〜300 HU / 「以下」");
  await v.getByTestId("wand-method-range").click();
  await v.waitForTimeout(800);
  await setField(v, "wand-threshold-lower", "100");
  await setField(v, "wand-threshold-upper", "300");
  const n4 = await count(v);
  check(n4 === M.connected, `範囲 100〜300 の件数 ${n4} = ${M.connected}`);
  await setField(v, "wand-threshold-upper", "199");
  const n4b = await count(v);
  check(n4b === 0 && (await vis(v, "wand-seed-rejected")), "負例: 範囲 100〜199（シード 200 が外れる）は何も塗らない");
  await v.getByTestId("wand-cancel").click();
  await v.waitForTimeout(800);
  check((await segTotal(v)) === 0, "取り消しでラベルマップが元に戻る（0）");

  // 「以下 50」: 背景（0 HU）のシードで背景だけ（A・橋・B・C 以外）
  console.log("\n[5] 方式「以下」・50 HU: 背景を押すと背景だけ（直方体は入らない）");
  // 3D Wand は選択済み（メニューの項目は「✓ 3D Wand」になるので、メニューは開かずそのまま押す）
  const cv = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
  await v.mouse.click(cv.x + cv.width * 0.5, cv.y + cv.height * 0.08);
  await v.getByTestId("wand-count").waitFor({ timeout: 60_000 });
  await v.getByTestId("wand-method-le").click();
  await v.waitForTimeout(800);
  await setField(v, "wand-threshold", "50");
  const boxes = M.counts.A + M.counts.bridge + M.counts.B + M.counts.C;
  const n5 = await count(v);
  check(n5 === M.all - boxes, `背景の件数 ${n5} = 全体 ${M.all} − 直方体 ${boxes}`);
  await v.screenshot({ path: path.join(OUT, "3-le50.png") });
  await v.getByTestId("wand-cancel").click();
} finally {
  await driver.stop().catch(() => undefined);
}
if (summary() > 0) process.exitCode = 1;
