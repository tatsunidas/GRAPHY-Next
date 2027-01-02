/*
 * 肺の低吸収域解析プラグイン（vis-lung-density）の実アプリ検査。製品版と同じビルド（file://・CSP つき）で動かす。
 * 真値の分かる合成 CT を取り込み、画面の値・マスクの往復・保存した SEG / SR / CSV を突き合わせる。AI の分割は含まない。
 *
 * 実行: frontend を build して desktop/renderer へ写してから
 *   cd automator && npx tsx src/spike/lungDensityCheck.ts
 * 前提に desktop/mcp/run.cjs（frontend で npm run build:mcp）が要る。
 * プラグインの場所: GRAPHY_LUNG_PLUGIN_DIR（既定は隣の graphy-next-plugin-lung-density。先に npm run build）
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { McpStdio } from "./mcpStdioClient.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "lung-density-check");
const PLUGIN_ID = "vis-lung-density";
const PLUGIN_DIR = process.env.GRAPHY_LUNG_PLUGIN_DIR ?? path.resolve(AUTOMATOR_ROOT, "..", "..", "graphy-next-plugin-lung-density");
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function generate(dir: string, extra: string[] = []): Record<string, any> {
  const py = process.env.GRAPHY_TEST_PYTHON ?? "python3";
  const gen = spawnSync(py, [path.join(AUTOMATOR_ROOT, "scripts", "make-lung-density-phantom.py"), dir, ...extra], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`ファントムを作れませんでした: ${gen.stderr}`);
  const truth = JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8"));
  fs.rmSync(path.join(dir, "truth.json"));
  return truth;
}

async function openViewer(driver: DesktopDriver, studyUid: string, seriesUid: string): Promise<Page> {
  const page = driver.page;
  const series = page.locator(`[data-testid="series-row-${seriesUid}"]`);
  // 同じ検査の 2 本目以降は、系列の一覧がもう出ている（検査の行を押し直すと一覧が変わることがある）
  if (!(await series.isVisible())) await page.locator(`[data-testid="study-row-${studyUid}"]`).click();
  await series.click();
  const viewer = await driver.waitForNewPage(
    () => page.getByTestId("viewer2d-toolbar-button").click(),
    (url) => url.includes("2dviewer"),
  );
  await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
  await viewer.waitForTimeout(2_000);
  return viewer;
}

async function openPlugin(viewer: Page): Promise<void> {
  await viewer.getByTestId("viewer2d-menu-analysis").click();
  await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
  await viewer.getByTestId("ld-run").waitFor({ state: "visible", timeout: 30_000 });
}

/** 画像の上でホイールを回して、肺のある断面へ送る。 */
async function scrollSlices(viewer: Page, steps: number): Promise<void> {
  const box = (await viewer.getByTestId("series-viewer-root").first().boundingBox())!;
  await viewer.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.4);
  for (let i = 0; i < steps; i++) {
    await viewer.mouse.wheel(0, 100);
    await viewer.waitForTimeout(30);
  }
  await viewer.waitForTimeout(800);
}

/** プラグインの窓の中身（スクロールする器）を、上・中・下の順に撮る。窓より長い画面を目で確かめるため。 */
async function scrollShots(viewer: Page, base: string, parts = 4): Promise<void> {
  const box = await viewer.getByTestId("ld-body").evaluateHandle((el) => {
    let n = el.parentElement;
    while (n && getComputedStyle(n).overflowY !== "auto") n = n.parentElement;
    return n!;
  });
  const max = await box.evaluate((n) => (n as HTMLElement).scrollHeight - (n as HTMLElement).clientHeight);
  for (let i = 0; i < parts; i++) {
    await box.evaluate((n, y) => void ((n as HTMLElement).scrollTop = y), Math.round((max * i) / (parts - 1)));
    await viewer.waitForTimeout(200);
    await viewer.screenshot({ path: `${base}-${i}.png` });
  }
  await box.evaluate((n) => void ((n as HTMLElement).scrollTop = 0));
}

async function closePlugin(viewer: Page): Promise<void> {
  await viewer.getByLabel("肺野の低吸収域（研究用）").locator('button[class$="__close"]').click();
}

/** 実行中の表示が消えるまで待って、状態の文を返す。 */
async function settled(viewer: Page, timeout = 180_000): Promise<string> {
  await viewer.waitForFunction(() => (document.querySelector('[data-testid="ld-progress"]') as HTMLElement).style.display === "none", undefined, { timeout });
  return (await viewer.getByTestId("ld-status").textContent()) ?? "";
}

async function tableRows(viewer: Page, testid: string): Promise<string[][]> {
  return viewer.getByTestId(testid).evaluate((t) => Array.from(t.querySelectorAll("tr")).map((tr) => Array.from(tr.children).map((c) => c.textContent ?? "")));
}

/** 外部 AI クライアント（MCP）から読み取りツールを呼び、画面の値と突き合わせる。 */
async function mcpSection(driver: DesktopDriver, viewer: Page, userData: string, forbidden: string[]): Promise<void> {
  console.log("\n[7] MCP（外部 AI クライアント）");
  const prefs = (plugins: string[]) =>
    fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: true, allowViewerEdit: false, pluginTools: plugins }));
  await driver.app.evaluate(({ dialog }) => {
    (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  });
  const endpoint = path.join(userData, "mcp-endpoint.json");
  for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await sleep(200);
  const mcp = McpStdio.fromRepo(endpoint, "lung-density-check");
  const tool = (name: string) => `plugin__${PLUGIN_ID}__${name}`;
  try {
    await mcp.init();
    const off = await mcp.call(tool("get_results"), {});
    check(off.isError && /unknown-tool/.test(off.text), "公開していなければ unknown-tool", off.text);
    const offHistory = await mcp.call(tool("get_history"), {});
    check(offHistory.isError && /unknown-tool/.test(offHistory.text), "公開していなければ get_history も unknown-tool", offHistory.text);
    const offPair = await mcp.call(tool("get_respiratory_pair"), {});
    check(offPair.isError && /unknown-tool/.test(offPair.text), "公開していなければ get_respiratory_pair も unknown-tool", offPair.text);
    prefs([PLUGIN_ID]);
    const listed = ((await mcp.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name).filter((n) => n.startsWith("plugin__"));
    check(listed.length === 6, "6 つの読み取りツールが出る", listed);

    const texts: string[] = [];
    const data = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await mcp.call(tool(name), args);
      texts.push(r.text);
      check(!r.isError, `${name} が通る`, r.text.slice(0, 200));
      const j = r.json as { data?: unknown; truncated?: boolean } | null;
      check(!r.isError && !j?.truncated, `${name} の結果が切り捨てられない`);
      return (typeof j?.data === "string" ? JSON.parse(j.data) : j?.data) as any;
    };
    await viewer.getByTestId("ld-tab-results").click();
    const screen = await tableRows(viewer, "ld-results");
    const got = await data("get_results");
    const all = got?.rows?.find((r: unknown[]) => r[0] === "all");
    const whole = screen.find((r) => r[0] === "全肺");
    check(!!all && !!whole && all[1].toFixed(1) === whole[3] && String(all[3]) === whole[1] && all[5].toFixed(3) === whole[7], "get_results の全肺（LAA%・容積・Gas Fraction）が画面の値と一致", { all, screen: whole });
    const other = await data("compute_density", { threshold_hu: -800 });
    check(other?.threshold === "< -800 HU" && other.rows[0][1] === 100, "別のしきい値（−800 未満）は肺全体が該当して 100 %", other?.rows?.[0]);
    check(JSON.stringify(await tableRows(viewer, "ld-results")) === JSON.stringify(screen), "画面の結果は変わらない");
    const hist = await data("get_histogram");
    check(Math.abs(hist.percent.reduce((a: number, b: number) => a + b, 0) - 100) < 0.1, "ヒストグラムの合計が 100 %", hist.percent);
    const cond = await data("get_conditions");
    check(cond?.conditions?.kernel === "B31f" && cond.warnings.includes("thick-slice"), "撮影条件と注意を返す", cond);

    const audit = fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8");
    const leaked = forbidden.filter((v) => texts.join("\n").includes(v) || audit.includes(v) || mcp.stderr.includes(v));
    check(forbidden.length >= 8 && leaked.length === 0, "結果・監査ログ・stderr に患者の値と UID が 0 件", { leaked });
  } finally {
    mcp.close();
  }
}

/**
 * 再構成関数の違いの正規化。軟らかい関数に相当する系列を基準に登録し、同じ形に細かい雑音を足した系列（鋭い関数に相当）を
 * 正規化する。真値（−950 HU 未満の割合）は、ファントムを作る側がボクセルを数えて出したもの。
 */
async function normSection(driver: DesktopDriver, norm: Record<string, any>, userData: string, restart: () => Promise<DesktopDriver>): Promise<DesktopDriver> {
  console.log("\n[8] 再構成関数の違いの正規化");
  const header = async (v: Page) => (await tableRows(v, "ld-results"))[0]!;
  const whole = async (v: Page) => (await tableRows(v, "ld-results")).find((r) => r[0] === "全肺")!;
  const analyze = async (seriesUid: string) => {
    const v = await openViewer(driver, norm.studyUid, seriesUid);
    await openPlugin(v);
    await v.getByTestId("ld-mode-classic").check();
    await v.getByTestId("ld-run").click();
    const status = await settled(v);
    check(status.includes("完了"), "解析が完了する", status);
    await v.getByTestId("ld-norm-here").waitFor({ state: "visible", timeout: 30_000 });
    return v;
  };
  const shot = async (v: Page, name: string) => {
    await v.getByTestId("ld-norm").scrollIntoViewIfNeeded();
    await v.waitForTimeout(300);
    await v.screenshot({ path: path.join(OUT_DIR, name) });
  };

  // 軟らかい関数に相当する系列: 既定のまま（基準なし）→ 登録
  const soft = await analyze(norm.softSeriesUid);
  check((await soft.getByTestId("ld-norm-empty").count()) === 1 && (await soft.getByTestId("ld-norm-run").count()) === 0, "基準が無いときは、登録の案内だけが出る");
  check((await header(soft)).length === 8, "既定のままでは表の列は今までと同じ（8 列）");
  const softLaa = Number((await whole(soft))[3]);
  check(Math.abs(softLaa - norm.softLaaPercent) <= 0.15, `軟らかい側の LAA% ${softLaa} = 真値 ${norm.softLaaPercent.toFixed(2)}`);
  await shot(soft, "8-empty.png");
  check((await soft.getByTestId("ld-norm-name").inputValue()) === "PhantomScanner16 / STANDARD / 1.25 mm", "登録名の既定は機種・再構成関数・スライス厚");
  await soft.getByTestId("ld-norm-register").click();
  const registered = await settled(soft);
  check(registered.includes("基準として登録しました"), "基準として登録できる", registered);
  check((await soft.getByTestId("ld-norm-ref").locator("option").count()) === 2, "選ぶ欄に基準が 1 件出る");
  await soft.close();

  // 条件外（スライス厚の属性だけ違う系列）
  const other = await analyze(norm.otherSeriesUid);
  const refId = await other.getByTestId("ld-norm-ref").locator("option").nth(1).getAttribute("value");
  check((await other.getByTestId("ld-norm-ref").inputValue()) === "", "既定では基準を選んでいない");
  await other.getByTestId("ld-norm-ref").selectOption(refId!);
  const why = (await other.getByTestId("ld-norm-mismatch").textContent()) ?? "";
  check(why.includes("スライス厚") && !why.includes("メーカー") && !why.includes("画素"), "条件外の理由（スライス厚だけ）が出る", why);
  check(await other.getByTestId("ld-norm-run").isDisabled(), "条件外では［計算］を押せない");
  check(Number(await other.getByTestId("ld-norm-run").evaluate((b) => getComputedStyle(b).opacity)) < 0.6, "押せないボタンは薄く見える");
  check((await header(other)).length === 8, "条件外では列が増えない");
  await shot(other, "8-mismatch.png");
  await other.close();

  // アプリを起動し直しても基準が残る
  driver = await restart();
  const sharp = await analyze(norm.sharpSeriesUid);
  const options = await sharp.getByTestId("ld-norm-ref").locator("option").allTextContents();
  check(options.length === 2 && options[1] === "PhantomScanner16 / STANDARD / 1.25 mm", "アプリを起動し直しても基準の記録が残る", options);
  const before = await whole(sharp);
  const sharpLaa = Number(before[3]);
  check(Math.abs(sharpLaa - norm.sharpLaaPercent) <= 0.15, `鋭い側の LAA% ${sharpLaa} = 真値 ${norm.sharpLaaPercent.toFixed(2)}`);
  await sharp.getByTestId("ld-norm-ref").selectOption({ index: 1 });
  check((await sharp.getByTestId("ld-norm-mismatch").count()) === 0 && !(await sharp.getByTestId("ld-norm-run").isDisabled()), "同じ装置・スライス厚では［計算］を押せる");
  await sharp.getByTestId("ld-norm-run").click();
  await sharp.waitForFunction(() => /帯の強さを基準に合わせる反復/.test(document.querySelector('[data-testid="ld-status"]')?.textContent ?? ""), undefined, { timeout: 120_000, polling: 50 }).catch(() => {});
  check((await sharp.getByTestId("ld-norm-busy").isVisible()) && (await sharp.getByTestId("ld-norm-cancel").isVisible()), "計算中は、区画の中に進み具合と中止のボタンが見える");
  await sharp.screenshot({ path: path.join(OUT_DIR, "8-running.png") });
  const done = await settled(sharp, 600_000);
  check(done.includes("原値はそのまま"), "正規化の計算が完了する", done);
  const head = await header(sharp);
  const after = await whole(sharp);
  check(head.length === 10 && head[8] === "LAA% 正規化後" && head[9] === "Perc15 正規化後 (HU)", "表に正規化後の 2 列が増える", head);
  check(JSON.stringify(after.slice(0, 8)) === JSON.stringify(before), "原値の列は変わらない", { before, after });
  const normLaa = Number(after[8]);
  const gap = norm.sharpLaaPercent - norm.softLaaPercent;
  check(Math.abs(normLaa - norm.softLaaPercent) < gap / 5, `正規化後の LAA% ${normLaa} が、軟らかい側の真値 ${norm.softLaaPercent.toFixed(2)} に近づく（正規化の前の差 ${gap.toFixed(2)} の 1/5 未満）`);
  const result = (await sharp.getByTestId("ld-norm-result").textContent()) ?? "";
  check(/反復 [1-9]\d* 回/.test(result) && result.includes(`原値 ${before[3]}`), "結果の文に反復の回数と原値", result);
  // 前後の断面: 肺の中だけが変わる
  // ブラウザの中では関数を定義しない（tsx が足す補助の関数がブラウザ側に無い）
  const diff = await sharp.evaluate(() => {
    const ca = document.querySelector('[data-testid="ld-norm-before"]') as HTMLCanvasElement;
    const cb = document.querySelector('[data-testid="ld-norm-after"]') as HTMLCanvasElement;
    const a = ca.getContext("2d")!.getImageData(0, 0, ca.width, ca.height).data;
    const b = cb.getContext("2d")!.getImageData(0, 0, cb.width, cb.height).data;
    let changed = 0;
    let lit = 0;
    for (let i = 0; i < a.length; i += 4) {
      if (a[i] !== b[i]) changed++;
      if (a[i]! > 200) lit++;
    }
    // 体の中心（縦隔。肺の外）の画素
    const mid = 4 * (Math.floor(ca.height / 2) * ca.width + Math.floor(ca.width / 2));
    return { changed, lit, same: a[mid] === b[mid], w: ca.width, h: ca.height };
  });
  check(diff.changed > 500 && diff.lit > 500 && diff.same, "前後の断面が描かれ、肺の中は変わり、肺の外は同じ", diff);
  await shot(sharp, "8-result.png");
  await sharp.getByTestId("ld-results").scrollIntoViewIfNeeded();
  await sharp.screenshot({ path: path.join(OUT_DIR, "8-table.png") });

  // CSV を書き出して読み戻す
  await sharp.getByTestId("ld-out-csv").click();
  await settled(sharp);
  const csv = fs.readFileSync(path.join(OUT_DIR, "saved", "lung-density.csv"), "utf8").replace(/^\uFEFF/, "").split("\r\n");
  const cols = csv[0]!.split(",");
  const row = csv[1]!.split(",");
  check(Number(row[cols.indexOf("laa_percent_kernel_normalized")]).toFixed(1) === after[8] && Number(row[cols.indexOf("laa_percent")]).toFixed(1) === after[3], "CSV の原値と正規化後の値が画面と一致", { cols: cols.slice(4), row: row.slice(4) });
  check(csv.some((l) => l.startsWith("# kernel_normalization: band-energy-lung3d-v1") && l.includes("PhantomScanner16 / STANDARD / 1.25 mm")), "CSV に方法と基準の名前");
  // 機種名（PhantomScanner16）は撮影条件として載るので、患者の値そのもので見る
  check(["LUNGPHANTOM01", "Phantom^LungDensity", "LungDensity", "肺", "19610203", "20261101"].every((v) => !csv.join("\n").includes(v)), "CSV に患者の値が無い");

  // 記録して前回比較に出る
  await sharp.getByTestId("ld-tab-compare").click();
  await sharp.getByTestId("ld-save-record").click();
  await settled(sharp);
  await sharp.getByTestId("ld-history-norm-note").waitFor({ state: "visible", timeout: 10_000 });
  const history = await tableRows(sharp, "ld-history");
  check(history[0]!.at(-1) === "全肺 LAA% 正規化後" && history.some((r) => r.at(-1) === after[8]), "前回比較の表に正規化後の列と値", history);
  await sharp.screenshot({ path: path.join(OUT_DIR, "8-compare.png") });

  // 外部 AI クライアント（MCP）: 読み取りツールの値が画面と一致
  await driver.app.evaluate(({ dialog }) => {
    (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  });
  const endpoint = path.join(userData, "mcp-endpoint.json");
  for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await sleep(200);
  const mcp = McpStdio.fromRepo(endpoint, "lung-density-norm-check");
  try {
    await mcp.init();
    const r = await mcp.call(`plugin__${PLUGIN_ID}__get_results`, {});
    const j = r.json as { data?: unknown; truncated?: boolean } | null;
    const got = (typeof j?.data === "string" ? JSON.parse(j.data) : j?.data) as any;
    const k = got?.kernelNormalized;
    const all = got?.kernelNormalizedRows?.find((x: unknown[] | null) => x?.[0] === "all");
    check(!r.isError && !j?.truncated && !!all && all[1].toFixed(1) === after[8] && String(all[2]) === after[9] && k.referenceValuesOnly === true, "get_results の正規化後の値（LAA%・Perc15）が画面と一致", { all, screen: after.slice(8) });
    check(got?.rows?.find((x: unknown[]) => x[0] === "all")?.[1].toFixed(1) === after[3], "get_results の原値は原値のまま");
    check(k?.referenceName === "PhantomScanner16 / STANDARD / 1.25 mm" && k?.referenceBandEnergiesHU?.length === 5 && k?.method === "band-energy-lung3d-v1", "get_results に方法と基準の名前・帯の強さ", k);
    const forbidden = ["Phantom^LungDensity", "肺^模型", "肺 模型", "LUNGPHANTOM01", "19610203", "20261101", norm.studyUid, norm.sharpSeriesUid];
    check(forbidden.every((v) => !r.text.includes(v)), "結果に患者の値と UID が 0 件");
  } finally {
    mcp.close();
  }

  // しきい値を変えて計算し直すと、古い正規化後の値は消える
  await sharp.getByTestId("ld-tab-results").click();
  await sharp.getByTestId("ld-threshold").fill("-910");
  await sharp.getByTestId("ld-threshold").dispatchEvent("change");
  await sharp.getByTestId("ld-recompute").click();
  await settled(sharp);
  check((await header(sharp)).length === 8 && (await sharp.getByTestId("ld-norm-result").count()) === 0, "計算し直すと、古い正規化後の値を残さない");

  // 削除は確認してから
  await sharp.getByTestId("ld-norm-ref").selectOption({ index: 1 });
  await sharp.getByTestId("ld-norm-delete").click();
  check((await sharp.getByTestId("ld-norm-ref").locator("option").count()) === 2, "削除は 1 回目では消えない（確認を出す）");
  await shot(sharp, "8-delete-confirm.png");
  await sharp.getByTestId("ld-norm-delete-confirm").click();
  await settled(sharp);
  await sharp.getByTestId("ld-norm-empty").waitFor({ state: "visible", timeout: 10_000 });
  check(true, "確認の後に削除され、空の案内に戻る");
  await sharp.close();
  return driver;
}

/** 経時比較: 質量を保って膨らませた 2 検査と、再構成関数の違う 1 検査。値は模型の真値（ボクセル数と入れた CT 値）と比べる。 */
async function followupSection(driver: DesktopDriver, follow: Record<string, any>, userData: string): Promise<void> {
  console.log("\n[9] 経時比較（容量補正と測定誤差の目安）");
  const analyze = async (name: "first" | "second" | "sharp") => {
    const v = await openViewer(driver, follow.studies[name], follow.series[name]);
    await openPlugin(v);
    await v.getByTestId("ld-mode-classic").check();
    await v.getByTestId("ld-run").click();
    const status = await settled(v);
    check(status.includes("完了"), `解析が完了する（${name}）`, status);
    await v.getByTestId("ld-tab-compare").click();
    await v.waitForFunction(() => (document.querySelector('[data-testid="ld-compare"]')?.childElementCount ?? 0) > 0, undefined, { timeout: 10_000 });
    return v;
  };
  const save = async (v: Page) => {
    await v.getByTestId("ld-save-record").click();
    const status = await settled(v);
    check(status.includes("記録しました"), "記録できる", status);
  };
  const shot = async (v: Page, name: string) => {
    await v.getByTestId("ld-compare").scrollIntoViewIfNeeded();
    await v.waitForTimeout(300);
    await v.screenshot({ path: path.join(OUT_DIR, name) });
  };
  const texts = (v: Page, id: string) => v.getByTestId(id).allTextContents();

  // 1 件目（2025-06-01）: 記録なし → 記録 1 件
  const first = await analyze("first");
  check(((await first.getByTestId("ld-history-empty").textContent()) ?? "").includes("今回の数値を記録する") && (await first.getByTestId("ld-baseline").count()) === 0, "記録が無いとき: 次の一手の文が出て、基準の欄は無い");
  check(!(await tableRows(first, "ld-history"))[0]!.includes("Perc15 容量補正後"), "記録が無いとき: 容量補正後の列は無い");
  await shot(first, "9-empty.png");
  await save(first);
  await first.getByTestId("ld-history-no-baseline").waitFor({ state: "visible", timeout: 10_000 });
  check(((await first.getByTestId("ld-history-no-baseline").textContent()) ?? "").includes("比べる相手の記録がありません"), "記録が自分の系列の 1 件だけ: 比べる相手が無いと出る");
  await shot(first, "9-one.png");
  await first.close();

  // 再構成関数の違う検査（2026-03-01）: 基準を自動で選ばない
  const sharp = await analyze("sharp");
  await sharp.getByTestId("ld-history-no-baseline").waitFor({ state: "visible", timeout: 10_000 });
  check((await sharp.getByTestId("ld-baseline").inputValue()) === "" && ((await sharp.getByTestId("ld-history-no-baseline").textContent()) ?? "").includes("条件が同じ記録が無い"), "条件が同じ記録が無いとき: 基準を自動で選ばず、理由を出す");
  check((await texts(sharp, "ld-change")).length === 0 && !(await tableRows(sharp, "ld-history"))[0]!.includes("Perc15 容量補正後"), "条件の違う記録だけのとき: 容量補正後の値も目安も出ない");
  await shot(sharp, "9-not-comparable.png");
  await save(sharp);
  await sharp.close();

  // 2 件目（2026-11-01、既定のまま）: 基準は 2025-06-01。値は模型の真値から
  const second = await analyze("second");
  await second.getByTestId("ld-history-method").waitFor({ state: "visible", timeout: 10_000 });
  check((await second.getByTestId("ld-baseline").inputValue()) === follow.series.first, "既定の基準は、条件が同じ最も古い記録（2025-06-01）");
  const rows = await tableRows(second, "ld-history");
  const head = rows[0]!;
  const col = (name: string) => head.indexOf(name);
  const line = (label: string) => rows.find((r) => r[0]!.startsWith(label))!;
  check(line("2025-06-01")[0]!.includes("［基準］"), "基準の行に印が付く", rows.map((r) => r[0]));
  const ratio = follow.volumeMl.second / follow.volumeMl.first;
  const truthAdjusted = (follow.hu.second + 1000) * ratio - 1000; // 質量を保ったので、ほぼ first の CT 値に戻る
  const volume = { first: Number(line("2025-06-01")[col("肺容積 mL")]), second: Number(line("今回")[col("肺容積 mL")]) };
  check(Math.abs(volume.first / follow.volumeMl.first - 1) < 0.01 && Math.abs(volume.second / follow.volumeMl.second - 1) < 0.01, `肺容積が真値と合う（${volume.first}・${volume.second} mL、真値 ${follow.volumeMl.first.toFixed(0)}・${follow.volumeMl.second.toFixed(0)}）`);
  check(line("2025-06-01")[col("Perc15")] === String(follow.hu.first) && line("今回")[col("Perc15")] === String(follow.hu.second), "Perc15 の原値は入れた CT 値のまま", [line("2025-06-01"), line("今回")]);
  const adjusted = Number(line("今回")[col("Perc15 容量補正後")]);
  // 許容: 抽出した肺容積の誤差 1% ぶん（密度 約 180 g/L × 2%）＝ 約 4 HU より小さく、整数 HU の丸めより大きい 2 HU
  check(Math.abs(adjusted - truthAdjusted) <= 2 && Math.abs(adjusted - follow.hu.first) <= 2, `今回の容量補正後の Perc15 ${adjusted} HU が、真値 ${truthAdjusted.toFixed(1)} HU（基準の ${follow.hu.first} HU）に合う。補正なしの差は ${follow.hu.second - follow.hu.first} HU`);
  check(line("2026-03-01")[col("Perc15 容量補正後")] === "—", "再構成関数の違う記録には容量補正後の値を出さない", line("2026-03-01"));
  const change = (await texts(second, "ld-change")).find((x) => x.startsWith("今回")) ?? "";
  check(change.includes(`Perc15 ${follow.hu.second - follow.hu.first} HU（補正なし。目安 18 HU）`) && change.includes("容量補正後。目安 11 HU") && change.includes("（目安 3.7）") && change.includes(`肺容積は基準の ${ratio.toFixed(2)} 倍`), "差（補正なし・容量補正後）と目安・肺容積の比が出る", change);
  check(!/進行|有意|悪化|改善/.test(change), "判定の語を出さない");
  const unavailable = (await texts(second, "ld-change-unavailable")).find((x) => x.startsWith("2026-03-01")) ?? "";
  check(unavailable.includes("kernel") && unavailable.includes("出しません"), "条件の違う記録には、違う条件を出す", unavailable);
  const method = (await second.getByTestId("ld-history-method").textContent()) ?? "";
  check(method.includes("質量が変わらないと仮定") && method.includes("まだ実証されていない"), "方法・仮定・目安の出典の注意が出る");
  await shot(second, "9-result.png");

  // CSV を書き出して読み戻す
  await second.getByTestId("ld-out-csv").click();
  await settled(second);
  const csv = fs.readFileSync(path.join(OUT_DIR, "saved", "lung-density.csv"), "utf8").replace(/^\uFEFF/, "").split("\r\n");
  const cols = csv[0]!.split(",");
  check(cols.at(-1) === "perc15_HU_volume_adjusted" && Number(csv[1]!.split(",").at(-1)).toFixed(1) === adjusted.toFixed(1), "CSV の容量補正後の値が画面と一致", csv[1]);
  check(csv.some((l) => l.startsWith("# volume_adjustment: volume-adjust-baseline-v1") && l.includes("518 days before this study")), "CSV に方法と、基準までの日数（2025-06-01 → 2026-11-01 = 518 日）", csv.find((l) => l.startsWith("# volume_adjustment")));
  check([follow.patientId, "Phantom^LungDensity", "LungDensity", "肺", "19610203", "20261101", "20250601", "2026-11-01", "2025-06-01"].every((v) => !csv.join("\n").includes(v)), "CSV に患者の値と検査日が無い");

  // 外部 AI クライアント（MCP）: get_history が画面と一致
  const endpoint = path.join(userData, "mcp-endpoint.json");
  const mcp = McpStdio.fromRepo(endpoint, "lung-density-followup-check");
  try {
    await mcp.init();
    const r = await mcp.call(`plugin__${PLUGIN_ID}__get_history`, {});
    const j = r.json as { data?: unknown; truncated?: boolean } | null;
    const got = (typeof j?.data === "string" ? JSON.parse(j.data) : j?.data) as any;
    const c = (name: string) => got?.columns?.indexOf(name);
    const mine = got?.rows?.find((x: unknown[] | null) => x?.[c("isCurrent")] === true);
    const base = got?.rows?.find((x: unknown[] | null) => x?.[c("isBaseline")] === true);
    check(!r.isError && !j?.truncated && got?.ok === true && got?.records === 3 && got?.hasBaseline === true, "get_history が通り、切り捨てられない", r.text.slice(0, 300));
    check(!!mine && mine[c("perc15VolumeAdjustedHU")].toFixed(1) === adjusted.toFixed(1) && mine[c("perc15HU")] === follow.hu.second && mine[c("daysFromBaseline")] === 518, "get_history の今回の値（容量補正後・原値・基準からの日数）が画面と一致", mine);
    check(!!base && base[c("perc15HU")] === follow.hu.first && base[c("daysFromBaseline")] === 0, "get_history の基準の行", base);
    const other = got?.rows?.find((x: unknown[] | null) => String(x?.[c("differsFromBaseline")]).includes("kernel"));
    check(!!other && other[c("perc15VolumeAdjustedHU")] === null, "get_history でも、条件の違う記録には容量補正後の値が無い", other);
    check(got?.currentMinusBaseline?.perc15RawHU === follow.hu.second - follow.hu.first && got?.guide?.perc15VolumeAdjustedHU === 11 && /not yet demonstrated/.test(got?.guide?.source ?? ""), "get_history に差と目安、実証されていない旨", { d: got?.currentMinusBaseline, g: got?.guide });
    const forbidden = ["Phantom^LungDensity", "肺^模型", "肺 模型", follow.patientId, "19610203", "20261101", "20250601", "20260301", "2026-11-01", "2025-06-01", "2026-03-01", ...Object.values(follow.studies as Record<string, string>), ...Object.values(follow.series as Record<string, string>)];
    check(forbidden.every((v) => !r.text.includes(v)), "結果に患者の値・検査日・UID が 0 件");
  } finally {
    mcp.close();
  }

  // 基準を選び直す: 条件の違う記録を基準にすると、今回には容量補正後の値も目安も出ない
  await second.getByTestId("ld-baseline").selectOption(follow.series.sharp);
  await second.waitForFunction(() => Array.from(document.querySelectorAll('[data-testid="ld-history"] tr')).some((tr) => /2026-03-01.*基準/.test(tr.firstElementChild?.textContent ?? "")), undefined, { timeout: 10_000 });
  const rows2 = await tableRows(second, "ld-history");
  check(rows2.find((r) => r[0]!.startsWith("今回"))![rows2[0]!.indexOf("Perc15 容量補正後")] === "—" && (await texts(second, "ld-change")).length === 0, "条件の違う記録を基準に選ぶと、今回には容量補正後の値も目安も出ない", rows2);
  check(((await texts(second, "ld-change-unavailable")).find((x) => x.startsWith("今回")) ?? "").includes("kernel"), "今回と基準で違う条件が出る");
  await shot(second, "9-baseline-changed.png");
  await second.close();
}

/**
 * 吸気・呼気の組。同じ検査の 2 シリーズを、相を指定して解析・記録し、組の指標を模型の真値と突き合わせる。
 * 相手の記録は既定のまま（自動で選ばれたもの）で通す。
 */
async function respiratorySection(driver: DesktopDriver, resp: Record<string, any>, userData: string): Promise<void> {
  console.log("\n[10] 吸気・呼気の組");
  const analyze = async (name: "insp" | "exp" | "expsharp") => {
    const v = await openViewer(driver, resp.studyUid, resp.series[name]);
    await openPlugin(v);
    await v.getByTestId("ld-mode-classic").check();
    await v.getByTestId("ld-run").click();
    const status = await settled(v);
    check(status.includes("完了"), `解析が完了する（${name}）`, status);
    await v.getByTestId("ld-tab-pair").click();
    await v.waitForFunction(() => (document.querySelector('[data-testid="ld-pair"]')?.childElementCount ?? 0) > 0, undefined, { timeout: 10_000 });
    return v;
  };
  const shot = async (v: Page, name: string) => {
    await v.getByTestId("ld-pair").scrollIntoViewIfNeeded();
    await v.waitForTimeout(300);
    await v.screenshot({ path: path.join(OUT_DIR, name) });
  };
  const text = async (v: Page, id: string) => (await v.getByTestId(id).textContent()) ?? "";

  // 吸気: 指定なし → 吸気を選ぶ → 相手なし → 記録
  const insp = await analyze("insp");
  check((await text(insp, "ld-pair-no-phase")).includes("呼吸の相") && (await insp.getByTestId("ld-pair-table").count()) === 0, "相が指定なしのとき: 次の一手の文が出て、値は出ない");
  check((await insp.getByTestId("ld-phase").inputValue()) === "" && (await insp.getByTestId("ld-phase").isVisible()), "呼吸の相の欄がタブの中に見えていて、既定は「指定なし」（画像の属性から決めない）");
  await shot(insp, "10-no-phase.png");
  await insp.getByTestId("ld-phase").selectOption("inspiration");
  await insp.getByTestId("ld-pair-no-partner").waitFor({ state: "visible", timeout: 10_000 });
  check((await insp.getByTestId("ld-exp-operator").count()) === 0, "「未満・以下」の欄は、吸気のシリーズには出ない");
  check((await text(insp, "ld-pair-no-partner")).includes("片方だけでは値を出しません") && (await insp.getByTestId("ld-pair-table").count()) === 0, "吸気だけのとき: 相手が無いと出て、値は出ない");
  await shot(insp, "10-no-partner.png");
  await insp.getByTestId("ld-save-record").click();
  check((await settled(insp)).includes("記録しました"), "吸気を記録できる");
  await insp.close();

  // 再構成関数の違う呼気: 自動では選ばず、選ぶと違う条件を出す
  const sharp = await analyze("expsharp");
  await sharp.getByTestId("ld-phase").selectOption("expiration");
  await sharp.getByTestId("ld-pair-not-chosen").waitFor({ state: "visible", timeout: 10_000 });
  check((await sharp.getByTestId("ld-partner").inputValue()) === "" && (await sharp.getByTestId("ld-pair-table").count()) === 0, "条件の違う相手しか無いとき: 自動では選ばず、値は出ない");
  await sharp.getByTestId("ld-partner").selectOption(resp.series.insp);
  await sharp.getByTestId("ld-pair-unavailable").waitFor({ state: "visible", timeout: 10_000 });
  check(/条件が違う.*kernel/.test(await text(sharp, "ld-pair-unavailable")) && (await sharp.getByTestId("ld-pair-table").count()) === 0, "条件の違う相手を選ぶと、違う条件（kernel）を出し、値は出ない", await text(sharp, "ld-pair-unavailable"));
  await shot(sharp, "10-not-pairable.png");
  await sharp.close();

  // 呼気（相手は既定のまま）: 値は模型の真値から
  const exp = await analyze("exp");
  await exp.getByTestId("ld-phase").selectOption("expiration");
  await exp.getByTestId("ld-pair-table").waitFor({ state: "visible", timeout: 10_000 });
  check((await exp.getByTestId("ld-partner").inputValue()) === resp.series.insp, "相手は、検査日が同じで組にできる吸気の記録が自動で選ばれる");
  const rows = await tableRows(exp, "ld-pair-table");
  check(rows[0]!.join("|") === "領域|吸気 肺容積 mL|吸気 平均 CT 値 HU|呼気 肺容積 mL|呼気 平均 CT 値 HU|呼気の -856 HU 未満 %|呼気/吸気 平均肺密度比", "表の見出し", rows[0]);
  const names: Record<string, string> = { all: "全肺", right: "右肺", left: "左肺" };
  for (const side of ["all", "right", "left"]) {
    const r = rows.find((x) => x[0] === names[side])!.map(Number);
    const ti = resp.insp[side];
    const te = resp.exp[side];
    const ratio = te.meanHu / ti.meanHu;
    // 許容: 肺容積は抽出の誤差 1%、平均 CT 値は 1 HU、割合は 0.2 ポイント、比は 0.002（平均 1 HU のずれ ÷ 約 −880 HU より大きい）
    check(Math.abs(r[1]! / ti.volumeMl - 1) < 0.01 && Math.abs(r[3]! / te.volumeMl - 1) < 0.01, `${names[side]}: 肺容積が真値と合う（吸気 ${r[1]}・呼気 ${r[3]} mL、真値 ${ti.volumeMl.toFixed(0)}・${te.volumeMl.toFixed(0)}）`);
    check(Math.abs(r[2]! - ti.meanHu) < 1 && Math.abs(r[4]! - te.meanHu) < 1, `${names[side]}: 平均 CT 値が真値と合う（吸気 ${r[2]}・呼気 ${r[4]} HU、真値 ${ti.meanHu.toFixed(1)}・${te.meanHu.toFixed(1)}）`);
    check(Math.abs(r[5]! - te.below856) < 0.2, `${names[side]}: 呼気の −856 HU 未満の割合 ${r[5]} % が真値 ${te.below856.toFixed(2)} % に合う`);
    check(Math.abs(r[6]! - ratio) < 0.002, `${names[side]}: 呼気/吸気の平均肺密度比 ${r[6]} が真値 ${ratio.toFixed(4)} に合う`);
  }
  check(resp.exp.right.atOrBelow856 - resp.exp.right.below856 > 0.5 && resp.exp.left.below856 > 0, "模型の前提: 右肺にちょうど −856 HU の所があり、左肺にも −856 HU 未満の所がある", resp.exp);
  check((await exp.getByTestId("ld-pair-volume-warning").count()) === 0 && (await exp.getByTestId("ld-pair-date-warning").count()) === 0, "呼気の肺容積が小さく検査日が同じなので、注意は出ない");
  const method = await text(exp, "ld-pair-method");
  check(method.includes("位置合わせはせず") && method.includes("判定はしません") && method.includes("標準の撮影条件ではありません"), "定義・限界・公開データの注意が出る");
  check(!/正常です|異常です|エアトラッピングあり|air trapping/.test(await text(exp, "ld-pair")), "判定の語を出さない");
  await shot(exp, "10-result.png");

  // CSV を書き出して読み戻す
  await exp.getByTestId("ld-out-csv").click();
  await settled(exp);
  const csv = fs.readFileSync(path.join(OUT_DIR, "saved", "lung-density.csv"), "utf8").replace(/^\uFEFF/, "").split("\r\n");
  const at = csv.findIndex((l) => l.startsWith("pair_region,"));
  const whole = rows.find((x) => x[0] === "全肺")!;
  const line = at >= 0 ? csv[at + 1]!.split(",") : [];
  check(at > 0 && csv[at]!.endsWith("exp_percent_below_minus856HU,exp_insp_mean_HU_ratio") && line[0] === "both lungs" && Math.abs(Number(line[5]) - Number(whole[5])) <= 0.05 + 1e-9 && Math.abs(Number(line[6]) - Number(whole[6])) <= 0.0005 + 1e-9, "CSV の組の表が画面と一致（画面の表示の刻みの半分以内）", csv.slice(at, at + 2));
  check(csv.some((l) => l.startsWith("# respiratory_pair: exp-insp-pair-v1") && l.includes("this series: expiration") && l.includes("same study date")) && csv.includes("# respiratory_phase: expiration (assigned by the reader)"), "CSV に方法・相・検査日が同じ旨", csv.find((l) => l.startsWith("# respiratory_pair")));
  check([resp.patientId, "Phantom^LungDensity", "LungDensity", "肺", "19610203", "20261101", "2026-11-01"].every((v) => !csv.join("\n").includes(v)), "CSV に患者の値と検査日が無い");

  // 外部 AI クライアント（MCP）: get_respiratory_pair が画面と一致
  const mcp = McpStdio.fromRepo(path.join(userData, "mcp-endpoint.json"), "lung-density-respiratory-check");
  try {
    await mcp.init();
    const r = await mcp.call(`plugin__${PLUGIN_ID}__get_respiratory_pair`, {});
    const j = r.json as { data?: unknown; truncated?: boolean } | null;
    const got = (typeof j?.data === "string" ? JSON.parse(j.data) : j?.data) as any;
    const all = got?.rows?.find((x: unknown[] | null) => x?.[0] === "all");
    check(!r.isError && !j?.truncated && got?.ok === true && got?.phase === "expiration" && got?.threshold === "< -856 HU" && got?.sameStudyDate === true && got?.expVolumeNotSmaller === false, "get_respiratory_pair が通り、切り捨てられない", r.text.slice(0, 300));
    check(!!all && Math.abs(all[5] - Number(whole[5])) <= 0.05 + 1e-9 && Math.abs(all[6] - Number(whole[6])) <= 0.0005 + 1e-9 && String(all[1]) === whole[1] && String(all[3]) === whole[3], "get_respiratory_pair の全肺の値が画面と一致（画面の表示の刻みの半分以内）", { all, whole });
    const forbidden = ["Phantom^LungDensity", "肺^模型", "肺 模型", resp.patientId, "19610203", "20261101", "2026-11-01", resp.studyUid, ...Object.values(resp.series as Record<string, string>)];
    check(forbidden.every((v) => !r.text.includes(v)), "結果に患者の値・検査日・UID が 0 件");
  } finally {
    mcp.close();
  }

  // 「以下」に切り替える: ちょうど −856 HU の所が数えられる
  await exp.getByTestId("ld-exp-operator").selectOption("<=");
  await exp.waitForFunction(() => /以下/.test(document.querySelector('[data-testid="ld-pair-table"] tr')?.textContent ?? ""), undefined, { timeout: 10_000 });
  const rows2 = await tableRows(exp, "ld-pair-table");
  const right2 = Number(rows2.find((x) => x[0] === "右肺")![5]);
  const left2 = Number(rows2.find((x) => x[0] === "左肺")![5]);
  check(Math.abs(right2 - resp.exp.right.atOrBelow856) < 0.2 && Math.abs(left2 - resp.exp.left.atOrBelow856) < 0.2 && right2 - Number(rows.find((x) => x[0] === "右肺")![5]) > 0.5, `「以下」にすると右肺の割合が ${right2} %（真値 ${resp.exp.right.atOrBelow856.toFixed(2)} %）に増え、左肺は ${left2} % のまま`);
  await shot(exp, "10-at-or-below.png");
  await exp.getByTestId("ld-save-record").click();
  check((await settled(exp)).includes("記録しました"), "呼気を記録できる");

  // 「③ 前回比較」では、吸気と呼気を経時変化として比べない
  await exp.getByTestId("ld-tab-compare").click();
  await exp.getByTestId("ld-history-no-baseline").waitFor({ state: "visible", timeout: 10_000 });
  check((await exp.getByTestId("ld-baseline").inputValue()) === "", "前回比較では、吸気の記録を基準に自動で選ばない");
  await exp.close();
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT_DIR, "saved"), { recursive: true });
  for (const f of ["plugin.json", "ui.js"]) if (!fs.existsSync(path.join(PLUGIN_DIR, f))) throw new Error(`プラグインがありません: ${f}（GRAPHY_LUNG_PLUGIN_DIR）`);
  const truth = generate(path.join(OUT_DIR, "phantom"));
  const large = generate(path.join(OUT_DIR, "large"), ["--large"]);
  const norm = generate(path.join(OUT_DIR, "norm"), ["--norm"]);
  const follow = generate(path.join(OUT_DIR, "followup"), ["--followup"]);
  const resp = generate(path.join(OUT_DIR, "respiratory"), ["--respiratory"]);

  const pluginDest = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(pluginDest, { recursive: true, force: true });
  fs.mkdirSync(pluginDest, { recursive: true });
  for (const f of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, f), path.join(pluginDest, f));

  const userData = path.join(OUT_DIR, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: true, allowViewerEdit: false, pluginTools: [] }));
  /** アプリを起動して、保存のダイアログを差し替え、検査の一覧を出す。 */
  const launch = async (first: boolean): Promise<DesktopDriver> => {
    const d = new DesktopDriver({ http: 28791, scp: 28792, vite: 28793 }, { production: true, extraElectronArgs: [`--user-data-dir=${userData}`] });
    await d.start();
    const page = d.page;
    page.on("dialog", (x) => void x.accept());
    await d.app.evaluate(({ dialog }, dir) => {
      (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async (_w: unknown, o: { defaultPath?: string }) => ({
        canceled: false,
        filePath: `${dir}/${(o?.defaultPath ?? "out.bin").split(/[\\/]/).pop()}`,
      });
    }, path.join(OUT_DIR, "saved"));
    if (first) {
      await resetDb(d.ports.http);
      await importPaths(d.ports.http, [path.join(OUT_DIR, "phantom"), path.join(OUT_DIR, "large"), path.join(OUT_DIR, "norm"), path.join(OUT_DIR, "followup"), path.join(OUT_DIR, "respiratory")]);
    }
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    const dates = page.locator('input[type="date"]');
    await dates.nth(0).fill("");
    await dates.nth(1).fill("");
    await page.getByTestId("search-submit-button").click();
    return d;
  };
  let driver = await launch(true).catch((e) => {
    fs.rmSync(pluginDest, { recursive: true, force: true });
    throw e;
  });
  try {
    const page = driver.page;

    console.log("\n[0] 製品版のビルドで動いていること");
    const csp = await page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? "");
    check(page.url().startsWith("file:") && csp.includes("worker-src 'self' blob:"), "file:// で CSP つきの画面", { url: page.url().slice(0, 40), csp: csp.slice(0, 60) });

    const viewer = await openViewer(driver, truth.studyUid, truth.seriesUid);
    const errors: string[] = [];
    viewer.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    const workers: string[] = [];
    viewer.on("worker", (w) => workers.push(w.url()));
    await openPlugin(viewer);
    await viewer.waitForFunction(() => /1\.0 mm/.test(document.querySelector('[data-testid="ld-warnings"]')?.textContent ?? ""), undefined, { timeout: 30_000 });
    check(true, "スライス厚 2.5 mm の注意が出る");
    await viewer.screenshot({ path: path.join(OUT_DIR, "0-empty.png") }); // 空の状態（初回体験）

    console.log("\n[1] 簡易抽出（Worker）と真値");
    await viewer.getByTestId("ld-mode-classic").check();
    await viewer.getByTestId("ld-run").click();
    const status = await settled(viewer);
    check(status.includes("完了"), "解析が完了する", status);
    check(workers.some((u) => u.startsWith("blob:")), "同梱した Worker が blob URL から起動した", workers);
    const read = async () => {
      const rows = (await tableRows(viewer, "ld-results")).filter((r) => r.length > 1);
      return new Map(rows.slice(1).map((r) => [r[0]!, { volume: Number(r[1]), laa: Number(r[3]), perc15: Number(r[4]), perc1: Number(r[5]), mean: Number(r[6]), gas: Number(r[7]) }]));
    };
    const one = (v: number) => Number(v.toFixed(1));
    let res = await read();
    check(res.get("全肺")?.laa === one(truth.laaPercent["<"]), `全肺 LAA% ${res.get("全肺")?.laa} = 真値 ${truth.laaPercent["<"].toFixed(3)}`);
    check(res.get("右肺")?.laa === one(truth.laaPercent["right<"]), `右肺 LAA% ${res.get("右肺")?.laa} = 真値 ${truth.laaPercent["right<"].toFixed(3)}`);
    check(res.get("左肺")?.laa === one(truth.laaPercent["left<"]), `左肺 LAA% ${res.get("左肺")?.laa} = 真値 ${truth.laaPercent["left<"].toFixed(3)}`);
    for (const [name, key] of [["全肺", "all"], ["右肺", "right"], ["左肺", "left"]] as const) {
      check(res.get(name)?.volume === Math.round(truth.volumeMl[key]), `${name} 容積 ${res.get(name)?.volume} = 真値 ${truth.volumeMl[key].toFixed(2)} mL`);
    }
    check(res.get("全肺")?.perc15 === truth.perc15 && res.get("全肺")?.perc1 === truth.perc1, "Perc15 / Perc1 が真値", res.get("全肺"));
    for (const [name, key] of [["全肺", "all"], ["右肺", "right"], ["左肺", "left"]] as const) {
      const g = res.get(name)?.gas;
      check(g !== undefined && Math.abs(g - truth.gasFraction[key]) <= 0.0005 + 1e-9, `${name} Gas Fraction ${g} = 真値 ${truth.gasFraction[key].toFixed(4)}（平均 HU ${truth.meanHu[key].toFixed(2)} ÷ −1000）`);
    }
    await viewer.screenshot({ path: path.join(OUT_DIR, "1-results.png") });

    console.log("\n[1b] 画面: 患者情報のバー・MPR・3D・4 つの表示モード（真値の位置で色を突き合わせる）");
    const bar = (await viewer.getByTestId("ld-patient").textContent()) ?? "";
    check(
      /Phantom LungDensity \/ 肺 模型/.test(bar) && bar.includes("LUNGPHANTOM01") && bar.includes("1961-02-03") && bar.includes("その他") && bar.includes("2026-11-01"),
      "上のバーに氏名（日本語が化けない）・患者 ID・生年月日・性別・検査日",
      bar,
    );
    const nameSize = await viewer.getByTestId("ld-patient").locator("div > div").nth(1).evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    check(nameSize >= 15, `患者情報は大きめの文字（${nameSize} px）`);
    const canvas = (id: string) =>
      viewer.getByTestId(id).evaluate((c) => {
        const cv = c as HTMLCanvasElement;
        const d = cv.getContext("2d")!.getImageData(0, 0, cv.width, cv.height).data;
        let h = 0;
        let lit = 0;
        for (let i = 0; i < d.length; i += 4) {
          h = (h * 31 + d[i]! + d[i + 1]! * 7 + d[i + 2]! * 13) | 0;
          if (d[i] || d[i + 1] || d[i + 2]) lit++;
        }
        return { h, lit, w: cv.width, hh: cv.height };
      });
    const pixel = (id: string, x: number, y: number) =>
      viewer.getByTestId(id).evaluate((c, [px, py]) => Array.from((c as HTMLCanvasElement).getContext("2d")!.getImageData(px!, py!, 1, 1).data).slice(0, 3), [x, y]);
    const near = (got: number[], want: number[], tol = 2) => got.length === 3 && got.every((v, i) => Math.abs(v - want[i]!) <= tol);
    const ids = ["ld-ax", "ld-cor", "ld-sag"];
    check((await viewer.getByTestId("ld-mpr").locator("canvas").count()) === 4 && (await viewer.getByTestId("ld-vr").count()) === 1, "2×2（Ax・Cor・Sag・VR）が並ぶ");
    check((await viewer.getByTestId("ld-mip-cor").count()) === 0 && (await viewer.getByTestId("ld-levels").count()) === 0, "MIP と 3 断面は画面に無い");
    // 位置を決める: Ax を 51 枚目（k=50）へ送り、Ax の画像を (i=40, j=60) でクリックする。3 面は同じ位置を通る
    await viewer.getByTestId("ld-ax-slice").evaluate((e) => {
      const input = e as HTMLInputElement;
      input.value = "51";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    check(((await viewer.getByTestId("ld-ax-label").textContent()) ?? "").startsWith("51 /"), "Ax のスライダーを 51 枚目へ");
    const clickAt = async (id: string, x: number, y: number) => {
      const box = (await viewer.getByTestId(id).boundingBox())!;
      const size = await canvas(id);
      await viewer.getByTestId(id).click({ position: { x: ((x + 0.5) * box.width) / size.w, y: ((y + 0.5) * box.height) / size.hh } });
    };
    await clickAt("ld-ax", 40, 60);
    const byMode: Record<string, { h: number; lit: number }[]> = {};
    for (const m of ["plain", "laa", "fusion", "gas"]) {
      await viewer.getByTestId(`ld-view-mode-${m}`).click();
      byMode[m] = [];
      for (const id of ids) byMode[m]!.push(await canvas(id));
    }
    const modes = Object.keys(byMode);
    for (const [n, id] of ids.entries()) {
      const hashes = modes.map((m) => byMode[m]![n]!.h);
      check(new Set(hashes).size === 4, `${id}: 4 つの表示モードで画像が互いに違う`, hashes);
    }
    check(byMode.fusion!.slice(1).every((c) => c.lit > 500), "Cor・Sag に肺が描かれている", byMode.fusion!.map((c) => c.lit));
    const cor = await canvas("ld-cor");
    const sag = await canvas("ld-sag");
    check(cor.w === 160 && cor.hh === 120, "Cor は 列×スライス（160×120）", cor);
    check(sag.hh === 120, "Sag の高さはスライス数（120）", sag);
    // 領域の中の「黄の画素」を数える（十字線・肺野の境界の点線が 1 行・1 列だけ通っても結果が変わらない）
    const countAmber = (id: string, x0: number, y0: number, x1: number, y1: number) =>
      viewer.getByTestId(id).evaluate((c, [a0, b0, a1, b1]) => {
        const d = (c as HTMLCanvasElement).getContext("2d")!.getImageData(a0!, b0!, a1! - a0! + 1, b1! - b0! + 1).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i] === 255 && d[i + 1] === 190 && d[i + 2] === 0) n++;
        return n;
      }, [x0, y0, x1, y1]);
    // 合成ファントムの直方体（k = スライス、i = 列、j = 前後）。右肺の r980（k 40–59, j 54–73, i 30–43）、左肺の l980（k 50–59, j 54–63, i 115–124）。
    // 頭が上なので Cor・Sag の行 = 119 − k。位置は (i=40, j=60, k=50)
    await viewer.getByTestId("ld-view-mode-laa").click();
    const rightCor = await countAmber("ld-cor", 31, 62, 38, 78);
    const leftCor = await countAmber("ld-cor", 116, 56, 123, 66);
    const flippedLR = await countAmber("ld-cor", 31, 20, 38, 36);
    check(rightCor > 80, `Cor（低吸収域）: 右肺の −980 HU の直方体が、患者の右（画像の左）・k=41〜57 の行（頭が上）で黄（${rightCor} 画素）`);
    check(leftCor > 40, `Cor（低吸収域）: 左肺の直方体が、患者の左（画像の右）で黄（${leftCor} 画素）`);
    check(flippedLR === 0 && (await countAmber("ld-cor", 31, 100, 38, 116)) === 0 && (await countAmber("ld-cor", 116, 20, 123, 36)) === 0, "上下・左右を取り違えていない（反対側は黄でない）");
    const sagRight = await countAmber("ld-sag", 62, 62, 72, 78);
    check(sagRight > 80, `Sag（i=40）: 右肺の直方体が、前後 j=54〜73 の位置（左が前）で黄（${sagRight} 画素）`);
    check((await countAmber("ld-sag", 0, 0, 40, 40)) === 0, "Sag: 直方体の外は黄でない");
    // 3 面の十字線の位置: 水色の線が Ax の高さ（Cor・Sag の行 69）と Ax で選んだ i・j の列にある
    const cyan = (id: string, x: number, y: number) => pixel(id, x, y);
    check(near(await cyan("ld-cor", 5, 69), [80, 220, 255], 0) && near(await cyan("ld-sag", 5, 69), [80, 220, 255], 0), "Cor・Sag の水色の線が Ax の高さ（行 69）にある");
    check(near(await cyan("ld-cor", 40, 3), [80, 220, 255], 0) && near(await cyan("ld-sag", 60, 3), [80, 220, 255], 0), "Cor の i=40・Sag の j=60 の列に水色の線がある");
    // 密度フュージョンは黄緑（B が小さい）、Gas Fraction は白〜青（B が大きい）。同じ直方体の中の平均で比べる
    const meanRgb = (id: string, x0: number, y0: number, x1: number, y1: number) =>
      viewer.getByTestId(id).evaluate((c, [a0, b0, a1, b1]) => {
        const d = (c as HTMLCanvasElement).getContext("2d")!.getImageData(a0!, b0!, a1! - a0! + 1, b1! - b0! + 1).data;
        const m = [0, 0, 0];
        for (let i = 0; i < d.length; i += 4) for (let q = 0; q < 3; q++) m[q]! += d[i + q]!;
        return m.map((v) => v / (d.length / 4));
      }, [x0, y0, x1, y1]);
    await viewer.getByTestId("ld-view-mode-fusion").click();
    const fusion = await meanRgb("ld-cor", 31, 62, 38, 78);
    await viewer.getByTestId("ld-view-mode-gas").click();
    const gasMean = await meanRgb("ld-cor", 31, 62, 38, 78);
    check(fusion[0]! > fusion[2]! + 30 && fusion[1]! > fusion[2]! + 30, `密度フュージョン: 直方体は黄緑（B が小さい）`, fusion);
    check(gasMean[2]! > gasMean[0]! && gasMean[2]! > fusion[2]!, `Gas Fraction: 直方体は白〜青（B が大きい）`, gasMean);
    check(((await viewer.getByTestId("ld-legend").textContent()) ?? "").includes("0.70"), "Gas Fraction の凡例（1.00〜0.70、単位なし）");
    const outside = await pixel("ld-cor", 5, 5);
    check(outside[0] === outside[1] && outside[1] === outside[2], "肺の外は色が付かない（灰色の濃淡のまま）", outside);
    await viewer.screenshot({ path: path.join(OUT_DIR, "1b-gas.png") });
    await viewer.getByTestId("ld-view-mode-fusion").click();
    await viewer.screenshot({ path: path.join(OUT_DIR, "1b-fusion.png") });

    console.log("\n[1c] 3D（自前の描画）と CT 値の分布");
    const vrYellow = (id: string) =>
      viewer.getByTestId(id).evaluate((c) => {
        const cv = c as HTMLCanvasElement;
        const d = cv.getContext("2d")!.getImageData(0, 0, cv.width, cv.height).data;
        let n = 0;
        let sx = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i]! > 120 && d[i]! > d[i + 2]! + 50 && d[i + 1]! > 50) (n++, (sx += (i / 4) % cv.width));
        return { n, cx: n ? sx / n : NaN, w: cv.width };
      });
    await viewer.getByTestId("ld-vr-view-front").click();
    await sleep(800);
    const front = await vrYellow("ld-vr");
    await viewer.getByTestId("ld-vr-view-back").click();
    await sleep(800);
    const back = await vrYellow("ld-vr");
    check(front.n > 200 && back.n > 200, "3D に低吸収域（黄）が出る", [front.n, back.n]);
    check(front.cx < front.w / 2 && back.cx > back.w / 2, "右肺の大きい直方体: 前から見ると画面の左、後ろからは右", [front.cx, back.cx, front.w]);
    const vrHash = async () => (await canvas("ld-vr")).h;
    await viewer.getByTestId("ld-vr-view-top").click();
    await sleep(800);
    const topH = await vrHash();
    await viewer.getByTestId("ld-vr-view-front").click();
    await sleep(800);
    check(topH !== (await vrHash()), "向きのボタンで 3D の画像が変わる");
    const shellBox = viewer.getByTestId("ld-vr-shell");
    await shellBox.uncheck();
    await sleep(800);
    const bare = await vrYellow("ld-vr");
    check(bare.n > 200, "肺の殻を消しても低吸収域は残る", bare.n);
    await shellBox.check();
    await sleep(500);
    await viewer.getByTestId("ld-vr").screenshot({ path: path.join(OUT_DIR, "1c-vr.png") });
    check((await viewer.locator('[data-testid^="ld-vr-preset"]').count()) === 0, "本体の 3D 表示のプリセット欄は無い（自前の描画）");
    // 分布: 3 本・チェックで切り替え・幅は表と同じ
    await sleep(600); // ResizeObserver の描き直しを待つ
    const histFull = await canvas("ld-histogram");
    const histBefore = histFull.h;
    const widths = await viewer.evaluate(() => [document.querySelector('[data-testid="ld-histogram"]')!.getBoundingClientRect().width, document.querySelector('[data-testid="ld-results"]')!.getBoundingClientRect().width]);
    check(Math.abs(widths[0]! - widths[1]!) <= 2, "分布の幅が表と同じ", widths);
    for (const id of ["right", "left", "all"]) {
      await viewer.getByTestId(`ld-hist-${id}`).uncheck();
      check((await canvas("ld-histogram")).h !== histBefore, `ld-hist-${id} を外すと描画が変わる`);
    }
    await viewer.getByTestId("ld-hist-all").check();
    await viewer.getByTestId("ld-hist-right").check();
    await viewer.getByTestId("ld-hist-left").check();
    // 戻した描画は元と画素単位で同じとは限らない（文字の位置が 1 px 動くことがある）ので、大きさと点灯画素数で見る
    const histBack = await canvas("ld-histogram");
    check(histBack.w === histFull.w && histBack.lit === histFull.lit, "3 本を戻すと元の描画に戻る（大きさと点灯画素数）", [histFull, histBack]);

    await viewer.getByTestId("ld-operator").selectOption("<=");
    await viewer.getByTestId("ld-recompute").click();
    await settled(viewer);
    res = await read();
    check(res.get("全肺")?.laa === one(truth.laaPercent["<="]), `「以下」では ${res.get("全肺")?.laa} = 真値 ${truth.laaPercent["<="].toFixed(3)}（−950 を含む）`);
    await viewer.getByTestId("ld-operator").selectOption("<");
    await viewer.getByTestId("ld-recompute").click();
    await settled(viewer);

    const cond = (await viewer.getByTestId("ld-conditions").textContent()) ?? "";
    check(/再構成関数.*B31f/.test(cond), "再構成関数 B31f を読む", cond);
    check(/気管内空気.*-990\.0 HU/.test(cond), "気管内空気 −990.0 HU", cond);
    check(/検査日.*2026-11-01/.test(cond), "撮影条件に検査日 2026-11-01", cond);

    console.log("\n[2] 表示したマスクを読み戻す（手修正の往復の経路）");
    await viewer.getByTestId("ld-tab-lungs").click();
    await viewer.screenshot({ path: path.join(OUT_DIR, "1a-segmentation-tab.png") });
    await viewer.getByTestId("ld-show").click();
    const shown = await settled(viewer);
    check(shown.includes("ROI マネージャ"), "マスクを表示できる", shown);
    // 窓を閉じて、肺のある断面で重ね表示を撮る。開き直すと結果は残っている
    await closePlugin(viewer);
    await scrollSlices(viewer, 52);
    await viewer.screenshot({ path: path.join(OUT_DIR, "2-masks.png") });
    await openPlugin(viewer);
    await viewer.getByTestId("ld-tab-results").click();
    check((await tableRows(viewer, "ld-results")).length > 3, "窓を開き直しても結果が残る");
    await viewer.screenshot({ path: path.join(OUT_DIR, "2-reopened.png") });
    await viewer.getByTestId("ld-tab-lungs").click();
    await viewer.getByTestId("ld-mode-imported").check();
    const roles = await viewer.getByTestId("ld-masks").locator("select").evaluateAll((s) => s.map((x) => (x as HTMLSelectElement).value));
    check(roles.includes("7") && roles.includes("8") && roles.includes("9"), "右肺・左肺・気管の役が名前から決まる", roles);
    await viewer.getByTestId("ld-run").click();
    const imported = await settled(viewer);
    check(imported.includes("完了"), "読み込んだマスクで解析できる", imported);
    res = await read();
    check(res.get("全肺")?.laa === one(truth.laaPercent["<"]) && res.get("右肺")?.volume === Math.round(truth.volumeMl.right), "往復しても値が同じ", [res.get("全肺"), res.get("右肺")]);

    console.log("\n[3] 肺野（既定は両肺の高さの 3 等分。中の上端・下端を手で指定できる）");
    await viewer.getByTestId("ld-tab-results").click();
    const zonesText = async () => (await viewer.getByTestId("ld-zones").textContent()) ?? "";
    const zoneRows = async () => (await tableRows(viewer, "ld-results")).filter((r) => /(上|中|下)肺野$/.test(r[0] ?? ""));
    check(/3 等分（既定）/.test(await zonesText()), "既定は 3 等分", await zonesText());
    check(await viewer.getByTestId("ld-zone-reset").isDisabled(), "既定のときは「3 等分に戻す」を押せない");
    const defRows = await zoneRows();
    check(defRows.length === 6, "上・中・下の肺野が左右で 6 行", defRows.map((r) => r[0]));
    await viewer.getByTestId("ld-ax-slice").evaluate((e) => {
      const input = e as HTMLInputElement;
      input.value = "90";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await viewer.getByTestId("ld-zone-top-ax").click();
    await settled(viewer);
    check(/利用者が指定/.test(await zonesText()) && /中[^:]*: *\d+–90\b/.test(await zonesText()), "Ax のスライス 90 を中の上端にできる（表の「画像番号」が 90）", await zonesText());
    const manualRows = await zoneRows();
    check(JSON.stringify(manualRows) !== JSON.stringify(defRows), "境界を変えると肺野の値が変わる");
    const sum = (rows: string[][], n: string) => rows.filter((r) => r[0]!.includes(n)).reduce((a, r) => a + Number(r[1]), 0);
    const wholeNow = (await tableRows(viewer, "ld-results")).find((r) => r[0] === "右肺");
    check(Math.abs(["右 上肺野", "右 中肺野", "右 下肺野"].reduce((a, n) => a + sum(manualRows, n), 0) - Number(wholeNow?.[1])) <= 3, "右の 3 つの肺野の容積を足すと右肺と一致する（四捨五入の範囲）", manualRows.map((r) => r.slice(0, 2)));
    check(!(await viewer.getByTestId("ld-zone-reset").isDisabled()), "手で指定したあとは「3 等分に戻す」を押せる");
    await viewer.screenshot({ path: path.join(OUT_DIR, "3-zones-manual.png") });
    // 負例: 中の下端を、いまの中の上端（90）より頭側（100）にすると断る。境界は変わらない
    await viewer.getByTestId("ld-ax-slice").evaluate((e) => {
      const input = e as HTMLInputElement;
      input.value = "100";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await viewer.getByTestId("ld-zone-bottom-ax").click();
    const refused = await settled(viewer);
    check(/境界が逆/.test(refused), "境界が逆の指定は理由を出して断る", refused);
    check(JSON.stringify(await zoneRows()) === JSON.stringify(manualRows), "断ったあとも境界は変わらない");
    await viewer.getByTestId("ld-zone-reset").click();
    await settled(viewer);
    check(JSON.stringify(await zoneRows()) === JSON.stringify(defRows) && /3 等分（既定）/.test(await zonesText()), "「3 等分に戻す」で元の値に戻る");

    console.log("\n[4] 出力");
    await viewer.getByTestId("ld-report-findings").fill("上葉に低吸収域（検査用の入力）");
    await viewer.getByTestId("ld-report-author").fill("検査担当");
    // 負例: 確認で取り消すと何も保存しない（後で DICOM-PDF が 1 件だけであることも見る）
    await viewer.getByTestId("ld-out-dicom-pdf").click();
    await viewer.getByTestId("plugin-save-cancel").click({ timeout: 90_000 });
    const declined = await settled(viewer);
    check(declined.includes("取り消しました"), "DICOM-PDF: 確認で取り消せる", declined);
    await viewer.getByTestId("ld-out-pdf").click();
    const pdfStatus = await settled(viewer);
    check(pdfStatus.includes("保存しました"), "ld-out-pdf: 保存できる", pdfStatus);
    await viewer.screenshot({ path: path.join(OUT_DIR, "4-report-panel.png") });
    for (const id of ["ld-out-seg-lung", "ld-out-seg-laa", "ld-out-sr", "ld-out-dicom-pdf"]) {
      await viewer.getByTestId(id).click();
      await viewer.getByTestId("plugin-save-confirm-button").click({ timeout: 30_000 });
      const s = await settled(viewer);
      check(s.includes("保存しました"), `${id}: 保存できる`, s);
    }
    for (const id of ["ld-out-csv", "ld-out-fusion-png"]) {
      await viewer.getByTestId(id).click();
      const s = await settled(viewer);
      check(s.includes("保存しました"), `${id}: 保存できる`, s);
    }
    await sleep(2_000);
    const py = process.env.GRAPHY_TEST_PYTHON ?? "python3";
    fs.writeFileSync(path.join(OUT_DIR, "truth.json"), JSON.stringify(truth));
    const verify = spawnSync(py, [path.join(AUTOMATOR_ROOT, "scripts", "check-lung-density-outputs.py"), DESKTOP_RUN_DATA_DIR, path.join(OUT_DIR, "truth.json"), path.join(OUT_DIR, "saved", "lung-density-report.pdf")], { encoding: "utf8" });
    check(verify.status === 0, "保存した SEG / SR / DICOM-PDF を pydicom で開ける", verify.stderr.slice(-600));
    const outputs = verify.status === 0 ? (JSON.parse(verify.stdout) as { ok: boolean; label: string; documentSop?: string }[]) : [];
    for (const r of outputs) check(r.ok, r.label);
    const sop = outputs.find((r) => r.documentSop)?.documentSop;
    const doc = sop ? await fetch(`http://127.0.0.1:${driver.ports.http}/api/instances/${sop}/document`) : null;
    const body = doc?.ok ? Buffer.from(await doc.arrayBuffer()) : null;
    check(body?.subarray(0, 5).toString() === "%PDF-", "本体の文書の取り出しで、保存した DICOM-PDF の PDF が返る", doc?.status);

    const csv = fs.readFileSync(path.join(OUT_DIR, "saved", "lung-density.csv"), "utf8");
    check(csv.includes("both lungs") && !/LUNGPHANTOM01|LungDensity\^|Phantom\^/.test(csv), "CSV に結果があり、患者の名前・ID が無い");
    check(!fs.existsSync(path.join(OUT_DIR, "saved", "lung-density.png")), "3 断面の PNG は書かれない（廃止）");
    check(fs.statSync(path.join(OUT_DIR, "saved", "lung-density-fusion.png")).size > 20_000, "フュージョン画像（Ax・Cor・Sag）の PNG が書かれた");
    check(/gas_fraction/.test(csv) && !/visual/i.test(csv.replace(/visually confirmed/gi, "")), "CSV に Gas Fraction の列があり、視覚スコアが無い");

    await viewer.getByTestId("ld-tab-compare").click();
    await viewer.getByTestId("ld-save-record").click();
    const rec = await settled(viewer);
    check(rec.includes("記録しました"), "記録を保存できる", rec);
    await viewer.getByTestId("ld-history").waitFor({ timeout: 20_000 });
    check((await tableRows(viewer, "ld-history")).length >= 3, "保存した記録と今回が並ぶ");
    await viewer.screenshot({ path: path.join(OUT_DIR, "4-compare.png") });
    check(!errors.some((e) => /Content Security Policy|worker/i.test(e)), "CSP と Worker のエラーが無い", errors.slice(0, 5));
    await mcpSection(driver, viewer, userData, ["Phantom^LungDensity", "肺^模型", "肺 模型", "LUNGPHANTOM01", "19610203", "20261101", truth.studyUid, truth.seriesUid, "LUNG PHANTOM CHEST"]);
    await viewer.close();

    console.log("\n[5] 負例: 肺の無いシリーズ");
    const empty = await openViewer(driver, truth.studyUid, truth.noLungSeriesUid);
    await openPlugin(empty);
    await empty.getByTestId("ld-mode-classic").check();
    await empty.getByTestId("ld-run").click();
    const none = await settled(empty);
    check(none.includes("肺野が見つかりません"), "0 % ではなく「肺野が見つかりません」", none);
    await empty.screenshot({ path: path.join(OUT_DIR, "5-error.png") });
    await empty.close();

    console.log("\n[6] 512×512×600: 中止と所要時間");
    const big = await openViewer(driver, large.studyUid, large.largeSeriesUid);
    await openPlugin(big);
    await big.getByTestId("ld-mode-classic").check();
    await big.getByTestId("ld-run").click();
    await big.waitForFunction(() => /（(body|airway|components|left-right|fill)）/.test(document.querySelector('[data-testid="ld-status"]')?.textContent ?? ""), undefined, { timeout: 300_000, polling: 50 });
    await big.screenshot({ path: path.join(OUT_DIR, "6-loading.png") });
    await big.getByTestId("ld-cancel").click();
    const cancelled = await settled(big);
    check(cancelled.includes("取り消しました"), "抽出の途中で中止できる", cancelled);
    const t0 = Date.now();
    await big.getByTestId("ld-run").click();
    const done = await settled(big, 600_000);
    const seconds = (Date.now() - t0) / 1000;
    check(done.includes("完了"), `中止の後にもう一度完走する（読み込みから ${seconds.toFixed(1)} 秒）`, done);
    await big.screenshot({ path: path.join(OUT_DIR, "6-large.png") });
    await big.close();

    driver = await normSection(driver, norm, userData, async () => {
      await driver.stop();
      await sleep(3000);
      return (driver = await launch(false));
    });
    await followupSection(driver, follow, userData);
    await respiratorySection(driver, resp, userData);
    await sleep(500);
  } finally {
    await driver.stop();
    fs.rmSync(pluginDest, { recursive: true, force: true });
  }
  if (summary() > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
