/**
 * DTI プラグインの FA・MD・主方向を、FSL dtifit の出力と突き合わせる実アプリ検査（公開の脳 DTI）。
 *
 *   cd automator && DTI_SRC=<DICOM のフォルダ> DTI_REF=<参照の NIfTI のパス（拡張子なし）> DTI_TAG=<名前> npx tsx src/spike/dtiFslCompareCheck.ts
 *
 * 1) FSL 側（dcm2niix → bet → dtifit の OLS・WLS・負例）を scripts/dti-fsl-compare.py で作る。
 * 2) プラグインを既定のまま通し、FA・MD を派生シリーズとして保存して取り出す。
 * 3) 主方向は、画素の情報表示から、FA の層ごとに無作為に選んだ画素を読む。
 * 4) 突き合わせ: プラグイン対 WLS の差（95 パーセンタイル）が、dtifit の OLS 対 WLS の差以下か。負例（bvec の壊れた dtifit）は同じ判定で落ちること。
 * 結果は 合格・失敗・未達 に分けて数える。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resetDb } from "../backend/dbReset.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const TAG = process.env.DTI_TAG ?? "run";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "dti-fsl-compare", TAG);
const PLUGIN_ID = "vis-tractography";
const PLUGIN_DIR = process.env.DTI_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-tractography");
const UI_JS = process.env.DTI_PLUGIN_UI ?? path.join(PLUGIN_DIR, "ui.js");
const SRC = process.env.DTI_SRC;
const REF = process.env.DTI_REF;
const WORK = process.env.DTI_FSL_WORK ?? path.join(os.homedir(), "dti-data", "fsl-compare");
const PY = path.join(AUTOMATOR_ROOT, "scripts", "dti-fsl-compare.py");
// 実症例（NIfTI・bval・bvec の配布）: 3 つ揃えると FSL 側は元の NIfTI に直接 dtifit（DICOM 化を通らない）。
const FSL_NII = process.env.DTI_FSL_NII, FSL_BVAL = process.env.DTI_FSL_BVAL, FSL_BVEC = process.env.DTI_FSL_BVEC;
const EXPECT_SLICES = Number(process.env.DTI_EXPECT_SLICES ?? 40);
const P0 = Number(process.env.DTI_PORT_BASE ?? 28745);

const failures: string[] = [];
const unreached: string[] = [];
const measured: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) { passed++; console.log(`  [ok  ] ${label}`); } else { failures.push(label); console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 500)}`}`); }
}
const note = (t: string) => { measured.push(t); console.log(`  [計測] ${t}`); };

async function main(): Promise<number> {
  if (!SRC || !fs.existsSync(SRC) || !fs.existsSync(UI_JS) || !fs.existsSync(path.join(PLUGIN_DIR, "plugin.json"))) {
    console.log("【未達】DTI_SRC（DICOM のフォルダ）とプラグインの ui.js・plugin.json が要ります。合格ではありません。");
    return 2;
  }
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  fs.copyFileSync(path.join(PLUGIN_DIR, "plugin.json"), path.join(dst, "plugin.json"));
  fs.copyFileSync(UI_JS, path.join(dst, "ui.js"));
  console.log(`  プラグインの ui.js: ${UI_JS}（${fs.statSync(UI_JS).size} バイト）`);

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "dti-seed-ud-"));
  const driver = new DesktopDriver({ http: P0, scp: P0 + 1, vite: P0 + 2 }, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [SRC]);
    check(imp.failed === 0 && imp.imported > 0, `（前提）${imp.imported} 枚を取り込めた`, imp);
    const base = `http://localhost:${driver.ports.http}`;
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[];
    const series = (await (await fetch(`${base}/api/studies/${studies[0].studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string }[];
    const main = driver.page;
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(main, createStepRecorder());
    await main.locator(`[data-testid="series-row-${series[0].seriesInstanceUid}"]`).click();
    await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await main.waitForTimeout(1500);
    const viewer = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2500);
    await viewer.setViewportSize({ width: 1900, height: 1150 });

    await viewer.getByTestId("viewer2d-menu-analysis").click();
    await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
    const win = viewer.locator(".graphy-plugin-window").last();
    const t = (id: string) => win.locator(`[data-testid="${id}"]`);
    const inWin = (id: string) => `.graphy-plugin-window [data-testid="${id}"]`;
    await t("add-current").click();
    await viewer.waitForFunction((sel) => document.querySelectorAll(sel).length > 6, inWin("input-row"), { timeout: 120_000 });
    await viewer.waitForFunction((sel) => !(document.querySelector(sel) as HTMLButtonElement).disabled, inWin("run"), { timeout: 30_000 });
    await t("run").click();
    await viewer.waitForFunction(() => !!document.querySelector('.graphy-plugin-window [data-testid="msg-ok"], .graphy-plugin-window [data-testid="msg-err"]'), undefined, { timeout: 300_000 });
    check((await t("msg-err").count()) === 0, "🔴 計算が通る");
    await viewer.waitForTimeout(2000);
    const studyUid = studies[0].studyInstanceUid;
    type SeriesDto = { seriesInstanceUid: string; seriesDescription?: string; numberOfInstances?: number };
    const listSeries = async () => (await (await fetch(`${base}/api/studies/${studyUid}/series`)).json()) as SeriesDto[];
    const py = (args: string[]) => {
      const r = spawnSync("python3", [PY, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });
      console.log((r.stdout ?? "").trimEnd());
      if (r.status !== 0) console.log((r.stderr ?? "").trimEnd().slice(-1500));
      return r.status === 0;
    };

    // 入力の仕分け（FSL の入力は b0 が 1 本、方向 15 本。シリーズには導出の等方像が 1 本ある）
    const okText = ((await t("msg-ok").textContent()) ?? "").replace(/\s+/g, " ");
    note(`プラグインの計算の表示: ${okText.slice(0, 300)}`);
    const rowTexts = await viewer.locator(inWin("input-row")).allInnerTexts();
    note(`入力の行 ${rowTexts.length} 本`);
    fs.writeFileSync(path.join(OUT_DIR, "input-rows.txt"), rowTexts.join("\n"));

    console.log("\n[1] FSL 側（dcm2niix → bet → dtifit。OLS・WLS・負例）");
    if (FSL_NII && FSL_BVAL && FSL_BVEC) check(py(["fsl-nifti", "--nii", FSL_NII, "--bval", FSL_BVAL, "--bvec", FSL_BVEC, "--work", WORK]), "🔴 FSL（元の NIfTI・bval・bvec に直接 dtifit）の実行が通る");
    else check(py(["fsl", "--dicom", SRC, "--work", WORK, ...(REF ? ["--ref", REF] : [])]), "🔴 FSL の実行が通り、dcm2niix の出力が公開の参照と一致する");
    if (!REF && !FSL_NII) unreached.push("公開の参照（Ref）との一致（DTI_REF が無い）");

    console.log("\n[2] プラグインの FA・MD を保存して取り出す");
    await t("save").scrollIntoViewIfNeeded();
    const before = new Set((await listSeries()).map((x) => x.seriesInstanceUid));
    await t("save").click();
    let confirms = 0;
    for (let i = 0; i < 600; i++) {
      const text = (await t("status-box").innerText().catch(() => "")) ?? "";
      if ((await t("progress").isHidden()) && /保存しました|保存できません|キャンセル|保存しません/.test(text)) break;
      const btn = viewer.getByTestId("plugin-save-confirm-button");
      if (await btn.isVisible().catch(() => false)) { await btn.click(); confirms++; }
      await viewer.waitForTimeout(300);
    }
    const saveText = ((await t("status-box").innerText()) ?? "").replace(/\n+/g, " / ");
    check(/保存しました/.test(saveText) && confirms === 4, "🔴 FA・MD・AD・RD を保存できた（確認 4 回）", saveText);
    let fresh: SeriesDto[] = [];
    for (let i = 0; i < 60; i++) {
      fresh = (await listSeries()).filter((x) => !before.has(x.seriesInstanceUid));
      if (fresh.length >= 4 && fresh.every((x) => (x.numberOfInstances ?? 0) >= EXPECT_SLICES)) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    const dirOf = (key: string) => path.join(OUT_DIR, "saved", key);
    for (const key of ["FA", "MD"]) {
      const a = fresh.find((x) => new RegExp(`DTI ${key} `).test(x.seriesDescription ?? ""));
      check(!!a, `${key} の派生シリーズが見つかる`, fresh.map((x) => x.seriesDescription));
      if (!a) continue;
      fs.mkdirSync(dirOf(key), { recursive: true });
      const sops = (await (await fetch(`${base}/api/studies/${studyUid}/series/${a.seriesInstanceUid}/instances`)).json()) as { sopInstanceUid: string }[];
      for (const [i, o] of sops.entries()) {
        const r = await fetch(`${base}/api/studies/${studyUid}/series/${a.seriesInstanceUid}/instances/${o.sopInstanceUid}/file`);
        fs.writeFileSync(path.join(dirOf(key), `${String(i + 1).padStart(2, "0")}.dcm`), Buffer.from(await r.arrayBuffer()));
      }
      check(sops.length === EXPECT_SLICES, `${key}: ${EXPECT_SLICES} 枚取り出した`, sops.length);
    }

    console.log("\n[3] 画素の対応づけと、主方向を読む標本の選定");
    const sampleJson = path.join(OUT_DIR, "sample.json");
    check(py(["prep", "--work", WORK, "--saved-fa", dirOf("FA"), "--out", sampleJson]), "🔴 派生シリーズと NIfTI の画素が対応づく（整数・重なり無し）");
    const smp = JSON.parse(fs.readFileSync(sampleJson, "utf8")) as { dims: number[]; sample: { stratum: string; i: number; j: number; k: number }[] };
    const [nx, ny] = smp.dims;
    note(`主方向の標本: ${smp.sample.length} 画素（${["FA<0.2", "0.2<=FA<0.5", "FA>=0.5"].map((s) => `${s} ${smp.sample.filter((x) => x.stratum === s).length}`).join("、")}）`);

    console.log("\n[4] 画素の情報表示から、標本の主方向を読む");
    const probeAt = async (i: number, j: number, k: number, slice: number): Promise<string> => {
      if (slice !== k) {
        await viewer.evaluate((v) => {
          const s = document.querySelector('.graphy-plugin-window [data-testid="dir-slice"]') as HTMLInputElement;
          s.value = String(v);
          s.dispatchEvent(new Event("input"));
        }, k);
        await viewer.waitForTimeout(150);
      }
      const lines = t("dir-lines");
      const box = (await lines.boundingBox())!;
      await lines.click({ position: { x: ((i + 0.5) / nx) * box.width, y: ((j + 0.5) / ny) * box.height } });
      let text = (await t("dir-probe").textContent()) ?? "";
      // 拡大率が整数でないと隣の画素に丸められる。要求した画素に当たるまで、クリックの小数位置を変えて試す（最大 8 通り）。
      const hit = () => { const g = /^\((\d+), (\d+), (\d+)\)/.exec(text); return !!g && Number(g[1]) === i && Number(g[2]) === j; };
      for (const [ox, oy] of [[-0.3, 0], [0.3, 0], [0, -0.3], [0, 0.3], [-0.3, -0.3], [0.3, 0.3], [-0.3, 0.3], [0.3, -0.3]]) {
        if (hit()) break;
        await lines.click({ position: { x: ((i + 0.5 + ox) / nx) * box.width, y: ((j + 0.5 + oy) / ny) * box.height } });
        text = (await t("dir-probe").textContent()) ?? "";
      }
      return text;
    };
    await t("dir-lines").scrollIntoViewIfNeeded();
    const order = [...smp.sample].sort((a, b) => a.k - b.k);
    const probes: Record<string, unknown>[] = [];
    let slice = -1, mismatch = 0;
    for (const s of order) {
      const text = await probeAt(s.i, s.j, s.k, slice);
      slice = s.k;
      const m = /^\((\d+), (\d+), (\d+)\)\s+FA ([\d.]+)\s+MD (-?[\d.]+)\s+AD -?[\d.]+\s+RD -?[\d.]+ .*主方向 LPS \((-?[\d.]+), (-?[\d.]+), (-?[\d.]+)\)$/.exec(text);
      // 画像の拡大率が整数でないと、クリック位置が隣の画素に丸められることがある。読んだ値はその位置のものなので、実際に読んだ位置を使い、ずれは行・列 1 画素までにする（層は一致が必要）。
      if (!m || Math.abs(Number(m[1]) - s.i) > 1 || Math.abs(Number(m[2]) - s.j) > 1 || Number(m[3]) !== s.k + 1) { mismatch++; if (mismatch <= 3) console.log(`  読めない・位置が違う: (${s.i},${s.j},${s.k}) → ${text.slice(0, 120)}`); continue; }
      probes.push({ ...s, i: Number(m[1]), j: Number(m[2]), fa: Number(m[4]), md: Number(m[5]) * 1e-3, e1: [Number(m[6]), Number(m[7]), Number(m[8])] });
    }
    check(mismatch === 0 && probes.length === smp.sample.length, `🔴 標本 ${smp.sample.length} 画素すべての主方向を、要求した位置で読めた`, { mismatch, read: probes.length });
    const probesJson = path.join(OUT_DIR, "probes.json");
    fs.writeFileSync(probesJson, JSON.stringify({ samples: probes }));

    console.log("\n[5] 突き合わせ（プラグイン対 dtifit。許容幅 = OLS 対 WLS）");
    const resJson = path.join(OUT_DIR, "compare.json");
    check(py(["compare", "--work", WORK, "--saved-fa", dirOf("FA"), "--saved-md", dirOf("MD"), "--probes", probesJson, "--out", resJson, "--figdir", OUT_DIR]), "🔴 突き合わせが通る");
    if (fs.existsSync(resJson)) {
      type St = { n: number; corr: number | null; mean_diff: number; sd_diff: number; p95: number; p99: number; max: number };
      type Dir = { n: number; median: number; p95: number; max: number };
      const R = JSON.parse(fs.readFileSync(resJson, "utf8")) as {
        coverage: Record<string, number>; alignment: { resid: number; unique: boolean; n: number; n_inside: number };
        volume: Record<string, Record<string, Record<string, St>>>; direction: Record<string, Record<string, Dir>>;
        verdict: Record<string, { ratio: number; within: boolean }>; self: St; probe_vs_saved: { fa_max_abs: number; md_max_abs: number; n: number };
        anatomy_cc_roi?: { n: number; dominant_axis_fraction: Record<string, number> }; anatomy: { n_fa_gt_0_7?: number; dominant_axis_fraction: Record<string, number> };
      };
      note(`範囲: FSL の脳マスク ${R.coverage.fsl_mask} 画素、プラグインが計算した画素（マスク内）${R.coverage.plugin_valid_in_mask}、マスク内でプラグインが計算していない ${R.coverage.mask_not_computed_by_plugin}、マスク外で計算 ${R.coverage.plugin_computed_outside_mask}`);
      check(R.alignment.unique && R.alignment.n_inside === R.alignment.n && R.alignment.resid < 1e-3, "画素の対応: 全画素が範囲内・重なり無し・整数からのずれ 1e-3 画素未満", R.alignment);
      check(R.self.p95 === 0 && R.self.corr === 1, "正例: 同じ出力どうしの比較は差 0・相関 1", R.self);
      check(R.probe_vs_saved.fa_max_abs < 2e-4 && R.probe_vs_saved.md_max_abs < 2e-7, "標本で読んだ FA・MD が、保存した派生シリーズの値と一致（表示の丸めと 16 bit の刻みの範囲）", R.probe_vs_saved);
      note(`脳梁（FA > 0.7）の主方向の優勢軸（x 左右・y 前後・z 上下）: ${JSON.stringify(R.anatomy.dominant_axis_fraction)}`);
      if (FSL_NII) note("実症例: 全脳の FA > 0.7 の優勢軸は腫瘍・他の束が混ざり脳梁に限らないので判定に使わず、下の脳梁の領域の判定を使う");
      else check(R.anatomy.dominant_axis_fraction.x > 0.5, "解剖: FA の高い画素の主方向は、左右（x）が最多（脳梁）。dtifit の向きの変換が妥当");
      if (R.anatomy_cc_roi) {
        note(`脳梁の領域（幾何で決めた箱、FA > 0.45）${R.anatomy_cc_roi.n} 画素の優勢軸: ${JSON.stringify(R.anatomy_cc_roi.dominant_axis_fraction)}`);
        check(R.anatomy_cc_roi.dominant_axis_fraction.x > 0.5, "解剖: 脳梁の領域の主方向は、左右（x）が最多。dtifit の向きの変換が妥当");
      }
      for (const key of ["fa", "md"]) {
        const w = R.volume[key];
        for (const st of ["all", "FA<0.2", "0.2<=FA<0.5", "FA>=0.5"]) {
          const fmt = (x: St) => `n=${x.n} r=${x.corr?.toFixed(5)} 平均差=${x.mean_diff.toExponential(2)} sd=${x.sd_diff.toExponential(2)} p95=${x.p95.toExponential(2)} p99=${x.p99.toExponential(2)}`;
          note(`${key.toUpperCase()} [${st}] プラグイン−WLS: ${fmt(w["plugin-vs-wls"][st])} | プラグイン−OLS: ${fmt(w["plugin-vs-ols"][st])} | OLS−WLS: ${fmt(w["ols-vs-wls"][st])}`);
        }
      }
      for (const st of ["all", "FA<0.2", "0.2<=FA<0.5", "FA>=0.5"]) {
        const d = R.direction;
        const f = (x?: Dir) => (x ? `n=${x.n} 中央値=${x.median.toFixed(2)}° p95=${x.p95.toFixed(2)}° 最大=${x.max.toFixed(1)}°` : "標本なし");
        note(`主方向 [${st}] プラグイン−WLS: ${f(d["plugin-vs-wls"][st])} | プラグイン−OLS: ${f(d["plugin-vs-ols"][st])} | OLS−WLS: ${f(d["ols-vs-wls"][st])} | 負例 x 反転: ${f(d["plugin-vs-flipx"][st])} | 負例 x・y 入れ替え: ${f(d["plugin-vs-swapxy"][st])}`);
      }
      const V = R.verdict;
      for (const [k, v] of Object.entries(V).filter(([k]) => k.endsWith("plugin-vs-wls"))) check(v.within, `🔴 ${k}: p95 が OLS 対 WLS 以内（比 ${v.ratio.toFixed(2)}）`, v);
      for (const ctrl of ["flipx", "swapxy"]) {
        for (const st of ["0.2<=FA<0.5", "FA>=0.5"]) {
          const v = V[`angle:${st}:plugin-vs-${ctrl}`];
          check(!!v && !v.within, `負例 ${ctrl}: 主方向 [${st}] は許容幅を超えて落ちる（比 ${v?.ratio.toFixed(2)}。検出力）`, v);
        }
        for (const key of ["fa", "md"]) {
          const hit = ["FA<0.2", "0.2<=FA<0.5", "FA>=0.5"].filter((st) => !V[`${key}:${st}:plugin-vs-${ctrl}`].within);
          note(`負例 ${ctrl}: ${key.toUpperCase()} は ${hit.length}/3 層で許容幅を超えた（${hit.join("、") || "なし"}）`);
        }
      }
    }
    unreached.push("他の装置・b 値・雑音レベルのデータ（このデータ 1 件だけの比較）");
    unreached.push("追跡・性能の比較（今回の対象外）");
  } finally {
    await driver.stop().catch(() => undefined);
    fs.rmSync(userData, { recursive: true, force: true });
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  for (const f of failures) console.log(` - 失敗: ${f}`);
  for (const f of unreached) console.log(` - 未達: ${f}`);
  for (const f of measured) console.log(` - 計測: ${f}`);
  console.log(`出力: ${OUT_DIR}`);
  return failures.length > 0 ? 1 : 0;
}
main().then((c) => { process.exitCode = c; }).catch((e) => { console.error(e); process.exitCode = 1; });
