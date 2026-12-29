/*
 * Lesion Evanesco（効果判定プラグイン）の、臓器・コメント・サマリ・逸脱の一覧・経時グラフ・
 * 効果判定レポート（PDF）の実機検証。
 *
 * 実行:  cd automator && npx tsx src/spike/lesionReportCheck.ts
 *        プラグインの場所は LESION_EVANESCO_REPO で変えられる（既定は ~/graphy-workspace の作業コピー）。
 *
 * <p><b>何を確かめるか</b>: 値の式と書式はプラグイン側の vitest で固定してある。ここで見るのは
 * 実アプリで「操作して、そのとおりに動く」ことである。
 *
 *   1. 基線: 臓器が未入力の標的に逸脱が出て、臓器を選ぶと消える。病変名が「臓器＋通し番号」になる。
 *      コメント・時点のサマリを書いて確定すると、書き換えられなくなる
 *   2. フォロー（その検査だけを開く。基線は記録から補う）: 基線と断面の向きが違う・原画像でない、が逸脱に出る（正例）。
 *      同じ操作を、撮像条件のそろった被験者で行うと出ない（負例）
 *   3. 経時グラフが時点 2 つで現れ、実測値・基線比・最小値比を切り替えられる
 *   4. PDF をファイルに保存でき、氏名・生年月日・施設名・総合効果・計測値・コメント・サマリ・
 *      キャプチャ画像が入っている（画面の値と突き合わせる）
 *   5. PDF を検査に保存（DICOM の Encapsulated PDF）: 確認で断ると増えず、進めると 1 つ増える
 *   6. 基線で標的を 2 個測り、フォローで 1 個だけ測る: フォローは評価不能（NE）で、径の和を出さない。
 *      理由に測っていない標的の番号が出る。PDF にも同じ文が入る。もう 1 個を測ると、和が出て判定される（対照）
 *
 * <p>前提: backend jar、プラグイン側で `npm run build` 済みの ui.js、`npm run phantom` 済み、
 * poppler（pdftotext・pdfimages・pdffonts・pdftoppm）。
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { dragOnCanvasHost } from "../common/pointerDrag.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const PLUGIN_REPO = process.env.LESION_EVANESCO_REPO ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-lesion-evanesco");
const PLUGIN_ID = "lesion-evanesco";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "lesion-report-check");
const TP0 = "TP0_20260105.dcm";
const TP1 = "TP1_20260302.dcm";
const COMMENT = "辺縁が不明瞭";
const SUMMARY = "基線。肝に標的 1 個。";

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
  if (!fs.existsSync(uiJs)) throw new Error(`${uiJs} がありません。先に (cd ${PLUGIN_REPO} && npm run build) を実行してください。`);
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.mkdirSync(dst, { recursive: true });
  fs.copyFileSync(path.join(PLUGIN_REPO, "plugin.json"), path.join(dst, "plugin.json"));
  fs.copyFileSync(uiJs, path.join(dst, "ui.js"));
  console.log(`プラグインを配置: ${dst}`);
}

async function importOne(httpPort: number, patient: string, fileName: string): Promise<void> {
  const file = path.join(PLUGIN_REPO, "phantom", patient, fileName);
  if (!fs.existsSync(file)) throw new Error(`${file} がありません。(cd ${PLUGIN_REPO} && npm run phantom) を実行してください。`);
  const res = await fetch(`http://127.0.0.1:${httpPort}/api/import/paths`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paths: [file] }),
  });
  if (!res.ok) throw new Error(`import failed: ${res.status}`);
  console.log(`  import ${patient}/${fileName}: ${JSON.stringify(await res.json())}`);
}

/** 検査日（YYYYMMDD）の検査を 2D ビューアで開く。一覧の並び順に任せない。 */
async function openViewer(driver: DesktopDriver, studyDate: string): Promise<Page> {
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
  const studies = (await (await fetch(`http://localhost:${driver.ports.http}/api/studies`)).json()) as { studyInstanceUid: string; studyDate?: string }[];
  const study = studies.find((s) => (s.studyDate ?? "").replace(/-/g, "") === studyDate);
  if (!study) throw new Error(`検査日 ${studyDate} の検査がありません: ${JSON.stringify(studies.map((s) => s.studyDate))}`);
  await selectFirstStudy(mainPage, createStepRecorder());
  // 先頭の行は selectFirstStudy が選んである。もう一度押すと選択が外れるので、別の行のときだけ押す。
  const firstRow = await mainPage.locator('[data-testid^="study-row-"]').first().getAttribute("data-testid");
  if (firstRow !== `study-row-${study.studyInstanceUid}`) {
    await mainPage.getByTestId(`study-row-${study.studyInstanceUid}`).click();
    await mainPage.waitForTimeout(800);
  }
  const seriesRow = mainPage.locator('[data-testid^="series-row-"]').first();
  await seriesRow.waitFor({ state: "visible", timeout: 15_000 });
  await seriesRow.click();
  await mainPage.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
  await mainPage.waitForTimeout(1500);
  const viewer = await driver.waitForNewPage(
    () => mainPage.getByTestId("viewer2d-toolbar-button").click(),
    (url) => url.includes("2dviewer"),
  );
  await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
  await viewer.waitForTimeout(2500);
  return viewer;
}

/** プラグインの端末ローカルの記録を消す（前の実行・前の被験者が混ざらないように）。 */
async function clearPluginStorage(viewer: Page): Promise<number> {
  return (await viewer.evaluate(`
    (function () {
      var keys = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf("lesion-evanesco.") === 0) keys.push(k);
      }
      for (var j = 0; j < keys.length; j++) localStorage.removeItem(keys[j]);
      return keys.length;
    })()
  `)) as number;
}

async function measure(viewer: Page, dx: number, fracY = 0.5): Promise<void> {
  await viewer.getByTestId("viewer2d-menu-measure").click();
  await viewer.getByRole("button", { name: /長径・短径|Long\/short axis/ }).first().click();
  await viewer.waitForTimeout(300);
  await dragOnCanvasHost(viewer, "viewer2d-canvas-host", dx, 0, 0, 10, { fracX: 0.28, fracY });
  await viewer.waitForTimeout(800);
}

async function openPanel(viewer: Page): Promise<void> {
  await viewer.getByTestId("viewer2d-menu-plugins").click();
  await viewer.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
  await viewer.getByTestId("lesion-evanesco-panel").waitFor({ state: "visible", timeout: 15_000 });
  // 画像のタグの読み込みと再評価を待つ。
  await viewer.waitForTimeout(2000);
}

/** パネルを左と下へ広げる（病変の表の右端のコメント欄まで写るように）。 */
async function widenPanel(viewer: Page): Promise<void> {
  const box = await viewer.getByTestId("le-resize").boundingBox();
  if (!box) return;
  await viewer.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await viewer.mouse.down();
  await viewer.mouse.move(box.x + box.width / 2 - 520, box.y + box.height / 2 + 90, { steps: 12 });
  await viewer.mouse.up();
  await viewer.waitForTimeout(400);
}
/** 目印の要素が見える位置までパネルを送ってから、窓を撮る。 */
async function shot(viewer: Page, name: string, testIdPrefix?: string): Promise<void> {
  if (testIdPrefix) await viewer.locator(`[data-testid^="${testIdPrefix}"]`).first().scrollIntoViewIfNeeded().catch(() => {});
  await viewer.waitForTimeout(300);
  await viewer.screenshot({ path: path.join(OUT_DIR, name) });
}

interface PanelState {
  rows: { label: string; date: string; sum: string; response: string; source: string }[];
  /** 画面上の ROI がある病変の行（時点・ID・病変名・臓器・計測値）。 */
  lesions: { tp: string; id: string; name: string; organ: string; size: string }[];
  /** 逸脱の箱の中身（種別 → 文）。 */
  deviations: { kind: string; text: string }[];
}
async function readPanel(viewer: Page): Promise<PanelState> {
  return viewer.evaluate(`
    (function () {
      var txt = function (e) { return ((e && e.textContent) || "").trim(); };
      var rows = [];
      var trs = document.querySelectorAll('[data-testid="le-timeline"] tbody tr');
      for (var i = 0; i < trs.length; i++) {
        var c = trs[i].querySelectorAll("td");
        rows.push({ label: txt(c[0]).replace("⚠", "").trim(), date: txt(c[1]), sum: txt(c[2]), response: txt(c[5]), source: txt(c[6]) });
      }
      var lesions = [];
      var lr = document.querySelectorAll('[data-testid^="le-lesion-"]');
      for (var m = 0; m < lr.length; m++) {
        var d = lr[m].querySelectorAll("td");
        if (d.length >= 13) lesions.push({ tp: txt(d[1]), id: txt(d[2]), name: txt(d[3]), organ: txt(d[5]), size: txt(d[7]) });
      }
      var deviations = [];
      var ds = document.querySelectorAll('[data-testid^="le-eligibility-"]');
      for (var k = 0; k < ds.length; k++) deviations.push({ kind: ds[k].getAttribute("data-testid").replace("le-eligibility-", ""), text: txt(ds[k]) });
      return { rows: rows, lesions: lesions, deviations: deviations };
    })()
  `) as Promise<PanelState>;
}

/**
 * 画面上の ROI の行を押して編集欄を開き、追跡 ID と臓器を付ける。
 * 入力は `change` で確定し、そのたびにパネルが作り直されるので、要素は都度取り直す。
 */
async function setAttributes(viewer: Page, rowLabel: string, organ: string | null): Promise<void> {
  const openEditor = async () => {
    if ((await viewer.getByTestId("le-editor").count()) > 0) return;
    await viewer.locator('[data-testid^="le-lesion-"]').filter({ hasText: rowLabel }).first().click();
    await viewer.getByTestId("le-editor").waitFor({ state: "visible", timeout: 5000 });
  };
  await openEditor();
  const id = viewer.getByTestId("le-tracking-id");
  await id.fill("1");
  await id.blur();
  await viewer.waitForTimeout(700);
  if (organ) {
    await openEditor();
    await viewer.getByTestId("le-organ").selectOption(organ);
    await viewer.waitForTimeout(700);
  }
}

const kinds = (p: PanelState) => p.deviations.map((d) => d.kind);

/**
 * その時点の病変の行のうち、追跡 ID の欄が `idText` と一致する（`match` が偽なら一致しない）最初の行を開き、
 * 追跡 ID と臓器を付ける。標的を 2 個以上測るときに、行を取り違えないために使う。
 */
async function setAttributesById(viewer: Page, rowLabel: string, idText: string, match: boolean, newId: string, organ: string): Promise<void> {
  const open = async (wantId: string, wantMatch: boolean) => {
    if ((await viewer.getByTestId("le-editor").count()) > 0) return;
    const index = (await viewer.evaluate(
      ({ label, id, m }) => {
        const rows = Array.from(document.querySelectorAll('tr[data-testid^="le-lesion-"]'));
        for (let i = 0; i < rows.length; i++) {
          const d = rows[i].querySelectorAll("td");
          if (d.length < 13 || !(d[1].textContent ?? "").includes(label)) continue;
          if (((d[2].textContent ?? "").trim() === `#${id}`) === m) return i;
        }
        return -1;
      },
      { label: rowLabel, id: wantId, m: wantMatch },
    )) as number;
    if (index < 0) throw new Error(`病変の行が見つからない（${rowLabel}・ID ${wantMatch ? "=" : "≠"} ${wantId}）`);
    // 追跡 ID を付ける前の行は同じ testid を持つので、番号で選ぶ。
    await viewer.locator('tr[data-testid^="le-lesion-"]').nth(index).click();
    await viewer.getByTestId("le-editor").waitFor({ state: "visible", timeout: 5000 });
  };
  await open(idText, match);
  const id = viewer.getByTestId("le-tracking-id");
  await id.fill(newId);
  await id.blur();
  await viewer.waitForTimeout(700);
  await open(newId, true);
  await viewer.getByTestId("le-organ").selectOption(organ);
  await viewer.waitForTimeout(700);
  await viewer.getByTestId("le-editor-close").click();
  await viewer.waitForTimeout(700);
}

/** 時点の行（総合効果判定の表）の全文。理由の文を読むのに使う。 */
async function timelineText(viewer: Page, label: string): Promise<string> {
  return (await viewer.evaluate((l) => {
    const trs = Array.from(document.querySelectorAll('[data-testid="le-timeline"] tbody tr'));
    const tr = trs.find((r) => (r.querySelector("td")?.textContent ?? "").includes(l));
    return (tr?.textContent ?? "").replace(/\s+/g, " ");
  }, label)) as string;
}

/**
 * 標的の計測が欠けた時点。基線で標的を 2 個測り、フォローで 1 個だけ測る。
 * 2 個目の ROI は画像の別の位置に引いた線で、病変に合わせていない（見るのは判定の規則）。
 */
async function missingTarget(patient: string): Promise<void> {
  console.log(`\n[${patient}] 標的の計測が欠けた時点: 基線で標的を 2 個測る`);
  let baselineSum = "";
  let driver = new DesktopDriver();
  await driver.start();
  try {
    await resetDb(driver.ports.http);
    await importOne(driver.ports.http, patient, TP0);
    const viewer = await openViewer(driver, "20260105");
    console.log(`  プラグインの記録を消去: ${await clearPluginStorage(viewer)} キー`);
    await measure(viewer, 70);
    await measure(viewer, 40, 0.8);
    await openPanel(viewer);
    await widenPanel(viewer);
    await setAttributesById(viewer, "Baseline", "1", false, "1", "liver");
    await setAttributesById(viewer, "Baseline", "1", false, "2", "liver");
    const p = await readPanel(viewer);
    console.log(JSON.stringify(p, null, 2));
    const ids = p.lesions.filter((l) => l.tp.includes("Baseline")).map((l) => l.id).sort();
    check(JSON.stringify(ids) === JSON.stringify(["#1", "#2"]), "（前提）基線に標的が 2 個（追跡 ID 1・2）", p.lesions);
    baselineSum = p.rows[0]?.sum ?? "";
    const sizes = p.lesions.map((l) => parseFloat(l.size));
    check(/^\d+\.\d$/.test(baselineSum) && Math.abs(parseFloat(baselineSum) - (sizes[0] + sizes[1])) < 0.11, "（前提）基線の径の和が 2 個の和", { baselineSum, sizes });
    await viewer.waitForTimeout(3000);
    await viewer.close().catch(() => {});
  } finally {
    await driver.stop();
  }
  if (!baselineSum) return;

  console.log(`\n[${patient}] フォローで標的を 1 個だけ測る`);
  driver = new DesktopDriver();
  await driver.start();
  try {
    await importOne(driver.ports.http, patient, TP1);
    const viewer = await openViewer(driver, "20260302");
    await measure(viewer, 40);
    await openPanel(viewer);
    await widenPanel(viewer);
    await setAttributesById(viewer, "Follow-up 1", "1", false, "1", "liver");
    await viewer.waitForTimeout(1500);
    let p = await readPanel(viewer);
    console.log(JSON.stringify(p, null, 2));
    let fu = p.rows.find((r) => r.label === "Follow-up 1");
    const line = await timelineText(viewer, "Follow-up 1");
    console.log(`  行: ${line}`);
    check(p.rows.find((r) => r.label === "Baseline")?.sum === baselineSum, "（前提）基線が記録から補われ、径の和が 1 回目と同じ", p.rows);
    check(fu?.response === "NE", "🔴 標的 #2 を測っていないフォローは、評価不能（NE）になる", fu);
    check(fu?.sum === "—", "🔴 一部の標的だけの和を、径の和の欄に出さない", fu?.sum);
    check(/標的病変 #2 の計測値が無い/.test(line) && /4\.4\.2/.test(line), "理由に、測っていない標的の番号と出典の節が出る", line);
    check(((await viewer.getByTestId("le-chart-partial").first().textContent().catch(() => "")) ?? "").includes("#2"), "経時グラフに、合計から除いた標的の注記が出る");
    await shot(viewer, `${patient}-7-missing-target.png`, "le-header");
    await shot(viewer, `${patient}-7b-missing-target-chart.png`, "le-chart");

    const pdfPath = path.join(OUT_DIR, "saved", "missing-target.pdf");
    fs.mkdirSync(path.dirname(pdfPath), { recursive: true });
    fs.rmSync(pdfPath, { force: true });
    await driver.app.evaluate(({ dialog }, file) => {
      (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: file });
    }, pdfPath);
    await viewer.getByTestId("le-export-pdf").scrollIntoViewIfNeeded();
    await viewer.getByTestId("le-export-pdf").click();
    let size = -1;
    for (let i = 0; i < 120; i++) {
      const s = fs.existsSync(pdfPath) ? fs.statSync(pdfPath).size : 0;
      if (s > 0 && s === size) break;
      size = s;
      await new Promise((r) => setTimeout(r, 500));
    }
    const saved = fs.existsSync(pdfPath) && fs.readFileSync(pdfPath).subarray(0, 5).toString() === "%PDF-";
    check(saved, "（前提）PDF を保存できる");
    if (saved) {
      const txt = spawnSync("pdftotext", ["-layout", pdfPath, "-"], { encoding: "utf8" }).stdout.replace(/\s+/g, " ");
      fs.writeFileSync(path.join(OUT_DIR, "saved", "missing-target.txt"), txt);
      check(/NE/.test(txt) && txt.replace(/ /g, "").includes("標的病変#2の計測値が無い"), "🔴 PDF の総合効果判定の一覧にも、NE と同じ理由が入る");
      spawnSync("pdftoppm", ["-r", "80", "-png", "-f", "1", "-l", "1", pdfPath, path.join(OUT_DIR, "saved", "missing-target-page")]);
    }

    // 対照: もう 1 個を測ると、和が出て判定される。
    // 広げたパネルが計測メニューを覆うので、閉じてから測り、開き直す。
    await viewer.getByTestId("le-close").click();
    await viewer.waitForTimeout(500);
    await measure(viewer, 25, 0.8);
    await openPanel(viewer);
    await widenPanel(viewer);
    await setAttributesById(viewer, "Follow-up 1", "1", false, "2", "liver");
    await viewer.waitForTimeout(1500);
    p = await readPanel(viewer);
    console.log(JSON.stringify(p.rows, null, 2));
    fu = p.rows.find((r) => r.label === "Follow-up 1");
    check(!!fu && fu.response !== "NE" && /^\d+\.\d$/.test(fu.sum), "🔴 対照: 標的 #2 も測ると、径の和が出て判定される", fu);
    check((await viewer.getByTestId("le-chart-partial").count()) === 0, "対照: グラフの注記が消える");
    await shot(viewer, `${patient}-8-missing-target-control.png`, "le-header");
    await viewer.waitForTimeout(2000);
    await viewer.close().catch(() => {});
  } finally {
    await driver.stop();
  }
}

/** 1 回目の起動: 基線だけを取り込み、測って、臓器・コメント・サマリを入れて確定する。 */
async function baseline(patient: string, full: boolean): Promise<string> {
  console.log(`\n[${patient}] 基線（2026-01-05）だけを取り込む`);
  const driver = new DesktopDriver();
  await driver.start();
  let sum = "";
  try {
    await resetDb(driver.ports.http);
    await importOne(driver.ports.http, patient, TP0);
    const viewer = await openViewer(driver, "20260105");
    console.log(`  プラグインの記録を消去: ${await clearPluginStorage(viewer)} キー`);
    await measure(viewer, 70);
    await openPanel(viewer);
    await widenPanel(viewer);
    let p = await readPanel(viewer);
    check(p.rows.length === 1 && p.lesions.length === 1, "（前提）時点 1 つ・病変 1 つが出る", { rows: p.rows.length, lesions: p.lesions.length });

    await setAttributes(viewer, "Baseline", null);
    p = await readPanel(viewer);
    if (full) {
      check(kinds(p).includes("target-organ-missing"), "🔴 臓器が未入力の標的は、逸脱の一覧に出る", p.deviations);
      await shot(viewer, `${patient}-0-organ-missing.png`, "le-eligibility");
      check((await viewer.getByTestId("le-chart-svg").count()) === 0, "時点が 1 つの間は、経時グラフを出さない");
    }
    await setAttributes(viewer, "Baseline", "liver");
    p = await readPanel(viewer);
    console.log(JSON.stringify(p, null, 2));
    if (full) {
      await shot(viewer, `${patient}-0b-editor.png`, "le-editor");
      check(!kinds(p).includes("target-organ-missing"), "🔴 臓器を一覧から選ぶと、その逸脱が消える", p.deviations);
      check(p.lesions[0]?.organ === "肝", "臓器が病変の表に出る", p.lesions[0]);
      check(p.lesions[0]?.name === "肝 1", "病変名が「臓器＋通し番号」になる", p.lesions[0]);
    }
    // 撮像条件を読めている（「確認できない」が残っていない）。読めていなければ、後の負例が空振りする。
    check(!kinds(p).some((k) => /unknown/.test(k)), "（前提）画像のタグを読めている（「確認できない」が無い）", p.deviations);
    sum = p.rows[0]?.sum ?? "";
    check(/^\d+\.\d$/.test(sum), "径の和が数値で出る", sum);

    // 編集欄を閉じ、コメントとサマリを書いて確定する。
    await viewer.getByTestId("le-editor-close").click();
    const comment = viewer.locator('input[data-testid^="le-comment-"]').first();
    await comment.fill(COMMENT);
    await comment.blur();
    await viewer.waitForTimeout(700);
    const summary = viewer.locator('textarea[data-testid^="le-summary-"]').first();
    await summary.fill(SUMMARY);
    await summary.blur();
    await viewer.waitForTimeout(700);
    if (full) {
      check((await viewer.locator('input[data-testid^="le-comment-"]').first().inputValue()) === COMMENT, "病変のコメントが残る（描き直しの後も）");
      await viewer.locator('[data-testid^="le-finalize-"]').first().click();
      await viewer.waitForTimeout(700);
      check((await viewer.locator('[data-testid^="le-finalized-"]').count()) === 1, "🔴［確定］を押すと、確定の日付が出る");
      check(await viewer.locator('textarea[data-testid^="le-summary-"]').first().isDisabled(), "確定した時点のサマリは書き換えられない");
      check((await viewer.locator('input[data-testid^="le-comment-"]').count()) === 0 && ((await viewer.locator('[data-testid^="le-comment-text-"]').first().textContent()) ?? "") === COMMENT, "確定した時点のコメントは文字になり、書き換えられない");
      await shot(viewer, `${patient}-1-baseline.png`, "le-lesions");
    }
    // 記録の保存（最後の描画から 1.5 秒後）を待つ。
    await viewer.waitForTimeout(3000);
    await viewer.close().catch(() => {});
  } finally {
    await driver.stop();
  }
  return sum;
}

/** 2 回目の起動: フォローだけを取り込み、基線は記録から補う。逸脱・グラフ・PDF を見る。 */
async function followUp(patient: string, baselineSum: string, expectDeviation: boolean): Promise<void> {
  console.log(`\n[${patient}] フォロー（2026-03-02）を取り込み、その検査だけを開く`);
  const driver = new DesktopDriver();
  await driver.start();
  try {
    // DB は作り直さない（プラグインの記録は本体の保存領域にあり、作り直すと消える）。
    // 開くのはフォローの検査だけなので、基線の値は記録から補われる。
    await importOne(driver.ports.http, patient, TP1);
    const viewer = await openViewer(driver, "20260302");
    await measure(viewer, 40);
    await openPanel(viewer);
    await widenPanel(viewer);
    await setAttributes(viewer, "Follow-up 1", "liver");
    await viewer.getByTestId("le-editor-close").click();
    await viewer.waitForTimeout(1500);
    const p = await readPanel(viewer);
    console.log(JSON.stringify(p, null, 2));
    const base = p.rows.find((r) => r.label === "Baseline");
    const fu = p.rows.find((r) => r.label === "Follow-up 1");
    check(p.rows.length === 2 && base?.sum === baselineSum, "（前提）基線が記録から補われ、径の和が 1 回目と同じ", { rows: p.rows, baselineSum });
    check(fu?.response === "PR", "（前提）フォローは PR", fu);

    const tag = expectDeviation ? "正例" : "負例";
    await shot(viewer, `${patient}-2-deviation.png`, "le-header");
    const orient = p.deviations.find((d) => d.kind === "orientation-mismatch");
    const derived = p.deviations.find((d) => d.kind === "derived-image");
    if (expectDeviation) {
      check(!!orient && /冠状断/.test(orient.text) && /軸位断/.test(orient.text), `🔴 ${tag}: 基線（軸位断）と断面の向きが違う（冠状断）と、逸脱に出る`, p.deviations);
      check(!!derived && /Follow-up 1/.test(derived.text), `🔴 ${tag}: 原画像でない（DERIVED）と、逸脱に出る`, p.deviations);
    } else {
      check(!orient && !derived, `🔴 ${tag}: 撮像条件がそろっていると、向き・原画像の逸脱は出ない`, p.deviations);
    }
    check(!kinds(p).some((k) => /unknown/.test(k)), "画像のタグを読めている（基線は記録、フォローは画面。「確認できない」が無い）", p.deviations);
    check(((await viewer.locator('[data-testid^="le-comment-text-"]').first().textContent()) ?? "") === COMMENT, "基線のコメントが記録から出る");
    check((await viewer.locator('textarea[data-testid^="le-summary-"]').first().inputValue()) === SUMMARY, "基線のサマリが記録から出る");

    if (!expectDeviation) {
      await viewer.close().catch(() => {});
      return;
    }

    console.log("\n  経時グラフ");
    const svgText = async () => ((await viewer.getByTestId("le-chart-svg").textContent()) ?? "").replace(/\s+/g, " ");
    check((await viewer.getByTestId("le-chart-svg").count()) === 1, "🔴 時点が 2 つになると、経時グラフが出る");
    const vValue = await svgText();
    check(/\(mm\)/.test(vValue) && /肝 1/.test(vValue), "実測値のグラフに単位（mm）と病変名が出る", vValue.slice(0, 160));
    await shot(viewer, `${patient}-3-chart-value.png`, "le-chart");
    await viewer.getByTestId("le-chart-mode").selectOption("vsBase");
    await viewer.waitForTimeout(500);
    const vBase = await svgText();
    check(vBase !== vValue && /%/.test(vBase) && !/\(mm\)/.test(vBase), "🔴 基線比に切り替えると、縦軸が % になる", vBase.slice(0, 160));
    await shot(viewer, `${patient}-4-chart-vsbase.png`, "le-chart");
    await viewer.getByTestId("le-chart-mode").selectOption("vsNadir");
    await viewer.waitForTimeout(500);
    const vNadir = await svgText();
    check(vNadir !== vBase && /%/.test(vNadir), "🔴 最小値比に切り替えると、グラフが変わる", vNadir.slice(0, 160));
    await shot(viewer, `${patient}-5-chart-vsnadir.png`, "le-chart");

    console.log("\n  レポート（PDF）をファイルに保存");
    const pdfPath = path.join(OUT_DIR, "saved", "response-report.pdf");
    fs.mkdirSync(path.dirname(pdfPath), { recursive: true });
    fs.rmSync(pdfPath, { force: true });
    await driver.app.evaluate(({ dialog }, file) => {
      (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: file });
    }, pdfPath);
    await viewer.getByTestId("le-export-pdf").scrollIntoViewIfNeeded();
    await viewer.getByTestId("le-export-pdf").click();
    let size = -1;
    for (let i = 0; i < 120; i++) {
      const s = fs.existsSync(pdfPath) ? fs.statSync(pdfPath).size : 0;
      if (s > 0 && s === size) break;
      size = s;
      await new Promise((r) => setTimeout(r, 500));
    }
    const saved = fs.existsSync(pdfPath) && fs.readFileSync(pdfPath).subarray(0, 5).toString() === "%PDF-";
    check(saved, `🔴［PDF を保存］でファイルができる（${saved ? fs.statSync(pdfPath).size : 0} バイト）`);
    if (saved) {
      const txt = spawnSync("pdftotext", ["-layout", pdfPath, "-"], { encoding: "utf8" }).stdout;
      fs.writeFileSync(path.join(OUT_DIR, "saved", "response-report.txt"), txt);
      const has = (s: string) => txt.includes(s);
      check(has("効果判定レポート") && has("研究・教育用"), "見出しと「研究・教育用」の注意が入っている");
      check(has("Phantom AcquisitionDeviation") && has(patient), "🔴 患者氏名と患者 ID が入っている");
      check(has("1970-01-02") && has("Phantom Hospital"), "🔴 生年月日と施設名が入っている（画像のタグの値）");
      check(has(baselineSum) && has(fu?.sum ?? "?") && /PR/.test(txt), "🔴 総合効果判定の一覧の値が、画面と同じ（径の和・PR）", { baselineSum, fu: fu?.sum });
      check(has("肝 1") && has(COMMENT) && has(SUMMARY), "病変名・コメント・サマリが入っている");
      check(has("冠状断") && /DERIVED|原画像/.test(txt), "逸脱の一覧が入っている");
      check(has("Follow-up 1") && has("CT #1"), "計測したシリーズが入っている（画面の ROI の時点）", txt.match(/CT #\S+.*/)?.[0]);
      const images = spawnSync("pdfimages", ["-list", pdfPath], { encoding: "utf8" }).stdout.split("\n").filter((l) => /^\s*\d+\s+\d+\s+image/.test(l));
      check(images.length >= 2, `🔴 病変のキャプチャ画像が入っている（基線は記録・フォローは画面。画像 ${images.length} 個）`);
      const fonts = spawnSync("pdffonts", [pdfPath], { encoding: "utf8" }).stdout;
      fs.writeFileSync(path.join(OUT_DIR, "saved", "response-report.fonts.txt"), fonts);
      console.log(fonts.split("\n").slice(0, 8).join("\n"));
      spawnSync("pdftoppm", ["-r", "80", "-png", pdfPath, path.join(OUT_DIR, "saved", "page")]);
    }

    console.log("\n  レポート（PDF）を検査に保存（DICOM）");
    const api = `http://localhost:${driver.ports.http}`;
    const studies = (await (await fetch(`${api}/api/studies`)).json()) as { studyInstanceUid: string; studyDate?: string }[];
    const shown = studies.find((s) => (s.studyDate ?? "").replace(/-/g, "") === "20260302");
    check(studies.length === 2 && !!shown, "（前提）検査は 2 つで、表示中はフォローの検査", studies.length);
    const studyUid = shown!.studyInstanceUid;
    const otherUid = studies.find((s) => s !== shown)!.studyInstanceUid;
    const otherBefore = ((await (await fetch(`${api}/api/studies/${otherUid}/series`)).json()) as unknown[]).length;
    const seriesOf = async () => ((await (await fetch(`${api}/api/studies/${studyUid}/series`)).json()) as { seriesInstanceUid: string }[]).map((x) => x.seriesInstanceUid);
    const before = await seriesOf();
    await viewer.getByTestId("le-export-pdf-dicom").click();
    await viewer.getByTestId("plugin-save-cancel").click({ timeout: 90_000 });
    await viewer.waitForTimeout(2000);
    check((await seriesOf()).length === before.length, "🔴 負例: 本体の確認で断ると、検査にシリーズが増えない");
    await viewer.getByTestId("le-export-pdf-dicom").click();
    await viewer.getByTestId("plugin-save-confirm-button").click({ timeout: 90_000 });
    let after = await seriesOf();
    for (let i = 0; i < 40 && after.length === before.length; i++) {
      await new Promise((r) => setTimeout(r, 500));
      after = await seriesOf();
    }
    const added = after.filter((x) => !before.includes(x));
    check(added.length === 1, "🔴 確認で進めると、表示中の検査にシリーズが 1 つ増える", added.length);
    check(((await (await fetch(`${api}/api/studies/${otherUid}/series`)).json()) as unknown[]).length === otherBefore, "基線の検査（開いていない）には増えない");
    if (added.length === 1) {
      const insts = (await (await fetch(`${api}/api/studies/${studyUid}/series/${added[0]}/instances`)).json()) as { sopInstanceUid: string }[];
      const tags = (await (await fetch(`${api}/api/studies/${studyUid}/series/${added[0]}/instances/${insts[0].sopInstanceUid}/tags`)).json()) as { depth: number; tag: string; value: string }[];
      const tv = (tag: string) => tags.find((x) => x.depth === 0 && x.tag.replace(/[(),\s]/g, "").toUpperCase() === tag)?.value;
      check(insts.length === 1 && tv("00080016") === "1.2.840.10008.5.1.4.1.1.104.1", "増えたのは Encapsulated PDF が 1 枚", { n: insts.length, sop: tv("00080016") });
      check((tv("00100020") ?? "").trim() === patient, "患者 ID は元の検査と同じ", tv("00100020"));
    }
    await shot(viewer, `${patient}-6-after-pdf.png`, "le-record");
    await viewer.close().catch(() => {});
  } finally {
    await driver.stop();
  }
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  installPlugin();

  // 足した場面だけを通すとき（作業中の確認用）。
  const onlyMissing = process.env.LESION_REPORT_ONLY === "missing-target";
  // 正例: フォローだけ冠状断の再構成画像と宣言した被験者。
  const devSum = onlyMissing ? "skip" : await baseline("RECIST-DEVIATION", true);
  if (onlyMissing) console.log("（LESION_REPORT_ONLY=missing-target: 1〜5 は走らせない）");
  else if (devSum) await followUp("RECIST-DEVIATION", devSum, true);
  else failures.push("基線を計測できなかった（RECIST-DEVIATION）");

  // 負例: 同じ操作を、撮像条件のそろった被験者で行う。
  const prSum = onlyMissing ? "skip" : await baseline("RECIST-PR", false);
  if (onlyMissing) void 0;
  else if (prSum) await followUp("RECIST-PR", prSum, false);
  else failures.push("基線を計測できなかった（RECIST-PR）");

  // 標的の計測が欠けた時点（基線 2 個・フォロー 1 個）。
  await missingTarget("RECIST-PR");

  console.log("\n=== 結果 ===");
  if (failures.length === 0) {
    console.log(`${passed} 項目すべて OK。出力: ${OUT_DIR}`);
  } else {
    console.log(`合格 ${passed} 件・FAIL ${failures.length} 件:`);
    for (const f of failures) console.log(`  - ${f}`);
    process.exitCode = 1;
  }
}

await main();
