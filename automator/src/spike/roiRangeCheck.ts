/*
 * ROI の範囲選択（キー S・矩形ドラッグ）の実機検証スパイク。
 *
 * 実行:  cd automator && npx tsx src/spike/roiRangeCheck.ts
 *
 * 道具（描画・ドラッグ・選択の読み取り）は roiMoveCheck.ts と同じもの。
 * 前提: backend jar と fixture ct-basic。
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "roi-range-check");
const HOST = "viewer2d-canvas-host";
const TOL = 1.0;

const failures: string[] = [];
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

type Ann = { uid: string; tool: string; points: number[][]; polyline: number[][]; textBox: number[][] | null };

async function anns(page: Page): Promise<Ann[]> {
  return page.evaluate(`window.__graphyDebug.getAnnotationCanvasPoints()`) as Promise<Ann[]>;
}
async function selected(page: Page): Promise<string[]> {
  return page.evaluate(`window.__graphyDebug.getSelectedAnnotations()`) as Promise<string[]>;
}
async function windowLevel(page: Page): Promise<{ center: number; width: number } | null> {
  const props = (await page.evaluate(`window.__graphyDebug.getViewportProperties()`)) as Array<{ windowLevel: { center: number; width: number } | null }>;
  return props[0]?.windowLevel ?? null;
}

/**
 * canvas 座標（CSS px）の折れ線に沿って、生の Pointer/Mouse イベントでドラッグする
 * （Playwright の page.mouse は Cornerstone に届かない。`common/pointerDrag.ts` の罠その1）。
 */
type Mods = { ctrl?: boolean; shift?: boolean; click?: boolean };

async function dragPath(page: Page, pts: number[][], steps = 8, mods: Mods = {}): Promise<void> {
  const args = JSON.stringify({ host: HOST, pts, steps, mods });
  await page.evaluate(`
    (function (a) {
      var canvas = document.querySelector('[data-testid="' + a.host + '"] canvas');
      if (!canvas) throw new Error("canvas not found");
      var r = canvas.getBoundingClientRect();
      function fire(type, x, y, btns) {
        var c = { bubbles: true, cancelable: true, composed: true, clientX: r.left + x, clientY: r.top + y, button: 0, buttons: btns,
          ctrlKey: !!a.mods.ctrl, shiftKey: !!a.mods.shift };
        canvas.dispatchEvent(new PointerEvent(type, Object.assign({}, c, { pointerId: 1, pointerType: "mouse", isPrimary: true })));
        canvas.dispatchEvent(new MouseEvent(type.replace("pointer", "mouse"), c));
      }
      fire("pointermove", a.pts[0][0], a.pts[0][1], 0);
      fire("pointerdown", a.pts[0][0], a.pts[0][1], 1);
      for (var k = 1; k < a.pts.length; k++) {
        var p = a.pts[k - 1], q = a.pts[k];
        for (var i = 1; i <= a.steps; i++) {
          fire("pointermove", p[0] + (q[0] - p[0]) * i / a.steps, p[1] + (q[1] - p[1]) * i / a.steps, 1);
        }
      }
      var e = a.pts[a.pts.length - 1];
      fire("pointerup", e[0], e[1], 0);
      if (a.mods.click) canvas.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true,
        clientX: r.left + e[0], clientY: r.top + e[1], button: 0, ctrlKey: !!a.mods.ctrl, shiftKey: !!a.mods.shift }));
    })(${args})
  `);
  await page.waitForTimeout(700);
}

async function drag(page: Page, from: number[], d: number[]): Promise<void> {
  await dragPath(page, [from, [from[0] + d[0], from[1] + d[1]]]);
}


async function setSlice(page: Page, z: number): Promise<void> {
  await page.getByTestId("dim-slider-z").fill(String(z));
  await page.waitForTimeout(900);
}

/** 新しく 1 つ増えた注釈（描く前後の差）。 */
async function drawRoi(page: Page, toolRe: RegExp, from: number[], d: number[]): Promise<Ann> {
  const before = new Set((await anns(page)).map((a) => a.uid));
  await pickTool(page, toolRe);
  await drag(page, from, d);
  const added = (await anns(page)).filter((a) => !before.has(a.uid));
  if (added.length !== 1) throw new Error(`ROI を 1 つ描けなかった: ${added.length}`);
  return added[0];
}

async function click(page: Page, p: number[], mods: Mods = {}): Promise<void> {
  await dragPath(page, [p], 0, mods);
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

async function pickTool(page: Page, labelRe: RegExp): Promise<void> {
  await page.getByTestId("viewer2d-menu-roi").click();
  await page.getByRole("button", { name: labelRe }).first().click();
  await page.waitForTimeout(250);
}


const centroid = (pts: number[][]) => [
  pts.reduce((s, p) => s + p[0], 0) / pts.length,
  pts.reduce((s, p) => s + p[1], 0) / pts.length,
];
const shapeOf = (a: Ann) => (a.polyline.length >= 3 ? a.polyline : a.points);

function inPoly(poly: number[][], p: number[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * 内側を掴む点。統計の文字ボックスは ROI の内側に重なることがあり、上流は文字ボックスを先に掴む
 * （ハンドル扱い）ので、**内側かつ文字ボックスの外**で、輪郭から 10px 以上離れた点を外接矩形の格子から選ぶ。
 */
function grabPoint(a: Ann): number[] | null {
  const shape = a.tool === "RectangleROI" ? [0, 1, 3, 2].map((i) => a.points[i]) : shapeOf(a);
  const xs = shape.map((p) => p[0]), ys = shape.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const tb = a.textBox;
  for (let fy = 0.5; fy < 0.95; fy += 0.1) {
    for (let fx = 0.5; fx > 0.05; fx -= 0.1) {
      // 整数に丸める: マウスイベントの座標は整数で届くので、小数の始点だとドラッグ量が 1px ずれて届く
      // （楕円で「41px 動いた」を踏んだ。ROI はマウスに正しく追従していた）。
      const p = [Math.round(x0 + fx * (x1 - x0)), Math.round(y0 + fy * (y1 - y0))];
      const inTb = tb && p[0] >= tb[0][0] - 4 && p[0] <= tb[1][0] + 4 && p[1] >= tb[0][1] - 4 && p[1] <= tb[1][1] + 4;
      const margin = [[10, 0], [-10, 0], [0, 10], [0, -10]].every(([dx, dy]) => inPoly(shape, [p[0] + dx, p[1] + dy]));
      if (!inTb && margin) return p;
    }
  }
  return null;
}

/** 全点が d だけ動いたか（最大の食い違い px を返す）。 */
function maxShiftError(before: number[][], after: number[][], d: number[]): number {
  if (before.length !== after.length || before.length === 0) return Infinity;
  let m = 0;
  for (let i = 0; i < before.length; i++) {
    m = Math.max(m, Math.hypot(after[i][0] - before[i][0] - d[0], after[i][1] - before[i][1] - d[1]));
  }
  return m;
}

async function openViewer(driver: DesktopDriver): Promise<Page> {
  const mainPage = driver.page;
  await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
  await openFirstSeriesInViewer(mainPage, createStepRecorder());
  const viewerPage = await driver.waitForNewPage(
    () => mainPage.getByTestId("viewer2d-toolbar-button").click(),
    (url) => url.includes("2dviewer"),
  );
  viewerPage.on("console", (m) => {
    if (m.type() === "error") console.log(`  [renderer error] ${m.text()}`);
  });
  await viewerPage.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
  await viewerPage.waitForTimeout(3000);
  return viewerPage;
}

async function canvasSize(page: Page): Promise<{ w: number; h: number }> {
  return page.evaluate(`
    (function () {
      var c = document.querySelector('[data-testid="${HOST}"] canvas');
      var r = c.getBoundingClientRect();
      return { w: r.width, h: r.height };
    })()
  `) as Promise<{ w: number; h: number }>;
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const d = new DesktopDriver({ http: 18980, scp: 18981, vite: 18983 });
  await d.start();
  try {
    await resetDb(d.ports.http);
    await importFixtureCategory(d.ports.http, "ct-basic");
    await d.page.reload({ waitUntil: "domcontentloaded" });
    const v = await openViewer(d);
    const agree = v.getByRole("button", { name: "同意して使う" });
    if (await agree.isVisible({ timeout: 1000 }).catch(() => false)) await agree.click();
    const { w, h } = await canvasSize(v);
    const at = (fx: number, fy: number) => [Math.round(w * fx), Math.round(h * fy)];
    const delta = (a: number[], b: number[]) => [b[0] - a[0], b[1] - a[1]];
    const area = (a: number[], b: number[], mods: Mods = {}) => dragPath(v, [a, b], 8, mods);
    const uids = async () => (await anns(v)).map((a) => a.uid);

    await setSlice(v, 12);
    const D = await drawRoi(v, /矩形 ROI|Rectangle ROI/, at(0.30, 0.30), [40, 30]); // 別スライス（同じ画面位置）
    await setSlice(v, 10);
    const A = await drawRoi(v, /矩形 ROI|Rectangle ROI/, at(0.30, 0.30), [60, 45]);
    await v.keyboard.press("Escape");
    const B = await drawRoi(v, /楕円 ROI|Ellipse ROI/, at(0.48, 0.42), [45, 30]);
    await v.keyboard.press("Escape");
    const C = await drawRoi(v, /矩形 ROI|Rectangle ROI/, at(0.58, 0.55), delta(at(0.58, 0.55), at(0.80, 0.70))); // はみ出す
    await v.keyboard.press("Escape");
    await v.waitForTimeout(500);
    const total = (await uids()).length;
    check(total === 4, "前提: ROI が 4 つ（A・B・C と別スライスの D）", total);

    // 1. キー S → 矩形ドラッグ
    await v.keyboard.press("s");
    await v.waitForTimeout(400);
    const btnOn = await v.getByTestId("tool-roi-range").evaluate((e) => getComputedStyle(e as Element).backgroundColor);
    const btnOff = await v.getByTestId("tool-cross-point").evaluate((e) => getComputedStyle(e as Element).backgroundColor);
    check(btnOn !== btnOff, "キー S で範囲選択ツールになる（ボタンが点灯）", { btnOn, btnOff });
    const wl0 = await windowLevel(v);
    await area(at(0.18, 0.18), at(0.68, 0.64));
    const s1 = await selected(v);
    check(sameSet(s1, [A.uid, B.uid]), "全体が入る A・B だけを選ぶ（はみ出す C・別スライスの D は選ばない）", { s1, A: A.uid, B: B.uid, C: C.uid, D: D.uid });
    check((await uids()).length === total, "ドラッグで ROI は増えない", (await uids()).length);
    check(JSON.stringify(await windowLevel(v)) === JSON.stringify(wl0), "W/L は変わらない");
    const toast = (await v.getByTestId("viewer2d-toast").textContent({ timeout: 2000 }).catch(() => "")) ?? "";
    check(/Selected 2\b|2 件を選択/.test(toast), "「2 件を選択」の通知が出る", toast);

    // ドラッグ中の矩形の表示（離す前に撮る）
    await v.evaluate(`(function(){var c=document.querySelector('[data-testid="${HOST}"] canvas');var r=c.getBoundingClientRect();
      function f(t,x,y,b){c.dispatchEvent(new MouseEvent(t,{bubbles:true,cancelable:true,clientX:r.left+x,clientY:r.top+y,button:0,buttons:b}));}
      window.__rr=f; f("mousedown",${at(0.18, 0.18)[0]},${at(0.18, 0.18)[1]},1); f("mousemove",${at(0.68, 0.64)[0]},${at(0.68, 0.64)[1]},1);})()`);
    check((await v.getByTestId("roi-range-frame").count()) === 1, "ドラッグ中は点線の矩形が出る");
    await v.screenshot({ path: path.join(OUT_DIR, "dragging.png") });
    await v.evaluate(`window.__rr("mouseup",${at(0.68, 0.64)[0]},${at(0.68, 0.64)[1]},0)`);
    check((await v.getByTestId("roi-range-frame").count()) === 0, "離すと矩形は消える");

    // 2. ROI マネージャの行も追従
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.getByTestId("roi-mgr-save").waitFor({ state: "visible", timeout: 10_000 });
    await v.waitForTimeout(500);
    const boxes = await v.getByTestId("roi-row-select").evaluateAll((els) => els.filter((e) => (e as HTMLInputElement).checked).length);
    check(boxes === 2, "ROI マネージャのチェックが 2 件", boxes);
    await v.screenshot({ path: path.join(OUT_DIR, "manager.png") });
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.waitForTimeout(500);
    const size2 = await canvasSize(v);
    check(size2.w === w && size2.h === h, "ROI マネージャを閉じて画像の大きさが戻る", size2);

    // 3. 空白のドラッグで解除 / Ctrl＋ドラッグで追加
    await area(at(0.10, 0.80), at(0.20, 0.90));
    check((await selected(v)).length === 0, "何も入らないドラッグで解除", await selected(v));
    await area(at(0.26, 0.26), delta([0, 0], [at(0.30, 0.30)[0] + 70, at(0.30, 0.30)[1] + 55]));
    check(sameSet(await selected(v), [A.uid]), "A だけを囲むと A だけ", await selected(v));
    // 楕円は中心から描くので、中心の前後 ±(60, 45) を囲む。
    await area([at(0.48, 0.42)[0] - 60, at(0.48, 0.42)[1] - 45], [at(0.48, 0.42)[0] + 60, at(0.48, 0.42)[1] + 45], { ctrl: true });
    check(sameSet(await selected(v), [A.uid, B.uid]), "Ctrl＋ドラッグで B が追加される（A は残る）", await selected(v));
    await area(at(0.10, 0.80), at(0.20, 0.90), { ctrl: true });
    check(sameSet(await selected(v), [A.uid, B.uid]), "Ctrl＋空白のドラッグは選択を保つ", await selected(v));

    // 4. 選択中を掴むとまとめて移動
    const before = await anns(v);
    const a0 = before.find((x) => x.uid === A.uid)!;
    const grab = grabPoint(a0) ?? centroid(a0.points).map(Math.round);
    await drag(v, grab, [30, 20]);
    await v.waitForTimeout(600);
    const after = await anns(v);
    const err = (u: string, dd: number[]) => maxShiftError(shapeOf(before.find((x) => x.uid === u)!), shapeOf(after.find((x) => x.uid === u)!), dd);
    check(after.length === total && err(A.uid, [30, 20]) <= TOL && err(B.uid, [30, 20]) <= TOL, "選択中の A の内側をドラッグ → A・B が同じ量動く", { A: err(A.uid, [30, 20]), B: err(B.uid, [30, 20]) });
    check(sameSet(await selected(v), [A.uid, B.uid]), "移動後も選択は保たれる", await selected(v));
    await v.screenshot({ path: path.join(OUT_DIR, "moved.png") });

    // 5. Delete で選んだものだけ消える（C はこの画像の選択外、D は別スライス）
    await v.keyboard.press("Delete");
    await v.waitForTimeout(800);
    const left = await uids();
    check(left.length === 2 && left.includes(C.uid) && left.includes(D.uid), "Delete で A・B だけが消える（C・D は残る）", left);

    // 6. 他のツールに戻すとドラッグは従来どおり
    await v.keyboard.press("w");
    await v.waitForTimeout(300);
    const wl1 = await windowLevel(v);
    await area(at(0.15, 0.80), at(0.35, 0.90));
    const wl2 = await windowLevel(v);
    check(JSON.stringify(wl1) !== JSON.stringify(wl2) && (await v.getByTestId("roi-range-frame").count()) === 0, "W に戻すと同じドラッグで W/L が変わる", { wl1, wl2 });

    // 7. 線・矢印・文字を含めてまとめて動かす（どれを掴んでも全部が同じ量動き、変形しない）
    await setSlice(v, 20); // 前の節の ROI が重ならない、別のスライスで
    const base = new Set((await anns(v)).map((a) => a.uid));
    const added = async (): Promise<Ann> => {
      const now = (await anns(v)).filter((a) => !base.has(a.uid));
      if (now.length !== 1) throw new Error(`1 つ描けなかった: ${now.map((a) => a.tool).join(",")}`);
      base.add(now[0].uid);
      await v.keyboard.press("Escape");
      return now[0];
    };
    const typeText = async (text: string) => {
      await v.getByTestId("text-annotation-dialog").waitFor({ state: "visible", timeout: 5000 });
      await v.getByTestId("text-annotation-input").fill(text);
      await v.getByTestId("text-annotation-ok").click();
      await v.waitForTimeout(700);
    };
    const made: Record<string, Ann> = {};
    await pickTool(v, /矩形 ROI|Rectangle ROI/);
    await drag(v, at(0.14, 0.22), [60, 45]);
    made.rect = await added();
    await v.keyboard.press("l");
    await drag(v, at(0.34, 0.22), [90, 50]);
    made.length = await added();
    await pickTool(v, /(テキスト（矢印付き）|Text \(with arrow\))$/);
    await drag(v, at(0.54, 0.22), [90, 50]);
    await typeText("a1");
    made.arrow = await added();
    await pickTool(v, /(テキスト|Text)$/);
    await click(v, at(0.18, 0.55));
    await typeText("t1");
    made.label = await added();
    await pickTool(v, /ポリゴンライン（開）|Polyline \(open\)|Polygon line \(open\)/);
    {
      const pts = [at(0.32, 0.55), at(0.38, 0.62), at(0.44, 0.55)];
      for (const q of pts) await click(v, q);
      await v.evaluate(`(function(){var c=document.querySelector('[data-testid="${HOST}"] canvas');var r=c.getBoundingClientRect();
        var o={bubbles:true,cancelable:true,composed:true,clientX:r.left+${pts[2][0]},clientY:r.top+${pts[2][1]},button:0,detail:2};
        c.dispatchEvent(new MouseEvent("mousedown",Object.assign({buttons:1},o)));c.dispatchEvent(new MouseEvent("mouseup",o));c.dispatchEvent(new MouseEvent("dblclick",o));})()`);
      await v.waitForTimeout(800);
    }
    made.polyline = await added();
    await pickTool(v, /フリーライン|Free line \(open\)/);
    await dragPath(v, [at(0.54, 0.55), at(0.58, 0.63), at(0.63, 0.56), at(0.67, 0.62)], 10);
    made.freeline = await added();
    await pickTool(v, /(テキスト（矢印付き）|Text \(with arrow\))$/);
    await drag(v, at(0.84, 0.84), [70, 30]);
    await typeText("far");
    made.far = await added();
    await v.screenshot({ path: path.join(OUT_DIR, "lines-before.png") });

    const targets = ["rect", "length", "arrow", "label", "polyline", "freeline"];
    const ids = targets.map((k) => made[k].uid);
    const selectAll = async () => {
      await v.keyboard.press("Escape");
      await v.keyboard.press("s");
      await v.waitForTimeout(200);
      await area(at(0.07, 0.10), at(0.80, 0.80));
    };
    const mid = (p: number[], q: number[], f = 0.5) => [Math.round(p[0] + (q[0] - p[0]) * f), Math.round(p[1] + (q[1] - p[1]) * f)];
    /** 線の上の点のうち、頂点（ハンドル）からも、どの文字ボックスからも離れたもの。そこを掴めば「線を掴む」になる。 */
    const onLine = (a: Ann, all: Ann[], path: number[][]): number[] => {
      for (let k = 0; k < path.length - 1; k++) {
        for (const f of [0.5, 0.35, 0.65, 0.2, 0.8]) {
          const p = mid(path[k], path[k + 1], f);
          const nearHandle = a.points.some((h) => Math.hypot(h[0] - p[0], h[1] - p[1]) < 14);
          const inText = all.some((x) => x.textBox && p[0] >= x.textBox[0][0] - 8 && p[0] <= x.textBox[1][0] + 8 && p[1] >= x.textBox[0][1] - 8 && p[1] <= x.textBox[1][1] + 8);
          if (!nearHandle && !inText) return p;
        }
      }
      throw new Error(`線の上に掴める点が無い: ${a.tool}`);
    };
    const grabOf: Record<string, (a: Ann, all: Ann[]) => number[]> = {
      rect: (a) => grabPoint(a) ?? centroid(a.points).map(Math.round),
      length: (a, all) => onLine(a, all, a.points),
      arrow: (a, all) => onLine(a, all, a.points),
      label: (a) => a.points[0].map(Math.round),
      polyline: (a, all) => onLine(a, all, a.points),
      freeline: (a, all) => onLine(a, all, a.polyline),
    };
    /** 点（ハンドル）と輪郭の全点が dd だけ動いたかの、最大の食い違い。 */
    const shapeErr = (a: Ann, b: Ann | undefined, dd: number[]) =>
      !b ? Infinity : Math.max(a.points.length ? maxShiftError(a.points, b.points, dd) : 0, a.polyline.length && a.tool !== "GraphyPolylineROI" ? maxShiftError(a.polyline, b.polyline, dd) : 0);
    const round1 = (n: number) => Math.round(n * 10) / 10;

    await selectAll();
    check(sameSet(await selected(v), ids), "前提: 矩形・長さ・矢印・文字・折れ線・フリーラインの 6 つを選べる", (await selected(v)).length);
    for (const key of targets) {
      await selectAll();
      const b = await anns(v);
      const g = grabOf[key](b.find((x) => x.uid === made[key].uid)!, b);
      await drag(v, g, [14, 10]);
      await v.waitForTimeout(500);
      const af = await anns(v);
      const errs = Object.fromEntries(targets.map((k) => [k, round1(shapeErr(b.find((x) => x.uid === made[k].uid)!, af.find((x) => x.uid === made[k].uid), [14, 10]))]));
      check(af.length === b.length && Object.values(errs).every((e) => e <= TOL), `${key} を掴む → 6 つが同じ量動き、変形しない`, errs);
      check(shapeErr(b.find((x) => x.uid === made.far.uid)!, af.find((x) => x.uid === made.far.uid), [0, 0]) <= TOL, `${key} を掴んでも、選んでいない矢印は動かない`);
    }
    await v.screenshot({ path: path.join(OUT_DIR, "lines-moved.png") });

    // 1 つだけ選んだフリーラインの線は移動、矢印の端はその 1 本だけ変わる
    await v.keyboard.press("Escape");
    {
      let b = await anns(v);
      const f = b.find((x) => x.uid === made.freeline.uid)!;
      const gf = grabOf.freeline(f, b);
      await click(v, gf);
      check(sameSet(await selected(v), [f.uid]), "フリーラインの線をクリックして 1 つだけ選ぶ", await selected(v));
      // 線のドラッグの扱い: 既定は描き直し／右クリックで移動へ／範囲選択ツール中は移動
      const line = async () => (await anns(v)).find((x) => x.uid === f.uid)!;
      const reshape = async () => {
        const before = await line();
        const P = before.polyline;
        const at2 = (k: number) => P[Math.round((P.length - 1) * k)].map(Math.round);
        const m = at2(0.5);
        // 統計の文字ボックスの上は文字の移動になるので、避けて掴む
        const boxes = (await anns(v)).flatMap((x) => (x.textBox ? [x.textBox] : []));
        const free = (p: number[]) => !boxes.some((t) => p[0] >= t[0][0] - 3 && p[0] <= t[1][0] + 3 && p[1] >= t[0][1] - 3 && p[1] <= t[1][1] + 3);
        const k0 = [0.15, 0.1, 0.2, 0.06, 0.25, 0.3, 0.35, 0.03].find((k) => free(at2(k)));
        if (k0 === undefined) throw new Error(`文字ボックスを避けて掴める点が無い ${JSON.stringify({ boxes, P: [at2(0.03), at2(0.15), at2(0.35)] })}`);
        await dragPath(v, [at2(k0), [m[0], m[1] - 34], at2(0.85)], 14);
        await v.waitForTimeout(700);
        const after = await line();
        // 形が変わった＝元の中央の点の近くに線が無くなった。両端はそのまま
        const gap = Math.min(...after.polyline.map((q) => Math.hypot(q[0] - m[0], q[1] - m[1])));
        const ends = Math.hypot(after.polyline[0][0] - P[0][0], after.polyline[0][1] - P[0][1]);
        return { gap: round1(gap), ends: round1(ends) };
      };
      const moves = async (dd: number[]) => {
        const before = await line();
        const g = grabOf.freeline(before, await anns(v));
        await drag(v, g, dd);
        await v.waitForTimeout(500);
        return round1(shapeErr(before, await line(), dd));
      };
      const openMenu = async (a: number[]) => {
        const box = (await v.getByTestId(HOST).locator("canvas").first().boundingBox())!;
        await v.mouse.click(box.x + a[0], box.y + a[1], { button: "right" });
        await v.getByTestId("roi-ctx-duplicate").waitFor({ state: "visible", timeout: 5000 });
      };
      const items = () => v.locator('[data-testid^="roi-ctx-freeline-"]');

      await pickTool(v, /フリーライン|Free line \(open\)/);
      const e0 = await moves([18, 10]);
      check(e0 <= TOL, "フリーラインのツール中、既定のまま線をドラッグ → 移動（変形しない）", e0);
      await openMenu(grabOf.freeline(await line(), await anns(v)));
      check((await items().count()) === 2 && (await v.getByTestId("roi-ctx-freeline-move").innerText()).includes("✓"), "右クリックに 2 項目が出て、✓ は移動");
      await v.getByTestId("roi-ctx-freeline-redraw").click();
      const r1 = await reshape();
      check(r1.gap > 10 && r1.ends <= 2, "「描き直し」にすると、線のドラッグで形を直せる", r1);
      await openMenu(grabOf.freeline(await line(), await anns(v)));
      check((await v.getByTestId("roi-ctx-freeline-redraw").innerText()).includes("✓"), "✓ が描き直しに移る");
      await v.getByTestId("roi-ctx-freeline-move").click();
      const e1 = await moves([-12, 8]);
      check(e1 <= TOL, "「移動」に戻すと、また移動", e1);
      // 範囲選択中の確認は「描き直し」にしてから
      await openMenu(grabOf.freeline(await line(), await anns(v)));
      await v.getByTestId("roi-ctx-freeline-redraw").click();
      await v.keyboard.press("Escape");
      await click(v, grabOf.freeline(await line(), await anns(v)));
      await v.keyboard.press("s");
      await v.waitForTimeout(300);
      const e2 = await moves([-16, 10]);
      check(e2 <= TOL, "範囲選択ツール中は、「描き直し」のままでも移動", e2);
      {
        const all = await anns(v);
        const rect = all.find((x) => x.uid === made.rect.uid)!;
        await openMenu(mid(rect.points[0], rect.points[1], 0.5));
        check((await items().count()) === 0, "矩形の右クリックには出ない");
        await v.keyboard.press("Escape");
      }
      let af: Ann[];
      await selectAll();
      b = await anns(v);
      const ar = b.find((x) => x.uid === made.arrow.uid)!;
      await drag(v, ar.points[1].map(Math.round), [18, -14]);
      af = await anns(v);
      const ar2 = af.find((x) => x.uid === ar.uid)!;
      check(Math.hypot(ar2.points[0][0] - ar.points[0][0], ar2.points[0][1] - ar.points[0][1]) <= TOL && Math.hypot(ar2.points[1][0] - ar.points[1][0], ar2.points[1][1] - ar.points[1][1]) > 10, "矢印の端のドラッグは、向き・長さだけが変わる");
      check(targets.filter((k) => k !== "arrow").every((k) => shapeErr(b.find((x) => x.uid === made[k].uid)!, af.find((x) => x.uid === made[k].uid), [0, 0]) <= TOL), "そのとき他の 5 つは動かない");
    }
  } finally {
    await d.stop();
  }

  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  for (const f of failures) console.log(`  - ${f}`);
  console.log(`スクリーンショット: ${OUT_DIR}`);
  process.exit(failures.length ? 1 : 0);
}

void main();
