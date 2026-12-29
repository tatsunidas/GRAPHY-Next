/*
 * Lesion Evanesco の判定基準（WHO・irRC・Choi）の実アプリ検査: 「確認済み／未確認」の表示と、病変表の基線比・nadir 比。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18751 GRAPHY_AUTOMATOR_SCP_PORT=18752 GRAPHY_AUTOMATOR_VITE_PORT=18753 \
 *          timeout 900 npx tsx src/spike/lesionCriteriaCheck.ts
 *
 * ファントム RECIST-PR の 3 回（2026-01-05・03-02・04-27。間隔 56 日・56 日）を 1 回ずつ取り込んで長径・短径を測り、評価記録に溜める
 * （記録は renderer の localStorage。`recistRecordCheck.ts` と同じ作り）。最後の回で基準を切り替えて、
 *   TP1（縮小）が TP2（縮小のまま・56 日後）で確認されて「確認済み」、TP2 は次が無いので「未確認」になるか、を見る。
 *   負例: TP2 を元の大きさに戻すと、TP1 は確認されず「未確認」になる。
 *   Choi は確認が既定オフなので、既定では印が出ず、設定を入れると出る。
 * 前提: backend jar（最新）、プラグインの `npm run build` と `npm run phantom`（Node 22）。
 */
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import type { Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { dragOnCanvasHost } from "../common/pointerDrag.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const PLUGIN_REPO = process.env.LESION_EVANESCO_REPO ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-lesion-evanesco");
const PLUGIN_ID = "lesion-evanesco";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "lesion-criteria-check");
const PATIENT = "RECIST-PR";
const TPS = ["TP0_20260105.dcm", "TP1_20260302.dcm", "TP2_20260427.dcm"];

const failures: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
    failures.push(label);
  }
}

function installPlugin(): void {
  const uiJs = path.join(PLUGIN_REPO, "ui.js");
  if (!fs.existsSync(uiJs)) {
    throw new Error(`${uiJs} がありません。(cd ${PLUGIN_REPO} && npm run build) を実行してください。`);
  }
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.mkdirSync(dst, { recursive: true });
  fs.copyFileSync(path.join(PLUGIN_REPO, "plugin.json"), path.join(dst, "plugin.json"));
  fs.copyFileSync(uiJs, path.join(dst, "ui.js"));
}

/** ファントムの 1 スライスだけを取り込む（DB に 1 スタディしか無い状態を作る）。 */
/** ファントムの 1 スライスだけを取り込む（DB に 1 スタディしか無い状態を作る）。 */
async function importOne(httpPort: number, fileName: string): Promise<void> {
  const file = path.join(PLUGIN_REPO, "phantom", PATIENT, fileName);
  if (!fs.existsSync(file)) {
    throw new Error(`${file} がありません。(cd ${PLUGIN_REPO} && npm run phantom) を実行してください。`);
  }
  const res = await fetch(`http://127.0.0.1:${httpPort}/api/import/paths`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paths: [file] }),
  });
  if (!res.ok) throw new Error(`import failed: ${res.status}`);
  console.log(`  import ${fileName}: ${JSON.stringify(await res.json())}`);
}

async function openViewer(driver: DesktopDriver): Promise<Page> {
  const mainPage = driver.page;
  mainPage.on("console", (m) => {
    if (m.type() === "error") console.log(`  [renderer error] ${m.text()}`);
  });
  try {
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
  } catch {
    await mainPage.reload({ waitUntil: "domcontentloaded" });
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
  }
  await openFirstSeriesInViewer(mainPage, createStepRecorder());
  const viewer = await driver.waitForNewPage(
    () => mainPage.getByTestId("viewer2d-toolbar-button").click(),
    (url) => url.includes("2dviewer"),
  );
  await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
  await viewer.waitForTimeout(2500);
  return viewer;
}

/**
 * プラグインの評価記録を消す（検証の独立性のため）。
 *
 * <p>記録は**レンダラの localStorage** にあり、Electron のユーザーデータとして
 * 実行を跨いで残る（それが機能の目的）。消さないと前回の記録が混ざり、1 回目から
 * 2 行出てしまう（実際に踏んだ）。`resetDb` は backend の DB を消すだけで、ここには効かない。
 */
async function clearPluginRecord(viewer: Page): Promise<void> {
  await viewer.evaluate(`
    (function () {
      var drop = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf("lesion-evanesco.record.") === 0) drop.push(k);
      }
      for (var j = 0; j < drop.length; j++) localStorage.removeItem(drop[j]);
      return drop.length;
    })()
  `);
}

/** Bidirectional で 1 本測る（`dx` を変えると測定値が変わる＝判定を作れる）。 */
async function measure(viewer: Page, dx: number): Promise<void> {
  await viewer.getByTestId("viewer2d-menu-measure").click();
  await viewer.getByRole("button", { name: /長径・短径|Long\/short axis/ }).first().click();
  await viewer.waitForTimeout(300);
  await dragOnCanvasHost(viewer, "viewer2d-canvas-host", dx, 0, 0, 10, { fracX: 0.28, fracY: 0.5 });
  await viewer.waitForTimeout(800);
}

/** Bidirectional を指定の位置に 1 本測る。 */
async function measure2(viewer: Page, dx: number, at: { fracX: number; fracY: number }): Promise<void> {
  await viewer.getByTestId("viewer2d-menu-measure").click();
  await viewer.getByRole("button", { name: /長径・短径|Long\/short axis/ }).first().click();
  await viewer.waitForTimeout(300);
  await dragOnCanvasHost(viewer, "viewer2d-canvas-host", dx, 0, 0, 10, at);
  await viewer.waitForTimeout(800);
}

async function openPanel(viewer: Page): Promise<void> {
  await viewer.getByTestId("viewer2d-menu-plugins").click();
  await viewer.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
  await viewer.getByTestId("lesion-evanesco-panel").waitFor({ state: "visible", timeout: 15_000 });
  // 記録の書き込み → 再評価が終わるのを待つ。
  await viewer.waitForTimeout(1200);
}


interface Row { label: string; date: string; sld: string; response: string; confirmed: boolean; unconfirmed: boolean }
interface View { rows: Row[]; lesions: string[][]; confirmedBor: string }

/** 基準を切り替えたあとのパネルを読む（時系列の行と、病変表のセル全部）。文字列で評価させる（tsx の __name 対策）。 */
function readView(viewer: Page): Promise<View> {
  return viewer.evaluate(`
    (function () {
      function cells(tr) { var t = tr.querySelectorAll("td"), c = []; for (var j = 0; j < t.length; j++) c.push((t[j].textContent || "").trim()); return c; }
      var rows = [], tb = document.querySelector('[data-testid="le-timeline"] tbody');
      if (tb) { var trs = tb.querySelectorAll("tr");
        for (var i = 0; i < trs.length; i++) { var c = cells(trs[i]);
          rows.push({ label: (c[0] || "").replace("⚠", "").trim(), date: c[1] || "", sld: c[2] || "", response: (trs[i].querySelector('[data-testid^="le-resp"]') ? "" : "") + (c[5] || ""),
            confirmed: !!trs[i].querySelector('[data-testid="le-confirmed"]'), unconfirmed: !!trs[i].querySelector('[data-testid="le-unconfirmed"]') }); } }
      var lesions = [], ls = document.querySelectorAll('[data-testid^="le-lesion-"]');
      for (var m = 0; m < ls.length; m++) if (ls[m].tagName === "TR") lesions.push(cells(ls[m]));
      var cb = document.querySelector('[data-testid="le-confirmed-bor"]');
      return { rows: rows, lesions: lesions, confirmedBor: cb ? (cb.textContent || "").trim() : "" };
    })()
  `) as Promise<View>;
}

async function pick(viewer: Page, criteria: "who" | "irrc" | "choi" | "recist"): Promise<View> {
  await viewer.getByTestId("le-criteria").selectOption(criteria);
  await viewer.waitForTimeout(900);
  return readView(viewer);
}

/** 取り込んだ 3 スタディを同じアプリで 1 つずつ開き、長径 dx で測ってパネルを開く（記録は共有ストアに溜まる）。 */
async function measureStudy(driver: DesktopDriver, studyUid: string, dx: number, shots: string): Promise<Page> {
  const main = driver.page;
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.getByTestId(`study-row-${studyUid}`).click({ timeout: 20_000 });
  await main.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });
  const viewer = await driver.waitForNewPage(
    () => main.getByTestId("viewer2d-toolbar-button").click(),
    (url) => url.includes("2dviewer"),
  );
  await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
  await viewer.waitForTimeout(2500);
  await measure(viewer, dx);
  await openPanel(viewer);
  // 病変に追跡 ID 1 を付ける（回をまたいで同じ病変として基線比・nadir 比を出すため）。入力は change で確定するので blur する。
  await viewer.locator('tr[data-testid^="le-lesion-"]').last().click(); // 開いている回の行（記録から補った前の回の行は編集できない）
  await viewer.getByTestId("le-tracking-id").fill("1");
  await viewer.getByTestId("le-tracking-id").blur();
  await viewer.waitForTimeout(4000); // 共有ストアへの保存（間引き）が済むのを待つ
  await viewer.screenshot({ path: path.join(OUT_DIR, `${shots}.png`) });
  return viewer;
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  installPlugin();
  const portsTaken = (): string => spawnSync("bash", ["-c", "ss -ltnp | grep -E ':1875[123]\\b' || true"], { encoding: "utf8" }).stdout.trim();
  let driver!: DesktopDriver;
  try {
    // 起動は 180 秒でタイムアウトすることがある（原因は未確認）。起動の前に専用ポートが空いていることを確かめ、
    // 失敗したら自分の起動分だけ止めて、空いていることを確かめてからやり直す（最大 3 回）。
    for (let attempt = 1; ; attempt++) {
      const taken = portsTaken();
      if (taken) throw new Error(`専用ポート 18751〜18753 が使用中です（起動しません）:\n${taken}`);
      driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
      try {
        await driver.start();
        break;
      } catch (e) {
        console.log(`  [起動失敗 ${attempt}] ${String(e).slice(0, 70)}`);
        await driver.stop().catch(() => undefined);
        if (attempt >= 3) throw e;
        for (let i = 0; i < 30 && portsTaken(); i++) await new Promise((r) => setTimeout(r, 1000));
      }
    }
    await resetDb(driver.ports.http);
    const uids: string[] = [];
    for (const f of TPS) {
      const res = await fetch(`http://127.0.0.1:${driver.ports.http}/api/import/paths`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paths: [path.join(PLUGIN_REPO, "phantom", PATIENT, f)] }),
      });
      const j = (await res.json()) as { imported: number; studyInstanceUids: string[] };
      check(res.ok && j.imported === 1, `${f} を取り込めた`, j);
      uids.push(j.studyInstanceUids[0]);
    }
    await driver.page.reload({ waitUntil: "domcontentloaded" });
    await driver.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    driver.page.on("console", (m) => { if (m.type() === "error") console.log(`  [renderer error] ${m.text()}`); });

    const lengths = [70, 30, 33]; // 3 回目は少し戻す（基線比は PR のまま、nadir 比は +10% 前後になる）
    let viewer: Page | null = null;
    for (const [i, dx] of lengths.entries()) {
      console.log(`[${i + 1}] ${TPS[i]} を開き、長径 ${dx} で測る`);
      if (viewer) await viewer.close().catch(() => undefined);
      viewer = await measureStudy(driver, uids[i], dx, `${i + 1}-tp${i}`);
      const v = await readView(viewer);
      console.log(`    行: ${JSON.stringify(v.rows.map((r) => `${r.date}:${r.sld}:${r.response}`))} / ${(await viewer.getByTestId("le-record").innerText()).slice(0, 40).replace(/\n/g, " ")}`);
    }
    const days = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
    const num = (t: string): number => Number(t.replace(/[^0-9.\-]/g, ""));
    const pct = (t: string): number => Number(t.replace("%", "").replace("+", ""));
    const setDays = async (v: number): Promise<void> => {
      const f = viewer!.locator("label").filter({ hasText: /確認間隔|Confirmation \(days\)/ }).locator("input");
      await f.fill(String(v));
      await f.press("Enter");
      await f.blur();
      await viewer!.waitForTimeout(900);
    };

    for (const crit of ["who", "irrc"] as const) {
      console.log(`\n[${crit === "who" ? "WHO" : "irRC"}] 確認済み／未確認の表示`);
      const v = await pick(viewer!, crit);
      await viewer!.screenshot({ path: path.join(OUT_DIR, `4-${crit}.png`) });
      const [b0, f1, f2] = v.rows;
      check(v.rows.length === 3, "3 回分の行が出る", v.rows.length);
      check(days(f1.date, f2.date) === 56 && days(b0.date, f1.date) === 56, "前提: 回の間隔は 56 日（確認間隔 28 日以上）");
      const pr = crit === "who" ? /^PR/ : /^irPR/;
      check(pr.test(f1.response) && pr.test(f2.response), "前提: 2・3 回目はどちらも PR（基線比 50% 以上の縮小）", [f1.response, f2.response]);
      check(!b0.confirmed && !b0.unconfirmed, "基線の行には確認の印が付かない");
      check(f1.confirmed && !f1.unconfirmed, "2 回目の PR は、56 日後の 3 回目の PR で確認されて「確認済み」");
      check(f2.unconfirmed && !f2.confirmed, "3 回目の PR は、確認する次の回が無いので「未確認」");
      const drop = (num(f2.sld) - num(b0.sld)) / num(b0.sld);
      check(drop <= -0.5, `前提: 3 回目の SLD は基線比 ${(drop * 100).toFixed(1)}%（-50% 以下）`);
      // 負例: 確認間隔を 56 日より長くすると、2 回目は確認されない
      await setDays(60);
      const v2 = await readView(viewer!);
      check(!v2.rows.some((r) => r.confirmed), "負例: 確認間隔を 60 日にすると「確認済み」が 1 つも出ない（56 日では足りない）", v2.rows.map((r) => r.confirmed));
      check(v2.rows[1].unconfirmed, "負例: 2 回目は「未確認」になる");
      await setDays(28);
      const v3 = await readView(viewer!);
      check(v3.rows[1].confirmed, "確認間隔を 28 日に戻すと「確認済み」が戻る");
    }

    console.log("\n[Choi] 確認は既定オフ → 設定を入れると出る");
    const c = await pick(viewer!, "choi");
    await viewer!.screenshot({ path: path.join(OUT_DIR, "4-choi.png") });
    check(c.rows.length === 3 && c.rows.slice(1).every((r) => r.response === "PR"), "前提: 2・3 回目は PR（大きさ 10% 以上の減少）", c.rows.map((r) => r.response));
    check(!c.rows.some((r) => r.confirmed || r.unconfirmed), "既定（確認オフ）では、確認の印が 1 つも出ない");
    await viewer!.getByTestId("le-choi-confirm").check();
    await viewer!.waitForTimeout(900);
    const c2 = await readView(viewer!);
    check(c2.rows[1].confirmed && c2.rows[2].unconfirmed, "確認をオンにすると、2 回目は「確認済み」・3 回目は「未確認」", c2.rows.map((r) => [r.confirmed, r.unconfirmed]));
    await viewer!.getByTestId("le-choi-confirm").uncheck();
    await viewer!.waitForTimeout(900);
    check(!(await readView(viewer!)).rows.some((r) => r.confirmed || r.unconfirmed), "負例: オフに戻すと印が消える");

    console.log("\n[病変表] 基線比・nadir 比（追跡 ID 1・Long axis）");
    for (const crit of ["who", "irrc", "choi"] as const) {
      const v = await pick(viewer!, crit);
      const L = v.lesions;
      check(L.length === 3 && L.every((r) => r[2] === "#1"), `${crit}: 追跡 ID #1 で 3 回分の病変行が並ぶ`, L.map((r) => r[2]));
      // 比は「その基準が使う量」に対する値（WHO・irRC は長径×短径の和、Choi は長径の和）。時系列の SLD 列がその量
      const q = v.rows.map((r) => num(r.sld));
      // 画面の量は小数 1 桁に丸めてある（±0.05）。比 (a-b)/b の丸めによる最大のずれ（%）＋比自身の丸め 0.05 を許容差にする。
      const tol = (a: number, b: number): number => 100 * 0.05 * (1 / b + a / (b * b)) + 0.05;
      const base = q[0];
      check(L[0][7] === "+0.0%" && L[0][8] === "+0.0%", `${crit}: 基線の行は 基線比・nadir 比とも +0.0%`, [L[0][7], L[0][8]]);
      check(Math.abs(pct(L[1][7]) - ((q[1] - base) / base) * 100) < tol(q[1], base), `${crit}: 2 回目の基線比 ${L[1][7]} は 判定の量（${q[1]} / ${base}）から計算した値`, L[1][7]);
      check(Math.abs(pct(L[2][7]) - ((q[2] - base) / base) * 100) < tol(q[2], base), `${crit}: 3 回目の基線比 ${L[2][7]} も同様`, L[2][7]);
      const nadir2 = Math.min(q[0], q[1]);
      check(Math.abs(pct(L[2][8]) - ((q[2] - nadir2) / nadir2) * 100) < tol(q[2], nadir2), `${crit}: 3 回目の nadir 比 ${L[2][8]} は 2 回目までの最小（${nadir2}）に対する値`, [L[2][7], L[2][8]]);
      check(L[2][8] !== L[2][7], `${crit}: nadir 比は基線比と違う値（混ざっていない）`);
    }

    // ───────── 新規病変を画面から作る（irRC・WHO） ─────────
    console.log("\n[新規病変] 3 回目に 2 本目を測り、種別を「新病変」にする（irRC・WHO）");
    const sldOf = async (crit: "who" | "irrc" | "choi") => (await pick(viewer!, crit)).rows;
    const irBefore = await sldOf("irrc");
    const sum0 = num(irBefore[2].sld);
    await measure2(viewer!, 30, { fracX: 0.62, fracY: 0.62 });
    // 追加した 2 本目は追跡 ID が無い行（# 列が「—」）。行の並びに頼らず、列の値で選ぶ（「最後の行」は元の病変 #1 だった）
    const rowsNow = (await readView(viewer!)).lesions;
    const idx = rowsNow.findIndex((r) => r[1] === "Follow-up 2" && r[2] === "—");
    check(idx >= 0 && rowsNow.filter((r) => r[1] === "Follow-up 2").length === 2, "前提: 3 回目の病変行が 2 本になり、追跡 ID の無い行がある", rowsNow.map((r) => r.slice(1, 4).join("|")));
    await viewer!.locator('tr[data-testid^="le-lesion-"]').nth(idx).click();
    await viewer!.getByTestId("le-lesion-type").selectOption("NEW_LESION");
    await viewer!.waitForTimeout(1500);
    const lw = (await viewer!.evaluate(`(function(){var o=[];document.querySelectorAll("text,tspan,div,span").forEach(function(e){if(e.children.length===0){var t=(e.textContent||"").trim();if(/^[LW]: [0-9.]+ mm$/.test(t))o.push(t);}});return o;})()`)) as string[];
    const Ls = lw.filter((t) => t.startsWith("L:")).map((t) => num(t)), Ws = lw.filter((t) => t.startsWith("W:")).map((t) => num(t));
    check(Ls.length >= 2 && Ws.length >= 2, "画像上に 2 本分の L・W が出ている（本体の表示）", lw);
    const iNew = Ls.findIndex((l) => Math.abs(l - 22.0) > 0.5); // 1 本目は 22.0 mm
    const prodNew = Ls[iNew] * Ws[iNew];
    const irNew = await sldOf("irrc");
    const sum1 = num(irNew[2].sld);
    // 表示（小数 1 桁）の丸めによる積の最大ずれ
    const tolProd = 0.05 * (Ls[iNew] + Ws[iNew]) + 0.1;
    check(Math.abs(sum1 - (sum0 + prodNew)) <= tolProd + 0.1, `irRC: 新規の測定可能病変（両径 5 mm 以上）の積 ${prodNew.toFixed(1)} が総腫瘍量に加わる（${sum0} → ${sum1}）`, { sum0, sum1, prodNew });
    const nadirSum = num(irNew[1].sld);
    check(sum1 >= nadirSum * 1.25 && /^irPD/.test(irNew[2].response), `irRC: 総腫瘍量が nadir（${nadirSum}）から 25% 以上増えるので irPD`, irNew[2].response);
    const who = await sldOf("who");
    check(/^PD/.test(who[2].response), "WHO: 新病変が出ると PD", who[2].response);
    await viewer!.screenshot({ path: path.join(OUT_DIR, "5-new-measurable.png") });

    // 負例: 状態を「小さすぎて測れない」にすると、総腫瘍量には入らず、irPR のまま（新規の測定不能病変）
    await pick(viewer!, "irrc");
    // 種別を変えると行の並びが変わるので、「最後の行」ではなく種別が新病変の行を選ぶ
    await viewer!.locator('tr[data-testid^="le-lesion-"]').filter({ hasText: /NEW/ }).first().click();
    check((await viewer!.getByTestId("le-lesion-type").inputValue()) === "NEW_LESION", "前提: 開いたのは種別「新病変」の行");
    check((await viewer!.getByTestId("le-tracking-id").inputValue()) !== "1", "前提: それは追跡 ID 1（元の病変）ではない");
    await viewer!.getByTestId("le-status").selectOption("TOO_SMALL_TO_MEASURE");
    await viewer!.waitForTimeout(1500);
    const irSmall = await sldOf("irrc");
    check(Math.abs(num(irSmall[2].sld) - sum0) < 0.15, `負例: 新規の測定不能病変は総腫瘍量に入らない（${irSmall[2].sld} = 元の ${sum0}）`, irSmall[2].sld);
    check(/^irPR/.test(irSmall[2].response), "新規の測定不能病変があっても irPR は妨げられない", irSmall[2].response);
    await viewer!.screenshot({ path: path.join(OUT_DIR, "6-new-unmeasurable.png") });
  } finally {
    await driver.stop().catch(() => undefined);
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exitCode = 1;
}

await main();
