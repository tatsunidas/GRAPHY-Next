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
/** 曲線の上（lo〜hi の x・高さ y）をクリックして図形を選ぶ。 */
async function selectShape(p: Page, lo: number, hi: number, x: number, y: number): Promise<void> {
  await p.getByTestId("lut-editor-canvas").click({ position: { x: PX(x, lo, hi), y: PY(y) } });
  await p.getByTestId("lut-shape-panel").waitFor({ state: "visible", timeout: 5000 });
}

/** 「何も選ばれていない」状態で、恒等の階調の線（範囲の中央）をクリックして選び、削除する。 */
async function deleteIdentityShape(p: Page, lo: number, hi: number): Promise<void> {
  const cv = p.getByTestId("lut-editor-canvas");
  await cv.click({ position: { x: PX((lo + hi) / 2, lo, hi), y: PY(0.5) } });
  await p.getByTestId("lut-shape-panel").waitFor({ state: "visible", timeout: 5000 });
  await p.getByTestId("lut-shape-delete").click();
  await raf(p);
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "tileSoloSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);

  const driver = new DesktopDriver();
  const recorder = createStepRecorder();
  await driver.start();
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

    await deleteIdentityShape(main, lo, hi);
    await main.getByTestId("lut-add-rectangle").click();
    await setField(main, "lower", lo + 300);
    await setField(main, "upper", lo + 700);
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
    check(JSON.parse(await main.getByTestId("lut-editor-state").textContent() ?? "{}").shapes === 1, "開き直すと、適用中の LUT（図形 1 つ）から続けられる");
    await selectShape(main, lo, hi, lo + 500, 1);
    check(Math.abs(Number(await main.getByTestId("lut-field-lower").inputValue()) - (lo + 300)) < 0.01, "開き直した図形の Lower が lo+300 のまま");
    // 負例: 高さ 0 → 全部暗い
    await setField(main, "height", 0);
    await closeAdv(main);
    const b0 = await scan(main);
    console.log(`  高さ 0: 最大 ${Math.max(...b0).toFixed(0)}`);
    check(b0.every((v) => v <= 25), "負例: 高さ 0 にすると、明るかった列も含めて全部暗くなる", Math.max(...b0));
    await openAdv(main, "viewer-lut-button");
    await selectShape(main, lo, hi, lo + 500, 0);
    await setField(main, "height", 1);
    await closeAdv(main);
    judgeBand("高さを 1 に戻す", await scan(main), 38, 87);

    // 区間の平行移動: Level を +80（= 10 列分）→ 8x ∈ [380,780] → 列 48〜97
    await openAdv(main, "viewer-lut-button");
    await selectShape(main, lo, hi, lo + 500, 1);
    await setField(main, "level", lo + 500 + 80);
    await closeAdv(main);
    judgeBand("Level +80（平行移動）", await scan(main), 48, 97);
    // 立ち上がりの角度: 立ち上がり幅 160 にすると、左の足が x1 の手前 160 → 値 220〜380 で傾く（x1=380 の列 47.5 で 1）
    await openAdv(main, "viewer-lut-button");
    await selectShape(main, lo, hi, lo + 580, 1);
    await setField(main, "rise", 160);
    await closeAdv(main);
    const sl = await scan(main);
    const at = (c: number) => sl[c];
    console.log(`  立ち上がり幅 160: 27:${at(27).toFixed(0)} 35:${at(35).toFixed(0)} 40:${at(40).toFixed(0)} 47:${at(47).toFixed(0)} 60:${at(60).toFixed(0)}`);
    // 値 8x の位置 t=(8x-220)/160 → 列 35（280）で 0.375、列 40（320）で 0.625、列 47（376）で ≈1。階調の明るさは t に比例（手で導出）
    check(Math.abs(at(35) / 255 - 0.375) < 0.1 && Math.abs(at(40) / 255 - 0.625) < 0.1 && at(47) >= 230 && at(27) <= 25 && at(60) >= 230, "立ち上がりの角度: 傾きの途中の列が、手で導いた割合（0.375・0.625）の明るさになる", [at(27), at(35), at(40), at(47), at(60)]);
    await openAdv(main, "viewer-lut-button");
    await selectShape(main, lo, hi, lo + 580, 1);
    await setField(main, "rise", 0);
    await setField(main, "level", lo + 500);

    // 保存（既定のまま = 単位あり → 絶対値）
    await main.getByTestId("lut-save-name").fill("spike-abs");
    await main.getByTestId("lut-save").click();
    await main.getByTestId("lut-save-msg").waitFor({ state: "visible", timeout: 10_000 });
    let settings = await api("/api/settings");
    let keys = Object.keys(settings).filter((k) => k.startsWith("lut.user.") && settings[k] !== "");
    check(keys.length === 1, "保存すると設定 API に 1 件入る", keys);
    const saved1 = JSON.parse(settings[keys[0]]);
    check(saved1.n === "spike-abs" && saved1.a?.u === "HU" && saved1.r === 2, "名前・絶対値（HU）・版 2 で保存された", saved1);
    check(saved1.s.length === 1 && Math.abs(saved1.s[0].x[0] - (lo + 300)) < 0.01 && Math.abs(saved1.s[0].x[3] - (lo + 700)) < 0.01, "保存された図形の足が lo+300・lo+700", saved1.s);

    // 相対値で別名保存
    await main.getByTestId("lut-save-axis").selectOption("relative");
    await main.getByTestId("lut-save-name").fill("spike-rel");
    await main.getByTestId("lut-save-as").click();
    await main.waitForTimeout(800);
    settings = await api("/api/settings");
    keys = Object.keys(settings).filter((k) => k.startsWith("lut.user.") && settings[k] !== "");
    check(keys.length === 2, "別名で保存すると 2 件になる", keys);
    const rel = keys.map((k) => JSON.parse(settings[k])).find((v) => v.n === "spike-rel");
    check(!!rel && rel.a?.u === undefined && Math.abs(rel.s[0].x[0] - 300 / 1016) < 1e-4 && Math.abs(rel.s[0].x[3] - 700 / 1016) < 1e-4, "相対値の保存: 足が 300/1016・700/1016（0〜1）", rel?.s);

    // 既存 LUT から色帯を取る
    await main.getByTestId("lut-palette-from").selectOption("Jet");
    await main.waitForTimeout(500);
    check((await main.getByTestId("lut-band-count").innerText()) === "16", "既存の LUT（Jet）から色帯を取ると 16 帯になる");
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
        const rg = await readRange(v3d);
        check(Math.abs(rg.lo - lo3) < 1 && Math.abs(rg.hi - hi3) < 1, "エディタの範囲 = ボリュームのスカラー範囲", { rg, lo3, hi3 });
        const same = await lut3d();
        check(JSON.stringify(same!.rgba) === JSON.stringify(base.rgba), "開いただけでは 3D の見え方（色・不透明度）は変わらない");

        await deleteIdentityShape(v3d, rg.lo, rg.hi);
        await v3d.getByTestId("lut-add-rectangle").click();
        const L = lo3 + 300;
        const U = lo3 + 700;
        await setField(v3d, "lower", L);
        await setField(v3d, "upper", U);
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

        // 色帯: Jet から 16 帯。期待は .lut ファイルの値（API 経由）から、帯 k の色 = Jet[round((k+0.5)/16×255)]
        await v3d.getByTestId("lut-palette-from").selectOption("Jet");
        await v3d.waitForTimeout(800);
        const jet = await api("/api/luts/Jet");
        const t2 = (await lut3d())!;
        let okC = 0, nC = 0;
        for (let i = 0; i < 256; i++) {
          const v = lo3 + ((hi3 - lo3) * i) / 255;
          const k = Math.min(15, Math.floor(((v - lo3) / (hi3 - lo3)) * 16));
          const edge = Math.abs(((v - lo3) / (hi3 - lo3)) * 16 - Math.round(((v - lo3) / (hi3 - lo3)) * 16)) < 0.1;
          if (edge) continue; // 帯の境界の近くは除く
          const idx = Math.round(((k + 0.5) / 16) * 255);
          nC++;
          if (Math.abs(t2.rgba[i * 4] - jet.r[idx]) <= 1 && Math.abs(t2.rgba[i * 4 + 1] - jet.g[idx]) <= 1 && Math.abs(t2.rgba[i * 4 + 2] - jet.b[idx]) <= 1) okC++;
        }
        check(nC > 150 && okC === nC, `3D: 色帯の色が Jet.lut の値と一致（${okC}/${nC}）`);
        await v3d.screenshot({ path: path.join(OUT_DIR, "3d-jet.png") });

        // 負例: 高さ 0 → 不透明度が全部 0
        await setField(v3d, "height", 0);
        await v3d.waitForTimeout(500);
        const t3 = (await lut3d())!;
        check(t3.rgba.every((_, i) => i % 4 !== 3 || t3.rgba[i] === 0), "負例: 高さ 0 にすると不透明度が全階級で 0");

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
      }
    }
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
