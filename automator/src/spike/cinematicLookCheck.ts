/*
 * シネマティックモード（パストレース）の光と質感の調整の実アプリ検査（Electron・実 3D ビューア）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… npx tsx src/spike/cinematicLookCheck.ts
 *
 * 画面の操作で通す: シネマティックモードをオン → 設定ダイアログのスライダーを動かす → 描画の画素が予測どおりに変わる。
 *   - 露出を下げると暗くなり、標準に戻すと元に戻る
 *   - 光の向き（左右）: 正面から見て、患者の左からの光では画面の右半分が、右からの光では左半分が明るい
 *   - 艶・上塗りを上げ、粗さを下げると、明るい画素が増える
 *   - プリセットに保存 → 3D を開き直して選ぶと、値と描画が戻る。光と質感の無い古い形のプリセットを選ぶと既定に戻る
 * 被写体は中央に球 1 個のファントム（左右対称。光の向きの判定に形の偏りを持ち込まない）。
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

const OUT = path.join(AUTOMATOR_ROOT, ".results", "cinematic-look-check");
/** 画素を測る前に待つ蓄積フレーム数（雑音を小さくする）。 */
const FRAMES = Number(process.env.CINE_LOOK_FRAMES ?? "120");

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
  const spheres = [{ c: [0, 0, 0], r: 30, v: 1200 }];
  const r = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", "96", "--patient-id", `PH-LOOK-${Date.now() % 100000}`], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ファントム生成に失敗: ${r.stderr}`);
  return dir;
}

let drv: DesktopDriver;
async function open3d(main: Page): Promise<Page> {
  const v3d = await drv.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
  v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${String(e).slice(0, 200)}`));
  await v3d.locator('[data-testid="viewer3d-mode-slab"]').waitFor({ timeout: 180_000 });
  await v3d.waitForTimeout(5000);
  await v3d.getByTestId("viewer3d-mode-vr").click();
  await v3d.getByTestId("viewer3d-vr-preset").selectOption("CT-Bone");
  await v3d.waitForTimeout(1500);
  // 正面（前）から見る: 患者の左が画面の右に来る。
  const st = (await v3d.evaluate("window.__graphyDebug.getViewer3dState()")) as { focalPoint: [number, number, number] };
  const cam = await v3d.evaluate((fp) => (window as unknown as { __graphyDebug: { applyViewer3dCamera(c: unknown): unknown } }).__graphyDebug.applyViewer3dCamera({ direction: [0, 1, 0], up: [0, 0, 1], focalPoint: fp }), st.focalPoint);
  console.log(`  視点: ${JSON.stringify(cam).slice(0, 160)}`);
  await v3d.waitForTimeout(1000);
  return v3d;
}
async function cineOn(v3d: Page): Promise<void> {
  await v3d.getByTestId("viewer3d-cinematic-toggle").click();
  for (let i = 0; i < 20; i++) {
    await v3d.waitForTimeout(500);
    if (await v3d.getByTestId("cine2-confirm-start").count()) await v3d.getByTestId("cine2-confirm-start").click();
    if (await v3d.getByTestId("cine2-resolution").count()) return;
  }
  throw new Error("シネマティックモードが始まらない");
}
async function openDialog(v3d: Page): Promise<void> {
  await v3d.getByTestId("viewer3d-menu-settings").click();
  await v3d.getByTestId("viewer3d-menu-cinematic").click();
  await v3d.getByTestId("cine-look").waitFor({ state: "visible", timeout: 20_000 });
}
async function closeDialog(v3d: Page): Promise<void> {
  await v3d.getByRole("button", { name: "閉じる", exact: true }).click();
  await v3d.getByTestId("cine-look").waitFor({ state: "detached", timeout: 10_000 });
}
/** スライダーを画面の入口（input イベント）で動かす。 */
async function slide(v3d: Page, key: string, v: number): Promise<void> {
  await v3d.evaluate(({ key, v }) => {
    const r = document.querySelector(`[data-testid="cine-look-${key}"]`) as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(r, String(v));
    r.dispatchEvent(new Event("input", { bubbles: true }));
    r.dispatchEvent(new Event("change", { bubbles: true }));
  }, { key, v });
  await v3d.waitForTimeout(200);
}
const look = async (v3d: Page): Promise<Record<string, number>> => (await v3d.evaluate("window.__graphyDebug.getCinematicLook()")) as Record<string, number>;
const domValues = async (v3d: Page): Promise<number[]> =>
  (await v3d.evaluate(`Array.from(document.querySelectorAll('[data-testid="cine-look"] input[type=range]')).map(function(i){return Number(i.value)})`)) as number[];

interface Stat { mean: number; left: number; right: number; lit: number; hist: number[] }
/** 蓄積が FRAMES 枚に達してから撮り、画面中央の領域の明るさを測る（ダイアログは閉じておく）。 */
async function measure(v3d: Page, name: string): Promise<Stat> {
  const t0 = Date.now();
  let prev = -1;
  for (;;) {
    const n = (await v3d.evaluate("window.__graphyDebug.cine2FrameCount()")) as number;
    if (n >= FRAMES) break;
    if (Date.now() - t0 > 240_000) throw new Error(`蓄積が ${FRAMES} 枚に達しない（${n} 枚。前回 ${prev}）`);
    prev = n;
    await v3d.waitForTimeout(500);
  }
  const png = await v3d.screenshot();
  fs.writeFileSync(path.join(OUT, `${name}.png`), png);
  await v3d.evaluate("globalThis.__name = (f) => f");
  return (await v3d.evaluate(async (b64) => {
    // シネマティックの canvas の矩形。球はその中心に写る。
    const cvEl = document.querySelector('[data-testid="cine2-canvas"]')!;
    const rc = cvEl.getBoundingClientRect();
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
    const cv = document.createElement("canvas"); cv.width = bmp.width; cv.height = bmp.height;
    const ctx = cv.getContext("2d", { willReadFrequently: true })!; ctx.drawImage(bmp, 0, 0);
    // canvas の中央の正方形（球の全体が入り、表示部品を含まない）。左右は canvas の中心で分ける。
    const sx = cv.width / window.innerWidth, sy = cv.height / window.innerHeight;
    const side = Math.floor(Math.min(rc.width * sx, rc.height * sy) * 0.6);
    const x0 = Math.floor((rc.left + rc.width / 2) * sx - side / 2), y0 = Math.floor((rc.top + rc.height / 2) * sy - side / 2);
    const d = ctx.getImageData(x0, y0, side, side).data;
    let s = 0, l = 0, r = 0, lit = 0;
    const hist = new Array(256).fill(0);
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      const i = (y * side + x) * 4;
      const v = (d[i] + d[i + 1] + d[i + 2]) / 3;
      s += v; hist[Math.round(v)]++;
      if (v > 8) lit++;
      if (x < side / 2) l += v; else r += v;
    }
    const n = side * side;
    return { mean: s / n, left: l / (n / 2), right: r / (n / 2), lit, hist };
  }, png.toString("base64"))) as Stat;
}
/** 明るさが th 以上の画素の数。 */
const above = (s: Stat, th: number) => s.hist.slice(th).reduce((a, b) => a + b, 0);
/** 上位 q の分位の明るさ。 */
function quantile(s: Stat, q: number): number {
  const total = s.hist.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (let v = 255; v >= 0; v--) { acc += s.hist[v]; if (acc >= total * (1 - q)) return v; }
  return 0;
}
const settings = async (): Promise<Record<string, string>> => (await (await fetch(`http://localhost:${drv.ports.http}/api/settings`)).json()) as Record<string, string>;
async function putSettings(u: Record<string, string>): Promise<number> {
  return (await fetch(`http://localhost:${drv.ports.http}/api/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(u) })).status;
}
const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(1e-9, Math.abs(b));

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const dir = makePhantom();
  // 他の実行と Electron の設定フォルダを取り合わないよう、指定があれば専用のフォルダで起動する。
  const userData = process.env.GRAPHY_AUTOMATOR_USER_DATA_DIR;
  drv = new DesktopDriver({}, userData ? { extraElectronArgs: [`--user-data-dir=${userData}`] } : {});
  await drv.start();
  try {
    await resetDb(drv.ports.http);
    const stale = Object.entries(await settings()).filter(([k, v]) => (k.startsWith("cine.preset.") && v !== "") || (k === "cine.defaultPreset" && v !== "")).map(([k]) => k);
    if (stale.length) await putSettings(Object.fromEntries(stale.map((k) => [k, ""])));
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

    console.log("\n[1] 既定のまま（何も触らない）");
    let v3d = await open3d(main);
    await cineOn(v3d);
    const def0 = await look(v3d);
    ok(def0.exposure === 1.5 && def0.lightIntensity === 1.5 && def0.ambient === 0.25 && def0.roughness === 0.5 && def0.specular === 1 && def0.clearcoat === 0 && def0.shadowSoftness === 0.08, "default-values", "既定の値は、固定だった頃の値（露出 1.5・光 1.5・環境光 0.25・粗さ 0.5・艶 1・上塗り 0・影 0.08）", def0);
    const base = await measure(v3d, "01-default");
    ok(base.lit > 2000 && base.mean > 3, "subject-visible", `（前提）球が描かれている（明るい画素 ${base.lit}・平均 ${base.mean.toFixed(2)}）`, { lit: base.lit, mean: base.mean });
    // 雑音の床: 同じ状態でもう一度蓄積し直して測る。
    await openDialog(v3d);
    ok((await domValues(v3d)).length === 9, "nine-sliders", "ダイアログに光と質感のスライダーが 9 本ある", await domValues(v3d));
    await slide(v3d, "exposure", 1.45); // いったん動かして戻す（蓄積のやり直しを起こす）
    await slide(v3d, "exposure", 1.5);
    await closeDialog(v3d);
    const base2 = await measure(v3d, "02-default-again");
    const floor = rel(base2.mean, base.mean);
    console.log(`  雑音の床（同じ状態の 2 回の平均の相対差）: ${(floor * 100).toFixed(2)}%`);
    ok(floor < 0.03, "floor", `同じ値に戻すと同じ明るさ（相対差 ${(floor * 100).toFixed(2)}% ＜ 3%）`, { a: base.mean, b: base2.mean });

    console.log("\n[2] 露出");
    await openDialog(v3d);
    await slide(v3d, "exposure", 0.6);
    await v3d.screenshot({ path: path.join(OUT, "03-dialog-exposure.png") });
    ok((await look(v3d)).exposure === 0.6, "exposure-set", "スライダーで露出 0.6 になった", await look(v3d));
    await closeDialog(v3d);
    const dark = await measure(v3d, "04-exposure-low");
    ok(dark.mean < base.mean * 0.9, "exposure-darker", `露出を 1.5 → 0.6 に下げると暗くなる（平均 ${base.mean.toFixed(2)} → ${dark.mean.toFixed(2)}）`, { base: base.mean, dark: dark.mean });
    ok(rel(dark.lit, base.lit) < 0.1, "exposure-same-shape", `露出では形は変わらない（明るい画素の数の相対差 ${(rel(dark.lit, base.lit) * 100).toFixed(1)}% ＜ 10%）`, { base: base.lit, dark: dark.lit });
    await openDialog(v3d);
    await v3d.getByTestId("cine-look-reset").click();
    await v3d.waitForTimeout(300);
    ok(JSON.stringify(await look(v3d)) === JSON.stringify(def0), "reset", "「標準に戻す」で 9 個が既定に戻る", await look(v3d));
    await closeDialog(v3d);
    const back = await measure(v3d, "05-reset");
    ok(rel(back.mean, base.mean) < Math.max(0.03, floor * 3), "reset-render", `標準に戻すと描画も戻る（相対差 ${(rel(back.mean, base.mean) * 100).toFixed(2)}%）`, { base: base.mean, back: back.mean });

    console.log("\n[3] 光の向き（左右）");
    const asym = (s: Stat) => (s.right - s.left) / (s.right + s.left);
    await openDialog(v3d);
    // 環境光を 0 にして、光源の光だけで見る（既定の環境光では、向きを変えても明るさの差は数 % しか出ない）。
    await slide(v3d, "ambient", 0);
    await slide(v3d, "lightIntensity", 3);
    await slide(v3d, "lightElevationDeg", 0);
    await slide(v3d, "lightAzimuthDeg", 90);
    await closeDialog(v3d);
    const fromLeft = await measure(v3d, "06-light-patient-left");
    await openDialog(v3d);
    await slide(v3d, "lightAzimuthDeg", -90);
    await closeDialog(v3d);
    const fromRight = await measure(v3d, "07-light-patient-right");
    console.log(`  左右の偏り（右−左）/（右＋左）: 患者の左から ${asym(fromLeft).toFixed(3)}／患者の右から ${asym(fromRight).toFixed(3)}／既定 ${asym(base).toFixed(3)}`);
    ok(asym(fromLeft) > 0.1, "light-left", `患者の左からの光（方位 +90°）では、正面から見て画面の右半分が明るい（偏り ${asym(fromLeft).toFixed(3)} ＞ 0.1）`, fromLeft);
    ok(asym(fromRight) < -0.1, "light-right", `患者の右からの光（方位 −90°）では、画面の左半分が明るい（偏り ${asym(fromRight).toFixed(3)} ＜ −0.1）`, fromRight);

    console.log("\n[4] 艶・上塗り・粗さ");
    await openDialog(v3d);
    await v3d.getByTestId("cine-look-reset").click();
    await slide(v3d, "ambient", 0.05);
    await slide(v3d, "roughness", 0.6);
    await slide(v3d, "specular", 0);
    await closeDialog(v3d);
    const matte = await measure(v3d, "08-matte");
    await openDialog(v3d);
    await slide(v3d, "roughness", 0.15);
    await slide(v3d, "specular", 2);
    await slide(v3d, "clearcoat", 1);
    await closeDialog(v3d);
    const gloss = await measure(v3d, "09-gloss");
    // このファントムは縁が階段状（法線が数方向しか無い）ので、艶は点々としか出ない。ここでは「反射の分だけ明るさが増える」ことだけを見る。
    const th = Math.min(254, quantile(matte, 0.999) + 20);
    const gain = gloss.mean / matte.mean - 1;
    console.log(`  平均 ${matte.mean.toFixed(3)} → ${gloss.mean.toFixed(3)}（${(gain * 100).toFixed(2)}% 増）／艶なしの上位 0.1%＋20（${th}）以上の画素: ${above(matte, th)} → ${above(gloss, th)}`);
    ok(gain > Math.max(0.003, floor * 10), "gloss-brighter", `艶・上塗りを上げて粗さを下げると、反射の分だけ明るくなる（平均 ${(gain * 100).toFixed(2)}% 増 ＞ 雑音の床 ${(floor * 100).toFixed(2)}% の 10 倍かつ 0.3%）`, { matte: matte.mean, gloss: gloss.mean, floor });
    ok(above(gloss, th) > above(matte, th), "gloss-highlight", `艶ありでは、艶なしの上位 0.1%＋20 より明るい画素が増える（${above(matte, th)} → ${above(gloss, th)}）`, { th, matte: above(matte, th), gloss: above(gloss, th) });

    console.log("\n[5] プリセットに保存 → 開き直して選ぶ");
    await openDialog(v3d);
    const savedLook = await look(v3d);
    await v3d.getByTestId("cine-preset-save").click();
    await v3d.getByTestId("cine-preset-name").fill("艶のある骨");
    await v3d.getByTestId("cine-preset-name-ok").click();
    await v3d.waitForTimeout(800);
    const key = Object.entries(await settings()).filter(([k, v]) => k.startsWith("cine.preset.") && v !== "").map(([k]) => k);
    const stored = key.length === 1 ? JSON.parse((await settings())[key[0]]) : null;
    ok(!!stored && JSON.stringify(stored.pathTrace) === JSON.stringify(savedLook), "stored", "設定ストアのプリセットに pathTrace（9 個）が保存時の値で入っている", stored?.pathTrace);
    ok((await v3d.getByTestId("cine-preset-dirty").count()) === 0, "saved-not-dirty", "保存した直後は「変更あり」が出ない");
    await slide(v3d, "exposure", 2);
    ok((await v3d.getByTestId("cine-preset-dirty").count()) === 1, "dirty", "光と質感を触ると「（変更あり）」が出る");
    await v3d.screenshot({ path: path.join(OUT, "10-dialog-dirty.png") });
    ok((await putSettings({ "cine.preset.old00001": JSON.stringify({ v: 1, id: "old00001", name: "古い形", params: stored.params }), "cine.preset.badlook1": JSON.stringify({ ...stored, id: "badlook1", name: "範囲外の光", pathTrace: { exposure: 99 } }) })) < 300, "put-old", "（前提）光と質感の無い古い形と、範囲外の値のプリセットを外から置けた");
    await closeDialog(v3d);
    await v3d.close().catch(() => {});

    v3d = await open3d(main);
    await cineOn(v3d);
    ok(JSON.stringify(await look(v3d)) === JSON.stringify(def0), "reopen-default", "3D を開き直すと既定の値（保存は選んだときだけ効く）", await look(v3d));
    await openDialog(v3d);
    const names = await v3d.getByTestId("cine-preset-select").locator("option").allTextContents();
    ok(names.includes("艶のある骨") && names.includes("古い形") && !names.includes("範囲外の光"), "listed", "保存したものと古い形は一覧に出て、範囲外の値のものは出ない", names);
    ok(((await v3d.getByTestId("cine-preset-broken").textContent().catch(() => "")) ?? "").includes("cine.preset.badlook1"), "broken-shown", "範囲外の値のプリセットは、読めない保存値として表示される");
    await v3d.getByTestId("cine-preset-select").selectOption({ label: "艶のある骨" });
    await v3d.waitForTimeout(600);
    ok(JSON.stringify(await look(v3d)) === JSON.stringify(savedLook), "restored-values", "選ぶと 9 個の値が保存時と一致", { savedLook, now: await look(v3d) });
    const dom = await domValues(v3d);
    // 角度のスライダーは 1° 刻みで表示する（保存値は刻みに丸めない）。
    ok(dom.length === 9 && Object.values(savedLook).every((v, i) => Math.abs(dom[i] - v) <= 0.5), "restored-dom", "ダイアログのスライダーの値も一致（角度は 1° 刻みの表示）", dom);
    await closeDialog(v3d);
    const restored = await measure(v3d, "11-restored");
    ok(rel(restored.mean, gloss.mean) < Math.max(0.03, floor * 3) && rel(restored.mean, base.mean) > 0.1, "restored-render", `描画が保存時と一致し、既定とは違う（保存時との相対差 ${(rel(restored.mean, gloss.mean) * 100).toFixed(2)}%・既定との相対差 ${(rel(restored.mean, base.mean) * 100).toFixed(1)}%）`, { restored: restored.mean, gloss: gloss.mean, base: base.mean });
    await openDialog(v3d);
    await v3d.getByTestId("cine-preset-select").selectOption({ label: "古い形" });
    await v3d.waitForTimeout(600);
    ok(JSON.stringify(await look(v3d)) === JSON.stringify(def0), "old-form-default", "古い形のプリセットを選ぶと、光と質感は既定に戻る", await look(v3d));
    ok(JSON.parse((await settings())["cine.preset.old00001"]).pathTrace === undefined, "old-form-untouched", "古い形の保存値は書き換えない");
    await closeDialog(v3d);

    console.log("\n[6] 通常の VR には効かない");
    await v3d.getByTestId("viewer3d-cinematic-toggle").click(); // オフ
    await v3d.waitForTimeout(1500);
    const vrA = await v3d.screenshot();
    await openDialog(v3d);
    await slide(v3d, "exposure", 0.3);
    await closeDialog(v3d);
    await v3d.waitForTimeout(1500);
    const vrB = await v3d.screenshot();
    fs.writeFileSync(path.join(OUT, "12-vr-after-look.png"), vrB);
    ok(vrA.equals(vrB), "vr-unaffected", "シネマティックモードがオフのとき、光と質感を変えても通常の VR の描画は変わらない（画素が一致）");
    await cineOn(v3d);
    const lateOn = await measure(v3d, "13-cine-after-off-edit");
    ok(lateOn.mean < base.mean * 0.7, "applied-on-start", `オフのあいだに変えた値は、オンにしたとき効く（露出 0.3: 平均 ${base.mean.toFixed(2)} → ${lateOn.mean.toFixed(2)}）`, { base: base.mean, lateOn: lateOn.mean });
    await v3d.close().catch(() => {});
    notReached("restart", "アプリ再起動を挟んでもプリセットが残る", "ドライバが再起動で同じデータを引き継がない。保存は既存の設定ストアで、3D の開き直しと API の保存値の確認までに留めた");
  } finally {
    await drv.stop().catch(() => {});
    fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(items, null, 1));
  }
  const n = (s: string) => items.filter((i) => i.status === s).length;
  console.log(`\n合格 ${n("合格")} / 失敗 ${n("失敗")} / 未達 ${n("未達")}`);
  for (const i of items.filter((x) => x.status === "失敗")) console.log(`  失敗: ${i.label} — 実測 ${JSON.stringify(i.measured)?.slice(0, 300)}`);
  exitWithSummary({ name: "CineLook", passed: n("合格"), failures: items.filter((x) => x.status === "失敗").map((x) => x.id), unreached: items.filter((x) => x.status === "未達").map((x) => x.id), neg: false });
}
main().catch((e) => exitWithGeomError("CineLook", e));
