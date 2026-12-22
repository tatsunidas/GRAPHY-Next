/*
 * 3D ビューアの初期窓（2D の窓 ＞ DICOM の窓タグ ＞ 自動窓。設定で全範囲）を、実アプリで測るスパイク。
 *
 * 期待値は pydicom の**生のバイト**から独立に導く（viewer3dWindowFixture.py）。窓の値は 3D の
 * `__graphyDebug.getLut3d().window`（実際にビューへ設定されている中心・幅）で読む。
 * 結果は 合格・失敗・未達 に分け、数値だけでなく画面（スクリーンショット）も `.results/viewer3d-window/` に残す。
 *
 * 実行（専用ポート）:
 *   cd automator
 *   GRAPHY_LUT_SAMPLES=~/graphy-demo-samples \
 *   GRAPHY_AUTOMATOR_HTTP_PORT=18390 GRAPHY_AUTOMATOR_SCP_PORT=18391 GRAPHY_AUTOMATOR_VITE_PORT=18393 \
 *     xvfb-run -a -s "-screen 0 1920x1200x24" timeout 1200 npx tsx src/spike/viewer3dWindowCheck.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "viewer3d-window");
const SAMPLES = (process.env.GRAPHY_LUT_SAMPLES ?? path.join(os.homedir(), "graphy-demo-samples")).replace(/^~/, os.homedir());
const HERE = import.meta.dirname;
const failures: string[] = [];
const unreached: string[] = [];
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
function notReached(label: string, why: string): void {
  console.log(`  [未達] ${label} — ${why}`);
  unreached.push(label);
}
const py = (...args: string[]): string => {
  const r = spawnSync("python3", ["-I", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`python 失敗: ${r.stderr.slice(0, 300)}`);
  return r.stdout;
};

interface Win { center: number; width: number }
interface Expected { tagConst: boolean; tag: Win | null; min: number; max: number; lo: number; hi: number; sens: Record<string, [number, number]> }
type Lut3d = { range: [number, number]; window: Win } | null;
const lut3dOf = (pg: Page): Promise<Lut3d> =>
  pg.evaluate(() => (window as unknown as { __graphyDebug: { getLut3d(): Lut3d } }).__graphyDebug.getLut3d());
/** 中心・幅が期待と合うか（許容: 幅の 0.5%。自動窓は画素数が多く、標本の間引きは無いので誤差は丸めだけ）。 */
const near = (w: Win, e: Win): boolean => Math.abs(w.center - e.center) <= e.width * 0.005 && Math.abs(w.width - e.width) <= e.width * 0.005;
const fromLoHi = (lo: number, hi: number): Win => ({ center: (lo + hi) / 2, width: hi - lo });

async function putSetting(port: number, k: string, v: string): Promise<void> {
  const r = await fetch(`http://localhost:${port}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ [k]: v }) });
  if (!r.ok) throw new Error(`設定の書き込みに失敗: HTTP ${r.status}`);
}

/** 取り込み → 2D で SUV 校正（任意で右ドラッグで窓を変える）→ 2D のメニューから 3D。2D の窓も返す。 */
async function open3d(driver: DesktopDriver, dir: string, opts: { win2d?: "none" | "default" | "preset"; first?: boolean; suv?: boolean }): Promise<{ v2d: Page; v3d: Page; voi2d: Win | null }> {
  const recorder = createStepRecorder();
  if (opts.first) {
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [dir]);
    check(imp.failed === 0 && imp.imported > 0, `取り込めた（${imp.imported} 枚）`, imp);
    const main = driver.page;
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(main, recorder);
    const row = main.locator('[data-testid^="series-row-"]').first();
    await row.waitFor({ state: "visible", timeout: 15_000 });
    await row.click();
    await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await main.waitForTimeout(3000);
  }
  const main = driver.page;
  const v2d = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
  v2d.on("pageerror", (e) => console.log(`  [2d pageerror] ${String(e).slice(0, 200)}`));
  await v2d.waitForTimeout(5000);
  if (opts.suv !== false) {
    await v2d.getByTestId("viewer2d-menu-image").click();
    await v2d.getByTestId("menu-suv").click();
    await v2d.getByTestId("suv-dialog").waitFor({ state: "visible", timeout: 10_000 });
    await v2d.getByTestId("suv-apply").click();
    await v2d.getByTestId("suv-dialog").waitFor({ state: "hidden", timeout: 10_000 });
    await v2d.waitForTimeout(1500);
  }
  // SUV 校正をかけると、2D の窓は SUV 0〜7（PET の標準）に変わる。"default" は DICOM の窓タグへ戻す、"preset" は W/L プリセットを当てる。
  if (opts.win2d === "default" || opts.win2d === "preset") {
    await v2d.getByTestId("viewer2d-menu-image").click();
    await v2d.getByTestId("viewer2d-menu-wl-preset").click();
    if (opts.win2d === "default") await v2d.getByTestId("wl-preset-default").click();
    else await v2d.locator('[data-testid^="wl-preset-"]:not([data-testid="wl-preset-default"])').first().click();
    await v2d.waitForTimeout(800);
  }
  const vr = await v2d.evaluate(() => (window as unknown as { __graphyDebug: { getImagePixelRange(): { voiRange: { lower: number; upper: number } | null }[] } }).__graphyDebug.getImagePixelRange()[0]?.voiRange ?? null);
  const voi2d = vr ? fromLoHi(vr.lower, vr.upper) : null;
  const v3d = await driver.waitForNewPage(
    async () => {
      await v2d.getByTestId("viewer2d-menu-view").click();
      await v2d.getByTestId("menu-viewer3d").click();
    },
    (u) => u.includes("viewer3d"),
  );
  await v3d.getByTestId("viewer3d-mode-slab").waitFor({ timeout: 180_000 });
  await v3d.waitForTimeout(6000);
  return { v2d, v3d, voi2d };
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = path.join(OUT_DIR, "samples");
  fs.rmSync(work, { recursive: true, force: true });
  const base = path.join(work, "base");
  py(path.join(HERE, "lutModalitySamples.py"), path.resolve(SAMPLES, "PSMA_0198cdca94fbb95f"), "PT", "24", base);
  const tagged = path.join(work, "tagged"); // 元のまま: 窓タグはスライスごとに違う（各スライスの最小〜最大）
  const constwin = path.join(work, "constwin"); // 全スライスで同じ窓タグ（シリーズ全体のコントラスト指定）
  const notag = path.join(work, "notag");
  const CONST_WIN: [number, number] = [20000, 40000]; // Bq/mL（SUV 約 13.7 ± 13.7 → 0〜27.5）。全範囲（0〜144）を覆わない
  py(path.join(HERE, "viewer3dWindowFixture.py"), "variant", base, tagged);
  py(path.join(HERE, "viewer3dWindowFixture.py"), "variant", base, notag, "--strip-window");
  py(path.join(HERE, "viewer3dWindowFixture.py"), "variant", base, constwin, "--const-window", String(CONST_WIN[0]), String(CONST_WIN[1]));
  const sc = JSON.parse(py(path.join(HERE, "lutSuvExpected.py"), "scale", base)) as { scale?: number };
  if (!sc.scale) {
    notReached("期待の SUV 係数を独立に導けた", JSON.stringify(sc));
    return;
  }
  const scale = sc.scale;
  const expTag = JSON.parse(py(path.join(HERE, "viewer3dWindowFixture.py"), "expected", tagged, "--scale", String(scale))) as Expected;
  const expConst = JSON.parse(py(path.join(HERE, "viewer3dWindowFixture.py"), "expected", constwin, "--scale", String(scale))) as Expected;
  const expNo = JSON.parse(py(path.join(HERE, "viewer3dWindowFixture.py"), "expected", notag, "--scale", String(scale))) as Expected;
  console.log(`  [期待] 係数 ${scale.toExponential(4)}・タグ ${JSON.stringify(expTag.tag)}・全範囲 0〜${expTag.max.toFixed(2)}・自動 ${expTag.lo.toFixed(3)}〜${expTag.hi.toFixed(3)}`);
  console.log(`  [観察] 両端の割合を変えたときの上端（SUV）: ${Object.entries(expTag.sens).map(([d, [, h]]) => `1/${d}=${h.toFixed(2)}`).join(" ")}`);
  check(expTag.tag !== null && expNo.tag === null && expConst.tag !== null && Math.abs(expConst.tag.width - CONST_WIN[1] * scale) < 1e-6, "複製の窓タグ: 元は有り（スライスごとに違う）・消した複製は無し・一定の複製は期待どおり");
  const fullWin = fromLoHi(expTag.min, expTag.max);
  const autoWin = fromLoHi(expTag.lo, expTag.hi);

  const driver = new DesktopDriver();
  await driver.start();
  const port = driver.ports.http;
  try {
    await putSetting(port, "viewer3d.initialWindow", "auto");

    // ── 1. タグあり・2D の窓を DICOM の窓へ戻す → 3D は自分でタグを読む（校正値に換算） ──
    console.log("\n[1] タグあり・2D の窓がタグと同じ（出所＝タグ）");
    let o = await open3d(driver, constwin, { first: true, win2d: "default" });
    let l = await lut3dOf(o.v3d);
    const tagWin: Win = { center: expConst.tag!.center, width: expConst.tag!.width };
    if (l && o.voi2d) {
      console.log(`  [観察] 2D の窓（モダリティ値）: ${JSON.stringify(o.voi2d)}・3D の窓: ${JSON.stringify(l.window)}・範囲: ${JSON.stringify(l.range)}・期待（タグ×係数）: ${JSON.stringify(tagWin)}`);
      check(near({ center: o.voi2d.center * scale, width: o.voi2d.width * scale }, tagWin), "前提: 2D の窓がタグと同じ");
      check(near(l.window, tagWin), "3D の初期窓 = 窓タグ × SUV 係数");
      check(!near(l.window, fullWin), "3D の初期窓は全範囲ではない");
    } else notReached("[1] 3D・2D の窓を読めた", "getLut3d() か voiRange が null");
    await o.v3d.screenshot({ path: path.join(OUT_DIR, "1-tag.png") });
    await o.v3d.evaluate(() => window.close());
    await o.v2d.evaluate(() => window.close());

    // ── 1v. 窓タグがスライスごとに違う（元のデータ）→ シリーズ全体の指定ではない＝自動窓 ──
    console.log("\n[1v] 窓タグがスライスごとに違う（出所＝自動窓）");
    o = await open3d(driver, tagged, { first: true, win2d: "default" });
    l = await lut3dOf(o.v3d);
    if (l) {
      console.log(`  [観察] 3D の窓: ${JSON.stringify(l.window)}・期待（分布の両端 1/256）: ${JSON.stringify(autoWin)}`);
      check(near(l.window, autoWin), "スライスごとに違うタグは使わず、自動窓になる");
    } else notReached("[1v] 3D の窓を読めた", "getLut3d() が null");
    await o.v3d.screenshot({ path: path.join(OUT_DIR, "1v-varying-tag.png") });
    await o.v3d.evaluate(() => window.close());
    await o.v2d.evaluate(() => window.close());

    // ── 1b. 何もいじらない（SUV 校正だけ）→ 2D の窓（SUV 0〜7） ──
    console.log("\n[1b] 既定のまま・SUV 校正だけ（出所＝2D の窓）");
    o = await open3d(driver, tagged, { first: true });
    l = await lut3dOf(o.v3d);
    if (l && o.voi2d) {
      const want: Win = { center: o.voi2d.center * scale, width: o.voi2d.width * scale };
      console.log(`  [観察] 2D の窓（モダリティ値）: ${JSON.stringify(o.voi2d)}・3D の窓: ${JSON.stringify(l.window)}・期待（2D×係数）: ${JSON.stringify(want)}`);
      check(near(l.window, want), "3D の初期窓 = 2D の窓 × SUV 係数");
    } else notReached("[1b] 3D・2D の窓を読めた", "getLut3d() か voiRange が null");
    await o.v3d.screenshot({ path: path.join(OUT_DIR, "1b-2d-default.png") });
    await o.v3d.evaluate(() => window.close());
    await o.v2d.evaluate(() => window.close());

    // ── 2. 2D で W/L プリセットを当てた → その窓 ──
    console.log("\n[2] 2D で窓を変える（W/L プリセット。出所＝2D）");
    o = await open3d(driver, tagged, { first: true, win2d: "preset" });
    l = await lut3dOf(o.v3d);
    if (l && o.voi2d) {
      const want: Win = { center: o.voi2d.center * scale, width: o.voi2d.width * scale };
      console.log(`  [観察] 2D の窓（モダリティ値）: ${JSON.stringify(o.voi2d)}・3D の窓: ${JSON.stringify(l.window)}・期待（2D×係数）: ${JSON.stringify(want)}`);
      check(!near(want, { center: 3.5, width: 7 }) && !near(want, tagWin), "前提: 2D の窓がタグとも SUV 0〜7 とも違う（プリセットが効いた）");
      check(near(l.window, want), "3D の初期窓 = 2D の窓 × SUV 係数");
    } else notReached("[2] 3D・2D の窓を読めた", "getLut3d() か voiRange が null");
    await o.v3d.screenshot({ path: path.join(OUT_DIR, "2-2d-preset.png") });
    await o.v3d.evaluate(() => window.close());
    await o.v2d.evaluate(() => window.close());

    // ── 3. タグなし（UID も別）→ 自動窓 ──
    console.log("\n[3] タグなし（出所＝自動窓）");
    o = await open3d(driver, notag, { first: true });
    l = await lut3dOf(o.v3d);
    if (l) {
      console.log(`  [観察] 3D の窓: ${JSON.stringify(l.window)}・期待（分布の両端 1/256）: ${JSON.stringify(autoWin)}`);
      check(near(l.window, autoWin), "3D の初期窓 = 画素の分布の両端 1/256（独立に導いた値）");
      check(l.window.width < fullWin.width / 2, `全範囲（幅 ${fullWin.width.toFixed(1)}）より十分に狭い（幅 ${l.window.width.toFixed(1)}）`);
    } else notReached("[3] 3D の窓を読めた", "getLut3d() が null");
    await o.v3d.screenshot({ path: path.join(OUT_DIR, "3-auto.png") });

    // ── 4. リセット: 3D で右ドラッグ → ［リセット］で自動窓へ戻る ──
    console.log("\n[4] リセット（自動）");
    const cvs = (await o.v3d.locator("canvas").first().boundingBox())!;
    await o.v3d.mouse.move(cvs.x + cvs.width / 2, cvs.y + cvs.height / 2);
    await o.v3d.mouse.down({ button: "right" });
    await o.v3d.mouse.move(cvs.x + cvs.width / 2 + 80, cvs.y + cvs.height / 2 - 60, { steps: 8 });
    await o.v3d.mouse.up({ button: "right" });
    await o.v3d.waitForTimeout(600);
    const moved = await lut3dOf(o.v3d);
    check(!!moved && !near(moved.window, autoWin), "右ドラッグで窓が変わった（リセットの前提）", moved?.window);
    await o.v3d.getByTestId("viewer3d-reset-view").click();
    await o.v3d.waitForTimeout(800);
    const reset = await lut3dOf(o.v3d);
    check(!!reset && near(reset.window, autoWin), "［リセット］で自動窓へ戻る", reset?.window);
    await o.v3d.evaluate(() => window.close());
    await o.v2d.evaluate(() => window.close());

    // ── 5. 設定を「全範囲」→ 初期もリセットも全範囲（タグがあっても） ──
    console.log("\n[5] 設定＝全範囲");
    await putSetting(port, "viewer3d.initialWindow", "full");
    o = await open3d(driver, constwin, { first: true });
    l = await lut3dOf(o.v3d);
    if (l) {
      console.log(`  [観察] 3D の窓: ${JSON.stringify(l.window)}・期待（最小〜最大）: ${JSON.stringify(fullWin)}`);
      check(near(l.window, fullWin), "設定が全範囲なら、タグがあっても初期窓は最小〜最大");
    } else notReached("[5] 3D の窓を読めた", "getLut3d() が null");
    await o.v3d.screenshot({ path: path.join(OUT_DIR, "5-full.png") });
    await o.v3d.getByTestId("viewer3d-reset-view").click();
    await o.v3d.waitForTimeout(800);
    const r5 = await lut3dOf(o.v3d);
    check(!!r5 && near(r5.window, fullWin), "設定が全範囲なら、［リセット］も最小〜最大", r5?.window);
    await o.v3d.evaluate(() => window.close());
    await o.v2d.evaluate(() => window.close());

    await putSetting(port, "viewer3d.initialWindow", "auto"); // [5] で全範囲にしたので、自動へ戻す
    // ── 6. CT・MR（校正なし）: 窓タグが一定ならタグ、無い・スライスごとに違う・値域の全部を覆うなら自動窓 ──
    const plain: { name: string; src: string; mod: string; series?: string }[] = [
      { name: "CT", src: path.join(os.homedir(), "graphy-workspace", "GRAPHY-Next", "automator", "fixtures", "ct-basic") /* フィクスチャは本体の作業コピーにだけある（worktree には無い） */, mod: "CT" },
      { name: "MR", src: path.resolve(SAMPLES, "013_S_7097_DO NOT USE_LISENCE LIMITED"), mod: "MR", series: "3D FLAIR" },
    ];
    for (const pc of plain) {
      console.log(`\n[6 ${pc.name}] 校正なし`);
      if (!fs.existsSync(pc.src)) {
        notReached(`[6 ${pc.name}] データを用意できた`, `${pc.src} が無い`);
        continue;
      }
      const pb = path.join(work, `${pc.name}-base`);
      py(path.join(HERE, "lutModalitySamples.py"), pc.src, pc.mod, "24", pb, ...(pc.series ? ["--series-contains", pc.series] : []));
      for (const variant of ["asis", "notag"] as const) {
        const d = path.join(work, `${pc.name}-${variant}`);
        py(path.join(HERE, "viewer3dWindowFixture.py"), "variant", pb, d, ...(variant === "notag" ? ["--strip-window"] : []));
        const ex = JSON.parse(py(path.join(HERE, "viewer3dWindowFixture.py"), "expected", d)) as Expected;
        const useTag = ex.tag !== null && ex.tagConst && !(ex.tag.center - ex.tag.width / 2 <= ex.min && ex.tag.center + ex.tag.width / 2 >= ex.max);
        const want = useTag ? { center: ex.tag!.center, width: ex.tag!.width } : fromLoHi(ex.lo, ex.hi);
        const oo = await open3d(driver, d, { first: true, suv: false });
        const ll = await lut3dOf(oo.v3d);
        const label = `${pc.name}・${variant}（窓タグ ${ex.tag ? (ex.tagConst ? "一定" : "スライスごとに違う") : "無し"}。期待の出所＝${useTag ? "タグ" : "自動窓"}）`;
        if (ll) {
          console.log(`  [観察] ${label}: 3D の窓 ${JSON.stringify(ll.window)}・期待 ${JSON.stringify(want)}・値域 ${JSON.stringify(ll.range)}`);
          check(near(ll.window, want), `${label}: 3D の初期窓が期待どおり`);
        } else notReached(`[6 ${pc.name}] 3D の窓を読めた`, "getLut3d() が null");
        await oo.v3d.screenshot({ path: path.join(OUT_DIR, `6-${pc.name}-${variant}.png`) });
        await oo.v3d.evaluate(() => window.close());
        await oo.v2d.evaluate(() => window.close());
      }
    }
  } finally {
    try {
      await putSetting(port, "viewer3d.initialWindow", "auto");
    } catch {
      /* 後片付け */
    }
    await driver.stop();
  }
}

main()
  .catch((e) => {
    check(false, "例外なく最後まで通る", String((e as Error)?.stack ?? e).slice(0, 500));
  })
  .finally(() => {
    console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
    if (failures.length) console.log("失敗:\n  " + failures.join("\n  "));
    process.exit(failures.length ? 1 : 0);
  });
