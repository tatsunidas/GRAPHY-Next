/*
 * 仮想内視鏡ウィンドウ: 描き方（ボリューム／表面）と、外部 AI クライアントからの読み取り・操作、の実アプリ検査（Electron・実マウス）。
 *
 * 実行:  cd automator && GRAPHY_FFMPEG=<ffmpeg> GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 1500 npx tsx src/spike/virtualEndoDisplayCheck.ts
 *
 * 曲がった空気の管（半径 5 mm）の合成 CT。管の中心の曲線と、壁の面積（2πr×長さ）は式から決める。
 *  - 表面: 面の三角形の数が、式の面積÷画素の面積から見積もった範囲。内視鏡の絵に壁が写る。壁の色が面に付く。
 *    境目をまたぐ所が無い値にすると、理由を出してボリュームのまま（負例）。ボリュームへ戻すと面は無くなる。
 *  - 外部 AI クライアント: 状態が画面の値と一致。表示操作の許可がオフなら断る（負例）。位置を変えると画面と断面の印が動き、適用前の値で戻る。
 *    動画の保存中は busy。窓を閉じると、この窓へは届かない。結果に患者の ID・氏名が無い。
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
import { McpStdio } from "./mcpStdioClient.js";
import { N, at, axialTo, boxOf, dist, endoAttr, expectAt, greys, ready, rgbs, rotation, toWorld, type Box, type Case, type V3 } from "./virtualEndoShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "virtual-endo-display");
const RADIUS = 5;
/** 再生の検査で CPU を遅くする倍率。 */
const THROTTLE = Number(process.env.VE_THROTTLE ?? 6);
const PID = "PH-VED";
const A = (t: number): V3 => [-30 + 60 * t, 14 * Math.sin(2 * Math.PI * t), 14 * Math.sin(Math.PI * t) - 7];
const DA = Array.from({ length: 1201 }, (_, i) => A(i / 1200));
const LEN = DA.reduce((s, p, i) => (i === 0 ? 0 : s + dist(p, DA[i - 1])), 0);
const C: Case = { name: "tube", extra: [], rot: rotation(0, 0), shift: [10, -20, 30] };
const TA = Array.from({ length: 9 }, (_, i) => i / 8);

interface Res { id: string; status: "合格" | "失敗" | "未達"; label: string }
const items: Res[] = [];
function ok(cond: boolean, id: string, label: string, detail?: unknown): void {
  items.push({ id, status: cond ? "合格" : "失敗", label });
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond || detail === undefined ? "" : ` — 実測 ${JSON.stringify(detail)}`}`);
}

function gen(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
  const spheres = Array.from({ length: 241 }, (_, i) => ({ c: A(i / 240), r: RADIUS, v: -1000 }));
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", String(N), "--bg", "40", "--shift", C.shift.join(","), "--patient-id", PID], { stdio: "inherit" });
}
async function place(v: Page, ax: Box, w: V3): Promise<void> {
  await axialTo(v, ax, w[2]);
  const e = expectAt(C, "axial", ax, w);
  await v.mouse.dblclick(e.x, e.y);
  await v.waitForTimeout(350);
}
const paneAttr = async (v: Page, name: string) => v.getByTestId("ve-endo-pane").getAttribute(name);
async function endoColors(v: Page): Promise<[number, number, number][]> {
  const vb = await boxOf(v, "ve-endo-view");
  const grid: { x: number; y: number }[] = [];
  for (let i = 2; i < 11; i++) for (let j = 2; j < 7; j++) grid.push({ x: vb.x + (vb.width * i) / 12, y: vb.y + (vb.height * j) / 8 });
  return rgbs(v, grid);
}
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const lum = (c: number[]) => (c[0] + c[1] + c[2]) / 3;
const sat = (c: number[]) => (Math.max(...c) - Math.min(...c)) / Math.max(1, Math.max(...c));
const waitSurface = async (v: Page, want: RegExp) => {
  for (let i = 0; i < 200; i++) {
    const s = (await paneAttr(v, "data-surface")) ?? "";
    if (want.test(s)) return s;
    await v.waitForTimeout(150);
  }
  return (await paneAttr(v, "data-surface")) ?? "";
};

/** 再生中、断面が内視鏡の位置に追従して描かれ、React の「更新が深すぎる」警告が出ない。 */
async function playback(v: Page, logs: string[]): Promise<void> {
  await v.getByTestId("ve-endo-first").click();
  await v.waitForTimeout(500);
  const ab = await boxOf(v, "ve-mpr-axial");
  const grid: { x: number; y: number }[] = [];
  for (let i = 1; i < 12; i++) for (let j = 1; j < 8; j++) grid.push({ x: ab.x + (ab.width * i) / 12, y: ab.y + (ab.height * j) / 8 });
  const g0 = await greys(v, grid);
  const arc0 = await endoAttr(v, "data-arc");
  const n0 = logs.length;
  await v.getByTestId("ve-endo-play").click();
  await v.waitForTimeout(3000);
  await v.getByTestId("ve-endo-play").click();
  await v.waitForTimeout(500);
  const arc1 = await endoAttr(v, "data-arc");
  const g1 = await greys(v, grid);
  // 100% の速さは、経路の全長を 10 秒。3 秒なら全長の約 3 割（コマ落ち・押すまでの時間を見て 2〜4.5 割）
  ok(arc1 - arc0 > 0.2 * LEN && arc1 - arc0 < 0.45 * LEN, "play-advances", "3 秒の再生で、内視鏡が経路の約 3 割を進む", { arc0, arc1, len: LEN });
  ok(g1.filter((g, i) => Math.abs(g - g0[i]) > 20).length >= 3, "play-follows", "再生のあと、Axial の断面が進んだ先の絵になっている（追従して描かれている）", g1.filter((g, i) => Math.abs(g - g0[i]) > 20).length);
  const warned = logs.slice(n0).filter((l) => /Maximum update depth/.test(l));
  ok(warned.length === 0, "play-no-warning", "再生中に「Maximum update depth exceeded」の警告が出ない", warned.length);

  // 1 コマの処理が重いとき（大きな実データに相当）。CPU を遅くして、次のコマの更新が前のコマの描き直しに追い付く条件を作る
  const cdp = await v.context().newCDPSession(v);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE });
  try {
    await v.getByTestId("ve-endo-first").click();
    await v.waitForTimeout(800);
    const n1 = logs.length;
    await v.getByTestId("ve-endo-play").click();
    await v.waitForTimeout(6000);
    await v.getByTestId("ve-endo-play").click();
    await v.waitForTimeout(800);
    const slow = logs.slice(n1).filter((l) => /Maximum update depth/.test(l));
    ok((await endoAttr(v, "data-arc")) > 0.1 * LEN && slow.length === 0, "play-no-warning-slow", `CPU を ${THROTTLE} 倍遅くした再生（6 秒）でも、警告が出ない`, { warnings: slow.length, arc: await endoAttr(v, "data-arc") });
  } finally {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await cdp.detach();
  }
}

async function surface(v: Page): Promise<void> {
  ok((await paneAttr(v, "data-display")) === "vr" && (await paneAttr(v, "data-surface")) === "off", "default-vr", "既定はボリューム（面は作らない）");
  await v.getByTestId("ve-endo-slider").fill("300");
  await v.waitForTimeout(600);
  const vr = await endoColors(v);
  await v.screenshot({ path: path.join(OUT, "1-volume.png") });
  const threshold0 = await v.getByTestId("ve-lumen-threshold").inputValue();

  await v.getByTestId("ve-display").selectOption("surface");
  const s1 = await waitSurface(v, /^(ready|error)/);
  await v.waitForTimeout(700);
  const tris = await endoAttr(v, "data-triangles");
  // 式から: 壁の面積 = 2πr×長さ（両端の半球を足す）。等値面は、画素 1 mm の格子で 1 mm² あたり約 2 枚（面の向きで 1.5〜3.5）
  const area = 2 * Math.PI * RADIUS * LEN + 4 * Math.PI * RADIUS * RADIUS;
  console.log(`  （参考）面積の式 ${area.toFixed(0)} mm²、三角形 ${tris} 枚（${(tris / area).toFixed(2)} 枚/mm²）`);
  ok(s1 === "ready" && tris > 1.5 * area && tris < 3.5 * area, "surface-ready", `表面を選ぶと面ができ、三角形の数が式の面積（${area.toFixed(0)} mm²）から見積もった範囲（×1.5〜3.5）`, { s1, tris });
  const sf = await endoColors(v);
  await v.screenshot({ path: path.join(OUT, "2-surface.png") });
  const lit = sf.filter((c) => lum(c) > 25).length / sf.length;
  ok(lit > 0.6 && median(sf.map(sat)) < 0.08, "surface-drawn", "表面の内視鏡の絵に壁が写っている（格子点の 6 割以上が明るく、色みは無い）", { lit, sat: median(sf.map(sat)) });
  const diff = sf.reduce((s, c, i) => s + Math.abs(lum(c) - lum(vr[i])), 0) / sf.length;
  ok(diff > 2, "surface-differs", "ボリュームの絵とは違う絵になっている（描き方が替わった）", { diff });
  ok((await v.getByTestId("ve-endo-surface-status").count()) === 0, "surface-quiet", "できたあとは、作成中の表示が消える");

  await v.getByTestId("ve-wall-color").selectOption("mucosa");
  await v.waitForTimeout(700);
  const pink = (await endoColors(v)).filter((c) => lum(c) > 25);
  ok(pink.length > 10 && median(pink.map(sat)) > 0.15 && median(pink.map((c) => c[0] - c[2])) > 10, "surface-color", "壁の色（粘膜）が、面にも付く（赤みが出る）", { sat: median(pink.map(sat)) });
  await v.screenshot({ path: path.join(OUT, "3-surface-mucosa.png") });
  await v.getByTestId("ve-wall-color").selectOption("gray");

  // 進めても面のまま（内視鏡の操作は同じ）
  await v.getByTestId("ve-endo-slider").fill("600");
  await v.waitForTimeout(700);
  const sf2 = await endoColors(v);
  ok((await paneAttr(v, "data-surface")) === "ready" && sf2.filter((c) => lum(c) > 25).length / sf2.length > 0.6 && sf2.reduce((s, c, i) => s + Math.abs(lum(c) - lum(sf[i])), 0) / sf.length > 2, "surface-move", "位置を進めると、面のまま絵が変わる");

  // 表面の不透明度。下げると、壁の向こうの面が透けて絵が変わる。戻すと元の絵
  const meanDiff = (a: number[][], b: number[][]) => a.reduce((s, c, i) => s + Math.abs(lum(c) - lum(b[i])), 0) / a.length;
  ok((await v.getByTestId("ve-surface-opacity").inputValue()) === "100" && (await paneAttr(v, "data-surface-opacity")) === "1.00", "opacity-default", "表面の不透明度の欄が出ていて、既定は 100%");
  await v.screenshot({ path: path.join(OUT, "6-opacity-100.png") });
  await v.getByTestId("ve-surface-opacity").fill("50");
  await v.waitForTimeout(700);
  await v.screenshot({ path: path.join(OUT, "6-opacity-50.png") });
  await v.getByTestId("ve-surface-opacity").fill("20");
  await v.waitForTimeout(700);
  const o20 = await endoColors(v);
  await v.screenshot({ path: path.join(OUT, "6-opacity-20.png") });
  ok((await paneAttr(v, "data-surface-opacity")) === "0.20" && meanDiff(o20, sf2) > 2, "opacity-changes", "不透明度を 20% にすると、内視鏡の絵が変わる（面が透ける）", { diff: meanDiff(o20, sf2) });
  ok((await v.evaluate(`localStorage.getItem("graphy-virtualendo-surface-opacity")`)) === "20", "opacity-stored", "選んだ値を覚える");
  // 色は 50% で見る（20% は、黒い背景に対して暗く、色を読める点が足りない）
  await v.getByTestId("ve-surface-opacity").fill("50");
  await v.getByTestId("ve-wall-color").selectOption("mucosa");
  await v.waitForTimeout(700);
  const halfPink = (await endoColors(v)).filter((c) => lum(c) > 15);
  ok(halfPink.length > 10 && median(halfPink.map((c) => c[0] - c[2])) > 4, "opacity-color", "半透明（50%）のままでも、壁の色（粘膜）が面に付く", { n: halfPink.length, rb: halfPink.length ? median(halfPink.map((c) => c[0] - c[2])) : null });
  await v.getByTestId("ve-wall-color").selectOption("gray");
  await v.getByTestId("ve-surface-opacity").fill("100");
  await v.waitForTimeout(700);
  const o100 = await endoColors(v);
  ok(meanDiff(o100, sf2) < 1, "opacity-back", "100% に戻すと、元の絵に戻る", { diff: meanDiff(o100, sf2) });

  // 負例: 境目をまたぐ所が無い値
  await v.getByTestId("ve-lumen-threshold").fill("3000");
  const s2 = await waitSurface(v, /^error/);
  await v.waitForTimeout(700);
  const msg = (await v.getByTestId("ve-endo-surface-status").count()) ? await v.getByTestId("ve-endo-surface-status").innerText() : "";
  ok(s2 === "error:none" && /壁の境目の値を確かめてください/.test(msg), "surface-none", "境目をまたぐ所が無い値では、面を作れない理由と次の一手を出す（負例）", { s2, msg });
  await v.screenshot({ path: path.join(OUT, "4-surface-none.png") });
  await v.getByTestId("ve-lumen-threshold").fill(threshold0);
  const s3 = await waitSurface(v, /^ready/);
  ok(s3 === "ready" && Math.abs((await endoAttr(v, "data-triangles")) - tris) < 0.02 * tris, "surface-again", "値を戻すと、また面ができる（三角形の数は同じ）", { s3 });

  await v.getByTestId("ve-display").selectOption("vr");
  await v.waitForTimeout(900);
  await v.getByTestId("ve-endo-slider").fill("300");
  await v.waitForTimeout(700);
  const vr2 = await endoColors(v);
  const back = vr2.reduce((s, c, i) => s + Math.abs(lum(c) - lum(vr[i])), 0) / vr.length;
  ok((await v.getByTestId("ve-surface-opacity").count()) === 0, "opacity-hidden", "ボリュームのときは、不透明度の欄を出さない");
  ok((await paneAttr(v, "data-surface")) === "off" && back < 2, "back-to-vr", "ボリュームへ戻すと、面は無くなり、最初と同じ絵に戻る", { back });
}

interface EndoState { active: boolean; arcMm: number; lengthMm: number; position: V3; forward: V3; up: V3; fovDeg: number; playing: boolean; mprPanel: boolean }

async function external(v: Page, mcp: McpStdio, setPrefs: (enabled: boolean, control: boolean) => void, texts: string[]): Promise<void> {
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await mcp.call(name, args);
    texts.push(r.text);
    return r;
  };
  const state = async () => JSON.parse((await call("get_endoscopy_state")).text) as EndoState;
  const st = await state();
  const arc = await endoAttr(v, "data-arc");
  const len = await endoAttr(v, "data-length");
  ok(st.active && Math.abs(st.arcMm - arc) < 0.02 && Math.abs(st.lengthMm - len) < 0.02 && st.mprPanel === true && st.playing === false, "state", "状態（位置・全長・再生・断面）が、画面の値と一致する", { st, arc, len });
  // 式から: カメラは管 A の中心の曲線の上（±1.5 mm）
  const offAxis = Math.min(...DA.map((p) => dist(toWorld(C, p), st.position)));
  ok(offAxis < 1.5 && Math.abs(st.lengthMm / LEN - 1) < 0.04, "state-formula", `カメラの位置が管の式の曲線の上（±1.5 mm）、全長が式の長さ（${LEN.toFixed(1)} mm ±4%）`, { offAxis, len: st.lengthMm });

  const refused = await call("set_endoscopy_view", { arcMm: 10 });
  ok(refused.isError && /control-disabled/.test(refused.text) && Math.abs((await endoAttr(v, "data-arc")) - arc) < 0.01, "control-off", "表示操作の許可がオフなら断り、位置は変わらない（負例）", refused.text);
  setPrefs(true, true);
  const r1 = await call("set_endoscopy_view", { arcMm: 40 });
  await v.waitForTimeout(600);
  const j1 = JSON.parse(r1.text) as { arcMm: number; previousArcMm: number; forward: V3; previousForward: V3 };
  ok(!r1.isError && Math.abs(j1.arcMm - 40) < 0.01 && Math.abs(j1.previousArcMm - arc) < 0.02 && Math.abs((await endoAttr(v, "data-arc")) - 40) < 0.02, "set-arc", "位置を変えると画面の位置も変わり、適用前の値が返る", { j1 });
  const s1 = await state();
  const ax = await boxOf(v, "ve-mpr-axial");
  const mk = await at(v, "ve-endo-marker-axial", "axial");
  const want = expectAt(C, "axial", ax, s1.position);
  ok(Math.hypot(mk.x - want.x, mk.y - want.y) < 2, "marker", "断面の内視鏡の印が、返った位置（患者座標）の所へ動く（±2 px）", { mk, want });
  const fwd: V3 = [0, 1, 0];
  const r2 = await call("set_endoscopy_view", { forward: fwd });
  await v.waitForTimeout(500);
  const s2 = await state();
  ok(!r2.isError && s2.forward[1] > 0.5 && Math.abs(s2.arcMm - 40) < 0.02, "set-forward", "向きだけを変えられる（位置はそのまま）", s2.forward);
  await v.screenshot({ path: path.join(OUT, "5-external.png") });
  await call("set_endoscopy_view", { arcMm: j1.previousArcMm, forward: j1.previousForward });
  await v.waitForTimeout(500);
  const s3 = await state();
  ok(Math.abs(s3.arcMm - arc) < 0.02 && dist(s3.forward, st.forward) < 0.01, "restore", "適用前の値で呼ぶと、元の位置と向きに戻る", { s3: s3.forward, st: st.forward });
  const bad = await call("set_endoscopy_view", {});
  ok(bad.isError, "bad-arg", "引数が無ければ断る（負例）", bad.text);

  // 動画の保存中は動かさない
  await v.getByTestId("ve-movie-open").click();
  await v.getByTestId("ve-movie-seconds").fill("20");
  await v.getByTestId("ve-movie-start").click();
  await v.waitForTimeout(400);
  const busy = await call("set_endoscopy_view", { arcMm: 5 });
  await v.getByTestId("ve-movie-cancel").click();
  await v.waitForTimeout(1500);
  await v.getByTestId("ve-movie-close").click();
  ok(busy.isError && /busy/.test(busy.text), "busy", "動画を撮っている間は busy で断る", busy.text);
  ok(Math.abs((await endoAttr(v, "data-arc")) - arc) < 0.1, "busy-unchanged", "断ったあと、位置は元のまま");

  // 最大化している間は、断面は出ていない
  await v.getByTestId("ve-endo-maximize").click();
  await v.waitForTimeout(400);
  ok((await state()).mprPanel === false, "maximized", "内視鏡パネルを最大化している間は mprPanel: false");
  await v.getByTestId("ve-endo-maximize").click();
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const setPrefs = (enabled: boolean, control: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled, includePhi: false, allowAnalysis: false, allowViewerControl: control }));
  setPrefs(true, false);
  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  const texts: string[] = [];
  try {
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 300 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "virtual-endo-check");
    await mcp.init().catch((e) => { console.log(`  mcp stderr: ${mcp?.stderr.slice(0, 600)}`); throw e; });
    const main = d.page;
    const dir = path.join(OUT, "phantom");
    gen(dir);
    await resetDb(d.ports.http);
    await main.evaluate("localStorage.setItem('graphy.update.skipVersion', '9.9.9'); localStorage.setItem('graphy.locale','ja'); localStorage.removeItem('graphy-virtualendo-wall-color')");
    await main.reload({ waitUntil: "domcontentloaded" });
    const imp = await importPaths(d.ports.http, [dir]);
    ok(imp.imported === N && imp.failed === 0, "import", `合成 CT ${N} 枚を取り込めた`, imp);
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
    await selectFirstStudy(main, createStepRecorder());

    const closed0 = await mcp.call("get_endoscopy_state", {});
    texts.push(closed0.text);
    console.log(`  （参考）窓が無いときの応答: ${closed0.text.slice(0, 120)}`);

    const v = await d.waitForNewPage(async () => {
      await main.getByTestId("mainscreen-menu-image").click();
      await main.getByTestId("menu-item-virtualendo").click();
    }, (u) => u.includes("#virtualendo"));
    v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
    const logs: string[] = [];
    v.on("console", (m) => logs.push(m.text()));
    await ready(v);
    console.log("\n[外部 AI クライアント: 経路の前]");
    const before = await mcp.call("get_endoscopy_state", {});
    texts.push(before.text);
    ok(!before.isError && (JSON.parse(before.text) as EndoState).active === false && closed0.text !== before.text, "routed", "3D ビューアを開いていなくても、この窓が答える（経路の前は active: false。窓が無いときの応答とは違う）", { before: before.text, closed0: closed0.text });
    const ax = await boxOf(v, "ve-mpr-axial");
    for (const t of TA) await place(v, ax, toWorld(C, A(t)));
    await v.waitForTimeout(800);

    console.log("\n[再生中の断面の描き直し]");
    await playback(v, logs);
    console.log("\n[描き方]");
    await surface(v);
    console.log("\n[外部 AI クライアント]");
    await external(v, mcp, setPrefs, texts);

    await v.close();
    await main.waitForTimeout(800);
    const closed = await mcp.call("get_endoscopy_state", {});
    texts.push(closed.text);
    ok(closed.text === closed0.text, "closed", "窓を閉じると、この窓へは届かない（開く前と同じ応答）", closed.text);
    setPrefs(false, false);
    const off = await mcp.call("get_endoscopy_state", {});
    ok(off.isError, "mcp-off", "外部 AI クライアントの設定をオフにすると呼べない（負例）", off.text);
    const all = texts.join("\n");
    ok(texts.length > 10 && !all.includes(PID) && !/PHANTOM/i.test(all) && !/1\.2\.\d+\.\d+/.test(all), "no-phi", `${texts.length} 件の応答に、患者の ID・氏名・UID が無い`);
  } finally {
    mcp?.close();
    await d.stop().catch(() => undefined);
  }
  const n = (s: Res["status"]) => items.filter((x) => x.status === s).length;
  console.log(`\n${n("合格")} 合格 / ${n("失敗")} 失敗 / ${n("未達")} 未達`);
  exitWithSummary({ name: "VirtualEndoDisplay", passed: n("合格"), failures: items.filter((x) => x.status === "失敗").map((x) => x.id), unreached: items.filter((x) => x.status === "未達").map((x) => x.id) });
}

main().catch((e) => exitWithGeomError("VirtualEndoDisplay", e));
