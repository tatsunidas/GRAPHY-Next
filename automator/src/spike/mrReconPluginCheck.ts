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
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const PLUGIN_ID = "vis-mr-recon";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mr-recon");
const SRC_DIR = process.env.MR_RECON_PLUGIN_DIR ?? "";
const BART = process.env.MR_RECON_BART ?? "";
const PY = process.env.MR_RECON_PY ?? "python3";
const DICOM_TOOL = path.join(AUTOMATOR_ROOT, "scripts", "check-mr-recon-dicom.py");
const { check, summary } = createChecker();

function bart(cwd: string, ...args: string[]): void {
  execFileSync(BART, args, { cwd, env: { ...process.env, OMP_NUM_THREADS: "1" }, stdio: ["ignore", "ignore", "inherit"] });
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
          const r = spawnSync(PY, ["-I", DICOM_TOOL, file, path.join(work, "masks"), kind], { encoding: "utf8" });
          console.log(`${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter(Boolean).map((l) => `    ${l}`).join("\n"));
          check(r.status === 0, `${kind}: 読み戻した値が真値と合い、値なし（NaN）が残っている`);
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
