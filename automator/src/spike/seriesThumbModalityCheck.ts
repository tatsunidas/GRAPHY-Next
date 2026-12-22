/*
 * 左パネルのサムネイルの、モダリティ別・圧縮別の実機検証スパイク（実 Electron）。
 *
 * 実行（専用ポート・前景）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18751 GRAPHY_AUTOMATOR_SCP_PORT=18752 GRAPHY_AUTOMATOR_VITE_PORT=18753 \
 *     THUMB_REAL_JPEG_DIRS="<実データのフォルダ>:<…>" timeout 1200 npx tsx src/spike/seriesThumbModalityCheck.ts
 *
 * データは `seriesThumbModalityGen.py`（毎回 UID 新規）。合成シリーズは、白い正方形がスライス／フレーム k で
 * x = 7+3k に動く。中央（n//2）を描いていれば重心が期待位置になる。測る側はアプリの計算を使わず、
 * サムネイルのスクリーンショットの白い塊の重心を読む。
 *
 * 実データの JPEG Lossless（4.57 / 4.70）は符号化器が無く合成できないので、`THUMB_REAL_JPEG_DIRS`
 * （`:` 区切り）のフォルダから拾った複製（患者・UID を付け替え、画素はそのまま）を使う。
 * 画素の正解は無いので、検査は「描けた」「空でない」「タイルとして開ける」まで。未設定なら未達に数える。
 *
 * 結果は 合格 / 失敗 / 未達 に分けて数える。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { openViewerWith } from "./crossPointHelpers.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "series-thumb-modality");
const failures: string[] = [];
const notReached: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
    failures.push(label);
  }
}
function unreached(label: string, reason: string): void {
  console.log(`  [未達] ${label} — ${reason}`);
  notReached.push(`${label}（${reason}）`);
}

interface SeriesInfo {
  uid: string; number: number; kind?: "image" | "nonImage" | "blank"; category?: string; ts?: string;
  expect?: { x: number; y: number } | null; instances?: number; frames?: number; glyph?: string; note?: string;
  modality?: string;
}
interface Manifest {
  patientId: string; studyUid: string; size: number; half: number; x0: number; step: number;
  series: Record<string, SeriesInfo>; real: Record<string, SeriesInfo>;
}

const INNER = 44; // 描画領域（48 − 枠 2×2）

const rowOf = (v: Page, desc: string): Locator =>
  v.getByTestId("left-panel").locator("div").filter({ has: v.getByTestId("series-toggle") }).filter({ hasText: new RegExp(`${desc}(?![-\\w])`) }).last();

interface Px { n: number; x: number; y: number; std: number; nz: number; cnt: number }
/** サムネイルの内側を読む: 白い塊の重心・画素数、輝度の標準偏差、非黒画素数。 */
async function thumbPixels(v: Page, thumb: Locator): Promise<Px | null> {
  // 開いているシリーズ（✓/● の印が右上に付く）は、印の領域を測定から外す。未表示は全面を測る
  const badge = (await thumb.getByTestId("series-thumb-mark").count()) > 0;
  const box = await thumb.boundingBox();
  if (!box) return null;
  const buf = await v.screenshot({ clip: box });
  return (await v.evaluate(async ({ b64, w, h, badge }) => {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const bmp = await createImageBitmap(new Blob([arr], { type: "image/png" }));
    const c = document.createElement("canvas");
    c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext("2d")!;
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const sx = bmp.width / w, sy = bmp.height / h;
    // 重心は輝度の重み付き（背景の最小輝度を引く）。縮小で縁がぼけるので、しきい値で切ると 1px 級の量子化誤差が出る。
    let minL = 255;
    for (let y = Math.ceil(2 * sy); y < Math.floor(bmp.height - 2 * sy); y++) {
      for (let x = Math.ceil(2 * sx); x < Math.floor(bmp.width - 2 * sx); x++) {
        if (badge && x > bmp.width - 20 * sx && y < 18 * sy) continue;
        const i = (y * bmp.width + x) * 4;
        minL = Math.min(minL, (d[i] + d[i + 1] + d[i + 2]) / 3);
      }
    }
    let sumX = 0, sumY = 0, wsum = 0, n = 0, s = 0, s2 = 0, cnt = 0, nz = 0;
    for (let y = Math.ceil(2 * sy); y < Math.floor(bmp.height - 2 * sy); y++) {
      for (let x = Math.ceil(2 * sx); x < Math.floor(bmp.width - 2 * sx); x++) {
        if (badge && x > bmp.width - 20 * sx && y < 18 * sy) continue; // 右上の印
        const i = (y * bmp.width + x) * 4;
        const lum = (d[i] + d[i + 1] + d[i + 2]) / 3;
        s += lum; s2 += lum * lum; cnt++;
        if (lum > minL + 20) nz++;
        const w = lum - minL;
        sumX += (x + 0.5) * w; sumY += (y + 0.5) * w; wsum += w;
        if (d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235) n++;
      }
    }
    const mean = s / cnt;
    return { n, x: wsum > 0 ? sumX / wsum / sx : -1, y: wsum > 0 ? sumY / wsum / sy : -1, std: Math.sqrt(Math.max(0, s2 / cnt - mean * mean)), nz, cnt };
  }, { b64: buf.toString("base64"), w: box.width, h: box.height, badge })) as Px;
}

const borderOf = (t: Locator) => t.evaluate((e) => { const s = getComputedStyle(e); return `${s.borderTopStyle} ${s.borderTopColor}`; });

/** 行を見せて、サムネイルが描画・失敗・記号カードのどれかに落ち着くまで待つ。 */
async function settle(v: Page, desc: string): Promise<{ th: Locator; phase: string | null; state: string | null }> {
  const row = rowOf(v, desc);
  await row.scrollIntoViewIfNeeded();
  const th = row.getByTestId("series-thumb");
  await th.waitFor({ state: "visible", timeout: 20_000 });
  await v.waitForFunction(
    (el) => { const p = el?.getAttribute("data-phase"); const s = el?.getAttribute("data-state"); return p === "drawn" || p === "error" || s === "nonImage"; },
    await th.elementHandle(), { timeout: 30_000 },
  ).catch(() => undefined);
  return { th, phase: await th.getAttribute("data-phase"), state: await th.getAttribute("data-state") };
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const genDir = path.join(OUT_DIR, "data");
  fs.rmSync(genDir, { recursive: true, force: true });
  fs.rmSync(path.join(OUT_DIR, "rows"), { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT_DIR, "rows"), { recursive: true });
  const manifestPath = path.join(OUT_DIR, "manifest.json");
  const realDirs = (process.env.THUMB_REAL_JPEG_DIRS ?? "").split(":").filter((s) => s && fs.existsSync(s));
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "seriesThumbModalityGen.py"), genDir, manifestPath, ...realDirs], { stdio: "inherit" });
  const M = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Manifest;

  // 開発版の Next が同じ userData の単一インスタンス鍵を持っていても起動できるよう、専用の userData を渡す
  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, `userdata-${Date.now()}`)}`] });
  await d.start();
  try {
    await resetDb(d.ports.http);
    const imp = await importPaths(d.ports.http, [genDir]);
    console.log(`取り込み: ${JSON.stringify({ imported: imp.imported, skipped: imp.skipped, failed: imp.failed })}`);
    check(imp.failed === 0, "取り込みに失敗が無い", imp.errors?.slice(0, 5));
    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja'); localStorage.removeItem('graphy-series-thumbs')");
    await selectFirstStudy(mainPage, createStepRecorder());

    const fetched = new Set<string>();
    const badResp: string[] = [];
    d.page.context().on("request", (r) => {
      const m = /\/series\/([^/]+)\/instances(?:\?|$)/.exec(r.url());
      if (m) fetched.add(decodeURIComponent(m[1]));
    });
    d.page.context().on("response", (r) => {
      if (r.status() >= 400 && /\/api\/(studies|instances|wado)/.test(r.url())) badResp.push(`${r.status()} ${r.url().replace(/^.*\/api\//, "/api/")}`);
    });

    const v = await openViewerWith(d, "U-CT");
    await v.waitForTimeout(2000);
    const wrongShift = (M.step * INNER) / M.size;
    // 許容は、隣のスライス／フレームを描いたときのずれの半分（それ以上は取り違えと区別できない）
    const THUMB_ERR = wrongShift / 2;
    const meas: Record<string, Px | null> = {};

    // ───────── 1. 合成の画像シリーズ（非圧縮・JPEG Baseline・JPEG 2000） ─────────
    console.log("\n[1] 合成シリーズ: サムネイルが代表画像（中央）の絵になっている");
    console.log(`    （隣のスライス／フレームを描くと x が ${wrongShift.toFixed(2)}px ずれる。許容 ${THUMB_ERR.toFixed(2)}px）`);
    for (const [desc, s] of Object.entries(M.series)) {
      if (s.kind !== "image" || !s.expect) continue;
      const tag = `${s.category}/${desc}`;
      const { th, phase } = await settle(v, desc);
      check(phase === "drawn", `${tag}: 描画できた（phase=${phase}）`);
      const px = await thumbPixels(v, th);
      meas[desc] = px;
      await rowOf(v, desc).screenshot({ path: path.join(OUT_DIR, "rows", `${desc}.png`) }).catch(() => undefined);
      if (!px || px.n < 30) { check(false, `${tag}: 白い塊が写っている（画素 ${px?.n}）`, px); continue; }
      const ex = 2 + (s.expect.x / M.size) * INNER;
      const ey = 2 + (s.expect.y / M.size) * INNER;
      const err = Math.hypot(px.x - ex, px.y - ey);
      check(err < THUMB_ERR, `${tag}: 重心 (${px.x.toFixed(2)}, ${px.y.toFixed(2)}) ≈ 期待 (${ex.toFixed(2)}, ${ey.toFixed(2)})・誤差 ${err.toFixed(2)}px`, { err, note: s.note });
      if ((s.instances ?? 1) > 1 || (s.frames ?? 1) > 1) {
        // 負例: 隣（1 つ前）の期待位置と比べると落ちる = 取り違えを検出できる
        const exAdj = ex - wrongShift;
        check(Math.hypot(px.x - exAdj, px.y - ey) > THUMB_ERR, `${tag}: 負例 隣を描いた期待位置とは一致しない`);
      }
    }

    // 同一画像の 3 圧縮: 重心が互いに一致する
    console.log("\n[2] 同一画像の 非圧縮 / JPEG Baseline / JPEG 2000 のサムネイルが一致する");
    {
      const a = meas["Z-RAW"], b = meas["Z-BASE"], c = meas["Z-J2K"];
      if (a && b && c) {
        check(Math.hypot(a.x - b.x, a.y - b.y) < 0.5, `非圧縮と Baseline の重心差 ${Math.hypot(a.x - b.x, a.y - b.y).toFixed(2)}px`);
        check(Math.hypot(a.x - c.x, a.y - c.y) < 0.5, `非圧縮と JPEG 2000 の重心差 ${Math.hypot(a.x - c.x, a.y - c.y).toFixed(2)}px`);
        check(Math.abs(a.n - b.n) < 0.2 * a.n && Math.abs(a.n - c.n) < 0.2 * a.n, `白い画素数が近い（${a.n} / ${b.n} / ${c.n}）`);
      } else unreached("3 圧縮の一致", "いずれかの計測が取れていない");
    }

    // ───────── 3. 画像でないもの・空 ─────────
    console.log("\n[3] 画像でないシリーズ（SR・PDF）は記号カード・通信なし／空の画像は空と判定される");
    for (const [desc, s] of Object.entries(M.series)) {
      if (s.kind !== "nonImage") continue;
      const { th, state } = await settle(v, desc);
      check(state === "nonImage" && (await borderOf(th)).startsWith("dashed"), `${desc}: 破線の記号カード（state=${state}）`, await borderOf(th));
      console.log(`    ${desc} の記号: ${(await th.getByTestId("series-thumb-glyph").textContent().catch(() => null)) ?? "(なし)"}`);
      check((await th.locator("canvas").count()) === 0, `${desc}: canvas を持たない`);
      check(!fetched.has(s.uid), `${desc}: インスタンス一覧を取得していない`);
      await rowOf(v, desc).screenshot({ path: path.join(OUT_DIR, "rows", `${desc}.png`) }).catch(() => undefined);
    }
    {
      const { th, phase } = await settle(v, "N-BLANK");
      const px = await thumbPixels(v, th);
      check(phase === "drawn" && !!px && px.n === 0 && px.nz < 0.01 * px.cnt, `負例: 全面ゼロの画像は「空」と測れる（phase=${phase}, 白画素 ${px?.n}, 背景より明るい画素 ${px?.nz}/${px?.cnt}）`, px);
      await rowOf(v, "N-BLANK").screenshot({ path: path.join(OUT_DIR, "rows", "N-BLANK.png") }).catch(() => undefined);
      const ref = meas["U-CT"];
      check(!!ref && ref.std > 8, `正例: 正方形のある画像は「空でない」と測れる（標準偏差 ${ref?.std.toFixed(2)}）`);
    }

    // ───────── 4. 実データの JPEG Lossless ─────────
    console.log("\n[4] 実データ JPEG Lossless（画素の正解は無い。描けた・空でない・タイルとして開ける）");
    const realEntries = Object.entries(M.real);
    if (realDirs.length === 0) unreached("実データ JPEG Lossless", "THUMB_REAL_JPEG_DIRS が未設定（または存在しない）");
    else if (realEntries.length === 0) unreached("実データ JPEG Lossless", `指定のフォルダに JPEG Lossless（4.57/4.70）が見つからない`);
    else {
      for (const [desc, s] of realEntries) {
        const tag = `${s.modality} ${s.ts} ${s.instances}i×${s.frames}f/${desc}`;
        const { th, phase } = await settle(v, desc);
        const px = await thumbPixels(v, th);
        await rowOf(v, desc).screenshot({ path: path.join(OUT_DIR, "rows", `${desc}.png`) }).catch(() => undefined);
        check(phase === "drawn", `${tag}: 描画できた（phase=${phase}）`);
        check(!!px && px.std > 8 && px.nz > 100, `${tag}: 空でない（標準偏差 ${px?.std.toFixed(1)}・非黒画素 ${px?.nz}）`, px);
        // データ自体が読めることの対照: タイルへ開けて canvas が出る
        const before = await v.locator('[data-testid="series-viewer-root"]').count();
        await rowOf(v, desc).getByTestId("series-toggle").click();
        await v.waitForFunction((n) => document.querySelectorAll('[data-testid="series-viewer-root"]').length > n, before, { timeout: 30_000 }).catch(() => undefined);
        await v.waitForTimeout(1500);
        const after = await v.locator('[data-testid="series-viewer-root"]').count();
        check(after > before, `${tag}: タイルとして開ける（${before}→${after}）`);
        await rowOf(v, desc).getByTestId("series-toggle").click(); // 閉じる
        await v.waitForTimeout(500);
      }
    }

    // ───────── 5. 通信の失敗 ─────────
    console.log("\n[5] 画像取得の通信が 4xx/5xx になっていない");
    check(badResp.length === 0, `4xx/5xx 応答 ${badResp.length} 件`, badResp.slice(0, 8));

    await v.screenshot({ path: path.join(OUT_DIR, "panel.png") });
  } finally {
    await d.stop().catch(() => undefined);
  }
  console.log(`\n結果: ${passed} 合格 / ${failures.length} 失敗 / ${notReached.length} 未達`);
  if (failures.length) console.log("失敗:\n" + failures.map((f) => ` - ${f}`).join("\n"));
  if (notReached.length) console.log("未達:\n" + notReached.map((f) => ` - ${f}`).join("\n"));
  if (failures.length) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
