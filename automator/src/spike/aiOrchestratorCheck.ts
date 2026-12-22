/*
 * AI オーケストレータ・MONAI Bundle・肺プラグインの 3 つを本物の本体（H80）に入れた実機検査。
 *
 * 実行:  cd automator && npx tsx src/spike/aiOrchestratorCheck.ts
 *   GRAPHY_LUNG_PLUGIN_DIR / GRAPHY_MONAI_PLUGIN_DIR / GRAPHY_ORCH_PLUGIN_DIR で各プラグインのチェックアウトを指す（肺は `npm run build` 済み）。
 *
 * 確かめること:
 *   1. 肺プラグインを既定のまま開くと、オーケストレータが互換で使えると本体が答え、方式「AI・同梱の MONAI 経由」が選ばれている
 *   2. オーケストレータの窓に、提供側（MONAI Bundle 0.3.0・契約 1.0）が互換（○）で並ぶ
 *   3. ［抽出して解析］で、本体の呼び出し確認が 2 回出る（肺→オーケストレータ、オーケストレータ→MONAI）。どちらも［許可］
 *   4. 計算機が未登録なので、MONAI の runJob が断る。その理由が肺の画面に出て、結果は出ず、方式も切り替わらない（黙った切り替えなし）
 *   5. 監査に 2 行（肺→オーケストレータ、オーケストレータ→MONAI）。引数・結果は含まない
 * 未達として残すもの: 実際の計算機で肺葉を取って解析する経路（同意の画面は利用者が押す。LIDC で別途）
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "playwright";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "ai-orchestrator-check");
const PORTS = { http: 28821, scp: 28822, vite: 28824 };
const ws = path.join(os.homedir(), "graphy-workspace");
const PLUGINS: Record<string, string> = {
  "vis-lung-density": process.env.GRAPHY_LUNG_PLUGIN_DIR ?? path.join(ws, "graphy-next-plugin-lung-density"),
  "vis-monai": process.env.GRAPHY_MONAI_PLUGIN_DIR ?? path.join(ws, "graphy-next-plugin-monai"),
  "vis-ai-orchestrator": process.env.GRAPHY_ORCH_PLUGIN_DIR ?? path.join(ws, "graphy-next-plugin-ai-orchestrator"),
};
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function installPlugins(): void {
  for (const [id, src] of Object.entries(PLUGINS)) {
    const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", id);
    fs.rmSync(dst, { recursive: true, force: true });
    fs.mkdirSync(dst, { recursive: true });
    for (const name of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(src, name), path.join(dst, name));
  }
}

async function dismissUpdate(page: Page): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await page.evaluate(`(function(){ var b=[].slice.call(document.querySelectorAll("button")).find(function(x){return /^(後で|Later)$/.test((x.textContent||"").trim())}); if(b) b.click(); })()`);
    await sleep(500);
  }
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  installPlugins();
  const driver = new DesktopDriver(PORTS, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "electron-user-data")}`] });
  try {
    await driver.start();
    const main: Page = driver.page;
    await resetDb(driver.ports.http);
    await importFixtureCategory(driver.ports.http, "ct-basic");
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
    await dismissUpdate(main);
    await openFirstSeriesInViewer(main, createStepRecorder());
    await dismissUpdate(main);
    const viewer = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
    await viewer.waitForTimeout(2500);
    /** 「解析」直下（肺）か「解析 ＞ AI」（category が ai のもの）から開く。 */
    const openAnalysis = async (id: string) => {
      await viewer.getByTestId("viewer2d-menu-analysis").click();
      if (id === "vis-lung-density") await viewer.getByTestId(`plugin-analysis-item-${id}`).click();
      else {
        await viewer.getByTestId("viewer2d-menu-ai").hover();
        await viewer.getByTestId(`plugin-ai-item-${id}`).click();
      }
      await sleep(900);
    };

    // ---- 2. オーケストレータの窓 ----
    console.log("\n[2] オーケストレータの窓");
    await openAnalysis("vis-ai-orchestrator");
    await viewer.getByTestId("orch-status").waitFor({ state: "visible", timeout: 15_000 });
    await viewer.waitForFunction(() => document.querySelector('[data-testid="orch-status"]')?.getAttribute("data-state") !== "loading", undefined, { timeout: 15_000 });
    const state = await viewer.getByTestId("orch-status").getAttribute("data-state");
    const statusText = await viewer.getByTestId("orch-status").textContent();
    check(state === "ok", "状態が正常（提供側あり・使える）", { state, statusText });
    const compat = (await viewer.getByTestId("orch-compat-vis-monai").textContent().catch(() => "")) ?? "";
    check(/互換（○）/.test(compat), "MONAI Bundle が互換（○）で並ぶ", compat);
    const row = (await viewer.getByTestId("orch-row-vis-monai").textContent().catch(() => "")) ?? "";
    check(/0\.3\.0/.test(row) && /segmentation\.organs 1\.0/.test(row), "版 0.3.0・契約 1.0 が出る", row);
    await viewer.screenshot({ path: path.join(OUT_DIR, "orchestrator-window.png") });
    await viewer.locator('[aria-label="AI オーケストレータ"] .graphy-plugin-window__close').click(); // 窓がメニューを覆うので閉じる
    await sleep(300);

    // ---- 1. 肺プラグインの既定 ----
    console.log("\n[1] 肺プラグインの既定");
    await openAnalysis("vis-lung-density");
    await viewer.getByTestId("ld-run").waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForFunction(() => (document.querySelector('[data-testid="ld-mode-lobes-orch"]') as HTMLInputElement | null)?.checked === true, undefined, { timeout: 15_000 }).then(
      () => check(true, "既定のまま、方式「AI・同梱の MONAI 経由」が選ばれている"),
      async () => check(false, "既定のまま、方式「AI・同梱の MONAI 経由」が選ばれている", await viewer.evaluate(() => Array.from(document.querySelectorAll('input[name="ld-mode"]')).map((r) => `${(r as HTMLInputElement).dataset.testid}:${(r as HTMLInputElement).checked}`))),
    );
    await viewer.screenshot({ path: path.join(OUT_DIR, "lung-default.png") });

    // ---- 3・4. 実行 → 2 回の確認 → 計算機が断る ----
    console.log("\n[3・4] 実行");
    await viewer.getByTestId("ld-run").click();
    const whats: string[] = [];
    for (let i = 0; i < 2; i++) {
      const ok = await viewer.getByTestId("plugincall-dialog").waitFor({ state: "visible", timeout: 15_000 }).then(() => true, () => false);
      if (!ok) break;
      whats.push((await viewer.getByTestId("plugincall-what").textContent()) ?? "");
      if (i === 0) await viewer.screenshot({ path: path.join(OUT_DIR, "confirm-1.png") });
      if (i === 1) await viewer.screenshot({ path: path.join(OUT_DIR, "confirm-2.png") });
      await viewer.getByTestId("plugincall-allow").click();
      await sleep(400);
    }
    check(whats.length === 2, "本体の呼び出し確認が 2 回出る", whats);
    check(/run_capability/.test(whats[0] ?? ""), "1 回目はオーケストレータの run_capability（肺→オーケストレータ）", whats[0]);
    check(/segment_organs/.test(whats[1] ?? ""), "2 回目は MONAI の segment_organs（オーケストレータ→MONAI）", whats[1]);
    await viewer.waitForFunction(() => (document.querySelector('[data-testid="ld-progress"]') as HTMLElement | null)?.style.display === "none", undefined, { timeout: 60_000 });
    await sleep(500);
    const status = (await viewer.getByTestId("ld-status").textContent()) ?? "";
    console.log("   ld-status:", status);
    check(status.length > 0 && !/完了しました/.test(status), "結果は出ていない（完了と言わない）", status);
    check(/Colab|compute settings|計算機を登録|外部の計算機/.test(status), "原因（計算機が未登録）が肺の画面に出る", status);
    check((await viewer.getByTestId("ld-mode-lobes-orch").isChecked()), "方式は切り替わっていない（黙って別の方法へ移らない）");
    check(!/全肺の低吸収域/.test((await viewer.getByTestId("ld-body").textContent()) ?? ""), "解析の結果は出ていない");
    await viewer.screenshot({ path: path.join(OUT_DIR, "lung-after-run.png") });

    // ---- 5. 監査 ----
    console.log("\n[5] 監査");
    const found: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) { if (!/node_modules|\.git$/.test(e.name)) walk(f); } else if (e.name === "plugin-call-audit.jsonl") found.push(f); } };
    for (const root of [path.dirname(DESKTOP_RUN_DATA_DIR), DESKTOP_RUN_DATA_DIR]) if (fs.existsSync(root)) try { walk(root); } catch { /* 読めない所は飛ばす */ }
    const auditFile = found[0];
    check(!!auditFile, "監査ファイルが書かれた", found);
    if (auditFile) {
      const lines = fs.readFileSync(auditFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      console.log("   audit:", lines.map((l) => `${l.callerId}->${l.targetId}.${l.service} ok=${l.ok}${l.error ? " " + l.error : ""}`));
      check(lines.some((l) => l.callerId === "vis-lung-density" && l.targetId === "vis-ai-orchestrator" && l.service === "run_capability"), "監査: 肺→オーケストレータ");
      check(lines.some((l) => l.callerId === "vis-ai-orchestrator" && l.targetId === "vis-monai" && l.service === "segment_organs"), "監査: オーケストレータ→MONAI");
      check(lines.every((l) => !JSON.stringify(l).includes("肺, 気管")), "監査に引数（臓器名）を含まない");
    }
  } finally {
    await driver.stop();
    for (const id of Object.keys(PLUGINS)) fs.rmSync(path.join(DESKTOP_RUN_DATA_DIR, "plugins", id), { recursive: true, force: true });
  }
  const failed = summary();
  fs.writeFileSync(path.join(OUT_DIR, "result.json"), JSON.stringify({ failed }, null, 2));
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
