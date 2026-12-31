/*
 * cardiac プラグイン（非公開リポジトリ graphy-next-plugin-cardiac）の「所見の記録」と「CT の ECV」の実機検証スパイク（実 Electron）。
 * 合成 CT（cardiacFindingsEcvGen.py。真値は CT 値と式から直接計算）を取り込み、実アプリで
 *   所見の記録: 既定のまま保存 → 長さ・面積・容積の ROI を描いて取り込み → 計算値 → 保存 → 開き直して値が戻る
 *   CT の ECV: 既定（タイル未選択）→ ROI に役割 → ヘマトクリット → 値 → 条件が違う・確認できないシリーズ（負例）→ 保存 → 読み取りツール（MCP）
 * を通す。ROI は窓を閉じた状態で描く（窓が画像に重なるため）。長さ・面積・容積の真値は、描く位置の画素と画素間隔から計算する。
 *
 * 実行（専用ポート・前景。プラグインは先に `npm run build` で ui.js を作る。desktop/mcp/run.cjs が要る）:
 *   cd automator && CARDIAC_PLUGIN_DIR=<プラグインのリポジトリ> timeout 1200 npx tsx src/spike/cardiacFindingsEcvCheck.ts
 * プラグインが無ければ「未達」と書いて終了コード 2（合格にはしない）。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { addTile, canvasBox, openViewerWith, setZ, tileByDesc } from "./crossPointHelpers.js";
import { createChecker } from "./computeSpikeShared.js";
import { McpStdio } from "./mcpStdioClient.js";

const { check, summary } = createChecker();
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "cardiac-findings-ecv-check");
const PLUGIN_ID = "cardiac-analysis";
const PLUGIN_DIR = process.env.CARDIAC_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-cardiac");
const TOOL = `plugin__${PLUGIN_ID}__cardiac_ct_ecv_result`;

interface Truth {
  patientId: string; patientName: string; studyUid: string; seriesUids: Record<string, string>;
  grid: { size: number; slices: number; pixelMm: number; incrementMm: number };
  regions: { rows: [number, number]; myoCols: [number, number]; bloodCols: [number, number] };
  hu: { pre: { myo: number; blood: number }; post: { myo: number; blood: number } };
  hematocritPct: number; deltaHu: { myo: number; blood: number }; ecvPct: number; delayMin: number; fovMm: number; zRangeMm: number;
}
type Px = [number, number];

const tid = (v: Page, id: string) => v.locator(`[data-testid="${id}"]`);
const textOf = async (v: Page, id: string): Promise<string> => ((await tid(v, id).count()) ? (await tid(v, id).first().innerText()) : "");
/** 文の中の、指定した位置の数（正規表現の 1 つ目の括弧）を取り出す。 */
const numAt = (s: string, re: RegExp): number => Number((s.match(re) ?? [])[1] ?? Number.NaN);
const near = (a: number, b: number, tol: number) => Number.isFinite(a) && Math.abs(a - b) <= tol;
const idsWithPrefix = (v: Page, prefix: string): Promise<string[]> =>
  v.evaluate((p) => Array.from(document.querySelectorAll(`[data-testid^="${p}"]`)).map((e) => e.getAttribute("data-testid")!.slice(p.length)), prefix);

async function pickTool(v: Page, menu: "roi" | "measure", name: RegExp): Promise<void> {
  await v.getByTestId(`viewer2d-menu-${menu}`).click();
  await v.getByRole("button", { name }).first().click();
  await v.waitForTimeout(300);
}
async function drag(v: Page, a: Px, b: Px): Promise<void> {
  await v.mouse.move(a[0], a[1]);
  await v.mouse.down();
  await v.mouse.move(b[0], b[1], { steps: 12 });
  await v.mouse.up();
  await v.waitForTimeout(700);
  await v.keyboard.press("Escape");
  await v.waitForTimeout(200);
}

/**
 * 1 枚目のタイルの画像の画素（列・行）を、ページ上の位置へ写す。scale は画像 1 画素あたりの画面の画素数。
 * 変換は本体の表示（ズーム・パンを含む）に任せる。
 */
async function pixelsToPage(v: Page, pts: Px[]): Promise<{ at: Px[]; scale: number }> {
  const raw = (await v.evaluate(`(() => {
    const g = window.__graphyDebug;
    const f = g && g.imagePixelsToCanvasFraction ? g.imagePixelsToCanvasFraction(${JSON.stringify([...pts, [0, 0], [100, 0]])}) : null;
    const host = document.querySelector('[data-testid="viewer2d-canvas-host"]');
    const canvas = host && host.querySelector("canvas");
    if (!f || !canvas) return null;
    const r = canvas.getBoundingClientRect();
    return JSON.stringify({ f: f, left: r.left, top: r.top, w: r.width, h: r.height });
  })()`)) as string | null;
  if (!raw) throw new Error("画素→画面の変換ができませんでした");
  const { f, left, top, w, h } = JSON.parse(raw) as { f: { fx: number; fy: number }[]; left: number; top: number; w: number; h: number };
  const at = f.map((p) => [left + p.fx * w, top + p.fy * h] as Px);
  const scale = (at[at.length - 1][0] - at[at.length - 2][0]) / 100;
  return { at: at.slice(0, pts.length), scale };
}

async function openPluginPanel(v: Page): Promise<void> {
  if ((await v.locator("#graphy-cardiac-panel").count()) > 0) return;
  await v.getByTestId("viewer2d-menu-plugins").click();
  const item = v.getByTestId(`plugin-item-${PLUGIN_ID}`);
  await item.waitFor({ state: "visible", timeout: 10_000 });
  await item.click();
  await v.locator("#graphy-cardiac-panel").waitFor({ state: "visible", timeout: 15_000 });
  await v.waitForTimeout(800);
}
async function openFindings(v: Page): Promise<Locator> {
  await openPluginPanel(v);
  await tid(v, "cardiac-open-findings").click();
  const w = v.locator("#graphy-cardiac-findings");
  await w.waitFor({ state: "visible", timeout: 15_000 });
  await v.waitForTimeout(1500);
  return w;
}
/** プラグインの入口のパネルも閉じる（画面の右側で画像に重なり、その下では ROI を描けないため）。 */
async function closePluginPanel(v: Page): Promise<void> {
  const panel = v.locator("#graphy-cardiac-panel");
  if ((await panel.count()) > 0) await panel.getByRole("button", { name: /^(閉じる|Close)$/ }).first().click();
  await v.waitForTimeout(300);
}
async function closeFindings(v: Page): Promise<void> {
  if ((await v.locator("#graphy-cardiac-findings").count()) > 0) await tid(v, "findings-close").click();
  await closePluginPanel(v);
}
async function openEcv(v: Page): Promise<Locator> {
  await openPluginPanel(v);
  await tid(v, "cardiac-open-ctEcv").click();
  const w = v.locator("#graphy-cardiac-ct-ecv");
  await w.waitFor({ state: "visible", timeout: 15_000 });
  await v.waitForTimeout(1200);
  return w;
}
async function closeEcv(v: Page): Promise<void> {
  if ((await v.locator("#graphy-cardiac-ct-ecv").count()) > 0) await tid(v, "ct-ecv-close").click();
  await closePluginPanel(v);
}
/** CT の ECV の窓で、造影前・遅延相のタイルを選択欄の文（シリーズの説明）で選ぶ。 */
async function selectTile(v: Page, phase: "pre" | "post", desc: string): Promise<void> {
  const sel = tid(v, `ct-ecv-tile-${phase}`);
  const value = await sel.evaluate((s, d) => {
    const re = new RegExp(`${d}(?![-\\w])`);
    const o = Array.from((s as HTMLSelectElement).options).find((x) => re.test(x.textContent ?? ""));
    return o ? o.value : null;
  }, desc);
  if (!value) throw new Error(`タイルの選択肢が無い: ${desc}`);
  await sel.selectOption(value);
  await v.waitForTimeout(900);
}

async function main(): Promise<void> {
  if (!fs.existsSync(path.join(PLUGIN_DIR, "ui.js")) || !fs.existsSync(path.join(PLUGIN_DIR, "plugin.json"))) {
    console.log(`未達: プラグインが無い（${PLUGIN_DIR}/ui.js）。CARDIAC_PLUGIN_DIR を指定し、先に npm run build すること。`);
    process.exit(2);
  }
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const genDir = path.join(OUT_DIR, "data");
  const truthPath = path.join(OUT_DIR, "truth.json");
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "cardiacFindingsEcvGen.py"), genDir, truthPath], { stdio: "inherit" });
  const truth = JSON.parse(fs.readFileSync(truthPath, "utf8")) as Truth;
  const PS = truth.grid.pixelMm;
  const INC = truth.grid.incrementMm;

  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, n), path.join(dst, n));

  const userData = path.join(OUT_DIR, `userdata-${Date.now()}`);
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: true, allowViewerEdit: false, pluginTools: [] }));

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  let mcp: McpStdio | null = null;
  await d.start();
  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [genDir]);
    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await selectFirstStudy(mainPage, createStepRecorder());
    const v = await openViewerWith(d, "FX-PRE");
    // プラグインの通知（host.notify）は本体が alert で出す。alert は操作を止めるので、先に差し替えて文を控える。
    await v.evaluate("window.__notices = []; window.alert = function (m) { window.__notices.push(String(m)); };");
    const noticesOf = async (): Promise<string[]> => (await v.evaluate("window.__notices")) as string[];
    const size = (await v.evaluate("({ width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio })")) as { width: number; height: number; dpr: number };
    const shots: { name: string; w: number; h: number }[] = [];
    const shot = async (name: string) => {
      const file = path.join(OUT_DIR, name);
      await v.screenshot({ path: file });
      const b = fs.readFileSync(file);
      shots.push({ name, w: b.readUInt32BE(16), h: b.readUInt32BE(20) });
    };
    const pre = await tileByDesc(v, "FX-PRE");

    // ---------------------------------------------------------------- 所見の記録
    console.log("\n[1] 所見の記録: 既定のまま開いて、そのまま保存する");
    let fw = await openFindings(v);
    check((await tid(v, "findings-template").inputValue()) === "shunt-secondary", "既定の様式は「短絡の二次所見」", await tid(v, "findings-template").inputValue());
    check(/保存した記録はありません/.test(await textOf(v, "findings-last-saved")), "開いた直後は「保存した記録はありません」", await textOf(v, "findings-last-saved"));
    check((await tid(v, "ff-modality").inputValue()) === "CT", "モダリティは画像から CT が入っている", await tid(v, "ff-modality").inputValue());
    check((await tid(v, "ff-valveRegurg").inputValue()) === "unassessed", "所見の初期値は「未評価」（「なし」ではない）", await tid(v, "ff-valveRegurg").inputValue());
    check((await tid(v, "ff-mpaReference").count()) === 0 && (await tid(v, "ff-mpaReferenceOff").count()) === 1, "条件を選ぶ前は、主肺動脈径の参考値を出さない");
    await tid(v, "ff-mpaDiameter-capture").click();
    await v.waitForTimeout(500);
    check(/長さの ROI.*ありません/.test(await textOf(v, "ff-mpaDiameter-error")) && (await tid(v, "ff-mpaDiameter-value").count()) === 0, "ROI が無いのに［取り込む］を押すと、値は入らず理由が出る（負例）", await textOf(v, "ff-mpaDiameter-error"));
    await shot("1-findings-default.png");
    await tid(v, "findings-save").click();
    await v.waitForTimeout(1500);
    let notices = await noticesOf();
    check(notices.length === 1 && /何も入力していない状態で保存/.test(notices[0]), "既定のまま保存すると「何も入力していない状態で保存」と出る", notices);
    check(numAt(await textOf(v, "findings-last-saved"), /（(\d+) 回目の記録）/) === 1, "保存の回数が 1 になる", await textOf(v, "findings-last-saved"));
    await closeFindings(v);

    console.log("\n[2] 長さ・面積の ROI を描いて取り込む（1 枚目のタイル・スライス 6）");
    await setZ(v, pre.root, 5);
    const L1: [Px, Px] = [[40, 60], [120, 60]];
    const L2: [Px, Px] = [[40, 90], [100, 90]];
    const AREA: [Px, Px] = [[150, 40], [210, 80]];
    const { scale } = await pixelsToPage(v, [[0, 0]]);
    const screenMm = PS / scale; // 画面の 1 画素の大きさ（mm）。描く位置の分解能。
    check(scale > 0.8, `画面の 1 画素は ${screenMm.toFixed(3)} mm（画像 1 画素 = 画面 ${scale.toFixed(2)} 画素）`, scale);
    const lenTol = 2 * screenMm + 0.05;
    for (const L of [L1, L2]) {
      await pickTool(v, "measure", /(長さ|Length)\s*$/);
      const { at } = await pixelsToPage(v, L);
      await drag(v, at[0], at[1]);
    }
    await pickTool(v, "roi", /(矩形 ROI|Rectangle ROI)\s*$/);
    {
      const { at } = await pixelsToPage(v, AREA);
      await drag(v, at[0], at[1]);
    }
    fw = await openFindings(v);
    const lenTruth = (L: [Px, Px]) => Math.hypot(L[1][0] - L[0][0], L[1][1] - L[0][1]) * PS;
    const lengthIds = await tid(v, "ff-mpaDiameter-pick").evaluate((s) => Array.from((s as HTMLSelectElement).options).map((o) => o.value).filter(Boolean));
    check(lengthIds.length === 2, "長さの ROI が 2 本あり、どれを使うか選ぶ欄が出る", lengthIds.length);
    await tid(v, "ff-mpaDiameter-capture").click();
    await v.waitForTimeout(500);
    check(/ROI を選んでください/.test(await textOf(v, "ff-mpaDiameter-error")) && (await tid(v, "ff-mpaDiameter-value").count()) === 0, "2 本あるのに選ばずに押すと、勝手に 1 本を選ばない（負例）", await textOf(v, "ff-mpaDiameter-error"));
    await tid(v, "ff-mpaDiameter-pick").selectOption(lengthIds[0]);
    await tid(v, "ff-mpaDiameter-capture").click();
    await v.waitForTimeout(700);
    await tid(v, "ff-aaoDiameter-pick").selectOption(lengthIds[1]);
    await tid(v, "ff-aaoDiameter-capture").click();
    await v.waitForTimeout(700);
    const mpa = numAt(await textOf(v, "ff-mpaDiameter-value"), /^(\d+\.\d) mm/);
    const aao = numAt(await textOf(v, "ff-aaoDiameter-value"), /^(\d+\.\d) mm/);
    check(near(mpa, lenTruth(L1), lenTol), `主肺動脈径は真値 ${lenTruth(L1).toFixed(1)} mm（許容 ${lenTol.toFixed(2)} mm = 画面 2 画素）`, mpa);
    check(near(aao, lenTruth(L2), lenTol), `上行大動脈径は真値 ${lenTruth(L2).toFixed(1)} mm`, aao);
    const ratio = numAt(await textOf(v, "ff-paAoRatio-value"), /^(\d+\.\d\d)/);
    check(near(ratio, mpa / aao, 0.011), `径の比は画面の 2 つの値の比（${(mpa / aao).toFixed(2)}）`, ratio);
    const polyIds0 = await idsWithPrefix(v, "ff-role-");
    check(polyIds0.length === 1, "面の ROI は 1 つ（矩形）", polyIds0.length);
    await tid(v, "ff-raArea-capture").click();
    await v.waitForTimeout(700);
    const areaTruth = ((AREA[1][0] - AREA[0][0]) * PS * (AREA[1][1] - AREA[0][1]) * PS) / 100;
    const areaTol = (((AREA[1][0] - AREA[0][0]) + (AREA[1][1] - AREA[0][1])) * PS * screenMm) / 100 + 0.05;
    const ra = numAt(await textOf(v, "ff-raArea-value"), /^(\d+\.\d) cm²/);
    check(near(ra, areaTruth, areaTol), `右房の面積は真値 ${areaTruth.toFixed(1)} cm²（許容 ${areaTol.toFixed(2)} cm² = 各辺 画面 1 画素）`, ra);
    check((await tid(v, "ff-raPhase").count()) === 1, "面積を取り込むと、時相の欄が出る");

    console.log("\n[3] 参考値は、条件がそろったときだけ出る");
    for (const id of ["condNonContrast", "condGated", "condAdult"]) await tid(v, `ff-${id}`).check();
    await tid(v, "ff-sex").selectOption("male");
    await v.waitForTimeout(300);
    check((await tid(v, "ff-mpaReference").count()) === 0, "条件が 1 つ足りない間は出ない（負例）");
    await tid(v, "ff-condLevel").check();
    await v.waitForTimeout(300);
    const ref = await textOf(v, "ff-mpaReference");
    check(/28\.9 mm/.test(ref) && /0\.91/.test(ref) && /判定ではありません/.test(ref), "4 条件と性別（男性）がそろうと、90 パーセンタイル 28.9 mm・比 0.91 と「判定ではありません」が出る", ref);
    await closeFindings(v);

    console.log("\n[4] 輪郭を 2 スライスに描き、役割を付けて容積を取り込む");
    // 窓を閉じると未保存の入力は消える（役割は ROI に残る）。輪郭をそろえてから、長さ・面積を取り込み直す。
    const VOLS: { field: string; role: string; rect: [Px, Px] }[] = [
      { field: "rvEdv", role: "fx-rv-ed", rect: [[30, 30], [70, 70]] },
      { field: "rvEsv", role: "fx-rv-es", rect: [[100, 30], [120, 70]] },
      { field: "lvEdv", role: "fx-lv-ed", rect: [[30, 120], [70, 150]] },
      { field: "lvEsv", role: "fx-lv-es", rect: [[100, 120], [120, 150]] },
    ];
    const VOL_SLICES = [2, 3];
    const known = new Set(polyIds0);
    for (const vol of VOLS) {
      for (const z of VOL_SLICES) {
        await setZ(v, pre.root, z);
        await pickTool(v, "roi", /(矩形 ROI|Rectangle ROI)\s*$/);
        const { at } = await pixelsToPage(v, vol.rect);
        await drag(v, at[0], at[1]);
        fw = await openFindings(v);
        const fresh = (await idsWithPrefix(v, "ff-role-")).filter((id) => !known.has(id));
        if (fresh.length !== 1) throw new Error(`新しい輪郭が 1 つではない（${fresh.length}）: ${vol.field} z=${z}`);
        known.add(fresh[0]);
        await tid(v, `ff-role-${fresh[0]}`).selectOption(vol.role);
        await v.waitForTimeout(300);
        await closeFindings(v);
      }
    }
    await setZ(v, pre.root, 5);
    fw = await openFindings(v);
    check((await idsWithPrefix(v, "ff-role-")).length === 1 + VOLS.length * VOL_SLICES.length, `面の ROI は ${1 + VOLS.length * VOL_SLICES.length} 個`, (await idsWithPrefix(v, "ff-role-")).length);
    await tid(v, "ff-mpaDiameter-pick").selectOption(lengthIds[0]);
    await tid(v, "ff-mpaDiameter-capture").click();
    await v.waitForTimeout(600);
    await tid(v, "ff-aaoDiameter-pick").selectOption(lengthIds[1]);
    await tid(v, "ff-aaoDiameter-capture").click();
    await v.waitForTimeout(600);
    await tid(v, "ff-raArea-pick").selectOption(polyIds0[0]);
    await tid(v, "ff-raArea-capture").click();
    await v.waitForTimeout(600);
    const got: Record<string, number> = {};
    const volTruth: Record<string, number> = {};
    for (const vol of VOLS) {
      await tid(v, `ff-${vol.field}-capture`).click();
      await v.waitForTimeout(700);
      const w = (vol.rect[1][0] - vol.rect[0][0]) * PS;
      const h = (vol.rect[1][1] - vol.rect[0][1]) * PS;
      volTruth[vol.field] = (w * h * INC * VOL_SLICES.length) / 1000;
      const tol = ((w + h) * screenMm * INC * VOL_SLICES.length) / 1000 + 0.05;
      got[vol.field] = numAt(await textOf(v, `ff-${vol.field}-value`), /^(\d+\.\d) mL/);
      check(near(got[vol.field], volTruth[vol.field], tol), `${vol.field} は真値 ${volTruth[vol.field].toFixed(1)} mL（面積 × 増分 ${INC} mm × ${VOL_SLICES.length} 枚、許容 ${tol.toFixed(2)} mL）`, got[vol.field]);
    }
    const rvSv = numAt(await textOf(v, "ff-rvSv-value"), /^(-?\d+\.\d) mL/);
    const lvSv = numAt(await textOf(v, "ff-lvSv-value"), /^(-?\d+\.\d) mL/);
    check(near(rvSv, got.rvEdv - got.rvEsv, 0.051) && near(lvSv, got.lvEdv - got.lvEsv, 0.051), "1 回拍出量は、画面の拡張末期 − 収縮末期", { rvSv, lvSv });
    const rvEf = numAt(await textOf(v, "ff-rvEf-value"), /^(-?\d+\.\d) %/);
    check(near(rvEf, 50, 3), "右室 EF は真値 50%（許容 3 ポイント = 描く位置の分解能）", rvEf);
    check((await tid(v, "ff-rvSliceWarn").count()) === 0 && (await tid(v, "ff-lvSliceWarn").count()) === 0, "拡張末期と収縮末期のスライスが同じなので、注意は出ない");
    const q0 = await textOf(v, "ff-qpqs-value");
    check(q0.trim() === "—" && /短絡の位置/.test(await textOf(v, "ff-qpqs-detail")), "短絡の位置を選ぶ前は Qp/Qs を出さない（負例）", q0);
    await tid(v, "ff-shuntLocation").selectOption("atrial");
    await v.waitForTimeout(300);
    const qTruth = (volTruth.rvEdv - volTruth.rvEsv) / (volTruth.lvEdv - volTruth.lvEsv);
    const q1 = numAt(await textOf(v, "ff-qpqs-value"), /^(\d+\.\d\d)/);
    check(near(q1, qTruth, 0.15) && near(q1, rvSv / lvSv, 0.08), `心房位: Qp/Qs は 右室 ÷ 左室の 1 回拍出量（真値 ${qTruth.toFixed(2)}）`, q1);
    check(/未評価の項目があります/.test(await textOf(v, "ff-qpqs-detail")), "弁逆流・複数の短絡が未評価の間は、その前提を式の横に書く", await textOf(v, "ff-qpqs-detail"));
    await tid(v, "ff-shuntLocation").selectOption("ventricular");
    await v.waitForTimeout(300);
    const q2 = numAt(await textOf(v, "ff-qpqs-value"), /^(\d+\.\d\d)/);
    check(near(q2, 1 / qTruth, 0.1), `心室位: 向きが逆（左室 ÷ 右室、真値 ${(1 / qTruth).toFixed(2)}）`, q2);
    await tid(v, "ff-valveRegurg").selectOption("present");
    await v.waitForTimeout(300);
    check((await textOf(v, "ff-qpqs-value")).trim() === "—" && /算出不可/.test(await textOf(v, "ff-qpqs-detail")), "弁逆流ありにすると Qp/Qs は「算出不可」（負例）", await textOf(v, "ff-qpqs-detail"));
    await tid(v, "ff-valveRegurg").selectOption("absent");
    await tid(v, "ff-shuntLocation").selectOption("atrial");
    await v.waitForTimeout(300);
    check(/CT の容積から Qp\/Qs/.test(await textOf(v, "ff-qpqsNote")), "CT では「検証は心房中隔欠損だけ」の注記が出る", await textOf(v, "ff-qpqsNote"));
    await tid(v, "ff-section-vessels").scrollIntoViewIfNeeded();
    await shot("2-findings-vessels.png");
    await tid(v, "ff-qpqs-value").scrollIntoViewIfNeeded();
    await shot("3-findings-ventricles.png");

    console.log("\n[5] 保存して、開き直すと値が戻る");
    await tid(v, "findings-save").click();
    await v.waitForTimeout(1500);
    notices = await noticesOf();
    check(notices.length === 2 && notices[1] === "保存しました。", "保存の通知が出る（入力ありの文）", notices);
    check(numAt(await textOf(v, "findings-last-saved"), /（(\d+) 回目の記録）/) === 2, "保存の回数が 2 になる", await textOf(v, "findings-last-saved"));
    await closeFindings(v);
    fw = await openFindings(v);
    check(numAt(await textOf(v, "ff-mpaDiameter-value"), /^(\d+\.\d) mm/) === mpa && numAt(await textOf(v, "ff-rvEdv-value"), /^(\d+\.\d) mL/) === got.rvEdv, "開き直すと、主肺動脈径と右室の容積が保存した値で戻る", { mpa: await textOf(v, "ff-mpaDiameter-value"), rvEdv: await textOf(v, "ff-rvEdv-value") });
    check((await tid(v, "ff-shuntLocation").inputValue()) === "atrial" && (await tid(v, "ff-valveRegurg").inputValue()) === "absent" && (await tid(v, "ff-multipleShunts").inputValue()) === "unassessed", "選んだ値は戻り、触っていない所見は「未評価」のまま");
    check((await tid(v, "ff-mpaDiameter-state").count()) === 0, "元の ROI がそのままなら「変わっています」は出ない");

    console.log("\n[6] 様式を切り替える: 心外の所見（画像の属性から読む値）");
    await tid(v, "findings-template").selectOption("extracardiac");
    await v.waitForTimeout(1500);
    const fov = await textOf(v, "ff-fov-value");
    const zr = await textOf(v, "ff-zRange-value");
    check(near(numAt(fov, /(\d+(?:\.\d+)?) mm/), truth.fovMm, 0.051), `視野は真値 ${truth.fovMm} mm（列数 × 画素間隔）`, fov);
    check(near(numAt(zr, /(\d+(?:\.\d+)?) mm/), truth.zRangeMm, 0.051), `最初と最後のスライスの距離は真値 ${truth.zRangeMm} mm`, zr);
    check(/保存した記録はありません/.test(await textOf(v, "findings-last-saved")), "様式ごとに記録は別（この様式はまだ 0 件）", await textOf(v, "findings-last-saved"));
    await shot("4-findings-extracardiac.png");
    await closeFindings(v);

    // ---------------------------------------------------------------- CT の ECV
    console.log("\n[7] CT の ECV: 既定のまま開く（タイル未選択）");
    await addTile(v, "FX-POST");
    let ew = await openEcv(v);
    check((await tid(v, "ct-ecv-tile-pre").inputValue()) === "" && (await tid(v, "ct-ecv-tile-post").inputValue()) === "", "造影前・遅延相のタイルは既定で未選択");
    check((await tid(v, "ct-ecv-result").count()) === 0 && (await tid(v, "ct-ecv-save").isDisabled()), "既定のままでは値が出ず、保存できない");
    await shot("5-ecv-default.png");
    await closeEcv(v);

    // 外部 AI クライアントの受け口（保存の前）
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    check(fs.existsSync(endpoint), "受け口が待ち受けている");
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "cardiac-check-client");
    await mcp.init();
    const hidden = await mcp.call(TOOL, {});
    check(hidden.isError && /unknown-tool/.test(hidden.text), "公開していない間は unknown-tool（負例）", hidden.text);
    const exposed = await mainPage.evaluate((p) => (window as unknown as { graphyDesktop: { setMcp: (x: unknown) => Promise<{ ok: boolean; error?: string }> } }).graphyDesktop.setMcp(p), { pluginTools: [PLUGIN_ID] });
    check(exposed.ok, "環境設定からプラグインのツールを公開できる", exposed);
    const empty = await mcp.call(TOOL, {});
    const emptyData = (empty.json as { data?: { ok?: boolean; found?: boolean } } | null)?.data;
    check(!empty.isError && emptyData?.ok === true && emptyData?.found === false, "保存の前は found:false（値を作らない）", empty.text);

    console.log("\n[8] 各タイルに心筋・血液の ROI を描いて役割を付ける");
    /**
     * タイルの中央を画像の中央とみなし、帯の中に収まる小さな矩形を描く。帯は幅 100 画素・高さ 216 画素あり、
     * 表示の拡大率が想定の 6 割まで小さくても帯の内側に入る。入ったかどうかは、平均が真値で SD が 0 かで確かめる。
     */
    const N = truth.grid.size;
    const bandCenter = (cols: [number, number]) => (cols[0] + cols[1]) / 2 - N / 2;
    async function drawBandRoi(desc: string, cols: [number, number]): Promise<void> {
      const t = await tileByDesc(v, desc);
      const box = await canvasBox(t.root);
      const s = Math.min(box.width, box.height) / N;
      const cx = box.x + box.width / 2 + bandCenter(cols) * s;
      const cy = box.y + box.height / 2;
      await pickTool(v, "roi", /(矩形 ROI|Rectangle ROI)\s*$/);
      await drag(v, [cx - 12 * s, cy - 18 * s], [cx + 12 * s, cy + 18 * s]);
    }
    const ecvKnown = new Set<string>();
    async function addRoleRoi(desc: string, phase: "pre" | "post", role: "myo" | "blood", other: { pre: string; post: string }): Promise<void> {
      await drawBandRoi(desc, role === "myo" ? truth.regions.myoCols : truth.regions.bloodCols);
      ew = await openEcv(v);
      await selectTile(v, "pre", other.pre);
      await selectTile(v, "post", other.post);
      const ids = await v.evaluate((p) => Array.from(document.querySelectorAll(`[data-testid="ct-ecv-roles-${p}"] select`)).map((e) => e.getAttribute("data-testid")!.replace("ct-ecv-role-", "")), phase);
      const fresh = ids.filter((id) => !known.has(id) && !ecvKnown.has(id));
      if (fresh.length !== 1) throw new Error(`新しい ROI が 1 つではない（${fresh.length}）: ${desc} ${role}`);
      ecvKnown.add(fresh[0]);
      await v.locator(`[data-testid="ct-ecv-roles-${phase}"] [data-testid="ct-ecv-role-${fresh[0]}"]`).selectOption(role);
      await v.waitForTimeout(600);
      await closeEcv(v);
    }
    await setZ(v, pre.root, 6);
    const main2 = { pre: "FX-PRE", post: "FX-POST" };
    await addRoleRoi("FX-PRE", "pre", "myo", main2);
    await addRoleRoi("FX-PRE", "pre", "blood", main2);
    await addRoleRoi("FX-POST", "post", "myo", main2);
    await addRoleRoi("FX-POST", "post", "blood", main2);

    console.log("\n[9] タイルを選び、ヘマトクリットを入れる");
    ew = await openEcv(v);
    await selectTile(v, "pre", "FX-PRE");
    await selectTile(v, "post", "FX-PRE");
    check((await tid(v, "ct-ecv-result").count()) === 0 && (await tid(v, "ct-ecv-reason").count()) === 1, "造影前と遅延相に同じシリーズを選ぶと、値を出さない（負例）", await textOf(v, "ct-ecv-reason"));
    await selectTile(v, "post", "FX-POST");
    const cell = async (id: string) => ({ text: await textOf(v, id), mean: numAt(await textOf(v, id), /^(-?\d+\.\d) HU/), sd: numAt(await textOf(v, id), /SD (\d+\.\d)/) });
    const cells = { preMyo: await cell("ct-ecv-pre-myo"), preBlood: await cell("ct-ecv-pre-blood"), postMyo: await cell("ct-ecv-post-myo"), postBlood: await cell("ct-ecv-post-blood") };
    check(cells.preMyo.mean === truth.hu.pre.myo && cells.preMyo.sd === 0 && cells.preBlood.mean === truth.hu.pre.blood && cells.preBlood.sd === 0, `造影前の平均は真値（心筋 ${truth.hu.pre.myo}・血液 ${truth.hu.pre.blood} HU、SD 0 = ROI が帯の内側）`, { myo: cells.preMyo.text, blood: cells.preBlood.text });
    check(cells.postMyo.mean === truth.hu.post.myo && cells.postMyo.sd === 0 && cells.postBlood.mean === truth.hu.post.blood && cells.postBlood.sd === 0, `遅延相の平均は真値（心筋 ${truth.hu.post.myo}・血液 ${truth.hu.post.blood} HU、SD 0）`, { myo: cells.postMyo.text, blood: cells.postBlood.text });
    check((await tid(v, "ct-ecv-result").count()) === 0 && /ヘマトクリットの実測値/.test(await textOf(v, "ct-ecv-reason")), "ヘマトクリットが無い間は値を出さない（既定値を置かない・負例）", await textOf(v, "ct-ecv-reason"));
    check(near(numAt(await textOf(v, "ct-ecv-delay-tags"), /: (\d+\.\d) 分/), truth.delayMin, 0.051), `属性から計算した遅延時間は真値 ${truth.delayMin} 分`, await textOf(v, "ct-ecv-delay-tags"));
    check(/120/.test(await textOf(v, "ct-ecv-cond-kvp")) && /KERNEL-A/.test(await textOf(v, "ct-ecv-cond-kernel")), "条件の確認に、管電圧と再構成関数の値が出る", { kvp: await textOf(v, "ct-ecv-cond-kvp"), kernel: await textOf(v, "ct-ecv-cond-kernel") });
    await tid(v, "ct-ecv-hct").fill("0.4");
    await tid(v, "ct-ecv-hct").press("Tab");
    await v.waitForTimeout(700);
    check((await tid(v, "ct-ecv-result").count()) === 0 && /% で入れてください/.test(await textOf(v, "ct-ecv-reason")), "ヘマトクリットに 0.4 と入れると、分率とみなして値を出さない（負例）", await textOf(v, "ct-ecv-reason"));
    await tid(v, "ct-ecv-hct").fill(String(truth.hematocritPct));
    await tid(v, "ct-ecv-hct").press("Tab");
    await v.waitForTimeout(700);
    const res = await textOf(v, "ct-ecv-result");
    check(near(numAt(res, /= (\d+\.\d) %$/), truth.ecvPct, 0.051), `ECV は真値 ${truth.ecvPct.toFixed(1)}%（(1 − 0.40) × 50 ÷ 100）`, res);
    check(Number(await textOf(v, "ct-ecv-delta-myo")) === truth.deltaHu.myo && Number(await textOf(v, "ct-ecv-delta-blood")) === truth.deltaHu.blood, `ΔHU は真値（心筋 ${truth.deltaHu.myo}・血液 ${truth.deltaHu.blood}）`, { myo: await textOf(v, "ct-ecv-delta-myo"), blood: await textOf(v, "ct-ecv-delta-blood") });
    check((await tid(v, "ct-ecv-confirmed-note").count()) === 0 && (await tid(v, "ct-ecv-confirm-same").count()) === 0, "条件が属性で同じと分かるときは、確認の欄を出さない");
    await shot("6-ecv-result.png");

    console.log("\n[10] 保存して、外部 AI 向けのツールで読む");
    await tid(v, "ct-ecv-save").click();
    await v.waitForTimeout(1500);
    notices = await noticesOf();
    check(notices.length === 3 && /保存/.test(notices[2]), "保存の通知が出る", notices);
    const saved = await textOf(v, "ct-ecv-last-saved");
    check(near(numAt(saved, /ECV (\d+\.\d) %/), truth.ecvPct, 0.051) && numAt(saved, /（(\d+) 件目）/) === 1, "「最後の保存」に ECV と 1 件目が出る", saved);
    const gotTool = await mcp.call(TOOL, {});
    const wrap = gotTool.json as { untrusted?: boolean; source?: string; data?: Record<string, any> } | null;
    check(!gotTool.isError && wrap?.untrusted === true && wrap?.source === `plugin:${PLUGIN_ID}`, "ツールが通り、結果に untrusted と source が付く", gotTool.text.slice(0, 200));
    const data = wrap?.data ?? {};
    check(data.found === true && data.savedCount === 1, "保存した記録が 1 件見つかる", { found: data.found, savedCount: data.savedCount });
    check(near(data.ecvPct, truth.ecvPct, 0.051) && data.hematocritPct === truth.hematocritPct && data.deltaHu?.myocardium === truth.deltaHu.myo && data.deltaHu?.blood === truth.deltaHu.blood, "ECV・ヘマトクリット・ΔHU が画面と同じ", { ecvPct: data.ecvPct, hematocritPct: data.hematocritPct, deltaHu: data.deltaHu });
    check(data.rois?.preMyo?.meanHu === truth.hu.pre.myo && data.rois?.delayedBlood?.meanHu === truth.hu.post.blood, "4 つの ROI の平均が画面と同じ", data.rois);
    check(data.conditions?.tubeVoltage === "same" && data.conditions?.kernel === "same" && data.conditions?.confirmedSameByUser === false, "条件は「同じ」・利用者の確認なし", data.conditions);
    const secrets = [truth.patientId, truth.patientName, truth.studyUid, ...Object.values(truth.seriesUids), ...ecvKnown];
    check(secrets.every((s) => s.length >= 3 && !gotTool.text.includes(s)), "結果に患者 ID・氏名・UID（ROI の UID を含む）が 0 件", { kinds: secrets.length });
    const audit = fs.existsSync(path.join(userData, "mcp-audit.jsonl")) ? fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8") : "";
    check(audit.includes("cardiac_ct_ecv_result") && [truth.patientId, truth.patientName, truth.studyUid].every((s) => !audit.includes(s) && !mcp!.stderr.includes(s)), "監査ログにツール名が残り、患者の値は 0 件");
    await closeEcv(v);

    console.log("\n[11] 管電圧が違うシリーズ・属性の無いシリーズ（負例）");
    await addTile(v, "FX-POST-100KV");
    const kv = { pre: "FX-PRE", post: "FX-POST-100KV" };
    await addRoleRoi("FX-POST-100KV", "post", "myo", kv);
    await addRoleRoi("FX-POST-100KV", "post", "blood", kv);
    ew = await openEcv(v);
    await selectTile(v, "pre", "FX-PRE");
    await selectTile(v, "post", "FX-POST-100KV");
    await tid(v, "ct-ecv-hct").fill(String(truth.hematocritPct));
    await tid(v, "ct-ecv-hct").press("Tab");
    await v.waitForTimeout(800);
    check((await tid(v, "ct-ecv-result").count()) === 0 && /条件が違うため、ECV を出しません/.test(await textOf(v, "ct-ecv-reason")) && (await tid(v, "ct-ecv-save").isDisabled()), "管電圧が違うと、ROI とヘマトクリットがそろっていても ECV を出さず、保存もできない", await textOf(v, "ct-ecv-reason"));
    check(/120/.test(await textOf(v, "ct-ecv-cond-kvp")) && /100/.test(await textOf(v, "ct-ecv-cond-kvp")) && /違います/.test(await textOf(v, "ct-ecv-cond-kvp")), "管電圧の行に 120 / 100 と「違います」が出る", await textOf(v, "ct-ecv-cond-kvp"));
    check((await tid(v, "ct-ecv-confirm-same").count()) === 0, "違うと分かっているときは、「同じ条件で撮った」の確認欄を出さない");
    await shot("7-ecv-mismatch.png");
    await closeEcv(v);

    await addTile(v, "FX-POST-NOTAG");
    const nt = { pre: "FX-PRE", post: "FX-POST-NOTAG" };
    await addRoleRoi("FX-POST-NOTAG", "post", "myo", nt);
    await addRoleRoi("FX-POST-NOTAG", "post", "blood", nt);
    ew = await openEcv(v);
    await selectTile(v, "pre", "FX-PRE");
    await selectTile(v, "post", "FX-POST-NOTAG");
    await tid(v, "ct-ecv-hct").fill(String(truth.hematocritPct));
    await tid(v, "ct-ecv-hct").press("Tab");
    await v.waitForTimeout(800);
    check((await tid(v, "ct-ecv-result").count()) === 0 && (await tid(v, "ct-ecv-confirm-same").count()) === 1 && !(await tid(v, "ct-ecv-confirm-same").isChecked()), "属性が無く確認できないと、既定では ECV を出さず、確認の欄（未チェック）が出る");
    await tid(v, "ct-ecv-confirm-same").check();
    await v.waitForTimeout(800);
    const res2 = await textOf(v, "ct-ecv-result");
    check(near(numAt(res2, /= (\d+\.\d) %$/), truth.ecvPct, 0.051) && (await tid(v, "ct-ecv-confirmed-note").count()) === 1, "利用者が確認にチェックすると計算し、「利用者の確認で計算」と出る", res2);
    await shot("8-ecv-confirmed.png");
    await selectTile(v, "post", "FX-POST");
    await selectTile(v, "post", "FX-POST-NOTAG");
    check((await tid(v, "ct-ecv-result").count()) === 0 && !(await tid(v, "ct-ecv-confirm-same").isChecked()), "タイルを選び直すと、確認のチェックは外れる（別のシリーズへ持ち越さない）");
    void fw;
    void ew;

    console.log("\n[12] 画像の大きさ");
    check(size.dpr === 1 && shots.length === 8 && shots.every((s) => s.w === size.width && s.h === size.height), `撮影した画像は ${shots.length} 枚とも窓と同じ大きさ（${size.width}×${size.height}、拡大率 ${size.dpr}）`, shots);
    await v.close();
  } finally {
    mcp?.close();
    await d.stop().catch(() => undefined);
  }
  process.exit(summary() > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
