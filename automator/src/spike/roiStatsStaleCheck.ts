/*
 * ROI を大きくしながら描いても、画像上の面積と平均が最後の形の値になるかの検査。
 *
 * 実行: cd automator && npx tsx src/spike/roiStatsStaleCheck.ts
 * 楕円・円・矩形について、ゆっくり描く／持ち手で大きくするの 2 つの操作のあと、画像上の文字・
 * プラグインに渡る値・右下の一覧が、同じ形を一気に描いた値や計測結果の表と一致することを見る。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "roi-stats-stale-check");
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
  installVerificationPlugin();
  const d = new DesktopDriver();
  await d.start();
  try {
    await resetDb(d.ports.http);
    await importFixtureCategory(d.ports.http, "ct-basic");
    const viewer = await openViewer(d);
    viewer.on("dialog", (dlg) => void dlg.accept());
    await dismissUpdateNoticeWhenShown(viewer);
    const box = (await viewer.getByTestId(HOST).boundingBox())!;
    const x0 = box.x + box.width * 0.4, y0 = box.y + box.height * 0.4;
    const x1 = x0 + 90, y1 = y0 + 70;

    /** 画像上の文字の面積。 */
    const labelArea = async () => {
      await viewer.waitForTimeout(1500);
      return num((await readTextBoxLines(viewer)).find((l) => AREA.test(l))?.replace(/^[^:：]*[:：]/, ""));
    };
    /** プラグインが受け取る値。表示の窓は読んだら閉じる（ほかのボタンを覆うため）。 */
    const plugin = async () => {
      const m = (await runPlugin(viewer)).rois?.[0]?.measurements as
        | { area?: number; longAxisMm?: number; shortAxisMm?: number }
        | undefined;
      await viewer.evaluate(`document.getElementById("hostapi-check-panel")?.remove()`);
      return m;
    };
    /** 右下の一覧の面積。読んだら ROI の脇に戻す。 */
    const cornerText = async () => {
      await setStatsPlacement(viewer, /右下に一覧|List at bottom right/);
      await viewer.waitForTimeout(800);
      const t = await viewer.getByTestId("roi-stats-corner").innerText();
      await setStatsPlacement(viewer, /ROI の脇|Beside the ROI/);
      return t.replace(/\s+/g, " ");
    };
    /** 計測結果の表の面積（開くときに計算し直す）。 */
    const tableArea = async () => {
      await openStatsDialog(viewer);
      const cell = (await readDialogRows(viewer))[0]?.[2];
      await closeStatsDialog(viewer);
      return num(cell);
    };
    /** steps=1 は一気に。それ以外は各点で 400ms 止まる（途中で再計算が走る）。 */
    const draw = async (steps: number) => {
      await viewer.mouse.move(x0, y0);
      await viewer.mouse.down();
      for (let i = 1; i <= steps; i++) {
        await viewer.mouse.move(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
        if (steps > 1) await viewer.waitForTimeout(400);
      }
      await viewer.mouse.up();
    };

    const tools: { key: string; label: RegExp; handle: [number, number]; elliptic: boolean }[] = [
      { key: "rect", label: /矩形 ROI|Rectangle ROI/, handle: [x1, y1], elliptic: false },
      { key: "ellipse", label: /楕円 ROI|Ellipse ROI/, handle: [x1, y0], elliptic: true },
      // 円の持ち手は中心と、描き終えた点。「円 ROI」は「楕円 ROI」に当たらないように指定する。
      { key: "circle", label: /(^|[^楕])円 ROI|Circle ROI/, handle: [x1, y1], elliptic: false },
    ];
    for (const t of tools) {
      console.log(`\n[${t.key}]`);
      await clearRois(viewer);
      await pickTool(viewer, t.label);
      await draw(1);
      const fast = await labelArea();
      await clearRois(viewer);
      await pickTool(viewer, t.label);
      await draw(6);
      const slow = await labelArea();
      check(fast !== null && same(slow, fast), `${t.key}: ゆっくり描いても画像上の面積が正しい`, { fast, slow });
      const m = await plugin();
      check(same(m?.area, fast), `${t.key}: プラグインが受け取る面積も正しい`, { fast, plugin: m?.area });
      if (t.key === "circle") checkCircleAxes(`${t.key} 描いた直後`, m, fast);
      if (t.elliptic) {
        // 長径・短径は呼ぶたびに頂点から出る値なので、面積のキャッシュと独立した正解になる。
        const byAxes = m?.longAxisMm && m.shortAxisMm ? (Math.PI / 4) * m.longAxisMm * m.shortAxisMm : null;
        check(byAxes !== null && Math.abs((fast ?? 0) - byAxes) < byAxes * 0.02, `${t.key}: 面積が長径・短径から求めた値と合う`, { fast, byAxes });
      }

      // 持ち手を外へ引いて大きくする。
      await viewer.mouse.move(t.handle[0], t.handle[1]);
      await viewer.waitForTimeout(300);
      await viewer.mouse.down();
      await viewer.mouse.move(t.handle[0] + 60, t.handle[1], { steps: 8 });
      await viewer.mouse.up();
      const resized = await labelArea();
      await viewer.screenshot({ path: path.join(OUT_DIR, `${t.key}-resized.png`) });
      const after = await plugin();
      const corner = await cornerText();
      const table = await tableArea(); // 最後に開く（開くと計算し直して、ほかの表示も直る）
      check(table !== null && fast !== null && table > fast * 1.1, `${t.key}: 持ち手で大きくなっている（表の面積）`, { fast, table });
      check(same(resized, table), `${t.key}: 大きくした後の画像上の面積が正しい`, { resized, table });
      check(same(after?.area, table), `${t.key}: 大きくした後にプラグインが受け取る面積が正しい`, { plugin: after?.area, table });
      if (t.key === "circle") checkCircleAxes(`${t.key} 大きくした後`, after, table);
      check(table !== null && corner.includes(String(Math.round(table))), `${t.key}: 右下の一覧の面積が正しい`, { corner, table });
    }
  } finally {
    await d.stop();
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
