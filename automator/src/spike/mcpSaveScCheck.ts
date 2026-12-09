/*
 * MCP の SC 保存（save_view_as_sc）の実機検証。実際の中継（stdio）から呼び、アプリが開く SC 保存の窓を操作して、
 * 保存されたファイルを pydicom で読み、結果・属性・画素と突き合わせる。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19580 GRAPHY_AUTOMATOR_SCP_PORT=19581 GRAPHY_AUTOMATOR_VITE_PORT=19583 \
 *          npx tsx src/spike/mcpSaveScCheck.ts
 * 前提: backend jar、fixture ct-basic、python3（pydicom・numpy・Pillow）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mcp-save-sc");
const py = process.env.GRAPHY_TEST_PYTHON ?? "python3";
const { check, summary } = createChecker();

type Series = { seriesInstanceUid: string; seriesNumber: number | null };
type Saved = { created: boolean; series: string; seriesNumber: number; roi: boolean; text: boolean; orient: boolean; colorbar: boolean; containsPatientText: boolean; pixelSpacingWritten: boolean; seriesDescription?: string };

const READ = `
import json, sys, pydicom
ds = pydicom.dcmread(sys.argv[1])
print(json.dumps({"sop": str(ds.SOPClassUID), "desc": str(ds.SeriesDescription), "burned": str(ds.get("BurnedInAnnotation", "")), "ps": "PixelSpacing" in ds, "shape": [int(ds.Rows), int(ds.Columns)]}))
`;

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const userData = path.join(OUT, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (edit: boolean, phi: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: phi, allowAnalysis: false, allowViewerEdit: edit }));
  prefs(false, false);

  const d = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${userData}`] });
  await d.start();
  const base = `http://127.0.0.1:${d.ports.http}`;
  let mcp: McpStdio | null = null;
  try {
    await resetDb(d.ports.http);
    await importFixtureCategory(d.ports.http, "ct-basic");
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { patientName?: string; patientId?: string; studyInstanceUid: string }[];
    const studyUid = studies[0].studyInstanceUid;
    const truth = [studies[0].patientName, studies[0].patientId, studyUid].filter((v): v is string => typeof v === "string" && v.length >= 3);
    check(truth.length === 3, "漏れを調べる値（氏名・患者 ID・検査 UID）が揃っている", truth.length);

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
    const cv = (await v.getByTestId("series-viewer-root").first().locator("canvas").first().boundingBox())!;
    await v.mouse.click(cv.x + 5, cv.y + 5); // 対象タイルを選ぶ

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 300 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    // 新しい接続の確認ダイアログ（ネイティブ）は自動で許可する。SC 保存の確認は、アプリの窓の［保存］で行う。
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "save-sc-check");
    await mcp.init();
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    const outputs: string[] = [];
    const call = async (tool: string, args: Record<string, unknown> = {}) => {
      const r = await mcp!.call(tool, args);
      outputs.push(r.text);
      return r;
    };
    const listSeries = async () => (await (await fetch(`${base}/api/studies/${studyUid}/series`)).json()) as Series[];
    const dialog = v.getByTestId("save-sc-dialog");
    const ready = async () => {
      await dialog.waitFor({ state: "visible", timeout: 20_000 });
      await v.waitForFunction(() => !(document.querySelector('[data-testid="save-sc-save"]') as HTMLButtonElement).disabled, null, { timeout: 30_000 });
    };
    const readSaved = async (seriesUid: string): Promise<{ sop: string; desc: string; burned: string; ps: boolean; shape: number[] }> => {
      const inst = (await (await fetch(`${base}/api/studies/${studyUid}/series/${seriesUid}/instances`)).json()) as { sopInstanceUid: string }[];
      const res = await fetch(`${base}/api/instances/${inst[0].sopInstanceUid}/file`);
      const f = path.join(OUT, `${seriesUid}.dcm`);
      fs.writeFileSync(f, Buffer.from(await res.arrayBuffer()));
      const r = spawnSync(py, ["-I", "-c", READ, f], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
      return JSON.parse(r.stdout);
    };

    console.log("\n[1] 既定（データを変える許可がオフ）");
    check(!(await names()).includes("save_view_as_sc"), "一覧に出ない");
    const off = await call("save_view_as_sc", {});
    check(off.isError && /edit-disabled/.test(off.text), "呼ぶと edit-disabled", off.text);
    check((await dialog.count()) === 0, "窓は開かない");

    console.log("\n[2] 閉じる（declined）・busy・引数の検査");
    prefs(true, false);
    check((await names()).includes("save_view_as_sc"), "オンで一覧に出る");
    const before = await listSeries();
    const bad = await call("save_view_as_sc", { text: "no" });
    check(bad.isError && /bad-arg:text/.test(bad.text) && (await dialog.count()) === 0, "不正な引数は窓を開かずに失敗", bad.text);
    const closing = call("save_view_as_sc", { text: false, description: "MCP の記録" });
    await ready();
    check((await v.getByTestId("save-sc-requester").innerText()).includes("save-sc-check"), "依頼元のクライアント名が出る");
    check(!(await v.getByTestId("save-sc-include-text").isChecked()) && (await v.getByTestId("save-sc-include-orient").isChecked()), "text:false が初期のチェックに反映され、他は既定");
    check((await v.getByTestId("save-sc-description").inputValue()) === "MCP の記録", "説明が初期値に入る");
    await v.screenshot({ path: path.join(OUT, "01-dialog.png") });
    const second = await call("save_view_as_sc", {});
    check(second.isError && /busy/.test(second.text), "窓が開いている間の呼び出しは busy", second.text);
    await v.getByTestId("save-sc-cancel").click();
    const closed = await closing;
    check(closed.isError && /declined/.test(closed.text), "［キャンセル］→ declined", closed.text);
    await v.waitForTimeout(1000);
    check((await listSeries()).length === before.length, "シリーズは増えない");

    console.log("\n[3] 保存（既定: 四隅の文字つき）");
    const making = call("save_view_as_sc", {});
    await ready();
    await v.getByTestId("save-sc-save").click();
    const made = await making;
    const m = made.json as Saved | null;
    check(!made.isError && m?.created === true && m.text === true && m.containsPatientText === true && m.roi === false, "結果が返る（四隅の文字あり・患者情報あり・ROI なし）", made.text);
    check(!!m?.series.startsWith("se_") && m.seriesDescription === undefined, "札で返り、説明は出ない（患者情報オフ）", made.text);
    const after = await listSeries();
    const added = after.filter((s) => !before.some((b) => b.seriesInstanceUid === s.seriesInstanceUid));
    check(added.length === 1, "シリーズが 1 つ増える", after.length);
    const f1 = await readSaved(added[0].seriesInstanceUid);
    check(f1.sop === "1.2.840.10008.5.1.4.1.1.7" && f1.burned === "YES", "SC で BurnedInAnnotation=YES（結果と一致）", f1);
    check(f1.ps === m?.pixelSpacingWritten && f1.ps === true, "PixelSpacing の有無が結果と一致（CT なので書く）", f1.ps);
    check(added[0].seriesNumber === m?.seriesNumber, "返ったシリーズ番号がファイルと一致", { r: m?.seriesNumber, f: added[0].seriesNumber });
    await v.waitForTimeout(500);
    if (await dialog.count()) await v.getByTestId("save-sc-cancel").click().catch(() => undefined);

    console.log("\n[4] 四隅の文字なし・患者情報をオン");
    prefs(true, true);
    const making2 = call("save_view_as_sc", { text: false, description: "文字なし" });
    await ready();
    await v.getByTestId("save-sc-save").click();
    const made2 = await making2;
    const m2 = made2.json as Saved | null;
    check(!made2.isError && m2?.text === false && m2.containsPatientText === false && m2.seriesDescription === "文字なし", "text:false → 患者情報なし。説明は患者情報オンのときだけ出る", made2.text);
    const after2 = (await listSeries()).filter((s) => !after.some((b) => b.seriesInstanceUid === s.seriesInstanceUid));
    check(after2.length === 1, "シリーズがもう 1 つ増える");
    const f2 = await readSaved(after2[0].seriesInstanceUid);
    check(f2.burned !== "YES" && f2.desc === "文字なし", "BurnedInAnnotation は YES でなく、日本語の説明が一致", f2);

    console.log("\n[5] 患者情報・説明の漏れ");
    prefs(false, false);
    const read = (f: string) => (fs.existsSync(path.join(userData, f)) ? fs.readFileSync(path.join(userData, f), "utf8") : "");
    const audit = read("mcp-audit.jsonl");
    check(/save_view_as_sc/.test(audit), "監査に呼び出しが残る");
    check(!audit.includes("文字なし") && !audit.includes("MCP の記録"), "監査に、外部が書いた説明は残らない");
    const offOnly = outputs.slice(0, outputs.length - 1); // 最後（患者情報オン）の応答は除く
    const all = [...offOnly.filter((o) => o !== made2.text), audit, read("assistant-journal.jsonl"), mcp.stderr].join("\n");
    check(truth.every((t) => !all.includes(t)), "応答（患者情報オフ）・監査・履歴・stderr に氏名・ID・UID が 0 件", truth.filter((t) => all.includes(t)));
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
