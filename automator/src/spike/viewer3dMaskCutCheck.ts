/*
 * 3D ビューアの「3D の ROI でボリュームを切る」の実アプリ検査。
 *
 * 球の合成 CT（患者情報なし・UID は毎回新しい）を開き、
 *   [1] 既定のまま（表示モードも切り替えない）: STL の球を読み込み → メッシュ→ROI → ROI を選び → ［内側を切る］
 *   [2] ［外側を切る］と、MCP の undo_3d_cut での取り消し
 *   [3] 不等間隔シリーズ（表示は補間格子）に、別の格子（面内 2 mm・スライス 3 mm）の直方体 ROI を足して切る
 * を、実際にボタンを押して確かめる。消えるはずのボクセルは、この検査の中の式（ROI の添字を最寄りに丸める）から出し、
 * 本体の関数は使わない。件数は画面の文の先頭の数字から読み、描画の配列を数えた別経路と突き合わせる。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19670 GRAPHY_AUTOMATOR_SCP_PORT=19671 GRAPHY_AUTOMATOR_VITE_PORT=19673 \
 *          timeout 600 npx tsx src/spike/viewer3dMaskCutCheck.ts
 *   前提: backend jar（backend で mvn -q -Dfrontend.skip=true -DskipTests package）。結果は 合格・失敗・未達 に分けて数える。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "viewer3d-mask-cut");
const N = 96;
const PS = 100 * (N / 160); // 平行投影の縦の半分（mm）
const failures: string[] = [];
const unreached: string[] = [];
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
function notReached(label: string, why: string): void {
  console.log(`  [未達] ${label} — ${why}`);
  unreached.push(label);
}

// 左右に同じ明るさの球。左だけを ROI（半径 18 mm の球）で囲む。隅の小さな球は背景より低い値で、埋め値（最小値）と背景を区別する。
const SPHERES = [{ c: [-30, 0, 0], r: 14 }, { c: [30, 0, 0], r: 14 }, { c: [40, 40, 40], r: 2, v: -1024 }];
// 中心を 0.3 mm ずらす（STL の頂点の輪が、ボクセル中心の面の上に乗らないように）。
const ROI_CENTER: [number, number, number] = [-30, 0.3, 0.3];
const ROI_RADIUS = 18;

/** 2 つの格子（どちらも軸に平行・単位向き）の間の最寄りの引き当てを、この検査の中で計算する。 */
const IN_PAGE = `
globalThis.__mc = {
  vol: () => window.__graphyDebug.getViewer3dVolume(),
  snap: () => { const v = __mc.vol(); __mc.orig = v.data.slice(); let lo = Infinity; for (const x of __mc.orig) if (x < lo) lo = x; __mc.lo = lo; return { n: __mc.orig.length, dims: v.dims, spacing: v.spacing, origin: v.origin, dir: v.direction, lo }; },
  diff: (which) => { const v = __mc.vol(); const a = which === "cache" ? v.cache : v.data; let d = 0; for (let i = 0; i < a.length; i++) if (a[i] !== __mc.orig[i]) d++; return d; },
  /** ROI（geom と前景の添字）が表示格子のどのボクセルに当たるか。結果を __mc.want に残す。 */
  expect: (geom, fg) => {
    const v = __mc.vol(); const [nx, ny, nz] = v.dims; const [sx, sy, sz] = v.spacing; const [ox, oy, oz] = v.origin;
    const [rx, ry, rz] = geom.dims; const [px, py, pz] = geom.spacing; const [qx, qy, qz] = geom.origin;
    const on = new Uint8Array(rx * ry * rz); for (const i of fg) on[i] = 1;
    const want = new Uint8Array(nx * ny * nz); let count = 0, ties = 0;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const fa = (ox + i * sx - qx) / px, fb = (oy + j * sy - qy) / py, fc = (oz + k * sz - qz) / pz;
      for (const f of [fa, fb, fc]) if (Math.abs(f - Math.floor(f) - 0.5) < 1e-6) ties++;
      const a = Math.floor(fa + 0.5), b = Math.floor(fb + 0.5), c = Math.floor(fc + 0.5);
      if (a < 0 || b < 0 || c < 0 || a >= rx || b >= ry || c >= rz) continue;
      if (on[(c * ry + b) * rx + a]) { want[(k * ny + j) * nx + i] = 1; count++; }
    }
    __mc.want = want; return { count, ties };
  },
  /** 画面の配列を期待と比べる。切る対象（inside なら want=1）の画素は埋め値、それ以外は元とビット単位で同じ。 */
  judge: (inside) => {
    const v = __mc.vol(); const d = v.data; const [nx, ny, nz] = v.dims; let notCut = 0, wrongly = 0, cutNow = 0, mask = 0;
    for (let i = 0; i < d.length; i++) {
      const gone = (__mc.want[i] === 1) === inside;
      if (gone) { mask++; if (d[i] !== __mc.lo) notCut++; if (d[i] !== __mc.orig[i]) cutNow++; }
      else if (d[i] !== __mc.orig[i]) wrongly++;
    }
    return { notCut, wrongly, target: mask, changed: cutNow };
  },
  /** 面（k）ごとに、期待で切る画素があるのに 1 つも切れていない面を数える。補間した面（元のスライスの位置でない面）も数える。 */
  planes: (inside, nativeZ) => {
    const v = __mc.vol(); const d = v.data; const [nx, ny, nz] = v.dims; const [, , sz] = v.spacing; const [, , oz] = v.origin;
    let planes = 0, missed = 0, interp = 0, interpMissed = 0;
    for (let k = 0; k < nz; k++) {
      let target = 0, cut = 0;
      for (let p = 0; p < nx * ny; p++) { const i = k * nx * ny + p; if ((__mc.want[i] === 1) === inside && __mc.orig[i] !== __mc.lo) { target++; if (d[i] === __mc.lo) cut++; } }
      if (!target) continue;
      const z = oz + k * sz; const isNative = nativeZ.some((q) => Math.abs(q - z) < 1e-3);
      planes++; if (!cut) missed++;
      if (!isNative) { interp++; if (!cut) interpMissed++; }
    }
    return { planes, missed, interp, interpMissed };
  },
  lit: (mm, ps) => {
    let best = null; for (const c of document.querySelectorAll("canvas")) if (!best || c.width * c.height > best.width * best.height) best = c;
    window.__graphyDebug.applyViewer3dCamera({ direction: [0, 1, 0], up: [0, 0, 1], focalPoint: [0, 0, 0], projection: "parallel", parallelScaleMm: ps });
    const copy = document.createElement("canvas"); copy.width = best.width; copy.height = best.height; const g = copy.getContext("2d"); g.drawImage(best, 0, 0);
    const k = best.height / (2 * ps);
    return mm.map(([x, z]) => { const d = g.getImageData(Math.round(best.width / 2 + x * k) - 3, Math.round(best.height / 2 - z * k) - 3, 7, 7).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2]; return s / (d.length / 4) / 3; });
  },
};
`;
const mc = <T>(page: Page, code: string): Promise<T> => page.evaluate(`__mc.${code}`) as Promise<T>;

/** 球の STL（バイナリ。法線つき）。 */
function writeSphereStl(file: string, c: [number, number, number], r: number, nu = 32, nv = 16): void {
  const pt = (u: number, v: number): [number, number, number] => [c[0] + r * Math.sin(v) * Math.cos(u), c[1] + r * Math.sin(v) * Math.sin(u), c[2] + r * Math.cos(v)];
  const tris: [number, number, number][][] = [];
  for (let a = 0; a < nu; a++) for (let b = 0; b < nv; b++) {
    const u0 = (2 * Math.PI * a) / nu, u1 = (2 * Math.PI * (a + 1)) / nu, v0 = (Math.PI * b) / nv, v1 = (Math.PI * (b + 1)) / nv;
    const p00 = pt(u0, v0), p10 = pt(u1, v0), p01 = pt(u0, v1), p11 = pt(u1, v1);
    if (b > 0) tris.push([p00, p01, p10]);
    if (b < nv - 1) tris.push([p10, p01, p11]);
  }
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => {
    const o = 84 + i * 50;
    const u = [t[1][0] - t[0][0], t[1][1] - t[0][1], t[1][2] - t[0][2]], w = [t[2][0] - t[0][0], t[2][1] - t[0][1], t[2][2] - t[0][2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    [n[0] / l, n[1] / l, n[2] / l, ...t.flat()].forEach((x, q) => buf.writeFloatLE(x, o + q * 4));
  });
  fs.writeFileSync(file, buf);
}

const pngSize = (b: Buffer): [number, number] => [b.readUInt32BE(16), b.readUInt32BE(20)];
const shots: { name: string; size: [number, number] }[] = [];
async function shot(page: Page, name: string): Promise<void> {
  const png = await page.screenshot({ path: path.join(OUT_DIR, name), scale: "css" });
  shots.push({ name, size: pngSize(png) });
}

/** メッセージ文の中の件数の位置の数字（「N ボクセルを切り取りました」「Removed N voxels」の N）。無ければ null。 */
async function messageCount(page: Page): Promise<number | null> {
  const el = page.getByTestId("scene3d-cut-roi-message");
  await el.waitFor({ state: "visible", timeout: 120_000 });
  const m = (await el.textContent())?.match(/^\s*(?:Removed\s+([\d,]+)\s+voxels|([\d,]+)\s*ボクセルを切り取りました)\s*$/);
  const n = m?.[1] ?? m?.[2];
  return n ? Number(n.replace(/,/g, "")) : null;
}
const panelVoxels = async (page: Page): Promise<number> => {
  const el = page.getByTestId("viewer3d-vcut-count");
  return (await el.count()) ? Number(await el.getAttribute("data-voxels")) : 0;
};

async function openViewer3d(driver: DesktopDriver): Promise<Page> {
  const page = driver.page;
  const v3d = await driver.waitForNewPage(() => page.locator('button[title="3D Viewer"]').click(), (url) => url.includes("viewer3d"));
  v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${e.message.slice(0, 200)}`));
  // 表示モードは切り替えない（既定の VR のまま）。
  await v3d.getByTestId("viewer3d-vcut-panel").waitFor({ timeout: 300_000 });
  await v3d.waitForTimeout(3000);
  await v3d.evaluate(IN_PAGE);
  return v3d;
}

const rois = (page: Page) => page.evaluate("window.__graphyDebug.listRoisForTest3d()") as Promise<{ id: string; name: string; geom: { dims: number[]; spacing: number[]; origin: number[]; direction: number[] }; count: number }[]>;
const roiFg = (page: Page, id: string) => page.evaluate(`window.__graphyDebug.roiMaskForTest3d(${JSON.stringify(id)})`) as Promise<number[]>;
const IDENT = "1,0,0,0,1,0,0,0,1";

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "v3d-mask-"));
  const userData = path.join(work, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: true }));
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  let mcp: McpStdio | null = null;
  try {
    const gen = (dir: string, extra: string[] = []) =>
      execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), path.join(work, dir), "--spheres", JSON.stringify(SPHERES), "--n", String(N), ...extra], { stdio: "inherit" });
    gen("ct");
    gen("uneven", ["--drop-every", "4"]);
    writeSphereStl(path.join(work, "roi-sphere.stl"), ROI_CENTER, ROI_RADIUS);

    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    await page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2')");
    await page.reload({ waitUntil: "domcontentloaded" });
    const imp = await importPaths(driver.ports.http, [path.join(work, "ct")]);
    check(imp.imported === N && imp.failed === 0, `（前提）合成 CT ${N} 枚を取り込めた`, imp);
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
    await openFirstSeriesInViewer(page, createStepRecorder());

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await driver.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "maskcut-check");
    console.log(`  endpoint file: ${fs.existsSync(endpoint)}`);
    try {
      await mcp.init();
    } catch (e) {
      console.log(`  [mcp init failed] ${String(e)} stderr=${mcp.stderr.slice(0, 500)}`);
      throw e;
    }

    let v3d = await openViewer3d(driver);
    const SPOTS = "[[-30,0],[30,0]]";
    const snap = await mc<{ n: number; dims: number[]; dir: number[]; lo: number }>(v3d, "snap()");
    check(snap.n === N ** 3 && snap.dir.join() === IDENT, "（前提）軸に平行な全ボクセルの配列が読める", snap);
    const before = await mc<number[]>(v3d, `lit(${SPOTS}, ${PS})`);
    check(before[0] > 60 && before[1] > 60, "（前提）切る前は左右の球が写る", before);
    await shot(v3d, "0-before.png");

    console.log("\n[1] 既定のまま: STL の球 → メッシュ→ROI → ROI を選ぶ → ［内側を切る］");
    await v3d.locator('input[type="file"][accept=".stl,.obj"]').setInputFiles(path.join(work, "roi-sphere.stl"));
    const meshRow = v3d.locator('[data-testid^="scene3d-row-"]').first();
    await meshRow.waitFor({ state: "visible", timeout: 30_000 });
    await meshRow.click();
    await v3d.getByRole("button", { name: /メッシュ → ROI|Mesh → ROI/ }).click();
    await v3d.waitForFunction(() => (window as unknown as { __graphyDebug: { listRoisForTest3d(): unknown[] } }).__graphyDebug.listRoisForTest3d().length === 1, undefined, { timeout: 60_000 });
    const roi = (await rois(v3d))[0];
    check(roi.count > 5000 && roi.geom.dims.join() === snap.dims.join(), "（前提）ROI のボクセルができ、表示と同じ格子", { count: roi.count, dims: roi.geom.dims });
    check((await v3d.getByTestId("scene3d-cut-roi-inside").count()) === 0, "（負例）ROI を選ぶまで［内側を切る］は出ない（メッシュ選択中）");
    // ROI・メッシュの面そのものが写り込むと、ボリュームが消えたことを画素で見られないので、表示を外す（選択は残す）。
    await shot(v3d, "0b-with-roi.png");
    for (const row of await v3d.locator('[data-testid^="scene3d-row-"]').all()) await row.locator("xpath=..").locator('input[type="checkbox"]').first().uncheck();
    await v3d.getByTestId(`scene3d-row-${roi.id}`).click();
    check((await v3d.getByTestId("scene3d-cut-roi-inside").isEnabled()) && (await v3d.getByTestId("scene3d-cut-roi-outside").isEnabled()), "ROI を選ぶと［内側を切る］［外側を切る］が押せる");
    const ex = await mc<{ count: number; ties: number }>(v3d, `expect(${JSON.stringify(roi.geom)}, ${JSON.stringify(await roiFg(v3d, roi.id))})`);
    check(ex.count === roi.count, "（前提）式で出した期待の件数が ROI の件数と一致（同じ格子）", { ex, roi: roi.count });

    await v3d.getByTestId("scene3d-cut-roi-inside").click();
    const n1 = await messageCount(v3d);
    const j1 = await mc<{ notCut: number; wrongly: number; target: number; changed: number }>(v3d, "judge(true)");
    check(n1 !== null && n1 === ex.count, "画面の文の件数（先頭の数字）が式の件数と一致", { n1, expected: ex.count });
    check(n1 === (await panelVoxels(v3d)), "画面の文の件数が、パネルの件数と一致", { n1, panel: await panelVoxels(v3d) });
    check(j1.notCut === 0 && j1.wrongly === 0 && j1.target === ex.count, "ROI のボクセルだけが値域の端になり、それ以外は元とビット単位で同じ", j1);
    check(j1.changed > 5000 && j1.changed <= ex.count, "描画の配列を数えた別経路で、変わったボクセルが 5000 超（件数以下）", j1);
    check((await mc<number>(v3d, 'diff("cache")')) === 0, "元の画像（キャッシュ）は変わらない");
    const after = await mc<number[]>(v3d, `lit(${SPOTS}, ${PS})`);
    check(after[0] < before[0] * 0.3 && after[1] > before[1] * 0.7, "画面で左の球が消え、右の球は残る", { before, after });
    await shot(v3d, "1-inside.png");
    check((await v3d.getByTestId("viewer3d-vcut-mask-note").getAttribute("data-mask-cuts")) === "1" && (await v3d.getByTestId("viewer3d-vcut-export").isDisabled()), "ROI による切り取りは書き出せない旨が出て、書き出しは押せない");

    await v3d.keyboard.press("Control+z");
    await v3d.waitForTimeout(500);
    check((await mc<number>(v3d, "diff()")) === 0 && (await panelVoxels(v3d)) === 0, "Ctrl+Z で元の配列に戻る");
    check((await mc<number[]>(v3d, `lit(${SPOTS}, ${PS})`))[0] > 60, "画面にも左の球が戻る");
    await shot(v3d, "1b-undone.png");

    console.log("\n[2] ［外側を切る］と MCP の undo_3d_cut");
    await v3d.getByTestId("scene3d-cut-roi-outside").click();
    await v3d.waitForTimeout(300);
    const n2 = await messageCount(v3d);
    const j2 = await mc<{ notCut: number; wrongly: number; target: number }>(v3d, "judge(false)");
    check(j2.notCut === 0 && j2.wrongly === 0 && n2 === j2.target && j2.target === snap.n - ex.count, "ROI の外側だけが値域の端になり、内側は元と同じ。件数は 全体 − ROI", { n2, ...j2 });
    const keep = await mc<number[]>(v3d, `lit(${SPOTS}, ${PS})`);
    check(keep[0] > 60 && keep[1] < before[1] * 0.3, "画面で左の球が残り、右の球が消える", keep);
    await shot(v3d, "2-outside.png");
    const u = await mcp.call("undo_3d_cut");
    await v3d.waitForTimeout(500);
    check(!u.isError && (await mc<number>(v3d, "diff()")) === 0 && (await panelVoxels(v3d)) === 0, "undo_3d_cut で元の配列に戻る", u.text);
    check(/nothing-to-undo/.test((await mcp.call("undo_3d_cut")).text), "戻すものが無ければ nothing-to-undo");
    await v3d.getByTestId("scene3d-cut-roi-inside").click();
    await v3d.waitForTimeout(300);
    await v3d.getByTestId("scene3d-cut-roi-inside").click();
    const none = await v3d.waitForFunction(() => /ありません|Nothing/.test(document.querySelector('[data-testid="scene3d-cut-roi-message"]')?.textContent ?? ""), undefined, { timeout: 60_000 }).then(() => true, () => false);
    check(none && (await panelVoxels(v3d)) === ex.count, "同じ ROI をもう一度切っても何も増えず「切る所がない」と出る（履歴に積まない）");
    check(!(await mcp.call("undo_3d_cut")).isError && (await mc<number>(v3d, "diff()")) === 0, "戻すのは 1 手だけ（積まれていない）");

    console.log("\n[2c] 参考（検査ではない）: 同じ左の球を、既存の投げ縄（MCP の cut_3d_volume）で切ったときの VR の見え方");
    const ref = await mcp.call("cut_3d_volume", { axis: "AP", polygon: [[-50, -30], [-10, -30], [-10, 30], [-50, 30]], mode: "inside" });
    await v3d.waitForTimeout(800);
    console.log(`  投げ縄(VR): ${ref.isError ? ref.text : "ok"}・左右の明るさ ${JSON.stringify(await mc<number[]>(v3d, `lit(${SPOTS}, ${PS})`))}`);
    await v3d.screenshot({ path: path.join(OUT_DIR, "2c-reference-lasso-vr.png") });
    await mcp.call("undo_3d_cut");

    console.log("\n[3] 不等間隔シリーズ（補間格子）に、別の格子の直方体 ROI");
    await v3d.close();
    await resetDb(driver.ports.http);
    const imp2 = await importPaths(driver.ports.http, [path.join(work, "uneven")]);
    const slices = N - Math.floor(N / 4);
    check(imp2.imported === slices && imp2.failed === 0, `（前提）不等間隔の ${slices} 枚を取り込めた`, imp2);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
    await openFirstSeriesInViewer(page, createStepRecorder());
    v3d = await openViewer3d(driver);
    const s2 = await mc<{ n: number; dims: number[]; spacing: number[]; origin: number[]; dir: number[] }>(v3d, "snap()");
    const nativeZ = Array.from({ length: N }, (_, k) => k - (N - 1) / 2).filter((_, k) => k % 4 !== 3);
    if (s2.dims[2] <= slices) {
      notReached("補間格子での切り取り", `表示の格子が補間されていない（dims=${s2.dims.join("x")}）`);
    } else {
      check(s2.dir.join() === IDENT, "（前提）表示は補間格子（元の枚数より多い）", { dims: s2.dims, spacing: s2.spacing });
      // ROI 格子: 面内 2 mm・スライス 3 mm。0.25 / 0.1 mm ずらして、最寄りの丸めが 0.5 の境に乗らないようにする。
      const rg = { dims: [48, 48, 32], spacing: [2, 2, 3], origin: [-47.25, -47.25, -47.4], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
      const box = [10, 20, 15, 30, 10, 24]; // i, j, k の範囲（両端を含む）
      const id = (await v3d.evaluate(`window.__graphyDebug.addRoiBoxForTest3d(${JSON.stringify(rg)}, ${JSON.stringify(box)}, "box")`)) as string | null;
      check(!!id, "（前提）別の格子の ROI を足せた");
      const fg: number[] = [];
      for (let k = box[4]; k <= box[5]; k++) for (let j = box[2]; j <= box[3]; j++) for (let i = box[0]; i <= box[1]; i++) fg.push((k * 48 + j) * 48 + i);
      const e2 = await mc<{ count: number; ties: number }>(v3d, `expect(${JSON.stringify(rg)}, ${JSON.stringify(fg)})`);
      check(e2.count > 5000 && e2.ties === 0, "（前提）式で出した期待が 5000 超で、丸めの境に乗るボクセルは 0", e2);
      await v3d.getByTestId(`scene3d-row-${id}`).locator("xpath=..").locator('input[type="checkbox"]').first().uncheck();
      await v3d.getByTestId(`scene3d-row-${id}`).click();
      await v3d.getByTestId("scene3d-cut-roi-inside").click();
      const n3 = await messageCount(v3d);
      const j3 = await mc<{ notCut: number; wrongly: number; target: number; changed: number }>(v3d, "judge(true)");
      check(n3 === e2.count && n3 === (await panelVoxels(v3d)), "画面の文の件数が式の件数・パネルの件数と一致", { n3, expected: e2.count, panel: await panelVoxels(v3d) });
      check(j3.notCut === 0 && j3.wrongly === 0, "ROI に当たるボクセルだけが値域の端になり、それ以外は元とビット単位で同じ", j3);
      const pl = await mc<{ planes: number; missed: number; interp: number; interpMissed: number }>(v3d, `planes(true, ${JSON.stringify(nativeZ)})`);
      check(pl.planes > 10 && pl.interp > 3 && pl.missed === 0 && pl.interpMissed === 0, "ROI の範囲内の面（補間した面を含む）に、切り取りが抜けた面が 0 枚", pl);
      await shot(v3d, "3-uneven-inside.png");
      await v3d.keyboard.press("Control+z");
      await v3d.waitForTimeout(500);
      check((await mc<number>(v3d, "diff()")) === 0, "Ctrl+Z で元の配列に戻る（補間格子）");
      await v3d.getByTestId("scene3d-cut-roi-outside").click();
      await messageCount(v3d);
      const j4 = await mc<{ notCut: number; wrongly: number; target: number }>(v3d, "judge(false)");
      check(j4.notCut === 0 && j4.wrongly === 0 && j4.target === s2.n - e2.count, "外側を切ると、補間格子でも内側だけが残る", j4);
      await shot(v3d, "3b-uneven-outside.png");
    }

    console.log("\n[4] スクリーンショットの大きさ");
    const sizes = new Set(shots.map((s) => s.size.join("x")));
    check(shots.length >= 6 && sizes.size === 1 && shots.every((s) => s.size[0] >= 600 && s.size[1] >= 400), "全部同じ大きさで、極端に小さくない", shots);
  } finally {
    mcp?.close();
    await driver.stop().catch(() => undefined);
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  if (failures.length) process.exitCode = 1;
}

void main();
