/*
 * 3D 物体の表面に「表示中の画像の値」を色で貼る機能の実アプリ検査。
 *
 * 傾斜だけの合成 CT（HU が位置の線形の式・間隔が異方性。`make-ramp-ct-phantom.py --smooth --no-sphere`）を取り込み、
 * 実際の 3D ビューアを開く。球のメッシュ 2 つを置き（1 つはボリュームの外へはみ出す）、利用者と同じ操作
 * （行を選ぶ→［値（画像）］→範囲の入力→［単色］→ Ctrl+Z）で色分けし、次を測る:
 *   - 頂点ごとの値が、**式から計算した HU**（本体の関数を使わない）と一致する（式は IPP・間隔から手で立てる）
 *   - 各頂点の色が、値を範囲で正規化した赤→青の帯の色と一致する（帯は検査側で別に持つ）
 *   - 画面の画素: 色分け中は赤系と青系の両方が出て、単色に戻すと出ない（画素の色相で数える）
 *   - ボリュームの外の頂点は値なし（グレー）で、凡例に「値なし」が出る
 * 結果は 合格・失敗・未達 に分けて数える。患者情報を含まない合成データ。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=.. GRAPHY_AUTOMATOR_SCP_PORT=.. GRAPHY_AUTOMATOR_VITE_PORT=.. npx tsx src/spike/surfaceValuesCheck.ts
 *   前提: backend jar（`cd backend && mvn -q -Dfrontend.skip=true -DskipTests package`）。JDK を PATH に足す。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "surface-values");
const failures: string[] = [];
const unreached: string[] = [];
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
function notReached(label: string, why: string): void {
  console.log(`  [未達] ${label} — ${why}`);
  unreached.push(label);
}

// ---- 真値（式。本体の関数は使わない） ----
const DIMS = [64, 64, 48];
const SP = [0.8, 0.9, 1.5];
const X0 = -((DIMS[0] - 1) * SP[0]) / 2;
const Y0 = -((DIMS[1] - 1) * SP[1]) / 2;
/** 位置（LPS mm）→ HU。make-ramp-ct-phantom.py の式を、IPP（x0, y0, 0）と間隔で world に書き直したもの（floor は除く）。 */
const LO = -1000;
const HI = -900; // 空気の範囲。VR の「CT-Bone」で透明になり、重ねた物体の色が見える（値は式で決まる）
const huAt = (x: number, y: number, z: number): number =>
  LO + (HI - LO) * (0.5 * ((x - X0) / SP[0]) / (DIMS[0] - 1) + 0.3 * ((y - Y0) / SP[1]) / (DIMS[1] - 1) + 0.2 * (z / SP[2]) / (DIMS[2] - 1));
const inside = (x: number, y: number, z: number): boolean =>
  x >= X0 - 1e-3 && x <= -X0 + 1e-3 && y >= Y0 - 1e-3 && y <= -Y0 + 1e-3 && z >= -1e-3 && z <= (DIMS[2] - 1) * SP[2] + 1e-3;

// 赤→青の帯（検査側の別実装。vesselColorMap と同じ 5 ストップを手で書いた）。
const STOPS: number[][] = [[217, 28, 23], [242, 133, 23], [242, 222, 38], [77, 194, 84], [38, 112, 219]];
function ramp(t: number): number[] {
  const u = Math.min(1, Math.max(0, t)) * 4;
  const i = Math.min(3, Math.floor(u));
  const f = u - i;
  return STOPS[i].map((v, c) => Math.round(v + (STOPS[i + 1][c] - v) * f));
}
const GRAY = [140, 148, 158];

type Samples = { points: number[][]; values: number[]; colors: number[][] };
async function samples(page: Page, id: string): Promise<Samples | null> {
  return (await page.evaluate(`window.__graphyDebug.getSurfaceValueSamples(${JSON.stringify(id)}, 1000000)`)) as Samples | null;
}
type ActorState = { id: string; scalarVisibility: boolean | null; valueColorCount: number; inputPointCount: number; color: number[] | null };
async function actorStates(page: Page): Promise<ActorState[]> {
  return (await page.evaluate("window.__graphyDebug.getScene3dState()")) as ActorState[];
}

/** 3D の描画領域の画素から、帯の赤の端・青の端の色相に合う画素を数える。 */
async function rampStats(page: Page, png: string): Promise<{ red: number; blue: number; drawn: number; w: number; h: number }> {
  await page.evaluate("globalThis.__name = (f) => f");
  const box = await page.locator("canvas").first().boundingBox();
  const buf = await page.screenshot({ path: png });
  return page.evaluate(
    async ({ b64, box }) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
      const cv = document.createElement("canvas");
      cv.width = bmp.width;
      cv.height = bmp.height;
      const ctx = cv.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(bmp, 0, 0);
      const x0 = box ? Math.floor(box.x) : 0, y0 = box ? Math.floor(box.y) : 0;
      const x1 = box ? Math.min(cv.width, Math.floor(box.x + box.width)) : cv.width;
      const y1 = box ? Math.min(cv.height, Math.floor(box.y + box.height)) : cv.height;
      const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
      // 色相で数える（照明で明るさだけ変わる）。帯の赤の端＝色相 0〜22°・青の端＝205〜230°、彩度 0.7 以上。
      // 単色の物体（桃色・水色）は彩度が 0.6 前後で入らない。
      let nr = 0, nb = 0, drawn = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = (y * cv.width + x) * 4;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        if (mx < 40) continue;
        drawn++;
        const sat = (mx - mn) / mx;
        if (sat < 0.7 || mx < 90) continue;
        let h = 0;
        if (mx === r) h = (60 * ((g - b) / (mx - mn)) + 360) % 360;
        else if (mx === g) h = 60 * ((b - r) / (mx - mn)) + 120;
        else h = 60 * ((r - g) / (mx - mn)) + 240;
        if (h <= 22 || h >= 355) nr++;
        else if (h >= 205 && h <= 230) nb++;
      }
      return { red: nr, blue: nb, drawn, w: x1 - x0, h: y1 - y0 };
    },
    { b64: buf.toString("base64"), box },
  );
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "svals-"));
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-ramp-ct-phantom.py"), path.join(work, "ct"), "--dims", DIMS.join(","), "--spacing", SP.join(","), "--smooth", "--no-sphere", `--hu-range=${LO},${HI}`], { stdio: "inherit" });

  const driver = new DesktopDriver();
  await driver.start();
  try {
    const page = driver.page;
    await resetDb(driver.ports.http);
    await page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2')");
    await page.reload({ waitUntil: "domcontentloaded" });
    const imp = await importPaths(driver.ports.http, [path.join(work, "ct")]);
    check(imp.imported === DIMS[2] && imp.failed === 0, `（前提）合成 CT の ${DIMS[2]} 枚を取り込めた`, imp);
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(page, createStepRecorder());
    const v3d = await driver.waitForNewPage(() => page.locator('button[title="3D Viewer"]').click(), (url) => url.includes("viewer3d"));
    v3d.on("console", (m) => { if (m.type() === "error") console.log(`  [3d error] ${m.text().slice(0, 200)}`); });
    await v3d.locator('[data-testid="viewer3d-mode-mip"]').waitFor({ timeout: 120_000 });
    await v3d.locator(`[data-testid="viewer3d-mode-${process.env.SV_MODE ?? "vr"}"]`).click();
    await v3d.waitForTimeout(4000);
    await v3d.evaluate("globalThis.__name = (f) => f");
    if ((process.env.SV_MODE ?? "vr") === "vr") {
      // 空気の値だけのボリュームを、骨のプリセットで透明にして、重ねた物体を見えるようにする。
      await v3d.getByTestId("viewer3d-vr-preset").selectOption("CT-Bone").catch(() => undefined);
      await v3d.waitForTimeout(2500);
    }

    console.log("\n[0] 球のメッシュを 2 つ置く（A: ボリュームの内側、B: x 方向へはみ出す）");
    await v3d.evaluate("window.__graphyDebug.addSceneForTest3d([0,0,10],[0,0,60],[0,0,35],12)");
    await v3d.evaluate("window.__graphyDebug.addSceneForTest3d([0,0,10],[0,0,60],[22,0,35],8)");
    await v3d.waitForTimeout(1500);
    const st0 = await actorStates(v3d);
    check(st0.length === 2 && st0.every((s) => s.scalarVisibility === false), "（前提）物体 2 つが単色（値の色分けなし）", st0);
    const [idA, idB] = st0.map((s) => s.id);
    if (!(await v3d.getByTestId(`scene3d-row-${idA}`).isVisible().catch(() => false))) {
      await v3d.getByTestId("viewer3d-panel-open").click().catch(() => undefined);
    }
    const s0 = await rampStats(v3d, path.join(OUT_DIR, "0-solid.png"));
    console.log(`  単色: ${JSON.stringify(s0)}`);
    check(s0.drawn > 500, "🔴 画面が真っ黒でない（描かれている）", s0);
    check(s0.red < 20 && s0.blue < 20, "（負例）単色のとき、赤→青の帯の端の色の画素はほとんど無い", s0);

    console.log("\n[1] A を選んで［値（画像）］");
    await v3d.getByTestId(`scene3d-row-${idA}`).click();
    const solidBtn = v3d.getByTestId("scene3d-color-solid");
    await solidBtn.waitFor({ state: "visible", timeout: 10_000 });
    const solidBg = await solidBtn.evaluate((e) => getComputedStyle(e).backgroundColor);
    const valuesBg0 = await v3d.getByTestId("scene3d-color-values").evaluate((e) => getComputedStyle(e).backgroundColor);
    check(solidBg !== valuesBg0, "既定のまま選ぶと［単色］が押された見た目（［値］と背景が違う）", { solidBg, valuesBg0 });
    check(await v3d.getByTestId("scene3d-color-values").isEnabled(), "［値（画像）］が押せる（表示中のボリュームが供給元になっている）");
    await v3d.getByTestId("scene3d-color-values").click();
    await v3d.waitForTimeout(1500);
    await v3d.getByTestId("scene3d-values-legend").waitFor({ state: "visible", timeout: 10_000 });
    const stA = (await actorStates(v3d)).find((s) => s.id === idA)!;
    const stB = (await actorStates(v3d)).find((s) => s.id === idB)!;
    check(stA.scalarVisibility === true && stA.valueColorCount === stA.inputPointCount && stA.inputPointCount > 100, "A: 色の配列が頂点数ぶん乗り、mapper が頂点の色を使っている", stA);
    check(stB.scalarVisibility === false, "B（選んでいない物体）は単色のまま", stB);
    const legendMax = await v3d.getByTestId("scene3d-values-legend-max").innerText();
    const legendMin = await v3d.getByTestId("scene3d-values-legend-min").innerText();
    check(/HU/.test(legendMax) && /HU/.test(legendMin), "凡例に単位（HU）が出る", { legendMin, legendMax });

    const sa = (await samples(v3d, idA))!;
    const truthA = sa.points.map((p) => huAt(p[0], p[1], p[2]));
    const errA = Math.max(...sa.values.map((v, i) => Math.abs(v - truthA[i])));
    console.log(`  A: 頂点 ${sa.points.length}・値と式の最大差 ${errA.toFixed(4)} HU`);
    check(sa.points.length > 100 && errA < 0.75, "🔴 A の全頂点の値が、式から計算した HU と一致（床関数の丸め ±0.5 以内）", { n: sa.points.length, errA });
    const lo = Math.min(...sa.values), hi = Math.max(...sa.values);
    const numOf = (t: string) => parseFloat(t.replace(/[^\d.\-]/g, ""));
    check(Math.abs(numOf(legendMin) - lo) < 0.02 && Math.abs(numOf(legendMax) - hi) < 0.02, "凡例の範囲が、読めた値の最小〜最大（自動）と一致", { legendMin, legendMax, lo, hi });
    const colErr = Math.max(...sa.values.map((v, i) => Math.max(...ramp((v - lo) / (hi - lo)).map((c, k) => Math.abs(c - sa.colors[i][k])))));
    check(colErr <= 2, "🔴 A の各頂点の色が、値を範囲で正規化した赤→青の帯の色と一致（±2）", { colErr });
    const sV = await rampStats(v3d, path.join(OUT_DIR, "1-values-A.png"));
    console.log(`  色分け: ${JSON.stringify(sV)}`);
    check(sV.red > 100 && sV.blue > 100, "🔴 画面に、赤の端と青の端に近い色の画素が両方出る（色分けが描かれている）", sV);

    console.log("\n[2] B（ボリュームの外へはみ出す）は、外の頂点が値なし（グレー）");
    await v3d.getByTestId(`scene3d-row-${idB}`).click();
    await v3d.getByTestId("scene3d-color-values").click();
    await v3d.waitForTimeout(1200);
    await v3d.getByTestId("scene3d-values-legend").waitFor({ state: "visible", timeout: 10_000 });
    const sb = (await samples(v3d, idB))!;
    const outIdx = sb.points.map((p, i) => (inside(p[0], p[1], p[2]) ? -1 : i)).filter((i) => i >= 0);
    const inIdx = sb.points.map((p, i) => (inside(p[0], p[1], p[2]) ? i : -1)).filter((i) => i >= 0);
    check(outIdx.length > 0 && inIdx.length > 0, "（前提）B にはボリュームの内の頂点も外の頂点もある", { out: outIdx.length, in: inIdx.length });
    check(outIdx.every((i) => Number.isNaN(sb.values[i]) || sb.values[i] === null), "外の頂点の値は NaN（0 や空気の値で埋めない）", { sample: outIdx.slice(0, 3).map((i) => sb.values[i]) });
    check(outIdx.every((i) => sb.colors[i].every((c, k) => c === GRAY[k])), "外の頂点の色はグレー", { sample: sb.colors[outIdx[0]] });
    const errB = Math.max(...inIdx.map((i) => Math.abs(sb.values[i] - huAt(sb.points[i][0], sb.points[i][1], sb.points[i][2]))));
    check(errB < 0.75, "内の頂点の値は式と一致", { errB });
    check(await v3d.getByTestId("scene3d-values-none").isVisible(), "凡例に「値なし（グレー）」が出る");
    const noneText = await v3d.getByTestId("scene3d-values-none").innerText();
    check(new RegExp(`\\b${outIdx.length}\\b`).test(noneText), "「値なし」の頂点数が、外の頂点の数と一致する", { noneText, want: outIdx.length });

    console.log("\n[3] 範囲を入力 → 色が変わる。反転した範囲は拒否される");
    await v3d.getByTestId(`scene3d-row-${idA}`).click();
    await v3d.waitForTimeout(500);
    await v3d.getByTestId("scene3d-values-min").fill(String(LO));
    await v3d.getByTestId("scene3d-values-max").fill(String(HI));
    await v3d.getByTestId("scene3d-values-max").press("Enter");
    await v3d.waitForTimeout(1200);
    const sa2 = (await samples(v3d, idA))!;
    const colErr2 = Math.max(...sa2.values.map((v, i) => Math.max(...ramp((v - LO) / (HI - LO)).map((c, k) => Math.abs(c - sa2.colors[i][k])))));
    check(colErr2 <= 2, "範囲を全域（LO〜HI）に変えると、各頂点の色がその範囲の帯の色に変わる（±2）", { colErr2 });
    check(JSON.stringify(sa2.colors) !== JSON.stringify(sa.colors), "（負例）範囲を変える前と色が違う");
    await v3d.getByTestId("scene3d-values-min").fill("500");
    await v3d.getByTestId("scene3d-values-max").fill("100");
    await v3d.getByTestId("scene3d-values-max").press("Enter");
    await v3d.waitForTimeout(800);
    check(await v3d.getByTestId("scene3d-values-msg").isVisible(), "反転した範囲では理由が出る");
    const sa3 = (await samples(v3d, idA))!;
    check(JSON.stringify(sa3.colors) === JSON.stringify(sa2.colors), "反転した範囲は色分けを変えない", {});

    console.log("\n[4] ［単色］に戻す → 画素から帯の色が消える。Ctrl+Z で戻る");
    await v3d.getByTestId("scene3d-color-solid").click();
    await v3d.getByTestId(`scene3d-row-${idB}`).click();
    await v3d.getByTestId("scene3d-color-solid").click();
    await v3d.waitForTimeout(1200);
    const stOff = await actorStates(v3d);
    check(stOff.every((s) => s.scalarVisibility === false), "両方とも mapper が単色に戻る", stOff);
    check(JSON.stringify(stOff.map((s) => s.color)) === JSON.stringify(st0.map((s) => s.color)), "物体の色が貼る前と同じ", stOff.map((s) => s.color));
    const sOff = await rampStats(v3d, path.join(OUT_DIR, "4-solid-again.png"));
    check(sOff.red < 20 && sOff.blue < 20, "単色に戻すと、帯の端の色の画素が消える", sOff);
    await v3d.keyboard.press("Control+z");
    await v3d.waitForTimeout(1200);
    const stUndo = await actorStates(v3d);
    check(stUndo.some((s) => s.scalarVisibility === true), "Ctrl+Z で直前の色分けが戻る", stUndo);
    const sUndo = await rampStats(v3d, path.join(OUT_DIR, "4-undo.png"));
    check(sUndo.red > 50 || sUndo.blue > 50, "Ctrl+Z の後、画面に帯の色が戻る", sUndo);

    notReached("Windows・macOS の実機", "この環境は Linux のみ");
    notReached("数十万頂点の標本化の時間", "この検査は約 2,000 頂点。別に測る");
  } finally {
    await driver.stop().catch(() => undefined);
  }
  console.log(`\n${passed} 合格・${failures.length} 失敗・${unreached.length} 未達`);
  if (failures.length) {
    console.log(`失敗: ${failures.join(" / ")}`);
    process.exitCode = 1;
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
