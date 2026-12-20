/*
 * DTI プラグイン（vis-tractography）: 合成の DTI ファントム（`automator/scripts/make-dti-phantom.py`。患者情報なし）が
 * 実アプリで通るかの検査。入力欄は触らず既定のまま「表示中のシリーズを追加 → 計算」を通し、
 *   - 画面の件数（計算した画素・雑音の床以下）が真値のラベルと一致するか
 *   - 方向色の画像をクリックして読んだ FA・MD・主方向（患者座標 LPS）が、3 つの束の真値と一致するか
 * を見る。そのあと FA・MD・AD・RD を 2 巡保存し、ファイルを `automator/.results/dti-plugin-check/saved/{r1,r2}/` に取り出す
 * （タグと画素の検査は、取り出したファイルを pydicom で別に行う）。
 *
 * 負例: `--flip-gx` で作ったファントム（タグの勾配方向の x だけ符号が逆）では、斜めの束と円弧の束の主方向の検査が落ちること。
 *
 * 実行:  cd automator && DTI_PHANTOM=<dwi/ と truth.json を持つフォルダ> npx tsx src/spike/dtiPluginCheck.ts
 *        （プラグインの ui.js を先にビルドしておく。JDK を PATH に足す。DTI_PORT_BASE で専用ポート。DTI_SKIP_SAVE=1 で保存を省く）
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "playwright";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { createChecker } from "./computeSpikeShared.js";

const { check, summary } = createChecker();
const TAG = process.env.DTI_TAG ?? "run";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "dti-plugin-check", TAG);
const PLUGIN_ID = "vis-tractography";
const PLUGIN_DIR = process.env.DTI_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-tractography");
const PH = process.env.DTI_PHANTOM;
const P0 = Number(process.env.DTI_PORT_BASE ?? 28745);
const PORTS = { http: P0, scp: P0 + 1, vite: P0 + 2 };
const SKIP_SAVE = process.env.DTI_SKIP_SAVE === "1";

interface Truth {
  dims: [number, number, number];
  labels: number[];
  bvals: number[];
  iso: { md: number; fa: number };
  fiber: { md: number; fa: number; ad: number; rd: number };
  fiberIndex: number[];
  fiberDirLps: [number, number, number][];
  labelNames: Record<string, string>;
}

const angleDeg = (a: number[], b: number[]) =>
  (Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b)))) * 180) / Math.PI;

async function main(): Promise<number> {
  if (!PH || !fs.existsSync(path.join(PH, "dwi")) || !fs.existsSync(path.join(PH, "truth.json")) || !fs.existsSync(path.join(PLUGIN_DIR, "ui.js"))) {
    console.log("【未達】入力が足りません（DTI_PHANTOM / プラグインの ui.js）。合格ではありません。");
    return 2;
  }
  const truth = JSON.parse(fs.readFileSync(path.join(PH, "truth.json"), "utf8")) as Truth;
  const [nx, ny, nz] = truth.dims;
  const nVol = truth.bvals.length;
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, n), path.join(dst, n));
  console.log(`  プラグインの ui.js: ${fs.statSync(path.join(PLUGIN_DIR, "ui.js")).mtime.toISOString()}`);

  // 専用の userData で起動する。既定の userData は他の作業コピーの Electron と共有され、同時に動いていると
  // 開発者ツールのページが応答せず、起動の完了が返らないことがあった（2026-12-20）。
  const userData = path.join(DESKTOP_RUN_DATA_DIR, "electron-user-data");
  const driver = new DesktopDriver(PORTS, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [path.join(PH, "dwi")]);
    check(imp.failed === 0 && imp.imported === nVol * nz, `（前提）${nVol * nz} 枚を取り込めた`, imp);

    const base = `http://localhost:${driver.ports.http}`;
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[];
    const studyUid = studies[0].studyInstanceUid;
    type SeriesDto = { seriesInstanceUid: string; seriesDescription?: string; numberOfInstances?: number; seriesNumber?: number };
    const listSeries = async () => (await (await fetch(`${base}/api/studies/${studyUid}/series`)).json()) as SeriesDto[];
    const series = await listSeries();
    check(series.length === 1, "（前提）シリーズは 1 本（全ボリュームが 1 シリーズ）", series.map((s) => s.seriesDescription));
    const srcUid = series[0].seriesInstanceUid;

    const mainPage = driver.page;
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await mainPage.reload({ waitUntil: "domcontentloaded" });
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(mainPage, createStepRecorder());
    await mainPage.locator(`[data-testid="series-row-${srcUid}"]`).click();
    await mainPage.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await mainPage.waitForTimeout(1500);
    const viewer: Page = await driver.waitForNewPage(
      () => mainPage.getByTestId("viewer2d-toolbar-button").click(),
      (url) => url.includes("2dviewer"),
    );
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2500);
    await viewer.setViewportSize({ width: 1900, height: 1150 });
    await viewer.waitForTimeout(1000);
    viewer.on("console", (m) => { if (m.type() === "error") console.log(`  [viewer error] ${m.text().slice(0, 300)}`); });
    const hostCount = () => viewer.locator('[data-testid="viewer2d-canvas-host"]').count();
    const tiles0 = await hostCount();

    console.log("\n[1] プラグインを開き、既定のまま入力を足す");
    await viewer.getByTestId("viewer2d-menu-analysis").click();
    await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
    const win = viewer.locator(".graphy-plugin-window").last();
    const t = (id: string) => win.locator(`[data-testid="${id}"]`);
    await t("run").waitFor({ state: "visible", timeout: 15_000 });
    check(/診断機器ではありません/.test((await t("disclaimer").textContent()) ?? ""), "免責の文が出ている");
    check(await t("run").isDisabled(), "入力が無い間、計算ボタンは無効");
    await t("add-current").click();
    await viewer.waitForFunction((n) => document.querySelectorAll('.graphy-plugin-window [data-testid="input-row"]').length === n, nVol, { timeout: 120_000 });
    const sum = (await t("input-summary").textContent()) ?? "";
    console.log(`  入力の要約: ${sum}`);
    const mSum = /b0 (\d+) 本・方向つき (\d+) 本/.exec(sum);
    const nB0 = truth.bvals.filter((b) => b === 0).length;
    check(!!mSum && Number(mSum[1]) === nB0 && Number(mSum[2]) === nVol - nB0, `既定で b0 ${nB0} 本・方向つき ${nVol - nB0} 本が選ばれる`, sum);
    const kinds = await t("input-kind").allTextContents();
    console.log(`  先頭 3 本: ${JSON.stringify(kinds.slice(0, 3))}`);
    check(kinds.filter((k) => /^b = 0/.test(k)).length === nB0 && kinds.filter((k) => /^b = 1000 /.test(k)).length === nVol - nB0, "b 値と方向が DICOM の標準タグから読める", kinds.slice(0, 2));
    await viewer.waitForFunction(() => !(document.querySelector('.graphy-plugin-window [data-testid="run"]') as HTMLButtonElement).disabled, undefined, { timeout: 20_000 });

    console.log("\n[2] 計算（条件は既定のまま）");
    const t0 = Date.now();
    await t("run").click();
    await viewer.waitForFunction(() => !!document.querySelector('.graphy-plugin-window [data-testid="msg-ok"], .graphy-plugin-window [data-testid="msg-err"]'), undefined, { timeout: 300_000 });
    const status = (await t("status-box").innerText()) ?? "";
    console.log(`  status（${((Date.now() - t0) / 1000).toFixed(1)} 秒）: ${status.replace(/\n+/g, " / ")}`);
    check((await t("msg-err").count()) === 0, "🔴 計算が通る", status);
    const nIn = truth.labels.filter((l) => l > 0).length;
    const mCnt = /計算した画素 (\d+)、信号が雑音の床以下 (\d+)、解けない (\d+)/.exec(status);
    check(!!mCnt && Number(mCnt[1]) === nIn && Number(mCnt[2]) === truth.labels.length - nIn && Number(mCnt[3]) === 0,
      `🔴 計算した画素が物体の画素数 ${nIn}、床以下が外側の ${truth.labels.length - nIn}、解けない 0`, mCnt?.slice(1));
    await viewer.waitForTimeout(3000);
    check((await hostCount()) === tiles0 + 1, "一時タイルが 1 つ増える（FA・MD・AD・RD は C で切替）", { before: tiles0, after: await hostCount() });
    check(await t("dir-view").isVisible(), "方向色の画像が出る");
    await viewer.screenshot({ path: path.join(OUT_DIR, "1-computed.png") });

    console.log("\n[3] 画面で読んだ値を、束ごとの真値と突き合わせる（方向色の画像をクリック）");
    const setSlice = async (k: number) => {
      await viewer.evaluate((v) => {
        const s = document.querySelector('.graphy-plugin-window [data-testid="dir-slice"]') as HTMLInputElement;
        s.value = String(v);
        s.dispatchEvent(new Event("input"));
      }, k);
      await viewer.waitForTimeout(300);
    };
    const probeAt = async (i: number, j: number, k: number): Promise<string> => {
      await setSlice(k);
      const lines = t("dir-lines");
      await lines.scrollIntoViewIfNeeded();
      const box = (await lines.boundingBox())!;
      await lines.click({ position: { x: ((i + 0.5) / nx) * box.width, y: ((j + 0.5) / ny) * box.height } });
      return (await t("dir-probe").textContent()) ?? "";
    };
    const parse = (s: string) => {
      const m = /^\((\d+), (\d+), (\d+)\)\s+FA ([\d.]+)\s+MD ([\d.]+)\s+AD ([\d.]+)\s+RD ([\d.]+) .*主方向 LPS \((-?[\d.]+), (-?[\d.]+), (-?[\d.]+)\)$/.exec(s);
      return m ? { ijk: [Number(m[1]), Number(m[2]), Number(m[3]) - 1], fa: Number(m[4]), md: Number(m[5]) * 1e-3, ad: Number(m[6]) * 1e-3, rd: Number(m[7]) * 1e-3, e1: [Number(m[8]), Number(m[9]), Number(m[10])] } : null;
    };
    // 信号は 16 bit の整数に丸めてあるので、真値との差は丸めの分だけ（S0 = 20000 で相対 1e-4 未満）。許容は FA 0.002・拡散係数 0.5%・角度 0.5°。
    const dirOk: Record<number, boolean> = {};
    for (const label of [2, 3, 4]) {
      const own = truth.fiberIndex.map((v, n) => ({ v, n })).filter((x) => truth.labels[x.v] === label);
      let good = 0, dirGood = 0;
      const picks = [0.2, 0.5, 0.8].map((f) => own[Math.floor(own.length * f)]);
      for (const p of picks) {
        const i = p.v % nx, j = Math.floor(p.v / nx) % ny, k = Math.floor(p.v / (nx * ny));
        const text = await probeAt(i, j, k);
        const r = parse(text);
        const td = truth.fiberDirLps[p.n];
        const same = !!r && r.ijk[0] === i && r.ijk[1] === j && r.ijk[2] === k;
        const valOk = same && Math.abs(r!.fa - truth.fiber.fa) < 0.002 && Math.abs(r!.md - truth.fiber.md) < 0.005 * truth.fiber.md && Math.abs(r!.ad - truth.fiber.ad) < 0.005 * truth.fiber.ad && Math.abs(r!.rd - truth.fiber.rd) < 0.01 * truth.fiber.rd;
        const ang = r ? angleDeg(r.e1, td) : NaN;
        if (valOk) good++;
        if (same && ang < 0.5) dirGood++;
        console.log(`  ${truth.labelNames[String(label)]} (${i},${j},${k}): ${text} | 真値の向き (${td.map((x) => x.toFixed(4)).join(", ")}) 角度 ${ang.toFixed(2)}°`);
      }
      check(good === picks.length, `🔴 ${truth.labelNames[String(label)]}: 3 点の FA・MD・AD・RD が真値と一致`, good);
      dirOk[label] = dirGood === picks.length;
      check(dirOk[label], `🔴 ${truth.labelNames[String(label)]}: 3 点の主方向が真値と 0.5° 以内`, dirGood);
    }
    {
      const body = truth.labels.map((l, v) => ({ l, v })).filter((x) => x.l === 1);
      const p = body[Math.floor(body.length / 2)].v;
      const text = await probeAt(p % nx, Math.floor(p / nx) % ny, Math.floor(p / (nx * ny)));
      const r = parse(text);
      console.log(`  本体（等方）: ${text}`);
      check(!!r && r.fa < 0.002 && Math.abs(r.md - truth.iso.md) < 0.005 * truth.iso.md, "🔴 等方の本体は FA ≈ 0、MD が真値", r);
      const out = truth.labels.findIndex((l) => l === 0);
      const textOut = await probeAt(out % nx, Math.floor(out / nx) % ny, Math.floor(out / (nx * ny)));
      check(/計算していない画素/.test(textOut), "物体の外は「計算していない」（0 で埋めていない）", textOut);
    }
    // 束 B（斜め 45°）が最も多く写るスライスで撮る
    const perSlice = new Array(nz).fill(0);
    for (const v of truth.fiberIndex) if (truth.labels[v] === 3) perSlice[Math.floor(v / (nx * ny))]++;
    await setSlice(perSlice.indexOf(Math.max(...perSlice)));
    await t("dir-view").scrollIntoViewIfNeeded();
    await viewer.waitForTimeout(800);
    await viewer.screenshot({ path: path.join(OUT_DIR, "2-direction.png") });
    await t("dir-view").screenshot({ path: path.join(OUT_DIR, "2-direction-canvas.png") });

    if (SKIP_SAVE) {
      console.log("\n（DTI_SKIP_SAVE=1: 保存の検査は省いた）");
      return summary();
    }

    console.log("\n[4] FA・MD・AD・RD を 2 巡保存する（保存したファイルは別途 pydicom で検査する）");
    const saveAll = async (label: string) => {
      await t("save").scrollIntoViewIfNeeded();
      await t("save").click();
      let confirms = 0;
      for (let i = 0; i < 400; i++) {
        const text = (await t("status-box").innerText().catch(() => "")) ?? "";
        const idle = await t("progress").isHidden();
        if (idle && /保存しました|保存できません|キャンセル|保存しません/.test(text)) break;
        const btn = viewer.getByTestId("plugin-save-confirm-button");
        if (await btn.isVisible().catch(() => false)) {
          if (confirms === 0) await viewer.screenshot({ path: path.join(OUT_DIR, `3-save-confirm-${label}.png`) });
          await btn.click();
          confirms++;
        }
        await viewer.waitForTimeout(300);
      }
      const text = ((await t("status-box").innerText()) ?? "").replace(/\n+/g, " / ");
      console.log(`  ${label}: 確認 ${confirms} 回 / ${text}`);
      const m = /保存しました（FA (\d+) 枚、MD (\d+) 枚、AD (\d+) 枚、RD (\d+) 枚）/.exec(text);
      check(!!m && m.slice(1).every((x) => Number(x) === nz) && confirms === 4, `🔴 ${label}: 4 本を保存できた（各 ${nz} 枚、確認 4 回）`, text);
    };
    // 保存完了の直後は索引が追いついていないことがある。枚数が揃うまで待つ。
    const waitNew = async (exclude: Set<string>): Promise<SeriesDto[]> => {
      let last: SeriesDto[] = [];
      for (let i = 0; i < 60; i++) {
        last = (await listSeries()).filter((x) => !exclude.has(x.seriesInstanceUid));
        if (last.length === 4 && last.every((x) => x.numberOfInstances === nz)) break;
        await viewer.waitForTimeout(500);
      }
      return last;
    };
    const before = new Set((await listSeries()).map((x) => x.seriesInstanceUid));
    await saveAll("1 巡目");
    const round1 = await waitNew(before);
    check(round1.length === 4, "派生シリーズが 4 本増える（1 巡目）", round1.map((a) => `${a.seriesNumber} ${a.seriesDescription} ${a.numberOfInstances}`));
    const ids1 = new Set([...before, ...round1.map((x) => x.seriesInstanceUid)]);
    await saveAll("2 巡目");
    const round2 = await waitNew(ids1);
    check(round2.length === 4, "派生シリーズがさらに 4 本増える（2 巡目）", round2.map((a) => `${a.seriesNumber} ${a.seriesDescription} ${a.numberOfInstances}`));

    const SAVED = path.join(OUT_DIR, "saved");
    for (const [round, list] of [["r1", round1], ["r2", round2]] as const) {
      for (const a of list) {
        const dir = path.join(SAVED, round, (a.seriesDescription ?? a.seriesInstanceUid).replace(/[^\w.-]+/g, "_"));
        fs.mkdirSync(dir, { recursive: true });
        const sops = (await (await fetch(`${base}/api/studies/${studyUid}/series/${a.seriesInstanceUid}/instances`)).json()) as { sopInstanceUid: string }[];
        for (const [i, o] of sops.entries()) {
          const r = await fetch(`${base}/api/studies/${studyUid}/series/${a.seriesInstanceUid}/instances/${o.sopInstanceUid}/file`);
          fs.writeFileSync(path.join(dir, `${String(i + 1).padStart(2, "0")}.dcm`), Buffer.from(await r.arrayBuffer()));
        }
      }
    }
    console.log(`  保存ファイルの出力先: ${SAVED}`);

    console.log("\n[5] 保存した FA・MD を 2D ビューアで開いて、見え方を目で確かめる");
    await mainPage.reload({ waitUntil: "domcontentloaded" });
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(mainPage, createStepRecorder());
    await mainPage.waitForTimeout(1500);
    for (const key of ["FA", "MD"]) {
      const target = round1.find((x) => new RegExp(`DTI ${key} `).test(x.seriesDescription ?? ""));
      const row = target ? mainPage.locator(`[data-testid="series-row-${target.seriesInstanceUid}"]`) : null;
      if (row && (await row.count()) > 0) {
        await row.click();
        await mainPage.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
        await mainPage.waitForTimeout(2500);
        await mainPage.screenshot({ path: path.join(OUT_DIR, `4-saved-${key}.png`) });
      } else console.log(`  【未達】${key} の保存済みシリーズを一覧から開けなかった`);
    }
  } finally {
    await driver.stop().catch(() => undefined);
  }
  return summary();
}

main().then((n) => process.exit(n)).catch((e) => { console.error(e); process.exit(1); });
