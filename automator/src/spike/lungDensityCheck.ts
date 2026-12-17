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
  await page.locator(`[data-testid="study-row-${studyUid}"]`).click();
  await page.locator(`[data-testid="series-row-${seriesUid}"]`).click();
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
    prefs([PLUGIN_ID]);
    const listed = ((await mcp.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name).filter((n) => n.startsWith("plugin__"));
    check(listed.length === 4, "4 つの読み取りツールが出る", listed);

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

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT_DIR, "saved"), { recursive: true });
  for (const f of ["plugin.json", "ui.js"]) if (!fs.existsSync(path.join(PLUGIN_DIR, f))) throw new Error(`プラグインがありません: ${f}（GRAPHY_LUNG_PLUGIN_DIR）`);
  const truth = generate(path.join(OUT_DIR, "phantom"));
  const large = generate(path.join(OUT_DIR, "large"), ["--large"]);

  const pluginDest = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(pluginDest, { recursive: true, force: true });
  fs.mkdirSync(pluginDest, { recursive: true });
  for (const f of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, f), path.join(pluginDest, f));

  const userData = path.join(OUT_DIR, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: true, allowViewerEdit: false, pluginTools: [] }));
  const driver = new DesktopDriver({ http: 28791, scp: 28792, vite: 28793 }, { production: true, extraElectronArgs: [`--user-data-dir=${userData}`] });
  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept());
    await driver.app.evaluate(({ dialog }, dir) => {
      (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async (_w: unknown, o: { defaultPath?: string }) => ({
        canceled: false,
        filePath: `${dir}/${(o?.defaultPath ?? "out.bin").split(/[\\/]/).pop()}`,
      });
    }, path.join(OUT_DIR, "saved"));
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, [path.join(OUT_DIR, "phantom"), path.join(OUT_DIR, "large")]);
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    const dates = page.locator('input[type="date"]');
    await dates.nth(0).fill("");
    await dates.nth(1).fill("");
    await page.getByTestId("search-submit-button").click();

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

    console.log("\n[1b] 画面: 患者情報のバー・4 つの表示モード・MIP（真値の位置で色を突き合わせる）");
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
    const ids = ["ld-ax", "ld-mip-cor", "ld-mip-sag-r", "ld-mip-sag-l"];
    // 初期の Ax（気管分岐部）には低吸収域が無く、原画と同じ画像になる。右肺の −980 HU の直方体の中（k=50 → 51 枚目）へ送ってから比べる
    await viewer.getByTestId("ld-ax-slice").evaluate((e) => {
      const input = e as HTMLInputElement;
      input.value = "51";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    check(((await viewer.getByTestId("ld-ax-label").textContent()) ?? "").startsWith("51 /"), "Ax のスライダーを 51 枚目へ");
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
    check(byMode.fusion!.slice(1).every((c) => c.lit > 500), "MIP 3 枚に肺が描かれている", byMode.fusion!.map((c) => c.lit));
    const cor = await canvas("ld-mip-cor");
    check(cor.w === 160 && cor.hh === 120, "Cor MIP は 列×スライス（160×120）", cor);
    // 合成ファントムの直方体（k = スライス、i = 列、j = 前後）の位置と値から、期待する色を計算する。
    // 右肺の r980（k 40–59, j 54–73, i 30–43）、左肺の l980（k 50–59, j 54–63, i 115–124）。頭が上なので行 = 119 − k
    const amber = [255, 190, 0];
    await viewer.getByTestId("ld-view-mode-laa").click();
    check(near(await pixel("ld-mip-cor", 37, 74), amber, 0), "Cor MIP（低吸収域）: 右肺の −980 HU の直方体が、患者の右（画像の左）・k=45 の行（頭が上）で黄", await pixel("ld-mip-cor", 37, 74));
    check(near(await pixel("ld-mip-cor", 120, 64), amber, 0), "Cor MIP（低吸収域）: 左肺の直方体が、患者の左（画像の右）で黄", await pixel("ld-mip-cor", 120, 64));
    check(!near(await pixel("ld-mip-cor", 37, 50), amber, 0) && !near(await pixel("ld-mip-cor", 120, 99), amber, 0), "上下を取り違えていない（反対側の行は黄でない）");
    check(near(await pixel("ld-mip-cor", 5, 5), [0, 0, 0], 0), "肺の外は黒");
    // Ax は k=50（51 枚目）なので、MIP の上の水色の線は行 119 − 50 = 69（肺の外の列にも引かれる）
    check(near(await pixel("ld-mip-cor", 5, 69), [80, 220, 255], 0) && near(await pixel("ld-mip-cor", 5, 70), [0, 0, 0], 0) && near(await pixel("ld-mip-sag-r", 5, 69), [80, 220, 255], 0), "MIP の水色の線が Ax の高さ（行 69）にある");
    check(near(await pixel("ld-mip-sag-r", 63, 74), amber, 0) && near(await pixel("ld-mip-sag-l", 58, 64), amber, 0), "Sag MIP（右肺・左肺）: 各側の直方体が、前後 j の位置で黄");
    // 右肺の直方体は j 54–73、左肺は j 54–63。j=70・k=45 は右肺の直方体だけが覆う
    check(near(await pixel("ld-mip-sag-r", 70, 74), amber, 0) && !near(await pixel("ld-mip-sag-l", 70, 74), amber, 0), "右肺の直方体は右肺の Sag にだけ写り、左肺の Sag には写らない");
    // 密度フュージョン: 灰の下地（最大 −850 HU → 85）と −980 HU の色を透明度 60 % で混ぜた値
    await viewer.getByTestId("ld-view-mode-fusion").click();
    const f = 20 / 70; // (−980 − (−1000)) / 70
    const fus = [253 + (93 - 253) * f, 231 + (200 - 231) * f, 37 + (99 - 37) * f].map((c) => 0.4 * 85 + 0.6 * c);
    check(near(await pixel("ld-mip-cor", 37, 74), fus), `密度フュージョン: 期待 ${fus.map(Math.round)}`, await pixel("ld-mip-cor", 37, 74));
    // Gas Fraction: −980 HU → 0.98。0.9〜1.0 の間（(158,202,225)→(247,251,255)）
    await viewer.getByTestId("ld-view-mode-gas").click();
    const g = (0.98 - 0.9) / 0.1;
    const gas = [158 + (247 - 158) * g, 202 + (251 - 202) * g, 225 + (255 - 225) * g].map((c) => 0.4 * 85 + 0.6 * c);
    check(near(await pixel("ld-mip-cor", 37, 74), gas), `Gas Fraction: 期待 ${gas.map(Math.round)}`, await pixel("ld-mip-cor", 37, 74));
    check(((await viewer.getByTestId("ld-legend").textContent()) ?? "").includes("0.70"), "Gas Fraction の凡例（1.00〜0.70、単位なし）");
    await viewer.screenshot({ path: path.join(OUT_DIR, "1b-gas.png") });
    await viewer.getByTestId("ld-view-mode-fusion").click();
    await viewer.screenshot({ path: path.join(OUT_DIR, "1b-fusion.png") });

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

    console.log("\n[3] 3 断面（LAA% は自動。視覚スコアは廃止）");
    await viewer.getByTestId("ld-set-upper").click();
    await settled(viewer);
    await viewer.waitForFunction(() => document.querySelectorAll('[data-testid="ld-levels"] tr').length >= 3, undefined, { timeout: 20_000 });
    const levels = await tableRows(viewer, "ld-levels");
    check(levels.length === 3, "上と中の 2 断面の行", levels);
    check(await viewer.getByTestId("ld-score-total").count() === 0 && !/視覚スコア/.test((await viewer.locator("body").textContent()) ?? ""), "視覚スコアの欄が画面に無い");
    // 画面の Ax で選んだスライスを下の断面にする。表の「画像番号」が Ax のスライダーの値と一致する
    await viewer.getByTestId("ld-ax-slice").evaluate((e) => {
      const input = e as HTMLInputElement;
      input.value = "90";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await viewer.getByTestId("ld-level-use-ax-lower").click();
    await viewer.waitForFunction(() => document.querySelectorAll('[data-testid="ld-levels"] tr').length >= 4, undefined, { timeout: 20_000 });
    const three = await tableRows(viewer, "ld-levels");
    check(three.length === 4 && three.some((r) => r[0]!.startsWith("下") && r[1] === "90"), "Ax のスライス 90 を下の断面にできる", three);
    await scrollShots(viewer, path.join(OUT_DIR, "3-levels"));
    // 窓が狭いとき: 3 列が折り返して縦に積まれる（幅 600 で、左・中央・右が上から順に並ぶ）
    const column = (n: number) => viewer.getByTestId("ld-body").evaluate((el, k) => {
      const wrap = el.parentElement!;
      const kids = Array.from(wrap.children) as HTMLElement[];
      const r = kids[k]!.getBoundingClientRect();
      return { top: r.top, left: r.left, width: r.width };
    }, n);
    const wide = [await column(0), await column(1), await column(2)];
    check(wide[0]!.top === wide[1]!.top && wide[1]!.top === wide[2]!.top && wide[0]!.left < wide[1]!.left && wide[1]!.left < wide[2]!.left, "広い窓では左・中央・右の 3 列が横に並ぶ", wide);
    await viewer.getByTestId("ld-body").evaluate((el) => void (el.parentElement!.style.width = "600px"));
    const narrow = [await column(0), await column(1), await column(2)];
    check(narrow[0]!.top < narrow[1]!.top && narrow[1]!.top < narrow[2]!.top, "幅 600 では 3 列が縦に積まれる", narrow);
    await scrollShots(viewer, path.join(OUT_DIR, "3n-600"), 3);
    await viewer.getByTestId("ld-body").evaluate((el) => void (el.parentElement!.style.width = ""));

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
    for (const id of ["ld-out-csv", "ld-out-png", "ld-out-fusion-png"]) {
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
    check(fs.statSync(path.join(OUT_DIR, "saved", "lung-density.png")).size > 5_000, "PNG が書かれた");
    check(fs.statSync(path.join(OUT_DIR, "saved", "lung-density-fusion.png")).size > 20_000, "フュージョン画像（Ax と MIP 3 枚）の PNG が書かれた");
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
