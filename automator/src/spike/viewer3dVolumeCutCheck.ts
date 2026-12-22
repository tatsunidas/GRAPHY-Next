/*
 * 3D ビューアの「ボリュームを投げ縄で切る」の実アプリ検査。
 *
 * 球の合成 CT を開き、平行投影の正面（A→P）に固定して、マウスで投げ縄を描く。消えるはずのボクセルは、
 * この検査の中で式（画面 x = 幅/2 + X·倍率、画面 y = 高さ/2 − Z·倍率）と独自の内外判定から出し、
 * 本体の関数は使わない。投げ縄の縁から 1 ボクセル以内は判定しない。
 *
 * 実行:  cd automator && npx tsx src/spike/viewer3dVolumeCutCheck.ts
 *   PERF_N=512 を付けると、512³ の所要時間だけを測る。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "viewer3d-volume-cut");
const PERF_N = Number(process.env.PERF_N ?? 0);
const N = PERF_N || 160;
const PS = 100 * (N / 160); // 平行投影の縦の半分（mm）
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

// 投げ縄（患者座標の X・Z、mm）。左の球を含み、右の球を含まない、凹んだ形。
const LASSO: [number, number][] = [[-62.3, -30.2], [-10.4, -30.2], [-30.1, 0.3], [-10.4, 30.4], [-62.3, 30.4]];
// 隅の小さな球は背景より低い値。切った所の埋め値（最小値）が背景と違う値になり、消えた集合を画素で比べられる。
const SPHERES = [{ c: [-35, 0, 0], r: 8 }, { c: [35, 0, 0], r: 8 }, { c: [75, 75, 75], r: 2, v: -1024 }];

/** 画面内の関数（文字列で渡す。tsx の変換の影響を受けないように）。 */
const IN_PAGE = `
globalThis.__cut = {
  vol: () => window.__graphyDebug.getViewer3dVolume(),
  snap: () => { const v = __cut.vol(); __cut.orig = v.data.slice(); let lo = Infinity, hi = -Infinity; for (const x of __cut.orig) { if (x < lo) lo = x; if (x > hi) hi = x; } __cut.lo = lo; __cut.hi = hi; return { lo, hi, n: __cut.orig.length, dir: v.direction }; },
  diff: (other) => { const v = __cut.vol(); let d = 0; const a = other === "cache" ? v.cache : v.data; for (let i = 0; i < a.length; i++) if (a[i] !== __cut.orig[i]) d++; return d; },
  judge: (lasso, outside, fill) => {
    const v = __cut.vol(); const [nx, ny, nz] = v.dims; const [sx, sy, sz] = v.spacing; const [ox, , oz] = v.origin;
    const band = Math.max(sx, sz);
    const inside = (x, z) => { let c = false; for (let a = 0, b = lasso.length - 1; a < lasso.length; b = a++) { const [xa, za] = lasso[a], [xb, zb] = lasso[b]; if ((za > z) !== (zb > z) && x < xa + (z - za) * (xb - xa) / (zb - za)) c = !c; } return c; };
    const near = (x, z) => lasso.some(([xa, za], a) => { const [xb, zb] = lasso[(a + 1) % lasso.length]; const dx = xb - xa, dz = zb - za; const t = Math.max(0, Math.min(1, ((x - xa) * dx + (z - za) * dz) / (dx * dx + dz * dz))); return Math.hypot(x - xa - t * dx, z - za - t * dz) <= band; });
    const value = fill === "max" ? __cut.hi : __cut.lo;
    let expected = 0, banded = 0, notRemoved = 0, wrongly = 0;
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
      const x = ox + i * sx, z = oz + k * sz;
      if (near(x, z)) { banded += ny; continue; }
      const gone = inside(x, z) !== outside;
      if (gone) expected += ny;
      for (let j = 0; j < ny; j++) { const idx = i + nx * (j + ny * k); if (gone) { if (v.data[idx] !== value) notRemoved++; } else if (v.data[idx] !== __cut.orig[idx]) wrongly++; }
    }
    return { expected, banded, notRemoved, wrongly };
  },
  lit: (mm, ps) => {
    let best = null; for (const c of document.querySelectorAll("canvas")) if (!best || c.width * c.height > best.width * best.height) best = c;
    window.__graphyDebug.applyViewer3dCamera({ direction: [0, 1, 0], up: [0, 0, 1], focalPoint: [0, 0, 0], projection: "parallel", parallelScaleMm: ps });
    const copy = document.createElement("canvas"); copy.width = best.width; copy.height = best.height; const g = copy.getContext("2d"); g.drawImage(best, 0, 0);
    const k = best.height / (2 * ps);
    return mm.map(([x, z]) => { const d = g.getImageData(Math.round(best.width / 2 + x * k) - 3, Math.round(best.height / 2 - z * k) - 3, 7, 7).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i]; return s / (d.length / 4); });
  },
};
`;

const cutCall = <T>(page: Page, code: string): Promise<T> => page.evaluate(`__cut.${code}`) as Promise<T>;

async function drawLasso(page: Page, lasso: [number, number][]): Promise<number> {
  const box = (await page.locator('[data-testid="viewer3d-vcut-overlay"] svg').boundingBox())!;
  const k = box.height / (2 * PS);
  const px = lasso.map(([x, z]) => [box.x + box.width / 2 + x * k, box.y + box.height / 2 - z * k]);
  await page.mouse.move(px[0][0], px[0][1]);
  await page.mouse.down();
  for (const [x, y] of [...px.slice(1), px[0]]) await page.mouse.move(x, y, { steps: 6 });
  await page.evaluate("window.__gap = 0; window.__last = performance.now(); window.__run = true; (function f(){ const n = performance.now(); window.__gap = Math.max(window.__gap, n - window.__last); window.__last = n; if (window.__run) requestAnimationFrame(f); })()");
  const t0 = Date.now();
  await page.mouse.up();
  await page.waitForFunction(() => /ボクセル|voxels|何も|No |失敗|failed/i.test(document.querySelector('[data-testid="viewer3d-cut-status"]')?.textContent ?? ""), undefined, { timeout: 180_000, polling: 50 });
  await page.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  return Date.now() - t0;
}

/** 画面の撮影から、左右の球の位置の明るさを読む（描画の方式に依らない）。 */
async function screenSpots(page: Page, name: string): Promise<number[]> {
  const png = await page.screenshot({ path: path.join(OUT_DIR, name), scale: "css" });
  const k = await page.evaluate(`(() => { let b = null; for (const c of document.querySelectorAll("canvas")) { const r = c.getBoundingClientRect(); if (!b || r.width * r.height > b.width * b.height) b = r; } return { cx: b.left + b.width / 2, cy: b.top + b.height / 2, k: b.height / ${2 * PS} }; })()`) as { cx: number; cy: number; k: number };
  return page.evaluate(`(async () => { const img = await createImageBitmap(await (await fetch("data:image/png;base64,${png.toString("base64")}")).blob()); const c = new OffscreenCanvas(img.width, img.height); const g = c.getContext("2d"); g.drawImage(img, 0, 0); return [-35, 35, 0].map((x) => { const d = g.getImageData(Math.round(${k.cx} + x * ${k.k}) - 3, Math.round(${k.cy}) - 3, 7, 7).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i]; return s / (d.length / 4); }); })()`) as Promise<number[]>;
}

async function voxelCount(page: Page): Promise<number> {
  const el = page.getByTestId("viewer3d-vcut-count");
  return (await el.count()) ? Number(await el.getAttribute("data-voxels")) : 0;
}

/** 消えているボクセルの数と、その番号の並びのハッシュ。 */
const removedHash = (page: Page): Promise<{ n: number; h: number }> =>
  page.evaluate(`(() => { const d = __cut.vol().data; let n = 0, h = 0; for (let i = 0; i < d.length; i++) if (d[i] !== __cut.orig[i]) { n++; h = (Math.imul(h, 31) + i) | 0; } return { n, h }; })()`) as Promise<{ n: number; h: number }>;

async function loadCutFile(page: Page, text: string): Promise<void> {
  await page.getByTestId("viewer3d-vcut-import-input").setInputFiles({ name: "3d-cut.json", mimeType: "application/json", buffer: Buffer.from(text) });
  await page.waitForTimeout(2500);
}

async function openViewer3d(driver: DesktopDriver): Promise<Page> {
  const page = driver.page;
  const v3d = await driver.waitForNewPage(() => page.locator('button[title="3D Viewer"]').click(), (url) => url.includes("viewer3d"));
  v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${e.message.slice(0, 200)}`));
  await v3d.locator('[data-testid="viewer3d-mode-mip"]').waitFor({ timeout: 300_000 });
  await v3d.locator('[data-testid="viewer3d-mode-mip"]').click();
  await v3d.waitForTimeout(3000);
  await v3d.evaluate(IN_PAGE);
  await cutCall(v3d, "snap()");
  return v3d;
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "v3d-cut-"));
  const driver = new DesktopDriver();
  let exported: { file: string; saved: { n: number; h: number } } | null = null;
  try {
    execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), path.join(work, "ct"), "--spheres", JSON.stringify(SPHERES), "--n", String(N)], { stdio: "inherit" });
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    await page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2')");
    await page.reload({ waitUntil: "domcontentloaded" });
    const imp = await importPaths(driver.ports.http, [path.join(work, "ct")]);
    check(imp.imported === N && imp.failed === 0, `（前提）合成 CT ${N} 枚を取り込めた`, imp);
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
    await openFirstSeriesInViewer(page, createStepRecorder());
    let v3d = await openViewer3d(driver);

    const SPOTS = "[[-35,0],[35,0]]";
    const before = await cutCall<number[]>(v3d, `lit(${SPOTS}, ${PS})`);
    check(before[0] > 100 && before[1] > 100, "（前提）切る前は左右の球が写る", before);
    const snap = await cutCall<{ lo: number; hi: number; n: number; dir: number[] }>(v3d, "snap()");
    check(snap.n === N ** 3 && snap.hi > snap.lo && snap.dir.join() === "1,0,0,0,1,0,0,0,1", "（前提）軸に平行な全ボクセルの配列が読める", snap);
    await v3d.screenshot({ path: path.join(OUT_DIR, "0-before.png") });

    console.log("\n[1] 内側を消す");
    await v3d.getByTestId("viewer3d-vcut-start").click();
    const ms = await drawLasso(v3d, LASSO);
    const gap = (await v3d.evaluate("window.__run = false, window.__gap")) as number;
    console.log(`  所要 ${ms} ms（離してから描き終わるまで）・画面が止まった最長 ${gap.toFixed(0)} ms・${N}³`);
    const j = await cutCall<{ expected: number; banded: number; notRemoved: number; wrongly: number }>(v3d, `judge(${JSON.stringify(LASSO)}, false, "min")`);
    const count = await voxelCount(v3d);
    if (!PERF_N) {
      check(j.expected > 100_000 && j.notRemoved === 0 && j.wrongly === 0, "消えたボクセルが式で出した集合と一致（縁の 1 ボクセルを除く）", j);
      check(count >= j.expected && count <= j.expected + j.banded, "画面の件数が期待の範囲", { count, ...j });
      check((await cutCall<number>(v3d, 'diff("cache")')) === 0, "元の画像（キャッシュ）は変わらない");
      const after = await cutCall<number[]>(v3d, `lit(${SPOTS}, ${PS})`);
      check(after[0] < 30 && after[1] > 100, "画面で左の球が消え、右の球は残る", after);
      await v3d.screenshot({ path: path.join(OUT_DIR, "1-inside.png") });

      console.log("\n[2] 元に戻す・やり直す・すべて戻す");
      const changed = await cutCall<number>(v3d, "diff()");
      await v3d.keyboard.press("Control+z");
      check((await cutCall<number>(v3d, "diff()")) === 0 && (await voxelCount(v3d)) === 0, "Ctrl+Z で元の配列に戻る");
      const undone = await cutCall<number[]>(v3d, `lit(${SPOTS}, ${PS})`);
      check(undone[0] > 100, "画面にも左の球が戻る", undone);
      await v3d.keyboard.press("Control+Shift+Z");
      check((await cutCall<number>(v3d, "diff()")) === changed && (await voxelCount(v3d)) === count, "やり直すと同じ状態");
      await v3d.getByTestId("viewer3d-vcut-reset").click();
      check((await cutCall<number>(v3d, "diff()")) === 0 && (await voxelCount(v3d)) === 0, "［すべて戻す］で元の配列に戻る");

      console.log("\n[2b] 書き出し → 窓を開き直す → 大きさと向きを変えて読み込む");
      await v3d.evaluate("URL.__orig = URL.createObjectURL; URL.createObjectURL = (b) => { window.__blob = b; return URL.__orig(b); }");
      await drawLasso(v3d, LASSO);
      const saved = await removedHash(v3d);
      await v3d.getByTestId("viewer3d-vcut-export").click();
      const file = (await v3d.evaluate("window.__blob.text()")) as string;
      check(saved.n > 100_000 && JSON.parse(file).cuts.length === 1 && !/PHANTOM|PH-SPH|1\.2\.|2\.25\./.test(file), "1 回分が書き出され、患者の情報や UID を含まない", { saved, size: file.length });
      await v3d.close();
      await page.waitForTimeout(1000);
      v3d = await openViewer3d(driver);
      await v3d.setViewportSize({ width: 900, height: 620 });
      await v3d.evaluate("window.__graphyDebug.applyViewer3dCamera({ direction: [0.5, 0.7, -0.5], up: [0, 0, 1], focalPoint: [10, 0, 5], projection: 'parallel', parallelScaleMm: 160 })");
      await v3d.waitForTimeout(1000);
      check((await removedHash(v3d)).n === 0, "（前提）開き直すと切り取りは無い");
      await loadCutFile(v3d, "{}");
      check((await removedHash(v3d)).n === 0 && !!(await v3d.getByTestId("viewer3d-vcut-message").textContent()), "別の形式のファイルは理由を出して何も変えない");
      await loadCutFile(v3d, file);
      const loaded = await removedHash(v3d);
      check((await v3d.getByTestId("viewer3d-vcut-align").count()) === 0 && loaded.n === saved.n && loaded.h === saved.h, "同じボリュームは聞かずに当たり、消えた集合が保存前と一致", { saved, loaded });
      await v3d.screenshot({ path: path.join(OUT_DIR, "7-loaded.png") });
      await v3d.keyboard.press("Control+z");
      await v3d.waitForTimeout(500);
      check((await removedHash(v3d)).n === 0 && (await voxelCount(v3d)) === 0, "適用は元に戻す 1 回で戻る");
      await v3d.close();
      await page.waitForTimeout(1000);
      v3d = await openViewer3d(driver);
      fs.writeFileSync(path.join(OUT_DIR, "3d-cut.json"), file);
      exported = { file, saved };
      await cutCall(v3d, `lit(${SPOTS}, ${PS})`); // 以降の節が使う正面の平行投影に戻す
      await v3d.getByTestId("viewer3d-vcut-start").click();

      console.log("\n[3] 何も囲まない投げ縄");
      await drawLasso(v3d, [[70, 90], [85, 90], [78, 96]]);
      check((await cutCall<number>(v3d, "diff()")) === 0 && (await voxelCount(v3d)) === 0, "ボリュームの外を囲んでも何も変わらない");

      console.log("\n[4] 内側だけ残す");
      await v3d.getByTestId("viewer3d-cut-mode-outside").click();
      await drawLasso(v3d, LASSO);
      const o = await cutCall<{ expected: number; notRemoved: number; wrongly: number }>(v3d, `judge(${JSON.stringify(LASSO)}, true, "min")`);
      check(o.expected > 100_000 && o.notRemoved === 0 && o.wrongly === 0, "囲んだ外側が消える", o);
      const kept = await cutCall<number[]>(v3d, `lit(${SPOTS}, ${PS})`);
      check(kept[0] > 100 && kept[1] < 30, "画面で左の球が残り、右の球が消える", kept);
      await v3d.screenshot({ path: path.join(OUT_DIR, "2-outside.png") });

      console.log("\n[5] 最小値投影では最大値で埋め、VR に戻すと最小値に戻る");
      await v3d.getByTestId("viewer3d-cut-done").click();
      await v3d.locator('[data-testid="viewer3d-mode-minip"]').click();
      await v3d.waitForTimeout(1000);
      const m = await cutCall<{ notRemoved: number; wrongly: number }>(v3d, `judge(${JSON.stringify(LASSO)}, true, "max")`);
      check(m.notRemoved === 0 && m.wrongly === 0, "MinIP では切った所が最大値", m);
      await v3d.screenshot({ path: path.join(OUT_DIR, "3-minip.png") });
      await v3d.locator('[data-testid="viewer3d-mode-vr"]').click();
      await v3d.waitForTimeout(1500);
      const vr = await cutCall<{ notRemoved: number; wrongly: number }>(v3d, `judge(${JSON.stringify(LASSO)}, true, "min")`);
      check(vr.notRemoved === 0 && vr.wrongly === 0, "VR に戻すと最小値", vr);
      await v3d.screenshot({ path: path.join(OUT_DIR, "4-vr.png") });

      console.log("\n[6] シネマティック表示中も、切り取りの状態が反映される");
      await v3d.getByTestId("viewer3d-cinematic-toggle").click();
      await v3d.waitForTimeout(1500);
      if (await v3d.getByTestId("cine2-confirm-start").count()) await v3d.getByTestId("cine2-confirm-start").click();
      await v3d.waitForTimeout(8000);
      const cineCut = await screenSpots(v3d, "5-cine-cut.png");
      check(cineCut[0] > 40 && cineCut[1] < cineCut[0] * 0.3 && cineCut[2] < 30, "切った右の球は写らず、左の球は写る", cineCut);
      await v3d.keyboard.press("Control+z");
      await v3d.waitForTimeout(8000);
      const cineBack = await screenSpots(v3d, "6-cine-undone.png");
      check(cineBack[0] > 40 && cineBack[1] > 40 && cineBack[2] < 30 && (await v3d.getByTestId("cine2-lost").count()) === 0, "元に戻すと、シネマティックにも右の球が戻る", cineBack);

      console.log("\n[7] 位置のずれた同じ形のボリュームに当てる");
      await v3d.close();
      execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), path.join(work, "moved"), "--spheres", JSON.stringify(SPHERES), "--n", String(N), "--shift", "40,-25,30"], { stdio: "inherit" });
      await resetDb(driver.ports.http);
      await importPaths(driver.ports.http, [path.join(work, "moved")]);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
      await openFirstSeriesInViewer(page, createStepRecorder());
      v3d = await openViewer3d(driver);
      const origin = (await v3d.evaluate("__cut.vol().origin")) as number[];
      check(Math.abs(origin[0] - (-(N - 1) / 2 + 40)) < 0.01, "（前提）ずれたボリュームが開いている", origin);
      await loadCutFile(v3d, exported!.file);
      check((await v3d.getByTestId("viewer3d-vcut-align").count()) === 1 && (await removedHash(v3d)).n === 0, "位置の合わせ方を聞くまで何も変えない");
      await v3d.screenshot({ path: path.join(OUT_DIR, "8-ask.png") });
      await v3d.getByTestId("viewer3d-vcut-align-apply").click();
      await v3d.waitForTimeout(2500);
      const centered = await removedHash(v3d);
      check(centered.n === exported!.saved.n && centered.h === exported!.saved.h, "中心合わせでは、立体の中の同じ位置が消える", { want: exported!.saved, centered });
      await v3d.keyboard.press("Control+z");
      await v3d.waitForTimeout(500);
      await loadCutFile(v3d, exported!.file);
      await v3d.getByTestId("viewer3d-vcut-align-patient").check();
      await v3d.getByTestId("viewer3d-vcut-align-apply").click();
      await v3d.waitForTimeout(2500);
      const asIs = await removedHash(v3d);
      check(asIs.h !== exported!.saved.h && Math.abs(asIs.n - exported!.saved.n) > 1000, "患者座標のままでは、ずれた量だけ違う所が消える", { want: exported!.saved, asIs });
    }
  } finally {
    await driver.stop();
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exitCode = 1;
}

void main();
