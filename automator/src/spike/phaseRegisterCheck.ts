/*
 * 3D の時相の位置合わせ（位置の情報が先頭の時相と違う時相だけ）の実アプリ検査（Electron・実際の backend・合成データ）。
 *
 * 実行:  cd automator && python3 -I scripts/make-phase-register-phantom.py <フォルダ> &&
 *        GRAPHY_AUTOMATOR_HTTP_PORT=19790 GRAPHY_AUTOMATOR_SCP_PORT=19791 GRAPHY_AUTOMATOR_VITE_PORT=19793 \
 *          timeout 900 xvfb-run -a npx tsx src/spike/phaseRegisterCheck.ts <フォルダ>
 *
 * ケース（それぞれ DB を空にして取り込み、メイン画面の行頭チェック → ツールバーの 3D → ダイアログ → 開く。選択欄は既定のまま）:
 *   sh: #31・#32・#33。#32 だけ位置を (3, -2, 0) mm ずらしてある（画素は同じ）→ 注意文が出る。次の時相へ進むと位置合わせが走り、
 *       採用され（移動量 3.61 mm ± 0.5）、再サンプル後の #32 の画素が先頭の時相の画素とほぼ一致する（相関 > 0.97）。
 *       走ったのは #32 の 1 時相だけ（#33 は位置が揃っているので通らない）。
 *   al: #41〜#43（位置が全部同じ）→ 注意文が出ず、時相を全部めくっても位置合わせは走らない（負例: 走らないことを確かめる）。
 *   un: #51・#52（#52 は画素が無関係で位置が違う）→ 位置合わせは走るが採用されない（負例: 採用 0）。
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "phase-register");
const PHANTOM = process.argv[2];
if (!PHANTOM) throw new Error("使い方はファイル先頭を参照");
const { check, summary } = createChecker();

const v3dPages = (d: DesktopDriver) => d.app.windows().filter((w) => w.url().includes("#viewer3d") && !w.isClosed());
async function closeV3d(d: DesktopDriver): Promise<void> {
  for (const w of v3dPages(d)) await w.close().catch(() => undefined);
  await new Promise((r) => setTimeout(r, 500));
}
const pos = async (p: Page) => Number(await p.getByTestId("viewer3d-phase-pos").getAttribute("data-index"));

/** 表示中のボリュームの画素を window に控える（比較用）。 */
const snapshot = (p: Page, key: string) =>
  p.evaluate(`(function(){ var v = window.__graphyDebug.getViewer3dVolume(); if (!v) return 0; window.${key} = Float32Array.from(v.data); return v.data.length; })()`) as Promise<number>;
/** 控えた画素と、いま表示中の画素の相関。 */
const corrWith = (p: Page, key: string) =>
  p.evaluate(`(function(){ var v = window.__graphyDebug.getViewer3dVolume(); var a = window.${key}; if (!v || !a) return null; var b = v.data, n = a.length, ma = 0, mb = 0, i;
    for (i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n; var s = 0, va = 0, vb = 0;
    for (i = 0; i < n; i++) { var x = a[i] - ma, y = b[i] - mb; s += x * y; va += x * x; vb += y * y; }
    return s / Math.sqrt(va * vb); })()`) as Promise<number | null>;

async function runCase(d: DesktopDriver, name: string, dir: string, nos: number[], expect: { note: boolean; registered: number; applied: number; match: boolean }): Promise<void> {
  console.log(`\n[${name}]`);
  await resetDb(d.ports.http);
  await importPaths(d.ports.http, [path.join(PHANTOM, dir)]);
  const main = d.page;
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
  for (const no of nos) await main.getByTestId(`series-check-${await uidOfNo(no)}`).check();
  await main.getByTestId("viewer3d-toolbar-button").click();
  const dlg = main.getByTestId("open-concat-dialog");
  await dlg.waitFor({ state: "visible", timeout: 20_000 });
  await dlg.getByTestId("open-concat-status").waitFor({ state: "visible", timeout: 30_000 });
  await main.waitForTimeout(1200);
  check((await dlg.getByTestId("open-concat-register-note").count()) === (expect.note ? 1 : 0), `${name}: 位置合わせの注意文が ${expect.note ? "出る" : "出ない"}`);
  check(!(await dlg.getByTestId("open-concat-confirm").isDisabled()), `${name}: ［3D で開く］が押せる`);
  await main.screenshot({ path: path.join(OUT, `${name}-dialog.png`) });
  const v3d = await d.waitForNewPage(() => dlg.getByTestId("open-concat-confirm").click(), (u) => u.includes("#viewer3d"));
  v3d.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log(`    [3D ${m.type()}] ${m.text().slice(0, 200)}`); });
  v3d.on("pageerror", (e) => console.log(`    [3D pageerror] ${String(e).slice(0, 300)}`));
  await v3d.getByTestId("viewer3d-phase-bar").waitFor({ state: "visible", timeout: 120_000 });
  await v3d.waitForTimeout(2500);
  check((await snapshot(v3d, "__d0")) === 32 * 32 * 32, `${name}: 先頭の時相の画素を控えた`);
  // 全時相をめくる（最初の操作で先読みが始まり、位置の情報が違う時相はここで位置合わせされる）
  for (let i = 1; i < nos.length; i++) {
    await v3d.getByTestId("viewer3d-phase-next").click();
    await v3d.waitForFunction((n) => document.querySelector('[data-testid="viewer3d-phase-pos"]')?.getAttribute("data-index") === String(n), i, { timeout: 240_000 });
    await v3d.waitForTimeout(1200);
    if (i === 1) {
      const c1 = await corrWith(v3d, "__d0");
      if (expect.match) check(c1 !== null && c1 > 0.97, `${name}: #${nos[1]} の画素が先頭の時相と一致（相関 > 0.97）`, c1);
      else check(c1 !== null && c1 < 0.5, `${name}: #${nos[1]} は別の内容のまま（相関 < 0.5。無理に合わせていない）`, c1);
      await v3d.screenshot({ path: path.join(OUT, `${name}-phase1.png`) });
    }
  }
  const reg = v3d.getByTestId("viewer3d-phase-registered");
  const cnt = await reg.count();
  if (cnt) console.log(`    結果: ${(await reg.getAttribute("title"))?.replace(/\n/g, " / ")}`);
  if (expect.registered === 0) {
    check(cnt === 0, `${name}: 位置合わせの結果の表示が出ない（走っていない）`, cnt);
  } else {
    check(cnt === 1, `${name}: 位置合わせの結果が出る`, cnt);
    check((await reg.getAttribute("data-count")) === String(expect.registered), `${name}: 位置合わせした時相は ${expect.registered} 本`, await reg.getAttribute("data-count"));
    check((await reg.getAttribute("data-applied")) === String(expect.applied), `${name}: 採用された時相は ${expect.applied} 本`, await reg.getAttribute("data-applied"));
    if (expect.applied > 0) {
      const mm = Number(await reg.getAttribute("data-shift-mm"));
      check(Math.abs(mm - 3.61) < 0.5, `${name}: 回復した移動量が真値 3.61 mm の ±0.5 mm（${mm} mm）`, mm);
    }
  }
  await v3d.screenshot({ path: path.join(OUT, `${name}-bar.png`) });
  await closeV3d(d);
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const make = () => new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${userData}`] });
  let d = make();
  try {
    await d.start();
  } catch (e) {
    console.log(`  （起動に失敗したのでやり直す: ${String(e).split("\n")[0]}）`);
    await d.stop();
    d = make();
    await d.start();
  }
  try {
    const main = d.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.waitForTimeout(2000);
    const later = main.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja'); localStorage.setItem('graphy.update.skipVersion', '0.6.2')");
    const only = process.env.CASES?.split(",");
    if (!only || only.includes("sh")) await runCase(d, "sh", "sh", [31, 32, 33], { note: true, registered: 1, applied: 1, match: true });
    if (!only || only.includes("al")) await runCase(d, "al", "al", [41, 42, 43], { note: false, registered: 0, applied: 0, match: true });
    if (!only || only.includes("un")) await runCase(d, "un", "un", [51, 52], { note: true, registered: 1, applied: 0, match: false });
  } finally {
    await d.stop();
  }
  const failed = summary();
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
