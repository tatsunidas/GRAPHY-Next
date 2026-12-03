/*
 * GPU プロセスが落ちたあと、3D Viewer の［再試行］で WebGL が戻るか（再起動せずに復旧できるか）の実アプリ検査。
 *
 * 低スペック PC で 3D 表示中に操作を重ねて GPU のエラーになると、3D Viewer を開き直しても戻らず再起動まで直らなかった（利用者報告）。
 * Chromium は GPU プロセスの異常が重なるとその origin の WebGL を再起動まで止める。`app.disableDomainBlockingFor3DAPIs()` がそれを止める。
 *
 * 手順: 合成 CT を取り込み → 3D Viewer を開く → 主プロセスから GPU プロセスを落とす（chrome://gpucrash を GPU_CRASHES 回）→
 *       ［再試行］（無ければ 3D を開き直す）→ 新しい canvas で WebGL2 が取れ、3D の操作が出る。
 * 負例: desktop/main.js の該当 1 行を一時的に外した版（NEGATIVE=1 は表示とチェックの向きだけ変える。外すのは実行する人）で、戻らないこと。
 *
 * 実行:  cd automator && [NEGATIVE=1] [GPU_CRASHES=4] GRAPHY_AUTOMATOR_HTTP_PORT=.. _SCP_PORT=.. _VITE_PORT=.. npx tsx src/spike/gpuRecoveryCheck.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "gpu-recovery");
const NEGATIVE = process.env.NEGATIVE === "1";
const CRASHES = Number(process.env.GPU_CRASHES ?? 4);
const failures: string[] = [];
let passed = 0;
const check = (c: boolean, l: string, d?: unknown) => { if (c) { passed++; console.log(`  [ok  ] ${l}`); } else { failures.push(l); console.log(`  [FAIL] ${l}${d === undefined ? "" : " — " + JSON.stringify(d)}`); } };

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "gpu-rec-"));
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), path.join(work, "ct"), "--spheres", JSON.stringify([{ c: [0, 0, 0], r: 20 }])], { stdio: "inherit" });
  console.log(`モード: ${NEGATIVE ? "負例（domain blocking を外さない）" : "正例（外す）"} / GPU を ${CRASHES} 回落とす`);
  const driver = new DesktopDriver();
  await driver.start();
  try {
    const page = driver.page;
    await resetDb(driver.ports.http);
    await page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await importPaths(driver.ports.http, [path.join(work, "ct")]);
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(page, createStepRecorder());
    const v3d = await driver.waitForNewPage(() => page.locator('button[title="3D Viewer"]').click(), (url) => url.includes("viewer3d"));
    await v3d.locator('[data-testid="viewer3d-mode-mip"]').waitFor({ timeout: 120_000 });
    await v3d.waitForTimeout(2000);
    const webgl = () => v3d.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
    check(await webgl(), "（前提）3D が開き、WebGL2 が取れる");
    await v3d.screenshot({ path: path.join(OUT_DIR, `${NEGATIVE ? "neg" : "pos"}-0-before.png`) });

    // GPU プロセスを落とす。落ちたことは GPU プロセスの pid の変化で確かめる。
    const gpuPid = () => driver.app.evaluate(({ app }) => app.getAppMetrics().find((m: { type: string }) => m.type === "GPU")?.pid ?? null);
    for (let i = 0; i < CRASHES; i++) {
      const before = await gpuPid();
      await driver.app.evaluate(({ BrowserWindow }) => {
        const w = new BrowserWindow({ show: false });
        void w.loadURL("chrome://gpucrash");
        setTimeout(() => { try { w.destroy(); } catch { /* ignore */ } }, 3000);
      });
      await v3d.waitForTimeout(4500);
      const after = await gpuPid();
      console.log(`  GPU 落とし ${i + 1}/${CRASHES}: pid ${before} → ${after}`);
      check(before !== null && after !== before, `GPU プロセスが落ちて作り直された（${i + 1} 回目）`, { before, after });
    }
    await v3d.screenshot({ path: path.join(OUT_DIR, `${NEGATIVE ? "neg" : "pos"}-1-after-crash.png`) });
    const retry = v3d.locator('[data-testid="viewer3d-retry"]');
    const sawError = await retry.isVisible().catch(() => false);
    console.log(`  glLost の案内と［再試行］: ${sawError ? "出た" : "出ていない（3D が落ちなかった）"}`);
    if (sawError) await retry.click();
    await v3d.waitForTimeout(5000);
    const ok = await webgl();
    await v3d.screenshot({ path: path.join(OUT_DIR, `${NEGATIVE ? "neg" : "pos"}-2-after-retry.png`) });
    const modeBtn = await v3d.locator('[data-testid="viewer3d-mode-mip"]').isVisible().catch(() => false);
    if (NEGATIVE) check(!ok, "（負例）domain blocking を外さないと、再試行しても WebGL2 が取れない", { ok, modeBtn });
    else {
      check(ok, "GPU を落としたあと、再試行で WebGL2 が取れる");
      check(modeBtn, "3D の操作（モードボタン）が出ている");
    }
  } finally {
    await driver.stop();
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  if (failures.length) { console.log(failures.join("\n")); process.exitCode = 1; }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
