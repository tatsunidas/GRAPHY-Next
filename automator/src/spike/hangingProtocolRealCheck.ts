/*
 * ハンギングプロトコルの「現在の配置から保存」と適用を、実データの検査で、デスクトップ版と Web 版の両方で確かめるスパイク。
 * 合成データでの網羅的な検査は hangingProtocolCheck.ts。ここは実データと Web 版だけを見る。
 *
 * 実行（専用ポート）:
 *   cd automator
 *   HP_DATA=<複数の CT シリーズを持つ検査のフォルダ> HP_MODE=desktop \
 *     GRAPHY_AUTOMATOR_HTTP_PORT=18290 GRAPHY_AUTOMATOR_SCP_PORT=18291 GRAPHY_AUTOMATOR_VITE_PORT=18293 \
 *     timeout 600 npx tsx src/spike/hangingProtocolRealCheck.ts
 *   HP_MODE=web で Web 版（ブラウザ）。
 *
 * 期待する並びは、検査が持つシリーズ番号の大きい順 2 本（手で決めた並び）。実装の並べ替えの規則は写さない。
 * 前提: backend jar、`frontend`・`desktop`・`automator` で `npm ci` 済み。
 */
import fs from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { WebDriver } from "../driver/webDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer, waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const MODE = process.env.HP_MODE === "web" ? "web" : "desktop";
const DATA = process.env.HP_DATA;
if (!DATA || !fs.existsSync(DATA)) throw new Error("HP_DATA に実データのフォルダを指定してください");
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", `hanging-protocol-real-${MODE}`);

const failures: string[] = [];
const pending: string[] = [];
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

const tiles = (page: Page): Locator => page.locator("[data-tile-id]");
const grid = (page: Page): Locator => page.getByTestId("viewer2d-tile-grid");

async function tileSeries(page: Page): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < (await tiles(page).count()); i++) {
    out.push((await tiles(page).nth(i).getAttribute("data-tile-id"))!.split("|")[1]);
  }
  return out;
}

async function gridShape(page: Page): Promise<string> {
  return `${await grid(page).getAttribute("data-grid-rows")}x${await grid(page).getAttribute("data-grid-cols")}`;
}

async function boxes(page: Page): Promise<{ x: number; y: number }[]> {
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < (await tiles(page).count()); i++) {
    const b = (await tiles(page).nth(i).boundingBox())!;
    out.push({ x: Math.round(b.x), y: Math.round(b.y) });
  }
  return out;
}

/** タイルの画像欄のうち、明るい画素の割合（画像が描かれているかを画素で見る）。 */
async function litRatio(page: Page, i: number): Promise<number> {
  const buf = await tiles(page).nth(i).getByTestId("viewer2d-canvas-host").first().screenshot();
  const expr = `(async () => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = "data:image/png;base64,${buf.toString("base64")}"; });
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, img.width, img.height).data;
    let n = 0; for (let k = 0; k < d.length; k += 4) if (d[k] > 60) n++;
    return n / (d.length / 4);
  })()`;
  return (await page.evaluate(expr)) as number;
}

async function openLayoutMenu(page: Page): Promise<void> {
  await page.getByTestId("viewer2d-menu-view").click();
  await page.getByTestId("viewer2d-menu-layout").click();
  await page.getByTestId("layout-hanging-apply").waitFor({ state: "visible", timeout: 10_000 });
}

async function run(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const desktop = MODE === "desktop" ? new DesktopDriver() : null;
  const web = MODE === "web"
    ? new WebDriver({ http: 18290, scp: 18291, vite: 18293 }, { viewport: { width: 1600, height: 900 }, locale: "ja-JP" })
    : null;
  const driver = (desktop ?? web)!;
  await driver.start();
  try {
    const http = driver.ports.http;
    const api = async (p: string): Promise<any> => {
      const r = await fetch(`http://localhost:${http}${p}`);
      if (!r.ok) throw new Error(`${p}: ${r.status}`);
      return r.json();
    };
    const putSettings = async (u: Record<string, string>): Promise<void> => {
      const r = await fetch(`http://localhost:${http}/api/settings`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(u),
      });
      if (!r.ok) throw new Error(`PUT /api/settings: ${r.status}`);
    };
    const savedProtocols = async (): Promise<Array<Record<string, any>>> =>
      Object.entries(await api("/api/settings") as Record<string, string>)
        .filter(([k, v]) => k.startsWith("hanging.protocol.") && v !== "").map(([, v]) => JSON.parse(v));

    console.log(`\n[0] ${MODE}: 実データを取り込む`);
    await resetDb(http);
    const imp = await importPaths(http, [DATA!]);
    check(imp.imported > 0 && imp.failed === 0, "実データを取り込めた", imp);
    const left = Object.keys(await api("/api/settings")).filter((k) => k.startsWith("hanging.protocol."));
    await putSettings({ ...Object.fromEntries(left.map((k) => [k, ""])), "viewer.hangingAutoApply": "" });
    check((await savedProtocols()).length === 0, "保存は 0 件から始まる（この検査の前提）");

    const studies: { studyInstanceUid: string }[] = await api("/api/studies");
    check(studies.length === 1, "検査は 1 件", studies.length);
    const studyUid = studies[0].studyInstanceUid;
    const all: { seriesInstanceUid: string; seriesNumber: number; modality: string }[] = await api(`/api/studies/${studyUid}/series`);
    const ct = all.filter((s) => s.modality === "CT").sort((a, b) => b.seriesNumber - a.seriesNumber);
    check(ct.length >= 2, "CT のシリーズが 2 本以上ある（この検査の前提）", all.map((s) => [s.modality, s.seriesNumber]));
    const [first, second] = ct; // 番号の大きい順
    const wanted = [first.seriesInstanceUid, second.seriesInstanceUid];

    console.log("\n[1] 既定の操作でビューアを開く");
    const mainPage = driver.page;
    let page: Page;
    if (desktop) {
      await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
      await openFirstSeriesInViewer(mainPage, createStepRecorder());
      page = await desktop.waitForNewPage(() => mainPage.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
      await page.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 15_000 });
      await desktop.app.evaluate(({ BrowserWindow }) => {
        for (const w of BrowserWindow.getAllWindows()) {
          if (!w.webContents.getURL().includes("2dviewer")) continue;
          w.unmaximize(); // 最大化されていると setBounds が効かない
          w.setBounds({ x: 0, y: 0, width: 1500, height: 860 });
        }
      });
    } else {
      await mainPage.reload();
      await waitForMainScreenReady(mainPage, 60_000);
      await dismissStartupDialogs(mainPage);
      await mainPage.getByTestId("search-allperiod-chip").click();
      await mainPage.getByTestId("search-submit-button").click();
      await mainPage.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
      await mainPage.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });
      page = await web!.waitForNewPage(() => mainPage.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
      await page.locator('[data-testid="viewer2d-canvas-host"] canvas').first().waitFor({ timeout: 60_000 });
    }
    page.on("console", (m) => { if (m.type() === "error") console.log(`  [viewer error] ${m.text()}`); });
    page.on("pageerror", (e) => console.log(`  [pageerror] ${e.message}`));
    await page.waitForTimeout(4000);
    const start = await tileSeries(page);
    check(start.length === 1, "開いた直後は 1 枚", start);
    await page.screenshot({ path: path.join(OUT_DIR, "01-opened.png") });

    const byNumber = (nums: number[], rows: number, cols: number): string =>
      JSON.stringify({ id: "setup", name: "setup", version: 1, match: {}, slots: nums.map((n) => ({ series: { numberEquals: n } })), grid: { rows, cols } });
    const applyJson = async (json: string): Promise<void> => {
      await openLayoutMenu(page);
      await page.getByTestId("layout-hanging-apply").click();
      await page.getByTestId("hanging-apply-dialog").waitFor({ state: "visible", timeout: 10_000 });
      await page.getByTestId("hanging-json").fill(json);
      await page.getByTestId("hanging-check").click();
      await page.waitForTimeout(1500);
      await page.getByTestId("hanging-apply").click();
      await page.waitForTimeout(4000);
    };
    const applySaved = async (id: string): Promise<void> => {
      await openLayoutMenu(page);
      await page.getByTestId("layout-hanging-apply").click();
      await page.getByTestId("hanging-saved").selectOption(id);
      await page.getByTestId("hanging-check").click();
      await page.waitForTimeout(1500);
      await page.getByTestId("hanging-apply").click();
      await page.waitForTimeout(4000);
    };

    console.log("\n[2] 配置を整えて「現在の配置から保存」");
    await applyJson(byNumber([first.seriesNumber, second.seriesNumber], 1, 2));
    check(JSON.stringify(await tileSeries(page)) === JSON.stringify(wanted) && (await gridShape(page)) === "1x2", "番号の大きい順に 2 枚を 1 行 2 列に並べた（この検査の前提）", [await tileSeries(page), await gridShape(page)]);
    await openLayoutMenu(page);
    await page.getByTestId("layout-hanging-save").click();
    await page.getByTestId("hanging-save-dialog").waitFor({ state: "visible", timeout: 10_000 });
    await page.getByTestId("hanging-save-row").first().waitFor({ state: "visible", timeout: 10_000 });
    const same = await page.getByTestId("hanging-save-row").evaluateAll((els) => els.map((e) => e.getAttribute("data-same")));
    check(JSON.stringify(same) === '["true","true"]', "既定の指定のままで 2 行とも同じシリーズが選ばれる", same);
    const dlgText = await page.getByTestId("hanging-save-dialog").innerText();
    check(!dlgText.includes("{{") && !dlgText.includes("viewer2d."), "文言に差し込み漏れ・訳の抜けが無い", dlgText);
    await page.getByTestId("hanging-save-name").fill("real data layout");
    await page.getByTestId("hanging-save-portrait-on").check();
    await page.screenshot({ path: path.join(OUT_DIR, "02-save-dialog.png") });
    await page.getByTestId("hanging-save-commit").click();
    await page.waitForTimeout(2000);
    const saved = await savedProtocols();
    check(saved.length === 1 && saved[0].name === "real data layout", "1 件保存された", saved.map((x) => x.name));
    check(JSON.stringify([saved[0]?.grid, saved[0]?.gridPortrait]) === JSON.stringify([{ rows: 1, cols: 2 }, { rows: 2, cols: 1 }]), "行×列と、縦長の窓の配置が保存される", [saved[0]?.grid, saved[0]?.gridPortrait]);

    console.log("\n[3] 別の配置にしてから、保存した規則を適用");
    await applyJson(byNumber([second.seriesNumber], 1, 1));
    check(JSON.stringify(await tileSeries(page)) === JSON.stringify([second.seriesInstanceUid]) && (await gridShape(page)) === "1x1", "別の配置（1 枚）にした（この検査の前提）", [await tileSeries(page), await gridShape(page)]);
    await page.screenshot({ path: path.join(OUT_DIR, "03-other-layout.png") });
    await applySaved(saved[0].id);
    check(JSON.stringify(await tileSeries(page)) === JSON.stringify(wanted) && (await gridShape(page)) === "1x2", "保存した規則を適用すると、順と行×列が保存時と同じになる", [await tileSeries(page), await gridShape(page)]);
    const b = await boxes(page);
    check(b.length === 2 && b[0].x < b[1].x && b[0].y === b[1].y, "画面でも左右に並ぶ", b);
    const lit = [await litRatio(page, 0), await litRatio(page, 1)];
    check(lit.every((v) => v > 0.02), "2 枚とも画像が描かれている（明るい画素が 2% 超）", lit);
    await page.screenshot({ path: path.join(OUT_DIR, "04-applied-landscape.png") });

    console.log("\n[4] 縦長の窓では縦長用の配置");
    await applyJson(byNumber([second.seriesNumber], 1, 1));
    if (desktop) {
      await desktop.app.evaluate(({ BrowserWindow }) => {
        for (const w of BrowserWindow.getAllWindows()) {
          if (!w.webContents.getURL().includes("2dviewer")) continue;
          w.unmaximize();
          w.setBounds({ x: 0, y: 0, width: 1000, height: 1400 });
        }
      });
    } else {
      await page.setViewportSize({ width: 1000, height: 1400 });
    }
    await page.waitForTimeout(2500);
    const [iw, ih] = (await page.evaluate("[window.innerWidth, window.innerHeight]")) as [number, number];
    if (ih > iw) {
      await applySaved(saved[0].id);
      check(JSON.stringify(await tileSeries(page)) === JSON.stringify(wanted) && (await gridShape(page)) === "2x1", "縦長では 2 行 1 列", [await tileSeries(page), await gridShape(page)]);
      const bp = await boxes(page);
      check(bp.length === 2 && bp[0].y < bp[1].y && bp[0].x === bp[1].x, "画面でも上下に積まれる", bp);
      const litP = [await litRatio(page, 0), await litRatio(page, 1)];
      check(litP.every((v) => v > 0.02), "縦長でも 2 枚とも画像が描かれている", litP);
      await page.screenshot({ path: path.join(OUT_DIR, "05-applied-portrait.png") });
    } else {
      pending.push(`縦長の窓にできなかった（内寸 ${iw}x${ih}。画面の高さが足りない）`);
    }
    await putSettings({ [`hanging.protocol.${saved[0].id}`]: "" });
  } finally {
    await driver.stop();
  }

  console.log(`\n${MODE}: 合格 ${passed} / 失敗 ${failures.length} / 未達 ${pending.length}`);
  for (const p of pending) console.log(` 未達: ${p}`);
  if (failures.length > 0) {
    console.log(failures.map((f) => ` - ${f}`).join("\n"));
    process.exit(1);
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
