/*
 * 「画像を書き出す」窓（PNG・JPEG・TIFF）の実アプリ検査。
 *
 * 保存ファイルを Python（numpy・Pillow・pydicom）で読み戻し、DICOM を pydicom で**直接**読んだ独立の期待値と突き合わせる。
 *  - 画面のまま・PNG: 画素がプレビューと完全一致、大きさが canvas の実寸と同じ、既定（四隅の文字オフ・JPEG 品質 90）
 *  - 原寸 8bit: 大きさが Columns×Rows（倍率 n で n 倍・最近傍）、画素が窓の式の予測値と一致、白黒反転、TIFF 8bit
 *  - 数値のまま（float32 TIFF）: 値が rescale 済みの値とビット一致（二重適用なら空気が約 −2000 になって落ちる）
 *  - 四隅の文字: オンはオフと異なり（正例）、オフは文字なしの canvas と一致（負例）
 *  - 全形式のバイト列に検査データの患者名・ID が 0 件（先に画面上の文字として実在を確かめる）。ファイル名にも入らない
 *  - JPEG: 品質を変えると大きさが変わる
 *  - ⤓ のクリックで窓が開き、ドラッグは従来どおり PNG を OS へ渡す
 *
 * 実行（automator/ で。frontend の node_modules が要る）:
 *   GRAPHY_AUTOMATOR_HTTP_PORT=18431 GRAPHY_AUTOMATOR_SCP_PORT=18432 GRAPHY_AUTOMATOR_VITE_PORT=18433 \
 *     timeout 600 npx tsx src/spike/imageExportCheck.ts
 * 前提: backend jar、fixture ct-basic（無ければ GRAPHY_CT_BASIC_DIR で指す）、python3（numpy・Pillow・pydicom）。
 * 窓の撮影は GRAPHY_SHOTS_DIR（既定は .results/image-export/shots）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { dragOnCanvasHost } from "../common/pointerDrag.js";
import { importFixtureCategory, importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "image-export");
const SHOTS = process.env.GRAPHY_SHOTS_DIR ?? path.join(OUT, "shots");
const HOST = "viewer2d-canvas-host";
const py = process.env.GRAPHY_TEST_PYTHON ?? "python3";
const NAME_NEEDLES = ["HCC_001", "HCC"]; // 検査データの患者名・ID（DICOM から読んだ値で上書きする）
let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    failures.push(label);
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

// ── Python（読み戻し）。引数: <コマンド> <JSON>。出力は JSON 1 行 ─────────────────────────────
const PYLIB = `
import glob, json, sys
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

def rgb(path):
    im = Image.open(path)
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        bg = Image.new("RGBA", im.size, (0, 0, 0, 255)); bg.alpha_composite(im); im = bg
    return np.asarray(im.convert("RGB")).astype(np.int32)

if cmd == "info":
    im = Image.open(a["file"])
    print(json.dumps({"format": im.format, "mode": im.mode, "size": list(im.size), "bytes": len(open(a["file"], "rb").read())}))
elif cmd == "cmp":
    x, y = rgb(a["a"]), rgb(a["b"])
    if x.shape != y.shape:
        print(json.dumps({"same": False, "shapes": [list(x.shape), list(y.shape)]})); sys.exit(0)
    d = np.abs(x - y).max(axis=2) > a.get("tol", 0)
    h, w = d.shape
    c = d[h // 4: h * 3 // 4, w // 4: w * 3 // 4]
    print(json.dumps({"same": True, "maxDiff": int(np.abs(x - y).max()), "diff": int(d.sum()), "central": int(c.sum()), "nonBlack": int((y.sum(axis=2) > 30).sum())}))
elif cmd == "pixels8":
    im = Image.open(a["file"])
    arr = np.asarray(im).astype(np.int32)
    gray = arr if arr.ndim == 2 else arr[..., 0]
    isgray = arr.ndim == 2 or bool((arr[..., 0] == arr[..., 1]).all() and (arr[..., 1] == arr[..., 2]).all())
    best = None
    for f, ds in load_dicoms(a["dir"]):
        if ds.Rows * a["scale"] != gray.shape[0] or ds.Columns * a["scale"] != gray.shape[1]:
            continue
        wc, ww = first(ds.WindowCenter), first(ds.WindowWidth)
        for m in (0, 1):
            e = win8(hu(ds), wc, ww, m)
            if a.get("invert"): e = 255 - e
            if a["scale"] > 1: e = np.kron(e, np.ones((a["scale"], a["scale"]), dtype=np.int32))
            diff = np.abs(e - gray)
            r = {"sop": str(ds.SOPInstanceUID), "inst": int(ds.InstanceNumber), "maxDiff": int(diff.max()), "nDiff": int((diff > 0).sum())}
            if best is None or (r["nDiff"], r["maxDiff"]) < (best["nDiff"], best["maxDiff"]): best = r
    print(json.dumps({"mode": im.mode, "shape": list(gray.shape), "isgray": isgray, "best": best, "min": int(gray.min()), "max": int(gray.max()), "distinct": int(len(np.unique(gray)))}))
elif cmd == "values":
    im = Image.open(a["file"])
    arr = np.asarray(im)
    best = None
    for f, ds in load_dicoms(a["dir"]):
        e = hu(ds)
        if e.shape != arr.shape: continue
        nbit = int((e.view(np.uint32) != arr.astype(np.float32).view(np.uint32)).sum())
        r = {"sop": str(ds.SOPInstanceUID), "inst": int(ds.InstanceNumber), "nBitDiff": nbit, "expMin": float(e.min()), "expMax": float(e.max())}
        if best is None or nbit < best["nBitDiff"]: best = r
    print(json.dumps({"mode": im.mode, "dtype": str(arr.dtype), "shape": list(arr.shape), "best": best, "min": float(arr.min()), "max": float(arr.max()), "corner": float(arr[:16, :16].mean()), "median": float(np.median(arr)), "air": int(((arr > -1030) & (arr < -940)).sum())}))
elif cmd == "grep":
    data = open(a["file"], "rb").read()
    print(json.dumps({"hits": {n: data.count(n.encode()) + data.count(n.encode("utf-16-le")) for n in a["needles"]}}))
elif cmd == "ident":
    ds = load_dicoms(a["dir"])[0][1]
    print(json.dumps({"name": str(ds.PatientName), "id": str(ds.PatientID), "date": str(ds.get("StudyDate", "")), "mod": str(ds.Modality), "series": ds.get("SeriesNumber")}))
`;
function pyRun<T>(cmd: string, args: Record<string, unknown>): T {
  const r = spawnSync(py, ["-I", "-c", PYLIB, cmd, JSON.stringify(args)], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`python ${cmd}: ${r.stderr}`);
  return JSON.parse(r.stdout) as T;
}

interface Cmp { same: boolean; maxDiff: number; diff: number; central: number; nonBlack: number; shapes?: unknown }
interface Pix { mode: string; shape: number[]; isgray: boolean; best: { sop: string; inst: number; maxDiff: number; nDiff: number } | null; min: number; max: number; distinct: number }
interface Vals { mode: string; dtype: string; shape: number[]; best: { sop: string; inst: number; nBitDiff: number; expMin: number; expMax: number } | null; min: number; max: number; corner: number; median: number; air: number }
const cmp = (a: string, b: string, tol = 0) => pyRun<Cmp>("cmp", { a, b, tol });

// ── 窓の操作 ─────────────────────────────────────────────────────────────────────────────
const dlg = (v: Page, id: string) => v.getByTestId(`image-export-${id}`);

async function openViaMenu(v: Page): Promise<void> {
  await v.getByTestId("viewer2d-menu-file").click();
  await v.getByTestId("viewer2d-file-export-image").click();
  await v.getByTestId("image-export-dialog").waitFor({ timeout: 15_000 });
  await v.waitForFunction(() => {
    const img = document.querySelector('[data-testid="image-export-preview"]') as HTMLImageElement | null;
    return !!img && img.src.startsWith("data:") && img.src.length > 200;
  }, null, { timeout: 15_000 });
  await v.waitForTimeout(400);
}

async function closeDialog(v: Page): Promise<void> {
  await dlg(v, "cancel").click();
  await v.getByTestId("image-export-dialog").waitFor({ state: "detached", timeout: 10_000 });
}

/** radio・ボタン・select・range・数値欄のどれでも、値を設定する。 */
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

/** チェックを望みの状態にする。無効で変えられないときは false を返す。 */
async function setCheck(v: Page, id: string, want: boolean): Promise<boolean> {
  const el = dlg(v, id);
  if ((await el.isChecked()) === want) return true;
  if (await el.isDisabled()) return false;
  await el.click();
  await v.waitForTimeout(250);
  return (await el.isChecked()) === want;
}

type ElemKey = "roi" | "text" | "orient" | "colorbar" | "crop";
/** 含める要素の状態をそろえる（無効で変えられない要素は、望みが「オフ」で既にオフなら通る）。 */
async function setElems(v: Page, want: Partial<Record<ElemKey, boolean>>): Promise<boolean> {
  let ok = true;
  for (const [k, w] of Object.entries(want) as [ElemKey, boolean][]) {
    const id = k === "crop" ? "crop" : `opt-${k}`;
    if (!(await setCheck(v, id, w))) ok = false;
  }
  return ok;
}
/** 要素を全部外す（＝原寸）。 */
const allOff = (v: Page) => setElems(v, { roi: false, text: false, orient: false, colorbar: false, crop: false });

async function previewTo(v: Page, file: string): Promise<void> {
  const src = (await dlg(v, "preview").getAttribute("src"))!;
  fs.writeFileSync(file, Buffer.from(src.slice(src.indexOf(",") + 1), "base64"));
}

let lastSaved = "";
/** いま開いている窓で［書き出す］を押し、保存先を固定して、書き終わるまで待つ。 */
async function save(d: DesktopDriver, v: Page, file: string): Promise<string> {
  fs.rmSync(file, { force: true });
  await d.app.evaluate(({ dialog }, p) => {
    (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: p });
  }, file);
  await dlg(v, "save").click();
  await v.getByTestId("image-export-dialog").waitFor({ state: "detached", timeout: 30_000 });
  let last = -1;
  for (let i = 0; i < 40; i++) {
    const s = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (s > 0 && s === last) break;
    last = s;
    await new Promise((r) => setTimeout(r, 250));
  }
  lastSaved = file;
  if (!fs.existsSync(file)) throw new Error(`書き出されていません: ${file}`);
  return file;
}

async function shoot(v: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true });
  await v.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function canvasInfo(v: Page): Promise<{ w: number; h: number; url: string }> {
  return v.getByTestId(HOST).locator("canvas").first().evaluate((c) => {
    const cv = c as HTMLCanvasElement;
    return { w: cv.width, h: cv.height, url: cv.toDataURL("image/png") };
  });
}

/** 階調反転。窓が狭いとツールバーの溢れ（…）の中に入るので、見えないときはそちらから押す。 */
async function clickInvert(v: Page): Promise<void> {
  const btn = v.getByTestId("toolbar-invert");
  if (!(await btn.isVisible())) await v.getByTestId("viewer2d-toolbar-more").click();
  await v.getByTestId("toolbar-invert").last().click();
  await v.keyboard.press("Escape").catch(() => undefined);
}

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

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  const dir = fixtureDir();
  if (!dir) throw new Error("fixture ct-basic が見つかりません（GRAPHY_CT_BASIC_DIR で指定）");
  const id = pyRun<{ name: string; id: string; date: string; mod: string; series: number }>("ident", { dir });
  const needles = [...new Set([...NAME_NEEDLES, id.name.split("^")[0], id.id].filter((s) => s.length >= 3))];
  console.log(`  fixture: ${dir} / ${JSON.stringify(id)} / needles=${JSON.stringify(needles)}`);
  const f = (n: string) => path.join(OUT, n);
  const outputs: string[] = [];

  const d = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${path.join(OUT, "userdata")}`] });
  await d.start();
  try {
    await resetDb(d.ports.http);
    // 前回の選択は設定に残る（resetDb では消えない）。既定の検査が前回の実行に左右されないよう、先に消す。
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

    console.log("\n[1] メニューから開く。既定のまま（画面のまま・PNG）");
    const cv0 = await canvasInfo(v);
    fs.writeFileSync(f("canvas0.png"), Buffer.from(cv0.url.slice(cv0.url.indexOf(",") + 1), "base64"));
    await openViaMenu(v);
    await shoot(v, "1-dialog-default");
    check(await dlg(v, "opt-orient").isChecked() && await dlg(v, "elements-note").count() === 1, "既定は要素を含める（方向の文字とスケール）＝画面のまま。説明が出ている");
    check((await dlg(v, "scale").count()) === 0, "画面のままでは倍率は出ない（原寸の 8 bit のときだけ）");
    check((await dlg(v, "content-screen").count()) + (await dlg(v, "content-pixels").count()) + (await dlg(v, "content-values").count()) + (await dlg(v, "auto-note").count()) === 0, "「内容」のラジオと自動切り替えの注記は無い（廃止）");
    check(await dlg(v, "format-png").isChecked(), "形式の既定は PNG");
    check(!(await dlg(v, "opt-text").isChecked()), "四隅の文字は既定でオフ");
        await previewTo(v, f("preview1.png"));
    const pv = pyRun<{ size: number[] }>("info", { file: f("preview1.png") });
    check(pv.size[0] > 50 && cmp(f("preview1.png"), f("preview1.png")).nonBlack > 1000, "プレビューに絵が写っている（真っ黒でない）", pv);
    outputs.push(await save(d, v, f("1-screen.png")));
    const c1 = cmp(f("1-screen.png"), f("preview1.png"));
    check(c1.same && c1.maxDiff === 0, "画面のまま PNG の画素がプレビューと 1 画素も違わない", c1);
    const i1 = pyRun<{ size: number[]; format: string }>("info", { file: f("1-screen.png") });
    check(i1.format === "PNG" && i1.size[0] === cv0.w && i1.size[1] === cv0.h, "大きさが canvas の実寸と同じ", { saved: i1.size, canvas: [cv0.w, cv0.h] });
    const base1 = path.basename(lastSaved);
    check(true, `保存名（参考）: ${base1}`);

    console.log("\n[2] 四隅の文字: オフ同士は一致（負例）、オンは異なる（正例）。要素を全部外すと原寸（画面の大きさでなくなる）");
    await openViaMenu(v);
    check(await setElems(v, { roi: false, text: false, orient: true, colorbar: false, crop: false }), "方向の文字だけを含める状態にできた");
    outputs.push(await save(d, v, f("2-off.png")));
    const cOrient = cmp(f("2-off.png"), f("canvas0.png"));
    check(cOrient.same && cOrient.diff > 0, "方向の文字を含めると、文字なしの canvas と異なる（要素が実際に描かれている・正例）", cOrient);
    await openViaMenu(v);
    check(await setElems(v, { roi: false, text: true, orient: true, colorbar: false }), "四隅の文字を足した");
    await v.waitForTimeout(500);
    await shoot(v, "2-dialog-text-on");
    outputs.push(await save(d, v, f("2-on.png")));
    const cOn = cmp(f("2-on.png"), f("2-off.png"));
    check(cOn.same && cOn.diff > 200, "四隅の文字をオンにするとオフと異なる（四隅の文字が入る・正例）", cOn);
    check(cOn.same && cOn.central === 0, "違うのは周辺だけで、中央は同じ", cOn);
    await openViaMenu(v);
    await setElems(v, { text: false, orient: true });
    outputs.push(await save(d, v, f("2-off-again.png")));
    const cRep = cmp(f("2-off-again.png"), f("2-off.png"));
    check(cRep.same && cRep.diff === 0, "オフ同士は完全に一致する（検出器が空振りしていない）", cRep);
    await openViaMenu(v);
    check(await allOff(v), "要素を全部外せた");
    await shoot(v, "2-dialog-all-off");
    check((await dlg(v, "scale").count()) === 1, "要素を全部外すと（原寸）倍率が出る");
    outputs.push(await save(d, v, f("2-allOff.png")));
    const iAll = pyRun<{ size: number[] }>("info", { file: f("2-allOff.png") });
    check(iAll.size[0] === 512 && iAll.size[1] === 512, "要素ゼロは原寸（512×512）で、画面の大きさ（canvas）ではない", { saved: iAll.size, canvas: [cv0.w, cv0.h] });

    console.log("\n[3] 原寸 8bit（PNG）: 大きさ・窓の式の予測値・倍率・白黒反転");
    await openViaMenu(v);
    await allOff(v);
    await v.waitForTimeout(600);
    await shoot(v, "3-dialog-pixels");
    check(await dlg(v, "format-tiff").isEnabled() && await dlg(v, "format-png").isEnabled(), "原寸では PNG・TIFF が選べる");
    await dlg(v, "format-png").click();
    outputs.push(await save(d, v, f("3-pixels-x1.png")));
    const p1 = pyRun<Pix>("pixels8", { file: f("3-pixels-x1.png"), dir, scale: 1 });
    check(p1.shape[0] === 512 && p1.shape[1] === 512, "大きさが Columns×Rows（512×512）", p1.shape);
    check(p1.isgray, "グレー（RGB の 3 チャンネルが等しい）", p1.mode);
    check(p1.best !== null && p1.best.nDiff === 0, "画素が窓の式 clip(round((v−(WC−WW/2))×255/WW),0,255) の予測値と一致", p1.best);
    check(p1.distinct > 20 && p1.max > 200 && p1.min < 50, "階調がある（真っ黒・真っ白でない）", { distinct: p1.distinct, min: p1.min, max: p1.max });
    const inst = p1.best?.inst;
    await openViaMenu(v);
    await allOff(v);
    await setControl(v, "scale", "2");
    await v.waitForTimeout(500);
    outputs.push(await save(d, v, f("3-pixels-x2.png")));
    const p2 = pyRun<Pix>("pixels8", { file: f("3-pixels-x2.png"), dir, scale: 2 });
    check(p2.shape[0] === 1024 && p2.shape[1] === 1024, "倍率 ×2 で 1024×1024", p2.shape);
    check(p2.best !== null && p2.best.nDiff === 0 && p2.best.inst === inst, "×2 は同じ画像の最近傍の 2 倍（画素 1 つが 2×2）", p2.best);
    await clickInvert(v);
    await v.waitForTimeout(800);
    await openViaMenu(v);
    await allOff(v);
    await setControl(v, "scale", "1");
    outputs.push(await save(d, v, f("3-pixels-inv.png")));
    const pi = pyRun<Pix>("pixels8", { file: f("3-pixels-inv.png"), dir, scale: 1, invert: true });
    const pn = pyRun<Pix>("pixels8", { file: f("3-pixels-inv.png"), dir, scale: 1, invert: false });
    check(pi.best !== null && pi.best.nDiff === 0, "白黒反転すると 255−値 の予測値と一致", pi.best);
    check(pn.best !== null && pn.best.nDiff > 10000, "反転なしの予測値とは一致しない（負例）", pn.best);
    await clickInvert(v);
    await v.waitForTimeout(500);

    console.log("\n[4] TIFF（8bit の原寸／画面のまま）");
    await openViaMenu(v);
    await allOff(v);
    await dlg(v, "format-tiff").click();
    outputs.push(await save(d, v, f("4-pixels.tif")));
    const t8 = pyRun<Pix>("pixels8", { file: f("4-pixels.tif"), dir, scale: 1 });
    check(t8.best !== null && t8.best.nDiff === 0 && t8.shape[0] === 512, "8bit TIFF の画素も窓の式の予測値と一致", t8);
    await openViaMenu(v);
    await setElems(v, { roi: false, text: false, orient: true, colorbar: false, crop: false });
    await dlg(v, "format-tiff").click();
    await previewTo(v, f("preview4.png"));
    outputs.push(await save(d, v, f("4-screen.tif")));
    const ts = cmp(f("4-screen.tif"), f("preview4.png"));
    check(ts.same && ts.maxDiff === 0, "画面のまま TIFF も、プレビューと画素が一致", ts);

    console.log("\n[5] 数値のまま（float32 TIFF）: 値がビット一致、校正の二重適用なし");
    await openViaMenu(v);
    check(await setElems(v, { orient: true, crop: false }), "要素（方向の文字）を含めた状態にした");
    await shoot(v, "5-dialog-elements-on");
    check(await dlg(v, "format-tiff32").isDisabled() && (await dlg(v, "format-tiff32-block").count()) === 1 && await dlg(v, "format-dicom").isDisabled() && (await dlg(v, "format-dicom").count()) === 1, "要素を含めている間は、32 bit TIFF と DICOM は選べず、理由が横に出る（負例）");
    await allOff(v);
    check(await dlg(v, "format-tiff32").isEnabled() && (await dlg(v, "format-tiff32-block").count()) === 0, "要素を全部外すと 32 bit TIFF が選べる（理由は消える）");
    await dlg(v, "format-tiff32").click();
    await v.waitForTimeout(600);
    await shoot(v, "5-dialog-values");
    check(await dlg(v, "opt-orient").isDisabled() && await dlg(v, "opt-roi").isDisabled() && await dlg(v, "crop").isDisabled() && (await dlg(v, "elements-note").count()) === 1, "32 bit TIFF を選ぶと要素欄が無効になり、理由が出る");
    check(await dlg(v, "format-png").isEnabled() && await dlg(v, "format-jpeg").isEnabled(), "32 bit TIFF の選択中も PNG・JPEG は選べる（行き止まりにならない）");
    check((await dlg(v, "scale").count()) === 0, "32 bit TIFF では倍率は出ない");
    outputs.push(await save(d, v, f("5-values.tif")));
    const vv = pyRun<Vals>("values", { file: f("5-values.tif"), dir });
    check(vv.mode === "F" && vv.dtype === "float32", "float32 の TIFF", { mode: vv.mode, dtype: vv.dtype });
    check(vv.best !== null && vv.best.nBitDiff === 0, "値が DICOM から直接計算した HU（slope・intercept 1 回）とビット一致", vv.best);
    check(vv.best !== null && vv.best.inst === inst, "画面のまま・原寸と同じ画像（InstanceNumber）", { values: vv.best?.inst, pixels: inst });
    // この検査データは FOV の外が −2048（raw −1024 + 切片 −1024）なので、四隅は空気ではない。値は上のビット一致で DICOM と一致済み。
    // 二重適用なら全体が −1024 ずれる（FOV 外は −3072、空気は約 −2000）ので、FOV 内の空気（約 −1000）が実在し、最小値が DICOM 直読みの最小値と同じことで見る。
    check(vv.best !== null && vv.min === vv.best.expMin && vv.min > -2100 && vv.air > 2000, "空気が約 −1000 に実在し、最小値は DICOM 直読みと同じ（二重適用なら空気は約 −2000・最小は約 −3072）", { min: vv.min, expMin: vv.best?.expMin, air: vv.air, median: vv.median });

    console.log("\n[6] JPEG: 品質の既定 90、品質で大きさが変わる");
    await openViaMenu(v);
    await dlg(v, "format-jpeg").click();
    await setElems(v, { roi: false, text: false, orient: true, colorbar: false, crop: false });
    await v.waitForTimeout(400);
    await shoot(v, "6-dialog-jpeg");
    check((await dlg(v, "quality").inputValue()) === "90", "JPEG 品質の既定は 90", await dlg(v, "quality").inputValue());
    outputs.push(await save(d, v, f("6-q90.jpg")));
    await openViaMenu(v);
    await dlg(v, "format-jpeg").click();
    await setElems(v, { roi: false, text: false, orient: true, colorbar: false, crop: false });
    await setControl(v, "quality", "30");
    await v.waitForTimeout(300);
    outputs.push(await save(d, v, f("6-q30.jpg")));
    const j90 = pyRun<{ format: string; bytes: number; size: number[] }>("info", { file: f("6-q90.jpg") });
    const j30 = pyRun<{ format: string; bytes: number; size: number[] }>("info", { file: f("6-q30.jpg") });
    check(j90.format === "JPEG" && j30.format === "JPEG", "JPEG として読める", [j90.format, j30.format]);
    check(j30.bytes < j90.bytes * 0.9, "品質 30 は品質 90 より小さい", { q90: j90.bytes, q30: j30.bytes });
    check(j90.size[0] === cv0.w && j90.size[1] === cv0.h, "JPEG も canvas の実寸", j90.size);
    const jc = cmp(f("6-q90.jpg"), f("2-off.png"), 40);
    check(jc.same && jc.diff < 0.02 * cv0.w * cv0.h, "JPEG（90）は PNG とほぼ同じ絵（差の大きい画素 2% 未満）", jc);

    console.log("\n[7] 秘匿: 全形式のバイト列・保存名に患者名・ID が無い");
    const names = outputs.map((p) => path.basename(p));
    for (const p of outputs) {
      const g = pyRun<{ hits: Record<string, number> }>("grep", { file: p, needles });
      check(Object.values(g.hits).every((n) => n === 0), `バイト列に患者名・ID が 0 件: ${path.basename(p)}`, g.hits);
    }
    check(names.every((n) => needles.every((s) => !n.includes(s)) && !n.includes(id.date)), "保存名に患者名・ID・日付が入らない", names);
    await openViaMenu(v);
    const shown = (await dlg(v, "filename").innerText().catch(async () => (await dlg(v, "filename").inputValue()))).trim();
    check(shown.length > 0 && needles.every((s) => !shown.includes(s)) && !shown.includes(id.date), `画面のファイル名に患者名・ID・日付が入らない（${shown}）`);
    check(/^GRAPHY_CT_S\d+_I\d{4}\./.test(shown), "名前の形が GRAPHY_<Modality>_S<系列>_I<4 桁>.<拡張子>", shown);
    await closeDialog(v);

    console.log("\n[7b] 選択中の ROI で切り出し: ROI が無ければ選べず、描くと選べて、オンで画像が小さくなる");
    await openViaMenu(v);
    check(await dlg(v, "crop").isDisabled(), "ROI が無いときは切り出しを選べない（負例）");
    await closeDialog(v);
    await v.getByTestId("viewer2d-menu-roi").click();
    await v.getByRole("button", { name: /矩形 ROI|Rectangle ROI/ }).first().click();
    await dragOnCanvasHost(v, HOST, 100, 80, 0, 10, { fracX: 0.4, fracY: 0.4 });
    await v.waitForTimeout(1500);
    await openViaMenu(v);
    check(await dlg(v, "crop").isEnabled(), "矩形 ROI を描くと切り出しを選べる");
    // 前回の選択（[2] で ROI をオフにした）が残るので、既定ではなく、ROI が選べる（無効でない）ことを見る。
    check(await dlg(v, "opt-roi").isEnabled(), "ROI を含めるが選べる（ROI があるとき）");
    await dlg(v, "format-png").click();
    check(await setElems(v, { roi: false, text: false, orient: true, colorbar: false, crop: false }), "ROI を含めない状態にできた");
    outputs.push(await save(d, v, f("7b-noroi.png")));
    await openViaMenu(v);
    check(await setElems(v, { roi: true, orient: true, crop: false }), "ROI を含めた");
    outputs.push(await save(d, v, f("7b-nocrop.png")));
    const cRoi = cmp(f("7b-nocrop.png"), f("7b-noroi.png"));
    check(cRoi.same && cRoi.diff > 20, "ROI を含めた画像は、含めない画像と異なる（ROI が実際に写る・正例）", cRoi);
    await openViaMenu(v);
    check(await setCheck(v, "crop", true), "切り出しをオンにできた");
    await v.waitForTimeout(500);
    await shoot(v, "7b-dialog-crop");
    outputs.push(await save(d, v, f("7b-crop.png")));
    const n0 = pyRun<{ size: number[] }>("info", { file: f("7b-nocrop.png") });
    const n1 = pyRun<{ size: number[] }>("info", { file: f("7b-crop.png") });
    check(n0.size[0] === cv0.w && n0.size[1] === cv0.h, "切り出しなしは画面の実寸", { saved: n0.size, canvas: [cv0.w, cv0.h] });
    check(n1.size[0] >= 100 && n1.size[1] >= 80 && n1.size[0] < cv0.w * 0.8 && n1.size[1] < cv0.h * 0.9, "切り出しありは小さくなり、ROI（100×80）より小さくならない", { crop: n1.size, full: n0.size });
    check(cmp(f("7b-crop.png"), f("7b-crop.png")).nonBlack > 1000, "切り出し画像に絵が写っている");

    console.log("\n[8] ⤓ のクリックで窓が開く／ドラッグは従来どおり PNG を渡す");
    const dl = v.getByTestId("tile-capture-download").first();
    await dl.waitFor({ state: "visible", timeout: 10_000 });
    await dl.click();
    await v.waitForTimeout(1500);
    await shoot(v, "8-after-click");
    await v.getByTestId("image-export-dialog").waitFor({ timeout: 10_000 });
    check(true, "⤓ のクリックで窓が開く");
    await closeDialog(v);
    await d.app.evaluate(({ webContents }) => {
      const g = globalThis as unknown as { __drag: unknown };
      g.__drag = null;
      for (const w of webContents.getAllWebContents()) {
        (w as unknown as { startDrag: (i: unknown) => void }).startDrag = (item) => { g.__drag = item; };
      }
    });
    await dl.dispatchEvent("dragstart");
    await v.waitForTimeout(800);
    const drag = (await d.app.evaluate(() => (globalThis as unknown as { __drag: { file?: string } | null }).__drag)) as { file?: string } | null;
    check(!!drag?.file && fs.existsSync(drag.file), "ドラッグで OS へ渡すファイルができる", drag);
    if (drag?.file && fs.existsSync(drag.file)) {
      const di = pyRun<{ format: string; size: number[] }>("info", { file: drag.file });
      check(di.format === "PNG" && di.size[0] === cv0.w, "渡されるのは PNG（canvas のまま）で、窓は開かない", di);
      check((await v.getByTestId("image-export-dialog").count()) === 0, "ドラッグでは窓が開かない");
    }
    await shoot(v, "8-after-drag");
    await v.close();
  } finally {
    await d.stop();
  }
  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  if (failures.length) console.log(failures.map((x) => `  - ${x}`).join("\n"));
  process.exit(failures.length ? 1 : 0);
}

void main();
