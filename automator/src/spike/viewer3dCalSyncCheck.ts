/*
 * 3D を開いたまま 2D の校正（SUV）が変わったとき、帯で知らせ、［読み直す］で画素だけを換算し直す（置いた計測・メッシュ・視点は残る）ことを実アプリで測るスパイク。
 *
 * 期待値は pydicom の**生のバイト**から独立に導く（viewer3dWindowFixture.py）。窓の値は 3D の
 * `__graphyDebug.getLut3d().window`（実際にビューへ設定されている中心・幅）で読む。
 * 結果は 合格・失敗・未達 に分け、数値だけでなく画面（スクリーンショット）も `.results/viewer3d-window/` に残す。
 *
 * 実行（専用ポート）:
 *   cd automator
 *   GRAPHY_LUT_SAMPLES=~/graphy-demo-samples \
 *   GRAPHY_AUTOMATOR_HTTP_PORT=18390 GRAPHY_AUTOMATOR_SCP_PORT=18391 GRAPHY_AUTOMATOR_VITE_PORT=18393 \
 *     xvfb-run -a -s "-screen 0 1920x1200x24" timeout 1200 npx tsx src/spike/viewer3dCalSyncCheck.ts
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "viewer3d-cal-sync");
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


const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Probe = { range: [number, number]; window: Win } | null;
const rangeOf = async (pg: Page): Promise<Probe> => (await lut3dOf(pg)) as Probe;
async function waitRange(pg: Page, pred: (r: [number, number]) => boolean, ms = 60_000): Promise<Probe> {
  const t0 = Date.now();
  let p: Probe = null;
  while (Date.now() - t0 < ms) {
    p = await rangeOf(pg);
    if (p && pred(p.range)) return p;
    await sleep(500);
  }
  return p;
}
const rel = (a: number, b: number): number => Math.abs(a - b) / Math.max(1e-12, Math.abs(b));
type Scene = { measurements: { a: number[]; b: number[]; distMm: number }[]; objects: { name: string; volumeMm3?: number }[] };
const sceneOf = (pg: Page): Promise<Scene> =>
  pg.evaluate(() => (window as unknown as { __graphyDebug: { getScene3d(): Scene } }).__graphyDebug.getScene3d());
type Cam = { position: number[]; focalPoint: number[]; viewUp: number[]; parallelScale: number } | null;
const camOf = (pg: Page): Promise<Cam> =>
  pg.evaluate(() => (window as unknown as { __graphyDebug: { getViewer3dState(): Cam } }).__graphyDebug.getViewer3dState());
const camSame = (a: Cam, b: Cam): boolean =>
  !!a && !!b && [...a.position, ...a.viewUp, ...a.focalPoint].every((v, i) => Math.abs(v - [...b.position, ...b.viewUp, ...b.focalPoint][i]) < 1e-6) && Math.abs(a.parallelScale - b.parallelScale) < 1e-6;

async function openSuvDialog(v2d: Page): Promise<void> {
  await v2d.getByTestId("viewer2d-menu-image").click();
  await v2d.getByTestId("menu-suv").click();
  await v2d.getByTestId("suv-dialog").waitFor({ state: "visible", timeout: 10_000 });
}
async function clearSuv(v2d: Page): Promise<void> {
  await openSuvDialog(v2d);
  await v2d.getByTestId("suv-dialog").getByRole("button", { name: /SUV 解除|Clear SUV/ }).click(); // 解除（校正済みのときだけ出る）
  await v2d.getByTestId("suv-dialog").waitFor({ state: "hidden", timeout: 10_000 });
}
async function applySuv(v2d: Page): Promise<void> {
  await openSuvDialog(v2d);
  await v2d.getByTestId("suv-apply").click();
  await v2d.getByTestId("suv-dialog").waitFor({ state: "hidden", timeout: 10_000 });
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = path.join(OUT_DIR, "samples");
  fs.rmSync(work, { recursive: true, force: true });
  const base = path.join(work, "base");
  py(path.join(HERE, "lutModalitySamples.py"), path.resolve(SAMPLES, "PSMA_0198cdca94fbb95f"), "PT", "24", base);
  const sc = JSON.parse(py(path.join(HERE, "lutSuvExpected.py"), "scale", base)) as { scale?: number };
  if (!sc.scale) {
    notReached("期待の SUV 係数を独立に導けた", JSON.stringify(sc));
    return;
  }
  const scale = sc.scale;
  const ex = JSON.parse(py(path.join(HERE, "viewer3dWindowFixture.py"), "expected", base, "--scale", String(scale))) as Expected;
  const rawRange: [number, number] = [ex.min / scale, ex.max / scale]; // モダリティ値（Bq/mL）の範囲
  const suvRange: [number, number] = [ex.min, ex.max];
  console.log(`  [期待] 係数 ${scale.toExponential(4)}・SUV 範囲 ${suvRange.map((v) => v.toFixed(3)).join("〜")}・Bq/mL 範囲 ${rawRange.map((v) => v.toFixed(1)).join("〜")}`);

  const driver = new DesktopDriver();
  await driver.start();
  try {
    console.log("\n[1] SUV 校正で 3D を開き、計測とメッシュを置いて視点を変える");
    const o = await open3d(driver, base, { first: true, win2d: "none" });
    const { v2d, v3d } = o;
    const r0 = await rangeOf(v3d);
    check(!!r0 && Math.abs(r0.range[0] - suvRange[0]) < 1e-3, "3D の範囲は SUV（期待と一致）", r0);
    check(!!r0 && rel(r0.range[1], suvRange[1]) < 1e-3, "3D の範囲の上端が SUV の最大と一致", r0);
    const cam0 = await camOf(v3d);
    const fp = cam0?.focalPoint ?? [0, 0, 0];
    await v3d.evaluate(
      ([a, b, c]) => (window as unknown as { __graphyDebug: { addSceneForTest3d(a: number[], b: number[], c: number[], r: number): void } }).__graphyDebug.addSceneForTest3d(a as never, b as never, c as never, 20),
      [fp, [fp[0] + 30, fp[1], fp[2]], fp] as [number[], number[], number[]],
    );
    // 左ドラッグで回す
    const box = await v3d.locator("canvas").first().boundingBox();
    if (box) {
      await v3d.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await v3d.mouse.down();
      await v3d.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2 + 40, { steps: 8 });
      await v3d.mouse.up();
    }
    await sleep(800);
    const sceneBefore = await sceneOf(v3d);
    const camBefore = await camOf(v3d);
    check(sceneBefore.measurements.length === 1 && sceneBefore.objects.length === 1, "計測 1 本・メッシュ 1 つが置けた", sceneBefore);
    check(!!camBefore && !!cam0 && !camSame(camBefore, cam0), "視点を回せた（前提）");
    const winBefore = r0 ? r0.window : null;
    await v3d.screenshot({ path: path.join(OUT_DIR, "1-suv.png") });

    console.log("\n[2] 3D を開いたまま 2D で校正を解除 → 帯が出る。押すまで 3D は変わらない");
    await clearSuv(v2d);
    await v3d.getByTestId("viewer3d-cal-changed").waitFor({ state: "visible", timeout: 15_000 });
    check(true, "帯（校正が変わりました）が出た");
    const rMid = await rangeOf(v3d);
    check(!!rMid && !!r0 && rMid.range[0] === r0.range[0] && rMid.range[1] === r0.range[1], "押す前は 3D の値の範囲が変わらない", rMid);
    check(/suv/i.test((await v3d.getByTestId("viewer3d-cal-note").textContent()) ?? ""), "押す前は校正の印（SUV）が残る");
    await v3d.screenshot({ path: path.join(OUT_DIR, "2-band.png") });

    console.log("\n[3] ［読み直す］で画素だけが Bq/mL に換算し直される。計測・メッシュ・視点は残る");
    await v3d.getByTestId("viewer3d-cal-reload").click();
    const r1 = await waitRange(v3d, (r) => r[1] > suvRange[1] * 10);
    check(!!r1 && rel(r1.range[1], rawRange[1]) < 1e-3, "範囲の上端がモダリティ値（Bq/mL）の最大と一致", { got: r1?.range, want: rawRange });
    check(!!r1 && Math.abs(r1.range[0] - rawRange[0]) <= 1e-3 * rawRange[1], "範囲の下端が一致", { got: r1?.range, want: rawRange });
    check(!!r1 && !!winBefore && rel(r1.window.width, winBefore.width / scale) < 1e-3 && rel(r1.window.center, winBefore.center / scale) < 1e-3, "W/L が 1/係数 倍に換算された（見た目は同じ）", { before: winBefore, after: r1?.window, scale });
    check((await v3d.getByTestId("viewer3d-cal-note").count()) === 0, "校正の印が消えた（校正なし）");
    const sceneAfter = await sceneOf(v3d);
    check(JSON.stringify(sceneAfter) === JSON.stringify(sceneBefore), "置いた計測・メッシュが変わっていない（座標・件数）", { before: sceneBefore, after: sceneAfter });
    check(camSame(camBefore, await camOf(v3d)), "視点が変わっていない");
    check(!(await v3d.getByTestId("viewer3d-cal-changed").locator('[data-testid="viewer3d-cal-reload"]').count()), "帯のボタンは消えた（結果の表示に変わった）");
    await v3d.screenshot({ path: path.join(OUT_DIR, "3-after-clear.png") });

    console.log("\n[4] 2D で校正を掛け直す → ［読み直す］で SUV に戻る（往復で元の値）");
    await applySuv(v2d);
    await v3d.getByTestId("viewer3d-cal-reload").waitFor({ state: "visible", timeout: 15_000 });
    await v3d.getByTestId("viewer3d-cal-reload").click();
    const r2 = await waitRange(v3d, (r) => r[1] < rawRange[1] / 10);
    check(!!r2 && rel(r2.range[1], suvRange[1]) < 1e-3, "範囲が SUV に戻った", { got: r2?.range, want: suvRange });
    check(!!r2 && !!winBefore && rel(r2.window.width, winBefore.width) < 1e-3 && rel(r2.window.center, winBefore.center) < 1e-3, "W/L が往復で元に戻った", { before: winBefore, after: r2?.window });
    check(/suv/i.test((await v3d.getByTestId("viewer3d-cal-note").textContent().catch(() => "")) ?? ""), "校正の印（SUV）が戻った");
    check(JSON.stringify(await sceneOf(v3d)) === JSON.stringify(sceneBefore), "計測・メッシュは往復しても変わらない");
    await v3d.screenshot({ path: path.join(OUT_DIR, "4-after-reapply.png") });

    console.log("\n[5] 2D の 3D Viewer… から開き直すと、帯なしですぐ反映される（画面は読み直されない）");
    await clearSuv(v2d);
    await v3d.getByTestId("viewer3d-cal-reload").waitFor({ state: "visible", timeout: 15_000 });
    await v2d.getByTestId("viewer2d-menu-view").click();
    await v2d.getByTestId("menu-viewer3d").click();
    const r3 = await waitRange(v3d, (r) => r[1] > suvRange[1] * 10);
    check(!!r3 && rel(r3.range[1], rawRange[1]) < 1e-3, "開き直しで範囲が換算された", { got: r3?.range });
    check((await v3d.getByTestId("viewer3d-cal-reload").count()) === 0, "帯のボタンは出ない（すぐ反映）");
    check(JSON.stringify(await sceneOf(v3d)) === JSON.stringify(sceneBefore), "ページを読み直していない（置いた計測・メッシュが残る）");

    notReached("別シリーズの校正を変えても帯が出ない", "取り込んだシリーズが 1 つ。2D の購読は同じ seriesUid のときだけ書き換える作り（コードの確認のみ）");
    await v3d.evaluate(() => window.close());
    await v2d.evaluate(() => window.close());
  } finally {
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
