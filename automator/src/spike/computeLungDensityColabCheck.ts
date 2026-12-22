/*
 * 肺の低吸収域解析プラグインの「肺葉（AI）」を、Google Colab の GPU で通す検査。
 *   Google でログイン → GPU のランタイムを確保 → 画面の操作で実行（事前チェック・同意・持ち出し）→ SEG を公開データと突き合わせ → 解放
 *
 * 実行:  python nifti-ct-to-dicom.py <症例> <出力> のあと
 *   cd automator && GRAPHY_LUNG_CASE=<出力> GRAPHY_TEST_PYTHON=<pydicom と numpy のある Python> npx tsx src/spike/computeLungDensityColabCheck.ts
 *   前提: desktop/colab-oauth-client.json（.gitignore）、frontend の build を desktop/renderer へ写してあること。
 *   🔴 人の操作が要る: ログインしていなければブラウザが開く（5 分待つ）。Colab の利用枠を使い、最後に解放する。
 *   🔴 送る画像は公開データだけにすること。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "lung-density-colab-check");
const PLUGIN_ID = "vis-lung-density";
const PLUGIN_DIR = process.env.GRAPHY_LUNG_PLUGIN_DIR ?? path.resolve(AUTOMATOR_ROOT, "..", "..", "graphy-next-plugin-lung-density");
const CASE = process.env.GRAPHY_LUNG_CASE ?? "";
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 画面に出た段階の文。 */
const seen: string[] = [];

/** 実行が終わるまで待つ。本体の同意の窓が出たら承認する。 */
async function runAndApprove(driver: DesktopDriver, viewer: Page, label: string, minutes: number): Promise<{ status: string; windows: string[] }> {
  const windows: string[] = [];
  await viewer.getByTestId("ld-run").click();
  const deadline = Date.now() + minutes * 60_000;
  let last = "";
  for (;;) {
    const consent = driver.app.windows().find((w) => w.url().endsWith("computeConsent.html"));
    if (consent) {
      try {
        await consent.waitForFunction(() => (document.getElementById("code")?.textContent ?? "").length > 0, null, { timeout: 20_000 });
        windows.push((await consent.locator("body").innerText()).slice(0, 3000));
        await consent.screenshot({ path: path.join(OUT_DIR, `${label}-consent-${windows.length}.png`) });
        await consent.getByTestId("consent-ack").check();
        await consent.getByTestId("consent-send").click();
        await sleep(1500);
      } catch {
        /* 閉じかけの窓 */
      }
    }
    const idle = await viewer.evaluate(() => (document.querySelector('[data-testid="ld-progress"]') as HTMLElement).style.display === "none");
    const status = (await viewer.getByTestId("ld-status").textContent()) ?? "";
    const stage = status.replace(/ 経過 .*/, "");
    if (stage !== last) {
      console.log(`    ${new Date().toISOString().slice(11, 19)} ${stage}`);
      seen.push(stage);
      last = stage;
    }
    if (idle) return { status, windows };
    if (Date.now() > deadline) throw new Error(`時間切れ: ${status}`);
    await sleep(2000);
  }
}

async function main(): Promise<void> {
  if (!CASE) throw new Error("GRAPHY_LUNG_CASE が要ります");
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const info = JSON.parse(fs.readFileSync(path.join(CASE, "case.json"), "utf8"));
  const pluginDest = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(pluginDest, { recursive: true, force: true });
  fs.mkdirSync(pluginDest, { recursive: true });
  for (const f of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, f), path.join(pluginDest, f));
  const audit = path.join(DESKTOP_RUN_DATA_DIR, "compute-audit.jsonl");
  fs.rmSync(audit, { force: true });
  const events = () => (fs.existsSync(audit) ? fs.readFileSync(audit, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);

  const driver = new DesktopDriver({ http: 28797, scp: 28798, vite: 28799 }, { production: true });
  let endpointId: string | null = null;
  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept().catch(() => {}));
    await driver.app.evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync;
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, [path.join(CASE, "dicom")]);
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    console.log("\n[0] Google でログインして GPU を確保");
    await page.getByTestId("mainscreen-menu-system").click();
    await page.getByTestId("menu-item-settings").click();
    await page.getByTestId("settings-cat-compute").click();
    await page.getByTestId("compute-colab").waitFor({ state: "visible", timeout: 10_000 });
    if ((await page.getByTestId("compute-colab-account").count()) === 0) {
      console.log("WAIT-LOGIN ブラウザが開きます。Google アカウントでログインして許可してください（5 分待ちます）");
      await page.getByTestId("compute-colab-signin").click();
      await page.getByTestId("compute-colab-account").waitFor({ state: "visible", timeout: 300_000 });
    }
    console.log("LOGGED-IN");
    await page.getByTestId("compute-colab-spec").locator("option:not([disabled])").first().waitFor({ state: "attached", timeout: 60_000 });
    const options = await page.getByTestId("compute-colab-spec").locator("option:not([disabled])").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value).filter(Boolean));
    console.log(`    使える種類: ${options.join(", ")}`);
    const pick = options.find((v) => v === "VARIANT_GPU/T4/SHAPE_STANDARD") ?? options.find((v) => v.startsWith("VARIANT_GPU/"));
    check(!!pick, "このアカウントで GPU の種類が選べる", options);
    if (!pick) throw new Error("GPU が選べません（未達）");
    await page.getByTestId("compute-colab-spec").selectOption(pick);
    await page.getByTestId("compute-colab-add").click();
    endpointId = `colab-${pick.split("/")[1]!.toLowerCase()}`;
    await page.getByTestId(`compute-endpoint-${endpointId}`).waitFor({ state: "visible", timeout: 10_000 });
    await page.getByTestId(`compute-colab-ensure-${endpointId}`).click();
    await page.getByTestId(`compute-colab-release-${endpointId}`).waitFor({ state: "visible", timeout: 300_000 });
    check(true, `ランタイムを確保できる（${pick}）`);
    await page.getByTestId("dialog-close-button").click();
    await page.evaluate(async (id) => (window as unknown as { graphyDesktop: { computeDefaultSet: (id: string) => Promise<unknown> } }).graphyDesktop.computeDefaultSet(id), endpointId);
    const dates = page.locator('input[type="date"]');
    await dates.nth(0).fill("");
    await dates.nth(1).fill("");
    await page.getByTestId("search-submit-button").click();
    await page.locator(`[data-testid="study-row-${info.studyUid}"]`).click();
    await page.locator(`[data-testid="series-row-${info.seriesUid}"]`).click();
    const viewer = await driver.waitForNewPage(
      () => page.getByTestId("viewer2d-toolbar-button").click(),
      (url) => url.includes("2dviewer"),
    );
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(3_000);
    await viewer.getByTestId("viewer2d-menu-analysis").click();
    await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
    await viewer.getByTestId("ld-run").waitFor({ state: "visible", timeout: 30_000 });
    check(await viewer.getByTestId("ld-mode-lobes-ai").isChecked(), "既定の方式は肺葉（AI）");

    console.log("\n[3] Colab で実行");
    const withData = () => events().filter((e) => e.event === "egress-requested" && e.datasets?.length > 0);
    const t0 = Date.now();
    const run = await runAndApprove(driver, viewer, "run", 90);
    const minutes = (Date.now() - t0) / 60_000;
    fs.writeFileSync(path.join(OUT_DIR, "consent.txt"), run.windows.join("\n\n=====\n\n"));
    check(run.status.includes("完了"), `完走する（${minutes.toFixed(1)} 分）`, run.status);
    check(withData().length === 1 && /\.colab\.dev$/.test(withData()[0].host ?? ""), "画像の持ち出しは同意のあとに 1 回で、送り先は Colab のランタイム", withData().map((e) => e.host));
    check(seen.some((s) => /肺葉を推論中・GPU/.test(s)) && !seen.some((s) => /CPU/.test(s)), "GPU で推論する（CPU に切り替わっていない）", seen);
    const rows = await viewer.getByTestId("ld-results").evaluate((t) => Array.from(t.querySelectorAll("tr")).map((tr) => Array.from(tr.children).map((c) => c.textContent ?? "")));
    for (const r of rows) console.log(`    ${r.join(" | ")}`);
    check(["右上葉", "右中葉", "右下葉", "左上葉", "左下葉"].every((n) => rows.some((r) => r[0] === n)), "5 つの肺葉の行がある", rows.map((r) => r[0]));
    await viewer.screenshot({ path: path.join(OUT_DIR, "3-results.png") });
    await viewer.getByTestId("ld-tab-lungs").click();
    const method = (await viewer.getByTestId("ld-body").innerText()).split("\n").find((l) => l.includes("抽出の方法")) ?? "";
    console.log(`    ${method}`);
    await viewer.getByTestId("ld-show").click();
    await viewer.waitForFunction(() => (document.querySelector('[data-testid="ld-progress"]') as HTMLElement).style.display === "none", null, { timeout: 120_000 });

    console.log("\n[4] SEG と公開データの肺葉マスク");
    await viewer.getByTestId("ld-tab-output").click();
    await viewer.getByTestId("ld-out-seg-lung").click();
    await viewer.getByTestId("plugin-save-confirm-button").click({ timeout: 60_000 });
    await viewer.waitForFunction(() => (document.querySelector('[data-testid="ld-progress"]') as HTMLElement).style.display === "none", null, { timeout: 180_000 });
    await sleep(3000);
    const cmp = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", [path.join(AUTOMATOR_ROOT, "scripts", "compare-lung-seg-gt.py"), DESKTOP_RUN_DATA_DIR, CASE], { encoding: "utf8" });
    check(cmp.status === 0, "SEG を読める", cmp.stderr?.slice(-600));
    if (cmp.status === 0) {
      const r = JSON.parse(cmp.stdout);
      console.log(`    ${cmp.stdout.trim()}`);
      check(Object.values(r.dice as Record<string, number>).every((d) => d > 0.8), "5 葉すべて Dice > 0.8（左右・向きの取り違えが無い）", r.dice);
      check(r.airwayVoxels > 0 && r.tracheaVoxels > 0, "気管と気管支の内腔がある", r);
    }
    await viewer.getByLabel("肺野の低吸収域（研究用）").locator('button[class$="__close"]').click();
    // 窓を閉じると「ランタイムを解放しますか」が出て画像を覆う。ここでは確保したままにする（解放は最後に行う）
    await viewer.getByRole("button", { name: "確保したままにする" }).click({ timeout: 10_000 }).catch(() => {});
    const box = (await viewer.getByTestId("series-viewer-root").first().boundingBox())!;
    await viewer.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.4);
    const steps = info.lungSlice;
    for (let i = 0; i < steps; i++) {
      await viewer.mouse.wheel(0, 100);
      await viewer.waitForTimeout(20);
    }
    await viewer.waitForTimeout(2000);
    await viewer.screenshot({ path: path.join(OUT_DIR, "4-lobes-overlay.png") });
  } finally {
    if (endpointId) {
      const r = await driver.page
        .evaluate((id) => (window as unknown as { graphyDesktop: { computeColabRelease: (id: string) => Promise<unknown> } }).graphyDesktop.computeColabRelease(id), endpointId)
        .catch((e) => ({ error: String(e) }));
      console.log(`    ランタイムの解放: ${JSON.stringify(r)}`);
    }
    await driver.stop();
    fs.rmSync(pluginDest, { recursive: true, force: true });
  }
  if (summary() > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
