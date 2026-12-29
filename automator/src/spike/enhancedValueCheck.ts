/*
 * 値の変換（Rescale）と窓が機能グループにある Enhanced 画像の確認（実アプリ＋合成 DICOM）。
 *   - 2D: 各フレームの画素値・カーソルの値・単位・DICOM の窓が真値と一致する。根にもある画像は根を使う。
 *   - 一覧情報（series layout の pixelFormat）と MPR の値。
 *   - 対照の普通の CT は、NIfTI（npz と同じ組み立て）の画素と画面が変更前の版と同じ。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=python npx tsx src/spike/enhancedValueCheck.ts
 *   変更前の版の記録: EV_RECORD=/path/baseline.json
 *   比較:             EV_BASELINE=/path/baseline.json
 *   一部だけ:         ONLY=shared,mr
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", process.env.EV_OUT ?? "enhanced-value");
const DATA_DIR = path.join(OUT_DIR, "dicom");
const RECORD = process.env.EV_RECORD;
const BASELINE = process.env.EV_BASELINE;
const { check, summary } = createChecker();

interface Truth {
  series: string;
  study: string;
  frames: { center: number; background: number; window: [number, number]; unit: string }[];
  sops: string[];
}

interface FrameState {
  z: number;
  value: string;
  wl: string;
  min: number;
  max: number;
  voiWindow: [number, number] | null;
}

async function canvasBox(v: Page) {
  return (await v.getByTestId("series-viewer-root").first().locator("canvas").first().boundingBox())!;
}

/** 表示中の画像が、並びの何番目か（真値の添字）。 */
function zOf(imageId: string, t: Truth): number {
  const frame = /[?&]frame=(\d+)/.exec(imageId);
  if (frame) return Number(frame[1]) - 1;
  const sop = t.sops.findIndex((s) => imageId.includes(s));
  return sop;
}

async function frameState(v: Page, t: Truth): Promise<FrameState> {
  const b = await canvasBox(v);
  await v.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await v.waitForTimeout(500);
  const value = ((await v.getByTestId("status-value").first().textContent()) ?? "").trim().replace(/^(値|Value)\s*/, "");
  const wl = ((await v.getByTestId("status-wl").first().textContent()) ?? "").replace(/^W\/L\s*/, "").trim();
  const info = (await v.evaluate(`window.__graphyDebug.getImagePixelRange()[0]`)) as {
    imageId: string;
    min: number;
    max: number;
    voiLutModule: { windowCenter?: number[]; windowWidth?: number[] } | null;
  };
  const c = info.voiLutModule?.windowCenter?.[0];
  const w = info.voiLutModule?.windowWidth?.[0];
  // 対照（普通の CT）は URL から番号が引けないので -1（呼び出し側は送った順で読む）
  return { z: zOf(info.imageId, t), value, wl, min: info.min, max: info.max, voiWindow: c === undefined || w === undefined ? null : [c, w] };
}

const num = (s: string) => Number(s.split(" ")[0].replace(/,/g, ""));
const unitOf = (s: string) => s.split(" ").slice(1).join(" ");

/** NIfTI（.nii.gz・float32）の画素の SHA-256 と、最小・最大。ヘッダの UID などの説明は含めない。 */
function niftiDigest(gz: Buffer): { sha: string; min: number; max: number; voxels: number } {
  const raw = gunzipSync(gz);
  const off = Math.round(raw.readFloatLE(108));
  const data = raw.subarray(off);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i + 4 <= data.length; i += 4) {
    const x = data.readFloatLE(i);
    if (x < min) min = x;
    if (x > max) max = x;
  }
  return { sha: crypto.createHash("sha256").update(data).digest("hex"), min, max, voxels: data.length / 4 };
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const gen = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "enhancedValueSynth.py"), DATA_DIR], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);
  const truth = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "truth.json"), "utf8")) as Record<string, Truth>;
  const baseline = BASELINE ? (JSON.parse(fs.readFileSync(BASELINE, "utf8")) as Record<string, unknown>) : null;
  const recorded: Record<string, unknown> = {};

  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept());
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [DATA_DIR]);
    check(imp.imported === 5 + 4 + 4 && imp.failed === 0, "合成データ 13 ファイルを取り込めた", imp);
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    const openList = async () => {
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
      await dismissStartupDialogs(page);
      await page.getByTestId("search-allperiod-chip").click();
      await page.getByTestId("search-submit-button").click();
      await page.locator('[data-testid^="study-row-"]').first().click();
    };
    await openList();
    const row = (name: string) => page.locator('[data-testid^="series-row-"]').filter({ hasText: `EV-${name.toUpperCase()}-END` }).first();
    const select = async (name: string) => {
      await row(name === "plain" ? "shared" : "plain").click();
      await row(name).click();
      await page.waitForTimeout(800);
    };
    const only = process.env.ONLY?.split(",");

    for (const name of ["shared", "perframe", "both", "single", "mr", "mixed", "plain"]) {
      if (only && !only.includes(name)) continue;
      console.log(`\n[${name}]`);
      const t = truth[name];
      let v: Page | null = null;
      try {
        const layout = (await (await fetch(`http://127.0.0.1:${driver.ports.http}/api/studies/${t.study}/series/${t.series}/layout`)).json()) as {
          pixelFormat: { rescaleSlope: number; rescaleIntercept: number } | null;
        };
        console.log("  一覧情報 pixelFormat:", JSON.stringify(layout.pixelFormat));
        const want = { shared: [1, -1024], perframe: [0.5, -500], both: [1, -1000], single: [1, -1024], mr: [2.5, 0.25], mixed: [1, 0], plain: [1, -1024] }[name]!;
        check(
          layout.pixelFormat?.rescaleSlope === want[0] && layout.pixelFormat?.rescaleIntercept === want[1],
          `${name}: 一覧情報の傾き・切片 = ${want.join(" / ")}`,
          layout.pixelFormat,
        );

        await openList();
        await select(name);
        v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
        await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
        await v.waitForTimeout(3_500);
        const b = await canvasBox(v);
        await v.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        for (let i = 0; i < 6; i++) {
          await v.mouse.wheel(0, -120);
          await v.waitForTimeout(250);
        }
        await v.waitForTimeout(800);
        // 統計: 1 枚目の中央の四角の中に矩形 ROI を描き、平均と単位を読む
        await v.keyboard.press("r");
        await v.mouse.move(b.x + b.width / 2 - 30, b.y + b.height / 2 - 30);
        await v.mouse.down();
        await v.mouse.move(b.x + b.width / 2 + 30, b.y + b.height / 2 + 30, { steps: 6 });
        await v.mouse.up();
        await v.waitForTimeout(1_500);
        const roiText = ((await v.evaluate(`[...document.querySelectorAll('[data-testid="series-viewer-root"] svg text')].flatMap((t) => { const s = [...t.querySelectorAll("tspan")]; return (s.length ? s : [t]).map((x) => x.textContent.trim()); }).filter(Boolean)`)) as string[]).join(" | ").replace(/,/g, "");
        await v.screenshot({ path: path.join(OUT_DIR, `${name}-roi.png`) });
        const mean = /平均: (-?[\d.]+)/.exec(roiText)?.[1];
        console.log("  ROI:", roiText);
        recorded[`${name}-roi`] = mean;
        const states: FrameState[] = [];
        for (let i = 0; i < t.frames.length; i++) {
          const s = await frameState(v, t);
          states.push(s);
          await v.screenshot({ path: path.join(OUT_DIR, `${name}-${i + 1}.png`) });
          await v.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
          await v.mouse.wheel(0, 120);
          await v.waitForTimeout(1_200);
        }
        for (const s of states) console.log("  画面:", JSON.stringify(s));
        recorded[`${name}-2d`] = states.map((s) => ({ value: s.value, wl: s.wl, min: s.min, max: s.max }));
        check(new Set(states.map((s) => s.value)).size === t.frames.length, `${name}: 全部のフレームを送れた`, states.map((s) => s.z));
        // 中央の値からフレームを引く（対照は画像の番号を URL から引けないため）
        states.forEach((s, i) => {
          const f = t.frames[name === "plain" || s.z < 0 ? i : s.z];
          const tag = `${name} ${i + 1} 枚目`;
          check(Math.abs(num(s.value) - f.center) < 0.51, `${tag}: カーソルの値 = ${f.center}`, s.value);
          check(unitOf(s.value) === f.unit, `${tag}: 単位 = "${f.unit}"`, s.value);
          check(Math.abs(s.min - f.background) < 1e-6 && Math.abs(s.max - f.center) < 1e-6, `${tag}: 画素の最小・最大 = ${f.background} / ${f.center}`, [s.min, s.max]);
          check(s.voiWindow?.[0] === f.window[0] && s.voiWindow?.[1] === f.window[1], `${tag}: DICOM の窓 = ${f.window.join(" / ")}`, s.voiWindow);
        });
        const m0 = t.frames[0];
        check(Math.abs(Number(mean) - m0.center) < 0.51 && (!m0.unit || roiText.includes(m0.unit)), `${name}: ROI の平均 = ${m0.center} ${m0.unit}`, roiText);
        const first = t.frames[name === "plain" || states[0].z < 0 ? 0 : states[0].z];
        check(states[0].wl === `${first.window[0]}/${first.window[1]}`, `${name}: 開いたときの W/L 表示が DICOM の窓`, states[0].wl);
        await v.close();
        v = null;

        if (name === "shared" || name === "perframe" || name === "mr" || name === "plain" || name === "single") {
          await select(name);
          v = await driver.waitForNewPage(() => page.locator('button[title="MPR Viewer"]').click(), (url) => url.includes("mpr"));
          await v.getByTestId("mpr-3d-toggle").waitFor({ state: "visible", timeout: 120_000 });
          await v.waitForTimeout(4_000);
          const values: string[] = [];
          for (let z = 0; z < t.frames.length; z++) {
            const world = [64, 64, z * 5];
            const at = ((await v.evaluate(`window.__graphyDebug.mprWorldToCanvasForTest(${JSON.stringify(world)})`)) as Record<string, number[]>)["mpr-coronal"];
            const box = (await v.getByTestId("mpr-viewport").nth(2).boundingBox())!;
            await v.mouse.move(box.x + at[0], box.y + at[1]);
            await v.waitForTimeout(500);
            values.push((await v.evaluate(`(() => { const k = [...document.querySelectorAll("b")].find((b) => b.textContent === "値"); return k ? k.parentElement.textContent.replace(/^値\\s*/, "").replace(/,/g, "") : ""; })()`)) as string);
          }
          await v.screenshot({ path: path.join(OUT_DIR, `${name}-mpr.png`) });
          console.log("  MPR:", JSON.stringify(values));
          recorded[`${name}-mpr`] = values;
          check(values.every((x, z) => Math.abs(Number.parseFloat(x) - t.frames[z].center) < 0.51), `${name}: MPR の値が各スライスの真値`, values);
          await v.close();
          v = null;
        }
      } catch (e) {
        check(false, `${name}: 検査が最後まで動いた`, String(e));
        await v?.screenshot({ path: path.join(OUT_DIR, `${name}-failed.png`) }).catch(() => undefined);
      } finally {
        await v?.close().catch(() => undefined);
      }
    }

    // 対照: npz と同じ組み立てを通る NIfTI の画素
    const res = await fetch(`http://127.0.0.1:${driver.ports.http}/api/nifti/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ studyUid: truth.plain.study, seriesUid: truth.plain.series }),
    });
    check(res.ok, "plain: NIfTI を書き出せる", res.status);
    const digest = niftiDigest(Buffer.from(await res.arrayBuffer()));
    console.log("  plain NIfTI:", JSON.stringify(digest));
    recorded.nifti = digest;
    if (baseline) {
      check(JSON.stringify(recorded.nifti) === JSON.stringify(baseline.nifti), "plain: NIfTI の画素が変更前の版と同じ", [recorded.nifti, baseline.nifti]);
      for (const key of ["plain-2d", "plain-mpr", "plain-roi"]) {
        if (recorded[key]) check(JSON.stringify(recorded[key]) === JSON.stringify(baseline[key]), `${key}: 変更前の版と同じ`, [recorded[key], baseline[key]]);
      }
    }
  } finally {
    await driver.stop();
  }
  if (RECORD) fs.writeFileSync(RECORD, JSON.stringify(recorded, null, 1));
  process.exitCode = summary() ? 1 : 0;
}

void main();
