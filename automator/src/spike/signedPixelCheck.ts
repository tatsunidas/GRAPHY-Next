/*
 * 画素の符号（8 bit の符号付き、圧縮データ内の符号の印とデータセットの指定の食い違い）を、実アプリで真値と突き合わせる。
 *
 * 実行:  cd automator && npx tsx src/spike/signedPixelCheck.ts [--only=名前,名前]
 *   画面: 2D の画素値の読み・画素の最小と最大・ROI 統計・表示の明るさ、MPR の明るさ。
 *   サーバー: NIfTI 書き出しの値、匿名化（画素の塗りつぶしあり）の出力の格納値、radiomics の強度特徴量。
 *   出力  automator/.results/signed-pixel-check/（results.json に実測値）
 *
 * 前提: backend jar・python（numpy・pydicom・imagecodecs。GRAPHY_TEST_PYTHON で指定）・dcm4che（DCM4CHE_HOME）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { killProcessTree } from "../common/processUtils.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "signed-pixel-check");
const PY = process.env.GRAPHY_TEST_PYTHON ?? "python3";
const SYNTH = path.join(AUTOMATOR_ROOT, "src", "spike", "signedPixelSynth.py");
const DCM4CHE = process.env.DCM4CHE_HOME ?? path.join(os.homedir(), "dcm4che-5.35.2");
const DCM2DCM = path.join(DCM4CHE, "bin", process.platform === "win32" ? "dcm2dcm.bat" : "dcm2dcm");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");

/** 1 系列にかけてよい時間。画面の evaluate には時間切れが無いので、固まったら系列ごと打ち切る。 */
const SERIES_LIMIT_MS = 5 * 60_000;

/** 象限の中心（列, 行）。順は格納値の並びと同じ（左上・右上・左下・右下）。 */
const CENTERS = [[16, 16], [48, 16], [16, 48], [48, 48]] as const;

interface Series {
  name: string; dir: string; studyInstanceUid: string; seriesInstanceUid: string;
  stored: number[]; slope: number; intercept: number; window: boolean; rows: number; columns: number;
  frameOfReferenceUid: string; frames: { sopInstanceUid: string; imagePositionPatient: number[] }[];
}

const failures: string[] = [];
let passed = 0;
const unreached: string[] = [];
const measured: Record<string, Record<string, unknown>> = {};
function check(cond: boolean, name: string, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(`${name}: ${label}`);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${name}: ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}
const same = (a: number[], b: number[], tol = 0) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);

function python(args: string[]): any {
  const r = spawnSync(PY, ["-I", SYNTH, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`python が失敗: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

/** 要素のスクリーンショットから、要素内の点（CSS px）の 3x3 の平均の明るさ。 */
async function luminance(p: Page, png: Buffer, width: number, points: number[][]): Promise<number[]> {
  return (await p.evaluate(`(async function(){
    var img=new Image(); img.src="data:image/png;base64,${png.toString("base64")}"; await img.decode();
    var c=document.createElement("canvas"); c.width=img.width; c.height=img.height;
    var x=c.getContext("2d"); x.drawImage(img,0,0); var k=img.width/${width};
    return ${JSON.stringify(points)}.map(function(q){
      var d=x.getImageData(Math.round(q[0]*k)-1,Math.round(q[1]*k)-1,3,3).data, s=0;
      for(var i=0;i<d.length;i+=4) s+=0.299*d[i]+0.587*d[i+1]+0.114*d[i+2];
      return Math.round(s/9);
    });
  })()`)) as number[];
}

async function openStudy(main: Page): Promise<void> {
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
  await main.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });
  await main.waitForTimeout(1_500);
}

async function checkStack(driver: DesktopDriver, s: Series, truth: number[], expectedLum: number[]): Promise<void> {
  const v = await driver.waitForNewPage(() => driver.page.getByTestId("viewer2d-toolbar-button").click(), () => true);
  try {
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(4_000);
    const range = ((await v.evaluate("window.__graphyDebug.getImagePixelRange()")) as any[])[0];
    const probe = (await v.evaluate("window.__graphyDebug.getDisplayedImageProbe(0)")) as any;
    measured[s.name].stack = { min: range.min, max: range.max, mean: range.mean, ctor: range.pixels?.ctor, voi: range.voiRange, corner: probe?.corner };
    const lo = Math.min(...truth), hi = Math.max(...truth);
    // 象限の境は 32 画素目。奇数の大きさでは象限の画素数がそろわないので、画素数で重みを付ける
    const sizes = [32 * 32, 32 * (s.columns - 32), (s.rows - 32) * 32, (s.rows - 32) * (s.columns - 32)];
    const mean = truth.reduce((a, b, i) => a + b * sizes[i], 0) / (s.rows * s.columns);
    check(range.min === lo && range.max === hi && Math.abs(range.mean - mean) < 0.01, s.name, "2D: 画素の最小・最大・平均",
      { got: [range.min, range.max, range.mean], want: [lo, hi, mean], ctor: range.pixels?.ctor });
    if (!s.window) {
      check(!!range.voiRange && Math.abs(range.voiRange.lower - lo) <= 1.5 && Math.abs(range.voiRange.upper - hi) <= 1.5, s.name, "2D: 既定の窓が最小・最大から決まる", range.voiRange);
    }

    const canvas = v.locator('[data-testid="viewer2d-canvas-host"] canvas').first();
    const box = (await canvas.boundingBox())!;
    const at = async (pts: readonly (readonly [number, number])[]) =>
      ((await v.evaluate(`window.__graphyDebug.imagePixelsToCanvasFraction(${JSON.stringify(pts)})`)) as { fx: number; fy: number }[])
        .map((f) => [f.fx * box.width, f.fy * box.height]);
    const centers = await at(CENTERS);
    const png = await canvas.screenshot();
    fs.writeFileSync(path.join(OUT, `${s.name}-2d.png`), png);
    const lum = await luminance(v, png, box.width, centers);
    measured[s.name].lum2d = lum;
    check(same(lum, expectedLum, 6), s.name, "2D: 4 象限の明るさ", { got: lum, want: expectedLum });

    const read: number[] = [];
    for (const [x, y] of centers) {
      await v.mouse.move(box.x + x + 3, box.y + y + 3);
      await v.mouse.move(box.x + x, box.y + y);
      await v.waitForTimeout(400);
      let value = NaN;
      // 読みの欄はポインタの移動のあとに非同期で更新されるので、数値になるまで少し待つ
      for (let n = 0; n < 5 && Number.isNaN(value); n++) {
        value = parseFloat((await v.getByTestId("status-value").first().innerText()).trim());
        if (Number.isNaN(value)) await v.waitForTimeout(400);
      }
      read.push(value);
    }
    measured[s.name].status = read;
    check(same(read, truth), s.name, "2D: 画素値の読み", { got: read, want: truth });

    // ROI 統計: 左上の象限の内側に矩形を置く。値は一様なので、平均・最小・最大はその象限の値。
    await v.getByTestId("viewer2d-menu-roi").click();
    await v.getByRole("button", { name: /矩形 ROI|Rectangle ROI/ }).first().click();
    await v.waitForTimeout(300);
    const [a, b] = await at([[6, 6], [26, 26]]);
    await v.mouse.move(box.x + a[0], box.y + a[1]);
    await v.mouse.down();
    await v.mouse.move(box.x + b[0], box.y + b[1], { steps: 8 });
    await v.mouse.up();
    await v.waitForTimeout(1_200);
    const lines = (await v.evaluate(`Array.from(document.querySelectorAll('[data-testid="viewer2d-canvas-host"] svg text')).flatMap(function(t){
      var s=t.querySelectorAll("tspan"); return (s.length?Array.from(s):[t]).map(function(e){return (e.textContent||"").trim();});})`)) as string[];
    measured[s.name].roi = lines;
    const meanLine = lines.find((l) => /平均|Mean/.test(l));
    const m = meanLine?.match(/(?:平均|Mean)[^-\d]*(-?[\d.]+)/);
    check(!!m && Math.abs(Number(m[1]) - truth[0]) < 0.01, s.name, "2D: ROI の平均", { lines, want: truth[0] });
    await v.screenshot({ path: path.join(OUT, `${s.name}-2d-roi.png`) });
  } finally {
    await v.close().catch(() => {});
  }
}

async function checkMpr(driver: DesktopDriver, s: Series, expectedLum: number[]): Promise<void> {
  const mpr = await driver.waitForNewPage(() => driver.page.locator('button[title="MPR Viewer"]').click(), (url) => url.includes("mpr"));
  try {
    await mpr.getByTestId("mpr-3d-toggle").waitFor({ state: "visible", timeout: 120_000 });
    await mpr.waitForTimeout(4_000);
    const points: number[][] = [];
    for (const [c, r] of CENTERS) {
      const xy = (await mpr.evaluate(`window.__graphyDebug.mprWorldToCanvasForTest([${c},${r},12])`)) as Record<string, number[]>;
      points.push(xy["mpr-axial"]);
    }
    const el = mpr.getByTestId("mpr-viewport").nth(0);
    const box = (await el.boundingBox())!;
    const png = await el.screenshot();
    fs.writeFileSync(path.join(OUT, `${s.name}-mpr.png`), png);
    const lum = await luminance(mpr, png, box.width, points);
    measured[s.name].lumMpr = lum;
    check(same(lum, expectedLum, 6), s.name, "MPR: 4 象限の明るさ", { got: lum, want: expectedLum });
  } finally {
    await mpr.close().catch(() => {});
  }
}

/** 中央の箱（4 象限を同じ画素数ずつ含む）の SEG を作り、radiomics の強度の平均・最小・最大を真値と突き合わせる。 */
async function checkRadiomics(api: string, post: (p: string, body: unknown) => Promise<Response>, s: Series, truth: number[]): Promise<void> {
  const mask = Buffer.alloc(s.rows * s.columns);
  for (let r = 16; r < 48; r++) for (let c = 16; c < 48; c++) mask[r * s.columns + c] = 1;
  const seg = await post("/dicom/seg", {
    studyInstanceUid: s.studyInstanceUid, seriesInstanceUid: s.seriesInstanceUid, rows: s.rows, columns: s.columns,
    imageOrientationPatient: [1, 0, 0, 0, 1, 0], pixelSpacing: [1, 1], sliceThickness: 1,
    frameOfReferenceUID: s.frameOfReferenceUid, seriesDescription: "box",
    segments: [{ number: 1, label: "Box", color: [255, 0, 0], description: null,
      frames: s.frames.map((f) => ({ ...f, mask: mask.toString("base64") })) }],
    producer: null,
  });
  if (!seg.ok) {
    check(false, s.name, "radiomics: SEG の書き出し", `${seg.status} ${await seg.text()}`);
    return;
  }
  const res = await post("/radiomics/features/jobs", {
    studyInstanceUid: s.studyInstanceUid, sourceSeriesUid: s.seriesInstanceUid,
    maskSeriesUid: ((await seg.json()) as { seriesInstanceUid: string }).seriesInstanceUid,
    maskChannel: 0, channel: 0, timePoint: 0, settings: {}, recompute: true,
  });
  let job = (await res.json()) as { jobId: string; state: string; error?: string; result?: { rows: { column: string; value: number }[] } };
  const id = job.jobId;
  for (let i = 0; i < 240 && !["DONE", "FAILED", "CANCELLED"].includes(job.state); i++) {
    await new Promise((r) => setTimeout(r, 500));
    job = (await (await fetch(`${api}/radiomics/features/jobs/${id}`)).json()) as typeof job;
  }
  const col = (suffix: string) => job.result?.rows.find((x) => x.column === `IntensityBasedStatistical_${suffix}`)?.value ?? NaN;
  const got = [col("Mean"), col("Minimum"), col("Maximum")];
  const want = [truth.reduce((a, b) => a + b, 0) / 4, Math.min(...truth), Math.max(...truth)];
  measured[s.name].radiomics = got;
  const detail = { got, want, state: job.state, error: job.error };
  check(same(got, want, 0.01), s.name, "radiomics: 平均・最小・最大", detail);
}

async function checkServer(http: number, s: Series, truth: number[]): Promise<void> {
  const api = `http://127.0.0.1:${http}/api`;
  const post = (p: string, body: unknown) => fetch(api + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  const res = await post("/nifti/export", { studyUid: s.studyInstanceUid, seriesUid: s.seriesInstanceUid });
  if (!res.ok) {
    check(false, s.name, "NIfTI 書き出し", `${res.status} ${await res.text()}`);
  } else {
    const nii = zlib.gunzipSync(Buffer.from(await res.arrayBuffer()));
    const off = nii.readFloatLE(108);
    const got = CENTERS.map(([c, r]) => nii.readFloatLE(off + 4 * (r * s.columns + c)));
    measured[s.name].nifti = got;
    check(same(got, truth), s.name, "NIfTI: 値", { got, want: truth });
  }

  await post("/anonymizer/masks", { seriesUid: s.seriesInstanceUid, frames: null, rects: null,
    polygons: [{ xs: [0, 4, 4, 0], ys: [0, 0, 4, 4], sopInstanceUids: null, frames: null }] });
  const z = await post("/anonymizer/zip", { studyUids: [s.studyInstanceUid], options: ["CleanPixelData"], replacePatientName: "ANON",
    replacePatientId: "ANON", randomSeed: null, manualRetainTags: [], customReplacements: {}, burnIn: true });
  if (!z.ok) {
    check(false, s.name, "匿名化", `${z.status} ${(await z.text()).slice(0, 300)}`);
    return;
  }
  const dir = path.join(OUT, "anon", s.name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const zip = path.join(dir, "a.zip");
  fs.writeFileSync(zip, Buffer.from(await z.arrayBuffer()));
  const x = spawnSync(PY, ["-I", "-m", "zipfile", "-e", zip, path.join(dir, "x")], { encoding: "utf8" });
  if (x.status !== 0) throw new Error(x.stderr);
  const out = python(["read", path.join(dir, "x")]) as { mask?: number; quadrants?: number[]; compressed?: string }[];
  measured[s.name].anon = out[0];
  check(out.length > 0 && out.every((o) => o.quadrants && same(o.quadrants, s.stored) && o.mask === 0), s.name,
    "匿名化: 格納値（塗った所は 0）", { got: out[0], want: s.stored });
  await checkRadiomics(api, post, s, truth);
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, "data"), { recursive: true });
  const made = python(["synth", path.join(OUT, "data"), DCM2DCM]) as { series: Series[]; unmade: Record<string, string> };
  for (const [n, why] of Object.entries(made.unmade)) {
    unreached.push(`${n}: ${why}`);
    console.log(`  [未達] ${n}: ${why}`);
  }
  // 開発サーバーは復号の部品を長期のキャッシュ付きで配るので、前の実行の部品が残らないように空の保存場所で起動する
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "electron-user-data")}`] });
  await driver.start();
  try {
    for (const s of made.series.filter((x) => !only || only.includes(x.name))) {
      console.log(`\n[${s.name}]`);
      measured[s.name] = {};
      const truth = s.stored.map((v) => v * s.slope + s.intercept);
      const lo = Math.min(...truth), hi = Math.max(...truth);
      const expectedLum = truth.map((v) => Math.round(((v - lo) / (hi - lo)) * 255));
      let stage = "取り込み";
      const watchdog = setTimeout(() => {
        console.log(`  [FAIL] ${s.name}: ${SERIES_LIMIT_MS / 60_000} 分で終わらないので打ち切る（段階: ${stage}）`);
        killProcessTree(driver.app.process());
        driver.stop().finally(() => process.exit(1));
      }, SERIES_LIMIT_MS);
      try {
        await resetDb(driver.ports.http);
        const files = fs.readdirSync(s.dir).map((f) => path.join(s.dir, f));
        const imp = await importPaths(driver.ports.http, files);
        if (imp.imported !== files.length) throw new Error(`取り込めない: ${JSON.stringify(imp)}`);
        stage = "サーバー";
        await checkServer(driver.ports.http, s, truth);
        stage = "2D";
        await openStudy(driver.page);
        await checkStack(driver, s, truth, expectedLum);
        stage = "MPR";
        await openStudy(driver.page);
        await checkMpr(driver, s, expectedLum);
      } catch (e) {
        check(false, s.name, "検査が最後まで進む", String(e).slice(0, 400));
      }
      clearTimeout(watchdog);
      fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(measured, null, 1));
    }
  } finally {
    await driver.stop().catch(() => {});
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  for (const f of failures) console.log(`  FAIL ${f}`);
  for (const u of unreached) console.log(`  未達 ${u}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
