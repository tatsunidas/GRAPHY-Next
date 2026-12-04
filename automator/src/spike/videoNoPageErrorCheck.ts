/*
 * 動画の系列を開いても、画面（メイン窓・2D ビューア）に未捕捉エラーが出ないことを実アプリで確かめるスパイク。
 *
 * 背景（v0.8.0 の配布物スモークが全 OS で落ちた）: 2D の断面の向きの切り替え（#837）などが、動画の最初のインスタンスを
 * 「画像」として読み込もうとし、復号できずに Cornerstone の内部で未捕捉の拒否（`{ error, dataSet }`。pageerror の本文は空か "Object"）が出た。
 * 開発版でも出る（配布物だけの問題ではない）。画像として表示しない系列（動画・SR）は画像として読まない。
 *
 * 実行（専用ポート。表示の無い環境では xvfb-run）:
 *   cd automator
 *   GRAPHY_FFMPEG=<ffmpeg の実行ファイル> GRAPHY_AUTOMATOR_HTTP_PORT=18390 GRAPHY_AUTOMATOR_SCP_PORT=18391 GRAPHY_AUTOMATOR_VITE_PORT=18393 \
 *     xvfb-run -a -s "-screen 0 1920x1200x24" timeout 300 npx tsx src/spike/videoNoPageErrorCheck.ts
 * 検査用の動画は、ffmpeg で合成する（リポジトリには入れない）。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importNonDicomPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "video-no-pageerror");
const problems: string[] = [];
let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
    failures.push(label);
  }
}

async function main(): Promise<void> {
  const ffmpeg = process.env.GRAPHY_FFMPEG;
  if (!ffmpeg || !fs.existsSync(ffmpeg)) {
    console.log("  [未達] GRAPHY_FFMPEG（ffmpeg の実行ファイル）が無い。動画を合成できない");
    return;
  }
  fs.mkdirSync(OUT, { recursive: true });
  const mp4 = path.join(OUT, "ramp-h264.mp4");
  execFileSync(ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=320x240:r=15:d=3", "-vf", "geq=lum='clip(20 + (X/W)*100 + T*60, 0, 255)':cb=128:cr=128,format=yuv420p", "-c:v", "libx264", "-profile:v", "high", "-g", "1", "-pix_fmt", "yuv420p", mp4], { stdio: "inherit", timeout: 120_000 });
  const driver = new DesktopDriver();
  await driver.start();
  try {
    await resetDb(driver.ports.http);
    await importNonDicomPaths(driver.ports.http, [mp4], { patientId: "VIDCHK", patientName: "VIDCHK^H264", seriesDescription: "h264 mp4" });
    const main = driver.page;
    const hook = (p: Page, tag: string) => {
      p.on("pageerror", (e) => problems.push(`[${tag}] pageerror: ${String(e?.message ?? e)}`));
    };
    hook(main, "window");
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.getByTestId("search-allperiod-chip").click().catch(() => undefined);
    await main.waitForTimeout(1500);
    await selectFirstStudy(main, createStepRecorder());
    await main.locator('[data-testid^="series-row-"]').first().click();
    await main.waitForTimeout(4000); // メイン窓のプレビューで動画の系列を開く
    const v = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
    hook(v, "viewer");
    await v.waitForTimeout(8000);
    check(problems.length === 0, "動画の系列をメイン窓のプレビューと 2D ビューアで開いても、未捕捉エラーが出ない", problems);
  } finally {
    try {
      await resetDb(driver.ports.http);
    } catch {
      /* 後片付けの失敗は結果に含めない */
    }
    await driver.stop();
  }
}

main()
  .catch((e) => {
    console.log(`  [FAIL] 例外: ${String(e?.stack ?? e).slice(0, 600)}`);
    failures.push("例外");
  })
  .finally(() => {
    console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
    process.exit(failures.length ? 1 : 0);
  });
