/*
 * 脳出血 CT セグメンテーション（vis-ich-ct）を、本物のアプリから Google Colab で通す。
 *
 * 🔴 症例の画像（匿名化されたもの）が Google のサーバーへ送られる。送ってよいデータだけで使う。
 *    利用者の Colab の利用枠を使う。最後に必ず解放する。
 * 前提: desktop/colab-oauth-client.json と、Colab のログイン（desktop/secrets.enc.json）。
 *
 * 実行:  cd automator && ICH_CASES_DIR=<case 名ごとに dcm/ を持つ場所> ICH_CASES=c01,c02 ICH_RUN=colab \
 *          [ICH_NO_CORRECTION=1] npx tsx src/spike/computeIchColabCheck.ts
 *
 * 各症例で: 同意の画面の送り先が Colab → 実行 → 表と ROI → SEG を保存して取り出す。最初の症例は SR・CSV も。
 * ICH_LANG=en は本体の表示言語を英語にして通し、プラグインの窓に日本語が出ないことも見る。
 * ICH_NO_CORRECTION=1 は負例: 傾きの補正を外した写しを入れる（正解との一致が落ちるはず）。
 */
import fs from "node:fs";
import path from "node:path";

import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { consentWindow, createChecker, openAnalysisPlugin } from "./computeSpikeShared.js";
import { checkScreen, ichChecker, LANG, setLocale, trackProgress } from "./ichScreenShared.js";

const PLUGIN_ID = "vis-ich-ct";
const CASES_DIR = process.env.ICH_CASES_DIR ?? "";
const CASES = (process.env.ICH_CASES ?? "").split(",").filter(Boolean);
const NO_CORRECTION = process.env.ICH_NO_CORRECTION === "1";
const OUT_ROOT = path.join(AUTOMATOR_ROOT, ".results", "compute-ich-colab", process.env.ICH_RUN ?? "colab");
const { check, summary } = ichChecker(createChecker());

type Gd = { graphyDesktop: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

const state = (viewer: Page): Promise<any> => viewer.evaluate(() => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const s = (window as unknown as { __ichState?: unknown }).__ichState;
  return s ? JSON.parse(JSON.stringify(s)) : null;
});

function installPlugin(): void {
  const src = path.join(AUTOMATOR_ROOT, "..", "..", "graphy-next-plugin-ich-ct");
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(src, "plugin.json"), "utf8"));
  manifest.engines = { ...manifest.engines, graphy: ">=0.0.0" };
  fs.writeFileSync(path.join(dst, "plugin.json"), JSON.stringify(manifest, null, 2));
  let ui = fs.readFileSync(path.join(src, "ui.js"), "utf8");
  if (NO_CORRECTION) {
    const from = "    corrected, offsets = correct_tilt(vol, geom)\n";
    const to = "    corrected, offsets = vol, {'sj': np.zeros(len(vol)), 'si': np.zeros(len(vol)), 'shape': vol.shape[1:], 'min': (0.0, 0.0)}\n";
    if (ui.split(from).length !== 2) throw new Error("補正を外す場所が見つかりません");
    ui = ui.replace(from, to);
  }
  fs.writeFileSync(path.join(dst, "ui.js"), ui);
}

async function confirmSave(viewer: Page): Promise<void> {
  await viewer.getByTestId("plugin-save-confirm").waitFor({ state: "visible", timeout: 60_000 });
  await viewer.getByTestId("plugin-save-confirm-button").click();
}

async function waitSaved(viewer: Page, key: string): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  await viewer.waitForFunction((k) => !!(window as unknown as { __ichState?: Record<string, unknown> }).__ichState?.[k], key, { timeout: 120_000 });
  return (await state(viewer))[key];
}

async function runCase(driver: DesktopDriver, name: string, first: boolean): Promise<void> {
  console.log(`\n=== ${name}`);
  const page = driver.page;
  const out = path.join(OUT_ROOT, name);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const base = `http://localhost:${driver.ports.http}`;
  await resetDb(driver.ports.http);
  const imp = await importPaths(driver.ports.http, [path.join(CASES_DIR, name, "dcm")]);
  check(imp.failed === 0 && imp.imported > 0, `取り込む（${imp.imported} 件）`, imp);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
  await dismissStartupDialogs(page);
  await driver.app.evaluate(({ dialog }, dir) => {
    (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async (_w: unknown, o: { defaultPath?: string }) => ({
      canceled: false, filePath: `${dir}/${(o?.defaultPath ?? "out.bin").replace(/[\\/]/g, "_")}`,
    });
  }, out);

  const study = ((await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[])[0];
  const listSeries = async () => (await (await fetch(`${base}/api/studies/${study.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string; modality: string }[];
  const series = (await listSeries()).find((s) => s.modality === "CT")!;
  const dates = page.locator('input[type="date"]');
  await dates.nth(0).fill("");
  await dates.nth(1).fill("");
  await page.getByTestId("search-submit-button").click();
  await page.locator(`[data-testid="study-row-${study.studyInstanceUid}"]`).click();
  await page.locator(`[data-testid="series-row-${series.seriesInstanceUid}"]`).click();
  const viewer = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
  try {
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 120_000 });
    await viewer.waitForTimeout(4000);
    await openAnalysisPlugin(viewer, PLUGIN_ID);
    await viewer.getByTestId("ich-run").waitFor({ state: "visible", timeout: 30_000 });
    await viewer.getByTestId("ich-license-ack").check();
    const started = Date.now();
    await viewer.getByTestId("ich-run").click();

    const win = await consentWindow(driver, 180_000);
    const label = ((await win.locator("#dest-label").textContent()) ?? "").trim();
    const url = ((await win.getByTestId("consent-url").textContent()) ?? "").trim();
    const toColab = /^Colab /.test(label) && /^https:\/\/[a-z0-9.-]+\.colab\.dev\/?$/.test(url);
    check(toColab, "同意の画面の送り先が Colab のランタイム", { label, url: url.replace(/\/\/[^.]+/, "//***") });
    if (!toColab) throw new Error("送り先が Colab ではないので、承認せずに止める");
    const code = (await win.getByTestId("consent-code").textContent()) ?? "";
    check(code.includes("corrected, offsets = vol, {'sj'") === NO_CORRECTION, NO_CORRECTION ? "送るコードは補正を外した写し" : "送るコードは補正あり");
    await win.getByTestId("consent-ack").check();
    await win.getByTestId("consent-send").click();

    await trackProgress(viewer, out, started, 50);
    const seconds = Math.round((Date.now() - started) / 1000);
    await viewer.waitForTimeout(3000);
    const s = await state(viewer);
    fs.writeFileSync(path.join(out, "state.json"), JSON.stringify(s, null, 1));
    await viewer.screenshot({ path: path.join(out, "result.png") });
    check(!s.error, "エラーなく終わる", { error: s.error, detail: String(s.detail ?? "").slice(-1500) });
    if (s.error) return;
    const rows = s.summary.rows as { key: string; volumeMl: number }[];
    console.log(`  ${seconds} 秒 gpu=${s.run.gpu} tilt=${JSON.stringify(s.run.tilt)} stages=${JSON.stringify(s.run.stages)}`);
    console.log("  volumes:", rows.map((r) => `${r.key}=${r.volumeMl.toFixed(2)}`).join(" "));
    check(!!s.shown?.ok, "ROI マネージャに読み込む", s.shown);
    check(s.run.device === "cuda", "GPU で実行した", s.run.device);

    await checkScreen(viewer, out, await state(viewer));

    await viewer.getByTestId("ich-save-seg").click();
    await confirmSave(viewer);
    const seg = await waitSaved(viewer, "savedSeg");
    check(seg.ok, "SEG を保存", seg);
    let segSeries: { seriesInstanceUid: string } | undefined;
    for (let i = 0; i < 30 && !segSeries; i++) {
      segSeries = (await listSeries()).find((x) => x.modality === "SEG");
      if (!segSeries) await viewer.waitForTimeout(1000);
    }
    const inst = segSeries
      ? ((await (await fetch(`${base}/api/studies/${study.studyInstanceUid}/series/${segSeries.seriesInstanceUid}/instances`)).json()) as { sopInstanceUid: string }[])
      : [];
    if (inst.length) {
      const res = await fetch(`${base}/api/studies/${study.studyInstanceUid}/series/${segSeries!.seriesInstanceUid}/instances/${inst[0].sopInstanceUid}/file`);
      if (res.ok) fs.writeFileSync(path.join(out, "seg.dcm"), Buffer.from(await res.arrayBuffer()));
    }
    check(fs.existsSync(path.join(out, "seg.dcm")), "保存した SEG を取り出せる", inst.length);

    if (first) {
      await viewer.getByTestId("ich-save-sr").click();
      await confirmSave(viewer);
      check((await waitSaved(viewer, "savedSr")).ok, "SR を保存");
      await viewer.getByTestId("ich-save-csv").click();
      const csv = await waitSaved(viewer, "savedCsv");
      check(csv.ok && fs.existsSync(path.join(out, "ich-volumes.csv")), "CSV を保存", csv);
    }
    await viewer.screenshot({ path: path.join(out, "saved.png") });
  } finally {
    await viewer.close().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  if (!CASES.length) throw new Error("ICH_CASES がありません");
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  installPlugin();
  const driver = new DesktopDriver();
  let endpointId: string | null = null;
  let endpointsFile: string | null = null;
  let previousLocale: string | null | undefined;
  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept().catch(() => undefined)); // 先に閉じられていることがある
    const cwd = await driver.app.evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync;
      return process.cwd();
    });
    endpointsFile = path.join(cwd, "compute-endpoints.json");
    fs.rmSync(endpointsFile, { force: true });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    previousLocale = await page.evaluate(() => localStorage.getItem("graphy.locale"));
    await setLocale(page, LANG);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);

    await page.getByTestId("mainscreen-menu-system").click();
    await page.getByTestId("menu-item-settings").click();
    await page.getByTestId("settings-cat-compute").click();
    await page.getByTestId("compute-colab").waitFor({ state: "visible", timeout: 20_000 });
    await page.getByTestId("compute-colab-account").waitFor({ state: "visible", timeout: 30_000 });
    check(true, "Colab にログイン済み");
    const spec = "VARIANT_GPU/T4/SHAPE_STANDARD";
    await page.getByTestId("compute-colab-spec").locator(`option[value="${spec}"]:not([disabled])`).waitFor({ state: "attached", timeout: 30_000 });
    await page.getByTestId("compute-colab-spec").selectOption(spec);
    await page.getByTestId("compute-colab-add").click();
    endpointId = "colab-t4";
    await page.getByTestId(`compute-endpoint-${endpointId}`).waitFor({ state: "visible", timeout: 20_000 });
    const make = page.getByTestId(`compute-make-default-${endpointId}`);
    if ((await make.count()) > 0) await make.click();
    await page.getByTestId(`compute-default-${endpointId}`).waitFor({ state: "visible", timeout: 20_000 });
    check(true, "既定の計算機が Colab（T4）");
    // Google 側の確保は数分かかり、時間切れ（operation-4）になることがある。数回だけやり直す
    let got: { ok: boolean; allocated?: boolean; error?: string } = { ok: false };
    for (let i = 1; i <= 4 && !got.ok; i++) {
      const t0 = Date.now();
      got = await page.evaluate((id) => (window as unknown as Gd).graphyDesktop.computeColabEnsure(id), endpointId);
      console.log(`  確保 ${i} 回目: ${Math.round((Date.now() - t0) / 1000)} 秒 ok=${got.ok} error=${got.error ?? ""}`);
      if (!got.ok && got.error !== "operation-4" && got.error !== "create-timeout") break;
      if (!got.ok) await page.waitForTimeout(30_000);
    }
    check(got.ok === true && got.allocated === true, "ランタイムを確保できる", { error: got.error });
    if (!got.ok) throw new Error("ランタイムを確保できないので止める");
    await page.getByTestId("dialog-close-button").click();

    for (const [i, name] of CASES.entries()) {
      try {
        await runCase(driver, name, i === 0);
      } catch (e) {
        check(false, `${name} が最後まで通る`, String(e).slice(0, 600));
        break;
      }
    }
  } finally {
    if (endpointId) {
      const r = await driver.page.evaluate((id) => (window as unknown as Gd).graphyDesktop.computeColabRelease(id), endpointId)
        .catch((e) => ({ ok: false, error: String(e) }));
      check(r.ok === true, "ランタイムを解放する", r);
    }
    if (previousLocale !== undefined) await setLocale(driver.page, previousLocale).catch((e) => console.log("  言語を戻せません:", String(e).slice(0, 200)));
    await driver.stop();
    if (endpointsFile) fs.rmSync(endpointsFile, { force: true });
  }
}

main()
  .then(() => process.exit(summary() > 0 ? 1 : 0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
