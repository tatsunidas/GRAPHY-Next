/*
 * プラグインが線の束を 3D 窓へ出す host API（showLines）の実アプリ検査。
 *
 * 検査用プラグイン（plugin.json＋ui.js を一時に置く）が host.showLines を呼ぶ。線は、合成 CT の中の決まった位置に
 * 向きごとに 3 本ずつ置く（x 方向・y 方向・z 方向）。位置と色の期待値はこのファイルの式で決める（本体の関数は使わない）。
 *
 * 見るもの:
 *   負例: offsets の末尾の不一致・1 点だけの線・非有限の座標・色の数の不一致・開いていないシリーズ・label が空・上限超え
 *         → ok:false で 3D 窓を開かない
 *   正例（窓が閉じた状態から）: 窓が開き、表示が 3 断面（ORTHO）に切り替わる。線の物体が 1 つ・本数と点数が一致・
 *         向きの色（x＝赤、y＝緑、z＝青）・出自（spec に偽の出自を入れても出ない）と注記・表面だけの機能が出ない
 *   画素: 平行投影で正面から見て、赤・緑・青の画素の重心が、線の座標から計算した画面上の位置にある
 *   負例（位置）: x の符号を反転した線は、青の重心が期待の位置から外れる
 *   負例（色）: 赤と青を入れ替えた色を渡すと、赤の重心が x 方向の線の位置から外れる
 *   置き換え: 同じ key の再呼び出しで物体は 1 つのまま・窓は再読込されない・利用者が選んだ表示（VR）は変わらない
 *   別の key（view: "objects"）: 物体が 2 つになり、表示が物体だけ（SURFACE）に切り替わる
 *   大きさ: 55 万点・200 万点の線の、呼び出しから物体が出るまでの時間と描画の時間
 *
 * 実行:  cd automator && LINES_PORT_BASE=28745 npx tsx src/spike/linesPluginCheck.ts
 *   前提: backend jar。JDK を PATH に足す。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "lines-plugin");
const P0 = Number(process.env.LINES_PORT_BASE ?? 28745);
const PORTS = { http: P0, scp: P0 + 1, vite: P0 + 2 };
const PLUGIN_ID = "lines-probe";
const PLUGIN_NAME = "Lines Probe";
const PLUGIN_VERSION = "0.0.3";
const failures: string[] = [];
const unreached: string[] = [];
const measured: string[] = [];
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
function note(text: string): void {
  console.log(`  [計測] ${text}`);
  measured.push(text);
}

// ---- 合成 CT の格子（make-ramp-ct-phantom.py と同じ式） ----
const DIMS = [64, 64, 48];
const SP = [0.8, 0.9, 1.5];
const CENTER = [0, 0, ((DIMS[2] - 1) * SP[2]) / 2];

// ---- 線の真値: 向きごとに 3 本（各 41 点）。座標は LPS mm。 ----
type Group = "x" | "y" | "z";
const NPT = 41;
function straight(a: number[], b: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < NPT; i++) for (let c = 0; c < 3; c++) out.push(a[c] + ((b[c] - a[c]) * i) / (NPT - 1));
  return out;
}
const LINES: { group: Group; a: number[]; b: number[] }[] = [
  ...[-20, -15, -10].map((y) => ({ group: "x" as Group, a: [-20, y, 15], b: [20, y, 15] })),
  ...[5, 10, 15].map((x) => ({ group: "y" as Group, a: [x, -22, 35], b: [x, 22, 35] })),
  ...[5, 10, 15].map((y) => ({ group: "z" as Group, a: [-12, y, 8], b: [-12, y, 62] })),
];
const POINTS = LINES.flatMap((l) => straight(l.a, l.b));
const OFFSETS = LINES.map((_, i) => i * NPT).concat(LINES.length * NPT);
const EXPECT_RGB: Record<Group, number[]> = { x: [255, 0, 0], y: [0, 255, 0], z: [0, 0, 255] };

function installProbePlugin(): void {
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  fs.writeFileSync(path.join(dst, "plugin.json"), JSON.stringify({ id: PLUGIN_ID, name: PLUGIN_NAME, version: PLUGIN_VERSION, engines: { graphy: ">=0.0.0" }, contributes: ["viewer2d.menu"], ui: "ui.js" }, null, 2));
  // 検査側が window.__lnCase に入れた指示で showLines を呼び、戻りと所要時間を window.__lnResult に置く。
  fs.writeFileSync(path.join(dst, "ui.js"), `export default {
  activate: async (host) => {
    const c = window.__lnCase;
    if (!c) return;
    window.__lnResult = undefined;
    if (typeof host.showLines !== "function") { window.__lnResult = { ok: false, error: "no-api" }; return; }
    const t = host.getTargets()[0];
    let points = new Float32Array(c.points), offsets = new Uint32Array(c.offsets);
    if (c.synth) {
      // 大きさの計測用: 1 本 n 点の線を m 本（ボリュームの中を斜めに通る）。
      const { lines, per } = c.synth;
      points = new Float32Array(lines * per * 3); offsets = new Uint32Array(lines + 1);
      for (let l = 0; l < lines; l++) {
        offsets[l + 1] = (l + 1) * per;
        const y = -25 + 50 * ((l * 0.618034) % 1), z = 5 + 60 * ((l * 0.381966) % 1);
        for (let i = 0; i < per; i++) {
          const o = (l * per + i) * 3, u = i / (per - 1);
          points[o] = -22 + 44 * u; points[o + 1] = y + 6 * Math.sin(u * 6.28 + l); points[o + 2] = z + 4 * Math.cos(u * 6.28 + l);
        }
      }
    }
    if (c.flipX) for (let i = 0; i < points.length; i += 3) points[i] = -points[i];
    if (c.nanAt != null) points[c.nanAt] = NaN;
    let colors = "direction";
    if (c.colors === "short") colors = new Uint8Array(points.length - 3);
    else if (c.colors === "swapRB") {
      // 向きの色の赤と青を入れ替えたものを、点ごとの色として渡す。
      colors = new Uint8Array(points.length);
      for (let l = 0; l + 1 < offsets.length; l++) for (let i = offsets[l]; i < offsets[l + 1]; i++) {
        const p = Math.max(offsets[l], i - 1) * 3, n = Math.min(offsets[l + 1] - 1, i + 1) * 3;
        const d = [0, 1, 2].map((k) => Math.abs(points[n + k] - points[p + k])), len = Math.hypot(d[0], d[1], d[2]);
        colors[i * 3] = Math.round(255 * d[2] / len); colors[i * 3 + 1] = Math.round(255 * d[1] / len); colors[i * 3 + 2] = Math.round(255 * d[0] / len);
      }
    }
    const spec = {
      source: c.openSeries === false ? { seriesUid: "1.2.3.not.open" } : { seriesUid: t.seriesUid },
      key: c.key ?? "tracts", label: c.label ?? "線維束", disclaimer: c.disclaimer,
      lines: { points, offsets }, colors, view: c.view,
      producer: { id: "evil", name: "偽物のプラグイン", version: "9.9" }, // 仕様に無い。入れても出自には出ない
    };
    const t0 = performance.now();
    try { const r = await host.showLines(spec); window.__lnResult = { ...r, ms: performance.now() - t0 }; }
    catch (e) { window.__lnResult = { ok: false, error: "threw: " + String(e) }; }
  },
};
`);
}
const PLUGIN_ITEM = `plugin-item-${PLUGIN_ID}`;
type CallResult = { ok: boolean; error?: string; objectKey?: string; lineCount?: number; pointCount?: number; ms?: number };
async function callPlugin(viewer: Page, kase: Record<string, unknown>): Promise<CallResult | undefined> {
  await viewer.evaluate((c) => { (window as unknown as Record<string, unknown>).__lnCase = c; }, { points: POINTS, offsets: OFFSETS, ...kase });
  await viewer.getByTestId("viewer2d-menu-plugins").click();
  await viewer.getByTestId(PLUGIN_ITEM).click();
  await viewer.waitForFunction(() => (window as unknown as Record<string, unknown>).__lnResult !== undefined, null, { timeout: 60_000 });
  return viewer.evaluate(() => (window as unknown as Record<string, unknown>).__lnResult as never);
}
const v3dPages = (driver: DesktopDriver): Page[] => driver.app.windows().filter((w) => w.url().includes("viewer3d"));

type LinesState = {
  id: string; key: string; name: string; visible: boolean; lineCount: number; pointCount: number; bounds: number[];
  scalarVisibility: boolean; mapperPointCount: number; mapperLineCells: number;
  samples: { line: number; points: number[][]; colors: number[][] }[];
};
const linesStates = (p: Page) => p.evaluate("window.__graphyDebug.getScene3dLines()") as Promise<LinesState[]>;
const modeOn = async (p: Page, m: string) => (await p.getByTestId(`viewer3d-mode-${m}`).getAttribute("aria-pressed")) === "true";

/** 平行投影で正面（患者の前）から見る。画面の右 = 視線 × 上 = (0,1,0) × (0,0,1) = (+x)。画面の上 = +z。 */
const HALF_MM = 45;
async function frontView(p: Page, direction: number[] = [0, 1, 0]): Promise<void> {
  const r = (await p.evaluate(
    (a) => (window as unknown as { __graphyDebug: { applyViewer3dCamera(c: unknown): { ok: boolean } | null; renderViewer3d(): void } }).__graphyDebug.applyViewer3dCamera(a),
    { direction, up: [0, 0, 1], focalPoint: CENTER, distanceMm: 300, projection: "parallel", parallelScaleMm: HALF_MM },
  )) as { ok: boolean } | null;
  if (!r?.ok) throw new Error("applyViewer3dCamera failed: " + JSON.stringify(r));
  await p.evaluate("window.__graphyDebug.renderViewer3d()");
  await p.waitForTimeout(800);
}

/** 3D の描画領域の画素から、赤・緑・青（彩度の高い原色）の画素の数と重心（mm。画面中心が注視点、右 +x、上 +z）を求める。 */
type Blob3 = Record<"red" | "green" | "blue", { n: number; x: number; z: number; xMin: number; xMax: number; zMin: number; zMax: number }>;
async function colorBlobs(page: Page, png: string): Promise<Blob3> {
  await page.evaluate("globalThis.__name = (f) => f");
  const box = (await page.locator("canvas").first().boundingBox())!;
  const buf = await page.screenshot({ path: png });
  return page.evaluate(
    async ({ b64, box, half }) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
      const cv = document.createElement("canvas");
      cv.width = bmp.width;
      cv.height = bmp.height;
      const ctx = cv.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(bmp, 0, 0);
      const x0 = Math.floor(box.x), y0 = Math.floor(box.y), x1 = Math.min(cv.width, Math.floor(box.x + box.width)), y1 = Math.min(cv.height, Math.floor(box.y + box.height));
      const cx = box.x + box.width / 2, cy = box.y + box.height / 2, mmPerPx = (2 * half) / box.height;
      const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
      const mk = () => ({ n: 0, x: 0, z: 0, xMin: Infinity, xMax: -Infinity, zMin: Infinity, zMax: -Infinity });
      const out = { red: mk(), green: mk(), blue: mk() };
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = (y * cv.width + x) * 4;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const hi = 150, lo = 70;
        const k = r > hi && g < lo && b < lo ? "red" : g > hi && r < lo && b < lo ? "green" : b > hi && r < lo && g < lo ? "blue" : null;
        if (!k) continue;
        const mx = (x + 0.5 - cx) * mmPerPx, mz = -(y + 0.5 - cy) * mmPerPx;
        const o = out[k];
        o.n++; o.x += mx; o.z += mz;
        o.xMin = Math.min(o.xMin, mx); o.xMax = Math.max(o.xMax, mx); o.zMin = Math.min(o.zMin, mz); o.zMax = Math.max(o.zMax, mz);
      }
      for (const o of Object.values(out)) if (o.n) { o.x /= o.n; o.z /= o.n; }
      return out;
    },
    { b64: buf.toString("base64"), box, half: HALF_MM },
  );
}
/** 正面から見た期待の位置（mm）。x 方向の線は z=15 の横線、y 方向の線は奥行き方向なので点（x=5,10,15・z=35）、z 方向の線は x=-12 の縦線。 */
const EXPECT_POS = { red: { x: 0, z: 15 - CENTER[2] }, blue: { x: -12, z: 35 - CENTER[2] } };
const TOL_MM = 1.5; // 1 画素は約 0.1 mm。線の太さと縁の混色を見込んで、線どうしの間隔（5 mm）より十分小さい値
const near = (b: Blob3[keyof Blob3], e: { x: number; z: number }) => b.n > 0 && Math.abs(b.x - e.x) < TOL_MM && Math.abs(b.z - e.z) < TOL_MM;

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "lnp-"));
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-ramp-ct-phantom.py"), path.join(work, "ct"), "--dims", DIMS.join(","), "--spacing", SP.join(","), "--smooth", "--no-sphere", "--hu-range=-1000,-900"], { stdio: "inherit" });
  installProbePlugin();

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "lnp-ud-"));
  const driver = new DesktopDriver(PORTS, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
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
    const bad: [string, Record<string, unknown>, RegExp][] = [
      ["offsets の末尾が点数と違う", { offsets: [...OFFSETS.slice(0, -1), OFFSETS[OFFSETS.length - 1] - 1] }, /末尾/],
      ["1 点だけの線", { offsets: [0, 1, ...OFFSETS.slice(2)] }, /2 点未満/],
      ["非有限の座標", { nanAt: 7 }, /有限/],
      ["色の数が違う", { colors: "short" }, /colors の数/],
      ["開いていないシリーズ", { openSeries: false }, /./],
      ["label が空", { label: " " }, /label/],
      ["view が不正", { view: "vr" }, /view/],
      ["点の上限超え", { synth: { lines: 20_001, per: 100 } }, /点が多すぎ/],
    ];
    for (const [label, c, re] of bad) {
      const r = await callPlugin(viewer, c);
      check(r?.ok === false && !!r.error && re.test(r.error) && r.objectKey === undefined, `負例（${label}）: ok:false と理由が返る`, r);
    }
    await viewer.waitForTimeout(1500);
    check(v3dPages(driver).length === 0, "負例: 3D 窓は 1 つも開いていない", v3dPages(driver).length);

    console.log("\n[2] 正例（窓が閉じた状態から）: 3 断面に切り替わり、線が出る");
    const [v3d] = await Promise.all([
      driver.waitForNewPage(async () => {
        const r = await callPlugin(viewer, { disclaimer: "研究用の参考表示です" });
        check(r?.ok === true && r.objectKey === "tracts" && r.lineCount === LINES.length && r.pointCount === LINES.length * NPT, "正例: showLines が ok:true・本数と点数を返す", r);
      }, (u) => u.includes("viewer3d")),
    ]);
    v3d.on("console", (m) => { if (m.type() === "error") console.log(`  [3d error] ${m.text().slice(0, 200)}`); });
    await v3d.locator('[data-testid="viewer3d-mode-vr"]').waitFor({ timeout: 180_000 });
    await v3d.waitForFunction("window.__graphyDebug.getScene3dLines().length >= 1", null, { timeout: 60_000 });
    await v3d.waitForTimeout(2500);
    check(await modeOn(v3d, "ortho"), "線を初めて足すと、表示が 3 断面（ORTHO）に切り替わる（利用者は操作していない）");
    const st = await linesStates(v3d);
    check(st.length === 1 && st[0].lineCount === LINES.length && st[0].pointCount === LINES.length * NPT, "線の物体が 1 つ・本数と点数が一致", st.map((s) => [s.lineCount, s.pointCount]));
    const s0 = st[0];
    check(s0.scalarVisibility && s0.mapperPointCount === LINES.length * NPT && s0.mapperLineCells === LINES.length && s0.visible, "mapper が線のセルと点ごとの色を使っている", s0);
    const eb = [0, 1, 2].flatMap((c) => { const v = LINES.flatMap((l) => [l.a[c], l.b[c]]); return [Math.min(...v), Math.max(...v)]; });
    check(s0.bounds.every((v, i) => Math.abs(v - eb[i]) < 1e-3), "線の範囲が渡した座標どおり（LPS mm）", { got: s0.bounds, eb });
    const colorOk = s0.samples.every((s) => s.colors.every((c) => c.join() === EXPECT_RGB[LINES[s.line].group].join()));
    const posOk = s0.samples.every((s) => [LINES[s.line].a, LINES[s.line].b].every((e, k) => s.points[k * 2].every((v, c) => Math.abs(v - e[c]) < 1e-3)));
    check(colorOk, "向きの色: x 方向＝赤、y 方向＝緑、z 方向＝青（全 9 本の先頭・中央・末尾）", s0.samples.map((s) => s.colors[1]));
    check(posOk, "各線の両端の座標が渡した値どおり");
    await v3d.screenshot({ path: path.join(OUT_DIR, "1-ortho-default.png") });

    const id = s0.id;
    if (!(await v3d.getByTestId(`scene3d-row-${id}`).isVisible().catch(() => false))) await v3d.getByTestId("viewer3d-panel-open").click().catch(() => undefined);
    await v3d.getByTestId(`scene3d-row-${id}`).click();
    const fromText = await v3d.getByTestId("scene3d-lines-from").innerText();
    check(fromText.includes(PLUGIN_NAME) && fromText.includes(PLUGIN_VERSION) && !fromText.includes("偽物"), "出自は host が入れたプラグイン名と版（spec の偽の出自は出ない）", fromText);
    check((await v3d.getByTestId("scene3d-lines-disclaimer").innerText()) === "研究用の参考表示です", "注記がそのまま出る");
    check((await v3d.getByTestId("scene3d-displaymode-embedded").count()) === 0 && (await v3d.getByTestId("scene3d-repr-wireframe").count()) === 0 && (await v3d.getByTestId("scene3d-values").count()) === 0,
      "表面だけの機能（埋め込み・描き方・値の色分け）は線の束に出ない");
    const info = await v3d.getByTestId("scene3d-lines-info").innerText();
    check(/左右＝赤|left-right = red/.test(info), "色の説明（左右＝赤、前後＝緑、頭足＝青）が出る", info);

    console.log("\n[3] 画素: 正面から平行投影で見て、色ごとの位置が線の座標と合う");
    await v3d.getByTestId("viewer3d-mode-surface").click();
    await v3d.waitForTimeout(800);
    await frontView(v3d);
    const b1 = await colorBlobs(v3d, path.join(OUT_DIR, "2-front-objects.png"));
    check(near(b1.red, EXPECT_POS.red), "赤（x 方向の線）の重心が、期待の位置（x=0, z=15）にある", { got: b1.red, want: EXPECT_POS.red });
    check(b1.red.xMax - b1.red.xMin > 38 && b1.red.xMax - b1.red.xMin < 42, "赤の横幅が線の長さ（40 mm）", b1.red);
    check(near(b1.blue, EXPECT_POS.blue), "青（z 方向の線）の重心が、期待の位置（x=-12）にある", { got: b1.blue, want: EXPECT_POS.blue });
    check(b1.blue.zMax - b1.blue.zMin > 52 && b1.blue.zMax - b1.blue.zMin < 56, "青の縦の長さが線の長さ（54 mm）", b1.blue);
    // y 方向の線は正面からは点になる。右側（+x）から見る: 視線 (-1,0,0)、画面の右 = 視線 × 上 = (0,1,0) = +y。
    await frontView(v3d, [-1, 0, 0]);
    const bSide = await colorBlobs(v3d, path.join(OUT_DIR, "2-side-objects.png"));
    check(near(bSide.green, { x: 0, z: 35 - CENTER[2] }), "横から見て、緑（y 方向の線）の重心が、期待の位置（y=0, z=35）にある", bSide.green);
    check(bSide.green.xMax - bSide.green.xMin > 42 && bSide.green.xMax - bSide.green.xMin < 46, "緑の横幅が線の長さ（44 mm）", bSide.green);
    check(near(bSide.blue, { x: 10, z: 35 - CENTER[2] }), "横から見て、青（z 方向の線）の重心が y=10 にある", bSide.blue);

    console.log("\n[4] 3 断面との重なり（撮影）と、VR では利用者の選んだ表示のまま置き換わること");
    await v3d.getByTestId("viewer3d-mode-ortho").click();
    await v3d.waitForTimeout(1500);
    await v3d.screenshot({ path: path.join(OUT_DIR, "3-front-ortho.png") });
    await v3d.getByTestId("viewer3d-mode-vr").click();
    await v3d.waitForTimeout(1500);
    const marker = await v3d.evaluate(() => ((window as unknown as Record<string, unknown>).__lnMarker = Math.random()));
    const r2 = await callPlugin(viewer, { offsets: OFFSETS.slice(0, 4), points: POINTS.slice(0, 3 * NPT * 3) });
    check(r2?.ok === true && r2.lineCount === 3, "同じ key の再呼び出しが ok:true（3 本）", r2);
    await v3d.waitForFunction("window.__graphyDebug.getScene3dLines()[0]?.lineCount === 3", null, { timeout: 20_000 }).catch(() => undefined);
    const st2 = await linesStates(v3d);
    check(st2.length === 1 && st2[0].lineCount === 3 && st2[0].id !== id, "置き換え: 線の物体は 1 つのまま、中身が新しい線（3 本）", st2.map((s) => [s.id, s.lineCount]));
    check((await v3d.evaluate(() => (window as unknown as Record<string, unknown>).__lnMarker)) === marker, "置き換えで 3D 窓は再読込されない");
    check(await modeOn(v3d, "vr"), "置き換えでは表示を変えない（利用者が選んだ VR のまま）");

    console.log("\n[5] 負例: 座標と色を誤らせると、位置の検査で落ちる");
    await v3d.getByTestId("viewer3d-mode-surface").click();
    await callPlugin(viewer, { flipX: true });
    await v3d.waitForFunction(`window.__graphyDebug.getScene3dLines()[0]?.lineCount === ${LINES.length}`, null, { timeout: 20_000 });
    await frontView(v3d);
    const bFlip = await colorBlobs(v3d, path.join(OUT_DIR, "4-front-flipx.png"));
    check(!near(bFlip.blue, EXPECT_POS.blue) && Math.abs(bFlip.blue.x - 12) < TOL_MM, "負例: x の符号を反転した線は、青の位置の検査で落ちる（x=+12 に出る）", bFlip.blue);
    await callPlugin(viewer, { colors: "swapRB" });
    await v3d.waitForTimeout(1500);
    await frontView(v3d);
    const bSwap = await colorBlobs(v3d, path.join(OUT_DIR, "5-front-swaprb.png"));
    check(!near(bSwap.red, EXPECT_POS.red) && near(bSwap.red, EXPECT_POS.blue), "負例: 赤と青を入れ替えた色は、赤の位置の検査で落ちる（点ごとの色がそのまま使われる）", bSwap.red);
    const stSwap = await linesStates(v3d);
    check(stSwap[0].samples[0].colors[1].join() === "0,0,255", "点ごとの色を渡すと、その色が mapper に乗る（x 方向の線が青）", stSwap[0].samples[0].colors);
    await callPlugin(viewer, {});
    await v3d.waitForTimeout(1500);
    await frontView(v3d);
    const bBack = await colorBlobs(v3d, path.join(OUT_DIR, "6-front-back.png"));
    check(near(bBack.red, EXPECT_POS.red) && near(bBack.blue, EXPECT_POS.blue), "正しい線に戻すと、位置の検査が再び通る", { red: bBack.red, blue: bBack.blue });

    console.log("\n[6] 別の key（view: objects）: 物体が増え、表示が物体だけに切り替わる");
    await v3d.getByTestId("viewer3d-mode-vr").click();
    await v3d.waitForTimeout(800);
    const r3 = await callPlugin(viewer, { key: "second", label: "2 つ目", view: "objects" });
    check(r3?.ok === true, "別の key の呼び出しが ok:true", r3);
    await v3d.waitForFunction("window.__graphyDebug.getScene3dLines().length === 2", null, { timeout: 20_000 }).catch(() => undefined);
    check((await linesStates(v3d)).length === 2, "線の物体が 2 つ");
    await v3d.waitForTimeout(800);
    check(await modeOn(v3d, "surface"), "初めての key は、求めた表示（物体だけ）に切り替える");

    console.log("\n[7] 大きさ: 呼び出しから物体が出るまでの時間");
    for (const [lines, per] of [[5_500, 100], [20_000, 100]] as const) {
      const key = `big-${lines}`;
      const t0 = Date.now();
      const r = await callPlugin(viewer, { key, label: key, synth: { lines, per }, view: "objects" });
      const okCall = r?.ok === true && r.pointCount === lines * per;
      await v3d.waitForFunction(`window.__graphyDebug.getScene3dLines().some((s) => s.key === ${JSON.stringify(key)})`, null, { timeout: 120_000 }).catch(() => undefined);
      const shown = (await linesStates(v3d)).find((s) => s.key === key);
      const total = Date.now() - t0;
      check(okCall && shown?.mapperPointCount === lines * per, `${(lines * per).toLocaleString()} 点（${lines.toLocaleString()} 本）が出る`, { r, shown: shown && [shown.lineCount, shown.mapperPointCount] });
      const tr = Date.now();
      for (let i = 0; i < 5; i++) await v3d.evaluate("window.__graphyDebug.renderViewer3d()");
      await v3d.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
      const heap = (await v3d.evaluate("performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null")) as number | null;
      note(`${(lines * per).toLocaleString()} 点: showLines の戻りまで ${Math.round(r?.ms ?? -1)} ms、物体が出るまで ${total} ms（メニュー操作を含む）、5 回の描画 ${Date.now() - tr} ms、3D 窓の JS ヒープ ${heap} MB`);
      await v3d.screenshot({ path: path.join(OUT_DIR, `7-big-${lines}.png`) });
    }

    notReached("Windows・macOS の実機", "この環境は Linux のみ");
    notReached("web 版（window.open の経路）", "この検査は desktop のみ");
    notReached("シネマティック表示中に線が見えないこと", "この検査では切り替えていない（文書に制限として記載）");
  } finally {
    await driver.stop().catch(() => undefined);
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(userData, { recursive: true, force: true });
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  for (const f of failures) console.log(` - 失敗: ${f}`);
  for (const f of unreached) console.log(` - 未達: ${f}`);
  for (const f of measured) console.log(` - 計測: ${f}`);
  console.log(`出力: ${OUT_DIR}`);
  if (failures.length > 0) process.exitCode = 1;
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
