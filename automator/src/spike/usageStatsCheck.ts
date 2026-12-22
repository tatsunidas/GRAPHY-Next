/*
 * 機能の使用回数（設定 > 使用状況）の実アプリ検査。この端末の中だけに数え、外へ送らないことを確かめる。
 *
 *  - 既定のオフのまま、2D のツールを選び・プラグインを起動しても、記録のファイルができない
 *  - 設定でオンにしてから、ツール（ボタンとキー）・プラグインの起動・匿名化を実際に操作し、回数がファイル・画面・CSV で一致する
 *  - 外部 AI クライアント（MCP）でのツールの切り替えは数えない。メイン以外の窓からは読めず、列挙に無い ID は書けない
 *  - 記録に患者の ID・氏名・UID が無い。消去（2 段階）でファイルが消える。画面からの外部への通信が無い
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19690 GRAPHY_AUTOMATOR_SCP_PORT=19691 GRAPHY_AUTOMATOR_VITE_PORT=19693 \
 *          timeout 600 npx tsx src/spike/usageStatsCheck.ts
 * 前提: backend jar、frontend で `npm run build:mcp` 済み。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "usage-stats");
const PLUGIN_ID = "usage-probe";
const { check, summary } = createChecker();
const N = 16;

function installProbe(): void {
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  const manifest = { id: PLUGIN_ID, name: "Usage probe", version: "0.0.1", engines: { graphy: ">=0.0.0", os: ["win32", "darwin", "linux"] }, contributes: ["mainscreen.menu"], ui: "ui.js" };
  fs.writeFileSync(path.join(dst, "plugin.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dst, "ui.js"), "export function activate() { window.__usageProbe = (window.__usageProbe || 0) + 1; }\n");
}

const probeCount = (p: Page) => p.evaluate("window.__usageProbe || 0") as Promise<number>;

async function launchProbe(page: Page): Promise<void> {
  const before = await probeCount(page);
  await page.getByTestId("mainscreen-menu-plugins").click();
  await page.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
  await page.waitForFunction(`(window.__usageProbe || 0) > ${before}`, undefined, { timeout: 15_000 });
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  const userData = path.join(OUT, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: true }));
  const statsFile = path.join(userData, "usage-stats.json");
  const readStats = () => JSON.parse(fs.readFileSync(statsFile, "utf8")) as { days: Record<string, Record<string, number>> };
  const totals = () => {
    const t: Record<string, number> = {};
    for (const day of Object.values(readStats().days)) for (const [k, v] of Object.entries(day)) t[k] = (t[k] ?? 0) + v;
    return t;
  };
  installProbe();
  const dir = path.join(OUT, "ct");
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify([{ c: [0, 0, 0], r: 6, v: 100 }]), "--n", String(N), "--bg", "-1000", "--patient-id", "PH-USAGE"], { stdio: "pipe" });

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  const requests: string[] = [];
  try {
    d.app.context().on("request", (r) => requests.push(r.url()));
    const page = d.page;
    await resetDb(d.ports.http);
    await page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2'); localStorage.setItem('graphy.locale','ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    const imp = await importPaths(d.ports.http, [dir]);
    check(imp.imported === N && imp.failed === 0, "（前提）合成 CT を取り込めた", imp);
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
    await dismissStartupDialogs(page);
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });

    console.log("\n[1] 既定（オフ）のまま操作する");
    await openFirstSeriesInViewer(page, createStepRecorder());
    const viewer = await d.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
    await viewer.waitForTimeout(2000);
    await viewer.getByTestId("toolbar-tool-pan").click();
    await launchProbe(page);
    check((await probeCount(page)) === 1, "（前提）プラグインは起動した", await probeCount(page));
    await page.waitForTimeout(1500);
    check(!fs.existsSync(statsFile), "オフのままでは、記録のファイルができない");

    console.log("\n[2] 設定でオンにする");
    const openUsage = async () => {
      await page.getByTestId("mainscreen-menu-system").click();
      await page.getByTestId("menu-item-settings").click();
      await page.getByTestId("settings-cat-usage").click();
      await page.getByTestId("usage-panel").waitFor();
    };
    const closeSettings = () => page.getByTestId("dialog-close-button").click();
    await openUsage();
    check(!(await page.getByTestId("usage-toggle").isChecked()) && (await page.getByTestId("usage-empty").count()) === 1, "既定はオフで、記録は無い");
    const panelText = await page.getByTestId("usage-panel").innerText();
    check(!panelText.includes("{{") && !/usage\.[a-z]/.test(panelText.replace(/\/\S+/g, "")), "文言に差し込み漏れ・訳の抜けが無い", panelText);
    await page.getByTestId("usage-toggle").check();
    await closeSettings();

    console.log("\n[3] 操作して数える");
    for (let i = 0; i < 3; i++) {
      await viewer.getByTestId("toolbar-tool-wl").click();
      await viewer.getByTestId("toolbar-tool-pan").click();
    }
    await viewer.getByTestId("toolbar-tool-zoom").click();
    await viewer.keyboard.press("l");
    await launchProbe(page);
    await launchProbe(page);
    await page.getByTestId("mainscreen-menu-function").click();
    await page.getByRole("button", { name: "匿名化", exact: true }).last().click();
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(OUT, "anonymizer.png") });
    // 開いた窓は、読み込み直して閉じる（回数は main のファイルにある）。
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    const want: Record<string, number> = { "tool2d.windowLevel": 3, "tool2d.pan": 3, "tool2d.zoom": 1, "tool2d.length": 1, [`plugin.${PLUGIN_ID}`]: 2, "main.anonymizer": 1 };
    const sorted = (o: Record<string, number>) => JSON.stringify(Object.entries(o).sort());
    check(sorted(totals()) === sorted(want), "操作した回数だけが記録される", totals());

    console.log("\n[4] 外部 AI クライアントの操作・他の窓・列挙に無い ID");
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 300 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    mcp = McpStdio.fromRepo(endpoint, "usage-check");
    await mcp.init();
    const before = fs.readFileSync(statsFile, "utf8");
    const r = await mcp.call("set_tool", { tool: "windowLevel" });
    const r2 = await mcp.call("set_tool", { tool: "pan" });
    await viewer.waitForTimeout(1500);
    check(!r.isError && !r2.isError, "（前提）MCP でツールを切り替えられた", `${r.text} ${r2.text}`);
    check(fs.readFileSync(statsFile, "utf8") === before, "MCP の操作は数えない");
    check((await viewer.evaluate("window.graphyDesktop.getUsage()")) === null, "メイン以外の窓からは読めない");
    for (const bad of ["plugin.YAMADA_TARO", "YAMADA^TARO", "main.PH-USAGE", "tool2d.1.2.826.0.1"]) {
      await viewer.evaluate(`window.graphyDesktop.countUsage(${JSON.stringify(bad)})`);
    }
    await viewer.waitForTimeout(2000);
    check(fs.readFileSync(statsFile, "utf8") === before, "列挙に無い文字列・未導入のプラグインは書けない");
    await viewer.evaluate("window.graphyDesktop.countUsage('tool2d.angle')");
    await viewer.waitForTimeout(800);
    check(totals()["tool2d.angle"] === 1, "（対照）列挙にある ID は、同じ経路で書ける", totals());

    console.log("\n[5] 画面・CSV");
    await openUsage();
    const rows = await page.locator('[data-testid^="usage-row-"]').evaluateAll((els) => els.map((e) => [e.getAttribute("data-testid")!.slice("usage-row-".length), Number(e.lastElementChild!.textContent)]));
    check(sorted(Object.fromEntries(rows)) === sorted(totals()), "画面の回数が、ファイルと一致する", rows);
    await page.screenshot({ path: path.join(OUT, "panel.png") });
    const csvPath = path.join(OUT, "usage.csv");
    await d.app.evaluate(({ dialog }, to) => {
      (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: to });
    }, csvPath);
    await page.getByTestId("usage-export").click();
    await page.getByTestId("usage-message").waitFor();
    const csv = fs.readFileSync(csvPath, "utf8").trim().split("\n");
    check(csv[0] === "date,feature,count" && sorted(Object.fromEntries(csv.slice(1).map((l) => [l.split(",")[1], Number(l.split(",")[2])]))) === sorted(totals()), "CSV が、ファイルと一致する", csv);
    const all = fs.readFileSync(statsFile, "utf8") + csv.join("\n");
    check(!/PH-USAGE|PHANTOM|YAMADA|1\.2\.826/.test(all), "記録・CSV に患者の ID・氏名・UID が無い");

    console.log("\n[6] 消去・通信");
    await page.getByTestId("usage-clear").click();
    check(fs.existsSync(statsFile), "1 回目のボタンでは消えない");
    await page.getByTestId("usage-clear-ok").click();
    await page.getByTestId("usage-empty").waitFor();
    check(!fs.existsSync(statsFile), "確認すると、記録のファイルが消える");
    await closeSettings();
    const external = requests.filter((u) => /^(https?|wss?):/.test(u) && !/^(https?|wss?):\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(u));
    check(requests.length > 20, "（前提）画面の通信を記録できている", requests.length);
    check(external.length === 0, "画面からの外部への通信が無い", external.slice(0, 5));
  } finally {
    mcp?.close();
    await d.stop();
    fs.rmSync(path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID), { recursive: true, force: true });
  }
  process.exitCode = summary() ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
