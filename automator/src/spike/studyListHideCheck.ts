/*
 * 検査一覧の「非表示・表示に戻す・削除」の実アプリ検査。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19710 GRAPHY_AUTOMATOR_SCP_PORT=19711 GRAPHY_AUTOMATOR_VITE_PORT=19713 \
 *          timeout 400 npx tsx src/spike/studyListHideCheck.ts
 *        （合成 CT の生成に pydicom・numpy のある python3 が要る。backend の jar が要る）
 *
 * 合成の 3 検査を取り込み、2 件を非表示 → 切り替えで印付きで出る → 1 件を表示に戻す → 1 件を削除。
 * 件数は画面の行と /api/studies の両方で突き合わせ、削除は画像ファイルが消えたことも見る。
 * 画面はスクリーンショットを .results/study-list-hide に残す（目視用）。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "study-list-hide");
const { check, summary } = createChecker();

interface Truth { studyUid: string; patientName: string; sops: string[] }

function synth(): { dir: string; truth: Truth[] } {
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "retentionSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  return { dir, truth: JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth[] };
}

/** DB フォルダの下で、ファイル名に SOP UID を含むものの数。 */
function filesOnDisk(sops: string[]): number {
  let n = 0;
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (sops.some((s) => e.name.includes(s))) n++;
    }
  };
  if (fs.existsSync(DESKTOP_RUN_DATA_DIR)) walk(DESKTOP_RUN_DATA_DIR);
  return n;
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { dir, truth } = synth();
  const [a, b, c] = truth;
  const driver = new DesktopDriver();
  const base = `http://127.0.0.1:${driver.ports.http}`;
  const api = async (query = ""): Promise<string[]> =>
    ((await (await fetch(`${base}/api/studies${query}`)).json()) as { studyInstanceUid: string }[])
      .map((s) => s.studyInstanceUid).sort();
  const sorted = (...t: Truth[]) => t.map((x) => x.studyUid).sort();
  const same = (x: string[], y: string[]) => JSON.stringify(x) === JSON.stringify(y);
  const shot = async (page: Page, name: string) => {
    await page.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
  };

  try {
    await driver.start();
    const page = driver.page;
    // 削除の確認はアプリ内の窓。ここで拾うのは検索条件なしの確認（window.confirm）だけ。
    page.on("dialog", (d) => void d.accept());
    await resetDb(driver.ports.http);
    for (const [i] of truth.entries()) {
      const imp = await importPaths(driver.ports.http, [path.join(dir, `s${i + 1}`)]);
      check(imp.imported === 4, `合成 CT ${i + 1} を 4 枚取り込めた`, imp);
    }
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);

    const rows = async (): Promise<string[]> =>
      (await page.locator('[data-testid^="study-row-"]').evaluateAll((els) =>
        els.map((e) => e.getAttribute("data-testid")!.slice("study-row-".length)))).sort();
    const waitRows = async (expected: string[], label: string) => {
      const end = Date.now() + 10_000;
      let got = await rows();
      while (!same(got, expected) && Date.now() < end) {
        await page.waitForTimeout(200);
        got = await rows();
      }
      check(same(got, expected), label, { got, expected });
    };
    // 切り替えの横の件数は、文の中の位置で取り出して、別の経路（API）と突き合わせる。
    const hiddenTotal = async (expected: number, label: string) => {
      const text = await page.getByTestId("study-show-hidden").locator("..").innerText();
      const shown = Number(/（全体で (\d+) 件）|\((\d+) in total\)/.exec(text)?.slice(1).find(Boolean));
      const stored = ((await (await fetch(`${base}/api/dbadmin/hidden`)).json()) as string[]).length;
      check(shown === expected && stored === expected, label, { text, shown, stored, expected });
    };
    const checkBox = (t: Truth) => page.getByTestId(`study-check-${t.studyUid}`);

    // 「全期間」はその場で検索し、条件の変化を追う自動検索（250ms 後）ももう一度走る。
    // 一覧の読み直しはチェックを外すので、落ち着いてから操作する。
    const search = async () => {
      await page.getByTestId("search-patientid-input").fill("RETSYN");
      await page.getByTestId("search-allperiod-chip").click();
      await page.waitForTimeout(1500);
    };
    await search();
    await waitRows(sorted(a, b, c), "開始時は 3 件が一覧に出る");
    check((await page.getByTestId("study-actions-bar").count()) === 0, "何も選んでいないと操作のボタンは出ない");
    check(filesOnDisk(a.sops) === 4 && filesOnDisk(b.sops) === 4 && filesOnDisk(c.sops) === 4, "3 検査の画像ファイルがある");

    console.log("\n[1] 2 件を非表示");
    await checkBox(a).check();
    await checkBox(b).check();
    check((await checkBox(a).isChecked()) && (await checkBox(b).isChecked()), "2 件にチェックが付いている");
    await shot(page, "01-selected");
    await page.getByTestId("study-hide").click();
    await waitRows(sorted(c), "非表示の 2 件が一覧から消える");
    check(same(await api("?excludeHidden=true"), sorted(c)), "API（非表示を外す）も 1 件");
    check(same(await api(), sorted(a, b, c)), "引数なしの API には 3 件とも残る");
    check(filesOnDisk(a.sops) === 4 && filesOnDisk(b.sops) === 4, "非表示では画像ファイルは消えない");
    await hiddenTotal(2, "切り替えの件数は 2（API と一致）");
    await shot(page, "02-hidden");

    console.log("\n[2] 非表示も表示 → 1 件を表示に戻す");
    await page.getByTestId("study-show-hidden").check();
    await waitRows(sorted(a, b, c), "切り替えで 3 件が出る");
    check((await page.getByTestId("study-hidden-badge").count()) === 2, "「非表示」の印が 2 件に付く");
    await shot(page, "03-show-hidden");
    await checkBox(a).check();
    await page.getByTestId("study-unhide").click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="study-hidden-badge"]').length === 1, null, { timeout: 10_000 });
    await page.getByTestId("study-show-hidden").uncheck();
    await waitRows(sorted(a, c), "戻した検査は、切り替えを切っても出る");
    await hiddenTotal(1, "1 件戻すと件数は 1");

    console.log("\n[3] 再読み込み後も非表示のまま");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await search();
    await waitRows(sorted(a, c), "再読み込み後の一覧も 2 件");
    check(!(await page.getByTestId("study-show-hidden").isChecked()), "切り替えは「出さない」に戻る");

    console.log("\n[4] 削除（取り消し → 確定）");
    await checkBox(a).check();
    await page.getByTestId("study-delete").click();
    const dlg = page.getByTestId("study-delete-dialog");
    await dlg.waitFor({ state: "visible", timeout: 10_000 });
    const msg = await page.getByTestId("study-delete-message").innerText();
    check(/検査 1 件を削除|\(1\)/.test(msg), "確認の窓の件数は 1", msg);
    const body = await dlg.innerText();
    check(body.includes("RETENTION") && body.includes("SYNTH1") && !body.includes("SYNTH3"), "対象の名前だけが出る", body);
    await shot(page, "04-confirm");
    await page.getByTestId("study-delete-cancel").click();
    check(same(await api(), sorted(a, b, c)) && filesOnDisk(a.sops) === 4, "取り消しでは何も消えない");
    await page.getByTestId("study-delete").click();
    await page.getByTestId("study-delete-confirm").click();
    await waitRows(sorted(c), "削除した検査が一覧から消える");
    check(same(await api(), sorted(b, c)), "API からも消える（非表示の 1 件は残る）");
    check(filesOnDisk(a.sops) === 0 && filesOnDisk(b.sops) === 4 && filesOnDisk(c.sops) === 4,
      "削除した検査の画像ファイルだけが消える", [filesOnDisk(a.sops), filesOnDisk(b.sops), filesOnDisk(c.sops)]);
    const result = await page.getByTestId("study-actions-result").innerText();
    check(/^1 件を削除しました|^Deleted studies: 1$/.test(result.trim()), "結果の件数は 1", result);
    await hiddenTotal(1, "削除のあとも非表示は 1 件");
    await shot(page, "05-deleted");

    console.log("\n[5] 削除のあと、検索欄に入力できる");
    await page.getByTestId("search-patientid-input").fill("RETSYN3");
    check((await page.getByTestId("search-patientid-input").inputValue()) === "RETSYN3", "入力が効く");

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
