/*
 * 窓の出自の経路（host API・MCP・プラグイン・同期）、融合の前景の窓、自動の窓を使う画面、
 * 余白のある画像の 3D・マスク統計・CSV を実アプリで通す（実アプリ＋合成 DICOM）。
 *
 * 実行:  cd automator && npx tsx src/spike/windowPathsCheck.ts
 *   LABEL=old|new  出力先。old は、比べる版で画像を撮るだけ（出自などの新しい項目は確かめない）
 *   ONLY=a,b       項目を絞る
 * 前提: MCP の中継（frontend で npm run build:mcp）
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DESKTOP_RUN_DATA_DIR, DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { McpStdio } from "./mcpStdioClient.js";

const OLD = process.env.LABEL === "old";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "window-paths", OLD ? "old" : "new");
const PLUGIN_ID = "window-source-check";
const { check, summary } = createChecker();
const report: Record<string, unknown> = {};
type Range = { lower: number; upper: number };

async function range(v: Page, i = 0): Promise<Range> {
  return (await v.evaluate(`window.__graphyDebug.getImagePixelRange()[${i}].voiRange`)) as Range;
}
async function origins(v: Page): Promise<string[]> {
  return v.getByTestId("status-wl-origin").evaluateAll((els) => els.map((e) => e.getAttribute("data-origin") ?? ""));
}
const hostSources = (v: Page) =>
  v.evaluate(`window.__wsHost.getTargets().map((t) => window.__wsHost.getViewState(t.tileId)?.windowSource ?? null)`) as Promise<(string | null)[]>;

async function box(l: Locator): Promise<{ x: number; y: number; w: number; h: number }> {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width, h: b.height };
}
const canvasOf = (v: Page, tile = 0) => v.getByTestId("series-viewer-root").nth(tile).locator("canvas").first();
async function drag(v: Page, tile = 0, dx = 60, dy = 30): Promise<void> {
  const c = await box(canvasOf(v, tile));
  await v.mouse.move(c.x, c.y);
  await v.mouse.down();
  await v.waitForTimeout(400);
  await v.mouse.move(c.x + dx, c.y + dy, { steps: 6 });
  await v.waitForTimeout(150);
  await v.mouse.up();
  await v.waitForTimeout(1200);
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  const data = path.join(OUT_DIR, "dicom");
  fs.mkdirSync(data, { recursive: true });
  const py = process.env.GRAPHY_TEST_PYTHON ?? "python3";
  for (const [script, dir] of [["windowPathsSynth.py", "paths"], ["windowSourceSynth.py", "source"]]) {
    const gen = spawnSync(py, ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", script), path.join(data, dir)], { encoding: "utf8" });
    if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);
  }
  const plugin = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.mkdirSync(plugin, { recursive: true });
  for (const f of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(AUTOMATOR_ROOT, "plugins", PLUGIN_ID, f), path.join(plugin, f));

  const userData = path.join(OUT_DIR, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: false }));
  const driver = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${userData}`] });
  let mcp: McpStdio | null = null;
  try {
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    await fetch(`http://127.0.0.1:${driver.ports.http}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ "roi.excludePadding": "false" }) });
    const imp = await importPaths(driver.ports.http, [data]);
    check(imp.failed === 0, "合成データを取り込めた", imp);
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await driver.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });

    const row = (name: string) => page.locator('[data-testid^="series-row-"]').filter({ hasText: `${name}-END` }).first();
    const select = async (name: string) => {
      const patient = name.startsWith("WP-") ? "SYNTHPATHS" : "SYNTHWINSRC";
      await page.getByTestId("search-patientid-input").fill(patient);
      await page.getByTestId("search-allperiod-chip").click();
      await page.getByTestId("search-submit-button").click();
      await page.waitForTimeout(1200);
      await page.locator('[data-testid^="study-row-"]').first().click();
      await page.waitForTimeout(800);
      await row(name).click();
      await page.waitForTimeout(1000);
    };
    const open2d = async (name: string): Promise<Page> => {
      await select(name);
      const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
      await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
      await v.waitForTimeout(3_500);
      return v;
    };
    const open3d = async (name: string): Promise<Page> => {
      await select(name);
      const v = await driver.waitForNewPage(() => page.locator('button[title="3D Viewer"]').click(), (url) => url.includes("viewer3d"));
      await v.getByText("W/L", { exact: true }).first().waitFor({ timeout: 120_000 });
      await v.waitForTimeout(4_000);
      return v;
    };
    const addTile = async (v: Page, name: string) => {
      const item = v.locator("div[draggable=true]").filter({ hasText: `${name}-END` }).last();
      await item.getByRole("button", { name: "＋" }).or(item.getByRole("button", { name: "+" })).first().click();
      await v.waitForTimeout(4_000);
    };
    const shot = (v: Page, name: string) => v.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
    const only = process.env.ONLY?.split(",");
    const run = async (name: string, body: () => Promise<void>) => {
      if (only && !only.includes(name)) return;
      console.log(`\n[${name}]`);
      try {
        await body();
      } catch (e) {
        check(false, `${name}: 検査が最後まで動いた`, String(e).slice(0, 600));
        for (const [i, w] of driver.app.windows().entries()) await w.screenshot({ path: path.join(OUT_DIR, `fail-${name}-${i}.png`) }).catch(() => undefined);
      } finally {
        for (const w of driver.app.windows()) if (w !== page) await w.close().catch(() => undefined);
        await page.waitForTimeout(1000);
      }
    };

    await run("host", async () => {
      const v = await open2d("WP-XA");
      await v.getByTestId("viewer2d-menu-plugins").click();
      await v.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
      await v.waitForFunction("!!window.__wsHost", undefined, { timeout: 20_000 });
      mcp = McpStdio.fromRepo(path.join(userData, "mcp-endpoint.json"), "window-paths-check");
      await mcp.init();
      const mcpSources = async () => {
        const r = await mcp!.call("get_viewer_state");
        if (r.isError) throw new Error(r.text);
        return (r.json as { tiles: { windowSource?: string }[] }).tiles.map((t) => t.windowSource ?? null);
      };
      check((await hostSources(v))[0] === "header", "host API: 開いた直後は header", await hostSources(v));
      check((await mcpSources())[0] === "header", "MCP: 開いた直後は header", await mcpSources());

      // プラグインが開いた一時タイル
      await v.evaluate(`(async () => {
        const [c, r] = [256, 256];
        const data = new Float32Array(c * r);
        for (let i = 0; i < data.length; i++) data[i] = i % c;
        window.__wsTile = await window.__wsHost.openTransientSeries({ label: "probe", maps: [{ name: "m", volume: { data, dims: [c, r, 1], unit: "" }, window: { center: 128, width: 256 } }] });
      })()`);
      await v.waitForTimeout(3_000);
      const tiles = await v.getByTestId("series-viewer-root").count();
      await shot(v, "plugin-tile");
      const o = await origins(v);
      check(tiles === 2 && o[1] === "plugin", "プラグインが開いたタイルの窓は plugin", [tiles, o]);
      const hs = (await v.evaluate(`window.__wsHost.getViewState(window.__wsTile.tileId)?.windowSource ?? null`)) as string | null;
      check(hs === "plugin", "host API: プラグインのタイルは plugin", hs);
      check((await mcpSources()).includes("plugin"), "MCP: plugin が返る", await mcpSources());
      (mcp as McpStdio | null)?.close?.();
    });

    // 表示状態（GSPS）の読み込み。当てる先がグリッドの先頭セルで、読み込みの操作は単独の表示にしか無いため、
    // 画面の操作では窓が当たらない（この変更の前から）。当たらないことを記録して、未達として数えない。
    await run("gsps", async () => {
      const v = await open2d("WP-XA");
      await v.getByTestId("xa-pr-open").click();
      await v.locator('[data-testid^="xa-pr-apply-"]').first().click({ timeout: 30_000 });
      await v.waitForTimeout(1500);
      await v.getByTestId("xa-pr-close").click();
      report.gsps = await range(v);
      await shot(v, "gsps");
      console.log(`  [未達] GSPS（窓 1000/2000）を当てた後の窓: ${JSON.stringify(report.gsps)}`);
    });

    await run("sync", async () => {
      const v = await open2d("WS-PARTIAL");
      await addTile(v, "WS-LATER");
      check((await v.getByTestId("series-viewer-root").count()) === 2, "タイルを 2 枚並べた");
      for (const i of [0, 1]) await v.getByTestId("tile-sync-toggle").nth(i).click();
      await v.waitForTimeout(800);
      const before = await range(v, 1);
      await drag(v, 0);
      const after = await range(v, 1);
      const o = await origins(v);
      await shot(v, "sync");
      check(after.lower !== before.lower || after.upper !== before.upper, "同期の相手の窓が動く", [before, after]);
      check(o[0] === "user" && o[1] === "sync", "出自: 操作した側は user、相手は sync", o);
    });

    await run("fusion", async () => {
      const v = await open2d("WP-BASE");
      const tile = v.getByTestId("series-viewer-root").first();
      const b = (await tile.boundingBox())!;
      await v.getByText(/WP-FG-END/).first().dragTo(tile, { targetPosition: { x: b.width / 2, y: b.height / 2 } });
      await v.waitForTimeout(6_000);
      await shot(v, "fusion");
      // 画像（256 画素の正方形を画面に合わせたもの）の横位置ごとの明るさ
      const png = path.join(OUT_DIR, "fusion-tile.png");
      const c = await box(canvasOf(v));
      const side = Math.min(c.w, c.h);
      await v.screenshot({ path: png, clip: { x: c.x - side / 2, y: c.y - side / 2, width: side, height: side } });
      const lum = spawnSync(py, ["-I", "-c", "import sys; from PIL import Image; a=Image.open(sys.argv[1]).convert('RGB'); w,h=a.size\nfor x in (0.3,0.6,0.8): print(*a.getpixel((int(w*x),int(h*0.65))))", png], { encoding: "utf8" }).stdout.trim().split("\n").map((l) => l.split(" ").map(Number));
      report.fusion = lum;
      console.log(`  横 30% / 60% / 80% の画素: ${JSON.stringify(lum)}`);
      if (!OLD) check(JSON.stringify(lum[0]) === JSON.stringify(lum[1]) && JSON.stringify(lum[2]) !== JSON.stringify(lum[1]), "前景は DICOM の窓（700 未満は同じ色、窓の中で変わる）", lum);
    });

    await run("wlauto", async () => {
      const v = await open2d("WS-PAD");
      const opened = await range(v);
      await drag(v);
      await v.getByTestId("viewer2d-menu-image").click();
      await v.getByTestId("viewer2d-menu-wl-preset").hover();
      await v.getByTestId("menu-wl-adjust").click();
      const dlg = v.getByTestId("wl-adjust-dialog");
      await dlg.waitFor();
      await v.waitForTimeout(1500);
      await dlg.getByRole("button", { name: "自動", exact: true }).click();
      await v.waitForTimeout(1500);
      const r = await range(v);
      await shot(v, "wl-adjust-auto");
      check(r.lower >= -1 && r.upper <= 1001, "調整ダイアログの「自動」は余白を数えない", [opened, r]);
    });

    await run("pad3d", async () => {
      for (const name of ["WS-PAD", "WS-NOPAD"]) {
        const v = await open3d(name);
        const text = (await v.getByText("W/L", { exact: true }).first().locator("..").textContent()) ?? "";
        const m = /(-?[\d.]+)\s*\/\s*(-?[\d.]+)/.exec(text);
        const lower = m ? Number(m[1]) - Number(m[2]) / 2 : NaN;
        await shot(v, `3d-${name}`);
        check(name === "WS-PAD" ? lower >= -60 : lower < -1500, `3D の初期の窓（${name}）: ${name === "WS-PAD" ? "余白を数えない" : "対照は負の値まで含む"}`, [text, lower]);
        await v.close();
      }
    });

    await run("centerline", async () => {
      const v = await open3d("WS-PAD");
      const id = (await v.evaluate(`window.__graphyDebug.addViewer3dCenterline([[-20,0,0],[0,0,6],[20,0,12]])`)) as string;
      await v.getByTestId(`scene3d-row-${id}`).click();
      await v.getByRole("button", { name: "中心線解析…" }).click();
      const input = v.locator('label:has-text("WL W") input').first();
      await input.waitFor({ timeout: 60_000 });
      await input.fill("0.5");
      await input.press("Enter");
      await input.blur();
      await v.waitForTimeout(1500);
      const value = await input.inputValue();
      await shot(v, "centerline");
      check(value === "0.5", "中心線解析の WL W に 0.5 が入る（下限 1 に戻されない）", value);
    });

    await run("maskstats", async () => {
      for (const name of ["WS-PAD", "WS-NOPAD"]) {
        const v = await open2d(name);
        const c = await box(canvasOf(v));
        await v.mouse.click(c.x, c.y);
        await v.getByTestId("viewer2d-menu-roiTools").click();
        await v.getByRole("button", { name: /^しきい値/ }).first().click();
        await v.waitForTimeout(1500);
        for (const [tid, val] of [["threshold-lower", "-3000"], ["threshold-upper", "3000"]]) {
          await v.getByTestId(tid).fill(val);
          await v.getByTestId(tid).press("Enter");
        }
        await v.getByTestId("threshold-scope-all").click();
        await v.waitForTimeout(4000);
        await v.getByTestId("threshold-commit").click();
        await v.waitForTimeout(2000);
        await v.getByTestId("viewer2d-menu-roiTools").click();
        await v.getByRole("button", { name: /ROI マネージャ/ }).first().click();
        await v.getByTestId("roi-mgr-stats-all").click();
        const dlg = v.getByTestId("roi-stats-dialog");
        await dlg.waitFor();
        await v.waitForTimeout(3000);
        await v.evaluate(`navigator.clipboard.writeText = async (t) => { window.__csv = t; }`);
        await dlg.getByRole("button", { name: "⧉ CSV" }).click();
        await v.waitForTimeout(500);
        const csv = (await v.evaluate(`window.__csv`)) as string;
        const line = (await dlg.getByTestId("roi-stats-padding").allTextContents()).join(" ");
        await shot(v, `maskstats-${name}`);
        const head = csv.split(/\r?\n/)[0].split(",");
        const cols = head.filter((h) => /padding/i.test(h));
        fs.writeFileSync(path.join(OUT_DIR, `maskstats-${name}.csv`), csv);
        if (name === "WS-PAD") check(/余白 \d+ 画素を含む/.test(line) && cols.length > 0, "マスク統計: 余白の画素数と CSV の列が出る", [line, head]);
        else check(line === "" && cols.length === 0, "対照: 余白の無い画像には行も列も出ない", [line, cols]);
        await v.close();
      }
    });

    await run("suvpet", async () => {
      const first = async (v: Page, name: string) => {
        const z = await v.getByTestId("dim-slider-z").first().inputValue();
        const c = await box(canvasOf(v));
        await v.mouse.move(c.x + 3, c.y + 3);
        await v.mouse.move(c.x, c.y);
        await v.waitForTimeout(800);
        const value = (await v.getByTestId("status-value").first().innerText()).trim();
        const r = await range(v);
        const png = path.join(OUT_DIR, `${name}-tile.png`);
        const side = Math.min(c.w, c.h);
        await v.screenshot({ path: png, clip: { x: c.x - side * 0.3, y: c.y - side * 0.3, width: side * 0.6, height: side * 0.6 } });
        const max = Number(spawnSync(py, ["-I", "-c", "import sys; from PIL import Image; print(Image.open(sys.argv[1]).convert('L').getextrema()[1])", png], { encoding: "utf8" }).stdout.trim());
        await shot(v, name);
        console.log(`  ${name}: z=${z} 値=${value} 窓=${JSON.stringify(r)} 中央部の最大の明るさ=${max}`);
        report[name] = { z, value, r, max };
        check(/SUV/i.test(value) && z === "0", `${name}: 先頭スライスで SUV 校正が掛かっている`, [z, value]);
        check(max < 200 && r.upper > r.lower, `${name}: 信号の無い先頭スライスは白くならない`, [max, r]);
        return r;
      };
      const v = await open2d("WP-SUV");
      await v.getByTestId("viewer2d-menu-image").click();
      await v.getByTestId("menu-suv").click();
      await v.getByTestId("suv-dialog").waitFor();
      await v.waitForTimeout(2000);
      await v.getByTestId("suv-apply").click();
      await v.waitForTimeout(3000);
      const applied = await first(v, "suv-applied");
      await v.mouse.wheel(0, 100);
      await v.waitForTimeout(1500);
      await shot(v, "suv-second");
      const r2 = await range(v);
      check(Math.abs(r2.upper - applied.upper) < 1e-6 && Math.abs(r2.lower - applied.lower) < 1e-6, "次のスライスでも同じ SUV の窓", [applied, r2]);
    });

    await run("suvr", async () => {
      const v = await open2d("WP-SUVR");
      const c = await box(canvasOf(v));
      const side = Math.min(c.w, c.h);
      await v.getByTestId("viewer2d-menu-roi").click();
      await v.getByRole("button", { name: /矩形 ROI/ }).first().click();
      await v.mouse.move(c.x - side * 0.1, c.y);
      await v.mouse.down();
      await v.mouse.move(c.x + side * 0.1, c.y + side * 0.15, { steps: 8 });
      await v.mouse.up();
      await v.waitForTimeout(1500);
      await v.getByTestId("viewer2d-menu-image").click();
      await v.getByTestId("menu-suv").click();
      await v.getByTestId("suv-type").selectOption("suvr");
      await v.waitForTimeout(2500);
      await v.getByTestId("suv-apply").click();
      await v.waitForTimeout(3000);
      const r = await range(v);
      await shot(v, "suvr");
      report.suvr = r;
      console.log(`  SUVR の既定の窓（元の単位）: ${JSON.stringify(r)}`);
    });

    await run("slicer", async () => {
      await select("WP-SLICE");
      const v = await driver.waitForNewPage(() => page.locator('button[title="Slicer"]').click(), (url) => url.includes("slicer"));
      await v.waitForTimeout(8_000);
      await v.locator('label:has-text("枚数") input').fill("3");
      await v.getByRole("button", { name: "再構成", exact: true }).click();
      await v.waitForTimeout(8_000);
      await shot(v, "slicer");
    });
  } finally {
    fs.writeFileSync(path.join(OUT_DIR, "report.json"), JSON.stringify(report, null, 1));
    await driver.stop().catch(() => undefined);
    fs.rmSync(plugin, { recursive: true, force: true });
  }
}

main()
  .then(() => process.exit(summary() === 0 ? 0 : 1))
  .catch((e) => {
    console.error(e);
    process.exit(2);
  });
