/*
 * 多次元シリーズ（Z・C・T、Shot×Frame）で、点 ROI の信号が「いま表示しているセルの正しい画素」から取れていることの実機検証。
 * 各セルが一意の定数で塗られた合成データを使い、軸を動かして点を打ち、ダイアログの信号を期待値（セルの座標から決まる値）と突き合わせる。
 * 実行: cd automator && GRAPHY_AUTOMATOR_*_PORT=… npx tsx src/spike/roiSignalMultiDimCheck.ts
 * 対象外（未達）: Enhanced 多フレーム、プラグインの host API 経由の読み出し（別に検査する）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "roi-signal-multidim-check");
const HOST = "viewer2d-canvas-host";
const { check, summary } = createChecker();

interface Truth {
  mr5d: { study: string; series: string };
  xashot: { study: string; series: string };
}

async function clickAt(v: Page, fx: number, fy: number): Promise<void> {
  await v.evaluate(`(function(){var h=document.querySelector('[data-testid="${HOST}"]');var c=h.querySelector("canvas");var r=c.getBoundingClientRect();var x=r.left+r.width*${fx},y=r.top+r.height*${fy};
    function f(t,b){var o={bubbles:true,cancelable:true,composed:true,clientX:x,clientY:y,button:0,buttons:b};c.dispatchEvent(new PointerEvent(t,Object.assign({},o,{pointerId:1,pointerType:"mouse",isPrimary:true})));c.dispatchEvent(new MouseEvent(t.replace("pointer","mouse"),o));}
    f("pointermove",0);f("pointerdown",1);f("pointerup",0);})()`);
  await v.waitForTimeout(600);
}
async function clearRois(v: Page): Promise<void> {
  await v.getByTestId("viewer2d-menu-roi").click();
  await v.getByRole("button", { name: /^(ROI を全消去|Clear ROIs)$/ }).first().click();
  await v.waitForTimeout(600);
}
async function pickPoint(v: Page): Promise<void> {
  await v.getByTestId("viewer2d-menu-roi").click();
  await v.getByRole("button", { name: /(点 ROI|Point ROI)$/ }).first().click({ timeout: 8000 });
  await v.waitForTimeout(250);
}
async function signal(v: Page): Promise<number | null> {
  if (!(await v.getByTitle(/計測結果を一覧|Show measurements for all/).first().isVisible().catch(() => false))) {
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.waitForTimeout(500);
  }
  await v.getByTitle(/計測結果を一覧|Show measurements for all/).first().click();
  await v.getByTestId("roi-stats-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await v.waitForTimeout(1500);
  const cell = (await v.evaluate(`(function(){var d=document.querySelector('[data-testid="roi-stats-dialog"]');var td=d&&d.querySelectorAll("tbody tr td");return td&&td.length>3?td[3].textContent:"";})()`)) as string;
  const n = (await v.evaluate(`(function(){var d=document.querySelector('[data-testid="roi-stats-dialog"]');return d?d.querySelectorAll("tbody tr").length:0;})()`)) as number;
  await v.getByTestId("roi-stats-dialog").getByTitle(/閉じる|Close/).first().click();
  await v.waitForTimeout(300);
  return n === 1 && Number.isFinite(Number(cell)) ? Number(cell) : null;
}
async function setSlider(v: Page, testid: string, idx: number): Promise<boolean> {
  const loc = v.getByTestId(testid).first();
  if (!(await loc.isVisible().catch(() => false))) return false;
  await loc.fill(String(idx));
  await v.waitForTimeout(1800);
  return true;
}
async function pointAndRead(v: Page): Promise<number | null> {
  await clearRois(v).catch(() => undefined);
  await pickPoint(v);
  await clickAt(v, 0.5, 0.5);
  return signal(v);
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "multiDimSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  const truth = JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth;
  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    for (const k of ["mr5d", "xashot"] as const) {
      const imp = await importPaths(driver.ports.http, [path.join(dir, k)]);
      check(imp.imported === (k === "mr5d" ? 12 : 2), `${k}: 取り込めた`, imp);
    }
    const open = async (t: { study: string; series: string }): Promise<Page> => {
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
      await dismissStartupDialogs(page);
      await page.getByTestId("search-allperiod-chip").click();
      await page.getByTestId("search-submit-button").click();
      await page.locator(`[data-testid="study-row-${t.study}"]`).click();
      await page.locator(`[data-testid="series-row-${t.series}"]`).click();
      const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
      await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
      v.on("dialog", (d) => void d.accept());
      await v.waitForTimeout(3000);
      return v;
    };

    // ── Z・C・T（MR 1 SOP = 1 スライス）。値 = 1000*(t+1) + 100*(c+1) + 10*(z+1)
    console.log("\n[1] Z・C・T（MR）");
    let v = await open(truth.mr5d);
    const have = {
      z: await v.getByTestId("dim-slider-z").first().isVisible().catch(() => false),
      c: await v.getByTestId("dim-slider-c").first().isVisible().catch(() => false),
      t: await v.getByTestId("dim-slider-other").first().isVisible().catch(() => false),
    };
    check(have.z && have.c && have.t, "Z・C・T の 3 本のスライダーが出る（軸が 3 つとも認識されている）", have);
    const cells: Array<[number, number, number]> = [[0, 0, 0], [2, 1, 1], [1, 1, 0], [0, 0, 1], [2, 0, 1], [1, 1, 1], [2, 1, 0], [0, 1, 1]];
    const seen = new Set<number>();
    for (const [z, c, t] of cells) {
      // 軸ごとに、目的のセルへ動かす（毎回すべての軸を設定する＝前のセルの状態を引きずらない）
      await setSlider(v, "dim-slider-c", c);
      await setSlider(v, "dim-slider-other", t);
      await setSlider(v, "dim-slider-z", z);
      const expected = 1000 * (t + 1) + 100 * (c + 1) + 10 * (z + 1);
      const sig = await pointAndRead(v);
      seen.add(expected);
      check(sig === expected, `MR セル (z=${z}, c=${c}, t=${t}): 信号 ${sig} ＝ 期待 ${expected}`, { sig, expected });
    }
    check(seen.size === cells.length, "検査したセルの期待値がすべて異なる（取り違えを見分けられる）", [...seen]);
    await v.close().catch(() => undefined);

    // ── Shot × Frame（XA 2 SOP × 5 フレーム）。値 = 30 + 100*shot + 20*frame
    console.log("\n[2] Shot × Frame（XA）");
    v = await open(truth.xashot);
    const shotSlider = await v.getByTestId("dim-slider-other").first().isVisible().catch(() => false);
    const zSlider = await v.getByTestId("dim-slider-z").first().isVisible().catch(() => false);
    const shotId = shotSlider ? "dim-slider-other" : zSlider ? "dim-slider-z" : "";
    check(shotId !== "", "Shot を動かすスライダーが出る", { shotSlider, zSlider });
    const xcells: Array<[number, number]> = [[0, 0], [0, 4], [1, 0], [1, 3], [1, 4], [0, 2]];
    const xs = new Set<number>();
    for (const [shot, frame] of xcells) {
      if (shotId) await setSlider(v, shotId, shot);
      await setSlider(v, "cine-seek", frame);
      const expected = 30 + 100 * shot + 20 * frame;
      const sig = await pointAndRead(v);
      xs.add(expected);
      check(sig === expected, `XA セル (Shot=${shot + 1}, Frame=${frame + 1}): 信号 ${sig} ＝ 期待 ${expected}`, { sig, expected });
    }
    check(xs.size === xcells.length, "XA の期待値がすべて異なる", [...xs]);
    await v.screenshot({ path: path.join(OUT_DIR, "xashot.png") });
    await v.close().catch(() => undefined);
  } finally {
    await driver.stop().catch(() => undefined);
  }
  summary();
}
main().catch((e) => { console.error(e); process.exit(1); });
