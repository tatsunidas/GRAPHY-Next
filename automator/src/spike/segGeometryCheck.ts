/*
 * DICOM SEG の書き出しが、画素間隔・厚み・向き・行数と列数を参照元のスライスごとに取ることを実アプリで確かめる。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/segGeometryCheck.ts
 *   全スライスに筆で塗り、SEG を書き出して、保管されたファイルを pydicom で読み戻す。
 *   GRAPHY_SEG_GEOMETRY_CASES=plain,mixps で場合を絞れる。確認の窓（window.alert）は自動操作が先に受け取るので、文を照合する。
 *   出力  automator/.results/seg-geometry-check/（撮影画像と dump-<場合>.json。版どうしの比較に使う）
 *
 * 前提: backend jar・python（numpy・pydicom）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer, waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "seg-geometry-check");
const PY = process.env.GRAPHY_TEST_PYTHON ?? "python3";
const SYNTH = path.join(AUTOMATOR_ROOT, "src", "spike", "segGeometrySynth.py");
const ONLY = process.env.GRAPHY_SEG_GEOMETRY_CASES?.split(",");

interface Slice { ps: number[] | null; thick: number; iop: number[]; rows: number; cols: number; ipp: number[]; sop: string; frame: number | null }
interface Case { dir: string; study: string; series: string; forUid: string; slices: Slice[] }
interface Measures { ps: number[]; thick: number; sbs: number | null }
interface SegFrame { sop: string; frame: number | null; ipp: number[]; iop: number[] | null; measures: Measures | null; segment: number; pixels: number; hash: string }
interface Seg { rows: number; cols: number; frames: SegFrame[]; forUid: string; sharedIop: number[] | null; sharedMeasures: Measures | null; referenced: string[]; root: Record<string, string>; bytes: number }

const REFUSE: Record<string, RegExp> = {
  nospacing: /画素間隔|pixel spacing/i,
  partspacing: /画素間隔|pixel spacing/i,
  mixsize: /行数・列数|rows and columns/i,
};
/** 場合ごとの、値がスライスで違う（＝フレームごとの欄に書く）もの。 */
const VARIES: Record<string, { measures?: boolean; orientation?: boolean }> = {
  mixps: { measures: true },
  mixthick: { measures: true },
  mixori: { orientation: true },
  enhmix: { measures: true },
};
const SBS: Record<string, number | null> = { plain: 2, aniso: 1, tilt: 2, gaps: null, mixps: 2, mixthick: 2, mixori: null, enhuni: 2, enhmix: 2 };

let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}
const near = (a: number[] | null | undefined, b: number[], tol = 1e-4) => !!a && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);

function python(args: string[]): string {
  const r = spawnSync(PY, ["-I", SYNTH, ...args], { encoding: "utf8", maxBuffer: 1 << 24 });
  if (r.status !== 0) throw new Error(`python が失敗: ${r.stderr}`);
  return r.stdout;
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, "data"), { recursive: true });
  const truth = JSON.parse(python(["make", path.join(OUT, "data")])) as Record<string, Case>;

  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "userdata")}`] });
  await driver.start();
  // 新しい版の知らせは版の確認が返ってから出るので、起動時の窓を閉じた後でも操作を遮る
  await driver.page.addLocatorHandler(driver.page.getByTestId("update-dialog"), async (d) => {
    await d.getByRole("button", { name: /^(閉じる|Close|✕|×|後で|Later)$/ }).first().click();
  });
  const base = `http://127.0.0.1:${driver.ports.http}`;
  const json = async <T>(url: string): Promise<T> => {
    const res = await fetch(base + url);
    if (!res.ok) throw new Error(`${url}: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  };

  async function openCase(c: Case): Promise<Page> {
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, fs.readdirSync(c.dir).map((f) => path.join(c.dir, f)));
    if (imp.imported < 1) throw new Error(`取り込めない: ${JSON.stringify(imp)}`);
    const main = driver.page;
    await main.reload();
    await waitForMainScreenReady(main, 60_000);
    await dismissStartupDialogs(main);
    await main.getByTestId("search-allperiod-chip").click();
    await main.getByTestId("search-submit-button").click();
    await openFirstSeriesInViewer(main, createStepRecorder());
    const v = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u: string) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(4_000);
    return v;
  }
  async function openBrush(v: Page): Promise<void> {
    if (!(await v.getByRole("button", { name: "SEG ⬆" }).isVisible())) {
      const canvas = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
      await v.mouse.click(canvas.x + 5, canvas.y + 5);
      await v.getByTestId("viewer2d-menu-roiTools").click();
      await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
      await v.getByRole("button", { name: "SEG ⬆" }).waitFor({ timeout: 15_000 });
    }
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI ブラシ|ROI Brush/ }).first().click();
    await v.waitForTimeout(1_500);
  }
  /** 並びの全部の面に 1 筆ずつ塗る。 */
  async function paintAll(v: Page, n: number): Promise<number[]> {
    for (let k = 0; k < n; k++) {
      await v.locator('[data-testid="dim-slider-z"], [data-testid="dim-slider-t"]').first().fill(String(k));
      await v.waitForTimeout(900);
      const box = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
      await v.mouse.move(box.x + box.width * 0.47, box.y + box.height * 0.5);
      await v.mouse.down();
      await v.mouse.move(box.x + box.width * (0.5 + 0.015 * k), box.y + box.height * 0.5, { steps: 6 });
      await v.mouse.up();
      await v.waitForTimeout(700);
    }
    const c = (await v.evaluate("window.__graphyDebug.getSegCounts()")) as { slices: { index: number; counts: Record<string, number> }[] } | null;
    return (c?.slices ?? []).map((s) => Object.values(s.counts).reduce((a, b) => a + b, 0)).filter((x) => x > 0);
  }

  try {
    for (const [name, c] of Object.entries(truth)) {
      if (ONLY && !ONLY.includes(name)) continue;
      console.log(`\n[${name}]`);
      try {
        const v = await openCase(c);
        const dialogs: string[] = [];
        v.on("dialog", (d) => {
          dialogs.push(d.message());
          void d.accept();
        });
        let posted = 0;
        v.on("request", (r) => {
          if (r.method() === "POST" && r.url().endsWith("/api/dicom/seg")) posted++;
        });
        await openBrush(v);
        const painted = await paintAll(v, c.slices.length);
        check(painted.length === c.slices.length, "前提: 全部の面に塗れた", painted);
        const response = v.waitForResponse((r) => r.url().endsWith("/api/dicom/seg") && r.request().method() === "POST", { timeout: REFUSE[name] ? 8_000 : 30_000 }).catch(() => null);
        await v.getByRole("button", { name: "SEG ⬇" }).last().click();
        const res = await response;
        await v.waitForTimeout(1_500);
        await v.screenshot({ path: path.join(OUT, `${name}.png`) });

        if (REFUSE[name]) {
          check(posted === 0, "★ 書き出さない（要求を送らない）", { posted, status: res?.status() });
          const series = await json<{ modality: string }[]>(`/api/studies/${c.study}/series`);
          check(!series.some((s) => s.modality === "SEG"), "★ SEG のシリーズができない", series.map((s) => s.modality));
          check(dialogs.length === 1 && REFUSE[name].test(dialogs[0]), "★ 理由を確認の窓で出す", dialogs);
          const after = (await v.evaluate("window.__graphyDebug.getSegCounts()")) as { total: Record<string, number> } | null;
          check(Object.values(after?.total ?? {}).reduce((a, b) => a + b, 0) === painted.reduce((a, b) => a + b, 0), "塗りは残る", after?.total);
          await v.close();
          continue;
        }

        check(!!res?.ok(), "書き出せる", { status: res?.status() ?? "応答なし", dialogs });
        if (!res?.ok()) {
          await v.close();
          continue;
        }
        const out = (await res.json()) as { seriesInstanceUid: string; sopInstanceUid: string };
        const file = await fetch(`${base}/api/studies/${c.study}/series/${out.seriesInstanceUid}/instances/${out.sopInstanceUid}/file`);
        const segFile = path.join(OUT, `${name}.seg.dcm`);
        fs.writeFileSync(segFile, Buffer.from(await file.arrayBuffer()));
        const seg = JSON.parse(python(["read", segFile])) as Seg;

        // 版どうしの比較に使う（実行ごとに変わる UID は参照元の番号に置き換える）
        const index = (f: { sop: string; frame: number | null }) => c.slices.findIndex((s) => s.sop === f.sop && (s.frame === null || s.frame === f.frame));
        fs.writeFileSync(path.join(OUT, `dump-${name}.json`), JSON.stringify(
          { ...seg, forUid: seg.forUid === c.forUid, referenced: seg.referenced.length, frames: seg.frames.map((f) => ({ ...f, sop: index(f) })) }, null, 1));

        const src = seg.frames.map((f) => c.slices[index(f)]);
        check(seg.frames.length === c.slices.length && new Set(src).size === c.slices.length && src.every(Boolean), "フレームと参照元が 1 対 1", seg.frames.map(index));
        if (src.some((s) => !s)) {
          await v.close();
          continue;
        }
        check(seg.forUid === c.forUid, "基準座標系が元と同じ");
        check(seg.rows === c.slices[0].rows && seg.cols === c.slices[0].cols, "行数・列数が元と同じ", [seg.rows, seg.cols]);
        check(seg.frames.every((f, i) => near(f.ipp, src[i].ipp)), "IPP が参照元と同じ");
        check(seg.frames.map((f) => f.pixels).reduce((a, b) => a + b, 0) === painted.reduce((a, b) => a + b, 0), "画素数が塗りと同じ", { seg: seg.frames.map((f) => f.pixels), painted });
        const ps = seg.frames.map((f) => (f.measures ?? seg.sharedMeasures)?.ps);
        const thick = seg.frames.map((f) => (f.measures ?? seg.sharedMeasures)?.thick);
        const iop = seg.frames.map((f) => f.iop ?? seg.sharedIop);
        check(ps.every((p, i) => near(p, src[i].ps!)), "★ 画素間隔が参照元のスライスと同じ", { seg: ps, src: src.map((s) => s.ps) });
        check(thick.every((t, i) => t === src[i].thick), "★ スライス厚が参照元のスライスと同じ", { seg: thick, src: src.map((s) => s.thick) });
        check(iop.every((o, i) => near(o, src[i].iop)), "★ 向きが参照元のスライスと同じ", { seg: iop });
        const varies = VARIES[name] ?? {};
        check(varies.measures ? !seg.sharedMeasures && seg.frames.every((f) => f.measures) : !!seg.sharedMeasures && seg.frames.every((f) => !f.measures),
          `★ 画素間隔と厚みは${varies.measures ? "フレームごと" : "共有"}の欄にだけ書く`);
        check(varies.orientation ? !seg.sharedIop && seg.frames.every((f) => f.iop) : !!seg.sharedIop && seg.frames.every((f) => !f.iop),
          `★ 向きは${varies.orientation ? "フレームごと" : "共有"}の欄にだけ書く`);
        const sbs = seg.frames.map((f) => (f.measures ?? seg.sharedMeasures)?.sbs ?? null);
        check(sbs.every((x) => (SBS[name] === null ? x === null : x !== null && Math.abs(x - SBS[name]) < 1e-4)), "中心間距離（SpacingBetweenSlices）", { seg: sbs, want: SBS[name] });

        // 本体が読み直せる（フレームごとの欄も読む）
        const back = await json<{ segments: { frames: { imageOrientationPatient: number[] | null; pixelSpacing: number[] | null; referencedSopInstanceUid: string }[] }[] }>(
          `/api/dicom/seg?study=${c.study}&series=${out.seriesInstanceUid}`);
        const read = back.segments[0].frames;
        check(read.length === c.slices.length && read.every((f, i) => near(f.pixelSpacing, src[i].ps!) && near(f.imageOrientationPatient, src[i].iop)),
          "本体の読み込みが、同じ画素間隔と向きを返す", read.map((f) => f.pixelSpacing));
        await v.close();
      } catch (e) {
        check(false, `${name}: 検査が途中で止まった`, String(e).slice(0, 300));
        let i = 0;
        for (const page of driver.page.context().pages()) {
          await page.screenshot({ path: path.join(OUT, `${name}-stopped-${i++}.png`), timeout: 5_000 }).catch(() => undefined);
          if (page !== driver.page) await page.close().catch(() => undefined);
        }
      }
    }
  } finally {
    await driver.stop().catch(() => undefined);
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  for (const f of failures) console.log(` - ${f}`);
  console.log(`出力: ${OUT}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
