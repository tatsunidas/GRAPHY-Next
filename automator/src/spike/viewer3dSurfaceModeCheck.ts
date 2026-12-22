/*
 * 3D ビューアの「Surface」モードの実アプリ検査。
 *  - Surface ではボリュームのアクターが不可視で、面は表示されたまま。VR・MIP・MinIP へ戻すと可視に戻る（Ortho・Slab は従来どおり不可視）
 *  - 面が 0 個の Surface では、画面（キャンバス）に何も描かれず、案内が出る（負例: 同じ 0 個の VR では描かれる）
 *  - 面を作った状態の Surface で、キャンバスに面だけが描かれる
 *  - MCP set_3d_render_mode: 許可オフで拒否・未知のモード（ortho・slab を含む）を拒否・surface/vr で切り替わる
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19690 GRAPHY_AUTOMATOR_SCP_PORT=19691 GRAPHY_AUTOMATOR_VITE_PORT=19693 \
 *          timeout 900 npx tsx src/spike/viewer3dSurfaceModeCheck.ts
 * 前提: frontend で `npm run build:mcp` 済み。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "viewer3d-surface-mode");
const { check, summary } = createChecker();
const N = 96;
const SPHERES = [{ c: [0, 0, 0], r: 30, v: 100 }, { c: [0, 0, 0], r: 14, v: 700 }];

type AnyWin = { webContents: { getURL(): string; capturePage(r: unknown): Promise<{ toBitmap(): Buffer }> } };
const dbg = <T>(p: Page, code: string): Promise<T> => p.evaluate(`window.__graphyDebug.${code}`) as Promise<T>;
async function setInput(p: Page, testid: string, v: number): Promise<void> {
  await p.evaluate(({ testid, v }) => {
    const el = document.querySelector(`[data-testid="${testid}"]`) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, String(v));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, { testid, v });
}
async function openViewer3d(driver: DesktopDriver): Promise<Page> {
  const page = driver.page;
  const v3d = await driver.waitForNewPage(() => page.locator('button[title="3D Viewer"]').click(), (url) => url.includes("viewer3d"));
  v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${e.message.slice(0, 200)}`));
  await v3d.locator('[data-testid="viewer3d-mode-mip"]').waitFor({ timeout: 300_000 });
  await v3d.waitForTimeout(3000);
  return v3d;
}
async function loadCase(driver: DesktopDriver, dir: string): Promise<{ imported: number; failed: number }> {
  const page = driver.page;
  await resetDb(driver.ports.http);
  await page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2'); localStorage.setItem('graphy.locale','ja')");
  await page.reload({ waitUntil: "domcontentloaded" });
  const imp = await importPaths(driver.ports.http, [dir]);
  await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
  await openFirstSeriesInViewer(page, createStepRecorder());
  return imp;
}
/** 3D 窓のキャンバス領域で、黒でない画素の数（Electron の capturePage の生の画素。デコーダ不要）。 */
async function litPixels(d: DesktopDriver, v3d: Page): Promise<number> {
  await v3d.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  await v3d.waitForTimeout(400);
  const full = (await v3d.locator("canvas").first().boundingBox())!;
  // 四隅の向きキューブや文字の覆いを避け、中央の 50% だけを見る
  const box = { x: full.x + full.width * 0.25, y: full.y + full.height * 0.25, width: full.width * 0.5, height: full.height * 0.5 };
  return d.app.evaluate(async ({ BrowserWindow }, rect) => {
    const w = BrowserWindow.getAllWindows().find((x: { webContents: { getURL(): string } }) => x.webContents.getURL().includes("viewer3d")) as unknown as AnyWin;
    const img = await w.webContents.capturePage({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });
    const b = img.toBitmap();
    let n = 0;
    for (let i = 0; i < b.length; i += 4) if (Math.max(b[i], b[i + 1], b[i + 2]) > 24) n++;
    return n;
  }, box);
}
const volVisible = (p: Page) => dbg<boolean | null>(p, "getVolumeVisible()");
const sceneVisible = async (p: Page) => (await dbg<{ visible: boolean }[]>(p, "getScene3dState()")).filter((o) => o.visible).length;

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (control: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: control }));
  prefs(false);
  const dir = path.join(OUT, "p1");
  fs.rmSync(dir, { recursive: true, force: true });
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(SPHERES), "--n", String(N), "--bg", "-1000", "--patient-id", "PH-SURFMODE"], { stdio: "ignore" });

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  try {
    const imp = await loadCase(d, dir);
    check(imp.imported === N && imp.failed === 0, `（前提）合成 CT ${N} 枚を取り込めた`, imp);
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 300 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "surfmode-check");
    await mcp.init();
    const call = (tool: string, args: Record<string, unknown> = {}) => mcp!.call(tool, args);

    console.log("\n[0] 許可オフ（MCP）");
    check(/control-disabled/.test((await call("set_3d_render_mode", { mode: "surface" })).text), "オフで呼ぶと control-disabled");
    prefs(true);

    const v3d = await openViewer3d(d);
    await v3d.evaluate("globalThis.__name = (f) => f");
    console.log("\n[1] 面が 0 個: VR と Surface の画面");
    check((await volVisible(v3d)) === true, "（前提）VR ではボリュームが可視");
    const litVr = await litPixels(d, v3d);
    check(litVr > 2000, "（前提・負例用）面が 0 個の VR は、キャンバスに描かれる", litVr);
    await v3d.getByTestId("viewer3d-mode-surface").click();
    await v3d.waitForTimeout(800);
    check((await volVisible(v3d)) === false, "Surface ではボリュームのアクターが不可視");
    check((await v3d.getByTestId("viewer3d-surface-empty").count()) === 1, "面が 0 個なら案内が出る");
    const litWithHint = await litPixels(d, v3d);
    // 案内の文字（DOM）は中央領域に重なるので、画素を数える間だけ隠す（描かれているのはキャンバスか、を見る）
    await v3d.evaluate("document.querySelector('[data-testid=\"viewer3d-surface-empty\"]').style.visibility = 'hidden'");
    const litEmpty = await litPixels(d, v3d);
    check(litEmpty < 50, "面が 0 個の Surface は、キャンバスに何も描かれない（案内を除く）", { litEmpty, litWithHint, litVr });
    check(litWithHint > litEmpty, "（確認）案内を隠すと画素が減る＝残っていたのは案内の文字だった", { litWithHint, litEmpty });
    check((await v3d.getByTestId("viewer3d-lut-button").count()) === 0, "Surface では LUT・不透明度カーブの欄を出さない");

    console.log("\n[2] Surface のまま面を作る");
    await v3d.getByTestId("scene3d-threshold-surface").click();
    await v3d.getByTestId("tsurf-dialog").waitFor();
    await setInput(v3d, "tsurf-row-1-threshold", 50);
    await setInput(v3d, "tsurf-row-2-threshold", 400);
    await v3d.getByTestId("tsurf-create").click();
    await v3d.getByTestId("tsurf-result").waitFor({ timeout: 120_000 });
    await v3d.getByTestId("tsurf-close").click();
    check((await v3d.getByTestId("viewer3d-surface-empty").count()) === 0, "面ができると案内が消える");
    check((await sceneVisible(v3d)) === 2, "面は 2 つとも表示されている");
    check((await volVisible(v3d)) === false, "面を作ってもボリュームは不可視のまま（自動で VR に戻らない）");
    const litSurf = await litPixels(d, v3d);
    check(litSurf > 500, "面だけがキャンバスに描かれる（0 個のときより多い）", { litSurf, litEmpty });
    await v3d.screenshot({ path: path.join(OUT, "surface-mode.png") });

    console.log("\n[3] モードの行き来（ボリュームの可視と、面が残ること）");
    const expectVisible: Record<string, boolean> = { vr: true, mip: true, minip: true, ortho: false, slab: false, surface: false };
    for (const m of ["vr", "mip", "minip", "ortho", "slab", "surface", "vr"]) {
      await v3d.getByTestId(`viewer3d-mode-${m}`).click();
      await v3d.waitForTimeout(700);
      check((await volVisible(v3d)) === expectVisible[m], `${m}: ボリュームの可視 = ${expectVisible[m]}`);
      check((await sceneVisible(v3d)) === 2, `${m}: 面は 2 つとも残っている`);
    }
    const litVrSurf = await litPixels(d, v3d);
    check(litVrSurf > litSurf, "VR＋面は、面だけより多く描かれる（ボリュームが戻った）", { litVrSurf, litSurf });

    console.log("\n[4] MCP set_3d_render_mode");
    const r1 = await call("set_3d_render_mode", { mode: "surface" });
    check(!r1.isError && /surface/.test(r1.text), "surface を受け付ける", r1.text);
    await v3d.waitForTimeout(700);
    check((await volVisible(v3d)) === false, "MCP の surface で、ボリュームが不可視になる");
    check(await v3d.getByTestId("viewer3d-mode-surface").evaluate((el) => getComputedStyle(el as HTMLElement).backgroundColor !== getComputedStyle(document.querySelector('[data-testid="viewer3d-mode-vr"]') as HTMLElement).backgroundColor), "Surface のボタンが選択の見た目になる");
    for (const bad of ["ortho", "slab", "SURFACE", "foo"]) {
      const r = await call("set_3d_render_mode", { mode: bad });
      check(!!r.isError, `未知・非対応のモード ${bad} は拒否される`, r.text);
    }
    check((await volVisible(v3d)) === false, "拒否されたあとも状態は変わらない");
    const r2 = await call("set_3d_render_mode", { mode: "vr" });
    check(!r2.isError, "vr を受け付ける", r2.text);
    await v3d.waitForTimeout(700);
    check((await volVisible(v3d)) === true, "MCP の vr で、ボリュームが可視に戻る");
    check(!/PH-SURFMODE|PHANTOM/i.test(r1.text + r2.text), "結果に患者情報を含まない");
  } finally {
    mcp?.close();
    await d.stop().catch(() => {});
  }
  process.exitCode = summary() ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
