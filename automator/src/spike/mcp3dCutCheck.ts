/*
 * MCP の 3D の切り取り（get_3d_state・cut_3d_volume・undo_3d_cut・reset_3d_cuts）の実機検証。
 * 実際の中継（stdio）から呼び、消えたボクセル数を検査側の式と、3D 窓の表示と突き合わせる。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18490 GRAPHY_AUTOMATOR_SCP_PORT=18491 GRAPHY_AUTOMATOR_VITE_PORT=18493 \
 *          timeout 900 npx tsx src/spike/mcp3dCutCheck.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mcp-3d-cut");
const { check, summary } = createChecker();

// 160³・1 mm・中心が原点 → ボクセル中心は -79.5 〜 79.5。矩形の内側の中心の数を数える。
const CENTERS = Array.from({ length: 160 }, (_, i) => i - 79.5);
const within = (lo: number, hi: number) => CENTERS.filter((c) => c > lo && c < hi).length;
const RECT = [[-60, -30], [-10, -30], [-10, 30], [-60, 30]]; // AP に抜くので [L, S]
const EXPECTED = within(-60, -10) * 160 * within(-30, 30);

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const gen = path.join(OUT, "data");
  fs.rmSync(gen, { recursive: true, force: true });
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), gen, "--spheres", JSON.stringify([{ c: [-35, 0, 0], r: 8 }])]);
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (control: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: control }));
  prefs(false);

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  const seen: string[] = [];
  try {
    await resetDb(d.ports.http);
    await d.page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2')");
    await d.page.reload({ waitUntil: "domcontentloaded" });
    await importPaths(d.ports.http, [gen]);
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(d.page, createStepRecorder());

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "cut3d-check");
    await mcp.init();
    const call = async (tool: string, args: Record<string, unknown> = {}) => {
      const r = await mcp!.call(tool, args);
      seen.push(r.text);
      return r;
    };
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    const cut = { axis: "AP", polygon: RECT, mode: "inside" };

    console.log("\n[1] 表示操作の許可がオフ・3D 窓なし");
    const off = await names();
    check(off.includes("get_3d_state") && !off.includes("cut_3d_volume") && !off.includes("reset_3d_cuts"), "状態は出て、切り取りは出ない");
    check(/control-disabled/.test((await call("cut_3d_volume", cut)).text), "オフで呼ぶと control-disabled");
    const none = await call("get_3d_state");
    check(none.isError && /no-viewer/.test(none.text), "3D 窓が無ければ no-viewer", none.text);
    prefs(true);
    const noneCut = await call("cut_3d_volume", cut);
    check(noneCut.isError && /no-viewer/.test(noneCut.text), "3D 窓が無ければ切り取りも no-viewer", noneCut.text);

    const v3d = await d.waitForNewPage(() => d.page.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
    await v3d.getByTestId("viewer3d-vcut-panel").waitFor({ timeout: 180_000 });
    await v3d.waitForTimeout(2000);
    const panel = async () => {
      const el = v3d.getByTestId("viewer3d-vcut-count");
      return (await el.count()) ? Number(await el.getAttribute("data-voxels")) : 0;
    };
    // 画面の配列で、空気でなかった球が消えたことを見る。
    const bright = () => v3d.evaluate("(() => { const v = window.__graphyDebug.getViewer3dVolume(); let n = 0; for (const x of v.data) if (x > 0) n++; return n; })()") as Promise<number>;
    const sphere = await bright();

    console.log("\n[2] 状態");
    const st = await call("get_3d_state");
    const j = st.json as { boundsMm?: number[][]; removedVoxels?: number; mode?: string } | null;
    check(!st.isError && JSON.stringify(j?.boundsMm) === "[[-79.5,79.5],[-79.5,79.5],[-79.5,79.5]]" && j?.removedVoxels === 0, "範囲（mm）と件数 0", st.text);

    console.log("\n[3] 切る・戻す");
    const r = await call("cut_3d_volume", cut);
    await v3d.waitForTimeout(500);
    const rj = r.json as { removedVoxels?: number; cuts?: number } | null;
    check(!r.isError && rj?.removedVoxels === EXPECTED && rj.cuts === 1, `消えた数が式の値 ${EXPECTED} と一致`, r.text);
    check((await panel()) === EXPECTED, "3D 窓の表示も同じ数", await panel());
    check(sphere > 1000 && (await bright()) === 0, "球が配列から消えた", { sphere, after: await bright() });
    await v3d.screenshot({ path: path.join(OUT, "cut.png") });
    const u = await call("undo_3d_cut");
    check(!u.isError && (await panel()) === 0 && (await bright()) === sphere, "undo で戻る", u.text);
    check(/nothing-to-undo/.test((await call("undo_3d_cut")).text), "戻すものが無ければ nothing-to-undo");
    await call("cut_3d_volume", { ...cut, mode: "outside" });
    check((await panel()) === 160 ** 3 - EXPECTED, "outside は残りが消える", await panel());
    const rs = await call("reset_3d_cuts");
    check(!rs.isError && (await panel()) === 0 && (await bright()) === sphere, "reset で戻る", rs.text);

    console.log("\n[4] 不正な引数・患者情報");
    for (const bad of [{ ...cut, axis: "XY" }, { ...cut, polygon: [[0, 0], [1, 1]] }, { ...cut, polygon: [[0, 0], [1], [2, 2]] }]) {
      const b = await call("cut_3d_volume", bad);
      check(b.isError && /bad-arg/.test(b.text), `不正な引数は bad-arg`, b.text);
    }
    check((await panel()) === 0, "不正な引数では何も変わらない");
    check(!seen.some((t) => /PHANTOM|PH-SPH|1\.2\.826|Digital sphere|Spheres/.test(t)), "応答に患者の値・説明・UID が無い");
  } finally {
    mcp?.close();
    await d.stop().catch(() => {});
  }
  process.exitCode = summary() ? 1 : 0;
}

void main();
