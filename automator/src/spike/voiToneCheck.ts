/*
 * 階調関数（線形・SIGMOID・VOI LUT）の確認（実アプリ＋合成 DICOM）。
 *   - 2D の画面の明るさが、式・表の値と合う（スライス送り・反転・W/L のドラッグ・リセットを含む）。
 *   - W/L 調整の「階調」欄、タイルの札（分割表示を含む）、色の LUT 使用中の固定。
 *   - 原寸の PNG 書き出し、表示状態つき DICOM の保存前の注意。
 *   - MPR の 3 面と 3D の色関数。
 *
 * 実行:  cd automator && npx tsx src/spike/voiToneCheck.ts
 *   ONLY=<区画,…>  lin・sig・lut・both・export・mpr・3d
 *   LOCALE=en      英語の画面で動かす（既定 ja）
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

const LOCALE = process.env.LOCALE === "en" ? "en" : "ja";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", LOCALE === "en" ? "voi-tone-en" : "voi-tone");
const DATA_DIR = path.join(OUT_DIR, "dicom");
const WORDS = LOCALE === "en" ? { linear: "Linear", reset: "Reset" } : { linear: "線形", reset: "リセット" };
const { check, summary } = createChecker();

type Fn = (v: number) => number;
const sigmoid = (c: number, w: number): Fn => (v) => 255 / (1 + Math.exp((-4 * (v - c)) / w));
const linear = (lo: number, hi: number): Fn => (v) => Math.min(255, Math.max(0, (255 * (v - lo)) / (hi - lo)));
const table: Fn = (v) => (255 * Math.round(4095 * (Math.min(255, Math.max(0, v)) / 255) ** 2)) / 4095;
const inverted = (f: Fn): Fn => (v) => 255 - f(v);

/** canvas の指定の行の明るさ（RGBA の R）を、幅いっぱい返す。 */
const ROW = (selector: string, yFraction: number) => `(() => {
  const c = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((c) => c.width > 200 && c.height > 200)[0];
  const off = document.createElement("canvas");
  off.width = c.width; off.height = c.height;
  const ctx = off.getContext("2d");
  ctx.drawImage(c, 0, 0);
  const d = ctx.getImageData(0, Math.floor(c.height * ${yFraction}), c.width, 1).data;
  return { row: Array.from({ length: c.width }, (_, x) => d[x * 4]), height: c.height };
})()`;

/** 画面の x（canvas 画素）→ 画像の値。線形の画像の明るさから一次式で求める（全シリーズが同じ幾何）。 */
type Geometry = { a: number; b: number };
function fitGeometry(row: number[]): Geometry {
  const pts = row.map((y, x) => ({ x, v: (y / 255) * 256 })).filter((p) => p.v > 30 && p.v < 225);
  const n = pts.length;
  const mx = pts.reduce((s, p) => s + p.x, 0) / n;
  const mv = pts.reduce((s, p) => s + p.v, 0) / n;
  const a = pts.reduce((s, p) => s + (p.x - mx) * (p.v - mv), 0) / pts.reduce((s, p) => s + (p.x - mx) ** 2, 0);
  return { a, b: mv - a * mx };
}

const VALUES = [30, 70, 100, 115, 140, 170, 200, 230];
/** 値 VALUES の位置の明るさと、期待値との差の最大。 */
function compare(row: number[], g: Geometry, f: Fn): { max: number; got: number[]; want: number[] } {
  const got = VALUES.map((v) => row[Math.round((v - g.b) / g.a)]);
  const want = VALUES.map((v) => Math.round(f(v)));
  return { max: Math.max(...got.map((y, i) => Math.abs(y - want[i]))), got, want };
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const gen = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "voiToneSynth.py"), DATA_DIR], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);

  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept());
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [DATA_DIR]);
    check(imp.imported === 64 && imp.failed === 0, "合成データ 64 枚を取り込めた", imp);
    await page.evaluate(`localStorage.setItem('graphy.locale', '${LOCALE}')`);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();
    await page.locator('[data-testid^="study-row-"]').first().click();
    const row = (name: string) => page.locator('[data-testid^="series-row-"]').filter({ hasText: `TONE-${name.toUpperCase()}-END` }).first();
    const select = async (name: string) => {
      await row(name === "lin" ? "sig" : "lin").click();
      await row(name).click();
      await page.waitForTimeout(800);
    };

    const only = process.env.ONLY?.split(",");
    const wanted = (name: string) => !only || only.includes(name);
    const run = async (name: string, body: () => Promise<void>) => {
      if (!wanted(name)) return;
      console.log(`\n[${name}]`);
      try {
        await body();
      } catch (e) {
        check(false, `${name}: 検査が最後まで動いた`, String((e as Error).stack ?? e));
      }
    };

    const open2d = async (name: string): Promise<Page> => {
      await select(name);
      const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
      await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
      await v.waitForTimeout(3_000);
      return v;
    };
    const shot = (v: Page, name: string) => v.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
    let geometry: Geometry = { a: 0, b: 0 };
    const rowOf = async (v: Page) => ((await v.evaluate(ROW('[data-testid="series-viewer-root"] canvas', 0.4))) as { row: number[] }).row;
    const expect2d = async (v: Page, f: Fn, label: string) => {
      const r = compare(await rowOf(v), geometry, f);
      check(r.max <= 4, `${label}: 画面の明るさが期待と一致（最大差 ${r.max}）`, r);
    };
    const badge = async (v: Page) => ((await v.getByTestId("status-voi-tone").count()) ? await v.getByTestId("status-voi-tone").first().textContent() : null);
    const range = async (v: Page) => (await v.evaluate(`window.__graphyDebug.getImagePixelRange()[0].voiRange`)) as { lower: number; upper: number };
    const center = async (v: Page) => {
      const b = (await v.getByTestId("series-viewer-root").first().locator("canvas").first().boundingBox())!;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const drag = async (v: Page, dx: number, dy: number, button: "left" | "right" = "left", at?: { x: number; y: number }) => {
      const c = at ?? (await center(v));
      await v.mouse.move(c.x, c.y);
      await v.mouse.down({ button });
      await v.waitForTimeout(400);
      await v.mouse.move(c.x + dx, c.y + dy, { steps: 5 });
      await v.mouse.up({ button });
      await v.waitForTimeout(800);
    };
    const wheel = async (v: Page) => {
      const c = await center(v);
      await v.mouse.move(c.x, c.y);
      await v.mouse.wheel(0, 100);
      await v.waitForTimeout(1500);
    };
    const invert = async (v: Page) => {
      await v.getByTestId("toolbar-invert").click();
      await v.waitForTimeout(800);
    };
    const openWl = async (v: Page) => {
      await v.getByTestId("viewer2d-menu-image").click();
      await v.getByTestId("menu-wl-adjust").click();
      await v.getByTestId("wl-adjust-tone").waitFor({ state: "visible", timeout: 10_000 });
    };
    const pick = async (v: Page, value: string) => {
      await v.getByTestId("wl-adjust-tone").selectOption(value);
      await v.waitForTimeout(800);
    };
    const options = async (v: Page) => v.getByTestId("wl-adjust-tone").evaluate((s) => Array.from((s as HTMLSelectElement).options, (o) => `${o.value}|${o.disabled}|${o.text}`));

    await run("lin", async () => {
      const v = await open2d("lin");
      const r = await rowOf(v);
      geometry = fitGeometry(r);
      console.log("  geometry", geometry);
      await shot(v, "lin");
      await expect2d(v, linear(0, 256), "線形");
      check((await badge(v)) === null, "線形: 札を出さない", await badge(v));
      await openWl(v);
      const o = await options(v);
      check(o.length === 4 && o[0].includes(WORDS.linear) && o[3].startsWith("voilut|true"), "線形: 欄の既定は DICOM の指定（線形）で、VOI LUT は選べない", o);
      await shot(v, "lin-dialog");
      await pick(v, "sigmoid");
      await expect2d(v, sigmoid(128, 256), "線形の画像で SIGMOID を選ぶ");
      check((await badge(v)) === "SIGMOID", "選ぶと札が出る", await badge(v));
      await wheel(v);
      await expect2d(v, sigmoid(128, 256), "SIGMOID を選んでスライスを送る");
      await pick(v, "linear");
      await expect2d(v, linear(0, 256), "線形に戻す");
      check((await badge(v)) === null, "戻すと札が消える", await badge(v));
      await v.close();
    });

    await run("sig", async () => {
      const v = await open2d("sig");
      await shot(v, "sig");
      await expect2d(v, sigmoid(128, 128), "SIGMOID の画像");
      check((await badge(v)) === "SIGMOID", "SIGMOID の札", await badge(v));
      await wheel(v);
      await expect2d(v, sigmoid(128, 128), "スライスを送る");
      await invert(v);
      await expect2d(v, inverted(sigmoid(128, 128)), "反転");
      await invert(v);
      await openWl(v);
      await pick(v, "linear");
      await expect2d(v, linear(64, 192), "手で線形（同じ中心・幅）");
      await wheel(v);
      await expect2d(v, linear(64, 192), "手で線形にしてスライスを送る（戻らない）");
      await pick(v, "dicom");
      await expect2d(v, sigmoid(128, 128), "DICOM の指定に戻す");
      await drag(v, 30, 20);
      const r = await range(v);
      const c = (r.lower + r.upper + 1) / 2;
      const w = r.upper - r.lower + 1;
      check(Math.abs(c - 128) + Math.abs(w - 128) > 3, "ドラッグで窓が変わる", { c, w });
      await expect2d(v, sigmoid(c, w), "ドラッグ後も SIGMOID");
      check((await badge(v)) === "SIGMOID", "ドラッグ後も札", await badge(v));
      await shot(v, "sig-dragged");
      // 分割表示の小さいタイル
      await v.getByTestId("grid-columns-select").selectOption("4");
      await v.waitForTimeout(3_000);
      const cells = await v.getByTestId("grid-cell").count();
      const badges = await v.locator('[data-testid="grid-cell"] [data-testid="status-voi-tone"]').count();
      check(cells > 1 && badges === cells, "分割表示の全タイルに札", { cells, badges });
      await shot(v, "sig-grid");
      await v.close();
    });

    await run("lut", async () => {
      const v = await open2d("lut");
      await shot(v, "lut");
      await expect2d(v, table, "VOI LUT だけの画像");
      check((await badge(v)) === "VOI LUT", "VOI LUT の札", await badge(v));
      await wheel(v);
      await expect2d(v, table, "スライスを送る");
      check((await badge(v)) === "VOI LUT", "送っても札", await badge(v));
      await invert(v);
      await expect2d(v, inverted(table), "反転");
      await invert(v);
      await expect2d(v, table, "反転を戻す");
      await drag(v, 30, 20);
      const r = await range(v);
      check((await badge(v)) === null, "W/L を操作すると線形（札が消える）", await badge(v));
      await expect2d(v, linear(r.lower, r.upper), "W/L 操作後は線形");
      await openWl(v);
      check((await v.getByTestId("wl-adjust-tone").inputValue()) === "linear", "欄は線形になる", await v.getByTestId("wl-adjust-tone").inputValue());
      await v.getByRole("button", { name: WORDS.reset, exact: true }).last().click();
      await v.waitForTimeout(1_000);
      await expect2d(v, table, "リセットで表に戻る");
      check((await badge(v)) === "VOI LUT", "リセットで札が戻る", await badge(v));
      await pick(v, "sigmoid");
      const s = await range(v);
      await expect2d(v, sigmoid((s.lower + s.upper + 1) / 2, s.upper - s.lower + 1), "表の画像で SIGMOID");
      await pick(v, "voilut");
      await expect2d(v, table, "VOI LUT を選び直す");
      // 色の LUT を使うと線形に固定する
      await v.getByTestId("viewer-lut-button").first().click();
      const dlg = v.getByTestId("lut-dialog");
      await dlg.waitFor({ state: "visible", timeout: 10_000 });
      await dlg.locator('[data-lut]:not([data-lut="__gray__"])').first().click();
      await v.getByTestId("lut-apply-button").click();
      await v.waitForTimeout(1_500);
      check((await badge(v)) === null, "色の LUT の使用中は札が消える", await badge(v));
      check(await v.getByTestId("wl-adjust-tone").isDisabled(), "色の LUT の使用中は欄が固定", null);
      check((await v.getByTestId("wl-adjust-tone-locked").count()) === 1, "固定の理由を出す", null);
      await shot(v, "lut-color");
      await v.close();
    });

    await run("both", async () => {
      const v = await open2d("both");
      await expect2d(v, linear(0, 256), "窓と表の両方: 窓が既定");
      check((await badge(v)) === null, "両方: 札なし", await badge(v));
      await openWl(v);
      await pick(v, "voilut");
      await expect2d(v, table, "両方: VOI LUT を選ぶ");
      await shot(v, "both-lut");
      await pick(v, "dicom");
      await expect2d(v, linear(0, 256), "両方: DICOM の指定に戻す");
      await v.close();
    });

    await run("export", async () => {
      for (const [name, f] of [["sig", sigmoid(128, 128)], ["lut", table], ["lin", linear(0, 256)]] as const) {
        const v = await open2d(name);
        await v.getByTestId("viewer2d-menu-file").click();
        await v.getByTestId("viewer2d-file-export-image").click();
        await v.getByTestId("image-export-preview").waitFor({ state: "visible", timeout: 30_000 });
        for (const k of ["roi", "text", "orient", "colorbar"]) {
          const box = v.getByTestId(`image-export-opt-${k}`);
          if ((await box.count()) && (await box.isChecked())) await box.uncheck();
        }
        await v.waitForTimeout(2_000);
        const png = (await v.getByTestId("image-export-preview").evaluate(async (el) => {
          const img = el as HTMLImageElement;
          await img.decode();
          const c = document.createElement("canvas");
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          const x = c.getContext("2d")!;
          x.drawImage(img, 0, 0);
          const d = x.getImageData(0, 100, c.width, 1).data;
          return { w: c.width, row: Array.from({ length: c.width }, (_, i) => d[i * 4]) };
        })) as { w: number; row: number[] };
        const diff = png.w === 256 ? Math.max(...png.row.map((y, x) => Math.abs(y - f(x)))) : 999;
        check(diff <= 1, `書き出し ${name}: 原寸 PNG の全列が式・表と一致（最大差 ${diff.toFixed(2)}）`, { w: png.w, row: png.row.filter((_, i) => i % 32 === 0) });
        await v.getByTestId("image-export-format-dicom").check();
        await v.getByTestId("image-export-dicom-display-tags").check();
        const warn = v.getByTestId("image-export-dicom-tone-warn");
        const text = (await warn.count()) ? await warn.textContent() : null;
        check(name === "lin" ? text === null : !!text?.includes(name === "sig" ? "SIGMOID" : "VOI LUT"), `書き出し ${name}: DICOM 保存前の注意`, text);
        await shot(v, `export-${name}`);
        await v.close();
      }
    });

    await run("mpr", async () => {
      const AXIAL = "canvas";
      let g: Geometry = { a: 0, b: 0 };
      for (const name of ["lin", "sig", "lut", "both"]) {
        await select(name);
        const m = await driver.waitForNewPage(() => page.locator('button[title="MPR Viewer"]').click(), (url) => url.includes("mpr"));
        await m.getByTestId("mpr-3d-toggle").waitFor({ state: "visible", timeout: 120_000 });
        await m.waitForTimeout(5_000);
        const mprRow = async () => ((await m.evaluate(ROW(AXIAL, 0.4))) as { row: number[] }).row;
        const tone = async () => ((await m.getByTestId("mpr-voi-tone").count()) ? await m.getByTestId("mpr-voi-tone").textContent() : null);
        const expectMpr = async (f: Fn, label: string) => {
          const r = compare(await mprRow(), g, f);
          check(r.max <= 4, `${label}: MPR の明るさが期待と一致（最大差 ${r.max}）`, r);
        };
        const voi = async () => ((await m.evaluate(`window.__graphyDebug.getMprSlabStateForTest()`)) as { voiLower: number; voiUpper: number }[]);
        if (name === "lin") g = fitGeometry(await mprRow());
        const f = name === "sig" ? sigmoid(128, 128) : name === "lut" ? table : linear(0, 256);
        await expectMpr(f, `MPR ${name}`);
        const want = name === "sig" ? "SIGMOID" : name === "lut" ? "VOI LUT" : null;
        check((await tone()) === want, `MPR ${name}: 札`, await tone());
        await shot(m, `mpr-${name}`);
        if (name === "sig" || name === "lut") {
          const box = (await m.locator("canvas").first().boundingBox())!;
          await drag(m, 25, 20, "right", { x: box.x + box.width * 0.3, y: box.y + box.height * 0.3 });
          const s = await voi();
          if (name === "sig") {
            const c = (s[0].voiLower + s[0].voiUpper + 1) / 2;
            const w = s[0].voiUpper - s[0].voiLower + 1;
            check(Math.abs(c - 128) + Math.abs(w - 128) > 3, "MPR sig: ドラッグで窓が変わる", { c, w });
            check(s.every((x) => Math.abs(x.voiLower - s[0].voiLower) < 1e-6 && Math.abs(x.voiUpper - s[0].voiUpper) < 1e-6), "MPR sig: 3 面の窓が同じ", s);
            await expectMpr(sigmoid(c, w), "MPR sig ドラッグ後");
            check((await tone()) === "SIGMOID", "MPR sig: ドラッグ後も札", await tone());
          } else {
            await expectMpr(linear(s[0].voiLower, s[0].voiUpper), "MPR lut: ドラッグ後は線形");
            check((await tone()) === null, "MPR lut: ドラッグ後は札が消える", await tone());
          }
          await shot(m, `mpr-${name}-dragged`);
          // プリセットの窓（画像の指定の階調のまま。VOI LUT は線形）と、「既定」で画像の指定へ戻ること
          const preset = m.getByTestId("mpr-wl-preset");
          const keys = await preset.evaluate((el) => Array.from((el as HTMLSelectElement).options, (o) => o.value));
          await preset.selectOption(keys[1]);
          await m.waitForTimeout(1_500);
          const p = await voi();
          if (name === "sig") await expectMpr(sigmoid((p[0].voiLower + p[0].voiUpper + 1) / 2, p[0].voiUpper - p[0].voiLower + 1), "MPR sig: プリセット後");
          else await expectMpr(linear(p[0].voiLower, p[0].voiUpper), "MPR lut: プリセット後は線形");
          await preset.selectOption("default");
          await m.waitForTimeout(1_500);
          await expectMpr(f, `MPR ${name}: リセット後`);
          check((await tone()) === want, `MPR ${name}: リセット後の札`, await tone());
        }
        await m.close();
      }
    });

    await run("3d", async () => {
      for (const name of ["sig", "lut", "lin"]) {
        await select(name);
        const d = await driver.waitForNewPage(() => page.getByTestId("viewer3d-toolbar-button").click(), (url) => url.includes("3d"));
        await d.waitForFunction(() => !!(window as unknown as { __graphyDebug?: { getLut3d(): unknown } }).__graphyDebug?.getLut3d(), undefined, { timeout: 120_000 });
        await d.waitForTimeout(3_000);
        const lut = (await d.evaluate(`window.__graphyDebug.getLut3d()`)) as { rgba: number[]; range: [number, number]; window: { center: number; width: number } };
        const { center: c, width: w } = lut.window;
        const f = name === "sig" ? sigmoid(128, 128) : name === "lut" ? table : linear(0, 256);
        // 3D の線形の初期の窓は DICOM の LINEAR の式（中心 − 0.5・幅 − 1。以前からの動き）。
        const expected = name === "sig" ? { c: 128, w: 128 } : { c: 127.5, w: 255 };
        check(Math.abs(c - expected.c) < 0.01 && Math.abs(w - expected.w) < 0.01, `3D ${name}: 初期の窓`, lut.window);
        let max = 0;
        for (let i = 0; i < 256; i++) {
          const v = lut.range[0] + ((lut.range[1] - lut.range[0]) * i) / 255;
          max = Math.max(max, Math.abs(lut.rgba[i * 4] - f(v)));
        }
        check(max <= 2, `3D ${name}: 色関数が式・表と一致（最大差 ${max.toFixed(2)}・値域 ${lut.range}）`, { window: lut.window, head: lut.rgba.filter((_, i) => i % 128 === 0) });
        const badge3d = (await d.getByTestId("viewer3d-voi-tone").count()) ? await d.getByTestId("viewer3d-voi-tone").textContent() : null;
        check(name === "lin" ? badge3d === null : !!badge3d?.includes(name === "sig" ? "SIGMOID" : "VOI LUT"), `3D ${name}: 札`, badge3d);
        await shot(d, `3d-${name}`);
        // 右ドラッグで窓を変える。SIGMOID は式のまま、VOI LUT は線形になる。
        if (name !== "lin") {
          const box = (await d.locator("canvas").first().boundingBox())!;
          await drag(d, 30, 20, "right", { x: box.x + box.width / 2, y: box.y + box.height / 2 });
          const after = (await d.evaluate(`window.__graphyDebug.getLut3d()`)) as typeof lut;
          const { center: c2, width: w2 } = after.window;
          check(Math.abs(c2 - c) + Math.abs(w2 - w) > 1, `3D ${name}: ドラッグで窓が変わる`, after.window);
          const g = name === "sig" ? sigmoid(c2, w2) : linear(c2 - w2 / 2, c2 + w2 / 2);
          let m = 0;
          for (let i = 0; i < 256; i++) m = Math.max(m, Math.abs(after.rgba[i * 4] - g(after.range[0] + ((after.range[1] - after.range[0]) * i) / 255)));
          check(m <= 2, `3D ${name}: ドラッグ後の色関数（最大差 ${m.toFixed(2)}）`, after.window);
          const b = await d.getByTestId("viewer3d-voi-tone").count();
          check(name === "sig" ? b === 1 : b === 0, `3D ${name}: ドラッグ後の札`, b);
        }
        await d.close();
      }
    });
  } finally {
    await driver.stop().catch(() => undefined);
  }
}

main()
  .then(() => process.exit(summary() === 0 ? 0 : 1))
  .catch((e) => {
    console.error(e);
    process.exit(2);
  });
