/*
 * MR 再構成プラグイン（id `vis-mr-recon`）の「シーケンスファイルを開く」を、実アプリ（Electron＋実 backend）で、
 * 画面を操作して確かめる。BART は使わない（見つからない状態のまま通す）。
 *
 * 実行:  cd automator && MR_RECON_PLUGIN_DIR=<プラグインの作業コピー（ui.js と backend/target/mr-recon.jar をビルド済み）> \
 *          GRAPHY_AUTOMATOR_HTTP_PORT=18830 GRAPHY_AUTOMATOR_SCP_PORT=18831 GRAPHY_AUTOMATOR_VITE_PORT=18833 \
 *          timeout 600 npx tsx src/spike/mrReconSeqFileCheck.ts
 *
 * 入力は、プラグインの検査用のシーケンスファイル（別のツールが書いたもの）と、そのツールが計算した値（`*.ref.txt`）。
 * 1. BART が無い状態でシーケンスの窓を開き、「ファイルを開く」に切り替えて、既定のまま（範囲に触らず）開く。
 *    要約の数値を、別のツールの値と突き合わせる。図（時間軸・k 空間）が描かれていることを画素で見る。
 * 2. 表示する範囲を変える・送る、軌跡を見る面を変える、図と要約を保存する。
 * 3. 版 1.4 のファイル・署名が合わないファイル・データ収集の多いファイルで、注記が出る。
 * 4. 壊れたファイル・対応していない版・バイナリは、理由つきで拒否し、前の図を残さない。
 * 5. 「値を入れて作る」に戻れる。
 * 結果は 合格・失敗・未達 に分けて数える。患者情報は含まない。
 */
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
import { dismissUpdateNoticeWhenShown } from "./mrReconBart.js";

const PLUGIN_ID = "vis-mr-recon";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mr-recon-seq-file");
const SRC_DIR = process.env.MR_RECON_PLUGIN_DIR ?? "";
const REF_DIR = path.join(SRC_DIR, "backend", "src", "test", "resources", "seqref");
/** プロトンの磁気回転比（Hz/T）。プラグインの換算と同じ値。 */
const GAMMA = 42.577478518e6;
const { check, summary } = createChecker();

const tid = (page: Page, id: string) => page.getByTestId(id).last();
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });

/** 別のツールが計算した値（`名前 値…` の行）。 */
function readRef(name: string): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const line of fs.readFileSync(path.join(REF_DIR, `${name}.ref.txt`), "utf8").split("\n")) {
    const tok = line.trim().split(/\s+/);
    if (tok.length > 1 && tok[0] !== "tool") out[tok[0]] = tok.slice(1).map(Number);
  }
  return out;
}

/** 画面の数値の書式（プラグインと同じ: 1000 以上は整数、10 以上は小数 1 桁、0.1 以上は 2 桁、それ未満は有効 2 桁）。 */
function fmt(v: number): string {
  const a = Math.abs(v);
  if (a === 0) return "0";
  if (a >= 1000) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1);
  if (a >= 0.1) return v.toFixed(2);
  return v.toPrecision(2);
}

function installPlugin(): void {
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const name of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(SRC_DIR, name), path.join(dst, name));
  fs.copyFileSync(path.join(SRC_DIR, "backend", "target", "mr-recon.jar"), path.join(dst, "mr-recon.jar"));
}

/** 前回の実行で残った設定（BART の場所）を消す。残っていると「BART が無い状態」にならない。 */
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

async function main(): Promise<number> {
  if (!SRC_DIR || !fs.existsSync(path.join(SRC_DIR, "ui.js")) || !fs.existsSync(path.join(SRC_DIR, "backend", "target", "mr-recon.jar")) || !fs.existsSync(path.join(REF_DIR, "v15_gre.seq"))) {
    console.log("【未達】MR_RECON_PLUGIN_DIR に、ビルド済みのプラグイン（ui.js・backend/target/mr-recon.jar）と検査用のシーケンスファイルがありません。");
    return 2;
  }
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // 場所に日本語と空白を含める（場所の受け渡しで壊れないことも見る）。
  const work = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mr-recon-seq-")), "検査 フォルダ");
  fs.mkdirSync(work, { recursive: true });
  const copy = (name: string, as = name): string => {
    const dst = path.join(work, as);
    fs.copyFileSync(path.join(REF_DIR, name), dst);
    return dst;
  };
  const gre15 = copy("v15_gre.seq", "グラジエントエコー 15.seq");
  const gre14 = copy("v14_gre.seq");
  const radial = copy("v15_radial_explicit.seq");
  const text15 = fs.readFileSync(gre15, "utf8");
  const write = (name: string, body: string | Buffer): string => {
    const p = path.join(work, name);
    fs.writeFileSync(p, body);
    return p;
  };
  const edited = write("edited.seq", `# edited\n${text15}`);
  const old = write("old.seq", text15.replace("minor 5", "minor 3"));
  const truncated = write("truncated.seq", text15.slice(0, text15.indexOf("[SHAPES]") + 200));
  const binary = write("binary.seq", Buffer.concat([Buffer.from(text15.slice(0, 40)), Buffer.from([0, 1, 2, 3]), Buffer.from(text15.slice(40))]));
  // データ収集を 2500 回に増やしたファイル（軌跡は 2000 本までなので、間引かれる）。
  const at = text15.indexOf("[BLOCKS]") + 9;
  const end = text15.indexOf("\n\n", at);
  const five = text15.slice(at, end).split("\n").slice(0, 5);
  let blocks = "";
  for (let r = 0; r < 2500; r++) {
    five.forEach((line, i) => {
      const tok = line.trim().split(/\s+/);
      tok[0] = String(5 * r + i + 1);
      blocks += `${tok.join(" ")}\n`;
    });
  }
  const many = write("many.seq", text15.slice(0, at) + blocks + text15.slice(end + 1));

  installPlugin();
  console.log(`前回の設定の掃除: ${removeLeftoverSettings()} 件`);

  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    const pick = (file: string) =>
      driver.app.evaluate(({ dialog }, p) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog;
      }, file);
    const visible = (id: string) =>
      page.evaluate((testid) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`)).some((e) => e.offsetParent !== null), id);
    /** 図の画素: 背景でない画素の数（帯ごと）と、全体のハッシュ。 */
    const canvasInfo = async (id: string, bands: number): Promise<{ counts: number[]; hash: string }> => {
      const r = await page.evaluate(
        ({ testid, n }) => {
          const all = document.querySelectorAll(`canvas[data-testid="${testid}"]`);
          const c = all[all.length - 1] as HTMLCanvasElement | undefined;
          if (!c) return null;
          const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
          const counts = Array<number>(n).fill(0);
          let sum = 0;
          for (let y = 0; y < c.height; y++) {
            const band = Math.min(n - 1, Math.floor((y / c.height) * n));
            for (let x = 0; x < c.width; x++) {
              const i = 4 * (y * c.width + x);
              if (d[i + 3] > 0 && d[i] + d[i + 1] + d[i + 2] > 200) counts[band]++;
              sum = (sum * 31 + d[i] + 3 * d[i + 1] + 7 * d[i + 2] + 11 * d[i + 3]) >>> 0;
            }
          }
          return { counts, sum };
        },
        { testid: id, n: bands },
      );
      return r ? { counts: r.counts, hash: createHash("sha1").update(String(r.sum)).digest("hex").slice(0, 8) } : { counts: [], hash: "" };
    };
    const rows = () =>
      page.evaluate(() => {
        const all = document.querySelectorAll('[data-testid="seq-file-summary"]');
        return Array.from(all[all.length - 1]?.querySelectorAll("tr") ?? [], (r) => (r.querySelector("td")?.textContent ?? "").trim());
      });
    const waitRange = (re: RegExp) =>
      page.waitForFunction(
        (src) => {
          const all = document.querySelectorAll('[data-testid="seq-file-range"]');
          return new RegExp(src).test(all[all.length - 1]?.textContent ?? "");
        },
        re.source,
        { timeout: 30_000 },
      );
    const open = async (file: string) => {
      await pick(file);
      await tid(page, "seq-file-choose").click();
    };

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await dismissUpdateNoticeWhenShown(page);
    await page.getByTestId("mainscreen-menu-plugins").click();
    await page.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
    await tid(page, "bart-bar").waitFor({ state: "visible", timeout: 30_000 });

    console.log("\n[1] BART が無い状態で、既定のまま開く");
    await tid(page, "bart-problem").waitFor({ state: "visible", timeout: 30_000 });
    check(true, "BART が見つからない状態で始まる");
    await tid(page, "open-seq").click();
    await tid(page, "seq-inputs").waitFor({ state: "visible", timeout: 10_000 });
    check(!(await visible("seq-file-inputs")), "最初は「値を入れて作る」側で、ファイルの欄は出ていない");
    await tid(page, "seq-mode-file").click();
    await tid(page, "seq-file-inputs").waitFor({ state: "visible", timeout: 10_000 });
    // BART の案内は後ろの再構成の窓にもあるので、シーケンスの窓（切り替えのボタンと同じ親）の中だけを見る。
    const bartInSeqWindow = await page.evaluate(() => {
      const all = document.querySelectorAll('[data-testid="seq-mode-file"]');
      const root = all[all.length - 1]?.parentElement?.parentElement;
      return Array.from(root?.querySelectorAll<HTMLElement>('[data-testid="bart-bar"], [data-testid="bart-problem"]') ?? []).map((e) => e.offsetParent !== null);
    });
    check(!(await visible("seq-inputs")) && bartInSeqWindow.length > 0 && bartInSeqWindow.every((v) => !v), "「ファイルを開く」に切り替えると、値の入力と BART の案内は隠れる", bartInSeqWindow);
    check((await tid(page, "seq-mode-file").getAttribute("aria-pressed")) === "true", "切り替えのボタンが、選ばれている側を示す");
    check(await tid(page, "seq-file-show").isDisabled(), "ファイルを選ぶまで［表示する］は押せない");
    await shot(page, "01-file-empty");

    await open(gre15);
    await tid(page, "seq-file-summary").waitFor({ state: "visible", timeout: 30_000 });
    const info = (await tid(page, "seq-file-info").innerText()).trim();
    check(info.includes("グラジエントエコー 15.seq") && info.includes("1.5.0"), "ファイル名（日本語・空白入り）と形式の版 1.5.0 が出る", info);
    check(/一致|match/.test(info) && !/不一致|mismatch/.test(info), "署名は一致と出る", info);
    const range0 = (await tid(page, "seq-file-range").innerText()).trim();
    check(/1–30 \/ 30/.test(range0), "範囲に触らなければ、先頭から全部（30 ブロック。RF パルス 16 回に満たない）を表示する", range0);

    // 別のツールが計算した値と、画面の要約を突き合わせる。
    const ref = readRef("v15_gre");
    const exc = ref.tExcitation;
    const tr = (exc[exc.length - 1] - exc[0]) / (exc.length - 1);
    const gmax = Math.max(...["gxV", "gyV", "gzV"].flatMap((k) => ref[k].map(Math.abs)));
    let kmax = 0;
    for (let i = 0; i < ref.kx.length; i++) kmax = Math.max(kmax, Math.hypot(ref.kx[i], ref.ky[i], ref.kz[i]));
    // エコー時間: 最初の励起から、最初のデータ収集で k が最も 0 に近い標本点まで（標本点の間は直線）。
    const per = ref.kx.length / exc.length;
    let best = 0;
    for (let i = 1; i < per; i++) if (Math.hypot(ref.kx[i], ref.ky[i]) < Math.hypot(ref.kx[best], ref.ky[best])) best = i;
    const cell = await rows();
    check(cell.length === 13, `要約は 13 行（${cell.length}）`, cell);
    check(cell[0] === `${fmt(ref.durationS[0])} s`, `全体の長さが別のツールの値と同じ（${cell[0]}）`, fmt(ref.durationS[0]));
    check(cell[1] === "30" && cell[2] === String(exc.length) && cell[3] === String(exc.length) && cell[4] === "0", `ブロック 30、RF パルス・励起 ${exc.length}、再収束 0`, cell.slice(1, 5));
    check(cell[5] === String(exc.length) && cell[6] === String(ref.kx.length), `データ収集 ${exc.length} 回、標本点 ${ref.kx.length} 個`, cell.slice(5, 7));
    check(cell[7] === "15.0°", `フリップ角は、ファイルを作ったときの設定 15°（${cell[7]}）`);
    const teScreen = Number(cell[8].replace(" ms", ""));
    const teRef = (ref.tAdc[best] - exc[0]) * 1000;
    const dwellMs = (ref.tAdc[1] - ref.tAdc[0]) * 1000;
    check(Math.abs(teScreen - teRef) <= dwellMs / 2 + 0.005, `エコー時間が、別のツールの k が最も 0 に近い標本点の時刻と、標本点の間隔の半分以内で合う（画面 ${cell[8]}、標本点 ${teRef.toFixed(3)} ms、間隔 ${dwellMs.toFixed(3)} ms）`);
    check(cell[9] === `${fmt(tr * 1000)} ms`, `励起の間隔が別のツールの値と同じ（${cell[9]}）`, fmt(tr * 1000));
    check(cell[10] === `${fmt((gmax / GAMMA) * 1000)} mT/m`, `傾斜磁場の最大が別のツールの波形の最大と同じ（${cell[10]}）`, fmt((gmax / GAMMA) * 1000));
    check(cell[12] === `${fmt(kmax)} 1/m`, `k 空間の広がりが別のツールの値と同じ（${cell[12]}）`, fmt(kmax));
    const slew = Number(cell[11].replace(" T/m/s", ""));
    check(slew > 100 && slew <= 130 * 1.0001, `スルーレートの最大は、ファイルを作ったときの上限 130 T/m/s 以下で、それに近い（${cell[11]}）`);

    const tl0 = await canvasInfo("seq-file-timeline", 5);
    check(tl0.counts.length === 5 && tl0.counts.every((n) => n > 150), `時間軸の図の 5 行（RF・Gx・Gy・Gz・収集）すべてに描かれている（行ごとの画素 ${tl0.counts.join(", ")}）`);
    const ks0 = await canvasInfo("seq-file-kspace", 1);
    check(ks0.counts[0] > 1500, `k 空間の軌跡が描かれている（画素 ${ks0.counts[0]}）`);
    check(!(await visible("seq-file-notes")), "版 1.5 の署名が合うファイルでは、注記は出ない");
    await shot(page, "02-file-shown");

    console.log("\n[2] 範囲・面・保存");
    await tid(page, "seq-file-start").fill("6");
    await tid(page, "seq-file-count").fill("5");
    await tid(page, "seq-file-show").click();
    await waitRange(/6–10 \/ 30/);
    const tl1 = await canvasInfo("seq-file-timeline", 5);
    check(tl1.hash !== tl0.hash, "範囲（6 番目から 5 ブロック＝繰り返し 1 回）を入れて［表示する］と、時間軸の図が変わる");
    check((await rows()).join("|") === cell.join("|"), "要約（ファイル全体の値）は、範囲を変えても変わらない");
    await shot(page, "03-file-range");
    await tid(page, "seq-file-next").click();
    await waitRange(/11–15 \/ 30/);
    check(true, "▶ で次の範囲（11–15）へ送れる");
    await tid(page, "seq-file-prev").click();
    await waitRange(/6–10 \/ 30/);
    await tid(page, "seq-file-prev").click();
    await waitRange(/1–5 \/ 30/);
    check(await tid(page, "seq-file-prev").isDisabled(), "◀ で先頭（1–5）まで戻ると、◀ は押せなくなる");
    await tid(page, "seq-file-start").fill("0");
    check(await tid(page, "seq-file-show").isDisabled() && (await visible("seq-file-range-error")), "範囲に 0 を入れると、［表示する］は押せず、理由が出る");
    await tid(page, "seq-file-start").fill("");
    await tid(page, "seq-file-start").focus();
    await page.keyboard.type("e");
    check(await tid(page, "seq-file-show").isDisabled(), "数でない入力（e）でも［表示する］は押せない");
    await tid(page, "seq-file-start").fill("31");
    await tid(page, "seq-file-show").click();
    await tid(page, "seq-file-failure").waitFor({ state: "visible", timeout: 30_000 });
    check(!(await visible("seq-file-summary")), "ファイルの外の範囲（31 番目から）は拒否され、前の図は残らない", (await tid(page, "seq-file-failure").innerText()).trim());

    await open(radial);
    await tid(page, "seq-file-summary").waitFor({ state: "visible", timeout: 30_000 });
    const kxy = await canvasInfo("seq-file-kspace", 1);
    await tid(page, "seq-file-plane").selectOption("xz");
    const kxz = await canvasInfo("seq-file-kspace", 1);
    check(kxz.hash !== kxy.hash && kxz.counts[0] < kxy.counts[0], `放射状のファイルで、面を kx–kz に変えると図が変わる（面内の軌跡が 1 本の線に重なる。画素 ${kxy.counts[0]} → ${kxz.counts[0]}）`);
    await shot(page, "04-file-radial-xz");
    await tid(page, "seq-file-plane").selectOption("xy");
    await shot(page, "05-file-radial");

    const saveDir = path.join(work, "save");
    fs.mkdirSync(saveDir, { recursive: true });
    await pick(saveDir);
    await tid(page, "seq-file-save-png").click();
    await tid(page, "seq-file-save-json").click();
    await page.waitForTimeout(2500);
    const png = path.join(saveDir, "sequence.png");
    const json = path.join(saveDir, "sequence-file.json");
    check(fs.existsSync(png) && fs.readFileSync(png).subarray(1, 4).toString() === "PNG" && fs.statSync(png).size > 5000, "図（PNG）が保存される", fs.existsSync(png) ? fs.statSync(png).size : "無い");
    if (fs.existsSync(png)) fs.copyFileSync(png, path.join(OUT_DIR, "06-file-saved.png"));
    const saved = fs.existsSync(json) ? (JSON.parse(fs.readFileSync(json, "utf8")) as { file?: { name?: string; version?: string }; summary?: { readouts?: number; blocks?: number } }) : null;
    const radialRows = await rows();
    check(saved?.file?.name === "v15_radial_explicit.seq" && String(saved.summary?.readouts) === radialRows[5] && String(saved.summary?.blocks) === radialRows[1], "要約（JSON）が保存され、画面の値と同じ", saved?.summary);

    console.log("\n[3] 注記");
    await open(gre14);
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="seq-file-info"]');
      return (all[all.length - 1]?.textContent ?? "").includes("1.4.2");
    }, null, { timeout: 30_000 });
    const note14 = (await visible("seq-file-notes")) ? (await tid(page, "seq-file-notes").innerText()).trim() : "";
    check(/1\.4/.test(note14), "版 1.4 のファイルでは、RF パルスをすべて励起として扱うことの注記が出る", note14.slice(0, 120));
    const cell14 = await rows();
    check(cell14[9] === cell[9] && cell14[12] === cell[12] && cell14[5] === cell[5], `版 1.4 の同じシーケンスで、励起の間隔・k 空間の広がり・データ収集の回数が版 1.5 と同じ（${cell14[9]}、${cell14[12]}、${cell14[5]}）`);
    await shot(page, "07-file-v14-note");

    await open(edited);
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="seq-file-info"]');
      return /不一致|mismatch/.test(all[all.length - 1]?.textContent ?? "");
    }, null, { timeout: 30_000 });
    check((await visible("seq-file-summary")) && (await visible("seq-file-notes")), "書き出した後に変更したファイルは、署名が不一致と出て注記が付くが、開ける");

    const t0 = Date.now();
    await open(many);
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('[data-testid="seq-file-range"]');
      return /\/ 12500/.test(all[all.length - 1]?.textContent ?? "");
    }, null, { timeout: 60_000 });
    const sec = (Date.now() - t0) / 1000;
    const manyRows = await rows();
    const rangeMany = (await tid(page, "seq-file-range").innerText()).trim();
    check(manyRows[5] === "2500" && /1–80 \/ 12500/.test(rangeMany), `データ収集 2500 回のファイル: 要約は全体（2500 回）、表示は既定の RF パルス 16 回ぶん（80 ブロック）（${sec.toFixed(1)} 秒）`, rangeMany);
    check(await visible("seq-file-notes"), "軌跡を間引いたことの注記が出る");
    await shot(page, "08-file-many");

    console.log("\n[4] 拒否");
    for (const [file, label, re] of [
      [old, "対応していない版（1.3）", /1\.4.*1\.5/],
      [truncated, "途中で切れたファイル", /./],
      [binary, "バイナリを含むファイル", /./],
    ] as [string, string, RegExp][]) {
      await open(file);
      await tid(page, "seq-file-failure").waitFor({ state: "visible", timeout: 30_000 });
      const why = (await tid(page, "seq-file-failure").innerText()).trim();
      const stale = (await visible("seq-file-summary")) || (await visible("seq-file-timeline")) || (await visible("seq-file-kspace"));
      check(re.test(why) && why.length > 8 && !/seqErr/.test(why), `${label}は、理由つきで拒否される`, why);
      check(!stale, `${label}を拒否したとき、前の図と要約が残らない`);
      if (file === old) {
        check(/[（(].*\d+[）)]/.test(why), "拒否の理由に、行の番号が付く", why);
        await shot(page, "09-file-refused");
      }
    }

    console.log("\n[5] 値を入れて作る側へ戻る");
    await tid(page, "seq-mode-make").click();
    check((await visible("seq-inputs")) && !(await visible("seq-file-inputs")) && !(await visible("seq-file-failure")), "「値を入れて作る」に戻ると、値の入力が出て、ファイルの表示は隠れる");
    await tid(page, "seq-mode-file").click();
    check(await visible("seq-file-failure"), "もう一度「ファイルを開く」にすると、直前の状態（拒否の表示）が残っている");

    console.log("\n未操作: なし（切り替え 2・ファイルを選ぶ・開始・個数・表示する・◀・▶・面・図を保存・入力値を保存を操作した）");
    console.log(`\n出力: ${OUT_DIR}`);
    return summary();
  } finally {
    await driver.stop().catch(() => undefined);
    fs.rmSync(path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID), { recursive: true, force: true });
    fs.rmSync(path.dirname(work), { recursive: true, force: true });
  }
}

main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(2); });
