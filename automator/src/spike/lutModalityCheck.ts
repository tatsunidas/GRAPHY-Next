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
  suv?: boolean; // PT を SUV 校正してから測る（runSuvCase）
  observeOnly?: boolean; // 4D など、期待をこちらで決められない（範囲・画面の判定を観察に回す）
}
const CASES: Case[] = [
  { name: "CT", src: "../graphy-workspace/GRAPHY-Next/automator/fixtures/ct-basic", modality: "CT", n: 24, unitRe: /HU/, threeD: true },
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
  await v2d.evaluate(() => window.close());
  console.log(`  [3D ${c.name}]`);
  let v3d: Page | null = null;
  try {
    v3d = await driver.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
    await v3d.getByTestId("viewer3d-mode-slab").waitFor({ timeout: 180_000 });
    await v3d.waitForTimeout(6000);
  } catch (e) {
    notReached(`${c.name}: 3D を開けた`, String(e).slice(0, 160));
    return;
  }
  const lut3d = () => v3d!.evaluate(() => (window as unknown as { __graphyDebug: { getLut3d(): { rgba: number[]; range: [number, number] } | null } }).__graphyDebug.getLut3d());
  const b3 = await lut3d();
  if (b3) {
    observe(`${c.name} 3D のスカラー範囲（SUV 校正済みの系列）`, b3.range);
    await v3d.getByTestId("viewer3d-opacity-curve-button").click();
    await v3d.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
    const r4 = await readRangeUnit(v3d);
    observe(`${c.name} 3D の詳細設定の範囲・単位`, r4.text);
    const inSuv = Math.abs(b3.range[1] - J.max * scale) <= Math.max(0.6, b3.range[1] * 0.003);
    const inBq = Math.abs(b3.range[1] - J.max) <= Math.max(0.6, b3.range[1] * 0.003);
    observe(`${c.name} 3D のスカラー範囲は`, inSuv ? "SUV 空間" : inBq ? "Bq/ml 空間（校正が 3D に反映されていない）" : "どちらでもない");
    check(Math.abs(r4.hi - b3.range[1]) <= Math.max(0.6, r4.hi * 0.003), `${c.name}: 3D のエディタの範囲 = ボリュームのスカラー範囲`, { r4, range: b3.range });
    await v3d.getByTestId("lut-advanced-close").click();
  } else notReached(`${c.name}: 3D の LUT を読めた`, "getLut3d() が null");
  await v3d.evaluate(() => window.close());
}

async function runCase(driver: DesktopDriver, c: Case): Promise<void> {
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
    else chk(zero.mean <= 5, `${c.name}: カーブを 0 にすると全部暗い（平均 ${zero.mean.toFixed(1)} ≤ 5）`);
  }
  await fitStamp(main, { lower: lo, upper: hi, height: 1 });
  await main.waitForTimeout(600);
  // 高さ 1 の全面 = 恒等ではなく全部が色帯の上端（Grayscale なら白）
  const one = await viewportStats(main, dims);
  if (one) {
    if (c.colorImage) observe(`${c.name} カーブ 1 の画面`, { mean: one.mean.toFixed(1) });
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
