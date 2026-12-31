/*
 * ROI マネージャの「値で絞る…」の実機検証スパイク。
 *
 * 実行:  cd automator && npx tsx src/spike/maskValueRangeCheck.ts
 *
 * 確かめること（CT の値は整数なので、下限 100 と上限 99 は塗りを漏れなく二分する）:
 *   しきい値で作った塗りを下限 100 で絞ると、新しい塗りができる／その画素数は実行前の表示と同じ／
 *   「100 以上」と「99 以下」の画素数の和が元の塗りと同じ／新しい塗りには 99 以下の画素が無い／元の塗りは変わらない／
 *   下限 > 上限と数でない入力では実行できない。
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mask-value-range");
let passed = 0;
const failures: string[] = [];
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
  const driver = new DesktopDriver();
  await driver.start();
  try {
    await resetDb(driver.ports.http);
    await importFixtureCategory(driver.ports.http, "ct-basic");
    const home = driver.page;
    await openFirstSeriesInViewer(home, createStepRecorder());
    const v: Page = await driver.waitForNewPage(() => home.getByTestId("viewer2d-toolbar-button").click(), (u: string) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
    await v.waitForTimeout(3000);

    // 画像を一度押して、操作の対象にする。
    const canvas = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
    await v.mouse.click(canvas.x + 5, canvas.y + 5);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /^しきい値|^Threshold/ }).first().click();
    await v.waitForTimeout(1500);
    for (const [id, val] of [["threshold-lower", "-100"], ["threshold-upper", "3000"]]) {
      await v.getByTestId(id).fill(val);
      await v.getByTestId(id).press("Enter");
    }
    await v.waitForTimeout(3000);
    await v.getByTestId("threshold-commit").click();
    await v.waitForTimeout(2500);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.getByTestId("mask-range-open").first().waitFor({ timeout: 15_000 });
    const rows = () => v.getByTestId("mask-range-open").count();
    check((await rows()) === 1, "しきい値で作った塗りが 1 件", await rows());

    const open = async (i: number) => {
      await v.getByTestId("mask-range-open").nth(i).click();
      await v.getByTestId("mask-range-histogram").waitFor({ timeout: 60_000 });
    };
    /** 下限・上限を入れて、範囲内の画素数を画面の文から読む。 */
    const count = async (lo: string, hi: string): Promise<number> => {
      await v.getByTestId("mask-range-lo").fill(lo);
      await v.getByTestId("mask-range-hi").fill(hi);
      const text = await v.getByTestId("mask-range-preview").innerText();
      return Number(/(\d+) (?:ボクセル|voxels)/.exec(text)?.[1] ?? NaN);
    };

    await open(0);
    check(await v.getByTestId("mask-range-run").isDisabled(), "下限も上限も空欄では実行できない");
    await v.getByTestId("mask-range-lo").fill("abc");
    check(await v.getByTestId("mask-range-run").isDisabled() && (await v.getByTestId("mask-range-invalid").count()) === 1, "数でない入力は理由を出して実行できない");
    await v.getByTestId("mask-range-lo").fill("200");
    await v.getByTestId("mask-range-hi").fill("100");
    check(await v.getByTestId("mask-range-run").isDisabled() && (await v.getByTestId("mask-range-invalid").count()) === 1, "下限 > 上限は実行できない");
    const all = await count("-5000", "");
    const upper = await count("100", "");
    const lower = await count("", "99");
    check(all > 0 && upper > 0 && lower > 0 && upper + lower === all, "★ 100 以上と 99 以下の和が、元の塗りの画素数と同じ", { all, upper, lower });
    await count("100", "");
    await v.screenshot({ path: path.join(OUT_DIR, "1-dialog.png") });
    await v.getByTestId("mask-range-run").click();
    await v.getByTestId("mask-range-dialog").waitFor({ state: "detached", timeout: 60_000 });
    await v.waitForTimeout(2500);
    check((await rows()) === 2, "★ 新しい塗りが 1 件増える", await rows());
    await v.screenshot({ path: path.join(OUT_DIR, "2-result.png") });
    await v.getByTestId("mask-range-open").nth(1).click();
    const title = await v.getByTestId("mask-range-dialog").innerText();
    check(title.includes("[100, ] HU"), "★ 名前に範囲と単位が入る", title.split("\n")[0]);
    await v.getByTestId("mask-range-cancel").click();
    const sizes: number[][] = [];
    for (let i = 0; i < 2; i++) {
      await open(i);
      sizes.push([await count("-5000", ""), await count("", "99")]);
      await v.getByTestId("mask-range-cancel").click();
    }
    sizes.sort((a, b) => b[0] - a[0]);
    check(sizes[0][0] === all && sizes[0][1] === lower, "★ 元の塗りは変わらない", { sizes, all, lower });
    check(sizes[1][0] === upper && sizes[1][1] === 0, "★ 新しい塗りは実行前の表示と同じ画素数で、99 以下を含まない", { sizes, upper });
  } finally {
    await driver.stop().catch(() => undefined);
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  for (const f of failures) console.log(` - ${f}`);
  console.log(`出力: ${OUT_DIR}`);
  if (failures.length > 0) process.exit(1);
}

await main();
