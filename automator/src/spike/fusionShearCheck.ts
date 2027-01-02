/*
 * 傾いて撮られた前景・間の空いた前景の重ね合わせが、2D でも MPR でも患者座標の位置の値になることを実アプリで確かめる。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/fusionShearCheck.ts
 * 前提: backend jar・python（numpy・pydicom）。出力は automator/.results/fusion-shear-check/。
 *
 * 判定: 前景の値は患者座標の 1 次式。背景の画素の患者座標は DICOM の幾何から決まるので、
 * 状態バーの前景値・重ねた canvas の灰色・MPR の断面の灰色の正解が決まる。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer, waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "fusion-shear-check");
let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}
const ONLY = (process.env.FUSION_CASES ?? "shear,gantry,gap").split(",");

type V3 = [number, number, number];
interface Case { dir: string; count: number; iop: number[]; zs: number[]; origins: V3[]; cols: number; rows: number; sx: number; sy: number }

const field = (p: V3) => 40000 + 100 * p[0] + 150 * p[1] + 200 * p[2];
const gray = (v: number) => Math.max(0, Math.min(255, ((v - 15000) / 50000) * 255));
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** 患者座標の点が前景の中（true）・外（false）・縁（null）。 */
function inside(c: Case, p: V3): boolean | null {
  const r = c.iop.slice(0, 3), col = c.iop.slice(3, 6);
  const n = [r[1] * col[2] - r[2] * col[1], r[2] * col[0] - r[0] * col[2], r[0] * col[1] - r[1] * col[0]];
  const w = dot(p, n);
  const ws = c.origins.map((o) => dot(o, n));
  if (w < ws[0] - 2.5 || w > ws[ws.length - 1] + 2.5) return false;
  if (w < ws[0] || w > ws[ws.length - 1]) return null;
  let i = 0;
  while (i + 2 < ws.length && ws[i + 1] <= w) i++;
  const f = (w - ws[i]) / (ws[i + 1] - ws[i]);
  const o = [0, 1, 2].map((a) => c.origins[i][a] + f * (c.origins[i + 1][a] - c.origins[i][a]));
  const d = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
  const u = dot(d, r) / c.sx, v = dot(d, col) / c.sy;
  if (u >= 0 && u <= c.cols - 1 && v >= 0 && v <= c.rows - 1) return true;
  return u < -0.8 || v < -0.8 || u > c.cols - 0.2 || v > c.rows - 0.2 ? false : null;
}

/** 2D の背景の画素 (x, y)（スライス k）の患者座標。 */
const bgPoint = (c: Case, k: number, x: number, y: number): V3 =>
  [0, 1, 2].map((a) => [-64, -64, c.zs[k]][a] + x * c.iop[a] + y * c.iop[3 + a]) as V3;

async function waitFor(cond: () => Promise<boolean>, ms = 20_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function openStudy(main: Page): Promise<void> {
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await openFirstSeriesInViewer(main, createStepRecorder());
}

async function openFused2d(driver: DesktopDriver, main: Page): Promise<Page> {
  const v = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
  v.on("dialog", (d) => void d.accept());
  await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
  await v.waitForTimeout(3_000);
  const tile = v.getByTestId("series-viewer-root").first();
  const box = (await tile.boundingBox())!;
  await v.getByText(/PT foreground/).first().dragTo(tile, { targetPosition: { x: box.width / 2, y: box.height / 2 } });
  await v.waitForTimeout(4_000);
  return v;
}

const OVERLAY = `Array.from(document.querySelectorAll("canvas")).find((c) => c.style.imageRendering === "pixelated" && c.width === 128 && c.height === 128)`;

const overlayRect = (v: Page) =>
  v.evaluate(`(() => { const c = ${OVERLAY}; if (!c) return null; const r = c.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`) as Promise<{ left: number; top: number; width: number; height: number } | null>;

const overlayData = (v: Page) =>
  v.evaluate(`(() => { const c = ${OVERLAY}; return c ? Array.from(c.getContext("2d").getImageData(0, 0, 128, 128).data) : null; })()`) as Promise<number[] | null>;

async function hover(v: Page, x: number, y: number): Promise<{ bg: number; fg: number; text: string }> {
  const r = (await overlayRect(v))!;
  await v.mouse.move(r.left + ((x + 0.5) * r.width) / 128, r.top + ((y + 0.5) * r.height) / 128);
  await v.waitForTimeout(250);
  const text = async (id: string) => ((await v.getByTestId(id).count()) ? await v.getByTestId(id).first().innerText() : "");
  const num = (s: string) => { const m = s.replace(/,/g, "").match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : NaN; };
  const fg = await text("status-value-fg");
  return { bg: num(await text("status-value")), fg: num(fg), text: fg };
}

const POINTS: [number, number][] = [];
for (const y of [12, 40, 64, 90, 116]) for (const x of [10, 45, 64, 85, 112]) POINTS.push([x, y]);

/** 今の断面で、状態バーの値と canvas の灰色を式と比べる。 */
async function check2d(v: Page, c: Case, label: string): Promise<number> {
  const k = (await hover(v, 64, 64)).bg;
  check(Number.isInteger(k) && k >= 0 && k < c.zs.length, `${label}: 背景の値から断面の番号が読める`, k);
  let asked = 0, maxErr = 0, shownOutside = 0;
  const samples: unknown[] = [];
  for (const [x, y] of POINTS) {
    const p = bgPoint(c, k, x, y);
    const at = inside(c, p);
    if (at === null) continue;
    const h = await hover(v, x, y);
    if (!at) { if (Number.isFinite(h.fg)) shownOutside++; continue; }
    asked++;
    const err = Number.isFinite(h.fg) ? Math.abs(h.fg - field(p)) : Infinity;
    maxErr = Math.max(maxErr, err);
    if (samples.length < 3) samples.push({ p: p.map((q) => Math.round(q * 10) / 10), want: Math.round(field(p)), got: h.text });
  }
  // 保存の丸め（slope 2）と表示の丸め
  check(asked >= 8 && maxErr <= 3 && shownOutside === 0, `${label}: 2D の状態バーの前景値が患者座標の値（z=${c.zs[k]}）`, { asked, maxErr, shownOutside, samples });

  const d = await overlayData(v);
  let n = 0, bad = 0;
  if (d) for (let y = 2; y < 128; y += 3) for (let x = 2; x < 128; x += 3) {
    const p = bgPoint(c, k, x, y);
    if (inside(c, p) !== true || gray(field(p)) < 2) continue;
    n++;
    const q = (y * 128 + x) * 4;
    if (d[q + 3] !== 255 || Math.abs(d[q] - gray(field(p))) > 1.5) bad++;
  }
  check(n > 200 && bad === 0, `${label}: 2D の重ねた灰色が患者座標の値`, { n, bad });
  return k;
}

async function engine(v: Page): Promise<{ engine: string; reason: string | null }> {
  const s = (await v.evaluate("window.__graphyDebug.getFusionResampleStats()")) as { engine: string; reason: string | null };
  return { engine: s.engine, reason: s.reason };
}

/** ホイールで別の断面へ（狙いの z の番号まで）。 */
async function scrollTo(v: Page, target: number): Promise<number> {
  for (let i = 0; i < 60; i++) {
    const k = (await hover(v, 64, 64)).bg;
    if (k === target) return k;
    await v.mouse.wheel(0, k < target ? 100 : -100);
    await v.waitForTimeout(350);
  }
  return (await hover(v, 64, 64)).bg;
}

async function checkMpr(driver: DesktopDriver, main: Page, c: Case, label: string): Promise<void> {
  const mpr = await driver.waitForNewPage(() => main.locator('button[title="MPR Viewer"]').click(), (u) => u.includes("mpr"));
  await mpr.getByTestId("mpr-3d-toggle").waitFor({ state: "visible", timeout: 120_000 });
  const painted = () => mpr.evaluate(() => Array.from(document.querySelectorAll('[data-testid="mpr-fusion-overlay"]'), (e) => Number((e as HTMLElement).dataset.painted)));
  await waitFor(async () => (await painted()).filter((q) => q > 0).length === 3, 30_000);
  await mpr.waitForTimeout(1_000);
  for (const [i, plane] of ["axial", "sagittal", "coronal"].entries()) {
    const samples = (await mpr.evaluate(`(() => {
      const over = document.querySelectorAll('[data-testid="mpr-fusion-overlay"]')[${i}];
      if (!over || !over.dataset.section) return [];
      const s = JSON.parse(over.dataset.section);
      const d = over.getContext("2d").getImageData(0, 0, over.width, over.height).data;
      const out = [];
      for (let y = 5; y < over.height - 5; y += 9) for (let x = 5; x < over.width - 5; x += 9) {
        const q = (y * over.width + x) * 4;
        out.push({ g: d[q], a: d[q + 3], w: [0, 1, 2].map((a) => s.origin[a] + (x + 0.5) * s.du[a] + (y + 0.5) * s.dv[a]) });
      }
      return out;
    })()`)) as { g: number; a: number; w: V3 }[];
    let n = 0, bad = 0;
    for (const s of samples) {
      if (inside(c, s.w) !== true || gray(field(s.w)) < 2) continue;
      n++;
      if (s.a !== 255 || Math.abs(s.g - gray(field(s.w))) > 1.5) bad++;
    }
    check(n > 50 && bad === 0, `${label}: MPR ${plane} も同じ式の値`, { n, bad });
  }
  await mpr.screenshot({ path: path.join(OUT, `${label}-mpr.png`) });
  await mpr.close();
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, "data"), { recursive: true });
  const cases = JSON.parse(execFileSync(process.env.GRAPHY_TEST_PYTHON ?? "python3",
    ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "fusionShearSynth.py"), path.join(OUT, "data")],
    { encoding: "utf8" })) as Record<string, Case>;
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "userdata")}`, "--force-device-scale-factor=1"] });
  const errors: string[] = [];
  try {
    await driver.start();
    const main = driver.page;
    await waitForMainScreenReady(main, 60_000);
    for (const name of ONLY) {
      const c = cases[name];
      console.log(`\n=== ${name} ===`);
      await resetDb(driver.ports.http);
      check((await importPaths(driver.ports.http, [c.dir])).imported === c.count, `${name}: CT と PT を取り込めた`);
      await openStudy(main);
      const v = await openFused2d(driver, main);
      v.on("pageerror", (e) => errors.push(`2D: ${e.message}`));
      check(await waitFor(async () => !!(await overlayRect(v))), `${name}: 2D に重ねた canvas がある`);
      // 間の空いた前景は z=0（CT の 16 枚目）が空きの中
      await scrollTo(v, 16);
      await v.waitForTimeout(3_000);
      await check2d(v, c, name);
      console.log(`  経路: ${JSON.stringify(await engine(v))}`);
      await v.screenshot({ path: path.join(OUT, `${name}-2d.png`) });
      await scrollTo(v, 22);
      await v.waitForTimeout(1_500);
      await check2d(v, c, `${name}(2)`);
      const e = await engine(v);
      if (name === "gap") console.log(`  経路（傾きなし）: ${JSON.stringify(e)}`);
      else check(e.engine === "cpu" && e.reason === "sheared", `${name}: 傾いた前景は CPU で描く（理由 sheared）`, e);
      const probe = await v.evaluate("window.__graphyDebug.probeFusionParity()");
      console.log(`  GPU と CPU の一致検査: ${probe === null ? "GPU で描いていないので無し" : JSON.stringify(probe)}`);
      if (probe) check((probe as { violations: number }).violations === 0, `${name}: GPU と CPU の一致検査 違反 0`);
      await checkMpr(driver, main, c, name);
      await v.close();
    }
    check(errors.length === 0, "画面のエラーが無い", errors.slice(0, 5));
  } finally {
    await driver.stop();
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(failures.length ? 1 : 0);
}

void main().catch((e) => {
  console.error(e);
  process.exit(2);
});
