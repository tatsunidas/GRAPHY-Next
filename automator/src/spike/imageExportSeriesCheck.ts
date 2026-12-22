/*
 * 「画像を書き出す」窓の、シリーズ全体の一括書き出し（フォルダ出力）の実アプリ検査。
 *
 * 出力フォルダのファイルを Python（`python3 -I`・numpy・Pillow・pydicom）で読み戻し、DICOM を pydicom で**直接**読んだ
 * 独立の期待値と突き合わせる。窓の値はビューアの状態（MCP の get_viewer_state）から取り、DICOM の窓の値とも照らす。
 *  - 枚数: フォルダのファイル数 ＝ ビューアの状態のスライス数。範囲つきで開いたタイルでは、その範囲の枚数（連続した位置）
 *  - 既定のまま（範囲を「シリーズ全体」にするだけ）の経路を 1 つ通す
 *  - 原寸 8bit: 全ファイルが、1 つの窓の式 clip(round((v−(WC−WW/2))×255/WW),0,255) の予測値と一致（全枚で窓が同じ）。
 *    窓をずらした予測値とは一致しない（負例。検出器が空振りしていない）
 *  - 数値のまま（float32 TIFF）: 全ファイルが HU とビット一致
 *  - 中止: 子フォルダが残らず、出力先に置いた別ファイルは無傷（途中まで書かれていたことを先に確かめる。間に合わなければ未達）
 *  - 秘匿: 全ファイルのバイト列・名前・フォルダ名に患者名・ID が 0 件（先に画面上の文字として実在確認）
 *  - 内容が「画面のまま」でも「シリーズ全体」は選べ、選ぶと内容が原寸へ自動で切り替わる（注記あり）。逆に戻すと範囲が 1 枚に戻る
 *  - ThickSlab 表示中は「シリーズ全体」が選べない（負例）。オフに戻すと選べる（正例）
 *  - 実測: 1 枚あたりの時間・全体の時間・renderer のヒープ（CDP の Runtime.getHeapUsage）の増え方を標準出力に記録
 *
 * 保存先は、フォルダ選択ダイアログ（dialog.showOpenDialog）の差し替えで固定する。
 *
 * 実行（automator/ で。frontend の node_modules・desktop の electron・desktop/mcpCli.js が要る）:
 *   GRAPHY_AUTOMATOR_HTTP_PORT=18441 GRAPHY_AUTOMATOR_SCP_PORT=18442 GRAPHY_AUTOMATOR_VITE_PORT=18443 \
 *     timeout 900 npx tsx src/spike/imageExportSeriesCheck.ts
 * 前提: backend jar（今のビルド）、fixture ct-basic（無ければ GRAPHY_CT_BASIC_DIR で指す）、python3（numpy・Pillow・pydicom）。
 * 窓の撮影は GRAPHY_SHOTS_DIR（既定は .results/image-export-series/shots）。
 * 結果は 合格・失敗・未達（前提待ち）を分けて数える。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { CDPSession, Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importFixtureCategory, importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "image-export-series");
const SHOTS = process.env.GRAPHY_SHOTS_DIR ?? path.join(OUT, "shots");
const py = process.env.GRAPHY_TEST_PYTHON ?? "python3";
const NAME_NEEDLES = ["HCC_001"]; // 検査データの患者名・ID（DICOM から読んだ値で上書きする）
let passed = 0;
const failures: string[] = [];
const unreached: string[] = [];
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

// ── Python（読み戻し）。引数: <コマンド> <JSON>。出力は JSON 1 行 ─────────────────────────────
const PYLIB = `
import glob, json, os, re, sys
import numpy as np, pydicom
from PIL import Image
cmd, a = sys.argv[1], json.loads(sys.argv[2])

def load_dicoms(d):
    out = []
    for f in sorted(glob.glob(d + "/**/*", recursive=True)):
        try:
            ds = pydicom.dcmread(f)
            ds.Rows
        except Exception:
            continue
        out.append((f, ds))
    return out

def hu(ds):
    raw = ds.pixel_array.astype(np.float64)
    return (raw * float(ds.get("RescaleSlope", 1)) + float(ds.get("RescaleIntercept", 0))).astype(np.float32)

def win8(v, wc, ww, mode):
    x = (v.astype(np.float64) - (wc - ww / 2.0)) * 255.0 / ww
    x = np.floor(x + 0.5) if mode == 0 else np.rint(x)
    return np.clip(x, 0, 255).astype(np.int32)

def first(x):
    return float(x[0]) if hasattr(x, "__len__") and not isinstance(x, str) else float(x)

def groups(dicoms):
    g = {}
    for f, ds in dicoms:
        g.setdefault(str(ds.SeriesInstanceUID), {})[int(ds.InstanceNumber)] = ds
    return g

def insts_of(files):
    out = []
    for f in files:
        m = re.search(r"_I(\\d+)\\.", os.path.basename(f))
        out.append(int(m.group(1)) if m else None)
    return out

def pick(g, insts):
    for uid, d in g.items():
        if all(i in d for i in insts):
            return uid, d
    return None, None

if cmd == "ident":
    ds = load_dicoms(a["dir"])[0][1]
    g = groups(load_dicoms(a["dir"]))
    print(json.dumps({"name": str(ds.PatientName), "id": str(ds.PatientID), "date": str(ds.get("StudyDate", "")), "mod": str(ds.Modality),
        "series": [{"n": len(d), "wc": first(next(iter(d.values())).WindowCenter), "ww": first(next(iter(d.values())).WindowWidth)} for d in g.values()]}))
elif cmd == "wins":
    g = groups(load_dicoms(a["dir"]))
    print(json.dumps({"wins": sorted({(first(ds.WindowCenter), first(ds.WindowWidth)) for d in g.values() for ds in d.values()}), "rows": [int(next(iter(d.values())).Rows) for d in g.values()]}))
elif cmd == "verify8":
    files = sorted(glob.glob(a["out"] + "/*"))
    insts = insts_of(files)
    if any(i is None for i in insts):
        print(json.dumps({"error": "名前に _I<番号> が無い", "files": [os.path.basename(f) for f in files]})); sys.exit(0)
    uid, d = pick(groups(load_dicoms(a["dir"])), insts)
    if d is None:
        print(json.dumps({"error": "出力の番号を全て含むシリーズが無い", "insts": insts})); sys.exit(0)
    order = sorted(d)
    pos = [order.index(i) for i in insts]
    res = []
    for f, i in zip(files, insts):
        im = Image.open(f)
        arr = np.asarray(im).astype(np.int32)
        gray = arr if arr.ndim == 2 else arr[..., 0]
        isgray = arr.ndim == 2 or bool((arr[..., 0] == arr[..., 1]).all() and (arr[..., 1] == arr[..., 2]).all())
        ds = d[i]
        if ds.Rows * a["scale"] != gray.shape[0] or ds.Columns * a["scale"] != gray.shape[1]:
            res.append({"inst": i, "shapeMismatch": list(gray.shape), "nDiff": -1, "maxDiff": -1, "gray": isgray}); continue
        best = None
        for m in (0, 1):
            e = win8(hu(ds), a["wc"], a["ww"], m)
            if a.get("invert"): e = 255 - e
            if a["scale"] > 1: e = np.kron(e, np.ones((a["scale"], a["scale"]), dtype=np.int32))
            diff = np.abs(e - gray)
            r = {"inst": i, "nDiff": int((diff > a.get("tol", 0)).sum()), "maxDiff": int(diff.max()), "meanDiff": float(diff.mean()), "gray": isgray, "format": im.format, "mode": im.mode}
            if best is None or r["nDiff"] < best["nDiff"]: best = r
        best["distinct"] = int(len(np.unique(gray)))
        res.append(best)
    print(json.dumps({"uid": uid, "seriesCount": len(d), "n": len(files), "insts": insts, "positions": pos, "files": res}))
elif cmd == "verifyvals":
    files = sorted(glob.glob(a["out"] + "/*"))
    insts = insts_of(files)
    if any(i is None for i in insts):
        print(json.dumps({"error": "名前に _I<番号> が無い"})); sys.exit(0)
    uid, d = pick(groups(load_dicoms(a["dir"])), insts)
    if d is None:
        print(json.dumps({"error": "出力の番号を全て含むシリーズが無い"})); sys.exit(0)
    order = sorted(d)
    res = []
    for f, i in zip(files, insts):
        im = Image.open(f)
        arr = np.asarray(im)
        e = hu(d[i])
        ok = e.shape == arr.shape
        nbit = int((e.view(np.uint32) != arr.astype(np.float32).view(np.uint32)).sum()) if ok else -1
        res.append({"inst": i, "nBitDiff": nbit, "mode": im.mode, "dtype": str(arr.dtype), "min": float(arr.min()), "expMin": float(e.min())})
    print(json.dumps({"uid": uid, "seriesCount": len(d), "n": len(files), "insts": insts, "positions": [order.index(i) for i in insts], "files": res}))
elif cmd == "zdesc":
    # ビューアの並び（法線方向の位置の昇順）が InstanceNumber の昇順と同じか逆か。IPP と IOP から独立に求める
    rows = []
    for f, ds in load_dicoms(a["dir"]):
        if not hasattr(ds, "ImagePositionPatient"): continue
        iop = [float(x) for x in ds.ImageOrientationPatient]
        n = np.cross(iop[:3], iop[3:])
        rows.append((int(ds.InstanceNumber), float(np.dot(n, [float(x) for x in ds.ImagePositionPatient]))))
    rows.sort()
    print(json.dumps({"descending": rows[0][1] > rows[-1][1], "n": len(rows)}))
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

interface V8File { inst: number; nDiff: number; maxDiff: number; meanDiff?: number; gray: boolean; format?: string; mode?: string; shapeMismatch?: number[]; distinct?: number }
interface V8 { error?: string; uid: string; seriesCount: number; n: number; insts: number[]; positions: number[]; files: V8File[] }
interface VV { error?: string; uid: string; seriesCount: number; n: number; insts: number[]; positions: number[]; files: { inst: number; nBitDiff: number; mode: string; dtype: string; min: number; expMin: number }[] }

// ── 窓の操作 ─────────────────────────────────────────────────────────────────────────────
const dlg = (v: Page, id: string) => v.getByTestId(`image-export-${id}`);

async function openViaMenu(v: Page): Promise<void> {
  await v.getByTestId("viewer2d-menu-file").click();
  await v.getByTestId("viewer2d-file-export-image").click();
  await v.getByTestId("image-export-dialog").waitFor({ timeout: 15_000 });
  await v.waitForFunction(() => {
    const img = document.querySelector('[data-testid="image-export-preview"]') as HTMLImageElement | null;
    return !!img && img.src.startsWith("data:") && img.src.length > 200;
  }, null, { timeout: 15_000 }).catch(() => undefined);
  await v.waitForTimeout(400);
}

async function closeDialog(v: Page): Promise<void> {
  if ((await v.getByTestId("image-export-dialog").count()) === 0) return;
  await dlg(v, "cancel").click().catch(() => undefined);
  await v.getByTestId("image-export-dialog").waitFor({ state: "detached", timeout: 10_000 }).catch(() => undefined);
}

async function setControl(v: Page, id: string, value: string): Promise<void> {
  const el = dlg(v, id);
  const tag = await el.evaluate((e) => e.tagName);
  if (tag === "SELECT") { await el.selectOption(value); return; }
  await el.evaluate((e, val) => {
    const input = e as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, val);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
}

async function shoot(v: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true });
  await v.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/** フォルダ選択ダイアログを差し替え、選んだ場所を固定する。 */
async function pinFolderDialog(d: DesktopDriver, parent: string): Promise<void> {
  await d.app.evaluate(({ dialog }, p) => {
    (dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
  }, parent);
}

const listDir = (p: string): string[] => (fs.existsSync(p) ? fs.readdirSync(p) : []);
/** 出力先の下の子フォルダ（バックアップの sentinel など通常ファイルは除く）。 */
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

// ── 計測（ヒープ） ──────────────────────────────────────────────────────────────────────
interface Measure { label: string; files: number; totalMs: number; perFileMs: number; heapBeforeMB: number; heapPeakMB: number; heapAfterMB: number; bytes: number }
const measures: Measure[] = [];
const MB = (n: number) => Math.round((n / 1048576) * 10) / 10;
async function heapUsed(cdp: CDPSession, gc: boolean): Promise<number> {
  if (gc) await cdp.send("HeapProfiler.collectGarbage").catch(() => undefined);
  return ((await cdp.send("Runtime.getHeapUsage")) as { usedSize: number }).usedSize;
}

/**
 * 開いている窓で「シリーズ全体」を選び、（指定があれば）内容・形式・倍率を変えて［書き出す］を押し、書き終わるまで待つ。
 * 戻り値は出力先の下にできた子フォルダ。
 */
async function exportSeries(
  d: DesktopDriver, v: Page, cdp: CDPSession,
  o: { label: string; parent: string; content?: "auto" | "pixels" | "values"; format?: "png" | "jpeg" | "tiff"; scale?: string; expected: number },
): Promise<string | null> {
  fs.rmSync(o.parent, { recursive: true, force: true });
  fs.mkdirSync(o.parent, { recursive: true });
  await openViaMenu(v);
  // "auto"＝範囲を「シリーズ全体」にするだけ（要素欄・形式は触らない既定の経路）。シリーズ全体では要素欄が無効になり原寸で出る。
  await dlg(v, "range-series").click();
  await v.waitForTimeout(500);
  if (o.content === "auto") {
    check(await dlg(v, "opt-orient").isDisabled() && await dlg(v, "crop").isDisabled() && (await dlg(v, "elements-note").count()) === 1, "（A）既定のまま「シリーズ全体」を押すと、要素欄が無効になり理由が出る（原寸で書き出す）");
    check((await dlg(v, "scale").count()) === 1, "（A）原寸の 8 bit なので倍率が出る");
  }
  if (o.content === "values") await dlg(v, "format-tiff32").click();
  else if (o.format) await dlg(v, `format-${o.format}`).click();
  if (o.scale) await setControl(v, "scale", o.scale);
  await v.waitForTimeout(400);
  await shoot(v, `${o.label}-dialog`);
  await pinFolderDialog(d, o.parent);
  const before = await heapUsed(cdp, true);
  let peak = before;
  const t0 = Date.now();
  await dlg(v, "save").click();
  let shotMid = false;
  let lastCount = -1;
  let lastChange = Date.now();
  let done = false;
  while (Date.now() - t0 < 600_000) {
    peak = Math.max(peak, await heapUsed(cdp, false).catch(() => peak));
    const kids = childDirs(o.parent);
    const n = kids.length ? listDir(path.join(o.parent, kids[0])).length : 0;
    if (n !== lastCount) { lastCount = n; lastChange = Date.now(); }
    if (!shotMid && n >= 2 && n < o.expected && (await dlg(v, "progress").count()) > 0) { shotMid = true; await shoot(v, `${o.label}-progress`); }
    const closed = (await v.getByTestId("image-export-dialog").count()) === 0;
    const progressGone = (await dlg(v, "progress").count()) === 0;
    if (n >= o.expected && (closed || progressGone) && Date.now() - lastChange > 1200) { done = true; break; }
    if (closed && Date.now() - lastChange > 3000) { done = true; break; }
    await new Promise((r) => setTimeout(r, 150));
  }
  const totalMs = Date.now() - t0;
  await v.waitForTimeout(500);
  await shoot(v, `${o.label}-after`);
  await closeDialog(v);
  const after = await heapUsed(cdp, true);
  const kids = childDirs(o.parent);
  const dir = kids.length ? path.join(o.parent, kids[0]) : null;
  const files = dir ? listDir(dir) : [];
  const bytes = dir ? files.reduce((s, n) => s + fs.statSync(path.join(dir, n)).size, 0) : 0;
  const m: Measure = { label: o.label, files: files.length, totalMs, perFileMs: files.length ? Math.round((totalMs / files.length) * 10) / 10 : 0, heapBeforeMB: MB(before), heapPeakMB: MB(peak), heapAfterMB: MB(after), bytes };
  measures.push(m);
  console.log(`  [実測] ${JSON.stringify(m)}${done ? "" : "（時間切れ）"}`);
  return dir;
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  const dir = fixtureDir();
  if (!dir) throw new Error("fixture ct-basic が見つかりません（GRAPHY_CT_BASIC_DIR で指定）");
  const id = pyRun<{ name: string; id: string; date: string; mod: string; series: { n: number; wc: number; ww: number }[] }>("ident", { dir });
  const needles = [...new Set([...NAME_NEEDLES, id.name.split("^")[0], id.id].filter((s) => s.length >= 6))]; // 短い語は圧縮された画素列に偶然出る（実測: 3 文字は PNG の中で 1 件偶然一致）ので使わない
  console.log(`  fixture: ${dir} / ${JSON.stringify(id)} / needles=${JSON.stringify(needles)}`);
  const f = (n: string) => path.join(OUT, n);
  const allOut: string[] = [];
  const allDirs: string[] = [];

  const userData = path.join(OUT, "userdata");
  // 外部クライアントの受け口（読み取りだけ使う。操作の許可は付けない）
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: false }));
  const d = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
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
    const cdp = await v.context().newCDPSession(v);
    await cdp.send("HeapProfiler.enable").catch(() => undefined);
    const pageText = await v.locator("body").innerText();
    check(needles.some((n) => pageText.includes(n)), "患者名・ID が画面の文字として実在する（秘匿の検査の前提）", needles);

    // ビューアの状態（MCP）。読み取りだけ。
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    check(fs.existsSync(endpoint), "MCP の受け口が待ち受けている");
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "image-export-series-check");
    await mcp.init();
    const tiles0 = await viewerTiles(mcp);
    const total = tiles0[0]?.sliceCount ?? 0;
    const wc = tiles0[0]?.windowCenter ?? NaN;
    const ww = tiles0[0]?.windowWidth ?? NaN;
    console.log(`  ビューアの状態: tile1 sliceCount=${total} window=${wc}/${ww} invert=${tiles0[0]?.invert}`);
    check(total >= 10 && Number.isFinite(wc) && Number.isFinite(ww) && ww > 0, "ビューアの状態からスライス数と窓が読める", tiles0[0]);
    const wins = pyRun<{ wins: number[][] }>("wins", { dir });
    check(wins.wins.some(([c, w]) => Math.abs(c - wc) < 0.5 && Math.abs(w - ww) < 0.5), "ビューアの窓は DICOM の窓の値のどれかと一致（独立の照合）", { viewer: [wc, ww], dicom: wins.wins });
    check(tiles0[0]?.invert !== true, "反転なしで始める");

    console.log("\n[1] 既定のまま（範囲を「シリーズ全体」にするだけ）。枚数＝ビューアの状態のスライス数");
    await openViaMenu(v);
    check(await dlg(v, "range-current").isChecked(), "範囲の既定は「いま表示中の 1 枚」");
    // 仕様変更: 「内容」の欄と自動切り替えの注記は廃止。範囲は最初の欄で、要素を含める欄の有効・無効で原寸か画面のままかが決まる。
    // 既定のまま（要素・形式を操作せず）範囲だけ変える経路で、シリーズ全体を選べること・要素欄が無効になることを検査する。
    check(await dlg(v, "opt-orient").isChecked() && await dlg(v, "opt-orient").isEnabled(), "既定は要素（方向の文字）を含める＝画面のまま。要素欄は有効");
    check(await dlg(v, "range-series").isEnabled(), "既定で要素を含めていても「シリーズ全体」は選べる");
    check((await dlg(v, "content-pixels").count()) + (await dlg(v, "auto-note").count()) === 0, "「内容」のラジオと自動切り替えの注記は無い（廃止）");
    await dlg(v, "range-series").click();
    await v.waitForTimeout(400);
    check(await dlg(v, "range-series").isChecked(), "範囲は「シリーズ全体」のまま");
    check(await dlg(v, "opt-orient").isDisabled() && await dlg(v, "opt-roi").isDisabled() && await dlg(v, "crop").isDisabled(), "シリーズ全体では要素欄がすべて無効（段 1）");
    check(((await dlg(v, "elements-note").innerText()).trim().length > 0), "無効の理由が出ている");
    await shoot(v, "0-series-elements-disabled");
    check(await dlg(v, "save").isEnabled(), "そのまま書き出せる状態（［書き出す］が有効）");
    await closeDialog(v);
    await openViaMenu(v);
    await dlg(v, "range-series").click();
    await dlg(v, "range-current").click();
    await v.waitForTimeout(400);
    check(await dlg(v, "range-current").isChecked() && await dlg(v, "opt-orient").isEnabled() && await dlg(v, "opt-orient").isChecked(), "範囲を 1 枚に戻すと要素欄がまた有効になり、含めた要素が残っている");
    await shoot(v, "0-back-to-current");
    await closeDialog(v);
    // A は内容を明示操作せず、既定のまま「シリーズ全体」を押す経路（自動で原寸に切り替わる）で書き出す
    const dirA = await exportSeries(d, v, cdp, { label: "A-default", parent: f("pA"), content: "auto", expected: total });
    check(!!dirA, "子フォルダができた（既定のまま押した書き出し）");
    if (dirA) {
      allDirs.push(dirA);
      const filesA = listDir(dirA);
      allOut.push(...filesA.map((n) => path.join(dirA, n)));
      check(filesA.length === total, "ファイル数 ＝ ビューアの状態のスライス数", { files: filesA.length, state: total });
      check(/^GRAPHY_[A-Za-z0-9]{1,16}_S[A-Za-z0-9-]{1,16}$/.test(path.basename(dirA).replace(/ \(\d+\)$/, "")), "子フォルダ名の形が GRAPHY_<Modality>_S<系列>", path.basename(dirA));
      check(new Set(filesA).size === total && filesA.every((n) => /^[A-Za-z0-9_-]{1,80}\.(png|jpg|tif)$/.test(n)), "ファイル名が一意で、許可された文字・拡張子だけ", filesA.slice(0, 3));
      const ext = path.extname(filesA[0]).slice(1);
      console.log(`  既定の出力: 拡張子 ${ext} / 例 ${filesA[0]}`);
      const tol = ext === "jpg" ? 24 : 0;
      const va = pyRun<V8>("verify8", { out: dirA, dir, wc, ww, scale: 1, tol });
      check(!va.error && va.n === total && new Set(va.insts).size === total, "名前の番号が全て異なり、1 つのシリーズに属する", va.error ?? { n: va.n, uid: va.uid });
      check(!va.error && va.seriesCount === total, "出力はそのシリーズの全スライス（シリーズの枚数と一致）", { series: va.seriesCount, out: va.n });
      if (!va.error) {
        if (ext === "jpg") check(va.files.every((x) => (x.meanDiff ?? 99) < 3), "（JPEG）全ファイルが予測値と平均 3 以内", va.files.map((x) => x.meanDiff).slice(0, 5));
        else check(va.files.every((x) => x.nDiff === 0), "全ファイルが同じ窓の式の予測値と 1 画素も違わない（全枚で窓が同じ）", va.files.filter((x) => x.nDiff !== 0).slice(0, 3));
        check(va.files.every((x) => x.gray && (x.distinct ?? 0) > 10), "全ファイルがグレーで階調がある（真っ黒でない）", va.files.filter((x) => !x.gray || (x.distinct ?? 0) <= 10).slice(0, 3));
        const sh = pyRun<V8>("verify8", { out: dirA, dir, wc: wc + 250, ww, scale: 1, tol });
        check(!sh.error && sh.files.filter((x) => x.nDiff > 0).length >= total * 0.8, "窓をずらした予測値とは、ほとんどのファイルで一致しない（負例）", { diff: sh.files.filter((x) => x.nDiff > 0).length, total });
      }
    }

    console.log("\n[2] 数値のまま（float32 TIFF）: 全ファイルが HU とビット一致");
    const dirB = await exportSeries(d, v, cdp, { label: "B-values", parent: f("pB"), content: "values", format: "tiff", expected: total });
    check(!!dirB, "子フォルダができた");
    if (dirB) {
      allDirs.push(dirB);
      const filesB = listDir(dirB);
      allOut.push(...filesB.map((n) => path.join(dirB, n)));
      check(filesB.length === total && filesB.every((n) => n.endsWith(".tif")), "ファイル数 ＝ スライス数、拡張子は .tif", { files: filesB.length, state: total });
      const vb = pyRun<VV>("verifyvals", { out: dirB, dir });
      check(!vb.error && vb.n === total, "読み戻せて、1 つのシリーズに属する", vb.error ?? { n: vb.n });
      if (!vb.error) {
        check(vb.files.every((x) => x.mode === "F" && x.dtype === "float32"), "全ファイルが float32", vb.files.filter((x) => x.mode !== "F").slice(0, 3));
        check(vb.files.every((x) => x.nBitDiff === 0), "全ファイルが DICOM 直読みの HU（slope・intercept 1 回）とビット一致", vb.files.filter((x) => x.nBitDiff !== 0).slice(0, 3));
        check(new Set(vb.insts).size === total, "全ファイルが別のスライス（同じ画像の繰り返しでない）", vb.insts.length);
      }
    }

    console.log("\n[3] 中止: 子フォルダが残らず、出力先に置いた別ファイルは無傷");
    let aborted = false;
    for (const scale of ["4", "6", "8"]) {
      const parent = f(`pC${scale}`);
      fs.rmSync(parent, { recursive: true, force: true });
      fs.mkdirSync(parent, { recursive: true });
      const keep = path.join(parent, "keep.txt");
      fs.writeFileSync(keep, "別ファイル（中止で消えてはいけない）\n");
      const keepBytes = fs.readFileSync(keep);
      await openViaMenu(v);
      await dlg(v, "range-series").click();
      await dlg(v, "format-png").click();
      await setControl(v, "scale", scale);
      await v.waitForTimeout(400);
      await pinFolderDialog(d, parent);
      await dlg(v, "save").click();
      // 途中まで書かれたのを見てから止める。
      let seen = 0;
      const t0 = Date.now();
      while (Date.now() - t0 < 120_000) {
        const k = childDirs(parent);
        seen = k.length ? listDir(path.join(parent, k[0])).length : 0;
        if (seen >= 2) break;
        if ((await v.getByTestId("image-export-dialog").count()) === 0) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      const abortBtn = dlg(v, "abort");
      const canAbort = seen >= 2 && seen < total && (await abortBtn.count()) > 0;
      if (!canAbort) {
        // 間に合わなかった（先に書き終えた）。出来た子フォルダは次の試行の前に消す。
        console.log(`  倍率 ×${scale}: 中止の前に書き終えた（seen=${seen}/${total}）。もっと重い設定でやり直す`);
        await v.getByTestId("image-export-dialog").waitFor({ state: "detached", timeout: 120_000 }).catch(() => undefined);
        await closeDialog(v);
        continue;
      }
      await shoot(v, `C-abort-before-scale${scale}`);
      await abortBtn.click();
      let gone = false;
      for (let i = 0; i < 200; i++) {
        if ((await dlg(v, "progress").count()) === 0 && childDirs(parent).length === 0) { gone = true; break; }
        await new Promise((r) => setTimeout(r, 100));
      }
      await v.waitForTimeout(1500);
      await shoot(v, `C-abort-after-scale${scale}`);
      await closeDialog(v);
      check(seen >= 2 && seen < total, `中止の前に途中まで書かれていた（${seen}/${total} 枚）`, { seen, total });
      check(gone && childDirs(parent).length === 0, "中止後、子フォルダが残らない", listDir(parent));
      check(fs.existsSync(keep) && fs.readFileSync(keep).equals(keepBytes), "出力先に置いた別ファイル（keep.txt）は無傷");
      check(JSON.stringify(listDir(parent)) === JSON.stringify(["keep.txt"]), "出力先には keep.txt だけが残る", listDir(parent));
      // 中止の後も窓が使える（もう一度開ける）
      await openViaMenu(v);
      check(await dlg(v, "save").isEnabled(), "中止のあとも窓を開き直して書き出しを押せる");
      await closeDialog(v);
      aborted = true;
      break;
    }
    if (!aborted) pending("中止の検査", "倍率 ×4・×6・×8 のどれでも、中止を押す前に書き終えた（遅い設定が必要）");

    console.log("\n[4] ThickSlab 表示中は「シリーズ全体」が選べない（負例）。オフに戻すと選べる（正例）");
    // 前回の選択を 32 bit TIFF にしてから ThickSlab を掛ける（ブロックされた形式の記憶が、見た目だけでなく要素欄にも効かないことの確認）。
    {
      const pT = f("pT");
      fs.rmSync(pT, { recursive: true, force: true });
      fs.mkdirSync(pT, { recursive: true });
      await openViaMenu(v);
      await dlg(v, "range-series").click();
      await dlg(v, "format-tiff32").click();
      await v.waitForTimeout(300);
      await pinFolderDialog(d, pT);
      await dlg(v, "save").click();
      await v.getByTestId("image-export-dialog").waitFor({ state: "detached", timeout: 300_000 }).catch(() => undefined);
      check(childDirs(pT).length === 1, "（前準備）前回の選択を 32 bit TIFF にして書き出した", listDir(pT));
    }
    await v.getByTestId("viewer2d-menu-view").click();
    await v.getByTestId("menu-slab-mip").hover();
    await v.getByRole("button", { name: /MIP（最大値投影|^MIP \(/ }).first().click();
    await v.waitForTimeout(2000);
    const slab = v.locator("select").filter({ hasText: "5.0 mm" }).first();
    await slab.selectOption({ label: "20.0 mm" }).catch(() => console.log("  厚さの選択に失敗"));
    await v.waitForTimeout(5000);
    await openViaMenu(v);
    // 合成表示中は「原寸」「数値」自体が選べない（内容は「画面のまま」に固定）ので、そこから「シリーズ全体」は選べない
    check(await dlg(v, "format-tiff32").isDisabled() && (await dlg(v, "format-tiff32-block").count()) === 1, "ThickSlab 表示中は 32 bit TIFF（校正値）も選べず、理由が横に出る（前提・負例）");
    // 前回の選択が 32 bit TIFF でも、ブロック中は形式の見た目と内部が一致し、要素欄が有効で四隅の文字を含められる。
    check(await dlg(v, "format-png").isChecked() && !(await dlg(v, "format-tiff32").isChecked()), "ThickSlab＋前回 32 bit TIFF: 形式は PNG が選ばれている");
    // 四隅の文字・ROI・カラーバーは、この画面に無い要素（ROI 0 件など）なので無効が正しい。画面にある方位文字で、含められることを見る。
    await dlg(v, "opt-orient").check({ timeout: 5_000 }).catch(() => undefined);
    check(await dlg(v, "opt-orient").isEnabled() && await dlg(v, "opt-orient").isChecked(), "ThickSlab＋前回 32 bit TIFF: 画面にある要素（方位文字）が有効で、含められる");
    check((await dlg(v, "elements-note").innerText().catch(() => "")).includes("この形式では要素を含められません") === false, "ThickSlab＋前回 32 bit TIFF: 「この形式では要素を含められません」が出ない");
    await shoot(v, "D-thickslab-dialog");
    const radio = dlg(v, "range-series");
    const disabled = await radio.isDisabled().catch(() => true);
    if (!disabled) await radio.click({ force: true }).catch(() => undefined);
    const checkedOn = await radio.isChecked().catch(() => false);
    check(disabled && !checkedOn, "ThickSlab 表示中は「シリーズ全体」が選べない（無効で、押しても選ばれない）", { disabled, checkedOn });
    const why = (await dlg(v, "series-blocked").innerText().catch(() => "")).trim();
    check(why.length > 0, "拒否の理由が画面に出ている", why);
    await shoot(v, "D-thickslab-blocked");
    check((await dlg(v, "range-current").isChecked()), "範囲は「いま表示中の 1 枚」のまま");
    await closeDialog(v);
    await v.getByTestId("viewer2d-menu-view").click();
    await v.getByTestId("menu-slab-mip").hover();
    await v.getByTestId("menu-slab-off").click();
    await v.waitForTimeout(3000);
    await openViaMenu(v);
    await v.waitForTimeout(300);
    check(await dlg(v, "range-series").isEnabled(), "ThickSlab をオフにすると、また選べる（正例）");
    check((await dlg(v, "series-blocked").count()) === 0, "拒否の理由は消える");
    check(await dlg(v, "format-tiff32").isEnabled() && (await dlg(v, "format-tiff32-block").count()) === 0, "32 bit TIFF も選べる（理由は消える・正例）");
    await closeDialog(v);

    console.log("\n[5] 範囲つきで開いたタイル: その範囲の枚数（連続した位置）");
    const FROM = 5, TO = 14, RANGE_N = TO - FROM + 1;
    const tilesBefore = (await viewerTiles(mcp)).length;
    await v.getByTestId("series-open-range").first().click();
    await v.getByTestId("open-range-dialog").waitFor({ timeout: 15_000 });
    await v.getByTestId("open-range-index").fill(`${FROM}-${TO}`);
    await v.waitForTimeout(400);
    console.log(`  範囲の状態: ${(await v.getByTestId("open-range-status").innerText()).trim()}`);
    await v.getByTestId("open-range-confirm").click();
    await v.getByTestId("open-range-dialog").waitFor({ state: "detached", timeout: 15_000 });
    await v.waitForTimeout(4000);
    const tiles1 = await viewerTiles(mcp);
    const ri = tiles1.findIndex((t) => t.sliceCount === RANGE_N);
    check(ri >= 0, `範囲つきタイルが開いた（ビューアの状態に sliceCount=${RANGE_N} のタイルがある）`, { before: tilesBefore, tiles: tiles1.map((t) => t.sliceCount) });
    if (ri >= 0) {
      // そのタイルへフォーカスを移す（窓の書き出しは、フォーカス中のタイルを対象にする）。
      const hosts = v.getByTestId("viewer2d-canvas-host");
      const nHosts = await hosts.count();
      console.log(`  タイル ${ri + 1}/${tiles1.length}、canvas host ${nHosts} 個`);
      await hosts.nth(Math.min(ri, nHosts - 1)).click({ position: { x: 30, y: 30 } }).catch(() => undefined);
      await v.waitForTimeout(800);
      await shoot(v, "E-range-tile");
      const wcR = tiles1[ri].windowCenter ?? wc, wwR = tiles1[ri].windowWidth ?? ww;
      const dirE = await exportSeries(d, v, cdp, { label: "E-range", parent: f("pE"), content: "pixels", format: "png", scale: "1", expected: RANGE_N });
      check(!!dirE, "子フォルダができた");
      if (dirE) {
        allDirs.push(dirE);
        const filesE = listDir(dirE);
        allOut.push(...filesE.map((n) => path.join(dirE, n)));
        check(filesE.length === RANGE_N, `ファイル数 ＝ 範囲の枚数（${RANGE_N}）。全体（${total}）ではない`, { files: filesE.length, range: RANGE_N, total });
        const ve = pyRun<V8>("verify8", { out: dirE, dir, wc: wcR, ww: wwR, scale: 1 });
        check(!ve.error && ve.n === RANGE_N, "読み戻せる", ve.error ?? ve.n);
        if (!ve.error) {
          const p = [...ve.positions].sort((a, b) => a - b);
          check(p.every((x, i) => i === 0 || x === p[i - 1] + 1), "シリーズの中で連続した位置のスライス", p);
          // 範囲の数え方はビューアの並び（法線方向の位置の昇順）。InstanceNumber 順と逆なら、番号順の位置は両端から数え直す
          const zd = pyRun<{ descending: boolean; n: number }>("zdesc" , { dir }) as unknown as { descending: boolean; n: number };
          const lo = zd.descending ? zd.n - TO : FROM - 1, hi = zd.descending ? zd.n - FROM : TO - 1;
          check(p.length === RANGE_N && p[0] === lo && p[p.length - 1] === hi, `位置がビューアの並びの範囲 ${FROM}〜${TO} 枚目と一致（番号順の位置 ${lo}〜${hi}。位置の向きは IPP・IOP から独立に算出: ${zd.descending ? "番号順と逆" : "番号順と同じ"}）`, { p, zd });
          check(ve.files.every((x) => x.nDiff === 0), "全ファイルが同じ窓の式の予測値と一致", ve.files.filter((x) => x.nDiff !== 0).slice(0, 3));
        }
      }
    }

    console.log("\n[6] 秘匿: 全ファイルのバイト列・名前・フォルダ名に患者名・ID が 0 件");
    const g = pyRun<{ hits: Record<string, number>; n: number }>("grep", { files: allOut, needles });
    check(g.n > 0 && g.n === allOut.length, `検査したファイル数が出力の全数（${allOut.length}）`, g.n);
    check(Object.values(g.hits).every((n) => n === 0), "バイト列に患者名・ID が 0 件（全ファイル合算）", g.hits);
    const names = [...allOut.map((p) => path.basename(p)), ...allDirs.map((p) => path.basename(p))];
    check(names.every((n) => needles.every((s) => !n.includes(s)) && !n.includes(id.date)), "ファイル名・フォルダ名に患者名・ID・日付が入らない", names.slice(0, 4));
    // 検出器の健全性（正例）: 患者名を含む偽ファイルでは数えられる
    const probe = f("probe.bin");
    fs.writeFileSync(probe, Buffer.from(`xx${needles[0]}yy`));
    check(pyRun<{ hits: Record<string, number> }>("grep", { files: [probe], needles }).hits[needles[0]] >= 1, "（正例）検出器は、患者名を含むファイルでは 1 件以上を数える");

    console.log("\n[7] 実測（数値の創作はしない。上の [実測] 行の再掲）");
    for (const m of measures) console.log(`  ${m.label}: ${m.files} 枚 / 全体 ${m.totalMs} ms / 1 枚あたり ${m.perFileMs} ms / ヒープ 開始 ${m.heapBeforeMB} MB → 最大 ${m.heapPeakMB} MB → 終了(GC 後) ${m.heapAfterMB} MB / 出力 ${MB(m.bytes)} MB`);
    fs.writeFileSync(f("measures.json"), JSON.stringify(measures, null, 2));
    await v.close();
  } finally {
    mcp?.close?.();
    await d.stop();
  }
  console.log(`\n結果: 合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  if (failures.length) console.log(failures.map((x) => `  - 失敗: ${x}`).join("\n"));
  if (unreached.length) console.log(unreached.map((x) => `  - 未達: ${x}`).join("\n"));
  process.exit(failures.length || unreached.length ? 1 : 0);
}

void main();
