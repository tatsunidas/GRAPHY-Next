/*
 * 実機検証: host の measureRoisAcrossSeries / compareRoiValues / listRtDoses / loadRtDose / computeGamma。
 * 合成データだけを使う（CT: make-phase-series.py、CT と RT Dose: make-rt-phantom.py）。
 *
 * 実行: cd automator && GRAPHY_TEST_PYTHON=<pydicom と numpy のある python> npx tsx src/spike/roiDoseApiCheck.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "roi-dose-api-check");
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const close = (a: unknown, b: number, tolerance = 1e-6) => typeof a === "number" && Math.abs(a - b) <= tolerance;

interface Study {
  studyInstanceUid: string;
}
interface Series {
  seriesInstanceUid: string;
  seriesNumber: number;
  modality: string;
  seriesDescription: string;
}
interface Ref {
  studyUid: string;
  seriesUid: string;
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  const phase = path.join(OUT_DIR, "phase");
  const rt = path.join(OUT_DIR, "rt");
  const python = process.env.GRAPHY_TEST_PYTHON ?? "python3";
  execFileSync(python, [path.join(AUTOMATOR_ROOT, "scripts", "make-phase-series.py"), phase]);
  execFileSync(python, [path.join(AUTOMATOR_ROOT, "scripts", "make-rt-phantom.py"), rt]);
  const plugin = path.join(DESKTOP_RUN_DATA_DIR, "plugins", "host-save-check");
  fs.rmSync(plugin, { recursive: true, force: true });
  fs.cpSync(path.join(AUTOMATOR_ROOT, "plugins", "host-save-check"), plugin, { recursive: true });

  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
  try {
    await driver.start();
    const base = `http://127.0.0.1:${driver.ports.http}`;
    const get = async <T>(p: string): Promise<T> => {
      const r = await fetch(base + p);
      if (!r.ok) throw new Error(`${r.status} ${p}`);
      return (await r.json()) as T;
    };
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, [phase, rt]);

    const all: (Series & { studyUid: string })[] = [];
    for (const st of await get<Study[]>("/api/studies")) {
      for (const s of await get<Series[]>(`/api/studies/${st.studyInstanceUid}/series`)) all.push({ ...s, studyUid: st.studyInstanceUid });
    }
    const find = (label: string, match: (s: Series) => boolean): Ref => {
      const s = all.find(match);
      if (!s) throw new Error(`series not found: ${label}`);
      return { studyUid: s.studyUid, seriesUid: s.seriesInstanceUid };
    };
    const byDescription = (d: string) => find(d, (s) => s.seriesDescription === d);
    const phase1 = byDescription("phase series 1");
    const phase2 = byDescription("phase series 2");
    const planningCt = byDescription("CT planning");
    const planDose = byDescription("RT Dose (synthetic)");
    const scaledDose = byDescription("Dose scaled 110 percent");
    const otherForDose = byDescription("Dose other frame of reference");
    const unevenDose = byDescription("Dose uneven frames");

    const main = driver.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await sleep(2000);
    const later = main.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await openFirstSeriesInViewer(main, createStepRecorder());
    const v: Page = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await sleep(2500);
    await v.getByTestId("viewer2d-menu-plugins").click();
    await v.getByTestId("plugin-item-host-save-check").click();
    await v.waitForFunction("!!window.__hs", undefined, { timeout: 15_000 });
    // tsx が関数に付ける名前付けの補助は、ページ側には無い
    await v.evaluate("window.__name = (f) => f");

    console.log("\n[1] measureRoisAcrossSeries");
    // 合成 CT: 1 mm 画素・2 mm 間隔 4 枚。中央の正方形（x, y = 8〜23 mm）の値は 40×シリーズ番号＋スライス番号。
    const table = await v.evaluate(
      async ([refs]) => {
        const host = (window as any).__hs;
        const volume = await host.loadVolume(refs[0]);
        const progress: number[][] = [];
        const rows = await host.measureRoisAcrossSeries(
          {
            frameOfReferenceUid: volume.frameOfReferenceUid,
            rois: [
              { name: "one-slice", shape: "box", center: [15.5, 15.5, 2], size: [8, 8, 2] },
              { name: "two-slices", shape: "box", center: [15.5, 15.5, 3], size: [8, 8, 3] },
              { name: "polygon", shape: "polygon", verticesLps: [[10, 10, 4], [20, 10, 4], [20, 20, 4], [10, 20, 4]] },
              { name: "background", shape: "box", center: [3, 3, 2], size: [4, 4, 1] },
              { name: "outside", shape: "box", center: [200, 200, 2], size: [4, 4, 1] },
            ],
            series: refs,
          },
          (done: number, total: number) => progress.push([done, total]),
        );
        return { rows, progress };
      },
      [[phase1, phase2, planningCt]] as const,
    );
    const row = (index: number, name: string) => table.rows.find((r: any) => r.seriesIndex === index && r.roiName === name);
    check(table.rows.length === 15 && JSON.stringify(table.progress) === "[[1,3],[2,3],[3,3]]", "シリーズ×ROI の行が返り、進捗はシリーズごと", { rows: table.rows.length, progress: table.progress });
    for (const [index, value] of [[0, 40], [1, 80]]) {
      const one = row(index, "one-slice");
      check(one.stats?.n === 64 && close(one.stats.mean, value + 1) && close(one.stats.sd, 0) && one.stats.unit === "" && one.unit === "", `シリーズ${index + 1} 直方体 1 スライス: 64 点・平均 ${value + 1}（RescaleType が無いので単位は空）`, one);
      const two = row(index, "two-slices");
      check(two.stats?.n === 128 && close(two.stats.mean, value + 1.5) && close(two.stats.min, value + 1) && close(two.stats.max, value + 2), `シリーズ${index + 1} 直方体 2 スライス: 平均 ${value + 1.5}`, two);
      const polygon = row(index, "polygon");
      check(close(polygon.stats?.mean, value + 2) && close(polygon.stats.sd, 0) && close(polygon.sliceOffsetMm, 0), `シリーズ${index + 1} 多角形: 平均 ${value + 2}`, polygon);
      check(close(row(index, "background").stats?.mean, -1000), `シリーズ${index + 1} 背景は -1000 HU`, row(index, "background"));
      const outside = row(index, "outside");
      check(outside.stats === null && outside.reason === "outside-volume", `シリーズ${index + 1} 範囲外は理由つきで値なし`, outside);
    }
    const otherFrame = table.rows.filter((r: any) => r.seriesIndex === 2);
    check(otherFrame.length === 5 && otherFrame.every((r: any) => r.stats === null && r.reason === "frame-of-reference"), "座標系が違うシリーズは全行が理由つきで値なし", otherFrame);

    console.log("\n[2] compareRoiValues");
    const compared = await v.evaluate(
      async ([target, reference, negative]) => {
        const host = (window as any).__hs;
        return { pair: host.compareRoiValues(target, reference), negative: host.compareRoiValues(negative, reference), none: host.compareRoiValues(null, reference) };
      },
      [row(0, "one-slice").stats, row(1, "one-slice").stats, row(0, "background").stats] as const,
    );
    const p = compared.pair;
    check(close(p.difference.value, -40) && close(p.ratio.value, 41 / 81) && close(p.weber.value, -40 / 81) && close(p.michelson.value, -40 / 122), "差・比・Weber・Michelson が定義どおり", p);
    check(compared.negative.michelson.value === null && compared.negative.michelson.reason === "negative-mean", "平均が負なら Michelson は値なし", compared.negative);
    check(compared.none.difference.value === null && compared.none.difference.reason === "no-values", "値の無い ROI は理由つき", compared.none);

    console.log("\n[3] listRtDoses / loadRtDose");
    const read = await v.evaluate(
      async ([dose, uneven]) => {
        const host = (window as any).__hs;
        const list = await host.listRtDoses(dose);
        const r = await host.loadRtDose(dose, list[0]?.sopInstanceUid);
        if (!r.ok) return { list, reason: r.reason };
        const d = r.dose;
        const m = d.indexToWorld;
        const [nx, ny, nz] = d.dims;
        // 解析式（中心 (20,-10,0) mm・60 Gy・σ 28 mm）と全ボクセルを突き合わせる
        let worst = 0;
        let above = 0;
        for (let k = 0; k < nz; k++)
          for (let j = 0; j < ny; j++)
            for (let i = 0; i < nx; i++) {
              const [x, y, z] = [0, 4, 8].map((q) => m[q] * i + m[q + 1] * j + m[q + 2] * k + m[q + 3]);
              const truth = 60 * Math.exp(-((x - 20) ** 2 + (y + 10) ** 2 + z ** 2) / (2 * 28 ** 2));
              const value = d.data[(k * ny + j) * nx + i];
              worst = Math.max(worst, Math.abs(value - truth));
              if (value >= 6) above++;
            }
        const bad = await host.loadRtDose(uneven);
        return { list, dims: d.dims, spacing: d.spacing, unit: d.unit, maxDose: d.maxDose, worst, above, total: nx * ny * nz, bad };
      },
      [planDose, unevenDose] as const,
    );
    check(read.list.length === 1 && read.list[0].doseUnits === "GY" && read.list[0].doseType === "PHYSICAL" && read.list[0].summationType === "PLAN", "線量の一覧", read.list);
    check(JSON.stringify(read.dims) === "[64,64,34]" && JSON.stringify(read.spacing) === "[3,3,3]" && read.unit === "Gy", "格子と単位", read);
    check(typeof read.worst === "number" && read.worst <= 0.001 && close(read.maxDose, 59.4, 0.6), "全ボクセルが解析式と一致（量子化 0.001 Gy 以内）", { worst: read.worst, maxDose: read.maxDose });
    check(read.bad?.ok === false && read.bad.reason === "rtdose.unevenFrames", "読めない線量は理由の語", read.bad);

    console.log("\n[4] computeGamma");
    const gamma = async (evaluated: Ref, factor = 1) =>
      v.evaluate(
        async ([referenceRef, evaluatedRef, scale]) => {
          const host = (window as any).__hs;
          const a = await host.loadRtDose(referenceRef);
          const b = await host.loadRtDose(evaluatedRef);
          if (!a.ok || !b.ok) throw new Error("dose not readable");
          const progress: number[] = [];
          let frames = 0;
          let running = true;
          const tick = () => {
            frames++;
            if (running) requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
          const started = performance.now();
          const r = await host.computeGamma(
            {
              reference: a.dose,
              evaluated: { ...b.dose, data: b.dose.data.map((x: number) => x * scale) },
              doseDifferencePercent: 3,
              distanceToAgreementMm: 3,
              normalization: { kind: "global", referenceDose: 60 },
              cutoffPercentOfReference: 10,
              maxGamma: 2,
              stepMm: 1,
            },
            (f: number) => progress.push(f),
          );
          running = false;
          const ms = performance.now() - started;
          if (!r.ok) return { reason: r.reason as string, ms, frames, progress };
          let nan = 0;
          let passed = 0;
          let failed = 0;
          let max = 0;
          for (const g of r.gamma.data) {
            if (Number.isNaN(g)) nan++;
            else {
              if (g <= 1) passed++;
              else failed++;
              max = Math.max(max, g);
            }
          }
          const sameGrid = JSON.stringify(r.gamma.dims) === JSON.stringify(a.dose.dims) && JSON.stringify(r.gamma.indexToWorld) === JSON.stringify(a.dose.indexToWorld);
          return { summary: r.summary, voxels: { length: r.gamma.data.length, nan, passed, failed, max, sameGrid }, ms, frames, progress };
        },
        [planDose, evaluated, factor] as const,
      );

    const same = await gamma(planDose);
    const s = same.summary;
    check(s?.passRate === 1 && close(s.gammaMax, 0, 1e-9) && s.evaluated === read.above, "同じ線量どうしは合格率 100%・γ=0（座標変換の丸め 1e-9 以内）。数える点はカットオフ以上の点", { summary: s, above: read.above });
    const voxels = same.voxels!;
    check(voxels.sameGrid && voxels.length === read.total && voxels.passed === s.passed && voxels.failed === 0 && voxels.nan === s.belowCutoff + s.outOfCoverage, "ボクセルごとの値が要約と一致し、除外は NaN", voxels);
    check(same.progress.length === 34 && same.progress.every((f: number, i: number) => close(f, (i + 1) / 34)), "進捗は参照のスライスごと", same.progress.length);

    const scaled = await gamma(scaledDose);
    const doubled = await gamma(planDose, 2);
    const rate = (r: typeof scaled) => r.summary?.passRate as number;
    check(rate(scaled) < 1 && rate(scaled) > 0, "線量が 10% 高いと合格率が下がる", scaled.summary);
    check(rate(doubled) < rate(scaled), "2 倍にずらすとさらに下がる", doubled.summary);
    for (const [label, r] of [["10%", scaled], ["2 倍", doubled]] as const) {
      check(r.voxels!.passed === r.summary.passed && r.voxels!.failed === r.summary.failed && r.voxels!.max === Math.fround(r.summary.gammaMax), `${label}: ボクセルごとの値が要約と一致`, r.voxels);
    }
    console.log(`    所要時間 ms: 同じ線量 ${Math.round(same.ms)} / 10% ${Math.round(scaled.ms)} / 2 倍 ${Math.round(doubled.ms)}`);
    check(doubled.ms < 200 || doubled.frames > 3, "計算中も画面の描画が回る", { ms: doubled.ms, frames: doubled.frames });

    const refused = await gamma(otherForDose);
    check(refused.reason === "gamma.frameOfReference", "座標系の違う線量は理由つきで失敗", refused);

    const aborted = await v.evaluate(
      async ([ref]) => {
        const host = (window as any).__hs;
        const a = await host.loadRtDose(ref);
        const controller = new AbortController();
        const progress: number[] = [];
        const r = await host.computeGamma(
          {
            reference: a.dose,
            evaluated: { ...a.dose, data: a.dose.data.map((x: number) => x * 2) },
            doseDifferencePercent: 3,
            distanceToAgreementMm: 3,
            normalization: { kind: "global", referenceDose: 60 },
            maxGamma: 2,
            stepMm: 1,
          },
          (f: number) => {
            progress.push(f);
            controller.abort();
          },
          controller.signal,
        );
        const after = progress.length;
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return { r, after, later: progress.length };
      },
      [planDose] as const,
    );
    check(aborted.r.ok === false && aborted.r.reason === "gamma.aborted" && aborted.after === 1 && aborted.later === 1, "中止すると結果を返さず、進捗も止まる", aborted);
  } finally {
    await driver.stop();
    fs.rmSync(plugin, { recursive: true, force: true });
  }
  if (summary()) process.exitCode = 1;
}

void main();
