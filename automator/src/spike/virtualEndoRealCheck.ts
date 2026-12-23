/*
 * 仮想内視鏡ウィンドウ: 実データ（胸部 CT の気管と左右の主気管支・造影 CT の大動脈）の実アプリ検査（Electron・実マウス）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 3000 npx tsx src/spike/virtualEndoRealCheck.ts
 *   GRAPHY_VE_REAL_AIRWAY        胸部 CT のフォルダ（既定 ~/graphy-demo-samples/LIDC-IDRI-0001_chest_CT）
 *   GRAPHY_VE_REAL_CONTRAST      造影 CT のフォルダ（既定 ~/graphy-demo-samples/CTA_head_neck_zenodo15697196）。アプリにはこれを取り込む
 *   GRAPHY_VE_REAL_CONTRAST_RAW  同じシリーズの非圧縮の写し（真値の計算用。圧縮のままでは pydicom が読めないとき）
 *
 * 真値は virtualEndoRealTruth.py が DICOM の画素から計算する（アプリのコードは使わない）: 内腔をスライスごとにたどった重心の列。
 *  - その点を軸位の断面にダブルクリックで置く → 点の一覧の座標が、置こうとした点と一致する
 *  - 内腔の見せ方は既定のまま: 気管は「空気」、造影 CT は「造影」になり、境目は「経路に沿った値の中央値と +40 HU の中間」
 *  - 内視鏡を端から端まで送る → カメラの位置の値（別に DICOM から読む）が、ずっと内腔の側にある
 *    負例: 同じ位置を前へ 25 mm ずらすと、内腔の側でない点が出る（この検査が外れを見分けることの確認）
 *  - 気管 → 右主気管支、気管 → 左主気管支 の 2 本を引ける（分岐）。終点は左右に分かれる
 * データが無いものは未達に数える。画面は撮って目で見る。患者の属性は読まない・出さない。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { exitWithGeomError, exitWithSummary } from "./computeSpikeShared.js";
import { boxOf, count, endoAttr, litFraction, position, ready, rows, type Box, type V3 } from "./virtualEndoShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "virtual-endo-real");
const TRUTH = path.join(AUTOMATOR_ROOT, "src", "spike", "virtualEndoRealTruth.py");
const SAMPLES = path.join(os.homedir(), "graphy-demo-samples");
const SOFT_TISSUE = 40;

interface Res { id: string; status: "合格" | "失敗" | "未達"; label: string }
const items: Res[] = [];
function ok(cond: boolean, id: string, label: string, detail?: unknown): void {
  items.push({ id, status: cond ? "合格" : "失敗", label });
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond || detail === undefined ? "" : ` — 実測 ${JSON.stringify(detail)?.slice(0, 700)}`}`);
}
function pending(id: string, label: string): void {
  items.push({ id, status: "未達", label });
  console.log(`  [未達] ${label}`);
}

interface Truth { seriesUid: string; pixelSpacing: [number, number]; sliceSpacing: number; slices: number; trunk: V3[]; right?: V3[]; left?: V3[] }
function truthOf(dir: string, mode: "airway" | "contrast", tag: string): Truth | null {
  const out = path.join(OUT, `${tag}-truth.json`);
  fs.rmSync(out, { force: true });
  try {
    execFileSync("python3", ["-I", TRUTH, "points", dir, mode, out], { stdio: ["ignore", "ignore", "pipe"] });
    return JSON.parse(fs.readFileSync(out, "utf8")) as Truth;
  } catch (e) {
    console.log(`  真値を計算できません: ${String((e as { stderr?: Buffer }).stderr ?? e).trim().split("\n").pop()?.slice(0, 300)}`);
    return null;
  }
}
/** 患者座標の点の値（HU）を、DICOM から別に読む。 */
function sample(dir: string, tag: string, pts: V3[]): (number | null)[] {
  const fin = path.join(OUT, `${tag}-sample-in.json`);
  const fout = path.join(OUT, `${tag}-sample-out.json`);
  fs.writeFileSync(fin, JSON.stringify(pts));
  execFileSync("python3", ["-I", TRUTH, "sample", dir, fin, fout], { stdio: "inherit" });
  return JSON.parse(fs.readFileSync(fout, "utf8")) as (number | null)[];
}
const every = <T,>(a: T[], step: number, from = 0): T[] => a.filter((_, i) => i >= from && (i - from) % step === 0);
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

interface Placer { ax: Box; mmPerPx: [number, number] }
/** 軸位の画面の 1 px が何 mm か（左右・前後）を、十字線を 100 px 動かして測る。 */
async function calibrate(v: Page): Promise<Placer> {
  const ax = await boxOf(v, "ve-mpr-axial");
  const pane = v.getByTestId("ve-mpr-axial");
  const c0 = await position(v);
  const x0 = Number(await pane.getAttribute("data-cross-x"));
  const y0 = Number(await pane.getAttribute("data-cross-y"));
  await v.mouse.click(ax.x + x0 + 100, ax.y + y0 + 100);
  await v.waitForTimeout(400);
  const c1 = await position(v);
  return { ax, mmPerPx: [(c1[0] - c0[0]) / 100, (c1[1] - c0[1]) / 100] };
}
/** 断面を点の高さへ送り（ホイール）、その点をダブルクリックで置く。 */
async function place(v: Page, pl: Placer, w: V3, zTol: number): Promise<void> {
  const pane = v.getByTestId("ve-mpr-axial");
  await v.mouse.move(pl.ax.x + 14, pl.ax.y + pl.ax.height - 14);
  for (let i = 0; i < 3000; i++) {
    const z = (await position(v))[2];
    if (Math.abs(z - w[2]) <= zTol) break;
    await v.mouse.wheel(0, w[2] > z ? 100 : -100);
    await v.waitForTimeout(25);
    const z2 = (await position(v))[2];
    if (Math.abs(z2 - w[2]) > Math.abs(z - w[2])) {
      await v.mouse.wheel(0, w[2] > z ? -100 : 100);
      await v.waitForTimeout(25);
      break;
    }
  }
  await v.waitForTimeout(200);
  const c = await position(v);
  const cx = Number(await pane.getAttribute("data-cross-x"));
  const cy = Number(await pane.getAttribute("data-cross-y"));
  await v.mouse.dblclick(pl.ax.x + cx + (w[0] - c[0]) / pl.mmPerPx[0], pl.ax.y + cy + (w[1] - c[1]) / pl.mmPerPx[1]);
  await v.waitForTimeout(300);
}
/** 内視鏡を端から端まで 21 か所に送り、カメラの位置（十字線が追従する）を読む。 */
async function cameraTrack(v: Page): Promise<V3[]> {
  const out: V3[] = [];
  for (let i = 0; i <= 20; i++) {
    await v.getByTestId("ve-endo-slider").fill(String(i * 50));
    await v.waitForTimeout(350);
    out.push(await position(v));
  }
  return out;
}

interface Run { tag: string; title: string; mode: "airway" | "contrast"; dir: string; truthDir: string }

async function runOne(d: DesktopDriver, r: Run): Promise<void> {
  console.log(`\n[${r.title}]`);
  const all = ["truth", "import", "placed", "lumen", "inside", "negative", "render"].map((s) => `${r.tag}-${s}`);
  if (!fs.existsSync(r.dir)) {
    for (const id of all) pending(id, `${r.title}: データのフォルダが無い（${path.basename(r.dir)}）`);
    return;
  }
  const truth = truthOf(r.truthDir, r.mode, r.tag);
  if (!truth) {
    for (const id of all) pending(id, `${r.title}: 真値を計算できなかった（圧縮されたシリーズなら、非圧縮の写しを環境変数で渡す）`);
    return;
  }
  const airway = r.mode === "airway";
  ok(truth.trunk.length >= 20 && (!airway || (truth.right!.length >= 4 && truth.left!.length >= 4)), `${r.tag}-truth`, airway ? `真値: 気管 ${truth.trunk.length} 枚・右 ${truth.right!.length} 枚・左 ${truth.left!.length} 枚ぶんの重心を、DICOM から計算した` : `真値: 大動脈 ${truth.trunk.length} 枚ぶんの重心を、DICOM から計算した`);
  // 置く点: 幹はおよそ 10 mm（造影は 5 mm）ごと、枝は 5 mm ごと
  const step = Math.max(1, Math.round((airway ? 10 : 5) / truth.sliceSpacing));
  const trunk = every(truth.trunk, step);
  const branchOf = (b: V3[]) => [...every(b.slice(0, -1), Math.max(1, Math.round(5 / truth.sliceSpacing)), 1), b[b.length - 1]];
  const paths: V3[][] = airway ? [[...trunk, ...branchOf(truth.right!)], [...trunk, ...branchOf(truth.left!)]] : [[...trunk, truth.trunk[truth.trunk.length - 1]]];

  const main = d.page;
  await resetDb(d.ports.http);
  await main.evaluate("localStorage.setItem('graphy.update.skipVersion', '9.9.9'); localStorage.setItem('graphy.locale','ja')");
  await main.reload({ waitUntil: "domcontentloaded" });
  const imp = await importPaths(d.ports.http, [r.dir]);
  ok(imp.imported === truth.slices && imp.failed === 0, `${r.tag}-import`, `実データ ${truth.slices} 枚を取り込めた`, imp);
  await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
  await selectFirstStudy(main, createStepRecorder());
  const row = main.locator(`[data-testid="series-row-${truth.seriesUid}"]`);
  if (await row.count()) await row.click();
  const v = await d.waitForNewPage(async () => {
    await main.getByTestId("mainscreen-menu-image").click();
    await main.getByTestId("menu-item-virtualendo").click();
  }, (u) => u.includes("#virtualendo"));
  v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
  await ready(v);
  const pl = await calibrate(v);
  const zTol = truth.sliceSpacing / 2 + 0.05;
  const xyTol = Math.max(1, 1.5 * Math.max(Math.abs(pl.mmPerPx[0]), Math.abs(pl.mmPerPx[1]), ...truth.pixelSpacing));
  console.log(`  画面 1 px = ${pl.mmPerPx.map((x) => x.toFixed(3)).join(" × ")} mm、許すずれ 面内 ${xyTol.toFixed(2)} mm・高さ ${zTol.toFixed(2)} mm`);

  const toSample: V3[] = [];
  const cut: { placed: [number, number]; cam: [number, number]; neg: [number, number] }[] = [];
  const placedRows: V3[][] = [];
  const lumens: string[] = [];
  for (const [pi, pts] of paths.entries()) {
    if (pi > 0) {
      await v.getByTestId("ve-paths-add").click();
      await v.waitForTimeout(400);
    }
    for (const p of pts) await place(v, pl, p, zTol);
    await v.waitForTimeout(1500);
    const got = await rows(v);
    placedRows.push(got);
    const worst = got.length === pts.length ? Math.max(...got.map((g, i) => Math.max(Math.hypot(g[0] - pts[i][0], g[1] - pts[i][1]) / xyTol, Math.abs(g[2] - pts[i][2]) / zTol))) : NaN;
    ok((await count(v)) === pts.length && worst <= 1, `${r.tag}-placed${paths.length > 1 ? `-${pi + 1}` : ""}`, `経路 ${pi + 1}: ${pts.length} 点を置けて、点の一覧の座標が、置こうとした点と一致する`, { n: got.length, want: pts.length, worst });
    lumens.push((await v.getByTestId("ve-endo-pane").getAttribute("data-lumen")) ?? "");
    const cam = await cameraTrack(v);
    const shift = airway ? -25 : -40; // 前（P が小さい方）へずらす
    const s0 = toSample.length;
    toSample.push(...got, ...cam, ...cam.map((c) => [c[0], c[1] + shift, c[2]] as V3));
    cut.push({ placed: [s0, s0 + got.length], cam: [s0 + got.length, s0 + got.length + cam.length], neg: [s0 + got.length + cam.length, toSample.length] });
    await v.getByTestId("ve-endo-slider").fill("500");
    await v.waitForTimeout(1800);
    await v.screenshot({ path: path.join(OUT, `${r.tag}-path${pi + 1}-mid.png`) });
    if (airway) {
      // 分岐の 15 mm 手前（幹の終わりの少し前）から見る
      const trunkMm = trunk.reduce((a, q, i) => (i === 0 ? 0 : a + Math.hypot(q[0] - trunk[i - 1][0], q[1] - trunk[i - 1][1], q[2] - trunk[i - 1][2])), 0);
      await v.getByTestId("ve-endo-slider").fill(String(Math.round((1000 * (trunkMm - 15)) / (await endoAttr(v, "data-length")))));
      await v.waitForTimeout(1800);
      await v.screenshot({ path: path.join(OUT, `${r.tag}-path${pi + 1}-carina.png`) });
    }
  }
  const view = await boxOf(v, "ve-endo-view");
  const lit = await litFraction(v, view);
  const hu = sample(r.truthDir, r.tag, toSample);
  for (const [pi, c] of cut.entries()) {
    const sfx = paths.length > 1 ? `-${pi + 1}` : "";
    // アプリは、経路に沿って細かく取った値の中央値を使う。こちらは同じ経路の 21 か所の値なので、中央値そのものではなく四分位の幅で照合する
    const camHu = hu.slice(...c.cam);
    const nums = camHu.filter((x): x is number => x !== null).sort((x, y) => x - y);
    const half = (x: number) => (x + SOFT_TISSUE) / 2;
    const [q1, med, q3] = [nums[Math.floor(nums.length / 4)], median(nums), nums[Math.floor((nums.length * 3) / 4)]];
    const [kind, thText] = lumens[pi].split(":");
    const th = Number(thText);
    ok(kind === (airway ? "air" : "contrast") && (med < SOFT_TISSUE) === airway && th >= half(q1) - 1 && th <= half(q3) + 1, `${r.tag}-lumen${sfx}`, `経路 ${pi + 1}: 内腔の見せ方（既定のまま）が「${airway ? "空気" : "造影"}」で、境目 ${th} HU が「経路に沿った値と +40 HU の中間」（別に DICOM から読んだ 21 か所の四分位 ${half(q1).toFixed(0)}〜${half(q3).toFixed(0)} HU、中央値なら ${half(med).toFixed(0)} HU）に入る`, { got: lumens[pi], q1, med, q3 });
    const inLumen = (x: number | null) => x !== null && (airway ? x < th : x > th);
    const bad = camHu.filter((x) => !inLumen(x)).length;
    ok(camHu.length === 21 && bad === 0, `${r.tag}-inside${sfx}`, `経路 ${pi + 1}: 内視鏡を端から端まで送った 21 か所で、カメラの位置の値（${nums[0].toFixed(0)}〜${nums[nums.length - 1].toFixed(0)} HU）がすべて内腔の側（境目 ${th} HU の${airway ? "下" : "上"}）`, { bad, camHu });
    const negBad = hu.slice(...c.neg).filter((x) => !inLumen(x)).length;
    ok(negBad > 0, `${r.tag}-negative${sfx}`, `経路 ${pi + 1}・負例: 同じ 21 か所を前へ ${airway ? 25 : 40} mm ずらすと、内腔の側でない点が出る（${negBad} か所。この検査は外れを見分ける）`, negBad);
  }
  ok((await endoAttr(v, "data-active")) === 1 && lit > 0.3, `${r.tag}-render`, `内視鏡の画面に壁が描かれている（黒でない画素 ${(lit * 100).toFixed(0)} %）`, lit);
  if (airway) {
    const e1 = placedRows[0][placedRows[0].length - 1];
    const e2 = placedRows[1][placedRows[1].length - 1];
    const pathCount = await v.locator('[data-testid^="ve-paths-row-"]').count();
    ok(pathCount === 2 && e2[0] - e1[0] > 20, `${r.tag}-fork`, `分岐: 経路が 2 本あり、終点が左右に分かれる（経路 2 の終点が、経路 1 より ${(e2[0] - e1[0]).toFixed(1)} mm 患者の左）`, { pathCount, e1, e2 });
  }
  await v.close();
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const contrastDir = process.env.GRAPHY_VE_REAL_CONTRAST ?? path.join(SAMPLES, "CTA_head_neck_zenodo15697196");
  const runs: Run[] = [
    { tag: "airway", title: "胸部 CT: 気管と左右の主気管支", mode: "airway", dir: process.env.GRAPHY_VE_REAL_AIRWAY ?? path.join(SAMPLES, "LIDC-IDRI-0001_chest_CT"), truthDir: "" },
    { tag: "contrast", title: "造影 CT: 大動脈", mode: "contrast", dir: contrastDir, truthDir: process.env.GRAPHY_VE_REAL_CONTRAST_RAW ?? contrastDir },
  ];
  runs[0].truthDir = runs[0].dir;
  const only = process.env.GRAPHY_VE_REAL_ONLY;
  const d = new DesktopDriver();
  await d.start();
  try {
    for (const r of runs) if (!only || only === r.tag) await runOne(d, r);
  } finally {
    await d.stop().catch(() => undefined);
  }
  const n = (s: Res["status"]) => items.filter((x) => x.status === s).length;
  console.log(`\n${n("合格")} 合格 / ${n("失敗")} 失敗 / ${n("未達")} 未達`);
  exitWithSummary({ name: "VirtualEndoReal", passed: n("合格"), failures: items.filter((x) => x.status === "失敗").map((x) => x.id), unreached: items.filter((x) => x.status === "未達").map((x) => x.id) });
}

main().catch((e) => exitWithGeomError("VirtualEndoReal", e));
