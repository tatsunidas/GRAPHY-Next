/*
 * 多フレーム XA の「表示フレーム N が、ファイルの N 枚目の画素か」の調査スパイク（本体は変えない）。
 *
 * 各フレームが一意の定数（フレーム k = 20+25k）で塗られた 8 フレームの XA を取り込み、
 *   ① ビューアの表示（スクリーンショットの灰色）② 点 ROI の信号（ダイアログの平均）③ 期待値（ファイル）
 * を、経路（開いた直後／シーク後／再読み込み後）× フレーム（先頭・中間・最後）で突き合わせ、表にする。
 * 実行: cd automator && GRAPHY_AUTOMATOR_*_PORT=… npx tsx src/spike/frameIndexProbe.ts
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "frame-index-probe");
const HOST = "viewer2d-canvas-host";
const { check, summary } = createChecker();
const here = import.meta.dirname;

interface Truth { study: string; series: string; frames: number; values: number[] }
interface Row { path: string; frame: number; indicator: string; signal: number | null; gray: number | null; expected: number }
const table: Row[] = [];

function synth(n: number, size: number, name: string): { dir: string; truth: Truth } {
  const dir = path.join(OUT_DIR, "synth");
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync("python3", ["-I", path.join(here, "frameIndexSynth.py"), dir, String(n), String(size), name], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return { dir, truth: JSON.parse(fs.readFileSync(path.join(dir, `${name}.truth.json`), "utf8")) as Truth };
}

async function clickAt(v: Page, fx: number, fy: number): Promise<void> {
  await v.evaluate(`(function(){var h=document.querySelector('[data-testid="${HOST}"]');var c=h.querySelector("canvas");var r=c.getBoundingClientRect();var x=r.left+r.width*${fx},y=r.top+r.height*${fy};
    function f(t,b){var o={bubbles:true,cancelable:true,composed:true,clientX:x,clientY:y,button:0,buttons:b};c.dispatchEvent(new PointerEvent(t,Object.assign({},o,{pointerId:1,pointerType:"mouse",isPrimary:true})));c.dispatchEvent(new MouseEvent(t.replace("pointer","mouse"),o));}
    f("pointermove",0);f("pointerdown",1);f("pointerup",0);})()`);
  await v.waitForTimeout(600);
}
async function pickPoint(v: Page): Promise<void> {
  await v.getByTestId("viewer2d-menu-roi").click();
  await v.getByRole("button", { name: /(点 ROI|Point ROI)$/ }).first().click({ timeout: 8000 });
  await v.waitForTimeout(250);
}
async function clearRois(v: Page): Promise<void> {
  await v.getByTestId("viewer2d-menu-roi").click();
  await v.getByRole("button", { name: /^(ROI を全消去|Clear ROIs)$/ }).first().click();
  await v.waitForTimeout(600);
}
async function openRoiManager(v: Page): Promise<void> {
  if (await v.getByTitle(/計測結果を一覧|Show measurements for all/).first().isVisible().catch(() => false)) return;
  await v.getByTestId("viewer2d-menu-roiTools").click();
  await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
  await v.waitForTimeout(500);
}
async function readSignal(v: Page): Promise<number | null> {
  await openRoiManager(v);
  await v.getByTitle(/計測結果を一覧|Show measurements for all/).first().click();
  await v.getByTestId("roi-stats-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await v.waitForTimeout(1500);
  const rows = (await v.evaluate(`(function(){var d=document.querySelector('[data-testid="roi-stats-dialog"]');var o=[];d.querySelectorAll("tbody tr").forEach(function(tr){var c=[];tr.querySelectorAll("td").forEach(function(td){c.push((td.textContent||"").trim());});o.push(c);});return o;})()`)) as string[][];
  await v.getByTestId("roi-stats-dialog").getByTitle(/閉じる|Close/).first().click();
  await v.waitForTimeout(300);
  const n = Number(rows[0]?.[3]);
  return Number.isFinite(n) ? n : null;
}
/** キャンバスの中央から少し上（点の文字に重ならない所）の灰色。塗りの定数と同じ階調（W/L 127/255）として読む。 */
async function readGray(v: Page, tag: string): Promise<number | null> {
  const box = (await v.evaluate(`(function(){var c=document.querySelector('[data-testid="${HOST}"] canvas').getBoundingClientRect();return [c.left+c.width*0.5,c.top+c.height*0.25];})()`)) as [number, number];
  const file = path.join(OUT_DIR, `${tag}.png`);
  await v.screenshot({ path: file });
  const r = spawnSync("python3", ["-I", path.join(here, "pngGray.py"), file, String(Math.round(box[0])), String(Math.round(box[1]))], { encoding: "utf8" });
  const g = Number(r.stdout.trim().split(" ")[0]);
  return Number.isFinite(g) ? g : null;
}
async function indicator(v: Page): Promise<string> {
  return ((await v.getByTestId("cine-indicator").first().innerText().catch(() => "?")) as string).trim();
}
async function seek(v: Page, f: number): Promise<void> {
  await v.getByTestId("cine-seek").first().fill(String(f));
  await v.waitForTimeout(2000);
}

let realPart: (p: string) => Promise<void> = async () => undefined;

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const configs = [
    { name: "small", n: 8, size: 64, last: 7, mid: 3 },
    // 実データ並みの大きさ（20MB）。データセットの読み込みが表示の先頭フレームの読み込みに間に合うかどうかが変わる
    { name: "big", n: 77, size: 512, last: 76, mid: 38 },
  ].map((c) => ({ ...c, ...synth(c.n, c.size, c.name) }));
  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    for (const c of configs) {
      const imp = await importPaths(driver.ports.http, [path.join(c.dir, c.name)]);
      check(imp.imported === 1, `多フレーム XA（${c.n} フレーム・${c.size}×${c.size}）を取り込めた`, imp);
    }
    let cur = configs[0];

    const open = async (): Promise<Page> => {
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
      await dismissStartupDialogs(page);
      await page.getByTestId("search-allperiod-chip").click();
      await page.getByTestId("search-submit-button").click();
      await page.locator(`[data-testid="study-row-${cur.truth.study}"]`).click();
      await page.locator(`[data-testid="series-row-${cur.truth.series}"]`).click();
      const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
      await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
      v.on("dialog", (d) => void d.accept());
      return v;
    };
    realPart = async (realFile: string) => {
      console.log("\n[実データの XA（手元）]");
      const rd = path.join(OUT_DIR, "real");
      fs.rmSync(rd, { recursive: true, force: true });
      const r = spawnSync("python3", ["-I", path.join(here, "roiPointPositionSynth.py"), rd, realFile], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
      const info = JSON.parse(fs.readFileSync(path.join(rd, "real-xa.json"), "utf8")) as { study: string; series: string; frames: number; rows: number; cols: number };
      const bin = fs.readFileSync(path.join(rd, "real-xa-frames.bin"));
      const imp2 = await importPaths(driver.ports.http, [realFile]);
      check(imp2.imported >= 1, "実データを取り込めた（読むだけ）", { imported: imp2.imported });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
      await dismissStartupDialogs(page);
      await page.getByTestId("search-allperiod-chip").click();
      await page.getByTestId("search-submit-button").click();
      await page.locator(`[data-testid="study-row-${info.study}"]`).click();
      await page.locator(`[data-testid="series-row-${info.series}"]`).click();
      const rv = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
      await rv.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
      rv.on("dialog", (d) => void d.accept());
      await rv.waitForTimeout(3000);
      for (const f of [0, 1, 38, info.frames - 1]) {
        await seek(rv, f);
        await clearRois(rv).catch(() => undefined);
        await pickPoint(rv);
        await clickAt(rv, 0.5, 0.5);
        const ind = await indicator(rv);
        await openRoiManager(rv);
        await rv.getByTitle(/計測結果を一覧|Show measurements for all/).first().click();
        await rv.getByTestId("roi-stats-dialog").waitFor({ state: "visible", timeout: 10_000 });
        await rv.waitForTimeout(1500);
        const t = (await rv.evaluate(`(function(){var d=document.querySelector('[data-testid="roi-stats-dialog"]');return d?d.textContent:"";})()`)) as string;
        const cell = (await rv.evaluate(`(function(){var d=document.querySelector('[data-testid="roi-stats-dialog"]');var td=d&&d.querySelectorAll("tbody tr td");return td&&td.length>3?td[3].textContent:"";})()`)) as string;
        await rv.getByTestId("roi-stats-dialog").getByTitle(/閉じる|Close/).first().click();
        const co = /Coord: \((\d+), (\d+)\)|\((\d+), (\d+)\)/.exec(t);
        const col = Number(co?.[1] ?? co?.[3]), row = Number(co?.[2] ?? co?.[4]);
        const sig = Number(cell);
        const at = (fi: number) => (fi >= 0 && fi < info.frames ? bin[fi * info.rows * info.cols + row * info.cols + col] : -1);
        console.log(`  フレーム${f + 1}(${ind}) 画素[行${row},列${col}] 信号=${sig} ファイルの該当=${at(f)} 1つ前=${at(f - 1)} 1つ後=${at(f + 1)}`);
        check(sig === at(f), `実データ: フレーム${f + 1} の信号がファイルの ${f + 1} 枚目の画素と一致する`, { sig, file: at(f), prev: at(f - 1), next: at(f + 1) });
      }
      await rv.close().catch(() => undefined);
    };
    const measure = async (v: Page, label: string, f: number): Promise<void> => {
      await clearRois(v).catch(() => undefined);
      await pickPoint(v);
      await clickAt(v, 0.5, 0.5);
      await v.waitForTimeout(1500);
      const ind = await indicator(v);
      const gray = await readGray(v, `${label}-f${f}`);
      const signal = await readSignal(v);
      table.push({ path: `${cur.name}: ${label}`, frame: f, indicator: ind, signal, gray, expected: cur.truth.values[f] });
    };

    for (const c of configs) {
      cur = c;
      // 経路 A: 開いた直後（待たずに最初のフレームで読む）
      let v = await open();
      await measure(v, "A 開いた直後", 0);
      await v.close().catch(() => undefined);

      // 経路 B: 開いてしばらく待ち、シークして 先頭・中間・最後 を読む
      v = await open();
      await v.waitForTimeout(3000);
      for (const f of [0, cur.mid, cur.last]) {
        await seek(v, f);
        await measure(v, "B シーク後", f);
      }
      await v.close().catch(() => undefined);

      // 経路 C: 再読み込み後、最初に最後のフレームへ
      v = await open();
      await seek(v, cur.last);
      await measure(v, "C 再読み込み後に最後へ", cur.last);
      await v.close().catch(() => undefined);


    }

    console.log("\n経路 / フレーム(0始まり) / 表示 / 期待(ファイル) / 信号(点ROI) / 表示の灰色");
    for (const r of table) console.log(`  ${r.path} | ${r.frame} | ${r.indicator} | ${r.expected} | ${r.signal} | ${r.gray}`);
    for (const r of table) {
      check(r.signal === r.expected, `信号: ${r.path} フレーム${r.frame + 1} が ファイルの ${r.frame + 1} 枚目（${r.expected}）`, r);
      // 表示は系列全体の最小〜最大を窓にするので、灰色 ＝ (値 − 最小)/(最大 − 最小) × 255 になる（実測で確認した対応）
      const tv = configs.find((c) => r.path.startsWith(c.name + ":"))!.truth.values;
      const lo = Math.min(...tv), hi = Math.max(...tv);
      const eg = ((r.expected - lo) / (hi - lo)) * 255;
      check(r.gray !== null && Math.abs(r.gray - eg) <= 12, `表示: ${r.path} フレーム${r.frame + 1} の灰色が、ファイルの ${r.frame + 1} 枚目（${r.expected}）の階調（約 ${eg.toFixed(0)}）に近い`, r);
    }
    const realArg = process.argv[2];
    if (realArg) await realPart(realArg);
    fs.writeFileSync(path.join(OUT_DIR, "table.json"), JSON.stringify(table, null, 1));
  } finally {
    await driver.stop().catch(() => undefined);
  }
  summary();
}
main().catch((e) => { console.error(e); process.exit(1); });
