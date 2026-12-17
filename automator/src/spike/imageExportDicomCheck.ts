/*
 * 「画像を書き出す」窓の DICOM 形式（元のファイルから表示のタグだけを変えたコピー）の実アプリ検査。
 *
 * 出力を Python（`python3 -I`・numpy・pydicom）で読み戻し、fixture の元ファイルを pydicom で**直接**読んだ独立の期待値と突き合わせる。
 *  [1] 1 枚（表示状態をタグに記録）: 画素のバイト列・配列が元と一致／UID・患者・転送構文・文字コードが元と一致／
 *      WC・WW がビューアの窓の状態の値と一致（元の窓とは違う値にしてある）／VOILUTSequence なし／VOILUTFunction=LINEAR_EXACT／
 *      反転なしでは PresentationLUTShape を足さない／変わったタグは許可した集合だけ／OriginalAttributesSequence に元の窓の値
 *  [2] 1 枚（元のまま）: 元ファイルと SHA-256 が一致（窓の状態が元と違っても）
 *  [3] 反転: PresentationLUTShape=INVERSE（反転を戻すと足されない）
 *  [4] シリーズ全体（43 枚）: タグ記録・元のまま（全枚が元と SHA-256 一致）。既定のまま（範囲を「シリーズ全体」にするだけ）の経路を含む
 *  [5] 範囲つきで開いたタイル: その範囲の枚数・連続した位置（位置の向きは IPP・IOP から独立に算出）
 *  [6] ThickSlab 表示中は DICOM が選べない（負例）。オフに戻すと選べる（正例）
 *  [7] 秘匿: ファイル名・フォルダ名に患者名・ID・日付が 0 件。DICOM のバイト列には患者名があり、窓に警告が出ている
 *      （「ヘッダに患者情報が入る」を正直に申告していることの根拠。検出器の正例つき）。元の fixture は無変更
 *  [8] ビューアが書いた窓を使うかの実測: 出力を**別の空のデータ領域**（別 userData・別 backend データ）で取り込んで開き、
 *      最初の窓を読む。対照（元のまま）は元の窓になること（検出器の健全性）。記録した値になれば「使う」、ならなければ
 *      「記録は書いたがこのビューアは使わない」を結果に出す（合格に書き換えない）。
 *  [9] 実測: 1 枚あたり・全体の時間
 * 窓の撮影は GRAPHY_SHOTS_DIR（既定は .results/image-export-dicom/shots）。
 *
 * 保存先は、保存ダイアログ（showSaveDialog）・フォルダ選択ダイアログ（showOpenDialog）の差し替えで固定する。
 * 窓の操作の testid は既存の `image-export-<id>` の流儀（format-dicom・dicom-display-tags|keep・dicom-warn）。
 *
 * 実行（automator/ で。使う前に 18491-18493 が空いていること: ss -ltn。frontend の node_modules・desktop の electron が要る）:
 *   GRAPHY_AUTOMATOR_HTTP_PORT=18491 GRAPHY_AUTOMATOR_SCP_PORT=18492 GRAPHY_AUTOMATOR_VITE_PORT=18493 \
 *     timeout 1500 npx tsx src/spike/imageExportDicomCheck.ts
 * 前提: backend jar（今のビルド）、fixture ct-basic（無ければ GRAPHY_CT_BASIC_DIR で指す）、python3（numpy・pydicom）。
 * 結果は 合格・失敗・未達（前提待ち）に分け、「所見」（測った結果の報告。合否に入れない）を別に出す。
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importFixtureCategory, importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";

const PHASE2_DIR = process.env.GRAPHY_DCM_PHASE2 ?? ""; // 子プロセス（別の空のデータ領域）のとき、取り込む DICOM のフォルダ
const OUT = path.join(AUTOMATOR_ROOT, ".results", "image-export-dicom");
const SHOTS = process.env.GRAPHY_SHOTS_DIR ?? path.join(OUT, "shots");
const py = process.env.GRAPHY_TEST_PYTHON ?? "python3";
const NAME_NEEDLES = ["HCC_001"];
let passed = 0;
const failures: string[] = [];
const unreached: string[] = [];
const findings: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    failures.push(label);
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}
function pending(label: string, why: string): void {
  unreached.push(`${label}（${why}）`);
  console.log(`  [未達] ${label} — ${why}`);
}
function finding(text: string): void {
  findings.push(text);
  console.log(`  [所見] ${text}`);
}

// ── Python（読み戻し）。引数: <コマンド> <JSON>。出力は JSON 1 行 ─────────────────────────────
const PYLIB = `
import glob, hashlib, json, os, sys
import numpy as np, pydicom
cmd, a = sys.argv[1], json.loads(sys.argv[2])

def load_dicoms(d):
    out = []
    for f in sorted(glob.glob(d + "/**/*", recursive=True)):
        if not os.path.isfile(f): continue
        try:
            ds = pydicom.dcmread(f)
            ds.Rows
        except Exception:
            continue
        out.append((f, ds))
    return out

def sha(f):
    return hashlib.sha256(open(f, "rb").read()).hexdigest()

def first(x):
    return float(x[0]) if hasattr(x, "__len__") and not isinstance(x, str) else float(x)

def src_index(d):
    return {str(ds.SOPInstanceUID): (f, ds) for f, ds in load_dicoms(d)}

def series_of(d):
    g = {}
    for f, ds in load_dicoms(d):
        g.setdefault(str(ds.SeriesInstanceUID), []).append((f, ds))
    return g

def zpos(ds):
    iop = [float(x) for x in ds.ImageOrientationPatient]
    n = np.cross(iop[:3], iop[3:])
    return float(np.dot(n, [float(x) for x in ds.ImagePositionPatient]))

CHANGEABLE = {"WindowCenter", "WindowWidth", "VOILUTFunction", "VOILUTSequence", "PresentationLUTShape", "OriginalAttributesSequence", "PixelData"}

if cmd == "ident":
    ds = load_dicoms(a["dir"])[0][1]
    g = series_of(a["dir"])
    wins = sorted({(first(ds.WindowCenter), first(ds.WindowWidth)) for f, ds in load_dicoms(a["dir"]) if "WindowCenter" in ds})
    print(json.dumps({"name": str(ds.PatientName), "id": str(ds.PatientID), "date": str(ds.get("StudyDate", "")), "mod": str(ds.Modality),
        "series": [len(v) for v in g.values()], "wins": wins,
        "hasVoiLut": any("VOILUTSequence" in ds for f, ds in load_dicoms(a["dir"])),
        "hasPls": any("PresentationLUTShape" in ds for f, ds in load_dicoms(a["dir"]))}))
elif cmd == "sha":
    print(json.dumps({os.path.relpath(f, a["dir"]): sha(f) for f in sorted(glob.glob(a["dir"] + "/**/*", recursive=True)) if os.path.isfile(f)}))
elif cmd == "verify":
    # 出力ファイルを SOPInstanceUID で元と対応づけて検査する。mode: tags|keep
    src = src_index(a["dir"])
    res = []
    for f in a["files"]:
        r = {"file": os.path.basename(f), "ok": False}
        try:
            ds = pydicom.dcmread(f)
        except Exception as e:
            r["error"] = "pydicom で読めない: " + str(e); res.append(r); continue
        sop = str(ds.get("SOPInstanceUID", ""))
        if sop not in src:
            r["error"] = "元の fixture に同じ SOPInstanceUID が無い"; res.append(r); continue
        sf, so = src[sop]
        r["sop"] = sop
        r["sha"] = sha(f) == sha(sf)
        r["pixelBytes"] = bytes(ds.PixelData) == bytes(so.PixelData)
        r["pixelArray"] = bool(np.array_equal(ds.pixel_array, so.pixel_array))
        r["uids"] = all(str(ds.get(k)) == str(so.get(k)) for k in ("SOPInstanceUID", "SOPClassUID", "StudyInstanceUID", "SeriesInstanceUID", "FrameOfReferenceUID"))
        r["patient"] = all(str(ds.get(k)) == str(so.get(k)) for k in ("PatientName", "PatientID", "PatientBirthDate", "PatientSex", "StudyDate", "AccessionNumber"))
        r["transferSyntax"] = str(ds.file_meta.TransferSyntaxUID) == str(so.file_meta.TransferSyntaxUID)
        r["charset"] = str(ds.get("SpecificCharacterSet", "")) == str(so.get("SpecificCharacterSet", ""))
        changed = sorted({e.keyword for e in ds if e.keyword not in ("PixelData",) and (e.tag not in so or so[e.tag] != e)} |
                         {e.keyword for e in so if e.keyword != "PixelData" and e.tag not in ds})
        r["changed"] = changed
        r["unexpectedChanged"] = [k for k in changed if k not in CHANGEABLE]
        r["wc"] = first(ds.WindowCenter) if "WindowCenter" in ds else None
        r["ww"] = first(ds.WindowWidth) if "WindowWidth" in ds else None
        r["wcN"] = len(ds.WindowCenter) if "WindowCenter" in ds and hasattr(ds.WindowCenter, "__len__") and not isinstance(ds.WindowCenter, str) else (1 if "WindowCenter" in ds else 0)
        r["func"] = str(ds.get("VOILUTFunction", ""))
        r["voiLut"] = "VOILUTSequence" in ds
        r["pls"] = str(ds.get("PresentationLUTShape", ""))
        r["srcPls"] = str(so.get("PresentationLUTShape", ""))
        r["srcWc"] = first(so.WindowCenter) if "WindowCenter" in so else None
        # OriginalAttributesSequence に、元の窓の値が残っているか
        oa = False
        if "OriginalAttributesSequence" in ds:
            for it in ds.OriginalAttributesSequence:
                for m in it.get("ModifiedAttributesSequence", []):
                    if "WindowCenter" in m and so.get("WindowCenter") is not None and first(m.WindowCenter) == first(so.WindowCenter):
                        oa = True
        r["origAttrs"] = oa
        r["srcTags"] = {"hadWc": "WindowCenter" in so}
        r["zpos"] = zpos(so) if "ImagePositionPatient" in so else None
        r["ok"] = True
        res.append(r)
    print(json.dumps({"files": res}))
elif cmd == "series_order":
    # 元のシリーズを法線方向の位置の昇順に並べ、出力の SOP の位置を返す。descending は InstanceNumber の昇順と逆かどうか
    src = src_index(a["dir"])
    sops = list(a["sops"])
    uid = None
    for u, items in series_of(a["dir"]).items():
        if all(s in {str(ds.SOPInstanceUID) for f, ds in items} for s in sops):
            uid = u
    if uid is None:
        print(json.dumps({"error": "出力の SOP を全て含むシリーズが無い"})); sys.exit(0)
    items = series_of(a["dir"])[uid]
    order = sorted(items, key=lambda it: zpos(it[1]))
    names = [str(ds.SOPInstanceUID) for f, ds in order]
    byinst = sorted(items, key=lambda it: int(it[1].InstanceNumber))
    print(json.dumps({"uid": uid, "n": len(items), "positions": sorted(names.index(s) for s in sops),
                      "descending": zpos(byinst[0][1]) > zpos(byinst[-1][1])}))
elif cmd == "grep":
    hits = {n: 0 for n in a["needles"]}
    for f in a["files"]:
        data = open(f, "rb").read()
        for n in a["needles"]:
            hits[n] += data.count(n.encode()) + data.count(n.encode("utf-16-le"))
    print(json.dumps({"hits": hits, "n": len(a["files"])}))
`;
function pyRun<T>(cmd: string, args: Record<string, unknown>): T {
  const r = spawnSync(py, ["-I", "-c", PYLIB, cmd, JSON.stringify(args)], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`python ${cmd}: ${r.stderr}`);
  return JSON.parse(r.stdout) as T;
}

interface VFile {
  file: string; ok: boolean; error?: string; sop?: string; sha?: boolean; pixelBytes?: boolean; pixelArray?: boolean; uids?: boolean; patient?: boolean;
  transferSyntax?: boolean; charset?: boolean; changed?: string[]; unexpectedChanged?: string[]; wc?: number | null; ww?: number | null; wcN?: number;
  func?: string; voiLut?: boolean; pls?: string; srcPls?: string; srcWc?: number | null; origAttrs?: boolean;
}
const verify = (dir: string, files: string[]): VFile[] => pyRun<{ files: VFile[] }>("verify", { dir, files }).files;
const sha256 = (f: string): string => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");

// ── 窓の操作 ─────────────────────────────────────────────────────────────────────────────
const dlg = (v: Page, id: string) => v.getByTestId(`image-export-${id}`);

async function openViaMenu(v: Page): Promise<void> {
  await v.getByTestId("viewer2d-menu-file").click();
  await v.getByTestId("viewer2d-file-export-image").click();
  await v.getByTestId("image-export-dialog").waitFor({ timeout: 15_000 });
  await v.waitForTimeout(800);
}
/** 含める要素を全部外す（DICOM は原寸の画素を書くので、要素を含めている間は選べない）。無効で変えられない要素は、既にオフなら何もしない。 */
async function allOff(v: Page): Promise<void> {
  for (const id of ["opt-roi", "opt-text", "opt-orient", "opt-colorbar", "crop"]) {
    const el = dlg(v, id);
    if ((await el.isChecked()) && (await el.isEnabled())) { await el.click(); await v.waitForTimeout(200); }
  }
}
async function closeDialog(v: Page): Promise<void> {
  if ((await v.getByTestId("image-export-dialog").count()) === 0) return;
  await dlg(v, "cancel").click().catch(() => undefined);
  await v.getByTestId("image-export-dialog").waitFor({ state: "detached", timeout: 10_000 }).catch(() => undefined);
}
async function shoot(v: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true });
  await v.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}
async function pinSave(d: DesktopDriver, file: string): Promise<void> {
  await d.app.evaluate(({ dialog }, p) => {
    (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: p });
  }, file);
}
async function pinFolder(d: DesktopDriver, parent: string): Promise<void> {
  await d.app.evaluate(({ dialog }, p) => {
    (dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
  }, parent);
}
const listDir = (p: string): string[] => (fs.existsSync(p) ? fs.readdirSync(p) : []);
const childDirs = (parent: string): string[] => listDir(parent).filter((n) => fs.statSync(path.join(parent, n)).isDirectory());

async function openViewer(d: DesktopDriver): Promise<Page> {
  const v = await d.waitForNewPage(() => d.page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
  v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
  await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
  await v.waitForTimeout(3000);
  return v;
}
function fixtureDir(): string | null {
  const cands = [process.env.GRAPHY_CT_BASIC_DIR, path.join(AUTOMATOR_ROOT, "fixtures", "ct-basic"), path.join(process.env.HOME ?? "", "graphy-workspace/GRAPHY-Next/automator/fixtures/ct-basic")];
  return cands.find((c) => c && fs.existsSync(c) && fs.readdirSync(c).some((f) => f.endsWith(".dcm"))) ?? null;
}

interface ViewerTile { tile: string; sliceCount?: number; sliceIndex?: number; windowCenter?: number; windowWidth?: number; invert?: boolean }
async function viewerTiles(mcp: McpStdio): Promise<ViewerTile[]> {
  const r = await mcp.call("get_viewer_state");
  if (r.isError) throw new Error(`get_viewer_state: ${r.text}`);
  return (r.json as { tiles: ViewerTile[] }).tiles;
}
function writePrefs(userData: string, control: boolean): void {
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: control, allowViewerEdit: control }));
}
async function startMcp(d: DesktopDriver, userData: string, client: string): Promise<McpStdio> {
  const endpoint = path.join(userData, "mcp-endpoint.json");
  for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
  await d.app.evaluate(({ dialog }) => {
    (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  });
  const mcp = McpStdio.fromRepo(endpoint, client);
  await mcp.init();
  return mcp;
}

// ── 子プロセス: 別の空のデータ領域で取り込んで開き、最初の窓を読む ─────────────────────────────
async function phase2(): Promise<void> {
  const userData = path.join(OUT, "userdata2");
  fs.rmSync(userData, { recursive: true, force: true });
  writePrefs(userData, false);
  const d = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  try {
    await resetDb(d.ports.http);
    const imp = await importPaths(d.ports.http, [PHASE2_DIR]);
    await d.page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await d.page.reload({ waitUntil: "domcontentloaded" });
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(d.page, createStepRecorder());
    const v = await openViewer(d);
    mcp = await startMcp(d, userData, "dicom-phase2");
    const tiles = await viewerTiles(mcp);
    await shoot(v, `phase2-${path.basename(PHASE2_DIR)}`);
    console.log(`PHASE2_RESULT ${JSON.stringify({ import: imp, tile: tiles[0] })}`);
    await v.close();
  } finally {
    mcp?.close?.();
    await d.stop();
  }
}

interface Phase2 { error?: string; tile?: ViewerTile }
function runPhase2(dir: string, tag: string): Phase2 {
  const dataDir = path.join(OUT, `data2-${tag}`);
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const r = spawnSync("npx", ["tsx", process.argv[1]], {
    encoding: "utf8", timeout: 400_000, maxBuffer: 1 << 26,
    env: { ...process.env, GRAPHY_DCM_PHASE2: dir, AUTOMATOR_DATA_DIR: dataDir, GRAPHY_SHOTS_DIR: SHOTS },
  });
  const line = (r.stdout ?? "").split("\n").find((l) => l.startsWith("PHASE2_RESULT "));
  if (!line) return { error: `子プロセスが結果を返さなかった（status=${r.status}）: ${(r.stderr ?? "").slice(-300)} ${(r.stdout ?? "").slice(-300)}` };
  return JSON.parse(line.slice("PHASE2_RESULT ".length)) as Phase2;
}

// ── 計測 ─────────────────────────────────────────────────────────────────────────────────
interface Measure { label: string; files: number; totalMs: number; perFileMs: number; bytes: number }
const measures: Measure[] = [];
const MB = (n: number) => Math.round((n / 1048576) * 10) / 10;

/** DICOM を選び、（指定があれば）範囲と表示状態を選んで［書き出す］を押し、書き終わるまで待つ。1 枚は保存ファイル、シリーズは子フォルダを返す。 */
async function exportDicom(
  d: DesktopDriver, v: Page,
  o: { label: string; display: "tags" | "keep" | null; range: "current" | "series"; parent: string; expected: number },
): Promise<{ target: string | null; files: string[] }> {
  fs.rmSync(o.parent, { recursive: true, force: true });
  fs.mkdirSync(o.parent, { recursive: true });
  await openViaMenu(v);
  await allOff(v);
  await dlg(v, "format-dicom").click();
  if (o.display) await dlg(v, `dicom-display-${o.display}`).click();
  if (o.range === "series") await dlg(v, "range-series").click();
  await v.waitForTimeout(500);
  await shoot(v, `${o.label}-dialog`);
  let single = "";
  if (o.range === "series") await pinFolder(d, o.parent);
  else { single = path.join(o.parent, `single-${o.label}.dcm`); await pinSave(d, single); }
  const t0 = Date.now();
  await dlg(v, "save").click();
  let lastCount = -1, lastChange = Date.now(), shotMid = false;
  while (Date.now() - t0 < 600_000) {
    const kids = childDirs(o.parent);
    const n = o.range === "series" ? (kids.length ? listDir(path.join(o.parent, kids[0])).length : 0) : (fs.existsSync(single) ? fs.statSync(single).size : 0);
    if (n !== lastCount) { lastCount = n; lastChange = Date.now(); }
    if (o.range === "series" && !shotMid && n >= 2 && n < o.expected && (await dlg(v, "progress-row").count()) > 0) { shotMid = true; await shoot(v, `${o.label}-progress`); }
    const closed = (await v.getByTestId("image-export-dialog").count()) === 0;
    const full = o.range === "series" ? n >= o.expected : n > 0;
    if (full && closed && Date.now() - lastChange > 500) break;
    if (closed && Date.now() - lastChange > 3000) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const totalMs = Date.now() - t0 - 500;
  await v.waitForTimeout(300);
  await shoot(v, `${o.label}-after`);
  await closeDialog(v);
  let target: string | null = null;
  let files: string[] = [];
  if (o.range === "series") {
    const kids = childDirs(o.parent);
    target = kids.length ? path.join(o.parent, kids[0]) : null;
    files = target ? listDir(target).sort().map((n) => path.join(target!, n)) : [];
  } else if (fs.existsSync(single)) { target = single; files = [single]; }
  const bytes = files.reduce((s, f) => s + fs.statSync(f).size, 0);
  const m: Measure = { label: o.label, files: files.length, totalMs, perFileMs: files.length ? Math.round((totalMs / files.length) * 10) / 10 : 0, bytes };
  measures.push(m);
  console.log(`  [実測] ${JSON.stringify(m)}`);
  return { target, files };
}

const near = (a: number | null | undefined, b: number, tol = 0.01) => typeof a === "number" && Math.abs(a - b) <= tol;
const PRESERVED = (x: VFile): boolean => !!(x.ok && x.pixelBytes && x.pixelArray && x.uids && x.patient && x.transferSyntax && x.charset);

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  const dir = fixtureDir();
  if (!dir) throw new Error("fixture ct-basic が見つかりません（GRAPHY_CT_BASIC_DIR で指定）");
  const id = pyRun<{ name: string; id: string; date: string; mod: string; series: number[]; wins: number[][]; hasVoiLut: boolean; hasPls: boolean }>("ident", { dir });
  const needles = [...new Set([...NAME_NEEDLES, id.name.split("^")[0], id.id].filter((s) => s.length >= 6))];
  console.log(`  fixture: ${dir} / series=${JSON.stringify(id.series)} wins=${JSON.stringify(id.wins)} voiLut=${id.hasVoiLut} pls=${id.hasPls}`);
  const srcShaBefore = pyRun<Record<string, string>>("sha", { dir });
  const f = (n: string) => path.join(OUT, n);

  const WC = 215, WW = 777; // 元の窓と違う、判別できる値
  const userData = path.join(OUT, "userdata");
  writePrefs(userData, true);
  const d = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  const allOut: string[] = [];
  const allNames: string[] = [];
  let singleTags = "", singleKeep = "";
  try {
    await resetDb(d.ports.http);
    await fetch(`http://127.0.0.1:${d.ports.http}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ "imageExport.last": "" }) });
    await d.page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await d.page.reload({ waitUntil: "domcontentloaded" });
    if (dir.startsWith(AUTOMATOR_ROOT)) console.log(`  import: ${JSON.stringify(await importFixtureCategory(d.ports.http, "ct-basic"))}`);
    else console.log(`  import: ${JSON.stringify(await importPaths(d.ports.http, [dir]))}`);
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(d.page, createStepRecorder());
    const v = await openViewer(d);
    const pageText = await v.locator("body").innerText();
    check(needles.some((n) => pageText.includes(n)), "患者名・ID が画面の文字として実在する（秘匿の検査の前提）", needles);
    mcp = await startMcp(d, userData, "image-export-dicom-check");
    const tiles0 = await viewerTiles(mcp);
    const total = tiles0[0]?.sliceCount ?? 0;
    check(total >= 10, "ビューアの状態からスライス数が読める", tiles0[0]);
    check(id.wins.every(([c, w]) => !(near(c, WC, 0.5) && near(w, WW, 0.5))), "検査で設定する窓（215/777）は元のどの窓とも違う（判別できる）", id.wins);

    // 窓を元と違う値にする（実際にビューアの状態が変わったことを確かめる）
    const sw = await mcp.call("set_window_level", { center: WC, width: WW });
    check(!sw.isError, "set_window_level が通る", sw.text);
    await v.waitForTimeout(800);
    const st = (await viewerTiles(mcp))[0];
    check(near(st.windowCenter, WC, 0.5) && near(st.windowWidth, WW, 0.5), "ビューアの窓の状態が 215/777 になった（操作が効いている）", st);
    const stWc = st.windowCenter ?? WC, stWw = st.windowWidth ?? WW;

    console.log("\n[1] 1 枚・表示状態をタグに記録（既定のまま DICOM を選ぶだけ）");
    await openViaMenu(v);
    const hasFmt = (await dlg(v, "format-dicom").count()) > 0;
    check(hasFmt, "形式に DICOM がある（image-export-format-dicom）");
    if (!hasFmt) {
      pending("DICOM の実アプリ検査 [1]〜[9]", "窓に DICOM がまだ無い（frontend・desktop・backend の実装待ち）");
      await closeDialog(v);
      return;
    }
    // 仕様変更: DICOM は原寸の画素を書くので、要素を含めている間（既定は方向の文字を含める）は選べない。先に要素を外す。
    if (!(await dlg(v, "format-dicom").isChecked())) {
      check((await dlg(v, "opt-orient").isChecked()) && await dlg(v, "format-dicom").isDisabled() && (await dlg(v, "format-dicom-block").count()) === 1, "要素を含めている間（既定）は DICOM が選べず、理由が横に出る（負例）");
    }
    await shoot(v, "0-dicom-blocked-by-elements");
    await allOff(v);
    check(await dlg(v, "format-dicom").isEnabled() && (await dlg(v, "format-dicom-block").count()) === 0, "要素を全部外すと DICOM が選べる（理由は消える・正例）");
    await dlg(v, "format-dicom").click();
    await v.waitForTimeout(400);
    check(await dlg(v, "opt-orient").isDisabled() && await dlg(v, "crop").isDisabled() && (await dlg(v, "elements-note").count()) === 1, "DICOM を選ぶと要素欄が無効になり、理由が出る");
    check((await dlg(v, "dicom-display-tags").isChecked().catch(() => false)), "表示状態の既定は「タグに記録」（dicom-display-tags）");
    const warn = (await dlg(v, "dicom-warn").innerText().catch(() => "")).trim();
    check(warn.length > 0, "DICOM を選ぶと、患者情報がヘッダに入る旨の警告が画面に出ている（dicom-warn）", warn);
    await shoot(v, "0-dicom-selected");
    await closeDialog(v);
    const e1 = await exportDicom(d, v, { label: "1-tags", display: null, range: "current", parent: f("p1"), expected: 1 });
    check(!!e1.target, "1 枚のファイルができた");
    if (e1.target) {
      singleTags = e1.target;
      allOut.push(e1.target);
      const [r] = verify(dir, [e1.target]);
      check(r.ok && !r.error, "pydicom で読め、元の fixture に同じ SOP がある", r);
      check(PRESERVED(r), "画素のバイト列・配列・UID・患者・転送構文・文字コードが元と一致", { pixelBytes: r.pixelBytes, pixelArray: r.pixelArray, uids: r.uids, patient: r.patient, ts: r.transferSyntax, cs: r.charset });
      check(near(r.wc, stWc) && near(r.ww, stWw) && r.wcN === 1, "WindowCenter・WindowWidth がビューアの窓の状態の値と一致（1 つだけ）", { out: [r.wc, r.ww, r.wcN], state: [stWc, stWw] });
      check(!near(r.wc, r.srcWc ?? NaN, 0.5), "窓の値は元の値のままではない（書き換わっている・負例）", { out: r.wc, src: r.srcWc });
      check(r.voiLut === false, "VOILUTSequence がない");
      check(r.func === "LINEAR_EXACT", "VOILUTFunction=LINEAR_EXACT", r.func);
      check(r.pls === r.srcPls && r.pls !== "INVERSE", "反転なしでは PresentationLUTShape を足さない（元のまま）", { out: r.pls, src: r.srcPls });
      check((r.unexpectedChanged ?? []).length === 0, "変わったタグは窓・VOI LUT・PresentationLUT・OriginalAttributes だけ", r.changed);
      check(r.origAttrs === true, "OriginalAttributesSequence に元の窓の値が残っている", r);
      // 検出器の健全性（負例）: 元ファイルを「出力」として検査すると、窓の一致は落ちる
      const srcFirst = pyRun<{ files: VFile[] }>("verify", { dir, files: [path.join(dir, listDir(dir).filter((n) => n.endsWith(".dcm")).sort()[0])] }).files[0];
      check(srcFirst.ok && !near(srcFirst.wc, stWc), "（負例）元のファイルを検査すると、窓の一致は落ちる（検出器が空振りしていない）", { wc: srcFirst.wc, state: stWc });
    }

    console.log("\n[2] 1 枚・元のまま（窓の状態が元と違っても、元のファイルと 1 バイトも違わない）");
    const e2 = await exportDicom(d, v, { label: "2-keep", display: "keep", range: "current", parent: f("p2"), expected: 1 });
    check(!!e2.target, "1 枚のファイルができた");
    if (e2.target) {
      singleKeep = e2.target;
      allOut.push(e2.target);
      const [r] = verify(dir, [e2.target]);
      check(r.ok && r.sha === true, "元のファイルと SHA-256 が一致", r);
      check(r.sha === true && !near(r.wc, stWc, 0.5), "ビューアの窓（215/777）は書かれていない（元の窓のまま）", { wc: r.wc, state: stWc });
      if (e1.target) check(sha256(e1.target) !== sha256(e2.target), "（負例）タグ記録のファイルは元のまま版とバイト列が違う");
    }

    console.log("\n[3] 反転: PresentationLUTShape=INVERSE（戻すと足されない）");
    const inv = await mcp.call("invert_colors");
    check(!inv.isError, "invert_colors が通る", inv.text);
    await v.waitForTimeout(600);
    check((await viewerTiles(mcp))[0].invert === true, "ビューアの状態が反転になった（操作が効いている）");
    const e3 = await exportDicom(d, v, { label: "3-invert", display: "tags", range: "current", parent: f("p3"), expected: 1 });
    if (e3.target) {
      allOut.push(e3.target);
      const [r] = verify(dir, [e3.target]);
      check(r.ok && r.pls === "INVERSE", "反転で PresentationLUTShape=INVERSE", r.pls);
      check(r.ok && PRESERVED(r) && near(r.wc, stWc) && near(r.ww, stWw), "画素・UID・窓は反転でも変わらない", r);
      check(r.ok && (r.unexpectedChanged ?? []).length === 0, "変わったタグは許可した集合だけ", r.changed);
    } else check(false, "反転のファイルができた");
    await mcp.call("invert_colors");
    await v.waitForTimeout(600);
    check((await viewerTiles(mcp))[0].invert !== true, "反転を戻した");

    console.log("\n[4] シリーズ全体（既定のまま範囲だけ「シリーズ全体」）・タグ記録 / 元のまま");
    const e4 = await exportDicom(d, v, { label: "4-series-tags", display: null, range: "series", parent: f("p4"), expected: total });
    check(!!e4.target && e4.files.length === total, "ファイル数 ＝ ビューアの状態のスライス数", { files: e4.files.length, state: total });
    if (e4.target) {
      allOut.push(...e4.files);
      allNames.push(path.basename(e4.target), ...e4.files.map((p) => path.basename(p)));
      check(e4.files.every((p) => /^GRAPHY_[A-Za-z0-9]{1,16}_S[A-Za-z0-9-]{1,16}_I\d+\.dcm$/.test(path.basename(p))), "ファイル名が GRAPHY_<Modality>_S<系列>_I<番号>.dcm の形", e4.files.slice(0, 2).map((p) => path.basename(p)));
      const rs = verify(dir, e4.files);
      check(rs.every((x) => x.ok), "全ファイルが pydicom で読め、元に対応する", rs.filter((x) => !x.ok).slice(0, 2));
      check(new Set(rs.map((x) => x.sop)).size === total, "全ファイルが別の SOP（重複なし）");
      check(rs.every((x) => !!PRESERVED(x)), "全ファイルで画素・UID・患者・転送構文・文字コードが元と一致", rs.filter((x) => !PRESERVED(x)).slice(0, 2));
      check(rs.every((x) => near(x.wc, stWc) && near(x.ww, stWw) && x.func === "LINEAR_EXACT" && !x.voiLut), "全ファイルで WC・WW が同じ窓の状態の値（窓は開始時に 1 度だけ決める）・LINEAR_EXACT・VOILUTSequence なし", rs.filter((x) => !(near(x.wc, stWc) && near(x.ww, stWw))).slice(0, 2));
      check(rs.every((x) => (x.unexpectedChanged ?? []).length === 0 && x.pls !== "INVERSE"), "変わったタグは許可した集合だけ・反転なしなので INVERSE は無い");
      const sr = pyRun<{ error?: string; n: number; positions: number[] }>("series_order", { dir, sops: rs.map((x) => x.sop) });
      check(!sr.error && sr.n === total && sr.positions.length === total, "出力は元のシリーズの全スライス", sr);
    }
    const e4k = await exportDicom(d, v, { label: "4-series-keep", display: "keep", range: "series", parent: f("p4k"), expected: total });
    check(!!e4k.target && e4k.files.length === total, "元のまま: ファイル数 ＝ スライス数", { files: e4k.files.length, state: total });
    if (e4k.target) {
      allOut.push(...e4k.files);
      allNames.push(path.basename(e4k.target));
      const rs = verify(dir, e4k.files);
      check(rs.length === total && rs.every((x) => x.ok && x.sha === true), "全ファイルが元のファイルと SHA-256 一致", rs.filter((x) => !x.sha).slice(0, 2));
    }

    console.log("\n[6] ThickSlab 表示中は DICOM が選べない（負例）。オフに戻すと選べる（正例）");
    await v.getByTestId("viewer2d-menu-view").click();
    await v.getByTestId("menu-slab-mip").hover();
    await v.getByRole("button", { name: /MIP（最大値投影|^MIP \(/ }).first().click();
    await v.waitForTimeout(2000);
    // メニューの Slab は全タイルに掛かるが、厚さの選択欄はタイルごと。5.0 mm のままのタイルは実スライス厚と同じ＝Original（合成しない）で
    // DICOM が選べるのが正しい。範囲つきタイルが後ろにあると、書き出し窓の対象（フォーカス中）のタイルの欄を触らず落ちる（実測 2026-12-17）ので、全タイルの欄を 20 mm にする。
    const slabs = v.getByTestId("thickslab-thickness");
    for (let i = 0; i < (await slabs.count()); i++) await slabs.nth(i).selectOption({ label: "20.0 mm" }).catch(() => console.log(`  厚さの選択に失敗 ${i}`));
    await v.waitForTimeout(5000);
    await openViaMenu(v);
    await allOff(v);
    const fmtCount = await dlg(v, "format-dicom").count();
    const fmtDisabled = fmtCount > 0 ? await dlg(v, "format-dicom").isDisabled().catch(() => true) : true;
    if (fmtCount > 0 && !fmtDisabled) await dlg(v, "format-dicom").click({ force: true }).catch(() => undefined);
    const fmtChecked = fmtCount > 0 ? await dlg(v, "format-dicom").isChecked().catch(() => false) : false;
    check(fmtDisabled && !fmtChecked, "ThickSlab 表示中は DICOM が選べない（無効で、押しても選ばれない）", { fmtCount, fmtDisabled, fmtChecked });
    const why = (await dlg(v, "dicom-block").innerText().catch(() => "")).trim();
    check(why.length > 0, "選べない理由が画面に出ている（dicom-block）", why);
    await shoot(v, "6-thickslab-dicom-blocked");
    await closeDialog(v);
    await v.getByTestId("viewer2d-menu-view").click();
    await v.getByTestId("menu-slab-mip").hover();
    await v.getByTestId("menu-slab-off").click();
    await v.waitForTimeout(3000);
    await openViaMenu(v);
    await allOff(v);
    check((await dlg(v, "format-dicom").count()) > 0 && (await dlg(v, "format-dicom").isEnabled().catch(() => false)), "ThickSlab をオフにすると、また選べる（正例）");
    check((await dlg(v, "dicom-block").count()) === 0, "選べない理由は消える");
    await closeDialog(v);

    console.log("\n[5] 範囲つきで開いたタイル: その範囲の枚数（連続した位置）");
    const FROM = 5, TO = 14, RANGE_N = TO - FROM + 1;
    await v.getByTestId("series-open-range").first().click();
    await v.getByTestId("open-range-dialog").waitFor({ timeout: 15_000 });
    await v.getByTestId("open-range-index").fill(`${FROM}-${TO}`);
    await v.waitForTimeout(400);
    await v.getByTestId("open-range-confirm").click();
    await v.getByTestId("open-range-dialog").waitFor({ state: "detached", timeout: 15_000 });
    await v.waitForTimeout(4000);
    const tiles1 = await viewerTiles(mcp);
    const ri = tiles1.findIndex((t) => t.sliceCount === RANGE_N);
    check(ri >= 0, `範囲つきタイルが開いた（sliceCount=${RANGE_N}）`, tiles1.map((t) => t.sliceCount));
    if (ri >= 0) {
      const hosts = v.getByTestId("viewer2d-canvas-host");
      await hosts.nth(Math.min(ri, (await hosts.count()) - 1)).click({ position: { x: 30, y: 30 } }).catch(() => undefined);
      await v.waitForTimeout(800);
      const wcR = tiles1[ri].windowCenter ?? stWc, wwR = tiles1[ri].windowWidth ?? stWw;
      const e5 = await exportDicom(d, v, { label: "5-range", display: "tags", range: "series", parent: f("p5"), expected: RANGE_N });
      check(!!e5.target && e5.files.length === RANGE_N, `ファイル数 ＝ 範囲の枚数（${RANGE_N}）。全体（${total}）ではない`, { files: e5.files.length, total });
      if (e5.target) {
        allOut.push(...e5.files);
        allNames.push(path.basename(e5.target));
        const rs = verify(dir, e5.files);
        check(rs.every((x) => !!(x.ok && PRESERVED(x))), "全ファイルが元と画素・UID・患者が一致", rs.filter((x) => !PRESERVED(x)).slice(0, 2));
        check(rs.every((x) => near(x.wc, wcR) && near(x.ww, wwR)), "全ファイルの WC・WW がそのタイルの窓の状態の値", { tile: [wcR, wwR], out: rs.slice(0, 2).map((x) => [x.wc, x.ww]) });
        const sr = pyRun<{ error?: string; n: number; positions: number[]; descending: boolean }>("series_order", { dir, sops: rs.map((x) => x.sop) });
        if (sr.error) check(false, "範囲の位置を求められる", sr.error);
        else {
          const p = sr.positions;
          // positions は法線方向の位置の昇順（＝ビューアの並び）での位置なので、番号順の向きに関わらず FROM-1〜TO-1
          const lo = FROM - 1, hi = TO - 1;
          check(p.every((x, i) => i === 0 || x === p[i - 1] + 1), "シリーズの中で連続した位置のスライス", p);
          check(p.length === RANGE_N && p[0] === lo && p[p.length - 1] === hi, `位置がビューアの並びの範囲 ${FROM}〜${TO} 枚目と一致（位置は IPP・IOP から独立に求めた位置昇順。番号順は${sr.descending ? "逆" : "同じ"}）`, { p, lo, hi });
        }
      }
    }

    console.log("\n[7] 秘匿・元の fixture は無変更");
    check(allNames.length > 0 && allNames.every((n) => needles.every((s) => !n.includes(s)) && !n.includes(id.date)), "フォルダ名・ファイル名に患者名・ID・日付が 0 件", allNames.slice(0, 4));
    const g = pyRun<{ hits: Record<string, number>; n: number }>("grep", { files: allOut, needles });
    check(g.n === allOut.length && Object.values(g.hits).some((n) => n > 0), "（DICOM のヘッダには患者名がそのまま入る事実の確認）出力のバイト列に患者名・ID がある", g.hits);
    const probe = f("probe.bin");
    fs.writeFileSync(probe, Buffer.from("xx" + needles[0] + "yy"));
    check(pyRun<{ hits: Record<string, number> }>("grep", { files: [probe], needles }).hits[needles[0]] >= 1, "（正例）検出器は、患者名を含むファイルでは 1 件以上を数える");
    const clean = f("clean.bin");
    fs.writeFileSync(clean, Buffer.from("xx無関係yy"));
    check(Object.values(pyRun<{ hits: Record<string, number> }>("grep", { files: [clean], needles }).hits).every((n) => n === 0), "（負例）検出器は、患者名を含まないファイルでは 0 件");
    const srcShaAfter = pyRun<Record<string, string>>("sha", { dir });
    check(JSON.stringify(srcShaBefore) === JSON.stringify(srcShaAfter), "元の fixture のファイルは 1 バイトも変わっていない");
    await v.close();
  } finally {
    mcp?.close?.();
    await d.stop();
  }

  console.log("\n[8] ビューアが書いた窓を使うか: 別の空のデータ領域で取り込んで開き、最初の窓を読む");
  if (singleTags && singleKeep) {
    const mk = (src: string, tag: string) => {
      const dd = f(`import-${tag}`);
      fs.rmSync(dd, { recursive: true, force: true });
      fs.mkdirSync(dd, { recursive: true });
      fs.copyFileSync(src, path.join(dd, "one.dcm"));
      return dd;
    };
    const ctl = runPhase2(mk(singleKeep, "keep"), "keep");
    const rec = runPhase2(mk(singleTags, "tags"), "tags");
    const tc = ctl.tile, tr = rec.tile;
    if (ctl.error || rec.error || !tc || !tr) pending("別の空のデータ領域での読み込み", ctl.error ?? rec.error ?? "状態が取れない");
    else {
      const srcWc = pyRun<{ files: VFile[] }>("verify", { dir, files: [singleKeep] }).files[0];
      check(tc.sliceCount === 1 && tr.sliceCount === 1, "別の空のデータ領域で、取り込んだ 1 枚だけが開いた（元のデータが残っていない）", { keep: tc.sliceCount, tags: tr.sliceCount });
      check(near(tc.windowCenter, srcWc.wc ?? NaN, 0.5), "対照（元のまま）は、元の窓で開く（検出器の健全性）", { opened: tc.windowCenter, dicom: srcWc.wc });
      if (near(tr.windowCenter, 215, 0.5) && near(tr.windowWidth, 777, 0.5)) check(true, "記録した窓（215/777）で開いた＝このビューアは書いた窓を使う");
      else finding(`記録は書いたが、このビューアは使わない（最初の窓は ${tr.windowCenter}/${tr.windowWidth}、記録は 215/777、元は ${srcWc.wc}）`);
    }
  } else pending("別の空のデータ領域での読み込み", "[1][2] の 1 枚の出力が無い");

  console.log("\n[9] 実測（数値の創作はしない。[実測] 行の再掲）");
  for (const m of measures) console.log(`  ${m.label}: ${m.files} 枚 / 全体 ${m.totalMs} ms / 1 枚あたり ${m.perFileMs} ms / 出力 ${MB(m.bytes)} MB`);
  fs.writeFileSync(f("measures.json"), JSON.stringify(measures, null, 2));
}

async function run(): Promise<void> {
  if (PHASE2_DIR) { await phase2(); return; }
  try {
    await main();
  } finally {
    console.log(`\n結果: 合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length} / 所見 ${findings.length}`);
    if (failures.length) console.log(failures.map((x) => `  - 失敗: ${x}`).join("\n"));
    if (unreached.length) console.log(unreached.map((x) => `  - 未達: ${x}`).join("\n"));
    if (findings.length) console.log(findings.map((x) => `  - 所見: ${x}`).join("\n"));
  }
  process.exit(failures.length || unreached.length ? 1 : 0);
}

void run().catch((e) => { console.error(e); process.exit(1); });
