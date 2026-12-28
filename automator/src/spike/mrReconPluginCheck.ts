/*
 * MR 再構成プラグイン（id `vis-mr-recon`。外部コマンド BART を起動して k 空間を再構成し、NIfTI 経由で保管庫へ入れる）を、
 * 実アプリ（Electron＋実 backend）で、画面を操作して確かめる。
 *
 * 実行:  cd automator && MR_RECON_PLUGIN_DIR=<プラグインの作業コピー（ui.js と backend/target/mr-recon.jar をビルド済み）> \
 *          MR_RECON_BART=<bart の実行ファイル> GRAPHY_AUTOMATOR_HTTP_PORT=18830 GRAPHY_AUTOMATOR_SCP_PORT=18831 \
 *          GRAPHY_AUTOMATOR_VITE_PORT=18833 timeout 1500 npx tsx src/spike/mrReconPluginCheck.ts
 *
 * 1. BART が見つからない状態で開く → 実行できない。「場所を選ぶ」で指定すると、アプリを再起動せずに使える。
 * 2. 合成の k 空間（放射状）を選び、既定のまま（軌跡はファイル）入力を埋めて実行 → 結果 → 保管庫へ（本体の確認画面）→ シリーズが増える。
 *    確認で「やめる」と増えない。
 * 3. 多エコーの合成データで R2*・B0（値なしの画素を含む 2 シリーズ）を作って保管庫へ入れる。
 * 4. 実行中に中止すると結果が出ず、もう一度実行できる。
 * 5. シーケンスの窓・撮像シミュレーションの窓を開いて既定のまま実行する。
 * 結果は 合格・失敗・未達 に分けて数える。入力は BART の数値ファントム（患者情報を含まない）。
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
import { runBart } from "./mrReconBart.js";

const PLUGIN_ID = "vis-mr-recon";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mr-recon");
const SRC_DIR = process.env.MR_RECON_PLUGIN_DIR ?? "";
const BART = process.env.MR_RECON_BART ?? "";
const PY = process.env.MR_RECON_PY ?? (process.platform === "win32" ? "python" : "python3");
/** 公開の実測データ（放射状 FLASH の k 空間）を置いたフォルダ。無ければ、その段は未達。 */
const PUBLIC_DATA = process.env.MR_RECON_PUBLIC_DATA ?? "";
const DICOM_TOOL = path.join(AUTOMATOR_ROOT, "scripts", "check-mr-recon-dicom.py");
const { check, summary } = createChecker();

function bart(cwd: string, ...args: string[]): void {
  runBart(BART, cwd, args);
}

/** 複素 float32 の .hdr/.cfl を書く（次元は 16 個）。 */
function writeCfl(base: string, dims: number[], reIm: Float32Array): void {
  const d = [...dims, ...Array(16 - dims.length).fill(1)];
  fs.writeFileSync(`${base}.hdr`, `# Dimensions\n${d.join(" ")}\n`);
  fs.writeFileSync(`${base}.cfl`, Buffer.from(reIm.buffer, reIm.byteOffset, reIm.byteLength));
}

/** 単一エコー（64 点 × 65 スポーク × 4 コイル）と、管ごとに R2*・B0 が違う多エコー（192 点 × 45 スポーク × 7 エコー）を作る。 */
function makeData(dir: string): void {
  bart(dir, "traj", "-r", "-x", "128", "-y", "65", "trj");
  bart(dir, "phantom", "-k", "-s", "4", "-t", "trj", "ksp");
  // 有理近似の黄金角・tiny 黄金角の番号 3・29 スポーク（番号 1 では作れない本数）。プラグインに同じ軌跡を作らせる。
  bart(dir, "seq", "--raga", "--tiny", "3", "--BR", "32", "-r", "29", "-t", "29", "ragasamp", "ragagrad", "ragamom", "raga.seq");
  bart(dir, "extract", "0", "0", "3", "ragasamp", "ragatrj");
  bart(dir, "phantom", "-k", "-s", "4", "-t", "ragatrj", "ragaksp");
  const echoes = 7;
  bart(dir, "traj", "-x", "192", "-y", "45", "-r", "-D", "-E", "-e", String(echoes), "metrj");
  bart(dir, "phantom", "-T", "-b", "-s", "4", "-k", "-t", "metrj", "basis");
  const r2s = [30, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  const b0 = [0, -20, -15, -10, -5, 0, 5, 10, 15, 20, 8];
  const sig = new Float32Array(echoes * 11 * 2);
  for (let k = 0; k < 11; k++) {
    for (let e = 0; e < echoes; e++) {
      const te = (1.6 + 2.0 * e) * 1e-3;
      const mag = Math.exp(-r2s[k] * te);
      const ph = 2 * Math.PI * b0[k] * te;
      sig[2 * (e + echoes * k)] = mag * Math.cos(ph);
      sig[2 * (e + echoes * k) + 1] = mag * Math.sin(ph);
    }
  }
  writeCfl(path.join(dir, "sig"), [1, 1, 1, 1, 1, echoes, 11], sig);
  bart(dir, "fmac", "-s", "64", "basis", "sig", "meksp");
  bart(dir, "phantom", "-T", "-b", "-x", "192", "masks");
}

function readCfl(base: string): Float32Array {
  const b = fs.readFileSync(`${base}.cfl`);
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
}

/**
 * 反転回復・放射状 FLASH（有理近似の黄金角、233 スポーク × 4 回 = 932 回の励起、TR 3.4 ms、フリップ角 6°）の合成データ。
 * 管ごとに T1 が違う。k 空間は装置の保存の並び（角度順 × 繰り返し）で作り、撮像の順への並べ替えはプラグインに任せる。
 */
function makeT1Data(dir: string): void {
  const sp = 233;
  const reps = 4;
  const ro = 256;
  const n = sp * reps;
  bart(dir, "seq", "--raga", "--BR", "128", "--TR", "3.4e-3", "-r", String(sp), "-t", String(n), "t1samp", "t1grad", "t1mom", "t1.seq");
  bart(dir, "extract", "0", "0", "3", "t1samp", "t1trj");
  bart(dir, "phantom", "-T", "-b", "-s", "4", "-k", "-t", "t1trj", "t1basis");
  const samp = readCfl(path.join(dir, "t1samp"));
  // 励起ごとの時刻（成分 3・読み出し点 0）から、撮像の順番（0 始まり）を決める。
  const times = Array.from({ length: n }, (_, idx) => samp[2 * (3 + 5 * ro * idx)]);
  const rank = new Int32Array(n);
  times.map((t, idx) => [t, idx]).sort((a, b) => a[0] - b[0]).forEach(([, idx], i) => (rank[idx] = i));
  const t1s = [1.0, 0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 1.6, 1.8, 2.0, 3.0];
  const sig = new Float32Array(sp * 11 * reps * 2);
  t1s.forEach((t1, k) => {
    bart(dir, "signal", "-F", "-I", "-n", String(n), "-r", "0.0034", "-f", "6", "-1", `${t1}:${t1}:1`, "-3", "1:1:1", `t1sig${k}`);
    const s = readCfl(path.join(dir, `t1sig${k}`));
    for (let r = 0; r < reps; r++) {
      for (let j = 0; j < sp; j++) {
        const i = rank[j + sp * r];
        sig[2 * (j + sp * (k + 11 * r))] = s[2 * i];
        sig[2 * (j + sp * (k + 11 * r)) + 1] = s[2 * i + 1];
      }
    }
  });
  writeCfl(path.join(dir, "t1sig"), [1, 1, sp, 1, 1, 1, 11, 1, 1, 1, reps], sig);
  bart(dir, "fmac", "-s", "64", "t1basis", "t1sig", "t1ksp");
  bart(dir, "phantom", "-T", "-b", "-x", "128", "t1masks");
}

function installPlugin(): void {
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const name of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(SRC_DIR, name), path.join(dst, name));
  fs.copyFileSync(path.join(SRC_DIR, "backend", "target", "mr-recon.jar"), path.join(dst, "mr-recon.jar"));
}

/** 前回の実行で残った設定（BART の場所）を消す。残っていると「見つからない」の検査が空振りする。 */
function removeLeftoverSettings(): number {
  let removed = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > 4 || !fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name === "bart-path.txt" && p.includes(PLUGIN_ID)) {
        fs.rmSync(p);
        removed++;
      }
    }
  };
  walk(DESKTOP_RUN_DATA_DIR, 0);
  return removed;
}

const tid = (page: Page, id: string) => page.getByTestId(id).last();
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });

async function main(): Promise<number> {
  if (!SRC_DIR || !fs.existsSync(path.join(SRC_DIR, "ui.js")) || !fs.existsSync(path.join(SRC_DIR, "backend", "target", "mr-recon.jar"))) {
    console.log("【未達】MR_RECON_PLUGIN_DIR に、ビルド済みのプラグイン（ui.js と backend/target/mr-recon.jar）がありません。");
    return 2;
  }
  if (!BART || !fs.existsSync(BART)) {
    console.log("【未達】MR_RECON_BART に bart の実行ファイルがありません。");
    return 2;
  }
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "mr-recon-check-"));
  makeData(work);
  installPlugin();
  console.log(`前回の設定の掃除: ${removeLeftoverSettings()} 件`);

  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    const base = `http://localhost:${driver.ports.http}`;
    const countSeries = async (): Promise<number> => {
      const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid?: string; studyUid?: string }[];
      let n = 0;
      for (const s of studies) {
        const uid = s.studyInstanceUid ?? s.studyUid;
        const series = (await (await fetch(`${base}/api/studies/${uid}/series`)).json()) as unknown[];
        n += series.length;
      }
      return n;
    };
    const pick = (file: string) =>
      driver.app.evaluate(({ dialog }, p) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog;
      }, file);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("mainscreen-menu-plugins").click();
    await page.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
    await tid(page, "bart-bar").waitFor({ state: "visible", timeout: 30_000 });

    console.log("\n[1] BART が見つからない状態 → 場所を選ぶ → 再起動なしで使える");
    await tid(page, "bart-problem").waitFor({ state: "visible", timeout: 30_000 });
    const problem = (await tid(page, "bart-problem").innerText()).trim();
    check(problem.length > 0, "BART が見つからないことと、探した場所が出る", problem.slice(0, 200));
    check(await tid(page, "run").isDisabled(), "見つからない間は実行できない");
    await shot(page, "01-no-bart");
    await pick(BART);
    await tid(page, "bart-choose").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="bart-status"]');
      return /v\d+\.\d+/.test(all[all.length - 1]?.textContent ?? "");
    }, null, { timeout: 30_000 });
    const status = (await tid(page, "bart-status").innerText()).trim();
    check(/v1\.\d+/.test(status), "場所を選ぶと、版が表示されて使える状態になる（再起動なし）", status);

    console.log("\n[2] 既定のまま: k 空間と軌跡を選び、入力を埋めて実行 → 保管庫へ");
    check(await tid(page, "run").isDisabled(), "入力が足りない間は実行できない");
    const missing0 = (await tid(page, "missing").innerText()).trim();
    check(missing0.length > 0, "足りない入力が名指しで出る", missing0.slice(0, 200));
    await pick(path.join(work, "ksp.hdr"));
    await tid(page, "ksp-choose").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="ksp-info"]');
      return /65/.test(all[all.length - 1]?.textContent ?? "");
    }, null, { timeout: 20_000 });
    check(true, "k 空間を選ぶと次元（スポーク 65）が出る", (await tid(page, "ksp-info").innerText()).trim());
    await pick(path.join(work, "trj.hdr"));
    await tid(page, "traj-choose").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="traj-info"]');
      return /65/.test(all[all.length - 1]?.textContent ?? "");
    }, null, { timeout: 20_000 });
    await tid(page, "fov").fill("220");
    await tid(page, "slice").fill("5");
    await tid(page, "patient-id").fill("MRRECON-CHECK");
    await page.waitForFunction(() => {
      const all = document.querySelectorAll<HTMLButtonElement>('[data-testid="run"]');
      return all.length > 0 && !all[all.length - 1].disabled;
    }, null, { timeout: 10_000 });
    await shot(page, "02-ready");
    await tid(page, "run").click();
    await tid(page, "result-info").waitFor({ state: "visible", timeout: 180_000 });
    const info = (await tid(page, "result-info").innerText()).trim();
    check(/128 × 128/.test(info), "再構成が終わり、画像の大きさ（128 × 128）と画素の大きさが出る", info);
    check(/1\.719 mm/.test(info), "画素の大きさは 撮像視野 220 mm ÷ 128 画素 = 1.719 mm", info);
    const lit = await page.evaluate(() => {
      const all = document.querySelectorAll('canvas[data-testid="map-magnitude"]');
      const c = all[all.length - 1] as HTMLCanvasElement | undefined;
      if (!c) return -1;
      const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 60) n++;
      return n / (d.length / 4);
    });
    check(lit > 0.03 && lit < 0.9, `プレビューに画像が描かれている（明るい画素の割合 ${lit.toFixed(3)}）`);
    await shot(page, "03-result");

    const before = await countSeries();
    await tid(page, "import").click();
    await page.getByTestId("plugin-nifti-consent").waitFor({ state: "visible", timeout: 20_000 });
    await shot(page, "04-consent");
    await page.getByTestId("plugin-nifti-consent-cancel").click();
    await page.waitForTimeout(1500);
    check((await countSeries()) === before, `本体の確認で「やめる」と、シリーズは増えない（${before}）`);
    await tid(page, "import").click();
    await page.getByTestId("plugin-nifti-consent").waitFor({ state: "visible", timeout: 20_000 });
    await page.getByTestId("plugin-nifti-consent-ok").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="import-status"]');
      const el = all[all.length - 1];
      return !!el && /ok/.test(el.className);
    }, null, { timeout: 60_000 });
    const after = await countSeries();
    check(after === before + 1, `「取り込む」でシリーズが 1 つ増える（${before} → ${after}）`, (await tid(page, "import-status").innerText()).trim());
    await shot(page, "05-imported");

    console.log("\n[2a] 保管庫に入った画像を取り出し、同じ入力を BART 単体で再構成した絶対値と全画素で比べる");
    if (spawnSync(PY, ["-I", "-c", "import pydicom, numpy"]).status !== 0) {
      check(false, `【未達】pydicom / numpy が使えません（MR_RECON_PY=${PY}）。読み戻しは確かめていません`);
    } else {
      bart(work, "nlinv", "-t", "trj", "ksp", "nlinvref", "nlinvsens");
      const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[];
      const hits: { study: string; series: string }[] = [];
      for (const st of studies) {
        const series = (await (await fetch(`${base}/api/studies/${st.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string; seriesDescription: string | null }[];
        for (const se of series) if (/NLINV/.test(se.seriesDescription ?? "")) hits.push({ study: st.studyInstanceUid, series: se.seriesInstanceUid });
      }
      check(hits.length === 1, `画像のシリーズを説明から 1 つ見つけた（${hits.length}）`);
      if (hits.length === 1) {
        const inst = (await (await fetch(`${base}/api/studies/${hits[0].study}/series/${hits[0].series}/instances`)).json()) as { sopInstanceUid: string }[];
        const res = await fetch(`${base}/api/studies/${hits[0].study}/series/${hits[0].series}/instances/${inst[0].sopInstanceUid}/file`);
        check(res.status === 200, `DICOM を取り出せた（HTTP ${res.status}）`);
        const file = path.join(OUT_DIR, "saved-magnitude.dcm");
        fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
        const r = spawnSync(PY, ["-I", DICOM_TOOL, file, path.join(work, "nlinvref"), "exact", "220"], { encoding: "utf8" });
        console.log(`${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter(Boolean).map((l) => `    ${l}`).join("\n"));
        check(r.status === 0, "保管庫の画像の画素が、BART 単体の結果と全画素で一致する（差 0）");
      }
    }

    console.log("\n[2b] 軌跡を作る（有理近似の黄金角）: 番号が合わないと実行できず、合う番号で再構成できる");
    await pick(path.join(work, "ragaksp.hdr"));
    await tid(page, "ksp-choose").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="ksp-info"]');
      return /× 29 ×/.test(all[all.length - 1]?.textContent ?? "");
    }, null, { timeout: 20_000 });
    check(await tid(page, "traj-tiny-row").isHidden(), "軌跡が「ファイル」の間は、番号の欄は出ない");
    await tid(page, "traj-raga").check();
    check(await tid(page, "traj-tiny-row").isVisible(), "有理近似の黄金角を選ぶと、番号の欄が出る");
    check((await tid(page, "traj-tiny").inputValue()) === "1", "番号の既定は 1");
    const cands = (await tid(page, "traj-tiny-candidates").innerText()).trim();
    const candList = (cands.split(":").pop() ?? "").split(",").map((x) => Number(x.trim()));
    check(/29/.test(cands.split(":")[0] ?? "") && candList.includes(3) && !candList.includes(1), "スポーク数 29 に合う番号（3 を含み、1 を含まない）が挙がる", cands);
    check(await tid(page, "traj-spokes-not-allowed").isVisible() && (await tid(page, "run").isDisabled()), "番号 1 のままでは「作れません」と出て、実行できない");
    await shot(page, "05b-tiny-mismatch");
    await tid(page, "traj-tiny").fill("3");
    await page.waitForFunction(() => {
      const all = document.querySelectorAll<HTMLButtonElement>('[data-testid="run"]');
      return all.length > 0 && !all[all.length - 1].disabled;
    }, null, { timeout: 10_000 });
    check(await tid(page, "traj-spokes-not-allowed").isHidden(), "番号 3 にすると注意が消え、実行できる");
    await tid(page, "run").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="result-info"]');
      const el = all[all.length - 1] as HTMLElement | undefined;
      return !!el && el.offsetParent !== null && /32 × 32/.test(el.textContent ?? "");
    }, null, { timeout: 180_000 });
    const litRaga = await page.evaluate(() => {
      const all = document.querySelectorAll('canvas[data-testid="map-magnitude"]');
      const c = all[all.length - 1] as HTMLCanvasElement | undefined;
      if (!c) return -1;
      const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 60) n++;
      return n / (d.length / 4);
    });
    check(litRaga > 0.03 && litRaga < 0.9, `作った軌跡で画像（32 × 32。2 倍オーバーサンプリングの読み出し 64 点）が再構成される（明るい画素の割合 ${litRaga.toFixed(3)}）`);
    const cmdText = await page.evaluate(() => document.body.innerText);
    check(/--tiny 3\b/.test(cmdText), "実行したコマンドの表示に、番号（--tiny 3）が出る");
    await shot(page, "05c-raga-result");
    await tid(page, "traj-file").check();

    console.log("\n[3] 多エコー → R2*・B0（値なしの画素を含む）→ 保管庫へ 2 シリーズ");
    await pick(path.join(work, "meksp.hdr"));
    await tid(page, "ksp-choose").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="ksp-info"]');
      return /45/.test(all[all.length - 1]?.textContent ?? "");
    }, null, { timeout: 20_000 });
    await pick(path.join(work, "metrj.hdr"));
    await tid(page, "traj-choose").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="traj-info"]');
      return /45/.test(all[all.length - 1]?.textContent ?? "");
    }, null, { timeout: 20_000 });
    await tid(page, "method").selectOption("r2s");
    await tid(page, "r2s-te").fill("1.6");
    await tid(page, "r2s-dte").fill("2");
    await tid(page, "r2s-tr").fill("20");
    await tid(page, "r2s-flip").fill("20");
    await page.waitForFunction(() => {
      const all = document.querySelectorAll<HTMLButtonElement>('[data-testid="run"]');
      return all.length > 0 && !all[all.length - 1].disabled;
    }, null, { timeout: 10_000 });
    await tid(page, "run").click();
    await tid(page, "map-b0").waitFor({ state: "visible", timeout: 300_000 });
    check(await tid(page, "map-r2s").isVisible(), "R2* と B0 の 2 つのマップが出る", (await tid(page, "result-info").innerText()).trim());
    const r2sScale = (await tid(page, "map-r2s-scale").innerText()).replace(/\s+/g, " ").trim();
    const r2sHi = Number(r2sScale.split(" ").pop());
    check(r2sHi > 50 && r2sHi < 150, `R2* の色の範囲の上端が、管の値（10〜100 /s）の範囲にある（${r2sScale}）`);
    const blank = await page.evaluate(() => {
      const all = document.querySelectorAll('canvas[data-testid="map-r2s"]');
      const c = all[all.length - 1] as HTMLCanvasElement;
      const d = c.getContext("2d")!.getImageData(0, 0, 8, 8).data;
      const first = [d[0], d[1], d[2]].join(",");
      let same = 0;
      for (let k = 0; k < d.length; k += 4) if ([d[k], d[k + 1], d[k + 2]].join(",") === first) same++;
      return same;
    });
    check(blank === 64, `物体の外（左上 8×8）は値なしの色で一様に塗られている（${blank} / 64）`);
    await shot(page, "06-r2s-result");
    const before2 = await countSeries();
    await tid(page, "import").click();
    for (let i = 0; i < 2; i++) {
      await page.getByTestId("plugin-nifti-consent").waitFor({ state: "visible", timeout: 30_000 });
      await page.getByTestId("plugin-nifti-consent-ok").click();
      await page.getByTestId("plugin-nifti-consent").waitFor({ state: "hidden", timeout: 60_000 });
    }
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="import-status"]');
      const el = all[all.length - 1];
      return !!el && /ok|err/.test(el.className);
    }, null, { timeout: 60_000 });
    const after2 = await countSeries();
    check(after2 === before2 + 2, `値なしを含む 2 つのマップが保管庫に入る（${before2} → ${after2}）`, (await tid(page, "import-status").innerText()).trim());

    console.log("\n[3b] 保管庫の DICOM を取り出して読み戻す（Float Pixel Data を生のバイトで。真値と突き合わせ）");
    const pyOk = spawnSync(PY, ["-I", "-c", "import pydicom, numpy"]).status === 0;
    if (!pyOk) {
      check(false, `【未達】pydicom / numpy が使えません（MR_RECON_PY=${PY}）。読み戻しは確かめていません`);
    } else {
      // 同じ入力を、プラグインを通さずに BART だけで処理する（出所の記録に残るのと同じコマンド。エコー時間の列は別に書く）。
      const teList = new Float32Array(14);
      for (let e = 0; e < 7; e++) teList[2 * e] = 1.6 + 2 * e;
      writeCfl(path.join(work, "aloneTE"), [1, 1, 1, 1, 1, 7], teList);
      bart(work, "slice", "5", "0", "metrj", "alonetrj0");
      bart(work, "slice", "5", "0", "meksp", "aloneksp0");
      bart(work, "nlinv", "-t", "alonetrj0", "aloneksp0", "aloneimg0", "alonesens");
      bart(work, "pics", "-S", "-l2", "-r", "0.001", "-i", "50", "-t", "metrj", "meksp", "alonesens", "aloneimgs");
      bart(work, "mobafit", "-G", "-m3", "-i", "10", "aloneTE", "aloneimgs", "alonefit");
      bart(work, "slice", "6", "1", "alonefit", "alone_r2s");
      bart(work, "slice", "6", "2", "alonefit", "alone_b0");
      const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[];
      let found = 0;
      for (const st of studies) {
        const series = (await (await fetch(`${base}/api/studies/${st.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string; seriesDescription: string | null }[];
        for (const se of series) {
          const desc = se.seriesDescription ?? "";
          const kind = /R2\*/.test(desc) ? "r2s" : /B0/.test(desc) ? "b0" : null;
          if (!kind) continue;
          const inst = (await (await fetch(`${base}/api/studies/${st.studyInstanceUid}/series/${se.seriesInstanceUid}/instances`)).json()) as { sopInstanceUid: string }[];
          check(inst.length === 1, `${kind}: インスタンスは 1 つ（${inst.length}）— ${desc}`);
          const res = await fetch(`${base}/api/studies/${st.studyInstanceUid}/series/${se.seriesInstanceUid}/instances/${inst[0].sopInstanceUid}/file`);
          check(res.status === 200, `${kind}: DICOM を取り出せた（HTTP ${res.status}）`);
          const file = path.join(OUT_DIR, `saved-${kind}.dcm`);
          fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
          const r = spawnSync(PY, ["-I", DICOM_TOOL, file, path.join(work, "masks"), kind, "220"], { encoding: "utf8" });
          console.log(`${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter(Boolean).map((l) => `    ${l}`).join("\n"));
          check(r.status === 0, `${kind}: 読み戻した値が真値と合い、値なし（NaN）が残っている`);
          const x = spawnSync(PY, ["-I", DICOM_TOOL, file, path.join(work, `alone_${kind}`), "exact-real", "1000", "220"], { encoding: "utf8" });
          console.log(`${x.stdout ?? ""}${x.stderr ?? ""}`.split("\n").filter(Boolean).map((l) => `    ${l}`).join("\n"));
          check(x.status === 0, `${kind}: 値のある全画素が、BART 単体の結果（×1000）と一致する（差 0）`);
          found++;
        }
      }
      check(found === 2, `R2*・B0 の 2 シリーズを説明から見つけた（${found}）`);
    }

    console.log("\n[4] 実行中に中止 → 結果は出ず、もう一度実行できる");
    await tid(page, "run").click();
    await tid(page, "cancel").waitFor({ state: "visible", timeout: 10_000 });
    await page.waitForTimeout(1500);
    await tid(page, "cancel").click();
    await tid(page, "cancelled").waitFor({ state: "visible", timeout: 30_000 });
    check(!(await tid(page, "result-info").isVisible().catch(() => false)), "中止すると結果は出ない");
    check(!(await tid(page, "run").isDisabled()), "中止のあと、もう一度実行できる");
    const stray = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("mr-recon-work")).length;
    check(stray === 0, `作業用の一時フォルダが残っていない（${stray}）`);
    await shot(page, "07-cancelled");

    // 開発中に 2D ビューアと出所の記録の段だけを繰り返すための切り替え。既定（指定なし）は全部の段を通す。
    if (process.env.MR_RECON_SKIP_SLOW !== "1") {
    console.log("\n[4b] 反転回復の合成データ → T1（スポークを撮像の順に並べ替える経路）→ 保管庫 → 読み戻して真値と比べる");
    makeT1Data(work);
    await pick(path.join(work, "t1ksp.hdr"));
    await tid(page, "ksp-choose").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="ksp-info"]');
      return /233/.test(all[all.length - 1]?.textContent ?? "");
    }, null, { timeout: 20_000 });
    await tid(page, "method").selectOption("t1");
    check(await tid(page, "traj-needs-raga").isVisible(), "T1 を選ぶと、軌跡が「ファイル」のままでは使えない旨が出る");
    await tid(page, "traj-raga").check();
    await tid(page, "traj-tiny").fill("1");
    await tid(page, "t1-tr").fill("3.4");
    await tid(page, "t1-flip").fill("6");
    await tid(page, "t1-td").fill("0");
    await page.waitForFunction(() => {
      const all = document.querySelectorAll<HTMLButtonElement>('[data-testid="run"]');
      return all.length > 0 && !all[all.length - 1].disabled;
    }, null, { timeout: 10_000 });
    await tid(page, "run").click();
    await tid(page, "map-t1").waitFor({ state: "visible", timeout: 900_000 });
    const t1Scale = (await tid(page, "map-t1-scale").innerText()).replace(/\s+/g, " ").trim();
    check(/ms/.test(t1Scale), `T1 マップが出て、単位が ms（${t1Scale}）`);
    await shot(page, "07b-t1-result");
    const beforeT1 = await countSeries();
    await tid(page, "import").click();
    await page.getByTestId("plugin-nifti-consent").waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("plugin-nifti-consent-ok").click();
    await page.getByTestId("plugin-nifti-consent").waitFor({ state: "hidden", timeout: 60_000 });
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="import-status"]');
      const el = all[all.length - 1];
      return !!el && /ok|err/.test(el.className);
    }, null, { timeout: 60_000 });
    const afterT1 = await countSeries();
    check(afterT1 === beforeT1 + 1, `T1 マップが保管庫に入る（${beforeT1} → ${afterT1}）`, (await tid(page, "import-status").innerText()).trim());
    if (spawnSync(PY, ["-I", "-c", "import pydicom, numpy"]).status !== 0) {
      check(false, `【未達】pydicom / numpy が使えません（MR_RECON_PY=${PY}）。T1 の読み戻しは確かめていません`);
    } else {
      const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[];
      let foundT1 = 0;
      for (const st of studies) {
        const series = (await (await fetch(`${base}/api/studies/${st.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string; seriesDescription: string | null }[];
        for (const se of series) {
          if (!/T1/.test(se.seriesDescription ?? "")) continue;
          const inst = (await (await fetch(`${base}/api/studies/${st.studyInstanceUid}/series/${se.seriesInstanceUid}/instances`)).json()) as { sopInstanceUid: string }[];
          const res = await fetch(`${base}/api/studies/${st.studyInstanceUid}/series/${se.seriesInstanceUid}/instances/${inst[0].sopInstanceUid}/file`);
          check(res.status === 200, `t1: DICOM を取り出せた（HTTP ${res.status}）— ${se.seriesDescription}`);
          const file = path.join(OUT_DIR, "saved-t1.dcm");
          fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
          const r = spawnSync(PY, ["-I", DICOM_TOOL, file, path.join(work, "t1masks"), "t1", "220"], { encoding: "utf8" });
          console.log(`${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter(Boolean).map((l) => `    ${l}`).join("\n"));
          check(r.status === 0, "t1: 読み戻した T1 が真値と 5% 以内で合い、値なし（NaN）が残っている");
          foundT1++;
        }
      }
      check(foundT1 === 1, `T1 のシリーズを説明から 1 つ見つけた（${foundT1}）`);
    }

    console.log("\n[4c] 公開の実測データ（ファントム、377 スポーク・コイル 18 本）→ 画像 → 保管庫 → BART 単体の結果と全画素で比べる");
    const publicKsp = path.join(PUBLIC_DATA, "ksp_fig04_online_iso");
    if (!PUBLIC_DATA || !fs.existsSync(`${publicKsp}.hdr`)) {
      check(false, "【未達】MR_RECON_PUBLIC_DATA に公開データのフォルダが無いので、実測データの段を通していません");
    } else {
      await pick(`${publicKsp}.hdr`);
      await tid(page, "ksp-choose").click();
      await page.waitForFunction(() => {
        const all = document.querySelectorAll('[data-testid="ksp-info"]');
        return /377/.test(all[all.length - 1]?.textContent ?? "");
      }, null, { timeout: 20_000 });
      await tid(page, "method").selectOption("nlinv");
      await tid(page, "traj-raga").check();
      await tid(page, "traj-tiny").fill("1");
      await page.waitForFunction(() => {
        const all = document.querySelectorAll<HTMLButtonElement>('[data-testid="run"]');
        return all.length > 0 && !all[all.length - 1].disabled;
      }, null, { timeout: 10_000 });
      await tid(page, "run").click();
      await tid(page, "map-magnitude").waitFor({ state: "visible", timeout: 900_000 });
      check(/256 × 256/.test(await tid(page, "result-info").innerText()), `実測データの画像（256 × 256）が出る（${(await tid(page, "result-info").innerText()).trim()}）`);
      await shot(page, "07c-public-image");
      const beforePub = await countSeries();
      await tid(page, "import").click();
      await page.getByTestId("plugin-nifti-consent").waitFor({ state: "visible", timeout: 30_000 });
      await page.getByTestId("plugin-nifti-consent-ok").click();
      await page.getByTestId("plugin-nifti-consent").waitFor({ state: "hidden", timeout: 60_000 });
      await page.waitForFunction(() => {
        const all = document.querySelectorAll('[data-testid="import-status"]');
        const el = all[all.length - 1];
        return !!el && /ok|err/.test(el.className);
      }, null, { timeout: 60_000 });
      check((await countSeries()) === beforePub + 1, "実測データの画像が保管庫に入る");
      // 同じ入力を、プラグインを通さずに BART だけで再構成する（1 スレッド。軌跡は同じ条件で作り、z を 0 にする）。
      bart(work, "seq", "--raga", "--tiny", "1", "--BR", "256", "-r", "377", "-t", "377", "pubsamp", "pubgrad", "pubmom", "pub.seq");
      bart(work, "extract", "0", "0", "3", "pubsamp", "pubtrj");
      const trj = Float32Array.from(readCfl(path.join(work, "pubtrj")));
      for (let i = 2; i < trj.length / 2; i += 3) {
        trj[2 * i] = 0;
        trj[2 * i + 1] = 0;
      }
      writeCfl(path.join(work, "pubtrjp"), [3, 512, 377], trj);
      bart(work, "nlinv", "-t", "pubtrjp", publicKsp, "pubref", "pubsens");
      // いま入れたシリーズ（NLINV の説明を持ち、[2a] で見たものではない方）を取り出す。
      let pubChecked = 0;
      for (const st of (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[]) {
        const series = (await (await fetch(`${base}/api/studies/${st.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string; seriesDescription: string | null }[];
        for (const se of series) {
          if (!/NLINV/.test(se.seriesDescription ?? "")) continue;
          const inst = (await (await fetch(`${base}/api/studies/${st.studyInstanceUid}/series/${se.seriesInstanceUid}/instances`)).json()) as { sopInstanceUid: string }[];
          const res = await fetch(`${base}/api/studies/${st.studyInstanceUid}/series/${se.seriesInstanceUid}/instances/${inst[0].sopInstanceUid}/file`);
          const buf = Buffer.from(await res.arrayBuffer());
          const file = path.join(OUT_DIR, "saved-public-image.dcm");
          fs.writeFileSync(file, buf);
          const r = spawnSync(PY, ["-I", DICOM_TOOL, file, path.join(work, "pubref"), "exact"], { encoding: "utf8" });
          const text = `${r.stdout ?? ""}${r.stderr ?? ""}`;
          if (!/256×256/.test(text)) continue; // 256 画素でないものは、ほかの段の画像
          console.log(text.split("\n").filter(Boolean).map((l) => `    ${l}`).join("\n"));
          check(r.status === 0, "実測データの画像の画素が、BART 単体の結果と全画素で一致する（差 0）");
          pubChecked++;
        }
      }
      check(pubChecked === 1, `実測データの画像のシリーズを 1 つ見つけて比べた（${pubChecked}）`);
    }

    console.log("\n[5] シーケンスの窓・撮像シミュレーションの窓");
    await tid(page, "open-seq").click();
    await tid(page, "seq-inputs").waitFor({ state: "visible", timeout: 10_000 });
    const seqFields = await page.evaluate(() => {
      const all = document.querySelectorAll('[data-testid="seq-inputs"]');
      return Array.from(all[all.length - 1].querySelectorAll("input")).map((i) => i.getAttribute("data-testid"));
    });
    const seqValues: Record<string, string> = { "seq-fov": "256", "seq-br": "256", "seq-te": "1.9", "seq-tr": "3.11", "seq-flip": "6", "seq-spokes": "21", "seq-echoes": "1" };
    for (const id of seqFields) if (id && seqValues[id] !== undefined) await tid(page, id).fill(seqValues[id]);
    await tid(page, "seq-make").click();
    await tid(page, "seq-summary").waitFor({ state: "visible", timeout: 60_000 });
    const sum = (await tid(page, "seq-summary").innerText()).trim();
    check(sum.length > 0, "シーケンスの要約（TE・TR・スポーク数・総時間）が出る", sum.slice(0, 300));
    const label0 = (await tid(page, "seq-spoke-label").innerText()).trim();
    await tid(page, "seq-next").click();
    const label1 = (await tid(page, "seq-spoke-label").innerText()).trim();
    check(label0 !== label1, "「次のスポーク」で表示が進む", { label0, label1 });
    await shot(page, "08-sequence");

    // 波形から読み取った値（入力値とは別に JAR が bart seq の出力から測る）を、入力と突き合わせる。
    const readMeasured = async () => {
      const text = (await tid(page, "seq-measured").innerText()).trim();
      const te = Number((/TE ([0-9.]+) ms/.exec(text) ?? [])[1]);
      const tr = Number((/TR ([0-9.]+) ms/.exec(text) ?? [])[1]);
      const step = Number((/([0-9.]+)°/.exec(text) ?? [])[1]);
      return { text, te, tr, step };
    };
    const m1 = await readMeasured();
    check(Math.abs(m1.te - 1.9) <= 0.01 && Math.abs(m1.tr - 3.11) <= 0.005, `波形から読み取った TE・TR が入力（1.9・3.11 ms）と合う（${m1.te}・${m1.tr}）`, m1.text);
    const unit = 360 / 21;
    check(m1.step > 0 && Math.abs(m1.step / unit - Math.round(m1.step / unit)) < 0.01, `隣り合うスポークの角度の差（${m1.step}°）が 360° ÷ 21 本の整数倍`, m1.text);
    await tid(page, "seq-te").fill("2.1");
    await tid(page, "seq-tr").fill("3.5");
    await tid(page, "seq-make").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="seq-measured"]');
      return /TR 3\.50? ms/.test(all[all.length - 1]?.textContent ?? "");
    }, null, { timeout: 60_000 });
    const m2 = await readMeasured();
    check(Math.abs(m2.te - m1.te - 0.2) <= 0.01, `TE を 0.2 ms 延ばすと、読み取った TE も 0.2 ms 延びる（${m1.te} → ${m2.te}）`, m2.text);

    // 図と入力値の保存（保存先のフォルダは検査用に差し替える）。
    const saveDir = path.join(work, "seq-save");
    fs.mkdirSync(saveDir, { recursive: true });
    await pick(saveDir);
    await tid(page, "seq-save-png").click();
    await tid(page, "seq-save-json").click();
    await page.waitForTimeout(2500);
    const png = path.join(saveDir, "sequence.png");
    const json = path.join(saveDir, "sequence.json");
    check(fs.existsSync(png) && fs.readFileSync(png).subarray(1, 4).toString() === "PNG" && fs.statSync(png).size > 5000, "図（PNG）が保存される", fs.existsSync(png) ? fs.statSync(png).size : "無い");
    if (fs.existsSync(png)) fs.copyFileSync(png, path.join(OUT_DIR, "08b-sequence-saved.png"));
    const saved = fs.existsSync(json) ? (JSON.parse(fs.readFileSync(json, "utf8")) as { request?: { teMs?: number; trMs?: number }; summary?: { measuredTeMs?: number } }) : null;
    check(saved?.request?.teMs === 2.1 && saved.request.trMs === 3.5 && Math.abs((saved.summary?.measuredTeMs ?? NaN) - m2.te) < 0.01, "入力値（JSON）が保存され、画面の値と同じ", saved?.request);

    // 多エコー: エコー数 3・間隔 2.8 ms（TR を 12 ms に延ばす。間隔 2.4 ms 以下はこの条件では実現できない）。
    await tid(page, "seq-echoes").fill("3");
    await tid(page, "seq-dte").fill("2.8");
    await tid(page, "seq-tr").fill("12");
    await tid(page, "seq-make").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="seq-measured"]');
      return /TR 12(\.0+)? ms/.test(all[all.length - 1]?.textContent ?? "");
    }, null, { timeout: 60_000 });
    const sum3 = (await tid(page, "seq-summary").innerText()).trim();
    check(/\b3\b/.test(sum3.replace(/TE [0-9.]+ ms|TR [0-9.]+ ms/g, "")), "多エコー（3 エコー）の要約が出る", sum3.slice(0, 200));
    await shot(page, "08c-sequence-3echoes");

    // 実現できない条件（TE が短すぎる）: bart seq の失敗を理由つきで見せ、古い図を残さない。
    await tid(page, "seq-te").fill("0.3");
    await tid(page, "seq-make").click();
    await tid(page, "seq-failure").waitFor({ state: "visible", timeout: 60_000 });
    const failText = (await tid(page, "seq-failure").innerText()).trim();
    // （ブラウザ側に渡す関数の中で名前つきの関数を作ると、tsx の変換で落ちる。1 つずつ評価する。）
    const anyVisible = (id: string) =>
      page.evaluate((testid) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`)).some((e) => e.offsetParent !== null), id);
    const stale = { summary: await anyVisible("seq-summary"), timeline: await anyVisible("seq-timeline-card"), kspace: await anyVisible("seq-kspace-card") };
    check(/bart seq/.test(failText), "実現できない TE は、失敗の理由が出る", failText.slice(0, 200));
    check(!stale.summary && !stale.timeline && !stale.kspace, "失敗したときに、前の図と要約が残らない", stale);
    await shot(page, "08d-sequence-failure");

    // シーケンスの窓は再構成の窓に重なるので、最小化してから次へ進む。
    await page.getByTestId("plugin-window-minimize").last().click();
    await tid(page, "open-sim").click();
    await tid(page, "sim-inputs").waitFor({ state: "visible", timeout: 10_000 });
    await tid(page, "sim-run").click();
    await tid(page, "sim-image-1").waitFor({ state: "visible", timeout: 300_000 });
    // 差の画像の見出しの末尾にある数（NRMSE）を、設定ごとに取り出す。
    const nrmse = await page.evaluate(() =>
      [1, 2].map((i) => {
        const all = document.querySelectorAll(`canvas[data-testid="sim-diff-${i}"]`);
        const title = all[all.length - 1]?.parentElement?.firstElementChild?.textContent ?? "";
        const m = title.match(/(\d+\.\d+)\s*$/);
        return m ? Number(m[1]) : NaN;
      }),
    );
    check(nrmse[0] > 0 && nrmse[1] > nrmse[0] && nrmse[1] < 1, `撮像シミュレーションが既定のまま通り、スポークを減らすと基準との差（NRMSE）が増える（89 本 ${nrmse[0]}、34 本 ${nrmse[1]}）`);
    const bright = await page.evaluate(() =>
      [0, 1, 2].map((i) => {
        const all = document.querySelectorAll(`canvas[data-testid="sim-image-${i}"]`);
        const c = all[all.length - 1] as HTMLCanvasElement;
        const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let k = 0; k < d.length; k += 4) if (d[k] >= 250) n++;
        return n / (d.length / 4);
      }),
    );
    check(bright.every((b) => b < 0.1), `3 枚とも白飛びしていない（最大輝度の画素の割合 ${bright.map((b) => b.toFixed(3)).join("・")}）`);
    await shot(page, "09-simulation");

    // 入力を変えて再計算: 小さい画像・雑音あり・基準と同じ設定を 1 つ（同じ設定・同じ乱数の種なら差は 0）。
    const nrmseOf = () =>
      page.evaluate(() =>
        [1, 2].map((i) => {
          const all = document.querySelectorAll(`canvas[data-testid="sim-diff-${i}"]`);
          const title = all[all.length - 1]?.parentElement?.firstElementChild?.textContent ?? "";
          const m = title.match(/(\d+(?:\.\d+)?)\s*$/);
          return m ? Number(m[1]) : NaN;
        }),
      );
    const phantoms = await tid(page, "sim-phantom").locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
    await tid(page, "sim-phantom").selectOption(phantoms[phantoms.length - 1]);
    await tid(page, "sim-coils").fill("4");
    await tid(page, "sim-size").fill("96");
    await tid(page, "sim-snr").fill("20");
    await tid(page, "sim-seed").fill("7");
    await tid(page, "sim-spokes-0").fill("89");
    await tid(page, "sim-spokes-1").fill("89");
    await tid(page, "sim-spokes-2").fill("34");
    await tid(page, "sim-add").click();
    check(await tid(page, "sim-spokes-3").isVisible(), "設定を足すと 4 つ目の欄が出る");
    await tid(page, "sim-remove-3").click();
    check((await page.getByTestId("sim-spokes-3").count()) === 0 || !(await tid(page, "sim-spokes-3").isVisible()), "足した設定を外せる");
    await tid(page, "sim-run").click();
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="sim-result"]');
      const el = all[all.length - 1] as HTMLElement | undefined;
      const c = el?.querySelector('canvas[data-testid="sim-image-0"]') as HTMLCanvasElement | null;
      return !!c && c.width === 96;
    }, null, { timeout: 300_000 });
    const n2 = await nrmseOf();
    check(n2[0] === 0, `基準と同じ設定・同じ乱数の種は、差（NRMSE）が 0（${n2[0]}）`);
    check(n2[1] > 0.01 && n2[1] < 1, `スポークを減らした設定は差が出る（${n2[1]}。比較が効いていることの確認）`);
    await shot(page, "09b-simulation-noise");
    const simDir = path.join(work, "sim-save");
    fs.mkdirSync(simDir, { recursive: true });
    await pick(simDir);
    await tid(page, "sim-save-png").click();
    await tid(page, "sim-save-json").click();
    await page.waitForTimeout(2500);
    const simFiles = fs.readdirSync(simDir);
    const simPng = simFiles.find((f) => f.endsWith(".png"));
    const simJson = simFiles.find((f) => f.endsWith(".json"));
    check(!!simPng && fs.statSync(path.join(simDir, simPng)).size > 5000, "撮像シミュレーションの図（PNG）が保存される", simFiles);
    if (simPng) fs.copyFileSync(path.join(simDir, simPng), path.join(OUT_DIR, "09c-simulation-saved.png"));
    const simSaved = simJson ? JSON.parse(fs.readFileSync(path.join(simDir, simJson), "utf8")) : null;
    check(JSON.stringify(simSaved ?? {}).includes('"seed":7') || simSaved?.request?.seed === 7, "入力値（JSON）に乱数の種 7 が残る", simJson);

    if (simPng) {
      // 図の下に「シミュレーション」の帯（高さは画像の 1/10 と 16 画素の大きい方）が付く。PNG の IHDR から高さを読む。
      const ihdr = fs.readFileSync(path.join(simDir, simPng));
      check(ihdr.readUInt32BE(20) === 2 * 96 + 16, `保存した図に帯が付いている（高さ ${ihdr.readUInt32BE(20)} = 2 × 96 + 16）`);
    }

    // コントラスト: TE・TR・フリップ角と、要素ごとの T1・T2 から信号を計算する。
    await tid(page, "sim-contrast").check();
    check(await tid(page, "sim-run").isDisabled(), "要素の T1・T2 が空のあいだは計算できない");
    await tid(page, "sim-snr").fill("");
    const seqs = [[2, 10, 15], [2, 10, 40], [8, 10, 15]];
    for (let i = 0; i < 3; i++) {
      await tid(page, `sim-spokes-${i}`).fill("233");
      await tid(page, `sim-te-${i}`).fill(String(seqs[i][0]));
      await tid(page, `sim-tr-${i}`).fill(String(seqs[i][1]));
      await tid(page, `sim-flip-${i}`).fill(String(seqs[i][2]));
    }
    const t1 = [1000, 400, 400, 400, 400, 400, 2000, 2000, 2000, 2000, 2000];
    const t2 = [100, 40, 40, 40, 40, 40, 150, 150, 150, 150, 150];
    for (const k of [0, 1, 6]) {
      await tid(page, `sim-t1-${k}`).fill(String(t1[k]));
      await tid(page, `sim-t2-${k}`).fill(String(t2[k]));
    }
    await tid(page, "sim-fill").click();
    check((await tid(page, "sim-t1-5").inputValue()) === "400" && (await tid(page, "sim-t2-10").inputValue()) === "150", "空欄を上の行の値で埋められる");
    await tid(page, "sim-run").click();
    await tid(page, "sim-signals").waitFor({ state: "visible", timeout: 600_000 });
    const cell = async (kind: string, i: number, k: number) => Number(await tid(page, `sim-${kind}-${i}-${k}`).innerText());
    // 独立に書いた式（RF を瞬間とみなしたスポイル FLASH の定常状態）。
    const steady = (q: number[], k: number) => {
      const e1 = Math.exp(-q[1] / t1[k]);
      const al = (q[2] * Math.PI) / 180;
      return ((Math.sin(al) * (1 - e1)) / (1 - e1 * Math.cos(al))) * Math.exp(-q[0] / t2[k]);
    };
    let worstSignal = 0;
    let worstImage = 0;
    for (let i = 0; i < 3; i++) {
      for (let k = 0; k < 11; k++) {
        const sig = await cell("signal", i, k);
        const med = await cell("measured", i, k);
        worstSignal = Math.max(worstSignal, Math.abs(sig / steady(seqs[i], k) - 1));
        worstImage = Math.max(worstImage, Math.abs(med / sig - 1));
      }
    }
    check(worstSignal < 0.03, `計算した信号が、定常状態の式と 3% 以内で合う（最大の差 ${(100 * worstSignal).toFixed(2)}%）`);
    check(worstImage < 0.05, `画像から読み取った値が、計算した信号と 5% 以内で合う（最大の差 ${(100 * worstImage).toFixed(2)}%）`);
    const a1 = await cell("measured", 0, 1);
    const b1 = await cell("measured", 1, 1);
    const c1 = await cell("measured", 2, 1);
    const a6 = await cell("measured", 0, 6);
    check(Math.abs(c1 / a1 / Math.exp(-6 / 40) - 1) < 0.03, `TE を 2 → 8 ms にすると、T2 40 ms の管は exp(−6/40) = ${Math.exp(-6 / 40).toFixed(3)} 倍になる（画像 ${(c1 / a1).toFixed(3)}）`);
    check(b1 < a1 && a1 > a6, `フリップ角を上げると信号が下がり（${a1} → ${b1}）、T1 の長い管は暗い（${a6}）`);
    check((await tid(page, "sim-labels-0").locator("span").count()) === 10, "画像に管の番号 1〜10 が重なる");
    await shot(page, "09d-simulation-contrast");
    await tid(page, "sim-signals").scrollIntoViewIfNeeded();
    await shot(page, "09e-simulation-contrast-table");
    const cDir = path.join(work, "sim-contrast-save");
    fs.mkdirSync(cDir, { recursive: true });
    await pick(cDir);
    await tid(page, "sim-save-json").click();
    await page.waitForTimeout(2000);
    const cJson = fs.readdirSync(cDir).find((f) => f.endsWith(".json"));
    const cSaved = cJson ? JSON.parse(fs.readFileSync(path.join(cDir, cJson), "utf8")) : null;
    check(cSaved?.simulation === true && cSaved?.request?.contrast?.elements?.length === 11 && cSaved?.signals?.length === 3 && cSaved?.request?.configs?.[1]?.flipDeg === 40,
      "入力値（JSON）に、シミュレーションである印・要素の T1・T2・設定ごとの信号が残る", cJson);

    } else {
      check(false, "【未達】MR_RECON_SKIP_SLOW=1 のため、T1・シーケンスの窓・撮像シミュレーションの窓の段を通していません");
    }

    console.log("\n[6] 保管庫に入れた B0・T1 のマップを 2D ビューアで開き、ROI で値（B0 は負の値）と単位を読む");
    // プラグインの窓を閉じて、メイン画面を操作できるようにする（窓どうしが重なっているので、ボタンを直接押す）。
    await page.evaluate(() => {
      document.querySelectorAll<HTMLButtonElement>(".graphy-plugin-window__close").forEach((b) => b.click());
    });
    await page.waitForFunction(() => document.querySelectorAll(".graphy-plugin-window").length === 0, null, { timeout: 10_000 });
    /** 保管庫のマップを 2D ビューアで開き、管 1 の上に ROI を置いて、平均と単位を読む。 */
    const roiInViewer = async (o: { name: string; desc: RegExp; size: number; truth: number; tol: number; unit: string; shot: string }): Promise<string> => {
    let b0Study = "";
    let b0Series = "";
    for (const st of (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[]) {
      const series = (await (await fetch(`${base}/api/studies/${st.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string; seriesDescription: string | null }[];
      const hit = series.find((se) => o.desc.test(se.seriesDescription ?? ""));
      if (hit) {
        b0Study = st.studyInstanceUid;
        b0Series = hit.seriesInstanceUid;
      }
    }
    check(b0Series !== "", `保管庫に ${o.name} マップのシリーズがある`);
    page.once("dialog", (d) => void d.accept().catch(() => undefined));
    const dates = page.locator('input[type="date"]');
    await dates.nth(0).fill("");
    await dates.nth(1).fill("");
    await page.getByTestId("search-submit-button").click();
    await page.getByTestId(`study-row-${b0Study}`).click({ timeout: 20_000 });
    await page.getByTestId(`series-row-${b0Series}`).click({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    const viewer = await driver.waitForNewPage(
      () => page.getByTestId("viewer2d-toolbar-button").click(),
      (url) => url.includes("2dviewer"),
    );
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(4000);
    await viewer.screenshot({ path: path.join(OUT_DIR, `${o.shot}.png`) });
    // 画面の位置と画素の位置の対応を、カーソル位置の表示（状態バーの XY）を 2 点で読んで求める。
    const box = (await viewer.getByTestId("viewer2d-canvas-host").first().locator("canvas").first().boundingBox())!;
    const readXY = async (px: number, py: number) => {
      // 表示は、カーソルが動いたときに更新される。隣から動かして読み、数が出るまで繰り返す。
      for (let attempt = 0; attempt < 6; attempt++) {
        await viewer.mouse.move(px - 3, py - 3);
        await viewer.mouse.move(px, py, { steps: 3 });
        await viewer.waitForTimeout(500);
        const xy = (await viewer.getByTestId("status-xy").first().innerText()).match(/-?\d+(?:\.\d+)?/g) ?? [];
        const value = (await viewer.getByTestId("status-value").first().innerText()).match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/) ?? ["NaN"];
        if (xy.length >= 2) return { fx: Number(xy[xy.length - 2]), fy: Number(xy[xy.length - 1]), value: Number(value[0]) };
      }
      return { fx: NaN, fy: NaN, value: NaN };
    };
    // 値なし（NaN）の画素の上では座標が表示されない（管の壁・物体の外）。中央のまわりの点を順に試し、座標を読めた 2 点を使う。
    const probes: { p: number[]; fx: number; fy: number }[] = [];
    for (const [dx, dy] of [[-0.03, -0.12], [0.03, 0.2], [0.0, 0.0], [-0.05, 0.1], [0.05, -0.1], [0.02, -0.2], [-0.02, 0.15]]) {
      const p = [box.x + box.width * (0.5 + dx), box.y + box.height * (0.5 + dy)];
      const r = await readXY(p[0], p[1]);
      if (Number.isFinite(r.fx) && Number.isFinite(r.fy)) probes.push({ p, fx: r.fx, fy: r.fy });
    }
    let pair: (typeof probes)[number][] | null = null;
    for (const u of probes) {
      for (const v of probes) {
        if (Math.abs(u.fx - v.fx) > 10 && Math.abs(u.fy - v.fy) > 10 && (!pair || Math.abs(u.fx - v.fx) > Math.abs(pair[0].fx - pair[1].fx))) pair = [u, v];
      }
    }
    const nan = { p: [NaN, NaN], fx: NaN, fy: NaN };
    const [a, b] = pair ?? [nan, nan];
    const pA = a.p;
    const pB = b.p;
    const toScreen = (fx: number, fy: number) => [pA[0] + ((fx - a.fx) * (pB[0] - pA[0])) / (b.fx - a.fx), pA[1] + ((fy - a.fy) * (pB[1] - pA[1])) / (b.fy - a.fy)];
    const calibrated = Number.isFinite(a.fx) && Number.isFinite(a.fy) && Number.isFinite(b.fx) && Number.isFinite(b.fy) && b.fx !== a.fx && b.fy !== a.fy;
    check(calibrated, `カーソル位置の画素の座標を 2 点で読めた（${a.fx}, ${a.fy}）（${b.fx}, ${b.fy}）`);
    if (!calibrated) throw new Error("2D ビューアのカーソル位置を読めないので、ROI を置けません");
    // 管 1 の中心は、BART の画像 [x, y]（192 画素のとき）で (114.3, 83.6)。プラグインが仮の向きを明示するので、DICOM でも
    // 列が x、行が y になる（反転も転置も無い）。カーソル位置の値（状態バー）が、入れ替えた位置より真値に近いことで確かめる。
    const cx = (114.3 * o.size) / 192;
    const cy = (83.6 * o.size) / 192;
    // 1 画素の値は雑音で真値から外れる（R2* は画素ごとの標準偏差が許容より大きい）ので、ここでは向きを決めるだけにし、
    // 真値との一致は ROI の平均で見る。
    let tube: number[] | null = null;
    let nearest = Infinity;
    const seen: number[] = [];
    for (const cand of [[cx, cy], [cy, cx]]) {
      const scr = toScreen(cand[0], cand[1]);
      const at = await readXY(scr[0], scr[1]);
      console.log(`    画素 (${cand[0]}, ${cand[1]}) のカーソル位置の値: ${at.value}（読んだ座標 ${at.fx}, ${at.fy}）`);
      seen.push(at.value);
      if (Math.abs(at.value - o.truth) < nearest) {
        nearest = Math.abs(at.value - o.truth);
        tube = cand;
      }
    }
    check(tube !== null && seen.length === 2 && Math.abs(seen[0] - seen[1]) > o.tol, `${o.name}: 行と列の 2 通りの位置でカーソル位置の値が違い（${seen.join("、")} ${o.unit}）、真値 ${o.truth} に近い方を管 1 とした`);
    check(tube?.[0] === cx && tube?.[1] === cy, `${o.name}: 管 1 は、列 = BART の x、行 = BART の y の位置にある`, tube);
    const half = (4 * o.size) / 192;
    const center = tube ?? [cx, cy];
    const corners = [[-half, -half], [half, -half], [half, half], [-half, half]].map((d) => toScreen(center[0] + d[0], center[1] + d[1]));
    await viewer.getByTestId("viewer2d-menu-roi").click();
    await viewer.getByRole("button", { name: /ポリゴン ROI（閉）|Polygon ROI \(closed\)/ }).first().click();
    await viewer.waitForTimeout(300);
    const drawn = await viewer.evaluate(`
      (function (pts) {
        var host = document.querySelector('[data-testid="viewer2d-canvas-host"]');
        var canvas = host && host.querySelector("canvas");
        if (!canvas) return null;
        function fire(type, x, y, btns, detail) {
          var common = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, buttons: btns, detail: detail || 0 };
          canvas.dispatchEvent(new PointerEvent(type, Object.assign({}, common, { pointerId: 1, pointerType: "mouse", isPrimary: true })));
          canvas.dispatchEvent(new MouseEvent(type.replace("pointer", "mouse"), common));
        }
        for (var i = 0; i < pts.length; i++) {
          fire("pointermove", pts[i][0], pts[i][1], 0);
          fire("pointerdown", pts[i][0], pts[i][1], 1);
          fire("pointerup", pts[i][0], pts[i][1], 0);
        }
        var last = pts[pts.length - 1];
        fire("pointerdown", last[0], last[1], 1, 2);
        fire("pointerup", last[0], last[1], 0, 2);
        canvas.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, composed: true, clientX: last[0], clientY: last[1], detail: 2 }));
        return pts.length;
      })(${JSON.stringify(corners)})
    `);
    check(drawn !== null, "2D ビューアの画像の上に ROI を描いた", drawn);
    await viewer.waitForTimeout(2000);
    const roiLines = (await viewer.evaluate(`
      (function () {
        var host = document.querySelector('[data-testid="viewer2d-canvas-host"]');
        var out = [];
        if (!host) return out;
        host.querySelectorAll("svg text").forEach(function (t) {
          var spans = t.querySelectorAll("tspan");
          if (spans.length) spans.forEach(function (s) { out.push((s.textContent || "").trim()); });
          else out.push((t.textContent || "").trim());
        });
        return out.filter(function (s) { return s.length > 0; });
      })()
    `)) as string[];
    console.log(`    ROI の脇の表示: ${JSON.stringify(roiLines)}`);
    const meanLine = roiLines.find((l) => /平均|Mean/i.test(l)) ?? "";
    const meanValue = Number((meanLine.match(/-?\d+(?:\.\d+)?/) ?? ["NaN"])[0]);
    check(Math.abs(meanValue - o.truth) <= o.tol, `${o.name}: ROI の平均が、管 1 の真値 ${o.truth} ${o.unit} と ${o.tol} 以内で合う: ${meanLine}`);
    check(meanLine.includes(o.unit), `${o.name}: ROI の統計に単位（${o.unit}）が出る`);
    await viewer.screenshot({ path: path.join(OUT_DIR, `${o.shot}-roi.png`) });
    await viewer.close();
    return b0Series;
    };
    const b0Series = await roiInViewer({ name: "B0", desc: /B0/, size: 192, truth: -20, tol: 2, unit: "Hz", shot: "10-viewer2d-b0" });
    await roiInViewer({ name: "R2*", desc: /R2\*/, size: 192, truth: 10, tol: 0.5, unit: "1/s", shot: "11-viewer2d-r2s" });
    // T1 は、反転回復の合成データ（128 画素。管 1 の真値 400 ms、許容 5%）を通したときだけある。
    if (process.env.MR_RECON_SKIP_SLOW !== "1") {
      await roiInViewer({ name: "T1", desc: /T1/, size: 128, truth: 400, tol: 20, unit: "ms", shot: "12-viewer2d-t1" });
    }

    console.log("\n[7] 出所の記録（保管庫に入れたシリーズごとに、BART の版・コマンド・入力の SHA-256 が残る）");
    const importLogs: string[] = [];
    const walk = (dir: string, depth: number): void => {
      if (depth > 6) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, depth + 1);
        else if (e.name.endsWith(".imports.jsonl")) importLogs.push(full);
      }
    };
    walk(DESKTOP_RUN_DATA_DIR, 0);
    const b0Log = importLogs.find((f) => fs.readFileSync(f, "utf8").includes(b0Series));
    check(!!b0Log, `B0 のシリーズの UID が、出所の記録の取り込みの一覧にある（一覧 ${importLogs.length} 件）`);
    if (b0Log) {
      const rec = JSON.parse(fs.readFileSync(b0Log.replace(/\.imports\.jsonl$/, ".json"), "utf8")) as {
        bartVersion?: string; method?: string; commands?: string[][]; kspace?: { name?: string; cflSha256?: string }; trajectoryFile?: { cflSha256?: string };
      };
      const sha = (f: string) => createHash("sha256").update(fs.readFileSync(f)).digest("hex");
      check(/^v\d/.test(rec.bartVersion ?? "") && rec.method === "r2s", `BART の版（${rec.bartVersion}）と方法（${rec.method}）が残る`);
      check((rec.commands?.length ?? 0) >= 3 && rec.commands!.every((c) => c[0].endsWith("bart")), `実行したコマンドが残る（${rec.commands?.length} 個）`);
      check(rec.kspace?.cflSha256 === sha(path.join(work, "meksp.cfl")), "k 空間の SHA-256 が、入力のファイルを別に計算した値と一致する", rec.kspace);
      check(rec.trajectoryFile?.cflSha256 === sha(path.join(work, "metrj.cfl")), "軌跡の SHA-256 が、入力のファイルを別に計算した値と一致する");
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
