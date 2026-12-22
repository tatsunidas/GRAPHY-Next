/*
 * 3D の時相バーの［MP4 に書き出し］の結果（成功・ffmpeg 無し）が、3D の窓のバーに出ることの実アプリ検査（Electron・実際の backend）。
 *
 * 実行（FF=none: ffmpeg が無い環境 / FF=real: GRAPHY_FFMPEG に実在の ffmpeg を渡す）:
 *   cd automator && python3 -I scripts/make-phase-register-phantom.py <フォルダ> &&
 *   FF=none  GRAPHY_FFMPEG=/no/such/ffmpeg GRAPHY_AUTOMATOR_HTTP_PORT=19790 GRAPHY_AUTOMATOR_SCP_PORT=19791 GRAPHY_AUTOMATOR_VITE_PORT=19793 \
 *     timeout 900 xvfb-run -a npx tsx src/spike/phaseExportMsgCheck.ts <フォルダ>/al
 *   FF=real  GRAPHY_FFMPEG=<ffmpeg の実行ファイル> …同上
 * データ: al/ の 3 時相（位置が揃っている）。メイン画面で 3 本チェック → 3D → ［▶］で先読み → ［MP4 に書き出し］。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "phase-export-msg");
const DATA = process.argv[2];
if (!DATA) throw new Error("使い方はファイル先頭を参照");
const FF = process.env.FF ?? "none";
const { check, summary } = createChecker();

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const make = () => new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${userData}`] });
  let d = make();
  try { await d.start(); } catch (e) { console.log(`  （起動に失敗したのでやり直す: ${String(e).split("\n")[0]}）`); await d.stop(); d = make(); await d.start(); }
  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [DATA]);
    const main = d.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.waitForTimeout(2000);
    const later = main.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja'); localStorage.setItem('graphy.update.skipVersion', '0.6.2')");
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(main, createStepRecorder());
    await main.locator('[data-testid^="series-row-"]').first().waitFor({ state: "visible", timeout: 20_000 });
    const uidOfNo = async (no: number): Promise<string> => {
      const rows = main.locator('[data-testid^="series-row-"]');
      const n = await rows.count();
      for (let i = 0; i < n; i++) {
        const txt = ((await rows.nth(i).locator("td").nth(1).textContent()) ?? "").trim();
        if (txt === String(no)) return ((await rows.nth(i).getAttribute("data-testid")) ?? "").replace("series-row-", "");
      }
      throw new Error(`シリーズ #${no} が一覧に無い`);
    };
    for (const no of [41, 42, 43]) await main.getByTestId(`series-check-${await uidOfNo(no)}`).check();
    await main.getByTestId("viewer3d-toolbar-button").click();
    const dlg = main.getByTestId("open-concat-dialog");
    await dlg.waitFor({ state: "visible", timeout: 20_000 });
    await dlg.getByTestId("open-concat-status").waitFor({ state: "visible", timeout: 60_000 });
    const mp4 = path.join(OUT, `export-${FF}.mp4`);
    fs.rmSync(mp4, { force: true });
    await d.app.evaluate(({ dialog }, p0) => {
      (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: p0 });
    }, mp4);
    const v3d = await d.waitForNewPage(() => dlg.getByTestId("open-concat-confirm").click(), (u) => u.includes("#viewer3d"));
    await v3d.getByTestId("viewer3d-phase-bar").waitFor({ state: "visible", timeout: 120_000 });
    await v3d.waitForTimeout(2500);
    await v3d.getByTestId("viewer3d-phase-next").click();
    await v3d.waitForFunction(() => document.querySelector('[data-testid="viewer3d-phase-pos"]')?.getAttribute("data-index") === "1", undefined, { timeout: 60_000 });
    await v3d.waitForFunction(() => !document.querySelector('[data-testid="viewer3d-phase-loading"]'), undefined, { timeout: 120_000 });
    check((await v3d.getByTestId("viewer3d-phase-export-msg").count()) === 0, "書き出す前は結果の表示が無い");
    await v3d.getByTestId("viewer3d-phase-export").click();
    const msg = v3d.getByTestId("viewer3d-phase-export-msg");
    await msg.waitFor({ state: "visible", timeout: 180_000 });
    const kind = await msg.getAttribute("data-kind");
    const text = (await msg.textContent()) ?? "";
    console.log(`  結果の表示: kind=${kind} text=${text}`);
    await v3d.screenshot({ path: path.join(OUT, `msg-${FF}.png`) });
    if (FF === "none") {
      check(kind === "needs-ffmpeg", "ffmpeg 無し: 「ffmpeg が見つかりません」の案内がバーに出る", kind);
      check(text.includes("ffmpeg") && text.includes("make ffmpeg"), "ffmpeg 無し: 次の一手（入れ直し・make ffmpeg）が書かれている", text);
      check(!fs.existsSync(mp4), "ffmpeg 無し: ファイルは作られない");
      await v3d.waitForTimeout(5000);
      check((await msg.count()) === 1, "ffmpeg 無し: 失敗の表示は 5 秒後も残る（閉じるまで）");
      await v3d.getByTestId("viewer3d-phase-export-msg-close").click();
      check((await msg.count()) === 0, "ffmpeg 無し: ×で閉じられる");
    } else {
      check(kind === "done", "ffmpeg 有り: 書き出しの完了がバーに出る", kind);
      for (let i = 0; i < 100 && !fs.existsSync(mp4); i++) await new Promise((r) => setTimeout(r, 100));
      check(fs.existsSync(mp4) && fs.statSync(mp4).size > 1000, "ffmpeg 有り: MP4 が保存された", fs.existsSync(mp4) ? fs.statSync(mp4).size : "無い");
      const ff = process.env.GRAPHY_FFMPEG!;
      const probe = spawnSync(ff, ["-hide_banner", "-i", mp4, "-map", "0:v:0", "-c", "copy", "-f", "null", "-"], { encoding: "utf8" }).stderr ?? "";
      const fm = [...probe.matchAll(/frame=\s*(\d+)/g)].map((x) => Number(x[1])).pop();
      check(fm === 3, "ffmpeg 有り: MP4 のコマ数が時相数（3）と一致", fm);
      await v3d.waitForTimeout(4600);
      check((await msg.count()) === 0, "ffmpeg 有り: 完了の表示は数秒で消える");
    }
  } finally {
    await d.stop();
  }
  const failed = summary();
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
