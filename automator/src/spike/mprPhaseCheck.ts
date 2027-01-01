/*
 * 実機検証: MPR の時相の帯。時相と断面ごとに一様な値（1000*(t+1)+z）を持つ合成 4D で、
 * 切替で値が時相どおりに変わり、断面の位置・拡大率・窓が変わらないことを確かめる。1 時相のシリーズには帯が出ない。
 *
 * 実行: cd automator && npx tsx src/spike/mprPhaseCheck.ts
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

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mpr-phase-check");
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const value = (mpr: Page) =>
  mpr.evaluate(`(() => { const k = [...document.querySelectorAll("b")].find((b) => b.textContent === "値"); return k ? k.parentElement.textContent.replace(/^値\\s*/, "").replace(/,/g, "") : ""; })()`) as Promise<string>;
async function centerValue(mpr: Page, nth: number): Promise<number> {
  const b = (await mpr.getByTestId("mpr-viewport").nth(nth).boundingBox())!;
  await mpr.mouse.move(b.x + b.width / 2 + 7, b.y + b.height / 2 + 7);
  await mpr.mouse.move(b.x + b.width / 2 + 6, b.y + b.height / 2 + 6);
  await sleep(500);
  return parseFloat(await value(mpr));
}
const cameras = (mpr: Page) => mpr.evaluate("window.__graphyDebug.getMprCamerasForTest()") as Promise<{ id: string; focalPoint: number[]; parallelScale?: number }[]>;
const camKey = (c: Awaited<ReturnType<typeof cameras>>) => JSON.stringify(c.map((x) => [x.id, x.focalPoint.map((v) => v.toFixed(2)), x.parallelScale?.toFixed(3)]));
const index = (mpr: Page) => mpr.getByTestId("mpr-phase-pos").getAttribute("data-index");

async function openMpr(driver: DesktopDriver, main: Page): Promise<Page> {
  await openFirstSeriesInViewer(main, createStepRecorder());
  const mpr = await driver.waitForNewPage(() => main.locator('button[title="MPR Viewer"]').click(), (u) => u.includes("mpr"));
  await mpr.getByTestId("mpr-3d-toggle").waitFor({ state: "visible", timeout: 120_000 });
  await mpr.evaluate("window.__name = (f) => f");
  await sleep(4000);
  return mpr;
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  const data = path.join(OUT, "dicom");
  const python = process.env.GRAPHY_TEST_PYTHON ?? "python3";
  execFileSync(python, [path.join(AUTOMATOR_ROOT, "scripts", "make-4d-nav-phantom.py"), data, "--nt", "3", "--nz", "16"]);

  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "userdata")}`, "--force-device-scale-factor=1"] });
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    check((await importPaths(driver.ports.http, [path.join(data, "full")])).imported === 48, "合成 4D（3 時相 × 16 枚）を取り込めた");
    const main = driver.page;
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    const mpr = await openMpr(driver, main);
    await mpr.getByTestId("mpr-phase-bar").waitFor({ state: "visible", timeout: 30_000 }).catch(() => undefined);
    check(await mpr.getByTestId("mpr-phase-bar").isVisible(), "時相の帯が出る");

    const first = await centerValue(mpr, 0);
    check(first >= 1000 && first < 1016, "時相 1 の値", first);
    const z = first - 1000;
    await mpr.screenshot({ path: path.join(OUT, "t1.png") });
    const barBox = (await mpr.getByTestId("mpr-phase-bar").boundingBox())!;
    const last = (await mpr.getByTestId("mpr-viewport").nth(2).boundingBox())!;
    check(barBox.y >= last.y + last.height - 1 && last.x + last.width > barBox.width - 20, "帯は 3 面の下に出て、3 面は画面の幅を使う", [barBox, last]);
    const before = camKey(await cameras(mpr));
    await mpr.getByTestId("mpr-phase-next").click();
    await mpr.waitForFunction(`document.querySelector('[data-testid="mpr-phase-pos"]').dataset.index === "1"`, undefined, { timeout: 30_000 }).catch(() => undefined);
    await sleep(1500);
    check((await index(mpr)) === "1", "次の時相へ");
    check(camKey(await cameras(mpr)) === before, "断面の位置と拡大率が変わらない", [before, camKey(await cameras(mpr))]);
    for (const nth of [0, 1, 2]) {
      const v = await centerValue(mpr, nth);
      check(Math.abs(v - (2000 + z)) <= 1, `時相 2 の値（面 ${nth}）`, [v, 2000 + z]);
    }
    await mpr.screenshot({ path: path.join(OUT, "t2.png") });

    // 断面を 1 つ送り、スラブを掛けてから切り替えても、そのまま
    const box = (await mpr.getByTestId("mpr-viewport").nth(0).boundingBox())!;
    await mpr.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await mpr.mouse.wheel(0, 120);
    await sleep(800);
    const moved = camKey(await cameras(mpr));
    check(moved !== before, "ホイールで断面が動いた（対照）");
    const movedValue = await centerValue(mpr, 0);
    await mpr.getByTestId("mpr-phase-slider").fill("2");
    await sleep(2500);
    check((await index(mpr)) === "2", "帯で 3 番目へ");
    check(camKey(await cameras(mpr)) === moved, "送った断面の位置も保つ", [moved, camKey(await cameras(mpr))]);
    const third = await centerValue(mpr, 0);
    check(Math.abs(third - (movedValue + 1000)) <= 1, "時相 3 の値は同じ断面の時相 2 より 1000 大きい", [third, movedValue]);

    // 窓とスラブは切替で変わらない
    const look = () => mpr.evaluate(`JSON.stringify(window.__graphyDebug.getMprLookForTest())`) as Promise<string>;
    await mpr.getByTestId("mpr-slab-projection").selectOption("MIP");
    const b0 = (await mpr.getByTestId("mpr-viewport").nth(0).boundingBox())!;
    await mpr.mouse.move(b0.x + 40, b0.y + 120);
    await mpr.mouse.down({ button: "right" });
    await mpr.mouse.move(b0.x + 100, b0.y + 200, { steps: 8 });
    await mpr.mouse.up({ button: "right" });
    await sleep(1000);
    const lookBefore = await look();
    await mpr.getByTestId("mpr-phase-prev").click();
    await sleep(2500);
    check((await index(mpr)) === "1", "前の時相へ");
    const lookAfter = await look();
    check(lookAfter === lookBefore && lookBefore.includes("\"blend\":1"), "窓・スラブ（MIP）を保つ", [lookBefore, lookAfter]);
    await mpr.screenshot({ path: path.join(OUT, "slab.png") });

    // 再生
    await mpr.getByTestId("mpr-phase-fps").fill("3");
    await mpr.getByTestId("mpr-phase-play").click();
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) { seen.add((await index(mpr)) ?? ""); await sleep(170); }
    await mpr.screenshot({ path: path.join(OUT, "play.png") });
    await mpr.getByTestId("mpr-phase-play").click();
    check(seen.size === 3, "再生で 3 時相を巡る", [...seen]);
    await sleep(1000);
    const stopped = await index(mpr);
    await sleep(1000);
    check((await index(mpr)) === stopped, "停止で止まる", stopped);
    const t = Number(stopped);
    const v = await centerValue(mpr, 0);
    check(Math.abs((v % 1000) - (movedValue % 1000)) <= 1 && Math.floor(v / 1000) === t + 1, "止まった時相の値と表示が一致", [v, t]);
    check(camKey(await cameras(mpr)) === moved, "再生の後も断面の位置を保つ", [moved, camKey(await cameras(mpr))]);
    await mpr.close();

    // 時間連結（3 シリーズを時間でつないだタイル）から開く
    console.log("\n[時間連結]");
    const joined = path.join(OUT, "concat");
    execFileSync(python, ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-time-concat-phantom.py"), joined]);
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, [path.join(joined, "noc")]);
    await main.reload();
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await sleep(2000);
    const later = main.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await openFirstSeriesInViewer(main, createStepRecorder());
    console.log("  2D を開く");
    const vc = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await vc.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
    await sleep(3000);
    const panel = vc.getByTestId("left-panel");
    const picks = panel.getByTestId("series-concat-pick");
    for (let i = 0; i < (await picks.count()); i++) {
      const tx = (await picks.nth(i).evaluate((e) => (e.nextElementSibling as HTMLElement | null)?.textContent ?? "")).trim();
      if (/^#(11|12|13)\b/.test(tx)) { await picks.nth(i).check(); await sleep(150); }
    }
    await panel.getByTestId("series-concat-open").click();
    const dlg = vc.getByTestId("open-concat-dialog");
    await dlg.getByTestId("open-concat-status").waitFor({ state: "visible", timeout: 30_000 });
    await sleep(1500);
    await dlg.getByTestId("open-concat-confirm").click();
    await vc.getByTestId("series-concat-banner").waitFor({ state: "visible", timeout: 60_000 });
    await sleep(2500);
    await vc.locator('[data-testid="series-viewer-root"]').last().click({ position: { x: 5, y: 5 }, modifiers: ["Shift"] });
    await sleep(300);
    await vc.getByTestId("viewer2d-menu-view").click();
    console.log("  MPR を開く");
    const mc = await driver.waitForNewPage(() => vc.getByRole("button", { name: "MPR Viewer…", exact: true }).click(), (u) => u.includes("#mpr"));
    await mc.getByTestId("mpr-phase-bar").waitFor({ state: "visible", timeout: 120_000 });
    await mc.evaluate("window.__name = (f) => f");
    await sleep(4000);
    check((await mc.getByTestId("mpr-phase-pos").getAttribute("data-count")) === "3", "時間連結の 3 シリーズが 3 時相になる");
    const v1 = await centerValue(mc, 0);
    check(v1 >= 1000 && v1 < 1100, "時間連結: 時相 1 の値", v1);
    await mc.getByTestId("mpr-phase-next").click();
    await sleep(3000);
    const v2 = await centerValue(mc, 0);
    check(Math.abs(v2 - (v1 + 1000)) <= 1, "時間連結: 次のシリーズの値（同じ断面で 1000 大きい）", [v1, v2]);
    await mc.screenshot({ path: path.join(OUT, "concat.png") });
    await mc.close();
  } finally {
    await driver.stop().catch(() => undefined);
  }
  summary();
}
void main().catch((e) => { console.error(e); process.exit(1); });
