/*
 * LUT の詳細設定（Advanced）を、CT 以外のモダリティの実データで測るスパイク（GN-LUT-036）。
 *
 * まず**現状を測る**（修正はしない）。期待は pydicom の**生のバイト**（BitsStored の宣言で切り捨てない）× slope + intercept から導く。
 * 合格・失敗・未達に分けて数え、期待をこちらで決められないもの（RGB・単一フレームの扱いなど）は「観察」として挙動を書き出す。
 *
 * 実行（専用ポート。表示の無い環境では xvfb-run を付ける）:
 *   cd automator
 *   GRAPHY_LUT_SAMPLES=~/graphy-demo-samples \
 *   GRAPHY_AUTOMATOR_HTTP_PORT=18390 GRAPHY_AUTOMATOR_SCP_PORT=18391 GRAPHY_AUTOMATOR_VITE_PORT=18393 \
 *     xvfb-run -a -s "-screen 0 1920x1200x24" timeout 900 npx tsx src/spike/lutModalityCheck.ts [ケース名...]
 *
 * データはリポジトリに入れない（利用許諾のあるデータ＝ADNI・LGG を含む。ローカル専用。CI では動かさない）。
 * 画素・患者情報は出力しない（範囲・単位・モダリティなどの性質と、画面の統計だけ）。
 * 画面の明るさは、詳細設定のダイアログ（画像に重なる）を**閉じて**測る（開いたままだと、画素の位置にダイアログの背景（≈30）を拾う）。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "lut-modality");
const SAMPLES = (process.env.GRAPHY_LUT_SAMPLES ?? path.join(os.homedir(), "graphy-demo-samples")).replace(/^~/, os.homedir());
const failures: string[] = [];
const unreached: string[] = [];
const observed: string[] = [];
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
function observe(label: string, v: unknown): void {
  const line = `${label}: ${typeof v === "string" ? v : JSON.stringify(v)}`;
  console.log(`  [観察] ${line}`);
  observed.push(line);
}

interface Case {
  name: string;
  src: string; // SAMPLES からの相対
  modality: string;
  n: number;
  seriesContains?: string;
  unitRe: RegExp | null; // 期待する単位（null = 単位なし＝空）
  threeD: boolean;
  colorImage?: boolean; // RGB（LUT が効くかを観察する）
  synth?: "m1" | "neg" | "bits"; // 実データが無い条件の合成（画素 = 列の式。左右の明るさの向きを測る）
  cross?: boolean; // 保存した LUT を各モダリティへ適用する（runCrossCase。ケース名 CROSS の 1 本だけ）
  suv?: boolean; // PT を SUV 校正してから測る（runSuvCase）
  observeOnly?: boolean; // 4D など、期待をこちらで決められない（範囲・画面の判定を観察に回す）
}
const CASES: Case[] = [
  { name: "CT", src: "../graphy-workspace/GRAPHY-Next/automator/fixtures/ct-basic", modality: "CT", n: 24, unitRe: /HU/, threeD: true },
  { name: "CROSS", src: "", modality: "", n: 0, unitRe: null, threeD: false, cross: true },
  { name: "PT-SUV", src: "PSMA_0198cdca94fbb95f", modality: "PT", n: 24, unitRe: /suv/i, threeD: true, suv: true },
  { name: "PT", src: "PSMA_0198cdca94fbb95f", modality: "PT", n: 24, unitRe: /bq|suv/i, threeD: true },
  { name: "MR12", src: "013_S_7097_DO NOT USE_LISENCE LIMITED", modality: "MR", n: 24, seriesContains: "3D FLAIR", unitRe: null, threeD: true },
  // 4D（時間 × スライス）: 5D（Z・C・T）の扱いで、範囲の「現在のスライス／シリーズ全体」がどうなるかを観察する（期待は決めない）
  { name: "MR4D", src: "013_S_7097_DO NOT USE_LISENCE LIMITED", modality: "MR", n: 24, seriesContains: "rsfMRI", unitRe: null, threeD: false, observeOnly: true },
  { name: "MR16", src: "LGG-104_DO NOT USE_ControlledAccess", modality: "MR", n: 24, unitRe: null, threeD: true },
  { name: "DX", src: "../graphy-workspace/GRAPHY-Next/automator/fixtures/cxr-dx", modality: "DX", n: 1, unitRe: null, threeD: false },
  { name: "MG", src: "MG_CC_L_LEE_IR87a.dcm", modality: "MG", n: 1, unitRe: null, threeD: false },
  { name: "XA", src: "XA_LEE_IR87a.dcm", modality: "XA", n: 1, unitRe: null, threeD: false },
  // 合成（実データが無い条件）。式は lutModalitySynth.py の先頭に書いてある
  { name: "SYN-MONO1", src: "", synth: "m1", modality: "CR", n: 1, unitRe: null, threeD: false },
  { name: "SYN-NEG", src: "", synth: "neg", modality: "MR", n: 8, unitRe: null, threeD: true },
  { name: "SYN-BITS", src: "", synth: "bits", modality: "MR", n: 8, unitRe: null, threeD: true },
  { name: "US", src: "US_LEE_IR6.dcm", modality: "US", n: 1, unitRe: null, threeD: false, colorImage: true },
];

const raf = (p: Page) => p.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
interface VpProps {
  colormapName: string | null;
  windowLevel: { center: number; width: number } | null;
}
const readProps = (p: Page) =>
  p.evaluate(() => (window as unknown as { __graphyDebug: { getViewportProperties(): VpProps[] } }).__graphyDebug.getViewportProperties());

/** エディタ上部の「… lo … hi unit」を読む。 */
async function readRangeUnit(p: Page): Promise<{ lo: number; hi: number; unit: string; text: string }> {
  const text = (await p.getByTestId("lut-editor").innerText()).split("\n")[0];
  const m = /(-?[0-9.]+)\s*…\s*(-?[0-9.]+)\s*(\S*)/.exec(text);
  if (!m) throw new Error(`範囲を読めない: ${text}`);
  return { lo: Number(m[1]), hi: Number(m[2]), unit: m[3] ?? "", text };
}

/** ビューポート（cornerstone の canvas）の画面の統計: 平均の明るさ・色付きの割合・明るい画素の割合。 */
async function viewportStats(p: Page, dims: { cols: number; rows: number }): Promise<{ mean: number; colored: number; bright: number; w: number; h: number; grid: number[] } | null> {
  // 画像の範囲だけを測る（ビューポートの背景＝黒は含めない）。画素 (0,0)〜(cols,rows) を画面の位置へ引く
  const rect = await p.evaluate((d) => {
    const cv = document.querySelector("canvas.cornerstone-canvas") as HTMLCanvasElement | null;
    const g = (window as unknown as { __graphyDebug: { imagePixelsToCanvasFraction(p: [number, number][]): { fx: number; fy: number }[] | null } }).__graphyDebug;
    const fr = g.imagePixelsToCanvasFraction([[1, 1], [d.cols - 2, d.rows - 2]]);
    if (!cv || !fr) return null;
    const r = cv.getBoundingClientRect();
    const x0 = Math.max(0, Math.min(fr[0].fx, fr[1].fx)), x1 = Math.min(1, Math.max(fr[0].fx, fr[1].fx));
    const y0 = Math.max(0, Math.min(fr[0].fy, fr[1].fy)), y1 = Math.min(1, Math.max(fr[0].fy, fr[1].fy));
    return { x: r.x + x0 * r.width, y: r.y + y0 * r.height, width: Math.max(2, (x1 - x0) * r.width), height: Math.max(2, (y1 - y0) * r.height) };
  }, dims);
  if (!rect) return null;
  const buf = await p.screenshot({ clip: rect });
  const expr = `(async () => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = "data:image/png;base64,${buf.toString("base64")}"; });
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, img.width, img.height).data;
    let s = 0, col = 0, br = 0; const n = d.length / 4;
    for (let k = 0; k < d.length; k += 4) { const r = d[k], g = d[k+1], b = d[k+2]; s += (r + g + b) / 3; if (Math.max(r,g,b) - Math.min(r,g,b) > 40) col++; if (Math.max(r,g,b) > 200) br++; }
    const G = 16, grid = [];
    for (let gy = 0; gy < G; gy++) for (let gx = 0; gx < G; gx++) {
      const x0 = Math.floor(gx * img.width / G), x1 = Math.max(x0 + 1, Math.floor((gx + 1) * img.width / G));
      const y0 = Math.floor(gy * img.height / G), y1 = Math.max(y0 + 1, Math.floor((gy + 1) * img.height / G));
      const dd = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data; let t = 0;
      for (let k = 0; k < dd.length; k += 4) t += (dd[k] + dd[k+1] + dd[k+2]) / 3;
      grid.push(t / (dd.length / 4));
    }
    return { mean: s / n, colored: col / n, bright: br / n, w: img.width, h: img.height, grid };
  })()`;
  return (await p.evaluate(expr)) as { mean: number; colored: number; bright: number; w: number; h: number; grid: number[] };
}
const gridDiff = (a: number[], b: number[]): number => a.reduce((t, v, i) => t + Math.abs(v - b[i]), 0) / a.length;
/** 画像の左端・右端の列の、描画された明るさ（R の平均）。左右の向き（MONOCHROME1 の反転が二重にならないか）を見る。 */
async function lrBrightness(p: Page, dims: { cols: number; rows: number }): Promise<{ left: number; right: number } | null> {
  const mid = Math.floor(dims.rows / 2);
  const pts: [number, number][] = [[Math.floor(dims.cols * 0.06), mid], [Math.floor(dims.cols * 0.94), mid]];
  const info = (await p.evaluate((points) => {
    const g = (window as unknown as { __graphyDebug: { imagePixelsToCanvasFraction(p: [number, number][]): { fx: number; fy: number }[] | null } }).__graphyDebug;
    const fr = g.imagePixelsToCanvasFraction(points);
    const cv = document.querySelector("canvas.cornerstone-canvas") as HTMLCanvasElement | null;
    if (!fr || !cv) return null;
    const r = cv.getBoundingClientRect();
    return { fr, rect: { x: r.x, y: r.y, width: r.width, height: r.height } };
  }, pts)) as { fr: { fx: number; fy: number }[]; rect: { x: number; y: number; width: number; height: number } } | null;
  if (!info) return null;
  const buf = await p.screenshot({ clip: info.rect });
  const expr = `(async () => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = "data:image/png;base64,${buf.toString("base64")}"; });
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
    return ${JSON.stringify(info.fr)}.map((f) => { const x = Math.round(f.fx * img.width), y = Math.round(f.fy * img.height); const d = ctx.getImageData(Math.max(0, x - 1), Math.max(0, y - 1), 3, 3).data; let s = 0; for (let k = 0; k < d.length; k += 4) s += d[k]; return s / (d.length / 4); });
  })()`;
  const v = (await p.evaluate(expr)) as number[];
  return { left: v[0], right: v[1] };
}

async function openAdv(p: Page, opener: string): Promise<void> {
  await p.getByTestId(opener).click();
  await p.getByTestId("lut-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await p.getByTestId("lut-tab-advanced").click();
  await p.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
  await p.waitForTimeout(500);
}
async function closeAdv(p: Page): Promise<void> {
  await p.getByTestId("lut-advanced-close").click();
  await p.getByTestId("lut-dialog").waitFor({ state: "hidden", timeout: 5000 });
  await p.waitForTimeout(700);
}
async function setField(p: Page, id: string, v: number): Promise<void> {
  const f = p.getByTestId(`lut-field-${id}`);
  await f.fill(String(v));
  await f.press("Enter");
  await raf(p);
}
async function fitStamp(p: Page, o: { lower: number; upper: number; height: number }): Promise<void> {
  await p.getByTestId("lut-mode-shape").click();
  await p.getByTestId("lut-add-rectangle").click();
  await setField(p, "lower", o.lower);
  await setField(p, "upper", o.upper);
  await setField(p, "height", o.height);
  await p.getByTestId("lut-stamp-apply").click();
  await raf(p);
  await p.getByTestId("lut-mode-curve").click();
}

const tol = (lo: number, hi: number) => Math.max(0.6, (hi - lo) * 0.003); // 画面の数値は nice()（有効桁を丸める）なので、丸めの分を許す

function sampleCase(c: Case): { json: any; dir: string } | null {
  const dir = path.join(OUT_DIR, "samples", c.name);
  fs.rmSync(dir, { recursive: true, force: true });
  let src = path.resolve(SAMPLES, c.src);
  if (c.synth) {
    src = path.join(OUT_DIR, "samples", `${c.name}-src`);
    fs.rmSync(src, { recursive: true, force: true });
    const g = spawnSync("python3", ["-I", path.join(import.meta.dirname, "lutModalitySynth.py"), c.synth, src], { encoding: "utf8" });
    if (g.status !== 0) return null;
  }
  if (!fs.existsSync(src)) return null;
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "lutModalitySamples.py"), src, c.modality, String(c.n), dir, ...(c.seriesContains ? ["--series-contains", c.seriesContains] : [])], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) return null;
  return { json: JSON.parse(r.stdout), dir };
}

/** 画像の画素 [列,行] の描画された明るさ（R、3×3 の平均）。 */
async function pixelBrightness(p: Page, pts: [number, number][]): Promise<number[]> {
  const info = (await p.evaluate((points) => {
    const g = (window as unknown as { __graphyDebug: { imagePixelsToCanvasFraction(p: [number, number][]): { fx: number; fy: number }[] | null } }).__graphyDebug;
    const fr = g.imagePixelsToCanvasFraction(points);
    const cv = document.querySelector("canvas.cornerstone-canvas") as HTMLCanvasElement | null;
    if (!fr || !cv) return null;
    const r = cv.getBoundingClientRect();
    return { fr, rect: { x: r.x, y: r.y, width: r.width, height: r.height } };
  }, pts)) as { fr: { fx: number; fy: number }[]; rect: { x: number; y: number; width: number; height: number } } | null;
  if (!info) throw new Error("画像の位置を取れない");
  const buf = await p.screenshot({ clip: info.rect });
  const expr = `(async () => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = "data:image/png;base64,${buf.toString("base64")}"; });
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
    return ${JSON.stringify(info.fr)}.map((f) => { const x = Math.round(f.fx * img.width), y = Math.round(f.fy * img.height); const d = ctx.getImageData(Math.max(0, x - 1), Math.max(0, y - 1), 3, 3).data; let s = 0; for (let k = 0; k < d.length; k += 4) s += d[k]; return s / (d.length / 4); });
  })()`;
  return (await p.evaluate(expr)) as number[];
}

/** PET を SUV 校正してから、LUT の詳細設定（範囲・単位・既定のカーブ＝表示中の窓・colormap の voiRange・3D）を測る。 */
async function runSuvCase(driver: DesktopDriver, c: Case): Promise<void> {
  console.log(`\n===== ${c.name}（SUV 校正後の PET）=====`);
  const smp = sampleCase(c);
  if (!smp) {
    notReached(`${c.name}: データを用意できた`, `${c.src} が無い・読めない`);
    return;
  }
  const J = smp.json;
  const dims = { cols: J.props.cols as number, rows: J.props.rows as number };
  const ex = JSON.parse(spawnSync("python3", ["-I", path.join(import.meta.dirname, "lutSuvExpected.py"), "scale", smp.dir], { encoding: "utf8" }).stdout) as { scale?: number; deltaSec: number; injTime: string; serTime: string; weightKg: number; doseBq: number; halfLifeSec: number };
  if (!ex.scale) {
    notReached(`${c.name}: 期待の SUV 係数を独立に導けた`, JSON.stringify(ex));
    return;
  }
  const scale = ex.scale;
  observe(`${c.name} 期待の SUVbw 係数（独立に導出）`, { scale, deltaSec: ex.deltaSec });
  const recorder = createStepRecorder();
  await resetDb(driver.ports.http);
  const imp = await importPaths(driver.ports.http, [smp.dir]);
  check(imp.imported === J.count && imp.failed === 0, `${c.name}: 取り込めた（${J.count} 枚）`, imp);
  const main = driver.page;
  await main.reload({ waitUntil: "domcontentloaded" });
  await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
  await selectFirstStudy(main, recorder);
  const row = main.locator('[data-testid^="series-row-"]').first();
  await row.waitFor({ state: "visible", timeout: 15_000 });
  await row.click();
  await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
  await main.waitForTimeout(3000);

  // ── 校正前（Bq/ml） ──
  await openAdv(main, "viewer-lut-button");
  const r0 = await readRangeUnit(main);
  observe(`${c.name} 校正前のエディタの範囲`, r0.text);
  check(/bq/i.test(r0.unit), `${c.name}: 校正前の単位は Bq/ml 系（実際: "${r0.unit}"）`);
  await closeAdv(main);

  // ── SUV 校正（実マウス） ──
  // 本体の画面（シリーズビュー）には 2D ビューアのメニューが無いので、2D ビューアの窓を開く
  const v2d = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
  v2d.on("pageerror", (e) => console.log(`  [2d pageerror] ${String(e).slice(0, 200)}`));
  await v2d.waitForTimeout(5000);
  await v2d.getByTestId("viewer2d-menu-image").click();
  await v2d.getByTestId("menu-suv").click();
  await v2d.getByTestId("suv-dialog").waitFor({ state: "visible", timeout: 10_000 });
  const fields = {
    weight: await v2d.getByTestId("suv-weight").inputValue(),
    dose: await v2d.getByTestId("suv-dose").inputValue(),
    halfLife: await v2d.getByTestId("suv-half-life").inputValue(),
    inj: await v2d.getByTestId("suv-inj-time").inputValue(),
    ser: await v2d.getByTestId("suv-ser-time").inputValue(),
  };
  observe(`${c.name} 校正ダイアログに自動で入った値`, fields);
  // ダイアログの単位: 体重 kg・投与量 MBq・半減期 分・時刻 HH:mm:ss
  const hms = (t: string) => Number(t.slice(0, 2)) * 3600 + Number(t.slice(2, 4)) * 60 + Number(t.slice(4, 6));
  const fhms = (t: string) => t.split(":").reduce((acc, v) => acc * 60 + Number(v), 0);
  check(
    Math.abs(Number(fields.weight) - ex.weightKg) < 0.01 && Math.abs(Number(fields.dose) * 1e6 - ex.doseBq) < 1e4 && Math.abs(Number(fields.halfLife) * 60 - ex.halfLifeSec) < 1 && fhms(fields.inj) === hms(ex.injTime) && fhms(fields.ser) === hms(ex.serTime),
    `${c.name}: 体重(kg)・投与量(MBq)・半減期(分)・投与時刻・シリーズ時刻が、DICOM のタグと一致`,
    { fields, ex },
  );
  await v2d.getByTestId("suv-apply").click();
  await v2d.getByTestId("suv-dialog").waitFor({ state: "hidden", timeout: 10_000 });
  await v2d.waitForTimeout(1500);

  // ── 校正後の LUT（2D ビューアの窓で） ──
  const propsAfter = await readProps(v2d);
  observe(`${c.name} 校正後のビューポートの窓（voiRange の中心・幅）`, propsAfter[0]?.windowLevel);
  const base = await viewportStats(v2d, dims); // ダイアログは画像に重なるので、閉じた状態で測る
  await openAdv(v2d, "viewer-lut-button");
  const r1 = await readRangeUnit(v2d);
  observe(`${c.name} 校正後のエディタの範囲（現在のスライス）`, r1.text);
  const sliceMax = J.slices.map((x: { max: number }) => x.max);
  // 表示中のスライス = 範囲の上限に最も近い最大を持つスライス（画面の数値は 3 桁に丸めてあるので、最近傍で選び、2 番目との差も見る）
  const dist: number[] = sliceMax.map((m: number) => Math.abs(m * scale - r1.hi));
  const sIdx = dist.indexOf(Math.min(...dist));
  const second = [...dist].sort((a, b) => a - b)[1] ?? Infinity;
  observe(`${c.name} 表示中のスライス（範囲の上限から特定）`, { sIdx, d: dist[sIdx]?.toFixed(3), next: second.toFixed(3) });
  check(sIdx >= 0 && dist[sIdx] <= Math.max(0.06, r1.hi * 0.0008) && Math.abs(r1.lo) <= 0.01, `${c.name}: 範囲が「校正値 × SUV 係数」に換算されている（${r1.lo} … ${r1.hi}。期待 0 … 各スライスの最大 × ${scale.toExponential(4)}）`, { r1, sliceMax: sliceMax.slice(0, 3) });
  check(/suv/i.test(r1.unit), `${c.name}: 単位が SUV 系（実際: "${r1.unit}"）`);
  await v2d.getByTestId("lut-scope-series").click();
  await v2d.waitForTimeout(2500);
  const r2 = await readRangeUnit(v2d);
  observe(`${c.name} 校正後のエディタの範囲（シリーズ全体）`, r2.text);
  check(Math.abs(r2.hi - J.max * scale) <= Math.max(0.6, r2.hi * 0.003), `${c.name}: 範囲（シリーズ全体）の上限 = 校正値の最大 × SUV 係数（期待 ${(J.max * scale).toFixed(2)}、実際 ${r2.hi}）`);
  await v2d.getByTestId("lut-scope-slice").click();
  await v2d.waitForTimeout(1500);
  const st = JSON.parse((await v2d.getByTestId("lut-editor-state").textContent()) ?? "{}");
  observe(`${c.name} 既定のカーブの点の数（窓 0〜7 なら 3 点）`, st.points);
  // 窓: 画面の窓（voiRange×係数）から期待を導く
  const w = propsAfter[0]?.windowLevel;
  if (w) {
    const wl = (w.center - w.width / 2) * scale;
    const wh = (w.center + w.width / 2) * scale;
    observe(`${c.name} 表示中の窓（SUV 換算）`, { wl, wh });
  }
  // 最初の編集の前後で画面が変わらない（ダイアログを閉じて測る）
  await v2d.getByTestId("lut-reset").click();
  await raf(v2d);
  await v2d.waitForTimeout(800);
  await closeAdv(v2d);
  const idn = await viewportStats(v2d, dims);
  const nm1 = (await readProps(v2d))[0]?.colormapName ?? "";
  check(/~u/.test(nm1), `${c.name}: ［リセット］で LUT が適用された（${nm1}）`);
  if (base && idn) {
    const d = gridDiff(base.grid, idn.grid);
    check(d <= 6, `${c.name}: SUV 校正後の最初の編集（既定のカーブ＝表示中の窓）の前後で、画面が変わらない（差 ${d.toFixed(2)} ≤ 6。平均 ${idn.mean.toFixed(1)} / ${base.mean.toFixed(1)}）`);
  }
  await openAdv(v2d, "viewer-lut-button");
  // colormap の voiRange: [lo/係数, hi/係数]（Bq/mL 空間）
  const p2 = (await readProps(v2d))[0]?.windowLevel;
  if (p2) {
    const hiRaw = r1.hi / scale;
    check(Math.abs(p2.center - hiRaw / 2) <= Math.max(1, hiRaw * 0.003) && Math.abs(p2.width - hiRaw) <= Math.max(1, hiRaw * 0.003), `${c.name}: colormap の voiRange が [lo/係数, hi/係数]（Bq/mL 空間: 中心 ${p2.center.toFixed(0)} 幅 ${p2.width.toFixed(0)}。期待 中心 ${(hiRaw / 2).toFixed(0)} 幅 ${hiRaw.toFixed(0)}）`, { p2, hiRaw });
  }
  // 係数の向き（掛け戻しが逆でないこと）: SUV [1,3] の矩形 → その SUV の画素だけが明るい
  const lo1 = r1.lo;
  const hi1 = r1.hi;
  await fitStamp(v2d, { lower: lo1, upper: hi1, height: 0 });
  await fitStamp(v2d, { lower: 1, upper: 3, height: 1 });
  await v2d.waitForTimeout(800);
  await v2d.screenshot({ path: path.join(OUT_DIR, `${c.name}-2d-suv.png`) });
  await closeAdv(v2d); // 画素の明るさは、ダイアログを閉じて測る
  const file = J.slices[sIdx]?.file as string | undefined;
  if (file) {
    const px = JSON.parse(spawnSync("python3", ["-I", path.join(import.meta.dirname, "lutSuvExpected.py"), "pixels", smp.dir, file, String(scale), "1", "3", "12"], { encoding: "utf8" }).stdout) as { inside: number[][]; outside: number[][] };
    observe(`${c.name} 選んだ画素（帯の中 / 外）`, { inside: px.inside.length, outside: px.outside.length });
    if (px.inside.length >= 3 && px.outside.length >= 3) {
      const bi = await pixelBrightness(v2d, px.inside.map((q) => [q[0], q[1]] as [number, number]));
      const bo = await pixelBrightness(v2d, px.outside.map((q) => [q[0], q[1]] as [number, number]));
      check(bi.every((v) => v >= 200) && bo.every((v) => v <= 30), `${c.name}: SUV [1,3] の矩形で、SUV が帯の中の画素は明るく（≥200）、外は暗い（≤30）（中 ${bi.map((v) => v.toFixed(0)).join(",")} / 外 ${bo.map((v) => v.toFixed(0)).join(",")}）`);
    } else notReached(`${c.name}: 帯の中・外の画素を選べた`, JSON.stringify({ i: px.inside.length, o: px.outside.length }));
  } else notReached(`${c.name}: 表示中のスライスを特定できた`, "範囲の上限に一致するスライスが無い");
  await v2d.screenshot({ path: path.join(OUT_DIR, `${c.name}-2d-suv-closed.png`) });
  await openAdv(v2d, "viewer-lut-button");
  // 保存（絶対値）→ 単位
  await v2d.getByTestId("lut-save-name").fill("mod-pt-suv");
  const axisSel = await v2d.getByTestId("lut-save-axis").inputValue();
  observe(`${c.name} 保存の既定の軸`, axisSel);
  await v2d.getByTestId("lut-save-as").click();
  await v2d.getByTestId("lut-save-msg").waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);
  const settings = (await (await fetch(`http://localhost:${driver.ports.http}/api/settings`)).json()) as Record<string, string>;
  const key = Object.keys(settings).find((k) => k.startsWith("lut.user.") && settings[k].includes("mod-pt-suv"));
  observe(`${c.name} 保存された LUT の単位`, key ? (/"u":"[^"]*"/.exec(settings[key])?.[0] ?? "(単位なし・相対値)") : "保存されていない");
  await closeAdv(v2d);

  // ── 校正の解除 → 範囲・単位が Bq/ml へ戻る ──
  await v2d.getByTestId("viewer2d-menu-image").click();
  await v2d.getByTestId("menu-suv").click();
  await v2d.getByTestId("suv-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await v2d.getByRole("button", { name: /SUV 解除|Clear SUV/ }).click();
  await v2d.waitForTimeout(1500);
  await openAdv(v2d, "viewer-lut-button");
  const r3 = await readRangeUnit(v2d);
  observe(`${c.name} 校正解除後のエディタの範囲`, r3.text);
  check(/bq/i.test(r3.unit) && Math.abs(r3.hi - sliceMax[sIdx >= 0 ? sIdx : 0]) <= Math.max(0.6, r3.hi * 0.003), `${c.name}: 校正を解除すると、範囲・単位が Bq/ml に戻る（${r3.lo} … ${r3.hi} ${r3.unit}）`);
  await closeAdv(v2d);
  const afterClear = (await readProps(v2d))[0];
  observe(`${c.name} 校正解除後の colormap・窓（SUV 空間の LUT が残っていないか）`, afterClear);
  await v2d.screenshot({ path: path.join(OUT_DIR, `${c.name}-2d-cleared.png`) });

  // ── 再び校正して、3D ──
  await v2d.getByTestId("viewer2d-menu-image").click();
  await v2d.getByTestId("menu-suv").click();
  await v2d.getByTestId("suv-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await v2d.getByTestId("suv-apply").click();
  await v2d.getByTestId("suv-dialog").waitFor({ state: "hidden", timeout: 10_000 });
  await v2d.waitForTimeout(1000);
  // 3D は 2D のメニューから開く（校正は 2D の窓にあり、起動コンテキストで 3D へ渡る。メイン画面からの起動は校正を持たない）。
  const open3dFrom2d = async (): Promise<Page> => {
    const p3 = await driver.waitForNewPage(
      async () => {
        await v2d.getByTestId("viewer2d-menu-view").click();
        await v2d.getByTestId("menu-viewer3d").click();
      },
      (u) => u.includes("viewer3d"),
    );
    await p3.getByTestId("viewer3d-mode-slab").waitFor({ timeout: 180_000 });
    await p3.waitForTimeout(6000);
    return p3;
  };
  const lut3dOf = (pg: Page) => pg.evaluate(() => (window as unknown as { __graphyDebug: { getLut3d(): { rgba: number[]; range: [number, number] } | null } }).__graphyDebug.getLut3d());
  const tol = (x: number) => Math.max(0.6, x * 0.003);

  // ── 正例: SUV 校正して 2D から開く ──
  console.log(`  [3D ${c.name}・校正あり（2D から）]`);
  let v3d: Page | null = null;
  try {
    v3d = await open3dFrom2d();
  } catch (e) {
    notReached(`${c.name}: 3D を開けた`, String(e).slice(0, 160));
    return;
  }
  const b3 = await lut3dOf(v3d);
  if (b3) {
    observe(`${c.name} 3D のスカラー範囲（SUV 校正あり）`, b3.range);
    const want = J.max * scale; // 独立に導いた期待（pydicom の生バイトの最大 × 係数）
    check(Math.abs(b3.range[1] - want) <= tol(want), `${c.name}: 3D のスカラー範囲の上限 = 校正値の最大 × SUV 係数（期待 ${want.toFixed(2)}、実際 ${b3.range[1]}）`);
    check(Math.abs(b3.range[1] - J.max) > tol(want), `${c.name}: 3D の範囲は Bq/mL のまま（${J.max}）ではない`);
    check(Math.abs(b3.range[0]) <= 0.01, `${c.name}: 3D のスカラー範囲の下限が 0（実際 ${b3.range[0]}）`);
    await v3d.getByTestId("viewer3d-opacity-curve-button").click();
    await v3d.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
    const r4 = await readRangeUnit(v3d);
    observe(`${c.name} 3D の詳細設定の範囲・単位`, r4.text);
    check(Math.abs(r4.hi - b3.range[1]) <= tol(r4.hi), `${c.name}: 3D のエディタの範囲 = ボリュームのスカラー範囲`, { r4, range: b3.range });
    check(/suv/i.test(r4.unit), `${c.name}: 3D の詳細設定の単位が SUV 系（実際: "${r4.unit}"）`);
    await v3d.getByTestId("lut-advanced-close").click();
    const note = await v3d.getByTestId("viewer3d-cal-note").textContent().catch(() => null);
    check(!!note && /suv/i.test(note), `${c.name}: 3D に校正の印が出る（"${note}"）`);
    await v3d.screenshot({ path: path.join(OUT_DIR, `${c.name}-3d-suv.png`) });
  } else notReached(`${c.name}: 3D の LUT を読めた`, "getLut3d() が null");
  await v3d.evaluate(() => window.close());

  // ── 既定のまま（校正なし）: 2D の校正を解除して、同じ経路で開く ──
  await v2d.getByTestId("viewer2d-menu-image").click();
  await v2d.getByTestId("menu-suv").click();
  await v2d.getByTestId("suv-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await v2d.getByRole("button", { name: /SUV 解除|Clear SUV/ }).click();
  await v2d.getByTestId("suv-dialog").waitFor({ state: "hidden", timeout: 10_000 }).catch(() => undefined);
  await v2d.waitForTimeout(1000);
  console.log(`  [3D ${c.name}・校正なし（回帰）]`);
  try {
    v3d = await open3dFrom2d();
    const n3 = await lut3dOf(v3d);
    if (n3) {
      observe(`${c.name} 3D のスカラー範囲（校正なし）`, n3.range);
      check(Math.abs(n3.range[1] - J.max) <= tol(J.max), `${c.name}: 校正なしの 3D は従来どおり Bq/mL の範囲（期待 ${J.max}、実際 ${n3.range[1]}）`);
      check((await v3d.getByTestId("viewer3d-cal-note").count()) === 0, `${c.name}: 校正なしの 3D に校正の印が出ない`);
    } else notReached(`${c.name}: 校正なしの 3D の LUT を読めた`, "getLut3d() が null");
    await v3d.evaluate(() => window.close());
  } catch (e) {
    notReached(`${c.name}: 校正なしの 3D を開けた`, String(e).slice(0, 160));
  }
}

// ───────── 保存した LUT を別のモダリティ・単位のシリーズへ適用する ─────────

const GRAY8 = (): { b: number[]; c: number[][]; ce: number[] } => {
  // 既定の Grayscale の色帯（8 帯・なめらか。両端の中心は範囲の端）を、相対値（0〜1）で
  const ce = Array.from({ length: 8 }, (_, i) => (i === 0 ? 0 : i === 7 ? 1 : (i + 0.5) / 8));
  const b = ce.slice(1).map((x, i) => (x + ce[i]) / 2);
  return { b, c: ce.map((x) => [Math.round(255 * x), Math.round(255 * x), Math.round(255 * x)]), ce };
};
/** 矩形（帯 [a,b] だけ 1）の LUT の保存形式（serializeUserLut と同じ）。axis: "rel" か、絶対値の単位。 */
function rectLutJson(id: string, name: string, axis: "rel" | { unit: string }, a: number, b: number, srcRange: [number, number]): string {
  const g = GRAY8();
  // 絶対値の LUT は、保存元（CT）の範囲 [lo, hi] に、カーブも色帯も置く（CT のスライスで保存した LUT と同じ作り）
  const lo = axis === "rel" ? 0 : srcRange[0];
  const hi = axis === "rel" ? 1 : srcRange[1];
  const centers = axis === "rel" ? g.ce : g.ce.map((x) => lo + x * (hi - lo)); // 絶対値は色帯の位置を仮の広い範囲に置く（適用時は範囲に切られる）
  const bounds = axis === "rel" ? g.b : g.b.map((x) => lo + x * (hi - lo));
  return JSON.stringify({
    v: 1, id, n: name, r: 1, a: axis === "rel" ? {} : { u: axis.unit },
    s: [{ k: "p", p: [[lo, 0], [a, 0], [a, 1], [b, 1], [b, 0], [hi, 0]] }],
    b: bounds.map((x) => Math.round(x * 1e6) / 1e6), c: g.c, sm: 1, ce: centers.map((x) => Math.round(x * 1e6) / 1e6),
    ...(axis === "rel" ? {} : { rg: srcRange }), // 絶対値の LUT は、作成した範囲を持つ（エディタで保存したものと同じ）
  });
}
const putSettings = (driver: DesktopDriver, u: Record<string, string>) =>
  fetch(`http://localhost:${driver.ports.http}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(u) });

interface CrossTarget { c: Case; label: string }
async function runCrossCase(driver: DesktopDriver): Promise<void> {
  console.log("\n===== CROSS（保存した LUT を別のモダリティへ適用）=====");
  const NAMES = (process.env.LUT_CROSS_TARGETS ?? "PT,MR12,MR16,XA,DX,MG,SYN-MONO1").split(",");
  const targets: CrossTarget[] = NAMES.map((n) => ({ c: CASES.find((x) => x.name === n)!, label: n }));
  const CT_RANGE: [number, number] = [-2048, 1303]; // ct-basic のシリーズ全体の範囲（保存元の範囲として使う）
  const grayAt = (x: number) => Math.round(255 * Math.min(1, Math.max(0, (x - CT_RANGE[0]) / (CT_RANGE[1] - CT_RANGE[0]))));
  for (const tg of targets) {
    const c = tg.c;
    console.log(`\n  --- 適用先: ${tg.label} ---`);
    const smp = sampleCase(c);
    if (!smp) {
      notReached(`${tg.label}: データを用意できた`, "元のデータが無い");
      continue;
    }
    const J = smp.json;
    const dims = { cols: J.props.cols as number, rows: J.props.rows as number };
    const recorder = createStepRecorder();
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, [smp.dir]);
    const main = driver.page;
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(main, recorder);
    const row = main.locator('[data-testid^="series-row-"]').first();
    await row.waitFor({ state: "visible", timeout: 15_000 });
    await row.click();
    await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await main.waitForTimeout(3000);
    // 表示中のスライス（フレーム）を、エディタの範囲から特定
    await openAdv(main, "viewer-lut-button");
    const rg = await readRangeUnit(main);
    await closeAdv(main);
    const sl = (J.slices as { file: string; frame: number; min: number; max: number }[]);
    const dist = sl.map((x) => Math.abs(x.min - rg.lo) + Math.abs(x.max - rg.hi));
    const sIdx = dist.indexOf(Math.min(...dist));
    const sel = sl[sIdx];
    observe(`${tg.label} 適用先の範囲・表示中のスライス`, { range: rg.text, file: sel.file, frame: sel.frame });
    // 描画は縮小・拡大されるので、画素の周り（半径 r）が同じ側のものだけを選ぶ。r は、画像 1 画素が画面で何画素に当たるかから決める
    const vs0 = await viewportStats(main, dims);
    let rad = Math.max(2, Math.ceil((dims.cols / Math.max(1, vs0?.w ?? dims.cols)) * 1.5));
    observe(`${tg.label} 画像の表示の大きさ・近傍の半径`, { 画面の幅: vs0?.w, 列: dims.cols, 半径: rad });
    let bs = { score: 0, a: 0, b: 0.5, inside: 0, outside: 0 };
    for (const r of [rad, Math.ceil(rad / 2), 2]) {
      bs = JSON.parse(spawnSync("python3", ["-I", path.join(import.meta.dirname, "lutSuvExpected.py"), "bandsearch", smp.dir, sel.file, String(sel.frame), String(r)], { encoding: "utf8", maxBuffer: 1 << 26 }).stdout) as typeof bs;
      rad = r;
      if (bs.score >= 6) break;
    }
    observe(`${tg.label} 相対値の帯（画素が取れる帯を探した）`, bs);
    const relId = `xrel${tg.label}`.toLowerCase().replace(/[^a-z0-9]/g, "").padEnd(8, "0").slice(0, 12);
    const absId = `xabshu${tg.label}`.toLowerCase().replace(/[^a-z0-9]/g, "").padEnd(8, "0").slice(0, 12);
    // 絶対値（HU）の LUT の帯は、相対値の帯と同じ割合になる HU に置く（単位が違うので、割合として当たるはず）
    const huA = CT_RANGE[0] + bs.a * (CT_RANGE[1] - CT_RANGE[0]);
    const huB = CT_RANGE[0] + bs.b * (CT_RANGE[1] - CT_RANGE[0]);
    await putSettings(driver, {
      [`lut.user.${relId}`]: rectLutJson(relId, `x-rel-${tg.label}`, "rel", bs.a, bs.b, CT_RANGE),
      [`lut.user.${absId}`]: rectLutJson(absId, `x-abs-hu-${tg.label}`, { unit: "HU" }, huA, huB, CT_RANGE),
      // 単位なし（MR・XA・DX と同じ単位）の絶対値の LUT: 範囲 0〜1000 で作り、値 200〜500 を明るくする（別の範囲に当てても、色帯は全域）
      "lut.user.xabssame": rectLutJson("xabssame", "x-abs-same", { unit: "" }, 200, 500, [0, 1000]),
      // MONOCHROME1 用: 帯が補集合にならない非対称な帯 [0.1, 0.3]（左右反転か、出力の白黒反転かを見分ける）
      "lut.user.xrelmono1b": rectLutJson("xrelmono1b", "x-rel-mono1-b", "rel", 0.1, 0.3, CT_RANGE),
    });
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(main, recorder);
    await main.locator('[data-testid^="series-row-"]').first().click();
    await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await main.waitForTimeout(2500);

    const applyFromList = async (name: string): Promise<void> => {
      await main.getByTestId("viewer-lut-button").click();
      await main.getByTestId("lut-dialog").waitFor({ state: "visible", timeout: 10_000 });
      await main.getByTestId("lut-user-group").waitFor({ state: "visible", timeout: 10_000 });
      await main.locator("[data-user-lut]", { hasText: name }).first().click();
      await main.getByTestId("lut-apply-button").click();
      await main.getByTestId("lut-dialog").waitFor({ state: "hidden", timeout: 8000 });
      await main.waitForTimeout(900);
    };
    const picks = (kind: string, a: number, b: number) =>
      JSON.parse(spawnSync("python3", ["-I", path.join(import.meta.dirname, "lutSuvExpected.py"), "pixels2", smp.dir, sel.file, String(sel.frame), kind, String(a), String(b), "10", String(rad)], { encoding: "utf8", maxBuffer: 1 << 26 }).stdout) as { inside: number[][]; outside: number[][]; band: number[] };
    const measure = async (pk: { inside: number[][]; outside: number[][] }) => {
      const bi = pk.inside.length ? await pixelBrightness(main, pk.inside.map((q) => [q[0], q[1]] as [number, number])) : [];
      const bo = pk.outside.length ? await pixelBrightness(main, pk.outside.map((q) => [q[0], q[1]] as [number, number])) : [];
      return { bi, bo };
    };
    const fmt = (v: number[]) => v.map((x) => x.toFixed(0)).join(",");
    // 描画は拡大・補間されるので、1 画素だけ外れることがある。10 個のうち 9 個以上が期待どおりなら合格（外れた個数も出す）
    const most = (v: number[], ok: (x: number) => boolean): boolean => v.length >= 3 && v.filter(ok).length >= Math.ceil(v.length * 0.9);
    const mono1 = c.synth === "m1";

    // 1. 相対値: 適用先の範囲の [a,b] の割合の画素だけが明るい
    await applyFromList(`x-rel-${tg.label}`);
    const rp = picks("rel", bs.a, bs.b);
    const rm = await measure(rp);
    if (!mono1 && (rm.bi.length < 3 || rm.bo.length < 3)) {
      notReached(`${tg.label}: 相対値の LUT の画素の判定`, `帯の中・外の画素が取れない（中 ${rm.bi.length}・外 ${rm.bo.length}）`);
    } else if (!mono1) {
      check(most(rm.bi, (v) => v >= 200) && most(rm.bo, (v) => v <= 30), `${tg.label}: 相対値の LUT（範囲の ${bs.a}〜${bs.b}）→ 適用先の範囲へ換算され、その割合の画素だけが明るい（中 ${fmt(rm.bi)} / 外 ${fmt(rm.bo)}）`);
    } else {
      // MONOCHROME1: 帯の位置がそのままか、左右反転（1−b〜1−a）かを測る（どちらが正しいかは設計の判断）
      const mp = picks("relmirror", bs.a, bs.b);
      const mm = await measure(mp);
      observe(`${tg.label} 相対値の LUT（MONOCHROME1）`, { 帯そのまま: { 中: fmt(rm.bi), 外: fmt(rm.bo) }, 左右反転の帯: { 中: fmt(mm.bi), 外: fmt(mm.bo) } });
      // MONOCHROME1: 帯の位置は値のまま（エディタと同じ位置）で、出力の白黒だけが反転する = 帯は暗く、外は明るい
      check(most(rm.bi, (v) => v <= 30) && most(rm.bo, (v) => v >= 200), `${tg.label}: 相対値の LUT（範囲の ${bs.a}〜${bs.b}）は、帯の位置が値のまま・出力だけ反転（帯の中は暗く、外は明るい。中 ${fmt(rm.bi)} / 外 ${fmt(rm.bo)}）`);
      // 非対称な帯 [0.1,0.3] を当てて、帯の外（割合 0.4〜0.6）の画素を見る:
      //   A（色帯の x を左右反転）→ 帯が [0.7,0.9] に出て、0.4〜0.6 は暗い／ B（出力の白黒を反転）→ 帯は暗く、その外（0.4〜0.6）は明るい
      await applyFromList("x-rel-mono1-b");
      const nb = picks("rel", 0.4, 0.6);
      const nbm = await measure(nb);
      const pb = picks("rel", 0.1, 0.3);
      const pbm = await measure(pb);
      const bright = nbm.bi.length ? nbm.bi.reduce((t, v) => t + v, 0) / nbm.bi.length : NaN;
      check(most(nbm.bi, (v) => v >= 200) && most(pbm.bi, (v) => v <= 30), `${tg.label}: 非対称な帯 [0.1,0.3] の LUT: 帯は暗く（${fmt(pbm.bi)}）、帯の外の割合 0.4〜0.6 は明るい（${fmt(nbm.bi)}）。帯が反対側に出ない`);
      observe(`${tg.label} 非対称な帯 [0.1,0.3] の LUT（MONOCHROME1）`, {
        割合0_4から0_6の画素の明るさ: fmt(nbm.bi),
        帯0_1から0_3の画素の明るさ: fmt(pbm.bi),
        判定: bright >= 200 ? "B（出力の白黒を反転: 帯は暗く、その外は明るい）" : bright <= 55 ? "A（色帯の x を左右反転: 帯が反対側に出る）" : "どちらでもない",
      });
    }
    await main.screenshot({ path: path.join(OUT_DIR, `CROSS-${tg.label}-rel.png`) });
    // 2. 絶対値（HU）: そのままの数値で当たる（単位の照合・警告は無い見込み）
    await applyFromList(`x-abs-hu-${tg.label}`);
    // 期待: 単位が違う（HU → このモダリティ）ので、相対値として当たる = 作った範囲（CT）の割合 → 適用先の範囲の割合。
    //   帯 HU −160〜240 → 割合 (−160−lo)/(hi−lo)〜(240−lo)/(hi−lo)。帯の中は 255、外は 0（色帯は全域）
    const fa = bs.a;
    const fb = bs.b;
    observe(`${tg.label} 絶対値（HU ${huA.toFixed(0)}〜${huB.toFixed(0)}）の LUT → 単位が違うので相対値として当たる（割合）`, { a: fa.toFixed(4), b: fb.toFixed(4) });
    const rp2 = picks("rel", fa, fb);
    const am = await measure(rp2);
    if (!mono1) {
      if (rp2.inside.length >= 3 && rp2.outside.length >= 3)
        check(most(am.bi, (v) => v >= 200) && most(am.bo, (v) => v <= 30), `${tg.label}: 絶対値（HU）の LUT は、単位が違うので範囲に合わせて当たり、色帯は全域（中 ${fmt(am.bi)} / 外 ${fmt(am.bo)}）`);
      else observe(`${tg.label} 絶対値（HU）の LUT: 帯の中・外の画素（取れた数）`, { 中: rp2.inside.length, 外: rp2.outside.length });
    } else observe(`${tg.label} 絶対値（HU）の LUT（MONOCHROME1）`, { 中: fmt(am.bi), 外: fmt(am.bo) });
    // 単位が同じ（単位なし）の絶対値の LUT: 値の帯がそのまま当たり、色帯は全域
    if (rg.unit === "" || rg.unit === "raw") {
      await applyFromList("x-abs-same");
      const sp = picks("abs", 200, 500);
      const sm = await measure(sp);
      if (!mono1 && sp.inside.length >= 3 && sp.outside.length >= 3)
        check(most(sm.bi, (v) => v >= 200) && most(sm.bo, (v) => v <= 30), `${tg.label}: 単位が同じ絶対値の LUT（値 200〜500）は、数値のまま当たり、色帯は全域（中 ${fmt(sm.bi)} / 外 ${fmt(sm.bo)}）`);
      else observe(`${tg.label} 単位が同じ絶対値の LUT（値 200〜500）`, { 中: sp.inside.length, 外: sp.outside.length, 中の明るさ: fmt(sm.bi), 外の明るさ: fmt(sm.bo) });
    }
    await main.screenshot({ path: path.join(OUT_DIR, `CROSS-${tg.label}-abs.png`) });
    // 適用時に、単位の違いを知らせる表示があるか（ダイアログ・メッセージ）
    const warn = await main.locator('[data-testid="lut-user-error"], [role="alert"], [data-testid*="unit-warn"]').count();
    observe(`${tg.label} 単位の違い（HU の LUT を ${tg.label} へ）の警告表示`, warn > 0 ? "あり" : "なし");

    // 3. 3D（PT・MR12）
    if (tg.label === "PT" || tg.label === "MR12") {
      let v3d: Page | null = null;
      try {
        v3d = await driver.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
        await v3d.getByTestId("viewer3d-mode-slab").waitFor({ timeout: 180_000 });
        await v3d.waitForTimeout(6000);
      } catch (e) {
        notReached(`${tg.label}: 3D を開けた`, String(e).slice(0, 120));
      }
      if (v3d) {
        const lut3d = () => v3d!.evaluate(() => (window as unknown as { __graphyDebug: { getLut3d(): { rgba: number[]; range: [number, number] } | null } }).__graphyDebug.getLut3d());
        const b3 = await lut3d();
        if (b3) {
          const [lo3, hi3] = b3.range;
          const apply3d = async (name: string) => {
            await v3d!.getByTestId("viewer3d-lut-button").click();
            await v3d!.getByTestId("lut-dialog").waitFor({ state: "visible", timeout: 10_000 });
            await v3d!.getByTestId("lut-user-group").waitFor({ state: "visible", timeout: 10_000 });
            await v3d!.locator("[data-user-lut]", { hasText: name }).first().click();
            await v3d!.getByTestId("lut-apply-button").click();
            await v3d!.getByTestId("lut-dialog").waitFor({ state: "hidden", timeout: 8000 });
            await v3d!.waitForTimeout(900);
            return (await lut3d())!;
          };
          // 3D のボリュームの範囲に対する割合の帯（相対）。PT は 3D の帯を別に選ぶ必要は無い（α の表で判定）
          const a3 = await apply3d(`x-rel-${tg.label}`);
          let okIn = 0, nIn = 0, okOut = 0, nOut = 0;
          for (let i = 0; i < 256; i++) {
            const f = i / 255;
            const al = a3.rgba[i * 4 + 3];
            if (f >= bs.a + 0.02 && f <= bs.b - 0.02) { nIn++; if (al >= 250) okIn++; }
            else if (f < bs.a - 0.02 || f > bs.b + 0.02) { nOut++; if (al <= 5) okOut++; }
          }
          check(nIn > 0 ? okIn === nIn && okOut === nOut : okOut === nOut, `${tg.label} 3D（VR）: 相対値の LUT → ボリュームの範囲の ${bs.a}〜${bs.b} でだけ不透明（中 ${okIn}/${nIn}・外 ${okOut}/${nOut}）`);
          const h3 = await apply3d(`x-abs-hu-${tg.label}`);
          // 単位が違う（HU → 3D の単位）ので、相対値として当たる: 作った範囲の割合 fa〜fb → ボリュームの範囲の割合
          const fa3 = bs.a;
          const fb3 = bs.b;
          let lit = 0, nlit = 0;
          for (let i = 0; i < 256; i++) {
            const f = i / 255;
            const exp = f >= fa3 + 0.02 && f <= fb3 - 0.02 ? 255 : f < fa3 - 0.02 || f > fb3 + 0.02 ? 0 : -1;
            if (exp < 0) continue;
            nlit++;
            if (Math.abs(h3.rgba[i * 4 + 3] - exp) <= 5) lit++;
          }
          check(lit === nlit, `${tg.label} 3D（VR）: 絶対値（HU ${huA.toFixed(0)}〜${huB.toFixed(0)}）の LUT は、単位が違うので相対値として当たる（割合 ${fa3.toFixed(3)}〜${fb3.toFixed(3)}。不透明度の段 ${lit}/${nlit}。範囲 ${lo3.toFixed(0)}…${hi3.toFixed(0)}）`);
          await v3d.screenshot({ path: path.join(OUT_DIR, `CROSS-${tg.label}-3d.png`) });
        } else notReached(`${tg.label}: 3D の LUT を読めた`, "getLut3d() が null");
        await v3d.evaluate(() => window.close());
      }
    }

    // 4. PT: エディタで別の単位（HU）の LUT を開いて、別名で保存 → 単位・数値の付け替え
    if (tg.label === "PT") {
      await openAdv(main, "viewer-lut-button");
      const optVal = await main.getByTestId("lut-edit-select").locator("option", { hasText: `x-abs-hu-${tg.label}` }).first().getAttribute("value");
      if (optVal) {
        await main.getByTestId("lut-edit-select").selectOption(optVal);
        await main.waitForTimeout(800);
        const r = await readRangeUnit(main);
        const st = JSON.parse((await main.getByTestId("lut-editor-state").textContent()) ?? "{}");
        observe(`${tg.label} HU の LUT を PET のエディタで開く`, { 範囲: r.text, 点の数: st.points });
        check((await main.getByTestId("lut-edit-converted-note").count()) === 1, `${tg.label}: 単位が違う LUT を開くと、換算した旨の注記が出る`);
        await main.getByTestId("lut-save-name").fill("x-abs-hu-edited");
        await main.getByTestId("lut-save-as").click();
        await main.getByTestId("lut-save-msg").waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);
        const settings = (await (await fetch(`http://localhost:${driver.ports.http}/api/settings`)).json()) as Record<string, string>;
        const key = Object.keys(settings).find((k) => k.startsWith("lut.user.") && settings[k].includes("x-abs-hu-edited"));
        if (key) {
          const o = JSON.parse(settings[key]);
          const xs = (o.s?.[0]?.p ?? []).map((q: number[]) => q[0]);
          observe(`${tg.label} 別名で保存した LUT（HU の LUT を PET で編集）`, { 単位: o.a?.u ?? "(相対)", 点のx: xs.slice(0, 6) });
          // 期待: 作った範囲（CT −2048〜1303）→ PET の範囲（rg.lo〜rg.hi）へ換算され、単位 BQML と整合する
          const first = xs[0] as number;
          const last = xs[xs.length - 1] as number;
          check((o.a?.u ?? "") === "BQML" && Math.abs(first - rg.lo) <= Math.max(0.6, rg.hi * 0.003) && Math.abs(last - rg.hi) <= Math.max(0.6, rg.hi * 0.003), `${tg.label}: HU の LUT を PET で開いて保存すると、点の x が PET の範囲へ換算され（${first.toFixed(1)}〜${last.toFixed(1)}。期待 ${rg.lo}〜${rg.hi}）、単位 BQML と整合する`, { 単位: o.a?.u, first, last, range: [rg.lo, rg.hi] });
          // 帯の上端（点 3）: HU の上端 huB は作った範囲の割合 bs.b → PET の範囲の割合 bs.b
          const frac = (xs[3] - first) / (last - first);
          check(Math.abs(frac - bs.b) < 0.002, `${tg.label}: 点の位置も割合を保つ（帯の上端 = 範囲の ${bs.b}。実際 ${frac.toFixed(4)}）`);
        } else check(false, `${tg.label}: 別名で保存した LUT が設定に入る`);
      } else notReached(`${tg.label}: 編集する LUT に HU の LUT が出る`, "option が無い");
      await closeAdv(main);
    }
  }
}

async function runCase(driver: DesktopDriver, c: Case): Promise<void> {
  if (c.cross) return runCrossCase(driver);
  if (c.suv) return runSuvCase(driver, c);
  console.log(`\n===== ${c.name}（${c.modality}）=====`);
  const smp = sampleCase(c);
  if (!smp) {
    notReached(`${c.name}: データを用意できた`, `${c.src} が無い・読めない（GRAPHY_LUT_SAMPLES=${SAMPLES}）`);
    return;
  }
  const J = smp.json;
  // 期待をこちらで決められないケース（4D など）は、画面の判定も観察に回す
  const chk = c.observeOnly ? (cond: boolean, label: string, d?: unknown) => observe(`${label} → ${cond ? "一致" : "不一致"}`, d ?? "") : check;
  const dims = { cols: J.props.cols as number, rows: J.props.rows as number };
  console.log(`  性質: ${JSON.stringify(J.props)} / ${J.count} 枚 ${J.frames} フレーム / 校正値 ${J.min.toFixed(2)} … ${J.max.toFixed(2)}`);
  const recorder = createStepRecorder();
  await resetDb(driver.ports.http);
  const imp = await importPaths(driver.ports.http, [smp.dir]);
  check(imp.imported === J.count && imp.failed === 0, `${c.name}: 取り込めた（${J.count} 枚）`, imp);
  const main = driver.page;
  await main.reload({ waitUntil: "domcontentloaded" });
  await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
  await selectFirstStudy(main, recorder);
  const row = main.locator('[data-testid^="series-row-"]').first();
  await row.waitFor({ state: "visible", timeout: 15_000 });
  await row.click();
  await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
  await main.waitForTimeout(3000);

  // ── 2D（シリーズビュー） ──
  const before = await readProps(main);
  check(before.length > 0, `${c.name}: ビューポートがある`, before);
  const base = await viewportStats(main, dims);
  observe(`${c.name} 既定の画面`, { mean: base?.mean.toFixed(1), colored: base?.colored.toFixed(3), size: `${base?.w}x${base?.h}`, colormap: before[0]?.colormapName, wl: before[0]?.windowLevel });
  const trend0 = c.synth ? await lrBrightness(main, dims) : null;
  if (trend0) observe(`${c.name} 既定の左右の明るさ（左 6%・右 94%）`, { left: trend0.left.toFixed(0), right: trend0.right.toFixed(0) });
  const hasBtn = (await main.getByTestId("viewer-lut-button").count()) > 0;
  if (!hasBtn) {
    observe(`${c.name} LUT ボタン`, "ない");
    return;
  }
  const disabled = await main.getByTestId("viewer-lut-button").isDisabled().catch(() => false);
  observe(`${c.name} LUT ボタン`, disabled ? "押せない（無効）" : "押せる");
  if (disabled) return;
  try {
    await openAdv(main, "viewer-lut-button");
  } catch (e) {
    observe(`${c.name} 詳細設定を開く`, `開けない: ${String(e).slice(0, 120)}`);
    return;
  }
  const r1 = await readRangeUnit(main);
  observe(`${c.name} エディタの範囲（現在のスライス）`, r1.text);
  const ranges: { min: number; max: number }[] = J.slices.map((s: { min: number; max: number }) => ({ min: s.min, max: s.max }));
  const hit = ranges.find((s) => Math.abs(s.min - r1.lo) <= tol(r1.lo, r1.hi) && Math.abs(s.max - r1.hi) <= tol(r1.lo, r1.hi));
  (c.observeOnly ? (cond: boolean, label: string, d?: unknown) => observe(`${label} → ${cond ? "一致" : "不一致"}`, d ?? "") : check)(!!hit || c.colorImage === true, `${c.name}: 範囲（現在のスライス）が、いずれかのスライスの校正値の最小・最大と一致（${r1.lo} … ${r1.hi}）`, { r1, first: ranges[0], n: ranges.length });
  if (c.unitRe === null) check(r1.unit === "" || r1.unit === "raw", `${c.name}: 単位は空（または未校正の印 raw）（実際: "${r1.unit}"）`, r1.unit);
  else check(c.unitRe.test(r1.unit), `${c.name}: 単位が期待どおり（実際: "${r1.unit}"）`, r1.unit);
  const after0 = await readProps(main);
  check(JSON.stringify(after0) === JSON.stringify(before), `${c.name}: 開いただけでは colormap・W/L が変わらない`, { before, after0 });
  // シリーズ全体
  if ((await main.getByTestId("lut-scope-series").count()) > 0) {
    await main.getByTestId("lut-scope-series").click();
    await main.waitForTimeout(2500);
    const r2 = await readRangeUnit(main);
    observe(`${c.name} エディタの範囲（シリーズ全体）`, r2.text);
    (c.observeOnly ? (cond: boolean, label: string, d?: unknown) => observe(`${label} → ${cond ? "一致" : "不一致"}`, d ?? "") : check)(Math.abs(r2.lo - J.min) <= tol(r2.lo, r2.hi) && Math.abs(r2.hi - J.max) <= tol(r2.lo, r2.hi), `${c.name}: 範囲（シリーズ全体）が、校正値の全体の最小・最大と一致（期待 ${J.min.toFixed(1)} … ${J.max.toFixed(1)}）`, r2);
    await main.getByTestId("lut-scope-slice").click();
    await main.waitForTimeout(1500);
  } else observe(`${c.name} シリーズ全体の切替`, "ボタンなし（単一スライス）");
  const hist = await main.getByTestId("lut-editor-canvas").screenshot();
  fs.writeFileSync(path.join(OUT_DIR, `${c.name}-editor.png`), hist);

  // 階調カーブ: 触る（恒等）→ 画面が既定とほぼ同じ。0 → 暗い。1 → 明るい
  const { lo, hi } = await readRangeUnit(main);
  // ［リセット］= 既定のカーブ（表示中の窓の形）を反映する。最初の編集の前後で、画面が変わらないこと（窓が置き換わらない）
  await main.getByTestId("lut-reset").click();
  await raf(main);
  await main.waitForTimeout(700);
  const idn = await viewportStats(main, dims);
  const appliedName = (await readProps(main))[0]?.colormapName ?? "";
  chk(/~u/.test(appliedName), `${c.name}: ［リセット］で LUT が実際に適用された（colormap ${appliedName}）`);
  if (base && idn) {
    if (c.colorImage) observe(`${c.name} 既定のカーブ適用後の画面`, { mean: idn.mean.toFixed(1), base: base.mean.toFixed(1) });
    else {
      const d = gridDiff(base.grid, idn.grid);
      chk(d <= 6, `${c.name}: 最初の編集（既定のカーブ＝表示中の窓）の前後で、画面が変わらない（16×16 の平均の差 ${d.toFixed(2)} ≤ 6。平均 ${idn.mean.toFixed(1)} / 既定 ${base.mean.toFixed(1)}）`);
    }
  }
  if (trend0) {
    const t1 = await lrBrightness(main, dims);
    if (t1) {
      // 向き（右が明るいか暗いか）が既定と同じ: MONOCHROME1 なら左が明るい（反転）。二重に反転しない
      const dirBase = Math.sign(trend0.right - trend0.left);
      const dirNow = Math.sign(t1.right - t1.left);
      check(dirBase === dirNow && Math.abs(t1.right - t1.left) > 60, `${c.name}: 恒等のカーブ＋Grayscale で、左右の明るさの向きが既定と同じ（既定 ${trend0.left.toFixed(0)}→${trend0.right.toFixed(0)}、適用後 ${t1.left.toFixed(0)}→${t1.right.toFixed(0)}）`);
      if (c.synth === "m1") check(dirBase < 0, `${c.name}: MONOCHROME1 の既定の表示は、低い値（左）が白（左 ${trend0.left.toFixed(0)} > 右 ${trend0.right.toFixed(0)}）`);
    }
  }
  await fitStamp(main, { lower: lo, upper: hi, height: 0 });
  await main.waitForTimeout(600);
  const zero = await viewportStats(main, dims);
  if (zero) {
    if (c.colorImage) observe(`${c.name} カーブ 0 の画面`, { mean: zero.mean.toFixed(1) });
    else if (c.synth === "m1") chk(zero.mean >= 250, `${c.name}: MONOCHROME1: カーブを 0 にすると全部白（出力の白黒が反転。平均 ${zero.mean.toFixed(1)} ≥ 250）`);
    else chk(zero.mean <= 5, `${c.name}: カーブを 0 にすると全部暗い（平均 ${zero.mean.toFixed(1)} ≤ 5）`);
  }
  await fitStamp(main, { lower: lo, upper: hi, height: 1 });
  await main.waitForTimeout(600);
  // 高さ 1 の全面 = 恒等ではなく全部が色帯の上端（Grayscale なら白）
  const one = await viewportStats(main, dims);
  if (one) {
    if (c.colorImage) observe(`${c.name} カーブ 1 の画面`, { mean: one.mean.toFixed(1) });
    else if (c.synth === "m1") chk(one.mean <= 5, `${c.name}: MONOCHROME1: カーブを 1 にすると全部黒（出力の白黒が反転。平均 ${one.mean.toFixed(1)} ≤ 5）`);
    else chk(one.mean >= 200, `${c.name}: カーブを 1 にすると全部明るい（色帯の上端＝白。平均 ${one.mean.toFixed(1)} ≥ 200）`);
  }
  // 既存 LUT（Jet）から色帯 → 色が付く
  await main.getByTestId("lut-reset").click(); // 恒等のカーブ・既定の色帯へ戻す
  await raf(main);
  await main.getByTestId("lut-palette-from").selectOption("Jet");
  await raf(main);
  await main.waitForTimeout(600);
  const jet = await viewportStats(main, dims);
  if (jet) {
    if (c.colorImage) observe(`${c.name} Jet 後の画面`, { colored: jet.colored.toFixed(3) });
    else chk(jet.colored > 0.02, `${c.name}: Jet の色帯で、画面に色が付く（色付きの画素 ${(jet.colored * 100).toFixed(1)}%）`);
  }
  const props = await readProps(main);
  observe(`${c.name} 適用後の colormap`, props[0]?.colormapName ?? "null");
  await main.screenshot({ path: path.join(OUT_DIR, `${c.name}-2d-jet.png`) });
  // 保存（絶対値）→ 設定に単位が入る
  await main.getByTestId("lut-save-name").fill(`mod-${c.name}`);
  const axisSel = await main.getByTestId("lut-save-axis").inputValue();
  observe(`${c.name} 保存の既定の軸`, axisSel);
  await main.getByTestId("lut-save-as").click();
  await main.getByTestId("lut-save-msg").waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);
  const settings = (await (await fetch(`http://localhost:${driver.ports.http}/api/settings`)).json()) as Record<string, string>;
  const key = Object.keys(settings).find((k) => k.startsWith("lut.user.") && settings[k].includes(`mod-${c.name}`));
  if (key) {
    const saved = settings[key];
    observe(`${c.name} 保存された LUT の長さ・軸`, { len: saved.length, axis: /"a":"?[^,}]*/.exec(saved)?.[0] ?? "?", unit: /"u":"[^"]*"/.exec(saved)?.[0] ?? "(単位なし)" });
    check(saved.length <= 4000, `${c.name}: 保存した LUT は 4000 字以内（${saved.length}）`);
  } else check(false, `${c.name}: 保存した LUT が設定に入る`);
  await closeAdv(main);
  if (c.synth === "m1" && trend0) {
    // 組み込み LUT 経路: 「グレースケール（リセット）」を選んでも、MONOCHROME1 の向きが既定と同じ（反転が失われない）
    await main.getByTestId("viewer-lut-button").click();
    await main.getByTestId("lut-dialog").waitFor({ state: "visible", timeout: 10_000 });
    await main.locator('[data-lut="__gray__"]').click();
    await main.getByTestId("lut-apply-button").click();
    await main.waitForTimeout(800);
    const tg = await lrBrightness(main, dims);
    if (tg) check(Math.sign(tg.right - tg.left) === Math.sign(trend0.right - trend0.left) && Math.abs(tg.right - tg.left) > 60, `${c.name}: 組み込みの「グレースケール（リセット）」でも、左右の向きが既定と同じ（${trend0.left.toFixed(0)}→${trend0.right.toFixed(0)} / ${tg.left.toFixed(0)}→${tg.right.toFixed(0)}）`);
    await main.getByTestId("viewer-lut-button").click();
    await main.locator('[data-lut="Jet"]').click();
    await main.getByTestId("lut-apply-button").click();
    await main.waitForTimeout(800);
    const nm = (await readProps(main))[0]?.colormapName ?? "";
    check(/~m1$/.test(nm), `${c.name}: 組み込み LUT（Jet）は、MONOCHROME1 用の反転した colormap で適用される（${nm}）`);
  }

  // ── 3D ──
  if (!c.threeD) return;
  console.log(`  [3D ${c.name}]`);
  let v3d: Page | null = null;
  try {
    v3d = await driver.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
    v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${String(e).slice(0, 200)}`));
    await v3d.getByTestId("viewer3d-mode-slab").waitFor({ timeout: 180_000 });
    await v3d.waitForTimeout(6000);
  } catch (e) {
    notReached(`${c.name}: 3D を開けた`, String(e).slice(0, 160));
    return;
  }
  const lut3d = () =>
    v3d!.evaluate(() => (window as unknown as { __graphyDebug: { getLut3d(): { rgba: number[]; range: [number, number] } | null } }).__graphyDebug.getLut3d());
  const b3 = await lut3d();
  if (!b3) {
    notReached(`${c.name}: 3D の LUT を読めた`, "getLut3d() が null");
  } else {
    observe(`${c.name} 3D のスカラー範囲`, b3.range);
    await v3d.getByTestId("viewer3d-opacity-curve-button").click();
    await v3d.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
    const r3 = await readRangeUnit(v3d);
    observe(`${c.name} 3D の詳細設定の範囲`, r3.text);
    check(Math.abs(r3.lo - b3.range[0]) <= tol(r3.lo, r3.hi) && Math.abs(r3.hi - b3.range[1]) <= tol(r3.lo, r3.hi), `${c.name}: 3D のエディタの範囲 = ボリュームのスカラー範囲`, { r3, range: b3.range });
    check(Math.abs(b3.range[0] - J.min) <= tol(r3.lo, r3.hi) && Math.abs(b3.range[1] - J.max) <= tol(r3.lo, r3.hi), `${c.name}: 3D のスカラー範囲 = 校正値の全体の最小・最大（期待 ${J.min.toFixed(1)} … ${J.max.toFixed(1)}）`, { range: b3.range });
    await v3d.getByTestId("lut-palette-from").selectOption("Jet");
    await v3d.waitForTimeout(600);
    const aJet = await lut3d();
    let spread = 0;
    if (aJet) for (let i = 0; i < 256; i++) spread = Math.max(spread, Math.max(aJet.rgba[i * 4], aJet.rgba[i * 4 + 1], aJet.rgba[i * 4 + 2]) - Math.min(aJet.rgba[i * 4], aJet.rgba[i * 4 + 1], aJet.rgba[i * 4 + 2]));
    check(spread > 100, `${c.name}: 3D（VR）で Jet の色帯が色関数に反映される（色の広がり ${spread}）`);
    await v3d.getByTestId("lut-advanced-close").click();
    await v3d.waitForTimeout(500);
    for (const m of ["mip", "minip", "ortho", "slab"] as const) {
      await v3d.getByTestId(`viewer3d-mode-${m}`).click();
      await v3d.waitForTimeout(1000);
      const a = await lut3d();
      let sp = 0;
      if (a) for (let i = 0; i < 256; i++) sp = Math.max(sp, Math.max(a.rgba[i * 4], a.rgba[i * 4 + 1], a.rgba[i * 4 + 2]) - Math.min(a.rgba[i * 4], a.rgba[i * 4 + 1], a.rgba[i * 4 + 2]));
      check(sp > 100, `${c.name}: ${m.toUpperCase()} でも色が外れない（色の広がり ${sp}）`);
    }
    // 階調カーブのモード（MIP）: 右ドラッグで W/L を変えたあと、最初の編集（［リセット］＝窓の形）の前後で、色関数が変わらない
    await v3d.getByTestId("viewer3d-mode-mip").click();
    await v3d.waitForTimeout(800);
    // ここまでで適用した自作 LUT（Jet）を外し、素のグレースケール（W/L だけ）から始める
    await v3d.getByTestId("viewer3d-lut-button").click();
    await v3d.locator('[data-lut="__gray__"]').click();
    await v3d.getByTestId("lut-apply-button").click();
    await v3d.waitForTimeout(700);
    const cvs = (await v3d.locator("canvas").first().boundingBox())!;
    await v3d.mouse.move(cvs.x + cvs.width / 2, cvs.y + cvs.height / 2);
    await v3d.mouse.down({ button: "right" });
    await v3d.mouse.move(cvs.x + cvs.width / 2 + 60, cvs.y + cvs.height / 2 - 40, { steps: 6 });
    await v3d.mouse.up({ button: "right" });
    await v3d.waitForTimeout(600);
    const wA = await lut3d();
    await v3d.getByTestId("viewer3d-opacity-curve-button").click();
    await v3d.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
    await v3d.getByTestId("lut-reset").click();
    await v3d.waitForTimeout(700);
    const wB = await lut3d();
    if (wA && wB) {
      let worst = 0;
      for (let i = 0; i < 256; i++) for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(wA.rgba[i * 4 + k] - wB.rgba[i * 4 + k]));
      const flat = wA.rgba.every((v, i) => i % 4 === 3 || v === wA.rgba[0]);
      // 既定の色帯 = Grayscale の 8 帯（なめらか）は、両端から 3/16 の範囲で元の線形グレーと最大 16/255 ずれる（既知の近似。lutProfileCheck と同じ許容 ≤ 18）
      check(!flat && worst <= 16, `${c.name}: MIP で W/L を変えたあと、最初の編集の前後で色関数がほぼ変わらない（最大差 ${worst} ≤ 16。変えていなければ全部同じ値＝検査が空振り: ${flat}）`);
    }
    await v3d.getByTestId("lut-advanced-close").click();
    await v3d.getByTestId("viewer3d-mode-vr").click();
    await v3d.waitForTimeout(800);
    await v3d.screenshot({ path: path.join(OUT_DIR, `${c.name}-3d.png`) });
  }
  await v3d.evaluate(() => window.close());
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const want = process.argv.slice(2);
  const cases = want.length ? CASES.filter((c) => want.includes(c.name)) : CASES;
  const driver = new DesktopDriver();
  await driver.start();
  const errors = collectPageErrors(driver.app);
  try {
    const left = Object.keys((await (await fetch(`http://localhost:${driver.ports.http}/api/settings`)).json()) as Record<string, string>).filter((k) => k.startsWith("lut.user."));
    await fetch(`http://localhost:${driver.ports.http}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.fromEntries(left.map((k) => [k, ""]))) });
    for (const c of cases) {
      try {
        await runCase(driver, c);
      } catch (e) {
        check(false, `${c.name}: 例外なく最後まで通る`, String((e as Error)?.stack ?? e).slice(0, 400));
      }
    }
    if (!want.length || want.includes("SYN-MONO1")) notReached("MONOCHROME1 の実データ", "この機械に無い（合成 SYN-MONO1 で代替して測った）");
    notReached("NIfTI（浮動小数）", "取り込みの権利・空きを未確認");
    if (want.length && !want.includes("PT-SUV")) notReached("PET の SUV 校正後（SUV 空間の範囲・カーブ・colormap）", "このケースを指定していない（PT-SUV）");
    notReached("保存した LUT を、別のモダリティ・単位のシリーズへ適用（換算・警告）", "未実装（この版のスパイクは保存まで）");
    check(errors.length === 0, `アプリの全部の窓で pageerror・console.error が出ない（${errors.length} 件）`, errors.slice(0, 5));
    for (const e of errors) console.log(`  [error] ${e}`);
  } finally {
    try {
      const left = Object.keys((await (await fetch(`http://localhost:${driver.ports.http}/api/settings`)).json()) as Record<string, string>).filter((k) => k.startsWith("lut.user."));
      await fetch(`http://localhost:${driver.ports.http}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.fromEntries(left.map((k) => [k, ""]))) });
    } catch {
      /* 後片付けの失敗は結果に含めない */
    }
    // 検査用の取り込みを残さない（次の検査・チェックリストが、最後のケース＝カラー画像などを先頭の検査として拾わないように）
    try {
      await resetDb(driver.ports.http);
    } catch {
      /* 後片付けの失敗は結果に含めない */
    }
    await driver.stop();
  }
}

main()
  .catch((e) => {
    console.log(`  [FAIL] 例外: ${String(e?.stack ?? e).slice(0, 600)}`);
    failures.push("例外");
  })
  .finally(() => {
    console.log(`\n--- 観察 ---\n${observed.join("\n")}`);
    console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
    if (failures.length) console.log(`失敗: ${failures.join(" | ")}`);
    process.exit(failures.length ? 1 : 0);
  });
