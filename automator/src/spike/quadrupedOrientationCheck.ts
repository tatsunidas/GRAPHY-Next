/*
 * 四足動物の方位表記の実機検証スパイク。
 *
 * 実行（専用ポート・前景）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18290 GRAPHY_AUTOMATOR_SCP_PORT=18291 GRAPHY_AUTOMATOR_VITE_PORT=18293 \
 *     timeout 900 npx tsx src/spike/quadrupedOrientationCheck.ts
 *
 * 検査用データは `quadrupedGen.py` が毎回 UID を新しく作る（同じ幾何の CT を 2 本: QUADRUPED タグ付き／タグ無し）。
 * 期待値は画像のタグや実装の表ではなく、**独立に**計算する: 軸位（IOP=[1,0,0,0,1,0]）の初期表示は
 * 左＝患者の右（人の語 R）・右＝L・上＝A・下＝P。四足の語は DICOM の対応（R→RT・L→LE・A→V・P→D）を、
 * 回転（時計回り 90°）・左右反転・上下反転の操作を数えて辺ごとに追う。
 *   1. QZ-QUAD（設定 auto）: 8 通り（回転 4 × 左右反転の有無）で 4 辺の文字が期待値と一致。「四足表記」の印が出る。
 *   2. QZ-NOTAG（設定 auto）: 人の語・印は出ない（負例）。
 *   3. 設定「人の語」で QZ-QUAD を開き直す→人の語・印なし／設定「四足」で QZ-NOTAG→四足の語・印あり。
 *   4. MPR（QZ-QUAD）: 3 面の文字が四足の語（軸位の 4 辺は 1 と同じ）。
 *   5. 3D（QZ-QUAD）: キューブの面をスクリーンショットで撮る（目視）。
 *   6. 断面（冠状）に切り替えても四足の語（上＝CR・下＝CD）。
 *   7. MCP get_viewer_state の orientationScheme が画面と一致。
 *
 * 前提: backend jar（今のビルド）・frontend の依存・desktop の electron・desktop/mcp/run.cjs（npm run build:mcp）・python3 + pydicom。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "quadruped-orientation-check");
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

type Edge = "top" | "bottom" | "left" | "right";
type Marks = Record<Edge, string>;
const HUMAN0: Marks = { top: "A", bottom: "P", left: "R", right: "L" };
const QUAD_OF: Record<string, string> = { A: "V", P: "D", R: "RT", L: "LE" }; // DICOM PS3.3 C.7.6.1.1.1（体幹）

// 画面の操作（辺の入れ替え）。時計回り 90°: 旧 left→top, 旧 top→right, 旧 right→bottom, 旧 bottom→left。
const rotate = (m: Marks): Marks => ({ top: m.left, right: m.top, bottom: m.right, left: m.bottom });
const flipH = (m: Marks): Marks => ({ ...m, left: m.right, right: m.left });
const toQuad = (m: Marks): Marks => ({ top: QUAD_OF[m.top], bottom: QUAD_OF[m.bottom], left: QUAD_OF[m.left], right: QUAD_OF[m.right] });
const eq = (a: Marks, b: Marks) => a.top === b.top && a.bottom === b.bottom && a.left === b.left && a.right === b.right;

async function marks(p: Page, prefix = "orientation-marker"): Promise<Marks> {
  const t = async (e: Edge) => ((await p.getByTestId(`${prefix}-${e}`).first().innerText().catch(() => "")) ?? "").trim();
  return { top: await t("top"), bottom: await t("bottom"), left: await t("left"), right: await t("right") };
}
const badge = async (p: Page) => (await p.getByTestId("orientation-scheme-badge").count()) > 0;

async function setSetting(port: number, v: "auto" | "biped" | "quadruped"): Promise<void> {
  const r = await fetch(`http://127.0.0.1:${port}/api/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ "viewer.anatomicalOrientation": v }) });
  if (!r.ok) throw new Error(`設定の保存に失敗: ${r.status}`);
}

async function selectSeries(main: Page, desc: string): Promise<void> {
  const row = main.locator('[data-testid^="series-row-"]').filter({ hasText: desc }).first();
  await row.waitFor({ state: "visible", timeout: 20_000 });
  await row.click();
}
async function open2d(d: DesktopDriver, desc: string): Promise<Page> {
  await selectSeries(d.page, desc);
  const v = await d.waitForNewPage(() => d.page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
  await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
  await v.getByTestId("orientation-marker-top").waitFor({ state: "visible", timeout: 30_000 });
  // 既定の先頭スライスは空（背景のみ）。塊のある中央のスライスへ送ってから撮る・検査する。
  await v.getByTestId("dim-slider-z").fill("8").catch(() => {});
  await v.waitForTimeout(1500);
  return v;
}
async function shot(p: Page, name: string): Promise<void> {
  const f = path.join(OUT_DIR, name);
  await p.screenshot({ path: f });
  const sz = await p.evaluate(`({w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio})`) as { w: number; h: number; dpr: number };
  check(sz.dpr === 1 && sz.w > 400 && sz.w < 3000, `撮影の画面サイズが想定内（${sz.w}x${sz.h}, 倍率 ${sz.dpr}）: ${name}`);
}

async function sweep(v: Page, human: boolean, tag: string): Promise<void> {
  let exp: Marks = { ...HUMAN0 };
  for (const fl of [false, true]) {
    if (fl) {
      await v.getByTestId("toolbar-flip-h").click();
      exp = flipH(exp);
    }
    for (let r = 0; r < 4; r++) {
      await v.waitForTimeout(500);
      const got = await marks(v);
      const want = human ? exp : toQuad(exp);
      check(eq(got, want), `${tag}: 反転${fl ? "あり" : "なし"}・回転 ${r * 90}° の 4 辺`, { got, want });
      await v.getByTestId("toolbar-rotate").click();
      exp = rotate(exp);
    }
  }
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const userData = path.join(OUT_DIR, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: true }));
  const genDir = path.join(OUT_DIR, "data");
  fs.rmSync(genDir, { recursive: true, force: true });
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "quadrupedGen.py"), genDir], { stdio: "inherit" });

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  try {
    await resetDb(d.ports.http);
    const imp = await importPaths(d.ports.http, [genDir]);
    check(imp.imported === 32 && imp.failed === 0, "（前提）合成 CT 32 枚（2 シリーズ）を取り込めた", imp);
    const main = d.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await selectFirstStudy(main, createStepRecorder());

    console.log("\n[1] QZ-QUAD（auto）: 回転・反転 8 通り");
    let v = await open2d(d, "QZ-QUAD");
    check(await badge(v), "「四足表記」の印が出る");
    await shot(v, "quad-initial.png");
    await sweep(v, false, "QZ-QUAD");

    console.log("\n[6] 断面（冠状）でも四足の語");
    if (!(await v.getByTestId("reformat-row").isVisible().catch(() => false))) {
      await v.getByTestId("series-controls-toggle").click().catch(() => {});
      await v.waitForTimeout(400);
    }
    if (await v.getByTestId("reformat-coronal").isEnabled().catch(() => false)) {
      await v.getByTestId("reformat-coronal").click();
      await v.getByTestId("reformat-badge").waitFor({ state: "visible", timeout: 60_000 });
      await v.waitForTimeout(1200);
      const mc = await marks(v);
      // 冠状は行＝+x（L）・列＝−z（F）。画面の右＝LE。上＝H→CR、下＝F→CD（回転・反転は 8 通りの最後で元に戻っている）。
      check(mc.right === "LE" && mc.left === "RT" && mc.top === "CR" && mc.bottom === "CD", "冠状: 右=LE・左=RT・上=CR・下=CD", mc);
      await shot(v, "quad-coronal.png");
      await v.getByTestId("reformat-native").click();
    } else {
      check(false, "冠状ボタンが押せない（断面の前提）");
    }

    console.log("\n[7] MCP get_viewer_state");
    mcp = McpStdio.fromRepo(path.join(userData, "mcp-endpoint.json"), "quad-check");
    await mcp.init();
    const st = (await mcp.call("get_viewer_state")).json as { tiles: Record<string, unknown>[] };
    check(st.tiles?.[0]?.orientationScheme === "quadruped", "get_viewer_state: orientationScheme=quadruped（画面の印と一致）", st.tiles?.[0]);
    await v.close();

    console.log("\n[2] QZ-NOTAG（auto）: 人の語（負例）");
    v = await open2d(d, "QZ-NOTAG");
    check(!(await badge(v)), "印が出ない");
    await sweep(v, true, "QZ-NOTAG");
    const st2 = (await mcp.call("get_viewer_state")).json as { tiles: Record<string, unknown>[] };
    check(st2.tiles?.[0]?.orientationScheme === "biped", "get_viewer_state: orientationScheme=biped", st2.tiles?.[0]);
    await shot(v, "notag-initial.png");
    await v.close();

    console.log("\n[3] 設定の強制");
    await setSetting(d.ports.http, "biped");
    v = await open2d(d, "QZ-QUAD");
    check(eq(await marks(v), HUMAN0) && !(await badge(v)), "「人の語」を選ぶと、QUADRUPED の検査でも人の語・印なし", await marks(v));
    await v.close();
    await setSetting(d.ports.http, "quadruped");
    v = await open2d(d, "QZ-NOTAG");
    check(eq(await marks(v), toQuad(HUMAN0)) && (await badge(v)), "「四足」を選ぶと、タグ無しでも四足の語・印あり", await marks(v));
    await shot(v, "notag-forced-quad.png");
    await v.close();
    await setSetting(d.ports.http, "auto");

    console.log("\n[4] MPR（QZ-QUAD）");
    await selectSeries(main, "QZ-QUAD");
    const mpr = await d.waitForNewPage(() => main.locator('button[title="MPR Viewer"]').click(), (url) => url.includes("mpr"));
    mpr.on("dialog", (dlg) => void dlg.accept().catch(() => {}));
    await mpr.getByTestId("mpr-viewport").first().waitFor({ state: "visible", timeout: 60_000 });
    await mpr.getByTestId("mpr-marker-top").first().waitFor({ state: "visible", timeout: 60_000 });
    await mpr.waitForTimeout(2500);
    const ax = await marks(mpr, "mpr-marker");
    check(eq(ax, toQuad(HUMAN0)), "MPR 軸位の 4 辺が四足の語", ax);
    const all = await mpr.locator('[data-testid^="mpr-marker-"]').allInnerTexts();
    check(all.length === 12 && all.every((t) => !/^(R|L|A|P|H|F)+$/.test(t.trim())), "MPR 3 面の 12 辺のどれも、人の語（R/L/A/P/H/F だけの文字）ではない", all);
    check(await badge(mpr), "MPR に「四足表記」の印が出る");
    await shot(mpr, "quad-mpr.png");
    await mpr.close();

    console.log("\n[5] 3D（QZ-QUAD）: キューブの面（目視用の撮影）");
    await selectSeries(main, "QZ-QUAD");
    const v3 = await d.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (url) => url.includes("viewer3d"));
    v3.on("dialog", (dlg) => void dlg.accept().catch(() => {}));
    await v3.locator('[data-testid="viewer3d-mode-slab"]').waitFor({ timeout: 90_000 });
    await v3.waitForTimeout(6000);
    await shot(v3, "quad-3d.png");
    await v3.close();
  } finally {
    mcp?.close?.();
    await d.stop();
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  if (failures.length) {
    console.log(failures.map((f) => ` - ${f}`).join("\n"));
    process.exit(1);
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
