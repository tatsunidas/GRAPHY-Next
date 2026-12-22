/*
 * アシスタントからの画像書き出し（export_view_image）の実アプリ検査。
 *
 * 実行（automator/ で。使う前に 18471-18473 が空いていること: ss -ltn）:
 *   GRAPHY_AUTOMATOR_HTTP_PORT=18471 GRAPHY_AUTOMATOR_SCP_PORT=18472 GRAPHY_AUTOMATOR_VITE_PORT=18473 \
 *     timeout 600 npx tsx src/spike/assistantExportImageCheck.ts
 *
 * 本物の Electron ＋ backend ＋ fixture(ct-basic) の #2dviewer 窓 ＋ loopback の偽 OpenAI 互換サーバー（モデルの代わりに決まった tool_calls を返す）。
 * 何を確かめるか:
 *   1. 書き出す窓が「AI アシスタント」名つき（image-export-requester）で開き、依頼の初期値どおり選ばれる
 *   2. 画面（アシスタント窓）から client を偽って渡しても、窓の依頼元は「AI アシスタント」のまま（main が固定）
 *   3. ［キャンセル］で declined（モデルへ返る）
 *   4. ［保存］で結果が返る: 固定 11 項目・width/height が読み戻した画像と一致・パス/ファイル名/患者名が 0 件
 *      （先に患者名が画面の文字として実在し、検出器が正例で反応することを確かめる）
 *   5. 負例: path・quality など許可語以外は窓を開かずに拒否される
 *   6. 負例: メイン窓・2D 窓からは assistantViewerCmd が forbidden
 *   7. 履歴（assistant-journal.jsonl）に出力パス・患者名が 0 件
 * 未達として残すもの: 実モデルが tools を正しく呼ぶか／Windows・macOS。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import type { Page } from "playwright";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "assistant-export-image-check");
const SHOTS = process.env.GRAPHY_SHOTS_DIR ?? path.join(OUT, "shots");
const py = process.env.GRAPHY_TEST_PYTHON ?? "python3";
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Msg { role: string; content?: unknown }
const seen: { messages: Msg[] }[] = [];
const TOOL = "export_view_image";
const SCRIPT: Record<string, { name: string; args: unknown }> = {
  EXPDECL: { name: TOOL, args: { content: "pixels", range: "series", format: "tiff", text: false, orient: false } },
  EXPSAVE: { name: TOOL, args: { content: "pixels", range: "current", format: "png", text: false, orient: false } },
  EXPDCM: { name: TOOL, args: { range: "current", format: "dicom", dicomDisplay: "tags" } },
  EXPBAD: { name: TOOL, args: { content: "pixels", path: "/tmp/evil.png" } },
  EXPQUAL: { name: TOOL, args: { format: "jpeg", quality: 5 } },
};

function startFake(port: number) {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body: { messages?: Msg[]; stream?: boolean } = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* */ }
      const messages = body.messages ?? [];
      seen.push({ messages });
      const last = messages[messages.length - 1];
      const lastUser = [...messages].reverse().find((m) => m.role === "user");
      const userText = typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content ?? "");
      const key = Object.keys(SCRIPT).find((k) => userText.includes(k));
      const wantCall = !!key && last?.role !== "tool";
      const sse = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;
      if (!body.stream) { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "OK" } }] })); return; }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (wantCall) {
        const c = SCRIPT[key!];
        const argStr = JSON.stringify(c.args);
        res.write(sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${key}`, function: { name: c.name, arguments: argStr.slice(0, 3) } }] } }] }));
        res.write(sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: argStr.slice(3) } }] }, finish_reason: "tool_calls" }] }));
      } else {
        res.write(sse({ choices: [{ delta: { content: "完了しました。" }, finish_reason: "stop" }] }));
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  server.listen(port, "127.0.0.1");
  return server;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
    s.on("error", reject);
  });
}

const PYLIB = `
import json, sys
from PIL import Image
cmd, a = sys.argv[1], json.loads(sys.argv[2])
if cmd == "info":
    im = Image.open(a["file"])
    print(json.dumps({"format": im.format, "size": list(im.size)}))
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
function fixtureDir(): string | null {
  const cands = [process.env.GRAPHY_CT_BASIC_DIR, path.join(AUTOMATOR_ROOT, "fixtures", "ct-basic"), path.join(process.env.HOME ?? "", "graphy-workspace/GRAPHY-Next/automator/fixtures/ct-basic")];
  return cands.find((c) => c && fs.existsSync(c) && fs.readdirSync(c).some((f) => f.endsWith(".dcm"))) ?? null;
}

const RESULT_KEYS = ["ok", "saved", "format", "content", "range", "count", "width", "height", "containsPatientText", "pixelSpacingWritten", "containsPatientHeader", "dicomDisplay"].sort();
const lastTool = (): string => String([...seen].reverse().find((s) => s.messages.some((m) => m.role === "tool"))?.messages.filter((m) => m.role === "tool").pop()?.content ?? "");

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  const dir = fixtureDir();
  if (!dir) throw new Error("fixture ct-basic が見つかりません（GRAPHY_CT_BASIC_DIR で指定）");
  const ident = pyRun<{ name: string; id: string }>("ident", { dir });
  const needles = [...new Set([ident.name.split("^")[0], ident.id, "HCC_001"].filter((s) => s.length >= 6))];
  const leaks = (s: string) => needles.filter((n) => s.includes(n));
  const fakePort = await freePort();
  const fake = startFake(fakePort);
  const userData = path.join(OUT, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  // MCP の許可設定はアシスタントに効かない: 全部オフのまま通ることも確かめる
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: false, includePhi: false, allowAnalysis: false, allowViewerEdit: false, allowDbTransfer: false }));
  const d = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${userData}`] });
  let dataDir = "";
  const clean = () => {
    for (const f of ["ai-providers.json", "secrets.enc.json"]) if (dataDir && fs.existsSync(path.join(dataDir, f))) fs.rmSync(path.join(dataDir, f));
  };
  try {
    await d.start();
    dataDir = await d.app.evaluate(() => process.cwd());
    clean();
    await resetDb(d.ports.http);
    await importFixtureCategory(d.ports.http, "ct-basic");
    const main: Page = d.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.waitForTimeout(2000);
    const later = main.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await openFirstSeriesInViewer(main, createStepRecorder());
    const v = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(4000);
    const cv = (await v.getByTestId("series-viewer-root").first().locator("canvas").first().boundingBox())!;
    await v.mouse.click(cv.x + 5, cv.y + 5);

    const pageText = await v.locator("body").innerText();
    check(needles.some((n) => pageText.includes(n)), "患者名・ID が画面の文字として実在する（秘匿の検査の前提）", needles);
    check(leaks(`x ${needles[0]} y`).length === 1 && leaks("無関係な文字列").length === 0, "漏れの検出器: 患者名を足した文字列は検出し、無関係な文字列は検出しない");

    await d.app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync; });
    const local = { id: "local", label: "ローカル LLM", kind: "openai", endpoint: `http://127.0.0.1:${fakePort}`, auth: "none", models: { "text-to-text": "tiny" } };
    const set = await main.evaluate(
      (cfg) => (window as unknown as { graphyDesktop: { aiProvidersSet: (c: unknown) => Promise<{ ok: boolean }> } }).graphyDesktop.aiProvidersSet(cfg),
      { providers: [local], defaults: { "text-to-text": "local" } },
    );
    check(set.ok === true, "ローカル提供元（native tools）を保存できる", set);
    const win = await d.waitForNewPage(async () => {
      await main.getByTestId("mainscreen-menu-system").click();
      await main.getByTestId("menu-item-assistant").click();
    }, (u) => u.includes("#assistant"));
    await win.getByTestId("assistant-root").waitFor({ state: "visible", timeout: 20_000 });
    await win.getByTestId("assistant-input").waitFor({ state: "visible" });
    await sleep(600);

    const send = async (q: string) => {
      await win.getByTestId("assistant-input").fill(q);
      await win.getByTestId("assistant-send").click();
    };
    const idle = () => win.getByTestId("assistant-send").waitFor({ state: "visible", timeout: 60_000 });
    const ask = async (q: string) => { await send(q); await idle(); };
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

    console.log("\n[1] 依頼元の名前と初期の選び方、キャンセルで declined");
    await send("EXPDECL シリーズを TIFF 原寸で書き出して");
    await ready();
    check((await dlg("requester").innerText()).includes("AI アシスタント"), "🔴 書き出す窓が「AI アシスタント」名つきで開く（image-export-requester）", await dlg("requester").innerText());
    check(!(await dlg("opt-orient").isChecked()) && !(await dlg("opt-roi").isChecked()) && (await dlg("content-pixels").count()) === 0 && await dlg("range-series").isChecked() && await dlg("format-tiff").isChecked(), "依頼の初期値（要素なし＝原寸・シリーズ・TIFF）で選ばれている。「内容」の欄は無い");
    await v.screenshot({ path: path.join(SHOTS, "01-requester-dialog.png") });
    await dlg("cancel").click();
    await idle();
    const decl = JSON.parse(lastTool() || "{}");
    check(decl.ok === false && decl.error === "declined", "🔴 ［キャンセル］で declined がモデルへ返る", decl);
    check((await dlg("dialog").count()) === 0, "窓が閉じる");

    console.log("\n[2] 画面から client を偽っても依頼元は固定");
    const spoof = win.evaluate(() => (window as unknown as { graphyDesktop: { assistantViewerCmd: (s: string, c: unknown) => Promise<unknown> } }).graphyDesktop.assistantViewerCmd("spoof", { kind: "exportImage", client: "evil-client", params: { format: "png" } }));
    await ready();
    const req = await dlg("requester").innerText();
    check(req.includes("AI アシスタント") && !req.includes("evil-client"), "🔴 偽の client は無視され「AI アシスタント」のまま", req);
    await dlg("cancel").click();
    const spoofRes = (await spoof) as { ok?: boolean; error?: string };
    check(spoofRes.ok === false && spoofRes.error === "declined", "偽 client の依頼もキャンセルで declined", spoofRes);

    console.log("\n[3] 保存: 結果は固定 11 項目・パスと患者名が 0 件");
    const file1 = path.join(OUT, "secret-out.png");
    await send("EXPSAVE 1 枚を PNG で書き出して");
    await ready();
    await pinSave(file1);
    await dlg("save").click();
    await idle();
    let sz = -1;
    for (let i = 0; i < 40; i++) {
      const s = fs.existsSync(file1) ? fs.statSync(file1).size : 0;
      if (s > 0 && s === sz) break;
      sz = s;
      await sleep(250);
    }
    const toolText = lastTool();
    const j = JSON.parse(toolText || "{}");
    check(j.ok === true && j.saved === true && j.format === "png" && j.content === "pixels" && j.range === "current" && j.count === 1, "結果が返る（saved・png・原寸・1 枚）", toolText);
    check(JSON.stringify(Object.keys(j).sort()) === JSON.stringify(RESULT_KEYS), "結果の項目は固定の 11 つ（＋ ok）だけ", Object.keys(j));
    check(fs.existsSync(file1), "指定の場所にファイルができる");
    if (fs.existsSync(file1)) {
      const info = pyRun<{ size: number[]; format: string }>("info", { file: file1 });
      check(info.format === "PNG" && info.size[0] === j.width && info.size[1] === j.height, "width・height が読み戻した画像と一致", { result: [j.width, j.height], file: info.size });
    }
    check(leaks(toolText).length === 0 && !toolText.includes(OUT) && !toolText.includes("secret-out"), "🔴 結果の文字にパス・ファイル名・患者名・ID が 0 件", leaks(toolText));
    const all = JSON.stringify(seen);
    check(!all.includes("secret-out") && !all.includes(OUT), "モデルへ送った全会話にもパス・ファイル名が 0 件");
    check(j.containsPatientHeader === false && j.dicomDisplay === null, "PNG は containsPatientHeader=false・dicomDisplay=null", j);

    console.log("\n[3b] DICOM（tags）の保存: containsPatientHeader=true・dicomDisplay=tags・結果に患者名・パスが 0 件");
    const fileD = path.join(OUT, "secret-out.dcm");
    await send("EXPDCM 1 枚を DICOM で書き出して");
    await ready();
    check(await dlg("format-dicom").isChecked().catch(() => false), "依頼の初期値（DICOM）で選ばれている（image-export-format-dicom）");
    await pinSave(fileD);
    await dlg("save").click();
    await idle();
    let szD = -1;
    for (let i = 0; i < 40; i++) {
      const s = fs.existsSync(fileD) ? fs.statSync(fileD).size : 0;
      if (s > 0 && s === szD) break;
      szD = s;
      await sleep(250);
    }
    const textD = lastTool();
    const jD = JSON.parse(textD || "{}");
    check(jD.ok === true && jD.saved === true && jD.format === "dicom" && jD.count === 1, "結果が返る（saved・dicom・1 枚）", textD);
    check(JSON.stringify(Object.keys(jD).sort()) === JSON.stringify(RESULT_KEYS), "DICOM でも結果の項目は固定の 11 つ（＋ ok）だけ", Object.keys(jD));
    check(jD.containsPatientHeader === true && jD.dicomDisplay === "tags", "🔴 containsPatientHeader=true・dicomDisplay=tags", jD);
    check(leaks(textD).length === 0 && !textD.includes(OUT) && !textD.includes("secret-out"), "🔴 DICOM の結果の文字にパス・ファイル名・患者名・ID が 0 件", leaks(textD));
    const bytesD = fs.existsSync(fileD) ? fs.readFileSync(fileD) : Buffer.alloc(0);
    check(needles.some((n) => bytesD.includes(Buffer.from(n))), "（正例）出力のバイト列には患者名・ID がある（containsPatientHeader の根拠）");

    console.log("\n[4] 負例: 許可語以外の引数は窓を開かずに拒否");
    for (const q of ["EXPBAD", "EXPQUAL"]) {
      await ask(`${q} 書き出して`);
      const r = JSON.parse(lastTool() || "{}");
      check(r.ok === false && /unknown-param/.test(String(r.error)) && (await dlg("dialog").count()) === 0, `🔴 ${q}: 窓を開かず unknown-param`, r);
    }

    console.log("\n[5] 負例: 他の窓からは forbidden");
    for (const [label, page] of [["メイン窓", main], ["2D 窓", v]] as const) {
      const r = await page.evaluate(() => (window as unknown as { graphyDesktop: { assistantViewerCmd: (s: string, c: unknown) => Promise<{ error?: string }> } }).graphyDesktop.assistantViewerCmd("x", { kind: "exportImage", params: {} }));
      check(r.error === "forbidden", `🔴 ${label}からの exportImage は forbidden`, r);
    }
    check((await dlg("dialog").count()) === 0, "forbidden の呼び出しで窓は開かない");

    console.log("\n[6] 履歴");
    const jf = path.join(userData, "assistant-journal.jsonl");
    const jt = fs.existsSync(jf) ? fs.readFileSync(jf, "utf8") : "";
    check(jt.includes('"exportImage"'), "履歴に exportImage の記録が実在する（先に存在を確認）");
    check(leaks(jt).length === 0 && !jt.includes(OUT) && !jt.includes("secret-out"), "履歴に出力パス・患者名・ID が 0 件", leaks(jt));
  } finally {
    await d.stop();
    fake.close();
    clean();
  }
  const failed = summary();
  fs.writeFileSync(path.join(OUT, "result.json"), JSON.stringify({ failed }, null, 2));
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
