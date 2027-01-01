/*
 * 時相のあるシリーズの塗り ROI が、塗った時相にだけ戻ることを実アプリで確かめる（塗る→保存→開き直し）。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/maskPhaseRestoreCheck.ts
 *   出力  automator/.results/mask-phase-restore-check/（撮影画像）
 *
 * 前提: backend jar・python（numpy・pydicom）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer, waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mask-phase-restore-check");
const PY = process.env.GRAPHY_TEST_PYTHON ?? "python3";
const SYNTH = path.join(AUTOMATOR_ROOT, "src", "spike", "segPhaseSynth.py");

let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

const files = (dir: string) => fs.readdirSync(dir).map((f) => path.join(dir, f));

/** 並びの番号 → 画素数。 */
async function sliceCounts(v: Page): Promise<Record<number, number>> {
  const c = (await v.evaluate("window.__graphyDebug.getSegCounts()")) as { slices: { index: number; counts: Record<string, number> }[] } | null;
  return Object.fromEntries((c?.slices ?? []).map((s) => [s.index, Object.values(s.counts).reduce((a, b) => a + b, 0)]));
}

async function waitCounts(v: Page, want: Record<number, number>): Promise<Record<number, number>> {
  let got: Record<number, number> = {};
  for (let i = 0; i < 40; i++) {
    got = await sliceCounts(v);
    if (JSON.stringify(got) === JSON.stringify(want)) break;
    await v.waitForTimeout(500);
  }
  return got;
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, "data"), { recursive: true });
  const r = spawnSync(PY, ["-I", SYNTH, path.join(OUT, "data")], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`python が失敗: ${r.stderr}`);
  const dir = (JSON.parse(r.stdout) as { d4: { dir: string } }).d4.dir;

  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "userdata")}`] });
  await driver.start();
  const total = (c: Record<number, number>) => Object.values(c).reduce((a, b) => a + b, 0);
  let noticed = false;
  async function openViewer(expectNotice = false): Promise<Page> {
    const main = driver.page;
    const v = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u: string) => u.includes("2dviewer"));
    v.on("dialog", (d) => void d.accept());
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    if (expectNotice) {
      // 知らせは数秒で消えるので、出た時点で確かめる
      noticed = await v.getByText(/別の時相|another phase/).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
      await v.screenshot({ path: path.join(OUT, "0-notice.png") });
    }
    await v.waitForTimeout(4_000);
    return v;
  }
  /** 時相 t（0 始まり）・スライス z を表示して、その並びの塗りの画素数を読む。 */
  async function countsAt(v: Page, t: number): Promise<number> {
    await v.getByTestId("dim-slider-other").fill(String(t));
    await v.waitForTimeout(3_000);
    return total(await sliceCounts(v));
  }
  try {
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, fs.readdirSync(dir).map((f) => path.join(dir, f)));
    const main = driver.page;
    await main.reload();
    await waitForMainScreenReady(main, 60_000);
    await dismissStartupDialogs(main);
    await main.getByTestId("search-allperiod-chip").click();
    await main.getByTestId("search-submit-button").click();
    await openFirstSeriesInViewer(main, createStepRecorder());

    let v = await openViewer();
    const canvas = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
    await v.mouse.click(canvas.x + 5, canvas.y + 5);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI ブラシ|ROI Brush/ }).first().click();
    await v.waitForTimeout(1_500);
    await v.getByTestId("dim-slider-other").fill("1");
    await v.waitForTimeout(2_000);
    const box = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
    await v.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.5);
    await v.mouse.down();
    await v.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.5, { steps: 8 });
    await v.mouse.up();
    await v.waitForTimeout(1_000);
    const painted = total(await sliceCounts(v));
    check(painted > 0, "時相 2 に塗れる", painted);
    await v.waitForTimeout(3_000);
    await v.close();

    v = await openViewer(true);
    const first = total(await sliceCounts(v));
    check(first === 0, "★ 開き直した時相 1 には載らない", first);
    check(noticed, "別の時相にある旨を知らせる");
    await v.screenshot({ path: path.join(OUT, "1-phase1.png") });
    const two = await countsAt(v, 1);
    check(two === painted, "★ 時相 2 を表示すると、同じ画素数で戻る", { got: two, want: painted });
    await v.screenshot({ path: path.join(OUT, "2-phase2.png") });
    const three = await countsAt(v, 2);
    check(three === 0, "★ 時相 3 には載らない", three);
    const back = await countsAt(v, 1);
    check(back === painted, "時相 2 に戻っても、そのまま（増えない）", back);
    await v.close();
  } finally {
    await driver.stop().catch(() => undefined);
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  for (const f of failures) console.log(` - ${f}`);
  console.log(`出力: ${OUT}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
