/*
 * MR 再構成プラグイン（id `vis-mr-recon`）の「心電の記録で励起を選ぶ T1」を、実アプリ（Electron＋実 backend）で、画面を操作して確かめる。
 *
 * 実行:  cd automator && MR_RECON_PLUGIN_DIR=<プラグインの作業コピー（ui.js と backend/target/mr-recon.jar をビルド済み）> \
 *          MR_RECON_BART=<bart の実行ファイル> MR_RECON_PY=<numpy・pydicom の入った python> \
 *          GRAPHY_AUTOMATOR_HTTP_PORT=18830 GRAPHY_AUTOMATOR_SCP_PORT=18831 GRAPHY_AUTOMATOR_VITE_PORT=18833 \
 *          timeout 2400 npx tsx src/spike/mrReconCardiacCheck.ts
 *
 * 入力は、プラグインの tools/make_cardiac_phantom.py が作る合成データ（真値あり・患者情報なし）:
 * 管の 1 本が、収縮期（R 波から 350 ms）だけ別の位置に写る反転回復データと、模擬の心電の記録（R 波を 1 回取りこぼす）。
 * 1. 既定のまま（心電の記録を選ばない）: 窓の欄は出ず、今までどおり実行できる → 保管庫へ。
 * 2. 心電の記録を選ぶ: 窓は空のまま（既定値なし）で、入れるまで実行できない。R 波の数・取りこぼしが、真値から計算した値と合う。
 *    k 空間と大きさの合わないファイルは、理由を出す。開始 ≥ 終了は実行できない。
 * 3. 窓を入れる: 窓に入る励起の数が、記録を別に数えた値と合う → 実行 → 結果に同じ数と注意が出る → 保管庫へ。
 * 4. 保管庫の 2 枚を読み戻す: 動く管の T1 が、選んだ励起では真値の 5% 以内、全部の励起では外れる。
 * 5. 2D ビューアで開き、動く管の上の ROI の平均と単位を読む。
 * 6. 出所の記録に、窓・選んだ数・心電の記録の SHA-256 が残る。
 * 結果は 合格・失敗・未達 に分けて数える。画面の文の照合は、日本語・英語のどちらの表示でも通る形にしてある。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { dismissUpdateNoticeWhenShown, runBart } from "./mrReconBart.js";
import { roiInViewer } from "./mrReconViewerRoi.js";

const PLUGIN_ID = "vis-mr-recon";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mr-recon-cardiac");
const SRC_DIR = process.env.MR_RECON_PLUGIN_DIR ?? "";
const BART = process.env.MR_RECON_BART ?? "";
const PY = process.env.MR_RECON_PY ?? (process.platform === "win32" ? "python" : "python3");
const DICOM_TOOL = path.join(AUTOMATOR_ROOT, "scripts", "check-mr-recon-cardiac.py");
/** 拡張期の窓（R 波からの時間、ms）。合成データの収縮期は 350 ms まで。 */
const WINDOW = { start: 350, end: 790 };
const PATIENT_ID = "MRRECON-CARDIAC";
const { check, summary } = createChecker();

const tid = (page: Page, id: string) => page.getByTestId(id).last();
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });

function readCfl(base: string): { dims: number[]; data: Float32Array } {
  const dims = fs.readFileSync(`${base}.hdr`, "utf8").split("\n")[1].trim().split(/\s+/).map(Number);
  const buf = fs.readFileSync(`${base}.cfl`);
  return { dims, data: new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4) };
}

function installPlugin(): void {
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const name of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(SRC_DIR, name), path.join(dst, name));
  fs.copyFileSync(path.join(SRC_DIR, "backend", "target", "mr-recon.jar"), path.join(dst, "mr-recon.jar"));
}

/** 前回の実行で残った設定（BART の場所）と出所の記録を消す。 */
function removeLeftovers(): number {
  let removed = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > 5 || !fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (p.includes(PLUGIN_ID) && (e.name === "bart-path.txt" || (path.basename(dir) === "runs" && /\.(json|jsonl)$/.test(e.name)))) {
        fs.rmSync(p);
        removed++;
      }
    }
  };
  walk(DESKTOP_RUN_DATA_DIR, 0);
  return removed;
}

async function main(): Promise<number> {
  const maker = path.join(SRC_DIR, "tools", "make_cardiac_phantom.py");
  if (!SRC_DIR || !fs.existsSync(path.join(SRC_DIR, "ui.js")) || !fs.existsSync(path.join(SRC_DIR, "backend", "target", "mr-recon.jar")) || !fs.existsSync(maker)) {
    console.log("【未達】MR_RECON_PLUGIN_DIR に、ビルド済みのプラグイン（ui.js・backend/target/mr-recon.jar）と合成データを作るスクリプトがありません。");
    return 2;
  }
  if (!BART || !fs.existsSync(BART)) {
    console.log("【未達】MR_RECON_BART に bart の実行ファイルがありません。");
    return 2;
  }
  if (spawnSync(PY, ["-I", "-c", "import pydicom, numpy"]).status !== 0) {
    console.log(`【未達】pydicom / numpy が使えません（MR_RECON_PY=${PY}）。`);
    return 2;
  }
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "mr-recon-cardiac-"));
  const made = spawnSync(PY, ["-I", maker, BART, work], { encoding: "utf8" });
  if (made.status !== 0) {
    console.log(`【未達】合成データを作れません: ${made.stderr}`);
    return 2;
  }
  console.log(`合成データ: ${made.stdout.trim()}`);
  const truth = JSON.parse(fs.readFileSync(path.join(work, "truth.json"), "utf8")) as {
    spokes: number; reps: number; trMs: number; flipDeg: number; tdMs: number; ecgOffsetMs: number; t1S: number[]; move: number; ghost: number; rTrueMs: number[]; missedR: number;
  };
  const excitations = truth.spokes * truth.reps;
  // 期待値は、プラグインを通さずに求める。
  // 記録に残る R 波 = 真の R 波から取りこぼした 1 つを除き、撮像の間（最後の励起まで）にあるもの。最初の励起より前の R 波は 1 つだけ数える（記録はそこからの時間で始まる）。
  // 心電の時刻は、励起の時刻を ecgOffsetMs だけ遅らせて作ってある。
  const lastMs = truth.ecgOffsetMs + (excitations - 1) * truth.trMs;
  const seen = truth.rTrueMs.filter((_, i) => i !== truth.missedR).filter((t) => t <= lastMs);
  const expectedR = seen.filter((t) => t > truth.ecgOffsetMs).length + 1;
  // 窓に入る励起の数は、並びに関係なく、記録の値を数えれば決まる。
  const pmu = readCfl(path.join(work, "pmu"));
  let expectedSelected = 0;
  for (let i = 0; i < pmu.data.length; i += 2) if (pmu.data[i] >= WINDOW.start && pmu.data[i] <= WINDOW.end) expectedSelected++;
  check(pmu.data.length / 2 === excitations && expectedSelected > 100 && expectedSelected < excitations, `合成の心電の記録: 励起 ${excitations} 回のうち、窓 ${WINDOW.start}〜${WINDOW.end} ms に入るのは ${expectedSelected} 回（別に数えた値）。R 波 ${expectedR} 個`);
  // 動く管の中心（再構成の画像と同じ 64 画素のマスクの重心。BART の画像 [x, y]）。
  const size = pmu.dims[1] === 1 ? readCfl(path.join(work, "ksp")).dims[1] / 2 : 0;
  runBart(BART, work, ["phantom", "-T", "-b", "-x", String(size), "masks64"]);
  const masks = readCfl(path.join(work, "masks64"));
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (masks.data[2 * (x + size * (y + size * truth.move))] > 0.5) {
        sx += x;
        sy += y;
        n++;
      }
    }
  }
  const center: [number, number] = [sx / n, sy / n];
  check(n > 20, `動く管（管 ${truth.move}、T1 ${truth.t1S[truth.move] * 1000} ms）の中心 (${center[0].toFixed(1)}, ${center[1].toFixed(1)})、${n} 画素（画像 ${size} × ${size}）`);

  installPlugin();
  console.log(`前回の設定と記録の掃除: ${removeLeftovers()} 件`);

  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    const base = `http://localhost:${driver.ports.http}`;
    const listSeries = async (): Promise<{ study: string; series: string; desc: string }[]> => {
      const out: { study: string; series: string; desc: string }[] = [];
      const res = await fetch(`${base}/api/studies`);
      if (res.status !== 200) throw new Error(`/api/studies HTTP ${res.status}`);
      for (const s of (await res.json()) as { studyInstanceUid: string }[]) {
        const series = (await (await fetch(`${base}/api/studies/${s.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string; seriesDescription: string | null }[];
        for (const se of series) out.push({ study: s.studyInstanceUid, series: se.seriesInstanceUid, desc: se.seriesDescription ?? "" });
      }
      return out;
    };
    const pick = (file: string) =>
      driver.app.evaluate(({ dialog }, p) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog;
      }, file);
    const visible = (id: string) =>
      page.evaluate((testid) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`)).some((e) => e.offsetParent !== null), id);
    const runEnabled = (want: boolean) =>
      page.waitForFunction((w) => {
        const all = document.querySelectorAll<HTMLButtonElement>('[data-testid="run"]');
        return all.length > 0 && !all[all.length - 1].disabled === w;
      }, want, { timeout: 10_000 }).then(() => true, () => false);
    /** 結果を保管庫に入れて、増えたシリーズを返す。 */
    const importResult = async (): Promise<{ study: string; series: string; desc: string } | null> => {
      const before = await listSeries();
      await tid(page, "import").click();
      await page.getByTestId("plugin-nifti-consent").waitFor({ state: "visible", timeout: 30_000 });
      await page.getByTestId("plugin-nifti-consent-ok").click();
      await page.getByTestId("plugin-nifti-consent").waitFor({ state: "hidden", timeout: 60_000 });
      await page.waitForFunction(() => {
        const all = document.querySelectorAll('[data-testid="import-status"]');
        const el = all[all.length - 1];
        return !!el && /ok|err/.test(el.className);
      }, null, { timeout: 60_000 });
      const added = (await listSeries()).filter((s) => !before.some((b) => b.series === s.series));
      check(added.length === 1 && /T1/.test(added[0]?.desc ?? ""), `T1 マップのシリーズが 1 つ増える（${before.length} → ${before.length + added.length}。説明「${added[0]?.desc ?? ""}」）`, (await tid(page, "import-status").innerText()).trim());
      return added[0] ?? null;
    };
    const saveDicom = async (s: { study: string; series: string }, name: string): Promise<string> => {
      const inst = (await (await fetch(`${base}/api/studies/${s.study}/series/${s.series}/instances`)).json()) as { sopInstanceUid: string }[];
      const res = await fetch(`${base}/api/studies/${s.study}/series/${s.series}/instances/${inst[0].sopInstanceUid}/file`);
      check(res.status === 200, `${name}: DICOM を取り出せた（HTTP ${res.status}）`);
      const file = path.join(OUT_DIR, name);
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      return file;
    };

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await dismissUpdateNoticeWhenShown(page);
    await page.getByTestId("mainscreen-menu-plugins").click();
    await page.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
    await tid(page, "bart-bar").waitFor({ state: "visible", timeout: 30_000 });
    await tid(page, "bart-problem").waitFor({ state: "visible", timeout: 30_000 });
    await pick(BART);
    await tid(page, "bart-choose").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="bart-status"]');
      return /v\d/.test(all[all.length - 1]?.textContent ?? "");
    }, null, { timeout: 30_000 });

    console.log("\n[1] 既定のまま（心電の記録を選ばない）→ 全部の励起で T1 → 保管庫へ");
    await pick(path.join(work, "ksp.hdr"));
    await tid(page, "ksp-choose").click();
    await page.waitForFunction((sp) => {
      const all = document.querySelectorAll('[data-testid="ksp-info"]');
      return new RegExp(String(sp)).test(all[all.length - 1]?.textContent ?? "");
    }, truth.spokes, { timeout: 20_000 });
    await tid(page, "method").selectOption("t1");
    await tid(page, "traj-raga").check();
    await tid(page, "traj-tiny").fill("1");
    await tid(page, "fov").fill("256");
    await tid(page, "slice").fill("6");
    await tid(page, "patient-id").fill(PATIENT_ID);
    await tid(page, "t1-tr").fill(String(truth.trMs));
    await tid(page, "t1-flip").fill(String(truth.flipDeg));
    await tid(page, "t1-td").fill(String(truth.tdMs));
    check(await visible("t1-ecg-choose"), "T1 の欄に「心電の記録」を選ぶボタンがある");
    check(!(await visible("t1-ecg-window")) && !(await visible("t1-ecg-note")), "心電の記録を選ばない間は、窓の欄と注意は出ない");
    check(await runEnabled(true), "心電の記録を選ばなくても実行できる（今までどおり）");
    await shot(page, "01-default");
    await tid(page, "run").click();
    await tid(page, "map-t1").waitFor({ state: "visible", timeout: 900_000 });
    check(!(await visible("result-ecg")), "全部の励起の結果には、心電の行が出ない");
    await shot(page, "02-all-result");
    const allSeries = await importResult();

    console.log("\n[2] 心電の記録を選ぶ → 心拍の読み取り、窓は空のまま、入れるまで実行できない");
    await pick(path.join(work, "pmu.hdr"));
    await tid(page, "t1-ecg-choose").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="t1-ecg-name"]');
      return /pmu/.test(all[all.length - 1]?.textContent ?? "");
    }, null, { timeout: 20_000 });
    check(await visible("t1-ecg-window"), "心電の記録を選ぶと、窓の欄が出る");
    check((await tid(page, "t1-ecg-start").inputValue()) === "" && (await tid(page, "t1-ecg-end").inputValue()) === "", "窓の開始・終了は空のまま（既定値を置かない）");
    check(await runEnabled(false), "窓を入れるまで実行できない");
    const missing = (await tid(page, "missing").innerText()).trim();
    check(/心電|ECG/.test(missing), "足りない入力として、心電の窓が名指しで出る", missing.slice(0, 200));
    await page.waitForFunction(() => {
      const all = document.querySelectorAll<HTMLElement>('[data-testid="t1-ecg-info"]');
      const e = all[all.length - 1];
      return !!e && !e.hidden && /\d/.test(e.textContent ?? "") && !/…|\.\.\./.test(e.textContent ?? "");
    }, null, { timeout: 120_000 });
    const beats = (await tid(page, "t1-ecg-info").innerText()).trim();
    const beatNumbers = (beats.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
    console.log(`    ${beats}`);
    // 文の最初の数が R 波の数。
    check(beatNumbers[0] === expectedR, `R 波の数が、真値から計算した ${expectedR} 個と合う（表示 ${beatNumbers[0]}）`, beats);
    const inv = -truth.rTrueMs[0];
    const sinceR = Number((beats.match(/(\d+(?:\.\d+)?)\s*ms (?:後|after)/) ?? ["", "NaN"])[1]);
    check(Math.abs(sinceR - (inv + truth.ecgOffsetMs)) <= 3, `最初の励起が R 波の何 ms 後かが、真値 ${(inv + truth.ecgOffsetMs).toFixed(1)} ms と 3 ms 以内で合う`, beats);
    check(await visible("t1-ecg-missed"), "R 波の取りこぼしの注記が出る");
    const missedText = (await tid(page, "t1-ecg-missed").innerText()).trim();
    check(Number((missedText.match(/(\d+)\s*(?:回|interval)/) ?? ["", "NaN"])[1]) === 1, `取りこぼしは 1 回（合成データで 1 回外してある）: ${missedText}`);
    check(!(await visible("t1-ecg-count")), "窓を入れる前は、窓に入る励起の数は出ない");
    check(await visible("t1-ecg-note"), "「絶対値は窓の取り方で変わる。参考値」の注意が出る", (await tid(page, "t1-ecg-note").innerText()).trim());
    await shot(page, "03-ecg-chosen");

    console.log("\n[2b] 負例: k 空間と合わないファイル、開始 ≥ 終了");
    await pick(path.join(work, "ksp.hdr"));
    await tid(page, "t1-ecg-choose").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll<HTMLElement>('[data-testid="t1-ecg-error"]');
      const e = all[all.length - 1];
      return !!e && !e.hidden;
    }, null, { timeout: 120_000 }).catch(() => undefined);
    check(await visible("t1-ecg-error"), "心電の記録でないファイル（k 空間）を選ぶと、理由が出る", (await tid(page, "t1-ecg-error").innerText().catch(() => "")).trim());
    check(!(await visible("t1-ecg-info")), "合わないファイルのときは、心拍の表示は出ない");
    await shot(page, "04-ecg-wrong-file");
    await pick(path.join(work, "pmu.hdr"));
    await tid(page, "t1-ecg-choose").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll<HTMLElement>('[data-testid="t1-ecg-info"]');
      const e = all[all.length - 1];
      return !!e && !e.hidden && /\d/.test(e.textContent ?? "");
    }, null, { timeout: 120_000 });
    check(!(await visible("t1-ecg-error")), "正しい記録を選び直すと、理由の表示は消える");
    await tid(page, "t1-ecg-start").fill(String(WINDOW.end));
    await tid(page, "t1-ecg-end").fill(String(WINDOW.start));
    await tid(page, "t1-ecg-end").press("Tab");
    check(await runEnabled(false), `開始 ${WINDOW.end} ≥ 終了 ${WINDOW.start} では実行できない`);

    console.log("\n[3] 窓を入れる → 窓に入る励起の数 → 実行 → 保管庫へ");
    await tid(page, "t1-ecg-start").fill(String(WINDOW.start));
    await tid(page, "t1-ecg-end").fill(String(WINDOW.end));
    await tid(page, "t1-ecg-end").press("Tab");
    await page.waitForFunction(() => {
      const all = document.querySelectorAll<HTMLElement>('[data-testid="t1-ecg-count"]');
      const e = all[all.length - 1];
      return !!e && !e.hidden;
    }, null, { timeout: 120_000 });
    const countText = (await tid(page, "t1-ecg-count").innerText()).trim();
    const countPair = countText.match(/(\d+)\s*(?:\/|of)\s*(\d+)/);
    console.log(`    ${countText}`);
    check(!!countPair && Number(countPair[1]) === expectedSelected && Number(countPair[2]) === excitations, `窓に入る励起の数が、別に数えた ${expectedSelected} / ${excitations} と合う`, countText);
    check(await runEnabled(true), "正しい窓を入れると実行できる");
    // 負例: この窓は反転（最初の励起）を含むので、「反転直後の励起を使わない」注記は出ない。
    check(!(await visible("t1-ecg-skip")), `負例: 窓 ${WINDOW.start}〜${WINDOW.end} ms は反転の時点を含むので、反転直後の励起を使わない注記は出ない`);
    await shot(page, "05-ecg-window");
    await tid(page, "run").click();
    await tid(page, "result-ecg").waitFor({ state: "visible", timeout: 900_000 });
    await tid(page, "map-t1").waitFor({ state: "visible", timeout: 60_000 });
    const resultEcg = (await tid(page, "result-ecg").innerText()).trim();
    const resultPair = resultEcg.match(/(\d+)\s*(?:\/|of)\s*(\d+)/);
    check(!!resultPair && Number(resultPair[1]) === expectedSelected && Number(resultPair[2]) === excitations, `結果に、使った励起の数（${expectedSelected} / ${excitations}）と窓が出る`, resultEcg);
    check(resultEcg.includes(String(WINDOW.start)) && resultEcg.includes(String(WINDOW.end)), "結果に、窓の開始と終了が出る", resultEcg);
    check(await visible("result-ecg-note"), "結果にも「参考値」の注意が出る");
    check(!(await visible("result-ecg-skip")), "負例: 結果にも、反転直後の励起を使わない注記は出ない");
    const drawnPixels = await page.evaluate(() => {
      const all = document.querySelectorAll('canvas[data-testid="map-t1"]');
      const c = all[all.length - 1] as HTMLCanvasElement | undefined;
      if (!c) return -1;
      const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      const seenColors = new Set<number>();
      for (let i = 0; i < d.length; i += 4) seenColors.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
      return seenColors.size;
    });
    check(drawnPixels > 20, `T1 マップが描かれている（色の種類 ${drawnPixels}）`);
    await tid(page, "result-ecg").scrollIntoViewIfNeeded();
    await shot(page, "06-gated-result");
    const gatedSeries = await importResult();

    check(/^T1 map/.test(allSeries?.desc ?? "") && !/ECG|reference/.test(allSeries?.desc ?? ""), "全部の励起のシリーズの説明は今までどおり", allSeries?.desc);
    check(new RegExp(`^T1 ECG ${WINDOW.start}-${WINDOW.end} ms, first \\+\\d+ ms, reference`).test(gatedSeries?.desc ?? "") && (gatedSeries?.desc ?? "").length <= 64, "選んだ励起のシリーズの説明に、窓・最初に使う励起の時刻・参考値（reference）が入る（64 文字以内）", gatedSeries?.desc);

    console.log("\n[4] 保管庫の 2 枚を読み戻して、真値と比べる（選んだ励起は 5% 以内、全部の励起は外れる）");
    if (allSeries && gatedSeries) {
      const fileAll = await saveDicom(allSeries, "saved-t1-all.dcm");
      const fileGated = await saveDicom(gatedSeries, "saved-t1-gated.dcm");
      const r = spawnSync(PY, ["-I", DICOM_TOOL, fileAll, fileGated, path.join(work, "masks64"), String(truth.move), String(truth.ghost)], { encoding: "utf8" });
      console.log(`${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter(Boolean).map((l) => `    ${l}`).join("\n"));
      check(r.status === 0, "読み戻し: 動く管の T1 は、選んだ励起で真値の 5% 以内、全部の励起で 5% より外れる");
    } else {
      check(false, "保管庫に 2 枚そろっていないので、読み戻しを通していない");
    }

    console.log("\n[4b] 反転直後の励起を使わない窓 → 入力の窓と結果に注記");
    // 期待値は合成データの作り方から求める: 励起 k の心電の時刻は ecgOffsetMs + k × TR。直前の（記録に残る）R 波からの経過が窓に入る最初の k。
    const SKIP_WINDOW = { start: 0, end: 340 };
    let expectedSkip = -1;
    for (let k = 0; k < excitations && expectedSkip < 0; k++) {
      const tMs = truth.ecgOffsetMs + k * truth.trMs;
      const lastR = Math.max(...truth.rTrueMs.filter((_, i) => i !== truth.missedR).filter((r) => r <= tMs));
      if (tMs - lastR >= SKIP_WINDOW.start && tMs - lastR <= SKIP_WINDOW.end) expectedSkip = k;
    }
    const expectedFirstMs = truth.tdMs + expectedSkip * truth.trMs;
    check(expectedSkip >= 1, `（前提）窓 ${SKIP_WINDOW.start}〜${SKIP_WINDOW.end} ms では、反転直後の励起 ${expectedSkip} 回を使わない（真値から計算。反転から ${expectedFirstMs.toFixed(0)} ms）`);
    await tid(page, "t1-ecg-start").fill(String(SKIP_WINDOW.start));
    await tid(page, "t1-ecg-end").fill(String(SKIP_WINDOW.end));
    await tid(page, "t1-ecg-end").press("Tab");
    await page.waitForFunction(() => {
      const all = document.querySelectorAll<HTMLElement>('[data-testid="t1-ecg-skip"]');
      const e = all[all.length - 1];
      return !!e && !e.hidden;
    }, null, { timeout: 120_000 }).catch(() => undefined);
    const skipText = (await visible("t1-ecg-skip")) ? (await tid(page, "t1-ecg-skip").innerText()).trim() : "";
    console.log(`    ${skipText}`);
    // 文の中の「励起 N 回」「N ms まで」の位置の数を取り出して比べる。
    const skipN = Number((skipText.match(/(?:励起|first)\s*(\d+)\s*(?:回|excitations)/) ?? ["", "NaN"])[1]);
    const skipMs = Number((skipText.match(/(\d+)\s*ms\s*(?:まで|after)/) ?? ["", "NaN"])[1]);
    check(skipN === expectedSkip, `正例: 入力の窓に注記が出て、使わない励起の数が ${expectedSkip} 回（表示 ${skipN}）`, skipText);
    check(Math.abs(skipMs - expectedFirstMs) <= 1, `正例: 反転から最初に使う励起までの時間が ${expectedFirstMs.toFixed(0)} ms（表示 ${skipMs}）`, skipText);
    check(/長く/.test(skipText) && /短く/.test(skipText) || /longer/.test(skipText) && /shorter/.test(skipText), "注記は、実測（長く出る）と合成データ（短く出る）の両方の向きを書いている");
    await tid(page, "t1-ecg-skip").scrollIntoViewIfNeeded().catch(() => undefined);
    await shot(page, "08-ecg-skip-form");
    await tid(page, "run").click();
    await tid(page, "result-ecg-skip").waitFor({ state: "visible", timeout: 900_000 }).catch(() => undefined);
    const skipResult = (await visible("result-ecg-skip")) ? (await tid(page, "result-ecg-skip").innerText()).trim() : "";
    const resN = Number((skipResult.match(/(?:励起|first)\s*(\d+)\s*(?:回|excitations)/) ?? ["", "NaN"])[1]);
    check(resN === expectedSkip, `正例: 結果にも同じ注記が出る（使わない励起 ${expectedSkip} 回。表示 ${resN}）`, skipResult);
    await tid(page, "result-ecg-skip").scrollIntoViewIfNeeded().catch(() => undefined);
    await shot(page, "09-ecg-skip-result");

    console.log("\n[5] 選んだ励起の T1 マップを 2D ビューアで開き、動く管の上の ROI で値と単位を読む");
    await page.evaluate(() => {
      document.querySelectorAll<HTMLButtonElement>(".graphy-plugin-window__close").forEach((b) => b.click());
    });
    await page.waitForFunction(() => document.querySelectorAll(".graphy-plugin-window").length === 0, null, { timeout: 10_000 });
    const t1Ms = truth.t1S[truth.move] * 1000;
    if (gatedSeries) {
      await roiInViewer({ driver, page, base, outDir: OUT_DIR, check }, {
        name: "T1（心電の窓）", desc: /T1/, seriesUid: gatedSeries.series, size, truth: t1Ms, tol: t1Ms * 0.05, unit: "ms", shot: "07-viewer2d-gated", center, tube: `動く管（管 ${truth.move}）`,
      });
    }

    console.log("\n[6] 出所の記録（窓・選んだ数・心電の記録の SHA-256）");
    const records: { file: string; rec: { method?: string; ecg?: { startMs?: number; endMs?: number; selected?: number; excitations?: number; missedBeats?: number; file?: { cflSha256?: string } } } }[] = [];
    const walk = (dir: string, depth: number): void => {
      if (depth > 6) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, depth + 1);
        else if (path.basename(dir) === "runs" && /^[0-9a-f-]{36}\.json$/.test(e.name) && full.includes(PLUGIN_ID)) records.push({ file: full, rec: JSON.parse(fs.readFileSync(full, "utf8")) });
      }
    };
    walk(DESKTOP_RUN_DATA_DIR, 0);
    // [4b] で、別の窓（反転直後の励起を使わない窓）でも 1 回実行している。ここで見るのは、保管庫に入れた窓の実行。
    const withEcg = records.filter((r) => r.rec.ecg && r.rec.ecg.startMs === WINDOW.start);
    const without = records.filter((r) => r.rec.method === "t1" && !r.rec.ecg);
    check(withEcg.length === 1 && without.length === 1, `出所の記録: 心電つき ${withEcg.length} 件、心電なしの T1 ${without.length} 件（全 ${records.length} 件）`);
    const e = withEcg[0]?.rec.ecg;
    check(e?.startMs === WINDOW.start && e?.endMs === WINDOW.end && e?.selected === expectedSelected && e?.excitations === excitations && e?.missedBeats === 1, "記録に、窓・選んだ数・励起の数・取りこぼしの数が残る", e);
    const sha = createHash("sha256").update(fs.readFileSync(path.join(work, "pmu.cfl"))).digest("hex");
    check(e?.file?.cflSha256 === sha, "心電の記録の SHA-256 が、入力のファイルを別に計算した値と一致する", e?.file);
    if (gatedSeries && withEcg[0]) {
      const log = withEcg[0].file.replace(/\.json$/, ".imports.jsonl");
      check(fs.existsSync(log) && fs.readFileSync(log, "utf8").includes(gatedSeries.series), "保管庫に入れたシリーズの UID が、その実行の取り込みの一覧にある");
    }

    console.log(`\n出力: ${OUT_DIR}`);
    return summary();
  } finally {
    await driver.stop().catch(() => undefined);
    fs.rmSync(path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID), { recursive: true, force: true });
    fs.rmSync(path.join(os.tmpdir(), "graphy-plugin-nifti", PLUGIN_ID), { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(2); });
