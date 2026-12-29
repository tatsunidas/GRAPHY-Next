/*
 * ROI・塗りの編集の取り消し・やり直し（Ctrl+Z / Ctrl+Shift+Z と ROI マネージャのボタン）の実アプリ検査。
 * 塗りは一覧の体積（画素数から出る）で、形の ROI は一覧の行と、保存された内容で確かめる。
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { dragOnCanvasHost } from "../common/pointerDrag.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "edit-undo-check");
const PLUGIN_ID = "hostapi-check";
const HOST = "viewer2d-canvas-host";

const AREA = /面積|Area/;
/** 起動の後に遅れて出る更新の案内は、出たときに閉じる（操作を覆う）。 */
async function dismissUpdateNoticeWhenShown(page: Page): Promise<void> {
  await page.addLocatorHandler(page.getByRole("button", { name: /^(後で|Later)$/ }), async (later) => {
    await later.click();
  });
}
/** 円の長径・短径が直径（面積から逆算）と合うか。 */
function checkCircleAxes(label: string, m: { longAxisMm?: number; shortAxisMm?: number } | undefined, area: number | null): void {
  const d = area === null ? null : 2 * Math.sqrt(area / Math.PI);
  const ok = (v: number | undefined) => v !== undefined && d !== null && Math.abs(v - d) < d * 0.01;
  check(ok(m?.longAxisMm) && ok(m?.shortAxisMm), `${label}: プラグインが受け取る長径・短径が直径`, { diameter: d, long: m?.longAxisMm, short: m?.shortAxisMm });
}
const failures: string[] = [];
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

function installVerificationPlugin(): void {
  const src = path.join(AUTOMATOR_ROOT, "plugins", PLUGIN_ID);
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(src)) fs.copyFileSync(path.join(src, name), path.join(dst, name));
}

async function runPlugin(viewerPage: Page): Promise<Payload> {
  await viewerPage.evaluate(`delete window.__hostApiCheck`);
  await viewerPage.getByTestId("viewer2d-menu-plugins").click();
  await viewerPage.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
  await viewerPage.getByTestId("hostapi-check-panel").waitFor({ state: "visible", timeout: 10_000 });
  return viewerPage.evaluate(`window.__hostApiCheck`) as Promise<Payload>;
}

interface Payload {
  rois?: Array<{
    roiUid: string;
    tool: string;
    measurements: { mean?: number; unit?: string; area?: number };
  }>;
}

async function readTextBoxLines(page: Page): Promise<string[]> {
  return page.evaluate(`
    (function () {
      var host = document.querySelector('[data-testid="${HOST}"]');
      if (!host) return [];
      var out = [];
      host.querySelectorAll("svg text").forEach(function (t) {
        var spans = t.querySelectorAll("tspan");
        if (spans.length) spans.forEach(function (s) { out.push((s.textContent || "").trim()); });
        else out.push((t.textContent || "").trim());
      });
      return out.filter(function (s) { return s.length > 0; });
    })()
  `) as Promise<string[]>;
}

async function pickTool(page: Page, labelRe: RegExp, menu: "roi" | "measure" = "roi"): Promise<void> {
  await page.getByTestId(`viewer2d-menu-${menu}`).click();
  await page.getByRole("button", { name: labelRe }).first().click();
  await page.waitForTimeout(250);
}

async function clearRois(page: Page): Promise<void> {
  await page.getByTestId("viewer2d-menu-roi").click();
  await page.getByRole("button", { name: /^(ROI を全消去|Clear ROIs)$/ }).first().click();
  await page.waitForTimeout(800);
  // 計測（長さ・プローブなど）は「計測」メニューの別の全消去。ROI と計測の両方を空にする。
  await page.getByTestId("viewer2d-menu-measure").click();
  await page.getByRole("button", { name: /^(計測を全消去|Clear measurements)$/ }).first().click();
  await page.waitForTimeout(800);
}

async function readDialogRows(page: Page): Promise<string[][]> {
  return page.evaluate(`
    (function () {
      var dlg = document.querySelector('[data-testid="roi-stats-dialog"]');
      if (!dlg) return [];
      var out = [];
      dlg.querySelectorAll("tbody tr").forEach(function (tr) {
        var cells = [];
        tr.querySelectorAll("td").forEach(function (td) { cells.push((td.textContent || "").trim()); });
        out.push(cells);
      });
      return out;
    })()
  `) as Promise<string[][]>;
}

async function openStatsDialog(page: Page): Promise<void> {
  // ROI マネージャ（右パネル）を開いてから Σ。
  const sigma = page.getByTitle(/計測結果を一覧|Show measurements for all/);
  if (!(await sigma.isVisible().catch(() => false))) {
    await page.getByTestId("viewer2d-menu-roiTools").click();
    await page.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await page.waitForTimeout(500);
  }
  await page.getByTitle(/計測結果を一覧|Show measurements for all/).first().click();
  await page.getByTestId("roi-stats-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await page.waitForTimeout(1200); // 画素の読み込み＋計算
}

async function closeStatsDialog(page: Page): Promise<void> {
  await page.getByTestId("roi-stats-dialog").getByTitle(/閉じる|Close/).first().click();
  await page.waitForTimeout(300);
}

async function openViewer(driver: DesktopDriver): Promise<Page> {
  const mainPage = driver.page;
  mainPage.on("console", (m) => {
    if (m.type() === "error") console.log(`  [renderer error] ${m.text()}`);
  });
  await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
  await openFirstSeriesInViewer(mainPage, createStepRecorder());
  const viewerPage = await driver.waitForNewPage(
    () => mainPage.getByTestId("viewer2d-toolbar-button").click(),
    (url) => url.includes("2dviewer"),
  );
  await viewerPage.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
  await viewerPage.waitForTimeout(3000);
  return viewerPage;
}

async function setStatsPlacement(page: Page, labelRe: RegExp): Promise<void> {
  await page.getByTestId("viewer2d-menu-roiTools").click();
  await page.getByRole("button", { name: /統計の表示|Statistics display/ }).first().hover();
  await page.waitForTimeout(250);
  await page.getByRole("button", { name: labelRe }).first().click();
  await page.waitForTimeout(300);
}

const num = (text: string | undefined): number | null => {
  const m = /-?\d+(\.\d+)?/.exec(text ?? "");
  return m ? Number(m[0]) : null;
};
/** 表示の丸め（整数か小数 2 桁）を見込んだ一致。 */
const same = (a: number | null | undefined, b: number | null | undefined) =>
  a != null && b != null && Math.abs(a - b) <= Math.max(1, Math.abs(b) * 0.001);

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const d = new DesktopDriver();
  await d.start();
  try {
    await resetDb(d.ports.http);
    await importFixtureCategory(d.ports.http, "ct-basic");
    const v = await openViewer(d);
    await dismissUpdateNoticeWhenShown(v);
    const menu = async (name: RegExp) => {
      await v.getByTestId("viewer2d-menu-roiTools").click();
      await v.getByRole("button", { name }).first().click();
      await v.waitForTimeout(1200);
    };
    await menu(/ROI マネージャ|ROI manager/i);
    await menu(/ROI ブラシ|ROI Brush/);
    const box = (await v.getByTestId(HOST).boundingBox())!;
    const at = (fx: number, fy: number): [number, number] => [box.x + box.width * fx, box.y + box.height * fy];
    const drag = async (from: [number, number], to: [number, number]) => {
      await v.mouse.move(...from);
      await v.mouse.down();
      await v.mouse.move(...to, { steps: 6 });
      await v.mouse.up();
      await v.waitForTimeout(1200);
    };
    /** 塗り ROI の体積（mL）。行が無ければ null。 */
    const volume = async (): Promise<number | null> => {
      const rows = v.locator('[data-testid="roi-row"][data-kind="painted"]');
      if (!(await rows.count())) return null;
      const m = /([\d.]+)\s*mL/.exec(await rows.first().innerText());
      return m ? Number(m[1]) : 0;
    };
    const shapeRowCount = () => v.locator('[data-testid="roi-row"][data-kind="shape"]').count();
    const key = async (combo: string) => {
      await v.keyboard.press(combo);
      await v.waitForTimeout(1500);
    };
    const undoButton = v.getByTestId("roi-mgr-undo");
    check(await undoButton.isDisabled(), "何も編集していないと［戻す］は押せない");

    console.log("\n[塗り]");
    const vols: (number | null)[] = [];
    for (const fy of [0.35, 0.5, 0.65]) {
      await drag(at(0.4, fy), at(0.48, fy));
      vols.push(await volume());
    }
    check(vols.every((x, i) => x !== null && x > (i ? vols[i - 1]! : 0)), "3 回塗ると体積が増える", vols);
    check(/塗り|Paint/.test(await undoButton.innerText()), "［戻す］に操作の名前が出る", await undoButton.innerText());
    await v.screenshot({ path: path.join(OUT_DIR, "1-painted.png") });
    const back: (number | null)[] = [];
    for (let i = 0; i < 3; i++) {
      await key("Control+z");
      back.push(await volume());
    }
    check(back[0] === vols[1] && back[1] === vols[0] && !back[2], "Ctrl+Z 3 回で 1 回ずつ戻り、開始時の量（0）になる", { vols, back });
    await v.screenshot({ path: path.join(OUT_DIR, "2-undone.png") });
    const again: (number | null)[] = [];
    for (let i = 0; i < 3; i++) {
      await key("Control+Shift+z");
      again.push(await volume());
    }
    check(JSON.stringify(again) === JSON.stringify(vols), "Ctrl+Shift+Z 3 回で元の結果に戻る", { vols, again });

    console.log("\n[形の ROI]");
    await pickTool(v, /楕円 ROI|Ellipse ROI/);
    await drag(at(0.25, 0.6), at(0.32, 0.7));
    check((await shapeRowCount()) === 1, "楕円を描くと行が 1 つできる", await shapeRowCount());
    await undoButton.click();
    await v.waitForTimeout(1500);
    check((await shapeRowCount()) === 0, "［戻す］で楕円が消える", await shapeRowCount());
    check((await volume()) === vols[2], "楕円を戻しても塗りは変わらない", await volume());
    await v.getByTestId("roi-mgr-redo").click();
    await v.waitForTimeout(1500);
    check((await shapeRowCount()) === 1, "［やり直し］で楕円が戻る", await shapeRowCount());
    await v.screenshot({ path: path.join(OUT_DIR, "3-redone.png") });

    console.log("\n[自動選択（本体が画素を書く道具）]");
    await menu(/^3D Wand/);
    const before = await volume();
    await v.mouse.click(...at(0.5, 0.45));
    await v.getByTestId("wand-commit").waitFor({ state: "visible", timeout: 20_000 });
    await v.waitForTimeout(1500);
    const count = Number(await v.getByTestId("wand-count").innerText());
    await v.getByTestId("wand-commit").click();
    await v.waitForTimeout(1500);
    const after = await volume();
    check(count > 0 && after !== null && before !== null && after !== before, "自動選択を確定すると量が変わる", { count, before, after });
    await key("Control+z");
    check((await volume()) === before, "Ctrl+Z で自動選択の前の量に戻る", { before, now: await volume() });
    await key("Control+Shift+z");
    check((await volume()) === after, "やり直すと自動選択の後の量になる", { after, now: await volume() });
    await key("Control+z");

    console.log("\n[削除の取り消し]");
    v.on("dialog", (d) => void d.accept());
    const rows = () => v.getByTestId("roi-row").count();
    const vol0 = await volume();
    const n0 = await rows();
    const s0 = await shapeRowCount();
    const paintedDelete = v.locator('[data-testid="roi-row"]:not([data-kind="shape"]) [data-testid="roi-row-delete"]').first();
    await paintedDelete.click();
    await v.waitForTimeout(1200);
    check((await rows()) === n0 - 1, "塗り ROI を削除すると行が減る", { n0, now: await rows() });
    await key("Control+z");
    check((await rows()) === n0 && (await volume()) === vol0, "Ctrl+Z で塗り ROI が同じ量で戻る", { n0, rows: await rows(), vol0, now: await volume() });
    await key("Control+Shift+z");
    check((await rows()) === n0 - 1, "やり直すと塗り ROI がまた消える", { now: await rows() });
    await key("Control+z");
    await v.locator('[data-testid="roi-row"][data-kind="shape"] [data-testid="roi-row-delete"]').first().click();
    await v.waitForTimeout(1200);
    check((await shapeRowCount()) === s0 - 1, "形の ROI を削除すると行が減る", { s0, now: await shapeRowCount() });
    await key("Control+z");
    check((await shapeRowCount()) === s0, "Ctrl+Z で形の ROI が戻る", { s0, now: await shapeRowCount() });
    await v.screenshot({ path: `${OUT_DIR}/4-delete-undone.png` });
    // 保存先を直接読む。患者キーは検査用のデータの患者 ID。
    const saved = async (): Promise<{ masks: number; rois: number; buried: number }> => {
      await v.waitForTimeout(3000);
      return v.evaluate(async (pid) => {
        const origin = (window as { __GRAPHY_API_BASE__?: string }).__GRAPHY_API_BASE__ ?? "";
        const q = `patientKey=${encodeURIComponent(pid)}`;
        const masks = await fetch(`${origin}/api/roi-masks?${q}`);
        const doc = await fetch(`${origin}/api/rois?${q}`);
        if (!masks.ok || !doc.ok) throw new Error(`api ${masks.status} ${doc.status}`);
        const file = JSON.parse((await doc.json()).json || "{}");
        return { masks: (await masks.json()).length, rois: file.rois?.length ?? 0, buried: file.deleted?.length ?? 0 };
      }, "HCC_001");
    };
    const s1 = await saved();
    check(s1.masks === 1 && s1.rois === 1 && s1.buried === 0, "削除を戻した 2 つが保存先に残り、削除の記録は消える", s1);
    await key("Control+Shift+z"); // 塗り ROI の削除をやり直す前の段は「形の削除」
    const s2 = await saved();
    check(s2.rois === 0 && s2.masks === 1, "形の削除をやり直すと、保存先からも消える", s2);
    await key("Control+z");
    const s3 = await saved();
    check(s3.rois === 1 && s3.buried === 0, "もう一度戻すと、保存先に戻る", s3);

    console.log("\n[分割した塗りの 1 つを消して戻す]");
    const painted = () => v.locator('[data-testid="roi-row"]:not([data-kind="shape"])');
    const summaries = () => v.getByTestId("mask-summary").allInnerTexts();
    await painted().first().getByTestId("roi-row-select").check();
    await v.getByRole("button", { name: "分割", exact: true }).click();
    await v.waitForTimeout(2500);
    const parts = await summaries();
    check(parts.length >= 2, "分割すると塗り ROI が 2 つ以上になる", parts);
    if (parts.length >= 2) {
      await painted().first().getByTestId("roi-row-delete").click();
      await v.waitForTimeout(1500);
      check((await summaries()).length === parts.length - 1, "分割した 1 つを消すと行が減る", await summaries());
      await key("Control+z");
      await v.waitForTimeout(800);
      check(JSON.stringify(await summaries()) === JSON.stringify(parts), "戻すと、行と量が分割の直後と同じ", { parts, now: await summaries() });
      await v.screenshot({ path: `${OUT_DIR}/5-split-undone.png` });
      await key("Control+Shift+z");
      check((await summaries()).length === parts.length - 1, "やり直すと、また消える", await summaries());
      await key("Control+z");
    }

    console.log("\n[表示の操作は混ざらない]");
    await v.mouse.move(...at(0.7, 0.3));
    await v.keyboard.down("Control");
    await v.mouse.wheel(0, -300);
    await v.keyboard.up("Control");
    await v.waitForTimeout(800);
    await key("Control+z");
    check((await shapeRowCount()) === 0, "拡大の後の Ctrl+Z は、楕円の作成を戻す", await shapeRowCount());
  } finally {
    await d.stop();
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(2); });
