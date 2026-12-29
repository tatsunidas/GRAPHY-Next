/*
 * 実機検証: Slicer の「断面に追従」と、プラグインが指定した断面（host の openReslice）。
 * 合成の PET（値が患者座標の一次式・傾斜なし）で、正面の面の画素の濃さが、指定の平面の位置の真値と
 * 一次の関係になることを確かめる（位置か向きが違えば残差が大きくなる）。
 *
 * 実行: cd automator && npx tsx src/spike/slicerFollowCheck.ts [--tilted]（--tilted はガントリ傾斜の合成データ）
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const TILTED = process.argv.includes("--tilted");
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "slicer-follow-check");
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const truth = (p: number[]) => 2500 + 20 * p[0] - 30 * p[1] + 5 * p[2];

type V3 = [number, number, number];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => { const n = Math.hypot(...a); return [a[0] / n, a[1] / n, a[2] / n]; };
const ORIGIN: V3 = [31.5, 38, 28.5];
const NORMAL = unit([1, 2, 2]);
const ROW = unit([2, -1, 0]);
const COL = cross(NORMAL, ROW);
const FOV: [number, number] = [30, 24];

/** 面の SVG にある四隅の丸（左上・右上・右下・左下、パネル画素）と canvas の大きさ。 */
async function panel(s: Page, index: number) {
  return s.evaluate((i) => {
    const canvas = document.querySelectorAll("canvas")[i] as HTMLCanvasElement;
    const svg = canvas.parentElement!.querySelector("svg")!;
    const circles = Array.from(svg.querySelectorAll("circle")).map((c) => [Number(c.getAttribute("cx")), Number(c.getAttribute("cy"))]);
    return { corners: circles.slice(0, 4), center: circles[4], width: canvas.width, height: canvas.height, url: canvas.toDataURL() };
  }, index);
}

const aligned = (c: number[][]) =>
  Math.abs(c[0][1] - c[1][1]) < 0.5 && Math.abs(c[2][1] - c[3][1]) < 0.5 && Math.abs(c[0][0] - c[3][0]) < 0.5 && Math.abs(c[1][0] - c[2][0]) < 0.5;

/** 正面の面の FOV 内の濃さを、指定の平面の位置の真値に一次式で当てはめた残差（階調）。 */
async function fitFront(s: Page) {
  const p = await panel(s, 0);
  const [tl, tr, br] = p.corners;
  const pxMm = FOV[0] / (tr[0] - tl[0]);
  const points: [number, number][] = [];
  for (let i = 1; i < 8; i++) for (let j = 1; j < 8; j++) points.push([tl[0] + ((tr[0] - tl[0]) * i) / 8, tl[1] + ((br[1] - tl[1]) * j) / 8]);
  const grays = (await s.evaluate((pts) => {
    const canvas = document.querySelectorAll("canvas")[0] as HTMLCanvasElement;
    const ctx = canvas.getContext("2d")!;
    return pts.map(([x, y]) => ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data[0]);
  }, points)) as number[];
  const pairs = points.map(([x, y], k) => {
    const dx = (Math.round(x) - p.center[0]) * pxMm, dy = (Math.round(y) - p.center[1]) * pxMm;
    return [truth([0, 1, 2].map((q) => ORIGIN[q] + ROW[q] * dx + COL[q] * dy)), grays[k]];
  }).filter(([, g]) => g > 0 && g < 255);
  const mean = (i: number) => pairs.reduce((a, q) => a + q[i], 0) / pairs.length;
  const mx = mean(0), my = mean(1);
  const slope = pairs.reduce((a, q) => a + (q[0] - mx) * (q[1] - my), 0) / pairs.reduce((a, q) => a + (q[0] - mx) ** 2, 0);
  const worst = Math.max(...pairs.map(([x, g]) => Math.abs(g - (my + slope * (x - mx)))));
  return { used: pairs.length, slope, worst, spread: Math.max(...pairs.map((q) => q[1])) - Math.min(...pairs.map((q) => q[1])), pxMm };
}

const markers = (s: Page, axis: string) =>
  s.evaluate((a) => ["top", "right", "bottom", "left"].map((side) => document.querySelector(`[data-testid="slicer-marker-${a}-${side}"]`)?.textContent ?? ""), axis);
const fields = (s: Page) => s.evaluate(() => Array.from(document.querySelectorAll('input[type="number"]')).slice(0, 6).map((e) => (e as HTMLInputElement).value));

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  const data = path.join(OUT_DIR, "dicom");
  execFileSync(process.env.GRAPHY_TEST_PYTHON ?? "python3",
    [path.join(AUTOMATOR_ROOT, "scripts", "make-linear-field-pet.py"), data, ...(TILTED ? [] : ["--no-tilt"])]);
  const plugin = path.join(DESKTOP_RUN_DATA_DIR, "plugins", "host-save-check");
  fs.rmSync(plugin, { recursive: true, force: true });
  fs.cpSync(path.join(AUTOMATOR_ROOT, "plugins", "host-save-check"), plugin, { recursive: true });

  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    check((await importPaths(driver.ports.http, [data])).imported === 20, "合成データを取り込めた");
    const main = driver.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await sleep(2000);
    const later = main.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await openFirstSeriesInViewer(main, createStepRecorder());
    const v: Page = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await sleep(2500);
    await v.getByTestId("viewer2d-menu-plugins").click();
    await v.getByTestId("plugin-item-host-save-check").click();
    await v.waitForFunction("!!window.__hs", undefined, { timeout: 15_000 });
    await v.evaluate("window.__name = (f) => f");
    const series = (await v.evaluate("window.__hs.getTargets()[0].seriesUid")) as string;
    const open = (normal: V3, row: V3) =>
      v.evaluate(([se, o, n, r, f]) => (window as any).__hs.openReslice({ source: { seriesUid: se }, plane: { origin: o, normal: n, rowDir: r }, fovMm: f }),
        [series, ORIGIN, normal, row, FOV] as const) as Promise<{ ok: boolean; error?: string }>;

    console.log("\n[1] 指定した断面で開く");
    let result: { ok: boolean; error?: string } = { ok: false };
    const s: Page = await driver.waitForNewPage(async () => { result = await open(NORMAL, ROW); }, (u) => u.includes("#slicer"));
    await s.getByTestId("slicer-directive").waitFor({ state: "visible", timeout: 60_000 });
    await s.evaluate("window.__name = (f) => f");
    await sleep(2500);
    check(result.ok === true, "openReslice が受け付ける", result);
    check(((await s.getByTestId("slicer-directive").textContent()) ?? "").includes("Host Save Check"), "帯にプラグイン名が出る");
    check((await s.getByTestId("slicer-frames-follow").getAttribute("aria-pressed")) === "true", "断面に追従になる");
    await s.screenshot({ path: path.join(OUT_DIR, "follow.png") });
    for (const [i, name] of ["正面", "直交 1", "直交 2"].entries()) {
      const p = await panel(s, i);
      if (i === 0) {
        check(aligned(p.corners) && Math.abs((p.corners[1][0] - p.corners[0][0]) / (p.corners[3][1] - p.corners[0][1]) - FOV[0] / FOV[1]) < 0.02,
          "正面の面: 視野の枠が画面に平行で、縦横比が指定どおり", p.corners);
      } else {
        const ys = p.corners.map((c) => c[1]);
        check(Math.max(...ys) - Math.min(...ys) < 1 || aligned(p.corners), `${name}: 断面が水平の線に見える`, p.corners);
      }
    }
    const fit = await fitFront(s);
    check(fit.used >= 30 && fit.spread > 30 && fit.slope > 0 && fit.worst <= 2, "正面の面の濃さが、指定の平面の真値と一次の関係", fit);
    const m = await markers(s, "axial");
    check(m.every((x) => x.length > 0), "四辺に向きの文字", m);
    const restored = await fields(s);

    console.log("\n[2] 回して「指定に戻す」");
    const box = await s.locator("canvas").nth(0).evaluate((c) => {
      const h = c.parentElement!.querySelector("circle")!.getBoundingClientRect();
      const b = c.getBoundingClientRect();
      return { x: h.x + h.width / 2, y: h.y + h.height / 2, cx: b.x + b.width / 2, cy: b.y + b.height / 2 };
    });
    await s.mouse.move(box.x, box.y);
    await s.mouse.down();
    await s.mouse.move(box.x + 60, box.y - 40, { steps: 10 });
    await s.mouse.up();
    await sleep(1000);
    const turned = await fields(s);
    check(JSON.stringify(turned.slice(0, 3)) !== JSON.stringify(restored.slice(0, 3)), "回転が効いた", [restored, turned]);
    const after = await panel(s, 0);
    check(aligned(after.corners), "離したあと、面が断面に合わせ直る", after.corners);
    await s.getByTestId("slicer-directive-restore").click();
    await sleep(1000);
    check(JSON.stringify(await fields(s)) === JSON.stringify(restored), "指定に戻る", [await fields(s), restored]);
    const fit2 = await fitFront(s);
    check(fit2.worst <= 2 && fit2.slope > 0, "戻したあとの濃さも指定の平面の真値", fit2);

    console.log("\n[3] 患者の軸へ切り替え・開いたままの切り替え");
    await s.getByTestId("slicer-frames-patient").click();
    await sleep(800);
    check(!aligned((await panel(s, 0)).corners), "患者の軸では、斜めの断面の枠は画面に平行でない（対照）");
    await s.evaluate("window.__alive = 1");
    check((await open([0, 0, 1], [1, 0, 0])).ok, "2 回目の指定");
    await sleep(2000);
    check((await s.evaluate("window.__alive")) === 1, "窓を読み直さずに切り替わる");
    check(JSON.stringify((await fields(s)).slice(0, 3)) === '["0","0","0"]', "回転が 0 になる", await fields(s));
    const followUrls = [(await panel(s, 0)).url, (await panel(s, 1)).url, (await panel(s, 2)).url];
    const followMarks = [await markers(s, "axial"), await markers(s, "coronal"), await markers(s, "sagittal")];
    check(JSON.stringify(followMarks) === JSON.stringify([["A", "L", "P", "R"], ["H", "L", "F", "R"], ["H", "P", "F", "A"]]), "軸位の断面の向きの文字", followMarks);
    await s.getByTestId("slicer-frames-patient").click();
    await sleep(1000);
    const patientUrls = [(await panel(s, 0)).url, (await panel(s, 1)).url, (await panel(s, 2)).url];
    check(JSON.stringify(patientUrls) === JSON.stringify(followUrls), "軸位の断面では、追従と患者の軸の 3 面の画素が一致");
    await s.screenshot({ path: path.join(OUT_DIR, "patient.png") });

    console.log("\n[4] 開いていないシリーズは断る");
    const bad = (await v.evaluate("window.__hs.openReslice({ source: { seriesUid: '1.2.3' }, plane: { origin: [0,0,0], normal: [0,0,1] }, fovMm: [10,10] })")) as { ok: boolean };
    check(bad.ok === false, "断る", bad);
  } finally {
    await driver.stop();
    fs.rmSync(plugin, { recursive: true, force: true });
  }
  if (summary()) process.exitCode = 1;
}

void main();
