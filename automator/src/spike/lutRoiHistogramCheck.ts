/*
 * LUT 詳細設定のヒストグラムの「ROI 内のみ」を実アプリで測る。
 *
 * 実行（専用ポート。表示の無い環境では xvfb-run を付ける）:
 *   cd automator
 *   GRAPHY_AUTOMATOR_HTTP_PORT=19831 GRAPHY_AUTOMATOR_SCP_PORT=19832 GRAPHY_AUTOMATOR_VITE_PORT=19833 \
 *     xvfb-run -a -s "-screen 0 1920x1200x24" timeout 900 npx tsx src/spike/lutRoiHistogramCheck.ts
 *   SUV 校正した PET は GRAPHY_LUT_SAMPLES（既定 ~/graphy-demo-samples）の PSMA_0198cdca94fbb95f/PET を使う（無ければ未達）。
 *
 * データ: tileSoloSynth.py の合成 CT の 1 シリーズ（値 = 列 x × 8 + スライス z × 40、128×128×16、画素 1.5 mm・間隔 3 mm）。
 * 期待値はこの式から手で導く: 範囲が「表示中のスライス」なら 横軸は [z×40, z×40+1016] で、列 x の階級は floor(x×8×256/1016)。
 *   列 20〜29 の 10×10 の ROI は、階級 40,42,…,58 が各 10。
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
import { collectPageErrors } from "./pageErrors.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "lut-roi-histogram");
const SAMPLES = process.env.GRAPHY_LUT_SAMPLES ?? path.join(os.homedir(), "graphy-demo-samples");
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

/** 列 x0〜x0+9 の 10×10 の期待（階級と画素数）。 */
const square = (x0: number): [number, number][] => Array.from({ length: 10 }, (_, k) => [Math.floor(((x0 + k) * 8 * 256) / 1016), 10]);
const sum = (counts: [number, number][]) => counts.reduce((s, [, n]) => s + n, 0);

interface Status {
  state: string;
  pixels: number | null;
  counts: [number, number][] | null;
  text: string;
}

async function status(p: Page): Promise<Status | null> {
  const el = p.getByTestId("lut-hist-status");
  if (!(await el.count())) return null;
  const [state, pixels, counts, text] = await Promise.all([
    el.getAttribute("data-state"),
    el.getAttribute("data-pixels"),
    el.getAttribute("data-counts"),
    el.innerText(),
  ]);
  return { state: state ?? "", pixels: pixels === null ? null : Number(pixels), counts: counts ? JSON.parse(counts) : null, text };
}

/** 条件を満たすまで待つ（最長 6 秒）。最後に読んだ状態を返す。 */
async function waitStatus(p: Page, ok: (s: Status) => boolean): Promise<Status | null> {
  let last: Status | null = null;
  for (let i = 0; i < 40; i++) {
    await p.waitForTimeout(150);
    last = await status(p);
    if (last && ok(last)) break;
  }
  return last;
}

async function expectPixels(p: Page, label: string, pixels: number, counts?: [number, number][]): Promise<void> {
  const same = (s: Status) => s.state === "ok" && s.pixels === pixels && (!counts || JSON.stringify(s.counts) === JSON.stringify(counts));
  const s = await waitStatus(p, same);
  check(!!s && same(s), `${label}: ${pixels} 画素${counts ? "・階級も一致" : ""}`, s);
}

async function expectState(p: Page, label: string, state: string): Promise<void> {
  const s = await waitStatus(p, (x) => x.state === state);
  check(s?.state === state, `${label}: ${state}（「${s?.text ?? ""}」）`, s);
}

// ── ROI の操作 ──
/** 画像の画素座標（列, 行。画素の中心が整数）→ canvas の CSS px。 */
async function canvasPoints(p: Page, pts: [number, number][]): Promise<number[][]> {
  return (await p.evaluate(`(function () {
    var fr = window.__graphyDebug.imagePixelsToCanvasFraction(${JSON.stringify(pts)});
    var c = document.querySelector('[data-testid="viewer2d-canvas-host"] canvas');
    return fr.map(function (f) { return [f.fx * c.clientWidth, f.fy * c.clientHeight]; });
  })()`)) as number[][];
}

/** canvas へ直接イベントを送る（詳細設定のダイアログが画像に重なっていても届く。page.mouse は Cornerstone に届かない）。 */
async function dragCanvas(p: Page, pts: number[][], mods: { ctrl?: boolean; click?: boolean } = {}): Promise<void> {
  await p.evaluate(`(function (a) {
    var canvas = document.querySelector('[data-testid="viewer2d-canvas-host"] canvas');
    var r = canvas.getBoundingClientRect();
    function fire(type, pt, btns) {
      var c = { bubbles: true, cancelable: true, composed: true, clientX: r.left + pt[0], clientY: r.top + pt[1], button: 0, buttons: btns, ctrlKey: !!a.mods.ctrl };
      canvas.dispatchEvent(new PointerEvent(type, Object.assign({}, c, { pointerId: 1, pointerType: "mouse", isPrimary: true })));
      canvas.dispatchEvent(new MouseEvent(type.replace("pointer", "mouse"), c));
    }
    fire("pointermove", a.pts[0], 0);
    fire("pointerdown", a.pts[0], 1);
    for (var k = 1; k < a.pts.length; k++)
      for (var i = 1; i <= 8; i++) fire("pointermove", [0, 1].map(function (j) { return a.pts[k - 1][j] + (a.pts[k][j] - a.pts[k - 1][j]) * i / 8; }), 1);
    var e = a.pts[a.pts.length - 1];
    fire("pointerup", e, 0);
    if (a.mods.click) canvas.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, clientX: r.left + e[0], clientY: r.top + e[1], button: 0, ctrlKey: !!a.mods.ctrl }));
  })(${JSON.stringify({ pts, mods })})`);
  await p.waitForTimeout(700);
}

async function pickTool(p: Page, label: RegExp, menu = "roi"): Promise<void> {
  await p.getByTestId(`viewer2d-menu-${menu}`).click();
  await p.getByRole("button", { name: label }).first().click();
  await p.waitForTimeout(250);
}
/** 列 x0〜x0+9・行 y0〜y0+9 の画素の中心だけを含む矩形（辺は画素の境目）。 */
async function drawSquare(p: Page, x0: number, y0: number): Promise<void> {
  await dragCanvas(p, await canvasPoints(p, [[x0 - 0.5, y0 - 0.5], [x0 + 9.5, y0 + 9.5]]));
}
const selectedUids = (p: Page) => p.evaluate(`window.__graphyDebug.getSelectedAnnotations()`) as Promise<string[]>;
/** ROI マネージャの行のチェックを全部外す（Esc は詳細設定も閉じるので使わない）。 */
async function deselect(p: Page): Promise<void> {
  const boxes = p.getByTestId("roi-row-select");
  for (let i = 0; i < (await boxes.count()); i++) if (await boxes.nth(i).isChecked()) await boxes.nth(i).uncheck();
  await p.waitForTimeout(400);
}
async function setSlice(p: Page, z: number): Promise<void> {
  await p.getByTestId("dim-slider-z").first().fill(String(z));
  await p.waitForTimeout(900);
}
async function openAdv(p: Page, opener: string): Promise<void> {
  await p.getByTestId(opener).first().click();
  await p.getByTestId("lut-dialog").waitFor({ state: "visible", timeout: 10_000 });
  if (!(await p.getByTestId("lut-editor").isVisible().catch(() => false))) await p.getByTestId("lut-tab-advanced").click();
  await p.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 60_000 });
  await p.waitForTimeout(400);
}
async function closeAdv(p: Page): Promise<void> {
  await p.getByTestId("lut-advanced-close").click();
  await p.getByTestId("lut-dialog").waitFor({ state: "hidden", timeout: 5000 });
}
const editorPoints = async (p: Page): Promise<number> => JSON.parse((await p.getByTestId("lut-editor-state").textContent()) ?? "{}").points;
/** 詳細設定を左へ寄せる（右の ROI マネージャを隠さない）。 */
async function moveDialogLeft(p: Page): Promise<void> {
  const box = await p.getByTestId("lut-dialog-title").boundingBox();
  if (!box) throw new Error("ダイアログの位置を取れない");
  await p.mouse.move(box.x + 60, box.y + 8);
  await p.mouse.down();
  // 上のメニューも隠さないよう、少し下げる。
  await p.mouse.move(380, box.y + 100, { steps: 8 });
  await p.mouse.up();
}
/** 画面の読み直しが打ち切った通信のエラー。検査の操作が作るものなので、数から除く。 */
let reloadAborts = 0;
let collected: string[] = [];

const shot = async (p: Page, name: string) => void (await p.screenshot({ path: path.join(OUT_DIR, name) }));
const rows = (p: Page, kind: string) => p.locator(`[data-testid="roi-row"][data-kind="${kind}"]`);

async function openRoiManager(p: Page): Promise<void> {
  if (await p.getByTestId("roi-new-painted").isVisible().catch(() => false)) return;
  await p.getByTestId("viewer2d-menu-roiTools").click();
  await p.getByText(/^(ROI マネージャ|ROI manager)$/i).first().click();
  await p.waitForTimeout(500);
}

async function openStudy(driver: DesktopDriver): Promise<Page> {
  const main = driver.page;
  await main.evaluate(() => localStorage.setItem("graphy.locale", "ja"));
  const before = collected.length;
  await main.reload({ waitUntil: "domcontentloaded" });
  await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
  for (let i = collected.length - 1; i >= before; i--) {
    if (collected[i].includes("Failed to fetch")) {
      collected.splice(i, 1);
      reloadAborts++;
    }
  }
  await selectFirstStudy(main, createStepRecorder());
  const row = main.locator('[data-testid^="series-row-"]').first();
  await row.waitFor({ state: "visible", timeout: 15_000 });
  await row.click();
  await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 30_000 });
  await main.waitForTimeout(2500);
  return main;
}

async function check2d(driver: DesktopDriver, main: Page): Promise<void> {
  const v = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
  await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
  await v.waitForTimeout(3000);
  await openRoiManager(v);
  await setSlice(v, 2);

  console.log("\n[2D] ツールバーから: すべての画素 → 選択中の ROI");
  await openAdv(v, "toolbar-lut");
  await moveDialogLeft(v);
  check((await status(v)) === null, "既定は「すべての画素」（状態の行が無い）");
  check((await v.getByTestId("lut-hist-group").isDisabled()) === true, "グループが無いので「表示スライスのグループ」は灰色");
  // 編集中のカーブに点を 1 つ足しておく（対象を切り替えても残ることを見る）
  const cv = (await v.getByTestId("lut-editor-canvas").boundingBox())!;
  await v.mouse.click(cv.x + 10 + 0.5 * 540, cv.y + 10 + 0.5 * 204);
  await v.waitForTimeout(300);
  check((await editorPoints(v)) === 3, "カーブに点を足した（3 点）", await editorPoints(v));
  const rangeText = (await v.getByTestId("lut-editor").innerText()).split("\n")[0];
  await shot(v, "2d-1-all.png");

  await v.getByTestId("lut-hist-selected").click();
  const loading = (await status(v))?.state;
  await shot(v, "2d-2-loading.png");
  check(loading === "loading", "切り替えた直後は「読み込み中」", loading);
  await expectState(v, "ROI が無いまま「選択中の ROI」", "noSelection");
  await shot(v, "2d-3-empty.png");

  await pickTool(v, /^(矩形 ROI|Rectangle ROI)$/i);
  await drawSquare(v, 20, 20);
  check((await selectedUids(v)).length === 1, "描いた矩形が選択されている", await selectedUids(v));
  await expectPixels(v, "列 20〜29 の 10×10", 100, square(20));
  check((await editorPoints(v)) === 3, "対象を切り替えても、編集中のカーブが残る", await editorPoints(v));
  check((await v.getByTestId("lut-editor").innerText()).split("\n")[0] === rangeText, "横軸の範囲は変わらない", rangeText);
  await shot(v, "2d-4-selected.png");

  console.log("\n[2D] 移動・スライス送り・選択解除");
  const from = (await canvasPoints(v, [[24, 24]]))[0];
  const to = (await canvasPoints(v, [[34, 24]]))[0];
  await dragCanvas(v, [from, to]);
  await expectPixels(v, "内側をドラッグして 10 列右へ", 100, square(30));
  await setSlice(v, 3);
  await expectState(v, "別のスライスへ送る", "notOnSlice");
  await v.getByTestId("lut-scope-series").click();
  await v.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 30_000 });
  const s = await waitStatus(v, (x) => x.state === "ok");
  // シリーズ全体の横軸は [0, 1616]。ROI はスライス 2（値 = 8x + 80）にある。
  const expectSeries = [...Array.from({ length: 10 }, (_, k) => Math.floor(((30 + k) * 8 + 80) * (256 / 1616)))].reduce<[number, number][]>((a, b) => {
    const last = a[a.length - 1];
    if (last && last[0] === b) last[1] += 10;
    else a.push([b, 10]);
    return a;
  }, []);
  check(s?.pixels === 100 && JSON.stringify(s.counts) === JSON.stringify(expectSeries), "範囲がシリーズ全体なら、別のスライスにいても数える（階級も一致）", { s, expectSeries });
  // 横軸は範囲を読んだときのスライスで決まる（全画素のヒストグラムと同じ）ので、戻ってから範囲を切り替える。
  await setSlice(v, 2);
  await v.getByTestId("lut-scope-slice").click();
  await v.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 30_000 });
  await expectPixels(v, "戻る", 100, square(30));
  await deselect(v);
  await expectState(v, "選択を外す", "noSelection");

  console.log("\n[2D] 複数選択（半分重なる 2 矩形）・線");
  // 2 つ目は左側に重ねる（右側には 1 つ目の統計の文字があり、掴んでしまう）。
  await drawSquare(v, 25, 20);
  await expectPixels(v, "2 つ目の矩形だけが選択されている", 100, square(25));
  const boxes = rows(v, "shape").getByTestId("roi-row-select");
  check((await boxes.count()) === 2, "形の ROI の行が 2 件", await boxes.count());
  await boxes.nth(0).check();
  if (!(await boxes.nth(1).isChecked())) await boxes.nth(1).check();
  await expectPixels(v, "2 つを選択（重なりは 1 回だけ）", 150);
  await shot(v, "2d-5-two.png");
  await deselect(v);
  await pickTool(v, /^(長さ|Length)$/i, "measure");
  await dragCanvas(v, await canvasPoints(v, [[60, 60], [80, 60]]));
  await expectState(v, "長さ（面が無い）だけを選択", "noArea");
  const t = (await status(v))?.text ?? "";
  check(/1/.test(t.split("/")[1] ?? ""), "面の無い ROI の件数が 1 件と出る", t);
  await dragCanvas(v, await canvasPoints(v, [[70, 60]]), { ctrl: true, click: true });
  await expectState(v, "長さを Ctrl＋クリックで外す", "noSelection");

  console.log("\n[2D] グループ");
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await v.getByTestId("roi-group-make").click();
  await v.waitForTimeout(600);
  check((await v.getByTestId("lut-hist-group").isDisabled()) === false, "グループを作ると使える");
  await v.getByTestId("lut-hist-group").click();
  await deselect(v);
  await expectPixels(v, "グループ（選択を外していても）", 150);
  check((await v.getByTestId("lut-hist-group-select").count()) === 0, "グループが 1 つなら欄は出ない");
  await shot(v, "2d-6-group.png");
  await rows(v, "shape").nth(0).getByTestId("roi-row-visible").click();
  await expectPixels(v, "グループは非表示の ROI を除く", 100, square(25));
  await v.getByTestId("lut-hist-selected").click();
  await boxes.nth(0).check();
  await expectPixels(v, "選択中なら非表示も数える", 100, square(30));
  await rows(v, "shape").nth(0).getByTestId("roi-row-visible").click();
  await deselect(v);

  // 2 つ目のグループ
  await pickTool(v, /^(矩形 ROI|Rectangle ROI)$/i);
  await drawSquare(v, 75, 80);
  await deselect(v);
  await drawSquare(v, 60, 80);
  await deselect(v);
  await boxes.nth(2).check();
  await boxes.nth(3).check();
  await v.getByTestId("roi-group-make").click();
  await v.waitForTimeout(600);
  await deselect(v);
  await v.getByTestId("lut-hist-group").click();
  const sel = v.getByTestId("lut-hist-group-select");
  await sel.waitFor({ state: "visible", timeout: 5000 });
  const options = await sel.locator("option").allInnerTexts();
  check(options.length === 2, "グループが 2 つなら選ぶ欄が出る", options);
  await sel.selectOption({ index: 1 });
  await expectPixels(v, "2 つ目のグループ", 200, [...square(60), ...square(75)].sort((a, b) => a[0] - b[0]));
  await sel.selectOption({ index: 0 });
  await expectPixels(v, "1 つ目のグループ", 150);
  await setSlice(v, 5);
  await expectState(v, "グループの無いスライス", "notOnSlice");
  await setSlice(v, 2);

  console.log("\n[2D] 球・塗り");
  await v.getByTestId("lut-hist-selected").click();
  await deselect(v);
  // 画素 (50,50) の中心、スライス 2（z = 6 mm）。半径 7.5 mm = 5 画素 → 格子点 81 個。
  await v.evaluate(`window.__graphyDebug.seedSphere3D([75, 75, 6], 7.5)`);
  await v.waitForTimeout(800);
  const sphereRow = rows(v, "sphere").first();
  await sphereRow.getByTestId("roi-row-select").check();
  const ball: [number, number][] = [];
  for (let x = 45; x <= 55; x++) ball.push([Math.floor((x * 8 * 256) / 1016), 2 * Math.floor(Math.sqrt(25 - (x - 50) ** 2)) + 1]);
  await expectPixels(v, "球の行にチェック（半径 5 画素の円）", sum(ball), ball);
  await shot(v, "2d-7-sphere.png");
  await sphereRow.getByTestId("sphere-bake").click();
  await v.waitForTimeout(2500);
  await sphereRow.getByTestId("roi-row-select").uncheck();
  await expectState(v, "球のチェックを外す", "noSelection");
  const painted = rows(v, "painted").first();
  check((await rows(v, "painted").count()) === 1, "「塗りにする」で塗りの行ができる", await rows(v, "painted").count());
  await painted.getByTestId("roi-row-select").check();
  await expectPixels(v, "塗りの行にチェック（球と同じ画素）", sum(ball), ball);
  await setSlice(v, 3);
  // 隣のスライスは z が 3 mm ずれる → 面内の半径は sqrt(7.5² - 3²) = 6.874 mm = 4.58 画素 → 格子点 69 個。
  await expectPixels(v, "塗りは隣のスライスの断面も数える", 69);
  await v.getByTestId("lut-hist-all").click();
  check((await status(v)) === null, "「すべての画素」へ戻すと状態の行が消える");
  await setSlice(v, 2);
  check((await editorPoints(v)) === 3, "ここまでの切り替えでもカーブが残る", await editorPoints(v));
  await closeAdv(v);

  console.log("\n[2D] タイルの詳細設定から");
  const tileButton = v.getByTestId("viewer-lut-button");
  if (await tileButton.count()) {
    await painted.getByTestId("roi-row-select").check();
    await openAdv(v, "viewer-lut-button");
    await v.getByTestId("lut-hist-selected").click();
    await expectPixels(v, "タイルから開いても同じ", sum(ball), ball);
    await shot(v, "2d-8-tile.png");
    await closeAdv(v);
  } else {
    notReached("2D ビューアのタイルの LUT ボタン", "このウィンドウのタイルにボタンが無い（本体の画面で確かめる）");
  }
  await v.close().catch(() => undefined);
}

/** 本体の画面のシリーズ表示（タイルの入口）。 */
async function checkTile(main: Page): Promise<void> {
  console.log("\n[2D] 本体の画面のタイルの詳細設定");
  await openAdv(main, "viewer-lut-button");
  if (!(await main.getByTestId("lut-hist-selected").count())) {
    notReached("本体の画面のタイルの「選択中の ROI」", "欄が無い");
  } else {
    await main.getByTestId("lut-hist-selected").click();
    const s = await waitStatus(main, (x) => x.state !== "loading");
    check(s?.state === "noSelection" || s?.state === "ok", "欄が出て、対象を切り替えられる", s);
  }
  await closeAdv(main);
}

async function check3d(driver: DesktopDriver, main: Page): Promise<void> {
  console.log("\n[3D]");
  const v = await driver.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
  await v.getByTestId("viewer3d-opacity-curve-button").waitFor({ state: "visible", timeout: 90_000 });
  await v.waitForTimeout(5000);
  const geom = { dims: [128, 128, 16], spacing: [1.5, 1.5, 3], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const box = [20, 29, 20, 29, 2, 3];
  const id = (await v.evaluate(`window.__graphyDebug.addRoiBoxForTest3d(${JSON.stringify(geom)}, ${JSON.stringify(box)}, "box")`)) as string | null;
  check(!!id, "3D に直方体の ROI を足せた", id);
  await openAdv(v, "viewer3d-opacity-curve-button");
  check((await v.getByTestId("lut-hist-group").count()) === 0, "3D にはグループの選択肢が無い");
  await v.getByTestId("lut-hist-selected").click();
  await expectState(v, "一覧で選んでいない", "noSelection");
  await v.getByTestId("lut-hist-roi-select").selectOption(id!);
  const byBin = new Map<number, number>();
  for (let k = 2; k <= 3; k++) for (let i = 20; i <= 29; i++) {
    const bin = Math.floor((i * 8 + k * 40) * (256 / 1616));
    byBin.set(bin, (byBin.get(bin) ?? 0) + 10);
  }
  const counts = [...byBin].sort((a, b) => a[0] - b[0]) as [number, number][];
  await expectPixels(v, "ダイアログの欄で ROI を選ぶ（10×10×2）", 200, counts);
  await moveDialogLeft(v);
  await shot(v, "3d-1-selected.png");
  // 一覧の選択と双方向
  await v.getByTestId(`scene3d-row-${id}`).click();
  await expectState(v, "一覧で選択を外すと欄と結果も追従", "noSelection");
  check((await v.getByTestId("lut-hist-roi-select").inputValue()) === "", "欄も未選択になる");
  await v.getByTestId(`scene3d-row-${id}`).click();
  await expectPixels(v, "一覧で選び直す", 200, counts);
  await closeAdv(v);
  await v.close().catch(() => undefined);
}

/** SUV 校正した PET。値は SUV（画面の単位）で数える。 */
async function checkSuv(driver: DesktopDriver): Promise<void> {
  console.log("\n[SUV 校正した PET]");
  const src = path.join(SAMPLES, "PSMA_0198cdca94fbb95f");
  const dir = path.join(OUT_DIR, "pet");
  fs.rmSync(dir, { recursive: true, force: true });
  const r = fs.existsSync(src)
    ? spawnSync("python3", ["-I", path.join(import.meta.dirname, "lutModalitySamples.py"), src, "PT", "24", dir], { encoding: "utf8", maxBuffer: 1 << 26 })
    : null;
  if (!r || r.status !== 0) {
    notReached("SUV 校正した PET", `データが無い（${src}）`);
    return;
  }
  await resetDb(driver.ports.http);
  const imp = await importPaths(driver.ports.http, [dir]);
  check(imp.imported > 0 && imp.failed === 0, "PET を取り込めた", imp);
  const main = await openStudy(driver);
  const v = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
  await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
  await v.waitForTimeout(4000);
  await v.getByTestId("viewer2d-menu-image").click();
  await v.getByTestId("menu-suv").click();
  await v.getByTestId("suv-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await v.getByTestId("suv-apply").click();
  await v.getByTestId("suv-dialog").waitFor({ state: "hidden", timeout: 10_000 });
  await v.waitForTimeout(2000);
  await openRoiManager(v);
  const geo = (await v.evaluate(`window.__graphyDebug.getViewportGeometry()[0].image.dimensions`)) as number[];
  const [cx, cy] = [Math.floor(geo[0] / 2) - 5, Math.floor(geo[1] / 2) - 5];
  await pickTool(v, /^(矩形 ROI|Rectangle ROI)$/i);
  await drawSquare(v, cx, cy);
  await openAdv(v, "toolbar-lut");
  await moveDialogLeft(v);
  check(/SUV/i.test(await v.getByTestId("lut-editor").innerText()), "横軸の単位は SUV");
  await v.getByTestId("lut-hist-selected").click();
  await expectPixels(v, "PET の 10×10", 100);
  const s = await status(v);
  check(!/範囲外|Outside/.test(s?.text ?? ""), "SUV の値は横軸（SUV）の範囲に入る", s?.text);
  await shot(v, "suv-1-selected.png");
  await closeAdv(v);
  await v.close().catch(() => undefined);
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const synth = path.join(OUT_DIR, "synth");
  fs.rmSync(synth, { recursive: true, force: true });
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "tileSoloSynth.py"), synth], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  const files = fs.readdirSync(synth).filter((f) => f.startsWith("s1_")).map((f) => path.join(synth, f));

  const driver = new DesktopDriver();
  await driver.start();
  const errors = collectPageErrors(driver.app);
  collected = errors;
  try {
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, files);
    check(imp.imported === 16 && imp.failed === 0, "合成 CT の 1 シリーズを取り込めた", imp);
    const main = await openStudy(driver);
    await check2d(driver, main);
    await checkTile(main);
    await check3d(driver, main);
    await checkSuv(driver);
    console.log(`  （読み直しで打ち切った通信のエラー ${reloadAborts} 件は除いた）`);
    check(errors.length === 0, `pageerror・console.error が出ない（${errors.length} 件）`, errors.slice(0, 5));
  } finally {
    await driver.stop().catch(() => undefined);
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  for (const f of failures) console.log(`  失敗: ${f}`);
  for (const u of unreached) console.log(`  未達: ${u}`);
  process.exitCode = failures.length ? 1 : 0;
}

void main();
