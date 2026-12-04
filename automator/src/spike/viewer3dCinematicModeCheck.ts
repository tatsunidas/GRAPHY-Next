/*
 * 3D の Cinematic mode ボタンが VR のときだけ出ること、On のままモードを切り替えたら Off になって
 * 選んだモードの表示に戻ることを実アプリで確かめるスパイク。
 *
 * 実行（専用ポート。表示の無い環境では xvfb-run を付ける）:
 *   cd automator
 *   GRAPHY_AUTOMATOR_HTTP_PORT=18390 GRAPHY_AUTOMATOR_SCP_PORT=18391 GRAPHY_AUTOMATOR_VITE_PORT=18393 \
 *     xvfb-run -a -s "-screen 0 1920x1200x24" timeout 400 npx tsx src/spike/viewer3dCinematicModeCheck.ts
 *
 * 見ること: VR でボタンが出る → On（ラベルが停止に変わり、パストレースのオーバーレイが出る）→ MIP へ切り替えると
 * ボタンもオーバーレイも消える → VR に戻るとボタンが出て状態は Off。MinIP・Ortho・Slab でもボタンが無い（負例）。
 * ソフトレンダリングではパストレースの描画自体が動かないことがあるので、ボタンの状態・オーバーレイの有無だけで判定する。
 */
import path from "node:path";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "cinematic-mode");
const failures: string[] = [];
let passed = 0;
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
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "tileSoloSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  const driver = new DesktopDriver();
  const recorder = createStepRecorder();
  await driver.start();
  try {
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, [dir]);
    const main = driver.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
    await selectFirstStudy(main, recorder);
    const row = main.locator('[data-testid^="series-row-"]', { hasText: "synthetic 1" }).first();
    await row.waitFor({ state: "visible", timeout: 15_000 });
    await row.click();
    await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    const v3d: Page = await driver.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
    v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${String(e).slice(0, 200)}`));
    await v3d.getByTestId("viewer3d-mode-slab").waitFor({ timeout: 180_000 });
    await v3d.waitForTimeout(6000);

    const btn = v3d.getByTestId("viewer3d-cinematic-toggle");
    const overlay = () => v3d.locator('[data-testid^="cine2"]').count();
    const label = async () => ((await btn.textContent().catch(() => null)) ?? "").trim();

    check((await btn.count()) === 1, "VR: Cinematic mode ボタンがある");
    const offLabel = await label();
    check(/On/.test(offLabel) || /オン/.test(offLabel), `VR（Off の状態）: ラベルは「On (β)」（${offLabel}）`);
    check((await overlay()) === 0, "Off のとき、パストレースのオーバーレイは無い");

    await btn.click();
    await v3d.waitForTimeout(1500);
    const onLabel = await label();
    check(onLabel !== offLabel && (/Off/.test(onLabel) || /オフ/.test(onLabel)), `On にすると、ラベルが停止（Off）に変わる（${onLabel}）`);
    check((await overlay()) > 0, "On のとき、パストレースのオーバーレイが出る");
    await v3d.screenshot({ path: path.join(OUT_DIR, "vr-cinematic-on.png") });

    // On のまま MIP へ: ボタンもオーバーレイも消える
    await v3d.getByTestId("viewer3d-mode-mip").click();
    await v3d.waitForTimeout(1500);
    check((await btn.count()) === 0, "MIP: Cinematic mode ボタンが無い");
    check((await overlay()) === 0, "On のままモードを切り替えると、パストレースのオーバーレイが消える（MIP の表示に戻る）");
    await v3d.screenshot({ path: path.join(OUT_DIR, "mip-after-cinematic.png") });
    for (const m of ["minip", "ortho", "slab"] as const) {
      await v3d.getByTestId(`viewer3d-mode-${m}`).click();
      await v3d.waitForTimeout(800);
      check((await btn.count()) === 0 && (await overlay()) === 0, `${m.toUpperCase()}: ボタンもオーバーレイも無い（負例）`);
    }
    // VR に戻る: ボタンが出て、状態は Off
    await v3d.getByTestId("viewer3d-mode-vr").click();
    await v3d.waitForTimeout(1200);
    check((await btn.count()) === 1 && (await label()) === offLabel, `VR に戻ると、ボタンが出て Off のまま（${await label()}）`);
    check((await overlay()) === 0, "VR に戻っても、パストレースは再開しない");
    // 再び On にできる
    await btn.click();
    await v3d.waitForTimeout(1200);
    check((await label()) === onLabel, "もう一度 On にできる");
    await btn.click();
    const size = await v3d.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio }));
    check(size.dpr === 1, "拡大率 1（撮影の大きさが想定どおり）", size);
  } finally {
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
