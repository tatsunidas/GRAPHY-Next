/*
 * 左パネルのシリーズ行のサムネイルの実機検証スパイク（実 Electron）。
 *
 * 実行（専用ポート・前景）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18741 GRAPHY_AUTOMATOR_SCP_PORT=18742 GRAPHY_AUTOMATOR_VITE_PORT=18743 \
 *     timeout 900 npx tsx src/spike/seriesThumbCheck.ts
 *
 * データは `seriesThumbGen.py`（毎回 UID 新規）。TH-A/B/C は 16 枚で、スライス k の白い正方形が x = 7+3k に動く。
 * 中央（k=8）を描いていれば正方形の中心は x=31。隣（k=7・9）や端なら 3 画素ずれる。
 * 画面から測る側はアプリの計算を使わず、サムネイルのスクリーンショットの白い塊の重心を読む。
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
import { openViewerWith, tileByDesc } from "./crossPointHelpers.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "series-thumb-check");
const failures: string[] = [];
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

interface Manifest {
  patientId: string; studyUid: string; series: Record<string, string>;
  size: number; nz: number; mid: number; half: number; x0: number; step: number;
  yc: Record<string, number>; expect: Record<string, { x: number; y: number }>;
}

const INNER = 44; // 描画領域（48 − 枠 2×2）

/** 行（シリーズ名を含む）の行要素。 */
const rowOf = (v: Page, desc: string): Locator =>
  v.getByTestId("left-panel").locator("div").filter({ has: v.getByTestId("series-toggle") }).filter({ hasText: new RegExp(`${desc}(?![-\\w])`) }).last();

/** サムネイルの白い塊の重心（サムネイル左上からの px）。 */
async function thumbCentroid(v: Page, thumb: Locator): Promise<{ x: number; y: number; n: number } | null> {
  const box = await thumb.boundingBox();
  if (!box) return null;
  const buf = await v.screenshot({ clip: box });
  return (await v.evaluate(async ({ b64, w, h }) => {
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
    let sumX = 0, sumY = 0, n = 0;
    // 枠（2px）と右上の印（左上 14×14 を避けて右上は除く）を除く内側だけ
    for (let y = Math.ceil(2 * sy); y < Math.floor(bmp.height - 2 * sy); y++) {
      for (let x = Math.ceil(2 * sx); x < Math.floor(bmp.width - 2 * sx); x++) {
        if (x > bmp.width - 16 * sx && y < 14 * sy) continue;
        const i = (y * bmp.width + x) * 4;
        if (d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235) { sumX += x + 0.5; sumY += y + 0.5; n++; }
      }
    }
    return n > 0 ? { x: sumX / n / sx, y: sumY / n / sy, n } : null;
  }, { b64: buf.toString("base64"), w: box.width, h: box.height })) as { x: number; y: number; n: number } | null;
}

const borderOf = (t: Locator) => t.evaluate((e) => { const s = getComputedStyle(e); return `${s.borderTopStyle} ${s.borderTopColor}`; });

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const genDir = path.join(OUT_DIR, "data");
  fs.rmSync(genDir, { recursive: true, force: true });
  const manifestPath = path.join(OUT_DIR, "manifest.json");
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "seriesThumbGen.py"), genDir, manifestPath], { stdio: "inherit" });
  const M = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Manifest;
  const uidToDesc = new Map(Object.entries(M.series).map(([d, u]) => [u, d]));

  const d = new DesktopDriver();
  await d.start();
  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [genDir]);
    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja'); localStorage.removeItem('graphy-series-thumbs')");
    await selectFirstStudy(mainPage, createStepRecorder());

    // 通信の記録（シリーズごとの /instances 取得）。ビューアを開く前から張る。
    const fetched = new Set<string>();
    const onReq = (u: string) => {
      const m = /\/series\/([^/]+)\/instances(?:\?|$)/.exec(u);
      if (m) fetched.add(decodeURIComponent(m[1]));
    };
    d.page.context().on("request", (r) => onReq(r.url()));

    const v = await openViewerWith(d, "TH-A");
    await v.waitForTimeout(2500);

    // ───────── 1. 描画の中身（中央スライス） ─────────
    console.log("\n[1] 各行のサムネイルが、そのシリーズの中央スライスの絵になっている");
    for (const desc of ["TH-A", "TH-B", "TH-C"]) {
      const th = rowOf(v, desc).getByTestId("series-thumb");
      await th.waitFor({ state: "visible", timeout: 20_000 });
      await v.waitForFunction((el) => el?.getAttribute("data-phase") === "drawn", await th.elementHandle(), { timeout: 20_000 }).catch(() => undefined);
      const phase = await th.getAttribute("data-phase");
      check(phase === "drawn", `${desc}: 描画できた（phase=${phase}）`);
      const c = await thumbCentroid(v, th);
      const exp = M.expect[desc];
      const ex = 2 + (exp.x / M.size) * INNER;
      const ey = 2 + (exp.y / M.size) * INNER;
      check(!!c && c.n > 40, `${desc}: 白い塊が写っている（画素 ${c?.n}）`);
      if (c) {
        const err = Math.hypot(c.x - ex, c.y - ey);
        // 隣のスライス（k±1）を描いた場合のずれ
        const wrong = (M.step * INNER) / M.size; // 隣のスライス 1 枚ぶんの x のずれ（サムネイル px）
        check(err < 0.7, `${desc}: 重心 (${c.x.toFixed(2)}, ${c.y.toFixed(2)}) ≈ 期待 (${ex.toFixed(2)}, ${ey.toFixed(2)})・誤差 ${err.toFixed(2)}px（隣のスライスなら ${wrong.toFixed(2)}px ずれる）`, { err });
        check(wrong > 0.7 * 2, `${desc}: 検出器の分解能（隣のスライスのずれ ${wrong.toFixed(2)}px > 許容 0.7px）`);
      }
    }
    // 負例: A の絵を B の期待位置と比べると落ちる（入れ替わりを検出できる）
    {
      const c = await thumbCentroid(v, rowOf(v, "TH-A").getByTestId("series-thumb"));
      const eyB = 2 + (M.expect["TH-B"].y / M.size) * INNER;
      check(!!c && Math.abs(c.y - eyB) > 5, "負例: A の絵は B の期待位置と一致しない（入れ替わりを検出できる）", { c, eyB });
    }

    // ───────── 2. 枠と印（未表示・表示中・操作中） ─────────
    console.log("\n[2] 状態の枠・印");
    const GRAY = "solid rgb(184, 194, 204)", BLUE = "solid rgb(11, 92, 173)", ORANGE = "solid rgb(255, 105, 0)";
    const thA = () => rowOf(v, "TH-A").getByTestId("series-thumb");
    const thB = () => rowOf(v, "TH-B").getByTestId("series-thumb");
    // TH-A はすでに開いている（openViewerWith）。B は未表示。
    check((await thB().getAttribute("data-state")) === "idle" && (await borderOf(thB())) === GRAY, "B: 未表示 = 灰の実線", await borderOf(thB()));
    check((await thB().getByTestId("series-thumb-mark").count()) === 0, "B: 印なし");
    await rowOf(v, "TH-B").getByTestId("series-toggle").click();
    await v.waitForTimeout(2500);
    const a1 = await thA().getAttribute("data-state");
    const b1 = await thB().getAttribute("data-state");
    check(["shown", "active"].includes(a1 ?? "") && ["shown", "active"].includes(b1 ?? ""), `A・B とも表示中（A=${a1}, B=${b1}）`);
    // 操作中タイルを切り替える: B のタイルを押す → B が橙、A が青
    const tb = await tileByDesc(v, "TH-B");
    const ta = await tileByDesc(v, "TH-A");
    const clickTile = async (t: { root: Locator }) => { const b = (await t.root.locator("canvas").first().boundingBox())!; await v.mouse.click(b.x + b.width / 2, b.y + b.height / 2); await v.waitForTimeout(600); };
    await clickTile(tb);
    check((await thB().getAttribute("data-state")) === "active" && (await borderOf(thB())) === ORANGE, "B のタイルを操作 → B は橙", await borderOf(thB()));
    check((await thB().getByTestId("series-thumb-mark").textContent()) === "●", "B: 印は ●");
    check((await thA().getAttribute("data-state")) === "shown" && (await borderOf(thA())) === BLUE, "A は青（表示中）", await borderOf(thA()));
    check((await thA().getByTestId("series-thumb-mark").textContent()) === "✓", "A: 印は ✓");
    await clickTile(ta);
    check((await thA().getAttribute("data-state")) === "active" && (await thB().getAttribute("data-state")) === "shown", "A のタイルを操作 → 橙が A へ移る");
    // 閉じると灰に戻る（B の ✓ を押す）
    await rowOf(v, "TH-B").getByTestId("series-toggle").click();
    await v.waitForTimeout(1200);
    check((await thB().getAttribute("data-state")) === "idle" && (await borderOf(thB())) === GRAY, "B を閉じる → 灰に戻る");
    // C は一度も開いていない: 灰のまま、橙にならない（負例）
    check((await rowOf(v, "TH-C").getByTestId("series-thumb").getAttribute("data-state")) === "idle", "負例: 開いていない C は、操作中のタイルがあっても灰のまま");
    // 描き直していない（絵が保たれる）
    const cB = await thumbCentroid(v, thB());
    check(!!cB && Math.abs(cB.y - (2 + (M.expect["TH-B"].y / M.size) * INNER)) < 0.7, "状態が変わっても B の絵は保たれている");
    await v.screenshot({ path: path.join(OUT_DIR, "1-states.png") });

    // ───────── 3. SR は記号カード・通信なし ─────────
    console.log("\n[3] 画像でないシリーズ（SR）");
    {
      const th = rowOf(v, "TH-SR").getByTestId("series-thumb");
      await th.waitFor({ state: "visible", timeout: 10_000 });
      check((await th.getAttribute("data-state")) === "nonImage" && (await borderOf(th)).startsWith("dashed"), "SR: 破線の枠", await borderOf(th));
      check(((await th.getByTestId("series-thumb-glyph").textContent()) ?? "") === "SR", "SR: 記号カードに SR");
      check((await th.locator("canvas").count()) === 0, "SR: canvas を持たない（画像を読もうとしていない）");
      check(!fetched.has(M.series["TH-SR"]), "SR: インスタンス一覧の取得もしていない");
    }

    // ───────── 4. 画面外の行は読まない ─────────
    console.log("\n[4] 画面に入るまで取得しない");
    {
      const panel = v.getByTestId("left-panel");
      const pbox = (await panel.boundingBox())!;
      const fillers = Object.keys(M.series).filter((s) => s.startsWith("TH-F"));
      const visibleNow = new Set<string>();
      for (const f of fillers) {
        const th = rowOf(v, f).getByTestId("series-thumb");
        const b = await th.boundingBox();
        if (b && b.y + b.height > pbox.y && b.y < pbox.y + pbox.height) visibleNow.add(f);
      }
      const fetchedFill = fillers.filter((f) => fetched.has(M.series[f]));
      check(visibleNow.size < fillers.length, `フィラーのうち画面内 ${visibleNow.size} / ${fillers.length}（全部は見えていない）`);
      check(fetchedFill.length >= visibleNow.size, `画面内のものは取得済み（取得 ${fetchedFill.length}）`);
      const outside = fillers.filter((f) => !visibleNow.has(f));
      const leaked = outside.filter((f) => fetched.has(M.series[f]));
      check(outside.length > 0 && leaked.length === 0, `画面外 ${outside.length} 件は 1 件も取得していない`, leaked);
      // スクロールして見えたら取得される（正例）
      const last = fillers[fillers.length - 1];
      await rowOf(v, last).scrollIntoViewIfNeeded();
      await v.waitForTimeout(2500);
      check(fetched.has(M.series[last]), "最後の行をスクロールで見せると取得される");
      await v.screenshot({ path: path.join(OUT_DIR, "2-scrolled.png") });
    }

    // ───────── 5. 入切 ─────────
    console.log("\n[5] サムネイルの入切");
    {
      const tg = v.getByTestId("series-thumbs-toggle");
      check(await tg.isChecked(), "既定は ON");
      await tg.click();
      await v.waitForTimeout(500);
      check((await v.getByTestId("series-thumb").count()) === 0, "OFF: サムネイルが 0 個");
      check((await v.getByTestId("series-toggle").count()) > 5, "OFF: 「＋」ボタンは従来どおり並ぶ");
      check((await v.evaluate("localStorage.getItem('graphy-series-thumbs')")) === "0", "OFF が保存された");
      await v.reload();
      await v.getByTestId("series-thumbs-toggle").waitFor({ state: "visible", timeout: 30_000 });
      check(!(await v.getByTestId("series-thumbs-toggle").isChecked()), "再読み込み後も OFF のまま");
      await v.screenshot({ path: path.join(OUT_DIR, "3-off.png") });
      await v.getByTestId("series-thumbs-toggle").click();
      await v.waitForTimeout(500);
      check(await v.getByTestId("series-thumbs-toggle").isChecked(), "ON に戻せる");
    }
  } finally {
    await d.stop().catch(() => undefined);
  }
  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  if (failures.length) { console.log(failures.map((f) => ` - ${f}`).join("\n")); process.exitCode = 1; }
}

main().catch((e) => { console.error(e); process.exit(1); });
