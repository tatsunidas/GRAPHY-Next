/*
 * 傾いた撮像の PET（CT 以外）で、MPR の読み出しの値が患者座標の真値と合うことを実アプリで確かめる。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/tiltMprValueCheck.ts
 *   合成データ（scripts/make-linear-field-pet.py）の値は 2500 + 20x − 30y + 5z。3 面の上でマウスを動かし、
 *   読み出しの X/Y/Z から計算した値と、読み出しの値を比べる。傾きの補正が無いと最大で数百ずれる。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer, waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "tilt-mpr-value-check");
const PY = process.env.GRAPHY_TEST_PYTHON ?? "python3";

let passed = 0;
let failed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failed++;
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  const dir = path.join(OUT, "data");
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync(PY, ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-linear-field-pet.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`python が失敗: ${r.stderr}`);

  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "userdata")}`] });
  await driver.start();
  try {
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, fs.readdirSync(dir).map((f) => path.join(dir, f)));
    const page = driver.page;
    await page.reload();
    await waitForMainScreenReady(page, 60_000);
    await dismissStartupDialogs(page);
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();
    await openFirstSeriesInViewer(page, createStepRecorder());
    const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u: string) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(3_000);
    await v.getByTestId("viewer2d-menu-view").click();
    const m = await driver.waitForNewPage(() => v.getByRole("button", { name: /MPR Viewer/ }).click(), (u: string) => u.includes("mpr"));
    await m.getByTestId("mpr-viewport").first().waitFor({ timeout: 60_000 });
    await m.waitForTimeout(8_000);

    const cells = m.getByTestId("mpr-viewport");
    for (let c = 0; c < (await cells.count()); c++) {
      const box = (await cells.nth(c).boundingBox())!;
      let n = 0;
      let worst = 0;
      let example: unknown = null;
      for (const fx of [0.4, 0.45, 0.5, 0.55, 0.6]) {
        for (const fy of [0.4, 0.45, 0.5, 0.55, 0.6]) {
          await m.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
          await m.waitForTimeout(120);
          const text = await m.locator("body").innerText();
          const found = /X\s*(-?[\d.]+)\s*Y\s*(-?[\d.]+)\s*Z\s*(-?[\d.]+)\s*mm[\s\S]{0,120}?(?:値|Value)\s*(-?[\d,.]+)/.exec(text);
          if (!found) continue;
          const [x, y, z, value] = found.slice(1).map((s) => Number(s.replace(/,/g, "")));
          // 体積の内側（端の補間を避けて 2 mm 内側）だけを比べる
          const slicesAt = z / 3;
          if (x < 2 || x > 61 || z < 3 || z > 54 || y < 0.75 * slicesAt + 2 || y > 0.75 * slicesAt + 61) continue;
          const truth = 2500 + 20 * x - 30 * y + 5 * z;
          n++;
          if (Math.abs(value - truth) > worst) {
            worst = Math.abs(value - truth);
            example = { x, y, z, value, truth };
          }
        }
      }
      // 最近傍の読み出しなので、半画素ぶん（x 10・y 15・z 7.5）と座標の丸めまでを許す
      check(n >= 10 && worst <= 40, `面 ${c + 1}: 読み出しの値が患者座標の真値と合う`, { points: n, worst, example });
    }
    await m.screenshot({ path: path.join(OUT, "mpr.png") });
  } finally {
    await driver.stop().catch(() => undefined);
  }
  console.log(`\n合格 ${passed} / 失敗 ${failed}`);
  process.exit(failed || !passed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
