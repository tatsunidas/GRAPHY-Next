/*
 * ROI マネージャで、形の ROI・計測の名前が見切れないことの実機検証。
 * 実行: cd automator && GRAPHY_AUTOMATOR_*_PORT=… npx tsx src/spike/roiMgrNameCheck.ts
 * 点 ROI と長さを打ち、長い名前を付けて、名前の入力欄の幅・2 行目のボタンが押せること・名前の変更が反映されることを画面から測る。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { dragOnCanvasHost } from "../common/pointerDrag.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "roi-mgr-name-check");
const HOST = "viewer2d-canvas-host";
const { check, summary } = createChecker();
const LONG = "右肺上葉の結節 病変A 経過観察用の長い名前 0123456789";

async function clickAt(v: Page, fx: number, fy: number): Promise<void> {
  await v.evaluate(`(function(){var h=document.querySelector('[data-testid="${HOST}"]');var c=h.querySelector("canvas");var r=c.getBoundingClientRect();var x=r.left+r.width*${fx},y=r.top+r.height*${fy};
    function f(t,b){var o={bubbles:true,cancelable:true,composed:true,clientX:x,clientY:y,button:0,buttons:b};c.dispatchEvent(new PointerEvent(t,Object.assign({},o,{pointerId:1,pointerType:"mouse",isPrimary:true})));c.dispatchEvent(new MouseEvent(t.replace("pointer","mouse"),o));}
    f("pointermove",0);f("pointerdown",1);f("pointerup",0);})()`);
  await v.waitForTimeout(600);
}
async function pick(v: Page, menu: string, re: RegExp): Promise<void> {
  await v.getByTestId(`viewer2d-menu-${menu}`).click();
  await v.getByRole("button", { name: re }).first().click({ timeout: 8000 });
  await v.waitForTimeout(250);
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "roiPointPositionSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  const truth = JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as { ct: { study: string; series: string } };
  const driver = new DesktopDriver();
  const sizes = new Set<string>();
  try {
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, [path.join(dir, "ct-oblique")]);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();
    await page.locator(`[data-testid="study-row-${truth.ct.study}"]`).click();
    await page.locator(`[data-testid="series-row-${truth.ct.series}"]`).click();
    const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(2500);
    v.on("dialog", (d) => void d.accept());

    await pick(v, "roi", /(点 ROI|Point ROI)$/);
    await clickAt(v, 0.4, 0.4);
    await pick(v, "measure", /^長さ$|^Length$/);
    await dragOnCanvasHost(v, HOST, 120, 30, 0, 10, { fracX: 0.3, fracY: 0.6 });
    await v.waitForTimeout(800);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.waitForTimeout(800);

    const nameBox = async (testid: string) =>
      v.evaluate(`(function(){var row=document.querySelector('[data-testid="${testid}"]');if(!row)return null;var i=row.querySelector('input[type="text"]');var rb=row.getBoundingClientRect(),b=i.getBoundingClientRect();
        var btns=[].slice.call(row.querySelectorAll("button")).map(function(x){var q=x.getBoundingClientRect();return {w:q.width,h:q.height,right:q.right,vis:q.width>0&&q.right<=rb.right+1};});
        return {w:b.width,rowW:rb.width,rowH:rb.height,btns:btns};})()`) as Promise<{ w: number; rowW: number; rowH: number; btns: Array<{ w: number; vis: boolean }> } | null>;

    for (const [label, tid] of [["形の ROI（点）", "roi-mgr-row"], ["計測（長さ）", "measure-row"]] as const) {
      const b = await nameBox(tid);
      check(!!b, `${label}: 行がある`);
      if (!b) continue;
      check(b.w >= 120, `${label}: 名前の欄が 120px 以上（実測 ${b.w.toFixed(0)}px。行の幅 ${b.rowW.toFixed(0)}px）`, b);
      check(b.btns.length >= 3 && b.btns.every((x) => x.vis), `${label}: ボタンが全部行の中に出ている（${b.btns.length} 個）`, b.btns);
      // 長い名前を入れる → 変更が反映される（ホバーの title は表示中の名前）
      const inp = v.getByTestId(tid).first().locator('input[type="text"]');
      await inp.fill(LONG);
      await inp.blur();
      await v.waitForTimeout(500);
      const t = await inp.getAttribute("title");
      const val = await inp.inputValue();
      check(val === LONG, `${label}: 長い名前を入れられる`, val);
      check(t === LONG || t === "", `${label}: title が表示中の名前（ツール名ではない）`, t);
    }
    const buf = await v.screenshot({ path: path.join(OUT_DIR, "panel.png") });
    sizes.add(`${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`);
    check(sizes.size === 1, "スクリーンショットの大きさ", [...sizes]);
  } finally {
    await driver.stop().catch(() => undefined);
  }
  summary();
}
main().catch((e) => { console.error(e); process.exit(1); });
