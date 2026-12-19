/*
 * 仮想内視鏡ウィンドウ: 断面で経路を引き、内視鏡で進む、の実アプリ検査（Electron・実マウス・実キーボード）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 1500 npx tsx src/spike/virtualEndoPathCheck.ts
 *
 * 曲がった空気の管（-1000 HU、半径 5 mm。周りは +40 HU）の合成 CT。管の中心の曲線は式で決める。
 *  - 軸位の断面を式の点の高さへ送り、式の位置をダブルクリックして点を置く → 点の患者座標が式と一致（±0.8 mm）
 *  - 単発クリックでは増えない／2 点で内視鏡が始まる／経路の長さが式の曲線の長さと一致（±3%）
 *  - 内視鏡の位置（断面の印）が式の曲線の上（±1.5 mm）で、印の下は空気。終点・再生・スライダー・ホイールで進む。断面が追従する
 *  - 点の左ドラッグ（面内・十字線は動かない）、Ctrl+Z、右ダブルクリックの削除（単発では消えない）、線の上のダブルクリックで挟む
 *  - 経路の線をつかむと内視鏡がその位置へ、矢印の先をつかむと視線が回る（位置は変わらない）
 *  - 斜位（IOP が斜め）の合成でも、点の患者座標と内視鏡の位置が式と一致
 *  - 造影された管（+400 HU）の合成では、内腔の見せ方が自動で「造影」になり、内視鏡に壁が写る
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
import { N, boxOf, dist, drag, expectAt, greys, position, ready, rotation, toWorld, type Axis, type Box, type Case, type V3 } from "./virtualEndoShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "virtual-endo-path");
const RADIUS = 5;
/** 立方体の中の座標（中心が原点）の、管の中心の曲線。 */
const local = (t: number): V3 => [-30 + 60 * t, 14 * Math.sin(2 * Math.PI * t), 14 * Math.sin(Math.PI * t) - 7];
const DENSE = Array.from({ length: 2401 }, (_, i) => local(i / 2400));
const ARC = DENSE.reduce<number[]>((acc, p, i) => (acc.push(i === 0 ? 0 : acc[i - 1] + dist(p, DENSE[i - 1])), acc), []);
const TOTAL = ARC[ARC.length - 1];
/** 曲線の、始点から mm の位置（立方体の中の座標）。 */
function atArc(mm: number): V3 {
  let i = ARC.findIndex((a) => a >= mm);
  if (i < 0) i = ARC.length - 1;
  return DENSE[i];
}
/** 点から曲線までの距離（mm）。 */
const offCurve = (c: Case, w: V3) => Math.min(...DENSE.map((p) => dist(toWorld(c, p), w)));
const SHIFT: V3 = [10, -20, 30];
const CASES: Case[] = [
  { name: "straight", extra: [], rot: rotation(0, 0), shift: SHIFT },
  { name: "oblique", extra: ["--tilt-deg", "20,10"], rot: rotation(20, 10), shift: SHIFT },
  { name: "contrast", extra: [], rot: rotation(0, 0), shift: SHIFT },
];
/** 管の中の値（HU）。contrast は、造影された内腔（周りより明るい）。 */
const tubeValue = (c: Case) => (c.name === "contrast" ? 400 : -1000);
/** 置く制御点（曲線のパラメータ）。 */
const TS = Array.from({ length: 13 }, (_, i) => i / 12);

interface Res { id: string; status: "合格" | "失敗" | "未達"; label: string }
const items: Res[] = [];
function ok(cond: boolean, id: string, label: string, detail?: unknown): void {
  items.push({ id, status: cond ? "合格" : "失敗", label });
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond || detail === undefined ? "" : ` — 実測 ${JSON.stringify(detail)}`}`);
}

function gen(dir: string, c: Case): void {
  fs.rmSync(dir, { recursive: true, force: true });
  const spheres = Array.from({ length: 241 }, (_, i) => ({ c: local(i / 240), r: RADIUS, v: tubeValue(c) }));
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", String(N), "--bg", "40", "--shift", c.shift.join(","), "--patient-id", `PH-VEP-${c.name}`, ...c.extra], { stdio: "inherit" });
}

const count = async (v: Page) => Number(await v.getByTestId("ve-path-count").getAttribute("data-n"));
const endoAttr = async (v: Page, name: string) => Number(await v.getByTestId("ve-endo-pane").getAttribute(name));
/** 点の一覧の患者座標（mm）。 */
async function rows(v: Page): Promise<V3[]> {
  const loc = v.locator('[data-testid^="ve-path-row-"]');
  const out: V3[] = [];
  for (let i = 0, n = await loc.count(); i < n; i++) out.push(((await loc.nth(i).getAttribute("data-pos")) ?? "").split(",").map(Number) as V3);
  return out;
}
/** 面の上の要素（印・点）の、ページの座標。 */
async function at(v: Page, testId: string, k: Axis, nth = 0): Promise<{ x: number; y: number }> {
  const b = await boxOf(v, `ve-mpr-${k}`);
  const el = v.getByTestId(testId).nth(nth);
  return { x: b.x + Number(await el.getAttribute("data-x")), y: b.y + Number(await el.getAttribute("data-y")) };
}
/** 軸位の断面を、患者座標の z へ送る（1 mm ずつ）。 */
async function axialTo(v: Page, ax: Box, z: number): Promise<void> {
  const now = (await position(v))[2];
  const steps = Math.round(z - now);
  await v.mouse.move(ax.x + 14, ax.y + ax.height - 14);
  for (let i = 0; i < Math.abs(steps); i++) await v.mouse.wheel(0, steps > 0 ? 100 : -100);
  await v.waitForTimeout(250);
}
/** 式の点を、軸位の断面に置く。 */
async function place(v: Page, c: Case, ax: Box, w: V3): Promise<void> {
  await axialTo(v, ax, w[2]);
  const e = expectAt(c, "axial", ax, w);
  await v.mouse.dblclick(e.x, e.y);
  await v.waitForTimeout(350);
}

async function checkCase(v: Page, c: Case, first: boolean): Promise<void> {
  const tag = c.name;
  const ax = await boxOf(v, "ve-mpr-axial");
  const W = TS.map((t) => toWorld(c, local(t)));
  ok((await count(v)) === 0 && (await v.getByTestId("ve-path-empty").isVisible()) && (await v.getByTestId("ve-endo-empty").isVisible()), `${tag}-empty`, `${tag}: 経路が空のときは、置き方の案内が出ている`);

  if (first) {
    await axialTo(v, ax, W[0][2]);
    const e = expectAt(c, "axial", ax, W[0]);
    await v.mouse.click(e.x, e.y);
    await v.waitForTimeout(500);
    ok((await count(v)) === 0, `${tag}-single-no-add`, `${tag}: 単発の左クリックでは点を足さない（負例）`, await count(v));
  }
  await place(v, c, ax, W[0]);
  ok((await count(v)) === 1 && (await endoAttr(v, "data-active")) === 0, `${tag}-one`, `${tag}: 1 点目を置いた。1 点では内視鏡は始まらない`, { n: await count(v) });
  await place(v, c, ax, W[1]);
  await v.waitForTimeout(800);
  ok((await count(v)) === 2 && (await endoAttr(v, "data-active")) === 1, `${tag}-two`, `${tag}: 2 点で内視鏡が始まる`, { n: await count(v), active: await endoAttr(v, "data-active") });
  for (const w of W.slice(2)) await place(v, c, ax, w);
  await v.waitForTimeout(800);
  const placed = await rows(v);
  const worst = Math.max(...placed.map((p, i) => dist(p, W[i])));
  ok(placed.length === W.length && worst <= 0.8, `${tag}-coords`, `${tag}: ${W.length} 点の患者座標が、式の位置と一致（最大のずれ ±0.8 mm 以内）`, { n: placed.length, worst });
  const len = await endoAttr(v, "data-length");
  ok(Math.abs(len / TOTAL - 1) < 0.03, `${tag}-length`, `${tag}: 経路の長さが、式の曲線の長さ（${TOTAL.toFixed(1)} mm）と一致（±3%）`, { len, TOTAL });
  const lumen = await v.getByTestId("ve-endo-pane").getAttribute("data-lumen");
  const wantLumen = `${tubeValue(c) < 40 ? "air" : "contrast"}:${Math.round((tubeValue(c) + 40) / 2)}`;
  ok(lumen === wantLumen, `${tag}-lumen`, `${tag}: 内腔の見せ方が自動で「${wantLumen}」（管 ${tubeValue(c)} と軟部 +40 の中間）になる`, lumen);
  await v.screenshot({ path: path.join(OUT, `${tag}-1-path.png`) });

  // 内視鏡の位置: 始点 → 中ほど（スライダー）→ 終点。印は式の曲線の上で、印の下は空気。断面が追従する
  const probe = async (id: string, label: string, arcExpect: number) => {
    await v.waitForTimeout(600);
    const arc = await endoAttr(v, "data-arc");
    const p = await position(v); // 追従しているので、十字線＝内視鏡の位置
    const off = offCurve(c, p);
    const want = toWorld(c, atArc(arcExpect));
    ok(Math.abs(arc - arcExpect) < 1.0 && off < 1.5 && dist(p, want) < 3, `${tag}-${id}`, `${tag}: ${label}: 位置 ${arcExpect.toFixed(0)} mm、式の曲線の上（±1.5 mm）で、断面が追従する`, { arc, off, p, want });
    const pts: { x: number; y: number }[] = [];
    for (const k of ["axial", "coronal", "sagittal"] as const) pts.push(await at(v, `ve-endo-marker-${k}`, k));
    // 印の中心には十字線・経路の線・制御点（半径 5 px）が重なるので、斜めに 9 px ずらした 4 点で見る（管の半径は 25 px 以上）
    const g: number[] = [];
    for (const q of pts) {
      const four = (await greys(v, [-9, 9].flatMap((dx) => [-9, 9].map((dy) => ({ x: q.x + dx, y: q.y + dy }))))).sort((a, b) => a - b);
      g.push((four[1] + four[2]) / 2); // 線が 1 点に重なっても動かないよう、4 点の中央
    }
    // 断面の濃淡は W 2000 / L 0: 空気 -1000 → 0、軟部 +40 → 133、造影 +400 → 179
    const inLumen = tubeValue(c) < 40 ? g.every((x) => x < 60) : g.every((x) => x > 165 && x < 192);
    ok(inLumen, `${tag}-${id}-air`, `${tag}: ${label}: 3 面とも、印の下は管の中（${tubeValue(c) < 40 ? "暗い" : "周りより明るい"}）`, g);
  };
  await v.getByTestId("ve-endo-last").click();
  await v.getByTestId("ve-endo-first").click();
  await probe("start", "始点", 0);
  await v.getByTestId("ve-endo-slider").fill("500");
  await probe("mid", "スライダーの中央", len / 2);
  await v.screenshot({ path: path.join(OUT, `${tag}-2-mid.png`) });
  // 内視鏡の絵: 管の中から見るので、壁（明るい）が画面の大半を占め、真っ黒・一様ではない
  {
    const vb = await boxOf(v, "ve-endo-view");
    const grid: { x: number; y: number }[] = [];
    for (let i = 1; i < 12; i++) for (let j = 1; j < 8; j++) grid.push({ x: vb.x + (vb.width * i) / 12, y: vb.y + (vb.height * j) / 8 });
    const g = await greys(v, grid);
    const lit = g.filter((x) => x > 25).length / g.length;
    const spread = Math.max(...g) - Math.min(...g);
    ok(lit > 0.9 && spread > 40, `${tag}-endo-image`, `${tag}: 内視鏡の絵は、画面の 9 割以上に壁が写り、明暗がある（陰影）`, { lit, spread });
  }
  await v.getByTestId("ve-endo-last").click();
  await probe("end", "終点", len);

  if (!first) return;
  // 再生・ホイール
  await v.getByTestId("ve-endo-first").click();
  await v.getByTestId("ve-endo-play").click();
  await v.waitForTimeout(2500);
  const playing = await endoAttr(v, "data-playing");
  await v.getByTestId("ve-endo-play").click();
  const a1 = await endoAttr(v, "data-arc");
  ok(playing === 1 && a1 > 5 && (await endoAttr(v, "data-playing")) === 0, `${tag}-play`, `${tag}: 再生で進み、もう一度押すと止まる`, { a1, playing });
  const view = await boxOf(v, "ve-endo-view");
  await v.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
  await v.mouse.wheel(0, -300);
  await v.waitForTimeout(600);
  const a2 = await endoAttr(v, "data-arc");
  ok(a2 !== a1, `${tag}-wheel`, `${tag}: 内視鏡パネルのホイールで、前後に進む`, { a1, a2 });
  // 見回し: 内視鏡パネルの左ドラッグで、断面の矢印の先が動き、位置は変わらない
  const h0 = await at(v, "ve-endo-handle-axial", "axial");
  const m0 = await at(v, "ve-endo-marker-axial", "axial");
  await drag(v, view.x + view.width / 2, view.y + view.height / 2, 120, 0, "left");
  const h1 = await at(v, "ve-endo-handle-axial", "axial");
  const m1 = await at(v, "ve-endo-marker-axial", "axial");
  ok(Math.hypot(h1.x - h0.x, h1.y - h0.y) > 4 && Math.hypot(m1.x - m0.x, m1.y - m0.y) < 0.5, `${tag}-look`, `${tag}: 内視鏡パネルの左ドラッグで視線が回り（断面の矢印が動く）、位置は変わらない`, { h0, h1, m0, m1 });
  await v.getByTestId("ve-endo-reset-look").click();
  await v.waitForTimeout(400);
  const h2 = await at(v, "ve-endo-handle-axial", "axial");
  ok(Math.hypot(h2.x - h0.x, h2.y - h0.y) < 1.5, `${tag}-reset-look`, `${tag}: ［視線を戻す］で、矢印が経路の向きへ戻る`, { h0, h2 });

  // 断面の矢印の先をつかんで回す（位置は変わらない。先が、つかんだ向きへ出る）
  await v.getByTestId("ve-endo-slider").fill("500");
  await v.waitForTimeout(700);
  const hm = await at(v, "ve-endo-marker-coronal", "coronal");
  const hh = await at(v, "ve-endo-handle-coronal", "coronal");
  const arcBefore = await endoAttr(v, "data-arc");
  await drag(v, hh.x, hh.y, hm.x - (hh.y - hm.y) - hh.x, hm.y + (hh.x - hm.x) - hh.y, "left"); // 印のまわりに 90° 回した位置へ
  const hh2 = await at(v, "ve-endo-handle-coronal", "coronal");
  const before = Math.atan2(hh.y - hm.y, hh.x - hm.x);
  const after = Math.atan2(hh2.y - hm.y, hh2.x - hm.x);
  const turned = Math.abs(((after - before + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
  ok(turned > 1.0 && turned < 2.2 && Math.abs((await endoAttr(v, "data-arc")) - arcBefore) < 0.01, `${tag}-handle`, `${tag}: 断面の矢印の先をつかむと、視線が面の中で約 90° 回り、位置は変わらない`, { turnedDeg: (turned * 180) / Math.PI });
  await v.getByTestId("ve-endo-reset-look").click();

  // 経路の線をつかむ → 内視鏡がその位置へ
  const target = len * 0.29; // 制御点の間（点の上をつかむと、点の移動になる）
  const wT = toWorld(c, atArc(target));
  await axialTo(v, ax, wT[2]);
  const eT = expectAt(c, "axial", ax, wT);
  await v.mouse.click(eT.x, eT.y);
  await v.waitForTimeout(700);
  const a3 = await endoAttr(v, "data-arc");
  ok(Math.abs(a3 - target) < 2.5 && (await count(v)) === W.length, `${tag}-grab-line`, `${tag}: 経路の線をクリックすると、内視鏡がその位置へ移る（±2.5 mm。点は増えない）`, { a3, target });

  // 点の左ドラッグ: 7 番目の点を、面内で (+15, +10) px。十字線は動かない。Ctrl+Z で戻る
  const idx = 6;
  await v.getByTestId(`ve-path-row-${idx}`).click();
  await v.waitForTimeout(500);
  const r0 = (await rows(v))[idx];
  const cross0 = await position(v);
  const p0 = await at(v, "ve-path-point-axial", "axial", idx);
  const scale = expectAt(c, "axial", ax, r0).scale;
  await drag(v, p0.x, p0.y, 15, 10, "left");
  const r1 = (await rows(v))[idx];
  ok(Math.abs(r1[0] - r0[0] - 15 / scale) < 0.25 && Math.abs(r1[1] - r0[1] - 10 / scale) < 0.25 && Math.abs(r1[2] - r0[2]) < 0.01, `${tag}-drag-point`, `${tag}: 点の左ドラッグで、点が面内をマウスの動きどおりに移る（頭尾は変わらない）`, { r0, r1, expectMm: [15 / scale, 10 / scale] });
  ok(dist(await position(v), cross0) < 0.01 && (await count(v)) === W.length, `${tag}-drag-no-cross`, `${tag}: 点のドラッグで、十字線は動かず、点は増えない`);
  await v.keyboard.press("Control+z");
  await v.waitForTimeout(400);
  ok(dist((await rows(v))[idx], r0) < 0.01, `${tag}-undo`, `${tag}: Ctrl+Z で、ドラッグの前に戻る（1 回の操作）`, (await rows(v))[idx]);

  // 右クリック単発では消えない。右ダブルクリックで消える
  const p1 = await at(v, "ve-path-point-axial", "axial", idx);
  await v.mouse.click(p1.x, p1.y, { button: "right" });
  await v.waitForTimeout(600);
  ok((await count(v)) === W.length, `${tag}-right-single`, `${tag}: 単発の右クリックでは点を消さない（負例）`, await count(v));
  await v.mouse.move(p1.x, p1.y);
  for (const n of [1, 2]) {
    await v.mouse.down({ button: "right", clickCount: n });
    await v.mouse.up({ button: "right", clickCount: n });
  }
  await v.waitForTimeout(500);
  const after1 = await rows(v);
  ok(after1.length === W.length - 1 && dist(after1[idx], W[idx + 1]) < 0.8, `${tag}-right-double`, `${tag}: 点の右ダブルクリックで、その点だけが消える`, { n: after1.length });
  // 線の上のダブルクリックで、間に挟む（消した点のあたり）
  await place(v, c, ax, W[idx]);
  const after2 = await rows(v);
  ok(after2.length === W.length && dist(after2[idx], W[idx]) < 0.8 && dist(after2[idx + 1], W[idx + 1]) < 0.8, `${tag}-insert`, `${tag}: 経路の線の上のダブルクリックは、末尾ではなくその区間に挟む`, { n: after2.length, at: after2[idx], want: W[idx] });
  // 向きの反転・クリア・やり直し
  await v.getByTestId("ve-path-reverse").click();
  await v.waitForTimeout(500);
  ok(dist((await rows(v))[0], W[W.length - 1]) < 0.8, `${tag}-reverse`, `${tag}: ［向きを反転］で、終点が 1 番になる`);
  await v.getByTestId("ve-path-clear").click();
  await v.waitForTimeout(600);
  ok((await count(v)) === 0 && (await endoAttr(v, "data-active")) === 0 && (await v.getByTestId("ve-endo-empty").isVisible()), `${tag}-clear`, `${tag}: ［クリア］で経路が空になり、内視鏡が終わる`);
  await v.getByTestId("ve-path-undo").click();
  await v.waitForTimeout(800);
  ok((await count(v)) === W.length && (await endoAttr(v, "data-active")) === 1, `${tag}-clear-undo`, `${tag}: ［元に戻す］で、経路と内視鏡が戻る`);
  await v.screenshot({ path: path.join(OUT, `${tag}-3-final.png`) });
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const d = new DesktopDriver();
  await d.start();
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
      const v = await d.waitForNewPage(async () => {
        await main.getByTestId("mainscreen-menu-image").click();
        await main.getByTestId("menu-item-virtualendo").click();
      }, (u) => u.includes("#virtualendo"));
      v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
      await ready(v);
      await checkCase(v, c, i === 0);
      await v.close();
    }
  } finally {
    await d.stop().catch(() => undefined);
  }
  const n = (s: Res["status"]) => items.filter((x) => x.status === s).length;
  console.log(`\n${n("合格")} 合格 / ${n("失敗")} 失敗 / ${n("未達")} 未達`);
  exitWithSummary({ name: "VirtualEndoPath", passed: n("合格"), failures: items.filter((x) => x.status === "失敗").map((x) => x.id), unreached: items.filter((x) => x.status === "未達").map((x) => x.id) });
}

main().catch((e) => exitWithGeomError("VirtualEndoPath", e));
