/*
 * 3D ビューアの重い 3 操作（サーバからの SEG 取り込み／ROI の色のチェック／ROI の外の切替）の、
 * メインスレッドの固まりと進捗表示を測る実アプリ検査（Electron・実 3D ビューア・実データ）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18290 GRAPHY_AUTOMATOR_SCP_PORT=18291 GRAPHY_AUTOMATOR_VITE_PORT=18293 npx tsx src/spike/viewer3dProgressCheck.ts
 * 被写体: 胸部 CT と全身臓器 SEG（`~/graphy-demo-samples`。リポジトリには入れない・研究用）。
 *   VP_DATA=<dir> で場所を変えられる。VP_MEASURE_ONLY=1 だと進捗の合否を付けず、測定値だけを出す（直す前の実測用）。
 * 測るもの（操作ごと）: PerformanceObserver の longtask（50 ms 超）の最大・合計・件数、requestAnimationFrame の間隔の最大、
 *   進捗の表示（`scene3d-fetch-progress`・`viewer3d-label-progress`）が描かれて見えた値の列。
 * 結果は 合格・失敗・未達 に分けて数える。
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "viewer3d-progress-check");
const DATA = process.env.VP_DATA ?? path.join(process.env.HOME ?? "", "graphy-demo-samples");
const MEASURE_ONLY = process.env.VP_MEASURE_ONLY === "1";
/** 固まりの合格しきい値（ms）。直す前の実測を見て決める（VP_MAX_TASK_MS）。未指定のあいだは合否にしない。 */
const MAX_TASK_MS = process.env.VP_MAX_TASK_MS ? Number(process.env.VP_MAX_TASK_MS) : null;

interface Res { id: string; status: "合格" | "失敗" | "未達"; label: string; measured?: unknown }
const items: Res[] = [];
function ok(cond: boolean, id: string, label: string, measured?: unknown): void {
  items.push({ id, status: cond ? "合格" : "失敗", label, measured });
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond ? "" : ` — 実測 ${JSON.stringify(measured)?.slice(0, 400)}`}`);
}
function notReached(id: string, label: string, why: string): void {
  items.push({ id, status: "未達", label, measured: why });
  console.log(`  [未達] ${label} — ${why}`);
}

let drv: DesktopDriver;
const dbg = <T>(page: Page, expr: string): Promise<T> => page.evaluate(`window.__graphyDebug.${expr}`) as Promise<T>;

async function open3d(main: Page): Promise<Page> {
  const v3d = await drv.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
  v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${String(e).slice(0, 300)}`));
  await v3d.locator('[data-testid="viewer3d-mode-slab"]').waitFor({ timeout: 180_000 });
  await v3d.waitForTimeout(5000);
  await v3d.getByTestId("viewer3d-mode-vr").click();
  await v3d.waitForTimeout(1500);
  return v3d;
}
async function cineOn(v3d: Page): Promise<void> {
  await v3d.getByTestId("viewer3d-cinematic-toggle").click();
  for (let i = 0; i < 60; i++) {
    await v3d.waitForTimeout(500);
    if (await v3d.getByTestId("cine2-confirm-start").count()) await v3d.getByTestId("cine2-confirm-start").click();
    if (await v3d.getByTestId("cine2-resolution").count()) return;
  }
  throw new Error("シネマティックモードが始まらない");
}

/** ページに測定器を入れる。longtask・rAF の間隔・進捗の要素の値の列を集める。 */
async function installProbe(v3d: Page): Promise<void> {
  await v3d.evaluate("globalThis.__name = (f) => f"); // tsx が挿入する __name を、ページ側で定義する
  await v3d.evaluate(() => {
    const w = window as unknown as { __vp: { tasks: number[]; gaps: number[]; seen: Record<string, string[]>; on: boolean } };
    const vp = { tasks: [] as number[], gaps: [] as number[], seen: {} as Record<string, string[]>, on: false };
    w.__vp = vp;
    new PerformanceObserver((l) => { if (vp.on) for (const e of l.getEntries()) { vp.tasks.push(e.duration); if (e.duration > 500) { const a = vp.seen["scene3d-fetch-progress"] ?? vp.seen["viewer3d-label-progress"] ?? []; (vp.seen["long>500ms"] ??= []).push(`${Math.round(e.duration)}ms@前の表示=${a[a.length - 1] ?? "(なし)"}`); } } }).observe({ entryTypes: ["longtask"] });
    let last = performance.now();
    const tick = () => {
      const n = performance.now();
      if (vp.on) vp.gaps.push(n - last);
      last = n;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    setInterval(() => {
      if (!vp.on) return;
      for (const id of ["scene3d-fetch-progress", "viewer3d-label-progress", "viewer3d-label-applying"]) {
        const el = document.querySelector(`[data-testid="${id}"]`);
        if (!el) continue;
        const v = `${el.getAttribute("data-done") ?? ""}/${el.getAttribute("data-total") ?? ""}`;
        const a = (vp.seen[id] ??= []);
        if (a[a.length - 1] !== v) a.push(v);
      }
    }, 20);
  });
}
async function probeStart(v3d: Page): Promise<void> {
  await v3d.evaluate(() => { const vp = (window as unknown as { __vp: { tasks: number[]; gaps: number[]; seen: Record<string, string[]>; on: boolean } }).__vp; vp.tasks = []; vp.gaps = []; vp.seen = {}; vp.on = true; });
}
interface Probe { maxTask: number; sumTask: number; nTask: number; maxGap: number; seen: Record<string, string[]> }
async function probeStop(v3d: Page): Promise<Probe> {
  return v3d.evaluate(() => {
    const vp = (window as unknown as { __vp: { tasks: number[]; gaps: number[]; seen: Record<string, string[]>; on: boolean } }).__vp;
    vp.on = false;
    return { maxTask: Math.max(0, ...vp.tasks), sumTask: vp.tasks.reduce((a, b) => a + b, 0), nTask: vp.tasks.length, maxGap: Math.max(0, ...vp.gaps), seen: vp.seen };
  });
}
const fmt = (p: Probe) => `最大の固まり ${p.maxTask.toFixed(0)} ms・合計 ${p.sumTask.toFixed(0)} ms・${p.nTask} 件・rAF の最大間隔 ${p.maxGap.toFixed(0)} ms`;

async function main(): Promise<number> {
  fs.mkdirSync(OUT, { recursive: true });
  const ct = path.join(DATA, "LIDC-IDRI-0001_chest_CT");
  const seg = path.join(DATA, "LIDC-IDRI-0001_chest_CT_SEG_wholeBody", "seg_wholeBody_ct_segmentation.dcm");
  if (!fs.existsSync(ct) || !fs.existsSync(seg)) {
    notReached("data", "実データ（胸部 CT と全身臓器 SEG）がある", `${DATA} に無い（VP_DATA で指定）`);
    return summary();
  }
  drv = new DesktopDriver({});
  await drv.start();
  try {
    await resetDb(drv.ports.http);
    const a = await importPaths(drv.ports.http, [ct]);
    const b = await importPaths(drv.ports.http, [seg]);
    ok(a.failed === 0 && b.imported === 1, "import", `CT ${a.imported} 枚・SEG 1 本を取り込めた`, { a, b });
    const main = drv.page;
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    for (let n = 1; n <= 3; n++) {
      await main.reload().catch(() => {});
      try { await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 40_000 }); break; } catch (e) { if (n === 3) throw e; }
    }
    await openFirstSeriesInViewer(main, createStepRecorder());
    const v3d = await open3d(main);
    await installProbe(v3d);

    // ── 1. サーバから取り込み ──
    console.log("\n[1] サーバの SEG/RTSTRUCT を取り込み");
    const fetchBtn = v3d.getByRole("button", { name: /サーバの SEG\/RTSTRUCT を取り込み/ });
    ok((await fetchBtn.count()) === 1, "fetch-btn", "取り込みボタンがある");
    await probeStart(v3d);
    const t0 = Date.now();
    await fetchBtn.click();
    let shotTaken = false;
    for (;;) {
      await v3d.waitForTimeout(250);
      if (!shotTaken && (await v3d.getByTestId("scene3d-fetch-progress").count())) {
        await v3d.screenshot({ path: path.join(OUT, "fetch-progress.png") });
        shotTaken = true;
      }
      if (await fetchBtn.isEnabled().catch(() => false)) break;
      if (Date.now() - t0 > 600_000) throw new Error("取り込みが終わらない");
    }
    const pf = await probeStop(v3d);
    const nRois = await v3d.locator('[data-testid^="scene3d-visible-"]').count();
    console.log(`  取り込み ${((Date.now() - t0) / 1000).toFixed(1)} 秒・ROI ${nRois} 件: ${fmt(pf)}`);
    console.log(`  進捗の表示の値の列: ${JSON.stringify(pf.seen["scene3d-fetch-progress"] ?? [])}`);
    ok(nRois > 1, "fetch-count", `ROI が取り込まれた（${nRois} 件）`, nRois);
    if (!MEASURE_ONLY) {
      const seen = pf.seen["scene3d-fetch-progress"] ?? [];
      ok(seen.length >= 3 && seen.some((s) => s.startsWith("0/") === false), "fetch-progress", `進捗が複数の値で描かれた（${seen.length} 通り）`, seen);
      if (MAX_TASK_MS !== null) ok(pf.maxTask <= MAX_TASK_MS, "fetch-task", `最大の固まり ${pf.maxTask.toFixed(0)} ms ≤ ${MAX_TASK_MS} ms`, pf);
      else notReached("fetch-task", "取り込みの最大の固まりの合否", "VP_MAX_TASK_MS が未指定（直す前の実測を見て決める）");
    }

    // ── 2. ROI の色のチェック ──
    console.log("\n[2] ROI の色で体積を塗る（チェック）");
    await cineOn(v3d);
    await v3d.waitForTimeout(1500);
    await probeStart(v3d);
    const t1 = Date.now();
    await v3d.getByTestId("viewer3d-label-coloring").check();
    shotTaken = false;
    for (;;) {
      await v3d.waitForTimeout(100);
      const st = await v3d.getByTestId("viewer3d-label-status").getAttribute("data-state").catch(() => null);
      if (!shotTaken && st === "preparing") { await v3d.screenshot({ path: path.join(OUT, "label-progress.png") }); shotTaken = true; }
      if (st === "ok" || st === "oom" || st === "too-many") break;
      if (Date.now() - t1 > 300_000) throw new Error("ROI の色の準備が終わらない");
    }
    const pl = await probeStop(v3d);
    const stText = await v3d.getByTestId("viewer3d-label-status").textContent();
    console.log(`  準備 ${((Date.now() - t1) / 1000).toFixed(1)} 秒（${stText}）: ${fmt(pl)}`);
    console.log(`  進捗の表示の値の列: ${JSON.stringify(pl.seen["viewer3d-label-progress"] ?? [])}`);
    ok((await v3d.getByTestId("viewer3d-label-status").getAttribute("data-state")) === "ok", "label-ok", `ROI の色の準備が完了した（${stText}）`);
    if (!MEASURE_ONLY) {
      const seen = pl.seen["viewer3d-label-progress"] ?? [];
      ok(seen.length >= 2, "label-progress", `進捗が複数の値で描かれた（${seen.length} 通り）`, seen);
      if (MAX_TASK_MS !== null) ok(pl.maxTask <= MAX_TASK_MS, "label-task", `最大の固まり ${pl.maxTask.toFixed(0)} ms ≤ ${MAX_TASK_MS} ms`, pl);
      else notReached("label-task", "ROI の色の最大の固まりの合否", "VP_MAX_TASK_MS が未指定");
    }

    // ── 3. ROI の外の切替 ──
    console.log("\n[3] ROI の外の切替");
    await v3d.waitForTimeout(3000);
    const sw: Probe[] = [];
    for (const which of ["hide", "keep", "hide", "keep"]) {
      await probeStart(v3d);
      const f0 = await dbg<number>(v3d, "cine2FrameCount()");
      const t2 = Date.now();
      await v3d.getByTestId(`viewer3d-label-outside-${which}`).click();
      let tFirst = -1;
      let reset = false;
      for (let i = 0; i < 200; i++) {
        await v3d.waitForTimeout(50);
        const n = await dbg<number>(v3d, "cine2FrameCount()");
        if (!reset && n < f0) reset = true; // 蓄積がやり直された
        if (reset && tFirst < 0 && n >= 1) tFirst = Date.now() - t2;
        if (tFirst >= 0 && Date.now() - t2 > tFirst + 400) break;
      }
      const p = await probeStop(v3d);
      sw.push(p);
      console.log(`  → ${which}: 最初のフレームまで ${tFirst} ms（切替前のフレーム数 ${f0}）: ${fmt(p)} 表示 ${JSON.stringify(p.seen["viewer3d-label-applying"] ?? [])}`);
      await v3d.waitForTimeout(1500);
    }
    if (MAX_TASK_MS !== null && !MEASURE_ONLY) {
      const worst = Math.max(...sw.map((p) => p.maxTask));
      ok(worst <= MAX_TASK_MS, "outside-task", `最大の固まり ${worst.toFixed(0)} ms ≤ ${MAX_TASK_MS} ms`, sw);
    }
    fs.writeFileSync(path.join(OUT, "measure.json"), JSON.stringify({ fetch: pf, label: pl, outside: sw }, null, 1));
  } finally {
    await drv.stop();
  }
  return summary();
}

function summary(): number {
  const pass = items.filter((i) => i.status === "合格").length;
  const fail = items.filter((i) => i.status === "失敗").length;
  const un = items.filter((i) => i.status === "未達").length;
  console.log(`\n[viewer3d-progress] 合格 ${pass} / 失敗 ${fail} / 未達 ${un}`);
  return fail > 0 ? 1 : 0;
}

main().then((c) => process.exit(c)).catch(async (e) => {
  console.log(`[FAIL] 例外: ${String(e).slice(0, 600)}`);
  await drv?.stop().catch(() => {});
  process.exit(1);
});
