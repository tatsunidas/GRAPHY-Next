/*
 * 3D を「時相」として開く 3 つの入口の実アプリ検査（Electron・実際の backend・合成データ）。
 *
 * 実行:  cd automator && python3 -I scripts/make-time-concat-phantom.py <フォルダ> &&
 *        GRAPHY_AUTOMATOR_HTTP_PORT=19790 GRAPHY_AUTOMATOR_SCP_PORT=19791 GRAPHY_AUTOMATOR_VITE_PORT=19793 \
 *          timeout 900 xvfb-run -a npx tsx src/spike/phaseEntryCheck.ts <フォルダ>
 * 前提: frontend で `npm run build:mcp` 済み。
 *
 * データ: noc/ の 3 時相（シリーズ #11 #12 #13・取得時刻の昇順）。画素は 1 画像ごとに一様な値 1000*(phase+1)+z。
 * 入口ごとに、選択欄・方向・並びを触らず（既定のまま）開き、3D の時相バーが 3 時相で出て、ボリュームの値が
 * 先頭の時相（1000+z）になっていること、次の時相へ進むと 2000+z になることを見る。
 *   ② 2D の左一覧: 3 本をチェック → ［3D で開く（時相）］→ ダイアログ（方向の選択なし）→ ［3D で開く（時相）］
 *   ① 2D のタイル: 3 本をタイルに出し、Shift＋クリックで選択 → View ＞ 3D Viewer… → ダイアログ → 開く
 *   ③ メイン画面: シリーズ一覧の行頭で 3 本チェック → ツールバーの 3D → ダイアログ → 開く
 * 負例: 1 本だけ（②のボタン無効・①の 1 枚選択・③の 1 本チェック）は、ダイアログを出さず従来どおり 1 シリーズで開く（時相バー無し）。
 *       合わない組（#1 と #11＝チャンネル数が違う）は、理由を出して開けない（3D の窓は増えない）。
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "phase-entry");
const PHANTOM = process.argv[2];
if (!PHANTOM) throw new Error("使い方はファイル先頭を参照");
const { check, summary } = createChecker();
const pending: string[] = [];

/** 3D のボリュームの最小値（一様な画像 1000*(phase+1)+z の最小は 1000*(phase+1)）。 */
const minValue = (p: Page): Promise<number | null> =>
  p.evaluate(`(function(){ var v = window.__graphyDebug.getViewer3dVolume(); if (!v) return null; var d = v.data, m = Infinity; for (var i = 0; i < d.length; i++) if (d[i] < m) m = d[i]; return m; })()`) as Promise<number | null>;
const pos = async (p: Page) => {
  const el = p.getByTestId("viewer3d-phase-pos");
  return { index: Number(await el.getAttribute("data-index")), count: Number(await el.getAttribute("data-count")) };
};
const v3dPages = (d: DesktopDriver) => d.app.windows().filter((w) => w.url().includes("#viewer3d") && !w.isClosed());
async function closeV3d(d: DesktopDriver): Promise<void> {
  for (const w of v3dPages(d)) await w.close().catch(() => undefined);
  await new Promise((r) => setTimeout(r, 500));
}

/** 3D の窓が開き、時相バーが 3 時相で出て、先頭の時相の値・次の時相の値になる。 */
async function expectThreePhases(d: DesktopDriver, v3d: Page, label: string): Promise<void> {
  await v3d.getByTestId("viewer3d-phase-bar").waitFor({ state: "visible", timeout: 120_000 });
  await v3d.waitForTimeout(2500);
  let p = await pos(v3d);
  check(p.index === 0 && p.count === 3, `${label}: 時相バーが出て 1 / 3`, p);
  const m0 = await minValue(v3d);
  check(m0 === 1000, `${label}: ボリュームが先頭の時相（#11・最小 1000）`, m0);
  await v3d.getByTestId("viewer3d-phase-next").click();
  await v3d.waitForFunction(() => document.querySelector('[data-testid="viewer3d-phase-pos"]')?.getAttribute("data-index") === "1", undefined, { timeout: 60_000 });
  await v3d.waitForTimeout(800);
  const m1 = await minValue(v3d);
  check(m1 === 2000, `${label}: 次の時相でボリュームが #12（最小 2000）に変わる`, m1);
  await v3d.screenshot({ path: path.join(OUT, `${label.replace(/[①②③]\s*/, "e")}.png`) });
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
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [PHANTOM]);
    const main = d.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.waitForTimeout(2000);
    const later = main.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja'); localStorage.setItem('graphy.update.skipVersion', '0.6.2')");
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });

    // ───────── ③ メイン画面（先にやる。2D を開く前の状態）─────────
    console.log("\n[③] メイン画面のシリーズ一覧 → 3D");
    const { selectFirstStudy } = await import("../checklist/items/shared/helpers.js");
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
    const u11 = await uidOfNo(11), u12 = await uidOfNo(12), u13 = await uidOfNo(13), u1 = await uidOfNo(1);
    // 負例 1: 1 本だけチェック → ダイアログなしで従来どおり開く（時相バー無し）
    await main.getByTestId(`series-check-${u11}`).check();
    const single = await d.waitForNewPage(() => main.getByTestId("viewer3d-toolbar-button").click(), (u) => u.includes("#viewer3d"));
    check((await main.getByTestId("open-concat-dialog").count()) === 0, "③負例: 1 本だけのチェックではダイアログを出さない");
    await single.getByTestId("viewer3d-mode-mip").waitFor({ state: "visible", timeout: 120_000 });
    check((await single.getByTestId("viewer3d-phase-bar").count()) === 0, "③負例: 1 本だけでは時相バーが出ない（従来どおり）");
    await closeV3d(d);
    await main.getByTestId(`series-check-${u11}`).uncheck();
    // 既定のまま 3 本をチェック
    for (const u of [u11, u12, u13]) await main.getByTestId(`series-check-${u}`).check();
    const win0 = v3dPages(d).length;
    await main.getByTestId("viewer3d-toolbar-button").click();
    const dlg = main.getByTestId("open-concat-dialog");
    await dlg.waitFor({ state: "visible", timeout: 20_000 });
    await dlg.getByTestId("open-concat-status").waitFor({ state: "visible", timeout: 30_000 });
    check((await dlg.getByTestId("open-concat-axis").count()) === 0, "③: 方向の選択は出ない（時間に固定）");
    check(((await dlg.getByTestId("open-concat-confirm").textContent()) ?? "").includes("3D で開く（時相）"), "③: 確定ボタンは「3D で開く（時相）」");
    check((await dlg.getByTestId("open-concat-ok-time").count()) === 1, "③: 「時間方向に連結できます」が出る");
    await main.screenshot({ path: path.join(OUT, "main-dialog.png") });
    check(v3dPages(d).length === win0, "③: 確定する前は 3D の窓が増えない");
    const v3d3 = await d.waitForNewPage(() => dlg.getByTestId("open-concat-confirm").click(), (u) => u.includes("#viewer3d"));
    await expectThreePhases(d, v3d3, "③ メイン画面");
    await closeV3d(d);
    // 負例 2: 合わない組（#1 は 2 チャンネル、#11 は 1 チャンネル）
    for (const u of [u12, u13]) await main.getByTestId(`series-check-${u}`).uncheck();
    await main.getByTestId(`series-check-${u1}`).check();
    await main.getByTestId("viewer3d-toolbar-button").click();
    await dlg.waitFor({ state: "visible", timeout: 20_000 });
    await dlg.getByTestId("open-concat-status").waitFor({ state: "visible", timeout: 30_000 });
    await main.waitForTimeout(1500);
    const viol = await dlg.locator('[data-testid^="open-concat-violation-"]').count();
    check(viol >= 1, "③負例: 合わない組は理由が出る", viol);
    check(await dlg.getByTestId("open-concat-confirm").isDisabled(), "③負例: 合わない組は［3D で開く］が押せない");
    await main.screenshot({ path: path.join(OUT, "main-dialog-bad.png") });
    check(v3dPages(d).length === 0, "③負例: 合わない組では 3D の窓が増えない");
    await dlg.getByRole("button", { name: /^(キャンセル|Cancel)$/ }).click();
    await main.getByTestId(`series-check-${u1}`).uncheck();
    await main.getByTestId(`series-check-${u11}`).check().catch(() => undefined);
    await main.getByTestId(`series-check-${u11}`).uncheck().catch(() => undefined);

    // ───────── ② 2D の左一覧 ─────────
    console.log("\n[②] 2D の左一覧のチェック → 3D");
    await main.locator('[data-testid^="series-row-"]').first().click();
    const v = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    v.on("dialog", (dl) => void dl.accept());
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(2500);
    const panel = v.getByTestId("left-panel");
    const pickNo = async (no: number) => {
      const picks = panel.getByTestId("series-concat-pick");
      const n = await picks.count();
      for (let i = 0; i < n; i++) {
        const t = (await picks.nth(i).evaluate((e) => (e.nextElementSibling as HTMLElement | null)?.textContent ?? "")).trim();
        if (new RegExp(`^#${no}\\b`).test(t)) { await picks.nth(i).check(); await v.waitForTimeout(150); return; }
      }
      throw new Error(`#${no} が左パネルに無い`);
    };
    await pickNo(11);
    check(await panel.getByTestId("series-phases-open").isDisabled(), "②負例: 1 本だけでは［3D で開く（時相）］が押せない");
    await pickNo(12);
    await pickNo(13);
    check(!(await panel.getByTestId("series-phases-open").isDisabled()), "②: 3 本で［3D で開く（時相）］が押せる");
    await panel.getByTestId("series-phases-open").click();
    const dlg2 = v.getByTestId("open-concat-dialog");
    await dlg2.waitFor({ state: "visible", timeout: 20_000 });
    await dlg2.getByTestId("open-concat-status").waitFor({ state: "visible", timeout: 30_000 });
    check((await dlg2.getByTestId("open-concat-axis").count()) === 0, "②: 方向の選択は出ない");
    await v.screenshot({ path: path.join(OUT, "2d-left-dialog.png") });
    const v3d2 = await d.waitForNewPage(() => dlg2.getByTestId("open-concat-confirm").click(), (u) => u.includes("#viewer3d"));
    await expectThreePhases(d, v3d2, "② 2D 左一覧");
    await closeV3d(d);

    // ───────── ① 2D のタイル ─────────
    console.log("\n[①] 2D のタイル選択 → 3D");
    // 3 本をタイルに出す: 左一覧の行の［＋］（series-toggle）。
    const base = await v.getByTestId("series-viewer-root").count();
    const tileIndex = new Map<number, number>(); // シリーズ番号 → タイルの添字（追加した順に末尾へ並ぶ）
    let nextTile = base;
    const addNo = async (no: number) => {
      const rows = panel.locator('[draggable="true"]');
      const n = await rows.count();
      for (let i = 0; i < n; i++) {
        if (new RegExp(`#${no}\\b`).test((await rows.nth(i).textContent()) ?? "")) {
          const btn = rows.nth(i).getByTestId("series-toggle");
          if ((((await btn.textContent()) ?? "").trim()) === "＋") {
            await btn.click();
            tileIndex.set(no, nextTile++);
          } else {
            tileIndex.set(no, 0); // 最初から開いていたタイル
          }
          await v.waitForTimeout(1500);
          return;
        }
      }
      throw new Error(`#${no} の行が無い`);
    };
    for (const no of [11, 12, 13]) await addNo(no);
    const tiles = v.getByTestId("series-viewer-root");
    const nTiles = await tiles.count();
    console.log(`  （タイル ${base} → ${nTiles}）`);
    if (nTiles < base + 1) pending.push("①: 左一覧からタイルへのドラッグで、タイルが増えなかった（未達）");
    await v.screenshot({ path: path.join(OUT, "2d-tiles.png") });
    // 時相の 3 枚を Shift＋クリックで選ぶ（#11・#12・#13 のタイルだけ）
    const tileOf = async (no: number) => (tileIndex.has(no) && tileIndex.get(no)! < (await tiles.count()) ? tiles.nth(tileIndex.get(no)!) : null);
    const t11 = await tileOf(11), t12 = await tileOf(12), t13 = await tileOf(13);
    if (!t11 || !t12 || !t13) {
      pending.push("①: タイルとシリーズ番号の対応を画面から特定できなかった（未達）");
    } else {
      // 負例: 1 枚だけ選ぶ → ダイアログなしで従来どおり
      await t11.click({ position: { x: 5, y: 5 }, modifiers: ["Shift"] });
      await v.waitForTimeout(300);
      await v.getByTestId("viewer2d-menu-view").click();
      const one = await d.waitForNewPage(() => v.getByTestId("menu-viewer3d").click(), (u) => u.includes("#viewer3d"));
      check((await v.getByTestId("open-concat-dialog").count()) === 0, "①負例: 1 枚だけの選択ではダイアログを出さない");
      await one.getByTestId("viewer3d-mode-mip").waitFor({ state: "visible", timeout: 120_000 });
      check((await one.getByTestId("viewer3d-phase-bar").count()) === 0, "①負例: 1 枚では時相バーが出ない（従来どおり）");
      await closeV3d(d);
      await t12.click({ position: { x: 5, y: 5 }, modifiers: ["Shift"] });
      await t13.click({ position: { x: 5, y: 5 }, modifiers: ["Shift"] });
      await v.waitForTimeout(300);
      await v.getByTestId("viewer2d-menu-view").click();
      await v.getByTestId("menu-viewer3d").click();
      const dlg3 = v.getByTestId("open-concat-dialog");
      await dlg3.waitFor({ state: "visible", timeout: 20_000 });
      await dlg3.getByTestId("open-concat-status").waitFor({ state: "visible", timeout: 30_000 });
      check((await dlg3.getByTestId("open-concat-axis").count()) === 0, "①: 方向の選択は出ない");
      const v3d1 = await d.waitForNewPage(() => dlg3.getByTestId("open-concat-confirm").click(), (u) => u.includes("#viewer3d"));
      await expectThreePhases(d, v3d1, "① 2D タイル");
      await closeV3d(d);
    }
  } finally {
    await d.stop();
  }
  const failed = summary();
  for (const p of pending) console.log(`  [未達] ${p}`);
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
