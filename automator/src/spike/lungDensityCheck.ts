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
