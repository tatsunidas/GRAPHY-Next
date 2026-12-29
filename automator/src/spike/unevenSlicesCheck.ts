/*
 * スライス間隔が不均等なシリーズで、塗り ROI が 3D 画面の実際の位置に出るかを確かめるスパイク。
 *
 * 実行:  cd automator && npx tsx src/spike/unevenSlicesCheck.ts
 *
 * 合成 CT（`scripts/make-uneven-slices-phantom.py`。間隔 2.5 と 10 mm）の直方体を塗り、3D に取り込む。
 * 期待値は位置と幅の定義から手計算する: z = 17.5・27.5・30 mm の幅は 10・6.25・2.5 mm、面積 400 mm²。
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

const OUT = process.env.UNEVEN_OUT ?? path.join(AUTOMATOR_ROOT, ".results", "uneven-slices-check");
fs.mkdirSync(OUT, { recursive: true });
const CASE = path.join(OUT, "phantom");
fs.rmSync(CASE, { recursive: true, force: true });
execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "make-uneven-slices-phantom.py"), CASE], { stdio: "ignore" });
const { check, summary } = createChecker();

async function openRoiManager(p: Page): Promise<void> {
  await p.getByTestId("viewer2d-menu-roiTools").click();
  await p.getByRole("button", { name: /ROI マネージャ/ }).first().click();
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
  check((await importPaths(driver.ports.http, [CASE])).imported === 8, "不均等間隔の合成 CT を取り込めた");
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  const v = await openViewer(driver, main);

  const cv = await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox();
  await v.mouse.click(cv!.x + 5, cv!.y + 5);
  await v.getByTestId("viewer2d-menu-roiTools").click();
  await v.getByRole("button", { name: /^しきい値/ }).first().click();
  await v.waitForTimeout(1_500);
  for (const [id, val] of [["threshold-lower", "100"], ["threshold-upper", "300"]]) {
    await v.getByTestId(id).fill(val);
    await v.getByTestId(id).press("Enter");
  }
  await v.getByTestId("threshold-scope-all").click();
  await v.waitForTimeout(3_000);
  await v.getByTestId("threshold-commit").click();
  await v.waitForTimeout(2_000);
  await openRoiManager(v);
  await v.waitForTimeout(1_500);
  const painted = await v.evaluate(() => (window as any).__graphyDebug.getSegCounts()?.total["1"] ?? 0);
  check(painted === 1200, "塗り = 20×20 画素 × 3 枚", painted);

  const w = await driver.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
  await w.waitForTimeout(8_000);
  await w.screenshot({ path: path.join(OUT, "01-3d.png") });
  await w.getByRole("button", { name: /^2D ビューアの ROI から 3D ROI を追加…/ }).click();
  await w.waitForTimeout(2_000);
  await w.getByRole("button", { name: "すべて追加" }).click();
  await w.waitForTimeout(5_000);
  const rois = (await w.evaluate("window.__graphyDebug.getSceneMeshStats()")) as Array<{ volumeMm3: number | null; centroid: number[] | null }>;
  console.log(JSON.stringify(rois));
  check(rois.length === 1, "3D に ROI が 1 件");
  const vol = rois[0]?.volumeMm3 ?? 0;
  check(Math.abs(vol - 7500) < 1, "3D の体積 = 400 mm² × (10 + 6.25 + 2.5) mm = 7500 mm³", vol);
  const geo = (await w.evaluate("(() => { const d = window.__graphyDebug; const r = d.listRoisForTest3d()[0]; const m = d.roiMaskForTest3d(r.id); const n = r.geom.dims[0] * r.geom.dims[1]; const ks = [...new Set(m.map((i) => Math.floor(i / n)))]; return { z: ks.map((k) => r.geom.origin[2] + k * r.geom.spacing[2]), spacing: r.geom.spacing[2], dims: r.geom.dims }; })()")) as { z: number[]; spacing: number; dims: number[] };
  console.log(JSON.stringify(geo));
  check(geo.z.length === 3 && [17.5, 27.5, 30].every((z, i) => Math.abs(geo.z[i] - z) < 0.01), "塗りの層は z = 17.5・27.5・30 mm", geo.z);
  await w.screenshot({ path: path.join(OUT, "02-roi.png") });
} finally {
  const failed = summary();
  await driver.stop();
  process.exitCode = failed ? 1 : 0;
}
