/*
 * v0.8.1 操作ガイド: SUV の修正を合成 PET で見せる（患者情報なし）。
 * 準備: python3 -I automator/src/guide/v0.8.1-data.py <dir>（Units が CNTS・GML の合成 PET を作る）
 * 実行: GRAPHY_GUIDE_DATA=<dir> npm run guide -- v0.8.1
 */
import path from "node:path";

import { dismissStartupDialogs } from "../../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../../fixtures/manifest.js";
import type { Scenario } from "../run.js";

const SHOTS = path.join(AUTOMATOR_ROOT, "..", "docs", "release-guides", "v0.8.1", "shots");

const scenario: Scenario = async ({ main, openViewer }) => {
  for (const units of ["CNTS", "GML"]) {
    // 「全期間」の即時の検索と、条件の変化を追う自動検索が済んでから行を押す
    await dismissStartupDialogs(main);
    await main.getByTestId("search-patientid-input").fill(`PET-${units}`);
    await main.getByTestId("search-allperiod-chip").click();
    await main.waitForTimeout(3_000);
    await main.locator('[data-testid^="study-row-"]').first().click();
    await main.locator('[data-testid^="series-row-"]').first().click();
    const v = await openViewer("2D Viewer", "2dviewer");
    await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().waitFor({ timeout: 60_000 });
    await v.locator('input[type="range"][max="20"]').fill("10");
    await v.waitForTimeout(2_000);
    await v.getByTestId("viewer2d-menu-image").click();
    await v.getByTestId("menu-suv").click();
    await v.getByTestId("suv-dialog").waitFor();
    await v.waitForTimeout(800);
    // 文字が読めるよう、ダイアログだけを撮る
    await v.getByTestId("suv-dialog").screenshot({ path: path.join(SHOTS, `suv-${units.toLowerCase()}.png`) });
    await v.close();
  }
};

export default scenario;
