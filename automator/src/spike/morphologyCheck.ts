/*
 * ROI マネージャの「整形…」（膨張・収縮・開・閉・穴埋め）を実機で確かめるスパイク（`fw/roi-manager-design.md`）。
 *
 * 実行:  cd automator && GRAPHY_DICOM_SCP_PORT=18491 npx tsx src/spike/morphologyCheck.ts
 *
 * 合成 CT（`scripts/make-ct-quant-phantom.py`、128×112×40、画素 0.8（行）× 0.7（列）mm、間隔 2.5 mm）で、
 * しきい値 [40, 70] を全スライスに塗ると、互いに離れた直方体 3 つになる（84200 画素）。期待値は直方体までの
 * 距離の式から出し、アプリの距離変換とは独立にする。
 *
 * 前提: backend jar（`cd backend && mvn -q -Dfrontend.skip=true -DskipTests package`）。
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { WebDriver } from "../driver/webDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = process.env.MORPH_OUT ?? path.join(AUTOMATOR_ROOT, ".results", "morphology-check");
fs.mkdirSync(OUT, { recursive: true });
const CASE = path.join(OUT, "phantom");
execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "make-ct-quant-phantom.py"), CASE], { stdio: "ignore" });

const { check, summary } = createChecker();

// ── 期待値 ─────────────────────────────────────────────────────────
const NX = 128, NY = 112, NZ = 40, COL = 0.7, ROW = 0.8, DZ = 2.5;
type Box = { k: [number, number]; y: [number, number]; x: [number, number] };
const BOXES: Box[] = [
  { k: [8, 19], y: [50, 69], x: [15, 44] },
  { k: [2, 37], y: [10, 59], x: [70, 109] },
  { k: [25, 34], y: [75, 99], x: [60, 79] },
];
const out1 = (v: number, [a, b]: [number, number]) => Math.max(a - v, 0, v - b);
function dilated3d(r: number): number {
  let n = 0;
  for (let k = 0; k < NZ; k++)
    for (let y = 0; y < NY; y++)
      for (let x = 0; x < NX; x++)
        if (BOXES.some((b) => (out1(x, b.x) * COL) ** 2 + (out1(y, b.y) * ROW) ** 2 + (out1(k, b.k) * DZ) ** 2 <= r * r + 1e-9)) n++;
  return n;
}
/** 直方体の面内の収縮: 一番近い外の画素までの距離が r を超える画素。 */
function eroded2d(r: number): number {
  let n = 0;
  for (const b of BOXES)
    for (let y = b.y[0]; y <= b.y[1]; y++)
      for (let x = b.x[0]; x <= b.x[1]; x++) {
        const d = Math.min((x - b.x[0] + 1) * COL, (b.x[1] - x + 1) * COL, (y - b.y[0] + 1) * ROW, (b.y[1] - y + 1) * ROW);
        if (d > r) n += b.k[1] - b.k[0] + 1;
      }
  return n;
}
const SOURCE = 84200;

// ── 画面の操作 ──────────────────────────────────────────────────────
const total1 = async (p: Page): Promise<number> =>
  p.evaluate(() => (window as any).__graphyDebug.getSegCounts()?.total["1"] ?? 0);
async function openRoiManager(p: Page): Promise<void> {
  await p.getByTestId("viewer2d-menu-roiTools").click();
  await p.getByRole("button", { name: /ROI マネージャ/ }).first().click();
}
/** 塗りのあるスライスを出してから撮る（既定の 1 枚目は空）。 */
async function gotoSlice(p: Page, k: number): Promise<void> {
  await p.evaluate((val) => {
    const el = document.querySelector('input[type="range"][max="39"]') as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(el, String(val));
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, k);
  await p.waitForTimeout(1_200);
}
const rows = (p: Page) => p.locator('[data-testid="roi-row"][data-kind="painted"]');

async function activate(p: Page, i: number): Promise<number> {
  const brush = rows(p).nth(i).getByTestId("roi-active-brush");
  // 点いている筆を押すと編集モードが切れるので、点いていないときだけ押す。
  if ((await brush.getAttribute("data-active")) !== "1") await brush.click();
  await p.waitForTimeout(1_000);
  return total1(p);
}
async function selectOnly(p: Page, i: number): Promise<void> {
  for (let j = 0; j < (await rows(p).count()); j++) await rows(p).nth(j).getByTestId("roi-row-select").setChecked(j === i);
}
async function openMorph(p: Page, i: number): Promise<void> {
  await selectOnly(p, i);
  await p.getByTestId("roi-mgr-morph").click();
  await p.getByTestId("morph-dialog").waitFor();
  await p.waitForTimeout(1_500);
}
async function runAndRead(p: Page, button = "morph-run"): Promise<string> {
  await p.getByTestId(button).click();
  await p.getByTestId("morph-result").filter({ hasText: /完了|空|できません/ }).waitFor({ timeout: 120_000 });
  await p.waitForTimeout(1_500);
  return p.getByTestId("morph-result").innerText();
}
async function openViewer(driver: WebDriver, main: Page): Promise<Page> {
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
  await main.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });
  const v = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
  await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().waitFor({ timeout: 60_000 });
  await v.waitForTimeout(4_000);
  return v;
}

const driver = new WebDriver({ http: 18490, scp: 18491, vite: 18493 }, { viewport: { width: 1600, height: 900 }, locale: "ja-JP" });
try {
  await driver.start();
  const main = driver.page;
  await waitForMainScreenReady(main, 60_000);
  await resetDb(driver.ports.http);
  check((await importPaths(driver.ports.http, [CASE])).imported === NZ, "合成 CT を取り込めた");
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  let v = await openViewer(driver, main);

  // しきい値で元の塗りを作る
  const cv = await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox();
  await v.mouse.click(cv!.x + 5, cv!.y + 5);
  await v.getByTestId("viewer2d-menu-roiTools").click();
  await v.getByRole("button", { name: /^しきい値/ }).first().click();
  await v.waitForTimeout(1_500);
  for (const [id, val] of [["threshold-lower", "40"], ["threshold-upper", "70"]]) {
    await v.getByTestId(id).fill(val);
    await v.getByTestId(id).press("Enter");
  }
  await v.getByTestId("threshold-scope-all").click();
  await v.waitForTimeout(4_000);
  await v.getByTestId("threshold-commit").click();
  await v.waitForTimeout(2_000);
  await openRoiManager(v);
  await v.waitForTimeout(1_500);
  check((await total1(v)) === SOURCE, "元の塗り = 84200 画素", await total1(v));
  check((await rows(v).count()) === 1, "塗り ROI は 1 件");

  await gotoSlice(v, 12);

  // 1. 既定のまま: 膨張 3 mm・3D・新しい塗り
  await openMorph(v, 0);
  check(await v.getByTestId("morph-dim-3d").isChecked(), "既定は 3D");
  check(await v.getByTestId("morph-out-new").isChecked(), "既定は新しい塗り ROI");
  await v.screenshot({ path: path.join(OUT, "01-dialog.png") });
  const t0 = Date.now();
  const msg1 = await runAndRead(v);
  console.log("dilate 3D:", msg1, `${Date.now() - t0} ms（待ち 1.5 s を含む）`);
  const expDil = dilated3d(3);
  check((await rows(v).count()) === 2, "塗り ROI が 1 件増える");
  check((await total1(v)) === expDil, `膨張 3 mm（3D）の画素数が式と一致 = ${expDil}`, await total1(v));
  const ml = (n: number) => (n * COL * ROW * DZ) / 1000;
  const shown = [...msg1.matchAll(/([\d.]+) mL/g)].map((m) => Number(m[1]));
  // 画面の体積は輪郭の角柱の体積なので、画素数 × 画素の体積とは境界の分だけ違いうる。
  check(shown.length === 2 && Math.abs(shown[0] - ml(SOURCE)) < 0.02 * ml(SOURCE) && Math.abs(shown[1] - ml(expDil)) < 0.02 * ml(expDil),
    "完了の文の体積（前 → 後）が画素数の体積と 2% 以内", { shown, voxel: [ml(SOURCE), ml(expDil)] });
  await v.screenshot({ path: path.join(OUT, "02-dilated.png") });
  await v.getByTestId("morph-close").click();
  check((await activate(v, 0)) === SOURCE, "元の塗りは変わらない", await total1(v));

  // 2. 収縮 2 mm・2D
  await openMorph(v, 0);
  await v.getByTestId("morph-op").selectOption("erode");
  await v.getByTestId("morph-radius").fill("2");
  await v.getByTestId("morph-dim-2d").check();
  await runAndRead(v);
  const expEro = eroded2d(2);
  check((await total1(v)) === expEro, `収縮 2 mm（2D）の画素数が式と一致 = ${expEro}`, await total1(v));
  await v.getByTestId("morph-close").click();
  await activate(v, 0);

  // 3. 開は元より小さく、閉は元以上
  for (const [op, ok] of [["open", (n: number) => n < SOURCE && n > 0], ["close", (n: number) => n >= SOURCE]] as const) {
    await openMorph(v, 0);
    await v.getByTestId("morph-op").selectOption(op);
    await runAndRead(v);
    const n = await total1(v);
    check(ok(n), `${op}（3 mm・3D）の画素数 ${n}（元 ${SOURCE}）`, n);
    await v.getByTestId("morph-close").click();
    await activate(v, 0);
  }

  // 3b. 凸包。期待値は同じファントムを scikit-image で数えたもの（アプリと別の実装）。
  const hull = JSON.parse(execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "hull-expect.py"), CASE]).toString()) as Record<string, number>;
  console.log("hull expect", hull);
  check(hull.source === SOURCE && hull.all2d > SOURCE && hull.all3d > hull.all2d, "期待値の前提（全体の凸包は元より大きい）", hull);
  const runHull = async (row: number, dim: "2d" | "3d", each: boolean, overwrite = false): Promise<void> => {
    await openMorph(v, row);
    await v.getByTestId("morph-op").selectOption("hull");
    check((await v.getByTestId("morph-radius").count()) === 0, "凸包に半径の欄は無い");
    await v.getByTestId(`morph-dim-${dim}`).check();
    await v.getByTestId("morph-hull-per-object").setChecked(each);
    if (overwrite) {
      await v.getByTestId("morph-out-overwrite").check();
      await v.getByTestId("morph-run").click();
      await runAndRead(v, "morph-confirm");
    } else {
      await runAndRead(v);
    }
  };
  for (const [dim, each, key] of [["2d", false, "all2d"], ["3d", false, "all3d"], ["3d", true, "each3d"], ["2d", true, "each2d"]] as const) {
    const t = Date.now();
    await runHull(0, dim, each);
    console.log(`hull ${key}: ${Date.now() - t} ms（操作の待ちを含む）`);
    check((await total1(v)) === hull[key], `凸包 ${dim}${each ? "・塊ごと" : ""} = ${hull[key]} 画素`, await total1(v));
    if (key === "all3d") await v.screenshot({ path: path.join(OUT, "06-hull-3d.png") });
    await v.getByTestId("morph-close").click();
    if (key === "all2d") await v.screenshot({ path: path.join(OUT, "07-hull-2d.png") });
    await activate(v, 0);
  }
  // チェックは開き直しても残る（直前はオン）。
  await openMorph(v, 0);
  await v.getByTestId("morph-op").selectOption("hull");
  check(await v.getByTestId("morph-hull-per-object").isChecked(), "［塊ごとに処理する］は開き直しても残る");
  await v.screenshot({ path: path.join(OUT, "08-hull-dialog.png") });
  await v.getByTestId("morph-close").click();
  // 上書き（塊ごとの結果＝元と同じ塗りを、全体の凸包で置き換える）
  const last = (await rows(v).count()) - 1;
  check((await activate(v, last)) === hull.each2d, "最後の行は 2D・塊ごとの結果", hull.each2d);
  await runHull(last, "2d", false, true);
  await v.getByTestId("morph-close").click();
  check((await total1(v)) === hull.all2d, `上書きの凸包も ${hull.all2d} 画素`, await total1(v));
  await activate(v, 0);

  // 4. 上書き
  const before = await rows(v).count();
  await openMorph(v, 0);
  await v.getByTestId("morph-op").selectOption("erode");
  await v.getByTestId("morph-radius").fill("2");
  await v.getByTestId("morph-dim-2d").check();
  await v.getByTestId("morph-out-overwrite").check();
  await v.getByTestId("morph-run").click();
  await v.waitForTimeout(1_000);
  check((await total1(v)) === SOURCE, "確認を押すまで元は変わらない");
  await v.screenshot({ path: path.join(OUT, "03-confirm.png") });
  await runAndRead(v, "morph-confirm");
  await v.getByTestId("morph-close").click();
  check((await total1(v)) === expEro, `上書きで元が ${expEro} になる`, await total1(v));
  check((await rows(v).count()) === before, "上書きでは行が増えない", await rows(v).count());
  await v.screenshot({ path: path.join(OUT, "04-overwritten.png") });

  // 5. 開き直しても残る（自動保存）
  await v.waitForTimeout(3_000);
  await v.close();
  v = await openViewer(driver, main);
  await openRoiManager(v);
  await v.waitForTimeout(5_000);
  const n = await rows(v).count();
  check(n === before, `開き直すと塗り ROI が ${before} 件戻る`, n);
  const restored: number[] = [];
  for (let i = 0; i < n; i++) restored.push(await activate(v, i));
  console.log("restored", restored);
  await gotoSlice(v, 12);
  check(restored.includes(expDil), "膨張の結果が残っている", restored);
  check(restored.filter((c) => c === expEro).length === 2, "収縮の結果と、上書きした元が残っている", restored);
  await v.screenshot({ path: path.join(OUT, "05-restored.png") });
  // 6. 塗りと面の図形をまとめて。図形の画素は、患者座標の矩形に画素中心が入るかで数える（アプリの画素化と別）。
  const origin = JSON.parse(execFileSync("python3", ["-c",
    "import sys,json,pathlib,pydicom;d=[pydicom.dcmread(p) for p in pathlib.Path(sys.argv[1]).rglob('*') if p.is_file() and p.suffix!='.json'];print(json.dumps(min((list(map(float,x.ImagePositionPatient)) for x in d),key=lambda q:q[2])))",
    CASE]).toString()) as number[];
  type World = { uid: string; tool: string; points: number[][] };
  const world = async (): Promise<World[]> => (await v.evaluate("window.__graphyDebug.getAnnotationWorldPoints()")) as World[];
  const box = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
  const at = (fx: number, fy: number) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });
  const draw = async (label: RegExp, z: number, a: { x: number; y: number }, b: { x: number; y: number }) => {
    await v.getByTestId("dim-slider-z").fill(String(z));
    await v.waitForTimeout(900);
    await v.getByTestId("viewer2d-menu-roi").click();
    await v.getByRole("button", { name: label }).first().click();
    await v.mouse.move(a.x, a.y);
    await v.mouse.down();
    await v.mouse.move(b.x, b.y, { steps: 8 });
    await v.mouse.up();
    await v.waitForTimeout(900);
  };
  await draw(/矩形 ROI/, 5, at(0.4, 0.4), at(0.48, 0.503));
  await draw(/矩形 ROI/, 15, at(0.46, 0.55), at(0.56, 0.62));
  const rects = (await world()).filter((a) => a.tool === "RectangleROI");
  check(rects.length === 2, "矩形を 2 つ描けた", rects.length);
  const voxels = new Set<string>();
  const slicesOfRects: number[] = [];
  for (const r of rects) {
    const xs = r.points.map((q) => (q[0] - origin[0]) / COL), ys = r.points.map((q) => (q[1] - origin[1]) / ROW);
    const k = Math.round((r.points[0][2] - origin[2]) / DZ);
    slicesOfRects.push(k);
    // 辺が画素の中心に乗ると、期待値の数え方が境界の扱いに依存する。乗っていないことを確かめる。
    check([...xs, ...ys].every((u) => Math.abs(u - Math.round(u)) > 0.01), "矩形の辺は画素の中心に乗っていない", { xs, ys });
    for (let y = Math.ceil(Math.min(...ys)); y <= Math.floor(Math.max(...ys)); y++)
      for (let x = Math.ceil(Math.min(...xs)); x <= Math.floor(Math.max(...xs)); x++) voxels.add(`${k},${y},${x}`);
  }
  check(new Set(slicesOfRects).size === 2 && voxels.size > 100, "2 つは別のスライスで、画素がある", { slicesOfRects, n: voxels.size });
  const inEroded = (k: number, y: number, x: number) => BOXES.some((b) => k >= b.k[0] && k <= b.k[1] && y >= b.y[0] && y <= b.y[1] && x >= b.x[0] && x <= b.x[1]
    && Math.min((x - b.x[0] + 1) * COL, (b.x[1] - x + 1) * COL, (y - b.y[0] + 1) * ROW, (b.y[1] - y + 1) * ROW) > 2);
  const expUnion = expEro + [...voxels].filter((s) => !inEroded(...(s.split(",").map(Number) as [number, number, number]))).length;

  const shapeRows = v.locator('[data-testid="roi-row"][data-kind="shape"]');
  const pick = async (paintedRow: number | null, shapes: boolean) => {
    for (let j = 0; j < (await rows(v).count()); j++) await rows(v).nth(j).getByTestId("roi-row-select").setChecked(j === paintedRow);
    for (let j = 0; j < (await shapeRows.count()); j++) await shapeRows.nth(j).getByTestId("roi-row-select").setChecked(shapes);
  };
  const open = async () => {
    await v.getByTestId("roi-mgr-morph").click();
    await v.getByTestId("morph-dialog").waitFor();
    await v.waitForTimeout(1_500);
  };
  let src = -1;
  for (let i = 0; i < (await rows(v).count()) && src < 0; i++) if ((await activate(v, i)) === expEro) src = i;
  check(src >= 0, "元に使う塗りがある", src);
  const painted0 = await rows(v).count();
  await pick(src, true);
  await open();
  check(/塗り 1 件・図形 2 件/.test(await v.getByTestId("morph-inputs").innerText()), "対象の内訳が出る", await v.getByTestId("morph-inputs").innerText());
  check((await v.getByTestId("morph-out-overwrite").count()) === 0 && (await v.getByTestId("morph-out-new").isChecked()), "複数では上書きは無く、既定は新規");
  await v.screenshot({ path: path.join(OUT, "09-multi-dialog.png") });
  await v.getByTestId("morph-op").selectOption("fill");
  await runAndRead(v);
  await v.getByTestId("morph-close").click();
  check((await total1(v)) === expUnion, `塗り＋矩形 2 つの和 = ${expUnion} 画素`, await total1(v));
  check((await rows(v).count()) === painted0 + 1 && (await shapeRows.count()) === 2, "元は残り、結果が 1 件増える");

  // 矩形だけの凸包 3D。期待値は scikit-image。
  const expHull = Number(execFileSync("python3", ["-c",
    "import sys,json,numpy as np;from skimage.morphology import convex_hull_image as h;a=np.zeros((40,112,128),bool)\nfor k,y,x in json.loads(sys.argv[1]): a[k,y,x]=True\nprint(int(h(a).sum()))",
    JSON.stringify([...voxels].map((s) => s.split(",").map(Number)))]).toString());
  await pick(null, true);
  await open();
  await v.getByTestId("morph-op").selectOption("hull");
  await v.getByTestId("morph-dim-3d").check();
  await v.getByTestId("morph-hull-per-object").setChecked(false);
  await runAndRead(v);
  await v.getByTestId("morph-close").click();
  check(expHull > voxels.size && (await total1(v)) === expHull, `矩形 2 つの凸包 3D = ${expHull} 画素（間も埋まる、元 ${voxels.size}）`, await total1(v));
  await v.getByTestId("dim-slider-z").fill("10");
  await v.waitForTimeout(1_200);
  await v.screenshot({ path: path.join(OUT, "10-hull-between.png") });

  // 置き換え: 確認の前は何も変わらず、承諾で元が消える。
  const painted1 = await rows(v).count();
  await pick(src, true);
  await open();
  await v.getByTestId("morph-op").selectOption("fill");
  await v.getByTestId("morph-out-replace").check();
  await v.getByTestId("morph-run").click();
  await v.getByTestId("morph-confirm").waitFor();
  await v.getByTestId("morph-close").click();
  check((await rows(v).count()) === painted1 && (await shapeRows.count()) === 2, "確認で閉じると何も変わらない");
  await pick(src, true);
  await open();
  await v.getByTestId("morph-op").selectOption("fill");
  await v.getByTestId("morph-out-replace").check();
  await v.getByTestId("morph-run").click();
  await runAndRead(v, "morph-confirm");
  await v.getByTestId("morph-close").click();
  check((await total1(v)) === expUnion, `置き換えの結果 = ${expUnion} 画素`, await total1(v));
  check((await rows(v).count()) === painted1 && (await shapeRows.count()) === 0, "元の塗り・矩形が消え、結果 1 件になる", { painted: await rows(v).count(), shapes: await shapeRows.count() });
  await v.screenshot({ path: path.join(OUT, "11-replaced.png") });
  await v.waitForTimeout(3_000);
  await v.close();
  v = await openViewer(driver, main);
  await openRoiManager(v);
  await v.waitForTimeout(5_000);
  const kept: number[] = [];
  for (let i = 0; i < (await rows(v).count()); i++) kept.push(await activate(v, i));
  check(kept.length === painted1 && kept.filter((c) => c === expEro).length === 1 && kept.filter((c) => c === expUnion).length === 2
    && (await v.locator('[data-testid="roi-row"][data-kind="shape"]').count()) === 0, "開き直しても置き換わったまま", kept);

  // 点の ROI を混ぜると押せない
  await v.getByTestId("viewer2d-menu-roi").click();
  await v.getByRole("button", { name: /^点 ROI/ }).first().click();
  const box2 = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
  await v.mouse.click(box2.x + box2.width * 0.5, box2.y + box2.height * 0.5);
  await v.waitForTimeout(1_500);
  // 描いた点 ROI は自動で選択されるので、先に外す。
  const point = v.locator('[data-testid="roi-row"][data-kind="shape"]').first().getByTestId("roi-row-select");
  await point.setChecked(false);
  await rows(v).first().getByTestId("roi-row-select").setChecked(true);
  check(await v.getByTestId("roi-mgr-morph").isEnabled(), "塗りだけなら押せる");
  await point.setChecked(true);
  check(await v.getByTestId("roi-mgr-morph").isDisabled(), "点の ROI を混ぜると押せない");
  console.log("未達: Windows・macOS、実データ、不等間隔・傾斜の実画像（単体テストのみ）");
} finally {
  const failed = summary();
  await driver.stop();
  process.exitCode = failed ? 1 : 0;
}
