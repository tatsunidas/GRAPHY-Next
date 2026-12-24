/*
 * 2D ビューアの「動画（MP4）を書き出す…」を実アプリで確かめるスパイク。
 *
 * できた MP4 は ffmpeg でコマに戻し、DICOM を pydicom で直接読んで作った予測（窓の式・numpy の回転と反転）と突き合わせる。
 * アプリの計算は予測に使わない。許容は、予測のコマを同じ形式（H.264・yuv420p）で符号化・復号したときの差をその場で測って使う。
 *  - 既定のまま: コマ数＝スライス数、fps＝設定のシネ速度、各コマの背景の値からスライス番号を逆算
 *  - 範囲と間隔: コマ数 floor((終了−開始)/間隔)+1、i 番目が 開始+i×間隔
 *  - 向き: 左右反転と 90° 回転のあと、画面の撮影での目印の位置と、動画のコマでの目印の位置が同じ
 *  - 窓・白黒反転: 画面操作で変えた値の予測と一致。窓をずらした・反転を外した・向きを戻した予測とは一致しない（負例）
 *  - 拡大して切り出し: コマが小さくなり、切り出さないコマの一部と一致する
 *  - ThickSlab・断面切替: 表示中の合成画像の枚数がコマ数になる
 *  - 中止: 保存されない。変換できない応答（422）: 連番 PNG の ZIP を保存できる（応答は差し替え）
 *  - 1 枚だけのシリーズ: 理由が出て書き出せない
 *
 * 実行（automator/ で。専用ポート）:
 *   GRAPHY_AUTOMATOR_HTTP_PORT=18290 GRAPHY_AUTOMATOR_SCP_PORT=18291 GRAPHY_AUTOMATOR_VITE_PORT=18293 \
 *     timeout 900 npx tsx src/spike/movieExportCheck.ts
 *   MOVIE_MODE=web で Web 版（既定のままの 1 経路。保存はダウンロード）。
 *   MOVIE_PART=phase で、時相方向と時間方向に連結したタイルの検査（下の [P1]〜[P8]。MOVIE_MODE=web なら時相方向の 1 経路）。
 *     時相のファントムは、背景の値から「番号 = 6 × 時相 + スライス」を逆算できる。表示中の画像は、画面の imageId の SOP UID から引く。
 *   MOVIE_REAL_DIR=<CT 1 シリーズのフォルダ> を付けると、実データを既定のまま書き出し、所要時間・ヒープ・ファイルの大きさを測り、
 *   先頭・中央・末尾のコマを PNG に取り出す（目で見る用。.results/movie-export-desktop/real-*.png）。
 * 前提: backend jar（今のビルド）、ffmpeg・ffprobe、python3（numpy・pydicom・Pillow）。
 * 結果は 合格・失敗・未達（前提待ち）を分けて数える。
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { openFirstSeriesInViewer, waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { WebDriver } from "../driver/webDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const MODE = process.env.MOVIE_MODE === "web" ? "web" : "desktop";
const PART = process.env.MOVIE_PART === "phase" ? "phase" : "slice";
const OUT = path.join(AUTOMATOR_ROOT, ".results", `movie-export-${PART === "phase" ? "phase-" : ""}${MODE}`);
const NPZ = 6;
const SHOTS = path.join(OUT, "shots");
const PH = path.join(OUT, "phantom");
const NZ = 12;
const NLONG = 400;
const py = process.env.GRAPHY_TEST_PYTHON ?? "python3";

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

// ── Python（MP4 の読み戻しと予測）。引数: <コマンド> <JSON>。出力は JSON 1 行 ─────────────────
const PYLIB = String.raw`
import glob, json, os, subprocess, sys, tempfile
import numpy as np, pydicom
cmd, a = sys.argv[1], json.loads(sys.argv[2])

def stack(d):
    ds = sorted((pydicom.dcmread(f) for f in glob.glob(d + "/*.dcm")), key=lambda x: int(x.InstanceNumber))
    return np.stack([x.pixel_array.astype(np.float64) for x in ds])

def win8(v, wc, ww, invert):
    x = np.clip(np.rint((v - (wc - ww / 2.0)) * 255.0 / ww), 0, 255)
    return 255 - x if invert else x

# 向き: 0〜3 = 右へ 90° を k 回、+4 = その前に左右反転
def orient(img, o):
    if o >= 4:
        img = np.fliplr(img)
    return np.rot90(img, k=-(o % 4))

def decode(mp4, w, h):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", mp4, "-pix_fmt", "gray", "-f", "rawvideo", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.uint8).reshape(-1, h, w).astype(np.float64)

def roundtrip(frames):
    # 予測のコマを同じ形式で符号化・復号したときの差（符号化で避けられない差）
    n, h, w = frames.shape
    with tempfile.TemporaryDirectory() as t:
        out = os.path.join(t, "r.mp4")
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", f"{w}x{h}", "-r", "10", "-i", "-",
                        "-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p", "-bf", "0", out], input=frames.astype(np.uint8).tobytes(), check=True)
        back = decode(out, w, h)
    return float(np.abs(back - frames).mean(axis=(1, 2)).max())

def even(img):
    # 奇数の辺は、端の 1 列・1 行を複製して偶数にそろえる仕様
    h, w = img.shape
    return np.pad(img, ((0, h % 2), (0, w % 2)), mode="edge")

def spot(img, bright):
    # 目印（明るい箱 / 暗い箱）の重心を、画像の幅・高さに対する割合で返す
    m = img > 235 if bright else img < 5
    ys, xs = np.nonzero(m)
    if len(xs) == 0:
        return None
    return [float(xs.mean() / img.shape[1]), float(ys.mean() / img.shape[0])]

if cmd == "compare":
    vol = stack(a["dir"])
    frames = decode(a["mp4"], a["w"], a["h"])
    res = {"frames": int(frames.shape[0])}
    def predict(o, wc, ww, inv):
        return np.stack([even(orient(win8(vol[i], wc, ww, inv), o)) for i in a["indices"]])
    cands = {}
    for o in range(8):
        p = predict(o, a["wc"], a["ww"], a["invert"])
        if p.shape == frames.shape:
            cands[o] = float(np.abs(p - frames).mean(axis=(1, 2)).max())
    res["byOrientation"] = cands
    if cands:
        best = min(cands, key=cands.get)
        p = predict(best, a["wc"], a["ww"], a["invert"])
        res.update(best=int(best), diff=cands[best], tol=roundtrip(p) + 1.5)
        res["negWindow"] = float(np.abs(predict(best, a["wc"] + a["ww"] * 0.15, a["ww"], a["invert"]) - frames).mean(axis=(1, 2)).max())
        res["negInvert"] = float(np.abs(predict(best, a["wc"], a["ww"], not a["invert"]) - frames).mean(axis=(1, 2)).max())
        # 背景（下半分の中央値）から、各コマのスライス番号を逆算する。背景の値は 100 × (z + 1)
        bg = []
        for f in frames:
            v = float(np.median(f))
            v = 255 - v if a["invert"] else v
            bg.append(int(round((v * a["ww"] / 255.0 + (a["wc"] - a["ww"] / 2.0)) / 100.0)) - 1)
        res["slices"] = bg
        res["bright"] = spot(frames[0], not a["invert"])
        res["dark"] = spot(frames[0], a["invert"])
    print(json.dumps(res))
elif cmd == "subimage":
    big = decode(a["big"], a["bw"], a["bh"])[0]
    small = decode(a["small"], a["sw"], a["sh"])[0]
    best = None
    for y in range(0, a["bh"] - a["sh"] + 1):
        for x in range(0, a["bw"] - a["sw"] + 1):
            d = float(np.abs(big[y:y + a["sh"], x:x + a["sw"]] - small).mean())
            if best is None or d < best[0]:
                best = (d, x, y)
    print(json.dumps({"diff": best[0], "x": best[1], "y": best[2]}))
elif cmd == "sops":
    # SOP UID → 番号（背景の値 100 × (番号 + 1) から）
    out = {}
    for d in a["dirs"]:
        for f in glob.glob(d + "/*.dcm"):
            x = pydicom.dcmread(f)
            out[str(x.SOPInstanceUID)] = int(round(float(np.median(x.pixel_array)) / 100.0)) - 1
    print(json.dumps(out))
elif cmd == "screen":
    from PIL import Image
    img = np.asarray(Image.open(a["png"]).convert("L")).astype(np.float64)
    k = img.shape[1] / a["cssW"]
    x0, y0, x1, y1 = [int(round(v * k)) for v in a["rect"]]
    box = img[max(y0, 0): y1, max(x0, 0): x1]
    print(json.dumps({"bright": spot(box, True), "w": int(box.shape[1]), "h": int(box.shape[0])}))
`;
function pyRun<T>(cmd: string, arg: unknown): T {
  const r = spawnSync(py, ["-I", "-c", PYLIB, cmd, JSON.stringify(arg)], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`python ${cmd}: ${r.stderr}`);
  return JSON.parse(r.stdout) as T;
}
interface Compare {
  frames: number; byOrientation: Record<string, number>; best?: number; diff?: number; tol?: number;
  negWindow?: number; negInvert?: number; slices?: number[]; bright?: [number, number] | null; dark?: [number, number] | null;
}

function probe(file: string): { frames: number; fps: number; width: number; height: number; codec: string } {
  const out = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_frames",
    "-show_entries", "stream=nb_read_frames,r_frame_rate,width,height,codec_name", "-of", "json", file], { encoding: "utf8" });
  const s = (JSON.parse(out) as { streams: Record<string, string>[] }).streams[0];
  const [num, den] = String(s.r_frame_rate).split("/").map(Number);
  return { frames: Number(s.nb_read_frames), fps: den ? num / den : num, width: Number(s.width), height: Number(s.height), codec: String(s.codec_name) };
}
const hasTool = (name: string) => spawnSync(name, ["-version"], { encoding: "utf8" }).status === 0;

// ── 窓の操作 ─────────────────────────────────────────────
const dlg = (v: Page, id: string) => v.getByTestId(`movie-export-${id}`);
async function openDialog(v: Page): Promise<void> {
  await v.getByTestId("viewer2d-menu-file").click();
  await v.getByTestId("viewer2d-file-export-movie").click();
  await v.getByTestId("movie-export-dialog").waitFor({ timeout: 15_000 });
}
async function waitPreview(v: Page): Promise<void> {
  await dlg(v, "preview").waitFor({ timeout: 30_000 });
  await v.waitForTimeout(500);
}
async function waitResult(v: Page, timeoutMs = 180_000): Promise<string> {
  await v.waitForFunction(() => {
    const d = document.querySelector('[data-testid="movie-export-dialog"]');
    return !!d && d.getAttribute("data-busy") === "0" && (d.getAttribute("data-result") ?? "") !== "";
  }, undefined, { timeout: timeoutMs });
  return (await v.getByTestId("movie-export-dialog").getAttribute("data-result")) ?? "";
}
const closeDialog = async (v: Page) => { await dlg(v, "close").click(); await v.getByTestId("movie-export-dialog").waitFor({ state: "detached", timeout: 10_000 }); };
const shoot = async (v: Page, name: string) => { fs.mkdirSync(SHOTS, { recursive: true }); await v.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

/** ja・en のどちらの表示でも押せるよう、ボタンの表題を両方の言語から取る。 */
function titles(key: string): string {
  const out: string[] = [];
  for (const lang of ["ja", "en"]) {
    const src = fs.readFileSync(path.join(AUTOMATOR_ROOT, "..", "frontend", "src", "i18n", `${lang}.ts`), "utf8");
    const m = new RegExp(`"${key.replace(/\./g, "\\.")}": "([^"]+)"`).exec(src);
    if (m) out.push(`button[title="${m[1]}"]`);
  }
  return out.join(", ");
}

async function runDesktop(): Promise<void> {
  const driver = new DesktopDriver();
  await driver.start();
  try {
    const http = driver.ports.http;
    const api = async (p: string): Promise<any> => {
      const r = await fetch(`http://localhost:${http}${p}`);
      if (!r.ok) throw new Error(`${p}: ${r.status}`);
      return r.json();
    };
    await resetDb(http);
    const imp = await importPaths(http, [path.join(PH, "stack")]);
    check(imp.imported === NZ && imp.failed === 0, `ファントムを取り込めた（${NZ} 枚）`, imp);
    const cineFps = Number((await api("/api/settings"))["viewer.cineFps"]) || 10;

    // 保存ダイアログを差し替え、保存先を固定する。呼ばれた回数と既定の名前を控える。
    const saveTo = async (file: string | null) => {
      await driver.app.evaluate(({ dialog }, p) => {
        const g = globalThis as Record<string, unknown>;
        g.__movieSaves = (g.__movieSaves as unknown[] | undefined) ?? [];
        (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async (_w: unknown, o: { defaultPath?: string }) => {
          (g.__movieSaves as unknown[]).push(o?.defaultPath ?? null);
          return p ? { canceled: false, filePath: p } : { canceled: true };
        };
      }, file);
    };
    const saves = async (): Promise<(string | null)[]> => driver.app.evaluate(() => ((globalThis as Record<string, unknown>).__movieSaves as (string | null)[] | undefined) ?? []);

    const mainPage = driver.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
    await openFirstSeriesInViewer(mainPage, createStepRecorder());
    const v = await driver.waitForNewPage(() => mainPage.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await driver.app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.webContents.getURL().includes("2dviewer")) continue;
        w.unmaximize();
        w.setBounds({ x: 0, y: 0, width: 1500, height: 900 });
      }
    });
    await v.waitForTimeout(3000);

    const exportTo = async (name: string, set?: { start?: number; end?: number; step?: number; crop?: boolean }): Promise<{ result: string; file: string }> => {
      const file = path.join(OUT, name);
      fs.rmSync(file, { force: true });
      await saveTo(file);
      await openDialog(v);
      await waitPreview(v);
      if (set?.start !== undefined) await dlg(v, "start").fill(String(set.start));
      if (set?.end !== undefined) await dlg(v, "end").fill(String(set.end));
      if (set?.step !== undefined) await dlg(v, "step").fill(String(set.step));
      if (set?.crop === false) await dlg(v, "crop").uncheck();
      if (set) await waitPreview(v);
      await dlg(v, "save").click();
      const result = await waitResult(v);
      return { result, file };
    };
    const compare = (file: string, indices: number[], wc: number, ww: number, invert: boolean): Compare & { info: ReturnType<typeof probe> } => {
      const info = probe(file);
      return { ...pyRun<Compare>("compare", { dir: path.join(PH, "stack"), mp4: file, w: info.width, h: info.height, indices, wc, ww, invert }), info };
    };
    const all = Array.from({ length: NZ }, (_, i) => i);

    console.log("\n[1] 既定のまま（何も変えずに書き出す）");
    await openDialog(v);
    await waitPreview(v);
    check((await dlg(v, "summary").getAttribute("data-frames")) === String(NZ), `コマ数の表示はスライス数（${NZ}）`, await dlg(v, "summary").innerText());
    check(Number(await dlg(v, "fps").inputValue()) === cineFps, `毎秒のコマ数の既定は設定のシネ速度（${cineFps}）`, await dlg(v, "fps").inputValue());
    check((await dlg(v, "filename").innerText()) === "GRAPHY_CT_S3.mp4", "既定のファイル名に患者名・ID が無い", await dlg(v, "filename").innerText());
    const noteText = await v.getByTestId("movie-export-dialog").innerText();
    check(!noteText.includes("{{") && !noteText.includes("movieExport."), "文言に差し込み漏れ・訳の抜けが無い");
    await shoot(v, "01-dialog-default");
    await closeDialog(v);
    const zText = async () => /Z\s*\d+\s*\/\s*\d+/.exec(await v.getByTestId("series-viewer-root").first().innerText())?.[0] ?? null;
    const zBefore = await zText();
    const a = await exportTo("default.mp4");
    check(a.result === "saved" && fs.existsSync(a.file), "保存できた", a.result);
    check(zBefore !== null && (await zText()) === zBefore, `書き出しの後も、画面のスライス位置の表示は変わらない（${zBefore}）`, await zText());
    await shoot(v, "02-dialog-saved");
    await closeDialog(v);
    const ca = compare(a.file, all, 1000, 2000, false);
    check(ca.info.codec === "h264" && ca.info.frames === NZ && ca.info.fps === cineFps, `MP4（H.264）で、コマ数 ${NZ}・fps ${cineFps}`, ca.info);
    check(ca.info.width === 64 && ca.info.height === 48, "大きさは原寸（64 × 48）", ca.info);
    check(ca.best === 0 && ca.diff! <= ca.tol!, "画素が予測（窓 1000/2000・向きそのまま）と一致", ca);
    check(JSON.stringify(ca.slices) === JSON.stringify(all), "各コマの背景の値から逆算したスライスが 0〜11 の順", ca.slices);
    check(ca.negWindow! > ca.tol! && ca.negInvert! > ca.tol!, "窓をずらした・白黒反転した予測とは一致しない（負例）", { negWindow: ca.negWindow, negInvert: ca.negInvert, tol: ca.tol });
    const names = await saves();
    check(names.length === 1 && names[0] === "GRAPHY_CT_S3.mp4", "保存ダイアログは 1 回で、既定の名前は GRAPHY_CT_S3.mp4", names);

    console.log("\n[2] 範囲と間隔（開始 2・終了 11・間隔 3）");
    const b = await exportTo("range.mp4", { start: 2, end: 11, step: 3 });
    await closeDialog(v);
    const cb = compare(b.file, [1, 4, 7, 10], 1000, 2000, false);
    check(cb.info.frames === 4, "コマ数は floor((11−2)/3)+1 = 4", cb.info);
    check(JSON.stringify(cb.slices) === JSON.stringify([1, 4, 7, 10]), "コマはスライス 2・5・8・11（0 始まりで 1・4・7・10）", cb.slices);
    check(cb.best === 0 && cb.diff! <= cb.tol!, "画素が予測と一致", cb);

    console.log("\n[3] 左右反転と 90° 回転: 画面の目印の位置と、動画の目印の位置が同じ");
    await v.locator(titles("viewer.flipH")).first().click();
    await v.waitForTimeout(800);
    await v.locator(titles("viewer.rotate")).first().click();
    await v.waitForTimeout(1500);
    const canvasPng = path.join(OUT, "screen-oriented.png");
    await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().screenshot({ path: canvasPng });
    // 画面上の画像の範囲（canvas の左上が原点の CSS px）は、検査用の口から取る。撮影からその範囲を切り出して目印を探す。
    const geo = (await v.evaluate(`(function () {
      var d = window.__graphyDebug, vp = d.getViewportGeometry().find(function (x) { return x.imageId; });
      var c = document.querySelector('[data-testid="viewer2d-canvas-host"] canvas').getBoundingClientRect();
      return { rect: d.getImageCanvasRect(vp.viewportId), cssW: c.width };
    })()`)) as { rect: number[]; cssW: number };
    const screen = pyRun<{ bright: [number, number] | null; w: number; h: number }>("screen", { png: canvasPng, ...geo });
    const c = await exportTo("oriented.mp4", { crop: false });
    await closeDialog(v);
    const cc = compare(c.file, all, 1000, 2000, false);
    check(cc.info.width === 48 && cc.info.height === 64, "90° 回したので、コマは 48 × 64（縦長）", cc.info);
    check(cc.best !== undefined && cc.best !== 0 && cc.diff! <= cc.tol!, "画素が、向きを変えた予測のどれか 1 つと一致（そのままの向きではない）", cc);
    check(screen.h > screen.w, "画面でも画像は縦長（この検査の前提）", screen);
    const near = (p: [number, number] | null | undefined, q: [number, number] | null | undefined) => !!p && !!q && Math.abs(p[0] - q[0]) < 0.08 && Math.abs(p[1] - q[1]) < 0.08;
    check(near(screen.bright, cc.bright), "明るい箱の位置（幅・高さに対する割合）が、画面と動画で同じ", { screen: screen.bright, movie: cc.bright });
    const others = Object.entries(cc.byOrientation).filter(([o]) => Number(o) !== cc.best).map(([, d]) => d);
    check(others.length > 0 && others.every((d) => d > cc.tol!), "ほかの向きの予測とは一致しない（負例）", cc.byOrientation);

    console.log("\n[4] 窓と白黒反転を画面操作で変える");
    await v.locator(titles("viewer.invert")).first().click();
    await v.getByTestId("viewer2d-menu-image").click();
    await v.getByTestId("menu-wl-adjust").click();
    const wl = v.getByTestId("wl-adjust-dialog");
    await wl.waitFor({ timeout: 10_000 });
    await wl.locator('input[type="number"]').nth(0).fill("800");
    await wl.locator('input[type="number"]').nth(1).fill("1600");
    await wl.locator('input[type="number"]').nth(1).press("Enter");
    await v.waitForTimeout(1000);
    await v.keyboard.press("Escape");
    await v.waitForTimeout(500);
    await shoot(v, "03-viewer-oriented-inverted");
    const d = await exportTo("window.mp4", { crop: false });
    await shoot(v, "04-dialog-oriented-inverted");
    await closeDialog(v);
    const cd = compare(d.file, all, 800, 1600, true);
    check(cd.best === cc.best && cd.diff! <= cd.tol!, "画素が予測（窓 800/1600・白黒反転・同じ向き）と一致", cd);
    check(cd.negWindow! > cd.tol! && cd.negInvert! > cd.tol!, "窓をずらした・反転を外した予測とは一致しない（負例）", { negWindow: cd.negWindow, negInvert: cd.negInvert, tol: cd.tol });
    const old = pyRun<Compare>("compare", { dir: path.join(PH, "stack"), mp4: d.file, w: cd.info.width, h: cd.info.height, indices: all, wc: 1000, ww: 2000, invert: true });
    check(old.byOrientation[String(cd.best)] > cd.tol!, "変える前の窓（1000/2000）の予測とは一致しない（負例）", old.byOrientation);

    console.log("\n[5] 拡大して、見えている範囲で切り出す");
    for (let i = 0; i < 4; i++) { await v.getByTestId("viewer-zoom-in-btn").first().click(); await v.waitForTimeout(300); }
    await v.waitForTimeout(1200);
    const e = await exportTo("crop.mp4");
    await shoot(v, "05-dialog-crop");
    await closeDialog(v);
    const ie = probe(e.file);
    const f = await exportTo("nocrop.mp4", { crop: false });
    await closeDialog(v);
    const inf = probe(f.file);
    check(inf.width === 48 && inf.height === 64, "切り出しを外すと、拡大していても画像全体（48 × 64）", inf);
    if (ie.width < inf.width || ie.height < inf.height) {
      check(true, `切り出すとコマが小さくなる（${ie.width} × ${ie.height}）`);
      const sub = pyRun<{ diff: number; x: number; y: number }>("subimage", { big: f.file, bw: inf.width, bh: inf.height, small: e.file, sw: ie.width, sh: ie.height });
      check(sub.diff <= cd.tol! + 1.5, "切り出したコマは、切り出さないコマの一部と一致する", sub);
      const cx = sub.x + ie.width / 2, cy = sub.y + ie.height / 2;
      check(Math.abs(cx - inf.width / 2) <= 3 && Math.abs(cy - inf.height / 2) <= 3, "切り出しの中心は画像の中心（拡大は中心が基準。中心の L 字で位置が一意に決まる）", { cx, cy, sub });
    } else {
      pending("切り出しでコマが小さくなる", `拡大しても画像全体が見えていた（${ie.width} × ${ie.height}）`);
    }

    console.log("\n[6] 変換できない応答");
    // 変換できない応答（422）は、応答を差し替えて作る（この PC には ffmpeg があるため）。
    await v.route(/\/api\/angio\/mp4/, (route) => route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ message: "ffmpeg not available" }) }));
    const zipFile = path.join(OUT, "frames.zip");
    fs.rmSync(zipFile, { force: true });
    await saveTo(zipFile);
    await openDialog(v);
    await waitPreview(v);
    await dlg(v, "save").click();
    const r7 = await waitResult(v);
    check(r7 === "needs-ffmpeg" && (await dlg(v, "needs-ffmpeg").count()) === 1, "変換できないときは理由が出る（応答 422 を差し替え）", r7);
    await shoot(v, "06-dialog-needs-ffmpeg");
    await dlg(v, "save-zip").click();
    await dlg(v, "zip-done").waitFor({ timeout: 15_000 }).catch(() => undefined);
    const zipOk = fs.existsSync(zipFile) && fs.readFileSync(zipFile).subarray(0, 2).toString() === "PK";
    check(zipOk, "連番 PNG の ZIP を保存できた");
    if (zipOk) {
      const list = execFileSync(py, ["-I", "-c", "import sys,zipfile; print('\\n'.join(zipfile.ZipFile(sys.argv[1]).namelist()))", zipFile], { encoding: "utf8" }).trim().split("\n");
      check(list.length === NZ && list[0] === "frame_00001.png" && list[NZ - 1] === `frame_${String(NZ).padStart(5, "0")}.png`, `ZIP の中は連番 PNG ${NZ} 枚`, list.slice(0, 3));
    }
    await closeDialog(v);
    await v.unroute(/\/api\/angio\/mp4/);

    console.log("\n[7] ThickSlab・断面切替の表示中は、その合成画像が動画になる");
    for (const title of ["viewer.reset"]) await v.locator(titles(title)).first().click().catch(() => undefined);
    await v.waitForTimeout(1500);
    await v.getByTestId("viewer2d-menu-view").click();
    await v.getByTestId("menu-slab-mip").hover();
    await v.getByRole("button", { name: /MIP（最大値投影|^MIP \(/ }).first().click();
    await v.waitForTimeout(4000);
    await openDialog(v);
    const slabOk = await dlg(v, "preview").waitFor({ timeout: 30_000 }).then(() => true, () => false);
    if (slabOk) {
      const n = Number(await dlg(v, "summary").getAttribute("data-frames"));
      await closeDialog(v);
      const g = await exportTo("slab.mp4");
      await closeDialog(v);
      const ig = probe(g.file);
      const zLabel = /Z\s*\d+\s*\/\s*(\d+)/.exec(await v.locator("body").innerText());
      check(g.result === "saved" && ig.frames === n && n >= 2 && n < NZ && Number(zLabel?.[1]) === n, `ThickSlab 表示中: 画面の枚数の表示（Z 1/${zLabel?.[1]}）・窓のコマ数（${n}）・MP4 のコマ数が同じで、元の ${NZ} 枚より少ない`, ig);
      // MIP は重ねた範囲の最大値なので、背景は元の 1 枚目（値 100）より明るい
      const cg = compare(g.file, Array.from({ length: Math.min(n, NZ) }, (_, i) => i), 1000, 2000, false);
      check((cg.slices?.[0] ?? 0) > 0, "1 コマ目の背景が元の 1 枚目より明るい（合成画像が使われている）", cg.slices);
    } else {
      pending("ThickSlab 表示中の動画", `窓にプレビューが出ない（${await dlg(v, "block").innerText().catch(() => "理由の表示なし")}）`);
      await closeDialog(v);
    }
    await v.locator("label").filter({ hasText: /^ThickSlab$/ }).locator('input[type="checkbox"]').first().uncheck();
    await v.waitForTimeout(2000);

    const coronal = v.getByTestId("reformat-coronal").first();
    if (await coronal.count() && await coronal.isEnabled().catch(() => false)) {
      await coronal.click();
      await v.getByTestId("reformat-badge").first().waitFor({ timeout: 30_000 }).catch(() => undefined);
      await v.waitForTimeout(3000);
      const cor = (await v.evaluate(`(function () {
        var d = window.__graphyDebug, vp = d.getViewportGeometry().find(function (x) { return x.imageId; });
        return d.getImageCanvasRect(vp.viewportId);
      })()`)) as number[];
      const screenRatio = (cor[2] - cor[0]) / (cor[3] - cor[1]);
      const h = await exportTo("coronal.mp4");
      await shoot(v, "07-dialog-coronal");
      await closeDialog(v);
      const ih = probe(h.file);
      // 冠状断は、元の縦（48 行）の数だけ枚数があり、横は 64、縦はスライス方向（12 枚 × 5 mm を 2 mm の画素で 30 行。偶数に丸め）
      check(h.result === "saved" && ih.frames === 48 && ih.width === 64, "冠状断の表示中: コマ数は元の行数（48）、横は 64", ih);
      // 縦は、画面上の画像の縦横比から求めた行数（奇数なら 1 行足して偶数）。変換の側で縮小されていないことを見る。
      const rowsOnScreen = Math.round(ih.width / screenRatio);
      check(ih.height === rowsOnScreen + (rowsOnScreen % 2), `冠状断の表示中: コマの縦（${ih.height}）は、画面の画像の行数（${rowsOnScreen}）を偶数にそろえた値で、縮小されていない`, { screenRatio });
    } else {
      pending("断面切替の表示中の動画", `冠状断のボタンを押せない（数 ${await coronal.count()}・${await coronal.getAttribute("title").catch(() => "")}）`);
    }

    console.log("\n[8] 1 枚だけのシリーズは、理由を出して書き出させない");
    await v.close();
    await resetDb(http);
    await importPaths(http, [path.join(PH, "single")]);
    await mainPage.reload();
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
    await openFirstSeriesInViewer(mainPage, createStepRecorder());
    const v2 = await driver.waitForNewPage(() => mainPage.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v2.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v2.waitForTimeout(3000);
    await openDialog(v2);
    await dlg(v2, "block").waitFor({ timeout: 10_000 }).catch(() => undefined);
    check((await dlg(v2, "block").count()) === 1 && (await dlg(v2, "save").isDisabled()), "1 枚だけ: 理由が出て、書き出しは押せない", await dlg(v2, "block").innerText().catch(() => ""));
    await shoot(v2, "08-dialog-single");
    await v2.close();

    console.log(`\n[9] 中止（${NLONG} 枚のシリーズ。コマを作っている途中で押す）`);
    await resetDb(http);
    await importPaths(http, [path.join(PH, "long")]);
    await mainPage.reload();
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
    await openFirstSeriesInViewer(mainPage, createStepRecorder());
    const v3 = await driver.waitForNewPage(() => mainPage.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v3.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v3.waitForTimeout(4000);
    const abortedFile = path.join(OUT, "aborted.mp4");
    await saveTo(abortedFile);
    const beforeSaves = (await saves()).length;
    await openDialog(v3);
    await waitPreview(v3);
    check((await dlg(v3, "summary").getAttribute("data-frames")) === String(NLONG), `コマ数の表示は ${NLONG}`, await dlg(v3, "summary").innerText());
    await dlg(v3, "scale").selectOption("4").catch(() => undefined);
    await waitPreview(v3);
    await dlg(v3, "save").click();
    await dlg(v3, "progress-row").waitFor({ timeout: 10_000 }).catch(() => undefined);
    await shoot(v3, "09-dialog-progress");
    const pressed = await dlg(v3, "abort").click({ timeout: 3000 }).then(() => true, () => false);
    const r9 = await v3.waitForFunction(() => {
      const el = document.querySelector('[data-testid="movie-export-dialog"]');
      return el && el.getAttribute("data-busy") === "0" ? el.getAttribute("data-result") || "none" : null;
    }, undefined, { timeout: 300_000 }).then((h) => h.jsonValue() as Promise<string>);
    if (pressed && r9 === "canceled") {
      check(!fs.existsSync(abortedFile) && (await saves()).length === beforeSaves, "中止するとファイルは保存されず、保存ダイアログも出ない", await saves());
      check((await dlg(v3, "canceled").count()) === 1 && (await dlg(v3, "save").isEnabled()), "中止の知らせが出て、もう一度書き出せる");
      await shoot(v3, "10-dialog-canceled");
    } else {
      pending("中止", `コマの生成が速く、中止が間に合わなかった（結果 ${r9}）。中止の扱いは単体テストで確認`);
    }
    fs.rmSync(abortedFile, { force: true });
    pending("XA・超音波・カラー・重ね合わせ・90° 単位でない回転の理由の表示", "この検査のデータでは作れない");

    const real = process.env.MOVIE_REAL_DIR;
    if (real && fs.existsSync(real)) {
      console.log("\n[10] 実データ（既定のまま）: 所要時間・ヒープ・大きさ");
      await v3.close();
      await resetDb(http);
      const ri = await importPaths(http, [real]);
      await mainPage.reload();
      await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
      await openFirstSeriesInViewer(mainPage, createStepRecorder());
      const v4 = await driver.waitForNewPage(() => mainPage.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
      await v4.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
      await v4.waitForTimeout(6000);
      const realFile = path.join(OUT, "real.mp4");
      await saveTo(realFile);
      await openDialog(v4);
      await waitPreview(v4);
      const n = Number(await dlg(v4, "summary").getAttribute("data-frames"));
      await shoot(v4, "11-dialog-real");
      const heap = () => v4.evaluate(() => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0);
      const h0 = await heap();
      let peak = h0;
      const t0 = Date.now();
      await dlg(v4, "save").click();
      for (;;) {
        peak = Math.max(peak, await heap());
        const st = await v4.getByTestId("movie-export-dialog").getAttribute("data-busy");
        if (st === "0") break;
        await v4.waitForTimeout(100);
      }
      const ms = Date.now() - t0;
      const rr = await waitResult(v4);
      const ir = rr === "saved" ? probe(realFile) : null;
      // 時相が複数あるシリーズでは、表示中の時相のスライス方向だけが動画になる。画面の枚数の表示（Z 1/N）と突き合わせる。
      const zN = Number(/Z\s*\d+\s*\/\s*(\d+)/.exec(await v4.getByTestId("series-viewer-root").first().innerText())?.[1]);
      check(rr === "saved" && ir?.frames === n && n === zN, `実データ（取り込み ${ri.imported} 枚）: 画面の枚数の表示（${zN}）・窓のコマ数（${n}）・MP4 のコマ数が同じで、保存できた`, { rr, ir });
      if (ir) {
        const mb = (x: number) => Math.round((x / 1048576) * 10) / 10;
        console.log(`  実測: ${n} コマ・${ir.width} × ${ir.height}、${ms} ms（1 コマ ${Math.round(ms / n)} ms）、ヒープ 開始 ${mb(h0)} MB・最大 ${mb(peak)} MB、MP4 ${mb(fs.statSync(realFile).size)} MB`);
        for (const [name, i] of [["first", 0], ["mid", Math.floor(n / 2)], ["last", n - 1]] as const) {
          execFileSync("ffmpeg", ["-y", "-v", "error", "-i", realFile, "-vf", `select=eq(n\\,${i})`, "-vframes", "1", path.join(OUT, `real-${name}.png`)]);
        }
        await v4.keyboard.press("Escape");
        await closeDialog(v4);
        await v4.waitForTimeout(500);
        await v4.locator('[data-testid="viewer2d-canvas-host"] canvas').first().screenshot({ path: path.join(OUT, "real-screen-first.png") });
      }
    }
  } finally {
    await driver.stop();
  }
}

// ── 時相方向・時間方向に連結したタイル ─────────────────────────────────
const T_SLIDER = '[data-testid^="dim-slider-other"]';
const Z_SLIDER = '[data-testid="dim-slider-z"]';
async function setRange(tile: Locator, selector: string, value: number): Promise<void> {
  await tile.locator(selector).first().evaluate((el, val) => {
    const i = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(i, String(val));
    i.dispatchEvent(new Event("input", { bubbles: true }));
    i.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
  await tile.page().waitForTimeout(900);
}
/** 表示中の画像の番号（6 × 時相 + スライス）。画面の imageId に含まれる SOP UID から引く（動画の中身は使わない）。 */
async function shownCode(v: Page, sops: Record<string, number>, which: "first" | "last"): Promise<number | null> {
  const ids = (await v.evaluate(`window.__graphyDebug.getViewportGeometry().map(function (x) { return x.imageId || ""; }).filter(Boolean)`)) as string[];
  const id = which === "first" ? ids[0] : ids[ids.length - 1];
  const hit = Object.keys(sops).find((sop) => !!id && id.includes(sop));
  return hit === undefined ? null : sops[hit];
}
const phaseCodes = (z: number, ts: number[]) => ts.map((t) => NPZ * t + z);
const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);

async function runPhaseDesktop(): Promise<void> {
  const driver = new DesktopDriver();
  await driver.start();
  let restoreLocale: () => Promise<void> = async () => undefined;
  try {
    const http = driver.ports.http;
    const cineFps = Number((await (await fetch(`http://localhost:${http}/api/settings`)).json())["viewer.cineFps"]) || 10;
    const sops = pyRun<Record<string, number>>("sops", { dirs: ["fourd", "fourd-hole", "phases"].map((d) => path.join(PH, d)) });
    const saveTo = async (file: string | null) => {
      await driver.app.evaluate(({ dialog }, p) => {
        const g = globalThis as Record<string, unknown>;
        g.__movieSaves = (g.__movieSaves as unknown[] | undefined) ?? [];
        (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async (_w: unknown, o: { defaultPath?: string }) => {
          (g.__movieSaves as unknown[]).push(o?.defaultPath ?? null);
          return p ? { canceled: false, filePath: p } : { canceled: true };
        };
      }, file);
    };
    const saves = async (): Promise<(string | null)[]> => driver.app.evaluate(() => ((globalThis as Record<string, unknown>).__movieSaves as (string | null)[] | undefined) ?? []);
    const mainPage = driver.page;
    // 窓の文は日本語で確かめる（撮影を目で見るため）。検査用のプロファイルは他の検査と共用なので、終わったら元に戻す。
    const localeBefore = (await mainPage.evaluate("localStorage.getItem('graphy.locale')")) as string | null;
    restoreLocale = async () => { await mainPage.evaluate(`${localeBefore === null ? "localStorage.removeItem('graphy.locale')" : `localStorage.setItem('graphy.locale', ${JSON.stringify(localeBefore)})`}`); };
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    const openViewer = async (dirs: string[], expected: number): Promise<Page> => {
      await resetDb(http);
      const imp = await importPaths(http, dirs);
      check(imp.imported === expected && imp.failed === 0, `ファントムを取り込めた（${expected} 枚）`, imp);
      await mainPage.reload();
      await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
      await openFirstSeriesInViewer(mainPage, createStepRecorder());
      const v = await driver.waitForNewPage(() => mainPage.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
      v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
      v.on("dialog", (dl) => void dl.accept());
      await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
      await driver.app.evaluate(({ BrowserWindow }) => {
        for (const w of BrowserWindow.getAllWindows()) {
          if (!w.webContents.getURL().includes("2dviewer")) continue;
          w.unmaximize();
          w.setBounds({ x: 0, y: 0, width: 1500, height: 900 });
        }
      });
      await v.waitForTimeout(3000);
      return v;
    };
    /** 窓を開き、方向と範囲を指定して書き出す。窓は開いたまま返す。 */
    const exportTo = async (v: Page, name: string, set: { direction?: "phase"; start?: number; end?: number; step?: number; crop?: boolean } = {}): Promise<{ result: string; file: string }> => {
      const file = path.join(OUT, name);
      fs.rmSync(file, { force: true });
      await saveTo(file);
      await openDialog(v);
      await waitPreview(v);
      if (set.direction === "phase") { await dlg(v, "direction-phase").check(); await waitPreview(v); }
      if (set.start !== undefined) await dlg(v, "start").fill(String(set.start));
      if (set.end !== undefined) await dlg(v, "end").fill(String(set.end));
      if (set.step !== undefined) await dlg(v, "step").fill(String(set.step));
      if (set.crop === false) await dlg(v, "crop").uncheck();
      await waitPreview(v);
      await dlg(v, "save").click();
      return { result: await waitResult(v), file };
    };
    // 画素の予測は fourd フォルダ（InstanceNumber の順＝番号の順）から作る。穴あき・連結用のシリーズも、同じ番号の画素は同じ。
    const compare = (file: string, codes: number[], wc: number, ww: number, invert: boolean): Compare & { info: ReturnType<typeof probe> } => {
      const info = probe(file);
      return { ...pyRun<Compare>("compare", { dir: path.join(PH, "fourd"), mp4: file, w: info.width, h: info.height, indices: codes, wc, ww, invert }), info };
    };

    console.log("\n[P1] 1 シリーズの 4D（3 時相 × 6 スライス）: 方向「時相」を選ぶだけで書き出す");
    let v = await openViewer([path.join(PH, "fourd")], 18);
    let tile = v.locator('[data-testid="series-viewer-root"]').first();
    await setRange(tile, Z_SLIDER, 2);
    const at = await shownCode(v, sops, "first");
    check(at === 2, "検査の前提: 時相 1・スライス 3 を表示している（番号 2）", at);
    await openDialog(v);
    await waitPreview(v);
    check((await dlg(v, "direction").getAttribute("data-direction")) === "slice" && (await dlg(v, "summary").getAttribute("data-frames")) === String(NPZ), `開いた直後はスライス方向で、コマ数 ${NPZ}`, await dlg(v, "summary").innerText());
    await dlg(v, "direction-phase").check();
    await waitPreview(v);
    check((await dlg(v, "summary").getAttribute("data-frames")) === "3" && (await dlg(v, "end").inputValue()) === "3", "時相にすると、コマ数 3・終了 3 に付け替わる", await dlg(v, "summary").innerText());
    check((await dlg(v, "filename").innerText()) === "GRAPHY_MR_S11_T.mp4", "既定のファイル名は GRAPHY_MR_S11_T.mp4（患者名・ID なし）", await dlg(v, "filename").innerText());
    check((await dlg(v, "phase-names").count()) === 1 && (await dlg(v, "excluded").count()) === 0, "時相の名前の行が出て、欠けの知らせは出ない");
    const text1 = await v.getByTestId("movie-export-dialog").innerText();
    check(!text1.includes("{{") && !text1.includes("movieExport."), "文言に差し込み漏れ・訳の抜けが無い");
    await shoot(v, "p01-dialog-phase");
    await closeDialog(v);
    const a = await exportTo(v, "phase-default.mp4", { direction: "phase" });
    await closeDialog(v);
    const ca = compare(a.file, phaseCodes(2, [0, 1, 2]), 1000, 2000, false);
    check(a.result === "saved" && ca.info.codec === "h264" && ca.info.frames === 3 && ca.info.fps === cineFps, `MP4（H.264）で、コマ数 3・fps ${cineFps}`, ca.info);
    check(same(ca.slices, [2, 8, 14]), "コマは（時相 1・2・3, スライス 3）の順（番号 2・8・14）", ca.slices);
    check(ca.best === 0 && ca.diff! <= ca.tol! && ca.info.width === 64 && ca.info.height === 48, "画素が予測と一致（原寸 64 × 48）", ca);
    check(ca.negWindow! > ca.tol! && ca.negInvert! > ca.tol!, "窓をずらした・白黒反転した予測とは一致しない（負例）", { negWindow: ca.negWindow, negInvert: ca.negInvert, tol: ca.tol });
    check(same(await saves(), ["GRAPHY_MR_S11_T.mp4"]), "保存ダイアログは 1 回で、既定の名前は GRAPHY_MR_S11_T.mp4", await saves());
    check((await shownCode(v, sops, "first")) === 2, "書き出しの後も、表示中の画像は変わらない");

    console.log("\n[P2] 時相方向の範囲と間隔（開始 1・終了 3・間隔 2）");
    const b = await exportTo(v, "phase-range.mp4", { direction: "phase", start: 1, end: 3, step: 2 });
    await closeDialog(v);
    const cb = compare(b.file, phaseCodes(2, [0, 2]), 1000, 2000, false);
    check(cb.info.frames === 2 && same(cb.slices, [2, 14]) && cb.diff! <= cb.tol!, "コマ数 2 で、時相 1・3（番号 2・14）", cb);

    console.log("\n[P3] 表示中の時相を 2 に変える: 時相方向は同じ並び、スライス方向は時相 2 の並び");
    await setRange(tile, T_SLIDER, 1);
    check((await shownCode(v, sops, "first")) === 8, "検査の前提: 時相 2・スライス 3 を表示している（番号 8）", await shownCode(v, sops, "first"));
    const c1 = await exportTo(v, "phase-at-t2.mp4", { direction: "phase" });
    await closeDialog(v);
    const cc1 = compare(c1.file, phaseCodes(2, [0, 1, 2]), 1000, 2000, false);
    check(same(cc1.slices, [2, 8, 14]) && cc1.diff! <= cc1.tol!, "時相方向は、表示中の時相によらず 時相 1・2・3", cc1.slices);
    const c2 = await exportTo(v, "slice-at-t2.mp4");
    await closeDialog(v);
    const cc2 = compare(c2.file, [6, 7, 8, 9, 10, 11], 1000, 2000, false);
    check(same(cc2.slices, [6, 7, 8, 9, 10, 11]) && cc2.diff! <= cc2.tol!, "スライス方向（既定のまま）は、表示中の時相 2 のスライス 1〜6（番号 6〜11）", cc2.slices);
    check((await saves()).at(-1) === "GRAPHY_MR_S11.mp4", "スライス方向の名前は GRAPHY_MR_S11.mp4（_T なし）", await saves());

    console.log("\n[P4] 向き（左右反転＋90° 回転）と窓・白黒反転を変えて、時相方向を書き出す");
    await v.locator(titles("viewer.flipH")).first().click();
    await v.waitForTimeout(800);
    await v.locator(titles("viewer.rotate")).first().click();
    await v.waitForTimeout(1500);
    const canvasPng = path.join(OUT, "screen-oriented.png");
    await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().screenshot({ path: canvasPng });
    const geo = (await v.evaluate(`(function () {
      var d = window.__graphyDebug, vp = d.getViewportGeometry().find(function (x) { return x.imageId; });
      var c = document.querySelector('[data-testid="viewer2d-canvas-host"] canvas').getBoundingClientRect();
      return { rect: d.getImageCanvasRect(vp.viewportId), cssW: c.width };
    })()`)) as { rect: number[]; cssW: number };
    const screen = pyRun<{ bright: [number, number] | null; w: number; h: number }>("screen", { png: canvasPng, ...geo });
    await v.locator(titles("viewer.invert")).first().click();
    await v.getByTestId("viewer2d-menu-image").click();
    await v.getByTestId("menu-wl-adjust").click();
    const wl = v.getByTestId("wl-adjust-dialog");
    await wl.waitFor({ timeout: 10_000 });
    await wl.locator('input[type="number"]').nth(0).fill("800");
    await wl.locator('input[type="number"]').nth(1).fill("1600");
    await wl.locator('input[type="number"]').nth(1).press("Enter");
    await v.waitForTimeout(1000);
    await v.keyboard.press("Escape");
    await v.waitForTimeout(500);
    const d4 = await exportTo(v, "phase-oriented.mp4", { direction: "phase", crop: false });
    await shoot(v, "p04-dialog-phase-oriented");
    await closeDialog(v);
    const cd = compare(d4.file, phaseCodes(2, [0, 1, 2]), 800, 1600, true);
    check(cd.info.width === 48 && cd.info.height === 64, "90° 回したので、コマは 48 × 64", cd.info);
    check(cd.best !== undefined && cd.best !== 0 && cd.diff! <= cd.tol!, "画素が予測（窓 800/1600・白黒反転・向きを変えたどれか 1 つ）と一致", cd);
    check(cd.negWindow! > cd.tol! && cd.negInvert! > cd.tol!, "窓をずらした・反転を外した予測とは一致しない（負例）", { negWindow: cd.negWindow, negInvert: cd.negInvert, tol: cd.tol });
    const others = Object.entries(cd.byOrientation).filter(([o]) => Number(o) !== cd.best).map(([, x]) => x);
    check(others.length > 0 && others.every((x) => x > cd.tol!), "ほかの向きの予測とは一致しない（負例）", cd.byOrientation);
    const near = (p: [number, number] | null | undefined, q: [number, number] | null | undefined) => !!p && !!q && Math.abs(p[0] - q[0]) < 0.08 && Math.abs(p[1] - q[1]) < 0.08;
    check(near(screen.bright, cd.bright), "明るい箱の位置（幅・高さに対する割合）が、画面（反転の前に撮影）と動画で同じ", { screen: screen.bright, movie: cd.bright });

    console.log("\n[P5] ThickSlab の表示中は、時相方向を選べない（理由が出る）");
    await v.locator(titles("viewer.reset")).first().click().catch(() => undefined);
    await v.waitForTimeout(1500);
    await v.getByTestId("viewer2d-menu-view").click();
    await v.getByTestId("menu-slab-mip").hover();
    await v.getByRole("button", { name: /MIP（最大値投影|^MIP \(/ }).first().click();
    await v.waitForTimeout(2000);
    // 既定の厚みは元の間隔と同じ（合成にならない）ので、いちばん厚い選択肢にする。
    const thick = v.getByTestId("thickslab-thickness").first();
    await thick.selectOption({ index: (await thick.locator("option").count()) - 1 });
    await v.waitForTimeout(4000);
    await openDialog(v);
    if (await dlg(v, "preview").waitFor({ timeout: 30_000 }).then(() => true, () => false)) {
      const slabFrames = Number(await dlg(v, "summary").getAttribute("data-frames"));
      check(slabFrames >= 2 && slabFrames < NPZ, `検査の前提: 合成表示になっている（スライス方向のコマ数 ${slabFrames} が元の ${NPZ} より少ない）`, slabFrames);
      check((await dlg(v, "direction-phase").isDisabled()) && /ThickSlab/.test(await dlg(v, "phase-blocked").innerText().catch(() => "")), "時相の欄が押せず、理由（ThickSlab・断面の切り替え）が出る", await dlg(v, "phase-blocked").innerText().catch(() => ""));
      check(await dlg(v, "save").isEnabled(), "スライス方向（合成画像）は書き出せるまま");
      await shoot(v, "p05-dialog-thickslab");
    } else {
      pending("ThickSlab の表示中の時相の欄", `窓にプレビューが出ない（${await dlg(v, "block").innerText().catch(() => "理由の表示なし")}）`);
    }
    await closeDialog(v);
    await v.close();

    console.log("\n[P6] 欠けた時相（(時相 2, スライス 3) の 1 枚が無いシリーズ）");
    v = await openViewer([path.join(PH, "fourd-hole")], 17);
    tile = v.locator('[data-testid="series-viewer-root"]').first();
    await setRange(tile, Z_SLIDER, 2);
    check((await shownCode(v, sops, "first")) === 2, "検査の前提: 時相 1・スライス 3 を表示している（番号 2）", await shownCode(v, sops, "first"));
    await openDialog(v);
    await waitPreview(v);
    await dlg(v, "direction-phase").check();
    await waitPreview(v);
    const exText = await dlg(v, "excluded").innerText().catch(() => "");
    check((await dlg(v, "summary").getAttribute("data-frames")) === "2" && /(^|\D)1(\D|$)/.test(exText), "コマ数 2 で、「欠けた画像 1 枚は除きます」が出る", exText);
    await shoot(v, "p06-dialog-hole");
    await closeDialog(v);
    const h1 = await exportTo(v, "hole-z3.mp4", { direction: "phase" });
    await closeDialog(v);
    const ch1 = compare(h1.file, phaseCodes(2, [0, 2]), 1000, 2000, false);
    check(ch1.info.frames === 2 && same(ch1.slices, [2, 14]) && ch1.diff! <= ch1.tol!, "欠けた時相 2 を除いた 2 コマ（番号 2・14）", ch1);
    await setRange(tile, Z_SLIDER, 0);
    const h2 = await exportTo(v, "hole-z1.mp4", { direction: "phase" });
    await closeDialog(v);
    const ch2 = compare(h2.file, phaseCodes(0, [0, 1, 2]), 1000, 2000, false);
    check(ch2.info.frames === 3 && same(ch2.slices, [0, 6, 12]), "欠けの無いスライス 1 では 3 コマ（番号 0・6・12）", ch2.slices);
    await v.close();

    console.log("\n[P7] 時相が 1 つのシリーズ・時間方向に連結したタイル・上下に連結したタイル");
    v = await openViewer([path.join(PH, "phases")], 30);
    await openDialog(v);
    await waitPreview(v);
    check((await dlg(v, "direction-phase").isDisabled()) && (await dlg(v, "phase-blocked").count()) === 1, "時相が 1 つのシリーズ: 時相の欄が押せず、理由が出る", await dlg(v, "phase-blocked").innerText().catch(() => ""));
    await shoot(v, "p07-dialog-one-phase");
    await closeDialog(v);
    const pick = async (numbers: number[]) => {
      const panel = v.getByTestId("left-panel");
      const clear = panel.getByRole("button", { name: /^(選択を解除|Clear selection)$/ });
      if (await clear.isVisible().catch(() => false)) await clear.click();
      const picks = panel.getByTestId("series-concat-pick");
      for (let i = 0; i < (await picks.count()); i++) {
        const label = (await picks.nth(i).evaluate((e) => (e.nextElementSibling as HTMLElement | null)?.textContent ?? "")).trim();
        const m = /^#(\d+)/.exec(label);
        if (m && numbers.includes(Number(m[1]))) { await picks.nth(i).check(); await v.waitForTimeout(150); }
      }
      await panel.getByTestId("series-concat-open").click();
      const cd2 = v.getByTestId("open-concat-dialog");
      await cd2.waitFor({ state: "visible", timeout: 20_000 });
      await cd2.getByTestId("open-concat-status").waitFor({ state: "visible", timeout: 30_000 });
      await v.waitForTimeout(1500);
      return cd2;
    };
    const tilesBefore = await v.locator('[data-testid="series-viewer-root"]').count();
    const od = await pick([21, 22, 23]);
    check(await od.getByTestId("open-concat-axis-t").isChecked(), "検査の前提: 3 シリーズは時間方向の連結になる");
    const order = (await od.getByTestId("open-concat-phase").allTextContents()).map((x) => /#(\d+)/.exec(x)?.[1]);
    check(same(order, ["22", "23", "21"]), "検査の前提: 時相の並びは取得時刻の順（#22 → #23 → #21）", order);
    await od.getByTestId("open-concat-confirm").click();
    await v.getByTestId("series-concat-banner").waitFor({ state: "visible", timeout: 60_000 });
    await v.waitForTimeout(2500);
    check((await v.locator('[data-testid="series-viewer-root"]').count()) === tilesBefore + 1, "連結タイルが 1 つ開いた");
    tile = v.locator('[data-testid="series-viewer-root"]').last();
    await tile.click({ position: { x: 10, y: 10 } });
    await setRange(tile, Z_SLIDER, 1);
    await setRange(tile, T_SLIDER, 0);
    check((await shownCode(v, sops, "last")) === NPZ * 1 + 1, "検査の前提: 連結タイルは 時相 1（#22）・スライス 2 を表示している（番号 7）", await shownCode(v, sops, "last"));
    await openDialog(v).then(() => check(true, "時間方向に連結したタイルで、動画の窓が開く"), (e) => check(false, "時間方向に連結したタイルで、動画の窓が開く", String(e).slice(0, 200)));
    await waitPreview(v);
    await dlg(v, "direction-phase").check();
    await waitPreview(v);
    const namesText = await dlg(v, "phase-names").innerText().catch(() => "");
    check((await dlg(v, "summary").getAttribute("data-frames")) === "3" && /#22/.test(namesText) && /#21/.test(namesText), "コマ数 3 で、時相の名前に最初（#22）と最後（#21）のシリーズが出る", namesText);
    await shoot(v, "p08-dialog-concat-phase");
    await closeDialog(v);
    const k1 = await exportTo(v, "concat-phase.mp4", { direction: "phase" });
    await closeDialog(v);
    const ck1 = compare(k1.file, [7, 13, 1], 1000, 2000, false);
    check(k1.result === "saved" && same(ck1.slices, [7, 13, 1]) && ck1.diff! <= ck1.tol!, "時相方向: #22 → #23 → #21 のスライス 2（番号 7・13・1）", ck1);
    const k2 = await exportTo(v, "concat-slice.mp4");
    await closeDialog(v);
    const ck2 = compare(k2.file, [6, 7, 8, 9, 10, 11], 1000, 2000, false);
    check(k2.result === "saved" && same(ck2.slices, [6, 7, 8, 9, 10, 11]) && ck2.diff! <= ck2.tol!, "スライス方向: 表示中の時相（#22）のスライス 1〜6（番号 6〜11）", ck2.slices);

    const od2 = await pick([31, 32]);
    const zAxis = od2.getByTestId("open-concat-axis-z");
    if (await zAxis.count()) await zAxis.check().catch(() => undefined);
    const spatial = !(await od2.getByTestId("open-concat-axis-t").isChecked().catch(() => false));
    await od2.getByTestId("open-concat-confirm").click();
    await v.waitForTimeout(4000);
    if (spatial && (await v.locator('[data-testid="series-viewer-root"]').count()) === tilesBefore + 2) {
      await v.locator('[data-testid="series-viewer-root"]').last().click({ position: { x: 10, y: 10 } });
      await v.getByTestId("viewer2d-menu-file").click();
      await v.getByTestId("viewer2d-file-export-movie").click();
      await v.waitForTimeout(800);
      const body = await v.locator("body").innerText();
      check((await v.getByTestId("movie-export-dialog").count()) === 0 && /上下に連結して開いたタイルは、動画にできません|joining series end to end/.test(body), "上下に連結したタイル: 窓は開かず、理由の知らせが出る");
      await shoot(v, "p09-spatial-concat-notice");
    } else {
      pending("上下に連結したタイルの知らせ", "上下の連結タイルを開けなかった");
    }
    pending("一時タイル（プラグインの計算結果）の知らせ", "この検査では一時タイルを作れない");
    await v.close();

    const real = process.env.MOVIE_REAL_DIR;
    if (real && fs.existsSync(real)) {
      console.log("\n[P8] 実データ: 時相方向");
      await resetDb(http);
      const ri = await importPaths(http, [real]);
      await mainPage.reload();
      await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
      await openFirstSeriesInViewer(mainPage, createStepRecorder());
      const v4 = await driver.waitForNewPage(() => mainPage.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
      await v4.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
      await v4.waitForTimeout(6000);
      const t4 = v4.locator('[data-testid="series-viewer-root"]').first();
      const zMax = Number(await t4.locator(Z_SLIDER).first().getAttribute("max"));
      const tMax = Number(await t4.locator(T_SLIDER).first().getAttribute("max").catch(() => "0"));
      await setRange(t4, Z_SLIDER, Math.floor(zMax / 2));
      await v4.waitForTimeout(1500);
      const realFile = path.join(OUT, "real-phase.mp4");
      fs.rmSync(realFile, { force: true });
      await saveTo(realFile);
      await openDialog(v4);
      await waitPreview(v4);
      if (await dlg(v4, "direction-phase").isEnabled().catch(() => false)) {
        await dlg(v4, "direction-phase").check();
        await waitPreview(v4);
        const n = Number(await dlg(v4, "summary").getAttribute("data-frames"));
        await shoot(v4, "p10-dialog-real-phase");
        const t0 = Date.now();
        await dlg(v4, "save").click();
        const rr = await waitResult(v4);
        const ms = Date.now() - t0;
        const ir = rr === "saved" ? probe(realFile) : null;
        check(rr === "saved" && ir?.frames === n && n === tMax + 1, `実データ（取り込み ${ri.imported} 枚）: 画面の時相の数（${tMax + 1}）・窓のコマ数（${n}）・MP4 のコマ数が同じで、保存できた`, { rr, ir });
        if (ir) {
          console.log(`  実測: ${n} コマ・${ir.width} × ${ir.height}、${ms} ms、MP4 ${Math.round(fs.statSync(realFile).size / 1024)} KB`);
          for (let i = 0; i < Math.min(n, 4); i++) execFileSync("ffmpeg", ["-y", "-v", "error", "-i", realFile, "-vf", `select=eq(n\\,${i})`, "-vframes", "1", path.join(OUT, `real-phase-${i + 1}.png`)]);
        }
      } else {
        pending("実データの時相方向", `時相の欄を選べない（${await dlg(v4, "phase-blocked").innerText().catch(() => "欄なし")}）`);
      }
    }
  } finally {
    await restoreLocale().catch(() => undefined);
    await driver.stop();
  }
}

async function runWeb(): Promise<void> {
  const driver = new WebDriver({ http: 18290, scp: 18291, vite: 18293 }, { viewport: { width: 1500, height: 900 }, locale: "ja-JP" });
  await driver.start();
  try {
    const http = driver.ports.http;
    await resetDb(http);
    const phasePart = PART === "phase";
    const imp = await importPaths(http, [path.join(PH, phasePart ? "fourd" : "stack")]);
    check(imp.imported === (phasePart ? 18 : NZ) && imp.failed === 0, `ファントムを取り込めた（${phasePart ? 18 : NZ} 枚）`, imp);
    const main = driver.page;
    await main.reload();
    await waitForMainScreenReady(main, 60_000);
    await dismissStartupDialogs(main);
    await main.getByTestId("search-allperiod-chip").click();
    await main.getByTestId("search-submit-button").click();
    await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
    await main.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });
    const v = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
    await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().waitFor({ timeout: 60_000 });
    await v.waitForTimeout(4000);

    if (phasePart) {
      console.log("\n[web] 時相方向を書き出す（保存はダウンロード）");
      await openDialog(v);
      await waitPreview(v);
      await dlg(v, "direction-phase").check();
      await waitPreview(v);
      check((await dlg(v, "summary").getAttribute("data-frames")) === "3", "時相にすると、コマ数 3", await dlg(v, "summary").innerText());
      const [dl] = await Promise.all([v.waitForEvent("download", { timeout: 120_000 }), dlg(v, "save").click()]);
      const pf = path.join(OUT, "web-phase.mp4");
      await dl.saveAs(pf);
      check(dl.suggestedFilename() === "GRAPHY_MR_S11_T.mp4", "ダウンロードの名前は GRAPHY_MR_S11_T.mp4", dl.suggestedFilename());
      check((await waitResult(v)) === "saved", "窓は保存済みになる");
      await shoot(v, "web-p01-phase-saved");
      const pi = probe(pf);
      const pc = pyRun<Compare>("compare", { dir: path.join(PH, "fourd"), mp4: pf, w: pi.width, h: pi.height, indices: [0, 6, 12], wc: 1000, ww: 2000, invert: false });
      check(pi.codec === "h264" && pi.frames === 3 && pi.width === 64 && pi.height === 48, "MP4（H.264）で、コマ数 3・64 × 48", pi);
      check(pc.best === 0 && pc.diff! <= pc.tol!, "画素が予測と一致", pc);
      check(JSON.stringify(pc.slices) === JSON.stringify([0, 6, 12]), "コマは 時相 1・2・3 のスライス 1（番号 0・6・12）", pc.slices);
      return;
    }
    console.log("\n[web] 既定のまま書き出す（保存はダウンロード）");
    await openDialog(v);
    await waitPreview(v);
    const [download] = await Promise.all([v.waitForEvent("download", { timeout: 120_000 }), dlg(v, "save").click()]);
    const file = path.join(OUT, "web-default.mp4");
    await download.saveAs(file);
    check(download.suggestedFilename() === "GRAPHY_CT_S3.mp4", "ダウンロードの名前は GRAPHY_CT_S3.mp4", download.suggestedFilename());
    check((await waitResult(v)) === "saved", "窓は保存済みになる");
    await shoot(v, "web-01-saved");
    const info = probe(file);
    const all = Array.from({ length: NZ }, (_, i) => i);
    const c = pyRun<Compare>("compare", { dir: path.join(PH, "stack"), mp4: file, w: info.width, h: info.height, indices: all, wc: 1000, ww: 2000, invert: false });
    check(info.codec === "h264" && info.frames === NZ && info.width === 64 && info.height === 48, `MP4（H.264）で、コマ数 ${NZ}・64 × 48`, info);
    check(c.best === 0 && c.diff! <= c.tol!, "画素が予測と一致", c);
    check(JSON.stringify(c.slices) === JSON.stringify(all), "スライスの順が 0〜11", c.slices);
  } finally {
    await driver.stop();
  }
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  if (!hasTool("ffmpeg") || !hasTool("ffprobe")) {
    pending("すべて", "ffmpeg・ffprobe が PATH に無い");
  } else {
    const r = spawnSync(py, ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-movie-phantom.py"), PH, "--nz", String(NZ), ...(PART === "phase" ? ["--phases"] : MODE === "web" ? [] : ["--long", String(NLONG)])], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`ファントムを作れません: ${r.stderr}`);
    await (MODE === "web" ? runWeb() : PART === "phase" ? runPhaseDesktop() : runDesktop());
  }
  console.log(`\n${MODE}${PART === "phase" ? "・時相" : ""}: 合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  for (const u of unreached) console.log(` 未達: ${u}`);
  for (const f of failures) console.log(` 失敗: ${f}`);
  if (failures.length > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
