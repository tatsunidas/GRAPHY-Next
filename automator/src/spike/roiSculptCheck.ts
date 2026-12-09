/*
 * 輪郭の押し整え（上流 SculptorTool）の実機検証スパイク（`fw/roi-manager-design.md`）。
 *
 * 実行（専用ポート・前景）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19690 GRAPHY_AUTOMATOR_SCP_PORT=19691 GRAPHY_AUTOMATOR_VITE_PORT=19693 \
 *     timeout 900 npx tsx src/spike/roiSculptCheck.ts
 *
 * 測る側はアプリの押し出し計算を使わない: 頂点の位置は注釈の患者座標（world）と canvas 座標を読み、
 * 「押した側の頂点が円の外へ動く／反対側は動かない／クリックだけでは動かない」を頂点の対応で数える。
 * 本体 ROI（ct-basic）。正例: フリーハンド（閉）・フリーライン（開）。負例: ツール未選択（W/L）・ロック ROI・
 * ポリゴン（対象外＝動かない）・ThickSlab 中は選べない。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "roi-sculpt-check");
const HOST = "viewer2d-canvas-host";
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

type CAnn = { uid: string; tool: string; points: number[][]; polyline: number[][] };
type WAnn = { uid: string; tool: string; points: number[][]; polyline: number[][] };
const canv = (p: Page) => p.evaluate(`window.__graphyDebug.getAnnotationCanvasPoints()`) as Promise<CAnn[]>;
const world = (p: Page) => p.evaluate(`window.__graphyDebug.getAnnotationWorldPoints()`) as Promise<WAnn[]>;
const stats = (p: Page, uid: string) =>
  p.evaluate(`window.__graphyDebug.getRoiStatsPair()`).then((r) => (r as Array<{ uid: string; byUidMean: number | null; byDataMean: number | null }>).find((x) => x.uid === uid));
const wl = async (p: Page) => {
  const props = (await p.evaluate(`window.__graphyDebug.getViewportProperties()`)) as Array<{ windowLevel: { center: number; width: number } | null }>;
  return props[0]?.windowLevel ?? null;
};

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
/** ドラッグを段階に分けて送る（押す／動かす／離す）。途中で別の操作（スライス送りなど）を挟むため。 */
async function pointer(page: Page, type: "pointerdown" | "pointermove" | "pointerup", x: number, y: number): Promise<void> {
  await page.evaluate(`
    (function () {
      var canvas = document.querySelector('[data-testid="${HOST}"] canvas');
      var r = canvas.getBoundingClientRect();
      var type = "${type}", btns = type === "pointerup" ? 0 : 1;
      var c = { bubbles: true, cancelable: true, composed: true, clientX: r.left + ${x}, clientY: r.top + ${y}, button: 0, buttons: btns };
      canvas.dispatchEvent(new PointerEvent(type, Object.assign({}, c, { pointerId: 1, pointerType: "mouse", isPrimary: true })));
      canvas.dispatchEvent(new MouseEvent(type.replace("pointer", "mouse"), c));
    })()
  `);
  await page.waitForTimeout(60);
}
async function pickTool(page: Page, labelRe: RegExp): Promise<void> {
  await page.getByTestId("viewer2d-menu-roi").click();
  const item = page.getByRole("button", { name: labelRe }).first();
  await item.waitFor({ state: "visible", timeout: 5_000 }).catch(async () => {
    await page.screenshot({ path: path.join(OUT_DIR, "pickTool-fail.png") });
  });
  await item.click({ timeout: 5_000 });
  await page.waitForTimeout(250);
}
const SCULPT = /^(✓\s*)?(輪郭を押し整え|Sculpt contour)$/;
const FREEHAND = /^(✓\s*)?(フリーハンド ROI（閉）|Freehand ROI \(closed\))$/;
const FREELINE = /^(✓\s*)?(フリーライン（開）|Free line \(open\))$/;
const POLYGON = /^(✓\s*)?(ポリゴン ROI（閉）|Polygon ROI \(closed\))$/;

async function clearRois(page: Page): Promise<void> {
  await page.getByTestId("viewer2d-menu-roi").click();
  await page.getByRole("button", { name: /^(ROI を全消去|Clear ROIs)$/ }).first().click();
  await page.waitForTimeout(800);
}
const circlePts = (cx: number, cy: number, r: number, n = 48) =>
  Array.from({ length: n + 1 }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)]);
const near = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** before の頂点のうち、after に 0.5px 以内の同じ頂点が無いもの（＝動いた）の数。 */
const movedCount = (before: number[][], after: number[][]) => before.filter((p) => !after.some((q) => near(p, q) <= 0.5)).length;
const maxR = (pts: number[][], c: number[]) => Math.max(...pts.map((p) => near(p, c)));

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const d = new DesktopDriver();
  await d.start();
  try {
    await resetDb(d.ports.http);
    await importFixtureCategory(d.ports.http, "ct-basic");
    const main = d.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(main, createStepRecorder());
    const v = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    v.on("dialog", (dlg) => void dlg.accept());
    v.on("pageerror", (e) => console.log(`  [page error] ${e.message}`));
    v.on("console", (m) => { if (m.type() === "error") console.log(`  [renderer error] ${m.text()}`); });
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
    await v.waitForTimeout(3000);
    const box = (await v.evaluate(`(function(){var r=document.querySelector('[data-testid="${HOST}"] canvas').getBoundingClientRect();return {w:r.width,h:r.height}})()`)) as { w: number; h: number };
    let cx = box.w * 0.5, cy = box.h * 0.5, R = Math.min(box.w, box.h) * 0.16;
    const C = [cx, cy];
    const regeom = async () => {
      const b = (await v.evaluate(`(function(){var r=document.querySelector('[data-testid="${HOST}"] canvas').getBoundingClientRect();return {w:r.width,h:r.height}})()`)) as { w: number; h: number };
      cx = b.w * 0.5; cy = b.h * 0.5; R = Math.min(b.w, b.h) * 0.16;
    };
    let pageErrors = 0;
    v.on("pageerror", () => { pageErrors++; });

    // ── 1. フリーハンド（閉）: 押した側だけが動く ──
    console.log("\n[1] フリーハンド（閉）の輪郭を内側から外へ押す");
    await clearRois(v);
    await pickTool(v, FREEHAND);
    await dragPath(v, circlePts(cx, cy, R), 1);
    let list = await canv(v);
    check(list.length === 1 && list[0].tool.toLowerCase().includes("freehand"), "フリーハンドの ROI が 1 つ描けた", list.map((a) => a.tool));
    const uid = list[0].uid;
    const poly0 = list[0].polyline;
    const w0 = (await world(v)).find((a) => a.uid === uid)!.polyline;
    check(poly0.length >= 20, `輪郭の頂点が十分ある（${poly0.length}）`);
    const stat0 = await stats(v, uid);
    await v.screenshot({ path: path.join(OUT_DIR, "1-before.png") });

    // 負例（ツール未選択）: 描画直後は編集のために別ツールが有効。まず W/L に替えて同じドラッグ。
    await v.getByTestId("toolbar-tool-wl").click();
    const wl0 = await wl(v);
    await dragPath(v, [[cx + R - 15, cy], [cx + R + 40, cy]]);
    const wlAfter = await wl(v);
    const afterWl = (await canv(v)).find((a) => a.uid === uid)!.polyline;
    check(movedCount(poly0, afterWl) === 0 && afterWl.length === poly0.length, "負例: W/L ツールで同じドラッグをしても輪郭は変わらない");
    check(!!wl0 && !!wlAfter && (wl0.center !== wlAfter.center || wl0.width !== wlAfter.width), "負例の前提: そのドラッグは W/L として効いた（操作が効いている）", { wl0, wlAfter });

    await pickTool(v, SCULPT);
    check((await v.evaluate(`(function(){return document.querySelector('[data-testid="viewer2d-menu-roi"]') ? 1 : 0})()`)) === 1, "ROI メニューに「輪郭を押し整え」がある（選べた）");
    // クリックだけでは変わらない
    await dragPath(v, [[cx + R - 15, cy]], 0);
    const afterClick = (await canv(v)).find((a) => a.uid === uid)!.polyline;
    check(movedCount(poly0, afterClick) === 0, "クリックだけでは輪郭は変わらない");

    await dragPath(v, [[cx + R - 15, cy], [cx + R + 40, cy]]);
    const poly1 = (await canv(v)).find((a) => a.uid === uid)!.polyline;
    const right0 = poly0.filter((p) => p[0] > cx + 0.7 * R && Math.abs(p[1] - cy) < 0.6 * R);
    const left0 = poly0.filter((p) => p[0] < cx);
    check(movedCount(right0, poly1) >= 2, `押した側（右）の頂点が動いた（${movedCount(right0, poly1)} / ${right0.length}）`);
    check(maxR(poly1, C) > maxR(poly0, C) + 5, `輪郭が外へ張り出した（最大半径 ${maxR(poly0, C).toFixed(1)} → ${maxR(poly1, C).toFixed(1)} px）`);
    check(movedCount(left0, poly1) === 0, "反対側（左半分）の頂点は動かない");
    await v.screenshot({ path: path.join(OUT_DIR, "1-after.png") });

    // ── 2. 統計 ──
    console.log("\n[2] 統計が更新される");
    await v.waitForTimeout(500);
    const stat1 = await stats(v, uid);
    check(!!stat0 && !!stat1 && stat0.byUidMean !== stat1.byUidMean, "押し整えの後、平均値が変わった", { stat0, stat1 });
    check(!!stat1 && stat1.byUidMean === stat1.byDataMean, "統計の 2 つの読み口が一致する", stat1);

    // ── 3. 保存 ──
    console.log("\n[3] 保存された輪郭が画面の形と一致する");
    const w1 = (await world(v)).find((a) => a.uid === uid)!.polyline;
    check(w1.length === poly1.length && movedCount(w0, w1) > 0, "患者座標の輪郭も変わった（頂点数は canvas と同じ）", { n: w1.length });
    const studies = (await (await fetch(`http://localhost:${d.ports.http}/api/studies`)).json()) as Array<{ patientId?: string; patientName?: string; studyInstanceUid: string }>;
    const key = studies[0].patientId || studies[0].patientName || studies[0].studyInstanceUid;
    let saved: number[][] | null = null;
    for (let i = 0; i < 20 && !saved; i++) {
      const doc = (await (await fetch(`http://localhost:${d.ports.http}/api/rois/${encodeURIComponent(key)}`)).json()) as { json: string };
      const found: number[][][] = [];
      const walk = (o: unknown): void => {
        if (Array.isArray(o)) { if (o.length > 5 && Array.isArray(o[0]) && (o[0] as unknown[]).length === 3) found.push(o as number[][]); else o.forEach(walk); }
        else if (o && typeof o === "object") Object.values(o).forEach(walk);
      };
      walk(JSON.parse(doc.json));
      saved = found.find((p) => p.length === w1.length && Math.hypot(p[0][0] - w1[0][0], p[0][1] - w1[0][1], p[0][2] - w1[0][2]) < 1e-3) ?? null;
      if (!saved) await v.waitForTimeout(500);
    }
    check(!!saved && saved.every((p, i) => Math.hypot(p[0] - w1[i][0], p[1] - w1[i][1], p[2] - w1[i][2]) < 1e-3), "保存された polyline が押し整えた形と全頂点で一致する");

    // ── 4. ロック ──
    console.log("\n[4] ロックした ROI は動かない");
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.getByTestId("roi-mgr-save").waitFor({ state: "visible", timeout: 10_000 });
    const lock = v.locator(`[data-testid="roi-mgr-row"][data-roi-uid="${uid}"] [data-testid="roi-mgr-lock"]`);
    await lock.click();
    await v.waitForTimeout(400);
    check((await lock.getAttribute("aria-pressed")) === "true", "前提: ロックが掛かった");
    // ROI マネージャを開くと画像の幅が変わる。位置は ROI 自身（最も左の頂点）から取る。
    const pl = (await canv(v)).find((a) => a.uid === uid)!.polyline;
    const lm = pl.reduce((m, p) => (p[0] < m[0] ? p : m), pl[0]);
    const errs0 = pageErrors;
    await dragPath(v, [[lm[0] + 15, lm[1]], [lm[0] - 40, lm[1]]]);
    check(pageErrors === errs0, "ロック中のドラッグで例外が出ない", pageErrors - errs0);
    const pl2 = (await canv(v)).find((a) => a.uid === uid)!.polyline;
    check(movedCount(pl, pl2) === 0, "ロック中は、左側を押しても輪郭は動かない");
    await lock.click();
    await v.waitForTimeout(400);
    check((await lock.getAttribute("aria-pressed")) !== "true", "前提: ロックが外れた", await lock.getAttribute("aria-pressed"));
    await dragPath(v, [[lm[0] + 15, lm[1]], [lm[0] - 40, lm[1]]]);
    const pl3 = (await canv(v)).find((a) => a.uid === uid)!.polyline;
    check(movedCount(pl, pl3) >= 2, "ロックを外すと同じドラッグで動く（操作が効いている）", movedCount(pl, pl3));

    // ROI マネージャを閉じて、画像の幅を戻す。
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.waitForTimeout(800);
    await regeom();

    // ── 5. フリーライン（開） ──
    console.log("\n[5] フリーライン（開）");
    await clearRois(v);
    await pickTool(v, FREELINE);
    const arc = Array.from({ length: 30 }, (_, i) => [cx - R + (2 * R * i) / 29, cy + 0.4 * R * Math.sin((Math.PI * i) / 29)]);
    await dragPath(v, arc, 1);
    const l0 = (await canv(v))[0];
    check(!!l0 && l0.polyline.length >= 20, "フリーラインが描けた", l0?.polyline.length);
    const lw0 = (await world(v))[0].polyline;
    await pickTool(v, SCULPT);
    const mid = arc[15];
    await dragPath(v, [[mid[0], mid[1] - 8], [mid[0], mid[1] + 40]]);
    const l1 = (await canv(v))[0].polyline;
    const lw1 = (await world(v))[0].polyline;
    check(movedCount(l0.polyline, l1) >= 2, `フリーラインの中ほどの頂点が動いた（${movedCount(l0.polyline, l1)}）`);
    check(near(l0.polyline[0], l1[0]) <= 0.5 && near(l0.polyline[l0.polyline.length - 1], l1[l1.length - 1]) <= 0.5, "両端は動かない");
    check(Math.hypot(lw1[0][0] - lw1[lw1.length - 1][0], lw1[0][1] - lw1[lw1.length - 1][1]) > R * 0.5 && lw0.length > 0, "開いたまま（始点と終点が離れている）");
    await v.screenshot({ path: path.join(OUT_DIR, "5-freeline.png") });

    // ── 6. ポリゴン（対象外）: 実測 ──
    console.log("\n[6] ポリゴンは対象外（押しても動かない）を実測");
    await clearRois(v);
    await pickTool(v, POLYGON);
    const pg = [[cx - R, cy - R], [cx + R, cy - R], [cx + R, cy + R], [cx - R, cy + R]];
    for (const p of pg) { await dragPath(v, [p], 0); await v.waitForTimeout(250); }
    await dragPath(v, [pg[0]], 0);
    await v.waitForTimeout(600);
    const g0 = (await canv(v))[0];
    check(!!g0 && g0.tool.toLowerCase().includes("polygon"), "ポリゴンが描けた", g0?.tool);
    if (g0) {
      await pickTool(v, SCULPT);
      const edge = [cx + R, cy];
      const errs6 = pageErrors;
      await dragPath(v, [[edge[0] - 12, edge[1]], [edge[0] + 40, edge[1]]]);
      check(pageErrors === errs6, "対象外の ROI（ポリゴン）の上でドラッグしても例外が出ない", pageErrors - errs6);
      const g1 = (await canv(v))[0];
      check(movedCount(g0.polyline, g1.polyline) === 0 && movedCount(g0.points, g1.points) === 0, "ポリゴンの輪郭・制御点は押しても変わらない（対象外）");
    }

    // ── 7. ThickSlab 中は選べない ──
    console.log("\n[7] ThickSlab 中は選べない");
    await v.getByTestId("toolbar-tool-wl").click();
    const cb = v.getByRole("checkbox", { name: /ThickSlab/ }).first();
    if (await cb.isEnabled().catch(() => false)) {
      await cb.check();
      await v.waitForTimeout(1500);
      await pickTool(v, SCULPT);
      const toast = ((await v.getByTestId("viewer2d-toast").textContent().catch(() => "")) ?? "").trim();
      check(/ThickSlab/.test(toast), "ThickSlab 中に選ぶと理由が出る", toast);
      await cb.uncheck();
    } else {
      check(false, "ThickSlab を有効にできなかった（未達として扱う）");
    }

    // ── 8. 押している最中にスライスが変わっても、離したときに例外が出ず、そこまでの形が保存される ──
    console.log("\n[8] 押し整えの途中でスライスを送って離す／ぐりぐり");
    await regeom();
    await v.getByTestId("toolbar-tool-wl").click();
    await clearRois(v);
    const slider = v.getByTestId("dim-slider-z");
    if (!(await slider.isVisible().catch(() => false))) await v.getByTestId("series-controls-toggle").click().catch(() => {});
    const z0 = Number(await slider.inputValue());
    await pickTool(v, FREEHAND);
    await dragPath(v, circlePts(cx, cy, R), 1);
    const o = (await canv(v)).at(-1)!;
    const o0 = o.polyline;
    await pickTool(v, SCULPT);
    const e8 = pageErrors;
    await pointer(v, "pointerdown", cx + R - 15, cy);
    for (let i = 1; i <= 6; i++) await pointer(v, "pointermove", cx + R - 15 + i * 6, cy);
    await slider.fill(String(z0 + 1));
    await v.waitForTimeout(500);
    await pointer(v, "pointermove", cx + R + 30, cy + 5);
    await pointer(v, "pointerup", cx + R + 30, cy + 5);
    await v.waitForTimeout(600);
    check(pageErrors === e8, "押している途中でスライスが変わっても、離したとき例外が出ない", pageErrors - e8);
    await slider.fill(String(z0));
    await v.waitForTimeout(700);
    const o1 = (await canv(v)).find((a) => a.uid === o.uid)?.polyline ?? [];
    check(movedCount(o0, o1) >= 1, `スライスを戻すと、途中までの押し整えが残っている（動いた頂点 ${movedCount(o0, o1)}）`);
    const sv = await stats(v, o.uid);
    check(!!sv && sv.byUidMean === sv.byDataMean, "統計の 2 つの読み口が一致する（modified が飛んだ）", sv);

    // ぐりぐり: 短い往復を 30 回連続（ROI のまわりを円状に）
    const e9 = pageErrors;
    for (let k = 0; k < 30; k++) {
      const a = (k / 30) * 2 * Math.PI;
      const sx = cx + (R - 12) * Math.cos(a), sy = cy + (R - 12) * Math.sin(a);
      await dragPath(v, [[sx, sy], [cx + (R + 25) * Math.cos(a), cy + (R + 25) * Math.sin(a)], [sx, sy]], 2);
    }
    check(pageErrors === e9, "ぐりぐり（30 回の往復）で例外が出ない", pageErrors - e9);
    await v.screenshot({ path: path.join(OUT_DIR, "8-scribble.png") });
  } finally {
    await d.stop();
  }
  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(failures.length ? 1 : 0);
}
void main();
