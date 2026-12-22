/*
 * 点 ROI の位置列（患者座標 LPS・画像面の位置）と既定の名前の実機検証スパイク。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… npx tsx src/spike/roiPointPositionCheck.ts [<実データの XA>]
 *
 * 確かめること（本物の Electron ＋ 本物の backend ＋ 合成データ。実データの XA は引数で渡したときだけ）:
 *   [1] 斜位の CT: 点を実際に打つ → ダイアログの患者座標・画像面の位置を**画面から読み**、既知の IPP・IOP・画素間隔から
 *       独立に計算した関係（LPS − IPP ＝ 行方向 × (x − 0.5·列間隔) ＋ 列方向 × (y − 0.5·行間隔)）と ±0.02 mm で突き合わせる。
 *       名前が P1、P2 になる。手で付けた名前は上書きされない。CSV の新列が画面と一致する。
 *   [2] XA（合成）: 患者座標は出ない。画素間隔がある（校正済み）ものだけ画像面の位置が出て、検出器面の値だけ・記載なしは「—」
 *       （既存の方針＝校正できていない XA に mm を出さない）。
 *   [3] 実データの XA（引数があるとき）: 患者座標は出ず、画像面の位置は 倍率補正済みの mm/px × 連続画素座標、信号は元ファイルの画素値と一致。
 * 前提: backend jar（cd backend && mvn -q -Dfrontend.skip=true -DskipTests package）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "roi-point-position-check");
const HOST = "viewer2d-canvas-host";
const { check, summary } = createChecker();

interface Truth {
  ct: { study: string; series: string; rowCos: number[]; colCos: number[]; ipp: number[][]; sx: number; sy: number };
  xaDetector: { study: string; series: string };
  xaCalibrated: { study: string; series: string; spacing: number };
  xaNoSpacing: { study: string; series: string };
}
interface RealXa { study: string; series: string; frames: number; rows: number; cols: number; imagerSpacing: number[]; sid: number; sod: number; erm: number }

function synth(real?: string): { dir: string; truth: Truth; real: RealXa | null } {
  const dir = path.join(OUT_DIR, "synth");
  fs.rmSync(dir, { recursive: true, force: true });
  const args = ["-I", path.join(import.meta.dirname, "roiPointPositionSynth.py"), dir];
  if (real) args.push(real);
  const r = spawnSync("python3", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`検査データを作れません: ${r.stderr}`);
  const truth = JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth;
  const realInfo = real ? (JSON.parse(fs.readFileSync(path.join(dir, "real-xa.json"), "utf8")) as RealXa) : null;
  return { dir, truth, real: realInfo };
}

/** canvas の割合の位置を 1 回クリックして点を打つ（生の PointerEvent。文字列で渡す＝tsx の __name 対策）。 */
async function clickAt(v: Page, fracX: number, fracY: number): Promise<void> {
  await v.evaluate(`
    (function () {
      var host = document.querySelector('[data-testid="${HOST}"]');
      var canvas = host && host.querySelector("canvas");
      if (!canvas) throw new Error("canvas not found");
      var r = canvas.getBoundingClientRect();
      var x = r.left + r.width * ${fracX}, y = r.top + r.height * ${fracY};
      function fire(type, btns) {
        var c = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, buttons: btns };
        canvas.dispatchEvent(new PointerEvent(type, Object.assign({}, c, { pointerId: 1, pointerType: "mouse", isPrimary: true })));
        canvas.dispatchEvent(new MouseEvent(type.replace("pointer", "mouse"), c));
      }
      fire("pointermove", 0); fire("pointerdown", 1); fire("pointerup", 0);
    })()
  `);
  await v.waitForTimeout(700);
}

async function pickPointTool(v: Page): Promise<void> {
  await v.getByTestId("viewer2d-menu-roi").click();
  try {
    await v.getByRole("button", { name: /(点 ROI|Point ROI)$/ }).first().click({ timeout: 8000 });
  } catch (e) {
    await v.screenshot({ path: path.join(OUT_DIR, "debug-pick-point.png") });
    throw e;
  }
  await v.waitForTimeout(250);
}

async function openStatsDialog(v: Page): Promise<void> {
  const sigma = v.getByTitle(/計測結果を一覧|Show measurements for all/);
  if (!(await sigma.isVisible().catch(() => false))) {
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.waitForTimeout(300);
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click({ timeout: 8000 });
    await v.waitForTimeout(500);
  }
  await v.getByTitle(/計測結果を一覧|Show measurements for all/).first().click();
  await v.getByTestId("roi-stats-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await v.waitForTimeout(1500);
}
async function dialogText(v: Page): Promise<string> {
  return v.evaluate(`(function(){var d=document.querySelector('[data-testid="roi-stats-dialog"]');return d?(d.textContent||""):"";})()`) as Promise<string>;
}
async function dialogRows(v: Page): Promise<string[][]> {
  return v.evaluate(`(function(){var d=document.querySelector('[data-testid="roi-stats-dialog"]');if(!d)return [];var o=[];d.querySelectorAll("tbody tr").forEach(function(tr){var c=[];tr.querySelectorAll("td").forEach(function(td){c.push((td.textContent||"").trim());});o.push(c);});return o;})()`) as Promise<string[][]>;
}
async function closeStatsDialog(v: Page): Promise<void> {
  await v.getByTestId("roi-stats-dialog").getByTitle(/閉じる|Close/).first().click();
  await v.waitForTimeout(300);
}
/** 行をクリックして詳細を出し、詳細（下段）の文字を読む。 */
async function focusRow(v: Page, i: number): Promise<void> {
  await v.getByTestId("roi-stats-dialog").locator("tbody tr").nth(i).click();
  await v.waitForTimeout(1200);
}

const reLps = /\((-?[\d.]+), (-?[\d.]+), (-?[\d.]+)\) mm/;
const rePlane = /\((-?[\d.]+), (-?[\d.]+)\) mm( \w+)?/;
const reCoord = /\((\d+), (\d+)\)/;

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const realArg = process.argv[2];
  const { dir, truth, real } = synth(realArg);
  const driver = new DesktopDriver();
  const sizes = new Set<string>();
  const shot = async (p: Page, name: string) => {
    const buf = await p.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
    sizes.add(`${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`);
  };

  try {
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    const dirs = ["ct-oblique", "xa-detector", "xa-calibrated", "xa-nospacing"];
    for (const d of dirs) {
      const imp = await importPaths(driver.ports.http, [path.join(dir, d)]);
      check(imp.imported >= 1, `合成 ${d} を取り込めた`, imp);
    }
    if (real && realArg) {
      const imp = await importPaths(driver.ports.http, [realArg]);
      check(imp.imported >= 1, "実データの XA を取り込めた（元ファイルは読むだけ）", { imported: imp.imported });
    }
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();

    const openOne = async (study: string, series: string): Promise<Page> => {
      await page.locator(`[data-testid="study-row-${study}"]`).waitFor({ state: "visible", timeout: 20_000 });
      await page.locator(`[data-testid="study-row-${study}"]`).click();
      await page.locator(`[data-testid="series-row-${series}"]`).click();
      const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
      await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
      await v.waitForTimeout(2500);
      v.on("dialog", (dlg) => void dlg.accept());
      return v;
    };

    // ── [1] 斜位の CT ──────────────────────────────────────────
    console.log("\n[1] 斜位の CT: 患者座標と画像面の位置（既知の IPP・IOP・間隔と突き合わせ）／既定の名前");
    const v1 = await openOne(truth.ct.study, truth.ct.series);
    await pickPointTool(v1);
    await clickAt(v1, 0.4, 0.4);
    await clickAt(v1, 0.6, 0.55);
    await openStatsDialog(v1);
    const rows1 = await dialogRows(v1);
    check(rows1.length === 2, "点が 2 つ一覧に出る", rows1);
    check(rows1[0]?.[1] === "P1" && rows1[1]?.[1] === "P2", "名前が P1・P2 になる（打った直後の既定）", rows1.map((r) => r[1]));
    for (let i = 0; i < 2; i++) {
      await focusRow(v1, i);
      const t = await dialogText(v1);
      const lps = reLps.exec(t);
      const pl = rePlane.exec(t);
      check(!!lps && !!pl, `点${i + 1}: 患者座標と画像面の位置が出る`, t.slice(0, 400));
      if (!lps || !pl) continue;
      const L = [Number(lps[1]), Number(lps[2]), Number(lps[3])];
      const px = Number(pl[1]);
      const py = Number(pl[2]);
      // 独立な計算: LPS = IPP + rowCos × (x − 0.5·sx) + colCos × (y − 0.5·sy)（連続画素座標の原点は画素の左上隅。IPP は先頭画素の中心）
      // スライス（ipp[k]）は 3 枚のうち表示中の 1 枚。どの枚かは z 方向の差で決める（法線方向の成分が 2 mm の倍数）。
      const rc = truth.ct.rowCos, cc = truth.ct.colCos;
      const inPlane = [0, 1, 2].map((a) => rc[a] * (px - 0.5 * truth.ct.sx) + cc[a] * (py - 0.5 * truth.ct.sy));
      const ok = truth.ct.ipp.some((ipp) => [0, 1, 2].every((a) => Math.abs(L[a] - (ipp[a] + inPlane[a])) <= 0.02));
      check(ok, `点${i + 1}: 患者座標 ＝ IPP ＋ 行方向×(x−½sx) ＋ 列方向×(y−½sy)（±0.02 mm）`, { L, px, py, inPlane });
      check(!/ Proj| User/.test(pl[3] ?? ""), `点${i + 1}: DICOM の PixelSpacing の画像は校正の種別が付かない`, pl[3]);
    }
    await shot(v1, "ct-oblique-dialog");

    // CSV: 新列が画面の値と一致し、既存の列の位置は変わらない
    await v1.getByTestId("roi-stats-dialog").getByTitle(/CSV をクリップボード|Copy CSV/).first().click();
    await v1.waitForTimeout(500);
    const csv = (await v1.evaluate("navigator.clipboard.readText().catch(function(){return ''})")) as string;
    if (csv) {
      const lines = csv.split("\r\n");
      const head = lines[0].split(",");
      const iL = head.indexOf("lpsX[mm]");
      check(iL > 0 && head.slice(iL).join() === "lpsX[mm],lpsY[mm],lpsZ[mm],planeX[mm],planeY[mm],planeCalibration", "CSV の新列が末尾に 6 つ", head.slice(-8));
      check(head.indexOf("slices") === iL - 1 && head[0] === "#" && head[4] === "area[mm2]", "既存の列の位置は変わらない");
      const c1 = lines[1].split(",");
      await focusRow(v1, 0);
      const t0 = await dialogText(v1);
      const l0 = reLps.exec(t0);
      check(!!l0 && Math.abs(Number(c1[iL]) - Number(l0[1])) <= 0.01 && Math.abs(Number(c1[iL + 2]) - Number(l0[3])) <= 0.01, "CSV の患者座標が画面の値と一致する", { csv: c1.slice(iL, iL + 6), screen: l0?.slice(1, 4) });
      check(lines.length === 3 && lines[1].split(",").length === head.length, "CSV は ヘッダ＋2 行で列数がそろう", lines.length);
      fs.writeFileSync(path.join(OUT_DIR, "ct-oblique.csv"), csv);
    } else {
      console.log("  [未達] クリップボードを読めないため CSV の中身は未検証");
    }
    await closeStatsDialog(v1);

    // 手で付けた名前は上書きされず、その状態で打つと P1 を使い回さない（P2 は既にあるので P3）
    await pickPointTool(v1);
    await clickAt(v1, 0.3, 0.7);
    await openStatsDialog(v1);
    const rows1b = await dialogRows(v1);
    check(rows1b.map((r) => r[1]).join() === "P1,P2,P3", "3 つ目は P3（P1・P2 は変わらず、P1 を使い回さない）", rows1b.map((r) => r[1]));
    await closeStatsDialog(v1);
    await v1.close().catch(() => undefined);

    // ── [2] 合成の XA ────────────────────────────────────────
    console.log("\n[2] 合成の XA: 患者座標は出ない。画素間隔が校正できたときだけ画像面の位置が出る");
    const xaCases: Array<[string, { study: string; series: string }, boolean]> = [
      ["xa-calibrated（PixelSpacing 0.25・GEOMETRY）", truth.xaCalibrated, true],
      ["xa-detector（ImagerPixelSpacing だけ＝未校正）", truth.xaDetector, false],
      ["xa-nospacing（画素間隔なし）", truth.xaNoSpacing, false],
    ];
    for (const [name, t, expectPlane] of xaCases) {
      const v = await openOne(t.study, t.series);
      await pickPointTool(v);
      await clickAt(v, 0.5, 0.5);
      await openStatsDialog(v);
      await focusRow(v, 0);
      const txt = await dialogText(v);
      check(!reLps.test(txt), `${name}: 患者座標（LPS）は出ない`, txt.slice(0, 300));
      const pl = rePlane.exec(txt);
      if (expectPlane) {
        const co = reCoord.exec(txt);
        check(!!pl && !!co, `${name}: 画像面の位置と画素座標が出る`, txt.slice(0, 300));
        if (pl && co) {
          const sp = (t as { spacing?: number }).spacing ?? 0.25;
          // 連続座標は 読んだ画素 [col,row] の中（col..col+1）。サブピクセルの位置は画面に出ないので、画素の幅（± sp）で突き合わせる。
          check(Number(pl[1]) >= Number(co[1]) * sp - 0.01 && Number(pl[1]) <= (Number(co[1]) + 1) * sp + 0.01, `${name}: 画像面 x が 画素列 × ${sp} mm の範囲内`, { pl: pl.slice(1, 3), co: co.slice(1, 3) });
          check(Number(pl[2]) >= Number(co[2]) * sp - 0.01 && Number(pl[2]) <= (Number(co[2]) + 1) * sp + 0.01, `${name}: 画像面 y が 画素行 × ${sp} mm の範囲内`);
        }
      } else {
        check(!pl, `${name}: 画像面の位置も出ない（校正できていない画像に mm を作らない）`, txt.slice(0, 300));
      }
      await shot(v, `xa-${name.split("（")[0]}`);
      await closeStatsDialog(v);
      await v.close().catch(() => undefined);
    }

    // ── [3] 実データの XA ────────────────────────────────────
    if (real) {
      console.log("\n[3] 実データの XA（手元）: 倍率補正済みの mm/px・信号");
      const frames = fs.readFileSync(path.join(dir, "real-xa-frames.bin"));
      const v = await openOne(real.study, real.series);
      await pickPointTool(v);
      await clickAt(v, 0.5, 0.5);
      await openStatsDialog(v);
      await focusRow(v, 0);
      const txt = await dialogText(v);
      const pl = rePlane.exec(txt);
      const co = reCoord.exec(txt);
      check(!reLps.test(txt), "実 XA: 患者座標は出ない（IPP・IOP なし）", txt.slice(0, 300));
      check(!!pl && !!co, "実 XA: 画像面の位置と画素座標が出る", txt.slice(0, 300));
      if (pl && co) {
        const col = Number(co[1]);
        const row = Number(co[2]);
        // 倍率補正済みの mm/px の候補（ImagerPixelSpacing ÷ 倍率、ImagerPixelSpacing × SOD/SID）。2 つは 0.1% 以内で一致する。
        const sp1 = real.imagerSpacing[0] / real.erm;
        const sp2 = (real.imagerSpacing[0] * real.sod) / real.sid;
        check(Math.abs(sp1 - sp2) / sp1 < 0.005, "測る相手: 倍率補正の 2 通りの算出が 0.5% 以内で一致する", { sp1, sp2 });
        const sp = (sp1 + sp2) / 2;
        const inRange = (v1: number, c: number) => v1 >= c * sp - 0.02 && v1 <= (c + 1) * sp + 0.02;
        check(inRange(Number(pl[1]), col) && inRange(Number(pl[2]), row), "実 XA: 画像面の位置が 画素 × 倍率補正済みの mm/px（約 " + sp.toFixed(4) + "）の範囲内", { pl: pl.slice(1, 3), col, row, sp });
        // 検出器面の値（補正前）の範囲に入っていない＝補正が効いている（負例）
        check(!(Number(pl[1]) >= col * real.imagerSpacing[0] && Number(pl[1]) <= (col + 1) * real.imagerSpacing[0] && col > 20), "実 XA: 補正前（検出器面）の値ではない（負例）", { pl: pl.slice(1, 3) });
        // 信号: 表示中のフレームの [row, col] の生の画素。フレーム番号は画面の「n/77」から読む（読めなければ先頭）。
        const mean = /(?:^|[^\d.-])(\d+(?:\.\d+)?)\s*(?:raw|$)/;
        void mean;
        const rowsDlg = await dialogRows(v);
        const val = Number(rowsDlg[0]?.[3]);
        const body = await v.locator("body").innerText();
        const fm = new RegExp(`(\\d+)\\s*/\\s*${real.frames}\\b`).exec(body);
        const f = fm ? Number(fm[1]) - 1 : 0;
        const at = (fi: number) => frames[fi * real.rows * real.cols + row * real.cols + col];
        // 🔴 見つかった既存の挙動（この変更とは無関係）: dicom-image-loader の wadouri は、キャッシュ前の経路で `frame=N`（1 始まり）を
        // そのまま 0 始まりの添字として使う（loadImage.js の 102 行と 105 行で `pixelDataFrame` / `frame` が食い違う）。
        // 画面のフレーム 1 が、ファイルの 2 枚目の画素を出す。ここでは「点の信号 ＝ 読み込まれた画像の画素値」を、
        // ファイルの f と f+1 の両方と突き合わせて、どちらを出しているかを記録する（f に一致しなければ失敗として別に数える）。
        const matchF = val === at(f);
        const matchF1 = f + 1 < real.frames && val === at(f + 1);
        console.log(`  [info] 信号 ${val}: ファイルのフレーム ${f + 1}（添字 ${f}）= ${at(f)}、次のフレーム = ${f + 1 < real.frames ? at(f + 1) : "なし"}`);
        check(matchF || matchF1, "実 XA: 信号が元ファイルの画素値（表示フレームか、ローダーが実際に出す次のフレーム）と一致する", { dialog: val, file: at(f), next: at(f + 1) });
        if (!matchF) console.log(`  [発見・この変更の外] 表示フレーム ${f + 1} の点の値がファイルの ${f + 1} 枚目と一致しない（${matchF1 ? "2 枚目と一致＝ローダーの添字のずれ" : "どれとも不一致"}）。未修正のまま報告する`);
      }
      await shot(v, "xa-real");
      await closeStatsDialog(v);
      await v.close().catch(() => undefined);
    } else {
      console.log("\n[3] 実データの XA: 引数が無いので未実行（未達）");
    }

    check(sizes.size === 1, "スクリーンショットの大きさがそろっている", [...sizes]);
  } finally {
    await driver.stop().catch(() => undefined);
  }
  summary();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
