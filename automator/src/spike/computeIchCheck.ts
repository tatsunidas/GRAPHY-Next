/*
 * 脳出血 CT セグメンテーション（プラグイン vis-ich-ct）を、本物の Electron・backend・Python・重みで通す。
 * 計算機は「この PC」（CPU）。画像は PC の外へ出ない。
 *
 * 準備:  python3 scripts/make-ich-phantom.py <dir>/t0 && python3 scripts/make-ich-phantom.py <dir>/t15 --tilt 15
 * 実行:  cd automator && ICH_PHANTOM_DIR=<dir> ICH_VENV=<nnunetv2==2.8.1・jupyter_server・ipykernel・pydicom・nibabel 入り> \
 *          GN_ICH_CACHE=<重みの置き場> ICH_CASE=t0 \
 *          GRAPHY_AUTOMATOR_HTTP_PORT=28790 GRAPHY_AUTOMATOR_SCP_PORT=28791 GRAPHY_AUTOMATOR_VITE_PORT=28793 \
 *          npx tsx src/spike/computeIchCheck.ts
 *
 * 確かめること: ライセンスの確認前は実行できない／同意の送り先がこの PC／表と ROI マネージャ／病変が患者の右／
 * 傾いたシリーズは補正の表示／SEG・SR・CSV の保存。合成データなので、分割の精度は確かめない。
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
const CASE = process.env.ICH_CASE ?? "t0";
const DATA = process.env.ICH_PHANTOM_DIR ?? "";
const VENV = process.env.ICH_VENV ?? "";
const STUB = process.env.ICH_STUB === "1";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "compute-ich-check", `${CASE}-${STUB ? "stub" : "model"}-${process.env.ICH_LANG ?? "ja"}`);
const { check, summary } = ichChecker(createChecker());

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const state = (viewer: Page): Promise<any> => viewer.evaluate(() => {
  const s = (window as unknown as { __ichState?: unknown }).__ichState;
  return s ? JSON.parse(JSON.stringify(s)) : null;
});

function installPlugin(): void {
  const src = process.env.GRAPHY_ICH_PLUGIN_DIR ?? path.join(AUTOMATOR_ROOT, "..", "..", "graphy-next-plugin-ich-ct");
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(src, "plugin.json"), "utf8"));
  manifest.engines = { ...manifest.engines, graphy: ">=0.0.0" };
  fs.writeFileSync(path.join(dst, "plugin.json"), JSON.stringify(manifest, null, 2));
  let ui = fs.readFileSync(path.join(src, "ui.js"), "utf8");
  if (STUB) ui = stubInference(ui);
  fs.writeFileSync(path.join(dst, "ui.js"), ui);
}

/**
 * ICH_STUB=1: 画面の確認用。推論（と重みの取得）だけを、しきい値で塗る数秒の代用に差し替える。
 * 同意・実行・結果の読み込み・表示は本物を通る。精度の確認には使わない。
 */
function stubInference(ui: string): string {
  const replace = (from: string, to: string): void => {
    if (ui.split(from).length !== 2) throw new Error(`代用に差し替える場所が見つかりません: ${from}`);
    ui = ui.replace(from, () => to);
  };
  replace("    results = fetch_weights(cache, progress=lambda p: print('__progress__', 0.15 + 0.35 * p, 'weights', flush=True))\n", "    results = None\n");
  replace("def main(cfg):\n", [
    "def run_nnunet(in_dir, out_dir, results, device, work):",
    "    import time",
    "    import nibabel as nib",
    "    img = nib.load(os.path.join(in_dir, 'case_0000.nii.gz'))",
    "    d = np.asarray(img.dataobj)",
    "    lab = np.zeros(d.shape, np.uint8)",
    "    lab[(d >= 50) & (d <= 80)] = 1",
    "    lab[(d >= 15) & (d < 30)] = 3",
    "    time.sleep(8)",
    "    os.makedirs(out_dir, exist_ok=True)",
    "    nib.save(nib.Nifti1Image(lab, img.affine), os.path.join(out_dir, 'case.nii.gz'))",
    "",
    "",
    "def main(cfg):",
    "",
  ].join("\n"));
  return ui;
}

async function confirmSave(viewer: Page): Promise<void> {
  await viewer.getByTestId("plugin-save-confirm").waitFor({ state: "visible", timeout: 60_000 });
  await viewer.getByTestId("plugin-save-confirm-button").click();
}

async function main(): Promise<void> {
  const dicom = path.join(DATA, CASE, "dcm");
  if (!fs.existsSync(dicom)) throw new Error(`${dicom} がありません`);
  const python = path.join(VENV, "bin", "python");
  if (!fs.existsSync(python)) throw new Error(`${python} がありません`);
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  installPlugin();
  const driver = new DesktopDriver();
  let previousLocale: string | null | undefined;
  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept().catch(() => undefined)); // 先に閉じられていることがある
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [dicom]);
    check(imp.failed === 0 && imp.imported === 20, `合成データを取り込む（${imp.imported} 件）`, imp);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    previousLocale = await page.evaluate(() => localStorage.getItem("graphy.locale"));
    await setLocale(page, LANG);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await driver.app.evaluate(({ dialog }, a) => {
      dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync;
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [a.python] })) as unknown as typeof dialog.showOpenDialog;
      (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async (_w: unknown, o: { defaultPath?: string }) => ({
        canceled: false, filePath: `${a.out}/${(o?.defaultPath ?? "out.bin").replace(/[\\/]/g, "_")}`,
      });
    }, { python, out: OUT_DIR });

    // 計算機を「この PC」にする
    await dismissStartupDialogs(page);
    await page.getByTestId("mainscreen-menu-system").click();
    await page.getByTestId("menu-item-settings").click();
    await page.getByTestId("settings-cat-compute").click();
    await page.getByTestId("compute-local").waitFor({ state: "visible", timeout: 20_000 });
    await page.getByTestId("compute-local-pick").click();
    await page.waitForTimeout(500);
    await page.waitForFunction(() => !document.querySelector('[data-testid="compute-local-running"]') &&
      !!document.querySelector('[data-testid="compute-local-headline"]'), undefined, { timeout: 180_000 });
    const make = page.getByTestId("compute-local-make-default");
    if ((await make.count()) > 0) await make.click();
    await page.getByTestId("compute-local-default").waitFor({ state: "visible", timeout: 20_000 });
    check(true, "既定の計算機が「この PC」");
    await page.getByTestId("dialog-close-button").click();

    const base = `http://localhost:${driver.ports.http}`;
    const study = ((await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[])[0];
    const series = ((await (await fetch(`${base}/api/studies/${study.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string; modality: string }[])
      .find((s) => s.modality === "CT")!;
    const dates = page.locator('input[type="date"]');
    await dates.nth(0).fill("");
    await dates.nth(1).fill("");
    await page.getByTestId("search-submit-button").click();
    await page.locator(`[data-testid="study-row-${study.studyInstanceUid}"]`).click();
    await page.locator(`[data-testid="series-row-${series.seriesInstanceUid}"]`).click();
    const viewer = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
    await viewer.waitForTimeout(3000);
    // 確認のチェックはアプリに保存されるので、前の実行の分を消してから見る
    await viewer.evaluate(() => localStorage.removeItem("vis-ich-ct.license-acknowledged.v1"));
    await openAnalysisPlugin(viewer, PLUGIN_ID);
    await viewer.getByTestId("ich-run").waitFor({ state: "visible", timeout: 30_000 });
    check(await viewer.getByTestId("ich-run").isDisabled(), "ライセンスの確認前は実行できない");
    await viewer.screenshot({ path: path.join(OUT_DIR, "1-before.png") });
    if (process.env.ICH_GATE_ONLY === "1") return; // チェックを付けずに終える（保存を残さない）
    await viewer.getByTestId("ich-license-ack").check();
    check(!(await viewer.getByTestId("ich-run").isDisabled()), "確認すると実行できる");
    await viewer.getByTestId("ich-run").click();

    const win = await consentWindow(driver, 180_000);
    // 送り先の欄だけを読む（画面の下には実行するコードの全文があり、そこの単語に当たる）
    const label = ((await win.locator("#dest-label").textContent()) ?? "").trim();
    const url = ((await win.getByTestId("consent-url").textContent()) ?? "").trim();
    await win.screenshot({ path: path.join(OUT_DIR, "2-consent.png") });
    const local = /^(この PC|This PC)$/.test(label) && /^http:\/\/127\.0\.0\.1:\d+\/$/.test(url);
    check(local, "同意の画面の送り先がこの PC", { label, url });
    if (!local) throw new Error("送り先がこの PC ではないので、承認せずに止める");
    await win.getByTestId("consent-ack").check();
    await win.getByTestId("consent-send").click();
    await trackProgress(viewer, OUT_DIR, Date.now(), 40);

    await viewer.waitForTimeout(3000);
    const s = await state(viewer);
    fs.writeFileSync(path.join(OUT_DIR, "state.json"), JSON.stringify(s, null, 1));
    await viewer.screenshot({ path: path.join(OUT_DIR, "3-result.png") });
    check(!s.error, "エラーなく終わる", { error: s.error, detail: String(s.detail ?? "").slice(-600) });
    if (s.error) return;
    const rows = s.summary.rows as { key: string; volumeMl: number; voxelCount: number; centroidLps: number[] | null }[];
    console.log("  volumes:", rows.map((r) => `${r.key}=${r.volumeMl.toFixed(2)}`).join(" "), "tilt:", JSON.stringify(s.run.tilt), "device:", s.run.device);
    const ich = rows[0];
    check(ich.voxelCount > 0, "ICH が出る（合成の血腫）", rows);
    check((ich.centroidLps?.[0] ?? 1) < -15, "ICH の重心が患者の右（LPS x < 0）", ich.centroidLps);
    check(!!s.shown?.ok, "ROI マネージャに読み込む", s.shown);
    check((await viewer.getByTestId("ich-table").textContent())?.includes("PHE") === true, "表が出る");
    check(s.run.tilt.corrected === (CASE !== "t0"), "傾きの補正の有無", s.run.tilt);

    await viewer.screenshot({ path: path.join(OUT_DIR, "result.png") });
    await checkScreen(viewer, OUT_DIR, await state(viewer));
    await viewer.getByTestId("ich-save-seg").click();
    await confirmSave(viewer);
    await viewer.waitForFunction(() => !!(window as unknown as { __ichState?: { savedSeg?: unknown } }).__ichState?.savedSeg, undefined, { timeout: 60_000 });
    await viewer.getByTestId("ich-save-sr").click();
    await confirmSave(viewer);
    await viewer.waitForFunction(() => !!(window as unknown as { __ichState?: { savedSr?: unknown } }).__ichState?.savedSr, undefined, { timeout: 60_000 });
    await viewer.getByTestId("ich-save-csv").click();
    await viewer.waitForFunction(() => !!(window as unknown as { __ichState?: { savedCsv?: unknown } }).__ichState?.savedCsv, undefined, { timeout: 60_000 });
    const saved = await state(viewer);
    check(saved.savedSeg?.ok, "SEG を保存", saved.savedSeg);
    check(saved.savedSr?.ok, "SR を保存", saved.savedSr);
    check(saved.savedCsv?.ok && fs.existsSync(path.join(OUT_DIR, "ich-volumes.csv")), "CSV を保存", saved.savedCsv);
    fs.writeFileSync(path.join(OUT_DIR, "saved.json"), JSON.stringify({ seg: saved.savedSeg, sr: saved.savedSr, studyUid: study.studyInstanceUid, seriesUid: series.seriesInstanceUid }, null, 1));
    await viewer.screenshot({ path: path.join(OUT_DIR, "4-saved.png") });
    await viewer.evaluate(() => localStorage.removeItem("vis-ich-ct.license-acknowledged.v1"));
  } finally {
    if (previousLocale !== undefined) await setLocale(driver.page, previousLocale).catch((e) => console.log("  言語を戻せません:", String(e).slice(0, 200)));
    await driver.stop();
  }
}

main()
  .then(() => process.exit(summary() > 0 ? 1 : 0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
