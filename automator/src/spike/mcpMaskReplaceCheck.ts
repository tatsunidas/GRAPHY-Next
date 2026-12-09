/*
 * MCP の画素置換（create_masked_series）の実機検証。実際の中継（stdio）から呼び、アプリが開く画素置換の窓を操作して、
 * できたシリーズの画素を、アプリの計算を使わない式（40〜70 は元の値、他は指定値）と突き合わせる。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19570 GRAPHY_AUTOMATOR_SCP_PORT=19571 GRAPHY_AUTOMATOR_VITE_PORT=19573 \
 *          npx tsx src/spike/mcpMaskReplaceCheck.ts
 *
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

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mcp-mask-replace");
const SECRET = "SECRET-PAINT-NAME";
const VALUE = -1000;
const { check, summary } = createChecker();

type Series = { seriesInstanceUid: string };
type Made = { created: boolean; series: string; instanceCount: number; side: string; value: number; gapSlices: number; seriesDescription?: string; roiNames?: string[] };

const PIXELS = `
import glob,sys,numpy as np,pydicom
def load(d):
    out={}
    for p in glob.glob(d+"/**/*",recursive=True):
        try: ds=pydicom.dcmread(p)
        except Exception: continue
        v=ds.pixel_array.astype(float)*float(ds.get("RescaleSlope",1))+float(ds.get("RescaleIntercept",0))
        out[round(float(ds.ImagePositionPatient[2]),3)]=v
    return out
s,o,value=load(sys.argv[1]),load(sys.argv[2]),float(sys.argv[3])
assert s and set(s)==set(o), (len(s),len(o))
bad=kept=replaced=0
for z,v in s.items():
    inside=(v>=40)&(v<=70)
    bad+=int((np.abs(o[z]-np.where(inside,v,value))>0.5).sum()); kept+=int(inside.sum()); replaced+=int((~inside).sum())
print(len(s),bad,kept,replaced)
`;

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
    const studyUid = studies[0]?.studyInstanceUid ?? "";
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

    mcp = McpStdio.fromRepo(endpoint, "mask-replace-check");
    await mcp.init();
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    const outputs: string[] = [];
    const call = async (tool: string, args: Record<string, unknown> = {}) => {
      const r = await mcp!.call(tool, args);
      outputs.push(r.text);
      return r;
    };

    console.log("\n[1] 既定（データを変える許可がオフ）");
    check(!(await names()).includes("create_masked_series"), "一覧に出ない");
    const off = await call("create_masked_series", { side: "outside", value: VALUE, mask: "m1" });
    check(off.isError && /edit-disabled/.test(off.text), "呼ぶと edit-disabled", off.text);

    console.log("\n[2] 対象が無い");
    prefs(true, false);
    check((await names()).includes("create_masked_series"), "オンで一覧に出る");
    const listSeries = async () => (await (await fetch(`${base}/api/studies/${studyUid}/series`)).json()) as Series[];
    const before = await listSeries();
    check(before.length === 1, "元のシリーズは 1 つ", before.length);
    const dialog = v.getByTestId("replace-dialog");
    const none = await call("create_masked_series", { side: "outside", value: VALUE });
    check(none.isError && /no-selected-roi/.test(none.text) && (await dialog.count()) === 0, "図形 ROI を選んでいなければ no-selected-roi（窓は出ない）", none.text);
    await call("list_painted_rois");

    console.log("\n[3] 閉じる");
    const closing = call("create_masked_series", { side: "inside", value: -500, mask: "m1" });
    await dialog.waitFor({ state: "visible", timeout: 20_000 });
    await v.getByTestId("replace-run").and(v.locator(":enabled")).waitFor({ timeout: 60_000 });
    check((await v.getByTestId("replace-value").inputValue()) === "-500" && (await v.getByTestId("replace-side-inside").isChecked()), "窓の値と側が引数どおり");
    check((await v.getByTestId("replace-requester").innerText()).includes("mask-replace-check"), "依頼元のクライアント名が出る");
    const second = await call("create_masked_series", { side: "inside", value: 0, mask: "m1" });
    check(second.isError && /busy/.test(second.text), "窓が開いている間の呼び出しは busy", second.text);
    await v.getByTestId("replace-close").click();
    const closed = await closing;
    check(closed.isError && /declined/.test(closed.text), "［閉じる］→ declined", closed.text);
    await v.waitForTimeout(1500);
    check((await listSeries()).length === 1, "シリーズは増えない");

    console.log("\n[4] 作成");
    const making = call("create_masked_series", { side: "outside", value: VALUE, mask: "m1" });
    await dialog.waitFor({ state: "visible", timeout: 20_000 });
    await v.getByTestId("replace-run").and(v.locator(":enabled")).waitFor({ timeout: 60_000 });
    await v.screenshot({ path: path.join(OUT, "01-dialog.png") });
    await v.getByTestId("replace-run").click();
    const made = await making;
    const m = made.json as Made | null;
    check(!made.isError && m?.created === true && m.side === "outside" && m.value === VALUE && m.gapSlices === 0, "結果が返る", made.text);
    check(!!m?.series.startsWith("se_") && m.seriesDescription === undefined && m.roiNames === undefined, "札で返り、名前は出ない", made.text);
    const after = await listSeries();
    const newUid = after.find((s) => s.seriesInstanceUid !== before[0].seriesInstanceUid)?.seriesInstanceUid ?? "";
    check(after.length === 2 && !!newUid, "シリーズが 1 つ増える", after.length);
    const out = path.join(OUT, "made");
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    const instances = (await (await fetch(`${base}/api/studies/${studyUid}/series/${newUid}/instances`)).json()) as { sopInstanceUid: string }[];
    for (const [i, inst] of instances.entries()) {
      const res = await fetch(`${base}/api/studies/${studyUid}/series/${newUid}/instances/${inst.sopInstanceUid}/file`);
      if (!res.ok) throw new Error(`file ${res.status}`);
      fs.writeFileSync(path.join(out, `${i}.dcm`), Buffer.from(await res.arrayBuffer()));
    }
    const [count, bad, kept, replaced] = execFileSync("python3", ["-c", PIXELS, phantom, out, String(VALUE)]).toString().trim().split(" ").map(Number);
    check(m?.instanceCount === count && instances.length === count, "返った枚数が実際の枚数と一致", { reply: m?.instanceCount, count });
    check(bad === 0 && kept > 0 && replaced > 0, "画素が式と一致（不一致 0）", { bad, kept, replaced });
    await v.screenshot({ path: path.join(OUT, "02-done.png") });
    await v.getByTestId("replace-close").click();

    console.log("\n[4b] 選んでいる図形 ROI");
    const roi = await call("create_roi", { shape: "ellipse", u: 0.5, v: 0.5, radiusXmm: 20, radiusYmm: 20 });
    check(!roi.isError, "図形 ROI を 1 つ作る", roi.text);
    await v.waitForTimeout(1500);
    const box = v.locator('[data-testid="roi-row"]:not([data-kind="painted"]) [data-testid="roi-row-select"]').first();
    if (!(await box.isChecked())) await box.click();
    const picking = call("create_masked_series", { side: "outside", value: VALUE });
    await dialog.waitFor({ state: "visible", timeout: 20_000 });
    await v.getByTestId("replace-run").and(v.locator(":enabled")).waitFor({ timeout: 60_000 });
    check(!(await dialog.innerText()).includes(SECRET), "対象は図形 ROI（塗りではない）");
    await v.screenshot({ path: path.join(OUT, "03-shape.png") });
    await v.getByTestId("replace-close").click();
    check(/declined/.test((await picking).text) && (await listSeries()).length === 2, "閉じると保存しない");

    console.log("\n[5] 患者情報・塗りの名前");
    const read = (f: string) => (fs.existsSync(path.join(userData, f)) ? fs.readFileSync(path.join(userData, f), "utf8") : "");
    const audit = read("mcp-audit.jsonl");
    check(/create_masked_series/.test(audit), "監査に呼び出しが残る");
    const all = [...outputs, audit, read("assistant-journal.jsonl"), mcp.stderr].join("\n");
    check(truth.every((t) => !all.includes(t)), "応答・監査・履歴・stderr に 0 件", truth.filter((t) => all.includes(t)).length);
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
