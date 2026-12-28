/*
 * MCP の放射線治療のツール（get_rt_dose_summary・get_rt_plan_summary・compute_rt_dvh・compute_rt_gamma）の実機検証。
 *
 * 実行:  cd automator && npx tsx src/spike/mcpRtCheck.ts
 *        （pydicom のある Python が要る: GRAPHY_TEST_PYTHON、既定は python）
 *
 *   1. allowAnalysis=false: 要約の 2 ツールは出て、解析の 2 ツールは一覧に出ず、呼べない。
 *   2. allowAnalysis=true: 中継（desktop/mcpCli.js、stdio）から呼び、値を解析式と画面の DVH に突き合わせる。
 *   どちらも患者情報は伏せる設定で、患者名・患者 ID・計画名・構造名が 0 件であることを見る。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { McpStdio } from "./mcpStdioClient.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mcp-rt-check");
const DATA = path.join(OUT, "phantom");
const { check, summary } = createChecker();
const PHI = /RT\^PHANTOM|RT-PHANTOM|"PHANTOM"|PTV|SpinalCord|G000|RT phantom/;

type Series = { series: string; modality: string; seriesNumber?: number };

async function session(allowAnalysis: boolean): Promise<void> {
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis }));
  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [DATA]);
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "rt-check");
    await mcp.init();
    const tools = ((await mcp.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    const outputs: string[] = [];
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await mcp!.call(name, args, 600_000);
      outputs.push(r.text);
      return r;
    };
    const studies = (await call("search_studies", {})).json as { study: string }[];
    const study = studies[0].study;
    const series = (await call("list_series", { study })).json as Series[];
    const byNumber = (n: number) => series.find((s) => s.seriesNumber === n)!.series;
    const [dose, plan, otherFor, scaled] = [byNumber(3), byNumber(4), byNumber(6), byNumber(9)];

    if (!allowAnalysis) {
      console.log("\n[1] 解析の実行がオフ");
      check(tools.includes("get_rt_dose_summary") && tools.includes("get_rt_plan_summary"), "要約の 2 ツールは出る");
      check(!tools.includes("compute_rt_dvh") && !tools.includes("compute_rt_gamma"), "解析の 2 ツールは一覧に出ない");
      const r = await call("compute_rt_dvh", { doseSeries: dose });
      check(r.isError && /analysis-disabled/.test(r.text), "呼んでも断る", r.text);
      return;
    }

    console.log("\n[2] 要約");
    const ds = (await call("get_rt_dose_summary", { study, series: dose })).json as { doseUnits: string; maxDose: number; frames: number };
    check(ds?.doseUnits === "GY" && Math.abs(ds.maxDose - 59.9) < 0.1 && ds.frames === 34, "線量の単位・最大・フレーム数", ds);
    const ps = (await call("get_rt_plan_summary", { study, series: plan })).json as { fractions: number[]; beamCount: number; totalMeterset: number; beams: { gantryAngle: number }[] }[];
    check(ps?.[0]?.beamCount === 2 && ps[0].fractions[0] === 30 && Math.abs(ps[0].totalMeterset - 211.1) < 0.05 && ps[0].beams[1].gantryAngle === 90, "ビーム数・分割・MU・角度", ps);

    console.log("\n[3] DVH");
    const noViewer = await call("compute_rt_dvh", { doseSeries: dose });
    check(noViewer.isError && /no-viewer/.test(noViewer.text), "2D ビューアが開いていなければ no-viewer", noViewer.text);
    const main = d.page;
    await main.addLocatorHandler(main.getByRole("button", { name: /^(後で|Later)$/ }), async (b) => { await b.click(); });
    d.app.context().on("page", (page) => page.on("dialog", (dlg) => { console.log(`  dialog: ${dlg.type()} ${dlg.message()}`); void dlg.accept().catch(() => {}); }));
    main.on("dialog", (dlg) => { console.log(`  dialog: ${dlg.type()} ${dlg.message()}`); void dlg.accept().catch(() => {}); });
    await main.getByTestId("search-allperiod-chip").click();
    await main.getByTestId("search-submit-button").click();
    await main.locator('[data-testid^="study-row-"]').first().click();
    await main.locator('[data-testid^="series-row-"]').filter({ hasText: /CT planning/ }).first().click();
    await main.waitForTimeout(2500);
    const v = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await v.addLocatorHandler(v.getByRole("button", { name: /^(後で|Later)$/ }), async (b) => { await b.click(); });
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(3000);
    const noRoi = await call("compute_rt_dvh", { doseSeries: dose });
    check(noRoi.isError && /rt-no-roi/.test(noRoi.text), "ROI が無ければ rt-no-roi", noRoi.text);
    await v.getByText("ROI ツール", { exact: true }).click();
    await v.getByText(/ROI マネージャ/).first().click();
    await v.getByRole("button", { name: "RT ⬆" }).click();
    await v.getByTestId("roi-mgr-dvh").waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(2000);
    type Dvh = { doseUnit: string; structures: { volumeMl: number; mean: number; d: { dose: number }; v?: { volumePercent: number } }[] };
    const r = await call("compute_rt_dvh", { doseSeries: dose, vDose: 45 });
    const dvh = r.json as Dvh;
    check(!r.isError && dvh?.structures?.length === 2, "構造 2 つの指標が返る", r.text);
    await v.getByTestId("roi-mgr-dvh").click();
    await v.getByTestId("dvh-table").waitFor({ state: "visible", timeout: 60_000 });
    const rows = await v.getByTestId("dvh-row").allTextContents();
    const cells = await Promise.all(rows.map((_, i) => v.getByTestId("dvh-row").nth(i).locator("td").allTextContents()));
    for (const [i, s] of (dvh?.structures ?? []).entries()) {
      const screen = cells[i].slice(1).map(Number);
      check(s.volumeMl.toFixed(1) === screen[0].toFixed(1) && s.mean.toFixed(1) === screen[2].toFixed(1) && s.d.dose.toFixed(1) === screen[4].toFixed(1),
        `構造 ${i + 1} の体積・平均・D95 が画面の DVH と一致`, { mcp: s, screen });
    }
    await v.getByTestId("dvh-close").click();
    const mismatch = await call("compute_rt_dvh", { doseSeries: otherFor });
    check(mismatch.isError && /rt-frame-mismatch/.test(mismatch.text), "基準座標系の違う線量は rt-frame-mismatch", mismatch.text);

    console.log("\n[4] ガンマ解析");
    const base = { study, referenceSeries: dose, doseDifferencePercent: 3, distanceToAgreementMm: 3, normalization: "global" };
    type Gamma = { evaluated: number; passRate: number; gammaMax: number; cutoffPercent: number; stepMm: number };
    let t = Date.now();
    const same = (await call("compute_rt_gamma", { ...base, evaluatedSeries: dose })).json as Gamma;
    console.log(`  同じ線量: ${JSON.stringify(same)}（${Date.now() - t} ms）`);
    check(same?.passRate === 1 || same?.passRate === 100, "同じ線量どうしは全点合格", same);
    // 三線形補間の丸めで、厳密な 0 にはならない。
    check(same?.gammaMax < 1e-9 && same.cutoffPercent === 10 && same.evaluated > 0, "ガンマは 0・下限 10%・点がある", same);
    t = Date.now();
    const diffRaw = await call("compute_rt_gamma", { ...base, evaluatedSeries: scaled });
    if (diffRaw.isError) console.log(`  10% 高い線量の失敗: ${diffRaw.text}`);
    const diff = diffRaw.json as Gamma;
    console.log(`  10% 高い線量: ${JSON.stringify(diff)}（${Date.now() - t} ms）`);
    check(diff?.passRate < same?.passRate && diff.gammaMax > 1, "10% 高い線量は不合格の点が出る", diff);
    const bad = await call("compute_rt_gamma", { ...base, evaluatedSeries: otherFor });
    check(bad.isError && /rt-frame-mismatch/.test(bad.text), "基準座標系の違う線量は解析しない", bad.text);

    console.log("\n[5] 患者情報");
    const leaked = outputs.filter((o) => PHI.test(o));
    check(outputs.length >= 10 && leaked.length === 0, `出力 ${outputs.length} 件に患者名・ID・計画名・構造名が 0 件`, leaked);
  } finally {
    mcp?.close();
    await d.stop();
  }
}

async function main(): Promise<void> {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const py = process.env.GRAPHY_TEST_PYTHON ?? "python";
  const gen = spawnSync(py, [path.join(AUTOMATOR_ROOT, "scripts", "make-rt-phantom.py"), DATA], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);
  await session(false);
  await session(true);
}

main().then(() => process.exit(summary() > 0 ? 1 : 0)).catch((e) => { console.error(e); process.exit(2); });
