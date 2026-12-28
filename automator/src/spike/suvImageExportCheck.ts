/*
 * SUV（%ID/cc）校正した PET の「画像を書き出す」（原寸の PNG。1 枚・シリーズ全体）が、画面と同じ明るさになるか。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=python3 timeout 600 npx tsx src/spike/suvImageExportCheck.ts
 * 真値は「画面のまま」の書き出し（画面の描画そのもの。原寸の経路とは別）。
 * 球 2 つと背景の階調を、同じ物理位置で突き合わせる（±3 階調）。校正前（対照）も同じ突き合わせを通す。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { WebDriver } from "../driver/webDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "suv-image-export-check");
const PHANTOM_DIR = path.join(OUT_DIR, "phantom");
const { check, summary } = createChecker();

async function cursorValue(p: Page, x: number, y: number): Promise<{ text: string; num: number }> {
  await p.mouse.move(x + 7, y + 7);
  await p.mouse.move(x, y);
  await p.waitForTimeout(500);
  const text = (await p.getByTestId("status-value").first().innerText()).trim();
  return { text, num: parseFloat(text) };
}

async function openSuvDialog(v: Page): Promise<void> {
  await v.getByTestId("viewer2d-menu-image").click();
  await v.getByTestId("menu-suv").click();
  await v.getByTestId("suv-dialog").waitFor({ state: "visible", timeout: 10_000 });
}

async function main(): Promise<void> {
  fs.rmSync(PHANTOM_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const py = process.env.GRAPHY_TEST_PYTHON ?? "python";
  const gen = spawnSync(py, [path.join(AUTOMATOR_ROOT, "scripts", "make-pet-suv-phantom.py"), PHANTOM_DIR], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`ファントムを作れませんでした: ${gen.stderr}`);
  const truth = JSON.parse(fs.readFileSync(path.join(PHANTOM_DIR, "truth.json"), "utf8"));
  const d = new WebDriver({ http: 18640, scp: 18641, vite: 18643 }, { viewport: { width: 1400, height: 900 }, locale: "ja-JP" });
  await d.start();
  try {
    await resetDb(d.ports.http);
    console.log(`  import: ${JSON.stringify(await importPaths(d.ports.http, [PHANTOM_DIR])).slice(0, 120)}`);
    await d.page.reload();
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
    await d.page.getByTestId("search-allperiod-chip").click();
    await d.page.getByTestId("search-submit-button").click();
    await d.page.locator('[data-testid^="study-row-"]').first().click();
    await d.page.locator('[data-testid^="series-row-"]').first().click();
    await d.page.waitForTimeout(2500);
    const v = await d.waitForNewPage(() => d.page.getByTestId("viewer2d-toolbar-button").click(), () => true, 30_000);
    await v.setViewportSize({ width: 1400, height: 900 });
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(3000);
    // 中央スライス（z = 0）へ: 21 枚の中央は index 10。先頭から 10 枚送る。
    const tile = v.getByTestId("series-viewer-root").first();
    const tileBox = (await tile.boundingBox())!;
    const box = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
    await v.mouse.move(tileBox.x + tileBox.width / 2, tileBox.y + tileBox.height / 2);
    for (let i = 0; i < 25; i++) { await v.mouse.wheel(0, -100); await v.waitForTimeout(60); }
    for (let i = 0; i < 10; i++) { await v.mouse.wheel(0, 100); await v.waitForTimeout(200); }
    await v.waitForTimeout(1200);
    type Mode = "screen" | "pixels" | "series";
    const save = async (tag: string, mode: Mode): Promise<string> => {
      await v.getByTestId("viewer2d-menu-file").click();
      await v.getByTestId("viewer2d-file-export-image").click();
      const dlg = v.getByTestId("image-export-dialog");
      await dlg.waitFor({ state: "visible", timeout: 10_000 });
      await v.getByTestId("image-export-preview").waitFor({ state: "visible", timeout: 20_000 });
      await v.getByTestId("image-export-format-png").check();
      // 要素が 1 つでもあれば「画面のまま」、無ければ原寸の画素。前回の選択が残るので毎回指定する。
      await v.getByTestId(`image-export-range-${mode === "series" ? "series" : "current"}`).check();
      if (mode !== "series") await v.getByTestId("image-export-opt-orient").setChecked(mode === "screen");
      await v.waitForTimeout(1500);
      const file = path.join(OUT_DIR, `${tag}-${mode}.${mode === "series" ? "zip" : "png"}`);
      const [dl] = await Promise.all([v.waitForEvent("download", { timeout: 60_000 }), v.getByTestId("image-export-save").click()]);
      await dl.saveAs(file);
      await v.waitForTimeout(1000);
      if (await dlg.isVisible().catch(() => false)) await v.getByTestId("image-export-cancel").click();
      return file;
    };
    // 球 2 つの重心を基準に、球の中心 2 点と中間（背景）の階調を読む。画像の枠は使わない
    // （校正前は背景も枠の外も 0 で区別できない）。球の階調は 15 より明るく、背景は 15 以下。
    const sample = (file: string): { size: number[]; levels: number[]; files: number } => {
      const r = spawnSync(py, ["-I", "-c", [
        "import sys, io, json, zipfile, numpy as np; from PIL import Image",
        "f = sys.argv[1]; n = 1",
        "if f.endswith('.zip'):",
        "    z = zipfile.ZipFile(f); names = sorted(z.namelist()); n = len(names); f = io.BytesIO(z.read([x for x in names if 'I0011' in x][0]))",
        "im = Image.open(f); c = np.array(im.convert('RGB')).astype(int)",
        "m = (c[:,:,0] == c[:,:,1]) & (c[:,:,1] == c[:,:,2]) & (c[:,:,0] > 15)",
        "ys, xs = np.nonzero(m)",
        "def out(l): print(json.dumps({'size': list(im.size), 'levels': l, 'files': n})); sys.exit()",
        "if len(xs) == 0: out([0, 0, 0])",
        "mid = (xs.min() + xs.max()) / 2",
        "pts = [(xs[s].mean(), ys[s].mean()) for s in (xs < mid, xs > mid)]",
        "at = lambda p: int(c[int(round(p[1])), int(round(p[0])), 0])",
        "lv = sorted([at(p) for p in pts], reverse=True)",
        "out(lv + [at(((pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2))])",
      ].join("\n"), file], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
      return JSON.parse(r.stdout);
    };
    const compare = async (tag: string) => {
      await v.screenshot({ path: path.join(OUT_DIR, `${tag}.png`) });
      const screen = sample(await save(tag, "screen"));
      const pixels = sample(await save(tag, "pixels"));
      const series = sample(await save(tag, "series"));
      console.log(`  [${tag}] 画面 ${JSON.stringify(screen)} / 原寸 ${JSON.stringify(pixels)} / 連番 ${JSON.stringify(series)}`);
      const same = (a: number[], b: number[]) => a.every((x, i) => Math.abs(x - b[i]) <= 3);
      const sorted = [...screen.levels].sort((a, b) => b - a);
      check(sorted[0] - sorted[1] > 30 && sorted[1] - sorted[2] > 10, `${tag}: 画面の絵で球 2 つと背景が区別できる（突き合わせが意味を持つ）`, screen.levels);
      check(pixels.size[0] === 64 && same(pixels.levels, screen.levels), `${tag}: 原寸の PNG の階調が画面と一致`, { screen: screen.levels, pixels: pixels.levels });
      check(series.files === 21 && same(series.levels, screen.levels), `${tag}: シリーズ全体の中央の 1 枚も画面と一致`, { screen: screen.levels, series: series.levels, files: series.files });
    };
    console.log("\n[1] 校正前（対照）");
    await compare("before");
    console.log("\n[2] %ID/cc を適用");
    await openSuvDialog(v);
    await v.getByTestId("suv-type").selectOption("pid");
    await v.getByTestId("suv-apply").click();
    await v.waitForTimeout(2500);
    await compare("after");
  } finally {
    await d.stop();
  }
}

main()
  .then(() => process.exit(summary() === 0 ? 0 : 1))
  .catch((e) => {
    console.error(e);
    process.exit(2);
  });
