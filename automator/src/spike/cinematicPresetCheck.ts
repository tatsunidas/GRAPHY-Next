/*
 * 3D の Cinematic（陰影）設定の名前付きプリセットの実アプリ検査（Electron・実 3D ビューア）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… npx tsx src/spike/cinematicPresetCheck.ts
 * 環境変数 CINE_PRESET_NEG=1 は負例（適用を外した本体に対して走らせる。落ちることを見る）。
 *
 * 画面の操作だけで通す: 値を変えて保存 → 3D を閉じて開き直す → プリセットを選ぶ → ダイアログの 12 個の値と、描画画素が保存時と一致。
 * 値の読み出しはダイアログの DOM（スライダー・チェック・数値）から。描画は 3D の画面のスクリーンショットの画素。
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

const NEG = process.env.CINE_PRESET_NEG === "1";
const OUT = path.join(AUTOMATOR_ROOT, ".results", "cinematic-preset-check");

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
  const r = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", "96", "--patient-id", `PH-CINE-${Date.now() % 100000}`], { encoding: "utf8" });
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
  await v3d.getByRole("button", { name: "表示", exact: true }).click();
  await v3d.getByText("Cinematic レンダリング設定…").click();
  await v3d.getByTestId("cine-preset-select").waitFor({ state: "visible", timeout: 20_000 });
}
async function closeDialog(v3d: Page): Promise<void> {
  await v3d.getByRole("button", { name: "閉じる", exact: true }).click();
  await v3d.getByTestId("cine-preset-select").waitFor({ state: "detached", timeout: 10_000 });
}
const panel = `document.querySelector('[data-testid="cine-preset-row"]').parentElement`;
/** ダイアログの 12 個（＋陰影）の値を DOM から読む（プリセットの行は除く）。 */
async function readValues(v3d: Page): Promise<(number | boolean)[]> {
  return (await v3d.evaluate(`(function(){
    var p=${panel}, out=[];
    p.querySelectorAll('input').forEach(function(i){
      if(i.closest('[data-testid="cine-preset-row"]')) return;
      if(i.type==='checkbox') out.push(i.checked); else out.push(Number(i.value));
    });
    return out;})()`)) as (number | boolean)[];
}
async function setRange(v3d: Page, idx: number, v: number): Promise<void> {
  await v3d.evaluate(`(function(){
    var p=${panel}; var r=Array.from(p.querySelectorAll('input[type=range]'))[${idx}];
    var set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(r,'${v}');
    r.dispatchEvent(new Event('input',{bubbles:true})); r.dispatchEvent(new Event('change',{bubbles:true}));})()`);
}
async function setCheck(v3d: Page, idx: number, want: boolean): Promise<void> {
  const cur = (await v3d.evaluate(`Array.from(${panel}.querySelectorAll('input[type=checkbox]')).filter(function(i){return !i.closest('[data-testid="cine-preset-row"]')})[${idx}].checked`)) as boolean;
  if (cur !== want) await v3d.evaluate(`Array.from(${panel}.querySelectorAll('input[type=checkbox]')).filter(function(i){return !i.closest('[data-testid="cine-preset-row"]')})[${idx}].click()`);
}
async function shot(v3d: Page, name: string): Promise<Buffer> {
  let prev: Buffer | null = null, cur: Buffer = Buffer.alloc(0);
  for (let i = 0; i < 10; i++) {
    await v3d.waitForTimeout(700);
    cur = await v3d.screenshot();
    if (prev && cur.equals(prev)) break;
    prev = cur;
  }
  fs.writeFileSync(path.join(OUT, `${name}.png`), cur);
  return cur;
}
/** 2 枚の PNG の輝度の差の絶対値の平均と、10 以上違う画素の数（ページ内で復号）。 */
async function pngDiff(page: Page, a: Buffer, b: Buffer): Promise<{ mean: number; changed: number }> {
  await page.evaluate("globalThis.__name = (f) => f");
  return (await page.evaluate(async ({ a, b }) => {
    const dec = async (s: string) => {
      const bin = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
      const cv = document.createElement("canvas"); cv.width = bmp.width; cv.height = bmp.height;
      const ctx = cv.getContext("2d", { willReadFrequently: true })!; ctx.drawImage(bmp, 0, 0);
      return ctx.getImageData(0, 0, cv.width, cv.height);
    };
    const A = await dec(a), B = await dec(b);
    if (A.width !== B.width || A.height !== B.height) return { mean: -1, changed: -1 };
    let s = 0, ch = 0;
    for (let i = 0; i < A.data.length; i += 4) {
      const d = Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]);
      s += d / 3; if (d / 3 > 10) ch++;
    }
    return { mean: s / (A.width * A.height), changed: ch };
  }, { a: a.toString("base64"), b: b.toString("base64") })) as { mean: number; changed: number };
}
const settings = async (): Promise<Record<string, string>> => (await (await fetch(`http://localhost:${drv.ports.http}/api/settings`)).json()) as Record<string, string>;
async function putSettings(u: Record<string, string>): Promise<number> {
  return (await fetch(`http://localhost:${drv.ports.http}/api/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(u) })).status;
}
const sameVals = (a: (number | boolean)[], b: (number | boolean)[]) => a.length === b.length && a.every((v, i) => v === b[i]);

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const dir = makePhantom();
  drv = new DesktopDriver();
  await drv.start();
  try {
    await resetDb(drv.ports.http);
    // 設定ストアは DB の初期化では消えない。前回の実行が残したプリセット（このプレフィックスだけ）を空文字で消す。
    const stale = Object.entries(await settings()).filter(([k, v]) => k.startsWith("cine.preset.") && v !== "").map(([k]) => k);
    if (stale.length) await putSettings(Object.fromEntries(stale.map((k) => [k, ""])));
    const live = async () => Object.entries(await settings()).filter(([k, v]) => k.startsWith("cine.preset.") && v !== "").map(([k]) => k);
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

    // ── 1 回目: 値を作って保存
    console.log("\n[1] 値を変えて保存");
    let v3d = await open3d(main);
    await openDialog(v3d);
    ok((await v3d.getByTestId("cine-preset-select").locator("option").count()) === 1, "start-empty", "最初はプリセットが無い（（なし）のみ）");
    const initVals = await readValues(v3d);
    await closeDialog(v3d);
    const sDefault = await shot(v3d, "01-default");

    await openDialog(v3d);
    const checks = await v3d.evaluate(`Array.from(${panel}.querySelectorAll('input[type=checkbox]')).filter(function(i){return !i.closest('[data-testid="cine-preset-row"]')}).length`);
    console.log(`  チェック ${checks} 個`);
    await setCheck(v3d, 0, true); // 陰影を有効化
    await v3d.waitForTimeout(300);
    await setRange(v3d, 0, 55); // 環境光
    await setRange(v3d, 1, 25); // 拡散
    await setRange(v3d, 2, 85); // 鏡面
    await setRange(v3d, 3, 30); // 鏡面強度
    await setRange(v3d, 4, 20); // 散乱
    await setRange(v3d, 5, 90); // 大域照明
    await setRange(v3d, 6, -40); // 異方性
    await setCheck(v3d, 1, false); // 不透明度から法線
    await setCheck(v3d, 2, false); // AO
    await v3d.waitForTimeout(500);
    const saved = await readValues(v3d);
    ok(!sameVals(saved, initVals), "values-changed", "（前提）値を変えられた（初期値と違う）", { initVals, saved });
    await v3d.getByTestId("cine-preset-save").click();
    await v3d.getByTestId("cine-preset-name").fill("施設A 軟部");
    await v3d.getByTestId("cine-preset-name-ok").click();
    await v3d.waitForTimeout(800);
    ok((await v3d.getByTestId("cine-preset-select").locator("option").count()) === 2, "listed", "保存すると一覧に出る");
    await shot(v3d, "02-dialog-saved");
    const keys = await live();
    ok(keys.length === 1, "stored-key", "設定ストアに 1 件（cine.preset.<id>）", keys);
    await closeDialog(v3d);
    const sSaved = await shot(v3d, "03-saved-state");
    const d0 = await pngDiff(v3d, sDefault, sSaved);
    ok(d0.mean > 0.05 || d0.changed > 50, "pixels-differ", `（前提）値を変えた描画は既定の描画と違う（平均差 ${d0.mean.toFixed(3)}・${d0.changed} 画素）`, d0);
    await v3d.close().catch(() => {});

    // ── 2 回目: 3D を開き直して、選ぶだけで再現
    console.log("\n[2] 開き直して選ぶ");
    v3d = await open3d(main);
    const sDefault2 = await shot(v3d, "03b-default-session2");
    const floor = await pngDiff(v3d, sDefault, sDefault2);
    console.log(`  雑音の床（別のセッションの同じ既定の描画どうしの差）: 平均 ${floor.mean.toFixed(3)}・${floor.changed} 画素`);
    await openDialog(v3d);
    ok(sameVals(await readValues(v3d), initVals), "reopen-default", "開き直すと値は初期値（保存は選んだときだけ効く）");
    await v3d.getByTestId("cine-preset-select").selectOption({ label: "施設A 軟部" });
    await v3d.waitForTimeout(800);
    const restored = await readValues(v3d);
    ok(sameVals(restored, saved), "values-restored", "選ぶと、ダイアログの全項目が保存時と一致", { saved, restored });
    ok((await v3d.getByTestId("cine-preset-dirty").count()) === 0, "not-dirty", "選んだ直後は「変更あり」が出ない");
    await closeDialog(v3d);
    const sRestored = await shot(v3d, "04-restored-state");
    const d1 = await pngDiff(v3d, sSaved, sRestored);
    const d2 = await pngDiff(v3d, sDefault, sRestored);
    // 別のセッションの描画どうしは、同じ状態でも完全には一致しない（雑音の床。測った値）。保存時との差が床の範囲で、既定との差よりずっと小さいことを見る。
    ok(d1.mean <= floor.mean * 1.5 + 0.02 && d1.mean < d2.mean / 3, "pixels-match", `描画が保存時と一致（保存時との差 ${d1.mean.toFixed(3)} ≦ 床 ${floor.mean.toFixed(3)}×1.5 かつ 既定との差 ${d2.mean.toFixed(3)} の 1/3 未満）`, { d1, d2, floor });
    ok(d2.mean > floor.mean * 3, "pixels-not-default", `再現した描画は既定の描画とは違う（既定との差 ${d2.mean.toFixed(3)} ＞ 床の 3 倍）`, { d2, floor });

    // 値を触ると「変更あり」、上書き、名前変更
    await openDialog(v3d);
    await v3d.getByTestId("cine-preset-select").selectOption({ label: "施設A 軟部" });
    await v3d.waitForTimeout(500);
    await setRange(v3d, 0, 70);
    await v3d.waitForTimeout(300);
    ok((await v3d.getByTestId("cine-preset-dirty").count()) === 1, "dirty", "値を触ると「（変更あり）」が出る");
    await v3d.getByTestId("cine-preset-rename").click();
    await v3d.getByTestId("cine-preset-name").fill("施設A 軟部 改");
    await v3d.getByTestId("cine-preset-name-ok").click();
    await v3d.waitForTimeout(600);
    const opts = await v3d.getByTestId("cine-preset-select").locator("option").allTextContents();
    ok(opts.includes("施設A 軟部 改") && !opts.includes("施設A 軟部"), "renamed", "名前変更が効く", opts);

    // ── 既定のプリセット
    console.log("\n[2b] 既定のプリセット（3D を開いたとき自動で使う）");
    const id0 = (await live())[0].slice("cine.preset.".length);
    const defCheck = async (v: Page): Promise<boolean> => (await v.getByTestId("cine-preset-default").isChecked());
    await closeDialog(v3d);
    await v3d.close().catch(() => {});
    v3d = await open3d(main);
    await openDialog(v3d);
    await v3d.getByTestId("cine-preset-select").selectOption({ value: id0 });
    await v3d.waitForTimeout(500);
    ok(!(await defCheck(v3d)), "default-off", "（前提）最初は既定ではない");
    await v3d.getByTestId("cine-preset-default").click();
    await v3d.waitForTimeout(800);
    ok((await settings())["cine.defaultPreset"] === id0, "default-stored", "既定にすると設定ストアへ保存される");
    ok((await v3d.getByTestId("cine-preset-select").locator("option").allTextContents()).some((o) => o.includes("既定")), "default-mark", "一覧に（既定）が付く");
    await closeDialog(v3d);
    await v3d.close().catch(() => {});
    v3d = await open3d(main); // ダイアログを開かない
    const sAuto = await shot(v3d, "03c-default-auto");
    const dAuto = (await pngDiff(v3d, sSaved, sAuto)).mean;
    const dAutoDef = (await pngDiff(v3d, sDefault, sAuto)).mean;
    ok(dAuto <= floor.mean * 1.5 + 0.02 && dAuto < dAutoDef / 3, "default-applied", `3D を開くだけで既定のプリセットの描画になる（保存時との差 ${dAuto.toFixed(3)}・床 ${floor.mean.toFixed(3)}・既定の見た目との差 ${dAutoDef.toFixed(3)}）`, { dAuto, dAutoDef, floor });
    await openDialog(v3d);
    ok((await v3d.getByTestId("cine-preset-select").inputValue()) === id0 && (await defCheck(v3d)), "default-selected", "ダイアログを開くと、そのプリセットが選択済みで既定にチェックが付いている");
    await shot(v3d, "03d-dialog-default");
    await v3d.getByTestId("cine-preset-default").click(); // 外す
    await v3d.waitForTimeout(800);
    ok((await settings())["cine.defaultPreset"] === "", "default-cleared", "外すと既定が空になる");
    await closeDialog(v3d);
    await v3d.close().catch(() => {});
    v3d = await open3d(main);
    const sOff = await shot(v3d, "03e-default-off");
    const dOff = (await pngDiff(v3d, sDefault, sOff)).mean;
    ok(dOff <= floor.mean * 1.5 + 0.02, "default-off-render", `既定を外すと、開いたときは通常の見た目に戻る（差 ${dOff.toFixed(3)}）`, { dOff, floor });
    await openDialog(v3d);
    ok((await v3d.getByTestId("cine-preset-select").inputValue()) === "", "default-off-select", "ダイアログは（なし）のまま");
    await v3d.getByTestId("cine-preset-select").selectOption({ value: id0 });
    await v3d.getByTestId("cine-preset-default").click(); // 削除の検査のため、もう一度既定にする
    await v3d.waitForTimeout(800);

    // ── 値域外・壊れた値
    console.log("\n[3] 値域外・壊れた保存値");
    const id = (await live())[0].slice("cine.preset.".length);
    const cur = JSON.parse((await settings())["cine.preset." + id]);
    cur.params.gradientOpacity = true; cur.params.gradientOpacityMin = -90000; cur.params.gradientOpacityMax = 90000;
    cur.id = "wide0001"; cur.name = "広すぎる値域";
    ok((await putSettings({ "cine.preset.wide0001": JSON.stringify(cur), "cine.preset.bad00001": "{", "cine.preset.range001": JSON.stringify({ ...cur, id: "range001", name: "範囲外", params: { ...cur.params, ambient: 9 } }) })) < 300, "put", "（前提）外から値を書き込めた");
    await closeDialog(v3d);
    await v3d.close().catch(() => {});
    v3d = await open3d(main);
    await openDialog(v3d);
    await v3d.waitForTimeout(800);
    const optNames = await v3d.getByTestId("cine-preset-select").locator("option").allTextContents();
    ok(!optNames.includes("範囲外"), "range-hidden", "範囲外の値のプリセットは一覧に出ない", optNames);
    const brokenText = (await v3d.getByTestId("cine-preset-broken").textContent().catch(() => "")) ?? "";
    ok(brokenText.includes("cine.preset.bad00001") && brokenText.includes("cine.preset.range001"), "broken-shown", "読めない 2 件が理由つきで表示される", brokenText);
    await v3d.getByTestId("cine-preset-select").selectOption({ label: "広すぎる値域" });
    await v3d.waitForTimeout(800);
    const note = (await v3d.getByTestId("cine-preset-note").textContent()) ?? "";
    ok(note.includes("丸め"), "clamp-note", "値域外の勾配不透明度は丸めて、通知が出る", note);
    const nums = (await v3d.evaluate(`Array.from(${panel}.querySelectorAll('input[type=number]')).map(function(i){return Number(i.value)})`)) as number[];
    const rangeText = (await v3d.evaluate(`Array.from(${panel}.querySelectorAll('div')).map(function(d){return d.textContent}).find(function(t){return /-?\\d+\\s*…\\s*-?\\d+/.test(t||'') && (t||'').length<60})`)) as string | undefined;
    console.log(`  勾配の最小・最大（画面）: ${JSON.stringify(nums)} ／ ${rangeText}`);
    const m = rangeText?.match(/(-?\d+)\s*…\s*(-?\d+)/);
    ok(!!m && nums.length >= 2 && nums[0] >= Number(m[1]) && nums[1] <= Number(m[2]), "clamped-values", "勾配不透明度の最小・最大が画像の値域内に入っている", { nums, rangeText });
    await shot(v3d, "05-dialog-broken-clamped");

    // ── 削除（2 度押し）
    console.log("\n[4] 削除");
    await v3d.getByTestId("cine-preset-select").selectOption({ value: id });
    await v3d.getByTestId("cine-preset-delete").click();
    ok((await v3d.getByTestId("cine-preset-select").locator("option").allTextContents()).some((o) => o.includes("施設A 軟部 改")), "delete-needs-confirm", "1 度押しでは消えない");
    await v3d.getByTestId("cine-preset-delete").click();
    await v3d.waitForTimeout(800);
    ok(!(await v3d.getByTestId("cine-preset-select").locator("option").allTextContents()).includes("施設A 軟部 改"), "deleted", "2 度押しで消える");
    ok((await settings())["cine.preset." + id] === "", "deleted-store", "設定ストアでは空文字になっている");
    ok((await settings())["cine.defaultPreset"] === "", "deleted-default", "既定のプリセットを削除すると既定も空になる");
    await closeDialog(v3d);
    await v3d.close().catch(() => {});

    // ── 回帰: ダイアログの ON/OFF とスライダーは従来どおり（描画が変わる）
    console.log("\n[5] 回帰");
    v3d = await open3d(main);
    const base = await shot(v3d, "06-reg-base");
    await openDialog(v3d);
    await setCheck(v3d, 0, true);
    await setRange(v3d, 0, 90);
    await closeDialog(v3d);
    const after = await shot(v3d, "07-reg-after");
    const dr = await pngDiff(v3d, base, after);
    ok(dr.mean > 0.05 || dr.changed > 50, "regression", `プリセットを使わない操作（陰影 ON・環境光）が従来どおり描画を変える（平均差 ${dr.mean.toFixed(3)}）`, dr);
    await v3d.close().catch(() => {});
    notReached("restart", "アプリ再起動を挟んでもプリセットが残る", "ドライバが再起動で同じデータを引き継がない。保存は既存の設定ストア（W/L プリセットと同じ）で、API の保存値の確認までに留めた");
  } finally {
    await drv.stop().catch(() => {});
    fs.writeFileSync(path.join(OUT, NEG ? "results-neg.json" : "results.json"), JSON.stringify(items, null, 1));
  }
  const n = (s: string) => items.filter((i) => i.status === s).length;
  console.log(`\n合格 ${n("合格")} / 失敗 ${n("失敗")} / 未達 ${n("未達")}`);
  for (const i of items.filter((x) => x.status === "失敗")) console.log(`  失敗: ${i.label} — 実測 ${JSON.stringify(i.measured)}`);
  exitWithSummary({ name: NEG ? "CinePresetNeg" : "CinePreset", passed: n("合格"), failures: items.filter((x) => x.status === "失敗").map((x) => x.id), unreached: items.filter((x) => x.status === "未達").map((x) => x.id), neg: NEG });
}
main().catch((e) => exitWithGeomError("CinePreset", e));
