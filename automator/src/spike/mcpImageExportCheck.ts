/*
 * MCP の画像書き出し（export_view_image）の実アプリ検査。実際の中継（stdio）から呼び、アプリが開く「画像を書き出す」窓を操作して、
 * 保存されたファイルを Python（Pillow）で読み戻し、結果・フォルダの枚数と突き合わせる。
 *  - 許可 allowDbTransfer がオフ／allowViewerEdit だけでは、tools/list に出ない（負例）。オンで出る
 *  - 窓が依頼元の名前つき（image-export-requester）で開き、AI の指定（内容・範囲・形式・四隅の文字・方位）どおり選ばれる
 *  - ［キャンセル］で declined ／窓が開いている間の 2 回目は busy ／未知の引数は unknown-arg・型違いは bad-arg で、どちらも窓を開かずに拒否
 *  - 原寸 PNG の 1 枚: 結果の width・height が読み戻した画像と一致。結果の文字にパス・ファイル名・患者名・ID が 0 件
 *    （先に患者名が画面の文字として実在すること、検出器が正例で反応することを確かめる）
 *  - DICOM（tags）の 1 枚: 結果の固定項目 11 つ・containsPatientHeader=true・dicomDisplay=tags、結果の文字に患者名・パス 0 件
 *  - 数値・シリーズ（float32 TIFF）: 結果の count が出力フォルダの枚数と一致
 *  - mcp-audit.jsonl・assistant-journal.jsonl に、出力パス・患者名が 0 件（先に記録の実在を確かめる）
 *  - 窓（依頼元の行）の撮影（GRAPHY_SHOTS_DIR、既定は .results/mcp-image-export/shots）
 * 結果は合格・失敗・未達（前提待ち＝ツールがまだ無い等）に分けて数える。未達は終了コードに入れず出力する。
 *
 * 実行（automator/ で。使う前に 18451-18453 が空いていること: ss -ltn）:
 *   GRAPHY_AUTOMATOR_HTTP_PORT=18451 GRAPHY_AUTOMATOR_SCP_PORT=18452 GRAPHY_AUTOMATOR_VITE_PORT=18453 \
 *     timeout 600 npx tsx src/spike/mcpImageExportCheck.ts
 * 前提: backend jar、fixture ct-basic、python3（Pillow・pydicom）。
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

const TOOL = "export_view_image";
const CLIENT = "image-export-mcp-check";
const OUT = path.join(AUTOMATOR_ROOT, ".results", "mcp-image-export");
const SHOTS = process.env.GRAPHY_SHOTS_DIR ?? path.join(OUT, "shots");
const py = process.env.GRAPHY_TEST_PYTHON ?? "python3";

let passed = 0;
const failures: string[] = [];
const unmet: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    failures.push(label);
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}
function notReached(label: string, why: string): void {
  unmet.push(`${label}（${why}）`);
  console.log(`  [未達] ${label} — ${why}`);
}

const PYLIB = `
import json, sys
from PIL import Image
cmd, a = sys.argv[1], json.loads(sys.argv[2])
if cmd == "info":
    im = Image.open(a["file"])
    print(json.dumps({"format": im.format, "mode": im.mode, "size": list(im.size)}))
elif cmd == "ident":
    import glob, pydicom
    for f in sorted(glob.glob(a["dir"] + "/**/*", recursive=True)):
        try:
            ds = pydicom.dcmread(f); ds.Rows
        except Exception:
            continue
        print(json.dumps({"name": str(ds.PatientName), "id": str(ds.PatientID)})); break
`;
function pyRun<T>(cmd: string, args: Record<string, unknown>): T {
  const r = spawnSync(py, ["-I", "-c", PYLIB, cmd, JSON.stringify(args)], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`python ${cmd}: ${r.stderr}`);
  return JSON.parse(r.stdout) as T;
}

const listDir = (p: string): string[] => (fs.existsSync(p) ? fs.readdirSync(p) : []);
const childDirs = (p: string): string[] => listDir(p).filter((n) => fs.statSync(path.join(p, n)).isDirectory());

function fixtureDir(): string | null {
  const cands = [process.env.GRAPHY_CT_BASIC_DIR, path.join(AUTOMATOR_ROOT, "fixtures", "ct-basic"), path.join(process.env.HOME ?? "", "graphy-workspace/GRAPHY-Next/automator/fixtures/ct-basic")];
  return cands.find((c) => c && fs.existsSync(c) && fs.readdirSync(c).some((f) => f.endsWith(".dcm"))) ?? null;
}

const RESULT_KEYS = ["saved", "format", "content", "range", "count", "width", "height", "containsPatientText", "pixelSpacingWritten", "containsPatientHeader", "dicomDisplay"].sort();
type Res = { saved: boolean; format: string; content: string; range: string; count: number; width: number; height: number; containsPatientText: boolean; pixelSpacingWritten: boolean; containsPatientHeader: boolean; dicomDisplay: "tags" | "keep" | null };

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  const dir = fixtureDir();
  if (!dir) throw new Error("fixture ct-basic が見つかりません（GRAPHY_CT_BASIC_DIR で指定）");
  const ident = pyRun<{ name: string; id: string }>("ident", { dir });
  const needles = [...new Set([ident.name.split("^")[0], ident.id, "HCC_001"].filter((s) => s.length >= 6))]; // 短い語は圧縮画素に偶然出る
  const userData = path.join(OUT, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (o: { transfer: boolean; edit: boolean }) =>
    fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerEdit: o.edit, allowDbTransfer: o.transfer }));
  prefs({ transfer: false, edit: false });

  const d = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  try {
    await resetDb(d.ports.http);
    await importFixtureCategory(d.ports.http, "ct-basic");
    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await mainPage.waitForTimeout(2000);
    const later = mainPage.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await openFirstSeriesInViewer(mainPage, createStepRecorder());
    const v = await d.waitForNewPage(() => mainPage.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(4000);
    const cv = (await v.getByTestId("series-viewer-root").first().locator("canvas").first().boundingBox())!;
    await v.mouse.click(cv.x + 5, cv.y + 5); // 対象タイルを選ぶ

    const pageText = await v.locator("body").innerText();
    check(needles.some((n) => pageText.includes(n)), "患者名・ID が画面の文字として実在する（秘匿の検査の前提）", needles);
    const leaks = (s: string) => needles.filter((n) => s.includes(n));
    check(leaks(`x ${needles[0]} y`).length === 1 && leaks("無関係な文字列").length === 0, "漏れの検出器: 患者名を足した文字列は検出し、無関係な文字列は検出しない");

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 300 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, CLIENT);
    await mcp.init();
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    const outputs: string[] = [];
    const call = async (args: Record<string, unknown> = {}) => {
      const r = await mcp!.call(TOOL, args);
      outputs.push(r.text);
      return r;
    };
    const dlg = (id: string) => v.getByTestId(`image-export-${id}`);
    const ready = async () => {
      await dlg("dialog").waitFor({ state: "visible", timeout: 20_000 });
      await v.waitForFunction(() => {
        const img = document.querySelector('[data-testid="image-export-preview"]') as HTMLImageElement | null;
        return !!img && img.src.startsWith("data:") && img.src.length > 200;
      }, null, { timeout: 20_000 }).catch(() => undefined);
      await v.waitForTimeout(400);
    };
    const pinSave = (file: string) => d.app.evaluate(({ dialog }, p) => {
      (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: p });
    }, file);
    const pinFolder = (parent: string) => d.app.evaluate(({ dialog }, p) => {
      (dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
    }, parent);

    console.log("\n[1] 許可の既定（allowDbTransfer オフ）と、allowViewerEdit だけの負例");
    check(!(await names()).includes(TOOL), "オフでは tools/list に出ない");
    prefs({ transfer: false, edit: true });
    check(!(await names()).includes(TOOL), "allowViewerEdit だけでも出ない（負例）");
    prefs({ transfer: true, edit: false });
    const nm1 = await names();
    const on = nm1.includes(TOOL);
    check(on, "allowDbTransfer をオンにすると出る", nm1);
    if (!on) {
      notReached("[2]〜[5] の実アプリ検査", `${TOOL} がまだ一覧に出ない（desktop・renderer の実装待ち）`);
      return;
    }

    console.log("\n[2] 引数の検査・依頼元・AI の指定・declined・busy");
    const bad = await call({ quality: 50 });
    check(bad.isError && /unknown-arg:quality/.test(bad.text) && (await dlg("dialog").count()) === 0, "品質など受けない引数は窓を開かずに unknown-arg", bad.text);
    const badType = await call({ text: "no" });
    check(badType.isError && /bad-arg:text/.test(badType.text) && (await dlg("dialog").count()) === 0, "型違いも窓を開かずに bad-arg", badType.text);
    const declining = call({ content: "pixels", range: "series", format: "tiff", text: false, orient: false });
    await ready();
    check((await dlg("requester").innerText()).includes(CLIENT), "依頼元のクライアント名が出る（image-export-requester）");
    // 窓に「内容」の欄は無い。AI の content=pixels は、要素をすべて外した初期値（＝原寸）に写る。
    check(!(await dlg("opt-roi").isChecked()) && !(await dlg("opt-text").isChecked()) && !(await dlg("opt-orient").isChecked()) && !(await dlg("opt-colorbar").isChecked()) && (await dlg("content-pixels").count()) === 0, "content=pixels は、要素がすべて外れた初期値（原寸）に写る。「内容」の欄は無い");
    check(await dlg("range-series").isChecked(), "範囲: シリーズ全体が選ばれている");
    check(await dlg("format-tiff").isChecked(), "形式: TIFF が選ばれている");
    check(!(await dlg("opt-text").isChecked()) && !(await dlg("opt-orient").isChecked()), "四隅の文字・方位が AI の指定どおりオフ");
    await v.screenshot({ path: path.join(SHOTS, "01-requester-dialog.png") });
    const second = await call({});
    check(second.isError && /busy/.test(second.text), "窓が開いている間の 2 回目は busy", second.text);
    await dlg("cancel").click();
    const declined = await declining;
    check(declined.isError && /declined/.test(declined.text), "［キャンセル］で declined", declined.text);
    await dlg("dialog").waitFor({ state: "detached", timeout: 10_000 }).catch(() => undefined);
    check((await dlg("dialog").count()) === 0, "窓が閉じる");

    console.log("\n[3] 原寸 PNG の 1 枚を保存");
    const file1 = path.join(OUT, "single-secret-out.png");
    const one = call({ content: "pixels", range: "current", format: "png", text: false, orient: false });
    await ready();
    await pinSave(file1);
    await dlg("save").click();
    const r1 = await one;
    await dlg("dialog").waitFor({ state: "detached", timeout: 30_000 }).catch(() => undefined);
    let last = -1;
    for (let i = 0; i < 40; i++) {
      const s = fs.existsSync(file1) ? fs.statSync(file1).size : 0;
      if (s > 0 && s === last) break;
      last = s;
      await new Promise((r) => setTimeout(r, 250));
    }
    const j1 = r1.json as Res | null;
    check(!r1.isError && j1?.saved === true && j1.format === "png" && j1.content === "pixels" && j1.range === "current" && j1.count === 1, "結果が返る（saved・png・原寸・1 枚・count=1）", r1.text);
    check(!!j1 && JSON.stringify(Object.keys(j1).sort()) === JSON.stringify(RESULT_KEYS), "結果の項目は固定の 11 つだけ", j1 && Object.keys(j1));
    check(fs.existsSync(file1), "指定の場所にファイルができる");
    if (fs.existsSync(file1) && j1) {
      const info = pyRun<{ size: number[]; format: string }>("info", { file: file1 });
      check(info.format === "PNG" && info.size[0] === j1.width && info.size[1] === j1.height, "結果の width・height が読み戻した画像と一致", { result: [j1.width, j1.height], file: info.size });
      check(j1.containsPatientText === false && j1.pixelSpacingWritten === false, "text:false → containsPatientText=false、PNG は pixelSpacingWritten=false", j1);
      check(j1.containsPatientHeader === false && j1.dicomDisplay === null, "PNG は containsPatientHeader=false・dicomDisplay=null", j1);
    }
    const hit1 = leaks(r1.text);
    check(hit1.length === 0 && !r1.text.includes(OUT) && !r1.text.includes("single-secret-out"), "結果の文字にパス・ファイル名・患者名・ID が 0 件", hit1);

    console.log("\n[4] 数値・シリーズ（float32 TIFF）を保存。count ＝ フォルダの枚数");
    const parent = path.join(OUT, "series-out");
    fs.mkdirSync(parent, { recursive: true });
    const many = call({ content: "values", range: "series", format: "tiff" });
    await ready();
    check(await dlg("format-tiff32").isChecked(), "content=values・format=tiff は、形式「TIFF 32 bit（校正値）」に写る");
    await pinFolder(parent);
    await v.screenshot({ path: path.join(SHOTS, "02-series-dialog.png") });
    await dlg("save").click();
    const r2 = await many;
    await dlg("dialog").waitFor({ state: "detached", timeout: 120_000 }).catch(() => undefined);
    const j2 = r2.json as Res | null;
    check(!r2.isError && j2?.saved === true && j2.range === "series" && j2.content === "values" && j2.format === "tiff", "結果が返る（数値・シリーズ・tiff）", r2.text);
    const kids = childDirs(parent);
    check(kids.length === 1, "出力先の下に子フォルダが 1 つできる", kids);
    if (kids.length === 1 && j2) {
      let n = -1;
      for (let i = 0; i < 80; i++) {
        const c = listDir(path.join(parent, kids[0])).length;
        if (c > 0 && c === n) break;
        n = c;
        await new Promise((r) => setTimeout(r, 250));
      }
      const files = listDir(path.join(parent, kids[0]));
      check(j2.count > 1 && files.length === j2.count, "count がフォルダの枚数と一致", { count: j2.count, files: files.length });
      if (files.length > 0) {
        const info = pyRun<{ size: number[]; mode: string }>("info", { file: path.join(parent, kids[0], files.sort()[0]) });
        check(info.size[0] === j2.width && info.size[1] === j2.height && info.mode === "F", "width・height が 1 枚目と一致、float32", { result: [j2.width, j2.height], file: info.size, mode: info.mode });
      }
    }
    check(leaks(r2.text).length === 0 && !r2.text.includes(OUT) && !(kids[0] && r2.text.includes(kids[0])), "シリーズの結果にもパス・フォルダ名・患者名・ID が 0 件", leaks(r2.text));

    console.log("\n[4b] DICOM（tags）の 1 枚を保存。containsPatientHeader=true・dicomDisplay=tags。結果の文字に患者名・パスが 0 件");
    const fileD = path.join(OUT, "single-secret-out.dcm");
    const oneD = call({ range: "current", format: "dicom", dicomDisplay: "tags" });
    await ready();
    check(await dlg("format-dicom").isChecked().catch(() => false), "形式: DICOM が選ばれている（image-export-format-dicom）");
    await v.screenshot({ path: path.join(SHOTS, "03-dicom-dialog.png") });
    await pinSave(fileD);
    await dlg("save").click();
    const rD = await oneD;
    await dlg("dialog").waitFor({ state: "detached", timeout: 30_000 }).catch(() => undefined);
    let lastD = -1;
    for (let i = 0; i < 40; i++) {
      const s = fs.existsSync(fileD) ? fs.statSync(fileD).size : 0;
      if (s > 0 && s === lastD) break;
      lastD = s;
      await new Promise((r) => setTimeout(r, 250));
    }
    const jD = rD.json as Res | null;
    check(!rD.isError && jD?.saved === true && jD.format === "dicom" && jD.range === "current" && jD.count === 1, "結果が返る（saved・dicom・1 枚・count=1）", rD.text);
    check(!!jD && JSON.stringify(Object.keys(jD).sort()) === JSON.stringify(RESULT_KEYS), "DICOM でも結果の項目は固定の 11 つだけ", jD && Object.keys(jD));
    check(jD?.containsPatientHeader === true && jD.dicomDisplay === "tags", "containsPatientHeader=true・dicomDisplay=tags", jD);
    check(fs.existsSync(fileD) && fs.readFileSync(fileD).subarray(128, 132).toString("latin1") === "DICM", "出力は DICOM（DICM 識別）");
    const hitD = leaks(rD.text);
    check(hitD.length === 0 && !rD.text.includes(OUT) && !rD.text.includes("single-secret-out"), "DICOM の結果の文字にパス・ファイル名・患者名・ID が 0 件", hitD);
    // 正例: 出力ファイル自体のバイト列には患者名が入っている（containsPatientHeader=true の根拠）
    const bytesD = fs.existsSync(fileD) ? fs.readFileSync(fileD) : Buffer.alloc(0);
    check(needles.some((n) => bytesD.includes(Buffer.from(n))), "（正例）出力のバイト列には患者名・ID がある（結果の固定項目で正直に申告している根拠）");

    console.log("\n[5] 監査・履歴に出力パス・患者名が 0 件");
    const read = (f: string) => (fs.existsSync(path.join(userData, f)) ? fs.readFileSync(path.join(userData, f), "utf8") : null);
    const audit = read("mcp-audit.jsonl");
    check(!!audit && audit.includes(TOOL), "監査に呼び出しが実在する（先に記録の存在を確認）");
    const journal = read("assistant-journal.jsonl");
    if (journal === null || journal.length === 0) notReached("履歴（assistant-journal.jsonl）の漏れ検査", "ファイルが無い／空。この操作は履歴に書かれないか、未実装");
    else check(true, "履歴（assistant-journal.jsonl）が実在する");
    const records = `${audit ?? ""}\n${journal ?? ""}`;
    check(leaks(records).length === 0 && !records.includes(OUT) && !records.includes("single-secret-out") && !records.includes("series-out"), "監査・履歴に出力パス・患者名・ID が 0 件", leaks(records));
    check(leaks(mcp.stderr).length === 0, "中継の stderr にも 0 件");
  } finally {
    mcp?.close();
    await d.stop();
  }
}

try {
  await main();
} finally {
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unmet.length}`);
  for (const u of unmet) console.log(`  未達: ${u}`);
  process.exitCode = failures.length > 0 ? 1 : 0;
}
