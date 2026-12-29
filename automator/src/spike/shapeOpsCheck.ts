/*
 * 自由曲線のはさみ、差（A − B）、塗り ROI の行の操作の実アプリ検査。塗りは一覧の体積（画素数から出る）で確かめる。
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "shape-ops-check");
const HOST = "viewer2d-canvas-host";

/** 起動の後に遅れて出る更新の案内は、出たときに閉じる（操作を覆う）。 */
async function dismissUpdateNoticeWhenShown(page: Page): Promise<void> {
  await page.addLocatorHandler(page.getByRole("button", { name: /^(後で|Later)$/ }), async (later) => {
    await later.click();
  });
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

async function pickTool(page: Page, labelRe: RegExp, menu: "roi" | "measure" = "roi"): Promise<void> {
  await page.getByTestId(`viewer2d-menu-${menu}`).click();
  await page.getByRole("button", { name: labelRe }).first().click();
  await page.waitForTimeout(250);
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

const path_ = (name: string) => path.join(OUT_DIR, `${name}.png`);

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const d = new DesktopDriver();
  await d.start();
  try {
    await resetDb(d.ports.http);
    await importFixtureCategory(d.ports.http, "ct-basic");
    const v = await openViewer(d);
    await dismissUpdateNoticeWhenShown(v);
    v.on("dialog", (x) => void x.accept());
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
    const stroke = (fy: number, x0 = 0.4, x1 = 0.48) => drag(at(x0, fy), at(x1, fy));
    const painted = () => v.locator('[data-testid="roi-row"][data-kind="painted"]');
    const vols = async (): Promise<number[]> =>
      (await v.getByTestId("mask-summary").allInnerTexts()).map((t) => Number(/([\d.]+)\s*mL/.exec(t)?.[1] ?? 0));
    const key = async (combo: string) => {
      await v.keyboard.press(combo);
      await v.waitForTimeout(1500);
    };
    const lock = (i: number) => painted().nth(i).getByTestId("roi-row-lock").click();
    const editOff = async () => {
      await v.locator('[data-testid="roi-active-brush"][data-active="1"]').click();
      await v.waitForTimeout(500);
    };
    const activate = async (i: number) => {
      const b = painted().nth(i).getByTestId("roi-active-brush");
      if ((await b.getAttribute("data-active")) !== "1") await b.click();
      await v.waitForTimeout(500);
    };
    const openRules = async () => {
      const box = v.getByTestId("edit-rules");
      if ((await box.getAttribute("open")) === null) await box.locator("summary").click();
    };
    const rule = async (name: "overwrite" | "area" | "eraser", value: string) => {
      await openRules();
      await v.getByTestId(`rules-${name}`).selectOption(value);
    };
    const resetRules = async () => {
      await openRules();
      const b = v.getByTestId("rules-reset");
      if (await b.count()) await b.click();
    };

    /** 同じなぞりでも画素の端は少し揺れる（0.5 mL まで）。 */
    const near = (x: number | undefined, y: number) => x !== undefined && Math.abs(x - y) <= 0.5;
    const last = (xs: number[]) => xs[xs.length - 1];
    const rows = () => painted().count();
    const dialog = async (name: string) => {
      await v.getByTestId(`scissors-${name}`).click();
      await v.waitForTimeout(600);
    };
    const path = async (pts: Array<[number, number]>, release = true) => {
      await v.mouse.move(...at(...pts[0]));
      await v.mouse.down();
      for (const p of pts.slice(1)) await v.mouse.move(...at(...p), { steps: 8 });
      if (release) await v.mouse.up();
      await v.waitForTimeout(1500);
    };
    const square = (x: number, y: number, w: number, h: number): Array<[number, number]> => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

    console.log("\n[自由曲線]");
    await stroke(0.4);
    const a0 = (await vols())[0];
    check(a0 > 0, "A を塗る", a0);
    await menu(/はさみ|Scissors/i);
    await stroke(0.62, 0.3, 0.38);
    const withRect = (await vols())[0];
    await key("Control+z");
    await dialog("shape-free");
    await path(square(0.3, 0.62, 0.08, 0.001));
    check((await vols())[0] === a0, "面積の無い線では変わらない", await vols());
    await path(square(0.55, 0.55, 0.08, 0.1));
    const withFree = (await vols())[0];
    check(withFree > a0, "自由曲線で囲むと塗られる", { a0, withFree });
    await v.screenshot({ path: path_("1-lasso") });
    await key("Control+z");
    check((await vols())[0] === a0, "Ctrl+Z で戻る", await vols());
    // 同じ四角を矩形と自由曲線で塗り、量を突き合わせる。
    await dialog("shape-rect");
    await drag(at(0.55, 0.55), at(0.63, 0.65));
    const rect = (await vols())[0] - a0;
    await key("Control+z");
    await dialog("shape-free");
    check(rect > 0 && Math.abs(withFree - a0 - rect) / rect < 0.05, "同じ四角は、矩形とほぼ同じ量になる", { rect, free: withFree - a0, withRect });
    await dialog("op-erase");
    await path(square(0.42, 0.3, 0.3, 0.2));
    const erased = (await vols())[0];
    check(erased < a0, "消すで、囲んだ内側が消える", { a0, erased });
    await key("Control+z");
    await v.mouse.move(...at(0.42, 0.3));
    await path([[0.42, 0.3], [0.7, 0.3], [0.7, 0.5]], false);
    check((await v.getByTestId("lasso-outline").count()) === 1, "描いている間は線が出る", await v.getByTestId("lasso-outline").count());
    await v.keyboard.press("Escape");
    await v.mouse.up();
    await v.waitForTimeout(1200);
    check((await vols())[0] === a0 && (await v.getByTestId("lasso-outline").count()) === 0, "Esc で中止すると何も変わらない", await vols());
    await lock(0);
    await path(square(0.42, 0.3, 0.3, 0.2));
    check((await vols())[0] === a0, "ロックした A は変わらない", await vols());
    await lock(0);
    await dialog("op-fill");
    await v.keyboard.press("Escape");

    console.log("\n[行の操作]");
    await menu(/ROI ブラシ|ROI Brush/);
    const op = async (i: number, name: string) => {
      await painted().nth(i).getByTestId("roi-row-menu").click();
      await v.getByTestId(`roi-row-op-${name}`).click();
      await v.waitForTimeout(2000);
    };
    await op(0, "duplicate");
    let now = await vols();
    check(now.length === 2 && now[1] === a0, "複製は同じ量の行が増える", now);
    await key("Control+z");
    check((await rows()) === 1, "Ctrl+Z で複製が消える", await vols());
    await key("Control+Shift+z");
    now = await vols();
    check(now.length === 2 && now[1] === a0, "やり直すと戻る", now);
    await key("Control+z");
    await op(0, "invert");
    now = await vols();
    const inverted = now[1];
    check(now.length === 2 && now[0] === a0 && inverted > a0 * 10, "反転は新しい行で、元は変わらない", now);
    await op(1, "invert");
    now = await vols();
    check(Math.abs(now[2] - a0) < 0.02, "反転の反転は元の量", now);
    await key("Control+z");
    await key("Control+z");
    check((await rows()) === 1, "2 回戻すと 1 行", await vols());
    await op(0, "clear");
    check((await rows()) === 1 && (await vols())[0] === 0, "中身を消すと行は残って 0", await vols());
    await key("Control+z");
    check((await vols())[0] === a0, "Ctrl+Z で中身が戻る", await vols());
    const shift = async (right: string, down: string, next: string) => {
      const menuBox = v.getByTestId("roi-row-ops");
      if (!(await menuBox.count())) await painted().first().getByTestId("roi-row-menu").click();
      if (!(await v.getByTestId("roi-shift-run").count())) await v.getByTestId("roi-row-op-shift").click();
      await v.getByTestId("roi-shift-right").fill(right);
      await v.getByTestId("roi-shift-down").fill(down);
      await v.getByTestId("roi-shift-next").fill(next);
      await v.getByTestId("roi-shift-run").click();
      await v.waitForTimeout(2000);
    };
    await v.screenshot({ path: path_("2-before-shift") });
    await shift("0", "80", "0");
    check((await vols())[0] === a0, "下へ 80 mm: 量は変わらない", await vols());
    await v.screenshot({ path: path_("3-shifted") });
    await key("Control+z");
    check((await vols())[0] === a0, "Ctrl+Z で戻る", await vols());
    await shift("2000", "0", "0");
    check((await v.getByTestId("roi-row-ops-note").count()) === 1 && (await vols())[0] === a0, "全部外へ出る移動はしない", await vols());
    await painted().first().getByTestId("roi-row-menu").click();

    console.log("\n[差（A − B）]");
    await v.getByTestId("roi-active-brush").first().click();
    await v.waitForTimeout(500);
    const offIfOn = async () => {
      const on = v.locator('[data-testid="roi-active-brush"][data-active="1"]');
      if (await on.count()) await on.click();
      await v.waitForTimeout(500);
    };
    await offIfOn();
    await stroke(0.4, 0.45, 0.5);
    now = await vols();
    check(now.length === 2 && now[1] > 0 && now[1] < a0 * 1.2, "B を重ねて塗る", now);
    const b0 = now[1];
    for (let i = 0; i < 2; i++) await painted().nth(i).getByTestId("roi-row-select").check();
    await v.getByTestId("roi-mgr-subtract").click();
    const preview = v.getByTestId("subtract-preview");
    await preview.waitFor({ state: "visible", timeout: 20_000 });
    const read = async () => ({
      a: Number(await preview.getAttribute("data-a")),
      overlap: Number(await preview.getAttribute("data-overlap")),
      result: Number(await preview.getAttribute("data-result")),
    });
    const p1 = await read();
    check(p1.overlap > 0 && p1.result === p1.a - p1.overlap, "結果 = A − 重なり（画素数）", p1);
    await v.screenshot({ path: path_("4-subtract") });
    await v.getByTestId("subtract-swap").click();
    await preview.waitFor({ state: "visible", timeout: 20_000 });
    await v.waitForTimeout(1500);
    const p2 = await read();
    check(p2.a !== p1.a && p2.overlap === p1.overlap && p2.result === p2.a - p2.overlap, "入れ替えると順が効く", { p1, p2 });
    await v.getByTestId("subtract-swap").click();
    await v.waitForTimeout(1500);
    await v.getByTestId("subtract-run").click();
    await v.waitForTimeout(2500);
    now = await vols();
    const bigger = Math.max(a0, b0);
    check(now.length === 3 && now[0] === a0 && now[1] === b0 && now[2] > 0 && now[2] < bigger, "A − B の行が増え、元は変わらない", now);
    await v.screenshot({ path: path_("5-subtracted") });
    await key("Control+z");
    check((await rows()) === 2, "Ctrl+Z で結果が消える", await vols());
    // 同じ 2 つ（複製）を引くと空。
    await painted().nth(1).getByTestId("roi-row-delete").click();
    await v.waitForTimeout(1200);
    await op(0, "duplicate");
    for (let i = 0; i < 2; i++) await painted().nth(i).getByTestId("roi-row-select").check();
    await v.getByTestId("roi-mgr-subtract").click();
    await preview.waitFor({ state: "visible", timeout: 20_000 });
    check((await read()).result === 0 && (await v.getByTestId("subtract-run").isDisabled()), "結果が空なら実行できない", await read());
    await v.getByTestId("subtract-close").click();
  } finally {
    await d.stop();
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(2); });
