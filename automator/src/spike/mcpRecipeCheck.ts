/*
 * MCP の「レシピ（PACS から取り寄せ → 登録済みの宛先へ送信）の起動」を、実アプリ（Electron）と実際の中継（desktop/mcpCli.js・stdio）で通す。
 * データはすべて合成（その場で pydicom で作り、実行のたびに UID を新しくする）。相手役はどちらも dcm4che で手元だけ（docker 不要）:
 * PACS 役は dcmqrscp（C-FIND・C-MOVE。モダリティの絞り込みと枚数は返さない）、受け手役は storescp。
 *
 *   A 許可の前: 4 ツールが一覧に無く、呼ぶと recipe-disabled（照会・書き出し・送信の許可をオンにしても出ない）
 *   B 画面でレシピを作る（設定 > 自動化）→ 画面から実行 → 受け手に今日の検査だけが届く（古い検査は届かない）
 *   C 設定画面のチェックで allowRecipeRun をオン（確認を取り消すとオンにならない）
 *   D list_recipes: 札・名前・AE 名・条件・skipMcpConfirm。host・port・レシピ id が出ない
 *   E 断る・答えない・答えが遅れて取り消し → 取り寄せも送信も起きない（手元の DB にも入らない）
 *   F 許可 → 取り寄せた集合 = 受け手が受け取った集合 = 昨日の検査。確認の文面（レシピ名・AE 名・接続先・患者・注意）
 *   G 確認を省くレシピ: ダイアログ無しで届き、監査に confirmed:skipped
 *   H 拒否（偽の札・引数の上書き）は確認も出さず何も動かさない。21 件を超える条件は too-many
 *   I 同時の依頼は busy
 *   J 途中で中止 → 以後増えない
 *   K 受け手が止まっている → done と言わない
 *   L 患者情報オンでも、結果に患者の値が出ない
 *   M 応答・監査・中継の stderr に、接続先・患者の値・UID・レシピ id が 0 件（先に、照合する値が実在することを確かめる）
 *   N REAL_DIALOG_SHOT=1（Xvfb の中だけ）: 本物の確認ダイアログを撮り、Esc で取り消す
 *
 * 前提: backend jar（今のビルド。backend 完成後に再ビルド）と desktop/mcp/run.cjs（frontend の build:mcp）、dcm4che（~/dcm4che-*）、python3（pydicom）。
 *
 * 実行（専用ポート・前景。仮想ディスプレイ）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19640 GRAPHY_AUTOMATOR_SCP_PORT=19641 GRAPHY_AUTOMATOR_VITE_PORT=19643 \
 *     REAL_DIALOG_SHOT=1 SHOT_DIR=<撮影先> timeout 1200 xvfb-run -a -s "-screen 0 1600x1000x24" npx tsx src/spike/mcpRecipeCheck.ts
 * 相手役の port は 19645（PACS）・19646（速い受け手）・19647（遅い受け手）・19648（止まっている受け手）。
 */
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mcp-recipe");
const SHOT_DIR = process.env.SHOT_DIR ?? OUT_DIR;
const TOOLS = ["list_recipes", "run_recipe", "recipe_run_status", "recipe_run_cancel"];
const RUN = `1${`${Date.now()}`.slice(-8)}`; // UID の成分は 0 で始められない
const SLOW_IMAGES = Number(process.env.RECIPE_SLOW_IMAGES ?? 60);
// 出力に混ざっていないかを文字列で調べるので、ほかに現れないアドレス（loopback の中）にする
const PACS = { aeTitle: "RCPPACS", host: "127.0.0.76", port: Number(process.env.RECIPE_PACS_PORT ?? 19645) };
const FAST = { aeTitle: "RCPFAST", host: "127.0.0.77", port: Number(process.env.RECIPE_FAST_PORT ?? 19646) };
const SLOW = { aeTitle: "RCPSLOW", host: "127.0.0.78", port: Number(process.env.RECIPE_SLOW_PORT ?? 19647) };
const DOWN = { aeTitle: "RCPDOWN", host: "127.0.0.79", port: Number(process.env.RECIPE_DOWN_PORT ?? 19648) };

let passed = 0;
const failures: string[] = [];
const unmet: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond || detail === undefined ? "" : " " + JSON.stringify(detail).slice(0, 700)}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ymd = (daysAgo: number) => {
  const t = new Date(Date.now() - daysAgo * 86_400_000);
  return `${t.getFullYear()}${String(t.getMonth() + 1).padStart(2, "0")}${String(t.getDate()).padStart(2, "0")}`;
};

// 合成の DICOM。argv: 出力先, 患者 ID, 患者名, UID の根, シリーズ数, 1 シリーズの枚数, モダリティ, 検査日
const MAKE = `
import sys, os, pydicom
from pydicom.dataset import Dataset, FileMetaDataset
out, pid, name, root, ns, ni, mod, date = sys.argv[1:9]
os.makedirs(out, exist_ok=True)
sop = {'CT': '1.2.840.10008.5.1.4.1.1.2', 'MR': '1.2.840.10008.5.1.4.1.1.4'}[mod]
for s in range(1, int(ns) + 1):
    for i in range(1, int(ni) + 1):
        ds = Dataset()
        m = FileMetaDataset()
        m.MediaStorageSOPClassUID = sop
        m.MediaStorageSOPInstanceUID = f'{root}.{s}.{i}'
        m.TransferSyntaxUID = '1.2.840.10008.1.2.1'
        ds.file_meta = m
        ds.SOPClassUID = sop
        ds.SOPInstanceUID = m.MediaStorageSOPInstanceUID
        ds.PatientID, ds.PatientName = pid, name
        ds.StudyInstanceUID, ds.SeriesInstanceUID = root, f'{root}.{s}'
        ds.StudyDate, ds.StudyDescription, ds.SeriesDescription = date, 'SYNTH RECIPE', f'SYNTH SERIES {s}'
        ds.Modality, ds.SeriesNumber, ds.InstanceNumber = mod, s, i
        ds.Rows = ds.Columns = 16
        ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, 'MONOCHROME2'
        ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 0
        ds.PixelData = bytes(512)
        ds.save_as(os.path.join(out, f'{s}-{i}.dcm'), enforce_file_format=True)
`;
const py = (code: string, ...args: string[]) => execFileSync("python3", ["-I", "-c", code, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

function dcm4cheTool(name: string): string {
  const dir = fs.readdirSync(os.homedir()).find((d) => /^dcm4che-\d/.test(d));
  if (!dir) throw new Error("~/dcm4che-* が見つかりません");
  return path.join(os.homedir(), dir, "bin", name);
}
const listening = (host: string, port: number) => new Promise<boolean>((resolve) => {
  const s = net.connect(port, host);
  s.once("connect", () => { s.destroy(); resolve(true); });
  s.once("error", () => resolve(false));
});

/** 相手役の受信（storescp）。受け取った SOP UID は、ファイル名（既定は SOP UID）の集合で見る。 */
class Receiver {
  proc: ChildProcess | null = null;
  readonly dir: string;
  constructor(private ae: { aeTitle: string; host: string; port: number }, private delayMs = 0) {
    this.dir = path.join(OUT_DIR, "received", ae.aeTitle);
  }
  async start(): Promise<void> {
    if (await listening(this.ae.host, this.ae.port)) throw new Error(`${this.ae.host}:${this.ae.port} は使用中です`);
    fs.mkdirSync(this.dir, { recursive: true });
    const args = ["-b", `${this.ae.aeTitle}@${this.ae.host}:${this.ae.port}`, "--directory", this.dir];
    if (this.delayMs) args.push("--response-delay", String(this.delayMs));
    // bin はシェルスクリプトで java を exec する。止めるのは起動した PID だけ
    this.proc = spawn(dcm4cheTool("storescp"), args, { stdio: "ignore" });
    for (let i = 0; i < 100 && !(await listening(this.ae.host, this.ae.port)); i++) await sleep(300);
    if (!(await listening(this.ae.host, this.ae.port))) throw new Error(`storescp が起動しません: ${this.ae.aeTitle}`);
  }
  async stop(): Promise<void> {
    const p = this.proc;
    if (!p) return;
    this.proc = null;
    p.kill();
    await new Promise((r) => { p.once("exit", r); setTimeout(r, 5000); });
  }
  sops(): string[] {
    return fs.existsSync(this.dir) ? fs.readdirSync(this.dir).filter((n) => /^[0-9.]+$/.test(n)).sort() : [];
  }
  clear(): void {
    fs.rmSync(this.dir, { recursive: true, force: true });
    fs.mkdirSync(this.dir, { recursive: true });
  }
}

function shootRoot(out: string): void {
  const xwd = path.join(OUT_DIR, "root.xwd");
  execFileSync("xwd", ["-root", "-silent", "-out", xwd]);
  execFileSync("python3", ["-I", "-c", `
import sys, struct
from PIL import Image
b = open(sys.argv[1], 'rb').read()
h = struct.unpack('>25I', b[:100])
size, w, hh, bpl, ncolors = h[0], h[4], h[5], h[12], h[19]
Image.frombuffer('RGB', (w, hh), b[size + ncolors * 12:], 'raw', 'BGRX', bpl, 1).save(sys.argv[2])
`, xwd, out]);
}


interface Syn { key: string; dir: string; pid: string; name: string; uid: string; count: number; modality: string; date: string }
let seq = 0;
function synth(key: string, series: number, per: number, modality: string, date: string): Syn {
  const n = ++seq;
  const s = { key, dir: path.join(OUT_DIR, "data", key), pid: `SYNRCP-${RUN}-${n}`, name: `SYNTH^RCP${key.toUpperCase().replace(/[^A-Z0-9]/g, "")}`, uid: `1.2.826.0.1.3680043.10.5.${RUN}.${n}`, count: series * per, modality, date };
  py(MAKE, s.dir, s.pid, s.name, s.uid, String(series), String(per), modality, date);
  return s;
}

/** PACS 役（dcmqrscp）。取り寄せの行き先は、アプリの受信（GRAPHYNEXT）。止めるのは起動した PID だけ。 */
let qrscp: ChildProcess | null = null;
async function startQrscp(scpPort: number): Promise<void> {
  if (await listening(PACS.host, PACS.port)) throw new Error(`${PACS.host}:${PACS.port} は使用中です`);
  const aeCfg = path.join(OUT_DIR, "ae.properties");
  fs.writeFileSync(aeCfg, `GRAPHYNEXT=127.0.0.1:${scpPort}\n`);
  qrscp = spawn(dcm4cheTool("dcmqrscp"), ["-b", `${PACS.aeTitle}@${PACS.host}:${PACS.port}`, "--dicomdir", path.join(OUT_DIR, "qrscp", "DICOMDIR"),
    "--filepath", "{00100020}/{0020000D}/{0020000E}/{00080018}", "--ae-config", aeCfg], { stdio: "ignore" });
  for (let i = 0; i < 100 && !(await listening(PACS.host, PACS.port)); i++) await sleep(300);
  if (!(await listening(PACS.host, PACS.port))) throw new Error("dcmqrscp が起動しません");
}
async function stopQrscp(): Promise<void> {
  const p = qrscp;
  if (!p) return;
  qrscp = null;
  p.kill();
  await new Promise((r) => { p.once("exit", r); setTimeout(r, 5000); });
}

type Job = { runId: string; state: string; error?: string; total?: number; retrieved?: number; sent?: number; failed?: number };
type Rec = { id: string; name: string; sourceAet: string; destAet: string; modality: string | null; dateRange: { kind: string; days?: number }; skipMcpConfirm: boolean };
type Listed = { recipe: string; name: string; sourceAet: string; destAet: string; condition: string; skipMcpConfirm: boolean };

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const userData = path.join(OUT_DIR, "userdata");
  fs.mkdirSync(userData, { recursive: true });

  const T1 = synth("t1", 2, 2, "CT", ymd(0)); // 今日 4 枚
  const T2 = synth("t2", 1, 3, "CT", ymd(0)); // 今日 3 枚
  const Y1 = synth("y1", 1, 2, "CT", ymd(1)); // 昨日 2 枚
  const BIG = synth("big", 1, SLOW_IMAGES, "CT", ymd(3)); // 3 日前（遅い受け手へ送って中止する）
  const OLD = synth("old", 1, 2, "CT", ymd(20)); // 範囲の外（届かないことの対照）
  const many = Array.from({ length: 21 }, (_, i) => synth(`m${i}`, 1, 1, "CT", ymd(6))); // 6 日前 21 件（too-many）
  const all = [T1, T2, Y1, BIG, OLD, ...many];
  const todayUids = [T1, T2];

  const fast = new Receiver(FAST);
  const slow = new Receiver(SLOW, 150);
  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  let mcp: McpStdio | null = null;
  const replies: string[] = [];
  const dialogs: string[] = [];
  try {
    await fast.start();
    await slow.start();
    await d.start();
    await startQrscp(d.ports.scp);
    const st = execFileSync(dcm4cheTool("storescu"), ["-c", `${PACS.aeTitle}@${PACS.host}:${PACS.port}`, path.join(OUT_DIR, "data")], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
    check(st !== undefined, "準備: PACS 役に合成の検査を入れた");
    check((await listening(DOWN.host, DOWN.port)) === false, "準備: 止まっている相手の port は閉じている");
    const page = d.page;
    const base = `http://127.0.0.1:${d.ports.http}`;
    const api = async <T>(p: string, init?: RequestInit): Promise<T> => {
      const r = await fetch(`${base}${p}`, { ...init, headers: { "content-type": "application/json" } });
      if (!r.ok) throw new Error(`${p} → ${r.status}`);
      return (await r.json()) as T;
    };
    await resetDb(d.ports.http);
    await api("/api/settings", { method: "PUT", body: JSON.stringify({ "dicom.remoteAes": JSON.stringify([PACS, FAST, SLOW, DOWN].map((a) => ({ ...a, tls: false }))) }) });
    const sopsInDb = async (s: Syn): Promise<string[]> => {
      const studies = await api<{ studyInstanceUid: string }[]>("/api/studies");
      if (!studies.some((x) => x.studyInstanceUid === s.uid)) return [];
      const series = await api<{ seriesInstanceUid: string }[]>(`/api/studies/${s.uid}/series`);
      const out: string[] = [];
      for (const x of series) out.push(...(await api<{ sopInstanceUid: string }[]>(`/api/studies/${s.uid}/series/${x.seriesInstanceUid}/instances`)).map((i) => i.sopInstanceUid));
      return out.sort();
    };
    const dbCount = async () => (await api<unknown[]>("/api/studies")).length;
    check((await dbCount()) === 0, "準備: 手元の DB は空（取り寄せた分だけが増える）");

    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await page.evaluate(() => localStorage.setItem("graphy.locale", "ja"));
    await page.reload();
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await page.waitForTimeout(2000);
    await dismissStartupDialogs(page);

    // 確認の差し替え。__answers の先頭から答える（尽きたら取り消し。-1 は 5 秒待ってから取り消し）。本物は __real に残す
    await d.app.evaluate(({ dialog, BrowserWindow }) => {
      const g = globalThis as unknown as { __shown: string[]; __answers: number[]; __real: unknown };
      g.__shown = []; g.__answers = [];
      const dd = dialog as unknown as { showMessageBox: unknown };
      g.__real = dd.showMessageBox;
      dd.showMessageBox = async (...args: unknown[]) => {
        const o = args[args.length - 1] as { title?: string; message?: string; detail?: string; cancelId?: number };
        g.__shown.push(`〔${o.title}〕\n${o.message}\n${o.detail}`);
        const answer = g.__answers.length ? g.__answers.shift() : (o.cancelId ?? 1);
        if (answer === -1) await new Promise((r) => setTimeout(r, 5000));
        return { response: answer === -1 ? (o.cancelId ?? 1) : answer };
      };
      const w = BrowserWindow.getAllWindows()[0];
      w.unmaximize();
      w.setSize(1280, 900);
    });
    const script = (answers: number[]) => d.app.evaluate((_e, v) => {
      const g = globalThis as unknown as { __answers: number[]; __shown: string[] };
      g.__answers = [...v]; g.__shown = [];
    }, answers);
    const shown = async () => {
      const s = await d.app.evaluate(() => (globalThis as unknown as { __shown: string[] }).__shown);
      dialogs.push(...s);
      return s;
    };
    const size0 = await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
    check(size0[0] === 1280 && size0[1] === 900, "窓の大きさを 1280x900 に戻した", size0);

    // 受け口をオン（MCP の呼び出しの前に）
    await page.getByTestId("mainscreen-menu-system").click();
    await page.getByTestId("menu-item-settings").click();
    await page.getByTestId("settings-dialog").waitFor({ state: "visible", timeout: 10_000 });
    await page.getByTestId("settings-cat-mcp").click();
    const enable = page.getByTestId("mcp-enabled");
    await enable.waitFor({ state: "visible", timeout: 10_000 });
    await script([0]);
    await enable.click();
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await sleep(200);
    check(fs.existsSync(endpoint), "受け口が待ち受ける");
    mcp = McpStdio.fromRepo(endpoint, "recipe-check");
    await script([0]);
    await mcp.init();
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await mcp!.call(name, args, 150_000);
      if (TOOLS.includes(name)) replies.push(r.text);
      return r;
    };
    const status = async (runId: string) => (await call("recipe_run_status", { runId })).json as Job;
    const wait = async (runId: string, ms = 180_000) => {
      for (const end = Date.now() + ms; Date.now() < end;) {
        const j = await status(runId);
        if (!j || !["awaiting-user", "running"].includes(j.state)) return j;
        await sleep(500);
      }
      throw new Error("実行が終わりません");
    };
    const run = async (recipe: string) => {
      const r = await call("run_recipe", { recipe });
      if (r.isError) throw new Error(`run_recipe: ${r.text}`);
      return r.json as Job;
    };

    console.log("[A] 許可の前");
    const before = await names();
    check(before.includes("search_studies") && TOOLS.every((n) => !before.includes(n)), "4 ツールが一覧に無い", before);
    const rid = `rr_${"0".repeat(32)}`;
    for (const [n, a] of [["list_recipes", {}], ["run_recipe", { recipe: `rc_${"0".repeat(16)}` }], ["recipe_run_status", { runId: rid }], ["recipe_run_cancel", { runId: rid }]] as const) {
      const r = await call(n, a);
      check(r.isError && /recipe-disabled/.test(r.text), `${n} は recipe-disabled`, r.text);
    }
    for (const id of ["mcp-allowDbTransfer", "mcp-allowPacsQuery", "mcp-allowDicomSend"]) {
      await script([0]);
      await page.getByTestId(id).click();
      await page.waitForFunction((t) => (document.querySelector(`[data-testid="${t}"]`) as HTMLInputElement | null)?.checked === true, id, { timeout: 10_000 });
    }
    check((await names()).every((n) => !TOOLS.includes(n)), "対照: 書き出し・照会・送信の許可をオンにしても、レシピの 4 ツールは出ない");

    console.log("[B] 画面でレシピを作り、画面から実行する");
    await page.getByTestId("settings-cat-recipe").click();
    await page.getByTestId("recipe-panel").waitFor({ state: "visible", timeout: 10_000 });
    await page.getByTestId("recipe-add").click();
    await page.getByTestId("recipe-name").fill("UI-今日");
    await page.getByTestId("recipe-source").selectOption(PACS.aeTitle);
    await page.getByTestId("recipe-dest").selectOption(FAST.aeTitle);
    await page.getByTestId("recipe-modality").selectOption("CT");
    await page.getByTestId("recipe-date").selectOption("today");
    await page.getByTestId("recipe-save").click();
    await page.getByTestId("recipe-form").waitFor({ state: "detached", timeout: 10_000 });
    await page.getByTestId("recipe-add").click();
    await page.getByTestId("recipe-name").fill("UI-確認なし");
    await page.getByTestId("recipe-source").selectOption(PACS.aeTitle);
    await page.getByTestId("recipe-dest").selectOption(FAST.aeTitle);
    await page.getByTestId("recipe-date").selectOption("today");
    await page.getByTestId("recipe-skip").check();
    check((await page.getByTestId("recipe-save").isDisabled()) === true, "確認を省くには、画面で理由を読んでチェックを入れるまで保存できない（負例）");
    await page.getByTestId("recipe-skip-ack").check();
    await page.getByTestId("recipe-save").click();
    await page.getByTestId("recipe-form").waitFor({ state: "detached", timeout: 10_000 });
    let recipes = await api<Rec[]>("/api/recipes");
    const ui = recipes.find((r) => r.name === "UI-今日");
    const uiSkip = recipes.find((r) => r.name === "UI-確認なし");
    check(!!ui && /^rcp_[0-9a-f]{16}$/.test(ui.id) && ui.sourceAet === PACS.aeTitle && ui.destAet === FAST.aeTitle && ui.modality === "CT" && ui.dateRange.kind === "today" && ui.skipMcpConfirm === false, "画面で作ったレシピが保存されている", recipes);
    check(!!uiSkip && uiSkip.skipMcpConfirm === true, "確認を省くレシピも保存されている");
    await page.getByTestId(`recipe-run-${ui!.id}`).click();
    await page.getByTestId("recipe-preview").waitFor({ state: "visible", timeout: 60_000 });
    const previewRows = await page.getByTestId("recipe-preview-row").count();
    check(previewRows === todayUids.length, `実行前の一覧に、今日の検査 ${todayUids.length} 件だけが並ぶ（昨日・古い検査・21 件は含まない）`, previewRows);
    check((await dbCount()) === 0 && fast.sops().length === 0, "一覧を出しただけでは、手元にも受け手にも何も入らない");
    await page.screenshot({ path: path.join(SHOT_DIR, "recipe-preview.png") });
    await page.getByTestId("recipe-preview-start").click();
    await page.waitForFunction(() => ["DONE", "INCOMPLETE", "FAILED", "CANCELLED"].includes(document.querySelector('[data-testid="recipe-run-status"]')?.getAttribute("data-state") ?? ""), undefined, { timeout: 120_000 });
    const uiState = await page.getByTestId("recipe-run-status").getAttribute("data-state");
    await page.screenshot({ path: path.join(SHOT_DIR, "recipe-run-done.png") });
    const wantToday = [...(await sopsInDb(T1)), ...(await sopsInDb(T2))].sort();
    check(uiState === "DONE", "画面から実行して DONE", uiState);
    check(wantToday.length === T1.count + T2.count && JSON.stringify(fast.sops()) === JSON.stringify(wantToday), "受け手が受け取った SOP UID の集合 = 手元へ取り寄せた集合 = 今日の検査", { got: fast.sops().length, db: wantToday.length });
    check((await sopsInDb(Y1)).length === 0 && (await sopsInDb(OLD)).length === 0 && !fast.sops().some((u) => u.startsWith(Y1.uid) || u.startsWith(OLD.uid)), "範囲外（昨日・20 日前）は取り寄せも送信もしない");
    // 設定の許可の確認など、準備で出たものは数えない。MCP の操作の確認（タイトルが「…操作の確認」）だけを見る
    const shownUi = (await shown()).filter((x) => x.includes("操作の確認"));
    check(shownUi.length === 0, "画面からの実行では、MCP の確認ダイアログは出ない", shownUi);

    console.log("[C] 設定画面で allowRecipeRun をオン");
    await page.getByTestId("settings-cat-mcp").click();
    const box = page.getByTestId("mcp-allowRecipeRun");
    check((await box.isChecked()) === false, "既定はオフ");
    await script([1]);
    await box.click();
    await page.waitForTimeout(1000);
    check((await box.isChecked()) === false && (await names()).every((n) => !TOOLS.includes(n)), "確認を取り消すとオンにならず、ツールも出ない（負例）");
    await shown();
    await script([0]);
    await box.click();
    await page.waitForFunction(() => (document.querySelector('[data-testid="mcp-allowRecipeRun"]') as HTMLInputElement | null)?.checked === true, undefined, { timeout: 10_000 });
    const enableText = (await shown()).join("\n");
    fs.writeFileSync(path.join(SHOT_DIR, "confirm-enable.txt"), enableText);
    check(/この PC の外へ出ます/.test(enableText) && /取り戻せません/.test(enableText) && /確認を省/.test(enableText) && /匿名化せず/.test(enableText), "許可の確認の文面に、PC の外へ出る・取り戻せない・確認を省く設定・匿名化しないがある", enableText);
    await box.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOT_DIR, "settings-mcp.png") });
    const after = await names();
    check(TOOLS.every((n) => after.includes(n)), "4 ツールが一覧に出る");
    const desc = ((await mcp.request("tools/list")).result as { tools: { name: string; description: string }[] }).tools.find((t) => t.name === "run_recipe")!.description;
    check(/取り戻せない/.test(desc) && /指定できない/.test(desc), "ツールの説明に、取り戻せない・条件と宛先は指定できないがある");

    // MCP で使うレシピを足す（画面で作った 2 件はそのまま残す）。AI には作れない・変えられない
    const extra = (name: string, dest: { aeTitle: string }, dateRange: Rec["dateRange"], skipMcpConfirm = false): Omit<Rec, "id"> & { id: string } => ({ id: "", name, sourceAet: PACS.aeTitle, destAet: dest.aeTitle, modality: null, dateRange, skipMcpConfirm });
    recipes = await api<Rec[]>("/api/recipes", { method: "PUT", body: JSON.stringify([...recipes, extra("昨日", FAST, { kind: "yesterday" }), extra("遅い宛先", SLOW, { kind: "pastDays", days: 4 }), extra("止まった宛先", DOWN, { kind: "yesterday" }), extra("多すぎる", FAST, { kind: "pastDays", days: 7 })]) });
    check(recipes.length === 6 && recipes.every((r) => /^rcp_[0-9a-f]{16}$/.test(r.id)), "準備: レシピを 6 件にした（id は backend が採番）", recipes.map((r) => r.id));

    console.log("[D] list_recipes");
    const listed = ((await call("list_recipes")).json as { recipes: Listed[] }).recipes;
    const L = (name: string) => listed.find((x) => x.name === name)!;
    check(listed.length === 6 && listed.every((x) => /^rc_[0-9a-f]{16}$/.test(x.recipe)), "6 件が rc_ の札で出る", listed);
    check(L("UI-今日").sourceAet === PACS.aeTitle && L("UI-今日").destAet === FAST.aeTitle && L("UI-今日").skipMcpConfirm === false && L("UI-確認なし").skipMcpConfirm === true && /CT/.test(L("UI-今日").condition) && /今日/.test(L("UI-今日").condition), "名前・AE 名・条件・skipMcpConfirm が出る", L("UI-今日"));
    const listText = JSON.stringify(listed);
    check(![PACS, FAST, SLOW, DOWN].some((a) => listText.includes(a.host) || listText.includes(String(a.port))) && !recipes.some((r) => listText.includes(r.id)), "一覧に host・port・レシピ id が出ない");
    check(new Set(listed.map((x) => x.recipe)).size === 6, "札は互いに異なる");

    console.log("[E] 断る・答えない・答えが遅れて取り消し");
    const ask = L("昨日").recipe;
    for (const [label, answers] of [["断る", [1]], ["答えない（既定の取り消し）", []], ["答えが遅れて取り消し", [-1]]] as const) {
      await script([...answers]);
      const j = await run(ask);
      check(j.state === "awaiting-user" && /^rr_[0-9a-f]{32}$/.test(j.runId), `${label}: すぐ runId`, j);
      const end = await wait(j.runId);
      await sleep(1000);
      check(end.state === "declined" && (await sopsInDb(Y1)).length === 0 && fast.sops().length === todayUids.reduce((n, s) => n + s.count, 0), `${label}: declined で、取り寄せも送信も起きない`, { end, db: (await sopsInDb(Y1)).length });
      await shown();
    }

    console.log("[F] 許可して実行");
    await script([0]);
    const f1 = await run(ask);
    const f1end = await wait(f1.runId);
    const wantY = await sopsInDb(Y1);
    check(f1end.state === "done" && f1end.total === 1 && f1end.retrieved === 1 && f1end.sent === 1 && f1end.failed === 0, "done・検査単位の件数が 1/1/1", f1end);
    check(wantY.length === Y1.count && Y1.count > 0 && wantY.every((u) => fast.sops().includes(u)) && fast.sops().length === T1.count + T2.count + Y1.count, "取り寄せた集合（昨日の検査）が、手元にも受け手にも揃う");
    const dialogF = (await shown()).join("\n");
    check(dialogF.includes("昨日") && dialogF.includes(PACS.aeTitle) && dialogF.includes(FAST.aeTitle) && dialogF.includes(`${PACS.host}:${PACS.port}`) && dialogF.includes(`${FAST.host}:${FAST.port}`) && dialogF.includes(Y1.pid) && dialogF.includes(Y1.name) && /元のまま送ります（匿名化しません）/.test(dialogF) && /送った画像は取り戻せません/.test(dialogF) && /取り寄せた画像は、この PC に残ります/.test(dialogF) && /検査 1 件/.test(dialogF), "確認に、レシピ名・AE 名・接続先・患者・注意が出る", dialogF.slice(0, 500));
    fs.writeFileSync(path.join(SHOT_DIR, "confirm-recipe.txt"), dialogF);

    console.log("[G] 確認を省くレシピ");
    fast.clear();
    await script([]);
    const g1 = await run(L("UI-確認なし").recipe);
    check(g1.state === "running", "確認を省くレシピは、すぐ running（awaiting-user を経ない）", g1);
    const g1end = await wait(g1.runId);
    check(g1end.state === "done" && g1end.sent === 2 && g1end.retrieved === 2 && JSON.stringify(fast.sops()) === JSON.stringify(wantToday), "ダイアログ無しで、今日の 2 件が受け手に揃う", { g1end, got: fast.sops().length });
    check((await shown()).length === 0, "確認ダイアログは 1 枚も出ない");
    const auditNow = fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8").split("\n").filter((l) => l.includes('"event":"recipe-run"')).map((l) => JSON.parse(l) as { outcome: string; recipe?: string; source?: string; destination?: string; confirmed?: string; count?: number; retrieved?: number });
    check(auditNow.some((r) => r.recipe === "UI-確認なし" && r.confirmed === "skipped" && r.outcome === "done" && r.count === 2 && r.retrieved === 2 && r.source === PACS.aeTitle && r.destination === FAST.aeTitle), "監査に confirmed:skipped（レシピ名・AE 名・件数つき）が残る", auditNow);
    check(auditNow.some((r) => r.recipe === "昨日" && r.confirmed === "yes" && r.outcome === "done") && auditNow.filter((r) => r.recipe === "昨日" && r.confirmed === "no").length === 3, "監査に、許可した実行（yes）と断った 3 回（no）が残る");

    console.log("[H] 拒否（確認も出ない）と too-many");
    await script([0]);
    const refuse: [string, Record<string, unknown>, RegExp][] = [
      ["偽の札", { recipe: `rc_${"0".repeat(16)}` }, /unknown-recipe/],
      ["レシピ id そのもの", { recipe: recipes[0].id }, /unknown-recipe/],
      ["レシピ名そのもの", { recipe: "昨日" }, /unknown-recipe/],
      ["宛先の上書き", { recipe: ask, destination: "x" }, /unknown-arg:destination/],
      ["条件の上書き", { recipe: ask, dateRange: "any" }, /unknown-arg:dateRange/],
      ["確認を省く指定", { recipe: ask, skipMcpConfirm: true }, /unknown-arg:skipMcpConfirm/],
      ["host の引数", { recipe: ask, host: "10.0.0.1" }, /unknown-arg:host/],
    ];
    for (const [label, args, re] of refuse) {
      const r = await call("run_recipe", args);
      check(r.isError && re.test(r.text), `${label}は拒否`, r.text);
    }
    const h2 = await call("recipe_run_status", { runId: "rr_" + "1".repeat(32) });
    check(h2.isError && /run-not-found/.test(h2.text), "知らない runId は run-not-found", h2.text);
    check((await shown()).length === 0, "拒否では確認が出ない");
    const before1 = fast.sops().length;
    await script([0]);
    const tm = await call("run_recipe", { recipe: L("多すぎる").recipe });
    check(tm.isError && /too-many/.test(tm.text), "21 件を超える条件は too-many（実行しない）", tm.text);
    check((await shown()).length === 0 && fast.sops().length === before1, "too-many では確認も出ず、何も動かない");
    const dbBefore = await dbCount();

    console.log("[I] 同時の依頼は busy");
    await script([-1]);
    const i1 = await run(ask);
    await sleep(500);
    const i2 = await call("run_recipe", { recipe: ask });
    check(i2.isError && /busy/.test(i2.text), "確認待ちの間の 2 件目は busy", i2.text);
    const i3 = await call("export_dicom_studies", { studies: [] });
    check(i3.isError, "対照: 別の転送系ツールも重ならない（引数が不正なので拒否）", i3.text);
    check((await wait(i1.runId)).state === "declined", "1 件目は declined で終わる");
    await shown();
    check((await dbCount()) === dbBefore, "断った後に、手元の検査は増えない");

    console.log("[J] 途中で中止");
    slow.clear();
    // 手元に残るかを見るので、先に取り寄せ済みの検査を消しておく（残っていると、取り寄せなくても「残っている」ことになる）
    for (const x of [T1, T2, Y1, BIG]) await fetch(`${base}/api/studies/${x.uid}`, { method: "DELETE" });
    check((await dbCount()) === 0, "準備: 手元の検査を消した（取り寄せ分だけが残るかを見るため）");
    await script([0]);
    const j1 = await run(L("遅い宛先").recipe);
    let s1: Job = await status(j1.runId);
    for (const end = Date.now() + 90_000; slow.sops().length < 3 && Date.now() < end; await sleep(300)) s1 = await status(j1.runId);
    check(s1.state === "running" && slow.sops().length >= 3, "中止の前に、running で数枚が受け手に届いている", { s1, got: slow.sops().length });
    const cancelRes = await call("recipe_run_cancel", { runId: j1.runId });
    check(!cancelRes.isError, "中止の依頼が通る", cancelRes.text);
    const j1end = await wait(j1.runId);
    const got1 = slow.sops().length;
    await sleep(4000);
    const got2 = slow.sops().length;
    check(j1end.state === "cancelled" && got1 === got2 && (j1end.sent ?? 0) < (j1end.total ?? 0), "cancelled。以後、受け手の枚数は増えない。送信済みの検査は総数より少ない", { j1end, got1, got2 });
    const inDb = (await api<{ studyInstanceUid: string }[]>("/api/studies")).length;
    check((j1end.retrieved ?? 0) > 0 && inDb >= (j1end.retrieved ?? 0), "取り寄せた検査は手元に残る（中止しても消さない）", { inDb, j1end });
    await shown();
    const again = await call("recipe_run_cancel", { runId: j1.runId });
    check(!again.isError && (again.json as Job).state === "cancelled", "終わった実行への中止は何も起こさない", again.text);

    console.log("[K] 受け手が止まっている");
    await script([0]);
    const k1 = await run(L("止まった宛先").recipe);
    const k1end = await wait(k1.runId);
    check(k1end.state !== "done" && ["failed", "incomplete"].includes(k1end.state) && (k1end.sent ?? 0) === 0 && typeof k1end.error === "string", "止まっている相手へ送れず、done と言わない（失敗の符号つき）", k1end);
    await shown();

    console.log("[L] 患者情報を返す設定でも、結果に患者の値が出ない");
    await script([0]);
    const on = await page.evaluate(() => (window as unknown as { graphyDesktop: { setMcp(x: unknown): Promise<{ ok: boolean }> } }).graphyDesktop.setMcp({ includePhi: true }));
    check(on.ok, "患者情報を返す設定にできる");
    await shown();
    const listed2 = ((await call("list_recipes")).json as { recipes: Listed[] }).recipes;
    check(listed2.length === 6 && listed2.every((x) => /^rc_[0-9a-f]{16}$/.test(x.recipe)), "患者情報オンでも、一覧は札のまま");
    fast.clear();
    await script([0]);
    const l1 = await run(listed2.find((x) => x.name === "昨日")!.recipe);
    const l1end = await wait(l1.runId);
    check(l1end.state === "done" && l1end.sent === 1, "患者情報オンの実行が done", l1end);
    const l1dialog = (await shown()).join("\n");
    check(l1dialog.includes(Y1.pid) && l1dialog.includes(Y1.name), "確認には患者の値が出る（利用者だけが読む）");
    const ltexts = [JSON.stringify(l1), JSON.stringify(l1end)];
    check(!ltexts.some((t) => t.includes(Y1.pid) || t.includes(Y1.name) || t.includes(Y1.uid) || t.includes(FAST.host)), "結果に患者の値・UID・接続先が無い", ltexts);

    console.log("[M] 漏れの照合");
    await sleep(1000);
    const audit = fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8");
    const rows = audit.split("\n").filter((l) => /"tool":"(list_recipes|run_recipe|recipe_run_)|"event":"recipe-run"/.test(l)).map((l) => JSON.parse(l) as { event: string; outcome: string });
    const forbidden = [PACS.host, FAST.host, SLOW.host, DOWN.host, String(PACS.port), String(FAST.port), String(SLOW.port), String(DOWN.port), OUT_DIR, ...recipes.map((r) => r.id), ...all.flatMap((s) => [s.pid, s.name, s.uid])];
    const seen = dialogs.join("\n");
    const present = seen.includes(`${PACS.host}:${PACS.port}`) && seen.includes(Y1.pid) && seen.includes(Y1.name) && wantY.every((u) => u.startsWith(Y1.uid));
    check(present, "照合の前提: 接続先・患者の値・UID が、確認の文面と DB に実在する");
    const hay: Record<string, string> = { replies: replies.join("\n"), audit, stderr: mcp.stderr };
    const hits = Object.entries(hay).flatMap(([k, v]) => forbidden.filter((s) => v.includes(s)).map((s) => `${k}:${s.length > 20 ? s.slice(0, 12) + "…" : s}`));
    check(replies.length > 25 && rows.length >= 15 && hits.length === 0, `応答 ${replies.length} 件・監査 ${rows.length} 行・中継の出力に、接続先・患者の値・UID・レシピ id が 0 件`, hits.slice(0, 10));
    check(!/"(host|port|messages|studies|patient[A-Za-z]*)"/.test(replies.join("\n")), "応答に host・port・messages・studies・患者のキーが無い");

    if (process.env.REAL_DIALOG_SHOT === "1") {
      console.log("[N] 本物の確認ダイアログ");
      await d.app.evaluate(({ dialog }) => {
        (dialog as unknown as { showMessageBox: unknown }).showMessageBox = (globalThis as unknown as { __real: unknown }).__real;
      });
      await page.keyboard.press("Escape");
      fast.clear();
      const job = await run(listed2.find((x) => x.name === "昨日")!.recipe);
      await sleep(2500);
      const shot = path.join(SHOT_DIR, "dialog-recipe.png");
      shootRoot(shot);
      const dim = py("import sys\nfrom PIL import Image\nprint(*Image.open(sys.argv[1]).size)", shot).trim();
      check(dim === "1600 1000", "撮影の大きさが 1600x1000", dim);
      const ids = execFileSync("xdotool", ["search", "--onlyvisible", "--name", "外部 AI クライアントの操作の確認"], { encoding: "utf8" }).trim().split("\n");
      execFileSync("xdotool", ["windowfocus", "--sync", ids[0]]);
      execFileSync("xdotool", ["key", "Escape"]);
      const end = await wait(job.runId);
      check(end.state === "declined" && fast.sops().length === 0, "本物のダイアログを Esc で閉じると declined で、何も届かない", end);
    } else {
      unmet.push("本物の確認ダイアログの撮影（REAL_DIALOG_SHOT=1 のときだけ）");
    }
  } catch (e) {
    failures.push(`例外: ${String(e)}`);
    console.error(e);
  } finally {
    mcp?.close();
    await d.stop();
    await stopQrscp();
    await fast.stop();
    await slow.stop();
    fs.rmSync(path.join(OUT_DIR, "data"), { recursive: true, force: true });
    fs.rmSync(path.join(OUT_DIR, "received"), { recursive: true, force: true });
  }
  console.log(`\n=== ${passed} 件合格 / ${failures.length} 件失敗 / ${unmet.length} 件未達 ===`);
  for (const f of failures) console.log(`  失敗: ${f}`);
  for (const u of unmet) console.log(`  未達: ${u}`);
  if (failures.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
