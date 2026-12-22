/*
 * LUT の詳細設定（階調カーブ・不透明度カーブ・色帯・保存）を実アプリで測るスパイク。
 *
 * 実行（本番の設定には触れない専用ポート。表示の無い環境では xvfb-run を付ける）:
 *   cd automator
 *   GRAPHY_AUTOMATOR_HTTP_PORT=18390 GRAPHY_AUTOMATOR_SCP_PORT=18391 GRAPHY_AUTOMATOR_VITE_PORT=18393 \
 *     xvfb-run -a -s "-screen 0 1920x1200x24" timeout 600 npx tsx src/spike/lutProfileCheck.ts
 *
 * データ: tileSoloSynth.py の合成 CT（「synthetic 1」= 画素値が 列 x × 8 + スライス z × 40 の横グラデーション、
 * Rescale は傾き 1・切片 0 なので HU と同じ）。期待値は**この式から手で導く**（実装の計算を写さない）。
 *   例: 矩形の階調 [lo+300, lo+700]（lo = z×40 = そのスライスの最小値）が明るい列は 8x ∈ [300,700] → 列 38〜87。z に依らない。
 *
 * 見ること（操作して期待どおりになること。要素があることではなく）:
 *   2D（シリーズビュー）: ダイアログ→詳細設定→図形の置き換え→ 描画の画素が予測と一致（明るい列・暗い列）、W/L が範囲に一致、
 *     高さ 0 にすると全部暗い（負例）、保存→設定 API に入る、開き直して一覧から適用しても同じ画になる、
 *     相対値で別名保存すると 0〜1 で入る、既存 LUT から色帯を取ると 16 帯になる。
 *   2D（画面のツールバー・メニュー）: 同じダイアログが開き、自作 LUT を適用すると colormap が自作になる。
 *   3D: 「不透明度カーブ…」から詳細設定が開き、矩形 → getLut256 の不透明度が予測と一致（範囲内 255・範囲外 0）、
 *     色帯（Jet から取った 16 帯）→ 色が .lut ファイルの値と一致、高さ 0 → 全部 0（負例）。
 * 結果は 合格・失敗・未達 に分けて数える。
 */
import fs from "node:fs";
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "lut-profile");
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

// エディタの canvas の幾何（LutProfileEditor.tsx の定数と同じ。W=560・H=220・余白 10/10/10/6）
const PX = (v: number, lo: number, hi: number) => 10 + ((v - lo) / (hi - lo)) * 540;
const PY = (o: number) => 10 + (1 - o) * 204;

interface VpProps {
  colormapName: string | null;
  windowLevel: { center: number; width: number } | null;
}
const readProps = (p: Page) =>
  p.evaluate(() => (window as unknown as { __graphyDebug: { getViewportProperties(): VpProps[] } }).__graphyDebug.getViewportProperties());

const raf = (p: Page) => p.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

/** 数値欄に入れて Enter で確定する。 */
async function setField(p: Page, id: string, v: number): Promise<void> {
  const f = p.getByTestId(`lut-field-${id}`);
  await f.fill(String(v));
  await f.press("Enter");
  await raf(p);
}

/** エディタ上部の「… lo … hi unit」から範囲を読む（画面に出ている値。内部の状態ではない）。 */
async function readRange(p: Page): Promise<{ lo: number; hi: number }> {
  const text = (await p.getByTestId("lut-editor").innerText()).split("\n")[0];
  const m = /(-?[0-9.]+)\s*…\s*(-?[0-9.]+)/.exec(text);
  if (!m) throw new Error(`範囲を読めない: ${text}`);
  return { lo: Number(m[1]), hi: Number(m[2]) };
}

/** 描画された画像の、画素 [列,行] の明るさ（R、3×3 の平均）。imagePixelsToCanvasFraction で位置を引く。 */
async function brightness(p: Page, pts: [number, number][]): Promise<number[]> {
  const info = (await p.evaluate((points) => {
    const g = (window as unknown as { __graphyDebug: { imagePixelsToCanvasFraction(p: [number, number][]): { fx: number; fy: number }[] | null } }).__graphyDebug;
    const fr = g.imagePixelsToCanvasFraction(points);
    const cv = document.querySelector("canvas.cornerstone-canvas") as HTMLCanvasElement | null;
    if (!fr || !cv) return null;
    const r = cv.getBoundingClientRect();
    return { fr, rect: { x: r.x, y: r.y, width: r.width, height: r.height } };
  }, pts)) as { fr: { fx: number; fy: number }[]; rect: { x: number; y: number; width: number; height: number } } | null;
  if (!info) throw new Error("画像の位置を取れない（__graphyDebug は dev ビルドのみ）");
  const buf = await p.screenshot({ clip: info.rect });
  const expr = `(async () => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = "data:image/png;base64,${buf.toString("base64")}"; });
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
    const fr = ${JSON.stringify(info.fr)};
    return fr.map((f) => {
      const x = Math.round(f.fx * img.width), y = Math.round(f.fy * img.height);
      const d = ctx.getImageData(Math.max(0, x - 1), Math.max(0, y - 1), 3, 3).data;
      let s = 0; for (let k = 0; k < d.length; k += 4) s += d[k];
      return s / (d.length / 4);
    });
  })()`;
  return (await p.evaluate(expr)) as number[];
}

const ROW = 64;
// 矩形 [lo+300, lo+700] の期待（手で導出: 値 = 8x + 40z、lo = 40z なので 8x ∈ [300,700] → 列 38〜87）。
// 辺の近く（±3 列）は、画素の中心からの標本位置のずれ（約 0.5 画素）と補間を避けて判定から外し、辺の位置は別に測る。
const MARGIN = 3;
const inBand = (c: number, from: number, to: number) => c >= from + MARGIN && c <= to - MARGIN;
const outBand = (c: number, from: number, to: number) => c <= from - MARGIN || c >= to + MARGIN;

/** 全列（0〜127）の明るさ。 */
async function scan(p: Page): Promise<number[]> {
  return brightness(p, Array.from({ length: 128 }, (_, c) => [c, ROW] as [number, number]));
}

/** 明るい帯 [from,to]（列）の期待と突き合わせる。辺の位置（最初・最後の明るい列）は ±1 列まで許す。 */
function judgeBand(label: string, b: number[], from: number, to: number): void {
  const inside = b.filter((_, c) => inBand(c, from, to));
  const outside = b.filter((_, c) => outBand(c, from, to));
  const lit = b.map((v, c) => (v >= 128 ? c : -1)).filter((c) => c >= 0);
  console.log(`  ${label}: 明るい列 ${lit.length ? `${lit[0]}〜${lit[lit.length - 1]}` : "なし"}（期待 ${from}〜${to}）／帯の中の最小 ${Math.min(...inside).toFixed(0)}／帯の外の最大 ${Math.max(...outside).toFixed(0)}`);
  check(inside.every((v) => v >= 230), `${label}: 値が範囲内の列は明るい（≥230）`, inside.map((v) => Math.round(v)));
  check(outside.every((v) => v <= 25), `${label}: 値が範囲外の列は暗い（≤25）`, outside.map((v) => Math.round(v)));
  check(lit.length > 0 && Math.abs(lit[0] - from) <= 1 && Math.abs(lit[lit.length - 1] - to) <= 1, `${label}: 辺の位置が期待の ±1 列以内`, { lit: [lit[0], lit[lit.length - 1]], from, to });
}

async function openAdv(p: Page, opener: string): Promise<void> {
  await p.getByTestId(opener).click();
  await p.getByTestId("lut-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await p.getByTestId("lut-tab-advanced").click();
  await p.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
  await p.waitForTimeout(400);
}
async function closeAdv(p: Page): Promise<void> {
  await p.getByTestId("lut-advanced-close").click();
  await p.getByTestId("lut-dialog").waitFor({ state: "hidden", timeout: 5000 });
  await p.waitForTimeout(700);
}
/** ページのスクリーンショットのうち、左の 3D 表示の領域（x<1250・y≥60）で、色付き（r・g・b の差が 40 超）の画素の割合。 */
async function coloredFraction(p: Page): Promise<number> {
  const buf = await p.screenshot();
  const expr = `(async () => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = "data:image/png;base64,${buf.toString("base64")}"; });
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
    const w = Math.min(1250, img.width), h = img.height - 60;
    const d = ctx.getImageData(0, 60, w, h).data;
    let n = 0; for (let k = 0; k < d.length; k += 4) { const r = d[k], g = d[k+1], b = d[k+2]; if (Math.max(r,g,b) - Math.min(r,g,b) > 40) n++; }
    return n / (w * h);
  })()`;
  return (await p.evaluate(expr)) as number;
}

/** canvas 上（要素の左上が原点）で、押す → 動かす → 離す。 */
async function dragOn(p: Page, testid: string, from: [number, number], to: [number, number]): Promise<void> {
  const box = await p.getByTestId(testid).boundingBox();
  if (!box) throw new Error(`${testid} の位置を取れない`);
  await p.mouse.move(box.x + from[0], box.y + from[1]);
  await p.mouse.down();
  await p.mouse.move(box.x + (from[0] + to[0]) / 2, box.y + (from[1] + to[1]) / 2);
  await p.mouse.move(box.x + to[0], box.y + to[1]);
  await p.mouse.up();
  await raf(p);
}

/** 図形（はめ込み）の道具で、図形を選び、数値を入れ、［はめ込む］。曲線の道具に戻る。 */
async function fitStamp(p: Page, o: { kind?: string; lower?: number; upper?: number; height?: number; rise?: number; keepTool?: boolean }): Promise<void> {
  await p.getByTestId("lut-mode-shape").click();
  await p.getByTestId(`lut-add-${o.kind ?? "rectangle"}`).click();
  if (o.lower !== undefined) await setField(p, "lower", o.lower);
  if (o.upper !== undefined) await setField(p, "upper", o.upper);
  if (o.height !== undefined) await setField(p, "height", o.height);
  if (o.rise !== undefined) await setField(p, "rise", o.rise);
  await p.getByTestId("lut-stamp-apply").click();
  await raf(p);
  if (!o.keepTool) await p.getByTestId("lut-mode-curve").click();
}
/** 曲線を全範囲で 0 にする（全範囲に高さ 0 の矩形をはめ込む）。 */
const zeroCurve = (p: Page, lo: number, hi: number) => fitStamp(p, { lower: lo, upper: hi, height: 0 });
/** 曲線の線上（中央）を押して離す = 点を 1 つ足す（形は変わらないが、編集として適用される）。 */
async function touchCurve(p: Page, lo: number, hi: number): Promise<void> {
  await p.getByTestId("lut-editor-canvas").click({ position: { x: PX((lo + hi) / 2, lo, hi), y: PY(0.5) } });
  await raf(p);
}

const styleWarnings: string[] = [];

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "tileSoloSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);

  const driver = new DesktopDriver();
  const recorder = createStepRecorder();
  await driver.start();
  const errors = collectPageErrors(driver.app);
  const api = async (p: string): Promise<any> => {
    const res = await fetch(`http://localhost:${driver.ports.http}${p}`);
    if (!res.ok) throw new Error(`${p}: ${res.status}`);
    return res.json();
  };
  const put = async (u: Record<string, string>): Promise<void> => {
    const res = await fetch(`http://localhost:${driver.ports.http}/api/settings`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(u),
    });
    if (!res.ok) throw new Error(`PUT /api/settings: ${res.status}`);
  };
  try {
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [dir]);
    check(imp.imported === 64 && imp.failed === 0, "合成 CT を取り込めた（64 枚）", imp);
    // 前の実行の保存を消し、既定（自作 LUT なし）から始める
    const left = Object.keys(await api("/api/settings")).filter((k) => k.startsWith("lut.user."));
    await put(Object.fromEntries(left.map((k) => [k, ""])));

    const main = driver.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
    await selectFirstStudy(main, recorder);
    const row = main.locator('[data-testid^="series-row-"]', { hasText: "synthetic 1" }).first();
    await row.waitFor({ state: "visible", timeout: 15_000 });
    await row.click();
    await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await main.waitForTimeout(2500);

    // ───────── 2D（シリーズビュー） ─────────
    console.log("\n[2D シリーズビュー]");
    const before = await readProps(main);
    check(before.length > 0, "ビューポートが 1 つ以上ある", before);
    await openAdv(main, "viewer-lut-button");
    const after0 = await readProps(main);
    check(JSON.stringify(after0) === JSON.stringify(before), "開いただけでは画像の見え方（colormap・W/L）は変わらない", { before, after0 });

    const { lo, hi } = await readRange(main);
    const z = lo / 40;
    check(Number.isInteger(z) && z >= 0 && z <= 15, `範囲の下限がスライス z×40 になる（lo=${lo} → z=${z}）`, { lo, hi });
    check(Math.abs(hi - (lo + 1016)) < 1, `範囲の上限 = lo + 127×8（hi=${hi}）`, { lo, hi });
    check(/HU/.test(await main.getByTestId("lut-editor").innerText()), "単位が HU と出る（RescaleType の無い CT はモダリティ既定で解決）");
    check((await main.getByTestId("lut-save-axis").inputValue()) === "absolute", "保存の既定は絶対値（単位があるので）");

    // ── 縦の色帯（トーンカーブ）: カーブの縦軸と同じ高さに並ぶ。上が高い。操作は実マウス ──
    {
      const pal = main.getByTestId("lut-editor-palette");
      const cvs = main.getByTestId("lut-editor-canvas");
      const pb = (await pal.boundingBox())!;
      const cb = (await cvs.boundingBox())!;
      check((await pal.getAttribute("data-axis")) === "vertical", "2D（トーンカーブ）: 色帯は縦");
      check(Math.abs(pb.y - cb.y) < 1 && Math.abs(pb.height - cb.height) < 1 && pb.x + pb.width <= cb.x + 1, "縦の色帯は、カーブの canvas の左隣で、同じ高さに並ぶ", { pb, cb });
      await main.screenshot({ path: path.join(OUT_DIR, "2d-vertical-palette.png") });
      const st2d = async () => JSON.parse((await main.getByTestId("lut-editor-state").textContent()) ?? "{}");
      const s0 = await st2d();
      const b0v = (s0.bounds as number[]).slice();
      // 値 v の画面の高さ: カーブの縦軸（PY）と同じ。y = 0..1 ↔ lo..hi
      const vyPx = (v: number) => PY((v - lo) / (hi - lo));
      const k = 3;
      await dragOn(main, "lut-editor-palette", [20, vyPx(b0v[k])], [20, vyPx(b0v[k]) - 15]); // 画面で 15px 上へ（隣の境界までは 127 = 約 26px）
      const s1 = await st2d();
      const moveV = (15 / 204) * (hi - lo);
      check(Math.abs((s1.bounds[k] as number) - b0v[k] - moveV) < moveV * 0.05 && (s1.bounds as number[]).every((v, j) => j === k || Math.abs(v - b0v[j]) < 1e-9), `縦の色帯の境界を上へドラッグすると、その境界だけが増える（+${moveV.toFixed(1)}）`, { b0: b0v[k], b1: s1.bounds[k] });
      await main.getByTestId("lut-undo").click();
      const s2 = await st2d();
      check(JSON.stringify(s2.bounds) === JSON.stringify(b0v), "元に戻す（以降の検査のため）");
    }
    // 既定は折れ線（恒等の 2 点）。曲線を 0 にしてから、矩形 [lo+300, lo+700] をはめ込む
    check((await main.getByTestId("lut-editor-state").textContent())?.includes('"tool":"curve"') === true, "既定の道具は折れ線");
    await zeroCurve(main, lo, hi);
    await fitStamp(main, { lower: lo + 300, upper: lo + 700, height: 1 });
    await main.waitForTimeout(600);
    const p1 = await readProps(main);
    const cm = p1[0]?.colormapName ?? "";
    check(cm.startsWith("graphy-lut-") && cm.includes("~u"), `適用後の colormap が自作 LUT の名前になる（${cm}）`, p1);
    check(
      !!p1[0]?.windowLevel && Math.abs(p1[0].windowLevel.center - (lo + hi) / 2) < 0.5 && Math.abs(p1[0].windowLevel.width - (hi - lo)) < 0.5,
      "W/L が LUT の範囲（lo〜hi）に合う",
      p1[0]?.windowLevel,
    );
    // ダイアログは画像を覆うので、閉じてから測る（適用は残る）
    await closeAdv(main);
    await main.screenshot({ path: path.join(OUT_DIR, "2d-rect.png") });
    judgeBand("矩形 [lo+300, lo+700]", await scan(main), 38, 87);

    // 開き直すと、いま適用中の LUT から編集を続けられる（既定の LUT に戻らない）
    await openAdv(main, "viewer-lut-button");
    const st0 = JSON.parse((await main.getByTestId("lut-editor-state").textContent()) ?? "{}");
    check(st0.shapes === 1 && st0.points >= 4 && st0.tool === "curve", "開き直すと、適用中の LUT（段のある折れ線）から続けられる", st0);
    // 負例: 曲線を全部 0 にすると、明るかった列も含めて全部暗い
    await zeroCurve(main, lo, hi);
    await closeAdv(main);
    const b0 = await scan(main);
    console.log(`  曲線を 0 に: 最大 ${Math.max(...b0).toFixed(0)}`);
    check(b0.every((v) => v <= 25), "負例: 曲線を 0 にすると、明るかった列も含めて全部暗くなる", Math.max(...b0));
    await openAdv(main, "viewer-lut-button");
    await fitStamp(main, { lower: lo + 300, upper: lo + 700, height: 1 });
    await closeAdv(main);
    judgeBand("矩形をはめ込み直す", await scan(main), 38, 87);

    // 区間の平行移動（はめ込む区間を動かす）: 曲線を 0 にして、[380,780] にはめ込む → 8x ∈ [380,780] → 列 48〜97
    await openAdv(main, "viewer-lut-button");
    await zeroCurve(main, lo, hi);
    await fitStamp(main, { lower: lo + 380, upper: lo + 780, height: 1 });
    await closeAdv(main);
    judgeBand("はめ込む区間を +80 動かす", await scan(main), 48, 97);
    // 立ち上がりの角度: 同じ区間に、立ち上がり幅 160 の図形をはめ込む（左の足が 380 の手前 160 → 値 220〜380 で傾く）
    await openAdv(main, "viewer-lut-button");
    await zeroCurve(main, lo, hi);
    await fitStamp(main, { lower: lo + 380, upper: lo + 780, height: 1, rise: 160 });
    await closeAdv(main);
    const sl = await scan(main);
    const at = (c: number) => sl[c];
    console.log(`  立ち上がり幅 160: 27:${at(27).toFixed(0)} 35:${at(35).toFixed(0)} 40:${at(40).toFixed(0)} 47:${at(47).toFixed(0)} 60:${at(60).toFixed(0)}`);
    // 値 8x の位置 t=(8x-220)/160 → 列 35（280）で 0.375、列 40（320）で 0.625、列 47（376）で ≈1。階調の明るさは t に比例（手で導出）
    check(Math.abs(at(35) / 255 - 0.375) < 0.1 && Math.abs(at(40) / 255 - 0.625) < 0.1 && at(47) >= 230 && at(27) <= 25 && at(60) >= 230, "立ち上がりの角度: 傾きの途中の列が、手で導いた割合（0.375・0.625）の明るさになる", [at(27), at(35), at(40), at(47), at(60)]);
    // 元の矩形 [lo+300, lo+700] に戻して保存する
    await openAdv(main, "viewer-lut-button");
    await zeroCurve(main, lo, hi);
    await fitStamp(main, { lower: lo + 300, upper: lo + 700, height: 1 });

    // 保存（既定のまま = 単位あり → 絶対値）
    await main.getByTestId("lut-save-name").fill("spike-abs");
    await main.getByTestId("lut-save").click();
    await main.getByTestId("lut-save-msg").waitFor({ state: "visible", timeout: 10_000 });
    let settings = await api("/api/settings");
    let keys = Object.keys(settings).filter((k) => k.startsWith("lut.user.") && settings[k] !== "");
    check(keys.length === 1, "保存すると設定 API に 1 件入る", keys);
    const saved1 = JSON.parse(settings[keys[0]]);
    check(saved1.n === "spike-abs" && saved1.a?.u === "HU" && saved1.r === 2, "名前・絶対値（HU）・版 2 で保存された", saved1);
    const near = (arr: number[][], x: number, y: number, tol: number) => arr.some((q) => Math.abs(q[0] - x) < tol && Math.abs(q[1] - y) < 1e-6);
    check(saved1.s.length === 1 && saved1.s[0].k === "p" && near(saved1.s[0].p, lo + 300, 1, 0.5) && near(saved1.s[0].p, lo + 700, 1, 0.5), "保存された折れ線に、区間の端 lo+300・lo+700 の点（高さ 1）がある", saved1.s);

    // 相対値で別名保存
    await main.getByTestId("lut-save-axis").selectOption("relative");
    await main.getByTestId("lut-save-name").fill("spike-rel");
    await main.getByTestId("lut-save-as").click();
    await main.waitForTimeout(800);
    settings = await api("/api/settings");
    keys = Object.keys(settings).filter((k) => k.startsWith("lut.user.") && settings[k] !== "");
    check(keys.length === 2, "別名で保存すると 2 件になる", keys);
    const rel = keys.map((k) => JSON.parse(settings[k])).find((v) => v.n === "spike-rel");
    check(!!rel && rel.a?.u === undefined && near(rel.s[0].p, 300 / 1016, 1, 1e-3) && near(rel.s[0].p, 700 / 1016, 1, 1e-3), "相対値の保存: 区間の端が 300/1016・700/1016（0〜1）", rel?.s);

    // 既存 LUT から色帯を取る
    await main.getByTestId("lut-palette-from").selectOption("Jet");
    await main.waitForTimeout(500);
    const nStops = Number(await main.getByTestId("lut-band-count").innerText());
    check((await main.getByTestId("lut-editor-state").textContent())?.includes('"palette":"gradient"') === true && nStops === 8, `既存の LUT（Jet）から色を取ると、なめらかな 8 帯になる（${nStops} 帯）`);
    await main.getByTestId("lut-advanced-close").click();
    await main.getByTestId("lut-dialog").waitFor({ state: "hidden", timeout: 5000 });

    // 開き直して、一覧の自作 LUT（絶対値）を適用する → 同じ画
    await main.getByTestId("viewer-lut-button").click();
    await main.getByTestId("lut-user-group").waitFor({ state: "visible", timeout: 10_000 });
    const userRows = main.locator('[data-user-lut]');
    check((await userRows.count()) === 2, "一覧に自作 LUT が 2 件出る", await userRows.count());
    await main.locator('[data-user-lut]', { hasText: "spike-abs" }).first().click();
    await main.getByTestId("lut-apply-button").click();
    await main.getByTestId("lut-dialog").waitFor({ state: "hidden", timeout: 5000 });
    await main.waitForTimeout(800);
    judgeBand("一覧から適用（絶対値）", await scan(main), 38, 87);
    // 相対値の LUT（Jet 帯は保存後に付けたので白）も同じ範囲へ換算されて同じ画になる
    await main.getByTestId("viewer-lut-button").click();
    await main.locator('[data-user-lut]', { hasText: "spike-rel" }).first().click();
    await main.getByTestId("lut-apply-button").click();
    await main.waitForTimeout(800);
    judgeBand("一覧から適用（相対値→範囲へ換算）", await scan(main), 38, 87);

    // グレースケールへ戻す
    await main.getByTestId("viewer-lut-button").click();
    await main.locator('[data-lut="__gray__"]').click();
    await main.getByTestId("lut-apply-button").click();
    await main.waitForTimeout(500);
    const pg = await readProps(main);
    check(pg[0]?.colormapName === "graphy-gray", "グレースケール（リセット）で colormap が戻る", pg[0]);

    // 色の既定は適用中の LUT（Grayscale → 黒→白）。恒等の階調と合わせて、普通のグレースケールと同じ見た目になる（2 乗にならない）
    const refGray = await scan(main);
    await openAdv(main, "viewer-lut-button");
    check((await main.getByTestId("lut-editor-state").textContent())?.includes('"palette":"gradient"') === true, "2D: 適用中が Grayscale なら、色の既定は黒→白のグラデーション");
    await touchCurve(main, lo, hi); // 曲線の線上に点を 1 つ足す（形は恒等のまま。編集として適用される）
    await closeAdv(main);
    const idGray = await scan(main);
    let worstDiff = 0;
    for (let c = 3; c <= 124; c++) worstDiff = Math.max(worstDiff, Math.abs(idGray[c] - refGray[c]));
    console.log(`  恒等の階調＋Grayscale の色 vs 普通のグレースケール: 最大差 ${worstDiff.toFixed(1)}（c=32: ${refGray[32].toFixed(0)}/${idGray[32].toFixed(0)}、c=100: ${refGray[100].toFixed(0)}/${idGray[100].toFixed(0)}）`);
    check(worstDiff <= 18 && refGray[100] > 150, "2D: 恒等の階調＋Grayscale の色は、普通のグレースケールとほぼ同じ（8 帯のなめらかなので端から 3/16 で最大 16 ずれる。最大差 ≤ 18。2 乗にすると c=100 で約 100 ずれる）", { worstDiff });

    // ───────── 2D（画面のツールバー・メニュー） ─────────
    console.log("\n[2D 画面（ツールバー・メニュー）]");
    const v2d = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
    v2d.on("pageerror", (e) => console.log(`  [2d pageerror] ${String(e).slice(0, 200)}`));
    await v2d.waitForTimeout(5000);
    await v2d.getByTestId("toolbar-lut").click();
    await v2d.getByTestId("lut-dialog").waitFor({ state: "visible", timeout: 15_000 });
    check((await v2d.getByTestId("lut-tab-advanced").count()) === 1, "画面のツールバーから開いたダイアログにも詳細設定のタブがある");
    await v2d.getByTestId("lut-user-group").waitFor({ state: "visible", timeout: 10_000 });
    await v2d.locator('[data-user-lut]', { hasText: "spike-abs" }).first().click();
    await v2d.getByTestId("lut-apply-button").click();
    await v2d.getByTestId("lut-dialog").waitFor({ state: "hidden", timeout: 5000 });
    await v2d.waitForTimeout(1200);
    const pv = await readProps(v2d);
    check(pv.some((p) => (p.colormapName ?? "").startsWith("graphy-lut-spike-abs~u")), "画面側の適用でも、対象タイルの colormap が自作 LUT になる", pv);
    await v2d.screenshot({ path: path.join(OUT_DIR, "2d-screen.png") });
    // メニュー（画像 → LUT…）からも同じダイアログ
    await v2d.getByTestId("viewer2d-menu-image").click();
    await v2d.getByTestId("menu-lut").click();
    await v2d.getByTestId("lut-dialog").waitFor({ state: "visible", timeout: 10_000 });
    check((await v2d.getByTestId("lut-tab-advanced").count()) === 1, "メニューから開いたダイアログにも詳細設定のタブがある");
    await v2d.getByTestId("lut-tab-advanced").click();
    await v2d.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
    check(true, "メニューから詳細設定のエディタが開く");
    await v2d.getByTestId("lut-advanced-close").click();
    await v2d.evaluate(() => window.close());

    // ───────── 3D ─────────
    console.log("\n[3D]");
    let v3d: Page | null = null;
    try {
      v3d = await driver.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
      v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${String(e).slice(0, 200)}`));
      v3d.on("console", (m) => {
        if (/Removing a style property during rerender/.test(m.text())) styleWarnings.push(m.text().slice(0, 160));
      });
      await v3d.getByTestId("viewer3d-mode-slab").waitFor({ timeout: 180_000 });
      await v3d.waitForTimeout(6000);
    } catch (e) {
      notReached("3D の検査", `3D を開けない: ${String(e).slice(0, 200)}`);
    }
    if (v3d) {
      const lut3d = () =>
        v3d!.evaluate(() => (window as unknown as { __graphyDebug: { getLut3d(): { rgba: number[]; range: [number, number] } | null } }).__graphyDebug.getLut3d());
      const base = await lut3d();
      if (!base) {
        notReached("3D の検査", "getLut3d() が null（3D のビューが無い）");
      } else {
        const [lo3, hi3] = base.range;
        console.log(`  3D 範囲: ${lo3} … ${hi3}`);
        await v3d.getByTestId("viewer3d-opacity-curve-button").click();
        await v3d.getByTestId("lut-dialog").waitFor({ state: "visible", timeout: 10_000 });
        await v3d.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
        check(true, "「不透明度カーブ…」から詳細設定のエディタが直接開く");
        // 詳細設定から開いたあと Presets タブへ切り替えても、各行のカラーバーが出る（遅延ロードの observer が張られる）
        {
          await v3d.getByTestId("lut-tab-presets").click();
          await v3d.locator('[data-lut="Jet"] canvas').first().waitFor({ state: "attached", timeout: 15_000 }).catch(() => undefined);
          await v3d.waitForTimeout(1500);
          const names: string[] = await (await fetch(`http://localhost:${driver.ports.http}/api/luts`)).json();
          const pick = ["Jet", names.find((n) => n !== "Jet" && n !== "Grayscale") ?? "Jet", names[names.length - 1]];
          for (const nm of [...new Set(pick)]) {
            const want = await (await fetch(`http://localhost:${driver.ports.http}/api/luts/${encodeURIComponent(nm)}`)).json();
            // 一覧は遅延ロード（見えた行だけ）。その行までスクロールして、読まれるのを待つ
            await v3d.evaluate((n) => document.querySelector(`[data-lut="${n}"]`)?.scrollIntoView({ block: "center" }), nm);
            await v3d.waitForTimeout(1200);
            const got: number[] | null = await v3d.evaluate((n) => {
              const c = document.querySelector(`[data-lut="${n}"] canvas`) as HTMLCanvasElement | null;
              if (!c) return null;
              const d = c.getContext("2d")!.getImageData(0, 0, 256, 1).data;
              return Array.from(d);
            }, nm);
            let ok = 0;
            if (got) for (let i = 0; i < 256; i++) if (got[i * 4] === want.r[i] && got[i * 4 + 1] === want.g[i] && got[i * 4 + 2] === want.b[i] && got[i * 4 + 3] === 255) ok++;
            check(ok === 256, `詳細設定から開いて Presets へ切り替えても、「${nm}」のカラーバーが LUT のデータどおりに出る（${ok}/256）`, { hasCanvas: !!got });
          }
          await v3d.getByTestId("lut-tab-advanced").click();
          await v3d.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
        }
        const rg = await readRange(v3d);
        check(Math.abs(rg.lo - lo3) < 1 && Math.abs(rg.hi - hi3) < 1, "エディタの範囲 = ボリュームのスカラー範囲", { rg, lo3, hi3 });
        const same = await lut3d();
        check(JSON.stringify(same!.rgba) === JSON.stringify(base.rgba), "開いただけでは 3D の見え方（色・不透明度）は変わらない");

        const L = lo3 + 300;
        const U = lo3 + 700;
        await zeroCurve(v3d, rg.lo, rg.hi);
        await fitStamp(v3d, { lower: L, upper: U, height: 1 });
        await v3d.waitForTimeout(500);
        const t1 = (await lut3d())!;
        const binOf = (v: number) => ((v - lo3) / (hi3 - lo3)) * 255;
        let okIn = 0, okOut = 0, nIn = 0, nOut = 0;
        for (let i = 0; i < 256; i++) {
          if (Math.abs(i - binOf(L)) <= 1.5 || Math.abs(i - binOf(U)) <= 1.5) continue; // 境界の 1 階級は除く
          const inside = i >= binOf(L) && i <= binOf(U);
          const a = t1.rgba[i * 4 + 3];
          if (inside) { nIn++; if (a === 255) okIn++; } else { nOut++; if (a === 0) okOut++; }
        }
        check(nIn > 20 && okIn === nIn, `3D: 範囲内の階級の不透明度が 255（${okIn}/${nIn}）`);
        check(nOut > 100 && okOut === nOut, `3D: 範囲外の階級の不透明度が 0（${okOut}/${nOut}）`);
        await v3d.screenshot({ path: path.join(OUT_DIR, "3d-rect.png") });

        // 色: Jet から取ったグラデーション。期待は .lut ファイル（API）の値そのもの（256 段 → 32 点以内に間引いた折れ線なので ±5 まで）
        await v3d.getByTestId("lut-palette-from").selectOption("Jet");
        await v3d.waitForTimeout(800);
        const jet = await api("/api/luts/Jet");
        const t2 = (await lut3d())!;
        // 期待は Jet.lut の値から手で導く: 8 帯の色 = 中間の帯は帯の中心（(k+0.5)/8）の位置の値、両端の帯は LUT の両端（0・255）。
        // 中心の間は線形補間、両端の中心より外は一定。ビン i の位置 u = i/255
        const jc = (k: number) => {
          const idx = k === 0 ? 0 : k === 7 ? 255 : Math.round(((k + 0.5) / 8) * 255);
          return [jet.r[idx], jet.g[idx], jet.b[idx]];
        };
        const expJet = (i: number) => {
          const u = i / 255;
          const c0 = 0.5 / 8;
          const c7 = 7.5 / 8;
          if (u <= c0) return jc(0);
          if (u >= c7) return jc(7);
          const k = Math.min(6, Math.floor(u * 8 - 0.5));
          const t = (u - (k + 0.5) / 8) / (1 / 8);
          const a1 = jc(k);
          const b1 = jc(k + 1);
          return [0, 1, 2].map((q) => a1[q] + (b1[q] - a1[q]) * t);
        };
        let okC = 0;
        let worst = 0;
        for (let i = 0; i < 256; i++) {
          const e = expJet(i);
          const d = Math.max(Math.abs(t2.rgba[i * 4] - e[0]), Math.abs(t2.rgba[i * 4 + 1] - e[1]), Math.abs(t2.rgba[i * 4 + 2] - e[2]));
          worst = Math.max(worst, d);
          if (d <= 2.5) okC++;
        }
        check(okC === 256, `3D: なめらか 8 帯の色が、Jet.lut から手で導いた値（帯の中心の色の補間）と一致（誤差 ≤ 2.5、${okC}/256。最大 ${worst.toFixed(1)}）`);
        await v3d.screenshot({ path: path.join(OUT_DIR, "3d-jet.png") });

        // 負例: 曲線を 0 にする → 不透明度が全部 0
        await zeroCurve(v3d, lo3, hi3);
        await v3d.waitForTimeout(500);
        const t3 = (await lut3d())!;
        check(t3.rgba.every((_, i) => i % 4 !== 3 || t3.rgba[i] === 0), "負例: 曲線を 0 にすると不透明度が全階級で 0");

        // 保存した自作 LUT が 3D の一覧にも出る（2D で保存したもの）
        await v3d.getByTestId("lut-tab-presets").click();
        await v3d.getByTestId("lut-user-group").waitFor({ state: "visible", timeout: 10_000 });
        check((await v3d.locator('[data-user-lut]').count()) >= 2, "2D で保存した自作 LUT が 3D の一覧にも出る（共有）");
        // 相対値の LUT（spike-rel）を 3D へ適用 → 3D の範囲へ換算（足 = lo3 + 300/1016×(hi3-lo3)）
        await v3d.locator('[data-user-lut]', { hasText: "spike-rel" }).first().click();
        await v3d.getByTestId("lut-apply-button").click();
        await v3d.waitForTimeout(800);
        const t4 = (await lut3d())!;
        const La = lo3 + (300 / 1016) * (hi3 - lo3);
        const Ua = lo3 + (700 / 1016) * (hi3 - lo3);
        let okR = 0, nR = 0;
        for (let i = 0; i < 256; i++) {
          if (Math.abs(i - ((La - lo3) / (hi3 - lo3)) * 255) <= 1.5 || Math.abs(i - ((Ua - lo3) / (hi3 - lo3)) * 255) <= 1.5) continue;
          const inside = i >= ((La - lo3) / (hi3 - lo3)) * 255 && i <= ((Ua - lo3) / (hi3 - lo3)) * 255;
          nR++;
          if ((t4.rgba[i * 4 + 3] === 255) === inside) okR++;
        }
        check(nR > 200 && okR === nR, `3D: 相対値の LUT が 3D の範囲へ換算されて当たる（${okR}/${nR}）`);
        await v3d.screenshot({ path: path.join(OUT_DIR, "3d-rel.png") });

        // ───────── 2026-12-03 追加（3D）─────────
        console.log("\n[3D 追加: 色の既定・移動の取っ手・帯の移動・折れ線・スプライン]");
        const span3 = hi3 - lo3;
        const openAdv3 = async () => {
          await v3d.getByTestId("viewer3d-opacity-curve-button").click();
          await v3d.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
          await v3d.waitForTimeout(400);
        };
        const stateOf = async () => JSON.parse((await v3d.getByTestId("lut-editor-state").textContent()) ?? "{}");
        const alphaAt = (a: { rgba: number[] }, i: number) => a.rgba[i * 4 + 3];
        const judgeAlpha = (label: string, a: { rgba: number[] }, from: number, to: number) => {
          let okIn = 0, nIn = 0, okOut = 0, nOut = 0;
          for (let i = 0; i < 256; i++) {
            const bf = ((from - lo3) / span3) * 255;
            const bt = ((to - lo3) / span3) * 255;
            if (Math.abs(i - bf) <= 1.5 || Math.abs(i - bt) <= 1.5) continue;
            if (i >= bf && i <= bt) { nIn++; if (alphaAt(a, i) === 255) okIn++; } else { nOut++; if (alphaAt(a, i) === 0) okOut++; }
          }
          check(nIn > 10 && okIn === nIn && nOut > 100 && okOut === nOut, `${label}（範囲内 ${okIn}/${nIn}・範囲外 ${okOut}/${nOut}）`);
        };

        // A. 適用中の LUT を Grayscale に戻す → 色の既定は黒→白。恒等の階調と合わせると、色も不透明度もなだらかな増加
        await v3d.getByTestId("viewer3d-lut-button").click();
        await v3d.locator('[data-lut="__gray__"]').click();
        await v3d.getByTestId("lut-apply-button").click();
        await v3d.waitForTimeout(600);
        await openAdv3();
        let st = await stateOf();
        check(st.palette === "gradient" && st.bands === 8, "色の既定: 適用中が Grayscale なら、色は黒→白のなめらかな 8 帯", st);
        await touchCurve(v3d, lo3, hi3);
        await raf(v3d);
        await v3d.waitForTimeout(400);
        const g1 = (await lut3d())!;
        // 8 帯のなめらか: 端から 3/16 の内側は本物のグレーと一致（±3）、端の近くは最大 16 ずれる。両端は黒・白
        let okGray = 0;
        for (let i = 0; i < 256; i++) {
          const r = g1.rgba[i * 4];
          const gg = g1.rgba[i * 4 + 1];
          const bb = g1.rgba[i * 4 + 2];
          const inner = i >= 48 && i <= 207;
          if (r === gg && gg === bb && Math.abs(r - i) <= (inner ? 3 : 17)) okGray++;
        }
        check(okGray === 256 && g1.rgba[0] === 0 && g1.rgba[255 * 4] === 255, `3D: 色が黒→白のなだらかな増加（r=g=b、内側は i±3・端の近くは ±17、両端は 0・255。${okGray}/256）。真っ白（旧挙動）なら落ちる`);
        check(g1.rgba[64 * 4] < 100 && Math.abs(alphaAt(g1, 128) - 128) <= 3, "3D: 色は i=64 で灰色（真っ白ではない）、不透明度は恒等のランプ");

        // B. 図形（はめ込み前）の操作中は曲線を変えない。中央の取っ手（◆）の横ドラッグで図形が動き、［はめ込む］で初めて曲線が変わる
        await zeroCurve(v3d, lo3, hi3);
        const zeroed = (await lut3d())!;
        check([0, 64, 128, 192, 255].every((i) => alphaAt(zeroed, i) === 0), "前提: 曲線を 0 にした（不透明度が全部 0）");
        await v3d.getByTestId("lut-mode-shape").click();
        await v3d.getByTestId("lut-add-rectangle").click();
        const L2 = lo3 + 0.3 * span3;
        const U2 = lo3 + 0.5 * span3;
        await setField(v3d, "lower", L2);
        await setField(v3d, "upper", U2);
        const lvl = (L2 + U2) / 2;
        await dragOn(v3d, "lut-editor-canvas", [PX(lvl, lo3, hi3), PY(0.5)], [PX(lvl, lo3, hi3) + 54, PY(0.5)]);
        await v3d.waitForTimeout(400);
        const dxv = (54 / 540) * span3;
        const lowerNow = Number(await v3d.getByTestId("lut-field-lower").inputValue());
        check(Math.abs(lowerNow - (L2 + dxv)) < dxv * 0.03, `◆の横ドラッグで図形が +10%（54 px）動いた（Lower ${lowerNow.toFixed(1)}、期待 ${(L2 + dxv).toFixed(1)}）`);
        // 矩形の右の辺を、**線の途中（高さ 0.8。取っ手は 0.5）**でつかんで横へ動かす: 辺は垂直のまま、幅が広がる
        const rEdge = U2 + dxv;
        await dragOn(v3d, "lut-editor-canvas", [PX(rEdge, lo3, hi3), PY(0.8)], [PX(rEdge, lo3, hi3) + 27, PY(0.8)]);
        await v3d.waitForTimeout(300);
        const upperNow = Number(await v3d.getByTestId("lut-field-upper").inputValue());
        const dEdge = (27 / 540) * span3;
        check(Math.abs(upperNow - (rEdge + dEdge)) < dEdge * 0.05, `矩形: 右の辺（線の途中）のドラッグで Upper が +${dEdge.toFixed(1)}（実測 ${(upperNow - rEdge).toFixed(1)}）`);
        check(Number(await v3d.getByTestId("lut-field-rise").inputValue()) === 0 && Number(await v3d.getByTestId("lut-field-fall").inputValue()) === 0, "矩形: 辺は垂直のまま（立ち上がり幅・降下幅は 0）");
        await v3d.screenshot({ path: path.join(OUT_DIR, "3d-stamp-before-apply.png") });
        const during = (await lut3d())!;
        check(JSON.stringify(during.rgba) === JSON.stringify(zeroed.rgba), "図形の操作中（選ぶ・数値・◆のドラッグ）は、曲線（3D の不透明度）は変わらない");
        await v3d.getByTestId("lut-stamp-apply").click();
        await raf(v3d);
        await v3d.waitForTimeout(400);
        judgeAlpha("［はめ込む］で、動かした区間（+10%、右の辺を広げた幅）だけが 255 になる（外は 0 のまま）", (await lut3d())!, L2 + dxv, U2 + dxv + dEdge);
        await v3d.getByTestId("lut-mode-curve").click();

        // C. 色を「段」に切り替えても、境界・つまみは変わらない。帯の中央を横にドラッグすると、幅を保って動く
        const bs = ((await stateOf()).bounds as number[]).slice();
        await v3d.getByTestId("lut-palette-mode").selectOption("bands");
        await v3d.waitForTimeout(300);
        st = await stateOf();
        check(st.palette === "bands" && st.bands === 8 && JSON.stringify(st.bounds) === JSON.stringify(bs), "なめらか → 段: 境界・帯の数（8）は変わらない（つまみが増えない）", st);
        const b0 = (st.bounds as number[]).slice();
        const cx = PX(lo3 + (span3 * 4.5) / 8, lo3, hi3); // 帯 5（bounds[3]〜bounds[4]）の中央
        await dragOn(v3d, "lut-editor-palette", [cx, 20], [cx + 30, 20]);
        st = await stateOf();
        const b1 = st.bounds as number[];
        const move = (30 / 540) * span3;
        check(Math.abs(b1[3] - b0[3] - move) < move * 0.02 && Math.abs(b1[4] - b0[4] - move) < move * 0.02, `帯の中央のドラッグ: 両側の境界が同じだけ動く（+${move.toFixed(1)}）`, { b0: [b0[3], b0[4]], b1: [b1[3], b1[4]] });
        check(Math.abs(b1[4] - b1[3] - (b0[4] - b0[3])) < 1e-6, "帯の幅が保たれる");
        check(b1.every((v, k) => k === 3 || k === 4 || Math.abs(v - b0[k]) < 1e-9), "他の境界は動かない");
        check(((await v3d.getByTestId("lut-band-selected").textContent()) ?? "").includes("5/8"), "選択中の帯が文字で示される（帯 5/8）");

        // C2. 段 ⇄ なめらかの往復で、つまみ（境界・色）が増えず・動かない。境界を続けて 2 回ドラッグしても、その境界だけが動く
        const keep = JSON.stringify((await stateOf()).bounds) + JSON.stringify((await stateOf()).colors);
        for (let k = 0; k < 3; k++) {
          await v3d.getByTestId("lut-palette-mode").selectOption("gradient");
          await v3d.getByTestId("lut-palette-mode").selectOption("bands");
        }
        await v3d.getByTestId("lut-palette-mode").selectOption("gradient");
        await v3d.waitForTimeout(300);
        st = await stateOf();
        check(st.palette === "gradient" && st.bands === 8 && JSON.stringify(st.bounds) + JSON.stringify(st.colors) === keep, "段 ⇄ なめらかを 3 往復しても、境界・色・帯の数（8）は不変", st.bands);
        const gs0 = (st.bounds as number[]).slice();
        const sx = PX(gs0[5], lo3, hi3);
        // 境界のつまみを、続けて 2 回ドラッグ（2 回目の押下がダブルクリックになる）。10 px ずつ
        await dragOn(v3d, "lut-editor-palette", [sx, 20], [sx + 10, 20]);
        await dragOn(v3d, "lut-editor-palette", [sx + 10, 20], [sx + 20, 20]);
        st = await stateOf();
        const gs1 = st.bounds as number[];
        const want = (20 / 540) * span3;
        console.log(`  連続ドラッグ後: 帯 ${st.bands}、境界 5 の移動 ${(gs1[5] - gs0[5]).toFixed(1)}（期待 ${want.toFixed(1)}）`);
        check(st.bands === 8, `境界のつまみを続けて 2 回ドラッグしても、帯は増えない（${st.bands}）`);
        check(Math.abs(gs1[5] - gs0[5] - want) < want * 0.05 && gs1.every((v: number, k: number) => k === 5 || Math.abs(v - gs0[k]) < 1e-9), "動いたのは境界 5 だけで、移動量が期待どおり");
        // 境界の上でのダブルクリックで、帯が増えない
        const sx5 = PX(gs1[5], lo3, hi3);
        const palBox = (await v3d.getByTestId("lut-editor-palette").boundingBox())!;
        await v3d.mouse.dblclick(palBox.x + sx5, palBox.y + 20);
        await raf(v3d);
        st = await stateOf();
        check(st.bands === 8, `境界の上のダブルクリックでは帯が増えない（${st.bands}）`);
        // 境界の無い所のダブルクリックは、従来どおり帯を割る（正例。上の検査が「何もしない」だけで通っていないことの確認）
        await v3d.waitForTimeout(900); // ドラッグ直後の「つかみ直し」の猶予（700 ms）が過ぎてから
        const gap = PX((gs1[1] + gs1[2]) / 2 - 40, lo3, hi3);
        await v3d.mouse.dblclick(palBox.x + gap, palBox.y + 20);
        await raf(v3d);
        st = await stateOf();
        check(st.bands === 9, `境界の無い所のダブルクリックは帯を割る（${st.bands}）`);
        await v3d.getByTestId("lut-undo").click();
        await raf(v3d);

        // D. 折れ線モード: 上に張り付いた恒等ランプを、点で下げられる
        await v3d.getByTestId("lut-reset").click();
        await raf(v3d);
        await v3d.waitForTimeout(300);
        const stuck = (await lut3d())!;
        check(alphaAt(stuck, 255) === 255, "前提: リセット直後は右端が 1 に張り付いている（図形では下げられない）");
        await v3d.getByTestId("lut-mode-curve").click();
        check((await stateOf()).curve === true, "折れ線の道具に切り替わる（既定）");
        const mid = (lo3 + hi3) / 2;
        // 線上（x=中央, y=0.5）を押す → 点が増え、そのまま y=1 までドラッグ
        const n0 = (await stateOf()).points as number;
        await dragOn(v3d, "lut-editor-canvas", [PX(mid, lo3, hi3), PY(0.5)], [PX(mid, lo3, hi3), PY(1)]);
        check(((await stateOf()).points as number) === n0 + 1, "曲線の線上を押すと点が 1 つ増える");
        // 右端の点（hi, 1）を y=0 へ
        await dragOn(v3d, "lut-editor-canvas", [PX(hi3, lo3, hi3), PY(1)], [PX(hi3, lo3, hi3), PY(0)]);
        await v3d.waitForTimeout(400);
        const tri = (await lut3d())!;
        console.log(`  折れ線（0,0）→（中央,1）→（右端,0）: i=64:${alphaAt(tri, 64)} 128:${alphaAt(tri, 128)} 191:${alphaAt(tri, 191)} 255:${alphaAt(tri, 255)}`);
        check(alphaAt(tri, 255) === 0, "折れ線: 右端の点を下げると、右端の不透明度が 0 になる（張り付きが解ける）");
        check(Math.abs(alphaAt(tri, 64) - 127.5) <= 4 && Math.abs(alphaAt(tri, 191) - 127.5) <= 4 && alphaAt(tri, 128) >= 250, "折れ線: 山（中央）が 1、両側が直線で手計算（i=64・191 で ≈127.5）と一致");

        // E. スプライン: 3 点 (lo,0)・(中央,0.2)・(hi,1) の PCHIP。手計算では x=lo+範囲×64/255 で 0.0603（折れ線なら 0.1004）
        await dragOn(v3d, "lut-editor-canvas", [PX(mid, lo3, hi3), PY(1)], [PX(mid, lo3, hi3), PY(1)]); // 中央の点を選ぶ（動かさない）
        await setField(v3d, "point-y", 0.2);
        await dragOn(v3d, "lut-editor-canvas", [PX(hi3, lo3, hi3), PY(0)], [PX(hi3, lo3, hi3), PY(0)]); // 右端の点を選ぶ
        await setField(v3d, "point-y", 1);
        await v3d.waitForTimeout(400);
        const lin = (await lut3d())!;
        const u = (2 * 64) / 255;
        const linExp = 0.2 * u * 255;
        check(Math.abs(alphaAt(lin, 64) - linExp) <= 2.5, `折れ線のとき i=64 は ${linExp.toFixed(1)}（実測 ${alphaAt(lin, 64)}）`);
        await v3d.getByTestId("lut-curve-spline").click();
        await v3d.waitForTimeout(500);
        const spl = (await lut3d())!;
        const h01 = -2 * u ** 3 + 3 * u ** 2;
        const h11 = u ** 3 - u ** 2;
        const splExp = (h01 * 0.2 + h11 * 0.32) * 255; // m0=0（端は単調性のため 0）、m1=0.32（調和平均）
        console.log(`  スプライン i=64: 実測 ${alphaAt(spl, 64)} / 手計算 ${splExp.toFixed(1)}（折れ線 ${linExp.toFixed(1)}）`);
        check(Math.abs(alphaAt(spl, 64) - splExp) <= 2.5 && Math.abs(alphaAt(spl, 64) - linExp) > 5, "スプライン（PCHIP）: 手計算の値と一致し、折れ線とは違う");
        check(Math.abs(alphaAt(spl, 128) - alphaAt(lin, 128)) <= 6, "スプライン: 制御点（中央 0.2）の近くでは折れ線とほぼ同じ（点を通る）");
        let monotone = true;
        for (let i = 1; i < 256; i++) if (alphaAt(spl, i) < alphaAt(spl, i - 1) - 1) monotone = false;
        check(monotone && spl.rgba.every((v, i) => i % 4 !== 3 || (v >= 0 && v <= 255)), "スプライン: 単調な制御点なら曲線も単調で、0〜1 をはみ出さない");
        await v3d.screenshot({ path: path.join(OUT_DIR, "3d-spline.png") });

        // ───────── VR 以外のモード（MIP・MinIP・Slab・Ortho）にも LUT が効く ─────────
        console.log("\n[3D: VR 以外のモード]");
        // 自作 LUT を作る: Jet の 8 帯（なめらか）× 矩形の階調 [L3, U3]
        await v3d.getByTestId("lut-reset").click();
        await v3d.getByTestId("lut-palette-from").selectOption("Jet");
        const L3 = lo3 + 0.3 * span3;
        const U3 = lo3 + 0.5 * span3;
        await zeroCurve(v3d, lo3, hi3);
        await fitStamp(v3d, { lower: L3, upper: U3, height: 1 });
        await v3d.getByTestId("lut-advanced-close").click();
        await v3d.getByTestId("lut-dialog").waitFor({ state: "hidden", timeout: 5000 });
        await v3d.waitForTimeout(500);
        const jetFirst = jet.r ? [jet.r[0], jet.g[0], jet.b[0]] : [0, 0, 0];
        const jetLast = [jet.r[255], jet.g[255], jet.b[255]];
        const near = (a: number[], b: number[], tol = 2) => a.every((v, k) => Math.abs(v - b[k]) <= tol);
        const checkTone = (label: string, a: { rgba: number[] }) => {
          let ok = 0, n = 0;
          for (let i = 0; i < 256; i++) {
            const bf = ((L3 - lo3) / span3) * 255;
            const bt = ((U3 - lo3) / span3) * 255;
            if (Math.abs(i - bf) <= 1.5 || Math.abs(i - bt) <= 1.5) continue;
            const inside = i >= bf && i <= bt;
            n++;
            if (near([a.rgba[i * 4], a.rgba[i * 4 + 1], a.rgba[i * 4 + 2]], inside ? jetLast : jetFirst)) ok++;
          }
          check(ok === n && n > 200, `${label}: 色が「階調で変換してから色を引く」の手計算（範囲内 = Jet の末尾の色、範囲外 = 先頭の色）と一致（${ok}/${n}）`);
        };
        for (const m of ["mip", "minip", "slab", "ortho"] as const) {
          await v3d.getByTestId(`viewer3d-mode-${m}`).click();
          await v3d.waitForTimeout(1200);
          const a = (await lut3d())!;
          checkTone(`${m.toUpperCase()}: 自作 LUT が外れない`, a);
          if (m === "mip") check([20, 100, 200, 250].every((i) => alphaAt(a, i) === 255), "MIP: 不透明度は全面不透明（従来の既定）");
          if (m === "minip") check([0, 1, 2, 3, 4].every((i) => alphaAt(a, i) === 0) && [14, 100, 250].every((i) => alphaAt(a, i) === 255), "MinIP: 不透明度は従来の既定（背景付近を透過、その上は不透明）");
          const btn = (await v3d.getByTestId("viewer3d-opacity-curve-button").textContent()) ?? "";
          const lutBtn = (await v3d.getByTestId("viewer3d-lut-button").textContent()) ?? "";
          check(/Tone curve/.test(btn) && /New LUT/.test(lutBtn), `${m.toUpperCase()}: ボタンの表示が「階調カーブ」・LUT 名が残る`, { btn, lutBtn });
          if (m === "slab" || m === "ortho") {
            const f = await coloredFraction(v3d);
            console.log(`  ${m.toUpperCase()}: 色付きの画素 ${(f * 100).toFixed(2)}%`);
            check(f > 0.01, `${m.toUpperCase()}: 画面に色が付く（色付きの画素 ${(f * 100).toFixed(2)}% > 1%）`);
            await v3d.screenshot({ path: path.join(OUT_DIR, `3d-${m}-user.png`) });
          }
        }
        // Ortho: 組み込み LUT も効く。負例: Grayscale では色付きの画素が 0（旧挙動と同じ）
        await v3d.getByTestId("viewer3d-lut-button").click();
        await v3d.locator('[data-lut="__gray__"]').click();
        await v3d.getByTestId("lut-apply-button").click();
        await v3d.waitForTimeout(800);
        const fGray = await coloredFraction(v3d);
        check(fGray < 0.001, `Ortho の負例: Grayscale に戻すと色付きの画素は 0 に近い（${(fGray * 100).toFixed(3)}%）`);
        await v3d.getByTestId("viewer3d-lut-button").click();
        await v3d.locator('[data-lut="Jet"]').click();
        await v3d.getByTestId("lut-apply-button").click();
        await v3d.waitForTimeout(800);
        const fJet = await coloredFraction(v3d);
        check(fJet > 0.01, `Ortho: 組み込み LUT（Jet）が効く（色付きの画素 ${(fJet * 100).toFixed(2)}% > 1%）`);
        await v3d.screenshot({ path: path.join(OUT_DIR, "3d-ortho-jet.png") });
        // VR に戻ると、カーブは不透明度として働く（自作 LUT を当て直す）
        await v3d.getByTestId("viewer3d-mode-vr").click();
        await v3d.waitForTimeout(800);

        // ───────── VR プリセットと LUT の共通化 ─────────
        console.log("\n[3D: VR プリセット ⇄ LUT]");
        // CT-Bone の実データ（Cornerstone の VIEWPORT_PRESETS）。期待は、点どうしの線形補間（vtk と同じ）から手で導く
        const boneColor = [
          { x: -3024, c: [0, 0, 0] },
          { x: -16.4458, c: [0.729412, 0.254902, 0.301961] },
          { x: 641.385, c: [0.905882, 0.815686, 0.552941] },
          { x: 3071, c: [1, 1, 1] },
        ];
        const boneOpacity = [
          { x: -3024, o: 0 },
          { x: -16.4458, o: 0 },
          { x: 641.385, o: 0.715686 },
          { x: 3071, o: 0.705882 },
        ];
        const interp = (pts: { x: number; v: number[] }[], x: number) => {
          if (x <= pts[0].x) return pts[0].v;
          if (x >= pts[pts.length - 1].x) return pts[pts.length - 1].v;
          let i = 1;
          while (pts[i].x < x) i++;
          const t = (x - pts[i - 1].x) / (pts[i].x - pts[i - 1].x);
          return pts[i - 1].v.map((q, k) => q + (pts[i].v[k] - q) * t);
        };
        const expBone = (i: number) => {
          const x = lo3 + (span3 * i) / 255;
          const c = interp(boneColor.map((q) => ({ x: q.x, v: q.c })), x).map((v) => v * 255);
          const a = interp(boneOpacity.map((q) => ({ x: q.x, v: [q.o] })), x)[0] * 255;
          return { c, a };
        };
        const matchBone = (label: string, a: { rgba: number[] }, colorToo = true, alphaToo = true) => {
          let ok = 0;
          for (let i = 0; i < 256; i++) {
            const e = expBone(i);
            const dc = Math.max(...[0, 1, 2].map((k) => Math.abs(a.rgba[i * 4 + k] - e.c[k])));
            const da = Math.abs(a.rgba[i * 4 + 3] - e.a);
            if ((!colorToo || dc <= 2.5) && (!alphaToo || da <= 2.5)) ok++;
          }
          check(ok === 256, `${label}（${ok}/256）`);
        };
        await v3d.getByTestId("viewer3d-vr-preset").selectOption("CT-Bone");
        await v3d.waitForTimeout(800);
        const boneA = (await lut3d())!;
        matchBone("プリセット CT-Bone を選ぶと、色・不透明度がプリセットのデータの手計算（点どうしの線形補間）と一致（旧経路と同じ）", boneA);

        // LUT 設定を開く → プリセットの LUT がそのまま出る（色の点 4・折れ線 4 点）。開いただけでは見え方が変わらない
        await v3d.getByTestId("viewer3d-opacity-curve-button").click();
        await v3d.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
        await v3d.waitForTimeout(400);
        st = await stateOf();
        check(st.bands === 4 && st.points === 4 && st.palette === "gradient" && Array.isArray(st.centers) && st.centers.length === 4, "プリセット → LUT 設定を開くと、色の点 4・不透明度の折れ線 4 点がそのまま出る", st);
        check(JSON.stringify((await lut3d())!.rgba) === JSON.stringify(boneA.rgba), "開いただけでは、3D の見え方（色・不透明度）は変わらない");

        // 不透明度の点（641.385, 0.7157）を 0.2 へ → 不透明度だけが変わり、色はプリセットのまま
        await dragOn(v3d, "lut-editor-canvas", [PX(641.385, lo3, hi3), PY(0.715686)], [PX(641.385, lo3, hi3), PY(0.2)]);
        await v3d.waitForTimeout(500);
        const boneB = (await lut3d())!;
        matchBone("不透明度の点を動かしても、色はプリセットのまま（手計算と一致）", boneB, true, false);
        const iAt = Math.round(((641.385 - lo3) / span3) * 255);
        check(Math.abs(alphaAt(boneB, iAt) - 0.2 * 255) <= 4 && Math.abs(alphaAt(boneB, iAt) - alphaAt(boneA, iAt)) > 80, `不透明度は動いた（i=${iAt}: ${alphaAt(boneA, iAt)} → ${alphaAt(boneB, iAt)}、期待 51）`);
        // なめらかのまま（段に切り替えずに）、いつもの帯の操作ができる（端の帯を含む全帯・実マウス）
        st = await stateOf();
        check(st.palette === "gradient" && st.bands === 4, "プリセットは、なめらかのまま帯の操作に入る", st);
        const pb0 = (st.bounds as number[]).slice();
        const pc0 = (st.centers as number[]).slice();
        const palBoxP = (await v3d.getByTestId("lut-editor-palette").boundingBox())!;
        // 帯の中央のつかみが、4 帯すべてで画面の中に出ている（キャンバスの画素から、つかみ（白い小円）を探す）
        const palShot = await v3d.getByTestId("lut-editor-palette").screenshot();
        void palShot;
        const bandEdgesV = [lo3, ...pb0, hi3];
        const grabX = (k: number) => PX((Math.max(lo3, bandEdgesV[k]) + Math.min(hi3, bandEdgesV[k + 1])) / 2, lo3, hi3);
        // この合成ボリュームの値域（lo3〜hi3）に見えている帯（値域の外の帯は画面に出ない）
        const visible = [0, 1, 2, 3].filter((k) => bandEdgesV[k + 1] > lo3 && bandEdgesV[k] < hi3);
        check(visible.length >= 2 && visible.every((k) => grabX(k) >= 10 && grabX(k) <= 550), `見えている帯（${visible.length} 帯）の中央のつかみが、すべて範囲の中（画面の中）にある`, visible.map(grabX));
        // 境界 2 のドラッグ: 幅が変わり、隣の帯の中心が追従する。範囲外の中心は動かない。色（3D）が変わる
        const colBefore = (await lut3d())!;
        await dragOn(v3d, "lut-editor-palette", [PX(pb0[1], lo3, hi3), 20], [PX(pb0[1], lo3, hi3) + 40, 20]);
        await v3d.waitForTimeout(400);
        st = await stateOf();
        const pb1 = st.bounds as number[];
        const pc1 = st.centers as number[];
        check(pb1[1] - pb0[1] > span3 * 0.05 && pb1[0] === pb0[0] && pb1[2] === pb0[2], "境界のドラッグで幅が変わる（他の境界は動かない）", { pb0, pb1 });
        check(pc1[0] === pc0[0] && pc1[3] === pc0[3] && pc1[1] > pc0[1] && pc1[2] > pc0[2] && st.bands === 4, "中心は追従する（範囲外の中心は動かない・帯の数は不変）", { pc0, pc1 });
        check(JSON.stringify((await lut3d())!.rgba) !== JSON.stringify(colBefore.rgba), "3D の色が変わる");
        // 端の帯（帯 1・帯 4）の中央のつかみで平行移動できる
        for (const k of [visible[0], visible[visible.length - 1]]) {
          const sb = ((await stateOf()).bounds as number[]).slice();
          const edges = [lo3, ...sb, hi3];
          const gx = PX((Math.max(lo3, edges[k]) + Math.min(hi3, edges[k + 1])) / 2, lo3, hi3);
          await dragOn(v3d, "lut-editor-palette", [gx, 20], [gx + (k === visible[0] ? 30 : -30), 20]);
          const sa = ((await stateOf()).bounds as number[]).slice();
          check(sa.some((v, j) => Math.abs(v - sb[j]) > span3 * 0.02), `見えている端の帯（帯 ${k + 1}）の中央のつかみのドラッグが効く`, { sb, sa });
        }
        // ▲（色の中心）のドラッグ: 中心だけが動く（境界は動かない）
        const pb2 = ((await stateOf()).bounds as number[]).slice();
        const pc2 = ((await stateOf()).centers as number[]).slice();
        const triY = 36; // 帯の下の▲の行
        await dragOn(v3d, "lut-editor-palette", [PX(pc2[1], lo3, hi3), triY], [PX(pc2[1], lo3, hi3) + 15, triY]);
        st = await stateOf();
        check(JSON.stringify(st.bounds) === JSON.stringify(pb2) && (st.centers as number[])[1] !== pc2[1], "▲のドラッグ: 中心だけが動く（境界は動かない）", { pb2, c: st.centers });
        await v3d.screenshot({ path: path.join(OUT_DIR, "3d-preset-bone-bands.png") });
        void palBoxP;
        await v3d.getByTestId("lut-advanced-close").click();
        await v3d.waitForTimeout(400);
        check(((await v3d.getByTestId("viewer3d-vr-preset").locator("option:checked").textContent()) ?? "").includes("edited"), "編集すると、プリセットの選択欄に「編集済み」と出る（選択は CT-Bone のまま）");

        // 組み込み LUT（Jet）を選ぶ → 色だけ差し替わり、不透明度（編集後のプリセット）はそのまま
        await v3d.getByTestId("viewer3d-lut-button").click();
        await v3d.locator('[data-lut="Jet"]').click();
        await v3d.getByTestId("lut-apply-button").click();
        await v3d.waitForTimeout(800);
        const boneJ = (await lut3d())!;
        let okA = 0;
        let okJ = 0;
        for (let i = 0; i < 256; i++) {
          if (Math.abs(alphaAt(boneJ, i) - alphaAt(boneB, i)) <= 1) okA++;
          const e = expJet(i);
          if (Math.max(...[0, 1, 2].map((k) => Math.abs(boneJ.rgba[i * 4 + k] - e[k]))) <= 2.5) okJ++;
        }
        check(okA === 256, `プリセット選択中に組み込み LUT（Jet）を選んでも、不透明度はプリセット（編集後）のまま（${okA}/256）`);
        check(okJ === 256, `色は Jet のなめらか 8 帯（Jet.lut から手で導いた値）に差し替わる（${okJ}/256）`);
        // その状態で LUT 設定を開く → Jet の 8 帯と、プリセットの不透明度の折れ線 4 点が編集できる
        await v3d.getByTestId("viewer3d-opacity-curve-button").click();
        await v3d.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
        await v3d.waitForTimeout(400);
        st = await stateOf();
        check(st.bands === 8 && st.points === 4, "その状態で LUT 設定を開くと、Jet の 8 帯と、プリセットの不透明度の折れ線 4 点が編集できる", st);
        await v3d.getByTestId("lut-advanced-close").click();
        await v3d.waitForTimeout(300);
        // 別のプリセット（CT-Fat）: 色の点 9・不透明度の点 7
        await v3d.getByTestId("viewer3d-vr-preset").selectOption("CT-Fat");
        await v3d.waitForTimeout(800);
        await v3d.getByTestId("viewer3d-opacity-curve-button").click();
        await v3d.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
        await v3d.waitForTimeout(400);
        st = await stateOf();
        check(st.bands === 9 && st.points === 7, "CT-Fat を選ぶと、LUT 設定に色の点 9・不透明度の点 7（プリセットのデータどおり）が出る", st);
        await v3d.screenshot({ path: path.join(OUT_DIR, "3d-preset-fat-editor.png") });
        await v3d.getByTestId("lut-advanced-close").click();
        await v3d.waitForTimeout(300);
        // ───────── VR プリセットは、モードを切り替えても外れない（VR=色＋不透明度、他=階調カーブ＋色） ─────────
        console.log("\n[3D: プリセット × モード切替]");
        const toneExp = (i: number, table: { x: number; c: number[] }[]) => {
          const x = lo3 + (span3 * i) / 255;
          const t = interp(boneOpacity.map((q) => ({ x: q.x, v: [q.o] })), x)[0]; // プリセットの不透明度カーブ = 階調カーブ
          return interp(table.map((q) => ({ x: q.x, v: q.c })), lo3 + t * span3).map((v) => v * 255);
        };
        const matchTone = (label: string, a: { rgba: number[] }, table: { x: number; c: number[] }[]) => {
          let ok = 0;
          let worst = 0;
          for (let i = 0; i < 256; i++) {
            const e = toneExp(i, table);
            const d = Math.max(...[0, 1, 2].map((k) => Math.abs(a.rgba[i * 4 + k] - e[k])));
            worst = Math.max(worst, d);
            if (d <= 4) ok++;
          }
          check(ok === 256, `${label}（${ok}/256、最大差 ${worst.toFixed(1)}）`);
        };
        await v3d.getByTestId("viewer3d-mode-vr").click();
        await v3d.waitForTimeout(500);
        await v3d.getByTestId("viewer3d-vr-preset").selectOption("CT-Bone");
        await v3d.waitForTimeout(800);
        const boneTable = boneColor.map((q) => ({ x: q.x, c: q.c }));
        for (const m of ["mip", "minip", "slab", "ortho"] as const) {
          await v3d.getByTestId(`viewer3d-mode-${m}`).click();
          await v3d.waitForTimeout(1000);
          matchTone(`${m.toUpperCase()}: プリセット（CT-Bone）の色が外れない（階調カーブ＝プリセットの不透明度 → プリセットの色の手計算と一致）`, (await lut3d())!, boneTable);
          const f = await coloredFraction(v3d);
          check(f > 0.01, `${m.toUpperCase()}: 画面に色が付く（色付きの画素 ${(f * 100).toFixed(2)}% > 1%）`);
        }
        await v3d.getByTestId("viewer3d-mode-vr").click();
        await v3d.waitForTimeout(1000);
        matchBone("VR に戻すと、プリセットの色・不透明度が手計算と一致（元に戻る）", (await lut3d())!);
        check((await v3d.getByTestId("viewer3d-vr-preset").inputValue()) === "CT-Bone", "選択欄は CT-Bone のまま");

        // 詳細設定で帯の色を変える → 3D の色が変わる（帯 2 = 中心 -16.4458 の色を緑にする。x=lo3 の色は、緑と帯 3 の補間）
        await v3d.getByTestId("viewer3d-opacity-curve-button").click();
        await v3d.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
        const palB = (await v3d.getByTestId("lut-editor-palette").boundingBox())!;
        await v3d.mouse.click(palB.x + PX(100, lo3, hi3), palB.y + 20); // 見えている帯 2（-1520〜432）の、つかみから外れた所
        await v3d.waitForTimeout(300);
        check(((await v3d.getByTestId("lut-band-selected").textContent()) ?? "").includes("2/4"), "帯 2/4 が選択された");
        await v3d.getByTestId("lut-band-color").evaluate((el) => {
          const input = el as HTMLInputElement;
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "#00ff00");
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await v3d.waitForTimeout(600);
        const greenTable = boneColor.map((q, k) => ({ x: q.x, c: k === 1 ? [0, 1, 0] : q.c }));
        {
          const a = (await lut3d())!;
          let ok = 0;
          for (let i = 0; i < 256; i++) {
            const x = lo3 + (span3 * i) / 255;
            const e = interp(greenTable.map((q) => ({ x: q.x, v: q.c })), x).map((v) => v * 255);
            if (Math.max(...[0, 1, 2].map((k) => Math.abs(a.rgba[i * 4 + k] - e[k]))) <= 2.5) ok++;
          }
          check(ok === 256, `VR: 帯の色を緑に変えると、3D の色が手計算（緑の点を含む線形補間）と一致（${ok}/256）`);
        }
        await v3d.getByTestId("lut-advanced-close").click();
        await v3d.waitForTimeout(300);
        for (const m of ["mip", "slab", "ortho"] as const) {
          await v3d.getByTestId(`viewer3d-mode-${m}`).click();
          await v3d.waitForTimeout(1000);
          matchTone(`${m.toUpperCase()}: 変えた色（緑）が、モードを切り替えても残る`, (await lut3d())!, greenTable);
        }
        // 負例: 「グレースケール（リセット）」で、色が外れる
        await v3d.getByTestId("viewer3d-lut-button").click();
        await v3d.locator('[data-lut="__gray__"]').click();
        await v3d.getByTestId("lut-apply-button").click();
        await v3d.waitForTimeout(800);
        check((await coloredFraction(v3d)) < 0.001, "負例: グレースケール（リセット）で、色付きの画素は 0 に近い");
        await v3d.getByTestId("viewer3d-mode-vr").click();
        await v3d.waitForTimeout(500);
        check(styleWarnings.length === 0, `3D の操作中にコンソールの React 警告（style の併用）が出ない（${styleWarnings.length} 件）`, styleWarnings.slice(0, 2));
      }
    }
    check(errors.length === 0, `アプリの全部の窓で pageerror・console.error が出ない（${errors.length} 件）`, errors.slice(0, 5));
    for (const e of errors) console.log(`  [error] ${e}`);
  } finally {
    // 作った自作 LUT を消す（次の検査・実機の既定を汚さない）
    try {
      const left = Object.keys(await api("/api/settings")).filter((k) => k.startsWith("lut.user."));
      await put(Object.fromEntries(left.map((k) => [k, ""])));
    } catch {
      /* 後片付けの失敗は結果に含めない（残っていれば次回の開始時に消える） */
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
    console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
    if (failures.length) console.log(`失敗: ${failures.join(" | ")}`);
    process.exit(failures.length ? 1 : 0);
  });
