/*
 * ROI・注釈の GSPS 書き出し（ROI マネージャの「GSPS ⬇」）を実アプリで測るスパイク。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18390 GRAPHY_AUTOMATOR_SCP_PORT=18391 GRAPHY_AUTOMATOR_VITE_PORT=18393 \
 *          xvfb-run -a -s "-screen 0 1920x1200x24" npx tsx src/spike/gspsExportCheck.ts
 *   [1] 既定のまま: 長さ・楕円・矩形・点・矢印（文字あり／文字なし）・文字を描き、別スライスにも描く。
 *   [2] ROI マネージャの「GSPS ⬇」→ PR シリーズが 1 つ増える（API で数える）。
 *   [3] 取り出したファイルを pydicom で読み、**アプリの保存（患者座標）と元画像の幾何から別経路で計算した画素座標**と突き合わせる
 *       （scripts/verify-gsps.py）。図形の種類・数・座標・文字・参照画像・文字コード。
 *   [4] 行の「GSPS ⬇」は、その 1 件だけの PR シリーズを作る。
 *   [5] 負例: ROI を全消去すると「GSPS ⬇」は出ず、PR シリーズは増えない。
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { dragOnCanvasHost } from "../common/pointerDrag.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "gsps-export-check");
const HOST = "viewer2d-canvas-host";
const ARROW_TEXT = "病変 😀";
const LABEL_TEXT = "メモ　ABC";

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

async function putSettings(port: number, body: Record<string, string>): Promise<void> {
  const r = await fetch(`http://127.0.0.1:${port}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`PUT /api/settings → ${r.status}`);
}
const dialog = (p: Page) => p.getByTestId("text-annotation-dialog");
async function typeAndOk(p: Page, text: string): Promise<void> {
  await dialog(p).waitFor({ state: "visible", timeout: 5000 });
  await p.getByTestId("text-annotation-input").fill(text);
  await p.getByTestId("text-annotation-ok").click();
  await dialog(p).waitFor({ state: "detached", timeout: 5000 });
  await p.waitForTimeout(700);
}
async function pickTool(p: Page, menu: "roi" | "measure", re: RegExp): Promise<void> {
  const id = `viewer2d-menu-${menu}`;
  const item = p.getByRole("button", { name: re }).first();
  await p.getByTestId(id).click();
  if (!(await item.isVisible({ timeout: 1500 }).catch(() => false))) await p.getByTestId(id).click();
  await item.click();
  await p.waitForTimeout(300);
}
async function hostBox(p: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await p.getByTestId(HOST).boundingBox();
  if (!b) throw new Error("host box");
  return b;
}
async function clickAt(p: Page, fx: number, fy: number): Promise<void> {
  const b = await hostBox(p);
  await p.mouse.click(b.x + b.width * fx, b.y + b.height * fy);
}
const drag = (p: Page, fx: number, fy: number, dx: number, dy: number) => dragOnCanvasHost(p, HOST, dx, dy, 0, 10, { fracX: fx, fracY: fy });
async function setSlice(p: Page, z: number): Promise<void> {
  await p.getByTestId("dim-slider-z").fill(String(z));
  await p.waitForTimeout(900);
}
async function openRoiManager(p: Page): Promise<void> {
  await p.getByTestId("viewer2d-menu-roiTools").click();
  await p.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
  await p.getByTestId("roi-mgr-save").waitFor({ state: "visible", timeout: 10_000 });
}

interface Ser { seriesInstanceUid: string; modality: string }
async function json<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`GET ${url} → ${r.status}`);
  return (await r.json()) as T;
}
async function seriesOf(port: number, study: string): Promise<Ser[]> {
  return json<Ser[]>(`http://127.0.0.1:${port}/api/studies/${study}/series`);
}
async function waitPr(port: number, study: string, before: number, timeoutMs = 25_000): Promise<Ser[]> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const pr = (await seriesOf(port, study)).filter((s) => s.modality === "PR");
    if (pr.length > before) return pr;
    await new Promise((r) => setTimeout(r, 400));
  }
  return (await seriesOf(port, study)).filter((s) => s.modality === "PR");
}
async function download(port: number, study: string, series: string, sop: string, dest: string): Promise<string> {
  const r = await fetch(`http://127.0.0.1:${port}/api/studies/${study}/series/${series}/instances/${sop}/file`);
  if (!r.ok) throw new Error(`file ${r.status}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
  return dest;
}
interface SavedFile { rois: Array<{ tool: string; sopInstanceUid: string; text?: string; frame?: number; points: number[][] }> }
async function savedFile(port: number, key: string): Promise<SavedFile> {
  const doc = await json<{ json?: string }>(`http://127.0.0.1:${port}/api/rois/${encodeURIComponent(key)}`);
  return doc.json ? (JSON.parse(doc.json) as SavedFile) : { rois: [] };
}
async function waitSaved(port: number, key: string, n: number): Promise<SavedFile> {
  const t0 = Date.now();
  let f = await savedFile(port, key);
  while (f.rois.length < n && Date.now() - t0 < 20_000) {
    await new Promise((r) => setTimeout(r, 500));
    f = await savedFile(port, key);
  }
  return f;
}
function verify(gsps: string, rois: string, images: string): { checks: Array<{ name: string; ok: boolean; detail?: unknown }> } {
  try {
    const out = execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "verify-gsps.py"), "--gsps", gsps, "--rois", rois, "--images", images], { encoding: "utf8" });
    return JSON.parse(out);
  } catch (e) {
    const err = e as { stdout?: string };
    if (err.stdout) return JSON.parse(err.stdout);
    throw e;
  }
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const d = new DesktopDriver();
  await d.start();
  try {
    const port = d.ports.http;
    console.log(`  reset: ${JSON.stringify(await resetDb(port))}`);
    console.log(`  import: ${JSON.stringify(await importFixtureCategory(port, "ct-basic"))}`);
    await putSettings(port, { "roi.statsPlacement": "beside" });
    const studies = await json<Array<{ patientId?: string; patientName?: string; studyInstanceUid: string }>>(`http://127.0.0.1:${port}/api/studies`);
    const study = studies[0].studyInstanceUid;
    const patientKey = studies[0].patientId || studies[0].patientName || study;
    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(mainPage, createStepRecorder());
    const v = await d.waitForNewPage(() => mainPage.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
    await v.waitForTimeout(3000);

    console.log("\n[1] 描く（既定のまま通る経路）");
    const srcSeries = (await seriesOf(port, study)).find((s) => s.modality === "CT")!;
    const prBefore = (await seriesOf(port, study)).filter((s) => s.modality === "PR").length;
    check(prBefore === 0, "最初は PR シリーズが無い", prBefore);
    const z0 = Number(await v.getByTestId("dim-slider-z").inputValue());
    await pickTool(v, "measure", /^(長さ|Length)$/);
    await drag(v, 0.15, 0.15, 120, 0);
    await pickTool(v, "roi", /楕円 ROI|Ellipse ROI|Elliptical ROI/);
    await drag(v, 0.15, 0.30, 110, 70);
    await pickTool(v, "roi", /矩形 ROI|Rectangle ROI/);
    await drag(v, 0.45, 0.30, 100, 60);
    await pickTool(v, "roi", /点 ROI|Point ROI/);
    await clickAt(v, 0.75, 0.2);
    await v.waitForTimeout(500);
    await pickTool(v, "roi", /(テキスト（矢印付き）|Text \(with arrow\))$/);
    await drag(v, 0.50, 0.70, 100, 40);
    await typeAndOk(v, ARROW_TEXT);
    await drag(v, 0.20, 0.80, 100, 10);
    await typeAndOk(v, ""); // 文字なしの矢
    await pickTool(v, "roi", /^(テキスト|Text)$/);
    await clickAt(v, 0.80, 0.80);
    await typeAndOk(v, LABEL_TEXT);
    // 別のスライスにも描く
    await setSlice(v, z0 + 1);
    await pickTool(v, "measure", /^(長さ|Length)$/);
    await drag(v, 0.30, 0.30, 80, 0);
    await pickTool(v, "roi", /(テキスト（矢印付き）|Text \(with arrow\))$/);
    await drag(v, 0.30, 0.60, 90, 20);
    await typeAndOk(v, "");
    await setSlice(v, z0);
    const saved = await waitSaved(port, patientKey, 9);
    check(saved.rois.length === 9, "9 件が保存された（長さ・楕円・矩形・点・矢×2・文字＋別スライスに 2）", saved.rois.map((r) => r.tool));
    check(new Set(saved.rois.map((r) => r.sopInstanceUid)).size === 2, "2 枚の画像に分かれている");

    console.log("\n[2] 「GSPS ⬇」で PR シリーズが増える");
    await openRoiManager(v);
    const btn = v.getByTestId("roi-mgr-export-gsps");
    check(await btn.isVisible(), "ツールバーに「GSPS ⬇」が出る");
    await btn.click();
    let pr = await waitPr(port, study, prBefore);
    check(pr.length === prBefore + 1, "PR シリーズが 1 つ増える", pr.length);
    await v.waitForTimeout(800);
    await v.screenshot({ path: path.join(OUT_DIR, "1-after-export.png") });

    console.log("\n[3] 取り出して、別経路の計算と突き合わせる");
    const gspsSeries = pr[pr.length - 1];
    const insts = await json<Array<{ sopInstanceUid: string }>>(`http://127.0.0.1:${port}/api/studies/${study}/series/${gspsSeries.seriesInstanceUid}/instances`);
    check(insts.length === 1, "PR シリーズに 1 インスタンス", insts.length);
    const gspsFile = await download(port, study, gspsSeries.seriesInstanceUid, insts[0].sopInstanceUid, path.join(OUT_DIR, "export.gsps.dcm"));
    const imgDir = path.join(OUT_DIR, "images");
    for (const sop of new Set(saved.rois.map((r) => r.sopInstanceUid))) await download(port, study, srcSeries.seriesInstanceUid, sop, path.join(imgDir, `${sop}.dcm`));
    const roisPath = path.join(OUT_DIR, "saved-rois.json");
    fs.writeFileSync(roisPath, JSON.stringify(saved));
    const ver = verify(gspsFile, roisPath, imgDir);
    for (const c of ver.checks) check(c.ok, `[pydicom] ${c.name}`, c.ok ? undefined : c.detail);
    check(ver.checks.length >= 20, "検査項目が十分な数ある（空振りでない）", ver.checks.length);

    console.log("\n[4] 行の「GSPS ⬇」はその 1 件だけ");
    const rowBtn = v.locator('[data-testid="roi-row-export-gsps"]').first();
    check(await rowBtn.isVisible(), "行に「GSPS ⬇」が出る");
    await rowBtn.click();
    pr = await waitPr(port, study, prBefore + 1);
    check(pr.length === prBefore + 2, "PR シリーズがもう 1 つ増える", pr.length);
    const one = pr.find((s) => s.seriesInstanceUid !== gspsSeries.seriesInstanceUid)!;
    const oneInst = await json<Array<{ sopInstanceUid: string }>>(`http://127.0.0.1:${port}/api/studies/${study}/series/${one.seriesInstanceUid}/instances`);
    const oneFile = await download(port, study, one.seriesInstanceUid, oneInst[0].sopInstanceUid, path.join(OUT_DIR, "export.one.gsps.dcm"));
    const dump = execFileSync("python3", ["-I", "-c", "import sys,pydicom;d=pydicom.dcmread(sys.argv[1]);print(len(d.GraphicAnnotationSequence), sum(len(a.GraphicObjectSequence) if 'GraphicObjectSequence' in a else 0 for a in d.GraphicAnnotationSequence))", oneFile], { encoding: "utf8" }).trim().split(" ").map(Number);
    check(dump[0] === 1, "1 件の GSPS は画像 1 枚だけに注釈を持つ", dump);
    check(dump[1] >= 1 && dump[1] <= 2, "1 件の図形（長さ 1・矢 2・点 1・多角形 1）だけが入っている（全 ROI は入っていない）", dump);

    console.log("\n[5] 負例: ROI・注釈を全部消すと「GSPS ⬇」は出ず、PR は増えない");
    // 「ROI を全消去」は形の ROI だけなので、長さ・矢印・文字は行の 🗑 で消す。消えたことを先に確かめる。
    await v.getByTestId("viewer2d-menu-roi").click();
    await v.getByRole("button", { name: /^(ROI を全消去|Clear ROIs)$/ }).first().click();
    await v.waitForTimeout(1000);
    const del = v.locator('[data-testid="roi-row-delete"]');
    const rowsBefore = await del.count();
    for (let i = 0; i < 20 && (await del.count()) > 0; i++) {
      await del.first().click();
      await v.waitForTimeout(250);
    }
    console.log(`  [観察] 全消去後に残っていた行: ${rowsBefore}`);
    check((await del.count()) === 0, "行がすべて消えた（操作が効いている）");
    check((await v.getByTestId("roi-mgr-export-gsps").count()) === 0, "「GSPS ⬇」が出ない");
    check((await seriesOf(port, study)).filter((s) => s.modality === "PR").length === prBefore + 2, "PR シリーズは増えない");
  } finally {
    await d.stop();
  }
  console.log(`\n結果: 合格 ${passed} / 失敗 ${failures.length}`);
  if (failures.length) {
    console.log("失敗:\n - " + failures.join("\n - "));
    process.exitCode = 1;
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
