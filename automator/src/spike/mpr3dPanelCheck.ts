/*
 * MPR 画面の 3D MIP パネル（2×2）を、実アプリで操作して画素と座標で測る。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19790 GRAPHY_AUTOMATOR_SCP_PORT=19791 GRAPHY_AUTOMATOR_VITE_PORT=19793 \
 *          timeout 900 npx tsx src/spike/mpr3dPanelCheck.ts
 *   出力  automator/.results/mpr-3d-panel-check/
 *
 * 真値: scripts/make-sphere-ct-phantom.py（背景 -1000 HU・121³・1 mm 等方・中心が LPS 原点）に、0 HU の大きな球と +1000 HU の球（半径 4 mm）を置く。
 * 3 面の十字線を球へ合わせると、3D の目印は球の中心に来て、どの向きでも目印の投影位置と MIP の最も明るい所が一致する。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mpr-3d-panel-check");
const TARGET: [number, number, number] = [-28, -18, 22];
const results: { id: string; pass: boolean }[] = [];
function ok(cond: boolean, id: string, label: string, measured?: unknown): void {
  results.push({ id, pass: cond });
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${measured === undefined ? "" : ` — ${JSON.stringify(measured)}`}`);
}

function makePhantom(): string {
  const dir = path.join(OUT_DIR, "phantom");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  // 体（半径 50 mm の 0 HU）の中に、+1000 HU の球。背景は空気にして、球が MIP で白く出るようにする。
  const spheres = [{ c: [0, 0, 0], r: 50, v: 0 }, { c: TARGET, r: 4, v: 1000 }];
  const r = spawnSync(
    process.env.GRAPHY_TEST_PYTHON ?? "python3",
    ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", "121", "--bg", "-1000", "--patient-id", `PH-3DP-${Date.now() % 100000}`],
    { encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`ファントム生成に失敗: ${r.stderr}`);
  return dir;
}

type Camera = { id: string; focalPoint: number[]; viewPlaneNormal: number[] };
type State = { center: number[] | null; screen: number[] | null; window: { center: number; width: number } | null };
const cameras = (p: Page) => p.evaluate(`window.__graphyDebug.getMprCamerasForTest()`) as Promise<Camera[]>;
const state = (p: Page) => p.evaluate(`window.__graphyDebug.mpr3d()?.getState() ?? null`) as Promise<State | null>;
const marker = (p: Page, on: boolean) => p.evaluate(`window.__graphyDebug.mpr3d()?.setMarkerVisible(${on})`);

/** 直交 3 面の交点（本体の実装と別の式: 各面の法線方向の座標を焦点から取る）。 */
function crossOf(cams: Camera[]): number[] {
  const out = [NaN, NaN, NaN];
  for (const c of cams) {
    const a = c.viewPlaneNormal.map(Math.abs);
    const axis = a.indexOf(Math.max(...a));
    out[axis] = c.focalPoint[axis];
  }
  return out;
}
const dist = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]));
const widths = (p: Page) =>
  p.evaluate(`[...document.querySelectorAll('[data-testid="mpr-viewport"]')].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; })`) as Promise<number[][]>;

/** 3D パネルの画像から、非黒の割合と、明るい（輝度 200 超）画素の重心。上の帯（文字・ボタン）は除く。 */
async function pixels(p: Page, name: string): Promise<{ nonBlack: number; bright: number; cx: number; cy: number; png: Buffer }> {
  await p.waitForTimeout(1200);
  const png = await p.getByTestId("mpr-3d-view").screenshot();
  fs.writeFileSync(path.join(OUT_DIR, `${name}.png`), png);
  const box = (await p.getByTestId("mpr-3d-view").boundingBox())!;
  const r = (await p.evaluate(`(async function(){
    var img=new Image(); img.src="data:image/png;base64,${png.toString("base64")}"; await img.decode();
    var c=document.createElement("canvas"); c.width=img.width; c.height=img.height;
    var x=c.getContext("2d"); x.drawImage(img,0,0);
    var d=x.getImageData(0,0,c.width,c.height).data, W=c.width, H=c.height, k=W/${box.width};
    var nb=0,n=0,sx=0,sy=0;
    for(var q=0;q<W*H;q++){ var l=0.299*d[q*4]+0.587*d[q*4+1]+0.114*d[q*4+2]; var px=q%W, py=(q-px)/W;
      if(l>8)nb++;
      var gizmo = px > W - 100*k && py > H - 100*k;
      if(l>200 && py>32*k && !gizmo){n++;sx+=px;sy+=py;} }
    return {nonBlack:nb/(W*H), bright:n, cx:n?sx/n/k:-1, cy:n?sy/n/k:-1};
  })()`)) as { nonBlack: number; bright: number; cx: number; cy: number };
  return { ...r, png };
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = makePhantom();
  const drv = new DesktopDriver();
  await drv.start();
  try {
    await resetDb(drv.ports.http);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".dcm")).sort().map((f) => path.join(dir, f));
    const imp = await importPaths(drv.ports.http, files);
    ok(imp.imported === files.length, "import", `ファントム ${files.length} 枚を取り込めた`, imp.imported);
    const mainPage = drv.page;
    for (let n = 1; n <= 3; n++) {
      await mainPage.reload().catch(() => {});
      try { await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 40_000 }); break; } catch (e) { if (n === 3) throw e; }
    }
    await openFirstSeriesInViewer(mainPage, createStepRecorder());
    const mpr = await drv.waitForNewPage(() => mainPage.locator('button[title="MPR Viewer"]').click(), (url) => url.includes("mpr"));
    const errors: string[] = [];
    mpr.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
    await mpr.getByTestId("mpr-3d-toggle").waitFor({ state: "visible", timeout: 120_000 });
    await mpr.waitForTimeout(4000);

    console.log("\n[1] 既定は閉じている・開くと 2×2");
    const closed = await widths(mpr);
    ok((await mpr.getByTestId("mpr-3d-panel").count()) === 0 && (await state(mpr)) === null, "closed", "既定ではパネルが無い");
    ok(new Set(closed.map((r) => r[1])).size === 1, "row", "閉じているときは 3 面が横並び", closed);
    // 参考: ホイールでスライス番号の表示が変わるか（この機能の外の既存の表示）
    const label = () => mpr.getByText(/^\d+ \/ \d+$/).first().textContent();
    const before = await label();
    const box0 = (await mpr.getByTestId("mpr-viewport").nth(0).boundingBox())!;
    await mpr.mouse.move(box0.x + box0.width / 2, box0.y + box0.height / 2);
    await mpr.mouse.wheel(0, 120);
    await mpr.waitForTimeout(800);
    console.log(`  参考: ホイール前後のスライス表示 ${before} → ${await label()}`);

    await mpr.getByTestId("mpr-3d-toggle").click();
    await mpr.getByTestId("mpr-3d-panel").waitFor({ state: "visible", timeout: 30_000 });
    await mpr.waitForTimeout(2500);
    const open = await widths(mpr);
    ok(new Set(open.map((r) => r[1])).size === 2 && open[0][2] > closed[0][2], "grid", "開くと 2×2 になる", open);
    ok((await mpr.getByTestId("mpr-3d-error").count()) === 0, "no-error", "3D のエラー表示が無い");
    const first = await pixels(mpr, "open");
    ok(first.nonBlack > 0.05, "drawn", "3D パネルに画が出ている（非黒の割合）", first.nonBlack);

    console.log("\n[2] 目印は 3 面の交点を追う");
    const check = async (id: string, what: string) => {
      await mpr.waitForTimeout(600);
      const s = await state(mpr);
      const want = crossOf(await cameras(mpr));
      ok(!!s?.center && dist(s.center, want) <= 0.5, id, `${what}: 目印と交点の差 0.5 mm 以内`, { got: s?.center, want });
      return s;
    };
    const s0 = await check("cross-open", "開いた直後");
    const box = (await mpr.getByTestId("mpr-viewport").nth(0).boundingBox())!;
    await mpr.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 6; i++) { await mpr.mouse.wheel(0, 120); await mpr.waitForTimeout(150); }
    const s1 = await check("cross-wheel", "ホイールでスライス送り");
    ok(!!s0?.center && !!s1?.center && dist(s0.center, s1.center) >= 2, "cross-moved", "スライス送りで目印が動いた", [s0?.center, s1?.center]);

    // 十字線のクリックで球へ合わせる（軸位で x・y、冠状で z）
    const clickWorld = async (viewport: number, id: string, world: number[]) => {
      const at = ((await mpr.evaluate(`window.__graphyDebug.mprWorldToCanvasForTest(${JSON.stringify(world)})`)) as Record<string, number[]>)[id];
      const b = (await mpr.getByTestId("mpr-viewport").nth(viewport).boundingBox())!;
      await mpr.mouse.click(b.x + at[0], b.y + at[1]);
      await mpr.waitForTimeout(800);
    };
    // 線の上を押すと線を掴むので、まず冠状で x を外した位置を押して z を決め、次に軸位で x・y を決める
    await clickWorld(2, "mpr-coronal", [10, TARGET[1], TARGET[2]]);
    await clickWorld(0, "mpr-axial", TARGET);
    await mpr.screenshot({ path: path.join(OUT_DIR, "screen-target.png") });
    const s2 = await check("cross-click", "十字線のクリック");
    ok(!!s2?.center && dist(s2.center, TARGET) <= 1.5, "on-target", "目印が球の中心に来た", s2?.center);

    console.log("\n[3] 目印の画面位置と MIP の最も明るい所");
    const camBefore = await cameras(mpr);
    const shots: Buffer[] = [];
    for (const [id, name] of [["cor", "正面"], ["sag", "側面"], ["ax", "横断"]] as const) {
      await mpr.getByTestId(`mpr-3d-snap-${id}`).click();
      await marker(mpr, true);
      await pixels(mpr, `${id}-marker`);
      await marker(mpr, false);
      const px = await pixels(mpr, `${id}-plain`);
      shots.push(px.png);
      const s = await state(mpr);
      const d = s?.screen ? Math.hypot(s.screen[0] - px.cx, s.screen[1] - px.cy) : Infinity;
      ok(px.bright >= 10 && d <= 3, `screen-${id}`, `${name}: 目印の投影と球の明るい円の差 3 px 以内`, { marker: s?.screen, bright: [px.cx, px.cy, px.bright], d });
      await marker(mpr, true);
    }

    console.log("\n[4] 向きと回転は 3 面に影響しない・窓は追従する");
    ok(!shots[0].equals(shots[1]) && !shots[1].equals(shots[2]), "snap-changes", "向きボタンで画が変わる");
    const b3 = (await mpr.getByTestId("mpr-3d-view").boundingBox())!;
    const beforeDrag = (await state(mpr))!.screen!;
    await mpr.mouse.move(b3.x + b3.width / 2, b3.y + b3.height / 2);
    await mpr.mouse.down();
    await mpr.mouse.move(b3.x + b3.width / 2 + 90, b3.y + b3.height / 2 + 40, { steps: 8 });
    await mpr.mouse.up();
    await mpr.waitForTimeout(800);
    const afterDrag = (await state(mpr))!.screen!;
    ok(dist(beforeDrag, afterDrag) >= 5, "rotate", "左ドラッグで回転する（目印の画面位置が動く）", [beforeDrag, afterDrag]);
    await marker(mpr, false);
    const rotated = await pixels(mpr, "rotated-plain");
    const d = Math.hypot(afterDrag[0] - rotated.cx, afterDrag[1] - rotated.cy);
    ok(d <= 3, "screen-rotated", "回転後も目印と球が一致する", { d });
    await marker(mpr, true);
    const camAfter = await cameras(mpr);
    ok(JSON.stringify(camAfter) === JSON.stringify(camBefore), "cameras-kept", "3D の操作で 3 面のカメラは変わらない");
    const win0 = (await state(mpr))!.window!;
    await mpr.locator("select").first().selectOption({ index: 2 });
    await mpr.waitForTimeout(1200);
    const win1 = (await state(mpr))!.window!;
    ok(Math.abs(win1.width - win0.width) > 1 || Math.abs(win1.center - win0.center) > 1, "voi", "W/L プリセットが 3D に反映される", [win0, win1]);
    await mpr.locator("select").first().selectOption("default");
    await mpr.waitForTimeout(800);
    await mpr.screenshot({ path: path.join(OUT_DIR, "screen-open.png") });

    console.log("\n[6] 3D のダブルクリックで 3 面が移る");
    // 3 軸とも球から離す（奥行きが、今の位置の残りでなく視線上の画素から決まることを見る）
    const away = async () => {
      for (const i of [0, 1, 2]) {
        const b = (await mpr.getByTestId("mpr-viewport").nth(i).boundingBox())!;
        await mpr.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        for (let n = 0; n < 12; n++) { await mpr.mouse.wheel(0, 120); await mpr.waitForTimeout(80); }
      }
      await mpr.waitForTimeout(600);
    };
    const scales = () => mpr.evaluate(`window.__graphyDebug.getMprCamerasForTest()`) as Promise<(Camera & { parallelScale?: number })[]>;
    const lineAt = async () =>
      (await mpr.evaluate(`window.__graphyDebug.mprWorldToCanvasForTest(${JSON.stringify(TARGET)})`)) as Record<string, number[]>;
    const targetLabel = String(61 - TARGET[2]);
    for (const [id, name] of [["cor", "正面"], ["sag", "側面"], ["ax", "横断"], ["rot", "回転後"]] as const) {
      await mpr.getByTestId(`mpr-3d-snap-${id === "rot" ? "cor" : id}`).click();
      const b = (await mpr.getByTestId("mpr-3d-view").boundingBox())!;
      if (id === "rot") {
        await mpr.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.6);
        await mpr.mouse.down();
        await mpr.mouse.move(b.x + b.width * 0.6 + 70, b.y + b.height * 0.6 - 30, { steps: 6 });
        await mpr.mouse.up();
      }
      // 目印を球へ合わせたときの投影位置を、ダブルクリックする場所にする
      await clickWorld(2, "mpr-coronal", [10, TARGET[1], TARGET[2]]);
      await clickWorld(0, "mpr-axial", TARGET);
      const at = (await state(mpr))!.screen!;
      await away();
      const from = (await state(mpr))!.center!;
      ok(dist(from, TARGET) > 8, `pick-away-${id}`, `${name}: 先に交点を球から離した`, from);
      await mpr.mouse.dblclick(b.x + at[0], b.y + at[1]);
      await mpr.waitForTimeout(1000);
      const s = await check(`pick-cross-${id}`, `${name}: ダブルクリック後`);
      ok(!!s?.center && dist(s.center, TARGET) <= 1.5, `pick-target-${id}`, `${name}: 交点が球の中心へ（1.5 mm 以内）`, s?.center);
      const text = await mpr.getByText(/^\d+ \/ \d+$/).first().textContent();
      ok(Math.abs(Number(text!.split("/")[0]) - Number(targetLabel)) <= 1, `pick-slice-${id}`, `${name}: 軸位のスライス番号が球の枚になる`, text);
    }
    // 十字線の線も移る: 軸位の交点の位置で線を撮る
    const lines = (await mpr.evaluate(`[...document.querySelectorAll('[data-testid="mpr-viewport"]')[0].querySelectorAll("line")].map((l) => [l.x1.baseVal.value, l.y1.baseVal.value, l.x2.baseVal.value, l.y2.baseVal.value])`)) as number[][];
    const want = (await lineAt())["mpr-axial"];
    const vertical = lines.filter((l) => Math.abs(l[0] - l[2]) < 0.5 && Math.abs(l[0] - want[0]) <= 4);
    const horizontal = lines.filter((l) => Math.abs(l[1] - l[3]) < 0.5 && Math.abs(l[1] - want[1]) <= 4);
    ok(vertical.length > 0 && horizontal.length > 0, "pick-lines", "軸位の十字線が球の位置へ移る", { want, lines: lines.slice(0, 6) });
    await mpr.screenshot({ path: path.join(OUT_DIR, "screen-picked.png") });

    const b6 = (await mpr.getByTestId("mpr-3d-view").boundingBox())!;
    await away();
    const kept = (await state(mpr))!.center!;
    const camsKept = JSON.stringify(await scales());
    await mpr.mouse.dblclick(b6.x + 30, b6.y + b6.height / 2);
    await mpr.waitForTimeout(800);
    ok(dist((await state(mpr))!.center!, kept) < 0.01, "pick-outside", "何も無い所のダブルクリックでは動かない");
    await mpr.mouse.move(b6.x + b6.width / 2, b6.y + b6.height / 2);
    await mpr.mouse.down();
    await mpr.mouse.move(b6.x + b6.width / 2 + 50, b6.y + b6.height / 2, { steps: 5 });
    await mpr.mouse.up();
    await mpr.waitForTimeout(600);
    ok(JSON.stringify(await scales()) === camsKept, "pick-drag", "左ドラッグ（回転）では 3 面は動かない");
    const zoomBefore = (await mpr.evaluate(`window.__graphyDebug.mprWorldToCanvasForTest([0,0,0])`)) as Record<string, number[]>;
    const zoomX = (await mpr.evaluate(`window.__graphyDebug.mprWorldToCanvasForTest([10,0,0])`)) as Record<string, number[]>;
    await mpr.getByTestId("mpr-3d-snap-cor").click();
    await mpr.mouse.dblclick(b6.x + b6.width / 2, b6.y + b6.height / 2);
    await mpr.waitForTimeout(800);
    const zoomAfter = (await mpr.evaluate(`window.__graphyDebug.mprWorldToCanvasForTest([10,0,0])`)) as Record<string, number[]>;
    const zoomAfter0 = (await mpr.evaluate(`window.__graphyDebug.mprWorldToCanvasForTest([0,0,0])`)) as Record<string, number[]>;
    const px = (a: Record<string, number[]>, o: Record<string, number[]>) => a["mpr-axial"][0] - o["mpr-axial"][0];
    ok(Math.abs(px(zoomX, zoomBefore) - px(zoomAfter, zoomAfter0)) < 0.01, "pick-zoom", "3 面のズームは変わらない", [px(zoomX, zoomBefore), px(zoomAfter, zoomAfter0)]);

    console.log("\n[5] 閉じると元に戻る・開き直せる");
    await mpr.getByTestId("mpr-3d-toggle").click();
    await mpr.waitForTimeout(2000);
    const again = await widths(mpr);
    ok((await mpr.getByTestId("mpr-3d-panel").count()) === 0 && (await state(mpr)) === null, "closed-again", "閉じるとパネルが無くなる");
    ok(JSON.stringify(again) === JSON.stringify(closed), "restore", "3 面の位置と大きさが元に戻る", again);
    for (let i = 0; i < 3; i++) {
      await mpr.getByTestId("mpr-3d-toggle").click();
      await mpr.waitForTimeout(1200);
      await mpr.getByTestId("mpr-3d-toggle").click();
      await mpr.waitForTimeout(600);
    }
    await mpr.getByTestId("mpr-3d-toggle").click();
    await mpr.waitForTimeout(2000);
    const reopened = await pixels(mpr, "reopened");
    ok(reopened.nonBlack > 0.05 && (await mpr.getByTestId("mpr-3d-error").count()) === 0, "reopen", "開閉を繰り返しても画が出る", reopened.nonBlack);
    ok(errors.length === 0, "page-errors", "画面のエラーが無い", errors);
  } finally {
    await drv.stop().catch(() => {});
  }
  exitWithSummary({
    name: "Mpr3dPanel",
    passed: results.filter((r) => r.pass).length,
    failures: results.filter((r) => !r.pass).map((r) => r.id),
    info: 0,
    unreached: [],
    neg: false,
  });
}

main().catch((e) => exitWithGeomError("Mpr3dPanel", e));
