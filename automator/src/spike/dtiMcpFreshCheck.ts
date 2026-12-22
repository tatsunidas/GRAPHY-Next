/*
 * DTI プラグインの AI ツール（MCP）: プラグインの窓を開かずに、ツールだけで「計算 → 追跡 → 本体の 3D ビューアへ表示」が通ることと、
 * その所要時間（plugin.json の timeoutSec の根拠）を、実アプリで確かめる。合成ファントムにも、装置の DTI（1 シリーズに全ボリューム）にも使う。
 * `dtiHost3dMcpCheck.ts` は窓の結果を使い回す経路、こちらは何も無い状態から始める経路。
 *
 * 実行:  cd automator && DTI_SRC=<DICOM のフォルダ> [DTI_EXPECT=<種,線,長さの中央,長さの最大>] npx tsx src/spike/dtiMcpFreshCheck.ts
 *   DTI_EXPECT は、同じデータを窓で追跡したときの値（既定の条件）。渡さなければ、その突き合わせは未達に数える。
 *   前提: プラグインの ui.js、backend jar、desktop/mcp/run.cjs（frontend で npm run build:mcp）。
 * 患者情報を含み得るデータでは、撮った画像をリポジトリに入れない。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";

const TAG = process.env.DTI_TAG ?? "run";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "dti-mcp-fresh", TAG);
const PLUGIN_ID = "vis-tractography";
const PLUGIN_DIR = process.env.DTI_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-tractography");
const SRC = process.env.DTI_SRC;
const EXPECT = process.env.DTI_EXPECT ? process.env.DTI_EXPECT.split(",").map(Number) : null;
const P0 = Number(process.env.DTI_PORT_BASE ?? 28745);
const PORTS = { http: P0, scp: P0 + 1, vite: P0 + 2 };
const TOOL = `plugin__${PLUGIN_ID}__`;

const failures: string[] = [];
const unreached: string[] = [];
const measured: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) { passed++; console.log(`  [ok  ] ${label}`); } else { console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 500)}`}`); failures.push(label); }
}
const notReached = (label: string, why: string) => { console.log(`  [未達] ${label} — ${why}`); unreached.push(label); };
const note = (text: string) => { console.log(`  [計測] ${text}`); measured.push(text); };

type Summary = {
  lines: number; seeds: number; removed_too_short: number; length_median_mm: number | null; length_max_mm: number | null;
  stops: Record<string, number>; inputs: { b0: number; directions: number }; reused_tensor: boolean; reused_tracts: boolean; seconds: number;
  shown_lines?: number; thinned?: boolean;
};

async function main(): Promise<number> {
  if (!SRC || !fs.existsSync(SRC) || !fs.existsSync(path.join(PLUGIN_DIR, "ui.js")) || !fs.existsSync(path.join(AUTOMATOR_ROOT, "..", "desktop", "mcp", "run.cjs"))) {
    console.log("【未達】入力が足りません（DTI_SRC / プラグインの ui.js / desktop/mcp/run.cjs）。合格ではありません。");
    return 2;
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, "plugin.json"), "utf8")) as { aiTools: { name: string; timeoutSec: number }[] };
  const timeoutSec = Math.min(...manifest.aiTools.map((a) => a.timeoutSec));
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, n), path.join(dst, n));
  console.log(`  プラグインの ui.js: ${fs.statSync(path.join(PLUGIN_DIR, "ui.js")).mtime.toISOString()}`);

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "dti-fresh-ud-"));
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: true, allowViewerEdit: false, pluginTools: [] }));
  const driver = new DesktopDriver(PORTS, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  let mcp: McpStdio | null = null;
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [SRC]);
    check(imp.failed === 0 && imp.imported > 0, "（前提）取り込めた", imp);
    const base = `http://localhost:${driver.ports.http}`;
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string; patientName?: string; patientId?: string }[];
    const studyUid = studies[0].studyInstanceUid;
    const srcUid = ((await (await fetch(`${base}/api/studies/${studyUid}/series`)).json()) as { seriesInstanceUid: string }[])[0].seriesInstanceUid;
    const phi = [studies[0].patientName, studies[0].patientId, studyUid, srcUid].filter((v): v is string => typeof v === "string" && v.trim().length >= 3);

    const mainPage = driver.page;
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await mainPage.reload({ waitUntil: "domcontentloaded" });
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(mainPage, createStepRecorder());
    await mainPage.locator(`[data-testid="series-row-${srcUid}"]`).click();
    await mainPage.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await mainPage.waitForTimeout(1500);
    const viewer: Page = await driver.waitForNewPage(() => mainPage.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2500);
    viewer.on("console", (m) => { if (m.type() === "error") console.log(`  [viewer error] ${m.text().slice(0, 300)}`); });
    check((await viewer.locator(".graphy-plugin-window").count()) === 0, "（前提）プラグインの窓は開いていない");

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await driver.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    const exposed = await mainPage.evaluate((p) => (window as unknown as { graphyDesktop: { setMcp: (x: unknown) => Promise<{ ok: boolean; error?: string }> } }).graphyDesktop.setMcp(p), { pluginTools: [PLUGIN_ID] });
    check(exposed.ok, "（前提）利用者の操作として、プラグインのツールを公開した", exposed);
    mcp = McpStdio.fromRepo(endpoint, "dti-fresh-check");
    await mcp.init();
    await mcp.request("tools/list");
    const texts: string[] = [];
    const call = async (name: string, args: Record<string, unknown>) => {
      const t0 = Date.now();
      const r = await mcp!.call(`${TOOL}${name}`, args);
      texts.push(r.text);
      return { r, ms: Date.now() - t0, data: (r.json as { data?: Summary } | null)?.data };
    };

    console.log("\n[1] 何も計算していない状態から tractography_summary（条件は既定のまま）");
    const a = await call("tractography_summary", {});
    console.log(`  ${a.ms} ms: ${a.r.text.slice(0, 700)}`);
    check(!a.r.isError && !!a.data, "🔴 ツールが通る", a.r.text.slice(0, 300));
    if (!a.data) throw new Error("ツールが通らないので、続きは確かめられない");
    const s = a.data;
    note(`何も無い状態からの要約（画像の読み込み・テンソル・追跡）: ${(a.ms / 1000).toFixed(1)} 秒。plugin.json の timeoutSec は ${timeoutSec} 秒`);
    check(a.ms / 1000 < timeoutSec / 3, `所要時間が timeoutSec（${timeoutSec} 秒）の 1/3 未満（遅い機械への余裕）`, a.ms);
    check(!s.reused_tensor && !s.reused_tracts, "使い回しではなく、今回計算した", s);
    check(s.lines > 0 && s.lines + s.removed_too_short === s.seeds, "線が出て、線 + 短くて除いた本数 = 種", s);
    check(s.stops.fa + s.stops.angle + s.stops.bounds + s.stops.length === 2 * s.lines, "止まった理由の合計 = 線の本数 × 2（両端）", s.stops);
    check(s.length_median_mm !== null && s.length_max_mm !== null && s.length_max_mm >= s.length_median_mm && s.length_median_mm >= 20, "長さの中央・最大が、長さの下限（20 mm）以上で矛盾しない", s);
    check(s.inputs.b0 >= 1 && s.inputs.directions >= 6, "入力は b0 が 1 本以上・方向が 6 本以上", s.inputs);
    if (EXPECT && EXPECT.length === 4 && EXPECT.every(Number.isFinite)) {
      check(s.seeds === EXPECT[0] && s.lines === EXPECT[1] && s.length_median_mm === EXPECT[2] && s.length_max_mm === EXPECT[3],
        `🔴 種・線・長さの中央・最大が、同じデータを窓で追跡したときの値（${EXPECT.join("・")}）と一致`, [s.seeds, s.lines, s.length_median_mm, s.length_max_mm]);
    } else {
      notReached("窓で追跡したときの値との突き合わせ", "DTI_EXPECT が渡されていない");
    }

    console.log("\n[2] tractography_show_3d（3D 窓はまだ開いていない）");
    let b: Awaited<ReturnType<typeof call>> | null = null;
    const tShow = Date.now();
    const v3d = await driver.waitForNewPage(async () => { b = await call("tractography_show_3d", {}); }, (u) => u.includes("viewer3d"));
    const shown = (b as Awaited<ReturnType<typeof call>> | null)?.data;
    check(!!shown && shown.reused_tracts && shown.shown_lines !== undefined && shown.shown_lines > 0 && shown.lines === s.lines, "🔴 ツールが通り、直前の結果を出した", (b as { r: { text: string } } | null)?.r.text.slice(0, 300));
    await v3d.locator('[data-testid="viewer3d-mode-vr"]').waitFor({ timeout: 180_000 });
    await v3d.waitForFunction("window.__graphyDebug.getScene3dLines().length >= 1", null, { timeout: 180_000 });
    note(`ツールを呼んでから 3D 窓に線が出るまで ${((Date.now() - tShow) / 1000).toFixed(1)} 秒（窓の起動とボリュームの読み込みを含む）`);
    await v3d.waitForTimeout(4000);
    const st = (await v3d.evaluate("window.__graphyDebug.getScene3dLines(1)")) as { lineCount: number; pointCount: number; mapperLineCells: number; visible: boolean }[];
    check(st.length === 1 && st[0].lineCount === shown?.shown_lines && st[0].mapperLineCells === shown?.shown_lines && st[0].visible, `🔴 3D 窓の線の本数が、ツールの戻り（${shown?.shown_lines} 本）と一致`, st);
    note(`3D 窓の線: ${st[0]?.lineCount} 本・${st[0]?.pointCount} 点${shown?.thinned ? "（間引きあり）" : "（間引きなし）"}`);
    check((await v3d.getByTestId("viewer3d-mode-ortho").getAttribute("aria-pressed")) === "true", "3 断面の表示になっている");
    await v3d.screenshot({ path: path.join(OUT_DIR, "1-ortho.png") });
    // 視点を 12 回変えて、1 回あたりの時間を測る（描画が詰まっていないかの目安）。
    // 関数を渡すと tsx の補助（__name）が頁の側に無くて落ちるので、文字列で渡す。
    const perFrame = (await v3d.evaluate(`(async () => {
      const dbg = window.__graphyDebug;
      const fp = dbg.getViewer3dState().focalPoint;
      const t0 = performance.now();
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * 2 * Math.PI;
        dbg.applyViewer3dCamera({ direction: [Math.cos(a), Math.sin(a), -0.4], up: [0, 0, 1], focalPoint: fp });
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      }
      return (performance.now() - t0) / 12;
    })()`)) as number;
    note(`3D 窓で視点を変える操作: 1 回あたり ${perFrame.toFixed(0)} ms（12 回の平均。2 フレーム待ちを含む）`);
    check(perFrame < 500, "視点を変える操作が 1 回 0.5 秒未満で返る");
    await v3d.screenshot({ path: path.join(OUT_DIR, "2-ortho-rotated.png") });
    await v3d.getByTestId("viewer3d-mode-surface").click();
    await v3d.waitForTimeout(1500);
    await v3d.screenshot({ path: path.join(OUT_DIR, "3-objects.png") });

    console.log("\n[2b] 全脳の種の密度（seeds_per_voxel）");
    const dens = await call("tractography_summary", { seeds_per_voxel: 8 });
    const dd = dens.data as (Summary & { seeding?: { mode: string; seeds_per_voxel: number } }) | undefined;
    check(!!dd && !dens.r.isError, "🔴 seeds_per_voxel: 8 の呼び出しが通る", dens.r.text.slice(0, 300));
    check(!!dd && !dd.reused_tracts, "密度が違うので、追跡し直した（使い回さない）", dd);
    check(dd?.seeding?.mode === "whole" && dd.seeding.seeds_per_voxel === 8, "結果の seeding に密度 8 が出る", dd?.seeding);
    // 種 = 実際に線を出し始めた点（補間した FA が下限以上）。候補は既定の種の 8 倍で、始まった数はそれを超えない。
    check(!!dd && dd.seeds > s.seeds && dd.seeds <= 8 * s.seeds, `🔴 種が既定より増え、候補（既定の 8 倍）を超えない（${s.seeds} → ${dd?.seeds}）`, [s.seeds, dd?.seeds]);
    check(!!dd && dd.lines > s.lines, `線が増える（${s.lines} → ${dd?.lines}）`);
    note(`密度 8: 種 ${dd?.seeds}（既定 ${s.seeds}）、線 ${dd?.lines}（既定 ${s.lines}）、${(dens.ms / 1000).toFixed(1)} 秒`);
    const bad = await mcp!.call(`${TOOL}tractography_summary`, { seeds_per_voxel: 2 });
    texts.push(bad.text);
    check(bad.isError === true, "負例: seeds_per_voxel: 2（1・8・27 以外）は断られる", bad.text.slice(0, 200));

    console.log("\n[3] 患者に関わる値が外へ出ていないこと");
    check(phi.length >= 2, "（前提）検査データに、患者名・ID・UID の値がある", phi.map((v) => v.length));
    const audit = fs.existsSync(path.join(userData, "mcp-audit.jsonl")) ? fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8") : "";
    check(audit.includes("tractography_show_3d"), "（前提）監査ログに、ツールの呼び出しが記録されている", audit.length);
    const hay = [...texts, audit, mcp.stderr].join("\n");
    check(phi.every((v) => !hay.includes(v)), "🔴 ツールの結果・監査ログ・stderr に、患者名・ID・検査 UID・シリーズ UID が 0 件");
  } finally {
    mcp?.close();
    await driver.stop().catch(() => undefined);
    fs.rmSync(userData, { recursive: true, force: true });
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  for (const f of failures) console.log(` - 失敗: ${f}`);
  for (const f of unreached) console.log(` - 未達: ${f}`);
  for (const f of measured) console.log(` - 計測: ${f}`);
  console.log(`出力: ${OUT_DIR}`);
  return failures.length > 0 ? 1 : 0;
}
main().then((c) => { process.exitCode = c; }).catch((e) => { console.error(e); process.exitCode = 1; });
