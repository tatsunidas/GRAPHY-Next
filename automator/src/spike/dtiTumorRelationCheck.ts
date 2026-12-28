/**
 * DTI プラグインの「腫瘍との関係」の実アプリ検査（公開の脳 DTI ＋ 正解つきの擬似 T1 ＋ 球の合成腫瘍 SEG）。
 * 擬似 T1 は make-dti-pseudo-t1.py、SEG は make-seg-sphere.py が作る。
 *
 *   cd automator && DTI_SRC=<DTI の DICOM> DTI_T1=<擬似 T1 の dicom フォルダ> DTI_SEG=<seg.dcm のあるフォルダ> \
 *     DTI_SPHERE=<sphere.json> DTI_TRUTH=<truth.json> DTI_TAG=<名前> DTI_REF=<tumor-reference.py の出力 JSON を作る python> \
 *     [DTI_MODE=normal|noreg] npx tsx src/spike/dtiTumorRelationCheck.ts
 *
 * 独立の参照: 保存した tck（DTI 座標）を正解 T で擬似 T1 の座標へ写し、球の解析式との距離で「通る・近い」の本数を数える（tumor-reference.py）。
 * プラグインの本数が、格子の量子化の幅の範囲に入ることを確かめる。noreg は参照側で位置合わせを外した（T を掛けない）値と突き合わせる負例。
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
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "dti-tumor-relation", TAG);
const PLUGIN_ID = "vis-tractography";
const PLUGIN_DIR = process.env.DTI_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-tractography");
const UI_JS = process.env.DTI_PLUGIN_UI ?? path.join(PLUGIN_DIR, "ui.js");
const SRC = process.env.DTI_SRC;
const T1_DIR = process.env.DTI_T1;
const TRUTH = process.env.DTI_TRUTH;
const SEG_DIR = process.env.DTI_SEG;
const SPHERE = process.env.DTI_SPHERE;
const PY = process.env.DTI_PY ?? path.join(os.homedir(), "dti-data", "tractfile-venv", "bin", "python");
const REF_SCRIPT = path.join(AUTOMATOR_ROOT, "scripts", "tumor-reference.py");
// ixi: 正解の無い実データ（IXI の DTI と T1）。位置合わせの結果の数値を記録し、3D 窓を撮って画像で確かめる。
// ucsf: 実症例（UCSF-PDGM。ucsf-pdgm-to-dicom.py が作る DICOM）。ixi と同じく正解は無い。腫瘍のラベル（DTI_SEG_LABEL、既定 4）の NIfTI（DTI_SEG_NII）から参照を作る。
const MODE = process.env.DTI_MODE ?? "normal";
const NOGT = MODE === "ixi" || MODE === "ucsf";
const SEG_NII = process.env.DTI_SEG_NII;
const SEG_LABEL = process.env.DTI_SEG_LABEL ?? "4";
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
  if (!SRC || !T1_DIR || (!NOGT && (!TRUTH || !fs.existsSync(TRUTH))) || (MODE === "ucsf" && (!SEG_NII || !fs.existsSync(SEG_NII))) || !fs.existsSync(T1_DIR) || !fs.existsSync(SRC) || !fs.existsSync(UI_JS) || !fs.existsSync(path.join(PLUGIN_DIR, "plugin.json"))) {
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
    const imp = await importPaths(driver.ports.http, [SRC, T1_DIR, SEG_DIR!]);
    check(imp.failed === 0 && imp.imported > 0, `（前提）${imp.imported} 枚を取り込めた`, imp);
    const base = `http://localhost:${driver.ports.http}`;
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[];
    const studyUid = studies[0].studyInstanceUid;
    type SeriesDto = { seriesInstanceUid: string; seriesDescription?: string; numberOfInstances: number };
    const listSeries = async () => (await (await fetch(`${base}/api/studies/${studyUid}/series`)).json()) as SeriesDto[];
    const series = await listSeries();
    const dti = series.find((x) => x.numberOfInstances >= 600) ?? series[0];
    const t1s = series.find((x) => x !== dti && !/^SEG/.test(x.seriesDescription ?? ""))!;
    const segS = series.find((x) => /^SEG/.test(x.seriesDescription ?? ""));
    check(!!segS, "（前提）SEG のシリーズが取り込まれた", series.map((x) => x.seriesDescription));
    check(series.length === 3, `（前提）検査内のシリーズ数 ${series.length}`, series.map((x) => x.numberOfInstances));
    const main = driver.page;
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(main, createStepRecorder());
    await main.locator(`[data-testid="series-row-${t1s.seriesInstanceUid}"]`).click();
    await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await main.waitForTimeout(1500);
    const viewer = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2500);
    await viewer.setViewportSize({ width: 1900, height: 1150 });

    // 本体の［SEG を読み込み］は「最初のベースのタイル」に載せる。T1 を最初のタイルに開いて SEG を載せ、そのあと DTI を 2 枚目に足す。
    await viewer.getByTestId("viewer2d-menu-roiTools").click();
    await viewer.getByText("ROI マネージャ", { exact: true }).first().click();
    await viewer.waitForTimeout(800);
    await viewer.locator('button[title^="表示中スタディの DICOM SEG"]').first().click();
    await viewer.waitForFunction(() => /ROI \([1-9]/.test(document.body.innerText) || /塗り|Mask|マスク/.test(document.body.innerText), undefined, { timeout: 30_000 }).catch(() => undefined);
    await viewer.waitForTimeout(3000);
    await viewer.screenshot({ path: path.join(OUT_DIR, "0-seg-imported.png") });
    const roiHead = await viewer.evaluate(() => (document.body.innerText.match(/ROI \(\d+\)/g) ?? []).join(","));
    console.log("ROI マネージャの件数:", roiHead);
    {
      const rows0 = await viewer.locator("[data-testid='series-toggle']").evaluateAll((bs) => bs.map((b) => (b.parentElement?.textContent ?? "").replace(/\s+/g, " ").slice(0, 40)));
      const t1key = (t1s.seriesDescription ?? "").slice(0, 12);
      const di = rows0.findIndex((x) => !/SEG/.test(x) && !x.includes(t1key));
      await viewer.locator("[data-testid='series-toggle']").nth(di).click();
      await viewer.waitForTimeout(3000);
    }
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
    if (process.env.DTI_FA_MIN) { await t("track-fa").fill(process.env.DTI_FA_MIN); note(`FA の下限を ${process.env.DTI_FA_MIN} にした（検査の条件。細かい画素の実データは既定の下限だと点の上限に当たるため）`); }
    const trackText = await (async () => {
      await t("track").scrollIntoViewIfNeeded();
      await t("track").click();
      await viewer.waitForFunction((sel) => /追跡しました|追跡できません/.test(document.querySelector(sel)?.textContent ?? ""), inWin("track-status"), { timeout: 600_000 });
      return (await t("track-status").textContent()) ?? "";
    })();
    check(/追跡しました/.test(trackText), "🔴 全脳の追跡が通る", trackText);
    note(trackText.slice(0, 100));


    // ---- 腫瘍との関係
    const tsel = t("tumor-seg");
    await tsel.scrollIntoViewIfNeeded();
    await tsel.focus();
    const topts = await tsel.locator("option").evaluateAll((os) => os.map((o) => ({ v: (o as HTMLOptionElement).value, t: o.textContent ?? "" })));
    note(`腫瘍の候補: ${JSON.stringify(topts.map((o) => o.t))}`);
    const tIdx = MODE === "ucsf" ? topts.findIndex((o) => o.t.includes(`Label ${SEG_LABEL} `)) : 1;
    if (MODE === "ucsf") check(topts.length === 4 && tIdx > 0, "🔴 ROI マネージャで読み込んだ SEG の 3 セグメントが、腫瘍の候補に出る（なし＋3）", topts);
    else check(topts.length === 2 && /Tumor/.test(topts[1].t), "🔴 ROI マネージャで読み込んだ SEG のセグメントが、腫瘍の候補に出る", topts);

    // 独立の参照のために、絞り込みで残っている線（既定では全部）を tck で保存する。
    const tckPath = path.join(OUT_DIR, "chosen.tck");
    await driver.app.evaluate(({ dialog }, p) => { dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as unknown as typeof dialog.showSaveDialog; }, tckPath);
    await t("tract-save-target").selectOption({ index: 1 });
    await t("tract-save-format").selectOption("tck");
    await t("tract-save").scrollIntoViewIfNeeded();
    await t("tract-save").click();
    for (let i = 0, last = -1; i < 120; i++) {
      await viewer.waitForTimeout(500);
      const sz = fs.existsSync(tckPath) ? fs.statSync(tckPath).size : 0;
      if (sz > 0 && sz === last) break;
      last = sz;
    }
    check(fs.existsSync(tckPath) && fs.statSync(tckPath).size > 1000, "（前提）参照用の tck を保存できた", fs.existsSync(tckPath) ? fs.statSync(tckPath).size : 0);
    const MARGIN = 5;
    // ixi: 正解の変換は無い。恒等（ヘッダーの座標どうし。プラグインの位置合わせは平行移動 2.5 mm・回転 0.5° ほど）で参照を作り、本数は計測として記録する。
    let truthPath = TRUTH!;
    if (MODE === "ixi") { truthPath = path.join(OUT_DIR, "identity.json"); fs.writeFileSync(truthPath, JSON.stringify({ matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })); }
    const refRun = MODE === "ucsf" ? spawnSync(PY, ["-I", REF_SCRIPT, "mask", tckPath, SEG_NII!, SEG_LABEL, String(MARGIN)], { encoding: "utf8" }) : spawnSync(PY, ["-I", REF_SCRIPT, "lines", tckPath, truthPath, SPHERE!, String(MARGIN)], { encoding: "utf8" });
    check(refRun.status === 0, "（前提）参照の計算が通る", refRun.stderr);
    type RefSet = { throughLo: number; throughHi: number; withinLo: number; withinHi: number; nearest: number };
    const ref = JSON.parse(refRun.stdout) as { lines: number; volumeMl: number; registered: RefSet; unregistered: RefSet };
    note(`参照（T で写した正解）: 線 ${ref.lines} 本、通る ${ref.registered.throughLo}〜${ref.registered.throughHi}、${MARGIN} mm 以内 ${ref.registered.withinLo}〜${ref.registered.withinHi}、最短 ${ref.registered.nearest.toFixed(2)} mm`);
    note(`参照（位置合わせを外した場合）: 通る ${ref.unregistered.throughLo}〜${ref.unregistered.throughHi}、${MARGIN} mm 以内 ${ref.unregistered.withinLo}〜${ref.unregistered.withinHi}、最短 ${ref.unregistered.nearest.toFixed(2)} mm`);

    const hostStatus = async () => (await t("tract-host-status").textContent()) ?? "";
    const parseResult = (txt: string) => {
      const m = /評価した線 (\d+) 本のうち、腫瘍を通る (\d+) 本、縁から [\d.]+ mm 以内 (\d+) 本、それより遠い (\d+) 本。腫瘍に最も近い線までの距離: ([\d.]+) mm/.exec(txt);
      const v = /([\d.]+) mL/.exec(txt);
      return m ? { evaluated: +m[1], through: +m[2], near: +m[3], far: +m[4], nearest: +m[5], volumeMl: v ? +v[1] : NaN } : null;
    };
    const waitResult = async (prev: string[]) => {
      await viewer.waitForFunction(([s2, s3, pv]: [string, string, string[]]) => { const a2 = document.querySelector(s2)?.textContent ?? ""; const b2 = document.querySelector(s3)?.textContent ?? ""; return (a2 !== pv[0] && a2 !== "") || (b2 !== pv[1] && /表示/.test(b2)); }, [inWin("tumor-result"), inWin("tract-host-status"), prev] as [string, string, string[]], { timeout: 300_000 }).catch(() => undefined);
      await viewer.waitForTimeout(1500);
    };

    // 1. 腫瘍を選んで表示（距離・色・絞り込みは既定のまま）
    await tsel.selectOption(topts[tIdx].v);
    check((await t("tumor-margin").inputValue()) === "5", "（既定）近いとみなす距離は 5 mm");
    await t("tract-show-host").scrollIntoViewIfNeeded();
    const prev1 = [(await t("tumor-result").textContent()) ?? "", await hostStatus()];
    const v3d = await driver.waitForNewPage(() => t("tract-show-host").click(), (u) => u.includes("viewer3d")).catch(() => null);
    await waitResult(prev1);
    const res1Txt = (await t("tumor-result").textContent()) ?? "";
    const st1 = await hostStatus();
    note(`画面の文: ${res1Txt.slice(0, 260)}`);
    note(`表示の文: ${st1.slice(0, 140)}`);
    const r1 = parseResult(res1Txt);
    check(!!r1 && /表示しました/.test(st1), "🔴 腫瘍との関係の結果が画面に出て、3D ビューアに表示できた", [res1Txt, st1]);
    if (r1) {
      check(r1.evaluated === ref.lines, "評価した線の本数が、保存した tck の本数と一致する", [r1.evaluated, ref.lines]);
      check(Math.abs(r1.volumeMl - ref.volumeMl) < 0.01, `腫瘍の体積が正解（${MODE === "ucsf" ? "NIfTI のラベルの画素数" : "sphere.json"}）の値（${ref.volumeMl.toFixed(2)} mL）と一致する`, r1.volumeMl);
      check(r1.through + r1.near + r1.far === r1.evaluated, "通る・近い・遠いの合計が評価した線と一致する", r1);
      if (NOGT) {
        note(`${MODE === "ucsf" ? "UCSF-PDGM（ヘッダー座標どうしの参照は計測のみ）" : "IXI"}（正解なし）: 通る ${r1.through} 本、${MARGIN} mm 以内 ${r1.through + r1.near} 本、最短 ${r1.nearest.toFixed(1)} mm。恒等で作った参照は 通る ${ref.registered.throughLo}〜${ref.registered.throughHi}、${MARGIN} mm 以内 ${ref.registered.withinLo}〜${ref.registered.withinHi}、最短 ${ref.registered.nearest.toFixed(1)} mm（位置合わせの 2.5 mm ほどのずれの分は一致しない）`);
        check(r1.through > 0, "（実データ）腫瘍を通る線がある", r1.through);
      } else if (MODE === "far") {
        check(r1.through === 0 && ref.registered.throughHi === 0, "🔴 束から離れた球: 通る線は 0 本（参照も 0）", [r1.through, ref.registered.throughHi]);
      } else {
        check(r1.through > 0, "（前提）腫瘍を通る線がある", r1.through);
        check(r1.through >= ref.registered.throughLo && r1.through <= ref.registered.throughHi, `🔴 通る線の本数 ${r1.through} が、参照の範囲 ${ref.registered.throughLo}〜${ref.registered.throughHi} に入る`, r1.through);
        check(!(r1.through >= ref.unregistered.throughLo && r1.through <= ref.unregistered.throughHi), `🔴 負例: 位置合わせを外した参照の範囲 ${ref.unregistered.throughLo}〜${ref.unregistered.throughHi} には入らない（検査が位置合わせの誤りを検出できる）`, r1.through);
      }
      const within = r1.through + r1.near;
      if (!NOGT) check(within >= ref.registered.withinLo && within <= ref.registered.withinHi, `🔴 ${MARGIN} mm 以内（通る＋近い）の本数 ${within} が、参照の範囲 ${ref.registered.withinLo}〜${ref.registered.withinHi} に入る`, within);
      if (!NOGT) check(Math.abs(r1.nearest - ref.registered.nearest) <= 1.8, `最短距離 ${r1.nearest.toFixed(1)} mm が参照 ${ref.registered.nearest.toFixed(1)} mm の ±1.8 mm（格子の量子化）に入る`, [r1.nearest, ref.registered.nearest]);
    }
    const regText = (await t("overlay-register-result").textContent()) ?? "";
    note(`位置合わせの文: ${regText.replace(/\s+/g, " ").slice(0, 300)}`);
    check(/位置合わせ（剛体）の結果/.test(regText), "位置合わせ（剛体）が働いている（腫瘍の座標へ線を写した）", regText);
    if (v3d) {
      await v3d.setViewportSize({ width: 1500, height: 950 });
      await v3d.waitForFunction("window.__graphyDebug.getScene3dLines().length >= 1", null, { timeout: 180_000 });
      await v3d.waitForTimeout(3500);
      const scene = (await v3d.evaluate("window.__graphyDebug.getScene3dLines(5000)")) as { lineCount: number }[];
      check(scene[0].lineCount > 1000 || MODE === "far", "3D 窓に線が出ている", scene[0].lineCount);
      const cv = await v3d.locator("canvas").first().boundingBox();
      await v3d.screenshot({ path: path.join(OUT_DIR, "1-colored-lines.png") });
      if (cv) {
        const box = `${Math.round(cv.x)},${Math.round(cv.y)},${Math.round(cv.x + cv.width)},${Math.round(cv.y + cv.height)}`;
        const colors1 = JSON.parse(spawnSync(PY, ["-I", REF_SCRIPT, "colors", path.join(OUT_DIR, "1-colored-lines.png"), box], { encoding: "utf8" }).stdout || "{}") as { through: number; near: number };
        note(`3D 窓の画素: 通る線の色（赤紫）${colors1.through}、近い線の色（黄）${colors1.near}`);
        if (NOGT) note("実データ: 既定の Ortho では 3 断面が線の多くを隠し、線も短い（中央 26 mm）ので、色の画素数は判定に使わない。色と ROI の面の共存はスラブ・Surface の画像（2-with-roi-*.png、3-only-related.png）を目で見て判定した");
        else if (MODE === "far") check(colors1.through === 0, "負例: 腫瘍を通る線が無いとき、赤紫の画素は 0", colors1);
        else check(colors1.through > 30 && colors1.near > 30, "🔴 3D 窓に、通る線（赤紫）と近い線（黄）の色が出ている（各 30 画素超。細い線のため）", colors1);
      }
      // 2. 腫瘍の ROI を面として同じ窓へ重ねる（本体の［追加］）
      await v3d.getByText(/2D ビューアの ROI から 3D ROI を追/).first().click();
      await v3d.waitForTimeout(800);
      const addBtn = v3d.getByRole("button", { name: "追加", exact: true });
      const wantBtns = MODE === "ucsf" ? 3 : 1; // ucsf は 3 セグメント（ラベル 1・2・4）が並ぶ
      check((await addBtn.count()) === wantBtns, `3D 窓の ROI 一覧に、読み込んだ SEG の腫瘍がある（［追加］が ${wantBtns} 個）`, await addBtn.count());
      if ((await addBtn.count()) > 0) {
        // 関係の判定に使ったセグメントと同じ行の［追加］を押す（先頭を押すと別のセグメントを重ねてしまう）
        let pick = 0;
        if (MODE === "ucsf") {
          const idx = await addBtn.evaluateAll((bs, lab) => bs.findIndex((b) => { let e: HTMLElement | null = b as HTMLElement; for (let i = 0; i < 4 && e; i++, e = e.parentElement) { const tx = e.textContent ?? ""; if (tx.includes("Label")) return tx.includes(`Label ${lab} `) && (tx.match(/Label \d/g) ?? []).length === 1; } return false; }), SEG_LABEL);
          check(idx >= 0, `（前提）ラベル ${SEG_LABEL} の行の［追加］を特定できた`, idx);
          pick = Math.max(idx, 0);
        }
        await addBtn.nth(pick).click();
        await v3d.waitForFunction(() => /済|imported|取り込み済/.test(document.body.innerText) || document.querySelectorAll('[data-testid^="scene3d-row-"]').length >= 2, undefined, { timeout: 60_000 }).catch(() => undefined);
        await v3d.waitForTimeout(3000);
        const rowsN = await v3d.locator('[data-testid^="scene3d-row-"]').count();
        check(rowsN >= 2, "ROI の面が物体に加わった（線維束と合わせて 2 つ以上）", rowsN);
        const st = (await v3d.evaluate("window.__graphyDebug.getScene3dState()")) as { id: string; kind: string; color: number[] | null; opacity: number | null; visible: boolean | null; inputPointCount: number }[];
        note(`3D 窓の物体: ${JSON.stringify(st)}`);
        const roiObj = st.find((o) => o.kind === "roi");
        check(!!roiObj && roiObj.visible === true && (roiObj.inputPointCount ?? 0) > 100, "ROI の面の物体があり、表示中で、メッシュの点がある", roiObj);
        for (const m of ["ortho", "vr", "mip", "slab", "surface"]) {
          await v3d.locator(`[data-testid="viewer3d-mode-${m}"]`).click().catch(() => undefined);
          await v3d.waitForTimeout(3500);
          await v3d.screenshot({ path: path.join(OUT_DIR, `2-with-roi-${m}.png`) });
        }
      } else {
        unreached.push("3D 窓の［追加］ボタンが見つからず、ROI の面との重ね表示は未確認");
      }
    } else {
      check(false, "3D 窓が開いた");
    }

    // 3. 「関係する線だけ」: 通る線・近い線だけが残る（遠い線が消える）
    if (r1 && MODE !== "far") {
      await t("tumor-only").check();
      const prev2 = [(await t("tumor-result").textContent()) ?? "", await hostStatus()];
      await t("tract-show-host").click();
      await viewer.waitForFunction((s2) => /表示しました/.test(document.querySelector(s2)?.textContent ?? "") , inWin("tract-host-status"), { timeout: 120_000 }).catch(() => undefined);
      await viewer.waitForTimeout(2500);
      void prev2;
      const st2 = await hostStatus();
      // 表示の上限を超えると間引く（文に「N 本のうち M 本に間引いています」と出る）。選んだ総数 N が通る＋近い、3D 窓の本数が表示した M と一致することを見る。
      const thin = /(\d+) 本のうち (\d+) 本に間引/.exec(st2);
      const shownTotal = thin ? Number(thin[1]) : Number(/線 (\d+) 本/.exec(st2)?.[1] ?? NaN);
      const shownLines = thin ? Number(thin[2]) : shownTotal;
      check(shownTotal === r1.through + r1.near, `🔴 絞り込みで、通る＋近い ${r1.through + r1.near} 本だけが対象になる${thin ? `（表示は上限のため ${shownLines} 本に間引き）` : ""}`, st2);
      if (v3d) {
        const scene2 = (await v3d.evaluate("window.__graphyDebug.getScene3dLines(10)")) as { lineCount: number }[];
        check(scene2[0].lineCount === shownLines, "3D 窓の線の本数が、表示した本数と同じ", [scene2[0].lineCount, shownLines]);
        await v3d.screenshot({ path: path.join(OUT_DIR, "3-only-related.png") });
      }
    }
    if (r1 && MODE === "far") {
      // 負例: 関係する線だけ、でも近い線も無ければ、理由つきで断る（空の窓を出さない）。距離を 1 mm にして確かめる。
      await t("tumor-only").check();
      await t("tumor-margin").fill("1");
      await t("tract-show-host").click();
      await viewer.waitForFunction((s2) => /表示できません/.test(document.querySelector(s2)?.textContent ?? ""), inWin("tract-host-status"), { timeout: 120_000 }).catch(() => undefined);
      const st3 = await hostStatus();
      check(/ありません/.test(st3) && /表示できません/.test(st3), "🔴 負例: 関係する線が 1 本も無いときは、理由つきで断る", st3);
    }
    if (MODE !== "ucsf") unreached.push("実際の脳腫瘍（SEG は球の合成。形の複雑な腫瘍・浮腫の扱いは未確認）");
    else unreached.push("実症例の線の正しさ（真値なし。腫瘍周辺の走行が解剖として妥当かは専門家の目視が要る）");
    unreached.push("拡散画像（EPI）の歪みを直す非剛体の位置合わせ（対象外。境界付近の判定は数 mm の不確かさがある）");
  } finally {
    await driver.stop().catch(() => undefined);
    fs.rmSync(userData, { recursive: true, force: true });
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  for (const f of failures) console.log(` - 失敗: ${f}`);
  for (const f of unreached) console.log(` - 未達: ${f}`);
  for (const f of measured) console.log(` - 計測: ${f}`);
  console.log(`出力: ${OUT_DIR}`);
  void createHash;
  return failures.length > 0 ? 1 : 0;
}
main().then((c) => { process.exitCode = c; }).catch((e) => { console.error(e); process.exitCode = 1; });
