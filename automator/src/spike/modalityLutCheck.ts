/*
 * Modality LUT Sequence の確認（実アプリ＋合成 DICOM）。
 *   - 表を持つ画像は、カーソルの値・ROI の平均・単位・窓・画面の明るさ・MPR の値が表の出力値になる。
 *   - 当てない画像（XA・Rescale もある・表のデータが無い）は、画素を変えず理由を出す。
 *   - NIfTI の書き出しは理由つきで断る。
 *   - 8 bit で負の切片の CT は、MPR の値が回り込まない。
 *   - 対照（表の無い複製・XA・普通の CT）は、変更前の版で記録した値と同じ。
 *
 * 実行:  cd automator && npx tsx src/spike/modalityLutCheck.ts
 *   変更前の版の記録: ML_RECORD=/path/baseline.json（対照だけを開いて値を書き出す）
 *   比較:             ML_BASELINE=/path/baseline.json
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "modality-lut");
const DATA_DIR = path.join(OUT_DIR, "dicom");
const RECORD = process.env.ML_RECORD;
const BASELINE = process.env.ML_BASELINE;
const { check, summary } = createChecker();

interface Sample {
  xy: [number, number];
  value: string;
}

interface State {
  wl: string;
  range: { lower: number; upper: number };
  pixels: { min: number; max: number; ctor: string };
  samples: Sample[];
  lum: number;
}

/** 画面の中の一番大きい canvas の、中央の輝度。 */
const CENTER_LUM = `(() => {
  const c = [...document.querySelectorAll('[data-testid="series-viewer-root"] canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const off = document.createElement("canvas");
  off.width = c.width; off.height = c.height;
  const ctx = off.getContext("2d");
  ctx.drawImage(c, 0, 0);
  return ctx.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data[0];
})()`;

async function canvasBox(v: Page) {
  return (await v.getByTestId("series-viewer-root").first().locator("canvas").first().boundingBox())!;
}

async function sampleAt(v: Page, dx: number, dy: number): Promise<Sample> {
  const b = await canvasBox(v);
  await v.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy);
  await v.waitForTimeout(400);
  const xy = ((await v.getByTestId("status-xy").first().textContent()) ?? "").match(/-?\d+(\.\d+)?/g)!.slice(-2).map(Number) as [number, number];
  const raw = ((await v.getByTestId("status-value").first().textContent()) ?? "").trim();
  return { xy, value: raw.replace(/^(値|Value)\s*/, "") };
}

async function state(v: Page): Promise<State> {
  const info = (await v.evaluate(`window.__graphyDebug.getImagePixelRange()[0]`)) as { min: number; max: number; voiRange: State["range"]; pixels: { ctor: string } };
  const h = (await canvasBox(v)).height;
  // 中央の四角の中・左の勾配・右の勾配（画像の高さは canvas の高さに収まる）
  const samples = [await sampleAt(v, 0, 0), await sampleAt(v, -h * 0.4, 0), await sampleAt(v, h * 0.3, h * 0.35)];
  await v.mouse.move(2, 2);
  return {
    wl: ((await v.getByTestId("status-wl").first().textContent()) ?? "").replace(/^W\/L\s*/, "").trim(),
    range: info.voiRange,
    pixels: { min: info.min, max: info.max, ctor: info.pixels.ctor },
    samples,
    lum: (await v.evaluate(CENTER_LUM)) as number,
  };
}

/** 画素の位置の格納値（合成データの勾配と四角）。 */
function stored(col: number, row: number, n = 256): number {
  if (col >= n / 4 && col < (n * 3) / 4 && row >= n / 4 && row < (n * 3) / 4) return 600;
  if (col >= n / 16 && col < n / 8 && row >= n / 16 && row < n / 8) return 1200;
  return col * 5;
}

const table = (s: number) => Math.max(0, Math.min(999, s - 100)) * 40;

/** カーソルの値が、格納値に `f` を当てた値か（画素の境目の丸めは両側を許す）。 */
function sampleMatches(s: Sample, f: (stored: number) => number, unit: string, sto = stored): boolean {
  const num = Number(s.value.split(" ")[0].replace(/,/g, ""));
  const u = s.value.split(" ").slice(1).join(" ");
  const around = (a: number) => [Math.floor(a), Math.round(a), Math.ceil(a)];
  return u === unit && around(s.xy[0]).some((c) => around(s.xy[1]).some((r) => Math.abs(f(sto(c, r)) - num) < 0.5));
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const gen = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "modalityLutSynth.py"), DATA_DIR], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);
  const uids = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "uids.json"), "utf8")) as Record<string, { study: string; series: string }>;

  const baseline = BASELINE ? (JSON.parse(fs.readFileSync(BASELINE, "utf8")) as Record<string, State>) : null;
  const recorded: Record<string, State> = {};
  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept());
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [DATA_DIR]);
    check(imp.imported === 44 && imp.failed === 0, "合成データ 44 枚を取り込めた", imp);
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();
    await page.locator('[data-testid^="study-row-"]').first().click();
    const row = (name: string) => page.locator('[data-testid^="series-row-"]').filter({ hasText: `ML-${name.toUpperCase()}-END` }).first();
    const select = async (name: string) => {
      await row(name === "lut" ? "plain" : "lut").click();
      await row(name).click();
      await page.waitForTimeout(800);
    };
    const open = async (name: string): Promise<Page> => {
      await select(name);
      const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
      await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
      await v.waitForTimeout(3_500);
      return v;
    };
    const only = process.env.ONLY?.split(",");
    const run = async (name: string, body: (v: Page) => Promise<void>) => {
      if (only && !only.includes(name)) return;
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
    const shot = (v: Page, name: string) => v.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
    const badge = async (v: Page): Promise<string | null> => {
      const b = v.getByTestId("status-modality-lut");
      return (await b.count()) ? await b.first().getAttribute("data-reason") : null;
    };

    // 対照: 変更前の版と同じ
    const controls: Record<string, string | null> = { plain: null, xa: "xa", ct: null };
    for (const [name, reason] of Object.entries(controls)) {
      await run(name, async (v) => {
        const s = await state(v);
        await shot(v, name);
        recorded[name] = s;
        if (RECORD) return;
        check(s.samples[0].value !== "—" && s.lum > 0, `${name}: 値と画像が出ている`, s);
        check((await badge(v)) === reason, `${name}: 理由の表示 = ${reason}`, await badge(v));
        if (baseline) check(JSON.stringify(s) === JSON.stringify(baseline[name]), `${name}: 変更前の版と同じ（窓・画素・カーソルの値・輝度）`, { now: s, before: baseline[name] });
      });
    }

    if (!RECORD) {
      await run("lut", async (v) => {
        const s = await state(v);
        await shot(v, "lut-1");
        check(s.pixels.min === 0 && s.pixels.max === 39960 && s.pixels.ctor === "Uint16Array", "lut: 画素が表の出力値", s.pixels);
        check(s.samples[0].value === "20000 OD×1000", "lut: 中央の値と単位", s.samples[0]);
        check(s.samples.every((p) => sampleMatches(p, table, "OD×1000")), "lut: 3 点の値が表の出力", s.samples);
        check(s.wl === "20000/40000" && Math.abs(s.range.lower) <= 1 && Math.abs(s.range.upper - 40000) <= 1, "lut: DICOM の窓（出力の値の空間）", [s.wl, s.range]);
        check(Math.abs(s.lum - 127) <= 3, "lut: 中央の輝度が窓の中央", s.lum);
        check((await badge(v)) === null, "lut: 当てた画像に理由の印は出ない");

        const b = await canvasBox(v);
        const c = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
        await v.keyboard.press("r");
        await v.mouse.move(c.x - 40, c.y - 30);
        await v.mouse.down();
        await v.mouse.move(c.x + 40, c.y + 30, { steps: 6 });
        await v.mouse.up();
        await v.waitForTimeout(1500);
        const lines = (await v.evaluate(`[...document.querySelectorAll('[data-testid="series-viewer-root"] svg text')].flatMap((t) => { const s = [...t.querySelectorAll("tspan")]; return (s.length ? s : [t]).map((x) => x.textContent.trim()); }).filter(Boolean)`)) as string[];
        await shot(v, "lut-2-roi");
        const text = lines.join(" | ").replace(/,/g, "");
        check(/平均: 20000(\.0+)? ± 0(\.0+)? OD×1000/.test(text), "lut: ROI の平均が表の出力値と単位", lines);

        await v.getByTestId("viewer-info-toggle").first().click();
        await v.waitForTimeout(500);
        await shot(v, "lut-3-info");
        check((await v.getByText("表を適用（単位: OD×1000）").count()) === 1, "lut: 画像情報に適用と単位が出る");
      });

      await run("nowin", async (v) => {
        const s = await state(v);
        await shot(v, "nowin");
        check(Math.abs(s.range.lower) <= 1 && Math.abs(s.range.upper - 39960) <= 2, "nowin: 窓は出力値の最小から最大", s.range);
        check(Math.abs(s.lum - 127) <= 3, "nowin: 中央の輝度", s.lum);
      });

      for (const [name, reason, expected, unit] of [
        ["both", "rescale", (s: number) => 2 * s + 10, ""],
        ["nodata", "noData", (s: number) => s, ""],
      ] as const) {
        await run(name, async (v) => {
          const s = await state(v);
          await shot(v, name);
          check((await badge(v)) === reason, `${name}: 理由の表示 = ${reason}`, await badge(v));
          check(s.samples.every((p) => sampleMatches(p, expected, unit)), `${name}: 値は表を当てない値`, s.samples);
          await v.getByTestId("viewer-info-toggle").first().click();
          await v.waitForTimeout(500);
          await shot(v, `${name}-info`);
          check((await v.getByTestId("info-modality-lut-reason").count()) === 1, `${name}: 画像情報にも理由が出る`);
        });
      }

      await run("signed", async (v) => {
        const s = await state(v);
        await shot(v, "signed");
        const f = (x: number) => Math.max(0, Math.min(999, x + 500)) * 40;
        check(s.samples.every((p) => sampleMatches(p, f, "", (c, r) => stored(c, r) - 640)), "signed: 開始値が負の表", s.samples);
      });

      await run("lut8", async (v) => {
        const s = await state(v);
        await shot(v, "lut8");
        const sto = (c: number, r: number) => Math.min(Math.floor(stored(c, r) / 5), 255);
        check(s.samples.every((p) => sampleMatches(p, (x) => 255 - x, "", sto)), "lut8: 8 bit の表", s.samples);
      });

      // ── MPR ──
      const mprValue = async (mpr: Page, world: number[], nth: number): Promise<string> => {
        const ids = ["mpr-axial", "mpr-sagittal", "mpr-coronal"];
        const at = ((await mpr.evaluate(`window.__graphyDebug.mprWorldToCanvasForTest(${JSON.stringify(world)})`)) as Record<string, number[]>)[ids[nth]];
        const b = (await mpr.getByTestId("mpr-viewport").nth(nth).boundingBox())!;
        await mpr.mouse.move(b.x + at[0], b.y + at[1]);
        await mpr.waitForTimeout(400);
        return (await mpr.evaluate(`(() => { const k = [...document.querySelectorAll("b")].find((b) => b.textContent === "値"); return k ? k.parentElement.textContent.replace(/^値\\s*/, "").replace(/,/g, "") : ""; })()`)) as string;
      };
      const withMpr = async (name: string, body: (mpr: Page) => Promise<void>) => {
        if (only && !only.includes(`mpr-${name}`)) return;
        console.log(`\n[mpr-${name}]`);
        let mpr: Page | null = null;
        try {
          await select(name);
          mpr = await driver.waitForNewPage(() => page.locator('button[title="MPR Viewer"]').click(), (url) => url.includes("mpr"));
          await mpr.getByTestId("mpr-3d-toggle").waitFor({ state: "visible", timeout: 120_000 });
          await mpr.waitForTimeout(4_000);
          await shot(mpr, `mpr-${name}`);
          await body(mpr);
        } catch (e) {
          check(false, `mpr-${name}: 検査が最後まで動いた`, String(e));
        } finally {
          await mpr?.close().catch(() => undefined);
        }
      };

      await withMpr("vol", async (mpr) => {
        const center = await mprValue(mpr, [0, 0, 16], 2);
        check(center === "20000", "MPR: 中央の値が表の出力値", center);
        const left = await mprValue(mpr, [-44, 0, 4], 2); // 列 20 → 格納値 100 → 出力 0、隣の列なら 200
        const right = await mprValue(mpr, [40, 0, 4], 2); // 列 104 → 格納値 520 → 出力 16800
        check(Number(left) <= 200 && Math.abs(Number(right) - 16800) <= 200, "MPR: 勾配の値が表の出力値", [left, right]);
      });

      await withMpr("neg8", async (mpr) => {
        const zero = await mprValue(mpr, [-44, 0, 8], 2);
        const center = await mprValue(mpr, [8, 0, 8], 2);
        const first = await mprValue(mpr, [-44, 0, 0], 2);
        check(zero === "-100", "8 bit・切片 −100: MPR の負の値が回り込まない", zero);
        check(center === "100" && first === "50", "8 bit・切片 −100: MPR の正の値", [center, first]);
      });

      for (const [name, expected] of [["lut", 422], ["plain", 200], ["both", 200]] as const) {
        const res = await fetch(`http://127.0.0.1:${driver.ports.http}/api/nifti/export`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ studyUid: uids[name].study, seriesUid: uids[name].series }) });
        const body = res.ok ? `${(await res.arrayBuffer()).byteLength} byte` : await res.text();
        check(res.status === expected && (expected === 200 || body.includes("npz-modality-lut")), `NIfTI の書き出し ${name}: ${expected}`, [res.status, body]);
      }
    }
  } finally {
    await driver.stop();
  }
  if (RECORD) fs.writeFileSync(RECORD, JSON.stringify(recorded, null, 1));
  process.exitCode = summary() ? 1 : 0;
}

void main();
