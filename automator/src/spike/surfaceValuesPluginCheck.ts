/*
 * プラグインが頂点ごとの値つきのメッシュを 3D 窓へ出す host API（showSurfaceValues）の実アプリ検査。
 *
 * 検査用プラグイン（plugin.json＋ui.js を一時に置く）が host.showSurfaceValues を呼ぶ。合成 CT は空気の値の傾斜（HU は式で決まる）。
 * プラグインが渡す値は、画像の値とは別の式（頂点の x 座標）にして、「どちらの値が貼られたか」を値と単位で見分ける。
 *
 * 見るもの:
 *   負例: 値の数の不一致・頂点番号の範囲外・有限値なし・開いていないシリーズ → ok:false で 3D 窓を開かない
 *   正例（窓が閉じた状態から）: 窓が開き、物体が 1 つ・頂点ごとの値が z・色が帯の色・凡例の範囲と単位（mm）・出自と注記
 *         （spec に偽の出自を入れても出ない）・画面に赤端と青端の画素・［埋め込み］が押せない
 *   開いたまま: 同じ key の再呼び出しで置き換わり（物体は 1 つ・窓は再読込されない・色が変わる）。NaN の頂点はグレー
 *   切り替え: ［値（画像）］で式どおりの HU・単位 HU に、［値（プラグイン名）］で mm に戻る
 *   "image" 指定: 画像の値が貼られる
 *
 * 実行:  cd automator && npx tsx src/spike/surfaceValuesPluginCheck.ts
 *   前提: backend jar。専用ポートは GRAPHY_AUTOMATOR_HTTP_PORT / _SCP_PORT / _VITE_PORT で分ける。JDK を PATH に足す。
 * 結果は 合格・失敗・未達 に分けて数える。患者情報を含まない合成データ。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "surface-values-plugin");
const PLUGIN_ID = "surface-values-probe";
const PLUGIN_NAME = "Surface Probe";
const PLUGIN_VERSION = "0.0.7";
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

// ---- 真値（式。本体の関数は使わない） ----
const DIMS = [64, 64, 48];
const SP = [0.8, 0.9, 1.5];
const X0 = -((DIMS[0] - 1) * SP[0]) / 2;
const Y0 = -((DIMS[1] - 1) * SP[1]) / 2;
const LO = -1000;
const HI = -900;
const huAt = (x: number, y: number, z: number): number =>
  LO + (HI - LO) * (0.5 * ((x - X0) / SP[0]) / (DIMS[0] - 1) + 0.3 * ((y - Y0) / SP[1]) / (DIMS[1] - 1) + 0.2 * (z / SP[2]) / (DIMS[2] - 1));
const STOPS: number[][] = [[217, 28, 23], [242, 133, 23], [242, 222, 38], [77, 194, 84], [38, 112, 219]];
function ramp(t: number): number[] {
  const u = Math.min(1, Math.max(0, t)) * 4;
  const i = Math.min(3, Math.floor(u));
  const f = u - i;
  return STOPS[i].map((v, c) => Math.round(v + (STOPS[i + 1][c] - v) * f));
}
const GRAY = [140, 148, 158];

/** プラグインが渡すメッシュ: 中心 (0,0,35)・半径 12 の緯度経度の球（ボリュームの内側）。 */
function sphereMesh(center: number[], r: number, nu = 24, nv = 24): { points: number[]; triangles: number[] } {
  const points: number[] = [];
  for (let j = 0; j <= nv; j++) {
    const phi = (Math.PI * j) / nv;
    for (let i = 0; i < nu; i++) {
      const th = (2 * Math.PI * i) / nu;
      points.push(center[0] + r * Math.sin(phi) * Math.cos(th), center[1] + r * Math.sin(phi) * Math.sin(th), center[2] + r * Math.cos(phi));
    }
  }
  const triangles: number[] = [];
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = j * nu + i, b = j * nu + ((i + 1) % nu), c = (j + 1) * nu + i, d = (j + 1) * nu + ((i + 1) % nu);
      triangles.push(a, c, b, b, c, d);
    }
  }
  return { points, triangles };
}
const MESH = sphereMesh([0, 0, 35], 12);
const NV = MESH.points.length / 3;

function installProbePlugin(): void {
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  fs.writeFileSync(path.join(dst, "plugin.json"), JSON.stringify({ id: PLUGIN_ID, name: PLUGIN_NAME, version: PLUGIN_VERSION, engines: { graphy: ">=0.0.0" }, contributes: ["viewer2d.menu"], ui: "ui.js" }, null, 2));
  // 検査側が window.__svCase に入れた指示で showSurfaceValues を呼び、戻りを window.__svResult に置く。
  // values: "z"（頂点の x）・"-z"・"image"・"short"（1 つ足りない）・"allnan"。nan: NaN にする頂点番号。
  fs.writeFileSync(path.join(dst, "ui.js"), `export default {
  activate: async (host) => {
    const c = window.__svCase;
    if (!c) return;
    const t = host.getTargets()[0];
    if (c.op === "remove") { window.__svResult = { ok: host.removeSurface(c.key) }; return; }
    if (c.op === "stl") {
      const data = new Uint8Array(1000);
      for (let k = 2; k < 8; k++) for (let j = 2; j < 8; j++) for (let i = 2; i < 8; i++) data[(k * 10 + j) * 10 + i] = 1;
      const mask = { data, dims: [10, 10, 10], indexToWorld: [1, 0, 0, 100, 0, 1, 0, 200, 0, 0, 1, 300, 0, 0, 0, 1] };
      const mesh = host.meshFromMask(mask);
      const saved = await host.exportMeshStl({ mesh, defaultName: "probe:mask" });
      window.__svResult = { ...saved, triangles: mesh.triangles.length / 3, measured: host.measureMask(mask)[0].numTriangles };
      return;
    }
    const pts = c.mesh.points, nv = pts.length / 3;
    let values;
    if (c.values === "none") values = undefined;
    else if (c.values === "image") values = "image";
    else if (c.values === "allnan") values = new Float32Array(nv).fill(NaN);
    else {
      const sgn = c.values === "-z" ? -1 : 1;
      values = new Float32Array(c.values === "short" ? nv - 1 : nv);
      for (let i = 0; i < values.length; i++) values[i] = sgn * pts[i * 3];
      for (const i of c.nan ?? []) values[i] = NaN;
    }
    const spec = {
      source: c.openSeries === false ? { seriesUid: "1.2.3.not.open" } : { seriesUid: t.seriesUid },
      key: c.key ?? "thickness", label: c.label ?? "骨の厚さ", unit: c.unit ?? "mm", disclaimer: c.disclaimer,
      mesh: { points: new Float32Array(pts), triangles: new Uint32Array(c.mesh.triangles) },
      values, range: c.range, color: c.color,
      producer: { id: "evil", name: "偽物のプラグイン", version: "9.9" }, // 仕様に無い。入れても出自には出ない
    };
    if (c.badTriangle) spec.mesh.triangles[0] = nv + 5;
    window.__svResult = undefined;
    try { window.__svResult = await host.showSurfaceValues(spec); }
    catch (e) { window.__svResult = { ok: false, error: "threw: " + String(e) }; }
  },
};
`);
}
const PLUGIN_ITEM = `plugin-item-${PLUGIN_ID}`;
async function callPlugin(viewer: Page, kase: Record<string, unknown>): Promise<{ ok: boolean; error?: string; objectKey?: string } | undefined> {
  await viewer.evaluate((c) => { (window as unknown as Record<string, unknown>).__svCase = c; }, { mesh: MESH, ...kase });
  await viewer.getByTestId("viewer2d-menu-plugins").click();
  await viewer.getByTestId(PLUGIN_ITEM).click();
  await viewer.waitForFunction(() => (window as unknown as Record<string, unknown>).__svResult !== undefined, null, { timeout: 20_000 });
  return viewer.evaluate(() => (window as unknown as Record<string, unknown>).__svResult as never);
}
const v3dPages = (driver: DesktopDriver): Page[] => driver.app.windows().filter((w) => w.url().includes("viewer3d"));

type Samples = { points: number[][]; values: number[]; colors: number[][] };
const samples = (p: Page, id: string) => p.evaluate(`window.__graphyDebug.getSurfaceValueSamples(${JSON.stringify(id)}, 1000000)`) as Promise<Samples | null>;
type ActorState = { id: string; scalarVisibility: boolean | null; valueColorCount: number; inputPointCount: number };
const actorStates = (p: Page) => p.evaluate("window.__graphyDebug.getScene3dState()") as Promise<ActorState[]>;

/** 3D の描画領域の画素から、帯の赤の端・青の端の色相に合う画素を数える（色相で数える。照明で明るさだけ変わる）。 */
async function rampStats(page: Page, png: string): Promise<{ red: number; blue: number; drawn: number }> {
  await page.evaluate("globalThis.__name = (f) => f");
  const box = await page.locator("canvas").first().boundingBox();
  const buf = await page.screenshot({ path: png });
  return page.evaluate(
    async ({ b64, box }) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
      const cv = document.createElement("canvas");
      cv.width = bmp.width;
      cv.height = bmp.height;
      const ctx = cv.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(bmp, 0, 0);
      const x0 = box ? Math.floor(box.x) : 0, y0 = box ? Math.floor(box.y) : 0;
      const x1 = box ? Math.min(cv.width, Math.floor(box.x + box.width)) : cv.width;
      const y1 = box ? Math.min(cv.height, Math.floor(box.y + box.height)) : cv.height;
      const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
      let nr = 0, nb = 0, drawn = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = (y * cv.width + x) * 4;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        if (mx < 40) continue;
        drawn++;
        const sat = (mx - mn) / mx;
        if (sat < 0.7 || mx < 50) continue; // 球の縁は光が斜めに当たり暗い（青の端は縁にある）
        let h = 0;
        if (mx === r) h = (60 * ((g - b) / (mx - mn)) + 360) % 360;
        else if (mx === g) h = 60 * ((b - r) / (mx - mn)) + 120;
        else h = 60 * ((r - g) / (mx - mn)) + 240;
        if (h <= 22 || h >= 355) nr++;
        else if (h >= 195 && h <= 235) nb++;
      }
      return { red: nr, blue: nb, drawn };
    },
    { b64: buf.toString("base64"), box },
  );
}
const numOf = (t: string) => parseFloat(t.replace(/[^\d.\-]/g, ""));

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "svp-"));
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-ramp-ct-phantom.py"), path.join(work, "ct"), "--dims", DIMS.join(","), "--spacing", SP.join(","), "--smooth", "--no-sphere", `--hu-range=${LO},${HI}`], { stdio: "inherit" });
  installProbePlugin();

  const driver = new DesktopDriver();
  await driver.start();
  try {
    const page = driver.page;
    page.on("dialog", (d) => void d.accept());
    await resetDb(driver.ports.http);
    await page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2')");
    const imp = await importPaths(driver.ports.http, [path.join(work, "ct")]);
    check(imp.imported === DIMS[2] && imp.failed === 0, `（前提）合成 CT の ${DIMS[2]} 枚を取り込めた`, imp);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    const base = `http://localhost:${driver.ports.http}`;
    const mf = (await (await fetch(`${base}/api/plugins`)).json()) as { id: string }[];
    check(mf.some((m) => m.id === PLUGIN_ID), "検査用プラグインが読み込まれた", mf.map((m) => m.id));
    const study = ((await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[])[0];
    const series = ((await (await fetch(`${base}/api/studies/${study.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string }[])[0];
    const dates = page.locator('input[type="date"]');
    await dates.nth(0).fill("");
    await dates.nth(1).fill("");
    await page.getByTestId("search-submit-button").click();
    await page.locator(`[data-testid="study-row-${study.studyInstanceUid}"]`).click();
    await page.locator(`[data-testid="series-row-${series.seriesInstanceUid}"]`).click();
    const viewer = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2_000);

    console.log("\n[1] 負例: ok:false で、3D 窓は開かない");
    const bad: [string, Record<string, unknown>][] = [
      ["値が 1 つ足りない", { values: "short" }],
      ["頂点番号が範囲外", { values: "z", badTriangle: true }],
      ["有限の値が 1 つも無い", { values: "allnan" }],
      ["開いていないシリーズ", { values: "z", openSeries: false }],
      ["範囲が退化", { values: "z", range: [5, 5] }],
      ["label が空", { values: "z", label: " " }],
    ];
    for (const [label, c] of bad) {
      const r = await callPlugin(viewer, c);
      check(r?.ok === false && !!r.error && r.objectKey === undefined, `負例（${label}）: ok:false と理由が返る`, r);
    }
    await viewer.waitForTimeout(1500);
    check(v3dPages(driver).length === 0, "負例: 3D 窓は 1 つも開いていない", v3dPages(driver).length);

    console.log("\n[2] 正例（窓が閉じた状態から）");
    const [v3d] = await Promise.all([
      driver.waitForNewPage(async () => {
        const r = await callPlugin(viewer, { values: "z", disclaimer: "研究用の参考値です", label: "骨の厚さ" });
        check(r?.ok === true && r.objectKey === "thickness", "正例: showSurfaceValues が ok:true", r);
      }, (u) => u.includes("viewer3d")),
    ]);
    v3d.on("console", (m) => { if (m.type() === "error") console.log(`  [3d error] ${m.text().slice(0, 200)}`); });
    await v3d.locator('[data-testid="viewer3d-mode-vr"]').waitFor({ timeout: 180_000 });
    await v3d.locator('[data-testid="viewer3d-mode-vr"]').click();
    await v3d.waitForTimeout(4000);
    await v3d.evaluate("globalThis.__name = (f) => f");
    await v3d.getByTestId("viewer3d-vr-preset").selectOption("CT-Bone").catch(() => undefined);
    await v3d.waitForTimeout(2500);
    await v3d.waitForFunction("window.__graphyDebug.getScene3dState().length >= 1", null, { timeout: 30_000 });
    const st = await actorStates(v3d);
    check(st.length === 1, "3D 窓に物体が 1 つ出た（プラグインのメッシュ）", st);
    const id = st[0].id;
    if (!(await v3d.getByTestId(`scene3d-row-${id}`).isVisible().catch(() => false))) await v3d.getByTestId("viewer3d-panel-open").click().catch(() => undefined);
    await v3d.getByTestId(`scene3d-row-${id}`).click();
    await v3d.getByTestId("scene3d-values-legend").waitFor({ state: "visible", timeout: 15_000 });
    check(st[0].scalarVisibility === true && st[0].valueColorCount === st[0].inputPointCount && st[0].inputPointCount === NV, "色の配列が頂点数ぶん乗り、mapper が頂点の色を使っている", { ...st[0], NV });
    check(((await v3d.getByTestId(`scene3d-row-${id}`).innerText()) ?? "").includes("骨の厚さ"), "物体の名前が label");

    const plugBtn = v3d.getByTestId("scene3d-color-plugin");
    const imgBg = await v3d.getByTestId("scene3d-color-values").evaluate((e) => getComputedStyle(e).backgroundColor);
    const plugBg = await plugBtn.evaluate((e) => getComputedStyle(e).backgroundColor);
    check(imgBg !== plugBg && (await plugBtn.innerText()).includes(PLUGIN_NAME), "既定のまま選ぶと［値（プラグイン名）］が押された見た目（［値（画像）］と背景が違う）", { imgBg, plugBg });
    const prov = await v3d.getByTestId("scene3d-values-provenance").innerText();
    check(prov.includes(PLUGIN_NAME) && prov.includes(PLUGIN_VERSION) && prov.includes("骨の厚さ"), "出自（プラグイン名・版・label）が画面に出る", prov);
    check(!prov.includes("偽物") && !prov.includes("9.9"), "🔴 spec に偽の出自を入れても出ない（出自は host がマニフェストから入れる）", prov);
    check((await v3d.getByTestId("scene3d-values-disclaimer").innerText()) === "研究用の参考値です", "注記（disclaimer）がそのまま出る");
    const legendMax = await v3d.getByTestId("scene3d-values-legend-max").innerText();
    const legendMin = await v3d.getByTestId("scene3d-values-legend-min").innerText();
    check(/mm/.test(legendMax) && /mm/.test(legendMin) && !/HU/.test(legendMax), "凡例の単位はプラグインのもの（mm）", { legendMin, legendMax });

    const s1 = (await samples(v3d, id))!;
    const zs = s1.points.map((p) => p[0]);
    const errV = Math.max(...s1.values.map((v, i) => Math.abs(v - zs[i])));
    check(s1.points.length === NV && errV < 1e-3, "🔴 各頂点の値が、プラグインが渡した値（頂点の x）と一致", { n: s1.points.length, errV });
    const lo = Math.min(...zs), hi = Math.max(...zs);
    check(Math.abs(numOf(legendMin) - lo) < 0.02 && Math.abs(numOf(legendMax) - hi) < 0.02, "凡例の範囲が、値の最小〜最大（自動）と一致", { legendMin, legendMax, lo, hi });
    const colErr = Math.max(...s1.values.map((v, i) => Math.max(...ramp((v - lo) / (hi - lo)).map((c, k) => Math.abs(c - s1.colors[i][k])))));
    check(colErr <= 2, "🔴 各頂点の色が、値を範囲で正規化した赤→青の帯の色と一致（±2）", { colErr });
    const sPix = await rampStats(v3d, path.join(OUT_DIR, "2-plugin-values.png"));
    console.log(`  画素: ${JSON.stringify(sPix)}`);
    check(sPix.drawn > 500 && sPix.red > 100 && sPix.blue > 100, "🔴 画面に、赤の端と青の端に近い色の画素が両方出る（色分けが描かれている）", sPix);
    // 負例: ［単色］にすると、帯の端の色の画素が消える（検出器が色分けを見分けている）。戻して以降へ。
    await v3d.getByTestId("scene3d-color-solid").click();
    await v3d.waitForTimeout(1200);
    const sSolid = await rampStats(v3d, path.join(OUT_DIR, "2b-solid.png"));
    check(sSolid.drawn > 500 && sSolid.red < 50 && sSolid.blue < 50, "（負例）［単色］にすると帯の端の色の画素がほとんど無くなる", sSolid);
    await v3d.getByTestId("scene3d-color-plugin").click();
    await v3d.waitForTimeout(1200);
    const embedBtn = v3d.getByTestId("scene3d-displaymode-embedded");
    check(await embedBtn.isDisabled(), "［埋め込み］が押せない（理由が title に出る）", await embedBtn.getAttribute("title"));
    check(((await embedBtn.getAttribute("title")) ?? "").length > 10, "押せない理由が title にある");

    console.log("\n[3] 開いたまま同じ key で再呼び出し: 置き換わる（物体は 1 つ・窓は再読込されない）。NaN の頂点はグレー");
    const timeOrigin = await v3d.evaluate(() => performance.timeOrigin);
    await v3d.evaluate("window.__marker = 777");
    const windows1 = driver.app.windows().length;
    const nanIdx = [3, 50, 51, 200];
    const r2 = await callPlugin(viewer, { values: "-z", nan: nanIdx, label: "骨の厚さ（再計算）", disclaimer: "再計算した値" });
    check(r2?.ok === true, "同じ key の再呼び出しが ok:true", r2);
    await v3d.waitForFunction((n) => (window as unknown as { __graphyDebug: { getScene3dState: () => { inputPointCount: number }[] } }).__graphyDebug.getScene3dState().length === 1 && document.body.innerText.includes("再計算した値"), null, { timeout: 15_000 }).catch(() => undefined);
    const st2 = await actorStates(v3d);
    check(st2.length === 1 && st2[0].id !== id, "物体は 1 つのまま（古い物体は外れ、新しい物体に置き換わった）", st2);
    check(driver.app.windows().length === windows1, "窓が増えない");
    check((await v3d.evaluate(() => (window as unknown as { __marker?: number }).__marker)) === 777 && (await v3d.evaluate(() => performance.timeOrigin)) === timeOrigin, "🔴 画面が再読込されない");
    const id2 = st2[0].id;
    await v3d.getByTestId(`scene3d-row-${id2}`).click();
    await v3d.getByTestId("scene3d-values-legend").waitFor({ state: "visible", timeout: 10_000 });
    check((await v3d.getByTestId("scene3d-values-disclaimer").innerText()) === "再計算した値", "注記が新しい呼び出しのものに変わる");
    const s2 = (await samples(v3d, id2))!;
    const finiteIdx = s2.values.map((v, i) => (Number.isNaN(v) || v === null ? -1 : i)).filter((i) => i >= 0);
    const nanFound = s2.values.map((v, i) => (Number.isNaN(v) || v === null ? i : -1)).filter((i) => i >= 0);
    check(JSON.stringify(nanFound) === JSON.stringify(nanIdx), "NaN を渡した頂点だけが値なし", { nanFound });
    check(nanFound.every((i) => s2.colors[i].every((c, k) => c === GRAY[k])), "値なしの頂点の色はグレー（補間で埋めない）", { sample: s2.colors[nanFound[0]] });
    const lo2 = Math.min(...finiteIdx.map((i) => s2.values[i])), hi2 = Math.max(...finiteIdx.map((i) => s2.values[i]));
    const colErr2 = Math.max(...finiteIdx.map((i) => Math.max(...ramp((s2.values[i] - lo2) / (hi2 - lo2)).map((c, k) => Math.abs(c - s2.colors[i][k])))));
    check(colErr2 <= 2 && Math.abs(s2.values[finiteIdx[0]] + zs[finiteIdx[0]]) < 1e-3, "新しい値（-z）の色が帯の色と一致し、前と値が違う", { colErr2 });
    check(numOf(await v3d.getByTestId("scene3d-values-none").innerText()) === nanIdx.length, "凡例の「値なし」の頂点数が NaN の数と一致", await v3d.getByTestId("scene3d-values-none").innerText());

    console.log("\n[4] ［値（画像）］へ切り替え → 式どおりの HU・単位 HU。戻すと mm");
    await v3d.getByTestId("scene3d-color-values").click();
    await v3d.waitForTimeout(1200);
    const s3 = (await samples(v3d, id2))!;
    const errHu = Math.max(...s3.values.map((v, i) => Math.abs(v - huAt(s3.points[i][0], s3.points[i][1], s3.points[i][2]))));
    check(errHu < 0.75, "🔴 画像の値に切り替えると、全頂点が式から計算した HU と一致（床関数の丸め ±0.5 以内）", { errHu });
    check(/HU/.test(await v3d.getByTestId("scene3d-values-legend-max").innerText()), "凡例の単位が HU に変わる");
    check(await embedBtn.isEnabled(), "画像の値のときは［埋め込み］が押せる");
    await v3d.getByTestId("scene3d-color-plugin").click();
    await v3d.waitForTimeout(1200);
    check(/mm/.test(await v3d.getByTestId("scene3d-values-legend-max").innerText()), "［値（プラグイン名）］へ戻すと単位が mm に戻る");
    const s4 = (await samples(v3d, id2))!;
    check(s4.values.every((v, i) => (Number.isNaN(v) && Number.isNaN(s2.values[i])) || Math.abs(v - s2.values[i]) < 1e-6), "プラグインの値は切り替えで失われない");

    console.log('\n[5] values:"image" 指定は、表示中の画像の値を貼る');
    const r5 = await callPlugin(viewer, { values: "image", key: "img", label: "画像の値", unit: "ignored" });
    check(r5?.ok === true, '"image" 指定が ok:true', r5);
    await v3d.waitForFunction("window.__graphyDebug.getScene3dState().length === 2", null, { timeout: 15_000 }).catch(() => undefined);
    const st5 = await actorStates(v3d);
    const idImg = st5.find((s) => s.id !== id2)?.id;
    check(st5.length === 2 && !!idImg, "物体が 2 つ（key が違うので置き換えない）", st5);
    if (idImg) {
      await v3d.getByTestId(`scene3d-row-${idImg}`).click();
      await v3d.getByTestId("scene3d-values-legend").waitFor({ state: "visible", timeout: 10_000 });
      const s5 = (await samples(v3d, idImg))!;
      const err5 = Math.max(...s5.values.map((v, i) => Math.abs(v - huAt(s5.points[i][0], s5.points[i][1], s5.points[i][2]))));
      check(err5 < 0.75 && /HU/.test(await v3d.getByTestId("scene3d-values-legend-max").innerText()), "画像の値（式どおりの HU・単位 HU。spec の unit は画像の単位に負けない）", { err5 });
    }
    await v3d.screenshot({ path: path.join(OUT_DIR, "5-two-objects.png") });

    console.log("\n[6] 値なし（単色）の面・一覧の札・外す・マスクから STL");
    check((await v3d.getByTestId(`scene3d-plugin-badge-${id2}`).count()) === 1, "一覧にプラグインの札が出る");
    const r6 = await callPlugin(viewer, { values: "none", color: [1, 0, 1], key: "solid", label: "単色の面", mesh: sphereMesh([0, 0, 15], 8) });
    check(r6?.ok === true, "values を省いた呼び出しが ok:true", r6);
    await v3d.waitForFunction("window.__graphyDebug.getScene3dState().length === 3", null, { timeout: 15_000 }).catch(() => undefined);
    const st6 = await actorStates(v3d);
    const idSolid = st6.find((x) => x.id !== id2 && !st5.some((y) => y.id === x.id))?.id;
    check(st6.length === 3 && !!idSolid && st6.find((x) => x.id === idSolid)!.valueColorCount === 0, "単色の面が足される（値の色は持たない）", st6);
    if (idSolid) {
      await v3d.getByTestId(`scene3d-row-${idSolid}`).click();
      await v3d.waitForTimeout(800);
      check((await v3d.getByTestId("scene3d-color-plugin").count()) === 0 && (await v3d.getByTestId("scene3d-values-legend").count()) === 0, "値の無い面には［値（プラグイン名）］と凡例が出ない");
      check((await v3d.getByTestId(`scene3d-plugin-badge-${idSolid}`).count()) === 1, "単色の面にも札が出る");
    }
    // 他の面を非表示にして、単色の面が指定の色で描かれていることを画素で見る。
    const others = [id2, idImg].filter(Boolean) as string[];
    for (const o of others) await v3d.getByTestId(`scene3d-visible-${o}`).click();
    await v3d.waitForTimeout(1200);
    const shot = await v3d.screenshot({ path: path.join(OUT_DIR, "6-solid.png") });
    const magenta = await v3d.evaluate(async (b64) => {
      const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: "image/png" }));
      const cv = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = cv.getContext("2d")!;
      ctx.drawImage(bmp, 0, 0);
      // 右の操作パネル（色の見本がある）は数えない。
      const d = ctx.getImageData(0, 0, Math.floor(bmp.width * 0.75), bmp.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 60 && d[i + 2] > 60 && d[i + 1] < d[i] * 0.4) n++;
      return n;
    }, shot.toString("base64"));
    check(magenta > 500, "単色の面が指定の色で描かれる", { magenta });
    for (const o of others) await v3d.getByTestId(`scene3d-visible-${o}`).click();
    const r7 = await callPlugin(viewer, { op: "remove", key: "solid" });
    await v3d.waitForFunction("window.__graphyDebug.getScene3dState().length === 2", null, { timeout: 15_000 }).catch(() => undefined);
    check(r7?.ok === true && (await actorStates(v3d)).length === 2, "removeSurface でその面だけ外れる", r7);
    check((await callPlugin(viewer, { op: "remove", key: "solid" }))?.ok === false, "（負例）もう無い key は false");

    const stl = path.join(work, "probe.stl");
    await driver.app.evaluate(({ dialog }, f) => { (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: f }); }, stl);
    const r8 = (await callPlugin(viewer, { op: "stl" })) as unknown as { ok: boolean; triangles: number; measured: number };
    check(r8.ok && r8.triangles > 0 && r8.triangles === r8.measured, "meshFromMask の三角形数が measureMask と同じ", r8);
    if (fs.existsSync(stl)) {
      const b = fs.readFileSync(stl);
      const nt = b.readUInt32LE(80);
      const xs: number[] = [];
      for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) xs.push(b.readFloatLE(84 + t * 50 + 12 + k * 12));
      const min = Math.min(...xs), max = Math.max(...xs);
      check(nt === r8.triangles && b.length === 84 + nt * 50 && min > 101 && min < 103 && max > 106 && max < 108, "STL のファイルが患者座標 mm で、三角形数も一致", { nt, min, max });
    } else check(false, "STL のファイルができる");
    await driver.app.evaluate(({ dialog }) => { (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: true }); });
    const r9 = (await callPlugin(viewer, { op: "stl" })) as unknown as { ok: boolean; canceled?: boolean };
    check(r9.ok === false && r9.canceled === true, "保存の取り消しは canceled", r9);

    notReached("Windows・macOS の実機", "この環境は Linux のみ");
    notReached("web 版（window.open の経路）", "この検査は desktop のみ");
  } finally {
    await driver.stop().catch(() => undefined);
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  for (const f of failures) console.log(` - 失敗: ${f}`);
  for (const f of unreached) console.log(` - 未達: ${f}`);
  console.log(`出力: ${OUT_DIR}`);
  if (failures.length > 0) process.exitCode = 1;
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
