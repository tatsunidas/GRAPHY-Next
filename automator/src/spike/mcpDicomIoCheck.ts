/*
 * MCP の DICOM の書き出し・フォルダからの取り込みを、実アプリ（Electron）と実際の中継（desktop/mcpCli.js・stdio）で通す。
 * データはすべて合成（その場で pydicom で作り、実行のたびに UID を新しくする）。
 *
 *   A 許可の前: 4 ツールが一覧に無く、呼ぶと transfer-disabled
 *   B 設定画面のチェックで許可
 *   C 書き出し（フォルダ・ZIP・Viewer 同梱）: 出力の SOP UID の集合が DB と一致
 *   D 取り消し・フォルダを選ばない → 何も書かれない
 *   E 書き出しの中止: 出力ができ始めてから中止 → 残らない。実行中の 2 件目は busy
 *   F 取り込み: 件数・札が API と一致。同じ UID は上書き。中止すると取り込み済みが残る
 *   G 画面側（backend の同じジョブ API）が動いている間の依頼は、順番待ち（running・件数 0）
 *   H 応答・監査・中継の stderr に、場所・出力名・患者の値・生の UID が 0 件（先に、実在することを確かめる）
 *   I REAL_DIALOG_SHOT=1（Xvfb の中だけ）: 本物の確認ダイアログを撮り、Esc で取り消す
 *
 * 前提: backend jar（今のビルド）と desktop/mcp/run.cjs（frontend の build:mcp）。
 *
 * 実行（専用ポート・前景。仮想ディスプレイ）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19570 GRAPHY_AUTOMATOR_SCP_PORT=19571 GRAPHY_AUTOMATOR_VITE_PORT=19573 \
 *     REAL_DIALOG_SHOT=1 SHOT_DIR=<撮影先> timeout 900 xvfb-run -a -s "-screen 0 1600x1000x24" npx tsx src/spike/mcpDicomIoCheck.ts
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mcp-dicom-io");
const SHOT_DIR = process.env.SHOT_DIR ?? OUT_DIR;
const TOOLS = ["export_dicom_studies", "import_dicom_folder", "dicom_io_status", "dicom_io_cancel"];
const BIG = Number(process.env.IO_BIG ?? 6000);
const RUN = `${Date.now()}`.slice(-9);
// 画面側のジョブ役。順番待ちを観測できる長さ（問い合わせ 1 回の間隔より十分長い）が要る
const SCREEN = Number(process.env.IO_SCREEN ?? 40000);

let passed = 0;
const failures: string[] = [];
const unmet: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond || detail === undefined ? "" : " " + JSON.stringify(detail).slice(0, 700)}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// 合成の DICOM。argv: 出力先, 患者 ID, 患者名, UID の根, シリーズ数, 1 シリーズの枚数, シリーズ説明
const MAKE = `
import sys, os, pydicom
from pydicom.dataset import Dataset, FileMetaDataset
out, pid, name, root, ns, ni, desc = sys.argv[1:8]
os.makedirs(out, exist_ok=True)
for s in range(1, int(ns) + 1):
    for i in range(1, int(ni) + 1):
        ds = Dataset()
        m = FileMetaDataset()
        m.MediaStorageSOPClassUID = '1.2.840.10008.5.1.4.1.1.7'
        m.MediaStorageSOPInstanceUID = f'{root}.{s}.{i}'
        m.TransferSyntaxUID = '1.2.840.10008.1.2.1'
        ds.file_meta = m
        ds.SOPClassUID = m.MediaStorageSOPClassUID
        ds.SOPInstanceUID = m.MediaStorageSOPInstanceUID
        ds.PatientID, ds.PatientName = pid, name
        ds.StudyInstanceUID, ds.SeriesInstanceUID = f'{root}', f'{root}.{s}'
        ds.StudyDate, ds.StudyDescription, ds.SeriesDescription = '20260101', 'SYNTH IO', desc
        ds.Modality, ds.SeriesNumber, ds.InstanceNumber = 'OT', s, i
        ds.Rows = ds.Columns = 16
        ds.SamplesPerPixel, ds.PhotometricInterpretation = 1, 'MONOCHROME2'
        ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 16, 15, 0
        ds.PixelData = bytes(512)
        ds.save_as(os.path.join(out, f'{s}-{i}.dcm'), enforce_file_format=True)
`;
// フォルダか ZIP の中の DICOM の SOP UID（DICOMDIR を除く）
const SOPS = `
import sys, os, io, json, zipfile, pydicom
p = sys.argv[1]
def sop(f):
    return str(pydicom.dcmread(f, stop_before_pixels=True).SOPInstanceUID)
out = []
if os.path.isdir(p):
    for d, _, fs in os.walk(os.path.join(p, 'DICOM')):
        out += [sop(os.path.join(d, f)) for f in fs]
else:
    with zipfile.ZipFile(p) as z:
        out = [sop(io.BytesIO(z.read(n))) for n in z.namelist() if n.startswith('DICOM/') and not n.endswith('/')]
print(json.dumps(sorted(out)))
`;
const py = (code: string, ...args: string[]) => execFileSync("python3", ["-I", "-c", code, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

const data = path.join(OUT_DIR, "data");
const dests = path.join(OUT_DIR, "dest");
interface Syn { dir: string; pid: string; name: string; uid: string; count: number }
function synth(key: string, n: number, series: number, per: number, desc = "ORIGINAL DESC"): Syn {
  const s = { dir: path.join(data, `src-${key}`), pid: `SYNIO-${RUN}-${n}`, name: `SYNTH^IOPATIENT${n}`, uid: `1.2.826.0.1.3680043.10.1.${RUN}.${n}`, count: series * per };
  py(MAKE, s.dir, s.pid, s.name, s.uid, String(series), String(per), desc);
  return s;
}
const walk = (d: string): string[] => (fs.existsSync(d) ? (fs.readdirSync(d, { recursive: true }) as string[]) : []);
const dest = (name: string) => {
  const p = path.join(dests, `SECRETDEST-${RUN}-${name}`);
  fs.mkdirSync(p, { recursive: true });
  return p;
};

type Job = { jobId: string; kind: string; state: string; error?: string; total?: number; processed?: number; imported?: number; skipped?: number; failed?: number; studies?: string[] };

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const userData = path.join(OUT_DIR, "userdata");
  fs.mkdirSync(userData, { recursive: true });

  const small = synth("small", 1, 2, 3);
  const big = synth("big", 2, 1, BIG);
  const inc = synth("incoming", 3, 1, 4);
  const zipped = synth("zipped", 4, 1, 2);
  const bigIn = synth("bigin", 5, 1, BIG);
  const screen = synth("screen", 6, 1, SCREEN);
  const queued = synth("queued", 7, 1, 2);
  // 取り込みのフォルダ: DICOM 4 + ZIP の中の 2 + DICOM でないファイル 1
  execFileSync("python3", ["-I", "-c", "import sys,shutil; shutil.make_archive(sys.argv[1], 'zip', sys.argv[2])", path.join(inc.dir, "more"), zipped.dir]);
  fs.writeFileSync(path.join(inc.dir, "memo.txt"), "not a dicom");

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  let mcp: McpStdio | null = null;
  const replies: string[] = [];
  try {
    await d.start();
    const page = d.page;
    const base = `http://127.0.0.1:${d.ports.http}`;
    const api = async <T>(p: string, init?: RequestInit): Promise<T> => {
      const r = await fetch(`${base}${p}`, { ...init, headers: { "content-type": "application/json" } });
      if (!r.ok) throw new Error(`${p} → ${r.status}`);
      return (await r.json()) as T;
    };
    await resetDb(d.ports.http);
    for (const s of [small, big]) {
      const r = await importPaths(d.ports.http, [s.dir]);
      check(r.imported === s.count, `準備: 合成データ ${s.count} 枚を取り込んだ`, r);
    }

    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await page.evaluate(() => localStorage.setItem("graphy.locale", "ja"));
    await page.reload();
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await page.waitForTimeout(2000);
    await dismissStartupDialogs(page);

    // 確認とフォルダ選択の差し替え。__answers の先頭から答える（尽きたら取り消し）。本物は __real に残す
    await d.app.evaluate(({ dialog, BrowserWindow }) => {
      const g = globalThis as unknown as { __shown: string[]; __answers: number[]; __folder: string | null; __titles: string[]; __real: { box: unknown; open: unknown } };
      g.__shown = []; g.__answers = []; g.__folder = null; g.__titles = [];
      const dd = dialog as unknown as { showMessageBox: unknown; showOpenDialog: unknown };
      g.__real = { box: dd.showMessageBox, open: dd.showOpenDialog };
      dd.showMessageBox = async (...args: unknown[]) => {
        const o = args[args.length - 1] as { title?: string; message?: string; detail?: string; cancelId?: number };
        g.__shown.push(`〔${o.title}〕\n${o.message}\n${o.detail}`);
        return { response: g.__answers.length ? g.__answers.shift() : (o.cancelId ?? 1) };
      };
      dd.showOpenDialog = async (...args: unknown[]) => {
        g.__titles.push(String((args[args.length - 1] as { title?: string }).title));
        return g.__folder ? { canceled: false, filePaths: [g.__folder] } : { canceled: true, filePaths: [] };
      };
      const w = BrowserWindow.getAllWindows()[0];
      w.unmaximize();
      w.setSize(1280, 900);
    });
    const script = (answers: number[], folder: string | null) => d.app.evaluate((_e, v) => {
      const g = globalThis as unknown as { __answers: number[]; __folder: string | null; __shown: string[]; __titles: string[] };
      g.__answers = [...v.answers]; g.__folder = v.folder; g.__shown = []; g.__titles = [];
    }, { answers, folder });
    const shown = () => d.app.evaluate(() => (globalThis as unknown as { __shown: string[] }).__shown);
    const titles = () => d.app.evaluate(() => (globalThis as unknown as { __titles: string[] }).__titles);

    await page.getByTestId("mainscreen-menu-system").click();
    await page.getByTestId("menu-item-settings").click();
    await page.getByTestId("settings-dialog").waitFor({ state: "visible", timeout: 10_000 });
    await page.getByTestId("settings-cat-mcp").click();
    const box = page.getByTestId("mcp-allowDbTransfer");
    const enable = page.getByTestId("mcp-enabled");
    await enable.waitFor({ state: "visible", timeout: 10_000 });
    await script([0], null);
    await enable.click();
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await sleep(200);
    check(fs.existsSync(endpoint), "受け口が待ち受ける");
    mcp = McpStdio.fromRepo(endpoint, "dicom-io-check");
    await script([0], null);
    await mcp.init();
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await mcp!.call(name, args);
      replies.push(r.text);
      return r;
    };
    const status = async (jobId: string) => (await call("dicom_io_status", { jobId })).json as Job;
    const wait = async (jobId: string) => {
      for (const end = Date.now() + 5 * 60_000; Date.now() < end;) {
        const j = await status(jobId);
        if (!j || !["awaiting-user", "running"].includes(j.state)) return j;
        await sleep(700);
      }
      throw new Error("ジョブが終わりません");
    };
    const submit = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await call(name, args);
      if (r.isError) throw new Error(`${name}: ${r.text}`);
      return r.json as Job;
    };

    console.log("[A] 許可の前");
    const before = await names();
    check(before.includes("search_studies") && TOOLS.every((n) => !before.includes(n)), "4 ツールが一覧に無い", before);
    const jid = `dio_${"0".repeat(32)}`;
    for (const [n, a] of [["export_dicom_studies", { studies: ["st_0000000000000000"] }], ["import_dicom_folder", {}], ["dicom_io_status", { jobId: jid }], ["dicom_io_cancel", { jobId: jid }]] as const) {
      const r = await call(n, a);
      check(r.isError && /transfer-disabled/.test(r.text), `${n} は transfer-disabled`, r.text);
    }

    console.log("[B] 設定画面で許可");
    await script([0], null);
    await box.click();
    await page.waitForFunction(() => (document.querySelector('[data-testid="mcp-allowDbTransfer"]') as HTMLInputElement | null)?.checked === true, undefined, { timeout: 10_000 });
    const enableText = (await shown()).join("\n");
    check(/DICOM の書き出し・フォルダからの取り込み/.test(enableText) && /同じ UID の画像を上書き/.test(enableText), "許可の確認の文面に、書き出し・取り込みと上書きがある", enableText);
    fs.writeFileSync(path.join(SHOT_DIR, "confirm-enable.txt"), enableText);
    await box.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOT_DIR, "settings-mcp.png") });
    await page.locator('[data-testid="mcp-privacy-notice"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOT_DIR, "settings-mcp-privacy.png") });
    check((await names()).filter((n) => TOOLS.includes(n)).length === 4, "4 ツールが一覧に出る");

    interface St { studyInstanceUid: string; patientId: string; numberOfInstances: number }
    const studies = () => api<St[]>("/api/studies");
    const handleOf = async (count: number) => {
      const found = (await call("search_studies", { limit: 50 })).json as { study: string; numberOfInstances: number }[];
      return found.find((s) => s.numberOfInstances === count)!.study;
    };
    const sopsInDb = async (studyUid: string) => {
      const series = await api<{ seriesInstanceUid: string }[]>(`/api/studies/${studyUid}/series`);
      const all: string[] = [];
      for (const s of series) all.push(...(await api<{ sopInstanceUid: string }[]>(`/api/studies/${studyUid}/series/${s.seriesInstanceUid}/instances`)).map((i) => i.sopInstanceUid));
      return all.sort();
    };
    const smallH = await handleOf(small.count);
    const bigH = await handleOf(big.count);

    console.log("[C] 書き出し");
    const inDb = await sopsInDb(small.uid);
    check(inDb.length === small.count, "照合の元: DB に SOP UID がある", inDb.length);
    const d1 = dest("folder");
    await script([0], d1);
    const first = await submit("export_dicom_studies", { studies: [smallH] });
    check(first.state === "awaiting-user" && /^dio_/.test(first.jobId), "すぐ jobId が返る", first);
    const j1 = await wait(first.jobId);
    check(j1.state === "done" && j1.total === small.count && j1.processed === small.count, "フォルダへの書き出しが done・件数一致", j1);
    const exportText = (await shown()).join("\n");
    fs.writeFileSync(path.join(SHOT_DIR, "confirm-export.txt"), exportText);
    check(exportText.includes(small.pid) && exportText.includes(small.name) && /暗号化されません/.test(exportText) && /6 枚/.test(exportText), "確認の本文に患者・枚数・注意", exportText);
    check((await titles()).join() === "DICOM の書き出し先のフォルダを選ぶ", "書き出し先の選択は 1 回", await titles());
    check(fs.readdirSync(d1).join() === small.pid, "出力の名前は患者 ID（漏れの照合の対象が実在）", fs.readdirSync(d1));
    check(JSON.stringify(JSON.parse(py(SOPS, path.join(d1, small.pid)))) === JSON.stringify(inDb), "出力の SOP UID の集合が DB と一致（フォルダ）");

    const d2 = dest("zip");
    await script([0], d2);
    const j2 = await wait((await submit("export_dicom_studies", { studies: [smallH], zip: true })).jobId);
    check(j2.state === "done" && fs.readdirSync(d2).join() === `${small.pid}.zip`, "ZIP が 1 つできる", fs.readdirSync(d2));
    check(JSON.stringify(JSON.parse(py(SOPS, path.join(d2, `${small.pid}.zip`)))) === JSON.stringify(inDb), "出力の SOP UID の集合が DB と一致（ZIP）");

    const d3 = dest("viewer");
    await script([0], d3);
    const j3 = await wait((await submit("export_dicom_studies", { studies: [smallH], includeViewer: true })).jobId);
    if (!process.env.GRAPHY_AUTOMATOR_BACKEND_JAR && j3.error === "export-failed") {
      // frontend.skip で作った jar にはビューアの成果物が無く、backend は書き出しを失敗にする
      check(j3.state === "failed" && walk(d3).length === 0, "ビューアの無い jar: export-failed で、出力が残らない", j3);
      unmet.push("Viewer の同梱: この jar に成果物が無い（成果物を足した jar を GRAPHY_AUTOMATOR_BACKEND_JAR で指定する）");
    } else {
      check(j3.state === "done" && fs.existsSync(path.join(d3, small.pid, "DICOMDIR")) && fs.existsSync(path.join(d3, small.pid, "VIEWER", "index.html")), "Viewer 同梱では DICOMDIR と VIEWER/index.html が付く", { j3, files: walk(d3).slice(0, 20) });
    }

    console.log("[D] 取り消し");
    const d4 = dest("declined");
    await script([1], d4);
    const k1 = await wait((await submit("export_dicom_studies", { studies: [smallH] })).jobId);
    check(k1.state === "declined" && walk(d4).length === 0 && (await titles()).length === 0, "確認で断ると、フォルダ選択も書き出しも無い", k1);
    await script([0], null);
    const k2 = await wait((await submit("export_dicom_studies", { studies: [smallH] })).jobId);
    check(k2.state === "declined" && (await titles()).length === 1, "フォルダを選ばなければ declined", k2);
    const bad = await call("export_dicom_studies", { studies: [small.uid] });
    check(bad.isError && /unknown-handle/.test(bad.text), "生の UID は通らない", bad.text.replaceAll(small.uid, "<uid>"));
    const arg = await call("export_dicom_studies", { studies: [smallH], destination: "/tmp" });
    check(arg.isError && /unknown-arg/.test(arg.text), "出力先の引数は受けない", arg.text);

    console.log("[E] 書き出しの中止");
    const d5 = dest("cancel");
    await script([0], d5);
    const c = await submit("export_dicom_studies", { studies: [bigH] });
    let seen = 0;
    for (const end = Date.now() + 60_000; seen < 20 && Date.now() < end; await sleep(20)) seen = walk(d5).length;
    check(seen >= 20 && seen < big.count, "中止の前に、書きかけの出力がある", { seen });
    const busy = await call("import_dicom_folder");
    const busyDb = await call("db_copy_submit", { studies: [smallH] });
    const cancelled = await call("dicom_io_cancel", { jobId: c.jobId });
    check(busy.isError && /busy/.test(busy.text), "実行中の 2 件目は busy", busy.text);
    check(busyDb.isError && /busy/.test(busyDb.text), "実行中は検査のコピーも busy", busyDb.text);
    check(!cancelled.isError, "中止を受け付ける", cancelled.text);
    const jc = await wait(c.jobId);
    check(jc.state === "cancelled" && walk(d5).length === 0, "cancelled になり、出力が残らない", { jc, left: walk(d5).length });

    console.log("[F] 取り込み");
    await script([0], inc.dir);
    const m1 = await wait((await submit("import_dicom_folder")).jobId);
    check(m1.state === "done" && m1.imported === inc.count + zipped.count && m1.skipped === 1 && m1.failed === 0 && m1.studies?.length === 2, "取り込み 6・スキップ 1・札 2 件", m1);
    const importText = (await shown()).join("\n");
    fs.writeFileSync(path.join(SHOT_DIR, "confirm-import.txt"), importText);
    check(/同じ UID（SOP Instance UID）の画像があると、取り込むファイルで上書き/.test(importText), "確認の本文に上書きの注意", importText);
    const have = async (uid: string) => (await studies()).find((s) => s.studyInstanceUid === uid)?.numberOfInstances ?? 0;
    check((await have(inc.uid)) === inc.count && (await have(zipped.uid)) === zipped.count, "API の枚数と一致");
    let total = 0;
    for (const h of m1.studies ?? []) total += ((await call("list_series", { study: h })).json as { numberOfInstances: number }[]).reduce((n, s) => n + s.numberOfInstances, 0);
    check(total === inc.count + zipped.count, "返った札で調べた枚数も一致", total);

    // 同じ UID の取り込み = 上書き（説明だけ変えた 1 枚）
    const over = path.join(data, "src-overwrite");
    py(MAKE, over, inc.pid, inc.name, inc.uid, "1", "1", "OVERWRITTEN DESC");
    const descOf = async () => (await api<{ seriesDescription: string }[]>(`/api/studies/${inc.uid}/series`))[0].seriesDescription;
    const sopFile = async () => (await api<{ tag: string; value: string }[]>(`/api/instances/${inc.uid}.1.1/tags`)).find((t) => t.tag === "(0008,103E)")?.value;
    check((await descOf()) === "ORIGINAL DESC" && (await sopFile()) === "ORIGINAL DESC", "上書きの前の説明");
    await script([0], over);
    const m2 = await wait((await submit("import_dicom_folder")).jobId);
    check(m2.state === "done" && m2.imported === 1 && (await sopFile()) === "OVERWRITTEN DESC" && (await have(inc.uid)) === inc.count, "同じ UID は上書きされる（枚数は増えない）", { m2, file: await sopFile() });

    const d6in = bigIn.dir;
    await script([0], d6in);
    const m3 = await submit("import_dicom_folder");
    let got = 0;
    for (const end = Date.now() + 60_000; got < 20 && Date.now() < end; await sleep(50)) got = await have(bigIn.uid);
    check(got >= 20 && got < bigIn.count, "中止の前に、取り込み済みがある", { got });
    await call("dicom_io_cancel", { jobId: m3.jobId });
    const j6 = await wait(m3.jobId);
    const kept = await have(bigIn.uid);
    check(j6.state === "cancelled" && j6.imported === kept && kept >= got && kept < bigIn.count && j6.studies?.length === 1, "cancelled。取り込み済みが残り、件数が API と一致", { j6, kept });

    console.log("[G] 画面側のジョブが動いている間");
    const post = <T>(p: string, body: unknown) => api<T>(p, { method: "POST", body: JSON.stringify(body) });
    const screenState = async (p: string) => (await api<{ state: string }>(p)).state;
    const sj = await post<{ jobId: string }>("/api/import/paths/jobs", { paths: [screen.dir] });
    await script([0], queued.dir);
    const q1 = await submit("import_dicom_folder");
    await sleep(1500);
    const w1 = await status(q1.jobId);
    const screenNow = await screenState(`/api/import/paths/jobs/${sj.jobId}`);
    check(["SCANNING", "IMPORTING"].includes(screenNow) && w1.state === "running" && w1.processed === 0 && w1.total === undefined, "画面の取り込み中: running・件数 0・総数なし（順番待ち）", { w1, screenNow });
    const w1end = await wait(q1.jobId);
    check(w1end.state === "done" && w1end.imported === queued.count, "画面の取り込みの後に done", w1end);

    const se = dest("screen-export");
    const bigSeries = await api<{ seriesInstanceUid: string }[]>(`/api/studies/${screen.uid}/series`);
    const ej = await post<{ jobId: string }>("/api/export/jobs", { selections: [{ studyUid: screen.uid, seriesUids: bigSeries.map((s) => s.seriesInstanceUid) }], includePortableViewer: false, zip: false, destination: se });
    const d7 = dest("queued-cancel");
    await script([0], d7);
    const q2 = await submit("export_dicom_studies", { studies: [smallH] });
    await sleep(1500);
    const w2 = await status(q2.jobId);
    const exportNow = await screenState(`/api/export/jobs/${ej.jobId}`);
    check(exportNow === "RUNNING" && w2.state === "running" && w2.processed === 0, "画面の書き出し中: running・件数 0（順番待ち）", { w2, exportNow });
    await call("dicom_io_cancel", { jobId: q2.jobId });
    const w2end = await wait(q2.jobId);
    check(w2end.state === "cancelled" && walk(d7).length === 0, "順番待ちの中止: cancelled・何も書かれない", w2end);
    for (let i = 0; i < 1500 && (await screenState(`/api/export/jobs/${ej.jobId}`)) === "RUNNING"; i++) await sleep(200);
    check((await screenState(`/api/export/jobs/${ej.jobId}`)) === "DONE", "画面の書き出しは中止されずに終わる");

    console.log("[H] 漏れの照合");
    await sleep(1000);
    const audit = fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8");
    const io = audit.split("\n").filter((l) => /"event":"dicom-(export|import)"/.test(l)).map((l) => JSON.parse(l) as { event: string; outcome: string; count?: number });
    const sig = io.map((r) => `${r.event.slice(6)}:${r.outcome}:${r.count}`);
    check(sig.includes(`export:done:${small.count}`) && sig.includes("export:declined:0") && sig.includes("export:cancelled:0") && sig.includes(`import:done:${inc.count + zipped.count}`) && sig.includes(`import:cancelled:${kept}`), "監査に結果と件数が残る", sig);
    const all = [small, big, inc, zipped, bigIn, screen, queued];
    const forbidden = [OUT_DIR, "SECRETDEST", "src-", ...all.flatMap((s) => [s.pid, s.name, s.uid])];
    const hay: Record<string, string> = { replies: replies.join("\n"), audit, stderr: mcp.stderr };
    const hits = Object.entries(hay).flatMap(([k, v]) => forbidden.filter((s) => v.includes(s)).map((s) => `${k}:${s}`));
    check(replies.length > 30 && io.length >= 8 && hits.length === 0, `応答 ${replies.length} 件・監査・中継の出力に、場所・出力名・患者の値・生の UID が 0 件`, hits.slice(0, 10));
    // 患者情報を返す設定でも、場所は出ない
    await script([0], null);
    const on = await page.evaluate(() => (window as unknown as { graphyDesktop: { setMcp(x: unknown): Promise<{ ok: boolean }> } }).graphyDesktop.setMcp({ includePhi: true }));
    const phi = [await call("dicom_io_status", { jobId: m1.jobId })];
    check(on.ok, "患者情報を返す設定にできる");
    check(phi.every((r) => r.isError ? /job-not-found/.test(r.text) : !r.text.includes(OUT_DIR)), "患者情報オンでも、状況に場所は無い", phi[0].text.slice(0, 200));
    await script([0], d1);
    const jp = await wait((await submit("export_dicom_studies", { studies: [await handleOf(small.count)] })).jobId);
    check(jp.state === "done" && !JSON.stringify(jp).includes("SECRETDEST") && !JSON.stringify(jp).includes(small.pid), "患者情報オンの書き出しでも、場所と出力名は返らない", jp);
    check(fs.readdirSync(d1).sort().join() === [small.pid, `${small.pid} (2)`].join(), "同名があれば別名で作り、前の出力は残る", fs.readdirSync(d1));

    console.log("[J] DB フォルダ（保管庫）との重なり");
    const store = path.join(DESKTOP_RUN_DATA_DIR, "data", "dicom");
    check(walk(store).length > 0, "照合の元: 保管庫の場所にファイルがある", store);
    const studiesBefore = (await studies()).length;
    const storeBefore = walk(store).length;
    await script([0], store);
    const g1 = await wait((await submit("export_dicom_studies", { studies: [await handleOf(small.count)] })).jobId);
    check(g1.state === "failed" && g1.error === "target-inside-db" && walk(store).length === storeBefore, "保管庫の中への書き出しは target-inside-db で、何も書かれない", g1);
    await script([0], DESKTOP_RUN_DATA_DIR);
    const g2 = await wait((await submit("import_dicom_folder")).jobId);
    check(g2.state === "failed" && g2.error === "source-overlaps-db" && (await studies()).length === studiesBefore, "保管庫を含むフォルダからの取り込みは source-overlaps-db", g2);

    // 画面からも同じ。理由の文が出ることを撮る
    await page.keyboard.press("Escape");
    await page.getByTestId("settings-dialog").getByRole("button", { name: /×|✕|閉じる/ }).first().click({ timeout: 5000 }).catch(() => undefined);
    await page.getByTestId("settings-dialog").waitFor({ state: "hidden", timeout: 10_000 });
    await page.getByRole("button", { name: /^(All|すべて|全期間)$/ }).first().click();
    await page.getByTestId(`study-check-${small.uid}`).check();
    await script([], DESKTOP_RUN_DATA_DIR);
    await page.getByRole("button", { name: /^\W*インポート$/ }).first().click();
    await page.getByText("それを含むフォルダからは取り込めません").waitFor({ state: "visible", timeout: 15_000 });
    check((await studies()).length === studiesBefore, "画面の取り込みも拒否され、理由の文が出る");
    await page.screenshot({ path: path.join(SHOT_DIR, "ui-import-inside-db.png") });
    const openExport = async () => {
      await page.getByRole("button", { name: /^\W*エクスポート$/ }).first().click();
      await page.getByTestId("export-run").waitFor({ state: "visible", timeout: 10_000 });
      await page.waitForTimeout(1500);
    };
    await openExport();
    await script([], store);
    await page.getByTestId("export-run").click();
    await page.getByText("の中には書き出せません").waitFor({ state: "visible", timeout: 15_000 });
    check(walk(store).length === storeBefore, "画面の書き出しも拒否され、理由の文が出る");
    await page.screenshot({ path: path.join(SHOT_DIR, "ui-export-inside-db.png") });

    console.log("[K] 読めない画像の件数");
    // 使い捨ての検査用の保管庫で、1 枚の名前を一時的に変える（消さない。後で戻す）
    const stored = path.join(store, small.uid, `${small.uid}.1`, `${small.uid}.1.1.dcm`);
    check(fs.existsSync(stored), "照合の元: 保管庫に対象の 1 枚がある", stored);
    fs.renameSync(stored, `${stored}.aside`);
    try {
      const dUi = dest("skip-ui");
      await script([], dUi);
      await page.getByTestId("export-run").click();
      await page.getByTestId("export-done").waitFor({ state: "visible", timeout: 60_000 });
      const doneText = (await page.getByTestId("export-done").textContent()) ?? "";
      check(/1 件は、ファイルが無いか読めないため書き出していません/.test(doneText), "画面の完了の表示に、飛ばした件数が出る", doneText);
      await page.screenshot({ path: path.join(SHOT_DIR, "ui-export-skipped.png") });
      await page.getByRole("button", { name: /^(Close|閉じる)$/ }).last().click();
      const dSk = dest("skip-mcp");
      await script([0], dSk);
      const sk = await wait((await submit("export_dicom_studies", { studies: [await handleOf(small.count)] })).jobId);
      check(sk.state === "done" && sk.skipped === 1 && sk.processed === small.count, "MCP の状況に skipped:1", sk);
      check((JSON.parse(py(SOPS, path.join(dSk, small.pid))) as string[]).length === small.count - 1, "出力は 1 枚少ない");
      await sleep(500);
      const last = fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { event: string; count?: number }).filter((r) => r.event === "dicom-export").pop();
      check(last?.count === small.count - 1, "監査の件数は、実際に書いた数", last);
    } finally {
      fs.renameSync(`${stored}.aside`, stored);
    }

    console.log("[L] 検査 200 件のコピーの依頼");
    const manyDir = path.join(data, "src-many");
    py(`
import sys
make, out, root = sys.argv[1], sys.argv[2], sys.argv[3]
for n in range(200):
    sys.argv = ['make', out + f'/{n}', f'MANY-{n}', 'SYNTH^MANY', f'{root}.{n}', '1', '1', 'MANY']
    exec(make, {})
`, MAKE, manyDir, `1.2.826.0.1.3680043.10.2.${RUN}.${"1".repeat(20)}`);// 実データに近い長さ（検査の UID が約 60 文字）
    const imported = await importPaths(d.ports.http, [manyDir]);
    check(imported.imported === 200, "準備: 検査 200 件を取り込んだ", imported.imported);
    const manyH = ((await call("search_studies", { limit: 200 })).json as { study: string; numberOfInstances: number }[]).filter((x) => x.numberOfInstances === 1).map((x) => x.study);
    check(manyH.length >= 190, "札が 190 件以上取れる", manyH.length);
    await script([1], null);
    const many = (await call("db_copy_submit", { studies: manyH })).json as { jobId: string };
    let copied = { state: "awaiting-user", error: "" };
    for (let i = 0; i < 100 && ["awaiting-user", "running"].includes(copied.state); i++) {
      await sleep(500);
      copied = (await call("db_transfer_status", { jobId: many.jobId })).json as typeof copied;
    }
    const manyText = (await shown()).join("\n");
    check(copied.state === "declined" && new RegExp(`検査 ${manyH.length} 件`).test(manyText), "200 件近くでも確認の画面まで進む（study-not-found にならない）", { copied, head: manyText.slice(0, 120) });

    // 参考: UID を多数並べた検査の問い合わせの限界（確認の文面を作る問い合わせ）
    for (const n of [50, 200]) {
      const uids = Array.from({ length: n }, (_, i) => `1.2.826.0.1.3680043.10.999.${"1".repeat(30)}.${i}`).join(",");
      const r = await fetch(`${base}/api/studies?studyInstanceUid=${encodeURIComponent(uids)}`);
      console.log(`  参考: UID ${n} 個を 1 本の URL に並べた /api/studies → HTTP ${r.status}`);
    }

    if (process.env.REAL_DIALOG_SHOT === "1") {
      console.log("[I] 本物の確認ダイアログ");
      await d.app.evaluate(({ dialog }) => {
        const g = globalThis as unknown as { __real: { box: unknown } };
        (dialog as unknown as { showMessageBox: unknown }).showMessageBox = g.__real.box;
      });
      for (const [name, args, shot] of [["export_dicom_studies", { studies: [await handleOf(small.count)] }, "dialog-export"], ["import_dicom_folder", {}, "dialog-import"]] as const) {
        const job = await submit(name, args);
        await sleep(2500);
        const xwd = path.join(OUT_DIR, `${shot}.xwd`);
        execFileSync("xwd", ["-root", "-silent", "-out", xwd]);
        execFileSync("python3", ["-I", "-c", `
import sys, struct
from PIL import Image
b = open(sys.argv[1], 'rb').read()
h = struct.unpack('>25I', b[:100])
size, w, hh, bpl, ncolors = h[0], h[4], h[5], h[12], h[19]
Image.frombuffer('RGB', (w, hh), b[size + ncolors * 12:], 'raw', 'BGRX', bpl, 1).save(sys.argv[2])
`, xwd, path.join(SHOT_DIR, `${shot}.png`)]);
        const ids = execFileSync("xdotool", ["search", "--onlyvisible", "--name", "外部 AI クライアントの操作の確認"], { encoding: "utf8" }).trim().split("\n");
        execFileSync("xdotool", ["windowfocus", "--sync", ids[0]]);
        execFileSync("xdotool", ["key", "Escape"]);
        const end = await wait(job.jobId);
        check(end.state === "declined", `${shot}: 本物のダイアログを Esc で閉じると declined`, end);
      }
    } else {
      unmet.push("本物の確認ダイアログの撮影（REAL_DIALOG_SHOT=1 のときだけ）");
    }
  } catch (e) {
    failures.push(`例外: ${String(e)}`);
    console.error(e);
  } finally {
    mcp?.close();
    await d.stop();
    fs.rmSync(data, { recursive: true, force: true });
    fs.rmSync(dests, { recursive: true, force: true });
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
