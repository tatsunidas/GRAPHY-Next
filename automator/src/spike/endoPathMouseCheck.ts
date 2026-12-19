/*
 * 3D ビューア: 手動内視鏡経路の編集中のマウス操作の実アプリ検査（Electron・実 3D ビューア・実マウス）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 1500 npx tsx src/spike/endoPathMouseCheck.ts
 *
 * 経路の編集中も、通常の表示と同じに動くこと（左ドラッグ＝回転・ホイール＝ズーム・中ドラッグ＝パン・右ドラッグ＝W/L）と、
 * 経路の操作（左ダブルクリックで追加・点の左ドラッグで移動・点の右ダブルクリックで削除）を確かめる。
 * 期待値はアプリの計算を使わずに決める:
 *   パン   … 焦点面の上の点は、マウスの移動量そのままに画面で動く（vtk のパンの定義）。
 *   ズーム … 透視投影では、点の間隔は 距離の逆数 に比例する（距離はカメラの状態から）。
 *   回転   … 動いた後に、debug の applyCamera で元のカメラへ戻すと、点は元の画面位置へ戻る（世界に固定されている）。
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

const OUT = path.join(AUTOMATOR_ROOT, ".results", "endo-path-mouse-check");
const PID = `PH-EPM-${Date.now() % 100000}`;

interface Res { id: string; status: "合格" | "失敗" | "未達"; label: string; measured?: unknown }
const items: Res[] = [];
function ok(cond: boolean, id: string, label: string, measured?: unknown): void {
  items.push({ id, status: cond ? "合格" : "失敗", label, measured });
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond ? "" : ` — 実測 ${JSON.stringify(measured)}`}`);
}
function notReached(id: string, label: string, why: string): void {
  items.push({ id, status: "未達", label, measured: why });
  console.log(`  [未達] ${label} — ${why}`);
}

function makePhantom(): string {
  const dir = path.join(OUT, "phantom");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const spheres = [
    { c: [0, 0, 0], r: 22, v: 1200 }, { c: [-26, 10, 8], r: 10, v: 600 }, { c: [24, -14, -10], r: 12, v: 900 },
  ];
  const r = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", "96", "--patient-id", PID], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ファントム生成に失敗: ${r.stderr}`);
  return dir;
}

let drv: DesktopDriver;
async function open3d(main: Page): Promise<Page> {
  const v3d = await drv.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
  v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${String(e).slice(0, 200)}`));
  await v3d.locator('[data-testid="viewer3d-mode-slab"]').waitFor({ timeout: 180_000 });
  await v3d.waitForTimeout(5000);
  return v3d;
}
async function openDialog(v3d: Page): Promise<void> {
  await v3d.getByRole("button", { name: "設定", exact: true }).click();
  await v3d.getByText("Cinematic レンダリング設定…").click();
  await v3d.getByTestId("cine-preset-select").waitFor({ state: "visible", timeout: 20_000 });
}
async function closeDialog(v3d: Page): Promise<void> {
  await v3d.getByRole("button", { name: "閉じる", exact: true }).click();
  await v3d.getByTestId("cine-preset-select").waitFor({ state: "detached", timeout: 10_000 });
}
type V3 = [number, number, number];
interface Cam { position: V3; focalPoint: V3; viewUp: V3; parallelScale: number; direction: V3 }
const cam = async (p: Page) => (await p.evaluate("window.__graphyDebug.getViewer3dState()")) as Cam;
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const angleDeg = (a: V3, b: V3) => (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI;
const camDist = (c: Cam) => dist(c.position, c.focalPoint);

/** 3D の描画先（一番大きい canvas）の位置と大きさ。 */
const box = (p: Page) =>
  p.evaluate(() => {
    const r = Array.from(document.querySelectorAll("canvas")).map((c) => c.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height)[0];
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
/** 経路の点（マーカー）の、画面（client）の位置。 */
const markers = (p: Page) =>
  p.evaluate(() => {
    const svg = document.querySelector('[data-testid="endopath-marker"]')?.closest("svg");
    const r = svg?.getBoundingClientRect();
    return Array.from(document.querySelectorAll('[data-testid="endopath-marker"]')).map((c) => ({ i: Number(c.getAttribute("data-index")), x: (r?.left ?? 0) + Number(c.getAttribute("cx")), y: (r?.top ?? 0) + Number(c.getAttribute("cy")) }));
  });
const count = async (p: Page) => Number((await p.getByTestId("endopath-count").getAttribute("data-n")) ?? "-1");
const near = (a: { x: number; y: number }, x: number, y: number, tol: number) => Math.hypot(a.x - x, a.y - y) <= tol;

async function leftDrag(p: Page, x: number, y: number, dx: number, dy: number, button: "left" | "middle" | "right" = "left", steps = 12) {
  await p.mouse.move(x, y);
  await p.mouse.down({ button });
  await p.mouse.move(x + dx, y + dy, { steps });
  await p.mouse.up({ button });
  await p.waitForTimeout(500);
}
async function rightDouble(p: Page, x: number, y: number) {
  await p.mouse.move(x, y);
  await p.mouse.down({ button: "right", clickCount: 1 });
  await p.mouse.up({ button: "right", clickCount: 1 });
  await p.mouse.down({ button: "right", clickCount: 2 });
  await p.mouse.up({ button: "right", clickCount: 2 });
  await p.waitForTimeout(500);
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const dir = makePhantom();
  drv = new DesktopDriver();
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
    const v = await open3d(main);
    await v.evaluate("globalThis.__name = (f) => f");
    await v.getByTestId("viewer3d-mode-vr").click();
    await v.waitForTimeout(1500);

    console.log("\n[1] 経路に入って、点を置く");
    await v.getByTestId("scene3d-endopath-toggle").click();
    await v.getByTestId("endopath-bar").waitFor({ state: "visible", timeout: 10_000 });
    ok((await count(v)) === 0, "enter", "手動経路に入った（点は 0）");
    const b = await box(v);
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    const A = { x: cx - 120, y: cy - 60 }, B = { x: cx + 90, y: cy - 30 }, C = { x: cx - 20, y: cy + 100 };
    await v.mouse.click(A.x, A.y);
    await v.waitForTimeout(400);
    ok((await count(v)) === 0, "single-click-no-add", "単発の左クリックでは点を足さない（負例）", await count(v));
    for (const q of [A, B, C]) { await v.mouse.dblclick(q.x, q.y); await v.waitForTimeout(500); }
    ok((await count(v)) === 3, "dblclick-add", "左ダブルクリックで点が 3 つ増えた", await count(v));
    let m0 = await markers(v);
    ok(m0.length === 3 && near(m0[0], A.x, A.y, 2.5) && near(m0[1], B.x, B.y, 2.5) && near(m0[2], C.x, C.y, 2.5), "marker-at-click", "点は、ダブルクリックした画面の位置に出る（±2.5px）", { m0, A, B, C });
    const cam0 = await cam(v);
    await v.screenshot({ path: path.join(OUT, "1-three-points.png") });

    console.log("\n[2] 視点の操作（経路の編集中）");
    // 回転: 空いた所で左ドラッグ
    await leftDrag(v, b.x + b.width * 0.82, b.y + b.height * 0.8, -110, -40);
    const cam1 = await cam(v);
    const rotDeg = angleDeg(cam0.direction, cam1.direction);
    ok(rotDeg > 3, "rotate", "左ドラッグでカメラが回る（編集中でも）", { rotDeg });
    ok((await count(v)) === 3, "rotate-no-add", "回転のドラッグで点は増えない", await count(v));
    const m1 = await markers(v);
    ok(m1.length === 3 && m1.some((p, i) => Math.hypot(p.x - m0[i].x, p.y - m0[i].y) > 5), "markers-follow-rotate", "回転に、点（マーカー）が追従して動く（最大の移動 5px 以上。点は回転中心に近く、小さい回転では動きが小さい）", { m0, m1 });
    await v.screenshot({ path: path.join(OUT, "2-rotated.png") });
    const restore = async (c: Cam) =>
      (await v.evaluate(`window.__graphyDebug.applyViewer3dCamera(${JSON.stringify({ direction: c.direction, up: c.viewUp, focalPoint: c.focalPoint, distanceMm: camDist(c) })})`)) as { ok: boolean } | null;
    const a1 = await restore(cam0);
    await v.waitForTimeout(600);
    const mBack = await markers(v);
    ok(a1?.ok === true && mBack.length === 3 && mBack.every((p, i) => near(p, m0[i].x, m0[i].y, 2.5)), "markers-world-fixed", "元のカメラへ戻すと、点は元の画面位置へ戻る（世界に固定されている）", { mBack, m0 });
    // 既知の角度（視線を上向きの軸のまわりに 60°）: 画面の横方向の位置（中心からの距離）は約 cos60°=0.5 倍になる（透視の影響を含め ±12px）
    const th = Math.PI / 3;
    const rightV: V3 = [cam0.direction[1] * cam0.viewUp[2] - cam0.direction[2] * cam0.viewUp[1], cam0.direction[2] * cam0.viewUp[0] - cam0.direction[0] * cam0.viewUp[2], cam0.direction[0] * cam0.viewUp[1] - cam0.direction[1] * cam0.viewUp[0]];
    const dir60 = cam0.direction.map((d, k) => d * Math.cos(th) + rightV[k] * Math.sin(th)) as V3;
    await v.evaluate(`window.__graphyDebug.applyViewer3dCamera(${JSON.stringify({ direction: dir60, up: cam0.viewUp, focalPoint: cam0.focalPoint, distanceMm: camDist(cam0) })})`);
    await v.waitForTimeout(600);
    const m60 = await markers(v);
    const ccx = b.x + b.width / 2, ccy = b.y + b.height / 2;
    ok(m60.length === 3 && m60.every((p, i) => Math.abs(p.x - (ccx + (m0[i].x - ccx) * Math.cos(th))) <= 12 && Math.abs(p.y - m0[i].y) <= 8), "markers-geometry-60deg", "視線を 60° 回すと、点の横位置は中心からの距離の約 0.5 倍（±12px）、縦はほぼ同じ（±8px）になる", { m0, m60 });
    await v.screenshot({ path: path.join(OUT, "2b-rotated60.png") });
    await restore(cam0);
    await v.waitForTimeout(600);
    // ズーム: ホイール（点の上ではなく空いた所・点の上の両方）
    const spacing = (m: { x: number; y: number }[]) => Math.hypot(m[0].x - m[1].x, m[0].y - m[1].y);
    const c2a = await cam(v), s2a = spacing(await markers(v));
    await v.mouse.move(b.x + b.width * 0.85, b.y + b.height * 0.2);
    await v.mouse.wheel(0, -400);
    await v.waitForTimeout(700);
    const c2b = await cam(v), s2b = spacing(await markers(v));
    const expect2 = Math.abs(c2b.parallelScale - c2a.parallelScale) / c2a.parallelScale > 0.01 ? c2a.parallelScale / c2b.parallelScale : camDist(c2a) / camDist(c2b);
    ok(Math.abs(expect2 - 1) > 0.02, "zoom", "ホイールでズームされる（編集中でも）", { d0: camDist(c2a), d1: camDist(c2b), ps0: c2a.parallelScale, ps1: c2b.parallelScale });
    ok(Math.abs(s2b / s2a - expect2) / expect2 < 0.06, "markers-follow-zoom", "ズームに、点の間隔が追従する（距離の逆数 ±6%）", { ratio: s2b / s2a, expect2 });
    // 点の真上でのホイールも効く
    const mz = await markers(v);
    const c2c = await cam(v);
    await v.mouse.move(mz[0].x, mz[0].y);
    await v.mouse.wheel(0, 300);
    await v.waitForTimeout(600);
    const c2d = await cam(v);
    ok(Math.abs(camDist(c2d) - camDist(c2c)) > 0.5 || Math.abs(c2d.parallelScale - c2c.parallelScale) > 0.01, "wheel-over-marker", "点の真上でもホイールのズームが効く");
    await v.screenshot({ path: path.join(OUT, "3-zoomed.png") });

    // パン: 中ボタンのドラッグ。焦点面の点は、マウスの移動量そのままに動く
    const mp0 = await markers(v);
    await leftDrag(v, b.x + b.width * 0.85, b.y + b.height * 0.25, 60, 35, "middle");
    const mp1 = await markers(v);
    ok(mp1.length === 3 && mp1.every((p, i) => near(p, mp0[i].x + 60, mp0[i].y + 35, 4)), "pan", "中ボタンのドラッグでパンされ、点はマウスの移動量（60, 35）どおりに動く（±4px）", { mp0, mp1 });
    ok((await count(v)) === 3, "pan-no-add", "パンのドラッグで点は増えない", await count(v));
    await v.screenshot({ path: path.join(OUT, "4-panned.png") });

    // 右ドラッグ=W/L（編集中でも）
    const w0 = (await v.evaluate("window.__graphyDebug.getLut3d()")) as { window: { center: number; width: number } };
    await leftDrag(v, b.x + b.width * 0.85, b.y + b.height * 0.6, 50, 0, "right");
    const w1 = (await v.evaluate("window.__graphyDebug.getLut3d()")) as { window: { center: number; width: number } };
    ok(w1.window.center !== w0.window.center, "wl", "右ドラッグで W/L が変わる（編集中でも）", { w0: w0.window, w1: w1.window });
    ok((await count(v)) === 3, "wl-no-delete", "右ドラッグで点は消えない", await count(v));

    console.log("\n[3] 点の移動と削除");
    const mm0 = await markers(v);
    const camBefore = await cam(v);
    await leftDrag(v, mm0[1].x, mm0[1].y, 40, 30);
    const mm1 = await markers(v);
    const camAfter = await cam(v);
    ok(near(mm1[1], mm0[1].x + 40, mm0[1].y + 30, 3), "move-marker", "点の左ドラッグで、点がマウスの動きどおりに移る（±3px）", { from: mm0[1], to: mm1[1] });
    ok(near(mm1[0], mm0[0].x, mm0[0].y, 1) && near(mm1[2], mm0[2].x, mm0[2].y, 1), "move-others-stay", "ほかの点は動かない");
    ok(angleDeg(camBefore.direction, camAfter.direction) < 0.01 && dist(camBefore.position, camAfter.position) < 0.01, "move-no-rotate", "点のドラッグでカメラは動かない（vtk に漏れていない）", { camBefore, camAfter });
    ok((await count(v)) === 3, "move-count", "点の移動で数は変わらない", await count(v));
    await v.screenshot({ path: path.join(OUT, "5-moved.png") });

    await v.mouse.click(mm1[0].x, mm1[0].y, { button: "right" });
    await v.waitForTimeout(500);
    ok((await count(v)) === 3, "right-single-no-delete", "単発の右クリックでは点を消さない（負例）", await count(v));
    await rightDouble(v, mm1[2].x, mm1[2].y);
    ok((await count(v)) === 2, "right-double-delete", "点の右ダブルクリックで、点が 1 つ減った", await count(v));
    const mm2 = await markers(v);
    ok(mm2.length === 2 && near(mm2[0], mm1[0].x, mm1[0].y, 1) && near(mm2[1], mm1[1].x, mm1[1].y, 1), "right-double-right-one", "消えたのは、ダブルクリックした点だけ");

    console.log("\n[4] 回転モード「物体を回す（Actor）」");
    await v.getByRole("button", { name: "表示", exact: true }).click();
    await v.getByText("回転モード").hover();
    await v.getByRole("button", { name: /Trackball Actor/ }).click();
    await v.waitForTimeout(500);
    const ma0 = await markers(v);
    await leftDrag(v, b.x + b.width * 0.82, b.y + b.height * 0.8, 90, -50);
    const ma1 = await markers(v);
    ok(ma1.length === ma0.length && ma1.some((p, i) => Math.hypot(p.x - ma0[i].x, p.y - ma0[i].y) > 5), "actor-markers-follow", "Actor 回転で、点が物体に追従して動く", { ma0, ma1 });
    ok((await count(v)) === 2, "actor-no-add", "Actor 回転のドラッグで点は増えない", await count(v));
    await v.screenshot({ path: path.join(OUT, "6-actor-rotated.png") });
    const cn = await cam(v);
    await v.evaluate(`window.__graphyDebug.applyViewer3dCamera(${JSON.stringify({ direction: cn.direction, up: cn.viewUp, focalPoint: cn.focalPoint, distanceMm: camDist(cn) })})`); // 物体の回転も戻る
    await v.waitForTimeout(600);
    const ma2 = await markers(v);
    ok(ma2.length === ma0.length && ma2.every((p, i) => near(p, ma0[i].x, ma0[i].y, 2.5)), "actor-world-fixed", "物体の回転を戻すと、点も元の画面位置へ戻る", { ma0, ma2 });
    await v.getByRole("button", { name: "表示", exact: true }).click();
    await v.getByText("回転モード").hover();
    await v.getByRole("button", { name: /Trackball Camera/ }).click();

    console.log("\n[5] SLAB での左ダブルクリック");
    await v.getByTestId("viewer3d-mode-slab").click();
    await v.waitForTimeout(1500);
    if ((await v.getByTestId("endopath-bar").count()) === 0) await v.getByTestId("scene3d-endopath-toggle").click();
    const nBefore = await count(v);
    const camS0 = await cam(v);
    await v.mouse.dblclick(b.x + b.width * 0.75, b.y + b.height * 0.75);
    await v.waitForTimeout(700);
    const camS1 = await cam(v);
    ok(dist(camS0.focalPoint, camS1.focalPoint) < 0.01, "slab-center-stays", "SLAB でも、左ダブルクリックで回転中心（スラブ中心）は動かない", { f0: camS0.focalPoint, f1: camS1.focalPoint });
    ok((await count(v)) === nBefore + 1, "slab-adds", "SLAB でも、左ダブルクリックで点が足される", { nBefore, now: await count(v) });
    await v.getByTestId("viewer3d-mode-vr").click();
    await v.waitForTimeout(1200);

    console.log("\n[6] 中心線化 → 内視鏡");
    if ((await v.getByTestId("endopath-bar").count()) === 0) await v.getByTestId("scene3d-endopath-toggle").click();
    const nFinal = await count(v);
    await v.getByRole("button", { name: "中心線化", exact: true }).click();
    await v.waitForTimeout(800);
    const rows = v.locator('[data-testid^="scene3d-row-"]');
    ok((await rows.count()) >= 1, "centerline-made", `中心線ができた（点 ${nFinal} 個から）`);
    await rows.first().click();
    const fly = v.getByRole("button", { name: /内視鏡（fly-through）/ }).first();
    if ((await fly.count()) === 0) await rows.first().click();
    await fly.click();
    try {
      await v.getByTestId("endo-mpr-panel").waitFor({ state: "visible", timeout: 20_000 });
      ok(true, "fly", "▶ 内視鏡 が始まり、断面の欄が出た");
    } catch {
      ok(false, "fly", "▶ 内視鏡 が始まり、断面の欄が出た", "20 秒待っても出ない");
    }
    await v.screenshot({ path: path.join(OUT, "7-endoscopy.png") });
  } finally {
    await drv.stop().catch(() => undefined);
  }
  const n = (s: Res["status"]) => items.filter((x) => x.status === s).length;
  console.log(`\n${n("合格")} 合格 / ${n("失敗")} 失敗 / ${n("未達")} 未達`);
  exitWithSummary({ name: "EndoPathMouse", passed: n("合格"), failures: items.filter((x) => x.status === "失敗").map((x) => x.id), unreached: items.filter((x) => x.status === "未達").map((x) => x.id) });
}

main().catch((e) => exitWithGeomError("EndoPathMouse", e));
