/*
 * Lesion Evanesco: 計測パターンを、合成の腹部骨盤ファントムと真値の表（truth.json）から通す実アプリ検査。
 *
 * 実行:  cd automator && GNBP_R_DIR=<ファントムの置き場所> LESION_EVANESCO_REPO=<プラグインの作業コピー> \
 *          npx tsx src/spike/lesionPatternCheck.ts
 *        LESION_PATTERN_IDS=PD-NEW,T2-CR で例を絞れる（既定は下の DEFAULT_IDS）。
 *
 * <p>ファントムは、プラグインの作業コピーで `npm run phantom:abdomen -- --out <置き場所> --manifest` で作る
 * （1 例 = 1 患者。`<ID>/TP<n>_<検査日>/` が 1 時点の DICOM、`<ID>/truth.json` が真値）。
 *
 * <p>1 例ごとに、時点の順に検査を開き、truth.json の病変ごとに:
 *   - 病変の中心のスライスへ送り、**真値の長径の両端**に本体の長径・短径ツールを引く
 *     （リンパ節は短径で評価するので、短径の持ち手も真値の両端へ動かす）
 *   - 写っていない病変（消失・結合など）は、もとの位置に短い線を置いて状態を付ける
 *   - `noRoi` の病変は測らない（「写っているが、その回は計測しなかった」パターン）
 *   - プラグインの編集欄で、追跡 ID・種類・状態・臓器・リンパ節を付ける
 * その時点の行の判定と径の和、最後に最良総合効果・確認つきの最良総合効果・増悪日を、truth.json の期待値と比べる。
 * 期待値は生成器の側で手計算したもので、この検査は画面の文字だけを読む。
 *
 * <p>手で引いた線の長さには画面の画素ぶんの誤差があるので、しきい値ちょうどの例はここでは通さない（単体試験で見る）。
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type { Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { dragOnCanvasHost } from "../common/pointerDrag.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const PLUGIN_REPO = process.env.LESION_EVANESCO_REPO ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-lesion-evanesco");
const PHANTOM_DIR = process.env.GNBP_R_DIR ?? "";
const PLUGIN_ID = "lesion-evanesco";
const HOST = "viewer2d-canvas-host";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "lesion-pattern-check");
/** 判定の表（標的 × 非標的 × 新病変、標的なし）の各区分を 1 回は通る例。しきい値ちょうどの例は入れない。 */
const DEFAULT_IDS = [
  "CR-LN", "PR-CONFIRMED", "SD-STABLE", "PD-NADIR", "PD-NEW", "PD-NONTARGET", "NON-CR-NON-PD", "CR-NONTARGET-REMAINS",
  "CR-RECURRENCE", "TOO-SMALL", "T1-CR-CR", "T1-PR-NT-NOT-EVALUATED", "T1-NE-SUBSET", "T1-SUBSET-PD", "T2-CR",
  "T1-CR-NT-NOT-EVALUATED", "T2-NOT-ALL-EVALUATED", "REAPPEAR-NOT-CR", "PR-SD-PR", "T2-CR-UNCONFIRMED",
];
/** 入力の確認（QC）の場面を通す例。追跡の最初の病変で、描いた直後の表示と、誤った追跡 ID の拒否を見る。 */
const QC_SCENE_ID = "PR-CONFIRMED";
/** 標的の無い患者の例。径の和のグラフを出さないことを見る。 */
const NO_TARGET_CHART_ID = "T2-CR";
/** 1 本の線の長さの許容（mm）。画面の 1 画素（約 0.4 mm）の両端ぶんに余裕を足した値。 */
const TOL_MM = 1.0;

type Vec3 = [number, number, number];
interface LesionTruth {
  id: string; trackingId: number; kind: "target" | "nontarget" | "new"; organ: string; isLymphNode: boolean;
  status: "measured" | "too-small" | "not-visible" | "present" | "unequivocal" | "merged";
  drawn: boolean; noRoi?: true; centerBodyMm: Vec3; centerLps?: Vec3; longAxisLps?: [Vec3, Vec3]; shortAxisLps?: [Vec3, Vec3]; recistMm: number | null;
}
interface TpTruth { index: number; date: string; grid: { cols: number; rows: number; slices: number; pixelMm: number; thicknessMm: number; origin: Vec3 }; lesions: LesionTruth[] }
interface Truth {
  id: string; patientId: string; purpose: string; timepoints: TpTruth[];
  expected: { rows: { response: string; sld?: number }[]; bor: string; confirmedBor?: string; progressionTp: number | null };
}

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
}

async function importDir(httpPort: number, dir: string): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${httpPort}/api/import/paths`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ paths: [dir] }) });
  if (!res.ok) throw new Error(`import failed: ${res.status}`);
  console.log(`  取り込み ${path.basename(dir)}: ${JSON.stringify(await res.json())}`);
}

/** 検査日（YYYYMMDD）の検査を 2D ビューアで開く。 */
async function openViewer(driver: DesktopDriver, studyDate: string): Promise<Page> {
  const mainPage = driver.page;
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

async function clearPluginStorage(viewer: Page): Promise<void> {
  await viewer.evaluate(`
    (function () {
      var keys = [];
      for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf("lesion-evanesco.") === 0) keys.push(k); }
      for (var j = 0; j < keys.length; j++) localStorage.removeItem(keys[j]);
    })()
  `);
}

/** 表示中のスライスの z（患者座標 mm）。 */
async function currentZ(viewer: Page): Promise<number | null> {
  const v = (await viewer.evaluate(`window.__graphyDebug ? window.__graphyDebug.getViewportGeometry() : []`)) as { imageId: string | null; image: { origin: number[] | null } }[];
  return v.find((x) => x.imageId)?.image.origin?.[2] ?? null;
}

/** z（mm）に最も近いスライスへ、ホイールで送る。向きは試して決める。 */
async function gotoZ(viewer: Page, z: number, thickness: number): Promise<boolean> {
  const box = await viewer.locator(`[data-testid="${HOST}"] canvas`).first().boundingBox();
  if (!box) return false;
  await viewer.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  let dir = 1;
  let prev: number | null = null;
  for (let n = 0; n < 200; n++) {
    const cur = await currentZ(viewer);
    if (cur === null) return false;
    if (Math.abs(cur - z) <= thickness / 2 + 1e-6) return true;
    if (prev !== null && Math.abs(cur - z) > Math.abs(prev - z)) dir = -dir;
    prev = cur;
    await viewer.mouse.wheel(0, 100 * dir);
    await viewer.waitForTimeout(110);
  }
  return false;
}

/** 患者座標（mm）の点を、キャンバス内の相対位置（0〜1）とキャンバスの大きさに写す。 */
async function toCanvas(viewer: Page, grid: TpTruth["grid"], pts: Vec3[]): Promise<{ f: { fx: number; fy: number }[]; w: number; h: number }> {
  const px = pts.map((p) => [(p[0] - grid.origin[0]) / grid.pixelMm, (p[1] - grid.origin[1]) / grid.pixelMm]);
  const raw = (await viewer.evaluate(`(() => {
    const g = window.__graphyDebug;
    const f = g && g.imagePixelsToCanvasFraction ? g.imagePixelsToCanvasFraction(${JSON.stringify(px)}) : null;
    const host = document.querySelector('[data-testid="${HOST}"]');
    const canvas = host && host.querySelector("canvas");
    if (!f || !canvas) return null;
    const r = canvas.getBoundingClientRect();
    return JSON.stringify({ f: f, w: r.width, h: r.height });
  })()`)) as string | null;
  if (!raw) throw new Error("画素→キャンバスの変換ができませんでした");
  return JSON.parse(raw);
}

/** 長径・短径ツールで a → b に線を引く。 */
async function drawLine(viewer: Page, grid: TpTruth["grid"], a: Vec3, b: Vec3): Promise<void> {
  await viewer.getByTestId("viewer2d-menu-measure").click();
  await viewer.getByRole("button", { name: /長径・短径|Long\/short axis/ }).first().click();
  await viewer.waitForTimeout(300);
  const { f, w, h } = await toCanvas(viewer, grid, [a, b]);
  await dragOnCanvasHost(viewer, HOST, Math.round((f[1].fx - f[0].fx) * w), Math.round((f[1].fy - f[0].fy) * h), 0, 14, { fracX: f[0].fx, fracY: f[0].fy });
  await viewer.waitForTimeout(800);
}

/**
 * 最後に引いた長径・短径の、短径の持ち手 2 つを真値の短径の両端へ動かす。
 * 戻り値は、最後に残ったずれ（キャンバスの画素）。
 */
async function moveShortAxis(viewer: Page, grid: TpTruth["grid"], long: [Vec3, Vec3], short: [Vec3, Vec3]): Promise<number> {
  const want = await toCanvas(viewer, grid, [...short, ...long]);
  const all = want.f.map((p) => [p.fx * want.w, p.fy * want.h]);
  const target = all.slice(0, 2);
  const longEnds = all.slice(2);
  const d = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const read = async () => {
    const anns = (await viewer.evaluate(`window.__graphyDebug.getAnnotationCanvasPoints()`)) as { tool: string; points: number[][] }[];
    // 注釈の並びは引いた順とは限らない。いま引いた長径の両端に最も近い注釈を選ぶ（別の病変の注釈を動かさない）。
    const off = (a: { points: number[][] }) => Math.min(d(a.points[0], longEnds[0]) + d(a.points[1], longEnds[1]), d(a.points[0], longEnds[1]) + d(a.points[1], longEnds[0]));
    const mine = anns.filter((a) => a.points.length >= 4).sort((x, y) => off(x) - off(y))[0];
    if (!mine || off(mine) > 6) throw new Error(`いま引いた長径・短径の注釈が見つからない（最も近い注釈とのずれ ${mine ? off(mine).toFixed(1) : "—"} 画素）`);
    const h = [mine.points[2], mine.points[3]];
    // 持ち手と端の対応は、合計の距離が短い方。
    const pair = d(h[0], target[0]) + d(h[1], target[1]) <= d(h[0], target[1]) + d(h[1], target[0]) ? [0, 1] : [1, 0];
    return { h, pair };
  };
  const drag = async (from: number[], dx: number, dy: number) => {
    await dragOnCanvasHost(viewer, HOST, dx, dy, 0, 12, { fracX: from[0] / want.w, fracY: from[1] / want.h });
    await viewer.waitForTimeout(500);
  };
  for (let k = 0; k < 2; k++) {
    // 1 画素ほどのドラッグは無視されるので、まず短径の向きに数画素以上動かし、動いたことを確かめてから目標へ戻す。
    // 外へ動かすと短径が長径を超えて 2 軸が入れ替わるので、超えない幅にする。足りなければ内へ動かす。
    let { h, pair } = await read();
    const to = target[pair[k]];
    const other = target[pair[1 - k]];
    const len = d(to, other) || 1;
    const unit = [(to[0] - other[0]) / len, (to[1] - other[1]) / len];
    const roomOut = Math.floor(0.9 * d(longEnds[0], longEnds[1]) - d(h[0], h[1]));
    const roomIn = Math.floor(d(h[0], h[1]) / 2 - 2);
    const step = roomOut >= 4 ? Math.min(14, roomOut) : -Math.min(14, roomIn);
    if (Math.abs(step) < 3) throw new Error(`短径の持ち手を動かす余地が無い（外 ${roomOut}・内 ${roomIn} 画素）`);
    await drag(h[k], Math.round(unit[0] * step), Math.round(unit[1] * step));
    const moved = (await read()).h[k];
    if (d(moved, h[k]) < Math.abs(step) * 0.6) throw new Error(`短径の持ち手が動かない（${step} 画素のドラッグで ${d(moved, h[k]).toFixed(1)} 画素）`);
    await drag(moved, Math.round(to[0] - moved[0]), Math.round(to[1] - moved[1]));
    ({ h, pair } = await read());
  }
  const { h, pair } = await read();
  return Math.max(d(h[0], target[pair[0]]), d(h[1], target[pair[1]]));
}

/**
 * 病変が画面からはみ出さない範囲で拡大する（小さいリンパ節は、等倍では画面上で 10 画素ほどしかなく、持ち手を合わせられない）。
 * 戻り値は［＋］を押した回数。測り終えたら同じ回数だけ［−］を押して戻す。
 */
async function zoomInOn(viewer: Page, grid: TpTruth["grid"], pts: Vec3[], maxClicks: number): Promise<number> {
  let n = 0;
  for (; n < maxClicks; n++) {
    await viewer.getByTestId("viewer-zoom-in-btn").first().click();
    await viewer.waitForTimeout(150);
    const { f } = await toCanvas(viewer, grid, pts);
    if (f.some((p) => p.fx < 0.15 || p.fx > 0.85 || p.fy < 0.15 || p.fy > 0.85)) {
      await viewer.getByTestId("viewer-zoom-out-btn").first().click();
      await viewer.waitForTimeout(150);
      break;
    }
  }
  return n;
}
async function zoomOut(viewer: Page, clicks: number): Promise<void> {
  for (let i = 0; i < clicks; i++) {
    await viewer.getByTestId("viewer-zoom-out-btn").first().click();
    await viewer.waitForTimeout(120);
  }
}

async function openPanel(viewer: Page): Promise<void> {
  await viewer.getByTestId("viewer2d-menu-plugins").click();
  await viewer.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
  await viewer.getByTestId("lesion-evanesco-panel").waitFor({ state: "visible", timeout: 15_000 });
  await viewer.waitForTimeout(1800);
  const box = await viewer.getByTestId("le-resize").boundingBox();
  if (box) {
    await viewer.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await viewer.mouse.down();
    await viewer.mouse.move(box.x + box.width / 2 - 520, box.y + box.height / 2 + 90, { steps: 12 });
    await viewer.mouse.up();
    await viewer.waitForTimeout(400);
  }
}
async function closePanel(viewer: Page): Promise<void> {
  if ((await viewer.getByTestId("le-editor").count()) > 0) await viewer.getByTestId("le-editor-close").click();
  await viewer.getByTestId("le-close").click();
  await viewer.waitForTimeout(500);
}

interface PanelState {
  rows: { label: string; date: string; sum: string; response: string }[];
  lesions: { tp: string; id: string; size: string }[];
  bor: string; confirmedBor: string; progressionDate: string;
}
async function readPanel(viewer: Page): Promise<PanelState> {
  return viewer.evaluate(`
    (function () {
      var txt = function (e) { return ((e && e.textContent) || "").trim(); };
      var one = function (id) { return txt(document.querySelector('[data-testid="' + id + '"]')); };
      var rows = [];
      var trs = document.querySelectorAll('[data-testid="le-timeline"] tbody tr');
      for (var i = 0; i < trs.length; i++) {
        var c = trs[i].querySelectorAll("td");
        rows.push({ label: txt(c[0]).replace("⚠", "").trim(), date: txt(c[1]), sum: txt(c[2]), response: txt(c[5]) });
      }
      var lesions = [];
      var lr = document.querySelectorAll('tr[data-testid^="le-lesion-"]');
      for (var m = 0; m < lr.length; m++) {
        var d = lr[m].querySelectorAll("td");
        if (d.length >= 13) lesions.push({ tp: txt(d[1]), id: txt(d[2]), size: txt(d[7]) });
      }
      return { rows: rows, lesions: lesions, bor: one("le-bor"), confirmedBor: one("le-confirmed-bor"), progressionDate: one("le-progression-date") };
    })()
  `) as Promise<PanelState>;
}

const digits = (s: string) => s.replace(/\D/g, "");
/** 判定語を比べられる形にする（"Non-CR/Non-PD" → "NON_CR_NON_PD"）。 */
const code = (s: string) => s.toUpperCase().replace(/[^A-Z]+/g, "_").replace(/^_|_$/g, "");

/** その時点の病変の行のうち、追跡 ID が `assigned` に無い（wantId を渡したときはその ID の）最初の行を開く。 */
async function openEditor(viewer: Page, label: string, assigned: number[], wantId: number | null): Promise<void> {
  if ((await viewer.getByTestId("le-editor").count()) > 0) return;
  const index = (await viewer.evaluate(
    ({ l, used, want }) => {
      const rows = Array.from(document.querySelectorAll('tr[data-testid^="le-lesion-"]'));
      for (let i = 0; i < rows.length; i++) {
        const d = rows[i].querySelectorAll("td");
        if (d.length < 13 || (d[1].textContent ?? "").trim() !== l) continue;
        const id = (d[2].textContent ?? "").trim();
        if (want !== null ? id === `#${want}` : !used.some((u) => id === `#${u}`)) return i;
      }
      return -1;
    },
    { l: label, used: assigned, want: wantId },
  )) as number;
  if (index < 0) throw new Error(`病変の行が見つからない（${label}・${wantId !== null ? `ID ${wantId}` : "未設定の行"}）`);
  await viewer.locator('tr[data-testid^="le-lesion-"]').nth(index).click();
  await viewer.getByTestId("le-editor").waitFor({ state: "visible", timeout: 5000 });
}

const TYPE = { target: "TARGET", nontarget: "NON_TARGET", new: "NEW_LESION" } as const;
const STATUS = { measured: "MEASURED", "too-small": "TOO_SMALL_TO_MEASURE", "not-visible": "NOT_VISIBLE", present: "PRESENT", unequivocal: "UNEQUIVOCAL_PROGRESSION", merged: "MERGED" } as const;
const ORGAN_KEYS = ["liver", "lung", "spleen", "bone", "peritoneum", "kidney", "pancreas", "adrenal"];

/** 編集欄で、追跡 ID・種類・状態・臓器・リンパ節を付ける。入力のたびにパネルが作り直されるので、欄は都度取り直す。 */
async function setAttributes(viewer: Page, label: string, assigned: number[], l: LesionTruth): Promise<void> {
  await openEditor(viewer, label, assigned, null);
  if (l.kind !== "target") {
    // 種類を先に付ける。標的のまま基線に無い追跡 ID を入れる変更は、入力の確認で保存されない。
    await viewer.getByTestId("le-lesion-type").selectOption(TYPE[l.kind]);
    await viewer.waitForTimeout(600);
    await openEditor(viewer, label, assigned, null);
  }
  const id = viewer.getByTestId("le-tracking-id");
  await id.fill(String(l.trackingId));
  await id.blur();
  await viewer.waitForTimeout(700);
  const again = () => openEditor(viewer, label, [], l.trackingId);
  await again();
  await viewer.getByTestId("le-lesion-type").selectOption(TYPE[l.kind]);
  await viewer.waitForTimeout(600);
  await again();
  await viewer.getByTestId("le-status").selectOption(STATUS[l.status]);
  await viewer.waitForTimeout(600);
  await again();
  await viewer.getByTestId("le-organ").selectOption(l.isLymphNode ? "lymphNode" : ORGAN_KEYS.includes(l.organ) ? l.organ : "other");
  await viewer.waitForTimeout(600);
  await again();
  const box = viewer.locator('[data-testid="le-lymph-node"]');
  const input = (await box.evaluate((e) => e.tagName)) === "INPUT" ? box : box.locator("input");
  if ((await input.isChecked()) !== l.isLymphNode) {
    await input.click();
    await viewer.waitForTimeout(600);
    await again();
  }
  await viewer.getByTestId("le-editor-close").click();
  await viewer.waitForTimeout(600);
}

/**
 * 入力の確認（QC）の場面。追跡の時点に ROI を 1 つ描いた直後（追跡 ID なし）に呼ぶ。
 *  1. 箱に「追跡 ID が無い」が出て、その時点は NE・径の和なし
 *  2. 編集欄で、基線に無い追跡 ID（9）を標的のまま入れる → 保存されず、理由が出て、欄が元の値に戻る
 * 文は表示言語で変わるので、種別（data-kind）と番号で見る。
 */
async function qcScene(viewer: Page, id: string, label: string, date: string): Promise<void> {
  const kinds = (await viewer.locator('[data-testid^="le-qc-item-"]').evaluateAll((es) => es.map((e) => e.getAttribute("data-kind")))) as string[];
  check(kinds.length === 1 && kinds[0] === "tracking-id-missing", `${id} QC: 描いた直後は、箱に「追跡 ID が無い」が 1 件出る`, kinds);
  const before = (await readPanel(viewer)).rows.find((r) => digits(r.date) === date);
  check(!!before && code(before.response) === "NE" && !/\d/.test(before.sum), `${id} QC: 誤りの残る時点は NE で、径の和を出さない`, before);
  await viewer.getByTestId("le-qc-fix-0").click();
  await viewer.getByTestId("le-editor").waitFor({ state: "visible", timeout: 5000 });
  const field = viewer.getByTestId("le-tracking-id");
  await field.fill("9");
  await field.blur();
  await viewer.waitForTimeout(800);
  const reason = (await viewer.getByTestId("le-editor-qc").count()) > 0 ? ((await viewer.getByTestId("le-editor-qc").textContent()) ?? "") : "";
  check(reason.includes("#9"), `${id} QC: 基線に無い追跡 ID の標的は保存されず、編集欄に理由（#9）が出る`, reason);
  check((await viewer.getByTestId("le-tracking-id").inputValue()) === "0", `${id} QC: 追跡 ID の欄が元の値（0）に戻る`);
  const after = await readPanel(viewer);
  check(!after.lesions.some((x) => x.tp === label && x.id === "#9"), `${id} QC: 病変の表に #9 の行ができていない`, after.lesions);
  await viewer.getByTestId("le-editor-qc").scrollIntoViewIfNeeded().catch(() => {});
  await viewer.screenshot({ path: path.join(OUT_DIR, `${id}-qc-rejected.png`) });
  await viewer.getByTestId("le-editor-close").click();
  await viewer.waitForTimeout(500);
}

/**
 * 区分「対象外」の場面。最後の時点の判定を確かめた後に呼ぶ。
 *  1. 病変でない線を 1 本足す → 入力の確認の箱に「追跡 ID が無い」が出て、その時点は NE
 *  2. ［修正］→ 区分を対象外にする → 箱が消え、判定が元に戻り、「対象外の ROI」に 1 件、警告に件数 1
 */
async function excludedScene(viewer: Page, id: string, tp: TpTruth, wantResponse: string): Promise<void> {
  const l = tp.lesions.find((x) => !x.noRoi);
  if (!l) throw new Error("対象外の場面: ROI のある病変が無い");
  const c = l.centerLps ?? l.centerBodyMm;
  await closePanel(viewer);
  check(await gotoZ(viewer, c[2], tp.grid.thicknessMm), `${id} 対象外: 病変 ${l.id} のスライスを表示できる`, await currentZ(viewer));
  // 病変から 35 mm 離れた所に 16 mm の線（病変でない計測）。
  await drawLine(viewer, tp.grid, [c[0] - 8, c[1] + 35, c[2]], [c[0] + 8, c[1] + 35, c[2]]);
  await openPanel(viewer);
  await viewer.waitForTimeout(1200);
  const kinds = (await viewer.locator('[data-testid^="le-qc-item-"]').evaluateAll((es) => es.map((e) => e.getAttribute("data-kind")))) as string[];
  check(kinds.length === 1 && kinds[0] === "tracking-id-missing", `${id} 対象外: 病変でない線を足すと、箱に「追跡 ID が無い」が 1 件出る`, kinds);
  const before = (await readPanel(viewer)).rows.find((r) => digits(r.date) === tp.date);
  check(!!before && code(before.response) === "NE", `${id} 対象外: 区分を付ける前は、その時点が NE`, before);
  await viewer.getByTestId("le-qc-fix-0").click();
  await viewer.getByTestId("le-editor").waitFor({ state: "visible", timeout: 5000 });
  await viewer.getByTestId("le-lesion-type").selectOption("EXCLUDED");
  await viewer.waitForTimeout(1000);
  check((await viewer.getByTestId("le-qc").count()) === 0, `${id} 対象外: 区分を対象外にすると、入力の確認の箱が消える`);
  const after = (await readPanel(viewer)).rows.find((r) => digits(r.date) === tp.date);
  check(!!after && code(after.response) === wantResponse, `🔴 ${id} 対象外: 判定が元の ${wantResponse} に戻る`, after);
  check(!!after && !!before && after.sum !== before.sum && /\d/.test(after.sum), `${id} 対象外: 径の和が出る`, after?.sum);
  check((await viewer.locator('[data-testid^="le-excluded-item-"]').count()) === 1, `${id} 対象外: 「対象外の ROI」の一覧に 1 件出る`);
  const warn = (await viewer.getByTestId("le-warnings").textContent().catch(() => "")) ?? "";
  const n = /対象外にした ROI が (\d+) 件/.exec(warn)?.[1] ?? /(\d+) ROI\(s\) are marked Excluded/.exec(warn)?.[1];
  check(n === "1", `${id} 対象外: 警告に、対象外にした ROI の件数 1 が出る`, warn);
  await viewer.getByTestId("le-excluded").scrollIntoViewIfNeeded().catch(() => {});
  await viewer.screenshot({ path: path.join(OUT_DIR, `${id}-excluded.png`) });
}

async function runScenario(id: string): Promise<void> {
  const dir = path.join(PHANTOM_DIR, id);
  if (!fs.existsSync(path.join(dir, "truth.json"))) throw new Error(`${dir} に truth.json がありません（ファントムを作ってください）`);
  const truth = JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth;
  console.log(`\n=== ${id}: ${truth.purpose} ===`);
  const driver = new DesktopDriver();
  try {
    // 起動の途中で失敗しても、起動済みの backend と開発サーバーを止める（次の例が始められなくなるため）。
    await driver.start();
    await resetDb(driver.ports.http);
    for (const tp of truth.timepoints) await importDir(driver.ports.http, path.join(dir, `TP${tp.index}_${tp.date}`));
    let viewer: Page | null = null;
    for (const tp of truth.timepoints) {
      console.log(`[${id}] 時点 ${tp.index}（${tp.date}）`);
      viewer = await openViewer(driver, tp.date);
      if (tp.index === 0) await clearPluginStorage(viewer);
      const assigned: number[] = [];
      for (const l of tp.lesions) {
        if (l.noRoi) {
          console.log(`  病変 ${l.id}（#${l.trackingId}）: 写っているが測らない`);
          continue;
        }
        const c = l.centerLps ?? l.centerBodyMm;
        check(await gotoZ(viewer, c[2], tp.grid.thicknessMm), `${tp.index}/${l.id}: 病変の中心のスライス（z ${c[2]} mm）を表示できる`, await currentZ(viewer));
        if (l.drawn && l.longAxisLps) {
          const zoomed = l.isLymphNode && l.shortAxisLps ? await zoomInOn(viewer, tp.grid, [...l.longAxisLps, ...l.shortAxisLps], 8) : 0;
          await drawLine(viewer, tp.grid, l.longAxisLps[0], l.longAxisLps[1]);
          if (l.isLymphNode && l.shortAxisLps) {
            const rest = await moveShortAxis(viewer, tp.grid, l.longAxisLps, l.shortAxisLps);
            check(rest <= 1.0, `${tp.index}/${l.id}: 短径の持ち手を真値の両端へ動かせる（残り 1 画素以内。拡大 ${zoomed} 段）`, rest);
            await viewer.screenshot({ path: path.join(OUT_DIR, `${id}-TP${tp.index}-node-${l.id}.png`) });
          }
          await zoomOut(viewer, zoomed);
        } else {
          // 写っていない病変: もとの位置に 10 mm の線を置く（長さは判定に使われない。状態で決まる）。
          await drawLine(viewer, tp.grid, [c[0] - 5, c[1], c[2]], [c[0] + 5, c[1], c[2]]);
        }
        if (tp.index === 0 && assigned.length === 0) await viewer.screenshot({ path: path.join(OUT_DIR, `${id}-TP0-first-roi.png`) });
        await openPanel(viewer);
        const row = (await readPanel(viewer)).rows.find((r) => digits(r.date) === tp.date);
        if (!row) throw new Error(`時点の行が見つからない（${tp.date}）`);
        if (id === QC_SCENE_ID && tp.index === 1 && assigned.length === 0) await qcScene(viewer, id, row.label, tp.date);
        await setAttributes(viewer, row.label, assigned, l);
        assigned.push(l.trackingId);
        // 計測した病変（和に入るもの）は、表の計測値が真値と合うことを見る。
        if (l.status === "measured" && l.kind !== "nontarget" && l.recistMm !== null) {
          const shown = (await readPanel(viewer)).lesions.find((x) => x.tp === row.label && x.id === `#${l.trackingId}`);
          const mm = parseFloat(shown?.size ?? "");
          check(Math.abs(mm - l.recistMm) <= TOL_MM, `${tp.index}/${l.id}: 表の計測値が真値 ${l.recistMm} mm と ${TOL_MM} mm 以内`, shown);
        }
        await closePanel(viewer);
      }
      // ROI を 1 つも置かない時点（全部 noRoi）は、行そのものが出ない。
      await openPanel(viewer);
      await viewer.waitForTimeout(1200);
      const p = await readPanel(viewer);
      console.log(`  表: ${JSON.stringify(p.rows)} BOR ${p.bor} / ${p.confirmedBor} / ${p.progressionDate}`);
      const want = truth.expected.rows[tp.index];
      const got = p.rows.find((r) => digits(r.date) === tp.date);
      if (tp.index > 0) check(!!got && code(got.response) === want.response, `🔴 ${id} 時点 ${tp.index}: 判定が ${want.response}`, got);
      if (want.sld !== undefined && want.response !== "NE") {
        const measured = tp.lesions.filter((l) => !l.noRoi && l.status === "measured" && l.kind !== "nontarget").length;
        check(!!got && Math.abs(parseFloat(got.sum) - want.sld) <= TOL_MM * Math.max(1, measured), `${id} 時点 ${tp.index}: 径の和が ${want.sld} mm（許容 ${TOL_MM * Math.max(1, measured)} mm）`, got?.sum);
      } else if (tp.index > 0 && want.response === "NE") {
        // 基線に標的が無い例は、径の和の欄がどの時点も 0.0（計測の欠けによる空欄は、標的がある例だけ）。
        const hasTargets = truth.timepoints[0].lesions.some((l) => l.kind === "target");
        if (hasTargets) check(!!got && !/\d/.test(got.sum), `${id} 時点 ${tp.index}: 評価不能の時点に、径の和を出さない`, got?.sum);
        else check(!!got && parseFloat(got.sum) === 0, `${id} 時点 ${tp.index}: 標的が無い例の径の和の欄は 0.0 のまま`, got?.sum);
      }
      check((await viewer.getByTestId("le-qc").count()) === 0, `${id} 時点 ${tp.index}: 属性を付け終えたら、入力の確認の箱が出ていない`);
      if (id === NO_TARGET_CHART_ID && tp.index > 0) {
        check((await viewer.getByTestId("le-chart-none").count()) === 1 && (await viewer.getByTestId("le-chart-svg").count()) === 0, `${id} 時点 ${tp.index}: 標的が無いので径の和のグラフを出さず、理由を出す`);
        const text = (await viewer.getByTestId("lesion-evanesco-panel").textContent()) ?? "";
        check(!/モダリティ（読めませんでした）|modality of .* \(not readable\)/i.test(text), `${id} 時点 ${tp.index}: 全病変が消失の時点に「モダリティを読めない」の逸脱が出ない`);
      }
      if (tp.index === truth.timepoints.length - 1) {
        check(code(p.bor) === truth.expected.bor, `🔴 ${id}: 最良総合効果が ${truth.expected.bor}`, p.bor);
        if (truth.expected.confirmedBor) check(code(p.confirmedBor) === truth.expected.confirmedBor, `🔴 ${id}: 確認つきの最良総合効果が ${truth.expected.confirmedBor}`, p.confirmedBor);
        const pd = truth.expected.progressionTp;
        check(pd === null ? !/\d/.test(p.progressionDate) : digits(p.progressionDate) === truth.timepoints[pd].date, `${id}: 増悪日が ${pd === null ? "無し" : truth.timepoints[pd].date}`, p.progressionDate);
        await viewer.locator('[data-testid="le-header"]').first().scrollIntoViewIfNeeded().catch(() => {});
        await viewer.screenshot({ path: path.join(OUT_DIR, `${id}-final.png`) });
      }
      if (id === QC_SCENE_ID && tp.index === truth.timepoints.length - 1) await excludedScene(viewer, id, tp, want.response);
      // 記録の保存（最後の描画から 1.5 秒後）を待ってから閉じる。
      await viewer.waitForTimeout(3000);
      await viewer.close().catch(() => {});
    }
  } finally {
    await driver.stop();
  }
}

async function main(): Promise<void> {
  if (!PHANTOM_DIR || !fs.existsSync(PHANTOM_DIR)) throw new Error("GNBP_R_DIR に、腹部骨盤ファントムの置き場所を指定してください。");
  fs.mkdirSync(OUT_DIR, { recursive: true });
  installPlugin();
  const ids = (process.env.LESION_PATTERN_IDS ?? DEFAULT_IDS.join(",")).split(",").map((s) => s.trim()).filter(Boolean);
  const done: string[] = [];
  const broken: string[] = [];
  for (const id of ids) {
    const before = failures.length;
    try {
      await runScenario(id);
    } catch (e) {
      console.log(`  [FAIL] ${id}: 途中で止まった — ${(e as Error).message}`);
      failures.push(`${id}: 途中で止まった（${(e as Error).message}）`);
    }
    (failures.length === before ? done : broken).push(id);
  }
  console.log("\n=== 結果 ===");
  console.log(`例: ${ids.length} 本（全項目合格 ${done.length} 本${broken.length ? `・失敗あり ${broken.length} 本: ${broken.join(", ")}` : ""}）`);
  console.log(`項目: 合格 ${passed} 件・FAIL ${failures.length} 件。出力: ${OUT_DIR}`);
  for (const f of failures) console.log(`  - ${f}`);
  if (failures.length) process.exitCode = 1;
}

await main();
