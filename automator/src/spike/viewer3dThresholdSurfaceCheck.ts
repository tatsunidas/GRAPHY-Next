/*
 * 3D ビューアの「しきい値で面を作る」の実アプリ検査（ダイアログと MCP の両方）。
 *
 * 合成 CT（患者座標 LPS・mm の式で置いた同心球: 皮膚 r=35・骨 r=18、離れた破片の小球）を開き、
 *  - ダイアログを既定のまま［作成］: 初期しきい値（窓の中心・上端）から、式で出した半径の面ができる（空の行は面が増えない）
 *  - しきい値 0・400 HU: 皮膚（破片を含む）・骨の頂点の中心からの距離・体積・面積が式と一致する
 *  - 「最大の連結成分だけ」で破片が消える／計算中の［中止］で物体が増えない
 *  - 作った面でも、描き方の変更・Undo/Redo が効く
 *  - 解像度 1/2 で作っても、斜位・原点ずれの面の位置が変わらず、三角形が減る（ダイアログと MCP が一致、1/3 は拒否）
 *  - 原点ずれ・斜位（IOP・IPP）の立方体でも、頂点が式で出した LPS の位置に一致する（開いた面は体積を出さない）
 *  - MCP: create_3d_threshold_surface / remove_3d_threshold_surface（許可オフ・不正な引数・上限・他の物体は消せない・患者情報なし）
 * を、実際にボタン・入力・MCP の stdio を操作して確かめる。期待値は検査の中で式から出し、本体の関数は使わない。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19690 GRAPHY_AUTOMATOR_SCP_PORT=19691 GRAPHY_AUTOMATOR_VITE_PORT=19693 \
 *          timeout 1800 npx tsx src/spike/viewer3dThresholdSurfaceCheck.ts
 * 前提: frontend で `npm run build:mcp`（desktop/mcp/run.cjs）済み。PERF=1 で 512×512×300 の所要時間も測る。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "viewer3d-threshold-surface");
const { check, summary } = createChecker();

type V3 = [number, number, number];
interface Stat {
  id: string; name: string; kind: string; origin: string | null; threshold: number | null; opacity: number; color: V3;
  visible: boolean; volumeMm3: number | null; surfaceAreaMm2: number | null; numTriangles: number | null;
  r: { min: number; max: number; mean: number } | null; centroid: V3 | null;
}

// ── 合成 CT（P1: 軸並び・原点中心／P2: 原点ずれ＋斜位）──────────────
const N1 = 128;
const SKIN_R = 35, BONE_R = 18, FRAG_C: V3 = [50, 0, 0], FRAG_R = 5;
const P1_SPHERES = [{ c: [0, 0, 0], r: SKIN_R, v: 100 }, { c: [0, 0, 0], r: BONE_R, v: 700 }, { c: FRAG_C, r: FRAG_R, v: 100 }];
// P1 の値: 背景 -1000・皮膚 100・骨 700。しきい値 t の等値面の半径（球の境界）:
//   -1000 < t ≤ 100 → 皮膚の外面（r≈35。破片も出る） ／ 100 < t ≤ 700 → 骨の外面（r≈18） ／ それ以外 → 面なし
const expectedP1 = (t: number): { rMin: number; rMax: number } | null =>
  !(t > -1000 && t <= 700) ? null : t <= 100 ? { rMin: SKIN_R - 1.5, rMax: FRAG_C[0] + FRAG_R + 1.5 } : { rMin: BONE_R - 1.5, rMax: BONE_R + 1.5 };

const N2 = 96, SHIFT: V3 = [7, -11, 13], TILT: [number, number] = [25, 15], C2: V3 = [6, -4, 3];
const P2_SPHERES = [{ c: C2, r: 60, v: 100 }, { c: C2, r: 14, v: 700 }]; // 皮膚は立方体（±48）より大きく、面が開く
const rotOf = (aDeg: number, bDeg: number): number[][] => {
  const a = (aDeg * Math.PI) / 180, b = (bDeg * Math.PI) / 180;
  const rz = [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
  const rx = [[1, 0, 0], [0, Math.cos(b), -Math.sin(b)], [0, Math.sin(b), Math.cos(b)]];
  return rz.map((row) => [0, 1, 2].map((j) => row[0] * rx[0][j] + row[1] * rx[1][j] + row[2] * rx[2][j]));
};
const R2 = rotOf(...TILT);
const C2_WORLD: V3 = [0, 1, 2].map((i) => SHIFT[i] + R2[i][0] * C2[0] + R2[i][1] * C2[1] + R2[i][2] * C2[2]) as V3;

const dbg = <T>(p: Page, code: string): Promise<T> => p.evaluate(`window.__graphyDebug.${code}`) as Promise<T>;
const meshStats = (p: Page, c: V3) => dbg<Stat[]>(p, `getSceneMeshStats(${JSON.stringify(c)})`);
const thr = (s: Stat[]) => s.filter((o) => o.origin === "threshold");

async function raf(p: Page): Promise<void> {
  await p.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
}
async function setInput(p: Page, testid: string, v: number): Promise<void> {
  await p.evaluate(({ testid, v }) => {
    const el = document.querySelector(`[data-testid="${testid}"]`) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, String(v));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, { testid, v });
}
async function openDialog(p: Page): Promise<void> {
  await p.getByTestId("scene3d-threshold-surface").click({ timeout: 30_000 });
  await p.getByTestId("tsurf-dialog").waitFor({ timeout: 10_000 });
}
async function closeDialog(p: Page): Promise<void> {
  await p.getByTestId("tsurf-close").click();
  await p.getByTestId("tsurf-dialog").waitFor({ state: "detached", timeout: 10_000 });
}
/** ［作成］を押して、結果の文が出るまで待つ。所要時間（ms）を返す。 */
async function createAndWait(p: Page): Promise<number> {
  const t0 = Date.now();
  await p.getByTestId("tsurf-create").click();
  await p.getByTestId("tsurf-result").waitFor({ timeout: 300_000 });
  await raf(p);
  return Date.now() - t0;
}
async function openViewer3d(driver: DesktopDriver): Promise<Page> {
  const page = driver.page;
  const v3d = await driver.waitForNewPage(() => page.locator('button[title="3D Viewer"]').click(), (url) => url.includes("viewer3d"));
  v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${e.message.slice(0, 200)}`));
  await v3d.locator('[data-testid="viewer3d-mode-mip"]').waitFor({ timeout: 300_000 });
  await v3d.waitForTimeout(3000);
  return v3d;
}
async function loadCase(driver: DesktopDriver, dir: string): Promise<{ imported: number; failed: number }> {
  const page = driver.page;
  await resetDb(driver.ports.http);
  await page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2'); localStorage.setItem('graphy.locale','ja')");
  await page.reload({ waitUntil: "domcontentloaded" });
  const imp = await importPaths(driver.ports.http, [dir]);
  await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
  await openFirstSeriesInViewer(page, createStepRecorder());
  return imp;
}
const gen = (dir: string, spheres: unknown, n: number, extra: string[] = []) => {
  fs.rmSync(dir, { recursive: true, force: true });
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", String(n), "--bg", "-1000", "--patient-id", "PH-TSURF", ...extra], { stdio: "pipe" });
};

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (control: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: control }));
  prefs(false);
  gen(path.join(OUT, "p1"), P1_SPHERES, N1);
  gen(path.join(OUT, "p2"), P2_SPHERES, N2, ["--shift", SHIFT.join(","), "--tilt-deg", TILT.join(",")]);

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  const seen: string[] = [];
  try {
    const imp1 = await loadCase(d, path.join(OUT, "p1"));
    check(imp1.imported === N1 && imp1.failed === 0, `（前提）合成 CT（球 3 つ）${N1} 枚を取り込めた`, imp1);

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 300 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "tsurf-check");
    await mcp.init();
    const call = async (tool: string, args: Record<string, unknown> = {}) => {
      const r = await mcp!.call(tool, args);
      seen.push(r.text);
      return r;
    };
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);

    console.log("\n[0] 許可がオフ・3D 窓なし（MCP）");
    check(!(await names()).some((n) => /3d_threshold_surface/.test(n)), "許可がオフなら 2 つのツールは一覧に出ない");
    check(/control-disabled/.test((await call("create_3d_threshold_surface", { threshold: 0 })).text), "オフで呼ぶと control-disabled");
    prefs(true);
    const nv = await call("create_3d_threshold_surface", { threshold: 0 });
    check(nv.isError && /no-viewer/.test(nv.text), "3D 窓が無ければ no-viewer", nv.text);
    check((await names()).filter((n) => /3d_threshold_surface/.test(n)).length === 2, "許可をオンにすると 2 つのツールが一覧に出る");

    const v3d = await openViewer3d(d);
    await v3d.evaluate("globalThis.__name = (f) => f");
    const O: V3 = [0, 0, 0];
    check((await meshStats(v3d, O)).length === 0, "（前提）3D のオブジェクトは空");

    console.log("\n[1] ダイアログを既定のまま［作成］（初期しきい値＝窓の中心・上端、平滑化あり）");
    await openDialog(v3d);
    const t1 = Number(await v3d.getByTestId("tsurf-row-1-threshold").inputValue());
    const t2 = Number(await v3d.getByTestId("tsurf-row-2-threshold").inputValue());
    const win = await dbg<{ window: { center: number; width: number } } | null>(v3d, "getLut3d()").then((l) => l?.window ?? null);
    console.log(`  初期しきい値 ${t1} / ${t2}（窓 ${JSON.stringify(win && { center: win.center, width: win.width })}）`);
    check(Number.isFinite(t1) && Number.isFinite(t2) && t2 >= t1, "初期しきい値は有限で、面 2 ≥ 面 1", { t1, t2 });
    if (win) check(Math.abs(t1 - Math.min(700, Math.max(-1000, win.center))) < 1.5 && Math.abs(t2 - Math.min(700, Math.max(-1000, win.center + win.width / 2))) < 1.5, "初期値は窓の中心と上端（画素の範囲へ寄せた値）", { win, t1, t2 });
    check((await v3d.getByTestId("tsurf-row-1-largest").isChecked()) === false, "『最大の連結成分だけ』の既定はオフ");
    check((await v3d.getByTestId("tsurf-smooth").isChecked()) === true, "平滑化の既定はオン");
    const msDefault = await createAndWait(v3d);
    const afterDef = thr(await meshStats(v3d, O));
    const exp = [t1, t2].map((t) => ({ t, e: expectedP1(t) })).filter((x) => x.e);
    check(afterDef.length === exp.length, `しきい値が画素の範囲の中にある行の数だけ面ができる（${exp.length} 個）`, afterDef.map((o) => o.threshold));
    for (const { t, e } of exp) {
      const o = afterDef.find((x) => Math.abs((x.threshold ?? NaN) - t) < 1e-6);
      check(!!o && !!o.r && o.r.min >= e!.rMin - 1 && o.r.max <= e!.rMax + 1 && (o.numTriangles ?? 0) > 100, `しきい値 ${t} HU の面の半径が式の範囲（${(e!.rMin).toFixed(1)}〜${(e!.rMax).toFixed(1)} mm、平滑化ぶんの余裕 ±1）に入る`, o && { r: o.r, tris: o.numTriangles });
    }
    console.log(`  所要 ${msDefault} ms（${N1}³）`);
    await v3d.screenshot({ path: path.join(OUT, "1-default.png") });
    await closeDialog(v3d);

    console.log("\n[2] しきい値 0・400 HU（平滑化オフ）で、頂点・体積・面積が式と一致する");
    const before2 = (await meshStats(v3d, O)).length;
    await openDialog(v3d);
    await v3d.getByTestId("tsurf-smooth").uncheck();
    await setInput(v3d, "tsurf-row-1-threshold", 0);
    await setInput(v3d, "tsurf-row-2-threshold", 400);
    await v3d.getByTestId("tsurf-row-1-opacity").waitFor();
    const ms2 = await createAndWait(v3d);
    const all2 = await meshStats(v3d, O);
    const mine = thr(all2).filter((o) => o.threshold === 0 || o.threshold === 400).slice(-2);
    check(all2.length === before2 + 2 && mine.length === 2, "2 面が一覧に追加された", { before2, now: all2.length });
    const skin = mine.find((o) => o.threshold === 0)!, bone = mine.find((o) => o.threshold === 400)!;
    check(!!skin?.r && skin.r.min > SKIN_R - 1.5 && skin.r.min < SKIN_R + 1.5 && skin.r.max > FRAG_C[0] + FRAG_R - 1.5 && skin.r.max < FRAG_C[0] + FRAG_R + 1.5, "皮膚（0 HU）の頂点: 近い所は半径 35、遠い所は破片の外縁（50+5）", skin?.r);
    check(!!bone?.r && bone.r.min > BONE_R - 1.5 && bone.r.max < BONE_R + 1.5, "骨（400 HU）の頂点が、半径 18 mm の球面（±1.5 mm）", bone?.r);
    const volBone = (4 / 3) * Math.PI * BONE_R ** 3, areaBone = 4 * Math.PI * BONE_R ** 2;
    check(!!bone?.volumeMm3 && Math.abs(bone.volumeMm3 / volBone - 1) < 0.06, `骨の体積が 4/3πr³ の ±6%（${bone?.volumeMm3?.toFixed(0)} / ${volBone.toFixed(0)}）`, bone?.volumeMm3);
    check(!!bone?.surfaceAreaMm2 && bone.surfaceAreaMm2 / areaBone > 0.97 && bone.surfaceAreaMm2 / areaBone < 1.09, `骨の面積が 4πr² の −3〜+9%（2 値の画素の階段ぶん。${bone?.surfaceAreaMm2?.toFixed(0)} / ${areaBone.toFixed(0)}）`, bone?.surfaceAreaMm2);
    check(skin.opacity === 0.4 && bone.opacity === 1, "透明度: 面 1（皮膚）0.4・面 2（骨）1.0 が反映", { s: skin.opacity, b: bone.opacity });
    check(skin.color[0] > skin.color[2] && skin.visible && bone.visible, "色・表示が反映（皮膚は暖色）", skin.color);
    console.log(`  所要 ${ms2} ms`);
    await v3d.screenshot({ path: path.join(OUT, "2-skin-bone-dialog.png") });
    await closeDialog(v3d);
    await raf(v3d);
    await v3d.screenshot({ path: path.join(OUT, "2-skin-bone.png") });

    console.log("\n[3] 作った面でも、描き方の変更・Undo/Redo が効く");
    await v3d.getByTestId(`scene3d-row-${bone.id}`).click();
    await v3d.getByTestId("scene3d-repr-wireframe").click();
    await raf(v3d);
    const rep = await dbg<{ id: string; actorRepresentation: number }[]>(v3d, "getScene3dState()");
    check(rep.find((s) => s.id === bone.id)?.actorRepresentation === 1 && rep.find((s) => s.id === skin.id)?.actorRepresentation === 2, "骨だけが線の描き方になり、皮膚は面のまま", rep.filter((s) => [bone.id, skin.id].includes(s.id)));
    const undoBtn = v3d.getByRole("button", { name: "↶" });
    const redoBtn = v3d.getByRole("button", { name: "↷" });
    await undoBtn.click(); // 描き方を戻す
    await undoBtn.click(); // 骨の追加を戻す
    await undoBtn.click(); // 皮膚の追加を戻す
    await raf(v3d);
    const afterUndo = await meshStats(v3d, O);
    check(afterUndo.length === before2 && !afterUndo.some((o) => o.id === bone.id || o.id === skin.id), "Undo 3 回で、描き方 → 骨 → 皮膚の順に戻り、追加した 2 面が消える", afterUndo.length);
    await redoBtn.click();
    await redoBtn.click();
    await raf(v3d);
    const afterRedo = await meshStats(v3d, O);
    check(afterRedo.some((o) => o.id === skin.id) && afterRedo.some((o) => o.id === bone.id), "Redo で 2 面が戻る", afterRedo.length);

    console.log("\n[4] 最大の連結成分だけ・中止");
    const n4 = (await meshStats(v3d, O)).length;
    await openDialog(v3d);
    await v3d.getByTestId("tsurf-smooth").uncheck();
    await setInput(v3d, "tsurf-row-1-threshold", 0);
    await v3d.getByTestId("tsurf-row-2-enabled").uncheck();
    await v3d.getByTestId("tsurf-row-1-largest").check();
    await createAndWait(v3d);
    const big = thr(await meshStats(v3d, O)).slice(-1)[0];
    check((await meshStats(v3d, O)).length === n4 + 1 && !!big?.r && big.r.max < SKIN_R + 1.5 && big.r.min > SKIN_R - 1.5, "最大の連結成分だけ: 破片（外縁 55 mm）が消え、半径 35 の球面だけ", big?.r);
    check(!!big && !!skin && (big.numTriangles ?? 0) < (skin.numTriangles ?? 0), "三角形の数は破片を含む面より少ない", { big: big?.numTriangles, withFrag: skin?.numTriangles });
    // 中止: 作成を押してすぐ［中止］。物体は増えない
    await v3d.getByTestId("tsurf-row-1-largest").uncheck();
    await v3d.getByTestId("tsurf-row-2-enabled").check();
    await setInput(v3d, "tsurf-row-2-threshold", 400);
    const n4b = (await meshStats(v3d, O)).length;
    await v3d.getByTestId("tsurf-create").click();
    await v3d.getByTestId("tsurf-progress").waitFor({ timeout: 5000 });
    check(await v3d.getByTestId("tsurf-cancel").isVisible(), "計算中は進捗と［中止］が出る");
    await v3d.getByTestId("tsurf-cancel").click();
    await v3d.getByTestId("tsurf-result").waitFor({ timeout: 20_000 });
    check(/追加していません|No surface was added/.test((await v3d.getByTestId("tsurf-result").textContent()) ?? ""), "中止すると『面は追加していません』と表示される");
    await v3d.waitForTimeout(3000);
    check((await meshStats(v3d, O)).length === n4b, "中止した計算の結果が、後から入らない（物体は増えない）", { n4b, now: (await meshStats(v3d, O)).length });
    check(await v3d.getByTestId("tsurf-create").isEnabled(), "中止のあと、もう一度作れる状態に戻る");
    // 範囲の外のしきい値
    await v3d.getByTestId("tsurf-row-2-enabled").uncheck();
    await setInput(v3d, "tsurf-row-1-threshold", 5000);
    await createAndWait(v3d);
    check((await meshStats(v3d, O)).length === n4b && /範囲の外|outside the pixel range/.test((await v3d.getByTestId("tsurf-result").textContent()) ?? ""), "負例: 画素の範囲の外のしきい値では面が増えず、理由が出る");
    await closeDialog(v3d);

    console.log("\n[5] MCP");
    // ダイアログで作った面を、MCP の remove で消せる（由来が threshold のものだけ）
    const test = await v3d.evaluate("window.__graphyDebug.addSceneForTest3d([0,0,-10],[0,0,10],[0,0,0],5)").then(() => meshStats(v3d, O));
    const userMesh = test.find((o) => o.name === "test-sphere")!;
    const rmUser = await call("remove_3d_threshold_surface", { objectId: userMesh.id });
    check(rmUser.isError && /not-threshold-surface/.test(rmUser.text) && (await meshStats(v3d, O)).some((o) => o.id === userMesh.id), "利用者のメッシュは消せない（not-threshold-surface）。物体は残る", rmUser.text);
    check(/not-found/.test((await call("remove_3d_threshold_surface", { objectId: "mesh-99999" })).text), "存在しない id は not-found");
    for (const o of thr(await meshStats(v3d, O))) {
      const r = await call("remove_3d_threshold_surface", { objectId: o.id });
      check(!r.isError && (r.json as { removed?: boolean } | null)?.removed === true, `しきい値で作った面（${o.id}）は MCP で消せる`, r.text);
    }
    check(thr(await meshStats(v3d, O)).length === 0 && (await meshStats(v3d, O)).some((o) => o.id === userMesh.id), "しきい値の面だけが消え、利用者のメッシュは残る");

    // MCP の作成が、ダイアログと同じ結果（同じ指定: 400 HU・平滑化オフ・不透明）
    const ui400 = afterRedo.find((o) => o.id === bone.id)!;
    const cr = await call("create_3d_threshold_surface", { threshold: 400, smooth: false, opacity: 1, color: [0.1, 0.9, 0.2] });
    const cj = cr.json as { objectId?: string; triangles?: number; areaMm2?: number; closed?: boolean } | null;
    check(!cr.isError && !!cj?.objectId, "create_3d_threshold_surface が面を足した", cr.text);
    check(Object.keys(cj ?? {}).sort().join() === "areaMm2,closed,objectId,triangles", "返す項目は objectId・triangles・areaMm2・closed だけ（名前なし）", Object.keys(cj ?? {}));
    check(cj?.triangles === ui400.numTriangles && Math.abs((cj?.areaMm2 ?? 0) - (ui400.surfaceAreaMm2 ?? -1)) < 0.5 && cj?.closed === true, "MCP の面が、ダイアログで同じ指定（400 HU・平滑化オフ）で作った面と、三角形の数・面積で一致し、閉じている", { cj, ui400: { t: ui400.numTriangles, a: ui400.surfaceAreaMm2 } });
    const mm = (await meshStats(v3d, O)).find((o) => o.id === cj?.objectId)!;
    check(!!mm && mm.color[1] > 0.8 && mm.opacity === 1 && !!mm.r && mm.r.max < BONE_R + 1.5 && mm.r.min > BONE_R - 1.5, "指定した色が反映され、頂点は半径 18 mm の球面", mm && { c: mm.color, r: mm.r });
    // 不正・範囲外・上限
    for (const bad of [{}, { threshold: "1" }, { threshold: 1, color: [1, 1] }, { threshold: 1, color: [2, 0, 0] }, { threshold: 1, opacity: 2 }, { threshold: 1, largestOnly: "yes" }, { threshold: 1, extra: 1 }]) {
      const b = await call("create_3d_threshold_surface", bad);
      check(b.isError && /(bad|missing|unknown)-arg/.test(b.text), `不正な引数は拒否される: ${JSON.stringify(bad)}`, b.text);
    }
    const emp = await call("create_3d_threshold_surface", { threshold: 5000 });
    check(emp.isError && /empty-surface/.test(emp.text), "負例: 画素の範囲の外のしきい値は empty-surface", emp.text);
    const nBefore = (await meshStats(v3d, O)).length;
    check(nBefore === (await meshStats(v3d, O)).length && thr(await meshStats(v3d, O)).length === 1, "拒否された呼び出しで物体は増えない");
    for (let i = 0; i < 3; i++) await call("create_3d_threshold_surface", { threshold: 400, smooth: false });
    const lim = await call("create_3d_threshold_surface", { threshold: 400, smooth: false });
    check(lim.isError && /limit/.test(lim.text) && thr(await meshStats(v3d, O)).length === 4, "しきい値の面が 4 個に達すると limit で拒否される", lim.text);
    prefs(false);
    await new Promise((r) => setTimeout(r, 800));
    check(/control-disabled/.test((await call("create_3d_threshold_surface", { threshold: 400 })).text) && /control-disabled/.test((await call("remove_3d_threshold_surface", { objectId: "mesh-1" })).text), "許可をオフに戻すと、2 つとも control-disabled");
    prefs(true);

    console.log("\n[6] 監査・患者情報");
    const audit = fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8");
    check(/create_3d_threshold_surface/.test(audit) && /remove_3d_threshold_surface/.test(audit), "監査ログにツール名が残る");
    const journal = path.join(userData, "assistant-journal.jsonl");
    const jtxt = fs.existsSync(journal) ? fs.readFileSync(journal, "utf8") : "";
    check(/create3dThresholdSurface/.test(jtxt) && /remove3dThresholdSurface/.test(jtxt) && /mcp:tsurf-check/.test(jtxt), "操作の記録に create3dThresholdSurface・remove3dThresholdSurface が mcp:<クライアント名> で残る");
    check(!seen.some((t) => /PH-TSURF|PHANTOM|1\.2\.826|Digital sphere|Spheres|Surface \d/.test(t)) && !audit.includes("PH-TSURF"), "応答・監査に患者の値・UID・物体の名前が無い");
    await v3d.close().catch(() => {});

    console.log("\n[7] 原点ずれ・斜位の立方体（IOP・IPP）で、頂点が式の LPS 位置に一致する");
    const imp2 = await loadCase(d, path.join(OUT, "p2"));
    check(imp2.imported === N2 && imp2.failed === 0, `（前提）原点ずれ＋斜位の合成 CT ${N2} 枚を取り込めた`, imp2);
    const v2 = await openViewer3d(d);
    await v2.evaluate("globalThis.__name = (f) => f");
    await openDialog(v2);
    await v2.getByTestId("tsurf-smooth").uncheck();
    await setInput(v2, "tsurf-row-1-threshold", 0);
    await setInput(v2, "tsurf-row-2-threshold", 400);
    await createAndWait(v2);
    await v2.screenshot({ path: path.join(OUT, "7-tilted-dialog.png") });
    await closeDialog(v2);
    await raf(v2);
    await v2.screenshot({ path: path.join(OUT, "7-tilted.png") });
    const s2 = thr(await meshStats(v2, C2_WORLD));
    const sk2 = s2.find((o) => o.threshold === 0), bo2 = s2.find((o) => o.threshold === 400);
    console.log(`  真の中心（LPS）${C2_WORLD.map((v) => v.toFixed(2)).join(", ")}`);
    check(!!bo2?.r && bo2.r.min > 14 - 1.5 && bo2.r.max < 14 + 1.5, "斜位・原点ずれでも、骨の頂点が真の中心から半径 14 mm（±1.5 mm）", bo2?.r);
    check(!!sk2?.r && sk2.r.min > 60 - 1.5 && sk2.r.max < 60 + 1.5, "皮膚の頂点が真の中心から半径 60 mm（立方体より大きい球。±1.5 mm）", sk2?.r);
    const ctr = bo2?.centroid ?? [NaN, NaN, NaN];
    check(ctr.every((v, i) => Math.abs(v - C2_WORLD[i]) < 1.5), "骨の頂点の重心が、式で出した LPS の中心に一致（±1.5 mm）", { ctr, expect: C2_WORLD });
    const volBone2 = (4 / 3) * Math.PI * 14 ** 3;
    check(!!bo2?.volumeMm3 && Math.abs(bo2.volumeMm3 / volBone2 - 1) < 0.06, "閉じた骨は体積を出す（4/3πr³ の ±6%）", bo2?.volumeMm3);
    check(sk2?.volumeMm3 === null && (sk2?.surfaceAreaMm2 ?? 0) > 1000, "立方体の端に触れて開いた皮膚は、体積を出さない（面積は出す）", sk2 && { v: sk2.volumeMm3, a: sk2.surfaceAreaMm2 });
    const mo = await call("create_3d_threshold_surface", { threshold: 0, smooth: false });
    check(!mo.isError && (mo.json as { closed?: boolean } | null)?.closed === false, "MCP の結果も、開いた面は closed:false", mo.text);
    await call("remove_3d_threshold_surface", { objectId: (mo.json as { objectId: string }).objectId });

    console.log("\n[7b] 解像度 1/2（斜位・原点ずれ）");
    await openDialog(v2);
    check((await v2.getByTestId("tsurf-resolution").inputValue()) === "1", "解像度の既定は「元」");
    await v2.getByTestId("tsurf-resolution").selectOption("2");
    const sp = (await v2.getByTestId("tsurf-resolution-spacing").textContent()) ?? "";
    check(/→/.test(sp), "選ぶと、画素の大きさの前後が出る", sp);
    console.log(`  画素の大きさ: ${sp}`);
    await v2.getByTestId("tsurf-smooth").uncheck();
    await v2.getByTestId("tsurf-row-1-enabled").uncheck();
    await setInput(v2, "tsurf-row-2-threshold", 400);
    await v2.screenshot({ path: path.join(OUT, "7b-resolution-dialog.png") });
    await createAndWait(v2);
    await closeDialog(v2);
    await raf(v2);
    const half = thr(await meshStats(v2, C2_WORLD)).find((o) => o.name.endsWith("(1/2)"));
    check(!!half?.r && half.r.min > 14 - 2 && half.r.max < 14 + 2, "1/2 の骨の頂点も、真の中心から半径 14 mm（±2 mm）。名前に (1/2) が付く", half && { n: half.name, r: half.r });
    const hc = half?.centroid ?? [NaN, NaN, NaN];
    check(hc.every((v, i) => Math.abs(v - C2_WORLD[i]) < 0.5), "1/2 の頂点の重心が、式で出した LPS の中心に一致（±0.5 mm）", { hc, expect: C2_WORLD });
    check(!!half && !!bo2 && (half.numTriangles ?? 0) > 100 && (half.numTriangles ?? 0) < (bo2.numTriangles ?? 0) / 2, "三角形は元の半分未満", { half: half?.numTriangles, full: bo2?.numTriangles });
    const m2 = await call("create_3d_threshold_surface", { threshold: 400, smooth: false, resolution: 2 });
    const m2j = m2.json as { triangles?: number; areaMm2?: number } | null;
    check(!m2.isError && m2j?.triangles === half?.numTriangles && Math.abs((m2j?.areaMm2 ?? 0) - (half?.surfaceAreaMm2 ?? -1)) < 0.5, "MCP の resolution: 2 が、ダイアログの 1/2 と三角形の数・面積で一致", { m2: m2.text, half: half?.numTriangles });
    const m3 = await call("create_3d_threshold_surface", { threshold: 400, resolution: 3 });
    check(m3.isError && /bad-arg/.test(m3.text), "resolution: 3 は拒否される", m3.text);
    await v2.screenshot({ path: path.join(OUT, "7b-half.png") });
    // 面の形を目で見る: 1/2 の面（窓で作ったもの）だけを表示し、右ドラッグ（右へ＝窓の中心を上げる・下へ＝幅を狭める）で元の画像を透明にする。
    for (const o of await meshStats(v2, C2_WORLD)) {
      if (o.id !== half?.id) await v2.getByTestId(`scene3d-row-${o.id}`).locator("xpath=..").locator('input[type="checkbox"]').uncheck();
    }
    for (let i = 0; i < 4; i++) {
      await v2.mouse.move(100, 100);
      await v2.mouse.down({ button: "right" });
      await v2.mouse.move(500, 750, { steps: 10 });
      await v2.mouse.up({ button: "right" });
    }
    await v2.waitForTimeout(1500);
    await v2.screenshot({ path: path.join(OUT, "7b-half-mesh-only.png") });
    await v2.close().catch(() => {});

    if (process.env.PERF === "1") {
      console.log("\n[8] 性能（512×512×300）");
      gen(path.join(OUT, "p3"), [{ c: [0, 0, 0], r: 60, v: 300 }], 512, ["--nz", "300"]);
      await loadCase(d, path.join(OUT, "p3"));
      const v3 = await openViewer3d(d);
      await v3.evaluate("globalThis.__name = (f) => f");
      await v3.evaluate("window.__gap = 0; window.__last2 = performance.now(); window.__run = true; (function f(){ const n = performance.now(); window.__gap = Math.max(window.__gap, n - window.__last2); window.__last2 = n; if (window.__run) requestAnimationFrame(f); })()");
      await openDialog(v3);
      await v3.getByTestId("tsurf-row-2-enabled").uncheck();
      await setInput(v3, "tsurf-row-1-threshold", 0);
      const ms = await createAndWait(v3);
      const gap = (await v3.evaluate("window.__run = false, window.__gap")) as number;
      const o = thr(await meshStats(v3, [0, 0, 0]))[0];
      console.log(`  所要 ${ms} ms・計算中に画面が止まった最長 ${gap.toFixed(0)} ms・三角形 ${o?.numTriangles}`);
      check(!!o && !!o.r && o.r.max < 61.5 && o.r.min > 58.5, "512×512×300 でも、半径 60 mm の面ができる", o?.r);
      await v3.getByTestId("tsurf-resolution").selectOption("2");
      const msHalf = await createAndWait(v3);
      const h = thr(await meshStats(v3, [0, 0, 0])).find((x) => x.name.endsWith("(1/2)"));
      console.log(`  1/2: 所要 ${msHalf} ms・三角形 ${h?.numTriangles}`);
      check(!!h?.r && h.r.max < 62.5 && h.r.min > 57.5 && (h.numTriangles ?? 0) < (o?.numTriangles ?? 0) / 2, "1/2 でも半径 60 mm で、三角形は半分未満", h && { r: h.r, t: h.numTriangles });
      await v3.close().catch(() => {});
    }
  } finally {
    mcp?.close();
    await d.stop().catch(() => {});
  }
  process.exitCode = summary() ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
