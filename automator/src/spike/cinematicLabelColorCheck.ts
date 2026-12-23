/*
 * シネマティックモードで「ROI の色で体積を塗る」の実アプリ検査（Electron・実 3D ビューア）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… npx tsx src/spike/cinematicLabelColorCheck.ts
 *
 * 被写体: 大きい球（半径 30 mm）と、離れた小さい球 2 個（C・D。半径 8 mm）。値はどれも同じ。
 * ROI は描画と別に、患者座標（LPS mm）の式から作る:
 *   A（赤・番号 1）＝大きい球のうち斜めの平面の手前側、C（緑・番号 2）＝小さい球、B（青・番号 3）＝平面の向こう側。
 *   A と B の番号のあいだに C の番号があるので、番号を補間する描き方では A|B の境目に緑が出る。
 * 見ること:
 *   - 境目に第 3 の色（緑）が出ない。負例: 検査用の切替で番号を線形補間にすると、同じ帯に緑が出る
 *   - すき間が出ない（A と B を同じ色にした対照と、帯の暗い画素の割合が同じ）
 *   - ROI の外: ［元のまま］は元の描画、［消す］は背景
 *   - 色・不透明度・表示の切替は LUT だけを作り直す（3D テクスチャは上げ直さない）。ROI の追加・削除では上げ直す
 *   - 表示と格子の違う ROI（20° 回転・0.7 mm）が、患者座標で正しい所に載る（テクスチャの読み戻しを式と比べる）
 *   - オフに戻すと元の描画に戻る
 * 画面の位置は、撮った画像の球の輪郭から決める（パストレーサの行列は使わない）。
 *
 * CINE_LABEL_BASELINE=<png> を付けると、ROI の色に触らずにオフの描画だけを撮って終わる（旧コードとの比較用。
 * 旧コードの作業コピーにこのファイルを置いて走らせる）。CINE_LABEL_OLD_PNG=<png> を付けると、その画像と今のオフの描画を比べる。
 * 結果は 合格・失敗・未達 に分けて数える。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { exitWithSummary, exitWithGeomError } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "cinematic-label-color-check");
const FRAMES = Number(process.env.CINE_LABEL_FRAMES ?? "150");
/** 蓄積が止まる枚数（オーバーレイの上限）。ここまで待つと、同じ条件の 2 回の描画が同じ枚数になる。 */
const CONVERGED = 400;
const BASELINE = process.env.CINE_LABEL_BASELINE ?? "";
const OLD_PNG = process.env.CINE_LABEL_OLD_PNG ?? "";

type V3 = [number, number, number];
interface Res { id: string; status: "合格" | "失敗" | "未達"; label: string; measured?: unknown }
const items: Res[] = [];
function ok(cond: boolean, id: string, label: string, measured?: unknown): void {
  items.push({ id, status: cond ? "合格" : "失敗", label, measured });
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond ? "" : ` — 実測 ${JSON.stringify(measured)?.slice(0, 400)}`}`);
}
function notReached(id: string, label: string, why: string): void {
  items.push({ id, status: "未達", label, measured: why });
  console.log(`  [未達] ${label} — ${why}`);
}

// ── 被写体と ROI の式（患者座標 LPS mm）──
const N = 96;
const R_BIG = 30;
const C_CENTER: V3 = [34, 0, 34];
const D_CENTER: V3 = [-34, 0, 34];
const R_SMALL = 8;
const THETA = (25 * Math.PI) / 180;
const PLANE_N: V3 = [Math.cos(THETA), 0, Math.sin(THETA)]; // 視線（y）に平行な平面。画面では球の中心を通る斜めの線になる
const dist = (p: V3, c: V3) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]);
const side = (p: V3) => PLANE_N[0] * p[0] + PLANE_N[1] * p[1] + PLANE_N[2] * p[2];
// ROI は球より 1.5 mm 大きく取る（球の表面の部分容積のボクセルも ROI に入れる。外は空気で描かれない）。
const inA = (p: V3) => dist(p, [0, 0, 0]) <= R_BIG + 1.5 && side(p) < 0;
const inB = (p: V3) => dist(p, [0, 0, 0]) <= R_BIG + 1.5 && side(p) >= 0;
const inC = (p: V3) => dist(p, C_CENTER) <= R_SMALL + 1.5;
const inD = (p: V3) => dist(p, D_CENTER) <= R_SMALL + 1.5;

interface Geom { dims: V3; spacing: V3; origin: V3; direction: number[] }
/** 表示のボリュームの格子（ファントムの生成の式から。立方体の中心が原点・1 mm・軸平行）。 */
const DISPLAY: Geom = { dims: [N, N, N], spacing: [1, 1, 1], origin: [-(N - 1) / 2, -(N - 1) / 2, -(N - 1) / 2], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
function v2w(g: Geom, i: number, j: number, k: number): V3 {
  const d = g.direction, s = g.spacing, o = g.origin;
  return [
    o[0] + d[0] * i * s[0] + d[1] * j * s[1] + d[2] * k * s[2],
    o[1] + d[3] * i * s[0] + d[4] * j * s[1] + d[5] * k * s[2],
    o[2] + d[6] * i * s[0] + d[7] * j * s[1] + d[8] * k * s[2],
  ];
}
/** 式で決まる前景を、連（[開始, 長さ, …]）にする。 */
function runsOf(g: Geom, inside: (p: V3) => boolean): { runs: number[]; count: number } {
  const [nx, ny, nz] = g.dims;
  const runs: number[] = [];
  let count = 0;
  let start = -1;
  let idx = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, idx++) {
        const f = inside(v2w(g, i, j, k));
        if (f) count++;
        if (f && start < 0) start = idx;
        if (!f && start >= 0) { runs.push(start, idx - start); start = -1; }
      }
  if (start >= 0) runs.push(start, idx - start);
  return { runs, count };
}

function makePhantom(): string {
  const dir = path.join(OUT, "phantom");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const spheres = [
    { c: [0, 0, 0], r: R_BIG, v: 1200 },
    { c: C_CENTER, r: R_SMALL, v: 1200 },
    { c: D_CENTER, r: R_SMALL, v: 1200 },
  ];
  const r = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", String(N), "--patient-id", `PH-LBL-${Date.now() % 100000}`], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ファントム生成に失敗: ${r.stderr}`);
  return dir;
}

let drv: DesktopDriver;
const dbg = <T>(page: Page, expr: string): Promise<T> => page.evaluate(`window.__graphyDebug.${expr}`) as Promise<T>;

async function open3d(main: Page): Promise<Page> {
  const v3d = await drv.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
  v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${String(e).slice(0, 300)}`));
  v3d.on("console", (m) => { if (m.type() === "error") console.log(`  [3d console] ${m.text().slice(0, 300)}`); });
  await v3d.locator('[data-testid="viewer3d-mode-slab"]').waitFor({ timeout: 180_000 });
  await v3d.waitForTimeout(5000);
  await v3d.getByTestId("viewer3d-mode-vr").click();
  await v3d.getByTestId("viewer3d-vr-preset").selectOption("CT-Bone");
  await v3d.waitForTimeout(1500);
  // 前から見る: 患者の左（+x）が画面の右、頭（+z）が画面の上。
  const cam = await v3d.evaluate(() => (window as unknown as { __graphyDebug: { applyViewer3dCamera(c: unknown): unknown } }).__graphyDebug.applyViewer3dCamera({ direction: [0, 1, 0], up: [0, 0, 1], focalPoint: [0, 0, 0] }));
  console.log(`  視点: ${JSON.stringify(cam).slice(0, 200)}`);
  await v3d.waitForTimeout(1000);
  return v3d;
}
async function cineOn(v3d: Page): Promise<void> {
  await v3d.getByTestId("viewer3d-cinematic-toggle").click();
  for (let i = 0; i < 30; i++) {
    await v3d.waitForTimeout(500);
    if (await v3d.getByTestId("cine2-confirm-start").count()) await v3d.getByTestId("cine2-confirm-start").click();
    if (await v3d.getByTestId("cine2-resolution").count()) return;
  }
  throw new Error("シネマティックモードが始まらない");
}

interface Shot { w: number; h: number; px: Uint8Array; dpr: number; win: [number, number] }
/** 蓄積をやり直して frames 枚に達してから撮り、シネマティックの canvas の範囲の画素（RGBA）を返す。 */
async function shoot(v3d: Page, name: string, frames = FRAMES): Promise<Shot> {
  await v3d.mouse.move(5, 5); // ツールチップや強調を画面に残さない
  await v3d.evaluate("window.__graphyDebug.cine2SetSeed(0)"); // 種をそろえ、蓄積をやり直す
  const t0 = Date.now();
  for (;;) {
    await v3d.waitForTimeout(400);
    const n = (await dbg<number>(v3d, "cine2FrameCount()"));
    if (n >= frames) break;
    if (Date.now() - t0 > 300_000) throw new Error(`蓄積が ${frames} 枚に達しない（${n} 枚）`);
  }
  const png = await v3d.screenshot();
  fs.writeFileSync(path.join(OUT, `${name}.png`), png);
  await v3d.evaluate("globalThis.__name = (f) => f");
  const r = (await v3d.evaluate(async (b64) => {
    const rc = document.querySelector('[data-testid="cine2-canvas"]')!.getBoundingClientRect();
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
    const cv = document.createElement("canvas"); cv.width = bmp.width; cv.height = bmp.height;
    const ctx = cv.getContext("2d", { willReadFrequently: true })!; ctx.drawImage(bmp, 0, 0);
    const sx = cv.width / window.innerWidth, sy = cv.height / window.innerHeight;
    const x0 = Math.ceil(rc.left * sx), y0 = Math.ceil(rc.top * sy);
    const w = Math.floor(rc.width * sx) - 1, h = Math.floor(rc.height * sy) - 1;
    const d = ctx.getImageData(x0, y0, w, h).data;
    let s = "";
    for (let i = 0; i < d.length; i += 32768) s += String.fromCharCode(...d.subarray(i, i + 32768));
    return { w, h, b64: btoa(s), dpr: window.devicePixelRatio, win: [window.innerWidth, window.innerHeight] as [number, number] };
  }, png.toString("base64"))) as { w: number; h: number; b64: string; dpr: number; win: [number, number] };
  return { w: r.w, h: r.h, px: new Uint8Array(Buffer.from(r.b64, "base64")), dpr: r.dpr, win: r.win };
}

/** 画面の位置（球の中心と 1 mm あたりの画素数）。撮った画像の輪郭から決める。 */
/** 画像の下端の、表示部品（解像度・進み具合）が重なる帯の高さ（画素）。位置決めと画像の差の計算から外す。 */
const BADGE_PX = 90;
interface Screen { cx: number; cy: number; pxPerMm: number }
const lum = (s: Shot, x: number, y: number) => { const i = (y * s.w + x) * 4; return Math.max(s.px[i], s.px[i + 1], s.px[i + 2]); };
function locate(s: Shot): Screen {
  // 小さい球は上にあるので、画像の中ほどから下にある明るい画素（＝大きい球）の外接箱を取る。
  // 下端には解像度・進み具合の表示が重なるので、そこは見ない。
  let x0 = s.w, x1 = -1, y1 = -1;
  for (let y = Math.floor(s.h * 0.4); y < s.h - BADGE_PX; y++) for (let x = 0; x < s.w; x++) if (lum(s, x, y) > 24) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y > y1) y1 = y; }
  const r = (x1 - x0 + 1) / 2;
  return { cx: (x0 + x1) / 2, cy: y1 - r + 0.5, pxPerMm: r / R_BIG };
}
/** 患者座標（視線に垂直な面の x・z）→ 画像の画素。前から見るので、+x が右、+z が上。 */
const toPx = (sc: Screen, x: number, z: number): [number, number] => [sc.cx + x * sc.pxPerMm, sc.cy - z * sc.pxPerMm];
type Cls = "red" | "green" | "blue" | "dark" | "other";
function classify(s: Shot, x: number, y: number): Cls {
  const i = (y * s.w + x) * 4;
  const r = s.px[i], g = s.px[i + 1], b = s.px[i + 2];
  if (Math.max(r, g, b) < 16) return "dark";
  if (g > r + 30 && g > b + 30) return "green";
  if (r > g + 30 && r > b + 30) return "red";
  if (b > r + 30 && b > g + 30) return "blue";
  return "other";
}
interface Tally { n: number; red: number; green: number; blue: number; dark: number; other: number; mean: number }
function tally(s: Shot, pick: (x: number, y: number) => boolean): Tally {
  const t: Tally = { n: 0, red: 0, green: 0, blue: 0, dark: 0, other: 0, mean: 0 };
  for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) {
    if (!pick(x, y)) continue;
    t.n++; t[classify(s, x, y)]++; t.mean += lum(s, x, y);
  }
  t.mean /= Math.max(1, t.n);
  return t;
}
/** 境目の線からの符号付き距離（画素。正が B の側）と、球の中心からの距離（mm）。 */
function regions(sc: Screen) {
  const d = (x: number, y: number) => (x - sc.cx) * Math.cos(THETA) - (y - sc.cy) * Math.sin(THETA);
  const rMm = (x: number, y: number) => Math.hypot(x - sc.cx, y - sc.cy) / sc.pxPerMm;
  const disk = (c: V3, r: number) => { const [px, py] = toPx(sc, c[0], c[2]); return (x: number, y: number) => Math.hypot(x - px, y - py) <= r * sc.pxPerMm; };
  return {
    band: (x: number, y: number) => Math.abs(d(x, y)) <= 2 && rMm(x, y) <= R_BIG * 0.8,
    sideA: (x: number, y: number) => d(x, y) < -8 && rMm(x, y) <= R_BIG * 0.7,
    sideB: (x: number, y: number) => d(x, y) > 8 && rMm(x, y) <= R_BIG * 0.7,
    c: disk(C_CENTER, R_SMALL * 0.6),
    d: disk(D_CENTER, R_SMALL * 0.6),
    // 球のどれにも掛からない所（背景）
    bg: disk([0, 0, -40], 4),
  };
}
function maxDiff(a: Shot, b: Shot): { max: number; mean: number; over: number } {
  let max = 0, sum = 0, over = 0;
  const n = Math.min(a.px.length, b.px.length) - BADGE_PX * a.w * 4;
  for (let i = 0; i < n; i++) { const dd = Math.abs(a.px[i] - b.px[i]); if (dd > max) max = dd; if (dd > 1) over++; sum += dd; }
  return { max, mean: sum / n, over };
}

interface Labels { on: boolean; ids: string[]; dims: V3 | null; bytes: number; uploads: number; lutUploads: number; state: string }
const labels = (v3d: Page) => dbg<Labels | null>(v3d, "cine2Labels()");
const statusEl = (v3d: Page) => v3d.getByTestId("viewer3d-label-status");
async function waitState(v3d: Page, state: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if ((await statusEl(v3d).count()) && (await statusEl(v3d).getAttribute("data-state")) === state) return;
    await v3d.waitForTimeout(200);
  }
  throw new Error(`状態が ${state} にならない（${(await statusEl(v3d).count()) ? await statusEl(v3d).getAttribute("data-state") : "行なし"}）`);
}
/** React の入力（色・スライダー）を、画面の入口（input／change イベント）で動かす。 */
async function setInput(v3d: Page, testid: string, value: string): Promise<void> {
  await v3d.evaluate(({ testid, value }) => {
    const el = document.querySelector(`[data-testid="${testid}"]`) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, { testid, value });
  await v3d.waitForTimeout(300);
}
const addRuns = (v3d: Page, g: Geom, inside: (p: V3) => boolean, name: string) => {
  const { runs, count } = runsOf(g, inside);
  if (count === 0) throw new Error(`ROI ${name} が空`);
  return v3d.evaluate(({ g, runs, name }) => (window as unknown as { __graphyDebug: { addRoiRunsForTest3d(g: unknown, r: number[], n: string): string | null } }).__graphyDebug.addRoiRunsForTest3d(g, runs, name), { g, runs, name });
};

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const dir = makePhantom();
  const userData = process.env.GRAPHY_AUTOMATOR_USER_DATA_DIR;
  drv = new DesktopDriver({}, userData ? { extraElectronArgs: [`--user-data-dir=${userData}`] } : {});
  await drv.start();
  try {
    await resetDb(drv.ports.http);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".dcm")).sort().map((f) => path.join(dir, f));
    const imp = await importPaths(drv.ports.http, files);
    ok(imp.imported === files.length && imp.failed === 0, "import", `ファントム ${files.length} 枚を取り込めた`, imp);
    const main = drv.page;
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    for (let n = 1; n <= 3; n++) {
      await main.reload().catch(() => {});
      try { await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 40_000 }); break; } catch (e) { if (n === 3) throw e; }
    }
    await openFirstSeriesInViewer(main, createStepRecorder());
    const v3d = await open3d(main);

    if (BASELINE) {
      await cineOn(v3d);
      await dbg(v3d, "forceCinematicScale(1)");
      const s = await shoot(v3d, "baseline-off", CONVERGED);
      fs.copyFileSync(path.join(OUT, "baseline-off.png"), BASELINE);
      fs.writeFileSync(`${BASELINE}.rgba`, s.px);
      fs.writeFileSync(`${BASELINE}.json`, JSON.stringify({ w: s.w, h: s.h, dpr: s.dpr, win: s.win }));
      ok(s.dpr === 1, "baseline-shot", `オフの描画を撮った（${s.w}×${s.h}・拡大率 ${s.dpr}）`, s.win);
      return;
    }

    console.log("\n[1] 空の状態（ROI 0 件）");
    const cb = v3d.getByTestId("viewer3d-label-coloring");
    ok((await cb.count()) === 1 && (await cb.isDisabled()), "empty-disabled", "ROI が無いあいだ、チェックは押せない");
    ok((await statusEl(v3d).getAttribute("data-state")) === "empty" && /ROI/.test((await statusEl(v3d).textContent()) ?? ""), "empty-hint", `案内が出る（${await statusEl(v3d).textContent()}）`);
    await v3d.screenshot({ path: path.join(OUT, "00-empty.png") });

    console.log("\n[2] オフの描画（基準）");
    await cineOn(v3d);
    await dbg(v3d, "forceCinematicScale(1)");
    const off = await shoot(v3d, "01-off", CONVERGED);
    ok(off.dpr === 1 && off.w > 300 && off.h > 300, "shot-size", `撮影の大きさ ${off.w}×${off.h}・拡大率 ${off.dpr}・窓 ${off.win.join("×")}`, off);
    const sc = locate(off);
    const rg = regions(sc);
    console.log(`  球の中心 (${sc.cx.toFixed(1)}, ${sc.cy.toFixed(1)})・${sc.pxPerMm.toFixed(3)} px/mm`);
    const offC = tally(off, rg.c), offD = tally(off, rg.d), offBg = tally(off, rg.bg), offA = tally(off, rg.sideA);
    ok(offC.mean > 40 && offD.mean > 40 && offA.mean > 40 && offBg.mean < 8, "subject-visible", `（前提）3 つの球が予測した位置に写り、背景は暗い（A の側 ${offA.mean.toFixed(1)}・C ${offC.mean.toFixed(1)}・D ${offD.mean.toFixed(1)}・背景 ${offBg.mean.toFixed(1)}）`, { offA, offC, offD, offBg, sc });
    ok(offA.green === 0 && offA.red === 0 && offA.blue === 0, "off-no-color", "（前提）オフの描画に赤・緑・青の画素は無い", offA);
    const off2 = await shoot(v3d, "01b-off-again", CONVERGED);
    const floor = maxDiff(off, off2);
    console.log(`  同じ条件で 2 回撮った差（雑音の床）: 最大 ${floor.max}・平均 ${floor.mean.toFixed(4)}`);
    if (OLD_PNG) {
      const meta = JSON.parse(fs.readFileSync(`${OLD_PNG}.json`, "utf8")) as { w: number; h: number };
      const old: Shot = { w: meta.w, h: meta.h, px: new Uint8Array(fs.readFileSync(`${OLD_PNG}.rgba`)), dpr: 1, win: [0, 0] };
      const d = maxDiff(off, old);
      ok(old.w === off.w && old.h === off.h && d.max <= Math.max(1, floor.max), "old-code-match", `オフの描画は、旧コード（その場でビルドして撮った物）と一致（差の最大 ${d.max}/255・平均 ${d.mean.toFixed(4)}。同じコードを 2 回撮った差の最大 ${floor.max}）`, { d, floor, old: [old.w, old.h], now: [off.w, off.h] });
    } else notReached("old-code-match", "オフの描画が旧コードと画素で一致", "CINE_LABEL_OLD_PNG（旧コードで撮った画像）が渡されていない");
    const benchOff = await dbg<{ k: number; ms: number }[] | null>(v3d, "benchCinematicFrames([1])");

    console.log("\n[3] ROI を足して、既定のままチェックを入れる");
    const idA = await addRuns(v3d, DISPLAY, inA, "A");
    const idC = await addRuns(v3d, DISPLAY, inC, "C");
    const idB = await addRuns(v3d, DISPLAY, inB, "B");
    ok(!!idA && !!idB && !!idC, "roi-added", "ROI を 3 つ足せた（A・C・B の順＝番号 1・2・3）", { idA, idC, idB });
    await v3d.waitForTimeout(500);
    ok(!(await cb.isDisabled()), "enabled-after-roi", "ROI があるとチェックを押せる");
    const before = await labels(v3d);
    ok(before !== null && before.on === false && before.uploads === 0, "off-untouched", "チェックを入れるまで、番号のテクスチャは載せない", before);
    await cb.click();
    await waitState(v3d, "ok");
    const l1 = (await labels(v3d))!;
    ok(l1.on && JSON.stringify(l1.ids) === JSON.stringify([idA, idC, idB]) && l1.uploads === 1, "labels-on", `番号のテクスチャが載った（${l1.dims?.join("×")}・${l1.bytes} バイト・上げた回数 ${l1.uploads}）`, l1);
    ok(JSON.stringify(l1.dims) === JSON.stringify([N, N, N]) && l1.bytes === N * N * N, "labels-dims", "番号のテクスチャは値のテクスチャと同じ寸法・1 ボクセル 1 バイト", l1);
    const stTxt = (await statusEl(v3d).textContent()) ?? "";
    ok(Number(/ROI\s*(\d+)\s*件/.exec(stTxt)?.[1]) === 3, "status-count", `状態の行の件数は 3（${stTxt}）`);
    const def = await shoot(v3d, "02-default-colors");
    const dDef = maxDiff(off, def);
    ok(dDef.mean > floor.mean * 5 + 0.05, "default-path-changes", `既定のまま（色・不透明度に触らない）でも描画が変わる（オフとの差の平均 ${dDef.mean.toFixed(3)}・床 ${floor.mean.toFixed(4)}）`, { dDef, floor });

    console.log("\n[4] 色と不透明度を画面で変える（LUT だけ作り直す）");
    await setInput(v3d, `scene3d-color-${idA}`, "#ff0000");
    await setInput(v3d, `scene3d-color-${idC}`, "#00ff00");
    await setInput(v3d, `scene3d-color-${idB}`, "#0000ff");
    for (const id of [idA, idC, idB]) await setInput(v3d, `scene3d-opacity-${id}`, "1");
    const l2 = (await labels(v3d))!;
    ok(l2.uploads === l1.uploads && l2.lutUploads > l1.lutUploads, "style-lut-only", `色・不透明度の変更では 3D テクスチャを上げ直さない（上げた回数 ${l1.uploads}→${l2.uploads}、LUT ${l1.lutUploads}→${l2.lutUploads}）`, { l1, l2 });
    const col = await shoot(v3d, "03-colors");
    const a = tally(col, rg.sideA), b = tally(col, rg.sideB), c = tally(col, rg.c), dKeep = tally(col, rg.d);
    ok(a.red / a.n > 0.95 && b.blue / b.n > 0.95, "sides", `平面の手前側は赤、向こう側は青（赤 ${(100 * a.red / a.n).toFixed(1)}%・青 ${(100 * b.blue / b.n).toFixed(1)}%）`, { a, b });
    ok(c.green / c.n > 0.95, "c-green", `小さい球 C は緑（${(100 * c.green / c.n).toFixed(1)}%。緑の判定が効くことの正例）`, c);
    const band = tally(col, rg.band);
    // 対照: C の表示を外す（番号は変わらず、緑の層が無くなる）
    await v3d.getByTestId(`scene3d-visible-${idC}`).click();
    await v3d.waitForTimeout(300);
    const ctl = await shoot(v3d, "04-control-c-hidden");
    const ctlBand = tally(ctl, rg.band), ctlC = tally(ctl, rg.c);
    ok(ctlC.green === 0 && ctlC.mean > 40, "hidden-is-outside", `表示を外した ROI の所は、元の色で描かれる（緑 ${ctlC.green}・明るさ ${ctlC.mean.toFixed(1)}）`, ctlC);
    await v3d.getByTestId(`scene3d-visible-${idC}`).click();
    await v3d.waitForTimeout(300);
    ok(band.n > 300 && band.green <= ctlBand.green, "no-third-color", `境目の帯（±2 画素・${band.n} 画素）に緑が出ない（緑 ${band.green}。C を外した対照 ${ctlBand.green}）。帯の内訳 赤 ${band.red}・青 ${band.blue}・暗 ${band.dark}・他 ${band.other}`, { band, ctlBand });

    console.log("\n[5] 負例: 番号を線形補間にすると、境目に緑が出る");
    await dbg(v3d, 'cine2LabelFilter("linear")');
    const lin = await shoot(v3d, "05-negative-linear");
    const linBand = tally(lin, rg.band);
    ok(linBand.green > band.n * 0.05 && linBand.green > 10 * (band.green + 1), "negative-linear", `番号を補間する描き方では、同じ帯に緑が出る（緑 ${linBand.green}／${linBand.n} 画素。検査が落ちることの確認）`, linBand);
    await dbg(v3d, 'cine2LabelFilter("nearest")');
    const back = await shoot(v3d, "06-nearest-again");
    const backBand = tally(back, rg.band);
    ok(backBand.green <= ctlBand.green, "nearest-again", `補間なしに戻すと緑が消える（緑 ${backBand.green}）`, backBand);
    notReached("negative-fake-volume", "負例: 番号を画素値に置き換えたボリューム＋1 本の LUT（今の回避策）で境目に別の色が出る", "任意の色の伝達関数を画面から作る手順をこの検査に組んでいない。同じ仕組み（番号の補間で中間の番号を通る）は、線形補間の負例で確かめた");

    console.log("\n[6] すき間が出ない（A と B を同じ色にした対照と比べる）・取り消し");
    await setInput(v3d, `scene3d-color-${idB}`, "#ff0000");
    const one = await shoot(v3d, "07-control-one-color");
    const oneBand = tally(one, rg.band);
    // 暗い画素＝対照の帯の明るさの中央値の半分より暗い画素
    const lums: number[] = [];
    for (let y = 0; y < one.h; y++) for (let x = 0; x < one.w; x++) if (rg.band(x, y)) lums.push(lum(one, x, y));
    lums.sort((p, q) => p - q);
    const half = lums[lums.length >> 1] / 2;
    const darkFrac = (s: Shot) => { let n = 0, dk = 0; for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) if (rg.band(x, y)) { n++; if (lum(s, x, y) < half) dk++; } return dk / n; };
    const fOne = darkFrac(one), fTwo = darkFrac(col);
    ok(oneBand.red / oneBand.n > 0.95, "one-color-control", `（前提）対照では帯がすべて赤（${(100 * oneBand.red / oneBand.n).toFixed(1)}%）`, oneBand);
    ok(fTwo <= fOne + 0.01, "no-gap", `境目の帯の暗い画素の割合は、1 色の対照と同じ（2 色 ${(100 * fTwo).toFixed(2)}%・1 色 ${(100 * fOne).toFixed(2)}%。しきい値は対照の中央値の半分 ${half.toFixed(1)}）`, { fOne, fTwo, half });
    const l3 = (await labels(v3d))!;
    await v3d.getByTestId("scene3d-undo").click();
    await v3d.waitForTimeout(400);
    const undone = await shoot(v3d, "08-undo-color");
    const ub = tally(undone, rg.sideB);
    const l4 = (await labels(v3d))!;
    ok(ub.blue / ub.n > 0.95 && l4.uploads === l3.uploads, "undo-color", `↶ で B の色が青に戻る（青 ${(100 * ub.blue / ub.n).toFixed(1)}%。3D テクスチャは上げ直さない）`, { ub, l3, l4 });

    console.log("\n[7] ROI の外: ［元のまま］と［消す］");
    ok(Math.abs(dKeep.mean - offD.mean) <= Math.max(3, offD.mean * 0.05) && dKeep.green + dKeep.red + dKeep.blue === 0, "outside-keep", `［元のまま］: ROI の無い球 D は、オフの描画と同じ（明るさ ${dKeep.mean.toFixed(1)}・オフ ${offD.mean.toFixed(1)}）`, { dKeep, offD });
    await v3d.getByTestId("viewer3d-label-outside-hide").click();
    await v3d.waitForTimeout(300);
    const hide = await shoot(v3d, "09-outside-hide");
    const hD = tally(hide, rg.d), hC = tally(hide, rg.c), hA = tally(hide, rg.sideA);
    const l5 = (await labels(v3d))!;
    ok(hD.mean < 8 && hD.dark / hD.n > 0.95, "outside-hide", `［消す］: D は背景になる（明るさ ${hD.mean.toFixed(1)}）`, hD);
    ok(hC.green / hC.n > 0.95 && hA.red / hA.n > 0.95 && l5.uploads === l4.uploads, "outside-hide-keeps-roi", "［消す］でも ROI の中（A・C）は残る。3D テクスチャは上げ直さない", { hC, hA, l5 });
    await v3d.getByTestId("viewer3d-label-outside-keep").click();

    console.log("\n[8] 不透明度と表示の切替");
    await setInput(v3d, `scene3d-opacity-${idA}`, "0");
    const op0 = await shoot(v3d, "10-a-opacity-0");
    const o0 = tally(op0, rg.sideA);
    ok(o0.red / o0.n < 0.02, "opacity-zero", `A の不透明度を 0 にすると、A の側から赤が消える（赤 ${(100 * o0.red / o0.n).toFixed(1)}%）`, o0);
    await setInput(v3d, `scene3d-opacity-${idA}`, "1");
    await v3d.getByTestId(`scene3d-visible-${idA}`).click();
    await v3d.waitForTimeout(300);
    const visOff = await shoot(v3d, "11-a-hidden");
    const vo = tally(visOff, rg.sideA);
    ok(vo.red === 0 && vo.mean > 40, "visible-off", `A の表示を外すと、A の所は元の色で描かれる（赤 ${vo.red}・明るさ ${vo.mean.toFixed(1)}）`, vo);
    await v3d.getByTestId(`scene3d-visible-${idA}`).click();
    const l6 = (await labels(v3d))!;
    ok(l6.uploads === l5.uploads, "style-no-upload", `不透明度・表示の切替でも 3D テクスチャは上げ直さない（${l6.uploads} 回のまま）`, l6);

    console.log("\n[9] 表示と格子の違う ROI（20° 回転・0.7 mm）");
    const cs = Math.cos((20 * Math.PI) / 180), sn = Math.sin((20 * Math.PI) / 180);
    const ROT: Geom = { dims: [40, 40, 40], spacing: [0.7, 0.7, 0.7], origin: [0, 0, 0], direction: [cs, -sn, 0, sn, cs, 0, 0, 0, 1] };
    // 格子の中心を D の中心に合わせる
    const mid = v2w(ROT, 19.5, 19.5, 19.5);
    ROT.origin = [D_CENTER[0] - mid[0], D_CENTER[1] - mid[1], D_CENTER[2] - mid[2]];
    const idE = await addRuns(v3d, ROT, inD, "E");
    await waitState(v3d, "ok");
    for (let i = 0; i < 50 && (await labels(v3d))!.ids.length !== 4; i++) await v3d.waitForTimeout(200);
    const l7 = (await labels(v3d))!;
    ok(l7.ids.length === 4 && l7.ids[3] === idE && l7.uploads === l6.uploads + 1, "add-uploads", `ROI を足すと 3D テクスチャを 1 回上げ直す（${l6.uploads}→${l7.uploads}・ROI ${l7.ids.length} 件）`, l7);
    // 読み戻し: 番号 4 の所を式と比べる（面から ROI のボクセルの対角の半分以内は除く）
    const tol = (Math.sqrt(3) * 0.7) / 2 + 1e-6;
    let checked = 0, wrong = 0, fg = 0, otherWrong = 0;
    for (let k = 0; k < N; k++) {
      const layer = await v3d.evaluate((z) => (window as unknown as { __graphyDebug: { cine2ReadLabelLayer(z: number): number[] | null } }).__graphyDebug.cine2ReadLabelLayer(z), k);
      if (!layer) throw new Error(`番号の層 ${k} を読めない`);
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const p = v2w(DISPLAY, i, j, k);
        const got = layer[j * N + i];
        if (got === 4) fg++;
        // 同じ格子の ROI（A・C・B）は 1 ボクセルも違わない
        const want = inC(p) ? 2 : inA(p) ? 1 : inB(p) ? 3 : 0;
        if (got !== 4 && want !== 0 && got !== want) otherWrong++;
        if (Math.abs(dist(p, D_CENTER) - (R_SMALL + 1.5)) <= tol) continue;
        checked++;
        if ((got === 4) !== inD(p)) wrong++;
      }
    }
    ok(fg > 2000 && wrong === 0, "regrid-readback", `GPU の番号のテクスチャを読み戻すと、回転した格子の ROI が式どおりの所にある（番号 4 が ${fg} ボクセル・比べた ${checked} ボクセル中 不一致 ${wrong}）`, { fg, checked, wrong });
    ok(otherWrong === 0, "same-grid-readback", `同じ格子の ROI（A・C・B）は、読み戻しが式と 1 ボクセルも違わない（不一致 ${otherWrong}）`, { otherWrong });
    await setInput(v3d, `scene3d-color-${idE}`, "#ffff00");
    await setInput(v3d, `scene3d-opacity-${idE}`, "1");
    const reg = await shoot(v3d, "12-rotated-roi");
    const e = tally(reg, rg.d);
    ok(e.other / e.n > 0.9 && e.mean > 80, "regrid-visible", `回転した格子の ROI（黄）が、球 D の位置に描かれる（黄＝他 ${(100 * e.other / e.n).toFixed(1)}%・明るさ ${e.mean.toFixed(1)}）`, e);
    const benchOn = await dbg<{ k: number; ms: number }[] | null>(v3d, "benchCinematicFrames([1])");
    await v3d.getByTestId(`scene3d-delete-${idE}`).click();
    for (let i = 0; i < 50 && (await labels(v3d))!.ids.length !== 3; i++) await v3d.waitForTimeout(200);
    const l8 = (await labels(v3d))!;
    ok(l8.ids.length === 3 && l8.uploads === l7.uploads + 1, "delete-uploads", `ROI を消すと 3D テクスチャを 1 回上げ直す（${l7.uploads}→${l8.uploads}・ROI ${l8.ids.length} 件）`, l8);

    console.log("\n[10] オフに戻す");
    await cb.click();
    await v3d.waitForTimeout(500);
    const l9 = (await labels(v3d))!;
    const offAgain = await shoot(v3d, "13-off-again", CONVERGED);
    const dOff = maxDiff(off, offAgain);
    ok(!l9.on && dOff.max <= Math.max(1, floor.max), "off-restores", `チェックを外すと、最初のオフの描画に戻る（差の最大 ${dOff.max}/255。床 ${floor.max}）`, { dOff, floor, l9 });
    console.log(`  1 フレームの時間（縮小なし）: オフ ${JSON.stringify(benchOff)}・オン ${JSON.stringify(benchOn)}`);
    fs.writeFileSync(path.join(OUT, "bench.json"), JSON.stringify({ benchOff, benchOn }));
    await v3d.screenshot({ path: path.join(OUT, "14-panel.png") });
    await v3d.close().catch(() => {});
  } finally {
    await drv.stop().catch(() => {});
    fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(items, null, 1));
  }
  const n = (s: string) => items.filter((i) => i.status === s).length;
  console.log(`\n合格 ${n("合格")} / 失敗 ${n("失敗")} / 未達 ${n("未達")}`);
  for (const i of items.filter((x) => x.status === "失敗")) console.log(`  失敗: ${i.label} — 実測 ${JSON.stringify(i.measured)?.slice(0, 300)}`);
  exitWithSummary({ name: "CineLabelColor", passed: n("合格"), failures: items.filter((x) => x.status === "失敗").map((x) => x.id), unreached: items.filter((x) => x.status === "未達").map((x) => x.id), neg: false });
}
main().catch((e) => exitWithGeomError("CineLabelColor", e));
