/*
 * DTI プラグイン（vis-tractography）: 合成の DTI ファントム（`automator/scripts/make-dti-phantom.py`。患者情報なし）が
 * 実アプリで通るかの検査。入力欄は触らず既定のまま「表示中のシリーズを追加 → 計算」を通し、
 *   - 画面の件数（計算した画素・雑音の床以下）が真値のラベルと一致するか
 *   - 方向色の画像をクリックして読んだ FA・MD・主方向（患者座標 LPS）が、3 つの束の真値と一致するか
 * を見る。そのあと FA・MD・AD・RD を 2 巡保存し、ファイルを `automator/.results/dti-plugin-check/saved/{r1,r2}/` に取り出す
 * （タグと画素の検査は、取り出したファイルを pydicom で別に行う）。
 *
 * 負例: `--flip-gx` で作ったファントム（タグの勾配方向の x だけ符号が逆）では、斜めの束と円弧の束の主方向の検査が落ちること。
 *
 * 実行:  cd automator && DTI_PHANTOM=<dwi/ と truth.json を持つフォルダ> npx tsx src/spike/dtiPluginCheck.ts
 *        （プラグインの ui.js を先にビルドしておく。JDK を PATH に足す。DTI_PORT_BASE で専用ポート。DTI_SKIP_SAVE=1 で保存を省く）
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "playwright";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { createChecker } from "./computeSpikeShared.js";

const { check, summary } = createChecker();
const TAG = process.env.DTI_TAG ?? "run";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "dti-plugin-check", TAG);
const PLUGIN_ID = "vis-tractography";
const PLUGIN_DIR = process.env.DTI_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-tractography");
const PH = process.env.DTI_PHANTOM;
const P0 = Number(process.env.DTI_PORT_BASE ?? 28745);
const PORTS = { http: P0, scp: P0 + 1, vite: P0 + 2 };
const SKIP_SAVE = process.env.DTI_SKIP_SAVE === "1";
/** 線維束のファイルを別実装（nibabel・vtk）で読む Python。無ければ、その検査は未達。 */
const TRACT_PY = process.env.DTI_TRACT_PY ?? path.join(os.homedir(), "dti-data", "tractfile-venv", "bin", "python");

interface FileBundle { lines: number; lengthMedianMm: number; truthLengthMm: number | null }
interface FileAnalysis { lines: number; points: number; fractionOfPointsInBundles: number | null; pointsNotWithinOneVoxelOfBundles: number; medianMm: number | null; maxMm: number | null; bundles: Record<string, FileBundle>; header?: Record<string, string> }
/** `scripts/dti-tract-file-check.py` の出力。 */
interface FileRef {
  error?: string;
  versions: Record<string, string>;
  header: Record<string, string>;
  all: FileAnalysis;
  allWithoutConversion: FileAnalysis;
  selected?: FileAnalysis;
  vtk?: { header: string; points: number; lines: number; pointsPerLineMatchTck: boolean; indicesAreSequential: boolean; maxAbsDiffFromTckAsLpsMm: number | null; maxAbsDiffFromTckRawMm: number | null };
  nibWritten?: { lines: number; medianMm: number; maxMm: number };
}

interface Truth {
  dims: [number, number, number];
  labels: number[];
  bvals: number[];
  iso: { md: number; fa: number };
  fiber: { md: number; fa: number; ad: number; rd: number };
  fiberIndex: number[];
  fiberDirLps: [number, number, number][];
  labelNames: Record<string, string>;
  spacing: number;
  iop: number[];
  ipp0: [number, number, number];
  sliceStep: [number, number, number];
  bundles: Record<string, { lengthMm: number }>;
}

/** 追跡の参照実装（`scripts/dti-track-reference.py`。プラグインとは別実装）の出力。 */
interface TrackRef {
  aggregate: { seeds: number; lines: number; tooShort: number; medianMm: number; maxMm: number; stops: Record<"fa" | "angle" | "bounds" | "length", number> };
  bundles: Record<string, { lines: number; crossedToOtherBundle: number; withinTwoVoxelsOfTruth: number; lengthMedianMm: number; truthLengthMm: number }>;
  roi: { linesThrough: number } | null;
}

/** 検査用の補助プラグイン: 2D ビューアに ROI を 1 つ作る（本体の host.createRoi。プラグイン本体の「領域で絞る」の入力にする）。 */
const HELPER_ID = "dti-roi-helper";
const HELPER_UI = `export function activate(host) {
  const r = window.__dtiRoiReq;
  (async () => {
    const t = host.getTargets().find((x) => x.seriesUid === r.seriesUid);
    if (!t) { window.__dtiRoiRes = { ok: false, reason: "no-target" }; return; }
    let best = -1, bestD = Infinity;
    for (let z = 0; z < r.nz; z++) {
      const px = await host.getPixelData(t.tileId, { sliceIndex: z });
      const d = Math.hypot(px.ipp[0] - r.sliceIpp[0], px.ipp[1] - r.sliceIpp[1], px.ipp[2] - r.sliceIpp[2]);
      if (d < bestD) { bestD = d; best = z; }
    }
    host.goTo(t.tileId, { sliceIndex: best });
    await new Promise((f) => setTimeout(f, 1500));
    window.__dtiRoiRes = { ...host.createRoi(t.tileId, r.req), sliceIndex: best, sliceDistMm: bestD };
  })().catch((e) => { window.__dtiRoiRes = { ok: false, reason: String(e) }; });
}
export default { activate };
`;

const angleDeg = (a: number[], b: number[]) =>
  (Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b)))) * 180) / Math.PI;

async function main(): Promise<number> {
  if (!PH || !fs.existsSync(path.join(PH, "dwi")) || !fs.existsSync(path.join(PH, "truth.json")) || !fs.existsSync(path.join(PLUGIN_DIR, "ui.js"))) {
    console.log("【未達】入力が足りません（DTI_PHANTOM / プラグインの ui.js）。合格ではありません。");
    return 2;
  }
  const truth = JSON.parse(fs.readFileSync(path.join(PH, "truth.json"), "utf8")) as Truth;
  const [nx, ny, nz] = truth.dims;
  const nVol = truth.bvals.length;
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, n), path.join(dst, n));
  const helperDir = path.join(DESKTOP_RUN_DATA_DIR, "plugins", HELPER_ID);
  fs.rmSync(helperDir, { recursive: true, force: true });
  fs.mkdirSync(helperDir, { recursive: true });
  fs.writeFileSync(path.join(helperDir, "plugin.json"), JSON.stringify({
    id: HELPER_ID, name: "DTI ROI helper (test only)", version: "0.0.1", engines: { graphy: ">=0.6.1" }, description: "test helper", author: "test",
    license: "UNLICENSED", contributes: ["viewer2d.menu"], ui: "ui.js", permissions: ["read-pixels"],
  }));
  fs.writeFileSync(path.join(helperDir, "ui.js"), HELPER_UI);
  console.log(`  プラグインの ui.js: ${fs.statSync(path.join(PLUGIN_DIR, "ui.js")).mtime.toISOString()}`);

  // 専用の userData で起動する。既定の userData は他の作業コピーの Electron と共有され、同時に動いていると
  // 開発者ツールのページが応答せず、起動の完了が返らないことがあった（2026-12-20）。
  const userData = path.join(DESKTOP_RUN_DATA_DIR, "electron-user-data");
  const driver = new DesktopDriver(PORTS, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [path.join(PH, "dwi")]);
    check(imp.failed === 0 && imp.imported === nVol * nz, `（前提）${nVol * nz} 枚を取り込めた`, imp);

    const base = `http://localhost:${driver.ports.http}`;
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[];
    const studyUid = studies[0].studyInstanceUid;
    type SeriesDto = { seriesInstanceUid: string; seriesDescription?: string; numberOfInstances?: number; seriesNumber?: number };
    const listSeries = async () => (await (await fetch(`${base}/api/studies/${studyUid}/series`)).json()) as SeriesDto[];
    const series = await listSeries();
    check(series.length === 1, "（前提）シリーズは 1 本（全ボリュームが 1 シリーズ）", series.map((s) => s.seriesDescription));
    const srcUid = series[0].seriesInstanceUid;

    const mainPage = driver.page;
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await mainPage.reload({ waitUntil: "domcontentloaded" });
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(mainPage, createStepRecorder());
    await mainPage.locator(`[data-testid="series-row-${srcUid}"]`).click();
    await mainPage.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await mainPage.waitForTimeout(1500);
    const viewer: Page = await driver.waitForNewPage(
      () => mainPage.getByTestId("viewer2d-toolbar-button").click(),
      (url) => url.includes("2dviewer"),
    );
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2500);
    await viewer.setViewportSize({ width: 1900, height: 1150 });
    await viewer.waitForTimeout(1000);
    viewer.on("console", (m) => { if (m.type() === "error") console.log(`  [viewer error] ${m.text().slice(0, 300)}`); });
    const hostCount = () => viewer.locator('[data-testid="viewer2d-canvas-host"]').count();
    const tiles0 = await hostCount();

    console.log("\n[1] プラグインを開き、既定のまま入力を足す");
    await viewer.getByTestId("viewer2d-menu-analysis").click();
    await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
    const win = viewer.locator(".graphy-plugin-window").last();
    const t = (id: string) => win.locator(`[data-testid="${id}"]`);
    /** [F] で保存したファイル（[L] の読み込みの検査に渡す）。 */
    let saved: { allTck: string; nibTck: string | null; lines: number; median: number; max: number; frontImage: string; nib: FileRef["nibWritten"] | null } | null = null;
    const fileStatus = async () => (await t("tract-file-status").textContent()) ?? "";
    /** 3D のキャンバスの中身（同じ線・同じ視点なら同じ画像になる）。断面を消し、「前から」にそろえてから取る。 */
    const frontImage = async () => {
      await t("slice-axis").selectOption("none");
      await t("view-front").click();
      await viewer.waitForTimeout(600);
      return viewer.evaluate(() => (document.querySelector('.graphy-plugin-window [data-testid="view3d"]') as HTMLCanvasElement).toDataURL());
    };
    await t("run").waitFor({ state: "visible", timeout: 15_000 });
    check(/診断機器ではありません/.test((await t("disclaimer").textContent()) ?? ""), "免責の文が出ている");
    check(await t("run").isDisabled(), "入力が無い間、計算ボタンは無効");
    await t("add-current").click();
    await viewer.waitForFunction((n) => document.querySelectorAll('.graphy-plugin-window [data-testid="input-row"]').length === n, nVol, { timeout: 120_000 });
    const sum = (await t("input-summary").textContent()) ?? "";
    console.log(`  入力の要約: ${sum}`);
    const mSum = /b0 (\d+) 本・方向つき (\d+) 本/.exec(sum);
    const nB0 = truth.bvals.filter((b) => b === 0).length;
    check(!!mSum && Number(mSum[1]) === nB0 && Number(mSum[2]) === nVol - nB0, `既定で b0 ${nB0} 本・方向つき ${nVol - nB0} 本が選ばれる`, sum);
    const kinds = await t("input-kind").allTextContents();
    console.log(`  先頭 3 本: ${JSON.stringify(kinds.slice(0, 3))}`);
    check(kinds.filter((k) => /^b = 0/.test(k)).length === nB0 && kinds.filter((k) => /^b = 1000 /.test(k)).length === nVol - nB0, "b 値と方向が DICOM の標準タグから読める", kinds.slice(0, 2));
    await viewer.waitForFunction(() => !(document.querySelector('.graphy-plugin-window [data-testid="run"]') as HTMLButtonElement).disabled, undefined, { timeout: 20_000 });

    console.log("\n[2] 計算（条件は既定のまま）");
    const t0 = Date.now();
    await t("run").click();
    await viewer.waitForFunction(() => !!document.querySelector('.graphy-plugin-window [data-testid="msg-ok"], .graphy-plugin-window [data-testid="msg-err"]'), undefined, { timeout: 300_000 });
    const status = (await t("status-box").innerText()) ?? "";
    console.log(`  status（${((Date.now() - t0) / 1000).toFixed(1)} 秒）: ${status.replace(/\n+/g, " / ")}`);
    check((await t("msg-err").count()) === 0, "🔴 計算が通る", status);
    const nIn = truth.labels.filter((l) => l > 0).length;
    const mCnt = /計算した画素 (\d+)、信号が雑音の床以下 (\d+)、解けない (\d+)/.exec(status);
    check(!!mCnt && Number(mCnt[1]) === nIn && Number(mCnt[2]) === truth.labels.length - nIn && Number(mCnt[3]) === 0,
      `🔴 計算した画素が物体の画素数 ${nIn}、床以下が外側の ${truth.labels.length - nIn}、解けない 0`, mCnt?.slice(1));
    await viewer.waitForTimeout(3000);
    check((await hostCount()) === tiles0 + 1, "一時タイルが 1 つ増える（FA・MD・AD・RD は C で切替）", { before: tiles0, after: await hostCount() });
    check(await t("dir-view").isVisible(), "方向色の画像が出る");
    await viewer.screenshot({ path: path.join(OUT_DIR, "1-computed.png") });

    console.log("\n[3] 画面で読んだ値を、束ごとの真値と突き合わせる（方向色の画像をクリック）");
    const setSlice = async (k: number) => {
      await viewer.evaluate((v) => {
        const s = document.querySelector('.graphy-plugin-window [data-testid="dir-slice"]') as HTMLInputElement;
        s.value = String(v);
        s.dispatchEvent(new Event("input"));
      }, k);
      await viewer.waitForTimeout(300);
    };
    const probeAt = async (i: number, j: number, k: number): Promise<string> => {
      await setSlice(k);
      const lines = t("dir-lines");
      await lines.scrollIntoViewIfNeeded();
      const box = (await lines.boundingBox())!;
      await lines.click({ position: { x: ((i + 0.5) / nx) * box.width, y: ((j + 0.5) / ny) * box.height } });
      return (await t("dir-probe").textContent()) ?? "";
    };
    const parse = (s: string) => {
      const m = /^\((\d+), (\d+), (\d+)\)\s+FA ([\d.]+)\s+MD ([\d.]+)\s+AD ([\d.]+)\s+RD ([\d.]+) .*主方向 LPS \((-?[\d.]+), (-?[\d.]+), (-?[\d.]+)\)$/.exec(s);
      return m ? { ijk: [Number(m[1]), Number(m[2]), Number(m[3]) - 1], fa: Number(m[4]), md: Number(m[5]) * 1e-3, ad: Number(m[6]) * 1e-3, rd: Number(m[7]) * 1e-3, e1: [Number(m[8]), Number(m[9]), Number(m[10])] } : null;
    };
    // 信号は 16 bit の整数に丸めてあるので、真値との差は丸めの分だけ（S0 = 20000 で相対 1e-4 未満）。許容は FA 0.002・拡散係数 0.5%・角度 0.5°。
    const dirOk: Record<number, boolean> = {};
    for (const label of [2, 3, 4]) {
      const own = truth.fiberIndex.map((v, n) => ({ v, n })).filter((x) => truth.labels[x.v] === label);
      let good = 0, dirGood = 0;
      const picks = [0.2, 0.5, 0.8].map((f) => own[Math.floor(own.length * f)]);
      for (const p of picks) {
        const i = p.v % nx, j = Math.floor(p.v / nx) % ny, k = Math.floor(p.v / (nx * ny));
        const text = await probeAt(i, j, k);
        const r = parse(text);
        const td = truth.fiberDirLps[p.n];
        const same = !!r && r.ijk[0] === i && r.ijk[1] === j && r.ijk[2] === k;
        const valOk = same && Math.abs(r!.fa - truth.fiber.fa) < 0.002 && Math.abs(r!.md - truth.fiber.md) < 0.005 * truth.fiber.md && Math.abs(r!.ad - truth.fiber.ad) < 0.005 * truth.fiber.ad && Math.abs(r!.rd - truth.fiber.rd) < 0.01 * truth.fiber.rd;
        const ang = r ? angleDeg(r.e1, td) : NaN;
        if (valOk) good++;
        if (same && ang < 0.5) dirGood++;
        console.log(`  ${truth.labelNames[String(label)]} (${i},${j},${k}): ${text} | 真値の向き (${td.map((x) => x.toFixed(4)).join(", ")}) 角度 ${ang.toFixed(2)}°`);
      }
      check(good === picks.length, `🔴 ${truth.labelNames[String(label)]}: 3 点の FA・MD・AD・RD が真値と一致`, good);
      dirOk[label] = dirGood === picks.length;
      check(dirOk[label], `🔴 ${truth.labelNames[String(label)]}: 3 点の主方向が真値と 0.5° 以内`, dirGood);
    }
    {
      const body = truth.labels.map((l, v) => ({ l, v })).filter((x) => x.l === 1);
      const p = body[Math.floor(body.length / 2)].v;
      const text = await probeAt(p % nx, Math.floor(p / nx) % ny, Math.floor(p / (nx * ny)));
      const r = parse(text);
      console.log(`  本体（等方）: ${text}`);
      check(!!r && r.fa < 0.002 && Math.abs(r.md - truth.iso.md) < 0.005 * truth.iso.md, "🔴 等方の本体は FA ≈ 0、MD が真値", r);
      const out = truth.labels.findIndex((l) => l === 0);
      const textOut = await probeAt(out % nx, Math.floor(out / nx) % ny, Math.floor(out / (nx * ny)));
      check(/計算していない画素/.test(textOut), "物体の外は「計算していない」（0 で埋めていない）", textOut);
    }
    // 束 B（斜め 45°）が最も多く写るスライスで撮る
    const perSlice = new Array(nz).fill(0);
    for (const v of truth.fiberIndex) if (truth.labels[v] === 3) perSlice[Math.floor(v / (nx * ny))]++;
    await setSlice(perSlice.indexOf(Math.max(...perSlice)));
    await t("dir-view").scrollIntoViewIfNeeded();
    await viewer.waitForTimeout(800);
    await viewer.screenshot({ path: path.join(OUT_DIR, "2-direction.png") });
    await t("dir-view").screenshot({ path: path.join(OUT_DIR, "2-direction-canvas.png") });

    console.log("\n[T] 全脳を追跡する（条件は既定のまま）。参照実装（別実装・真値の場）と束の真値に突き合わせる");
    {
      // 束 B の中ほどの画素を中心に、半径 12 mm の円の ROI を置く（あとで「通過」「除外」に使う）。
      const ownB = truth.fiberIndex.filter((v) => truth.labels[v] === 3);
      const cv = ownB[Math.floor(ownB.length / 2)];
      const ci = cv % nx, cj = Math.floor(cv / nx) % ny, ck = Math.floor(cv / (nx * ny));
      const RAD = 12;
      const ref = JSON.parse(execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "dti-track-reference.py"), path.join(PH, "truth.json"), "--roi", `${ci},${cj},${ck},${RAD},${RAD}`], { encoding: "utf8", maxBuffer: 1 << 26 })) as TrackRef;
      console.log(`  参照実装: ${JSON.stringify(ref.aggregate)} / ROI を通る線 ${ref.roi?.linesThrough}`);
      // 参照実装そのものを、束の形の真値で確かめる（長さの中央値・別の束へ渡らない）。
      for (const [lab, b] of Object.entries(ref.bundles)) {
        check(b.lines > 0 && b.crossedToOtherBundle === 0 && Math.abs(b.lengthMedianMm - b.truthLengthMm) <= truth.spacing && b.withinTwoVoxelsOfTruth >= 0.85 * b.lines,
          `（前提）参照実装: ${truth.labelNames[lab]} は ${b.lines} 本、長さの中央 ${b.lengthMedianMm} mm が真値 ${b.truthLengthMm.toFixed(1)} mm と 1 画素以内、別の束へ渡る線 0 本`, b);
      }

      await t("track").scrollIntoViewIfNeeded();
      check(/曲率半径 [\d.]+ mm/.test((await t("track-note").textContent()) ?? ""), "追跡の条件の説明に、歩幅と曲率半径が出る", await t("track-note").textContent());
      const tT = Date.now();
      await t("track").click();
      await viewer.waitForFunction(() => /追跡しました|追跡できません/.test(document.querySelector('.graphy-plugin-window [data-testid="track-status"]')?.textContent ?? ""), undefined, { timeout: 600_000 });
      const ts = (await t("track-status").textContent()) ?? "";
      console.log(`  track-status（${((Date.now() - tT) / 1000).toFixed(1)} 秒）: ${ts}`);
      const m = /種 (\d+) 個 → 線 (\d+) 本（長さの下限未満で除いた (\d+) 本）。 長さは中央 ([\d.]+) mm、最大 ([\d.]+) mm。 端が止まった理由: FA の下限 (\d+)、曲がりの上限 (\d+)、画像の外・計算なし (\d+)、長さの上限 (\d+)。歩幅 ([\d.]+) mm。/.exec(ts);
      check(!!m, "🔴 追跡が通る", ts);
      if (m) {
        const g = { seeds: +m[1], lines: +m[2], short: +m[3], median: +m[4], max: +m[5], fa: +m[6], angle: +m[7], bounds: +m[8], length: +m[9], step: +m[10] };
        const A = ref.aggregate;
        const near = (a: number, b: number, rel: number) => Math.abs(a - b) <= Math.max(2, rel * b);
        check(g.seeds === truth.fiberIndex.length && g.seeds === A.seeds, `🔴 種は束の画素の数 ${truth.fiberIndex.length}（等方の本体・外からは出ない）`, g.seeds);
        check(g.step === truth.spacing / 2, `歩幅は画素の半分 ${truth.spacing / 2} mm`, g.step);
        check(g.lines + g.short === g.seeds, "線 + 短くて除いた本数 = 種", g);
        check(near(g.lines, A.lines, 0.01), `🔴 線の本数が参照実装 ${A.lines} と 1% 以内`, g.lines);
        check(Math.abs(g.median - A.medianMm) <= g.step && Math.abs(g.max - A.maxMm) <= 2 * g.step, `🔴 長さの中央 ${A.medianMm}・最大 ${A.maxMm} mm が参照実装と歩幅 1〜2 つ以内`, [g.median, g.max]);
        check(g.angle === 0 && g.length === 0 && near(g.fa, A.stops.fa, 0.02) && near(g.bounds, A.stops.bounds, 0.02), `止まった理由が参照実装と一致（FA ${A.stops.fa}・画像の外 ${A.stops.bounds}・曲がり 0・長さ 0）`, g);

        console.log("\n[V] 3D 表示");
        await t("view3d-box").scrollIntoViewIfNeeded();
        await viewer.waitForTimeout(800);
        check(await t("view3d-box").isVisible() && !(await t("view3d-fallback").isVisible()), "3D 表示が出る（WebGL）");
        const sumText = async () => (await t("sel-summary").textContent()) ?? "";
        const matched = async () => Number(/条件に合う線 (\d+) 本/.exec(await sumText())?.[1] ?? NaN);
        const drawn = async () => Number(/3D に描いた線 (\d+) 本/.exec(await sumText())?.[1] ?? NaN);
        check((await matched()) === g.lines && (await drawn()) === g.lines, "3D に全部の線を描いた（間引きなし）", await sumText());
        const labels = async () => (await Promise.all(["lab-right", "lab-left", "lab-up", "lab-down"].map((id) => t(id).textContent()))).join("");
        /** 3D のキャンバスで、背景でない画素の数と、赤・緑・青が優勢な画素の数。 */
        const lit = () => viewer.evaluate(() => {
          const c = document.querySelector('.graphy-plugin-window [data-testid="view3d"]') as HTMLCanvasElement;
          const o = document.createElement("canvas");
          o.width = c.width; o.height = c.height;
          const x = o.getContext("2d")!;
          x.drawImage(c, 0, 0);
          const d = x.getImageData(0, 0, o.width, o.height).data;
          let any = 0, colored = 0;
          for (let i = 0; i < d.length; i += 4) {
            const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
            if (mx > 40) any++;
            if (mx > 120 && mx - mn > 80) colored++;
          }
          return { w: c.width, h: c.height, any, colored };
        });
        for (const [name, want] of [["front", "LRSI"], ["left", "PASI"], ["top", "RLAP"]] as const) {
          await t(`view-${name}`).click();
          await viewer.waitForTimeout(500);
          const l = await labels();
          const px = await lit();
          console.log(`  ${name}: 向きの表示 ${l}、キャンバス ${px.w}×${px.h}、線の色の画素 ${px.colored}`);
          check(l === want, `向きの表示（${name}）が ${want}（右・左・上・下）`, l);
          check(px.colored > 500, `線が描かれている（${name}）`, px);
          await t("view3d-box").screenshot({ path: path.join(OUT_DIR, `5-3d-${name}.png`) });
        }
        // 断面は不透明なので、消すと灰色の面が減り、その奥に隠れていた線が見える。
        const withSlice = await lit();
        await t("slice-axis").selectOption("none");
        await viewer.waitForTimeout(300);
        const noSlice = await lit();
        check(withSlice.any - withSlice.colored > 5000 && noSlice.any - noSlice.colored < (withSlice.any - withSlice.colored) / 5 && noSlice.colored >= withSlice.colored,
          "断面（FA）が灰色の面として出ていて、消すと面が消えて線だけ残る", { withSlice, noSlice });
        await t("slice-axis").selectOption("2");
        // ドラッグで回すと、向きの表示が変わる。
        await t("view-front").click();
        const box = (await t("view3d").boundingBox())!;
        await viewer.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await viewer.mouse.down();
        await viewer.mouse.move(box.x + box.width / 2 + Math.min(box.width, box.height) / 2, box.y + box.height / 2, { steps: 8 });
        await viewer.mouse.up();
        await viewer.waitForTimeout(300);
        check((await labels()) === "APSI", "右へ半分ドラッグ（90°）すると、前面 (A) が画面の右に来る", await labels());
        await t("view3d-box").screenshot({ path: path.join(OUT_DIR, "5-3d-rotated.png") });
        await viewer.screenshot({ path: path.join(OUT_DIR, "5-3d-window.png") });
        await t("view-front").click();

        console.log("\n[R] 領域で絞る: 2D ビューアに作った ROI を「通過」「除外」に使う");
        let incLines: number | null = null;
        const lps = [0, 1, 2].map((r) => truth.ipp0[r] + ci * truth.spacing * truth.iop[r] + cj * truth.spacing * truth.iop[3 + r] + ck * truth.sliceStep[r]);
        const sliceIpp = [0, 1, 2].map((r) => truth.ipp0[r] + ck * truth.sliceStep[r]);
        await viewer.evaluate((req) => { (window as unknown as { __dtiRoiReq: unknown }).__dtiRoiReq = req; },
          { seriesUid: srcUid, nz, sliceIpp, req: { tool: "EllipticalROI", centerLps: lps, radiiMm: [RAD, RAD], label: "bundle B" } });
        await viewer.getByTestId("viewer2d-menu-plugins").click();
        await viewer.getByTestId(`plugin-item-${HELPER_ID}`).click();
        await viewer.waitForFunction(() => !!(window as unknown as { __dtiRoiRes?: unknown }).__dtiRoiRes, undefined, { timeout: 30_000 });
        const made = await viewer.evaluate(() => (window as unknown as { __dtiRoiRes: { ok: boolean; reason?: string; sliceDistMm?: number } }).__dtiRoiRes);
        console.log(`  ROI の作成: ${JSON.stringify(made)}`);
        if (!made.ok) {
          console.log("  【未達】検査から ROI を作れなかったので、領域での絞り込みは確かめていない。合格ではありません。");
          check(false, "（未達）ROI での絞り込み", made);
        } else {
          await t("load-regions").scrollIntoViewIfNeeded();
          await t("load-regions").click();
          await viewer.waitForFunction(() => document.querySelectorAll('.graphy-plugin-window [data-testid="region-row"]').length > 0, undefined, { timeout: 20_000 });
          const rowsText = await t("region-row").allTextContents();
          console.log(`  領域の候補: ${JSON.stringify(rowsText)}`);
          check(rowsText.length === 1 && /bundle B/.test(rowsText[0]), "作った ROI が候補に 1 件出る", rowsText);
          check((await matched()) === g.lines, "読んだだけでは絞らない", await sumText());
          await t("region-role").first().selectOption("include");
          await viewer.waitForTimeout(500);
          const inc = await matched();
          await t("view3d-box").screenshot({ path: path.join(OUT_DIR, "6-3d-include.png") });
          await t("region-role").first().selectOption("exclude");
          await viewer.waitForTimeout(500);
          const exc = await matched();
          await t("view3d-box").screenshot({ path: path.join(OUT_DIR, "6-3d-exclude.png") });
          console.log(`  通過 ${inc} 本・除外 ${exc} 本（参照実装: 通過 ${ref.roi?.linesThrough} 本、束 B は全 ${ref.bundles["3"].lines} 本）`);
          check(near(inc, ref.roi!.linesThrough, 0.02) && inc > 0 && inc <= ref.bundles["3"].lines + 2, `🔴 ROI を通過する線が参照実装 ${ref.roi!.linesThrough} 本と 2% 以内（束 B の本数以下）`, inc);
          check(inc + exc === g.lines, "🔴 通過 + 除外 = 全体", { inc, exc, all: g.lines });
          await t("region-role").first().selectOption("off");
          incLines = inc;
        }

        console.log("\n[F] 線維束をファイルに保存する（tck・vtk）。別実装（nibabel・vtk）で読んで、束の真値と突き合わせる");
        {
          const dir = path.join(OUT_DIR, "tracts");
          fs.rmSync(dir, { recursive: true, force: true });
          fs.mkdirSync(dir, { recursive: true });
          const allTck = path.join(dir, "all.tck"), selTck = path.join(dir, "selected.tck"), allVtk = path.join(dir, "all.vtk"), nibTck = path.join(dir, "nib-written.tck");
          // 保存ダイアログは、検査の間だけ保存先を差し替える（null は取り消し）。
          const saveTracts = async (target: "all" | "selected", format: "tck" | "vtk", dest: string | null) => {
            await driver.app.evaluate(({ dialog }, p) => {
              dialog.showSaveDialog = (async () => (p ? { canceled: false, filePath: p } : { canceled: true, filePath: undefined })) as unknown as typeof dialog.showSaveDialog;
            }, dest);
            await t("tract-save-target").selectOption(target);
            await t("tract-save-format").selectOption(format);
            const before = await fileStatus();
            await t("tract-save").scrollIntoViewIfNeeded();
            const t0 = Date.now();
            await t("tract-save").click();
            await viewer.waitForFunction((b) => {
              const e = document.querySelector('.graphy-plugin-window [data-testid="tract-file-status"]');
              return !!e && e.textContent !== b && e.textContent !== "" && (document.querySelector('.graphy-plugin-window [data-testid="progress"]') as HTMLElement).hidden;
            }, before, { timeout: 120_000 });
            const text = await fileStatus();
            console.log(`  保存（${target}・${format}、${((Date.now() - t0) / 1000).toFixed(1)} 秒）: ${text}`);
            return text;
          };
          check(/窓を閉じると消えます/.test((await t("card-3d").textContent()) ?? "") && !(await t("tract-save").isDisabled()), "保存のボタンが使える（保存しない限り消える、と書いてある）");
          const front = await frontImage();
          await t("slice-axis").selectOption("2");
          const s1 = await saveTracts("all", "tck", allTck);
          check(s1 === `保存しました（${g.lines} 本、all.tck）。` && fs.existsSync(allTck), `🔴 全部の線 ${g.lines} 本を tck で保存できた（画面に絶対パスを出さない）`, s1);
          if (incLines !== null) {
            await t("region-role").first().selectOption("include");
            await viewer.waitForTimeout(500);
            const s2 = await saveTracts("selected", "tck", selTck);
            check(s2 === `保存しました（${incLines} 本、selected.tck）。` && fs.existsSync(selTck), `🔴 絞り込みで残っている線 ${incLines} 本だけを保存できた`, s2);
            await t("region-role").first().selectOption("off");
            await viewer.waitForTimeout(500);
          } else console.log("  【未達】ROI を作れなかったので、絞り込み後の保存は確かめていない。合格ではありません。");
          const s3 = await saveTracts("all", "vtk", allVtk);
          check(s3 === `保存しました（${g.lines} 本、all.vtk）。` && fs.existsSync(allVtk), "🔴 全部の線を vtk で保存できた", s3);
          const s4 = await saveTracts("all", "tck", null);
          check(s4 === "保存を取り消しました。" && (await t("msg-err").count()) === 0, "保存の取り消しは、エラーにしない", s4);
          await viewer.screenshot({ path: path.join(OUT_DIR, "8-tract-save.png") });

          if (!fs.existsSync(TRACT_PY)) {
            console.log(`  【未達】別実装の読み手（${TRACT_PY}）が無いので、ファイルの中身は確かめていない。合格ではありません。`);
            check(false, "（未達）tck・vtk を別実装で読む", TRACT_PY);
          } else if (fs.existsSync(allTck) && fs.existsSync(allVtk)) {
            const args = [path.join(AUTOMATOR_ROOT, "scripts", "dti-tract-file-check.py"), path.join(PH, "truth.json"), "--all", allTck, "--vtk", allVtk, "--write-nib", nibTck];
            if (incLines !== null && fs.existsSync(selTck)) args.push("--selected", selTck);
            const R = JSON.parse(execFileSync(TRACT_PY, args, { encoding: "utf8", maxBuffer: 1 << 26 })) as FileRef;
            console.log(`  別実装（${JSON.stringify(R.versions)}）: ヘッダー ${JSON.stringify(R.header)}`);
            console.log(`  all: 線 ${R.all.lines}・点 ${R.all.points}・束の中の点 ${R.all.fractionOfPointsInBundles?.toFixed(4)}・束ごと ${JSON.stringify(R.all.bundles)}`);
            console.log(`  座標の変換を外した場合（負例）: 束の中の点 ${R.allWithoutConversion.fractionOfPointsInBundles?.toFixed(4)}・束ごと ${JSON.stringify(R.allWithoutConversion.bundles)}`);
            check(R.all.lines === g.lines && R.header.count === String(g.lines) && R.header.datatype === "Float32LE", `🔴 別実装で読んだ本数が、画面の ${g.lines} 本と一致`, R.header);
            check(R.header.selection === "all" && R.header.fa_min === "0.2" && R.header.max_angle_deg === "45" && R.header.min_length_mm === "20" && R.header.max_length_mm === "300" && Number(R.header.step_size) === g.step && /^vis-tractography /.test(R.header.generator ?? ""),
              "ヘッダーに追跡の条件とプラグインの版が入っている", R.header);
            check(Math.abs(R.all.medianMm! - g.median) <= 0.05 && Math.abs(R.all.maxMm! - g.max) <= 0.05, `長さの中央・最大が、画面の ${g.median}・${g.max} mm と一致`, [R.all.medianMm, R.all.maxMm]);
            const names = Object.keys(R.all.bundles).sort();
            check(names.join(",") === "2,3,4" && names.every((k) => near(R.all.bundles[k].lines, ref.bundles[k].lines, 0.01) && Math.abs(R.all.bundles[k].lengthMedianMm - truth.bundles[k].lengthMm) <= truth.spacing),
              "🔴 ファイルの線は 3 つの束の位置にあり（束の外だけの線 0 本）、束ごとの本数が参照実装と 1% 以内、長さの中央が真値と 1 画素以内", R.all.bundles);
            // 追跡は、補間した FA が下限を切る所（束の縁から 1 画素以内）で止まる。座標が正しければ、束から 1 画素より離れた点は無い。
            check(R.all.pointsNotWithinOneVoxelOfBundles === 0, `🔴 ファイルの全 ${R.all.points} 点が、真値の束から 1 画素以内にある（座標が正しい）`, { outside: R.all.pointsNotWithinOneVoxelOfBundles, inBundleVoxels: R.all.fractionOfPointsInBundles });
            const neg = R.allWithoutConversion;
            console.log(`  負例で束から 1 画素より離れた点: ${neg.pointsNotWithinOneVoxelOfBundles} / ${neg.points}`);
            check(neg.pointsNotWithinOneVoxelOfBundles > 0.5 * neg.points && (neg.bundles["2"]?.lines ?? 0) < 0.5 * ref.bundles["2"].lines,
              "🔴 負例: 座標の変換（LPS → 装置座標）を外したファイルは、同じ照合で落ちる", { outside: neg.pointsNotWithinOneVoxelOfBundles, points: neg.points, bundles: neg.bundles });
            if (R.selected) {
              check(R.selected.lines === incLines && R.selected.header?.selection === "selected" && Object.keys(R.selected.bundles).join(",") === "3",
                `🔴 絞り込み後のファイルは ${incLines} 本で、すべて束 B の線`, { lines: R.selected.lines, bundles: R.selected.bundles, header: R.selected.header });
            }
            const v = R.vtk!;
            console.log(`  vtk: ${JSON.stringify(v)}`);
            check(v.lines === g.lines && v.points === R.all.points && v.pointsPerLineMatchTck && v.indicesAreSequential, "🔴 vtk を別実装で読むと、本数・点数・線ごとの点数が tck と同じ", v);
            check(v.maxAbsDiffFromTckAsLpsMm !== null && v.maxAbsDiffFromTckAsLpsMm < 1e-4 && /SPACE=LPS/.test(v.header), "🔴 vtk の座標は LPS（tck の x・y の符号を入れ替えたものと一致）で、ヘッダーに SPACE=LPS がある", v);
            check(v.maxAbsDiffFromTckRawMm !== null && v.maxAbsDiffFromTckRawMm > 10, "負例: vtk の座標は、tck の座標そのまま（符号を入れ替えない）とは一致しない", v.maxAbsDiffFromTckRawMm);
            saved = { allTck, nibTck: fs.existsSync(nibTck) ? nibTck : null, lines: g.lines, median: g.median, max: g.max, frontImage: front, nib: R.nibWritten ?? null };
          }
        }
        // 2D の重ね描き（方向色の画像に、このスライスを通る線維束）
        await t("dir-tracts-toggle").check();
        await t("dir-view").scrollIntoViewIfNeeded();
        await viewer.waitForTimeout(500);
        await t("dir-view").screenshot({ path: path.join(OUT_DIR, "7-2d-tracts.png") });
        await t("dir-tracts-toggle").uncheck();
      }
    }

    if (saved) {
      const S = saved as NonNullable<typeof saved>;
      console.log("\n[L] 窓を閉じて開き直し、ファイルから読み込む（テンソルを計算していない状態 → 計算した状態）");
      await win.locator(".graphy-plugin-window__close").click();
      await viewer.waitForFunction(() => document.querySelectorAll(".graphy-plugin-window").length === 0, undefined, { timeout: 15_000 });
      await viewer.getByTestId("viewer2d-menu-analysis").click();
      await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
      await t("run").waitFor({ state: "visible", timeout: 15_000 });
      check((await t("view3d-box").isHidden()) && (await t("tract-save").isDisabled()), "開き直した窓には、前の線維束が無い（保存したファイルだけが残る）");
      const load = async (file: string, replace: boolean) => {
        const before = await fileStatus();
        await t("tract-load").scrollIntoViewIfNeeded();
        const t0 = Date.now();
        await t("tract-load").setInputFiles(file);
        if (replace) {
          await t("tract-replace").waitFor({ state: "visible", timeout: 10_000 });
          console.log(`  置き換えの確認: ${await t("tract-replace").textContent()}`);
          await t("tract-replace-ok").click();
        }
        await viewer.waitForFunction((b) => {
          const e = document.querySelector('.graphy-plugin-window [data-testid="tract-file-status"]');
          return !!e && e.textContent !== b && e.textContent !== "" && (document.querySelector('.graphy-plugin-window [data-testid="progress"]') as HTMLElement).hidden;
        }, before, { timeout: 120_000 });
        const text = await fileStatus();
        console.log(`  読み込み（${path.basename(file)}、${((Date.now() - t0) / 1000).toFixed(1)} 秒）: ${text}`);
        return text;
      };
      const parse = (text: string) => {
        const m = /線 (\d+) 本、長さは中央 ([\d.]+) mm・最大 ([\d.]+) mm。/.exec(text);
        return m ? { lines: +m[1], median: +m[2], max: +m[3] } : null;
      };
      const sumText = async () => (await t("sel-summary").textContent()) ?? "";
      const l1 = await load(S.allTck, false);
      const p1 = parse(l1);
      check(!!p1 && p1.lines === S.lines && p1.median === S.median && p1.max === S.max && /^読み込みました（all\.tck）。/.test(l1), `🔴 テンソルなしで読み込める: 線 ${S.lines} 本、長さの中央 ${S.median}・最大 ${S.max} mm が保存前と同じ`, l1);
      check(new RegExp(`全 ${S.lines} 本のうち、条件に合う線 ${S.lines} 本。3D に描いた線 ${S.lines} 本`).test(await sumText()), "読み込んだ線を 3D に全部描いた", await sumText());
      check(!/種|止まった理由/.test(l1), "ファイルに無い内訳（種・止まった理由）は表示しない", l1);
      check((await t("load-regions").isDisabled()) && (await t("slice-axis").inputValue()) === "none", "テンソルが無い間は、断面と領域での絞り込みは使えない");
      await t("view3d-box").scrollIntoViewIfNeeded();
      await t("view-front").click();
      await viewer.waitForTimeout(600);
      await t("view3d-box").screenshot({ path: path.join(OUT_DIR, "9-3d-loaded-no-tensor.png") });
      const lab = (await Promise.all(["lab-right", "lab-left", "lab-up", "lab-down"].map((id) => t(id).textContent()))).join("");
      check(lab === "LRSI", "向きの表示が出る（前から = LRSI）", lab);

      // テンソルを計算する（既定のまま）。ファイルの線は残り、計算した画像の範囲の中にあると出る。
      await t("add-current").scrollIntoViewIfNeeded();
      await t("add-current").click();
      await viewer.waitForFunction((n) => document.querySelectorAll('.graphy-plugin-window [data-testid="input-row"]').length === n, nVol, { timeout: 120_000 });
      await viewer.waitForFunction(() => !(document.querySelector('.graphy-plugin-window [data-testid="run"]') as HTMLButtonElement).disabled, undefined, { timeout: 20_000 });
      await t("run").click();
      await viewer.waitForFunction(() => !!document.querySelector('.graphy-plugin-window [data-testid="msg-ok"], .graphy-plugin-window [data-testid="msg-err"]') && (document.querySelector('.graphy-plugin-window [data-testid="progress"]') as HTMLElement).hidden, undefined, { timeout: 300_000 });
      check((await t("msg-err").count()) === 0, "（前提）開き直した窓で計算が通る", await t("status-box").innerText());
      const l2 = await fileStatus();
      console.log(`  計算の後: ${l2}`);
      check(/線はすべて、計算した画像の範囲の中にあります。$/.test(l2) && new RegExp(`全 ${S.lines} 本のうち`).test(await sumText()), "🔴 計算しても読み込んだ線は残り、線はすべて画像の範囲の中、と出る", l2);
      await t("view3d-box").scrollIntoViewIfNeeded();
      const again = await frontImage();
      await t("view3d-box").screenshot({ path: path.join(OUT_DIR, "9-3d-loaded-front-lines.png") });
      check(again === S.frontImage, "🔴 読み込んだ線の 3D 表示（前から・断面なし）が、保存前の画像と画素まで同じ", { same: again === S.frontImage, sizes: [again.length, S.frontImage.length] });
      await t("slice-axis").selectOption("2");
      await viewer.waitForTimeout(600);
      await t("view3d-box").screenshot({ path: path.join(OUT_DIR, "9-3d-loaded-front.png") });

      if (S.nibTck && S.nib) {
        // 別の書き手（nibabel）が作った tck を読む。
        const l3 = await load(S.nibTck, true);
        const p3 = parse(l3);
        check(!!p3 && p3.lines === S.nib.lines && Math.abs(p3.median - S.nib.medianMm) <= 0.05 && Math.abs(p3.max - S.nib.maxMm) <= 0.05 && /範囲の中にあります/.test(l3),
          `🔴 別の書き手（nibabel）の tck を読める: 線 ${S.nib.lines} 本、長さの中央 ${S.nib.medianMm.toFixed(1)}・最大 ${S.nib.maxMm.toFixed(1)} mm`, l3);
        await t("view3d-box").scrollIntoViewIfNeeded();
        await viewer.waitForTimeout(600);
        await t("view3d-box").screenshot({ path: path.join(OUT_DIR, "9-3d-loaded-nibabel.png") });
      } else console.log("  【未達】別の書き手の tck が無いので、その読み込みは確かめていない。");

      // 負例: 座標の変換を外した版に当たるファイル（x・y の符号を戻したもの）は、範囲の外の点がある、と注意が出る。
      const bad = path.join(path.dirname(S.allTck), "all-wrong-frame.tck");
      {
        const buf = Buffer.from(fs.readFileSync(S.allTck));
        const off = Number(/file: \. (\d+)/.exec(buf.subarray(0, 2000).toString("latin1"))![1]);
        for (let o = off; o + 12 <= buf.length; o += 12) {
          if (!Number.isFinite(buf.readFloatLE(o))) continue; // 線の区切り（NaN）と終わりの印（Inf）はそのまま
          buf.writeFloatLE(-buf.readFloatLE(o), o);
          buf.writeFloatLE(-buf.readFloatLE(o + 4), o + 4);
        }
        fs.writeFileSync(bad, buf);
      }
      const l4 = await load(bad, true);
      check(new RegExp(`^読み込みました（all-wrong-frame\\.tck）。線 ${S.lines} 本`).test(l4), "（前提）座標の向きを誤ったファイルも、形式は正しいので読める", l4);
      await t("view3d-box").scrollIntoViewIfNeeded();
      const wrong = await frontImage();
      await t("view3d-box").screenshot({ path: path.join(OUT_DIR, "9-3d-loaded-wrong-frame.png") });
      check(wrong !== S.frontImage, "🔴 負例: 座標の向きを誤ったファイルの 3D 表示は、保存前の画像と一致しない", { same: wrong === S.frontImage });
      await t("slice-axis").selectOption("2");

      // 負例: 途中で切れたファイルは、理由を出して読まない（前の線は残す）。
      const cut = path.join(path.dirname(S.allTck), "all-truncated.tck");
      fs.writeFileSync(cut, fs.readFileSync(S.allTck).subarray(0, fs.statSync(S.allTck).size - 24));
      const beforeCut = await sumText();
      const l5 = await load(cut, true);
      check(/^読み込めません（all-truncated\.tck）: 終わりの印（Inf）がありません/.test(l5) && (await sumText()) === beforeCut, "🔴 負例: 途中で切れたファイルは理由を出して読まず、前の線を残す", { l5, summary: await sumText() });
      await viewer.screenshot({ path: path.join(OUT_DIR, "9-tract-load.png") });
    }

    if (SKIP_SAVE) {
      console.log("\n（DTI_SKIP_SAVE=1: 保存の検査は省いた）");
      return summary();
    }

    console.log("\n[4] FA・MD・AD・RD を 2 巡保存する（保存したファイルは別途 pydicom で検査する）");
    const saveAll = async (label: string) => {
      await t("save").scrollIntoViewIfNeeded();
      await t("save").click();
      let confirms = 0;
      for (let i = 0; i < 400; i++) {
        const text = (await t("status-box").innerText().catch(() => "")) ?? "";
        const idle = await t("progress").isHidden();
        if (idle && /保存しました|保存できません|キャンセル|保存しません/.test(text)) break;
        const btn = viewer.getByTestId("plugin-save-confirm-button");
        if (await btn.isVisible().catch(() => false)) {
          if (confirms === 0) await viewer.screenshot({ path: path.join(OUT_DIR, `3-save-confirm-${label}.png`) });
          await btn.click();
          confirms++;
        }
        await viewer.waitForTimeout(300);
      }
      const text = ((await t("status-box").innerText()) ?? "").replace(/\n+/g, " / ");
      console.log(`  ${label}: 確認 ${confirms} 回 / ${text}`);
      const m = /保存しました（FA (\d+) 枚、MD (\d+) 枚、AD (\d+) 枚、RD (\d+) 枚）/.exec(text);
      check(!!m && m.slice(1).every((x) => Number(x) === nz) && confirms === 4, `🔴 ${label}: 4 本を保存できた（各 ${nz} 枚、確認 4 回）`, text);
    };
    // 保存完了の直後は索引が追いついていないことがある。枚数が揃うまで待つ。
    const waitNew = async (exclude: Set<string>): Promise<SeriesDto[]> => {
      let last: SeriesDto[] = [];
      for (let i = 0; i < 60; i++) {
        last = (await listSeries()).filter((x) => !exclude.has(x.seriesInstanceUid));
        if (last.length === 4 && last.every((x) => x.numberOfInstances === nz)) break;
        await viewer.waitForTimeout(500);
      }
      return last;
    };
    const before = new Set((await listSeries()).map((x) => x.seriesInstanceUid));
    await saveAll("1 巡目");
    const round1 = await waitNew(before);
    check(round1.length === 4, "派生シリーズが 4 本増える（1 巡目）", round1.map((a) => `${a.seriesNumber} ${a.seriesDescription} ${a.numberOfInstances}`));
    const ids1 = new Set([...before, ...round1.map((x) => x.seriesInstanceUid)]);
    await saveAll("2 巡目");
    const round2 = await waitNew(ids1);
    check(round2.length === 4, "派生シリーズがさらに 4 本増える（2 巡目）", round2.map((a) => `${a.seriesNumber} ${a.seriesDescription} ${a.numberOfInstances}`));

    const SAVED = path.join(OUT_DIR, "saved");
    for (const [round, list] of [["r1", round1], ["r2", round2]] as const) {
      for (const a of list) {
        const dir = path.join(SAVED, round, (a.seriesDescription ?? a.seriesInstanceUid).replace(/[^\w.-]+/g, "_"));
        fs.mkdirSync(dir, { recursive: true });
        const sops = (await (await fetch(`${base}/api/studies/${studyUid}/series/${a.seriesInstanceUid}/instances`)).json()) as { sopInstanceUid: string }[];
        for (const [i, o] of sops.entries()) {
          const r = await fetch(`${base}/api/studies/${studyUid}/series/${a.seriesInstanceUid}/instances/${o.sopInstanceUid}/file`);
          fs.writeFileSync(path.join(dir, `${String(i + 1).padStart(2, "0")}.dcm`), Buffer.from(await r.arrayBuffer()));
        }
      }
    }
    console.log(`  保存ファイルの出力先: ${SAVED}`);

    console.log("\n[5] 保存した FA・MD を 2D ビューアで開いて、見え方を目で確かめる");
    await mainPage.reload({ waitUntil: "domcontentloaded" });
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(mainPage, createStepRecorder());
    await mainPage.waitForTimeout(1500);
    for (const key of ["FA", "MD"]) {
      const target = round1.find((x) => new RegExp(`DTI ${key} `).test(x.seriesDescription ?? ""));
      const row = target ? mainPage.locator(`[data-testid="series-row-${target.seriesInstanceUid}"]`) : null;
      if (row && (await row.count()) > 0) {
        await row.click();
        await mainPage.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
        await mainPage.waitForTimeout(2500);
        // 先頭のスライスは物体の端で何も写らないので、束 B が最も多く写るスライスへ移してから撮る。
        const zs = mainPage.getByTestId("dim-slider-z");
        if ((await zs.count()) > 0) {
          await zs.first().fill(String(perSlice.indexOf(Math.max(...perSlice))));
          await mainPage.waitForTimeout(1500);
        } else console.log("  【未達】プレビューのスライスを移せなかった（スライダーが無い）");
        await mainPage.screenshot({ path: path.join(OUT_DIR, `4-saved-${key}.png`) });
      } else console.log(`  【未達】${key} の保存済みシリーズを一覧から開けなかった`);
    }
  } finally {
    await driver.stop().catch(() => undefined);
  }
  return summary();
}

main().then((n) => process.exit(n)).catch((e) => { console.error(e); process.exit(1); });
