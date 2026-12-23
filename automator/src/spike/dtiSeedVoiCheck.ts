/*
 * DTI プラグインの実アプリ検査: 領域の中に密に種を置く追跡・線維束の Mask 化・vtk の読み込み・Mask の AI ツール（MCP 経由）。
 *
 * 合成ファントム（DTI_PHANTOM。束 A・B・C の位置と向きが既知）:
 *   [1] 既定のまま（種の置き方を触らない）計算・全脳の追跡。束 B に円の ROI を置き、全脳の線のうち通る本数を控える。
 *   [S] 種の置き方を「領域の中」にして、その ROI の中に 1 画素あたり 8 個の種を置いて追跡。種・本数・長さを参照実装
 *       （scripts/dti-track-reference.py --seed-roi。プラグインとは別に書いた実装）と突き合わせる。
 *       線を本体の 3D ビューアへ出し、点がすべて束 B から 1 画素以内にあること。負例: 組織の外の ROI では種が置けない。
 *   [V] ［Mask にする］: 本体から読み直した Mask（別の補助プラグインが listSegments・loadSegmentMask で読む）の画素数が
 *       画面の数と一致。前景がすべて束 B から 1 画素以内。負例: 左右の鏡映・1 スライスずらした Mask は外れる。押し直しで置き換わる。
 *   [M] MCP: 既定では tractography_show_voi が出ない・呼べない。公開後、戻りの画素数が画面と一致し、Mask が実在する。患者の値 0 件。
 *   [F] vtk: 書き出した vtk を読み戻すと本数が一致。座標系の宣言を消したファイルは、選ぶまで読まない。
 * 実データ（DTI_SRC と DTI_ROI="列,行,スライス,半径mm"）: ROI を 1 つ置いて 1 画素あたり 27 個で追跡し、所要時間・本数を記録して撮影する
 *   （真値が無いので、位置の合否は付けない）。
 *
 * 実行:  cd automator && DTI_PHANTOM=<dwi/ と truth.json を持つフォルダ> npx tsx src/spike/dtiSeedVoiCheck.ts
 *        cd automator && DTI_SRC=<DICOM のフォルダ> DTI_ROI=40,40,20,10 npx tsx src/spike/dtiSeedVoiCheck.ts
 *   前提: プラグインの ui.js（ビルド済み）、backend jar、desktop/mcp/run.cjs（frontend で npm run build:mcp）。JDK を PATH に足す。
 *   DTI_PORT_BASE で専用ポート、DTI_TAG で出力フォルダ、DTI_PLUGIN_DIR でプラグインの場所、DTI_EXPECT_WHOLE="種,線" で全脳の数の固定値。
 * 結果は 合格・失敗・未達 に分けて数える。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";

const TAG = process.env.DTI_TAG ?? "run";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "dti-seed-voi", TAG);
const PLUGIN_ID = "vis-tractography";
const PLUGIN_DIR = process.env.DTI_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-tractography");
const PH = process.env.DTI_PHANTOM;
const P0 = Number(process.env.DTI_PORT_BASE ?? 28745);
const PORTS = { http: P0, scp: P0 + 1, vite: P0 + 2 };
const TOOL = `plugin__${PLUGIN_ID}__`;

const failures: string[] = [];
const unreached: string[] = [];
const measured: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 600)}`}`);
    failures.push(label);
  }
}
function notReached(label: string, why: string): void {
  console.log(`  [未達] ${label} — ${why}`);
  unreached.push(label);
}
function note(text: string): void {
  console.log(`  [計測] ${text}`);
  measured.push(text);
}

interface Truth {
  dims: [number, number, number];
  labels: number[];
  bvals: number[];
  fiberIndex: number[];
  spacing: number;
  iop: number[];
  ipp0: [number, number, number];
  sliceStep: [number, number, number];
}
interface TrackRef {
  aggregate: { seeds: number; lines: number; tooShort: number; medianMm: number; maxMm: number };
  roi: { linesThrough: number } | null;
  voi: { voxels: number; byLabel: Record<string, number> };
}
type LinesState = { id: string; lineCount: number; samples: { line: number; points: number[][] }[] };
type SegRead = { label: string | null; segmentLabel: string | null; voxelCount: number; cols: number; rows: number; slices: { ipp: number[] | null; on: number[] }[] };

/** 検査用の補助プラグイン: ROI を 1 つ作る（host.createRoi）／いまの Mask を本体から読む（listSegments・loadSegmentMask）。 */
const HELPER_ID = "dti-roi-helper";
const HELPER_UI = `export function activate(host) {
  const r = window.__dtiReq;
  (async () => {
    if (r.kind === "segments") {
      const out = [];
      for (const s of host.listSegments()) {
        const m = await host.loadSegmentMask(s.tileId, s.segmentationId, s.segmentIndex);
        const slices = [];
        for (const sl of (m ? m.slices : [])) {
          const px = await host.getPixelData(s.tileId, { sliceIndex: sl.sliceIndex });
          const on = [];
          for (let i = 0; i < sl.data.length; i++) if (sl.data[i]) on.push(i);
          if (on.length) slices.push({ ipp: px ? px.ipp : null, on });
        }
        out.push({ label: s.label, segmentLabel: s.segmentLabel, voxelCount: m ? m.voxelCount : -1, cols: m ? m.cols : 0, rows: m ? m.rows : 0, slices });
      }
      window.__dtiRes = { ok: true, segments: out };
      return;
    }
    const t = host.getTargets().find((x) => x.seriesUid === r.seriesUid);
    if (!t) { window.__dtiRes = { ok: false, reason: "no-target" }; return; }
    let best = r.sliceIndex ?? -1, bestD = 0;
    if (best < 0) {
      bestD = Infinity;
      for (let z = 0; z < r.nz; z++) {
        const px = await host.getPixelData(t.tileId, { sliceIndex: z });
        const d = Math.hypot(px.ipp[0] - r.sliceIpp[0], px.ipp[1] - r.sliceIpp[1], px.ipp[2] - r.sliceIpp[2]);
        if (d < bestD) { bestD = d; best = z; }
      }
    }
    host.goTo(t.tileId, { sliceIndex: best });
    await new Promise((f) => setTimeout(f, 1500));
    window.__dtiRes = { ...host.createRoi(t.tileId, r.req), sliceIndex: best, sliceDistMm: bestD };
  })().catch((e) => { window.__dtiRes = { ok: false, reason: String(e) }; });
}
export default { activate };
`;

async function main(): Promise<number> {
  const SRC = process.env.DTI_SRC;
  const real = !PH && !!SRC;
  const input = real ? SRC! : PH ? path.join(PH, "dwi") : "";
  if (!input || !fs.existsSync(input) || (!real && !fs.existsSync(path.join(PH!, "truth.json"))) || !fs.existsSync(path.join(PLUGIN_DIR, "ui.js"))) {
    console.log("【未達】入力が足りません（DTI_PHANTOM か DTI_SRC / プラグインの ui.js）。合格ではありません。");
    return 2;
  }
  if (real && !/^\d+,\d+,\d+,\d+(\.\d+)?$/.test(process.env.DTI_ROI ?? "")) {
    console.log("【未達】実データでは DTI_ROI=列,行,スライス,半径mm が要ります。合格ではありません。");
    return 2;
  }
  if (!fs.existsSync(path.join(AUTOMATOR_ROOT, "..", "desktop", "mcp", "run.cjs"))) {
    console.log("【未達】desktop/mcp/run.cjs がありません（frontend で npm run build:mcp）。合格ではありません。");
    return 2;
  }
  const truth = real ? null : (JSON.parse(fs.readFileSync(path.join(PH!, "truth.json"), "utf8")) as Truth);
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const [id, files] of [[PLUGIN_ID, null], [HELPER_ID, HELPER_UI]] as const) {
    const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", id);
    fs.rmSync(dst, { recursive: true, force: true });
    fs.mkdirSync(dst, { recursive: true });
    if (files === null) {
      for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, n), path.join(dst, n));
    } else {
      fs.writeFileSync(path.join(dst, "plugin.json"), JSON.stringify({
        id, name: "DTI ROI helper (test only)", version: "0.0.1", engines: { graphy: ">=0.6.1" }, description: "test helper", author: "test",
        license: "UNLICENSED", contributes: ["viewer2d.menu"], ui: "ui.js", permissions: ["read-pixels"],
      }));
      fs.writeFileSync(path.join(dst, "ui.js"), files);
    }
  }
  console.log(`  プラグインの ui.js: ${fs.statSync(path.join(PLUGIN_DIR, "ui.js")).mtime.toISOString()}`);

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "dti-seed-ud-"));
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: true, allowViewerEdit: false, pluginTools: [] }));
  const driver = new DesktopDriver(PORTS, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  let mcp: McpStdio | null = null;
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [input]);
    check(imp.failed === 0 && imp.imported > 0 && (real || imp.imported === truth!.bvals.length * truth!.dims[2]), `（前提）${imp.imported} 枚を取り込めた`, imp);
    const base = `http://localhost:${driver.ports.http}`;
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string; patientName?: string; patientId?: string }[];
    const studyUid = studies[0].studyInstanceUid;
    const series = (await (await fetch(`${base}/api/studies/${studyUid}/series`)).json()) as { seriesInstanceUid: string }[];
    const srcUid = series[0].seriesInstanceUid;
    const phi = [studies[0].patientName, studies[0].patientId, studyUid, srcUid].filter((v): v is string => typeof v === "string" && v.trim().length >= 3);

    const mainPage = driver.page;
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await mainPage.reload({ waitUntil: "domcontentloaded" });
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(mainPage, createStepRecorder());
    await mainPage.locator(`[data-testid="series-row-${srcUid}"]`).click();
    await mainPage.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await mainPage.waitForTimeout(1500);
    const viewer: Page = await driver.waitForNewPage(() => mainPage.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2500);
    await viewer.setViewportSize({ width: 1900, height: 1150 });
    viewer.on("console", (m) => { if (m.type() === "error") console.log(`  [viewer error] ${m.text().slice(0, 300)}`); });

    /** 補助プラグインを 1 回動かして、結果を受け取る。 */
    const helper = async <T>(req: Record<string, unknown>): Promise<T> => {
      await viewer.evaluate((r) => { const w = window as unknown as { __dtiReq: unknown; __dtiRes?: unknown }; w.__dtiReq = r; delete w.__dtiRes; }, req);
      await viewer.getByTestId("viewer2d-menu-plugins").click();
      // メニューの項目は、開いているプラグインの窓の下に隠れることがあるので、位置に依らずに押す。
      await viewer.getByTestId(`plugin-item-${HELPER_ID}`).evaluate((el) => (el as HTMLElement).click());
      await viewer.waitForFunction(() => !!(window as unknown as { __dtiRes?: unknown }).__dtiRes, undefined, { timeout: 60_000 });
      await viewer.keyboard.press("Escape").catch(() => undefined);
      return viewer.evaluate(() => (window as unknown as { __dtiRes: unknown }).__dtiRes) as Promise<T>;
    };
    const segments = async () => (await helper<{ ok: boolean; segments: SegRead[] }>({ kind: "segments" })).segments;

    console.log("\n[1] プラグインの窓で、既定のまま計算して全脳を追跡する（種の置き方は触らない）");
    await viewer.getByTestId("viewer2d-menu-analysis").click();
    await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
    const win = viewer.locator(".graphy-plugin-window").last();
    const t = (id: string) => win.locator(`[data-testid="${id}"]`);
    const inWin = (id: string) => `.graphy-plugin-window [data-testid="${id}"]`;
    await t("add-current").click();
    await viewer.waitForFunction((sel) => document.querySelectorAll(sel).length > 6, inWin("input-row"), { timeout: 120_000 });
    await viewer.waitForFunction((sel) => !(document.querySelector(sel) as HTMLButtonElement).disabled, inWin("run"), { timeout: 30_000 });
    await t("run").click();
    await viewer.waitForFunction(() => !!document.querySelector('.graphy-plugin-window [data-testid="msg-ok"], .graphy-plugin-window [data-testid="msg-err"]'), undefined, { timeout: 300_000 });
    check((await t("msg-err").count()) === 0, "🔴 計算が通る", await t("status-box").innerText());
    await viewer.waitForTimeout(2500);
    check((await t("seed-mode").inputValue()) === "whole" && (await t("seed-box").isHidden()) && ((await t("track").textContent()) ?? "") === "全脳を追跡", "既定の種の置き方は全脳（領域の欄は出ていない）");
    check(await t("tract-voi").isDisabled(), "線が無い間、［Mask にする］は無効");
    const trackText = async () => (await t("track-status").textContent()) ?? "";
    /** 追跡のボタンを押して、状態の文が変わるまで待つ。 */
    const runTrack = async (): Promise<{ text: string; ms: number }> => {
      const before = await trackText();
      const t0 = Date.now();
      await t("track").scrollIntoViewIfNeeded();
      await t("track").click();
      await viewer.waitForFunction(([sel, b]) => { const s = document.querySelector(sel)?.textContent ?? ""; return s !== b && /追跡しました|追跡できません/.test(s); }, [inWin("track-status"), before] as const, { timeout: 600_000 });
      await viewer.waitForFunction((sel) => (document.querySelector(sel) as HTMLElement).hidden, inWin("progress"), { timeout: 60_000 });
      return { text: await trackText(), ms: Date.now() - t0 };
    };
    const parse = (s: string) => {
      const m = /種 (\d+) 個 → 線 (\d+) 本（長さの下限未満で除いた (\d+) 本）。(?: 長さは中央 ([\d.]+) mm、最大 ([\d.]+) mm。)?/.exec(s);
      return m ? { seeds: +m[1], lines: +m[2], short: +m[3], median: m[4] ? +m[4] : NaN, max: m[5] ? +m[5] : NaN } : null;
    };
    const w0 = await runTrack();
    const whole = parse(w0.text);
    check(!!whole && whole.lines > 0 && !/領域/.test(w0.text), "🔴 全脳の追跡が通る", w0.text);
    if (!whole) throw new Error("追跡できないので、続きは確かめられない");
    console.log(`  全脳: ${JSON.stringify(whole)}（${w0.ms} ms）`);
    const fixed = process.env.DTI_EXPECT_WHOLE?.split(",").map(Number);
    if (fixed) check(whole.seeds === fixed[0] && whole.lines === fixed[1], `既定のまま通した全脳の数が、前の段と同じ（種 ${fixed[0]}・線 ${fixed[1]}）`, whole);
    else notReached("全脳の数が前の段と同じこと", "DTI_EXPECT_WHOLE の指定なし");
    const sumText = async () => (await t("sel-summary").textContent()) ?? "";
    const matched = async () => Number(/条件に合う線 (\d+) 本/.exec(await sumText())?.[1] ?? NaN);

    // ---- ROI を置く ----
    const RAD = real ? Number(process.env.DTI_ROI!.split(",")[3]) : 12;
    let roiArgs = "";
    let nearB: Set<number> | null = null, ownB: number[] = [];
    let toLin: ((ipp: number[], col: number, row: number, dk?: number, mirror?: boolean, di?: number) => number) | null = null;
    let linOfPoint: ((p: number[]) => number) | null = null;
    let made: { ok: boolean; reason?: string; sliceIndex?: number };
    let outsideReq: Record<string, unknown> | null = null;
    if (truth) {
      const [nx, ny, nz] = truth.dims;
      const n3 = (v: number[]) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
      const row = truth.iop.slice(0, 3), col = truth.iop.slice(3, 6), nrm = n3(truth.sliceStep), dz = Math.hypot(...truth.sliceStep);
      const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const lin = (i: number, j: number, k: number) => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? -1 : i + j * nx + k * nx * ny);
      const idx = (p: number[]) => { const d = [p[0] - truth.ipp0[0], p[1] - truth.ipp0[1], p[2] - truth.ipp0[2]]; return [Math.round(dot(d, row) / truth.spacing), Math.round(dot(d, col) / truth.spacing), Math.round(dot(d, nrm) / dz)]; };
      linOfPoint = (p) => { const q = idx(p); return lin(q[0], q[1], q[2]); };
      // Mask の画素（列・行）とスライスの位置（IPP）→ 真値の格子の画素。Mask は入力の格子そのものなので、列 = i・行 = j。
      toLin = (ipp, c, r, dk = 0, mirror = false, di = 0) => lin((mirror ? nx - 1 - c : c) + di, r, idx(ipp)[2] + dk);
      ownB = truth.fiberIndex.filter((v) => truth.labels[v] === 3);
      nearB = new Set<number>();
      for (const v of ownB) {
        const i = v % nx, j = Math.floor(v / nx) % ny, k = Math.floor(v / (nx * ny));
        for (let c = -1; c <= 1; c++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) nearB.add(lin(i + a, j + b, k + c));
      }
      const cv = ownB[Math.floor(ownB.length / 2)];
      const ci = cv % nx, cj = Math.floor(cv / nx) % ny, ck = Math.floor(cv / (nx * ny));
      roiArgs = `${ci},${cj},${ck},${RAD},${RAD}`;
      const at = (i: number, j: number, k: number) => [0, 1, 2].map((r) => truth.ipp0[r] + i * truth.spacing * truth.iop[r] + j * truth.spacing * truth.iop[3 + r] + k * truth.sliceStep[r]);
      const sliceIpp = at(0, 0, ck);
      made = await helper({ kind: "roi", seriesUid: srcUid, nz, sliceIpp, req: { tool: "EllipticalROI", centerLps: at(ci, cj, ck), radiiMm: [RAD, RAD], label: "bundle B" } });
      // 組織の外（ラベル 0）の画素を、同じスライスで探す（負例の ROI 用）。
      let oi = -1, oj = -1;
      for (let j = 3; j < ny - 3 && oi < 0; j++) for (let i = 3; i < nx - 3; i++) {
        let all0 = true;
        for (let b = -2; b <= 2 && all0; b++) for (let a = -2; a <= 2; a++) if (truth.labels[lin(i + a, j + b, ck)] !== 0) { all0 = false; break; }
        if (all0) { oi = i; oj = j; break; }
      }
      if (oi >= 0) outsideReq = { kind: "roi", seriesUid: srcUid, nz, sliceIpp, req: { tool: "EllipticalROI", centerLps: at(oi, oj, ck), radiiMm: [4, 4], label: "outside" } };
    } else {
      const [ri, rj, rk] = process.env.DTI_ROI!.split(",").map(Number);
      made = await helper({ kind: "roi", seriesUid: srcUid, sliceIndex: rk, req: { tool: "EllipticalROI", centerPx: [ri, rj], radiiMm: [RAD, RAD], label: "seed" } });
    }
    check(made.ok, "（前提）検査から ROI を作れた", made);
    if (!made.ok) throw new Error("ROI を作れないので、続きは確かめられない");
    await viewer.screenshot({ path: path.join(OUT_DIR, "1-roi-on-slice.png") });

    // 全脳の線のうち、ROI を通る本数（「あとで絞る」やり方）。
    await t("load-regions").scrollIntoViewIfNeeded();
    await t("load-regions").click();
    await viewer.waitForFunction((sel) => document.querySelectorAll(sel).length > 0, inWin("region-row"), { timeout: 20_000 });
    await t("region-role").first().selectOption("include");
    await viewer.waitForTimeout(500);
    const inc = await matched();
    console.log(`  全脳の線のうち ROI を通る線: ${inc} 本`);
    let refWhole: TrackRef | null = null, refSeed: TrackRef | null = null;
    const runRef = (args: string[]) => JSON.parse(execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "dti-track-reference.py"), path.join(PH!, "truth.json"), ...args], { encoding: "utf8", maxBuffer: 1 << 26 })) as TrackRef;
    const close = (a: number, b: number, rel: number) => Math.abs(a - b) <= Math.max(2, rel * b);
    if (truth) {
      refWhole = runRef(["--roi", roiArgs]);
      refSeed = runRef(["--seed-roi", roiArgs, "--seed-div", "2"]);
      check(close(whole.lines, refWhole.aggregate.lines, 0.01) && close(inc, refWhole.roi!.linesThrough, 0.02), `（前提）全脳の線 ${whole.lines} 本・ROI を通る線 ${inc} 本が、参照実装（${refWhole.aggregate.lines}・${refWhole.roi!.linesThrough}）と合う`);
    }
    await t("region-role").first().selectOption("off");
    await viewer.waitForTimeout(300);

    console.log("\n[S] 種の置き方を「領域の中」にして追跡する");
    await t("seed-mode").scrollIntoViewIfNeeded();
    await t("seed-mode").selectOption("regions");
    check(!(await t("seed-box").isHidden()) && (await t("track").isDisabled()) && ((await t("track").textContent()) ?? "") === "領域の中から追跡", "領域を選ぶまで、追跡のボタンは押せない");
    await t("seed-load-regions").click();
    await viewer.waitForFunction((sel) => document.querySelectorAll(sel).length > 0, inWin("seed-region-row"), { timeout: 20_000 });
    check((await t("seed-region-use").count()) === 1 && !(await t("seed-region-use").first().isChecked()), "領域の候補に ROI が 1 つ出る（既定では選ばれていない）", await t("seed-regions").innerText());
    await t("seed-region-use").first().check();
    check(!(await t("track").isDisabled()), "領域を選ぶと、追跡のボタンが押せる");
    if (real) await t("seed-density").selectOption("3");
    else {
      check((await t("seed-density").inputValue()) === "2", "密度の既定は 1 画素あたり 8 個");
      // 1 画素あたり 27 個でも、参照実装と合うこと（このあと既定の 8 個に戻して続ける）。
      await t("seed-density").selectOption("3");
      const d3 = await runTrack();
      const p3 = parse(d3.text);
      const r3 = runRef(["--seed-roi", roiArgs, "--seed-div", "3"]).aggregate;
      check(!!p3 && /1 画素あたり 27 個/.test(d3.text) && close(p3.seeds, r3.seeds, 0.02) && close(p3.lines, r3.lines, 0.02), `1 画素あたり 27 個: 種 ${p3?.seeds}・線 ${p3?.lines} が参照実装（${r3.seeds}・${r3.lines}）と 2% 以内`, d3.text);
      note(`同じ ROI を通る線の本数: 全脳を追跡してから絞る ${inc} 本／領域の中に 27 個ずつ ${p3?.lines} 本（${d3.ms} ms）`);
      await t("seed-density").selectOption("2");
    }
    await win.screenshot({ path: path.join(OUT_DIR, "2-seed-settings.png") });
    const s0 = await runTrack();
    const seeded = parse(s0.text);
    const per = real ? 27 : 8;
    check(!!seeded && new RegExp(`^領域 1 個の中に、1 画素あたり ${per} 個の種を置きました。追跡しました`).test(s0.text), `🔴 領域の中からの追跡が通る（1 画素あたり ${per} 個）`, s0.text);
    if (!seeded) throw new Error("領域の中から追跡できないので、続きは確かめられない");
    console.log(`  領域の中: ${JSON.stringify(seeded)}`);
    note(`領域の中の追跡（1 画素あたり ${per} 個、種 ${seeded.seeds} 個 → 線 ${seeded.lines} 本）: ボタンから結果まで ${s0.ms} ms`);
    check(seeded.lines + seeded.short === seeded.seeds, "線 + 除いた本数 = 種（種の数は、線を出し始めた点の数）", seeded);
    check((await matched()) === seeded.lines, "絞り込みの条件を外してあるので、条件に合う線が全部", await sumText());
    if (truth && refSeed) {
      const r = refSeed.aggregate;
      console.log(`  参照実装: ${JSON.stringify(r)}`);
      check(close(seeded.seeds, r.seeds, 0.02), `🔴 種の数 ${seeded.seeds} が参照実装 ${r.seeds} と 2% 以内（ROI は楕円を 64 角形で近似）`, seeded.seeds);
      check(close(seeded.lines, r.lines, 0.02), `🔴 線の本数 ${seeded.lines} が参照実装 ${r.lines} と 2% 以内`, seeded.lines);
      check(Math.abs(seeded.median - r.medianMm) <= truth.spacing && Math.abs(seeded.max - r.maxMm) <= truth.spacing, `長さ（中央 ${seeded.median}・最大 ${seeded.max} mm）が参照実装（${r.medianMm}・${r.maxMm}）と 1 画素以内`);
      // 本数の大小は合否にしない: まっすぐな束では、全脳の追跡でも束のどの画素の線も ROI を通る（線は束の長さの分だけある）。
      // 領域の中の種は、ROI を置いたスライス 1 枚分の画素にだけ置く。
      note(`同じ ROI を通る線の本数: 全脳を追跡してから絞る ${inc} 本／領域の中に 8 個ずつ ${seeded.lines} 本`);
    }
    // ⑦ で同じ ROI を「通過」にしても減らない（どの線も、種を置いた ROI を通る）。
    await t("load-regions").scrollIntoViewIfNeeded();
    await t("load-regions").click();
    await viewer.waitForTimeout(800);
    await t("region-role").first().selectOption("include");
    await viewer.waitForTimeout(500);
    check((await matched()) === seeded.lines, "どの線も、種を置いた ROI を通る（同じ ROI を「通過」にしても減らない）", await sumText());
    await t("region-role").first().selectOption("off");
    await viewer.waitForTimeout(300);

    // 線の位置: 本体の 3D ビューアへ出して、点を読む。
    await t("tract-show-host").scrollIntoViewIfNeeded();
    const v3d = await driver.waitForNewPage(() => t("tract-show-host").click(), (u) => u.includes("viewer3d"));
    await v3d.locator('[data-testid="viewer3d-mode-vr"]').waitFor({ timeout: 180_000 });
    await v3d.waitForFunction("window.__graphyDebug.getScene3dLines().length >= 1", null, { timeout: 120_000 });
    await v3d.waitForTimeout(3000);
    const st = (await v3d.evaluate("window.__graphyDebug.getScene3dLines(1000000)")) as LinesState[];
    const hostShown = Number(/表示しました（線 (\d+) 本）/.exec((await t("tract-host-status").textContent()) ?? "")?.[1] ?? NaN);
    check(st.length === 1 && st[0].lineCount === hostShown && hostShown > 0, `3D ビューアに線が出る（${hostShown} 本）`, st.map((s) => s.lineCount));
    if (truth && nearB && linOfPoint) {
      const pts = st[0].samples.flatMap((s) => s.points);
      const out = pts.filter((p) => !nearB!.has(linOfPoint!(p))).length;
      check(hostShown === seeded.lines && pts.length === 3 * seeded.lines && out === 0, `🔴 線の点（各線の先頭・中央・末尾の ${pts.length} 点）が、すべて束 B から 1 画素以内`, { out });
    }
    await v3d.screenshot({ path: path.join(OUT_DIR, "3-seeded-3d-ortho.png") });
    await v3d.getByTestId("viewer3d-mode-surface").click();
    await v3d.waitForTimeout(1200);
    await v3d.screenshot({ path: path.join(OUT_DIR, "4-seeded-3d-objects.png") });

    console.log("\n[V] ［Mask にする］");
    const voiText = async () => (await t("tract-voi-status").textContent()) ?? "";
    const pressVoi = async () => {
      const before = await voiText();
      await t("tract-voi").scrollIntoViewIfNeeded();
      await t("tract-voi").click();
      await viewer.waitForFunction(([sel, b]) => (document.querySelector(sel)?.textContent ?? "") !== b, [inWin("tract-voi-status"), before] as const, { timeout: 60_000 });
      await viewer.waitForFunction((sel) => (document.querySelector(sel) as HTMLElement).hidden, inWin("progress"), { timeout: 60_000 });
      return voiText();
    };
    const parseVoi = (s: string) => { const m = /出しました（(\d+) 画素、([\d.]+) mL。通る線が (\d+) 本以上の画素）/.exec(s); return m ? { voxels: +m[1], ml: +m[2], min: +m[3] } : null; };
    check((await segments()).length === 0, "（前提）Mask は、まだ 1 つも無い");
    check(!(await t("tract-voi").isDisabled()), "線があると、［Mask にする］が押せる");
    const v1text = await pressVoi();
    const v1 = parseVoi(v1text);
    check(!!v1 && v1.voxels > 0 && v1.min === 1, "🔴 Mask を出せる", v1text);
    if (!v1) throw new Error("Mask を出せないので、続きは確かめられない");
    const seg1 = await segments();
    const count = (s: SegRead) => s.slices.reduce((a, b) => a + b.on.length, 0);
    check(seg1.length === 1 && seg1[0].voxelCount === v1.voxels && count(seg1[0]) === v1.voxels, `🔴 本体から読み直した Mask の画素数が、画面の ${v1.voxels} 画素と一致（Mask は 1 つ）`, seg1.map((s) => [s.label, s.segmentLabel, s.voxelCount]));
    check(/線維束の VOI/.test(seg1[0]?.label ?? "") && /Tract VOI/.test(seg1[0]?.segmentLabel ?? ""), "Mask とセグメントに名前が付く", [seg1[0]?.label, seg1[0]?.segmentLabel]);
    if (truth && toLin && nearB && refSeed) {
      const vox = truth.spacing * truth.spacing * Math.hypot(...truth.sliceStep);
      check(Math.abs(v1.ml - (v1.voxels * vox) / 1000) <= 0.006, `体積 ${v1.ml} mL = 画素数 × 画素の体積（${((v1.voxels * vox) / 1000).toFixed(2)} mL）`);
      const cells = (dk = 0, mirror = false, di = 0) => seg1[0].slices.flatMap((sl) => sl.on.map((p) => toLin!(sl.ipp!, p % seg1[0].cols, Math.floor(p / seg1[0].cols), dk, mirror, di)));
      const fg = cells();
      const out = fg.filter((v) => !nearB!.has(v)).length;
      check(seg1[0].cols === truth.dims[0] && seg1[0].rows === truth.dims[1] && out === 0, `🔴 Mask の前景 ${fg.length} 画素が、すべて真値の束 B から 1 画素以内`, { out });
      const own = new Set(ownB);
      const covered = new Set(fg.filter((v) => own.has(v))).size;
      note(`Mask が覆った真値の束 B の画素: ${covered} / ${ownB.length}（${((100 * covered) / ownB.length).toFixed(1)}%）。前景のうち束 B の画素 ${covered}、束の外（1 画素以内）${fg.length - covered}`);
      const mirrored = cells(0, true).filter((v) => !nearB!.has(v)).length;
      check(mirrored > 0.2 * fg.length, "負例: Mask を左右に鏡映すると、束から外れる画素が 2 割を超える", { mirrored, of: fg.length });
      // 1 画素のずれは「1 画素以内」の判定では見えないので、束 B の画素そのものとの重なりで見る: ずらさないときが最大。
      const overlap = (dk: number, di: number) => cells(dk, false, di).filter((v) => own.has(v)).length;
      const shifts = { "スライス +1": overlap(1, 0), "スライス −1": overlap(-1, 0), "列 +1": overlap(0, 1), "列 −1": overlap(0, -1) };
      check(Object.values(shifts).every((n) => n < covered), `負例: Mask を 1 画素（スライス・列）ずらすと、束 B の画素との重なりが減る（ずらさない ${covered}）`, shifts);
      check(close(v1.voxels, refSeed.voi.voxels, 0.03), `画素数 ${v1.voxels} が参照実装 ${refSeed.voi.voxels} と 3% 以内`, refSeed.voi);
    }
    await viewer.screenshot({ path: path.join(OUT_DIR, "5-mask-on-2d.png") });
    // プラグインの窓を一時的に隠して、Mask が画像のどこに乗っているかを撮る。
    await viewer.evaluate(() => { for (const e of Array.from(document.querySelectorAll<HTMLElement>(".graphy-plugin-window"))) e.style.visibility = "hidden"; });
    await viewer.waitForTimeout(300);
    await viewer.screenshot({ path: path.join(OUT_DIR, "5b-mask-on-2d-clear.png") });
    await viewer.evaluate(() => { for (const e of Array.from(document.querySelectorAll<HTMLElement>(".graphy-plugin-window"))) e.style.visibility = ""; });
    await win.screenshot({ path: path.join(OUT_DIR, "6-plugin-window.png") });
    // 本数の下限を上げて押し直す: 置き換わる（Mask は 1 つのまま）。画素は減る。
    await t("voi-min").fill("3");
    const v2 = parseVoi(await pressVoi());
    const seg2 = await segments();
    check(!!v2 && v2.min === 3 && v2.voxels < v1.voxels && seg2.length === 1 && seg2[0].voxelCount === v2.voxels, `押し直すと置き換わる（Mask は 1 つのまま。3 本以上の画素は ${v2?.voxels} で、${v1.voxels} より少ない）`, seg2.map((s) => s.voxelCount));
    await t("voi-min").fill("1000000");
    const v3text = await pressVoi();
    check(/Mask にできません: 通る線が 1000000 本以上の画素がありません/.test(v3text) && (await segments()).length === 1, "負例: 当てはまる画素が無いときは理由を出し、前の Mask を残す", v3text);
    await t("voi-min").fill("1");

    console.log("\n[M] Mask の AI ツールを MCP（実際の stdio 中継）から呼ぶ");
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    check(fs.existsSync(endpoint), "MCP の受け口が待ち受けている");
    await driver.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    const setMcp = (patch: Record<string, unknown>) =>
      mainPage.evaluate((p) => (window as unknown as { graphyDesktop: { setMcp: (x: unknown) => Promise<{ ok: boolean }> } }).graphyDesktop.setMcp(p), patch);
    mcp = McpStdio.fromRepo(endpoint, "dti-seed-voi-check");
    await mcp.init();
    const names = async () => (((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools ?? []).map((x) => x.name);
    const texts: string[] = [];
    const call = async (name: string, args: Record<string, unknown>) => { const r = await mcp!.call(name, args); texts.push(r.text); return r; };
    type Voi = { lines: number; seeds: number; reused_tracts: boolean; seeding: { mode: string; seeds_per_voxel?: number; regions?: number }; selected_lines?: number; min_lines?: number; voi_voxels?: number; voi_volume_ml?: number; previous_masks_kept?: number };
    const dataOf = (r: { json: unknown }) => (r.json as { data?: Voi; untrusted?: boolean; source?: string } | null);
    check((await names()).every((x) => !x.startsWith("plugin__")), "負例: 既定（公開なし）では、プラグインのツールが一覧に出ない");
    const direct = await call(`${TOOL}tractography_show_voi`, {});
    check(direct.isError && /unknown-tool/.test(direct.text), "負例: 公開していない間は、名前を直接呼んでも unknown-tool", direct.text);
    check((await segments()).length === 1 && (await segments())[0].voxelCount === v2!.voxels, "負例: 断られた呼び出しでは、Mask は変わらない");
    check((await setMcp({ pluginTools: [PLUGIN_ID] })).ok, "利用者が公開を選ぶと、公開できる");
    const listed = (await names()).filter((x) => x.startsWith("plugin__")).sort();
    check(JSON.stringify(listed) === JSON.stringify(["show_3d", "show_voi", "summary"].map((x) => `${TOOL}tractography_${x}`)), "公開すると、3 つのツールが一覧に出る", listed);
    const r1 = await call(`${TOOL}tractography_show_voi`, {});
    const d1 = dataOf(r1);
    const m1 = d1?.data;
    console.log(`  show_voi: ${JSON.stringify(m1)}`);
    check(!r1.isError && d1?.untrusted === true && d1?.source === `plugin:${PLUGIN_ID}`, "tractography_show_voi が通る（結果は untrusted・出所つき）", r1.text.slice(0, 300));
    check(!!m1 && m1.reused_tracts && m1.lines === seeded.lines && m1.seeds === seeded.seeds && m1.selected_lines === seeded.lines, "窓で追跡した線（領域の中から）を使い回している", m1);
    check(!!m1 && m1.seeding.mode === "regions" && m1.seeding.seeds_per_voxel === per && m1.seeding.regions === 1, "戻りに、種の置き方（領域の中・密度・領域の数）が入る", m1?.seeding);
    check(!!m1 && m1.min_lines === 1 && m1.voi_voxels === v1.voxels && m1.voi_volume_ml === v1.ml, `🔴 ツールの画素数・体積が、画面で同じ条件にしたとき（${v1.voxels} 画素・${v1.ml} mL）と一致`, m1);
    // 表示だけの宣言のツールは、前の Mask を消せない（消す口は書き込み）。前の Mask は残り、その数が戻りに入る。
    const seg3 = await segments();
    const sizes = (xs: SegRead[]) => xs.map((x) => x.voxelCount).sort((a, b) => a - b);
    check(seg3.length === 2 && JSON.stringify(sizes(seg3)) === JSON.stringify([v2!.voxels, v1.voxels]), `🔴 呼んだあと、本体に ${v1.voxels} 画素の Mask が増えている（出したことと効いたことを別々に確認。前の ${v2!.voxels} 画素の Mask は残る）`, sizes(seg3));
    check(m1?.previous_masks_kept === 1, "戻りに、残っている前の Mask の数（1）が入る", m1?.previous_masks_kept);
    const r2 = await call(`${TOOL}tractography_show_voi`, { min_lines: 3 });
    check(!r2.isError && dataOf(r2)?.data?.voi_voxels === v2!.voxels && dataOf(r2)?.data?.previous_masks_kept === 2, `min_lines: 3 では、画面の 3 本以上のとき（${v2!.voxels} 画素）と一致（前の Mask 2 つは残る）`, dataOf(r2)?.data);
    // 窓のボタンは、このプラグインが出した Mask（ツールが出した分も）をまとめて置き換える。
    const v4 = parseVoi(await pressVoi());
    const seg4 = await segments();
    check(!!v4 && v4.voxels === v1.voxels && seg4.length === 1 && seg4[0].voxelCount === v1.voxels, "窓の［Mask にする］を押すと、ツールが出した分も含めて 1 つに置き換わる", sizes(seg4));
    for (const [args, re] of [[{ min_lines: 0 }, /bad-arg:min_lines/], [{ min_lines: 1.5 }, /bad-arg:min_lines/], [{ label: "x" }, /unknown-arg:label/]] as [Record<string, unknown>, RegExp][]) {
      const r = await call(`${TOOL}tractography_show_voi`, args);
      check(r.isError && re.test(r.text), `負例: 引数 ${JSON.stringify(args)} は ${re.source}`, r.text);
    }
    const r3 = await call(`${TOOL}tractography_summary`, {});
    check(!r3.isError && dataOf(r3)?.data?.seeding.mode === "regions" && dataOf(r3)?.data?.lines === seeded.lines, "tractography_summary も、条件の指定が無ければ窓の結果（領域の中から）を返す", dataOf(r3)?.data);

    console.log("\n[P] 患者に関わる値が外へ出ていないこと");
    check(phi.length >= 3, "（前提）検査データに、患者名・ID・UID の値がある", phi.map((v) => v.length));
    const audit = fs.existsSync(path.join(userData, "mcp-audit.jsonl")) ? fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8") : "";
    check(audit.includes("tractography_show_voi"), "（前提）監査ログに、ツールの呼び出しが記録されている", audit.length);
    const hay = [...texts, audit, mcp.stderr].join("\n");
    const leaked = phi.filter((v) => hay.includes(v));
    check(leaked.length === 0, `🔴 ツールの結果・監査ログ・stderr に、患者名・ID・検査 UID・シリーズ UID が 0 件（${texts.length} 回の応答）`, leaked.map((v) => v.length));

    if (outsideReq) {
      console.log("\n[N] 負例: 組織の外の ROI には種を置けない");
      const o = await helper<{ ok: boolean }>(outsideReq);
      check(o.ok, "（前提）組織の外に ROI を作れた", o);
      await t("seed-load-regions").scrollIntoViewIfNeeded();
      await t("seed-load-regions").click();
      await viewer.waitForFunction((sel) => document.querySelectorAll(sel).length >= 3, inWin("seed-region-row"), { timeout: 20_000 });
      const rows = await t("seed-region-row").allInnerTexts();
      const iOut = rows.findIndex((x) => /outside/.test(x)), iB = rows.findIndex((x) => /bundle B/.test(x));
      check(iOut >= 0 && iB >= 0 && (await t("seed-region-use").nth(iB).isChecked()), "読み直しても、前に選んだ領域は選ばれたまま", rows);
      await t("seed-region-use").nth(iB).uncheck();
      await t("seed-region-use").nth(iOut).check();
      const before = await sumText();
      const n0 = await runTrack();
      check(/追跡できません: 領域の中に種を置ける点がありません/.test(n0.text), "🔴 種を置ける点が無いと、追跡せず理由を出す", n0.text);
      check((await sumText()) === before, "前の線は残る", await sumText());
      await t("seed-region-use").nth(iOut).uncheck();
      await t("seed-region-use").nth(iB).check();
    } else if (truth) notReached("組織の外の ROI の負例", "組織の外の画素が見つからなかった");

    console.log("\n[F] vtk を書き出して読み戻す");
    const saveTo = async (p: string) => {
      await driver.app.evaluate(({ dialog }, file) => {
        dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as unknown as typeof dialog.showSaveDialog;
      }, p);
      const before = (await t("tract-file-status").textContent()) ?? "";
      await t("tract-save-target").selectOption("all");
      await t("tract-save-format").selectOption("vtk");
      await t("tract-save").scrollIntoViewIfNeeded();
      await t("tract-save").click();
      await viewer.waitForFunction(([sel, b]) => (document.querySelector(sel)?.textContent ?? "") !== b, [inWin("tract-file-status"), before] as const, { timeout: 60_000 });
      return (await t("tract-file-status").textContent()) ?? "";
    };
    const vtkFile = path.join(userData, "seeded.vtk");
    const saved = await saveTo(vtkFile);
    check(new RegExp(`保存しました（${seeded.lines} 本、seeded\\.vtk）`).test(saved) && fs.existsSync(vtkFile), `vtk に ${seeded.lines} 本を書き出せた`, saved);
    const loadFile = async (file: string, expectReplace: boolean) => {
      await t("tract-load").scrollIntoViewIfNeeded();
      await t("tract-load").setInputFiles(file);
      if (expectReplace) {
        await t("tract-replace").waitFor({ state: "visible", timeout: 10_000 });
        await t("tract-replace-ok").click();
      }
    };
    const fileText = async () => (await t("tract-file-status").textContent()) ?? "";
    const waitFile = (re: RegExp) => viewer.waitForFunction(([sel, src]) => new RegExp(src).test(document.querySelector(sel)?.textContent ?? ""), [inWin("tract-file-status"), re.source] as const, { timeout: 60_000 });
    await loadFile(vtkFile, true);
    await waitFile(/読み込みました（seeded\.vtk）/);
    const loaded = await fileText();
    check(new RegExp(`線 ${seeded.lines} 本`).test(loaded) && /座標系は LPS（ファイルの宣言）として読みました/.test(loaded) && /線はすべて、計算した画像の範囲の中にあります/.test(loaded), `🔴 読み戻すと ${seeded.lines} 本（宣言どおり LPS、すべて画像の範囲の中）`, loaded);
    check((await matched()) === seeded.lines, "読んだ線が、表示の対象になっている", await sumText());
    // 座標系の宣言を消したファイル: 選ぶまで読まない。
    const raw = fs.readFileSync(vtkFile);
    const at = raw.indexOf("SPACE=LPS");
    const bare = Buffer.from(raw);
    bare.write("         ", at, "latin1");
    const bareFile = path.join(userData, "nospace.vtk");
    fs.writeFileSync(bareFile, bare);
    check(at > 0 && bare.length === raw.length && !bare.includes("SPACE="), "（前提）宣言を消したファイルを作れた");
    await loadFile(bareFile, true);
    await t("vtk-space-box").waitFor({ state: "visible", timeout: 10_000 });
    await viewer.waitForTimeout(800);
    check((await fileText()) === loaded && (await t("vtk-space").inputValue()) === "" && (await t("vtk-space-ok").isDisabled()), "🔴 座標系の宣言が無いファイルは、選ぶまで読まない（既定の選択なし）", await fileText());
    await win.screenshot({ path: path.join(OUT_DIR, "7-vtk-space.png") });
    await t("vtk-space").selectOption("LPS");
    await t("vtk-space-ok").click();
    await waitFile(/読み込みました（nospace\.vtk）/);
    check(new RegExp(`線 ${seeded.lines} 本`).test(await fileText()) && /座標系は LPS（選択）として読みました/.test(await fileText()) && /範囲の中にあります/.test(await fileText()), "LPS を選ぶと読める（選んだことが文に出る）", await fileText());

    notReached("他のソフトが書いた vtk の実物を読む", "単体テストで VTK ライブラリ（9.7.2）が書いたファイルを読んでいる。実アプリでは自分の書き出しだけ");
    notReached("別の MCP クライアントの実機", "検査用の stdio クライアントで確かめた");
    notReached("Windows・macOS の実機", "この環境は Linux のみ");
  } finally {
    mcp?.close();
    await driver.stop().catch(() => undefined);
    fs.rmSync(userData, { recursive: true, force: true });
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  for (const f of failures) console.log(` - 失敗: ${f}`);
  for (const f of unreached) console.log(` - 未達: ${f}`);
  for (const f of measured) console.log(` - 計測: ${f}`);
  console.log(`出力: ${OUT_DIR}`);
  return failures.length > 0 ? 1 : 0;
}
main().then((c) => { process.exitCode = c; }).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
