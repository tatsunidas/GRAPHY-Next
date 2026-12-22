/*
 * 3D の切り取りを DICOM SEG で保存・適用する、実アプリの検査。
 *
 * 合成 CT（球）を投げ縄で 2 回切り、［DICOM SEG で保存…］を既定のまま押す。保存された SEG を backend から読み戻し、
 * フレームの位置（IPP の z → 体積の k）と面の中身を、画面の配列（切る前との差）と 1 ボクセルずつ突き合わせる。
 * 窓を開き直して［適用］し、消えた集合（件数と添字のハッシュ）が保存前と一致するか、元に戻す 1 回で戻るかを見る。
 * MCP: save_3d_cut_as_seg の許可オフの拒否・確認の［キャンセル］の拒否・［保存］で新シリーズができる・患者情報 0 件。
 * ROI での切り取りと、格子が合わないときの断り・保存の中止は、実アプリでは押していない（単体テストで検査）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19690 GRAPHY_AUTOMATOR_SCP_PORT=19691 GRAPHY_AUTOMATOR_VITE_PORT=19693 \
 *          timeout 900 npx tsx src/spike/viewer3dCutSegCheck.ts
 * 前提: frontend で `npm run build:mcp` 済み。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

import { McpStdio } from "./mcpStdioClient.js";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "viewer3d-cut-seg");
const N = 160;
const PS = 100 * (N / 160); // 平行投影の縦の半分（mm）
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

// 投げ縄（患者座標の X・Z、mm）。左の球を含む凹んだ形と、右の球を囲む四角（2 回の切り取り）。
const LASSO: [number, number][] = [[-62.3, -30.2], [-10.4, -30.2], [-30.1, 0.3], [-10.4, 30.4], [-62.3, 30.4]];
const LASSO2: [number, number][] = [[24.6, -15.2], [45.3, -15.2], [45.3, 15.4], [24.6, 15.4]];
const SPHERES = [{ c: [-35, 0, 0], r: 8 }, { c: [35, 0, 0], r: 8 }, { c: [75, 75, 75], r: 2, v: -1024 }];

/** 画面内の関数（文字列で渡す。tsx の変換の影響を受けないように）。 */
const IN_PAGE = `
globalThis.__cut = {
  vol: () => window.__graphyDebug.getViewer3dVolume(),
  snap: () => { const v = __cut.vol(); __cut.orig = v.data.slice(); let lo = Infinity, hi = -Infinity; for (const x of __cut.orig) { if (x < lo) lo = x; if (x > hi) hi = x; } __cut.lo = lo; __cut.hi = hi; return { lo, hi, n: __cut.orig.length, dir: v.direction }; },
  diff: (other) => { const v = __cut.vol(); let d = 0; const a = other === "cache" ? v.cache : v.data; for (let i = 0; i < a.length; i++) if (a[i] !== __cut.orig[i]) d++; return d; },
  judge: (lasso, outside, fill) => {
    const v = __cut.vol(); const [nx, ny, nz] = v.dims; const [sx, sy, sz] = v.spacing; const [ox, , oz] = v.origin;
    const band = Math.max(sx, sz);
    const inside = (x, z) => { let c = false; for (let a = 0, b = lasso.length - 1; a < lasso.length; b = a++) { const [xa, za] = lasso[a], [xb, zb] = lasso[b]; if ((za > z) !== (zb > z) && x < xa + (z - za) * (xb - xa) / (zb - za)) c = !c; } return c; };
    const near = (x, z) => lasso.some(([xa, za], a) => { const [xb, zb] = lasso[(a + 1) % lasso.length]; const dx = xb - xa, dz = zb - za; const t = Math.max(0, Math.min(1, ((x - xa) * dx + (z - za) * dz) / (dx * dx + dz * dz))); return Math.hypot(x - xa - t * dx, z - za - t * dz) <= band; });
    const value = fill === "max" ? __cut.hi : __cut.lo;
    let expected = 0, banded = 0, notRemoved = 0, wrongly = 0;
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
      const x = ox + i * sx, z = oz + k * sz;
      if (near(x, z)) { banded += ny; continue; }
      const gone = inside(x, z) !== outside;
      if (gone) expected += ny;
      for (let j = 0; j < ny; j++) { const idx = i + nx * (j + ny * k); if (gone) { if (v.data[idx] !== value) notRemoved++; } else if (v.data[idx] !== __cut.orig[idx]) wrongly++; }
    }
    return { expected, banded, notRemoved, wrongly };
  },
  lit: (mm, ps) => {
    let best = null; for (const c of document.querySelectorAll("canvas")) if (!best || c.width * c.height > best.width * best.height) best = c;
    window.__graphyDebug.applyViewer3dCamera({ direction: [0, 1, 0], up: [0, 0, 1], focalPoint: [0, 0, 0], projection: "parallel", parallelScaleMm: ps });
    const copy = document.createElement("canvas"); copy.width = best.width; copy.height = best.height; const g = copy.getContext("2d"); g.drawImage(best, 0, 0);
    const k = best.height / (2 * ps);
    return mm.map(([x, z]) => { const d = g.getImageData(Math.round(best.width / 2 + x * k) - 3, Math.round(best.height / 2 - z * k) - 3, 7, 7).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i]; return s / (d.length / 4); });
  },
};
`;

const cutCall = <T>(page: Page, code: string): Promise<T> => page.evaluate(`__cut.${code}`) as Promise<T>;

async function drawLasso(page: Page, lasso: [number, number][]): Promise<number> {
  const box = (await page.locator('[data-testid="viewer3d-vcut-overlay"] svg').boundingBox())!;
  const k = box.height / (2 * PS);
  const px = lasso.map(([x, z]) => [box.x + box.width / 2 + x * k, box.y + box.height / 2 - z * k]);
  await page.mouse.move(px[0][0], px[0][1]);
  await page.mouse.down();
  for (const [x, y] of [...px.slice(1), px[0]]) await page.mouse.move(x, y, { steps: 6 });
  await page.evaluate("window.__gap = 0; window.__last = performance.now(); window.__run = true; (function f(){ const n = performance.now(); window.__gap = Math.max(window.__gap, n - window.__last); window.__last = n; if (window.__run) requestAnimationFrame(f); })()");
  const t0 = Date.now();
  await page.mouse.up();
  await page.waitForFunction(() => /ボクセル|voxels|何も|No |失敗|failed/i.test(document.querySelector('[data-testid="viewer3d-cut-status"]')?.textContent ?? ""), undefined, { timeout: 180_000, polling: 50 });
  await page.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  return Date.now() - t0;
}

async function voxelCount(page: Page): Promise<number> {
  const el = page.getByTestId("viewer3d-vcut-count");
  return (await el.count()) ? Number(await el.getAttribute("data-voxels")) : 0;
}

/** 消えているボクセルの数と、その番号の並びのハッシュ。 */
const removedHash = (page: Page): Promise<{ n: number; h: number }> =>
  page.evaluate(`(() => { const d = __cut.vol().data; let n = 0, h = 0; for (let i = 0; i < d.length; i++) if (d[i] !== __cut.orig[i]) { n++; h = (Math.imul(h, 31) + i) | 0; } return { n, h }; })()`) as Promise<{ n: number; h: number }>;

async function openViewer3d(driver: DesktopDriver): Promise<Page> {
  const page = driver.page;
  const v3d = await driver.waitForNewPage(() => page.locator('button[title="3D Viewer"]').click(), (url) => url.includes("viewer3d"));
  v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${e.message.slice(0, 200)}`));
  await v3d.locator('[data-testid="viewer3d-mode-mip"]').waitFor({ timeout: 300_000 });
  await v3d.locator('[data-testid="viewer3d-mode-mip"]').click();
  await v3d.waitForTimeout(3000);
  await v3d.evaluate(IN_PAGE);
  await cutCall(v3d, "snap()");
  return v3d;
}


interface SegFrameDto { referencedSopInstanceUid: string | null; imagePositionPatient: number[] | null; mask: string }
const get = async <T>(port: number, url: string): Promise<T> => {
  const r = await fetch(`http://127.0.0.1:${port}${url}`);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json() as Promise<T>;
};
const listSeg = async (port: number, study: string) =>
  (await get<{ seriesInstanceUid: string; modality: string; seriesDescription: string | null }[]>(port, `/api/studies/${encodeURIComponent(study)}/series`)).filter((s) => s.modality === "SEG");

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "v3d-cutseg-"));
  const userData = path.join(work, "ud");
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (edit: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: false, allowViewerEdit: edit }));
  prefs(false);
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  let mcp: McpStdio | null = null;
  try {
    execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), path.join(work, "ct"), "--spheres", JSON.stringify(SPHERES), "--n", String(N), "--patient-id", "PH-CUTSEG"], { stdio: "ignore" });
    await driver.start();
    const page = driver.page;
    const port = driver.ports.http;
    await resetDb(port);
    await page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.9.9'); localStorage.setItem('graphy.locale','ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    const imp = await importPaths(port, [path.join(work, "ct")]);
    check(imp.imported === N && imp.failed === 0, `（前提）合成 CT ${N} 枚を取り込めた`, imp);
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
    await openFirstSeriesInViewer(page, createStepRecorder());
    const studies = await get<{ studyInstanceUid: string }[]>(port, "/api/studies");
    const study = studies[0].studyInstanceUid;
    check((await listSeg(port, study)).length === 0, "（前提）保存前は、スタディに SEG が無い");
    let v3d = await openViewer3d(driver);
    const snap = await cutCall<{ dir: number[]; n: number }>(v3d, "snap()");
    check(snap.dir.join() === "1,0,0,0,1,0,0,0,1", "（前提）軸に平行な体積", snap);

    const SPOTS = "[[-35,0],[35,0]]";
    const lit0 = await cutCall<number[]>(v3d, `lit(${SPOTS}, ${PS})`); // 正面の平行投影に固定（投げ縄の座標の前提）
    check(lit0[0] > 100 && lit0[1] > 100, "（前提）切る前は左右の球が写る", lit0);

    console.log("\n[1] 切り取りが 0 回のとき");
    check(await v3d.getByTestId("viewer3d-vcut-saveseg").isDisabled(), "［DICOM SEG で保存…］は無効");
    check((await v3d.getByTestId("viewer3d-vcut-saveseg-why").count()) === 1, "理由が出る");
    check((await v3d.getByTestId("viewer3d-vcut-seg-row-0").count()) === 0, "保存済みの一覧は空");

    console.log("\n[2] 投げ縄で 2 回切って、既定のまま保存");
    await v3d.getByTestId("viewer3d-vcut-start").click();
    await drawLasso(v3d, LASSO);
    await drawLasso(v3d, LASSO2);
    const lit1 = await cutCall<number[]>(v3d, `lit(${SPOTS}, ${PS})`);
    check(lit1[0] < 30 && lit1[1] < 30, "画面で左右の球が消えた", lit1);
    const saved = await removedHash(v3d);
    const count = await voxelCount(v3d);
    check(saved.n > 100_000 && count === saved.n, "2 回で切れた（画面の件数＝配列の差）", { saved, count });
    await v3d.getByTestId("viewer3d-cut-done").click();
    check(await v3d.getByTestId("viewer3d-vcut-saveseg").isEnabled(), "［DICOM SEG で保存…］が有効になった");
    await v3d.getByTestId("viewer3d-vcut-saveseg").click();
    await v3d.getByTestId("viewer3d-vcut-seg-msg").waitFor({ timeout: 180_000 });
    const msg = (await v3d.getByTestId("viewer3d-vcut-seg-msg").textContent()) ?? "";
    console.log(`  メッセージ: ${msg}`);
    const shown = Number(/([\d,]+) ボクセル/.exec(msg)?.[1]?.replace(/,/g, ""));
    check(shown === saved.n, "画面の保存メッセージの前景数が、切った件数と一致", { shown, saved: saved.n });

    console.log("\n[3] 保存された SEG を backend から読み戻し、体積の配列と 1 ボクセルずつ突き合わせる");
    const segs = await listSeg(port, study);
    check(segs.length === 1 && segs[0].seriesDescription === "3D Cut", "同じスタディに「3D Cut」の SEG が 1 本できた", segs);
    const dto = await get<{ rows: number; columns: number; segments: { label: string; frames: SegFrameDto[] }[] }>(port, `/api/dicom/seg?study=${encodeURIComponent(study)}&series=${encodeURIComponent(segs[0].seriesInstanceUid)}`);
    check(dto.segments.length === 1 && dto.segments[0].label === "3D Cut (removed)" && dto.rows === N && dto.columns === N, "セグメントは 1 つ・ラベルと大きさが正しい", { n: dto.segments.length, label: dto.segments[0]?.label });
    const frames = dto.segments[0].frames;
    const geom = (await v3d.evaluate("(() => { const v = __cut.vol(); return { origin: v.origin, spacing: v.spacing, dims: v.dims }; })()")) as { origin: number[]; spacing: number[]; dims: number[] };
    const planes = frames.map((f) => ({ k: Math.round((f.imagePositionPatient![2] - geom.origin[2]) / geom.spacing[2]), mask: Buffer.from(f.mask, "base64") }));
    const flat = planes.flatMap((p) => Array.from({ length: N * N }, (_, i) => (p.mask[i] ? p.k * N * N + i : -1))).filter((i) => i >= 0);
    // 画面の配列の「切った所」の添字の並びのハッシュと、SEG の前景の添字の並びのハッシュ（同じ式）
    let h = 0;
    flat.sort((a, b) => a - b).forEach((i) => (h = (Math.imul(h, 31) + i) | 0));
    check(flat.length === saved.n && h === saved.h, "SEG の前景の位置（IPP の z → k と面内の添字）が、画面で消えた集合と完全に一致", { seg: flat.length, saved: saved.n, hSeg: h, hView: saved.h });
    check(frames.every((f) => f.referencedSopInstanceUid), "全フレームが元スライスの SOP を参照している");
    await v3d.screenshot({ path: path.join(OUT_DIR, "1-saved.png") });

    console.log("\n[4] 窓を開き直して、保存済みの SEG を適用する");
    await v3d.close();
    await page.waitForTimeout(1000);
    v3d = await openViewer3d(driver);
    check((await removedHash(v3d)).n === 0, "（前提）開き直すと切り取りは無い");
    const lit2 = await cutCall<number[]>(v3d, `lit(${SPOTS}, ${PS})`);
    check(lit2[0] > 100 && lit2[1] > 100, "（前提）開き直すと左右の球が写る", lit2);
    await v3d.getByTestId("viewer3d-vcut-seg-row-0").waitFor({ timeout: 30_000 });
    check((await v3d.getByTestId("viewer3d-vcut-seg-row-0").textContent())?.includes("3D Cut") === true, "保存済みの一覧に「3D Cut」が出る");
    await v3d.getByTestId("viewer3d-vcut-seg-apply-0").click();
    await v3d.getByTestId("viewer3d-vcut-seg-msg").waitFor({ timeout: 120_000 });
    await v3d.waitForTimeout(1500);
    const applied = await removedHash(v3d);
    check(applied.n === saved.n && applied.h === saved.h, "適用すると、消えた集合が保存前と一致する（件数・添字のハッシュ）", { saved, applied });
    check((await cutCall<number>(v3d, 'diff("cache")')) === 0, "元の画像（キャッシュ）は変わらない");
    const lit3 = await cutCall<number[]>(v3d, `lit(${SPOTS}, ${PS})`);
    check(lit3[0] < 30 && lit3[1] < 30, "適用すると、画面で左右の球が消える（奥が見える）", lit3);
    await v3d.screenshot({ path: path.join(OUT_DIR, "2-applied.png") });
    await v3d.keyboard.press("Control+z");
    await v3d.waitForTimeout(800);
    check((await removedHash(v3d)).n === 0 && (await voxelCount(v3d)) === 0, "適用は元に戻す 1 回で戻る");
    check((await listSeg(port, study)).length === 1, "適用・取り消しで、SEG は増えも減りもしない");

    console.log("\n[5] MCP save_3d_cut_as_seg");
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 300 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await driver.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "cutseg-check");
    await mcp.init();
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    check(!(await names()).includes("save_3d_cut_as_seg"), "データを変える許可がオフなら、ツールは一覧に出ない");
    check(/edit-disabled/.test((await mcp.call("save_3d_cut_as_seg", {})).text), "オフで呼ぶと edit-disabled");
    prefs(true);
    await new Promise((r) => setTimeout(r, 1500));
    check((await names()).includes("save_3d_cut_as_seg"), "許可をオンにすると一覧に出る");
    // 切り取り 0 回（取り消した後）では、確認を出さずに断る
    const none = await mcp.call("save_3d_cut_as_seg", {});
    check(!!none.isError && /no-cuts/.test(none.text), "切り取り 0 回なら no-cuts で断る", none.text);
    await v3d.getByTestId("viewer3d-vcut-seg-apply-0").click();
    await v3d.waitForTimeout(2500);
    check((await removedHash(v3d)).n === saved.n, "（前提）適用して切り取りがある");
    const before = (await listSeg(port, study)).length;
    // キャンセル
    const pDecline = mcp.call("save_3d_cut_as_seg", {});
    await v3d.getByTestId("viewer3d-cutseg-confirm").waitFor({ timeout: 30_000 });
    check(/3D Cut|SEG/.test((await v3d.getByTestId("viewer3d-cutseg-confirm").textContent()) ?? ""), "確認の窓が 3D 窓に出る");
    await v3d.screenshot({ path: path.join(OUT_DIR, "3-confirm.png") });
    await v3d.getByTestId("viewer3d-cutseg-confirm-decline").click();
    const declined = await pDecline;
    check(!!declined.isError && /declined/.test(declined.text), "［キャンセル］なら declined で断る", declined.text);
    check((await listSeg(port, study)).length === before, "断ったあとは、シリーズが増えていない");
    // 保存
    const pSave = mcp.call("save_3d_cut_as_seg", {});
    await v3d.getByTestId("viewer3d-cutseg-confirm").waitFor({ timeout: 30_000 });
    await v3d.getByTestId("viewer3d-cutseg-confirm-save").click();
    const ok = await pSave;
    console.log(`  結果: ${ok.text.slice(0, 300)}`);
    check(!ok.isError && /foregroundVoxels/.test(ok.text) && ok.text.includes(String(saved.n)), "［保存］で、新シリーズの UID と前景数（切った件数）が返る", ok.text.slice(0, 200));
    check((await listSeg(port, study)).length === before + 1, "新しい SEG シリーズが 1 本増えた");
    check(!/PH-CUTSEG|PHANTOM|PATIENT/i.test(ok.text + declined.text + none.text), "結果に患者情報を含まない");
  } finally {
    mcp?.close();
    await driver.stop();
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exitCode = 1;
}

void main();
