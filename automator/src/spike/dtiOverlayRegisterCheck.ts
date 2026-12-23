/**
 * DTI プラグインの「重ね先の画像」の剛体の位置合わせの実アプリ検査（公開の脳 DTI ＋ 正解つきの擬似 T1）。
 * 擬似 T1 は make-dti-pseudo-t1.py が作る（DTI の b = 0 を既知の剛体変換 T で別の座標系・別の格子へ写して濃淡を反転）。
 *
 *   cd automator && DTI_SRC=<DTI の DICOM> DTI_T1=<擬似 T1 の dicom フォルダ> DTI_TRUTH=<truth.json> DTI_TAG=<名前> \
 *     [DTI_MODE=normal|narrow-guard|narrow-noguard] npx tsx src/spike/dtiOverlayRegisterCheck.ts
 *
 * normal: 擬似 T1 を重ね先に選ぶと自動で剛体になり、写した線が T で写した位置と DTI のボクセルの最大の辺未満で一致する。
 * narrow-*: 探索範囲を極端に狭めたプラグイン（DTI_PLUGIN_UI）で、検査ありは断り（narrow-guard）、検査なしは通すが誤差が大きい（narrow-noguard）ことを見る。
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "playwright";

import { resetDb } from "../backend/dbReset.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const TAG = process.env.DTI_TAG ?? "run";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "dti-overlay-register", TAG);
const PLUGIN_ID = "vis-tractography";
const PLUGIN_DIR = process.env.DTI_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-tractography");
const UI_JS = process.env.DTI_PLUGIN_UI ?? path.join(PLUGIN_DIR, "ui.js");
const SRC = process.env.DTI_SRC;
const T1_DIR = process.env.DTI_T1;
const TRUTH = process.env.DTI_TRUTH;
// ixi: 正解の無い実データ（IXI の DTI と T1）。位置合わせの結果の数値を記録し、3D 窓を撮って画像で確かめる。
const MODE = process.env.DTI_MODE ?? "normal";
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
  if (!SRC || !T1_DIR || (MODE !== "ixi" && (!TRUTH || !fs.existsSync(TRUTH))) || !fs.existsSync(T1_DIR) || !fs.existsSync(SRC) || !fs.existsSync(UI_JS) || !fs.existsSync(path.join(PLUGIN_DIR, "plugin.json"))) {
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
    const imp = await importPaths(driver.ports.http, [SRC, T1_DIR]);
    check(imp.failed === 0 && imp.imported > 0, `（前提）${imp.imported} 枚を取り込めた`, imp);
    const base = `http://localhost:${driver.ports.http}`;
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[];
    const studyUid = studies[0].studyInstanceUid;
    type SeriesDto = { seriesInstanceUid: string; seriesDescription?: string; numberOfInstances: number };
    const listSeries = async () => (await (await fetch(`${base}/api/studies/${studyUid}/series`)).json()) as SeriesDto[];
    const series = await listSeries();
    const dti = series.find((x) => x.numberOfInstances >= 600) ?? series[0];
    const t1s = series.find((x) => x !== dti)!;
    check(series.length === 2, `（前提）検査内のシリーズ数 ${series.length}`, series.map((x) => x.numberOfInstances));
    const main = driver.page;
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(main, createStepRecorder());
    await main.locator(`[data-testid="series-row-${dti.seriesInstanceUid}"]`).click();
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
    const trackText = await (async () => {
      await t("track").scrollIntoViewIfNeeded();
      await t("track").click();
      await viewer.waitForFunction((sel) => /追跡しました|追跡できません/.test(document.querySelector(sel)?.textContent ?? ""), inWin("track-status"), { timeout: 600_000 });
      return (await t("track-status").textContent()) ?? "";
    })();
    check(/追跡しました/.test(trackText), "🔴 全脳の追跡が通る", trackText);
    note(trackText.slice(0, 100));

    type Pt = number[];
    const truth = (MODE === "ixi" ? null : JSON.parse(fs.readFileSync(TRUTH!, "utf8"))) as { matrix: number[]; dti: { voxelMm: number[] } };
    const Tm = MODE === "ixi" ? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] : truth!.matrix;
    const mulT = (p: Pt): Pt => [Tm[0] * p[0] + Tm[1] * p[1] + Tm[2] * p[2] + Tm[3], Tm[4] * p[0] + Tm[5] * p[1] + Tm[6] * p[2] + Tm[7], Tm[8] * p[0] + Tm[9] * p[1] + Tm[10] * p[2] + Tm[11]];
    const voxelMax = MODE === "ixi" ? 2.35 : Math.max(...truth!.dti.voxelMm);
    if (MODE !== "ixi") note(`正解の変換 T（DTI → 擬似 T1）の平行移動成分: ${[Tm[3], Tm[7], Tm[11]].map((v) => v.toFixed(1))} mm。DTI のボクセルの最大の辺 ${voxelMax.toFixed(2)} mm`);

    // 左の一覧の擬似 T1 を 2 枚目のタイルに足す（DTI の計算のあと。先に足すとフォーカスが替わる）。
    const rows = await viewer.locator("[data-testid='series-toggle']").evaluateAll((bs) => bs.map((b) => (b.parentElement?.textContent ?? "").replace(/\s+/g, " ").slice(0, 70)));
    const t1Idx = rows.findIndex((x) => /Pseudo T1|IXI T1/.test(x));
    check(t1Idx >= 0, "左の一覧に擬似 T1 がある", rows);
    await viewer.locator("[data-testid='series-toggle']").nth(t1Idx).click();
    await viewer.waitForTimeout(3000);

    const sel = t("overlay-source");
    await sel.scrollIntoViewIfNeeded();
    await sel.focus();
    const opts = await sel.locator("option").evaluateAll((os) => os.map((o) => ({ v: (o as HTMLOptionElement).value, t: o.textContent ?? "" })));
    note(`重ね先の候補: ${JSON.stringify(opts.map((o) => o.t))}`);
    check(opts.length === 2 && /Pseudo T1|IXI T1/.test(opts[1].t), "候補に擬似 T1 がある（同じ患者・別の座標系）", opts);
    check((await t("overlay-register").inputValue()) === "auto", "位置合わせの既定は自動");

    const samplesOf = async (page: import("playwright").Page) => (await page.evaluate("window.__graphyDebug.getScene3dLines(5000)")) as { lineCount: number; samples: { line: number; points: Pt[] }[] }[];
    const volOf = async (page: import("playwright").Page) => (await page.evaluate("(() => { const v = window.__graphyDebug.getViewer3dVolume(); return { dims: v.dims }; })()")) as { dims: number[] };

    // 1. 既定（b = 0）で表示して、線の点 p を控える
    await t("tract-show-host").scrollIntoViewIfNeeded();
    const v3d = await driver.waitForNewPage(() => t("tract-show-host").click(), (u) => u.includes("viewer3d"));
    await v3d.setViewportSize({ width: 1500, height: 950 });
    await v3d.locator('[data-testid="viewer3d-mode-vr"]').waitFor({ timeout: 180_000 });
    await v3d.waitForFunction("window.__graphyDebug.getScene3dLines().length >= 1", null, { timeout: 180_000 });
    await v3d.waitForTimeout(3000);
    const b0Lines = (await samplesOf(v3d))[0];
    const baseDims = (await volOf(v3d)).dims;
    check(b0Lines.lineCount > 1000 && b0Lines.samples.length > 1000, "（前提）b = 0 に線が出ている（点を控えた）", [b0Lines.lineCount, b0Lines.samples.length]);
    note(`b = 0 の 3D 窓: dims ${baseDims}、線 ${b0Lines.lineCount} 本`);

    // 2. 擬似 T1 を選んで表示（位置合わせは既定の自動のまま）
    await sel.selectOption(opts[1].v);
    const prevStatus = (await t("tract-host-status").textContent()) ?? "";
    const winsBefore = driver.app.windows().length;
    const t1Win = await driver.waitForNewPage(() => t("tract-show-host").click(), (u) => u.includes("viewer3d")).catch(() => null);
    await viewer.waitForFunction(([s2, prev]) => (document.querySelector(s2)?.textContent ?? "") !== prev, [inWin("tract-host-status"), prevStatus] as [string, string], { timeout: 300_000 }).catch(() => undefined);
    const status = (await t("tract-host-status").textContent()) ?? "";
    const regText = (await t("overlay-register-result").textContent()) ?? "";
    note(`表示の文: ${status.slice(0, 110)}`);
    note(`位置合わせの結果: ${regText.slice(0, 160)}`);

    if (MODE === "narrow-guard") {
      check(/表示できません/.test(status) && /張り付きました/.test(status), "🔴 負例: 探索範囲の上限に張り付いた位置合わせは、理由つきで断る", status);
      check(driver.app.windows().length === winsBefore, "負例: 新しい 3D 窓は開かない", [winsBefore, driver.app.windows().length]);
    } else {
      check(/表示しました/.test(status), "🔴 擬似 T1 に線を表示できた（自動で剛体）", status);
      check(/位置合わせ（剛体）の結果/.test(regText), "位置合わせの結果（mm・°・類似度）が画面に出ている", regText);
      const page = t1Win ?? v3d;
      await page.waitForFunction("window.__graphyDebug.getScene3dLines().length >= 1", null, { timeout: 180_000 });
      await page.waitForTimeout(3500);
      const moved = (await samplesOf(page))[0];
      const dims = (await volOf(page)).dims;
      note(`重ね先の 3D 窓: dims ${dims}、線 ${moved.lineCount} 本`);
      check(JSON.stringify(dims) !== JSON.stringify(baseDims), "3D 窓の画像が擬似 T1 になった（格子の大きさが b = 0 と違う）", [dims, baseDims]);
      check(moved.lineCount === b0Lines.lineCount, "線の本数は同じ", [moved.lineCount, b0Lines.lineCount]);
      let n = 0, sum = 0, max = 0, sq = 0, shiftMin = Infinity;
      const byLine = new Map<number, Pt[]>();
      for (const s2 of b0Lines.samples) byLine.set(s2.line, s2.points);
      for (const s2 of moved.samples) {
        const p0 = byLine.get(s2.line);
        if (!p0) continue;
        s2.points.forEach((q: Pt, i: number) => {
          const b0p: Pt = p0[i];
          const e = mulT(b0p);
          const d = Math.hypot(q[0] - e[0], q[1] - e[1], q[2] - e[2]);
          n++; sum += d; sq += d * d; if (d > max) max = d;
          shiftMin = Math.min(shiftMin, Math.hypot(q[0] - b0p[0], q[1] - b0p[1], q[2] - b0p[2]));
        });
      }
      if (MODE !== "ixi") note(`正解 T との差（線の点 ${n} 個）: 平均 ${(sum / n).toFixed(2)} mm、RMS ${Math.sqrt(sq / n).toFixed(2)} mm、最大 ${max.toFixed(2)} mm。位置合わせしないと最小でも ${shiftMin.toFixed(1)} mm ずれる`);
      if (MODE === "ixi") {
        note(`IXI: 正解は無い。ヘッダー（スキャナ座標）どうしの位置（恒等）からの線の点の動きは 平均 ${(sum / n).toFixed(1)} mm、最大 ${max.toFixed(1)} mm（上の位置合わせの平行移動・回転と合わせて見る）`);
        for (const dir of ["Axial", "Coronal", "Sagittal"]) {
          await page.locator(`button:has-text("${dir}")`).first().click().catch(() => undefined);
          await page.waitForTimeout(2500);
          await page.screenshot({ path: path.join(OUT_DIR, `2-ixi-${dir.toLowerCase()}.png`) });
        }
      } else if (MODE === "narrow-noguard") {
        check(max > voxelMax, "🔴 負例: 上限に張り付いた位置合わせを検査なしで通すと、誤差がボクセルの最大の辺を超える（検査が要る）", { max, voxelMax });
      } else {
        check(n > 3000, "（前提）比べた点が 3000 個を超える", n);
        if (MODE !== "ixi") check(shiftMin > 3 * voxelMax, "（前提）位置合わせしない場合のずれは、許容（ボクセルの最大の辺）より十分大きい", { shiftMin, voxelMax });
        if (MODE !== "ixi") check(max < voxelMax, "🔴 写した線が、正解 T で写した位置と DTI のボクセルの最大の辺未満で一致する（全点）", { max, voxelMax });
      }
      await page.screenshot({ path: path.join(OUT_DIR, "1-overlay-pseudo-t1.png") });

      // 3. 同じ組を押し直すと使い回す。［位置合わせし直す］で取り直す。「しない」は断る。
      if (MODE === "normal") {
        const again = await (async () => {
          const before = (await t("overlay-register-result").textContent()) ?? "";
          await t("tract-show-host").click();
          await viewer.waitForFunction((s2) => /使い回しました/.test(document.querySelector(s2)?.textContent ?? ""), inWin("overlay-register-result"), { timeout: 120_000 }).catch(() => undefined);
          return [before, (await t("overlay-register-result").textContent()) ?? ""];
        })();
        check(/使い回しました/.test(again[1]), "押し直すと位置合わせの結果を使い回す", again);
        await t("overlay-register").selectOption("none");
        const before2 = (await t("tract-host-status").textContent()) ?? "";
        await t("tract-show-host").click();
        await viewer.waitForFunction(([s2, prev]) => (document.querySelector(s2)?.textContent ?? "") !== prev, [inWin("tract-host-status"), before2] as [string, string], { timeout: 120_000 }).catch(() => undefined);
        const st2 = (await t("tract-host-status").textContent()) ?? "";
        check(/表示できません/.test(st2) && /座標系（FrameOfReferenceUID）が違います/.test(st2), "🔴 負例: 「しない」を選ぶと、座標系が違うので断る", st2);
      }
    }
    unreached.push("同一患者の実 T1 と DTI の組（実データは IXI で別に確かめる）");
    unreached.push("拡散画像（EPI）の歪みを直す非剛体の位置合わせ（対象外）");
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
