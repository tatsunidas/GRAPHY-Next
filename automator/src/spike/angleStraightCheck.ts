/*
 * 実機検証: 角度ツール・Cobb 角ツールが、一直線・平行のときも値を出す。
 * 合成データ（`scripts/make-linear-field-pet.py`）の上に、傾きを変えて一直線の 3 点と平行な 2 本を実マウスで描き、
 * 画面の値の文字を読む。
 *
 * 実行: cd automator && GRAPHY_TEST_PYTHON=<pydicom と numpy のある python> npx tsx src/spike/angleStraightCheck.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "angle-straight-check");
const { check, summary } = createChecker();
/** 1 区間の向き（画面の画素。整数比なので 3 点は画面上で正確に一直線）。 */
const DIRS: ReadonlyArray<readonly [number, number]> = [[21, 7], [17, 13], [23, 3], [9, 19], [19, 11], [13, 23]];

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  const data = path.join(OUT_DIR, "dicom");
  execFileSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", [path.join(AUTOMATOR_ROOT, "scripts", "make-linear-field-pet.py"), data]);
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    check((await importPaths(driver.ports.http, [data])).imported === 20, "合成データを取り込めた");
    const main = driver.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.waitForTimeout(2000);
    const later = main.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await openFirstSeriesInViewer(main, createStepRecorder());
    const v: Page = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(3000);
    const box = (await v.getByTestId("viewer2d-canvas-host").first().boundingBox())!;
    const at = (i: number) => [Math.round(box.x + box.width * (0.08 + 0.3 * (i % 3))), Math.round(box.y + box.height * (0.12 + 0.45 * Math.floor(i / 3)))] as const;
    const pick = async (label: RegExp) => {
      await v.getByTestId("viewer2d-menu-measure").click();
      await v.getByRole("button", { name: label }).first().click();
    };
    const drag = async (a: readonly number[], b: readonly number[]) => {
      await v.mouse.move(a[0], a[1]);
      await v.mouse.down();
      await v.mouse.move(b[0], b[1], { steps: 4 });
      await v.mouse.up();
      await v.waitForTimeout(250);
    };
    const labels = async () => (await v.getByTestId("viewer2d-canvas-host").first().locator("svg text").allTextContents()).map((s) => s.trim());
    const clear = async () => {
      v.once("dialog", (d) => void d.accept());
      await pick(/^(計測を全消去|Clear measurements)$/);
      await v.waitForTimeout(800);
    };

    console.log("\n[1] 角度: 一直線の 3 点");
    await pick(/^(角度|Angle)$/);
    for (const [i, [dx, dy]] of DIRS.entries()) {
      const [x, y] = at(i);
      await drag([x, y], [x + dx * 3, y + dy * 3]);
      await v.mouse.move(x + dx * 6, y + dy * 6, { steps: 4 });
      await v.mouse.down();
      await v.mouse.up();
      await v.waitForTimeout(400);
    }
    const angles = (await labels()).filter((s) => /°|Incomplete|NaN/.test(s));
    await v.screenshot({ path: path.join(OUT_DIR, "angle.png") });
    check(angles.length === DIRS.length, "角度のラベルが 6 個ある", angles);
    check(angles.every((s) => /^180(\.0+)?\s*°/.test(s)), "すべて 180°", angles);

    console.log("\n[1b] 角度: 折り返した 3 点（ちょうど 0°）");
    await clear(); // 道具は角度のまま
    for (const [i, [dx, dy]] of DIRS.entries()) {
      const [x, y] = at(i);
      await drag([x, y], [x + dx * 6, y + dy * 6]);
      await v.mouse.move(x + dx * 3, y + dy * 3, { steps: 4 });
      await v.mouse.down();
      await v.mouse.up();
      await v.waitForTimeout(400);
    }
    const folded = (await labels()).filter((s) => /°|Incomplete|NaN/.test(s));
    check(folded.length === DIRS.length && folded.every((s) => /^0(\.0+)?\s*°/.test(s)), "6 個とも 0°", folded);

    console.log("\n[2] Cobb 角: 平行な 2 本");
    await clear();
    check((await labels()).filter((s) => /°|Incomplete|NaN/.test(s)).length === 0, "消去できた");
    await pick(/^Cobb/);
    for (const [i, [dx, dy]] of DIRS.entries()) {
      const [x, y] = at(i);
      await drag([x, y], [x + dx * 4, y + dy * 4]);
      await drag([x - 10, y + 45], [x - 10 + dx * 4, y + 45 + dy * 4]);
    }
    const cobbs = (await labels()).filter((s) => /°|Incomplete|NaN/.test(s));
    await v.screenshot({ path: path.join(OUT_DIR, "cobb.png") });
    check(cobbs.length >= DIRS.length && cobbs.every((s) => /^0(\.0+)?\s*°/.test(s)), "Cobb 角のラベルが 6 個とも 0°", cobbs);
    check(cobbs.every((s) => !/Incomplete|NaN/.test(s)), "値の無いラベルが無い", cobbs);
  } finally {
    await driver.stop();
  }
  if (summary()) process.exitCode = 1;
}

void main();
