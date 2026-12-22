/*
 * MCP の「登録済みの宛先への検査の送信（C-STORE）」を、実アプリ（Electron）と実際の中継（desktop/mcpCli.js・stdio）で通す。
 * データはすべて合成（その場で pydicom で作り、実行のたびに UID を新しくする）。相手役は dcm4che の storescp（手元だけ。docker 不要）。
 *
 *   A 許可の前: 3 ツールが一覧に無く、呼ぶと dicom-send-disabled
 *   B 設定画面のチェックでオン（確認を取り消すとオンにならない）
 *   C 宛先の一覧に接続先が出ない
 *   D 確認で断る・答えない → 1 枚も届かない
 *   E 許可 → 相手が受け取った SOP UID の集合が、送った検査の集合と一致（送っていない検査は届かない）
 *   F 偽の札・登録の無い宛先・host/port の引数・21 件 → 拒否（確認も出ない）
 *   G 実行中の 2 件目は busy
 *   H 途中で中止 → 以後増えない。受信数と sent が一致
 *   I 相手が止まっている → connect-failed。途中で止まる → incomplete
 *   J 患者情報オンでも、結果に患者の値が出ない
 *   K 応答・監査・中継の stderr に、接続先・患者の値・UID が 0 件（先に、照合する値が実在することを確かめる）
 *   L REAL_DIALOG_SHOT=1（Xvfb の中だけ）: 本物の確認ダイアログを撮り、Esc で取り消す
 *
 * 前提: backend jar（今のビルド）と desktop/mcp/run.cjs（frontend の build:mcp）、dcm4che（~/dcm4che-*）、python3（pydicom）。
 *
 * 実行（専用ポート・前景。仮想ディスプレイ）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19620 GRAPHY_AUTOMATOR_SCP_PORT=19621 GRAPHY_AUTOMATOR_VITE_PORT=19623 \
 *     REAL_DIALOG_SHOT=1 SHOT_DIR=<撮影先> timeout 900 xvfb-run -a -s "-screen 0 1600x1000x24" npx tsx src/spike/mcpDicomSendCheck.ts
 * 相手役の port は 19625（速い）・19626（遅い）・19627（止まっている）。
 */
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mcp-dicom-send");
const SHOT_DIR = process.env.SHOT_DIR ?? OUT_DIR;
const TOOLS = ["send_dicom_studies", "dicom_send_status", "dicom_send_cancel"];
const RUN = `1${`${Date.now()}`.slice(-8)}`; // UID の成分は 0 で始められない
const SLOW_IMAGES = Number(process.env.SEND_SLOW_IMAGES ?? 60);
// 出力に混ざっていないかを文字列で調べるので、ほかに現れないアドレス（loopback の中）にする
const FAST = { aeTitle: "SENDFAST", host: "127.0.0.77", port: Number(process.env.SEND_FAST_PORT ?? 19625) };
const SLOW = { aeTitle: "SENDSLOW", host: "127.0.0.78", port: Number(process.env.SEND_SLOW_PORT ?? 19626) };
const DOWN = { aeTitle: "SENDDOWN", host: "127.0.0.79", port: Number(process.env.SEND_DOWN_PORT ?? 19627) };

let passed = 0;
const failures: string[] = [];
const unmet: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond || detail === undefined ? "" : " " + JSON.stringify(detail).slice(0, 700)}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// 合成の DICOM。argv: 出力先, 患者 ID, 患者名, UID の根, シリーズ数, 1 シリーズの枚数, モダリティ
const MAKE = `
import sys, os, pydicom
from pydicom.dataset import Dataset, FileMetaDataset
out, pid, name, root, ns, ni, mod = sys.argv[1:8]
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
        ds.StudyDate, ds.StudyDescription, ds.SeriesDescription = '20260105', 'SYNTH SEND', f'SYNTH SERIES {s}'
        ds.Modality, ds.SeriesNumber, ds.InstanceNumber = mod, s, i
        ds.Rows = ds.Columns = 16
        ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, 'MONOCHROME2'
        ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 0
        ds.PixelData = bytes(512)
        ds.save_as(os.path.join(out, f'{s}-{i}.dcm'), enforce_file_format=True)
`;
const py = (code: string, ...args: string[]) => execFileSync("python3", ["-I", "-c", code, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

interface Syn { key: string; dir: string; pid: string; name: string; uid: string; count: number; modality: string }
function synth(key: string, n: number, series: number, per: number, modality: string): Syn {
  const s = { key, dir: path.join(OUT_DIR, "data", key), pid: `SYNSEND-${RUN}-${n}`, name: `SYNTH^SEND${key.toUpperCase()}${n}`, uid: `1.2.826.0.1.3680043.10.4.${RUN}.${n}`, count: series * per, modality };
  py(MAKE, s.dir, s.pid, s.name, s.uid, String(series), String(per), modality);
  return s;
}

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

type Job = { jobId: string; state: string; error?: string; total?: number; sent?: number; failed?: number };

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const userData = path.join(OUT_DIR, "userdata");
  fs.mkdirSync(userData, { recursive: true });

  const A = synth("a", 1, 2, 3, "CT"); // 6 枚
  const B = synth("b", 2, 1, 4, "MR"); // 4 枚
  const C = synth("c", 3, 1, SLOW_IMAGES, "CT"); // 遅い相手へ送って中止する
  const D = synth("d", 4, 1, 5, "CT"); // 送らない検査（届かないことの対照）
  const all = [A, B, C, D];

  const fast = new Receiver(FAST);
  const slow = new Receiver(SLOW, 150);
  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  let mcp: McpStdio | null = null;
  const replies: string[] = [];
  const dialogs: string[] = [];
  try {
    await fast.start();
    await slow.start();
    check((await listening(DOWN.host, DOWN.port)) === false, "準備: 止まっている相手の port は閉じている");
    await d.start();
    const page = d.page;
    const base = `http://127.0.0.1:${d.ports.http}`;
    const api = async <T>(p: string, init?: RequestInit): Promise<T> => {
      const r = await fetch(`${base}${p}`, { ...init, headers: { "content-type": "application/json" } });
      if (!r.ok) throw new Error(`${p} → ${r.status}`);
      return (await r.json()) as T;
    };
    await resetDb(d.ports.http);
    for (const s of all) {
      const r = await importPaths(d.ports.http, [s.dir]);
      check(r.imported === s.count, `準備: ${s.key} ${s.count} 枚を取り込んだ`, r);
    }
    await api("/api/settings", { method: "PUT", body: JSON.stringify({ "dicom.remoteAes": JSON.stringify([FAST, SLOW, DOWN].map((a) => ({ ...a, tls: false }))) }) });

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
    const winSize = () => d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
    const size0 = await winSize();
    check(size0[0] === 1280 && size0[1] === 900, "窓の大きさを 1280x900 に戻した", size0);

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
    mcp = McpStdio.fromRepo(endpoint, "dicom-send-check");
    await script([0]);
    await mcp.init();
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await mcp!.call(name, args, 150_000);
      if (TOOLS.includes(name)) replies.push(r.text);
      return r;
    };
    const status = async (jobId: string) => (await call("dicom_send_status", { jobId })).json as Job;
    const wait = async (jobId: string, ms = 120_000) => {
      for (const end = Date.now() + ms; Date.now() < end;) {
        const j = await status(jobId);
        if (!j || !["awaiting-user", "running"].includes(j.state)) return j;
        await sleep(500);
      }
      throw new Error("ジョブが終わりません");
    };
    const submit = async (destination: string, studies: string[]) => {
      const r = await call("send_dicom_studies", { destination, studies });
      if (r.isError) throw new Error(`send_dicom_studies: ${r.text}`);
      return r.json as Job;
    };
    const sopsInDb = async (studyUid: string) => {
      const series = await api<{ seriesInstanceUid: string }[]>(`/api/studies/${studyUid}/series`);
      const out: string[] = [];
      for (const s of series) out.push(...(await api<{ sopInstanceUid: string }[]>(`/api/studies/${studyUid}/series/${s.seriesInstanceUid}/instances`)).map((i) => i.sopInstanceUid));
      return out.sort();
    };

    console.log("[A] 許可の前");
    const before = await names();
    check(before.includes("search_studies") && TOOLS.every((n) => !before.includes(n)), "3 ツールが一覧に無い", before);
    const jid = `dsj_${"0".repeat(32)}`;
    for (const [n, a] of [["send_dicom_studies", { destination: `ae_${"0".repeat(16)}`, studies: ["st_0000000000000000"] }], ["dicom_send_status", { jobId: jid }], ["dicom_send_cancel", { jobId: jid }]] as const) {
      const r = await call(n, a);
      check(r.isError && /dicom-send-disabled/.test(r.text), `${n} は dicom-send-disabled`, r.text);
    }
    const othersOn = ["mcp-allowDbTransfer", "mcp-allowPacsQuery"];
    for (const id of othersOn) {
      await script([0]);
      await page.getByTestId(id).click();
      await page.waitForFunction((t) => (document.querySelector(`[data-testid="${t}"]`) as HTMLInputElement | null)?.checked === true, id, { timeout: 10_000 });
    }
    check((await names()).every((n) => !TOOLS.includes(n)), "対照: 照会・書き出しの許可をオンにしても、送信の 3 ツールは出ない");

    console.log("[B] 設定画面で許可");
    const box = page.getByTestId("mcp-allowDicomSend");
    check((await box.isChecked()) === false, "既定はオフ");
    await script([1]); // 確認で［やめる］
    await box.click();
    await page.waitForTimeout(1000);
    check((await box.isChecked()) === false && (await names()).every((n) => !TOOLS.includes(n)), "確認を取り消すとオンにならず、ツールも出ない（負例）");
    await shown();
    await script([0]);
    await box.click();
    await page.waitForFunction(() => (document.querySelector('[data-testid="mcp-allowDicomSend"]') as HTMLInputElement | null)?.checked === true, undefined, { timeout: 10_000 });
    const enableText = (await shown()).join("\n");
    fs.writeFileSync(path.join(SHOT_DIR, "confirm-enable.txt"), enableText);
    check(/この PC の外へ出ます/.test(enableText) && /取り戻せません/.test(enableText) && /匿名化せず/.test(enableText), "許可の確認の文面に、PC の外へ出る・取り戻せない・匿名化しないがある", enableText);
    await box.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOT_DIR, "settings-mcp.png") });
    const after = await names();
    check(TOOLS.every((n) => after.includes(n)), "3 ツールが一覧に出る");
    const desc = ((await mcp.request("tools/list")).result as { tools: { name: string; description: string }[] }).tools.find((t) => t.name === "send_dicom_studies")!.description;
    check(/取り戻せない/.test(desc) && /ホスト名・ポートは指定できず/.test(desc), "ツールの説明に、取り戻せない・ホスト名とポートは指定できないがある");

    console.log("[C] 宛先の一覧");
    const dests = ((await call("list_dicom_destinations")).json as { destinations: { destination: string; aeTitle: string }[] }).destinations;
    const dest = (ae: string) => dests.find((x) => x.aeTitle === ae)!.destination;
    check(dests.length === 3 && /^ae_[0-9a-f]{16}$/.test(dest(FAST.aeTitle)), "登録した 3 つの宛先が札で出る", dests);
    const listText = JSON.stringify(dests);
    check(![FAST, SLOW, DOWN].some((a) => listText.includes(a.host) || listText.includes(String(a.port))), "一覧に host・port が出ない");

    let found = (await call("search_studies", { limit: 50 })).json as { study: string; numberOfInstances: number }[];
    const handle = (s: Syn) => found.find((x) => x.numberOfInstances === s.count)!.study;
    check(new Set(all.map((s) => s.count)).size === all.length && all.every((s) => !!handle(s)), "手元の検査の札を枚数で引ける");
    const sopsA = await sopsInDb(A.uid);
    const sopsB = await sopsInDb(B.uid);
    check(sopsA.length === A.count && sopsB.length === B.count, "照合の元: DB の SOP UID の集合", [sopsA.length, sopsB.length]);

    console.log("[D] 断る・答えない");
    for (const [label, answers] of [["断る", [1]], ["答えない（既定の取り消し）", []], ["答えが遅れて取り消し", [-1]]] as const) {
      await script([...answers]);
      const j = await submit(dest(FAST.aeTitle), [handle(A)]);
      check(j.state === "awaiting-user" && /^dsj_[0-9a-f]{32}$/.test(j.jobId), `${label}: すぐ jobId`, j);
      const end = await wait(j.jobId);
      await sleep(1500);
      check(end.state === "declined" && fast.sops().length === 0, `${label}: declined で、相手に 1 枚も届かない`, { end, got: fast.sops().length });
      await shown();
    }

    console.log("[E] 許可して送る");
    await script([0]);
    const e1 = await submit(dest(FAST.aeTitle), [handle(A)]);
    const e1end = await wait(e1.jobId);
    check(e1end.state === "done" && e1end.total === A.count && e1end.sent === A.count && e1end.failed === 0, "done・total・sent が検査の枚数と一致", e1end);
    check(JSON.stringify(fast.sops()) === JSON.stringify(sopsA), "相手が受け取った SOP UID の集合が、送った検査の集合と一致", { got: fast.sops().length, want: sopsA.length });
    check(!fast.sops().some((u) => u.startsWith(D.uid) || u.startsWith(B.uid)), "送っていない検査は届かない");
    const dialogE = (await shown()).join("\n");
    check(dialogE.includes(`${FAST.host}:${FAST.port}`) && dialogE.includes(FAST.aeTitle) && dialogE.includes(A.pid) && dialogE.includes(A.name) && /元のまま送ります（匿名化しません）/.test(dialogE) && /送った画像は取り戻せません/.test(dialogE) && /検査 1 件（患者 1 人・6 枚）/.test(dialogE), "確認に、宛先・接続先・患者・注意が出る", dialogE.slice(0, 400));
    fs.writeFileSync(path.join(SHOT_DIR, "confirm-send.txt"), dialogE);
    // 2 件（重複の札を含む）
    fast.clear();
    await script([0]);
    const e2 = await submit(dest(FAST.aeTitle), [handle(A), handle(B), handle(A)]);
    const e2end = await wait(e2.jobId);
    check(e2end.state === "done" && e2end.total === A.count + B.count && e2end.sent === A.count + B.count && JSON.stringify(fast.sops()) === JSON.stringify([...sopsA, ...sopsB].sort()), "2 件（重複を含む）: 重複は除かれ、集合が一致", { e2end, got: fast.sops().length });
    check(/検査 2 件（患者 2 人・10 枚）/.test((await shown()).join("\n")), "確認の件数・枚数は重複を除いた値");

    console.log("[F] 拒否（確認も出ない）");
    const calls0 = fast.sops().length;
    await script([0]);
    const refuse: [string, Record<string, unknown>, RegExp][] = [
      ["偽の宛先の札", { destination: `ae_${"0".repeat(16)}`, studies: [handle(A)] }, /unknown-destination/],
      ["AE 名そのもの", { destination: FAST.aeTitle, studies: [handle(A)] }, /unknown-destination/],
      ["偽の検査の札", { destination: dest(FAST.aeTitle), studies: ["st_0000000000000000"] }, /unknown-handle:studies/],
      ["生の検査 UID", { destination: dest(FAST.aeTitle), studies: [A.uid] }, /unknown-handle:studies/],
      ["host の引数", { destination: dest(FAST.aeTitle), studies: [handle(A)], host: "10.0.0.1" }, /unknown-arg:host/],
      ["port の引数", { destination: dest(FAST.aeTitle), studies: [handle(A)], port: 104 }, /unknown-arg:port/],
      ["AE 名の引数", { destination: dest(FAST.aeTitle), studies: [handle(A)], aeTitle: "X" }, /unknown-arg:aeTitle/],
      ["21 件", { destination: dest(FAST.aeTitle), studies: Array.from({ length: 21 }, () => handle(A)) }, /bad-arg:studies/],
      ["0 件", { destination: dest(FAST.aeTitle), studies: [] }, /bad-arg:studies/],
    ];
    for (const [label, args, re] of refuse) {
      const r = await call("send_dicom_studies", args);
      check(r.isError && re.test(r.text), `${label}は拒否`, r.text);
    }
    const f2 = await call("dicom_send_status", { jobId: "dsj_" + "1".repeat(32) });
    check(f2.isError && /job-not-found/.test(f2.text), "知らない jobId は job-not-found", f2.text);
    check((await shown()).length === 0 && fast.sops().length === calls0, "拒否では確認が出ず、相手に何も届かない");

    console.log("[G] 同時の依頼は busy");
    fast.clear();
    await script([-1]);
    const g1 = await submit(dest(FAST.aeTitle), [handle(A)]);
    await sleep(500);
    const g2 = await call("send_dicom_studies", { destination: dest(FAST.aeTitle), studies: [handle(B)] });
    check(g2.isError && /busy/.test(g2.text), "確認待ちの間の 2 件目は busy", g2.text);
    const g3 = await call("export_dicom_studies", { studies: [handle(B)] });
    check(g3.isError && /busy/.test(g3.text), "書き出しも busy（互いに重ならない）", g3.text);
    check((await wait(g1.jobId)).state === "declined", "1 件目は declined で終わる");
    await shown();
    await script([0]);
    const g4 = await submit(dest(FAST.aeTitle), [handle(B)]);
    check((await wait(g4.jobId)).state === "done", "終わった後は次を受ける");
    await shown();

    console.log("[H] 途中で中止");
    slow.clear();
    await script([0]);
    const h1 = await submit(dest(SLOW.aeTitle), [handle(C)]);
    let s1: Job = await status(h1.jobId);
    for (const end = Date.now() + 60_000; (s1.sent ?? 0) < 3 && Date.now() < end; await sleep(300)) s1 = await status(h1.jobId);
    check(s1.state === "running" && (s1.sent ?? 0) >= 3 && (s1.sent ?? 0) < C.count, "中止の前に、running で数枚が送れている", s1);
    const cancelRes = await call("dicom_send_cancel", { jobId: h1.jobId });
    check(!cancelRes.isError, "中止の依頼が通る", cancelRes.text);
    const h1end = await wait(h1.jobId);
    const got1 = slow.sops().length;
    await sleep(4000);
    const got2 = slow.sops().length;
    check(h1end.state === "cancelled" && got1 === got2 && got2 === h1end.sent && (h1end.sent ?? 0) < C.count && (h1end.sent ?? 0) > 0, "cancelled。以後増えず、受信数と sent が一致", { h1end, got1, got2 });
    await shown();
    const again = await call("dicom_send_cancel", { jobId: h1.jobId });
    check(!again.isError && (again.json as Job).state === "cancelled", "終わったジョブへの中止は何も起こさない（状態は cancelled のまま）", again.text);

    console.log("[I] 相手が止まっている・途中で止まる");
    await script([0]);
    const i1 = await submit(dest(DOWN.aeTitle), [handle(A)]);
    const i1end = await wait(i1.jobId);
    check(i1end.state === "failed" && i1end.error === "connect-failed" && (i1end.sent ?? 0) === 0, "止まっている相手: failed・connect-failed・sent 0", i1end);
    await shown();
    slow.clear();
    await script([0]);
    const i2 = await submit(dest(SLOW.aeTitle), [handle(C)]);
    let s2: Job = await status(i2.jobId);
    for (const end = Date.now() + 60_000; (s2.sent ?? 0) < 3 && Date.now() < end; await sleep(300)) s2 = await status(i2.jobId);
    await slow.stop(); // 起動した PID だけ止める
    const i2end = await wait(i2.jobId, 180_000);
    check(["incomplete"].includes(i2end.state) && (i2end.sent ?? 0) >= 3 && (i2end.sent ?? 0) < C.count, "途中で相手が止まる: incomplete・一部だけ送れた", i2end);
    check(i2end.state !== "done", "途中で止まったものを done と言わない");
    await shown();

    console.log("[J] 患者情報を返す設定でも、結果に患者の値が出ない");
    await script([0]);
    const on = await page.evaluate(() => (window as unknown as { graphyDesktop: { setMcp(x: unknown): Promise<{ ok: boolean }> } }).graphyDesktop.setMcp({ includePhi: true }));
    check(on.ok, "患者情報を返す設定にできる");
    await shown();
    // 設定を変えると札の鍵が変わるので、引き直す（古い札は使えない）
    const stale = await call("send_dicom_studies", { destination: dest(FAST.aeTitle), studies: [handle(A)] });
    check(stale.isError && /unknown-handle:studies/.test(stale.text), "設定を変える前の札は、変えた後は使えない");
    const probe = (await call("search_studies", { limit: 50 })).json as { study: string; patientName?: string; patientId?: string }[];
    found = probe as unknown as typeof found;
    check(probe.some((s) => s.patientName === A.name), "対照: 患者情報オンでは、検索には患者名が出る（照合する値が実在する）");
    fast.clear();
    await script([0]);
    const j1 = await submit(dest(FAST.aeTitle), [handle(A)]);
    const j1end = await wait(j1.jobId);
    check(j1end.state === "done" && j1end.sent === A.count, "患者情報オンの送信が done", j1end);
    const j1dialog = (await shown()).join("\n");
    check(j1dialog.includes(A.pid) && j1dialog.includes(A.name), "確認には患者の値が出る（利用者だけが読む）");
    const jtexts = [JSON.stringify(j1), JSON.stringify(j1end)];
    check(!jtexts.some((t) => t.includes(A.pid) || t.includes(A.name) || t.includes(A.uid) || t.includes(FAST.host)), "結果に患者の値・UID・接続先が無い", jtexts);

    console.log("[K] 漏れの照合");
    await sleep(1000);
    const audit = fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8");
    const rows = audit.split("\n").filter((l) => /"tool":"(send_dicom_studies|dicom_send_)|"event":"dicom-send"/.test(l)).map((l) => JSON.parse(l) as { event: string; tool?: string; outcome: string; destination?: string; count?: number });
    const sig = rows.filter((r) => r.event === "dicom-send").map((r) => `${r.destination}:${r.outcome}:${r.count}`);
    check(sig.filter((x) => x === `${FAST.aeTitle}:declined:0`).length === 4 && sig.includes(`${FAST.aeTitle}:done:${A.count}`) && sig.includes(`${FAST.aeTitle}:done:${A.count + B.count}`) && sig.includes(`${SLOW.aeTitle}:cancelled:${h1end.sent}`) && sig.includes(`${DOWN.aeTitle}:failed-connect-failed:0`) && sig.some((x) => x.startsWith(`${SLOW.aeTitle}:incomplete`)), "監査に宛先の AE 名・結果・送れた枚数が残る", sig);
    const forbidden = [FAST.host, SLOW.host, DOWN.host, String(FAST.port), String(SLOW.port), String(DOWN.port), OUT_DIR, ...all.flatMap((s) => [s.pid, s.name, s.uid])];
    const seen = dialogs.join("\n");
    const present = seen.includes(`${FAST.host}:${FAST.port}`) && seen.includes(A.pid) && seen.includes(A.name) && sopsA.every((u) => u.startsWith(A.uid));
    check(present, "照合の前提: 接続先・患者の値・UID が、確認の文面と DB に実在する");
    const hay: Record<string, string> = { replies: replies.join("\n"), audit, stderr: mcp.stderr };
    const hits = Object.entries(hay).flatMap(([k, v]) => forbidden.filter((s) => v.includes(s)).map((s) => `${k}:${s.length > 20 ? s.slice(0, 12) + "…" : s}`));
    check(replies.length > 30 && rows.length >= 15 && hits.length === 0, `応答 ${replies.length} 件・監査 ${rows.length} 行・中継の出力に、接続先・患者の値・UID・場所が 0 件`, hits.slice(0, 10));
    check(!/"(host|port|messages)"/.test(replies.join("\n")), "応答に host・port・messages のキーが無い");

    if (process.env.REAL_DIALOG_SHOT === "1") {
      console.log("[L] 本物の確認ダイアログ");
      await d.app.evaluate(({ dialog }) => {
        (dialog as unknown as { showMessageBox: unknown }).showMessageBox = (globalThis as unknown as { __real: unknown }).__real;
      });
      await page.keyboard.press("Escape");
      fast.clear();
      const job = await submit(dest(FAST.aeTitle), [handle(A), handle(B)]);
      await sleep(2500);
      const shot = path.join(SHOT_DIR, "dialog-send.png");
      shootRoot(shot);
      const dim = py("import sys\nfrom PIL import Image\nprint(*Image.open(sys.argv[1]).size)", shot).trim();
      check(dim === "1600 1000", "撮影の大きさが 1600x1000", dim);
      const ids = execFileSync("xdotool", ["search", "--onlyvisible", "--name", "外部 AI クライアントの操作の確認"], { encoding: "utf8" }).trim().split("\n");
      execFileSync("xdotool", ["windowfocus", "--sync", ids[0]]);
      execFileSync("xdotool", ["key", "Escape"]);
      const end = await wait(job.jobId);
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
