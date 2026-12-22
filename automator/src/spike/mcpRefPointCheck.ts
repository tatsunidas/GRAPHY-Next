/*
 * MCP の点の ROI（list_reference_points・go_to_reference_point）の実機検証。実際の中継（stdio）から呼び、画面と突き合わせる。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19570 GRAPHY_AUTOMATOR_SCP_PORT=19571 GRAPHY_AUTOMATOR_VITE_PORT=19573 \
 *          timeout 900 npx tsx src/spike/mcpRefPointCheck.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";
import { createChecker } from "./computeSpikeShared.js";
import { canvasBox, getZ, openViewerWith, setZ, tileByDesc } from "./crossPointHelpers.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mcp-ref-point");
const SECRET = "SECRET-POINT-NAME";
const { check, summary } = createChecker();
type Dlg = { log: { title: string; message: string }[]; mode: string };
type Pt = { point: string; x: number; y: number; z: number; label?: string };

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const gen = path.join(OUT, "data");
  fs.rmSync(gen, { recursive: true, force: true });
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "refPointGen.py"), gen, path.join(OUT, "manifest.json")]);
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (control: boolean, phi: boolean) =>
    fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: phi, allowAnalysis: false, allowViewerControl: control }));
  prefs(false, false);

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [gen]);
    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await selectFirstStudy(mainPage, createStepRecorder());
    const v = await openViewerWith(d, "RP-AX");
    const ax = await tileByDesc(v, "RP-AX");

    // スライス 12（0 始まり）に画面の操作で点を打ち、名前を付ける
    await setZ(v, ax.root, 12);
    await v.getByTestId("viewer2d-menu-roi").click();
    await v.getByRole("button", { name: /点 ROI$/ }).first().click();
    const box = await canvasBox(ax.root);
    await v.mouse.click(box.x + box.width / 2 + 30, box.y + box.height / 2 + 20);
    await v.waitForTimeout(1500);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ/ }).first().click();
    const name = v.locator('[data-testid="roi-row"] input:not([type="checkbox"])').first();
    await name.fill(SECRET);
    await name.press("Enter");
    await setZ(v, ax.root, 2);

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await d.app.evaluate(({ dialog }) => {
      const st = { log: [] as unknown[], mode: "accept" };
      (globalThis as unknown as { __dlg: unknown }).__dlg = st;
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async (...a: unknown[]) => {
        const o = (a.length > 1 ? a[1] : a[0]) as { buttons: string[]; cancelId?: number };
        st.log.push(o);
        return { response: st.mode === "accept" ? 0 : (o.cancelId ?? o.buttons.length - 1), checkboxChecked: false };
      };
    });
    const dlg = (): Promise<Dlg> => d.app.evaluate(() => (globalThis as unknown as { __dlg: Dlg }).__dlg);

    mcp = McpStdio.fromRepo(endpoint, "refpoint-check");
    await mcp.init();
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);

    console.log("\n[1] 表示操作の許可がオフ");
    const off = await names();
    check(off.includes("list_reference_points") && !off.includes("go_to_reference_point"), "一覧は出て、移動は出ない");
    const denied = await mcp.call("go_to_reference_point", { point: "p1" });
    check(denied.isError && /control-disabled/.test(denied.text), "オフで呼ぶと control-disabled", denied.text);

    console.log("\n[2] 一覧");
    const l = await mcp.call("list_reference_points");
    const pts = (l.json as { points?: Pt[] } | null)?.points ?? [];
    check(!l.isError && pts.length === 1 && pts[0].point === "p1" && Math.abs(pts[0].z - 36) < 0.01 && pts[0].label === undefined, "符号と座標（z=36）。名前は出ない", l.text);
    check(!l.text.includes(SECRET) && !/RP\d{6}|REF\^POINT/.test(l.text), "患者の値・名前が含まれない");
    check((await dlg()).log.some((x) => x.message.includes("点の ROI の一覧")), "最初の 1 回の確認が出た");

    console.log("\n[3] 移動と取り消し");
    prefs(true, false);
    check((await names()).includes("go_to_reference_point"), "オンで移動が出る");
    check((await getZ(ax.root)) === 2, "移動の前はスライス 2");
    const g = await mcp.call("go_to_reference_point", { point: "p1" });
    await v.waitForTimeout(1200);
    check(!g.isError && /"moved":1/.test(g.text) && (await getZ(ax.root)) === 12, "点のスライス 12 へ移る", { text: g.text, z: await getZ(ax.root) });
    const u = await mcp.call("undo_viewer_action");
    await v.waitForTimeout(1200);
    check(!u.isError && (await getZ(ax.root)) === 2, "取り消すとスライス 2 に戻る", { text: u.text, z: await getZ(ax.root) });
    const none = await mcp.call("go_to_reference_point", { point: "p9" });
    check(none.isError && /point-not-found/.test(none.text), "無い符号は point-not-found", none.text);

    console.log("\n[4] 患者情報オン");
    prefs(true, true);
    check((await mcp.call("list_reference_points")).text.includes(SECRET), "名前が出る");
  } finally {
    mcp?.close();
    await d.stop().catch(() => {});
  }
  process.exitCode = summary() ? 1 : 0;
}

void main();
