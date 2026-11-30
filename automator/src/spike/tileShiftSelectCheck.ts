/*
 * 2D ビューアで Shift+左クリックしてタイルを複数選ぶとき、画面の文字が選択されないことの実アプリ検査。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19770 GRAPHY_AUTOMATOR_SCP_PORT=19771 GRAPHY_AUTOMATOR_VITE_PORT=19773 \
 *          timeout 400 npx tsx src/spike/tileShiftSelectCheck.ts
 *        （合成 CT の生成に pydicom・numpy のある python3 が要る。backend の jar が要る）
 *
 * 合成の 2 検査を 2 つのタイルで開き、片方の見出しを押してから、もう片方の見出し・画像・下の操作欄を Shift+クリックする。
 * 画面はスクリーンショットを .results/tile-shift-select に残す（目視用）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Locator, Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "tile-shift-select");
const { check, summary } = createChecker();

interface Truth { studyUid: string; seriesUid: string; patientId: string }

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "patientMixSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  const [one] = JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth[];
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });

  try {
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [path.join(dir, "dicom")]);
    check(imp.imported === 2, "合成の 2 検査を取り込めた", imp);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-patientid-input").fill(one.patientId);
    await page.getByTestId("search-allperiod-chip").click();
    await page.waitForTimeout(1500);
    await page.locator(`[data-testid="study-row-${one.studyUid}"]`).click();
    await page.locator(`[data-testid="series-row-${one.seriesUid}"]`).click();
    const viewer: Page = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });

    // 2 つ目の患者を左の検索欄で出して、シリーズを開く（2 タイルになる）
    const idBox = viewer.getByPlaceholder(/^(Patient ID|患者ID)$/);
    await idBox.fill("MIX10");
    await viewer.getByRole("button", { name: /^(Search|検索)$/ }).first().click();
    await viewer.getByText("desc-MIX10").first().click();
    await viewer.getByTestId("series-toggle").last().click();
    await viewer.waitForFunction(() => document.querySelectorAll("[data-tile-id]").length === 2, null, { timeout: 20_000 });
    await viewer.waitForTimeout(2000);

    const tiles = viewer.locator("[data-tile-id]");
    const selectedText = () => viewer.evaluate(() => window.getSelection()?.toString() ?? "");
    const isSelected = (tile: Locator) => tile.evaluate((e) => (e as HTMLElement).style.boxShadow.includes("0px 0px 0px 3px"));
    const clearSelection = () => viewer.evaluate(() => window.getSelection()?.removeAllRanges());
    /** 起点を押したままの位置（カーソル）は残し、選ばれた文字があれば起点にたたむ。 */
    const clearSelectionKeepingAnchor = () => viewer.evaluate(() => {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0 && !sel.isCollapsed) sel.collapseToStart();
    });
    /** タイルの中の決まった高さを押す（見出し・画像・下の操作欄）。 */
    const clickAt = async (tile: Locator, where: "head" | "info" | "image" | "bottom", shift: boolean) => {
      const box = (await tile.boundingBox())!;
      const image = (await tile.locator("canvas").first().boundingBox())!;
      const zoom = (await tile.getByText(/^Zoom/).first().boundingBox())!;
      const point = where === "head" ? { x: box.x + box.width * 0.55, y: box.y + 14 }
        : where === "info" ? { x: zoom.x + zoom.width + 6, y: zoom.y + zoom.height / 2 }
        : where === "image" ? { x: image.x + image.width * 0.3, y: image.y + image.height * 0.7 }
          : { x: box.x + box.width * 0.8, y: Math.min(box.y + box.height - 12, image.y + image.height + 14) };
      if (shift) await viewer.keyboard.down("Shift");
      await viewer.mouse.click(point.x, point.y);
      if (shift) await viewer.keyboard.up("Shift");
      await viewer.waitForTimeout(300);
    };

    // 起点は、直前に押した所。ふつうに押しうる「選択できる文字」の 2 か所で確かめる
    const anchors: [string, () => Promise<void>][] = [
      ["タイル 1 の情報の行", () => clickAt(tiles.nth(0), "info", false)],
      ["左の一覧の文字", () => viewer.getByText("desc-MIX1", { exact: false }).first().click()],
    ];
    for (const [anchorName, anchor] of anchors) {
      for (const where of ["head", "info", "image", "bottom"] as const) {
        console.log(`\n起点=${anchorName} → タイル 2 の ${where} を Shift+クリック`);
        await clearSelection();
        await anchor();
        await clearSelectionKeepingAnchor();
        const before = await isSelected(tiles.nth(1));
        await clickAt(tiles.nth(1), where, true);
        const text = await selectedText();
        check(text === "", "画面の文字は選択されない", { length: text.length, text: text.slice(0, 70) });
        check((await isSelected(tiles.nth(1))) !== before, "タイルの選択が切り替わる");
        await viewer.screenshot({ path: path.join(OUT_DIR, `shift-${anchors.findIndex((x) => x[0] === anchorName)}-${where}.png`) });
        await clickAt(tiles.nth(1), where, true);
        check((await isSelected(tiles.nth(1))) === before, "もう一度で元に戻る");
      }
    }

    console.log("\n[2 タイルとも選ぶ]");
    await clearSelection();
    await clickAt(tiles.nth(0), "head", true);
    await clickAt(tiles.nth(1), "head", true);
    check((await isSelected(tiles.nth(0))) && (await isSelected(tiles.nth(1))) && (await selectedText()) === "",
      "2 タイルが選ばれ、文字は選択されない", await selectedText());
    await viewer.screenshot({ path: path.join(OUT_DIR, "both-selected.png") });

    console.log("\n[Shift を押さない操作は今までどおり]");
    const info = () => tiles.nth(0).innerText();
    const wlBefore = /W\/L\s*([-\d.]+\s*\/\s*[-\d.]+)/.exec(await info())?.[1];
    const image = (await tiles.nth(0).locator("canvas").first().boundingBox())!;
    await viewer.mouse.move(image.x + image.width / 2, image.y + image.height / 2);
    await viewer.mouse.down();
    await viewer.mouse.move(image.x + image.width / 2 + 90, image.y + image.height / 2 + 60, { steps: 8 });
    await viewer.mouse.up();
    await viewer.waitForTimeout(500);
    const wlAfter = /W\/L\s*([-\d.]+\s*\/\s*[-\d.]+)/.exec(await info())?.[1];
    check(!!wlBefore && !!wlAfter && wlBefore !== wlAfter, "画像の上のドラッグで窓が変わる", { wlBefore, wlAfter });
    // 見出しはもともと文字を選べないので、情報の行（Zoom の行）で確かめる
    await tiles.nth(0).getByText(/^Zoom/).first().click({ clickCount: 3 });
    check((await selectedText()).length > 0, "Shift を押さなければ、文字は今までどおり選択できる", await selectedText());
  } finally {
    await driver.stop();
  }
  summary();
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
