/*
 * 仮想内視鏡ウィンドウ: 経路の保存と復元・ファイルの書き出しと読み込み・マスクから経路、の実アプリ検査（Electron・実マウス）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 1500 npx tsx src/spike/virtualEndoSaveCheck.ts
 *
 * 2 本の空気の管（A・B）の合成 CT。管の中心の曲線は式で決める。
 *  - 経路を引くと自動で保存される。保存先の中身（HTTP で別に読む）が、画面の点・名前・色・表示と一致する
 *  - 窓を閉じて開き直す／アプリを終了して起動し直す → 経路の一式が戻る
 *  - 別の窓が先に保存した（HTTP で版を進める）あとは、保存せずに知らせる（負例: 保存先は変わらない）。「読み直す」で置き換わる
 *  - ファイルへ書き出し → 読み込むと経路が足される。別のシリーズ・座標系のファイルは読み込まない（負例）
 *  - 管 A のマスク（式から作った DICOM SEG）を選ぶと、式の中心線に沿った経路ができる。小さな塊のマスクは断る（負例）
 *  - 2D ビューア（別のウィンドウ）で 3D Wand で塗った ROI を選んでも、同じ経路ができる。2D ビューアを閉じると候補から消える（負例）
 * 結果は 合格・失敗・未達 に分けて数える。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { exitWithGeomError, exitWithSummary } from "./computeSpikeShared.js";
import { N, at, axialTo, boxOf, count, dist, endoAttr, expectAt, position, ready, rgbs, rotation, rows, toWorld, type Box, type Case, type V3 } from "./virtualEndoShared.js";


const OUT = path.join(AUTOMATOR_ROOT, ".results", "virtual-endo-save");
const RADIUS = 5;
const A = (t: number): V3 => [-30 + 60 * t, 14 * Math.sin(2 * Math.PI * t), 14 * Math.sin(Math.PI * t) - 7];
const B = (t: number): V3 => [-28 + 56 * t, -32 + 5 * Math.sin(Math.PI * t), 26 + 6 * t];
const dense = (f: (t: number) => V3) => Array.from({ length: 1201 }, (_, i) => f(i / 1200));
const DA = dense(A);
const lengthOf = (d: V3[]) => d.reduce((s, p, i) => (i === 0 ? 0 : s + dist(p, d[i - 1])), 0);
const C: Case = { name: "two-tubes", extra: [], rot: rotation(0, 0), shift: [10, -20, 30] };
const off = (d: V3[], w: V3) => Math.min(...d.map((p) => dist(toWorld(C, p), w)));
const TB = Array.from({ length: 5 }, (_, i) => i / 4);

interface Res { id: string; status: "合格" | "失敗" | "未達"; label: string }
const items: Res[] = [];
function ok(cond: boolean, id: string, label: string, detail?: unknown): void {
  items.push({ id, status: cond ? "合格" : "失敗", label });
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond || detail === undefined ? "" : ` — 実測 ${JSON.stringify(detail)?.slice(0, 600)}`}`);
}
function pending(id: string, label: string): void {
  items.push({ id, status: "未達", label });
  console.log(`  [未達] ${label}`);
}

function gen(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
  const spheres = [A, B].flatMap((f) => Array.from({ length: 241 }, (_, i) => ({ c: f(i / 240), r: RADIUS, v: -1000 })));
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", String(N), "--bg", "40", "--shift", C.shift.join(","), "--patient-id", "PH-VES"], { stdio: "inherit" });
}
async function place(v: Page, ax: Box, w: V3): Promise<void> {
  await axialTo(v, ax, w[2]);
  const e = expectAt(C, "axial", ax, w);
  await v.mouse.dblclick(e.x, e.y);
  await v.waitForTimeout(350);
}
interface Row { id: string; active: boolean; visible: boolean; color: string; n: number; name: string }
async function pathRows(v: Page): Promise<Row[]> {
  return (await v.evaluate(`[...document.querySelectorAll('[data-testid^="ve-paths-row-"]')].map(function(r, i){ var nm = document.querySelector('[data-testid="ve-paths-name-' + i + '"]'); return { id: r.dataset.id, active: r.dataset.active === "1", visible: r.dataset.visible === "1", color: r.dataset.color, n: Number(r.dataset.n), name: nm ? nm.textContent : "" }; })`)) as Row[];
}
/** 経路ごとの点（行をクリックして選択中にしてから、点の一覧を読む）。 */
async function allPoints(v: Page): Promise<V3[][]> {
  const out: V3[][] = [];
  for (let i = 0, n = (await pathRows(v)).length; i < n; i++) {
    await v.getByTestId(`ve-paths-name-${i}`).click();
    await v.waitForTimeout(250);
    out.push(await rows(v));
  }
  // 読み終えたら、経路 1 を選択中に戻す
  await v.getByTestId("ve-paths-name-0").click();
  await v.waitForTimeout(250);
  return out;
}
const saveStatus = (v: Page) => v.getByTestId("ve-paths-save").getAttribute("data-status");
async function waitStatus(v: Page, want: string, ms = 8000): Promise<string | null> {
  for (let i = 0; i < ms / 100; i++) {
    if ((await saveStatus(v)) === want) return want;
    await v.waitForTimeout(100);
  }
  return saveStatus(v);
}

// ── 保存先を、アプリを通さずに読む・書く ──
interface Stored { json: string | null; pathCount: number; version: number | null }
interface Doc { kind: string; schema: number; seriesUid: string; frameOfReferenceUid: string | null; paths: { name: string; color: string; visible: boolean; points: V3[] }[] }
let HTTP = 0;
const api = (p: string) => `http://127.0.0.1:${HTTP}${p}`;
async function getJson<T>(p: string): Promise<T> {
  const r = await fetch(api(p));
  if (!r.ok) throw new Error(`GET ${p} → HTTP ${r.status}`);
  return (await r.json()) as T;
}
const stored = (seriesUid: string) => getJson<Stored>(`/api/endo-paths?seriesUid=${encodeURIComponent(seriesUid)}`);
const docOf = (s: Stored): Doc | null => (s.json ? (JSON.parse(s.json) as Doc) : null);
const samePts = (a: V3[], b: V3[], tol = 0.0011) => a.length === b.length && a.every((p, i) => dist(p, b[i]) <= tol);

async function openWindow(d: DesktopDriver): Promise<Page> {
  const main = d.page;
  await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
  await selectFirstStudy(main, createStepRecorder());
  const v = await d.waitForNewPage(async () => {
    await main.getByTestId("mainscreen-menu-image").click();
    await main.getByTestId("menu-item-virtualendo").click();
  }, (u) => u.includes("#virtualendo"));
  v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
  await ready(v);
  return v;
}
async function setSaveDialog(d: DesktopDriver, file: string): Promise<void> {
  await d.app.evaluate(({ dialog }, p0) => {
    (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: p0 });
  }, file);
}

/** 式から作ったマスクを DICOM SEG として保管庫へ入れる（アプリの画面は通さない）。 */
async function putSeg(studyUid: string, seriesUid: string, forUid: string, label: string, inside: (local: V3) => boolean): Promise<number> {
  const inst = await getJson<{ sopInstanceUid: string; instanceNumber: number }[]>(`/api/studies/${studyUid}/series/${seriesUid}/instances`);
  const sopOf = new Map(inst.map((i) => [i.instanceNumber, i.sopInstanceUid]));
  const h = (N - 1) / 2;
  const frames: { sopInstanceUid: string; imagePositionPatient: number[]; mask: string }[] = [];
  let voxels = 0;
  for (let k = 0; k < N; k++) {
    const plane = Buffer.alloc(N * N);
    let any = false;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      if (inside([i - h, j - h, k - h])) {
        plane[j * N + i] = 1;
        any = true;
        voxels++;
      }
    }
    if (any) frames.push({ sopInstanceUid: sopOf.get(k + 1)!, imagePositionPatient: toWorld(C, [-h, -h, k - h]), mask: plane.toString("base64") });
  }
  const res = await fetch(api("/api/dicom/seg"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ studyInstanceUid: studyUid, seriesInstanceUid: seriesUid, rows: N, columns: N, imageOrientationPatient: [1, 0, 0, 0, 1, 0], pixelSpacing: [1, 1], sliceThickness: 1, spacingBetweenSlices: 1, frameOfReferenceUID: forUid, seriesDescription: label, segments: [{ number: 1, label, color: [255, 120, 0], description: null, frames }], producer: null, labelPlanes: null }),
  });
  if (!res.ok) throw new Error(`SEG の保存に失敗: HTTP ${res.status} ${await res.text()}`);
  return voxels;
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  let d = new DesktopDriver();
  await d.start();
  try {
    HTTP = d.ports.http;
    const dir = path.join(OUT, "phantom");
    gen(dir);
    await resetDb(HTTP);
    await d.page.evaluate("localStorage.setItem('graphy.update.skipVersion', '9.9.9'); localStorage.setItem('graphy.locale','ja')");
    await d.page.reload({ waitUntil: "domcontentloaded" });
    const imp = await importPaths(HTTP, [dir]);
    ok(imp.imported === N && imp.failed === 0, "import", `合成 CT ${N} 枚を取り込めた`, imp);
    const study = (await getJson<{ studyInstanceUid: string }[]>("/api/studies"))[0].studyInstanceUid;
    const seriesUid = (await getJson<{ seriesInstanceUid: string; modality: string }[]>(`/api/studies/${study}/series`)).find((s) => s.modality === "CT")!.seriesInstanceUid;

    console.log("\n[保存]");
    let v = await openWindow(d);
    let ax = await boxOf(v, "ve-mpr-axial");
    ok((await waitStatus(v, "idle")) === "idle" && (await stored(seriesUid)).json === null, "save-initial", "開いた直後: 保存先は空で、何も保存しない（既定のまま）", { status: await saveStatus(v), stored: await stored(seriesUid) });
    await v.waitForTimeout(2000);
    ok((await stored(seriesUid)).json === null, "save-no-edit", "何も編集しなければ、2 秒待っても保存先は空のまま");

    for (const t of TB) await place(v, ax, toWorld(C, B(t)));
    await v.getByTestId("ve-paths-rename-0").click();
    await v.getByTestId("ve-paths-name-input-0").fill("気管 B");
    await v.keyboard.press("Enter");
    ok((await waitStatus(v, "saved")) === "saved", "save-status", "点を置いて名前を付けると、「保存しました」になる", await saveStatus(v));
    await v.waitForTimeout(1500);
    let st = await stored(seriesUid);
    let doc = docOf(st);
    const p1 = await rows(v);
    ok(!!doc && st.pathCount === 1 && doc.paths.length === 1 && doc.paths[0].name === "気管 B" && samePts(doc.paths[0].points, p1) && p1.length === TB.length, "save-content", "保存先の中身（別に HTTP で読む）が、画面の点・名前と一致する（日本語の名前もそのまま）", { st, p1 });
    ok(!!doc && doc.seriesUid === seriesUid && typeof doc.frameOfReferenceUid === "string" && doc.frameOfReferenceUid.length > 4, "save-target", "保存に、シリーズ UID と座標系（FrameOfReferenceUID）が入っている", doc && { s: doc.seriesUid, f: doc.frameOfReferenceUid });
    const forUid = doc?.frameOfReferenceUid ?? "";

    await v.getByTestId("ve-paths-add").click();
    for (const t of [0, 0.5, 1]) await place(v, ax, toWorld(C, A(t)));
    await v.getByTestId("ve-paths-color-1").fill("#22dd66");
    await v.getByTestId("ve-paths-visible-1").uncheck();
    await v.waitForTimeout(2500);
    st = await stored(seriesUid);
    doc = docOf(st);
    const before = { rows: await pathRows(v), pts: await allPoints(v) };
    ok(!!doc && doc.paths.length === 2 && doc.paths[1].color === "#22dd66" && doc.paths[1].visible === false && doc.paths[0].visible === true && doc.paths.every((p, i) => samePts(p.points, before.pts[i])), "save-two", "経路 2（色を変えて非表示）を足すと、保存先も 2 本になり、色・表示・点が一致する", { doc, before });
    await v.screenshot({ path: path.join(OUT, "1-saved.png") });
    const strip = (r: Row[]) => r.map((x) => ({ visible: x.visible, color: x.color, n: x.n, name: x.name }));

    await v.close();
    v = await openWindow(d);
    ax = await boxOf(v, "ve-mpr-axial");
    await waitStatus(v, "saved");
    let after = { rows: await pathRows(v), pts: await allPoints(v) };
    ok(JSON.stringify(strip(after.rows)) === JSON.stringify(strip(before.rows)) && after.pts.every((p, i) => samePts(p, before.pts[i])), "reopen", "窓を閉じて開き直すと、経路の一式（名前・色・表示・点）が戻る", { after: strip(after.rows), before: strip(before.rows) });
    ok((await v.getByTestId("ve-path-other-axial").count()) === 0, "reopen-hidden", "非表示で保存した経路 2 は、開き直しても断面に描かれない");
    await v.waitForTimeout(2000);
    ok((await stored(seriesUid)).version === st.version, "reopen-no-resave", "開き直しただけでは、保存し直さない（版が進まない）", { now: (await stored(seriesUid)).version, was: st.version });
    await v.close();

    // アプリを終了して、起動し直す
    await d.stop();
    d = new DesktopDriver();
    await d.start();
    HTTP = d.ports.http;
    await d.page.evaluate("localStorage.setItem('graphy.update.skipVersion', '9.9.9'); localStorage.setItem('graphy.locale','ja')");
    await d.page.reload({ waitUntil: "domcontentloaded" });
    const still = await getJson<{ studyInstanceUid: string }[]>("/api/studies");
    if (still.length !== 1 || still[0].studyInstanceUid !== study) {
      pending("restart", "アプリを起動し直しても経路が戻る（起動し直すと保管庫が空になり、確かめられなかった）");
      throw new Error("再起動後に保管庫が空");
    }
    v = await openWindow(d);
    ax = await boxOf(v, "ve-mpr-axial");
    await waitStatus(v, "saved");
    after = { rows: await pathRows(v), pts: await allPoints(v) };
    ok(JSON.stringify(strip(after.rows)) === JSON.stringify(strip(before.rows)) && after.pts.every((p, i) => samePts(p, before.pts[i])), "restart", "アプリを終了して起動し直しても、経路の一式が戻る", { after: strip(after.rows), before: strip(before.rows) });
    await v.getByTestId("ve-endo-slider").fill("400");
    await v.waitForTimeout(800);
    ok((await endoAttr(v, "data-active")) === 1 && off(dense(B), await position(v)) < 1.5, "restart-endo", "戻った経路 1 で内視鏡が走り、位置は管 B の式の曲線の上（±1.5 mm）", { p: await position(v) });

    console.log("\n[別の窓との食い違い]");
    st = await stored(seriesUid);
    const other = JSON.stringify({ ...docOf(st)!, paths: [{ name: "別の窓", color: "#ff00ff", visible: true, points: [toWorld(C, B(0)), toWorld(C, B(1))] }] });
    const put = await fetch(api(`/api/endo-paths?seriesUid=${seriesUid}`), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ json: other, pathCount: 1, version: st.version }) });
    ok(put.ok, "conflict-setup", "別の窓の保存を、HTTP で入れた（版が進む）", put.status);
    const stale = await fetch(api(`/api/endo-paths?seriesUid=${seriesUid}`), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ json: other, pathCount: 1, version: st.version }) });
    ok(stale.status === 409, "conflict-409", "古い版を添えた保存は、保存先が 409 で断る", stale.status);
    await v.getByTestId("ve-path-reverse").click();
    const cs = await waitStatus(v, "conflict");
    const msg = (await v.getByTestId("ve-paths-save").textContent()) ?? "";
    ok(cs === "conflict" && msg.includes("別のウィンドウ") && msg.includes("読み直す"), "conflict-shown", "この窓で編集すると、保存せずに「別のウィンドウで先に保存された」と知らせ、次の一手を出す", { cs, msg });
    await v.getByTestId("ve-path-reverse").click();
    await v.waitForTimeout(2500);
    ok((await stored(seriesUid)).json === other, "conflict-kept", "負例: 食い違いのあいだは、編集を続けても保存先を上書きしない", (await stored(seriesUid)).version);
    await v.screenshot({ path: path.join(OUT, "2-conflict.png") });
    await v.getByTestId("ve-paths-save-reload").click();
    await waitStatus(v, "saved");
    const rr = await pathRows(v);
    ok(rr.length === 1 && rr[0].name === "別の窓" && rr[0].color === "#ff00ff" && rr[0].n === 2, "conflict-reload", "「読み直す」で、保存済みの内容に置き換わる", rr);
    await v.getByTestId("ve-path-reverse").click();
    await v.waitForTimeout(2500);
    const afterReload = docOf(await stored(seriesUid));
    ok((await saveStatus(v)) === "saved" && !!afterReload && samePts(afterReload.paths[0].points, await rows(v)) && dist(afterReload.paths[0].points[0], toWorld(C, B(1))) < 0.01, "conflict-resume", "読み直したあとは、また自動で保存される（向きを反転した点が保存先に入る）", afterReload);

    console.log("\n[ファイル]");
    const file = path.join(OUT, "paths.json");
    fs.rmSync(file, { force: true });
    await setSaveDialog(d, file);
    await v.getByTestId("ve-paths-add").click();
    for (const t of [0, 0.5, 1]) await place(v, ax, toWorld(C, A(t)));
    await v.waitForTimeout(400);
    const exp = { rows: await pathRows(v), pts: await allPoints(v) };
    await v.getByTestId("ve-paths-export").click();
    await v.getByTestId("ve-paths-notice").waitFor({ timeout: 10_000 });
    const written = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Doc) : null;
    ok(!!written && written.kind === "graphy-virtual-endo-paths" && written.seriesUid === seriesUid && written.frameOfReferenceUid === forUid && written.paths.length === 2 && written.paths.every((p, i) => samePts(p.points, exp.pts[i]) && p.name === (i === 0 ? "別の窓" : "")), "export", "「書き出す…」のファイル（ディスクから読む）に、経路 2 本の点・名前・シリーズ UID・座標系が入っている", written);
    await v.getByTestId("ve-paths-file").setInputFiles(file);
    await v.waitForTimeout(800);
    const imp2 = { rows: await pathRows(v), pts: await allPoints(v) };
    ok(imp2.rows.length === 4 && samePts(imp2.pts[2], exp.pts[0]) && samePts(imp2.pts[3], exp.pts[1]) && imp2.rows[2].name === "別の窓" && imp2.rows[2].color === "#ff00ff" && samePts(imp2.pts[0], exp.pts[0]), "import", "そのファイルを読み込むと、経路 2 本が足される（今の経路は変わらない。点・名前・色が同じ）", strip(imp2.rows));
    const refuse = async (id: string, label: string, patch: Partial<Doc> | string, word: string) => {
      const f = path.join(OUT, `bad-${id}.json`);
      fs.writeFileSync(f, typeof patch === "string" ? patch : JSON.stringify({ ...written, ...patch }));
      await v.getByTestId("ve-paths-file").setInputFiles(f);
      await v.waitForTimeout(600);
      const n = v.getByTestId("ve-paths-notice");
      const text = (await n.textContent()) ?? "";
      ok((await n.getAttribute("data-ok")) === "0" && text.includes(word) && (await pathRows(v)).length === 4, `import-${id}`, `負例: ${label}は、理由を出して読み込まない（経路は増えない）`, { text, n: (await pathRows(v)).length });
    };
    await refuse("series", "別のシリーズのファイル", { seriesUid: "1.2.826.0.1.999" }, "別のシリーズ");
    await refuse("frame", "座標系の違うファイル", { frameOfReferenceUid: "1.2.826.0.1.998" }, "座標系");
    await refuse("broken", "壊れたファイル", "{ not json", "読めませんでした");
    await v.screenshot({ path: path.join(OUT, "3-import-refused.png") });

    console.log("\n[マスクから経路]");
    await v.getByTestId("ve-paths-mask").click();
    await v.locator('[data-testid="ve-mask-dialog"]:not([data-state="listing"])').waitFor({ timeout: 20_000 });
    const emptyText = (await v.getByTestId("ve-mask-empty").textContent().catch(() => "")) ?? "";
    ok((await v.getByTestId("ve-mask-dialog").getAttribute("data-state")) === "empty" && emptyText.includes("2D ビューア") && emptyText.includes("DICOM SEG"), "mask-empty", "マスクが 1 つも無いときは、その旨と次の一手を出す", emptyText);
    await v.screenshot({ path: path.join(OUT, "4-mask-empty.png") });
    await v.getByTestId("ve-mask-close").click();

    const insideA = (p: V3) => DA.some((c, i) => i % 5 === 0 && dist(c, p) <= RADIUS);
    const voxA = await putSeg(study, seriesUid, forUid, "TubeA", insideA);
    const c0 = A(0.5);
    const voxBlob = await putSeg(study, seriesUid, forUid, "Blob", (p) => Math.abs(p[0] - Math.round(c0[0])) <= 0.6 && Math.abs(p[1] - 30) <= 0.6 && Math.abs(p[2] - 30) <= 0.6);
    console.log(`  SEG: TubeA ${voxA} ボクセル、Blob ${voxBlob} ボクセル`);
    const n0 = (await pathRows(v)).length;
    await v.getByTestId("ve-paths-mask").click();
    await v.locator('[data-testid="ve-mask-dialog"][data-state="ready"]').waitFor({ timeout: 30_000 });
    const labels = (await v.locator('[data-testid^="ve-mask-row-"]').allTextContents()).map((s) => s.trim());
    const iA = labels.findIndex((s) => s.includes("TubeA"));
    const iBlob = labels.findIndex((s) => s.includes("Blob"));
    ok(iA >= 0 && iBlob >= 0 && labels.length === 2, "mask-list", "保管庫に入れた DICOM SEG のセグメントが、候補に出る", labels);
    await v.screenshot({ path: path.join(OUT, "5-mask-list.png") });
    await v.getByTestId(`ve-mask-row-${iBlob}`).click();
    await v.getByTestId("ve-mask-message").waitFor({ timeout: 60_000 });
    ok((await v.getByTestId("ve-mask-message").getAttribute("data-kind")) === "noCenterline" && (await pathRows(v)).length === n0, "mask-blob", "負例: 小さな塊のマスクからは経路を作らず、理由を出す（経路は増えない）", await v.getByTestId("ve-mask-message").textContent());
    await v.getByTestId(`ve-mask-row-${iA}`).click();
    await v.locator('[data-testid="ve-mask-message"][data-kind="added"]').waitFor({ timeout: 120_000 }).catch(() => undefined);
    const kind = await v.getByTestId("ve-mask-message").getAttribute("data-kind");
    await v.screenshot({ path: path.join(OUT, "6-mask-added.png") });
    await v.getByTestId("ve-mask-close").click();
    await v.waitForTimeout(800);
    const mr = await pathRows(v);
    const mp = await rows(v);
    ok(kind === "added" && mr.length === n0 + 1 && mr[mr.length - 1].active && mr[mr.length - 1].name === "TubeA", "mask-added", "管 A のマスクを選ぶと、新しい経路「TubeA」が足されて選択中になる（今の経路は残る）", { kind, mr: strip(mr) });
    const worst = Math.max(...mp.map((p) => off(DA, p)));
    const ends = [dist(mp[0], toWorld(C, A(0))), dist(mp[0], toWorld(C, A(1))), dist(mp[mp.length - 1], toWorld(C, A(0))), dist(mp[mp.length - 1], toWorld(C, A(1)))];
    const endGap = Math.min(Math.max(ends[0], ends[3]), Math.max(ends[1], ends[2]));
    ok(mp.length >= 4 && mp.length <= 120 && worst < 1.5, "mask-on-centerline", `経路の点（${mp.length} 点）が、管 A の式の中心線の上（±1.5 mm）`, { n: mp.length, worst });
    ok(endGap < RADIUS + 3, "mask-ends", `経路の両端が、管 A の両端まで届く（${RADIUS + 3} mm 以内）`, { ends });
    const len = await endoAttr(v, "data-length");
    ok((await endoAttr(v, "data-active")) === 1 && len / lengthOf(DA) > 0.85 && len / lengthOf(DA) < 1.03, "mask-length", `経路の長さが、管 A の式の長さ（${lengthOf(DA).toFixed(1)} mm）の 85〜103 %（ギザギザなら長く出る）。内視鏡が走る`, len);
    await v.getByTestId("ve-endo-slider").fill("500");
    await v.waitForTimeout(800);
    ok(off(DA, await position(v)) < 1.5, "mask-endo", "その経路の途中で、内視鏡の位置は管 A の式の中心線の上（±1.5 mm）", off(DA, await position(v)));
    await v.screenshot({ path: path.join(OUT, "7-mask-path.png") });

    console.log("\n[2D ビューアの ROI から経路]");
    // 2D ビューア（別のウィンドウ）で、管 A の内腔を 3D Wand（以下 −500 HU）で塗る。シードは画像の中心（管 A の t=0.5 の断面の中）
    const main = d.page;
    await main.locator(`[data-testid="series-row-${seriesUid}"]`).click();
    const v2 = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    v2.on("pageerror", (e) => console.log(`  [pageerror 2D] ${e.message.slice(0, 200)}`));
    await v2.locator('[data-testid="viewer2d-canvas-host"] canvas').first().waitFor({ timeout: 60_000 });
    await v2.waitForTimeout(4000);
    await v2.evaluate((k) => {
      const el = document.querySelector('input[type="range"]') as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, String(k));
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }, Math.round(A(0.5)[2] + (N - 1) / 2));
    await v2.waitForTimeout(1500);
    await v2.getByTestId("viewer2d-menu-roiTools").click();
    await v2.getByRole("button", { name: /^3D Wand/ }).first().click();
    await v2.waitForTimeout(600);
    const cv = (await v2.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
    await v2.mouse.click(cv.x + cv.width / 2, cv.y + cv.height / 2);
    await v2.getByTestId("wand-count").waitFor({ timeout: 60_000 });
    await v2.getByTestId("wand-method-le").click();
    await v2.waitForTimeout(800);
    await v2.getByTestId("wand-threshold").fill("-500");
    await v2.getByTestId("wand-threshold").press("Enter");
    await v2.waitForTimeout(2500);
    const wandN = Number((await v2.getByTestId("wand-count").innerText()).trim());
    ok(wandN === voxA, "roi-wand", `2D ビューアの 3D Wand（以下 −500 HU）で塗ったボクセル数が、管 A の式の数え上げ（${voxA}）と一致する（管 B は入らない）`, { wandN, voxA, rejected: await v2.getByTestId("wand-seed-rejected").count() });
    await v2.getByTestId("wand-commit").click();
    await v2.waitForTimeout(1500);
    const segN = (await v2.evaluate(`(function(){var c=window.__graphyDebug.getSegCounts();var t=c&&c.total||{};return Object.keys(t).reduce(function(a,k){return a+t[k];},0);})()`)) as number;
    ok(segN === voxA, "roi-painted", "確定すると、2D ビューアの塗り（ラベルマップ）にその数が入る", { segN, voxA });
    await v2.screenshot({ path: path.join(OUT, "8-roi-painted-2d.png") });

    const nR = (await pathRows(v)).length;
    const roiRows = async () => {
      await v.getByTestId("ve-paths-mask").click();
      await v.locator('[data-testid="ve-mask-dialog"][data-state="ready"]').waitFor({ timeout: 30_000 });
      return (await v.evaluate(`[...document.querySelectorAll('[data-testid^="ve-mask-row-"]')].map(function(r){ return { id: r.dataset.testid, origin: r.dataset.origin, text: r.textContent.trim() }; })`)) as { id: string; origin: string; text: string }[];
    };
    const cand = await roiRows();
    const roi = cand.filter((r) => r.origin === "roi");
    ok(roi.length === 1 && cand.filter((r) => r.origin === "seg").length === 2, "roi-list", "2D ビューアで塗った ROI が、候補に 1 つ出る（DICOM SEG の 2 つと並ぶ）", cand);
    await v.screenshot({ path: path.join(OUT, "9-roi-list.png") });
    if (roi.length === 1) {
      await v.getByTestId(roi[0].id).click();
      await v.locator('[data-testid="ve-mask-message"][data-kind="added"]').waitFor({ timeout: 120_000 }).catch(() => undefined);
      const rk = await v.getByTestId("ve-mask-message").getAttribute("data-kind").catch(() => null);
      await v.getByTestId("ve-mask-close").click();
      await v.waitForTimeout(800);
      const rr2 = await pathRows(v);
      const rp = await rows(v);
      ok(rk === "added" && rr2.length === nR + 1 && rr2[rr2.length - 1].active, "roi-added", "その ROI を選ぶと、新しい経路が足されて選択中になる（今の経路は残る）", { rk, rr2: strip(rr2) });
      const rWorst = rp.length ? Math.max(...rp.map((p) => off(DA, p))) : NaN;
      ok(rp.length >= 4 && rp.length <= 120 && rWorst < 1.5, "roi-on-centerline", `経路の点（${rp.length} 点）が、管 A の式の中心線の上（±1.5 mm）`, { n: rp.length, rWorst });
      const re = rp.length ? [dist(rp[0], toWorld(C, A(0))), dist(rp[0], toWorld(C, A(1))), dist(rp[rp.length - 1], toWorld(C, A(0))), dist(rp[rp.length - 1], toWorld(C, A(1)))] : [];
      ok(rp.length > 0 && Math.min(Math.max(re[0], re[3]), Math.max(re[1], re[2])) < RADIUS + 3, "roi-ends", `経路の両端が、管 A の両端まで届く（${RADIUS + 3} mm 以内）`, re);
      ok(samePts(rp, mp, 0.01), "roi-same-as-seg", "同じ形のマスクなので、DICOM SEG から作った経路と点が一致する（別の入口どうしの突き合わせ）", { roi: rp.length, seg: mp.length });
      await v.getByTestId("ve-endo-slider").fill("500");
      await v.waitForTimeout(800);
      ok((await endoAttr(v, "data-active")) === 1 && off(DA, await position(v)) < 1.5, "roi-endo", "その経路で内視鏡が走り、途中の位置は管 A の式の中心線の上（±1.5 mm）", await position(v));
      await v.screenshot({ path: path.join(OUT, "10-roi-path.png") });
    } else {
      await v.getByTestId("ve-mask-close").click();
      for (const id of ["roi-added", "roi-on-centerline", "roi-ends", "roi-same-as-seg", "roi-endo"]) pending(id, "2D ビューアの ROI が候補に出ず、確かめられなかった");
    }
    await v2.close();
    await v.waitForTimeout(800);
    const gone = await roiRows();
    ok(gone.filter((r) => r.origin === "roi").length === 0 && gone.filter((r) => r.origin === "seg").length === 2, "roi-closed", "負例: 2D ビューアを閉じると、その ROI は候補から消える（DICOM SEG は残る）", gone);
    await v.getByTestId("ve-mask-close").click();
    await v.close();
  } finally {
    await d.stop().catch(() => undefined);
  }
  const n = (s: Res["status"]) => items.filter((x) => x.status === s).length;
  console.log(`\n${n("合格")} 合格 / ${n("失敗")} 失敗 / ${n("未達")} 未達`);
  exitWithSummary({ name: "VirtualEndoSave", passed: n("合格"), failures: items.filter((x) => x.status === "失敗").map((x) => x.id), unreached: items.filter((x) => x.status === "未達").map((x) => x.id) });
}

main().catch((e) => exitWithGeomError("VirtualEndoSave", e));
