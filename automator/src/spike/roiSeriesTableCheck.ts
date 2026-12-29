/*
 * 実機検証: ROI 計測結果の「2 つの ROI の比較」と、ROI マネージャの「複数シリーズの表…」（画面・CSV・MCP）。
 * 合成 CT だけを使う（scripts/make-roi-series-phantom.py）。値は式で分かる: A = 基準 + k、B = 10 + k。
 *
 * 実行: cd automator && GRAPHY_TEST_PYTHON=<pydicom と numpy のある python> npx tsx src/spike/roiSeriesTableCheck.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { getZ, openViewerWith, setZ } from "./crossPointHelpers.js";
import { McpStdio } from "./mcpStdioClient.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "roi-series-table-check");
const DATA = path.join(OUT, "data");
const { check, summary } = createChecker();

interface WAnn { uid: string; points: number[][] }
const worlds = (v: Page) => v.evaluate(`window.__graphyDebug.getAnnotationWorldPoints()`) as Promise<WAnn[]>;

/** canvas 上で生の Pointer/Mouse イベントでドラッグする（Playwright の mouse は Cornerstone に届かない）。 */
async function drag(v: Page, from: number[], to: number[]): Promise<void> {
  await v.evaluate(`
    (function (a) {
      var canvas = document.querySelector('[data-testid="series-viewer-root"] canvas');
      var r = canvas.getBoundingClientRect();
      function fire(type, x, y, btns) {
        var c = { bubbles: true, cancelable: true, composed: true, clientX: r.left + x, clientY: r.top + y, button: 0, buttons: btns };
        canvas.dispatchEvent(new PointerEvent(type, Object.assign({}, c, { pointerId: 1, pointerType: "mouse", isPrimary: true })));
        canvas.dispatchEvent(new MouseEvent(type.replace("pointer", "mouse"), c));
      }
      fire("pointermove", a.from[0], a.from[1], 0);
      fire("pointerdown", a.from[0], a.from[1], 1);
      for (var i = 1; i <= 8; i++) fire("pointermove", a.from[0] + (a.to[0] - a.from[0]) * i / 8, a.from[1] + (a.to[1] - a.from[1]) * i / 8, 1);
      fire("pointerup", a.to[0], a.to[1], 0);
    })(${JSON.stringify({ from, to })})
  `);
  await v.waitForTimeout(900);
}

async function pickRectangle(v: Page): Promise<void> {
  await v.getByTestId("viewer2d-menu-roi").click();
  await v.getByRole("button", { name: /^(✓\s*)?矩形 ROI$/ }).first().click({ timeout: 5_000 });
  await v.waitForTimeout(300);
}

/** 患者座標の四角（x0..x1、正方形）に矩形 ROI を描く。canvas と患者座標の対応は、最初に 1 つ描いて測る。 */
async function drawSquares(v: Page, squares: [number, number][]): Promise<WAnn[]> {
  const size = await v.evaluate(() => {
    const r = document.querySelector('[data-testid="series-viewer-root"] canvas')!.getBoundingClientRect();
    return { w: r.width, h: r.height };
  });
  const from = [size.w * 0.4, size.h * 0.4];
  const to = [size.w * 0.6, size.h * 0.6];
  await pickRectangle(v);
  await drag(v, from, to);
  const probe = (await worlds(v))[0];
  if (!probe) throw new Error("対応を測る矩形を描けない");
  const xs = probe.points.map((p) => p[0]);
  const ys = probe.points.map((p) => p[1]);
  const sx = (Math.max(...xs) - Math.min(...xs)) / (to[0] - from[0]);
  const sy = (Math.max(...ys) - Math.min(...ys)) / (to[1] - from[1]);
  const canvas = (x: number, y: number) => [from[0] + (x - Math.min(...xs)) / sx, from[1] + (y - Math.min(...ys)) / sy];
  await v.keyboard.press("Control+z");
  await v.waitForTimeout(700);
  if ((await worlds(v)).length !== 0) throw new Error("対応を測った矩形を取り消せない");
  for (const [x0, x1] of squares) {
    await pickRectangle(v);
    await drag(v, canvas(x0, x0), canvas(x1, x1));
  }
  return worlds(v);
}

const texts = (l: Locator) => l.allTextContents();

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const python = process.env.GRAPHY_TEST_PYTHON ?? "python3";
  execFileSync(python, [path.join(AUTOMATOR_ROOT, "scripts", "make-roi-series-phantom.py"), DATA]);
  const userData = path.join(OUT, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (allowAnalysis: boolean, includePhi = false) =>
    fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi, allowAnalysis }));
  prefs(false);

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  let mcp: McpStdio | null = null;
  try {
    await d.start();
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [DATA]);
    const main = d.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await main.reload();
    await selectFirstStudy(main, createStepRecorder());
    const v = await openViewerWith(d, "phantom recon A");
    const shot = async (name: string) => {
      await v.screenshot({ path: path.join(OUT, `${name}.png`) });
    };
    const root = v.getByTestId("series-viewer-root").first();

    console.log("\n[1] ROI を 2 つ描く");
    await setZ(v, root, 1);
    const sliceNumber = (await getZ(root)) + 1;
    const rois = await drawSquares(v, [[11, 21], [43, 53]]);
    check(rois.length === 2, "矩形 ROI が 2 つ", rois.length);

    await v.getByText("ROI ツール", { exact: true }).click();
    await v.getByText(/ROI マネージャ/).first().click();
    await v.getByTestId("roi-mgr-series-table").waitFor({ state: "visible", timeout: 15_000 });
    await v.waitForTimeout(1000);
    await shot("1-manager");

    console.log("\n[2] 2 つの ROI の比較");
    await v.getByTestId("roi-mgr-stats-all").click();
    await v.getByTestId("roi-compare").waitFor({ state: "visible", timeout: 20_000 });
    await v.waitForTimeout(1500);
    const statRows = v.getByTestId("roi-stats-dialog").locator("tbody tr");
    const statCells = [await texts(statRows.nth(0).locator("td")), await texts(statRows.nth(1).locator("td"))];
    const meanA = Number(statCells[0][3]);
    const meanB = Number(statCells[1][3]);
    const k = meanA - 46;
    check(Number.isInteger(k) && k >= 0 && k <= 3 && meanB === 10 + k, "画像の ROI 統計が合成の式どおり（A = 46+k、B = 10+k）", { meanA, meanB });
    const nA = Number(statCells[0][7]);
    const cmp = async (id: string) => (await v.getByTestId(`roi-compare-${id}-value`).textContent())!;
    const num = (s: string) => Number(s);
    const near = (s: string, value: number, digits: number) => Math.abs(num(s) - value) <= 0.5 * 10 ** -digits + 1e-9;
    check(near(await cmp("ratio"), meanA / meanB, 2) && num(await cmp("difference")) === meanA - meanB
      && near(await cmp("michelson"), (meanA - meanB) / (meanA + meanB), 3) && near(await cmp("weber"), (meanA - meanB) / meanB, 2),
      "比・差・2 つのコントラストが定義どおり", { ratio: await cmp("ratio"), diff: await cmp("difference") });
    await v.getByTestId("roi-compare").scrollIntoViewIfNeeded();
    await shot("2-compare");
    await v.getByTestId("roi-stats-dialog").getByRole("button", { name: "⧉ CSV" }).click();
    await v.waitForTimeout(500);
    const statsCsv = await d.app.evaluate(({ clipboard }) => clipboard.readText());
    check(statsCsv.includes("compareA,compareB") && statsCsv.includes(`,${meanA},${meanB},HU,`), "計測結果の CSV に比較の行が入る", statsCsv.split("\r\n").slice(-2));
    await v.getByTestId("roi-compare-swap").click();
    check(near(await cmp("ratio"), meanB / meanA, 2), "入れ替えで比が逆になる", await cmp("ratio"));
    await v.getByTestId("roi-stats-dialog").getByRole("button", { name: "×" }).click();

    console.log("\n[3] 複数シリーズの表");
    await v.getByTestId("roi-mgr-series-table").click();
    const dialog = v.getByTestId("roi-series-dialog");
    await dialog.locator('[data-testid^="roi-series-check-"]').first().waitFor({ state: "visible", timeout: 30_000 });
    const checks = dialog.locator('[data-testid^="roi-series-check-"]');
    check((await checks.count()) === 4 && (await checks.evaluateAll((e) => e.every((x) => (x as HTMLInputElement).checked))), "同じ患者の CT 4 シリーズ（開いていないものを含む）が既定で選ばれる", await checks.count());
    await shot("3-setup");
    await v.getByTestId("roi-series-build").click();
    await v.getByTestId("roi-series-table").waitFor({ state: "visible", timeout: 60_000 });
    const rows = v.getByTestId("roi-series-row");
    const read = async () => {
      const out: { label: string; unit: string; values: string[]; small: string[]; compare: string[]; reason: string }[] = [];
      for (let i = 0; i < (await rows.count()); i++) {
        const r = rows.nth(i);
        const one = async (id: string) => ((await r.getByTestId(id).count()) ? (await r.getByTestId(id).textContent())! : "");
        out.push({
          label: (await r.locator("td").first().textContent())!,
          unit: await one("roi-series-unit"),
          values: await texts(r.getByTestId("roi-series-cell-value")),
          small: await texts(r.locator('[data-testid="roi-series-cell-value"] + div')),
          compare: [await one("roi-series-ratio"), await one("roi-series-difference"), await one("roi-series-michelson"), await one("roi-series-weber")],
          reason: await one("roi-series-reason"),
        });
      }
      return out;
    };
    const table = await read();
    await shot("4-table");
    console.log(JSON.stringify(table));
    check(table.length === 4, "行は 4 シリーズ", table.length);
    for (const [i, base, distance] of [[0, 46, "0.0"], [1, 43, "0.0"], [2, 40, "0.8"]] as const) {
      const r = table[i];
      const a = base + k;
      const b = 10 + k;
      check(r?.unit === "HU" && Number(r.values[0]) === a && Number(r.values[1]) === b && near(r.compare[0], a / b, 2) && Number(r.compare[1]) === a - b,
        `#${i + 1}: A ${a}・B ${b}・比と差が既知値`, r);
      check(r?.small.every((s) => s.endsWith(`${distance} mm`)), `#${i + 1}: 元の面からの距離 ${distance} mm`, r?.small);
    }
    check(table[0]?.small.every((s) => s.startsWith(`スライス ${sliceNumber} `)), `描いたシリーズのスライス番号がビューアと同じ（${sliceNumber}）`, table[0]?.small);
    check(table[3]?.values.length === 0 && table[3].reason.includes("座標系"), "座標系が違うシリーズは理由の行で、値が無い", table[3]);

    const choose = async (value: string) => {
      await v.getByTestId("roi-series-value").selectOption(value);
      return (await read()).slice(0, 3).map((r) => r.values.map(Number));
    };
    check((await choose("sd")).every((x) => x.every((y) => y === 0)), "SD を選ぶと 0（一様な領域）");
    const counts = await choose("n");
    check(counts[0][0] === nA && counts[1][0] === nA && counts[2][0] > 0 && counts[2][0] < nA, "画素数は描いたシリーズで画像の ROI 統計と同じ。粗い画素のシリーズは少ない", { nA, counts });
    await choose("mean");

    await v.getByTestId("roi-series-copy").click();
    await v.waitForTimeout(500);
    const csv = await d.app.evaluate(({ clipboard }) => clipboard.readText());
    const lines = csv.split("\r\n");
    const header = lines[0].split(",");
    const at = (line: string, column: string) => line.split(",")[header.indexOf(column)];
    check(lines.length === 1 + 4 * 2 && at(lines[1], "mean") === String(46 + k) && at(lines[1], "role") === "A" && at(lines[2], "role") === "B"
      && at(lines[7], "mean") === "" && at(lines[7], "reason").includes("座標系"), "CSV はシリーズ × ROI の 1 行ずつ。当てられない組は理由で数値は空", lines);
    check(!/PHANTOM|20261229/.test(csv), "表の CSV に患者名・ID・検査日が無い");
    const saved = path.join(OUT, "roi-series-table.csv");
    await d.app.evaluate(({ session }, target) => {
      session.defaultSession.removeAllListeners("will-download");
      session.defaultSession.on("will-download", (_e: unknown, item: { setSavePath(p: string): void }) => item.setSavePath(target));
    }, saved);
    await v.getByTestId("roi-series-save").click();
    for (let i = 0; i < 50 && !fs.existsSync(saved); i++) await v.waitForTimeout(200);
    await v.waitForTimeout(500);
    const file = fs.existsSync(saved) ? fs.readFileSync(saved, "utf8") : "";
    check(file === `﻿${csv}\r\n`, "保存した CSV はコピーと同じ中身（BOM つき）", file.slice(0, 80));

    console.log("\n[4] MCP");
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await d.app.evaluate(({ dialog: native }) => {
      (native as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "roi-series-check");
    await mcp.init();
    const toolNames = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    const handles = async () => {
      const study = ((await mcp!.call("search_studies", {})).json as { study: string }[])[0].study;
      const series = (await mcp!.call("list_series", { study })).json as { series: string; seriesNumber: number }[];
      return { study, series: series.sort((a, b) => a.seriesNumber - b.seriesNumber).map((s) => s.series) };
    };
    let args = await handles();
    check(!(await toolNames()).includes("compute_roi_series_table"), "解析の実行がオフならツールが一覧に出ない");
    const refused = await mcp.call("compute_roi_series_table", args);
    check(refused.isError && /analysis-disabled/.test(refused.text), "オフで呼んでも断る", refused.text);
    prefs(true);
    check((await toolNames()).includes("compute_roi_series_table"), "オンで一覧に出る");
    args = await handles();
    const got = await mcp.call("compute_roi_series_table", args, 300_000);
    type Out = { rois: { name?: string }[]; rows: { series: string; unit: string | null; values: { mean: number | null; slice: number | null; reason: string | null }[]; compare: { ratio: { value: number | null } } | null }[] };
    const out = got.json as Out;
    check(!got.isError && out?.rows?.length === 4, "表が返る", got.text.slice(0, 400));
    const same = out?.rows?.slice(0, 3).every((row, i) =>
      row.values.every((value, j) => value.mean === Number(table[i].values[j]) && table[i].small[j].startsWith(`スライス ${value.slice} `))
      && row.unit === table[i].unit && near(table[i].compare[0], row.compare!.ratio.value!, 2));
    check(!!same, "値・スライス・単位・比が画面の表と一致", out?.rows);
    check(out?.rows?.[3]?.values.every((x) => x.mean === null && x.reason === "frame-of-reference"), "座標系が違うシリーズは理由つきで値なし", out?.rows?.[3]);
    check(out?.rows?.every((row, i) => row.series === args.series[i]) && !/PHANTOM|20261229|phantom recon|RectangleROI|1\.2\.826|2\.25\./.test(got.text),
      "患者情報を返さない設定では、札だけで、患者名・説明・ROI の名前・UID が無い", got.text.slice(0, 400));
    const bad = await mcp.call("compute_roi_series_table", { study: args.study, series: ["se_0000000000000000"] });
    check(bad.isError && /unknown-handle:series/.test(bad.text), "知らない札は断る", bad.text);
    prefs(true, true);
    const phiArgs = await handles();
    const phi = (await mcp.call("compute_roi_series_table", phiArgs, 300_000)).json as Out;
    check(!!phi?.rois?.[0]?.name, "患者情報を返す設定がオンなら ROI の名前が出る（伏せる検査が空振りでない）", phi?.rois);
  } finally {
    mcp?.close();
    await d.stop();
  }
  if (summary()) process.exitCode = 1;
}

void main();
