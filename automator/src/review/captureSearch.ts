/*
 * 確認ページ用の撮影（束 2）。公開リポジトリには入れない（コミットしない）。
 * 実行: GRAPHY_AUTOMATOR_*_PORT は lane_run.mjs b が付ける。出力: .results/review-search/NN.png と steps.json
 * データは searchRulesSynth.py の合成データ（公開してよい。実患者ではない）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Locator, Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "review-search");
const steps: { file: string; caption: string; size: string }[] = [];
let first = "";

async function shot(p: Page, caption: string, target?: Locator): Promise<void> {
  await p.waitForTimeout(600);
  const box = target ? await target.boundingBox() : null;
  if (target && !box) throw new Error(`赤枠の要素が無い: ${caption}`);
  if (box)
    await p.evaluate((b) => {
      const d = document.createElement("div");
      d.id = "__mark";
      d.style.cssText = `position:fixed;left:${b.x - 4}px;top:${b.y - 4}px;width:${b.width + 8}px;height:${b.height + 8}px;border:3px solid #ff2d2d;border-radius:4px;pointer-events:none;z-index:99999`;
      document.body.appendChild(d);
    }, box);
  const file = `${String(steps.length + 1).padStart(2, "0")}.png`;
  const buf = await p.screenshot({ path: path.join(OUT, file) });
  await p.evaluate(() => document.getElementById("__mark")?.remove());
  const size = `${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`;
  if (first && first !== size) throw new Error(`${file}: 画像の大きさが変わった ${first} → ${size}`);
  first = size;
  steps.push({ file, caption, size });
  console.log(`  撮影 ${file} ${size} ${caption}`);
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const mf = path.join(OUT, "manifest.json");
  const r = spawnSync("python", [path.join(AUTOMATOR_ROOT, "src", "spike", "searchRulesSynth.py"), path.join(OUT, "data"), mf], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  const M = JSON.parse(fs.readFileSync(mf, "utf8")) as { studies: { studyUid: string; patientId: string }[]; searchDir: string };
  const driver = new DesktopDriver({}, { extraElectronArgs: ["--lang=ja", "--force-device-scale-factor=1"] });
  await driver.start();
  try {
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, [M.searchDir]);
    const p = driver.page;
    await driver.app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) w.setBounds({ x: 0, y: 0, width: 1600, height: 1000 });
    });
    await p.waitForTimeout(3000);
    await dismissStartupDialogs(p);
    await p.reload();
    await p.waitForTimeout(3000);
    await dismissStartupDialogs(p);
    const vp = p.viewportSize();
    console.log("viewport", vp);
    // 日付の絞り込みを外して全件
    p.on("dialog", (d) => void d.accept().catch(() => {})); // 条件が空のときの確認
    p.on("request", (rq) => { if (rq.url().includes("/api/studies?")) console.log("  REQ", rq.url().replace(/^.*\/api/, "/api")); });
    const dates = p.locator('input[type="date"]');
    await dates.nth(0).fill("");
    await dates.nth(1).fill("");

    await shot(p, "検索欄に、性別・生年月日・あいまい一致が増えている", p.getByTestId("search-sex"));
    // 複数モダリティ（CT と MR）
    await p.getByRole("button", { name: /選択|Select/ }).first().click();
    for (const m of ["CT", "MR"]) await p.locator("label", { hasText: new RegExp(`^\\s*${m}\\s*$`) }).locator("input").check();
    await p.getByTestId("search-submit-button").click();
    await p.locator('[data-testid^="study-row-"]').first().waitFor({ timeout: 15000 });
    await shot(p, "モダリティ CT と MR を選ぶと、どちらかの検査（3 件）が出る");
    // 患者名の部分一致 + 性別
    for (const m of ["CT", "MR"]) await p.locator("label", { hasText: new RegExp(`^\\s*${m}\\s*$`) }).locator("input").uncheck();
    await p.getByTestId("search-patientname-input").fill("yama");
    await p.getByTestId("search-sex").selectOption("F");
    await p.getByTestId("search-submit-button").click();
    await p.waitForTimeout(1200);
    await shot(p, "名前 yama・性別 F で絞ると、yamada^hanako の 1 件だけになる（yamada^taro は男性なので外れる）", p.getByTestId("search-sex"));
    // シリーズ表
    await p.getByTestId("search-patientname-input").fill("");
    await p.getByTestId("search-sex").selectOption("");
    await p.waitForTimeout(800);
    await p.getByTestId("search-submit-button").click();
    await p.waitForTimeout(1500);
    console.log("  list text:", (await p.locator('[data-testid^="study-row-"]').allInnerTexts()).map((x) => x.slice(0, 40)).join(" | "), "| name field:", await p.getByTestId("search-patientname-input").inputValue(), "| sex:", await p.getByTestId("search-sex").inputValue());
    await p.locator(`[data-testid="study-row-${M.studies[0].studyUid}"]`).waitFor({ timeout: 10000 }).catch(async (e) => {
      await p.screenshot({ path: path.join(OUT, "debug.png") });
      throw e;
    });
    await p.locator(`[data-testid="study-row-${M.studies[0].studyUid}"]`).click();
    await p.getByTestId("series-sort-number").waitFor({ timeout: 10000 }).catch(async (e) => {
      await p.screenshot({ path: path.join(OUT, "debug.png") });
      throw e;
    });
    await shot(p, "シリーズ表は既定で番号の昇順（番号なしは 0 扱い）に並ぶ", p.getByTestId("series-sort-number"));
    await p.getByTestId("series-sort-number").click();
    await p.getByTestId("series-sort-number").click();
    await shot(p, "番号の見出しを押すと昇順・降順に並べ替えられる", p.getByTestId("series-sort-number"));
    // 送信ダイアログ
    await p.locator(`[data-testid="study-check-${M.studies[3].studyUid}"]`).check();
    await p.locator("button", { hasText: /^\s*送信\s*$/ }).first().click();
    await p.waitForTimeout(800);
    await p.getByTestId("send-dialog").waitFor({ timeout: 10000 }).catch(async (e) => {
      await p.screenshot({ path: path.join(OUT, "debug.png") });
      throw e;
    });
    await shot(p, "送信ダイアログに「相手が保管したことも確認する」が増えている", p.getByTestId("send-commitment"));
  } finally {
    fs.writeFileSync(path.join(OUT, "steps.json"), JSON.stringify(steps, null, 2));
    await driver.stop().catch(() => {});
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
