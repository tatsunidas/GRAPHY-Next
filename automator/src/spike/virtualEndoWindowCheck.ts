/*
 * 仮想内視鏡ウィンドウ（断面 3 面＋内視鏡パネル）の実アプリ検査（Electron・実マウス）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 1500 npx tsx src/spike/virtualEndoWindowCheck.ts
 *
 * 合成 CT（+40 HU の立方体に、明るい球 A と空気の球 B。患者座標の位置は式で決める）で、
 *  - メイン画面・2D ビューアの View メニューからウィンドウが開く。本体を閉じるとウィンドウも閉じる
 *  - 3 面の球の位置が、式の位置（患者座標 → 面の割り付け）に写る。左右・上下を入れ替えた位置は明るくない（向きの負例）
 *  - 球をクリックすると、十字線の患者座標が式の位置になる（±1.5 mm）。ホイール・ズーム・パン・W/L
 *  - 内視鏡パネルの最大化、左右パネルの開閉で、描画先の大きさが変わる。3D が描かれている
 *  - 斜位（IOP が斜め）の合成でも同じ
 * 期待値はアプリの関数を使わず、合成の式から計算する。画面の輝度は、ウィンドウのスクリーンショットから読む。
 * 結果は 合格・失敗・未達 に分けて数える。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { exitWithGeomError, exitWithSummary } from "./computeSpikeShared.js";

type V3 = [number, number, number];
const OUT = path.join(AUTOMATOR_ROOT, ".results", "virtual-endo-window");
const N = 96;
/** 立方体の中の座標（中心が原点・mm）。A は明るい球、B は空気の球。左右・前後・頭尾のどれも非対称に置く。 */
const A: V3 = [22, -14, 16];
const B: V3 = [-18, 17, -11];
const RA = 7;
const RB = 6;

interface Case { name: string; extra: string[]; rot: number[][]; shift: V3 }
function rotation(aDeg: number, bDeg: number): number[][] {
  const a = (aDeg * Math.PI) / 180;
  const b = (bDeg * Math.PI) / 180;
  const rz = [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
  const rx = [[1, 0, 0], [0, Math.cos(b), -Math.sin(b)], [0, Math.sin(b), Math.cos(b)]];
  return rz.map((r) => [0, 1, 2].map((j) => r[0] * rx[0][j] + r[1] * rx[1][j] + r[2] * rx[2][j]));
}
const SHIFT: V3 = [10, -20, 30];
const CASES: Case[] = [
  { name: "straight", extra: [], rot: rotation(0, 0), shift: SHIFT },
  { name: "oblique", extra: ["--tilt-deg", "20,10"], rot: rotation(20, 10), shift: SHIFT },
];
const toWorld = (c: Case, p: V3): V3 => c.rot.map((r, i) => r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + c.shift[i]) as V3;
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 3 面の向き（画面の右・下）。放射線の慣習: 軸位は右＝患者の左・下＝後ろ、冠状は下＝足側、矢状は右＝後ろ。 */
const FRAMES = {
  axial: { row: [1, 0, 0], col: [0, 1, 0] },
  coronal: { row: [1, 0, 0], col: [0, 0, -1] },
  sagittal: { row: [0, 1, 0], col: [0, 0, -1] },
} as const;
type Axis = keyof typeof FRAMES;
const AXES = Object.keys(FRAMES) as Axis[];

/** 立方体の 8 隅（ボクセル中心）を面の 2 方向へ写した範囲。 */
function span(c: Case, k: Axis): { u0: number; u1: number; v0: number; v1: number } {
  const us: number[] = [];
  const vs: number[] = [];
  const h = (N - 1) / 2;
  for (const i of [-h, h]) for (const j of [-h, h]) for (const l of [-h, h]) {
    const p = toWorld(c, [i, j, l]);
    us.push(dot(p, [...FRAMES[k].row]));
    vs.push(dot(p, [...FRAMES[k].col]));
  }
  return { u0: Math.min(...us), u1: Math.max(...us), v0: Math.min(...vs), v1: Math.max(...vs) };
}
interface Box { x: number; y: number; width: number; height: number }
/** 患者座標の点が、全体表示の面（セル box）のどこに写るか（ページの座標）。1 mm 等方の合成なので 1 画素＝1 mm。 */
function expectAt(c: Case, k: Axis, box: Box, world: V3, mirror?: "x" | "y"): { x: number; y: number; scale: number } {
  const s = span(c, k);
  const w = Math.round(s.u1 - s.u0) + 1;
  const h = Math.round(s.v1 - s.v0) + 1;
  const scale = Math.min(box.width / w, box.height / h);
  let px = dot(world, [...FRAMES[k].row]) - s.u0;
  let py = dot(world, [...FRAMES[k].col]) - s.v0;
  if (mirror === "x") px = w - 1 - px;
  if (mirror === "y") py = h - 1 - py;
  return { x: box.x + (box.width - w * scale) / 2 + px * scale, y: box.y + (box.height - h * scale) / 2 + py * scale, scale };
}

interface Res { id: string; status: "合格" | "失敗" | "未達"; label: string }
const items: Res[] = [];
function ok(cond: boolean, id: string, label: string, detail?: unknown): void {
  items.push({ id, status: cond ? "合格" : "失敗", label });
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond || detail === undefined ? "" : ` — 実測 ${JSON.stringify(detail)}`}`);
}
function unreached(id: string, label: string, why: string): void {
  items.push({ id, status: "未達", label });
  console.log(`  [未達] ${label} — ${why}`);
}

function gen(dir: string, c: Case): void {
  fs.rmSync(dir, { recursive: true, force: true });
  const spheres = [{ c: A, r: RA, v: 1000 }, { c: B, r: RB, v: -1000 }];
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", String(N), "--bg", "40", "--shift", c.shift.join(","), "--patient-id", `PH-VE-${c.name}`, ...c.extra], { stdio: "inherit" });
}

/** ページのスクリーンショットから、ページ座標の点の輝度（0〜255）を読む。 */
async function greys(p: Page, pts: { x: number; y: number }[]): Promise<number[]> {
  const png = (await p.screenshot()).toString("base64");
  return (await p.evaluate(async ({ png, pts }) => {
    const bin = Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
    const cv = document.createElement("canvas");
    cv.width = bmp.width;
    cv.height = bmp.height;
    const ctx = cv.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    const k = bmp.width / window.innerWidth;
    return pts.map((q) => {
      const d = ctx.getImageData(Math.round(q.x * k), Math.round(q.y * k), 1, 1).data;
      return (d[0] + d[1] + d[2]) / 3;
    });
  }, { png, pts })) as number[];
}
/** 矩形の中で、黒でない画素の割合（スクリーンショットから）。 */
async function litFraction(p: Page, box: Box): Promise<number> {
  const png = (await p.screenshot()).toString("base64");
  return (await p.evaluate(async ({ png, box }) => {
    const bin = Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
    const cv = document.createElement("canvas");
    cv.width = bmp.width;
    cv.height = bmp.height;
    const ctx = cv.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    const k = bmp.width / window.innerWidth;
    const d = ctx.getImageData(Math.round(box.x * k), Math.round(box.y * k), Math.max(1, Math.round(box.width * k)), Math.max(1, Math.round(box.height * k))).data;
    let lit = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 60) lit++;
    return lit / (d.length / 4);
  }, { png, box })) as number;
}

const boxOf = async (p: Page, id: string): Promise<Box> => (await p.getByTestId(id).boundingBox())!;
const position = async (p: Page): Promise<V3> => {
  const m = /L (-?[\d.]+)\s+P (-?[\d.]+)\s+S (-?[\d.]+)/.exec((await p.getByTestId("ve-position").textContent()) ?? "");
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [NaN, NaN, NaN];
};
const sliceNo = async (p: Page, k: Axis) => Number(await p.getByTestId(`ve-mpr-${k}`).getAttribute("data-slice"));
const scaleOf = async (p: Page, k: Axis) => Number(await p.getByTestId(`ve-mpr-${k}`).getAttribute("data-scale"));
async function drag(p: Page, x: number, y: number, dx: number, dy: number, button: "left" | "middle" | "right") {
  await p.mouse.move(x, y);
  await p.mouse.down({ button });
  await p.mouse.move(x + dx, y + dy, { steps: 8 });
  await p.mouse.up({ button });
  await p.waitForTimeout(400);
}
const ready = async (v: Page) => {
  await v.locator('[data-testid="ve-screen"][data-phase="ready"]').waitFor({ timeout: 300_000 });
  await v.waitForTimeout(2500);
  await v.evaluate("globalThis.__name = (f) => f");
};

async function checkCase(v: Page, c: Case, first: boolean): Promise<void> {
  const tag = c.name;
  const wA = toWorld(c, A);
  const wB = toWorld(c, B);
  const wC = toWorld(c, [0, 0, 0]);
  ok((await v.getByTestId("ve-endo-pane").count()) === 1 && (await v.locator('[data-testid^="ve-mpr-"]').count()) === 3, `${tag}-panes`, `${tag}: 断面 3 面と内視鏡パネルが出た`);
  const p0 = await position(v);
  ok(dist(p0, wC) < 0.11, `${tag}-center`, `${tag}: 最初の十字線は、立方体の中心（式の位置。表示の丸め 0.1 mm 以内）`, { p0, wC });
  await v.screenshot({ path: path.join(OUT, `${tag}-1-open.png`) });

  // 軸位で球 A の高さへスライスを送る（1 mm 等方。法線は患者の頭尾）: 送る枚数は式から
  const ax = await boxOf(v, "ve-mpr-axial");
  const steps = Math.round(wA[2] - wC[2]);
  await v.mouse.move(ax.x + 20, ax.y + ax.height - 20);
  const s0 = await sliceNo(v, "axial");
  for (let i = 0; i < Math.abs(steps); i++) await v.mouse.wheel(0, steps > 0 ? 100 : -100);
  await v.waitForTimeout(500);
  const p1 = await position(v);
  ok(Math.abs(p1[2] - wC[2] - steps) < 0.11 && Math.abs(p1[0] - p0[0]) < 0.01 && Math.abs(p1[1] - p0[1]) < 0.01, `${tag}-wheel`, `${tag}: ホイール ${steps} 回で、頭尾に ${steps} mm だけ進む（左右・前後は変わらない）`, { p0, p1 });
  ok((await sliceNo(v, "axial")) - s0 === steps, `${tag}-slice-no`, `${tag}: 枚数の表示が ${steps} 進む`, { from: s0, to: await sliceNo(v, "axial") });

  // 軸位: 球 A の位置（式）が明るく、左右を入れ替えた位置・前後を入れ替えた位置は明るくない
  const eA = expectAt(c, "axial", ax, wA);
  const mX = expectAt(c, "axial", ax, wA, "x");
  const mY = expectAt(c, "axial", ax, wA, "y");
  const [gA, gMx, gMy] = await greys(v, [eA, mX, mY]);
  ok(gA > 200, `${tag}-ax-sphere`, `${tag}: 軸位で、球 A が式の位置に写る（明るい）`, { gA, eA });
  ok(gMx < 160 && gMy < 160, `${tag}-ax-orient`, `${tag}: 軸位の左右・前後を入れ替えた位置は明るくない（向きの負例）`, { gMx, gMy });

  // 球 A をクリック → 十字線が A の患者座標へ（面内）。冠状・矢状も A を通る断面になる
  await v.mouse.click(eA.x, eA.y);
  await v.waitForTimeout(700);
  const p2 = await position(v);
  ok(dist(p2, [wA[0], wA[1], p1[2]]) < 1.5, `${tag}-click`, `${tag}: 球 A をクリックすると、十字線が式の位置になる（±1.5 mm）`, { p2, wA });
  const cross = await v.getByTestId("ve-mpr-axial").evaluate((el) => ({ x: Number(el.getAttribute("data-cross-x")), y: Number(el.getAttribute("data-cross-y")) }));
  ok(Math.hypot(ax.x + cross.x - eA.x, ax.y + cross.y - eA.y) < 2.5, `${tag}-cross-at-click`, `${tag}: 十字線の交点は、クリックした位置（±2.5px。枠 1px を含む）`, { cross, eA, ax });
  for (const k of ["coronal", "sagittal"] as const) {
    const bx = await boxOf(v, `ve-mpr-${k}`);
    const e = expectAt(c, k, bx, wA);
    const m = expectAt(c, k, bx, wA, "y");
    const [g, gm] = await greys(v, [e, m]);
    ok(g > 200, `${tag}-${k}-sphere`, `${tag}: ${k} で、球 A が式の位置に写る（頭側が上）`, { g, e });
    ok(gm < 160, `${tag}-${k}-orient`, `${tag}: ${k} の上下を入れ替えた位置は明るくない（向きの負例）`, { gm });
  }
  await v.screenshot({ path: path.join(OUT, `${tag}-2-sphereA.png`) });

  // 空気の球 B: 冠状で B の位置をクリックして、軸位・矢状が B を通る → 暗い
  const cor = await boxOf(v, "ve-mpr-coronal");
  const stepsB = Math.round(wB[1] - p2[1]);
  await v.mouse.move(cor.x + 20, cor.y + cor.height - 20);
  for (let i = 0; i < Math.abs(stepsB); i++) await v.mouse.wheel(0, stepsB > 0 ? 100 : -100);
  await v.waitForTimeout(500);
  const eB = expectAt(c, "coronal", cor, wB);
  const [gB, gBg] = await greys(v, [eB, { x: eB.x + (RB + 6) * eB.scale, y: eB.y }]);
  ok(gB < 40 && gBg > 60, `${tag}-air`, `${tag}: 冠状で、空気の球 B は式の位置で暗く、その外は背景の明るさ`, { gB, gBg });
  await v.mouse.click(eB.x, eB.y);
  await v.waitForTimeout(700);
  const p3 = await position(v);
  ok(dist(p3, wB) < 1.6, `${tag}-click-b`, `${tag}: 球 B をクリックすると、十字線が式の位置になる（±1.6 mm）`, { p3, wB });

  if (!first) return;
  // 以下は 1 回だけ（操作の検査）
  const k0 = await scaleOf(v, "axial");
  const sBeforeZoom = await sliceNo(v, "axial");
  await v.mouse.move(ax.x + ax.width / 2, ax.y + ax.height / 2);
  await v.keyboard.down("Control");
  await v.mouse.wheel(0, -300);
  await v.keyboard.up("Control");
  await v.waitForTimeout(500);
  const k1 = await scaleOf(v, "axial");
  ok(k1 > k0 * 1.3 && (await sliceNo(v, "axial")) === sBeforeZoom, `${tag}-zoom`, `${tag}: Ctrl＋ホイールで拡大され、スライスは進まない`, { k0, k1 });
  ok(Math.abs((await scaleOf(v, "coronal")) - k0) < 1e-6 || (await scaleOf(v, "coronal")) < k1, `${tag}-zoom-local`, `${tag}: ズームは、その面だけ`);
  const c0 = await v.getByTestId("ve-mpr-axial").evaluate((el) => ({ x: Number(el.getAttribute("data-cross-x")), y: Number(el.getAttribute("data-cross-y")) }));
  const before = await position(v);
  await drag(v, ax.x + 40, ax.y + 40, 35, 22, "middle");
  const c1 = await v.getByTestId("ve-mpr-axial").evaluate((el) => ({ x: Number(el.getAttribute("data-cross-x")), y: Number(el.getAttribute("data-cross-y")) }));
  ok(Math.abs(c1.x - c0.x - 35) < 0.6 && Math.abs(c1.y - c0.y - 22) < 0.6 && dist(await position(v), before) < 0.01, `${tag}-pan`, `${tag}: 中ドラッグで絵が (35, 22) px 動き、十字線の患者座標は変わらない`, { c0, c1 });
  const wl0 = await v.getByTestId("ve-wl").textContent();
  await drag(v, ax.x + 40, ax.y + 40, 60, 0, "right");
  const wl1 = await v.getByTestId("ve-wl").textContent();
  ok(wl0 !== wl1 && dist(await position(v), before) < 0.01, `${tag}-wl`, `${tag}: 右ドラッグで W/L が変わり、十字線は動かない`, { wl0, wl1 });
  await v.getByTestId("ve-reset-view").click();
  await v.waitForTimeout(600);
  ok(Math.abs((await scaleOf(v, "axial")) - k0) < 1e-3 && dist(await position(v), wC) < 0.11 && (await v.getByTestId("ve-wl").textContent()) !== wl1, `${tag}-reset`, `${tag}: 表示をリセットすると、拡大・十字線・W/L が最初に戻る`);

  // 内視鏡パネル: 3D が描かれている／最大化／左右パネル
  const endo0 = await boxOf(v, "ve-endo-view");
  const lit0 = await litFraction(v, endo0);
  ok(lit0 > 0.02, `${tag}-endo-lit`, `${tag}: 内視鏡パネルに 3D が描かれている（黒でない画素 2% 以上）`, { lit0 });
  const grid = await boxOf(v, "ve-grid");
  await v.getByTestId("ve-endo-maximize").click();
  await v.waitForTimeout(1200);
  const endo1 = await boxOf(v, "ve-endo-pane");
  ok(endo1.width > grid.width - 8 && endo1.height > grid.height - 8 && !(await v.getByTestId("ve-mpr-axial").isVisible()), `${tag}-max`, `${tag}: 最大化で、内視鏡パネルが 2×2 の全体になり、断面は隠れる`, { endo1, grid });
  const lit1 = await litFraction(v, await boxOf(v, "ve-endo-view"));
  ok(lit1 > 0.02, `${tag}-max-lit`, `${tag}: 最大化のあとも 3D が描かれている`, { lit1 });
  await v.screenshot({ path: path.join(OUT, `${tag}-3-maximized.png`) });
  await v.getByTestId("ve-endo-header").dblclick({ position: { x: 60, y: 8 } });
  await v.waitForTimeout(1200);
  const endo2 = await boxOf(v, "ve-endo-view");
  ok(Math.abs(endo2.width - endo0.width) < 2 && (await v.getByTestId("ve-mpr-axial").isVisible()), `${tag}-restore`, `${tag}: ヘッダのダブルクリックで 2×2 に戻る`, { endo0, endo2 });
  const [gBack] = await greys(v, [expectAt(c, "axial", await boxOf(v, "ve-mpr-axial"), wC)]);
  ok(gBack > 60, `${tag}-restore-drawn`, `${tag}: 戻したあと、断面が描かれている`, { gBack });

  await v.getByTestId("ve-panel-left-toggle").click();
  await v.getByTestId("ve-panel-right-toggle").click();
  await v.waitForTimeout(800);
  const grid2 = await boxOf(v, "ve-grid");
  ok(Math.abs(grid2.width - grid.width - 2 * (240 - 22)) < 3, `${tag}-panels`, `${tag}: 左右のパネルを畳むと、2×2 が 436 px 広がる`, { before: grid.width, after: grid2.width });
  const ax2 = await boxOf(v, "ve-mpr-axial");
  const [gW] = await greys(v, [expectAt(c, "axial", ax2, wC)]);
  ok(gW > 60 && (await litFraction(v, await boxOf(v, "ve-endo-view"))) > 0.02, `${tag}-panels-drawn`, `${tag}: 畳んだあとも、断面と 3D が描かれている`);
  await v.screenshot({ path: path.join(OUT, `${tag}-4-panels-closed.png`) });
  await v.reload();
  await ready(v);
  ok((await v.getByTestId("ve-panel-left").getAttribute("data-open")) === "0" && (await v.getByTestId("ve-panel-right").getAttribute("data-open")) === "0", `${tag}-panels-saved`, `${tag}: 開き直しても、パネルは畳んだまま`);
  await v.getByTestId("ve-panel-left-toggle").click();
  await v.getByTestId("ve-panel-right-toggle").click();
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const d = new DesktopDriver();
  await d.start();
  let closedWithMain: boolean | null = null;
  try {
    const main = d.page;
    for (const [i, c] of CASES.entries()) {
      console.log(`\n[${c.name}]`);
      const dir = path.join(OUT, `phantom-${c.name}`);
      gen(dir, c);
      await resetDb(d.ports.http);
      await main.evaluate("localStorage.setItem('graphy.update.skipVersion', '9.9.9'); localStorage.setItem('graphy.locale','ja')");
      await main.reload({ waitUntil: "domcontentloaded" });
      const imp = await importPaths(d.ports.http, [dir]);
      ok(imp.imported === N && imp.failed === 0, `${c.name}-import`, `${c.name}: 合成 CT ${N} 枚を取り込めた`, imp);
      await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
      await selectFirstStudy(main, createStepRecorder());
      let v: Page;
      if (i === 0) {
        v = await d.waitForNewPage(async () => {
          await main.getByTestId("mainscreen-menu-image").click();
          await main.getByTestId("menu-item-virtualendo").click();
        }, (u) => u.includes("#virtualendo"));
        ok(true, "open-main", "メイン画面の［表示］→［Virtual endoscopy］で、ウィンドウが開いた");
      } else {
        await main.locator('[data-testid^="series-row-"]').first().click();
        const v2 = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
        await v2.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 120_000 });
        await v2.waitForTimeout(2500);
        v = await d.waitForNewPage(async () => {
          await v2.getByTestId("viewer2d-menu-view").click();
          await v2.getByTestId("menu-virtualendo").click();
        }, (u) => u.includes("#virtualendo"));
        ok(true, "open-2d", "2D ビューアの［View］→［Virtual endoscopy…］で、ウィンドウが開いた");
      }
      v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
      await ready(v);
      const title = (await v.getByTestId("ve-series-title").textContent()) ?? "";
      ok(title.length > 0, `${c.name}-title`, `${c.name}: シリーズ名が出ている`, title);
      await checkCase(v, c, i === 0);
      if (i < CASES.length - 1) await v.close();
      else {
        // 本体（メイン画面）を閉じると、このウィンドウも閉じる
        const closed = new Promise<boolean>((resolve) => {
          v.once("close", () => resolve(true));
          setTimeout(() => resolve(false), 15_000);
        });
        await main.close().catch(() => undefined);
        closedWithMain = await closed;
      }
    }
  } finally {
    await d.stop().catch(() => undefined);
  }
  if (closedWithMain === null) unreached("close-with-main", "本体を閉じると、ウィンドウも閉じる", "そこまで進まなかった");
  else ok(closedWithMain, "close-with-main", "本体（メイン画面）を閉じると、Virtual endoscopy のウィンドウも閉じる");
  const n = (s: Res["status"]) => items.filter((x) => x.status === s).length;
  console.log(`\n${n("合格")} 合格 / ${n("失敗")} 失敗 / ${n("未達")} 未達`);
  exitWithSummary({ name: "VirtualEndoWindow", passed: n("合格"), failures: items.filter((x) => x.status === "失敗").map((x) => x.id), unreached: items.filter((x) => x.status === "未達").map((x) => x.id) });
}

main().catch((e) => exitWithGeomError("VirtualEndoWindow", e));
