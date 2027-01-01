/*
 * cardiac プラグイン（非公開リポジトリ graphy-next-plugin-cardiac）の石灰化スコアのうち、大動脈弁の別枠の実機検証スパイク（実 Electron）。
 * 合成 CT（cardiacAvCalciumGen.py。真値は形から直接計算）を取り込み、実アプリで走査 → 病変の割り当て → 別枠の値と目安 → 保存 →
 * 外部 AI クライアント向けの読み取りツール（MCP 経由）までを通す。1 回目は既定のまま（何も割り当てない）で見る。
 *
 * 実行（専用ポート・前景。プラグインは先に `npm run build` で ui.js を作る。desktop/mcp/run.cjs が要る）:
 *   cd automator && CARDIAC_PLUGIN_DIR=<プラグインのリポジトリ> timeout 900 npx tsx src/spike/cardiacAvCalciumCheck.ts
 * プラグインが無ければ「未達」と書いて終了コード 2（合格にはしない）。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { openViewerWith } from "./crossPointHelpers.js";
import { createChecker } from "./computeSpikeShared.js";
import { McpStdio } from "./mcpStdioClient.js";

const { check, summary } = createChecker();
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "cardiac-av-calcium-check");
const PLUGIN_ID = "cardiac-analysis";
const PLUGIN_DIR = process.env.CARDIAC_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-cardiac");
const TOOL = `plugin__${PLUGIN_ID}__cardiac_calcium_result`;

interface Truth {
  patientId: string; patientName: string; studyUid: string; seriesUid: string;
  lesions: Record<"coronary" | "valve" | "bone", { agatston: number; volumeMm3: number; peakHu: number }>;
}

const tid = (v: Page, id: string) => v.locator(`[data-testid="${id}"]`);
const textOf = async (v: Page, id: string): Promise<string> => ((await tid(v, id).count()) ? (await tid(v, id).first().innerText()) : "");
/** 文の中の、指定した位置の数（正規表現の 1 つ目の括弧）を取り出す。 */
const numAt = (s: string, re: RegExp): number => Number((s.match(re) ?? [])[1] ?? Number.NaN);
const near = (a: number, b: number, tol = 0.051) => Number.isFinite(a) && Math.abs(a - b) <= tol;

/** 病変の表を読む（id・Agatston・割り当ての選択欄の testid）。 */
async function lesionRows(v: Page): Promise<Array<{ testId: string; score: number; peak: number }>> {
  return v.evaluate(() =>
    Array.from(document.querySelectorAll('select[data-testid^="cardiac-vessel-"]')).map((s) => {
      const cells = s.closest("tr")!.children;
      return { testId: s.getAttribute("data-testid")!, score: Number(cells[2].textContent), peak: Number(cells[3].textContent) };
    }),
  );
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
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "cardiacAvCalciumGen.py"), genDir, truthPath], { stdio: "inherit" });
  const truth = JSON.parse(fs.readFileSync(truthPath, "utf8")) as Truth;
  const T = truth.lesions;

  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, n), path.join(dst, n));

  const userData = path.join(OUT_DIR, `userdata-${Date.now()}`);
  fs.mkdirSync(userData, { recursive: true });
  // 外部 AI クライアントの受け口: 有効・患者情報は出さない・プラグインのツールは未公開（後で IPC から公開する）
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
    const v = await openViewerWith(d, "AV-CALC");
    // プラグインの通知（host.notify）は本体が alert で出す。alert は操作を止めるので、先に差し替えて回数を控える。
    await v.evaluate("window.__notices = []; window.alert = function (m) { window.__notices.push(String(m)); };");
    const noticesOf = async (): Promise<string[]> => (await v.evaluate("window.__notices")) as string[];
    // Electron の窓では viewportSize() が空なので、窓の内側の大きさと拡大率を画面から読む。
    const size = (await v.evaluate("({ width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio })")) as { width: number; height: number; dpr: number };
    const shot = async (name: string) => {
      const file = path.join(OUT_DIR, name);
      await v.screenshot({ path: file });
      const b = fs.readFileSync(file);
      return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    };

    console.log("\n[1] 石灰化スコアの窓を開いて、既定のまま走査する");
    await v.getByTestId("viewer2d-menu-plugins").click();
    const item = v.getByTestId(`plugin-item-${PLUGIN_ID}`);
    await item.waitFor({ state: "visible", timeout: 10_000 });
    await item.click();
    const panel = v.locator("#graphy-cardiac-panel");
    await panel.waitFor({ state: "visible", timeout: 15_000 });
    await panel.getByRole("button", { name: /開く|Open/ }).first().click();
    const ca = v.locator("#graphy-cardiac-calcium");
    await ca.waitFor({ state: "visible", timeout: 15_000 });
    await v.waitForTimeout(3000);
    const before = await ca.innerText();
    check(/造影剤の記載なし/.test(before), "造影判定は「記載なし（非造影として扱う）」", (before.match(/造影判定: .*/) ?? [""])[0]);
    const run = tid(v, "cardiac-run");
    check(await run.isEnabled(), "既定のまま［解析を実行］が押せる");
    await run.click();
    await tid(v, "cardiac-total").waitFor({ state: "visible", timeout: 60_000 });
    const rows0 = await lesionRows(v);
    check(rows0.length === 3, "候補の病変が 3 個", rows0);
    for (const [name, t] of Object.entries(T)) {
      check(rows0.some((r) => near(r.score, t.agatston) && near(r.peak, t.peakHu, 0.5)), `${name} 役の病変の Agatston が真値 ${t.agatston}（最大 ${t.peakHu} HU）`, rows0);
    }
    check(near(numAt(await textOf(v, "cardiac-total"), /: (\d+\.\d) \(/), 0), "何も割り当てていない間、冠動脈の合計は 0.0", await textOf(v, "cardiac-total"));
    check((await tid(v, "cardiac-av").count()) === 1 && (await tid(v, "cardiac-av-none").count()) === 1, "大動脈弁の枠は「割り当てた病変はありません」");
    check((await tid(v, "cardiac-av-score").count()) === 0 && (await tid(v, "cardiac-av-band").count()) === 0, "割り当てが無い間、大動脈弁のスコアも目安も出ない");
    const s1 = await shot("1-default.png");

    console.log("\n[2] 外部 AI 向けのツール: 公開前と、保存前");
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
    const tools = ((await mcp.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    check(tools.includes(TOOL), "ツールの一覧に出る", tools.filter((n) => n.startsWith("plugin__")));
    const empty = await mcp.call(TOOL, {});
    const emptyData = (empty.json as { data?: { ok?: boolean; found?: boolean } } | null)?.data;
    check(!empty.isError && emptyData?.ok === true && emptyData?.found === false, "保存の前は found:false（値を作らない）", empty.text);

    console.log("\n[3] 病変を割り当てる（弁役 → 大動脈弁、冠動脈役 → LAD、骨役はそのまま）");
    const pick = async (score: number, value: string) => {
      const row = (await lesionRows(v)).find((r) => near(r.score, score));
      if (!row) throw new Error(`病変の行が無い: ${score}`);
      await tid(v, row.testId).selectOption(value);
      await v.waitForTimeout(300);
    };
    await pick(T.valve.agatston, "AV");
    await pick(T.coronary.agatston, "LAD");
    const total = await textOf(v, "cardiac-total");
    check(near(numAt(total, /: (\d+\.\d) \(/), T.coronary.agatston), `冠動脈の合計は ${T.coronary.agatston}（弁役 ${T.valve.agatston}・骨役 ${T.bone.agatston} は入らない）`, total);
    const avScore = await textOf(v, "cardiac-av-score");
    check(near(numAt(avScore, /^(\d+\.\d) AU/), T.valve.agatston), `大動脈弁の枠のスコアは真値 ${T.valve.agatston} AU`, avScore);
    check(numAt(avScore, /病変 (\d+) 個/) === 1, "大動脈弁の病変は 1 個", avScore);
    check(near(numAt(avScore, /体積 (\d+\.\d) mm³/), T.valve.volumeMm3), `大動脈弁の体積は真値 ${T.valve.volumeMm3} mm³`, avScore);
    const all = await ca.innerText();
    check(numAt(all, /未分類: (\d+) 病変/) === 1 && near(numAt(all, /未分類: \d+ 病変・スコア (\d+\.\d)/), T.bone.agatston), `未分類は 1 病変・スコア ${T.bone.agatston}（どの合計にも入らない）`, (all.match(/未分類: .*/) ?? [""])[0]);
    const unset = await textOf(v, "cardiac-av-band");
    check(/性別を選ぶと/.test(unset) && !/8\.2\.1/.test(await textOf(v, "cardiac-av")), "性別が未選択の間、目安と出典は出ない", unset);

    console.log("\n[4] 性別を選ぶと目安が出る");
    await tid(v, "cardiac-av-sex").selectOption("male");
    await v.waitForTimeout(300);
    const male = await textOf(v, "cardiac-av-band");
    check(/目安: どちらとも言えない/.test(male) && /1600 未満/.test(male) && /2000 を超える/.test(male), "男性・1600 AU → 「どちらとも言えない」（1600 未満に当たらない）", male);
    check(/2025 ESC\/EACTS/.test(await textOf(v, "cardiac-av")) && /診断ではありません/.test(await textOf(v, "cardiac-av")), "出典と「診断ではありません」が出る");
    const s2 = await shot("2-av-male.png");
    await tid(v, "cardiac-av-sex").selectOption("female");
    await v.waitForTimeout(300);
    const female = await textOf(v, "cardiac-av-band");
    check(/目安: 重症の大動脈弁狭窄を示す値/.test(female) && /800 未満/.test(female) && /1200 を超える/.test(female), "女性・1600 AU → 「重症の大動脈弁狭窄を示す値」", female);
    check(near(numAt(await textOf(v, "cardiac-total"), /: (\d+\.\d) \(/), T.coronary.agatston), "性別を変えても冠動脈の合計は変わらない");
    const s3 = await shot("3-av-female.png");

    console.log("\n[5] 保存して、外部 AI 向けのツールで読む");
    await ca.getByRole("button", { name: "記録を保存" }).click();
    await v.waitForTimeout(1500);
    const status = v.locator('[data-testid="calcium-status"]');
    const statusText = (await status.count()) ? (await status.innerText()).trim() : "";
    check(/保存/.test(statusText) && (await status.getAttribute("data-kind")) === "ok", "保存の結果が、窓の中の状態の行に出る", statusText);
    const s4 = await shot("4-saved-status.png");
    const notices = await noticesOf();
    check(notices.length === 0, "操作を止めるダイアログは 1 回も出ていない", notices);
    const got = await mcp.call(TOOL, {});
    check(!got.isError, "ツールが通る", got.text);
    const wrap = got.json as { untrusted?: boolean; source?: string; data?: Record<string, any> } | null;
    check(wrap?.untrusted === true && wrap?.source === `plugin:${PLUGIN_ID}`, "結果に untrusted と source が付く", { untrusted: wrap?.untrusted, source: wrap?.source });
    const data = wrap?.data ?? {};
    check(data.found === true && data.savedCount === 1, "保存した記録が 1 件見つかる", { found: data.found, savedCount: data.savedCount });
    check(near(data.coronary?.totalAgatston, T.coronary.agatston) && data.coronary?.category === "11-100" && near(data.coronary?.lad, T.coronary.agatston), "冠動脈の値が画面と同じ", data.coronary);
    check(near(data.aorticValve?.agatston, T.valve.agatston) && data.aorticValve?.lesionCount === 1 && data.aorticValve?.sex === "female" && data.aorticValve?.band === "severe-indicated", "大動脈弁の値・性別・区分が画面と同じ", data.aorticValve);
    const secrets = [truth.patientId, truth.patientName, truth.studyUid, truth.seriesUid];
    check(secrets.every((s) => s.length >= 3 && !got.text.includes(s)), "結果に患者 ID・氏名・UID が 0 件", { kinds: secrets.length });
    const audit = fs.existsSync(path.join(userData, "mcp-audit.jsonl")) ? fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8") : "";
    check(audit.includes("cardiac_calcium_result") && secrets.every((s) => !audit.includes(s) && !mcp!.stderr.includes(s)), "監査ログにツール名が残り、患者の値は 0 件");

    console.log("\n[6] 画像の大きさ");
    check(size.dpr === 1 && [s1, s2, s3, s4].every((s) => s.w === size.width && s.h === size.height), `撮影した画像は 4 枚とも窓と同じ大きさ（${size.width}×${size.height}、拡大率 ${size.dpr}）`, [s1, s2, s3]);
    await v.close();
  } finally {
    mcp?.close();
    await d.stop().catch(() => undefined);
  }
  process.exit(summary() > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
