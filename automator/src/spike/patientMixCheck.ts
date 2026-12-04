/*
 * 患者を 1 人に決める画面に、ID が部分一致で重なる別の患者（MIX1 に対する MIX10）が混ざらないことの実アプリ検査。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19740 GRAPHY_AUTOMATOR_SCP_PORT=19741 GRAPHY_AUTOMATOR_VITE_PORT=19743 \
 *          timeout 400 npx tsx src/spike/patientMixCheck.ts
 *        （合成 CT の生成に pydicom・numpy のある python3 が要る。backend の jar が要る）
 *
 * 見る画面: 書き出し・送信・2D ビューアの左の検査一覧・DB テーブル管理の患者タブ。
 * 患者タブで混ざっている場合は、その検査の「患者編集」を保存して、MIX10 の DICOM の生年月日がどうなるかも読む。
 * 画面はスクリーンショットを .results/patient-mix に残す（目視用）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "patient-mix");
const { check, summary } = createChecker();

interface Truth { studyUid: string; seriesUid: string; patientId: string; sop: string }

function synth(): { dir: string; truth: Truth[] } {
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "patientMixSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  return { dir: path.join(dir, "dicom"), truth: JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth[] };
}

/** 保管庫の中の画像ファイルの、患者の生年月日と性別。 */
function tagsOf(sop: string): string {
  const find = (d: string): string | null => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const hit = e.isDirectory() ? find(p) : e.name.replace(/\.dcm$/, "") === sop ? p : null;
      if (hit) return hit;
    }
    return null;
  };
  const file = find(DESKTOP_RUN_DATA_DIR);
  if (!file) return "(ファイルが無い)";
  const r = spawnSync("python3", ["-I", "-c",
    "import pydicom,sys; d=pydicom.dcmread(sys.argv[1]); print(d.PatientID, d.PatientBirthDate, d.PatientSex)", file], { encoding: "utf8" });
  return r.stdout.trim();
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { dir, truth } = synth();
  const [one, ten] = truth;
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
  const shot = async (page: Page, name: string) => {
    await page.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
  };

  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept());
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [dir]);
    check(imp.imported === 2, "合成の 2 患者を取り込めた", imp);
    const original = tagsOf(ten.sop);
    check(original === "MIX10 19851231 M", "前提: MIX10 の画像の生年月日と性別", original);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);

    // メイン画面の検索は部分一致のまま（利用者の入力）: 2 件出る
    await page.getByTestId("search-patientid-input").fill("MIX1");
    await page.getByTestId("search-allperiod-chip").click();
    await page.waitForTimeout(1500);
    check((await page.locator('[data-testid^="study-row-"]').count()) === 2, "前提: 部分一致の検索には 2 患者とも出る");
    await page.locator(`[data-testid="study-row-${one.studyUid}"]`).click();
    // 書き出し・送信の対象は行頭でチェックしたスタディ（MIX1 の行だけ。MIX10 はチェックしない）。
    await page.getByTestId(`study-check-${one.studyUid}`).check();

    console.log("\n[1] 書き出し・送信");
    for (const [label, menu, dialogId] of [["書き出し", "Export", "export-run"], ["送信", "Send", "send-dialog"]] as const) {
      await page.getByRole("button", { name: new RegExp(`^\\W*(${menu}|${label})$`) }).first().click();
      await page.getByTestId(dialogId).waitFor({ state: "visible", timeout: 10_000 });
      await page.getByText("desc-MIX1", { exact: false }).last().waitFor({ state: "visible", timeout: 10_000 });
      await page.waitForTimeout(800);
      const body = await page.locator("body").innerText();
      const mixed = (body.match(/desc-MIX10/g) ?? []).length;
      // 一覧の行の分（メイン画面の表に 1 回出る）を超えたら、窓の中にも出ている
      check(mixed <= 1, `${label}の窓に MIX10 の検査が出ない`, { mixed });
      await shot(page, `01-${menu.toLowerCase()}`);
      // 書き出しと送信で閉じるボタンの作りが違うので、見出しの ✕（aria-label）を押す
      await page.getByRole("button", { name: /^(Close|閉じる)$/ }).last().click();
      await page.getByTestId(dialogId).waitFor({ state: "hidden", timeout: 5_000 });
      await page.waitForTimeout(500);
    }

    console.log("\n[2] 2D ビューアの左の検査一覧");
    await page.locator(`[data-testid="series-row-${one.seriesUid}"]`).click();
    const viewer = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2500);
    const viewerText = await viewer.locator("body").innerText();
    check(viewerText.includes("MIXONE") && !viewerText.includes("MIXTEN") && !viewerText.includes("desc-MIX10"),
      "左の検査一覧に MIX10 が出ない", viewerText.slice(0, 400));
    await shot(viewer, "02-viewer");
    await viewer.close({ runBeforeUnload: true });
    await page.waitForTimeout(1000);

    console.log("\n[3] DB テーブル管理の患者タブ");
    await page.getByTestId("mainscreen-menu-system").click();
    await page.getByTestId("menu-item-dbadmin").click();
    await page.getByTestId("dbadmin-search-input").fill("MIXONE");
    await page.getByTestId("dbadmin-search-button").click();
    await page.getByTestId("dbadmin-patient-expand-MIX1").click();
    await page.getByTestId(`dbadmin-study-edit-${one.studyUid}`).waitFor({ state: "visible", timeout: 10_000 });
    const mixedIn = await page.getByTestId(`dbadmin-study-edit-${ten.studyUid}`).count();
    check(mixedIn === 0, "MIX1 の下に MIX10 の検査が出ない", { mixedIn });
    await shot(page, "03-patients-tab");
    if (mixedIn > 0) {
      await page.getByTestId(`dbadmin-study-edit-${ten.studyUid}`).click();
      await page.getByTestId("dbadmin-study-edit-form").waitFor({ state: "visible", timeout: 5_000 });
      const values = await page.getByTestId("dbadmin-study-edit-form").locator("input, select").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
      console.log("  再現: MIX10 の検査の編集欄の初期値", JSON.stringify(values));
      await shot(page, "04-edit-form");
      // 何も打ち替えずに保存する
      await page.getByTestId("dbadmin-study-edit-form").getByRole("button", { name: /^(Save|保存)$/ }).click();
      await page.getByTestId("dbadmin-study-edit-form").waitFor({ state: "hidden", timeout: 10_000 });
    }
    const after = tagsOf(ten.sop);
    check(after === original, "MIX10 の画像の生年月日と性別は変わらない", { before: original, after });
  } finally {
    await driver.stop();
  }
  summary();
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
