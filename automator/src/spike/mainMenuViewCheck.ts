/*
 * メインウィンドウのメニュー名（「Image」→「View」・ja「表示」）を実アプリで確かめるスパイク。
 *
 * 実行（専用ポート。表示の無い環境では xvfb-run を付ける）:
 *   cd automator
 *   GRAPHY_AUTOMATOR_HTTP_PORT=18390 GRAPHY_AUTOMATOR_SCP_PORT=18391 GRAPHY_AUTOMATOR_VITE_PORT=18393 \
 *     xvfb-run -a -s "-screen 0 1920x1200x24" timeout 300 npx tsx src/spike/mainMenuViewCheck.ts
 *
 * 見ること: メインのメニューバーに「View」（ja なら「表示」）が出て、押すと 2D/3D/MPR/Slicer の 4 項目が出る。
 * 「Image」の文字がメインのメニューバーに残っていない。2D ビューアのメニューは「Image」（ja「画像」）のまま（負例）。
 * 画面を撮影して、画像の大きさも確かめる。
 */
import path from "node:path";
import fs from "node:fs";
import { spawnSync } from "node:child_process";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "main-menu-view");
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

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "tileSoloSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  const driver = new DesktopDriver();
  const recorder = createStepRecorder();
  await driver.start();
  try {
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, [dir]);
    const main = driver.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
    await selectFirstStudy(main, recorder);
    const btn = main.getByTestId("mainscreen-menu-image");
    const label = ((await btn.textContent()) ?? "").trim();
    check(label === "View" || label === "表示", `メインのメニューの名前は「View」（ja「表示」）（実際: ${label}）`);
    const barText = (await main.getByTestId("mainscreen-menu-image").locator("xpath=ancestor::div[1]/..").innerText()).replace(/\s+/g, " ");
    check(!/\bImage\b/.test(barText) && !barText.includes("画像"), "メインのメニューバーに「Image」「画像」が残っていない", barText);
    await btn.click();
    for (const name of ["2D Viewer", "3D Viewer", "MPR Viewer", "Slicer"]) {
      check((await main.getByText(name, { exact: false }).count()) > 0, `開いたメニューに「${name}」がある`);
    }
    const shot = path.join(OUT_DIR, "main-menu-view.png");
    await main.screenshot({ path: shot });
    const size = await main.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio }));
    console.log(`  撮影: ${shot} / 窓 ${size.w}×${size.h} dpr ${size.dpr}`);
    check(size.dpr === 1, "拡大率 1（撮影の大きさが想定どおり）", size);
    await main.keyboard.press("Escape");

    // 2D ビューアのメニューは「Image」（ja「画像」）のまま
    const row = main.locator('[data-testid^="series-row-"]').first();
    await row.waitFor({ state: "visible", timeout: 15_000 });
    await row.click();
    await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    const v2d = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
    await v2d.waitForTimeout(4000);
    const l2 = ((await v2d.getByTestId("viewer2d-menu-image").textContent()) ?? "").trim();
    check(l2 === "Image" || l2 === "画像", `2D ビューアのメニューは「Image」（ja「画像」）のまま（実際: ${l2}）`);
    await v2d.screenshot({ path: path.join(OUT_DIR, "viewer2d-menu.png") });
    await v2d.evaluate(() => window.close());
  } finally {
    await driver.stop();
  }
}

main()
  .catch((e) => {
    console.log(`  [FAIL] 例外: ${String(e?.stack ?? e).slice(0, 600)}`);
    failures.push("例外");
  })
  .finally(() => {
    console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
    process.exit(failures.length ? 1 : 0);
  });
