/**
 * 段 4c の実アプリ検査: 確率的追跡（ワイルドブートストラップ）とレポート（PDF をファイルと DICOM へ）。
 *
 * 使い方（ファントム。DTI_PHANTOM は make-dti-phantom.py の出力。--noise 0 なら雑音なし、>0 なら雑音あり）:
 *   cd automator && DTI_PHANTOM=<フォルダ> DTI_TAG=<名前> npx tsx src/spike/dtiProbReportCheck.ts
 * 実データ: DTI_SRC=<DICOM のフォルダ> DTI_ROI=列,行,スライス,半径mm（真値が無いので位置の合否は付けない）
 * DTI_REPS（既定 100）= 繰り返しの回数。
 *
 *   [1] 既定のまま計算 → 領域（ROI）の中から決定論的に追跡 → ［Mask にする］（段 4b と同じ Mask を控える）
 *   [2] 追跡の方式を「確率的」にして追跡（進み具合・所要時間）→ 確率の Mask
 *       雑音なし: 確率の Mask = 決定論的な Mask（画素の集合が一致）
 *       雑音あり: 参照実装（別実装の乱数）と、二項分布の誤差の 3 倍以内で一致。左右を鏡映した負例で落ちる
 *   [3] レポート: PDF をファイルへ → pdftotext・pdffonts・pdftoppm。DICOM へ（確認で断る負例 → 保存 → 読み戻し）
 *   [P] MCP の結果と監査ログに患者の値が 0 件
 * 結果は 合格・失敗・未達 に分けて数える。
 */
import { execFileSync, spawnSync } from "node:child_process";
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
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "dti-prob-report", TAG);
const PLUGIN_ID = "vis-tractography";
const PLUGIN_DIR = process.env.DTI_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-tractography");
const PH = process.env.DTI_PHANTOM;
const REPS = Number(process.env.DTI_REPS ?? 100);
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
  noise: number;
  S0: number;
  iop: number[];
  ipp0: [number, number, number];
  sliceStep: [number, number, number];
}
type SegRead = { label: string | null; segmentLabel: string | null; voxelCount: number; cols: number; rows: number; slices: { ipp: number[] | null; on: number[] }[] };
type ProbRef = { prob: { reps: number; linesTotal: number; seeds: number; levFixed: number; voxels: number; visits: [number, number, number, number][] }; seeding: unknown };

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
  const noisy = !!truth && truth.noise > 0;
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT_DIR, "saved"), { recursive: true });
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
  if (truth) console.log(`  ファントム: 雑音 σ = ${truth.noise}（b=0 の信号 ${truth.S0} に対し ${((100 * truth.noise) / truth.S0).toFixed(1)}%）／繰り返し ${REPS} 回`);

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
    const patientId = (studies[0].patientId ?? "").trim();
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

    const helper = async <T>(req: Record<string, unknown>): Promise<T> => {
      await viewer.evaluate((r) => { const w = window as unknown as { __dtiReq: unknown; __dtiRes?: unknown }; w.__dtiReq = r; delete w.__dtiRes; }, req);
      await viewer.getByTestId("viewer2d-menu-plugins").click();
      await viewer.getByTestId(`plugin-item-${HELPER_ID}`).evaluate((el) => (el as HTMLElement).click());
      await viewer.waitForFunction(() => !!(window as unknown as { __dtiRes?: unknown }).__dtiRes, undefined, { timeout: 60_000 });
      await viewer.keyboard.press("Escape").catch(() => undefined);
      return viewer.evaluate(() => (window as unknown as { __dtiRes: unknown }).__dtiRes) as Promise<T>;
    };
    const segments = async () => (await helper<{ ok: boolean; segments: SegRead[] }>({ kind: "segments" })).segments;

    console.log("\n[1] 既定のまま計算し、領域（ROI）の中から決定論的に追跡して Mask にする");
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
    check((await t("track-method").inputValue()) === "det", "追跡の方式の既定は決定論的");
    await t("seed-mode").scrollIntoViewIfNeeded();
    await t("seed-mode").selectOption("whole");
    await viewer.waitForTimeout(300);
    check((await t("track-method").locator("option[value=prob]").isDisabled()) || (await t("prob-box").isHidden()), "負例: 種の置き方が全脳のとき、確率的追跡の欄は使えない（出ていない）");

    // ROI
    const RAD = real ? Number(process.env.DTI_ROI!.split(",")[3]) : 12;
    let ownB: number[] = [], nearB = new Set<number>();
    let toLin: ((ipp: number[], col: number, row: number, mirror?: boolean) => number) | null = null;
    let roiArgs = "";
    let made: { ok: boolean };
    if (truth) {
      const [nx, ny, nz] = truth.dims;
      const n3 = (v: number[]) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
      const row = truth.iop.slice(0, 3), col = truth.iop.slice(3, 6), nrm = n3(truth.sliceStep), dz = Math.hypot(...truth.sliceStep);
      const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const lin = (i: number, j: number, k: number) => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? -1 : i + j * nx + k * nx * ny);
      const slice = (ipp: number[]) => { const d = [ipp[0] - truth.ipp0[0], ipp[1] - truth.ipp0[1], ipp[2] - truth.ipp0[2]]; return Math.round(dot(d, nrm) / dz); };
      toLin = (ipp, c, r, mirror = false) => lin(mirror ? nx - 1 - c : c, r, slice(ipp));
      ownB = truth.fiberIndex.filter((v) => truth.labels[v] === 3);
      for (const v of ownB) {
        const i = v % nx, j = Math.floor(v / nx) % ny, k = Math.floor(v / (nx * ny));
        for (let c = -1; c <= 1; c++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) nearB.add(lin(i + a, j + b, k + c));
      }
      const cv = ownB[Math.floor(ownB.length / 2)];
      const ci = cv % nx, cj = Math.floor(cv / nx) % ny, ck = Math.floor(cv / (nx * ny));
      roiArgs = `${ci},${cj},${ck},${RAD},${RAD}`;
      const at = (i: number, j: number, k: number) => [0, 1, 2].map((r) => truth.ipp0[r] + i * truth.spacing * truth.iop[r] + j * truth.spacing * truth.iop[3 + r] + k * truth.sliceStep[r]);
      made = await helper({ kind: "roi", seriesUid: srcUid, nz, sliceIpp: at(0, 0, ck), req: { tool: "EllipticalROI", centerLps: at(ci, cj, ck), radiiMm: [RAD, RAD], label: "bundle B" } });
    } else {
      const [ri, rj, rk] = process.env.DTI_ROI!.split(",").map(Number);
      made = await helper({ kind: "roi", seriesUid: srcUid, sliceIndex: rk, req: { tool: "EllipticalROI", centerPx: [ri, rj], radiiMm: [RAD, RAD], label: "seed" } });
    }
    check(made.ok, "（前提）検査から ROI を作れた", made);
    if (!made.ok) throw new Error("ROI を作れないので、続きは確かめられない");

    await t("seed-mode").selectOption("regions");
    await t("seed-load-regions").click();
    await viewer.waitForFunction((sel) => document.querySelectorAll(sel).length > 0, inWin("seed-region-row"), { timeout: 20_000 });
    await t("seed-region-use").first().check();
    // 雑音ありのファントムでは、参照実装の計算時間のため 1 画素あたり 1 個にする（参照実装と同じ密度）。他は既定の 8 個。
    const div = noisy ? "1" : real ? "3" : "2";
    await t("seed-density").selectOption(div);

    const trackText = async () => (await t("track-status").textContent()) ?? "";
    const runTrack = async (): Promise<{ text: string; ms: number }> => {
      const before = await trackText();
      const t0 = Date.now();
      await t("track").scrollIntoViewIfNeeded();
      await t("track").click();
      await viewer.waitForFunction(([sel, b]) => { const s = document.querySelector(sel)?.textContent ?? ""; return s !== b && /追跡しました|追跡できません|確率的追跡ができません/.test(s); }, [inWin("track-status"), before] as const, { timeout: 1_800_000 });
      await viewer.waitForFunction((sel) => (document.querySelector(sel) as HTMLElement).hidden, inWin("progress"), { timeout: 60_000 });
      return { text: await trackText(), ms: Date.now() - t0 };
    };
    const d0 = await runTrack();
    check(/追跡しました/.test(d0.text) && !/確率的追跡:/.test(d0.text), "🔴 領域の中からの決定論的な追跡が通る（確率的追跡の文は付かない）", d0.text);
    const voiText = async () => (await t("tract-voi-status").textContent()) ?? "";
    await t("tract-voi").scrollIntoViewIfNeeded();
    await t("tract-voi").click();
    await viewer.waitForFunction((sel) => /出しました/.test(document.querySelector(sel)?.textContent ?? ""), inWin("tract-voi-status"), { timeout: 60_000 });
    const detSeg = (await segments()).find((s) => /線維束の VOI/.test(s.label ?? ""));
    check(!!detSeg && detSeg.voxelCount > 0, "決定論的な追跡の Mask（段 4b と同じ）を控える", await voiText());
    const cellsOf = (s: SegRead, mirror = false) => new Set(s.slices.flatMap((sl) => sl.on.map((p) => toLin!(sl.ipp!, p % s.cols, Math.floor(p / s.cols), mirror))));
    const detCells = truth && detSeg ? cellsOf(detSeg) : new Set<number>();

    console.log("\n[2] 追跡の方式を「確率的」にして追跡する");
    await t("track-method").selectOption("prob");
    await t("prob-reps").selectOption(String(REPS));
    check(!(await t("prob-box").isHidden()), "確率的を選ぶと、回数・乱数の種の欄が出る");
    check((await t("prob-seed").inputValue()) === "1", "乱数の種の既定は 1");
    check(/標準誤差/.test((await t("prob-note").textContent()) ?? "") && /解剖学的/.test((await t("prob-note").textContent()) ?? ""), "画面に、標準誤差と「解剖学的な結合の確率ではない」注意が出る", await t("prob-note").textContent());
    await win.screenshot({ path: path.join(OUT_DIR, "1-prob-settings.png") });
    const p0 = await runTrack();
    console.log(`  ${p0.text}`);
    check(/確率的追跡: \d+ 回（乱数の種 1、[\d.]+ 秒）。通った画素 \d+、最大の確率 [\d.]+/.test(p0.text) && p0.text.includes(`確率的追跡: ${REPS} 回`), `🔴 確率的追跡が通る（${REPS} 回）`, p0.text);
    note(`確率的追跡 ${REPS} 回（種 ${/種 (\d+) 個/.exec(p0.text)?.[1]} 個、${real ? "公開の脳 DTI（ROI 1 つ）" : "ファントム"}）: ボタンから結果まで ${(p0.ms / 1000).toFixed(1)} 秒（うち確率的追跡 ${/([\d.]+) 秒/.exec(p0.text)?.[1]} 秒）`);
    check(!(await t("prob-result").isHidden()), "結果の欄（地図・Mask）が出る");
    /** しきい値以上の画素が無いときは null（本体は「Mask にできません」と断り、前の Mask を残す）。 */
    const mask = async (th: number): Promise<SegRead | null> => {
      await t("prob-threshold").fill(String(th));
      await t("prob-mask").scrollIntoViewIfNeeded();
      const before = (await t("prob-status").textContent()) ?? "";
      await t("prob-mask").click();
      await viewer.waitForFunction(([sel, b]) => { const s = document.querySelector(sel)?.textContent ?? ""; return s !== b && /Mask を 2D ビューアに出しました|Mask にできません/.test(s); }, [inWin("prob-status"), before] as const, { timeout: 60_000 });
      if (/Mask にできません/.test((await t("prob-status").textContent()) ?? "")) return null;
      const s = (await segments()).filter((x) => /確率的追跡の Mask/.test(x.label ?? ""));
      return s[s.length - 1];
    };
    const statusNow = async () => (await t("prob-status").textContent()) ?? "";
    const m5 = (await mask(0.5))!;
    const st5 = await statusNow();
    check(!!m5 && m5.voxelCount > 0 && new RegExp(`${m5.voxelCount} 画素`).test(st5) && new RegExp(`${REPS} 回のうち ${Math.ceil(REPS * 0.5)} 回以上`).test(st5), `🔴 確率 0.5 以上の Mask: 本体から読み直した画素数 ${m5?.voxelCount} が画面の文と一致`, st5);
    const segsNow = await segments();
    check(segsNow.filter((x) => /確率的追跡の Mask/.test(x.label ?? "")).length === 1, "確率的追跡の Mask は 1 つ（押し直すと置き換わる）");
    await viewer.screenshot({ path: path.join(OUT_DIR, "2-prob-mask.png") });
    await viewer.evaluate(() => { for (const e of Array.from(document.querySelectorAll<HTMLElement>(".graphy-plugin-window"))) e.style.visibility = "hidden"; });
    await viewer.waitForTimeout(300);
    await viewer.screenshot({ path: path.join(OUT_DIR, "2b-prob-mask-clear.png") });
    await viewer.evaluate(() => { for (const e of Array.from(document.querySelectorAll<HTMLElement>(".graphy-plugin-window"))) e.style.visibility = ""; });

    const m2 = (await mask(0.2))!, m8 = await mask(0.8), m10 = await mask(1);
    const n8 = m8?.voxelCount ?? 0, n10 = m10?.voxelCount ?? 0;
    check(m2.voxelCount >= m5.voxelCount && m5.voxelCount >= n8 && n8 >= n10 && (noisy || real ? m2.voxelCount > n10 : m2.voxelCount === n10), `しきい値を上げると画素が減る（0.2: ${m2.voxelCount} ≥ 0.5: ${m5.voxelCount} ≥ 0.8: ${n8} ≥ 1: ${n10}。雑音なしでは 0 か 1 だけなので同じ）`);
    if (!m8 || !m10) {
      const kept = (await segments()).filter((x) => /確率的追跡の Mask/.test(x.label ?? ""));
      check(kept.length === 1 && kept[0].voxelCount > 0, "負例: 当てはまる画素が無いしきい値（Mask にできない）では、前の Mask が残る（Mask は 1 つのまま）", kept.map((x) => x.voxelCount));
    }
    await t("prob-threshold").fill("0.5");

    // 同じ種で同じ結果、種を変えると変わる。
    const m5s = (await (async () => { await runTrack(); return mask(0.5); })())!;
    check(cellsKey(m5s) === cellsKey(m5), "再現性: 同じ入力・同じ種でもう一度追跡すると、同じ Mask");
    if (noisy) {
      await t("prob-seed").fill("2");
      await runTrack();
      const m5d = (await mask(0.5))!;
      check(m5d.voxelCount > 0, "種を 2 にして追跡できる");
      note(`種 2 の Mask: ${m5d.voxelCount} 画素（種 1: ${m5.voxelCount} 画素）`);
      await t("prob-seed").fill("1");
      await runTrack();
    }
    function cellsKey(s: SegRead): string { return JSON.stringify(s.slices.map((x) => [x.ipp, x.on])); }

    if (truth && toLin && detSeg) {
      const pc = cellsOf(m5);
      if (!noisy) {
        const same = pc.size === detCells.size && [...pc].every((v) => detCells.has(v));
        check(same, `🔴 雑音なし: 確率 0.5 の Mask（${pc.size} 画素）が、決定論的な追跡の Mask（${detCells.size} 画素）と画素の集合まで一致`, { prob: pc.size, det: detCells.size });
        check(m2.voxelCount === m5.voxelCount && m5.voxelCount === n10, "雑音なし: 確率は 0 か 1 だけ（どのしきい値でも同じ画素数）", [m2.voxelCount, m5.voxelCount, n10]);
      } else {
        // 参照実装（別実装・別の乱数）と比べる。種の置き方は同じ（1 画素 1 個、同じ ROI）。
        const t0 = Date.now();
        const ref = JSON.parse(execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "dti-track-reference.py"), path.join(PH!, "truth.json"), "--seed-roi", roiArgs, "--seed-div", div, "--bootstrap", String(REPS), "--dicom", path.join(PH!, "dwi"), "--boot-seed", "1"], { encoding: "utf8", maxBuffer: 1 << 28 })) as ProbRef;
        note(`参照実装（numpy）の確率的追跡 ${REPS} 回: ${((Date.now() - t0) / 1000).toFixed(0)} 秒、種 ${ref.prob.seeds}、線 ${ref.prob.linesTotal} 本、てこ比が 1 に近く変えない測定 ${ref.prob.levFixed}`);
        const [nx, ny] = truth.dims;
        const refCount = new Map<number, number>();
        for (const [k, j, i, n] of ref.prob.visits) refCount.set(i + j * nx + k * nx * ny, n);
        const disagree = (cells: Set<number>, th: number, extra = 0) => {
          const delta = 3 * Math.sqrt((2 * th * (1 - th)) / REPS) + extra;
          let bad = 0;
          const all = new Set<number>([...cells, ...refCount.keys()]);
          for (const v of all) {
            const p = (refCount.get(v) ?? 0) / REPS;
            const inApp = cells.has(v);
            if ((inApp && p < th - delta) || (!inApp && p >= th + delta)) bad++;
          }
          return { bad, of: all.size };
        };
        for (const [th, m] of [[0.2, m2], [0.5, m5], [0.8, m8]] as [number, SegRead | null][]) {
          const d = disagree(m ? cellsOf(m) : new Set<number>(), th);
          check(d.bad <= Math.max(1, Math.floor(0.01 * d.of)), `🔴 確率 ${th} 以上の Mask（${m?.voxelCount ?? 0} 画素${m ? "" : "。無いので Mask にできない"}）が、参照実装と二項分布の誤差の 3 倍以内で一致（食い違い ${d.bad} / ${d.of} 画素）`, d);
        }
        const mid = [...refCount.values()].filter((c) => c / REPS > 0.1 && c / REPS < 0.9).length;
        if (mid >= 20) note(`参照実装で確率が 0.1〜0.9 の画素: ${mid}（中間の確率でも突き合わせている）`);
        else notReached("中間の確率（0.1〜0.9）での突き合わせ", `参照実装でその範囲の画素が ${mid} 個しかない（雑音が小さく、確率がほぼ 0 か 1。σ を上げたファントムで確かめる）`);
        // 負例は、画素の多い確率 0.2 の Mask で行う（画素が少ないと、鏡映しても重なって差が出にくい）。
        const dm = disagree(cellsOf(m2, true), 0.2);
        const d2 = disagree(cellsOf(m2), 0.2);
        check(dm.bad > 5 * Math.max(1, d2.bad) && dm.bad > 0.05 * dm.of, `負例: 確率 0.2 の Mask を左右に鏡映すると、参照実装との食い違いが大きく増える（${dm.bad} / ${dm.of} 画素。鏡映なしは ${d2.bad}）`, { dm, d2 });
        const nearOut = [...pc].filter((v) => !nearB.has(v)).length;
        check(nearOut <= Math.max(1, Math.floor(0.01 * pc.size)), `確率 0.5 以上の画素は、束 B から 1 画素以内（外れ ${nearOut} / ${pc.size}）`, nearOut);
        const own = new Set(ownB);
        const covered = [...pc].filter((v) => own.has(v)).length;
        note(`確率 0.5 以上の Mask が覆った束 B の画素: ${covered} / ${ownB.length}、全体 ${pc.size} 画素（決定論的な Mask は ${detCells.size} 画素）`);
        const maxRefP = Math.max(...refCount.values()) / REPS;
        const seedP = (() => { let sum = 0, n = 0; for (const [v, c] of refCount) if (own.has(v)) { sum += c / REPS; n++; } return n ? sum / n : 0; })();
        check(maxRefP >= 0.5, `参照実装でも、束 B の画素に確率の高い所がある（最大 ${maxRefP.toFixed(2)}）`);
        note(`参照実装の、束 B の画素の確率: 最大 ${maxRefP.toFixed(2)}、平均 ${seedP.toFixed(2)}（雑音 σ = ${truth.noise}）`);
      }
    } else if (!truth) {
      notReached("確率的追跡の位置の合否", "公開の脳 DTI には真値が無い（所要時間・撮影・レポートだけを確かめる）");
    }

    // 確率の地図（2D ビューアの一時タイル）
    await t("prob-map").scrollIntoViewIfNeeded();
    await t("prob-map").click();
    await viewer.waitForFunction((sel) => /地図を.*出しました|2D ビューア/.test(document.querySelector(sel)?.textContent ?? "") && !/できません/.test(document.querySelector(sel)?.textContent ?? ""), inWin("prob-status"), { timeout: 60_000 }).catch(() => undefined);
    await viewer.waitForTimeout(2500);
    check(!/できません/.test(await statusNow()), "確率の地図を 2D ビューアに出せる", await statusNow());
    await viewer.screenshot({ path: path.join(OUT_DIR, "3-prob-map.png") });
    await viewer.evaluate(() => { for (const e of Array.from(document.querySelectorAll<HTMLElement>(".graphy-plugin-window"))) e.style.visibility = "hidden"; });
    await viewer.waitForTimeout(400);
    await viewer.screenshot({ path: path.join(OUT_DIR, "3b-prob-map-clear.png") });
    await viewer.evaluate(() => { for (const e of Array.from(document.querySelectorAll<HTMLElement>(".graphy-plugin-window"))) e.style.visibility = ""; });

    // 中止
    await t("prob-reps").selectOption("400");
    const before = await trackText();
    await t("track").click();
    await t("prob-cancel").waitFor({ state: "visible", timeout: 120_000 });
    await t("prob-cancel").click();
    await viewer.waitForFunction(([sel, b]) => { const s = document.querySelector(sel)?.textContent ?? ""; return s !== b && /中止しました/.test(s); }, [inWin("track-status"), before] as const, { timeout: 300_000 });
    check(/確率的追跡は中止しました（地図は作っていません）/.test(await trackText()) && (await t("prob-result").isHidden()), "中止すると、地図は作らず、結果の欄は消える", await trackText());
    await t("prob-reps").selectOption(String(REPS));
    await runTrack();
    check(!(await t("prob-result").isHidden()), "（前提）中止のあと、もう一度追跡できる");

    console.log("\n[3] レポート（PDF）");
    check(/患者の情報/.test((await t("report-phi").textContent()) ?? ""), "画面に「PDF には患者の情報が入る」注意が出る");
    const pdfPath = path.join(OUT_DIR, "saved", "tractography-report.pdf");
    await driver.app.evaluate(({ dialog }, file) => {
      (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: file });
    }, pdfPath);
    const repStatus = async () => (await t("report-status").textContent()) ?? "";
    const pressReport = async (id: "report-pdf" | "report-dicom", re: RegExp) => {
      await t(id).scrollIntoViewIfNeeded();
      await t(id).click();
      return id;
    };
    await t("report-pdf").scrollIntoViewIfNeeded();
    // 3D 表示を出してから（図に入る）。
    await t("track-method").selectOption("prob");
    await pressReport("report-pdf", /./);
    await viewer.waitForFunction((sel) => /PDF を保存しました|保存できません|作れません/.test(document.querySelector(sel)?.textContent ?? ""), inWin("report-status"), { timeout: 180_000 });
    check(/PDF を保存しました/.test(await repStatus()), "🔴 PDF をファイルに保存できる", await repStatus());
    let size = -1;
    for (let i = 0; i < 30; i++) { const s = fs.existsSync(pdfPath) ? fs.statSync(pdfPath).size : 0; if (s > 0 && s === size) break; size = s; await new Promise((r) => setTimeout(r, 500)); }
    check(fs.existsSync(pdfPath) && fs.readFileSync(pdfPath).subarray(0, 5).toString() === "%PDF-" && fs.statSync(pdfPath).size > 20_000, `保存したファイルが PDF（${fs.existsSync(pdfPath) ? fs.statSync(pdfPath).size : 0} バイト）`);
    const txt = spawnSync("pdftotext", ["-layout", pdfPath, "-"], { encoding: "utf8" }).stdout;
    fs.writeFileSync(path.join(OUT_DIR, "saved", "report.txt"), txt);
    check(patientId.length > 0 && txt.includes(patientId) && /患者/.test(txt), "PDF の本文に、患者の情報（ID・氏名の欄）が入っている", patientId.length);
    check(!/undefined|NaN|\bnull\b/.test(txt), "PDF の本文に undefined・NaN・null が無い");
    const trackedLines = Number(/線 (\d+) 本/.exec(d0.text)?.[1] ?? NaN);
    check(Number.isFinite(trackedLines) && txt.replace(/\s+/g, "").includes(String(trackedLines)), `PDF の本文に、画面と同じ線の本数 ${trackedLines} が出る`);
    check(new RegExp(`${REPS}\\s*回`).test(txt) && /乱数の種/.test(txt) && /診断/.test(txt), "PDF に、確率的追跡の回数・乱数の種と、診断に使えない旨が入る");
    const fonts = spawnSync("pdffonts", [pdfPath], { encoding: "utf8" }).stdout;
    check(/NotoSansCJKjp|NotoSansCJK-JP|Noto.*CJK.*JP/i.test(fonts), "PDF の日本語フォントが JP の字形（Noto Sans CJK JP）", fonts.split("\n").slice(0, 8));
    spawnSync("pdftoppm", ["-r", "80", "-png", pdfPath, path.join(OUT_DIR, "saved", "report-page")]);
    const pages = fs.readdirSync(path.join(OUT_DIR, "saved")).filter((f) => /^report-page.*\.png$/.test(f));
    check(pages.length >= 1, `PDF を画像にできた（${pages.length} ページ。目で見る）`);
    await win.screenshot({ path: path.join(OUT_DIR, "4-report-card.png") });

    // DICOM
    const instCount = async () => {
      const ss = (await (await fetch(`${base}/api/studies/${studyUid}/series`)).json()) as { seriesInstanceUid: string }[];
      return ss.map((x) => x.seriesInstanceUid);
    };
    const seriesBefore = await instCount();
    await t("report-dicom").scrollIntoViewIfNeeded();
    await t("report-dicom").click();
    await viewer.getByTestId("plugin-save-cancel").click({ timeout: 90_000 });
    await viewer.waitForFunction((sel) => /取り消しました/.test(document.querySelector(sel)?.textContent ?? ""), inWin("report-status"), { timeout: 60_000 });
    await new Promise((r) => setTimeout(r, 1500));
    check((await instCount()).length === seriesBefore.length, "負例: 確認画面で断ると、検査にシリーズが増えない（保存しない旨が出る）", await repStatus());
    await t("report-dicom").click();
    await viewer.getByTestId("plugin-save-confirm-button").click({ timeout: 90_000 });
    await viewer.waitForFunction((sel) => /検査に追加しました|保存できません/.test(document.querySelector(sel)?.textContent ?? ""), inWin("report-status"), { timeout: 120_000 });
    check(/検査に追加しました/.test(await repStatus()), "🔴 DICOM（Encapsulated PDF）として検査に追加できる", await repStatus());
    let seriesAfter = await instCount();
    for (let i = 0; i < 20 && seriesAfter.length === seriesBefore.length; i++) { await new Promise((r) => setTimeout(r, 500)); seriesAfter = await instCount(); }
    const added = seriesAfter.filter((x) => !seriesBefore.includes(x));
    check(added.length === 1, "検査にシリーズが 1 つ増える", added);
    if (added.length === 1) {
      const insts = (await (await fetch(`${base}/api/studies/${studyUid}/series/${added[0]}/instances`)).json()) as { sopInstanceUid: string }[];
      check(insts.length === 1, "増えたシリーズは 1 枚", insts.length);
      const sop = insts[0].sopInstanceUid;
      const tags = (await (await fetch(`${base}/api/studies/${studyUid}/series/${added[0]}/instances/${sop}/tags`)).json()) as { depth: number; name?: string; tag: string; value: string }[];
      const tv = (tag: string) => tags.find((x) => x.depth === 0 && x.tag.replace(/[(),\s]/g, "").toUpperCase() === tag)?.value;
      check(tv("00080016") === "1.2.840.10008.5.1.4.1.1.104.1", "SOP クラスは Encapsulated PDF Storage", tv("00080016"));
      check(tv("00420012") === "application/pdf", "MIMETypeOfEncapsulatedDocument は application/pdf", tv("00420012"));
      if (tv("0020000D") !== undefined) check(tv("0020000D") === studyUid, "Study UID は元の検査と同じ", tv("0020000D"));
      else notReached("タグ一覧の Study UID の突き合わせ", "タグ一覧に出ない（シリーズが元の検査の下に増えたことで代える）");
      check(!!sop && sop !== srcUid && !series.some((x) => x.seriesInstanceUid === added[0]) && added[0] !== srcUid, "シリーズ UID・SOP UID は新しい");
      check(patientId.length > 0 && (tv("00100020") ?? "") === patientId, "患者 ID が元の検査と同じ");
      const doc = await fetch(`${base}/api/instances/${sop}/document`);
      const bytes = doc.ok ? Buffer.from(await doc.arrayBuffer()) : null;
      check(!!bytes && bytes.subarray(0, 5).toString() === "%PDF-", "本体の文書の取り出しで、PDF が返る", doc.status);
      if (bytes) {
        const f = path.join(OUT_DIR, "saved", "from-dicom.pdf");
        fs.writeFileSync(f, bytes);
        const t2 = spawnSync("pdftotext", ["-layout", f, "-"], { encoding: "utf8" }).stdout;
        check(t2.replace(/\s+/g, "") === txt.replace(/\s+/g, "") || (t2.includes(patientId) && t2.replace(/\s+/g, "").includes(String(trackedLines))), "DICOM から取り出した PDF の本文が、ファイルの PDF と同じ数値・患者 ID", { same: t2.replace(/\s+/g, "") === txt.replace(/\s+/g, "") });
      }
    }

    console.log("\n[P] 患者に関わる値が外へ出ていないこと（MCP）");
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    check(fs.existsSync(endpoint), "MCP の受け口が待ち受けている");
    await driver.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    const setMcp = (patch: Record<string, unknown>) =>
      mainPage.evaluate((p) => (window as unknown as { graphyDesktop: { setMcp: (x: unknown) => Promise<{ ok: boolean }> } }).graphyDesktop.setMcp(p), patch);
    mcp = McpStdio.fromRepo(endpoint, "dti-prob-report-check");
    await mcp.init();
    const texts: string[] = [];
    const call = async (name: string, args: Record<string, unknown>) => { const r = await mcp!.call(name, args); texts.push(r.text); return r; };
    check((await setMcp({ pluginTools: [PLUGIN_ID] })).ok, "利用者が公開を選ぶ");
    const listed = ((((await mcp.request("tools/list")).result as { tools: { name: string }[] }).tools ?? []).map((x) => x.name)).filter((x) => x.startsWith("plugin__")).sort();
    check(JSON.stringify(listed) === JSON.stringify(["show_3d", "show_voi", "summary"].map((x) => `${TOOL}tractography_${x}`)), "公開されるツールは段 4b と同じ 3 つ（新しいツールは増えていない）", listed);
    const r1 = await call(`${TOOL}tractography_summary`, {});
    const r2 = await call(`${TOOL}tractography_show_voi`, {});
    check(!r1.isError && !r2.isError, "レポートを作ったあとでも、既存のツールが通る", [r1.text.slice(0, 120), r2.text.slice(0, 120)]);
    const audit = fs.existsSync(path.join(userData, "mcp-audit.jsonl")) ? fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8") : "";
    check(audit.includes("tractography_summary"), "（前提）監査ログに、ツールの呼び出しが記録されている", audit.length);
    check(phi.length >= 3, "（前提）検査データに、患者名・ID・UID の値がある", phi.map((v) => v.length));
    const hay = [...texts, audit, mcp.stderr].join("\n");
    const leaked = phi.filter((v) => hay.includes(v));
    check(leaked.length === 0, `🔴 ツールの結果・監査ログ・stderr に、患者名・ID・UID が 0 件（${texts.length} 回の応答）`, leaked.map((v) => v.length));
    check(!/確率|probab|bootstrap/i.test(r1.text + r2.text), "既存のツールの戻りは変わっていない（確率的追跡の結果は含まない）");

    notReached("Windows・macOS の実機", "この環境は Linux のみ");
    notReached("他の DICOM ビューアでの Encapsulated PDF の表示", "この環境に他のビューアが無い（本体の取り出しと pydicom 相当の読み戻しだけ）");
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
