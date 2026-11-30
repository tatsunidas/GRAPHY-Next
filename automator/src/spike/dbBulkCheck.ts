/*
 * DB テーブル管理の「検査の一括操作」の実アプリ検査。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19720 GRAPHY_AUTOMATOR_SCP_PORT=19721 GRAPHY_AUTOMATOR_VITE_PORT=19723 \
 *          DB_BULK_DEST_PORT=19725 timeout 900 npx tsx src/spike/dbBulkCheck.ts
 *        （合成 CT の生成に pydicom・numpy のある python3 が要る。backend の jar が要る）
 *
 * 105 検査（一覧の 1 頁 = 100 件を超える数）を取り込んで、次を見る。
 *   1. 使用中の登録: 登録の出し直し（60 秒ごと）をまたいでビューアを開き、閉じると使用中が外れる
 *   2. 全件選択が全部の頁に効く（件数は API と突き合わせる）
 *   3. ロック中と、開いている検査は、削除・移動から必ず除かれる。コピーには含まれる
 *   4. コピー・移動の荷物の中身と、移し元の索引・ファイル
 *   5. メイン画面の一覧の削除も、ロック中は削除できない
 *   6. 移し先の DB を開くと取り込まれる
 * 画面はスクリーンショットを .results/db-bulk-check に残す（目視用）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "db-bulk-check");
const TARGET = path.join(OUT_DIR, "target-db");
const DEST_PORT = Number(process.env.DB_BULK_DEST_PORT ?? 19725);
const N = 105;
/** ビューアの登録の出し直し（60 秒）をまたぐ長さ。 */
const HOLD_MS = 75_000;
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Truth { studyUid: string; seriesUid: string; patientId: string; sop: string }
interface Manifest { mode: string; studyUids: string[]; files: unknown[] }

function synth(): { dir: string; truth: Truth[] } {
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "dbBulkSynth.py"), dir, String(N)], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  return { dir: path.join(dir, "dicom"), truth: JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth[] };
}

/** ディレクトリの下で、ファイル名が SOP UID で始まる画像の数（検査の対象の SOP だけ数える）。 */
function filesOnDisk(root: string, sops: Set<string>): number {
  let n = 0;
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (sops.has(e.name.replace(/\.dcm$/, ""))) n++;
    }
  };
  if (fs.existsSync(root)) walk(root);
  return n;
}

function packages(): Manifest[] {
  const inbox = path.join(TARGET, "inbox");
  if (!fs.existsSync(inbox)) return [];
  return fs.readdirSync(inbox, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(inbox, e.name, "manifest.json")))
    .map((e) => JSON.parse(fs.readFileSync(path.join(inbox, e.name, "manifest.json"), "utf8")) as Manifest);
}

/** 移し先の DB を単独の backend で開き、取り込みが終わってからの検査の一覧を返す。 */
async function openDestination(): Promise<string[]> {
  const jar = path.resolve(AUTOMATOR_ROOT, "..", "backend", "target", "graphy-next-backend.jar");
  const proc: ChildProcess = spawn("java", [
    "--add-opens", "java.desktop/javax.imageio.stream=ALL-UNNAMED", "-jar", jar,
    `--server.port=${DEST_PORT}`, "--server.address=127.0.0.1", "--spring.profiles.active=standalone", "--graphy.dicom.scp.enabled=false",
    `--spring.datasource.url=jdbc:h2:file:${path.join(TARGET, "graphy-index")}`,
    `--graphy.dicom.storage-dir=${path.join(TARGET, "dicom")}`, `--graphy.db.folder=${TARGET}`,
    `--graphy.plugins.dir=${path.join(OUT_DIR, "dest-plugins")}`,
  ], { cwd: TARGET, stdio: "ignore" });
  try {
    const base = `http://127.0.0.1:${DEST_PORT}`;
    for (const end = Date.now() + 120_000; Date.now() < end;) {
      await sleep(1000);
      try {
        const r = await fetch(`${base}/api/db-transfer/inbox`);
        if (!r.ok) continue;
        const s = (await r.json()) as { running: boolean; results: unknown[] };
        if (!s.running && s.results.length >= 2) {
          console.log("  取り込みの結果", JSON.stringify(s.results).slice(0, 600));
          return ((await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[]).map((x) => x.studyInstanceUid);
        }
      } catch {
        // 起動待ち
      }
    }
    throw new Error("移し先の取り込みが終わりません");
  } finally {
    proc.kill();
  }
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(TARGET, { recursive: true });
  const { dir, truth } = synth();
  const lockedStudy = truth[0];
  const openStudy = truth[1];
  const sops = new Set(truth.map((t) => t.sop));
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
  const base = `http://127.0.0.1:${driver.ports.http}`;
  const api = async (): Promise<string[]> =>
    ((await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[]).map((s) => s.studyInstanceUid).sort();
  const uidsOf = (...t: Truth[]) => t.map((x) => x.studyUid).sort();
  const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);
  /** 削除の事前チェックから見た保護の理由。何も変えない。 */
  const reasonsOf = async (t: Truth): Promise<string[]> => {
    const r = await fetch(`${base}/api/dbadmin/bulk/preflight`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "delete", studyUids: [t.studyUid] }),
    });
    if (!r.ok) throw new Error(`preflight: ${r.status}`);
    return ((await r.json()) as { items: { reasons: string[] }[] }).items[0].reasons;
  };
  const shot = async (page: Page, name: string) => {
    await page.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
  };

  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept());
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [dir]);
    check(imp.imported === N, `合成 CT ${N} 件を取り込めた`, imp);
    // フォルダを選ぶネイティブの窓は、移し先を返すように差し替える
    await (driver as unknown as { electronApp: import("@playwright/test").ElectronApplication }).electronApp.evaluate(({ dialog }, folder) => {
      (dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, TARGET);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);

    const openViewer = async (t: Truth): Promise<Page> => {
      await page.getByTestId("search-patientid-input").fill(t.patientId);
      await page.getByTestId("search-allperiod-chip").click();
      await page.waitForTimeout(1500); // 自動検索の 2 回目が済むのを待つ
      await page.locator(`[data-testid="study-row-${t.studyUid}"]`).click();
      await page.locator(`[data-testid="series-row-${t.seriesUid}"]`).click();
      const viewer = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
      await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
      await viewer.waitForTimeout(1_500);
      return viewer;
    };
    const closeViewer = async (viewer: Page) => {
      await viewer.close({ runBeforeUnload: true });
      await sleep(2_000);
    };

    console.log(`\n[1] ビューアを ${HOLD_MS / 1000} 秒開いてから閉じる（登録の出し直しをまたぐ）`);
    check(same(await reasonsOf(openStudy), []), "開く前は保護の理由が無い");
    let viewer = await openViewer(openStudy);
    await sleep(HOLD_MS);
    check(same(await reasonsOf(openStudy), ["inUse"]), "開いている間は使用中");
    await closeViewer(viewer);
    const after = await reasonsOf(openStudy);
    check(same(after, []), "閉じると使用中が外れる", after);

    const openBulk = async () => {
      await page.getByTestId("mainscreen-menu-system").click();
      await page.getByTestId("menu-item-dbadmin").click();
      await page.getByTestId("dbadmin-tab-bulk").click();
      await page.getByTestId("dbadmin-bulk").waitFor({ state: "visible", timeout: 10_000 });
    };
    const closeBulkDb = async () => {
      await page.getByTestId("dialog-close-button").first().click();
      await page.getByTestId("dbadmin-dialog").waitFor({ state: "hidden", timeout: 5_000 });
    };
    const showAll = async () => {
      await page.getByTestId("bulk-search-all").click();
      await page.getByTestId("bulk-count").waitFor({ state: "visible", timeout: 20_000 });
    };
    /** 文の中の数を、現れる順に取り出す。 */
    const numbers = async (testId: string) => ((await page.getByTestId(testId).innerText()).match(/\d+/g) ?? []).map(Number);
    const waitResult = async () => page.getByTestId("bulk-result").waitFor({ state: "visible", timeout: 180_000 });
    const runTransfer = async () => {
      await page.getByTestId("db-target-pick").click();
      await page.waitForFunction(() => !(document.querySelector('[data-testid="bulk-run"]') as HTMLButtonElement | null)?.disabled, null, { timeout: 10_000 });
    };

    console.log("\n[2] 全件選択は全部の頁に効く");
    viewer = await openViewer(openStudy);
    await openBulk();
    await page.getByTestId("bulk-search-patientId").fill(lockedStudy.patientId);
    await page.getByTestId("bulk-search-submit").click();
    await page.getByTestId(`bulk-check-${lockedStudy.studyUid}`).check();
    await page.getByTestId("bulk-lock").click();
    await page.getByTestId("bulk-locked-mark").waitFor({ state: "visible", timeout: 10_000 });
    check((await page.getByTestId("bulk-locked-mark").count()) === 1, "1 件をロックした");
    await showAll();
    const rowCount = await page.locator('[data-testid^="bulk-row-"]').count();
    check(rowCount === 100, "表に出ているのは 1 頁分の 100 件", rowCount);
    await page.getByTestId("bulk-select-all").check();
    const counted = await numbers("bulk-count"); // "Selected 105 of 105" / "検索結果 105 件のうち 105 件を選択"
    check(counted.length === 2 && counted[0] === N && counted[1] === N && (await api()).length === N, `選択も結果も ${N} 件（API と一致）`, counted);
    await shot(page, "01-selected-all");

    console.log("\n[3] 削除の確認: ロック中と開いている検査は必ず除く");
    await page.getByTestId("bulk-delete").click();
    await page.getByTestId("bulk-forced").waitFor({ state: "visible", timeout: 20_000 });
    const sum = await numbers("bulk-summary");
    check(sum[0] === N && sum[1] === N - 2, `選択 ${N}・処理 ${N - 2}`, sum);
    const forced = await page.getByTestId("bulk-forced").innerText();
    check(forced.includes("SYNTH001") && forced.includes("SYNTH002") && !forced.includes("SYNTH003"), "除く 2 件の名前が出る", forced);
    await shot(page, "02-delete-confirm");
    await page.getByTestId("bulk-close").click();
    check((await api()).length === N, "キャンセルでは何も消えない");

    console.log("\n[4] コピー（ロック中・開いている検査も運ぶ）");
    await page.getByTestId("bulk-copy").click();
    await page.getByTestId("bulk-summary").waitFor({ state: "visible", timeout: 20_000 });
    const copySum = await numbers("bulk-summary");
    check(copySum[1] === N, `コピーは ${N} 件すべて`, copySum);
    await runTransfer();
    await page.getByTestId("bulk-run").click();
    await waitResult();
    await shot(page, "03-copy-result");
    let pk = packages();
    check(pk.length === 1 && pk[0].studyUids.length === N && pk[0].files.length === N, "荷物 1 つに全検査", pk.map((p) => [p.mode, p.studyUids.length, p.files.length]));
    check((await api()).length === N && filesOnDisk(DESKTOP_RUN_DATA_DIR, sops) === N, "移し元は変わらない");
    await page.getByTestId("bulk-close").click();

    console.log("\n[5] 移動（ロック中・開いている検査は元に残る）");
    await page.getByTestId("bulk-select-all").check();
    await page.getByTestId("bulk-move").click();
    await page.getByTestId("bulk-forced").waitFor({ state: "visible", timeout: 20_000 });
    await runTransfer();
    await shot(page, "04-move-confirm");
    await page.getByTestId("bulk-run").click();
    await waitResult();
    await shot(page, "05-move-result");
    check(same(await api(), uidsOf(lockedStudy, openStudy)), "残るのは 2 件だけ", await api());
    check(filesOnDisk(DESKTOP_RUN_DATA_DIR, sops) === 2, "移し元のファイルも 2 枚", filesOnDisk(DESKTOP_RUN_DATA_DIR, sops));
    pk = packages();
    const moved = pk.find((p) => p.mode === "move");
    check(pk.length === 2 && moved?.studyUids.length === N - 2, `移動の荷物は ${N - 2} 件`, pk.map((p) => [p.mode, p.studyUids.length]));
    await page.getByTestId("bulk-close").click();

    console.log("\n[6] ビューアを閉じて削除（ロック中の 1 件だけ残る）");
    await closeViewer(viewer);
    await showAll();
    await page.getByTestId("bulk-select-all").check();
    await page.getByTestId("bulk-delete").click();
    await page.getByTestId("bulk-summary").waitFor({ state: "visible", timeout: 20_000 });
    const lastSum = await numbers("bulk-summary");
    check(lastSum[0] === 2 && lastSum[1] === 1, "閉じた検査は削除できるようになる（選択 2・処理 1）", lastSum);
    await page.getByTestId("bulk-run").click();
    await waitResult();
    await shot(page, "06-delete-result");
    check(same(await api(), uidsOf(lockedStudy)) && filesOnDisk(DESKTOP_RUN_DATA_DIR, sops) === 1, "ロック中の 1 件だけ残る");
    await page.getByTestId("bulk-close").click();
    await closeBulkDb();

    console.log("\n[7] メイン画面の一覧の削除も、ロック中は削除できない");
    await page.getByTestId("search-patientid-input").fill(lockedStudy.patientId);
    await page.getByTestId("search-allperiod-chip").click();
    await page.waitForTimeout(1500);
    await page.getByTestId(`study-check-${lockedStudy.studyUid}`).check();
    await page.getByTestId("study-delete").click();
    await page.getByTestId("bulk-forced").waitFor({ state: "visible", timeout: 20_000 });
    check(await page.getByTestId("bulk-run").isDisabled(), "実行できない");
    await shot(page, "07-mainlist-locked");
    await page.getByTestId("bulk-close").click();
    check(same(await api(), uidsOf(lockedStudy)), "残っている");

    const size = await page.evaluate(() => [window.innerWidth, window.innerHeight, window.devicePixelRatio]);
    console.log("window", size);
  } finally {
    await driver.stop();
  }

  console.log("\n[8] 移し先の DB を開くと取り込まれる");
  const dest = await openDestination();
  check(dest.length === N && same(dest.sort(), truth.map((t) => t.studyUid).sort()), `移し先に ${N} 検査（重なる分は 1 つ）`, dest.length);
  summary();
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
