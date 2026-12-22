/*
 * MCP の塗り ROI の一覧と輪郭化（list_painted_rois・roi_mask_to_contour）の実機検証。実際の中継（stdio）から呼び、
 * 画面（ROI の数・塗りの表示）と突き合わせる。確認ダイアログは dialog.showMessageBox のスタブ（文面と回数を記録）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19560 GRAPHY_AUTOMATOR_SCP_PORT=19561 GRAPHY_AUTOMATOR_VITE_PORT=19563 \
 *          npx tsx src/spike/mcpMaskToContourCheck.ts
 *
 * 合成 CT は maskToContourCheck.ts と同じで、しきい値 [40, 70] を全スライスに塗ると輪郭は 58 件になる。
 * 前提: backend jar・frontend の依存・desktop の electron・desktop/mcp/run.cjs（npm run build:mcp）。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mcp-mask-to-contour");
const CONTOURS = 12 + 36 + 10;
const SECRET = "SECRET-PAINT-NAME";
const WRITE_TITLE = "外部 AI クライアントの操作の確認";
const { check, summary } = createChecker();

type Dlg = { log: { title: string; message: string; detail: string }[]; mode: string };
type Painted = { mask: string; tile: string; segment: number; slices: number; visible: boolean; label?: string };

const world = (p: Page) => p.evaluate(`window.__graphyDebug.getAnnotationWorldPoints()`) as Promise<unknown[]>;
const rows = (p: Page) => p.locator('[data-testid="roi-row"][data-kind="painted"]');
const eye = (p: Page) => rows(p).first().locator("[data-eye]").getAttribute("data-eye");

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const phantom = path.join(OUT, "phantom");
  execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "make-ct-quant-phantom.py"), phantom], { stdio: "ignore" });
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (edit: boolean, phi: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: phi, allowAnalysis: false, allowViewerEdit: edit }));
  prefs(false, false);

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  const base = `http://127.0.0.1:${d.ports.http}`;
  let mcp: McpStdio | null = null;
  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [phantom]);
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { patientName?: string; patientId?: string; studyInstanceUid: string }[];
    const truth = [studies[0]?.patientName, studies[0]?.patientId, studies[0]?.studyInstanceUid, SECRET].filter((v): v is string => typeof v === "string" && v.length >= 3);
    check(truth.length === 4, "漏れを調べる値（氏名・患者 ID・検査 UID・塗りの名前）が揃っている", truth.length);

    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await mainPage.waitForTimeout(2000);
    const later = mainPage.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await openFirstSeriesInViewer(mainPage, createStepRecorder());
    const v = await d.waitForNewPage(() => mainPage.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
    await v.waitForTimeout(4000);

    // 塗りを作って名前を付ける（画面の操作）
    const cv = (await v.getByTestId("series-viewer-root").first().locator("canvas").first().boundingBox())!;
    await v.mouse.click(cv.x + 5, cv.y + 5); // 対象タイルを選ぶ
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /^しきい値/ }).first().click();
    await v.waitForTimeout(1500);
    for (const [id, val] of [["threshold-lower", "40"], ["threshold-upper", "70"]]) {
      await v.getByTestId(id).fill(val);
      await v.getByTestId(id).press("Enter");
    }
    await v.getByTestId("threshold-scope-all").click();
    await v.waitForTimeout(4000);
    await v.getByTestId("threshold-commit").click();
    await v.waitForTimeout(2000);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ/ }).first().click();
    const nameBox = rows(v).first().locator('input:not([type="checkbox"])').first();
    await nameBox.fill(SECRET);
    await nameBox.press("Enter");
    await v.waitForTimeout(500);
    check((await rows(v).count()) === 1 && (await eye(v)) === "open" && (await world(v)).length === 0, "塗りが 1 つ表示され、輪郭は 0 件");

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
    const setDlg = (mode: string) => d.app.evaluate((_a, m) => { (globalThis as unknown as { __dlg: Dlg }).__dlg.mode = m; }, mode);
    const writeAsks = async () => (await dlg()).log.filter((x) => x.title === WRITE_TITLE);

    mcp = McpStdio.fromRepo(endpoint, "m2c-check");
    await mcp.init();
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    const outputs: string[] = [];
    const call = async (tool: string, args: Record<string, unknown> = {}) => {
      const r = await mcp!.call(tool, args);
      outputs.push(r.text);
      return r;
    };

    console.log("\n[1] 既定（データを変える許可がオフ）");
    const off = await names();
    check(off.includes("list_painted_rois") && !off.includes("roi_mask_to_contour"), "一覧は出て、輪郭化は出ない", off.filter((n) => /paint|mask/.test(n)));
    const denied = await call("roi_mask_to_contour", { mask: "m1" });
    check(denied.isError && /edit-disabled/.test(denied.text), "オフで呼ぶと edit-disabled", denied.text);

    console.log("\n[2] 一覧");
    const l1 = await call("list_painted_rois");
    const p1 = ((l1.json as { painted?: Painted[] } | null)?.painted ?? []);
    check(!l1.isError && p1.length === 1 && p1[0].mask === "m1" && p1[0].slices === 36 && p1[0].visible === true && p1[0].label === undefined, "符号・スライス数 36・表示中。名前は出ない", l1.text);

    console.log("\n[3] 拒否");
    prefs(true, false);
    check((await names()).includes("roi_mask_to_contour"), "オンで輪郭化が出る");
    await setDlg("decline");
    const dec = await call("roi_mask_to_contour", { mask: "m1" });
    const ask = await writeAsks();
    check(dec.isError && /declined/.test(dec.text), "［取り消す］→ declined", dec.text);
    check(ask.length === 1 && ask[0].detail.includes(SECRET) && ask[0].detail.includes("36 枚"), "確認に塗りの名前と枚数が出る", ask.map((x) => x.detail));
    check((await world(v)).length === 0 && (await eye(v)) === "open", "拒否したら何も変わらない");

    console.log("\n[4] 断られる呼び出し");
    await setDlg("accept");
    const unknown = await call("roi_mask_to_contour", { mask: "m9" });
    check(unknown.isError && /mask-not-found/.test(unknown.text), "知らない符号は mask-not-found", unknown.text);
    const forged = await call("roi_mask_to_contour", { mask: "m1", approved: true });
    check(forged.isError && /unknown-arg:approved/.test(forged.text), "approved の差し込みは unknown-arg", forged.text);
    check((await writeAsks()).length === 1 && (await world(v)).length === 0, "どちらも確認を出さず、何も作らない");

    console.log("\n[5] 実行");
    const run = await call("roi_mask_to_contour", { mask: "m1" });
    const c = run.json as { created?: number; slices?: number; holes?: number; failed?: number } | null;
    check(!run.isError && c?.created === CONTOURS && c?.slices === 36 && c?.holes === 0 && c?.failed === 0, `${CONTOURS} 件・36 枚・穴 0・失敗 0`, run.text);
    await v.waitForTimeout(2000);
    check((await world(v)).length === CONTOURS, "画面の ROI の数が一致する", (await world(v)).length);
    check((await eye(v)) !== "open", "元の塗りは隠れる", await eye(v));
    const l2 = ((await call("list_painted_rois")).json as { painted: Painted[] }).painted;
    check(l2[0]?.mask === "m1" && l2[0]?.visible === false, "一覧も非表示。符号は同じ", l2);
    await v.screenshot({ path: path.join(OUT, "01-contours.png") });

    console.log("\n[6] 元に戻す");
    const undo = await call("undo_viewer_action");
    check(!undo.isError, "undo_viewer_action が通る", undo.text);
    await v.waitForTimeout(1500);
    check((await world(v)).length === 0 && (await eye(v)) === "open", "輪郭は 0 件、塗りは表示に戻る", { rois: (await world(v)).length, eye: await eye(v) });
    await v.screenshot({ path: path.join(OUT, "02-undone.png") });
    const l4 = ((await call("list_painted_rois")).json as { painted: Painted[] }).painted;
    check(l4[0]?.visible === true, "一覧でも表示中に戻る", l4);

    console.log("\n[7] 患者情報・塗りの名前");
    const read = (f: string) => (fs.existsSync(path.join(userData, f)) ? fs.readFileSync(path.join(userData, f), "utf8") : "");
    const audit = read("mcp-audit.jsonl");
    check(/roi_mask_to_contour/.test(audit) && /list_painted_rois/.test(audit), "監査に呼び出しが残る");
    const all = [...outputs, audit, read("assistant-journal.jsonl"), mcp.stderr].join("\n");
    check(truth.every((t) => !all.includes(t)), "オフでは、応答・監査・履歴・stderr に 0 件", truth.filter((t) => all.includes(t)).length);
    prefs(true, true);
    const l3 = await call("list_painted_rois");
    check(l3.text.includes(SECRET), "オンでは名前が出る（検査が空振りでない）", l3.text);
  } finally {
    mcp?.close();
    await d.stop();
  }
}

try {
  await main();
} finally {
  process.exitCode = summary() ? 1 : 0;
}
