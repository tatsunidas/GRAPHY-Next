/*
 * v0.7.0 操作ガイド: v0.6.8 からの変更のうち、画面で見せられるもの。
 *   ① 検査一覧の非表示・削除  ② 検査の一括操作  ③ 患者検索の一致の方式  ④ ハンギングプロトコル
 * デスクトップ版を 1 回起動して撮る。データは合成のみ（患者情報なし）。置き場は automator/.results/guide-v0.7.0。
 * 実行: AUTOMATOR_DATA_DIR=$PWD/.results/guide-v0.7.0/app GRAPHY_GUIDE_DATA=$PWD/.results/guide-v0.7.0-empty npm run guide -- v0.7.0
 * 🔴 ページごとに失敗を記録し、最後に一覧で出す。撮れなかった機能は、ガイドに載せない。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../../backend/dbReset.js";
import { dismissStartupDialogs } from "../../common/dismissDialogs.js";
import { DesktopDriver } from "../../driver/desktopDriver.js";
import { importPaths } from "../../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../../fixtures/manifest.js";
import type { Scenario } from "../run.js";

const ROOT = path.join(AUTOMATOR_ROOT, ".results", "guide-v0.7.0");
const SPIKE = path.join(AUTOMATOR_ROOT, "src", "spike");
const PORTS = { http: 18740, scp: 18741, vite: 18743 };

async function fit(page: Page, width = 1280, height = 720): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
  await page.waitForTimeout(800);
}

function synth(script: string, name: string, ...args: string[]): string {
  const dir = path.join(ROOT, "synth", name);
  const r = spawnSync("python3", ["-I", script, dir, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${script}: ${r.stderr}`);
  return dir;
}

const scenario: Scenario = async ({ shot }) => {
  fs.rmSync(path.join(ROOT, "synth"), { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  const dirs = [
    synth(path.join(SPIKE, "dbBulkSynth.py"), "bulk", "105"),
    synth(path.join(process.env.HOME ?? "", "graphy-verify-070", "testdata", "hangingSynth.py"), "hanging"),
  ];
  const driver = new DesktopDriver(PORTS, { extraElectronArgs: [`--user-data-dir=${path.join(ROOT, "userdata")}`] });
  const base = `http://127.0.0.1:${PORTS.http}`;
  const failed: string[] = [];
  const captured: string[] = [];

  try {
    await driver.start();
    const main = driver.page;
    main.on("dialog", (d) => void d.accept());
    await resetDb(PORTS.http);
    for (const d of dirs) console.log(`取り込み: ${JSON.stringify(await importPaths(PORTS.http, [d]))}`);
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string; patientId: string }[];
    const uidOf = (pid: string): string => {
      const s = studies.find((x) => x.patientId === pid);
      if (!s) throw new Error(`検査がありません: ${pid}（${studies.slice(0, 3).map((x) => x.patientId)}）`);
      return s.studyInstanceUid;
    };

    const ready = async (): Promise<void> => {
      for (const w of driver.app.windows()) if (w !== main && !w.url().startsWith("devtools://")) await w.close().catch(() => undefined);
      await main.evaluate(() => localStorage.setItem("graphy.locale", "ja"));
      await main.reload({ waitUntil: "domcontentloaded" });
      await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
      await main.waitForTimeout(2_000);
      await dismissStartupDialogs(main);
      await fit(main);
    };
    const search = async (patientId: string): Promise<void> => {
      await main.getByTestId("search-patientid-input").fill(patientId);
      await main.getByTestId("search-allperiod-chip").click();
      // 「全期間」の即時の検索と、条件の変化を追う自動検索が済むのを待つ（読み直しはチェックを外す）
      await main.waitForTimeout(1_800);
    };
    const section = async (name: string, fn: () => Promise<void>): Promise<void> => {
      try {
        await ready();
        await fn();
        captured.push(name);
      } catch (e) {
        failed.push(`${name}: ${String((e as Error).message).split("\n")[0]}`);
        console.log(`  [撮れず] ${name}: ${String((e as Error).message).split("\n")[0]}`);
        for (const [i, w] of driver.app.windows().entries()) await w.screenshot({ path: path.join(ROOT, `fail-${name}-${i}.png`) }).catch(() => undefined);
      }
    };

    // ── ① 検査一覧の非表示・削除 ──
    await section("list", async () => {
      await search("BULK00");
      await main.getByTestId(`study-check-${uidOf("BULK003")}`).check();
      await main.getByTestId(`study-check-${uidOf("BULK004")}`).check();
      await main.getByTestId("study-hide").click();
      await main.waitForTimeout(1_500);
      await main.getByTestId("study-show-hidden").check();
      await main.waitForTimeout(1_500);
      await main.getByTestId(`study-check-${uidOf("BULK001")}`).check();
      await main.getByTestId(`study-check-${uidOf("BULK002")}`).check();
      // 一覧が下へスクロールしていると操作のボタンが写らないので、画面を高くして先頭へ戻す
      await fit(main, 1280, 900);
      await main.getByTestId("study-actions-bar").evaluate((el) => {
        for (let p = el.parentElement; p; p = p.parentElement) p.scrollTop = 0;
      });
      await main.waitForTimeout(600);
      const bar = await main.getByTestId("study-actions-bar").boundingBox();
      if (!bar || bar.y < 100 || bar.y + bar.height > 880) throw new Error(`操作のボタンが画面の外です: ${JSON.stringify(bar)}`);
      await shot(main, "list-actions", [
        { at: main.getByTestId("study-actions-bar"), side: "left" },
        { at: main.getByTestId("study-show-hidden").locator(".."), side: "top" },
        { at: main.getByTestId("study-hidden-badge").first(), side: "left" },
      ]);
      await main.getByTestId("study-delete").click();
      await main.getByTestId("study-delete-dialog").waitFor({ state: "visible", timeout: 20_000 }).catch(async () => {
        await main.getByTestId("bulk-summary").waitFor({ state: "visible", timeout: 20_000 });
      });
      await main.waitForTimeout(1_200);
      await shot(main, "list-delete");
    });

    // ── ② 検査の一括操作 ──
    await section("bulk", async () => {
      await main.getByTestId("mainscreen-menu-system").click();
      await main.getByTestId("menu-item-dbadmin").click();
      await main.getByTestId("dbadmin-tab-bulk").click();
      await main.getByTestId("dbadmin-bulk").waitFor({ state: "visible", timeout: 10_000 });
      await main.getByTestId("bulk-search-patientId").fill("BULK001");
      await main.getByTestId("bulk-search-submit").click();
      await main.getByTestId(`bulk-check-${uidOf("BULK001")}`).check();
      await main.getByTestId("bulk-lock").click();
      await main.getByTestId("bulk-locked-mark").waitFor({ state: "visible", timeout: 10_000 });
      await main.getByTestId("bulk-search-all").click();
      await main.waitForTimeout(2_000);
      await main.getByTestId("bulk-select-all").check();
      await main.waitForTimeout(600);
      await shot(main, "bulk-select", [
        { at: main.getByTestId("dbadmin-tab-bulk"), side: "left" },
        { at: main.getByTestId("bulk-count"), side: "left" },
        { at: main.getByTestId("bulk-delete"), side: "top" },
      ]);
      await main.getByTestId("bulk-delete").click();
      await main.getByTestId("bulk-forced").waitFor({ state: "visible", timeout: 20_000 });
      await main.waitForTimeout(800);
      await shot(main, "bulk-confirm", [
        { at: main.getByTestId("bulk-summary"), side: "left" },
        { at: main.getByTestId("bulk-forced"), side: "left" },
      ]);
      await main.getByTestId("bulk-close").click();
    });

    // ── ③ 患者検索の一致の方式 ──
    await section("match", async () => {
      await main.getByTestId("search-patientid-match").selectOption("exact");
      await search("BULK001");
      await shot(main, "match-exact", [
        { at: main.getByTestId("search-patientid-match"), side: "left" },
        { at: main.getByTestId("search-patientname-match"), side: "left" },
      ]);
      await main.getByTestId("search-patientid-match").selectOption("contains");
    });

    // ── ④ ハンギングプロトコル ──
    await section("hanging", async () => {
      await search("HANG1");
      await main.locator(`[data-testid="study-row-${uidOf("HANG1")}"]`).click();
      await main.locator('[data-testid^="series-row-"]').first().click();
      await main.waitForTimeout(1_000);
      const viewer = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
      viewer.on("dialog", (d) => void d.accept());
      await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
      await fit(viewer, 1280, 800);
      await viewer.waitForTimeout(2_000);
      await viewer.getByTestId("viewer2d-menu-view").click();
      await viewer.getByTestId("viewer2d-menu-layout").click();
      await viewer.getByTestId("layout-hanging-apply").click();
      await viewer.getByTestId("hanging-apply-dialog").waitFor({ state: "visible", timeout: 10_000 });
      await viewer.getByTestId("hanging-json").fill(JSON.stringify({
        id: "guide-mr", name: "MR の例（T1・T2・FLAIR）", version: 1, match: { modality: ["MR"] },
        slots: ["T1", "T2", "FLAIR"].map((d) => ({ series: { descriptionContains: d } })),
        grid: { rows: 1, cols: 3 },
      }, null, 2));
      await viewer.getByTestId("hanging-check").click();
      await viewer.getByTestId("hanging-preview").waitFor({ state: "visible", timeout: 20_000 });
      await viewer.waitForTimeout(800);
      await shot(viewer, "hanging-apply", [
        { at: viewer.getByTestId("hanging-json"), side: "left" },
        { at: viewer.getByTestId("hanging-preview"), side: "left" },
        { at: viewer.getByTestId("hanging-apply"), side: "left" },
      ]);
      await viewer.getByTestId("hanging-apply").click();
      await viewer.waitForTimeout(5_000);
      await shot(viewer, "hanging-result", [{ at: viewer.getByTestId("viewer2d-tile-grid"), side: "top" }]);
    });
  } finally {
    await driver.stop();
  }
  console.log(`\n撮れた: ${captured.join(", ")}`);
  console.log(`撮れず: ${failed.length === 0 ? "なし" : failed.join(" / ")}`);
  if (failed.length > 0) throw new Error(`撮れなかったページがあります: ${failed.join(" / ")}`);
};

export default scenario;
