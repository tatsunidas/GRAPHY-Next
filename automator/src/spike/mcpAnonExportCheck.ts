/*
 * MCP の匿名化しての書き出し（export_anonymized_dicom）を、実アプリ（Electron）と実際の中継（desktop/mcpCli.js・stdio）で通す。
 * データはすべて合成の患者名・ID（その場で pydicom で作り、実行のたびに UID を新しくする）。
 *
 *   A 許可の前: ツールが一覧に無く、呼ぶと transfer-disabled
 *   B 設定画面のチェックで許可
 *   C 書き出し（basic・フォルダ / retainUIDs・ZIP / research・フォルダ）: 出力を pydicom で開き、
 *     元の患者名・ID が全ファイルの生バイトに無い（先に元データには有ることを確かめる）・患者名が ANON 系・件数一致・UID の扱い
 *   D 断る・フォルダを選ばない → 何も書かれない
 *   E 途中の中止 → 出力が残らない。実行中の 2 件目は busy
 *   F cleanPixel・未知の名前・個別オプション・置き換え値・生の UID は拒否
 *   G 応答・監査に、場所・出力名・患者の値・生の UID・「匿名化済み」が 0 件（先に、監査が実在することを確かめる）
 *   H REAL_DIALOG_SHOT=1（Xvfb の中だけ）: 本物の確認ダイアログを撮り、Esc で取り消す
 *
 * 前提: backend jar（POST /api/anonymizer/folder-jobs を持つ今のビルド）と desktop/mcp/run.cjs（frontend の build:mcp）。
 *
 * 実行（専用ポート・前景。仮想ディスプレイ）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19580 GRAPHY_AUTOMATOR_SCP_PORT=19581 GRAPHY_AUTOMATOR_VITE_PORT=19583 \
 *     REAL_DIALOG_SHOT=1 SHOT_DIR=<撮影先> timeout 900 xvfb-run -a -s "-screen 0 1600x1000x24" npx tsx src/spike/mcpAnonExportCheck.ts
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mcp-anon-export");
const SHOT_DIR = process.env.SHOT_DIR ?? OUT_DIR;
const TOOLS = ["export_anonymized_dicom", "dicom_io_status", "dicom_io_cancel"];
const BIG = Number(process.env.ANON_BIG ?? 6000);
const RUN = `${Date.now()}`.slice(-9);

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
// 出力（フォルダか ZIP）を、全ファイルの生バイトと pydicom の両方で調べる。argv: 出力の場所, 元の患者名, 元の患者 ID
const INSPECT = `
import sys, os, io, json, zipfile, pydicom
p, name, pid = sys.argv[1:4]
blobs = []
if os.path.isdir(p):
    for d, _, fs in os.walk(p):
        for f in fs:
            blobs.append((f, open(os.path.join(d, f), 'rb').read()))
else:
    with zipfile.ZipFile(p) as z:
        blobs = [(n, z.read(n)) for n in z.namelist() if not n.endswith('/')]
names, ids, sops, studies, dicoms, rawName, rawId = set(), set(), [], set(), 0, 0, 0
for f, b in blobs:
    rawName += b.count(name.encode())
    rawId += b.count(pid.encode())
    try:
        ds = pydicom.dcmread(io.BytesIO(b), stop_before_pixels=True)
    except Exception:
        continue
    if 'SOPInstanceUID' not in ds:
        continue
    dicoms += 1
    names.add(str(ds.PatientName)); ids.add(str(ds.PatientID)); sops.append(str(ds.SOPInstanceUID)); studies.add(str(ds.StudyInstanceUID))
print(json.dumps({'files': len(blobs), 'dicoms': dicoms, 'names': sorted(names), 'ids': sorted(ids), 'sops': sorted(sops), 'studies': sorted(studies), 'rawName': rawName, 'rawId': rawId}))
`;
const py = (code: string, ...args: string[]) => execFileSync("python3", ["-I", "-c", code, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

const data = path.join(OUT_DIR, "data");
const dests = path.join(OUT_DIR, "dest");
interface Syn { dir: string; pid: string; name: string; uid: string; count: number }
function synth(key: string, n: number, series: number, per: number): Syn {
  const s = { dir: path.join(data, `src-${key}`), pid: `SYNANON-${RUN}-${n}`, name: `SYNTH^ANONPATIENT${n}`, uid: `1.2.826.0.1.3680043.11.1.${RUN}.${n}`, count: series * per };
  py(MAKE, s.dir, s.pid, s.name, s.uid, String(series), String(per), "ORIGINAL DESC");
  return s;
}
const walk = (d: string): string[] => (fs.existsSync(d) ? (fs.readdirSync(d, { recursive: true }) as string[]) : []);
const dest = (name: string) => {
  const p = path.join(dests, `SECRETDEST-${RUN}-${name}`);
  fs.mkdirSync(p, { recursive: true });
  return p;
};
interface Insp { files: number; dicoms: number; names: string[]; ids: string[]; sops: string[]; studies: string[]; rawName: number; rawId: number }
const inspect = (where: string, s: Syn): Insp => JSON.parse(py(INSPECT, where, s.name, s.pid)) as Insp;

type Job = { jobId: string; kind: string; state: string; error?: string; total?: number; processed?: number; skipped?: number };

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const userData = path.join(OUT_DIR, "userdata");
  fs.mkdirSync(userData, { recursive: true });

  const a = synth("a", 1, 2, 3);
  const b = synth("b", 2, 1, 4);
  const c = synth("c", 3, 1, 5);
  const big = synth("big", 4, 1, BIG);
  const all = [a, b, c, big];

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  let mcp: McpStdio | null = null;
  const replies: string[] = [];
  try {
    await d.start();
    const page = d.page;
    const base = `http://127.0.0.1:${d.ports.http}`;
    const api = async <T>(p: string): Promise<T> => {
      const r = await fetch(`${base}${p}`);
      if (!r.ok) throw new Error(`${p} → ${r.status}`);
      return (await r.json()) as T;
    };
    await resetDb(d.ports.http);
    for (const s of all) {
      const r = await importPaths(d.ports.http, [s.dir]);
      check(r.imported === s.count, `準備: 合成データ ${s.count} 枚を取り込んだ`, r);
    }

    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await page.evaluate(() => localStorage.setItem("graphy.locale", "ja"));
    await page.reload();
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await page.waitForTimeout(2000);
    await dismissStartupDialogs(page);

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
    mcp = McpStdio.fromRepo(endpoint, "anon-export-check");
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
    const submit = async (args: Record<string, unknown>) => {
      const r = await call("export_anonymized_dicom", args);
      if (r.isError) throw new Error(`export_anonymized_dicom: ${r.text}`);
      return r.json as Job;
    };

    console.log("[A] 許可の前");
    const before = await names();
    check(before.includes("search_studies") && TOOLS.every((n) => !before.includes(n)), "3 ツールが一覧に無い", before);
    const jid = `dio_${"0".repeat(32)}`;
    for (const [n, args] of [["export_anonymized_dicom", { studies: ["st_0000000000000000"], profile: "basic" }], ["dicom_io_status", { jobId: jid }], ["dicom_io_cancel", { jobId: jid }]] as const) {
      const r = await call(n, args);
      check(r.isError && /transfer-disabled/.test(r.text), `${n} は transfer-disabled`, r.text);
    }

    console.log("[B] 設定画面で許可");
    await script([0], null);
    await box.click();
    await page.waitForFunction(() => (document.querySelector('[data-testid="mcp-allowDbTransfer"]') as HTMLInputElement | null)?.checked === true, undefined, { timeout: 10_000 });
    const enableText = (await shown()).join("\n");
    check(/匿名化/.test(enableText) && /焼き込まれた文字は消えず/.test(enableText), "許可の確認の文面に、匿名化の書き出しと限界がある", enableText);
    fs.writeFileSync(path.join(SHOT_DIR, "confirm-enable.txt"), enableText);
    await box.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOT_DIR, "settings-mcp.png") });
    check((await names()).filter((n) => TOOLS.includes(n)).length === 3, "3 ツールが一覧に出る");

    const handleOf = async (count: number) => {
      const found = (await call("search_studies", { limit: 50 })).json as { study: string; numberOfInstances: number }[];
      return found.find((s) => s.numberOfInstances === count)!.study;
    };
    const sopsInDb = async (studyUid: string) => {
      const series = await api<{ seriesInstanceUid: string }[]>(`/api/studies/${studyUid}/series`);
      const out: string[] = [];
      for (const s of series) out.push(...(await api<{ sopInstanceUid: string }[]>(`/api/studies/${studyUid}/series/${s.seriesInstanceUid}/instances`)).map((i) => i.sopInstanceUid));
      return out.sort();
    };
    const aH = await handleOf(a.count);
    const bH = await handleOf(b.count);
    const cH = await handleOf(c.count);
    const bigH = await handleOf(big.count);
    const dbA = await sopsInDb(a.uid);
    check(dbA.length === a.count, "照合の元: DB に SOP UID がある", dbA.length);
    const src = inspect(a.dir, a);
    check(src.rawName > 0 && src.rawId > 0 && src.dicoms === a.count, "正例: 元データの生バイトには患者名・ID が実在する", src);

    console.log("[C] 書き出し");
    const d1 = dest("basic");
    await script([0], d1);
    const first = await submit({ studies: [aH], profile: "basic" });
    check(first.state === "awaiting-user" && /^dio_/.test(first.jobId), "すぐ jobId が返る", first);
    const j1 = await wait(first.jobId);
    check(j1.state === "done" && j1.kind === "anonExport" && j1.total === a.count && j1.processed === a.count, "basic・フォルダ: done・件数一致", j1);
    const t1 = (await shown()).join("\n");
    fs.writeFileSync(path.join(SHOT_DIR, "confirm-anon-basic.txt"), t1);
    check(/匿名化の設定: basic/.test(t1) && /焼き込まれた文字（氏名など）は消えません/.test(t1) && /PDF などの文書は含めません/.test(t1) && /完全な匿名化は保証できません/.test(t1) && /元のデータは消しません/.test(t1), "確認の本文に匿名化の限界", t1);
    check(!/UID は元のままです/.test(t1), "basic では UID 保持の注意は出ない");
    check(a.pid.length > 0 && t1.includes(a.pid) && t1.includes(a.name), "確認の本文に、元の患者が示される（利用者が何を匿名化するか分かる）");
    check(fs.readdirSync(d1).length === 1, "出力が 1 つできる", fs.readdirSync(d1));
    const o1 = inspect(path.join(d1, fs.readdirSync(d1)[0]), a);
    check(o1.dicoms === a.count, "出力の DICOM が元と同数", o1);
    check(o1.rawName === 0 && o1.rawId === 0, "出力の全ファイルの生バイトに、元の患者名・ID が 0 件", o1);
    check(o1.names.every((n) => /^ANON/.test(n)) && o1.ids.every((n) => /^ANON/.test(n)) && o1.names.length >= 1, "患者名・ID が ANON 系", o1);
    check(o1.sops.every((u) => !dbA.includes(u)) && o1.studies.every((u) => u !== a.uid), "basic: UID は新しくなる", o1.sops.slice(0, 2));
    check(JSON.stringify(await sopsInDb(a.uid)) === JSON.stringify(dbA), "元のデータ（DB）は変わらない");

    const d2 = dest("retain");
    await script([0], d2);
    const j2 = await wait((await submit({ studies: [bH], profile: "retainUIDs", zip: true })).jobId);
    const t2 = (await shown()).join("\n");
    check(j2.state === "done" && /UID は元のままです/.test(t2), "retainUIDs・ZIP: done。確認に UID 保持の注意", { j2, t2 });
    const z = fs.readdirSync(d2);
    check(z.length === 1 && z[0].endsWith(".zip"), "ZIP が 1 つできる", z);
    const o2 = inspect(path.join(d2, z[0]), b);
    const dbB = await sopsInDb(b.uid);
    check(o2.rawName === 0 && o2.rawId === 0 && o2.dicoms === b.count, "ZIP の全バイトに元の患者名・ID が 0 件・件数一致", o2);
    check(JSON.stringify(o2.sops) === JSON.stringify(dbB), "retainUIDs: SOP UID が元のまま", o2.sops);

    const d3 = dest("research");
    await script([0], d3);
    const j3 = await wait((await submit({ studies: [cH], profile: "research" })).jobId);
    const o3 = inspect(path.join(d3, fs.readdirSync(d3)[0] ?? ""), c);
    check(j3.state === "done" && o3.dicoms === c.count && o3.rawName === 0 && o3.rawId === 0, "research・フォルダ: done・件数一致・元の名前・ID が 0 件", { j3, o3 });

    console.log("[D] 断る・フォルダを選ばない");
    const d4 = dest("declined");
    await script([1], d4);
    const k1 = await wait((await submit({ studies: [aH], profile: "basic" })).jobId);
    check(k1.state === "declined" && walk(d4).length === 0 && (await titles()).length === 0, "断ると、フォルダ選択も出力も無い", k1);
    await script([0], null);
    const k2 = await wait((await submit({ studies: [aH], profile: "basic" })).jobId);
    check(k2.state === "declined" && (await titles()).length === 1 && walk(d4).length === 0, "フォルダを選ばなければ declined", k2);

    console.log("[E] 途中の中止");
    const d5 = dest("cancel");
    await script([0], d5);
    const e = await submit({ studies: [bigH], profile: "basic" });
    let seen = 0;
    for (const end = Date.now() + 90_000; seen < 10 && Date.now() < end; await sleep(20)) seen = walk(d5).length;
    check(seen >= 1, "中止の前に、書きかけの出力がある", { seen });
    const busy = await call("export_anonymized_dicom", { studies: [aH], profile: "basic" });
    check(busy.isError && /busy/.test(busy.text), "実行中の 2 件目は busy", busy.text);
    const cancelled = await call("dicom_io_cancel", { jobId: e.jobId });
    check(!cancelled.isError, "中止を受け付ける", cancelled.text);
    const je = await wait(e.jobId);
    check(je.state === "cancelled" && walk(d5).length === 0, "cancelled になり、出力が残らない", { je, left: walk(d5).length });

    console.log("[F] 拒否");
    for (const [label, args, re] of [
      ["cleanPixel", { studies: [aH], profile: "cleanPixel" }, /bad-arg:profile/],
      ["未知のプロファイル", { studies: [aH], profile: "mine" }, /bad-arg:profile/],
      ["profile 無し", { studies: [aH] }, /missing-arg:profile/],
      ["個別オプション", { studies: [aH], profile: "basic", options: ["CleanPixelData"] }, /unknown-arg:options/],
      ["患者名の置き換え", { studies: [aH], profile: "basic", replacePatientName: "REAL^NAME" }, /unknown-arg:replacePatientName/],
      ["患者 ID の置き換え", { studies: [aH], profile: "basic", replacePatientId: "X" }, /unknown-arg:replacePatientId/],
      ["出力先", { studies: [aH], profile: "basic", destination: "/tmp" }, /unknown-arg:destination/],
      ["生の UID", { studies: [a.uid], profile: "basic" }, /unknown-handle/],
      ["21 件", { studies: Array(21).fill(aH), profile: "basic" }, /bad-arg:studies/],
    ] as const) {
      const r = await call("export_anonymized_dicom", args as Record<string, unknown>);
      check(r.isError && re.test(r.text), `${label} は拒否`, r.text.replaceAll(a.uid, "<uid>"));
    }
    check(walk(dests).filter((f) => /declined|cancel/.test(f) && !/SECRETDEST-\d+-(declined|cancel)$/.test(f)).length === 0, "拒否・断る・中止の後に、出力が増えていない");

    console.log("[G] 応答・監査");
    const auditFile = path.join(userData, "mcp-audit.jsonl");
    const audit = fs.existsSync(auditFile) ? fs.readFileSync(auditFile, "utf8") : "";
    const anonLines = audit.split("\n").filter((l) => l.includes("dicom-anon-export"));
    check(anonLines.length >= 5, "監査に dicom-anon-export が実在する（照合の対象）", anonLines.length);
    check(anonLines.some((l) => /"outcome":"done"/.test(l) && /"count":/.test(l)), "完了の記録に件数がある", anonLines[0]);
    const text = `${audit}\n${replies.join("\n")}`;
    const leaks = [...all.flatMap((s) => [s.pid, s.name, s.uid]), "SECRETDEST", userData, "匿名化済み"].filter((w) => text.includes(w));
    check(leaks.length === 0, "応答・監査に、患者の値・UID・出力先・「匿名化済み」が 0 件", leaks);

    if (process.env.REAL_DIALOG_SHOT === "1") {
      console.log("[H] 本物の確認ダイアログ");
      await d.app.evaluate(({ dialog }) => {
        const g = globalThis as unknown as { __real: { box: unknown } };
        (dialog as unknown as { showMessageBox: unknown }).showMessageBox = g.__real.box;
      });
      for (const [profile, shot] of [["retainUIDs", "dialog-anon-retain"], ["basic", "dialog-anon-basic"]] as const) {
        const job = await submit({ studies: [aH], profile });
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
