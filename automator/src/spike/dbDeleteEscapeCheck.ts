/*
 * DB テーブル管理の「重ねた窓の Esc」と「ファイルを消せないときの 1 件の削除」の実アプリ検査。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19750 GRAPHY_AUTOMATOR_SCP_PORT=19751 GRAPHY_AUTOMATOR_VITE_PORT=19753 \
 *          timeout 400 npx tsx src/spike/dbDeleteEscapeCheck.ts
 *        （合成 CT の生成に pydicom・numpy のある python3 が要る。backend の jar が要る。
 *          消せないファイルは、フォルダを書き込み不可にして作るので Linux・macOS 向け）
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "db-delete-escape");
const { check, summary } = createChecker();

interface Truth { studyUid: string; patientName: string; sops: string[] }

function filesOf(root: string, sops: string[]): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (sops.some((s) => e.name.includes(s))) out.push(p);
    }
  };
  if (fs.existsSync(root)) walk(root);
  return out;
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "retentionSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  const truth = JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth[];
  const [s1] = truth;
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
  const base = `http://127.0.0.1:${driver.ports.http}`;
  const count = async (uid: string): Promise<number> =>
    ((await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string; numberOfInstances: number }[])
      .find((s) => s.studyInstanceUid === uid)?.numberOfInstances ?? 0;
  let locked: string | null = null;

  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept());
    await resetDb(driver.ports.http);
    for (const [i] of truth.entries()) {
      const imp = await importPaths(driver.ports.http, [path.join(dir, `s${i + 1}`)]);
      check(imp.imported === 4, `合成 CT ${i + 1} を取り込めた`, imp);
    }
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    const openDb = async () => {
      await page.getByTestId("mainscreen-menu-system").click();
      await page.getByTestId("menu-item-dbadmin").click();
      await page.getByTestId("dbadmin-dialog").waitFor({ state: "visible", timeout: 10_000 });
    };

    console.log("\n[1] 重ねた窓の Esc");
    await openDb();
    await page.getByTestId("dbadmin-tab-bulk").click();
    await page.getByTestId("bulk-search-all").click();
    await page.getByTestId("bulk-select-all").check();
    await page.getByTestId("bulk-delete").click();
    await page.getByTestId("bulk-summary").waitFor({ state: "visible", timeout: 10_000 });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    check((await page.getByTestId("bulk-dialog").count()) === 0 && (await page.getByTestId("dbadmin-dialog").isVisible()),
      "1 回目の Esc は確認の窓だけを閉じ、DB テーブル管理は残る");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    check((await page.getByTestId("dbadmin-dialog").count()) === 0, "2 回目の Esc で DB テーブル管理が閉じる");

    console.log("\n[2] ファイルを消せないときの 1 件の削除");
    const files = filesOf(DESKTOP_RUN_DATA_DIR, s1.sops);
    check(files.length === 4, "前提: 画像ファイルが 4 つある", files.length);
    locked = path.dirname(files[0]);
    fs.chmodSync(locked, 0o555);
    await openDb();
    // 窓は前回のタブ（一括操作）を覚えている
    await page.getByTestId("dbadmin-dialog").getByRole("button", { name: /^(Patients|患者)$/ }).click();
    await page.getByTestId("dbadmin-search-input").fill("RETSYN1");
    await page.getByTestId("dbadmin-search-button").click();
    await page.getByTestId("dbadmin-patient-expand-RETSYN1").click();
    const row = page.getByTestId(`dbadmin-study-edit-${s1.studyUid}`).locator("..");
    await row.getByRole("button", { name: /^(Delete|削除)$/ }).click();
    const message = page.getByText(/image files could not be deleted|枚の画像のファイルを消せなかった/);
    await message.waitFor({ state: "visible", timeout: 20_000 });
    check(/\b4 image files|4 枚の画像/.test(await message.innerText()), "残った件数 4 を知らせる", await message.innerText());
    check((await count(s1.studyUid)) === 4 && filesOf(DESKTOP_RUN_DATA_DIR, s1.sops).length === 4,
      "索引にもファイルにも 4 枚残る", await count(s1.studyUid));
    await page.screenshot({ path: path.join(OUT_DIR, "01-files-remain.png") });

    fs.chmodSync(locked, 0o755);
    locked = null;
    await page.getByTestId("dbadmin-search-button").click();
    await page.getByTestId("dbadmin-patient-expand-RETSYN1").click();
    await page.getByTestId(`dbadmin-study-edit-${s1.studyUid}`).locator("..").getByRole("button", { name: /^(Delete|削除)$/ }).click();
    await page.waitForTimeout(2000);
    check((await count(s1.studyUid)) === 0 && filesOf(DESKTOP_RUN_DATA_DIR, s1.sops).length === 0, "原因が無くなれば消える");
  } finally {
    if (locked) fs.chmodSync(locked, 0o755); // 次の実行が片付けられるように戻す
    await driver.stop();
  }
  summary();
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
