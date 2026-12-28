/*
 * Computed DWI プラグイン: Siemens の DWI の b 値の読み取りと、ADC を 0 に切った画素の明記の実アプリ検証。
 * 公開データ（TCIA CPTAC-PDA）を使う。1 つの系列に 3 つの b 値が入っている。選択欄は**触らない既定の経路**で通す。
 *
 * 実行:  cd automator && CDWI_SIEMENS=<例のフォルダが並ぶ場所> CDWI_PLUGIN_DIR=<プラグイン> npx tsx src/spike/cdwiSiemensCheck.ts
 *        （プラグインの ui.js を先にビルドしておく。backend の jar を作り直しておく）
 * 確かめること:
 *   1. 表示中の系列（b50・400・800 が 1 系列）が既定で入り、b 値が 50・400・800、出所が Siemens の私的タグと出る
 *      自動の追加の途中で追加ボタンを押しても、同じ系列は 2 回入らない（間に合わなければ未達）
 *   2. 既定のまま計算 → 点 ROI の各 b の値が、ファイルから独立に読んだ「その b の画像」の画素値と一致（組と b 値の対応）
 *      信号は b が大きいほど小さい（対応が入れ替わっていれば落ちる）
 *   3. ADC を 0 に切った画素数が画面に出て、ファイルから独立に数えた値と一致
 *   4. 装置の ADC マップとの比（記録のみ。装置は 3 点から作るので基準は置かない）
 *   5. cDWI・sADC を保存し、説明（DerivationDescription）に 0 に切ったことと件数がある
 *   6. 装置の ADC マップを足す → b 値は読まず、理由が出る
 *   7. 型が不明（VR = UN）と書かれた機種の DWI を足す → b 値 0・500・1000 と出る
 * 入力が無ければ「未達」で終了コード 2。データはリポジトリに入れない。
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
let pending = 0;
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "cdwi-siemens-check");
const PLUGIN_ID = "vis-computed-dwi";
const PLUGIN_DIR = process.env.CDWI_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-next-plugin-computed-dwi");
const ROOT = process.env.CDWI_SIEMENS;
/** 例: 主に使う例（b 値のタグが IS）と、型が不明（UN）と書かれた機種の例。 */
const CASE_MAIN = "C3L-02610";
const CASE_UN = "C3N-01897";
const SIEMENS = "Siemens (0019,100C)";

function tag(b: Buffer, t: number[], vr: string): string | null {
  const at = b.indexOf(Buffer.from([...t, ...Buffer.from(vr, "latin1")]));
  if (at < 0) return null;
  return b.toString("latin1", at + 8, at + 8 + b.readUInt16LE(at + 6)).trim().replace(/\0/g, "");
}
interface Slice { z: number; b: number | null; px: Float32Array; rows: number; cols: number; uid: string }
/** 非圧縮 Explicit VR LE の最小読み取り。b は (0019,100C)（IS）。 */
function readDir(dir: string): Slice[] {
  return fs.readdirSync(dir).sort().map((f) => {
    const buf = fs.readFileSync(path.join(dir, f));
    const head = buf.subarray(0, 20000);
    const us = (e: number) => head.readUInt16LE(head.indexOf(Buffer.from([0x28, 0, e, 0, 0x55, 0x53])) + 8);
    const rows = us(0x10), cols = us(0x11);
    const z = Math.round(Number(tag(head, [0x20, 0, 0x32, 0], "DS")!.split("\\")[2]) * 100) / 100;
    const slope = Number(tag(head, [0x28, 0, 0x53, 0x10], "DS") ?? "1");
    const icpt = Number(tag(head, [0x28, 0, 0x52, 0x10], "DS") ?? "0");
    const bs = tag(head, [0x19, 0, 0x0c, 0x10], "IS");
    const n = rows * cols;
    const px = new Float32Array(n);
    for (let i = 0; i < n; i++) px[i] = buf.readUInt16LE(buf.length - n * 2 + i * 2) * slope + icpt;
    return { z, b: bs === null ? null : Number(bs), px, rows, cols, uid: tag(head, [0x20, 0, 0x0e, 0], "UI") ?? "" };
  });
}
const findDir = (c: string, re: RegExp): string => {
  const hit = fs.readdirSync(path.join(ROOT!, c)).filter((s) => re.test(s));
  if (hit.length !== 1) throw new Error(`${c}: ${re} に当たる系列が ${hit.length} 件`);
  return path.join(ROOT!, c, hit[0]);
};
const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];
const park = (p: Page) => p.evaluate(`(function(){ var w = document.querySelector('.graphy-plugin-window'); w.style.left = (window.innerWidth - 40) + 'px'; w.style.top = (window.innerHeight - 40) + 'px'; })()`);
const unpark = (p: Page) => p.evaluate(`(function(){ var w = document.querySelector('.graphy-plugin-window'); w.style.left = '20px'; w.style.top = '20px'; })()`);

async function main(): Promise<number> {
  if (!ROOT || !fs.existsSync(path.join(ROOT, CASE_MAIN)) || !fs.existsSync(path.join(PLUGIN_DIR, "ui.js"))) {
    console.log("【未達】入力が足りません（CDWI_SIEMENS / プラグインの ui.js）。合格ではありません。");
    return 2;
  }
  const uiTime = fs.statSync(path.join(PLUGIN_DIR, "ui.js")).mtimeMs;
  const srcTime = Math.max(...fs.readdirSync(path.join(PLUGIN_DIR, "src"), { recursive: true }).map((f) => fs.statSync(path.join(PLUGIN_DIR, "src", String(f))).mtimeMs));
  if (uiTime < srcTime) throw new Error("ui.js がソースより古い。プラグインで npm run build を実行してください");
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, n), path.join(dst, n));

  const dwiDir = findDir(CASE_MAIN, /TRACEW/), adcDir = findDir(CASE_MAIN, /_ADC_/);
  const unDir = fs.existsSync(path.join(ROOT, CASE_UN)) ? findDir(CASE_UN, /diff.*tra_\d+$/) : null;
  const dwi = readDir(dwiDir), devAdc = readDir(adcDir);
  const dwiUid = dwi[0].uid, adcUid = devAdc[0].uid;
  const zs = [...new Set(dwi.map((s) => s.z))].sort((a, b) => a - b);
  const { rows: NY, cols: NX } = dwi[0];
  const at = (b: number, z: number) => dwi.find((s) => s.b === b && s.z === z)!.px;

  const driver = new DesktopDriver();
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [dwiDir, adcDir, ...(unDir ? [unDir] : [])]);
    check(imp.failed === 0 && imp.imported === dwi.length + devAdc.length + (unDir ? fs.readdirSync(unDir).length : 0), "（前提）DWI と装置の ADC マップを取り込めた", imp);
    const base = `http://localhost:${driver.ports.http}`;
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[];
    let studyUid = "", unStudy = "", unUid = "";
    for (const st of studies) {
      const ss = (await (await fetch(`${base}/api/studies/${st.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string }[];
      if (ss.some((s) => s.seriesInstanceUid === dwiUid)) studyUid = st.studyInstanceUid;
      else { unStudy = st.studyInstanceUid; unUid = ss[0]?.seriesInstanceUid ?? ""; }
    }
    check(studyUid !== "", "（前提）取り込んだ検査が一覧にある");

    const mainPage = driver.page;
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await mainPage.reload({ waitUntil: "domcontentloaded" });
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(mainPage, createStepRecorder());
    // 先頭の検査が目当ての検査でなければ、目当ての検査を選び直す（同じ行をもう一度押すと選択が外れる）
    const seriesRow = mainPage.locator(`[data-testid="series-row-${dwiUid}"]`);
    if (!(await seriesRow.waitFor({ state: "visible", timeout: 8_000 }).then(() => true, () => false))) {
      await mainPage.locator(`[data-testid="study-row-${studyUid}"]`).click();
      await seriesRow.waitFor({ state: "visible", timeout: 15_000 });
    }
    await mainPage.locator(`[data-testid="series-row-${dwiUid}"]`).click();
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
    const errors: string[] = [];
    viewer.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 300)); });

    console.log("\n[1] 既定で入る入力（1 系列に 3 つの b 値）");
    await viewer.getByTestId("viewer2d-menu-analysis").click();
    await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
    await viewer.locator("#cdwi-run").waitFor({ state: "visible", timeout: 15_000 });
    // 窓を開くと表示中の系列が自動で入る。その読み取りが終わる前に追加ボタンを押しても、同じ系列は 2 回入らない。
    const rowsAtClick = await viewer.evaluate(`(function(){
      var n = document.querySelectorAll('[data-testid="input-row"]').length;
      var b = document.querySelector('[data-testid="add-current"]');
      b.click(); b.click();
      return n;
    })()`) as number;
    await viewer.waitForFunction(() => document.querySelectorAll('[data-testid="input-row"]').length >= 3, undefined, { timeout: 60_000 }).catch(() => undefined);
    await viewer.waitForTimeout(3000);
    const rowsAfter = await viewer.locator('[data-testid="input-row"]').count();
    if (rowsAtClick > 0) {
      pending++;
      console.log(`  [未達] 追加ボタンを押す前に自動の追加が終わっていた（${rowsAtClick} 行）ので、押し直しの検査になっていない`);
    } else {
      check(rowsAfter === 3, "🔴 自動の追加の途中で［表示中のシリーズを追加］を押しても、同じ系列は 2 回入らない（3 行のまま）", rowsAfter);
    }
    const inputRows = async () => (await viewer.evaluate(`Array.from(document.querySelectorAll('[data-testid="input-row"]')).map(function(r){return [r.querySelector('input').value, r.querySelector('.cd-src').textContent, r.querySelector('.cd-lbl').textContent]})`)) as string[][];
    let rowsIn = await inputRows();
    console.log(`  入力: ${JSON.stringify(rowsIn)}`);
    check(rowsIn.length === 3, "入力が 3 つ（1 系列の 3 つの組）", rowsIn.length);
    check(JSON.stringify(rowsIn.map((r) => r[0])) === JSON.stringify(["50", "400", "800"]), "🔴 b 値が 50・400・800 と読める（手入力の欄が空でない）", rowsIn.map((r) => r[0]));
    check(rowsIn.every((r) => r[1].startsWith(SIEMENS)), "出所が Siemens の私的タグと出る", rowsIn.map((r) => r[1]));
    await viewer.screenshot({ path: path.join(OUT_DIR, "1-inputs.png") });

    console.log("\n[2] 既定のまま計算（選択欄は触らない）");
    check((await viewer.getByTestId("filter").inputValue()) === "None" && !(await viewer.getByTestId("clip").isChecked()), "（前提）前処理は既定でなし");
    const waitDone = () => viewer.waitForFunction(
      () => /計算しました|表示を切り替えました|開けません|ください|必要|できません|置けません/.test(document.querySelector('[data-testid="status"]')?.textContent ?? "") && !document.querySelector('[data-testid="run"]')?.hasAttribute("disabled"),
      undefined, { timeout: 240_000 });
    await viewer.getByTestId("run").click();
    await waitDone();
    await viewer.waitForFunction(() => document.querySelector('[data-testid="graph-caption"]')?.getAttribute("data-live-points") === "5", undefined, { timeout: 60_000 }).catch(() => undefined);
    await viewer.waitForTimeout(2500);
    const status = (await viewer.getByTestId("status").textContent()) ?? "";
    console.log(`  status: ${status}`);
    check(status.includes("計算しました") && /b=50/.test(status) && /b=800/.test(status), "計算が完了する（基準は b=50 と b=800）", status);
    const head = (await viewer.evaluate(`Array.from(document.querySelectorAll('[data-testid="stats-table"] thead th')).map(function(t){return t.textContent})`)) as string[];
    const table = (await viewer.evaluate(`Array.from(document.querySelectorAll('[data-testid="stats-table"] tbody tr')).map(function(tr){return Array.from(tr.children).map(function(td){return (td.textContent||'').trim()})})`)) as string[][];
    console.log(`  信号減衰の表: ${JSON.stringify(head)} ${JSON.stringify(table)}`);
    const colOf = (b: number) => head.findIndex((h) => new RegExp(`b\\s*=?\\s*${b}(\\D|$)`).test(h));
    const cols = [50, 400, 800].map(colOf);
    check(cols.every((c) => c >= 0), "信号減衰の表に b=50・400・800 の列がある", head);
    // スライスの番号と位置の対応は、昇順・降順の両方を試して、5 点すべてが合う向きがあることを見る
    let best = { dir: "", n: 0, order: 0 };
    for (const dir of ["昇順", "降順"]) {
      const zz = dir === "昇順" ? zs : [...zs].reverse();
      let n = 0, order = 0;
      for (const r of table) {
        const m = /\((\d+), (\d+)\) z(\d+)/.exec(r[1]);
        if (!m) continue;
        const k = Number(m[2]) * NX + Number(m[1]), z = zz[Number(m[3]) - 1];
        const want = [50, 400, 800].map((b) => at(b, z)[k]);
        const got = cols.map((c) => Number(r[c]));
        if (got.every((g, i) => Math.abs(g - want[i]) <= 1e-3 * Math.abs(want[i]) + 0.01)) n++;
        if (got[0] > got[1] && got[1] > got[2]) order++;
      }
      if (n > best.n) best = { dir, n, order };
    }
    console.log(`  スライスの並び: ${best.dir}、一致 ${best.n}/${table.length}、b の順に信号が下がる点 ${best.order}/${table.length}`);
    check(table.length === 5 && best.n === 5, "🔴 5 点とも、各 b の値が「ファイルのその b の画像」の画素値と一致（組と b 値の対応が正しい）", best);
    check(best.order >= 4, "信号は b が大きいほど小さい（5 点中 4 点以上）", best.order);

    console.log("\n[3] ADC を 0 に切った画素数");
    let clampWant = 0, valid = 0;
    const mine: number[] = [], dev: number[] = [];
    for (const z of zs) {
      const a = at(50, z), b = at(800, z), d = devAdc.find((s) => s.z === z)?.px;
      const max = a.reduce((m, v) => Math.max(m, v), 0);
      for (let k = 0; k < a.length; k++) {
        if (!(a[k] > 0) || !(b[k] > 0)) continue;
        valid++;
        if (b[k] > a[k]) clampWant++;
        if (d && a[k] > 0.15 * max && d[k] > 0 && b[k] < a[k]) { mine.push(Math.log(a[k] / b[k]) / 750); dev.push(d[k]); }
      }
    }
    const notes = (await viewer.evaluate(`Array.from(document.querySelectorAll('[data-testid="note"]')).map(function(n){return n.textContent})`)) as string[];
    console.log(`  注記: ${JSON.stringify(notes)}`);
    console.log(`  独立に数えた値: 0 に切る画素 ${clampWant} / 有効 ${valid}（${((100 * clampWant) / valid).toFixed(2)}%）`);
    const shown = Number(/0 に切りました: (\d+) 画素/.exec(notes[0] ?? "")?.[1] ?? -1);
    check(clampWant > 0, "（前提）このデータに、高 b の信号が低 b より大きい画素が実在する", clampWant);
    check(notes.length === 1 && shown === clampWant, `🔴 画面の件数（${shown}）が、ファイルから独立に数えた値（${clampWant}）と一致`, notes);
    check(/cDWI/.test(notes[0] ?? ""), "cDWI への影響（低 b の信号のまま）も書いてある");
    await unpark(viewer);
    await viewer.waitForTimeout(400);
    await viewer.getByTestId("note").first().scrollIntoViewIfNeeded();
    await viewer.screenshot({ path: path.join(OUT_DIR, "3-note.png") });

    console.log("\n[4] 装置の ADC マップとの比（記録のみ）");
    if (mine.length > 0) {
      const ratio = median(mine.map((m, i) => (m * 1e6) / dev[i]));
      console.log(`  【記録】b50・b800 の 2 点の ADC ÷ 装置の ADC マップ（10⁻⁶ mm²/s と仮定）の中央値 = ${ratio.toFixed(3)}（${mine.length} 画素。装置は 3 点から作るので基準は置かない）`);
    } else console.log("  【記録】比べられる画素が無い");

    console.log("\n[5] 保存の説明");
    const tagsOf = async (st: string, se: string): Promise<{ tag: string; value: string }[]> => {
      const sops = (await (await fetch(`${base}/api/studies/${st}/series/${se}/instances`)).json()) as { sopInstanceUid: string }[];
      return (await (await fetch(`${base}/api/studies/${st}/series/${se}/instances/${sops[0].sopInstanceUid}/tags`)).json()) as { tag: string; value: string }[];
    };
    const listSeries = async () => (await (await fetch(`${base}/api/studies/${studyUid}/series`)).json()) as { seriesInstanceUid: string; seriesDescription?: string; numberOfInstances?: number }[];
    const before = new Set((await listSeries()).map((x) => x.seriesInstanceUid));
    const saveOne = async (kind: string) => {
      await viewer.getByTestId(`save-${kind}`).click();
      await viewer.waitForTimeout(1500);
      if (await viewer.getByTestId("plugin-save-confirm").isVisible().catch(() => false)) await viewer.getByTestId("plugin-save-confirm-button").click();
      await viewer.waitForFunction(() => /保存しました|保存できません|キャンセル/.test(document.querySelector('[data-testid="status"]')?.textContent ?? ""), undefined, { timeout: 90_000 });
      const t = (await viewer.getByTestId("status").textContent()) ?? "";
      check(new RegExp(`保存しました（${zs.length} 枚）`).test(t), `${kind} を保存できた（${zs.length} 枚）`, t);
      check((await viewer.locator('[data-testid="note"]').count()) >= 1, `${kind} の保存後も、0 に切った件数の注記が残る`);
    };
    await saveOne("cdwi");
    await viewer.getByTestId("mode-vmre").click();
    await waitDone();
    await viewer.waitForTimeout(1500);
    const notesV = (await viewer.evaluate(`Array.from(document.querySelectorAll('[data-testid="note"]')).map(function(n){return n.textContent})`)) as string[];
    console.log(`  vMRE の注記: ${JSON.stringify(notesV)}`);
    const sadcShown = Number(/sADC.*: (\d+) 画素/.exec(notesV.find((n) => /^sADC/.test(n)) ?? "")?.[1] ?? -1);
    check(notesV.length === 2 && sadcShown > 0, "vMRE の画面では、sADC を 0 に切った件数も出る", notesV);
    await saveOne("sadc");
    let added: { seriesInstanceUid: string; seriesDescription?: string; numberOfInstances?: number }[] = [];
    for (let i = 0; i < 40; i++) {
      added = (await listSeries()).filter((x) => !before.has(x.seriesInstanceUid));
      if (added.length === 2 && added.every((x) => x.numberOfInstances === zs.length)) break;
      await viewer.waitForTimeout(500);
    }
    check(added.length === 2, "派生の系列が 2 本増えた", added.map((a) => a.seriesDescription));
    for (const a of added) {
      const desc = (await tagsOf(studyUid, a.seriesInstanceUid)).find((r) => r.tag === "(0008,2111)")?.value ?? "";
      console.log(`  ${a.seriesDescription}: ${desc.slice(0, 260)}`);
      if (/Computed DWI/.test(a.seriesDescription ?? "")) {
        check(Number(/Negative ADC set to 0 before synthesis \((\d+) voxels/.exec(desc)?.[1] ?? -1) === clampWant, "🔴 保存した cDWI の説明に、ADC を 0 に切ったことと件数がある（保存物を読み戻した）", desc);
      } else {
        check(Number(/negative values set to 0 \((\d+) voxels\)/.exec(desc)?.[1] ?? -1) === sadcShown, "🔴 保存した sADC の説明に、0 に切ったことと件数がある（保存物を読み戻した）", desc);
      }
      check(desc.includes(SIEMENS), "説明に b 値の出所（Siemens の私的タグ）が残る", desc.slice(0, 200));
    }

    console.log("\n[6] 装置の ADC マップを足す");
    const pick = async (st: string, se: string) => {
      await viewer.getByRole("button", { name: /保管庫から追加/ }).click();
      await viewer.getByTestId("pickseries-dialog").last().waitFor({ state: "visible", timeout: 20_000 });
      const top = (id: string) => viewer.getByTestId(id).last();
      await top(`pickseries-study-${st}`).waitFor({ state: "visible", timeout: 20_000 });
      if ((await top(`pickseries-series-check-${se}`).count()) === 0) await top(`pickseries-expand-${st}`).click();
      await top(`pickseries-series-check-${se}`).check();
      await top("pickseries-ok").click();
    };
    await pick(studyUid, adcUid);
    await viewer.waitForFunction(() => document.querySelectorAll('[data-testid="input-row"]').length >= 4, undefined, { timeout: 30_000 }).catch(() => undefined);
    rowsIn = await inputRows();
    const mapRow = rowsIn[3];
    console.log(`  足した行: ${JSON.stringify(mapRow)}`);
    check(rowsIn.length === 4 && mapRow?.[0] === "", "🔴 装置の ADC マップは b 値を読まない（タグには 800 が入っているが、欄は空）", mapRow);
    check(/装置が作ったマップ/.test(mapRow?.[1] ?? ""), "読まない理由が出る", mapRow?.[1]);
    await viewer.screenshot({ path: path.join(OUT_DIR, "6-scanner-map.png") });

    console.log("\n[7] 型が不明（VR = UN）と書かれた機種の DWI を足す");
    if (!unDir || !unStudy) {
      console.log("  【未達】この機種の例が無い");
      return summary() > 0 ? 1 : 2;
    }
    await pick(unStudy, unUid);
    await viewer.waitForFunction(() => document.querySelectorAll('[data-testid="input-row"]').length >= 7, undefined, { timeout: 60_000 }).catch(() => undefined);
    rowsIn = await inputRows();
    console.log(`  足した行: ${JSON.stringify(rowsIn.slice(4))}`);
    check(JSON.stringify(rowsIn.slice(4).map((r) => r[0])) === JSON.stringify(["0", "500", "1000"]), "🔴 b 値が 0・500・1000 と読める", rowsIn.slice(4).map((r) => r[0]));
    check(rowsIn.slice(4).every((r) => r[1].startsWith(SIEMENS)), "出所が Siemens の私的タグと出る");
    await viewer.screenshot({ path: path.join(OUT_DIR, "7-un-vendor.png") });
    await park(viewer);
    await viewer.waitForTimeout(600);
    await viewer.screenshot({ path: path.join(OUT_DIR, "8-tiles.png") });
    check(errors.length === 0, "画面のエラー（console.error）が無い", errors.slice(0, 3));
  } finally {
    await driver.stop();
  }
  const failed = summary();
  console.log(`未達 ${pending}`);
  return failed > 0 ? 1 : 0;
}

main().then((c) => { process.exitCode = c; }).catch((e) => { console.error(e); process.exitCode = 1; });
