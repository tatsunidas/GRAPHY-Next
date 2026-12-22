/*
 * 3D ビューアの「平滑化（表示だけ）」の実アプリ検査。
 *
 * 白色ノイズ（σ=60 HU）の入った合成 CT（左に小さな球、右に大きな一様球（半径 45 mm））を開き、
 *  - 描画の入力（マッパー）の一様球の内部の標準偏差が、3D ガウスの理論比（1/(2√π σ)^1.5）で下がる
 *  - 元の画素（getViewer3dVolume の data・cache）は平滑化の前後でビット単位で同じ
 *  - 描画（画面）の粗さが下がり、σ=0 に戻すと平滑化前と同じ描画に戻る
 *  - 切り取りと平滑化が両順で同じ結果になり、取消・再実行も表示に反映される
 *  - σ を速く変えても最後の値だけが残り、計算中の［中止］で元に戻る
 * を、実際にメニュー・スライダー・投げ縄を操作して確かめる。理論値は検査の中で式から出し、本体の関数は使わない。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19690 GRAPHY_AUTOMATOR_SCP_PORT=19691 GRAPHY_AUTOMATOR_VITE_PORT=19693 \
 *          timeout 1500 npx tsx src/spike/viewer3dSmoothingCheck.ts
 * SMOOTH_NEG=1 は負例（本体に一時的に仕込んだ欠陥に対して走らせ、落ちることを見る）。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "viewer3d-smoothing");
const N = Number(process.env.SMOOTH_N ?? 128);
const PS = 80 * (N / 128); // 平行投影の縦の半分（mm）
const NOISE = 60;
const { check, summary } = createChecker();

// 患者座標（mm）。大きな球は一様（雑音の統計用）。左の小さな球は切り取りの対象。
const SPHERES = [{ c: [15, 0, 0], r: 45, v: 300 }, { c: [-50, 0, 0], r: 7, v: 400 }];
const LASSO: [number, number][] = [[-62, -30], [-36, -30], [-36, 30], [-62, 30]];
// 一様球の内部（患者座標 x=15±20, y=0±20, z=0±20。箱の角は球の内側で、σ=3 mm の染み出しも届かない）と、左の球の内部（x=-50±2）の index extent。
const half = (N - 1) / 2;
const ext = (cx: number, hw: number): [number, number, number, number, number, number] => [
  Math.round(half + cx - hw), Math.round(half + cx + hw), Math.round(half - hw), Math.round(half + hw), Math.round(half - hw), Math.round(half + hw),
];
const BIG = ext(15, 20);
const LEFT = ext(-50, 2);
const WHOLE: [number, number, number, number, number, number] = [0, N - 1, 0, N - 1, 0, N - 1];

const theory = (sigmaVox: number): number => 1 / Math.pow(2 * Math.sqrt(Math.PI) * sigmaVox, 1.5);

const IN_PAGE = `
globalThis.__sm = {
  dbg: () => window.__graphyDebug,
  vol: () => window.__graphyDebug.getViewer3dVolume(),
  snap: () => { const v = __sm.vol(); __sm.orig = v.data.slice(); __sm.cache = v.cache.slice(); return { n: __sm.orig.length, dir: Array.from(v.direction ?? []) }; },
  same: () => { const v = __sm.vol(); let a = 0, b = 0; for (let i = 0; i < __sm.orig.length; i++) { if (v.data[i] !== __sm.orig[i]) a++; if (v.cache[i] !== __sm.cache[i]) b++; } return { dataDiff: a, cacheDiff: b }; },
  stats: (e) => __sm.dbg().getViewer3dMapperInput(e),
  state: () => __sm.dbg().getViewer3dSmoothing(),
  // 描画を 1 回描いて、画面の中央の粗さ（隣り合う画素の差の平均）と画素の配列を返す
  frame: (ps) => {
    const g = __sm.dbg();
    let best = null; for (const c of document.querySelectorAll("canvas")) if (!best || c.width * c.height > best.width * best.height) best = c;
    g.applyViewer3dCamera({ direction: [0, 1, 0], up: [0, 0, 1], focalPoint: [0, 0, 0], projection: "parallel", parallelScaleMm: ps });
    const copy = document.createElement("canvas"); copy.width = best.width; copy.height = best.height;
    const ctx = copy.getContext("2d", { willReadFrequently: true }); ctx.drawImage(best, 0, 0);
    const w = 160, x0 = Math.round(best.width / 2) - 80, y0 = Math.round(best.height / 2) - 80;
    const d = ctx.getImageData(x0, y0, w, w).data;
    let rough = 0, n = 0; for (let y = 0; y < w - 1; y++) for (let x = 0; x < w - 1; x++) { const i = (y * w + x) * 4; rough += Math.abs(d[i] - d[i + 4]) + Math.abs(d[i] - d[i + w * 4]); n += 2; }
    __sm.last = Array.from(d.filter((_, i) => i % 4 === 0));
    return { rough: rough / n, mean: __sm.last.reduce((s, v) => s + v, 0) / __sm.last.length };
  },
  diffLast: (other) => { let s = 0; for (let i = 0; i < other.length; i++) s += Math.abs(other[i] - __sm.last[i]); return s / other.length; },
};
`;

const call = <T>(page: Page, code: string): Promise<T> => page.evaluate(`__sm.${code}`) as Promise<T>;
const stats = (page: Page, e: number[]) => call<{ mean: number; std: number; smoothed: boolean }>(page, `stats(${JSON.stringify(e)})`);

async function waitDone(page: Page): Promise<number> {
  const t0 = Date.now();
  await page.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  await page.waitForFunction("!window.__graphyDebug.getViewer3dSmoothing().computing", undefined, { timeout: 120_000 });
  await page.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  return Date.now() - t0;
}

/** スライダーを実際に動かす（ダイアログの input へ値を入れて input イベントを出す）。 */
async function dialogSigma(page: Page, v: number): Promise<void> {
  await page.evaluate((val) => {
    const el = document.querySelector('[data-testid="smooth-sigma"]') as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(el, String(val));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, v);
}

async function drawLasso(page: Page, lasso: [number, number][]): Promise<void> {
  const box = (await page.locator('[data-testid="viewer3d-vcut-overlay"] svg').boundingBox())!;
  const k = box.height / (2 * PS);
  const px = lasso.map(([x, z]) => [box.x + box.width / 2 + x * k, box.y + box.height / 2 - z * k]);
  await page.mouse.move(px[0][0], px[0][1]);
  await page.mouse.down();
  for (const [x, y] of [...px.slice(1), px[0]]) await page.mouse.move(x, y, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction(() => /ボクセル|voxels|何も|No |失敗|failed/i.test(document.querySelector('[data-testid="viewer3d-cut-status"]')?.textContent ?? ""), undefined, { timeout: 120_000 });
  await page.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
}

async function openViewer3d(driver: DesktopDriver): Promise<Page> {
  const page = driver.page;
  const v3d = await driver.waitForNewPage(() => page.locator('button[title="3D Viewer"]').click(), (url) => url.includes("viewer3d"));
  v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${e.message.slice(0, 200)}`));
  await v3d.locator('[data-testid="viewer3d-mode-mip"]').waitFor({ timeout: 300_000 });
  await v3d.locator('[data-testid="viewer3d-mode-mip"]').click();
  await v3d.waitForTimeout(3000);
  await v3d.evaluate("globalThis.__name = (f) => f");
  await v3d.evaluate(IN_PAGE);
  await call(v3d, "snap()");
  return v3d;
}

async function openDialog(v3d: Page): Promise<void> {
  await v3d.getByRole("button", { name: /^(表示|View)$/ }).click();
  await v3d.getByTestId("viewer3d-menu-smoothing").click();
  await v3d.getByTestId("smooth-dialog").waitFor({ timeout: 10_000 });
}
async function closeDialog(v3d: Page): Promise<void> {
  await v3d.getByTestId("smooth-close").click();
  await v3d.getByTestId("smooth-dialog").waitFor({ state: "detached", timeout: 10_000 });
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "v3d-smooth-"));
  const driver = new DesktopDriver();
  try {
    execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), path.join(work, "ct"), "--spheres", JSON.stringify(SPHERES), "--n", String(N), "--bg", "0", "--noise-sd", String(NOISE)], { stdio: "pipe" });
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    await page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2')");
    await page.reload({ waitUntil: "domcontentloaded" });
    const imp = await importPaths(driver.ports.http, [path.join(work, "ct")]);
    check(imp.imported === N && imp.failed === 0, `（前提）雑音入りの合成 CT ${N} 枚を取り込めた`, imp);
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
    await openFirstSeriesInViewer(page, createStepRecorder());
    let v3d = await openViewer3d(driver);

    console.log("\n[0] 平滑化の前（基準）");
    const base = await stats(v3d, BIG);
    check(!base.smoothed && Math.abs(base.mean - 300) < 3 && base.std > NOISE * 0.9 && base.std < NOISE * 1.1, "（前提）一様球の内部は平均 300・標準偏差 ≈ 60（雑音が入っている）", base);
    const baseLeft = await stats(v3d, LEFT);
    check(baseLeft.mean > 350 && baseLeft.mean < 450, "（前提）左の球の内部は ≈ 400", baseLeft);
    const f0 = await call<{ rough: number; mean: number }>(v3d, `frame(${PS})`);
    const frame0 = (await v3d.evaluate("__sm.last")) as number[];
    await v3d.screenshot({ path: path.join(OUT_DIR, "0-sigma0.png") });

    console.log("\n[1] メニューからダイアログを開き、σ=1.5 mm");
    await openDialog(v3d);
    check((await v3d.getByTestId("smooth-sigma-value").textContent())?.match(/なし|Off/) !== null, "既定は『なし』");
    await v3d.evaluate("window.__gap = 0; window.__last2 = performance.now(); window.__run = true; (function f(){ const n = performance.now(); window.__gap = Math.max(window.__gap, n - window.__last2); window.__last2 = n; if (window.__run) requestAnimationFrame(f); })()");
    await dialogSigma(v3d, 1.5);
    const started = await call<{ computing: boolean; sigmaMm: number }>(v3d, "state()");
    check(started.sigmaMm === 1.5, "スライダーの操作が描画側の状態に届く（σ=1.5）", started);
    const ms = await waitDone(v3d);
    const gap = (await v3d.evaluate("window.__run = false, window.__gap")) as number;
    console.log(`  所要 ${ms} ms・計算中に画面が止まった最長 ${gap.toFixed(0)} ms・${N}³`);
    const s15 = await stats(v3d, BIG);
    const ratio = s15.std / base.std;
    const t15 = theory(1.5);
    check(s15.smoothed && ratio > t15 * 0.85 && ratio < t15 * 1.15, `一様球の内部の標準偏差の比が理論値 ${t15.toFixed(4)} の ±15% 以内`, { ratio, t15, std: s15.std });
    check(Math.abs(s15.mean - base.mean) < 2, "内部の平均は変わらない（±2 HU）", { base: base.mean, smoothed: s15.mean });
    const same = await call<{ dataDiff: number; cacheDiff: number }>(v3d, "same()");
    check(same.dataDiff === 0 && same.cacheDiff === 0, "元の画素（描画用の配列・キャッシュ）は平滑化の前後でビット単位で同じ（計測値は変わらない）", same);
    const f15 = await call<{ rough: number; mean: number }>(v3d, `frame(${PS})`);
    check(f15.rough < f0.rough * 0.6, `描画の粗さが下がる（${f0.rough.toFixed(2)} → ${f15.rough.toFixed(2)}）`, { f0, f15 });
    await v3d.screenshot({ path: path.join(OUT_DIR, "1-sigma1.5.png") });

    console.log("\n[2] σ=3 mm と σ=0 へ戻す");
    await dialogSigma(v3d, 3);
    await waitDone(v3d);
    const s3 = await stats(v3d, BIG);
    const t3 = theory(3);
    check(s3.std / base.std > t3 * 0.8 && s3.std / base.std < t3 * 1.2 && s3.std < s15.std, `σ=3 では標準偏差がさらに下がり、理論比 ${t3.toFixed(4)} の ±20% 以内`, { ratio: s3.std / base.std, t3 });
    const f3 = await call<{ rough: number; mean: number }>(v3d, `frame(${PS})`);
    check(f3.rough < f15.rough, `σ が大きいほど描画が滑らか（${f15.rough.toFixed(2)} → ${f3.rough.toFixed(2)}）`);
    await v3d.screenshot({ path: path.join(OUT_DIR, "2-sigma3.png") });
    await dialogSigma(v3d, 0);
    await waitDone(v3d);
    const s0 = await stats(v3d, BIG);
    check(!s0.smoothed && s0.std === base.std && s0.mean === base.mean, "σ=0 で描画の入力が元の配列へ戻る", s0);
    await call(v3d, `frame(${PS})`);
    const back = (await v3d.evaluate("__sm.last")) as number[];
    const dBack = await v3d.evaluate(`__sm.diffLast(${JSON.stringify(frame0)})`) as number;
    check(dBack < 0.5, `σ=0 の描画は平滑化前と同じ（画素差の平均 ${dBack.toFixed(3)}）`, { dBack, n: back.length });
    check((await call<{ dataDiff: number; cacheDiff: number }>(v3d, "same()")).dataDiff === 0, "元の画素は最後まで同じ");

    console.log("\n[3] 連打・中止");
    await v3d.evaluate("window.__graphyDebug.setViewer3dSmoothing(0.5); window.__graphyDebug.setViewer3dSmoothing(3); window.__graphyDebug.setViewer3dSmoothing(1);");
    await waitDone(v3d);
    const rapid = await stats(v3d, BIG);
    const t1 = theory(1);
    check((await call<{ sigmaMm: number }>(v3d, "state()")).sigmaMm === 1 && rapid.std / base.std > t1 * 0.85 && rapid.std / base.std < t1 * 1.15, `速く 0.5→3→1 と変えると最後の σ=1 だけが残る（理論比 ${t1.toFixed(4)}）`, { ratio: rapid.std / base.std });
    await dialogSigma(v3d, 0);
    await waitDone(v3d);
    await dialogSigma(v3d, 3);
    const mid = await call<{ computing: boolean; progress: number }>(v3d, "state()");
    check(mid.computing, "σ=3 を始めた直後は計算中", mid);
    await v3d.getByTestId("smooth-cancel").click({ timeout: 5000 });
    const cancelled = await call<{ computing: boolean; sigmaMm: number }>(v3d, "state()");
    await v3d.waitForTimeout(2500);
    const afterCancel = await stats(v3d, BIG);
    check(!cancelled.computing && cancelled.sigmaMm === 0 && !afterCancel.smoothed, "［中止］で計算が止まり、元の描画（σ=0）に戻る。止めた計算の結果が後から入らない", { cancelled, afterCancel });
    await closeDialog(v3d);

    console.log("\n[4] 切り取りとの関係（平滑化 → 切る）");
    await v3d.evaluate("window.__graphyDebug.setViewer3dSmoothing(1.5)");
    await waitDone(v3d);
    const leftSm = await stats(v3d, LEFT);
    check(leftSm.smoothed && leftSm.mean > 350, "（前提）平滑化中、左の球は残っている", leftSm);
    await v3d.getByTestId("viewer3d-vcut-start").click();
    await drawLasso(v3d, LASSO);
    await waitDone(v3d);
    const cutSm = await stats(v3d, LEFT);
    const bigAfter = await stats(v3d, BIG);
    check(cutSm.smoothed && cutSm.mean < 100, "平滑化中に左の球を切ると、描画の入力にも切った結果が出る", { before: leftSm.mean, after: cutSm.mean });
    check(Math.abs(bigAfter.mean - s15.mean) < 2 && Math.abs(bigAfter.std - s15.std) / s15.std < 0.05, "切っていない一様球は平滑化したまま変わらない", { bigAfter, s15 });
    const whole1 = await stats(v3d, WHOLE);
    const dataCut = (await call<{ dataDiff: number; cacheDiff: number }>(v3d, "same()"));
    check(dataCut.dataDiff > 1000 && dataCut.cacheDiff === 0, "元の画素は切り取り（表示用の配列）だけが変わり、キャッシュは変わらない", dataCut);

    console.log("\n[5] 取消・やり直しが平滑化中の表示に反映される");
    await v3d.keyboard.press("Control+z");
    await waitDone(v3d);
    const undone = await stats(v3d, LEFT);
    check(undone.smoothed && undone.mean > 350, "Ctrl+Z で左の球が戻る（平滑化したまま）", undone);
    await v3d.keyboard.press("Control+Shift+Z");
    await waitDone(v3d);
    const redone = await stats(v3d, LEFT);
    const whole2 = await stats(v3d, WHOLE);
    check(redone.mean < 100 && Math.abs(whole2.mean - whole1.mean) < 1e-3 && Math.abs(whole2.std - whole1.std) < 1e-3, "やり直すと、切った直後と同じ表示の入力になる", { whole1, whole2 });

    console.log("\n[6] 平滑化 → 切る と 切る → 平滑化 の最終状態が同じ");
    await v3d.evaluate("window.__graphyDebug.setViewer3dSmoothing(0)");
    await waitDone(v3d);
    const cutOnly = await stats(v3d, LEFT);
    check(!cutOnly.smoothed && cutOnly.mean < 100, "σ=0 に戻すと、切った結果が元の画素で表示される", cutOnly);
    await v3d.evaluate("window.__graphyDebug.setViewer3dSmoothing(1.5)");
    await waitDone(v3d);
    const whole3 = await stats(v3d, WHOLE);
    check(Math.abs(whole3.mean - whole1.mean) < 1e-3 && Math.abs(whole3.std - whole1.std) < 1e-3, "切ってから平滑化しても、平滑化してから切った場合と全体の平均・標準偏差が同じ", { whole1, whole3 });
    await v3d.screenshot({ path: path.join(OUT_DIR, "3-cut-smoothed.png") });

    console.log("\n[7] VR に切り替えても平滑化が効く");
    await v3d.getByTestId("viewer3d-cut-done").click().catch(() => undefined);
    await v3d.locator('[data-testid="viewer3d-mode-vr"]').click();
    await v3d.waitForTimeout(2000);
    const vr = await stats(v3d, BIG);
    check(vr.smoothed && (await call<{ sigmaMm: number }>(v3d, "state()")).sigmaMm === 1.5, "モードを変えても平滑化の状態は保たれる", vr);
    await v3d.screenshot({ path: path.join(OUT_DIR, "4-vr-smoothed.png") });

    console.log("\n[8] 窓を閉じて開き直すと平滑化は『なし』（保存しない）");
    await v3d.close();
    await page.waitForTimeout(1000);
    v3d = await openViewer3d(driver);
    check(!(await stats(v3d, BIG)).smoothed && (await call<{ sigmaMm: number }>(v3d, "state()")).sigmaMm === 0, "開き直すと元の描画");
    await v3d.close();
  } finally {
    await driver.stop();
    fs.rmSync(work, { recursive: true, force: true });
  }
  if (summary() > 0) process.exitCode = 1;
}

void main();
