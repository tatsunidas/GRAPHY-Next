/*
 * ROI マネージャの「輪郭にする」（塗り ROI → スライスごと・塊ごとの閉じた ROI）を実機で確かめるスパイク（`fw/roi-manager-design.md`）。
 *
 * 実行:  cd automator && npx tsx src/spike/maskToContourCheck.ts
 *
 * 合成 CT（`scripts/make-ct-quant-phantom.py`、128×112×40、画素 0.8（行）× 0.7（列）mm、間隔 2.5 mm）で、
 * しきい値 [40, 70] を全スライスに塗ると、互いに離れた直方体 3 つになる。輪郭の数・位置・面積の期待値は
 * 直方体の大きさから出し、アプリの輪郭化とは独立にする。空気のしきい値では、直方体が穴になる。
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

const OUT = process.env.M2C_OUT ?? path.join(AUTOMATOR_ROOT, ".results", "mask-to-contour-check");
fs.mkdirSync(OUT, { recursive: true });
const CASE = path.join(OUT, "phantom");
execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "make-ct-quant-phantom.py"), CASE], { stdio: "ignore" });

const { check, summary } = createChecker();

// ── 期待値 ─────────────────────────────────────────────────────────
const NZ = 40, COL = 0.7, ROW = 0.8, DZ = 2.5, ORIGIN = [-50, -40, 100];
type Box = { k: [number, number]; y: [number, number]; x: [number, number] };
// [40, 70] に入る直方体（両端を含む画素番号）
const BOXES: Box[] = [
  { k: [8, 19], y: [50, 69], x: [15, 44] },
  { k: [2, 37], y: [10, 59], x: [70, 109] },
  { k: [25, 34], y: [75, 99], x: [60, 79] },
];
const span = ([a, b]: [number, number]) => b - a + 1;
const boxesAt = (k: number) => BOXES.filter((b) => k >= b.k[0] && k <= b.k[1]);
const CONTOURS = BOXES.reduce((s, b) => s + span(b.k), 0);
const SOURCE = BOXES.reduce((s, b) => s + span(b.k) * span(b.x) * span(b.y), 0);
// 空気（[-1100, -900]）の穴は、各スライスの直方体（fat も含む。どれも面内で離れている）の数の合計
const AIR_HOLES = CONTOURS + 20;

type WAnn = { uid: string; tool: string; refImageId: string | null; points: number[][]; polyline: number[][] };
type CAnn = { uid: string; polyline: number[][] };
const HOST = "viewer2d-canvas-host";
const world = (p: Page) => p.evaluate(`window.__graphyDebug.getAnnotationWorldPoints()`) as Promise<WAnn[]>;
const canv = (p: Page) => p.evaluate(`window.__graphyDebug.getAnnotationCanvasPoints()`) as Promise<CAnn[]>;
const samples = (p: Page) =>
  p.evaluate(`window.__graphyDebug.getRoiStatsPair()`) as Promise<Array<{ uid: string; byUidSamples: number | null }>>;
const total1 = async (p: Page): Promise<number> =>
  p.evaluate(() => (window as any).__graphyDebug.getSegCounts()?.total["1"] ?? 0);
const rows = (p: Page) => p.locator('[data-testid="roi-row"][data-kind="painted"]');
const eye = (p: Page, i: number) => rows(p).nth(i).locator("[data-eye]").getAttribute("data-eye");

/** 輪郭（患者座標。axial）の面積 mm² と外接の箱。 */
function measure(poly: number[][]) {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  const xs = poly.map((q) => q[0]), ys = poly.map((q) => q[1]);
  return { area: Math.abs(a) / 2, x: [Math.min(...xs), Math.max(...xs)], y: [Math.min(...ys), Math.max(...ys)], z: poly[0][2] };
}
/** 直方体の、画素の縁で測った箱（画素の中心は ORIGIN + 番号 × 間隔）。 */
const truth = (b: Box) => ({
  x: [ORIGIN[0] + (b.x[0] - 0.5) * COL, ORIGIN[0] + (b.x[1] + 0.5) * COL],
  y: [ORIGIN[1] + (b.y[0] - 0.5) * ROW, ORIGIN[1] + (b.y[1] + 0.5) * ROW],
});

async function threshold(v: Page, lower: string, upper: string): Promise<void> {
  await v.getByTestId("viewer2d-menu-roiTools").click();
  await v.getByRole("button", { name: /^しきい値/ }).first().click();
  await v.waitForTimeout(1_500);
  for (const [id, val] of [["threshold-lower", lower], ["threshold-upper", upper]]) {
    await v.getByTestId(id).fill(val);
    await v.getByTestId(id).press("Enter");
  }
  await v.getByTestId("threshold-scope-all").click();
  await v.waitForTimeout(4_000);
  await v.getByTestId("threshold-commit").click();
  await v.waitForTimeout(2_000);
}

/** canvas 座標（CSS px）の折れ線に沿って生の Pointer/Mouse イベントでドラッグ（Playwright の mouse は Cornerstone に届かない）。 */
async function dragPath(page: Page, pts: number[][], steps = 8): Promise<void> {
  const args = JSON.stringify({ host: HOST, pts, steps });
  await page.evaluate(`
    (function (a) {
      var canvas = document.querySelector('[data-testid="' + a.host + '"] canvas');
      var r = canvas.getBoundingClientRect();
      function fire(type, x, y, btns) {
        var c = { bubbles: true, cancelable: true, composed: true, clientX: r.left + x, clientY: r.top + y, button: 0, buttons: btns };
        canvas.dispatchEvent(new PointerEvent(type, Object.assign({}, c, { pointerId: 1, pointerType: "mouse", isPrimary: true })));
        canvas.dispatchEvent(new MouseEvent(type.replace("pointer", "mouse"), c));
      }
      fire("pointermove", a.pts[0][0], a.pts[0][1], 0);
      fire("pointerdown", a.pts[0][0], a.pts[0][1], 1);
      for (var k = 1; k < a.pts.length; k++) for (var i = 1; i <= a.steps; i++)
        fire("pointermove", a.pts[k-1][0] + (a.pts[k][0] - a.pts[k-1][0]) * i / a.steps, a.pts[k-1][1] + (a.pts[k][1] - a.pts[k-1][1]) * i / a.steps, 1);
      var e = a.pts[a.pts.length - 1];
      fire("pointerup", e[0], e[1], 0);
    })(${args})
  `);
  await page.waitForTimeout(800);
}
async function pickTool(page: Page, labelRe: RegExp): Promise<void> {
  await page.getByTestId("viewer2d-menu-roi").click();
  const item = page.getByRole("button", { name: labelRe }).first();
  await item.waitFor({ state: "visible", timeout: 5_000 }).catch(async () => {
    await page.screenshot({ path: path.join(OUT, "pickTool-fail.png") });
  });
  await item.click({ timeout: 5_000 });
  await page.waitForTimeout(250);
}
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


const driver = new WebDriver({ http: 18590, scp: 18591, vite: 18593 }, { viewport: { width: 1600, height: 900 }, locale: "ja-JP" });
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
  let pageErrors = 0;
  v.on("pageerror", (e) => { pageErrors++; console.log(`  [page error] ${e.message}`); });

  const cv = await v.locator(`[data-testid="${HOST}"] canvas`).first().boundingBox();
  await v.mouse.click(cv!.x + 5, cv!.y + 5);
  await threshold(v, "40", "70");
  await openRoiManager(v);
  await v.waitForTimeout(1_500);
  check((await total1(v)) === SOURCE, `元の塗り = ${SOURCE} 画素`, await total1(v));
  check((await rows(v).count()) === 1 && (await eye(v, 0)) === "open", "塗り ROI は 1 件で、表示されている");
  check((await world(v)).length === 0, "前提: 形の ROI は無い");

  // 1. ［輪郭にする］
  await rows(v).nth(0).getByTestId("mask-to-contour").click();
  await v.waitForTimeout(3_000);
  await v.screenshot({ path: path.join(OUT, "01-converted.png") });
  const anns = await world(v);
  check(anns.length === CONTOURS, `輪郭は ${CONTOURS} 件（直方体が乗るスライス数の合計）`, anns.length);
  check(anns.every((a) => a.tool.toLowerCase().includes("freehand")), "すべてフリーハンドの ROI", [...new Set(anns.map((a) => a.tool))]);

  // 2. 位置と面積（患者座標）。各輪郭を、同じスライス・同じ位置の直方体に突き合わせる。
  let matched = 0, worstEdge = 0, worstArea = 0;
  const perSlice = new Map<number, number>();
  for (const a of anns) {
    const m = measure(a.polyline);
    const k = Math.round((m.z - ORIGIN[2]) / DZ);
    perSlice.set(k, (perSlice.get(k) ?? 0) + 1);
    const b = boxesAt(k).find((c) => { const t = truth(c); return Math.abs(t.x[0] - m.x[0]) < 1 && Math.abs(t.y[0] - m.y[0]) < 1; });
    if (!b) continue;
    matched++;
    const t = truth(b);
    worstEdge = Math.max(worstEdge, Math.abs(m.x[0] - t.x[0]) / COL, Math.abs(m.x[1] - t.x[1]) / COL, Math.abs(m.y[0] - t.y[0]) / ROW, Math.abs(m.y[1] - t.y[1]) / ROW);
    const exact = span(b.x) * span(b.y);
    // 間引きの許容は 0.5 画素なので、面積の差は 周長 × 0.5 画素を超えない。
    worstArea = Math.max(worstArea, Math.abs(m.area / (COL * ROW) - exact) / (span(b.x) + span(b.y)));
  }
  check(matched === CONTOURS, "全輪郭が、そのスライスの直方体の位置にある", matched);
  check([...perSlice].every(([k, n]) => n === boxesAt(k).length), "スライスごとの件数が直方体の数と一致", Object.fromEntries(perSlice));
  check(worstEdge <= 0.5 + 1e-3, `外接の箱が画素の縁と 0.5 画素以内（最大 ${worstEdge.toFixed(3)}）`, worstEdge);
  check(worstArea <= 1, `面積の差が周長の半画素ぶん以内（周長×0.5 画素に対する比 最大 ${worstArea.toFixed(3)}）`, worstArea);

  // 3. 元の塗りは残って隠れる
  check((await total1(v)) === SOURCE, "元の塗りの画素数は変わらない", await total1(v));
  check((await eye(v, 0)) === "closed", "元の塗りは非表示になる", await eye(v, 0));
  const stats = (await samples(v)).filter((s) => s.byUidSamples !== null);
  const exactCounts = BOXES.map((b) => span(b.x) * span(b.y));
  check(stats.length > 0 && stats.every((s) => exactCounts.some((n) => s.byUidSamples === n)),
    "各輪郭の統計の画素数が、直方体の断面の画素数と同じ", { got: stats.map((s) => s.byUidSamples), exactCounts });
  const names = await v.locator('[data-testid="roi-mgr-row"] input[type="text"], [data-testid="roi-mgr-row"] input:not([type])').evaluateAll((els) => [...new Set(els.map((e) => (e as HTMLInputElement).value))]);
  check(names.length === 1 && /\(輪郭\)$/.test(String(names[0])), "名前は「元の名前 (輪郭)」で、「コピー」は付かない", names);

  // 4. 押し整える（表示中のスライスの輪郭の右辺を、内側から外へ）
  await v.keyboard.press("Escape");
  await gotoSlice(v, 12);
  const onShown = (await world(v)).find((a) => Math.abs(a.polyline[0][2] - (ORIGIN[2] + 12 * DZ)) < 0.1 && Math.abs(measure(a.polyline).x[0] - truth(BOXES[0]).x[0]) < 1)!;
  const target = (await canv(v)).find((a) => a.uid === onShown.uid)!;
  const xs = target.polyline.map((q) => q[0]), ys = target.polyline.map((q) => q[1]);
  const right = Math.max(...xs), midY = (Math.min(...ys) + Math.max(...ys)) / 2;
  const before = (await world(v)).find((a) => a.uid === target.uid)!.polyline;
  await v.getByTestId("viewer2d-menu-roi").click();
  await v.getByRole("button", { name: /^(✓\s*)?輪郭を押し整え$/ }).first().click();
  await v.waitForTimeout(500);
  await dragPath(v, [[right - 8, midY], [right + 30, midY]]);
  const after = (await world(v)).find((a) => a.uid === target.uid)!.polyline;
  check(Math.max(...after.map((q) => q[0])) > Math.max(...before.map((q) => q[0])) + 1, "押し整えで輪郭が右へ張り出す",
    [Math.max(...before.map((q) => q[0])), Math.max(...after.map((q) => q[0]))]);
  await v.screenshot({ path: path.join(OUT, "02-sculpted.png") });

  // 5. 開き直しても残る
  await v.waitForTimeout(3_000);
  await v.close();
  v = await openViewer(driver, main);
  v.on("pageerror", (e) => { pageErrors++; console.log(`  [page error] ${e.message}`); });
  await openRoiManager(v);
  await v.waitForTimeout(6_000);
  const cv2 = await v.locator(`[data-testid="${HOST}"] canvas`).first().boundingBox();
  await v.mouse.click(cv2!.x + 5, cv2!.y + 5);
  const restored = await world(v);
  console.log("開き直した直後の元の塗り:", await eye(v, 0));
  check(restored.length === CONTOURS, `開き直すと輪郭が ${CONTOURS} 件戻る`, restored.length);
  await v.screenshot({ path: path.join(OUT, "03-restored.png") });

  // 6. 穴: 空気を塗ると直方体が穴になる。外周だけを輪郭にし、穴の数を知らせる。
  const paintedBefore = await rows(v).count();
  await threshold(v, "-1100", "-900");
  check((await rows(v).count()) === paintedBefore + 1, "空気の塗り ROI が 1 件増える", await rows(v).count());
  const beforeAir = (await world(v)).length;
  let airRow = -1;
  for (let i = 0; i < (await rows(v).count()); i++) {
    await rows(v).nth(i).getByTestId("roi-active-brush").click();
    await v.waitForTimeout(800);
    if ((await total1(v)) > SOURCE * 2) { airRow = i; break; }
  }
  await rows(v).nth(airRow).getByTestId("mask-to-contour").click();
  const toast = v.getByText(/輪郭の ROI を \d+ 件作りました/);
  await toast.waitFor({ timeout: 20_000 });
  const msg = await toast.innerText();
  await v.waitForTimeout(2_000);
  await v.screenshot({ path: path.join(OUT, "04-air-holes.png") });
  check(!msg.includes("{"), "通知に置き換え忘れが無い", msg);
  check(Number(/ROI を (\d+) 件/.exec(msg)?.[1]) === NZ, `外周は 1 スライスに 1 件＝${NZ} 件`, msg);
  check(Number(/穴 (\d+) 個/.exec(msg)?.[1]) === AIR_HOLES, `穴は ${AIR_HOLES} 個と知らせる`, msg);
  check((await world(v)).length === beforeAir + NZ, "増えた ROI の数も一致する", (await world(v)).length - beforeAir);
  check(pageErrors === 0, "画面の例外は無い", pageErrors);
  console.log("未達: Windows・macOS、実データ、傾斜の実画像、ThickSlab 中の拒否と複数タイル（実アプリでは未確認）");
} finally {
  const failed = summary();
  await driver.stop();
  process.exitCode = failed ? 1 : 0;
}
