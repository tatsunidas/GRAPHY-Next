/*
 * 3D の時相の位置合わせを、実データ（QIN 乳房 DCE-MRI 8 時相）の疑似ずれで検査する（Electron・実際の backend）。
 *
 * 疑似データ: /home/tatsunidas/graphy-4d-samples/scripts/make_pseudo_shift.py が作る。8 時相のうち 2 時相（取得順 2・7 番目＝#8・#19）の
 * IOP・IPP を、患者座標の剛体変換（約 10 mm の平行移動・5° の回転）で置き換えてある。画素は不変。
 * 真値の画素（動かしていない元の画素）は truth-08.i16・truth-19.i16（int16 生・[スライス, 行, 列]）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19790 GRAPHY_AUTOMATOR_SCP_PORT=19791 GRAPHY_AUTOMATOR_VITE_PORT=19793 \
 *          timeout 2400 xvfb-run -a npx tsx src/spike/phasePseudoCheck.ts <疑似データのフォルダ>
 *
 * 見ること: ダイアログが開けて注意文が出る（既定のまま 8 本）／動かした 2 時相だけ位置合わせが走る／採用される／
 *   位置合わせ後の 3D の画素が、真値の画素と高い相関（位置の情報どおりのままなら下がる＝別途 python で計算した基準値と比べる）／
 *   回転の大きさが 5° 前後。負例は、環境変数 NEG=noaccept（位置合わせを採らない）で別に走らせる。
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "phase-pseudo");
const DATA = process.argv[2];
if (!DATA) throw new Error("使い方はファイル先頭を参照");
const { check, summary } = createChecker();
const TRUTH_PORT = 19794;
const ORDER = [7, 8, 11, 13, 15, 17, 19, 21]; // 取得時刻順
const MOVED: Array<{ idx: number; no: number; file: string }> = [
  { idx: 1, no: 8, file: "truth-08.i16" },
  { idx: 6, no: 19, file: "truth-19.i16" },
];
const NEG = process.env.NEG ?? "";

const v3dPages = (d: DesktopDriver) => d.app.windows().filter((w) => w.url().includes("#viewer3d") && !w.isClosed());
const corrTruth = (p: Page, file: string) =>
  p.evaluate(`(async function(){
    var r = await fetch("http://127.0.0.1:${TRUTH_PORT}/${file}"); var t = new Int16Array(await r.arrayBuffer());
    var v = window.__graphyDebug.getViewer3dVolume(); if (!v) return null; var b = v.data, n = t.length;
    if (b.length !== n) return { err: "len " + b.length + " vs " + n };
    var ma = 0, mb = 0, i; for (i = 0; i < n; i++) { ma += t[i]; mb += b[i]; } ma /= n; mb /= n;
    var s = 0, va = 0, vb = 0, ad = 0; for (i = 0; i < n; i++) { var x = t[i] - ma, y = b[i] - mb; s += x * y; va += x * x; vb += y * y; ad += Math.abs(t[i] - b[i]); }
    return { corr: s / Math.sqrt(va * vb), mad: ad / n };
  })()`) as Promise<{ corr?: number; mad?: number; err?: string } | null>;

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const srv = http.createServer((req, res) => {
    const f = path.join(DATA, path.basename(req.url ?? ""));
    if (!fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "Access-Control-Allow-Origin": "*", "Content-Type": "application/octet-stream" });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise<void>((r) => srv.listen(TRUTH_PORT, "127.0.0.1", r));
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const make = () => new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${userData}`] });
  let d = make();
  try { await d.start(); } catch (e) { console.log(`  （起動に失敗したのでやり直す: ${String(e).split("\n")[0]}）`); await d.stop(); d = make(); await d.start(); }
  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [DATA]);
    const main = d.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.waitForTimeout(2000);
    const later = main.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja'); localStorage.setItem('graphy.update.skipVersion', '0.6.2')");
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(main, createStepRecorder());
    await main.locator('[data-testid^="series-row-"]').first().waitFor({ state: "visible", timeout: 20_000 });
    const uidOfNo = async (no: number): Promise<string> => {
      const rows = main.locator('[data-testid^="series-row-"]');
      const n = await rows.count();
      for (let i = 0; i < n; i++) {
        const txt = ((await rows.nth(i).locator("td").nth(1).textContent()) ?? "").trim();
        if (txt === String(no)) return ((await rows.nth(i).getAttribute("data-testid")) ?? "").replace("series-row-", "");
      }
      throw new Error(`シリーズ #${no} が一覧に無い`);
    };
    for (const no of ORDER) await main.getByTestId(`series-check-${await uidOfNo(no)}`).check();
    await main.getByTestId("viewer3d-toolbar-button").click();
    const dlg = main.getByTestId("open-concat-dialog");
    await dlg.waitFor({ state: "visible", timeout: 20_000 });
    await dlg.getByTestId("open-concat-status").waitFor({ state: "visible", timeout: 60_000 });
    await main.waitForTimeout(3000);
    const viol = await dlg.locator('[data-testid^="open-concat-violation-"]').count();
    check(viol === 0, "既定のまま 8 本: 違反が出ない（傾いた時相も開ける）", viol);
    check((await dlg.getByTestId("open-concat-register-note").count()) === (process.env.CONTROL ? 0 : 1), process.env.CONTROL ? "対照: 位置合わせの注意文が出ない" : "位置合わせの注意文が出る");
    check(!(await dlg.getByTestId("open-concat-confirm").isDisabled()), "［3D で開く］が押せる");
    await main.screenshot({ path: path.join(OUT, "dialog.png") });
    const v3d = await d.waitForNewPage(() => dlg.getByTestId("open-concat-confirm").click(), (u) => u.includes("#viewer3d"));
    v3d.on("pageerror", (e) => console.log(`    [3D pageerror] ${String(e).slice(0, 300)}`));
    await v3d.getByTestId("viewer3d-phase-bar").waitFor({ state: "visible", timeout: 180_000 });
    await v3d.waitForTimeout(3000);
    check((await v3d.getByTestId("viewer3d-phase-pos").getAttribute("data-count")) === "8", "時相バーが 8 時相で出る");
    if (process.env.CONTROL) {
      // 対照: 動かしていない元データ。注意文なし・位置合わせは走らない。
      for (let i = 1; i < 8; i++) {
        await v3d.getByTestId("viewer3d-phase-next").click();
        await v3d.waitForFunction((n) => document.querySelector('[data-testid="viewer3d-phase-pos"]')?.getAttribute("data-index") === String(n), i, { timeout: 300_000 });
        await v3d.waitForTimeout(800);
      }
      await v3d.waitForTimeout(5000);
      check((await v3d.getByTestId("viewer3d-phase-registered").count()) === 0, "対照（元データ 8 本）: 位置合わせは走らない");
      await v3d.screenshot({ path: path.join(OUT, "control-bar.png") });
      return;
    }
    const t0 = Date.now();
    await v3d.getByTestId("viewer3d-phase-next").click();
    await v3d.waitForFunction(() => document.querySelector('[data-testid="viewer3d-phase-pos"]')?.getAttribute("data-index") === "1", undefined, { timeout: 900_000 });
    console.log(`  （#8 の位置合わせを含めて時相 2 へ: ${Math.round((Date.now() - t0) / 1000)} 秒）`);
    await v3d.getByTestId("viewer3d-phase-registered").waitFor({ state: "visible", timeout: 900_000 }).catch(() => undefined);
    // 全時相の先読み（位置合わせ）が終わるまで待つ
    await v3d.waitForFunction(() => {
      const r = document.querySelector('[data-testid="viewer3d-phase-registered"]');
      const busy = document.querySelector('[data-testid="viewer3d-phase-registering"]');
      const loading = document.querySelector('[data-testid="viewer3d-phase-loading"]');
      return !!r && r.getAttribute("data-count") === "2" && !busy && !loading;
    }, undefined, { timeout: 1_800_000, polling: 2000 });
    console.log(`  （2 時相の位置合わせが終わるまで: ${Math.round((Date.now() - t0) / 1000)} 秒）`);
    const reg = v3d.getByTestId("viewer3d-phase-registered");
    check((await reg.getAttribute("data-count")) === "2", "位置合わせした時相は 2 本（動かした #8・#19 だけ）", await reg.getAttribute("data-count"));
    const applied = await reg.getAttribute("data-applied");
    console.log("  結果:", ((await reg.getAttribute("title")) ?? "").replace(/\n/g, " / "));
    if (NEG === "noaccept") check(applied === "0", "負例（採否の判定を外した版）: 採用 0", applied);
    else check(applied === "2", "採用された時相は 2 本", applied);
    // 画素を真値と突き合わせる（idx1 → idx6）
    let idx = 1;
    for (const m of MOVED) {
      while (idx < m.idx) {
        await v3d.getByTestId("viewer3d-phase-next").click();
        idx++;
        await v3d.waitForFunction((n) => document.querySelector('[data-testid="viewer3d-phase-pos"]')?.getAttribute("data-index") === String(n), idx, { timeout: 120_000 });
        await v3d.waitForTimeout(1500);
      }
      const c = await corrTruth(v3d, m.file);
      console.log(`  #${m.no}: 真値との相関 ${JSON.stringify(c)}`);
      if (NEG === "noaccept") check(!!c && c.corr !== undefined && c.corr < 0.9, `#${m.no}: 位置合わせなしでは真値との相関が低い（< 0.9）`, c);
      else check(!!c && c.corr !== undefined && c.corr > 0.95, `#${m.no}: 真値の画素との相関 > 0.95`, c);
      await v3d.screenshot({ path: path.join(OUT, `${NEG || "reg"}-phase${m.idx}.png`) });
    }
    await v3d.screenshot({ path: path.join(OUT, `${NEG || "reg"}-bar.png`) });
  } finally {
    await d.stop();
    srv.close();
  }
  const failed = summary();
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
