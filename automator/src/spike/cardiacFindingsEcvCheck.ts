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
/** 窓を閉じる。未保存の入力の確認が出たら［保存せずに閉じる］を押す。戻り値は確認が出たか。 */
async function closeWindow(v: Page, windowId: string, prefix: string): Promise<boolean> {
  let asked = false;
  if ((await v.locator(`#${windowId}`).count()) > 0) {
    await tid(v, `${prefix}-close`).click();
    await v.waitForTimeout(200);
    if ((await tid(v, `${prefix}-confirm-discard`).count()) > 0) {
      asked = true;
      await tid(v, `${prefix}-confirm-discard`).click();
    }
    await v.locator(`#${windowId}`).waitFor({ state: "detached", timeout: 5_000 });
  }
  await closePluginPanel(v);
  return asked;
}
const closeFindings = (v: Page): Promise<boolean> => closeWindow(v, "graphy-cardiac-findings", "findings");
/** 様式を切り替える。未保存の入力の確認が出たら［保存せずに切り替える］を押す。 */
async function switchTemplate(v: Page, id: string): Promise<void> {
  await tid(v, "findings-template").selectOption(id);
  await v.waitForTimeout(200);
  if ((await tid(v, "findings-confirm-discard").count()) > 0) await tid(v, "findings-confirm-discard").click();
}
/** 窓の中の「状態の行」の文と種類（ok・error・info）。出ていなければ空。 */
async function statusOf(v: Page, id: string): Promise<{ text: string; kind: string | null }> {
  const e = tid(v, id);
  if ((await e.count()) === 0) return { text: "", kind: null };
  return { text: (await e.first().innerText()).trim(), kind: await e.first().getAttribute("data-kind") };
}
async function openEcv(v: Page): Promise<Locator> {
  await openPluginPanel(v);
  await tid(v, "cardiac-open-ctEcv").click();
  const w = v.locator("#graphy-cardiac-ct-ecv");
  await w.waitFor({ state: "visible", timeout: 15_000 });
  await v.waitForTimeout(1200);
  return w;
}
const closeEcv = (v: Page): Promise<boolean> => closeWindow(v, "graphy-cardiac-ct-ecv", "ct-ecv");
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
    // プラグインの通知（host.notify）は本体が alert で出す。alert は操作を止めるので、先に差し替えて回数を控える。
    // 窓の中の操作の結果は「状態の行」に出るので、最後まで 1 回も呼ばれないことを確かめる。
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
    let st = await statusOf(v, "findings-message");
    check(st.kind === "ok" && /何も入力していない状態で保存/.test(st.text), "既定のまま保存すると、窓の中の状態の行に「何も入力していない状態で保存」と出る", st);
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
    // 長さの ROI の並びは描いた順とは限らないので、2 本を別のスライスに描き、選択肢の「(z N)」で見分ける。
    const L_SLICES = [5, 4];

    console.log("\n[2a] 窓を動かして、窓があった場所に ROI を描く（1 本目の長さ）");
    {
      await setZ(v, pre.root, L_SLICES[0]);
      const { at } = await pixelsToPage(v, L1);
      fw = await openFindings(v);
      const box0 = (await fw.boundingBox())!;
      const covered = (p: Px): Promise<boolean> => v.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest("#graphy-cardiac-findings"), p);
      check((await covered(at[0])) && (await covered(at[1])), "動かす前は、長さを描く場所が窓の下に隠れている", { at, box0 });
      // 描く場所が窓の外になる側（右端か左端）へ、画面の外まで引っぱる
      const toRight = Math.max(at[0][0], at[1][0]) < size.width - box0.width - 10;
      const bar = (await tid(v, "findings-drag").boundingBox())!;
      await v.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
      await v.mouse.down();
      await v.mouse.move(toRight ? size.width + 400 : -400, bar.y + 200, { steps: 15 });
      await v.mouse.up();
      await v.waitForTimeout(400);
      const box1 = (await fw.boundingBox())!;
      const atEdge = toRight ? Math.abs(box1.x + box1.width - size.width) < 1 : Math.abs(box1.x) < 1;
      check(atEdge && box1.y >= 0 && box1.y + box1.height <= size.height + 0.5 && Math.abs(box1.width - box0.width) < 1 && Math.abs(box1.x - box0.x) > 50, `窓は動き、画面の外へは出ない（${toRight ? "右" : "左"}端で止まる）`, { box0, box1 });
      check(!(await covered(at[0])) && !(await covered(at[1])), "動かした後は、その場所に画像が見えている", { at, box1 });
      await pickTool(v, "measure", /(長さ|Length)\s*$/);
      await drag(v, at[0], at[1]);
      await v.waitForTimeout(600);
      check((await fw.count()) === 1, "ROI を描く間、窓は開いたまま");
      // 長さの ROI が 1 本だけなので、選ばずに取り込める
      await tid(v, "ff-mpaDiameter-capture").click();
      await v.waitForTimeout(800);
      const got = numAt(await textOf(v, "ff-mpaDiameter-value"), /^(\d+\.\d) mm/);
      const want = Math.hypot(L1[1][0] - L1[0][0], L1[1][1] - L1[0][1]) * PS;
      check(near(got, want, lenTol), `窓を開いたまま、窓があった場所に描いた長さを取り込める（真値 ${want.toFixed(1)} mm）`, { got, want, lenTol });
      await shot("9-window-moved.png");
      check(await closeFindings(v), "取り込んだまま（未保存で）閉じると確認が出る →［保存せずに閉じる］");
      fw = await openFindings(v);
      const box2 = (await fw.boundingBox())!;
      check(Math.abs(box2.x - box1.x) < 1 && Math.abs(box2.y - box1.y) < 1, "開き直すと、動かした位置に出る", { box1, box2 });
      check((await tid(v, "ff-mpaDiameter-value").count()) === 0, "保存せずに閉じた取り込みは残っていない");
      check(!(await closeFindings(v)), "何も入力していなければ、確認なしで閉じる");
    }
    {
      await setZ(v, pre.root, L_SLICES[1]);
      await pickTool(v, "measure", /(長さ|Length)\s*$/);
      const { at } = await pixelsToPage(v, L2);
      await drag(v, at[0], at[1]);
    }
    await setZ(v, pre.root, 5);
    await pickTool(v, "roi", /(矩形 ROI|Rectangle ROI)\s*$/);
    {
      const { at } = await pixelsToPage(v, AREA);
      await drag(v, at[0], at[1]);
    }
    fw = await openFindings(v);
    const lenTruth = (L: [Px, Px]) => Math.hypot(L[1][0] - L[0][0], L[1][1] - L[0][1]) * PS;
    const lengthOptions = await tid(v, "ff-mpaDiameter-pick").evaluate((s) => Array.from((s as HTMLSelectElement).options).filter((o) => o.value).map((o) => ({ value: o.value, text: o.textContent ?? "" })));
    const lengthIds = L_SLICES.map((z) => lengthOptions.find((o) => o.text.includes(`(z ${z + 1})`))?.value ?? "");
    check(lengthOptions.length === 2 && lengthIds.every(Boolean) && lengthIds[0] !== lengthIds[1], "長さの ROI が 2 本あり、どれを使うか選ぶ欄にスライス番号つきで出る", lengthOptions.map((o) => o.text));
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
    st = await statusOf(v, "findings-message");
    check(st.kind === "ok" && st.text === "保存しました。", "保存の結果が状態の行に出る（入力ありの文）", st);
    check(numAt(await textOf(v, "findings-last-saved"), /（(\d+) 回目の記録）/) === 2, "保存の回数が 2 になる", await textOf(v, "findings-last-saved"));
    await closeFindings(v);
    fw = await openFindings(v);
    check(numAt(await textOf(v, "ff-mpaDiameter-value"), /^(\d+\.\d) mm/) === mpa && numAt(await textOf(v, "ff-rvEdv-value"), /^(\d+\.\d) mL/) === got.rvEdv, "開き直すと、主肺動脈径と右室の容積が保存した値で戻る", { mpa: await textOf(v, "ff-mpaDiameter-value"), rvEdv: await textOf(v, "ff-rvEdv-value") });
    check((await tid(v, "ff-shuntLocation").inputValue()) === "atrial" && (await tid(v, "ff-valveRegurg").inputValue()) === "absent" && (await tid(v, "ff-multipleShunts").inputValue()) === "unassessed", "選んだ値は戻り、触っていない所見は「未評価」のまま");
    check((await tid(v, "ff-mpaDiameter-state").count()) === 0, "元の ROI がそのままなら「変わっています」は出ない");

    console.log("\n[6] 様式を切り替える: 心外の所見（画像の属性から読む値）");
    await switchTemplate(v, "extracardiac");
    await v.waitForTimeout(1500);
    const fov = await textOf(v, "ff-fov-value");
    const zr = await textOf(v, "ff-zRange-value");
    check(near(numAt(fov, /(\d+(?:\.\d+)?) mm/), truth.fovMm, 0.051), `視野は真値 ${truth.fovMm} mm（列数 × 画素間隔）`, fov);
    check(near(numAt(zr, /(\d+(?:\.\d+)?) mm/), truth.zRangeMm, 0.051), `最初と最後のスライスの距離は真値 ${truth.zRangeMm} mm`, zr);
    check(/保存した記録はありません/.test(await textOf(v, "findings-last-saved")), "様式ごとに記録は別（この様式はまだ 0 件）", await textOf(v, "findings-last-saved"));
    await shot("4-findings-extracardiac.png");

    console.log("\n[6b] 残りの様式: 計算値と、画像の属性から読む値");
    // 断面積・CT 値の取り込みに使う面の ROI をもう 1 つ描く。心筋役の帯（造影前 40 HU）の中、他の面の ROI が無いスライスに置く。
    const AREA2: [Px, Px] = [[40, 100], [100, 160]];
    const AREA2_SLICE = 1;
    await closeFindings(v);
    await setZ(v, pre.root, AREA2_SLICE);
    await pickTool(v, "roi", /(矩形 ROI|Rectangle ROI)\s*$/);
    {
      const { at } = await pixelsToPage(v, AREA2);
      await drag(v, at[0], at[1]);
    }
    await setZ(v, pre.root, 5);
    fw = await openFindings(v);
    const rectCm2 = (r: [Px, Px]) => ((r[1][0] - r[0][0]) * PS * (r[1][1] - r[0][1]) * PS) / 100;
    const rectTol = (r: [Px, Px]) => (((r[1][0] - r[0][0]) + (r[1][1] - r[0][1])) * PS * screenMm) / 100 + 0.05;
    /** 面の ROI を選ぶ欄から、スライス番号（0 始まり）で 1 つだけ選んで取り込む。 */
    const captureFace = async (id: string, sliceIndex: number, valueRe: RegExp) => {
      const opts = await tid(v, `ff-${id}-pick`).evaluate((sel) => Array.from((sel as HTMLSelectElement).options).filter((o) => o.value).map((o) => ({ value: o.value, text: o.textContent ?? "" })));
      const hit = opts.filter((o) => o.text.includes(`(z ${sliceIndex + 1})`));
      if (hit.length !== 1) throw new Error(`スライス ${sliceIndex + 1} の面の ROI が 1 つではない（${hit.length}）: ${id}`);
      await tid(v, `ff-${id}-pick`).selectOption(hit[0].value);
      await tid(v, `ff-${id}-capture`).click();
      await v.waitForTimeout(700);
      return numAt(await textOf(v, `ff-${id}-value`), valueRe);
    };
    const useTemplate = async (id: string) => {
      await switchTemplate(v, id);
      await v.waitForTimeout(1500);
    };
    const typeIn = async (id: string, value: string) => {
      await tid(v, `ff-${id}`).fill(value);
      await tid(v, `ff-${id}`).press("Tab");
      await v.waitForTimeout(250);
    };
    const captureLength = async (id: string, roiUid: string) => {
      await tid(v, `ff-${id}-pick`).selectOption(roiUid);
      await tid(v, `ff-${id}-capture`).click();
      await v.waitForTimeout(600);
      return numAt(await textOf(v, `ff-${id}-value`), /^(\d+\.\d) mm/);
    };
    /** 保存して通知を確かめ、窓を閉じて開き直し、同じ様式を選び直す。 */
    const saveAndReopen = async (templateId: string, label: string, expectedCount: number) => {
      await tid(v, "findings-save").click();
      await v.waitForTimeout(1500);
      const saved = await statusOf(v, "findings-message");
      check(saved.kind === "ok" && saved.text === "保存しました。", `${label}: 保存の結果が状態の行に出る`, saved);
      check(!(await closeFindings(v)), `${label}: 保存の直後は、確認なしで閉じる`);
      fw = await openFindings(v);
      await useTemplate(templateId);
      check(numAt(await textOf(v, "findings-last-saved"), /（(\d+) 回目の記録）/) === expectedCount, `${label}: 開き直すと「${expectedCount} 回目の記録」と出る`, await textOf(v, "findings-last-saved"));
    };
    /** 窓の中の選択欄のうち、指定した値の選択肢を持つものの目印（上から順）。 */
    const selectsWith = (value: string): Promise<string[]> =>
      v.evaluate((val) => Array.from(document.querySelectorAll('#graphy-cardiac-findings select[data-testid^="ff-"]'))
        .filter((s) => !/^ff-role-|-pick$/.test(s.getAttribute("data-testid")!) && Array.from((s as HTMLSelectElement).options).some((o) => o.value === val))
        .map((s) => s.getAttribute("data-testid")!), value);
    const derivedOf = async (id: string) => ({ value: (await textOf(v, `ff-${id}-value`)).trim(), detail: await textOf(v, `ff-${id}-detail`) });

    // ファロー四徴症（術前）: McGoon 比 = (右 + 左肺動脈径) ÷ 下行大動脈径
    await useTemplate("tof-pre");
    check((await derivedOf("mcgoon")).value === "—", "ファロー四徴症（術前）: 径が無い間は McGoon 比を出さない（負例）", await derivedOf("mcgoon"));
    const rpa = await captureLength("rpaDiameter", lengthIds[0]);
    const lpa = await captureLength("lpaDiameter", lengthIds[1]);
    const dao = await captureLength("descAoDiameter", lengthIds[0]);
    const mcTruth = (lenTruth(L1) + lenTruth(L2)) / lenTruth(L1);
    const mc = numAt((await derivedOf("mcgoon")).value, /^(\d+\.\d\d)/);
    check(near(mc, mcTruth, 0.05) && near(mc, (rpa + lpa) / dao, 0.011), `McGoon 比は真値 ${mcTruth.toFixed(2)}（(40 + 30) ÷ 40 mm）`, { mc, rpa, lpa, dao });
    check((await derivedOf("nakata")).value === "—", "断面積と身長・体重が無い間は Nakata 指数を出さない（負例）", await derivedOf("nakata"));
    // Nakata 指数 =（右 + 左肺動脈の断面積）÷ 体表面積。真値は矩形の大きさと Mosteller の式から別に計算する。
    const rpaA = await captureFace("rpaArea", AREA2_SLICE, /^(\d+\.\d+) cm²/);
    const lpaA = await captureFace("lpaArea", 5, /^(\d+\.\d+) cm²/);
    check(near(rpaA, rectCm2(AREA2), rectTol(AREA2)) && near(lpaA, rectCm2(AREA), rectTol(AREA)), `右・左肺動脈の断面積は真値 ${rectCm2(AREA2).toFixed(2)}・${rectCm2(AREA).toFixed(2)} cm²`, { rpaA, lpaA });
    check((await derivedOf("nakata")).value === "—", "断面積があっても、身長・体重が無い間は Nakata 指数を出さない（負例）", await derivedOf("nakata"));
    const HEIGHT = 160, WEIGHT = 57.6;
    await typeIn("heightCm", String(HEIGHT));
    await typeIn("weightKg", String(WEIGHT));
    const bsaTruth = Math.sqrt((HEIGHT * WEIGHT) / 3600);
    const nakataTruth = ((rectCm2(AREA2) + rectCm2(AREA)) * 100) / bsaTruth;
    const nakataTol = ((rectTol(AREA2) + rectTol(AREA)) * 100) / bsaTruth;
    const nk = numAt((await derivedOf("nakata")).value, /^(\d+)/);
    check(near(nk, nakataTruth, nakataTol) && near(nk, ((rpaA + lpaA) * 100) / bsaTruth, 1.2), `Nakata 指数は真値 ${nakataTruth.toFixed(0)} mm²/m²（(9.00 + 6.00 cm²) × 100 ÷ 体表面積 ${bsaTruth.toFixed(2)} m²。許容 ${nakataTol.toFixed(0)}）`, { nk, detail: (await derivedOf("nakata")).detail });
    await tid(v, "ff-mcgoon-value").scrollIntoViewIfNeeded();
    await shot("4b-findings-tof.png");
    await saveAndReopen("tof-pre", "ファロー四徴症（術前）", 1);
    check(numAt(await textOf(v, "ff-rpaDiameter-value"), /^(\d+\.\d) mm/) === rpa && numAt((await derivedOf("mcgoon")).value, /^(\d+\.\d\d)/) === mc, "ファロー四徴症（術前）: 径と McGoon 比が保存した値で戻る", { rpa: await textOf(v, "ff-rpaDiameter-value"), mcgoon: (await derivedOf("mcgoon")).value });
    check(numAt((await derivedOf("nakata")).value, /^(\d+)/) === nk && (await tid(v, "ff-heightCm").inputValue()) === String(HEIGHT), "ファロー四徴症（術前）: 身長と Nakata 指数が保存した値で戻る", await derivedOf("nakata"));
    for (const [tplId, label] of [["tof-post", "ファロー四徴症（術後）"], ["dorv", "両大血管右室起始"]] as const) {
      await useTemplate(tplId);
      const f = await selectsWith("present");
      check(f.length >= 2 && (await tid(v, f[0]).inputValue()) === "unassessed", `${label}: 所見の欄があり、初期値は「未評価」`, f.length);
      await tid(v, f[0]).selectOption("present");
      await tid(v, f[1]).selectOption("indeterminate");
      await v.waitForTimeout(300);
      if (tplId === "dorv") await shot("4f-findings-dorv.png");
      await saveAndReopen(tplId, label, 1);
      check((await tid(v, f[0]).inputValue()) === "present" && (await tid(v, f[1]).inputValue()) === "indeterminate" && (f.length < 3 || (await tid(v, f[2]).inputValue()) === "unassessed"), `${label}: 選んだ所見（あり・判定不能）が戻り、触っていない所見は「未評価」のまま`, { a: await tid(v, f[0]).inputValue(), b: await tid(v, f[1]).inputValue() });
    }

    // Fontan 術後: 流量からの計算値（CT なので CMR の値の転記）
    await useTemplate("fontan");
    const FLOW = { flowSvc: 1.0, flowIvc: 2.0, flowRpa: 1.2, flowLpa: 1.8, flowPvTotal: 3.6 };
    for (const [id, x] of Object.entries(FLOW)) await typeIn(id, String(x));
    const qsV = numAt((await derivedOf("qs")).value, /^(\d+\.\d+)/);
    const colV = numAt((await derivedOf("collateralFlow")).value, /^(\d+\.\d+)/);
    const shareV = numAt((await derivedOf("rpaShare")).value, /^(\d+(?:\.\d+)?) %/);
    const fqV = numAt((await derivedOf("qpqs")).value, /^(\d+\.\d\d)/);
    check(near(qsV, FLOW.flowSvc + FLOW.flowIvc, 0.051), "Fontan: 体循環の流量 Qs は真値 3.0 L/min（上大静脈 1.0 + 下大静脈 2.0）", qsV);
    check(near(colV, FLOW.flowPvTotal - FLOW.flowRpa - FLOW.flowLpa, 0.051), "側副の流量は真値 0.6 L/min（肺静脈 3.6 −（右 1.2 + 左 1.8））", colV);
    check(near(shareV, (FLOW.flowRpa / (FLOW.flowRpa + FLOW.flowLpa)) * 100, 0.051), "右肺動脈の分配率は真値 40%", { shareV, shown: (await derivedOf("rpaShare")).value });
    check(near(fqV, FLOW.flowPvTotal / (FLOW.flowSvc + FLOW.flowIvc), 0.0051), "Qp/Qs は真値 1.20（肺静脈 3.6 ÷ 3.0）", fqV);
    await tid(v, "ff-collateralFlow-value").scrollIntoViewIfNeeded();
    await shot("4c-findings-fontan.png");
    await typeIn("flowPvTotal", "2.5");
    const colNeg = await derivedOf("collateralFlow");
    check(colNeg.value === "—" && /出しません/.test(colNeg.detail), "肺静脈の合計が左右の肺動脈の和より小さいと、側副の流量を出さない（負の値を作らない・負例）", colNeg);
    await typeIn("flowSvc", "99");
    check(/0.*30/.test(await textOf(v, "ff-flowSvc-error")) && near(numAt((await derivedOf("qs")).value, /^(\d+\.\d+)/), 3.0, 0.051), "範囲の外の値（99 L/min）は入らず、範囲を示す（前の値のまま・負例）", await textOf(v, "ff-flowSvc-error"));

    // 充盈欠損があって遅延相が無いとき、血栓の判定の初期値を「判定保留」にする。
    await tid(v, "ff-fillingDefect").selectOption("present");
    await v.waitForTimeout(300);
    check((await tid(v, "ff-thrombusCall").inputValue()) === "" && (await tid(v, "ff-streamNote").count()) === 0, "充盈欠損「あり」だけでは、血栓の判定は未選択のまま（撮影相が未選択・負例）", await tid(v, "ff-thrombusCall").inputValue());
    await tid(v, "ff-phase").selectOption("both");
    await v.waitForTimeout(300);
    check((await tid(v, "ff-thrombusCall").inputValue()) === "", "遅延相があるときは「判定保留」を入れない（負例）", await tid(v, "ff-thrombusCall").inputValue());
    await tid(v, "ff-phase").selectOption("early");
    await v.waitForTimeout(300);
    check((await tid(v, "ff-thrombusCall").inputValue()) === "pending" && /遅延相がありません/.test(await textOf(v, "ff-streamNote")), "撮影相が「早期だけ」になると、血栓の判定が「判定保留」になり、遅延相が無い旨の注意が出る", await tid(v, "ff-thrombusCall").inputValue());
    await tid(v, "ff-thrombusCall").scrollIntoViewIfNeeded();
    await shot("4h-findings-fontan-thrombus.png");
    await tid(v, "ff-thrombusCall").selectOption("suspected");
    await tid(v, "ff-phase").selectOption("both");
    await v.waitForTimeout(200);
    await tid(v, "ff-phase").selectOption("early");
    await v.waitForTimeout(300);
    check((await tid(v, "ff-thrombusCall").inputValue()) === "suspected", "利用者が選んだ判定（血栓を疑う）は、条件が変わっても書き換えない");
    await typeIn("flowPvTotal", String(FLOW.flowPvTotal));
    await saveAndReopen("fontan", "Fontan 術後", 1);
    check((await tid(v, "ff-fillingDefect").inputValue()) === "present" && (await tid(v, "ff-phase").inputValue()) === "early" && (await tid(v, "ff-thrombusCall").inputValue()) === "suspected", "Fontan 術後: 充盈欠損・撮影相・血栓の判定が保存した値で戻る");
    check((await tid(v, "ff-flowPvTotal").inputValue()) === String(FLOW.flowPvTotal) && (await tid(v, "ff-flowRpa").inputValue()) === String(FLOW.flowRpa) && near(numAt((await derivedOf("qpqs")).value, /^(\d+\.\d\d)/), fqV, 0.0001), "Fontan 術後: 流量と Qp/Qs が保存した値で戻る", { pv: await tid(v, "ff-flowPvTotal").inputValue(), qpqs: (await derivedOf("qpqs")).value });
    await useTemplate("glenn");
    check((await tid(v, "ff-flowSvc").count()) === 1 && (await v.locator("#graphy-cardiac-findings").innerText()).includes("開窓") === false, "Glenn 術後の様式が開き、Fontan だけの項目（開窓）が無い");
    check((await tid(v, "ff-flowSvc").inputValue()) === "", "Glenn 術後: Fontan 術後で入れた値は持ち越されない（様式ごとに別の記録）");
    await typeIn("flowSvc", "1.5");
    {
      const f = await selectsWith("present");
      await tid(v, f[0]).selectOption("absent");
      await saveAndReopen("glenn", "Glenn 術後", 1);
      check((await tid(v, "ff-flowSvc").inputValue()) === "1.5" && (await tid(v, f[0]).inputValue()) === "absent", "Glenn 術後: 流量と所見が保存した値で戻る", { svc: await tid(v, "ff-flowSvc").inputValue(), finding: await tid(v, f[0]).inputValue() });
    }

    // 左心耳閉鎖術後のデバイス評価: 術後日数と圧縮率
    await useTemplate("laa-device");
    check((await tid(v, "findings-previous").count()) === 0, "左心耳: 記録が無い間は「前回の記録」を出さない");
    await tid(v, "ff-deviceType").selectOption("plug");
    await v.waitForTimeout(300);
    await tid(v, "ff-procedureDate").fill("2026-10-01");
    await tid(v, "ff-procedureDate").press("Tab");
    await tid(v, "ff-scanDate").fill("2026-11-15");
    await tid(v, "ff-scanDate").press("Tab");
    await v.waitForTimeout(300);
    check(numAt((await derivedOf("daysAfter")).value, /^(\d+)/) === 45, "術後日数は真値 45 日（2026-10-01 → 2026-11-15）", await derivedOf("daysAfter"));
    await typeIn("nominalDiameter", "50");
    const dev = await captureLength("maxDiameter", lengthIds[0]);
    const comp = numAt((await derivedOf("compression")).value, /^(-?\d+\.\d)/);
    check(near(comp, ((50 - lenTruth(L1)) / 50) * 100, 2 * lenTol) && near(comp, ((50 - dev) / 50) * 100, 0.151), "圧縮率は真値 20.0%（(公称 50 − 実測 40 mm) ÷ 50。画面の径は 0.1 mm に丸めた表示なので、突き合わせの許容は 0.15 ポイント）", { comp, dev });
    check(/しきい値|基準/.test(await textOf(v, "ff-noThresholdNote")), "しきい値を出さない旨の注記が出る", await textOf(v, "ff-noThresholdNote"));
    await tid(v, "ff-compression-value").scrollIntoViewIfNeeded();
    await shot("4d-findings-laa.png");
    // CT 値の比 = 左心耳 ÷ 左房。左心耳は心筋役の帯（造影前の真値 40 HU）、左房は血液役の帯（45 HU）の ROI から取る。
    check((await derivedOf("huRatio")).value === "—", "左心耳: CT 値の ROI が無い間は比を出さない（負例）", await derivedOf("huRatio"));
    const laaHu = await captureFace("laaHu", AREA2_SLICE, /^(-?\d+\.\d) HU/);
    check((await derivedOf("huRatio")).value === "—", "左房の CT 値が無い間は比を出さない（負例）", await derivedOf("huRatio"));
    const laHu = await captureFace("laHu", 5, /^(-?\d+\.\d) HU/);
    check(near(laaHu, truth.hu.pre.myo, 0.051) && near(laHu, truth.hu.pre.blood, 0.051), `左心耳・左房の CT 値は真値 ${truth.hu.pre.myo}・${truth.hu.pre.blood} HU`, { laaHu, laHu });
    const hr = numAt((await derivedOf("huRatio")).value, /^(\d+\.\d\d)/);
    check(near(hr, truth.hu.pre.myo / truth.hu.pre.blood, 0.0051), `CT 値の比は真値 ${(truth.hu.pre.myo / truth.hu.pre.blood).toFixed(2)}（${truth.hu.pre.myo} ÷ ${truth.hu.pre.blood} HU）`, { hr, detail: (await derivedOf("huRatio")).detail });
    await tid(v, "ff-huRatio-value").scrollIntoViewIfNeeded();
    await shot("4i-findings-laa-hu.png");
    await tid(v, "ff-scanDate").fill("2026-09-01");
    await tid(v, "ff-scanDate").press("Tab");
    await v.waitForTimeout(300);
    const dNeg = await derivedOf("daysAfter");
    check(dNeg.value === "—" && /術式日より前/.test(dNeg.detail), "撮影日が術式日より前だと、術後日数を出さない（負例）", dNeg);
    await tid(v, "ff-scanDate").fill("2026-11-15");
    await tid(v, "ff-scanDate").press("Tab");
    await v.waitForTimeout(300);
    await saveAndReopen("laa-device", "左心耳", 1);
    check((await tid(v, "findings-previous").count()) === 1, "保存して開き直すと「前回の記録」の箱が出る", await textOf(v, "findings-previous"));
    check((await tid(v, "ff-procedureDate").inputValue()) === "2026-10-01" && (await tid(v, "ff-deviceType").inputValue()) === "plug" && numAt(await textOf(v, "ff-maxDiameter-value"), /^(\d+\.\d) mm/) === dev && numAt((await derivedOf("compression")).value, /^(-?\d+\.\d)/) === comp, "左心耳: 日付・型・実測の最大径・圧縮率が保存した値で戻る", { max: await textOf(v, "ff-maxDiameter-value"), comp: (await derivedOf("compression")).value });

    // FFR-CT の解析の前の確認: 画像の属性から読む値
    await useTemplate("ffrct-precheck");
    check(/^120(\.0)? kV/.test(await textOf(v, "ff-kvp-value")) && /KERNEL-A/.test(await textOf(v, "ff-kernel-value")) && /^3(\.0)? mm/.test(await textOf(v, "ff-sliceThickness-value")), "FFR-CT: 管電圧 120 kV・再構成関数・スライス厚 3 mm を属性から読む", { kvp: await textOf(v, "ff-kvp-value"), kernel: await textOf(v, "ff-kernel-value"), thickness: await textOf(v, "ff-sliceThickness-value") });
    check(/不明/.test(await textOf(v, "ff-heartRate-value")) && /不明/.test(await textOf(v, "ff-manufacturer-value")), "属性に無い値（心拍数・装置メーカー）は「不明」と出す（値を作らない）", { hr: await textOf(v, "ff-heartRate-value"), maker: await textOf(v, "ff-manufacturer-value") });
    {
      const items = await selectsWith("yes");
      const initial = await Promise.all(items.map((id) => tid(v, id).inputValue()));
      check(items.length >= 6 && initial.every((x) => x === "unknown"), `FFR-CT: 確認項目が ${items.length} 個あり、初期値はすべて「不明」`, initial);
      await tid(v, items[0]).selectOption("yes");
      await tid(v, items[1]).selectOption("no");
      await v.waitForTimeout(300);
      await shot("4e-findings-ffrct.png");
      await saveAndReopen("ffrct-precheck", "FFR-CT", 1);
      const back = await Promise.all(items.map((id) => tid(v, id).inputValue()));
      check(back[0] === "yes" && back[1] === "no" && back.slice(2).every((x) => x === "unknown"), "FFR-CT: 選んだ 2 項目（はい・いいえ）が戻り、残りは「不明」のまま", back);
      check(/^120(\.0)? kV/.test(await textOf(v, "ff-kvp-value")), "FFR-CT: 開き直しても、属性の値は画像から読み直して出る", await textOf(v, "ff-kvp-value"));
    }

    // 心外の所見の確認: 13 領域を入力 → 保存 → 開き直し
    await useTemplate("extracardiac");
    {
      const regions = await selectsWith("outOfFov");
      const initial = await Promise.all(regions.map((id) => tid(v, id).inputValue()));
      check(regions.length === 13 && initial.every((x) => x === "unchecked"), "心外の所見: 領域は 13 個で、初期値はすべて「未確認」", { n: regions.length, initial });
      const want = regions.map((_, i) => (i === 0 ? "finding" : i === 1 ? "outOfFov" : i === 12 ? "unchecked" : "noFinding"));
      for (let i = 0; i < regions.length; i++) if (want[i] !== "unchecked") await tid(v, regions[i]).selectOption(want[i]);
      await v.waitForTimeout(300);
      await shot("4g-findings-extracardiac-filled.png");
      await saveAndReopen("extracardiac", "心外の所見", 1);
      const back = await Promise.all(regions.map((id) => tid(v, id).inputValue()));
      check(JSON.stringify(back) === JSON.stringify(want), "心外の所見: 13 領域の値（所見あり 1・視野の外 1・所見なし 10・未確認 1）が保存した値で戻る", back);
    }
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
    {
      // 所見の記録の段で描いた ROI も表に並ぶので、描く前の表の中身を控えて「新しい ROI」から外す。
      ew = await openEcv(v);
      await selectTile(v, "pre", main2.pre);
      await selectTile(v, "post", main2.post);
      for (const id of await v.evaluate(() => Array.from(document.querySelectorAll('[data-testid^="ct-ecv-roles-"] select')).map((e) => e.getAttribute("data-testid")!.replace("ct-ecv-role-", "")))) ecvKnown.add(id);
      await closeEcv(v);
    }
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
    st = await statusOf(v, "ct-ecv-message");
    check(st.kind === "ok" && /保存/.test(st.text), "保存の結果が状態の行に出る", st);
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

    await closeEcv(v);
    fw = await openFindings(v);

    console.log("\n[11c] 未保存の入力があるとき、閉じる前に確認が出る");
    const sexBefore = await tid(v, "ff-sex").inputValue();
    const sexNew = sexBefore === "male" ? "female" : "male";
    const countBefore = numAt(await textOf(v, "findings-last-saved"), /（(\d+) 回目の記録）/);
    await tid(v, "ff-sex").selectOption(sexNew);
    await tid(v, "findings-close").click();
    await v.waitForTimeout(300);
    check((await fw.count()) === 1 && /保存していない入力があります/.test(await textOf(v, "findings-confirm")), "入力を変えて［閉じる］を押すと、窓は閉じずに確認の行が出る", await textOf(v, "findings-confirm"));
    check(await tid(v, "findings-confirm-back").evaluate((b) => document.activeElement === b), "確認の行の既定（フォーカス）は［戻る］");
    await shot("9b-unsaved-confirm.png");
    await tid(v, "findings-confirm-back").click();
    check((await fw.count()) === 1 && (await tid(v, "findings-confirm-back").count()) === 0 && (await tid(v, "ff-sex").inputValue()) === sexNew, "［戻る］で確認の行が消え、入力は残る");
    await tid(v, "findings-close").click();
    await tid(v, "findings-confirm-save").click();
    await fw.waitFor({ state: "detached", timeout: 10_000 });
    await closePluginPanel(v);
    fw = await openFindings(v);
    check((await tid(v, "ff-sex").inputValue()) === sexNew && numAt(await textOf(v, "findings-last-saved"), /（(\d+) 回目の記録）/) === countBefore + 1, "［保存して閉じる］で保存されてから閉じる（開き直すと値と回数が残っている）", await textOf(v, "findings-last-saved"));
    await tid(v, "ff-sex").selectOption(sexBefore);
    check(await closeFindings(v), "入力を変えて［閉じる］→［保存せずに閉じる］で閉じる");
    fw = await openFindings(v);
    check((await tid(v, "ff-sex").inputValue()) === sexNew && numAt(await textOf(v, "findings-last-saved"), /（(\d+) 回目の記録）/) === countBefore + 1, "保存せずに閉じた入力は残らない（記録の回数も増えない）", await textOf(v, "findings-last-saved"));
    await closeFindings(v);

    console.log("\n[11d] 操作を止めるダイアログ");
    const dialogs = await noticesOf();
    check(dialogs.length === 0, "最後まで、操作を止めるダイアログは 1 回も出ていない", dialogs);

    console.log("\n[12] 画像の大きさ");
    check(size.dpr === 1 && shots.length === 18 && shots.every((s) => s.w === size.width && s.h === size.height), `撮影した画像は ${shots.length} 枚とも窓と同じ大きさ（${size.width}×${size.height}、拡大率 ${size.dpr}）`, shots);
    await v.close();
  } finally {
    mcp?.close();
    await d.stop().catch(() => undefined);
  }
  process.exit(summary() > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
