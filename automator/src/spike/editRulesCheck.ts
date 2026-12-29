/*
 * 塗り ROI のロック・編集の規則・ブラシの直径の実アプリ検査。塗りは一覧の体積（画素数から出る）で確かめる。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "edit-rules-check");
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
    console.log("\n[ロック]");
    await stroke(0.4);
    const a0 = (await vols())[0];
    check(a0 > 0, "A を塗る", a0);
    await lock(0);
    await stroke(0.55);
    check((await vols())[0] === a0, "ロックした A は、塗っても変わらない", await vols());
    await menu(/消しゴム/);
    await stroke(0.4);
    check((await vols())[0] === a0, "ロックした A は、消しゴムで変わらない", await vols());
    await painted().nth(0).getByTestId("roi-row-delete").click();
    await v.waitForTimeout(800);
    check((await painted().count()) === 1, "ロックした A は削除されない", await painted().count());
    await menu(/はさみ|Scissors/i);
    await stroke(0.55);
    check((await vols())[0] === a0, "ロックした A は、はさみでも変わらない", await vols());
    await lock(0);
    await stroke(0.55);
    const a1 = (await vols())[0];
    check(a1 > a0, "ロックを解くと、はさみで増える（操作は効いている）", { a0, a1 });
    await key("Control+z");
    check((await vols())[0] === a0, "Ctrl+Z で戻る", await vols());
    await v.keyboard.press("Escape");

    console.log("\n[ほかの塗り ROI]");
    await menu(/ROI ブラシ|ROI Brush/);
    await editOff();
    await stroke(0.4);
    let now = await vols();
    check(now.length === 2 && now[0] === a0 && near(now[1], a0), "既定（重ねる）: B を同じ所に塗っても A は減らない", now);
    await key("Control+z");
    await rule("overwrite", "all");
    await activate(0);
    await editOff();
    await stroke(0.4);
    now = await vols();
    check(near(now[0], 0) && near(last(now), a0), "すべて上書き: 同じ所を塗ると A が B に移る", now);
    await v.screenshot({ path: path.join(OUT_DIR, "1-overwrite.png") });
    await key("Control+z");
    check((await vols())[0] === a0 && last(await vols()) === 0, "Ctrl+Z 1 回で A も B も元に戻る", await vols());
    await key("Control+Shift+z");
    now = await vols();
    check(near(now[0], 0) && near(last(now), a0), "やり直すと、また移る", now);
    await key("Control+z");
    await lock(0);
    await activate(0);
    await editOff();
    await stroke(0.4);
    now = await vols();
    check(now[0] === a0, "ロックした A は、すべて上書きでも減らない", now);
    await key("Control+z");
    await lock(0);
    await rule("overwrite", "visible");
    await painted().nth(0).getByTestId("roi-row-visible").click();
    await activate(0);
    await editOff();
    await stroke(0.4);
    now = await vols();
    check(now[0] === a0 && near(last(now), a0), "表示中を上書き: 非表示の A は減らない", now);
    await key("Control+z");
    await painted().nth(0).getByTestId("roi-row-visible").click();
    await resetRules();

    console.log("\n[消しゴム すべて]");
    const rows = async () => painted().count();
    while ((await rows()) > 1) {
      await painted().nth(1).getByTestId("roi-row-delete").click();
      await v.waitForTimeout(800);
    }
    await activate(0);
    await editOff();
    await stroke(0.4);
    await menu(/消しゴム/);
    await stroke(0.4);
    now = await vols();
    check(now[0] === a0 && now[1] === 0, "選んだ塗りだけ（既定）: B だけ消える", now);
    await key("Control+z");
    await rule("eraser", "all");
    await stroke(0.4);
    now = await vols();
    check(near(now[0], 0) && now[1] === 0, "すべての塗り: A も B も消える", now);
    await key("Control+z");
    now = await vols();
    check(now[0] === a0 && near(now[1], a0), "Ctrl+Z 1 回で両方戻る", now);
    await resetRules();

    console.log("\n[画素値の範囲]");
    await menu(/ROI ブラシ|ROI Brush/);
    await activate(0);
    await openRules();
    await v.getByTestId("rules-range").check();
    await v.getByTestId("rules-lower").fill("30000");
    check(await v.getByTestId("brush-rules-active").isVisible(), "径の横に「規則あり」が出る");
    await stroke(0.55);
    check((await vols())[0] === a0, "範囲に入る画素が無ければ変わらない", await vols());
    await v.getByTestId("rules-lower").fill("-30000");
    await stroke(0.55);
    const wide = (await vols())[0];
    check(wide > a0, "範囲を広げると増える", { a0, wide });
    await key("Control+z");
    await v.getByTestId("rules-lower").fill("80");
    await stroke(0.55);
    const narrow = (await vols())[0];
    check(narrow > a0 && narrow < wide, "80 HU 以上だけにすると、増える量が減る", { a0, narrow, wide });
    await v.screenshot({ path: path.join(OUT_DIR, "2-range.png") });
    await key("Control+z");
    await resetRules();

    console.log("\n[塗れる範囲]");
    await rule("area", "selected");
    await stroke(0.55);
    check((await vols())[0] === a0, "ROI を選んでいなければ変わらない", await vols());
    await pickTool(v, /楕円 ROI|Ellipse ROI/);
    await drag(at(0.42, 0.52), at(0.46, 0.58));
    await v.locator('[data-testid="roi-row"][data-kind="shape"] [data-testid="roi-row-select"]').check();
    await menu(/ROI ブラシ|ROI Brush/);
    await activate(0);
    await stroke(0.55);
    const inside = (await vols())[0];
    check(inside > a0 && inside < wide, "選んだ楕円の内側だけ増える", { a0, inside, wide });
    await v.screenshot({ path: path.join(OUT_DIR, "3-area.png") });
    await key("Control+z");
    await resetRules();

    console.log("\n[直径]");
    const size = v.getByTestId("brush-diameter");
    check((await size.inputValue()) === "50", "初期の直径は 50", await size.inputValue());
    const dab = async (): Promise<number> => {
      const before = (await vols())[0];
      await v.mouse.click(...at(0.6, 0.65));
      await v.waitForTimeout(1500);
      const grown = (await vols())[0] - before;
      await key("Control+z");
      return grown;
    };
    const big = await dab();
    await size.fill("25");
    const small = await dab();
    check(big > 0 && Math.abs(small / big - 0.25) < 0.02, "直径を半分にすると、塗る面積は約 1/4", { big, small });
    await size.fill("0");
    check(await v.getByTestId("brush-error").isVisible(), "0 は受けず、理由が出る");
    await size.blur();
    check((await size.inputValue()) === "25", "径は元のまま", await size.inputValue());
    await key("]");
    check((await size.inputValue()) === "30", "] で大きくなる", await size.inputValue());
    await key("[");
    check((await size.inputValue()) === "25", "[ で小さくなる", await size.inputValue());
    await v.screenshot({ path: path.join(OUT_DIR, "4-diameter.png") });

    console.log("\n[ロックの保存]");
    await lock(0);
    await v.waitForTimeout(4000);
    const meta = await v.evaluate(async () => {
      const origin = (window as { __GRAPHY_API_BASE__?: string }).__GRAPHY_API_BASE__ ?? "";
      const r = await fetch(`${origin}/api/roi-masks?patientKey=HCC_001`);
      if (!r.ok) throw new Error(`api ${r.status}`);
      return JSON.stringify(await r.json());
    });
    check(meta.includes("lockedSegments"), "ロックは保存される", meta.slice(0, 300));
  } finally {
    await d.stop();
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(2); });
