/*
 * 3D ビューア: 「VR プリセットで陰影も切り替える」設定・設定メニュー・パストレース（Cinematic v2）のプリセット追従の実アプリ検査
 * （Electron・実 3D ビューア）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 1500 npx tsx src/spike/presetShadingCheck.ts
 *
 * [1] メニュー: 「表示」に Cinematic の設定が無く、「設定」にあり、押すとダイアログが開く。チェック項目の状態が出る。
 * [2] 陰影: 既定（オン）では組み込みプリセットが陰影を上書きする。オフにすると、色・不透明度だけが変わり、画面で調整した陰影が残る。
 *     設定は設定ストア（viewer3d.presetShading）に保存され、3D を開き直しても保たれる。
 * [3] パストレース: 開始して収束を待ち、カメラに触らずプリセットを変えると、パストレースの画像が変わる（修正前は変わらない）。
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

const OUT = path.join(AUTOMATOR_ROOT, ".results", "preset-shading-check");
const PID = `PH-PSH-${Date.now() % 100000}`;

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
  const r = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", "96", "--patient-id", PID], { encoding: "utf8" });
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
  await v3d.getByRole("button", { name: "設定", exact: true }).click();
  await v3d.getByText("Cinematic レンダリング設定…").click();
  await v3d.getByTestId("cine-preset-select").waitFor({ state: "visible", timeout: 20_000 });
}
async function closeDialog(v3d: Page): Promise<void> {
  await v3d.getByRole("button", { name: "閉じる", exact: true }).click();
  await v3d.getByTestId("cine-preset-select").waitFor({ state: "detached", timeout: 10_000 });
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

type Lut = { rgba: number[]; cine: Record<string, number | boolean> };
const lut3d = async (p: Page) => (await p.evaluate("window.__graphyDebug.getLut3d()")) as Lut;
const sameRgba = (a: Lut, b: Lut) => a.rgba.length === 1024 && a.rgba.every((v, i) => Math.abs(v - b.rgba[i]) <= 1);
const sameCine = (a: Lut, b: Lut) => Object.keys(a.cine).length === 13 && Object.entries(a.cine).every(([k, v]) => b.cine[k] === v);
const sel = (p: Page) => p.getByTestId("viewer3d-vr-preset");
const choose = async (p: Page, value: string) => {
  await sel(p).selectOption(value);
  await p.waitForTimeout(800);
};
const canvasShot = async (p: Page, name: string) => {
  await p.waitForTimeout(2500);
  const png = await p.locator("canvas").first().screenshot();
  fs.writeFileSync(path.join(OUT, `${name}.png`), png);
  return png;
};
async function openVr(main: Page): Promise<Page> {
  const v = await open3d(main);
  await v.getByTestId("viewer3d-mode-vr").click();
  await v.waitForTimeout(1500);
  return v;
}
/** 設定メニューを開く（開いたままにして、中の項目を調べる）。 */
async function openSettingsMenu(v: Page): Promise<void> {
  await v.getByTestId("viewer3d-menu-settings").click();
  await v.getByTestId("viewer3d-menu-cinematic").waitFor({ state: "visible", timeout: 10_000 });
}
async function shadingChecked(v: Page): Promise<boolean> {
  await openSettingsMenu(v);
  const on = (await v.getByTestId("viewer3d-menu-preset-shading").getAttribute("aria-checked")) === "true";
  await v.keyboard.press("Escape");
  await v.mouse.click(5, 5); // 外側のクリックでメニューを閉じる
  return on;
}
async function toggleShading(v: Page): Promise<void> {
  await openSettingsMenu(v);
  await v.getByTestId("viewer3d-menu-preset-shading").click();
  await v.waitForTimeout(800);
}
async function settingsDialogEdit(v: Page, ambient: string, specular: string): Promise<void> {
  await openSettingsMenu(v);
  await v.getByTestId("viewer3d-menu-cinematic").click();
  await v.getByTestId("cine-preset-select").waitFor({ state: "visible", timeout: 20_000 });
  const dialogRange = (i: number) => v.locator('[data-testid="cine-preset-row"]').locator("xpath=..").locator("input[type=range]").nth(i);
  await dialogRange(0).fill(ambient);
  await dialogRange(2).fill(specular);
  await v.getByRole("button", { name: "閉じる", exact: true }).click();
  await v.getByTestId("cine-preset-select").waitFor({ state: "detached", timeout: 10_000 });
}
const stats = async (v: Page) =>
  (await v.evaluate(() => {
    const g = (window as unknown as { __graphyDebug?: { getCinematicStats?: () => unknown } }).__graphyDebug;
    return g?.getCinematicStats ? g.getCinematicStats() : undefined;
  })) as { phase: string; frameCount: number } | null | undefined;
async function waitFrames(v: Page, atLeast: number, timeoutMs: number): Promise<number | null> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const s = await stats(v);
    if (s && s.phase === "running" && s.frameCount >= atLeast) return s.frameCount;
    await v.waitForTimeout(500);
  }
  return null;
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const dir = makePhantom();
  drv = new DesktopDriver();
  await drv.start();
  try {
    await resetDb(drv.ports.http);
    await putSettings({ "viewer3d.presetShading": "" }); // 前回の痕跡を消す（既定＝オンから始める）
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
    let v = await openVr(main);

    console.log("\n[1] メニュー");
    await v.getByRole("button", { name: "表示", exact: true }).click();
    ok((await v.getByText("Cinematic レンダリング設定…").count()) === 0 && (await v.getByTestId("viewer3d-menu-smoothing").count()) === 1, "menu-view", "「表示」に Cinematic の設定は無い（平滑化は残る）");
    await v.mouse.click(5, 5);
    await openSettingsMenu(v);
    await v.screenshot({ path: path.join(OUT, "menu-settings.png") });
    ok((await v.getByTestId("viewer3d-menu-preset-shading").getAttribute("aria-checked")) === "true", "menu-default-on", "「VR プリセットで陰影も切り替える」は既定でチェックされている");
    await v.getByTestId("viewer3d-menu-cinematic").click();
    await v.getByTestId("cine-preset-select").waitFor({ state: "visible", timeout: 20_000 });
    ok(true, "menu-open", "「設定」→「Cinematic レンダリング設定…」でダイアログが開いた");
    await v.getByRole("button", { name: "閉じる", exact: true }).click();
    await v.getByTestId("cine-preset-select").waitFor({ state: "detached", timeout: 10_000 });

    console.log("\n[2] 陰影");
    await choose(v, "CT-Bones");
    const bones0 = await lut3d(v);
    ok(bones0.cine.specular === 0, "bones-spec0", "（前提）組み込みの CT-Bones の鏡面は 0", bones0.cine.specular);
    await choose(v, "CT-AAA");
    const aaa0 = await lut3d(v);
    ok(!sameRgba(aaa0, bones0), "presets-differ", "（前提）CT-Bones と CT-AAA は色・不透明度の関数が違う");
    await settingsDialogEdit(v, "60", "90");
    const edited = await lut3d(v);
    ok(edited.cine.ambient === 0.6 && edited.cine.specular === 0.9, "edit", "陰影を画面（設定ダイアログ）で変えられた", edited.cine);
    await choose(v, "CT-Bones");
    const onB = await lut3d(v);
    ok(sameCine(onB, bones0) && !sameCine(onB, edited), "on-overwrites", "オン（既定）: 組み込みプリセットを選ぶと、陰影はプリセットの値で上書きされる（従来どおり）", onB.cine);

    await settingsDialogEdit(v, "60", "90");
    const e2 = await lut3d(v);
    await toggleShading(v);
    ok((await shadingChecked(v)) === false, "off-checked", "チェックを外すと、メニューの表示が外れる");
    let st = "";
    for (let i = 0; i < 20 && st !== "off"; i++) { st = (await settings())["viewer3d.presetShading"] ?? ""; if (st !== "off") await v.waitForTimeout(300); }
    ok(st === "off", "off-saved", "設定ストアに viewer3d.presetShading=off が保存された", st);
    const colorBefore = await lut3d(v);
    await choose(v, "CT-AAA");
    const offA = await lut3d(v);
    ok(sameCine(offA, e2), "off-keeps", "オフ: 組み込みプリセットを選んでも、画面で調整した陰影（環境光 0.6・鏡面 0.9）が残る", { got: offA.cine, want: e2.cine });
    ok(!sameRgba(offA, colorBefore), "off-color-changes", "オフでも、色と不透明度はプリセットのものに変わる");
    await canvasShot(v, "off-aaa");

    console.log("\n[2b] 開き直しても保たれる");
    await v.close();
    v = await openVr(main);
    ok((await shadingChecked(v)) === false, "persist-off", "3D を開き直しても、チェックは外れたまま（設定が読まれた）");
    await toggleShading(v);
    ok((await shadingChecked(v)) === true, "on-again", "もう一度押すとチェックが付く");
    st = "";
    for (let i = 0; i < 20 && st !== "on"; i++) { st = (await settings())["viewer3d.presetShading"] ?? ""; if (st !== "on") await v.waitForTimeout(300); }
    ok(st === "on", "on-saved", "設定ストアに viewer3d.presetShading=on が保存された", st);
    await choose(v, "CT-Bones");
    ok(sameCine(await lut3d(v), bones0), "on-again-overwrites", "オンに戻すと、組み込みプリセットがまた陰影を上書きする", (await lut3d(v)).cine);

    console.log("\n[3] パストレース");
    await choose(v, "CT-Bones");
    const vtkA = await canvasShot(v, "vtk-bones");
    await choose(v, "CT-AAA");
    const vtkB = await canvasShot(v, "vtk-aaa");
    const dvtk = await pngDiff(v, vtkA, vtkB);
    ok(dvtk.changed > 500, "vtk-differs", "（前提）パストレースなしで、2 つのプリセットの画は違う", dvtk);
    await choose(v, "CT-Bones");
    await v.getByTestId("viewer3d-cinematic-toggle").click();
    try { await v.getByTestId("cine2-confirm").waitFor({ state: "visible", timeout: 4000 }); await v.getByTestId("cine2-confirm-start").click(); } catch { /* ハードウェア描画では確認が出ない */ }
    const f1 = await waitFrames(v, 12, 240_000);
    if (f1 === null) {
      notReached("pt-running", "パストレースが走って 12 フレーム蓄積する", `240 秒待っても running にならない（stats=${JSON.stringify(await stats(v))}）。以降の画像比較は行わない`);
    } else {
      ok(true, "pt-running", `パストレースが走って蓄積した（${f1} フレーム）`);
      const ptA = await canvasShot(v, "pt-bones");
      await choose(v, "CT-AAA"); // カメラには触らない
      await v.waitForTimeout(1500);
      const f2 = await waitFrames(v, 12, 240_000);
      const ptB = await canvasShot(v, "pt-aaa");
      const dpt = await pngDiff(v, ptA, ptB);
      console.log(`    パストレース A→B の差: 平均 ${dpt.mean.toFixed(2)}・10 以上違う画素 ${dpt.changed}（vtk の A→B は 平均 ${dvtk.mean.toFixed(2)}・${dvtk.changed}）`);
      ok(f2 !== null && dpt.changed > 0.5 * dvtk.changed, "pt-follows", "カメラに触らずプリセットを変えると、パストレースの画像が変わる（同じ 2 つのプリセットの vtk の差の半分より多くの画素が変わる）", { dpt, frames: f2 });
      await v.getByTestId("viewer3d-cinematic-toggle").click(); // 止める
    }
    await v.screenshot({ path: path.join(OUT, "final.png") });
  } finally {
    await putSettings({ "viewer3d.presetShading": "" }).catch(() => undefined);
    await drv.stop().catch(() => undefined);
  }
  const n = (s: Res["status"]) => items.filter((x) => x.status === s).length;
  console.log(`\n${n("合格")} 合格 / ${n("失敗")} 失敗 / ${n("未達")} 未達`);
  exitWithSummary({ name: "PresetShading", passed: n("合格"), failures: items.filter((x) => x.status === "失敗").map((x) => x.id), unreached: items.filter((x) => x.status === "未達").map((x) => x.id) });
}

main().catch((e) => exitWithGeomError("PresetShading", e));
