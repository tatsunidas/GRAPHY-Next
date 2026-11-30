/*
 * 患者検索の一致の方式（部分・前方・完全）の実アプリ検査。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19760 GRAPHY_AUTOMATOR_SCP_PORT=19761 GRAPHY_AUTOMATOR_VITE_PORT=19763 \
 *          timeout 400 npx tsx src/spike/patientMatchCheck.ts
 *        （合成 CT の生成に pydicom・numpy のある python3 が要る。backend の jar が要る）
 *
 * 合成の 2 患者（MIX1・MIX10）で、メイン画面の検索パネルと DB テーブル管理の一括操作タブを見る。
 * 画面はスクリーンショットを .results/patient-match に残す（目視用）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "patient-match");
const { check, summary } = createChecker();

interface Truth { studyUid: string; patientId: string }

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "patientMixSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  const [one, ten] = JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth[];
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });

  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept());
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [path.join(dir, "dicom")]);
    check(imp.imported === 2, "合成の 2 患者を取り込めた", imp);
    const ready = async () => {
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
      await dismissStartupDialogs(page);
    };
    await ready();
    const rows = async () =>
      (await page.locator('[data-testid^="study-row-"]').evaluateAll((els) =>
        els.map((e) => e.getAttribute("data-testid")!.slice("study-row-".length)))).sort();
    const expectRows = async (expected: string[], label: string) => {
      await page.waitForTimeout(1200); // 自動検索（250ms 後）と応答を待つ
      const got = await rows();
      check(JSON.stringify(got) === JSON.stringify([...expected].sort()), label, { got: got.length, expected: expected.length });
    };
    const both = [one.studyUid, ten.studyUid];

    console.log("\n[1] メイン画面の検索パネル");
    // 方式の記憶は localStorage にある。前の実行の記憶が無いことから始める
    check((await page.getByTestId("search-patientid-match").inputValue()) === "contains", "初期値は部分一致");
    await page.getByTestId("search-patientid-input").fill("mix1");
    await page.getByTestId("search-allperiod-chip").click();
    await expectRows(both, "部分一致（小文字で入力）は 2 件");
    await page.getByTestId("search-patientid-match").selectOption("exact");
    await expectRows([one.studyUid], "完全一致は 1 件");
    await page.screenshot({ path: path.join(OUT_DIR, "01-exact.png") });
    await page.getByTestId("search-patientid-match").selectOption("prefix");
    await expectRows(both, "前方一致は 2 件");
    await page.getByTestId("search-patientid-input").fill("IX1");
    await expectRows([], "前方一致は、途中からの文字には当たらない");
    await page.getByTestId("search-patientid-input").fill("MIX%");
    await page.getByTestId("search-patientid-match").selectOption("contains");
    await expectRows([], "% は文字として扱う");

    console.log("\n[2] ID と氏名は別々");
    await page.getByTestId("search-patientid-input").fill("MIX1");
    await page.getByTestId("search-patientname-input").fill("MIXTEN^SYNTH");
    await page.getByTestId("search-patientname-match").selectOption("exact");
    await expectRows([ten.studyUid], "ID は部分一致・氏名は完全一致で 1 件");

    console.log("\n[3] 開き直しても記憶している");
    await page.getByTestId("search-patientid-match").selectOption("exact");
    await ready();
    check((await page.getByTestId("search-patientid-match").inputValue()) === "exact"
      && (await page.getByTestId("search-patientname-match").inputValue()) === "exact", "方式が残っている");

    console.log("\n[4] DB テーブル管理の一括操作タブ");
    await page.getByTestId("mainscreen-menu-system").click();
    await page.getByTestId("menu-item-dbadmin").click();
    await page.getByTestId("dbadmin-tab-bulk").click();
    check((await page.getByTestId("bulk-match-id").inputValue()) === "exact", "記憶した方式が使われる");
    await page.getByTestId("bulk-search-patientId").fill("MIX1");
    await page.getByTestId("bulk-search-submit").click();
    await page.getByTestId("bulk-count").waitFor({ state: "visible", timeout: 10_000 });
    check((await page.locator('[data-testid^="bulk-row-"]').count()) === 1, "完全一致は 1 件");
    await page.screenshot({ path: path.join(OUT_DIR, "02-bulk-exact.png") });
    await page.getByTestId("bulk-match-id").selectOption("contains");
    await page.getByTestId("bulk-search-submit").click();
    await page.waitForTimeout(1000);
    check((await page.locator('[data-testid^="bulk-row-"]').count()) === 2, "部分一致は 2 件");

    const size = await page.evaluate(() => [window.innerWidth, window.innerHeight, window.devicePixelRatio]);
    console.log("window", size);
  } finally {
    await driver.stop();
  }
  summary();
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
