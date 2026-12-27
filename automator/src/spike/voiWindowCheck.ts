/*
 * 窓（W/L）の基本の確認（実アプリ＋合成 DICOM）。
 *   - 負の整数 RescaleSlope で画素が回り込まない。
 *   - 窓のドラッグで、往復して元の位置に戻したら窓が変わらない（SIGMOID・LINEAR_EXACT・関数の指定なし）。
 *   - 先頭の画像の窓が幅 1 以下でも、後の画像で階調が出る。反転と LUT も保たれる。
 *   - MPR の初期の窓が 2D と同じ範囲になる。
 *   - 対照（普通の CT・MR・PET・ADC）の 2D の窓と画面の明るさ。BASE に別の版の report.json を渡すと一致を確かめる。
 *
 * 実行:  cd automator && npx tsx src/spike/voiWindowCheck.ts
 *   LABEL=old|new       出力先 .results/voi-window/<LABEL>/
 *   BASE=<report.json>  対照の値を突き合わせる相手
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "voi-window", process.env.LABEL ?? "new");
const DATA_DIR = path.join(OUT_DIR, "dicom");
const { check, summary } = createChecker();
const report: Record<string, unknown> = {};

type Range = { lower: number; upper: number } | null;

/** 最も大きい canvas の中央の行と、点の明るさ、色の付いた画素数。 */
const SAMPLE = `(() => {
  const canvases = [...document.querySelectorAll("canvas")].filter((c) => c.width > 200 && c.height > 200);
  canvases.sort((a, b) => b.width * b.height - a.width * a.height);
  const c = canvases[0];
  const off = document.createElement("canvas");
  off.width = c.width; off.height = c.height;
  const ctx = off.getContext("2d");
  ctx.drawImage(c, 0, 0);
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  const at = (x, y) => d[(Math.floor(y) * c.width + Math.floor(x)) * 4];
  const side = Math.min(c.width, c.height);
  const levels = new Set();
  const row = [];
  for (let x = c.width / 2 - side * 0.4; x < c.width / 2 + side * 0.4; x++) { const v = at(x, c.height / 2); levels.add(v); row.push(v); }
  const points = [0.15, 0.3, 0.45, 0.55, 0.7, 0.85].map((f) => at(c.width / 2 - side / 2 + side * f, c.height / 2));
  let colored = 0;
  for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - d[i + 1]) > 6 || Math.abs(d[i + 1] - d[i + 2]) > 6) colored++;
  const mean = row.reduce((a, b) => a + b, 0) / row.length;
  return { levels: levels.size, points, colored, mean, left: row[Math.floor(row.length * 0.25)], right: row[Math.floor(row.length * 0.75)] };
})()`;

type Sample = { levels: number; points: number[]; colored: number; mean: number; left: number; right: number };

async function state(v: Page): Promise<{ wl: string; range: Range; min: number; max: number; ctor: string; sample: Sample }> {
  const wl = ((await v.getByTestId("status-wl").textContent()) ?? "").trim();
  const r = (await v.evaluate(`window.__graphyDebug.getImagePixelRange()[0]`)) as {
    voiRange: Range; min: number; max: number; pixels: { ctor: string } | null;
  };
  return { wl, range: r.voiRange, min: r.min, max: r.max, ctor: r.pixels?.ctor ?? "?", sample: (await v.evaluate(SAMPLE)) as Sample };
}

async function center(v: Page): Promise<{ x: number; y: number }> {
  const b = (await v.getByTestId("series-viewer-root").first().locator("canvas").first().boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** 左ドラッグ（W/L ツールが既定）。steps は押した位置からの相対位置。 */
async function drag(v: Page, steps: [number, number][]): Promise<void> {
  const c = await center(v);
  await v.mouse.move(c.x, c.y);
  await v.mouse.down();
  await v.waitForTimeout(400);
  for (const [dx, dy] of steps) {
    await v.mouse.move(c.x + dx, c.y + dy, { steps: 4 });
    await v.waitForTimeout(150);
  }
  await v.mouse.up();
  await v.waitForTimeout(600);
}

async function nextSlice(v: Page): Promise<void> {
  const c = await center(v);
  await v.mouse.move(c.x, c.y);
  await v.mouse.wheel(0, 100);
  await v.waitForTimeout(1500);
}

const close = (a: Range, b: Range, tol: number) => !!a && !!b && Math.abs(a.lower - b.lower) <= tol && Math.abs(a.upper - b.upper) <= tol;

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const gen = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "voiWindowSynth.py"), DATA_DIR], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);

  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept());
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [DATA_DIR]);
    check(imp.imported === 28 && imp.failed === 0, "合成データ 28 枚を取り込めた", imp);
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();
    await page.locator('[data-testid^="study-row-"]').first().click();
    const row = (name: string) => page.locator('[data-testid^="series-row-"]').filter({ hasText: `VOI-${name.toUpperCase()}-END` }).first();

    const open = async (name: string): Promise<Page> => {
      // 選択中の行をもう一度押しても開けないことがあるので、先に別の行を選ぶ。
      await row(name === "mpr" ? "ct" : "mpr").click();
      await row(name).click();
      await page.waitForTimeout(800);
      const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
      await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
      await v.waitForTimeout(3_000);
      return v;
    };
    const shot = (v: Page, name: string) => v.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
    const run = async (name: string, body: (v: Page) => Promise<void>) => {
      console.log(`\n[${name}]`);
      let v: Page | null = null;
      try {
        v = await open(name);
        await body(v);
      } catch (e) {
        check(false, `${name}: 検査が最後まで動いた`, String(e));
      } finally {
        await v?.close().catch(() => undefined);
      }
    };
    const log = (key: string, value: unknown) => {
      report[key] = value;
      console.log(`  ${key}: ${JSON.stringify(value)}`);
    };

    await run("neg", async (v) => {
      const s = await state(v);
      log("neg", s);
      await shot(v, "neg");
      check(s.min === 0 && s.max === 1000, "負の slope: 画素が 0〜1000（回り込まない）", [s.min, s.max, s.ctor]);
      // 左=1000・中=900・右=0。窓 500/1000 なので左が白、中が明るい灰、右が黒
      const p = s.sample.points;
      check(p[0] > 240 && p[2] > 200 && p[5] < 15, "負の slope: 画面は左から 白・明るい灰・黒", p);
    });

    const controls: Record<string, unknown> = {};
    for (const name of ["sig", "exact", "mr"]) {
      await run(name, async (v) => {
        const before = await state(v);
        await shot(v, `${name}-before`);
        await drag(v, [[10, 0], [0, 0]]);
        await drag(v, [[0, 10], [0, 0]]);
        const after = await state(v);
        log(`drag-${name}`, { before, after });
        await shot(v, `${name}-after`);
        const w = before.range ? before.range.upper - before.range.lower : 1;
        check(close(before.range, after.range, Math.abs(w) * 1e-3), `${name}: 往復のドラッグで窓が変わらない`, [before.wl, after.wl, before.range, after.range]);
        // 効いていることの確認（動かしたままなら変わる）
        await drag(v, [[80, 40]]);
        const moved = await state(v);
        log(`moved-${name}`, moved);
        check(!close(before.range, moved.range, Math.abs(w) * 1e-3), `${name}: ドラッグすれば窓は変わる`, [before.wl, moved.wl]);
        check(moved.sample.levels >= 30, `${name}: ドラッグした後も階調がある`, moved.sample.levels);
        if (name === "mr") controls["mr-drag"] = { wl: moved.wl, range: moved.range };
      });
    }

    for (const name of ["thr", "w05"]) {
      await run(name, async (v) => {
        const first = await state(v);
        log(`${name}-first`, first);
        await shot(v, `${name}-1-first`);
        check(first.sample.points[0] < 15 && first.sample.points[5] > 240, `${name}: 1 枚目は左が黒・右が白の 2 値`, first.sample.points);
        await nextSlice(v);
        await drag(v, [[200, 100], [400, 200]]);
        const second = await state(v);
        log(`${name}-second`, second);
        await shot(v, `${name}-2-second`);
        check(second.sample.levels >= 30, `${name}: 2 枚目で窓を広げると階調が出る`, second.sample.levels);
        check(second.sample.right > second.sample.left, `${name}: 右ほど明るい`, [second.sample.left, second.sample.right]);
      });
    }

    // 潰れた窓のまま反転・LUT を当ててから、後の画像へ
    await run("thr", async (v) => {
      await v.getByTestId("toolbar-invert").click();
      await v.waitForTimeout(500);
      await nextSlice(v);
      await drag(v, [[200, 100], [400, 200]]);
      const inv = await state(v);
      log("thr-invert", inv);
      await shot(v, "thr-3-invert");
      check(inv.sample.levels >= 30 && inv.sample.left > inv.sample.right, "反転を当てて 2 枚目: 階調があり、左ほど明るい", [inv.sample.levels, inv.sample.left, inv.sample.right]);
    });
    await run("thr", async (v) => {
      await v.getByTestId("viewer-lut-button").first().click();
      const dlg = v.getByTestId("lut-dialog");
      await dlg.waitFor({ state: "visible", timeout: 10_000 });
      await dlg.locator('[data-lut]:not([data-lut="__gray__"])').first().click();
      await v.getByTestId("lut-apply-button").click();
      await v.waitForTimeout(800);
      const first = await state(v);
      await nextSlice(v);
      await drag(v, [[200, 100], [400, 200]]);
      const lut = await state(v);
      log("thr-lut", { first, lut });
      await shot(v, "thr-4-lut");
      check(first.sample.colored > 1000, "LUT が当たった（色が付く）", first.sample.colored);
      check(lut.sample.colored > 1000 && lut.sample.levels >= 10, "LUT を当てて 2 枚目: 色と階調が残る", [lut.sample.colored, lut.sample.levels]);
    });

    for (const name of ["ct", "mr", "pet", "adc", "adclin"]) {
      await run(name, async (v) => {
        const s = await state(v);
        // adclin の画面は旧版で白黒が逆（直す対象）なので、突き合わせるのは窓の値だけ。
        controls[name] = name === "adclin" ? { wl: s.wl, range: s.range } : { wl: s.wl, range: s.range, points: s.sample.points, levels: s.sample.levels };
        log(`control-${name}`, { ...s });
        await shot(v, `control-${name}`);
        check(s.sample.levels > 10 && s.sample.right > s.sample.left, `${name}: 階調があり、右ほど明るい`, [s.sample.levels, s.sample.left, s.sample.right]);
      });
    }
    report.controls = controls;
    if (process.env.BASE) {
      const base = (JSON.parse(fs.readFileSync(process.env.BASE, "utf8")) as { controls: Record<string, unknown> }).controls;
      for (const name of Object.keys(base)) {
        check(JSON.stringify(base[name]) === JSON.stringify(controls[name]), `対照 ${name}: 窓と画面の明るさが比較相手と同じ`, [base[name], controls[name]]);
      }
    }

    console.log("\n[mpr]");
    await row("mpr").click();
    await page.waitForTimeout(1500);
    const mpr = await driver.waitForNewPage(() => page.locator('button[title="MPR Viewer"]').click(), (url) => url.includes("mpr"));
    await mpr.getByTestId("mpr-3d-toggle").waitFor({ state: "visible", timeout: 120_000 });
    await mpr.waitForTimeout(4_000);
    const slabs = (await mpr.evaluate(`window.__graphyDebug.getMprSlabStateForTest()`)) as { voiLower: number; voiUpper: number }[];
    log("mpr", slabs);
    await shot(mpr, "mpr");
    check(slabs.length === 3 && slabs.every((s) => s.voiLower === 0 && s.voiUpper === 200), "MPR: WC 100 / WW 200 が 0〜200（2D と同じ範囲）", slabs);
    await mpr.close().catch(() => undefined);
  } finally {
    fs.writeFileSync(path.join(OUT_DIR, "report.json"), JSON.stringify(report, null, 1));
    await driver.stop().catch(() => undefined);
  }
}

main()
  .then(() => process.exit(summary() === 0 ? 0 : 1))
  .catch((e) => {
    console.error(e);
    process.exit(2);
  });
