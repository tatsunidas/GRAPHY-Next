/*
 * 偶発所見の早見プラグイン（vis-incidental-recs）の実アプリ検査。
 * 窓をメイン画面のメニューと 2D ビューアの解析メニューの両方から開き、選択 → 推奨 → コピー → 本物のクリップボードを読み戻して
 * 画面と照合する。対象外・入力不正・コピー失敗の負例、MCP のプラグインツール（公開オフの負例・公開後の正例・患者情報 0 件）も通す。
 * 期待する分類コードは、原本の表を読んでこの検査に直接書いたもの（プラグインの規則パックからは取らない）。
 *
 * 実行:  cd automator && INCREC_PORT_BASE=28811 timeout 900 npx tsx src/spike/incidentalRecsPluginCheck.ts
 *        （プラグインの ui.js を先にビルドしておく。INCREC_PLUGIN_DIR で場所を変える）
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "playwright";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "incidental-recs-plugin");
const PLUGIN_ID = "vis-incidental-recs";
const PLUGIN_DIR = process.env.INCREC_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-incidental-recs");
const P0 = Number(process.env.INCREC_PORT_BASE ?? 28811);
const TOOL = `plugin__${PLUGIN_ID}__incidental_nodule_recommendation`;

const failures: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
    failures.push(label);
  }
}

const tid = (p: Page, id: string) => p.locator(`[data-testid="${id}"]`).last();
async function setField(p: Page, id: string, v: string): Promise<void> {
  const loc = tid(p, id);
  if ((await loc.evaluate((e) => e.tagName)) === "INPUT") await loc.fill(v);
  else await loc.selectOption(v);
}
async function fillCase(p: Page, c: { type: string; count: string; size: string; risk?: string }): Promise<void> {
  for (const k of ["age35OrOlder", "notImmunocompromised", "noKnownPrimaryCancer", "notScreening"]) await setField(p, `incidental-${k}`, "yes");
  await setField(p, "incidental-type", c.type);
  await setField(p, "incidental-count", c.count);
  if (c.risk) await setField(p, "incidental-risk", c.risk);
  await setField(p, "incidental-sizeMm", c.size);
}
const state = async (p: Page) => ({ s: await tid(p, "incidental-result").getAttribute("data-state"), code: await tid(p, "incidental-result").getAttribute("data-code") });

async function main(): Promise<number> {
  const uiJs = path.join(PLUGIN_DIR, "ui.js");
  if (!fs.existsSync(uiJs) || !fs.existsSync(path.join(PLUGIN_DIR, "plugin.json"))) {
    console.log("【未達】プラグインの ui.js / plugin.json がありません。合格ではありません。");
    return 2;
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "increc-"));
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const f of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, f), path.join(dst, f));
  const userData = path.join(work, "ud");
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (plugins: string[]) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: false, allowViewerEdit: false, pluginTools: plugins }));
  prefs([]);

  const driver = new DesktopDriver({ http: P0, scp: P0 + 1, vite: P0 + 2 }, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${userData}`] });
  let mcp: McpStdio | null = null;
  try {
    execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), path.join(work, "ct"), "--spheres", JSON.stringify([{ c: [0, 0, 0], r: 6 }]), "--n", "24", "--patient-id", "PH-INCREC"], { stdio: "ignore" });
    await driver.start();
    const base = `http://127.0.0.1:${driver.ports.http}`;
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [path.join(work, "ct")]);
    check(imp.imported === 24 && imp.failed === 0, "（前提）合成 CT を取り込めた", imp);
    const plugins = (await (await fetch(`${base}/api/plugins`)).json()) as { id: string }[];
    check(plugins.some((p) => p.id === PLUGIN_ID), "（前提）backend がプラグインを読み込んでいる", plugins.map((p) => p.id));

    const page = driver.page;
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja'); localStorage.setItem('graphy.update.skipVersion', '0.9.9')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);

    console.log("\n[1] メイン画面のメニューから開く（既定のまま）");
    await page.getByTestId("mainscreen-menu-plugins").click();
    await page.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
    await tid(page, "incidental-window").waitFor({ state: "visible", timeout: 20_000 });
    check((await state(page)).s === "empty", "何も選ばない既定では、案内だけ（推奨なし）");
    check((await tid(page, "incidental-copy").count()) === 0, "コピーのボタンは出ない");
    check(/診断機器ではありません/.test((await tid(page, "disclaimer").textContent()) ?? ""), "免責が出る");
    await page.screenshot({ path: path.join(OUT_DIR, "1-empty.png") });

    console.log("\n[2] 選択 → 推奨（期待の分類コードはこの検査に直書き）");
    const cases: [string, { type: string; count: string; size: string; risk?: string }, string][] = [
      ["充実・単発・低・5.4 mm → 経過観察不要", { type: "solid", count: "single", size: "5.4", risk: "low" }, "NO_ROUTINE"],
      ["充実・単発・低・5.5 mm → 6 mm 扱い", { type: "solid", count: "single", size: "5.5", risk: "low" }, "CT_6_12M_THEN_CONSIDER_18_24M"],
      ["充実・単発・高・8.4 mm → 6–8", { type: "solid", count: "single", size: "8.4", risk: "high" }, "CT_6_12M_THEN_18_24M"],
      ["充実・単発・高・8.5 mm → 9 mm 扱い", { type: "solid", count: "single", size: "8.5", risk: "high" }, "CT_3M_PETCT_OR_SAMPLING"],
      ["充実・多発・低・12 mm", { type: "solid", count: "multiple", size: "12", risk: "low" }, "CT_3_6M_THEN_CONSIDER_18_24M"],
      ["すりガラス・単発・10 mm", { type: "groundGlass", count: "single", size: "10" }, "GG_CT_6_12M_THEN_2Y_UNTIL_5Y"],
      ["部分充実・単発・8 mm", { type: "partSolid", count: "single", size: "8" }, "PS_CT_3_6M_THEN_ANNUAL_5Y"],
      ["亜充実・多発・4 mm", { type: "groundGlass", count: "multiple", size: "4" }, "MULTI_SUBSOLID_LT6_CT_3_6M"],
    ];
    for (const [label, c, code] of cases) {
      await fillCase(page, c);
      const s = await state(page);
      check(s.s === "recommendation" && s.code === code, label, s);
    }

    console.log("\n[3] コピー: 本物のクリップボードを読み戻して、画面の文と照合する");
    await fillCase(page, { type: "solid", count: "single", size: "7", risk: "low" });
    const shown = (await tid(page, "incidental-copy-text").textContent()) ?? "";
    await driver.app.evaluate(({ clipboard }) => clipboard.writeText("SENTINEL-BEFORE"));
    await tid(page, "incidental-copy").click();
    await tid(page, "incidental-msg").waitFor({ state: "visible" });
    await page.waitForFunction(() => document.querySelector('[data-testid="incidental-msg"]')?.getAttribute("data-ok") != null, undefined, { timeout: 10_000 });
    const clip = await driver.app.evaluate(({ clipboard }) => clipboard.readText());
    check(clip !== "SENTINEL-BEFORE" && clip === shown, "クリップボードの内容が、画面の文と完全に一致", { clip: clip.slice(0, 80) });
    check(/Radiology 2017;284:228–243/.test(clip) && /6〜12 か月後/.test(clip) && /7 mm/.test(clip), "出典・推奨・丸めた大きさを含む");
    await page.screenshot({ path: path.join(OUT_DIR, "2-recommendation.png") });

    console.log("\n[4] 負例: 対象外・入力不正・コピー失敗");
    await setField(page, "incidental-age35OrOlder", "no");
    check((await state(page)).s === "out-of-scope" && (await tid(page, "incidental-copy").count()) === 0, "35 歳未満 → 対象外で、推奨もコピーも出ない");
    await page.screenshot({ path: path.join(OUT_DIR, "3-out-of-scope.png") });
    await setField(page, "incidental-age35OrOlder", "yes");
    await setField(page, "incidental-sizeMm", "-2");
    check((await state(page)).s === "invalid", "大きさが負 → 入力不正で、推奨を出さない");
    await setField(page, "incidental-sizeMm", "7");
    await driver.app.evaluate(({ clipboard }) => clipboard.writeText("SENTINEL-AFTER"));
    await page.evaluate(`Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('denied')) }, configurable: true }); document.execCommand = () => false;`);
    await tid(page, "incidental-copy").click();
    await page.waitForFunction(() => document.querySelector('[data-testid="incidental-msg"]')?.getAttribute("data-ok") === "0", undefined, { timeout: 10_000 });
    check((await driver.app.evaluate(({ clipboard }) => clipboard.readText())) === "SENTINEL-AFTER", "コピー拒否（模擬）のとき、クリップボードは書き換わらず、失敗が画面に出る");
    check(((await tid(page, "incidental-copy-text").textContent()) ?? "").length > 20, "選択可能な文は表示されたまま");

    console.log("\n[5] 2D ビューアの解析メニューから開く");
    await openFirstSeriesInViewer(page, createStepRecorder());
    const viewer = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2000);
    await viewer.getByTestId("viewer2d-menu-analysis").click();
    await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
    await tid(viewer, "incidental-window").waitFor({ state: "visible", timeout: 20_000 });
    await fillCase(viewer, { type: "partSolid", count: "single", size: "8" });
    const s2 = await state(viewer);
    check(s2.s === "recommendation" && s2.code === "PS_CT_3_6M_THEN_ANNUAL_5Y", "2D ビューアの窓でも同じ推奨が出る", s2);
    await viewer.screenshot({ path: path.join(OUT_DIR, "4-viewer2d.png") });

    console.log("\n[6] MCP のプラグインツール");
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 100 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await driver.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "increc-check");
    await mcp.init();
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    check(!(await names()).includes(TOOL), "公開しない既定では、ツールが一覧に出ない");
    const off = await mcp.call(TOOL, {});
    check(off.isError && /unknown-tool/.test(off.text), "公開しないまま呼ぶと unknown-tool", off.text);
    const exposed = await page.evaluate((p) => (window as unknown as { graphyDesktop: { setMcp: (x: unknown) => Promise<{ ok: boolean }> } }).graphyDesktop.setMcp(p), { pluginTools: [PLUGIN_ID] });
    check(exposed.ok, "環境設定で公開できる", exposed);
    check((await names()).includes(TOOL), "公開すると一覧に出る");
    const args = { age35OrOlder: "yes", notImmunocompromised: "yes", noKnownPrimaryCancer: "yes", notScreening: "yes", type: "solid", count: "single", sizeMm: 9, risk: "low" };
    const ok = await mcp.call(TOOL, args);
    const data = ((ok.json as { data?: Record<string, unknown> } | null)?.data ?? {}) as Record<string, unknown>;
    check(!ok.isError && data.result === "recommendation" && data.code === "CT_3M_PETCT_OR_SAMPLING" && data.sizeRoundedMm === 9, "正例: 9 mm・充実・単発・低 → 3 か月後 CT など（画面の UI と同じ規則）", ok.text.slice(0, 200));
    const oos = await mcp.call(TOOL, { ...args, age35OrOlder: "no" });
    check(!oos.isError && ((oos.json as { data?: { result?: string } } | null)?.data?.result) === "out-of-scope", "負例: 35 歳未満 → out-of-scope");
    const bad = await mcp.call(TOOL, { ...args, sizeMm: 9999 });
    check(bad.isError && /bad-arg:sizeMm/.test(bad.text), "範囲外の引数は bad-arg:sizeMm", bad.text);
    check(!/PH-INCREC|PHANTOM/i.test(ok.text + oos.text + bad.text), "結果に患者情報を含まない");
  } finally {
    mcp?.close();
    await driver.stop();
    fs.rmSync(dst, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  return failures.length ? 1 : 0;
}

void main().then((c) => {
  process.exitCode = c;
});
