/*
 * 2D・MPR・3D 以外の画面の階調（SIGMOID・VOI LUT）の確認（実アプリ＋合成 DICOM）。
 *   Slicer（3 面・結果）・Curved MPR（参照断面・展開像）・仮想内視鏡の断面・Fusion の前景・
 *   シリーズ一覧とレポートの小さい画像・4D の一覧・ThickSlab・MPR の 3D パネル。
 *
 * 実行:  cd automator && npx tsx src/spike/voiToneViewsCheck.ts
 *   ONLY=<区画,…>   slicer・curved・ve・fusion・thumb・report・fourd・slab・mpr3d
 *   BASELINE=1      線形の画像（CT・MR・PT）の明るさを書き出すだけ（変更前のビルドで実行する）
 *   COMPARE=<file>  BASELINE=1 で書いた rows.json と、線形の画像の明るさを比べる
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const BASELINE = process.env.BASELINE === "1";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "voi-tone-views");
const DATA_DIR = path.join(OUT_DIR, "dicom");
const { check, summary } = createChecker();

type Fn = (v: number) => number;
const sigmoid = (c: number, w: number): Fn => (v) => 255 / (1 + Math.exp((-4 * (v - c)) / w));
const linear = (lo: number, hi: number): Fn => (v) => Math.min(255, Math.max(0, (255 * (v - lo)) / (hi - lo)));
const table: Fn = (v) => (255 * Math.round(4095 * (Math.min(255, Math.max(0, v)) / 255) ** 2)) / 4095;
const SIG = sigmoid(128, 128);
const LIN = linear(0, 256);
const TONES = [["sig", SIG, "SIGMOID"], ["lut", table, "VOI LUT"]] as const;
const NEGATIVES = ["lin", "mr", "pt"] as const;

/** 線形の画像の明るさ。変更前のビルドと比べる。 */
const rows: Record<string, number[]> = {};

interface Row { row: number[]; alpha: number[]; w: number; h: number }
/** selector の canvas の、高さ 0.4 の行。 */
async function canvasRow(v: Page | Locator, selector: string, index = 0, yf = 0.4): Promise<Row> {
  const el = v.locator(selector).nth(index);
  return el.evaluate((node, fraction) => {
    const c = node as HTMLCanvasElement;
    const off = document.createElement("canvas");
    off.width = c.width;
    off.height = c.height;
    const ctx = off.getContext("2d")!;
    ctx.drawImage(c, 0, 0);
    const d = ctx.getImageData(0, Math.floor(c.height * fraction), c.width, 1).data;
    return { row: Array.from({ length: c.width }, (_, x) => d[x * 4]), alpha: Array.from({ length: c.width }, (_, x) => d[x * 4 + 3]), w: c.width, h: c.height };
  }, yf);
}

/** canvas の x → 画像の値。線形の画像の明るさから一次式で求める。 */
type Geometry = { a: number; b: number };
/** lo・hi は、その画面で線形の画像に出ている窓の下端・上端。 */
function fitGeometry(row: number[], lo = 0, hi = 256): Geometry {
  const pts = row.map((y, x) => ({ x, v: lo + (y / 255) * (hi - lo) })).filter((p) => p.v > 30 && p.v < 225);
  const n = pts.length;
  const mx = pts.reduce((s, p) => s + p.x, 0) / n;
  const mv = pts.reduce((s, p) => s + p.v, 0) / n;
  const a = pts.reduce((s, p) => s + (p.x - mx) * (p.v - mv), 0) / pts.reduce((s, p) => s + (p.x - mx) ** 2, 0);
  return { a, b: mv - a * mx };
}
const VALUES = [30, 70, 100, 115, 140, 170, 200, 230];
function expectRow(row: number[], g: Geometry, f: Fn, label: string, tolerance = 4, values = VALUES): void {
  const got = values.map((v) => row[Math.round((v - g.b) / g.a)]);
  const want = values.map((v) => Math.round(f(v)));
  const max = Math.max(...got.map((y, i) => Math.abs((y ?? 999) - want[i]!)));
  check(max <= tolerance, `${label}: 明るさが式・表と一致（最大差 ${max}）`, { got, want });
}

async function badge(v: Page, testId: string): Promise<string | null> {
  const el = v.getByTestId(testId);
  return (await el.count()) ? el.first().textContent() : null;
}

async function rightDrag(v: Page, at: Locator, dx: number, dy: number): Promise<void> {
  const b = (await at.boundingBox())!;
  const x = b.x + b.width * 0.3;
  const y = b.y + b.height * 0.25;
  await v.mouse.move(x, y);
  await v.mouse.down({ button: "right" });
  await v.waitForTimeout(400);
  await v.mouse.move(x + dx, y + dy, { steps: 5 });
  await v.mouse.up({ button: "right" });
  await v.waitForTimeout(1200);
}
/** 「W 幅 / L 中心」の表示から、線形の式を作る。 */
function windowOf(text: string): { c: number; w: number } {
  const m = /W\s*(-?\d+)\s*\/\s*L\s*(-?\d+)/.exec(text)!;
  return { w: Number(m[1]), c: Number(m[2]) };
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const gen = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "voiToneViewsSynth.py"), DATA_DIR], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);

  const driver = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1"] });
  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept());
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [DATA_DIR]);
    check(imp.imported === 116 && imp.failed === 0, "合成データ 116 枚を取り込めた", imp);
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();
    await page.locator('[data-testid^="study-row-"]').first().click();
    const seriesRow = (name: string) => page.locator('[data-testid^="series-row-"]').filter({ hasText: `TONE-${name.toUpperCase()}-END` }).first();

    const only = process.env.ONLY?.split(",");
    const run = async (name: string, body: () => Promise<void>) => {
      if (only && !only.includes(name)) return;
      console.log(`\n[${name}]`);
      try {
        await body();
      } catch (e) {
        check(false, `${name}: 検査が最後まで動いた`, String((e as Error).stack ?? e));
      }
      for (const w of driver.app.windows()) if (w !== page) await w.close().catch(() => undefined);
    };
    const open2d = async (name: string): Promise<Page> => {
      await seriesRow(name === "lin" ? "sig" : "lin").click();
      await seriesRow(name).click();
      await page.waitForTimeout(800);
      const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
      await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
      await v.waitForTimeout(3_000);
      return v;
    };
    const fromViewMenu = async (v: Page, label: string | RegExp, hash: string): Promise<Page> => {
      const w = await driver.waitForNewPage(async () => {
        await v.getByTestId("viewer2d-menu-view").click();
        await v.getByTestId("viewer2d-dropdown").getByText(label).first().click();
      }, (url) => url.includes(hash), 60_000);
      await w.waitForTimeout(2_000);
      return w;
    };
    const shot = (v: Page, name: string) => v.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
    const want = (names: readonly (readonly [string, Fn, string | null])[]) => (BASELINE ? names.filter(([n]) => (NEGATIVES as readonly string[]).includes(n)) : names);
    const all: readonly (readonly [string, Fn, string | null])[] = [["lin", LIN, null], ["mr", LIN, null], ["pt", LIN, null], ...TONES];

    // ── Slicer ──
    await run("slicer", async () => {
      const g: Geometry[] = [];
      for (const [name, f, mark] of want(all)) {
        const v = await open2d(name);
        const s = await fromViewMenu(v, /^Slicer/, "slicer");
        await s.getByRole("button", { name: "再構成", exact: true }).waitFor({ state: "visible", timeout: 120_000 });
        await s.waitForTimeout(3_000);
        const read = async () => [await canvasRow(s, "canvas", 0), await canvasRow(s, "canvas", 1), await canvasRow(s, "canvas", 2)];
        const panels = await read();
        if ((NEGATIVES as readonly string[]).includes(name)) rows[`slicer:${name}`] = panels.flatMap((p) => p.row);
        if (name === "lin") g.push(fitGeometry(panels[0]!.row), fitGeometry(panels[1]!.row));
        if ((NEGATIVES as readonly string[]).includes(name)) {
          await s.getByRole("button", { name: "再構成", exact: true }).click();
          await s.waitForTimeout(8_000);
          rows[`slicerRecon:${name}`] = (await canvasRow(s, "canvas", 3)).row;
        }
        if (!BASELINE) {
          const badgeText = await badge(s, "slicer-voi-tone");
          check(badgeText === mark, `Slicer ${name}: 札`, badgeText);
          // 矢状面は 1 つの x の断面（値が一定）なので、中央の値だけを見る。NaN の画素は無い。
          const sag = (p: Row[]) => p[2]!.row[Math.floor(p[2]!.w / 2)]!;
          if (mark) {
            expectRow(panels[0]!.row, g[0]!, f, `Slicer ${name} 軸位`);
            expectRow(panels[1]!.row, g[1]!, f, `Slicer ${name} 冠状`);
            check(Math.abs(sag(panels) - f(128)) <= 6, `Slicer ${name} 矢状: 中央の明るさ`, { got: sag(panels), want: f(128) });
          }
          await shot(s, `slicer-${name}`);
          if (mark) {
            await s.getByRole("button", { name: "再構成", exact: true }).click();
            await s.waitForTimeout(8_000);
          }
          const reconMark = await badge(s, "slicer-recon-voi-tone");
          check(reconMark === mark, `Slicer ${name} 結果: 札`, reconMark);
          await shot(s, `slicer-${name}-recon`);
          if (mark) {
            // 結果は FOV 200 mm（値 27.5〜227.5）。画像の写っている範囲の両端から x と値の対応を決める。
            const recon = await canvasRow(s, "canvas", 3);
            const lit = recon.row.map((y, x) => (y > 0 ? x : -1)).filter((x) => x >= 0);
            const a = 200 / (lit[lit.length - 1]! - lit[0]! + 1);
            expectRow(recon.row, { a, b: 27.5 - a * lit[0]! }, f, `Slicer ${name} 結果`, 6, VALUES.filter((x) => x < 225));
          }
          if (mark) {
            await rightDrag(s, s.locator("canvas").first(), 30, 20);
            const after = await read();
            const { c, w } = windowOf((await s.getByTestId("slicer-wl").count()) ? (await s.getByTestId("slicer-wl").textContent())! : "W 0 / L 0");
            const mark2 = await badge(s, "slicer-voi-tone");
            if (name === "sig") {
              check(mark2 === "SIGMOID", "Slicer sig: 窓を変えても札", mark2);
              expectRow(after[0]!.row, g[0]!, sigmoid(c, w), "Slicer sig 窓の変更後");
            } else {
              check(mark2 === null, "Slicer lut: 窓を変えると札が消える", mark2);
              check(after[0]!.row.join() !== panels[0]!.row.join(), "Slicer lut: 窓を変えると明るさが変わる");
              // 線形になったので、明るさは右ほど一定の傾きで増える。
              const r = after[0]!.row.map((y) => y).filter((y) => y > 20 && y < 235);
              const steps = r.slice(1).map((y, i) => y - r[i]!);
              check(r.length > 20 && Math.max(...steps) - Math.min(...steps) <= 2, "Slicer lut: 窓の変更後は線形", { c, w, max: Math.max(...steps), min: Math.min(...steps) });
            }
            await shot(s, `slicer-${name}-dragged`);
          }
        }
        await s.close();
        await v.close();
      }
    });

    // ── Curved MPR ──
    await run("curved", async () => {
      let ref: Geometry = { a: 0, b: 0 };
      let unfolded: Geometry = { a: 0, b: 0 };
      for (const [name, f, mark] of want(all)) {
        const v = await open2d(name);
        const c = await fromViewMenu(v, /^Curved MPR/, "curvedmpr");
        await c.getByTestId("curvedmpr-point-count").waitFor({ state: "visible", timeout: 120_000 });
        await c.waitForTimeout(2_000);
        const canvas = c.locator("canvas").first();
        const read = () => canvasRow(c, "canvas", 0);
        const before = await read();
        if (name === "lin") ref = fitGeometry(before.row, -160, 240); // Curved MPR の CT の既定の窓は L40 / W400
        // 値 20 と 236 の位置（行の中ほど）に点を置く。
        const b = (await canvas.boundingBox())!;
        const scale = Math.min(b.width, b.height) / 256;
        for (const i of [20, 236]) {
          await c.mouse.dblclick(b.x + (b.width - 256 * scale) / 2 + i * scale, b.y + (b.height - 256 * scale) / 2 + 150 * scale);
          await c.waitForTimeout(500);
        }
        await c.waitForTimeout(2_000);
        const curve = await canvasRow(c, "canvas", 1);
        if ((NEGATIVES as readonly string[]).includes(name)) rows[`curved:${name}`] = [...before.row, ...curve.row];
        if (name === "lin") unfolded = fitGeometry(curve.row, -160, 240);
        if (!BASELINE) {
          const mt = await badge(c, "curvedmpr-voi-tone");
          check(mt === mark, `Curved MPR ${name}: 札`, mt);
          if (mark) {
            expectRow(before.row, ref, f, `Curved MPR ${name} 参照断面`);
            // 展開像は曲線の範囲（値 20〜236）。
            expectRow(curve.row, unfolded, f, `Curved MPR ${name} 展開像`, 5);
          }
          await shot(c, `curved-${name}`);
          if (mark) {
            await rightDrag(c, canvas, 30, 20);
            const { c: wc, w } = windowOf((await c.getByTestId("curvedmpr-wl").count()) ? (await c.getByTestId("curvedmpr-wl").textContent())! : "W 0 / L 0");
            const mt2 = await badge(c, "curvedmpr-voi-tone");
            const after = await read();
            if (name === "sig") {
              check(mt2 === "SIGMOID", "Curved MPR sig: 窓を変えても札", mt2);
              expectRow(after.row, ref, sigmoid(wc, w), "Curved MPR sig 窓の変更後 参照断面");
              expectRow((await canvasRow(c, "canvas", 1)).row, unfolded, sigmoid(wc, w), "Curved MPR sig 窓の変更後 展開像", 5);
            } else {
              check(mt2 === null, "Curved MPR lut: 窓を変えると札が消える", mt2);
              const r = after.row.filter((y) => y > 20 && y < 235);
              const steps = r.slice(1).map((y, i) => y - r[i]!).filter((d) => d >= -3);
              check(after.row.join() !== before.row.join() && r.length > 20 && Math.max(...steps) <= 4, "Curved MPR lut: 窓の変更後は線形", { max: Math.max(...steps) });
            }
            await shot(c, `curved-${name}-dragged`);
          }
        }
        await c.close();
        await v.close();
      }
    });

    // ── 仮想内視鏡の断面 ──
    await run("ve", async () => {
      const g: Geometry[] = [];
      for (const [name, f, mark] of want(all)) {
        const v = await open2d(name);
        const e = await fromViewMenu(v, /内視鏡|Virtual endoscopy/i, "virtualendo");
        await e.getByTestId("ve-mpr-axial").waitFor({ state: "visible", timeout: 120_000 });
        await e.waitForTimeout(5_000);
        const read = async () => [await canvasRow(e, '[data-testid="ve-mpr-axial"] canvas'), await canvasRow(e, '[data-testid="ve-mpr-coronal"] canvas', 0, 0.52)];
        const panes = await read();
        if ((NEGATIVES as readonly string[]).includes(name)) rows[`ve:${name}`] = panes.flatMap((p) => p.row);
        if (name === "lin") g.push(fitGeometry(panes[0]!.row), fitGeometry(panes[1]!.row));
        if (!BASELINE) {
          const mt = await badge(e, "ve-voi-tone");
          check(mt === mark, `仮想内視鏡 ${name}: 札`, mt);
          if (mark) {
            expectRow(panes[0]!.row, g[0]!, f, `仮想内視鏡 ${name} 軸位`);
            expectRow(panes[1]!.row, g[1]!, f, `仮想内視鏡 ${name} 冠状`);
          }
          await shot(e, `ve-${name}`);
          if (mark) {
            await rightDrag(e, e.getByTestId("ve-mpr-axial"), 40, 20);
            const { c, w } = windowOf((await e.getByTestId("ve-wl").textContent())!);
            const after = await read();
            const mt2 = await badge(e, "ve-voi-tone");
            if (name === "sig") {
              check(mt2 === "SIGMOID", "仮想内視鏡 sig: 窓を変えても札", mt2);
              expectRow(after[0]!.row, g[0]!, sigmoid(c, w), "仮想内視鏡 sig 窓の変更後");
            } else {
              check(mt2 === null, "仮想内視鏡 lut: 窓を変えると札が消える", mt2);
              expectRow(after[0]!.row, g[0]!, linear(c - w / 2, c + w / 2), "仮想内視鏡 lut 窓の変更後は線形", 5);
            }
            await shot(e, `ve-${name}-dragged`);
            await e.getByTestId("ve-reset-view").click();
            await e.waitForTimeout(1_000);
            check((await badge(e, "ve-voi-tone")) === mark, `仮想内視鏡 ${name}: リセットで札が戻る`);
            expectRow((await read())[0]!.row, g[0]!, f, `仮想内視鏡 ${name} リセット後`);
          }
        }
        await e.close();
        await v.close();
      }
    });

    // ── Fusion の前景 ──
    await run("fusion", async () => {
      for (const [name, f, mark] of want([["mr", LIN, null], ["pt", LIN, null], ...TONES])) {
        const v = await open2d("lin");
        const tile = v.getByTestId("series-viewer-root").first();
        const box = (await tile.boundingBox())!;
        await v.getByText(`TONE-${name.toUpperCase()}-END`).first().dragTo(tile, { targetPosition: { x: box.width / 2, y: box.height / 2 } });
        await v.waitForTimeout(5_000);
        if ((await v.getByTestId("fusion-blend").count()) === 0) {
          await v.getByTestId("series-controls-toggle").first().click();
          await v.waitForTimeout(1_500);
        }
        check((await v.getByTestId("fusion-blend").count()) > 0, `Fusion ${name}: 前景を重ねた`);
        // 前景の canvas は背景の画素格子（256×256）。
        const read = () => v.evaluate(() => {
          const c = Array.from(document.querySelectorAll("canvas")).find((x) => x.width === 256 && x.height === 256)!;
          const d = c.getContext("2d")!.getImageData(0, 100, 256, 1).data;
          return { row: Array.from({ length: 256 }, (_, x) => d[x * 4]!), alpha: Array.from({ length: 256 }, (_, x) => d[x * 4 + 3]!) };
        });
        const fg = await read();
        if (name === "mr" || name === "pt") rows[`fusion:${name}`] = [...fg.row, ...fg.alpha];
        if (!BASELINE) {
          const mt = await badge(v, "fusion-voi-tone");
          check(mt === mark, `Fusion ${name}: 札`, mt);
          if (mark) {
            const xs = [70, 100, 115, 140, 170, 200, 230];
            const max = Math.max(...xs.map((x) => Math.abs(fg.row[x]! - f(x))));
            check(max <= 1, `Fusion ${name}: 前景の明るさが式・表と一致（最大差 ${max.toFixed(2)}）`, xs.map((x) => fg.row[x]));
            // 透明にするかは線形の値（sig は窓の下端 64 以下、lut は表の区間の下端 0）。
            const edge = name === "sig" ? 60 : 0;
            check(fg.alpha[edge] === 0 && fg.alpha[edge + 10] === 255, `Fusion ${name}: 透明にする範囲は線形の値`, { at: edge, a: [fg.alpha[edge], fg.alpha[edge + 10]] });
          }
          await shot(v, `fusion-${name}`);
          if (mark) {
            const wl = v.locator('input[title="WL"]');
            await wl.fill("100");
            await wl.press("Enter");
            await v.waitForTimeout(1_500);
            const after = await read();
            const ww = Number(await v.locator('input[title="WW"]').inputValue());
            const mt2 = await badge(v, "fusion-voi-tone");
            const expected = name === "sig" ? sigmoid(100, ww) : linear(100 - ww / 2, 100 + ww / 2);
            const xs = [70, 100, 115, 140, 170, 200, 230];
            const max = Math.max(...xs.map((x) => Math.abs(after.row[x]! - expected(x))));
            check(name === "sig" ? mt2 === "SIGMOID" : mt2 === null, `Fusion ${name}: 窓を変えた後の札`, mt2);
            check(max <= 1, `Fusion ${name}: 窓を変えた後の明るさ（最大差 ${max.toFixed(2)}・WW ${ww}）`, xs.map((x) => after.row[x]));
            await shot(v, `fusion-${name}-changed`);
          }
        }
        await v.close();
      }
    });

    // ── シリーズ一覧の小さい画像 ──
    await run("thumb", async () => {
      const v = await open2d("lin");
      await v.getByTestId("series-thumb").first().waitFor({ state: "visible", timeout: 30_000 });
      await v.waitForTimeout(5_000);
      const thumbs = await v.getByTestId("series-thumb").evaluateAll((els) => els.map((el) => {
        let p: Element | null = el;
        while (p && !/TONE-[A-Z]+-END/.test(p.textContent ?? "")) p = p.parentElement;
        const names = (p?.textContent ?? "").match(/TONE-[A-Z]+-END/g) ?? [];
        const c = el.querySelector("canvas") ?? (el as unknown as HTMLCanvasElement);
        const d = c.getContext("2d")!.getImageData(0, Math.floor(c.height / 2), c.width, 1).data;
        return { name: names.length === 1 ? names[0]!.slice(5, -4).toLowerCase() : "?", row: Array.from({ length: c.width }, (_, x) => d[x * 4]!) };
      }));
      console.log("  thumbs", thumbs.map((t) => `${t.name}:${t.row.length}`).join(" "));
      for (const [name, f] of want(all)) {
        const t = thumbs.find((x) => x.name === name);
        check(!!t, `一覧 ${name}: 小さい画像がある`);
        if (!t) continue;
        if ((NEGATIVES as readonly string[]).includes(name)) rows[`thumb:${name}`] = t.row;
        if (!BASELINE) {
          const xs = [0.2, 0.35, 0.45, 0.55, 0.7, 0.85].map((r) => Math.floor(r * t.row.length));
          const max = Math.max(...xs.map((x) => Math.abs(t.row[x]! - f(((x + 0.5) * 256) / t.row.length - 0.5))));
          check(max <= 8, `一覧 ${name}: 明るさが式・表と一致（最大差 ${max.toFixed(1)}）`, xs.map((x) => t.row[x]));
        }
      }
      await shot(v, "thumb");
      await v.close();
    });

    // ── レポートのキー画像 ──
    await run("report", async () => {
      const registered = want(all);
      for (const [name] of registered) {
        const v = await open2d(name);
        await v.getByTestId("viewer2d-menu-image").click();
        await v.getByTestId("viewer2d-image-keyimage-toggle").click();
        await v.waitForTimeout(2_500);
        await v.close();
      }
      const v = await open2d("lin");
      await v.getByTestId("viewer2d-menu-tools").click();
      await v.getByRole("button", { name: /^(レポート|Report)$/ }).first().click({ timeout: 8_000 });
      await v.getByTestId("report-close").waitFor({ state: "visible", timeout: 30_000 });
      await v.waitForTimeout(5_000);
      const found = await v.evaluate(() => Array.from(document.querySelectorAll<HTMLCanvasElement>("div[title] > canvas")).filter((c) => /^[0-9.]+$/.test(c.parentElement!.title)).map((c) => {
        const d = c.getContext("2d")!.getImageData(0, Math.floor(c.height / 2), c.width, 1).data;
        return { size: `${c.width}x${c.height} css ${c.getBoundingClientRect().width}x${c.getBoundingClientRect().height}`, row: Array.from({ length: c.width }, (_, x) => d[x * 4]!) };
      }));
      console.log("  canvas", found.map((c) => c.size).join(" / "));
      const thumbs = found.map((c) => c.row);
      check(thumbs.length === registered.length, `レポート: キー画像が ${registered.length} 枚`, thumbs.length);
      registered.forEach(([name, f], i) => {
        const row = thumbs[i];
        if (!row) return;
        if ((NEGATIVES as readonly string[]).includes(name)) rows[`report:${name}`] = row;
        if (!BASELINE) {
          const xs = [0.2, 0.35, 0.45, 0.55, 0.7, 0.85].map((r) => Math.floor(r * row.length));
          const max = Math.max(...xs.map((x) => Math.abs(row[x]! - f(((x + 0.5) * 256) / row.length - 0.5))));
          check(max <= 6, `レポート ${name}: 明るさが式・表と一致（最大差 ${max.toFixed(1)}）`, xs.map((x) => row[x]));
        }
      });
      await shot(v, "report");
      await v.close();
    });

    // ── 4D の一覧 ──
    await run("fourd", async () => {
      for (const [name, f, mark] of want([["lin", LIN, null], ...TONES])) {
        const v = await open2d(`fd${name}`);
        const toggle = v.getByTestId("fourd-toggle");
        if ((await toggle.count()) === 0) await v.getByTestId("series-controls-toggle").first().click();
        await toggle.first().click();
        await v.getByTestId("fourd-navigator").waitFor({ state: "visible", timeout: 20_000 });
        await v.waitForTimeout(4_000);
        const read = () => canvasRow(v, '[data-testid="fourd-cell"] canvas', 0);
        const cell = await read();
        if (name === "lin") rows["fourd:lin"] = cell.row;
        const check4d = (row: number[], fn: Fn, label: string) => {
          const xs = [0.2, 0.35, 0.45, 0.55, 0.7, 0.85].map((r) => Math.floor(r * row.length));
          const max = Math.max(...xs.map((x) => Math.abs(row[x]! - fn(((x + 0.5) * 256) / row.length - 0.5))));
          check(max <= 8, `${label}（最大差 ${max.toFixed(1)}）`, xs.map((x) => row[x]));
        };
        if (!BASELINE) {
          const mt = await badge(v, "fourd-voi-tone");
          check(mt === mark, `4D ${name}: 札`, mt);
          check4d(cell.row, f, `4D ${name}: 明るさが式・表と一致`);
          await shot(v, `fourd-${name}`);
          if (mark) {
            await v.getByTestId("fourd-wl").fill("100");
            await v.waitForTimeout(1_500);
            const c = Number(await v.getByTestId("fourd-wl").inputValue());
            const w = Number(await v.getByTestId("fourd-ww").inputValue());
            const mt2 = await badge(v, "fourd-voi-tone");
            check(name === "sig" ? mt2 === "SIGMOID" : mt2 === null, `4D ${name}: 窓を変えた後の札`, mt2);
            check4d((await read()).row, name === "sig" ? sigmoid(c, w) : linear(c - w / 2, c + w / 2), `4D ${name}: 窓を変えた後の明るさ（L ${c} / W ${w}）`);
            await shot(v, `fourd-${name}-changed`);
          }
        }
        await v.close();
      }
    });

    // ── ThickSlab ──
    await run("slab", async () => {
      let g: Geometry = { a: 0, b: 0 };
      for (const [name, f, mark] of want(all)) {
        const v = await open2d(name);
        const host = '[data-testid="series-viewer-root"] canvas';
        if (name === "lin") g = fitGeometry((await canvasRow(v, host)).row);
        await v.getByTestId("viewer2d-menu-view").click();
        await v.getByTestId("viewer2d-dropdown").getByTestId("menu-slab-mip").first().hover();
        await v.getByTestId("menu-slab-avg").click();
        await v.waitForTimeout(3_000);
        const r = await canvasRow(v, host);
        if ((NEGATIVES as readonly string[]).includes(name)) rows[`slab:${name}`] = r.row;
        if (!BASELINE) {
          const mt = await badge(v, "status-voi-tone");
          check(mt === mark, `ThickSlab ${name}: 札`, mt);
          expectRow(r.row, g, f, `ThickSlab ${name}`);
          const id = (await v.evaluate("window.__graphyDebug.getImagePixelRange()[0]")) as { imageId?: string };
          await shot(v, `slab-${name}`);
          console.log("  ", JSON.stringify(id).slice(0, 160));
        }
        await v.close();
      }
    });

    // ── MPR の 3D パネル（窓を変えた後に開き、「既定」に戻すと階調が当たる） ──
    await run("mpr3d", async () => {
      if (BASELINE) return;
      for (const name of ["lut", "sig", "lin"]) {
        await seriesRow(name === "lin" ? "sig" : "lin").click();
        await seriesRow(name).click();
        await page.waitForTimeout(800);
        const openMpr = async () => {
          const m = await driver.waitForNewPage(() => page.locator('button[title="MPR Viewer"]').click(), (url) => url.includes("mpr"));
          await m.getByTestId("mpr-3d-toggle").waitFor({ state: "visible", timeout: 120_000 });
          await m.waitForTimeout(5_000);
          return m;
        };
        const panel = async (m: Page, label: string) => {
          await m.waitForTimeout(3_000);
          await m.getByTestId("mpr-3d-view").screenshot({ path: path.join(OUT_DIR, `mpr3d-${name}-${label}.png`) });
          return m.getByTestId("mpr-3d-view").screenshot();
        };
        // 明るさの平均の差（2 枚の画面の一部どうし）。
        const diff = (m: Page, a: Buffer, b: Buffer) => m.evaluate<number>(`(async () => {
          const load = async (s) => {
            const img = new Image();
            img.src = "data:image/png;base64," + s;
            await img.decode();
            const c = document.createElement("canvas");
            c.width = img.width;
            c.height = img.height;
            const ctx = c.getContext("2d");
            ctx.drawImage(img, 0, 0);
            return ctx.getImageData(0, 0, c.width, c.height).data;
          };
          const p = await load("${a.toString("base64")}");
          const q = await load("${b.toString("base64")}");
          let sum = 0;
          for (let i = 0; i < p.length; i += 4) sum += Math.abs(p[i] - q[i]);
          return sum / (p.length / 4);
        })()`);
        const m = await openMpr();
        await m.getByTestId("mpr-3d-toggle").click();
        const fresh = await panel(m, "fresh");
        await m.getByTestId("mpr-3d-toggle").click();
        await rightDrag(m, m.locator("canvas").first(), 90, 70);
        await m.getByTestId("mpr-3d-toggle").click();
        const changed = await panel(m, "changed");
        await m.getByTestId("mpr-wl-preset").selectOption("default");
        const back = await panel(m, "default");
        const d1 = await diff(m, fresh, changed);
        const d2 = await diff(m, fresh, back);
        check(d1 > 0.5 && d2 < 0.2, `MPR 3D パネル ${name}: 窓を変えた後に開いても、「既定」で最初と同じ色に戻る（差 変更中 ${d1.toFixed(2)} / 戻した後 ${d2.toFixed(2)}）`);
        await m.close();
      }
    });

    fs.writeFileSync(path.join(OUT_DIR, "rows.json"), JSON.stringify(rows));
    if (process.env.COMPARE) {
      console.log("\n[compare] 線形の画像は変更前と同じ明るさ");
      const base = JSON.parse(fs.readFileSync(process.env.COMPARE, "utf8")) as Record<string, number[]>;
      for (const [key, value] of Object.entries(rows)) {
        const old = base[key];
        const max = old && old.length === value.length ? Math.max(...value.map((y, i) => Math.abs(y - old[i]!))) : null;
        check(max === 0, `${key}: 変更前と同じ（${value.length} 画素・最大差 ${max}）`, { kinds: new Set(value).size });
        check(new Set(value).size > 10, `${key}: 比べた行に画像が写っている（明るさの種類 ${new Set(value).size}）`);
      }
    }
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
