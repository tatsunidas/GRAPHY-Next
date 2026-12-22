/*
 * 仮想内視鏡ウィンドウ: 複数の経路・表示の切り替え・壁の色・動画の保存、の実アプリ検査（Electron・実マウス・実キーボード）。
 *
 * 実行:  cd automator && GRAPHY_FFMPEG=<ffmpeg> GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 1500 npx tsx src/spike/virtualEndoMultiPathCheck.ts [noffmpeg]
 *   noffmpeg: GRAPHY_FFMPEG に実在しないパスを渡して起動し、ffmpeg が無いときの案内と PNG の ZIP の保存だけを見る。
 *
 * 2 本の空気の管（A: 曲がった管、B: 離れた所のゆるく曲がった管）の合成 CT。管の中心の曲線は式で決める。
 *  - 経路 1 を A に、［新しい経路］で経路 2 を B に引く → 内視鏡は選択中の経路の上（式の曲線 ±1.5 mm）
 *  - 断面には両方が描かれ、色は経路ごと（画面の画素の色で確かめる）
 *  - 断面でほかの経路の点をクリック・一覧の行をクリックすると、選択中が替わる。位置（mm）は経路ごとに覚える
 *  - 表示のチェックを外すと断面から消え（画素の色）、クリックしても選択中にならない（負例）
 *  - 名前の変更・複製・削除（点のある経路は確かめる。取り消しで残る）
 *  - 壁の色: グレーでは内視鏡の絵に色みが無く、色を選ぶとその色みになる
 *  - 動画: コマ数・大きさが設定どおり、最初と最後のコマが違う絵、位置が元へ戻る、中止では何も書かれない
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
import { N, at, axialTo, boxOf, count, dist, endoAttr, expectAt, position, ready, rgbs, rotation, rows, toWorld, type Box, type Case, type V3 } from "./virtualEndoShared.js";

const NO_FFMPEG = process.argv[2] === "noffmpeg";
const OUT = path.join(AUTOMATOR_ROOT, ".results", NO_FFMPEG ? "virtual-endo-multi-noffmpeg" : "virtual-endo-multi");
const RADIUS = 5;
const A = (t: number): V3 => [-30 + 60 * t, 14 * Math.sin(2 * Math.PI * t), 14 * Math.sin(Math.PI * t) - 7];
const B = (t: number): V3 => [-28 + 56 * t, -32 + 5 * Math.sin(Math.PI * t), 26 + 6 * t];
const dense = (f: (t: number) => V3) => Array.from({ length: 1201 }, (_, i) => f(i / 1200));
const DA = dense(A);
const DB = dense(B);
const lengthOf = (d: V3[]) => d.reduce((s, p, i) => (i === 0 ? 0 : s + dist(p, d[i - 1])), 0);
const C: Case = { name: "two-tubes", extra: [], rot: rotation(0, 0), shift: [10, -20, 30] };
const off = (d: V3[], w: V3) => Math.min(...d.map((p) => dist(toWorld(C, p), w)));
const TA = Array.from({ length: 9 }, (_, i) => i / 8);
const TB = Array.from({ length: 5 }, (_, i) => i / 4);

interface Res { id: string; status: "合格" | "失敗" | "未達"; label: string }
const items: Res[] = [];
function ok(cond: boolean, id: string, label: string, detail?: unknown): void {
  items.push({ id, status: cond ? "合格" : "失敗", label });
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond || detail === undefined ? "" : ` — 実測 ${JSON.stringify(detail)}`}`);
}
function pending(id: string, label: string): void {
  items.push({ id, status: "未達", label });
  console.log(`  [未達] ${label}`);
}

function gen(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
  const spheres = [A, B].flatMap((f) => Array.from({ length: 241 }, (_, i) => ({ c: f(i / 240), r: RADIUS, v: -1000 })));
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", String(N), "--bg", "40", "--shift", C.shift.join(","), "--patient-id", "PH-VEM"], { stdio: "inherit" });
}

async function place(v: Page, ax: Box, w: V3): Promise<void> {
  await axialTo(v, ax, w[2]);
  const e = expectAt(C, "axial", ax, w);
  await v.mouse.dblclick(e.x, e.y);
  await v.waitForTimeout(350);
}
interface Row { id: string; active: boolean; visible: boolean; color: string; n: number; name: string }
async function pathRows(v: Page): Promise<Row[]> {
  return (await v.evaluate(`[...document.querySelectorAll('[data-testid^="ve-paths-row-"]')].map(function(r, i){ var nm = document.querySelector('[data-testid="ve-paths-name-' + i + '"]'); return { id: r.dataset.id, active: r.dataset.active === "1", visible: r.dataset.visible === "1", color: r.dataset.color, n: Number(r.dataset.n), name: nm ? nm.textContent : "" }; })`)) as Row[];
}
const hexRgb = (h: string): V3 => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const near = (a: number[], b: number[], tol: number) => a.every((x, i) => Math.abs(x - b[i]) <= tol);
/** 色みが同じか（明るさで割った比で比べる。選択中でない経路は薄く描くので、明るさは違ってよい）。 */
const sameHue = (a: number[], hex: string, tol = 0.12) => {
  const b = hexRgb(hex);
  const ma = Math.max(...a, 1);
  const mb = Math.max(...b, 1);
  return ma > 90 && a.every((x, i) => Math.abs(x / ma - b[i] / mb) <= tol);
};
const endoPath = async (v: Page) => v.getByTestId("ve-endo-pane").getAttribute("data-path");
/** 内視鏡の絵の格子点の色。 */
async function endoColors(v: Page): Promise<[number, number, number][]> {
  const vb = await boxOf(v, "ve-endo-view");
  const grid: { x: number; y: number }[] = [];
  for (let i = 2; i < 11; i++) for (let j = 2; j < 7; j++) grid.push({ x: vb.x + (vb.width * i) / 12, y: vb.y + (vb.height * j) / 8 });
  return rgbs(v, grid);
}
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

/** PNG・ZIP を読む（ページの中で）。 */
async function pngInfo(v: Page, file: string): Promise<{ w: number; h: number; mean: number; data: number[] }> {
  const b64 = fs.readFileSync(file).toString("base64");
  return (await v.evaluate(async (b64) => {
    const bin = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
    const cv = document.createElement("canvas");
    cv.width = 64;
    cv.height = 64;
    const ctx = cv.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0, 64, 64);
    const d = ctx.getImageData(0, 0, 64, 64).data;
    const data: number[] = [];
    for (let i = 0; i < d.length; i += 4) data.push((d[i] + d[i + 1] + d[i + 2]) / 3);
    return { w: bmp.width, h: bmp.height, mean: data.reduce((s, x) => s + x, 0) / data.length, data };
  }, b64)) as { w: number; h: number; mean: number; data: number[] };
}

async function paths(v: Page): Promise<void> {
  const ax = await boxOf(v, "ve-mpr-axial");
  const WA = TA.map((t) => toWorld(C, A(t)));
  const WB = TB.map((t) => toWorld(C, B(t)));
  let r = await pathRows(v);
  ok(r.length === 1 && r[0].active && r[0].n === 0 && r[0].name === "経路 1", "initial", "最初は、空の「経路 1」が 1 本で、選択中", r);

  for (const w of WA) await place(v, ax, w);
  await v.waitForTimeout(600);
  r = await pathRows(v);
  ok(r[0].n === WA.length && (await endoAttr(v, "data-active")) === 1 && (await endoPath(v)) === r[0].id, "path1", `経路 1 に ${WA.length} 点を置き、内視鏡が経路 1 で始まる`, r);
  /** 置いた点の実際の患者座標（断面の位置に乗っている。式の高さとは半スライスまでずれる）。 */
  const PA = await rows(v);
  const lenA = await endoAttr(v, "data-length");
  ok(Math.abs(lenA / lengthOf(DA) - 1) < 0.04, "path1-length", `経路 1 の長さが、管 A の式の長さ（${lengthOf(DA).toFixed(1)} mm）と一致（±4%）`, lenA);

  await v.getByTestId("ve-paths-add").click();
  await v.waitForTimeout(600);
  r = await pathRows(v);
  ok(r.length === 2 && r[1].active && r[1].n === 0 && (await count(v)) === 0 && (await endoAttr(v, "data-active")) === 0 && r[1].color !== r[0].color, "add", "［新しい経路］で、空の経路 2 が選択中になる（色は別。内視鏡は、点を置くまで止まる）", r);
  ok((await v.getByTestId("ve-path-other-axial").count()) === 1 && (await v.getByTestId("ve-path-axial").count()) === 1, "other-drawn", "経路 1 は、ほかの経路として断面に残っている");
  // 経路 1 の終点の上でダブルクリック → 経路 1 が選択中になるのではなく、経路 2 に点が入る（分岐の起点を重ねて置ける）
  await place(v, ax, PA[PA.length - 1]);
  await v.waitForTimeout(900);
  r = await pathRows(v);
  const branch = await rows(v);
  ok(r[1].active && r[1].n === 1 && r[0].n === WA.length && dist(branch[0], PA[PA.length - 1]) < 0.5, "branch-start", "ほかの経路の点の上のダブルクリックは、選択中を替えずに、選択中の経路へ点を足す", { r, branch });
  await v.keyboard.press("Control+z");
  await v.waitForTimeout(400);
  for (const w of WB) await place(v, ax, w);
  await v.waitForTimeout(800);
  r = await pathRows(v);
  ok(r[0].n === WA.length && r[1].n === WB.length && (await endoPath(v)) === r[1].id, "path2", `経路 2 に ${WB.length} 点を置いた（経路 1 の点は変わらない）。内視鏡は経路 2`, r);
  const PB = await rows(v);
  ok(Math.max(...PA.map((p, i) => dist(p, WA[i])), ...PB.map((p, i) => dist(p, WB[i]))) <= 0.8, "coords", "置いた点の患者座標が、式の位置と一致（±0.8 mm）", { PA, PB });
  const lenB = await endoAttr(v, "data-length");
  ok(Math.abs(lenB / lengthOf(DB) - 1) < 0.04, "path2-length", `経路 2 の長さが、管 B の式の長さ（${lengthOf(DB).toFixed(1)} mm）と一致（±4%）`, lenB);
  await v.getByTestId("ve-endo-slider").fill("500");
  await v.waitForTimeout(700);
  const pB = await position(v);
  ok(off(DB, pB) < 1.5 && off(DA, pB) > 15, "endo-on-b", "内視鏡の位置は、管 B の式の曲線の上（±1.5 mm）で、管 A からは離れている", { offB: off(DB, pB), offA: off(DA, pB) });
  await v.getByTestId("ve-endo-last").click();
  await v.waitForTimeout(500);
  const endB = await endoAttr(v, "data-arc");

  // 色: 断面の点の画素が、経路ごとの色
  const colorAt = async (w: V3): Promise<[number, number, number]> => {
    await axialTo(v, ax, w[2]);
    const e = expectAt(C, "axial", ax, w);
    return (await rgbs(v, [{ x: e.x + 1.5, y: e.y + 1.5 }]))[0];
  };
  await v.getByTestId("ve-follow-check").uncheck();
  const cA = await colorAt(PA[2]);
  const cB = await colorAt(PB[2]);
  ok(sameHue(cA, r[0].color) && near(cB, hexRgb(r[1].color), 45) && !sameHue(cA, r[1].color) && !sameHue(cB, r[0].color), "colors", `断面の点の色が経路ごと（経路 1 ${r[0].color}、経路 2 ${r[1].color}）`, { cA, cB });
  await v.screenshot({ path: path.join(OUT, "1-two-paths.png") });

  // 断面で経路 1 の点をクリック → 経路 1 が選択中。内視鏡は管 A の上、位置は始点（経路 1 は動かしていない）
  await axialTo(v, ax, PA[2][2]);
  const eA = expectAt(C, "axial", ax, PA[2]);
  const cross0 = await position(v);
  await v.mouse.click(eA.x, eA.y);
  await v.waitForTimeout(800);
  r = await pathRows(v);
  const pA = (await at(v, "ve-endo-marker-axial", "axial"));
  ok(r[0].active && (await endoPath(v)) === r[0].id && (await endoAttr(v, "data-arc")) < 0.01 && dist(await position(v), cross0) < 0.01, "activate-click", "断面で経路 1 の点をクリックすると、経路 1 が選択中になる（十字線は動かない。経路 1 の位置は始点のまま）", { r, arc: await endoAttr(v, "data-arc"), pA });
  await v.getByTestId("ve-endo-slider").fill("500");
  await v.waitForTimeout(600);
  await v.getByTestId("ve-follow-check").check();
  await v.getByTestId("ve-endo-slider").fill("400");
  await v.waitForTimeout(700);
  const pOnA = await position(v);
  ok(off(DA, pOnA) < 1.5, "endo-on-a", "内視鏡の位置は、管 A の式の曲線の上（±1.5 mm）", off(DA, pOnA));
  const arcA = await endoAttr(v, "data-arc");
  await v.getByTestId("ve-paths-row-1").click();
  await v.waitForTimeout(800);
  ok((await pathRows(v))[1].active && Math.abs((await endoAttr(v, "data-arc")) - endB) < 0.5, "arc-memory", "一覧の行で経路 2 へ戻すと、経路 2 の前の位置（終点）から続く", { arc: await endoAttr(v, "data-arc"), endB });
  await v.getByTestId("ve-paths-row-0").click();
  await v.waitForTimeout(800);
  ok(Math.abs((await endoAttr(v, "data-arc")) - arcA) < 0.5, "arc-memory-a", "経路 1 へ戻すと、経路 1 の前の位置から続く", { arc: await endoAttr(v, "data-arc"), arcA });

  // 非表示: 経路 2 を隠す → 断面から消える。クリックしても選択中にならない
  await v.getByTestId("ve-follow-check").uncheck();
  await v.getByTestId("ve-paths-visible-1").uncheck();
  await v.waitForTimeout(400);
  const cHidden = await colorAt(PB[2]);
  ok((await v.getByTestId("ve-path-other-axial").count()) === 0 && !sameHue(cHidden, r[1].color), "hide", "表示のチェックを外すと、経路 2 は断面から消える（画素の色も経路の色でない）", cHidden);
  const eB = expectAt(C, "axial", ax, PB[2]);
  await v.mouse.click(eB.x, eB.y);
  await v.waitForTimeout(600);
  ok((await pathRows(v))[0].active, "hide-no-grab", "非表示の経路の点をクリックしても、選択中にならない（負例）", await pathRows(v));
  await v.mouse.click(ax.x + ax.width * 0.3, ax.y + ax.height * 0.85); // 十字線を点の上からどける（色を読むため。経路も内視鏡の印も無い所）
  await v.getByTestId("ve-paths-visible-1").check();
  await v.waitForTimeout(400);
  const cShown = await colorAt(PB[2]);
  await v.screenshot({ path: path.join(OUT, "2-shown-again.png") });
  ok((await v.getByTestId("ve-path-other-axial").count()) === 1 && sameHue(cShown, r[1].color), "show", "チェックを戻すと、経路 2 が断面に戻る", { cShown, pos: await position(v), want: PB[2], pts: await v.evaluate(`[...document.querySelectorAll('[data-testid="ve-path-other-point-axial"]')].map(function(c){ return [c.dataset.near, c.dataset.x, c.dataset.y].join("/"); })`), ax, e: expectAt(C, "axial", ax, PB[2]) });
  // 選択中の経路 1 を隠す → 断面から消えるが内視鏡は続く。点を足すと表示に戻る。Ctrl+Z で点が戻る
  await v.getByTestId("ve-paths-visible-0").uncheck();
  await v.waitForTimeout(400);
  ok((await v.getByTestId("ve-path-axial").count()) === 0 && (await endoAttr(v, "data-active")) === 1, "hide-active", "選択中の経路を隠しても、内視鏡は続く");
  await v.screenshot({ path: path.join(OUT, "2-hidden-active.png") });
  await axialTo(v, ax, WA[8][2] + 3);
  const eX = expectAt(C, "axial", ax, [WA[8][0] + 3, WA[8][1], WA[8][2] + 3]);
  await v.mouse.dblclick(eX.x, eX.y);
  await v.waitForTimeout(600);
  r = await pathRows(v);
  ok(r[0].visible && r[0].n === WA.length + 1 && (await v.getByTestId("ve-path-axial").count()) === 1, "add-shows", "非表示の選択中の経路へ点を足すと、表示に戻る", r);
  await v.keyboard.press("Control+z");
  await v.waitForTimeout(500);
  r = await pathRows(v);
  ok(r[0].n === WA.length && r[1].n === WB.length, "undo-per-path", "Ctrl+Z は、選択中の経路の点だけを戻す", r);

  // 名前・複製・削除
  await v.getByTestId("ve-paths-rename-0").click();
  await v.getByTestId("ve-paths-name-input-0").fill("気管");
  await v.keyboard.press("Enter");
  await v.waitForTimeout(300);
  ok((await pathRows(v))[0].name === "気管" && (await pathRows(v))[0].n === WA.length, "rename", "名前を変えられる（Enter で確定。点は消えない）", await pathRows(v));
  await v.getByTestId("ve-paths-dup-1").click();
  await v.waitForTimeout(700);
  r = await pathRows(v);
  ok(r.length === 3 && r[2].active && r[2].n === WB.length && r[2].name === "経路 3", "duplicate", "複製すると、同じ点の経路 3 ができて選択中になる", r);
  await v.getByTestId("ve-paths-del-2").click();
  await v.waitForTimeout(300);
  const confirmText = (await v.getByTestId("ve-paths-confirm").textContent()) ?? "";
  ok(confirmText.includes("経路 3") && confirmText.includes(`${WB.length} 点`), "delete-confirm", "点のある経路の削除は、名前と点数を示して確かめる", confirmText);
  await v.screenshot({ path: path.join(OUT, "3-delete-confirm.png") });
  await v.getByTestId("ve-paths-confirm-cancel").click();
  ok((await pathRows(v)).length === 3, "delete-cancel", "取り消しでは消えない（負例）");
  await v.getByTestId("ve-paths-del-2").click();
  await v.getByTestId("ve-paths-confirm-ok").click();
  await v.waitForTimeout(700);
  r = await pathRows(v);
  ok(r.length === 2 && r[1].active && r[0].name === "気管", "delete", "削除すると 2 本に戻り、隣の経路が選択中になる", r);
}

async function wall(v: Page): Promise<void> {
  await v.getByTestId("ve-paths-row-0").click();
  await v.getByTestId("ve-endo-slider").fill("450");
  await v.waitForTimeout(1200);
  const sat = (c: [number, number, number][]) => median(c.filter((p) => p[0] > 60).map((p) => Math.max(...p) - Math.min(...p)));
  const g = await endoColors(v);
  ok((await v.getByTestId("ve-endo-pane").getAttribute("data-wall")) === "gray" && g.filter((p) => p[0] > 60).length > 20 && sat(g) <= 6, "wall-gray", "既定（グレー）では、内視鏡の壁に色みが無い（対照）", { lit: g.filter((p) => p[0] > 60).length, sat: sat(g) });
  await v.getByTestId("ve-wall-color").selectOption("mucosa");
  await v.waitForTimeout(1200);
  const m = (await endoColors(v)).filter((p) => p[0] > 80);
  const gr = median(m.map((p) => p[1] / p[0]));
  const br = median(m.map((p) => p[2] / p[0]));
  ok((await v.getByTestId("ve-endo-pane").getAttribute("data-wall")) === "#f0a59a" && m.length > 20 && Math.abs(gr - 0xa5 / 0xf0) < 0.08 && Math.abs(br - 0x9a / 0xf0) < 0.08, "wall-mucosa", "［粘膜］を選ぶと、壁の色みがその色（#f0a59a の比）になる", { n: m.length, gr, br, want: [0xa5 / 0xf0, 0x9a / 0xf0] });
  await v.screenshot({ path: path.join(OUT, "4-wall-mucosa.png") });
  await v.getByTestId("ve-wall-color").selectOption("blue");
  await v.waitForTimeout(1200);
  const b = (await endoColors(v)).filter((p) => p[2] > 80);
  ok(b.length > 20 && median(b.map((p) => p[0] / p[2])) < 0.7, "wall-blue", "［青］を選ぶと、青みの壁になる", { n: b.length, rb: median(b.map((p) => p[0] / p[2])) });
  await v.getByTestId("ve-wall-color").selectOption("mucosa");
  await v.waitForTimeout(800);
}

async function movie(v: Page, d: DesktopDriver): Promise<void> {
  const ffmpeg = process.env.GRAPHY_FFMPEG;
  const mp4 = path.join(OUT, "fly.mp4");
  const canceled = path.join(OUT, "canceled.mp4");
  const zip = path.join(OUT, "frames.zip");
  for (const f of [mp4, canceled, zip]) fs.rmSync(f, { force: true });
  await d.app.evaluate(({ dialog }, p0) => {
    (globalThis as unknown as { __savePath: string }).__savePath = p0;
    (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: (globalThis as unknown as { __savePath: string }).__savePath });
  }, mp4);
  const setSave = (p0: string) => d.app.evaluate((_e, p1) => { (globalThis as unknown as { __savePath: string }).__savePath = p1; }, p0);
  const result = () => v.getByTestId("ve-movie-dialog").getAttribute("data-result");
  const waitResult = async () => {
    for (let i = 0; i < 1200 && !(await result()); i++) await v.waitForTimeout(100);
    return result();
  };
  await v.getByTestId("ve-endo-slider").fill("300");
  await v.waitForTimeout(500);
  const arc0 = await endoAttr(v, "data-arc");
  const view = await boxOf(v, "ve-endo-view");
  await v.getByTestId("ve-movie-open").click();
  await v.getByTestId("ve-movie-seconds").fill("2");
  await v.getByTestId("ve-movie-fps").fill("10");
  ok((await v.getByTestId("ve-movie-frames").getAttribute("data-n")) === "20", "movie-frames", "長さ 2 秒・毎秒 10 コマで、コマ数は 20");

  if (NO_FFMPEG) {
    await v.getByTestId("ve-movie-start").click();
    const res = await waitResult();
    const msg = (await v.getByTestId("ve-movie-message").textContent()) ?? "";
    ok(res === "needs-ffmpeg" && msg.includes("ffmpeg") && !fs.existsSync(mp4), "movie-noffmpeg", "ffmpeg が無いと、その旨の案内が出て、MP4 は書かれない", { res, msg });
    await v.screenshot({ path: path.join(OUT, "5-needs-ffmpeg.png") });
    await setSave(zip);
    await v.getByTestId("ve-movie-save-zip").click();
    for (let i = 0; i < 100 && !fs.existsSync(zip); i++) await v.waitForTimeout(100);
    const names = fs.existsSync(zip) ? (fs.readFileSync(zip).toString("latin1").match(/f-\d{5}\.png/g) ?? []) : [];
    ok(new Set(names).size === 20, "movie-zip", "撮ったコマ（20 枚の連番 PNG）を ZIP で保存できる", new Set(names).size);
    ok(Math.abs((await endoAttr(v, "data-arc")) - arc0) < 0.1, "movie-noffmpeg-restore", "失敗しても、内視鏡は元の位置へ戻る");
    await v.getByTestId("ve-movie-close").click();
    return;
  }
  if (!ffmpeg || !fs.existsSync(ffmpeg)) {
    pending("movie", "動画: 環境変数 GRAPHY_FFMPEG（ffmpeg の実行ファイル）が無いので、実アプリでの保存は走らせていない");
    await v.getByTestId("ve-movie-close").click();
    return;
  }
  await v.getByTestId("ve-movie-start").click();
  const res = await waitResult();
  for (let i = 0; i < 100 && !fs.existsSync(mp4); i++) await v.waitForTimeout(100);
  ok(res === "ok" && fs.existsSync(mp4) && fs.statSync(mp4).size > 2000, "movie-saved", "動画（MP4）が保存された", { res, size: fs.existsSync(mp4) ? fs.statSync(mp4).size : null });
  await v.screenshot({ path: path.join(OUT, "5-movie-done.png") });
  ok(Math.abs((await endoAttr(v, "data-arc")) - arc0) < 0.1, "movie-restore", "撮り終えると、内視鏡は元の位置へ戻る", { arc: await endoAttr(v, "data-arc"), arc0 });
  if (fs.existsSync(mp4)) {
    const framesDir = path.join(OUT, "mp4-frames");
    fs.rmSync(framesDir, { recursive: true, force: true });
    fs.mkdirSync(framesDir, { recursive: true });
    execFileSync(ffmpeg, ["-v", "error", "-i", mp4, "-vsync", "0", path.join(framesDir, "%03d.png")]);
    const files = fs.readdirSync(framesDir).sort();
    ok(files.length === 20, "movie-count", "MP4 のコマ数は 20", files.length);
    const first = await pngInfo(v, path.join(framesDir, files[0]));
    const last = await pngInfo(v, path.join(framesDir, files[files.length - 1]));
    const dpr = (await v.evaluate("window.devicePixelRatio")) as number;
    ok(Math.abs(first.w - view.width * dpr) <= 2 && Math.abs(first.h - view.height * dpr) <= 2, "movie-size", `コマの大きさは、内視鏡パネルの大きさ（${Math.round(view.width * dpr)}×${Math.round(view.height * dpr)}）`, { w: first.w, h: first.h });
    const diff = first.data.reduce((s, x, i) => s + Math.abs(x - last.data[i]), 0) / first.data.length;
    ok(first.mean > 25 && last.mean > 25 && diff > 6, "movie-differs", "最初と最後のコマは、どちらも壁が写っていて、違う絵（進んでいる）", { firstMean: first.mean, lastMean: last.mean, diff });
    fs.copyFileSync(path.join(framesDir, files[0]), path.join(OUT, "6-movie-first.png"));
    fs.copyFileSync(path.join(framesDir, files[files.length - 1]), path.join(OUT, "6-movie-last.png"));
  }
  // 中止
  await setSave(canceled);
  await v.getByTestId("ve-movie-seconds").fill("20");
  await v.getByTestId("ve-movie-fps").fill("30");
  await v.getByTestId("ve-movie-start").click();
  await v.getByTestId("ve-movie-cancel").click();
  const res2 = await waitResult();
  await v.waitForTimeout(1500);
  ok(res2 === "canceled" && !fs.existsSync(canceled), "movie-cancel", "撮影中に［中止］を押すと、何も書かれない", { res2 });
  ok(Math.abs((await endoAttr(v, "data-arc")) - arc0) < 0.1, "movie-cancel-restore", "中止しても、内視鏡は元の位置へ戻る");
  await v.getByTestId("ve-movie-close").click();
  ok((await v.getByTestId("ve-movie-dialog").count()) === 0, "movie-close", "［閉じる］でダイアログが閉じる");
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const d = new DesktopDriver();
  await d.start();
  try {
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
    const v = await d.waitForNewPage(async () => {
      await main.getByTestId("mainscreen-menu-image").click();
      await main.getByTestId("menu-item-virtualendo").click();
    }, (u) => u.includes("#virtualendo"));
    v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
    await ready(v);
    if (NO_FFMPEG) {
      const ax = await boxOf(v, "ve-mpr-axial");
      for (const t of TA) await place(v, ax, toWorld(C, A(t)));
      await v.waitForTimeout(800);
    } else {
      console.log("\n[経路]");
      await paths(v);
      console.log("\n[壁の色]");
      await wall(v);
    }
    console.log("\n[動画]");
    await movie(v, d);
    await v.close();
  } finally {
    await d.stop().catch(() => undefined);
  }
  const n = (s: Res["status"]) => items.filter((x) => x.status === s).length;
  console.log(`\n${n("合格")} 合格 / ${n("失敗")} 失敗 / ${n("未達")} 未達`);
  exitWithSummary({ name: "VirtualEndoMultiPath", passed: n("合格"), failures: items.filter((x) => x.status === "失敗").map((x) => x.id), unreached: items.filter((x) => x.status === "未達").map((x) => x.id) });
}

main().catch((e) => exitWithGeomError("VirtualEndoMultiPath", e));
